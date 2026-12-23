import { Temporal } from "@js-temporal/polyfill";
import {
  ACCOUNT_SYNC_CONTRACT, ACCOUNT_SYNC_ENTITY_KINDS, ACCOUNT_SYNC_TIME_LIMIT_MS, accountSyncBaselineFingerprint,
  accountSyncFingerprint, accountSyncRowHashes, resolveAccountSync, resolveReviewedAccountSync, type AccountSyncConflictDecision, type AccountSyncDayNoteCheckpoint,
  type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot,
} from "@cadence/core/resolvers/account-sync.resolver";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { definiteHostedRefusal, deltaRoundsSupported, recoverDeltaSyncJournal, refuseProfilelessSnapshot, synchronizeAccountDelta, type AccountSyncFullReason } from "./account-sync-delta";
import { withDeadline } from "./cancellation";
import { canonicalJson } from "./canonical-json";
import { isRecord, json, portabilityEntities } from "./local-entities";
import type {
  AccountSyncBaselineRowsInput, AccountSyncContext, AccountSyncPortabilitySnapshot, AccountSyncPorts, Cancellation, CompleteAccountSyncInput, DayNoteCheckpoint, FinishAccountSyncInput,
} from "./ports";
import { isDeltaSyncJournalEntry, syncJournalEntry, type SyncJournalEntry } from "./sync-journal";
import { runAccountSync, syncFailureStatus, type AccountSyncOperations, type SyncStatus } from "./sync-loop";

export { everyKindReachesThePlanner, localAccountSyncEntity, localProfileEntity, portabilityEntities } from "./local-entities";
export {
  ACCOUNT_SYNC_AUDIT_INTERVAL_MS, ACCOUNT_SYNC_DELTA_MAX_BYTES, ACCOUNT_SYNC_DELTA_MAX_ROWS, ACCOUNT_SYNC_DELTA_REPLANS, ACCOUNT_SYNC_LOG_KEYS_LIMIT,
  ACCOUNT_SYNC_ROW_READS, ACCOUNT_SYNC_SPINE_EXPANSIONS, accountSyncAuditDue, auditAccountSyncLog, type AccountSyncFullReason,
} from "./account-sync-delta";

// Ticket 408: the account sync round, moved from apps/desktop/src/account/account-sync.ts. Every
// effect goes through the ports; behaviour, texts and errors are unchanged.

/** A hosted change-feed cursor (contract 15, design §4.2). */
export type HostedSyncCursor = { epoch: string; seq: number };
/** `cursor` is present when the reply carried one (contract 15's snapshot read). */
export type HostedEnvelope = { schemaVersion: number; userId: string; fingerprint: string; entities: AccountSyncEntity[]; cursor?: HostedSyncCursor };
export type AccountSyncInputs = {
  accountLinkId: string;
  baseline: AccountSyncSnapshot;
  local: AccountSyncSnapshot;
  hosted: AccountSyncSnapshot;
  baselineFingerprint: string;
  hostedFingerprint: string;
  outboxHighWater: number;
  committedDayNoteCheckpoints?: readonly AccountSyncDayNoteCheckpoint[];
  dayNoteCheckpointKeys?: string[];
  /** Ticket 410: the local change log's mark r of the local read, absent from a store without it. */
  logMark?: number;
  /** Ticket 410: the hosted read's cursor. */
  hostedCursor?: HostedSyncCursor | null;
};
/** Overrides for the three reads, for tests and callers that already hold one of them. */
export type AccountSyncReadOperations = {
  readContext: () => Promise<AccountSyncContext | null>;
  readLocal: () => Promise<AccountSyncPortabilitySnapshot>;
  readHosted: () => Promise<unknown>;
};
/** `cursor`: the apply reply's cursor beside its snapshot (contract 15), null when absent. */
export type HostedApplyResult = { idempotencyKey: string; fingerprint: string; snapshot: HostedEnvelope; cursor?: HostedSyncCursor | null };

const DEADLINE_MESSAGE = "The account synchronization attempt exceeded 30 seconds.";
const deadline = <T>(ports: Pick<AccountSyncPorts, "clock">, operation: (cancellation: Cancellation) => Promise<T>) =>
  withDeadline(ports.clock, ACCOUNT_SYNC_TIME_LIMIT_MS, DEADLINE_MESSAGE, operation);

