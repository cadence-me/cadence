import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import {
  beginOptimisticStatus,
  confirmOptimisticStatus,
  EMPTY_OPTIMISTIC_STATUS_STATE,
  isRetapOnReplacedStatusActions,
  STATUS_RETAP_GUARD_MS,
  resolveOptimisticOccurrenceView,
  rollbackOptimisticStatus,
} from "../lib/resolvers/timeline-optimistic-status.resolver";
import type { TimelineOccurrenceView } from "../lib/types/timeline";

describe("Timeline optimistic status state", () => {
  it("projects an unresolved row into a pending Completed state while keeping actions mounted", () => {
    const result = resolveOptimisticOccurrenceView(
      unresolvedOccurrence(),
      beginOptimisticStatus("completed"),
    );

    expect(result.isPending).toBe(true);
    expect(result.showPrimaryStatusActions).toBe(true);
    expect(result.occurrence.status).toBe("completed");
    expect(result.occurrence.statusLabel).toBe("Completed");
    expect(result.occurrence.visualTone).toBe("completed");
    expect(result.occurrence.showDecisionActions).toBe(false);
    expect(result.occurrence.showCollapsedStatusLabel).toBe(true);
  });

  it("hides primary actions after a confirmed optimistic Not Completed status", () => {
    const result = resolveOptimisticOccurrenceView(
      unresolvedOccurrence(),
      confirmOptimisticStatus("not_completed"),
    );

    expect(result.isPending).toBe(false);
    expect(result.showPrimaryStatusActions).toBe(false);
    expect(result.occurrence.status).toBe("not_completed");
    expect(result.occurrence.statusLabel).toBe("Not Completed");
    expect(result.occurrence.visualTone).toBe("not_completed");
  });

  it("projects a resolved row back to unresolved after a confirmed optimistic unmark", () => {
    const result = resolveOptimisticOccurrenceView(
      completedOccurrence(),
      confirmOptimisticStatus("unresolved"),
    );

    expect(result.isPending).toBe(false);
    expect(result.showPrimaryStatusActions).toBe(true);
    expect(result.occurrence.status).toBe("unresolved");
    expect(result.occurrence.statusLabel).toBe("Unresolved");
    expect(result.occurrence.visualTone).toBe("default");
    expect(result.occurrence.showDecisionActions).toBe(true);
    expect(result.occurrence.showCollapsedStatusLabel).toBe(false);
  });

  it("returns a retained Needs decision row to the Needs decision tone when unmarked", () => {
    const result = resolveOptimisticOccurrenceView(
      retainedNeedsDecisionOccurrence(),
      confirmOptimisticStatus("unresolved"),
    );

    expect(result.isPending).toBe(false);
    expect(result.showPrimaryStatusActions).toBe(true);
    expect(result.occurrence.status).toBe("unresolved");
    expect(result.occurrence.visualTone).toBe("needs_decision");
  });

  it("does not expose primary actions when a future resolved row is unmarked", () => {
    const result = resolveOptimisticOccurrenceView(
      futureCompletedOccurrence(),
      confirmOptimisticStatus("unresolved"),
    );

    expect(result.isPending).toBe(false);
    expect(result.showPrimaryStatusActions).toBe(false);
    expect(result.occurrence.status).toBe("unresolved");
    expect(result.occurrence.showDecisionActions).toBe(false);
    expect(result.occurrence.showCollapsedStatusLabel).toBe(false);
  });

  it("rolls back to the server occurrence view after an action error", () => {
    const result = resolveOptimisticOccurrenceView(
      unresolvedOccurrence(),
      rollbackOptimisticStatus(),
    );

    expect(result).toEqual({
      occurrence: unresolvedOccurrence(),
      isPending: false,
      showPrimaryStatusActions: true,
    });
  });

  it("leaves the server view unchanged when no optimistic state exists", () => {
    const result = resolveOptimisticOccurrenceView(
      completedOccurrence(),
      EMPTY_OPTIMISTIC_STATUS_STATE,
    );

    expect(result).toEqual({
      occurrence: completedOccurrence(),
      isPending: false,
      showPrimaryStatusActions: false,
    });
  });
});

