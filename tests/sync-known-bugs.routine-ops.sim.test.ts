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
const MAC_COVERAGE = "The sync plan has a different creation instant or profile timezone.";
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

  // Seed 383. A routine step keeps its parent link when archived, and a timezone change moves
  // only active Behaviors (docs/DATA_MODEL.md: "Archived behavior rows ... remain historical
  // records"), so the archived step keeps New York while its parent moves to Madrid. Correct:
  // the routine checks ignore an archived step's timezone (or the change moves the step with
  // its routine), and both Macs take the new timezone. Today the web save succeeds (the
  // account's routine trigger does not watch `timezone`), but each Mac's sync apply runs
  // `validate_routine_members` over the whole profile and refuses every sync. Mac B, which did
  // nothing, is stopped too. A later web save of the routine parent mirrors the archived step
  // and clears it; restoring the step on the web instead hangs on the account's 40001 refusal.
  it("known bug: changing the timezone on the web with an archived routine step stops every Mac's sync", async () => {
    await withScript(config!, "known-routine-ops-archived-step-web-zone", "2026-12-01T15:00:00Z", async (script) => {
      const { macA, macB, web, sync } = script;
      await routine(script);
      await web.setActive((await web.behaviors()).find((row) => row.title === "Stretch")!, false);
      await web.setTimezone("Europe/Madrid");
      expect(await zones(web)).toEqual([
        ["Floss", true, "Europe/Madrid"], ["Morning routine", true, "Europe/Madrid"], ["Read", true, "Europe/Madrid"], ["Stretch", false, "America/New_York"],
      ]);
      for (const mac of [macA, macB]) {
        expect(await sync(mac)).toEqual(failed(FOLLOWERS_TOGETHER));
        expect(await sync(mac)).toEqual(failed(FOLLOWERS_TOGETHER));
      }
    });
  }, 120_000);

  // The same rule on the Mac, as in seed 383 (End now, Pause or Resume on Read). Correct: the
  // archived step keeps New York and Read's actions work. Today the timezone save commits
  // (its screen load then fails with B1), and every later Behavior save on that Mac, of any
  // Behavior, is refused, because `validate_routine_members` (apps/desktop/src-tauri/src/
  // local_store/behavior.rs) compares the archived step's zone with its parent's.
  it("known bug: changing the timezone on the Mac with an archived routine step refuses every Behavior save on that Mac", async () => {
    await withScript(config!, "known-routine-ops-archived-step-mac-zone", "2026-12-01T15:00:00Z", async (script) => {
      const { a } = script;
      const { read } = await routine(script);
      await a.setActive((await a.behaviors()).find((row) => row.title === "Stretch")!, false);
      expect(await outcome(() => a.setTimezone("Europe/Madrid"))).toBe(MAC_COVERAGE);
      expect(await zones(a)).toEqual([
        ["Floss", true, "Europe/Madrid"], ["Morning routine", true, "Europe/Madrid"], ["Read", true, "Europe/Madrid"], ["Stretch", false, "America/New_York"],
      ]);
      expect(await outcome(async () => a.runAction((await a.behaviors()).find((row) => row.id === read.id)!, { kind: "end_now" }))).toBe(FOLLOWERS_TOGETHER);
      expect(await outcome(() => edit(a, read.id, (values) => ({ ...values, description: "Before bed" })))).toBe(FOLLOWERS_TOGETHER);
    });
  }, 120_000);
});
