/**
 * The Behavior preview's reads and its one write (Ticket 435). `preview_behavior` checks a
 * proposal and returns the exact call that saves it. An edit asks for a new preview, so the
 * person always confirms words that came from the server.
 */
import catalog from "../../core/src/notices/catalog/behavior-preview-view.json";
import { BEHAVIORS_WRITE_SCOPE, type BehaviorPreview, type Bridge, type ToolResult, type Weekday } from "./contract";
import { applyResult, clearedState, rateLimited, toolError, type ActionResult, type ViewSource, type ViewState, type Write } from "./model";
import { noticeAlert } from "./strings";
import { words } from "./words";

export const { text: previewNotice, alert: previewAlert } = words(catalog);

/** `closed` ends the view's controls: the proposal was saved, or its key was already used. */
export type PreviewData = BehaviorPreview & Readonly<{ closed?: "saved" | "used" }>;
type Arguments = BehaviorPreview["write"]["arguments"];

/** What the person typed over the parts the server lets them edit. */
export type Draft = Readonly<{ title: string; time: string | null; days: readonly Weekday[] | null; opportunity: boolean | null }>;

function parse(value: unknown): PreviewData | null {
  const preview = value as Partial<BehaviorPreview> | null | undefined;
  return preview && Array.isArray(preview.details) && preview.write && preview.edit ? (preview as BehaviorPreview) : null;
}

/** The proposal's own fields. The server adds the current revision to an update itself. */
function proposalOf(write: BehaviorPreview["write"], args: Arguments): Record<string, unknown> {
  if (write.tool === "create_behavior") return { create: args };
  const update = { ...args };
  delete update.expected_revision;
  return { update };
}

/** Checks `args` as this view's proposal. The proposal keeps its id, so it still creates at most one Behavior. */
async function readPreview(bridge: Bridge, data: PreviewData, args: Arguments): Promise<ToolResult> {
  const result = await bridge.callTool("preview_behavior", proposalOf(data.write, args));
  return toolError(result) || !result.structuredContent ? result
    : { ...result, structuredContent: { ...result.structuredContent, proposal_id: data.proposal_id } };
}

export const BEHAVIOR_PREVIEW_SOURCE: ViewSource<PreviewData> = {
  name: "Cadence Behavior preview",
  writeScope: BEHAVIORS_WRITE_SCOPE,
  parse,
  reread: async (bridge, data) => (data ? readPreview(bridge, data, data.write.arguments) : {}),
  reloadFailed: previewAlert("behavior-preview.unavailable"),
  afterSave: (data) => ({ ...data, closed: "saved" }),
};

export const draftOf = ({ edit }: BehaviorPreview): Draft =>
  ({ title: edit.title, time: edit.start_time, days: edit.days_of_week, opportunity: edit.is_opportunity });

export const sameDraft = (a: Draft, b: Draft): boolean =>
  a.title === b.title && a.time === b.time && a.opportunity === b.opportunity && [...a.days ?? []].sort().join() === [...b.days ?? []].sort().join();

/** The proposal with the person's edits. Only what they changed is added. */
function editedArguments(data: PreviewData, draft: Draft): Arguments {
  const { edit } = data;
  const args: Record<string, unknown> = { ...data.write.arguments };
  if (draft.title !== edit.title) args.title = draft.title;
  if (draft.opportunity !== edit.is_opportunity) args.is_opportunity = draft.opportunity;
  const daysChanged = draft.days !== null && draft.days !== edit.days_of_week;
  if (edit.schedules && (draft.time !== edit.start_time || daysChanged)) {
    args.schedules = edit.schedules.map((schedule) => ({
      ...schedule,
      recurrence: daysChanged ? { ...schedule.recurrence, days_of_week: draft.days } : schedule.recurrence,
      time_entries: draft.time === edit.start_time ? schedule.time_entries : schedule.time_entries.map((entry) => ({ ...entry, start_time: draft.time })),
    }));
  }
  return args;
}

type Action = (bridge: Bridge, state: ViewState<PreviewData>) => Promise<ActionResult<PreviewData>>;

/** Shows `args` as the proposal. A refusal or a failure keeps the last checked proposal on screen. */
const previewOf = (argsOf: (data: PreviewData) => Arguments): Action => async (bridge, state) => {
  const cleared = clearedState(state);
  const failed = (id: "behavior-preview.edit-refused" | "behavior-preview.edit-failed"): ActionResult<PreviewData> =>
    ({ state: { ...cleared, notice: previewAlert(id) }, outcome: "not_saved" });
  if (!state.data) return failed("behavior-preview.edit-failed");
  let result: ToolResult;
  try {
    result = await readPreview(bridge, state.data, argsOf(state.data));
  } catch {
    return failed("behavior-preview.edit-failed");
  }
  const error = toolError(result);
  if (error?.code === "rate_limited") return rateLimited(cleared, error, (seconds) => noticeAlert("day-view.rate-limited", { seconds }));
  if (error?.code === "invalid_input" || error?.code === "invalid_state") return failed("behavior-preview.edit-refused");
  const next = applyResult(BEHAVIOR_PREVIEW_SOURCE, cleared, result);
  return next ? { state: next, outcome: "saved" } : failed("behavior-preview.edit-failed");
};

export const previewEdit = (draft: Draft): Action => previewOf((data) => editedArguments(data, draft));
export const previewArguments = (args: Arguments): Action => previewOf(() => args);

export const changesNothing = (data: BehaviorPreview): boolean => data.mode === "update" && !data.details.some((detail) => detail.changed);

export function saveWrite(data: PreviewData): Write {
  const { tool, arguments: args } = data.write;
  return {
    tool, args,
    contextLine: tool === "create_behavior"
      ? `${data.title}: Behavior created (confirmed by the person in the Cadence Behavior preview). Do not create it again.`
      : `${data.title}: changes saved (confirmed by the person in the Cadence Behavior preview). Do not send them again.`,
    // One proposal makes one Behavior, also when the conversation is opened again and the button is pressed twice.
    ...(tool === "create_behavior" ? { key: `view-${data.proposal_id.replaceAll("-", "")}` } : {}),
  };
}

/** The view after a save attempt, where the general outcome is not the whole answer. */
export function afterSaveAttempt(result: ActionResult<PreviewData>): Partial<ViewState<PreviewData>> | null {
  const { data } = result.state;
  if (!data || result.outcome !== "not_saved") return null;
  if (result.code === "idempotency_key_reused") return { data: { ...data, closed: "used" }, notice: previewAlert("behavior-preview.already-used") };
  // The reply was lost but the re-read shows the edit in place: it was saved.
  return changesNothing(data) ? { data: { ...data, closed: "saved" }, notice: null } : null;
}
