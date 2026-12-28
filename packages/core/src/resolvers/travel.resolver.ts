import { Temporal } from "@js-temporal/polyfill";

import { sha256 } from "../hash";
import { TRAVEL_PLACE_KEY_PATTERN } from "../services/travel-place-key";
import { TRAVEL_LEG_READY_AFTER_END, travelArrivalAfterTarget } from "../services/travel-refresh-policy";
import type { BehaviorDurationEstimate } from "../types/day-progress";
import type { TimelineOccurrenceView } from "../types/timeline";

import type {
  TravelCommitment,
  TravelEndpoint,
  TravelEvidenceLeg,
  TravelEvidenceInput,
  TravelEvidenceResult,
  TravelJourneyCorrection,
  TravelLegProvenance,
  TravelLegRole,
  TravelModelFit,
  TravelModelTrip,
  TravelOccupiedSegment,
  TravelOccupiedSpan,
  TravelPlannedLeg,
  TravelPlanningInput,
  TravelPlanningResult,
  TravelPoint,
  TravelResolvedLegEvidence,
  TravelRouteEstimate,
  TravelTimingModelProjection,
  TravelUnknownLeg,
} from "../types/travel";
import { TRAVEL_EVIDENCE_VERSION, TRAVEL_MODEL_PROJECTION_VERSION } from "../types/travel";
import { resolveTravelWeather } from "./weather-margin.resolver";
import { compareCodePoints } from "../text-order";

/** A Behavior must name a destination explicitly. Home remains a route origin and return point. */
export function behaviorTravelPlace(behavior: Readonly<{ whereKind: string | null; locationText: string | null }> | undefined): string | null {
  return behavior?.whereKind === "place" && behavior.locationText?.trim() ? behavior.locationText : null;
}

const DEFAULT_MAX_DEVICE_AGE_SECONDS = 60;
const DEFAULT_MAX_DEVICE_ACCURACY_METERS = 100;
const DEFAULT_MAX_LEGS = 8;

export function resolveTravelPlan(input: TravelPlanningInput): TravelPlanningResult {
  const now = instant(input.now, "Travel now");
  validateNonEmpty(input.journeyRef, "Journey ref");
  validateNonEmpty(input.journeyRevision, "Journey revision");
  validateNonEmpty(input.grantRevision, "Travel grant revision");
  validateBuffers(input.buffers);
  const maxDeviceAge = nonNegative(
    input.maxDeviceAgeSeconds ?? DEFAULT_MAX_DEVICE_AGE_SECONDS,
    "Maximum device age",
  );
  const maxDeviceAccuracy = nonNegative(
    input.maxDeviceAccuracyMeters ?? DEFAULT_MAX_DEVICE_ACCURACY_METERS,
    "Maximum device accuracy",
  );
  const maxLegs = positiveInteger(input.maxLegs ?? DEFAULT_MAX_LEGS, "Maximum travel legs");
  const commitments = [...input.commitments]
    .filter((commitment) => !commitment.excluded)
    .sort((left, right) => Temporal.Instant.compare(
      instant(left.startAt, "Commitment start"),
      instant(right.startAt, "Commitment start"),
    ) || compareCodePoints(left.ref, right.ref));
  validateCommitments(commitments);
  const futureCommitments = commitments.filter((commitment) =>
    Temporal.Instant.compare(instant(commitment.startAt, "Commitment start"), now) > 0
  );
  for (const endpoint of [input.base, input.device, input.predictedOrigin]) {
    if (endpoint) validateEndpoint(endpoint);
  }

  const corrections = validCorrections(input.corrections, input.journeyRef);
  const observedOrigin = selectObservedOrigin({
    input,
    corrections,
    now,
    maxDeviceAge,
    maxDeviceAccuracy,
  });
  const initialOrigin = observedOrigin ?? input.base;
  const currentStop = selectCurrentStop(commitments, corrections, input.base, now);
  // Ticket 264: a stop in progress is the prior stop. A fresh device or an explicit
  // correction still names the origin of the next departure, which then waits for the stop's end.
  const overriddenStop = currentStop && observedOrigin ? currentStop.commitment : null;
  const immediateReadyAt = (overriddenStop && readyAfter(overriddenStop, input.buffers.exitSeconds)) ?? now.toString();
  const legs: TravelPlannedLeg[] = [];
  const unknownLegs: TravelUnknownLeg[] = [];
  let priorEndpoint: TravelEndpoint | null = overriddenStop ? observedOrigin : currentStop?.endpoint ?? initialOrigin;
  let priorCommitment: TravelCommitment | null = overriddenStop ? null : currentStop?.commitment ?? null;
  let chained = Boolean(priorEndpoint);

  for (const commitment of futureCommitments) {
    const corrected = correctionFor(corrections, commitment.ref, commitment.revision);
    const destination = corrected?.endpoint ?? commitment.endpoint;
    if (commitment.attendance !== "physical") {
      // The stop past the bounded source read (decision D12): no route and no time.
      unknownLegs.push(unknownLeg(
        priorCommitment ? "onward" : "outbound",
        priorCommitment?.ref ?? null,
        commitment.ref,
        "leg_limit",
      ));
      priorEndpoint = null;
      priorCommitment = null;
      chained = false;
      continue;
    }
    if (!destination) {
      unknownLegs.push(unknownLeg(
        priorCommitment ? "onward" : "outbound",
        priorCommitment?.ref ?? null,
        commitment.ref,
        "destination_unknown",
      ));
      priorEndpoint = null;
      priorCommitment = null;
      chained = false;
      continue;
    }
    validateEndpoint(destination);

    const role: TravelLegRole = priorCommitment ? "onward" : "outbound";
    if (priorEndpoint && chained && samePlace(priorEndpoint.point, destination.point)) {
      // Consecutive stops at the same place need no travel and no route call (Ticket 214).
    } else if (!priorEndpoint || !chained) {
      unknownLegs.push(unknownLeg(role, priorCommitment?.ref ?? null, commitment.ref, "origin_unknown"));
    } else if (legs.length >= maxLegs) {
      unknownLegs.push(unknownLeg(role, priorCommitment?.ref ?? null, commitment.ref, "leg_limit"));
    } else {
      const readyAt = priorCommitment
        ? readyAfter(priorCommitment, input.buffers.exitSeconds)
        : immediateReadyAt;
      if (!readyAt) {
        unknownLegs.push(unknownLeg(role, priorCommitment?.ref ?? null, commitment.ref, "timing_unknown"));
      } else {
        const arrivalTarget = instant(commitment.startAt, "Commitment start")
          .subtract({ seconds: input.buffers.arrivalSeconds });
        legs.push(plannedLeg({
          input,
          role,
          origin: priorEndpoint,
          destination,
          originCommitmentRef: priorCommitment?.ref ?? null,
          destinationCommitmentRef: commitment.ref,
          readyAt,
          timing: { kind: "arrive_by", at: arrivalTarget.toString() },
          mode: commitment.mode ?? input.defaultMode,
          destinationPlaceKey: commitment.placeKey,
        }));
      }
    }

    priorEndpoint = destination;
    priorCommitment = commitment;
    chained = true;
  }

  const lastStop = priorCommitment ?? overriddenStop;
  // Ticket 267: after a last stop at Home there is no trip home, and no route call for one.
  const endsAtHome = !!lastStop && lastStop === priorCommitment && !!priorEndpoint && chained && !!input.base &&
    samePlace(priorEndpoint.point, input.base.point);
  let noReturnFrom: TravelPlanningResult["noReturnFrom"];
  if (lastStop && endsAtHome) {
    noReturnFrom = { commitmentRef: lastStop.ref, readyAt: readyAfter(lastStop, input.buffers.exitSeconds) };
  } else if (lastStop && priorEndpoint) {
    if (!input.base) {
      unknownLegs.push(unknownLeg("return", lastStop.ref, null, "return_base_missing"));
    } else if (legs.length >= maxLegs) {
      unknownLegs.push(unknownLeg("return", lastStop.ref, null, "leg_limit"));
    } else {
      validateEndpoint(input.base);
      const readyAt = readyAfter(lastStop, input.buffers.exitSeconds);
      if (!readyAt) {
        unknownLegs.push(unknownLeg("return", lastStop.ref, null, "timing_unknown"));
      } else {
        legs.push(plannedLeg({
          input,
          role: "return",
          origin: priorEndpoint,
          destination: input.base,
          originCommitmentRef: lastStop.ref,
          destinationCommitmentRef: null,
          readyAt,
          timing: { kind: "depart_at", at: readyAt },
          mode: lastStop.mode ?? input.defaultMode,
          // The trip home follows the last stop's mode; it offers no place choice.
          destinationPlaceKey: lastStop.placeKey === undefined ? undefined : null,
        }));
      }
    }
  }

  return {
    journeyRef: input.journeyRef,
    journeyRevision: input.journeyRevision,
    grantRevision: input.grantRevision,
    commitments,
    legs,
    unknownLegs,
    ...(noReturnFrom ? { noReturnFrom } : {}),
  };
}

