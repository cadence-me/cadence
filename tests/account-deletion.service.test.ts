import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { invalidateStableUserData } from "@/lib/cache/stable-user-data.cache";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { clearSupabaseAuthCookies, createClient } from "@/lib/supabase/server";
import {
  AccountDeletionReauthRequiredError,
  accountDeletionErrorToActionState,
  deleteCurrentAccountFromFormData,
} from "@/lib/services/account.service";

import { prepareCalendarRevocation } from "@/lib/services/google-calendar.service";
vi.mock("@/lib/services/google-calendar.service", () => ({ prepareCalendarRevocation: vi.fn() }));
import { prepareAppleRevocation } from "@/lib/services/apple-sign-in.service";
vi.mock("@/lib/services/apple-sign-in.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/services/apple-sign-in.service")>()),
  prepareAppleRevocation: vi.fn(),
  prepareAppleCodeRevocation: vi.fn(),
}));

const CANARY_ENV = "CADENCE_ACCOUNT_DELETION_FAILURE_CANARY_USER_ID";
const USER_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_USER_ID = "00000000-0000-4000-8000-000000000002";

vi.mock("@/lib/supabase/server", () => ({ clearSupabaseAuthCookies: vi.fn(), createClient: vi.fn() }));

vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: vi.fn() }));

vi.mock("@/lib/cache/stable-user-data.cache", () => ({ invalidateStableUserData: vi.fn() }));

