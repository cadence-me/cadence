/**
 * `show_day`: the read tool behind the "Cadence day" view (Ticket 376, D36).
 *
 * The schema is frozen in `docs/qa/2026-11-26-mcp-apps-spike.md`;
 * `tests/mcp-apps-show-day.test.ts` compares these schemas with that note. This module
 * holds the wire shape only. The day itself comes from `getIntegrationDay`.
 */
import {
  array, boolean, freshnessOutput, integer, localDate, nullable, object, optional, parentGroupOutput, root, string, timezone,
  type Infer, type JsonSchemaObject,
} from "@cadence/core/integration";
import { getIntegrationDay } from "@/lib/services/integration-day.service";
import { DAY_VIEW_URI, SHOW_DAY_TOOL_NAME } from "./config";
import { defineViewTool, viewOccurrence } from "./view-tool";

const showDayInput = root(object({
  date: optional(localDate("Day to show. Defaults to today in the account timezone.")),
}));

const showDayOutput = root(object({
  local_date: localDate("The day shown."),
  is_today: boolean(),
  timezone: timezone(),
  today_local_date: localDate(),
  day_note: nullable(string({ description: "The person's day note for this date, or null." })),
  occurrences: array(viewOccurrence, { description: "Every Occurrence of the day, sub-behavior Occurrences included." }),
  parent_groups: array(parentGroupOutput, { description: "The day's parent Behavior slots. Their Occurrences also appear in `occurrences`." }),
  needs_decision: object({
    count: integer({ minimum: 0, description: "Unresolved Occurrences before today, within the lookback window. A count only." }),
    truncated: boolean({ description: "True when more exist than the count states." }),
  }),
  freshness: freshnessOutput,
}));

export type ShowDayOutput = Infer<typeof showDayOutput>;
export const SHOW_DAY_INPUT_SCHEMA: JsonSchemaObject = showDayInput.schema;
export const SHOW_DAY_OUTPUT_SCHEMA: JsonSchemaObject = showDayOutput.schema;

export const showDayTool = defineViewTool({
  name: SHOW_DAY_TOOL_NAME,
  title: "Show day",
  description:
    "Shows one day in Cadence as an interactive view: that day's Occurrences with Completed, Not Completed and Note, parent Behavior slots, the day note, and how many earlier items need a decision. Defaults to today. Clients without views get the same data as JSON. Use get_timeline for several days or for the Needs decision list.",
  viewUri: DAY_VIEW_URI,
  input: showDayInput,
  output: showDayOutput,
  read: getIntegrationDay,
  tooLarge: "This day is too large to show. Use list_occurrences with a page size.",
});
