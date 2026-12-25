/** @jsxImportSource preact */
// The note field with its Save and Cancel. It takes focus when it opens and grows with its text.
import { useEffect, useRef } from "preact/hooks";

import { LABELS, notice } from "./strings";

function fitHeight(element: HTMLTextAreaElement) {
  element.style.height = "auto";
  element.style.height = `${element.scrollHeight}px`;
}

export function NoteEditor({ subject, draft, saveLabel = LABELS.saveNote, savedNow, busy, disabled, onDraft, onSave, onCancel }: Readonly<{
  /** What the note is about, for a screen reader. */
  subject: string;
  draft: string;
  saveLabel?: string;
  /** The note that is saved now, shown after a conflict. Undefined when there was none. */
  savedNow?: string;
  busy: boolean;
  disabled: boolean;
  onDraft(text: string): void;
  onSave(): void;
  onCancel(): void;
}>) {
  const field = useRef<HTMLTextAreaElement | null>(null);
  useEffect(() => field.current?.focus(), []);
  // The editor grows with its text, so a long note never scrolls inside the view.
  useEffect(() => { if (field.current) fitHeight(field.current); }, [draft]);
  return (
    <div className="editor" data-note-editor>
      {savedNow === undefined ? null : (
        <div data-note-current>
          <p className="muted">{notice("day-view.note-current")}</p>
          <p className="note user-text">{savedNow}</p>
        </div>
      )}
      {/* Read-only while a save is in flight, so nothing typed after Save note is lost. */}
      <textarea ref={field} rows={3} value={draft} readOnly={busy} aria-label={subject} onInput={(event) => onDraft(event.currentTarget.value)} />
      <div className="actions">
        <button type="button" className="action" disabled={disabled} data-action="save-note" onClick={onSave}>{saveLabel}</button>
        <button type="button" className="action action-secondary" disabled={busy} data-action="cancel-note" onClick={onCancel}>{LABELS.cancel}</button>
      </div>
    </div>
  );
}

/** Says a note was saved or cleared, until the next action. */
export function NoteSaved({ cleared }: Readonly<{ cleared: boolean }>) {
  return (
    <p className="note-saved" role="status" data-notice="day-view.note-saved" data-note-saved>
      {notice("day-view.note-saved", { cleared: cleared ? "yes" : "no" })}
    </p>
  );
}
