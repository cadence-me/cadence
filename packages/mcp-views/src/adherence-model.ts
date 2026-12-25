/**
 * The adherence view's reads (Ticket 436). `show_adherence` returns every count and rate.
 * The view reads another range and sends no write.
 */
import catalog from "../../core/src/notices/catalog/adherence-view.json";
import type { Adherence, AdherenceCounts, Bridge, ToolResult } from "./contract";
import { applyResult, clearedState, rateLimited, toolError, type ActionResult, type ViewSource, type ViewState } from "./model";
import { words } from "./words";

export const { text: adherenceNotice, alert: adherenceAlert } = words(catalog);

export const ADHERENCE_SOURCE: ViewSource<Adherence> = {
  name: "Cadence adherence view",
  writeScope: null,
  parse(value) {
    const review = value as Partial<Adherence> | null | undefined;
    return review && review.overall && Array.isArray(review.behaviors) ? (review as Adherence) : null;
  },
  reread: (bridge, data) => bridge.callTool("show_adherence", data ? { start_local_date: data.start_local_date, end_local_date: data.end_local_date } : {}),
  reloadFailed: adherenceAlert("adherence-view.range-failed"),
};

/** Shows the last `days` days. A failure keeps the range on screen and says so. */
export const loadRange = (days: number) => async (bridge: Bridge, state: ViewState<Adherence>): Promise<ActionResult<Adherence>> => {
  const cleared = clearedState(state);
  const failed: ActionResult<Adherence> = { state: { ...cleared, notice: adherenceAlert("adherence-view.range-failed") }, outcome: "not_saved" };
  let result: ToolResult;
  try {
    result = await bridge.callTool("show_adherence", { days });
  } catch {
    return failed;
  }
  const error = toolError(result);
  if (error?.code === "rate_limited") {
    return rateLimited(cleared, error, (seconds) => adherenceAlert("adherence-view.range-limited", { seconds }));
  }
  const next = applyResult(ADHERENCE_SOURCE, cleared, result);
  return next ? { state: next, outcome: "saved" } : failed;
};

/** The server's rate as "79%", or "—" when nothing is resolved. */
export const rateText = ({ adherence_rate: rate }: AdherenceCounts) => (rate === null ? "—" : `${Math.round(rate * 100)}%`);
export const resolvedCount = (counts: AdherenceCounts) => counts.completed + counts.not_completed;
