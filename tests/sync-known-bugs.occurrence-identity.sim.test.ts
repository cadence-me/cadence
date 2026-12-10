import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

const IDENTITY_KEY = 'duplicate key value violates unique constraint "occurrences_schedule_identity_key"';
const DUPLICATE = "Duplicate scheduled Occurrences contain existing data; review is required before synchronization.";
const PROTECTED = "An Occurrence with a Note, status history, tracked time, or resolved status cannot be deleted during synchronization.";

describe.skipIf(!config)("known sync bugs: occurrence identity", () => {
  // "End now" then "Start again" (or "Pause" then "Cancel pause", or Archive then Restore)
  // on the Mac before its next sync deletes every future Unresolved Occurrence and makes
  // a new one with a new id for the same slot. The plan correctly deletes the old rows and
  // inserts the new ones, but the hosted writer (cadence_private.apply_account_sync_plan)
  // runs every upsert before any delete, and occurrences_schedule_identity_key is a plain
  // partial unique index, so the insert collides with the row it replaces.
  // Correct: the hosted apply removes the replaced Occurrences first (as the SQLite apply
  // does), sync finishes and Postgres holds the Mac's new rows.
  it("known bug: ending and starting a Behavior again on the Mac before sync fails every hosted apply on the schedule identity index", async () => {
    await withScript(config!, "occid-end-start-mac", "2026-12-01T12:00:00Z", async ({ macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("water", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const [hostedBefore] = await web.occurrences("2026-12-02", "2026-12-02");
      wait({ minutes: 5 });
      let [behavior] = await a.behaviors();
      await a.runAction(behavior!, { kind: "end_now" });
      wait({ minutes: 2 });
      [behavior] = await a.behaviors();
      await a.runAction(behavior!, { kind: "start_again" });
      const [mine] = await a.occurrences("2026-12-02", "2026-12-02");
      expect(mine!.id).not.toBe(hostedBefore!.id);
      expect(mine!.schedule_start_time).toBe(hostedBefore!.schedule_start_time);
      wait({ minutes: 5 });
      expect(await sync(macA)).toEqual({ state: "failed", message: IDENTITY_KEY });
      wait({ minutes: 5 });
      // Permanent: every later attempt builds the same plan.
      expect(await sync(macA)).toEqual({ state: "failed", message: IDENTITY_KEY });
      expect((await web.occurrences("2026-12-02", "2026-12-02")).map((row) => row.id)).toEqual([hostedBefore!.id]);
    });
  }, 120_000);

  // The web ends and starts the Behavior again, so hosted generation replaces today's
  // 09:00 Occurrence with a new id. The Mac, not yet synced, marks its copy done at 07:00.
  // The review shows one "occurrence · delete vs update" row: "Use this Mac version" is
  // refused as a duplicate, "Use account version" is refused as a protected delete, and
  // reopening the app plans the same review. Un-marking does not help (the status history
  // stays); only a Note-only change can be escaped, by deleting the Note.
  // Correct: one answer (or the merge on its own) keeps the marked row and drops the clean
  // hosted twin, and sync finishes with the mark kept.
  it("known bug: a Mac mark on a slot the web regenerated leaves a review that rejects both answers", async () => {
    await withScript(config!, "occid-web-regen-mac-mark", "2026-12-01T12:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("water", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      let [behavior] = await web.behaviors();
      await web.runAction(behavior!, { kind: "end_now" });
      wait({ minutes: 2 });
      [behavior] = await web.behaviors();
      await web.runAction(behavior!, { kind: "start_again" });
      const [mine] = await a.occurrences("2026-12-01", "2026-12-01");
      const [theirs] = await web.occurrences("2026-12-01", "2026-12-01");
      expect(theirs!.id).not.toBe(mine!.id);
      await a.mark(mine!, "completed");
      wait({ minutes: 5 });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(macA.review!.conflicts.map(({ kind, id, reason, local, hosted }) => [kind, id, reason, local === null, hosted === null]))
        .toEqual([["occurrence", mine!.id, "delete_vs_update", false, true]]);
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual({ state: "failed", message: DUPLICATE });
      expect(await world.resolveReview(macA, world.rng, "hosted")).toEqual({ state: "failed", message: PROTECTED });
      await world.restart(macA);
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
    });
  }, 120_000);

  // A Mac that stays offline past the 30-day generation horizon generates its own row for
  // each new day; the web's daily reminder job generates the same days on the account. The
  // person marks today's Occurrence on the Mac. Sync fails with a message that asks for a
  // review, but no review opens (the resolver throws), and every retry fails the same way.
  // Correct (docs/DESKTOP_DATA_MODEL.md, Ticket 130: "Any duplicate with existing data
  // stops synchronization for review"): a review opens, or the marked row replaces the
  // clean hosted twin.
  it("known bug: after 35 offline days a Mac mark on its own copy of a hosted-generated day fails sync with no review", async () => {
    await withScript(config!, "occid-offline-horizon", "2026-11-02T12:00:00Z", async ({ macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("water", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      for (let day = 0; day < 35; day += 1) {
        wait({ hours: 24 });
        await web.planReminders();
        await a.open();
      }
      const [mine] = await a.occurrences("2026-12-07", "2026-12-07");
      const [theirs] = await web.occurrences("2026-12-07", "2026-12-07");
      expect(theirs!.id).not.toBe(mine!.id);
      await a.mark(mine!, "completed");
      wait({ minutes: 5 });
      expect(await sync(macA)).toEqual({ state: "failed", message: DUPLICATE });
      expect(macA.review).toBeNull();
      wait({ minutes: 5 });
      expect(await sync(macA)).toEqual({ state: "failed", message: DUPLICATE });
    });
  }, 120_000);

  // Not a bug: the resolver refuses to delete a protected Occurrence by design
  // (docs/DESKTOP_DATA_MODEL.md, Ticket 130), and the other answer works. Pinned because the
  // chaos quiet period, which answers every row with one side, reports this refusal as a
  // deadlock. The review still offers the always-refused "Deleted" side.
  it("by design: a retime on the Mac against a web Note refuses the Mac's delete and accepts the account copy", async () => {
    await withScript(config!, "occid-retime-vs-note", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("water", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      const [behavior] = await a.behaviors();
      const values = valuesFromGraph(behavior!);
      values.schedules[0]!.timeEntries[0]!.startTime = "10:00";
      await a.updateBehavior(behavior!, values);
      const [old] = await web.occurrences("2026-12-02", "2026-12-02");
      wait({ minutes: 5 });
      await web.note(old!, "from web");
      wait({ minutes: 5 });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual({ state: "failed", message: PROTECTED });
      expect(await world.resolveReview(macA, world.rng, "hosted")).toMatchObject({ state: "current" });
      expect((await a.occurrences("2026-12-02", "2026-12-02")).map((row) => [row.schedule_start_time, row.note]).sort())
        .toEqual([["09:00:00", "from web"], ["10:00:00", null]]);
    });
  }, 120_000);
});
