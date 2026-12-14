import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it, vi } from "vitest";
import { TRAVEL_LEG_OUTSIDE_WINDOW, TRAVEL_PLACE_NAMED_PLACE_RULE_AT, firstTravelStopAwayFromHome, normalizeTravelPlaceText, partitionTravelLegsByWindow, recordTravelRefresh, resolveTravelRefreshPlan, resolveTravelTomorrowPlan, travelBudgetPausesAutomatic, travelDeviceMoved, travelEstimateAppearsAt, travelPlaceLookupReusable, travelRefreshRequestFields, travelRefreshTrips, travelTripKey, travelTripMatches, type TravelRefreshPlanInput, type TravelRefreshState, type TravelRefreshTrip, type TravelTomorrowPlanInput } from "@cadence/core/services/travel-refresh-policy";
import { createHmac } from "node:crypto";
import { issueTravelConclusionsToken, readTravelConclusionsSecrets, travelConclusionsSourceKey, travelDurationHistoryRange, travelDurationRevision, verifyTravelConclusionsToken, type TravelConclusionsPayload } from "@/lib/services/travel-conclusions-token";
import { resolveTravelEvidence, resolveTravelPlan } from "../packages/core/src/resolvers/travel.resolver";
import { briefingTravelOptionPolicy } from "../packages/core/src/services/briefing-travel";
import type { BriefingModelTravelFacts } from "../packages/core/src/types/briefing-travel";
import type { TravelCommitment, TravelEndpoint, TravelEvidenceInput, TravelPlanningInput, TravelRouteEstimate, TravelTimingModelProjection } from "../packages/core/src/types/travel";
import { readTravelMonthSpend, reserveTravelProviderSpend } from "@/lib/db/travelSpend.repo";

const now = Temporal.Instant.from("2026-10-17T12:00:00Z");
const leg = (id: string, kind: "depart_at" | "arrive_by", at: string, role: "outbound" | "onward" | "return" = "outbound", readyAt = now.toString()) => ({ id, role, readyAt, request: {
  origin: { kind: "place_id" as const, placeId: "a" }, destination: { kind: "place_id" as const, placeId: "b" },
  mode: "walking" as const, readyAt: now.toString(), timing: { kind, at },
} });

describe("travel refresh policy", () => {
  it("normalizes case, width and spacing in typed place text", () => {
    expect(normalizeTravelPlaceText("  1999 Campus Dr,\n  EVANSTON ")).toBe("1999 campus dr, evanston");
    expect(normalizeTravelPlaceText("Ｃａｆé  One")).toBe(normalizeTravelPlaceText("café one"));
  });

  it("reuses resolved lookups for a year and other outcomes for 30 days", () => {
    const at = (days: number) => now.subtract({ hours: 24 * days }).toString();
    expect(travelPlaceLookupReusable({ outcome: "resolved", lookedUpAt: at(364) }, now)).toBe(true);
    expect(travelPlaceLookupReusable({ outcome: "resolved", lookedUpAt: at(366) }, now)).toBe(false);
    const later = Temporal.Instant.from("2026-12-17T12:00:00Z");
    const before = (days: number) => later.subtract({ hours: 24 * days }).toString();
    expect(travelPlaceLookupReusable({ outcome: "unresolved", lookedUpAt: before(29) }, later)).toBe(true);
    expect(travelPlaceLookupReusable({ outcome: "ambiguous", lookedUpAt: before(31) }, later)).toBe(false);
    expect(travelPlaceLookupReusable({ outcome: "resolved", lookedUpAt: now.add({ hours: 1 }).toString() }, now)).toBe(false);
    expect(travelPlaceLookupReusable({ outcome: "resolved", lookedUpAt: "not-an-instant" }, now)).toBe(false);
  });

  it("looks up again an unresolved or ambiguous place stored before the named-place rule", () => {
    // Ticket 285: account A's "Bryant Park, New York, NY 10018" was stored as ambiguous at 03:17Z.
    const stored = "2026-11-07T03:17:36.667Z";
    const next = Temporal.Instant.from("2026-11-08T12:00:00Z");
    expect(travelPlaceLookupReusable({ outcome: "ambiguous", lookedUpAt: stored }, next)).toBe(false);
    expect(travelPlaceLookupReusable({ outcome: "unresolved", lookedUpAt: stored }, next)).toBe(false);
    expect(travelPlaceLookupReusable({ outcome: "resolved", lookedUpAt: stored }, next)).toBe(true);
    expect(travelPlaceLookupReusable({ outcome: "ambiguous", lookedUpAt: TRAVEL_PLACE_NAMED_PLACE_RULE_AT }, next)).toBe(true);
  });

  it("routes legs that depart, or must arrive, within three hours and leaves the rest", () => {
    const { due, later } = partitionTravelLegsByWindow([
      leg("soon", "arrive_by", "2026-10-17T14:59:00Z"),
      leg("edge", "depart_at", "2026-10-17T15:00:00Z"),
      leg("evening", "arrive_by", "2026-10-17T19:00:00Z"),
    ], now);
    expect(due.map((item) => item.id)).toEqual(["soon", "edge"]);
    expect(later.map((item) => item.id)).toEqual(["evening"]);
  });

  it("routes an onward leg three hours before it can leave, so a long trip is never due unrouted (C3)", () => {
    // Ready at 14:30 after the previous stop; a four-hour trip must arrive by 19:00.
    const long = leg("long", "arrive_by", "2026-10-17T19:00:00Z", "onward", "2026-10-17T14:30:00Z");
    expect(partitionTravelLegsByWindow([long], Temporal.Instant.from("2026-10-17T11:29:59Z")).due).toEqual([]);
    expect(partitionTravelLegsByWindow([long], Temporal.Instant.from("2026-10-17T11:30:00Z")).due).toEqual([long]);
    expect(travelEstimateAppearsAt({ role: "onward", readyAt: "2026-10-17T14:30:00Z", destinationStartAt: "2026-10-17T19:10:00Z", arrivalBufferSeconds: 600 }))
      .toBe("2026-10-17T11:30:00Z");
    // An outbound leg's ready time is only the time of the check, so it keeps the arrival rule.
    expect(travelEstimateAppearsAt({ role: "outbound", readyAt: now.toString(), destinationStartAt: "2026-10-17T19:10:00Z", arrivalBufferSeconds: 600 }))
      .toBe("2026-10-17T16:00:00Z");
  });

  it("treats movement beyond 500 m plus both accuracy radii as a change", () => {
    const sample = (latitude: number, accuracyMeters = 10) => ({ latitude, longitude: -87.68, accuracyMeters });
    expect(travelDeviceMoved(sample(42.05), sample(42.051))).toBe(false);
    expect(travelDeviceMoved(sample(42.05), sample(42.06))).toBe(true);
    expect(travelDeviceMoved(sample(42.05, 300), sample(42.058, 300))).toBe(false);
    expect(travelDeviceMoved(null, sample(42.05))).toBe(true);
    expect(travelDeviceMoved(sample(42.05), null)).toBe(false);
    expect(travelDeviceMoved(null, null)).toBe(false);
  });
});

