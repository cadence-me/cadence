import { createClient as createSupabaseClient, type User } from "@supabase/supabase-js";

import {
  ACCOUNT_DELETION_API_CONFIRMATION,
  resolveAccountDeletionRequest,
} from "@cadence/core/resolvers/account-deletion.resolver";
import {
  AppleRevocationError,
  prepareAppleCodeRevocation,
  prepareAppleRevocation,
  type AppleRevocationDeps,
} from "./apple-sign-in.service";
import { prepareCalendarRevocation, type CalendarCaller } from "./google-calendar.service";
import {
  calendarResponse,
  readCalendarRequestBody,
} from "./google-calendar-request";
import { appleSubject } from "@/lib/auth/apple-sign-in";
import { authRequestUrl } from "@/lib/auth/redirects";
import type { Database } from "@/lib/db/database.types";
import {
  reportMonitoringError,
  reportMonitoringEvent,
} from "@/lib/monitoring/privacy-safe-events";
import { buildAuthFailureRateLimitKey } from "@/lib/security/auth-failure-rate-limits";
import { InMemoryRateLimiter } from "@/lib/security/rate-limiter";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { getSupabaseRuntimeConfig } from "@/lib/supabase/env";
import {
  clearSupabaseAuthCookies,
  createClient,
} from "@/lib/supabase/server";
import { invalidateStableUserData } from "@/lib/cache/stable-user-data.cache";
import type { AccountDeletionActionState } from "@/lib/types/account";

export class AccountDeletionUserError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountDeletionUserError";
  }
}

export class AccountDeletionReauthRequiredError extends AccountDeletionUserError {
  constructor() {
    super("Sign in again before deleting this account.");
    this.name = "AccountDeletionReauthRequiredError";
  }
}

const ACCOUNT_DELETION_FAILURE_MESSAGE =
  "Unable to delete this account. Your account and session are unchanged. Try again.";
const DELETION_CONTEXT = { route: "account_deletion" } as const;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type Env = Readonly<Record<string, string | undefined>>;

/** What happened at Apple (Ticket 333, L-025). Never fails a deletion. */
export type AppleRevocationOutcome = "not_apple" | "revoked" | "no_token" | "failed";
/** What happened at Sequenzy, which keeps a subscriber per account for reminder email. Best effort (D42). */
export type EmailSubscriberOutcome = "deleted" | "not_found" | "not_configured" | "failed";

export type AccountDeletionOutcome =
  | Readonly<{ result: "deleted"; apple: AppleRevocationOutcome; emailSubscriber: EmailSubscriberOutcome }>
  /** The account was already gone: a retry after a lost reply, or a concurrent request. */
  | Readonly<{ result: "already_deleted" }>;

export type AccountDeletionDeps = Readonly<{
  env?: Env;
  /** Sequenzy and Apple requests. Tests inject a fake; nothing reaches a provider. */
  fetch?: typeof fetch;
}>;

type DeletionTarget = Readonly<{
  user: User;
  calendarCaller: CalendarCaller;
  /** A fresh Sign in with Apple authorization code from a native client (Ticket 404). */
  appleAuthorizationCode?: unknown;
  /** The Apple client ID that code was issued to. Absent: the web Services ID. */
  appleClientId?: unknown;
}>;

/**
 * The one deletion path for the web Server Action and the bearer API (Ticket 404, D42).
 * Order, so a failure leaves the account either whole or gone:
 * 1. verify the user through the service role (gone already: `already_deleted`);
 * 2. read what must be revoked after, because those rows cascade with the user;
 * 3. delete the Auth user, which cascades every user-owned row;
 * 4. clean up external services best effort (Sequenzy subscriber, Google Calendar,
 *    and Sign in with Apple) so a provider outage never blocks account deletion.
 */
