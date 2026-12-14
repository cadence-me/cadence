import { afterEach, beforeEach, describe, expect, it, test, vi } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import type { Reminder } from "../apps/desktop/src/native-spike";

const native = vi.hoisted(() => ({ invoke: vi.fn(), isTauri: vi.fn(() => false) }));
const invoke = native.invoke;
vi.mock("@tauri-apps/api/core", () => native);
import { cancelProbes, scheduleProbe } from "../apps/desktop/src/native-spike";
import { runNativeCoverageProbe } from "../apps/desktop/src/native-coverage-probe";
import { readMacForegroundLocation, readMacLocationPermission } from "../apps/desktop/src/foreground-location";

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetAllMocks(); native.isTauri.mockReturnValue(false); });

describe("native probes", () => {
  test("native probes validate input and replace stable IDs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-30T12:00:00.000Z"));
    for (const [count, delay] of [[0, 30], [4097, 30], [1.5, 30], [1, NaN], [1, 9], [1, 2592001]]) {
      await expect(scheduleProbe(count, delay)).rejects.toThrow();
    }
    expect(invoke).not.toHaveBeenCalled();
    invoke.mockResolvedValue({ pending: [] });
    await scheduleProbe(2, 30);
    const request = invoke.mock.calls[0][1].request;
    expect(request.reminders.map(({ id, fireAt }: { id: string; fireAt: string }) => ({ id, fireAt }))).toEqual([
      { id: "cadence-spike.1", fireAt: "2026-08-30T12:00:30.000Z" },
      { id: "cadence-spike.2", fireAt: "2026-08-30T12:00:30.000Z" },
    ]);
    await scheduleProbe(2, 30);
    expect(invoke.mock.calls[1][1]).toEqual(invoke.mock.calls[0][1]);
  });

  test("cancellation includes only probe IDs, deduplicates overlaps, and preserves read failures", async () => {
    for (const [pending, delivered, ids] of [
      [["cadence-spike.1", "cadence-spike.2"], ["cadence-spike.2", "cadence-spike.3"], ["cadence-spike.1", "cadence-spike.2", "cadence-spike.3"]],
      [[], ["cadence-spike.delivered-only"], ["cadence-spike.delivered-only"]],
      [["cadence.local.00000000-0000-4000-a000-000000000010", "cadence-spike.1"],
        ["cadence-spike.1", "cadence-spike.delivered-only", "cadence.local.00000000-0000-4000-a000-000000000020"],
        ["cadence-spike.1", "cadence-spike.delivered-only"]],
      [["cadence.local.00000000-0000-4000-a000-000000000010"],
        ["cadence.local.00000000-0000-4000-a000-000000000020"], []],
      [[], [], []],
    ]) {
      invoke.mockReset();
      invoke.mockResolvedValueOnce({ pending: pending.map((id) => ({ id })) });
      invoke.mockResolvedValueOnce({ delivered: delivered.map((id) => ({ id })) });
      invoke.mockResolvedValueOnce({ pending: [] });
      await expect(cancelProbes()).resolves.toEqual({ pending: [] });
      expect(invoke).toHaveBeenNthCalledWith(1, "native_notifications", { request: { operation: "pending" } });
      expect(invoke).toHaveBeenNthCalledWith(2, "native_notifications", { request: { operation: "delivered" } });
      expect(invoke).toHaveBeenLastCalledWith("native_notifications", { request: { operation: "cancel", ids } });
    }

    invoke.mockReset();
    invoke.mockResolvedValueOnce({ pending: [{ id: "cadence-spike.1" }] });
    invoke.mockRejectedValueOnce(new Error("Delivered notification lookup failed."));
    await expect(cancelProbes()).rejects.toThrow("Delivered notification lookup failed.");
    expect(invoke).toHaveBeenCalledTimes(2);
  });
});