export function readAccountSyncInputs(ports: AccountSyncPorts, profileId: string, operations: Partial<AccountSyncReadOperations> = {}): Promise<AccountSyncInputs> {
  return deadline(ports, (cancellation) => readAccountSyncInputsWithin(ports, profileId, operations, cancellation));
}

async function readAccountSyncInputsWithin(ports: AccountSyncPorts, profileId: string, operations: Partial<AccountSyncReadOperations>, cancellation: Cancellation): Promise<AccountSyncInputs> {
  const readContext = operations.readContext ?? (() => ports.store.readAccountSyncContext());
  const context = await readContext();
  if (!context) throw new Error("Finish linking the account before synchronizing.");
  const [local, hostedValue] = await Promise.all([
    (operations.readLocal ?? (() => ports.store.readImportSnapshot(profileId)))(),
    (operations.readHosted ?? (() => readHostedAccountSyncEnvelope(ports, cancellation)))(),
  ]);
  const hosted = hostedEnvelope(hostedValue);
  if (hosted.userId !== context.hostedUserId) throw new Error("The hosted snapshot belongs to another account.");
  if (!hosted.entities.some(({ kind }) => kind === "profile")) await refuseProfilelessSnapshot(ports);
  return {
    accountLinkId: context.hostedUserId,
    baseline: baselineSnapshot(context.baselineJson),
    local: { entities: portabilityEntities(local) },
    hosted: { fingerprint: hosted.fingerprint, entities: hosted.entities },
    baselineFingerprint: context.baselineFingerprint,
    hostedFingerprint: hosted.fingerprint,
    outboxHighWater: context.outboxHighWater,
    ...await dayNoteRecovery(ports, hosted.userId, context.dayNoteCheckpoints ?? [], cancellation),
    ...(local.logMark === undefined ? {} : { logMark: local.logMark }),
    ...(hosted.cursor ? { hostedCursor: hosted.cursor } : {}),
  };
}

/**
 * Ticket 410 (B4): a full round and a first link record their baseline as rows too: the log
 * mark of the local read, each row's hash in the baseline's order, and the cursor the baseline
 * was read at, all together. Without a log mark (a store before SQLite 0035) none is sent.
 */
export function syncBaselineRows(logMark: number | undefined, baseline: AccountSyncSnapshot, cursor: HostedSyncCursor | null | undefined): AccountSyncBaselineRowsInput {
  if (logMark === undefined) return {};
  return { logMark, rowHashes: accountSyncRowHashes(baseline), cursor: cursor ? { epoch: cursor.epoch, seq: cursor.seq, contract: ACCOUNT_SYNC_CONTRACT } : null };
}

// Ticket 406. Every live account has a profile row. A deleted account's access token stays
// valid until it expires, and the snapshot RPC then answers an empty snapshot: planning
// against it would read as the account deleting every row. Never plan against it. Supabase
// Auth answers the same token with 403 `user_not_found` (checked on the local stack); that
// proves the deletion. Anything else is an invalid snapshot, which fails and retries.
// (`refuseProfilelessSnapshot`, in account-sync-delta.ts, which the delta read shares.)

/** A checkpoint is written before the RPC. Only the hosted account's receipt proves it committed. */
export async function dayNoteRecovery(ports: AccountSyncPorts, hostedUserId: string, checkpoints?: DayNoteCheckpoint[], cancellation?: Cancellation) {
  const pending = checkpoints ?? await ports.store.readDayNoteCheckpoints(hostedUserId);
  const confirmed: { checkpoint: DayNoteCheckpoint; createdAt: string }[] = [];
  for (const checkpoint of pending) {
    const data = await ports.http.readApplyReceipt({ userId: hostedUserId, idempotencyKey: checkpoint.idempotencyKey, withCreatedAt: true, cancellation });
    if (!data) continue;
    if (data.result_fingerprint !== checkpoint.resultFingerprint) throw new Error("The day note synchronization receipt does not match the saved plan.");
    confirmed.push({ checkpoint, createdAt: data.created_at ?? "" });
  }
  confirmed.sort((a, b) => Temporal.Instant.compare(a.createdAt, b.createdAt));
  return { committedDayNoteCheckpoints: confirmed.map(({ checkpoint }) => checkpoint), dayNoteCheckpointKeys: pending.map(checkpoint => checkpoint.idempotencyKey) };
}

