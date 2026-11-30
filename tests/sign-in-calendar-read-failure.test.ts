import { afterEach, expect, it, vi } from "vitest";
import { readCalendarConnection } from "@/lib/db/google-calendar.repo";
import { removeSignInMethod } from "@/lib/services/sign-in-methods.service";
import { createClient } from "@/lib/supabase/server";

vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/db/google-calendar.repo", () => ({ readCalendarConnection: vi.fn() }));

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("retains the Google sign-in when either Calendar connection cannot be checked", async () => {
  vi.stubEnv("CADENCE_SIGN_IN_LINKING", "on");
  vi.stubEnv("CADENCE_SIGN_IN_EMAIL", "on");
  const unlinkIdentity = vi.fn().mockResolvedValue({ error: null });
  const identities = [
    { identity_id: "google-id", provider: "google", identity_data: { sub: "calendar-owner" } },
    { identity_id: "email-id", provider: "email" },
  ];
  vi.mocked(createClient).mockResolvedValue({
    auth: {
      getUser: async () => ({ data: { user: { id: "account", identities } }, error: null }),
      getClaims: async () => ({ data: { claims: { amr: [{ timestamp: Math.floor(Date.now() / 1000) }] } }, error: null }),
      unlinkIdentity,
    },
  } as unknown as Awaited<ReturnType<typeof createClient>>);

  for (const unavailable of ["standard", "agent"]) {
    vi.mocked(readCalendarConnection).mockImplementation(async (_client, _userId, grant) => {
      if (grant === unavailable) throw new Error("Calendar read unavailable");
      return null;
    });
    expect(await removeSignInMethod("google-id")).toEqual({ result: "remove_failed", methodId: "google" });
    expect(unlinkIdentity).not.toHaveBeenCalled();
  }

  vi.mocked(readCalendarConnection).mockResolvedValue(null);
  expect(await removeSignInMethod("google-id")).toEqual({ result: "removed", methodId: "google" });
  expect(unlinkIdentity).toHaveBeenCalledExactlyOnceWith(identities[0]);
});
