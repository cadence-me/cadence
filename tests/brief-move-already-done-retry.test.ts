import { Temporal } from "@js-temporal/polyfill";
import { expect, it, vi } from "vitest";

import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { answerBriefMove } from "@/lib/services/brief-moves.service";
import { applyOccurrenceStatusTransition } from "@/lib/services/occurrence.service";
import type { Occurrence } from "@/lib/types/database";

vi.mock("@/lib/services/occurrence.service", () => ({ applyOccurrenceStatusTransition: vi.fn() }));

it("finishes the Occurrence when retrying Already did it after its first status write failed", async () => {
  const proposalId = "11111111-1111-4111-8111-111111111111";
  const revision = "2026-11-10T12:00:00Z";
  const proposal = { id: proposalId, occurrence_id: "walk", source: "daily_brief", status: "proposed", line: null, move_id: null };
  const occurrence = { id: "walk", status: "unresolved", updated_at: revision };
  let answer: { kind: string; outcome: string; move_id: null } | null = null;
  const supabase = {
    from(table: string) {
      const rows = {
        move_proposal_answers: answer,
        move_proposals: proposal,
        occurrences: occurrence,
        occurrence_moves: [],
      };
      if (!(table in rows)) throw new Error(`Unexpected table: ${table}`);
      const result = { data: rows[table as keyof typeof rows], error: null };
      const query = {
        select: () => query, eq: () => query, in: () => query,
        limit: async () => result, maybeSingle: async () => result,
      };
      return query;
    },
    async rpc(name: string, args: { p_kind: string; p_outcome: string }) {
      expect(name).toBe("answer_move_proposal");
      answer = { kind: args.p_kind, outcome: args.p_outcome, move_id: null };
      proposal.status = "already_done";
      return { data: { proposal, replayed: false }, error: null };
    },
  } as unknown as AppSupabaseClient;
  const callers = {
    person: { userId: "owner", supabase, now: Temporal.Instant.from(revision) },
    agent: vi.fn(), travelSecrets: { current: null, previous: null },
  };
  const request = { kind: "already_done" as const, proposalId, expectedRevision: revision, idempotencyKey: "same-answer" };
  vi.mocked(applyOccurrenceStatusTransition).mockRejectedValueOnce(new Error("status write unavailable"))
    .mockImplementation(async (_client, _userId, { nextStatus }) => {
      occurrence.status = nextStatus;
      return { statusChanged: true, concurrentDuplicate: false, occurrence: occurrence as Occurrence, statusEvent: null };
    });

  await expect(answerBriefMove(callers, request)).rejects.toThrow("status write unavailable");
  const retry = await answerBriefMove(callers, request);

  expect(retry.results).toMatchObject([{ outcome: "applied", occurrence: { id: "walk", status: "completed" } }]);
  expect(occurrence.status).toBe("completed");
});
