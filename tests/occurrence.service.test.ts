import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { requireCurrentUserId } from "@/lib/auth/current-user";
import { matchRepeatedNotesAfterNoteSave } from "@/lib/services/note-shortcut.service";
import { getBehaviorById, listBehaviorScheduleSlots, listUserBehaviors } from "@/lib/db/behaviors.repo";
import {
  applyOccurrenceGenerationPlan,
  getOccurrenceWithBehaviorTimezoneById,
  listBehaviorOccurrencesFrom,
  updateOccurrenceById,
  updateOccurrenceNoteIfExpected,
} from "@/lib/db/occurrences.repo";
import { applyOccurrenceStatusTransitionRpc, getLatestOccurrenceStatusEventForOccurrence } from "@/lib/db/occurrenceStatusEvents.repo";
import { listProfileOccurrenceSyncTargets } from "@/lib/db/profiles.repo";
import { listOccurrenceIdsWithTimeSessions } from "@/lib/db/timeSessions.repo";
import { reportMonitoringError } from "@/lib/monitoring/privacy-safe-events";
import { markOccurrenceSyncFreshForPlans, markOccurrenceSyncStale, readOccurrenceSyncState } from "@/lib/services/occurrence-sync-state.service";
import {
  applyOccurrenceStatusTransition,
  ensureUserOccurrencesFresh,
  markOccurrenceStatusFromFormData,
  processOccurrenceSyncHorizons,
  syncUserOccurrences,
  updateOccurrenceNote,
  updateOccurrenceNoteFromFormData,
} from "@/lib/services/occurrence.service";
import { syncReminderDeliveriesForBehavior, syncReminderDeliveriesForBehaviors } from "@/lib/services/reminder.service";
import { createClient } from "@/lib/supabase/server";
import type { Behavior, BehaviorScheduleSlot, Category, Occurrence, OccurrenceSyncState, OccurrenceStatusEvent } from "@/lib/types/database";

vi.mock("@/lib/auth/current-user", () => ({ requireCurrentUserId: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn() }));
vi.mock("@/lib/db/behaviors.repo", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db/behaviors.repo")>()),
  getBehaviorById: vi.fn(),
  listBehaviorScheduleSlots: vi.fn(),
  listUserBehaviors: vi.fn(),
}));
vi.mock("@/lib/db/profiles.repo", () => ({ listProfileOccurrenceSyncTargets: vi.fn() }));
vi.mock("@/lib/db/timeSessions.repo", () => ({ listOccurrenceIdsWithTimeSessions: vi.fn() }));
vi.mock("@/lib/db/occurrences.repo", () => ({
  applyOccurrenceGenerationPlan: vi.fn(),
  getOccurrenceById: vi.fn(),
  getOccurrenceWithBehaviorTimezoneById: vi.fn(),
  listBehaviorOccurrencesFrom: vi.fn(),
  updateOccurrenceById: vi.fn(),
  updateOccurrenceNoteIfExpected: vi.fn(),
}));
vi.mock("@/lib/db/occurrenceStatusEvents.repo", () => ({
  applyOccurrenceStatusTransitionRpc: vi.fn(),
  getLatestOccurrenceStatusEventForOccurrence: vi.fn(),
}));
vi.mock("@/lib/services/occurrence-move.service", () => ({ syncMoveConflicts: async () => 0 }));
vi.mock("@/lib/services/reminder.service", () => ({ syncReminderDeliveriesForBehavior: vi.fn(), syncReminderDeliveriesForBehaviors: vi.fn() }));
vi.mock("@/lib/monitoring/privacy-safe-events", () => ({ reportMonitoringError: vi.fn() }));
vi.mock("@/lib/services/note-shortcut.service", () => ({ matchRepeatedNotesAfterNoteSave: vi.fn() }));
vi.mock("@/lib/services/occurrence-sync-state.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/services/occurrence-sync-state.service")>()),
  markOccurrenceSyncFreshForPlans: vi.fn(),
  markOccurrenceSyncStale: vi.fn(),
  readOccurrenceSyncState: vi.fn(),
}));

const NOW = Temporal.Instant.from("2026-06-08T14:30:00Z");
const TZ = "America/New_York";
const CREATED = "2026-06-01T00:00:00Z";
const EARLIER = "2026-06-07T12:00:00Z";
const SUPABASE = { kind: "supabase" } as never;
const CATEGORY: Pick<Category, "id" | "name"> = { id: "category-1", name: "General" };
const FORM_OCCURRENCE_ID = "11111111-1111-4111-8111-111111111111";
const STALE_AFTER_FAILURE = { userId: "user-1", reason: "sync_failed", timezone: TZ };
const DAY_START = "2026-06-08T04:00:00Z";
// Ticket 399 (B12): existing Occurrences are read 26 hours before the day starts.
const READ_START = "2026-06-07T02:00:00Z";
type Status = "unresolved" | "completed" | "not_completed";

const storeOccurrence = (occurrence: Occurrence) =>
  vi.mocked(getOccurrenceWithBehaviorTimezoneById).mockResolvedValue({ ...occurrence, behavior: { timezone: TZ } });
