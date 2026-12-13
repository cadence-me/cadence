import { afterEach, describe, expect, it, vi } from "vitest";

import * as monitoring from "@/lib/monitoring/privacy-safe-events";
import {
  ACCOUNT_SYNC_PURGE_MAX_BATCHES,
  purgeAccountSyncTombstones,
  runAccountSyncMaintenance,
} from "@/lib/services/account-sync-maintenance.service";

vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: () => ({}) }));

/** Ticket 410 (§2.3): the daily route purges change-index tombstones older than 90 days. */
function rpcClient(results: Array<number | Error>) {
  const rpc = vi.fn(async (name: string, args: Record<string, unknown>) => {
    void name; void args;
    const next = results.shift() ?? 0;
    return next instanceof Error ? { data: null, error: next } : { data: next, error: null };
  });
  return { client: { rpc } as never, rpc };
}

afterEach(() => { vi.restoreAllMocks(); });

describe("account sync tombstone purge", () => {
  it("calls the purge in batches of 100 accounts until it returns 0", async () => {
    const { client, rpc } = rpcClient([40, 12, 0, 99]);
    await expect(purgeAccountSyncTombstones(client, new AbortController().signal)).resolves.toBe(52);
    expect(rpc).toHaveBeenCalledTimes(3);
    expect(rpc).toHaveBeenCalledWith("purge_account_sync_tombstones", { p_max_users: 100 });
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
