import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";

// Pure pins for the status history and time tracking sync bugs the chaos simulator found
// (tests/sync-known-bugs.status-time-history.sim.test.ts reproduces each on real stores).
// Ticket 405 fixed each one; the tests pin the corrected plans.

const behavior: AccountSyncEntity = { kind: "behavior", id: "b", value: { id: "b", title: "Walk", status: "active" } };
const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const occurrence = (fields: Record<string, string | null> = {}): AccountSyncEntity => ({
  kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", status: "unresolved", note: null, scheduled_for: "2026-12-01T14:00:00Z", status_marked_at: null, completed_at: null, ...fields },
});
const marked = (status: string, stamp: string) => occurrence({ status, status_marked_at: stamp, completed_at: status === "completed" ? stamp : null });
const mark = (id: string, status: string, stamp: string, revises: string | null = null, previous = "unresolved"): AccountSyncEntity => ({ kind: "status_event", id, value: {
  id, occurrence_id: "o", behavior_id: "b", revises_event_id: revises, previous_status: previous, status,
  status_semantics: revises ? "explicit_user_correction" : "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high",
  local_date: "2026-12-01", timezone: "UTC", reason_code: null, recorded_at: stamp, effective_at: stamp, created_at: stamp,
} });
const session = (id: string, startedAt: string, stoppedAt: string | null): AccountSyncEntity => ({ kind: "time_session", id, value: {
  id, behavior_id: "b", occurrence_id: "o", started_at: startedAt, stopped_at: stoppedAt, created_at: startedAt, updated_at: stoppedAt ?? startedAt,
} });
const snapshot = (...rows: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, behavior, ...rows] });
const plan = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
const ofKind = (entities: readonly AccountSyncEntity[], kind: string) => entities.filter((entity) => entity.kind === kind);

const earlier = "2026-12-01T15:00:00Z", later = "2026-12-01T15:01:00Z";

