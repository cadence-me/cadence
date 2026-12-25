/** @jsxImportSource preact */
// The rows of a day, with Completed, Not Completed, Note and a parent slot's steps. The
// Day and Needs decision views share them. One note editor is open at a time.
// Every piece of the person's text is a JSX text child, so it can never become markup.
import type { VNode } from "preact";
import { useState } from "preact/hooks";

import type { DayOccurrence, DayParentGroup, ResolvedStatus } from "./contract";
import { timeLabel } from "./format";
import { groupKey, noteBaseOf, noteSaveRevision, noteWrite, slotWrite, statusAfterClick, statusWrite, type NoteBase, type Row } from "./occurrences";
import { NoteEditor, NoteSaved } from "./NoteEditor";
import { LABELS, notice, STATUS_LABELS } from "./strings";
import type { View } from "./use-view";

/** What a view adds to a row: facts under the title, controls after Note, and a panel below them. */
export type RowExtras = Readonly<{ facts?: readonly string[]; controls?: VNode | null; panel?: VNode | null }>;

/** Returns the function that draws a list of rows. `find` looks an Occurrence up in the view's data. */
export function useOccurrenceRows<Data>(
  view: View<Data>, find: (data: Data, id: string) => DayOccurrence | undefined,
  /** `step` is true for a row inside a parent slot. */
  extrasFor?: (occurrence: DayOccurrence, step: boolean) => RowExtras,
): (rows: readonly Row[]) => VNode {
  const { state, busy, disabled, readOnly } = view;
  const viewName = view.source.name;
  const [noteBase, setNoteBase] = useState<NoteBase | null>(null);
  const [draft, setDraft] = useState("");
  const [openGroups, setOpenGroups] = useState<ReadonlySet<string>>(new Set());
  const noteFor = noteBase?.id ?? null;

  const openNote = (occurrence: DayOccurrence) => {
    setDraft(occurrence.note ?? "");
    setNoteBase(noteBaseOf(occurrence));
    if (state.noteConflictFor || state.savedNote) view.update({ noteConflictFor: null, savedNote: null });
  };

  const saveNote = async (occurrence: DayOccurrence) => {
    const now = noteBaseOf(occurrence);
    const result = await view.send(noteWrite(occurrence, draft, noteSaveRevision(noteBase ?? now, now), viewName));
    if (result?.outcome === "saved" || result?.outcome === "reconnect") setNoteBase(null);
    if (result?.outcome === "conflict") {
      // The saved note now shows above the draft, so the next Save note is made knowing it.
      const current = result.state.data ? find(result.state.data, occurrence.id) : undefined;
      setNoteBase(current ? noteBaseOf(current) : null);
    }
  };

  const statusButton = (occurrence: DayOccurrence, status: ResolvedStatus, label: string) => (
    <button type="button" className="action" disabled={disabled} aria-pressed={occurrence.status === status}
      aria-label={`${label}, ${occurrence.behavior_title}`} data-action={status}
      onClick={() => void view.send(statusWrite(occurrence, statusAfterClick(occurrence, status), viewName))}>
      {label}
    </button>
  );

  const noteEditor = (occurrence: DayOccurrence) => (
    <NoteEditor key={occurrence.id} subject={`${LABELS.note}, ${occurrence.behavior_title}`} draft={draft}
      savedNow={state.noteConflictFor === occurrence.id ? occurrence.note ?? "" : undefined} busy={busy} disabled={disabled}
      onDraft={setDraft} onSave={() => void saveNote(occurrence)} onCancel={() => setNoteBase(null)} />
  );

  const occurrenceRow = (occurrence: DayOccurrence, step: boolean) => {
    const extras = extrasFor?.(occurrence, step);
    const editing = noteFor === occurrence.id && !readOnly;
    const noteLabel = occurrence.note ? LABELS.editNote : LABELS.note;
    const noteSaved = state.savedNote?.id === occurrence.id ? state.savedNote : null;
    const facts: string[] = [];
    if (occurrence.status !== "unresolved") facts.push(occurrence.status_label);
    // A connector completion is labelled from the server's provenance, never as the person's mark.
    if (occurrence.connector_completion) facts.push(notice("day-view.from-source", { source: occurrence.connector_completion.source_label }));
    if (occurrence.origin === "opportunity") facts.push(notice("day-view.added", { source: occurrence.added_by ?? "other" }));
    if (occurrence.alongside === true) facts.push(notice("day-view.alongside"));
    if (extras?.facts) facts.push(...extras.facts);
    return (
      <li className="row" key={occurrence.id} data-occurrence={occurrence.id} data-status={occurrence.status}>
        <div className="row-main">
          <div className="row-text">
            <span className="time">{timeLabel(occurrence)}</span>
            <span className="title">{occurrence.behavior_title}</span>
            {facts.length > 0 ? <span className="facts" data-facts>{facts.join(" · ")}</span> : null}
          </div>
          {readOnly ? null : (
            <div className="actions">
              {statusButton(occurrence, "completed", LABELS.completed)}
              {statusButton(occurrence, "not_completed", LABELS.notCompleted)}
              <button type="button" className="action action-secondary" disabled={disabled} aria-expanded={editing} data-action="note"
                aria-label={`${noteLabel}, ${occurrence.behavior_title}`} onClick={() => (editing ? setNoteBase(null) : openNote(occurrence))}>
                {noteLabel}
              </button>
              {extras?.controls}
            </div>
          )}
        </div>
        {occurrence.note && !editing ? <p className="note user-text" data-note>{occurrence.note}</p> : null}
        {noteSaved && !editing ? (
          <NoteSaved cleared={noteSaved.cleared} />
        ) : null}
        {editing ? noteEditor(occurrence) : null}
        {readOnly ? null : extras?.panel}
      </li>
    );
  };

  const groupRow = (group: DayParentGroup, children: readonly DayOccurrence[]) => {
    const key = groupKey(group);
    const expanded = openGroups.has(key);
    const toggle = () => setOpenGroups((open) => {
      const next = new Set(open);
      if (expanded) next.delete(key);
      else next.add(key);
      return next;
    });
    // The slot's status and progress are the server's derived values.
    const progress = group.derived_status === "completed" || group.derived_status === "not_completed"
      ? STATUS_LABELS[group.derived_status]
      : group.progress_label;
    const slotButton = (status: ResolvedStatus, label: string) => (
      <button type="button" className="action" disabled={disabled || group.derived_status === status} aria-pressed={group.derived_status === status}
        aria-label={`${label}, ${group.title}`} data-action={status}
        onClick={() => void view.send(slotWrite(group, children, status, viewName))}>
        {label}
      </button>
    );
    return (
      <li className="row" key={key} data-group={group.parent_behavior_id} data-status={group.derived_status}>
        <div className="row-main">
          <button type="button" className="disclosure" aria-expanded={expanded} data-action="steps" onClick={toggle}>
            <span className="triangle" aria-hidden="true" />
            <span className="row-text">
              <span className="time">{group.scheduled_time_label}</span>
              <span className="title">{group.title}</span>
              <span className="facts inline" data-progress>{progress}</span>
            </span>
            <span className="visually-hidden">{expanded ? LABELS.hideSteps : LABELS.showSteps}</span>
          </button>
          {readOnly ? null : (
            <div className="actions">
              {slotButton("completed", LABELS.completed)}
              {slotButton("not_completed", LABELS.notCompleted)}
            </div>
          )}
        </div>
        {expanded ? <ul className="rows steps">{children.map((child) => occurrenceRow(child, true))}</ul> : null}
      </li>
    );
  };

  const renderRows = (rows: readonly Row[]) => (
    <ul className="rows">{rows.map((row) => (row.kind === "group" ? groupRow(row.group, row.children) : occurrenceRow(row.occurrence, false)))}</ul>
  );
  return renderRows;
}
