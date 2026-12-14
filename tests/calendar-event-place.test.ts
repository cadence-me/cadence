import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { planningPlaceCatalog } from "@cadence/core/resolvers/alongside.resolver";
import { travelPlaceKey } from "@cadence/core/services/travel-place-key";
import { attachTimelineAlongside } from "@cadence/core/services/timeline-alongside";
import type { NormalizedExternalEvent } from "@cadence/core/types/day-progress";
import type { TimelineView } from "@cadence/core/types/timeline";
import { briefMoveCalendar, busyFromExternalEvents } from "@/lib/services/brief-moves.service";
import { calendarBusyFrom, type ChatCalendarEvent } from "@/lib/services/chat/chat-executor";
import { eventPlacesFromLocations, readPlanningPlaceCatalog } from "@/lib/services/planning-places.service";
import { calendarBusyFromEvents, calendarEventPlacesById } from "@/components/timeline/OccurrenceMoves";
import fs from "node:fs";
import path from "node:path";
import { planBriefPairingLines, planAlongsidePairings } from "@cadence/core/resolvers/alongside-pairing.resolver";
import { planBriefMoveLinesFromInputs } from "@cadence/core/resolvers/brief-move.resolver";
import { prepareBriefOpening } from "@/lib/services/brief-opening";
import { chatPairingProposal } from "@/lib/services/alongside-pairing.service";
import { briefEvalFixture } from "@/lib/services/advisor-eval/brief-fixtures";

// Ticket 384 (D37): each busy calendar event that reaches the free-slot rule carries one
// coarse place, Home, a saved place's key or unknown, computed where the location text
// already is. With CADENCE_ALONGSIDE off nothing is read and nothing changes.

const HOME_TEXT = "12 Elm Street";
const OFFICE_TEXT = "Acme Office";
const catalog = planningPlaceCatalog({ homeText: HOME_TEXT, placeTexts: [OFFICE_TEXT] });
const OFFICE = { kind: "place" as const, placeKey: travelPlaceKey(OFFICE_TEXT) };
const ON = { CADENCE_ALONGSIDE: "on" };

function externalEvent(id: string, location: string, startAt = "2026-11-25T15:00:00Z", endAt = "2026-11-25T16:00:00Z"): NormalizedExternalEvent {
  return {
    id, providerEventId: id, logicalInstanceId: `logical-${id}`, calendarId: "calendar-1", source: "google_calendar", calendarName: "Work",
    sourceTimezone: "UTC", sourceTimezoneFallback: "request", state: "confirmed", availability: "busy", currentUserResponse: null,
    revision: { availability: "unavailable", providerUpdatedAt: null, providerEtag: null }, title: id, description: "", location,
    sourceUrl: null, fieldAvailability: {}, detailCompleteness: {}, organizer: null, attendees: null, attendeesOmitted: false,
    conference: null, recurrence: null, attachments: null,
    kind: "timed", startAt, endAt, endUnspecified: false, duration: { kind: "known", seconds: 3600 },
  } as NormalizedExternalEvent;
}

/** A Supabase stand-in that answers the two catalog reads and records which tables were read. */
function catalogClient(rows: Readonly<{ home: string | null; places: readonly (string | null)[]; fail?: boolean }>) {
  const tables: string[] = [];
  const client = {
    from(table: string) {
      tables.push(table);
      const result = rows.fail ? { data: null, error: new Error("refused") }
        : table === "travel_settings" ? { data: { base_location_text: rows.home }, error: null }
          : { data: rows.places.map((location_text) => ({ location_text })), error: null };
      const chain = {
        select: () => chain, eq: () => chain,
        maybeSingle: async () => result,
        then: (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve),
      };
      return chain;
    },
  };
  return { client: client as never, tables };
}