const occurrenceAt = (scheduledFor = "2026-06-08T14:00:00Z", startTime = "10:00:00") => buildOccurrence("occurrence-1", "behavior-1", scheduledFor, startTime);
/** An occurrence already marked `status` at `markedAt`. */
const marked = (status: Status, markedAt = EARLIER, base = occurrenceAt()) => ({
  ...base,
  status,
  completed_at: status === "completed" ? markedAt : null,
  status_marked_at: markedAt,
});
const eventOf = (previousStatus: Status, status: Status, semantics: "explicit_user_mark" | "explicit_user_correction", effectiveAt: string | null) =>
  buildStatusEvent({ previousStatus, status, semantics, effectiveAt });
const latestEvent = (event: OccurrenceStatusEvent) => vi.mocked(getLatestOccurrenceStatusEventForOccurrence).mockResolvedValue(event);
const rpcReturns = (occurrence: Occurrence, statusEvent: OccurrenceStatusEvent | null, statusChanged = true) => {
  const result = { statusChanged, concurrentDuplicate: false, occurrence, statusEvent };
  vi.mocked(applyOccurrenceStatusTransitionRpc).mockResolvedValue(result);
  return result;
};
const transition = (occurrence: Occurrence, nextStatus: Status) =>
  applyOccurrenceStatusTransition(SUPABASE, "user-1", { occurrenceId: occurrence.id, nextStatus, now: NOW });
const coveredState = () => buildSyncState({ last_synced_local_date: "2026-06-08", synced_through_local_date: "2026-07-08" });
const ensure = (options: Partial<Parameters<typeof ensureUserOccurrencesFresh>[2]>) =>
  ensureUserOccurrencesFresh(SUPABASE, "user-1", { behaviors: [buildBehavior("behavior-1")], now: NOW, timezone: TZ, horizonDays: 0, ...options });
const plannedReminders = (behavior: unknown, occurrences: Occurrence[]) =>
  expect(syncReminderDeliveriesForBehaviors).toHaveBeenCalledWith(SUPABASE, "user-1", [{ behavior, occurrences }], { now: NOW });
const form = (fields: Record<string, string | undefined>) => {
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) if (value !== undefined) formData.set(key, value);
  return formData;
};
const noteSaved = (expectedNote: string | null, note: string | null, extra: object = {}) =>
  expect(updateOccurrenceNoteIfExpected).toHaveBeenCalledWith(SUPABASE, { userId: "user-1", occurrenceId: FORM_OCCURRENCE_ID, expectedNote, note, ...extra });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listOccurrenceIdsWithTimeSessions).mockResolvedValue([]);
  vi.mocked(applyOccurrenceGenerationPlan).mockResolvedValue({ insertedCount: 0, updatedCount: 0, deletedCount: 0 });
  vi.mocked(markOccurrenceSyncFreshForPlans).mockResolvedValue({} as never);
  vi.mocked(markOccurrenceSyncStale).mockResolvedValue({} as never);
  vi.mocked(readOccurrenceSyncState).mockResolvedValue(null);
  vi.mocked(syncReminderDeliveriesForBehaviors).mockResolvedValue();
  vi.mocked(syncReminderDeliveriesForBehavior).mockResolvedValue();
  vi.mocked(getLatestOccurrenceStatusEventForOccurrence).mockResolvedValue(null);
  vi.mocked(getBehaviorById).mockResolvedValue(buildBehavior("behavior-1", "11:00:00"));
  vi.mocked(createClient).mockResolvedValue(SUPABASE);
  vi.mocked(requireCurrentUserId).mockResolvedValue("user-1");
});

