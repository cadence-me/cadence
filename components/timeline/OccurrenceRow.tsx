"use client";

import { useCallback, useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Temporal } from "@js-temporal/polyfill";
import { noticeText } from "@cadence/core/notices";
import type {
  BehaviorDurationEstimate,
  TimelineOccurrenceContext,
} from "@cadence/core/types/day-progress";
import type { NoteShortcut } from "@cadence/core/types/note-shortcut";
import { sourceEvidenceSummary, type CountableSourceWorkout } from "@cadence/core/services/timeline-source-evidence";

import { CountWorkoutButtons } from "@/components/timeline/CountWorkoutButtons";
import { useOccurrenceMarkDetailParts, type JustMarked } from "@/components/timeline/OccurrenceMarkDetails";
import { OccurrenceMovedLine, OccurrenceMoveMenu, OccurrenceMoveNotice } from "@/components/timeline/OccurrenceMoveMenu";
import { useOccurrenceMoves } from "@/components/timeline/OccurrenceMoves";
import { OpportunityRemoveControl } from "@/components/timeline/OpportunityBasket";
import type { TravelLinkTarget } from "./TravelNextStep";
import { InlineDurationControl } from "@/components/timeline/InlineDurationControl";
import { OccurrenceNoteForm } from "@/components/timeline/OccurrenceNoteForm";
import { StatusButtons } from "@/components/timeline/StatusButtons";
import { TimeTracker } from "@/components/timeline/TimeTracker";
import {
  beginOptimisticStatus,
  confirmOptimisticStatus,
  EMPTY_OPTIMISTIC_STATUS_STATE,
  isRetapOnReplacedStatusActions,
  type OptimisticTimelineStatusState,
  resolveOptimisticOccurrenceView,
  rollbackOptimisticStatus,
  type TimelineRowArea,
  type TimelineStatusActionStatus,
} from "@/lib/resolvers/timeline-optimistic-status.resolver";
import type {
  DefaultDurationFormAction,
  OccurrenceFormAction,
  OpportunityFormAction,
  TimeTrackingFormAction,
  TimelineOccurrenceView,
} from "@/lib/types/timeline";

type OccurrenceRowProps = Readonly<{
  occurrence: TimelineOccurrenceView;
  /** Shown when this is the only sub-behavior at this time. */
  parentTitle?: string;
  statusAction: OccurrenceFormAction;
  noteAction: OccurrenceFormAction;
  startTimeTrackingAction: TimeTrackingFormAction;
  stopTimeTrackingAction: TimeTrackingFormAction;
  resetTimeTrackingAction: TimeTrackingFormAction;
  shortcuts?: readonly NoteShortcut[];
  statusIconsOnly?: boolean;
  context?: TimelineOccurrenceContext;
  whereTarget?: TravelLinkTarget | null;
  travelDetails?: ReactNode;
  /** Ticket 270: one muted line while collapsed, when the next trip crowds this Behavior. */
  crowdedLine?: string | null;
  /** Ticket 324: today's workouts no link accepted, which this row may count by hand. */
  countableWorkouts?: readonly CountableSourceWorkout[];
  /** Behaviors of Opportunity: Remove for a clean added row. Omitted where removal is unavailable. */
  removeOpportunityAction?: OpportunityFormAction;
  /** Quick inline default duration setter for this Behavior. Omitted where unavailable. */
  defaultDurationAction?: DefaultDurationFormAction;
  /** Duration estimate when rendered outside DayProgressTimeline (no full scheduling context). */
  durationEstimate?: BehaviorDurationEstimate;
}>;

type KeyedOptimisticStatusState = Readonly<{
  serverStatusKey: string;
  value: OptimisticTimelineStatusState;
}>;

const ROW_TONE_CLASSES: Record<TimelineOccurrenceView["visualTone"], string> = {
  default: "bg-background text-foreground hover:bg-timeline-row-hover",
  needs_decision:
    "bg-surface text-foreground hover:bg-timeline-needs-decision-hover",
  completed: "bg-primary text-foreground hover:bg-timeline-completed-hover",
  not_completed: "bg-accent text-foreground hover:bg-accent",
};

