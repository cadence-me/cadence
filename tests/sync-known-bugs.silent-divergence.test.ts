import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { resolveAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { planOccurrenceGeneration, type ExistingOccurrenceForGeneration } from "@cadence/core/resolvers/occurrence.resolver";

// Pure pins for the silent divergence the chaos simulator found (seeds 201 and 247;
// tests/sync-known-bugs.silent-divergence.sim.test.ts reproduces it on real stores).
// Generation and the account merge disagree on whether status history protects an
// Unresolved Occurrence: generation deletes it, the merge restores it without a conflict.

const NOW = Temporal.Instant.from("2026-12-01T15:00:00Z");
const stamp = "2026-12-01T14:00:00Z", undone = "2026-12-01T14:05:00Z";

/** Today's 20:00 row, left behind when the schedule moved to 21:00; it was marked and un-marked. */
const leftBehind: ExistingOccurrenceForGeneration = {
  id: "o", scheduledFor: "2026-12-01T20:00:00Z", localDate: "2026-12-01", status: "unresolved",
  scheduleSlotId: "slot", scheduleKind: "exact", schedulePreset: null, scheduleStartTime: "20:00", scheduleEndTime: null,
  note: null, hasTimeSessions: false, behaviorConfigurationEventId: "configuration-old",
};

const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const behavior: AccountSyncEntity = { kind: "behavior", id: "b", value: { id: "b", title: "Read", status: "active" } };
const occurrence: AccountSyncEntity = { kind: "occurrence", id: "o", value: {
  id: "o", behavior_id: "b", status: "unresolved", note: null, scheduled_for: "2026-12-01T20:00:00Z", status_marked_at: null, completed_at: null,
} };
const event = (id: string, previous: string, status: string, revises: string | null, at: string): AccountSyncEntity => ({ kind: "status_event", id, value: {
  id, occurrence_id: "o", behavior_id: "b", revises_event_id: revises, previous_status: previous, status,
  status_semantics: revises ? "explicit_user_correction" : "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high",
  local_date: "2026-12-01", timezone: "UTC", reason_code: null, recorded_at: at, effective_at: at, created_at: at,
} });
const history = [event("e1", "unresolved", "completed", null, stamp), event("e2", "completed", "unresolved", "e1", undone)];
const snapshot = (...rows: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, behavior, ...rows] });

describe("known sync bugs: silent divergence (pure)", () => {
  it("known bug: generation deletes an Unresolved Occurrence with status history that the account merge then restores", () => {
    // Correct: generation and the merge apply one rule. Either generation keeps an
    // Occurrence with status history (as the merge, the sync delete guard and
    // docs/DATA_MODEL.md's "Status history makes it permanent" do), or the merge carries
    // generation's deletion. Today generation has no status-history input at all and
    // removes the row; the Mac's store deletes its status events with it.
    const generation = planOccurrenceGeneration({
      behavior: {
        id: "b", userId: "u", configurationEventId: "configuration-current", recurrenceRule: { frequency: "daily", interval: 1 },
        scheduleSlots: [{ id: "slot", kind: "exact", preset: null, startTime: "21:00", endTime: null, sortOrder: 0 }],
        timezone: "UTC", active: true, createdAt: "2026-11-30T12:00:00Z",
      },
      existingOccurrences: [leftBehind], now: NOW, horizonDays: 1,
    });
    expect(generation.deleteUnresolved.map(({ id }) => id)).toEqual(["o"]);

    // The next sync: the baseline and the account hold the row and its history, the Mac
    // does not. The merge keeps them, plans no hosted change and no conflict, and writes
    // them back to the Mac, where the next generation deletes them again.
    const held = snapshot(occurrence, ...history);
    const result = resolveAccountSync({ accountLinkId: "link", baseline: held, local: snapshot(), hosted: held });
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites).toEqual([]);
    expect(result.localWrites.map(({ operation, kind, id }) => `${operation}:${kind}:${id}`))
      .toEqual(["upsert:occurrence:o", "upsert:status_event:e1", "upsert:status_event:e2"]);
  });
});
