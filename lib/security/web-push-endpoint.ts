import { isIP } from "node:net";

export const MAX_WEB_PUSH_ENDPOINT_LENGTH = 2048;

const ALLOWED_EXACT_PUSH_HOSTS = new Set([
  "fcm.googleapis.com",
  "android.googleapis.com",
  "updates.push.services.mozilla.com",
]);

const ALLOWED_PUSH_HOST_SUFFIXES = [
  ".push.apple.com",
  ".notify.windows.com",
  ".push.services.mozilla.com",
] as const;

export type WebPushEndpointValidationResult =
  | { ok: true; endpoint: string }
  | { ok: false; reason: string };

/**
 * Validates that a Web Push subscription endpoint targets a recognized browser
 * push service over HTTPS on the default port without credentials.
 *
 * Enforced at both registration and dispatch to prevent blind HTTPS SSRF and
 * arbitrary-audience VAPID JWT signing.
 */
export function validateWebPushEndpoint(
  value: unknown,
): WebPushEndpointValidationResult {
  if (typeof value !== "string") {
    return { ok: false, reason: "Subscription endpoint is invalid." };
  }

  const endpoint = value.trim();

  if (!endpoint || endpoint.length > MAX_WEB_PUSH_ENDPOINT_LENGTH) {
    return { ok: false, reason: "Subscription endpoint is invalid." };
  }

  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return { ok: false, reason: "Subscription endpoint is invalid." };
  }

  if (url.protocol !== "https:") {
    return { ok: false, reason: "Subscription endpoint must use HTTPS." };
  }

  if (url.username || url.password || url.port !== "" || url.hash !== "") {
    return { ok: false, reason: "Subscription endpoint is invalid." };
  }

  const hostname = url.hostname.toLowerCase();

  if (!isAllowedWebPushHost(hostname)) {
    return {
      ok: false,
      reason: "Subscription endpoint host is not a supported browser push service.",
    };
  }

  return { ok: true, endpoint };
}

export function isAllowedWebPushHost(hostname: string): boolean {
  if (!hostname || hostname.endsWith(".") || hostname.startsWith("[")) {
    return false;
  }

  if (isIP(hostname) !== 0) {
    return false;
  }

  if (ALLOWED_EXACT_PUSH_HOSTS.has(hostname)) {
    return true;
  }

  return ALLOWED_PUSH_HOST_SUFFIXES.some(
    (suffix) => hostname.endsWith(suffix) && hostname.length > suffix.length,
  );
}
