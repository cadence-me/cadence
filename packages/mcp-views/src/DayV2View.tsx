/** @jsxImportSource preact */
// The "Cadence day" view v2 (Ticket 437, docs/DECISIONS.md D44): v1's rows, with the day note
// edited in place, Move for today on a row, and opportunities added from the footer.
import { useRef, useState } from "preact/hooks";

import type { ConnectHost, DayOccurrence, DayV2 } from "./contract";
import {
  addOpportunityWrite, canMove, canRemove, DAY_NOTE_ID, DAY_V2_SOURCE, dayNoteBase, dayNoteWrite, dayNotice, moveWrite, readMoveOptions,
  removeOpportunityWrite, undoMoveWrite,
} from "./day-v2-model";
import { DayHeading, EarlierCount, findOccurrence } from "./DayHeading";
import { clockLabel, plannedTimeLabel } from "./format";
import { NoteEditor, NoteSaved } from "./NoteEditor";
import { noteSaveRevision, rows, type NoteBase } from "./occurrences";
import { LABELS, notice, noticeAlert } from "./strings";
import { useOccurrenceRows } from "./use-occurrence-rows";
import { useView, type View } from "./use-view";
import { EmptyFrame, ViewFrame } from "./ViewFrame";

const V2_LABELS = {
  addDayNote: "Add day note", editDayNote: "Edit day note", saveDayNote: "Save day note",
  move: "Move", undoMove: "Undo move", remove: "Remove",
  addOpportunity: "Add opportunity to today", time: "Time", add: "Add", doneNow: "Done now",
} as const;

export function DayV2View({ connect }: Readonly<{ connect: ConnectHost }>) {
  const view = useView(DAY_V2_SOURCE, connect);
  const [moving, setMoving] = useState<string | null>(null);
  const day = view.state.data;

  const closeMove = () => {
    setMoving(null);
    if (day?.move_options) view.update({ data: { ...day, move_options: null } });
  };
  const openMove = async (id: string) => {
    setMoving(id);
    const result = await view.run(readMoveOptions(id));
    if (result?.outcome !== "saved") setMoving(null);
  };

  const movePanel = (options: DayV2["move_options"], occurrence: DayOccurrence) => {
    const times = options?.occurrence_id === occurrence.id ? options.start_times : null;
    return (
      <div className="summary" data-move-panel>
        {times === null ? <p className="muted" role="status">{dayNotice("day-view-v2.finding-times")}</p> : (
          <>
            <p className="facts">
              {times.length > 0 ? dayNotice("day-view-v2.move-today", { time: plannedTimeLabel(occurrence) }) : dayNotice("day-view-v2.no-free-time")}
            </p>
            {times.length > 0 || occurrence.move ? (
              <div className="actions">
                {times.map((time) => (
                  <button key={time} type="button" className="action time-choice" disabled={view.disabled} data-move-to={time}
                    aria-label={`${V2_LABELS.move} ${occurrence.behavior_title} to ${clockLabel(time)}`}
                    onClick={() => void view.send(moveWrite(occurrence, time))}>
                    {clockLabel(time)}
                  </button>
                ))}
                {occurrence.move ? (
                  <button type="button" className="action action-secondary" disabled={view.disabled} data-action="undo-move"
                    aria-label={`${V2_LABELS.undoMove}, ${occurrence.behavior_title}`} onClick={() => void view.send(undoMoveWrite(occurrence))}>
                    {V2_LABELS.undoMove}
                  </button>
                ) : null}
              </div>
            ) : null}
          </>
        )}
      </div>
    );
  };

  const renderRows = useOccurrenceRows(view, findOccurrence, (occurrence, step) => {
    const movable = day !== null && canMove(day, occurrence, step);
    const open = movable && moving === occurrence.id;
    return {
      facts: occurrence.move ? [dayNotice("day-view-v2.moved-from", { time: plannedTimeLabel(occurrence) })] : [],
      controls: (
        <>
          {movable ? (
            <button type="button" className="action action-secondary" disabled={view.disabled} aria-expanded={open} data-action="move"
              aria-label={`${V2_LABELS.move}, ${occurrence.behavior_title}`} onClick={() => (open ? closeMove() : void openMove(occurrence.id))}>
              {V2_LABELS.move}
            </button>
          ) : null}
          {canRemove(occurrence) ? (
            <button type="button" className="action action-secondary" disabled={view.disabled} data-action="remove"
              aria-label={`${V2_LABELS.remove}, ${occurrence.behavior_title}`} onClick={() => void view.send(removeOpportunityWrite(occurrence))}>
              {V2_LABELS.remove}
            </button>
          ) : null}
        </>
      ),
      panel: open ? movePanel(day.move_options, occurrence) : null,
    };
  });

  if (!day) return <EmptyFrame phase={view.state.phase} loading={notice("day-view.loading")} unavailable={noticeAlert("day-view.unavailable")} />;
  const list = rows(day);
  return (
    <ViewFrame view={view} heading={<><DayHeading day={day} /><DayNote view={view} day={day} /><EarlierCount day={day} /></>}>
      {list.length === 0 ? <p className="muted" data-empty>{notice("day-view.empty")}</p> : renderRows(list)}
      {day.is_today && day.opportunities.behaviors.length > 0 && !view.readOnly ? <Opportunities view={view} day={day} /> : null}
    </ViewFrame>
  );
}

