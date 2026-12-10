import { createHash, createPublicKey, verify as verifySignature, type JsonWebKey } from "node:crypto";

import {
  resolveAppleNotification,
  type AppleNotificationDecision,
} from "@cadence/core/resolvers/account-deletion.resolver";

import { reportMonitoringEvent } from "@/lib/monitoring/privacy-safe-events";
import { buildAuthFailureRateLimitKey } from "@/lib/security/auth-failure-rate-limits";
import { InMemoryRateLimiter } from "@/lib/security/rate-limiter";
import {
  forgetAppleSignInToken,
  readAppleSignInTokens,
  receiveAppleNotification,
  storeAppleSignInToken,
  type AppleNotificationReceipt,
} from "@/lib/db/apple-sign-in.repo";
import {
  openServerSecret,
  readConnectorCredentialConfig,
  sealServerSecret,
  type ConnectorCredentialConfig,
} from "./connector-credentials";
import { readCalendarRequestBody } from "./google-calendar-request";

// Ticket 333 (D31.2, L-025). Supabase Auth gives Apple's refresh token to the
// sign-in callback once and keeps none. Cadence seals it with the connector key so
// account deletion can revoke Cadence's Sign in with Apple authorization.

export const APPLE_REVOKE_URL = "https://appleid.apple.com/auth/revoke";
export const APPLE_TOKEN_URL = "https://appleid.apple.com/auth/token";
export const APPLE_KEYS_URL = "https://appleid.apple.com/auth/keys";

/** The Services ID and the 6-month client secret, the same values the Supabase Apple provider holds. */
export type AppleRevocationConfig = Readonly<{
  clientId: string;
  clientSecret: string;
}>;

type Env = Readonly<Record<string, string | undefined>>;

export function readAppleRevocationConfig(
  env: Env = process.env,
): AppleRevocationConfig | null {
  const clientId = env.APPLE_SIGN_IN_SERVICES_ID?.trim();
  const clientSecret = env.APPLE_SIGN_IN_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/**
 * Ticket 404: a native app (the future iPhone app) gets authorization codes issued to
 * its bundle ID, which needs its own client secret. Unset: codes are exchanged with
 * the web Services ID above, which fits codes from the web flow the Mac uses.
 */
export function readAppleNativeClientConfig(
  env: Env = process.env,
): AppleRevocationConfig | null {
  const clientId = env.APPLE_SIGN_IN_NATIVE_CLIENT_ID?.trim();
  const clientSecret = env.APPLE_SIGN_IN_NATIVE_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function appleSubjectDigest(subject: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["cadence-apple-sign-in-v1", subject]))
    .digest("hex");
}

function associatedData(userId: string, subjectDigest: string): Buffer {
  return Buffer.from(
    JSON.stringify(["cadence-apple-sign-in-v1", "refresh", userId, subjectDigest]),
  );
}