describe("syncUserOccurrences", () => {
  it("keeps an empty parent out of generation after its last child detaches", async () => {
    const parent = buildBehavior("parent", "08:00:00");
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([]);
    await syncUserOccurrences(SUPABASE, "user-1", {
      behaviors: [
        { ...parent, routine_schedule: { kind: "parent", times: [] }, recurrence_rule: null, scheduled_time: null, schedule_slots: [] },
        buildBehavior("child", "13:00:00"),
      ],
      now: NOW,
      horizonDays: 0,
      timezone: TZ,
    });
    const plans = new Map(vi.mocked(applyOccurrenceGenerationPlan).mock.calls.map(([, { behaviorId, plan }]) => [behaviorId, plan]));
    expect(plans.get("parent")?.create).toEqual([]);
    expect(plans.get("child")?.create).toHaveLength(1);
  });

  it("schedules interval followers created on different days on the parent's local calendar phase", async () => {
    const rule = { frequency: "interval_days", intervalDays: 2 };
    const parent = { ...buildBehavior("parent", "08:00:00"), recurrence_rule: rule, created_at: "2026-06-02T01:00:00Z" }; // June 1 in New York.
    const child = {
      ...buildBehavior("child", "08:00:00"),
      recurrence_rule: rule,
      created_at: "2026-06-02T13:00:00Z",
      parent_behavior_id: parent.id,
      inherit_parent_schedule: true,
    };
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([]);
    const [, plan] = await syncUserOccurrences(SUPABASE, "user-1", {
      behaviors: [parent, child],
      now: Temporal.Instant.from("2026-06-03T10:00:00Z"),
      horizonDays: 2,
      timezone: TZ,
    });
    expect(plan!.create.map((row) => row.localDate)).toEqual(["2026-06-03", "2026-06-05"]);
  });

  it("keeps today's row generated in the previous zone after a westward change (Ticket 399, B12)", async () => {
    // Generated at 10:00 in Tokyo for 8 June: scheduled before New York's day starts.
    const tokyoRow = buildOccurrence("occurrence-tokyo", "behavior-1", "2026-06-08T01:00:00Z", "10:00:00");
    // A row from the day before stays out of the window.
    const yesterday = { ...buildOccurrence("occurrence-yesterday", "behavior-1", "2026-06-07T01:00:00Z", "10:00:00"), local_date: "2026-06-07" };
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([yesterday, tokyoRow]);

    const [plan] = await syncUserOccurrences(SUPABASE, "user-1", { behaviors: [buildBehavior("behavior-1")], now: NOW, horizonDays: 0, timezone: TZ });

    expect(listBehaviorOccurrencesFrom).toHaveBeenCalledWith(SUPABASE, "user-1", "behavior-1", READ_START);
    expect(plan!.create).toEqual([]);
    expect(plan!.deleteUnresolved.map((row) => row.id)).not.toContain("occurrence-yesterday");
  });

  it("uses parallel occurrence reads and one grouped reminder sync", async () => {
    const behaviors = [buildBehavior("behavior-1"), buildBehavior("behavior-2", "15:00:00")];
    const occurrences = [occurrenceAt(), buildOccurrence("occurrence-2", "behavior-2", "2026-06-08T19:00:00Z", "15:00:00")];
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValueOnce([occurrences[0]]).mockResolvedValueOnce([occurrences[1]]);

    await syncUserOccurrences(SUPABASE, "user-1", { behaviors, now: NOW, horizonDays: 0 });

    expect(listBehaviorOccurrencesFrom).toHaveBeenCalledTimes(2);
    expect(listBehaviorOccurrencesFrom).toHaveBeenNthCalledWith(1, SUPABASE, "user-1", "behavior-1", READ_START);
    expect(listBehaviorOccurrencesFrom).toHaveBeenNthCalledWith(2, SUPABASE, "user-1", "behavior-2", READ_START);
    expect(listBehaviorScheduleSlots).not.toHaveBeenCalled();
    expect(applyOccurrenceGenerationPlan).toHaveBeenCalledTimes(2);
    expect(applyOccurrenceGenerationPlan).toHaveBeenNthCalledWith(
      1,
      SUPABASE,
      expect.objectContaining({ userId: "user-1", behaviorId: "behavior-1", expectedConfigurationEventId: "behavior-1-configuration-event", now: NOW.toString() }),
    );
    expect(syncReminderDeliveriesForBehaviors).toHaveBeenCalledOnce();
    expect(syncReminderDeliveriesForBehaviors).toHaveBeenCalledWith(
      SUPABASE,
      "user-1",
      behaviors.map((behavior, index) => ({ behavior, occurrences: [occurrences[index]] })),
      { now: NOW },
    );
    expect(markOccurrenceSyncFreshForPlans).toHaveBeenCalledWith(SUPABASE, {
      userId: "user-1",
      plans: expect.any(Array),
      coverageWindows: expect.any(Array),
      fallbackWindow: expect.objectContaining({ startLocalDate: "2026-06-08", endLocalDate: "2026-06-08", timezone: TZ }),
      syncedAt: NOW.toString(),
      timezone: TZ,
      expectedBehaviorConfigurationEvents: ["behavior-1", "behavior-2"].map((behaviorId) => ({ behaviorId, configurationEventId: `${behaviorId}-configuration-event` })),
      expectedSyncState: null,
    });
  });

  it("fences archived Behaviors without using their old timezone for active coverage", async () => {
    const archived = { ...buildBehavior("archived"), active: false, timezone: "America/Los_Angeles" };
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([]);
    await syncUserOccurrences(SUPABASE, "user-1", { behaviors: [buildBehavior("active"), archived], now: NOW, horizonDays: 0, timezone: TZ });
    const input = vi.mocked(markOccurrenceSyncFreshForPlans).mock.calls[0]![1];
    expect(input.plans).toHaveLength(2);
    expect(input.expectedBehaviorConfigurationEvents).toHaveLength(2);
    expect(input.coverageWindows).toEqual([expect.objectContaining({ timezone: TZ })]);
  });

  it("threads occurrence notes and time-session presence into deletion planning", async () => {
    const behavior = buildBehavior("behavior-1");
    const desired = buildOccurrence("desired-occurrence", behavior.id, "2026-06-08T14:00:00Z", "10:00:00");
    const deletable = buildOccurrence("deletable-occurrence", behavior.id, "2026-06-08T18:00:00Z", "14:00:00");
    const noted = { ...buildOccurrence("noted-occurrence", behavior.id, "2026-06-08T19:00:00Z", "15:00:00"), note: "Taken after breakfast" };
    const timed = buildOccurrence("timed-occurrence", behavior.id, "2026-06-08T20:00:00Z", "16:00:00");
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([desired, deletable, noted, timed]);
    vi.mocked(listOccurrenceIdsWithTimeSessions).mockResolvedValue([timed.id]);

    await syncUserOccurrences(SUPABASE, "user-1", { behaviors: [behavior], now: NOW, horizonDays: 0 });

    expect(listOccurrenceIdsWithTimeSessions).toHaveBeenCalledWith(SUPABASE, { userId: "user-1", occurrenceIds: [desired.id, deletable.id, noted.id, timed.id] });
    expect(vi.mocked(applyOccurrenceGenerationPlan).mock.calls[0]?.[1].plan.deleteUnresolved.map((occurrence) => occurrence.id)).toEqual([deletable.id]);
  });

  it("fails an ambiguous schedule graph before occurrence writes and keeps sync stale", async () => {
    const behavior = {
      ...buildBehavior("behavior-1", "11:30:00"),
      schedules: [buildSchedule("schedule-valid", "11:30:00"), buildSchedule("schedule-empty", null, 1)],
    };
    await expect(syncUserOccurrences(SUPABASE, "user-1", { behaviors: [behavior], now: NOW, horizonDays: 0 })).rejects.toThrow("schedule needs repair");
    expect(listBehaviorOccurrencesFrom).not.toHaveBeenCalled();
    expect(applyOccurrenceGenerationPlan).not.toHaveBeenCalled();
    expect(markOccurrenceSyncFreshForPlans).not.toHaveBeenCalled();
    expect(markOccurrenceSyncStale).toHaveBeenCalledWith(SUPABASE, STALE_AFTER_FAILURE);
  });
});

