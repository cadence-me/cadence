/** @jsxImportSource preact */
// What the Day views v1 and v2 read and draw the same way.
import type { Day } from "./contract";
import { dayLabel } from "./format";
import { LABELS, notice } from "./strings";

export function parseDay<Shown extends Day>(value: unknown): Shown | null {
  const day = value as Partial<Day> | null | undefined;
  return day && typeof day.local_date === "string" && Array.isArray(day.occurrences) && Array.isArray(day.parent_groups)
    && typeof day.needs_decision?.count === "number" ? (day as Shown) : null;
}

export const findOccurrence = (day: Day, id: string) => day.occurrences.find((occurrence) => occurrence.id === id);

export function DayHeading({ day }: Readonly<{ day: Day }>) {
  return (
    <header className="heading">
      <h1>{day.is_today ? LABELS.today : dayLabel(day)}</h1>
      {day.is_today ? <p className="muted">{dayLabel(day)}</p> : null}
    </header>
  );
}

export function EarlierCount({ day }: Readonly<{ day: Day }>) {
  return day.needs_decision.count > 0 ? (
    <p className="muted" data-needs-decision>
      {notice("day-view.needs-decision", { count: day.needs_decision.count, truncated: day.needs_decision.truncated ? "yes" : "no" })}
    </p>
  ) : null;
}
