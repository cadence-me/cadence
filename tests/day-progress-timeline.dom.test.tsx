// @vitest-environment jsdom
import { act, type ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RefreshProvider } from "@cadence/ui/runtime";
import { DayProgressBench } from "@/app/design-system/DayProgressBench";

import { eventTimeLabel } from "@/components/timeline/ExternalEventDetails";
import { validateExternalEventSnapshot } from "@cadence/core/services/external-event-validation";
import snapshotFixture from "./fixtures/external-event-snapshot.valid.json";
import { DayProgressTimeline } from "@/components/timeline/DayProgressTimeline";
import { travelBenchEvidence } from "@/app/design-system/TravelBench";
import { resolveTravelEvidence, resolveTravelPlan } from "@cadence/core/resolvers/travel.resolver";
import type { TimelineView } from "@/lib/types/timeline";
import { leaveReminderTripDigest } from "@cadence/core/services/leave-reminder-plan";
import { useBriefTravel } from "@/lib/ui/brief-travel";
import type { TravelResolvedLegEvidence } from "@cadence/core/types/travel";
import type { BehaviorDurationEstimate } from "@cadence/core/types/day-progress";
import { createDomMount, installDomStubs, type DomMount } from "./helpers/dom-test-harness";

const action = vi.fn(async () => ({ status: "idle" as const, message: "" }));
let mounted: DomMount;
let container: HTMLDivElement;
let restoreStubs: () => void;
let hidden = false;
let observers: (() => void)[];
type TimelineProps = ReturnType<typeof props>;
type TimelineContext = Partial<ComponentProps<typeof DayProgressTimeline>["context"]>;

/** Renders the Timeline with `input`, merging `context` into its context and spreading `extra` props. */
const draw = (input: TimelineProps = props(), context: TimelineContext = {}, extra: Partial<ComponentProps<typeof DayProgressTimeline>> = {},
  onRefresh = () => {}) => mounted.render(<RefreshProvider onRefresh={onRefresh}>
  <DayProgressTimeline {...input} {...extra} context={{ ...input.context, ...context }} /></RefreshProvider>);
const dialog = () => container.querySelector("dialog");
const pressEscape = () => act(() => window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
function button(label: string, scope: ParentNode = container) {
  const found = [...scope.querySelectorAll<HTMLButtonElement>("button")].find((element) =>
    element.getAttribute("aria-label") === label || element.textContent?.trim() === label);
  if (!found) throw new Error(`Missing button: ${label}`);
  return found;
}

describe("DayProgressTimeline", () => {
beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-16T14:00:00Z"));
  observers = [];
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { observers.push(callback); } observe() {} disconnect() {} });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const section = this.closest("section");
    const sectionTop = section ? 0 : 0;
    const isSection = this === section;
    const isTime = this.tagName === "TIME";
    const top = isSection ? sectionTop : isTime ? sectionTop + 96 : sectionTop + 60;
    const height = isSection ? 260 : isTime ? 20 : 48;
    return { top, bottom: top + height, left: 160, right: 760, width: isTime ? 64 : 600, height, x: 160, y: top, toJSON() {} };
  });
  restoreStubs = installDomStubs({ dialog: true });
  mounted = createDomMount();
  container = mounted.container;
  await draw();
  await act(async () => { observers.forEach((callback) => callback()); await Promise.resolve(); });
});

