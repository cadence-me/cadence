/** @jsxImportSource preact */
// The "Cadence Needs decision" view (Ticket 434, docs/DECISIONS.md D44): earlier Unresolved
// Occurrences by date, newest first, with the Day view's rows. It renders what
// `show_needs_decision` returned. An item decided today stays, so it can be changed.
import type { ConnectHost } from "./contract";
import { dayLabel } from "./format";
import { findOccurrence, loadEarlier, needsDecisionAlert, needsDecisionNotice, NEEDS_DECISION_SOURCE } from "./needs-decision-model";
import { rows } from "./occurrences";
import { useOccurrenceRows } from "./use-occurrence-rows";
import { useView } from "./use-view";
import { EmptyFrame, ViewFrame } from "./ViewFrame";

const LABELS = { heading: "Needs decision", loadEarlier: "Load earlier days" } as const;

export function NeedsDecisionView({ connect }: Readonly<{ connect: ConnectHost }>) {
  const view = useView(NEEDS_DECISION_SOURCE, connect);
  const renderRows = useOccurrenceRows(view, findOccurrence);
  const data = view.state.data;
  if (!data) {
    return <EmptyFrame phase={view.state.phase} loading={needsDecisionNotice("needs-decision-view.loading")} unavailable={needsDecisionAlert("needs-decision-view.unavailable")} />;
  }
  return (
    <ViewFrame view={view} heading={
      <header className="heading">
        <h1>{LABELS.heading}</h1>
        {/* The count goes down as the person decides, so a screen reader hears it. */}
        <p className="muted" role="status" data-remaining={data.total_count}>
          {data.total_count > 0
            ? needsDecisionNotice("needs-decision-view.remaining", { count: data.total_count, truncated: data.truncated ? "yes" : "no" })
            : needsDecisionNotice("needs-decision-view.empty")}
        </p>
      </header>
    }>
      {data.days.map((day) => (
        <section className="date-group" key={day.local_date} data-date={day.local_date}>
          <h2 className="label">{dayLabel(day)}</h2>
          {renderRows(rows(day))}
        </section>
      ))}
      {data.has_more_days ? (
        <div className="actions">
          <button type="button" className="action action-secondary" disabled={view.disabled} data-action="load-earlier" onClick={() => void view.run(loadEarlier)}>
            {LABELS.loadEarlier}
          </button>
        </div>
      ) : null}
    </ViewFrame>
  );
}
