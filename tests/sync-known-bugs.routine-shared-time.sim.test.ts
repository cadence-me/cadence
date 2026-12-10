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
// `sync-known-bugs.routine-shared-time.test.ts`.

const failed = (message: string) => ({ state: "failed", message });
const FOLLOWERS_TOGETHER = "The shared time and its followers must be updated together.";
const NEEDS_SHARED_TIME = "A following sub-behavior needs a shared time on its parent schedule.";
const PROTECTED_OCCURRENCE = "An Occurrence with a Note, status history, tracked time, or resolved status cannot be deleted during synchronization.";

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

describe.skipIf(!config)("known sync bugs: routine shared times changed on two devices", () => {
  // Correct: the merge keeps the group consistent, for example by mirroring the new follower
  // from the merged parent (Floss at 08:00), or it opens a review. Today the plan has no
  // conflict and sends the Mac's retime to the account, whose deferred routine check raises
  // "The shared time and its followers must be updated together." with SQLSTATE 40001.
  // PostgREST retries a 40001 transaction, so the request never answers: the Mac's sync waits
  // for the gateway (locally Kong answers "The upstream server is timing out" after 60 s) and
  // the retry loop keeps a database connection busy. Every retry plans the same writes.
  it("known bug: retiming a shared time on the Mac while the web adds a follower to it makes every sync hang", async () => {
    await withScript(config!, "known-routine-retime-follow", "2026-12-01T15:00:00Z", async (script) => {
      const { world, macA, a, web, sync } = script;
      const { parent, floss, morning } = await routine(script);
      await edit(a, parent.id, retime(morning, "08:00"));
      await edit(web, floss.id, follow(parent.id, [morning]));
      const before = (await world.hostedEnvelope()).fingerprint;
      const pending = Symbol("pending");
      const outcome = await Promise.race([sync(macA), new Promise((resolve) => setTimeout(() => resolve(pending), 5_000))]);
      expect(outcome).toBe(pending);
      expect((await world.hostedEnvelope()).fingerprint).toBe(before);
      // The teardown deletes the account, which ends the server's retry loop (HostedAccount.destroy
      // retries a delete that deadlocks with that loop).
    });
  }, 60_000);

  // Correct: the follower the web added keeps a time that exists, or the person reviews the
  // removal against it. Today the plan has no conflict; the account refuses the Mac's removal
  // on every sync. Mac B and the web are unaffected.
  it("known bug: removing a shared time on the Mac while the web adds a follower to it fails every sync", async () => {
    await withScript(config!, "known-routine-remove-follow", "2026-12-01T15:00:00Z", async (script) => {
      const { world, macA, macB, a, web, sync } = script;
      const { parent, floss, evening } = await routine(script);
      await edit(a, parent.id, removeTime(evening));
      await edit(web, floss.id, follow(parent.id, [evening]));
      const before = (await world.hostedEnvelope()).fingerprint;
      expect(await sync(macA)).toEqual(failed("Preserve each child schedule before removing its shared time."));
      expect(await sync(macA)).toEqual(failed("Preserve each child schedule before removing its shared time."));
      expect((await world.hostedEnvelope()).fingerprint).toBe(before);
      expect(await sync(macB)).toMatchObject({ state: "current" });
    });
  }, 60_000);

  // The same route the other way round: the web removes the time, the Mac adds a follower.
  it("known bug: removing a shared time on the web while the Mac adds a follower to it fails every sync", async () => {
    await withScript(config!, "known-routine-follow-remove", "2026-12-01T15:00:00Z", async (script) => {
      const { macA, a, web, sync } = script;
      const { parent, floss, evening } = await routine(script);
      await edit(web, parent.id, removeTime(evening));
      await edit(a, floss.id, follow(parent.id, [evening]));
      expect(await sync(macA)).toEqual(failed("Choose a shared time that belongs to this parent."));
      expect(await sync(macA)).toEqual(failed("Choose a shared time that belongs to this parent."));
    });
  }, 60_000);

  // Correct: the archive and the new follower are reviewed together (archive the follower
  // too, or keep the routine). Today the plan has no conflict and the account refuses the
  // new link on every sync.
  it("known bug: archiving a routine on the web while the Mac adds a follower to it fails every sync", async () => {
    await withScript(config!, "known-routine-archive-follow", "2026-12-01T15:00:00Z", async (script) => {
      const { macA, a, web, sync } = script;
      const { parent, floss, morning } = await routine(script);
      await web.setActive((await web.behaviors()).find((row) => row.id === parent.id)!, false);
      await edit(a, floss.id, follow(parent.id, [morning]));
      expect(await sync(macA)).toEqual(failed("An archived Behavior can't take sub-behaviors."));
      expect(await sync(macA)).toEqual(failed("An archived Behavior can't take sub-behaviors."));
    });
  }, 60_000);

  // Seed 3 of the chaos campaign. Correct: keeping the Mac's completed Occurrence keeps it
  // without the removed time (its slot reference cleared, as the account's foreign key does),
  // or reviews the removal. Today "Use account version" is refused (the Occurrence has a
  // status), and "Use this Mac version" carries the follower's deleted 19:00 slot back to the
  // account (`carryParents`) while the parent's Evening time and Stretch's selection stay
  // removed. The account accepts it, because its routine check is a trigger on Behavior rows
  // and only slot and Occurrence rows were written; the Mac's own apply then refuses it, so
  // the review fails after the account changed, and Mac B can no longer sync. A web save of
  // the parent mirrors Stretch again and frees Mac B; Mac A reopens the same review.
  it("known bug: keeping the Mac's Occurrence after the web removed its shared time stops every Mac", async () => {
    await withScript(config!, "known-routine-carried-slot", "2026-12-01T15:00:00Z", async (script) => {
      const { world, macA, macB, a, web, sync } = script;
      const { parent, stretch, evening } = await routine(script, "both");
      // 10:00 in New York: Stretch's 19:00 Occurrence is later today; the person marks it done early.
      const evenings = (await a.occurrences("2026-12-01", "2026-12-01")).filter((row) => row.behavior_id === stretch.id && row.schedule_start_time?.startsWith("19:00"));
      await a.mark(evenings[0]!, "completed");
      await edit(web, parent.id, removeTime(evening));
      expect(await startTimes(web, stretch.id)).toEqual(["07:00:00"]);
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(macA.review!.conflicts.map(({ kind, id, reason }) => [kind, id, reason])).toEqual([["occurrence", evenings[0]!.id, "delete_vs_update"]]);
      expect(await world.resolveReview(macA, world.rng, "hosted")).toEqual(failed(PROTECTED_OCCURRENCE));
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed(FOLLOWERS_TOGETHER));
      const onWeb = (await web.behaviors()).find((row) => row.id === stretch.id)!;
      expect(onWeb.routine_schedule).toEqual({ kind: "follow", slotIds: [expect.any(String)] });
      expect(await startTimes(web, stretch.id)).toEqual(["07:00:00", "19:00:00"]);
      expect(await startTimes(web, parent.id)).toEqual(["07:00:00"]);
      expect(await sync(macB)).toEqual(failed(FOLLOWERS_TOGETHER));
      expect(await sync(macB)).toEqual(failed(FOLLOWERS_TOGETHER));
    });
  }, 60_000);

  // Seed 8 of the chaos campaign. Mac A makes Call follow the routine's Morning time (Call's
  // own slot IDs are reused for the mirror: 09:00 becomes 07:00, 18:00 is deleted); the web
  // groups Journal under Call, so Call becomes a parent with times named after its own slots.
  // Correct: one review answer applies and leaves a consistent group. Today "Use this Mac
  // version" throws the depth error (no write), and "Use account version" keeps the web's
  // Call row but the Mac's slot rows: the account accepts a parent whose 18:00 time names a
  // deleted slot (no Behavior row was written, so its trigger never ran), the Mac's apply
  // refuses it, and Mac B can no longer sync.
  it("known bug: Use account version after the Mac and web regroup around a routine stops every Mac", async () => {
    await withScript(config!, "known-routine-parent-slots", "2026-12-01T15:00:00Z", async (script) => {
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
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed(
        `The account behavior ${journal.id} nests sub-behaviors more than one level deep; review the Behavior groups before synchronizing.`));
      expect(await world.resolveReview(macA, world.rng, "hosted")).toEqual(failed(NEEDS_SHARED_TIME));
      const onWeb = (await web.behaviors()).find((row) => row.id === call.id)!;
      expect(onWeb.routine_schedule).toMatchObject({ kind: "parent", times: [{ name: "09:00" }, { name: "18:00" }] });
      expect(await startTimes(web, call.id)).toEqual(["07:00:00"]);
      expect(await sync(macB)).toEqual(failed(NEEDS_SHARED_TIME));
      expect(await sync(macB)).toEqual(failed(NEEDS_SHARED_TIME));
    });
  }, 60_000);

  // Campaign seed 345. The web removes the routine's Evening time; the Mac, not yet synced,
  // adds a 21:30 time to the same routine. Both edits rewrite the parent's named times, so the
  // review asks about the parent row. Correct: either answer applies a consistent routine.
  // Today "Use this Mac version" sends the Mac's parent row, which still names Evening, while
  // the slot deletion merges from the web without a conflict; the account's routine check
  // refuses it, so keeping the Mac's new time is impossible. "Use account version" applies but
  // leaves the parent with a 21:30 time that is not a named shared time.
  it("known bug: Use this Mac version on a routine parent whose shared time the web removed is refused", async () => {
    await withScript(config!, "known-routine-parent-review", "2026-12-01T15:00:00Z", async (script) => {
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
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed("A shared time must belong to the parent schedule."));
      expect(await world.resolveReview(macA, world.rng, "hosted")).toMatchObject({ state: "current" });
      // The account answer keeps the Mac's 21:30 slot (it merged one-sided) but the web's names,
      // so the parent holds a time that is not one of its shared times; nothing refuses it.
      expect(await startTimes(web, parent.id)).toEqual(["07:00:00", "21:30:00"]);
      expect((await web.behaviors()).find((row) => row.id === parent.id)!.routine_schedule).toEqual({ kind: "parent", times: [{ slotId: morning, name: "Morning" }] });
      expect(await sync(script.macB)).toMatchObject({ state: "current" });
    });
  }, 60_000);
});
