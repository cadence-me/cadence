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

describe.skipIf(!config)("sync bugs fixed: schedule slot uniqueness", () => {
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

  // B5, fixed by Ticket 403: the Mac applies the web's swap. The Rust sync apply
  // (`sync_apply.rs`) parks every moved time and Occurrence identity before it writes rows one
  // at a time against the SQLite index `slot_parent_start`, as the Behavior editor does.
  it("swapping two times on the web applies on the Mac", async () => {
    await withScript(config!, "known-slots-web-swap", "2026-12-01T15:00:00Z", async ({ macA, a, web, sync }) => {
      const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00", "10:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await edit(web, walk.id, swapTimes);
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const times = async (surface: Surface) => (await surface.behaviors()).find((row) => row.id === walk.id)!
        .schedule_slots.map((slot) => [slot.id, slot.start_time]).sort();
      expect(await times(a)).toEqual(await times(web));
    });
  }, 120_000);

  // Fixed by Ticket 405 (B19): two devices that each add 10:00 to the same schedule end with
  // one 10:00 slot (the account's), and its Occurrences follow it. Each device recorded its
  // own configuration event for the edit, so the Behavior is reviewed; either answer applies.
  it("the same time added on the Mac and on the web merges to one time", async () => {
    for (const choice of ["local", "hosted"] as const) {
      await withScript(config!, `slots-same-time-${choice}`, "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync }) => {
        const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
        expect(await sync(macA)).toMatchObject({ state: "current" });
        await edit(a, walk.id, addTime("10:00"));
        await edit(web, walk.id, addTime("10:00"));
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(macA.review!.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual([`behavior:${walk.id}`]);
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        expect(await sync(macA)).toMatchObject({ state: "current" });
        const times = async (surface: Surface) => (await surface.behaviors()).find((row) => row.id === walk.id)!
          .schedule_slots.map((slot) => [slot.id, slot.start_time]).sort();
        expect((await times(web)).map(([, time]) => time).sort()).toEqual(["09:00:00", "10:00:00"]);
        expect(await times(a)).toEqual(await times(web));
      });
    }
  }, 240_000);
});

describe.skipIf(!config)("sync bugs fixed: append-only Behavior history and routines", () => {
  // Fixed by Ticket 405 (B16, B17): a description (definition history) and a reminder setting
  // (configuration history) are different groups, so both merge, each with its own event.
  it("the Mac and web editing different fields of a Behavior merge with no review", async () => {
    await withScript(config!, "history-different-fields", "2026-12-01T15:00:00Z", async ({ macA, a, web, sync }) => {
      const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await edit(a, walk.id, (values) => ({ ...values, description: "From the Mac" }));
      await edit(web, walk.id, (values) => ({ ...values, reminderOffsetMinutes: 15 }));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      for (const surface of [a, web]) {
        expect((await surface.behaviors()).find((row) => row.id === walk.id)).toMatchObject({ description: "From the Mac", reminder_offset_minutes: 15 });
      }
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  // Fixed by Ticket 405 (B18): the review on Y takes the chosen side's whole group, so either
  // answer applies and groups stay one level deep.
  it("the Mac and the web regrouping the same Behaviors is reviewed and either answer applies", async () => {
    for (const choice of ["local", "hosted"] as const) {
      await withScript(config!, `routine-regroup-${choice}`, "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync }) => {
        const x = await a.createBehavior(dailyBehavior("X", ["09:00"]));
        const y = await a.createBehavior(dailyBehavior("Y", ["10:00"]));
        const z = await a.createBehavior(dailyBehavior("Z", ["11:00"]));
        expect(await sync(macA)).toMatchObject({ state: "current" });
        await edit(a, x.id, (values) => ({ ...values, parentBehaviorId: y.id, inheritParentSchedule: true }));
        await edit(web, y.id, (values) => ({ ...values, parentBehaviorId: z.id, inheritParentSchedule: true }));
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(macA.review!.conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual([`behavior:${y.id}`]);
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        const parents = Object.fromEntries((await web.behaviors()).map((row) => [row.title, row.parent_behavior_id]));
        expect(parents).toMatchObject(choice === "local" ? { X: y.id, Y: null, Z: null } : { X: null, Y: z.id, Z: null });
        expect(await sync(macA)).toMatchObject({ state: "current" });
      });
    }
  }, 240_000);

  // Fixed by Ticket 405 (B14): the web's grouping (with P's promotion) and the Mac's reminder
  // setting are different groups of P, so P keeps its promotion, each with its configuration
  // event, and both Macs keep syncing.
  it("a routine parent promoted on the web and edited on the Mac keeps its promotion on every copy", async () => {
    await withScript(config!, "routine-promotion", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, b, web, sync }) => {
      const parent = await a.createBehavior(dailyBehavior("Morning", ["12:00"]));
      const child = await a.createBehavior(dailyBehavior("Stretch", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });
      await edit(web, child.id, (values) => ({ ...values, parentBehaviorId: parent.id, inheritParentSchedule: true }));
      await edit(a, parent.id, (values) => ({ ...values, reminderOffsetMinutes: 15 }));
      const first = await sync(macA);
      if (first.state === "conflict") expect(await world.resolveReview(macA, world.rng, "local")).toMatchObject({ state: "current" });
      else expect(first).toMatchObject({ state: "current" });
      const routineOf = async (surface: Surface) => (await surface.behaviors()).find((row) => row.id === parent.id)!.routine_schedule;
      expect(await routineOf(web)).toMatchObject({ kind: "parent" });
      expect(await routineOf(a)).toMatchObject({ kind: "parent" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });
      expect(await routineOf(b)).toMatchObject({ kind: "parent" });
      expect(await sync(macB)).toMatchObject({ state: "current" });
    });
  }, 120_000);
});