const NY = "America/New_York";
/** 2026-11-05 in New York, UTC-5. */
const at = (time: string, date = "2026-11-05") => Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(NY).toInstant().toString();
const HOME_SAMPLE = { latitude: 42.05, longitude: -87.68, accuracyMeters: 20 };
const DENTIST_TRIP = { role: "outbound" as const, originRef: null, destinationRef: "dentist" };
const GYM_TRIP = { role: "onward" as const, originRef: "dentist", destinationRef: "gym" };
const DENTIST = travelTripKey(DENTIST_TRIP);
const GYM = travelTripKey(GYM_TRIP);
const refOf = (key: string) => key === DENTIST ? DENTIST_TRIP : GYM_TRIP;
const known = (key: string, leaveAt: string, checkedAt: string): TravelRefreshTrip => ({ ...refOf(key), key, leaveAt, checkedAt, fallbackAt: null });
const opened = (): TravelRefreshState => ({ localDate: "2026-11-05", sourceKey: "s1", device: HOME_SAMPLE, tripAttempts: {} });
function plan(time: string, overrides: Partial<TravelRefreshPlanInput> = {}) {
  return resolveTravelRefreshPlan({ now: at(time), timezone: NY, timelineFocused: true, sourceKey: "s1", device: HOME_SAMPLE,
    trips: [known(DENTIST, at("13:55"), at("08:00"))], budget: null, last: opened(), ...overrides });
}

describe("trip refresh plan (Ticket 267)", () => {
  it("routes the whole day on the first open of a local date", () => {
    expect(plan("07:00", { last: null, trips: [] }).request).toEqual({ kind: "day", trigger: "first_open" });
    const yesterday = { ...opened(), localDate: "2026-11-04" };
    expect(plan("07:00", { last: yesterday }).request).toEqual({ kind: "day", trigger: "first_open" });
    // Unfocused or not, an open of a new day routes it; the Daily Brief's day request counts too.
    expect(plan("07:00", { last: null, timelineFocused: false }).request?.kind).toBe("day");
  });

  it("requests nothing on an open with a last estimate and no trigger", () => {
    const result = plan("09:00");
    expect(result).toEqual({ request: null, nextDueAt: at("10:55"), automaticPaused: false });
  });

  it("refreshes a trip once within 3 hours of its leave time and once within 30 minutes", () => {
    expect(plan("10:55").request).toEqual({ kind: "trip", trigger: "trip_3h", trips: [DENTIST_TRIP] });
    const afterFirst = recordTravelRefresh(opened(), { kind: "trip", trigger: "trip_3h", trips: [DENTIST_TRIP] }, { now: at("10:55"), timezone: NY, sourceKey: "s1", device: HOME_SAMPLE });
    expect(plan("11:30", { last: afterFirst })).toMatchObject({ request: null, nextDueAt: at("13:25") });
    expect(plan("13:25", { last: afterFirst }).request).toEqual({ kind: "trip", trigger: "trip_30m", trips: [DENTIST_TRIP] });
    const afterFinal = recordTravelRefresh(afterFirst, { kind: "trip", trigger: "trip_30m", trips: [DENTIST_TRIP] }, { now: at("13:25"), timezone: NY, sourceKey: "s1", device: HOME_SAMPLE });
    expect(plan("13:40", { last: afterFinal })).toMatchObject({ request: null, nextDueAt: at("00:00", "2026-11-06") });
    // Once the leave time has passed the plan stops refreshing that trip.
    expect(plan("14:00", { last: afterFirst }).request).toBeNull();
  });

  it("counts a fresh check as the refresh: a first open 2 hours before leaving waits for the 30-minute one", () => {
    const trips = [known(DENTIST, at("13:55"), at("11:55"))];
    expect(plan("12:00", { trips })).toMatchObject({ request: null, nextDueAt: at("13:25") });
  });

  it("waits for focus before a trip refresh", () => {
    expect(plan("10:55", { timelineFocused: false })).toMatchObject({ request: null, nextDueAt: at("13:25") });
  });

  it("shares one request among trips due together", () => {
    const trips = [known(DENTIST, at("13:55"), at("08:00")), known(GYM, at("13:20"), at("08:00"))];
    expect(plan("13:00", { trips }).request).toEqual({ kind: "trip", trigger: "trip_30m", trips: [DENTIST_TRIP, GYM_TRIP] });
  });

  it("keeps today's rule for a trip with no estimate yet, once", () => {
    const trips: TravelRefreshTrip[] = [{ ...DENTIST_TRIP, key: DENTIST, leaveAt: null, checkedAt: null, fallbackAt: at("11:20") }];
    expect(plan("11:00", { trips })).toMatchObject({ request: null, nextDueAt: at("11:20") });
    expect(plan("11:20", { trips }).request).toEqual({ kind: "trip", trigger: "no_estimate", trips: [DENTIST_TRIP] });
    const tried = recordTravelRefresh(opened(), { kind: "trip", trigger: "no_estimate", trips: [DENTIST_TRIP] }, { now: at("11:20"), timezone: NY, sourceKey: "s1", device: HOME_SAMPLE });
    expect(plan("11:30", { trips, last: tried }).request).toBeNull();
  });

  it("routes the whole day after a source change", () => {
    expect(plan("09:00", { sourceKey: "s2" }).request).toEqual({ kind: "day", trigger: "source_changed" });
  });

  it("refreshes only the next trip from the device after movement beyond 500 m, at most every 10 minutes (Ticket 268)", () => {
    const moved = { ...HOME_SAMPLE, latitude: 42.06 };
    const trips = [known(DENTIST, at("13:55"), at("08:00")), known(GYM, at("15:00"), at("08:00"))];
    expect(plan("09:00", { device: moved, trips }).request).toEqual({ kind: "trip", trigger: "device_moved", trips: [DENTIST_TRIP] });
    expect(plan("09:00", { device: { ...HOME_SAMPLE, latitude: 42.051 }, trips }).request).toBeNull();
    // Unfocused, or with no trip leaving from the device, movement requests nothing.
    expect(plan("09:00", { device: moved, trips, timelineFocused: false }).request).toBeNull();
    expect(plan("09:00", { device: moved, trips: [known(GYM, at("15:00"), at("08:00"))] }).request).toBeNull();
    // The request moves the baseline and starts the floor.
    const after = recordTravelRefresh(opened(), { kind: "trip", trigger: "device_moved", trips: [DENTIST_TRIP] }, { now: at("09:00"), timezone: NY, sourceKey: "s1", device: moved });
    expect(after).toMatchObject({ device: moved, deviceRoutedAt: at("09:00"), tripAttempts: { [DENTIST]: at("09:00") } });
    const further = { ...HOME_SAMPLE, latitude: 42.07 };
    expect(plan("09:09", { device: further, trips, last: after })).toMatchObject({ request: null, nextDueAt: at("09:10") });
    expect(plan("09:10", { device: further, trips, last: after }).request).toEqual({ kind: "trip", trigger: "device_moved", trips: [DENTIST_TRIP] });
    // A whole-day request also routes from the device, so it restarts the floor.
    const day = recordTravelRefresh(after, { kind: "day", trigger: "source_changed" }, { now: at("09:05"), timezone: NY, sourceKey: "s1", device: further });
    expect(day.deviceRoutedAt).toBe(at("09:05"));
    expect(plan("09:14", { device: { ...HOME_SAMPLE, latitude: 42.09 }, trips, last: day }).request).toBeNull();
  });

  it("stops automatic requests at 80% of the ceiling until it renews; Refresh travel still routes", () => {
    const budget = { reservedMicrodollars: 4_000_000, ceilingMicrodollars: 5_000_000, resetsAt: at("00:00", "2026-12-01") };
    expect(travelBudgetPausesAutomatic({ ...budget, reservedMicrodollars: 3_999_999 }, Temporal.Instant.from(at("09:00")))).toBe(false);
    expect(plan("10:55", { budget })).toEqual({ request: null, nextDueAt: budget.resetsAt, automaticPaused: true });
    expect(plan("07:00", { budget, last: null }).request).toBeNull();
    expect(plan("09:00", { budget, refreshTravel: true })).toMatchObject({ request: { kind: "day", trigger: "refresh_travel" }, automaticPaused: true });
    // After the reset time the reading is last month's.
    expect(plan("10:55", { budget, now: at("10:55", "2026-12-01"), last: { ...opened(), localDate: "2026-12-01" },
      trips: [known(DENTIST, at("13:55", "2026-12-01"), at("08:00", "2026-12-01"))] }).request?.kind).toBe("trip");
  });

  it("records a whole-day request with its date, sources and device, and resets trip attempts each day", () => {
    const fields = { now: at("07:00", "2026-11-06"), timezone: NY, sourceKey: "s3", device: null };
    const tried = { ...opened(), tripAttempts: { [DENTIST]: at("10:55") } };
    expect(recordTravelRefresh(tried, { kind: "day", trigger: "first_open" }, fields)).toEqual({ localDate: "2026-11-06", sourceKey: "s3", device: null, tripAttempts: {}, deviceRoutedAt: fields.now });
    expect(recordTravelRefresh(tried, { kind: "day", trigger: "source_changed" }, { ...fields, now: at("12:00") }).tripAttempts).toEqual({ [DENTIST]: at("10:55") });
    expect(travelRefreshRequestFields({ kind: "day", trigger: "first_open" })).toEqual({ scope: "day" });
    expect(travelRefreshRequestFields({ kind: "trip", trigger: "trip_3h", trips: [DENTIST_TRIP] })).toEqual({ scope: "day", trips: [DENTIST_TRIP] });
  });

  it("matches a requested trip by its stop, even after an earlier stop has passed", () => {
    const leg = (role: "outbound" | "onward" | "return", originCommitmentRef: string | null, destinationCommitmentRef: string | null) => ({ role, originCommitmentRef, destinationCommitmentRef });
    expect(travelTripMatches(GYM_TRIP, leg("outbound", null, "gym"))).toBe(true);
    expect(travelTripMatches(GYM_TRIP, leg("onward", "dentist", "gym"))).toBe(true);
    expect(travelTripMatches(GYM_TRIP, leg("onward", "gym", "pool"))).toBe(false);
    expect(travelTripMatches({ role: "return", originRef: "gym", destinationRef: null }, leg("return", "gym", null))).toBe(true);
    expect(travelTripMatches({ role: "return", originRef: "gym", destinationRef: null }, leg("onward", "gym", "pool"))).toBe(false);
    expect(travelTripMatches({ role: "return", originRef: "dentist", destinationRef: null }, leg("return", "gym", null))).toBe(false);
  });

  it("derives watched trips from evidence: known times, and only trips left for later without one", () => {
    const evidenceLeg = (role: "outbound" | "return", origin: string | null, destination: string | null, readyAt: string) => ({
      id: `${role}`, role, journeyRef: "day", originCommitmentRef: origin, destinationCommitmentRef: destination, mode: "walking" as const, readyAt,
      provenance: {} as never });
    const trips = travelRefreshTrips({ arrivalBufferSeconds: 600, stops: [{ ref: "dentist", startAt: at("14:30") }], legs: [
      { leg: evidenceLeg("outbound", null, "dentist", at("08:00")), reason: null,
        estimate: { durationSeconds: 1500, departureAt: at("13:55"), arrivalAt: at("14:20"), warnings: [], fallback: false, attribution: "Google Maps", observedAt: at("08:00"), expiresAt: at("08:05") } },
      { leg: evidenceLeg("return", "dentist", null, at("15:40")), reason: TRAVEL_LEG_OUTSIDE_WINDOW, estimate: null },
      { leg: evidenceLeg("return", "gym", null, at("17:00")), reason: "provider_unavailable", estimate: null },
    ] });
    expect(trips).toEqual([
      { ...DENTIST_TRIP, key: DENTIST, leaveAt: at("13:55"), checkedAt: at("08:00"), fallbackAt: null },
      { role: "return", originRef: "dentist", destinationRef: null, key: "return:dentist:", leaveAt: null, checkedAt: null, fallbackAt: at("12:40") },
    ]);
  });
});