export function resolveTravelEvidence(input: TravelEvidenceInput): TravelEvidenceResult {
  const now = instant(input.now, "Travel evidence now");
  validateBuffers(input.buffers);
  const planRevisionCurrent = input.plan.journeyRevision === input.expectedJourneyRevision;
  const grantCurrent = input.plan.grantRevision === input.expectedGrantRevision;
  const resultByLeg = uniqueResults(input.results);
  const plannedLegIds = new Set(input.plan.legs.map((leg) => leg.id));
  for (const resultId of resultByLeg.keys()) {
    if (!plannedLegIds.has(resultId)) throw new Error("Travel route result must belong to the current plan.");
  }
  const commitmentEnds = new Map(input.plan.commitments.map((commitment) => [commitment.ref, commitment.endAt]));
  const routedLegs = input.plan.legs.map((leg): TravelResolvedLegEvidence => {
    if (!planRevisionCurrent || !grantCurrent) {
      return rejected(publicLeg(leg), "rejected_revision", "Journey or grant revision changed.");
    }
    const result = resultByLeg.get(leg.id);
    if (!result) return rejected(publicLeg(leg), "unavailable", "Route result is missing.");
    if (!sameProvenance(leg.provenance, result.provenance)) {
      return rejected(publicLeg(leg), "rejected_revision", "Route endpoint or grant revision changed.");
    }
    if (!result.estimate) {
      return rejected(publicLeg(leg), "unavailable", result.unavailableReason ?? "Route unavailable.");
    }
    validateEstimate(result.estimate);
    if (Temporal.Instant.compare(instant(result.estimate.expiresAt, "Route expiry"), now) <= 0) {
      return rejected(publicLeg(leg), "stale", "Route estimate expired.");
    }
    if (Temporal.Instant.compare(instant(result.estimate.observedAt, "Route observation"), now) > 0) {
      return rejected(publicLeg(leg), "rejected_revision", "Route observation is in the future.");
    }
    const destinationEnd = commitmentEnds.get(leg.destinationCommitmentRef ?? "");
    if (destinationEnd && Temporal.Instant.compare(instant(leg.readyAt, "Route ready time"), instant(destinationEnd, "Commitment end")) >= 0) {
      return rejected(publicLeg(leg), "unavailable", "Route is ready only after its destination ends.");
    }
    const timed = fromReadyTime(leg, result.estimate);
    if (!timed) return rejected(publicLeg(leg), "unavailable", "Route departs before its ready time.");
    const late = leg.request.timing.kind === "arrive_by" &&
      travelArrivalAfterTarget(instant(timed.arrivalAt, "Route arrival").toString(), instant(leg.request.timing.at, "Arrival target").toString());
    const estimate = late ? { ...timed, warnings: [...timed.warnings,
      "Estimated arrival is after the planned arrival time."] } : timed;
    return { leg: publicLeg(leg), state: "current", estimate, reason: null, ...(late ? { late: true } : {}) };
  });
  // Ticket 218: the weather margin is its own input beside the buffers, never a share of the route.
  const weather = resolveTravelWeather({ weather: input.weather, plannedLegs: input.plan.legs, legs: routedLegs,
    now: input.now, current: planRevisionCurrent && grantCurrent });
  const legs = weather.legs;

  const segments = planRevisionCurrent && grantCurrent
    ? resolveSegments(input.plan.commitments, legs, input.buffers, weather.segments)
    : [];
  const occupiedSpans = mergeSegments(segments);
  const collisions = resolveTravelCollisions(segments, input.collisionCandidates);
  const returnLeg = legs.find((entry) => entry.leg.role === "return") ?? null;
  // Ticket 265: a trip that leaves before the previous one arrives makes every later time unreliable.
  // Ticket 267: a day that ends at Home is complete without a trip home.
  const noReturn = input.plan.noReturnFrom ?? null;
  const completeTrip = input.plan.unknownLegs.length === 0 &&
    (legs.length > 0 || !!noReturn) &&
    legs.every((entry) => entry.state === "current") &&
    (returnLeg ? returnLeg.state === "current" : !!noReturn) &&
    travelLegsAfterLateArrival(legs).size === 0;
  // Free again once the last stop's ready time has settled, as the trip home from Home used to say.
  const finalAvailabilityAt = !completeTrip ? null
    : returnLeg?.state === "current" && returnLeg.estimate
      ? instant(returnLeg.weather?.arrivalAt ?? returnLeg.estimate.arrivalAt, "Return arrival")
        .add({ seconds: input.buffers.settlingSeconds })
        .toString()
      : !returnLeg && noReturn?.readyAt
        ? instant(noReturn.readyAt, "Route ready time").add({ seconds: input.buffers.settlingSeconds }).toString()
        : null;
  const modelProjection = input.modelProjection === "enabled" && planRevisionCurrent && grantCurrent
    ? resolveTravelModelProjection(input.plan, legs, segments, input.collisionCandidates, now)
    : null;

  return {
    version: TRAVEL_EVIDENCE_VERSION,
    journeyRef: input.plan.journeyRef,
    legs,
    unknownLegs: planRevisionCurrent && grantCurrent ? input.plan.unknownLegs : [],
    segments,
    occupiedSpans,
    collisions,
    completeTrip,
    finalAvailabilityAt,
    ...(weather.summary ? { weather: weather.summary } : {}),
    modelProjection,
  };
}

/**
 * Ticket 265: legs that would leave before the previous leg arrives, with the shortfall in
 * seconds. A shortfall carries forward until a later stop has room to absorb it. A leg with
 * no origin stop starts a new chain, and a leg with no estimate ends what can be known.
 */
export function travelLegsAfterLateArrival(
  legs: readonly Pick<TravelResolvedLegEvidence, "leg" | "estimate" | "weather">[],
): ReadonlyMap<string, number> {
  const shortfalls = new Map<string, number>();
  let carriedArrival: Temporal.Instant | null = null;
  for (const { leg, estimate, weather } of legs) {
    if (!leg.originCommitmentRef) carriedArrival = null;
    if (!estimate) { carriedArrival = null; continue; }
    const departure = instant(weather?.departureAt ?? estimate.departureAt, "Route departure");
    const arrival = instant(weather?.arrivalAt ?? estimate.arrivalAt, "Route arrival");
    const shortfall = carriedArrival && Temporal.Instant.compare(carriedArrival, departure) > 0
      ? Math.ceil(carriedArrival.since(departure).total("seconds")) // Temporal rejects fractional seconds.
      : 0;
    if (shortfall > 0) shortfalls.set(leg.id, shortfall);
    carriedArrival = arrival.add({ seconds: shortfall });
  }
  return shortfalls;
}

