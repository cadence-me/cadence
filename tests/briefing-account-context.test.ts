import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarCaller } from "@/lib/services/google-calendar.service";
import fixture from "./fixtures/advisor-day-context.valid.json";
import { travelPlaceKey } from "@cadence/core/services/travel-place-key";
import { issueTravelConclusionsToken, travelConclusionsSourceKey, travelDurationRevision, type TravelConclusionsPayload, type TravelConclusionsSecrets } from "@/lib/services/travel-conclusions-token";
import { travelConnectorFence } from "@/lib/services/travel-calendar-sources";
import {
  projectUnavailableVersionedAdvisorCalendar,
  projectVersionedAdvisorCalendarConnector,
  validateVersionedAdvisorDayContext,
} from "@cadence/core/services/advisor-day-context";
import { outlookDaySnapshot } from "./helpers/connector-day-context";

const mocks = vi.hoisted(() => ({
  preferences: vi.fn(), ids: vi.fn(), revision: vi.fn(), timezone: vi.fn(), contexts: vi.fn(), opaque: vi.fn(), calendar: vi.fn(),
  analysis: vi.fn(), analysisRevision: vi.fn(), outlook: vi.fn(), icloud: vi.fn(), connector: vi.fn(), travelSettings: vi.fn(),
  whereKinds: vi.fn(), labelSettings: vi.fn(), labels: vi.fn(), routeSource: vi.fn(), dayOccurrences: vi.fn(), historySessions: vi.fn(),
}));
vi.mock("@/lib/services/travel-settings.service", () => ({ readTravelRouteSource: mocks.routeSource }));
vi.mock("@/lib/db/occurrences.repo", () => ({
  listOccurrencesBetweenLocalDates: mocks.dayOccurrences,
  listOccurrencesByIds: vi.fn(async (client: unknown, userId: unknown, ids: readonly string[]) => {
    if (!ids.length) return [];
    const rows = await mocks.dayOccurrences(client, userId, "0001-01-01", "9999-12-31");
    return Array.isArray(rows) ? rows.filter((row: { id: string }) => ids.includes(row.id)) : [];
  }),
}));
vi.mock("@/lib/db/timeSessions.repo", () => ({ listTimeSessionHistory: mocks.historySessions }));
vi.mock("@/lib/db/travelSettings.repo", () => ({ readTravelSettingsRow: mocks.travelSettings, readTravelBehaviorLocations: mocks.whereKinds }));
vi.mock("@/lib/db/placeLabels.repo", () => ({ readPlaceLabelSettingsRow: mocks.labelSettings, readCompletionPlaceLabelRows: mocks.labels }));
vi.mock("@/lib/services/outlook-calendar.service", () => ({ getOutlookCalendarConnection: mocks.outlook }));
vi.mock("@/lib/services/icloud-calendar.service", () => ({ getIcloudCalendarConnection: mocks.icloud }));
vi.mock("@/lib/services/connector-credentials", () => ({ getConnectorConnection: mocks.connector }));
vi.mock("@/lib/db/advisor-analysis.repo", async (original) => ({
  ...await original<typeof import("@/lib/db/advisor-analysis.repo")>(),
  readAdvisorAnalysisSnapshot: mocks.analysis,
  readAdvisorAnalysisRevision: mocks.analysisRevision,
}));

vi.mock("@/lib/db/daily-brief.repo", () => ({ readDailyBriefPreferences: mocks.preferences, listDailyBriefBehaviorIds: mocks.ids }));
vi.mock("@/lib/db/advisor-context.repo", () => ({ readAdvisorCadenceRevision: mocks.revision, readAdvisorProfileTimezone: mocks.timezone }));
vi.mock("@/lib/services/advisor-day-context.service", () => ({ readAdvisorDayContexts: mocks.contexts, createAdvisorOpaqueRef: mocks.opaque }));
vi.mock("@/lib/services/google-calendar.service", () => ({ getCalendarConnection: mocks.calendar }));

import { dailyBriefPreferences } from "./helpers/daily-brief-preferences";
import {
  briefingAccountRef,
  prepareAccountBriefingContexts,
  readBriefingContextFence,
  workbenchBehaviorRef,
} from "@/lib/services/briefing-account-context.service";

const preferences = dailyBriefPreferences();
const caller = { client: {}, user: { id: "owner-1" } } as CalendarCaller;
const signal = new AbortController().signal;
const now = () => Temporal.Instant.from("2026-11-01T12:00:01Z");
type PrepareInput = Parameters<typeof prepareAccountBriefingContexts>[1];
/** One 90-day capture without Calendar unless `extra` says otherwise. */
const prepareCtx = (extra: Partial<PrepareInput> = {}, who: CalendarCaller = caller) =>
  prepareAccountBriefingContexts(who, { historyDays: [90], includeCalendar: false, signal, clock: now, ...extra });
const lanes = { analysis: { includeReminders: false, includeNotes: false } };
const connection = (status: string, generation: number, selectionRevision: number, selectedSourceIds: string[] = []) =>
  ({ status, generation, selectionRevision, preferences: { selectedSourceIds } });
const travelSettings = { enabled: true, routing_consent_at: "2026-10-01T00:00:00Z", mode: "transit", base_location_text: "1 Main Street",
  navigation_preference: null, onboarding_completed_at: null, updated_at: "2026-10-01T00:00:00Z" };
/** The Google Calendar agent connection at `selectionRevision`, with these calendars chosen. */
const googleConnection = (selectionRevision: number, selectedCalendarIds: string[]) =>
  ({ status: "connected", generation: 4, selectionRevision, preferences: { selectedCalendarIds } });
/** The input of the `index`th capture request. */
const captureInput = (index = 0) => mocks.contexts.mock.calls[index][0];
const changed = (pending: Promise<unknown>) => expect(pending).rejects.toMatchObject({ code: "context_changed" });
function cadenceDefaults() {
  mocks.preferences.mockResolvedValue(preferences);
  mocks.ids.mockResolvedValue(["behavior-1"]);
  mocks.revision.mockResolvedValue("raw-revision");
  mocks.timezone.mockResolvedValue(fixture.timezone);
  mocks.opaque.mockReturnValue((kind: string, value: string) => kind === "revision" ? (value === "raw-revision" ? "revision_cadence" : `revision_${value}`) : `${kind}_${value}`);
}

