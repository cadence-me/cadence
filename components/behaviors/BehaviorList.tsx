"use client";

import { SourceLinkSettings } from "@/components/behaviors/SourceLinkSettings";
import { webSourceLinkCoordinator, type SourceLinkCoordinator } from "@/lib/ui/source-links";
import type { BehaviorEditField, BehaviorEditTarget } from "@/lib/ui/advisor";
import { RuntimeLink as Link } from "@cadence/ui/runtime";
import type { CSSProperties, ReactNode } from "react";
import { useActionState, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFormStatus } from "react-dom";

import { collectSavedBehaviorPlaces } from "@cadence/core/services/place-search";
import type { AlongsideFormView } from "@cadence/core/resolvers/alongside.resolver";
import { BehaviorForm } from "@/components/behaviors/BehaviorForm";
import { Notice } from "@/components/feedback/Notice";
import { BehaviorRunControls } from "@/components/behaviors/BehaviorRunControls";
import { isNotRunning, localDateIn, notRunningLabel, upcomingRunNote } from "@/lib/ui/behavior-run";
import { BehaviorPlaceAssist, type WhereDraft } from "@/components/travel/PlaceLabels";
import { BehaviorReviewTimeReset } from "@/components/behaviors/BehaviorReviewTimeReset";
import {
  BEHAVIOR_CREATED_EVENT,
  isBehaviorCreatedEvent,
} from "@/components/behaviors/behavior-events";
import {
  isUnscheduledOpportunity,
  attachCandidates,
  groupSubBehaviors,
  parentOption,
  effectiveScheduleLabel,
  type ParentOption,
  parentChoices,
  projectBehaviorList,
  type BehaviorSort,
  reconcileCreatedBehaviorViews,
  upsertBehaviorView,
} from "@/components/behaviors/behavior-list-state";
import { SubBehaviorManager, type SubBehaviorManageActions } from "@/components/behaviors/SubBehaviorEditor";
import { behaviorViewFormData, newSubBehaviorFormData } from "@/components/behaviors/sub-behavior-form-data";
import { NOTE_ACTION_FOOTER_CLASS, NOTE_SAVED_STATUS_CLASS } from "@/components/notes/NoteEditor";
import { OccurrenceNoteForm } from "@/components/timeline/OccurrenceNoteForm";
import { DesktopFormDraftGuard } from "@/lib/desktop-draft";
import type { NoteShortcutAction } from "@/components/note-shortcuts/NoteShortcutControls";
import type { NoteShortcut, NoteShortcutView } from "@cadence/core/types/note-shortcut";
import { StatusButtons } from "@/components/timeline/StatusButtons";
import type {
  AnalyticsBehaviorDayCell,
  AnalyticsBehaviorDayState,
  AnalyticsBehaviorSummary,
  AnalyticsOverallDayState,
  AnalyticsParentSummary,
  AnalyticsRangeDays,
  AnalyticsStatusCounts,
  AnalyticsView,
} from "@/lib/types/analytics";
import type {
  BehaviorActionState,
  BehaviorFormAction,
  BehaviorView,
  CategoryOption,
} from "@/lib/types/behavior";
import { PeriodList } from "@/components/periods/PeriodControl";
import type { PeriodActions, PeriodView } from "@/lib/types/period";
import type {
  OccurrenceFormAction,
  TimeTrackingFormAction,
} from "@/lib/types/timeline";

type BehaviorListProps = Readonly<{
  activeBehaviors: BehaviorView[];
  archivedBehaviors: BehaviorView[];
  categories: CategoryOption[];
  analytics: AnalyticsView;
  updateAction: BehaviorFormAction;
  archiveAction: BehaviorFormAction;
  restoreAction: BehaviorFormAction;
  archiveNoteAction: BehaviorFormAction;
  /**
   * End now, Start again, Pause and Resume now (Ended and Paused). FormData:
   * behavior_id, expected_updated_at, run_action, and for a pause pause_from_on and
   * pause_back_on. Without it the run controls are hidden.
   */
  runAction?: BehaviorFormAction;
  statusAction: OccurrenceFormAction;
  noteAction: OccurrenceFormAction;
  stopTimeTrackingAction: TimeTrackingFormAction;
  resetTimeTrackingAction: TimeTrackingFormAction;
  noteShortcutViews?: Record<string, NoteShortcutView>;
  noteShortcutAction?: NoteShortcutAction;
  reminderRuntime?: "web" | "desktop";
  /** Ticket 330: Complete from Hevy on a linked Mac; the web uses its own route by default. */
  sourceLinkCoordinator?: SourceLinkCoordinator | null;
  /** A tip's link: open this Behavior's Details and Settings and focus the named field. */
  editTarget?: BehaviorEditTarget | null;
  /** Behaviors of Opportunity: show the opportunity choices in each edit form. */
  allowOpportunity?: boolean;
  /**
   * Sub-behaviors (depth 1). Saves sibling order. FormData: parent_behavior_id and one
   * sub_behavior_id per live sub-behavior, in the new order. Without it there is no reorder.
   */
  reorderAction?: BehaviorFormAction;
  /**
   * Creates a sub-behavior under a saved parent from the parent's settings (the Behavior
   * form fields plus parent_behavior_id). Without it there is no inline add.
   */
  createAction?: BehaviorFormAction;
  /** Shows the parent field in edit forms and the sub-behavior manager. Available on web and Mac. */
  subBehaviorsEnabled?: boolean;
  /**
   * Ticket 358 (D33): each Behavior's alongside setting and guess, by Behavior id. The
   * hosted web app passes it only while `CADENCE_ALONGSIDE` is on. With it, edit forms
   * show the alongside field and, while Details and Settings is open, the Where
   * suggestion line moves below Where in the form. Without it nothing changes.
   */
  alongsideViews?: Readonly<Record<string, AlongsideFormView>> | null;
  /**
   * Ticket 369 (D35): every Period, newest first, listed below the analytics with its
   * editor. FormData for the three actions is documented on `PeriodActions`. Without
   * `periodActions`, or with no Period, the section is hidden.
   */
  periods?: readonly PeriodView[];
  periodLabelSuggestions?: readonly string[];
  /** Lines that repeat across Period notes, offered in the Period note field. */
  periodNoteShortcuts?: readonly NoteShortcut[];
  periodActions?: PeriodActions;
}>;

/** The first control of each field a tip's link can open. */
const EDIT_FIELD_SELECTOR: Readonly<Record<BehaviorEditField, string>> = {
  time: '[name="routine_slot_id"], [name*="_exact_time_"], [name*="_range_start_"], [name*="_range_preset_"]',
  length: '[name="default_duration_minutes"]',
  where: '[name="where_kind"]',
  description: '[name="description"]',
  // Ticket 385: "Can be done alongside other things"; absent while CADENCE_ALONGSIDE is off.
  alongside: '[name="alongside"]',
};

/** Ticket 358: a Behavior the alongside read did not return (just created) starts unanswered. */
const UNANSWERED_ALONGSIDE: AlongsideFormView = Object.freeze({ answer: "unanswered", guess: null });

const EMPTY_ACTION_STATE: BehaviorActionState = {
  status: "idle",
  message: "",
};

type BehaviorActionAnnouncement = Pick<
  BehaviorActionState,
  "status" | "message"
>;

type BehaviorLifecycleActionState = BehaviorActionState & {
  behaviorId: string | null;
  intent: BehaviorLifecycleIntent | null;
  archiveNoteId: string | null;
};

type BehaviorLifecycleFormAction = (formData: FormData) => void;
type BehaviorLifecycleIntent = "archive" | "restore" | "edit_archive_note";

const EMPTY_LIFECYCLE_ACTION_STATE: BehaviorLifecycleActionState = {
  ...EMPTY_ACTION_STATE,
  behaviorId: null,
  intent: null,
  archiveNoteId: null,
};

const OVERALL_CELL_CLASSES: Record<AnalyticsOverallDayState, string> = {
  completed: "border-line text-primary-foreground",
  partial: "border-line text-foreground",
  not_completed: "border-line bg-accent text-primary-foreground",
  unresolved: "border-line bg-surface text-muted-readable",
  empty: "border-line bg-background text-muted-readable",
};

const BEHAVIOR_CELL_CLASSES: Record<AnalyticsBehaviorDayState, string> = {
  full: "border-line bg-primary text-primary-foreground",
  partial: "border-line bg-surface text-foreground",
  not_completed: "border-line bg-accent text-primary-foreground",
  unresolved: "border-line bg-surface text-muted-readable",
  empty: "border-line bg-background text-muted-readable",
};

