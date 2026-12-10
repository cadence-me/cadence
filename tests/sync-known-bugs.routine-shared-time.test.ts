import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

// Pure halves of the routine shared-time sync bugs that the chaos simulator found (seeds 3
// and 8), fixed by Ticket 405 (B27, B28): a routine group merges as a group. A group the
// row-by-row merge leaves out of step becomes one review on its parent, and an answer takes
// the whole group from the chosen side. The gated twins in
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

/** Every active follower's own times equal the parent times it follows. */
const inStep = (result: AccountSyncPlan) => {
  const rows = result.mergedEntities;
  const slots = rows.filter(({ kind }) => kind === "schedule_slot").map(({ id, value }) => ({ id, ...(value as Value) }));
  return rows.filter(({ kind, value }) => kind === "behavior" && ((value as Value).routine_schedule as Value | null)?.kind === "follow").every(({ id, value }) => {
    const followed = (((value as Value).routine_schedule as Value).slotIds as string[]).map((slotId) => slots.find((slot) => slot.id === slotId)?.start_time ?? "missing").sort();
    return JSON.stringify(slots.filter((slot) => slot.behavior_id === id).map((slot) => slot.start_time).sort()) === JSON.stringify(followed);
  });
};

describe("sync bugs fixed: routine shared times (pure)", () => {
  // Routine P names Morning (slot p-m, 07:00); C follows it (mirror c-m). The Mac retimes
  // Morning to 08:00 (P's and C's slots change together); the web makes D follow Morning
  // (D's own slot d-1 mirrors 07:00). The group is reviewed on P; each answer is in step.
  it("a shared time retimed on one device and a follower added on the other open one review on the parent", () => {
    const routine = [schedule("p-s", "p"), schedule("c-s", "c"), schedule("d-s", "d")];
    const baseline = snap(parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]), behavior("d"), ...routine,
      slot("p-m", "p", "07:00:00"), slot("c-m", "c", "07:00:00"), slot("d-1", "d", "21:00:00"));
    const local = snap(parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]), behavior("d"), ...routine,
      slot("p-m", "p", "08:00:00"), slot("c-m", "c", "08:00:00"), slot("d-1", "d", "21:00:00"));
    const hosted = snap(parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]), follower("d", "p", ["p-m"]), ...routine,
      slot("p-m", "p", "07:00:00"), slot("c-m", "c", "07:00:00"), slot("d-1", "d", "07:00:00"));
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:p"]);
    const mine = review(baseline, local, hosted, "local");
    expect(inStep(mine)).toBe(true);
    expect([startOf(mine, "p-m"), startOf(mine, "c-m"), startOf(mine, "d-1")]).toEqual(["08:00:00", "08:00:00", "21:00:00"]);
    expect(merged(mine, "d")).toMatchObject({ parent_behavior_id: null });
    const account = review(baseline, local, hosted, "hosted");
    expect(inStep(account)).toBe(true);
    expect([startOf(account, "p-m"), startOf(account, "c-m"), startOf(account, "d-1")]).toEqual(["07:00:00", "07:00:00", "07:00:00"]);
    expect(account.hostedWrites).toEqual([]);
  });

  // Seed 3. P names Morning (p-m) and Evening (p-e); C follows both (mirrors c-m, c-e). The
  // web removes Evening: p-e and c-e are deleted, C follows Morning only, and C's untouched
  // Occurrence o at Evening is deleted. The Mac completed o. The merge keeps o (B25), without
  // the removed time (its slot cleared, as the foreign key does), and never brings c-e back.
  it("the Mac's completed Occurrence stays without the follower time its parent removed", () => {
    const shared = [schedule("p-s", "p"), schedule("c-s", "c"), slot("p-m", "p", "07:00:00"), slot("c-m", "c", "07:00:00")];
    const both = [parentOf("p", [["p-m", "Morning"], ["p-e", "Evening"]]), follower("c", "p", ["p-m", "p-e"]), slot("p-e", "p", "19:00:00", 1), slot("c-e", "c", "19:00:00", 1)];
    const baseline = snap(...shared, ...both, occurrence("o", "c", "c-e", "unresolved"));
    const local = snap(...shared, ...both, occurrence("o", "c", "c-e", "completed"));
    const hosted = snap(...shared, parentOf("p", [["p-m", "Morning"]]), follower("c", "p", ["p-m"]));
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(inStep(result)).toBe(true);
    expect(merged(result, "c")).toMatchObject({ routine_schedule: { kind: "follow", slotIds: ["p-m"] } });
    expect([startOf(result, "c-m"), startOf(result, "c-e"), startOf(result, "p-e")]).toEqual(["07:00:00", null, null]);
    expect(result.mergedEntities.find(({ kind, id }) => kind === "occurrence" && id === "o")?.value).toMatchObject({ status: "completed", behavior_schedule_slot_id: null });
    expect(writes(result.hostedWrites)).toEqual(["upsert occurrence:o"]);
  });

  // Seed 8. The Mac makes X follow P's Morning (X's slots x-1 and x-2 become the mirror: x-1
  // moves to 07:00, x-2 is deleted); the web groups Y under X, so X becomes a parent naming
  // x-1 and x-2. X is reviewed, and each answer takes X's whole group from its side.
  it("regrouping X on both devices is reviewed on X, and each answer leaves a consistent group", () => {
    const routine = [parentOf("p", [["p-m", "Morning"]]), schedule("p-s", "p"), slot("p-m", "p", "07:00:00"), schedule("x-s", "x"), schedule("y-s", "y")];
    const baseline = snap(...routine, behavior("x"), behavior("y"), slot("x-1", "x", "09:00:00"), slot("x-2", "x", "18:00:00", 1), slot("y-1", "y", "12:00:00"));
    const local = snap(...routine, follower("x", "p", ["p-m"]), behavior("y"), slot("x-1", "x", "07:00:00"), slot("y-1", "y", "12:00:00"));
    const hosted = snap(...routine, parentOf("x", [["x-1", "09:00"], ["x-2", "18:00"]]), behavior("y", { parent_behavior_id: "x", inherit_parent_schedule: true }),
      slot("x-1", "x", "09:00:00"), slot("x-2", "x", "18:00:00", 1), slot("y-1", "y", "09:00:00"), slot("y-2", "y", "18:00:00", 1));
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:x"]);
    const mine = review(baseline, local, hosted, "local");
    expect(merged(mine, "x")).toMatchObject({ parent_behavior_id: "p", routine_schedule: { kind: "follow", slotIds: ["p-m"] } });
    expect(merged(mine, "y")).toMatchObject({ parent_behavior_id: null });
    expect([startOf(mine, "x-1"), startOf(mine, "x-2"), startOf(mine, "y-1"), startOf(mine, "y-2")]).toEqual(["07:00:00", null, "12:00:00", null]);
    expect(inStep(mine)).toBe(true);
    const account = review(baseline, local, hosted, "hosted");
    expect(merged(account, "x")).toMatchObject({ parent_behavior_id: null, routine_schedule: { kind: "parent", times: [{ slotId: "x-1" }, { slotId: "x-2" }] } });
    expect([startOf(account, "x-1"), startOf(account, "x-2"), startOf(account, "y-1"), startOf(account, "y-2")]).toEqual(["09:00:00", "18:00:00", "09:00:00", "18:00:00"]);
    expect(account.hostedWrites).toEqual([]);
  });
});