afterEach(async () => {
  await mounted.unmount();
  restoreStubs();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  hidden = false;
});

  it.each([
    ["home", "Home"], ["anywhere", "Anywhere"], [undefined, "Not set"], ["place", "Studio"],
  ] as const)("shows the saved Where and opens that Behavior from a %s row", async (whereKind, label) => {
    const input = props();
    const section = input.timeline.daySections[0]!;
    section.occurrences = [{ ...section.occurrences[0]!, whereKind, placeText: whereKind === "place" ? "Studio" : undefined }];
    const openBehavior = vi.fn();
    await draw(input, { events: [], openBehavior });
    await act(() => container.querySelector<HTMLElement>('article[data-occurrence-id="occurrence-1"] summary')!.click());
    const change = button("Change Where");
    expect(change.parentElement?.textContent).toContain(label);
    await act(() => change.click());
    expect(openBehavior).toHaveBeenCalledWith("behavior-1");
    expect(container.querySelector('[aria-label="Travel timing"]')).toBeNull();
  });

  it("links a web sub-behavior to its own Where field without requiring an estimate", async () => {
    const input = props();
    const section = input.timeline.daySections[0]!;
    const id = "00000000-0000-4000-8000-000000000001";
    section.occurrences = [{ ...section.occurrences[0]!, behaviorId: id, parentBehaviorId: "parent", whereKind: "home" }];
    await mounted.render(<RefreshProvider onRefresh={() => {}}><DayProgressTimeline {...input} context={undefined} /></RefreshProvider>);
    await act(() => container.querySelector<HTMLElement>('article[data-occurrence-id="occurrence-1"] summary')!.click());
    expect(container.querySelector('a[aria-label="Change Where"]')?.getAttribute("href")).toBe(`/behaviors?edit=${id}&field=where`);
  });

  it("shows Home and the trip home together on the expanded Behavior", async () => {
    const input = props();
    const section = input.timeline.daySections[0]!;
    section.occurrences = [{ ...section.occurrences[0]!, whereKind: "home" }];
    const routed = travelBenchEvidence("occurrence-1", true);
    const outward = routed.legs[0]!;
    const travel = { ...routed, legs: [{ ...outward, leg: { ...outward.leg,
      provenance: { ...outward.leg.provenance, originSource: "device" as const, destinationSource: "saved_base" as const } } }] };
    await draw(input, { events: [], travel, openBehavior: vi.fn() });
    await act(() => container.querySelector<HTMLElement>('article[data-occurrence-id="occurrence-1"] summary')!.click());
    expect(button("Change Where").parentElement?.textContent).toContain("Home");
    expect(container.querySelector('[aria-label="Travel timing"]')?.textContent).toContain("Head home Nov 1, 1:30 PM");
  });

  it("shows travel timing when a located Behavior expands without Calendar events", async () => {
    const input = props();
    await draw(input, { events: [], travel: travelBenchEvidence("occurrence-1", true) });
    const toggle = container.querySelector<HTMLElement>('article[data-occurrence-id="occurrence-1"] summary');
    expect(toggle).not.toBeNull();
    await act(() => toggle!.click());
    const timing = container.querySelector('[aria-label="Travel timing"]');
    // Ticket 261: plain lines from the departure model, with no internal terms.
    expect(timing?.textContent).toContain("Leave by Nov 1, 1:30 PM · walking, arrive Nov 1, 2:20 PM.");
    expect(timing?.textContent).toContain("Head home Nov 1, 4:40 PM · walking, home by Nov 1, 6:20 PM.");
    expect(timing?.textContent).toContain("Free again Nov 1, 6:30 PM.");
    expect(timing?.textContent).toContain("Google Maps · checked Nov 1, 8:00 AM.");
    for (const internal of ["Outbound", "Return home", "Origin:", "Available again", "Estimates depend on"]) expect(timing?.textContent).not.toContain(internal);
  });
  it("offers Directions in a located Behavior row, from its own place text, after the estimate expires (Ticket 271)", async () => {
    const input = props();
    const occurrence = input.timeline.daySections[0]!.occurrences[0]!;
    input.timeline.daySections[0]!.occurrences = [{ ...occurrence, placeText: "Riverside track" }];
    const routed = travelBenchEvidence("occurrence-1", true);
    // The fixture's estimates expired at 13:05Z; the clock reads 14:00Z.
    const evidence = { ...routed, legs: routed.legs.map((item) => ({ ...item, leg: { ...item.leg,
      provenance: { ...item.leg.provenance, destinationSource: item.leg.destinationCommitmentRef === "occurrence-1" ? "behavior" as const : item.leg.provenance.destinationSource } } })) };
    const drawRouted = () => draw(input, { events: [], travel: evidence, travelMode: "transit", navigationPreference: "google_maps" });
    await drawRouted();
    await act(() => container.querySelector<HTMLElement>('article[data-occurrence-id="occurrence-1"] summary')!.click());
    const link = container.querySelector<HTMLAnchorElement>('article[data-occurrence-id="occurrence-1"] [data-travel-navigation]')!;
    expect(link.textContent).toBe("Directions in Google Maps");
    expect(new URL(link.href).searchParams.get("destination")).toBe("Riverside track");
    // The place was routed walking although usual travel is transit: Directions follows the route.
    expect(new URL(link.href).searchParams.get("travelmode")).toBe("walking");

    // No place text, no link: the row never builds one from route content.
    input.timeline.daySections[0]!.occurrences = [occurrence];
    await drawRouted();
    expect(container.querySelector('[aria-label="Travel timing"]')).not.toBeNull();
    expect(container.querySelector('article[data-occurrence-id="occurrence-1"] [data-travel-navigation]')).toBeNull();
  });
  it("withdraws omitted-stop guidance and offers manual refresh after clearing a decision", async () => {
    const input = props();
    const evidence = { ...travelBenchEvidence("occurrence-1", true),
      behaviorSources: [{ ref: "occurrence-1", behaviorId: "behavior-1", unresolved: false }] };
    const refresh = vi.fn();
    await draw(input, { events: [], travel: evidence, travelStatus: {
      view: { accountId: "owner", evidence, mode: "walking", navigationPreference: "google_maps", settingsRevision: "one", expiresAt: null },
      message: null, stale: false, pending: false, observedAt: "2026-09-16T14:00:00Z", resumesAt: null, refresh } });
    expect(container.textContent).toContain("Travel changed. Refresh travel to update estimates.");
    const toggle = container.querySelector<HTMLElement>('article[data-occurrence-id="occurrence-1"] summary');
    await act(() => toggle!.click());
    expect(container.querySelector('[aria-label="Travel timing"]')).toBeNull();
    expect(refresh).not.toHaveBeenCalled();
    await act(() => button("Refresh travel").click());
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("shows nothing new on the row or drawer after a stop is resolved (Ticket 265)", async () => {
    const input = props();
    const section = input.timeline.daySections[0]!;
    const first = section.occurrences[0]!;
    section.occurrences = [{ ...first, status: "completed", statusLabel: "Completed" }, { ...first, id: "occurrence-2", title: "Lunch", status: "unresolved" }];
    section.occurrenceGroups = section.occurrences.map((occurrence) => ({ key: occurrence.id, behaviorId: occurrence.behaviorId, title: occurrence.title, occurrences: [], isGroupedStack: false }));
    input.context.events[0]!.id = "event-later";
    const point = (latitude: number) => ({ kind: "coordinates" as const, latitude, longitude: 0 });
    const stop = (ref: string, startAt: string, endAt: string, latitude: number) => ({ ref, revision: "1", kind: "calendar" as const, attendance: "physical" as const, startAt, endAt, mode: null,
      endpoint: { ref, point: point(latitude), source: "calendar" as const, sourceRevision: "1" } });
    const buffers = { arrivalSeconds: 600, exitSeconds: 600, settlingSeconds: 600 };
    const now = "2026-09-16T14:00:00Z";
    const plan = resolveTravelPlan({ journeyRef: "day", journeyRevision: "1", grantRevision: "1", now, defaultMode: "walking", predictedOrigin: null, device: null, corrections: [], buffers,
      base: { ref: "home", point: point(1), source: "saved_base", sourceRevision: "1" },
      commitments: [stop("occurrence-1", "2026-09-16T15:00:00Z", "2026-09-16T15:30:00Z", 2), stop("occurrence-2", "2026-09-16T16:30:00Z", "2026-09-16T17:00:00Z", 3), stop("event-later", "2026-09-16T18:30:00Z", "2026-09-16T19:00:00Z", 4)] });
    const evidence = resolveTravelEvidence({ plan, buffers, now, collisionCandidates: [], expectedJourneyRevision: "1", expectedGrantRevision: "1", modelProjection: "disabled",
      results: plan.legs.map((leg) => {
        const departureAt = leg.request.timing.kind === "depart_at" ? leg.request.timing.at : new Date(Date.parse(leg.request.timing.at) - 1_200_000).toISOString().replace(".000Z", "Z");
        return { legId: leg.id, provenance: leg.provenance, estimate: { durationSeconds: 1200, departureAt, arrivalAt: new Date(Date.parse(departureAt) + 1_200_000).toISOString().replace(".000Z", "Z"), warnings: [], fallback: false, attribution: "Google Maps", observedAt: now, expiresAt: "2026-09-16T23:00:00Z" } };
      }) });
    expect(evidence.legs.filter(({ leg }) => leg.originCommitmentRef === "occurrence-1")).toHaveLength(1);
    await draw(input, { travel: evidence });

    const summary = (id: string) => container.querySelector<HTMLElement>(`article[data-occurrence-id="${id}"] summary`)!;
    await act(() => summary("occurrence-1").click());
    expect(container.querySelector('article[data-occurrence-id="occurrence-1"] [aria-label="Travel timing"]')).toBeNull();

    await act(() => summary("occurrence-2").click());
    const later = container.querySelector('article[data-occurrence-id="occurrence-2"] [aria-label="Travel timing"]');
    // The trip leaving this row names where it goes. The fixture's later stop is an all-day event,
    // which is never a stop, so the plain fallback names it.
    expect(later?.textContent).toContain("Leave by 2:00 PM for your next stop · walking, arrive 2:20 PM.");
    expect(later?.textContent).not.toContain("timing unavailable");
    expect(container.textContent).not.toContain("timing unavailable");

    await act(() => button("All day: Design offsite").click());
    await act(() => button("View details: Design offsite").click());
    const drawer = dialog();
    expect(drawer?.textContent).toContain("Head home");
    expect(drawer?.textContent).not.toContain("timing unavailable");
  });

  it("names untitled events in accessible previews and details", async () => {
    const input = props();
    input.context.events[0]!.title = "";
    await draw(input);
    await act(() => button("All day: Untitled event").click());
    await act(() => button("View details: Untitled event").click());
    expect(container.querySelector("#calendar-details-title")?.textContent).toBe("Untitled event");
  });

  it("distinguishes repeated DST clock times and exposes duration context without duplicate unknown text", () => {
    const event = validateExternalEventSnapshot(snapshotFixture).events[0]!;
    expect(eventTimeLabel(event, "America/New_York")).toBe("1:30 AM EDT–1:30 AM EST");
    expect(container.textContent).toContain("No duration yet — track time below or set an intended duration.");
    expect(container.textContent).not.toContain("Duration unknown");
  });

  it("shows AI description duration estimates and opens the inline intended duration form", async () => {
    const input = props();
    const saveDuration = vi.fn(async () => ({ status: "success" as const, message: "Intended duration saved.", minutes: 25 }));
    await draw(input, { durationEstimates: { "behavior-1": {
      kind: "known", seconds: 1200, durationLabel: "20m 0s", sampleCount: 0, lookbackDays: null, provenance: "description_estimate",
    } } }, { defaultDurationAction: saveDuration });
    expect(container.textContent).toContain("About 20m 0s · Estimated from description");
    const setDefaultButton = [...container.querySelectorAll("button")].find((item) => item.textContent === "Set intended duration");
    expect(setDefaultButton).toBeDefined();
    await act(() => setDefaultButton!.click());
    const minutesInput = container.querySelector<HTMLInputElement>('input[name="default_duration_minutes"]');
    expect(minutesInput).not.toBeNull();
    expect(minutesInput?.value).toBe("20");
  });

  it("shows the intended duration beside the tracked figure and offers no action once 3 tracked completions decide (Ticket 366)", async () => {
    const input = props();
    const saveDuration = vi.fn(async () => ({ status: "success" as const, message: "Intended duration saved.", minutes: 25 }));
    const tracked = { kind: "known" as const, seconds: 1320, durationLabel: "22m 0s", lookbackDays: null, provenance: "completed_stopped_occurrence_mean" as const };
    const render = (estimate: BehaviorDurationEstimate) => draw(input, { durationEstimates: { "behavior-1": estimate } }, { defaultDurationAction: saveDuration });
    const durationButton = () => [...container.querySelectorAll("button")]
      .find((item) => item.textContent === "Set intended duration" || item.textContent === "Change");

    await render({ ...tracked, sampleCount: 10, intendedSeconds: 1800 });
    expect(container.textContent).toContain("Usually 22m 0s · Based on 10 tracked completions · Intended 30m 0s");
    expect(durationButton()).toBeUndefined();

    await render({ ...tracked, sampleCount: 2 });
    expect(container.textContent).toContain("Usually 22m 0s · Based on 2 tracked completions");
    expect(container.textContent).not.toContain("· Intended");
    expect(durationButton()?.textContent).toBe("Set intended duration");
  });

  it("accepts a running mutation between display-clock ticks", async () => {
    const input = props();
    input.timeline.daySections[0]!.occurrences[0]!.timeTracking = { recordedSeconds: 0, runningStartedAt: "2026-09-16T14:00:01Z" };
    await draw(input);
    expect(container.textContent).toContain("Tracking now");
  });

  it("refreshes at local midnight without status writes", async () => {
    const refresh = vi.fn();
    vi.setSystemTime(new Date("2026-09-17T03:59:59Z"));
    await draw(props(), {}, {}, refresh);
    await act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(61_000); });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(action).not.toHaveBeenCalled();
  });

  it("keeps existing status and Note controls in chronological rows", () => {
    expect(container.querySelector('[data-day-progress-date="2026-09-16"]')).not.toBeNull();
    expect(container.textContent).not.toContain("Calendar current");
    expect(button("Completed")).toBeDefined();
    expect(button("Not Completed")).toBeDefined();
    expect(container.querySelector('textarea[name="note"]')).not.toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  it("shows the last refresh time when Calendar context is stale", async () => {
    const input = props();
    await draw(input, { freshness: { state: "stale", refreshedAt: "2026-09-16T14:00:00Z", label: "Calendar context may be out of date", canAssertNoOverlap: false } });
    expect(container.textContent).toContain("Last refreshed Sep 16");
  });

  it("opens an event's drawer once per request and reports today's departure model to the Mac (Ticket 280)", async () => {
    const input = props();
    const onDeparture = vi.fn();
    const render = (requestKey: number) => draw(input, { onDeparture, openEvent: { eventId: "event-offsite", requestKey } });
    await render(1);
    expect(dialog()?.open).toBe(true);
    expect(onDeparture).toHaveBeenLastCalledWith({ localDate: "2026-09-16", preparationSeconds: expect.any(Number), trips: null,
      stops: [{ ref: "occurrence-1", label: "Morning walk", startAt: "2026-09-16T13:00:00Z", endAt: null }] });
    await act(() => button("Close Calendar details").click());
    expect(dialog()?.open).toBe(false);
    await render(1);
    expect(dialog()?.open).toBe(false);
    await render(2);
    expect(dialog()?.open).toBe(true);
  });

  it("shows tomorrow's first trip once today has none, and keeps it from the Mac reminders and the Daily Brief (Ticket 282)", async () => {
    // 7 PM on September 16. Today's trips are over; tomorrow's Dentist is at 9 AM.
    vi.setSystemTime(new Date("2026-09-16T23:00:00Z"));
    const input = props();
    const dentist = { ...outlookEvent(), id: "event-dentist", providerEventId: "event-dentist", logicalInstanceId: "event-dentist",
      source: "google_calendar" as const, title: "Dentist", location: "Main St", startAt: "2026-09-17T13:00:00Z", endAt: "2026-09-17T14:00:00Z" };
    const empty = { version: "1.0" as const, journeyRef: "today", legs: [] as TravelResolvedLegEvidence[], segments: [], occupiedSpans: [], collisions: [], completeTrip: false, finalAvailabilityAt: null };
    const routed: TravelResolvedLegEvidence = { state: "current", reason: null,
      leg: { id: "leg-dentist", role: "outbound", journeyRef: "tomorrow", originCommitmentRef: null, destinationCommitmentRef: "event-dentist",
        mode: "walking", readyAt: "2026-09-17T11:00:00Z", provenance: { originRef: "base", originSource: "saved_base", originRevision: "1",
          destinationRef: "event-dentist", destinationSource: "calendar", destinationRevision: "1", grantRevision: "one" } },
      estimate: { durationSeconds: 2400, departureAt: "2026-09-17T12:10:00Z", arrivalAt: "2026-09-17T12:50:00Z", warnings: [], fallback: false,
        attribution: "Google Maps", observedAt: "2026-09-16T23:00:00Z", expiresAt: "2026-09-16T23:05:00Z" } };
    const view = (evidence: typeof empty) => ({ accountId: "owner", evidence, mode: "walking" as const, navigationPreference: "google_maps" as const, settingsRevision: "one", expiresAt: null });
    const onDeparture = vi.fn();
    const brief = vi.fn();
    function BriefProbe() { brief(useBriefTravel()); return null; }
    const render = (tomorrowDate: string, context: TimelineContext = {}, probe = true) => mounted.render(<RefreshProvider onRefresh={() => {}}>
      {probe ? <BriefProbe /> : null}<DayProgressTimeline {...input} context={{ ...input.context, events: [allDayEvent(), dentist], travel: empty,
        travelStatus: { view: view(empty), message: null, stale: false, pending: false, observedAt: "2026-09-16T23:00:00Z", resumesAt: null,
          refresh: () => undefined, tomorrow: { localDate: tomorrowDate, view: view({ ...empty, journeyRef: "tomorrow", legs: [routed] }) } }, ...context }} />
    </RefreshProvider>);
    await render("2026-09-17", { onDeparture });
    expect(container.querySelector("[data-departure-line]")?.textContent).toBe("Tomorrow: leave by 8:10 AM for Dentist.");
    // Today's departure model, which feeds Mac reminders and the Daily Brief, has no trip.
    expect(onDeparture).toHaveBeenLastCalledWith(expect.objectContaining({ localDate: "2026-09-16", trips: [] }));
    expect(JSON.stringify(brief.mock.lastCall?.[0] ?? null)).not.toMatch(/event-dentist|12:10|8:10|Dentist/);
    // Ticket 284 finding: the event's own dialog shows the same leave time, with Directions.
    await render("2026-09-17", { onDeparture, openEvent: { eventId: "event-dentist", requestKey: 1 } });
    const drawer = dialog()!;
    expect(drawer.open).toBe(true);
    expect(drawer.querySelector("[data-departure-lead]")?.textContent).toBe("Leave by Sep 17, 8:10 AM from Home · walking, arrive Sep 17, 8:50 AM.");
    expect(drawer.querySelector("[data-travel-navigation]")?.getAttribute("data-travel-navigation")).toBe("directions");
    expect(drawer.textContent).not.toContain("Free again");
    expect(onDeparture).toHaveBeenLastCalledWith(expect.objectContaining({ localDate: "2026-09-16", trips: [] }));
    expect(JSON.stringify(brief.mock.lastCall?.[0] ?? null)).not.toMatch(/event-dentist|12:10|8:10|Dentist/);
    // A view for another day is not tomorrow's.
    await render("2026-09-18", {}, false);
    expect(container.querySelector("[data-departure-line]")).toBeNull();
  });

  it("routes an Outlook event like a Google one: the line, the Mac reminders' trips and its stop (Ticket 283)", async () => {
    // 8 AM on September 16; the Outlook event is 11 AM to noon with a location.
    vi.setSystemTime(new Date("2026-09-16T12:00:00Z"));
    const input = props();
    const planning = { ...outlookEvent(), location: "Main St" };
    const routed: TravelResolvedLegEvidence = { state: "current", reason: null,
      leg: { id: "leg-planning", role: "outbound", journeyRef: "today", originCommitmentRef: null, destinationCommitmentRef: planning.id,
        mode: "walking", readyAt: "2026-09-16T12:00:00Z", provenance: { originRef: "base", originSource: "saved_base", originRevision: "1",
          destinationRef: planning.id, destinationSource: "calendar", destinationRevision: "1", grantRevision: "one" } },
      estimate: { durationSeconds: 1200, departureAt: "2026-09-16T14:30:00Z", arrivalAt: "2026-09-16T14:50:00Z", warnings: [], fallback: false,
        attribution: "Google Maps", observedAt: "2026-09-16T12:00:00Z", expiresAt: "2026-09-16T12:05:00Z" } };
    const evidence = { version: "1.0" as const, journeyRef: "today", legs: [routed], segments: [], occupiedSpans: [], collisions: [], completeTrip: false, finalAvailabilityAt: null };
    const onDeparture = vi.fn();
    await draw(input, { events: [allDayEvent(), planning], travel: evidence, onDeparture });
    expect(container.querySelector("[data-departure-line]")?.textContent).toContain("Planning review");
    expect(onDeparture).toHaveBeenLastCalledWith(expect.objectContaining({ trips: [expect.objectContaining({ destinationRef: planning.id })],
      stops: expect.arrayContaining([expect.objectContaining({ ref: planning.id, label: "Planning review" })]) }));
  });

  it("opens a web leave reminder's event drawer once from its trip digest (Ticket 278)", async () => {
    const input = props();
    const dentist = { ...outlookEvent(), id: "event-dentist", providerEventId: "event-dentist", logicalInstanceId: "event-dentist",
      source: "google_calendar" as const, title: "Dentist", location: "Main St" };
    const render = (events: readonly (typeof dentist)[], digest: string | null) => draw(input, { events: [allDayEvent(), ...events] }, { leaveReminderDigest: digest });
    const digest = leaveReminderTripDigest("calendar", "event-dentist", dentist.startAt);
    // The event moved: the digest covers the start, so nothing opens.
    await render([{ ...dentist, startAt: "2026-09-16T15:30:00Z" }], digest);
    expect(dialog()?.open).not.toBe(true);
    // Once the Calendar read has the event at the same start, its drawer opens.
    await render([dentist], digest);
    expect(dialog()?.open).toBe(true);
    expect(dialog()?.textContent).toContain("Dentist");
    await act(() => button("Close Calendar details").click());
    await render([dentist], digest);
    expect(dialog()?.open).toBe(false);
  });

  it("scrolls to a web leave reminder's Occurrence from its trip digest (Ticket 278)", async () => {
    const scrolled = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value(this: HTMLElement) { scrolled(this.dataset.occurrenceId); } });
    const input = props();
    await draw(input, {}, { leaveReminderDigest: leaveReminderTripDigest("behavior", "occurrence-1", "2026-09-16T13:00:00Z") });
    expect(scrolled).toHaveBeenCalledWith("occurrence-1");
    expect(dialog()?.open).not.toBe(true);
    delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("opens details from a focus preview and restores the launcher", async () => {
    const launcher = button("All day: Design offsite");
    await act(() => launcher.focus());
    expect(container.querySelector('[data-calendar-drawer="preview"]')).not.toBeNull();
    expect(document.activeElement).toBe(launcher);
    await pressEscape();
    expect(container.querySelector('[data-calendar-drawer="preview"]')).toBeNull();
    expect(document.activeElement).toBe(launcher);
    await act(() => launcher.click());
    await act(() => button("View details: Design offsite").click());
    expect(dialog()?.open).toBe(true);
    expect(container.querySelector("[data-drawer-open]" )).toBeNull();
    await act(() => button("Dismiss all-day event: Design offsite").focus());
    await act(() => button("Dismiss all-day event: Design offsite").click());
    expect(container.querySelector('[data-calendar-drawer="preview"]')).toBeNull();
    expect(document.activeElement).toBe(launcher);
    expect(launcher.textContent).toBe("Restore All Day Events");
    expect(dialog()?.open).toBe(false);
    await act(() => launcher.click());
    expect(launcher.textContent).toBe("All day: Design offsite");
  });

  it("remeasures scheduling changes even when row geometry stays fixed", async () => {
    const marker = () => container.querySelector("[data-current-time-marker]")!.getAttribute("cy");
    const before = marker();
    const input = props();
    input.timeline.daySections[0]!.occurrences[0]!.scheduledFor = "2026-09-16T15:00:00Z";
    await draw(input);
    await act(() => { observers.forEach((callback) => callback()); });
    expect(marker()).not.toBe(before);
  });

  it("remeasures later days when only the first day's height changes", async () => {
    const input = props();
    const first = input.timeline.daySections[0]!;
    input.timeline.daySections.push({ ...first, key: "tomorrow", localDate: "2026-09-17", label: "Thursday, September 17", occurrences: [] });
    let firstHeight = 260;
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
      const section = this.closest("section");
      const top = section?.getAttribute("aria-labelledby") === "tomorrow-title" ? firstHeight : 0;
      const isSection = this === section;
      const height = isSection ? (top === 0 ? firstHeight : 260) : 20;
      const y = top + (isSection ? 0 : 60);
      return { top: y, bottom: y + height + 0.001, left: 160, right: 760, width: 600, height, x: 160, y, toJSON() {} };
    });
    observers = [];
    await draw(input);
    firstHeight = 320;
    // A single observer callback must refresh the entire range, including moved siblings.
    await act(() => observers[0]!());
    expect(container.querySelectorAll("section[aria-labelledby$='-title']")).toHaveLength(2);
    expect(container.querySelector("[data-current-time-marker]")).not.toBeNull();
  });

  it("labels Outlook markers by source and keeps recorded workouts out of the Timeline header and Calendar markers", async () => {
    const input = props();
    const recordedActivity = { state: "ready" as const, error: null, day: { localDate: "2026-09-16", state: "current" as const, fetchedAt: "2026-09-16T13:55:00Z",
      items: [{ id: "hevy/workout-1", startAt: "2026-09-16T11:00:00Z", endAt: "2026-09-16T11:45:00Z", durationSeconds: 2700 }] } };
    await draw(input, { events: [allDayEvent(), outlookEvent()], recordedActivity, sourceMessages: ["Outlook Calendar context is incomplete; some events may be missing."] });
    await act(async () => { observers.forEach((callback) => callback()); await Promise.resolve(); });
    const marker = container.querySelector<HTMLButtonElement>('[data-calendar-node="outlook_calendar/calendar-1/planning"]');
    expect(marker?.getAttribute("aria-label")).toBe("Preview Outlook Calendar event: Planning review");
    expect(marker?.dataset.eventSource).toBe("outlook_calendar");
    expect(marker?.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("Outlook Calendar context is incomplete; some events may be missing.");
    // Recorded activity does not render a dedicated connector banner/section above the Timeline.
    expect(container.querySelector("[data-recorded-activity]")).toBeNull();
    expect(container.textContent).not.toContain("Recorded activity");
    // A workout is never a Calendar marker, overlap cue, or Occurrence change.
    expect(container.querySelectorAll("[data-calendar-node]")).toHaveLength(1);
    expect(container.querySelector('[data-calendar-node^="hevy/"]')).toBeNull();
    expect(container.querySelector('article[data-occurrence-id="occurrence-1"]')?.textContent).not.toContain("Completed ·");
    expect(action).not.toHaveBeenCalled();
    await act(() => marker!.click());
    await act(() => button("View details: Planning review").click());
    expect(container.querySelector('[data-calendar-drawer="details"]')?.textContent).toContain("Outlook Calendar");
  });

  it("stops the current-time work while hidden and restarts it on visibility", async () => {
    expect(container.querySelector("[data-current-time-marker]")).not.toBeNull();
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    await act(() => window.dispatchEvent(new Event("blur")));
    expect(vi.getTimerCount()).toBe(0);
    await act(() => window.dispatchEvent(new Event("focus")));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    hidden = true;
    await act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(vi.getTimerCount()).toBe(0);
    hidden = false;
    await act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(vi.getTimerCount()).toBeGreaterThan(0);
  });
});