describe("first stop away from Home (Ticket 282)", () => {
  const stops = [{ ref: "blank", place: "  " }, { ref: "home", place: " 1  HOME st" }, { ref: "none", place: null }, { ref: "dentist", place: "Dentist St" }];
  it("skips stops at Home's text or with no place, and takes the first stop with a place when there is no Home", () => {
    expect(firstTravelStopAwayFromHome(stops, (stop) => stop.place, "1 Home St")?.ref).toBe("dentist");
    expect(firstTravelStopAwayFromHome(stops, (stop) => stop.place, null)?.ref).toBe("home");
    expect(firstTravelStopAwayFromHome(stops.slice(0, 3), (stop) => stop.place, "1 Home St")).toBeNull();
  });
});

describe("tomorrow's first trip plan (Ticket 282)", () => {
  /** New York, UTC-4 in October: 12:00Z is 8 AM local. */
  const at = (time: string) => `2026-10-17T${time}:00-04:00`;
  const trip = (leaveAt: string | null): TravelRefreshTrip => ({ role: "outbound", originRef: null, destinationRef: `stop-${leaveAt}`,
    key: `outbound::stop-${leaveAt}`, leaveAt, checkedAt: null, fallbackAt: leaveAt ? null : at("15:00") });
  const input = (time: string, overrides: Partial<TravelTomorrowPlanInput> = {}): TravelTomorrowPlanInput => ({
    now: Temporal.Instant.from(at(time)).toString(), timezone: "America/New_York", localDate: "2026-10-17",
    todayTrips: [trip(at("18:30"))], stopKey: "dentist-r1", last: null, budget: null, ...overrides });

  it("asks from 5 PM even with a trip left today, and waits until then", () => {
    expect(resolveTravelTomorrowPlan(input("16:59"))).toEqual({ dueLocalDate: null, nextDueAt: Temporal.Instant.from(at("17:00")).toString() });
    expect(resolveTravelTomorrowPlan(input("17:00"))).toEqual({ dueLocalDate: "2026-10-18", nextDueAt: null });
  });

  it("asks before 5 PM once today has no trips left, and waits for the last known leave time", () => {
    const morning = { todayTrips: [trip(at("09:00")), trip(at("12:30"))] };
    expect(resolveTravelTomorrowPlan(input("10:00", morning)).nextDueAt).toBe(Temporal.Instant.from(at("12:30")).toString());
    expect(resolveTravelTomorrowPlan(input("12:31", morning)).dueLocalDate).toBe("2026-10-18");
    expect(resolveTravelTomorrowPlan(input("10:00", { todayTrips: [] })).dueLocalDate).toBe("2026-10-18");
    // A trip with no leave time yet is still ahead.
    expect(resolveTravelTomorrowPlan(input("10:00", { todayTrips: [trip(null)] })).dueLocalDate).toBeNull();
  });

  it("asks once per first stop and revision", () => {
    const last = { localDate: "2026-10-18", stopKey: "dentist-r1" };
    expect(resolveTravelTomorrowPlan(input("18:00", { last }))).toEqual({ dueLocalDate: null, nextDueAt: null });
    expect(resolveTravelTomorrowPlan(input("18:00", { last, stopKey: "dentist-r2" })).dueLocalDate).toBe("2026-10-18");
    expect(resolveTravelTomorrowPlan(input("18:00", { last: { ...last, localDate: "2026-10-17" } })).dueLocalDate).toBe("2026-10-18");
  });

  it("tries a failed request once more from its retry time, and then stops", () => {
    const failed = { localDate: "2026-10-18", stopKey: "dentist-r1", retryAt: Temporal.Instant.from(at("18:05")).toString() };
    expect(resolveTravelTomorrowPlan(input("18:01", { last: failed }))).toEqual({ dueLocalDate: null, nextDueAt: failed.retryAt });
    expect(resolveTravelTomorrowPlan(input("18:05", { last: failed }))).toEqual({ dueLocalDate: "2026-10-18", nextDueAt: null });
    // The retry is recorded without a retry time, so nothing more is asked for this stop.
    expect(resolveTravelTomorrowPlan(input("18:30", { last: { ...failed, retryAt: null } }))).toEqual({ dueLocalDate: null, nextDueAt: null });
    // A retry time for another stop does not apply; the new stop is asked now.
    expect(resolveTravelTomorrowPlan(input("18:01", { last: failed, stopKey: "dentist-r2" })).dueLocalDate).toBe("2026-10-18");
    // At 80% of the budget the retry waits like every automatic request.
    const budget = { reservedMicrodollars: 4_000_000, ceilingMicrodollars: 5_000_000, resetsAt: "2026-11-01T04:00:00Z" };
    expect(resolveTravelTomorrowPlan(input("18:05", { last: failed, budget })).dueLocalDate).toBeNull();
  });

  it("asks nothing without a located stop tomorrow, without today's view, after midnight or at 80% of the budget", () => {
    expect(resolveTravelTomorrowPlan(input("18:00", { stopKey: null })).dueLocalDate).toBeNull();
    expect(resolveTravelTomorrowPlan(input("18:00", { todayTrips: null })).dueLocalDate).toBeNull();
    expect(resolveTravelTomorrowPlan(input("18:00", { localDate: "2026-10-16" })).dueLocalDate).toBeNull();
    const budget = { reservedMicrodollars: 4_000_000, ceilingMicrodollars: 5_000_000, resetsAt: "2026-11-01T04:00:00Z" };
    expect(resolveTravelTomorrowPlan(input("18:00", { budget })).dueLocalDate).toBeNull();
    expect(resolveTravelTomorrowPlan(input("18:00", { budget: { ...budget, reservedMicrodollars: 3_999_999 } })).dueLocalDate).toBe("2026-10-18");
  });
});

