import { describe, expect, it } from "vitest";
import { resolveAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

// Pure repros for the Occurrence identity family found by the sync chaos simulator.
// Each store mints its own Occurrence id for one schedule identity (Behavior, local date,
// start time, range end). The scripted versions live in
// tests/sync-known-bugs.occurrence-identity.sim.test.ts.

const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const behavior: AccountSyncEntity = { kind: "behavior", id: "b", value: { id: "b", title: "Water", status: "active" } };
const graph = (...rows: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, behavior, ...rows] });
/** A generated 09:00 Occurrence for 2026-12-02; every copy shares the schedule identity. */
const slotRow = (id: string, fields: Record<string, Json> = {}): AccountSyncEntity => ({ kind: "occurrence", id, value: {
  id, behavior_id: "b", origin: "scheduled", added_by: null, local_date: "2026-12-02", schedule_kind: "exact",
  schedule_start_time: "09:00:00", schedule_end_time: null, scheduled_for: "2026-12-02T09:00:00Z",
  status: "unresolved", note: null, completed_at: null, status_marked_at: null, ...fields,
} });
const mark = (occurrenceId: string): AccountSyncEntity => ({ kind: "status_event", id: "mark", value: {
  id: "mark", occurrence_id: occurrenceId, behavior_id: "b", revises_event_id: null, previous_status: "unresolved", status: "completed",
  recorded_at: "2026-12-02T08:00:00Z", effective_at: "2026-12-02T08:00:00Z", created_at: "2026-12-02T08:00:00Z",
} });
const completed = { status: "completed", completed_at: "2026-12-02T08:00:00Z", status_marked_at: "2026-12-02T08:00:00Z" };

// Fixed by Ticket 405 (B8): coalescing keeps the copy that holds data and drops the clean
// twin. Ticket 412: two copies that both hold data merge into the account's copy.
describe("sync bugs fixed: occurrence identity (pure resolver)", () => {
  const ops = (writes: readonly { kind: string; id: string; operation: string }[]) => writes.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`).sort();

  // The web ends and starts the Behavior again ("End now", "Start again"), so hosted
  // generation deletes the unsynced Occurrence "old" and makes "web-new" for the same
  // slot. The Mac, not yet synced, marks its copy of "old" done.
  it("a regenerated hosted twin of a marked Mac Occurrence gives way to the marked row", () => {
    const baseline = graph(slotRow("old"));
    const local = graph(slotRow("old", completed), mark("old"));
    const hosted = graph(slotRow("web-new"));
    const result = resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(({ kind }) => kind === "occurrence").map(({ id }) => id)).toEqual(["old"]);
    expect(ops(result.hostedWrites)).toEqual(["delete:occurrence:web-new", "upsert:occurrence:old", "upsert:status_event:mark"]);
    expect(result.localWrites).toEqual([]);
  });

  // A Mac offline past the 30-day generation horizon makes its own row for a day the
  // hosted account also generated, and the person writes a Note on it.
  it("a Mac-only annotated twin of a hosted generated Occurrence is kept and the clean hosted twin leaves", () => {
    const result = resolveAccountSync({ accountLinkId: "link", baseline: graph(), local: graph(slotRow("mac-own", { note: "from the Mac" })), hosted: graph(slotRow("web-own")) });
    expect(result.conflicts).toEqual([]);
    expect(ops(result.hostedWrites)).toEqual(["delete:occurrence:web-own", "upsert:occurrence:mac-own"]);
    expect(result.localWrites).toEqual([]);
  });

  // Fixed by Ticket 412: two copies that both hold data are one Occurrence. The account's
  // copy stays, the Mac's twin leaves, and its rows move onto the kept one.
  it("two copies that both hold data merge into the account's copy", () => {
    const result = resolveAccountSync({ accountLinkId: "link", baseline: graph(), local: graph(slotRow("mac-own", completed), mark("mac-own")), hosted: graph(slotRow("web-own", { note: "from the web" })) });
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(({ kind }) => kind === "occurrence").map(({ id, value }) => [id, (value as Record<string, Json>).status, (value as Record<string, Json>).note]))
      .toEqual([["web-own", "completed", "from the web"]]);
    expect(ops(result.localWrites)).toEqual(["delete:occurrence:mac-own", "upsert:occurrence:web-own", "upsert:status_event:mark"]);
    expect(ops(result.hostedWrites)).toEqual(["upsert:occurrence:web-own", "upsert:status_event:mark"]);
  });

  it("two different Notes on the two copies are reviewed on the account's copy instead of stopping", () => {
    const result = resolveAccountSync({ accountLinkId: "link", baseline: graph(), local: graph(slotRow("mac-own", { note: "from the Mac" })), hosted: graph(slotRow("web-own", { note: "from the web" })) });
    expect(result.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["occurrence:web-own"]);
  });
});
