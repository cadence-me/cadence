import type { AccountSyncConflictDecision } from "@cadence/core/resolvers/account-sync.resolver";
import type { ClockPort, CryptoPort, LogPort, NotifierPort, TimerHandle } from "./ports";
import {
  accountSyncRetryDelay, accountSyncReviewKey, answerAccountSyncReview, runAccountSyncRound, shouldRetryAccountSync,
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
  private waiters: Array<(completion: SyncCompletion) => void> = [];
  private retryAttempts = 0;
  private retryTimer: TimerHandle | null = null;

  constructor(private readonly ports: SyncCoordinatorPorts, initial: SyncCoordinatorState<Inputs, FirstLink> = { status: { state: "offline" }, review: null }) {
    this.state = initial;
  }

  /** The current state; the same object until it changes. */
  readonly getState = (): SyncCoordinatorState<Inputs, FirstLink> => this.state;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  /** True while a sync round runs (the updater's restart guard reads it). */
  get running() { return this.syncRunning; }

  setStatus(status: SyncStatus) { this.update({ ...this.state, status }); }

  setReview(review: SyncCoordinatorReview<Inputs, FirstLink> | null | ((previous: SyncCoordinatorReview<Inputs, FirstLink> | null) => SyncCoordinatorReview<Inputs, FirstLink> | null)) {
    this.update({ ...this.state, review: typeof review === "function" ? review(this.state.review) : review });
  }

  /** Stops a waiting retry. */
  cancelRetry() {
    if (this.retryTimer !== null) { this.ports.clock.clearTimer(this.retryTimer); this.retryTimer = null; }
  }

  /** Sync ends for good (a deleted account): no retry, no review, offline. */
  stop() {
    this.cancelRetry();
    this.retryAttempts = 0;
    this.update({ status: { state: "offline" }, review: null });
  }

  /**
   * One sync, as the app asks for it (a save, Sync now, the online event, the retry timer, a
   * resume). A sync asked for while a round or an answer runs waits for it; after a round that
   * finished current it runs again, otherwise it gets that round's result.
   */
  sync(request: SyncRoundRequest<Inputs>): Promise<SyncCompletion> {
    if (!request.loop) return Promise.resolve({ status: { state: "offline" }, localCurrent: false });
    // Ticket 406: an open account review is planned again on every sync. The first-link
    // review is its own flow and still waits for its answer.
    const firstLinkReview = this.state.review?.firstLink ? this.state.review.conflicts.length : 0;
    if (firstLinkReview) return Promise.resolve({ status: { state: "conflict", count: firstLinkReview }, localCurrent: false });
    const completion = new Promise<SyncCompletion>((resolve) => this.waiters.push(resolve));
    if (this.syncRunning || this.reviewAnswering) { this.syncPending = true; return completion; }
    this.syncRunning = true;
    this.syncPending = false;
    this.cancelRetry();
    this.setStatus({ state: "syncing" });
    let completedStatus: SyncStatus = NOT_COMPLETED;
    let localCurrent = false;
    this.syncRound = runAccountSyncRound(request.loop).then(async ({ status, review }) => {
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
        this.retryTimer = this.ports.clock.setTimer(delay, () => { this.retryTimer = null; this.ports.notifier.requestSync(); });
      }
    }).catch((failure) => {
      completedStatus = { state: "failed", message: this.message(failure) };
      if (this.active()) this.setStatus(completedStatus);
    }).finally(() => {
      this.syncRunning = false;
      if (completedStatus.state === "current" && this.syncPending && this.active()) {
        this.syncPending = false;
        this.ports.notifier.requestSync();
        return;
      }
      this.syncPending = false;
      const completed = { status: completedStatus, localCurrent };
      this.waiters.splice(0).forEach((resolve) => resolve(completed));
    });
    return completion;
  }

  /**
   * The person answers the open account review (not the first-link review). Ticket 406: a stale
   * answer is planned again (answerAccountSyncReview); the review shows what is current. The
   * answer waits for a running sync round and holds back new ones, so a background round never
   * records the answer's result first or puts an answered review back.
   */
  answer(request: SyncAnswerRequest<Inputs>): Promise<void> {
    const answering = this.state.review;
    if (!answering || answering.firstLink) { if (this.active()) request.settled?.(); return Promise.resolve(); }
    this.setReview((value) => value ? { ...value, error: undefined } : value);
    let answered: SyncStatus = NOT_COMPLETED;
    this.reviewAnswering = true;
    return (this.syncRound ?? Promise.resolve()).then(() => answerAccountSyncReview(request.loop, answering, request.decisions)).then(({ status, review }) => {
      answered = status;
      if (!this.active()) return;
      this.setStatus(status);
      if (review !== undefined) this.setReview(review);
      if (status.state === "current") void request.refresh();
      else if (status.state === "deleted") request.deleted();
    }).catch((failure) => { if (this.active()) this.setReview((value) => value ? { ...value, error: this.message(failure) } : value); })
      .finally(() => {
        this.reviewAnswering = false;
        const waiting = this.syncPending || this.waiters.length > 0;
        this.syncPending = false;
        if (this.active()) request.settled?.();
        // A sync asked for meanwhile runs now; when the answer did not finish, its callers get the answer's result.
        if (answered.state === "current" && waiting && this.active()) this.ports.notifier.requestSync();
        else this.waiters.splice(0).forEach((resolve) => resolve({ status: answered, localCurrent: false }));
      });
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
