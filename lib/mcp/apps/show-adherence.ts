/**
 * `show_adherence`: the read tool behind the "Cadence adherence" view (Ticket 436, D44).
 * It is `get_adherence_summary` over a named range. It writes nothing and computes no streak.
 */
import {
  adherenceCounts, ADHERENCE_DEFINITION, array, boolean, integer, literal, localDate, nullable, object, optional, periodSummaryOutput, root, string,
  timezone, uuid, INTEGRATION_LIMITS as L, type Infer, type JsonSchemaObject,
} from "@cadence/core/integration";
import { getIntegrationAdherenceReview } from "@/lib/services/integration-adherence.service";
import { ADHERENCE_VIEW_URI, SHOW_ADHERENCE_TOOL_NAME } from "./config";
import { defineViewTool } from "./view-tool";

const showAdherenceInput = root(object({
  days: optional(integer({ minimum: 1, maximum: L.maxAdherenceRangeDays, description: "The last N days, today included. Default 7. Leave out when sending dates." })),
  start_local_date: optional(localDate("First local date, inclusive. Needs `end_local_date`.")),
  end_local_date: optional(localDate(`Last local date, inclusive. The range covers at most ${L.maxAdherenceRangeDays} days.`)),
}));

const showAdherenceOutput = root(object({
  timezone: timezone(),
  today_local_date: localDate(),
  start_local_date: localDate(),
  end_local_date: localDate(),
  days: nullable(integer({ minimum: 1, description: "Set when the range is the last N days. Null for explicit dates." })),
  adherence_definition: literal(ADHERENCE_DEFINITION),
  overall: object(adherenceCounts),
  behaviors: array(object({ behavior_id: uuid(), behavior_title: string(), ...adherenceCounts }), {
    description: "Behaviors with a scheduled Occurrence in the range, most resolved Occurrences first.",
  }),
  period_split: nullable(object({
    periods: array(periodSummaryOutput, { maxItems: L.maxEmbeddedPeriods, description: "Periods that overlap the range, earliest first." }),
    more_periods: boolean({ description: "True when more Periods overlap the range than `periods` returns." }),
    inside: object(adherenceCounts, { description: "Counts on dates that at least one Period covers." }),
    outside: object(adherenceCounts, { description: "Counts on every other date in the range." }),
  }), { description: "The overall counts split by the user's Periods. Null when no Period overlaps the range." }),
}));

export type ShowAdherenceOutput = Infer<typeof showAdherenceOutput>;
export const SHOW_ADHERENCE_OUTPUT_SCHEMA: JsonSchemaObject = showAdherenceOutput.schema;

export const showAdherenceTool = defineViewTool({
  name: SHOW_ADHERENCE_TOOL_NAME,
  title: "Show adherence",
  description:
    `Shows how the person did over a week, a month or any range up to ${L.maxAdherenceRangeDays} days as an interactive, read-only view: adherence overall and per Behavior, and inside and outside their Periods. ${ADHERENCE_DEFINITION} Use it for "how am I doing" questions. Clients without views get the same data as JSON. Cadence does not compute streaks.`,
  viewUri: ADHERENCE_VIEW_URI,
  input: showAdherenceInput,
  output: showAdherenceOutput,
  read: getIntegrationAdherenceReview,
  tooLarge: "This review is too large to show. Use get_adherence_summary with behavior_ids.",
});
