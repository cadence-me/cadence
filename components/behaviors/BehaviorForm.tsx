"use client";

import { COMPACT_UNDERLINED_FIELD_CONTROL_CLASS } from "@/lib/ui/field-classes";
import {
  useActionState,
  useCallback,
  useEffect,
  useRef,
  useId,
  useState,
  type ReactNode,
} from "react";
import { useFormStatus } from "react-dom";

import { ReminderEditor } from "@/components/behaviors/ReminderEditor";
import { SubBehaviorDraftEditor, type SubBehaviorDraft } from "@/components/behaviors/SubBehaviorEditor";
import { SharedTimeChoices } from "./SharedTimeChoices";
import { formatScheduledTimeLabel } from "@cadence/core/services/behavior-values";
import type { ParentOption } from "@/components/behaviors/behavior-list-state";
import { Notice } from "@/components/feedback/Notice";
import { PlaceAutocomplete } from "@/components/travel/PlaceAutocomplete";
import { PlaceMarkerControl, usePlaceLabelActions, type WhereDraft } from "@/components/travel/PlaceLabels";
import type { AlongsideAnswer, AlongsideFormView } from "@cadence/core/resolvers/alongside.resolver";
import type { PlaceSearchCoordinates, PlaceSearchSuggestion } from "@cadence/core/types/place-search";
import type { PlaceSearchClient } from "@/lib/ui/place-search";
import { DesktopFormDraftGuard } from "@/lib/desktop-draft";
import { formatRunDay, localDateIn } from "@/lib/ui/behavior-run";
import type {
  BehaviorActionState,
  BehaviorFormAction,
  BehaviorView,
  BehaviorWhereKind,
  CategoryOption,
} from "@/lib/types/behavior";
import { ScheduleEditor, initialScheduleRows, defaultScheduleRow, nameScheduleRows, resetBehaviorScheduleDraft, type ScheduleFormRow } from "./ScheduleEditor";
export { resetBehaviorScheduleDraft } from "./ScheduleEditor";
export type { ScheduleFormRow, TimeEntryRow } from "./ScheduleEditor";

type BehaviorFormProps = Readonly<{
  mode: "create" | "edit";
  action: BehaviorFormAction;
  categories: CategoryOption[];
  behavior?: BehaviorView;
  defaultTimezone?: string;
  showActiveToggle?: boolean;
  initialState?: BehaviorActionState;
  onSuccess?: (state: BehaviorActionState) => void;
  reminderRuntime?: "web" | "desktop";
  /** Ticket 216: Where filled in from a reviewed suggestion; saving still needs the user. */
  whereDraft?: WhereDraft | null;
  /** Ticket 329: extra settings shown after reminders, such as Complete from Hevy on create. */
  extraFields?: ReactNode;
  /**
   * Behaviors of Opportunity: show Available as an opportunity and No fixed schedule.
   * A runtime that cannot store the flag yet passes false; the stored flag is kept.
   */
  allowOpportunity?: boolean;
  /**
   * Sub-behaviors (depth 1): Behaviors this one may go under. Without it the form has no
   * parent field and saving keeps the stored link. Build it with `parentChoices`.
   */
  parentOptions?: readonly ParentOption[];
  /** True when this Behavior has sub-behaviors, so it can't go under another one. */
  parentLocked?: boolean;
  childrenOfParent?: readonly BehaviorView[];
  initialParentId?: string;
  /** Create mode: let the person draft sub-behaviors that save with this Behavior. */
  allowSubBehaviorDrafts?: boolean;
  /** Unique saved places from other Behaviors for instant zero-cost local matching. */
  savedPlaces?: readonly string[];
  /** Optional override for place autocomplete (tests / desktop). */
  placeSearchClient?: PlaceSearchClient | null;
  /**
   * Ticket 358 (D33): the alongside setting and any current guess. Passed only by the
   * hosted web app while `CADENCE_ALONGSIDE` is on; without it the form has no alongside
   * field and saving keeps the stored answer.
   */
  alongside?: AlongsideFormView;
  /** Ticket 358: the Where suggestion line (`BehaviorPlaceAssist`), shown below Where. */
  whereAssist?: ReactNode;
}>;

const EMPTY_ACTION_STATE: BehaviorActionState = {
  status: "idle",
  message: "",
};

const WHERE_OPTIONS: Array<{ value: BehaviorWhereKind | ""; label: string }> = [
  { value: "", label: "Not set" },
  { value: "anywhere", label: "Anywhere" },
  { value: "home", label: "Home" },
  { value: "place", label: "A place" },
];

