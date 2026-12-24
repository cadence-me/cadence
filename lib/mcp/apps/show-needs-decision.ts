/**
 * `show_needs_decision`: the read tool behind the "Cadence Needs decision" view (Ticket
 * 434, D44). This module holds the wire shape and fits a page under the response cap. The
 * page itself comes from `getIntegrationNeedsDecision`.
 */
import {
  array, boolean, freshnessOutput, integer, localDate, nullable, object, optional, parentGroupOutput, root, timezone,
  INTEGRATION_LIMITS, type Infer, type JsonSchemaObject,
} from "@cadence/core/integration";
import { getIntegrationNeedsDecision, type IntegrationNeedsDecision } from "@/lib/services/integration-needs-decision.service";
import { NEEDS_DECISION_VIEW_URI, SHOW_NEEDS_DECISION_TOOL_NAME } from "./config";
import { defineViewTool, responseBytes, viewOccurrence } from "./view-tool";

const showNeedsDecisionInput = root(object({
  max_days: optional(integer({ minimum: 1, maximum: 14, description: "Most days to return. Default 5. A page holds fewer when its items are large." })),
  before_local_date: optional(localDate("Return only days before this date. Pass `next_before_local_date` to load earlier days.")),
}));

const showNeedsDecisionOutput = root(object({
  timezone: timezone(),
  today_local_date: localDate(),
  lookback_start_local_date: localDate("The earliest day Needs decision covers."),
  total_count: integer({ minimum: 0, description: "Unresolved Occurrences before today in the whole lookback window, not only in the days returned." }),
  truncated: boolean({ description: "True when more exist than the count states." }),
  before_local_date: nullable(localDate("The `before_local_date` this page used, or null.")),
  has_more_days: boolean({ description: "True when earlier days remain after the last day returned." }),
  next_before_local_date: nullable(localDate("Pass as `before_local_date` to load earlier days. Null when none remain.")),
  days: array(object({
    local_date: localDate(),
    occurrences: array(viewOccurrence, { description: "The day's Unresolved Occurrences, plus those the person decided today." }),
    parent_groups: array(parentGroupOutput, { description: "Parent Behavior slots over the Occurrences returned. Their Occurrences also appear in `occurrences`." }),
  }), { description: "Earlier days, newest first." }),
  freshness: freshnessOutput,
}));

export type ShowNeedsDecisionOutput = Infer<typeof showNeedsDecisionOutput>;
export const SHOW_NEEDS_DECISION_INPUT_SCHEMA: JsonSchemaObject = showNeedsDecisionInput.schema;
export const SHOW_NEEDS_DECISION_OUTPUT_SCHEMA: JsonSchemaObject = showNeedsDecisionOutput.schema;

/** Drops the earliest days until the page fits the response cap. The next page starts where this one ends. */
export function fitPage(page: IntegrationNeedsDecision, cap: number = INTEGRATION_LIMITS.maxResponseBytes): IntegrationNeedsDecision {
  let fitted = page;
  while (fitted.days.length > 1 && responseBytes(fitted) > cap) {
    const days = fitted.days.slice(0, -1);
    fitted = { ...fitted, days, has_more_days: true, next_before_local_date: days.at(-1)!.local_date };
  }
  return fitted;
}

export const showNeedsDecisionTool = defineViewTool({
  name: SHOW_NEEDS_DECISION_TOOL_NAME,
  title: "Show Needs decision",
  description:
    "Shows earlier Unresolved Occurrences in Cadence as an interactive view, grouped by date with the newest first, with Completed, Not Completed and Note. Use it when the person wants to catch up on past items. Items the person decided today stay listed so they can change them. Clients without views get the same data as JSON. Use show_day for one day.",
  viewUri: NEEDS_DECISION_VIEW_URI,
  input: showNeedsDecisionInput,
  output: showNeedsDecisionOutput,
  read: async (context, input) => fitPage(await getIntegrationNeedsDecision(context, input)),
  tooLarge: "This day is too large to show. Use list_occurrences with a page size.",
});
