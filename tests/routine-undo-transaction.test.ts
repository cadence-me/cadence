import { Temporal } from "@js-temporal/polyfill";
import { expect, it, vi } from "vitest";
import { getBehaviorById, type AppSupabaseClient, type BehaviorWithCategory } from "@/lib/db/behaviors.repo";
import { getOccurrenceById } from "@/lib/db/occurrences.repo";
import { revertOccurrenceMove } from "@/lib/services/occurrence-move.service";
import { syncReminderDeliveriesForBehavior } from "@/lib/services/reminder.service";
import type { Occurrence } from "@/lib/types/database";

vi.mock("@/lib/db/behaviors.repo", () => ({ getBehaviorById: vi.fn() }));
vi.mock("@/lib/db/occurrences.repo", () => ({ getOccurrenceById: vi.fn() }));
vi.mock("@/lib/services/reminder.service", () => ({ syncReminderDeliveriesForBehavior: vi.fn() }));

it("retries one pinned routine Undo and reschedules every member using the replay's current time", async () => {
  const now = Temporal.Instant.from("2026-11-30T08:00Z");
  const lead = { id: "lead", behavior_id: "lead-b", status: "unresolved", updated_at: now.toString() } as Occurrence;
  const sibling = { ...lead, id: "sibling", behavior_id: "sibling-b", effective_start_at: "2026-11-30T11:00:00Z" };
  vi.mocked(getOccurrenceById).mockResolvedValue(lead);
  vi.mocked(getBehaviorById).mockImplementation(async (_db, _owner, id) => ({ id } as BehaviorWithCategory));
  const receipts = [sibling, lead].map((occurrence) => ({ outcome: "replayed", occurrence,
    move: { kind: "revert", occurrence_id: occurrence.id, id: `undo-${occurrence.id}` } }));
  const rpc = vi.fn()
    .mockResolvedValueOnce({ error: { code: "08006", message: "Connection lost" } })
    .mockResolvedValueOnce({ data: { outcome: "replayed", results: receipts }, error: null });
  const caller = { userId: "owner", now, supabase: { rpc } as unknown as AppSupabaseClient };
  const result = await revertOccurrenceMove(caller, { routine: true, occurrenceId: lead.id, moveId: "original-move",
    expectedRevision: lead.updated_at, idempotencyKey: "morning-undo" });
  expect(rpc.mock.calls).toEqual(Array(2).fill(["revert_routine_occurrence_move", {
    p_occurrence_id: lead.id, p_expected_revision: lead.updated_at, p_move_id: "original-move", p_idempotency_key: "morning-undo",
  }]));
  expect(result).toMatchObject({ outcome: "undone", replayed: true, move: { id: "undo-lead" },
    steps: [{ occurrence: { id: sibling.id }, move: { id: "undo-sibling" } }] });
  expect(syncReminderDeliveriesForBehavior).toHaveBeenCalledTimes(2);
  expect(syncReminderDeliveriesForBehavior).toHaveBeenCalledWith(caller.supabase, "owner", { id: sibling.behavior_id },
    expect.objectContaining({ occurrences: [expect.objectContaining({ effective_start_at: sibling.effective_start_at })] }));
});
