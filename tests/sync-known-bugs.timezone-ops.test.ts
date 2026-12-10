import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { planBehaviorConfigurationChangeEvent } from "@cadence/core/resolvers/behavior-configuration.resolver";
import { planOccurrenceGeneration } from "@cadence/core/resolvers/occurrence.resolver";
import type { BehaviorConfigurationSnapshot } from "@cadence/core/types/behavior-configuration-event";

// Pure halves of two operation failures the sync chaos simulator found. The end-to-end
// repros, on real SQLite stores and a loopback Supabase stack, are in
// tests/sync-known-bugs.timezone-ops.sim.test.ts.

/**
 * The Mac's guard for an elapsed delete, as `run_may_stop_day` in
 * apps/desktop/src-tauri/src/local_store/occurrence.rs writes it (pause half): the row's
 * stored `local_date` against the pause days, from the day before the pause to the back-on day.
 */
const macGuardAllowsElapsedDelete = (localDate: string, pauseFromOn: string, pauseBackOn: string) =>
  localDate >= Temporal.PlainDate.from(pauseFromOn).subtract({ days: 1 }).toString() && localDate < pauseBackOn;

describe("known sync bugs: timezone operations (pure)", () => {
  it("known bug: after a westward timezone change the planner deletes a passed row the Mac's guard calls protected", () => {
    // Walk was paused in Tokyo and is back on 2 December. At 11:00 on 2 December in Tokyo the
    // person moves to Los Angeles (still 1 December, 18:00). The pause start, already past, is
    // re-expressed in Los Angeles; the back-on day does not move (docs/RECURRENCE_RULES.md,
    // "Timezone change"; docs/DESKTOP_DATA_MODEL.md, "Behavior end and pause"). Today's 06:30
    // Tokyo row (1 December 21:30Z) passed unmarked and keeps its Tokyo `local_date`.
    const now = Temporal.Instant.from("2026-12-02T02:00:00Z");
    const slot = { id: "slot", scheduleId: "schedule", kind: "exact" as const, preset: null, startTime: "06:30:00", endTime: null, sortOrder: 0 };
    const plan = planOccurrenceGeneration({
      behavior: {
        id: "walk", userId: "owner", configurationEventId: "after-move", active: true, createdAt: "2026-12-01T00:00:00Z",
        timezone: "America/Los_Angeles", recurrenceRule: { frequency: "daily", interval: 1 },
        schedules: [{ id: "schedule", recurrenceRule: { frequency: "daily", interval: 1 }, timeEntries: [slot], sortOrder: 0 }],
        scheduleSlots: [slot],
        pauseFromOn: "2026-11-30", pauseFromTime: "16:00:00", pauseBackOn: "2026-12-02",
      },
      existingOccurrences: [{
        id: "passed", scheduledFor: "2026-12-01T21:30:00Z", localDate: "2026-12-02", status: "unresolved",
        scheduleSlotId: "slot", scheduleKind: "exact", schedulePreset: null, scheduleStartTime: "06:30:00", scheduleEndTime: null,
        note: null, hasTimeSessions: false, behaviorConfigurationEventId: "before-move",
      }],
      now, horizonDays: 7,
    });
    // The planner (and Postgres, `behavior_stops_occurrence`) judge the row by its instant in
    // Los Angeles: 1 December 13:30, inside the re-expressed pause, so it is removed (rule T4).
    expect(plan.deleteUnresolved.map((row) => row.id)).toEqual(["passed"]);
    // The Mac's guard reads the Tokyo day, 2 December, which is not before the back-on day, so
    // it treats the passed row as protected and refuses the whole plan ("An occurrence delete
    // target changed or is protected."). Correct: both sides apply the same rule to the row.
    expect(macGuardAllowsElapsedDelete("2026-12-02", "2026-11-30", "2026-12-02")).toBe(false);
  });

  it("known bug: two schedules at one position are ordered by content on the web but by id in Postgres", () => {
    // A reviewed sync can bring back a schedule the web removed, at its old position, beside the
    // schedule the web form renumbered to that position (carryParents in
    // packages/core/src/resolvers/account-sync.resolver.ts). Postgres builds the current
    // configuration with `order by schedule.sort_order, schedule.id`
    // (cadence_private.current_behavior_configuration_snapshot): here the daily schedule's id
    // is lower, so it comes first.
    const entry = (startTime: string) => [{ kind: "exact" as const, preset: null, startTime, endTime: null, sortOrder: 0 }];
    const asPostgresOrdersIt: BehaviorConfigurationSnapshot = {
      categoryId: null, browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0,
      active: true, timezone: "America/New_York",
      scheduleGraph: [
        { recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 0, timeEntries: entry("21:30:00") },
        { recurrenceRule: { frequency: "weekly", interval: 1, daysOfWeek: ["monday", "tuesday", "wednesday", "thursday"] }, sortOrder: 0, timeEntries: entry("10:30:00") },
      ],
    };
    const plan = planBehaviorConfigurationChangeEvent({
      previousConfiguration: asPostgresOrdersIt,
      nextConfiguration: { ...asPostgresOrdersIt, reminderOffsetMinutes: 15 },
      recordedAt: "2026-12-05T19:43:07Z", effectiveAt: "2026-12-05T19:43:07Z", source: "manual", reasonCode: "behavior_edited",
    });
    // `compareSchedules` (packages/core/src/resolvers/behavior-configuration.resolver.ts) breaks
    // the tie by content, so the web's previous configuration lists the weekly schedule first and
    // `insert_behavior_configuration_event` refuses it ("Configuration event plan does not match
    // behavior state."). Correct: schedule positions stay unique (the merge renumbers what it
    // restores), or both sides break ties the same way.
    const rules = (snapshot: BehaviorConfigurationSnapshot | null | undefined) =>
      snapshot?.scheduleGraph.map((schedule) => (schedule.recurrenceRule as { frequency: string }).frequency);
    expect(rules(plan?.previousConfiguration)).toEqual(["weekly", "daily"]);
    expect(rules(asPostgresOrdersIt)).toEqual(["daily", "weekly"]);
  });
});