describe("ensureUserOccurrencesFresh", () => {
  it.each([
    ["the stored freshness state covers the route horizon", false],
    ["the caller provides freshness state instead of reading it again", true],
  ])("skips occurrence sync when %s", async (_case, provided) => {
    if (!provided) vi.mocked(readOccurrenceSyncState).mockResolvedValue(coveredState());
    const result = await ensure({ horizonDays: 30, ...(provided ? { behaviors: [], syncState: coveredState() } : {}) });
    expect(result.synced).toBe(false);
    expect(result.coverage).toEqual({ covered: true, reason: "covered" });
    expect(readOccurrenceSyncState).toHaveBeenCalledTimes(provided ? 0 : 1);
    expect(listBehaviorOccurrencesFrom).not.toHaveBeenCalled();
    expect(markOccurrenceSyncFreshForPlans).not.toHaveBeenCalled();
  });

  it("does not trust covered freshness when an active schedule has no persisted time entry", async () => {
    const behavior = { ...buildBehavior("behavior-1", "11:30:00"), schedules: [buildSchedule("schedule-empty", null)] };
    vi.mocked(readOccurrenceSyncState).mockResolvedValue(coveredState());
    await expect(ensure({ behaviors: [behavior], horizonDays: 30 })).rejects.toThrow("schedule needs repair");
    expect(markOccurrenceSyncFreshForPlans).not.toHaveBeenCalled();
    expect(markOccurrenceSyncStale).toHaveBeenCalledWith(SUPABASE, STALE_AFTER_FAILURE);
  });

  it("runs occurrence sync when the stored horizon is stale or insufficient", async () => {
    vi.mocked(readOccurrenceSyncState).mockResolvedValue(buildSyncState({ stale: true, stale_reason: "behavior_changed" }));
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([]);
    const result = await ensure({});
    expect(result.synced).toBe(true);
    expect(result.coverage).toEqual({ covered: false, reason: "stale" });
    expect(listBehaviorOccurrencesFrom).toHaveBeenCalledWith(SUPABASE, "user-1", "behavior-1", READ_START);
    expect(markOccurrenceSyncFreshForPlans).not.toHaveBeenCalled();
    expect(syncReminderDeliveriesForBehaviors).not.toHaveBeenCalled();
  });

  it("can explicitly plan reminders when repairing an insufficient horizon", async () => {
    const behavior = buildBehavior("behavior-1");
    const occurrence = occurrenceAt();
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([occurrence]);
    await expect(ensure({ behaviors: [behavior], planReminderDeliveries: true })).resolves.toMatchObject({ synced: true });
    plannedReminders(behavior, [occurrence]);
  });

  it("marks freshness stale on sync failure and rethrows the original error", async () => {
    const failure = new Error("write failed");
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([]);
    vi.mocked(applyOccurrenceGenerationPlan).mockRejectedValue(failure);
    await expect(ensure({})).rejects.toThrow(failure);
    expect(markOccurrenceSyncStale).toHaveBeenCalledWith(SUPABASE, STALE_AFTER_FAILURE);
  });
});

