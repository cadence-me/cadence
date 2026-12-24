import { INTEGRATION_LIMITS as L, type IntegrationOperationOutput } from "@cadence/core/integration";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { withConnectorCompletion, type ViewOccurrence } from "./integration-day.service";
import { readIntegrationNeedsDecisionTimeline } from "./integration-read.service";

type TimelineOutput = IntegrationOperationOutput<"get_timeline">;

/** Needs decision by date, as the MCP `show_needs_decision` transport tool returns it (Ticket 434, D44). */
export type IntegrationNeedsDecision = {
  timezone: string;
  today_local_date: string;
  lookback_start_local_date: string;
  /** Every outstanding item in the lookback, not only the days returned. `truncated` means more exist than it states. */
  total_count: number;
  truncated: boolean;
  /** The bound this page used, so a view can read the same page again. */
  before_local_date: string | null;
  has_more_days: boolean;
  next_before_local_date: string | null;
  /** Newest first. */
  days: Array<{
    local_date: string;
    occurrences: ViewOccurrence[];
    parent_groups: NonNullable<TimelineOutput["days"][number]["parent_groups"]>;
  }>;
  freshness: TimelineOutput["freshness"];
};

export const NEEDS_DECISION_DEFAULT_DAYS = 5;

/**
 * One page of Needs decision. The days and their items are the Timeline's: outstanding
 * items, plus earlier items decided today, which stay so the person can change them.
 */
export async function getIntegrationNeedsDecision(
  context: IntegrationContext, input: { max_days?: number; before_local_date?: string },
): Promise<IntegrationNeedsDecision> {
  const { days, ...timeline } = await readIntegrationNeedsDecisionTimeline(context);
  const outstanding = days.reduce((sum, day) => sum + day.unresolvedCount, 0);
  const before = input.before_local_date ?? null;
  const earlier = days
    .filter((day) => before === null || day.local_date < before)
    .sort((a, b) => (a.local_date < b.local_date ? 1 : -1));
  const shown = earlier.slice(0, input.max_days ?? NEEDS_DECISION_DEFAULT_DAYS);
  const labelled = await withConnectorCompletion(context, shown.flatMap((day) => day.occurrences), timeline.timezone);
  const byId = new Map(labelled.map((occurrence) => [occurrence.id, occurrence]));
  const more = earlier.length > shown.length;
  return {
    timezone: timeline.timezone, today_local_date: timeline.today_local_date, lookback_start_local_date: timeline.lookback_start_local_date,
    total_count: Math.min(outstanding, L.maxNeedsDecisionItems), truncated: outstanding > L.maxNeedsDecisionItems,
    before_local_date: before, has_more_days: more, next_before_local_date: more ? shown.at(-1)!.local_date : null,
    days: shown.map((day) => ({
      local_date: day.local_date, occurrences: day.occurrences.map((row) => byId.get(row.id)!), parent_groups: day.parent_groups,
    })),
    freshness: timeline.freshness,
  };
}
