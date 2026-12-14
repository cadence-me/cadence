import { generateKeyPairSync, sign } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

// Ticket 404: Sign in with Apple server-to-server notifications and the native
// authorization-code exchange. Apple is a fake: a key pair made here and a fake fetch
// that serves its public key as Apple's JWKS.

vi.mock("@/lib/db/apple-sign-in.repo", () => ({
  forgetAppleSignInToken: vi.fn(),
  readAppleSignInTokens: vi.fn(),
  receiveAppleNotification: vi.fn(),
  storeAppleSignInToken: vi.fn(),
}));

import { POST } from "@/app/api/auth/apple-notifications/route";
import { receiveAppleNotification } from "@/lib/db/apple-sign-in.repo";
import {
  APPLE_KEYS_URL,
  APPLE_REVOKE_URL,
  APPLE_TOKEN_URL,
  appleNotificationJtiDigest,
  appleSubjectDigest,
  handleAppleNotificationRequest,
  prepareAppleCodeRevocation,
  resetAppleKeyCacheForTests,
  resetAppleNotificationLimiterForTests,
} from "@/lib/services/apple-sign-in.service";

const NOW_MS = 1_800_000_000_000;
const NOW = NOW_MS / 1000;
const AUDIENCE = "me.cadence.web";
const SUBJECT = "001234.abcdef.0001";
const RELAY = "x7y8@privaterelay.appleid.com";

const apple = generateKeyPairSync("rsa", { modulusLength: 2048 });
const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...apple.publicKey.export({ format: "jwk" }), kid: "apple-kid", alg: "RS256", use: "sig" };

