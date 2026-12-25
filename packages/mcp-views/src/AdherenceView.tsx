/** @jsxImportSource preact */
// The "Cadence adherence" view (Ticket 436, docs/DECISIONS.md D44): how a range of days
// went, overall, per Behavior and inside and outside Periods. Read-only. Unresolved
// Occurrences are counted beside adherence, never in it, and there is no streak.
import { useState } from "preact/hooks";

import { adherenceAlert, adherenceNotice, ADHERENCE_SOURCE, loadRange, rateText, resolvedCount } from "./adherence-model";
import type { Adherence, AdherenceCounts, ConnectHost } from "./contract";
import { rangeLabel } from "./format";
import { useView } from "./use-view";
import { EmptyFrame, ViewFrame } from "./ViewFrame";

const LABELS = {
  heading: "Adherence", readOnly: "Read-only", ranges: "Range", rate: "Adherence", resolved: "Completed", unresolved: "Unresolved (excl.)",
  split: "Period split", outside: "Outside Periods", during: "During", duringSeveral: "During Periods", showAll: "Show all", showFewer: "Show fewer",
} as const;
const RANGES = [{ days: 7, label: "7 days" }, { days: 30, label: "30 days" }] as const;
const ROWS_SHOWN = 8;

const counted = (counts: AdherenceCounts) => `${rateText(counts)} (${counts.completed}/${resolvedCount(counts)})`;

function PeriodSplit({ split }: Readonly<{ split: NonNullable<Adherence["period_split"]> }>) {
  const only = split.periods.length === 1 && !split.more_periods ? split.periods[0]! : null;
  return (
    <section className="summary" data-period-split>
      <h2 className="label">{LABELS.split}</h2>
      <dl className="split">
        <div><dt>{LABELS.outside}</dt><dd>{counted(split.outside)}</dd></div>
        <div><dt className="user-text">{only ? `${LABELS.during} ${only.label}` : LABELS.duringSeveral}</dt><dd>{counted(split.inside)}</dd></div>
      </dl>
    </section>
  );
}

export function AdherenceView({ connect }: Readonly<{ connect: ConnectHost }>) {
  const view = useView(ADHERENCE_SOURCE, connect);
  const [showAll, setShowAll] = useState(false);
  const data = view.state.data;
  if (!data) {
    return <EmptyFrame phase={view.state.phase} loading={adherenceNotice("adherence-view.loading")} unavailable={adherenceAlert("adherence-view.unavailable")} />;
  }
  const { overall } = data;
  const behaviors = showAll ? data.behaviors : data.behaviors.slice(0, ROWS_SHOWN);
  const stats = [
    { id: "rate", label: LABELS.rate, value: rateText(overall) },
    { id: "resolved", label: LABELS.resolved, value: `${overall.completed} / ${resolvedCount(overall)}` },
    { id: "unresolved", label: LABELS.unresolved, value: String(overall.unresolved) },
  ];
  return (
    <ViewFrame view={view} heading={
      <header className="heading">
        <h1>{LABELS.heading}</h1>
        <p className="muted" role="status" data-range>{rangeLabel(data)} · {LABELS.readOnly}</p>
      </header>
    }>
      <div className="actions" role="group" aria-label={LABELS.ranges}>
        {RANGES.map(({ days, label }) => (
          <button key={days} type="button" className="action" aria-pressed={data.days === days} data-days={days} disabled={view.disabled}
            onClick={() => void view.run(loadRange(days))}>
            {label}
          </button>
        ))}
      </div>

      <dl className="stats">
        {stats.map((stat) => <div className="stat" key={stat.id} data-stat={stat.id}><dt>{stat.label}</dt><dd>{stat.value}</dd></div>)}
      </dl>
      {resolvedCount(overall) === 0 ? <p className="muted" data-empty>{adherenceNotice("adherence-view.empty")}</p> : null}
      {data.period_split ? <PeriodSplit split={data.period_split} /> : null}

      {behaviors.length > 0 ? (
        <ul className="rows">
          {behaviors.map((behavior) => (
            <li className="row" key={behavior.behavior_id} data-behavior={behavior.behavior_id}>
              <div className="rate-line">
                <span className="user-text">{behavior.behavior_title}</span>
                <span className="time">{counted(behavior)}</span>
              </div>
              {/* The words above say the same, so the bar is drawn for sighted people only. */}
              <div className="bar" aria-hidden="true"><div style={{ width: `${(behavior.adherence_rate ?? 0) * 100}%` }} /></div>
            </li>
          ))}
        </ul>
      ) : null}
      {data.behaviors.length > ROWS_SHOWN ? (
        <div className="actions">
          <button type="button" className="action action-secondary" data-action="show-all" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
            {showAll ? LABELS.showFewer : `${LABELS.showAll} (${data.behaviors.length})`}
          </button>
        </div>
      ) : null}
      {overall.opportunity_completed_count > 0 ? (
        <p className="facts" data-opportunities>{adherenceNotice("adherence-view.opportunities", { count: overall.opportunity_completed_count })}</p>
      ) : null}
    </ViewFrame>
  );
}
