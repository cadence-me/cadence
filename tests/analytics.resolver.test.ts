import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import {
  ANALYTICS_DEFAULT_RANGE_DAYS,
  normalizeAnalyticsRangeDays,
  resolveAnalytics,
  resolveAnalyticsDateRange,
} from "../lib/resolvers/analytics.resolver";
import { planOccurrenceGeneration } from "../lib/resolvers/occurrence.resolver";
import type { AnalyticsOccurrenceInput } from "../lib/types/analytics";
import { DEFAULT_TIMEZONE } from "../lib/types/recurrence";
import type { TimeSession } from "../lib/types/time-tracking";

const NOW = Temporal.Instant.from("2026-06-08T16:00:00Z");
type Status = AnalyticsOccurrenceInput["status"];

function occurrence(
  overrides: Partial<AnalyticsOccurrenceInput> & Pick<AnalyticsOccurrenceInput, "id">,
): AnalyticsOccurrenceInput {
  return {
    behaviorId: "behavior-a",
    behaviorTitle: "Brush teeth",
    behaviorActive: true,
    behaviorCreatedAt: "2026-06-01T13:00:00Z",
    categoryName: "Grooming",
    scheduledFor: "2026-06-08T13:00:00Z",
    scheduledTimeLabel: "9:00 AM",
    localDate: "2026-06-08",
    status: "completed",
    note: "",
    timezone: DEFAULT_TIMEZONE,
    ...overrides,
  };
}

/** An Occurrence on `localDate` at `time` UTC (13:00 by default). */
const on = (id: string, localDate: string, status: Status, extra: Partial<AnalyticsOccurrenceInput> = {}, time = "13:00") =>
  occurrence({ id, status, localDate, scheduledFor: `${localDate}T${time}:00Z`, ...extra });

function timeSession(overrides: Partial<TimeSession> = {}): TimeSession {
  return {
    id: "time-session-1",
    userId: "user-1",
    occurrenceId: "occurrence-1",
    behaviorId: "brush",
    startedAt: "2026-06-08T13:00:00Z",
    stoppedAt: "2026-06-08T13:01:00Z",
    ...overrides,
  };
}

const sessionOf = (id: string, occurrenceId: string, startedAt: string, stoppedAt: string | null) =>
  timeSession({ id, occurrenceId, startedAt, stoppedAt });

type AnalyticsInput = Parameters<typeof resolveAnalytics>[0];
const analyze = (input: Omit<AnalyticsInput, "now" | "timezone"> & Partial<AnalyticsInput>) =>
  resolveAnalytics({ now: NOW, timezone: DEFAULT_TIMEZONE, ...input });
const summaryOf = (view: ReturnType<typeof resolveAnalytics>, behaviorId: string) =>
  view.behaviorSummaries.find((summary) => summary.behaviorId === behaviorId);

describe("resolveAnalyticsDateRange", () => {
  it("defaults to the last 30 local days ending today", () => {
    expect(resolveAnalyticsDateRange({ now: NOW, timezone: DEFAULT_TIMEZONE })).toEqual({
      timezone: DEFAULT_TIMEZONE,
      rangeDays: ANALYTICS_DEFAULT_RANGE_DAYS,
      startLocalDate: "2026-05-10",
      endLocalDate: "2026-06-08",
    });
  });

  it.each([[7, 7], [30, 30], [90, 90], [14, 30], [Number.NaN, 30]])("accepts only the documented range options (%s)", (input, expected) => {
    expect(normalizeAnalyticsRangeDays(input)).toBe(expected);
  });
});

