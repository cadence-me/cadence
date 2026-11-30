// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TimelineOccurrenceView } from "@cadence/core/types/timeline";
import {
  OccurrenceMarkDetailsProvider,
  useOccurrenceMarkDetailParts,
  type JustMarked,
  type OccurrenceMarkDetailActions,
} from "@/components/timeline/OccurrenceMarkDetails";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function Probe({ occurrence, justMarked }: Readonly<{ occurrence: TimelineOccurrenceView; justMarked: JustMarked | null }>) {
  const parts = useOccurrenceMarkDetailParts({ occurrence, justMarked, toneClass: "text-foreground" });
  return <div>{parts.inline}{parts.below}</div>;
}

function makeOccurrence(overrides: Partial<TimelineOccurrenceView> = {}): TimelineOccurrenceView {
  return {
    id: "occ-mask",
    behaviorId: "beh-mask",
    title: "Red light mask",
    scheduledFor: "2026-11-20T03:30:00Z", // 10:30 PM EST on 2026-11-19
    scheduledTimeLabel: "10:30 PM",
    scheduleKind: "exact",
    localDate: "2026-11-19",
    status: "completed",
    statusMarkedAt: "2026-11-19T13:30:00Z", // 8:30 AM EST
    statusLabel: "Completed",
    statusDetail: "",
    expandedStatusActionLabel: "Change status",
    visualTone: "completed",
    isVisibleInNeedsDecision: false,
    canShowDecisionActionsWhenUnresolved: true,
    showDecisionActions: false,
    showCollapsedStatusLabel: true,
    description: "",
    categoryName: "",
    scheduleSummary: "Daily",
    note: "",
    timeTracking: { recordedSeconds: 0, runningStartedAt: null },
    canStartTimeTracking: false,
    ...overrides,
  };
}

function button(name: string): HTMLButtonElement {
  const match = [...host.querySelectorAll("button")].find((element) => element.textContent === name);
  if (!match) throw new Error(`No ${name} button in: ${host.textContent}`);
  return match;
}

describe("OccurrenceMarkDetails early prompt and Just now persistence", () => {
  it("shows 'Done early? Just now · Other time' for an early completion and persists Just now", async () => {
    const doneAt = vi.fn().mockResolvedValue({ status: "saved" as const });
    const actions: OccurrenceMarkDetailActions = { doneAt, notDoneReason: vi.fn() };
    const occurrence = makeOccurrence();
    const justMarked: JustMarked = { status: "completed", at: "2026-11-19T13:30:01Z" };

    await act(async () => {
      root.render(
        <OccurrenceMarkDetailsProvider actions={actions} timezone="America/New_York">
          <Probe occurrence={occurrence} justMarked={justMarked} />
        </OccurrenceMarkDetailsProvider>,
      );
    });

    expect(host.textContent).toContain("Done early?");
    expect(host.textContent).toContain("Just now");
    expect(host.textContent).toContain("Other time");
    expect(host.textContent).not.toContain("Done at 10:30 PM");

    await act(async () => { button("Just now").click(); });
    expect(doneAt).toHaveBeenCalledWith({ occurrenceId: "occ-mask", doneAt: "just_now" });
    expect(host.textContent).toContain("Saved as done at 8:30 AM.");
  });

  it("also persists Just now on a late completion instead of silently dismissing", async () => {
    const doneAt = vi.fn().mockResolvedValue({ status: "saved" as const });
    const actions: OccurrenceMarkDetailActions = { doneAt, notDoneReason: vi.fn() };
    const occurrence = makeOccurrence({
      scheduledFor: "2026-11-19T12:00:00Z", // 7:00 AM EST
      scheduledTimeLabel: "7:00 AM",
      statusMarkedAt: "2026-11-19T18:15:00Z", // 1:15 PM EST
    });
    const justMarked: JustMarked = { status: "completed", at: "2026-11-19T18:15:01Z" };

    await act(async () => {
      root.render(
        <OccurrenceMarkDetailsProvider actions={actions} timezone="America/New_York">
          <Probe occurrence={occurrence} justMarked={justMarked} />
        </OccurrenceMarkDetailsProvider>,
      );
    });

    expect(host.textContent).toContain("Done at 7:00 AM");
    await act(async () => { button("Just now").click(); });
    expect(doneAt).toHaveBeenCalledWith({ occurrenceId: "occ-mask", doneAt: "just_now" });
    expect(host.textContent).toContain("Saved as done at 1:15 PM.");
  });
});
