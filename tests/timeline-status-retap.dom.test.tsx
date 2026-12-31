// @vitest-environment jsdom
// Ticket 446: a second tap where the status buttons were, just after a mark saves, must not
// open the row.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RefreshProvider } from "@cadence/ui/runtime";

import { OccurrenceRow } from "@/components/timeline/OccurrenceRow";
import { STATUS_RETAP_GUARD_MS } from "@/lib/resolvers/timeline-optimistic-status.resolver";
import type { OccurrenceFormAction, TimeTrackingFormAction, TimelineOccurrenceView } from "@/lib/types/timeline";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const markCompleted: OccurrenceFormAction = async (_state, formData) => ({
  status: "success", message: "", nextStatus: formData.get("status") as "completed",
});
const idleNote: OccurrenceFormAction = async (state) => state;
const idleTime: TimeTrackingFormAction = async (state) => state;

// A phone-width row: 390 by 48, with the status buttons in its right 112 pixels.
const ROW = { left: 0, top: 200, right: 390, bottom: 248 };
const ACTIONS = { left: 266, top: 200, right: 378, bottom: 248 };
const NOW = new Date("2026-12-31T15:00:00Z");

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = this.dataset.statusRegion === "actions" ? ACTIONS : ROW;
    return { ...box, width: box.right - box.left, height: box.bottom - box.top, x: box.left, y: box.top, toJSON() {} } as DOMRect;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function renderRowAndMarkCompleted() {
  await act(async () => root.render(
    <RefreshProvider onRefresh={() => undefined}>
      <OccurrenceRow
        occurrence={unresolvedOccurrence()}
        statusAction={markCompleted}
        noteAction={idleNote}
        startTimeTrackingAction={idleTime}
        stopTimeTrackingAction={idleTime}
        resetTimeTrackingAction={idleTime}
        statusIconsOnly
      />
    </RefreshProvider>,
  ));
  const completed = container.querySelector<HTMLButtonElement>('[data-status-region="actions"] form:has(input[name="status"][value="completed"]) button')!;
  await act(async () => { completed.click(); });
  await act(async () => { await Promise.resolve(); });
  expect(container.querySelector('[data-status-region="actions"]')).toBeNull();
  expect(container.querySelector('[data-status-region="label"]')?.textContent).toBe("Completed");
}

async function tapSummary(point: Readonly<{ x: number; y: number }>, detail = 1) {
  const summary = container.querySelector("summary")!;
  await act(async () => {
    summary.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, clientX: point.x, clientY: point.y, detail }));
  });
}

const isOpen = () => container.querySelector("details")!.open;
const WHERE_COMPLETED_WAS = { x: 288, y: 224 };

describe("Timeline row re-tap after a mark (Ticket 446)", () => {
  it("keeps the row closed when the spot the status buttons held is tapped again", async () => {
    await renderRowAndMarkCompleted();
    vi.setSystemTime(NOW.getTime() + 1_800);
    await tapSummary(WHERE_COMPLETED_WAS);
    expect(isOpen()).toBe(false);
  });

  it("still opens the row from its title, at once", async () => {
    await renderRowAndMarkCompleted();
    await tapSummary({ x: 120, y: 224 });
    expect(isOpen()).toBe(true);
  });

  it("opens the row from the same spot once the guard has passed", async () => {
    await renderRowAndMarkCompleted();
    vi.setSystemTime(NOW.getTime() + STATUS_RETAP_GUARD_MS);
    await tapSummary(WHERE_COMPLETED_WAS);
    expect(isOpen()).toBe(true);
  });

  it("never holds back a keyboard toggle", async () => {
    await renderRowAndMarkCompleted();
    await tapSummary(WHERE_COMPLETED_WAS, 0);
    expect(isOpen()).toBe(true);
  });
});

function unresolvedOccurrence(): TimelineOccurrenceView {
  return {
    id: "occ-1",
    behaviorId: "behavior-1",
    title: "Take vitamins",
    scheduledFor: "2026-12-31T13:00:00Z",
    scheduledTimeLabel: "8:00 AM",
    localDate: "2026-12-31",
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
    categoryName: "Health",
    scheduleSummary: "Daily",
    note: "",
    timeTracking: { recordedSeconds: 0, runningStartedAt: null },
    canStartTimeTracking: true,
  };
}
