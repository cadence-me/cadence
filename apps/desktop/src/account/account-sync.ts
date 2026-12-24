import { invoke } from "@tauri-apps/api/core";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountSyncConflictDecision, AccountSyncPlan } from "@cadence/core/resolvers/account-sync.resolver";
import * as runtime from "@cadence/local-runtime/account-sync";
import type { AccountSyncReadOperations, AccountSyncInputs, SynchronizeAccountOptions } from "@cadence/local-runtime/account-sync";
import type {
  AccountStorePort, AccountHttpPort, AccountSyncContext, AccountSyncDeltaContext, AccountSyncDeltaStorePort, AccountSyncPorts, AccountSyncStoreCopies,
  AccountSyncStoreKey, AccountSyncStoreLookup, Cancellation, DayNoteCheckpoint, LogPort,
} from "@cadence/local-runtime/ports";
import type { SyncJournalEntry, SyncJournalPort } from "@cadence/local-runtime/sync-journal";
import type { SyncStatus } from "@cadence/local-runtime/sync-loop";
import { finishAccountSync, localCommand } from "../local-store";
import { macClock, macCrypto } from "../local-runtime-ports";

// Ticket 408: the account sync round lives in the local runtime (`packages/local-runtime`). This
// file builds Cadence for Mac's ports (Tauri `invoke` for the SQLite store, the Supabase client
// for the account) and keeps the entry points the app and the simulator call.

export {
  lostReplyBaseline, normalizeAccountSyncBaseline, portabilityEntities, everyKindReachesThePlanner, localAccountSyncEntity, localProfileEntity,
} from "@cadence/local-runtime/account-sync";
export type { AccountSyncInputs, AccountSyncReadOperations, HostedEnvelope, SynchronizeAccountOptions } from "@cadence/local-runtime/account-sync";

// Ticket 414: the Mac's store keeps the journal (`account_sync_journal`, SQLite migration 0034),
// so an entry survives a quit or a crash and recovery finishes the local apply from it
// (`durable: true`). The store deletes the entry when it records the result
// (`auth_finish_sync_journal` or baseline-only completion) and on Disconnect.
export const macSyncJournal: SyncJournalPort = {
  durable: true,
  read: async () => (await invoke<SyncJournalEntry | null>("auth_read_sync_journal")) ?? null,
  write: async (entry) => { await invoke("auth_write_sync_journal", { entry }); },
  clear: async (idempotencyKey) => { await invoke("auth_clear_sync_journal", { idempotencyKey }); },
  // Nothing to drop here: Disconnect deletes the entry in the store, and a restart must keep it.
  forget: () => undefined,
};

