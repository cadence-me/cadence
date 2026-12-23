import { isIP } from "node:net";

import { InMemoryRateLimiter } from "@/lib/security/rate-limiter";

const AUTH_FAILURE_LIMIT = 5;
const AUTH_FAILURE_WINDOW_MS = 60_000;
const UNKNOWN_CLIENT_IP = "unknown";

export const pushSubscribeAuthFailureLimiter = new InMemoryRateLimiter({
  maxAttempts: AUTH_FAILURE_LIMIT,
  windowMs: AUTH_FAILURE_WINDOW_MS,
});

export const reminderProcessAuthFailureLimiter = new InMemoryRateLimiter({
  maxAttempts: AUTH_FAILURE_LIMIT,
  windowMs: AUTH_FAILURE_WINDOW_MS,
});

export const occurrenceSyncAuthFailureLimiter = new InMemoryRateLimiter({
  maxAttempts: AUTH_FAILURE_LIMIT,
  windowMs: AUTH_FAILURE_WINDOW_MS,
});

/** Ticket 277: the leave reminder job's cron route. */
export const leaveReminderProcessAuthFailureLimiter = new InMemoryRateLimiter({
  maxAttempts: AUTH_FAILURE_LIMIT,
  windowMs: AUTH_FAILURE_WINDOW_MS,
});

/** Ticket 321: the connector completion job's cron route. */
export const connectorCompletionProcessAuthFailureLimiter = new InMemoryRateLimiter({
  maxAttempts: AUTH_FAILURE_LIMIT,
  windowMs: AUTH_FAILURE_WINDOW_MS,
});

export const coachSignalsProcessAuthFailureLimiter = new InMemoryRateLimiter({
  maxAttempts: AUTH_FAILURE_LIMIT,
  windowMs: AUTH_FAILURE_WINDOW_MS,
});

/** Ticket 307: the one-off Daily Brief Calendar grant retirement route. */
export const agentCalendarRetirementAuthFailureLimiter = new InMemoryRateLimiter({
  maxAttempts: AUTH_FAILURE_LIMIT,
  windowMs: AUTH_FAILURE_WINDOW_MS,
});

export function buildAuthFailureRateLimitKey(
  scope: string,
  headers: Pick<Headers, "get">,
): string {
  return `${scope}:${getClientIp(headers)}`;
}

export function resetAuthFailureRateLimitersForTests(): void {
  pushSubscribeAuthFailureLimiter.clear();
  reminderProcessAuthFailureLimiter.clear();
  occurrenceSyncAuthFailureLimiter.clear();
  leaveReminderProcessAuthFailureLimiter.clear();
  connectorCompletionProcessAuthFailureLimiter.clear();
  coachSignalsProcessAuthFailureLimiter.clear();
  agentCalendarRetirementAuthFailureLimiter.clear();
}

type ClientIpEnv = Readonly<Record<string, string | undefined>>;

export function getClientIp(
  headers: Pick<Headers, "get">,
  env: ClientIpEnv = process.env,
): string {
  const candidates: Array<string | null> = [];

  if (env.CADENCE_TRUST_CLOUDFLARE_IP?.trim() === "true") {
    candidates.push(firstHeaderValue(headers.get("cf-connecting-ip")));
  }

  candidates.push(
    firstHeaderValue(headers.get("x-real-ip")),
    firstHeaderValue(headers.get("x-forwarded-for")),
  );

  for (const candidate of candidates) {
    if (candidate && isIP(candidate) !== 0) {
      return candidate;
    }
  }

  return UNKNOWN_CLIENT_IP;
}

function firstHeaderValue(value: string | null): string | null {
  const firstValue = value?.split(",")[0]?.trim();

  return firstValue || null;
}