// ---- Ticket 406 / 408: a lost apply reply and the sync journal -----------------------------
// The plan is journaled before apply_account_sync_plan is sent and cleared once this device
// records the result. While an entry is there, the next sync first asks the account's receipt
// whether that plan committed (the receipt's result fingerprint is the plan's merged
// fingerprint, as the day-note recovery checks). No receipt: the plan never committed; the
// entry is discarded and the sync plans afresh. A receipt:
// - durable journal: finish the writes and merged baseline together. Only a changed write
//   target permits the fallback below. Storage failures leave the entry for retry.
// - otherwise (Ticket 406): record the baseline the lost reply would have given: the merged
//   rows, except the rows the plan still had to write here, which keep this device's version so
//   the next plan brings them in. The person's newer edits then sync as ordinary changes.
// Day-note plans keep their own persisted checkpoint recovery (dayNoteRecovery).

/** The baseline a lost reply would have recorded, minus the rows this device has not written yet. */
export function lostReplyBaseline(plan: Pick<AccountSyncPlan, "localWrites" | "mergedEntities">, local: Pick<AccountSyncSnapshot, "entities">): AccountSyncEntity[] {
  const key = (row: { kind: string; id: string }) => `${row.kind}:${row.id}`;
  const unwritten = new Set(plan.localWrites.map(key));
  const localRows = new Map(local.entities.map((row) => [key(row), row]));
  return [...plan.mergedEntities.filter((row) => !unwritten.has(key(row))),
    ...[...unwritten].flatMap((rowKey) => localRows.get(rowKey) ?? [])];
}

/**
 * Recovers a journal entry left behind. True when it recorded the plan's result. Ticket 410:
 * a delta entry replays its stored request (`recoverDeltaSyncJournal`); a full entry, of
 * either version, recovers as before, and its completion clears the delta state, so the next
 * round is full.
 */
export async function recoverSyncJournal(ports: AccountSyncPorts): Promise<boolean> {
  const { journal } = ports.store;
  const entry = await journal.read();
  if (!entry) return false;
  if (isDeltaSyncJournalEntry(entry)) return recoverDeltaSyncJournal(ports, entry);
  const receipt = await ports.http.readApplyReceipt({ userId: entry.accountLinkId, idempotencyKey: entry.idempotencyKey });
  // No receipt: the plan never committed. Another result: not this plan. Plan afresh.
  if (!receipt || receipt.result_fingerprint !== entry.mergedFingerprint) { await journal.clear(entry.idempotencyKey); return false; }
  // A first link records its result with its own guarded commit; the first-link retry owns it.
  if (journal.durable && entry.firstLink) { await journal.clear(entry.idempotencyKey); return false; }
  try {
    await recoverFullSync(ports, entry);
    return true;
  } catch (failure) {
    // A later sync has already moved the baseline. Never clear a replacement attempt.
    if (failureMessage(failure) !== "Account synchronization started from a stale baseline.") throw failure;
    await journal.clear(entry.idempotencyKey);
    return false;
  }
}

function failureMessage(failure: unknown) {
  return failure instanceof Error ? failure.message : String(failure);
}

async function recoverFullSync(ports: AccountSyncPorts, entry: SyncJournalEntry) {
  const { store } = ports;
  const completion = (entities: readonly AccountSyncEntity[]): CompleteAccountSyncInput => {
    const fingerprint = accountSyncFingerprint({ entities });
    return {
      hostedUserId: entry.accountLinkId, expectedBaselineFingerprint: entry.baselineFingerprint, idempotencyKey: entry.idempotencyKey,
      baselineFingerprint: fingerprint, baselineJson: JSON.stringify({ schemaVersion: 1, userId: entry.accountLinkId, fingerprint, entities }),
      dayNoteCheckpointKeys: [...entry.dayNoteCheckpointKeys], outboxHighWater: entry.outboxHighWater, completedAt: ports.clock.now(),
    };
  };
  if (store.journal.durable && entry.profileId !== null) {
    // Only older adapters need a separate check. SQLite checks the baseline inside the finish.
    if (!store.finishAccountSync) {
      const context = await store.readAccountSyncContext();
      if (context?.hostedUserId !== entry.accountLinkId || context.baselineFingerprint !== entry.baselineFingerprint) {
        throw new Error("Account synchronization started from a stale baseline.");
      }
    }
    try {
      await finishLocalApply(ports, { profileId: entry.profileId, localWrites: [...entry.localWrites], ...completion(entry.mergedEntities) });
      return;
    } catch (failure) {
      if (failureMessage(failure) !== "A local record changed after sync planning.") throw failure;
      ports.log?.info("sync_journal_local_apply_refused", { message: failureMessage(failure) });
    }
  }
  await store.completeAccountSync(completion(lostReplyBaseline(entry, { entities: entry.localRows })));
  await store.journal.clear(entry.idempotencyKey);
}

