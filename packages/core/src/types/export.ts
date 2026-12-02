import type { RoutineSchedule } from "./sub-behavior";
import type { OccurrenceOrigin, OpportunityAddedBy } from "./database";
import type { RecurrenceRule } from "./recurrence";
import type { ArchiveNote, BehaviorWhereKind } from "./behavior";
import type { PortabilityNoteRow, PortabilityInterventionRow, PortabilityImportRunRow, PortabilityMappingRow } from "./portability-rows";

/** One saved day note (Ticket 292). It is about a whole date, not an Occurrence. */
export type ExportDayNoteInput = {
  id: string;
  localDate: string;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ExportJsonDayNote = {
  id: string;
  local_date: string;
  note: string;
  created_at: string;
  updated_at: string;
};

/** One Period of the account (Ticket 373): a labeled range of local dates. */
export type ExportPeriodInput = {
  id: string;
  label: string;
  startOn: string;
  /** Null means the Period is ongoing. */
  endOn: string | null;
  note: string | null;
  createdAt: string;
  updatedAt: string;
};

export type ExportJsonPeriod = {
  id: string;
  label: string;
  start_on: string;
  /** Null means the Period is ongoing. */
  end_on: string | null;
  /** Present only when notes are included. Null when the Period has no note. */
  note?: string | null;
  created_at: string;
  updated_at: string;
};

export type ExportImportedHistory = {
  importedNotes?: PortabilityNoteRow[];
  importedInterventions?: PortabilityInterventionRow[];
  importRuns?: PortabilityImportRunRow[];
  importMappings?: PortabilityMappingRow[];
};
import type {
  BehaviorDefinitionChangedField,
  BehaviorDefinitionEventSource,
} from "./behavior-definition-event";
import type {
  BehaviorConfigurationChangedField,
  BehaviorConfigurationEventSource,
} from "./behavior-configuration-event";
import type {
  BehaviorScheduleView,
  ScheduleKind,
  ScheduleSlotView,
  TimeRangePreset,
} from "./schedule";

export type ExportOccurrenceStatus =
  | "unresolved"
  | "completed"
  | "not_completed";
export type ExportReminderDeliveryChannel = "browser_push" | "email";
export type ExportReminderDeliveryStatus =
  | "pending"
  | "sent"
  | "failed"
  | "cancelled";

export type ExportNativeReminderInput = {
  id: string;
  occurrenceId: string;
  requestId: string;
  fireAt: string;
  status: "planned" | "scheduled" | "cancelled" | "failed" | "delivered";
  verifiedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

/**
 * One per-day move or Undo (advisor Phase 2A), exported to
 * `raw/cadence/occurrence_moves.jsonl`. Export-only: a restore never replays moves.
 */
export type ExportOccurrenceMoveInput = {
  id: string;
  occurrenceId: string;
  behaviorId: string;
  localDate: string;
  timezone: string;
  kind: "move" | "revert" | "supersede";
  fromStartAt: string;
  fromEndAt: string;
  fromPlanned: boolean;
  toStartAt: string;
  toEndAt: string;
  toPlanned: boolean;
  durationSource: string;
  chainPosition: number;
  revisesMoveId: string | null;
  reason: string | null;
  personReason: string | null;
  source: string;
  createdAt: string;
};

export type ExportRangeKey = "7" | "30" | "90" | "all";

export type ExportRangeOption = {
  key: ExportRangeKey;
  label: string;
};

export type ExportProfileInput = {
  timezone: string;
  subjectId: string;
  locale?: string;
  producerName?: string;
  producerVersion?: string;
  reminderChannel?: "browser_push" | "other";
};

export type ExportCategoryInput = {
  description?: string | null;
  id: string;
  name: string;
  sortOrder: number;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type ExportBehaviorInput = {
  id: string;
  categoryId: string | null;
  categoryName: string | null;
  title: string;
  description: string | null;
  whereKind?: BehaviorWhereKind | null;
  locationText?: string | null;
  /** Null on an unscheduled opportunity Behavior or parent Behavior. */
  recurrenceRule: RecurrenceRule | null;
  scheduledTime: string | null;
  /** Behaviors of Opportunity. Absent on inputs that predate it; read as false. */
  isOpportunity?: boolean;
  /**
   * The person's alongside answer (D33, Ticket 364); null is unanswered. Read only when
   * the export includes alongside. Never the model's guess.
   */
  alongside?: boolean | null;
  schedules?: BehaviorScheduleView[];
  scheduleSlots: ScheduleSlotView[];
  timezone: string;
  browserReminderEnabled: boolean;
  emailReminderEnabled: boolean;
  reminderOffsetMinutes: number;
  active: boolean;
  archivedAt: string | null;
  archiveNotes?: ArchiveNote[];
  defaultDurationMinutes?: number | null;
  endOn?: string | null;
  endTime?: string | null;
  pauseFromOn?: string | null;
  pauseFromTime?: string | null;
  pauseBackOn?: string | null;
  autoArchivedAt?: string | null;
  parentBehaviorId?: string | null;
  subBehaviorSortOrder?: number;
  inheritParentSchedule?: boolean;
  routineSchedule?: RoutineSchedule | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type ExportBehaviorDefinitionEventInput = {
  id: string;
  behaviorId: string;
  previousTitle: string | null;
  nextTitle: string;
  previousDescription: string | null;
  nextDescription: string | null;
  changedFields: BehaviorDefinitionChangedField[];
  recordedAt: string;
  source: BehaviorDefinitionEventSource;
  reason: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type ExportBehaviorConfigurationTimeEntry = {
  kind: ScheduleKind;
  preset: TimeRangePreset | null;
  startTime: string;
  endTime: string | null;
  sortOrder: number;
};

export type ExportBehaviorConfigurationSchedule = {
  recurrenceRule: RecurrenceRule;
  sortOrder: number;
  timeEntries: ExportBehaviorConfigurationTimeEntry[];
};

export type ExportBehaviorConfigurationSnapshot = {
  categoryId: string | null;
  locationText?: string | null;
  whereKind?: BehaviorWhereKind | null;
  scheduleGraph: ExportBehaviorConfigurationSchedule[];
  browserReminderEnabled: boolean;
  emailReminderEnabled: boolean;
  reminderOffsetMinutes: number;
  active: boolean;
  timezone: string;
  /** Absent on snapshots written before Behavior end and pause (November 2026). */
  end?: { on: string; time: string | null } | null;
  pause?: { fromOn: string; fromTime: string | null; backOn: string } | null;
  parentBehaviorId?: string | null;
  inheritParentSchedule?: boolean;
  routineSchedule?: RoutineSchedule | null;
  /** D33: present only on an event where either side has an alongside answer. */
  alongside?: boolean | null;
};

export type ExportBehaviorConfigurationEventInput = {
  id: string;
  behaviorId: string;
  eventKind: "baseline" | "revision";
  previousConfiguration: ExportBehaviorConfigurationSnapshot | null;
  nextConfiguration: ExportBehaviorConfigurationSnapshot;
  changedFields: BehaviorConfigurationChangedField[];
  recordedAt: string;
  effectiveAt: string;
  effectiveLocalDate: string;
  timezone: string;
  source: BehaviorConfigurationEventSource;
  reasonCode: string;
  createdAt?: string | null;
};

export type ExportOccurrenceInput = {
  id: string;
  behaviorId: string;
  behaviorScheduleSlotId: string | null;
  behaviorConfigurationEventId?: string | null;
  timezone?: string;
  scheduledFor: string;
  scheduledTimeLabel: string;
  scheduleKind: ScheduleKind;
  schedulePreset: TimeRangePreset | null;
  scheduleStartTime: string;
  scheduleEndTime: string | null;
  localDate: string;
  status: ExportOccurrenceStatus;
  completedAt: string | null;
  statusMarkedAt: string | null;
  note: string | null;
  /** Behaviors of Opportunity. Missing means "scheduled". */
  origin?: OccurrenceOrigin;
  addedBy?: OpportunityAddedBy | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type ExportStatusEventInput = {
  id: string;
  occurrenceId: string;
  behaviorId: string;
  previousStatus: ExportOccurrenceStatus | null;
  status: ExportOccurrenceStatus;
  statusSemantics:
    | "explicit_user_mark"
    | "explicit_user_correction"
    | "imported_explicit"
    | "system_rule_declared"
    | "ambiguous_import";
  recordedAt: string;
  effectiveAt: string | null;
  localDate: string;
  timezone: string;
  sourceCaptureMethod:
    | "manual_tap"
    | "manual_text"
    | "system_generated"
    | "imported"
    | "inferred"
    | "derived"
    | "ai_generated"
    | "unknown";
  sourceConfidence: "high" | "medium" | "low" | "ambiguous" | "unknown";
  revisesEventId: string | null;
  reasonCode: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type ExportReminderDeliveryInput = {
  id: string;
  occurrenceId: string;
  channel: ExportReminderDeliveryChannel;
  scheduledSendAt: string;
  sentAt: string | null;
  status: ExportReminderDeliveryStatus;
  error: string | null;
  processingStartedAt?: string | null;
  createdAt?: string | null;
  updatedAt?: string | null;
};

export type ExportTimeSessionInput = {
  id: string;
  occurrenceId: string;
  behaviorId: string;
  startedAt: string;
  stoppedAt: string | null;
};

export type ExportJsonTimeSession = {
  id: string;
  occurrence_id: string;
  behavior_id: string;
  started_at: string;
  stopped_at: string | null;
  duration_seconds: number | null;
};

export type ExportDateRange = {
  key: ExportRangeKey;
  label: string;
  startLocalDate: string | null;
  endLocalDate: string;
  summaryLabel: string;
};

export type ExportStatusCounts = {
  completedCount: number;
  notCompletedCount: number;
  unresolvedCount: number;
  resolvedCount: number;
  totalCount: number;
};

export type ExportJsonBackup = {
  exported_at: string;
  profile: {
    timezone: string;
  };
  categories: ExportJsonCategory[];
  behaviors: ExportJsonBehavior[];
  occurrences: ExportJsonOccurrence[];
  status_events: ExportJsonStatusEvent[];
  behavior_definition_events: ExportJsonBehaviorDefinitionEvent[];
  behavior_configuration_events: ExportJsonBehaviorConfigurationEvent[];
  time_sessions?: ExportJsonTimeSession[];
  /** Present when notes are included (Ticket 292). */
  day_notes?: ExportJsonDayNote[];
  /** Present only when at least one Period overlaps the export range (Ticket 373). */
  periods?: ExportJsonPeriod[];
};

export type ExportJsonCategory = {
  description?: string | null;
  id: string;
  name: string;
  sort_order: number;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ExportJsonBehavior = {
  id: string;
  category_id: string | null;
  category: string | null;
  title: string;
  description: string | null;
  where_kind: BehaviorWhereKind | null;
  location_text: string | null;
  recurrence_rule: RecurrenceRule | null;
  scheduled_time: string | null;
  /** Behaviors of Opportunity. Present when the source carries it. */
  is_opportunity?: boolean;
  /** D33 alongside answer, null when unanswered. Present only when the export includes alongside (Ticket 364). */
  alongside?: boolean | null;
  schedules: BehaviorScheduleView[];
  schedule_slots: ScheduleSlotView[];
  timezone: string;
  browser_reminder_enabled: boolean;
  email_reminder_enabled: boolean;
  reminder_offset_minutes: number;
  active: boolean;
  archived_at: string | null;
  archive_notes?: Array<{
    id: string;
    archived_at: string;
    note: string | null;
    updated_at: string;
  }>;
  default_duration_minutes?: number | null;
  end_on?: string | null;
  end_time?: string | null;
  pause_from_on?: string | null;
  pause_from_time?: string | null;
  pause_back_on?: string | null;
  auto_archived_at?: string | null;
  /** Sub-behaviors (depth 1). Absent on standalone Behaviors and in older bundles. */
  parent_behavior_id?: string | null;
  sub_behavior_sort_order?: number;
  inherit_parent_schedule?: boolean;
  routine_schedule?: RoutineSchedule | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ExportJsonOccurrence = {
  id: string;
  behavior_id: string;
  behavior_schedule_slot_id: string | null;
  behavior_configuration_event_id: string | null;
  behavior_title: string;
  category: string | null;
  scheduled_for: string;
  schedule: string;
  schedule_kind: ScheduleKind;
  schedule_preset: TimeRangePreset | null;
  schedule_start_time: string;
  schedule_end_time: string | null;
  local_date: string;
  timezone: string;
  status: ExportOccurrenceStatus;
  completed_at: string | null;
  status_marked_at: string | null;
  note: string | null;
  /** Behaviors of Opportunity. Present when the source carries it. */
  origin?: OccurrenceOrigin;
  added_by?: OpportunityAddedBy | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ExportJsonStatusEvent = {
  id: string;
  occurrence_id: string;
  behavior_id: string;
  previous_status: ExportOccurrenceStatus | null;
  status: ExportOccurrenceStatus;
  status_semantics: ExportStatusEventInput["statusSemantics"];
  recorded_at: string;
  effective_at: string | null;
  local_date: string;
  timezone: string;
  source_capture_method: ExportStatusEventInput["sourceCaptureMethod"];
  source_confidence: ExportStatusEventInput["sourceConfidence"];
  revises_event_id: string | null;
  reason_code: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ExportJsonBehaviorDefinitionEvent = {
  id: string;
  behavior_id: string;
  previous_title: string | null;
  next_title: string;
  previous_description: string | null;
  next_description: string | null;
  changed_fields: BehaviorDefinitionChangedField[];
  recorded_at: string;
  source: BehaviorDefinitionEventSource;
  reason: string | null;
  created_at?: string | null;
  updated_at?: string | null;
};

export type ExportJsonBehaviorConfigurationSnapshot = {
  category_id: string | null;
  location_text: string | null;
  where_kind: BehaviorWhereKind | null;
  schedule_graph: Array<{
    recurrence_rule: RecurrenceRule;
    sort_order: number;
    time_entries: Array<{
      kind: ScheduleKind;
      preset: TimeRangePreset | null;
      start_time: string;
      end_time: string | null;
      sort_order: number;
    }>;
  }>;
  browser_reminder_enabled: boolean;
  email_reminder_enabled: boolean;
  reminder_offset_minutes: number;
  active: boolean;
  timezone: string;
  end?: { on: string; time: string | null } | null;
  pause?: { from_on: string; from_time: string | null; back_on: string } | null;
  parent_behavior_id?: string | null;
  inherit_parent_schedule?: boolean;
  routine_schedule?: RoutineSchedule | null;
  /** D33: only in an export that includes alongside, on an event that carries the answer. */
  alongside?: boolean | null;
};

export type ExportJsonBehaviorConfigurationEvent = {
  id: string;
  behavior_id: string;
  event_kind: "baseline" | "revision";
  previous_configuration: ExportJsonBehaviorConfigurationSnapshot | null;
  next_configuration: ExportJsonBehaviorConfigurationSnapshot;
  changed_fields: BehaviorConfigurationChangedField[];
  recorded_at: string;
  effective_at: string;
  effective_local_date: string;
  timezone: string;
  source: BehaviorConfigurationEventSource;
  reason_code: string;
  created_at?: string | null;
};

export type BehaviorLogFile = {
  path: string;
  mediaType: string;
  content: string;
};

export type BehaviorLogBundle = {
  fileName: string;
  files: BehaviorLogFile[];
};

export type ExportBundle = {
  timezone: string;
  exportedAt: string;
  includeArchived: boolean;
  includeNotes?: boolean;
  includeTimeTracking: boolean;
  range: ExportDateRange;
  rangeOptions: ExportRangeOption[];
  categoryCount: number;
  behaviorCount: number;
  occurrenceCount: number;
  behaviorConfigurationEventCount: number;
  timeSessionCount?: number;
  overallCounts: ExportStatusCounts;
  overallAdherenceLabel: string;
  jsonl: string;
  csv: string;
  jsonBackup: ExportJsonBackup;
  json: string;
  markdownSummary: string;
  fileBaseName: string;
  markdownFileName: string;
  behaviorLog: BehaviorLogBundle;
};

export type ExportPageData = Pick<ExportBundle,
  "timezone" | "includeArchived" | "includeNotes" | "includeTimeTracking" |
  "range" | "rangeOptions" | "behaviorCount" | "occurrenceCount" |
  "timeSessionCount" | "overallAdherenceLabel"
> & Partial<Pick<ExportBundle, "markdownSummary" | "markdownFileName">>;

export type ExportSummaryCounts = {
  behavior_count: number;
  completed_count: number;
  not_completed_count: number;
  unresolved_count: number;
  time_session_count: number;
};
