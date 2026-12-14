import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { briefMoveItemBlocks, briefMoveRoutineMembers, planBriefMoveLinesFromInputs, type BriefMoveDayItem, type BriefMovePlanInputs } from "@cadence/core/resolvers/brief-move.resolver";
import { planBriefing } from "@cadence/core/resolvers/briefing-plan.resolver";
import { validateAdvisorDayContext } from "@cadence/core/services/advisor-day-context";
import type { AdvisorCalendarEvent, AdvisorDayContextV1, AdvisorOccurrence, AdvisorDayContext } from "@cadence/core/types/advisor-day-context";
import type { BriefingPlanInput } from "@cadence/core/types/briefing-plan";
import { resolveDepartureModel } from "@cadence/core/resolvers/departure.resolver";
import { buildTravelEventRevisionFingerprint } from "@cadence/core/resolvers/travel-horizon.resolver";
import { resolveTravelEvidence, resolveTravelPlan } from "@cadence/core/resolvers/travel.resolver";
import { overlapsTravelSpans, projectBriefTravelGuidance, type BriefTravelEvidence } from "@cadence/core/services/brief-travel-guidance";
import type { AdvisorTravelContext } from "@cadence/core/types/briefing-travel";
import type { DepartureStop } from "@cadence/core/types/departure";
import { withSuppliedConclusions } from "@/lib/services/briefing-account-context.service";