describe("tomorrow's first trip plan across clock changes (Ticket 282)", () => {
  const plan = (now: string, localDate: string) => resolveTravelTomorrowPlan({ now, timezone: "America/New_York", localDate,
    todayTrips: [{ role: "outbound", originRef: null, destinationRef: "late", key: "outbound::late", leaveAt: "2026-12-31T23:00:00Z", checkedAt: null, fallbackAt: null }],
    stopKey: "dentist-r1", last: null, budget: null });

  it("uses 5 PM local time on the days the clocks change", () => {
    // November 1, 2026: clocks fall back at 2 AM, so 5 PM is 22:00Z (EST), not 21:00Z.
    expect(plan("2026-11-01T21:30:00Z", "2026-11-01")).toEqual({ dueLocalDate: null, nextDueAt: "2026-11-01T22:00:00Z" });
    expect(plan("2026-11-01T22:00:00Z", "2026-11-01").dueLocalDate).toBe("2026-11-02");
    // The evening before, still EDT: 5 PM is 21:00Z and tomorrow is the change day.
    expect(plan("2026-10-31T21:00:00Z", "2026-10-31").dueLocalDate).toBe("2026-11-01");
    // March 8, 2026: clocks spring forward, so 5 PM is 21:00Z (EDT).
    expect(plan("2026-03-08T20:59:00Z", "2026-03-08")).toEqual({ dueLocalDate: null, nextDueAt: "2026-03-08T21:00:00Z" });
    expect(plan("2026-03-08T21:00:00Z", "2026-03-08").dueLocalDate).toBe("2026-03-09");
  });

  it("names tomorrow by the local date late at night, when UTC is already on the next day", () => {
    // 11:30 PM on October 17 in New York is October 18 in UTC.
    expect(plan("2026-10-18T03:30:00Z", "2026-10-17").dueLocalDate).toBe("2026-10-18");
    // After local midnight the old day view asks nothing.
    expect(plan("2026-10-18T04:00:00Z", "2026-10-17").dueLocalDate).toBeNull();
  });
});

