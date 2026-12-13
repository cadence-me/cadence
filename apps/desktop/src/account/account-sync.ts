import { invoke } from "@tauri-apps/api/core";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { AccountSyncConflictDecision, AccountSyncPlan } from "@cadence/core/resolvers/account-sync.resolver";
import * as runtime from "@cadence/local-runtime/account-sync";
import type { AccountSyncReadOperations, AccountSyncInputs } from "@cadence/local-runtime/account-sync";
import type {
  AccountStorePort, AccountHttpPort, AccountSyncContext, AccountSyncPorts, Cancellation, DayNoteCheckpoint,
} from "@cadence/local-runtime/ports";
import type { SyncJournalEntry, SyncJournalPort } from "@cadence/local-runtime/sync-journal";
import type { SyncStatus } from "@cadence/local-runtime/sync-loop";
import { localCommand } from "../local-store";
import { macClock, macCrypto } from "../local-runtime-ports";

// Ticket 408: the account sync round lives in the local runtime (`packages/local-runtime`). This
// file builds Cadence for Mac's ports (Tauri `invoke` for the SQLite store, the Supabase client
// for the account) and keeps the entry points the app and the simulator call.

export { lostReplyBaseline, normalizeAccountSyncBaseline, portabilityEntities, everyKindReachesThePlanner } from "@cadence/local-runtime/account-sync";
export type { AccountSyncInputs, AccountSyncReadOperations, HostedEnvelope } from "@cadence/local-runtime/account-sync";

// Ticket 414: the Mac's store keeps the journal (`account_sync_journal`, SQLite migration 0034),
// so an entry survives a quit or a crash and recovery finishes the local apply from it
// (`durable: true`). The store deletes the entry when it records the result
// (`auth_complete_account_sync`) and on Disconnect, which an account deleted elsewhere also runs.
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

export function macAccountStore(): AccountStorePort {
  return {
    readAccountSyncContext: () => invoke<AccountSyncContext | null>("auth_account_sync_context"),
    readImportSnapshot: (profileId) => localCommand("readImportSnapshot", { profileId }),
    validateAccountSyncSnapshot: async (entities) => { await localCommand("validateAccountSyncSnapshot", { entities }); },
    readDayNoteCheckpoints: (hostedUserId) => invoke<DayNoteCheckpoint[]>("auth_read_day_note_checkpoints", { hostedUserId }),
    stageDayNoteCheckpoint: async (input) => { await invoke("auth_stage_day_note_checkpoint", input); },
    applyAccountSync: async ({ profileId, writes }) => { await localCommand("applyAccountSync", { profileId, writes }); },
    completeAccountSync: async (input) => { await invoke("auth_complete_account_sync", input); },
    journal: macSyncJournal,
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
  };
}

/** Cadence for Mac's ports for one account client. */
export function macAccountSyncPorts(client: SupabaseClient, now?: () => string): AccountSyncPorts {
  return { store: macAccountStore(), http: macAccountHttp(client), clock: macClock(now), crypto: macCrypto };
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

export function synchronizeAccount(profileId: string, client: SupabaseClient, now = () => new Date().toISOString()): Promise<SyncStatus> {
  return runtime.synchronizeAccount(macAccountSyncPorts(client, now), profileId);
}

export function synchronizeReviewedAccount(profileId: string, client: SupabaseClient, reviewed: AccountSyncInputs,
  decisions: readonly AccountSyncConflictDecision[], now = () => new Date().toISOString()): Promise<SyncStatus> {
  return runtime.synchronizeReviewedAccount(macAccountSyncPorts(client, now), profileId, reviewed, decisions);
}