function signJwt(claims: Record<string, unknown>, options: { kid?: string; key?: typeof apple.privateKey; alg?: string } = {}): string {
  const header = Buffer.from(JSON.stringify({ alg: options.alg ?? "RS256", kid: options.kid ?? "apple-kid" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const signature = sign("RSA-SHA256", Buffer.from(`${header}.${payload}`), options.key ?? apple.privateKey).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

function notification(type: string, extra: Record<string, unknown> = {}) {
  return signJwt({
    iss: "https://appleid.apple.com",
    aud: AUDIENCE,
    iat: NOW - 5,
    jti: "jti-1",
    events: JSON.stringify({ type, sub: SUBJECT, email: RELAY, is_private_email: "true", event_time: NOW_MS - 5000 }),
    ...extra,
  });
}

const appleFetch = vi.fn<typeof fetch>();
const forgetSubjectTokens = vi.fn();
const env = { APPLE_SIGN_IN_NOTIFICATION_AUDIENCES: `${AUDIENCE}, me.cadence.ios` };

function post(body: unknown, raw?: string, ip = "17.0.0.1") {
  return new Request("https://cadence.example/api/auth/apple-notifications", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": ip },
    body: raw ?? JSON.stringify(body),
  });
}

const handle = (request: Request, nowMs = NOW_MS) =>
  handleAppleNotificationRequest(request, { env, fetch: appleFetch, nowMs, forgetSubjectTokens });

beforeEach(() => {
  vi.clearAllMocks();
  resetAppleKeyCacheForTests();
  resetAppleNotificationLimiterForTests();
  appleFetch.mockImplementation(async () => Response.json({ keys: [jwk] }));
  forgetSubjectTokens.mockResolvedValue("forgotten");
});

describe("POST /api/auth/apple-notifications", () => {
  it("is off (404) without its configuration, and reads nothing", async () => {
    vi.stubEnv("APPLE_SIGN_IN_NOTIFICATION_AUDIENCES", "");
    expect((await POST(post({ payload: notification("account-delete") }))).status).toBe(404);
    expect((await handleAppleNotificationRequest(post({}), { env: {}, fetch: appleFetch })).status).toBe(404);
    expect(appleFetch).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it.each(["consent-revoked", "account-delete"])("%s forgets the kept Apple token by subject and jti digests only", async (type) => {
    const response = await handle(post({ payload: notification(type) }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ result: "accepted" });
    expect(forgetSubjectTokens).toHaveBeenCalledWith({
      jtiDigest: appleNotificationJtiDigest("jti-1"),
      type,
      subjectDigest: appleSubjectDigest(SUBJECT),
    });
    expect(appleNotificationJtiDigest("jti-1")).toMatch(/^[a-f0-9]{64}$/);
    expect(appleFetch).toHaveBeenCalledWith(APPLE_KEYS_URL, expect.anything());
  });

  it("a replayed notification answers success, acts no further, and logs nothing personal", async () => {
    const lines: string[] = [];
    vi.spyOn(console, "info").mockImplementation((line: unknown) => { lines.push(String(line)); });
    forgetSubjectTokens.mockResolvedValueOnce("forgotten").mockResolvedValueOnce("replayed");
    const first = await handle(post({ payload: notification("consent-revoked") }));
    const replay = await handle(post({ payload: notification("consent-revoked") }));
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    // The two answers are identical: a caller learns nothing about the receipt or the account.
    expect(await replay.json()).toEqual(await first.json());
    expect(forgetSubjectTokens).toHaveBeenCalledTimes(2);
    expect(lines.join("\n")).toContain("replayed");
    expect(lines.join("\n")).not.toContain(SUBJECT);
    expect(lines.join("\n")).not.toContain(RELAY);
    expect(lines.join("\n")).not.toContain("jti-1");
  });

  it.each([
    ["no jti", { jti: undefined }],
    ["an empty jti", { jti: "" }],
    ["a numeric jti", { jti: 7 }],
    ["an oversized jti", { jti: "j".repeat(257) }],
  ])("refuses a notification with %s and forgets nothing", async (_label, extra) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (const type of ["account-delete", "email-disabled"]) {
      const response = await handle(post({ payload: notification(type, extra) }));
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ result: "rejected" });
    }
    expect(forgetSubjectTokens).not.toHaveBeenCalled();
  });

  it("answers 503 without saying why when the database fails, so Apple sends it again", async () => {
    const lines: string[] = [];
    const capture = (line: unknown) => { lines.push(String(line)); };
    vi.spyOn(console, "warn").mockImplementation(capture);
    vi.spyOn(console, "error").mockImplementation(capture);
    forgetSubjectTokens.mockRejectedValueOnce(new Error(`relation apple_notification_receipts for ${SUBJECT} failed`));
    const response = await handle(post({ payload: notification("account-delete") }));
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(JSON.parse(body)).toEqual({ result: "unavailable" });
    expect(body).not.toContain("relation");
    expect(lines.join("\n")).toContain("apple_notification_unavailable");
    expect(lines.join("\n")).not.toContain(SUBJECT);
    expect(lines.join("\n")).not.toContain("relation");
  });

  it("calls the database through the repository by default", async () => {
    vi.mocked(receiveAppleNotification).mockResolvedValueOnce("forgotten");
    const response = await handleAppleNotificationRequest(post({ payload: notification("consent-revoked") }), { env, fetch: appleFetch, nowMs: NOW_MS });
    expect(response.status).toBe(200);
    expect(receiveAppleNotification).toHaveBeenCalledWith({
      jtiDigest: appleNotificationJtiDigest("jti-1"),
      type: "consent-revoked",
      subjectDigest: appleSubjectDigest(SUBJECT),
    });
  });

  it.each(["email-disabled", "email-enabled"])("%s records nothing personal and changes nothing", async (type) => {
    const lines: string[] = [];
    vi.spyOn(console, "info").mockImplementation((line: unknown) => { lines.push(String(line)); });
    const response = await handle(post({ payload: notification(type) }));
    expect(response.status).toBe(200);
    expect(forgetSubjectTokens).not.toHaveBeenCalled();
    expect(lines.join("\n")).toContain(type);
    expect(lines.join("\n")).not.toContain(RELAY);
    expect(lines.join("\n")).not.toContain(SUBJECT);
  });

  it("accepts a second configured audience", async () => {
    expect((await handle(post({ payload: notification("account-delete", { aud: "me.cadence.ios" }) }))).status).toBe(200);
  });

  it.each([
    ["a payload signed by another key", () => signJwt({ iss: "https://appleid.apple.com", aud: AUDIENCE, iat: NOW, events: "{}" }, { key: stranger.privateKey })],
    ["an unsigned (alg none) payload", () => notification("account-delete").replace(/^[^.]+/, Buffer.from(JSON.stringify({ alg: "none", kid: "apple-kid" })).toString("base64url"))],
    ["an HS256 header", () => signJwt({ iss: "https://appleid.apple.com", aud: AUDIENCE, iat: NOW }, { alg: "HS256" })],
    ["a tampered payload", () => {
      const [header, , signature] = notification("email-disabled").split(".");
      const payload = Buffer.from(JSON.stringify({ iss: "https://appleid.apple.com", aud: AUDIENCE, iat: NOW, events: JSON.stringify({ type: "account-delete", sub: "victim" }) })).toString("base64url");
      return `${header}.${payload}.${signature}`;
    }],
    ["the wrong issuer", () => notification("account-delete", { iss: "https://evil.example" })],
    ["the wrong audience", () => notification("account-delete", { aud: "someone.else" })],
    ["an expired payload", () => notification("account-delete", { exp: NOW - 3600 })],
    ["an old payload", () => notification("account-delete", { iat: NOW - 7200 })],
    ["an unknown event", () => notification("something-else")],
    ["a non-JWT", () => "not-a-jwt"],
  ])("refuses %s and forgets nothing", async (_label, make) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const response = await handle(post({ payload: make() }));
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ result: "rejected" });
    expect(forgetSubjectTokens).not.toHaveBeenCalled();
    expect(warn.mock.calls.flat().join(" ")).not.toContain(SUBJECT);
  });

  it.each([
    ["malformed JSON", "{"],
    ["no payload", JSON.stringify({})],
    ["an oversized body", JSON.stringify({ payload: "a".repeat(20_000) })],
  ])("refuses %s before fetching Apple's keys", async (_label, raw) => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await handle(post(null, raw))).status).toBe(400);
    expect(appleFetch).not.toHaveBeenCalled();
  });

  it("rate-limits an address after repeated bad payloads", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    for (let attempt = 0; attempt < 20; attempt += 1) await handle(post({ payload: "x.y.z" }));
    const limited = await handle(post({ payload: notification("account-delete") }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect((await handle(post({ payload: notification("account-delete") }, undefined, "17.0.0.2"))).status).toBe(200);
  });

  it("answers 503 when Apple's keys are unreachable, so Apple can resend", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    appleFetch.mockRejectedValueOnce(new TypeError("network"));
    expect((await handle(post({ payload: notification("account-delete") }))).status).toBe(503);
    expect(forgetSubjectTokens).not.toHaveBeenCalled();
  });

  it("caches Apple's keys and refetches for a rotated key at most once a minute", async () => {
    await handle(post({ payload: notification("account-delete") }));
    await handle(post({ payload: notification("account-delete") }));
    expect(appleFetch).toHaveBeenCalledTimes(1);

    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const unknown = notification("account-delete").replace(/^[^.]+/, Buffer.from(JSON.stringify({ alg: "RS256", kid: "rotated" })).toString("base64url"));
    await handle(post({ payload: unknown }), NOW_MS + 30_000);
    expect(appleFetch).toHaveBeenCalledTimes(1);
    await handle(post({ payload: unknown }), NOW_MS + 61_000);
    expect(appleFetch).toHaveBeenCalledTimes(2);
  });
});