describe("brief-routine-moves", () => {
  // A routine's steps that follow its time are one block in the Daily Brief: they never
  // collide with each other, they occupy the routine's time for their summed length,
  // and one line moves them together.

  const TZ = "America/New_York";
  const DAY = "2026-11-18";
  const local = (time: string) => Temporal.PlainDateTime.from(`${DAY}T${time}`).toZonedDateTime(TZ).toInstant();

  function item(id: string, start: string, minutes: number, extra: Partial<BriefMoveDayItem> = {}): BriefMoveDayItem {
    const begin = local(start);
    return {
      occurrenceId: id, behaviorId: `b-${id}`, title: id, status: "unresolved", localDate: DAY, scheduleKind: "exact",
      start: begin, end: begin.add({ minutes }), length: { minutes, source: "behavior_duration", assumed: false },
      alongside: false, revision: `rev-${id}`, behaviorRevision: `brev-${id}`, ...extra,
    };
  }

  const step = (id: string, order: number, extra: Partial<BriefMoveDayItem> = {}) => item(id, "09:00", 10, {
    routine: { parentBehaviorId: "skin", parentTitle: "Skin routine", inheritParentSchedule: true, stepOrder: order }, ...extra,
  });
  const routine = () => [step("retinol", 2), step("cerave", 0), step("facewash", 1)];

  function plan(overrides: Partial<BriefMovePlanInputs>) {
    return planBriefMoveLinesFromInputs({
      localDate: DAY, timezone: TZ, now: local("08:00"), items: [], calendarBusy: [], calendar: "current", travel: null,
      declinedToday: new Set(), neverMoveBehaviorIds: new Set(), ...overrides,
    });
  }

  describe("brief move lines for routines", () => {
    it("never reads a routine's own steps as overlapping each other", () => {
      expect(plan({ items: routine() }).candidates).toEqual([]);
    });

    it("offers one line that moves every step, past a calendar event, for the summed length", () => {
      const meeting = { ref: "cal-1", title: "Standup", start: local("09:00"), end: local("09:30") };
      const { candidates } = plan({ items: routine(), calendarBusy: [meeting] });
      expect(candidates).toHaveLength(1);
      expect(candidates[0]).toMatchObject({
        occurrenceId: "cerave", title: "Skin routine", reasonCode: "calendar_overlap",
        length: { minutes: 30 }, routine: { parentBehaviorId: "skin", title: "Skin routine", occurrenceIds: ["cerave", "facewash", "retinol"] },
      });
      const to = Temporal.Instant.from(candidates[0]!.to.startAt);
      // The whole 30 minutes keeps the 10-minute gap from the meeting, before or after it.
      const end = to.add({ minutes: 30 });
      expect(Temporal.Instant.compare(end, local("08:50")) <= 0 || Temporal.Instant.compare(to, local("09:40")) >= 0).toBe(true);
      expect(candidates[0]!.to.endAt).toBe(to.add({ minutes: 30 }).toString());
    });

    it("holds the routine when the person said No to one of its steps today", () => {
      const meeting = { ref: "cal-1", start: local("09:00"), end: local("09:30") };
      expect(plan({ items: routine(), calendarBusy: [meeting], declinedToday: new Set(["retinol"]) }).candidates).toEqual([]);
    });

    it("still reads a step with its own schedule as a separate item", () => {
      const own = step("retinol", 2, { routine: { parentBehaviorId: "skin", parentTitle: "Skin routine", inheritParentSchedule: false, stepOrder: 2 } });
      const { candidates } = plan({ items: [step("cerave", 0), step("facewash", 1), own] });
      expect(candidates.map((candidate) => [candidate.occurrenceId, candidate.reasonCode, candidate.routine ?? null])).toEqual([["retinol", "item_overlap", null]]);
    });

    it("blocks other items for the routine's summed length and never blocks a step's own move", () => {
      const items = [...routine(), item("walk", "11:00", 30)];
      const forWalk = briefMoveItemBlocks(items, "walk");
      expect(forWalk).toEqual([expect.objectContaining({ ref: "cerave", title: "Skin routine", start: local("09:00"), end: local("09:30") })]);
      expect(briefMoveItemBlocks(items, "facewash").map((block) => block.ref)).toEqual(["walk"]);
      expect(briefMoveRoutineMembers(items, "retinol").map((member) => member.occurrenceId)).toEqual(["cerave", "facewash", "retinol"]);
      expect(briefMoveRoutineMembers(items, "walk").map((member) => member.occurrenceId)).toEqual(["walk"]);
    });

    it("leaves a step that was done or moved on its own out of the block", () => {
      const items = [step("cerave", 0), step("facewash", 1, { status: "completed" }), step("retinol", 2, { start: local("21:00"), end: local("21:10") })];
      expect(briefMoveRoutineMembers(items, "cerave").map((member) => member.occurrenceId)).toEqual(["cerave"]);
    });
  });

  describe("Daily Brief planner and day context for routines", () => {
    const at = "2026-09-20T09:00:00Z";
    const occurrence = (ref: string, order: number, scheduledFor = at): AdvisorOccurrence => ({
      ref, behaviorRef: `behavior-${ref}`, title: ref, status: "unresolved", localDate: "2026-09-20", scheduledFor,
      schedule: { kind: "exact", startTime: "09:00:00", endTime: null },
      duration: { kind: "known", seconds: 600, source: "behavior_default", sampleCount: 0, lookbackDays: 90 },
      routine: { parentBehaviorRef: "behavior-skin", parentTitle: "Skin routine", inheritParentSchedule: true, stepOrder: order },
    });
    const steps = [occurrence("cerave", 0), occurrence("facewash", 1), occurrence("retinol", 2)];

    function context(occurrences: AdvisorOccurrence[], events: AdvisorCalendarEvent[] = []): AdvisorDayContextV1 {
      return {
        version: "1.0", snapshotId: "snapshot-1", accountRef: "account-1", localDate: "2026-09-20", timezone: "UTC",
        dayStartAt: "2026-09-20T00:00:00Z", dayEndAt: "2026-09-21T00:00:00Z", capturedAt: "2026-09-20T08:00:00Z", expiresAt: "2026-09-20T08:04:00Z",
        status: "complete", authority: "read_only", grantGeneration: 1,
        cadence: {
          observedAt: "2026-09-20T08:00:00Z", revision: "cadence-1", coverage: "complete", occurrences,
          history: {
            lookbackDays: 90, startLocalDate: "2026-06-22", endLocalDateExclusive: "2026-09-20", completeness: "complete", reason: null,
            behaviors: occurrences.map((row) => ({ behaviorRef: row.behaviorRef, completedCount: 0, notCompletedCount: 0, unresolvedCount: 0 })),
          },
        },
        connectors: [{
          source: "google_calendar", state: "current", complete: true, fetchedAt: "2026-09-20T08:00:00Z", connectionGeneration: 1, selectionRevision: 1,
          schemaVersion: "1.0.0", adapterVersion: "google-calendar-v1",
          coverage: [{ calendarRef: "calendar-1", startLocalDate: "2026-09-20", endLocalDate: "2026-09-20", paginationComplete: true }],
          failure: null, events,
        }],
      };
    }

    function input(ctx: AdvisorDayContextV1, movable: readonly string[]): BriefingPlanInput {
      const window = { kind: "timed" as const, startAt: "2026-09-20T08:30:00Z", endAt: "2026-09-20T12:00:00Z", duration: { kind: "known" as const, seconds: 12_600 } };
      return {
        context: ctx, now: "2026-09-20T08:01:00Z", configurationRevision: "config-1", alternatives: 3,
        allowedSuggestionTypes: ["recap", "priority", "schedule"], fixedCommitmentsComplete: true, permittedWindows: [window],
        movableOccurrences: movable.map((occurrenceRef) => ({ occurrenceRef, permittedWindows: [window] })),
        policy: { bufferMinutes: 0, preference: "earliest" },
      };
    }

    it("finds no overlap between a routine's steps at one time", () => {
      const plan = planBriefing(input(context(steps), []));
      expect(plan.dayEvidence.findings.filter((finding) => finding.kind === "known_overlap")).toEqual([]);
    });

    it("plans the routine once, from its first step, for the summed length", () => {
      const meeting = {
        ref: "standup", calendarRef: "calendar-1", logicalInstanceRef: "instance-standup", revision: "rev-standup",
        interval: { kind: "timed" as const, startAt: "2026-09-20T09:00:00Z", endAt: "2026-09-20T09:30:00Z", duration: { kind: "known" as const, seconds: 1_800 } },
        sourceTimezone: "UTC", sourceTimezoneFallback: "none" as const, state: "confirmed" as const, availability: "busy" as const,
        currentUserResponse: "accepted" as const, recurrence: null,
      };
      const plan = planBriefing(input(context(steps, [meeting]), ["cerave", "facewash", "retinol"]));
      expect(new Set(plan.options.map((option) => option.occurrenceRef))).toEqual(new Set(["cerave"]));
      expect(plan.options[0]!.intervals.proposed.duration).toEqual({ kind: "known", seconds: 1_800 });
      expect(plan.options[0]!.constraints.fixedOccurrenceRefs).toEqual([]);
      expect(plan.rejections.filter((rejection) => rejection.code === "routine_moves_together").map((rejection) => rejection.occurrenceRef))
        .toEqual(["facewash", "retinol"]);
    });

    it("accepts a routine on an occurrence and refuses unknown routine keys", () => {
      expect(validateAdvisorDayContext(context(steps)).cadence.occurrences[0]!.routine).toEqual(steps[0]!.routine);
      const extra = context([{ ...steps[0]!, routine: { ...steps[0]!.routine!, parentId: "raw-id" } as never }]);
      expect(() => validateAdvisorDayContext(extra)).toThrow(/routine/);
    });
  });
});

