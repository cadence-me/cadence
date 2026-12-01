"use client";

import { useId, useState, useTransition, type ReactNode } from "react";

import { Notice } from "@/components/feedback/Notice";
import { AlertNotice } from "@/components/feedback/AlertNotice";
import type { NoticeId, NoticeParams } from "@cadence/core/notices";
import { SUB_BEHAVIOR_COUNT_FIELD, subBehaviorField } from "@/components/behaviors/sub-behavior-form-data";
import type { ParentOption } from "@/components/behaviors/behavior-list-state";
import type { BehaviorActionState, BehaviorView } from "@/lib/types/behavior";
import { ScheduleEditor, defaultScheduleRow, type ScheduleFormRow } from "./ScheduleEditor";
import { SharedTimeChoices } from "./SharedTimeChoices";
import { ReminderEditor } from "./ReminderEditor";
import { parentOption, effectiveScheduleLabel, type SharedTimeOption } from "./behavior-list-state";

const MAX_DRAFTS = 50;
const LINE_INPUT = "min-h-8 min-w-0 border-0 border-b border-line bg-background px-0 py-1 text-sm text-foreground";
const SMALL_ACTION = "product-action product-action-secondary min-h-11 text-xs sm:min-h-8";

export type SubBehaviorDraft = {
  key: string;
  title: string;
  description: string;
  inherit: boolean;
  slotIds: string[] | null;
  schedules: ScheduleFormRow[];
};

type Outcome = { id: NoticeId; params?: NoticeParams } | { error: string } | null;

let draftSequence = 0;

export function newSubBehaviorDraft(): SubBehaviorDraft {
  draftSequence += 1;
  return {
    key: `sub-behavior-draft-${draftSequence}`,
    title: "",
    description: "",
    inherit: true,
    slotIds: null,
    schedules: [defaultScheduleRow()],
  };
}

/**
 * Drafted sub-behaviors inside a create form. The fields post with the form
 * (`sub-behavior-form-data.ts`), so web and Mac actions read the same names.
 */
export function SubBehaviorDraftEditor({
  drafts,
  sharedTimes,
  runtime,
  onChange,
}: Readonly<{
  drafts: readonly SubBehaviorDraft[];
  sharedTimes?: readonly SharedTimeOption[];
  runtime: "web" | "desktop";
  onChange: (drafts: SubBehaviorDraft[]) => void;
}>) {
  const update = (key: string, patch: Partial<SubBehaviorDraft>) =>
    onChange(drafts.map((draft) => (draft.key === key ? { ...draft, ...patch } : draft)));
  const move = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= drafts.length) return;
    const next = [...drafts];
    [next[index], next[target]] = [next[target]!, next[index]!];
    onChange(next);
  };

  return (
    <fieldset className="grid gap-3 border-0 p-0" data-sub-behavior-editor="draft">
      <legend className="mb-2 text-lg leading-tight">Sub-behaviors</legend>
      <input type="hidden" name={SUB_BEHAVIOR_COUNT_FIELD} value={drafts.length} />
      {drafts.length > 0 ? (
        <ol className="grid gap-4">
          {drafts.map((draft, index) => (
            <SubBehaviorDraftRow
              key={draft.key}
              draft={draft}
              index={index}
              sharedTimes={sharedTimes}
              runtime={runtime}
              isFirst={index === 0}
              isLast={index === drafts.length - 1}
              onChange={(patch) => update(draft.key, patch)}
              onMove={(direction) => move(index, direction)}
              onRemove={() => onChange(drafts.filter((item) => item.key !== draft.key))}
            />
          ))}
        </ol>
      ) : null}
      <button
        type="button"
        onClick={() => onChange([...drafts, { ...newSubBehaviorDraft(), inherit: sharedTimes?.length !== 0 }])}
        disabled={drafts.length >= MAX_DRAFTS}
        className="product-action product-action-primary justify-self-start text-sm"
      >
        Add sub-behavior
      </button>
    </fieldset>
  );
}