describe("readPlanningPlaceCatalog", () => {
  it("reads nothing while CADENCE_ALONGSIDE is off", async () => {
    const { client, tables } = catalogClient({ home: HOME_TEXT, places: [OFFICE_TEXT] });
    expect(await readPlanningPlaceCatalog(client, "user-1", {})).toBeNull();
    expect(tables).toEqual([]);
  });

  it("keys Home and the place-Where Behaviors' texts, keeping no text", async () => {
    const { client, tables } = catalogClient({ home: HOME_TEXT, places: [OFFICE_TEXT, null, OFFICE_TEXT.toUpperCase()] });
    const read = await readPlanningPlaceCatalog(client, "user-1", ON);
    expect(read).toEqual(catalog);
    expect(JSON.stringify(read)).not.toMatch(/Elm|Acme/i);
    expect(tables.sort()).toEqual(["behaviors", "travel_settings"]);
  });

  it("is no catalog when a read fails, so every event stays unknown", async () => {
    expect(await readPlanningPlaceCatalog(catalogClient({ home: null, places: [], fail: true }).client, "user-1", ON)).toBeNull();
    expect(eventPlacesFromLocations(new Map([["e1", HOME_TEXT]]), null).size).toBe(0);
  });
});

describe("server-read events (Yes, Other time, Accept all, Re-plan, Re-check)", () => {
  const events = [externalEvent("home", HOME_TEXT), externalEvent("office", "acme office"), externalEvent("cafe", "Corner Cafe"), externalEvent("none", "")];

  it("label each event from the read's own location text", () => {
    const busy = busyFromExternalEvents(events, catalog);
    expect(busy.map((event) => event.eventPlace ?? null)).toEqual([{ kind: "home" }, OFFICE, null, null]);
  });

  it("are unchanged without a catalog (flag off)", () => {
    const busy = busyFromExternalEvents(events);
    expect(busy.every((event) => !("eventPlace" in event))).toBe(true);
    expect(busy[0]).toEqual({ ref: "google_calendar:calendar-1:home", start: Temporal.Instant.from("2026-11-25T15:00:00Z"),
      end: Temporal.Instant.from("2026-11-25T16:00:00Z"), title: "home" });
  });
});

describe("the Daily Brief plan's context events", () => {
  const context = {
    connectors: [{ source: "google_calendar", state: "current", complete: true, events: [
      { ref: "event_a", interval: { kind: "timed", startAt: "2026-11-25T15:00:00Z", endAt: "2026-11-25T16:00:00Z" }, state: "confirmed", availability: "busy", currentUserResponse: null },
      { ref: "event_b", interval: { kind: "timed", startAt: "2026-11-25T17:00:00Z", endAt: "2026-11-25T18:00:00Z" }, state: "confirmed", availability: "busy", currentUserResponse: null },
    ] }],
  } as never;

  it("get places from the same read's location sidecar, by event ref", () => {
    const places = eventPlacesFromLocations(new Map([["event_a", "Acme Office"], ["event_b", "Somewhere new"]]), catalog);
    const calendar = briefMoveCalendar(context, undefined, places);
    expect(calendar.busy.map((event) => event.eventPlace ?? null)).toEqual([OFFICE, null]);
  });

  it("are unchanged without one", () => {
    expect(briefMoveCalendar(context).busy.every((event) => !("eventPlace" in event))).toBe(true);
  });
});

describe("Chat's busy times", () => {
  const chatEvent = (location: string | null): ChatCalendarEvent => ({ title: "Team sync", calendar: "Work", source: "outlookCalendar",
    start: "2026-11-25T15:00:00Z", end: "2026-11-25T16:00:00Z", all_day: false, location, busy: true });

  it("label each event from the location the read returned", () => {
    expect(calendarBusyFrom([chatEvent(OFFICE_TEXT), chatEvent(HOME_TEXT), chatEvent(null)], catalog).map((event) => event.eventPlace ?? null))
      .toEqual([OFFICE, { kind: "home" }, null]);
  });

  it("are unchanged without a catalog", () => {
    expect(calendarBusyFrom([chatEvent(OFFICE_TEXT)])).toEqual([{ ref: "chat:0", start: Temporal.Instant.from("2026-11-25T15:00:00Z"),
      end: Temporal.Instant.from("2026-11-25T16:00:00Z") }]);
  });
});

