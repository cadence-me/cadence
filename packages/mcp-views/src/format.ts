// Display formatting only. Every value and the timezone come from the server; the view
// reads no clock and decides no date.
import type { DayOccurrence } from "./contract";

const LOCALE = "en-US";

/** "Wednesday, November 25" from the server's `local_date` (YYYY-MM-DD), without parsing it as a Date string. */
export function dayLabel(day: Readonly<{ local_date: string }>): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day.local_date);
  if (!match) return day.local_date;
  const [, year, month, date] = match;
  const noonUtc = new Date(Date.UTC(Number(year), Number(month) - 1, Number(date), 12));
  return new Intl.DateTimeFormat(LOCALE, { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(noonUtc);
}

/** "December 15 to 21", from the server's dates. A year shows only when a date is outside the current one. */
export function rangeLabel(range: Readonly<{ start_local_date: string; end_local_date: string; today_local_date: string }>): string {
  const [from, to, today] = [range.start_local_date, range.end_local_date, range.today_local_date];
  const years = [from, to].some((date) => date.slice(0, 4) !== today.slice(0, 4));
  const format = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: "UTC" }).format(new Date(`${date}T12:00:00Z`));
  const full = (date: string) => format(date, { month: "long", day: "numeric", ...(years ? { year: "numeric" as const } : {}) });
  if (from === to) return full(from);
  return `${full(from)} to ${!years && from.slice(0, 7) === to.slice(0, 7) ? format(to, { day: "numeric" }) : full(to)}`;
}

/** "5:15 PM" from the server's local time "17:15". */
export function clockLabel(time: string): string {
  return new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit", timeZone: "UTC" }).format(new Date(`2000-01-01T${time}:00Z`));
}

/**
 * The time a row shows. A moved Occurrence shows where it sits today, formatted from the
 * server's instant in the server's timezone. Otherwise the server's own label is used.
 */
export function timeLabel(occurrence: DayOccurrence): string {
  return occurrence.move ? instantLabel(occurrence, occurrence.effective_start_at) : occurrence.schedule.label;
}

/** The time the schedule holds. A moved Occurrence's own label is its new time, so the planned instant is used. */
export function plannedTimeLabel(occurrence: DayOccurrence): string {
  return occurrence.move ? instantLabel(occurrence, occurrence.move.planned_start_at) : occurrence.schedule.label;
}

function instantLabel(occurrence: DayOccurrence, instant: string): string {
  try {
    return new Intl.DateTimeFormat(LOCALE, { hour: "numeric", minute: "2-digit", timeZone: occurrence.timezone }).format(new Date(instant));
  } catch {
    return occurrence.schedule.label;
  }
}
