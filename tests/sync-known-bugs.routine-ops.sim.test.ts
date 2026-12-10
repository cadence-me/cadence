import { describe, expect, it, vi } from "vitest";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript, type Script } from "./helpers/sync-chaos/script";
import type { Surface } from "./helpers/sync-chaos/surfaces";
import { errorMessage } from "./helpers/sync-chaos/world";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

// Routine operation errors from the chaos campaign (seeds 44 and 383). The pure halves are
// in `sync-known-bugs.routine-ops.test.ts`.

const SORT_ORDERS = "Time entry sort orders must be unique non-negative integers.";
const FOLLOWERS_TOGETHER = "The shared time and its followers must be updated together.";
const failed = (message: string) => ({ state: "failed", message });
/** The message a person sees when an action fails, or "ok". */
const outcome = async (run: () => Promise<unknown>) => { try { await run(); return "ok"; } catch (error) { return errorMessage(error); } };

/** The Behavior editor on one device: open the stored Behavior, change the form, save. */
async function edit(surface: Surface, id: string, change: (values: BehaviorInput) => BehaviorInput) {
  const stored = (await surface.behaviors()).find((row) => row.id === id)!;
  await surface.updateBehavior(stored, change(valuesFromGraph(stored)));
}
const addTime = (startTime: string) => (values: BehaviorInput) => {
  const entries = values.schedules[0]!.timeEntries;
  entries.push({ kind: "exact", preset: null, startTime, endTime: null, sortOrder: entries.length });
  return values;
};
const storedTimes = async (surface: Surface, id: string) => (await surface.behaviors()).find((row) => row.id === id)!
  .schedules!.flatMap((schedule) => schedule.schedule_slots.map((slot) => `${slot.start_time.slice(0, 5)}#${slot.sort_order}`)).sort();
const zones = async (surface: Surface) => (await surface.behaviors()).map((row) => [row.title, row.active, row.timezone]).sort();

/**
 * Mac A creates "Morning routine" with named times Morning (07:00) and Evening (19:00), the
 * steps "Stretch" (Morning) and "Floss" (Evening), and the standalone "Read"; both Macs sync.
 */
async function routine({ a, macA, macB, sync }: Script) {
  const morning = crypto.randomUUID(), evening = crypto.randomUUID();
  const base = dailyBehavior("Morning routine", ["07:00", "19:00"]);
  const parent: BehaviorInput = {
    ...base, schedules: [{ ...base.schedules[0]!, timeEntries: base.schedules[0]!.timeEntries.map((entry, index) => ({ ...entry, id: index ? evening : morning })) }],
    routineSchedule: { kind: "parent", times: [{ slotId: morning, name: "Morning" }, { slotId: evening, name: "Evening" }] },
  };
  await a.createGroup(parent, [
    { ...dailyBehavior("Stretch", ["07:00"]), inheritParentSchedule: true, routineSchedule: { kind: "follow", slotIds: [morning] } },
    { ...dailyBehavior("Floss", ["19:00"]), inheritParentSchedule: true, routineSchedule: { kind: "follow", slotIds: [evening] } },
  ]);
  const read = await a.createBehavior(dailyBehavior("Read", ["21:00"]));
  expect(await sync(macA)).toMatchObject({ state: "current" });
  expect(await sync(macB)).toMatchObject({ state: "current" });
  return { read };
}