export function BehaviorList({
  activeBehaviors,
  archivedBehaviors,
  categories,
  analytics,
  updateAction,
  archiveAction,
  restoreAction,
  archiveNoteAction,
  runAction,
  statusAction,
  noteAction,
  stopTimeTrackingAction,
  resetTimeTrackingAction,
  noteShortcutViews = {},
  noteShortcutAction,
  reminderRuntime = "web",
  sourceLinkCoordinator,
  editTarget = null,
  allowOpportunity = true,
  reorderAction,
  createAction,
  subBehaviorsEnabled = true,
  alongsideViews = null,
  periods,
  periodLabelSuggestions,
  periodNoteShortcuts,
  periodActions,
}: BehaviorListProps) {
  const linkCoordinator = sourceLinkCoordinator !== undefined ? sourceLinkCoordinator
    : reminderRuntime === "desktop" ? null : webSourceLinkCoordinator;
  const [updateAnnouncement, setUpdateAnnouncement] = useState<BehaviorActionAnnouncement | null>(null);
  const announcedUpdateAction = useCallback<BehaviorFormAction>(async (previous, form) => {
    const result = await updateAction(previous, form);
    setUpdateAnnouncement(result);
    return result;
  }, [updateAction]);
  // A run action can move the row between groups, so its outcome shows at the top.
  const [runOutcome, setRunOutcome] = useState<string | null>(null);
  const announcedRunAction = useCallback<BehaviorFormAction>(async (previous, form) => {
    const result = await runAction!(previous, form);
    setRunOutcome(result.status === "success" ? result.message : null);
    return result;
  }, [runAction]);
  const listRunAction = runAction ? announcedRunAction : undefined;
  const [scheduleEdit, setScheduleEdit] = useState<BehaviorEditTarget | null>(null);
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [sort, setSort] = useState<BehaviorSort>("time");
  const removedCategory = categoryFilter !== "all" && categoryFilter !== "none" &&
    !categories.some((category) => category.id === categoryFilter);
  const effectiveCategory = removedCategory ? "all" : categoryFilter;
  const [filterNotice, setFilterNotice] = useState("");
  if (removedCategory) {
    setCategoryFilter("all");
    setFilterNotice("The selected category was removed. Showing all categories.");
  }
  const [createdBehaviorRows, setCreatedBehaviorRows] = useState<BehaviorView[]>(
    [],
  );
  const lifecycleAction = useCallback(
    (
      previousState: BehaviorLifecycleActionState,
      formData: FormData,
    ) => {
      const intent = readBehaviorLifecycleIntent(formData);

      if (!intent) {
        return invalidBehaviorLifecycleActionState(formData);
      }

      return runBehaviorLifecycleAction(
        intent === "archive"
          ? archiveAction
          : intent === "restore"
            ? restoreAction
            : archiveNoteAction,
        intent,
        previousState,
        formData,
      );
    },
    [archiveAction, archiveNoteAction, restoreAction],
  );
  const [lifecycleState, lifecycleFormAction] = useActionState(
    lifecycleAction,
    EMPTY_LIFECYCLE_ACTION_STATE,
  );
  const actionAnnouncement = isBehaviorActionAnnouncement(lifecycleState)
    ? lifecycleState
    : null;
  const pendingCreatedBehaviorRows = reconcileCreatedBehaviorViews(
    createdBehaviorRows,
    activeBehaviors,
    archivedBehaviors,
  );
  const activeBehaviorRows = pendingCreatedBehaviorRows.reduce(
    (current, behavior) => upsertBehaviorView(current, behavior),
    activeBehaviors,
  );
  // Sub-behaviors sit under their parent, so only top-level rows enter the lists.
  const activeGroups = groupSubBehaviors(activeBehaviorRows);
  const archivedGroups = groupSubBehaviors(archivedBehaviors);
  const [orderOverride, setOrderOverride] = useState<{ parentId: string; basis: string; ids: string[] } | null>(null);
  const subBehaviorsOf = (parentId: string, groups: Map<string, BehaviorView[]>): BehaviorView[] => {
    const children = groups.get(parentId) ?? [];
    if (orderOverride?.parentId !== parentId || orderOverride.basis !== children.map((child) => child.id).join()) return children;
    const byId = new Map(children.map((child) => [child.id, child]));
    return orderOverride.ids.flatMap((id) => byId.get(id) ?? []);
  };
  const isNested = (behavior: BehaviorView, groups: Map<string, BehaviorView[]>) =>
    Boolean(behavior.parentBehaviorId && groups.get(behavior.parentBehaviorId)?.some((child) => child.id === behavior.id));
  const topLevelActive = activeBehaviorRows.filter((behavior) => !isNested(behavior, activeGroups));
  const topLevelArchived = archivedBehaviors.filter((behavior) => !isNested(behavior, archivedGroups));
  // Ended and paused Behaviors are still active; they get their own Not running group.
  // Running Behaviors with no fixed schedule get the Opportunity group. An opportunity
  // Behavior is never part of a routine, so every one of them is top-level.
  const runningRows = topLevelActive.filter((behavior) => !isNotRunning(behavior) && !isUnscheduledOpportunity(behavior));
  const opportunityRows = topLevelActive.filter((behavior) => !isNotRunning(behavior) && isUnscheduledOpportunity(behavior));
  const notRunningRows = topLevelActive.filter(isNotRunning);
  const activeList = withSubBehaviorMatches(projectBehaviorList(runningRows, categories, effectiveCategory, sort), activeGroups, effectiveCategory);
  const opportunityList = projectBehaviorList(opportunityRows, categories, effectiveCategory, sort);
  const notRunningList = withSubBehaviorMatches(projectBehaviorList(notRunningRows, categories, effectiveCategory, sort), activeGroups, effectiveCategory);
  const archivedList = withSubBehaviorMatches(projectBehaviorList(topLevelArchived, categories, effectiveCategory, sort), archivedGroups, effectiveCategory);
  const behaviorAnalyticsById = new Map(
    analytics.behaviorSummaries.map((summary) => [summary.behaviorId, summary]),
  );
  const parentSummaryById = new Map(
    (analytics.parentSummaries ?? []).map((summary) => [summary.parentBehaviorId, summary]),
  );
  const allBehaviorRows = [...activeBehaviorRows, ...archivedBehaviors];

  const subBehaviorActionsFor = (parent: BehaviorView, children: readonly BehaviorView[]): SubBehaviorManageActions => ({
    onReorder: reorderAction ? async (orderedIds) => {
      const form = new FormData();
      form.set("parent_behavior_id", parent.id);
      for (const id of orderedIds) form.append("sub_behavior_id", id);
      const basis = children.map((child) => child.id).join();
      setOrderOverride({ parentId: parent.id, basis, ids: orderedIds });
      const result = await reorderAction(EMPTY_ACTION_STATE, form);
      if (result.status === "error") setOrderOverride(null);
      return result;
    } : undefined,
    onDetach: (child) => updateAction(EMPTY_ACTION_STATE, behaviorViewFormData(child, { parentBehaviorId: null })),
    onAttach: async (behaviorId, inherit, slotIds) => {
      const behavior = allBehaviorRows.find((row) => row.id === behaviorId);
      if (!behavior) return { status: "error", message: "Reload this page and try again." };
      return updateAction(EMPTY_ACTION_STATE, behaviorViewFormData(behavior, { parentBehaviorId: parent.id, inheritParentSchedule: inherit, slotIds }));
    },
    onCreate: createAction && parent.routineSchedule?.kind !== "parent" ? async (title) => {
      const result = await createAction(EMPTY_ACTION_STATE, newSubBehaviorFormData(parent, title));
      const created = result.behavior;
      if (result.status === "success" && created) setCreatedBehaviorRows((current) => upsertBehaviorView(current, created));
      return result;
    } : undefined,
  });

  const savedPlaces = useMemo(
    () => collectSavedBehaviorPlaces([...activeBehaviors, ...archivedBehaviors]),
    [activeBehaviors, archivedBehaviors],
  );
  const renderRecord = (behavior: BehaviorView, options: { archived?: boolean; nested?: boolean }) => {
    const groups = options.archived ? archivedGroups : activeGroups;
    const children = options.nested ? [] : subBehaviorsOf(behavior.id, groups);
    const choices = subBehaviorsEnabled && !options.archived ? parentChoices(behavior.id, allBehaviorRows) : null;
    const parentSummary = children.length > 0 ? parentSummaryById.get(behavior.id) ?? null : null;
    const inheritsParent = Boolean(behavior.parentBehaviorId && behavior.inheritParentSchedule);
    return (
      <BehaviorRecord
        behavior={behavior}
        nested={options.nested}
        reminderRuntime={reminderRuntime}
        categories={categories}
        analytics={options.archived ? undefined : analytics}
        behaviorAnalytics={options.archived ? undefined : behaviorAnalyticsById.get(behavior.id) ?? null}
        parentSummary={parentSummary}
        childrenOfParent={children}
        onEditSchedule={options.archived ? undefined : (child) => setScheduleEdit({ behaviorId: child.id, field: "time" })}
        createChildAction={subBehaviorsEnabled && !options.archived && behavior.routineSchedule?.kind === "parent" ? createAction : undefined}
        updateAction={announcedUpdateAction}
        lifecycleFormAction={lifecycleFormAction}
        lifecycleResult={lifecycleState}
        runAction={options.archived || inheritsParent ? undefined : listRunAction}
        statusAction={options.archived ? undefined : statusAction}
        noteAction={options.archived ? undefined : noteAction}
        stopTimeTrackingAction={options.archived ? undefined : stopTimeTrackingAction}
        resetTimeTrackingAction={options.archived ? undefined : resetTimeTrackingAction}
        noteShortcutView={noteShortcutViews[behavior.id]}
        noteShortcutAction={noteShortcutAction}
        sourceLinkCoordinator={linkCoordinator}
        allowOpportunity={allowOpportunity}
        editRequest={!options.archived && scheduleEdit?.behaviorId === behavior.id ? scheduleEdit
          : !options.archived && editTarget?.behaviorId === behavior.id ? editTarget : null}
        parentOptions={choices?.options}
        parentLocked={choices?.locked}
        savedPlaces={savedPlaces}
        alongside={alongsideViews ? alongsideViews[behavior.id] ?? UNANSWERED_ALONGSIDE : undefined}
        subBehaviorManager={subBehaviorsEnabled && !options.archived && !behavior.parentBehaviorId && !behavior.isOpportunity ? (
          <SubBehaviorManager
            parent={behavior}
            subBehaviors={children}
            candidates={attachCandidates(behavior.id, allBehaviorRows)}
            actions={subBehaviorActionsFor(behavior, children)}
          />
        ) : null}
        subBehaviors={children.length > 0 ? (
          <SubBehaviorRows parentTitle={behavior.title} count={children.length}>
            {children.map((child) => (
              <div key={child.id}>{renderRecord(child, { ...options, nested: true })}</div>
            ))}
          </SubBehaviorRows>
        ) : null}
      />
    );
  };

  useEffect(() => {
    function handleBehaviorCreated(event: Event) {
      if (!isBehaviorCreatedEvent(event)) {
        return;
      }

      setCreatedBehaviorRows((current) =>
        upsertBehaviorView(current, event.detail.behavior),
      );
    }

    window.addEventListener(BEHAVIOR_CREATED_EVENT, handleBehaviorCreated);

    return () => {
      window.removeEventListener(BEHAVIOR_CREATED_EVENT, handleBehaviorCreated);
    };
  }, []);

  return (
    <div className="grid gap-4">
      {actionAnnouncement?.message ? (
        <BehaviorActionResultAnnouncement result={actionAnnouncement} />
      ) : null}

      {updateAnnouncement?.message ? <BehaviorActionResultAnnouncement result={updateAnnouncement} /> : null}
      {runOutcome ? <p role="status" className="text-sm italic">{runOutcome}</p> : null}
      <OverallAdherence analytics={analytics} />
      <div className="flex flex-wrap items-end gap-4">
        <label className="grid min-w-0 max-w-full gap-2 text-sm">
          Category
          <select className="min-h-11 min-w-0 max-w-full border border-line bg-background px-3" value={effectiveCategory}
            onChange={(event) => { setCategoryFilter(event.target.value); setFilterNotice(""); }}>
            <option value="all">All categories</option>
            <option value="none">No category</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.name}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 max-w-full gap-2 text-sm">
          Sort
          <select className="min-h-11 min-w-0 max-w-full border border-line bg-background px-3" value={sort}
            onChange={(event) => setSort(event.target.value as BehaviorSort)}>
            <option value="time">Scheduled time</option>
            <option value="name">Name A–Z</option>
            <option value="category">Category</option>
          </select>
        </label>
        <button type="button" className="product-action product-action-secondary min-h-11 text-sm"
          onClick={() => { setCategoryFilter("all"); setSort("time"); setFilterNotice(""); }}>Clear filters</button>
      </div>
      <p role="status" className="text-sm text-muted-readable">
        {filterNotice} {activeList.visibleIds.size} of {runningRows.length} active behaviors;
        {opportunityRows.length ? ` ${opportunityList.visibleIds.size} of ${opportunityRows.length} opportunity;` : ""}
        {notRunningRows.length ? ` ${notRunningList.visibleIds.size} of ${notRunningRows.length} not running;` : ""}
        {" "}{archivedList.visibleIds.size} of {archivedBehaviors.length} archived behaviors.
        {effectiveCategory !== "all" ? " Overall adherence and category counts include all categories." : ""}
      </p>


      <section className="grid gap-4" aria-labelledby="active-behaviors-title">
        <div className="border-b border-line pb-3">
          <h2 id="active-behaviors-title" className="text-xl leading-tight">
            Active behaviors
          </h2>
        </div>

        {runningRows.length === 0 ? (
          <p className="border-t border-line pt-4 text-base leading-7 text-muted-readable">
            {opportunityRows.length ? "No scheduled behaviors." : "No active behaviors."}
          </p>
        ) : (
          <div className="divide-y divide-line">
            {activeList.visibleIds.size === 0 ? <p className="py-4 text-sm text-muted-readable">No matching behaviors.</p> : null}
            {activeList.rows.map((behavior) => (
              <div key={behavior.id} hidden={!activeList.visibleIds.has(behavior.id)}>
                {renderRecord(behavior, {})}
              </div>
            ))}
          </div>
        )}
      </section>

      {opportunityRows.length > 0 ? (
        <section className="grid gap-4 border-t border-line pt-4" aria-labelledby="opportunity-behaviors-title">
          <details open>
            <summary id="opportunity-behaviors-title"
              className="product-disclosure-trigger flex min-h-11 items-center py-3 text-xl leading-tight text-foreground">
              <span aria-hidden="true" className="product-disclosure-indicator" />
              <span className="product-disclosure-trigger-label">
                Opportunity ({opportunityList.visibleIds.size === opportunityRows.length ? opportunityRows.length : `${opportunityList.visibleIds.size} of ${opportunityRows.length}`})
              </span>
            </summary>
            <div className="mt-4 divide-y divide-line border-t border-line">
              {opportunityList.visibleIds.size === 0 ? <p className="py-4 text-sm text-muted-readable">No matching behaviors.</p> : null}
              {opportunityList.rows.map((behavior) => (
                <div key={behavior.id} hidden={!opportunityList.visibleIds.has(behavior.id)}>
                  {renderRecord(behavior, {})}
                </div>
              ))}
            </div>
          </details>
        </section>
      ) : null}

      {notRunningRows.length > 0 ? (
        <section className="grid gap-4 border-t border-line pt-4" aria-labelledby="not-running-behaviors-title">
          <details open>
            <summary id="not-running-behaviors-title"
              className="product-disclosure-trigger flex min-h-11 items-center py-3 text-xl leading-tight text-foreground">
              <span aria-hidden="true" className="product-disclosure-indicator" />
              <span className="product-disclosure-trigger-label">
                Not running ({notRunningList.visibleIds.size === notRunningRows.length ? notRunningRows.length : `${notRunningList.visibleIds.size} of ${notRunningRows.length}`})
              </span>
            </summary>
            <div className="mt-4 divide-y divide-line border-t border-line">
              {notRunningList.visibleIds.size === 0 ? <p className="py-4 text-sm text-muted-readable">No matching behaviors.</p> : null}
              {notRunningList.rows.map((behavior) => (
                <div key={behavior.id} hidden={!notRunningList.visibleIds.has(behavior.id)}>
                  {renderRecord(behavior, {})}
                </div>
              ))}
            </div>
          </details>
        </section>
      ) : null}

      <CategoryCounts analytics={analytics} />

      <PeriodList periods={periods} today={analytics.rangeEndLocalDate}
        labelSuggestions={periodLabelSuggestions} noteShortcuts={periodNoteShortcuts} actions={periodActions} />

      <ArchivedBehaviorDisclosure
        archivedBehaviors={archivedList.rows}
        visibleIds={archivedList.visibleIds}
        renderRecord={(behavior) => renderRecord(behavior, { archived: true })}
      />
    </div>
  );
}

