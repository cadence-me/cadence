/**
 * The Needs decision view's reads (Ticket 434). `show_needs_decision` returns one page of
 * days, newest first. The view keeps the pages it has loaded and reads all of them again
 * after a write.
 */
import catalog from "../../core/src/notices/catalog/needs-decision-view.json";
import type { Bridge, NeedsDecision, ToolResult } from "./contract";
import { applyResult, clearedState, rateLimited, toolError, type ActionResult, type ViewSource, type ViewState } from "./model";
import { words } from "./words";

export const { text: needsDecisionNotice, alert: needsDecisionAlert } = words(catalog);

/** The most days one call returns (`max_days` in lib/mcp/apps/show-needs-decision.ts). */
const MAX_DAYS_PER_CALL = 14;

function parse(value: unknown): NeedsDecision | null {
  const page = value as Partial<NeedsDecision> | null | undefined;
  return page && Array.isArray(page.days) && typeof page.total_count === "number" ? (page as NeedsDecision) : null;
}

/** The loaded days followed by an earlier page. The count and the paging are the later read's. */
function appendPage(loaded: NeedsDecision, page: NeedsDecision): NeedsDecision {
  return { ...page, before_local_date: loaded.before_local_date, days: [...loaded.days, ...page.days] };
}

const pageArguments = (before: string | null, maxDays?: number) => ({
  ...(before ? { before_local_date: before } : {}),
  ...(maxDays ? { max_days: maxDays } : {}),
});

/** Reads the loaded days again, in as many pages as they need. */
async function reread(bridge: Bridge, loaded: NeedsDecision | null): Promise<ToolResult> {
  const earliest = loaded?.days.at(-1)?.local_date;
  let days = loaded?.days.length ?? 0;
  const read = (before: string | null) => bridge.callTool("show_needs_decision", pageArguments(before, days > 0 ? Math.min(days, MAX_DAYS_PER_CALL) : undefined));
  let result = await read(loaded?.before_local_date ?? null);
  let merged = toolError(result) ? null : parse(result.structuredContent);
  while (merged && earliest && merged.next_before_local_date && merged.next_before_local_date > earliest) {
    days = Math.max(1, (loaded?.days.length ?? 0) - merged.days.length);
    result = await read(merged.next_before_local_date);
    const page = toolError(result) ? null : parse(result.structuredContent);
    merged = page && page.days.length > 0 ? appendPage(merged, page) : null;
  }
  return merged ? { ...result, structuredContent: merged as unknown as Record<string, unknown> } : result;
}

export const NEEDS_DECISION_SOURCE: ViewSource<NeedsDecision> = {
  name: "Cadence Needs decision view",
  parse,
  reread,
  reloadFailed: needsDecisionAlert("needs-decision-view.reload-failed"),
};

/** Adds the next earlier page to the days on screen. A failure keeps them and says so. */
export async function loadEarlier(bridge: Bridge, state: ViewState<NeedsDecision>): Promise<ActionResult<NeedsDecision>> {
  const cleared = clearedState(state);
  const failed: ActionResult<NeedsDecision> = { state: { ...cleared, notice: needsDecisionAlert("needs-decision-view.earlier-failed") }, outcome: "not_saved" };
  const loaded = state.data;
  if (!loaded?.next_before_local_date) return { state: cleared, outcome: "saved" };
  let result: ToolResult;
  try {
    result = await bridge.callTool("show_needs_decision", pageArguments(loaded.next_before_local_date));
  } catch {
    return failed;
  }
  const error = toolError(result);
  if (error?.code === "rate_limited") {
    return rateLimited(cleared, error, (seconds) => needsDecisionAlert("needs-decision-view.earlier-limited", { seconds }));
  }
  const next = applyResult(NEEDS_DECISION_SOURCE, cleared, result);
  return next?.data ? { state: { ...next, data: appendPage(loaded, next.data) }, outcome: "saved" } : failed;
}

export function findOccurrence(data: NeedsDecision, id: string) {
  for (const day of data.days) {
    const found = day.occurrences.find((occurrence) => occurrence.id === id);
    if (found) return found;
  }
  return undefined;
}