function validToken(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 16_384 &&
    value.trim() === value &&
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

export type KeepAppleTokenResult = "kept" | "not_configured" | "invalid";

export async function keepAppleRefreshToken(
  input: Readonly<{ userId: string; subject: string; refreshToken: string }>,
  env: Env = process.env,
): Promise<KeepAppleTokenResult> {
  const config = readConnectorCredentialConfig(env);
  if (!config) return "not_configured";
  if (!validToken(input.refreshToken) || !input.subject) return "invalid";

  const digest = appleSubjectDigest(input.subject);
  await storeAppleSignInToken(
    input.userId,
    digest,
    sealServerSecret(config, input.refreshToken, associatedData(input.userId, digest)),
  );
  return "kept";
}

export type AppleRevocationErrorCode =
  | "not_configured"
  | "unreadable_token"
  | "provider_refused"
  | "provider_unavailable"
  | "code_exchange_failed"
  | "code_subject_mismatch";

export class AppleRevocationError extends Error {
  constructor(
    readonly code: AppleRevocationErrorCode,
    readonly status: number | null = null,
  ) {
    super(code);
    this.name = "AppleRevocationError";
  }
}

export type AppleRevocationDeps = Readonly<{
  env?: Env;
  fetch?: typeof fetch;
  revokeUrl?: string;
}>;

/**
 * Reads and opens every kept token before the Auth user is deleted (the rows
 * cascade with it) and returns the revocation to run after. Null: nothing kept.
 */
export async function prepareAppleRevocation(
  userId: string,
  deps: AppleRevocationDeps = {},
): Promise<(() => Promise<void>) | null> {
  const rows = await readAppleSignInTokens(userId);
  if (rows.length === 0) return null;

  const env = deps.env ?? process.env;
  const keyConfig = readConnectorCredentialConfig(env);
  const apple = readAppleRevocationConfig(env);
  if (!keyConfig || !apple) {
    return async () => {
      throw new AppleRevocationError("not_configured");
    };
  }

  const tokens = rows.map((row) =>
    openToken(keyConfig, userId, row.subjectDigest, row.sealedRefreshToken),
  );

  return async () => {
    const outcomes = await Promise.allSettled(
      tokens.map((token) =>
        token === null
          ? Promise.reject(new AppleRevocationError("unreadable_token"))
          : revokeAppleRefreshToken(apple, token, deps),
      ),
    );
    const failed = outcomes.find((outcome) => outcome.status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
  };
}

/**
 * Ticket 334: removing Apple as a sign-in method. Reads and opens the token kept for
 * this Apple identity (call it before the unlink) and returns the step to run after
 * a successful unlink: revoke at Apple, then forget the row. The row is forgotten even
 * when Apple refuses or is unreachable, because the identity is no longer on the
 * account; the revocation error is then thrown for the caller to report. Null: nothing
 * kept for this identity.
 */
export async function prepareAppleTokenForget(
  userId: string,
  subject: string,
  deps: AppleRevocationDeps = {},
): Promise<(() => Promise<void>) | null> {
  const digest = appleSubjectDigest(subject);
  const row = (await readAppleSignInTokens(userId)).find((item) => item.subjectDigest === digest);
  if (!row) return null;

  const env = deps.env ?? process.env;
  const keyConfig = readConnectorCredentialConfig(env);
  const apple = readAppleRevocationConfig(env);
  const token = keyConfig ? openToken(keyConfig, userId, digest, row.sealedRefreshToken) : null;

  return async () => {
    let revokeError: unknown = null;
    try {
      if (!keyConfig || !apple) throw new AppleRevocationError("not_configured");
      if (token === null) throw new AppleRevocationError("unreadable_token");
      await revokeAppleRefreshToken(apple, token, deps);
    } catch (error) {
      revokeError = error;
    }
    await forgetAppleSignInToken(userId, digest);
    if (revokeError) throw revokeError;
  };
}

function openToken(
  config: ConnectorCredentialConfig,
  userId: string,
  subjectDigest: string,
  sealed: string,
): string | null {
  try {
    return openServerSecret(config, sealed, associatedData(userId, subjectDigest));
  } catch {
    return null;
  }
}

/** Apple returns 200 for a revoked token and for one that was already invalid. */
export async function revokeAppleRefreshToken(
  config: AppleRevocationConfig,
  refreshToken: string,
  deps: AppleRevocationDeps = {},
): Promise<void> {
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    token: refreshToken,
    token_type_hint: "refresh_token",
  });
  let response: Response;
  try {
    response = await (deps.fetch ?? fetch)(deps.revokeUrl ?? APPLE_REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new AppleRevocationError("provider_unavailable");
  }
  if (!response.ok) {
    throw new AppleRevocationError(
      response.status >= 500 ? "provider_unavailable" : "provider_refused",
      response.status,
    );
  }
}

// --- Ticket 404: a fresh authorization code from a native client --------------------

const MAX_AUTHORIZATION_CODE_LENGTH = 1024;

function jwtPayload(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * The client an authorization code was issued to. A code is bound to its client, so
 * the caller names it: absent means the web Services ID (the flow the Mac uses), and a
 * named client must be one of the two Cadence configured. Null: no such client here.
 */
function appleCodeClientConfig(env: Env, clientId: unknown): AppleRevocationConfig | null {
  const configs = [readAppleRevocationConfig(env), readAppleNativeClientConfig(env)].filter(
    (config): config is AppleRevocationConfig => config !== null,
  );
  if (clientId === undefined) return configs[0] ?? null;
  return configs.find((config) => config.clientId === clientId) ?? null;
}

/**
 * For an Apple account with no kept refresh token, a native client can send a fresh
 * Sign in with Apple authorization code with the deletion request. Returns the step to
 * run after the Auth user is deleted: exchange the code at Apple, then revoke the
 * refresh token it gave. Nothing is exchanged before the deletion succeeds, so a failed
 * deletion never leaves a new, unrevoked Apple token behind; the code lives five
 * minutes, far longer than one request. The ID token comes straight from Apple over
 * TLS, so its `sub` is read without a signature check, as Google's userinfo is: it must
 * be one of the account's Apple identities (read before the deletion), so a code for
 * another Apple ID is never used. The step throws an `AppleRevocationError` and the
 * caller records the outcome. Null: no usable code.
 */
export function prepareAppleCodeRevocation(
  input: Readonly<{ code: unknown; clientId?: unknown; subjects: readonly string[] }>,
  deps: AppleRevocationDeps & { tokenUrl?: string } = {},
): (() => Promise<void>) | null {
  const code = input.code;
  if (typeof code !== "string" || code.length > MAX_AUTHORIZATION_CODE_LENGTH || !validToken(code)) return null;
  const config = appleCodeClientConfig(deps.env ?? process.env, input.clientId);

  return async () => {
    if (!config) throw new AppleRevocationError("not_configured");
    let response: Response;
    try {
      response = await (deps.fetch ?? fetch)(deps.tokenUrl ?? APPLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code,
          grant_type: "authorization_code",
        }),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      throw new AppleRevocationError("provider_unavailable");
    }
    const body: unknown = await response.json().catch(() => null);
    const tokens = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
    const refreshToken = tokens.refresh_token;
    const idToken = tokens.id_token;
    if (!response.ok || typeof refreshToken !== "string" || !validToken(refreshToken) || typeof idToken !== "string") {
      throw new AppleRevocationError("code_exchange_failed", response.status);
    }
    const subject = jwtPayload(idToken)?.sub;
    if (typeof subject !== "string" || !input.subjects.includes(subject)) {
      throw new AppleRevocationError("code_subject_mismatch");
    }
    await revokeAppleRefreshToken(config, refreshToken, deps);
  };
}

// --- Ticket 404: Sign in with Apple server-to-server notifications ------------------

/** Client IDs (Services ID, bundle IDs) whose notifications Cadence accepts. Unset: off. */
export function readAppleNotificationAudiences(env: Env = process.env): string[] | null {
  const audiences = (env.APPLE_SIGN_IN_NOTIFICATION_AUDIENCES ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  return audiences.length > 0 ? audiences : null;
}

type AppleKey = Readonly<{ kid: string; jwk: JsonWebKey }>;

const KEYS_TTL_MS = 60 * 60 * 1000;
const KEYS_MIN_REFRESH_MS = 60 * 1000;
let keyCache: { keys: AppleKey[]; fetchedAt: number } | null = null;
/** One fetch serves every request that arrives while it is in flight. */
let keyRefresh: Promise<AppleKey[]> | null = null;

export function resetAppleKeyCacheForTests(): void {
  keyCache = null;
  keyRefresh = null;
}

async function fetchAppleKeys(fetcher: typeof fetch, url: string): Promise<AppleKey[]> {
  const response = await fetcher(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error("apple_keys_unavailable");
  const body: unknown = await response.json();
  const keys = body && typeof body === "object" ? (body as { keys?: unknown }).keys : null;
  if (!Array.isArray(keys)) throw new Error("apple_keys_unavailable");
  return keys
    .filter((key): key is JsonWebKey & { kid: string } =>
      Boolean(key) && typeof key === "object" && key.kty === "RSA" && typeof key.kid === "string" && typeof key.n === "string" && typeof key.e === "string")
    .map((key) => ({ kid: key.kid, jwk: { kty: "RSA", n: key.n, e: key.e } }));
}

async function appleKey(kid: string, fetcher: typeof fetch, url: string, nowMs: number): Promise<JsonWebKey | null> {
  const fresh = keyCache && nowMs - keyCache.fetchedAt < KEYS_TTL_MS;
  let found = fresh ? keyCache!.keys.find((key) => key.kid === kid) : undefined;
  // An unknown kid refetches, at most once a minute, so a rotated key is picked up
  // and a flood of made-up kids cannot hammer Apple.
  if (!found && (!keyCache || nowMs - keyCache.fetchedAt >= KEYS_MIN_REFRESH_MS || !fresh)) {
    keyRefresh ??= fetchAppleKeys(fetcher, url).finally(() => {
      keyRefresh = null;
    });
    keyCache = { keys: await keyRefresh, fetchedAt: nowMs };
    found = keyCache.keys.find((key) => key.kid === kid);
  }
  return found?.jwk ?? null;
}

const MAX_NOTIFICATION_JWT_LENGTH = 8192;

/** Verifies an RS256 JWT against Apple's keys. Returns its claims, or null. */
export async function verifyAppleSignedJwt(
  token: string,
  deps: Readonly<{ fetch?: typeof fetch; keysUrl?: string; nowMs?: number }> = {},
): Promise<unknown> {
  if (token.length > MAX_NOTIFICATION_JWT_LENGTH) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((part) => !/^[A-Za-z0-9_-]+$/.test(part))) return null;
  const [encodedHeader, encodedPayload, encodedSignature] = parts as [string, string, string];
  let header: Record<string, unknown>;
  let claims: unknown;
  try {
    header = JSON.parse(Buffer.from(encodedHeader, "base64url").toString("utf8")) as Record<string, unknown>;
    claims = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string" || header.kid.length > 128) return null;
  const jwk = await appleKey(header.kid, deps.fetch ?? fetch, deps.keysUrl ?? APPLE_KEYS_URL, deps.nowMs ?? Date.now());
  if (!jwk) return null;
  try {
    const valid = verifySignature(
      "RSA-SHA256",
      Buffer.from(`${encodedHeader}.${encodedPayload}`),
      createPublicKey({ key: jwk, format: "jwk" }),
      Buffer.from(encodedSignature, "base64url"),
    );
    return valid ? claims : null;
  } catch {
    return null;
  }
}

/**
 * Records one acting notification by its `jti` digest and, on its first delivery only,
 * forgets every kept Apple token for its subject, whichever account holds it. One
 * database transaction (`apple_sign_in_receive_notification`).
 */
export type ForgetAppleSubjectTokens = (input: Readonly<{
  jtiDigest: string;
  type: "consent-revoked" | "account-delete";
  subjectDigest: string;
}>) => Promise<AppleNotificationReceipt>;

/** Apple's `jti` is kept only as this digest, so a receipt says nothing about the person. */
export function appleNotificationJtiDigest(jti: string): string {
  return createHash("sha256")
    .update(JSON.stringify(["cadence-apple-notification-v1", jti]))
    .digest("hex");
}

function readJti(claims: unknown): string | null {
  const jti = (claims as Record<string, unknown>).jti;
  return typeof jti === "string" && jti.length > 0 && jti.length <= 256 ? jti : null;
}

export type AppleNotificationOutcome =
  | Readonly<{ status: "rejected"; reason: Exclude<AppleNotificationDecision, { ok: true }>["reason"] | "bad_signature" | "missing_jti" }>
  | Readonly<{ status: "accepted"; type: Extract<AppleNotificationDecision, { ok: true }>["type"]; action: AppleNotificationReceipt | "ignored" }>;

/**
 * Handles one notification payload (Apple's signed JWT). Nothing personal is kept or
 * logged: the relay address in email events is dropped by the resolver, Apple's `sub`
 * is only hashed into the token table's digest and the `jti` into the receipt's. A
 * notification without a `jti` is refused, because the receipt is what makes one act
 * once: a replayed `consent-revoked` must not forget a token kept by a later sign-in.
 */
export async function handleAppleNotificationPayload(
  payload: string,
  deps: Readonly<{
    audiences: readonly string[];
    fetch?: typeof fetch;
    keysUrl?: string;
    nowMs?: number;
    forgetSubjectTokens?: ForgetAppleSubjectTokens;
  }>,
): Promise<AppleNotificationOutcome> {
  const nowMs = deps.nowMs ?? Date.now();
  const claims = await verifyAppleSignedJwt(payload, { fetch: deps.fetch, keysUrl: deps.keysUrl, nowMs });
  if (claims === null) return { status: "rejected", reason: "bad_signature" };
  const decision = resolveAppleNotification({ claims, audiences: deps.audiences, nowSeconds: Math.floor(nowMs / 1000) });
  if (!decision.ok) return { status: "rejected", reason: decision.reason };
  const jti = readJti(claims);
  if (jti === null) return { status: "rejected", reason: "missing_jti" };
  if (decision.action === "ignore") return { status: "accepted", type: decision.type, action: "ignored" };
  const forget = deps.forgetSubjectTokens ?? receiveAppleNotification;
  const action = await forget({
    jtiDigest: appleNotificationJtiDigest(jti),
    type: decision.type as "consent-revoked" | "account-delete",
    subjectDigest: appleSubjectDigest(decision.subject),
  });
  return { status: "accepted", type: decision.type, action };
}

/** Bad or unsigned payloads per address; Apple itself sends a handful a day. */
const notificationFailureLimiter = new InMemoryRateLimiter({ maxAttempts: 20, windowMs: 60_000 });

export function resetAppleNotificationLimiterForTests(): void {
  notificationFailureLimiter.clear();
}

const NOTIFICATION_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

/**
 * POST /api/auth/apple-notifications: Apple's server-to-server notification endpoint
 * for Sign in with Apple. Off (404) unless `APPLE_SIGN_IN_NOTIFICATION_AUDIENCES` is
 * set. The signed payload is the only authentication: it is verified before anything
 * else is read. A verified notification answers 200 so Apple does not send it again.
 */
export async function handleAppleNotificationRequest(
  request: Request,
  deps: Readonly<{
    env?: Env;
    fetch?: typeof fetch;
    keysUrl?: string;
    nowMs?: number;
    forgetSubjectTokens?: ForgetAppleSubjectTokens;
  }> = {},
): Promise<Response> {
  const audiences = readAppleNotificationAudiences(deps.env ?? process.env);
  if (!audiences) return new Response(null, { status: 404, headers: NOTIFICATION_HEADERS });
  const limitKey = buildAuthFailureRateLimitKey("apple_notifications", request.headers);
  const limit = notificationFailureLimiter.check(limitKey);
  if (!limit.allowed) {
    return Response.json({ result: "rate_limited" }, {
      status: 429,
      headers: { ...NOTIFICATION_HEADERS, "Retry-After": String(limit.retryAfterSeconds) },
    });
  }

  let payload: unknown;
  try {
    payload = ((await readCalendarRequestBody(request, 16_384)) as { payload?: unknown } | null)?.payload;
  } catch {
    payload = null;
  }
  let outcome: AppleNotificationOutcome;
  try {
    outcome = typeof payload === "string"
      ? await handleAppleNotificationPayload(payload, { ...deps, audiences })
      : { status: "rejected", reason: "invalid_claims" };
  } catch {
    // Apple's keys or the database were unreachable: Apple may send it again.
    reportMonitoringEvent({ name: "apple_notification_unavailable", severity: "warning", context: { route: "/api/auth/apple-notifications" } });
    return Response.json({ result: "unavailable" }, { status: 503, headers: NOTIFICATION_HEADERS });
  }

  if (outcome.status === "rejected") {
    notificationFailureLimiter.recordFailure(limitKey);
    reportMonitoringEvent({
      name: "apple_notification_rejected",
      severity: "warning",
      context: { route: "/api/auth/apple-notifications", reason: outcome.reason },
    });
    return Response.json({ result: "rejected" }, { status: 400, headers: NOTIFICATION_HEADERS });
  }
  reportMonitoringEvent({
    name: "apple_notification_received",
    severity: "info",
    context: { route: "/api/auth/apple-notifications", event_type: outcome.type, action: outcome.action },
  });
  return Response.json({ result: "accepted" }, { status: 200, headers: NOTIFICATION_HEADERS });
}
