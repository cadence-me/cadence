import { describe, expect, it } from "vitest";
import { behaviorScheduleText, resolveBehaviorPreviewDetails, resolveBehaviorPreviewEdit } from "@cadence/core/resolvers/behavior-preview.resolver";
import type { BehaviorView } from "@cadence/core/types/behavior";

type ScheduleView = NonNullable<BehaviorView["schedules"]>[number];

const schedule = (recurrenceSummary: string, recurrenceRule: object, times: Array<{ kind: "exact" | "custom"; startTime: string }>, timeSummary: string) =>
  ({ recurrenceSummary, recurrenceRule, timeEntries: times, timeSummary }) as unknown as ScheduleView;
const DAILY = schedule("Daily", { frequency: "daily", interval: 1 }, [{ kind: "exact", startTime: "07:30:00" }], "7:30 AM");
const WEEKLY = schedule("Weekly on Monday", { frequency: "weekly", interval: 1, daysOfWeek: ["monday"] }, [{ kind: "exact", startTime: "18:00" }], "6:00 PM");
const view = (extra: Partial<BehaviorView> = {}) => ({ title: "Read", description: "", categoryId: "", categoryName: "Uncategorized", reminderSummary: "None",
  schedules: [DAILY], isOpportunity: false, ...extra }) as BehaviorView;

describe("Behavior preview details", () => {
  it("joins schedules and returns null without one", () => {
    expect(behaviorScheduleText(view({ schedules: [DAILY, WEEKLY] }))).toBe("Daily, 7:30 AM; Weekly on Monday, 6:00 PM");
    expect(behaviorScheduleText(view({ schedules: [] }))).toBeNull();
  });

  it("lists only what a new Behavior has, and nothing as changed", () => {
    expect(resolveBehaviorPreviewDetails({ before: null, after: view(), parentTitle: null })).toEqual([
      { field: "schedule", value: "Daily, 7:30 AM", previous: null, changed: false }, { field: "reminders", value: "None", previous: null, changed: false }]);
  });

  it("lists every changed part of an edit, including one that was removed", () => {
    const details = resolveBehaviorPreviewDetails({ parentTitle: null, before: view({ defaultDurationMinutes: 30, description: "Old" }),
      after: view({ title: "Read more", endOn: "2026-12-31", categoryId: "c", categoryName: "Mind", description: "Old" }) });
    expect(details.filter((detail) => detail.changed)).toEqual([
      { field: "title", value: "Read more", previous: "Read", changed: true }, { field: "length", value: null, previous: "30 min", changed: true },
      { field: "ends", value: "December 31, 2026", previous: null, changed: true }, { field: "category", value: "Mind", previous: null, changed: true }]);
    expect(details.find((detail) => detail.field === "description")).toMatchObject({ value: "Old", changed: false });
  });
});

describe("Behavior preview inline edits", () => {
  it("opens time for one exact time and weekdays for one weekly schedule", () => {
    expect(resolveBehaviorPreviewEdit(view(), false)).toEqual({ title: "Read", start_time: "07:30", days_of_week: null, is_opportunity: false });
    expect(resolveBehaviorPreviewEdit(view({ schedules: [WEEKLY], isOpportunity: true }), false)).toMatchObject({ start_time: "18:00", days_of_week: ["monday"], is_opportunity: true });
  });

  it.each<[string, Partial<BehaviorView>]>([
    ["two schedules", { schedules: [DAILY, WEEKLY] }],
    ["a schedule that follows the parent", { schedules: [WEEKLY], inheritParentSchedule: true }],
    ["a time range", { schedules: [schedule("Daily", { frequency: "daily", interval: 1 }, [{ kind: "custom", startTime: "08:00" }], "8 to 9 AM")] }],
  ])("closes the schedule controls for %s", (_, extra) => {
    expect(resolveBehaviorPreviewEdit(view(extra), false)).toMatchObject({ start_time: null, days_of_week: null });
  });

  it("closes the opportunity setting for a routine, a step and an unscheduled Behavior", () => {
    expect(resolveBehaviorPreviewEdit(view(), true).is_opportunity).toBeNull();
    expect(resolveBehaviorPreviewEdit(view({ parentBehaviorId: "p" }), false).is_opportunity).toBeNull();
    expect(resolveBehaviorPreviewEdit(view({ schedules: [], isOpportunity: true }), false).is_opportunity).toBeNull();
  });
});