describe("device-sent events (the Timeline's Move for today)", () => {
  const events = [externalEvent("office", OFFICE_TEXT), externalEvent("unknown", "Somewhere new")];

  it("carry a place only while the view has planningPlaces, and never the location text", () => {
    const busy = calendarBusyFromEvents(events, catalog);
    expect(busy).toEqual([
      { start: "2026-11-25T15:00:00Z", end: "2026-11-25T16:00:00Z", ref: "office", eventPlace: OFFICE },
      { start: "2026-11-25T15:00:00Z", end: "2026-11-25T16:00:00Z", ref: "unknown" },
    ]);
    expect(JSON.stringify(busy)).not.toMatch(/Acme|Somewhere/i);
    expect(calendarBusyFromEvents(events)).toEqual([
      { start: "2026-11-25T15:00:00Z", end: "2026-11-25T16:00:00Z", ref: "office" },
      { start: "2026-11-25T15:00:00Z", end: "2026-11-25T16:00:00Z", ref: "unknown" },
    ]);
    expect([...calendarEventPlacesById(events, catalog)]).toEqual([["office", OFFICE]]);
    expect(calendarEventPlacesById(events, null).size).toBe(0);
  });
});

describe("the Timeline view's planningPlaces", () => {
  const view = { timezone: "UTC", todayLocalDate: "2026-11-25", visibleFutureDays: 0, maxFutureDays: 0, nextFutureDays: null,
    needsDecision: { daySections: [] }, daySections: [] } as unknown as TimelineView;

  it("rides along only when a row is alongside", () => {
    expect(attachTimelineAlongside(view, { b1: { source: "person", where: { kind: "home" } } }, new Set(), catalog).planningPlaces).toEqual(catalog);
    expect("planningPlaces" in attachTimelineAlongside(view, {}, new Set(["b1"]), catalog)).toBe(false);
    expect("planningPlaces" in attachTimelineAlongside(view, { b1: { source: "person" } })).toBe(false);
  });
});

// Ticket 384 (D37): a calendar event's coarse place (Home, a saved place's key or
// unknown) is for the free-slot rule only and lives for one request. It is never stored,
// logged or sent to a model, and travel code never reads it.
//
// This scan pins that boundary: only the modules listed below may name the label, the
// catalog of place keys or the location sidecar. Model-input builders, stored and wire
// shapes, repositories, logging, MCP outputs and travel code must not.

const root = path.resolve(__dirname, "..");
const SCAN_ROOTS = ["app", "components", "lib", "packages", "apps/desktop/src", "integrations", "supabase"];
const SOURCE_FILE = /\.(ts|tsx|mts|cts|js|mjs|sql)$/;
const SKIPPED = new Set(["node_modules", ".next", ".astro", "dist", "build", "target", "gen"]);

function sourceFiles(relative: string): string[] {
  const full = path.join(root, relative);
  if (!fs.existsSync(full)) return [];
  if (fs.statSync(full).isFile()) return SOURCE_FILE.test(relative) ? [relative] : [];
  return fs.readdirSync(full, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isSymbolicLink() || (entry.isDirectory() && SKIPPED.has(entry.name))) return [];
    return sourceFiles(path.posix.join(relative, entry.name));
  });
}

const files = SCAN_ROOTS.flatMap(sourceFiles).sort();
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");

/** The label, the place-key catalog, and the in-memory location sidecar, by name. */
const LABEL = /\b(eventPlaces?|calendarEventPlace|CalendarEventPlace|parseCalendarEventPlace|calendarEventPlacesById|planningPlaceCatalog|PlanningPlaceCatalog|planningPlaces|readPlanningPlaceCatalog|eventPlacesFromLocations|MovePlanningPlacesContext|eventLocations)\b/;

/** The only modules that may name it: the rule, the free-slot planners, and the request paths that compute it. */
const READERS = new Set([
  // The rule and the free-slot planners (pure).
  "packages/core/src/resolvers/alongside.resolver.ts",
  "packages/core/src/resolvers/brief-move.resolver.ts",
  "packages/core/src/resolvers/move.resolver.ts",
  "packages/core/src/resolvers/timeline-context.resolver.ts",
  // The Timeline view's keys, attached only while a row is alongside (web and Mac).
  "packages/core/src/types/timeline.ts",
  "packages/core/src/services/timeline-alongside.ts",
  "lib/services/timeline.service.ts",
  "apps/desktop/src/local-timeline.service.ts",
  // Server reads: the catalog, the brief's server-read events, and the brief's own Calendar read.
  "lib/services/planning-places.service.ts",
  "lib/services/brief-moves.service.ts",
  "lib/services/advisor-day-context.service.ts",
  "lib/services/briefing-account-context.service.ts",
  "lib/services/daily-brief.service.ts",
  // Slot checks that carry an event's place into the rule.
  "lib/services/occurrence-move.service.ts",
  "lib/services/opportunity-integration.service.ts",
  "lib/services/chat/chat-executor.ts",
  // The web Timeline computes the label on the device and its Server Action reads it.
  "components/timeline/OccurrenceMoves.tsx",
  "components/timeline/DayProgressTimeline.tsx",
  "app/(app)/timeline/move-actions.ts",
  // Offline eval fixtures and the chat eval's stand-in executor (its results never carry it).
  "lib/services/advisor-eval/brief-fixtures.ts",
  "lib/services/chat-eval/fake-tools.ts",
]);