export function BehaviorForm({
  mode,
  action,
  categories,
  behavior,
  showActiveToggle = true,
  initialState = EMPTY_ACTION_STATE,
  onSuccess,
  reminderRuntime = "web",
  extraFields,
  whereDraft = null,
  allowOpportunity = true,
  parentOptions,
  parentLocked = false,
  childrenOfParent = [],
  initialParentId = "",
  allowSubBehaviorDrafts = false,
  savedPlaces = [],
  placeSearchClient,
  alongside,
  whereAssist = null,
}: BehaviorFormProps) {
  const planningId = useId();
  const placeLabelActions = usePlaceLabelActions();
  const [selectedCategory, setSelectedCategory] = useState(behavior?.categoryId ?? "");
  const initialPlaceText = whereDraft ? whereDraft.locationText : behavior?.whereKind === "place" ? behavior.locationText ?? "" : "";
  const [whereKind, setWhereKind] = useState<BehaviorWhereKind | "">(whereDraft?.whereKind ?? behavior?.whereKind ?? "");
  const [placeText, setPlaceText] = useState(initialPlaceText);
  const [placeSelection, setPlaceSelection] = useState<Readonly<{
    title: string;
    text: string;
    previousText: string;
    position: PlaceSearchCoordinates | null;
    forState: BehaviorActionState;
  }> | null>(null);
  const [endDay, setEndDay] = useState(behavior?.endOn ?? "");
  const [showEndTime, setShowEndTime] = useState(Boolean(behavior?.endTime));
  const pauseToday = behavior ? localDateIn(behavior.timezone) : "";
  // The pause is set from the Pause picker, not this form; the form only shows it.
  const pauseNote = behavior?.pause && behavior.pause.backOn > pauseToday
    ? `Paused from ${formatRunDay(behavior.pause.fromOn, pauseToday)}, back ${formatRunDay(behavior.pause.backOn, pauseToday)}.`
    : null;
  const [state, formAction] = useActionState(action, initialState);
  const fieldErrors = state.fieldErrors ?? {};
  const [scheduleRows, setScheduleRows] = useState<ScheduleFormRow[]>(() =>
    initialScheduleRows(behavior),
  );
  const [isOpportunity, setIsOpportunity] = useState(behavior?.isOpportunity === true);
  const [alongsideAnswer, setAlongsideAnswer] = useState<AlongsideAnswer>(alongside?.answer ?? "unanswered");
  const unscheduled = scheduleRows.length === 0;
  const storedMode = behavior?.routineSchedule?.kind === "parent"
    ? behavior.routineSchedule.times.length ? "shared" : "independent" : "ordinary";
  const [parentMode, setParentMode] = useState<"ordinary" | "shared" | "independent">(storedMode);
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [parentId, setParentId] = useState(behavior?.parentBehaviorId ?? initialParentId);
  const selectedParent = parentOptions?.find((option) => option.id === parentId);
  const [inheritSchedule, setInheritSchedule] = useState(behavior?.parentBehaviorId ? behavior.inheritParentSchedule ?? true : true);
  const savedSelection = behavior?.routineSchedule?.kind === "follow" ? behavior.routineSchedule.slotIds : null;
  const [selectedSlots, setSelectedSlots] = useState<readonly string[] | null>(savedSelection);
  const [subBehaviorDrafts, setSubBehaviorDrafts] = useState<SubBehaviorDraft[]>([]);
  const parentTitle = selectedParent?.title;
  const isParent = parentMode !== "ordinary" || parentLocked || subBehaviorDrafts.length > 0;
  const showParentField = Boolean(parentOptions) && !isParent && !isOpportunity && (!parentId || selectedParent);
  const followsParent = Boolean(parentId) && inheritSchedule && selectedParent?.sharedTimes?.length !== 0;
  const inRoutine = Boolean(parentId) || isParent;
  // The core mirrors a follower from its parent. Its hidden fields must not validate an unfinished independent draft.
  const submittedRows = parentMode === "independent" ? [] : followsParent ? initialScheduleRows(behavior) : scheduleRows;
  const ownParentTimes = parentMode === "shared" ? scheduleRows.flatMap((row) => row.timeEntries.map((entry) => {
    const start = entry.kind === "exact" ? entry.exactTime : entry.rangeStart;
    return { slotId: entry.id, name: entry.name ?? "", label: /^([01]\d|2[0-3]):[0-5]\d$/.test(start) ? formatScheduledTimeLabel(start) : start };
  })) : parentMode === "independent" ? [] : undefined;
  const legacyFollower = behavior?.parentBehaviorId === parentId && behavior?.inheritParentSchedule && !behavior.routineSchedule;
  let routineMode: "parent" | "follow" | "own" | undefined;
  if (parentMode !== "ordinary") routineMode = "parent";
  else if (showParentField && followsParent && selectedParent?.sharedTimes && (selectedSlots !== null || !legacyFollower)) routineMode = "follow";
  else if (showParentField && (behavior?.routineSchedule || (parentId && !followsParent) || (behavior?.parentBehaviorId && !parentId))) routineMode = "own";
  const hasSavedParentSchedule = mode === "edit" && (parentLocked || storedMode === "shared") && Boolean(behavior?.schedules?.length);
  const [draftDirty, setDraftDirty] = useState(Boolean(whereDraft));
  const formRef = useRef<HTMLFormElement>(null);
  const draftRevisionRef = useRef(0);
  const submittedRevisionRef = useRef<number | null>(null);
  const submittedLocationRef = useRef<string | null>(null);
  const submittedPlaceMarkerRef = useRef<Readonly<{ text: string; position: PlaceSearchCoordinates }> | null>(null);
  const submittingActionRef = useRef(false);

  const markDraftDirty = useCallback(() => {
    draftRevisionRef.current += 1;
    setDraftDirty(true);
  }, []);

  useEffect(() => {
    submittingActionRef.current = false;
    if (state.status === "success" && state.message) {
      if (submittedRevisionRef.current === draftRevisionRef.current) {
        setDraftDirty(false);
      }
      // A changed Where withdraws cached travel estimates (web and desktop hooks listen).
      const submitted = submittedLocationRef.current;
      submittedLocationRef.current = null;
      if (submitted !== null && submitted !== whereSignature(behavior?.whereKind ?? "", behavior?.locationText ?? "") && typeof window !== "undefined") {
        window.dispatchEvent(new Event("cadence:travel-changed"));
      }
      const pendingMarker = submittedPlaceMarkerRef.current;
      submittedPlaceMarkerRef.current = null;
      if (pendingMarker && placeLabelActions?.enabled) {
        void placeLabelActions.recordMarkerFromCoordinates(
          { kind: "saved_place", text: pendingMarker.text },
          pendingMarker.position,
        );
      }
      onSuccess?.(state);
    }
  }, [behavior?.locationText, behavior?.whereKind, onSuccess, placeLabelActions, state]);

  function changeOpportunity(next: boolean) {
    markDraftDirty();
    setIsOpportunity(next);
    // Turning off opportunity restores the ordinary schedule.
    if (!next && scheduleRows.length === 0) {
      setScheduleRows([defaultScheduleRow()]);
    }
  }

  function clearSchedules() {
    markDraftDirty();
    setScheduleRows([]);
  }

  function changeParentMode(next: typeof parentMode) {
    setConfirmRemoval(false);
    markDraftDirty();
    if (next === "independent") {
      setSubBehaviorDrafts((drafts) => drafts.map((draft) => {
        if (!draft.inherit) return draft;
        const schedules = scheduleRows.flatMap((row) => {
          const entries = row.timeEntries.filter((entry) => !draft.slotIds || draft.slotIds.includes(entry.id));
          return entries.length ? [{ ...row, id: "", timeEntries: entries.map((entry) => ({ ...entry, id: "" })) }] : [];
        });
        return { ...draft, inherit: false, slotIds: null, schedules: schedules.length ? schedules : draft.schedules };
      }));
    } else if (next === "shared") {
      setScheduleRows(nameScheduleRows(scheduleRows.length ? scheduleRows : [defaultScheduleRow()]));
    } else if (!scheduleRows.length) {
      setScheduleRows([defaultScheduleRow()]);
    }
    setParentMode(next);
  }

  const resetFormDraft = useCallback(() => {
    draftRevisionRef.current += 1;
    submittedRevisionRef.current = null;
    setDraftDirty(false);
    setSelectedCategory(behavior?.categoryId ?? "");
    setWhereKind(behavior?.whereKind ?? "");
    setPlaceText(behavior?.whereKind === "place" ? behavior.locationText ?? "" : "");
    setPlaceSelection(null);
    setAlongsideAnswer(alongside?.answer ?? "unanswered");
    setEndDay(behavior?.endOn ?? "");
    setShowEndTime(Boolean(behavior?.endTime));
    setIsOpportunity(behavior?.isOpportunity === true);
    setScheduleRows((rows) => resetBehaviorScheduleDraft(rows, behavior));
    setParentId(behavior?.parentBehaviorId ?? initialParentId);
    setSelectedSlots(behavior?.routineSchedule?.kind === "follow" ? behavior.routineSchedule.slotIds : null);
    setParentMode(storedMode);
    setConfirmRemoval(false);
    setInheritSchedule(behavior?.parentBehaviorId ? behavior.inheritParentSchedule ?? true : true);
    setSubBehaviorDrafts([]);
  }, [behavior, alongside?.answer, initialParentId, storedMode]);

  return (
    <form
      ref={formRef}
      action={formAction}
      onChangeCapture={markDraftDirty}
      onReset={(event) => {
        // React resets action forms even after a validation error. Keep the submitted draft for retry.
        if (submittingActionRef.current) {
          event.preventDefault();
          return;
        }
        resetFormDraft();
      }}
      onSubmitCapture={(event) => {
        submittingActionRef.current = true;
        submittedRevisionRef.current = draftRevisionRef.current;
        const data = new FormData(event.currentTarget);
        const where = data.get("where_kind");
        const location = data.get("location_text");
        const whereString = typeof where === "string" ? where : "";
        const locationString = typeof location === "string" ? location : "";
        submittedLocationRef.current = whereSignature(whereString, locationString);
        const activeSelection = placeSelection && !(state.status === "success" && placeSelection.forState !== state) ? placeSelection : null;
        submittedPlaceMarkerRef.current =
          whereString === "place" &&
          activeSelection?.position &&
          locationString.trim() === activeSelection.text.trim()
            ? { text: activeSelection.text, position: activeSelection.position }
            : null;
      }}
      className="grid gap-6"
    >
      <DesktopFormDraftGuard
        dirty={draftDirty}
        onDiscard={() => formRef.current?.reset()}
      />
      {behavior ? (
        <>
          <input type="hidden" name="behavior_id" value={behavior.id} />
          <input
            type="hidden"
            name="expected_updated_at"
            value={behavior.updatedAt}
          />
        </>
      ) : null}
      <FieldError message={fieldErrors.behavior_id} />

      <fieldset className="grid gap-3 border-0 p-0">
        <legend className="sr-only">Behavior details</legend>

        <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,20rem)] lg:grid-cols-[minmax(0,1fr)_minmax(14rem,24rem)]">
          <TextField
            label="Title"
            name="title"
            defaultValue={behavior?.title ?? ""}
            required
            error={fieldErrors.title}
          />

          <SelectField
            label="Category"
            labelClassName="pl-1"
            name="category_id"
            value={selectedCategory}
            onChange={setSelectedCategory}
            error={fieldErrors.category_id}
          >
            <option value="">No category</option>
            {categories.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </SelectField>
          {categories.find((category) => category.id === selectedCategory)?.description ? <p className="break-words text-sm text-muted-readable">{categories.find((category) => category.id === selectedCategory)?.description}</p> : null}
        </div>

        <DescriptionField
          defaultValue={behavior?.description ?? ""}
          error={fieldErrors.description}
        />
        {showParentField ? (
          <div className="grid gap-2">
            <div className="grid gap-3 sm:grid-cols-[minmax(12rem,20rem)_minmax(0,1fr)] sm:items-end lg:grid-cols-[minmax(14rem,24rem)_minmax(0,1fr)]">
              <SelectField
                label="Part of"
                name="parent_behavior_id"
                value={parentId}
                onChange={(value) => {
                  setParentId(value);
                  setSelectedSlots(null);
                  setInheritSchedule(true);
                }}
              >
                {!initialParentId && <option value="">None</option>}
                {parentOptions?.map((option) => (
                  <option key={option.id} value={option.id}>{option.title}</option>
                ))}
              </SelectField>
              {parentId && selectedParent?.sharedTimes?.length !== 0 ? (
                <label className="flex min-h-11 items-center gap-3 text-sm sm:min-h-8">
                  <input type="checkbox" checked={inheritSchedule}
                    onChange={(event) => setInheritSchedule(event.target.checked)}
                    className="h-4 w-4 accent-[var(--primary)]" />
                  Follow parent schedule
                </label>
              ) : null}
            </div>
            {parentId ? <input type="hidden" name="inherit_parent_schedule" value={followsParent ? "true" : "false"} /> : null}
            {followsParent && selectedParent?.sharedTimes && (
              <SharedTimeChoices times={selectedParent.sharedTimes} selected={selectedSlots} onChange={setSelectedSlots} />
            )}
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-[minmax(12rem,20rem)_minmax(0,1fr)] lg:grid-cols-[minmax(14rem,24rem)_minmax(0,1fr)]">
          <SelectField
            label="Where"
            name="where_kind"
            value={whereKind}
            onChange={(value) => {
              const next = value as BehaviorWhereKind | "";
              setWhereKind(next);
              if (next !== "place") setPlaceSelection(null);
            }}
            error={fieldErrors.where_kind}
          >
            {WHERE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </SelectField>
          {whereKind === "place" ? (
            <div className="grid min-w-0 gap-1 text-sm">
              <label htmlFor={`${planningId}-place`}>Place</label>
              <PlaceAutocomplete
                id={`${planningId}-place`}
                name="location_text"
                value={placeText}
                required
                ariaInvalid={Boolean(fieldErrors.location_text)}
                placeholder="Search an address or place name"
                savedPlaces={savedPlaces}
                searchClient={placeSearchClient}
                className={`w-full min-w-0 ${COMPACT_UNDERLINED_FIELD_CONTROL_CLASS}`}
                onChange={(nextValue) => {
                  setPlaceText(nextValue);
                  setPlaceSelection(null);
                  markDraftDirty();
                }}
                onSelect={(suggestion: PlaceSearchSuggestion) => {
                  const activeSelection = placeSelection && !(state.status === "success" && placeSelection.forState !== state) ? placeSelection : null;
                  const previousText = activeSelection ? activeSelection.previousText : placeText;
                  setPlaceText(suggestion.formatted);
                  setPlaceSelection({
                    title: suggestion.title,
                    text: suggestion.formatted,
                    previousText,
                    position: suggestion.position,
                    forState: state,
                  });
                  markDraftDirty();
                }}
              />
              <FieldError message={fieldErrors.location_text} />
              {placeSelection && !(state.status === "success" && placeSelection.forState !== state) ? (
                <Notice
                  id={placeSelection.position && placeLabelActions?.enabled
                    ? "place-search.place-selected-with-marker"
                    : "place-search.place-selected"}
                  params={{ title: placeSelection.title }}
                  className="text-xs leading-5"
                  data={{ "data-place-selection": true }}
                  action={
                    <button
                      type="button"
                      className="product-action product-action-secondary ml-2"
                      onClick={() => {
                        setPlaceText(placeSelection.previousText);
                        setPlaceSelection(null);
                        submittedPlaceMarkerRef.current = null;
                        markDraftDirty();
                      }}
                    >
                      Undo
                    </button>
                  }
                />
              ) : null}
            </div>
          ) : null}
        </div>
        {whereAssist}
        {whereDraft ? <p className="text-sm" role="status">Where is filled in from a suggestion. Save to keep it.</p> : null}
        {whereKind === "home" ? <PlaceMarkerControl place={{ kind: "home" }} />
          : whereKind === "place" ? <PlaceMarkerControl place={{ kind: "saved_place", text: placeText }} /> : null}
        <p className="text-sm text-muted-readable">Travel estimates and scheduling advice work better when Where is set.</p>
        {alongside ? (
          <AlongsideField
            answer={alongsideAnswer}
            guess={alongside.guess}
            questionOpen={alongside.questionOpen === true}
            error={fieldErrors.alongside}
            onChange={setAlongsideAnswer}
            onAcceptGuess={(answer) => {
              setAlongsideAnswer(answer);
              markDraftDirty();
            }}
          />
        ) : null}
      </fieldset>

      <fieldset className="grid gap-3 border-0 p-0">
        <legend className="mb-2 text-lg leading-tight">Schedule</legend>

        {!parentId && !isOpportunity && (allowSubBehaviorDrafts || parentOptions || isParent) && (
          <fieldset className="grid gap-1">
            <legend className="sr-only">Schedule type</legend>
            {([
              ...(storedMode === "ordinary" && !subBehaviorDrafts.length ? [["ordinary", parentLocked ? "Keep current schedule" : "Schedule this behavior"]] as const : []),
              ["shared", "Use a parent schedule"], ["independent", "Use sub-behavior schedules"],
            ] as const).map(([value, label]) => (
              <label key={value} className="flex min-h-8 items-center gap-2 text-sm">
                <input type="radio" name="schedule_type" value={value} checked={parentMode === value}
                  onChange={() => value === "independent" && hasSavedParentSchedule
                    ? setConfirmRemoval(true) : changeParentMode(value)}
                  className="h-4 w-4 accent-[var(--primary)]" />
                {label}
              </label>
            ))}
          </fieldset>
        )}
        {confirmRemoval && (
          <div className="grid gap-2 border-l border-line pl-3 text-sm" role="group" aria-label="Remove the parent schedule?">
            <strong>Remove the parent schedule?</strong>
            <p>Each following sub-behavior will keep its current times on its own schedule.</p>
            {childrenOfParent.filter((child) => child.inheritParentSchedule).map((child) => (
              <p key={child.id}>{child.title} · {child.scheduleSummary}</p>
            ))}
            <div className="flex flex-wrap gap-4">
              <button type="button" className="product-action product-action-primary" onClick={() => changeParentMode("independent")}>
                Keep times and remove schedule
              </button>
              <button type="button" className="product-action product-action-secondary" onClick={() => setConfirmRemoval(false)}>Cancel</button>
            </div>
          </div>
        )}
        {routineMode && <input type="hidden" name="routine_schedule_mode" value={routineMode} />}
        {parentMode === "independent" && <p className="text-sm text-muted-readable">Each sub-behavior sets its own times and reminders.</p>}
        <div className="grid min-w-0 gap-4 sm:grid-cols-2" hidden={parentMode === "independent"}>
          <div className="grid min-w-0 gap-1 text-sm">
            <label htmlFor={`${planningId}-duration`}>Intended duration (minutes)</label>
            <input id={`${planningId}-duration`} name="default_duration_minutes"
              type="number" min={1} max={1440} step={1}
              defaultValue={behavior?.defaultDurationMinutes ?? ""}
              aria-invalid={Boolean(fieldErrors.default_duration_minutes)}
              aria-describedby={`${planningId}-duration-help`}
              className="min-h-11 min-w-0 w-full border-0 border-b border-line bg-background px-0 text-base" />
            <div id={`${planningId}-duration-help`}>
              <p className="text-muted-readable">Optional. Cadence plans with this until the Behavior has 3 tracked completions, then with your tracked time.</p>
              <FieldError message={fieldErrors.default_duration_minutes} />
            </div>
          </div>
          <div className="grid min-w-0 gap-1 text-sm" hidden={followsParent}>
            <label htmlFor={`${planningId}-end-date`}>Ends after</label>
            <input id={`${planningId}-end-date`} name="end_on" type="date"
              min="0001-01-01" max="9999-12-30" value={endDay}
              onChange={(event) => setEndDay(event.target.value)}
              aria-invalid={Boolean(fieldErrors.end_on)}
              aria-describedby={`${planningId}-end-date-help`}
              className="min-h-11 min-w-0 w-full border-0 border-b border-line bg-background px-0 text-base" />
            {endDay && showEndTime ? (
              <span className="flex flex-wrap items-center gap-x-2">
                <label htmlFor={`${planningId}-end-time`} className="sr-only">Ends at</label>
                <span aria-hidden="true">at</span>
                <input id={`${planningId}-end-time`} name="end_time" type="time"
                  defaultValue={behavior?.endTime?.slice(0, 5) ?? ""}
                  aria-invalid={Boolean(fieldErrors.end_time)}
                  className="min-h-11 min-w-0 border-0 border-b border-line bg-background px-0 text-base" />
                <button type="button" className="product-action product-action-secondary min-h-11"
                  onClick={() => setShowEndTime(false)}>End of day instead</button>
              </span>
            ) : (
              <>
                <input type="hidden" name="end_time" value="" />
                {endDay ? (
                  <span className="flex flex-wrap items-center gap-x-1 text-muted-readable">
                    <span>end of day</span>
                    <span aria-hidden="true">·</span>
                    <button type="button" className="product-action product-action-primary min-h-11"
                      onClick={() => setShowEndTime(true)}>Set a time</button>
                  </span>
                ) : null}
              </>
            )}
            <div id={`${planningId}-end-date-help`}>
              <p className="text-muted-readable">Optional. The last day it runs. After it, the behavior moves to Not running. Nothing is archived.</p>
              {pauseNote ? <p className="text-muted-readable">{pauseNote}</p> : null}
              <FieldError message={fieldErrors.end_on ?? fieldErrors.end_time ?? fieldErrors.pause} />
            </div>
          </div>
        </div>

        {allowOpportunity && !inRoutine ? (
          <div className="grid gap-1 text-sm">
            <input type="hidden" name="is_opportunity" value="false" />
            <label className="flex min-h-11 items-center gap-2 py-1">
              <input
                type="checkbox"
                name="is_opportunity"
                value="true"
                checked={isOpportunity}
                onChange={(event) => changeOpportunity(event.currentTarget.checked)}
                className="h-4 w-4 accent-[var(--primary)]"
              />
              Available as an opportunity
            </label>
            {isOpportunity && !unscheduled ? (
              <button type="button" onClick={clearSchedules}
                className="product-action product-action-secondary min-h-11 justify-self-start">
                No fixed schedule
              </button>
            ) : null}
          </div>
        ) : behavior?.isOpportunity ? (
          <input type="hidden" name="is_opportunity" value="true" />
        ) : null}
        {unscheduled && isOpportunity ? <Notice id="opportunity.no-schedule" className="text-sm" /> : null}

        {followsParent && parentTitle ? (
          <Notice id="sub-behaviors.follows-parent" params={{ parent: parentTitle }} className="text-sm" />
        ) : null}
        <ScheduleEditor rows={submittedRows} named={parentMode === "shared"} hidden={followsParent || parentMode === "independent"} onChange={(rows) => {
          markDraftDirty();
          setScheduleRows(rows);
        }} />
        <FieldError message={fieldErrors.recurrence} />
        <FieldError message={fieldErrors.schedule} />
      </fieldset>

      {allowSubBehaviorDrafts && mode === "create" && !parentId && !isOpportunity ? (
        <SubBehaviorDraftEditor
          drafts={subBehaviorDrafts}
          sharedTimes={ownParentTimes}
          runtime={reminderRuntime}
          onChange={(drafts) => {
            markDraftDirty();
            if (drafts.length && parentMode === "ordinary") changeParentMode("shared");
            setSubBehaviorDrafts(drafts);
          }}
        />
      ) : null}

      {!isParent && <div>
        <ReminderEditor
          runtime={reminderRuntime}
          browserReminderEnabled={behavior?.browserReminderEnabled ?? true}
          emailReminderEnabled={behavior?.emailReminderEnabled ?? false}
          reminderOffsetMinutes={behavior?.reminderOffsetMinutes ?? 0}
          showOffset={!unscheduled}
          error={fieldErrors.reminders}
        />
      </div>}
      {isParent && (
        <>
          <input type="hidden" name="reminder_offset" value={behavior?.reminderOffsetMinutes ?? 0} />
          {behavior?.browserReminderEnabled && <input type="hidden" name="browser_reminder" value="on" />}
          {behavior?.emailReminderEnabled && <input type="hidden" name="email_reminder" value="on" />}
        </>
      )}

      {extraFields}

      {mode === "edit" && showActiveToggle ? (
        <label className="flex min-h-12 items-center gap-3 border-b border-line py-2 text-sm">
          <input
            type="checkbox"
            name="active"
            defaultChecked={behavior?.active ?? true}
            className="h-4 w-4 accent-[var(--primary)]"
          />
          Active
        </label>
      ) : null}
      {mode === "edit" && !showActiveToggle && behavior?.active ? (
        <input type="hidden" name="active" value="on" />
      ) : null}
      <FieldError message={fieldErrors.active} />

      <div className="flex flex-col gap-3 text-sm sm:flex-row sm:items-center sm:gap-5">
        <SubmitButton />
        <button
          type="reset"
          className="product-action product-action-secondary min-h-11 justify-self-start py-2 text-sm"
        >
          Cancel
        </button>
        <ActionMessage state={state} onReload={() => window.location.reload()} />
      </div>
    </form>
  );
}

/**
 * Ticket 358 (D33): one three-state control. Not answered posts an empty value; while it
 * is chosen and a guess exists, the guess shows as a guess with one button to use it.
 * Using it fills the field; Save stores it like every other field.
 */
function AlongsideField({
  answer,
  guess,
  questionOpen,
  error,
  onChange,
  onAcceptGuess,
}: Readonly<{
  answer: AlongsideAnswer;
  guess: boolean | null;
  /** Ticket 360: `alongsideQuestionOpen` for the saved values (unanswered, guess yes). */
  questionOpen: boolean;
  error?: string;
  onChange: (answer: AlongsideAnswer) => void;
  onAcceptGuess: (answer: AlongsideAnswer) => void;
}>) {
  const guessAnswer: AlongsideAnswer | null = questionOpen ? "yes" : guess === null ? null : guess ? "yes" : "no";
  return (
    <div className="grid gap-1 sm:max-w-[20rem] lg:max-w-[24rem]" data-alongside-field={answer}
      data-alongside-question={questionOpen && answer === "unanswered" ? "open" : undefined}>
      <SelectField
        label="Can be done alongside other things"
        name="alongside"
        value={answer === "unanswered" ? "" : answer}
        onChange={(value) => onChange(value === "yes" || value === "no" ? value : "unanswered")}
        error={error}
      >
        <option value="">Not answered</option>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </SelectField>
      {answer === "unanswered" && guessAnswer ? (
        <Notice
          id="alongside.form-guess"
          params={{ guess: guessAnswer }}
          className="text-sm leading-6"
          data={{ "data-alongside-guess": guessAnswer }}
          action={
            <button
              type="button"
              className="product-action product-action-secondary min-h-11"
              onClick={() => onAcceptGuess(guessAnswer)}
            >
              Use the guess
            </button>
          }
        />
      ) : null}
    </div>
  );
}

// Location text only counts for A place, matching the form parser.
function whereSignature(whereKind: string, locationText: string): string {
  return whereKind === "place" ? `place:${locationText.trim()}` : whereKind;
}

function TextField({
  label,
  name,
  defaultValue,
  required = false,
  error,
  onValueChange,
}: Readonly<{
  label: string;
  name: string;
  defaultValue: string;
  required?: boolean;
  error?: string;
  onValueChange?: (value: string) => void;
}>) {
  return (
    <label className="grid gap-1 text-sm">
      <span>{label}</span>
      <input
        type="text"
        name={name}
        defaultValue={defaultValue}
        required={required}
        onChange={onValueChange ? (event) => onValueChange(event.target.value) : undefined}
        aria-invalid={error ? "true" : undefined}
        className={COMPACT_UNDERLINED_FIELD_CONTROL_CLASS}
      />
      <FieldError message={error} />
    </label>
  );
}

function DescriptionField({
  defaultValue,
  error,
}: Readonly<{
  defaultValue: string;
  error?: string;
}>) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    resizeTextarea(textareaRef.current);
  }, [defaultValue]);

  return (
    <label className="grid gap-1 text-sm">
      <span>Description</span>
      <textarea
        ref={textareaRef}
        name="description"
        defaultValue={defaultValue}
        rows={1}
        aria-invalid={error ? "true" : undefined}
        onInput={(event) => resizeTextarea(event.currentTarget)}
        className={`${COMPACT_UNDERLINED_FIELD_CONTROL_CLASS} resize-none overflow-hidden`}
      />
      <FieldError message={error} />
    </label>
  );
}

