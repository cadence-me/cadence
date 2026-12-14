// Ticket 404: the pure rules behind the hosted account deletion API and Sign in with
// Apple server-to-server notifications. Services do the I/O and pass `now` in.

/** The text a native client sends after the person types it (App Store 5.1.1(v) flow). */
export const ACCOUNT_DELETION_API_CONFIRMATION = "DELETE";

/**
 * The newest sign-in may be at most this old, the same bound as changing sign-in
 * methods (Ticket 334, `RECENT_SIGN_IN_SECONDS`): a native client signs the person in
 * again right before it asks to delete the account.
 */
export const ACCOUNT_DELETION_RECENT_SIGN_IN_SECONDS = 15 * 60;

/** Tolerated clock difference for sign-in and notification times. */
export const CLOCK_SKEW_SECONDS = 60;

export type AccountDeletionRequestDecision =
  | Readonly<{ accepted: true }>
  | Readonly<{ accepted: false; reason: "confirmation_required" | "reauth_required" }>;

/** The newest `amr[].timestamp` of a Supabase access token's claims, or null. */
export function newestSignInSeconds(claims: unknown): number | null {
  const amr = claims && typeof claims === "object" ? (claims as { amr?: unknown }).amr : null;
  if (!Array.isArray(amr)) return null;
  const times = amr
    .map((entry) => (entry && typeof entry === "object" ? (entry as { timestamp?: unknown }).timestamp : null))
    .filter((time): time is number => typeof time === "number" && Number.isFinite(time));
  return times.length === 0 ? null : Math.max(...times);
}

/**
 * Whether a bearer deletion request may go ahead: the typed confirmation is exactly
 * `DELETE` (surrounding spaces ignored, case kept), and the token's newest sign-in is
 * recent and not in the future. Confirmation is checked first, so a client learns
 * what the person must type before it asks them to sign in again.
 */
export function resolveAccountDeletionRequest(input: Readonly<{
  confirmation: unknown;
  claims: unknown;
  nowSeconds: number;
  maxAgeSeconds?: number;
}>): AccountDeletionRequestDecision {
  if (typeof input.confirmation !== "string" || input.confirmation.trim() !== ACCOUNT_DELETION_API_CONFIRMATION) {
    return { accepted: false, reason: "confirmation_required" };
  }
  const signedInAt = newestSignInSeconds(input.claims);
  const maxAge = input.maxAgeSeconds ?? ACCOUNT_DELETION_RECENT_SIGN_IN_SECONDS;
  if (
    signedInAt === null ||
    signedInAt > input.nowSeconds + CLOCK_SKEW_SECONDS ||
    input.nowSeconds - signedInAt > maxAge
  ) {
    return { accepted: false, reason: "reauth_required" };
  }
  return { accepted: true };
}

// --- Sign in with Apple server-to-server notifications ---------------------------

export const APPLE_ISSUER = "https://appleid.apple.com";

/** A notification older than this is refused even when it carries no `exp`. */
export const APPLE_NOTIFICATION_MAX_AGE_SECONDS = 60 * 60;

export type AppleNotificationType =
  | "email-disabled"
  | "email-enabled"
  | "consent-revoked"
  | "account-delete";

/**
 * What Cadence does for each event. D31 and L-025 decide no account change on an
 * Apple-side event, so the conservative choice applies: `consent-revoked` and
 * `account-delete` forget the kept Apple refresh token (it no longer works) and keep
 * the Apple sign-in method and the account; the relay events record nothing.
 */
export type AppleNotificationAction = "forget_token" | "ignore";

export type AppleNotificationDecision =
  | Readonly<{ ok: true; type: AppleNotificationType; subject: string; action: AppleNotificationAction }>
  | Readonly<{ ok: false; reason: "invalid_claims" | "wrong_issuer" | "wrong_audience" | "expired" | "not_yet_valid" | "invalid_event" }>;

const ACTIONS: Record<AppleNotificationType, AppleNotificationAction> = {
  "email-disabled": "ignore",
  "email-enabled": "ignore",
  "consent-revoked": "forget_token",
  "account-delete": "forget_token",
};

function isAppleNotificationType(value: unknown): value is AppleNotificationType {
  return typeof value === "string" && Object.hasOwn(ACTIONS, value);
}

function readEvents(value: unknown): Record<string, unknown> | null {
  // Apple sends `events` as a JSON string; accept an object too.
  let events = value;
  if (typeof events === "string") {
    if (events.length > 4096) return null;
    try {
      events = JSON.parse(events);
    } catch {
      return null;
    }
  }
  return events && typeof events === "object" && !Array.isArray(events) ? (events as Record<string, unknown>) : null;
}

/**
 * Checks the claims of a notification whose signature the service already verified
 * against Apple's keys: issuer, audience (one of Cadence's client IDs), expiry or
 * age, and the event. Returns only the event type, Apple's `sub` and the action:
 * the relay address and other personal fields are dropped here.
 */
export function resolveAppleNotification(input: Readonly<{
  claims: unknown;
  audiences: readonly string[];
  nowSeconds: number;
}>): AppleNotificationDecision {
  const claims = input.claims;
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return { ok: false, reason: "invalid_claims" };
  const { iss, aud, exp, iat } = claims as Record<string, unknown>;
  if (iss !== APPLE_ISSUER) return { ok: false, reason: "wrong_issuer" };
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (!audiences.some((value) => typeof value === "string" && input.audiences.includes(value))) {
    return { ok: false, reason: "wrong_audience" };
  }
  if (typeof iat !== "number" || !Number.isFinite(iat)) return { ok: false, reason: "invalid_claims" };
  if (iat > input.nowSeconds + CLOCK_SKEW_SECONDS) return { ok: false, reason: "not_yet_valid" };
  if (exp !== undefined) {
    if (typeof exp !== "number" || !Number.isFinite(exp)) return { ok: false, reason: "invalid_claims" };
    if (exp + CLOCK_SKEW_SECONDS <= input.nowSeconds) return { ok: false, reason: "expired" };
  }
  if (input.nowSeconds - iat > APPLE_NOTIFICATION_MAX_AGE_SECONDS) return { ok: false, reason: "expired" };

  const events = readEvents((claims as Record<string, unknown>).events);
  const type = events?.type;
  const subject = events?.sub;
  if (!isAppleNotificationType(type) || typeof subject !== "string" || subject.length === 0 || subject.length > 256) {
    return { ok: false, reason: "invalid_event" };
  }
  return { ok: true, type, subject, action: ACTIONS[type] };
}
