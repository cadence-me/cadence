/** @jsxImportSource preact */
// The "Cadence day" view (Ticket 377, docs/DECISIONS.md D36). It renders what `show_day`
// returned and nothing else: no recurrence, grouping, adherence or date logic lives here.
import type { ConnectHost, Day } from "./contract";
import { dayLabel } from "./format";
import type { ViewSource } from "./model";
import { rows } from "./occurrences";
import { LABELS, notice, noticeAlert } from "./strings";
import { useOccurrenceRows } from "./use-occurrence-rows";
import { useView } from "./use-view";
import { EmptyFrame, ViewFrame } from "./ViewFrame";

const SOURCE: ViewSource<Day> = {
  name: "Cadence day view",
  parse(value) {
    const day = value as Partial<Day> | null | undefined;
    return day && typeof day.local_date === "string" && Array.isArray(day.occurrences) && Array.isArray(day.parent_groups)
      && typeof day.needs_decision?.count === "number" ? (day as Day) : null;
  },
  reread: (bridge, day) => bridge.callTool("show_day", day ? { date: day.local_date } : {}),
  reloadFailed: noticeAlert("day-view.reload-failed"),
};

const findOccurrence = (day: Day, id: string) => day.occurrences.find((occurrence) => occurrence.id === id);

export function DayView({ connect }: Readonly<{ connect: ConnectHost }>) {
  const view = useView(SOURCE, connect);
  const renderRows = useOccurrenceRows(view, findOccurrence);
  const day = view.state.data;
  if (!day) return <EmptyFrame phase={view.state.phase} loading={notice("day-view.loading")} unavailable={noticeAlert("day-view.unavailable")} />;

  const list = rows(day);
  return (
    <ViewFrame view={view} heading={<>
      <header className="heading">
        <h1>{day.is_today ? LABELS.today : dayLabel(day)}</h1>
        {day.is_today ? <p className="muted">{dayLabel(day)}</p> : null}
      </header>
      {day.day_note ? (
        <section className="day-note" data-day-note>
          <h2 className="label">{LABELS.dayNote}</h2>
          <p className="user-text">{day.day_note}</p>
        </section>
      ) : null}
      {day.needs_decision.count > 0 ? (
        <p className="muted" data-needs-decision>
          {notice("day-view.needs-decision", { count: day.needs_decision.count, truncated: day.needs_decision.truncated ? "yes" : "no" })}
        </p>
      ) : null}
    </>}>
      {list.length === 0 ? <p className="muted" data-empty>{notice("day-view.empty")}</p> : renderRows(list)}
    </ViewFrame>
  );
}
