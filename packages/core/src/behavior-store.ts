import type { RoutineSchedule } from "./types/sub-behavior";
import type { BehaviorWhereKind } from "./types/behavior";
import type { BehaviorPause } from "./resolvers/behavior-run.resolver";
import type { BehaviorConfigurationEventPlan } from "./types/behavior-configuration-event";
import type { BehaviorDefinition, BehaviorDefinitionEventPlan } from "./types/behavior-definition-event";
import type { Json } from "./types/json";
import type { RecurrenceRule } from "./types/recurrence";
import type { BehaviorScheduleInput } from "./types/schedule";

export type BehaviorInput = {
  defaultDurationMinutes?: number | null;
  /** Ends after: last local day, optional local time. Undefined leaves the stored value. */
  endOn?: string | null;
  endTime?: string | null;
  /** Undefined leaves the stored pause; null clears it. */
  pause?: BehaviorPause | null;
  title: string;
  description: string | null;
  /** Omitted by callers that predate Where; the service derives it from `locationText`. */
  whereKind?: BehaviorWhereKind | null;
  locationText?: string | null;
  categoryId: string | null;
  recurrenceRule: RecurrenceRule;
  scheduledTime: string;
  schedules: BehaviorScheduleInput[];
  browserReminderEnabled: boolean;
  emailReminderEnabled: boolean;
  reminderOffsetMinutes: number;
  active: boolean;
  /** Behaviors of Opportunity. Undefined keeps the stored flag (false on create). */
  isOpportunity?: boolean;
  /**
   * The person's alongside answer (D33). Undefined keeps the stored answer (unanswered
   * on create); null clears it. Only hosted callers with `CADENCE_ALONGSIDE` on set it.
   */
  alongside?: boolean | null;
  /** Sub-behaviors (depth 1). Undefined leaves the stored link; null makes it standalone. */
  parentBehaviorId?: string | null;
  subBehaviorSortOrder?: number;
  inheritParentSchedule?: boolean;
  routineSchedule?: RoutineSchedule | null;
};

export type BehaviorFields = {
  default_duration_minutes?: number | null;
  end_on?: string | null;
  end_time?: string | null;
  pause_from_on?: string | null;
  pause_from_time?: string | null;
  pause_back_on?: string | null;
  auto_archived_at?: string | null;
  category_id: string | null;
  title: string;
  description: string | null;
  where_kind?: string | null;
  location_text?: string | null;
  /** Null only on an unscheduled opportunity Behavior (Behaviors of Opportunity). */
  recurrence_rule: Json;
  scheduled_time: string | null;
  /** Behaviors of Opportunity. Absent on rows that predate the column; read as false. */
  is_opportunity?: boolean;
  /** D33 alongside answer. Present only when the caller set it; the store then writes it. */
  alongside?: boolean | null;
  timezone: string;
  browser_reminder_enabled: boolean;
  email_reminder_enabled: boolean;
  reminder_offset_minutes: number;
  active: boolean;
  archived_at: string | null;
  archive_notes?: Json;
  parent_behavior_id?: string | null;
  sub_behavior_sort_order?: number;
  inherit_parent_schedule?: boolean;
  routine_schedule?: Json;
};

export type BehaviorRecord = BehaviorFields & {
  id: string;
  user_id: string;
  current_configuration_event_id: string | null;
  created_at: string;
  updated_at: string;
};

export type BehaviorScheduleSlotRecord = {
  id: string;
  user_id: string;
  behavior_id: string;
  behavior_schedule_id: string | null;
  kind: string;
  preset: string | null;
  start_time: string;
  end_time: string | null;
  sort_order: number;
  created_at: string;
  updated_at: string;
};

export type BehaviorScheduleRecord = {
  id: string;
  user_id: string;
  behavior_id: string;
  recurrence_rule: Json;
  sort_order: number;
  created_at: string;
  updated_at: string;
  schedule_slots: BehaviorScheduleSlotRecord[];
};

export type BehaviorGraphRecord = BehaviorRecord & {
  category: { id: string; name: string } | null;
  schedules?: BehaviorScheduleRecord[];
  schedule_slots: BehaviorScheduleSlotRecord[];
};

export type BehaviorScheduleGraphMutation = {
  id?: string | null;
  recurrence_rule: Json;
  sort_order: number;
  slots: Array<{
    id?: string | null;
    kind: string;
    preset: string | null;
    start_time: string;
    end_time: string | null;
    sort_order: number;
  }>;
};

export type BehaviorCreateCommit = {
  behavior: BehaviorFields & { user_id: string; id?: string };
  definitionEventPlan: BehaviorDefinitionEventPlan;
  configurationEventPlan: BehaviorConfigurationEventPlan;
  schedules: BehaviorScheduleGraphMutation[];
};

export type BehaviorUpdateCommit = {
  behaviorId: string;
  behavior: BehaviorFields;
  expectedDefinition: BehaviorDefinition;
  expectedNormalizedDefinition: BehaviorDefinition;
  expectedScheduleGraph: BehaviorScheduleGraphMutation[];
  expectedUpdatedAt: string;
  definitionEventPlan: BehaviorDefinitionEventPlan | null;
  configurationEventPlan: BehaviorConfigurationEventPlan | null;
  schedules: BehaviorScheduleGraphMutation[];
};

// Each adapter is scoped to one authorized owner. Graph, history, configuration
// pointer and stale marker commit together after checking every predecessor.
export type BehaviorDataStore = {
  getBehaviorById(behaviorId: string): Promise<BehaviorGraphRecord | null>;
  createBehaviorWithAtomicScheduleGraph(input: BehaviorCreateCommit): Promise<BehaviorRecord>;
  updateBehaviorWithAtomicScheduleGraph(input: BehaviorUpdateCommit): Promise<BehaviorRecord | null>;
  /**
   * Sub-behaviors (depth 1). Stores without these keep standalone Behaviors only: the
   * service refuses links and group writes, and edits never touch other Behaviors.
   */
  listBehaviors?(): Promise<BehaviorGraphRecord[]>;
  /** A parent first, then its sub-behaviors, in one transaction. Ids are set on every commit. */
  createBehaviorGroupWithAtomicScheduleGraphs?(input: BehaviorCreateCommit[]): Promise<BehaviorRecord[]>;
  /** Several updates in one transaction, in order. */
  updateBehaviorGroupWithAtomicScheduleGraphs?(input: BehaviorUpdateCommit[]): Promise<Array<BehaviorRecord | null>>;
  reorderSubBehaviors?(input: { parentBehaviorId: string; orderedBehaviorIds: string[] }): Promise<number>;
};
