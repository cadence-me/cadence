import { Temporal } from "@js-temporal/polyfill";

/** The dates a review covers when the caller names none: today and the six days before it. */
export const ADHERENCE_REVIEW_DEFAULT_DAYS = 7;

export type AdherenceReviewRequest = Readonly<{ days?: number; start_local_date?: string; end_local_date?: string }>;
/** `days` is set when the range is "the last N days", so a view can mark that choice. */
export type AdherenceReviewRange = Readonly<{ start_local_date: string; end_local_date: string; days: number | null }>;

/**
 * The inclusive range of a review. `days` counts back from today, today included, as
 * Behavior analytics does. Explicit dates must come as a pair, in order, without `days`.
 */
export function resolveAdherenceReviewRange(request: AdherenceReviewRequest, today: string, maxDays: number):
  { ok: true; range: AdherenceReviewRange } | { ok: false; field: "days" | "start_local_date" | "end_local_date"; message: string } {
  const { start_local_date: start, end_local_date: end } = request;
  if (start === undefined && end === undefined) {
    const days = request.days ?? ADHERENCE_REVIEW_DEFAULT_DAYS;
    return { ok: true, range: { start_local_date: Temporal.PlainDate.from(today).subtract({ days: days - 1 }).toString(), end_local_date: today, days } };
  }
  if (request.days !== undefined) return { ok: false, field: "days", message: "cannot be used with start_local_date and end_local_date" };
  if (start === undefined) return { ok: false, field: "start_local_date", message: "is required with end_local_date" };
  if (end === undefined) return { ok: false, field: "end_local_date", message: "is required with start_local_date" };
  const covered = Temporal.PlainDate.from(start).until(Temporal.PlainDate.from(end), { largestUnit: "days" }).days + 1;
  if (covered < 1) return { ok: false, field: "end_local_date", message: "must be on or after start_local_date" };
  if (covered > maxDays) return { ok: false, field: "end_local_date", message: `range covers ${covered} days; the limit is ${maxDays}` };
  return { ok: true, range: { start_local_date: start, end_local_date: end, days: null } };
}

type Counted = Readonly<{ behavior_title: string; completed: number; not_completed: number; unresolved: number }>;

/** The Behaviors a review lists: those with a scheduled Occurrence in the range, most resolved first, then by title. */
export function resolveAdherenceReviewRows<Row extends Counted>(rows: readonly Row[]): Row[] {
  const resolved = (row: Counted) => row.completed + row.not_completed;
  return rows.filter((row) => resolved(row) + row.unresolved > 0)
    .sort((a, b) => resolved(b) - resolved(a) || a.behavior_title.localeCompare(b.behavior_title, "en-US"));
}
