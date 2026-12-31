import type { Temporal } from "@js-temporal/polyfill";

import type {
  TimelineOccurrenceView,
  TimelineStatus,
  TimelineVisualTone,
} from "../types/timeline";

export type TimelineStatusActionStatus = TimelineStatus;

export type OptimisticTimelineStatusState = Readonly<{
  pendingStatus: TimelineStatusActionStatus | null;
  confirmedStatus: TimelineStatusActionStatus | null;
}>;

export type OptimisticOccurrenceViewState = Readonly<{
  occurrence: TimelineOccurrenceView;
  isPending: boolean;
  showPrimaryStatusActions: boolean;
}>;

export const EMPTY_OPTIMISTIC_STATUS_STATE: OptimisticTimelineStatusState = {
  pendingStatus: null,
  confirmedStatus: null,
};

export function beginOptimisticStatus(
  nextStatus: TimelineStatusActionStatus,
): OptimisticTimelineStatusState {
  return {
    pendingStatus: nextStatus,
    confirmedStatus: null,
  };
}

export function confirmOptimisticStatus(
  nextStatus: TimelineStatusActionStatus | null,
): OptimisticTimelineStatusState {
  return {
    pendingStatus: null,
    confirmedStatus: nextStatus,
  };
}

export function rollbackOptimisticStatus(): OptimisticTimelineStatusState {
  return EMPTY_OPTIMISTIC_STATUS_STATE;
}

/**
 * Ticket 446: how long after a mark replaces a row's status buttons a tap on their old
 * spot is ignored. An implementation default.
 */
export const STATUS_RETAP_GUARD_MS = 3_000;

/** A point and an area inside one Timeline row, measured from the row's top-left corner. */
export type TimelineRowPoint = Readonly<{ x: number; y: number }>;
export type TimelineRowArea = Readonly<{ left: number; top: number; right: number; bottom: number }>;

/**
 * Ticket 446: a saved mark replaces the row's status buttons with a label that lets taps
 * through to the row, so a second tap on the same spot ("did that register?") opened the
 * row and put "Change status" under the finger. True when a pointer tap lands where the
 * buttons were, within the guard after the mark saved; the row then stays as it is. A
 * keyboard toggle has no position and is never held back.
 */
export function isRetapOnReplacedStatusActions(input: Readonly<{
  tap: TimelineRowPoint;
  fromPointer: boolean;
  /** Where the status buttons were when the mark was made; null when the mark came from elsewhere. */
  area: TimelineRowArea | null;
  /** When the label replaced the buttons; null while the buttons are still shown. */
  replacedAt: Temporal.Instant | null;
  now: Temporal.Instant;
}>): boolean {
  if (!input.fromPointer || !input.area || !input.replacedAt) return false;
  const elapsed = input.now.epochMilliseconds - input.replacedAt.epochMilliseconds;
  if (elapsed < 0 || elapsed >= STATUS_RETAP_GUARD_MS) return false;
  const { tap, area } = input;
  return tap.x >= area.left && tap.x <= area.right && tap.y >= area.top && tap.y <= area.bottom;
}

export function resolveOptimisticOccurrenceView(
  occurrence: TimelineOccurrenceView,
  state: OptimisticTimelineStatusState,
): OptimisticOccurrenceViewState {
  const optimisticStatus = state.pendingStatus ?? state.confirmedStatus;
  const isPending = Boolean(state.pendingStatus);

  if (!optimisticStatus) {
    return {
      occurrence,
      isPending,
      showPrimaryStatusActions: occurrence.showDecisionActions,
    };
  }

  const optimisticOccurrence = projectOccurrenceStatus(
    occurrence,
    optimisticStatus,
  );

  return {
    occurrence: optimisticOccurrence,
    isPending,
    showPrimaryStatusActions: isPending
      ? occurrence.showDecisionActions
      : optimisticOccurrence.showDecisionActions,
  };
}

function projectOccurrenceStatus(
  occurrence: TimelineOccurrenceView,
  status: TimelineStatusActionStatus,
): TimelineOccurrenceView {
  const isUnresolved = status === "unresolved";

  return {
    ...occurrence,
    status,
    statusLabel: statusLabel(status),
    statusDetail: statusDetail(status),
    expandedStatusActionLabel: isUnresolved ? "Set status" : "Change status",
    visualTone: visualTone(status, occurrence),
    showDecisionActions:
      isUnresolved && occurrence.canShowDecisionActionsWhenUnresolved,
    showCollapsedStatusLabel: !isUnresolved,
  };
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

function statusDetail(status: TimelineStatusActionStatus): string {
  switch (status) {
    case "completed":
      return "Resolved as Completed";
    case "not_completed":
      return "Resolved as Not Completed";
    case "unresolved":
      return "Awaiting decision";
  }
}

function visualTone(
  status: TimelineStatusActionStatus,
  occurrence: TimelineOccurrenceView,
): TimelineVisualTone {
  switch (status) {
    case "completed":
      return "completed";
    case "not_completed":
      return "not_completed";
    case "unresolved":
      return occurrence.isVisibleInNeedsDecision ? "needs_decision" : "default";
  }
}