describe("account deletion service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prepareCalendarRevocation).mockResolvedValue(null);
    vi.mocked(prepareAppleRevocation).mockResolvedValue(null);
    vi.stubEnv(CANARY_ENV, "");
    vi.stubEnv("SEQUENZY_API_KEY", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([false, true])("revokes Calendar only after successful Auth deletion (failure=%s)", async (fails) => {
    const { deleteUser, signOut } = mockSignedInAccount();
    const revoke = vi.fn().mockResolvedValue(undefined);
    vi.mocked(prepareCalendarRevocation).mockResolvedValue(revoke);
    if (fails) deleteUser.mockResolvedValue({ data: { user: null }, error: new Error("unavailable") } as never);
    const deletion = deleteCurrentAccountFromFormData(confirmedDeletionForm());
    if (fails) {
      await expect(deletion).rejects.toThrow("account and session are unchanged");
      expect(revoke).not.toHaveBeenCalled();
      expect(signOut).not.toHaveBeenCalled();
    } else {
      await deletion;
      expect(revoke).toHaveBeenCalledOnce();
      expect(deleteUser.mock.invocationCallOrder[0]).toBeLessThan(revoke.mock.invocationCallOrder[0]!);
    }
  });

  // Ticket 333 (L-025): the kept Apple token is read before deletion (the row
  // cascades) and revoked after; a refusal never turns deletion into a retry.
  it.each([false, true])("revokes Apple only after Auth deletion for an Apple account (Apple refuses=%s)", async (refuses) => {
    const { deleteUser, signOut } = mockSignedInAccount({ identities: ["apple"] });
    const revoke = refuses ? vi.fn().mockRejectedValue(new Error("provider_refused")) : vi.fn().mockResolvedValue(undefined);
    vi.mocked(prepareAppleRevocation).mockResolvedValue(revoke);

    await deleteCurrentAccountFromFormData(confirmedDeletionForm());

    expect(prepareAppleRevocation).toHaveBeenCalledWith(USER_ID);
    expect(vi.mocked(prepareAppleRevocation).mock.invocationCallOrder[0]).toBeLessThan(deleteUser.mock.invocationCallOrder[0]!);
    expect(deleteUser.mock.invocationCallOrder[0]).toBeLessThan(revoke.mock.invocationCallOrder[0]!);
    expect(signOut).toHaveBeenCalled();
  });

  // Ticket 404 / D42: the web action and the bearer API share one deletion path; Sequenzy
  // cleanup runs best effort after Auth deletion so an email-provider outage never blocks deletion.
  it.each([200, 404, 503, 0])("deletes the Sequenzy subscriber best effort after Auth deletion on the web (Sequenzy %s)", async (status) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { deleteUser, signOut } = mockSignedInAccount();
    vi.stubEnv("SEQUENZY_API_KEY", "sequenzy-key");
    const fetchSpy =
      status === 0
        ? vi.fn<typeof fetch>().mockRejectedValue(new TypeError("network"))
        : vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await deleteCurrentAccountFromFormData(confirmedDeletionForm());
      expect(String(fetchSpy.mock.calls[0]![0])).toContain(`/api/v1/subscribers/external?externalId=${USER_ID}`);
      expect(deleteUser).toHaveBeenCalledTimes(1);
      expect(deleteUser.mock.invocationCallOrder[0]).toBeLessThan(fetchSpy.mock.invocationCallOrder[0]!);
      expect(signOut).toHaveBeenCalledTimes(1);
      if (status === 503 || status === 0) expect(warn).toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not delete the Sequenzy subscriber when Auth deletion fails", async () => {
    const { deleteUser } = mockSignedInAccount();
    deleteUser.mockResolvedValueOnce({ data: null, error: new Error("Auth unavailable.") });
    vi.stubEnv("SEQUENZY_API_KEY", "sequenzy-key");
    const fetchSpy = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    try {
      await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).rejects.toThrow("account and session are unchanged");
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("finishes quietly on the web when the account was already deleted", async () => {
    const { getUserById, deleteUser, signOut } = mockSignedInAccount();
    getUserById.mockResolvedValueOnce({ data: { user: null }, error: { status: 404, code: "user_not_found" } });
    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).resolves.toBeUndefined();
    expect(deleteUser).not.toHaveBeenCalled();
    expect(signOut).toHaveBeenCalled();
  });

  it("does not read Apple tokens for an account without an Apple identity", async () => {
    mockSignedInAccount({ identities: ["google"] });
    await deleteCurrentAccountFromFormData(confirmedDeletionForm());
    expect(prepareAppleRevocation).not.toHaveBeenCalled();
  });

  it("requires the export acknowledgement before deleting", async () => {
    const { deleteUser, getUserById, signOut } = mockSignedInAccount();
    const formData = new FormData();

    formData.set("confirmation", "DELETE");

    await expect(deleteCurrentAccountFromFormData(formData)).rejects.toThrow("Acknowledge the export reminder");
    expect(createServiceRoleClient).not.toHaveBeenCalled();
    expect(getUserById).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("requires exact DELETE confirmation even when the account has an email (D42)", async () => {
    const { deleteUser, getUserById, signOut } = mockSignedInAccount();
    const formData = new FormData();

    formData.set("confirm_export", "yes");
    formData.set("confirmation", "emi@example.com");

    await expect(deleteCurrentAccountFromFormData(formData)).rejects.toThrow("Type DELETE to confirm account deletion.");
    expect(createServiceRoleClient).not.toHaveBeenCalled();
    expect(getUserById).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it("requires a recent sign-in within 15 minutes and signs out locally when stale (D42)", async () => {
    const { deleteUser, getUserById, signOut } = mockSignedInAccount({ signedInSecondsAgo: 16 * 60 });

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).rejects.toBeInstanceOf(
      AccountDeletionReauthRequiredError,
    );
    expect(signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(createServiceRoleClient).not.toHaveBeenCalled();
    expect(getUserById).not.toHaveBeenCalled();
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("verifies and deletes the authenticated user before signing out globally", async () => {
    const { signOut, getUserById, deleteUser } = mockSignedInAccount();
    const formData = new FormData();

    formData.set("confirm_export", "yes");
    formData.set("confirmation", "DELETE");

    await expect(deleteCurrentAccountFromFormData(formData)).resolves.toBeUndefined();
    expect(createServiceRoleClient).toHaveBeenCalledTimes(1);
    expect(getUserById).toHaveBeenCalledWith(USER_ID);
    expect(deleteUser).toHaveBeenCalledWith(USER_ID);
    expect(signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(clearSupabaseAuthCookies).toHaveBeenCalledTimes(1);
    expect(getUserById.mock.invocationCallOrder[0]).toBeLessThan(deleteUser.mock.invocationCallOrder[0]!);
    expect(deleteUser.mock.invocationCallOrder[0]).toBeLessThan(signOut.mock.invocationCallOrder[0]!);
  });

  it("accepts DELETE confirmation when the auth user has no email", async () => {
    const { deleteUser } = mockSignedInAccount({ email: null });
    const formData = new FormData();

    formData.set("confirm_export", "yes");
    formData.set("confirmation", "DELETE");

    await expect(deleteCurrentAccountFromFormData(formData)).resolves.toBeUndefined();
    expect(deleteUser).toHaveBeenCalledWith(USER_ID);
  });

  it("keeps normal deletion unchanged when the canary targets another user", async () => {
    const { deleteUser, signOut } = mockSignedInAccount();
    vi.stubEnv(CANARY_ENV, OTHER_USER_ID);

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).resolves.toBeUndefined();

    expect(deleteUser).toHaveBeenCalledWith(USER_ID);
    expect(signOut).toHaveBeenCalledWith({ scope: "global" });
  });

  it("fails closed when the configured canary is malformed", async () => {
    const { getUserById, deleteUser, signOut } = mockSignedInAccount();
    vi.stubEnv(CANARY_ENV, "not-a-user-id");

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).rejects.toThrow(
      "Unable to delete this account. Your account and session are unchanged. Try again.",
    );

    expect(getUserById).toHaveBeenCalledWith(USER_ID);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(clearSupabaseAuthCookies).not.toHaveBeenCalled();
    expect(invalidateStableUserData).not.toHaveBeenCalled();
  });

  it("returns the recoverable error without deleting the matching canary account", async () => {
    const { getUserById, deleteUser, signOut } = mockSignedInAccount();
    vi.stubEnv(CANARY_ENV, USER_ID);

    const error = await deleteCurrentAccountFromFormData(confirmedDeletionForm()).catch((caught) => caught);

    expect(accountDeletionErrorToActionState(error)).toEqual({
      status: "error",
      message: "Unable to delete this account. Your account and session are unchanged. Try again.",
    });
    expect(getUserById).toHaveBeenCalledWith(USER_ID);
    expect(deleteUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(clearSupabaseAuthCookies).not.toHaveBeenCalled();
    expect(invalidateStableUserData).not.toHaveBeenCalled();
  });

  it("leaves the account and session intact when client construction fails", async () => {
    const { deleteUser, signOut } = mockSignedInAccount();
    vi.mocked(createServiceRoleClient).mockImplementationOnce(() => {
      throw new Error("Missing service-role configuration.");
    });

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).rejects.toThrow(
      "Account deletion is temporarily unavailable. Your account and session are unchanged.",
    );

    expect(deleteUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(clearSupabaseAuthCookies).not.toHaveBeenCalled();
  });

  it("leaves the account and session intact when service-role verification fails", async () => {
    const { getUserById, deleteUser, signOut } = mockSignedInAccount();
    getUserById.mockResolvedValueOnce({ data: { user: null }, error: new Error("Invalid service-role key.") });

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).rejects.toThrow(
      "Unable to verify account deletion. Your account and session are unchanged.",
    );

    expect(deleteUser).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(clearSupabaseAuthCookies).not.toHaveBeenCalled();
  });

  it("leaves the account and session intact when Auth user deletion fails", async () => {
    const { deleteUser, signOut } = mockSignedInAccount();
    deleteUser.mockResolvedValueOnce({ data: null, error: new Error("Auth provider unavailable.") });

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).rejects.toThrow(
      "Unable to delete this account. Your account and session are unchanged. Try again.",
    );

    expect(deleteUser).toHaveBeenCalledWith(USER_ID);
    expect(signOut).not.toHaveBeenCalled();
    expect(clearSupabaseAuthCookies).not.toHaveBeenCalled();
  });

  it("finishes deletion when post-delete browser sign-out reports an error", async () => {
    const { deleteUser, signOut } = mockSignedInAccount();
    signOut.mockResolvedValueOnce({ error: new Error("Session is already gone.") });

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).resolves.toBeUndefined();

    expect(deleteUser).toHaveBeenCalledWith(USER_ID);
    expect(signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(clearSupabaseAuthCookies).toHaveBeenCalledTimes(1);
  });

  it("finishes deletion when post-delete browser sign-out throws", async () => {
    const { deleteUser, signOut } = mockSignedInAccount();
    signOut.mockRejectedValueOnce(new Error("Session cleanup unavailable."));

    await expect(deleteCurrentAccountFromFormData(confirmedDeletionForm())).resolves.toBeUndefined();

    expect(deleteUser).toHaveBeenCalledWith(USER_ID);
    expect(signOut).toHaveBeenCalledWith({ scope: "global" });
    expect(clearSupabaseAuthCookies).toHaveBeenCalledTimes(1);
  });
});

function mockSignedInAccount(
  input: { email?: string | null; identities?: string[]; signedInSecondsAgo?: number } = {},
) {
  const signOut = vi.fn().mockResolvedValue({ error: null });
  const getUserById = vi.fn().mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  const deleteUser = vi.fn().mockResolvedValue({ error: null });
  const signedInAt = Math.floor(Date.now() / 1000) - (input.signedInSecondsAgo ?? 60);

  vi.mocked(createClient).mockResolvedValue({
    auth: {
      getUser: vi
        .fn()
        .mockResolvedValue({
          data: {
            user: {
              id: USER_ID,
              email: input.email === undefined ? "emi@example.com" : input.email,
              identities: (input.identities ?? []).map((provider) => ({ provider })),
            },
          },
          error: null,
        }),
      getClaims: vi.fn().mockResolvedValue({
        data: { claims: { sub: USER_ID, amr: [{ method: "oauth", timestamp: signedInAt }] } },
        error: null,
      }),
      signOut,
    },
  } as never);
  vi.mocked(createServiceRoleClient).mockReturnValue({ auth: { admin: { getUserById, deleteUser } } } as never);

  return { signOut, getUserById, deleteUser };
}

function confirmedDeletionForm(): FormData {
  const formData = new FormData();
  formData.set("confirm_export", "yes");
  formData.set("confirmation", "DELETE");
  return formData;
}