export function BehaviorActionResultAnnouncement({
  result,
}: Readonly<{
  result: BehaviorActionAnnouncement;
}>) {
  return (
    <p
      role={result.status === "error" ? "alert" : "status"}
      aria-live={result.status === "error" ? "assertive" : "polite"}
      aria-atomic="true"
      className="sr-only"
    >
      {result.message}
    </p>
  );
}

function OverallAdherence({
  analytics,
}: Readonly<{
  analytics: AnalyticsView;
}>) {
  return (
    <section className="grid gap-4" aria-labelledby="overall-adherence-title">
      <div className="grid gap-5 md:grid-cols-[minmax(18rem,1fr)_minmax(16rem,28rem)] md:items-start">
        <div className="grid max-w-sm gap-4">
          <div className="grid gap-1">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2
                id="overall-adherence-title"
                className="shrink-0 whitespace-nowrap text-2xl leading-tight"
              >
                Overall adherence:
              </h2>
              <p className="shrink-0 text-2xl leading-tight tabular-nums">
                {analytics.summary.percentLabel}
              </p>
            </div>
            <p className="text-sm text-muted-readable">
              Range:{" "}
              {formatLocalDateRange(
                analytics.rangeStartLocalDate,
                analytics.rangeEndLocalDate,
              )}
            </p>
          </div>

          <StatusCountGrid counts={analytics.summary} />
          {analytics.summary.opportunityCompletedCount ? (
            <p className="-mt-3 text-sm text-muted-readable" data-testid="opportunity-completed-count">
              +{analytics.summary.opportunityCompletedCount} opportunity Completed
            </p>
          ) : null}
          {analytics.periodAdherence ? (
            <p className="-mt-3 text-sm text-muted-readable tabular-nums" data-testid="period-adherence-line">
              {analytics.periodAdherence.line}
            </p>
          ) : null}
        </div>

        <div className="grid w-full gap-3 md:w-fit md:justify-self-end">
          <RangeSelector analytics={analytics} />
          <div className="grid gap-3 sm:grid-cols-[16rem_max-content] sm:items-start">
            <OverallHeatmap analytics={analytics} />
            <HeatmapLegend />
          </div>
        </div>
      </div>
    </section>
  );
}