describe("travel-conclusions-token", () => {
  // Ticket 219 Option A (owner decision, October 23, 2026). Test-only secrets.
  const SECRET = "test-only-current-secret-0123456789abcdef";
  const OLD_SECRET = "test-only-previous-secret-0123456789abcd";
  const NOW = Temporal.Instant.from("2026-11-01T13:00:00Z");
  const payload: Omit<TravelConclusionsPayload, "v"> = {
    sub: "user-1", date: "2026-11-01", src: "source-1", iat: "2026-11-01T12:59:00Z", exp: "2026-11-01T13:05:00Z",
    googleSource: "agent_mcp",
    conclusions: { version: "2.0", travelDay: "yes", calendarEvents: false,
      trips: [{ destinationRef: "occurrence:o1", role: "outbound", mode: "cycling", estimate: "current" }],
      fits: [{ ref: "occurrence:o2", conclusion: "does_not_fit", basis: "travel_overlap", trip: { destinationRef: "occurrence:o1", role: "outbound" }, position: null }] },
    weather: null,
    events: {},
    stops: { outlook_calendar: false, icloud_calendar: true },
  };
  const secrets = { current: SECRET, previous: null };
  const verify = (token: unknown, overrides: Partial<Parameters<typeof verifyTravelConclusionsToken>[1]> = {}) =>
    verifyTravelConclusionsToken(token, { secrets, userId: "user-1", localDate: "2026-11-01", now: NOW, ...overrides });

  describe("travel conclusions token", () => {
    it("round-trips Cadence's conclusions for the same user, day and window", () => {
      expect(verify(issueTravelConclusionsToken(payload, SECRET))).toEqual({ v: 2, ...payload });
      // Signed, not encrypted: the payload names only the user's own commitments and holds no timing.
      const body = JSON.parse(Buffer.from(issueTravelConclusionsToken(payload, SECRET).split(".")[0]!, "base64url").toString());
      expect(Object.keys(body).sort()).toEqual(["conclusions", "date", "events", "exp", "googleSource", "iat", "src", "stops", "sub", "v", "weather"]);
      // Decision D18: one boolean per Outlook and iCloud Calendar, nothing else about their events.
      expect(body.stops).toEqual({ outlook_calendar: false, icloud_calendar: true });
    });

    it("verifies a token signed with the previous secret only during rotation", () => {
      const old = issueTravelConclusionsToken(payload, OLD_SECRET);
      expect(verify(old)).toBeNull();
      expect(verify(old, { secrets: { current: SECRET, previous: OLD_SECRET } })).toEqual({ v: 2, ...payload });
      // A previous secret never stands in for a missing current one.
      expect(verify(old, { secrets: { current: null, previous: OLD_SECRET } })).toBeNull();
    });

    it("rejects every tampered, foreign, expired, early, malformed or unconfigured token", () => {
      const token = issueTravelConclusionsToken(payload, SECRET);
      const [body, signature] = token.split(".") as [string, string];
      const reencoded = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
      const signedBody = (encoded: string) => `${encoded}.${createHmac("sha256", SECRET).update(`cadence.travel-conclusions.v1.${encoded}`).digest("base64url")}`;
      const signed = (value: object) => signedBody(reencoded(value));
      const cases: [string, unknown, Partial<Parameters<typeof verifyTravelConclusionsToken>[1]>?][] = [
        ["tampered body", `${reencoded({ v: 1, ...payload, conclusions: { ...payload.conclusions, travelDay: "no" } })}.${signature}`],
        ["tampered signature", `${body}.${signature.slice(0, -2)}AA`],
        ["other user", token, { userId: "user-2" }],
        ["other day", token, { localDate: "2026-11-02" }],
        ["expired", token, { now: Temporal.Instant.from(payload.exp) }],
        ["issued in the future", signed({ v: 1, ...payload, iat: "2026-11-01T13:02:00Z" }), { now: Temporal.Instant.from("2026-11-01T13:00:30Z") }],
        ["issued after expiry", signed({ v: 1, ...payload, iat: "2026-11-01T13:06:00Z", exp: "2026-11-01T13:05:00Z" })],
        ["secret not configured", token, { secrets: { current: null, previous: null } }],
        ["wrong secret", issueTravelConclusionsToken(payload, OLD_SECRET)],
        ["not a string", 42],
        ["empty", ""],
        ["no signature", body],
        ["three parts", `${token}.extra`],
        ["not base64url", `${body}!.${signature}`],
        // Correctly signed, so these reach the payload checks.
        ["not JSON", signedBody(Buffer.from("not json").toString("base64url"))],
        ["JSON array", signedBody(Buffer.from("[]").toString("base64url"))],
        ["wrong version", signed({ ...payload, v: 2 })],
        ["extra field", signed({ v: 1, ...payload, durationSeconds: 2237 })],
        ["missing field", signed({ v: 1, ...payload, src: undefined })],
        ["no stop flags (issued before the D18 follow-up)", signed({ v: 1, ...payload, stops: undefined })],
        ["stop count instead of a flag", signed({ v: 1, ...payload, stops: { outlook_calendar: 2, icloud_calendar: false } })],
        ["extra stop source", signed({ v: 1, ...payload, stops: { ...payload.stops, google_calendar: true } })],
        ["bad instant", signed({ v: 1, ...payload, exp: "tomorrow" })],
        ["oversized", `${"A".repeat(40_000)}.${signature}`],
      ];
      for (const [label, value, overrides] of cases) expect(verify(value, overrides), label).toBeNull();
    });

    it("reads secrets only from the server environment and ignores short ones", () => {
      expect(readTravelConclusionsSecrets({})).toEqual({ current: null, previous: null });
      expect(readTravelConclusionsSecrets({ TRAVEL_CONCLUSIONS_SIGNING_SECRET: "short" })).toEqual({ current: null, previous: null });
      expect(readTravelConclusionsSecrets({ TRAVEL_CONCLUSIONS_SIGNING_SECRET: ` ${SECRET} `, TRAVEL_CONCLUSIONS_SIGNING_SECRET_PREVIOUS: OLD_SECRET }))
        .toEqual({ current: SECRET, previous: OLD_SECRET });
      expect(readTravelConclusionsSecrets({ NEXT_PUBLIC_TRAVEL_CONCLUSIONS_SIGNING_SECRET: SECRET })).toEqual({ current: null, previous: null });
    });

    it("changes the source key when any stored travel input changes", () => {
      const base = {
        settingsRevision: "s1", habitsRevision: "h1", enabled: true, mode: "cycling", routingConsentAt: "2026-10-01T00:00:00Z",
        timezone: "Europe/London", durationRevision: "d1",
        baseLocationText: "1 Home Road", habits: null,
        calendar: { status: "connected", generation: 1, selectionRevision: 1 },
        behaviors: [{ id: "b1", whereKind: "place", locationText: "2 Gym Road", updatedAt: "2026-10-01T00:00:00Z" }],
        occurrences: [
          { id: "o1", behavior_id: "b1", scheduled_for: "2026-11-01T18:00:00Z", local_date: "2026-11-01", schedule_kind: "exact", schedule_end_time: null, status: "unresolved" },
          { id: "o2", behavior_id: "b1", scheduled_for: "2026-11-01T20:00:00Z", local_date: "2026-11-01", schedule_kind: "exact", schedule_end_time: null, status: "unresolved" },
        ],
      };
      const key = travelConclusionsSourceKey(base);
      expect(travelConclusionsSourceKey({ ...base, occurrences: [...base.occurrences].reverse() })).toBe(key);
      // Decision D18: a Google-only key is unchanged; an Outlook or iCloud Calendar taking part changes it.
      expect(travelConclusionsSourceKey({ ...base, connectors: null })).toBe(key);
      const withOutlook = travelConclusionsSourceKey({ ...base, connectors: JSON.stringify([["outlook", 1, 1]]) });
      expect(withOutlook).not.toBe(key);
      expect(travelConclusionsSourceKey({ ...base, connectors: JSON.stringify([["outlook", 1, 2]]) })).not.toBe(withOutlook);
      expect(key).not.toContain("Gym");
      for (const changed of [
        { ...base, settingsRevision: "s2" },
        { ...base, habitsRevision: "h2" },
        { ...base, timezone: "America/New_York" },
        { ...base, durationRevision: "d2" },
        { ...base, baseLocationText: "2 Home Road" },
        { ...base, mode: "transit" },
        { ...base, calendar: { ...base.calendar, generation: 2 } },
        { ...base, calendar: { ...base.calendar, selectionRevision: 2 } },
        { ...base, behaviors: [{ ...base.behaviors[0]!, locationText: "3 Gym Road" }] },
        { ...base, occurrences: [{ ...base.occurrences[0]!, status: "completed" }, base.occurrences[1]!] },
        { ...base, occurrences: [{ ...base.occurrences[0]!, scheduled_for: "2026-11-01T18:30:00Z" }, base.occurrences[1]!] },
      ]) expect(travelConclusionsSourceKey(changed)).not.toBe(key);
    });

    it("uses the same completed-day duration window and stable history revision", () => {
      expect(travelDurationHistoryRange("2026-11-01")).toEqual({ startLocalDate: null, endLocalDate: "2026-10-31" });
      const occurrences = [{ id: "o1", updated_at: "2026-10-30T12:00:00Z" }, { id: "o2", updated_at: "2026-10-31T12:00:00Z" }];
      const sessions = [{ id: "s1", occurrence_id: "o1", behavior_id: "b1", started_at: "2026-10-30T11:00:00Z", stopped_at: "2026-10-30T12:00:00Z" }];
      const revision = travelDurationRevision(occurrences, sessions);
      expect(travelDurationRevision([...occurrences].reverse(), sessions)).toBe(revision);
      for (const changed of [
        { ...sessions[0]!, stopped_at: "2026-10-30T12:30:00Z" },
        { ...sessions[0]!, occurrence_id: "o2" },
        { ...sessions[0]!, behavior_id: "b2" },
      ]) expect(travelDurationRevision(occurrences, [changed])).not.toBe(revision);
    });

    it("refuses to issue a token larger than the verifier accepts", () => {
      expect(() => issueTravelConclusionsToken({ ...payload, events: { ["event:" + "x".repeat(40_000)]: "revision" } }, SECRET))
        .toThrow("Travel conclusions exceed the token size limit.");
    });
  });
});

