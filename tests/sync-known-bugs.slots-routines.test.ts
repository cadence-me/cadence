import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

// Pure halves of the slot and routine sync bugs that the chaos simulator found. Each test
// pins what the resolver decides today; the comment above it says what it should decide.
// The gated twins in `sync-known-bugs.slots-routines.sim.test.ts` show the same plans
// refused by Postgres or SQLite.

type Value = Record<string, Json>;
const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const snap = (...entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, ...entities] });
const behavior = (id: string, extra: Value = {}): AccountSyncEntity => ({ kind: "behavior", id, value: {
  id, title: id, description: null, reminder_offset_minutes: 0, parent_behavior_id: null, sub_behavior_sort_order: 0,
  inherit_parent_schedule: false, routine_schedule: null, current_configuration_event_id: null, ...extra,
} });
const schedule = (id: string, behaviorId: string): AccountSyncEntity => ({ kind: "schedule", id, value: { id, behavior_id: behaviorId, sort_order: 0 } });
const slot = (id: string, behaviorId: string, scheduleId: string, startTime: string, order: number): AccountSyncEntity => ({
  kind: "schedule_slot", id, value: { id, behavior_id: behaviorId, behavior_schedule_id: scheduleId, start_time: startTime, sort_order: order },
});
const event = (kind: "definition_event" | "configuration_event", id: string, behaviorId: string): AccountSyncEntity => ({ kind, id, value: { id, behavior_id: behaviorId } });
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

describe("known sync bugs: schedule slot uniqueness (pure)", () => {
  // Correct: two slots of one schedule may never share a start time (both stores have a
  // unique index on schedule and start time), so the merge should coalesce them or raise a
  // conflict. Today it keeps both and sends the second one to the account, where the
  // unique index refuses it on every attempt.
  it("known bug: a time added at the same clock time on two devices merges into two slots at 10:00", () => {
    const base = [behavior("b"), schedule("s", "b"), slot("nine", "b", "s", "09:00:00", 0)];
    const result = plan(snap(...base), snap(...base, slot("mac-ten", "b", "s", "10:00:00", 1)), snap(...base, slot("web-ten", "b", "s", "10:00:00", 1)));
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities.filter(({ kind, value }) => kind === "schedule_slot" && (value as Value).start_time === "10:00:00").map(({ id }) => id))
      .toEqual(["mac-ten", "web-ten"]);
    expect(result.hostedWrites).toMatchObject([{ kind: "schedule_slot", id: "mac-ten", operation: "upsert", value: { behavior_schedule_id: "s", start_time: "10:00:00" } }]);
  });
});

