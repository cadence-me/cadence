import { describe, expect, it, vi } from "vitest";
import type { AccountSyncConflict } from "@cadence/core/resolvers/account-sync.resolver";
import type { ClockPort } from "@cadence/local-runtime/ports";
import { SyncCoordinator } from "@cadence/local-runtime/sync-coordinator";
import { ACCOUNT_DELETED_MESSAGE, accountSyncRetryDelay, type AccountSyncLoopOperations, type SyncStatus } from "@cadence/local-runtime/sync-loop";

// Ticket 408 (IOS-190e): the sync coordinator runs without React, the DOM or Tauri. These drive
// it through its ports alone; the Mac's DOM tests (desktop-retry, desktop-review-answer-race,
// desktop-account-deleted, sync-known-bugs.review-dead-ends) drive the same coordinator through
// product.tsx.

function manualClock() {
  const timers = new Map<number, { at: number; callback: () => void }>();
  let now = 0, next = 1;
  const clock: ClockPort = {
    now: () => new Date(now).toISOString(),
    setTimer: (delay, callback) => { const id = next++; timers.set(id, { at: now + delay, callback }); return id; },
    clearTimer: (handle) => { timers.delete(handle as number); },
  };
  return { clock, timers, advance(ms: number) {
    now += ms;
    for (const [id, timer] of [...timers]) if (timer.at <= now) { timers.delete(id); timer.callback(); }
  } };
}

const conflict: AccountSyncConflict = { kind: "behavior", id: "b", reason: "concurrent_update", baseline: { title: "Walk" }, local: { title: "Walk outside" }, hosted: { title: "Walk the dog" } };
const current: SyncStatus = { state: "current", completedAt: "2026-12-01T15:00:00Z" };

function setup(statuses: SyncStatus[], answers: SyncStatus[] = []) {
  const time = manualClock();
  const requestSync = vi.fn();
  const coordinator = new SyncCoordinator<string>({ clock: time.clock, crypto: { random: () => 0.5 }, notifier: { requestSync } });
  const loop: AccountSyncLoopOperations<string> = {
    synchronize: vi.fn(async () => statuses.shift() ?? current),
    plan: vi.fn(async () => ({ inputs: "inputs", plan: { conflicts: [conflict] } })),
    answer: vi.fn(async () => answers.shift() ?? current),
  };
  const request = { loop, refresh: vi.fn(async () => true), deleted: vi.fn() };
  return { time, requestSync, coordinator, loop, request };
}