const ROW_SURFACE: Record<
  TimelineOccurrenceView["visualTone"],
  "default" | "primary" | "accent"
> = {
  default: "default",
  needs_decision: "default",
  completed: "primary",
  not_completed: "accent",
};

const TIME_TONE_CLASSES: Record<TimelineOccurrenceView["visualTone"], string> = {
  default: "text-muted-readable",
  needs_decision: "text-foreground",
  completed: "text-foreground",
  not_completed: "text-foreground",
};

const RESOLVED_LABEL_CLASSES: Record<TimelineOccurrenceView["visualTone"], string> = {
  default: "text-muted-readable",
  needs_decision: "text-foreground",
  completed: "text-foreground",
  not_completed: "text-foreground",
};

type LabelDensity = "normal" | "compact";

export function OccurrenceRow({
  occurrence,
  parentTitle,
  statusAction,
  noteAction,
  startTimeTrackingAction,
  stopTimeTrackingAction,
  resetTimeTrackingAction,
  shortcuts,
  statusIconsOnly = false,
  context,
  whereTarget,
  travelDetails,
  crowdedLine = null,
  countableWorkouts = [],
  removeOpportunityAction,
  defaultDurationAction,
  durationEstimate,
}: OccurrenceRowProps) {
  const serverStatusKey = [
    occurrence.id,
    occurrence.status,
    occurrence.statusMarkedAt ?? "",
  ].join(":");
  const [keyedOptimisticStatus, setKeyedOptimisticStatus] =
    useState<KeyedOptimisticStatusState>({
      serverStatusKey,
      value: EMPTY_OPTIMISTIC_STATUS_STATE,
    });
  const optimisticStatus =
    keyedOptimisticStatus.serverStatusKey === serverStatusKey
      ? keyedOptimisticStatus.value
      : EMPTY_OPTIMISTIC_STATUS_STATE;
  const optimisticView = resolveOptimisticOccurrenceView(
    occurrence,
    optimisticStatus,
  );
  const visibleOccurrence = optimisticView.occurrence;
  const instanceId = useId();
  const detailsId = `${visibleOccurrence.id}-${instanceId}-details`;
  const pendingStatusLabel = optimisticStatus.pendingStatus
    ? statusLabel(optimisticStatus.pendingStatus)
    : null;
  const labelDensity = getLabelDensity({
    title: visibleOccurrence.title,
    shouldProtectActionSpace: optimisticView.showPrimaryStatusActions,
  });
  const summaryActionSpaceClass = optimisticView.showPrimaryStatusActions
    ? statusIconsOnly
      ? "pr-28"
      : "pr-56"
    : visibleOccurrence.showCollapsedStatusLabel
      ? "pr-36 sm:pr-40"
      : "pr-0";
  const effectiveDurationEstimate = context?.estimate ?? durationEstimate;
  // Tickets 317 and 319: "From Hevy" while the connector's event is the latest. Any
  // status change the user makes in this row hides it at once.
  const userChangedStatus = Boolean(optimisticStatus.pendingStatus || optimisticStatus.confirmedStatus);
  const sourceLine = userChangedStatus ? null : sourceEvidenceSummary(occurrence.sourceEvidence, visibleOccurrence.status);
  const sourceWorkouts = occurrence.sourceEvidence?.workouts ?? [];
  const titleActionBufferClass = optimisticView.showPrimaryStatusActions
    ? "pr-4 sm:pr-5"
    : "";

  // Advisor plan, Phase 2C: a notice's "Other time" or "Move it again" opens this row's menu.
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const moveMenuRequest = useOccurrenceMoves()?.menuRequest;
  useEffect(() => {
    if (moveMenuRequest?.occurrenceId !== occurrence.id || !detailsRef.current) return;
    detailsRef.current.open = true;
    if (typeof detailsRef.current.scrollIntoView === "function") detailsRef.current.scrollIntoView({ block: "nearest" });
  }, [moveMenuRequest, occurrence.id]);

  // Ticket 446: where the status buttons were when a mark was made in this row, and when
  // the label replaced them. A tap on that spot just after does not open the row.
  const summaryRef = useRef<HTMLElement>(null);
  const statusActionsRef = useRef<HTMLDivElement>(null);
  const replacedStatusActions = useRef<{ area: TimelineRowArea; at: Temporal.Instant | null } | null>(null);
  const handleSummaryClick = useCallback((event: MouseEvent<HTMLElement>) => {
    const replaced = replacedStatusActions.current;
    if (!replaced) return;
    const row = event.currentTarget.getBoundingClientRect();
    if (isRetapOnReplacedStatusActions({
      tap: { x: event.clientX - row.left, y: event.clientY - row.top },
      fromPointer: event.detail > 0,
      area: replaced.area,
      replacedAt: replaced.at,
      now: Temporal.Now.instant(),
    })) event.preventDefault();
  }, []);

  const handleOptimisticStatus = useCallback(
    (nextStatus: TimelineStatusActionStatus) => {
      const row = summaryRef.current?.getBoundingClientRect();
      const actions = statusActionsRef.current?.getBoundingClientRect();
      replacedStatusActions.current = row && actions
        ? { area: { left: actions.left - row.left, top: actions.top - row.top, right: actions.right - row.left, bottom: actions.bottom - row.top }, at: null }
        : null;
      setKeyedOptimisticStatus({
        serverStatusKey,
        value: beginOptimisticStatus(nextStatus),
      });
    },
    [serverStatusKey],
  );
  // Advisor plan 4G: a mark made here offers "Done at" (late Completed) or "Why?" (Not
  // Completed) on the next line. Held by the row, so a refresh keeps the line.
  const [justMarked, setJustMarked] = useState<JustMarked | null>(null);
  const markDetail = useOccurrenceMarkDetailParts({ occurrence: visibleOccurrence, justMarked, toneClass: TIME_TONE_CLASSES[visibleOccurrence.visualTone] });
  const handleStatusConfirmed = useCallback(
    (nextStatus: TimelineStatusActionStatus | null) => {
      setKeyedOptimisticStatus({
        serverStatusKey,
        value: confirmOptimisticStatus(nextStatus),
      });
      setJustMarked(nextStatus === "completed" || nextStatus === "not_completed"
        ? { status: nextStatus, at: new Date().toISOString() }
        : null);
      if (replacedStatusActions.current) {
        replacedStatusActions.current = nextStatus === "completed" || nextStatus === "not_completed"
          ? { area: replacedStatusActions.current.area, at: Temporal.Now.instant() }
          : null;
      }
    },
    [serverStatusKey],
  );
  const handleStatusRejected = useCallback(() => {
    replacedStatusActions.current = null;
    setKeyedOptimisticStatus({
      serverStatusKey,
      value: rollbackOptimisticStatus(),
    });
  }, [serverStatusKey]);

  return (
    <article
      data-occurrence-id={visibleOccurrence.id}
      aria-busy={optimisticView.isPending ? "true" : undefined}
      data-optimistic-status={optimisticStatus.pendingStatus ?? undefined}
      data-visual-tone={visibleOccurrence.visualTone}
      data-single-sub-behavior={parentTitle ? "true" : undefined}
      data-surface={ROW_SURFACE[visibleOccurrence.visualTone]}
      className={[
        "timeline-occurrence-row transition-colors",
        ROW_TONE_CLASSES[visibleOccurrence.visualTone],
      ].join(" ")}
    >
      {pendingStatusLabel ? (
        <p className="sr-only" role="status">
          Saving {pendingStatusLabel} status.
        </p>
      ) : null}
      <div className="timeline-occurrence-row-grid grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 gap-y-0">
        <details
          ref={detailsRef}
          className="group col-start-1 col-end-3 row-start-1 min-w-0"
        >
          <summary
            ref={summaryRef}
            onClick={handleSummaryClick}
            aria-controls={detailsId}
            aria-describedby={context ? `${detailsId}-context` : undefined}
            data-label-density={labelDensity}
            className={[
              "product-disclosure-trigger timeline-occurrence-summary grid min-h-12 items-center py-1.5 pl-3 sm:py-2 sm:pl-4",
              summaryActionSpaceClass,
            ].join(" ")}
          >
            <div className="timeline-occurrence-main col-start-1 grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] items-center gap-2 sm:grid-cols-[5.75rem_minmax(0,1fr)] sm:gap-1">
              <time
                dateTime={visibleOccurrence.scheduledFor}
                className={[
                  "timeline-occurrence-time min-w-0 text-sm font-bold leading-5",
                  TIME_TONE_CLASSES[visibleOccurrence.visualTone],
                ].join(" ")}
              >
                <ScheduledTimeLabel label={visibleOccurrence.scheduledTimeLabel} />
              </time>

              {markDetail.inline ? (
                // The mark detail sits right of the title and wraps under it only when the row has no room.
                <div className={["col-start-2 flex min-w-0 flex-wrap items-baseline gap-x-3", titleActionBufferClass].join(" ")}>
                  <h3 className="timeline-occurrence-title min-w-0 max-w-full truncate text-base font-bold leading-tight sm:text-lg">
                    {visibleOccurrence.title}
                  </h3>
                  {markDetail.inline}
                </div>
              ) : (
                <h3
                  className={[
                    "timeline-occurrence-title min-w-0 truncate text-base font-bold leading-tight sm:text-lg",
                    titleActionBufferClass,
                  ].join(" ")}
                >
                  {visibleOccurrence.title}
                </h3>
              )}
              {parentTitle ? (
                <p className={["col-start-2 min-w-0 break-words text-xs font-normal leading-5", TIME_TONE_CLASSES[visibleOccurrence.visualTone]].join(" ")}>
                  Part of {parentTitle}
                </p>
              ) : null}
              <OccurrenceMovedLine occurrence={visibleOccurrence} toneClass={visibleOccurrence.visualTone === "default" ? "text-muted-readable" : TIME_TONE_CLASSES[visibleOccurrence.visualTone]} />
              {sourceLine ? <p className={["timeline-occurrence-source col-start-2 min-w-0 text-xs font-normal leading-5", TIME_TONE_CLASSES[visibleOccurrence.visualTone]].join(" ")} data-source-completion={occurrence.sourceEvidence?.source}>
                {sourceLine}
              </p> : null}
              {occurrence.origin === "opportunity" ? <p className={["timeline-occurrence-origin col-start-2 min-w-0 text-xs font-normal leading-5", visibleOccurrence.visualTone === "default" ? "text-muted-readable" : TIME_TONE_CLASSES[visibleOccurrence.visualTone]].join(" ")}
                data-notice="opportunity.added-from" data-opportunity-origin={occurrence.addedBy ?? "user"}>
                {noticeText("opportunity.added-from", { source: occurrence.addedBy ?? "user" })}
              </p> : null}
              {occurrence.alongside ? <p className={["timeline-occurrence-alongside col-start-2 min-w-0 text-xs font-normal leading-5", visibleOccurrence.visualTone === "default" ? "text-muted-readable" : TIME_TONE_CLASSES[visibleOccurrence.visualTone]].join(" ")}
                data-notice="alongside.row-label" data-alongside={occurrence.alongside.source}>
                {noticeText("alongside.row-label", { source: occurrence.alongside.source })}
              </p> : null}
              {crowdedLine ? <p className="timeline-occurrence-crowded col-start-2 min-w-0 text-xs font-normal leading-5 text-muted-readable group-open:hidden" data-next-trip-crowded>
                {crowdedLine}
              </p> : null}
            </div>
          </summary>

          <div
            id={detailsId}
            className="timeline-occurrence-details mt-0 gap-2 px-3 pb-3 pt-0 text-sm leading-6 text-muted-readable sm:px-4 sm:pb-4"
          >
            <DetailItem
              label="Description"
              value={visibleOccurrence.description || "No description."}
            />
            <DetailItem label="Category" value={visibleOccurrence.categoryName} />
            {visibleOccurrence.scheduleSummary ? <DetailItem
              label="Schedule"
              value={visibleOccurrence.scheduleSummary}
            /> : null}

            {whereTarget ? <div className="grid gap-1">
              <h4 className="font-bold text-foreground">Where</h4>
              <p className="break-words">{visibleOccurrence.placeText || (visibleOccurrence.whereKind === "home" ? "Home"
                : visibleOccurrence.whereKind === "anywhere" ? "Anywhere" : "Not set")}{" "}
                {"href" in whereTarget
                  ? <a className="text-link" href={whereTarget.href} aria-label="Change Where">Change</a>
                  : <button type="button" className="text-link" onClick={whereTarget.onOpen} aria-label="Change Where">Change</button>}
              </p>
            </div> : null}
            {effectiveDurationEstimate ? <div
              id={context ? `${detailsId}-context` : `${detailsId}-duration`}
              className="grid gap-1"
              aria-label="Duration"
              data-overlap-assessment={context?.overlapAssessment}
            >
              <h4 className="font-bold text-foreground">Duration</h4>
              <InlineDurationControl
                behaviorId={visibleOccurrence.behaviorId}
                estimate={effectiveDurationEstimate}
                action={defaultDurationAction}
              />
              {context && shouldShowOverlapLabel(context) ? <p>{context.overlapLabel}</p> : null}
              {context?.activitySignals.map((signal) => <p key={signal}>{signal === "scheduled_now" ? "Scheduled now" : signal === "estimated_window" ? "Estimated window" : "Tracking now"}</p>)}
            </div> : null}

            {travelDetails}

            {sourceWorkouts.length > 0 ? <div className="grid gap-1" data-source-workouts>
              <h4 className="font-bold leading-5 text-foreground">
                {sourceWorkouts.length === 1 ? `Workout in ${occurrence.sourceEvidence!.sourceLabel}` : `${sourceWorkouts.length} workouts in ${occurrence.sourceEvidence!.sourceLabel}`}
              </h4>
              <ul className="grid gap-0.5 leading-5">
                {sourceWorkouts.map((workout) => <li key={`${workout.startAt}-${workout.endAt}`}>
                  <time dateTime={workout.startAt}>{workout.label}</time>
                </li>)}
              </ul>
            </div> : null}

            {!userChangedStatus ? <CountWorkoutButtons
              occurrenceId={visibleOccurrence.id}
              source="hevy"
              workouts={countableWorkouts}
            /> : null}

            <TimeTracker
              occurrenceId={visibleOccurrence.id}
              tracking={visibleOccurrence.timeTracking}
              canStart={visibleOccurrence.canStartTimeTracking}
              startAction={startTimeTrackingAction}
              stopAction={stopTimeTrackingAction}
              resetAction={resetTimeTrackingAction}
            />

            {!optimisticView.showPrimaryStatusActions ? (
              <div className="grid gap-2">
                <h4 className="font-bold text-foreground">
                  {visibleOccurrence.expandedStatusActionLabel}
                </h4>
                <StatusButtons
                  occurrenceId={visibleOccurrence.id}
                  currentStatus={visibleOccurrence.status}
                  action={statusAction}
                  disabled={optimisticView.isPending}
                  pendingStatus={optimisticStatus.pendingStatus}
                  onStatusSubmit={handleOptimisticStatus}
                  onStatusSuccess={handleStatusConfirmed}
                  onStatusError={handleStatusRejected}
                  includeUnresolved
                  compact
                />
              </div>
            ) : null}

            <OccurrenceNoteForm
              occurrenceId={visibleOccurrence.id}
              behaviorId={visibleOccurrence.behaviorId}
              note={visibleOccurrence.note}
              action={noteAction}
              shortcuts={shortcuts}
              compact
            />

            <OccurrenceMoveMenu occurrence={visibleOccurrence} />

            {removeOpportunityAction && occurrence.canRemove && !userChangedStatus ? <OpportunityRemoveControl
              occurrenceId={visibleOccurrence.id}
              title={visibleOccurrence.title}
              action={removeOpportunityAction}
            /> : null}
          </div>
        </details>

        {optimisticView.showPrimaryStatusActions ? (
          <div
            ref={statusActionsRef}
            className="timeline-occurrence-status pointer-events-none col-start-2 row-start-1 z-10 mr-3 flex min-h-12 items-center self-start justify-self-end sm:mr-4"
            data-status-region="actions"
          >
            <StatusButtons
              occurrenceId={visibleOccurrence.id}
              currentStatus={visibleOccurrence.status}
              action={statusAction}
              disabled={optimisticView.isPending}
              pendingStatus={optimisticStatus.pendingStatus}
              onStatusSubmit={handleOptimisticStatus}
              onStatusSuccess={handleStatusConfirmed}
              onStatusError={handleStatusRejected}
              iconOnly={statusIconsOnly}
              singleLine
            />
          </div>
        ) : visibleOccurrence.showCollapsedStatusLabel ? (
          <p
            className={[
              "timeline-occurrence-status pointer-events-none col-start-2 row-start-1 z-10 mr-3 flex min-h-12 items-center self-start justify-self-end whitespace-nowrap text-xs font-bold leading-5 sm:mr-4 sm:text-sm",
              RESOLVED_LABEL_CLASSES[visibleOccurrence.visualTone],
            ].join(" ")}
            data-status-region="label"
          >
            {pendingStatusLabel
              ? `Saving ${pendingStatusLabel}...`
              : visibleOccurrence.statusLabel}
          </p>
        ) : null}

      </div>
      {markDetail.below}
      <OccurrenceMoveNotice occurrence={visibleOccurrence} />
    </article>
  );
}

