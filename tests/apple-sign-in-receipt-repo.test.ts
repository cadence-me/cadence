import { beforeEach, describe, expect, it, vi } from "vitest";

// Ticket 404: the repository's reading of `apple_sign_in_receive_notification`. A replay
// and a first delivery must not be confused, and an answer it cannot read is a failure
// (the endpoint then answers 503 so Apple sends the notification again).

const rpc = vi.fn();
vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: () => ({ rpc }) }));

import { AppleSignInTokenError, receiveAppleNotification } from "@/lib/db/apple-sign-in.repo";

const input = { jtiDigest: "1".repeat(64), type: "consent-revoked", subjectDigest: "a".repeat(64) } as const;

describe("receiveAppleNotification", () => {
  beforeEach(() => rpc.mockReset());

  it("passes the digests and the event type to the database function", async () => {
    rpc.mockResolvedValueOnce({ data: [{ replayed: false, forgotten_count: 2 }], error: null });
    await expect(receiveAppleNotification(input)).resolves.toBe("forgotten");
    expect(rpc).toHaveBeenCalledWith("apple_sign_in_receive_notification", {
      notification_jti_digest: input.jtiDigest,
      notification_type: "consent-revoked",
      apple_subject_digest: input.subjectDigest,
    });
  });

  it("reads a first delivery that found no kept token as forgotten", async () => {
    rpc.mockResolvedValueOnce({ data: [{ replayed: false, forgotten_count: 0 }], error: null });
    await expect(receiveAppleNotification(input)).resolves.toBe("forgotten");
  });

  it("reads a replay as replayed", async () => {
    rpc.mockResolvedValueOnce({ data: [{ replayed: true, forgotten_count: 0 }], error: null });
    await expect(receiveAppleNotification(input)).resolves.toBe("replayed");
  });

  it.each([
    ["a database error", { data: null, error: { message: "invalid_notification_receipt at line 12" } }],
    ["no rows", { data: [], error: null }],
    ["a null answer", { data: null, error: null }],
    ["a row without the replay flag", { data: [{ forgotten_count: 1 }], error: null }],
    ["a row whose replay flag is not a boolean", { data: [{ replayed: "f", forgotten_count: 1 }], error: null }],
  ])("fails without database text on %s", async (_label, answer) => {
    rpc.mockResolvedValueOnce(answer);
    const failure = await receiveAppleNotification(input).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(AppleSignInTokenError);
    expect((failure as Error).message).toBe("forget_failed");
  });
});