function RangeSelector({
  analytics,
}: Readonly<{
  analytics: AnalyticsView;
}>) {
  return (
    <nav
      aria-label="Adherence date range"
      className="flex min-h-11 w-full max-w-[16rem] flex-wrap gap-x-5 gap-y-2"
    >
      {analytics.rangeOptions.map((rangeDays) => {
        const isActive = analytics.rangeDays === rangeDays;

        return (
          <Link
            key={rangeDays}
            href={behaviorReviewHref({
              rangeDays,
              behaviorId: analytics.selectedBehaviorDay?.behaviorId,
              day: analytics.selectedBehaviorDay?.localDate,
            })}
            aria-current={isActive ? "page" : undefined}
            className={[
              "product-action min-h-11 py-2 text-sm",
              isActive ? "product-action-primary" : "product-action-secondary",
            ].join(" ")}
          >
            {rangeDays} days
          </Link>
        );
      })}
    </nav>
  );
}

function OverallHeatmap({
  analytics,
}: Readonly<{
  analytics: AnalyticsView;
}>) {
  return (
    <div className="grid w-full max-w-[16rem] grid-cols-7 gap-1">
      {analytics.overallHeatmap.map((cell) => (
        <span
          key={cell.key}
          aria-label={cell.ariaLabel}
          title={cell.ariaLabel}
          data-completion-rate={cell.completionRate ?? undefined}
          data-hover-label={cell.shortLabel}
          style={overallCellStyle(cell)}
          className={[
            "analytics-heatmap-cell relative aspect-square min-h-8 border",
            OVERALL_CELL_CLASSES[cell.state],
          ].join(" ")}
        >
          <span className="sr-only">{cell.shortLabel}</span>
        </span>
      ))}
    </div>
  );
}

function BehaviorRecord({
  behavior,
  categories,
  analytics,
  behaviorAnalytics,
  updateAction,
  lifecycleFormAction,
  lifecycleResult,
  runAction,
  statusAction,
  noteAction,
  stopTimeTrackingAction,
  resetTimeTrackingAction,
  reminderRuntime,
  noteShortcutView,
  noteShortcutAction,
  sourceLinkCoordinator = null,
  editRequest = null,
  allowOpportunity = true,
  nested = false,
  parentSummary = null,
  childrenOfParent = [],
  onEditSchedule,
  createChildAction,
  parentOptions,
  parentLocked = false,
  subBehaviorManager = null,
  subBehaviors = null,
  savedPlaces = [],
  alongside,
}: Readonly<{
  behavior: BehaviorView;
  /** Drawn inside its parent's Sub-behaviors list. */
  nested?: boolean;
  /** Rolled-up adherence of a parent with sub-behaviors. */
  parentSummary?: AnalyticsParentSummary | null;
  childrenOfParent?: readonly BehaviorView[];
  onEditSchedule?: (child: BehaviorView) => void;
  createChildAction?: BehaviorFormAction;
  parentOptions?: readonly ParentOption[];
  parentLocked?: boolean;
  subBehaviorManager?: ReactNode;
  subBehaviors?: ReactNode;
  categories: CategoryOption[];
  analytics?: AnalyticsView;
  behaviorAnalytics?: AnalyticsBehaviorSummary | null;
  updateAction: BehaviorFormAction;
  lifecycleFormAction: BehaviorLifecycleFormAction;
  lifecycleResult: BehaviorLifecycleActionState;
  runAction?: BehaviorFormAction;
  statusAction?: OccurrenceFormAction;
  noteAction?: OccurrenceFormAction;
  stopTimeTrackingAction?: TimeTrackingFormAction;
  resetTimeTrackingAction?: TimeTrackingFormAction;
  reminderRuntime?: "web" | "desktop";
  noteShortcutView?: NoteShortcutView;
  noteShortcutAction?: NoteShortcutAction;
  sourceLinkCoordinator?: SourceLinkCoordinator | null;
  editRequest?: BehaviorEditTarget | null;
  allowOpportunity?: boolean;
  savedPlaces?: readonly string[];
  /** Ticket 358: present only while `CADENCE_ALONGSIDE` is on. */
  alongside?: AlongsideFormView;
}>) {
  const [addingChild, setAddingChild] = useState(false);
  const finishAdding = useCallback(() => setAddingChild(false), []);
  const [hasOpenedEdit, setHasOpenedEdit] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  // A reviewed suggestion fills only the form for the revision it was made for; any
  // save refreshes the Behavior and drops the draft, even if the form remounts first.
  const [reviewedWhere, setReviewedWhere] = useState<{ draft: WhereDraft; revision: string } | null>(null);
  const whereDraft = reviewedWhere?.revision === behavior.updatedAt ? reviewedWhere.draft : null;
  const settingsRef = useRef<HTMLDetailsElement>(null);
  // A tip's link opens Details and Settings once per request, then focuses its field after the form renders.
  const handledEdit = useRef<BehaviorEditTarget | null>(null);
  useEffect(() => {
    if (!editRequest || handledEdit.current === editRequest) return;
    handledEdit.current = editRequest;
    const details = settingsRef.current;
    if (!details) return;
    details.closest<HTMLDetailsElement>("[data-sub-behavior-rows]")?.setAttribute("open", "");
    details.open = true;
    const field = editRequest.field ? details.querySelector<HTMLElement>(EDIT_FIELD_SELECTOR[editRequest.field]) : null;
    (field ?? details).scrollIntoView?.({ block: "center" });
    field?.focus({ preventScroll: true });
  }, [editRequest]);
  const reviewWhere = useCallback((draft: WhereDraft) => {
    // A suggestion only fills the form; the Behavior changes when the user saves.
    setReviewedWhere({ draft, revision: behavior.updatedAt });
    setHasOpenedEdit(true);
    if (settingsRef.current) settingsRef.current.open = true;
  }, [behavior.updatedAt]);
  // Ticket 358: with the alongside flag on, the one Where suggestion line sits below Where
  // in the form while Details and Settings is open, and on the record otherwise.
  const assistInForm = Boolean(alongside) && isSettingsOpen;
  const placeAssist = (
    <BehaviorPlaceAssist behaviorId={behavior.id} whereKind={behavior.whereKind ?? null}
      placeText={behavior.whereKind === "place" ? behavior.locationText ?? null : null} onReview={reviewWhere} />
  );
  const todayLocalDate = localDateIn(behavior.timezone);
  const notRunning = behavior.active ? notRunningLabel(behavior, todayLocalDate) : null;
  const upcoming = upcomingRunNote(behavior, todayLocalDate);
  const selectedBehaviorDay =
    analytics?.selectedBehaviorDay?.behaviorId === behavior.id
      ? analytics.selectedBehaviorDay
      : null;

  return (
    <article className="bg-background" data-behavior-id={behavior.id} data-sub-behavior={nested ? "true" : undefined}>
      <div className="grid gap-6 pb-0 pt-4 md:grid-cols-[minmax(0,1fr)_minmax(16rem,19rem)] md:items-start">
        <div className="grid min-w-0 gap-5">
          <div className="flex flex-wrap items-center gap-2">
            {nested
              ? <h4 className="break-words text-lg leading-tight">{behavior.title}</h4>
              : <h3 className="break-words text-xl leading-tight">{behavior.title}</h3>}
            {!behavior.active ? (
              <span className="border border-line bg-surface px-2 py-1 text-xs">
                Archived
              </span>
            ) : null}
            {behavior.isOpportunity && (behavior.schedules?.length ?? 0) > 0 ? (
              <span className="text-xs text-muted-readable">Opportunity</span>
            ) : null}
          </div>

          {nested && <p className="-mt-3 text-sm text-muted-readable">{effectiveScheduleLabel(behavior)}</p>}
          {behavior.routineSchedule?.kind === "parent" && (
            <div className="-mt-2 grid gap-2 text-sm">
              <p>{behavior.routineSchedule.times.length ? "Shared parent times" : "Scheduled by sub-behaviors"}</p>
              {behavior.routineSchedule.times.length > 0 && (
                <p className="text-muted-readable">{parentOption(behavior).sharedTimes?.map((time) => `${time.name} · ${time.label}`).join(" / ")}</p>
              )}
              {childrenOfParent.length ? (
                <ul className="divide-y divide-line">
                  {childrenOfParent.map((child) => (
                    <li key={child.id} className="grid min-w-0 gap-x-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto]">
                      <span className="break-words">{child.title}</span>
                      <span className="text-muted-readable">{effectiveScheduleLabel(child)}</span>
                      {onEditSchedule && <button type="button" className="product-action product-action-secondary justify-self-start"
                        onClick={() => onEditSchedule(child)} aria-label={`Edit schedule for ${child.title}`}>Edit</button>}
                    </li>
                  ))}
                </ul>
              ) : <p className="text-muted-readable">No sub-behaviors. Add one to put this routine on the Timeline.</p>}
              {createChildAction && <button type="button" className="product-action product-action-primary justify-self-start"
                onClick={() => setAddingChild(!addingChild)} aria-expanded={addingChild}>{addingChild ? "Close new sub-behavior" : "Add sub-behavior"}</button>}
            </div>
          )}
          {upcoming ? <p className="-mt-3 text-xs text-muted-readable">{upcoming}</p> : null}
          {notRunning ? (
            <div className="-mt-3 grid gap-1">
            <p className="text-sm italic">{notRunning}</p>
            {runAction ? (
            <BehaviorRunControls behavior={behavior} runAction={runAction} extra={
              <BehaviorStateForm
                behaviorId={behavior.id}
                expectedUpdatedAt={behavior.updatedAt}
                intent="archive"
                action={lifecycleFormAction}
                result={lifecycleResult}
                buttonLabel="Archive"
                pendingLabel="Archiving..."
                variant="danger"
              />
            } />
            ) : null}
            </div>
          ) : null}

          {behavior.active ? (
            parentSummary
              ? <ParentOutcomeStats summary={parentSummary} />
              : <BehaviorOutcomeStats behaviorAnalytics={behaviorAnalytics ?? null}
                unscheduled={isUnscheduledOpportunity(behavior)} />
          ) : null}

          {behavior.active && !assistInForm ? placeAssist : null}

          {!behavior.active ? (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <BehaviorStateForm
                behaviorId={behavior.id}
                expectedUpdatedAt={behavior.updatedAt}
                intent="restore"
                action={lifecycleFormAction}
                result={lifecycleResult}
                buttonLabel="Restore"
                pendingLabel="Restoring..."
                variant="primary"
              />
            </div>
          ) : null}
        </div>

        {behavior.active ? (
          <BehaviorCalendarPanel
            behavior={behavior}
            dailyCells={parentSummary?.dailyCells ?? behaviorAnalytics?.dailyCells ?? null}
            rangeDays={analytics?.rangeDays ?? 30}
          />
        ) : null}
      </div>

      {addingChild && createChildAction && (
        <section className="grid gap-3 border-l border-line pl-3" aria-label="New sub-behavior">
          <h4>New sub-behavior</h4>
          <BehaviorForm mode="create" action={createChildAction} categories={categories}
            parentOptions={[parentOption(behavior)]} initialParentId={behavior.id} reminderRuntime={reminderRuntime}
            onSuccess={finishAdding} savedPlaces={savedPlaces} />
        </section>
      )}
      <details
        ref={settingsRef}
        className="group"
        onToggle={(event) => {
          setIsSettingsOpen(event.currentTarget.open);

          if (event.currentTarget.open) {
            setHasOpenedEdit(true);
          }
        }}
      >
        <summary className="product-disclosure-trigger flex min-h-10 items-center pb-4 pt-2 text-sm text-foreground">
          <span
            aria-hidden="true"
            className="product-disclosure-indicator"
          />
          <span
            className="product-disclosure-trigger-label"
            style={{
              flex: isSettingsOpen ? "1 1 auto" : "0 1 auto",
            }}
          >
            Details and Settings
          </span>
        </summary>
        <div className="grid gap-5 pb-5 pl-3 pt-0">
          <BehaviorMetadata behavior={behavior} />

          {hasOpenedEdit || editRequest ? (
            <>
              {behavior.active ? (
                <div className="relative grid gap-4">
                  <BehaviorForm
                    reminderRuntime={reminderRuntime}
                    key={`${behavior.id}-${behavior.updatedAt}-${whereDraft ? `${whereDraft.whereKind}:${whereDraft.locationText}` : ""}`}
                    mode="edit"
                    action={updateAction}
                    categories={categories}
                    behavior={behavior}
                    showActiveToggle={false}
                    whereDraft={whereDraft}
                    allowOpportunity={allowOpportunity}
                    parentOptions={parentOptions}
                    parentLocked={parentLocked}
                    childrenOfParent={childrenOfParent}
                    savedPlaces={savedPlaces}
                    alongside={alongside}
                    whereAssist={assistInForm ? placeAssist : null}
                  />
                  {subBehaviorManager}
                  {sourceLinkCoordinator ? <SourceLinkSettings behaviorId={behavior.id} coordinator={sourceLinkCoordinator} /> : null}
                  {runAction && !notRunning ? (
                    <div className="grid gap-1 border-t border-line pt-4">
                      <h4 className="text-sm">When it runs</h4>
                      <BehaviorRunControls behavior={behavior} runAction={runAction} />
                    </div>
                  ) : null}
                  <div className="grid justify-items-end">
                    <BehaviorStateForm
                      behaviorId={behavior.id}
                      expectedUpdatedAt={behavior.updatedAt}
                      intent="archive"
                      action={lifecycleFormAction}
                      result={lifecycleResult}
                      buttonLabel="Archive behavior"
                      pendingLabel="Archiving..."
                      variant="danger"
                      allowArchiveNote
                    />
                  </div>
                </div>
              ) : (
                <div className="grid gap-5">
                  <BehaviorForm
                    reminderRuntime={reminderRuntime}
                    key={`${behavior.id}-${behavior.updatedAt}`}
                    mode="edit"
                    action={updateAction}
                    categories={categories}
                    behavior={behavior}
                    showActiveToggle={false}
                    allowOpportunity={allowOpportunity}
                    savedPlaces={savedPlaces}
                  />
                  <ArchiveNoteHistory
                    behavior={behavior}
                    action={lifecycleFormAction}
                    result={lifecycleResult}
                  />
                </div>
              )}
            </>
          ) : null}
        </div>
      </details>

      {selectedBehaviorDay && statusAction && noteAction && stopTimeTrackingAction && resetTimeTrackingAction ? (
        <BehaviorDateReview
          selectedBehaviorDay={selectedBehaviorDay}
          statusAction={statusAction}
          noteAction={noteAction}
          stopTimeTrackingAction={stopTimeTrackingAction}
          resetTimeTrackingAction={resetTimeTrackingAction}
          shortcuts={noteShortcutView?.globalEnabled && noteShortcutView.available
            ? noteShortcutView.entries.filter((entry) => entry.status === "accepted" || entry.status === "proposed")
            : []}
        />
      ) : null}
      {subBehaviors}
    </article>
  );
}

