import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

// Pure halves of tests/sync-known-bugs.missing-slot.sim.test.ts: the faulty decisions sit
// in the three-way merge (packages/core/src/resolvers/account-sync.resolver.ts).

const graph = (...rows: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [
  { kind: "profile", id: "profile", value: { timezone: "UTC" } },
  { kind: "behavior", id: "b", value: { id: "b", title: "Walk" } },
  ...rows,
] });
const schedule = (id: string, rule: Json = { frequency: "daily", interval: 1 }): AccountSyncEntity => ({ kind: "schedule", id, value: { id, behavior_id: "b", recurrence_rule: rule } });
const slot = (id: string, scheduleId: string, start: string): AccountSyncEntity => ({ kind: "schedule_slot", id, value: { id, behavior_id: "b", behavior_schedule_id: scheduleId, start_time: start } });
const occurrence = (id: string, slotId: string | null, localDate: string, extra: Record<string, Json> = {}): AccountSyncEntity => ({
  kind: "occurrence", id, value: { id, behavior_id: "b", behavior_schedule_slot_id: slotId, origin: "scheduled", status: "unresolved", note: null, local_date: localDate, ...extra },
});
const reminder = (occurrenceId: string): AccountSyncEntity => ({
  kind: "reminder_delivery", id: `r-${occurrenceId}`, value: { id: `r-${occurrenceId}`, occurrence_id: occurrenceId, channel: "browser_push", status: "pending", sent_at: null, processing_started_at: null, import_run_id: null, imported_intervention_id: null },
});
const statusEvent = (occurrenceId: string): AccountSyncEntity => ({
  kind: "status_event", id: `e-${occurrenceId}`, value: { id: `e-${occurrenceId}`, behavior_id: "b", occurrence_id: occurrenceId, revises_event_id: null, status: "completed" },
});
const timeSession = (occurrenceId: string): AccountSyncEntity => ({
  kind: "time_session", id: `t-${occurrenceId}`, value: { id: `t-${occurrenceId}`, behavior_id: "b", occurrence_id: occurrenceId },
});
const plan = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
const missing = (child: string, childId: string, parent: string, parentId: string) =>
  `The account ${child} ${childId} references missing ${parent} ${parentId}; read a complete graph before synchronizing.`;

describe("known sync bugs: a synced graph that references a missing schedule slot or schedule", () => {
  const morning = schedule("sched");
  const baseline = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"));
  // The Mac removed the 09:00 slot; nothing else changed on it.
  const macWithout9 = graph(morning, slot("s18", "sched", "18:00:00"));

  it("known bug: the mirror case: an Occurrence the web generated, with a reminder, for a slot the Mac removed throws", () => {
    // Control: without the reminder the merge drops the web's new 09:00 Occurrence (the November 28 fix in STATUS.md).
    const unprotected = plan(baseline, macWithout9, graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), occurrence("late", "s9", "2027-01-02")));
    expect(unprotected.hostedWrites).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "occurrence", id: "late", operation: "delete" })]));
    // Correct: the same plan, with the pending reminder deleted alongside the Occurrence
    // (or the Occurrence detached from the slot). Today the reminder row protects the
    // Occurrence from the drop rule and graph validation throws before any write.
    const hosted = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), occurrence("late", "s9", "2027-01-02"), reminder("late"));
    expect(() => plan(baseline, macWithout9, hosted)).toThrow(missing("occurrence", "late", "schedule_slot", "s9"));
  });

  it("known bug: an Occurrence new since the baseline that holds a mark, a Note or tracked time throws for a slot the other side removed", () => {
    // Correct: such an Occurrence keeps its data and loses only its slot (set to null, as
    // both databases do on delete). Today each protection keeps it pointing at the slot.
    const protections: [string, Record<string, Json>, AccountSyncEntity[]][] = [
      ["status", { status: "completed" }, []],
      ["note", { note: "felt good" }, []],
      ["status history", {}, [statusEvent("late")]],
      ["tracked time", {}, [timeSession("late")]],
    ];
    for (const [, extra, children] of protections) {
      // The web holds it and the Mac removed the slot.
      const webHeld = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), occurrence("late", "s9", "2027-01-02", extra), ...children);
      expect(() => plan(baseline, macWithout9, webHeld)).toThrow(missing("occurrence", "late", "schedule_slot", "s9"));
      // The Mac holds it and the web removed the slot.
      const macHeld = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), occurrence("late", "s9", "2027-01-02", extra), ...children);
      expect(() => plan(baseline, macHeld, macWithout9)).toThrow(missing("occurrence", "late", "schedule_slot", "s9"));
    }
  });

  describe("a conflict review that removes a parent row", () => {
    const past = (slotId: string | null) => occurrence("past", slotId, "2026-12-01");
    const review = (local: AccountSyncSnapshot, hosted: AccountSyncSnapshot, base: AccountSyncSnapshot, choice: "local" | "hosted") => {
      const initial = plan(base, local, hosted);
      return { initial, run: () => resolveReviewedAccountSync({ accountLinkId: "link", baseline: base, local, hosted, reviewedFingerprints: initial.fingerprints,
        decisions: initial.conflicts.map(({ kind, id }) => ({ kind, id, choice })) }) };
    };
    const base = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), past("s9"));
    // A removed slot leaves its past Occurrences with a null slot, as SQLite and PostgreSQL do.
    const removed = graph(morning, slot("s18", "sched", "18:00:00"), past(null));
    const retimed = graph(morning, slot("s9", "sched", "10:30:00"), slot("s18", "sched", "18:00:00"), past("s9"));

    it("known bug: choosing this Mac's removal of a slot the account retimed throws", () => {
      const { initial, run } = review(removed, retimed, base, "local");
      expect(initial.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["schedule_slot", "s9", "delete_vs_update"]]);
      // Correct: the account loses the slot and its Occurrences keep their data with a null
      // slot. Today the decision deletes the slot from the account copy only, its account
      // Occurrence still points at it, and the replan's input validation throws.
      expect(run).toThrow(missing("occurrence", "past", "schedule_slot", "s9"));
    });

    it("known bug: choosing the account's removal of a slot this Mac retimed throws", () => {
      const { initial, run } = review(retimed, removed, base, "hosted");
      expect(initial.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["schedule_slot", "s9", "delete_vs_update"]]);
      // Correct: as above, mirrored onto the Mac copy.
      expect(run).toThrow(missing("occurrence", "past", "schedule_slot", "s9"));
    });

    it("known bug: choosing this Mac's removal of a schedule the account edited throws", () => {
      const evening = schedule("sched2");
      const scheduleBase = graph(morning, evening, slot("s9", "sched", "09:00:00"), slot("s18", "sched2", "18:00:00"));
      const local = graph(morning, slot("s9", "sched", "09:00:00"));
      const hosted = graph(morning, schedule("sched2", { frequency: "interval_days", intervalDays: 2 }), slot("s9", "sched", "09:00:00"), slot("s18", "sched2", "18:00:00"));
      const { initial, run } = review(local, hosted, scheduleBase, "local");
      expect(initial.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["schedule", "sched2", "delete_vs_update"]]);
      // Correct: the account loses the schedule and its slots. Today only the schedule row
      // leaves the account copy and its slot still points at it.
      expect(run).toThrow(missing("schedule_slot", "s18", "schedule", "sched2"));
    });
  });
});