function SubBehaviorDraftRow({
  draft,
  index,
  isFirst,
  isLast,
  sharedTimes,
  runtime,
  onChange,
  onMove,
  onRemove,
}: Readonly<{
  draft: SubBehaviorDraft;
  index: number;
  sharedTimes?: readonly SharedTimeOption[];
  runtime: "web" | "desktop";
  isFirst: boolean;
  isLast: boolean;
  onChange: (patch: Partial<SubBehaviorDraft>) => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}>) {
  const inherits = draft.inherit && sharedTimes?.length !== 0;
  const name = (field: string) => subBehaviorField(index, field);
  const label = draft.title.trim() || `sub-behavior ${index + 1}`;

  return (
    <li className="grid gap-2 border-l border-line pl-3" data-sub-behavior-draft={index}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-sm">
          <span>Title</span>
          <input type="text" name={name("title")} value={draft.title} required maxLength={160}
            onChange={(event) => onChange({ title: event.target.value })} className={LINE_INPUT} />
        </label>
        <label className="grid gap-1 text-sm">
          <span>Description</span>
          <input type="text" name={name("description")} value={draft.description} maxLength={1000}
            onChange={(event) => onChange({ description: event.target.value })} className={LINE_INPUT} />
        </label>
      </div>
      <input type="hidden" name={name("inherit")} value={inherits ? "true" : "false"} />
      {sharedTimes?.length !== 0 && (
        <label className="inline-flex min-h-11 items-center gap-2 text-sm sm:min-h-8">
          <input type="checkbox" checked={inherits} onChange={(event) => onChange({ inherit: event.target.checked })}
            className="h-4 w-4 accent-[var(--primary)]" />
          Follow parent schedule
        </label>
      )}
      {inherits && sharedTimes ? (
        <>
          <input type="hidden" name={name("routine_schedule_mode")} value="follow" />
          <SharedTimeChoices times={sharedTimes} selected={draft.slotIds} prefix={name("")}
            onChange={(slotIds) => onChange({ slotIds })} />
        </>
      ) : null}
      {!inherits && (
        <ScheduleEditor rows={draft.schedules} prefix={name("")} onChange={(schedules) => onChange({ schedules })} />
      )}
      <details>
        <summary className="product-disclosure-trigger min-h-8 text-sm">Reminder settings</summary>
        <ReminderEditor prefix={name("")} runtime={runtime} browserReminderEnabled emailReminderEnabled={false} reminderOffsetMinutes={0} />
      </details>
      <div className="flex flex-wrap gap-x-4">
        <button type="button" className={SMALL_ACTION} disabled={isFirst} onClick={() => onMove(-1)} aria-label={`Move ${label} up`}>Up</button>
        <button type="button" className={SMALL_ACTION} disabled={isLast} onClick={() => onMove(1)} aria-label={`Move ${label} down`}>Down</button>
        <button type="button" className="product-action product-action-danger min-h-11 text-xs sm:min-h-8" onClick={onRemove} aria-label={`Remove ${label}`}>Remove</button>
      </div>
    </li>
  );
}

export type SubBehaviorManageActions = Readonly<{
  /** Saves the sibling order. Ids name every live sub-behavior once. */
  onReorder?: (orderedIds: string[]) => Promise<BehaviorActionState>;
  /** Makes one sub-behavior its own Behavior again. */
  onDetach?: (subBehavior: BehaviorView) => Promise<BehaviorActionState>;
  /** Moves an existing standalone Behavior under this parent; it follows the parent's schedule. */
  onAttach?: (behaviorId: string, inherit: boolean, slotIds?: readonly string[]) => Promise<BehaviorActionState>;
  /** Creates a new sub-behavior that follows the parent's schedule. */
  onCreate?: (title: string) => Promise<BehaviorActionState>;
}>;

/**
 * The sub-behaviors of a saved parent: order, detach, and add new or existing ones.
 * Every write goes through an injected callback, so the Mac uses its local actions.
 */
