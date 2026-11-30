// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import type { BriefMoveAnswerRequest } from "@cadence/core/types/brief-moves";
import { createBriefMoveClient } from "@/lib/ui/daily-brief-moves";

describe("Daily Brief tap retries", () => {
  it.each(["yes", "accept_all"] as const)("reuses the %s key after an unknown outcome, then releases it", async (kind) => {
    const calls: BriefMoveAnswerRequest[] = [];
    async function send<T>(_path: string, init: RequestInit): Promise<T> {
      calls.push(JSON.parse(String(init.body)) as BriefMoveAnswerRequest);
      if (calls.length === 1) throw new Error("lost response");
      return { results: [] } as unknown as T;
    }
    const line = { proposalId: "proposal", expectedRevision: "2026-11-30T12:00:00Z" };
    const makeRequest = (idempotencyKey: string): BriefMoveAnswerRequest => kind === "yes"
      ? { kind, ...line, context: { calendarBusy: [] }, idempotencyKey }
      : { kind, lines: [line], context: { calendarBusy: [] }, idempotencyKey };
    await expect(createBriefMoveClient(send).answer(makeRequest("first-tap"))).rejects.toThrow("lost response");
    const reopened = createBriefMoveClient(send);
    await reopened.answer(makeRequest("second-tap"));
    await reopened.answer(makeRequest("third-tap"));
    expect(calls.map((call) => call.idempotencyKey)).toEqual(["first-tap", "first-tap", "third-tap"]);
  });
});
