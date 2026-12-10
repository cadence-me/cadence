import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

// Pure halves of the routine shared-time sync bugs that the chaos simulator found (seeds 3
// and 8). The resolver merges a routine's rows one by one and never checks that a follower's
// mirrored times still match the parent times it follows. Each test pins the plan it makes
// today; the comment above it says what it should decide. The gated twins in
// `sync-known-bugs.routine-shared-time.sim.test.ts` show the account and the Mac refusing,
// or the account accepting, these plans.

type Value = Record<string, Json>;
const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const snap = (...entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, ...entities] });
const behavior = (id: string, extra: Value = {}): AccountSyncEntity => ({ kind: "behavior", id, value: {
  id, title: id, description: null, reminder_offset_minutes: 0, parent_behavior_id: null, sub_behavior_sort_order: 0,
  inherit_parent_schedule: false, routine_schedule: null, current_configuration_event_id: null, ...extra,
} });
const parentOf = (id: string, times: [string, string][]) => behavior(id, { routine_schedule: { kind: "parent", times: times.map(([slotId, name]) => ({ slotId, name })) } });
const follower = (id: string, parentId: string, slotIds: string[]) =>
  behavior(id, { parent_behavior_id: parentId, inherit_parent_schedule: true, routine_schedule: { kind: "follow", slotIds } });
const schedule = (id: string, behaviorId: string): AccountSyncEntity => ({ kind: "schedule", id, value: { id, behavior_id: behaviorId, sort_order: 0 } });
const slot = (id: string, behaviorId: string, startTime: string, order = 0): AccountSyncEntity => ({
  kind: "schedule_slot", id, value: { id, behavior_id: behaviorId, behavior_schedule_id: `${behaviorId}-s`, start_time: startTime, sort_order: order },
});
const occurrence = (id: string, behaviorId: string, slotId: string, status: string): AccountSyncEntity => ({
  kind: "occurrence", id, value: { id, behavior_id: behaviorId, behavior_schedule_slot_id: slotId, status, note: null, scheduled_for: "2026-12-02T00:00:00Z" },
});
const plan = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
const review = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot, choice: "local" | "hosted") => {
  const first = plan(baseline, local, hosted);
  return resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: first.fingerprints,
    decisions: first.conflicts.map(({ kind, id }) => ({ kind, id, choice })) });
};
const writes = (list: AccountSyncPlan["hostedWrites"]) => list.map(({ kind, id, operation }) => `${operation} ${kind}:${id}`);
const startOf = (result: AccountSyncPlan, id: string) => (result.mergedEntities.find((entity) => entity.kind === "schedule_slot" && entity.id === id)?.value as Value | undefined)?.start_time ?? null;
const merged = (result: AccountSyncPlan, id: string) => result.mergedEntities.find((entity) => entity.kind === "behavior" && entity.id === id)!.value as Value;