async function finishLocalApply({ store }: AccountSyncPorts, input: FinishAccountSyncInput) {
  if (store.finishAccountSync) return store.finishAccountSync(input);
  // Compatibility for stores with only the original split operations.
  const { profileId, localWrites, ...completion } = input;
  await store.applyAccountSync({ profileId, writes: localWrites });
  await store.completeAccountSync(completion);
  await store.journal.clear(input.idempotencyKey);
}

async function finishFullSync(ports: AccountSyncPorts, profileId: string, plan: AccountSyncPlan, inputs: AccountSyncInputs, hosted: HostedApplyResult, completedAt: string) {
  await finishLocalApply(ports, {
    profileId, localWrites: [...plan.localWrites],
    hostedUserId: inputs.accountLinkId,
    expectedBaselineFingerprint: inputs.baselineFingerprint,
    idempotencyKey: hosted.idempotencyKey,
    baselineFingerprint: hosted.fingerprint,
    baselineJson: JSON.stringify(hosted.snapshot),
    dayNoteCheckpointKeys: inputs.dayNoteCheckpointKeys ?? [],
    outboxHighWater: inputs.outboxHighWater,
    completedAt,
    ...syncBaselineRows(inputs.logMark, hosted.snapshot, hosted.cursor),
  });
}

export function readHostedAccountSyncEnvelope(ports: AccountSyncPorts, cancellation?: Cancellation): Promise<HostedEnvelope> {
  if (!cancellation) return deadline(ports, (token) => readHostedAccountSyncEnvelope(ports, token));
  return (async () => {
    const data = await ports.http.readAccountSyncSnapshot({ contract: ACCOUNT_SYNC_CONTRACT, cancellation });
    const envelope = hostedEnvelope(data);
    if (accountSyncFingerprint(envelope) !== envelope.fingerprint) throw new Error("The hosted account snapshot fingerprint is invalid.");
    await ports.store.validateAccountSyncSnapshot(envelope.entities);
    return envelope;
  })();
}

export function planAccountSync(ports: AccountSyncPorts, profileId: string, operations?: Partial<AccountSyncReadOperations>): Promise<{ inputs: AccountSyncInputs; plan: AccountSyncPlan }> {
  return deadline(ports, async (cancellation) => {
    await recoverSyncJournal(ports);
    const inputs = await readAccountSyncInputsWithin(ports, profileId, operations ?? {}, cancellation);
    if (accountSyncFingerprint(inputs.hosted) !== inputs.hostedFingerprint) throw new Error("The hosted account snapshot fingerprint is invalid.");
    return { inputs, plan: resolveAccountSync(inputs) };
  });
}

