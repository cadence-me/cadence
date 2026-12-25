/** @jsxImportSource preact */
// The "Cadence Behavior preview" view (Ticket 435, docs/DECISIONS.md D44): a proposed new or
// changed Behavior in plain words, small edits in place, and one button that saves it.
import { useRef, useState } from "preact/hooks";

import {
  afterSaveAttempt, BEHAVIOR_PREVIEW_SOURCE, changesNothing, draftOf, previewAlert, previewArguments, previewEdit, previewNotice, sameDraft, saveWrite, type Draft,
} from "./behavior-preview-model";
import type { BehaviorPreview, ConnectHost, PreviewField, Weekday } from "./contract";
import { useView } from "./use-view";
import { EmptyFrame, ViewFrame } from "./ViewFrame";

const LABELS = {
  create: "Proposed Behavior", update: "Proposed changes",
  createButton: "Create Behavior", updateButton: "Save changes", previewButton: "Update preview", undo: "Undo edits",
  title: "Title", time: "Time", days: "Days", opportunity: "Available as an opportunity",
  steps: "Steps", followsParent: "Follows parent", none: "None", was: "Was",
} as const;
const FIELD_LABELS: Record<PreviewField, string> = {
  title: "Title", schedule: "Schedule", opportunity: "Opportunity", length: "Length", reminders: "Reminders",
  ends: "Ends", category: "Category", parent: "Part of", description: "Description",
};
const WEEKDAYS: readonly Readonly<{ id: Weekday; short: string; name: string }>[] = [
  { id: "monday", short: "Mon", name: "Monday" }, { id: "tuesday", short: "Tue", name: "Tuesday" }, { id: "wednesday", short: "Wed", name: "Wednesday" },
  { id: "thursday", short: "Thu", name: "Thursday" }, { id: "friday", short: "Fri", name: "Friday" }, { id: "saturday", short: "Sat", name: "Saturday" },
  { id: "sunday", short: "Sun", name: "Sunday" },
];

export function BehaviorPreviewView({ connect }: Readonly<{ connect: ConnectHost }>) {
  const view = useView(BEHAVIOR_PREVIEW_SOURCE, connect);
  // null: nothing typed since the last checked preview.
  const [typed, setTyped] = useState<Draft | null>(null);
  const opened = useRef<BehaviorPreview | null>(null);
  const data = view.state.data;
  if (!data) {
    return <EmptyFrame phase={view.state.phase} loading={previewNotice("behavior-preview.loading")} unavailable={previewAlert("behavior-preview.unavailable")} />;
  }
  opened.current ??= data;

  const saved = draftOf(data);
  const draft = typed ?? saved;
  const dirty = !sameDraft(draft, saved);
  const edited = dirty || !sameDraft(saved, draftOf(opened.current));
  const editing = !data.closed && !view.readOnly;
  const nothingToSave = changesNothing(data);
  const change = (patch: Partial<Draft>) => setTyped({ ...draft, ...patch });

  const updatePreview = async () => {
    const result = await view.run(previewEdit(draft));
    // Anything typed while Cadence was checking stays, and needs its own check.
    if (result?.outcome === "saved") setTyped((current) => (current && sameDraft(current, draft) ? null : current));
  };
  const undo = async () => {
    setTyped(null);
    if (!sameDraft(saved, draftOf(opened.current!))) await view.run(previewArguments(opened.current!.write.arguments));
  };
  const save = async () => {
    const result = await view.send(saveWrite(data));
    const patch = result && afterSaveAttempt(result);
    if (patch) view.update(patch);
  };

  return (
    <ViewFrame view={view} heading={
      <header className="heading">
        <p className="label">{LABELS[data.mode]}</p>
        <h1 className="user-text">{data.title}</h1>
      </header>
    }>
      {data.closed === "saved" ? (
        <p role="status" data-saved>{previewNotice(data.mode === "create" ? "behavior-preview.created" : "behavior-preview.updated")}</p>
      ) : null}
      {nothingToSave && !data.closed ? <p className="muted" role="status" data-no-changes>{previewNotice("behavior-preview.no-changes")}</p> : null}

      <section className="summary">
        <dl className="details">
          {data.details.map((detail) => (
            <div className="detail" key={detail.field} data-field={detail.field} data-changed={detail.changed}>
              <dt>{FIELD_LABELS[detail.field]}</dt>
              <dd className="user-text">
                {detail.value ?? LABELS.none}
                {detail.changed ? <span className="facts was">{LABELS.was}: {detail.previous ?? LABELS.none}</span> : null}
              </dd>
            </div>
          ))}
        </dl>
        {data.steps.length > 0 ? (
          <ol className="step-list" aria-label={LABELS.steps}>
            {data.steps.map((step, index) => (
              <li key={index}>
                <span className="user-text">{index + 1}. {step.title}</span>
                <span className="facts inline">{step.follows_parent ? LABELS.followsParent : step.schedule ?? LABELS.none}</span>
              </li>
            ))}
          </ol>
        ) : null}
      </section>

      {editing ? (
        <div className="fields">
          <label className="field">
            <span>{LABELS.title}</span>
            <input type="text" name="title" maxLength={160} value={draft.title} onInput={(event) => change({ title: event.currentTarget.value })} />
          </label>
          {draft.time !== null ? (
            <label className="field">
              <span>{LABELS.time}</span>
              <input type="time" name="time" value={draft.time} onInput={(event) => change({ time: event.currentTarget.value })} />
            </label>
          ) : null}
          {draft.days ? (
            <fieldset className="days">
              <legend>{LABELS.days}</legend>
              {WEEKDAYS.map((weekday) => {
                const on = draft.days!.includes(weekday.id);
                return (
                  <button key={weekday.id} type="button" className="action day-toggle" aria-pressed={on} aria-label={weekday.name} data-day={weekday.id}
                    onClick={() => change({ days: WEEKDAYS.filter(({ id }) => (id === weekday.id ? !on : draft.days!.includes(id))).map(({ id }) => id) })}>
                    {weekday.short}
                  </button>
                );
              })}
            </fieldset>
          ) : null}
          {draft.opportunity !== null ? (
            <label className="check">
              <input type="checkbox" name="opportunity" checked={draft.opportunity} onChange={(event) => change({ opportunity: event.currentTarget.checked })} />
              <span>{LABELS.opportunity}</span>
            </label>
          ) : null}
        </div>
      ) : null}

      {editing && (dirty || edited || !nothingToSave) ? (
        <div className="actions">
          {dirty ? (
            <button type="button" className="action action-primary" data-action="update-preview" disabled={view.disabled} onClick={() => void updatePreview()}>{LABELS.previewButton}</button>
          ) : nothingToSave ? null : (
            <button type="button" className="action action-primary" data-action="save" disabled={view.disabled} onClick={() => void save()}>
              {data.mode === "create" ? LABELS.createButton : LABELS.updateButton}
            </button>
          )}
          {edited ? <button type="button" className="action action-secondary" data-action="undo-edits" disabled={view.disabled} onClick={() => void undo()}>{LABELS.undo}</button> : null}
        </div>
      ) : null}
    </ViewFrame>
  );
}