function props() {
  return {
    timeline: timeline(),
    context: { events: [allDayEvent()] as ReturnType<typeof allDayEvent>[],
      freshness: { state: "current" as const, refreshedAt: "2026-09-16T14:00:00Z", label: "Calendar current", canAssertNoOverlap: true } },
    statusAction: action, noteAction: action, startTimeTrackingAction: action, stopTimeTrackingAction: action, resetTimeTrackingAction: action,
  };
}

function timeline(): TimelineView {
  return {
    timezone: "America/New_York", todayLocalDate: "2026-09-16", visibleFutureDays: 7, maxFutureDays: 30, nextFutureDays: null,
    needsDecision: { title: "Needs decision", emptyMessage: "No prior unresolved occurrences.", occurrenceCount: 0, daySections: [] },
    daySections: [{
      key: "today-2026-09-16", kind: "today", localDate: "2026-09-16", label: "Wednesday, September 16", relativeLabel: "Today", emptyMessage: "No behaviors today.", unresolvedOccurrenceCount: 1, parentGroups: [], rows: [],
      occurrences: [{ id: "occurrence-1", behaviorId: "behavior-1", title: "Morning walk", scheduledFor: "2026-09-16T13:00:00Z", scheduledTimeLabel: "9:00 AM", localDate: "2026-09-16", status: "unresolved", statusMarkedAt: null, statusLabel: "Unresolved", statusDetail: "Awaiting decision", expandedStatusActionLabel: "Set status", visualTone: "default", isVisibleInNeedsDecision: false, canShowDecisionActionsWhenUnresolved: true, showDecisionActions: true, showCollapsedStatusLabel: false, description: "Walk outside.", categoryName: "Health", scheduleSummary: "Daily", note: "", timeTracking: { recordedSeconds: 0, runningStartedAt: null }, canStartTimeTracking: true }],
      occurrenceGroups: [{ key: "occurrence-1", behaviorId: "behavior-1", title: "Morning walk", occurrences: [], isGroupedStack: false }],
    }],
  };
}

