import { expect, it } from "vitest";
import { applyBehaviorLogPeriods } from "@cadence/core/services/behaviorlog-period.service";
import { memoryPeriodStore, period, periodReview, reviewFiles } from "../helpers/period-portability-fixture";

it("restores the oldest matching Period when its timestamp has no fractional seconds", async () => {
  const oldest = period({ created_at: "2026-06-01T12:00:00Z", updated_at: "2026-06-01T12:00:00Z", note: "First" });
  const newest = period({ id: "70000000-0000-4000-8000-000000000002",
    created_at: "2026-06-01T12:00:00.5Z", updated_at: "2026-06-01T12:00:00.5Z", note: "Second" });
  const { store, rows } = memoryPeriodStore([oldest, newest]);
  const files = reviewFiles([periodReview({}, { note: "Restored" })]);

  expect(await applyBehaviorLogPeriods(store, files, "restore")).toMatchObject({ notesSet: 1, failed: 0 });
  expect(rows.map(({ id, note }) => [id, note])).toEqual([
    [oldest.id, "Restored"],
    [newest.id, "Second"],
  ]);
});