beforeEach(() => {
  vi.resetAllMocks();
  cadenceDefaults();
  mocks.contexts.mockImplementation(async ({ historyDays }) => historyDays.map((lookbackDays: number) => ({
    ...fixture,
    cadence: { ...fixture.cadence, history: { ...fixture.cadence.history, lookbackDays,
      startLocalDate: Temporal.PlainDate.from(fixture.localDate).subtract({ days: lookbackDays }).toString() } },
  })));
  mocks.travelSettings.mockResolvedValue(null);
  mocks.whereKinds.mockResolvedValue([]);
  mocks.labelSettings.mockResolvedValue(null);
  mocks.labels.mockResolvedValue([]);
  mocks.routeSource.mockResolvedValue(null);
  mocks.dayOccurrences.mockResolvedValue([]);
  mocks.historySessions.mockResolvedValue([]);
});

describe("stored travel facts (Ticket 219)", () => {

  it("adds Where and usual travel for authorized Behaviors in the context, without place text", async () => {
    mocks.ids.mockResolvedValue(["fixture", "other"]);
    mocks.travelSettings.mockResolvedValue(travelSettings);
    mocks.whereKinds.mockResolvedValue([{ id: "fixture", where_kind: "home" }, { id: "other", where_kind: "anywhere" }, { id: "foreign", where_kind: "place" }]);
    const prepared = await prepareCtx();

    expect(prepared.contexts[0].travel).toEqual({
      version: "1.0", routing: "on", usualMode: "transit",
      behaviors: [{ behaviorRef: "behavior_fixture", where: "home" }],
      route: { state: "unavailable", reason: "not_supplied" },
      // Stage 2: default habits; weather needs supplied evidence, which this path never has.
      habits: { rulesVersion: "travel-habit-defaults@1", getReadyMinutes: 10, getReadySource: "default", placeModes: [] },
      weather: { source: "open_meteo", tableVersion: "weather-margin@1", state: "not_supplied", calendarEvents: false, trips: [] },
    });
    expect(JSON.stringify(prepared.contexts)).not.toContain("Main Street");
    await expect(prepared.assertCurrent()).resolves.toBeUndefined();

    mocks.whereKinds.mockResolvedValue([{ id: "fixture", where_kind: null }, { id: "other", where_kind: "anywhere" }]);
    await changed(prepared.assertCurrent());
  });

  it("adds learned habits and label counts by Behavior, never place text or keys (stage 2)", async () => {
    const homeKey = travelPlaceKey("1 Main Street"), gymKey = travelPlaceKey("2 Gym Road");
    mocks.ids.mockResolvedValue(["fixture", "gym"]);
    mocks.travelSettings.mockResolvedValue({ ...travelSettings, preparation_minutes: 20, arrival_buffer_minutes: null, leave_feedback: [],
      place_modes: [{ place_key: homeKey, mode: "walking", chosen_at: "2026-10-20T12:00:00.000000Z" }, { place_key: gymKey, mode: "driving", chosen_at: "2026-10-20T12:00:00.000000Z" }]
        .sort((left, right) => left.place_key < right.place_key ? -1 : 1),
      habits_updated_at: "2026-10-20T12:00:00.000000Z" });
    mocks.whereKinds.mockResolvedValue([{ id: "fixture", where_kind: "home", location_text: null }, { id: "gym", where_kind: "place", location_text: "2 Gym Road" }]);
    mocks.labelSettings.mockResolvedValue({ enabled: true, retention: "90_days" });
    const label = (day: number, value: string) => ({ id: `o${day}`, behavior_id: "fixture", local_date: Temporal.PlainDate.from(fixture.localDate).subtract({ days: day }).toString(),
      label: value, rule_version: "place-label-rules@1", recorded_at: "2026-10-20T12:00:00.000000Z" });
    mocks.labels.mockResolvedValue([...Array.from({ length: 9 }, (_, day) => label(day + 1, "home")), label(12, "elsewhere"), label(61, "elsewhere"),
      { ...label(2, "home"), id: "gym-o", behavior_id: "gym" }]);
    const prepared = await prepareCtx();
    expect(prepared.contexts[0].travel).toMatchObject({
      // Home retains its completion labels without a travel mode for the Behavior.
      habits: { getReadyMinutes: 20, getReadySource: "learned", placeModes: [] },
      // Only Behaviors in this context; the label older than the 60-day window is not counted.
      placeLabels: { rulesVersion: "where-suggestion-rules@1", periodDays: 60,
        behaviors: [{ behaviorRef: "behavior_fixture", total: 10, home: 9, wherePlace: 0, otherSavedPlace: 0, elsewhere: 1 }],
        // All kept history under 90-day retention also counts the 61-day-old label.
        retained: { retention: "90_days", behaviors: [{ behaviorRef: "behavior_fixture", total: 11, home: 9, wherePlace: 0, otherSavedPlace: 0, elsewhere: 2 }] } },
    });
    const serialized = JSON.stringify(prepared.contexts);
    for (const leaked of ["Main Street", "Gym Road", homeKey, gymKey, "saved_place"]) expect(serialized).not.toContain(leaked);
    await expect(prepared.assertCurrent()).resolves.toBeUndefined();
    // A new label or a habit change before delivery fences the brief.
    mocks.labels.mockResolvedValue([label(3, "elsewhere")]);
    await changed(prepared.assertCurrent());
    mocks.labelSettings.mockResolvedValue({ enabled: false, retention: "90_days" });
    mocks.labels.mockResolvedValue([]);
    const off = await prepareCtx();
    expect(off.contexts[0].travel).not.toHaveProperty("placeLabels");
    // One read to prepare and one per fence check; labels that are off are never read.
    expect(mocks.labels).toHaveBeenCalledTimes(3);
  });

  it("reports routing off and location not set without a travel settings row", async () => {
    mocks.ids.mockResolvedValue(["fixture"]);
    mocks.whereKinds.mockResolvedValue([{ id: "fixture", where_kind: null }]);
    const prepared = await prepareCtx();
    expect(prepared.contexts[0].travel).toEqual({
      version: "1.0", routing: "off", usualMode: null,
      behaviors: [{ behaviorRef: "behavior_fixture", where: "not_set" }],
      route: { state: "unavailable", reason: "routing_off" },
    });

    mocks.travelSettings.mockResolvedValue({ ...travelSettings, enabled: false });
    await expect(prepared.assertCurrent()).resolves.toBeUndefined();
    mocks.travelSettings.mockResolvedValue(travelSettings);
    await changed(prepared.assertCurrent());
  });
});

