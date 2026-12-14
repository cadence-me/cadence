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


describe.skipIf(!config)("sync bugs: occurrence identity", () => {
  // "End now" then "Start again" (or "Pause" then "Cancel pause", or Archive then Restore)
  // on the Mac before its next sync deletes every future Unresolved Occurrence and makes
  // a new one with a new id for the same slot. The plan correctly deletes the old rows and
  // inserts the new ones, but the hosted writer (cadence_private.apply_account_sync_plan)
  // ran every upsert before any delete, and occurrences_schedule_identity_key is a plain
  // partial unique index, so the insert collided with the row it replaces.
  // Fixed by Ticket 402 (B4): the hosted apply removes the replaced Occurrences first (as the
  // SQLite apply does), sync finishes and Postgres holds the Mac's new rows.
  it("ending and starting a Behavior again on the Mac before sync reaches the account", async () => {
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
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect((await web.occurrences("2026-12-02", "2026-12-02")).map((row) => row.id)).toEqual([mine!.id]);
    });
  }, 120_000);

  // The web ends and starts the Behavior again, so hosted generation replaces today's
  // 09:00 Occurrence with a new id. The Mac, not yet synced, marks its copy done at 07:00.
  // Fixed by Ticket 405 (B8): the merge keeps the marked row and drops the clean hosted
  // twin, with no review, and sync finishes with the mark kept.
  it("a Mac mark on a slot the web regenerated is kept and the clean hosted twin leaves", async () => {
    await withScript(config!, "occid-web-regen-mac-mark", "2026-12-01T12:00:00Z", async ({ macA, a, web, wait, sync }) => {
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
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect((await web.occurrences("2026-12-01", "2026-12-01")).map((row) => [row.id, row.status])).toEqual([[mine!.id, "completed"]]);
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect((await a.occurrences("2026-12-01", "2026-12-01")).map((row) => [row.id, row.status])).toEqual([[mine!.id, "completed"]]);
    });
  }, 120_000);

  // Fixed by Ticket 412 (B8): the web regenerated the day and marked its own copy too, so
  // both copies hold data. The account's copy stays; the Mac's twin leaves and its mark
  // moves onto it. Equal marks need no review; different marks are the B10 review, and
  // either answer applies on both stores.
  for (const [label, webStatus] of [["equal marks merge with no review", "completed"], ["different marks are reviewed and either answer applies", "not_completed"]] as const) {
    it(`two marked copies of one regenerated day: ${label}`, async () => {
      for (const choice of webStatus === "completed" ? [null] : ["local", "hosted"] as const) {
        await withScript(config!, `occid-both-marked-${webStatus}-${choice ?? "silent"}`, "2026-12-01T12:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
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
          wait({ minutes: 1 });
          await web.mark(theirs!, webStatus);
          wait({ minutes: 5 });
          if (choice === null) {
            expect(await sync(macA)).toMatchObject({ state: "current" });
            expect(macA.review).toBeNull();
          } else {
            expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
            expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
          }
          const status = choice === "hosted" ? "not_completed" : "completed";
          expect((await web.occurrences("2026-12-01", "2026-12-01")).map((row) => [row.id, row.status])).toEqual([[theirs!.id, status]]);
          wait({ minutes: 5 });
          expect(await sync(macA)).toMatchObject({ state: "current" });
          expect((await a.occurrences("2026-12-01", "2026-12-01")).map((row) => [row.id, row.status])).toEqual([[theirs!.id, status]]);
        });
      }
    }, 240_000);
  }

  // A Mac that stays offline past the 30-day generation horizon generates its own row for
  // each new day; the web's daily reminder job generates the same days on the account. The
  // person marks today's Occurrence on the Mac. Fixed by Ticket 405 (B8): the marked row
  // replaces the clean hosted twin, and sync finishes.
  it("after 35 offline days a Mac mark on its own copy of a hosted-generated day replaces the clean hosted twin", async () => {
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
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(macA.review).toBeNull();
      expect((await web.occurrences("2026-12-07", "2026-12-07")).map((row) => [row.id, row.status])).toEqual([[mine!.id, "completed"]]);
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  // The Mac retimes the Behavior (its 09:00 row leaves) while the web writes a Note on that
  // row. Ticket 405 (B25): neither store deletes an Occurrence with a Note, so the merge
  // keeps it with no review (it used to offer the always-refused "Deleted" side).
  it("a retime on the Mac against a web Note keeps the noted Occurrence with no review", async () => {
    await withScript(config!, "occid-retime-vs-note", "2026-12-01T15:00:00Z", async ({ macA, a, web, wait, sync }) => {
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
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(macA.review).toBeNull();
      expect((await a.occurrences("2026-12-02", "2026-12-02")).map((row) => [row.schedule_start_time, row.note]).sort())
        .toEqual([["09:00:00", "from web"], ["10:00:00", null]]);
    });
  }, 120_000);
});
