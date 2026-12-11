import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

// Pure halves of the slot and routine sync bugs that the chaos simulator found, fixed by
// Ticket 405. Each test pins the corrected plan.
// The gated twins in `sync-known-bugs.slots-routines.sim.test.ts` show the same plans
// refused by Postgres or SQLite.

type Value = Record<string, Json>;
const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const snap = (...entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, ...entities] });
const behavior = (id: string, extra: Value = {}): AccountSyncEntity => ({ kind: "behavior", id, value: {
  id, title: id, description: null, reminder_offset_minutes: 0, parent_behavior_id: null, sub_behavior_sort_order: 0,
  inherit_parent_schedule: false, routine_schedule: null, current_configuration_event_id: null, ...extra,
} });
const schedule = (id: string, behaviorId: string): AccountSyncEntity => ({ kind: "schedule", id, value: { id, behavior_id: behaviorId, recurrence_rule: { frequency: "daily", interval: 1 }, sort_order: 0 } });
const slot = (id: string, behaviorId: string, scheduleId: string, startTime: string, order: number): AccountSyncEntity => ({
  kind: "schedule_slot", id, value: { id, behavior_id: behaviorId, behavior_schedule_id: scheduleId, kind: "exact", preset: null, start_time: startTime, end_time: null, sort_order: order },
});
const event = (kind: "definition_event" | "configuration_event", id: string, behaviorId: string, extra: Value = {}): AccountSyncEntity => ({ kind, id, value: { id, behavior_id: behaviorId, ...extra } });
const plan = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
const review = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot, choice: "local" | "hosted") => {
  const first = plan(baseline, local, hosted);
  return resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: first.fingerprints,
    decisions: first.conflicts.map(({ kind, id }) => ({ kind, id, choice })) });
};
const hostedWrite = (result: AccountSyncPlan, kind: string, id: string) => result.hostedWrites.find((write) => write.kind === kind && write.id === id);
const historyFor = (result: AccountSyncPlan, behaviorId: string) => result.hostedWrites
  .filter(({ kind, value }) => (kind === "definition_event" || kind === "configuration_event") && (value as Value | null)?.behavior_id === behaviorId)
  .map(({ kind }) => kind);

const minted = (result: AccountSyncPlan, behaviorId: string) => result.hostedWrites.filter(({ kind, value }) => kind === "configuration_event"
  && (value as Value).behavior_id === behaviorId && (value as Value).reason_code === "account_sync_merge");

describe("sync bugs fixed: schedule slot uniqueness (pure)", () => {
  // B19: two slots of one schedule never share a start time (both stores have a unique
  // index on schedule and start time), so the same time added on two devices is one time.
  it("a time added at the same clock time on two devices merges into one slot at 10:00", () => {
    const base = [behavior("b"), schedule("s", "b"), slot("nine", "b", "s", "09:00:00", 0)];
    const result = plan(snap(...base), snap(...base, slot("mac-ten", "b", "s", "10:00:00", 1)), snap(...base, slot("web-ten", "b", "s", "10:00:00", 1)));
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(({ kind, value }) => kind === "schedule_slot" && (value as Value).start_time === "10:00:00").map(({ id }) => id))
      .toEqual(["web-ten"]);
    expect(result.hostedWrites).toEqual([]);
    expect(result.localWrites.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`).sort()).toEqual(["delete:schedule_slot:mac-ten", "upsert:schedule_slot:web-ten"]);
  });

  // B35: two different times added at the same position take distinct positions.
  it("a time added on each side at the same position keeps unique positions", () => {
    const base = [behavior("b"), schedule("s", "b"), slot("nine", "b", "s", "09:00:00", 0)];
    const result = plan(snap(...base), snap(...base, slot("mac-ten", "b", "s", "10:00:00", 1)), snap(...base, slot("web-noon", "b", "s", "12:00:00", 1)));
    expect(result.conflicts).toEqual([]);
    const orders = result.mergedEntities.filter(({ kind }) => kind === "schedule_slot").map(({ id, value }) => `${id}#${(value as Value).sort_order}`).sort();
    expect(orders).toEqual(["mac-ten#1", "nine#0", "web-noon#2"]);
  });
});

