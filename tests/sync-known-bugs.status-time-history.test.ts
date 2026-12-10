import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";

// Pure pins for the status history and time tracking sync bugs the chaos simulator found
// (tests/sync-known-bugs.status-time-history.sim.test.ts reproduces each on real stores).
// Each test pins today's faulty plan or throw; its comment says what should happen.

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

describe("known sync bugs: status history and time tracking (pure)", () => {
  it("known bug: two equal first marks merged by one Mac make every other Mac fail with branched hosted history", () => {
    // Mac A and the web both mark the same Occurrence Completed before Mac A syncs. Ticket 130
    // accepts the pair, and the account then holds two root events for the Occurrence.
    const baseline = snapshot(occurrence());
    const macA = snapshot(marked("completed", earlier), mark("a", "completed", earlier));
    const web = snapshot(marked("completed", later), mark("w", "completed", later));
    const accepted = plan(baseline, macA, web);
    expect(accepted.conflicts).toEqual([]);
    expect(ofKind(accepted.mergedEntities, "status_event").map(({ id }) => id)).toEqual(["a", "w"]);
    // Mac B never touched the Occurrence; its baseline predates both marks. Correct: Mac B
    // takes the accepted pair as it is (as the Ticket 319 connector pair already does).
    // Today it throws on every attempt, so Mac B never syncs again.
    expect(() => plan(baseline, baseline, { entities: accepted.mergedEntities })).toThrow("The hosted account snapshot contains branched status history.");
  });

  it("known bug: different first marks on two devices throw instead of opening a review", () => {
    // Correct: an Occurrence conflict the person answers in the review, while the rest syncs
    // (docs/ios-plan/04-accounts-sync-offline.md: "Divergent marks must open review").
    const baseline = snapshot(occurrence());
    const local = snapshot(marked("completed", earlier), mark("a", "completed", earlier));
    const hosted = snapshot(marked("not_completed", later), mark("w", "not_completed", later));
    expect(() => plan(baseline, local, hosted)).toThrow("The account snapshot contains branched status history.");
    // The same holds for two corrections of one synced mark, even to the same status.
    const synced = snapshot(marked("completed", earlier), mark("a", "completed", earlier));
    const fixLocal = snapshot(marked("not_completed", later), mark("a", "completed", earlier), mark("l2", "not_completed", later, "a", "completed"));
    const fixHosted = snapshot(marked("not_completed", later), mark("a", "completed", earlier), mark("h2", "not_completed", later, "a", "completed"));
    expect(() => plan(synced, fixLocal, fixHosted)).toThrow("The account snapshot contains branched status history.");
  });

  it("known bug: two running timers on one Occurrence merge into a plan that breaks the one-running index", () => {
    // Correct: the planner keeps at most one running session per Occurrence (stop the
    // earlier one at the later start, or offer a review). Today both stay running and the
    // plan inserts the second running session into the account.
    const baseline = snapshot(occurrence());
    const result = plan(baseline, snapshot(occurrence(), session("s-mac", earlier, null)), snapshot(occurrence(), session("s-web", later, null)));
    expect(result.conflicts).toEqual([]);
    expect(ofKind(result.mergedEntities, "time_session").map(({ id, value }) => [id, (value as { stopped_at: string | null }).stopped_at])).toEqual([["s-mac", null], ["s-web", null]]);
    expect(result.hostedWrites.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["time_session:s-mac"]);
    expect(result.localWrites.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["time_session:s-web"]);
  });

  it("known bug: Use this Mac version on an Occurrence the account marked drops the status but keeps its event", () => {
    // The web marks Completed; the Mac adds a Note. The review offers both versions.
    const baseline = snapshot(occurrence());
    const local = snapshot(occurrence({ note: "felt good" }));
    const hosted = snapshot(marked("completed", earlier), mark("w", "completed", earlier));
    const review = plan(baseline, local, hosted);
    expect(review.conflicts.map(({ kind, reason }) => `${kind}:${reason}`)).toEqual(["occurrence:concurrent_update"]);
    // Correct: either keep the account's status under the Mac's Note, or append a correction
    // event for the status change the choice makes. Today the accepted plan writes the
    // Occurrence back to Unresolved with no status event, which the account refuses with
    // "An Occurrence status change requires append-only status history." on every attempt.
    const accepted = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: review.fingerprints, decisions: [{ kind: "occurrence", id: "o", choice: "local" }] });
    expect(accepted.conflicts).toEqual([]);
    expect(accepted.hostedWrites.map(({ kind, value }) => [kind, (value as { status?: string } | null)?.status])).toEqual([["occurrence", "unresolved"]]);
    expect(ofKind(accepted.mergedEntities, "status_event").map(({ value }) => (value as { status: string }).status)).toEqual(["completed"]);
    expect((ofKind(accepted.mergedEntities, "occurrence")[0]!.value as { status: string }).status).toBe("unresolved");
  });

  it("known bug: Reset tracked time on one device is restored by the next sync", () => {
    // Correct: the reset removes the sessions on every copy (the Mac commits deletion
    // tombstones for it, docs/DESKTOP_DATA_MODEL.md). Today the planner keeps the session
    // the other copy still holds and writes it back to the device that reset.
    const stopped = session("s", earlier, later);
    const baseline = snapshot(occurrence(), stopped);
    const result = plan(baseline, snapshot(occurrence()), snapshot(occurrence(), stopped));
    expect(result.conflicts).toEqual([]);
    expect(ofKind(result.mergedEntities, "time_session").map(({ id }) => id)).toEqual(["s"]);
    expect(result.localWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`)).toEqual(["upsert:time_session:s"]);
    expect(result.hostedWrites).toEqual([]);
    // The web's reset is undone the same way by a Mac that still holds the session.
    const fromMac = plan(baseline, snapshot(occurrence(), stopped), snapshot(occurrence()));
    expect(fromMac.hostedWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`)).toEqual(["upsert:time_session:s"]);
  });
});
