import { afterEach, describe, expect, it, vi } from "vitest";

import * as monitoring from "@/lib/monitoring/privacy-safe-events";
import {
  ACCOUNT_SYNC_PURGE_MAX_BATCHES,
  AccountSyncPurgeNotInstalledError,
  purgeAccountSyncTombstones,
  runAccountSyncMaintenance,
} from "@/lib/services/account-sync-maintenance.service";

vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: () => ({}) }));

/** Ticket 410 (§2.3): the daily route purges change-index tombstones older than 90 days. */
function rpcClient(results: Array<number | Error | { code: string; message: string }>) {
  const signals: AbortSignal[] = [];
  const rpc = vi.fn((name: string, args: Record<string, unknown>) => {
    void name; void args;
    const next = results.shift() ?? 0;
    const reply = typeof next === "number" ? { data: next, error: null } : { data: null, error: next };
    // The Supabase RPC builder: abortSignal() returns the same awaitable request.
    const request = {
      abortSignal: (signal: AbortSignal) => { signals.push(signal); return request; },
      then: (resolve: (value: typeof reply) => unknown, reject?: (reason: unknown) => unknown) => Promise.resolve(reply).then(resolve, reject),
    };
    return request;
  });
  return { client: { rpc } as never, rpc, signals };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("account sync tombstone purge", () => {
  it("calls the purge in batches of 100 accounts until it returns 0", async () => {
    const { client, rpc } = rpcClient([40, 12, 0, 99]);
    await expect(purgeAccountSyncTombstones(client, new AbortController().signal)).resolves.toBe(52);
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenCalledWith("purge_account_sync_tombstones", { p_max_users: 100 });
  });

  it("passes the deadline's signal to every purge request, so a stalled call is cancelled", async () => {
    const { client, signals } = rpcClient([3, 0]);
    const controller = new AbortController();
    await purgeAccountSyncTombstones(client, controller.signal);
    expect(signals).toEqual([controller.signal, controller.signal]);
  });

  it("stops after the batch limit even when rows remain", async () => {
    const { client, rpc } = rpcClient(Array.from({ length: ACCOUNT_SYNC_PURGE_MAX_BATCHES + 5 }, () => 1));
    await expect(purgeAccountSyncTombstones(client, new AbortController().signal)).resolves.toBe(ACCOUNT_SYNC_PURGE_MAX_BATCHES);
    expect(rpc).toHaveBeenCalledTimes(ACCOUNT_SYNC_PURGE_MAX_BATCHES);
  });

  it("stops when the deadline aborts and surfaces database errors", async () => {
    const controller = new AbortController();
    controller.abort();
    const aborted = rpcClient([5]);
    await expect(purgeAccountSyncTombstones(aborted.client, controller.signal)).rejects.toThrow();
    expect(aborted.rpc).not.toHaveBeenCalled();
    const failing = rpcClient([new Error("private database detail")]);
    await expect(purgeAccountSyncTombstones(failing.client, new AbortController().signal)).rejects.toThrow();
  });

  it("a purge function missing from the database (PGRST202) is reported as not installed, not as a failure", async () => {
    const missing = rpcClient([{ code: "PGRST202", message: "Could not find the function public.purge_account_sync_tombstones" }]);
    await expect(purgeAccountSyncTombstones(missing.client, new AbortController().signal)).rejects.toBeInstanceOf(AccountSyncPurgeNotInstalledError);
    // After a batch has run, the same code is a real failure.
    const later = rpcClient([4, { code: "PGRST202", message: "gone" }]);
    await expect(purgeAccountSyncTombstones(later.client, new AbortController().signal)).rejects.not.toBeInstanceOf(AccountSyncPurgeNotInstalledError);
    const events = vi.spyOn(monitoring, "reportMonitoringEvent").mockImplementation(() => {});
    await runAccountSyncMaintenance(async () => { throw new AccountSyncPurgeNotInstalledError(); });
    expect(events).toHaveBeenCalledTimes(1);
    expect(events).toHaveBeenCalledWith({ name: "account_sync_maintenance_skipped", context: { reason: "not_installed" } });
  });

  it("reports the purged count, or a failure without detail, and never throws", async () => {
    const events = vi.spyOn(monitoring, "reportMonitoringEvent").mockImplementation(() => {});
    await runAccountSyncMaintenance(async () => 7);
    expect(events).toHaveBeenCalledWith({ name: "account_sync_maintenance_completed", context: { tombstones_deleted: 7 } });
    await runAccountSyncMaintenance(async () => { throw new Error("private database detail"); });
    expect(events).toHaveBeenLastCalledWith({ name: "account_sync_maintenance_failed", severity: "error", context: { outcome: "unknown" } });
    events.mockImplementation(() => { throw new Error("sink down"); });
    await expect(runAccountSyncMaintenance(async () => { throw new Error("again"); })).resolves.toBeUndefined();
  });
});
