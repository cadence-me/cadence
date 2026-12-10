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
// simulator found. Each pins today's faulty outcome; the comment above it says what the
// correct behavior would be. Pure pins of the planner decisions live in
// tests/sync-known-bugs.status-time-history.test.ts.
const today = "2026-12-01";
type Marked = { statusEvent: { id: string } };

describe.skipIf(!config)("known sync bugs: status history and time tracking", () => {
  it("known bug: a timer started on the same Occurrence on two Macs blocks the second Mac's sync on the one-running index", async () => {
    await withScript(config!, "sth-two-running-timers", "2026-12-01T15:00:00Z", async ({ macA, macB, a, b, wait, sync }) => {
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
      // Correct: Mac B syncs, keeping one running session (or asking which one). Today every
      // attempt fails until someone stops one of the two timers.
      const failed = { state: "failed", message: "duplicate key value violates unique constraint \"occurrence_time_sessions_one_running_per_occurrence_idx\"" };
      expect(await sync(macB)).toEqual(failed);
      expect(await sync(macB)).toEqual(failed);
    });
  }, 120_000);

  it("known bug: after a Mac and the web both mark the same Occurrence Completed, the other Mac can never sync again", async () => {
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
      // Correct: Mac B, which never touched the Occurrence, takes the accepted pair. Today it
      // throws before any review on every attempt, so nothing on Mac B syncs again.
      const failed = { state: "failed", message: "The hosted account snapshot contains branched status history." };
      expect(await sync(macB)).toEqual(failed);
      wait({ hours: 1 });
      expect(await sync(macB)).toEqual(failed);
      expect(macB.review).toBeNull();
    });
  }, 120_000);

  it("known bug: different marks on a Mac and on the web stop the Mac's sync with no review", async () => {
    await withScript(config!, "sth-divergent-marks", "2026-12-01T15:00:00Z", async ({ macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      // Offline, the Mac marks Completed; on the web the same Occurrence is marked Not Completed.
      const [onA] = await a.occurrences(today, today);
      await a.mark(onA!, "completed");
      wait({ minutes: 1 });
      const [onWeb] = await web.occurrences(today, today);
      await web.mark(onWeb!, "not_completed");
      wait({ minutes: 1 });
      // Correct: an Occurrence conflict in the review, while the rest of the account syncs.
      // Today every attempt throws and no review opens.
      const failed = { state: "failed", message: "The account snapshot contains branched status history." };
      expect(await sync(macA)).toEqual(failed);
      expect(await sync(macA)).toEqual(failed);
      expect(macA.review).toBeNull();
    });
  }, 120_000);

  it("known bug: a Mac that marks and then corrects one Occurrence offline fails to sync when the correction's id sorts first", async () => {
    await withScript(config!, "sth-fk-1", "2026-12-01T15:00:00Z", async ({ macA, a, wait, sync }) => {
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
      // The account applies inserts in kind-then-id order; here the correction's UUID sorts
      // before the event it revises (true for about half of all such pairs).
      expect(correction.statusEvent.id < mark.statusEvent.id).toBe(true);
      // Correct: both events reach the account in predecessor order. Today every attempt fails.
      const failed = { state: "failed", message: "insert or update on table \"occurrence_status_events\" violates foreign key constraint \"occurrence_status_events_revises_event_owner_fkey\"" };
      expect(await sync(macA)).toEqual(failed);
      wait({ hours: 1 });
      expect(await sync(macA)).toEqual(failed);
    });
  }, 120_000);

  it("known bug: Use this Mac version on an Occurrence the web marked is refused on every attempt", async () => {
    await withScript(config!, "sth-review-local-status", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      // The web marks the Occurrence Completed; the Mac, not yet synced, adds a Note to it.
      const [onWeb] = await web.occurrences(today, today);
      await web.mark(onWeb!, "completed");
      wait({ minutes: 1 });
      const [onA] = await a.occurrences(today, today);
      await a.note(onA!, "felt good");
      wait({ minutes: 1 });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(macA.review?.conflicts.map(({ kind, reason }) => `${kind}:${reason}`)).toEqual(["occurrence:concurrent_update"]);
      // Correct: the Mac's version is accepted (keeping the account's status history
      // consistent). Today the account refuses it every time; only "Use the account
      // version", which drops the Mac's Note, gets the Mac syncing again.
      const refused = { state: "failed", message: "An Occurrence status change requires append-only status history." };
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(refused);
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(refused);
      expect(macA.review?.error).toBe(refused.message);
    });
  }, 120_000);

  it("known bug: Reset tracked time is undone by the next sync, on the Mac and on the web", async () => {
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
      // Correct: a reset removes the session everywhere. Today the next sync writes it back.
      await a.track(onA!, "reset");
      expect(await sessions()).toEqual({ web: 1, macA: 0, macB: 1 });
      expect((await sync(macA)).state).toBe("current");
      expect(await sessions()).toEqual({ web: 1, macA: 1, macB: 1 });
      const [onWeb] = await web.occurrences(today, today);
      await web.track(onWeb!, "reset");
      expect(await sessions()).toEqual({ web: 0, macA: 1, macB: 1 });
      expect((await sync(macB)).state).toBe("current");
      expect(await sessions()).toEqual({ web: 1, macA: 1, macB: 1 });
    });
  }, 120_000);
});
