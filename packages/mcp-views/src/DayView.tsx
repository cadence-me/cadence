/** @jsxImportSource preact */
// The "Cadence day" view v1 (Ticket 377, docs/DECISIONS.md D36). It renders what `show_day`
// returned and nothing else: no recurrence, grouping, adherence or date logic lives here.
// `show_day` opens v2 (DayV2View.tsx); a host that holds the older descriptor still reads this one.
import type { ConnectHost, Day } from "./contract";
import { DayHeading, EarlierCount, findOccurrence, parseDay } from "./DayHeading";
import type { ViewSource } from "./model";
import { rows } from "./occurrences";
import { LABELS, notice, noticeAlert } from "./strings";
import { useOccurrenceRows } from "./use-occurrence-rows";
import { useView } from "./use-view";
import { EmptyFrame, ViewFrame } from "./ViewFrame";

const SOURCE: ViewSource<Day> = {
  name: "Cadence day view",
  parse: parseDay,
  reread: (bridge, day) => bridge.callTool("show_day", day ? { date: day.local_date } : {}),
  reloadFailed: noticeAlert("day-view.reload-failed"),
};

export function DayView({ connect }: Readonly<{ connect: ConnectHost }>) {
  const view = useView(SOURCE, connect);
  const renderRows = useOccurrenceRows(view, findOccurrence);
  const day = view.state.data;
  if (!day) return <EmptyFrame phase={view.state.phase} loading={notice("day-view.loading")} unavailable={noticeAlert("day-view.unavailable")} />;

  const list = rows(day);
  return (
    <ViewFrame view={view} heading={<>
      <DayHeading day={day} />
      {day.day_note ? (
        <section className="day-note" data-day-note>
          <h2 className="label">{LABELS.dayNote}</h2>
          <p className="user-text">{day.day_note}</p>
        </section>
      ) : null}
      <EarlierCount day={day} />
    </>}>
      {list.length === 0 ? <p className="muted" data-empty>{notice("day-view.empty")}</p> : renderRows(list)}
    </ViewFrame>
  );
}