async function deleteAccount(
  target: DeletionTarget,
  deps: AccountDeletionDeps = {},
): Promise<AccountDeletionOutcome> {
  const { user } = target;
  const env = deps.env ?? process.env;
  const serviceRole = createAccountDeletionClient();
  if ((await verifyAccountDeletionClient(serviceRole, user.id)) === "gone") {
    return { result: "already_deleted" };
  }
  assertDeletionFailureCanaryInactive(user.id, env);

  const revokeCalendar = await prepareCalendarRevocation(target.calendarCaller).catch(() => null);
  const appleIdentities = user.identities?.filter((identity) => identity.provider === "apple") ?? [];
  const hasApple = appleIdentities.length > 0;
  const appleDeps: AppleRevocationDeps = { env, fetch: deps.fetch };
  let revokeApple = hasApple
    ? await prepareAppleRevocation(user.id).catch((error: unknown) => {
        reportMonitoringError("account_deletion_apple_token_read_failed", error, DELETION_CONTEXT);
        return null;
      })
    : null;
  if (hasApple && !revokeApple && target.appleAuthorizationCode !== undefined) {
    const subjects = appleIdentities.map(appleSubject).filter((subject): subject is string => Boolean(subject));
    revokeApple = prepareAppleCodeRevocation(
      { code: target.appleAuthorizationCode, clientId: target.appleClientId, subjects },
      appleDeps,
    );
  }
  if (hasApple && !revokeApple) {
    reportMonitoringEvent({ name: "account_deletion_apple_token_absent", severity: "warning", context: DELETION_CONTEXT });
  }

  const { error: deleteError } = await deleteAuthUser(serviceRole, user.id);
  if (deleteError) {
    if (isUserNotFound(deleteError)) return { result: "already_deleted" };
    throw new AccountDeletionUserError(ACCOUNT_DELETION_FAILURE_MESSAGE);
  }

  // Auth deletion cascades local credentials before any external cleanup or revocation.
  // Sequenzy subscriber deletion runs best effort (D42): a provider outage must never
  // block a person from deleting their Cadence account.
  const emailSubscriber = await deleteEmailSubscriber(user.id, env, deps.fetch);

  // Hevy, Outlook, and iCloud connections, sealed credentials, and attempts also
  // cascade with the Auth user (Ticket 235). None documents app-side revocation,
  // so no provider call follows; a failed deletion above leaves them intact.
  try { await revokeCalendar?.(); }
  catch { /* A provider outage must not turn completed deletion into a retry. */ }

  // Ticket 333 (L-025): revoke Cadence's Sign in with Apple authorization with the
  // refresh token kept at sign-in, or the one a native client's fresh code gave.
  // A failure is reported, never retried by the person.
  let apple: AppleRevocationOutcome = hasApple ? "no_token" : "not_apple";
  if (revokeApple) {
    try {
      await revokeApple();
      apple = "revoked";
    } catch (error) {
      apple = "failed";
      reportMonitoringEvent({
        name: "account_deletion_apple_revocation_failed",
        severity: "warning",
        context: { ...DELETION_CONTEXT, reason: error instanceof AppleRevocationError ? error.code : "unknown" },
      });
    }
  }

  try {
    invalidateStableUserData(user.id);
  } catch {
    // The deleted account cannot retry a local cache invalidation failure.
  }
  return { result: "deleted", apple, emailSubscriber };
}

export async function deleteCurrentAccountFromFormData(
  formData: FormData,
  deps: Readonly<{ nowMs?: number }> = {},
): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
    error,
  } = await supabase.auth.getUser();

  if (error || !user) {
    throw new AccountDeletionUserError(
      "Sign in again before deleting this account.",
    );
  }

  assertExportAcknowledged(formData);

  const { data: claimsData } = await supabase.auth.getClaims();
  const decision = resolveAccountDeletionRequest({
    confirmation: formData.get("confirmation"),
    claims: claimsData?.claims ?? null,
    nowSeconds: Math.floor((deps.nowMs ?? Date.now()) / 1000),
  });
  if (!decision.accepted) {
    if (decision.reason === "confirmation_required") {
      throw new AccountDeletionUserError(
        `Type ${ACCOUNT_DELETION_API_CONFIRMATION} to confirm account deletion.`,
      );
    }
    await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
    throw new AccountDeletionReauthRequiredError();
  }

  await deleteAccount({ user, calendarCaller: { client: supabase, user } });

  // Hard Auth deletion removes Auth session rows and refresh capability. This
  // final sign-out best-effort clears the current browser's cookie-backed state.
  try {
    await supabase.auth.signOut({ scope: "global" });
  } catch {
    // The account is already deleted. Do not present an impossible retry.
  }

  try {
    await clearSupabaseAuthCookies();
  } catch {
    // Auth deletion succeeded. The issued JWT expires on its configured bound.
  }
}

// --- Ticket 404: the bearer account deletion API ------------------------------------

/** Every answer of POST /api/account/delete. Clients map `result` or `error` to their own text. */
export type AccountDeletionApiResponse =
  | AccountDeletionOutcome
  | Readonly<{
      error:
        | "unauthenticated"
        | "invalid_request"
        | "confirmation_required"
        | "reauth_required"
        | "rate_limited"
        | "unavailable"
        | "deletion_failed";
      retryAfterSeconds?: number;
    }>;

/** Incident lever: `1` turns the API off (503) without touching the web action. */
export const ACCOUNT_DELETION_API_KILL_SWITCH = "CADENCE_DISABLE_ACCOUNT_DELETION_API";