describe("signed travel conclusions (Ticket 219 Option A)", () => {
  const SECRET = "test-only-conclusions-secret-0123456789";
  const secrets = { current: SECRET, previous: null };
  const routing = travelSettings;
  const routeSource = { settings: { enabled: true, mode: "transit", routingConsentAt: "2026-10-01T00:00:00.000000Z", baseLocationText: "1 Main Street" },
    settingsRevision: "2026-10-01T00:00:00.000000Z", habitsRevision: null,
    behaviors: [{ id: "fixture", whereKind: "home", locationText: null, updatedAt: "2026-10-01T00:00:00.000000Z" }] };
  const calendar = { status: "connected", generation: 1, selectionRevision: 1 };
  const dayOccurrence = { id: "fixture", behavior_id: "fixture", scheduled_for: fixture.cadence.occurrences[0]!.scheduledFor, local_date: fixture.localDate,
    schedule_kind: "exact", schedule_end_time: null, status: "unresolved", updated_at: "2026-10-01T00:00:00Z" };
  const disconnected = connection("disconnected", 0, 0);
  const sourceKey = (connectors: string | null = null) => travelConclusionsSourceKey({ settingsRevision: routeSource.settingsRevision, habitsRevision: null, enabled: true, mode: "transit",
    timezone: fixture.timezone, durationRevision: travelDurationRevision([], []),
    baseLocationText: routeSource.settings.baseLocationText, habits: null,
    routingConsentAt: routeSource.settings.routingConsentAt, calendar, connectors, behaviors: routeSource.behaviors, occurrences: [dayOccurrence] });
  const payload = (overrides: Partial<Omit<TravelConclusionsPayload, "v">> = {}): Omit<TravelConclusionsPayload, "v"> => ({
    sub: "owner-1", date: fixture.localDate, src: sourceKey(), iat: "2026-11-01T11:58:00Z", exp: "2026-11-01T12:03:00Z",
    googleSource: "agent_mcp",
    conclusions: { version: "2.0", travelDay: "yes", calendarEvents: true,
      trips: [{ destinationRef: "event:fixture", role: "outbound", mode: "transit", estimate: "current" },
        { destinationRef: null, role: "return", mode: "transit", estimate: "current" }],
      fits: [{ ref: "occurrence:fixture", conclusion: "fits", basis: "travel_known", trip: { destinationRef: "event:fixture", role: "outbound" }, position: "after" }] },
    weather: { source: "open_meteo", tableVersion: "weather-margin@1", state: "applied", calendarEvents: true, trips: [
      { destinationRef: "event:fixture", role: "outbound", mode: "transit", state: "margin", conditions: ["rain"], marginMinutes: 10, suggestion: null }] },
    events: { "event:fixture": "event" },
    stops: { outlook_calendar: false, icloud_calendar: false },
    ...overrides,
  });
  const prepare = (token: unknown, tokenSecrets: { current: string | null; previous: string | null } = secrets, clock = now) =>
    prepareCtx({ clock, travelConclusions: { token, secrets: tokenSecrets } });
  const sign = (body: Omit<TravelConclusionsPayload, "v">) => issueTravelConclusionsToken(body, SECRET);
  /** The travel facts a brief gets from a token signed over `body`. */
  const travelFor = async (body: Omit<TravelConclusionsPayload, "v">) => (await prepare(sign(body))).contexts[0]!.travel;
  const notSupplied = { route: { state: "unavailable", reason: "not_supplied" },
    weather: { source: "open_meteo", tableVersion: "weather-margin@1", state: "not_supplied", calendarEvents: false, trips: [] } };

  beforeEach(() => {
    mocks.ids.mockResolvedValue(["fixture"]);
    mocks.travelSettings.mockResolvedValue(routing);
    mocks.whereKinds.mockResolvedValue([{ id: "fixture", where_kind: "home", location_text: null }]);
    mocks.routeSource.mockResolvedValue(routeSource);
    mocks.calendar.mockResolvedValue(calendar);
    mocks.outlook.mockResolvedValue(disconnected);
    mocks.icloud.mockResolvedValue(disconnected);
    mocks.dayOccurrences.mockImplementation(async (_client, _owner, start) => start === fixture.localDate ? [dayOccurrence] : []);
  });

  it("fills route and weather conclusions from a verified token, mapped to this context's refs", async () => {
    let at = now();
    const prepared = await prepare(sign(payload()), secrets, () => at);
    expect(prepared.contexts[0]!.travel).toMatchObject({
      route: { state: "available", conclusions: { travelDay: "yes", calendarEvents: true,
        trips: [{ destinationRef: "event_fixture", role: "outbound" }, { destinationRef: null, role: "return" }],
        fits: [{ ref: "occurrence_fixture", conclusion: "fits", trip: { destinationRef: "event_fixture" } }] } },
      weather: { state: "applied", trips: [{ destinationRef: "event_fixture", marginMinutes: 10 }] },
    });
    expect(mocks.dayOccurrences).toHaveBeenCalledWith(caller.client, "owner-1", fixture.localDate, fixture.localDate);
    const serialized = JSON.stringify(prepared.contexts);
    for (const leaked of ["event:fixture", "occurrence:fixture", "Main Street"]) expect(serialized).not.toContain(leaked);
    // The delivery fence compares stored facts only: a token that expires during generation never fails the brief.
    at = Temporal.Instant.from("2026-11-01T12:03:30Z");
    await expect(prepared.assertCurrent()).resolves.toBeUndefined();
  });

  it("leaves route and weather not_supplied for every failed check, without failing the brief", async () => {
    const valid = sign(payload());
    const [body, signature] = valid.split(".") as [string, string];
    const cases: [string, unknown, (() => void)?, TravelConclusionsSecrets?][] = [
      ["tampered", `${Buffer.from(JSON.stringify({ v: 1, ...payload({ src: "other" }) })).toString("base64url")}.${signature}`],
      ["other user", sign(payload({ sub: "owner-2" }))],
      ["other day", sign(payload({ date: "2026-10-31" }))],
      ["expired", sign(payload({ exp: "2026-11-01T12:00:00Z" }))],
      ["stale source", valid, () => mocks.dayOccurrences.mockResolvedValue([{ ...dayOccurrence, status: "completed" }])],
      ["changed settings", valid, () => mocks.routeSource.mockResolvedValue({ ...routeSource, settingsRevision: "2026-10-02T00:00:00.000000Z" })],
      ["malformed", `${body}.not-a-signature`],
      ["not a string", 7],
      ["secret not configured", valid, undefined, { current: null, previous: null }],
      ["changed Calendar event", sign(payload({ events: { "event:fixture": "older" } }))],
      ["commitment outside this context", sign(payload({ conclusions: { ...payload().conclusions,
        fits: [{ ...payload().conclusions.fits[0]!, ref: "occurrence:other" }] } }))],
      ["unknown ref kind", sign(payload({ conclusions: { ...payload().conclusions,
        trips: [{ destinationRef: "place:1 Main Street", role: "outbound", mode: "transit", estimate: "current" }] } }))],
    ];
    for (const [label, token, arrange, tokenSecrets] of cases) {
      mocks.dayOccurrences.mockImplementation(async (_client, _owner, start) => start === fixture.localDate ? [dayOccurrence] : []);
      mocks.routeSource.mockResolvedValue(routeSource);
      arrange?.();
      const prepared = await prepare(token, tokenSecrets);
      expect(prepared.contexts[0]!.travel, label).toMatchObject(notSupplied);
    }
  });

  it("behaves exactly as before without a token, and never verifies while routing is off", async () => {
    const without = await prepareCtx();
    const empty = await prepare(null);
    expect(empty.contexts[0]!.travel).toEqual(without.contexts[0]!.travel);
    expect(without.contexts[0]!.travel).toMatchObject(notSupplied);
    expect(mocks.routeSource).not.toHaveBeenCalled();
    mocks.travelSettings.mockResolvedValue({ ...routing, enabled: false });
    const off = await prepare(sign(payload()));
    expect(off.contexts[0]!.travel?.route).toEqual({ state: "unavailable", reason: "routing_off" });
    expect(mocks.routeSource).not.toHaveBeenCalled();
  });

  it("rejects delivery when Home changes without changing the projected travel facts", async () => {
    const prepared = await prepare(sign(payload()));
    expect(prepared.contexts[0]!.travel?.route.state).toBe("available");
    mocks.routeSource.mockResolvedValue({ ...routeSource, settingsRevision: "2026-11-01T12:00:02Z" });
    await changed(prepared.assertCurrent());
  });

  it("withholds stale duration history and fences changes during generation", async () => {
    const token = sign(payload());
    const prepared = await prepare(token);
    expect(prepared.contexts[0]!.travel?.route.state).toBe("available");
    mocks.historySessions.mockResolvedValue([{ id: "session-1", occurrence_id: "past-1", behavior_id: "fixture",
      started_at: "2026-10-30T10:00:00Z", stopped_at: "2026-10-30T11:00:00Z" }]);
    await changed(prepared.assertCurrent());
    expect((await prepare(token)).contexts[0]!.travel).toMatchObject(notSupplied);
  });

  it("binds the Home value even when a sync write preserves its revision", async () => {
    const token = sign(payload());
    const prepared = await prepare(token);
    mocks.routeSource.mockResolvedValue({ ...routeSource, settings: { ...routeSource.settings, baseLocationText: "2 Main Street" } });
    await changed(prepared.assertCurrent());
    expect((await prepare(token)).contexts[0]!.travel).toMatchObject(notSupplied);
  });

  it("requires a current Calendar snapshot when routing used a connected Calendar", async () => {
    mocks.contexts.mockResolvedValue([{ ...fixture, connectors: [{ source: "google_calendar", state: "not_requested" }] }]);
    expect(await travelFor(payload({ conclusions: {
      version: "2.0", travelDay: "no", calendarEvents: false, trips: [], fits: [],
    }, weather: null, events: {} }))).toMatchObject(notSupplied);
  });

  describe("stops from Outlook and iCloud (decision D18)", () => {
    const outlookConnection = connection("connected", 2, 3, ["calendar-1"]);
    const fence = travelConnectorFence({ google: calendar, outlook: outlookConnection, icloud: disconnected } as never);
    const testRef = (kind: string, value: string) => kind === "revision" ? `revision_${value}` : `${kind}_${value}`;
    const outlookEvent = outlookDaySnapshot().events[0];
    const outlookName = `event:outlook_calendar\0calendar-1\0${outlookEvent.providerEventId}`;
    const outlookRevision = `outlook_calendar\0${JSON.stringify(outlookEvent.revision)}`;
    const withOutlook = (connector: unknown) => validateVersionedAdvisorDayContext({ ...fixture, version: "1.1",
      status: (connector as { complete: boolean }).complete ? "complete" : "partial", connectors: [fixture.connectors[0], connector] });
    const currentOutlook = () => projectVersionedAdvisorCalendarConnector({ snapshot: outlookDaySnapshot(), selectionRevision: 3,
      now: Temporal.Instant.from(fixture.capturedAt), makeOpaqueRef: testRef });
    const mixed = payload({ src: sourceKey(fence),
      conclusions: { version: "2.0", travelDay: "yes", calendarEvents: true,
        trips: [{ destinationRef: "event:fixture", role: "outbound", mode: "transit", estimate: "current" },
          { destinationRef: outlookName, role: "onward", mode: "transit", estimate: "current" },
          { destinationRef: null, role: "return", mode: "transit", estimate: "current" }],
        fits: [{ ref: "occurrence:fixture", conclusion: "fits", basis: "travel_known", trip: { destinationRef: outlookName, role: "onward" }, position: "before" }] },
      weather: null,
      events: { "event:fixture": "event", [outlookName]: outlookRevision },
      stops: { outlook_calendar: true, icloud_calendar: false } });
    beforeEach(() => mocks.outlook.mockResolvedValue(outlookConnection));

    it("maps a mixed Google and Outlook day to this context's refs when Outlook is disclosed", async () => {
      mocks.contexts.mockResolvedValue([withOutlook(currentOutlook())]);
      const prepared = await prepare(sign(mixed));
      const outlookRef = `event_outlook_calendar\0calendar-1\0${outlookEvent.providerEventId}`;
      expect(prepared.contexts[0]!.travel?.route).toMatchObject({ state: "available", conclusions: {
        trips: [{ destinationRef: "event_fixture" }, { destinationRef: outlookRef, role: "onward" }, { destinationRef: null }],
        fits: [{ ref: "occurrence_fixture", trip: { destinationRef: outlookRef } }] } });
      expect(JSON.stringify(prepared.contexts)).not.toContain("event:outlook_calendar");
      await expect(prepared.assertCurrent()).resolves.toBeUndefined();
    });

    it("keeps a Google-only day's conclusions while an undisclosed Outlook Calendar has no event", async () => {
      const prepared = await prepare(sign(payload({ src: sourceKey(fence) })));
      expect(prepared.contexts[0]!.travel?.route.state).toBe("available");
    });

    it("keeps a Google day's conclusions when an undisclosed Outlook Calendar had only events that were not stops", async () => {
      const unlocated = payload({ src: sourceKey(fence), events: { "event:fixture": "event", [outlookName]: outlookRevision } });
      const prepared = await prepare(sign(unlocated));
      expect(prepared.contexts[0]!.travel?.route).toMatchObject({ state: "available", conclusions: {
        trips: [{ destinationRef: "event_fixture" }, { destinationRef: null }], fits: [{ ref: "occurrence_fixture" }] } });
      // Nothing about the undisclosed event reaches the context.
      for (const leaked of ["outlook", outlookEvent.providerEventId]) expect(JSON.stringify(prepared.contexts)).not.toContain(leaked);
      await expect(prepared.assertCurrent()).resolves.toBeUndefined();
    });

    it("still compares a disclosed Outlook Calendar's events whatever its stop flag says", async () => {
      mocks.contexts.mockResolvedValue([withOutlook(currentOutlook())]);
      const noStop = payload({ src: sourceKey(fence), events: { "event:fixture": "event", [outlookName]: outlookRevision } });
      expect((await travelFor(noStop))?.route.state).toBe("available");
      // A disclosed Outlook event missing from the token, or one the token names but this context lacks, withholds the lines.
      expect(await travelFor(payload({ src: sourceKey(fence) }))).toMatchObject(notSupplied);
      const extra = payload({ src: sourceKey(fence), events: { "event:fixture": "event", [outlookName]: outlookRevision,
        "event:outlook_calendar\0calendar-1\0added": "outlook_calendar\0{}" } });
      expect(await travelFor(extra)).toMatchObject(notSupplied);
    });

    it("rejects a token issued before Outlook took part, and a changed Outlook event", async () => {
      mocks.contexts.mockResolvedValue([withOutlook(currentOutlook())]);
      expect(await travelFor({ ...mixed, src: sourceKey() })).toMatchObject(notSupplied);
      const moved = { ...mixed, events: { ...mixed.events, [outlookName]: "outlook_calendar\0older" } };
      expect(await travelFor(moved)).toMatchObject(notSupplied);
    });

    const unavailableOutlook = () => mocks.contexts.mockResolvedValue([withOutlook(projectUnavailableVersionedAdvisorCalendar({ source: "outlook_calendar",
      connectionGeneration: 2, selectionRevision: 3, failure: { code: "timeout", retryable: true, retryAfterSeconds: null } }))]);
    it.each([
      ["supplies nothing when the token names an Outlook stop the brief's Outlook disclosure leaves out", mixed],
      ["supplies nothing when an undisclosed Outlook Calendar had a stop, even one the conclusions do not name", payload({ src: sourceKey(fence),
        events: { "event:fixture": "event", [outlookName]: outlookRevision }, stops: { outlook_calendar: true, icloud_calendar: false } })],
      ["still compares every Google event while an undisclosed Outlook Calendar is left out of the comparison",
        payload({ src: sourceKey(fence), events: { "event:fixture": "event", "event:other": "event" } })],
      ["requires a current Outlook snapshot when Outlook is disclosed and took part", payload({ src: sourceKey(fence) }), unavailableOutlook],
    ] as const)("%s", async (_name, body, arrange?: () => unknown) => {
      arrange?.();
      expect(await travelFor(body)).toMatchObject(notSupplied);
    });
  });

  it("withholds conclusions when the complete Calendar event set changes", async () => {
    const withoutNamedTrips = payload({ conclusions: { version: "2.0", travelDay: "no", calendarEvents: false, trips: [], fits: [] }, weather: null });
    const removed = await prepare(sign({ ...withoutNamedTrips,
      events: { "event:fixture": "event", "event:removed": "event" } }));
    expect(removed.contexts[0]!.travel).toMatchObject(notSupplied);
    const added = await prepare(sign({ ...withoutNamedTrips, events: {} }));
    expect(added.contexts[0]!.travel).toMatchObject(notSupplied);
  });
});

