import { describe, expect, it, vi } from "vitest";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";
import type { Surface } from "./helpers/sync-chaos/surfaces";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

const SLOT_UNIQUE = "duplicate key value violates unique constraint \"behavior_schedule_slots_schedule_start_time_key\"";
const LOCAL_CONSTRAINT = "A local ownership, uniqueness, history, or data constraint rejected the transaction.";
const CONFIGURATION_HISTORY = "A Behavior configuration change requires append-only configuration history.";
const failed = (message: string) => ({ state: "failed", message });

/** The Behavior editor on one device: open the stored Behavior, change the form, save. */
async function edit(surface: Surface, id: string, change: (values: BehaviorInput) => BehaviorInput) {
  const stored = (await surface.behaviors()).find((row) => row.id === id)!;
  await surface.updateBehavior(stored, change(valuesFromGraph(stored)));
}
const swapTimes = (values: BehaviorInput) => {
  const [first, second] = values.schedules[0]!.timeEntries;
  [first!.startTime, second!.startTime] = [second!.startTime, first!.startTime];
  return values;
};
const addTime = (startTime: string) => (values: BehaviorInput) => {
  const entries = values.schedules[0]!.timeEntries;
  entries.push({ kind: "exact", preset: null, startTime, endTime: null, sortOrder: entries.length });
  return values;
};

describe.skipIf(!config)("known sync bugs: schedule slot uniqueness", () => {
  // Fixed by Ticket 402 (B4): the account applies the Mac's swap, which is a valid final
  // state. apply_account_sync_plan deletes planned times first and parks every moved time
  // before its upserts, so no row passes through the other's old time (the non-deferrable
  // unique index (behavior_schedule_id, start_time) stays).
  it("swapping two times on the Mac reaches the account", async () => {
    await withScript(config!, "known-slots-mac-swap", "2026-12-01T15:00:00Z", async ({ macA, a, web, sync }) => {
      const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00", "10:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const slots = async (surface: Surface) => (await surface.behaviors()).find((row) => row.id === walk.id)!
        .schedules!.flatMap((schedule) => schedule.schedule_slots.map((slot) => [slot.id, slot.start_time])).sort();
      const before = await slots(a);
      await edit(a, walk.id, swapTimes);
      const swapped = await slots(a);
      expect(swapped).not.toEqual(before);
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await slots(web)).toEqual(swapped);
    });
  }, 120_000);

  // Correct: the Mac applies the web's swap. Today the Rust sync apply (`sync_apply.rs`,
  // `row_write::<BehaviorScheduleSlot>`) also writes slot rows one at a time against the
  // SQLite index `slot_parent_start`, which raises "UNIQUE constraint failed:
  // behavior_schedule_slots.behavior_schedule_id, behavior_schedule_slots.start_time"; `db::error`
  // reports it with the generic message below, and the Mac can never sync again.
  it("known bug: swapping two times on the web fails the Mac's local apply on every sync", async () => {
    await withScript(config!, "known-slots-web-swap", "2026-12-01T15:00:00Z", async ({ macA, a, web, sync }) => {
      const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00", "10:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await edit(web, walk.id, swapTimes);
      expect(await sync(macA)).toEqual(failed(LOCAL_CONSTRAINT));
      expect(await sync(macA)).toEqual(failed(LOCAL_CONSTRAINT));
    });
  }, 120_000);

  // Correct: two devices that each add 10:00 to the same schedule end with one 10:00 slot
  // (or a review that can pick one). Today the merge keeps both slot ids; the review that
  // opens (the Behavior and its future Occurrences) fails with the unique-index error
  // whichever answer the person gives, and it stays open.
  it("known bug: the same time added on the Mac and on the web can never be reviewed", async () => {
    await withScript(config!, "known-slots-same-time", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync }) => {
      const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await edit(a, walk.id, addTime("10:00"));
      await edit(web, walk.id, addTime("10:00"));
      expect(await sync(macA)).toMatchObject({ state: "conflict" });
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed(SLOT_UNIQUE));
      expect(await world.resolveReview(macA, world.rng, "hosted")).toEqual(failed(SLOT_UNIQUE));
      expect(await sync(macA)).toMatchObject({ state: "conflict" });
    });
  }, 120_000);
});