describe("resolveAnalytics", () => {
  it("averages stopped timing totals once per occurrence and exposes selected-day timing", () => {
    const brush = { behaviorId: "brush" };
    const analytics = analyze({
      rangeDays: 7,
      selectedBehaviorId: "brush",
      selectedDayLocalDate: "2026-06-08",
      occurrences: [
        on("brush-timed-one", "2026-06-08", "completed", brush),
        on("brush-timed-two", "2026-06-07", "completed", brush),
        on("brush-running-only", "2026-06-06", "completed", brush),
        on("brush-outside-range", "2026-06-01", "completed", brush),
      ],
      timeSessions: [
        sessionOf("one-a", "brush-timed-one", "2026-06-08T13:00:00Z", "2026-06-08T13:01:00Z"),
        sessionOf("one-b", "brush-timed-one", "2026-06-08T13:02:00Z", "2026-06-08T13:04:00Z"),
        sessionOf("one-running", "brush-timed-one", "2026-06-08T13:05:00Z", null),
        sessionOf("two-a", "brush-timed-two", "2026-06-07T13:00:00Z", "2026-06-07T13:02:00Z"),
        sessionOf("running-only", "brush-running-only", "2026-06-06T13:00:00Z", null),
        sessionOf("outside-range", "brush-outside-range", "2026-06-01T13:00:00Z", "2026-06-01T14:00:00Z"),
      ],
    });

    expect(summaryOf(analytics, "brush")?.averageTrackedTime).toEqual({
      averageSeconds: 150,
      durationLabel: "2m 30s",
      timedOccurrenceCount: 2,
    });
    expect(analytics.selectedBehaviorDay?.occurrences).toMatchObject([
      {
        id: "brush-timed-one",
        trackedTime: { recordedSeconds: 180, durationLabel: "3m 0s", hasRecordedTime: true, isInProgress: true },
      },
    ]);
  });

  it("keeps timing empty when sessions are reset or only running, and rounds display durations deterministically", () => {
    const brush = { behaviorId: "brush" };
    const analytics = analyze({
      rangeDays: 7,
      selectedBehaviorId: "brush",
      selectedDayLocalDate: "2026-06-08",
      occurrences: [
        occurrence({ id: "reset-empty", behaviorId: "brush" }),
        on("running-only", "2026-06-07", "completed", brush),
        on("one-second", "2026-06-06", "completed", brush),
        on("two-seconds", "2026-06-05", "completed", brush),
      ],
      timeSessions: [
        timeSession({ occurrenceId: "running-only", stoppedAt: null }),
        sessionOf("one-second-session", "one-second", "2026-06-06T13:00:00Z", "2026-06-06T13:00:01Z"),
        sessionOf("two-seconds-session", "two-seconds", "2026-06-05T13:00:00Z", "2026-06-05T13:00:02Z"),
      ],
    });

    expect(summaryOf(analytics, "brush")?.averageTrackedTime).toEqual({
      averageSeconds: 1.5,
      durationLabel: "2s",
      timedOccurrenceCount: 2,
    });
    expect(analytics.selectedBehaviorDay?.occurrences[0]?.trackedTime).toBeNull();
  });

  it("matches the Timeline Needs decision count in the summary unresolved count", () => {
    const analytics = analyze({
      rangeDays: 30,
      occurrences: [
        occurrence({ id: "completed-1", status: "completed" }),
        on("completed-2", "2026-06-08", "completed", {}, "14:00"),
        on("not-completed-1", "2026-06-08", "not_completed", {}, "15:00"),
        on("current-unresolved", "2026-06-08", "unresolved", {}, "16:00"),
      ],
      needsDecisionOccurrences: [
        on("prior-unresolved", "2026-05-31", "unresolved", {}, "16:00"),
        on("archived-prior-unresolved", "2026-05-31", "unresolved", { behaviorActive: false }, "17:00"),
      ],
    });

    expect(analytics.summary).toMatchObject({
      completedCount: 2,
      notCompletedCount: 1,
      unresolvedCount: 1,
      resolvedCount: 3,
      totalCount: 4,
      percentLabel: "66.7%",
      detailLabel: "2 of 3 resolved Completed",
    });
  });

  it("returns behavior and category completion counts", () => {
    const brush = { behaviorId: "brush", behaviorTitle: "Brush teeth", categoryName: "Grooming" };
    const analytics = analyze({
      rangeDays: 7,
      occurrences: [
        occurrence({ id: "brush-completed", ...brush, status: "completed" }),
        on("brush-not-completed", "2026-06-07", "not_completed", brush),
        occurrence({ id: "water-unresolved", behaviorId: "water", behaviorTitle: "Drink water", categoryName: "Food / Drink", status: "unresolved" }),
      ],
    });

    expect(analytics.behaviorSummaries).toMatchObject([
      { behaviorId: "brush", title: "Brush teeth", categoryName: "Grooming", completedCount: 1, notCompletedCount: 1, unresolvedCount: 0, percentLabel: "50%" },
      {
        behaviorId: "water", title: "Drink water", categoryName: "Food / Drink", completedCount: 0, notCompletedCount: 0, unresolvedCount: 1,
        percentLabel: "No resolved occurrences",
      },
    ]);
    expect(analytics.categorySummaries).toMatchObject([
      { categoryName: "Food / Drink", unresolvedCount: 1 },
      { categoryName: "Grooming", completedCount: 1, notCompletedCount: 1 },
    ]);
  });

  it("counts deduped overlapping generated occurrences once", () => {
    const overlapNow = Temporal.Instant.from("2026-06-09T16:00:00Z");
    const schedule = (id: string, recurrenceRule: object, sortOrder: number) => ({
      id: `schedule-${id}`,
      recurrenceRule,
      sortOrder,
      timeEntries: [{ id: `slot-${id}`, scheduleId: `schedule-${id}`, kind: "exact", preset: null, startTime: "23:00", endTime: null, sortOrder: 0 }],
    });
    const plan = planOccurrenceGeneration({
      behavior: {
        id: "behavior-overlap",
        userId: "user-1",
        configurationEventId: "configuration-event-overlap",
        recurrenceRule: { frequency: "daily", interval: 1 },
        scheduleSlots: [],
        schedules: [
          schedule("daily", { frequency: "daily", interval: 1 }, 0),
          schedule("every-two-days", { frequency: "interval_days", intervalDays: 2 }, 1),
        ] as Parameters<typeof planOccurrenceGeneration>[0]["behavior"]["schedules"],
        timezone: DEFAULT_TIMEZONE,
        active: true,
        createdAt: "2026-06-07T13:00:00Z",
      },
      existingOccurrences: [],
      now: overlapNow,
      horizonDays: 0,
    });
    const analytics = analyze({
      now: overlapNow,
      rangeDays: 7,
      occurrences: plan.create.map((generated, index) =>
        occurrence({
          id: `generated-${index}`,
          behaviorId: "behavior-overlap",
          behaviorTitle: "Overlap",
          scheduledFor: generated.scheduledFor,
          scheduledTimeLabel: "11:00 PM",
          localDate: generated.localDate,
          status: "completed",
        }),
      ),
    });

    expect(plan.create).toHaveLength(1);
    expect(analytics.summary).toMatchObject({ completedCount: 1, resolvedCount: 1, totalCount: 1 });
  });

  it("adds behavior tracking start metadata and marks the start day in the behavior calendar", () => {
    const journal = { behaviorId: "journal", behaviorTitle: "Journal", behaviorCreatedAt: "2026-06-05T13:00:00Z" };
    const analytics = analyze({
      rangeDays: 7,
      occurrences: [on("start-day", "2026-06-05", "completed", journal), on("later-day", "2026-06-06", "not_completed", journal)],
    });
    const behavior = analytics.behaviorSummaries[0];

    expect(behavior).toMatchObject({ behaviorId: "journal", trackingStartLocalDate: "2026-06-05", trackingStartLabel: "Friday, June 5" });
    expect(
      behavior?.dailyCells.map(({ localDate, isTrackingStart, ariaLabel }) => ({ localDate, isTrackingStart, ariaLabel })),
    ).toContainEqual({
      localDate: "2026-06-05",
      isTrackingStart: true,
      ariaLabel: "Friday, June 5: Full; 1 Completed, 0 Not Completed, 0 Unresolved; tracking started",
    });
  });

  it("builds a passive overall heatmap with completion intensity", () => {
    const analytics = analyze({
      rangeDays: 7,
      occurrences: [
        on("completed-day", "2026-06-06", "completed"),
        on("partial-completed-day", "2026-06-07", "completed", {}, "12:00"),
        on("partial-not-completed-day", "2026-06-07", "not_completed"),
        occurrence({ id: "unresolved-day", localDate: "2026-06-08", status: "unresolved" }),
      ],
    });
    const empty = (localDate: string) => ({ localDate, state: "empty", stateLabel: "No occurrences", completionRate: null, isSelected: false });

    expect(
      analytics.overallHeatmap.map(({ localDate, state, stateLabel, completionRate, isSelected }) => ({ localDate, state, stateLabel, completionRate, isSelected })),
    ).toEqual([
      empty("2026-06-02"),
      empty("2026-06-03"),
      empty("2026-06-04"),
      empty("2026-06-05"),
      { localDate: "2026-06-06", state: "completed", stateLabel: "Completed", completionRate: 1, isSelected: false },
      { localDate: "2026-06-07", state: "partial", stateLabel: "50% Completed", completionRate: 0.5, isSelected: false },
      { localDate: "2026-06-08", state: "unresolved", stateLabel: "Unresolved", completionRate: null, isSelected: false },
    ]);
  });

  it("represents full, partial, not completed, and unresolved behavior day states", () => {
    const analytics = analyze({
      rangeDays: 7,
      occurrences: [
        on("full-1", "2026-06-05", "completed"),
        on("full-2", "2026-06-05", "completed", {}, "22:00"),
        on("partial-1", "2026-06-06", "completed"),
        on("partial-2", "2026-06-06", "not_completed", {}, "22:00"),
        on("not-completed", "2026-06-07", "not_completed"),
        occurrence({ id: "unresolved", localDate: "2026-06-08", status: "unresolved" }),
      ],
    });

    expect(
      analytics.behaviorSummaries[0]?.dailyCells
        .filter((cell) => cell.state !== "empty")
        .map(({ localDate, state, counts: { completedCount, notCompletedCount, unresolvedCount } }) =>
          ({ localDate, state, completedCount, notCompletedCount, unresolvedCount })),
    ).toEqual([
      { localDate: "2026-06-05", state: "full", completedCount: 2, notCompletedCount: 0, unresolvedCount: 0 },
      { localDate: "2026-06-06", state: "partial", completedCount: 1, notCompletedCount: 1, unresolvedCount: 0 },
      { localDate: "2026-06-07", state: "not_completed", completedCount: 0, notCompletedCount: 1, unresolvedCount: 0 },
      { localDate: "2026-06-08", state: "unresolved", completedCount: 0, notCompletedCount: 0, unresolvedCount: 1 },
    ]);
  });

  it("returns the selected behavior day occurrences for review", () => {
    const brush = { behaviorId: "brush", behaviorTitle: "Brush teeth", categoryName: "Grooming" };
    const day = "2026-06-07";
    const analytics = analyze({
      rangeDays: 7,
      selectedBehaviorId: "brush",
      selectedDayLocalDate: day,
      occurrences: [
        on("selected-later", day, "not_completed", {
          behaviorId: "workout", behaviorTitle: "Workout", categoryName: "Fitness", scheduledTimeLabel: "6:30 PM", note: "Skipped after travel.",
        }, "22:30"),
        on("selected-earlier", day, "not_completed", brush),
        on("selected-brush-evening", day, "completed", { ...brush, scheduledTimeLabel: "7:00 PM", note: "Before bed." }, "23:00"),
        on("selected-completed", day, "completed", {
          behaviorId: "journal", behaviorTitle: "Journal", categoryName: "Reflection", scheduledTimeLabel: "10:00 AM", note: "Done before breakfast.",
        }, "14:00"),
        on("selected-unresolved", day, "unresolved", {
          behaviorId: "water", behaviorTitle: "Drink water", categoryName: "Health", scheduledTimeLabel: "11:00 AM",
        }, "15:00"),
      ],
    });

    expect(analytics.selectedBehaviorDay).toMatchObject({
      behaviorId: "brush",
      behaviorTitle: "Brush teeth",
      localDate: day,
      label: "Sunday, June 7",
      occurrences: [
        {
          id: "selected-earlier", title: "Brush teeth", categoryName: "Grooming", scheduledTimeLabel: "9:00 AM",
          status: "not_completed", statusLabel: "Not Completed", note: "",
        },
        {
          id: "selected-brush-evening", title: "Brush teeth", categoryName: "Grooming", scheduledTimeLabel: "7:00 PM",
          status: "completed", statusLabel: "Completed", note: "Before bed.",
        },
      ],
    });
    const isSelected = (behaviorId: string) => summaryOf(analytics, behaviorId)?.dailyCells.find((cell) => cell.localDate === day)?.isSelected;
    expect(isSelected("brush")).toBe(true);
    expect(isSelected("journal")).toBe(false);
  });

  it.each([
    ["no behavior", { selectedDayLocalDate: "2026-06-07" }, "2026-06-07"],
    ["invalid day", { selectedBehaviorId: "behavior-a", selectedDayLocalDate: "not-a-day" }, "2026-06-08"],
    ["outside range", { selectedBehaviorId: "behavior-a", selectedDayLocalDate: "2026-05-01" }, "2026-06-08"],
    ["empty behavior day", { selectedBehaviorId: "missing-behavior", selectedDayLocalDate: "2026-06-07" }, "2026-06-07"],
  ])("does not return a behavior day review for missing or invalid selections (%s)", (_name, selection, localDate) => {
    const view = analyze({ rangeDays: 7, ...selection, occurrences: [occurrence({ id: "selected", localDate })] });
    expect(view.selectedBehaviorDay).toBeNull();
  });
});