function BehaviorMetadata({
  behavior,
}: Readonly<{
  behavior: BehaviorView;
}>) {
  return (
    <dl className="grid gap-1 text-sm leading-5 text-muted-readable">
      <SummaryItem label="Category" value={behavior.categoryName} />
      {behavior.routineSchedule?.kind === "parent" && !behavior.routineSchedule.times.length ? (
        <SummaryItem label="Scheduled" value="Set on each sub-behavior" />
      ) : isUnscheduledOpportunity(behavior) ? (
        <div className="grid min-w-0 gap-x-4 gap-y-1 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
          <dt className="text-foreground">Scheduled</dt>
          <dd className="min-w-0"><Notice id="opportunity.no-schedule" as="span" /></dd>
        </div>
      ) : (
        <>
          <SummaryItem label="Scheduled" value={behavior.scheduleSummary} />
          <SummaryItem label="Recurrence" value={behavior.recurrenceSummary} />
        </>
      )}
      <SummaryItem label="Reminders" value={behavior.routineSchedule?.kind === "parent" ? "Set on each sub-behavior" : behavior.reminderSummary} />
      {behavior.description ? (
        <SummaryItem label="Description" value={behavior.description} />
      ) : null}
    </dl>
  );
}

function BehaviorOutcomeStats({
  behaviorAnalytics,
  unscheduled = false,
}: Readonly<{
  behaviorAnalytics: AnalyticsBehaviorSummary | null;
  unscheduled?: boolean;
}>) {
  // With no fixed schedule there is no adherence; the record is how often it was done.
  if (unscheduled) {
    return (
      <dl className="grid max-w-sm gap-1 text-sm leading-5 text-muted-readable">
        <SummaryItem label="Added" value={behaviorAnalytics?.opportunityDoneLabel ?? "Done 0 times"} />
        {behaviorAnalytics?.averageTrackedTime ? (
          <SummaryItem label="Average tracked time" value={behaviorAnalytics.averageTrackedTime.durationLabel} />
        ) : null}
        {behaviorAnalytics ? (
          <SummaryItem label="Tracking since" value={formatCompactLocalDate(behaviorAnalytics.trackingStartLocalDate)} />
        ) : null}
      </dl>
    );
  }

  if (!behaviorAnalytics) {
    return (
      <p className="text-sm leading-6 text-muted-readable">
        No occurrences in this range.
      </p>
    );
  }

  return (
    <dl className="grid max-w-sm gap-1 text-sm leading-5 text-muted-readable">
      <SummaryItem label="Adherence" value={behaviorAnalytics.percentLabel} />
      <SummaryItem
        label="Completed"
        value={String(behaviorAnalytics.completedCount)}
      />
      <SummaryItem
        label="Not Completed"
        value={String(behaviorAnalytics.notCompletedCount)}
      />
      {behaviorAnalytics.opportunityDoneLabel ? (
        <SummaryItem label="Added" value={behaviorAnalytics.opportunityDoneLabel} />
      ) : null}
      {behaviorAnalytics.averageTrackedTime ? (
        <SummaryItem
          label="Average tracked time"
          value={behaviorAnalytics.averageTrackedTime.durationLabel}
        />
      ) : null}
      {behaviorAnalytics.connectorTiming ? (
        <SummaryItem label="Timing" value={behaviorAnalytics.connectorTiming.label} />
      ) : null}
      <SummaryItem
        label="Tracking since"
        value={formatCompactLocalDate(behaviorAnalytics.trackingStartLocalDate)}
      />
    </dl>
  );
}

