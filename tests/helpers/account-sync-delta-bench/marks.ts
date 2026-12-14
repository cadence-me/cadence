/**
 * Ticket 410 benchmark: which open Occurrences one side marks on a simulated day (design §8.5,
 * "10 local + 10 web marks"). Pure, so the selection and the shortfall check are tested without
 * the local stack.
 */
export const MARKS_PER_SIDE = 10;
/**
 * How far back a side looks for open Occurrences of its own Behaviors. A side's Behaviors make
 * fewer than ten Occurrences a day on the year fixture, so after a few days its last week runs
 * out; the seeded year leaves a quarter of its older Occurrences open, and the side takes the
 * newest of those, so every day holds ten marks a side.
 */
export const MARK_LOOKBACK_DAYS = 365;

export type OpenOccurrence = { id: string; behavior_id: string; local_date: string; scheduled_for: string };

const byTime = (a: OpenOccurrence, b: OpenOccurrence) =>
  a.local_date.localeCompare(b.local_date) || a.scheduled_for.localeCompare(b.scheduled_for) || a.behavior_id.localeCompare(b.behavior_id);

/** The newest `count` open Occurrences of the side's own Behaviors: the day's first, then the days before it. */
export function newestOpen<T extends OpenOccurrence>(rows: readonly T[], own: ReadonlySet<string>, count = MARKS_PER_SIDE): T[] {
  return rows.filter((row) => own.has(row.behavior_id)).sort(byTime).reverse().slice(0, count);
}

/** The days that held fewer than ten marks on a side, as "date: web N, Mac N". */
export function markShortfalls(days: readonly { date: string; webMarks: number; macMarks: number }[], perSide = MARKS_PER_SIDE): string[] {
  return days.filter((day) => day.webMarks < perSide || day.macMarks < perSide).map((day) => `${day.date}: web ${day.webMarks}, Mac ${day.macMarks}`);
}