/** Reuse estimates after manual decisions; never invent a route around a resolved stop. */
export function resolveTravelAfterDecisions(
  evidence: Omit<TravelEvidenceResult, "modelProjection">,
  occurrences: readonly Pick<TimelineOccurrenceView, "id" | "status">[],
  durationEstimates: Readonly<Record<string, BehaviorDurationEstimate>> = {},
): Omit<TravelEvidenceResult, "modelProjection"> | null {
  // An omitted stop or changed duration needs routes we cannot infer from cached estimates.
  const unresolvedRefs = new Set(occurrences.filter(occurrence => occurrence.status === "unresolved").map(occurrence => occurrence.id));
  const resolvedRefs = new Set(occurrences.filter(occurrence => occurrence.status !== "unresolved").map(occurrence => occurrence.id));
  if (evidence.behaviorSources?.some(source => {
    if (!unresolvedRefs.has(source.ref)) return false;
    const duration = durationEstimates[source.behaviorId];
    return !source.unresolved || (source.durationSeconds !== undefined &&
      source.durationSeconds !== (duration?.kind === "known" ? duration.seconds : null));
  })) return null;
  if (!resolvedRefs.size) return evidence;
  const legs = evidence.legs.filter(({ leg }) =>
    !resolvedRefs.has(leg.originCommitmentRef ?? "") && !resolvedRefs.has(leg.destinationCommitmentRef ?? ""));
  const legIds = new Set(legs.map(({ leg }) => leg.id));
  const segments = evidence.segments.filter(segment =>
    !segment.sourceRefs.some(ref => resolvedRefs.has(ref)) && (!segment.legId || legIds.has(segment.legId)));
  const segmentById = new Map(segments.map(segment => [segment.id, segment]));
  const collisions = evidence.collisions.flatMap(collision => {
    if (resolvedRefs.has(collision.candidateRef)) return [];
    const segmentIds = collision.segmentIds.filter(id => segmentById.has(id));
    return segmentIds.length ? [{ ...collision, segmentIds,
      travelCreated: segmentIds.some(id => segmentById.get(id)!.kind !== "commitment") }] : [];
  });
  const changed = legs.length !== evidence.legs.length || segments.length !== evidence.segments.length;
  // Ticket 265: a leg from a resolved stop to a later stop has no usable route now. It moves to
  // the unknown legs, which only the departure model reads, so the next trip does not skip that stop.
  const withdrawn = evidence.legs.flatMap(({ leg }): TravelUnknownLeg[] =>
    resolvedRefs.has(leg.originCommitmentRef ?? "") && leg.destinationCommitmentRef && !resolvedRefs.has(leg.destinationCommitmentRef)
      ? [{ role: leg.role, originCommitmentRef: leg.originCommitmentRef, destinationCommitmentRef: leg.destinationCommitmentRef, reason: "origin_unknown", blockerResolved: true }]
      : []);
  const unknownLegs = [...unknownLegsAfterDecisions(evidence.unknownLegs ?? [], resolvedRefs), ...withdrawn];
  // Ticket 268: resolving the last stop removes the trip home. While an earlier stop remains, the
  // trip home now leaves from it, which only a new plan can time, so the trip shows as changed.
  const isHome = (role: TravelLegRole) => role === "return";
  const homeBefore = evidence.legs.some(({ leg }) => isHome(leg.role)) || (evidence.unknownLegs ?? []).some((leg) => isHome(leg.role));
  const homeAfter = legs.some(({ leg }) => isHome(leg.role)) || unknownLegs.some((leg) => isHome(leg.role));
  const remainingStop = homeBefore && !homeAfter
    ? [...legs.map(({ leg }) => leg), ...unknownLegs].filter((leg) => !isHome(leg.role) && leg.destinationCommitmentRef).at(-1)?.destinationCommitmentRef ?? null
    : null;
  if (remainingStop) unknownLegs.push({ role: "return", originCommitmentRef: remainingStop, destinationCommitmentRef: null, reason: "origin_unknown", blockerResolved: true });
  return { ...evidence, legs, segments, collisions, occupiedSpans: mergeSegments(segments),
    // Evidence from a released server may have no unknown legs. It gains the field only when one exists.
    ...(evidence.unknownLegs || unknownLegs.length ? { unknownLegs } : {}),
    completeTrip: !changed && evidence.completeTrip, finalAvailabilityAt: changed ? null : evidence.finalAvailabilityAt };
}

/**
 * Ticket 268: a Behavior inside a trip that leaves before the previous trip arrives cannot be
 * cleared by that trip's route times. Each such leg occupies its ready time until its route
 * arrival plus the shortfall, the span the Daily Brief and model projection treat as unknown.
 */
export function travelUnreliableSegments(
  evidence: Pick<TravelEvidenceResult, "legs">,
): TravelOccupiedSegment[] {
  const shortfalls = travelLegsAfterLateArrival(evidence.legs);
  return evidence.legs.flatMap((entry): TravelOccupiedSegment[] => {
    const shortfall = shortfalls.get(entry.leg.id);
    if (shortfall === undefined || !entry.estimate) return [];
    const endAt = instant(entry.weather?.arrivalAt ?? entry.estimate.arrivalAt, "Route arrival").add({ seconds: shortfall });
    if (Temporal.Instant.compare(instant(entry.leg.readyAt, "Route ready time"), endAt) >= 0) return [];
    const sourceRefs = [entry.leg.originCommitmentRef, entry.leg.destinationCommitmentRef].filter((ref): ref is string => ref !== null);
    return [segment(`unreliable:${entry.leg.id}`, "route", entry.leg.readyAt, endAt.toString(), sourceRefs, entry.leg.id)];
  });
}

type TravelDisplayEvidence = Omit<TravelEvidenceResult, "modelProjection">;

/**
 * Ticket 268: stops whose source no longer matches. A stop is changed when it is gone from the
 * current sources, or its revision (start, end, location, attendance) differs. Revisions are
 * opaque strings or digests; a stop new since the view says nothing about the view's trips.
 */
export function changedTravelStops(
  previous: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
): Set<string> {
  return new Set(Object.keys(previous).filter((ref) => current[ref] !== previous[ref]));
}

/** A stop's time and place on this device's list: what a hosted route plans the trip to it from. */
export type TravelStopRoute = Readonly<{ startAt: string; endAt: string | null; placeKey: string | null }>;

/**
 * Codex review of the Mac 0.1.9 follow-up: the hosted response routed this stop at the time and
 * place this device lists now. The stop's own segment gives the routed start and end, and each
 * leg to it gives the routed place key. A stop the response routed differently, or did not time
 * or place, is not covered by the view.
 */
function routedAsListed(ref: string, stop: TravelStopRoute | undefined, evidence: TravelDisplayEvidence): boolean {
  if (!stop?.endAt || !stop.placeKey) return false;
  const span = evidence.segments.find((value) => value.kind === "commitment" && value.id === `commitment:${ref}`);
  if (!span || Temporal.Instant.compare(instant(span.startAt, "Commitment start"), instant(stop.startAt, "Stop start")) !== 0 ||
    Temporal.Instant.compare(instant(span.endAt, "Commitment end"), instant(stop.endAt, "Stop end")) !== 0) return false;
  const places = evidence.legs.filter(({ leg }) => leg.destinationCommitmentRef === ref).map(({ leg }) => leg.destinationPlaceKey);
  return places.length > 0 && places.every((placeKey) => placeKey === stop.placeKey);
}

