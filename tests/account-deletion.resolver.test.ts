import { describe, expect, it } from "vitest";

import {
  APPLE_ISSUER,
  newestSignInSeconds,
  resolveAccountDeletionRequest,
  resolveAppleNotification,
} from "@cadence/core/resolvers/account-deletion.resolver";

const NOW = 1_800_000_000;
const claims = (secondsAgo: number) => ({ amr: [{ method: "otp", timestamp: NOW - 3600 }, { method: "oauth", timestamp: NOW - secondsAgo }] });

describe("account deletion request", () => {
  it("accepts DELETE after a sign-in within 15 minutes", () => {
    expect(resolveAccountDeletionRequest({ confirmation: "DELETE", claims: claims(60), nowSeconds: NOW })).toEqual({ accepted: true });
    expect(resolveAccountDeletionRequest({ confirmation: "  DELETE ", claims: claims(900), nowSeconds: NOW })).toEqual({ accepted: true });
  });

  it.each([undefined, null, "", "delete", "Delete", "DELETE ACCOUNT", 1, ["DELETE"]])("asks for the typed confirmation (%j)", (confirmation) => {
    expect(resolveAccountDeletionRequest({ confirmation, claims: claims(60), nowSeconds: NOW })).toEqual({ accepted: false, reason: "confirmation_required" });
  });

  it("checks the confirmation before the sign-in age", () => {
    expect(resolveAccountDeletionRequest({ confirmation: "x", claims: null, nowSeconds: NOW })).toMatchObject({ reason: "confirmation_required" });
  });

  it.each([
    ["an old sign-in", claims(901)],
    ["no amr", {}],
    ["an empty amr", { amr: [] }],
    ["non-numeric times", { amr: [{ timestamp: "1" }] }],
    ["a sign-in in the future", claims(-120)],
    ["no claims", null],
  ])("asks for a fresh sign-in with %s", (_label, value) => {
    expect(resolveAccountDeletionRequest({ confirmation: "DELETE", claims: value, nowSeconds: NOW })).toEqual({ accepted: false, reason: "reauth_required" });
  });

  it("uses the newest sign-in method time", () => {
    expect(newestSignInSeconds(claims(30))).toBe(NOW - 30);
    expect(newestSignInSeconds({ amr: "x" })).toBeNull();
  });
});

describe("Sign in with Apple notification", () => {
  const base = (events: unknown, extra: Record<string, unknown> = {}) => ({
    iss: APPLE_ISSUER,
    aud: "me.cadence.web",
    iat: NOW - 10,
    jti: "j",
    events: JSON.stringify(events),
    ...extra,
  });
  const resolve = (value: unknown, audiences = ["me.cadence.web"]) => resolveAppleNotification({ claims: value, audiences, nowSeconds: NOW });

  it.each([
    ["consent-revoked", "forget_token"],
    ["account-delete", "forget_token"],
    ["email-disabled", "ignore"],
    ["email-enabled", "ignore"],
  ] as const)("%s means %s", (type, action) => {
    const result = resolve(base({ type, sub: "001.abc", email: "x@privaterelay.appleid.com", is_private_email: "true", event_time: 1 }));
    expect(result).toEqual({ ok: true, type, subject: "001.abc", action });
    // Nothing personal beyond Apple's sub leaves the resolver.
    expect(JSON.stringify(result)).not.toContain("privaterelay");
  });

  it("accepts events sent as an object and an audience array", () => {
    expect(resolve(base({ type: "account-delete", sub: "s" }, { aud: ["other", "me.cadence.web"], events: { type: "account-delete", sub: "s" } }))).toMatchObject({ ok: true });
  });

  it.each([
    ["wrong_issuer", base({ type: "account-delete", sub: "s" }, { iss: "https://evil.example" })],
    ["wrong_audience", base({ type: "account-delete", sub: "s" }, { aud: "other" })],
    ["expired", base({ type: "account-delete", sub: "s" }, { exp: NOW - 61 })],
    ["expired", base({ type: "account-delete", sub: "s" }, { iat: NOW - 3601 })],
    ["not_yet_valid", base({ type: "account-delete", sub: "s" }, { iat: NOW + 120 })],
    ["invalid_claims", base({ type: "account-delete", sub: "s" }, { iat: "now" })],
    ["invalid_claims", base({ type: "account-delete", sub: "s" }, { exp: "later" })],
    ["invalid_event", base({ type: "something-new", sub: "s" })],
    ["invalid_event", base({ type: "account-delete" })],
    ["invalid_event", base({}, { events: "{not json" })],
    ["invalid_claims", null],
    ["invalid_claims", ["x"]],
  ])("refuses with %s", (reason, value) => {
    expect(resolve(value)).toEqual({ ok: false, reason });
  });

  it("accepts an unexpired exp within the skew", () => {
    expect(resolve(base({ type: "consent-revoked", sub: "s" }, { exp: NOW - 30 }))).toMatchObject({ ok: true });
  });
});