describe("travel-model-projection", () => {
  // Ticket 219: Cadence's own travel conclusions for model input (docs/LEGAL.md L-001).
  const NOW = "2026-09-16T12:00:00Z";
  const ZERO = { arrivalSeconds: 0, exitSeconds: 0, settlingSeconds: 0 };
  // Odd-second durations, so a leaked value or derived pair is detectable.
  const OUTBOUND = { departureAt: "2026-09-16T17:47:13Z", arrivalAt: "2026-09-16T18:30:00Z", seconds: 2_567 };
  const HOME = { departureAt: "2026-09-16T20:30:00Z", arrivalAt: "2026-09-16T21:13:07Z", seconds: 2_587 };

  describe("travel model projection", () => {
    it("concludes fits, travel overlaps and unknown durations without timing", () => {
      const projection = project({}, [
        candidate("run", "2026-09-16T13:00:00Z", "2026-09-16T13:30:00Z"),
        candidate("read", "2026-09-16T18:00:00Z", "2026-09-16T18:20:00Z"),
        candidate("stretch", "2026-09-16T21:00:00Z", "2026-09-16T21:20:00Z"),
        candidate("journal", "2026-09-16T22:00:00Z", "2026-09-16T22:30:00Z"),
        candidate("nap", "2026-09-16T17:50:00Z", null),
        candidate("tea", "2026-09-16T15:00:00Z", null),
      ]);

      expect(projection.travelDay).toBe("yes");
      expect(projection.calendarEvents).toBe(true);
      expect(projection.trips).toEqual([
        { destinationRef: "event-1", role: "outbound", mode: "cycling", estimate: "current" },
        { destinationRef: null, role: "return", mode: "cycling", estimate: "current" },
      ]);
      expect(Object.fromEntries(projection.fits.map((fit) => [fit.ref, [fit.conclusion, fit.basis, fit.trip?.destinationRef ?? null, fit.trip?.role ?? null, fit.position]]))).toEqual({
        run: ["fits", "travel_known", "event-1", "outbound", "before"],
        tea: ["unknown", "duration_unknown", "event-1", "outbound", "before"],
        nap: ["does_not_fit", "travel_overlap", "event-1", "outbound", null],
        read: ["does_not_fit", "travel_overlap", "event-1", "outbound", null],
        stretch: ["does_not_fit", "travel_overlap", null, "return", null],
        journal: ["fits", "travel_known", null, "return", "after"],
      });
      expect(projection.fits.map((fit) => fit.ref)).toEqual(["run", "tea", "nap", "read", "stretch", "journal"]);
      assertNoTiming(projection);
    });

    it("keeps unknown legs unknown instead of treating them as zero travel", () => {
      const device = { ...place("phone"), ref: "device", source: "device" as const, observedAt: NOW, accuracyMeters: 10, grantRevision: "grant-1" };
      const noHome = project({ base: null, device }, [
        candidate("run", "2026-09-16T13:00:00Z", "2026-09-16T13:30:00Z"),
        candidate("journal", "2026-09-16T22:00:00Z", "2026-09-16T22:30:00Z"),
      ]);
      expect(noHome.trips.at(-1)).toEqual({ destinationRef: null, role: "return", mode: null, estimate: "unknown" });
      expect(noHome.fits.map((fit) => [fit.ref, fit.conclusion, fit.basis, fit.trip?.role, fit.position])).toEqual([
        ["run", "fits", "travel_known", "outbound", "before"],
        ["journal", "unknown", "travel_unknown", "return", "after"],
      ]);

      const missingEstimate = project({}, [
        candidate("run", "2026-09-16T13:00:00Z", "2026-09-16T13:30:00Z"),
        candidate("journal", "2026-09-16T22:00:00Z", "2026-09-16T22:30:00Z"),
      ], (role) => role === "outbound" ? null : HOME);
      expect(missingEstimate.trips[0]).toMatchObject({ destinationRef: "event-1", estimate: "unknown" });
      expect(missingEstimate.fits.map((fit) => [fit.ref, fit.conclusion, fit.basis])).toEqual([
        ["run", "unknown", "travel_unknown"],
        ["journal", "fits", "travel_known"],
      ]);

      const expired = project({}, [candidate("run", "2026-09-16T13:00:00Z", "2026-09-16T13:30:00Z")],
        (role) => role === "outbound" ? { ...OUTBOUND, expiresAt: "2026-09-16T12:00:00Z" } : HOME);
      expect(expired.fits[0]).toMatchObject({ conclusion: "unknown", basis: "travel_unknown" });
    });

    it("concludes that a Home Behavior does not fit when travel there arrives late", () => {
      const home = place("home");
      const projection = project({ commitments: [
        commitment("event-1", "2026-09-16T18:30:00Z", "2026-09-16T20:30:00Z", place("dentist")),
        commitment("stretch-home", "2026-09-16T21:00:00Z", "2026-09-16T21:20:00Z", { ...home, ref: "stretch-home" }),
      ] }, [], (role) => role === "outbound" ? OUTBOUND : role === "onward" ? HOME : { ...HOME, departureAt: "2026-09-16T21:20:00Z", arrivalAt: "2026-09-16T21:20:00Z", seconds: 0 });
      expect(projection.fits).toEqual([{
        ref: "stretch-home", conclusion: "does_not_fit", basis: "late_arrival",
        trip: { destinationRef: "stretch-home", role: "onward" }, position: null,
      }]);
      assertNoTiming(projection);
    });

    it("reports an unknown trip to a stop without a place and a day without travel", () => {
      const unknownPlace = project({ commitments: [
        commitment("event-1", "2026-09-16T18:30:00Z", "2026-09-16T20:30:00Z", place("dentist")),
        { ...commitment("library", "2026-09-16T21:00:00Z", "2026-09-16T22:00:00Z", place("library")), endpoint: null },
      ] }, []);
      expect(unknownPlace.trips).toContainEqual({ destinationRef: "library", role: "onward", mode: null, estimate: "unknown" });
      expect(unknownPlace.fits).toEqual([{ ref: "library", conclusion: "unknown", basis: "travel_unknown",
        trip: { destinationRef: "library", role: "onward" }, position: null }]);

      const quiet = project({ commitments: [] }, [candidate("run", "2026-09-16T13:00:00Z", "2026-09-16T13:30:00Z")]);
      expect(quiet).toEqual({ version: "2.0", travelDay: "no", calendarEvents: false, trips: [], fits: [] });

      // Decision D12: only the stop past the source window lacks attendance. Its trip is unknown, not left out.
      const pastWindow = project({ commitments: [{ ...commitment("event-1", "2026-09-16T18:30:00Z", "2026-09-16T20:30:00Z", place("dentist")), attendance: "unknown" }] },
        [candidate("run", "2026-09-16T13:00:00Z", "2026-09-16T13:30:00Z")]);
      expect(pastWindow.travelDay).toBe("unknown");
      expect(pastWindow.trips).toEqual([{ destinationRef: "event-1", role: "outbound", mode: null, estimate: "unknown" }]);
      expect(pastWindow.fits[0]).toMatchObject({ conclusion: "unknown", basis: "travel_unknown" });
    });

    it("Ticket 264: a late trip on foot keeps the same late_arrival conclusion as driving", () => {
      const stop = commitment("stretch", "2026-09-16T12:15:00Z", "2026-09-16T12:45:00Z", place("studio"));
      // The provider counts back from the arrival target, to before the ready time.
      const counted = { departureAt: "2026-09-16T11:45:00Z", arrivalAt: "2026-09-16T12:15:00Z", seconds: 1_807 };
      const walking = project({ commitments: [stop] }, [], (role) => role === "outbound" ? counted : HOME);
      expect(walking.fits).toEqual([{ ref: "stretch", conclusion: "does_not_fit", basis: "late_arrival",
        trip: { destinationRef: "stretch", role: "outbound" }, position: null }]);
      expect(walking.trips[0]).toEqual({ destinationRef: "stretch", role: "outbound", mode: "cycling", estimate: "current" });
      const evaluated = project({ commitments: [stop], defaultMode: "driving" }, [],
        (role) => role === "outbound" ? { departureAt: NOW, arrivalAt: "2026-09-16T12:30:07Z", seconds: 1_807 } : HOME);
      expect(evaluated.fits).toEqual(walking.fits);
      const serialized = JSON.stringify(walking);
      for (const leaked of ["12:30", "1807", "studio-place", "11:45"]) expect(serialized).not.toContain(leaked);
      assertNoTiming(walking);
    });

    it("Ticket 264: transit that cannot start in time stays unknown, never late", () => {
      const stop = commitment("stretch", "2026-09-16T12:15:00Z", "2026-09-16T12:45:00Z", place("studio"));
      const counted = { departureAt: "2026-09-16T11:45:00Z", arrivalAt: "2026-09-16T12:15:00Z", seconds: 1_807 };
      const projection = project({ commitments: [stop], defaultMode: "transit" }, [], (role) => role === "outbound" ? counted : HOME);
      expect(projection.fits).toEqual([{ ref: "stretch", conclusion: "unknown", basis: "travel_unknown",
        trip: { destinationRef: "stretch", role: "outbound" }, position: null }]);
    });

    it("Ticket 264: an event under way adds its trip home, and no conclusion about the past", () => {
      const projection = project({ commitments: [
        commitment("event-now", "2026-09-16T11:30:00Z", "2026-09-16T13:00:00Z", place("dentist")),
      ] }, [
        candidate("run", "2026-09-16T12:30:00Z", "2026-09-16T12:45:00Z"),
        candidate("started", "2026-09-16T11:45:00Z", "2026-09-16T12:30:00Z"),
        candidate("tea", "2026-09-16T13:10:00Z", "2026-09-16T13:30:00Z"),
        candidate("journal", "2026-09-16T22:00:00Z", "2026-09-16T22:30:00Z"),
      ], () => ({ departureAt: "2026-09-16T13:00:00Z", arrivalAt: "2026-09-16T13:43:07Z", seconds: 2_587 }));
      expect(projection.travelDay).toBe("yes");
      expect(projection.calendarEvents).toBe(true);
      expect(projection.trips).toEqual([{ destinationRef: null, role: "return", mode: "cycling", estimate: "current" }]);
      expect(projection.fits.map((fit) => [fit.ref, fit.conclusion, fit.basis, fit.trip?.role ?? null, fit.position])).toEqual([
        ["run", "fits", "travel_known", "return", "before"],
        ["tea", "does_not_fit", "travel_overlap", "return", null],
        ["journal", "fits", "travel_known", "return", "after"],
      ]);
      assertNoTiming(projection);
      expect(JSON.stringify(projection)).not.toContain("13:43");
    });

    it("Ticket 264: a started stop with no known end adds no trip and no unknown trip", () => {
      const projection = project({ commitments: [
        { ...commitment("event-now", "2026-09-16T11:30:00Z", "2026-09-16T13:00:00Z", place("dentist")), endAt: null },
      ] }, [candidate("journal", "2026-09-16T22:00:00Z", "2026-09-16T22:30:00Z")]);
      expect(projection).toEqual({ version: "2.0", travelDay: "no", calendarEvents: true, trips: [], fits: [] });
    });

    it("projects nothing while disabled or after a revision change", () => {
      const plan = resolveTravelPlan(planning({}));
      const input = evidence(plan, []);
      expect(resolveTravelEvidence(input).modelProjection).toBeNull();
      expect(resolveTravelEvidence({ ...input, modelProjection: "enabled", expectedJourneyRevision: "changed" }).modelProjection).toBeNull();
    });
  });

  describe("Ticket 265: a trip made unreliable by an earlier late arrival", () => {
    const exit = { arrivalSeconds: 0, exitSeconds: 300, settlingSeconds: 0 };
    // Every leg is a 20-minute walk from its ready time.
    function chain(reviewEnd: string, candidates: TravelEvidenceInput["collisionCandidates"]) {
      const plan = resolveTravelPlan(planning({ defaultMode: "walking", buffers: exit, commitments: [
        commitment("event-standup", "2026-09-16T14:00:00Z", "2026-09-16T15:00:00Z", place("standup")),
        commitment("event-review", "2026-09-16T14:30:00Z", reviewEnd, place("review")),
      ] }));
      const results = plan.legs.map((leg) => {
        const arrivalAt = Temporal.Instant.from(leg.readyAt).add({ seconds: 1200 }).toString();
        return { legId: leg.id, provenance: leg.provenance, estimate: estimate({ departureAt: leg.readyAt, arrivalAt, seconds: 1200 }) };
      });
      const result = resolveTravelEvidence({ ...evidence(plan, candidates), buffers: exit, results, modelProjection: "enabled" });
      return { result, projection: result.modelProjection! };
    }
    const fitOf = (projection: TravelTimingModelProjection, ref: string) => projection.fits.find((fit) => fit.ref === ref);

    it("the reviewer's example: no fit inside the window the trip home may take", () => {
      const { result, projection } = chain("2026-09-16T15:10:00Z", [
        candidate("stretch", "2026-09-16T15:36:00Z", "2026-09-16T15:40:00Z"),
        candidate("tea", "2026-09-16T15:20:00Z", "2026-09-16T15:30:00Z"),
        candidate("journal", "2026-09-16T15:45:00Z", "2026-09-16T16:00:00Z"),
      ]);
      // The onward trip arrives 15:25; the trip home was estimated 15:15-15:35.
      expect(result.legs.map(({ estimate: value }) => [value?.departureAt, value?.arrivalAt]).at(-1)).toEqual(["2026-09-16T15:15:00Z", "2026-09-16T15:35:00Z"]);
      expect(projection.trips.find((trip) => trip.role === "return")).toMatchObject({ estimate: "unknown" });
      expect(fitOf(projection, "stretch")).toMatchObject({ conclusion: "unknown", basis: "travel_unknown" });
      // Known travel still counts: the onward walk, 15:05-15:25, is reliable.
      expect(fitOf(projection, "tea")).toMatchObject({ conclusion: "does_not_fit", basis: "travel_overlap", trip: { role: "onward" } });
      expect(fitOf(projection, "journal")).toMatchObject({ conclusion: "fits", basis: "travel_known" });
      expect(projection.version).toBe("2.0");
      assertNoTiming(projection);
    });

    it("an on-time chain still fits", () => {
      const { result, projection } = chain("2026-09-16T15:30:00Z", [
        candidate("stretch", "2026-09-16T16:00:00Z", "2026-09-16T16:10:00Z"),
      ]);
      expect(result.completeTrip).toBe(true);
      expect(projection.trips.every((trip) => trip.estimate === "current")).toBe(true);
      expect(fitOf(projection, "stretch")).toMatchObject({ conclusion: "fits", basis: "travel_known" });
    });

    it("a Daily Brief option inside the window is not justified", () => {
      const facts = (projection: TravelTimingModelProjection) => ({ version: "1.0", routing: "on", usualMode: "walking", behaviors: [],
        route: { state: "available", conclusions: projection } }) as unknown as BriefingModelTravelFacts;
      const unreliable = chain("2026-09-16T15:10:00Z", [candidate("stretch", "2026-09-16T15:36:00Z", "2026-09-16T15:40:00Z")]).projection;
      expect(briefingTravelOptionPolicy(facts(unreliable), "stretch")).toEqual({ offer: true, fallback: false });
      const onTime = chain("2026-09-16T15:30:00Z", [candidate("stretch", "2026-09-16T16:00:00Z", "2026-09-16T16:10:00Z")]).projection;
      expect(briefingTravelOptionPolicy(facts(onTime), "stretch")).toEqual({ offer: true, fallback: true });
    });
  });

  /** No instant, number, provider field or place survives into the projection. */
  function assertNoTiming(projection: TravelTimingModelProjection): void {
    const allowedKeys = new Set(["version", "travelDay", "calendarEvents", "trips", "fits", "destinationRef", "role", "mode", "estimate", "ref", "conclusion", "basis", "trip", "position"]);
    const visit = (value: unknown): void => {
      if (typeof value === "number") throw new Error(`Number in model projection: ${value}`);
      if (typeof value === "string") expect(value).not.toMatch(/\d{4}-\d{2}-\d{2}T|\d{1,2}:\d{2}/);
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === "object") {
        for (const [key, item] of Object.entries(value)) {
          expect(allowedKeys.has(key)).toBe(true);
          visit(item);
        }
      }
    };
    visit(projection);
    const serialized = JSON.stringify(projection);
    for (const leaked of [OUTBOUND.departureAt, HOME.arrivalAt, String(OUTBOUND.seconds), String(HOME.seconds), "dentist-place", "latitude", "attribution"]) {
      expect(serialized).not.toContain(leaked);
    }
  }

  type LegEstimate = Readonly<{ departureAt: string; arrivalAt: string; seconds: number; expiresAt?: string }>;

  function project(
    overrides: Partial<TravelPlanningInput>,
    candidates: TravelEvidenceInput["collisionCandidates"],
    estimateFor: (role: string) => LegEstimate | null = (role) => role === "outbound" ? OUTBOUND : HOME,
  ): TravelTimingModelProjection {
    const plan = resolveTravelPlan(planning(overrides));
    const results = plan.legs.map((leg) => {
      const value = estimateFor(leg.role);
      return { legId: leg.id, provenance: leg.provenance, estimate: value ? estimate(value) : null, unavailableReason: value ? undefined : "no service" };
    });
    const commitments = plan.commitments.map((item) => ({ ref: item.ref, kind: item.kind === "behavior" ? "behavior" as const : "commitment" as const, startAt: item.startAt, endAt: item.endAt }));
    const projection = resolveTravelEvidence({ ...evidence(plan, [...commitments, ...candidates]), results, modelProjection: "enabled" }).modelProjection;
    if (!projection) throw new Error("Projection is missing.");
    return projection;
  }

  function planning(overrides: Partial<TravelPlanningInput>): TravelPlanningInput {
    return {
      journeyRef: "journey-1", journeyRevision: "journey-r1", now: NOW, grantRevision: "grant-1", defaultMode: "cycling",
      base: { ...place("home"), ref: "base", source: "saved_base" }, device: null, predictedOrigin: null, corrections: [],
      commitments: [commitment("event-1", "2026-09-16T18:30:00Z", "2026-09-16T20:30:00Z", place("dentist"))],
      buffers: ZERO,
      ...overrides,
    };
  }

  function evidence(plan: ReturnType<typeof resolveTravelPlan>, collisionCandidates: TravelEvidenceInput["collisionCandidates"]): TravelEvidenceInput {
    return { plan, results: [], collisionCandidates, buffers: ZERO, now: NOW, expectedJourneyRevision: plan.journeyRevision,
      expectedGrantRevision: plan.grantRevision, modelProjection: "disabled" };
  }

  function place(name: string): TravelEndpoint {
    return { ref: `${name}-place`, source: "calendar", sourceRevision: `${name}-r1`, point: { kind: "place_id", placeId: `${name}-place` } };
  }

  function commitment(ref: string, startAt: string, endAt: string, destination: TravelEndpoint): TravelCommitment {
    return { ref, revision: `${ref}-r1`, kind: ref.startsWith("event") ? "calendar" : "behavior", startAt, endAt,
      attendance: "physical", endpoint: destination, mode: null };
  }

  function candidate(ref: string, startAt: string, endAt: string | null): TravelEvidenceInput["collisionCandidates"][number] {
    return { ref, kind: "behavior", startAt, endAt };
  }

  function estimate(value: LegEstimate): TravelRouteEstimate {
    return { departureAt: value.departureAt, arrivalAt: value.arrivalAt, durationSeconds: value.seconds, warnings: [], fallback: false,
      attribution: "Synthetic provider", observedAt: "2026-09-16T11:59:00Z", expiresAt: value.expiresAt ?? "2026-09-17T12:00:00Z" };
  }
});