/**
 * Follow-up after Mac 0.1.9: the current sources only add stops that `evidence` already routed
 * at their listed time and place, and no stop the view was made from changed or went. The hosted
 * route reads Calendar itself, so it can route a new event before this device's Calendar list has
 * it. When the list catches up, the view already covers the new stop, and a new request would
 * route the same trips again. An event that moved in between needs that new request.
 */
export function travelSourcesOnlyAddRoutedStops(
  previous: Readonly<Record<string, string>>,
  current: Readonly<Record<string, string>>,
  evidence: TravelDisplayEvidence,
  stops: Readonly<Record<string, TravelStopRoute>>,
): boolean {
  if (changedTravelStops(previous, current).size) return false;
  const added = Object.keys(current).filter((ref) => !Object.hasOwn(previous, ref));
  if (!added.length) return false;
  return added.every((ref) => routedAsListed(ref, stops[ref], evidence));
}

/**
 * Ticket 268: a kept view shown before any new response, with every trip to or from a changed
 * stop withdrawn. Such a trip keeps its place as `rejected_revision`, which the departure model
 * shows as "The trip to {event} changed." with Refresh travel. Its segments and collisions go.
 * Pure: no clock and no position.
 */
export function withdrawChangedTravelTrips(
  evidence: TravelDisplayEvidence,
  changedRefs: ReadonlySet<string>,
): TravelDisplayEvidence {
  const touches = (leg: TravelEvidenceLeg) => changedRefs.has(leg.originCommitmentRef ?? "") || changedRefs.has(leg.destinationCommitmentRef ?? "");
  const withdrawn = new Set(evidence.legs.filter(({ leg }) => touches(leg)).map(({ leg }) => leg.id));
  if (!withdrawn.size) return evidence;
  const legs = evidence.legs.map((entry): TravelResolvedLegEvidence => withdrawn.has(entry.leg.id)
    ? { leg: entry.leg, state: "rejected_revision", estimate: null, reason: "Trip source changed." } : entry);
  const segments = evidence.segments.filter((value) => !(value.legId && withdrawn.has(value.legId)) &&
    !(value.kind === "commitment" && value.sourceRefs.some((ref) => changedRefs.has(ref))));
  const segmentIds = new Set(segments.map((value) => value.id));
  const segmentById = new Map(segments.map((value) => [value.id, value]));
  const collisions = evidence.collisions.flatMap((collision) => {
    const ids = collision.segmentIds.filter((id) => segmentIds.has(id));
    return ids.length ? [{ ...collision, segmentIds: ids, travelCreated: ids.some((id) => segmentById.get(id)!.kind !== "commitment") }] : [];
  });
  return { ...evidence, legs, segments, occupiedSpans: mergeSegments(segments), collisions, completeTrip: false, finalAvailabilityAt: null };
}

/**
 * Ticket 268: a trip is the stop it serves, whatever its role: the stop it goes to, or for the
 * trip home the stop it leaves (`travelTripMatches`). An onward trip becomes outbound once its
 * earlier stop ends, and is still the same trip.
 */
function tripIdentity(leg: TravelEvidenceLeg): string {
  return leg.role === "return" ? `home:${leg.originCommitmentRef ?? ""}` : `to:${leg.destinationCommitmentRef ?? ""}`;
}

/**
 * Ticket 268: the same trip, with nothing it was planned from changed. A leg from Home or the
 * device is ready at request time, so its ready time and origin say nothing about the trip. A leg
 * from the same stop must keep that stop's revision and ready time.
 */
function sameTrip(left: TravelEvidenceLeg, right: TravelEvidenceLeg, plannedStops: ReadonlySet<string>,
  originEnded: (ref: string) => boolean): "same" | "origin_changed" | "different" {
  if (tripIdentity(left) !== tripIdentity(right) || left.mode !== right.mode ||
    left.provenance.destinationSource !== right.provenance.destinationSource ||
    left.provenance.destinationRevision !== right.provenance.destinationRevision ||
    left.provenance.grantRevision !== right.provenance.grantRevision) return "different";
  // The same stop: nothing about it may have changed.
  if (left.originCommitmentRef && left.originCommitmentRef === right.originCommitmentRef) {
    return left.readyAt === right.readyAt && left.provenance.originSource === right.provenance.originSource &&
      left.provenance.originRevision === right.provenance.originRevision ? "same" : "origin_changed";
  }
  // From Home or the device both times: ready at request time, so nothing to compare.
  if (!left.originCommitmentRef && !right.originCommitmentRef) return "same";
  // The one fallback: an onward trip whose earlier stop has passed, now outbound from Home or the
  // device. A stop still in the new plan has not passed; the stops were reordered instead. A stop
  // that left the plan before its end was deleted, not passed (R7).
  if (left.role === "onward" && right.role === "outbound" && !right.originCommitmentRef && left.originCommitmentRef &&
    !plannedStops.has(left.originCommitmentRef) && originEnded(left.originCommitmentRef)) return "same";
  // A stop inserted or reordered before this one: an estimate from another origin never carries over.
  return "origin_changed";
}

function shownArrival(entry: TravelResolvedLegEvidence): Temporal.Instant | null {
  return entry.estimate ? instant(entry.weather?.arrivalAt ?? entry.estimate.arrivalAt, "Route arrival") : null;
}

/**
 * Ticket 268 (decision D1, C1): keeps every leave time Cadence already knows. Merges a new
 * route response into the previous one per trip, matched on the stop each trip serves, because
 * leg IDs change with each device sample and an onward trip becomes outbound once its earlier
 * stop ends. A trip the new response did not route, or failed to route, keeps its last estimate
 * on the new leg, which the departure model marks "Last estimate" once it expires. A trip is
 * withdrawn when anything it was planned from changed, when the new plan rejects it, when it can
 * no longer leave before its destination ends, or once it has arrived. Pure; `now` is injected.
 * Device positions never enter the result.
 */