describe("SyncCoordinator", () => {
  it("keeps the Mac's back-off: one second doubling to 30 seconds, ±25% jitter", () => {
    expect([0, 1, 2, 3, 4, 5].map((attempt) => accountSyncRetryDelay(attempt, 0.5))).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000]);
    expect(accountSyncRetryDelay(0, 0)).toBe(750);
    expect(accountSyncRetryDelay(0, 0.999_999)).toBeCloseTo(1_250, 0);
  });

  it("publishes syncing then the result, refreshes after a current sync, and resolves its callers", async () => {
    const { coordinator, request } = setup([current]);
    const seen: string[] = [];
    coordinator.subscribe(() => seen.push(coordinator.getState().status.state));
    await expect(coordinator.sync(request)).resolves.toEqual({ status: current, localCurrent: true });
    expect(seen).toEqual(["syncing", "current"]);
    expect(request.refresh).toHaveBeenCalledOnce();
  });

  it("retries an offline or failed round with back-off at most five times, through the host", async () => {
    const offline: SyncStatus = { state: "offline" };
    const { coordinator, request, time, requestSync } = setup([offline, offline, offline, offline, offline, offline]);
    for (let attempt = 0; attempt < 5; attempt++) {
      await coordinator.sync(request);
      expect(time.timers.size).toBe(1);
      time.advance(accountSyncRetryDelay(attempt, 0.5) - 1);
      expect(requestSync).toHaveBeenCalledTimes(attempt);
      time.advance(1);
      expect(requestSync).toHaveBeenCalledTimes(attempt + 1);
    }
    await coordinator.sync(request);
    expect(time.timers.size).toBe(0);
  });

  it("holds a sync asked for during a round, runs it after a current round, and resolves every caller with the last round", async () => {
    const { coordinator, request, requestSync, loop } = setup([current, current]);
    const first = coordinator.sync(request);
    const second = coordinator.sync(request);
    await vi.waitFor(() => expect(requestSync).toHaveBeenCalledOnce());
    expect(loop.synchronize).toHaveBeenCalledOnce();
    // The host runs the sync it was asked for; that round answers all three callers.
    const third = coordinator.sync(request);
    await expect(Promise.all([first, second, third])).resolves.toEqual([0, 1, 2].map(() => ({ status: current, localCurrent: true })));
    expect(loop.synchronize).toHaveBeenCalledTimes(2);
  });

  it("opens the review on a conflict, plans it again on the next sync, and closes it once the answer applies", async () => {
    const { coordinator, request } = setup([{ state: "conflict", count: 1 }]);
    await coordinator.sync(request);
    expect(coordinator.getState()).toMatchObject({ status: { state: "conflict", count: 1 }, review: { inputs: "inputs", conflicts: [conflict] } });
    const settled = vi.fn();
    await coordinator.answer({ ...request, decisions: [{ kind: "behavior", id: "b", choice: "hosted" }], settled });
    expect(coordinator.getState()).toEqual({ status: current, review: null });
    expect(settled).toHaveBeenCalledOnce();
  });

  it("waits for a running round before it sends an answer, and never overlaps them", async () => {
    let release!: () => void;
    const { coordinator, request, loop } = setup([{ state: "conflict", count: 1 }]);
    await coordinator.sync(request);
    (loop.synchronize as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<SyncStatus>((resolve) => { release = () => resolve({ state: "conflict", count: 1 }); }));
    const round = coordinator.sync(request);
    const answered = coordinator.answer({ ...request, decisions: [] });
    await Promise.resolve();
    expect(loop.answer).not.toHaveBeenCalled();
    release();
    await round;
    await answered;
    expect(loop.answer).toHaveBeenCalledOnce();
  });

  it("does not sync while the first-link review waits for its answer", async () => {
    const { coordinator, request, loop } = setup([]);
    coordinator.setReview({ inputs: "inputs", conflicts: [conflict, conflict], firstLink: "first-link" as never });
    await expect(coordinator.sync(request)).resolves.toEqual({ status: { state: "conflict", count: 2 }, localCurrent: false });
    expect(loop.synchronize).not.toHaveBeenCalled();
  });

  it("stops for a deleted account: no retry, no review, the host is told", async () => {
    const gone: SyncStatus = { state: "deleted", message: ACCOUNT_DELETED_MESSAGE };
    const { coordinator, request, time } = setup([gone]);
    await coordinator.sync(request);
    expect(request.deleted).toHaveBeenCalledOnce();
    coordinator.stop();
    expect(coordinator.getState()).toEqual({ status: { state: "offline" }, review: null });
    expect(time.timers.size).toBe(0);
  });

  it("answers offline without a loop (not linked, no profile)", async () => {
    const { coordinator, request } = setup([]);
    await expect(coordinator.sync({ ...request, loop: null })).resolves.toEqual({ status: { state: "offline" }, localCurrent: false });
  });

  it("drains waiting sync callers on stop(), suppressed follow-up (loop: null), and open first-link review (Ticket 431)", async () => {
    // 1. Overlapping syncs stopped mid-round resolve cleanly as offline.
    let release!: (status: SyncStatus) => void;
    const first = setup([]);
    (first.loop.synchronize as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<SyncStatus>((resolve) => { release = resolve; }));
    const a = first.coordinator.sync(first.request);
    const b = first.coordinator.sync(first.request);
    first.coordinator.stop();
    await expect(Promise.all([a, b])).resolves.toEqual([
      { status: { state: "offline" }, localCurrent: false },
      { status: { state: "offline" }, localCurrent: false },
    ]);
    release(current);
    await Promise.resolve();
    expect(first.coordinator.getState()).toEqual({ status: { state: "offline" }, review: null });
    expect(first.requestSync).not.toHaveBeenCalled();

    // 2. Follow-up sync requested after a current round, then host calls sync({ loop: null }).
    const second = setup([current]);
    const c = second.coordinator.sync(second.request);
    const d = second.coordinator.sync(second.request);
    await vi.waitFor(() => expect(second.requestSync).toHaveBeenCalledOnce());
    const e = second.coordinator.sync({ ...second.request, loop: null });
    await expect(Promise.all([c, d, e])).resolves.toEqual([0, 1, 2].map(() => ({ status: { state: "offline" }, localCurrent: false })));

    // 3. Follow-up sync suppressed by an open first-link review.
    const third = setup([current]);
    const f = third.coordinator.sync(third.request);
    const g = third.coordinator.sync(third.request);
    await vi.waitFor(() => expect(third.requestSync).toHaveBeenCalledOnce());
    third.coordinator.setReview({ inputs: "inputs", conflicts: [conflict], firstLink: "first-link" as never });
    const h = third.coordinator.sync(third.request);
    await expect(Promise.all([f, g, h])).resolves.toEqual([0, 1, 2].map(() => ({ status: { state: "conflict", count: 1 }, localCurrent: false })));
  });

  it("ignores concurrent re-entrant answer() calls while an answer is already in flight (Ticket 431)", async () => {
    let releaseAnswer!: (status: SyncStatus) => void;
    const { coordinator, request, loop } = setup([{ state: "conflict", count: 1 }]);
    await coordinator.sync(request);
    (loop.answer as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<SyncStatus>((resolve) => { releaseAnswer = resolve; }));

    const settledFirst = vi.fn();
    const settledSecond = vi.fn();
    const first = coordinator.answer({ ...request, decisions: [{ kind: "behavior", id: "b", choice: "hosted" }], settled: settledFirst });
    const second = coordinator.answer({ ...request, decisions: [{ kind: "behavior", id: "b", choice: "local" }], settled: settledSecond });

    await second;
    expect(settledSecond).toHaveBeenCalledOnce();
    expect(settledFirst).not.toHaveBeenCalled();
    expect(loop.answer).toHaveBeenCalledTimes(1);

    releaseAnswer(current);
    await first;
    expect(settledFirst).toHaveBeenCalledOnce();
    expect(coordinator.getState()).toEqual({ status: current, review: null });
  });

  it("revalidates the open review after awaiting an in-flight sync round instead of submitting stale decisions (Ticket 431)", async () => {
    const otherConflict: AccountSyncConflict = { kind: "behavior", id: "b", reason: "concurrent_update", baseline: { title: "Walk" }, local: { title: "Run" }, hosted: { title: "Walk the dog" } };
    let releaseRound!: (status: SyncStatus) => void;
    const { coordinator, request, loop } = setup([{ state: "conflict", count: 1 }]);
    await coordinator.sync(request);

    // Case A: in-flight round replaces the review with different conflicts -> answer() must not submit old decisions.
    (loop.synchronize as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<SyncStatus>((resolve) => { releaseRound = resolve; }));
    (loop.plan as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ inputs: "inputs-2", plan: { conflicts: [otherConflict] } });
    const round = coordinator.sync(request);
    const answered = coordinator.answer({ ...request, decisions: [{ kind: "behavior", id: "b", choice: "local" }] });
    releaseRound({ state: "conflict", count: 1 });
    await round;
    await answered;
    expect(loop.answer).not.toHaveBeenCalled();
    expect(coordinator.getState().review).toMatchObject({ inputs: "inputs-2", conflicts: [otherConflict], error: expect.stringMatching(/stale/i) });

    // Case B: in-flight round resolves to current (closes the review) -> answer() must not submit.
    (loop.synchronize as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<SyncStatus>((resolve) => { releaseRound = resolve; }));
    const round2 = coordinator.sync(request);
    const answered2 = coordinator.answer({ ...request, decisions: [{ kind: "behavior", id: "b", choice: "local" }] });
    releaseRound(current);
    await round2;
    await answered2;
    expect(loop.answer).not.toHaveBeenCalled();
    expect(coordinator.getState()).toEqual({ status: current, review: null });
  });

  it("fences an in-flight round against stop() so it never overwrites offline status or arms a retry timer (Ticket 431)", async () => {
    let releaseRound!: (status: SyncStatus) => void;
    const { coordinator, request, loop, time, requestSync } = setup([]);
    (loop.synchronize as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise<SyncStatus>((resolve) => { releaseRound = resolve; }));

    const pending = coordinator.sync(request);
    coordinator.stop();
    await expect(pending).resolves.toEqual({ status: { state: "offline" }, localCurrent: false });

    releaseRound({ state: "failed", message: "network hiccup" });
    await Promise.resolve();
    await Promise.resolve();

    expect(coordinator.getState()).toEqual({ status: { state: "offline" }, review: null });
    expect(time.timers.size).toBe(0);
    time.advance(60_000);
    expect(requestSync).not.toHaveBeenCalled();
  });

  it("serializes a new sync behind a stopped in-flight round so two rounds never overlap I/O (Ticket 431)", async () => {
    let releaseFirst!: (status: SyncStatus) => void;
    let activeCalls = 0;
    let maxActiveCalls = 0;
    const { coordinator, request, loop } = setup([]);
    (loop.synchronize as ReturnType<typeof vi.fn>)
      .mockImplementationOnce(() => {
        activeCalls += 1;
        maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
        return new Promise<SyncStatus>((resolve) => {
          releaseFirst = (status) => { activeCalls -= 1; resolve(status); };
        });
      })
      .mockImplementationOnce(async () => {
        activeCalls += 1;
        maxActiveCalls = Math.max(maxActiveCalls, activeCalls);
        activeCalls -= 1;
        return current;
      });

    const first = coordinator.sync(request);
    await vi.waitFor(() => expect(loop.synchronize).toHaveBeenCalledTimes(1));
    coordinator.stop();
    await expect(first).resolves.toEqual({ status: { state: "offline" }, localCurrent: false });
    expect(coordinator.running).toBe(true);

    const second = coordinator.sync(request);
    await Promise.resolve();
    await Promise.resolve();
    // Second synchronize() must not start while the stopped round is still in flight.
    expect(loop.synchronize).toHaveBeenCalledTimes(1);

    releaseFirst({ state: "failed", message: "aborted" });
    await expect(second).resolves.toEqual({ status: current, localCurrent: true });
    expect(loop.synchronize).toHaveBeenCalledTimes(2);
    expect(maxActiveCalls).toBe(1);
    expect(coordinator.running).toBe(false);
  });
});
