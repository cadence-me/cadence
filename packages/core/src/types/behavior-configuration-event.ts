import type { RoutineSchedule } from "./sub-behavior";
import type { BehaviorWhereKind } from "./behavior";
import type { Json } from "./json";

export const BEHAVIOR_CONFIGURATION_CHANGED_FIELDS = [
  "category_id",
  "location_text",
  "where_kind",
  "schedule_graph",
  "browser_reminder_enabled",
  "email_reminder_enabled",
  "reminder_offset_minutes",
  "active",
  "timezone",
  "end",
  "pause",
  "is_opportunity",
  "parent_behavior_id",
  "inherit_parent_schedule",
  "alongside",
  "routine_schedule",
] as const;

export type BehaviorConfigurationChangedField =
  (typeof BEHAVIOR_CONFIGURATION_CHANGED_FIELDS)[number];

export type BehaviorConfigurationEventSource = "manual" | "import" | "system";

export type BehaviorConfigurationTimeEntry = {
  id?: string | null;
  kind: string;
  preset: string | null;
  startTime: string;
  endTime: string | null;
  sortOrder: number;
};

export type BehaviorConfigurationSchedule = {
  id?: string | null;
  recurrenceRule: Json;
  sortOrder: number;
  timeEntries: BehaviorConfigurationTimeEntry[];
};

export type BehaviorConfigurationSnapshot = {
  categoryId: string | null;
  locationText?: string | null;
  /** Absent in snapshots written before Ticket 215; normalization derives it. */
  whereKind?: BehaviorWhereKind | null;
  scheduleGraph: BehaviorConfigurationSchedule[];
  browserReminderEnabled: boolean;
  emailReminderEnabled: boolean;
  reminderOffsetMinutes: number;
  active: boolean;
  timezone: string;
  /** Ends after. Absent in snapshots written before Ended and Paused; read as none. */
  end?: BehaviorConfigurationEnd | null;
  /** The one pause. Absent in older snapshots; read as none. */
  pause?: BehaviorConfigurationPause | null;
  /** Behaviors of Opportunity. Absent in older snapshots; read as false. */
  isOpportunity?: boolean;
  /** Sub-behaviors (depth 1). Absent in older snapshots; read as standalone. */
  parentBehaviorId?: string | null;
  /** Absent in older snapshots. Normalized to false without a parent. */
  inheritParentSchedule?: boolean;
  routineSchedule?: RoutineSchedule | null;
  /**
   * D33 (Ticket 363): the person's alongside answer. Null is unanswered. Absent in
   * snapshots written before configuration history carried it; read as unanswered.
   */
  alongside?: boolean | null;
};

export type BehaviorConfigurationEnd = { on: string; time: string | null };
export type BehaviorConfigurationPause = { fromOn: string; fromTime: string | null; backOn: string };

export type BehaviorConfigurationEventPlan = {
  eventKind: "baseline" | "revision";
  previousConfiguration: BehaviorConfigurationSnapshot | null;
  nextConfiguration: BehaviorConfigurationSnapshot;
  changedFields: BehaviorConfigurationChangedField[];
  recordedAt: string;
  effectiveAt: string;
  effectiveLocalDate: string;
  timezone: string;
  source: BehaviorConfigurationEventSource;
  reasonCode: string;
};
