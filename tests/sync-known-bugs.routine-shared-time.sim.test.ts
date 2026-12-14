import { describe, expect, it, vi } from "vitest";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript, type Script } from "./helpers/sync-chaos/script";
import type { Surface } from "./helpers/sync-chaos/surfaces";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

// Routines (Ticket 391): a parent names shared times; a follower stores the parent slot IDs
// it follows and its own mirrored copy of those times. The account sync merges each row on
// its own, so a change to the parent on one device and to a follower on the other can merge
// into a group whose follower no longer matches its parent. The pure halves are in
// `sync-known-bugs.routine-shared-time.test.ts`. Ticket 405 reviews such a group on its parent.


/** The Behavior editor on one device: open the stored Behavior, change the form, save. */
async function edit(surface: Surface, id: string, change: (values: BehaviorInput) => BehaviorInput) {
  const stored = (await surface.behaviors()).find((row) => row.id === id)!;
  await surface.updateBehavior(stored, change(valuesFromGraph(stored)));
}
/** The form's routine choice: follow the parent's named times (the form posts `routine_slot_id`). */
const follow = (parentId: string, slotIds: string[]) => (values: BehaviorInput): BehaviorInput =>
  ({ ...values, parentBehaviorId: parentId, inheritParentSchedule: true, routineSchedule: { kind: "follow", slotIds } });
const retime = (slotId: string, startTime: string) => (values: BehaviorInput) => {
  for (const schedule of values.schedules) for (const entry of schedule.timeEntries) if (entry.id === slotId) entry.startTime = startTime;
  values.scheduledTime = values.schedules[0]!.timeEntries[0]!.startTime;
  return values;
};
const removeTime = (slotId: string) => (values: BehaviorInput) => {
  for (const schedule of values.schedules) schedule.timeEntries = schedule.timeEntries.filter((entry) => entry.id !== slotId).map((entry, sortOrder) => ({ ...entry, sortOrder }));
  return values;
};
const startTimes = async (surface: Surface, id: string) => (await surface.behaviors()).find((row) => row.id === id)!
  .schedules!.flatMap((schedule) => schedule.schedule_slots.map((slot) => slot.start_time)).sort();

/**
 * Mac A creates "Morning routine" with named times Morning (07:00) and Evening (19:00), the
 * follower "Stretch" (Morning, or both times) and the standalone "Floss"; both Macs sync.
 */
async function routine({ a, macA, macB, sync }: Script, stretchFollows: "morning" | "both" = "morning") {
  const morning = crypto.randomUUID(), evening = crypto.randomUUID();
  const base = dailyBehavior("Morning routine", ["07:00", "19:00"]);
  const parent: BehaviorInput = {
    ...base, schedules: [{ ...base.schedules[0]!, timeEntries: base.schedules[0]!.timeEntries.map((entry, index) => ({ ...entry, id: index ? evening : morning })) }],
    routineSchedule: { kind: "parent", times: [{ slotId: morning, name: "Morning" }, { slotId: evening, name: "Evening" }] },
  };
  await a.createGroup(parent, [{ ...dailyBehavior("Stretch", ["07:00"]), inheritParentSchedule: true,
    routineSchedule: { kind: "follow", slotIds: stretchFollows === "both" ? [morning, evening] : [morning] } }]);
  const floss = await a.createBehavior(dailyBehavior("Floss", ["21:00"]));
  expect(await sync(macA)).toMatchObject({ state: "current" });
  expect(await sync(macB)).toMatchObject({ state: "current" });
  const rows = await a.behaviors();
  return { parent: rows.find((row) => row.title === "Morning routine")!, stretch: rows.find((row) => row.title === "Stretch")!, floss, morning, evening };
}

/** Both answers of a review: each must apply and leave every copy syncing. */
const ANSWERS = ["local", "hosted"] as const;
/** After an answer: the account accepts the next sync from every Mac, so the group is consistent. */
async function settles({ macA, macB, sync }: Script) {
  expect(macA.review).toBeNull();
  expect(await sync(macA)).toMatchObject({ state: "current" });
  expect(await sync(macB)).toMatchObject({ state: "current" });
}

