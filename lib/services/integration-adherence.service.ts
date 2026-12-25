import { INTEGRATION_LIMITS as L, type IntegrationOperationOutput } from "@cadence/core/integration";
import { resolveAdherenceReviewRange, resolveAdherenceReviewRows, type AdherenceReviewRequest } from "@cadence/core/resolvers/adherence-review.resolver";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { IntegrationReadError, readIntegrationAdherence } from "./integration-read.service";

type AdherenceSummary = IntegrationOperationOutput<"get_adherence_summary">;

/** An adherence review, as the MCP `show_adherence` transport tool returns it (Ticket 436, D44). */
export type IntegrationAdherenceReview = Omit<AdherenceSummary, "behaviors"> & {
  today_local_date: string;
  /** Set when the range is the last N days, today included. Null for explicit dates. */
  days: number | null;
  behaviors: Array<Omit<AdherenceSummary["behaviors"][number], "state">>;
};

/** `get_adherence_summary` over a range named by its dates or by a number of days. */
export async function getIntegrationAdherenceReview(context: IntegrationContext, input: AdherenceReviewRequest): Promise<IntegrationAdherenceReview> {
  let days: number | null = null;
  const { today, summary } = await readIntegrationAdherence(context, (todayLocalDate) => {
    const resolved = resolveAdherenceReviewRange(input, todayLocalDate, L.maxAdherenceRangeDays);
    if (!resolved.ok) {
      throw new IntegrationReadError("invalid_input", `Some tool input is invalid: ${resolved.field} ${resolved.message}.`,
        { fieldErrors: [{ path: `$.${resolved.field}`, message: resolved.message }] });
    }
    days = resolved.range.days;
    return { start_local_date: resolved.range.start_local_date, end_local_date: resolved.range.end_local_date };
  });
  return {
    ...summary, today_local_date: today, days,
    behaviors: resolveAdherenceReviewRows(summary.behaviors).map(({ state: _state, ...row }) => row),
  };
}
