import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { planOccurrenceGeneration } from "@cadence/core/resolvers/occurrence.resolver";

// Pure halves of two operation failures the sync chaos simulator found. The end-to-end
// repros, on real SQLite stores and a loopback Supabase stack, are in
// tests/sync-known-bugs.timezone-ops.sim.test.ts.

/**
 * The Mac's guard for an elapsed exact-time delete, as `run_stops_window` in
 * apps/desktop/src-tauri/src/local_store/occurrence.rs writes it since Ticket 403 (pause half):
 * the row's instant against the pause instants in the Behavior's current zone. The Rust test
 * `b38_the_guard_judges_a_passed_row_by_its_instant_in_the_behaviors_new_zone` checks the store.
 */
const macGuardAllowsElapsedDelete = (scheduledFor: string, zone: string, pauseFromOn: string, pauseFromTime: string, pauseBackOn: string) => {
  const at = Temporal.Instant.from(scheduledFor);
  const start = Temporal.PlainDate.from(pauseFromOn).toZonedDateTime({ timeZone: zone, plainTime: pauseFromTime }).toInstant();
  const back = Temporal.PlainDate.from(pauseBackOn).toZonedDateTime({ timeZone: zone }).toInstant();
  return Temporal.Instant.compare(at, start) >= 0 && Temporal.Instant.compare(at, back) < 0;
};

describe("sync bugs fixed: timezone operations (pure)", () => {
  it("after a westward timezone change the Mac's guard allows the passed row the planner deletes", () => {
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
    // B38, fixed by Ticket 403: the Mac's guard used to read the Tokyo day, 2 December, which is
    // not before the back-on day, and refused the whole plan ("An occurrence delete target
    // changed or is protected."). It now judges the same instant in Los Angeles.
    expect(macGuardAllowsElapsedDelete("2026-12-01T21:30:00Z", "America/Los_Angeles", "2026-11-30", "16:00:00", "2026-12-02")).toBe(true);
  });

  it("a schedule a review brings back never shares a position with the one that stayed (B36)", () => {
    // The web removed the daily schedule and renumbered the weekly one to 0; the Mac, not yet
    // synced, edited the daily one. "Use this Mac version" brings the daily schedule back at
    // its old position 0. Postgres orders schedules by `sort_order, id` and the web's
    // `compareSchedules` breaks a tie by content, so a shared position made every later web
    // edit fail ("Configuration event plan does not match behavior state."). Ticket 405 keeps
    // positions unique: the schedule both copies hold keeps 0, the returning one moves on.
    const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
    const behavior: AccountSyncEntity = { kind: "behavior", id: "b", value: { id: "b", title: "Walk" } };
    const schedule = (id: string, frequency: string, sortOrder: number): AccountSyncEntity => ({ kind: "schedule", id, value: { id, behavior_id: "b", recurrence_rule: { frequency, interval: 1 }, sort_order: sortOrder } });
    const snap = (...rows: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, behavior, ...rows] });
    const baseline = snap(schedule("a-daily", "daily", 0), schedule("b-weekly", "weekly", 1));
    const local = snap({ ...schedule("a-daily", "daily", 0), value: { ...(schedule("a-daily", "daily", 0).value as object), recurrence_rule: { frequency: "daily", interval: 2 } } } as AccountSyncEntity, schedule("b-weekly", "weekly", 1));
    const hosted = snap(schedule("b-weekly", "weekly", 0));
    const first = resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
    expect(first.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["schedule", "a-daily", "delete_vs_update"]]);
    const answered = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: first.fingerprints,
      decisions: [{ kind: "schedule", id: "a-daily", choice: "local" }] });
    const positions = Object.fromEntries(answered.mergedEntities.filter(({ kind }) => kind === "schedule").map(({ id, value }) => [id, (value as { sort_order: number }).sort_order]));
    expect(positions).toEqual({ "a-daily": 1, "b-weekly": 0 });
    // The tie the web and Postgres break differently never reaches them.
    expect(new Set(Object.values(positions)).size).toBe(2);
  });
});