export function mergeTravelLastEstimates(
  previous: TravelDisplayEvidence | null | undefined,
  next: TravelDisplayEvidence,
  now: string,
): TravelDisplayEvidence {
  if (!previous) return next;
  const at = instant(now, "Merge now");
  const known = new Map(previous.legs.flatMap((entry) => entry.estimate && entry.state === "current"
    ? [[tripIdentity(entry.leg), entry] as const] : []));
  /** Previous leg ID to the new leg that carries its estimate. */
  const carried = new Map<string, string>();
  const plannedStops = new Set([...next.legs.map(({ leg }) => leg), ...(next.unknownLegs ?? [])]
    .flatMap((leg) => [leg.originCommitmentRef, leg.destinationCommitmentRef]).filter((ref): ref is string => !!ref));
  // A stop has passed only when its known end, from the previous view, is not after now.
  const originEnded = (ref: string) => previous.segments.some((value) => value.kind === "commitment" && value.id === `commitment:${ref}` &&
    Temporal.Instant.compare(instant(value.endAt, "Commitment end"), at) <= 0);
  const legs = next.legs.map((entry): TravelResolvedLegEvidence => {
    if (entry.estimate || entry.state !== "unavailable" || entry.reason === TRAVEL_LEG_READY_AFTER_END) return entry;
    const last = known.get(tripIdentity(entry.leg));
    if (!last) return entry;
    const match = sameTrip(last.leg, entry.leg, plannedStops, originEnded);
    // The trip now starts somewhere else: it reads as changed, with Refresh travel.
    if (match === "origin_changed") return { leg: entry.leg, state: "rejected_revision", estimate: null, reason: "Trip origin changed." };
    if (match === "different") return entry;
    const arrival = shownArrival(last);
    if (!arrival || Temporal.Instant.compare(arrival, at) <= 0) return entry;
    carried.set(last.leg.id, entry.leg.id);
    return { leg: entry.leg, state: "current", estimate: last.estimate, reason: null,
      ...(last.late ? { late: true } : {}), ...(last.weather ? { weather: last.weather } : {}) };
  });
  if (!carried.size) return legs.some((entry, index) => entry !== next.legs[index]) ? { ...next, legs, completeTrip: false, finalAvailabilityAt: null } : next;
  const carriedIds = new Set(carried.values());
  const renamed = (id: string) => { for (const [from, to] of carried) if (id.includes(from)) return id.split(from).join(to); return id; };
  const kept = previous.segments.filter((value) => value.legId && carried.has(value.legId))
    .map((value) => ({ ...value, id: renamed(value.id), legId: carried.get(value.legId!)! }));
  const keptIds = new Set(kept.map((value) => value.id));
  const segments = [
    ...next.segments.filter((value) => !value.legId || !carriedIds.has(value.legId)),
    ...kept,
  ].sort((left, right) => Temporal.Instant.compare(instant(left.startAt, "Occupied segment start"), instant(right.startAt, "Occupied segment start")) || compareCodePoints(left.id, right.id));
  const segmentById = new Map(segments.map((value) => [value.id, value]));
  const collisionIds = new Map<string, string[]>();
  const add = (candidateRef: string, ids: readonly string[]) => {
    if (ids.length) collisionIds.set(candidateRef, [...new Set([...(collisionIds.get(candidateRef) ?? []), ...ids])]);
  };
  for (const collision of next.collisions) add(collision.candidateRef, collision.segmentIds.filter((id) => segmentById.has(id)));
  for (const collision of previous.collisions) add(collision.candidateRef, collision.segmentIds.map(renamed).filter((id) => keptIds.has(id)));
  const collisions = [...collisionIds].map(([candidateRef, segmentIds]) => ({ candidateRef, segmentIds,
    travelCreated: segmentIds.some((id) => segmentById.get(id)!.kind !== "commitment") }));
  const home = legs.find((entry) => entry.leg.role === "return") ?? null;
  const completeTrip = (next.unknownLegs ?? []).length === 0 && legs.length > 0 &&
    legs.every((entry) => entry.state === "current" && !!entry.estimate) &&
    (!!home || next.completeTrip || previous.completeTrip) && travelLegsAfterLateArrival(legs).size === 0;
  const settled = home ? segments.find((value) => value.kind === "settling_buffer" && value.legId === home.leg.id)?.endAt ?? shownArrival(home)?.toString() ?? null : null;
  return { ...next, legs, segments, occupiedSpans: mergeSegments(segments), collisions, completeTrip,
    finalAvailabilityAt: !completeTrip ? null : home ? settled : next.finalAvailabilityAt ?? previous.finalAvailabilityAt };
}

/** A leg blocked by a stop the user has just resolved is marked, so nothing blames a missing Home. */
function unknownLegsAfterDecisions(unknownLegs: readonly TravelUnknownLeg[], resolvedRefs: ReadonlySet<string>): TravelUnknownLeg[] {
  const leaves = (leg: TravelUnknownLeg) => resolvedRefs.has(leg.destinationCommitmentRef ?? "") ||
    (resolvedRefs.has(leg.originCommitmentRef ?? "") && !leg.destinationCommitmentRef);
  return unknownLegs.flatMap((leg, index) => {
    if (leaves(leg)) return [];
    const previous = unknownLegs[index - 1];
    const blockerLeft = leg.reason === "origin_unknown" && !!previous && leaves(previous) &&
      previous.reason === "destination_unknown";
    return [blockerLeft ? { ...leg, blockerResolved: true as const } : leg];
  });
}

type OpenWindow = Readonly<{ startAt: Temporal.Instant | null; endAt: Temporal.Instant | null }>;

type ModelTripAnchor = Readonly<{
  trip: TravelModelTrip;
  /** Destination start, or the last stop's end for the trip home. Used for ordering only. */
  anchor: Temporal.Instant | null;
  /** Time travel may occupy while its estimate is unknown. A `null` bound is open. */
  uncertain: OpenWindow | null;
}>;

/**
 * Ticket 219: Cadence's own conclusions for model input (`docs/LEGAL.md` L-001).
 * Instants are compared here and never leave this function. Unknown travel
 * never becomes free time: it makes an overlapping fit `unknown`.
 */