describe("processOccurrenceSyncHorizons", () => {
  const behavior = buildBehavior("behavior-1");
  const occurrence = occurrenceAt();
  beforeEach(() => {
    vi.mocked(listProfileOccurrenceSyncTargets).mockResolvedValue([{ id: "user-1", timezone: TZ }]);
    vi.mocked(listUserBehaviors).mockResolvedValue([behavior]);
    vi.mocked(listBehaviorOccurrencesFrom).mockResolvedValue([occurrence]);
  });

  it("reconciles reminders even when occurrence coverage is already fresh", async () => {
    vi.mocked(readOccurrenceSyncState).mockResolvedValue(coveredState());
    await expect(processOccurrenceSyncHorizons({ supabase: SUPABASE, now: NOW, horizonDays: 30, limit: 5 })).resolves.toEqual({ checked: 1, synced: 0, skipped: 1, failed: 0 });
    expect(listProfileOccurrenceSyncTargets).toHaveBeenCalledWith(SUPABASE, { limit: 5 });
    expect(listUserBehaviors).toHaveBeenCalledWith(SUPABASE, "user-1");
    expect(listBehaviorOccurrencesFrom).toHaveBeenCalledWith(SUPABASE, "user-1", "behavior-1", READ_START);
    plannedReminders(behavior, [occurrence]);
  });

  it("uses the background horizon process to plan reminder deliveries after occurrence sync", async () => {
    vi.mocked(readOccurrenceSyncState).mockResolvedValue(buildSyncState({ synced_through_local_date: "2026-06-07" }));
    await expect(processOccurrenceSyncHorizons({ supabase: SUPABASE, now: NOW, horizonDays: 0, limit: 5 })).resolves.toEqual({ checked: 1, synced: 1, skipped: 0, failed: 0 });
    plannedReminders(behavior, [occurrence]);
  });
});