describe("travel spend repository", () => {
  it("reserves list-price microdollars through the atomic budget function", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ allowed: true, retry_after_seconds: 0, resets_at: null }], error: null });
    await expect(reserveTravelProviderSpend({ rpc } as never, 15_000)).resolves.toEqual({ allowed: true, retryAfterSeconds: 0, resetsAt: null });
    expect(rpc).toHaveBeenCalledWith("reserve_travel_provider_spend", { requested_microdollars: 15_000 });
  });

  it("returns the renewal instant with a refusal", async () => {
    const rpc = vi.fn().mockResolvedValue({ data: [{ allowed: false, retry_after_seconds: 3_600, resets_at: "2026-11-01T04:00:00+00:00" }], error: null });
    await expect(reserveTravelProviderSpend({ rpc } as never, 5_000)).resolves.toEqual({ allowed: false, retryAfterSeconds: 3_600, resetsAt: "2026-11-01T04:00:00+00:00" });
  });

  it("fails closed for a malformed decision", async () => {
    await expect(reserveTravelProviderSpend({ rpc: vi.fn().mockResolvedValue({ data: [], error: null }) } as never, 5_000)).rejects.toThrow("did not return a decision");
    await expect(reserveTravelProviderSpend({ rpc: vi.fn().mockResolvedValue({ data: [{ allowed: false, retry_after_seconds: 60, resets_at: null }], error: null }) } as never, 5_000)).rejects.toThrow("did not return a decision");
  });
});


it("reads only the selected owner's local month and distinguishes failure from zero", async () => {
  const maybeSingle = vi.fn().mockResolvedValue({ data: { reserved_microdollars: 125_000 }, error: null });
  const eq = vi.fn().mockReturnThis();
  const select = vi.fn(() => ({ eq, maybeSingle }));
  eq.mockReturnValue({ eq, maybeSingle });
  const from = vi.fn(() => ({ select }));
  expect(await readTravelMonthSpend({ from } as never, "owner", "2026-11-01")).toBe(125_000);
  expect(from).toHaveBeenCalledWith("travel_spend_owner_month");
  expect(eq.mock.calls).toEqual([["user_id", "owner"], ["local_month", "2026-11-01"]]);
  maybeSingle.mockResolvedValue({ data: null, error: null } as never);
  expect(await readTravelMonthSpend({ from } as never, "owner", "2026-11-01")).toBe(0);
  maybeSingle.mockResolvedValue({ data: null, error: new Error("unavailable") } as never);
  await expect(readTravelMonthSpend({ from } as never, "owner", "2026-11-01")).rejects.toThrow("unavailable");
});