export function SubBehaviorManager({
  parent,
  subBehaviors,
  candidates = [],
  actions,
}: Readonly<{
  parent: BehaviorView;
  subBehaviors: readonly BehaviorView[];
  /** Standalone Behaviors that may move under this parent. */
  candidates?: readonly ParentOption[];
  actions: SubBehaviorManageActions;
}>) {
  const id = useId();
  const [pending, startTransition] = useTransition();
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [newTitle, setNewTitle] = useState("");
  const [attachId, setAttachId] = useState("");
  const [followOnAttach, setFollowOnAttach] = useState(false);
  const [attachSlots, setAttachSlots] = useState<string[] | null>(null);
  const [detachId, setDetachId] = useState("");
  const toDetach = subBehaviors.find((child) => child.id === detachId);
  const sharedTimes = parentOption(parent).sharedTimes;
  const attachFollows = !sharedTimes || (sharedTimes.length > 0 && followOnAttach);
  const ids = subBehaviors.map((behavior) => behavior.id);

  function run(task: () => Promise<BehaviorActionState>, success: Exclude<Outcome, null | { error: string }>, after?: () => void) {
    setOutcome(null);
    // Started outside the transition so an optimistic change in the callback shows at once.
    const pendingResult = task();
    startTransition(async () => {
      try {
        const result = await pendingResult;
        if (result.status === "error") {
          setOutcome({ error: result.message });
          return;
        }
        after?.();
        setOutcome(success);
      } catch (error) {
        setOutcome({ error: error instanceof Error ? error.message : String(error) });
      }
    });
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (!actions.onReorder || target < 0 || target >= ids.length) return;
    const next = [...ids];
    [next[index], next[target]] = [next[target]!, next[index]!];
    const reorder = actions.onReorder;
    run(() => reorder(next), { id: "sub-behaviors.reordered" });
  }

  return (
    <section className="grid gap-3 border-t border-line pt-4" aria-labelledby={`${id}-title`} data-sub-behavior-editor="manage">
      <h4 id={`${id}-title`} className="text-sm">Sub-behaviors</h4>
      {subBehaviors.length > 0 ? (
        <ol className="grid divide-y divide-line">
          {subBehaviors.map((behavior, index) => (
            <li key={behavior.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-1 text-sm">
              <span className="min-w-0 break-words">
                {behavior.title}
                <span className="text-muted-readable"> · {effectiveScheduleLabel(behavior)}</span>
              </span>
              <span className="flex flex-wrap gap-x-4">
                {actions.onReorder ? (
                  <>
                    <button type="button" className={SMALL_ACTION} disabled={pending || index === 0}
                      onClick={() => move(index, -1)} aria-label={`Move ${behavior.title} up`}>Up</button>
                    <button type="button" className={SMALL_ACTION} disabled={pending || index === subBehaviors.length - 1}
                      onClick={() => move(index, 1)} aria-label={`Move ${behavior.title} down`}>Down</button>
                  </>
                ) : null}
                {actions.onDetach ? (
                  <button type="button" className={SMALL_ACTION} disabled={pending}
                    onClick={() => setDetachId(behavior.id)}
                    aria-label={`Detach ${behavior.title}`}>Detach</button>
                ) : null}
              </span>
            </li>
          ))}
        </ol>
      ) : null}

      {toDetach && actions.onDetach && (
        <div className="grid gap-2 border-l border-line pl-3 text-sm" role="group" aria-label={`Detach ${toDetach.title}?`}>
          <strong>Detach {toDetach.title}?</strong>
          <p>{toDetach.title} will keep its schedule as a standalone Behavior.</p>
          {subBehaviors.length === 1 && <p>{parent.title} will have no sub-behaviors or scheduled Occurrences.</p>}
          <div className="flex gap-4">
            <button type="button" disabled={pending} className={SMALL_ACTION}
              onClick={() => run(() => actions.onDetach!(toDetach), { id: "sub-behaviors.detached", params: { title: toDetach.title } }, () => setDetachId(""))}>
              Detach sub-behavior
            </button>
            <button type="button" disabled={pending} className={SMALL_ACTION} onClick={() => setDetachId("")}>Cancel</button>
          </div>
        </div>
      )}
      {actions.onCreate ? (
        <form
          className="flex flex-wrap items-end gap-x-4 gap-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            const title = newTitle.trim();
            if (!title) return;
            run(() => actions.onCreate!(title), { id: "sub-behaviors.added", params: { title, parent: parent.title } }, () => setNewTitle(""));
          }}
        >
          <label className="grid min-w-0 flex-1 gap-1 text-sm sm:max-w-xs">
            <span>New sub-behavior</span>
            <input type="text" value={newTitle} maxLength={160} onChange={(event) => setNewTitle(event.target.value)} className={LINE_INPUT} />
          </label>
          <button type="submit" disabled={pending || !newTitle.trim()} className="product-action product-action-primary min-h-11 text-sm sm:min-h-8">Add</button>
        </form>
      ) : null}

      {actions.onAttach && candidates.length > 0 ? (
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2">
          <label className="grid min-w-0 flex-1 gap-1 text-sm sm:max-w-xs">
            <span>Add an existing behavior</span>
            <select value={attachId} onChange={(event) => { setAttachId(event.target.value); setFollowOnAttach(false); setAttachSlots(null); }} className={LINE_INPUT}>
              <option value="">Choose a behavior</option>
              {candidates.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.title}</option>)}
            </select>
          </label>
          {attachId && Boolean(sharedTimes?.length) && (
            <label className="inline-flex min-h-8 items-center gap-2 text-sm">
              <input type="checkbox" checked={followOnAttach} onChange={(event) => setFollowOnAttach(event.target.checked)} />
              Follow parent schedule
            </label>
          )}
          {attachId && attachFollows && sharedTimes && (
            <SharedTimeChoices times={sharedTimes} selected={attachSlots} onChange={setAttachSlots} />
          )}
          <button type="button" disabled={pending || !attachId || (attachFollows && attachSlots?.length === 0)} className="product-action product-action-primary min-h-11 text-sm sm:min-h-8"
            onClick={() => {
              const title = candidates.find((candidate) => candidate.id === attachId)?.title ?? "";
              run(() => actions.onAttach!(attachId, attachFollows, attachFollows && sharedTimes ? attachSlots ?? sharedTimes.map((time) => time.slotId) : undefined), { id: "sub-behaviors.added", params: { title, parent: parent.title } }, () => setAttachId(""));
            }}>Add</button>
        </div>
      ) : null}

      <OutcomeLine outcome={outcome} />
    </section>
  );
}

function OutcomeLine({ outcome }: Readonly<{ outcome: Outcome }>): ReactNode {
  if (!outcome) return null;
  if ("error" in outcome) {
    return <AlertNotice kind="write_refused" label={false} variant="inline" size="small">{outcome.error}</AlertNotice>;
  }
  return <Notice id={outcome.id} params={outcome.params} announce="status" className="text-sm" />;
}