describe("applyOccurrenceStatusTransition", () => {
  it("atomically applies a first Completed mark and its explicit-mark event", async () => {
    const occurrence = occurrenceAt();
    storeOccurrence(occurrence);
    const result = rpcReturns(marked("completed", NOW.toString()), eventOf("unresolved", "completed", "explicit_user_mark", NOW.toString()));

    await expect(
      applyOccurrenceStatusTransition(SUPABASE, "user-1", { occurrenceId: occurrence.id, expectedStatus: "unresolved", nextStatus: "completed", now: NOW }),
    ).resolves.toEqual(result);

    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenCalledWith(SUPABASE, {
      occurrenceId: occurrence.id,
      expectedStatus: "unresolved",
      expectedLatestEventId: null,
      status: "completed",
      completedAt: NOW.toString(),
      statusMarkedAt: NOW.toString(),
      cancelPendingReminders: true,
      event: {
        previousStatus: "unresolved",
        status: "completed",
        statusSemantics: "explicit_user_mark",
        recordedAt: NOW.toString(),
        effectiveAt: NOW.toString(),
        sourceCaptureMethod: "manual_tap",
        sourceConfidence: "high",
      },
    });
    expect(updateOccurrenceById).not.toHaveBeenCalled();
    expect(getLatestOccurrenceStatusEventForOccurrence).toHaveBeenCalledWith(SUPABASE, "user-1", occurrence.id);
  });

  it("rejects a stale rendered status before the transactional RPC", async () => {
    const occurrence = marked("completed", "2026-06-08T14:05:00Z");
    storeOccurrence(occurrence);
    await expect(
      applyOccurrenceStatusTransition(SUPABASE, "user-1", { occurrenceId: occurrence.id, expectedStatus: "unresolved", nextStatus: "not_completed", now: NOW }),
    ).rejects.toThrow("Occurrence status changed. Review the latest status and try again.");
    expect(applyOccurrenceStatusTransitionRpc).not.toHaveBeenCalled();
  });

  it("plans a correction from Completed to Not Completed for the transactional RPC", async () => {
    const occurrence = marked("completed");
    storeOccurrence(occurrence);
    latestEvent(eventOf("unresolved", "completed", "explicit_user_mark", EARLIER));
    rpcReturns(marked("not_completed", NOW.toString(), occurrence), eventOf("completed", "not_completed", "explicit_user_correction", NOW.toString()));

    await transition(occurrence, "not_completed");

    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenCalledWith(SUPABASE, {
      occurrenceId: occurrence.id,
      expectedStatus: "completed",
      expectedLatestEventId: "status-event-1",
      status: "not_completed",
      completedAt: null,
      statusMarkedAt: NOW.toString(),
      cancelPendingReminders: true,
      event: expect.objectContaining({
        previousStatus: "completed",
        status: "not_completed",
        statusSemantics: "explicit_user_correction",
        recordedAt: NOW.toString(),
        effectiveAt: NOW.toString(),
      }),
    });
  });

  it("allows a legacy resolved snapshot without an event to start real correction history", async () => {
    const occurrence = marked("completed");
    storeOccurrence(occurrence);
    rpcReturns(marked("not_completed", NOW.toString(), occurrence), {
      ...eventOf("completed", "not_completed", "explicit_user_correction", NOW.toString()),
      revises_event_id: null,
    });

    await expect(transition(occurrence, "not_completed")).resolves.toMatchObject({ statusEvent: { revises_event_id: null } });

    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenCalledWith(
      SUPABASE,
      expect.objectContaining({
        expectedStatus: "completed",
        expectedLatestEventId: null,
        cancelPendingReminders: true,
        event: expect.objectContaining({ statusSemantics: "explicit_user_correction" }),
      }),
    );
  });

  /** A Not Completed occurrence whose decision is cleared back to Unresolved. */
  function clearDecision(scheduledFor: string, startTime: string) {
    const occurrence = { ...occurrenceAt(scheduledFor, startTime), status: "not_completed" as const, status_marked_at: EARLIER };
    const updatedOccurrence = { ...occurrence, status: "unresolved" as const, completed_at: null, status_marked_at: null };
    storeOccurrence(occurrence);
    latestEvent(eventOf("unresolved", "not_completed", "explicit_user_mark", EARLIER));
    const result = rpcReturns(updatedOccurrence, eventOf("not_completed", "unresolved", "explicit_user_correction", null));
    return { occurrence, updatedOccurrence, result };
  }

  it("replans a still-future reminder when Timeline Unmark returns an occurrence to Unresolved", async () => {
    const { occurrence, updatedOccurrence } = clearDecision("2026-06-08T18:00:00Z", "14:00:00");

    await transition(occurrence, "unresolved");

    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenCalledWith(SUPABASE, {
      occurrenceId: occurrence.id,
      expectedStatus: "not_completed",
      expectedLatestEventId: "status-event-1",
      status: "unresolved",
      completedAt: null,
      statusMarkedAt: null,
      cancelPendingReminders: false,
      event: expect.objectContaining({ statusSemantics: "explicit_user_correction", recordedAt: NOW.toString(), effectiveAt: null }),
    });
    expect(getBehaviorById).toHaveBeenCalledWith(SUPABASE, "user-1", "behavior-1");
    expect(syncReminderDeliveriesForBehavior).toHaveBeenCalledWith(SUPABASE, "user-1", expect.objectContaining({ id: "behavior-1" }), {
      scheduledFrom: "2026-06-08T18:00:00Z",
      occurrences: [updatedOccurrence],
      now: NOW,
    });
    expect(markOccurrenceSyncStale).not.toHaveBeenCalled();
  });

  it("carries the unmark source to the status event, and no reason when the caller names none (Ticket 447)", async () => {
    const { occurrence } = clearDecision("2026-06-08T18:00:00Z", "14:00:00");
    await applyOccurrenceStatusTransition(SUPABASE, "user-1", { occurrenceId: occurrence.id, nextStatus: "unresolved", now: NOW, unmarkSource: "behavior_review" });
    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenLastCalledWith(SUPABASE, expect.objectContaining({
      status: "unresolved",
      event: expect.objectContaining({ statusSemantics: "explicit_user_correction", sourceCaptureMethod: "manual_tap", reasonCode: "unmark:behavior_review" }),
    }));

    await transition(occurrence, "unresolved");
    expect(vi.mocked(applyOccurrenceStatusTransitionRpc).mock.lastCall![1].event).not.toHaveProperty("reasonCode");
  });

  it("keeps a cleared decision committed and marks retry state when reminder repair fails", async () => {
    const { occurrence, result } = clearDecision("2026-06-08T15:00:00Z", "11:00:00");
    const repairFailure = new Error("reminder repair failed");
    vi.mocked(syncReminderDeliveriesForBehavior).mockRejectedValueOnce(repairFailure);

    await expect(transition(occurrence, "unresolved")).resolves.toEqual(result);
    expect(markOccurrenceSyncStale).toHaveBeenCalledWith(SUPABASE, STALE_AFTER_FAILURE);
    expect(reportMonitoringError).toHaveBeenCalledWith("clear_decision_reminder_repair_failed", repairFailure, { operation: "clear_decision" });
  });

  it("treats resolution after a cleared decision as a correction", async () => {
    const occurrence = occurrenceAt();
    storeOccurrence(occurrence);
    latestEvent(eventOf("completed", "unresolved", "explicit_user_correction", null));
    rpcReturns(marked("completed", NOW.toString(), occurrence), eventOf("unresolved", "completed", "explicit_user_correction", NOW.toString()));

    await transition(occurrence, "completed");

    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenCalledWith(
      SUPABASE,
      expect.objectContaining({
        expectedStatus: "unresolved",
        expectedLatestEventId: "status-event-1",
        event: expect.objectContaining({ statusSemantics: "explicit_user_correction" }),
      }),
    );
  });

  it("keeps a repeated status mark event-free and idempotent", async () => {
    const occurrence = marked("completed");
    storeOccurrence(occurrence);
    latestEvent(eventOf("unresolved", "completed", "explicit_user_mark", EARLIER));
    rpcReturns(occurrence, null, false);

    await expect(transition(occurrence, "completed")).resolves.toMatchObject({ statusChanged: false, concurrentDuplicate: false, statusEvent: null });

    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenCalledWith(SUPABASE, {
      occurrenceId: occurrence.id,
      expectedStatus: "completed",
      expectedLatestEventId: "status-event-1",
      status: "completed",
      completedAt: EARLIER,
      statusMarkedAt: EARLIER,
      cancelPendingReminders: true,
      event: null,
    });
  });

  it("keeps resolver-planned reminder cancellation inside a failing status RPC", async () => {
    const occurrence = occurrenceAt();
    const failure = new Error("status event insert failed");
    storeOccurrence(occurrence);
    vi.mocked(applyOccurrenceStatusTransitionRpc).mockRejectedValue(failure);

    await expect(transition(occurrence, "completed")).rejects.toThrow(failure);

    expect(applyOccurrenceStatusTransitionRpc).toHaveBeenCalledWith(SUPABASE, expect.objectContaining({ expectedLatestEventId: null, cancelPendingReminders: true }));
    expect(updateOccurrenceById).not.toHaveBeenCalled();
  });
});

