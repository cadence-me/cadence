import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Ticket 404: POST /api/account/delete, the bearer account deletion API. Supabase,
// Sequenzy and Apple are fakes: nothing here reaches a provider.

const supabase = vi.hoisted(() => ({ getUser: vi.fn() }));
vi.mock("@supabase/supabase-js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@supabase/supabase-js")>()),
  createClient: vi.fn(() => ({ auth: { getUser: supabase.getUser } })),
}));
const admin = vi.hoisted(() => ({ getUserById: vi.fn(), deleteUser: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: vi.fn(() => ({ auth: { admin } })) }));
vi.mock("@/lib/supabase/env", () => ({ getSupabaseRuntimeConfig: () => ({ url: "https://supabase.example", publishableKey: "publishable" }) }));
vi.mock("@/lib/supabase/server", () => ({ clearSupabaseAuthCookies: vi.fn(), createClient: vi.fn() }));
vi.mock("@/lib/cache/stable-user-data.cache", () => ({ invalidateStableUserData: vi.fn() }));
vi.mock("@/lib/services/google-calendar.service", () => ({ prepareCalendarRevocation: vi.fn().mockResolvedValue(null) }));
const apple = vi.hoisted(() => ({ prepareAppleRevocation: vi.fn(), prepareAppleCodeRevocation: vi.fn() }));
vi.mock("@/lib/services/apple-sign-in.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/services/apple-sign-in.service")>()),
  ...apple,
}));

import { POST, OPTIONS } from "@/app/api/account/delete/route";
import { deleteAccountFromBearerRequest, resetAccountDeletionLimitersForTests } from "@/lib/services/account.service";
import { AppleRevocationError } from "@/lib/services/apple-sign-in.service";

const USER_ID = "00000000-0000-4000-8000-000000000001";
const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;
const EMAIL = "person@example.com";

function token(signedInSecondsAgo = 60): string {
  const payload = { sub: USER_ID, email: EMAIL, amr: [{ method: "oauth", timestamp: NOW - signedInSecondsAgo }] };
  return `eyJhbGciOiJFUzI1NiJ9.${Buffer.from(JSON.stringify(payload)).toString("base64url")}.c2lnbmF0dXJl`;
}

function request(body: unknown = { confirmation: "DELETE" }, init: { bearer?: string | null; origin?: string; ip?: string; raw?: string } = {}): Request {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": init.ip ?? "203.0.113.7" };
  const bearer = init.bearer === undefined ? token() : init.bearer;
  if (bearer) headers.authorization = `Bearer ${bearer}`;
  if (init.origin) headers.origin = init.origin;
  return new Request("https://cadence.example/api/account/delete", { method: "POST", headers, body: init.raw ?? JSON.stringify(body) });
}

function signedIn(identities: Array<{ provider: string; identity_data?: Record<string, unknown> }> = [{ provider: "google" }]) {
  supabase.getUser.mockResolvedValue({ data: { user: { id: USER_ID, email: EMAIL, identities } }, error: null });
}

const sequenzy = vi.fn<typeof fetch>();
const deps = (env: Record<string, string> = {}) => ({ env: { SEQUENZY_API_KEY: "sequenzy-key", ...env }, fetch: sequenzy, nowMs: NOW_MS });

