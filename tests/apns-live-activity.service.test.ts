import { generateKeyPairSync, verify, type KeyObject } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import {
  APNS_MAX_PAYLOAD_BYTES,
  createApnsLiveActivitySender,
  mapApnsResponse,
  readApnsLiveActivityConfig,
  type ApnsHttpRequest,
  type ApnsHttpResponse,
  type LiveActivityPush,
} from "@/lib/services/apns-live-activity.service";
import {
  LIVE_ACTIVITY_REGISTRATION_LIMITS,
  parseLiveActivityTokenRegistration,
} from "@/lib/services/apns-live-activity.types";

// A throwaway key generated in memory for this test run. Never a real Apple key.
const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const PEM = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PEM_BODY = PEM.split("\n")[1];

const TOKEN = "a1".repeat(32);
const NOW = new Date("2026-12-12T15:00:00Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

function env(overrides: Record<string, string | undefined> = {}) {
  return {
    APPLE_IOS_TEAM_ID: "HK26VT477G",
    APPLE_IOS_BUNDLE_ID: "app.cadence.ios",
    APPLE_APNS_KEY_ID: "ABC123DEFG",
    APPLE_APNS_PRIVATE_KEY: PEM,
    APPLE_APNS_ENVIRONMENT: "sandbox",
    ...overrides,
  };
}

function fakeTransport(response: Partial<ApnsHttpResponse> = {}) {
  const requests: ApnsHttpRequest[] = [];
  const transport = {
    send: vi.fn(async (request: ApnsHttpRequest) => {
      requests.push(request);
      return { status: 200, headers: { "apns-id": "eabeae54-14a8-11e5-b60b-1697f925ec7b" }, body: "", ...response };
    }),
  };
  return { transport, requests };
}

function decodeJwt(jwt: string, key: KeyObject = publicKey) {
  const [header, claims, signature] = jwt.split(".");
  const valid = verify("sha256", Buffer.from(`${header}.${claims}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
  return {
    header: JSON.parse(Buffer.from(header, "base64url").toString()),
    claims: JSON.parse(Buffer.from(claims, "base64url").toString()),
    valid,
  };
}

const UPDATE: LiveActivityPush = {
  event: "update",
  token: TOKEN,
  priority: 5,
  expiresAt: new Date("2026-12-12T16:00:00Z"),
  contentState: { completed: 2, total: 5 },
};

describe("APNs Live Activity configuration (Ticket 409)", () => {
  it("is not configured, and sends nothing, when the variables are unset", async () => {
    const { transport } = fakeTransport();
    const sender = createApnsLiveActivitySender({ transport, env: {}, now: () => NOW });

    expect(await sender.send(UPDATE)).toEqual({
      ok: false,
      outcome: "not_configured",
      action: "fix_configuration",
      status: null,
      reason: "missing",
      apnsId: null,
    });
    expect(transport.send).not.toHaveBeenCalled();
    expect(readApnsLiveActivityConfig({})).toEqual({
      status: "not_configured",
      reason: "missing",
      variables: ["APPLE_IOS_TEAM_ID", "APPLE_IOS_BUNDLE_ID", "APPLE_APNS_KEY_ID", "APPLE_APNS_PRIVATE_KEY", "APPLE_APNS_ENVIRONMENT"],
    });
  });

  it("names missing and malformed variables without their values", () => {
    expect(readApnsLiveActivityConfig(env({ APPLE_APNS_KEY_ID: "" }))).toEqual({
      status: "not_configured",
      reason: "missing",
      variables: ["APPLE_APNS_KEY_ID"],
    });
    const invalid = readApnsLiveActivityConfig(
      env({ APPLE_IOS_TEAM_ID: "hk26", APPLE_APNS_ENVIRONMENT: "staging", APPLE_APNS_PRIVATE_KEY: "not a key" }),
    );
    expect(invalid).toEqual({
      status: "not_configured",
      reason: "invalid",
      variables: ["APPLE_IOS_TEAM_ID", "APPLE_APNS_ENVIRONMENT", "APPLE_APNS_PRIVATE_KEY"],
    });
    expect(JSON.stringify(invalid)).not.toContain("not a key");
  });

  it("refuses a key that is not an ES256 (P-256) key", () => {
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const result = readApnsLiveActivityConfig(env({ APPLE_APNS_PRIVATE_KEY: rsa }));
    expect(result).toEqual({ status: "not_configured", reason: "invalid", variables: ["APPLE_APNS_PRIVATE_KEY"] });
    expect(JSON.stringify(result)).not.toContain(rsa.split("\n")[1]);
  });

  it("accepts the key with escaped newlines, as a one-line environment value", () => {
    const result = readApnsLiveActivityConfig(env({ APPLE_APNS_PRIVATE_KEY: PEM.trim().replace(/\n/g, "\\n") }));
    expect(result.status).toBe("configured");
  });
});

describe("APNs Live Activity requests (Ticket 409)", () => {
  it("sends an update with the Live Activity headers, payload and a valid ES256 provider token", async () => {
    const { transport, requests } = fakeTransport();
    const sender = createApnsLiveActivitySender({ transport, env: env(), now: () => NOW });

    expect(await sender.send(UPDATE)).toEqual({
      ok: true,
      outcome: "sent",
      action: "none",
      status: 200,
      apnsId: "eabeae54-14a8-11e5-b60b-1697f925ec7b",
    });

    const [request] = requests;
    const jwt = request.headers.authorization.replace(/^bearer /, "");
    // The example request, provider token redacted:
    expect({ ...request, headers: { ...request.headers, authorization: "bearer <redacted>" }, body: JSON.parse(request.body) }).toEqual({
      origin: "https://api.sandbox.push.apple.com",
      path: `/3/device/${TOKEN}`,
      headers: {
        authorization: "bearer <redacted>",
        "apns-push-type": "liveactivity",
        "apns-topic": "app.cadence.ios.push-type.liveactivity",
        "apns-priority": "5",
        "apns-expiration": String(Math.floor(Date.parse("2026-12-12T16:00:00Z") / 1000)),
        "content-type": "application/json",
      },
      body: { aps: { timestamp: NOW_SECONDS, event: "update", "content-state": { completed: 2, total: 5 } } },
    });
    expect(decodeJwt(jwt)).toEqual({
      header: { alg: "ES256", kid: "ABC123DEFG" },
      claims: { iss: "HK26VT477G", iat: NOW_SECONDS },
      valid: true,
    });
    expect(JSON.stringify(request)).not.toContain(PEM_BODY);
  });

  it("starts an activity on the production host with attributes, an alert and input-push-token", async () => {
    const { transport, requests } = fakeTransport();
    const sender = createApnsLiveActivitySender({ transport, env: env({ APPLE_APNS_ENVIRONMENT: "production" }), now: () => NOW });

    await sender.send({
      event: "start",
      token: TOKEN.toUpperCase(),
      priority: 10,
      expiresAt: null,
      apnsId: "123e4567-e89b-12d3-a456-4266554400a0",
      attributesType: "CadenceDayAttributes",
      attributes: { day: "2026-12-12" },
      contentState: { completed: 0, total: 5 },
      alert: { title: { "loc-key": "start.title" }, body: { "loc-key": "start.body", "loc-args": ["5"] } },
      inputPushToken: true,
      staleDate: new Date("2026-12-13T05:00:00Z"),
    });

    const [request] = requests;
    expect(request.origin).toBe("https://api.push.apple.com");
    expect(request.path).toBe(`/3/device/${TOKEN}`);
    expect(request.headers["apns-priority"]).toBe("10");
    expect(request.headers["apns-expiration"]).toBe("0");
    expect(request.headers["apns-id"]).toBe("123e4567-e89b-12d3-a456-4266554400a0");
    expect(JSON.parse(request.body)).toEqual({
      aps: {
        timestamp: NOW_SECONDS,
        event: "start",
        "content-state": { completed: 0, total: 5 },
        "attributes-type": "CadenceDayAttributes",
        attributes: { day: "2026-12-12" },
        "input-push-token": 1,
        alert: { title: { "loc-key": "start.title" }, body: { "loc-key": "start.body", "loc-args": ["5"] } },
        "stale-date": Math.floor(Date.parse("2026-12-13T05:00:00Z") / 1000),
      },
    });
  });

  it("ends an activity with a dismissal date and relevance score", async () => {
    const { transport, requests } = fakeTransport();
    const sender = createApnsLiveActivitySender({ transport, env: env(), now: () => NOW });

    await sender.send({ ...UPDATE, event: "end", dismissalDate: new Date("2026-12-12T15:30:00Z"), relevanceScore: 50 });

    expect(JSON.parse(requests[0].body).aps).toEqual({
      timestamp: NOW_SECONDS,
      event: "end",
      "content-state": { completed: 2, total: 5 },
      "dismissal-date": Math.floor(Date.parse("2026-12-12T15:30:00Z") / 1000),
      "relevance-score": 50,
    });
  });

  it("reuses the provider token for 50 minutes, then signs a new one", async () => {
    const { transport, requests } = fakeTransport();
    let clock = NOW;
    const sender = createApnsLiveActivitySender({ transport, env: env(), now: () => clock });
    const jwtOf = (index: number) => requests[index].headers.authorization;

    await sender.send(UPDATE);
    clock = new Date(NOW.getTime() + 49 * 60_000);
    await sender.send(UPDATE);
    clock = new Date(NOW.getTime() + 50 * 60_000);
    await sender.send(UPDATE);

    expect(jwtOf(1)).toBe(jwtOf(0));
    expect(jwtOf(2)).not.toBe(jwtOf(0));
    expect(decodeJwt(jwtOf(2).slice("bearer ".length)).claims.iat).toBe(NOW_SECONDS + 50 * 60);
  });

  it("signs a new provider token after a key rotation or a rejected token", async () => {
    const rotatedKeys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
    const rotatedPem = rotatedKeys.privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    let currentEnv = env();
    let response: ApnsHttpResponse = { status: 200, headers: {}, body: "" };
    const requests: ApnsHttpRequest[] = [];
    const transport = { send: async (request: ApnsHttpRequest) => (requests.push(request), response) };
    const sender = createApnsLiveActivitySender({ transport, env: new Proxy({}, { get: (_t, key: string) => currentEnv[key as keyof typeof currentEnv] }), now: () => NOW });
    const jwtOf = (index: number) => requests[index].headers.authorization.slice("bearer ".length);

    await sender.send(UPDATE);
    currentEnv = env({ APPLE_APNS_KEY_ID: "ZZZ999YYYX", APPLE_APNS_PRIVATE_KEY: rotatedPem });
    await sender.send(UPDATE);
    expect(decodeJwt(jwtOf(1), rotatedKeys.publicKey)).toMatchObject({ header: { kid: "ZZZ999YYYX" }, valid: true });

    response = { status: 403, headers: {}, body: JSON.stringify({ reason: "ExpiredProviderToken" }) };
    expect(await sender.send(UPDATE)).toMatchObject({ outcome: "provider_token_rejected", action: "fix_configuration" });
    response = { status: 200, headers: {}, body: "" };
    await sender.send(UPDATE);
    expect(jwtOf(2)).toBe(jwtOf(1));
    // Same clock second: only the cache reset explains a new token (ECDSA signatures differ per signing).
    expect(jwtOf(3)).not.toBe(jwtOf(2));
    expect(decodeJwt(jwtOf(3), rotatedKeys.publicKey)).toMatchObject({ claims: { iat: NOW_SECONDS }, valid: true });
  });

  it("refuses malformed requests locally without sending", async () => {
    const { transport } = fakeTransport();
    const sender = createApnsLiveActivitySender({ transport, env: env(), now: () => NOW });

    expect(await sender.send({ ...UPDATE, token: "not-hex" })).toMatchObject({ outcome: "invalid_request", reason: "invalid_device_token" });
    expect(await sender.send({ ...UPDATE, apnsId: "123" })).toMatchObject({ outcome: "invalid_request", reason: "invalid_apns_id" });
    expect(
      await sender.send({ ...UPDATE, contentState: { filler: "x".repeat(APNS_MAX_PAYLOAD_BYTES) } }),
    ).toMatchObject({ outcome: "payload_too_large", action: "fix_request", status: null });
    expect(transport.send).not.toHaveBeenCalled();
  });

  it("maps a transport failure to retry_later and keeps its message out of the result", async () => {
    const transport = { send: vi.fn(async () => { throw new Error(`socket closed ${PEM_BODY}`); }) };
    const sender = createApnsLiveActivitySender({ transport, env: env(), now: () => NOW });

    const result = await sender.send(UPDATE);
    expect(result).toEqual({ ok: false, outcome: "transport_error", action: "retry_later", status: null, reason: null, apnsId: null });
    expect(JSON.stringify(result)).not.toContain(PEM_BODY);
  });
});

describe("APNs response mapping (Ticket 409)", () => {
  it.each([
    [400, "BadDeviceToken", "token_rejected", "remove_token"],
    [400, "DeviceTokenNotForTopic", "token_rejected", "remove_token"],
    [400, "BadTopic", "rejected", "fix_request"],
    [400, "BadPriority", "rejected", "fix_request"],
    [403, "ExpiredProviderToken", "provider_token_rejected", "fix_configuration"],
    [403, "InvalidProviderToken", "provider_token_rejected", "fix_configuration"],
    [403, "BadEnvironmentKeyIdInToken", "provider_token_rejected", "fix_configuration"],
    [403, "Forbidden", "rejected", "fix_configuration"],
    [410, "Unregistered", "token_inactive", "remove_token"],
    [410, "ExpiredToken", "token_inactive", "remove_token"],
    [413, "PayloadTooLarge", "payload_too_large", "fix_request"],
    [429, "TooManyRequests", "rate_limited", "retry_later"],
    [429, "TooManyProviderTokenUpdates", "rate_limited", "retry_later"],
    [500, "InternalServerError", "server_unavailable", "retry_later"],
    [503, "ServiceUnavailable", "server_unavailable", "retry_later"],
    [503, "Shutdown", "server_unavailable", "retry_later"],
  ])("maps %i %s to %s / %s", (status, reason, outcome, action) => {
    expect(mapApnsResponse({ status, headers: { "apns-id": "id-1" }, body: JSON.stringify({ reason }) })).toEqual({
      ok: false,
      outcome,
      action,
      status,
      reason,
      apnsId: "id-1",
    });
  });

  it("reports when a 410 token stopped being valid and tolerates an unreadable body", () => {
    expect(mapApnsResponse({ status: 410, headers: {}, body: JSON.stringify({ reason: "Unregistered", timestamp: 1765551600000 }) })).toMatchObject({
      outcome: "token_inactive",
      tokenInvalidSince: new Date(1765551600000),
    });
    expect(mapApnsResponse({ status: 502, headers: {}, body: "<html>" })).toMatchObject({ outcome: "server_unavailable", reason: null });
    expect(mapApnsResponse({ status: 400, headers: {}, body: JSON.stringify({ reason: "a b c" }) })).toMatchObject({ outcome: "rejected", reason: null });
  });
});

describe("Live Activity token registration schema (Ticket 409)", () => {
  const VALID = {
    deviceId: "6F9619FF-8B86-D011-B42D-00C04FC964FF",
    environment: "sandbox",
    pushToStartTokens: [{ attributesType: "CadenceDayAttributes", token: TOKEN.toUpperCase() }],
    activityTokens: [{ activityId: "8B1E2C3D-0000-4000-8000-000000000001", attributesType: "CadenceDayAttributes", token: "b2".repeat(32) }],
  };

  it("accepts a registration and normalizes IDs and tokens to lowercase", () => {
    expect(parseLiveActivityTokenRegistration(VALID)).toEqual({
      ok: true,
      value: {
        deviceId: "6f9619ff-8b86-d011-b42d-00c04fc964ff",
        environment: "sandbox",
        pushToStartTokens: [{ attributesType: "CadenceDayAttributes", token: TOKEN }],
        activityTokens: [{ activityId: "8B1E2C3D-0000-4000-8000-000000000001", attributesType: "CadenceDayAttributes", token: "b2".repeat(32) }],
      },
    });
    expect(parseLiveActivityTokenRegistration({ deviceId: VALID.deviceId, environment: "production" })).toMatchObject({
      ok: true,
      value: { pushToStartTokens: [], activityTokens: [] },
    });
  });

  it("lists every problem by field", () => {
    expect(
      parseLiveActivityTokenRegistration({
        environment: "staging",
        extra: true,
        pushToStartTokens: [
          { attributesType: "CadenceDayAttributes", token: "zz" },
          { attributesType: "CadenceDayAttributes", token: TOKEN },
          "nope",
        ],
        activityTokens: [{ activityId: "has space", token: TOKEN, note: "x" }],
      }),
    ).toEqual({
      ok: false,
      problems: [
        { field: "extra", problem: "unknown_field" },
        { field: "deviceId", problem: "required" },
        { field: "environment", problem: "invalid" },
        { field: "pushToStartTokens[0].token", problem: "invalid" },
        { field: "pushToStartTokens[1].attributesType", problem: "duplicate" },
        { field: "pushToStartTokens[2]", problem: "invalid" },
        { field: "activityTokens[0].note", problem: "unknown_field" },
        { field: "activityTokens[0].activityId", problem: "invalid" },
        { field: "activityTokens[0].attributesType", problem: "required" },
      ],
    });
  });

  it("bounds the lists and rejects non-objects", () => {
    const tooMany = Array.from({ length: LIVE_ACTIVITY_REGISTRATION_LIMITS.maxActivityTokens + 1 }, (_, i) => ({
      activityId: `activity-${i}`,
      attributesType: "CadenceDayAttributes",
      token: TOKEN,
    }));
    expect(parseLiveActivityTokenRegistration({ ...VALID, activityTokens: tooMany })).toEqual({
      ok: false,
      problems: [{ field: "activityTokens", problem: "too_many" }],
    });
    expect(parseLiveActivityTokenRegistration({ ...VALID, pushToStartTokens: "x" })).toMatchObject({
      ok: false,
      problems: [{ field: "pushToStartTokens", problem: "invalid" }],
    });
    expect(parseLiveActivityTokenRegistration(null)).toEqual({ ok: false, problems: [{ field: "", problem: "invalid" }] });
    expect(parseLiveActivityTokenRegistration([VALID])).toMatchObject({ ok: false });
  });
});