describe("markOccurrenceStatusFromFormData", () => {
  it("keeps the action's unmark source for Unmark and drops it for a mark (Ticket 447)", async () => {
    vi.mocked(createClient).mockResolvedValue(SUPABASE);
    vi.mocked(requireCurrentUserId).mockResolvedValue("user-1");
    const completed = { ...marked("completed", EARLIER), id: FORM_OCCURRENCE_ID };
    storeOccurrence(completed);
    latestEvent(eventOf("unresolved", "completed", "explicit_user_mark", EARLIER));
    rpcReturns({ ...completed, status: "unresolved" as const, completed_at: null, status_marked_at: null }, eventOf("completed", "unresolved", "explicit_user_correction", null));
    await markOccurrenceStatusFromFormData(form({ occurrence_id: FORM_OCCURRENCE_ID, status: "unresolved", expected_status: "completed" }), { unmarkSource: "timeline_row" });
    expect(vi.mocked(applyOccurrenceStatusTransitionRpc).mock.lastCall![1].event).toMatchObject({ status: "unresolved", reasonCode: "unmark:timeline_row" });

    rpcReturns(marked("not_completed", NOW.toString(), completed), eventOf("completed", "not_completed", "explicit_user_correction", NOW.toString()));
    await markOccurrenceStatusFromFormData(form({ occurrence_id: FORM_OCCURRENCE_ID, status: "not_completed", expected_status: "completed" }), { unmarkSource: "timeline_row" });
    expect(vi.mocked(applyOccurrenceStatusTransitionRpc).mock.lastCall![1].event).toMatchObject({ status: "not_completed" });
    expect(vi.mocked(applyOccurrenceStatusTransitionRpc).mock.lastCall![1].event).not.toHaveProperty("reasonCode");
  });

  it.each([
    ["missing", undefined],
    ["unsupported", "missed"],
  ])("rejects a %s expected status before reading or mutating the occurrence", async (_case, expectedStatus) => {
    const formData = form({ occurrence_id: FORM_OCCURRENCE_ID, status: "completed", expected_status: expectedStatus });
    await expect(markOccurrenceStatusFromFormData(formData)).rejects.toThrow("Refresh this occurrence and try again.");
    expect(getOccurrenceWithBehaviorTimezoneById).not.toHaveBeenCalled();
    expect(applyOccurrenceStatusTransitionRpc).not.toHaveBeenCalled();
  });
});

describe("updateOccurrenceNote", () => {
  it("updates only the normalized note without appending a status event", async () => {
    const occurrence = { ...marked("completed"), note: "First line\nSecond line" };
    vi.mocked(updateOccurrenceNoteIfExpected).mockResolvedValue(occurrence);

    await expect(
      updateOccurrenceNote(SUPABASE, "user-1", { occurrenceId: occurrence.id, expectedNote: "First line\nSecond line", note: "  First line\r\nSecond line  " }),
    ).resolves.toEqual(occurrence);

    expect(updateOccurrenceNoteIfExpected).toHaveBeenCalledWith(SUPABASE, {
      userId: "user-1",
      occurrenceId: occurrence.id,
      expectedNote: "First line\nSecond line",
      note: "First line\nSecond line",
    });
    expect(applyOccurrenceStatusTransitionRpc).not.toHaveBeenCalled();
    expect(getLatestOccurrenceStatusEventForOccurrence).not.toHaveBeenCalled();
  });

  it("reports a conflict instead of overwriting a changed note", async () => {
    vi.mocked(updateOccurrenceNoteIfExpected).mockResolvedValue(null);
    await expect(updateOccurrenceNote(SUPABASE, "user-1", { occurrenceId: "occurrence-1", expectedNote: "Old note", note: "My edit" })).rejects.toThrow(
      "note changed elsewhere",
    );
  });

  it("forwards shortcut provenance only when the user chose a shortcut", async () => {
    const occurrence = occurrenceAt();
    vi.mocked(updateOccurrenceNoteIfExpected).mockResolvedValue(occurrence);
    await updateOccurrenceNote(SUPABASE, "user-1", { occurrenceId: occurrence.id, expectedNote: "", note: "Wore aligners overnight", usedShortcut: true });
    expect(updateOccurrenceNoteIfExpected).toHaveBeenCalledWith(SUPABASE, {
      userId: "user-1",
      occurrenceId: occurrence.id,
      expectedNote: null,
      note: "Wore aligners overnight",
      usedShortcut: true,
    });
  });
});