function outlookEvent() {
  return { ...allDayEvent(), id: "outlook_calendar/calendar-1/planning", providerEventId: "planning", logicalInstanceId: "outlook_calendar/calendar-1/planning",
    source: "outlook_calendar" as const, calendarName: "Work", title: "Planning review", kind: "timed" as const, startAt: "2026-09-16T15:00:00Z", endAt: "2026-09-16T16:00:00Z",
    endUnspecified: false, duration: { kind: "known" as const, seconds: 3600 }, startLocalDate: undefined, endLocalDate: undefined };
}

function allDayEvent() {
  return {
    id: "event-offsite", providerEventId: "event-offsite", logicalInstanceId: "event-offsite", calendarId: "calendar-1", source: "google_calendar" as const, calendarName: "Work", sourceTimezone: "America/New_York", sourceTimezoneFallback: "none" as const, state: "confirmed" as const, availability: "busy" as const, currentUserResponse: null, revision: { availability: "available" as const, providerUpdatedAt: null, providerEtag: null }, title: "Design offsite", description: "Design review.", location: "Studio", sourceUrl: "https://calendar.google.com/", fieldAvailability: {}, detailCompleteness: {}, organizer: null, attendees: null, attendeesOmitted: false, conference: null, recurrence: null, attachments: null, kind: "all_day" as const, startLocalDate: "2026-09-16", endLocalDate: "2026-09-17", duration: { kind: "calendar_days" as const, days: 1 },
  };
}