function resolveTravelModelProjection(
  plan: TravelPlanningResult,
  legs: readonly TravelResolvedLegEvidence[],
  segments: readonly TravelOccupiedSegment[],
  candidates: TravelEvidenceInput["collisionCandidates"],
  now: Temporal.Instant,
): TravelTimingModelProjection {
  const travelDay = plan.legs.length > 0 ? "yes" as const : plan.unknownLegs.length > 0 ? "unknown" as const : "no" as const;
  const calendarEvents = plan.commitments.some((commitment) => commitment.kind === "calendar");
  if (travelDay === "no") return { version: TRAVEL_MODEL_PROJECTION_VERSION, travelDay, calendarEvents, trips: [], fits: [] };

  const commitmentByRef = new Map(plan.commitments.map((commitment) => [commitment.ref, commitment]));
  const startOf = (ref: string | null) => {
    const commitment = ref ? commitmentByRef.get(ref) : undefined;
    return commitment ? instant(commitment.startAt, "Commitment start") : null;
  };
  const endOf = (ref: string | null) => {
    const commitment = ref ? commitmentByRef.get(ref) : undefined;
    return commitment ? instant(commitment.endAt ?? commitment.startAt, "Commitment end") : null;
  };
  const anchorFor = (role: TravelLegRole, originRef: string | null, destinationRef: string | null) =>
    role === "return" ? endOf(originRef) : startOf(destinationRef);

  const evidenceById = new Map(legs.map((entry) => [entry.leg.id, entry]));
  // Ticket 265: a leg that would leave before the previous trip arrives is not a known trip.
  // It may occupy anything from its ready time until its arrival delayed by that shortfall.
  const unreliable = travelLegsAfterLateArrival(legs);
  const lateArrivals = new Map<string, TravelLegRole>();
  const tripByLegId = new Map<string, ModelTripAnchor>();
  const anchors: ModelTripAnchor[] = [];
  for (const leg of plan.legs) {
    const entry = evidenceById.get(leg.id);
    const shortfall = unreliable.get(leg.id);
    const estimate = entry?.state === "current" && shortfall === undefined ? entry.estimate : null;
    const delayedArrival = shortfall !== undefined && entry?.estimate
      ? instant(entry.weather?.arrivalAt ?? entry.estimate.arrivalAt, "Route arrival").add({ seconds: shortfall })
      : null;
    const value: ModelTripAnchor = {
      trip: { destinationRef: leg.destinationCommitmentRef, role: leg.role, mode: leg.mode, estimate: estimate ? "current" : "unknown" },
      anchor: anchorFor(leg.role, leg.originCommitmentRef, leg.destinationCommitmentRef),
      uncertain: estimate ? null : { startAt: instant(leg.readyAt, "Route ready time"), endAt: delayedArrival ?? startOf(leg.destinationCommitmentRef) },
    };
    tripByLegId.set(leg.id, value);
    anchors.push(value);
    if (entry?.late && leg.destinationCommitmentRef) lateArrivals.set(leg.destinationCommitmentRef, leg.role);
  }
  for (const unknown of plan.unknownLegs) {
    anchors.push({
      trip: { destinationRef: unknown.destinationCommitmentRef, role: unknown.role, mode: null, estimate: "unknown" },
      anchor: anchorFor(unknown.role, unknown.originCommitmentRef, unknown.destinationCommitmentRef),
      uncertain: { startAt: endOf(unknown.originCommitmentRef), endAt: startOf(unknown.destinationCommitmentRef) },
    });
  }
  anchors.sort((left, right) => compareOptionalInstants(left.anchor, right.anchor));
  // An unreliable leg's segments are not known occupancy; its uncertain span stands in for them.
  const travelSegments = segments.filter((value) => value.kind !== "commitment" && value.legId && !unreliable.has(value.legId));

  const about = (subject: Temporal.Instant, item: ModelTripAnchor | null | undefined, withPosition = true): Pick<TravelModelFit, "trip" | "position"> => {
    if (!item) return { trip: null, position: null };
    const position = !withPosition || !item.anchor ? null : Temporal.Instant.compare(subject, item.anchor) < 0 ? "before" : "after";
    return { trip: { destinationRef: item.trip.destinationRef, role: item.trip.role }, position };
  };
  // The next trip after the occurrence starts, otherwise the last trip of the day.
  const nearest = (subject: Temporal.Instant) =>
    anchors.find((item) => item.anchor && Temporal.Instant.compare(item.anchor, subject) > 0) ?? anchors.at(-1);

  // A fit is about an occurrence's scheduled start, so one already under way has no conclusion.
  const behaviors = [...new Map(candidates.filter((candidate) => candidate.kind === "behavior" &&
    Temporal.Instant.compare(instant(candidate.startAt, "Fit start"), now) > 0).map((candidate) => [candidate.ref, candidate])).values()]
    .sort((left, right) => Temporal.Instant.compare(instant(left.startAt, "Fit start"), instant(right.startAt, "Fit start")) || compareCodePoints(left.ref, right.ref));
  const fits = behaviors.map((candidate): TravelModelFit => {
    const ref = candidate.ref;
    const from = instant(candidate.startAt, "Fit start");
    const to = candidate.endAt ? instant(candidate.endAt, "Fit end") : null;
    const lateRole = lateArrivals.get(ref);
    if (lateRole) {
      return { ref, conclusion: "does_not_fit", basis: "late_arrival", trip: { destinationRef: ref, role: lateRole }, position: null };
    }
    const crowded = travelSegments.find((value) => !value.sourceRefs.includes(ref) &&
      overlapsWindow(from, to, { startAt: instant(value.startAt, "Segment start"), endAt: instant(value.endAt, "Segment end") }));
    if (crowded) return { ref, conclusion: "does_not_fit", basis: "travel_overlap", ...about(from, tripByLegId.get(crowded.legId!), false) };
    const inbound = anchors.find((item) => item.trip.destinationRef === ref && item.trip.estimate === "unknown");
    if (inbound) return { ref, conclusion: "unknown", basis: "travel_unknown", trip: { destinationRef: ref, role: inbound.trip.role }, position: null };
    if (!to) return { ref, conclusion: "unknown", basis: "duration_unknown", ...about(from, nearest(from)) };
    const uncertain = anchors.find((item) => item.uncertain && overlapsWindow(from, to, item.uncertain));
    if (uncertain) return { ref, conclusion: "unknown", basis: "travel_unknown", ...about(from, uncertain) };
    return { ref, conclusion: "fits", basis: "travel_known", ...about(from, nearest(from)) };
  });
  return { version: TRAVEL_MODEL_PROJECTION_VERSION, travelDay, calendarEvents, trips: anchors.map((item) => item.trip), fits };
}

/** Half-open overlap. Without an end the occurrence is checked as a point. */
function overlapsWindow(from: Temporal.Instant, to: Temporal.Instant | null, bounds: OpenWindow): boolean {
  const afterStart = !bounds.startAt || (to
    ? Temporal.Instant.compare(to, bounds.startAt) > 0
    : Temporal.Instant.compare(from, bounds.startAt) >= 0);
  const beforeEnd = !bounds.endAt || Temporal.Instant.compare(from, bounds.endAt) < 0;
  return afterStart && beforeEnd;
}

function compareOptionalInstants(left: Temporal.Instant | null, right: Temporal.Instant | null): number {
  if (!left || !right) return left ? -1 : right ? 1 : 0;
  return Temporal.Instant.compare(left, right);
}

/**
 * Ticket 264: the most recently started stop still under way. Only a physical stop with
 * a usable place and a known end later than now qualifies. Anything else cannot show
 * where the user is, so planning uses the immediate origin. No end is ever invented.
 * A stop that a later physical commitment starts inside cannot be left at its end, so it
 * is no prior stop either. A stop at Home needs no trip home.
 */
function selectCurrentStop(
  commitments: readonly TravelCommitment[],
  corrections: TravelJourneyCorrection[],
  base: TravelEndpoint | null,
  now: Temporal.Instant,
): Readonly<{ commitment: TravelCommitment; endpoint: TravelEndpoint }> | null {
  let nextStart: Temporal.Instant | null = null;
  for (const commitment of [...commitments].reverse()) {
    if (commitment.attendance !== "physical") continue;
    const start = instant(commitment.startAt, "Commitment start");
    const end = commitment.endAt ? instant(commitment.endAt, "Commitment end") : null;
    const started = Temporal.Instant.compare(start, now) <= 0;
    const ended = started && (!end || Temporal.Instant.compare(end, now) <= 0);
    if (ended) continue;
    const interrupted = !!nextStart && !!end && Temporal.Instant.compare(nextStart, end) < 0;
    nextStart = start;
    if (!started || interrupted) continue;
    const endpoint = correctionFor(corrections, commitment.ref, commitment.revision)?.endpoint ?? commitment.endpoint;
    if (!endpoint) continue;
    validateEndpoint(endpoint);
    return base && samePlace(endpoint.point, base.point) ? null : { commitment, endpoint };
  }
  return null;
}

/**
 * Ticket 264: a route that would have to start before the leg's ready time cannot be taken.
 * Durations that do not depend on a schedule move to the ready time. A transit estimate
 * follows a timetable, so it is rejected here and routed again from the ready time.
 */
function fromReadyTime(leg: TravelPlannedLeg, estimate: TravelRouteEstimate): TravelRouteEstimate | null {
  const readyAt = instant(leg.readyAt, "Route ready time");
  if (Temporal.Instant.compare(instant(estimate.departureAt, "Route departure"), readyAt) >= 0) return estimate;
  if (leg.mode === "transit" || leg.request.timing.kind !== "arrive_by") return null;
  return { ...estimate, departureAt: readyAt.toString(), arrivalAt: readyAt.add({ seconds: estimate.durationSeconds }).toString() };
}

function selectObservedOrigin(args: Readonly<{
  input: TravelPlanningInput;
  corrections: TravelJourneyCorrection[];
  now: Temporal.Instant;
  maxDeviceAge: number;
  maxDeviceAccuracy: number;
}>): TravelEndpoint | null {
  const corrected = correctionFor(args.corrections, "origin", args.input.journeyRevision)?.endpoint;
  if (corrected) {
    validateEndpoint(corrected);
    return corrected;
  }
  if (args.input.device && deviceIsFresh(
    args.input.device,
    args.now,
    args.input.grantRevision,
    args.maxDeviceAge,
    args.maxDeviceAccuracy,
  )) return args.input.device;
  return null;
}

