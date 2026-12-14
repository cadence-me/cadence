import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { reportMonitoringEvent } from "@/lib/monitoring/privacy-safe-events";
import { createServiceRoleClient } from "@/lib/supabase/admin";

/** Accounts per purge call; the database refuses more than 1,000. */
export const ACCOUNT_SYNC_PURGE_BATCH_USERS = 100;
/** Calls per daily run: what is left waits for the next run. */
export const ACCOUNT_SYNC_PURGE_MAX_BATCHES = 50;
export const ACCOUNT_SYNC_MAINTENANCE_TIMEOUT_MS = 8000;

/**
 * The purge function is not on this database yet (PostgREST PGRST202): the web code ships
 * before the owner pushes the Ticket 410 migrations. Not a failure: nothing to purge.
 */
export class AccountSyncPurgeNotInstalledError extends Error {
  constructor() {
    super("The account sync tombstone purge is not installed.");
    this.name = "AccountSyncPurgeNotInstalledError";
  }
}


/**
 * Ticket 410 (docs/plans/2026-12-10-incremental-delta-sync.md §2.3): deletes change-index
 * tombstones older than 90 days, a batch of accounts at a time, until a call purges nothing.
 * Each call raises the purged accounts' floors, so a device whose cursor is below a floor
 * does one full round. Returns the number of tombstones deleted.
 */
export async function purgeAccountSyncTombstones(client: AppSupabaseClient, signal: AbortSignal): Promise<number> {
  let deleted = 0;
  for (let batch = 0; batch < ACCOUNT_SYNC_PURGE_MAX_BATCHES; batch += 1) {
    signal.throwIfAborted();
    // The signal also cancels a call in flight, so a purge waiting on a lock cannot hold the
    // occurrence sync response past the deadline.
    const { data, error } = await client
      .rpc("purge_account_sync_tombstones", { p_max_users: ACCOUNT_SYNC_PURGE_BATCH_USERS })
      .abortSignal(signal);
    if (error && batch === 0 && error.code === "PGRST202") throw new AccountSyncPurgeNotInstalledError();
    if (error) throw new Error("The account sync tombstone purge failed.");
    const purged = typeof data === "number" && Number.isSafeInteger(data) && data >= 0 ? data : 0;
    if (purged === 0) break;
    deleted += purged;
  }
  return deleted;
}

/** Runs with the daily occurrence sync cron. Never throws: a failure is reported without detail. */
export async function runAccountSyncMaintenance(
  purge: (signal: AbortSignal) => Promise<number> = (signal) => purgeAccountSyncTombstones(createServiceRoleClient(), signal),
): Promise<void> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), ACCOUNT_SYNC_MAINTENANCE_TIMEOUT_MS);
  try {
    const deleted = await purge(controller.signal);
    reportMonitoringEvent({ name: "account_sync_maintenance_completed", context: { tombstones_deleted: deleted } });
  } catch (error) {
    try {
      if (error instanceof AccountSyncPurgeNotInstalledError) {
        reportMonitoringEvent({ name: "account_sync_maintenance_skipped", context: { reason: "not_installed" } });
        return;
      }
      reportMonitoringEvent({
        name: controller.signal.aborted ? "account_sync_maintenance_timed_out" : "account_sync_maintenance_failed",
        severity: "error",
        context: { outcome: "unknown" },
      });
    } catch {
      // A failed monitoring sink must not fail the cron.
    }
  } finally {
    clearTimeout(deadline);
  }
}
