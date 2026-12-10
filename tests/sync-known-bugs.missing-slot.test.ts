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

const detached = (id: string) => expect.objectContaining({ kind: "occurrence", id, value: expect.objectContaining({ behavior_schedule_slot_id: null }) });

// Fixed by Ticket 405 (B6): the merge and reviewed decisions follow the databases' delete
// semantics. A removed time entry leaves its Occurrences with a null time entry and no
// captured lineage (ON DELETE SET NULL); a removed schedule takes its time entries
// (ON DELETE CASCADE). "references missing schedule_slot/schedule" no longer stops a sync.
describe("sync bugs fixed: a synced graph that references a removed schedule slot or schedule", () => {
  const morning = schedule("sched");
  const baseline = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"));
  // The Mac removed the 09:00 slot; nothing else changed on it.
  const macWithout9 = graph(morning, slot("s18", "sched", "18:00:00"));

  it("the mirror case: an Occurrence the web generated, with a pending reminder, for a slot the Mac removed leaves with its reminder", () => {
    // Control: without the reminder the merge drops the web's new 09:00 Occurrence (the November 28 fix in STATUS.md).
    const unprotected = plan(baseline, macWithout9, graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), occurrence("late", "s9", "2027-01-02")));
    expect(unprotected.hostedWrites).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "occurrence", id: "late", operation: "delete" })]));
    // A pending reminder nothing has claimed is not data: it leaves with its Occurrence, as
    // the account's apply requires ("Every attached reminder must be deleted with its Occurrence.").
    const hosted = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), occurrence("late", "s9", "2027-01-02"), reminder("late"));
    const result = plan(baseline, macWithout9, hosted);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`).sort())
      .toEqual(["delete:occurrence:late", "delete:reminder_delivery:r-late", "delete:schedule_slot:s9"]);
  });

  it("an Occurrence new since the baseline that holds a mark, a Note or tracked time keeps its data and loses the removed slot", () => {
    const protections: [string, Record<string, Json>, AccountSyncEntity[]][] = [
      ["status", { status: "completed" }, []],
      ["note", { note: "felt good" }, []],
      ["status history", {}, [statusEvent("late")]],
      ["tracked time", {}, [timeSession("late")]],
    ];
    for (const [, extra, children] of protections) {
      const held = graph(morning, slot("s9", "sched", "09:00:00"), slot("s18", "sched", "18:00:00"), occurrence("late", "s9", "2027-01-02", extra), ...children);
      // The web holds it and the Mac removed the slot.
      const webHeld = plan(baseline, macWithout9, held);
      expect(webHeld.conflicts).toEqual([]);
      expect(webHeld.mergedEntities).toContainEqual(detached("late"));
      expect(webHeld.hostedWrites).toContainEqual(expect.objectContaining({ kind: "schedule_slot", id: "s9", operation: "delete" }));
      // The Mac holds it and the web removed the slot.
      const macHeld = plan(baseline, held, macWithout9);
      expect(macHeld.conflicts).toEqual([]);
      expect(macHeld.mergedEntities).toContainEqual(detached("late"));
      expect(macHeld.localWrites).toContainEqual(expect.objectContaining({ kind: "schedule_slot", id: "s9", operation: "delete" }));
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

    it("choosing this Mac's removal of a slot the account retimed removes it from the account", () => {
      const { initial, run } = review(removed, retimed, base, "local");
      expect(initial.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["schedule_slot", "s9", "delete_vs_update"]]);
      const result = run();
      expect(result.mergedEntities).toContainEqual(detached("past"));
      expect(result.hostedWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`).sort()).toEqual(["delete:schedule_slot:s9", "upsert:occurrence:past"]);
      expect(result.localWrites).toEqual([]);
    });

    it("choosing the account's removal of a slot this Mac retimed removes it from the Mac", () => {
      const { initial, run } = review(retimed, removed, base, "hosted");
      expect(initial.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["schedule_slot", "s9", "delete_vs_update"]]);
      const result = run();
      expect(result.mergedEntities).toContainEqual(detached("past"));
      expect(result.localWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`).sort()).toEqual(["delete:schedule_slot:s9", "upsert:occurrence:past"]);
      expect(result.hostedWrites).toEqual([]);
    });

    it("choosing this Mac's removal of a schedule the account edited removes the schedule and its slots", () => {
      const evening = schedule("sched2");
      const scheduleBase = graph(morning, evening, slot("s9", "sched", "09:00:00"), slot("s18", "sched2", "18:00:00"));
      const local = graph(morning, slot("s9", "sched", "09:00:00"));
      const hosted = graph(morning, schedule("sched2", { frequency: "interval_days", intervalDays: 2 }), slot("s9", "sched", "09:00:00"), slot("s18", "sched2", "18:00:00"));
      const { initial, run } = review(local, hosted, scheduleBase, "local");
      expect(initial.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["schedule", "sched2", "delete_vs_update"]]);
      expect(run().hostedWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`).sort()).toEqual(["delete:schedule:sched2", "delete:schedule_slot:s18"]);
    });
  });
});