function deviceIsFresh(
  endpoint: TravelEndpoint,
  now: Temporal.Instant,
  grantRevision: string,
  maxAgeSeconds: number,
  maxAccuracyMeters: number,
): boolean {
  if (
    endpoint.source !== "device" ||
    !endpoint.observedAt ||
    endpoint.grantRevision !== grantRevision ||
    endpoint.accuracyMeters === undefined ||
    !Number.isFinite(endpoint.accuracyMeters) ||
    endpoint.accuracyMeters < 0 ||
    endpoint.accuracyMeters > maxAccuracyMeters
  ) return false;
  const observedAt = instant(endpoint.observedAt, "Device observation");
  const age = now.since(observedAt).total("seconds");
  return age >= 0 && age <= maxAgeSeconds;
}

function plannedLeg(args: Readonly<{
  input: TravelPlanningInput;
  role: TravelLegRole;
  origin: TravelEndpoint;
  destination: TravelEndpoint;
  originCommitmentRef: string | null;
  destinationCommitmentRef: string | null;
  readyAt: string;
  timing: TravelPlannedLeg["request"]["timing"];
  mode: TravelPlannedLeg["mode"];
  destinationPlaceKey?: string | null;
}>): TravelPlannedLeg {
  return {
    id: `travel_${sha256(JSON.stringify([
      args.input.journeyRef,
      args.input.journeyRevision,
      args.input.grantRevision,
      args.role,
      args.originCommitmentRef,
      args.destinationCommitmentRef,
      args.origin.ref,
      args.destination.ref,
      args.origin.sourceRevision,
      args.destination.sourceRevision,
      args.mode,
      args.readyAt,
      args.timing.kind,
      args.timing.at,
    ]))}`,
    role: args.role,
    journeyRef: args.input.journeyRef,
    originCommitmentRef: args.originCommitmentRef,
    destinationCommitmentRef: args.destinationCommitmentRef,
    // The place key is display metadata. The mode it selects is already in the leg ID.
    ...(args.destinationPlaceKey !== undefined ? { destinationPlaceKey: args.destinationPlaceKey } : {}),
    mode: args.mode,
    readyAt: args.readyAt,
    request: {
      origin: args.origin.point,
      destination: args.destination.point,
      mode: args.mode,
      readyAt: args.readyAt,
      timing: args.timing,
    },
    provenance: {
      originRef: args.origin.ref,
      originSource: args.origin.source,
      originRevision: args.origin.sourceRevision,
      destinationRef: args.destination.ref,
      destinationSource: args.destination.source,
      destinationRevision: args.destination.sourceRevision,
      grantRevision: args.input.grantRevision,
    },
  };
}

function resolveSegments(
  commitments: TravelCommitment[],
  legs: TravelResolvedLegEvidence[],
  buffers: TravelEvidenceInput["buffers"],
  weatherSegments: readonly TravelOccupiedSegment[] = [],
): TravelOccupiedSegment[] {
  const commitmentsByRef = new Map(commitments.map((commitment) => [commitment.ref, commitment]));
  const segments: TravelOccupiedSegment[] = [...weatherSegments, ...commitments.flatMap((commitment) =>
    commitment.endAt && Temporal.Instant.compare(
      instant(commitment.startAt, "Commitment start"),
      instant(commitment.endAt, "Commitment end"),
    ) < 0
      ? [segment(`commitment:${commitment.ref}`, "commitment", commitment.startAt, commitment.endAt, [commitment.ref], null)]
      : [],
  )];

  for (const entry of legs) {
    if (entry.state !== "current" || !entry.estimate) continue;
    const { leg, estimate } = entry;
    const sourceRefs = [leg.originCommitmentRef, leg.destinationCommitmentRef]
      .filter((ref): ref is string => ref !== null);
    segments.push(segment(`route:${leg.id}`, "route", estimate.departureAt, estimate.arrivalAt, sourceRefs, leg.id));

    // Ticket 217: get-ready time before a leg from Home or the current position.
    // It ends at the departure the user is shown and never moves that departure.
    // When a weather margin (Ticket 218) moves the departure earlier, get-ready
    // time ends at that earlier departure, so the two spans never overlap.
    const preparationSeconds = buffers.preparationSeconds ?? 0;
    if (leg.role === "outbound" && preparationSeconds > 0) {
      const leaveAt = entry.weather?.departureAt ?? estimate.departureAt;
      // Ticket 264: nothing can be got ready before the leg's ready time, such as during a stop under way.
      const earliest = instant(leaveAt, "Route departure").subtract({ seconds: preparationSeconds });
      const readyAt = instant(leg.readyAt, "Route ready time");
      const start = Temporal.Instant.compare(earliest, readyAt) < 0 ? readyAt : earliest;
      if (Temporal.Instant.compare(start, instant(leaveAt, "Route departure")) < 0) {
        segments.push(segment(`preparation:${leg.id}`, "preparation_buffer", start.toString(), leaveAt, sourceRefs, leg.id));
      }
    }

    const origin = leg.originCommitmentRef ? commitmentsByRef.get(leg.originCommitmentRef) : null;
    if (origin?.endAt && buffers.exitSeconds > 0) {
      const end = instant(origin.endAt, "Commitment end").add({ seconds: buffers.exitSeconds }).toString();
      segments.push(segment(`exit:${leg.id}`, "exit_buffer", origin.endAt, end, [origin.ref], leg.id));
    }
    const destination = leg.destinationCommitmentRef
      ? commitmentsByRef.get(leg.destinationCommitmentRef)
      : null;
    if (destination && buffers.arrivalSeconds > 0) {
      const start = instant(destination.startAt, "Commitment start")
        .subtract({ seconds: buffers.arrivalSeconds })
        .toString();
      segments.push(segment(`arrival:${leg.id}`, "arrival_buffer", start, destination.startAt, [destination.ref], leg.id));
    }
    if (leg.role === "return" && buffers.settlingSeconds > 0) {
      // Settling follows any weather margin on the way back.
      const arrivedAt = entry.weather?.arrivalAt ?? estimate.arrivalAt;
      const end = instant(arrivedAt, "Return arrival")
        .add({ seconds: buffers.settlingSeconds })
        .toString();
      segments.push(segment(`settling:${leg.id}`, "settling_buffer", arrivedAt, end, sourceRefs, leg.id));
    }
  }

  return segments
    .filter((value) => value.startAt !== value.endAt)
    .filter((value, index, all) => all.findIndex((candidate) => candidate.id === value.id) === index)
    .sort((left, right) => Temporal.Instant.compare(
      instant(left.startAt, "Occupied segment start"),
      instant(right.startAt, "Occupied segment start"),
    ) || compareCodePoints(left.id, right.id));
}

function mergeSegments(segments: TravelOccupiedSegment[]): TravelOccupiedSpan[] {
  const spans: TravelOccupiedSpan[] = [];
  for (const value of segments) {
    const last = spans.at(-1);
    if (!last || Temporal.Instant.compare(
      instant(value.startAt, "Occupied segment start"),
      instant(last.endAt, "Occupied span end"),
    ) > 0) {
      spans.push({ startAt: value.startAt, endAt: value.endAt, segmentIds: [value.id] });
      continue;
    }
    if (Temporal.Instant.compare(
      instant(value.endAt, "Occupied segment end"),
      instant(last.endAt, "Occupied span end"),
    ) > 0) {
      spans[spans.length - 1] = {
        startAt: last.startAt,
        endAt: value.endAt,
        segmentIds: [...last.segmentIds, value.id],
      };
    } else {
      spans[spans.length - 1] = { ...last, segmentIds: [...last.segmentIds, value.id] };
    }
  }
  return spans;
}