describe("brief-travel-guidance", () => {
  // Dentist 15:00–16:00Z. Outbound leg leaves 14:30Z; return leg leaves 16:10Z; walk occurrence 14:45Z collides with outbound travel.
  const provenance = { originRef: "o", originSource: "device", originRevision: "1", destinationRef: "d", destinationSource: "calendar", destinationRevision: "1", grantRevision: "g" } as never;
  const estimate = (departureAt: string, arrivalAt: string, expiresAt = "2026-09-21T15:30:00Z") => ({
    durationSeconds: 1800, departureAt, arrivalAt, warnings: [], fallback: false, attribution: "Google Maps", observedAt: "2026-09-21T13:00:00Z", expiresAt,
  });
  function evidence(overrides: Partial<BriefTravelEvidence> = {}): BriefTravelEvidence {
    return {
      version: "1.0" as never, journeyRef: "journey",
      legs: [
        { leg: { id: "leg-out", role: "outbound", journeyRef: "journey", originCommitmentRef: null, destinationCommitmentRef: "event-dentist", mode: "driving", readyAt: "2026-09-21T13:00:00Z", provenance }, state: "current", estimate: estimate("2026-09-21T14:30:00Z", "2026-09-21T15:00:00Z"), reason: null },
        { leg: { id: "leg-back", role: "return", journeyRef: "journey", originCommitmentRef: "event-dentist", destinationCommitmentRef: null, mode: "driving", readyAt: "2026-09-21T16:00:00Z", provenance }, state: "current", estimate: estimate("2026-09-21T16:10:00Z", "2026-09-21T16:40:00Z"), reason: null },
      ],
      segments: [
        { id: "seg-route", kind: "route", startAt: "2026-09-21T14:30:00Z", endAt: "2026-09-21T15:00:00Z", sourceRefs: ["event-dentist"], legId: "leg-out" },
        { id: "seg-event", kind: "commitment", startAt: "2026-09-21T15:00:00Z", endAt: "2026-09-21T16:00:00Z", sourceRefs: ["event-dentist"], legId: null },
      ],
      occupiedSpans: [{ startAt: "2026-09-21T14:30:00Z", endAt: "2026-09-21T16:40:00Z", segmentIds: ["seg-route", "seg-event"] }],
      collisions: [{ candidateRef: "occ-walk", segmentIds: ["seg-route"], travelCreated: true }, { candidateRef: "event-dentist", segmentIds: ["seg-event"], travelCreated: false }],
      completeTrip: true, finalAvailabilityAt: "2026-09-21T16:40:00Z",
      ...overrides,
    };
  }
  const labels = new Map([["event-dentist", "Dentist"], ["occ-walk", "Walk"]]);
  const TZ = "America/New_York";
  const DENTIST: DepartureStop = { ref: "event-dentist", label: "Dentist", startAt: "2026-09-21T15:00:00Z", endAt: "2026-09-21T16:00:00Z" };
  /** Ticket 272: the guidance reads the departure model for the same evidence and clock, as the Timeline does. */
  function departureFor(value: BriefTravelEvidence | null, now: string, stops: readonly DepartureStop[] = [DENTIST]) {
    return resolveDepartureModel({ evidence: value, stops, now, timezone: TZ, arrivalBufferSeconds: 0, preparationSeconds: 0, pausedUntil: null });
  }
  const input = (value: BriefTravelEvidence | null, now = "2026-09-21T13:10:00Z") => ({ evidence: value, departure: departureFor(value, now),
    localDate: "2026-09-21", now, timezone: TZ, labels, behaviorRefs: new Set(["occ-walk"]) });
  const phrases = (value: ReturnType<typeof projectBriefTravelGuidance>) => value?.items.map((item) => item.phrase) ?? [];

  describe("brief travel guidance", () => {
    it("projects travel-created Behavior overlaps, departures and the return from existing evidence", () => {
      const guidance = projectBriefTravelGuidance({ ...input(evidence()), options: [
        { id: "option-crowded", startAt: "2026-09-21T16:20:00Z", endAt: "2026-09-21T16:50:00Z" },
        { id: "option-clear", startAt: "2026-09-21T17:00:00Z", endAt: "2026-09-21T17:30:00Z" },
      ] });
      expect(guidance).toEqual({
        localDate: "2026-09-21", observedAt: "2026-09-21T13:00:00Z", expiresAt: "2026-09-21T15:30:00Z", attribution: "Google Maps",
        items: [
          { kind: "overlap", phrase: "Travel to Dentist overlaps Walk.", weather: null },
          { kind: "departure", phrase: "Leave by 10:30 AM for Dentist · driving, arrive 11:00 AM.", weather: null },
          { kind: "return", phrase: "Back around 12:40 PM.", weather: null },
        ],
        conflictingOptionIds: ["option-crowded"],
        occupiedSpans: [{ startAt: "2026-09-21T14:30:00Z", endAt: "2026-09-21T16:40:00Z" }],
        weather: null,
      });
    });

    it("withholds only the final return without a base and never treats unknown travel as free", () => {
      const withoutBase = evidence({ legs: [evidence().legs[0]!], completeTrip: false, finalAvailabilityAt: null });
      const guidance = projectBriefTravelGuidance(input(withoutBase))!;
      expect(phrases(guidance)).toEqual([
        "Travel to Dentist overlaps Walk.",
        "Leave by 10:30 AM for Dentist · driving, arrive 11:00 AM.",
        "Return time unknown.",
      ]);
      expect(overlapsTravelSpans({ startAt: "2026-09-21T16:00:00Z", endAt: "2026-09-21T16:30:00Z" }, guidance.occupiedSpans)).toBe(true);
    });

    it("marks an expired estimate as the last estimate instead of withdrawing it (Ticket 272, D1)", () => {
      // Expiry is 15:30Z; at 13:40Z with an estimate expiring at 13:05Z the leave time stays, marked.
      const expired = evidence({ legs: evidence().legs.map((item) => ({ ...item, estimate: { ...item.estimate!, expiresAt: "2026-09-21T13:05:00Z" } })) });
      const guidance = projectBriefTravelGuidance(input(expired, "2026-09-21T13:40:00Z"))!;
      expect(phrases(guidance)).toEqual([
        "Travel to Dentist overlaps Walk.",
        "Last estimate: leave by 10:30 AM for Dentist · checked 9:00 AM.",
        "Back around 12:40 PM.",
      ]);
      expect(guidance.observedAt).toBe("2026-09-21T13:00:00Z");
      // A stale leg keeps its last estimate too.
      const stale = evidence({ legs: evidence().legs.map((item) => ({ ...item, state: "stale" as const })) });
      expect(phrases(projectBriefTravelGuidance(input(stale)))).toContain("Last estimate: leave by 10:30 AM for Dentist · checked 9:00 AM.");
      expect(projectBriefTravelGuidance(input(null))).toBeNull();
    });

    it("shows a late trip as late instead of dropping it (Ticket 264 verification)", () => {
      // The route arrives after the planned arrival. At 14:32Z the leave time has just passed.
      const legs = evidence().legs.map((item) => item.leg.role === "outbound" ? { ...item, late: true,
        estimate: { ...item.estimate!, departureAt: "2026-09-21T14:30:00Z", arrivalAt: "2026-09-21T15:10:00Z" } } : item);
      expect(phrases(projectBriefTravelGuidance(input(evidence({ legs }), "2026-09-21T14:32:00Z")))).toContain("You may arrive late at Dentist: arrive 11:10 AM.");
      // On time, but the clock is 10 minutes past the leave time: still shown, as a rough arrival.
      expect(phrases(projectBriefTravelGuidance(input(evidence(), "2026-09-21T14:40:00Z")))).toContain("If you haven't left for Dentist yet, you'd arrive about 11:10 AM.");
      // Once the trip has arrived, the model drops it and so does the brief.
      expect(projectBriefTravelGuidance(input(evidence(), "2026-09-21T15:05:00Z"))!.items.some((item) => item.kind === "departure")).toBe(false);
    });

    it("shows the trip home from the model once it is the next trip", () => {
      const fresh = evidence({ legs: evidence().legs.map((item) => ({ ...item, estimate: { ...item.estimate!, expiresAt: "2026-09-21T17:00:00Z" } })) });
      expect(phrases(projectBriefTravelGuidance(input(fresh, "2026-09-21T15:45:00Z")))).toEqual(["Head home in 25 minutes, by 12:10 PM · driving, home by 12:40 PM."]);
    });

    it("changes the travel event revision fingerprint when only event.location changes", () => {
      const base = {
        source: "google_calendar",
        calendarId: "primary",
        eventId: "evt-1",
        startAt: "2026-09-21T15:00:00Z",
        endAt: "2026-09-21T16:00:00Z",
        location: "123 Main St",
        status: "confirmed",
        availability: "busy",
      };
      const same = buildTravelEventRevisionFingerprint(base);
      const moved = buildTravelEventRevisionFingerprint({ ...base, location: "456 Oak Ave" });
      const cleared = buildTravelEventRevisionFingerprint({ ...base, location: null });
      expect(moved).not.toBe(same);
      expect(cleared).not.toBe(same);
      expect(moved).not.toBe(cleared);
      // After expiry the line stays, marked.
      expect(phrases(projectBriefTravelGuidance(input(evidence(), "2026-09-21T15:45:00Z")))).toEqual(["Last estimate: head home 12:10 PM · checked 9:00 AM."]);
      // After the trip home arrives nothing is left to say.
      expect(phrases(projectBriefTravelGuidance(input(evidence(), "2026-09-21T16:45:00Z")))).toEqual([]);
    });

    it("matches located calendar event fingerprint via eventLocationsByRef sidecar on location-stripped AdvisorDayContext and rejects when location changes", () => {
      const makeOpaqueRef = (kind: string, value: string) => `${kind}_${value}`;
      const eventRef = makeOpaqueRef("event", "primary\0evt-1");
      const fingerprint = buildTravelEventRevisionFingerprint({
        source: "google_calendar",
        calendarId: "primary",
        eventId: "evt-1",
        startAt: "2026-09-21T15:00:00Z",
        endAt: "2026-09-21T16:00:00Z",
        location: "123 Main St",
        status: "confirmed",
        availability: "busy",
      });
      const strippedContext = {
        connectors: [
          {
            source: "google_calendar",
            state: "current",
            complete: true,
            events: [
              {
                ref: eventRef,
                revision: "revision_evt-1",
                interval: { kind: "timed", startAt: "2026-09-21T15:00:00Z", endAt: "2026-09-21T16:00:00Z" },
                state: "confirmed",
                availability: "busy",
                // Note: location is intentionally omitted on AdvisorDayContext events!
              },
            ],
          },
        ],
      } as unknown as AdvisorDayContext;
      const travel: AdvisorTravelContext = {
        version: "1.0",
        routing: "on",
        usualMode: "driving",
        behaviors: [],
        route: { state: "unavailable", reason: "not_supplied" },
      };
      const supplied = {
        v: 2 as const,
        sub: "user-1",
        date: "2026-09-21",
        src: "src-1",
        iat: "2026-09-21T12:00:00Z",
        exp: "2026-09-21T13:00:00Z",
        googleSource: "agent_mcp" as const,
        conclusions: {
          version: "2.0" as const,
          travelDay: "yes" as const,
          calendarEvents: true,
          trips: [{ destinationRef: "event:primary\0evt-1", role: "outbound" as const, mode: "driving" as const, estimate: "current" as const }],
          fits: [],
        },
        weather: null,
        events: { "event:primary\0evt-1": fingerprint },
        stops: { outlook_calendar: false, icloud_calendar: false },
        takingPart: ["google_calendar"] as const,
      };

      const matched = withSuppliedConclusions(strippedContext, travel, supplied, makeOpaqueRef, new Map([[eventRef, "123 Main St"]]));
      expect(matched.route).toMatchObject({
        state: "available",
        conclusions: { trips: [{ destinationRef: eventRef, role: "outbound" }] },
      });

      // When location changes, fingerprint fails to match and withSuppliedConclusions throws (which withTravel catches -> not_supplied).
      expect(() => withSuppliedConclusions(strippedContext, travel, supplied, makeOpaqueRef, new Map([[eventRef, "456 Oak Ave"]]))).toThrow();
      expect(() => withSuppliedConclusions(strippedContext, travel, supplied, makeOpaqueRef)).toThrow();
    });

    it("covers every existing travel mode", () => {
      for (const mode of ["walking", "cycling", "transit", "driving"] as const) {
        const legs = evidence().legs.map((item) => ({ ...item, leg: { ...item.leg, mode } }));
        expect(phrases(projectBriefTravelGuidance(input(evidence({ legs }))))).toContain(`Leave by 10:30 AM for Dentist · ${mode}, arrive 11:00 AM.`);
      }
    });
  });

  it("derives labels and only Unresolved Behavior candidates from Timeline rows", async () => {
    const { briefTravelSubjects } = await import("@cadence/core/services/brief-travel-guidance");
    const subjects = briefTravelSubjects([{ id: "occ-walk", title: "Walk", status: "unresolved" }, { id: "occ-read", title: "Read", status: "completed" }], [{ id: "event-dentist", title: "Dentist" }]);
    expect([...subjects.labels]).toEqual([["occ-walk", "Walk"], ["occ-read", "Read"], ["event-dentist", "Dentist"]]);
    expect([...subjects.behaviorRefs]).toEqual(["occ-walk"]);
  });

  it("drops overlaps from a leg that has no time or has arrived", () => {
    const legs = evidence().legs.map((item) => item.leg.id === "leg-out" ? { ...item, state: "rejected_revision" as const, estimate: null } : item);
    expect(projectBriefTravelGuidance(input(evidence({ legs })))!.items.some((item) => item.kind === "overlap")).toBe(false);
    expect(projectBriefTravelGuidance(input(evidence(), "2026-09-21T15:05:00Z"))!.items.some((item) => item.kind === "overlap")).toBe(false);
  });

  it("names the trip home in an overlap it creates", () => {
    const collisions = [{ candidateRef: "occ-walk", segmentIds: ["seg-home"], travelCreated: true }];
    const segments = [...evidence().segments, { id: "seg-home", kind: "route" as const, startAt: "2026-09-21T16:10:00Z", endAt: "2026-09-21T16:40:00Z", sourceRefs: [], legId: "leg-back" }];
    expect(phrases(projectBriefTravelGuidance(input(evidence({ collisions, segments })))))
      .toContain("Planned travel overlaps Walk.");
  });

  it("shows the weather-adjusted departure, its fixed margin and the weather credit (Ticket 218)", async () => {
    const { OPEN_METEO_ATTRIBUTION } = await import("@cadence/core/resolvers/weather-margin.resolver");
    const legs = evidence().legs.map((item) => item.leg.id === "leg-out" ? { ...item, leg: { ...item.leg, mode: "cycling" as const }, weather: {
      tableVersion: "weather-margin@1" as const, state: "margin" as const, conditions: ["rain" as const], marginSeconds: 600,
      suggestion: { instead: "cycling" as const, alternatives: ["transit" as const] }, departureAt: "2026-09-21T14:20:00Z", arrivalAt: "2026-09-21T15:00:00Z",
    } } : item);
    const weather = { tableVersion: "weather-margin@1" as const, state: "applied" as const, forecastAt: "2026-09-21T13:05:00Z", attribution: OPEN_METEO_ATTRIBUTION };
    const guidance = projectBriefTravelGuidance(input(evidence({ legs, weather })))!;
    expect(guidance.items.find((item) => item.kind === "departure")).toEqual({ kind: "departure", phrase: "Leave by 10:20 AM for Dentist · cycling, arrive 11:00 AM.",
      weather: { marginMinutes: 10, conditions: ["rain"], suggestion: { instead: "cycling", alternatives: ["transit"] } } });
    expect(guidance.weather).toEqual({ state: "applied", attribution: OPEN_METEO_ATTRIBUTION });
    const noPosition = projectBriefTravelGuidance(input(evidence({ weather: { ...weather, state: "no_position", forecastAt: null, attribution: null } })))!;
    expect(noPosition.weather).toEqual({ state: "no_position", attribution: null });
  });

  describe("Ticket 265: options inside a trip made unreliable by a late arrival", () => {
    const place = (ref: string, latitude: number) => ({ ref, source: "calendar" as const, sourceRevision: `${ref}-1`, point: { kind: "coordinates" as const, latitude, longitude: 0 } });
    const stop = (ref: string, startAt: string, endAt: string, latitude: number) => ({ ref, revision: `${ref}-1`, kind: "calendar" as const, startAt, endAt, attendance: "physical" as const, endpoint: place(ref, latitude), mode: "walking" as const });
    const buffers = { arrivalSeconds: 0, exitSeconds: 300, settlingSeconds: 0 };
    const now = "2026-09-16T12:00:00Z";
    // Every leg walks 20 minutes from its ready time.
    function chain(reviewEnd: string): BriefTravelEvidence {
      const plan = resolveTravelPlan({ journeyRef: "day", journeyRevision: "1", now, grantRevision: "g", defaultMode: "walking", device: null, predictedOrigin: null, corrections: [], buffers,
        base: { ref: "home", source: "saved_base", sourceRevision: "h1", point: { kind: "coordinates", latitude: 1, longitude: 0 } },
        commitments: [stop("standup", "2026-09-16T14:00:00Z", "2026-09-16T15:00:00Z", 2), stop("review", "2026-09-16T14:30:00Z", reviewEnd, 3)] });
      const results = plan.legs.map((leg) => ({ legId: leg.id, provenance: leg.provenance, estimate: { durationSeconds: 1200, departureAt: leg.readyAt,
        arrivalAt: Temporal.Instant.from(leg.readyAt).add({ seconds: 1200 }).toString(), warnings: [], fallback: false, attribution: "Google Maps", observedAt: now, expiresAt: "2026-09-16T23:00:00Z" } }));
      const { modelProjection: _projection, ...rest } = resolveTravelEvidence({ plan, results, collisionCandidates: [], buffers, now, expectedJourneyRevision: "1", expectedGrantRevision: "g", modelProjection: "disabled" });
      return rest;
    }
    const options = [
      { id: "stretch", startAt: "2026-09-16T15:36:00Z", endAt: "2026-09-16T15:40:00Z" },
      { id: "tea", startAt: "2026-09-16T15:42:00Z", endAt: "2026-09-16T15:50:00Z" },
      { id: "later", startAt: "2026-09-16T16:00:00Z", endAt: "2026-09-16T16:10:00Z" },
    ];
    const stops: DepartureStop[] = [{ ref: "standup", label: "Standup", startAt: "2026-09-16T14:00:00Z", endAt: "2026-09-16T15:00:00Z" },
      { ref: "review", label: "Review", startAt: "2026-09-16T14:30:00Z", endAt: "2026-09-16T15:10:00Z" }];
    const project = (value: BriefTravelEvidence) => projectBriefTravelGuidance({ evidence: value, departure: departureFor(value, now, stops),
      localDate: "2026-09-16", now, timezone: TZ, labels: new Map(), behaviorRefs: new Set(), options })!;

    it("marks options inside the span as conflicting and returns the span", () => {
      const value = chain("2026-09-16T15:10:00Z");
      // The trip home was estimated 15:15-15:35, but the onward trip arrives only at 15:25.
      expect(value.occupiedSpans.at(-1)?.endAt).toBe("2026-09-16T15:35:00Z");
      const guidance = project(value);
      expect(guidance.conflictingOptionIds).toEqual(["stretch", "tea"]);
      expect(guidance.occupiedSpans).toContainEqual({ startAt: "2026-09-16T15:15:00Z", endAt: "2026-09-16T15:45:00Z" });
    });

    it("shows the late trip and no time for the trip it makes unreliable (Ticket 272)", () => {
      // The trip to Review arrives late, so the trip home cannot be relied on: no "Back around".
      const value = chain("2026-09-16T15:10:00Z");
      const lines = phrases(project(value));
      expect(lines).toEqual([
        "Leave now for Standup from Home · walking, arrive 8:20 AM.",
        "You may arrive late at Review: leave by 11:05 AM · walking, arrive 11:25 AM.",
        "Return time unknown.",
      ]);
    });

    it("leaves an on-time chain unchanged", () => {
      const value = chain("2026-09-16T15:30:00Z");
      const guidance = project(value);
      expect(guidance.occupiedSpans).toEqual(value.occupiedSpans.map((span) => ({ startAt: span.startAt, endAt: span.endAt })));
      expect(guidance.conflictingOptionIds).toEqual(["stretch", "tea"].filter((id) => overlapsTravelSpans(options.find((option) => option.id === id)!, value.occupiedSpans)));
      expect(guidance.conflictingOptionIds).not.toContain("later");
    });
  });

  it("keeps the brief block out of model input (Ticket 272, L-001)", async () => {
    const { readFile, readdir } = await import("node:fs/promises");
    const files = [
      ...(await readdir("packages/core/src/services")).filter((name) => name.startsWith("briefing-")).map((name) => `packages/core/src/services/${name}`),
      ...(await readdir("lib/services")).filter((name) => /^(briefing|daily-brief|advisor|agent-)/.test(name)).map((name) => `lib/services/${name}`),
      ...(await readdir("lib/services/advisor-eval")).map((name) => `lib/services/advisor-eval/${name}`),
    ];
    expect(files).toContain("packages/core/src/services/briefing-config.ts");
    expect(files).toContain("lib/services/daily-brief-model.ts");
    for (const file of files.filter((name) => name.endsWith(".ts"))) {
      // The block's leave times and places come from these modules; model input never imports them.
      expect(await readFile(file, "utf8"), file).not.toMatch(/brief-travel-guidance|departure-phrases|departure\.resolver/);
    }
  });
});
