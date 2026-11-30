import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, expect, it, vi } from "vitest";
import type { BriefMoveDayItem } from "@cadence/core/resolvers/brief-move.resolver";
import { getBehaviorById, type AppSupabaseClient, type BehaviorWithCategory } from "@/lib/db/behaviors.repo";
import { getOccurrenceById } from "@/lib/db/occurrences.repo";
import { readBriefMoveDay } from "@/lib/services/brief-move-day.service";
import { moveOccurrenceForDay } from "@/lib/services/occurrence-move.service";
import { syncReminderDeliveriesForBehavior } from "@/lib/services/reminder.service";
import type { Occurrence } from "@/lib/types/database";

vi.mock("@/lib/db/behaviors.repo", () => ({ getBehaviorById: vi.fn() }));
vi.mock("@/lib/db/occurrences.repo", () => ({ getOccurrenceById: vi.fn() }));
vi.mock("@/lib/services/brief-move-day.service", () => ({ readBriefMoveDay: vi.fn() }));
vi.mock("@/lib/services/reminder.service", () => ({ syncReminderDeliveriesForBehavior: vi.fn() }));

const day = "2026-11-18";
const now = Temporal.Instant.from(day + "T08:00Z");
const start = now.add({ hours: 1 });
const items: BriefMoveDayItem[] = ["lead", "last"].map((id, index) => ({
  occurrenceId: id, behaviorId: id + "-behavior", title: id, status: "unresolved", localDate: day, scheduleKind: "exact",
  start, end: start.add({ minutes: 10 + index }), length: { source: "behavior_duration", minutes: 10 + index, assumed: false },
  revision: now.toString(), behaviorRevision: now.toString(), alongside: false,
  routine: { parentBehaviorId: "parent", parentTitle: "Routine", inheritParentSchedule: true, stepOrder: index },
}));
const rows = new Map(items.map((step) => [step.occurrenceId, {
  id: step.occurrenceId, behavior_id: step.behaviorId, status: "unresolved", local_date: day,
  scheduled_for: start.toString(), schedule_kind: "exact", updated_at: step.revision,
} as Occurrence]));
const request = { occurrenceId: "lead", expectedRevision: now.toString(), startTime: "14:00", routine: true };
const caller = (rpc: unknown) => ({ userId: "owner", now, supabase: { rpc } as unknown as AppSupabaseClient });
const receipt = (id: string, outcome: "applied" | "replayed") => ({
  outcome, occurrence: rows.get(id), move: { id: id + "-move", occurrence_id: id, kind: "move" },
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getOccurrenceById).mockResolvedValue(rows.get("lead")!);
  vi.mocked(getBehaviorById).mockImplementation(async (_db, _user, id) => ({ id, timezone: "UTC" } as BehaviorWithCategory));
  vi.mocked(readBriefMoveDay).mockResolvedValue({
    items, occurrences: rows, behaviors: new Map(), neverMoveBehaviorIds: new Set(), staleEstimateBehaviorIds: new Set(),
  });
});

it("replays the exact group after losing the proposal's response and returns the lead first", async () => {
  const rpc = vi.fn()
    .mockResolvedValueOnce({ data: null, error: { message: "Connection lost", code: "08006" } })
    .mockResolvedValueOnce({ data: { outcome: "replayed", results: [receipt("last", "replayed"), receipt("lead", "replayed")] }, error: null });
  const moved = await moveOccurrenceForDay(caller(rpc), { ...request, proposalId: "proposal" });
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  expect(rpc).toHaveBeenCalledWith("move_occurrence_for_day", expect.objectContaining({
    p_occurrence_id: "lead", p_proposal_id: "proposal", p_planned_seconds: 600,
    p_routine_parent_id: "parent", p_routine_start_at: start.toString(),
    p_routine_prefix: [{ occurrence_id: "last", expected_revision: now.toString(), planned_seconds: 660, duration_source: "behavior_duration" }],
    p_idempotency_key: expect.any(String), p_request_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
  }));
  expect(moved).toMatchObject({ outcome: "moved", replayed: true, occurrence: { id: "lead" }, steps: [{ occurrence: { id: "last" } }] });
  expect(syncReminderDeliveriesForBehavior).toHaveBeenCalledTimes(2);
});

it("rejects mismatched receipts before changing reminder coverage for any member", async () => {
  const rpc = vi.fn().mockResolvedValue({ data: { outcome: "applied", results: [receipt("last", "applied"), receipt("lead", "applied")] }, error: null });
  await expect(moveOccurrenceForDay(caller(rpc), request)).rejects.toThrow("Invalid routine member receipt");
  expect(rpc).toHaveBeenCalledOnce();
  expect(rpc).toHaveBeenCalledWith("move_occurrence_for_day", expect.objectContaining({
    p_occurrence_id: "last", p_routine_prefix: [expect.objectContaining({ occurrence_id: "lead" })],
  }));
  expect(syncReminderDeliveriesForBehavior).not.toHaveBeenCalled();
});