describe.skipIf(!config)("known sync bugs: append-only Behavior history and routines", () => {
  // Correct: "Use this Mac version" applies (keeping the web's untouched settings, or
  // recording the reverted settings as configuration history). Today the plan reverts the
  // web's reminder offset with no configuration event and the account refuses it; only
  // "Use account version" works, which discards the Mac's edit. With the fields the other
  // way round (Mac setting, web description) the refusal is "A Behavior definition change
  // requires append-only definition history."
  it("known bug: Use this Mac version is refused after the Mac and web edit different fields of a Behavior", async () => {
    await withScript(config!, "known-history-mac-version", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync }) => {
      const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await edit(a, walk.id, (values) => ({ ...values, description: "From the Mac" }));
      await edit(web, walk.id, (values) => ({ ...values, reminderOffsetMinutes: 15 }));
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed(CONFIGURATION_HISTORY));
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed(CONFIGURATION_HISTORY));
    });
  }, 120_000);

  // Correct: one of the two answers applies. Today "Use this Mac version" is refused by the
  // configuration-history rule above, and "Use account version" makes the resolver throw the
  // depth error, because X's link (Mac) is merged without review under Y's link (web). The
  // Mac stays in conflict until the person ungroups X on the Mac by hand.
  it("known bug: neither review answer applies after the Mac and the web regroup the same Behaviors", async () => {
    await withScript(config!, "known-routine-regroup", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync }) => {
      const x = await a.createBehavior(dailyBehavior("X", ["09:00"]));
      const y = await a.createBehavior(dailyBehavior("Y", ["10:00"]));
      const z = await a.createBehavior(dailyBehavior("Z", ["11:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await edit(a, x.id, (values) => ({ ...values, parentBehaviorId: y.id, inheritParentSchedule: true }));
      await edit(web, y.id, (values) => ({ ...values, parentBehaviorId: z.id, inheritParentSchedule: true }));
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(macA.review!.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual([`behavior:${y.id}`]);
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed(CONFIGURATION_HISTORY));
      expect(await world.resolveReview(macA, world.rng, "hosted")).toEqual(failed(
        `The account behavior ${x.id} nests sub-behaviors more than one level deep; review the Behavior groups before synchronizing.`));
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
    });
  }, 120_000);

  // Correct: after the review both stores hold P as a routine parent and later syncs are
  // quiet. Today "Use this Mac version" writes P back to the account without its routine
  // schedule while C stays its child; the Mac's SQLite trigger `behaviors_promote_parent_update`
  // promotes P again when C links locally, and from then on every sync of either Mac sends
  // that promotion alone and is refused. It clears only if the person edits P's settings
  // again on the stuck Mac (and then the other Mac conflicts).
  it("known bug: after Use this Mac version on a new routine parent, both Macs stop syncing", async () => {
    await withScript(config!, "known-routine-promotion", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, b, web, sync }) => {
      const parent = await a.createBehavior(dailyBehavior("Morning", ["12:00"]));
      const child = await a.createBehavior(dailyBehavior("Stretch", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });
      await edit(web, child.id, (values) => ({ ...values, parentBehaviorId: parent.id, inheritParentSchedule: true }));
      await edit(a, parent.id, (values) => ({ ...values, reminderOffsetMinutes: 15 }));
      expect(await sync(macA)).toMatchObject({ state: "conflict" });
      expect(await world.resolveReview(macA, world.rng, "local")).toMatchObject({ state: "current" });
      const routineOf = async (surface: Surface) => (await surface.behaviors()).find((row) => row.id === parent.id)!.routine_schedule;
      expect(await routineOf(web)).toBeNull();
      expect(await routineOf(a)).toMatchObject({ kind: "parent" });
      expect(await sync(macA)).toEqual(failed(CONFIGURATION_HISTORY));
      expect(await sync(macA)).toEqual(failed(CONFIGURATION_HISTORY));
      expect(await sync(macB)).toMatchObject({ state: "current" });
      expect(await routineOf(b)).toMatchObject({ kind: "parent" });
      expect(await sync(macB)).toEqual(failed(CONFIGURATION_HISTORY));
    });
  }, 120_000);
});