/** Model-input builders, stored and wire shapes, repositories, logs and MCP outputs. */
const FORBIDDEN = [
  /^lib\/services\/brief-opening\.ts$/,
  /^lib\/services\/daily-brief-consumer\.ts$/,
  /^lib\/services\/daily-brief-instructions\.ts$/,
  /^lib\/services\/chat\/(?!chat-executor\.ts$)/,
  /^lib\/services\/chat-eval\/(?!fake-tools\.ts$)/,
  /^packages\/core\/src\/services\/advisor-day-context\.ts$/,
  /^packages\/core\/src\/types\/advisor-day-context\.ts$/,
  /^packages\/core\/src\/types\/brief-moves\.ts$/,
  /^packages\/core\/src\/services\/description-duration\.ts$/,
  /^packages\/core\/src\/integration\//,
  /^lib\/integrations\//,
  /^lib\/db\//,
  /^lib\/monitoring\//,
  /^supabase\//,
  /^apps\/desktop\/src-tauri\//,
  /(^|\/)[^/]*(travel|departure|leave-reminder|LeaveReminder|Travel|Departure)[^/]*$/,
];

describe("calendar event place boundary", () => {
  it("lets only the listed modules name the label", () => {
    const named = files.filter((file) => LABEL.test(read(file)));
    expect(named).toEqual(expect.arrayContaining([...READERS]));
    expect(named.filter((file) => !READERS.has(file))).toEqual([]);
  });

  it("keeps it out of model-input builders, stored shapes, repositories, logs, MCP outputs and travel code", () => {
    expect([...READERS].filter((file) => FORBIDDEN.some((pattern) => pattern.test(file)))).toEqual([]);
    expect(files.filter((file) => FORBIDDEN.some((pattern) => pattern.test(file)) && LABEL.test(read(file)))).toEqual([]);
  });

  it("never logs it", () => {
    const logged = [...READERS].flatMap((file) => read(file).split("\n")
      .filter((line) => LABEL.test(line) && /console\.|logConnectorRead|reportMonitoringEvent|logger\./.test(line))
      .map((line) => `${file}: ${line.trim()}`));
    expect(logged).toEqual([]);
  });

  it("leaves no label in the brief's lines, the words request or Chat's pairing result", () => {
    const fixture = briefEvalFixture("alongside_event_place");
    const key = fixture.plan.calendarBusy.find((event) => event.eventPlace)!.eventPlace!;
    expect(key).toMatchObject({ kind: "place" });
    const moves = planBriefMoveLinesFromInputs(fixture.plan).candidates;
    const lines = [...moves, ...planBriefPairingLines({ ...fixture.plan, evidence: fixture.pairing! }, moves)];
    expect(lines.some((line) => line.reasonCode === "alongside_pairing")).toBe(true);
    const placeKey = (key as { placeKey: string }).placeKey;
    const opening = prepareBriefOpening({ context: fixture.context, lines, conflicts: [], calendar: fixture.plan.calendar, now: fixture.now });
    for (const value of [lines, opening]) {
      const text = JSON.stringify(value);
      expect(text).not.toContain("eventPlace");
      expect(text).not.toContain(placeKey);
    }
    const chat = planAlongsidePairings({ ...fixture.plan, evidence: fixture.pairing! }).map((pairing) => chatPairingProposal(pairing, fixture.plan.timezone));
    expect(chat.length).toBeGreaterThan(0);
    expect(JSON.stringify(chat)).not.toContain("eventPlace");
    expect(JSON.stringify(chat)).not.toContain(placeKey);
    expect(Temporal.Instant.from(chat[0]!.start_at)).toBeInstanceOf(Temporal.Instant);
  });
});