function ParentOutcomeStats({
  summary,
}: Readonly<{
  summary: AnalyticsParentSummary;
}>) {
  return (
    <dl className="grid max-w-sm gap-1 text-sm leading-5 text-muted-readable" data-parent-summary={summary.parentBehaviorId}>
      <SummaryItem label="Adherence" value={summary.percentLabel} />
      <SummaryItem label="Completed" value={String(summary.completedCount)} />
      <SummaryItem label="Not Completed" value={String(summary.notCompletedCount)} />
      {summary.slotCounts.totalSlots > 0 ? (
        <SummaryItem label="Full routines" value={`${summary.slotCounts.completedSlots} of ${summary.slotCounts.totalSlots}`} />
      ) : null}
    </dl>
  );
}

function SubBehaviorRows({
  parentTitle,
  count,
  children,
}: Readonly<{
  parentTitle: string;
  count: number;
  children: ReactNode;
}>) {
  return (
    <details open className="pb-4 pl-4 sm:pl-6" data-sub-behavior-rows="">
      <summary className="product-disclosure-trigger flex min-h-10 items-center py-2 text-sm text-foreground"
        aria-label={`${parentTitle} sub-behaviors`}>
        <span aria-hidden="true" className="product-disclosure-indicator" />
        <span className="product-disclosure-trigger-label">Sub-behaviors ({count})</span>
      </summary>
      <div className="divide-y divide-line">{children}</div>
    </details>
  );
}

/** A parent stays visible while any of its sub-behaviors matches the category filter. */
function withSubBehaviorMatches(
  list: { rows: BehaviorView[]; visibleIds: Set<string> },
  groups: Map<string, BehaviorView[]>,
  categoryId: string,
): { rows: BehaviorView[]; visibleIds: Set<string> } {
  if (categoryId === "all") return list;
  const visibleIds = new Set(list.visibleIds);
  for (const row of list.rows) {
    const matches = (groups.get(row.id) ?? []).some((child) =>
      categoryId === "none" ? !child.categoryId : child.categoryId === categoryId);
    if (matches) visibleIds.add(row.id);
  }
  return { rows: list.rows, visibleIds };
}

function BehaviorCalendarPanel({
  behavior,
  dailyCells,
  rangeDays,
}: Readonly<{
  behavior: BehaviorView;
  dailyCells: readonly AnalyticsBehaviorDayCell[] | null;
  rangeDays: AnalyticsRangeDays;
}>) {
  if (!dailyCells) {
    return null;
  }

  return (
    <div className="grid w-full max-w-[19rem] gap-3 md:justify-self-end">
      <div
        className="grid w-full grid-cols-7 gap-1"
        aria-label={`${behavior.title} calendar`}
      >
        {dailyCells.map((cell) => (
          <BehaviorHeatmapCell
            key={cell.key}
            cell={cell}
            behaviorId={behavior.id}
            rangeDays={rangeDays}
          />
        ))}
      </div>
    </div>
  );
}

function BehaviorHeatmapCell({
  cell,
  behaviorId,
  rangeDays,
}: Readonly<{
  cell: AnalyticsBehaviorDayCell;
  behaviorId: string;
  rangeDays: AnalyticsRangeDays;
}>) {
  const className = [
    "analytics-heatmap-cell relative aspect-square min-h-8 border",
    BEHAVIOR_CELL_CLASSES[cell.state],
    cell.counts.totalCount > 0
      ? "transition-colors hover:border-foreground focus-visible:z-10"
      : "",
    cell.isTrackingStart ? "border-dotted !border-foreground" : "",
    cell.isSelected ? "outline outline-2 outline-offset-2 outline-foreground" : "",
  ].join(" ");
  const content = (
    <>
      <span className="sr-only">{cell.shortLabel}</span>
      {cell.state === "partial" ? <DiagonalMark compact /> : null}
    </>
  );

  if (cell.counts.totalCount > 0) {
    return (
      <Link
        href={behaviorReviewHref({
          rangeDays,
          behaviorId,
          day: cell.localDate,
        })}
        scroll={false}
        aria-label={`${cell.ariaLabel}; open day review`}
        title={`${cell.ariaLabel}; open day review`}
        data-tracking-start={cell.isTrackingStart ? "true" : undefined}
        data-hover-label={cell.shortLabel}
        className={className}
      >
        {content}
      </Link>
    );
  }

  return (
    <span
      aria-label={cell.ariaLabel}
      title={cell.ariaLabel}
      data-tracking-start={cell.isTrackingStart ? "true" : undefined}
      data-hover-label={cell.shortLabel}
      className={className}
    >
      {content}
    </span>
  );
}

function BehaviorDateReview({
  selectedBehaviorDay,
  statusAction,
  noteAction,
  stopTimeTrackingAction,
  resetTimeTrackingAction,
  shortcuts = [],
}: Readonly<{
  selectedBehaviorDay: NonNullable<AnalyticsView["selectedBehaviorDay"]>;
  statusAction: OccurrenceFormAction;
  noteAction: OccurrenceFormAction;
  stopTimeTrackingAction: TimeTrackingFormAction;
  resetTimeTrackingAction: TimeTrackingFormAction;
  shortcuts?: readonly NoteShortcut[];
}>) {
  return (
    <div
      className="mx-5 mb-5 grid gap-4 bg-surface px-4 py-4 sm:px-5"
      aria-labelledby={`selected-behavior-date-${selectedBehaviorDay.behaviorId}`}
    >
      <h4
        id={`selected-behavior-date-${selectedBehaviorDay.behaviorId}`}
        className="text-lg leading-tight"
      >
        Review selected day
      </h4>

      <div className="grid gap-5">
        {selectedBehaviorDay.occurrences.map((occurrence) => (
          <article
            key={occurrence.id}
            className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start"
          >
            <BehaviorDateOccurrenceSummary
              occurrence={occurrence}
              dateLabel={selectedBehaviorDay.label}
              localDate={selectedBehaviorDay.localDate}
              showTitle={occurrence.behaviorId !== selectedBehaviorDay.behaviorId}
            />

            <details className="min-w-0 [&[open]]:w-full lg:justify-self-end lg:[&[open]]:w-[32rem] lg:[&[open]]:max-w-full">
              <summary className="product-disclosure-trigger timeline-status-action product-action product-action-primary min-h-11 w-fit py-1 text-sm sm:min-h-8">
                Review
              </summary>
              <div className="mt-3 grid gap-4 text-sm leading-6 text-muted-readable">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <h5 className="text-foreground">Change status</h5>
                  <StatusButtons
                    occurrenceId={occurrence.id}
                    currentStatus={occurrence.status}
                    action={statusAction}
                    includeUnresolved={occurrence.status !== "unresolved"}
                    unresolvedLabel="Clear decision"
                    compact
                  />
                </div>

                <OccurrenceNoteForm
                  occurrenceId={occurrence.id}
                  behaviorId={selectedBehaviorDay.behaviorId}
                  note={occurrence.note}
                  action={noteAction}
                  shortcuts={shortcuts}
                />

                {occurrence.trackedTime ? (
                  <BehaviorReviewTimeReset
                    occurrenceId={occurrence.id}
                    isRunning={occurrence.trackedTime.isInProgress}
                    stopAction={stopTimeTrackingAction}
                    resetAction={resetTimeTrackingAction}
                  />
                ) : null}
              </div>
            </details>
          </article>
        ))}
      </div>
    </div>
  );
}

