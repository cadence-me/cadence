import type { AccountSyncConflict, AccountSyncConflictDecision, AccountSyncDayNoteCheckpoint, AccountSyncPlan, AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { canonicalJson, compareUnicode } from "./canonical-json";

export type SyncStatus =
  | { state: "offline" }
  | { state: "syncing" }
  | { state: "current"; completedAt: string }
  | { state: "failed"; message: string }
  | { state: "revoked" }
  | { state: "update_required"; message: string }
  | { state: "conflict"; count: number }
  // Ticket 406: the account was deleted elsewhere. Terminal: no retry, no review; the link is
  // dropped like a disconnect that keeps the local copy.
  | { state: "deleted"; message: string };

/** Ticket 406: shown once, in the account panel, after the link to a deleted account is dropped. */
export const ACCOUNT_DELETED_MESSAGE = "Your Cadence account was deleted. This Mac stopped syncing and keeps all its data.";
/** Supabase Auth's code for a genuine token whose user no longer exists (Ticket 404). */
export const ACCOUNT_DELETED_CODE = "user_not_found";
/** The planner's answer when the data changed after the review opened (resolveReviewedAccountSync). */
export const STALE_ACCOUNT_SYNC_REVIEW = "The synchronization conflict review is stale. Review the current changes again.";

type SyncInputs = { baseline: AccountSyncSnapshot; local: AccountSyncSnapshot; hosted: AccountSyncSnapshot; committedDayNoteCheckpoints?: readonly AccountSyncDayNoteCheckpoint[] };
export type AccountSyncOperations = Readonly<{
  readInputs: () => Promise<SyncInputs & { outboxHighWater: number }>;
  plan: (input: SyncInputs) => AccountSyncPlan;
  applyHosted: (plan: AccountSyncPlan) => Promise<{ fingerprint: string }>;
  /** Split stores only. Atomic stores apply local writes in complete. */
  applyLocal?: (plan: AccountSyncPlan) => Promise<void>;
  complete: (input: { plan: AccountSyncPlan; fingerprint: string; outboxHighWater: number; completedAt: string }) => Promise<void>;
  now: () => string;
}>;

// In-memory adapters can retry within their lifetime. The Mac supplies receipted
// merges from its SQLite checkpoint on every read, including after a restart.
const confirmedCheckpoints = new WeakMap<AccountSyncOperations, readonly AccountSyncDayNoteCheckpoint[]>();

export async function runAccountSync(operations: AccountSyncOperations): Promise<SyncStatus> {
  try {
    const inputs = await operations.readInputs();
    const remembered = inputs.committedDayNoteCheckpoints ?? confirmedCheckpoints.get(operations);
    const plan = operations.plan(remembered?.length ? { ...inputs, committedDayNoteCheckpoints: remembered } : inputs);
    if (plan.conflicts.length) return { state: "conflict", count: plan.conflicts.length };
    if (!plan.idempotencyKey || !plan.fingerprints.merged) throw new Error("The synchronization plan has no stable commit identity.");
    const hosted = await operations.applyHosted(plan);
    if (!inputs.committedDayNoteCheckpoints && plan.dayNoteCheckpoint) {
      confirmedCheckpoints.set(operations, [...(remembered ?? []), plan.dayNoteCheckpoint]);
    }
    if (operations.applyLocal) await operations.applyLocal(plan);
    const completedAt = operations.now();
    await operations.complete({ plan, fingerprint: hosted.fingerprint, outboxHighWater: inputs.outboxHighWater, completedAt });
    confirmedCheckpoints.delete(operations);
    return { state: "current", completedAt };
  } catch (error) {
    return syncFailureStatus(error);
  }
}

export function syncFailureStatus(error: unknown): SyncStatus {
  if (error instanceof TypeError && /fetch|network|offline/i.test(error.message)) return { state: "offline" };
  const record = error && typeof error === "object" ? error as Record<string, unknown> : null;
  const status = record?.status, code = record?.code, message = error instanceof Error ? error.message : typeof record?.message === "string" ? record.message : "Synchronization failed.";
  // Before the revoked check: Supabase Auth answers a deleted account's token with 403 user_not_found.
  if (code === ACCOUNT_DELETED_CODE) return { state: "deleted", message: ACCOUNT_DELETED_MESSAGE };
  if (message === "Update Cadence before synchronizing account data." ||
    (code === "22023" && ["Update Cadence before synchronizing category changes.", "Update Cadence before synchronizing Behavior changes."].includes(message))) {
    return { state: "update_required", message: "Update required to synchronize" };
  }
  if (status === 401 || status === 403 || code === "401" || code === "403" || /jwt expired|invalid jwt|jwt cryptographic operation failed|refresh token|unauthorized|forbidden/i.test(message)) return { state: "revoked" };
  return { state: "failed", message };
}

export function shouldRetryAccountSync(status: SyncStatus, attempts: number) {
  return (status.state === "offline" || status.state === "failed") && attempts < 5;
}

/**
 * The wait before retry number `attempt` (from 0): one second doubling to at most 30 seconds,
 * with ±25% jitter from `random` in [0, 1). Moved from `product.tsx` (Ticket 408).
 */
export function accountSyncRetryDelay(attempt: number, random: number) {
  return Math.min(30_000, 1_000 * 2 ** attempt) * (0.75 + random * 0.5);
}

// ---- Ticket 406: the conflict review loop -------------------------------------------------
// The Mac's loop around the planner, shared by product.tsx and the sync simulator so both run
// the same rules. The operations are the account-sync adapter's entry points.

export type AccountSyncReview<Inputs> = Readonly<{ inputs: Inputs; conflicts: readonly AccountSyncConflict[]; error?: string }>;
export type AccountSyncLoopOperations<Inputs> = Readonly<{
  /** One automatic sync: applies when nothing conflicts, otherwise answers `conflict` and writes nothing. */
  synchronize: () => Promise<SyncStatus>;
  /** Plans against the current local and account data, for the review. */
  plan: () => Promise<{ inputs: Inputs; plan: { conflicts: readonly AccountSyncConflict[] } }>;
  /** Applies the person's answers, checked against the inputs the review was planned from. */
  answer: (inputs: Inputs, decisions: readonly AccountSyncConflictDecision[]) => Promise<SyncStatus>;
}>;
/** `review`: null closes the review, undefined leaves the open one as it is, a value replaces it. */
export type AccountSyncRound<Inputs> = Readonly<{ status: SyncStatus; review: AccountSyncReview<Inputs> | null | undefined }>;

/**
 * Identity of what the person is asked: the same rows, reasons and both versions. Ticket 408:
 * sorted by code point, not the host locale (the key is only compared for equality).
 */
export function accountSyncReviewKey(conflicts: readonly AccountSyncConflict[]): string {
  return canonicalJson(conflicts.map(({ kind, id, reason, local, hosted }) => ({ kind, id, reason, local, hosted }))
    .sort((left, right) => compareUnicode(`${left.kind}:${left.id}:${left.reason}`, `${right.kind}:${right.id}:${right.reason}`)));
}

/**
 * One sync round, also while a review is open: the review is planned again against the
 * current data each time, so a review that went stale (an edit on either side, the Mac's
 * own midnight generation) never blocks sync. No conflict left: the sync applies and the
 * review closes.
 */
export async function runAccountSyncRound<Inputs>(operations: AccountSyncLoopOperations<Inputs>): Promise<AccountSyncRound<Inputs>> {
  for (let attempt = 0; ; attempt++) {
    const status = await operations.synchronize();
    if (status.state === "current" || status.state === "deleted") return { status, review: null };
    if (status.state !== "conflict") return { status, review: undefined };
    let planned: Awaited<ReturnType<AccountSyncLoopOperations<Inputs>["plan"]>>;
    try { planned = await operations.plan(); } catch (error) {
      const failure = syncFailureStatus(error);
      return { status: failure, review: failure.state === "deleted" ? null : undefined };
    }
    // The conflict cleared between the two reads: sync again, once. If it clears twice, fail
    // retryably instead of opening an empty conflict review with count 0 (Ticket 431).
    if (!planned.plan.conflicts.length) {
      if (attempt === 0) continue;
      return { status: { state: "failed", message: "The hosted account changed during synchronization." }, review: undefined };
    }
    return { status: { state: "conflict", count: planned.plan.conflicts.length }, review: { inputs: planned.inputs, conflicts: planned.plan.conflicts } };
  }
}

/**
 * The person answers the open review. When the answer is stale, plan again: no conflict
 * left finishes the sync; the same conflicts (same rows, both versions unchanged) apply the
 * same answers to the current data; different conflicts reopen the review with the stale
 * message, so the person answers what is current.
 */
export async function answerAccountSyncReview<Inputs>(operations: AccountSyncLoopOperations<Inputs>, review: AccountSyncReview<Inputs>,
  decisions: readonly AccountSyncConflictDecision[]): Promise<AccountSyncRound<Inputs>> {
  const status = await operations.answer(review.inputs, decisions);
  if (status.state === "current" || status.state === "deleted") return { status, review: null };
  if (status.state !== "failed" || status.message !== STALE_ACCOUNT_SYNC_REVIEW) {
    return { status, review: status.state === "failed" ? { ...review, error: status.message } : review };
  }
  const round = await runAccountSyncRound(operations);
  if (round.review === null) return round;
  if (round.review === undefined) {
    return { status: round.status, review: { ...review, error: round.status.state === "failed" ? round.status.message : STALE_ACCOUNT_SYNC_REVIEW } };
  }
  if (accountSyncReviewKey(round.review.conflicts) !== accountSyncReviewKey(review.conflicts)) {
    return { status: round.status, review: { ...round.review, error: STALE_ACCOUNT_SYNC_REVIEW } };
  }
  const retried = await operations.answer(round.review.inputs, decisions);
  if (retried.state === "current" || retried.state === "deleted") return { status: retried, review: null };
  return { status: retried, review: retried.state === "failed" ? { ...round.review, error: retried.message } : round.review };
}
