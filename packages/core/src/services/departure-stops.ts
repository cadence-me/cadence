import { Temporal } from "@js-temporal/polyfill";

import { plannedRangeEnd } from "../resolvers/behavior-run.resolver";
import type { BehaviorDurationEstimate, NormalizedExternalEvent } from "../types/day-progress";
import type { DepartureStop } from "../types/departure";

/** The schedule facts a Behavior's end needs. Both the hosted route refresh and the Timeline pass them. */
export type BehaviorEndInput = Readonly<{
  localDate: string;
  scheduledFor: string;
  scheduleKind?: string | null;
  scheduleStartTime?: string | null;
  /** Local wall time, "HH:MM" or "HH:MM:SS", for a range schedule. */
  scheduleEndTime?: string | null;
}>;

/**
 * When a Behavior Occurrence ends: the range's end time on its local date or the next, or for an exact
 * time the start plus a known duration estimate. Null when neither is known.
 */
export function behaviorEndAt(occurrence: BehaviorEndInput, estimate: BehaviorDurationEstimate | undefined, timezone: string): string | null {
  try {
    const start = Temporal.Instant.from(occurrence.scheduledFor);
    if (occurrence.scheduleKind === "range" && occurrence.scheduleEndTime) {
      const wallStart = occurrence.scheduleStartTime ?? start.toZonedDateTimeISO(timezone).toPlainTime().toString();
      const end = plannedRangeEnd(occurrence.localDate, wallStart, occurrence.scheduleEndTime, timezone);
      // A skipped spring-forward start can resolve past the scheduled end.
      return Temporal.Instant.compare(end, start) < 0 ? null : end.toString();
    }
    if (occurrence.scheduleKind !== "range" && estimate?.kind === "known") {
      return start.add({ seconds: estimate.seconds }).toString();
    }
  } catch { return null; }
  return null;
}

export type DepartureStopOccurrence = BehaviorEndInput & Readonly<{ id: string; behaviorId: string; title: string }>;

/**
 * Ticket 261: the departure model's stops for one day, from Calendar events and Behavior
 * Occurrences, on web and Mac. Titles stay on the device.
 */
export function departureStops(input: Readonly<{
  events: readonly NormalizedExternalEvent[];
  occurrences: readonly DepartureStopOccurrence[];
  durationEstimates?: Readonly<Record<string, BehaviorDurationEstimate>>;
  timezone: string;
}>): DepartureStop[] {
  const events = input.events.flatMap((event): DepartureStop[] => event.kind === "timed"
    ? [{ ref: event.id, label: event.title || "Untitled event", startAt: event.startAt, endAt: event.endUnspecified ? null : event.endAt }]
    : []);
  const occurrences = input.occurrences.map((occurrence): DepartureStop => ({ ref: occurrence.id, label: occurrence.title,
    startAt: occurrence.scheduledFor,
    endAt: behaviorEndAt(occurrence, input.durationEstimates?.[occurrence.behaviorId], input.timezone) }));
  return [...events, ...occurrences];
}

export type LocatedStopOccurrence = Readonly<{ id: string; title: string; scheduledFor: string; status: string; placeText?: string }>;

/**
 * Ticket 273: the first stop with a place that is still ahead today, for the line offering
 * Travel estimates while they are off. The Timeline reads later days too, so a stop counts only
 * when it starts on `localDate` in `timezone`. A Calendar event counts when it has a location and the user has
 * not declined or cancelled it; a Behavior counts when it is Unresolved and set to a place. Pure:
 * `now` is injected. Titles stay on the device.
 */
export function firstLocatedStopAhead(input: LocatedStopsInput): Readonly<{ ref: string; label: string }> | null {
  const first = locatedStopsAhead(input)[0];
  return first ? { ref: first.ref, label: first.label } : null;
}

type LocatedStopsInput = Readonly<{
  events: readonly NormalizedExternalEvent[];
  occurrences: readonly LocatedStopOccurrence[];
  now: string;
  localDate: string;
  timezone: string;
}>;

export type LocatedStop = Readonly<{ ref: string; label: string; startAt: string; placeText: string }>;

/**
 * Every stop `firstLocatedStopAhead` considers, with its place text, in start order. Ticket 282
 * picks tomorrow's first stop away from Home from these.
 */
export function locatedStopsAhead(input: LocatedStopsInput): LocatedStop[] {
  const now = Temporal.Instant.from(input.now);
  const today = Temporal.PlainDate.from(input.localDate);
  const ahead = (startAt: string) => {
    const start = Temporal.Instant.from(startAt);
    return Temporal.Instant.compare(start, now) > 0
      && Temporal.PlainDate.compare(start.toZonedDateTimeISO(input.timezone).toPlainDate(), today) === 0;
  };
  const candidates = [
    ...input.events.flatMap((event) => event.kind === "timed" && event.location.trim() && event.state !== "cancelled" &&
      event.currentUserResponse !== "declined" && ahead(event.startAt)
      ? [{ ref: event.id, label: event.title || "Untitled event", startAt: event.startAt, placeText: event.location }] : []),
    ...input.occurrences.flatMap((occurrence) => occurrence.status === "unresolved" && occurrence.placeText?.trim() && ahead(occurrence.scheduledFor)
      ? [{ ref: occurrence.id, label: occurrence.title, startAt: occurrence.scheduledFor, placeText: occurrence.placeText }] : []),
  ];
  return candidates.sort((left, right) => Temporal.Instant.compare(Temporal.Instant.from(left.startAt), Temporal.Instant.from(right.startAt)));
}
