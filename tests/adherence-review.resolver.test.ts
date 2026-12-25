import { describe, expect, it } from "vitest";
import { resolveAdherenceReviewRange, resolveAdherenceReviewRows } from "@cadence/core/resolvers/adherence-review.resolver";

const range = (request: Parameters<typeof resolveAdherenceReviewRange>[0]) => resolveAdherenceReviewRange(request, "2026-11-25", 366);

describe("adherence review range", () => {
  it("counts days back from today, today included, seven by default", () => {
    expect(range({})).toEqual({ ok: true, range: { start_local_date: "2026-11-19", end_local_date: "2026-11-25", days: 7 } });
    expect(range({ days: 30 })).toMatchObject({ range: { start_local_date: "2026-10-27", days: 30 } });
    expect(range({ days: 1 })).toMatchObject({ range: { start_local_date: "2026-11-25" } });
  });

  it("takes explicit dates up to the limit", () => {
    expect(range({ start_local_date: "2025-11-25", end_local_date: "2026-11-25" })).toEqual({ ok: true, range: { start_local_date: "2025-11-25", end_local_date: "2026-11-25", days: null } });
    expect(range({ start_local_date: "2026-11-01", end_local_date: "2026-11-01" })).toMatchObject({ ok: true });
  });

  it.each([
    [{ start_local_date: "2025-11-24", end_local_date: "2026-11-25" }, "end_local_date"],
    [{ start_local_date: "2026-11-02", end_local_date: "2026-11-01" }, "end_local_date"],
    [{ start_local_date: "2026-11-02" }, "end_local_date"],
    [{ end_local_date: "2026-11-02" }, "start_local_date"],
    [{ days: 7, start_local_date: "2026-11-01", end_local_date: "2026-11-02" }, "days"],
  ])("refuses %j", (request, field) => {
    expect(range(request)).toMatchObject({ ok: false, field });
  });
});

describe("adherence review rows", () => {
  const row = (behavior_title: string, completed: number, not_completed: number, unresolved = 0) => ({ behavior_title, completed, not_completed, unresolved });
  it("lists most resolved first, then by title, and leaves out Behaviors with nothing scheduled", () => {
    expect(resolveAdherenceReviewRows([row("Never", 0, 0), row("Walk", 3, 1), row("Open", 0, 0, 2), row("Read", 1, 3), row("Gym", 6, 0)]).map((entry) => entry.behavior_title))
      .toEqual(["Gym", "Read", "Walk", "Open"]);
  });
});
