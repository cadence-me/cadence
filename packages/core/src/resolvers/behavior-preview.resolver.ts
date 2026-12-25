import { formatClockTimeLabel } from "../services/schedule";
import type { BehaviorView } from "../types/behavior";
import type { Weekday } from "../types/recurrence";

/** The parts of a Behavior a preview lists, in display order. */
export const BEHAVIOR_PREVIEW_FIELDS = [
  "title", "schedule", "opportunity", "length", "reminders", "ends", "category", "parent", "description",
] as const;
export type BehaviorPreviewField = (typeof BEHAVIOR_PREVIEW_FIELDS)[number];

export type BehaviorPreviewDetail = Readonly<{
  field: BehaviorPreviewField;
  /** Plain words, or null when the Behavior has none. */
  value: string | null;
  /** What Cadence holds now. Null for a new Behavior, and when it holds none. */
  previous: string | null;
  changed: boolean;
}>;

/** What the person may edit in place. Null marks a part that needs the full form. */
export type BehaviorPreviewEdit = Readonly<{
  title: string;
  start_time: string | null;
  days_of_week: Weekday[] | null;
  is_opportunity: boolean | null;
}>;

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

function endsText(view: BehaviorView): string | null {
  if (!view.endOn) return null;
  const [year, month, day] = view.endOn.split("-").map(Number);
  return `${MONTHS[month! - 1]} ${day}, ${year}${view.endTime ? ` at ${formatClockTimeLabel(view.endTime)}` : ""}`;
}

/** Each schedule as "Daily, 7:30 AM", joined. Null when the Behavior has no schedule. */
export function behaviorScheduleText(view: BehaviorView): string | null {
  return (view.schedules ?? []).map((schedule) => `${schedule.recurrenceSummary}, ${schedule.timeSummary}`).join("; ") || null;
}

function fieldText(view: BehaviorView, field: BehaviorPreviewField, parentTitle: string | null): string | null {
  switch (field) {
    case "title": return view.title;
    case "schedule": return behaviorScheduleText(view);
    case "opportunity": return view.isOpportunity ? "Can be added to today when there is room" : null;
    case "length": return view.defaultDurationMinutes ? `${view.defaultDurationMinutes} min` : null;
    case "reminders": return view.reminderSummary;
    case "ends": return endsText(view);
    case "category": return view.categoryId ? view.categoryName : null;
    case "parent": return parentTitle;
    case "description": return view.description || null;
  }
}

/**
 * The rows a preview shows. A new Behavior lists what it has. An edit also lists each
 * changed part with its earlier value, so nothing changes unseen.
 */
export function resolveBehaviorPreviewDetails(input: Readonly<{
  before: BehaviorView | null; after: BehaviorView; parentTitle: string | null;
}>): BehaviorPreviewDetail[] {
  return BEHAVIOR_PREVIEW_FIELDS.flatMap((field) => {
    const value = fieldText(input.after, field, input.parentTitle);
    const previous = input.before ? fieldText(input.before, field, input.parentTitle) : null;
    const changed = input.before !== null && value !== previous;
    // The title is the preview's heading, so it needs a row only when it changes.
    return changed || (value !== null && field !== "title") ? [{ field, value, previous, changed }] : [];
  });
}

/**
 * Time can be edited in place when the Behavior has one schedule with one exact time, and
 * weekdays when its one schedule is weekly. A schedule that follows a parent is the
 * parent's to change. The opportunity setting stays closed for a routine or one of its
 * steps, and for a Behavior without a schedule, which must stay an opportunity.
 */
export function resolveBehaviorPreviewEdit(view: BehaviorView, hasSubBehaviors: boolean): BehaviorPreviewEdit {
  const schedules = view.schedules ?? [];
  const only = schedules.length === 1 && !view.inheritParentSchedule ? schedules[0]! : null;
  const time = only?.timeEntries.length === 1 && only.timeEntries[0]!.kind === "exact" ? only.timeEntries[0]!.startTime.slice(0, 5) : null;
  return {
    title: view.title,
    start_time: time,
    days_of_week: only?.recurrenceRule.frequency === "weekly" ? [...only.recurrenceRule.daysOfWeek] : null,
    is_opportunity: view.parentBehaviorId || hasSubBehaviors || schedules.length === 0 ? null : view.isOpportunity === true,
  };
}
