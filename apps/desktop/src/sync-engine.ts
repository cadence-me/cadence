import type { AccountSyncDayNoteCheckpoint, AccountSyncPlan, AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";

export type SyncStatus =
  | { state: "offline" }
  | { state: "syncing" }
  | { state: "current"; completedAt: string }
  | { state: "failed"; message: string }
  | { state: "revoked" }
  | { state: "update_required"; message: string }
  | { state: "conflict"; count: number };

type SyncInputs = { baseline: AccountSyncSnapshot; local: AccountSyncSnapshot; hosted: AccountSyncSnapshot; committedDayNoteCheckpoints?: readonly AccountSyncDayNoteCheckpoint[] };
export type AccountSyncOperations = Readonly<{
  readInputs: () => Promise<SyncInputs & { outboxHighWater: number }>;
  plan: (input: SyncInputs) => AccountSyncPlan;
  applyHosted: (plan: AccountSyncPlan) => Promise<{ fingerprint: string }>;
  applyLocal: (plan: AccountSyncPlan) => Promise<void>;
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
    await operations.applyLocal(plan);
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