/** Kept for its callers (Disconnect, a deleted account, the simulator's restart); the store owns the entry now. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the signature callers use.
export function forgetPendingAccountSyncApply(_client: SupabaseClient) { macSyncJournal.forget(); }

// Ticket 410: the delta round's store commands (SQLite 0035, `src-tauri/src/sync_delta.rs`), one
// transaction each. Arguments are camelCase, as Tauri maps them to the commands' snake_case.
export const macSyncDeltaStore: AccountSyncDeltaStorePort = {
  readSyncDeltaContext: async ({ profileId }) => (await invoke<AccountSyncDeltaContext | null>("auth_read_sync_delta_context", { profileId })) ?? null,
  syncLookups: ({ profileId, lookups }) => invoke<{ answers: { lookup: AccountSyncStoreLookup; rows: AccountSyncStoreCopies[] }[] }>("auth_sync_lookups", { profileId, lookups }),
  readSyncRows: ({ profileId, keys, sinceMark }) => invoke<{ logMark: number; rows: AccountSyncStoreCopies[]; newLogKeys: AccountSyncStoreKey[] }>("auth_read_sync_rows", { profileId, keys, sinceMark }),
  applyAccountSyncDelta: async (input) => { await invoke("auth_apply_account_sync_delta", input); },
  advanceSyncCursor: async (input) => { await invoke("auth_advance_sync_cursor", input); },
  recordSyncLostReply: async (input) => { await invoke("auth_record_sync_lost_reply", input); },
  readSyncBaselineHashes: ({ profileId }) => invoke("auth_read_sync_baseline_hashes", { profileId }),
  appendSyncLog: async (input) => { await invoke("auth_append_sync_log", input); },
  recordSyncCheck: async (input) => { await invoke("auth_record_sync_check", input); },
};

export function macAccountStore(): AccountStorePort {
  return {
    readAccountSyncContext: () => invoke<AccountSyncContext | null>("auth_account_sync_context"),
    readImportSnapshot: (profileId) => localCommand("readImportSnapshot", { profileId }),
    validateAccountSyncSnapshot: async (entities) => { await localCommand("validateAccountSyncSnapshot", { entities }); },
    readDayNoteCheckpoints: (hostedUserId) => invoke<DayNoteCheckpoint[]>("auth_read_day_note_checkpoints", { hostedUserId }),
    stageDayNoteCheckpoint: async (input) => { await invoke("auth_stage_day_note_checkpoint", input); },
    applyAccountSync: async ({ profileId, writes }) => { await localCommand("applyAccountSync", { profileId, writes }); },
    completeAccountSync: async (input) => { await invoke("auth_complete_account_sync", input); },
    finishAccountSync,
    journal: macSyncJournal,
    delta: macSyncDeltaStore,
  };
}

// Supabase drops a revoked session after its refresh fails, so the next request runs
// unauthenticated and PostgREST answers 401. Keep that status so the failure reads as
// "revoked" (Reconnect account) instead of a raw permission error.
function withSessionStatus<T extends object>(error: T, status: number): T {
  return status === 401 ? Object.assign(error, { status }) : error;
}

function abortSignal(cancellation: Cancellation): AbortSignal {
  const controller = new AbortController();
  cancellation.onCancel(() => controller.abort());
  return controller.signal;
}

/** The client is read only inside each call: building the ports touches nothing. */
export function macAccountHttp(client: SupabaseClient): AccountHttpPort {
  return {
    async readAccountSyncSnapshot({ contract, cancellation }) {
      const { data, error, status } = await client.rpc("read_account_sync_snapshot", { contract }).abortSignal(abortSignal(cancellation));
      if (error) throw withSessionStatus(error, status);
      return data;
    },
    async applyAccountSyncPlan(syncPayload) {
      const applied = await client.rpc("apply_account_sync_plan", { sync_payload: syncPayload });
      if (applied.error) throw withSessionStatus(applied.error, applied.status);
      return applied.data;
    },
    async readApplyReceipt({ userId, idempotencyKey, withCreatedAt, cancellation }) {
      if (withCreatedAt) {
        // The day-note receipt read, as before Ticket 408: its error is thrown as it came.
        let query = client.from("account_sync_apply_receipts").select("result_fingerprint, created_at")
          .eq("user_id", userId).eq("idempotency_key", idempotencyKey);
        if (cancellation) query = query.abortSignal(abortSignal(cancellation));
        const { data, error } = await query.maybeSingle();
        if (error) throw error;
        return data ?? null;
      }
      const { data, error, status } = await client.from("account_sync_apply_receipts").select("result_fingerprint")
        .eq("user_id", userId).eq("idempotency_key", idempotencyKey).maybeSingle();
      if (error) throw withSessionStatus(error, status);
      return data ?? null;
    },
    authErrorCode: async () => (await client.auth.getUser()).error?.code,
    // Ticket 410: the change feed and the hosted digest (contract 15), with the snapshot read's
    // cancellation and session handling. PostgREST's PGRST202 (no such function) reaches the
    // runtime as it came, which then runs full.
    async readChanges({ contract, epoch, after, maxRows, cancellation }) {
      const { data, error, status } = await client.rpc("read_account_sync_changes", { p_contract: contract, p_epoch: epoch, p_after: after, ...(maxRows === undefined ? {} : { p_max_rows: maxRows }) })
        .abortSignal(abortSignal(cancellation));
      if (error) throw withSessionStatus(error, status);
      return data;
    },
    async readDigest({ contract, cancellation }) {
      const { data, error, status } = await client.rpc("read_account_sync_digest", { p_contract: contract }).abortSignal(abortSignal(cancellation));
      if (error) throw withSessionStatus(error, status);
      return data;
    },
  };
}