describe("known sync bugs: append-only Behavior history in conflict review (pure)", () => {
  // The Mac changed the description (definition history), the web changed the reminder
  // offset (configuration history). Correct: "Use this Mac version" either keeps the web's
  // untouched settings or carries a configuration event for the settings it reverts.
  // Today the hosted write reverts the offset with no configuration event, which
  // apply_account_sync_plan refuses ("A Behavior configuration change requires
  // append-only configuration history."), so that answer can never be applied.
  it("known bug: Use this Mac version reverts the web's settings with no configuration event", () => {
    const baseline = snap(behavior("b", { description: "before", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"));
    const local = snap(behavior("b", { description: "mac", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"), event("definition_event", "d-mac", "b"));
    const hosted = snap(behavior("b", { description: "before", reminder_offset_minutes: 15, current_configuration_event_id: "c-web" }),
      event("configuration_event", "c0", "b"), event("configuration_event", "c-web", "b"));
    expect(plan(baseline, local, hosted).conflicts).toMatchObject([{ kind: "behavior", id: "b", reason: "concurrent_update" }]);
    const result = review(baseline, local, hosted, "local");
    expect(hostedWrite(result, "behavior", "b")).toMatchObject({ operation: "upsert", value: { description: "mac", reminder_offset_minutes: 0, current_configuration_event_id: "c0" } });
    expect(historyFor(result, "b")).toEqual(["definition_event"]);
  });

  // Same mechanism the other way round: the Mac changed a setting, the web the description.
  // Today the hosted write reverts the description with no definition event, refused as
  // "A Behavior definition change requires append-only definition history."
  it("known bug: Use this Mac version reverts the web's description with no definition event", () => {
    const baseline = snap(behavior("b", { description: "before", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"));
    const local = snap(behavior("b", { description: "before", reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }),
      event("configuration_event", "c0", "b"), event("configuration_event", "c-mac", "b"));
    const hosted = snap(behavior("b", { description: "web", current_configuration_event_id: "c0" }), event("configuration_event", "c0", "b"), event("definition_event", "d-web", "b"));
    const result = review(baseline, local, hosted, "local");
    expect(hostedWrite(result, "behavior", "b")).toMatchObject({ value: { description: "before", reminder_offset_minutes: 15 } });
    expect(historyFor(result, "b")).toEqual(["configuration_event"]);
  });
});

describe("known sync bugs: routines across devices (pure)", () => {
  const routineParent = (id: string, slotId: string, extra: Value = {}) =>
    behavior(id, { routine_schedule: { kind: "parent", times: [{ slotId, name: "10:00" }] }, ...extra });
  const graph = (id: string) => [schedule(`${id}-s`, id), slot(`${id}-slot`, id, `${id}-s`, "10:00:00", 0)];

  // The Mac made X a sub-behavior of Y (so Y became a routine parent); the web made Y a
  // sub-behavior of Z. Correct: the review offers at least one answer that applies, for
  // example by reviewing X's link together with Y. Today "Use account version" throws the
  // depth error, and "Use this Mac version" sends Y's new link and routine schedule to
  // the account with no configuration event, which the account refuses.
  it("known bug: neither review answer applies after two devices regroup the same Behaviors", () => {
    const shared = [...graph("x"), ...graph("y"), ...graph("z")];
    const baseline = snap(behavior("x"), behavior("y"), behavior("z"), ...shared);
    const local = snap(behavior("x", { parent_behavior_id: "y", inherit_parent_schedule: true }), routineParent("y", "y-slot"), behavior("z"), ...shared);
    const hosted = snap(behavior("x"), behavior("y", { parent_behavior_id: "z", inherit_parent_schedule: true }), routineParent("z", "z-slot"), ...shared);
    expect(plan(baseline, local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["behavior:y"]);
    expect(() => review(baseline, local, hosted, "hosted")).toThrow("The account behavior x nests sub-behaviors more than one level deep; review the Behavior groups before synchronizing.");
    const mine = review(baseline, local, hosted, "local");
    expect(hostedWrite(mine, "behavior", "y")).toMatchObject({ value: { parent_behavior_id: null, routine_schedule: { kind: "parent" } } });
    expect(historyFor(mine, "y")).toEqual([]);
  });

  // Round one: the web attached C to P (P became a routine parent) while the Mac changed
  // P's reminder offset. "Use this Mac version" is accepted, and the merge keeps P as a
  // parent with a child but no routine schedule. Correct: the merge keeps the promotion
  // (both stores promote a parent when its first child links). Today it drops it.
  it("known bug: Use this Mac version leaves a parent with a child and no routine schedule", () => {
    const baseline = snap(behavior("p", { current_configuration_event_id: "c0" }), event("configuration_event", "c0", "p"), behavior("c"), ...graph("p"), ...graph("c"));
    const local = snap(behavior("p", { reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }), event("configuration_event", "c0", "p"),
      event("configuration_event", "c-mac", "p"), behavior("c"), ...graph("p"), ...graph("c"));
    const hosted = snap(routineParent("p", "p-slot", { current_configuration_event_id: "c0" }), event("configuration_event", "c0", "p"),
      behavior("c", { parent_behavior_id: "p", inherit_parent_schedule: true }), ...graph("p"), ...graph("c"));
    const result = review(baseline, local, hosted, "local");
    const merged = (id: string) => result.mergedEntities.find((entity) => entity.kind === "behavior" && entity.id === id)!.value as Value;
    expect(merged("c")).toMatchObject({ parent_behavior_id: "p" });
    expect(merged("p")).toMatchObject({ routine_schedule: null, reminder_offset_minutes: 15 });
  });

  // Round two: the Mac's SQLite trigger `behaviors_promote_parent_update` promoted P when C
  // linked locally, so the Mac now differs from the baseline in P's routine schedule only.
  // Correct: the plan carries what the account needs to accept the promotion (or the
  // merge never leaves the state above). Today it sends a lone Behavior write, which
  // apply_account_sync_plan refuses on every sync ("A Behavior configuration change
  // requires append-only configuration history.").
  it("known bug: the Mac's local parent promotion is planned as a lone Behavior write", () => {
    const rest = [event("configuration_event", "c-mac", "p"), behavior("c", { parent_behavior_id: "p", inherit_parent_schedule: true }), ...graph("p"), ...graph("c")];
    const baseline = snap(behavior("p", { reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }), ...rest);
    const local = snap(routineParent("p", "p-slot", { reminder_offset_minutes: 15, current_configuration_event_id: "c-mac" }), ...rest);
    const result = plan(baseline, local, baseline);
    expect(result.conflicts).toEqual([]);
    expect(result.hostedWrites.map(({ kind, id, operation }) => `${kind}:${id}:${operation}`)).toEqual(["behavior:p:upsert"]);
    expect(hostedWrite(result, "behavior", "p")).toMatchObject({ expected: { routine_schedule: null }, value: { routine_schedule: { kind: "parent" } } });
  });
});
