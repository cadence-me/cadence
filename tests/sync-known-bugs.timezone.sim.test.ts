import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";
import { WebSurface } from "./helpers/sync-chaos/surfaces";
import { errorMessage, World } from "./helpers/sync-chaos/world";
import { loadLocalTimeline } from "../apps/desktop/src/local-timeline.service";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

/** The message a person sees when an action fails, or "ok". */
const outcome = async (run: () => Promise<unknown>) => { try { await run(); return "ok"; } catch (error) { return errorMessage(error); } };
const MAC_COVERAGE = "The sync plan has a different creation instant or profile timezone.";
const zones = (rows: { title: string; active: boolean; timezone: string }[]) => rows.map((row) => [row.title, row.active, row.timezone]).sort();

describe.skipIf(!config)("known sync bugs: timezone", () => {
  it("known bug: changing the Mac timezone with an archived Behavior makes every Mac screen load fail", async () => {
    await withScript(config!, "tz-known-archived-local", "2026-12-01T15:00:00Z", async ({ world, macA, a }) => {
      await a.createBehavior(dailyBehavior("Read", ["09:00"]));
      const walk = await a.createBehavior(dailyBehavior("Walk", ["18:00"]));
      await a.setActive(walk, false);
      // Correct: the timezone saves, Read moves to Madrid, archived Walk keeps New York
      // (docs/DESKTOP_DATA_MODEL.md), and the Timeline loads. Today the save commits but
      // reports the coverage error, and every later Timeline load fails with it, also after
      // a restart (when the app has no screen to fall back on).
      expect(await outcome(() => a.setTimezone("Europe/Madrid"))).toBe(MAC_COVERAGE);
      expect((await a.profile()).timezone).toBe("Europe/Madrid");
      expect(zones(await a.behaviors())).toEqual([["Read", true, "Europe/Madrid"], ["Walk", false, "America/New_York"]]);
      await world.restart(macA);
      world.use(macA);
      expect(await outcome(() => loadLocalTimeline(7, world.now))).toBe(MAC_COVERAGE);
    });
  }, 60_000);

  it("known bug: a web timezone change on an account with an archived Behavior breaks the Timeline on every Mac that syncs", async () => {
    await withScript(config!, "tz-known-archived-web", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Read", ["09:00"]));
      await a.createBehavior(dailyBehavior("Walk", ["18:00"]));
      expect((await sync(macA)).state).toBe("current");
      wait({ minutes: 5 });
      await web.setActive((await web.behaviors()).find((row) => row.title === "Walk")!, false);
      await web.setTimezone("Europe/Madrid");
      // The web itself is fine: it computes coverage from active Behaviors only.
      expect(await outcome(() => web.open())).toBe("ok");
      wait({ minutes: 5 });
      // Correct: both Macs take the new timezone and load their Timeline. Today the sync is
      // "current" but each Mac's Timeline then fails for good.
      for (const mac of [macA, macB]) {
        expect((await sync(mac)).state).toBe("current");
        world.use(mac);
        expect(await outcome(() => loadLocalTimeline(7, world.now))).toBe(MAC_COVERAGE);
      }
    });
  }, 60_000);

  it("known bug: signing in on a new Mac to a web account that changed timezone with an archived Behavior leaves the Mac unable to load", async () => {
    const world = await World.create(config!, "tz-known-archived-link", Temporal.Instant.from("2026-12-01T15:00:00Z"));
    try {
      const web = new WebSurface(world);
      await web.createBehavior(dailyBehavior("Read", ["09:00"]));
      await web.createBehavior(dailyBehavior("Walk", ["18:00"]));
      await web.setActive((await web.behaviors()).find((row) => row.title === "Walk")!, false);
      await web.setTimezone("Europe/Madrid");
      expect(zones(await web.behaviors())).toEqual([["Read", true, "Europe/Madrid"], ["Walk", false, "America/New_York"]]);
      world.advance({ minutes: 5 });
      const mac = world.macs[0]!;
      // Correct: the first link hydrates the account and the Timeline loads. Today the link
      // completes and its first screen load, and every one after, fails.
      await world.link(mac);
      expect(mac.linked).toBe(true);
      expect(world.trace.filter((entry) => entry.op === "refresh-after-link").map((entry) => entry.detail)).toEqual([MAC_COVERAGE]);
      world.use(mac);
      expect(await outcome(() => loadLocalTimeline(7, world.now))).toBe(MAC_COVERAGE);
    } finally {
      await world.destroy();
    }
  }, 60_000);

  it("known bug: a Mac timezone change saved before a Behavior added on the web reaches it fails every sync with the server timezone rule", async () => {
    await withScript(config!, "tz-known-rule", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.setTimezone("Europe/Madrid");
      await web.createBehavior(dailyBehavior("Walk", ["18:00"]));
      wait({ minutes: 5 });
      // Correct: the merge moves the new Walk to Madrid (or asks) and the sync completes.
      // Today every attempt, a restart, and saving the timezone again all fail the same way;
      // only saving the same timezone on the web clears it.
      const rule = { state: "failed", message: "A profile timezone change requires a timezone write for every active Behavior." };
      expect(await sync(macA)).toEqual(rule);
      await world.restart(macA);
      wait({ hours: 24 });
      expect(await sync(macA)).toEqual(rule);
      await a.setTimezone("Europe/Madrid");
      expect(await sync(macA)).toEqual(rule);
      expect((await web.profile()).timezone).toBe("America/New_York");
    });
  }, 60_000);

  it("known bug: a Behavior created on a Mac in the old timezone merges after a timezone change and that Mac's Timeline fails", async () => {
    await withScript(config!, "tz-known-old-zone-create", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, b, web, wait, sync }) => {
      await a.setTimezone("Europe/Madrid");
      expect((await sync(macA)).state).toBe("current");
      wait({ minutes: 5 });
      // Mac B has not synced since, so it still holds New York.
      await b.createBehavior(dailyBehavior("Walk", ["18:00"]));
      expect((await sync(macB)).state).toBe("current");
      // Correct: the merged Walk is in Madrid. Today it stays in New York everywhere while the
      // profile is Madrid, and Mac B's Timeline fails until someone saves a timezone again.
      expect((await web.profile()).timezone).toBe("Europe/Madrid");
      expect(zones(await web.behaviors())).toEqual([["Walk", true, "America/New_York"]]);
      world.use(macB);
      expect(await outcome(() => loadLocalTimeline(7, world.now))).toBe(MAC_COVERAGE);
    });
  }, 60_000);

  it("known bug: a Mac timezone change never syncs once the account holds its future Occurrences", async () => {
    await withScript(config!, "tz-known-lineage", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Read", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      wait({ minutes: 5 });
      await a.setTimezone("Europe/Madrid");
      wait({ minutes: 5 });
      // The Mac re-times its future Unresolved Occurrences and stamps them with the new
      // configuration event. apply_account_sync_plan updates scheduled_for and the lineage
      // in one UPDATE, the clear_occurrence_configuration_lineage trigger nulls the lineage,
      // and the result fingerprint no longer matches the merge. Correct: the sync completes
      // and the web shows Madrid. Today it fails on every attempt and after a restart.
      const stuck = { state: "failed", message: "The hosted synchronization result differs from the accepted merge." };
      expect(await sync(macA)).toEqual(stuck);
      await world.restart(macA);
      wait({ hours: 1 });
      expect(await sync(macA)).toEqual(stuck);
      expect((await web.profile()).timezone).toBe("America/New_York");
    });
  }, 60_000);

  // Ticket 399 (B12): after a westward change today's old-zone row is scheduled before the new
  // zone's day starts. Web generation (lib/services/occurrence.service.ts) used to read existing
  // Occurrences from the new zone's day start only, miss that row and plan a second one for the
  // same day and time, so the change, every Timeline load and the reminder job failed with
  // "Occurrence insert targets changed after planning." It now also reads rows on the
  // window's local days, so the planner keeps today's row (already past, so it keeps its time,
  // docs/DATETIME_STRATEGY.md) and plans later days in the new zone.
  it("a westward timezone change on the web keeps today's row and later Timeline loads work", async () => {
    await withScript(config!, "tz-known-web-west", "2026-12-01T09:00:00Z", async ({ web, wait }) => {
      await web.setTimezone("Asia/Tokyo");
      await web.createBehavior(dailyBehavior("Stretch", ["06:30"]));
      await web.open();
      wait({ hours: 3 });
      // At 12:00Z it is 1 December in both zones. Today's 06:30 Tokyo row is scheduled for
      // 30 November 21:30Z, before Madrid's day starts (23:00Z).
      const [tokyo] = await web.occurrences("2026-12-01", "2026-12-01");
      expect(Temporal.Instant.from(tokyo!.scheduled_for).equals(Temporal.Instant.from("2026-11-30T21:30:00Z"))).toBe(true);
      expect(await outcome(() => web.setTimezone("Europe/Madrid"))).toBe("ok");
      expect((await web.profile()).timezone).toBe("Europe/Madrid");
      expect(await outcome(() => web.open())).toBe("ok");
      const today = await web.occurrences("2026-12-01", "2026-12-01");
      expect(today.map((row) => [row.id, Temporal.Instant.from(row.scheduled_for).toString()])).toEqual([[tokyo!.id, "2026-11-30T21:30:00Z"]]);
      const tomorrow = await web.occurrences("2026-12-02", "2026-12-02");
      expect(tomorrow.map((row) => Temporal.Instant.from(row.scheduled_for).toString())).toEqual(["2026-12-02T05:30:00Z"]);
      wait({ hours: 24 * 7 });
      expect(await outcome(() => web.open())).toBe("ok");
      expect(await outcome(() => web.planReminders())).toBe("ok");
    });
  }, 60_000);
});