function unresolvedOccurrence(): TimelineOccurrenceView {
  return {
    id: "occurrence-1",
    behaviorId: "behavior-1",
    title: "Write log",
    scheduledFor: "2026-06-26T13:00:00Z",
    scheduledTimeLabel: "9:00 AM",
    localDate: "2026-06-26",
    status: "unresolved",
    statusMarkedAt: null,
    statusLabel: "Unresolved",
    statusDetail: "Awaiting decision",
    expandedStatusActionLabel: "Set status",
    visualTone: "default",
    isVisibleInNeedsDecision: false,
    canShowDecisionActionsWhenUnresolved: true,
    showDecisionActions: true,
    showCollapsedStatusLabel: false,
    description: "",
    categoryName: "Personal",
    scheduleSummary: "Daily",
    note: "",
    timeTracking: { recordedSeconds: 0, runningStartedAt: null },
    canStartTimeTracking: true,
  };
}

function completedOccurrence(): TimelineOccurrenceView {
  return {
    ...unresolvedOccurrence(),
    status: "completed",
    statusMarkedAt: "2026-06-26T13:01:00Z",
    statusLabel: "Completed",
    statusDetail: "Resolved as Completed",
    expandedStatusActionLabel: "Change status",
    visualTone: "completed",
    showDecisionActions: false,
    showCollapsedStatusLabel: true,
  };
}

function retainedNeedsDecisionOccurrence(): TimelineOccurrenceView {
  return {
    ...completedOccurrence(),
    localDate: "2026-06-25",
    isVisibleInNeedsDecision: true,
    canShowDecisionActionsWhenUnresolved: true,
  };
}

function futureCompletedOccurrence(): TimelineOccurrenceView {
  return {
    ...completedOccurrence(),
    localDate: "2026-06-30",
    canShowDecisionActionsWhenUnresolved: false,
  };
}

describe("Re-tap where the status buttons were (Ticket 446)", () => {
  const replacedAt = Temporal.Instant.from("2026-12-31T15:00:00Z");
  const area = { left: 266, top: 0, right: 378, bottom: 48 };
  const after = (milliseconds: number) => replacedAt.add({ milliseconds });
  const retap = (overrides: Partial<Parameters<typeof isRetapOnReplacedStatusActions>[0]> = {}) =>
    isRetapOnReplacedStatusActions({ tap: { x: 288, y: 24 }, fromPointer: true, area, replacedAt, now: after(1_800), ...overrides });

  it("holds a pointer tap on the old buttons inside the guard", () => {
    expect(retap()).toBe(true);
    expect(retap({ now: replacedAt })).toBe(true);
    expect(retap({ now: after(STATUS_RETAP_GUARD_MS - 1) })).toBe(true);
    expect(retap({ tap: { x: 266, y: 0 } })).toBe(true);
    expect(retap({ tap: { x: 378, y: 48 } })).toBe(true);
  });

  it("lets a tap through once the guard has passed, or when the clock ran backwards", () => {
    expect(retap({ now: after(STATUS_RETAP_GUARD_MS) })).toBe(false);
    expect(retap({ now: after(-1) })).toBe(false);
  });

  it("lets a tap through anywhere else on the row", () => {
    expect(retap({ tap: { x: 120, y: 24 } })).toBe(false);
    expect(retap({ tap: { x: 379, y: 24 } })).toBe(false);
    expect(retap({ tap: { x: 288, y: 49 } })).toBe(false);
  });

  it("never holds a keyboard toggle, a mark made elsewhere, or a mark still saving", () => {
    expect(retap({ fromPointer: false })).toBe(false);
    expect(retap({ area: null })).toBe(false);
    expect(retap({ replacedAt: null })).toBe(false);
  });
});