describe("resolveAnalytics with Behaviors of Opportunity", () => {
  const opportunity = { origin: "opportunity" as const };
  const rows = [
    occurrence({ id: "s-done", status: "completed" }),
    on("s-not", "2026-06-07", "not_completed"),
    occurrence({ id: "o-done", status: "completed", ...opportunity }),
    on("o-done-2", "2026-06-06", "completed", opportunity),
    on("o-not", "2026-06-05", "not_completed", opportunity),
    on("o-open", "2026-06-07", "unresolved", opportunity),
  ];

  it("keeps overall adherence scheduled-only and counts added completions apart", () => {
    expect(analyze({ occurrences: rows }).summary).toMatchObject({
      completedCount: 1,
      notCompletedCount: 1,
      resolvedCount: 2,
      rate: 0.5,
      percentLabel: "50%",
      opportunityCompletedCount: 2,
      opportunityNotCompletedCount: 1,
      opportunityDoneLabel: "Done 2 times",
    });
  });

  it("keeps an unresolved prior-day added Occurrence in the Needs decision count", () => {
    expect(analyze({ occurrences: rows }).summary.unresolvedCount).toBe(1);
  });

  it("shows Done N times without a percentage for an unscheduled Behavior", () => {
    const walk = { behaviorId: "walk", behaviorTitle: "Walk", ...opportunity };
    const [summary] = analyze({
      occurrences: [occurrence({ id: "u1", ...walk, status: "completed" }), occurrence({ id: "u2", ...walk, status: "unresolved" })],
    }).behaviorSummaries;
    expect(summary).toMatchObject({ rate: null, resolvedCount: 0, opportunityCompletedCount: 1, opportunityDoneLabel: "Done 1 time" });
    expect(summary!.dailyCells.find(({ localDate }) => localDate === "2026-06-08")?.counts.completedCount).toBe(1);
  });

  it("leaves the overall heatmap to scheduled Occurrences", () => {
    expect(analyze({ occurrences: rows }).overallHeatmap.find(({ localDate }) => localDate === "2026-06-06")?.state).toBe("empty");
  });
});