describe("native coverage probe", () => {
  test("capacity probes preserve pending product reminders and refuse to schedule", async () => {
    const now = Temporal.Instant.from("2026-08-30T12:00:00Z");
    const pending = [{ id: "cadence.local.00000000-0000-4000-a000-000000000010",
      title: "Product reminder", body: "Keep this reminder", fireAt: now.add({ hours: 1 }).toString() }];
    invoke.mockImplementation(async (_command, { request }) => request.operation === "delivered"
      ? { delivered: [] } : { pending, errors: [] });

    await expect(runNativeCoverageProbe(4, now)).rejects.toThrow("product reminders");
    expect(invoke.mock.calls.filter(([, { request }]) => request.operation === "schedule")).toHaveLength(0);
    expect(invoke).toHaveBeenCalledWith("native_notifications", { request: { operation: "cancel", ids: [] } });
  });

  test("capacity probes refuse to schedule when cleanup readback is unavailable", async () => {
    invoke.mockImplementation(async (_command, { request }) => request.operation === "delivered"
      ? { delivered: [] } : {});
    await expect(runNativeCoverageProbe(4)).rejects.toThrow("pending notification readback failed");
    expect(invoke.mock.calls.filter(([, { request }]) => request.operation === "schedule")).toHaveLength(0);
  });

  test("coverage repair replaces arbitrary OS survivors with the nearest requests and reports the shorter horizon", async () => {
    const pending = new Map<string, Reminder>();
    invoke.mockImplementation(async (_command, { request }) => {
      if (request.operation === "delivered") return { delivered: [] };
      if (request.operation === "cancel") {
        for (const id of request.ids) pending.delete(id);
      }
      if (request.operation === "schedule") {
        for (const reminder of request.reminders) {
          pending.set(reminder.id, reminder);
          // Simulate an OS that silently evicts earlier requests at its local limit.
          while (pending.size > 2) pending.delete(pending.keys().next().value!);
        }
      }
      return { pending: [...pending.values()], errors: [] };
    });

    const result = await runNativeCoverageProbe(4, Temporal.Instant.from("2026-08-30T12:00:00Z"));
    expect([...pending.keys()]).toEqual(["cadence-spike.1", "cadence-spike.2"]);
    expect(result.coverage).toEqual({
      status: "limited", expectedCount: 4, scheduledCount: 2,
      scheduledThrough: "2026-08-31T12:01:00Z",
      firstUnscheduledAt: "2026-08-31T12:02:00Z",
      missingIds: ["cadence-spike.3", "cadence-spike.4"],
    });
    expect(invoke.mock.calls.filter(([, { request }]) => request.operation === "schedule")).toHaveLength(2);
  });

  test("unknown readback and scheduling errors never become a successful capacity result", async () => {
    for (const result of [{}, { pending: [], errors: [{ id: "cadence-spike.1", error: "Scheduling timed out" }] }]) {
      invoke.mockReset();
      invoke.mockImplementation(async (_command, { request }) => {
        if (request.operation === "delivered") return { delivered: [] };
        if (request.operation === "schedule") return result;
        return { pending: [] };
      });
      await expect(runNativeCoverageProbe(2)).rejects.toThrow();
      expect(invoke.mock.calls.filter(([, { request }]) => request.operation === "schedule")).toHaveLength(1);
    }
  });
});

describe("location permission bridge", () => {
  beforeEach(() => { native.isTauri.mockReturnValue(true); });
  it.each(["granted", "prompt", "denied", "unavailable"] as const)("reads %s through the status-only command", async (state) => {
    native.invoke.mockResolvedValue(state);
    await expect(readMacLocationPermission()).resolves.toBe(state);
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith("location_permission");
  });

  it.each([null, 3, { state: "available", latitude: 1, longitude: 1 }, "unknown"])("does not infer a grant from an invalid native response %j", async (response) => {
    native.invoke.mockResolvedValue(response);
    await expect(readMacLocationPermission()).resolves.toBe("unavailable");
  });

  it("keeps missing or rejected bridges unavailable", async () => {
    native.isTauri.mockReturnValue(false);
    await expect(readMacLocationPermission()).resolves.toBe("unavailable");
    expect(native.invoke).not.toHaveBeenCalled();
    native.isTauri.mockReturnValue(true);
    native.invoke.mockRejectedValue(new Error("not registered"));
    await expect(readMacLocationPermission()).resolves.toBe("unavailable");
  });

  it("retains coordinate reads without prompting for Timeline travel", async () => {
    vi.stubGlobal("document", { hidden: false });
    const sample = { state: "available", latitude: 1, longitude: 1, accuracyMeters: 10, sampledAt: Date.now() };
    native.invoke.mockResolvedValue(sample);
    await expect(readMacForegroundLocation(false)).resolves.toEqual(sample);
    expect(native.invoke).toHaveBeenCalledExactlyOnceWith("foreground_location", { requestPermission: false });
  });
});