const ops = (writes: readonly { kind: string; id: string; operation: string }[]) => writes.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`);
const review = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot, choice: "local" | "hosted") => {
  const initial = plan(baseline, local, hosted);
  return resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: initial.fingerprints,
    decisions: initial.conflicts.map(({ kind, id }) => ({ kind, id, choice })) });
};
/** Each leaf of the merged history ends on the Occurrence's status. */
const leavesAgree = (entities: readonly AccountSyncEntity[]) => {
  const events = ofKind(entities, "status_event").map(({ value }) => value as { id: string; revises_event_id: string | null; status: string });
  const revised = new Set(events.map(({ revises_event_id }) => revises_event_id));
  const status = (ofKind(entities, "occurrence")[0]!.value as { status: string }).status;
  return events.filter(({ id }) => !revised.has(id)).every((event) => event.status === status);
};

describe("sync bugs fixed: status history and time tracking (pure)", () => {
  it("two equal first marks merged by one Mac are taken as they are by every other Mac (B9)", () => {
    // Mac A and the web both mark the same Occurrence Completed before Mac A syncs. Ticket 130
    // accepts the pair, and the account then holds two root events for the Occurrence.
    const baseline = snapshot(occurrence());
    const macA = snapshot(marked("completed", earlier), mark("a", "completed", earlier));
    const web = snapshot(marked("completed", later), mark("w", "completed", later));
    const accepted = plan(baseline, macA, web);
    expect(accepted.conflicts).toEqual([]);
    expect(ofKind(accepted.mergedEntities, "status_event").map(({ id }) => id)).toEqual(["a", "w"]);
    // Mac B never touched the Occurrence; its baseline predates both marks.
    const macB = plan(baseline, baseline, { entities: accepted.mergedEntities });
    expect(macB.conflicts).toEqual([]);
    expect(macB.hostedWrites).toEqual([]);
    expect(ops(macB.localWrites).sort()).toEqual(["upsert:occurrence:o", "upsert:status_event:a", "upsert:status_event:w"]);
  });

  it("different first marks, or two corrections of one synced mark, open a review whose answers both apply (B10)", () => {
    const baseline = snapshot(occurrence());
    const local = snapshot(marked("completed", earlier), mark("a", "completed", earlier));
    const hosted = snapshot(marked("not_completed", later), mark("w", "not_completed", later));
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["occurrence", "o", "concurrent_update"]]);
    const synced = snapshot(marked("completed", earlier), mark("a", "completed", earlier));
    const fixLocal = snapshot(marked("not_completed", later), mark("a", "completed", earlier), mark("l2", "not_completed", later, "a", "completed"));
    const fixHosted = snapshot(marked("not_completed", later), mark("a", "completed", earlier), mark("h2", "not_completed", later, "a", "completed"));
    expect(plan(synced, fixLocal, fixHosted).conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["occurrence", "o", "history_branch"]]);
    for (const [base, mine, theirs] of [[baseline, local, hosted], [synced, fixLocal, fixHosted]] as const) {
      for (const choice of ["local", "hosted"] as const) {
        const answered = review(base, mine, theirs, choice);
        expect(answered.conflicts).toEqual([]);
        const chosen = (choice === "local" ? mine : theirs).entities.find(({ kind }) => kind === "occurrence")!.value as { status: string };
        expect((ofKind(answered.mergedEntities, "occurrence")[0]!.value as { status: string }).status).toBe(chosen.status);
        // Every status change the answer makes has its event, so the next sync is clean.
        expect(leavesAgree(answered.mergedEntities)).toBe(true);
        const merged = { entities: answered.mergedEntities };
        const next = plan(merged, merged, merged);
        expect([next.conflicts, next.hostedWrites, next.localWrites]).toEqual([[], [], []]);
      }
    }
  });

  it("two running timers on one Occurrence merge to one running session (B20)", () => {
    // The session with the greatest id keeps running; the other stops where it starts.
    const baseline = snapshot(occurrence());
    const result = plan(baseline, snapshot(occurrence(), session("s-mac", earlier, null)), snapshot(occurrence(), session("s-web", later, null)));
    expect(result.conflicts).toEqual([]);
    expect(ofKind(result.mergedEntities, "time_session").map(({ id, value }) => [id, (value as { stopped_at: string | null }).stopped_at]))
      .toEqual([["s-mac", "2026-12-01T15:01:00.000000Z"], ["s-web", null]]);
    expect(ops(result.hostedWrites)).toEqual(["upsert:time_session:s-mac"]);
    expect(ops(result.localWrites)).toEqual(["upsert:time_session:s-mac", "upsert:time_session:s-web"]);
  });

  it("a Mac's Note and the account's mark on one Occurrence merge field by field (B16, B17)", () => {
    // The web marks Completed; the Mac adds a Note. Each side changed a different field
    // group, so the merge keeps both and needs no review.
    const baseline = snapshot(occurrence());
    const local = snapshot(occurrence({ note: "felt good" }));
    const hosted = snapshot(marked("completed", earlier), mark("w", "completed", earlier));
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(ofKind(result.mergedEntities, "occurrence")[0]!.value).toMatchObject({ status: "completed", note: "felt good" });
    expect(result.hostedWrites.map(({ kind, value }) => [kind, (value as { status?: string; note?: string } | null)?.note])).toEqual([["occurrence", "felt good"]]);
    expect(ops(result.localWrites)).toEqual(["upsert:occurrence:o", "upsert:status_event:w"]);
    expect(leavesAgree(result.mergedEntities)).toBe(true);
  });

  it("Reset tracked time on one device removes the session on every copy (B21)", () => {
    const stopped = session("s", earlier, later);
    const baseline = snapshot(occurrence(), stopped);
    const fromMac = plan(baseline, snapshot(occurrence()), snapshot(occurrence(), stopped));
    expect(fromMac.conflicts).toEqual([]);
    expect(ofKind(fromMac.mergedEntities, "time_session")).toEqual([]);
    expect(ops(fromMac.hostedWrites)).toEqual(["delete:time_session:s"]);
    expect(fromMac.localWrites).toEqual([]);
    const fromWeb = plan(baseline, snapshot(occurrence(), stopped), snapshot(occurrence()));
    expect(ops(fromWeb.localWrites)).toEqual(["delete:time_session:s"]);
    expect(fromWeb.hostedWrites).toEqual([]);
    // A session the other side changed meanwhile asks instead of dropping that change.
    const edited = session("s", earlier, "2026-12-01T15:30:00Z");
    expect(plan(baseline, snapshot(occurrence()), snapshot(occurrence(), edited)).conflicts.map(({ kind, reason }) => `${kind}:${reason}`)).toEqual(["time_session:delete_vs_update"]);
  });
});