function getLabelDensity({
  title,
  shouldProtectActionSpace,
}: Readonly<{
  title: string;
  shouldProtectActionSpace: boolean;
}>): LabelDensity {
  return shouldProtectActionSpace && title.length > 18 ? "compact" : "normal";
}

/**
 * A range such as "2:30 PM - 3:00 PM" may break after its dash and nowhere else, so a narrow time
 * column holds it on two lines instead of running it into the title (Ticket 284 finding).
 */
function ScheduledTimeLabel({ label }: Readonly<{ label: string }>) {
  const [start, end] = label.split(" - ");
  if (end === undefined) return <span className="whitespace-nowrap">{label}</span>;
  return <><span className="whitespace-nowrap">{start} -</span> <span className="whitespace-nowrap" data-time-range-end>{end}</span></>;
}

function statusLabel(status: TimelineStatusActionStatus): string {
  switch (status) {
    case "completed":
      return "Completed";
    case "not_completed":
      return "Not Completed";
    case "unresolved":
      return "Unresolved";
  }
}

function shouldShowOverlapLabel(context: TimelineOccurrenceContext): boolean {
  if (context.overlapAssessment === "possible") {
    return true;
  }
  return (
    context.overlapLabel === "Return time unknown." ||
    context.overlapLabel.startsWith("Event end unknown")
  );
}

function DetailItem({
  label,
  value,
}: Readonly<{
  label: string;
  value: string;
}>) {
  return (
    <div className="grid gap-1">
      <h4 className="font-bold leading-5 text-foreground">{label}</h4>
      <p className="timeline-occurrence-detail-value break-words leading-5">
        {value}
      </p>
    </div>
  );
}