beforeEach(() => {
  vi.clearAllMocks();
  resetAccountDeletionLimitersForTests();
  signedIn();
  admin.getUserById.mockResolvedValue({ data: { user: { id: USER_ID } }, error: null });
  admin.deleteUser.mockResolvedValue({ error: null });
  apple.prepareAppleRevocation.mockResolvedValue(null);
  apple.prepareAppleCodeRevocation.mockResolvedValue(null);
  sequenzy.mockResolvedValue(new Response(JSON.stringify({ success: true, deleted: true }), { status: 200 }));
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /api/account/delete", () => {
  it("deletes the account, then the Sequenzy subscriber, and answers a typed result", async () => {
    const response = await deleteAccountFromBearerRequest(request(undefined, { origin: "tauri://localhost" }), deps());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "deleted", apple: "not_apple", emailSubscriber: "deleted" });
    expect(response.headers.get("access-control-allow-origin")).toBe("tauri://localhost");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const [url, init] = sequenzy.mock.calls[0]!;
    expect(String(url)).toBe(`https://api.sequenzy.com/api/v1/subscribers/external?externalId=${USER_ID}`);
    expect(init).toMatchObject({ method: "DELETE", headers: { Authorization: "Bearer sequenzy-key" } });
    expect(admin.deleteUser).toHaveBeenCalledWith(USER_ID);
    expect(admin.deleteUser.mock.invocationCallOrder[0]).toBeLessThan(sequenzy.mock.invocationCallOrder[0]!);
  });

  it("is wired at the route, with a native-origin preflight", async () => {
    supabase.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401, code: "bad_jwt" } });
    expect((await POST(request())).status).toBe(401);
    expect((await OPTIONS(new Request("https://cadence.example/api/account/delete", { method: "OPTIONS", headers: { origin: "tauri://localhost" } }))).status).toBe(204);
    expect((await OPTIONS(new Request("https://cadence.example/api/account/delete", { method: "OPTIONS", headers: { origin: "https://evil.example" } }))).status).toBe(403);
  });

  it("treats a missing Sequenzy subscriber or an unset key as nothing to delete", async () => {
    sequenzy.mockResolvedValueOnce(new Response(JSON.stringify({ success: false, error: "Subscriber not found" }), { status: 404 }));
    expect(await (await deleteAccountFromBearerRequest(request(), deps())).json()).toMatchObject({ result: "deleted", emailSubscriber: "not_found" });

    resetAccountDeletionLimitersForTests();
    const response = await deleteAccountFromBearerRequest(request(), deps({ SEQUENZY_API_KEY: "" }));
    expect(await response.json()).toMatchObject({ result: "deleted", emailSubscriber: "not_configured" });
    expect(sequenzy).toHaveBeenCalledTimes(1);
  });

  it.each([500, 401, 0])("still deletes the account best-effort when Sequenzy fails (%s) (D42)", async (status) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    if (status === 0) sequenzy.mockRejectedValueOnce(new TypeError("network"));
    else sequenzy.mockResolvedValueOnce(new Response("{}", { status }));
    const response = await deleteAccountFromBearerRequest(request(), deps());
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "deleted", apple: "not_apple", emailSubscriber: "failed" });
    expect(admin.deleteUser).toHaveBeenCalledWith(USER_ID);
    expect(warn).toHaveBeenCalled();
  });

  it("leaves the account whole when Auth deletion fails, and never calls Sequenzy or revokes Apple first", async () => {
    signedIn([{ provider: "apple", identity_data: { sub: "apple-sub" } }]);
    const revoke = vi.fn();
    apple.prepareAppleRevocation.mockResolvedValue(revoke);
    admin.deleteUser.mockResolvedValueOnce({ error: { status: 500, code: "unexpected_failure" } });
    const response = await deleteAccountFromBearerRequest(request(), deps());
    expect(response.status).toBe(503);
    expect(sequenzy).not.toHaveBeenCalled();
    expect(revoke).not.toHaveBeenCalled();
  });

  describe("authentication comes first", () => {
    it.each([
      ["no Authorization header", request(undefined, { bearer: null })],
      ["a cross-site origin", request(undefined, { origin: "https://evil.example" })],
      ["a non-bearer scheme", new Request("https://cadence.example/api/account/delete", { method: "POST", headers: { authorization: "Basic abc" }, body: "{}" })],
    ])("refuses %s without asking Supabase", async (_label, input) => {
      const response = await deleteAccountFromBearerRequest(input, deps());
      expect(response.status).toBe(401);
      expect(supabase.getUser).not.toHaveBeenCalled();
      expect(admin.deleteUser).not.toHaveBeenCalled();
    });

    it("refuses a token Supabase rejects, then rate-limits the address", async () => {
      supabase.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401, code: "bad_jwt" } });
      for (let attempt = 0; attempt < 5; attempt += 1) {
        expect((await deleteAccountFromBearerRequest(request(), deps())).status).toBe(401);
      }
      const limited = await deleteAccountFromBearerRequest(request(), deps());
      expect(limited.status).toBe(429);
      expect(supabase.getUser).toHaveBeenCalledTimes(5);
      expect((await deleteAccountFromBearerRequest(request(undefined, { ip: "198.51.100.2" }), deps())).status).toBe(401);
    });

    it("answers the kill switch only after authenticating", async () => {
      supabase.getUser.mockResolvedValueOnce({ data: { user: null }, error: { status: 401, code: "bad_jwt" } });
      expect((await deleteAccountFromBearerRequest(request(), deps({ CADENCE_DISABLE_ACCOUNT_DELETION_API: "1" }))).status).toBe(401);
      const response = await deleteAccountFromBearerRequest(request(), deps({ CADENCE_DISABLE_ACCOUNT_DELETION_API: "1" }));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "unavailable" });
      expect(admin.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe("confirmation and a recent sign-in", () => {
    it.each([{}, { confirmation: "delete" }, { confirmation: EMAIL }])("asks for DELETE (%j)", async (body) => {
      const response = await deleteAccountFromBearerRequest(request(body), deps());
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "confirmation_required" });
      expect(admin.getUserById).not.toHaveBeenCalled();
    });

    it("asks for a fresh sign-in when the token's sign-in is over 15 minutes old", async () => {
      const response = await deleteAccountFromBearerRequest(request(undefined, { bearer: token(16 * 60) }), deps());
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "reauth_required" });
      expect(admin.deleteUser).not.toHaveBeenCalled();
    });

    it.each([
      ["malformed JSON", "{"],
      ["a JSON array", "[]"],
      ["an oversized body", JSON.stringify({ confirmation: "DELETE", padding: "x".repeat(9000) })],
    ])("refuses %s", async (_label, raw) => {
      const response = await deleteAccountFromBearerRequest(request(undefined, { raw }), deps());
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_request" });
    });

    it("limits attempts per account", async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await deleteAccountFromBearerRequest(request({ confirmation: "no" }), deps());
      }
      const response = await deleteAccountFromBearerRequest(request(), deps());
      expect(response.status).toBe(429);
      expect(await response.json()).toMatchObject({ error: "rate_limited", retryAfterSeconds: expect.any(Number) });
      expect(admin.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe("retries and a deleted account", () => {
    it("answers already_deleted for a genuine token whose account is gone (retry after a lost reply)", async () => {
      expect(await (await deleteAccountFromBearerRequest(request(), deps())).json()).toMatchObject({ result: "deleted" });
      supabase.getUser.mockResolvedValue({ data: { user: null }, error: { status: 403, code: "user_not_found" } });
      const retry = await deleteAccountFromBearerRequest(request(), deps());
      expect(retry.status).toBe(200);
      expect(await retry.json()).toEqual({ result: "already_deleted" });
      expect(admin.deleteUser).toHaveBeenCalledTimes(1);
      expect(sequenzy).toHaveBeenCalledTimes(1);
    });

    it("refuses a bare 404 from the Auth URL: only the Auth server's own code means the account is gone", async () => {
      // A wrong SUPABASE_URL or a proxy answering 404 must not tell every caller "deleted".
      supabase.getUser.mockResolvedValue({ data: { user: null }, error: { status: 404 } });
      const response = await deleteAccountFromBearerRequest(request(), deps());
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: "unauthenticated" });
      expect(admin.deleteUser).not.toHaveBeenCalled();
    });

    it("answers already_deleted when a concurrent request deleted the account first", async () => {
      admin.deleteUser.mockResolvedValueOnce({ error: { status: 404, code: "user_not_found" } });
      expect(await (await deleteAccountFromBearerRequest(request(), deps())).json()).toEqual({ result: "already_deleted" });
    });

    it("answers already_deleted when the service role no longer finds the user", async () => {
      admin.getUserById.mockResolvedValueOnce({ data: { user: null }, error: { status: 404, code: "user_not_found" } });
      expect(await (await deleteAccountFromBearerRequest(request(), deps())).json()).toEqual({ result: "already_deleted" });
      expect(sequenzy).not.toHaveBeenCalled();
      expect(admin.deleteUser).not.toHaveBeenCalled();
    });
  });

  describe("Apple revocation (L-025)", () => {
    const appleUser = () => signedIn([{ provider: "apple", identity_data: { sub: "apple-sub" } }]);

    it("revokes the kept token after deletion and reports it", async () => {
      appleUser();
      const revoke = vi.fn().mockResolvedValue(undefined);
      apple.prepareAppleRevocation.mockResolvedValue(revoke);
      const response = await deleteAccountFromBearerRequest(request({ confirmation: "DELETE", appleAuthorizationCode: "c" }), deps());
      expect(await response.json()).toMatchObject({ result: "deleted", apple: "revoked" });
      expect(admin.deleteUser.mock.invocationCallOrder[0]).toBeLessThan(revoke.mock.invocationCallOrder[0]!);
      // A kept token is enough: the native code is not exchanged.
      expect(apple.prepareAppleCodeRevocation).not.toHaveBeenCalled();
    });

    it("uses a native client's fresh code, only after the account is deleted, when no token is kept", async () => {
      appleUser();
      const revoke = vi.fn().mockResolvedValue(undefined);
      apple.prepareAppleCodeRevocation.mockReturnValue(revoke);
      const response = await deleteAccountFromBearerRequest(
        request({ confirmation: "DELETE", appleAuthorizationCode: "fresh-code", appleClientId: "me.cadence.ios" }),
        deps(),
      );
      expect(await response.json()).toMatchObject({ result: "deleted", apple: "revoked" });
      expect(apple.prepareAppleCodeRevocation).toHaveBeenCalledWith(
        { code: "fresh-code", clientId: "me.cadence.ios", subjects: ["apple-sub"] },
        expect.anything(),
      );
      expect(admin.deleteUser.mock.invocationCallOrder[0]).toBeLessThan(revoke.mock.invocationCallOrder[0]!);
    });

    it("never runs the fresh-code step when the deletion fails", async () => {
      appleUser();
      const revoke = vi.fn().mockResolvedValue(undefined);
      apple.prepareAppleCodeRevocation.mockReturnValue(revoke);
      admin.deleteUser.mockResolvedValueOnce({ error: { status: 500, code: "unexpected_failure" } });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const response = await deleteAccountFromBearerRequest(request({ confirmation: "DELETE", appleAuthorizationCode: "fresh-code" }), deps());
      expect(response.status).toBe(503);
      expect(admin.deleteUser).toHaveBeenCalledWith(USER_ID);
      expect(sequenzy).not.toHaveBeenCalled();
      expect(revoke).not.toHaveBeenCalled();
    });

    it("still deletes when Apple refuses, and records the outcome", async () => {
      appleUser();
      apple.prepareAppleRevocation.mockResolvedValue(vi.fn().mockRejectedValue(new AppleRevocationError("provider_refused", 400)));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const response = await deleteAccountFromBearerRequest(request(), deps());
      expect(await response.json()).toMatchObject({ result: "deleted", apple: "failed" });
      expect(warn.mock.calls.flat().join(" ")).toContain("provider_refused");
    });

    it("says no_token for an Apple account with nothing to revoke", async () => {
      appleUser();
      expect(await (await deleteAccountFromBearerRequest(request(), deps())).json()).toMatchObject({ apple: "no_token" });
    });
  });

  it("logs no token, code or email address", async () => {
    signedIn([{ provider: "apple", identity_data: { sub: "apple-sub" } }]);
    apple.prepareAppleRevocation.mockResolvedValue(vi.fn().mockRejectedValue(new AppleRevocationError("provider_unavailable")));
    const lines: string[] = [];
    for (const level of ["info", "warn", "error", "log"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
    }
    const bearer = token();
    await deleteAccountFromBearerRequest(request({ confirmation: "DELETE", appleAuthorizationCode: "secret-code" }, { bearer }), deps());
    sequenzy.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    resetAccountDeletionLimitersForTests();
    await deleteAccountFromBearerRequest(request(undefined, { bearer }), deps());
    const output = lines.join("\n");
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [bearer, "secret-code", EMAIL, "sequenzy-key", "apple-sub"]) expect(output).not.toContain(secret);
  });
});
