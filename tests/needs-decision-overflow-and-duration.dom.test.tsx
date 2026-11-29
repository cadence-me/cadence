// @vitest-environment jsdom
import fs from "node:fs";
import path from "node:path";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RefreshProvider } from "@cadence/ui/runtime";

import { Timeline } from "@/components/timeline/Timeline";
import { TimelineGroup } from "@/components/timeline/TimelineGroup";
import { OccurrenceRow } from "@/components/timeline/OccurrenceRow";
import { DayNoteControl } from "@/components/timeline/DayNoteControl";
import { TimelineScreen } from "@/apps/desktop/src/timeline-screen";
import { listBehaviorAdvisorEstimates, type AppSupabaseClient } from "@/lib/db/behaviors.repo";
import type {
  DefaultDurationFormAction,
  OccurrenceFormAction,
  TimeTrackingFormAction,
  TimelineOccurrenceView,
  TimelineView,
} from "@/lib/types/timeline";

vi.mock("next/navigation", () => ({
  useRouter: () => ({
    refresh: vi.fn(),
  }),
}));

const idleOccurrence: OccurrenceFormAction = async (state) => state;
const idleTime: TimeTrackingFormAction = async (state) => state;
const saveDuration: DefaultDurationFormAction = async () => ({
  status: "success",
  message: "Default duration saved.",
  minutes: 30,
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const isSection = this.tagName === "SECTION";
    const top = isSection ? 0 : 60;
    const height = isSection ? 260 : 48;
    return { top, bottom: top + height, left: 0, right: 390, width: 390, height, x: 0, y: top, toJSON() {} } as DOMRect;
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeOccurrence(overrides: Partial<TimelineOccurrenceView> = {}): TimelineOccurrenceView {
  return {
    id: "occ-1",
    behaviorId: "behavior-read",
    title: "Read Book",
    scheduledFor: "2026-11-26T00:00:00Z",
    scheduledTimeLabel: "Evening",
    localDate: "2026-11-25",
    status: "unresolved",
    statusMarkedAt: null,
    statusLabel: "Unresolved",
    statusDetail: "Awaiting decision",
    expandedStatusActionLabel: "Change status",
    visualTone: "needs_decision",
    isVisibleInNeedsDecision: true,
    canShowDecisionActionsWhenUnresolved: true,
    showDecisionActions: true,
    showCollapsedStatusLabel: false,
    description: "Read a book for at least 30 minutes.",
    categoryName: "Other",
    scheduleSummary: "Daily",
    note: "",
    timeTracking: { recordedSeconds: 0, runningStartedAt: null },
    canStartTimeTracking: true,
    ...overrides,
  };
}

function makeTimeline(): TimelineView {
  const readBook = makeOccurrence();
  const subStep = makeOccurrence({
    id: "occ-sub",
    behaviorId: "behavior-sub",
    title: "Stretch calves",
    parentBehaviorId: "behavior-routine",
    parentTitle: "Evening routine",
    subBehaviorSortOrder: 0,
  });

  return {
    timezone: "America/New_York",
    todayLocalDate: "2026-11-26",
    visibleFutureDays: 7,
    maxFutureDays: 30,
    nextFutureDays: null,
    dayNotes: {
      "2026-11-25":
        "Today I worked with Tommi from The Hoxton in Williamsburg, which meant a very long day note that must truncate cleanly on narrow mobile viewports.",
    },
    durationEstimates: {
      "behavior-read": {
        kind: "known",
        seconds: 1800,
        durationLabel: "30m 0s",
        sampleCount: 0,
        lookbackDays: null,
        provenance: "description_estimate",
      },
      "behavior-sub": {
        kind: "known",
        seconds: 600,
        durationLabel: "10m 0s",
        sampleCount: 4,
        lookbackDays: null,
        provenance: "completed_stopped_occurrence_mean",
      },
    },
    needsDecision: {
      title: "Needs decision",
      emptyMessage: "No prior unresolved occurrences.",
      occurrenceCount: 2,
      daySections: [
        {
          key: "needs-2026-11-25",
          kind: "needs_decision_day",
          localDate: "2026-11-25",
          label: "Wednesday, November 25",
          relativeLabel: "Prior unresolved",
          emptyMessage: "No behaviors on this day",
          occurrences: [readBook, subStep],
          unresolvedOccurrenceCount: 2,
          occurrenceGroups: [
            {
              key: "group-read",
              behaviorId: readBook.behaviorId,
              title: readBook.title,
              occurrences: [readBook],
              isGroupedStack: false,
            },
          ],
          parentGroups: [
            {
              key: "parent-routine",
              parentBehaviorId: "behavior-routine",
              title: "Evening routine",
              localDate: "2026-11-25",
              scheduledFor: subStep.scheduledFor,
              scheduledTimeLabel: "Evening",
              children: [subStep],
              rollup: {
                status: "unresolved",
                statusLabel: "Unresolved",
                completedCount: 0,
                notCompletedCount: 0,
                unresolvedCount: 1,
                resolvedCount: 0,
                totalCount: 1,
                progressLabel: "0/1",
              },
              visualTone: "needs_decision",
              showDecisionActions: true,
              isVisibleInNeedsDecision: true,
            },
          ],
          rows: [
            {
              kind: "behavior",
              key: "group-read",
              group: {
                key: "group-read",
                behaviorId: readBook.behaviorId,
                title: readBook.title,
                occurrences: [readBook],
                isGroupedStack: false,
              },
            },
            {
              kind: "parent",
              key: "parent-routine",
              group: {
                key: "parent-routine",
                parentBehaviorId: "behavior-routine",
                title: "Evening routine",
                localDate: "2026-11-25",
                scheduledFor: subStep.scheduledFor,
                scheduledTimeLabel: "Evening",
                children: [subStep],
                rollup: {
                  status: "unresolved",
                  statusLabel: "Unresolved",
                  completedCount: 0,
                  notCompletedCount: 0,
                  unresolvedCount: 1,
                  resolvedCount: 0,
                  totalCount: 1,
                  progressLabel: "0/1",
                },
                visualTone: "needs_decision",
                showDecisionActions: true,
                isVisibleInNeedsDecision: true,
              },
            },
          ],
        },
      ],
    },
    daySections: [
      {
        key: "day-2026-11-26",
        kind: "today",
        localDate: "2026-11-26",
        label: "Thursday, November 26",
        relativeLabel: "Today",
        emptyMessage: "No behaviors on this day",
        occurrences: [],
        unresolvedOccurrenceCount: 0,
        occurrenceGroups: [],
        parentGroups: [],
        rows: [],
      },
    ],
  };
}

describe("Needs decision horizontal containment and Duration parity", () => {
  it("constrains grid tracks and prevents horizontal overflow in the Needs decision dialog on web and desktop", async () => {
    const timeline = makeTimeline();

    await act(async () =>
      root.render(
        <RefreshProvider onRefresh={() => {}}>
          <Timeline
            timeline={timeline}
            statusAction={idleOccurrence}
            noteAction={idleOccurrence}
            startTimeTrackingAction={idleTime}
            stopTimeTrackingAction={idleTime}
            resetTimeTrackingAction={idleTime}
            dayNoteAction={idleOccurrence}
            defaultDurationAction={saveDuration}
          />
        </RefreshProvider>,
      ),
    );

    const openButton = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    await act(async () => openButton.click());

    const dialog = container.querySelector<HTMLElement>("[data-needs-decision-dialog]");
    expect(dialog).not.toBeNull();
    expect(dialog?.className).toContain("min-w-0");
    expect(dialog?.parentElement?.className).toContain("grid-cols-1");

    const scrollArea = dialog?.querySelector<HTMLElement>(".overflow-y-auto");
    expect(scrollArea?.className).toContain("overflow-x-hidden");

    const dayList = scrollArea?.firstElementChild as HTMLElement | null;
    expect(dayList?.className).toContain("grid-cols-1");

    const daySection = dialog?.querySelector<HTMLElement>(
      'section[aria-labelledby="needs-2026-11-25-title"]',
    );
    expect(daySection?.className).toContain("min-w-0");

    // Duration estimates and inline editor are rendered inside Needs decision rows.
    const readRow = dialog?.querySelector<HTMLElement>('article[data-occurrence-id="occ-1"]');
    expect(readRow?.querySelector('[aria-label="Duration"]')?.textContent).toContain(
      "About 30m 0s · Estimated from description",
    );
    expect(readRow?.textContent).toContain("Set intended duration");

    // Expand the routine inside Needs decision and verify child rows also render Duration.
    const routineToggle = dialog!.querySelector<HTMLButtonElement>(
      "[data-parent-slot-key] button[aria-expanded]",
    )!;
    await act(async () => routineToggle.click());
    const subRow = dialog?.querySelector<HTMLElement>('article[data-occurrence-id="occ-sub"]');
    expect(subRow?.querySelector('[aria-label="Duration"]')?.textContent).toContain(
      "Usually 10m 0s · Based on 4 tracked completions",
    );
  });

  it("renders duration estimates and inline duration action inside desktop TimelineScreen Needs decision", async () => {
    const timeline = makeTimeline();

    await act(async () =>
      root.render(
        <TimelineScreen
          timeline={timeline}
          statusAction={idleOccurrence}
          noteAction={idleOccurrence}
          startTimeTrackingAction={idleTime}
          stopTimeTrackingAction={idleTime}
          resetTimeTrackingAction={idleTime}
          dayNoteAction={idleOccurrence}
          defaultDurationAction={saveDuration}
          onRefresh={() => {}}
          onShowMore={() => {}}
        />,
      ),
    );

    const openButton = container.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="dialog"]',
    )!;
    await act(async () => openButton.click());

    const dialog = container.querySelector<HTMLElement>("[data-needs-decision-dialog]");
    const readRow = dialog?.querySelector<HTMLElement>('article[data-occurrence-id="occ-1"]');
    expect(readRow?.querySelector('[aria-label="Duration"]')?.textContent).toContain(
      "About 30m 0s · Estimated from description",
    );
    expect(readRow?.textContent).toContain("Set intended duration");
  });

  it("keeps DayNoteControl label on one line and constrains summary width", async () => {
    await act(async () =>
      root.render(
        <RefreshProvider onRefresh={() => {}}>
          <DayNoteControl
            localDate="2026-11-25"
            dayLabel="Wednesday, November 25"
            note="Today I worked with Tommi from The Hoxton in Williamsburg, which meant a long note."
            action={idleOccurrence}
          />
        </RefreshProvider>,
      ),
    );

    const details = container.querySelector<HTMLElement>("details.day-note")!;
    const summary = details.querySelector<HTMLElement>("summary")!;
    const spans = [...summary.querySelectorAll("span")];
    expect(details.className).toContain("min-w-0");
    expect(details.className).toContain("max-w-full");
    expect(summary.className).toContain("flex");
    expect(summary.className).toContain("max-w-full");
    expect(summary.className).toContain("min-w-0");
    expect(spans[0]?.className).toContain("shrink-0");
    expect(spans[0]?.className).toContain("whitespace-nowrap");
    expect(spans[1]?.className).toContain("truncate");
  });

  it("respects statusIconsOnly summary padding on OccurrenceRow and includes mobile icon-only CSS for Needs decision", async () => {
    await act(async () =>
      root.render(
        <RefreshProvider onRefresh={() => {}}>
          <OccurrenceRow
            occurrence={makeOccurrence()}
            statusAction={idleOccurrence}
            noteAction={idleOccurrence}
            startTimeTrackingAction={idleTime}
            stopTimeTrackingAction={idleTime}
            resetTimeTrackingAction={idleTime}
            statusIconsOnly
          />
        </RefreshProvider>,
      ),
    );

    const summary = container.querySelector<HTMLElement>("summary")!;
    expect(summary.className).toContain("pr-28");
    expect(summary.className).not.toContain("pr-56");

    const globalsCss = fs.readFileSync(
      path.join(process.cwd(), "app/globals.css"),
      "utf8",
    );
    expect(globalsCss).toContain("[data-needs-decision-dialog]");
    expect(globalsCss).toContain(".timeline-occurrence-row:not([data-parent-marks])");
    expect(globalsCss).toContain("padding-right: 7rem;");
  });

  it("shows unknown duration fallback in TimelineGroup when durationEstimates map is provided without an entry", async () => {
    const timeline = makeTimeline();
    const section = timeline.needsDecision.daySections[0]!;

    await act(async () =>
      root.render(
        <RefreshProvider onRefresh={() => {}}>
          <TimelineGroup
            section={section}
            variant="needsDecisionDialog"
            statusAction={idleOccurrence}
            noteAction={idleOccurrence}
            startTimeTrackingAction={idleTime}
            stopTimeTrackingAction={idleTime}
            resetTimeTrackingAction={idleTime}
            durationEstimates={{}}
            defaultDurationAction={saveDuration}
          />
        </RefreshProvider>,
      ),
    );

    const readRow = container.querySelector<HTMLElement>('article[data-occurrence-id="occ-1"]');
    expect(readRow?.querySelector('[aria-label="Duration"]')?.textContent).toContain(
      "No duration yet — track time below or set an intended duration.",
    );
  });

  it("batches listBehaviorAdvisorEstimates queries to avoid URL length limits for large accounts", async () => {
    const batches: string[][] = [];
    const supabase = {
      from: () => ({
        select: () => ({
          eq: () => ({
            in: (_column: string, values: string[]) => {
              batches.push(values);
              return Promise.resolve({
                data: values.slice(0, 1).map((behavior_id) => ({
                  behavior_id,
                  input_hash: "hash",
                  duration_minutes: 15,
                })),
                error: null,
              });
            },
          }),
        }),
      }),
    } as unknown as AppSupabaseClient;

    const ids = Array.from({ length: 225 }, (_, i) => `behavior-${i}`);
    const rows = await listBehaviorAdvisorEstimates(supabase, "user-1", ids);

    expect(batches).toHaveLength(3);
    expect(batches.map((batch) => batch.length)).toEqual([100, 100, 25]);
    expect(rows).toHaveLength(3);
  });
});
