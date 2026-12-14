import { createHash, createPrivateKey, sign, type KeyObject } from "node:crypto";

import { APNS_ENVIRONMENTS, normalizeApnsToken, type ApnsEnvironment } from "./apns-live-activity.types";

// Ticket 409: APNs Live Activity sender for the future iPhone app. A contract with no
// caller yet: nothing in the web app sends a push, and with the APPLE_* variables below
// unset every call returns "not_configured" without touching the network.
//
// Apple documentation this follows (checked 2026-12-12):
// - Live Activity requests and payloads (apns-push-type liveactivity, topic
//   <bundle id>.push-type.liveactivity, priority 5 or 10, aps.timestamp, event,
//   content-state, attributes-type, attributes, alert, stale-date, dismissal-date,
//   input-push-token, relevance-score):
//   https://developer.apple.com/documentation/activitykit/starting-and-updating-live-activities-with-activitykit-push-notifications
// - Headers, hosts and the 4,096-byte payload limit:
//   https://developer.apple.com/documentation/usernotifications/sending-notification-requests-to-apns
// - Provider token (ES256 JWT with kid, iss, iat; refresh no more than once every 20 minutes
//   and no less than once every 60):
//   https://developer.apple.com/documentation/usernotifications/establishing-a-token-based-connection-to-apns
// - Response statuses and reason strings:
//   https://developer.apple.com/documentation/usernotifications/handling-notification-responses-from-apns
//
// The .p8 key is read from APPLE_APNS_PRIVATE_KEY on every call. It is never logged, never
// written to disk and never part of a result or error; only a SHA-256 fingerprint keys the
// in-memory provider-token cache. Supplying it: docs/OPERATIONS.md, "iPhone push and
// associated domains (Ticket 409)".

type Env = Readonly<Record<string, string | undefined>>;

export const APNS_HOSTS: Readonly<Record<ApnsEnvironment, string>> = Object.freeze({
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
});

/** APNs rejects larger notification payloads with 413 PayloadTooLarge. */
export const APNS_MAX_PAYLOAD_BYTES = 4096;

/**
 * Reuse a provider token for 50 minutes: inside Apple's window (no new token more often than
 * every 20 minutes, none older than 60).
 */
export const PROVIDER_TOKEN_REUSE_SECONDS = 50 * 60;

export const APNS_ENV_NAMES = Object.freeze({
  teamId: "APPLE_IOS_TEAM_ID",
  bundleId: "APPLE_IOS_BUNDLE_ID",
  keyId: "APPLE_APNS_KEY_ID",
  privateKey: "APPLE_APNS_PRIVATE_KEY",
  environment: "APPLE_APNS_ENVIRONMENT",
});

