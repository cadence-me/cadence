import type { AccountSyncConflictDecision } from "@cadence/core/resolvers/account-sync.resolver";
import type { ClockPort, CryptoPort, LogPort, NotifierPort, TimerHandle } from "./ports";
import {
  accountSyncRetryDelay, accountSyncReviewKey, answerAccountSyncReview, runAccountSyncRound, shouldRetryAccountSync, STALE_ACCOUNT_SYNC_REVIEW,
  type AccountSyncLoopOperations, type AccountSyncReview, type SyncStatus,
} from "./sync-loop";

/**
 * Ticket 408 (IOS-190e): the sync coordinator, moved out of `product.tsx`. It owns the sync
 * status and the open review, runs one sync round at a time, never overlaps a round with an
 * answer to the review (Ticket 406), retries a failed or offline round with back-off, and
 * ends sync for a deleted account. A host (React on the Mac, later a Swift host) subscribes to
 * its state and calls `sync` and `answer`; the rules and their timing are the ones the Mac had.
 */

export type SyncCompletion = Readonly<{ status: SyncStatus; localCurrent: boolean }>;
/** The open review. `firstLink` marks the first-link review, which keeps its own flow. */
export type SyncCoordinatorReview<Inputs, FirstLink> = AccountSyncReview<Inputs> & Readonly<{ firstLink?: FirstLink }>;
export type SyncCoordinatorState<Inputs, FirstLink> = Readonly<{
  status: SyncStatus;
  review: SyncCoordinatorReview<Inputs, FirstLink> | null;
}>;

export type SyncCoordinatorPorts = Readonly<{
  clock: ClockPort;
  crypto: Pick<CryptoPort, "random">;
  notifier: NotifierPort;
  log?: LogPort;
  /** False while the host is gone (unmounted): results are then not shown and no new sync is asked for. */
  isActive?: () => boolean;
  /** The text shown for an unexpected failure. */
  errorMessage?: (failure: unknown) => string;
}>;

export type SyncRoundRequest<Inputs> = Readonly<{
  /** The adapter calls the loop drives; null when sync cannot run (not linked, no profile, not ready). */
  loop: AccountSyncLoopOperations<Inputs> | null;
  /** After a sync that finished current: reloads the screen, and answers whether it is current. */
  refresh: () => Promise<boolean>;
  /** The account was deleted elsewhere. */
  deleted: () => void;
}>;

export type SyncAnswerRequest<Inputs> = Readonly<{
  loop: AccountSyncLoopOperations<Inputs>;
  decisions: readonly AccountSyncConflictDecision[];
  /** After an answer that finished current. Not awaited. */
  refresh: () => unknown;
  deleted: () => void;
  /** Once the answer settled, before any waiting sync runs (the host clears its busy state). */
  settled?: () => void;
}>;

const NOT_COMPLETED: SyncStatus = { state: "failed", message: "Synchronization did not complete." };

export class SyncCoordinator<Inputs, FirstLink = never> {
  private state: SyncCoordinatorState<Inputs, FirstLink>;
  private readonly listeners = new Set<() => void>();
  private syncRunning = false;
  private syncPending = false;
  private reviewAnswering = false;
  private syncRound: Promise<void> | null = null;
  /** Underlying sync/answer I/O promise; kept across `stop()` so a new round never overlaps a still-settling one. */
  private activeOperation: Promise<void> | null = null;
  private waiters: Array<(completion: SyncCompletion) => void> = [];
  private retryAttempts = 0;
  private retryTimer: TimerHandle | null = null;
  /** Ticket 431: incremented on `stop()` so in-flight rounds/answers cannot republish state or arm retries. */
  private sessionGeneration = 0;

  constructor(private readonly ports: SyncCoordinatorPorts, initial: SyncCoordinatorState<Inputs, FirstLink> = { status: { state: "offline" }, review: null }) {
    this.state = initial;
  }