function SelectField({
  label,
  labelClassName,
  controlClassName = COMPACT_UNDERLINED_FIELD_CONTROL_CLASS,
  name,
  defaultValue,
  value,
  onChange,
  error,
  children,
}: Readonly<{
  label: string;
  labelClassName?: string;
  controlClassName?: string;
  name: string;
  defaultValue?: string;
  value?: string;
  onChange?: (value: string) => void;
  error?: string;
  children: ReactNode;
}>) {
  return (
    <label className="grid min-w-0 gap-1 text-sm">
      <span className={labelClassName}>{label}</span>
      <select
        name={name}
        defaultValue={value === undefined ? defaultValue : undefined}
        value={value}
        onChange={(event) => onChange?.(event.currentTarget.value)}
        aria-invalid={error ? "true" : undefined}
        className={`min-w-0 max-w-full ${controlClassName}`}
      >
        {children}
      </select>
      <FieldError message={error} />
    </label>
  );
}

function FieldError({ message }: Readonly<{ message?: string }>) {
  if (!message) {
    return null;
  }

  return (
    <span className="text-sm leading-6 text-accent" role="alert">
      {message}
    </span>
  );
}

function SubmitButton() {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending}
      className="product-action product-action-primary min-h-11 py-2 text-sm font-bold"
    >
      {pending ? "Saving..." : "Save behavior"}
    </button>
  );
}

function resizeTextarea(textarea: HTMLTextAreaElement | null) {
  if (!textarea) {
    return;
  }

  textarea.style.height = "0px";
  textarea.style.height = `${textarea.scrollHeight}px`;
}

function ActionMessage({
  state,
  onReload,
}: Readonly<{
  state: BehaviorActionState;
  onReload: () => void;
}>) {
  if (state.status === "idle" || !state.message) {
    return null;
  }

  return (
    <div
      className={[
        "border-t border-line pt-2 text-sm leading-6 sm:border-t-0 sm:pt-0",
        state.status === "success" ? "text-foreground" : "text-accent",
      ].join(" ")}
      role={state.status === "error" ? "alert" : "status"}
    >
      <p>{state.message}</p>
      {state.conflict ? (
        <button
          type="button"
          onClick={onReload}
          className="product-action product-action-secondary min-h-11 py-2 text-sm"
        >
          Reload behavior
        </button>
      ) : null}
    </div>
  );
}