// The dev-only bench drives the same DayProgressTimeline with a fixed three-day scene.
describe("DayProgressBench", () => {
  let style: HTMLStyleElement;
  let rowWidth: number;
  let resizeCallbacks: (() => void)[];
  const originalRangeRect = Object.getOwnPropertyDescriptor(Range.prototype, "getBoundingClientRect");

  beforeEach(async () => {
    rowWidth = 720;
    resizeCallbacks = [];
    vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { resizeCallbacks.push(callback); } observe() {} disconnect() {} });
    Object.defineProperty(Range.prototype, "getBoundingClientRect", { configurable: true, value(this: Range) { return { width: this.toString().length * 8 }; } });
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const ids = ["morning-water", "morning-journal", "morning-stretch", "midday-walk", "evening-water"];
      const index = Math.max(0, ids.indexOf(this.closest("[data-bench-occurrence]")?.getAttribute("data-bench-occurrence") ?? ""));
      const isTime = this.tagName === "TIME";
      const isRoot = this.hasAttribute("data-day-progress-date");
      const section = this.closest('section[aria-labelledby$="-proposed-title"]');
      const dayIndex = ["2026-06-08-proposed-title", "2026-06-09-proposed-title", "2026-06-10-proposed-title"].indexOf(section?.getAttribute("aria-labelledby") ?? "");
      const dayTop = Math.max(0, dayIndex) * 420;
      const top = this === section ? dayTop : isRoot ? dayTop + 100 : dayTop + 116 + index * 52 + (isTime ? 14 : 0);
      const height = this === section ? 420 : isRoot ? 292 : isTime ? 20 : 48;
      return { top, bottom: top + height, left: 0, right: rowWidth, width: isTime ? 64 : rowWidth, height, x: 0, y: top, toJSON() {} };
    });
    style = document.createElement("style");
    style.textContent = "[data-day-progress-date] { --calendar-node-x: -96px; --timeline-gap: 24px; --status-icons-only: 0; } summary { padding-left: 12px; } .timeline-occurrence-main { column-gap: 8px; }";
    document.head.append(style);
    restoreStubs = installDomStubs({ dialog: true, popover: true });
    action.mockClear();
    mounted = createDomMount();
    container = mounted.container;
    await mounted.render(<RefreshProvider onRefresh={() => {}}><DayProgressBench statusAction={action} noteAction={action}
      startTimeTrackingAction={action} stopTimeTrackingAction={action} resetTimeTrackingAction={action} /></RefreshProvider>);
  });

  afterEach(async () => {
    await mounted.unmount();
    restoreStubs();
    style.remove();
    vi.restoreAllMocks();
    if (originalRangeRect) Object.defineProperty(Range.prototype, "getBoundingClientRect", originalRangeRect);
    else Reflect.deleteProperty(Range.prototype, "getBoundingClientRect");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("dismisses and restores all-day events without product writes", async () => {
    const launcher = container.querySelector<HTMLButtonElement>("[data-all-day-control]")!;
    await act(() => launcher.click());
    expect(dialog()?.open).toBe(false);
    await act(() => button("View details: Design offsite").click());
    expect(dialog()?.open).toBe(true);
    await act(() => button("Dismiss all-day event: Design offsite").click());
    expect(dialog()?.open).toBe(false);
    expect(document.activeElement).toBe(launcher);
    expect(launcher.textContent).toBe("Restore All Day Events");
    await act(() => launcher.click());
    expect(launcher.textContent).toBe("All day: Design offsite");
    expect(action).not.toHaveBeenCalled();
  });

  it("shows desktop labels by default and hides them only for a long title or narrow layout", async () => {
    const labels = () => [...container.querySelectorAll('[data-bench-occurrence="morning-water"] [data-status-region="actions"] button span')];
    expect(labels().every((label) => !label.classList.contains("sr-only"))).toBe(true);
    const longTitle = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) => input.parentElement?.textContent?.includes("Long Behavior title"))!;
    await act(() => longTitle.click());
    expect(labels().every((label) => label.classList.contains("sr-only"))).toBe(true);
    await act(() => longTitle.click());
    expect(labels().every((label) => !label.classList.contains("sr-only"))).toBe(true);
    rowWidth = 286;
    style.textContent += "[data-day-progress-date] { --status-icons-only: 1; }";
    await act(() => resizeCallbacks.forEach((callback) => callback()));
    expect(labels().every((label) => label.classList.contains("sr-only"))).toBe(true);
    const actions = container.querySelectorAll('[data-bench-occurrence="morning-water"] [data-status-region="actions"] button');
    expect([...actions].map((element) => element.getAttribute("title"))).toEqual(["Completed", "Not Completed"]);
    const reference = [...container.querySelectorAll("button")].find((element) => element.textContent === "Completed" && !element.closest("[data-day-progress-date]"));
    expect(reference?.querySelector(".sr-only")).toBeNull();
  });

  it("opens all-day preview on focus without taking focus and opens details from that preview", async () => {
    const launcher = button("All day: Design offsite +1 more");
    await act(() => launcher.focus());
    const preview = container.querySelector('[aria-label="All Day Events preview"]')!;
    expect(preview.textContent).toContain("Design offsite");
    expect(preview.textContent).toContain("School holiday");
    expect(document.activeElement).toBe(launcher);
    expect(preview.querySelector("h2")).toBeNull();
    expect(preview.querySelectorAll('button[aria-label^="View details:"]')).toHaveLength(2);
    await act(() => button("View details: School holiday").click());
    expect(dialog()?.open).toBe(true);
    expect(dialog()?.textContent).toContain("School holiday");
    expect(dialog()?.textContent).not.toContain("Design offsite");
    expect(container.querySelector('[popover="manual"]')).toBeNull();
    await act(() => button("Close Calendar details").click());
    expect(document.activeElement).toBe(launcher);
    expect(container.querySelector("[data-drawer-open]")).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  it("outlines only the inspected event overlaps and joins overnight duration at the displayed stem", async () => {
    const highlighted = () => [...container.querySelectorAll('[data-event-highlight="true"]')].map((row) => row.getAttribute("data-bench-occurrence"));
    expect(highlighted()).toEqual([]);
    expect(container.querySelector('[data-external-overlap]')).toBeNull();
    expect(container.querySelector('[data-current-time]')).toBeNull();
    expect(container.querySelector('[data-behavior-tick]')).toBeNull();
    expect(container.querySelector('[data-calendar-anchor]')).toBeNull();
    expect(container.querySelector('[data-current-time-marker]')?.getAttribute("fill")).toBe("var(--primary)");
    await act(() => button("Preview Calendar event: School run").focus());
    expect(highlighted()).toEqual(["morning-water", "morning-journal", "morning-stretch"]);
    const schoolDuration = container.querySelector('[data-event-duration="event-school-run"]')!;
    expect(schoolDuration.getAttribute("y1")).toBe(container.querySelector('[data-calendar-stem="event-school-run"]')?.getAttribute("y1"));
    const launcher = button("Preview Calendar event: Overnight train");
    await act(() => launcher.focus());
    expect(highlighted()).toEqual([]); // Point activation at 21:30 precedes the train.
    const duration = [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) => input.parentElement?.textContent?.includes("Evening Behavior duration"))!;
    await act(() => duration.click());
    expect(highlighted()).toEqual(["evening-water"]);
    const segments = [...container.querySelectorAll('[data-event-duration="event-overnight"]')];
    expect(segments).toHaveLength(2);
    const rootTop = (element: Element) => element.closest('[data-day-progress-date]')!.getBoundingClientRect().top;
    expect(segments[0].getAttribute("y1")).toBe(container.querySelector('[data-calendar-stem="event-overnight"]')?.getAttribute("y1"));
    expect(rootTop(segments[0]) + Number(segments[0].getAttribute("y2")))
      .toBe(rootTop(segments[1]) + Number(segments[1].getAttribute("y1")));
    expect(container.querySelectorAll('[data-calendar-node="event-overnight"]')).toHaveLength(1);
    expect(container.querySelector('[data-day-progress-date="2026-06-09"] [data-calendar-stem]')).toBeNull();
    expect(container.querySelector('[data-calendar-drawer="preview"]')?.textContent).toContain("Jun 8");
    expect(container.querySelector('[data-calendar-drawer="preview"]')?.textContent).toContain("Jun 9");
    await pressEscape();
    expect(container.querySelector('[data-event-duration]')).toBeNull();
    expect(highlighted()).toEqual([]);
    expect(container.querySelector('[data-drawer-open]')).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  it("uses Calendar badges for exact same starts and preserves separate nearby events", async () => {
    const pair = button("Preview 2 Calendar events starting at the same time");
    const triple = button("Preview 3 Calendar events starting at the same time");
    expect(pair.textContent).toBe("×2");
    expect(triple.textContent).toBe("×3");
    expect(button("Preview Calendar event: School run")).toBeDefined();
    expect(button("Preview Calendar event: Delivery window")).toBeDefined();
    expect(pair.querySelector('[data-group-variant="badge"] svg')).not.toBeNull();
    expect(triple.querySelector('[data-group-variant="badge"] svg')).not.toBeNull();
    expect([...container.querySelectorAll('button')].some((item) => item.textContent === "Stack")).toBe(false);
    await act(() => pair.focus());
    const preview = container.querySelector('[popover="manual"]')!;
    expect(preview.textContent).toContain("Team stand-up");
    expect(preview.textContent).toContain("Project check-in");
    const stem = pair.closest('[data-day-progress-date]')!.querySelector(`[data-calendar-stem="${pair.dataset.calendarNode}"]`)!;
    for (const duration of container.querySelectorAll('[data-event-duration]')) {
      expect(duration.getAttribute("y1")).toBe(stem.getAttribute("y1"));
      expect(Number(duration.getAttribute("y2"))).toBeGreaterThan(Number(duration.getAttribute("y1")));
    }
    expect(action).not.toHaveBeenCalled();
  });

  it("opens a non-modal focus preview without moving focus and restores the launcher when Escape closes it", async () => {
    const launcher = container.querySelector<HTMLButtonElement>("[data-calendar-node]")!;
    await act(() => launcher.focus());
    expect(container.querySelector('[popover="manual"]')).not.toBeNull();
    expect(document.activeElement).toBe(launcher);
    await act(() => button("View details: School run").focus());
    await pressEscape();
    expect(container.querySelector('[popover="manual"]')).toBeNull();
    expect(document.activeElement).toBe(launcher);
    expect(action).not.toHaveBeenCalled();
  });

  it("keeps the drawer reachable after pointer leave and replaces it across days", async () => {
    vi.useFakeTimers();
    const launcher = container.querySelector<HTMLButtonElement>("[data-calendar-node]")!;
    await act(() => launcher.dispatchEvent(new MouseEvent("pointerover", { bubbles: true })));
    expect(container.querySelector('[data-drawer-open="true"]')).not.toBeNull();
    const drawer = container.querySelector<HTMLElement>('[data-calendar-drawer="preview"]')!;
    expect(container.querySelector("main")?.style.getPropertyValue("--drawer-height")).toBe(`${drawer.getBoundingClientRect().height}px`);
    await act(() => launcher.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: document.body })));
    await act(() => vi.advanceTimersByTime(1000));
    expect(container.querySelector('[popover="manual"]')).not.toBeNull();
    await act(() => button("All day: Design offsite +1 more").focus());
    expect(container.querySelectorAll('[popover="manual"]')).toHaveLength(1);
    expect(container.querySelector('[popover="manual"]')?.getAttribute("aria-label")).toBe("All Day Events preview");
    await act(() => button("Dismiss Calendar preview").click());
    expect(container.querySelector('[popover="manual"]')).toBeNull();
    expect(action).not.toHaveBeenCalled();
  });

  it("shows all-day titles only on applicable days and opens persistent previews by click", async () => {
    expect([...container.querySelectorAll("[data-all-day-control]")].map((item) => item.textContent))
      .toEqual(["All day: Design offsite", "All day: Design offsite +1 more"]);
    const launcher = button("Preview 2 Calendar events starting at the same time");
    await act(() => launcher.click());
    expect(dialog()?.open).toBe(false);
    expect(container.querySelector('[popover="manual"]')?.textContent).toContain("Team stand-up");
    await act(() => button("View details: Project check-in").click());
    expect(dialog()?.open).toBe(true);
    expect(dialog()?.textContent).toContain("Project check-in");
    expect(dialog()?.textContent).not.toContain("Team stand-up");
    await act(() => button("Close Calendar details").click());
    expect(document.activeElement).toBe(launcher);
    expect(action).not.toHaveBeenCalled();
  });
});
