/**
 * `preview_behavior`: the read tool behind the "Cadence Behavior preview" view (Ticket 435,
 * D44). It checks a proposed create or update with the write's own rules and saves nothing.
 *
 * The input is the write's input without the fields the view does not show (the place, a
 * step's description, positions, a changed parent, external ids, the deprecated end date).
 * They are refused, not dropped, so a click never saves something unseen.
 */
import {
  array, behaviorDescriptionInput, behaviorTitleInput, boolean, defaultDurationInput, enumOf, literal, localDate, localTime, nullable,
  object, oneOf, optional, remindersInput, revision, root, schedulesInput, string, uuid, INTEGRATION_LIMITS, type Infer, type JsonSchemaObject,
} from "@cadence/core/integration";
import { BEHAVIOR_PREVIEW_FIELDS } from "@cadence/core/resolvers/behavior-preview.resolver";
import { WEEKDAYS } from "@cadence/core/types/recurrence";
import { getIntegrationBehaviorPreview } from "@/lib/services/integration-behavior-preview.service";
import { BEHAVIOR_PREVIEW_VIEW_URI, PREVIEW_BEHAVIOR_TOOL_NAME } from "./config";
import { defineViewTool } from "./view-tool";

const createProposal = object({
  title: behaviorTitleInput(),
  description: optional(behaviorDescriptionInput()),
  category_id: optional(nullable(uuid("Category id from list_categories."))),
  schedules: optional(schedulesInput),
  is_opportunity: optional(boolean({ description: "Available as an opportunity. Required true for empty schedules." })),
  reminders: optional(remindersInput),
  default_duration_minutes: optional(defaultDurationInput()),
  parent_behavior_id: optional(uuid("Optional parent Behavior: the new Behavior becomes its sub-behavior.")),
  inherit_parent_schedule: optional(boolean({ description: "With parent_behavior_id: true (the default) follows the parent's schedule and takes no `schedules`." })),
  sub_behaviors: optional(array(object({
    title: behaviorTitleInput(),
    inherit_parent_schedule: optional(boolean({ description: "True (the default) follows the parent's schedule and takes no `schedules`; false needs `schedules`." })),
    schedules: optional(schedulesInput),
  }), { minItems: 1, maxItems: INTEGRATION_LIMITS.maxInlineSubBehaviors, description: "Steps to create with this Behavior, in order." })),
  end_on: optional(localDate("Optional last local day the Behavior runs.")),
  end_time: optional(localTime("Optional local time on end_on when it stops.")),
}, { description: "A new Behavior, with the fields create_behavior takes." });

const updateFields = {
  behavior_id: uuid("The Behavior to change."),
  title: optional(behaviorTitleInput()),
  description: optional(nullable(behaviorDescriptionInput(), { description: "New description, or null to clear it." })),
  category_id: optional(nullable(uuid(), { description: "New category id, or null for no category." })),
  schedules: optional(schedulesInput),
  is_opportunity: optional(boolean({ description: "Available as an opportunity, or not." })),
  reminders: optional(remindersInput),
  default_duration_minutes: optional(nullable(defaultDurationInput(), { description: "New length in minutes, or null to clear it." })),
  end_on: optional(nullable(localDate(), { description: "New last local day, or null to clear the end." })),
  end_time: optional(nullable(localTime(), { description: "New local stop time on end_on, or null for the end of that day." })),
};

const previewBehaviorInput = root(object({
  create: optional(createProposal),
  update: optional(object(updateFields, { description: "Changes to one Behavior, with the fields update_behavior takes. Send only what changes." })),
}, { description: "Send `create` or `update`, not both." }));

const previewBehaviorOutput = root(object({
  mode: enumOf(["create", "update"] as const),
  proposal_id: uuid("Names this proposal."),
  title: string(),
  details: array(object({
    field: enumOf(BEHAVIOR_PREVIEW_FIELDS),
    value: nullable(string(), { description: "Plain words. Null when the Behavior has none." }),
    previous: nullable(string(), { description: "What Cadence holds now. Null for a new Behavior." }),
    changed: boolean(),
  }), { description: "What the Behavior would be. An update with no changed row would change nothing." }),
  steps: array(object({ title: string(), follows_parent: boolean(), schedule: nullable(string()) }), { description: "Its sub-behaviors, in order." }),
  edit: object({
    title: string(),
    start_time: nullable(localTime()),
    days_of_week: nullable(array(enumOf(WEEKDAYS))),
    is_opportunity: nullable(boolean()),
    schedules: nullable(schedulesInput),
  }, { description: "What the person can edit in the view. Null means the part needs the full form in Cadence." }),
  write: oneOf([
    object({ tool: literal("create_behavior"), arguments: createProposal }),
    object({ tool: literal("update_behavior"), arguments: object({ ...updateFields, expected_revision: revision() }) }),
  ], { description: "The call that saves this proposal. Send it only after the person confirms." }),
}));

export type PreviewBehaviorOutput = Infer<typeof previewBehaviorOutput>;
export const PREVIEW_BEHAVIOR_INPUT_SCHEMA: JsonSchemaObject = previewBehaviorInput.schema;
export const PREVIEW_BEHAVIOR_OUTPUT_SCHEMA: JsonSchemaObject = previewBehaviorOutput.schema;

export const previewBehaviorTool = defineViewTool({
  name: PREVIEW_BEHAVIOR_TOOL_NAME,
  title: "Preview a Behavior",
  description:
    "Checks a proposed new Behavior or a change to one and shows it as an interactive view, where the person can adjust it and press Create Behavior or Save changes. Saves nothing itself. Use it before create_behavior or update_behavior when the person describes a habit, routine or schedule change. In a client that shows the view, the view saves it: do not also call create_behavior or update_behavior. In a client without views, tell the person what `details` says and, once they agree, send `write`. It takes no place: Cadence's own form sets that.",
  viewUri: BEHAVIOR_PREVIEW_VIEW_URI,
  input: previewBehaviorInput,
  output: previewBehaviorOutput,
  errors: ["service_unavailable", "invalid_input", "not_found", "invalid_state"],
  read: getIntegrationBehaviorPreview,
  tooLarge: "This Behavior is too large to preview. Use create_behavior or update_behavior after the person confirms.",
});
