import { Temporal } from "@js-temporal/polyfill";
import { expect, it, vi } from "vitest";

import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { answerBriefMove } from "@/lib/services/brief-moves.service";
import { applyOccurrenceStatusTransition } from "@/lib/services/occurrence.service";

vi.mock("@/lib/services/occurrence.service", () => ({ applyOccurrenceStatusTransition: vi.fn() }));

const shown = "2026-11-10T12:00:00Z";
const edited = "2026-11-10T12:01:00Z";
const proposalId = "11111111-1111-4111-8111-111111111111";

it.each([
  { scenario: "a note changed since the proposal", proposalRevision: shown, requestRevision: shown, answered: false },
  { scenario: "the screen sent an older revision", proposalRevision: edited, requestRevision: shown, answered: false },
  { scenario: "the user reset a completed Occurrence before a retry", proposalRevision: shown, requestRevision: shown, answered: true },
])("keeps the mark and answer untouched when $scenario", async ({ proposalRevision, requestRevision, answered }) => {
  const rows: Record<string, unknown> = {
    move_proposals: { id: proposalId, occurrence_id: "walk", source: "daily_brief", status: answered ? "already_done" : "proposed",
      expected_revision: proposalRevision, line: null, move_id: null },
    move_proposal_answers: answered ? { kind: "already_done", outcome: "applied", move_id: null } : null,
    occurrences: { id: "walk", updated_at: edited, status: "unresolved" },
    occurrence_moves: [],
  };
  const recordAnswer = vi.fn();
  const supabase = {
    rpc: recordAnswer,
    from(table: string) {
      if (!(table in rows)) throw new Error("Unexpected table " + table);
      const result = { data: rows[table], error: null };
      const query = { select: () => query, eq: () => query, in: () => query,
        limit: async () => result, maybeSingle: async () => result };
      return query;
    },
  } as unknown as AppSupabaseClient;

  await expect(answerBriefMove({
    person: { userId: "owner", supabase, now: Temporal.Instant.from(edited) }, agent: vi.fn(), travelSecrets: { current: null, previous: null },
  }, { kind: "already_done", proposalId, expectedRevision: requestRevision, idempotencyKey: "answer" }))
    .rejects.toMatchObject({ code: "revision_changed" });
  expect(recordAnswer).not.toHaveBeenCalled();
  expect(applyOccurrenceStatusTransition).not.toHaveBeenCalled();
});
