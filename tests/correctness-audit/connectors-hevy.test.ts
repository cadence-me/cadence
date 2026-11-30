import { expect, it } from "vitest";
import { readHevyLedgerBackfill, readHevyMatchChanges } from "@/lib/services/hevy-provider";

const options = {
  accountId: "test-account",
  accountDigest: "c".repeat(64),
  apiKey: "test-key",
  connectionGeneration: 1,
  clock: () => Date.parse("2026-11-29T15:00:00Z"),
};
const workout = {
  id: "workout-1",
  start_time: "2026-11-28T12:00:00Z",
  end_time: "2026-11-28T12:30:00Z",
  updated_at: "2026-11-28T13:00:00Z",
};

it("backfills a connected account with one finished Hevy workout", async () => {
  await expect(readHevyLedgerBackfill({
    ...options,
    timezone: "UTC",
    fetch: async () => Response.json({ page: 1, page_count: 1, workouts: [workout] }),
  })).resolves.toMatchObject({
    complete: true,
    activities: [{ startAt: workout.start_time, endAt: workout.end_time }],
  });
});

it("omits an older Hevy change after the newest revision moved the workout outside the reconciliation window", async () => {
  const moved = {
    ...workout,
    start_time: "2026-10-28T12:00:00Z",
    end_time: "2026-10-28T12:30:00Z",
    updated_at: "2026-11-29T09:00:00Z",
  };
  const result = await readHevyMatchChanges({
    ...options,
    since: "2026-11-28T00:00:00Z",
    range: { startLocalDate: "2026-10-30", endLocalDate: "2026-11-29", timezone: "UTC" },
    fetch: async () => Response.json({
      page: 1, page_count: 1,
      events: [{ type: "updated", workout: moved }, { type: "updated", workout }],
    }),
  });
  expect(result.activities).toEqual([]);
});