describe("account briefing context", () => {
  it("prepares one shared capture for two windows and maps stable handles to capture refs", async () => {
    const result = await prepareCtx({ historyDays: [90, 30] });
    expect(result.contexts.map((context) => context.cadence.history.lookbackDays)).toEqual([90, 30]);
    expect(mocks.contexts).toHaveBeenCalledOnce();
    expect(mocks.contexts).toHaveBeenCalledWith(expect.objectContaining({ historyDays: [90, 30], includeGoogleCalendar: false, signal }));
    expect(result.configurationRefs).toEqual({ [workbenchBehaviorRef("owner-1", "behavior-1")]: "behavior_behavior-1" });
    expect(result.preferences).toEqual(preferences);
    expect(briefingAccountRef("owner-1")).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("uses a fresh opaque-reference key for every capture", async () => {
    for (let capture = 0; capture < 2; capture++) await prepareCtx();
    const [first, second] = [captureInput().opaqueRefKey as Uint8Array, captureInput(1).opaqueRefKey as Uint8Array];
    for (const key of [first, second]) expect(key).toHaveLength(32);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(false);
  });

  it("requires enabled preferences and an active caller signal", async () => {
    mocks.preferences.mockResolvedValue({ ...preferences, enabled: false });
    await expect(prepareCtx()).rejects.toMatchObject({ code: "access_denied" });
    const controller = new AbortController();
    controller.abort();
    await expect(prepareCtx({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.contexts).not.toHaveBeenCalled();

    mocks.preferences.mockResolvedValue(preferences);
    const later = new AbortController();
    const prepared = await prepareCtx({ signal: later.signal });
    later.abort();
    await expect(prepared.assertCurrent()).rejects.toMatchObject({ name: "AbortError" });
  });

  it("reads Calendar only when requested, covered by the one choice and not excluded (Ticket 306)", async () => {
    const withoutGoogle = async () => {
      await prepareCtx({ includeCalendar: true });
      expect(mocks.contexts).toHaveBeenLastCalledWith(expect.objectContaining({ includeGoogleCalendar: false }));
    };
    await withoutGoogle();
    expect(mocks.calendar).not.toHaveBeenCalled();
    mocks.preferences.mockResolvedValue(dailyBriefPreferences({ allow: ["outlookCalendar"] }));
    await withoutGoogle();
    expect(mocks.calendar).not.toHaveBeenCalled();

    // A connection made after the choice is covered: no per-source allowance or bound generation.
    mocks.preferences.mockResolvedValue(dailyBriefPreferences({ allow: ["googleCalendar"] }));
    mocks.calendar.mockResolvedValue(googleConnection(5, []));
    await withoutGoogle();
    mocks.calendar.mockResolvedValue(googleConnection(5, ["calendar-1"]));
    const prepared = await prepareCtx({ includeCalendar: true });
    expect(mocks.contexts).toHaveBeenLastCalledWith(expect.objectContaining({ includeGoogleCalendar: true,
      authorization: expect.objectContaining({ calendar: { calendarIds: ["calendar-1"], connectionGeneration: 4, selectionRevision: 5 } }) }));
    expect(prepared.calendar).toEqual({ calendarIds: ["calendar-1"], connectionGeneration: 4, selectionRevision: 5 });
    // AI MCP grant: reads the dedicated agent connection.
    expect(mocks.calendar).toHaveBeenLastCalledWith(caller, "agent");

    // Before the hosted migration reports the Timeline source, no Google Calendar is read.
    mocks.calendar.mockClear();
    mocks.preferences.mockResolvedValue(dailyBriefPreferences({ allow: ["googleCalendar"], googleCalendarSource: null }));
    await withoutGoogle();
    expect(mocks.calendar).not.toHaveBeenCalled();
  });

  it("rechecks preferences, owner scope, source revision, timezone, Calendar selection, and expiry", async () => {
    const assertFailure = async (change: () => void) => {
      const prepared = await prepareCtx({ preferences });
      change();
      await expect(prepared.assertCurrent()).rejects.toMatchObject({ code: expect.stringMatching(/context_(changed|expired)/) });
      vi.clearAllMocks();
      cadenceDefaults();
      mocks.contexts.mockResolvedValue([fixture]);
    };

    await assertFailure(() => mocks.preferences.mockResolvedValue({ ...preferences, revision: 4 }));
    await assertFailure(() => mocks.ids.mockResolvedValue(["behavior-2"]));
    await assertFailure(() => mocks.revision.mockResolvedValue("changed"));
    await assertFailure(() => mocks.timezone.mockResolvedValue("Europe/London"));

    const ownerCaller = { client: {}, user: { id: "owner-1" } } as CalendarCaller;
    const ownerPrepared = await prepareCtx({ preferences }, ownerCaller);
    ownerCaller.user.id = "owner-2";
    await changed(ownerPrepared.assertCurrent());
    ownerCaller.user.id = "owner-1";

    const disclosed = dailyBriefPreferences({ allow: ["googleCalendar"] });
    mocks.preferences.mockResolvedValue(disclosed);
    mocks.calendar.mockResolvedValue(googleConnection(5, ["calendar-1"]));
    const calendarPrepared = await prepareCtx({ includeCalendar: true, preferences: disclosed });
    mocks.calendar.mockResolvedValue(googleConnection(6, ["calendar-1"]));
    await changed(calendarPrepared.assertCurrent());

    mocks.preferences.mockResolvedValue(preferences);
    let instant = now();
    const prepared = await prepareCtx({ preferences, clock: () => instant });
    instant = Temporal.Instant.from(fixture.expiresAt);
    await expect(prepared.assertCurrent()).rejects.toMatchObject({ code: "context_expired" });
  });
});

describe("analysis source reads (Ticket 169)", () => {
  const snapshot = (overrides: Record<string, unknown> = {}) => ({
    timezone: fixture.timezone, observedAt: "2026-11-01T12:00:00Z", revision: "analysis-raw",
    occurrences: [{ id: "occ-1", behaviorId: "behavior-1", localDate: "2026-10-30", scheduledFor: "2026-10-30T16:30:00Z",
      scheduleKind: "exact", scheduleStartTime: "12:30:00", scheduleEndTime: null, status: "not_completed", statusMarkedAt: null, configurationEventId: null }],
    statusEvents: [], configurationEvents: [
      { id: "cfg-1", behaviorId: "behavior-1", eventKind: "baseline", effectiveAt: "2026-08-15T00:00:00Z", effectiveLocalDate: "2026-08-15", changedFields: ["schedule_graph"], source: "system", reasonCode: "history_capture_started", browserReminderEnabled: true, emailReminderEnabled: false },
      { id: "cfg-2", behaviorId: "behavior-1", eventKind: "revision", effectiveAt: "2026-09-01T00:00:00Z", effectiveLocalDate: "2026-09-01", changedFields: ["browser_reminder_enabled"], source: "manual", reasonCode: "edit", browserReminderEnabled: false, emailReminderEnabled: false },
      { id: "cfg-3", behaviorId: "behavior-1", eventKind: "revision", effectiveAt: "2026-09-10T00:00:00Z", effectiveLocalDate: "2026-09-10", changedFields: ["schedule_graph"], source: "manual", reasonCode: "edit", browserReminderEnabled: false, emailReminderEnabled: false },
    ],
    reminders: "not_requested", notes: "not_requested", ...overrides,
  });
  beforeEach(() => {
    mocks.analysis.mockResolvedValue(snapshot());
    mocks.analysisRevision.mockResolvedValue("analysis-raw");
  });

  it("reads nothing without selected lanes and never requests undisclosed optional sources", async () => {
    const plain = await prepareCtx();
    expect(plain.analysisSource).toBeNull();
    expect(mocks.analysis).not.toHaveBeenCalled();
    const requested = await prepareCtx({ analysis: { includeReminders: true, includeNotes: true } });
    expect(mocks.analysis).toHaveBeenCalledWith(caller.client, expect.objectContaining({ includeReminders: false, includeNotes: false, behaviorIds: ["behavior-1"], historyStartLocalDate: "2026-08-03" }));
    expect(requested.analysisSource).toMatchObject({ reminders: { state: "not_requested" }, notes: { state: "not_requested" }, completeness: "complete" });
  });

  it("requests disclosed sources and projects opaque, schedule-segmented records", async () => {
    mocks.preferences.mockResolvedValue({ ...preferences, includeReminderHistory: true, includeNotes: true });
    mocks.analysis.mockResolvedValue(snapshot({ reminders: [], notes: [{ occurrenceId: "occ-1", behaviorId: "behavior-1", localDate: "2026-10-30", text: "  Rain  " }] }));
    const prepared = await prepareCtx({ analysis: { includeReminders: true, includeNotes: true } });
    expect(mocks.analysis).toHaveBeenCalledWith(caller.client, expect.objectContaining({ includeReminders: true, includeNotes: true }));
    const source = prepared.analysisSource!;
    expect(source.occurrences[0]).toMatchObject({ ref: "occurrence_occ-1", behaviorRef: "behavior_behavior-1", startTime: "12:30" });
    expect(source.configurationPeriods).toEqual({ state: "available", records: [
      expect.objectContaining({ ref: "configuration_cfg-1", startsSchedulePeriod: false }),
      expect.objectContaining({ ref: "configuration_cfg-2", startsSchedulePeriod: false }),
      expect.objectContaining({ ref: "configuration_cfg-3", startsSchedulePeriod: true }),
    ] });
    expect(source.notes).toEqual({ state: "available", records: [{ ref: "note_occ-1", occurrenceRef: "occurrence_occ-1", behaviorRef: "behavior_behavior-1", localDate: "2026-10-30", text: "Rain" }] });
    expect(JSON.stringify(source)).not.toMatch(/"occ-1"|"behavior-1"|"cfg-/);
  });

  it("marks capped sources and fences the analysis revision before delivery", async () => {
    mocks.analysis.mockResolvedValue(snapshot({ statusEvents: Array.from({ length: 20_001 }, (_, index) => ({ id: `e${index}`, occurrenceId: "occ-1", previousStatus: null, status: "completed", semantics: "explicit_user_mark", recordedAt: "2026-10-30T17:00:00Z", revisesEventId: null })) }));
    const prepared = await prepareCtx(lanes);
    expect(prepared.analysisSource?.statusEvents).toEqual({ state: "capped" });
    await expect(prepared.assertCurrent()).resolves.toBeUndefined();
    mocks.analysisRevision.mockResolvedValue("analysis-changed");
    await changed(prepared.assertCurrent());
  });

  it("rejects a timezone race and derives stable per-owner tip fingerprints", async () => {
    mocks.analysis.mockResolvedValueOnce(snapshot({ timezone: "Europe/Paris" }));
    await changed(prepareCtx(lanes));
    const finding = { laneId: "decision-debt", behaviorRef: "behavior_behavior-1", key: "unresolved", evidenceBand: "share:4" } as never;
    const first = await prepareCtx(lanes);
    const second = await prepareCtx(lanes);
    expect(first.tipFingerprint(finding)).toMatch(/^[0-9a-f]{64}$/);
    expect(first.tipFingerprint(finding)).toBe(second.tipFingerprint(finding));
    const other = await prepareCtx(lanes, { ...caller, user: { id: "owner-2" } } as CalendarCaller);
    expect(other.tipFingerprint(finding)).not.toBe(first.tipFingerprint(finding));
  });
});

const disclosed = dailyBriefPreferences({ allow: ["outlookCalendar", "hevy"] });
const sources = { calendars: true, recordedActivity: true, deadlineAt: Date.now() + 50_000 };
function connectedSources() {
  mocks.preferences.mockResolvedValue(disclosed);
  mocks.outlook.mockResolvedValue(connection("connected", 2, 3, ["b", "a"]));
  mocks.connector.mockResolvedValue(connection("connected", 5, 0));
}

describe("connected source fences (Tickets 239 and 306)", () => {
  beforeEach(connectedSources);

  it("never reads or requests new sources for callers that omit them, even when covered", async () => {
    await prepareCtx({ includeCalendar: true });
    expect(mocks.outlook).not.toHaveBeenCalled();
    expect(mocks.connector).not.toHaveBeenCalled();
    expect(captureInput()).not.toHaveProperty("connectorSources");
    expect(captureInput().authorization).not.toHaveProperty("outlookCalendar");
  });

  it("fences each covered source on the connection and selection read at the start", async () => {
    await prepareCtx({ includeCalendar: true, connectorSources: sources });
    const call = captureInput();
    expect(call.connectorSources).toEqual({ outlookCalendar: true, icloudCalendar: false, hevy: true, deadlineAt: sources.deadlineAt });
    expect(call.authorization).toMatchObject({
      outlookCalendar: { calendarIds: ["a", "b"], connectionGeneration: 2, selectionRevision: 3 },
      icloudCalendar: null,
      hevy: { connectionGeneration: 5 },
    });
  });

  it("covers a source reconnected or reselected after the choice, and skips a covered source with nothing to read", async () => {
    mocks.outlook.mockResolvedValue(connection("connected", 9, 8, ["a"]));
    await prepareCtx({ includeCalendar: true, connectorSources: sources });
    expect(captureInput().authorization.outlookCalendar).toEqual({ calendarIds: ["a"], connectionGeneration: 9, selectionRevision: 8 });
    mocks.outlook.mockResolvedValue(connection("connected", 9, 9));
    mocks.connector.mockResolvedValue(connection("disconnected", 6, 0));
    await prepareCtx({ includeCalendar: true, connectorSources: sources });
    expect(captureInput(1).connectorSources).toEqual({ outlookCalendar: false, icloudCalendar: false, hevy: false, deadlineAt: sources.deadlineAt });
  });

  it("never reads an excluded source", async () => {
    mocks.preferences.mockResolvedValue(dailyBriefPreferences({ allow: ["hevy"] }));
    await prepareCtx({ includeCalendar: true, connectorSources: sources });
    expect(mocks.outlook).not.toHaveBeenCalled();
    expect(captureInput().connectorSources).toMatchObject({ outlookCalendar: false, hevy: true });
    expect(captureInput().authorization.outlookCalendar).toBeNull();
  });

  it("drops calendar sources when the configuration excludes Calendar and leaves sources unread when the choice is off", async () => {
    await prepareCtx({ connectorSources: { ...sources, calendars: false } });
    expect(mocks.outlook).not.toHaveBeenCalled();
    expect(captureInput().connectorSources).toMatchObject({ outlookCalendar: false, hevy: true });
    mocks.preferences.mockResolvedValue(preferences);
    mocks.connector.mockClear();
    await prepareCtx({ includeCalendar: true, connectorSources: sources });
    expect(captureInput(1).connectorSources).toEqual({ outlookCalendar: false, icloudCalendar: false, hevy: false, deadlineAt: sources.deadlineAt });
    expect(mocks.connector).not.toHaveBeenCalled();
  });

  it.each([
    ["Outlook reconnect", () => mocks.outlook.mockResolvedValue(connection("connected", 3, 3, ["a", "b"]))],
    ["Outlook selection change", () => mocks.outlook.mockResolvedValue(connection("connected", 2, 4, ["a", "b"]))],
    ["Hevy disconnect", () => mocks.connector.mockResolvedValue(connection("disconnected", 6, 0))],
    ["choice turned off", () => mocks.preferences.mockResolvedValue({ ...disclosed, useConnectedSources: false, revision: 4 })],
    ["Hevy excluded", () => mocks.preferences.mockResolvedValue(dailyBriefPreferences({ allow: ["outlookCalendar"], revision: 4 }))],
  ])("rejects prepared output when a source changes before delivery: %s", async (_label, change) => {
    const prepared = await prepareCtx({ includeCalendar: true, connectorSources: sources });
    change();
    await changed(prepared.assertCurrent());
  });
});

describe("context fence for the device-model brief (Ticket 298)", () => {
  const fenceOf = (input: Parameters<typeof readBriefingContextFence>[1]) => readBriefingContextFence(caller, input, { signal, clock: now });
  const spec = { localDate: fixture.localDate, connectorSources: { calendars: true, recordedActivity: true }, analysis: null, travelConclusions: false };
  beforeEach(() => {
    connectedSources();
    mocks.travelSettings.mockResolvedValue(travelSettings);
    mocks.whereKinds.mockResolvedValue([{ id: "behavior-1", where_kind: "home", location_text: null }]);
  });

  it("returns plain-JSON fence inputs with the capture", async () => {
    const prepared = await prepareCtx({ includeCalendar: true, connectorSources: sources });
    expect(JSON.parse(JSON.stringify(prepared.fenceSpec))).toEqual(spec);
  });

  it("gives one stable digest for unchanged stored inputs without reading any provider snapshot", async () => {
    mocks.contexts.mockClear();
    const first = await fenceOf(spec);
    const second = await readBriefingContextFence(caller, spec, { signal, clock: () => now().add({ seconds: 30 }) });
    expect(second).toBe(first);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(mocks.contexts).not.toHaveBeenCalled();
  });

  it.each([
    ["Cadence revision", () => mocks.revision.mockResolvedValue("raw-revision-2")],
    ["timezone", () => mocks.timezone.mockResolvedValue("America/Chicago")],
    ["preferences revision", () => mocks.preferences.mockResolvedValue({ ...disclosed, revision: 9 })],
    ["Behavior set", () => mocks.ids.mockResolvedValue(["behavior-1", "behavior-2"])],
    ["Outlook selection", () => mocks.outlook.mockResolvedValue(connection("connected", 2, 4, ["a", "b"]))],
    ["Hevy connection", () => mocks.connector.mockResolvedValue(connection("disconnected", 6, 0))],
    ["Where", () => mocks.whereKinds.mockResolvedValue([{ id: "behavior-1", where_kind: "anywhere", location_text: null }])],
    ["travel settings", () => mocks.travelSettings.mockResolvedValue({ ...travelSettings, mode: "driving" })],
  ])("changes the digest when the %s changes", async (_label, change) => {
    const before = await fenceOf(spec);
    change();
    expect(await fenceOf(spec)).not.toBe(before);
  });

  it("fences the analysis revision only when lanes ran", async () => {
    const lanesSpec = { ...spec, connectorSources: null, analysis: { includeReminders: true, includeNotes: false } };
    mocks.analysisRevision.mockResolvedValue("analysis-1");
    const before = await fenceOf(lanesSpec);
    mocks.analysisRevision.mockResolvedValue("analysis-2");
    expect(await fenceOf(lanesSpec)).not.toBe(before);
    mocks.analysisRevision.mockClear();
    await fenceOf({ ...lanesSpec, analysis: null });
    expect(mocks.analysisRevision).not.toHaveBeenCalled();
  });
});