describe.skipIf(!config)("sync bugs fixed: routine shared times changed on two devices", () => {
  // Fixed by Ticket 405 (B27 merge half): a merged routine whose follower no longer matches
  // its parent is reviewed on the parent, and either answer takes the chosen side's whole
  // group (parent, followers, schedules and times), so the account's routine check accepts it.
  it("retiming a shared time on the Mac while the web adds a follower to it is reviewed and either answer applies", async () => {
    for (const choice of ANSWERS) {
      await withScript(config!, `routine-retime-follow-${choice}`, "2026-12-01T15:00:00Z", async (script) => {
        const { world, macA, a, web, sync } = script;
        const { parent, floss, morning } = await routine(script);
        await edit(a, parent.id, retime(morning, "08:00"));
        await edit(web, floss.id, follow(parent.id, [morning]));
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(macA.review!.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", parent.id]]);
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        expect(await startTimes(web, parent.id)).toEqual(choice === "local" ? ["08:00:00", "19:00:00"] : ["07:00:00", "19:00:00"]);
        await settles(script);
      });
    }
  }, 120_000);

  it("removing a shared time on the Mac while the web adds a follower to it is reviewed and either answer applies", async () => {
    for (const choice of ANSWERS) {
      await withScript(config!, `routine-remove-follow-${choice}`, "2026-12-01T15:00:00Z", async (script) => {
        const { world, macA, a, web, sync } = script;
        const { parent, floss, evening } = await routine(script);
        await edit(a, parent.id, removeTime(evening));
        await edit(web, floss.id, follow(parent.id, [evening]));
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        expect(await startTimes(web, parent.id)).toEqual(choice === "local" ? ["07:00:00"] : ["07:00:00", "19:00:00"]);
        await settles(script);
      });
    }
  }, 120_000);

  // The same route the other way round: the web removes the time, the Mac adds a follower.
  it("removing a shared time on the web while the Mac adds a follower to it is reviewed and either answer applies", async () => {
    for (const choice of ANSWERS) {
      await withScript(config!, `routine-follow-remove-${choice}`, "2026-12-01T15:00:00Z", async (script) => {
        const { world, macA, a, web, sync } = script;
        const { parent, floss, evening } = await routine(script);
        await edit(web, parent.id, removeTime(evening));
        await edit(a, floss.id, follow(parent.id, [evening]));
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        expect(await startTimes(web, parent.id)).toEqual(choice === "local" ? ["07:00:00", "19:00:00"] : ["07:00:00"]);
        await settles(script);
      });
    }
  }, 120_000);

  // The archive and the new follower are reviewed together on the parent: keep the routine
  // with its new follower, or keep it archived without the follower.
  it("archiving a routine on the web while the Mac adds a follower to it is reviewed and either answer applies", async () => {
    for (const choice of ANSWERS) {
      await withScript(config!, `routine-archive-follow-${choice}`, "2026-12-01T15:00:00Z", async (script) => {
        const { world, macA, a, web, sync } = script;
        const { parent, floss, morning } = await routine(script);
        await web.setActive((await web.behaviors()).find((row) => row.id === parent.id)!, false);
        await edit(a, floss.id, follow(parent.id, [morning]));
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(macA.review!.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", parent.id]]);
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        const rows = await web.behaviors();
        expect(rows.find((row) => row.id === parent.id)!.active).toBe(choice === "local");
        expect(rows.find((row) => row.id === floss.id)!.parent_behavior_id).toBe(choice === "local" ? parent.id : null);
        await settles(script);
      });
    }
  }, 120_000);

  // Seed 3 of the chaos campaign. Fixed by Ticket 405 (B25, B28): the completed Occurrence
  // is kept without a review, its removed time cleared (as the account's foreign key does),
  // and no deleted follower time is carried back.
  it("a Mac Occurrence completed at a shared time the web removed is kept and every Mac syncs", async () => {
    await withScript(config!, "routine-carried-slot", "2026-12-01T15:00:00Z", async (script) => {
      const { macA, a, web, sync } = script;
      const { parent, stretch, evening } = await routine(script, "both");
      const evenings = (await a.occurrences("2026-12-01", "2026-12-01")).filter((row) => row.behavior_id === stretch.id && row.schedule_start_time?.startsWith("19:00"));
      await a.mark(evenings[0]!, "completed");
      await edit(web, parent.id, removeTime(evening));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const kept = (await web.occurrences("2026-12-01", "2026-12-01")).find((row) => row.id === evenings[0]!.id)!;
      expect(kept).toMatchObject({ status: "completed", behavior_schedule_slot_id: null });
      expect(await startTimes(web, stretch.id)).toEqual(["07:00:00"]);
      expect(await startTimes(web, parent.id)).toEqual(["07:00:00"]);
      await settles(script);
    });
  }, 60_000);

  // Seed 8 of the chaos campaign. Mac A makes Call follow the routine's Morning time; the
  // web groups Journal under Call. Fixed by Ticket 405 (B18, B27): the review on Call takes
  // the chosen side's whole group, so either answer applies and depth stays one.
  it("the Mac and web regrouping around a routine is reviewed and either answer applies", async () => {
    for (const choice of ANSWERS) {
      await withScript(config!, `routine-parent-slots-${choice}`, "2026-12-01T15:00:00Z", async (script) => {
        const { world, macA, macB, a, web, sync } = script;
        const { parent, morning } = await routine(script);
        const call = await a.createBehavior(dailyBehavior("Call", ["09:00", "18:00"]));
        const journal = await a.createBehavior(dailyBehavior("Journal", ["12:00"]));
        expect(await sync(macA)).toMatchObject({ state: "current" });
        expect(await sync(macB)).toMatchObject({ state: "current" });
        await edit(a, call.id, follow(parent.id, [morning]));
        await edit(web, journal.id, (values) => ({ ...values, parentBehaviorId: call.id, inheritParentSchedule: true }));
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(macA.review!.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", call.id]]);
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        const rows = await web.behaviors();
        expect(rows.find((row) => row.id === call.id)!.parent_behavior_id).toBe(choice === "local" ? parent.id : null);
        expect(rows.find((row) => row.id === journal.id)!.parent_behavior_id).toBe(choice === "local" ? null : call.id);
        await settles(script);
      });
    }
  }, 120_000);

  // Campaign seed 345. The web removes the routine's Evening time; the Mac adds a 21:30
  // time. Fixed by Ticket 405 (B27): the answer takes the chosen side's parent with its own
  // times, so the parent's named times always match its schedule.
  it("a routine parent edited on the Mac and the web is reviewed and either answer applies a consistent routine", async () => {
    for (const choice of ANSWERS) {
      await withScript(config!, `routine-parent-review-${choice}`, "2026-12-01T15:00:00Z", async (script) => {
        const { world, macA, a, web, sync } = script;
        const { parent, morning, evening } = await routine(script);
        await edit(web, parent.id, removeTime(evening));
        await edit(a, parent.id, (values) => {
          const times = values.schedules[0]!.timeEntries;
          times.push({ kind: "exact", preset: null, startTime: "21:30", endTime: null, sortOrder: times.length });
          return values;
        });
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(macA.review!.conflicts.map(({ kind, id }) => [kind, id])).toEqual([["behavior", parent.id]]);
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        expect(await startTimes(web, parent.id)).toEqual(choice === "local" ? ["07:00:00", "19:00:00", "21:30:00"] : ["07:00:00"]);
        const named = (web_: Awaited<ReturnType<Surface["behaviors"]>>) => (web_.find((row) => row.id === parent.id)!.routine_schedule as { times: { slotId: string }[] }).times.map((time) => time.slotId);
        expect(named(await web.behaviors())).toEqual(choice === "local" ? [morning, evening, expect.any(String)] : [morning]);
        await settles(script);
      });
    }
  }, 120_000);
});