  /** The current state; the same object until it changes. */
  readonly getState = (): SyncCoordinatorState<Inputs, FirstLink> => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** True while a sync round or underlying sync/answer operation is settling (the updater's restart guard reads it). */
  get running() { return this.syncRunning || this.activeOperation !== null; }

  setStatus(status: SyncStatus) { this.update({ ...this.state, status }); }

  setReview(review: SyncCoordinatorReview<Inputs, FirstLink> | null | ((previous: SyncCoordinatorReview<Inputs, FirstLink> | null) => SyncCoordinatorReview<Inputs, FirstLink> | null)) {
    this.update({ ...this.state, review: typeof review === "function" ? review(this.state.review) : review });
  }

  /** Stops a waiting retry. */
  cancelRetry() {
    if (this.retryTimer !== null) { this.ports.clock.clearTimer(this.retryTimer); this.retryTimer = null; }
  }

  /** Sync ends for good (a deleted account or disconnect): invalidate in-flight work, no retry, no review, offline. */
  stop() {
    this.sessionGeneration += 1;
    this.cancelRetry();
    this.retryAttempts = 0;
    this.syncPending = false;
    this.syncRunning = false;
    this.reviewAnswering = false;
    this.syncRound = null;
    this.update({ status: { state: "offline" }, review: null });
    this.resolveWaiters({ status: { state: "offline" }, localCurrent: false });
  }

  /**
   * One sync, as the app asks for it (a save, Sync now, the online event, the retry timer, a
   * resume). A sync asked for while a round or an answer runs waits for it; after a round that
   * finished current it runs again, otherwise it gets that round's result.
   */
  sync(request: SyncRoundRequest<Inputs>): Promise<SyncCompletion> {
    if (!request.loop) {
      const completion: SyncCompletion = { status: { state: "offline" }, localCurrent: false };
      if (!this.syncRunning && !this.reviewAnswering) this.resolveWaiters(completion);
      return Promise.resolve(completion);
    }
    // Ticket 406: an open account review is planned again on every sync. The first-link
    // review is its own flow and still waits for its answer.
    const firstLinkReview = this.state.review?.firstLink ? this.state.review.conflicts.length : 0;
    if (firstLinkReview) {
      const completion: SyncCompletion = { status: { state: "conflict", count: firstLinkReview }, localCurrent: false };
      if (!this.syncRunning && !this.reviewAnswering) this.resolveWaiters(completion);
      return Promise.resolve(completion);
    }
    const completion = new Promise<SyncCompletion>((resolve) => this.waiters.push(resolve));
    if (this.syncRunning || this.reviewAnswering) { this.syncPending = true; return completion; }
    this.syncRunning = true;
    this.syncPending = false;
    this.cancelRetry();
    this.setStatus({ state: "syncing" });
    const generation = this.sessionGeneration;
    let completedStatus: SyncStatus = NOT_COMPLETED;
    let localCurrent = false;
    const priorOperation = this.activeOperation;
    const round = (priorOperation
      ? priorOperation.catch(() => undefined).then(() => this.stale(generation) ? null : runAccountSyncRound(request.loop!))
      : runAccountSyncRound(request.loop!)
    ).then(async (outcome) => {
      if (!outcome || this.stale(generation)) return;
      const { status, review } = outcome;
      completedStatus = status;
      if (!this.active()) return;
      this.setStatus(status);
      // Keep an error shown on the same conflicts; a new plan of other conflicts starts clean.
      if (review !== undefined) this.setReview((previous) => review && previous && !previous.firstLink && previous.error
        && accountSyncReviewKey(previous.conflicts) === accountSyncReviewKey(review.conflicts) ? { ...review, error: previous.error } : review);
      if (status.state === "current") {
        this.retryAttempts = 0;
        localCurrent = await request.refresh();
      }
      else if (status.state === "conflict") this.retryAttempts = 0;
      else if (status.state === "deleted") request.deleted();
      else if (shouldRetryAccountSync(status, this.retryAttempts)) {
        const attempt = this.retryAttempts++;
        const delay = accountSyncRetryDelay(attempt, this.ports.crypto.random());
        this.retryTimer = this.ports.clock.setTimer(delay, () => {
          this.retryTimer = null;
          if (!this.stale(generation)) this.ports.notifier.requestSync();
        });
      }
    }).catch((failure) => {
      if (this.stale(generation)) return;
      completedStatus = { state: "failed", message: this.message(failure) };
      if (this.active()) this.setStatus(completedStatus);
    }).finally(() => {
      if (this.activeOperation === round) this.activeOperation = null;
      if (this.stale(generation)) return;
      this.syncRunning = false;
      if (this.syncRound === round) this.syncRound = null;
      if (completedStatus.state === "current" && this.syncPending && this.active()) {
        // If an answer is already waiting on this round, leave syncPending set so answer().finally() triggers it.
        if (this.reviewAnswering) return;
        this.syncPending = false;
        this.ports.notifier.requestSync();
        return;
      }
      this.syncPending = false;
      this.resolveWaiters({ status: completedStatus, localCurrent });
    });
    this.syncRound = round;
    this.activeOperation = round;
    return completion;
  }

  /**
   * The person answers the open account review (not the first-link review). Ticket 406: a stale
   * answer is planned again (answerAccountSyncReview); the review shows what is current. The
   * answer waits for a running sync round and holds back new ones, so a background round never
   * records the answer's result first or puts an answered review back.
   */
  answer(request: SyncAnswerRequest<Inputs>): Promise<void> {
    if (this.reviewAnswering) { if (this.active()) request.settled?.(); return Promise.resolve(); }
    const initial = this.state.review;
    if (!initial || initial.firstLink) { if (this.active()) request.settled?.(); return Promise.resolve(); }
    this.setReview((value) => value ? { ...value, error: undefined } : value);
    const generation = this.sessionGeneration;
    let answered: SyncStatus = NOT_COMPLETED;
    this.reviewAnswering = true;
    const priorOperation = this.syncRound ?? this.activeOperation;
    const operation = (priorOperation ? priorOperation.catch(() => undefined) : Promise.resolve()).then(() => {
      if (this.stale(generation) || !this.active()) return null;
      const current = this.state.review;
      if (!current || current.firstLink) {
        answered = this.state.status;
        return null;
      }
      if (accountSyncReviewKey(current.conflicts) !== accountSyncReviewKey(initial.conflicts)) {
        this.setReview((value) => value && !value.firstLink ? { ...value, error: STALE_ACCOUNT_SYNC_REVIEW } : value);
        answered = { state: "failed", message: STALE_ACCOUNT_SYNC_REVIEW };
        return null;
      }
      return answerAccountSyncReview(request.loop, current, request.decisions);
    }).then((outcome) => {
      if (!outcome || this.stale(generation)) return;
      const { status, review } = outcome;
      answered = status;
      if (!this.active()) return;
      this.setStatus(status);
      if (review !== undefined) this.setReview(review);
      if (status.state === "current") void request.refresh();
      else if (status.state === "deleted") request.deleted();
    }).catch((failure) => { if (!this.stale(generation) && this.active()) this.setReview((value) => value ? { ...value, error: this.message(failure) } : value); })
      .finally(() => {
        if (this.activeOperation === operation) this.activeOperation = null;
        if (this.stale(generation)) {
          if (this.active()) request.settled?.();
          return;
        }
        this.reviewAnswering = false;
        const waiting = this.syncPending || this.waiters.length > 0;
        this.syncPending = false;
        if (this.active()) request.settled?.();
        // A sync asked for meanwhile runs now; when the answer did not finish, its callers get the answer's result.
        if (answered.state === "current" && waiting && this.active()) this.ports.notifier.requestSync();
        else this.resolveWaiters({ status: answered, localCurrent: false });
      });
    this.activeOperation = operation;
    return operation;
  }

  private stale(generation: number) { return generation !== this.sessionGeneration; }

  private resolveWaiters(completion: SyncCompletion) {
    this.waiters.splice(0).forEach((resolve) => resolve(completion));
  }

  private active() { return this.ports.isActive?.() ?? true; }

  private message(failure: unknown) {
    return this.ports.errorMessage?.(failure) ?? (failure instanceof Error ? failure.message : String(failure));
  }

  private update(next: SyncCoordinatorState<Inputs, FirstLink>) {
    if (next.status === this.state.status && next.review === this.state.review) return;
    this.state = next;
    for (const listener of [...this.listeners]) listener();
  }
}