describe("updateOccurrenceNoteFromFormData", () => {
  beforeEach(() => {
    vi.mocked(updateOccurrenceNoteIfExpected).mockResolvedValue(buildOccurrence(FORM_OCCURRENCE_ID, "behavior-1", "2026-06-08T14:00:00Z", "10:00:00"));
  });

  it.each([
    ["true", true],
    ["false", false],
    ["TRUE", false],
  ])("parses used_shortcut=%s without trusting truthy text", async (value, used) => {
    await updateOccurrenceNoteFromFormData(form({ occurrence_id: FORM_OCCURRENCE_ID, expected_note: "", note: "Wore aligners overnight", used_shortcut: value }));
    noteSaved(null, "Wore aligners overnight", used ? { usedShortcut: true } : {});
    // Ticket 305: repeated Notes are matched after every in-app save.
    expect(matchRepeatedNotesAfterNoteSave).toHaveBeenCalledWith(SUPABASE, "user-1", "behavior-1");
  });

  it.each([
    ["compares a multi-line note that the browser submitted", "First line\r\nSecond line", "First line\r\nThird line", "First line\nSecond line", "First line\nThird line"],
    ["clears a multi-line note submitted", "First line\r\n\r\nSecond line", "", "First line\n\nSecond line", null],
  ])("%s with CRLF line breaks", async (_case, expectedNote, note, savedExpected, savedNote) => {
    await updateOccurrenceNoteFromFormData(form({ occurrence_id: FORM_OCCURRENCE_ID, expected_note: expectedNote, note }));
    noteSaved(savedExpected, savedNote);
  });
});

function slot(id: string, behaviorId: string, startTime: string, scheduleId: string | null): BehaviorScheduleSlot {
  return {
    id,
    user_id: "user-1",
    behavior_id: behaviorId,
    behavior_schedule_id: scheduleId,
    kind: "exact",
    preset: null,
    start_time: startTime,
    end_time: null,
    sort_order: 0,
    created_at: CREATED,
    updated_at: CREATED,
  };
}

function buildBehavior(id: string, scheduledTime = "10:00:00"): Behavior & { category: Pick<Category, "id" | "name"> | null; schedule_slots: BehaviorScheduleSlot[] } {
  return {
    id,
    user_id: "user-1",
    category_id: CATEGORY.id,
    category: CATEGORY,
    title: `${id} behavior`,
    description: null,
    recurrence_rule: { frequency: "daily", interval: 1 },
    scheduled_time: scheduledTime,
    timezone: TZ,
    browser_reminder_enabled: true,
    email_reminder_enabled: false,
    reminder_offset_minutes: 0,
    active: true,
    archive_notes: [],
    archived_at: null,
    current_configuration_event_id: `${id}-configuration-event`,
    created_at: CREATED,
    updated_at: CREATED,
    schedule_slots: [slot(`${id}-slot-1`, id, scheduledTime, null)],
  };
}

function buildSchedule(id: string, startTime: string | null, sortOrder = 0) {
  return {
    id,
    user_id: "user-1",
    behavior_id: "behavior-1",
    recurrence_rule: { frequency: "weekly", interval: 1, daysOfWeek: ["friday"] },
    sort_order: sortOrder,
    created_at: CREATED,
    updated_at: CREATED,
    schedule_slots: startTime ? [slot(`${id}-slot-1`, "behavior-1", startTime, id)] : [],
  };
}

function buildOccurrence(id: string, behaviorId: string, scheduledFor: string, startTime: string): Occurrence {
  return {
    id,
    user_id: "user-1",
    behavior_id: behaviorId,
    behavior_schedule_slot_id: `${behaviorId}-slot-1`,
    behavior_configuration_event_id: `${behaviorId}-configuration-event`,
    scheduled_for: scheduledFor,
    local_date: "2026-06-08",
    schedule_kind: "exact",
    schedule_preset: null,
    schedule_range_identity: -1,
    schedule_start_time: startTime,
    schedule_end_time: null,
    status: "unresolved",
    completed_at: null,
    status_marked_at: null,
    note: null,
    created_at: CREATED,
    updated_at: CREATED,
  };
}

function buildStatusEvent(input: { previousStatus: Status; status: Status; semantics: "explicit_user_mark" | "explicit_user_correction"; effectiveAt: string | null }): OccurrenceStatusEvent {
  return {
    id: "status-event-1",
    user_id: "user-1",
    occurrence_id: "occurrence-1",
    behavior_id: "behavior-1",
    previous_status: input.previousStatus,
    status: input.status,
    status_semantics: input.semantics,
    recorded_at: NOW.toString(),
    effective_at: input.effectiveAt,
    local_date: "2026-06-08",
    timezone: TZ,
    source_capture_method: "manual_tap",
    source_confidence: "high",
    revises_event_id: input.semantics === "explicit_user_correction" ? "status-event-0" : null,
    reason_code: null,
    created_at: NOW.toString(),
    updated_at: NOW.toString(),
  };
}

function buildSyncState(overrides: Partial<OccurrenceSyncState> = {}): OccurrenceSyncState {
  return {
    user_id: "user-1",
    timezone: TZ,
    last_synced_local_date: "2026-06-08",
    synced_through_local_date: "2026-06-08",
    last_successful_sync_at: "2026-06-08T14:30:00Z",
    stale: false,
    stale_reason: null,
    state_version: 0,
    last_sync_behavior_count: 1,
    last_sync_created_count: 0,
    last_sync_updated_count: 0,
    last_sync_deleted_count: 0,
    created_at: "2026-06-08T14:30:00Z",
    updated_at: "2026-06-08T14:30:00Z",
    ...overrides,
  };
}
