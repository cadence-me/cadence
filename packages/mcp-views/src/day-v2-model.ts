/**
 * The Day view v2's reads and the writes it adds to v1 (Ticket 437): the day note, Move and
 * Undo for today, and adding or removing an opportunity. The server decides every rule and
 * finds the free times.
 */
import catalog from "../../core/src/notices/catalog/day-view-v2.json";
import type { Bridge, DayOccurrence, DayV2, Opportunity, ToolResult } from "./contract";
import { parseDay } from "./DayHeading";
import { clockLabel } from "./format";
import { applyResult, clearedState, rateLimited, toolError, type ActionResult, type ViewSource, type ViewState, type Write } from "./model";
import type { NoteBase } from "./occurrences";
import { noticeAlert } from "./strings";
import { words } from "./words";

export const { text: dayNotice, alert: dayAlert } = words(catalog);

const VIEW_NAME = "Cadence day view";

const showDay = (bridge: Bridge, day: DayV2 | null, moveOptionsFor?: string) => bridge.callTool("show_day", {
  ...(day ? { date: day.local_date } : {}),
  ...(moveOptionsFor ? { move_options_for: moveOptionsFor } : {}),
});

export const DAY_V2_SOURCE: ViewSource<DayV2> = {
  name: VIEW_NAME,
  parse(value) {
    const day = parseDay<DayV2>(value);
    return day && Array.isArray(day.opportunities?.behaviors) ? day : null;
  },
  // An open Move panel gets its times again, because any change can take or free one.
  reread: (bridge, day) => showDay(bridge, day, day?.move_options?.occurrence_id),
  reloadFailed: noticeAlert("day-view.reload-failed"),
  refused: (reason) => dayAlert("day-view-v2.refused", { reason }),
};

/** Reads the day again with the free times of one Occurrence. A failure keeps the day on screen. */
export const readMoveOptions = (id: string) => async (bridge: Bridge, state: ViewState<DayV2>): Promise<ActionResult<DayV2>> => {
  const cleared = clearedState(state);
  const failed: ActionResult<DayV2> = { state: { ...cleared, notice: dayAlert("day-view-v2.times-failed") }, outcome: "not_saved" };
  let result: ToolResult;
  try {
    result = await showDay(bridge, state.data, id);
  } catch {
    return failed;
  }
  const error = toolError(result);
  if (error?.code === "rate_limited") return rateLimited(cleared, error, (seconds) => noticeAlert("day-view.rate-limited", { seconds }));
  const next = applyResult(DAY_V2_SOURCE, cleared, result);
  return next ? { state: next, outcome: "saved" } : failed;
};

/** Move is offered on today's Unresolved items with one time. A step moves with its routine in Cadence. */
export const canMove = (day: DayV2, occurrence: DayOccurrence, step: boolean): boolean =>
  day.is_today && !step && occurrence.status === "unresolved" && occurrence.schedule.kind === "exact";

/** Cadence keeps an added item that is marked or has a note. It can refuse others, and says why. */
export const canRemove = (occurrence: DayOccurrence): boolean =>
  occurrence.origin === "opportunity" && occurrence.status === "unresolved" && !occurrence.note;

export const moveWrite = (occurrence: DayOccurrence, startTime: string): Write => ({
  tool: "move_occurrence_for_day",
  args: { occurrence_id: occurrence.id, start_time: startTime, expected_revision: occurrence.revision },
  contextLine: `${occurrence.behavior_title}: moved to ${clockLabel(startTime)} for today only (by the person in the ${VIEW_NAME})`,
});

export const undoMoveWrite = (occurrence: DayOccurrence): Write => ({
  tool: "revert_occurrence_move",
  args: { occurrence_id: occurrence.id, expected_revision: occurrence.revision },
  contextLine: `${occurrence.behavior_title}: latest move undone (by the person in the ${VIEW_NAME})`,
});

/** `startTime` null logs it as done now. */
export const addOpportunityWrite = (opportunity: Opportunity, startTime: string | null): Write => ({
  tool: "add_opportunity_occurrence",
  args: { behavior_id: opportunity.behavior_id, ...(startTime === null ? { mark_completed: true } : { start_time: startTime }) },
  contextLine: startTime === null
    ? `${opportunity.title}: added to today and marked Completed (by the person in the ${VIEW_NAME})`
    : `${opportunity.title}: added to today at ${clockLabel(startTime)} (by the person in the ${VIEW_NAME})`,
});

export const removeOpportunityWrite = (occurrence: DayOccurrence): Write => ({
  tool: "remove_opportunity_occurrence",
  args: { occurrence_id: occurrence.id, expected_revision: occurrence.revision },
  contextLine: `${occurrence.behavior_title}: removed from the day (by the person in the ${VIEW_NAME})`,
});

/** Stands for the day note where the view's state names a note's item. No Occurrence has this id. */
export const DAY_NOTE_ID = "day-note";
export const dayNoteBase = (day: DayV2): NoteBase<string | null> => ({ id: DAY_NOTE_ID, note: day.day_note, revision: day.day_note_revision });

/**
 * `update_day_note` without a revision overwrites whatever is saved. A date that had no
 * note has no revision to send, so the view first checks that it still has none.
 */
export const dayNoteWrite = (day: DayV2, note: string, revision: string | null): Write => ({
  tool: "update_day_note",
  args: { local_date: day.local_date, note, ...(revision === null ? {} : { expected_revision: revision }) },
  contextLine: `Day note for ${day.local_date} saved (by the person in the ${VIEW_NAME})`,
  note: { id: DAY_NOTE_ID, cleared: note.trim() === "" },
  ...(revision === null ? { stillApplies: (now: unknown) => { const saved = (now as DayV2 | null)?.day_note ?? null; return saved === null || saved === note; } } : {}),
});