/** Ticket 410: how many automatic syncs ran as delta rounds and why the others ran full, since launch. Never shown to a person. */
const roundTally = new Map<string, number>();
export function accountSyncRoundTally(): ReadonlyMap<string, number> { return roundTally; }

/**
 * The runtime's log events. `account_sync_round` is counted; with CADENCE_SYNC_ROUND_LOG=1 in a
 * test run (the sync simulator), every event is also written to the console. A build never prints.
 */
export const macAccountSyncLog: LogPort = {
  info(event, detail) {
    if (event === "account_sync_round") {
      const key = detail?.mode === "delta" ? `delta:${String(detail.state)}` : `full:${String(detail?.reason)}`;
      roundTally.set(key, (roundTally.get(key) ?? 0) + 1);
    }
    const env = import.meta.env as unknown as Record<string, unknown> | undefined;
    if (env?.DEV && env.CADENCE_SYNC_ROUND_LOG === "1") console.info(`[account-sync] ${event} ${JSON.stringify(detail ?? {})}`);
  },
};

/** Cadence for Mac's ports for one account client. */
export function macAccountSyncPorts(client: SupabaseClient, now?: () => string): AccountSyncPorts {
  return { store: macAccountStore(), http: macAccountHttp(client), clock: macClock(now), crypto: macCrypto, log: macAccountSyncLog };
}

export function readAccountSyncInputs(profileId: string, client: SupabaseClient, operations: Partial<AccountSyncReadOperations> = {}): Promise<AccountSyncInputs> {
  return runtime.readAccountSyncInputs(macAccountSyncPorts(client), profileId, operations);
}

export function dayNoteRecovery(client: SupabaseClient, hostedUserId: string, checkpoints?: DayNoteCheckpoint[]) {
  return runtime.dayNoteRecovery(macAccountSyncPorts(client), hostedUserId, checkpoints);
}

export function recoverLostAccountSyncApply(client: SupabaseClient, now: () => string = () => new Date().toISOString()): Promise<boolean> {
  return runtime.recoverSyncJournal(macAccountSyncPorts(client, now));
}

export function readHostedAccountSyncEnvelope(client: SupabaseClient) {
  return runtime.readHostedAccountSyncEnvelope(macAccountSyncPorts(client));
}

export function planAccountSync(profileId: string, client: SupabaseClient, operations?: Partial<AccountSyncReadOperations>) {
  return runtime.planAccountSync(macAccountSyncPorts(client), profileId, operations);
}

export function applyHostedAccountSync(client: SupabaseClient, inputs: AccountSyncInputs, plan: AccountSyncPlan, attemptedAt = new Date().toISOString()) {
  return runtime.applyHostedAccountSync(macAccountSyncPorts(client), inputs, plan, attemptedAt);
}

export function synchronizeAccount(profileId: string, client: SupabaseClient, now = () => new Date().toISOString(), options: SynchronizeAccountOptions = {}): Promise<SyncStatus> {
  return runtime.synchronizeAccount(macAccountSyncPorts(client, now), profileId, options);
}

export function synchronizeReviewedAccount(profileId: string, client: SupabaseClient, reviewed: AccountSyncInputs,
  decisions: readonly AccountSyncConflictDecision[], now = () => new Date().toISOString()): Promise<SyncStatus> {
  return runtime.synchronizeReviewedAccount(macAccountSyncPorts(client, now), profileId, reviewed, decisions);
}