const NATIVE_ORIGINS = new Set(["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost"]);
const MAX_AUTHORIZATION_LENGTH = 16_384;
const MAX_BODY_BYTES = 8_192;

/** Failed bearer checks per address, as on the other bearer routes. */
const authFailureLimiter = new InMemoryRateLimiter({ maxAttempts: 5, windowMs: 60_000 });
/** Deletion attempts per account: enough for a retry after a lost reply. */
const attemptLimiter = new InMemoryRateLimiter({ maxAttempts: 5, windowMs: 10 * 60_000 });

export function resetAccountDeletionLimitersForTests(): void {
  authFailureLimiter.clear();
  attemptLimiter.clear();
}

type BearerCaller =
  | Readonly<{ kind: "user"; caller: CalendarCaller; token: string }>
  | Readonly<{ kind: "gone" }>
  | Readonly<{ kind: "refused" }>;

/**
 * Bearer only: the web deletes through its Server Action. The Supabase Auth server
 * verifies the token's signature before it looks the user up, so `user_not_found`
 * means a genuine token whose account no longer exists.
 */
async function authenticateBearer(request: Request): Promise<BearerCaller> {
  const authorization = request.headers.get("authorization");
  const origin = request.headers.get("origin");
  if (
    !authorization?.startsWith("Bearer ") ||
    authorization.length > MAX_AUTHORIZATION_LENGTH ||
    (origin && origin !== authRequestUrl(request).origin && !NATIVE_ORIGINS.has(origin))
  ) {
    return { kind: "refused" };
  }
  const token = authorization.slice(7).trim();
  if (!token) return { kind: "refused" };
  try {
    const config = getSupabaseRuntimeConfig();
    const client = createSupabaseClient<Database>(config.url, config.publishableKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.auth.getUser(token);
    // Only the Auth server's own code counts. A bare 404 (a wrong URL, a proxy) says
    // nothing about the token, so it must never produce a success-shaped answer.
    if (error && (error as { code?: unknown }).code === "user_not_found") return { kind: "gone" };
    if (error || !data.user) return { kind: "refused" };
    return { kind: "user", caller: { client, user: data.user, via: "bearer" }, token };
  } catch {
    return { kind: "refused" };
  }
}

/** The claims of a token the Auth server just accepted; only `amr` is read from them. */
function acceptedTokenClaims(token: string): unknown {
  try {
    return JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

/**
 * POST /api/account/delete (Ticket 404): a signed-in native client deletes the
 * account after the person signed in again and typed `DELETE`. Body:
 * `{ "confirmation": "DELETE", "appleAuthorizationCode"?: string, "appleClientId"?: string }`.
 * Safe to retry: a call for an account already deleted answers `already_deleted` while
 * the access token is unexpired. After it expires the answer is 401 `unauthenticated`,
 * and signing in again shows the account is gone.
 */
export async function deleteAccountFromBearerRequest(
  request: Request,
  deps: AccountDeletionDeps & Readonly<{ nowMs?: number }> = {},
): Promise<Response> {
  const respond = (body: AccountDeletionApiResponse, status = 200) => calendarResponse(request, body, status);
  const ipKey = buildAuthFailureRateLimitKey("account_deletion", request.headers);
  const ipLimit = authFailureLimiter.check(ipKey);
  if (!ipLimit.allowed) return respond({ error: "rate_limited", retryAfterSeconds: ipLimit.retryAfterSeconds }, 429);

  const bearer = await authenticateBearer(request);
  if (bearer.kind === "refused") {
    authFailureLimiter.recordFailure(ipKey);
    return respond({ error: "unauthenticated" }, 401);
  }
  if (bearer.kind === "gone") return respond({ result: "already_deleted" });

  const env = deps.env ?? process.env;
  if (env[ACCOUNT_DELETION_API_KILL_SWITCH] === "1") return respond({ error: "unavailable" }, 503);

  const { caller, token } = bearer;
  const attempt = attemptLimiter.recordFailure(`account_deletion:${caller.user.id}`);
  if (!attempt.allowed) return respond({ error: "rate_limited", retryAfterSeconds: attempt.retryAfterSeconds }, 429);

  let body: Record<string, unknown>;
  try {
    const value = await readCalendarRequestBody(request, MAX_BODY_BYTES);
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("invalid");
    body = value as Record<string, unknown>;
  } catch {
    return respond({ error: "invalid_request" }, 400);
  }

  const decision = resolveAccountDeletionRequest({
    confirmation: body.confirmation,
    claims: acceptedTokenClaims(token),
    nowSeconds: Math.floor((deps.nowMs ?? Date.now()) / 1000),
  });
  if (!decision.accepted) {
    return respond({ error: decision.reason }, decision.reason === "reauth_required" ? 403 : 400);
  }

  try {
    const outcome = await deleteAccount(
      {
        user: caller.user,
        calendarCaller: caller,
        appleAuthorizationCode: body.appleAuthorizationCode,
        appleClientId: body.appleClientId,
      },
      deps,
    );
    reportMonitoringEvent({
      name: "account_deletion_api_completed",
      context: {
        ...DELETION_CONTEXT,
        result: outcome.result,
        apple: outcome.result === "deleted" ? outcome.apple : null,
        email_subscriber: outcome.result === "deleted" ? outcome.emailSubscriber : null,
      },
    });
    return respond(outcome);
  } catch (error) {
    reportMonitoringEvent({
      name: "account_deletion_api_failed",
      severity: "warning",
      context: { ...DELETION_CONTEXT, error_name: error instanceof Error ? error.name : "unknown" },
    });
    return respond({ error: "deletion_failed" }, 503);
  }
}

// --- Sequenzy subscriber ------------------------------------------------------------

const DEFAULT_SEQUENZY_API_URL = "https://api.sequenzy.com";

/**
 * Reminder email sends name the subscriber by the account ID (`subscriberExternalId`),
 * so the subscriber is deleted by external ID:
 * `DELETE /api/v1/subscribers/external?externalId=…` (Sequenzy API reference, read
 * December 10, 2026). 404 means there is none. No key: Cadence never sent email here.
 */
async function deleteEmailSubscriber(
  userId: string,
  env: Env,
  fetcher: typeof fetch = fetch,
): Promise<EmailSubscriberOutcome> {
  const apiKey = env.SEQUENZY_API_KEY?.trim();
  if (!apiKey) return "not_configured";
  const base = (env.SEQUENZY_API_URL?.trim() || DEFAULT_SEQUENZY_API_URL).replace(/\/+$/, "");
  const url = new URL(`${base}${base.endsWith("/api/v1") ? "" : "/api/v1"}/subscribers/external`);
  url.searchParams.set("externalId", userId);
  let status: number;
  try {
    const response = await fetcher(url, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${apiKey}` },
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    status = response.status;
  } catch {
    status = 0;
  }
  if (status >= 200 && status < 300) return "deleted";
  if (status === 404) return "not_found";
  reportMonitoringEvent({
    name: "account_deletion_email_subscriber_failed",
    severity: "warning",
    context: { ...DELETION_CONTEXT, status },
  });
  return "failed";
}

// --- Shared checks ------------------------------------------------------------------

function isUserNotFound(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  return code === "user_not_found" || status === 404;
}

function assertDeletionFailureCanaryInactive(userId: string, env: Env): void {
  const configuredUserId = env.CADENCE_ACCOUNT_DELETION_FAILURE_CANARY_USER_ID;

  if (!configuredUserId) {
    return;
  }

  if (!UUID_PATTERN.test(configuredUserId) || configuredUserId === userId) {
    throw new AccountDeletionUserError(ACCOUNT_DELETION_FAILURE_MESSAGE);
  }
}

export function accountDeletionErrorToActionState(
  error: unknown,
): AccountDeletionActionState {
  return {
    status: "error",
    message:
      error instanceof Error
        ? error.message
        : "Unable to delete this account.",
  };
}

function assertExportAcknowledged(formData: FormData): void {
  if (formData.get("confirm_export") === "yes") {
    return;
  }

  throw new AccountDeletionUserError(
    "Acknowledge the export reminder before deleting this account.",
  );
}

function createAccountDeletionClient(): ReturnType<
  typeof createServiceRoleClient
> {
  try {
    return createServiceRoleClient();
  } catch {
    throw new AccountDeletionUserError(
      "Account deletion is temporarily unavailable. Your account and session are unchanged. Try again later.",
    );
  }
}

async function verifyAccountDeletionClient(
  serviceRole: ReturnType<typeof createServiceRoleClient>,
  userId: string,
): Promise<"present" | "gone"> {
  try {
    const { data, error } = await serviceRole.auth.admin.getUserById(userId);
    if (error && isUserNotFound(error)) return "gone";

    if (error || data.user?.id !== userId) {
      throw error ?? new Error("Authenticated user mismatch.");
    }
    return "present";
  } catch {
    throw new AccountDeletionUserError(
      "Unable to verify account deletion. Your account and session are unchanged. Try again.",
    );
  }
}

async function deleteAuthUser(
  serviceRole: ReturnType<typeof createServiceRoleClient>,
  userId: string,
) {
  try {
    return await serviceRole.auth.admin.deleteUser(userId);
  } catch {
    throw new AccountDeletionUserError(ACCOUNT_DELETION_FAILURE_MESSAGE);
  }
}
