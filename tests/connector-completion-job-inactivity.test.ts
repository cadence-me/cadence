import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it, vi } from "vitest";
import {
  processConnectorCompletions,
  type CompletionJobAccountPort,
} from "@/lib/services/connector-completion-job.service";

const NOW = Temporal.Instant.from("2026-11-10T15:00:00Z");

describe("connector completion job inactivity cutoff", () => {
  it("pauses a newly inactive unlinked account before polling its workout provider", async () => {
    const syncUnlinkedLedger = vi.fn(async () => ({ failed: false }));
    const schedules: Array<Parameters<CompletionJobAccountPort["writeSchedule"]>[0]> = [];
    const port: CompletionJobAccountPort = {
      reconcile: async () => ({
        status: "no_links",
        source: "hevy",
        counts: {
          completed: 0,
          attached: 0,
          removed: 0,
          reverted: 0,
          skipped: 0,
          refused: 0,
          deferred: 0,
        },
        codes: [],
        lastReconciledAt: null,
      }),
      readScheduleContext: async () => ({
        timezone: "America/New_York",
        occurrences: [],
        hasEnabledLinks: false,
        checkCountDate: null,
        checkCount: 0,
        consecutiveFailures: 0,
        lastAttemptedAt: null,
        lastUserActivityAt: NOW.subtract({ hours: 22 * 24 }).toString(),
        reconnectRequired: false,
      }),
      syncUnlinkedLedger,
      writeSchedule: async (input) => {
        schedules.push(input);
      },
    };

    await processConnectorCompletions({
      env: { CADENCE_CONNECTOR_COMPLETION: "on" },
      now: () => NOW,
      selectDueAccounts: async () => [{ userId: "user-a", source: "hevy", nextCheckAt: NOW.toString() }],
      openAccount: () => port,
    });

    expect(schedules).toEqual([expect.objectContaining({ nextCheckAt: null, pausedForInactivity: true })]);
    expect(syncUnlinkedLedger).not.toHaveBeenCalled();
  });
});
