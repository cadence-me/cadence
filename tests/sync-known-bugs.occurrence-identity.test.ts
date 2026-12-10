import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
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

describe("known sync bugs: occurrence identity (pure resolver)", () => {
  // The web ends and starts the Behavior again ("End now", "Start again"), so hosted
  // generation deletes the unsynced Occurrence "old" and makes "web-new" for the same
  // slot. The Mac, not yet synced, marks its copy of "old" done.
  // Correct: the review (or the merge on its own) keeps one row for the slot, the
  // marked one, and drops the clean hosted twin, so sync finishes with the mark kept.
  it("known bug: a regenerated hosted twin of a marked Mac Occurrence makes both review answers throw", () => {
    const baseline = graph(slotRow("old"));
    const local = graph(slotRow("old", completed), mark("old"));
    const hosted = graph(slotRow("web-new"));
    const review = resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
    expect(review.conflicts.map(({ kind, id, reason, local: mine, hosted: theirs }) => [kind, id, reason, mine === null, theirs === null]))
      .toEqual([["occurrence", "old", "delete_vs_update", false, true]]);
    const answer = (choice: "local" | "hosted") => () => resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted,
      reviewedFingerprints: review.fingerprints, decisions: [{ kind: "occurrence", id: "old", choice }] });
    // "Use this Mac version": coalesceGeneratedOccurrences finds two rows for one slot.
    expect(answer("local")).toThrow("Duplicate scheduled Occurrences contain existing data; review is required before synchronization.");
    // "Use account version": the protected-delete rule refuses to drop the mark.
    expect(answer("hosted")).toThrow("An Occurrence with a Note, status history, tracked time, or resolved status cannot be deleted during synchronization.");
  });

  // A Mac offline past the 30-day generation horizon makes its own row for a day the
  // hosted account also generated, and the person writes a Note on it.
  // Correct (docs/DESKTOP_DATA_MODEL.md, Ticket 130: "Any duplicate with existing data
  // stops synchronization for review"): the plan returns a reviewable conflict, or keeps
  // the annotated row and drops the clean hosted twin. Today it throws, so the app shows
  // a failed sync and no review.
  it("known bug: a Mac-only annotated twin of a hosted generated Occurrence throws instead of opening a review", () => {
    const baseline = graph();
    const local = graph(slotRow("mac-own", { note: "from the Mac" }));
    const hosted = graph(slotRow("web-own"));
    expect(() => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted }))
      .toThrow("Duplicate scheduled Occurrences contain existing data; review is required before synchronization.");
  });
});
