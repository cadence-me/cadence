/**
 * The part of each view tool's contract the views read. The v1 part of `show_day` is frozen
 * in docs/qa/2026-11-26-mcp-apps-spike.md; `DayV2` names what Ticket 437 added to it. A view ignores every field not named here.
 */

export const DAY_VIEW_RESOURCE_URI = "ui://cadence/day/v1.html";
export const DAY_VIEW_V2_RESOURCE_URI = "ui://cadence/day/v2.html";
export const NEEDS_DECISION_VIEW_RESOURCE_URI = "ui://cadence/needs-decision/v1.html";
export const BEHAVIOR_PREVIEW_VIEW_RESOURCE_URI = "ui://cadence/behavior-preview/v1.html";
export const ADHERENCE_VIEW_RESOURCE_URI = "ui://cadence/adherence/v1.html";
export const GRANTED_SCOPES_META_KEY = "com.cadence-me/granted_scopes";
export const OCCURRENCES_WRITE_SCOPE = "cadence.occurrences.write";

export const BEHAVIORS_WRITE_SCOPE = "cadence.behaviors.write";

export type OccurrenceStatus = "unresolved" | "completed" | "not_completed";
export type ResolvedStatus = Exclude<OccurrenceStatus, "unresolved">;

export type DayOccurrence = Readonly<{
  id: string;
  behavior_title: string;
  timezone: string;
  effective_start_at: string;
  move: Readonly<{ planned_start_at: string; start_at: string; end_at: string }> | null;
  schedule: Readonly<{ kind: "exact" | "range"; label: string }>;
  status: OccurrenceStatus;
  status_label: string;
  origin: "scheduled" | "opportunity";
  added_by: "user" | "daily_brief" | "chat" | "mcp" | null;
  note: string | null;
  revision: string;
  /** Present only in the alongside contract edition. The view shows "Alongside" only for `true`. */
  alongside?: boolean | null;
  connector_completion: Readonly<{ source: string; source_label: string }> | null;
}>;

export type DayParentGroup = Readonly<{
  parent_behavior_id: string;
  title: string;
  slot_key: string;
  scheduled_time_label: string;
  derived_status: OccurrenceStatus | "partial";
  progress_label: string;
  occurrence_ids: readonly string[];
}>;

export type Day = Readonly<{
  local_date: string;
  is_today: boolean;
  timezone: string;
  day_note: string | null;
  occurrences: readonly DayOccurrence[];
  parent_groups: readonly DayParentGroup[];
  needs_decision: Readonly<{ count: number; truncated: boolean }>;
}>;

/** What the Day view v2 reads beside the v1 day. */
export type DayV2 = Day & Readonly<{
  /** Null when the date never had a note. */
  day_note_revision: string | null;
  /** Set only when the read asked for one Occurrence's free times. */
  move_options: Readonly<{ occurrence_id: string; start_times: readonly string[] }> | null;
  opportunities: Readonly<{ behaviors: readonly Opportunity[]; truncated: boolean }>;
}>;
export type Opportunity = Readonly<{ behavior_id: string; title: string }>;

/** One day of earlier items (`show_needs_decision`, lib/mcp/apps/show-needs-decision.ts). */
export type NeedsDecisionDay = Readonly<{
  local_date: string;
  occurrences: readonly DayOccurrence[];
  parent_groups: readonly DayParentGroup[];
}>;

export type NeedsDecision = Readonly<{
  total_count: number;
  truncated: boolean;
  before_local_date: string | null;
  has_more_days: boolean;
  next_before_local_date: string | null;
  /** Newest first. */
  days: readonly NeedsDecisionDay[];
}>;

export type Weekday = "monday" | "tuesday" | "wednesday" | "thursday" | "friday" | "saturday" | "sunday";
export type PreviewField = "title" | "schedule" | "opportunity" | "length" | "reminders" | "ends" | "category" | "parent" | "description";

/** A schedule as the write takes it. The view changes the time and weekdays and returns the rest as it came. */
export type PreviewSchedule = Readonly<{ recurrence: Readonly<Record<string, unknown>>; time_entries: readonly Readonly<Record<string, unknown>>[] }>;

/** A proposed Behavior (`preview_behavior`, lib/mcp/apps/preview-behavior.ts). */
export type BehaviorPreview = Readonly<{
  mode: "create" | "update";
  proposal_id: string;
  title: string;
  details: readonly Readonly<{ field: PreviewField; value: string | null; previous: string | null; changed: boolean }>[];
  steps: readonly Readonly<{ title: string; follows_parent: boolean; schedule: string | null }>[];
  /** Null marks a part the view cannot edit. */
  edit: Readonly<{
    title: string;
    start_time: string | null;
    days_of_week: readonly Weekday[] | null;
    is_opportunity: boolean | null;
    schedules: readonly PreviewSchedule[] | null;
  }>;
  /** The call that saves the proposal, sent as it came. */
  write: Readonly<{ tool: "create_behavior" | "update_behavior"; arguments: Readonly<Record<string, unknown>> }>;
}>;

export type AdherenceCounts = Readonly<{
  completed: number;
  not_completed: number;
  unresolved: number;
  /** Null when nothing is resolved. */
  adherence_rate: number | null;
  opportunity_completed_count: number;
}>;

/** A range of days (`show_adherence`, lib/mcp/apps/show-adherence.ts). */
export type Adherence = Readonly<{
  today_local_date: string;
  start_local_date: string;
  end_local_date: string;
  /** Set when the range is the last N days. */
  days: number | null;
  overall: AdherenceCounts;
  behaviors: readonly (AdherenceCounts & Readonly<{ behavior_id: string; behavior_title: string }>)[];
  period_split: Readonly<{ periods: readonly Readonly<{ label: string }>[]; more_periods: boolean; inside: AdherenceCounts; outside: AdherenceCounts }> | null;
}>;

/** A tool result as the host hands it to the view. */
export type ToolResult = Readonly<{
  isError?: boolean;
  content?: readonly Readonly<{ type: string; text?: string }>[];
  structuredContent?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}>;

export type ToolErrorBody = Readonly<{ code?: string; retry_after_seconds?: number | null }>;

/** The server tools the views call. Nothing else. */
export type ViewToolName = "show_day" | "show_needs_decision" | "preview_behavior" | "show_adherence" | "create_behavior" | "update_behavior" | "set_occurrence_status" | "set_parent_occurrence_status" | "update_occurrence_note"
  | "update_day_note" | "move_occurrence_for_day" | "revert_occurrence_move" | "add_opportunity_occurrence" | "remove_opportunity_occurrence";

/** What the view needs from its host. `@modelcontextprotocol/ext-apps` implements it in `bridge.ts`. */
export interface Bridge {
  callTool(name: ViewToolName, args: Record<string, unknown>): Promise<ToolResult>;
  updateModelContext(text: string): Promise<void>;
}

/** Opens the view's connection to its host. `bridge.ts` implements it. */
export type ConnectHost = (handlers: Readonly<{
  /** The result of the tool call that opened the view. */
  onResult(result: ToolResult): void;
  /** The host cancelled the tool call, so no result will come. */
  onCancelled(): void;
}>) => Promise<Bridge>;

export type HostTheme = "light" | "dark";