// Ticket 369 (D35): Periods sort Occurrences into two groups and change no count.
describe("resolveAnalytics with Periods", () => {
  const day = (n: number) => `2026-06-${String(n).padStart(2, "0")}`;
  const at = (id: string, n: number, status: Status, extra: Partial<AnalyticsOccurrenceInput> = {}) => on(id, day(n), status, extra);
  // Outside (June 1 and 2): 3 Completed, 1 Not Completed. Inside (June 3 to 5): 1 Completed, 2 Not Completed.
  const rows = [
    at("a", 1, "completed"),
    at("b", 1, "completed"),
    at("c", 2, "completed"),
    at("d", 2, "not_completed"),
    at("e", 3, "completed"),
    at("f", 4, "not_completed"),
    at("g", 5, "not_completed"),
    at("h", 4, "unresolved"),
    at("i", 4, "completed", { origin: "opportunity" }),
  ];
  const sick = { start_on: day(3), end_on: day(5) };

  it("adds the outside and inside line when a Period overlaps the range", () => {
    expect(analyze({ occurrences: rows, periods: [sick] }).periodAdherence).toEqual({
      outside: { completedCount: 3, resolvedCount: 4, rate: 0.75 },
      inside: { completedCount: 1, resolvedCount: 3, rate: 1 / 3 },
      line: "Outside periods: 75% (3 of 4). In periods: 33.3% (1 of 3).",
    });
  });

  it("leaves every existing adherence number as it was", () => {
    const without = analyze({ occurrences: rows });
    const { periodAdherence, ...withPeriods } = analyze({ occurrences: rows, periods: [sick] });
    expect(without.periodAdherence).toBeUndefined();
    expect(withPeriods).toEqual(without);
    // The two sides add up to the summary: Unresolved and added Occurrences stay out of both.
    expect(periodAdherence!.outside.resolvedCount + periodAdherence!.inside.resolvedCount).toBe(without.summary.resolvedCount);
    expect(periodAdherence!.outside.completedCount + periodAdherence!.inside.completedCount).toBe(without.summary.completedCount);
  });

  it("counts a day once under overlapping Periods and gives no rate when nothing is marked", () => {
    const view = analyze({ occurrences: [at("a", 3, "completed"), at("b", 4, "unresolved")], periods: [sick, { start_on: day(4), end_on: null }] });
    expect(view.periodAdherence).toEqual({
      outside: { completedCount: 0, resolvedCount: 0, rate: null },
      inside: { completedCount: 1, resolvedCount: 1, rate: 1 },
      line: "Outside periods: nothing marked. In periods: 100% (1 of 1).",
    });
  });

  it.each([
    ["no Period in the range", [{ start_on: "2026-01-01", end_on: "2026-01-09" }, { start_on: "2026-07-01", end_on: null }]],
    ["no Periods", []],
  ])("adds no line when no Period has a day in the range (%s)", (_name, periods) => {
    expect(analyze({ occurrences: rows, periods }).periodAdherence).toBeUndefined();
  });
});
