import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

// Standalone repros of the status history and time tracking failures the sync chaos
// simulator found, fixed by Tickets 402 and 405; each pins the corrected outcome. Pure pins
// of the planner decisions live in
// tests/sync-known-bugs.status-time-history.test.ts.
const today = "2026-12-01";
type Marked = { statusEvent: { id: string } };

describe.skipIf(!config)("sync bugs: status history and time tracking", () => {
  // Ticket 405 (B20): one running session per Occurrence survives the merge.
  it("a timer started on the same Occurrence on two Macs merges to one running session", async () => {
    await withScript(config!, "sth-two-running-timers", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, b, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Read", ["18:00"]));
      expect((await sync(macA)).state).toBe("current");
      expect((await sync(macB)).state).toBe("current");
      // Both Macs start Track time on today's Occurrence before either syncs.
      const [onA] = await a.occurrences(today, today), [onB] = await b.occurrences(today, today);
      await a.track(onA!, "start");
      wait({ minutes: 1 });
      await b.track(onB!, "start");
      wait({ minutes: 1 });
      expect((await sync(macA)).state).toBe("current");
      expect((await sync(macB)).state).toBe("current");
      expect((await sync(macA)).state).toBe("current");
      const running = (rows: readonly { kind: string; value: unknown }[]) => rows.filter(({ kind, value }) => kind === "time_session" && (value as { stopped_at: string | null }).stopped_at === null).length;
      const hosted = (await world.hostedEnvelope()).entities;
      expect([running(hosted), running(await world.macEntities(macA)), running(await world.macEntities(macB))]).toEqual([1, 1, 1]);
      expect(hosted.filter(({ kind }) => kind === "time_session")).toHaveLength(2);
    });
  }, 120_000);

  // Ticket 405 (B9): Mac B, which never touched the Occurrence, takes the accepted pair.
  it("after a Mac and the web both mark the same Occurrence Completed, the other Mac takes the accepted pair", async () => {
    await withScript(config!, "sth-equal-marks-third-mac", "2026-12-01T15:00:00Z", async ({ macA, macB, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      expect((await sync(macB)).state).toBe("current");
      // Mac A (not yet synced) and the web both mark the Occurrence Completed.
      const [onA] = await a.occurrences(today, today);
      await a.mark(onA!, "completed");
      wait({ minutes: 1 });
      const [onWeb] = await web.occurrences(today, today);
      await web.mark(onWeb!, "completed");
      wait({ minutes: 1 });
      // Ticket 130 accepts the equal pair: Mac A converges and the account keeps both events.
      expect((await sync(macA)).state).toBe("current");
      expect((await sync(macB)).state).toBe("current");
      expect(macB.review).toBeNull();
      wait({ hours: 1 });
      expect((await sync(macB)).state).toBe("current");
    });
  }, 120_000);

  // Ticket 405 (B10): an Occurrence conflict in the review; either answer applies.
  it("different marks on a Mac and on the web open a review, and either answer syncs", async () => {
    for (const choice of ["local", "hosted"] as const) {
      await withScript(config!, `sth-divergent-marks-${choice}`, "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
        await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
        expect((await sync(macA)).state).toBe("current");
        // Offline, the Mac marks Completed; on the web the same Occurrence is marked Not Completed.
        const [onA] = await a.occurrences(today, today);
        await a.mark(onA!, "completed");
        wait({ minutes: 1 });
        const [onWeb] = await web.occurrences(today, today);
        await web.mark(onWeb!, "not_completed");
        wait({ minutes: 1 });
        expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
        expect(macA.review?.conflicts.map(({ kind }) => kind)).toEqual(["occurrence"]);
        expect(await world.resolveReview(macA, world.rng, choice)).toMatchObject({ state: "current" });
        const [after] = await web.occurrences(today, today);
        expect(after!.status).toBe(choice === "local" ? "completed" : "not_completed");
        wait({ minutes: 5 });
        expect((await sync(macA)).state).toBe("current");
      });
    }
  }, 240_000);

  // Fixed by Ticket 402 (B7): the account writes a correction after the event it revises.
  it("a Mac that marks and then corrects one Occurrence offline syncs when the correction's id sorts first", async () => {
    await withScript(config!, "sth-fk-1", "2026-12-01T15:00:00Z", async ({ macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      macA.actor.offline = true;
      const [first] = await a.occurrences(today, today);
      const mark = await a.mark(first!, "completed") as Marked;
      wait({ minutes: 1 });
      const [second] = await a.occurrences(today, today);
      const correction = await a.mark(second!, "not_completed") as Marked;
      expect((await sync(macA)).state).toBe("failed");
      macA.actor.offline = false;
      // The correction's UUID sorts before the event it revises (true for about half of all
      // such pairs); both events reach the account in predecessor order.
      expect(correction.statusEvent.id < mark.statusEvent.id).toBe(true);
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ hours: 1 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const [onWeb] = await web.occurrences(today, today);
      expect(onWeb!.status).toBe("not_completed");
    });
  }, 120_000);

  // Ticket 405 (B16, B17): the web's mark and the Mac's Note are different field groups,
  // so the merge keeps both with no review.
  it("a web mark and a Mac Note on one Occurrence merge with no review", async () => {
    await withScript(config!, "sth-review-local-status", "2026-12-01T15:00:00Z", async ({ macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      // The web marks the Occurrence Completed; the Mac, not yet synced, adds a Note to it.
      const [onWeb] = await web.occurrences(today, today);
      await web.mark(onWeb!, "completed");
      wait({ minutes: 1 });
      const [onA] = await a.occurrences(today, today);
      await a.note(onA!, "felt good");
      wait({ minutes: 1 });
      expect((await sync(macA)).state).toBe("current");
      expect(macA.review).toBeNull();
      const [after] = await web.occurrences(today, today);
      expect([after!.status, after!.note]).toEqual(["completed", "felt good"]);
      const [mine] = await a.occurrences(today, today);
      expect([mine!.status, mine!.note]).toEqual(["completed", "felt good"]);
    });
  }, 120_000);

  // Ticket 405 (B21): a reset removes the session everywhere.
  it("Reset tracked time on a Mac or on the web removes the session everywhere", async () => {
    await withScript(config!, "sth-reset-undone", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Read", ["18:00"]));
      const [onA] = await a.occurrences(today, today);
      await a.track(onA!, "start");
      wait({ minutes: 10 });
      await a.track(onA!, "stop");
      expect((await sync(macA)).state).toBe("current");
      expect((await sync(macB)).state).toBe("current");
      const sessions = async () => ({
        web: (await world.hostedEnvelope()).entities.filter(({ kind }) => kind === "time_session").length,
        macA: (await world.macEntities(macA)).filter(({ kind }) => kind === "time_session").length,
        macB: (await world.macEntities(macB)).filter(({ kind }) => kind === "time_session").length,
      });
      await a.track(onA!, "reset");
      expect(await sessions()).toEqual({ web: 1, macA: 0, macB: 1 });
      expect((await sync(macA)).state).toBe("current");
      expect(await sessions()).toEqual({ web: 0, macA: 0, macB: 1 });
      expect((await sync(macB)).state).toBe("current");
      expect(await sessions()).toEqual({ web: 0, macA: 0, macB: 0 });
      // The web's reset reaches the Macs the same way.
      wait({ minutes: 5 });
      const [onWeb] = await web.occurrences(today, today);
      await web.track(onWeb!, "start");
      wait({ minutes: 10 });
      await web.track(onWeb!, "stop");
      expect((await sync(macB)).state).toBe("current");
      expect(await sessions()).toEqual({ web: 1, macA: 0, macB: 1 });
      await web.track(onWeb!, "reset");
      expect((await sync(macB)).state).toBe("current");
      expect(await sessions()).toEqual({ web: 0, macA: 0, macB: 0 });
    });
  }, 120_000);
});
