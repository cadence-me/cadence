import * as webPush from "web-push";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getClientIp } from "@/lib/security/auth-failure-rate-limits";
import { InMemoryRateLimiter } from "@/lib/security/rate-limiter";
import { validateWebPushEndpoint } from "@/lib/security/web-push-endpoint";
import { createWebPushReminderSender } from "@/lib/services/web-push.service";

vi.mock("web-push", () => ({
  sendNotification: vi.fn(),
  WebPushError: class WebPushError extends Error {},
}));

describe("getClientIp", () => {
  it("ignores spoofed cf-connecting-ip by default and prefers verified proxy headers", () => {
    const headers = new Headers({
      "cf-connecting-ip": "198.51.100.99",
      "x-real-ip": "203.0.113.10",
      "x-forwarded-for": "203.0.113.20, 10.0.0.1",
    });

    expect(getClientIp(headers, {})).toBe("203.0.113.10");
  });

  it("trusts cf-connecting-ip only when CADENCE_TRUST_CLOUDFLARE_IP is explicitly true", () => {
    const headers = new Headers({
      "cf-connecting-ip": "198.51.100.99",
      "x-real-ip": "203.0.113.10",
    });

    expect(getClientIp(headers, { CADENCE_TRUST_CLOUDFLARE_IP: "true" })).toBe("198.51.100.99");
  });

  it("rejects non-IP header values and falls back to the next valid IP or unknown", () => {
    expect(
      getClientIp(
        new Headers({
          "x-real-ip": "not-an-ip-".repeat(50),
          "x-forwarded-for": "2001:db8::1, 10.0.0.1",
        }),
        {},
      ),
    ).toBe("2001:db8::1");

    expect(
      getClientIp(
        new Headers({
          "cf-connecting-ip": "198.51.100.99",
          "x-forwarded-for": "garbage",
        }),
        {},
      ),
    ).toBe("unknown");
  });
});

describe("InMemoryRateLimiter bucket bounds", () => {
  it("prunes expired entries and evicts oldest keys when maxBuckets is reached", () => {
    let now = 1_000;
    const limiter = new InMemoryRateLimiter({
      maxAttempts: 5,
      windowMs: 60_000,
      maxBuckets: 3,
      now: () => now,
    });

    limiter.recordFailure("k1");
    limiter.recordFailure("k2");
    limiter.recordFailure("k3");
    expect(limiter.size).toBe(3);

    // Adding a 4th active key evicts the oldest (k1) so size never exceeds maxBuckets.
    limiter.recordFailure("k4");
    expect(limiter.size).toBe(3);
    expect(limiter.check("k1").remaining).toBe(5);
    expect(limiter.check("k2").remaining).toBe(4);

    // After window expiry, inserting a new key prunes all expired entries.
    now += 60_001;
    limiter.recordFailure("k5");
    expect(limiter.size).toBe(1);
  });
});

describe("validateWebPushEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc123",
    "https://android.googleapis.com/gcm/send/abc123",
    "https://updates.push.services.mozilla.com/wpush/v2/abc123",
    "https://web.push.apple.com/QBS123",
    "https://wns2-bl2p.notify.windows.com/w/?token=abc",
  ])("accepts recognized browser push endpoint %s", (endpoint) => {
    expect(validateWebPushEndpoint(endpoint)).toEqual({ ok: true, endpoint });
  });

  it.each([
    "http://fcm.googleapis.com/fcm/send/abc123",
    "https://attacker.example/push",
    "https://127.0.0.1/push",
    "https://169.254.169.254/latest/meta-data/",
    "https://[::1]/push",
    "https://fcm.googleapis.com:8443/fcm/send/abc123",
    "https://user:pass@fcm.googleapis.com/fcm/send/abc123",
    "https://fcm.googleapis.com/fcm/send/abc123#frag",
    "https://fcm.googleapis.com./fcm/send/abc123",
    "https://push.apple.com/QBS123",
    "https://evil-fcm.googleapis.com/fcm/send/abc123",
  ])("rejects untrusted or malformed endpoint %s", (endpoint) => {
    expect(validateWebPushEndpoint(endpoint).ok).toBe(false);
  });
});

describe("createWebPushReminderSender endpoint defense-in-depth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("NEXT_PUBLIC_VAPID_PUBLIC_KEY", "test-public-key");
    vi.stubEnv("VAPID_PRIVATE_KEY", "test-private-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("refuses to dispatch or sign VAPID JWTs for a disallowed stored endpoint", async () => {
    const send = createWebPushReminderSender();

    await expect(
      send({
        endpoint: "https://internal.example/admin",
        p256dh: "p",
        auth: "a",
        payload: { title: "T", body: "B", tag: "t", url: "/timeline" },
      }),
    ).rejects.toThrow("not a supported browser push service");

    expect(webPush.sendNotification).not.toHaveBeenCalled();
  });
});