describe("sync bugs fixed: append-only Behavior history in conflict review (pure)", () => {
  // B16, B17: each side changed a different tracked group of the Behavior, so the merge
  // keeps both changes, each with the history event its own side wrote, and asks nothing.
  it("a Mac description edit and a web settings edit merge with both histories", () => {
    const baseline = snap(behavior("b", { description: "before", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"));
    const local = snap(behavior("b", { description: "mac", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"), event("definition_event", "d-mac", "b", { next_title: "b", next_description: "mac" }));
    const hosted = snap(behavior("b", { description: "before", reminder_offset_minutes: 15, current_configuration_event_id: "c-web" }),
      event("configuration_event", "c0", "b"), event("configuration_event", "c-web", "b"));
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(hostedWrite(result, "behavior", "b")).toMatchObject({ operation: "upsert", value: { description: "mac", reminder_offset_minutes: 15, current_configuration_event_id: "c-web" } });
    expect(historyFor(result, "b")).toEqual(["definition_event"]);
  });

  it("a Mac settings edit and a web description edit merge with both histories", () => {
    const baseline = snap(behavior("b", { description: "before", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"));
    const local = snap(behavior("b", { description: "before", reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }),
      event("configuration_event", "c0", "b"), event("configuration_event", "c-mac", "b"));
    const hosted = snap(behavior("b", { description: "web", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"), event("definition_event", "d-web", "b", { next_title: "b", next_description: "web" }));
    const result = plan(baseline, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(hostedWrite(result, "behavior", "b")).toMatchObject({ value: { description: "web", reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" } });
    expect(historyFor(result, "b")).toEqual(["configuration_event"]);
  });
});

describe("sync bugs fixed: routines across devices (pure)", () => {
  const routineParent = (id: string, slotId: string, extra: Value = {}) =>
    behavior(id, { routine_schedule: { kind: "parent", times: [{ slotId, name: "10:00" }] }, ...extra });
  const graph = (id: string) => [schedule(`${id}-s`, id), slot(`${id}-slot`, id, `${id}-s`, "10:00:00", 0)];
  const depthOne = (result: AccountSyncPlan) => {
    const parents = new Map(result.mergedEntities.filter(({ kind }) => kind === "behavior").map(({ id, value }) => [id, (value as Value).parent_behavior_id ?? null]));
    return [...parents.values()].every((parent) => parent === null || parents.get(parent as string) === null);
  };

  // B18: the Mac made X a sub-behavior of Y (so Y became a routine parent); the web made Y
  // a sub-behavior of Z. The review asks about Y, and each answer keeps one level.
  it("regrouping the same Behaviors on two devices opens a review whose answers both apply", () => {
    const shared = [...graph("x"), ...graph("y"), ...graph("z")];
    const baseline = snap(behavior("x"), behavior("y"), behavior("z"), ...shared);
    const local = snap(behavior("x", { parent_behavior_id: "y", inherit_parent_schedule: true }), routineParent("y", "y-slot"), behavior("z"), ...shared);
    const hosted = snap(behavior("x"), behavior("y", { parent_behavior_id: "z", inherit_parent_schedule: true }), routineParent("z", "z-slot"), ...shared);
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:y"]);
    const account = review(baseline, local, hosted, "hosted");
    expect(depthOne(account)).toBe(true);
    expect(account.hostedWrites).toEqual([]);
    const mine = review(baseline, local, hosted, "local");
    expect(depthOne(mine)).toBe(true);
    expect(hostedWrite(mine, "behavior", "y")).toMatchObject({ value: { parent_behavior_id: null, routine_schedule: { kind: "parent" } } });
    expect(hostedWrite(mine, "behavior", "x")).toMatchObject({ value: { parent_behavior_id: "y" } });
  });

  // B14 round one: the web attached C to P (P became a routine parent) while the Mac
  // changed P's reminder offset. The two changes merge, and P keeps its promotion.
  it("a Mac settings edit keeps the web's promotion of a parent", () => {
    const baseline = snap(behavior("p", { current_configuration_event_id: "c0" }), event("configuration_event", "c0", "p"), behavior("c"), ...graph("p"), ...graph("c"));
    const local = snap(behavior("p", { reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }), event("configuration_event", "c0", "p"),
      event("configuration_event", "c-mac", "p"), behavior("c"), ...graph("p"), ...graph("c"));
    const hosted = snap(routineParent("p", "p-slot", { current_configuration_event_id: "c0" }), event("configuration_event", "c0", "p"),
      behavior("c", { parent_behavior_id: "p", inherit_parent_schedule: true }), ...graph("p"), ...graph("c"));
    const result = review(baseline, local, hosted, "local");
    const merged = (id: string) => result.mergedEntities.find((entity) => entity.kind === "behavior" && entity.id === id)!.value as Value;
    expect(merged("c")).toMatchObject({ parent_behavior_id: "p" });
    expect(merged("p")).toMatchObject({ routine_schedule: { kind: "parent" }, reminder_offset_minutes: 15 });
  });

  // B14 round two: the Mac's SQLite trigger promoted P when C linked locally. The account
  // accepts a promotion with its configuration event; the merge writes one when no copy did.
  it("the Mac's local parent promotion carries a configuration event", () => {
    const rest = [event("configuration_event", "c-mac", "p"), behavior("c", { parent_behavior_id: "p", inherit_parent_schedule: true }), ...graph("p"), ...graph("c")];
    const full = { timezone: "UTC", browser_reminder_enabled: false, email_reminder_enabled: false, active: true, category_id: null };
    const baseline = snap(behavior("p", { ...full, reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }), ...rest);
    const local = snap(routineParent("p", "p-slot", { ...full, reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }), ...rest);
    const result = plan(baseline, local, baseline);
    expect(result.conflicts).toEqual([]);
    expect(minted(result, "p")).toHaveLength(1);
    expect(hostedWrite(result, "behavior", "p")).toMatchObject({ expected: { routine_schedule: null }, value: { routine_schedule: { kind: "parent" }, current_configuration_event_id: minted(result, "p")[0]!.id } });
    expect(minted(result, "p")[0]!.value).toMatchObject({ event_kind: "revision", changed_fields: ["routine_schedule"], source: "system" });
  });
});
