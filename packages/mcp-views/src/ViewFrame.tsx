/** @jsxImportSource preact */
// The parts every view draws the same way: loading, unavailable, the reconnect line and
// the one alert.
import type { ComponentChildren } from "preact";

import { notice } from "./strings";
import type { View } from "./use-view";
import type { ViewNotice } from "./words";

const SKELETON_ROWS = [0, 1, 2];

/** Drawn until the host hands over data, or says it will not. */
export function EmptyFrame({ phase, loading, unavailable }: Readonly<{ phase: "loading" | "ready" | "unavailable"; loading: string; unavailable: ViewNotice }>) {
  return (
    <main className="day">
      {phase === "unavailable" ? (
        <p className="alert" role="alert" data-notice={unavailable.id}>{unavailable.text}</p>
      ) : (
        <div data-loading>
          <p className="visually-hidden" role="status">{loading}</p>
          <ul className="rows" aria-hidden="true">
            {SKELETON_ROWS.map((row) => <li className="row skeleton" key={row}><span /><span /></li>)}
          </ul>
        </div>
      )}
    </main>
  );
}

export function Alert({ value }: Readonly<{ value: ViewNotice }>) {
  return <p className="alert" role="alert" data-notice={value.id}>{value.label ? `${value.label}. ` : ""}{value.text}</p>;
}

/** The frame of a view that has data: its heading, then what stands in the way, then the body. */
export function ViewFrame<Data>({ view, heading, children }: Readonly<{ view: View<Data>; heading: ComponentChildren; children: ComponentChildren }>) {
  return (
    <main className="day" aria-busy={view.busy}>
      {heading}
      {view.readOnly ? <p className="muted" data-reconnect>{notice("day-view.reconnect")}</p> : null}
      {view.state.notice ? <Alert value={view.state.notice} /> : null}
      {children}
    </main>
  );
}