export function resolveTravelCollisions(
  segments: TravelOccupiedSegment[],
  candidates: TravelEvidenceInput["collisionCandidates"],
): TravelEvidenceResult["collisions"] {
  return candidates.flatMap((candidate) => {
    if (!candidate.endAt) return [];
    const start = instant(candidate.startAt, "Collision candidate start");
    const end = instant(candidate.endAt, "Collision candidate end");
    if (Temporal.Instant.compare(start, end) >= 0) return [];
    const overlapping = segments.filter((occupied) =>
      !occupied.sourceRefs.includes(candidate.ref) &&
      Temporal.Instant.compare(start, instant(occupied.endAt, "Occupied segment end")) < 0 &&
      Temporal.Instant.compare(instant(occupied.startAt, "Occupied segment start"), end) < 0
    );
    return overlapping.length === 0 ? [] : [{
      candidateRef: candidate.ref,
      segmentIds: overlapping.map((occupied) => occupied.id),
      travelCreated: overlapping.some((occupied) => occupied.kind !== "commitment"),
    }];
  });
}

function segment(
  id: string,
  kind: TravelOccupiedSegment["kind"],
  startAt: string,
  endAt: string,
  sourceRefs: string[],
  legId: string | null,
): TravelOccupiedSegment {
  const start = instant(startAt, "Occupied segment start");
  const end = instant(endAt, "Occupied segment end");
  if (Temporal.Instant.compare(start, end) > 0) {
    throw new Error("Occupied segment end must not precede its start.");
  }
  return { id, kind, startAt: start.toString(), endAt: end.toString(), sourceRefs, legId };
}

function uniqueResults(results: TravelEvidenceInput["results"]): Map<string, TravelEvidenceInput["results"][number]> {
  const values = new Map<string, TravelEvidenceInput["results"][number]>();
  for (const result of results) {
    if (values.has(result.legId)) throw new Error("Travel route result ids must be unique.");
    values.set(result.legId, result);
  }
  return values;
}

function validateCommitments(commitments: TravelCommitment[]): void {
  const refs = new Set<string>();
  for (const commitment of commitments) {
    validateNonEmpty(commitment.ref, "Commitment ref");
    validateNonEmpty(commitment.revision, "Commitment revision");
    if (refs.has(commitment.ref)) throw new Error("Travel commitment refs must be unique.");
    refs.add(commitment.ref);
    const start = instant(commitment.startAt, "Commitment start");
    if (commitment.endAt && Temporal.Instant.compare(start, instant(commitment.endAt, "Commitment end")) > 0) {
      throw new Error("Travel commitment end must not precede its start.");
    }
    if (commitment.placeKey && !TRAVEL_PLACE_KEY_PATTERN.test(commitment.placeKey)) {
      throw new Error("Travel commitment place key must be a place key.");
    }
    if (commitment.endpoint) validateEndpoint(commitment.endpoint);
  }
}

function validateEndpoint(endpoint: TravelEndpoint): void {
  validateNonEmpty(endpoint.ref, "Travel endpoint ref");
  validateNonEmpty(endpoint.sourceRevision, "Travel endpoint revision");
  validatePoint(endpoint.point);
}

function validatePoint(point: TravelPoint): void {
  if (point.kind === "place_id") {
    validateNonEmpty(point.placeId, "Travel place id");
    return;
  }
  if (
    !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
    !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180
  ) throw new Error("Travel coordinates must be finite valid latitude and longitude values.");
}

function validateEstimate(estimate: TravelRouteEstimate): void {
  nonNegative(estimate.durationSeconds, "Route duration");
  validateNonEmpty(estimate.attribution, "Route attribution");
  const departure = instant(estimate.departureAt, "Route departure");
  const arrival = instant(estimate.arrivalAt, "Route arrival");
  const observed = instant(estimate.observedAt, "Route observation");
  const expiry = instant(estimate.expiresAt, "Route expiry");
  if (Temporal.Instant.compare(departure, arrival) > 0) throw new Error("Route arrival must not precede departure.");
  if (Temporal.Instant.compare(observed, expiry) >= 0) throw new Error("Route expiry must follow its observation.");
}

function validateBuffers(buffers: TravelEvidenceInput["buffers"]): void {
  nonNegative(buffers.arrivalSeconds, "Arrival buffer");
  nonNegative(buffers.exitSeconds, "Exit buffer");
  nonNegative(buffers.settlingSeconds, "Settling buffer");
  if (buffers.preparationSeconds !== undefined) nonNegative(buffers.preparationSeconds, "Preparation buffer");
}

function validCorrections(corrections: TravelJourneyCorrection[], journeyRef: string): TravelJourneyCorrection[] {
  const targets = new Set<string>();
  return corrections.filter((correction) => {
    if (correction.journeyRef !== journeyRef) return false;
    validateNonEmpty(correction.targetRef, "Travel correction target");
    validateNonEmpty(correction.appliesToRevision, "Travel correction revision");
    validateEndpoint(correction.endpoint);
    if (targets.has(correction.targetRef)) throw new Error("Travel corrections must target a journey point once.");
    targets.add(correction.targetRef);
    return true;
  });
}

function correctionFor(
  corrections: TravelJourneyCorrection[],
  targetRef: string,
  revision: string,
): TravelJourneyCorrection | null {
  return corrections.find((correction) =>
    correction.targetRef === targetRef && correction.appliesToRevision === revision
  ) ?? null;
}

function samePlace(left: TravelEndpoint["point"], right: TravelEndpoint["point"]): boolean {
  return left.kind === "place_id" && right.kind === "place_id" && left.placeId === right.placeId;
}

function readyAfter(commitment: TravelCommitment, exitSeconds: number): string | null {
  return commitment.endAt
    ? instant(commitment.endAt, "Commitment end").add({ seconds: exitSeconds }).toString()
    : null;
}

function unknownLeg(
  role: TravelLegRole,
  originCommitmentRef: string | null,
  destinationCommitmentRef: string | null,
  reason: TravelUnknownLeg["reason"],
): TravelUnknownLeg {
  return { role, originCommitmentRef, destinationCommitmentRef, reason };
}

function rejected(
  leg: TravelEvidenceLeg,
  state: Exclude<TravelResolvedLegEvidence["state"], "current">,
  reason: string,
): TravelResolvedLegEvidence {
  return { leg, state, estimate: null, reason };
}

function publicLeg(leg: TravelPlannedLeg): TravelEvidenceLeg {
  return {
    id: leg.id,
    role: leg.role,
    journeyRef: leg.journeyRef,
    originCommitmentRef: leg.originCommitmentRef,
    destinationCommitmentRef: leg.destinationCommitmentRef,
    ...(leg.destinationPlaceKey !== undefined ? { destinationPlaceKey: leg.destinationPlaceKey } : {}),
    mode: leg.mode,
    readyAt: leg.readyAt,
    provenance: leg.provenance,
  };
}

function sameProvenance(left: TravelLegProvenance, right: TravelLegProvenance): boolean {
  return left.originRef === right.originRef &&
    left.originSource === right.originSource &&
    left.originRevision === right.originRevision &&
    left.destinationRef === right.destinationRef &&
    left.destinationSource === right.destinationSource &&
    left.destinationRevision === right.destinationRevision &&
    left.grantRevision === right.grantRevision;
}

function instant(value: string, label: string): Temporal.Instant {
  try {
    return Temporal.Instant.from(value);
  } catch {
    throw new Error(`${label} must be a valid instant.`);
  }
}

function nonNegative(value: number, label: string): number {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${label} must be finite and non-negative.`);
  return value;
}

function positiveInteger(value: number, label: string): number {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${label} must be a positive integer.`);
  return value;
}

function validateNonEmpty(value: string, label: string): void {
  if (!value.trim()) throw new Error(`${label} must not be empty.`);
}