function BehaviorDateOccurrenceSummary({
  occurrence,
  dateLabel,
  localDate,
  showTitle = false,
}: Readonly<{
  showTitle?: boolean;
  occurrence: NonNullable<
    AnalyticsView["selectedBehaviorDay"]
  >["occurrences"][number];
  dateLabel: string;
  localDate: string;
}>) {
  const note = occurrence.note.trim();

  return (
    <dl className="grid min-w-0 gap-1 text-sm leading-6">
      {showTitle ? (
        <BehaviorDateOccurrenceDetail label="Sub-behavior">{occurrence.title}</BehaviorDateOccurrenceDetail>
      ) : null}
      <BehaviorDateOccurrenceDetail label="Date of behavior">
        <time dateTime={localDate}>
          {dateLabel} · {localDate}
        </time>
      </BehaviorDateOccurrenceDetail>
      <BehaviorDateOccurrenceDetail label="Time of behavior">
        <time dateTime={occurrence.scheduledFor}>
          {occurrence.scheduledTimeLabel}
        </time>
      </BehaviorDateOccurrenceDetail>
      {occurrence.trackedTime ? (
        <BehaviorDateOccurrenceDetail label="Tracked time">
          <span className="inline-flex flex-wrap gap-x-2">
            {occurrence.trackedTime.hasRecordedTime ? (
              <span>{occurrence.trackedTime.durationLabel}</span>
            ) : null}
            {occurrence.trackedTime.isInProgress ? <span>In progress</span> : null}
          </span>
        </BehaviorDateOccurrenceDetail>
      ) : null}
      <BehaviorDateOccurrenceDetail label="Status">
        {occurrence.statusLabel}
      </BehaviorDateOccurrenceDetail>
      <BehaviorDateOccurrenceDetail label="Note">
        {note.length > 0 ? (
          <span className="break-words text-foreground">{note}</span>
        ) : (
          <span className="italic text-muted-readable">No note</span>
        )}
      </BehaviorDateOccurrenceDetail>
    </dl>
  );
}

function BehaviorDateOccurrenceDetail({
  label,
  children,
}: Readonly<{
  label: string;
  children: ReactNode;
}>) {
  return (
    <div className="grid gap-x-4 gap-y-1 sm:grid-cols-[9.5rem_minmax(0,1fr)]">
      <dt className="text-foreground">{label}</dt>
      <dd className="min-w-0 text-foreground">{children}</dd>
    </div>
  );
}

