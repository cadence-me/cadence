/**
 * `show_day`: the read tool behind the "Cadence day" view (Ticket 376, D36).
 *
 * The v1 schema is frozen in `docs/qa/2026-11-26-mcp-apps-spike.md`. Ticket 437 only adds
 * to it: `tests/mcp-apps-show-day.test.ts` compares these schemas, less the named
 * additions, with that note. This module holds the wire shape only. The day itself comes from `getIntegrationDay`.
 */
import {
  array, boolean, freshnessOutput, integer, localDate, localTime, nullable, object, optional, parentGroupOutput, root, string, timezone,
  uuid, type Infer, type JsonSchemaObject,
} from "@cadence/core/integration";
import { MOVE_ALTERNATIVES_LIMIT } from "@cadence/core/resolvers/move.resolver";
import { getIntegrationDay } from "@/lib/services/integration-day.service";
import { DAY_VIEW_V2_URI, SHOW_DAY_TOOL_NAME } from "./config";
import { defineViewTool, viewOccurrence } from "./view-tool";

const showDayInput = root(object({
  date: optional(localDate("Day to show. Defaults to today in the account timezone.")),
  move_options_for: optional(uuid("An Occurrence of this day. Its free start times today return in `move_options`.")),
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
  day_note_revision: nullable(string(), { description: "Revision to send with update_day_note. Null when the date never had a note." }),
  move_options: nullable(object({
    occurrence_id: uuid(),
    start_times: array(localTime(), { maxItems: MOVE_ALTERNATIVES_LIMIT, description: "Free start times today for move_occurrence_for_day, in the Occurrence's timezone. Calendar events are not checked. Empty when it cannot be moved." }),
  }), { description: "Set only when `move_options_for` was sent." }),
  opportunities: object({
    behaviors: array(object({ behavior_id: uuid(), title: string() })),
    truncated: boolean({ description: "True when more exist than the list holds." }),
  }, { description: "Running opportunity Behaviors that add_opportunity_occurrence can add. Empty for any day but today." }),
}));

export type ShowDayOutput = Infer<typeof showDayOutput>;
export const SHOW_DAY_INPUT_SCHEMA: JsonSchemaObject = showDayInput.schema;
export const SHOW_DAY_OUTPUT_SCHEMA: JsonSchemaObject = showDayOutput.schema;

export const showDayTool = defineViewTool({
  name: SHOW_DAY_TOOL_NAME,
  title: "Show day",
  description:
    "Shows one day in Cadence as an interactive view: that day's Occurrences with Completed, Not Completed, Note and Move for today, parent Behavior slots, the day note, opportunities to add to today, and how many earlier items need a decision. Defaults to today. Clients without views get the same data as JSON. Use get_timeline for several days or for the Needs decision list.",
  viewUri: DAY_VIEW_V2_URI,
  input: showDayInput,
  output: showDayOutput,
  read: getIntegrationDay,
  tooLarge: "This day is too large to show. Use list_occurrences with a page size.",
});