describe("known sync bugs: routine shared times (pure)", () => {
  // Routine P names Morning (slot p-m, 07:00); C follows it (mirror c-m). The Mac retimes
  // Morning to 08:00 (P's and C's slots change together); the web makes D follow Morning
  // (D's own slot d-1 mirrors 07:00). Correct: D's mirror follows the merged parent (08:00),
  // or the plan opens a review. Today the plan has no conflict, leaves D at 07:00 and sends
  // only the retime to the account, whose routine trigger then refuses it.
  it("known bug: a shared time retimed on one device and a follower added on the other merge out of step", () => {
    const routine = [schedule("p-s", "p"), schedule("c-s", "c"), schedule("d-s", "d")];
    const baseline = snap(parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]), behavior("d"), ...routine,
      slot("p-m", "p", "07:00:00"), slot("c-m", "c", "07:00:00"), slot("d-1", "d", "21:00:00"));
    const local = snap(parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]), behavior("d"), ...routine,
      slot("p-m", "p", "08:00:00"), slot("c-m", "c", "08:00:00"), slot("d-1", "d", "21:00:00"));
    const hosted = snap(parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]), follower("d", "p", ["p-m"]), ...routine,
      slot("p-m", "p", "07:00:00"), slot("c-m", "c", "07:00:00"), slot("d-1", "d", "07:00:00"));
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(merged(result, "d")).toMatchObject({ parent_behavior_id: "p", routine_schedule: { kind: "follow", slotIds: ["p-m"] } });
    expect([startOf(result, "p-m"), startOf(result, "c-m"), startOf(result, "d-1")]).toEqual(["08:00:00", "08:00:00", "07:00:00"]);
    expect(writes(result.hostedWrites)).toEqual(["upsert schedule_slot:c-m", "upsert schedule_slot:p-m"]);
  });

  // Seed 3. P names Morning (p-m) and Evening (p-e); C follows both (mirrors c-m, c-e). The
  // web removes Evening: p-e and c-e are deleted, C follows Morning only, and C's untouched
  // Occurrence o at Evening is deleted. The Mac completed o. Correct: "Use this Mac version"
  // keeps o without the removed time (its slot cleared, as the foreign key does) or reviews
  // the removal. Today it carries c-e back with o (`carryParents`), so the plan writes a
  // lone slot row for C at 19:00 while C no longer follows Evening and P no longer has it.
  // The account accepts it (its routine check runs on Behavior rows only); the Mac refuses it.
  it("known bug: keeping the Mac's Occurrence brings back a follower time its parent removed", () => {
    const shared = [schedule("p-s", "p"), schedule("c-s", "c"), slot("p-m", "p", "07:00:00"), slot("c-m", "c", "07:00:00")];
    const both = [parentOf("p", [["p-m", "Morning"], ["p-e", "Evening"]]), follower("c", "p", ["p-m", "p-e"]), slot("p-e", "p", "19:00:00", 1), slot("c-e", "c", "19:00:00", 1)];
    const baseline = snap(...shared, ...both, occurrence("o", "c", "c-e", "unresolved"));
    const local = snap(...shared, ...both, occurrence("o", "c", "c-e", "completed"));
    const hosted = snap(...shared, parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]));
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id, reason }) => `${reason} ${kind}:${id}`)).toEqual(["delete_vs_update occurrence:o"]);
    expect(() => review(baseline, local, hosted, "hosted")).toThrow("An Occurrence with a Note, status history, tracked time, or resolved status cannot be deleted during synchronization.");
    const result = review(baseline, local, hosted, "local");
    expect(merged(result, "c")).toMatchObject({ routine_schedule: { kind: "follow", slotIds: ["p-m"] } });
    expect(merged(result, "p")).toMatchObject({ routine_schedule: { kind: "parent", times: [{ slotId: "p-m" }] } });
    expect([startOf(result, "c-m"), startOf(result, "c-e"), startOf(result, "p-e")]).toEqual(["07:00:00", "19:00:00", null]);
    expect(writes(result.hostedWrites)).toEqual(["upsert occurrence:o", "upsert schedule_slot:c-e"]);
  });

  // Seed 8. The Mac makes X follow P's Morning (X's slots x-1 and x-2 become the mirror: x-1
  // moves to 07:00, x-2 is deleted); the web groups Y under X, so X becomes a parent naming
  // x-1 and x-2. Correct: the review leaves X a consistent Behavior. Today "Use account
  // version" keeps the web's X row but the Mac's slot rows: X stays a parent whose 18:00
  // time names the deleted x-2, and the plan writes only slot rows to the account (which
  // accepts them) and to the Mac (which refuses: "A following sub-behavior needs a shared
  // time on its parent schedule."). "Use this Mac version" throws the depth error.
  it("known bug: Use account version keeps a parent row whose shared time the Mac's slot rows removed", () => {
    const routine = [parentOf("p", [["p-m", "Morning"]]), schedule("p-s", "p"), slot("p-m", "p", "07:00:00"), schedule("x-s", "x"), schedule("y-s", "y")];
    const baseline = snap(...routine, behavior("x"), behavior("y"), slot("x-1", "x", "09:00:00"), slot("x-2", "x", "18:00:00", 1), slot("y-1", "y", "12:00:00"));
    const local = snap(...routine, follower("x", "p", ["p-m"]), behavior("y"), slot("x-1", "x", "07:00:00"), slot("y-1", "y", "12:00:00"));
    const hosted = snap(...routine, parentOf("x", [["x-1", "09:00"], ["x-2", "18:00"]]), behavior("y", { parent_behavior_id: "x", inherit_parent_schedule: true }),
      slot("x-1", "x", "09:00:00"), slot("x-2", "x", "18:00:00", 1), slot("y-1", "y", "09:00:00"), slot("y-2", "y", "18:00:00", 1));
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:x"]);
    expect(() => review(baseline, local, hosted, "local")).toThrow("The account behavior y nests sub-behaviors more than one level deep; review the Behavior groups before synchronizing.");
    const result = review(baseline, local, hosted, "hosted");
    expect(merged(result, "x")).toMatchObject({ parent_behavior_id: null, routine_schedule: { kind: "parent", times: [{ slotId: "x-1" }, { slotId: "x-2" }] } });
    expect([startOf(result, "x-1"), startOf(result, "x-2")]).toEqual(["07:00:00", null]);
    expect(writes(result.hostedWrites)).toEqual(["upsert schedule_slot:x-1", "delete schedule_slot:x-2"]);
  });
});