export async function applyHostedAccountSync(ports: AccountSyncPorts, inputs: AccountSyncInputs, plan: AccountSyncPlan,
  attemptedAt: string, options: { profileId?: string; firstLink?: boolean } = {}): Promise<HostedApplyResult> {
  if (plan.conflicts.length || !plan.idempotencyKey || !plan.fingerprints.merged) throw new Error("Account synchronization conflicts must be resolved before apply.");
  if (plan.fingerprints.baseline !== accountSyncBaselineFingerprint(inputs.baseline) || plan.fingerprints.local !== accountSyncFingerprint(inputs.local) || plan.fingerprints.hosted !== inputs.hostedFingerprint) throw new Error("The account synchronization plan is stale.");
  // Ticket 428: mint a per-attempt 64-hex key persisted in the journal or day-note checkpoint
  // before the hosted call so repeated transitions to an earlier state never collide with a
  // permanent historical receipt in `account_sync_apply_receipts`.
  const idempotencyKey = ports.crypto.sha256(`attempt:${plan.idempotencyKey}:${ports.crypto.randomId()}`);
  const rpcPlan = { writes: plan.hostedWrites, mergedFingerprint: plan.fingerprints.merged, conflicts: [] };
  const syncPayload = { schemaVersion: 1, contract: ACCOUNT_SYNC_CONTRACT, idempotencyKey, baselineFingerprint: plan.fingerprints.baseline,
      localFingerprint: plan.fingerprints.local, hostedFingerprint: plan.fingerprints.hosted, planFingerprint: ports.crypto.sha256(canonicalJson(rpcPlan)), plan: rpcPlan, attemptedAt };
  if (plan.dayNoteCheckpoint) {
    await ports.store.stageDayNoteCheckpoint({ hostedUserId: inputs.accountLinkId, attemptedAt,
      checkpoint: { idempotencyKey, resultFingerprint: plan.fingerprints.merged, ...plan.dayNoteCheckpoint } });
  }
  if (!plan.dayNoteCheckpoint) {
    await ports.store.journal.write(syncJournalEntry({ accountLinkId: inputs.accountLinkId, profileId: options.profileId ?? null,
      baselineFingerprint: inputs.baselineFingerprint, outboxHighWater: inputs.outboxHighWater, idempotencyKey, plan, local: inputs.local,
      dayNoteCheckpointKeys: inputs.dayNoteCheckpointKeys, firstLink: options.firstLink, createdAt: attemptedAt }));
  }
  let result: unknown;
  try {
    result = await ports.http.applyAccountSyncPlan(syncPayload);
  } catch (error) {
    // A definite hosted refusal rolled back the server transaction: nothing committed, so discard
    // this attempt's journal entry instead of leaving it behind for recovery.
    if (!plan.dayNoteCheckpoint && definiteHostedRefusal(error)) {
      await ports.store.journal.clear(idempotencyKey).catch(() => undefined);
    }
    throw error;
  }
  if (!isRecord(result) || result.status !== "applied" || typeof result.fingerprint !== "string") throw new Error("Hosted account synchronization returned an invalid result.");
  const snapshot = hostedEnvelope(result.snapshot);
  if (snapshot.fingerprint !== result.fingerprint || accountSyncFingerprint(snapshot) !== result.fingerprint) throw new Error("Hosted account synchronization returned an invalid fingerprint.");
  return { idempotencyKey, fingerprint: result.fingerprint, snapshot, cursor: hostedCursor(result.cursor) };
}

/** `deltaRounds: false` runs every automatic sync full (tests and the simulator; never person-visible). */
export type SynchronizeAccountOptions = Readonly<{ deltaRounds?: boolean }>;

/**
 * One automatic sync. Ticket 410: a delta round when the store and the hosted account carry
 * the delta commands, after the journal recovery; any §5.5 condition hands over to today's
 * full round, whose reason is logged (`account_sync_round`).
 */
export async function synchronizeAccount(ports: AccountSyncPorts, profileId: string, options: SynchronizeAccountOptions = {}): Promise<SyncStatus> {
  let reason: AccountSyncFullReason = "full_only";
  if (options.deltaRounds !== false && deltaRoundsSupported(ports)) {
    try {
      const outcome = await synchronizeAccountDelta(ports, profileId, () => recoverSyncJournal(ports));
      if ("status" in outcome) {
        ports.log?.info("account_sync_round", { mode: "delta", state: outcome.status.state });
        return outcome.status;
      }
      reason = outcome.full;
    } catch (error) {
      ports.log?.info("account_sync_round", { mode: "delta", state: "failed" });
      return syncFailureStatus(error);
    }
  }
  ports.log?.info("account_sync_round", { mode: "full", reason });
  return synchronizeAccountFull(ports, profileId);
}

