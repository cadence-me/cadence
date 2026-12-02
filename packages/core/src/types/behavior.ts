import type { RoutineSchedule } from "./sub-behavior";
import type { Weekday } from "./recurrence";
import type {
  BehaviorScheduleView,
  ScheduleSlotView,
} from "./schedule";

export type CategoryOption = {
  description?: string | null;
  id: string;
  name: string;
};

export type BehaviorRecurrenceKind =
  | "daily"
  | "every_days"
  | "weekly"
  | "monthly";

export type BehaviorRecurrenceFormDefaults = {
  kind: BehaviorRecurrenceKind;
  dailyInterval: number;
  everyDays: number;
  weeklyInterval: number;
  weeklyDays: Weekday[];
  monthlyInterval: number;
  monthlyDay: number;
};

export type ArchiveNote = {
  id: string;
  archivedAt: string;
  note: string | null;
  updatedAt: string;
};

/** Where a Behavior happens (Ticket 215). `null` means Not set. */
export const BEHAVIOR_WHERE_KINDS = ["anywhere", "home", "place"] as const;
export type BehaviorWhereKind = (typeof BEHAVIOR_WHERE_KINDS)[number];

export type BehaviorView = {
  defaultDurationMinutes?: number | null;
  /** Last local day it runs ("Ends after"), with an optional local stop time. */
  endOn?: string | null;
  endTime?: string | null;
  /** The one pause: first paused day (optional start time) and back-on day. */
  pause?: { fromOn: string; fromTime: string | null; backOn: string } | null;
  /** Running, ended, paused or archived when the view was built (docs/RECURRENCE_RULES.md). */
  runState?: "running" | "ended" | "paused" | "archived";
  /** Set only on Behaviors the retired end-date rule archived. They stay in Archived. */
  autoArchivedAt?: string | null;
  id: string;
  title: string;
  description: string;
  /** Sub-behaviors (depth 1): the parent Behavior's id, or null on a standalone or parent Behavior. */
  parentBehaviorId?: string | null;
  /** Order among siblings under one parent. */
  subBehaviorSortOrder?: number;
  /** True while a sub-behavior mirrors its parent's schedule. False on standalone Behaviors. */
  inheritParentSchedule?: boolean;
  routineSchedule?: RoutineSchedule | null;
  whereKind?: BehaviorWhereKind | null;
  locationText?: string | null;
  categoryId: string;
  categoryName: string;
  recurrenceSummary: string;
  recurrenceDefaults: BehaviorRecurrenceFormDefaults;
  scheduledTime: string;
  scheduledTimeLabel: string;
  schedules?: BehaviorScheduleView[];
  scheduleSlots: ScheduleSlotView[];
  scheduleSummary: string;
  timezone: string;
  browserReminderEnabled: boolean;
  emailReminderEnabled: boolean;
  reminderOffsetMinutes: number;
  reminderSummary: string;
  active: boolean;
  archivedAt: string | null;
  archiveNotes: ArchiveNote[];
  createdAt: string;
  updatedAt: string;
  /** Behaviors of Opportunity. An unscheduled one has no schedules and an empty time. */
  isOpportunity?: boolean;
};

export type BehaviorPageData = {
  categories: CategoryOption[];
  /** Every non-archived Behavior, running or not. Group by `runState`. */
  activeBehaviors: BehaviorView[];
  archivedBehaviors: BehaviorView[];
  defaultTimezone: string;
};

export const BEHAVIOR_FORM_FIELDS = [
  "behavior_id",
  "title",
  "description",
  "where_kind",
  "location_text",
  "default_duration_minutes",
  "end_on",
  "end_time",
  "pause",
  "category_id",
  "schedule",
  "recurrence",
  "reminders",
  "active",
  "alongside",
] as const;

export type BehaviorFormField = (typeof BEHAVIOR_FORM_FIELDS)[number];

export type BehaviorActionState = {
  status: "idle" | "success" | "error";
  message: string;
  behavior?: BehaviorView;
  conflict?: boolean;
  fieldErrors?: Partial<Record<BehaviorFormField, string>>;
};