describe("prepareAppleCodeRevocation", () => {
  const idToken = (sub: string) => `h.${Buffer.from(JSON.stringify({ sub })).toString("base64url")}.s`;
  const webEnv = { APPLE_SIGN_IN_SERVICES_ID: "me.cadence.web", APPLE_SIGN_IN_CLIENT_SECRET: "web-secret" };
  const bothEnv = { ...webEnv, APPLE_SIGN_IN_NATIVE_CLIENT_ID: "me.cadence.ios", APPLE_SIGN_IN_NATIVE_CLIENT_SECRET: "ios-secret" };
  const exchangeAnswer = () => Response.json({ refresh_token: "apple-refresh", id_token: idToken(SUBJECT), access_token: "a" });
  const exchangedClient = () => new URLSearchParams(appleFetch.mock.calls[0]![1]!.body as URLSearchParams).get("client_id");

  it("exchanges nothing until the step runs, then exchanges and revokes with the same client", async () => {
    appleFetch.mockImplementation(async (url) => String(url) === APPLE_TOKEN_URL ? exchangeAnswer() : new Response(null, { status: 200 }));
    const revoke = prepareAppleCodeRevocation({ code: "fresh", clientId: "me.cadence.ios", subjects: [SUBJECT] }, { env: bothEnv, fetch: appleFetch });
    // A deletion that fails before this step leaves no new Apple token behind.
    expect(appleFetch).not.toHaveBeenCalled();

    await revoke!();
    const [tokenUrl, tokenInit] = appleFetch.mock.calls[0]!;
    expect(tokenUrl).toBe(APPLE_TOKEN_URL);
    expect(tokenInit).toMatchObject({ redirect: "error", cache: "no-store" });
    expect(Object.fromEntries(new URLSearchParams(tokenInit!.body as URLSearchParams))).toEqual({ client_id: "me.cadence.ios", client_secret: "ios-secret", code: "fresh", grant_type: "authorization_code" });
    const [url, init] = appleFetch.mock.calls[1]!;
    expect(url).toBe(APPLE_REVOKE_URL);
    expect(Object.fromEntries(new URLSearchParams(init!.body as URLSearchParams))).toMatchObject({ client_id: "me.cadence.ios", token: "apple-refresh", token_type_hint: "refresh_token" });
  });

  it("uses the web Services ID for a code with no named client, even when a native client is configured", async () => {
    // The Mac's codes come from the web flow: configuring the iPhone client must not break them.
    appleFetch.mockImplementation(async (url) => String(url) === APPLE_TOKEN_URL ? exchangeAnswer() : new Response(null, { status: 200 }));
    await prepareAppleCodeRevocation({ code: "fresh", subjects: [SUBJECT] }, { env: bothEnv, fetch: appleFetch })!();
    expect(exchangedClient()).toBe("me.cadence.web");
    appleFetch.mockClear();
    await prepareAppleCodeRevocation({ code: "fresh", clientId: "me.cadence.web", subjects: [SUBJECT] }, { env: bothEnv, fetch: appleFetch })!();
    expect(exchangedClient()).toBe("me.cadence.web");
  });

  it("uses the native client when it is the only one configured", async () => {
    appleFetch.mockImplementation(async (url) => String(url) === APPLE_TOKEN_URL ? exchangeAnswer() : new Response(null, { status: 200 }));
    const nativeOnly = { APPLE_SIGN_IN_NATIVE_CLIENT_ID: "me.cadence.ios", APPLE_SIGN_IN_NATIVE_CLIENT_SECRET: "ios-secret" };
    await prepareAppleCodeRevocation({ code: "fresh", subjects: [SUBJECT] }, { env: nativeOnly, fetch: appleFetch })!();
    expect(exchangedClient()).toBe("me.cadence.ios");
  });

  it.each(["com.attacker.app", "", 7, null])("refuses a client Cadence did not configure (%j) without calling Apple", async (clientId) => {
    const revoke = prepareAppleCodeRevocation({ code: "fresh", clientId, subjects: [SUBJECT] }, { env: bothEnv, fetch: appleFetch });
    await expect(revoke!()).rejects.toMatchObject({ code: "not_configured" });
    expect(appleFetch).not.toHaveBeenCalled();
  });

  it.each([
    ["another Apple ID's code", () => Response.json({ refresh_token: "r", id_token: idToken("someone-else") }), "code_subject_mismatch"],
    ["a refused code", () => Response.json({ error: "invalid_grant" }, { status: 400 }), "code_exchange_failed"],
    ["no refresh token", () => Response.json({ id_token: idToken(SUBJECT) }), "code_exchange_failed"],
  ])("fails for %s and never revokes", async (_label, answer, code) => {
    appleFetch.mockResolvedValueOnce(answer());
    const revoke = prepareAppleCodeRevocation({ code: "fresh", subjects: [SUBJECT] }, { env: webEnv, fetch: appleFetch });
    await expect(revoke!()).rejects.toMatchObject({ code });
    expect(appleFetch).toHaveBeenCalledTimes(1);
  });

  it("fails when unconfigured or Apple is unreachable", async () => {
    await expect(prepareAppleCodeRevocation({ code: "c", subjects: [SUBJECT] }, { env: {}, fetch: appleFetch })!()).rejects.toMatchObject({ code: "not_configured" });
    appleFetch.mockRejectedValueOnce(new TypeError("network"));
    await expect(prepareAppleCodeRevocation({ code: "c", subjects: [SUBJECT] }, { env: webEnv, fetch: appleFetch })!()).rejects.toMatchObject({ code: "provider_unavailable" });
  });

  it.each([undefined, 1, "", " padded ", "x".repeat(1025)])("ignores an unusable code (%j)", (code) => {
    expect(prepareAppleCodeRevocation({ code, subjects: [SUBJECT] }, { env: webEnv, fetch: appleFetch })).toBeNull();
    expect(appleFetch).not.toHaveBeenCalled();
  });
});