function CategoryCounts({
  analytics,
}: Readonly<{
  analytics: AnalyticsView;
}>) {
  return (
    <section className="grid gap-4 border-t border-line pt-4" aria-labelledby="category-counts-title">
      <h2 id="category-counts-title" className="text-xl leading-tight">
        Category counts
      </h2>

      {analytics.categorySummaries.length === 0 ? (
        <p className="text-base leading-7 text-muted-readable">
          No category counts in this range.
        </p>
      ) : (
        <div className="divide-y divide-line border-t border-line">
          {analytics.categorySummaries.map((category) => (
            <article
              key={category.categoryName}
              className="grid gap-4 py-4 sm:grid-cols-[minmax(0,1fr)_minmax(12rem,16rem)] sm:items-start"
            >
              <div className="min-w-0">
                <h3 className="break-words text-lg leading-tight">
                  {category.categoryName}
                </h3>
                <p className="mt-2 text-sm text-muted-readable">
                  {category.percentLabel}
                </p>
              </div>
              <div>
                <StatusCountGrid
                  counts={category}
                  compact
                  includeUnresolved={false}
                />
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function ArchivedBehaviorDisclosure({
  archivedBehaviors,
  visibleIds,
  renderRecord,
}: Readonly<{
  archivedBehaviors: BehaviorView[];
  visibleIds: ReadonlySet<string>;
  renderRecord: (behavior: BehaviorView) => ReactNode;
}>) {
  return (
    <section className="border-t border-line pt-4" aria-labelledby="archived-behaviors-title">
      <details>
        <summary
          id="archived-behaviors-title"
          className="product-disclosure-trigger flex min-h-11 items-center py-3 text-xl leading-tight text-foreground"
        >
          <span aria-hidden="true" className="product-disclosure-indicator" />
          <span className="product-disclosure-trigger-label">
            Archived behaviors ({visibleIds.size === archivedBehaviors.length ? archivedBehaviors.length : `${visibleIds.size} of ${archivedBehaviors.length}`})
          </span>
        </summary>

        {archivedBehaviors.length === 0 ? (
          <p className="border-t border-line pt-4 text-base leading-7 text-muted-readable">
            No archived behaviors.
          </p>
        ) : (
          <div className="mt-4 divide-y divide-line border-t border-line">
            {visibleIds.size === 0 ? <p className="py-4 text-sm text-muted-readable">No matching archived behaviors.</p> : null}
            {archivedBehaviors.map((behavior) => (
              <div key={behavior.id} hidden={!visibleIds.has(behavior.id)}>
                {renderRecord(behavior)}
              </div>
            ))}
          </div>
        )}
      </details>
    </section>
  );
}

function ArchiveNoteHistory({
  behavior,
  action,
  result,
}: Readonly<{
  behavior: BehaviorView;
  action: BehaviorLifecycleFormAction;
  result: BehaviorLifecycleActionState;
}>) {
  const notes = [...(behavior.archiveNotes ?? [])].reverse();

  return (
    <section className="grid gap-3 border-t border-line pt-4" aria-labelledby={`archive-history-${behavior.id}`}>
      <h4 id={`archive-history-${behavior.id}`} className="text-base leading-tight">Archive history</h4>
      {notes.length === 0 ? <p className="text-sm text-muted-readable">No archive history recorded.</p> : null}
      {notes.map((archiveNote) => (
        <ArchiveNoteEntryForm
          key={`${archiveNote.id}:${archiveNote.updatedAt}`}
          behavior={behavior}
          archiveNote={archiveNote}
          action={action}
          result={result}
        />
      ))}
    </section>
  );
}

function ArchiveNoteEntryForm({ behavior, archiveNote, action, result }: Readonly<{
  behavior: BehaviorView;
  archiveNote: BehaviorView["archiveNotes"][number];
  action: BehaviorLifecycleFormAction;
  result: BehaviorLifecycleActionState;
}>) {
  const [draft, setDraft] = useState(archiveNote.note ?? "");
  const [savedDraft, setSavedDraft] = useState(archiveNote.note ?? "");
  const submittedDraftRef = useRef<string | null>(null);
  const matchingResult = result.behaviorId === behavior.id &&
    result.intent === "edit_archive_note" && result.archiveNoteId === archiveNote.id
    ? result
    : null;
  const dateLabel = formatArchiveDate(archiveNote.archivedAt, behavior.timezone);

  useEffect(() => {
    if (matchingResult?.status !== "success" || submittedDraftRef.current === null) return;
    setSavedDraft(submittedDraftRef.current);
  }, [matchingResult]);

  return (
    <form
      action={action}
      onSubmitCapture={(event) => {
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        submittedDraftRef.current = submitter?.name === "archive_note_remove" ? "" : draft;
      }}
      className="grid gap-2 border-t border-line pt-3"
    >
      <DesktopFormDraftGuard
        dirty={draft !== savedDraft}
        onDiscard={() => setDraft(savedDraft)}
      />
      <input type="hidden" name="behavior_id" value={behavior.id} />
      <input type="hidden" name="archive_note_id" value={archiveNote.id} />
      <input type="hidden" name="expected_updated_at" value={behavior.updatedAt} />
      <input type="hidden" name="behavior_lifecycle_intent" value="edit_archive_note" />
      <label className="grid max-w-2xl gap-2 text-sm">
        <span>Archived <time dateTime={archiveNote.archivedAt}>{dateLabel}</time></span>
        <textarea
          name="archive_note"
          aria-label={`Archive note from ${dateLabel}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          maxLength={2000}
          rows={2}
          className="min-h-20 w-full border border-line bg-background px-3 py-2 text-foreground"
        />
      </label>
      <div className={NOTE_ACTION_FOOTER_CLASS}>
        <ArchiveNoteButtons removable={archiveNote.note !== null} />
        {matchingResult?.message ? (
          <p
            className={[
              "text-sm leading-6",
              matchingResult.status === "error"
                ? "basis-full text-accent"
                : NOTE_SAVED_STATUS_CLASS,
            ].join(" ")}
          >
            {matchingResult.message}
          </p>
        ) : null}
      </div>
    </form>
  );
}

function ArchiveNoteButtons({ removable }: Readonly<{ removable: boolean }>) {
  const { pending } = useFormStatus();
  return (
    <>
      <button type="submit" disabled={pending} className="product-action product-action-primary min-h-11 py-2 text-sm">
        {pending ? "Saving..." : "Save note"}
      </button>
      {removable ? (
        <button type="submit" name="archive_note_remove" value="1" disabled={pending}
          className="product-action product-action-secondary min-h-11 py-2 text-sm">
          Remove note
        </button>
      ) : null}
    </>
  );
}

function formatArchiveDate(instant: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: timezone }).format(new Date(instant));
}

function SummaryItem({
  label,
  value,
}: Readonly<{
  label: string;
  value: string;
}>) {
  return (
    <div className="grid min-w-0 gap-x-4 gap-y-1 sm:grid-cols-[7.5rem_minmax(0,1fr)]">
      <dt className="text-foreground">{label}</dt>
      <dd className="min-w-0 max-w-[75ch] break-words text-muted-readable">
        {value}
      </dd>
    </div>
  );
}

function BehaviorStateForm({
  behaviorId,
  expectedUpdatedAt,
  intent,
  action,
  result,
  buttonLabel,
  pendingLabel,
  variant,
  allowArchiveNote = false,
}: Readonly<{
  behaviorId: string;
  expectedUpdatedAt: string;
  intent: BehaviorLifecycleIntent;
  action: BehaviorLifecycleFormAction;
  result: BehaviorLifecycleActionState;
  buttonLabel: string;
  pendingLabel: string;
  variant: "primary" | "danger";
  allowArchiveNote?: boolean;
}>) {
  const [archiveNoteDraft, setArchiveNoteDraft] = useState("");
  const submittedArchiveNoteRef = useRef<string | null>(null);
  const matchingResult =
    result.behaviorId === behaviorId && result.intent === intent ? result : null;

  useEffect(() => {
    if (
      matchingResult?.status === "success" &&
      submittedArchiveNoteRef.current === archiveNoteDraft
    ) {
      setArchiveNoteDraft("");
    }
  }, [archiveNoteDraft, matchingResult]);

  return (
    <form action={action} onSubmitCapture={() => { submittedArchiveNoteRef.current = archiveNoteDraft; }} className={allowArchiveNote
      ? "grid w-full max-w-2xl gap-2 text-sm sm:grid-cols-[minmax(12rem,1fr)_auto] sm:items-end"
      : "grid justify-start gap-2 text-sm"}>
      <DesktopFormDraftGuard
        dirty={allowArchiveNote && archiveNoteDraft.length > 0}
        onDiscard={() => setArchiveNoteDraft("")}
      />
      <input type="hidden" name="behavior_id" value={behaviorId} />
      <input type="hidden" name="expected_updated_at" value={expectedUpdatedAt} />
      {allowArchiveNote ? (
        <label className="grid w-full max-w-md gap-2">
          <span>Archive note (optional)</span>
          <textarea
            name="archive_note"
            value={archiveNoteDraft}
            onChange={(event) => setArchiveNoteDraft(event.target.value)}
            maxLength={2000}
            rows={2}
            className="min-h-20 w-full border border-line bg-background px-3 py-2 text-foreground"
          />
        </label>
      ) : null}
      <BehaviorStateButton
        intent={intent}
        label={buttonLabel}
        pendingLabel={pendingLabel}
        variant={variant}
      />
      {matchingResult?.message ? (
        <p
          className={[
            "max-w-48 border-t border-line pt-2 text-sm leading-6",
            matchingResult.status === "error"
              ? "text-accent"
              : NOTE_SAVED_STATUS_CLASS,
          ].join(" ")}
        >
          {matchingResult.message}
        </p>
      ) : null}
    </form>
  );
}

async function runBehaviorLifecycleAction(
  action: BehaviorFormAction,
  intent: BehaviorLifecycleIntent,
  previousState: BehaviorLifecycleActionState,
  formData: FormData,
): Promise<BehaviorLifecycleActionState> {
  const behaviorId = formData.get("behavior_id");
  const archiveNoteId = formData.get("archive_note_id");
  const result = await action(previousState, formData);

  return {
    ...result,
    intent,
    archiveNoteId: typeof archiveNoteId === "string" && archiveNoteId ? archiveNoteId : null,
    behaviorId:
      typeof behaviorId === "string" && behaviorId.length > 0
        ? behaviorId
        : null,
  };
}

function readBehaviorLifecycleIntent(
  formData: FormData,
): BehaviorLifecycleIntent | null {
  const intent = formData.get("behavior_lifecycle_intent");

  return intent === "archive" || intent === "restore" || intent === "edit_archive_note"
    ? intent
    : null;
}

function invalidBehaviorLifecycleActionState(
  formData: FormData,
): BehaviorLifecycleActionState {
  const behaviorId = formData.get("behavior_id");

  return {
    status: "error",
    message: "Behavior action is unavailable. Try again.",
    behaviorId: typeof behaviorId === "string" ? behaviorId : null,
    intent: null,
    archiveNoteId: null,
  };
}

function isBehaviorActionAnnouncement(
  state: BehaviorLifecycleActionState,
): state is BehaviorLifecycleActionState & BehaviorActionAnnouncement {
  return (
    (state.status === "success" || state.status === "error") &&
    state.message.length > 0
  );
}

function BehaviorStateButton({
  intent,
  label,
  pendingLabel,
  variant,
}: Readonly<{
  intent: BehaviorLifecycleIntent;
  label: string;
  pendingLabel: string;
  variant: "primary" | "danger";
}>) {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      name="behavior_lifecycle_intent"
      value={intent}
      disabled={pending}
      className={[
        "product-action min-h-11 py-2 text-sm",
        variant === "danger"
          ? "product-action-danger"
          : "product-action-primary",
      ].join(" ")}
    >
      {pending ? pendingLabel : label}
    </button>
  );
}

function HeatmapLegend() {
  return (
    <ul
      aria-label="Calendar legend"
      className="grid gap-2 text-sm text-muted-readable"
    >
      <LegendItem
        label="100% Completed"
        className="border-line"
        style={completionShadeStyle(1)}
      />
      <LegendItem
        label="Partial"
        className="border-line"
        style={completionShadeStyle(0.5)}
      />
      <LegendItem label="Not Completed" className="border-line bg-accent" />
      <LegendItem label="Unresolved" className="border-line bg-surface" />
    </ul>
  );
}

function LegendItem({
  label,
  className,
  style,
}: Readonly<{
  label: string;
  className: string;
  style?: CSSProperties;
}>) {
  return (
    <li className="inline-flex items-center gap-2">
      <span
        aria-hidden="true"
        style={style}
        className={["relative h-4 w-4 border", className].join(" ")}
      />
      <span>{label}</span>
    </li>
  );
}

function StatusCountGrid({
  counts,
  compact = false,
  includeUnresolved = true,
}: Readonly<{
  counts: AnalyticsStatusCounts;
  compact?: boolean;
  includeUnresolved?: boolean;
}>) {
  return (
    <dl
      className={[
        "grid gap-1 text-sm leading-6 text-muted-readable",
        compact ? "max-w-xs" : "max-w-sm",
      ].join(" ")}
    >
      <CountItem label="Completed" value={counts.completedCount} />
      <CountItem label="Not Completed" value={counts.notCompletedCount} />
      {includeUnresolved && counts.unresolvedCount > 0 ? (
        <CountItem label="Unresolved" value={counts.unresolvedCount} />
      ) : null}
    </dl>
  );
}

function CountItem({
  label,
  value,
}: Readonly<{
  label: string;
  value: number;
}>) {
  return (
    <div className="grid items-baseline gap-x-4 gap-y-1 sm:grid-cols-[8.5rem_minmax(0,1fr)]">
      <dt className="text-foreground">{label}</dt>
      <dd className="text-left tabular-nums text-muted-readable">{value}</dd>
    </div>
  );
}

function overallCellStyle(
  cell: AnalyticsView["overallHeatmap"][number],
): CSSProperties | undefined {
  if (cell.state === "not_completed") {
    return { backgroundColor: "var(--accent)" };
  }

  if (cell.completionRate === null) {
    return undefined;
  }

  return completionShadeStyle(cell.completionRate);
}

function completionShadeStyle(completionRate: number): CSSProperties {
  const percent = Math.round(Math.max(0, Math.min(1, completionRate)) * 1000) / 10;

  return {
    backgroundColor: `color-mix(in srgb, var(--primary) ${percent}%, var(--background))`,
  };
}

function DiagonalMark({
  compact = false,
}: Readonly<{
  compact?: boolean;
}>) {
  return (
    <span
      aria-hidden="true"
      className={[
        "absolute left-1/2 top-1/2 h-px -translate-x-1/2 -translate-y-1/2 rotate-45 bg-current",
        compact ? "w-3" : "w-5",
      ].join(" ")}
    />
  );
}

function formatCompactLocalDate(localDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);

  if (!match) {
    return localDate;
  }

  const [, year, month, day] = match;

  return `${month}-${day}-${year.slice(-2)}`;
}

function formatLocalDateRange(startLocalDate: string, endLocalDate: string): string {
  const start = parseLocalDateParts(startLocalDate);
  const end = parseLocalDateParts(endLocalDate);

  if (!start || !end) {
    return `${startLocalDate} to ${endLocalDate}`;
  }

  if (start.year === end.year && start.month === end.month) {
    return `${MONTH_LABELS[start.month - 1]} ${start.day}-${end.day}, ${end.year}`;
  }

  if (start.year === end.year) {
    return `${MONTH_LABELS[start.month - 1]} ${start.day}-${MONTH_LABELS[end.month - 1]} ${end.day}, ${end.year}`;
  }

  return `${MONTH_LABELS[start.month - 1]} ${start.day}, ${start.year}-${MONTH_LABELS[end.month - 1]} ${end.day}, ${end.year}`;
}

function parseLocalDateParts(
  localDate: string,
): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(localDate);

  if (!match) {
    return null;
  }

  const [, year, month, day] = match;
  const monthNumber = Number(month);

  if (monthNumber < 1 || monthNumber > 12) {
    return null;
  }

  return {
    year: Number(year),
    month: monthNumber,
    day: Number(day),
  };
}

const MONTH_LABELS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

function behaviorReviewHref({
  rangeDays,
  behaviorId,
  day,
}: Readonly<{
  rangeDays: AnalyticsRangeDays;
  behaviorId?: string | null;
  day?: string | null;
}>): string {
  const params = new URLSearchParams({
    range: String(rangeDays),
  });

  if (behaviorId && day) {
    params.set("behavior", behaviorId);
    params.set("day", day);
  }

  return `/behaviors?${params.toString()}`;
}