const TEAM_ID = /^[A-Z0-9]{10}$/;
const KEY_ID = /^[A-Z0-9]{10}$/;
const BUNDLE_ID = /^[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ---------------------------------------------------------------------------
// Configuration

export type ApnsLiveActivityConfig = Readonly<{
  teamId: string;
  keyId: string;
  bundleId: string;
  environment: ApnsEnvironment;
  privateKey: KeyObject;
  /** SHA-256 of the key's PEM, for cache identity only. */
  keyFingerprint: string;
}>;

export type ApnsConfigResult =
  | Readonly<{ status: "configured"; config: ApnsLiveActivityConfig }>
  | Readonly<{ status: "not_configured"; reason: "missing" | "invalid"; variables: readonly string[] }>;

function normalizePem(value: string): string {
  return value.trim().replace(/\\n/g, "\n");
}

function readPrivateKey(pem: string): KeyObject | null {
  try {
    const key = createPrivateKey({ key: pem, format: "pem" });
    const curve = key.asymmetricKeyDetails?.namedCurve;
    return key.asymmetricKeyType === "ec" && (curve === "prime256v1" || curve === "P-256") ? key : null;
  } catch {
    // The parser's message is dropped: nothing about the key leaves this function.
    return null;
  }
}

/**
 * Reads the APNs configuration at call time. Variable names, never values, explain a
 * missing or invalid configuration.
 */
export function readApnsLiveActivityConfig(env: Env = process.env): ApnsConfigResult {
  const raw = {
    teamId: env[APNS_ENV_NAMES.teamId]?.trim() ?? "",
    bundleId: env[APNS_ENV_NAMES.bundleId]?.trim() ?? "",
    keyId: env[APNS_ENV_NAMES.keyId]?.trim() ?? "",
    privateKey: normalizePem(env[APNS_ENV_NAMES.privateKey] ?? ""),
    environment: env[APNS_ENV_NAMES.environment]?.trim() ?? "",
  };
  const missing = (Object.keys(raw) as (keyof typeof raw)[]).filter((key) => !raw[key]).map((key) => APNS_ENV_NAMES[key]);
  if (missing.length) return { status: "not_configured", reason: "missing", variables: missing };

  const invalid: string[] = [];
  if (!TEAM_ID.test(raw.teamId)) invalid.push(APNS_ENV_NAMES.teamId);
  if (!BUNDLE_ID.test(raw.bundleId)) invalid.push(APNS_ENV_NAMES.bundleId);
  if (!KEY_ID.test(raw.keyId)) invalid.push(APNS_ENV_NAMES.keyId);
  if (!APNS_ENVIRONMENTS.includes(raw.environment as ApnsEnvironment)) invalid.push(APNS_ENV_NAMES.environment);
  const privateKey = readPrivateKey(raw.privateKey);
  if (!privateKey) invalid.push(APNS_ENV_NAMES.privateKey);
  if (invalid.length || !privateKey) return { status: "not_configured", reason: "invalid", variables: invalid };

  return {
    status: "configured",
    config: {
      teamId: raw.teamId,
      bundleId: raw.bundleId,
      keyId: raw.keyId,
      environment: raw.environment as ApnsEnvironment,
      privateKey,
      keyFingerprint: createHash("sha256").update(raw.privateKey).digest("hex"),
    },
  };
}

// ---------------------------------------------------------------------------
// Pure builders (now passed in)

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");
const epochSeconds = (date: Date) => Math.floor(date.getTime() / 1000);

/** Signs an APNs provider token: ES256 JWT, header {alg, kid}, claims {iss, iat}. */
export function signProviderToken(
  input: Readonly<{ teamId: string; keyId: string; privateKey: KeyObject }>,
  now: Date,
): string {
  const header = base64url(JSON.stringify({ alg: "ES256", kid: input.keyId }));
  const claims = base64url(JSON.stringify({ iss: input.teamId, iat: epochSeconds(now) }));
  const signature = sign("sha256", Buffer.from(`${header}.${claims}`), { key: input.privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${claims}.${base64url(signature)}`;
}

/** A localized or literal alert string, as the `aps.alert` title and body accept. */
export type LiveActivityAlertText = string | Readonly<{ "loc-key": string; "loc-args"?: readonly string[] }>;

export type LiveActivityAlert = Readonly<{
  title: LiveActivityAlertText;
  body: LiveActivityAlertText;
  sound?: string;
}>;

type JsonObject = Readonly<Record<string, unknown>>;

type LiveActivityPushBase = Readonly<{
  /** The device's push-to-start token (start) or the activity's update token (update, end). */
  token: string;
  /** 10 delivers now and counts toward the system budget; 5 is power-considerate. */
  priority: 5 | 10;
  /** When APNs stops trying. null sends `apns-expiration: 0`: one attempt, not stored. */
  expiresAt: Date | null;
  /** Optional canonical lowercase UUID for `apns-id`. */
  apnsId?: string;
  /** Must match the app's ActivityAttributes.ContentState, default JSON encoding. */
  contentState: JsonObject;
  staleDate?: Date;
  relevanceScore?: number;
}>;

export type LiveActivityPush =
  | (LiveActivityPushBase &
      Readonly<{
        event: "start";
        attributesType: string;
        attributes: JsonObject;
        /** Apple requires an alert on start. */
        alert: LiveActivityAlert;
        /** iOS 18+: ask the started activity for an update token. */
        inputPushToken?: boolean;
      }>)
  | (LiveActivityPushBase & Readonly<{ event: "update"; alert?: LiveActivityAlert }>)
  | (LiveActivityPushBase & Readonly<{ event: "end"; alert?: LiveActivityAlert; dismissalDate?: Date }>);

/** Builds the JSON body. `aps.timestamp` is `now` so the device keeps only the newest update. */
export function buildLiveActivityPayload(push: LiveActivityPush, now: Date): { aps: Record<string, unknown> } {
  const aps: Record<string, unknown> = { timestamp: epochSeconds(now), event: push.event, "content-state": push.contentState };
  if (push.event === "start") {
    aps["attributes-type"] = push.attributesType;
    aps.attributes = push.attributes;
    if (push.inputPushToken) aps["input-push-token"] = 1;
  }
  if (push.alert) aps.alert = push.alert;
  if (push.staleDate) aps["stale-date"] = epochSeconds(push.staleDate);
  if (push.event === "end" && push.dismissalDate) aps["dismissal-date"] = epochSeconds(push.dismissalDate);
  if (push.relevanceScore !== undefined) aps["relevance-score"] = push.relevanceScore;
  return { aps };
}

export function buildLiveActivityHeaders(
  input: Readonly<{ providerToken: string; bundleId: string; priority: 5 | 10; expiresAt: Date | null; apnsId?: string }>,
): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `bearer ${input.providerToken}`,
    "apns-push-type": "liveactivity",
    "apns-topic": `${input.bundleId}.push-type.liveactivity`,
    "apns-priority": String(input.priority),
    "apns-expiration": String(input.expiresAt ? epochSeconds(input.expiresAt) : 0),
    "content-type": "application/json",
  };
  if (input.apnsId) headers["apns-id"] = input.apnsId;
  return headers;
}

// ---------------------------------------------------------------------------
// Results

/** What the caller should do next. */
export type ApnsAction = "none" | "remove_token" | "retry_later" | "fix_configuration" | "fix_request";

export type ApnsFailureOutcome =
  | "not_configured"
  | "invalid_request"
  | "payload_too_large"
  | "token_inactive"
  | "token_rejected"
  | "provider_token_rejected"
  | "rate_limited"
  | "server_unavailable"
  | "rejected"
  | "transport_error";

export type ApnsSendResult =
  | Readonly<{ ok: true; outcome: "sent"; action: "none"; status: 200; apnsId: string | null }>
  | Readonly<{
      ok: false;
      outcome: ApnsFailureOutcome;
      action: Exclude<ApnsAction, "none">;
      /** APNs status, null when nothing was sent or no response came back. */
      status: number | null;
      /** Apple's reason string (for example "BadDeviceToken"), or a local code. */
      reason: string | null;
      apnsId: string | null;
      /** 410 only: when APNs learned the token stopped being valid. */
      tokenInvalidSince?: Date;
    }>;

const TOKEN_REJECTED = new Set(["BadDeviceToken", "DeviceTokenNotForTopic"]);
const PROVIDER_TOKEN = new Set([
  "ExpiredProviderToken",
  "InvalidProviderToken",
  "MissingProviderToken",
  "BadEnvironmentKeyIdInToken",
  "UnrelatedKeyIdInToken",
]);

function failure(
  outcome: ApnsFailureOutcome,
  action: Exclude<ApnsAction, "none">,
  status: number | null,
  reason: string | null,
  apnsId: string | null = null,
): ApnsSendResult {
  return { ok: false, outcome, action, status, reason, apnsId };
}

function readReason(body: string): { reason: string | null; timestamp: number | null } {
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed !== "object" || parsed === null) return { reason: null, timestamp: null };
    const { reason, timestamp } = parsed as { reason?: unknown; timestamp?: unknown };
    return {
      reason: typeof reason === "string" && /^[A-Za-z]{1,64}$/.test(reason) ? reason : null,
      timestamp: typeof timestamp === "number" && Number.isFinite(timestamp) ? timestamp : null,
    };
  } catch {
    return { reason: null, timestamp: null };
  }
}

/** Maps one APNs response to a typed result. */
export function mapApnsResponse(response: ApnsHttpResponse): ApnsSendResult {
  const apnsId = response.headers["apns-id"] ?? null;
  const { status } = response;
  if (status === 200) return { ok: true, outcome: "sent", action: "none", status: 200, apnsId };
  const { reason, timestamp } = readReason(response.body);
  if (status === 410) {
    return {
      ok: false,
      outcome: "token_inactive",
      action: "remove_token",
      status,
      reason,
      apnsId,
      ...(timestamp === null ? {} : { tokenInvalidSince: new Date(timestamp) }),
    };
  }
  if (status === 413 || reason === "PayloadTooLarge") return failure("payload_too_large", "fix_request", status, reason, apnsId);
  if (reason && TOKEN_REJECTED.has(reason)) return failure("token_rejected", "remove_token", status, reason, apnsId);
  if (status === 403 && reason && PROVIDER_TOKEN.has(reason)) {
    return failure("provider_token_rejected", "fix_configuration", status, reason, apnsId);
  }
  if (status === 429) return failure("rate_limited", "retry_later", status, reason, apnsId);
  if (status >= 500) return failure("server_unavailable", "retry_later", status, reason, apnsId);
  if (status === 403) return failure("rejected", "fix_configuration", status, reason, apnsId);
  return failure("rejected", "fix_request", status, reason, apnsId);
}

// ---------------------------------------------------------------------------
// Sender

export type ApnsHttpRequest = Readonly<{
  /** https origin of the APNs host. */
  origin: string;
  /** `/3/device/<token>`. */
  path: string;
  headers: Readonly<Record<string, string>>;
  body: string;
}>;

export type ApnsHttpResponse = Readonly<{
  status: number;
  headers: Readonly<Record<string, string | undefined>>;
  body: string;
}>;

/** An HTTP/2 client. Injected so tests never open a socket; the activation ticket supplies a node:http2 one. */
export type ApnsTransport = Readonly<{ send(request: ApnsHttpRequest): Promise<ApnsHttpResponse> }>;

export type ApnsLiveActivitySender = Readonly<{
  send(push: LiveActivityPush): Promise<ApnsSendResult>;
}>;

export function createApnsLiveActivitySender(
  dependencies: Readonly<{ transport: ApnsTransport; env?: Env; now?: () => Date }>,
): ApnsLiveActivitySender {
  const now = dependencies.now ?? (() => new Date());
  let cached: { identity: string; token: string; issuedAt: number } | null = null;

  function providerToken(config: ApnsLiveActivityConfig, at: Date): string {
    const identity = `${config.teamId}:${config.keyId}:${config.keyFingerprint}`;
    const age = epochSeconds(at) - (cached?.issuedAt ?? 0);
    if (cached && cached.identity === identity && age >= 0 && age < PROVIDER_TOKEN_REUSE_SECONDS) return cached.token;
    const token = signProviderToken(config, at);
    cached = { identity, token, issuedAt: epochSeconds(at) };
    return token;
  }

  return {
    async send(push) {
      const read = readApnsLiveActivityConfig(dependencies.env ?? process.env);
      if (read.status !== "configured") return failure("not_configured", "fix_configuration", null, read.reason);
      const { config } = read;

      const token = normalizeApnsToken(push.token);
      if (!token) return failure("invalid_request", "fix_request", null, "invalid_device_token");
      if (push.apnsId !== undefined && !UUID.test(push.apnsId)) return failure("invalid_request", "fix_request", null, "invalid_apns_id");
      if (push.event === "start" && !/^[A-Za-z_][A-Za-z0-9_]{0,99}$/.test(push.attributesType)) {
        return failure("invalid_request", "fix_request", null, "invalid_attributes_type");
      }

      const at = now();
      const body = JSON.stringify(buildLiveActivityPayload(push, at));
      if (Buffer.byteLength(body, "utf8") > APNS_MAX_PAYLOAD_BYTES) return failure("payload_too_large", "fix_request", null, "payload_too_large");

      const request: ApnsHttpRequest = {
        origin: APNS_HOSTS[config.environment],
        path: `/3/device/${token}`,
        headers: buildLiveActivityHeaders({
          providerToken: providerToken(config, at),
          bundleId: config.bundleId,
          priority: push.priority,
          expiresAt: push.expiresAt,
          apnsId: push.apnsId,
        }),
        body,
      };

      let response: ApnsHttpResponse;
      try {
        response = await dependencies.transport.send(request);
      } catch {
        // The transport's error is dropped: it could carry request headers.
        return failure("transport_error", "retry_later", null, null);
      }
      const result = mapApnsResponse(response);
      // A rejected provider token is never reused; the next send signs a fresh one.
      if (result.outcome === "provider_token_rejected") cached = null;
      return result;
    },
  };
}