describe.skipIf(!config)("known sync bugs: routine operations", () => {
  // Seed 44. Correct: after the review, Walk's four times are numbered 0 to 3, and "Follow
  // parent schedule" works. Today both new times keep position 2 on the account and on the
  // Mac (the merge keeps each slot row as written, and no store requires unique positions),
  // and the web's attach then copies them into Read's graph, which
  // `validate_behavior_schedule_graph` refuses. The Mac's own attach is accepted, because the
  // SQLite store does not check positions. Saving Walk once in the editor renumbers its times
  // and clears it.
  it("known bug: after a time is added to one Behavior on the Mac and another on the web, following it from the web fails", async () => {
    await withScript(config!, "known-routine-ops-sort-order", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync }) => {
      const walk = await a.createBehavior(dailyBehavior("Walk", ["09:00", "15:00"]));
      const read = await a.createBehavior(dailyBehavior("Read", ["21:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await edit(a, walk.id, addTime("19:00"));
      await edit(web, walk.id, addTime("12:00"));
      expect(await sync(macA)).toMatchObject({ state: "conflict" });
      expect(macA.review!.conflicts.filter(({ kind }) => kind === "behavior").map(({ id }) => id)).toEqual([walk.id]);
      expect(await world.resolveReview(macA, world.rng, "hosted")).toMatchObject({ state: "current" });
      expect(await storedTimes(web, walk.id)).toEqual(["09:00#0", "12:00#2", "15:00#1", "19:00#2"]);
      expect(await storedTimes(a, walk.id)).toEqual(["09:00#0", "12:00#2", "15:00#1", "19:00#2"]);
      // Behaviors, Walk, Add existing: Read with Follow parent schedule (Walk has no named times).
      expect(await outcome(() => edit(web, read.id, (values) => ({ ...values, parentBehaviorId: walk.id, inheritParentSchedule: true }))))
        .toBe(`${SORT_ORDERS} [22023]`);
    });
  }, 120_000);

  // Seed 383, B37, fixed on the Mac by Ticket 403. A routine step keeps its parent link when
  // archived, and a timezone change moves only active Behaviors (docs/DATA_MODEL.md: "Archived
  // behavior rows ... remain historical records"), so the archived step keeps New York while its
  // parent moves to Madrid. `validate_routine_members` (apps/desktop/src-tauri/src/local_store/
  // behavior.rs) now skips archived steps, so both Macs take the new timezone. (The account's
  // own check, `cadence_private.selected_schedule_matches`, is the hosted half.)
  it("changing the timezone on the web with an archived routine step syncs to every Mac", async () => {
    await withScript(config!, "known-routine-ops-archived-step-web-zone", "2026-12-01T15:00:00Z", async (script) => {
      const { macA, macB, a, b, web, sync } = script;
      await routine(script);
      await web.setActive((await web.behaviors()).find((row) => row.title === "Stretch")!, false);
      await web.setTimezone("Europe/Madrid");
      const moved = [
        ["Floss", true, "Europe/Madrid"], ["Morning routine", true, "Europe/Madrid"], ["Read", true, "Europe/Madrid"], ["Stretch", false, "America/New_York"],
      ];
      expect(await zones(web)).toEqual(moved);
      for (const mac of [macA, macB]) {
        expect(await sync(mac)).toMatchObject({ state: "current" });
        expect(await sync(mac)).toMatchObject({ state: "current" });
      }
      expect(await zones(a)).toEqual(moved);
      expect(await zones(b)).toEqual(moved);
    });
  }, 120_000);

  // The same rule on the Mac, as in seed 383 (End now, Pause or Resume on Read): the archived
  // step keeps New York, the timezone saves (B1 is fixed too) and Read's actions work.
  it("changing the timezone on the Mac with an archived routine step keeps every Behavior save working", async () => {
    await withScript(config!, "known-routine-ops-archived-step-mac-zone", "2026-12-01T15:00:00Z", async (script) => {
      const { a } = script;
      const { read } = await routine(script);
      await a.setActive((await a.behaviors()).find((row) => row.title === "Stretch")!, false);
      expect(await outcome(() => a.setTimezone("Europe/Madrid"))).toBe("ok");
      expect(await zones(a)).toEqual([
        ["Floss", true, "Europe/Madrid"], ["Morning routine", true, "Europe/Madrid"], ["Read", true, "Europe/Madrid"], ["Stretch", false, "America/New_York"],
      ]);
      expect(await outcome(() => edit(a, read.id, (values) => ({ ...values, description: "Before bed" })))).toBe("ok");
      expect(await outcome(async () => a.runAction((await a.behaviors()).find((row) => row.id === read.id)!, { kind: "end_now" }))).toBe("ok");
    });
  }, 120_000);
});