async function synchronizeAccountFull(ports: AccountSyncPorts, profileId: string): Promise<SyncStatus> {
  let inputs: AccountSyncInputs | null = null;
  let planned: AccountSyncPlan | null = null;
  let hosted: HostedApplyResult | null = null;
  const operations: AccountSyncOperations = {
    readInputs: async () => {
      const result = await planAccountSync(ports, profileId);
      inputs = result.inputs;
      planned = result.plan;
      return result.inputs;
    },
    plan: () => {
      if (!planned) throw new Error("The synchronization plan is unavailable.");
      return planned;
    },
    applyHosted: async (plan) => {
      if (!inputs) throw new Error("The synchronization inputs are unavailable.");
      hosted = await applyHostedAccountSync(ports, inputs, plan, ports.clock.now(), { profileId });
      return { fingerprint: hosted.fingerprint };
    },
    complete: async ({ plan, completedAt }) => {
      if (!inputs || !hosted) throw new Error("The synchronization result is unavailable.");
      await finishFullSync(ports, profileId, plan, inputs, hosted, completedAt);
    },
    now: () => ports.clock.now(),
  };
  return runAccountSync(operations);
}

export async function synchronizeReviewedAccount(ports: AccountSyncPorts, profileId: string, reviewed: AccountSyncInputs,
  decisions: readonly AccountSyncConflictDecision[]): Promise<SyncStatus> {
  try {
    await recoverSyncJournal(ports);
    const current = await readAccountSyncInputs(ports, profileId);
    const plan = resolveReviewedAccountSync({ ...current, reviewedFingerprints: {
      baseline: accountSyncBaselineFingerprint(reviewed.baseline), local: accountSyncFingerprint(reviewed.local), hosted: reviewed.hostedFingerprint,
    }, decisions });
    const hosted = await applyHostedAccountSync(ports, current, plan, ports.clock.now(), { profileId });
    const completedAt = ports.clock.now();
    await finishFullSync(ports, profileId, plan, current, hosted, completedAt);
    return { state: "current", completedAt };
  } catch (error) {
    return syncFailureStatus(error);
  }
}

export function normalizeAccountSyncBaseline(snapshot: AccountSyncSnapshot | AccountSyncPortabilitySnapshot): AccountSyncSnapshot {
  return "entities" in snapshot ? { entities: snapshot.entities.map(entity) } : { entities: portabilityEntities(snapshot) };
}

function baselineSnapshot(value: string): AccountSyncSnapshot {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("The saved account baseline is invalid."); }
  if (isRecord(parsed) && Array.isArray(parsed.entities)) return { fingerprint: typeof parsed.fingerprint === "string" ? parsed.fingerprint : undefined, entities: parsed.entities.map(entity) };
  if (isPortabilitySnapshot(parsed)) return normalizeAccountSyncBaseline(parsed);
  throw new Error("The saved account baseline is invalid.");
}

export function hostedEnvelope(value: unknown): HostedEnvelope {
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.userId !== "string" || typeof value.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(value.fingerprint) || !Array.isArray(value.entities)) {
    throw new Error("The hosted account snapshot is invalid.");
  }
  const cursor = hostedCursor(value.cursor);
  return { schemaVersion: 1, userId: value.userId, fingerprint: value.fingerprint, entities: value.entities.map(entity), ...(cursor ? { cursor } : {}) };
}

/** A contract-15 cursor `{ epoch, seq }`, or null when absent or malformed (the baseline then keeps no cursor and the next round is full). */
function hostedCursor(value: unknown): HostedSyncCursor | null {
  if (!isRecord(value) || typeof value.epoch !== "string" || !value.epoch || typeof value.seq !== "number" || !Number.isSafeInteger(value.seq) || value.seq < 0) return null;
  return { epoch: value.epoch, seq: value.seq };
}

function entity(value: unknown): AccountSyncEntity {
  if (!isRecord(value) || typeof value.kind !== "string" || !ACCOUNT_SYNC_ENTITY_KINDS.includes(value.kind as AccountSyncEntity["kind"]) || typeof value.id !== "string" || !("value" in value)) throw new Error("The account snapshot contains an invalid entity.");
  return { kind: value.kind as AccountSyncEntity["kind"], id: value.id, value: json(value.kind === "category" && isRecord(value.value) ? { description: null, ...value.value } : value.value) };
}
function isPortabilitySnapshot(value: unknown): value is PortabilitySnapshot {
  return isRecord(value) && isRecord(value.profile) && typeof value.profile.timezone === "string" && Array.isArray(value.categories) && Array.isArray(value.graphs) && Array.isArray(value.occurrences);
}
