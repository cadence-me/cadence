import { Temporal } from "@js-temporal/polyfill";
import { expect, it, vi } from "vitest";
import { getBehaviorById, type AppSupabaseClient, type BehaviorWithCategory } from "@/lib/db/behaviors.repo";
import { getOccurrenceById } from "@/lib/db/occurrences.repo";
import { readBriefMoveDay } from "@/lib/services/brief-move-day.service";
import { moveOccurrenceForDay } from "@/lib/services/occurrence-move.service";
import type { Occurrence } from "@/lib/types/database";
import type { BriefMoveDayItem } from "@cadence/core/resolvers/brief-move.resolver";

vi.mock("@/lib/db/behaviors.repo", () => ({ getBehaviorById: vi.fn() }));
vi.mock("@/lib/db/occurrences.repo", () => ({ getOccurrenceById: vi.fn() }));
vi.mock("@/lib/services/brief-move-day.service", () => ({ readBriefMoveDay: vi.fn() }));
vi.mock("@/lib/services/reminder.service", () => ({ syncReminderDeliveriesForBehavior: vi.fn() }));

it("restores an earlier routine step when the database cannot move the next step", async () => {
  const day = "2026-11-18";
  const original = Temporal.Instant.from(day + "T09:00Z");
  const now = Temporal.Instant.from(day + "T08:00Z");
  const items: BriefMoveDayItem[] = ["first", "second"].map((id, stepOrder) => ({
    occurrenceId: id, behaviorId: "behavior-" + id, title: id, status: "unresolved", localDate: day, scheduleKind: "exact",
    start: original, end: original.add({ minutes: 10 }), length: { minutes: 10, source: "behavior_duration", assumed: false },
    alongside: false, revision: now.toString(), behaviorRevision: now.toString(),
    routine: { parentBehaviorId: "parent", parentTitle: "Morning", inheritParentSchedule: true, stepOrder },
  }));
  const rows = new Map(items.map((item) => [item.occurrenceId, {
    id: item.occurrenceId, user_id: "owner", behavior_id: item.behaviorId, local_date: day, status: item.status,
    schedule_kind: item.scheduleKind, scheduled_for: original.toString(), updated_at: item.revision,
  } as Occurrence]));
  vi.mocked(getOccurrenceById).mockResolvedValue(rows.get("first")!);
  vi.mocked(getBehaviorById).mockImplementation(async (_db, _owner, id) => ({ id, timezone: "UTC" } as BehaviorWithCategory));
  vi.mocked(readBriefMoveDay).mockResolvedValue({
    items, occurrences: rows, behaviors: new Map(), neverMoveBehaviorIds: new Set(), staleEstimateBehaviorIds: new Set(),
  });

  const rpc = vi.fn(async (name: string, args: {
    p_occurrence_id: string; p_to_start_at?: string; p_to_end_at?: string;
  }) => {
    const row = rows.get(args.p_occurrence_id)!;
    if (name === "move_occurrence_for_day" && row.id === "second") {
      return { data: null, error: { message: "statement timeout" } };
    }
    if (name !== "move_occurrence_for_day" && name !== "revert_occurrence_move") {
      throw new Error("Unexpected RPC " + name);
    }
    const changed = {
      ...row,
      effective_start_at: args.p_to_start_at ?? null,
      effective_end_at: args.p_to_end_at ?? null,
      updated_at: now.add({ seconds: 1 }).toString(),
    };
    rows.set(row.id, changed);
    return { data: { outcome: "applied", occurrence: changed, move: { id: "move-" + row.id } }, error: null };
  });
  const caller = { supabase: { rpc } as unknown as AppSupabaseClient, userId: "owner", now };
  const result = await moveOccurrenceForDay(caller, {
    occurrenceId: "first", expectedRevision: now.toString(), startTime: "14:00", routine: true,
  }).catch(() => null);

  expect(rpc).toHaveBeenCalledWith("move_occurrence_for_day", expect.objectContaining({ p_occurrence_id: "second" }));
  expect(result?.outcome).not.toBe("moved");
  expect([...rows.values()].map((row) => row.effective_start_at ?? row.scheduled_for))
    .toEqual([original.toString(), original.toString()]);
});