type Part = Readonly<{ view: View<DayV2>; day: DayV2 }>;

/** The day note, with its editor behind one button. A read-only grant sees the note alone. */
function DayNote({ view, day }: Part) {
  const [base, setBase] = useState<NoteBase<string | null> | null>(null);
  const [draft, setDraft] = useState("");
  const { state, readOnly } = view;
  const editing = base !== null && !readOnly;
  const saved = state.savedNote?.id === DAY_NOTE_ID ? state.savedNote : null;
  if (readOnly && !day.day_note) return null;

  const open = () => {
    setDraft(day.day_note ?? "");
    setBase(dayNoteBase(day));
    if (state.noteConflictFor || state.savedNote) view.update({ noteConflictFor: null, savedNote: null });
  };
  const save = async () => {
    const now = dayNoteBase(day);
    const result = await view.send(dayNoteWrite(day, draft, noteSaveRevision(base ?? now, now)));
    if (result?.outcome === "saved" || result?.outcome === "reconnect") setBase(null);
    // The saved note now shows above the draft, so the next Save is made knowing it.
    if (result?.outcome === "conflict") setBase(result.state.data ? dayNoteBase(result.state.data) : null);
  };

  return (
    <section className={day.day_note || editing ? "day-note" : undefined} data-day-note>
      <div className="day-note-head">
        {day.day_note || editing ? <h2 className="label">{LABELS.dayNote}</h2> : null}
        {readOnly ? null : (
          <button type="button" className="action action-secondary" disabled={view.disabled} aria-expanded={editing} data-action="day-note"
            onClick={() => (editing ? setBase(null) : open())}>
            {day.day_note ? V2_LABELS.editDayNote : V2_LABELS.addDayNote}
          </button>
        )}
      </div>
      {day.day_note && !editing ? <p className="user-text">{day.day_note}</p> : null}
      {saved && !editing ? <NoteSaved cleared={saved.cleared} /> : null}
      {editing ? (
        <NoteEditor subject={LABELS.dayNote} draft={draft} saveLabel={V2_LABELS.saveDayNote}
          savedNow={state.noteConflictFor === DAY_NOTE_ID ? day.day_note ?? "" : undefined} busy={view.busy} disabled={view.disabled}
          onDraft={setDraft} onSave={() => void save()} onCancel={() => setBase(null)} />
      ) : null}
    </section>
  );
}

/** The footer drawer: each running opportunity, added at a time or logged as done now. */
function Opportunities({ view, day }: Part) {
  const [open, setOpen] = useState(false);
  const [times, setTimes] = useState<Readonly<Record<string, string>>>({});
  const trigger = useRef<HTMLButtonElement | null>(null);

  const add = async (opportunity: DayV2["opportunities"]["behaviors"][number], time: string | null) => {
    const result = await view.send(addOpportunityWrite(opportunity, time));
    if (result?.outcome !== "saved") return;
    setTimes({});
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <section data-opportunities>
      <button ref={trigger} type="button" className="action action-secondary" aria-expanded={open} data-action="opportunities" onClick={() => setOpen(!open)}>
        + {V2_LABELS.addOpportunity}
      </button>
      {open ? (
        <div className="summary">
          <ul className="opportunity-list">
            {day.opportunities.behaviors.map((opportunity) => {
              const time = times[opportunity.behavior_id] ?? "";
              return (
                <li key={opportunity.behavior_id} data-opportunity={opportunity.behavior_id}>
                  <span className="title user-text">{opportunity.title}</span>
                  <div className="actions">
                    <label className="field">
                      <span className="visually-hidden">{V2_LABELS.time}, {opportunity.title}</span>
                      <input type="time" value={time} onInput={(event) => setTimes({ ...times, [opportunity.behavior_id]: event.currentTarget.value })} />
                    </label>
                    <button type="button" className="action" disabled={view.disabled || time === ""} data-action="add"
                      aria-label={`${V2_LABELS.add} ${opportunity.title}`} onClick={() => void add(opportunity, time)}>{V2_LABELS.add}</button>
                    <button type="button" className="action action-secondary" disabled={view.disabled} data-action="done-now"
                      aria-label={`${V2_LABELS.doneNow}, ${opportunity.title}`} onClick={() => void add(opportunity, null)}>{V2_LABELS.doneNow}</button>
                  </div>
                </li>
              );
            })}
          </ul>
          {day.opportunities.truncated ? <p className="muted">{dayNotice("day-view-v2.more-opportunities")}</p> : null}
        </div>
      ) : null}
    </section>
  );
}
