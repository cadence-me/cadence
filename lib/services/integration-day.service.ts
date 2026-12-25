import { Temporal } from "@js-temporal/polyfill";
import { INTEGRATION_LIMITS as L, type IntegrationOperationOutput } from "@cadence/core/integration";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { readIntegrationDayTimeline, IntegrationReadError } from "./integration-read.service";
import { suggestOccurrenceMoveTimes } from "./occurrence-move.service";
import { readTimelineSourceEvidence } from "./timeline-source-evidence.service";

type TimelineOutput = IntegrationOperationOutput<"get_timeline">;
type TimelineDayOutput = TimelineOutput["days"][number];
type TimelineOccurrence = TimelineDayOutput["occurrences"][number];

/** An Occurrence as the MCP Apps views show it. */
export type ViewOccurrence = TimelineOccurrence & {
  /** Set only while the Occurrence is Completed and its latest status event is a connector's. */
  connector_completion: { source: string; source_label: string } | null;
};

/** Adds each Occurrence's connector label. The Day and Needs decision views share it. */
export async function withConnectorCompletion(
  context: IntegrationContext, occurrences: readonly TimelineOccurrence[], timezone: string,
): Promise<ViewOccurrence[]> {
  const evidence = await readTimelineSourceEvidence(context.supabase, context.userId, occurrences, timezone);
  return occurrences.map((occurrence) => {
    const found = evidence[occurrence.id];
    // `fromConnector` is the resolver's rule: Completed, and the latest status event is the connector's.
    return { ...occurrence, connector_completion: found?.fromConnector ? { source: found.source, source_label: found.sourceLabel } : null };
  });
}

/** One day as the MCP `show_day` transport tool returns it (Ticket 376, D36). */
export type IntegrationDay = {
  local_date: string;
  is_today: boolean;
  timezone: string;
  today_local_date: string;
  day_note: string | null;
  occurrences: ViewOccurrence[];
  parent_groups: NonNullable<TimelineDayOutput["parent_groups"]>;
  /** A count, never a list. `truncated` means more exist than the count states. */
  needs_decision: { count: number; truncated: boolean };
  freshness: TimelineOutput["freshness"];
  day_note_revision: string | null;
  move_options: { occurrence_id: string; start_times: string[] } | null;
  opportunities: { behaviors: { behavior_id: string; title: string }[]; truncated: boolean };
};

/**
 * Free start times today for one Occurrence of the day, by the rule the Timeline's own
 * "Move for today" uses. An MCP client passes no Calendar events, so none is checked or named.
 */
async function moveOptions(context: IntegrationContext, occurrence: TimelineOccurrence | undefined, id: string) {
  if (!occurrence) return { occurrence_id: id, start_times: [] };
  const starts = await suggestOccurrenceMoveTimes(
    { supabase: context.supabase, userId: context.userId, now: Temporal.Instant.from(context.now.toISOString()) }, { occurrenceId: id });
  return { occurrence_id: id, start_times: starts.map((start) =>
    start.toZonedDateTimeISO(occurrence.timezone).toPlainTime().toString({ smallestUnit: "minute" })) };
}

/** The day view shares the Timeline read and exposes only the outstanding Needs decision count. */
export async function getIntegrationDay(context: IntegrationContext, input: { date?: string; move_options_for?: string }): Promise<IntegrationDay> {
  const timeline = await readIntegrationDayTimeline(context, input.date);
  const day = timeline.days[0];
  if (!day) throw new IntegrationReadError("service_unavailable", "Tracking data changed during this read. Retry the request.");
  return {
    local_date: day.local_date, is_today: day.is_today, timezone: timeline.timezone, today_local_date: timeline.today_local_date,
    day_note: day.day_note ?? null,
    occurrences: await withConnectorCompletion(context, day.occurrences, timeline.timezone),
    parent_groups: day.parent_groups ?? [],
    needs_decision: {
      count: Math.min(timeline.unresolvedCount, L.maxNeedsDecisionItems),
      truncated: timeline.unresolvedCount > L.maxNeedsDecisionItems,
    },
    freshness: timeline.freshness,
    day_note_revision: timeline.dayNoteRevision,
    move_options: input.move_options_for
      ? await moveOptions(context, day.occurrences.find((row) => row.id === input.move_options_for), input.move_options_for) : null,
    opportunities: {
      behaviors: timeline.opportunities.slice(0, L.defaultPageSize).map((row) => ({ behavior_id: row.id, title: row.title })),
      truncated: timeline.opportunities.length > L.defaultPageSize,
    },
  };
}
