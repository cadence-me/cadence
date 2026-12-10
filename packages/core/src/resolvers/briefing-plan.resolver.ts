import { Temporal } from "@js-temporal/polyfill";

import {
  ADVISOR_DAY_CONTEXT_LIMITS,
  type AdvisorCalendarEvent,
  type AdvisorOccurrence,
} from "../types/advisor-day-context";
import {
  BRIEFING_PLAN_LIMITS,
  BRIEFING_PLAN_VERSION,
  type BriefingDayEvidence,
  type BriefingDayEvidenceAssumption,
  type BriefingOverlapParticipant,
  type BriefingDayEvidenceCalendarFreshness,
  type BriefingDayEvidenceFinding,
  type BriefingPlanInput,
  type BriefingPlanInterval,
  type BriefingPlanOption,
  type BriefingPlanRejection,
  type BriefingPlanResult,
} from "../types/briefing-plan";
import { compareCodePoints } from "../text-order";

type Block = Readonly<{
  start: Temporal.Instant;
  end: Temporal.Instant;
  endKnown: boolean;
  allDay: boolean;
  calendarEventRef?: string;
  occurrenceRef?: string;
}>;

type OmitFindingIdentity<T> = T extends unknown ? Omit<T, "id" | "rank"> : never;

type DayEvidenceDraft = OmitFindingIdentity<BriefingDayEvidenceFinding> & Readonly<{
  sortAt: Temporal.Instant;
}>;

type DayEvidenceResolution = Readonly<{
  evidence: BriefingDayEvidence;
  noFeasibleOccurrenceRefs: readonly string[];
}>;

type Candidate = Readonly<{
  occurrenceRef: string;
  current: BriefingPlanInterval;
  proposed: BriefingPlanInterval;
  permittedWindow: BriefingPlanInterval;
  durationSource: "context_estimate" | "explicit_input";
  durationReason: string;
  calendarEventRefs: readonly string[];
  fixedOccurrenceRefs: readonly string[];
  distanceMilliseconds: number;
  /** The current interval overlaps a timed commitment, not only its buffer. */
  currentOverlaps: boolean;
  /** Latest permitted start in the free range this candidate came from. */
  latestStart: Temporal.Instant;
}>;

/**
 * A routine slot: steps of one routine that follow its time and share a start. They
 * are done together, so they never conflict with each other, and the brief plans the
 * slot as one block led by its first step.
 */
function routineSlotKey(occurrence: AdvisorOccurrence): string | null {
  const routine = occurrence.routine;
  if (!routine?.inheritParentSchedule || occurrence.schedule.kind !== "exact") return null;
  return `${routine.parentBehaviorRef}@${occurrence.localDate}@${instant(occurrence.scheduledFor, "occurrence.scheduledFor").toString()}`;
}

function sameRoutineSlot(left: AdvisorOccurrence, right: AdvisorOccurrence): boolean {
  const key = routineSlotKey(left);
  return key !== null && key === routineSlotKey(right);
}

/** Unresolved steps of each routine slot with two or more, keyed by every member's ref, lead first. */
function routineSlots(occurrences: readonly AdvisorOccurrence[], localDate: string): ReadonlyMap<string, readonly AdvisorOccurrence[]> {
  const groups = new Map<string, AdvisorOccurrence[]>();
  for (const occurrence of occurrences) {
    if (occurrence.status !== "unresolved" || occurrence.localDate !== localDate) continue;
    const key = routineSlotKey(occurrence);
    if (key) groups.set(key, [...(groups.get(key) ?? []), occurrence]);
  }
  const byRef = new Map<string, readonly AdvisorOccurrence[]>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const ordered = [...members].sort((left, right) => left.routine!.stepOrder - right.routine!.stepOrder || compareCodePoints(left.ref, right.ref));
    for (const member of ordered) byRef.set(member.ref, ordered);
  }
  return byRef;
}

/** The slot's summed known length, or null when any step's length is unknown. */
function routineSeconds(members: readonly AdvisorOccurrence[]): number | null {
  let total = 0;
  for (const member of members) {
    if (member.duration.kind !== "known") return null;
    total += member.duration.seconds;
  }
  return total;
}

export function planBriefing(input: BriefingPlanInput): BriefingPlanResult {
  const now = instant(input.now, "now");
  validateInput(input);
  const context = input.context;
  const capturedAt = instant(context.capturedAt, "context.capturedAt");
  const expiresAt = instant(context.expiresAt, "context.expiresAt");
  const connector = context.connectors[0];
  const contextIsCurrent = Temporal.Instant.compare(now, capturedAt) >= 0
    && Temporal.Instant.compare(now, expiresAt) < 0;
  const dayEvidence = resolveDayEvidence(input, now, contextIsCurrent);
  const revisions = {
    configuration: input.configurationRevision,
    snapshot: context.snapshotId,
    cadence: context.cadence.revision,
    grantGeneration: context.grantGeneration,
    calendar: connector && connector.state !== "not_requested" ? {
      connectionGeneration: connector.connectionGeneration,
      selectionRevision: connector.selectionRevision,
      schemaVersion: connector.schemaVersion,
      adapterVersion: connector.adapterVersion,
    } : null,
  };
  const base = {
    version: BRIEFING_PLAN_VERSION,
    generatedAt: now.toString(),
    expiresAt: context.expiresAt,
    revisions,
    dayEvidence: dayEvidence.evidence,
  } as const;

  if (Temporal.Instant.compare(now, capturedAt) < 0) {
    return result(base, "insufficient_context", "no_feasible_option", [], [{
      occurrenceRef: null,
      code: "context_not_yet_valid",
      reason: "The planning clock precedes the captured context.",
    }]);
  }
  if (Temporal.Instant.compare(now, expiresAt) >= 0) {
    return result(base, "insufficient_context", "no_feasible_option", [], [{
      occurrenceRef: null,
      code: "context_expired",
      reason: "The captured context has expired.",
    }]);
  }

  const unresolved = context.cadence.occurrences.some((item) => item.status === "unresolved" && item.localDate === context.localDate);
  const allowed = new Set(input.allowedSuggestionTypes);
  if (!allowed.has("schedule") || input.movableOccurrences.length === 0) {
    const route = allowed.has("priority") && unresolved
      ? "priority_suggestions"
      : allowed.has("recap") ? "recap" : "insufficient_context";
    return result(
      base,
      route,
      route === "insufficient_context" ? "no_feasible_option" : allowed.has("schedule") ? "no_change" : "not_requested",
      [],
      route === "insufficient_context"
        ? [{ occurrenceRef: null, code: "no_allowed_suggestion", reason: "The available facts do not support any enabled suggestion type." }, ...dayEvidenceRejections(dayEvidence)]
        : dayEvidenceRejections(dayEvidence),
    );
  }
  if (!input.fixedCommitmentsComplete) {
    return unavailableResult(base, input, unresolved, "fixed_commitments_incomplete", "All fixed Behavior commitments are required for scheduling options.");
  }
  if (context.status !== "complete") {
    return unavailableResult(base, input, unresolved, "context_partial", "The day context is partial.");
  }
  // Every requested Calendar source must be current and complete; one source never proves another's free time.
  const calendars = requestedCalendars(input);
  if (calendars.length === 0) {
    return unavailableResult(base, input, unresolved, "calendar_missing", "Complete Calendar coverage is required for scheduling options.");
  }
  for (const calendarSource of calendars) {
    if (calendarSource.state !== "current" || !calendarSource.complete || calendarSource.coverage.some((row) => !row.paginationComplete)) {
      return unavailableResult(base, input, unresolved, "calendar_not_current", "Calendar coverage is not current and complete.");
    }
    if (calendarSource.coverage.length === 0) {
      return unavailableResult(base, input, unresolved, "calendar_missing", "Complete Calendar coverage is required for scheduling options.");
    }
    const fetchedAt = calendarSource.fetchedAt ? instant(calendarSource.fetchedAt, "connector.fetchedAt") : null;
    if (
      !fetchedAt
      || Temporal.Instant.compare(fetchedAt, now) > 0
      || Temporal.Instant.compare(now, fetchedAt.add({ milliseconds: ADVISOR_DAY_CONTEXT_LIMITS.freshnessMs })) >= 0
      || calendarSource.coverage.some((row) => row.startLocalDate !== context.localDate || row.endLocalDate !== context.localDate)
    ) {
      return unavailableResult(base, input, unresolved, "calendar_not_current", "Calendar freshness or day coverage is invalid.");
    }
  }

  const occurrences = new Map(context.cadence.occurrences.map((item) => [item.ref, item]));
  const slots = routineSlots(context.cadence.occurrences, context.localDate);
  const calendarBlocks = calendars.flatMap((calendarSource) => calendarSource.events.flatMap((event) => calendarBlock(event, context)));
  const calendarEventRefs = [...new Set(calendarBlocks.flatMap((block) => block.calendarEventRef ?? []))].sort();
  const rejections: BriefingPlanRejection[] = [...dayEvidenceRejections(dayEvidence)];
  const candidates: Candidate[] = [];
  let noChangeCount = 0;
  let noFeasibleCount = 0;

  for (const movable of [...input.movableOccurrences].sort((left, right) => compareCodePoints(left.occurrenceRef, right.occurrenceRef))) {
    const occurrence = occurrences.get(movable.occurrenceRef);
    if (!occurrence) {
      noFeasibleCount += 1;
      rejections.push(rejection(movable.occurrenceRef, "occurrence_not_found", "The movable occurrence is absent from the captured context."));
      continue;
    }
    if (occurrence.status !== "unresolved") {
      noFeasibleCount += 1;
      rejections.push(rejection(movable.occurrenceRef, "occurrence_not_unresolved", "Only unresolved occurrences can receive scheduling options."));
      continue;
    }
    const slot = slots.get(occurrence.ref);
    if (slot && slot[0]!.ref !== occurrence.ref) {
      noChangeCount += 1;
      rejections.push(rejection(movable.occurrenceRef, "routine_moves_together", "This routine step moves with its routine's first step."));
      continue;
    }
    const slotSeconds = slot ? routineSeconds(slot) : null;
    const duration = slotSeconds !== null
      ? { seconds: slotSeconds, source: "context_estimate" as const, reason: "routine_steps_sum" }
      : occurrence.duration.kind === "known"
      ? { seconds: occurrence.duration.seconds, source: "context_estimate" as const, reason: occurrence.duration.source }
      : movable.durationAssumption
        ? { seconds: movable.durationAssumption.seconds, source: "explicit_input" as const, reason: movable.durationAssumption.reason }
        : null;
    if (!duration) {
      noFeasibleCount += 1;
      rejections.push(rejection(movable.occurrenceRef, "duration_unknown", "The occurrence has no known duration or explicit duration assumption."));
      continue;
    }

    const currentStart = instant(occurrence.scheduledFor, "occurrence.scheduledFor");
    const current = interval(currentStart, duration.seconds);
    const occurrenceBlocks = fixedOccurrenceBlocks(context.cadence.occurrences, movable.occurrenceRef, context, input.policy.flexibleSchedules === true,
      { calendarBlocks, bufferSeconds: input.policy.bufferMinutes * 60, now });
    const blocks = [...calendarBlocks, ...occurrenceBlocks];
    const fixedOccurrenceRefs = [...new Set(occurrenceBlocks.flatMap((block) => block.occurrenceRef ?? []))].sort();
    const currentEnd = instant(current.endAt, "current end");
    const currentOverlaps = blocks.some((block) => !block.allDay &&
      Temporal.Instant.compare(block.start, currentEnd) < 0 && Temporal.Instant.compare(currentStart, block.end) < 0);
    const ranges = movable.permittedWindows
      .flatMap((permittedRange) => freeStartRanges(permittedRange, blocks, duration.seconds, input.policy.bufferMinutes * 60, now))
      .sort((left, right) => Temporal.Instant.compare(left.start, right.start) || Temporal.Instant.compare(left.end, right.end));

    if (ranges.some((range) => contains(range.start, range.end, currentStart))) {
      noChangeCount += 1;
      rejections.push(rejection(movable.occurrenceRef, "no_change_needed", "The current interval already satisfies the checked constraints."));
      continue;
    }
    if (ranges.length > BRIEFING_PLAN_LIMITS.candidatesPerOccurrence) {
      noFeasibleCount += 1;
      rejections.push(rejection(movable.occurrenceRef, "candidate_limit_exceeded", "The bounded candidate limit was exceeded."));
      continue;
    }

    const byStart = new Map<string, Candidate>();
    for (const range of ranges) {
      const proposedStart = input.policy.preference === "earliest"
        ? range.start
        : clamp(currentStart, range.start, range.end);
      const key = proposedStart.toString();
      if (byStart.has(key)) continue;
      byStart.set(key, {
        occurrenceRef: movable.occurrenceRef,
        current,
        proposed: interval(proposedStart, duration.seconds),
        permittedWindow: range.permittedRange,
        durationSource: duration.source,
        durationReason: duration.reason,
        calendarEventRefs,
        fixedOccurrenceRefs,
        distanceMilliseconds: Math.abs(currentStart.until(proposedStart).total({ unit: "milliseconds" })),
        currentOverlaps,
        latestStart: range.end,
      });
    }
    if (byStart.size === 0) {
      noFeasibleCount += 1;
      rejections.push(rejection(movable.occurrenceRef, "no_feasible_window", "No permitted range can fit the occurrence, buffers, and fixed commitments."));
    } else {
      candidates.push(...byStart.values());
    }
  }

  candidates.sort((left, right) => compareCandidates(left, right, input.policy.preference));
  const chosen = input.policy.onePerOccurrence
    ? selectOnePerOccurrence(candidates, input.alternatives, input.policy.bufferMinutes * 60)
    : candidates.slice(0, input.alternatives);
  const options = chosen.map((candidate, index): BriefingPlanOption => ({
    id: `option_${index + 1}`,
    occurrenceRef: candidate.occurrenceRef,
    intervals: { current: candidate.current, proposed: candidate.proposed },
    assumptions: [{
      kind: "duration",
      source: candidate.durationSource,
      seconds: candidate.proposed.duration.seconds,
      reason: candidate.durationReason,
    }],
    constraints: {
      permittedWindow: candidate.permittedWindow,
      bufferBeforeSeconds: input.policy.bufferMinutes * 60,
      bufferAfterSeconds: input.policy.bufferMinutes * 60,
      calendarEventRefs: candidate.calendarEventRefs,
      fixedOccurrenceRefs: candidate.fixedOccurrenceRefs,
    },
    reasons: [
      "current_interval_conflicts",
      input.policy.preference === "earliest" ? "earliest_feasible" : "least_change_feasible",
    ],
  }));
  const uniqueRejections = [...new Map(rejections.map((item) => [`${item.occurrenceRef ?? ""}:${item.code}`, item])).values()]
    .sort((left, right) => compareCodePoints(left.occurrenceRef ?? "", right.occurrenceRef ?? "") || compareCodePoints(left.code, right.code));

  if (options.length > 0) return result(base, "scheduling_options", "options", options, uniqueRejections);
  return result(
    base,
    "scheduling_options",
    noFeasibleCount > 0 ? "no_feasible_option" : noChangeCount > 0 ? "no_change" : "no_feasible_option",
    [],
    uniqueRejections,
  );
}

function resolveDayEvidence(
  input: BriefingPlanInput,
  now: Temporal.Instant,
  contextIsCurrent: boolean,
): DayEvidenceResolution {
  const context = input.context;
  const calendars = requestedCalendars(input);
  const calendar = calendarFreshness(input, now, contextIsCurrent);
  const fetchedAt = calendars.map((item) => item.fetchedAt).filter((value): value is string => value !== null)
    .sort((left, right) => Temporal.Instant.compare(Temporal.Instant.from(left), Temporal.Instant.from(right)))[0] ?? null;
  const cadenceObservedAt = instant(context.cadence.observedAt, "context.cadence.observedAt");
  const cadenceCurrent = contextIsCurrent
    && Temporal.Instant.compare(cadenceObservedAt, now) <= 0
    && Temporal.Instant.compare(now, cadenceObservedAt.add({ milliseconds: ADVISOR_DAY_CONTEXT_LIMITS.freshnessMs })) < 0;
  const cadenceComplete = cadenceCurrent && input.fixedCommitmentsComplete;
  const canClaimFeasibleOpportunities = cadenceComplete
    && context.status === "complete"
    && calendar === "current_complete";
  const coverage = {
    cadence: cadenceComplete ? "complete" as const : "partial" as const,
    calendar,
    canClaimFeasibleOpportunities,
  };
  const empty = (): DayEvidenceResolution => ({
    evidence: {
      coverage,
      freshness: { capturedAt: context.capturedAt, expiresAt: context.expiresAt, calendarFetchedAt: fetchedAt },
      findings: [],
      omittedFindingCount: 0,
    },
    noFeasibleOccurrenceRefs: [],
  });
  if (!cadenceCurrent) return empty();

  const dayStart = instant(context.dayStartAt, "context.dayStartAt");
  const dayEnd = instant(context.dayEndAt, "context.dayEndAt");
  const remaining = context.cadence.occurrences
    .filter((occurrence) => occurrence.status === "unresolved" && occurrence.localDate === context.localDate)
    .filter((occurrence) => {
      const start = instant(occurrence.scheduledFor, "occurrence.scheduledFor");
      return Temporal.Instant.compare(start, dayStart) >= 0 && Temporal.Instant.compare(start, dayEnd) < 0;
    })
    .sort((left, right) => compareCodePoints(left.ref, right.ref));
  // Known events from each current source stay observable when another source is missing.
  const observedCalendarBlocks = calendar === "current_complete" || calendar === "current_partial"
    ? calendars.filter((item) => isCurrentFreshness(sourceFreshness(input, item, now, contextIsCurrent)))
      .flatMap((item) => item.events.flatMap((event) => calendarBlock(event, context)))
    : [];
  const drafts: DayEvidenceDraft[] = [];
  const bufferSeconds = input.policy.bufferMinutes * 60;

  // ponytail: Pair scans are bounded by 200 Occurrences and 500 events; use an interval sweep if those caps grow.
  // Flexible schedules: a range is a flexible span, not a reservation, so it is never one side of an overlap.
  const flexibleRange = (occurrence: AdvisorOccurrence) => input.policy.flexibleSchedules === true && occurrence.schedule.kind === "range";
  for (let index = 0; index < remaining.length; index += 1) {
    const occurrence = remaining[index]!;
    const known = flexibleRange(occurrence) ? null : knownOccurrenceInterval(occurrence, context.timezone);
    if (!known) continue;
    for (let peerIndex = index + 1; peerIndex < remaining.length; peerIndex += 1) {
      const peer = remaining[peerIndex]!;
      // Steps of one routine at one time are done together, not a clash.
      if (sameRoutineSlot(occurrence, peer)) continue;
      const peerKnown = flexibleRange(peer) ? null : knownOccurrenceInterval(peer, context.timezone);
      if (!peerKnown) continue;
      addPairEvidence(drafts, { ...known, ref: occurrence.ref, source: "occurrence" }, { ...peerKnown, ref: peer.ref, source: "occurrence" }, {
        occurrenceRefs: [occurrence.ref, peer.ref].sort(),
        calendarEventRefs: [],
      }, [...known.assumptions, ...peerKnown.assumptions], calendar, bufferSeconds, now, dayEnd);
    }
    for (const block of observedCalendarBlocks) {
      if (block.allDay || !block.endKnown || !block.calendarEventRef) continue;
      addPairEvidence(drafts, { ...known, ref: occurrence.ref, source: "occurrence" }, { start: block.start, end: block.end, assumptions: [], ref: block.calendarEventRef, source: "calendar_event" }, {
        occurrenceRefs: [occurrence.ref],
        calendarEventRefs: [block.calendarEventRef],
      }, known.assumptions, calendar, bufferSeconds, now, dayEnd);
    }
  }
  const knownCalendarBlocks = observedCalendarBlocks.filter((block) => !block.allDay && block.endKnown && block.calendarEventRef);
  for (let index = 0; index < knownCalendarBlocks.length; index += 1) {
    const block = knownCalendarBlocks[index]!;
    for (let peerIndex = index + 1; peerIndex < knownCalendarBlocks.length; peerIndex += 1) {
      const peer = knownCalendarBlocks[peerIndex]!;
      addPairEvidence(drafts, { start: block.start, end: block.end, assumptions: [], ref: block.calendarEventRef!, source: "calendar_event" },
        { start: peer.start, end: peer.end, assumptions: [], ref: peer.calendarEventRef!, source: "calendar_event" }, {
          occurrenceRefs: [],
          calendarEventRefs: [block.calendarEventRef!, peer.calendarEventRef!].sort(),
        }, [], calendar, bufferSeconds, now, dayEnd);
    }
  }

  const noFeasibleOccurrenceRefs: string[] = [];
  const permittedWindows = input.permittedWindows ?? [];
  for (const occurrence of remaining) {
    const duration = occurrence.duration;
    let unknownBlockerOccurrenceRefs: string[] = [];
    let unknownBlockerCalendarRefs: string[] = [];
    const reasons: Array<Extract<BriefingDayEvidenceFinding, { kind: "unknown_feasibility" }>["reasons"][number]> = [];
    const known = knownOccurrenceInterval(occurrence, context.timezone);
    if (!known || duration.kind !== "known") reasons.push("duration_unknown");
    if (calendar === "missing") reasons.push("calendar_missing");
    else if (calendar === "stale") reasons.push("calendar_stale");
    else if (calendar !== "current_complete" || context.status !== "complete") reasons.push("calendar_incomplete");
    if (!input.fixedCommitmentsComplete) reasons.push("fixed_commitments_incomplete");
    if (permittedWindows.length === 0) reasons.push("no_permitted_window");

    if (reasons.length === 0 && canClaimFeasibleOpportunities && duration.kind === "known") {
      const occurrenceBlocks = fixedOccurrenceBlocks(remaining, occurrence.ref, context, input.policy.flexibleSchedules === true,
        { calendarBlocks: observedCalendarBlocks, bufferSeconds, now });
      const blocks = [...observedCalendarBlocks, ...occurrenceBlocks].filter((block) =>
        Temporal.Instant.compare(block.end.add({ seconds: bufferSeconds }), now) > 0
        && permittedWindows.some((permittedWindow) => overlaps(
          instant(permittedWindow.startAt, "permitted range startAt"),
          instant(permittedWindow.endAt, "permitted range endAt"),
          block.start,
          block.end,
        )));
      const ranges = permittedWindows
        .flatMap((permittedWindow) => freeStartRanges(permittedWindow, blocks, duration.seconds, bufferSeconds, now))
        .sort((left, right) => Temporal.Instant.compare(left.start, right.start) || Temporal.Instant.compare(left.end, right.end));
      const first = ranges[0];
      if (first) {
        const proposed = interval(first.start, duration.seconds);
        drafts.push({
          kind: "feasible_opportunity",
          occurrenceRef: occurrence.ref,
          interval: proposed,
          permittedWindow: first.permittedRange,
          hypotheticalMoveRequired: first.start.toString() !== instant(occurrence.scheduledFor, "occurrence.scheduledFor").toString(),
          refs: {
            occurrenceRefs: [...new Set([occurrence.ref, ...blocks.flatMap((block) => block.occurrenceRef ?? [])])].sort(),
            calendarEventRefs: blockCalendarRefs(blocks),
          },
          assumptions: [durationAssumption(occurrence), { kind: "buffer", seconds: bufferSeconds }],
          freshness: calendar,
          sortAt: first.start,
        });
      } else {
        const knownRanges = permittedWindows.flatMap((permittedWindow) =>
          freeStartRanges(permittedWindow, blocks.filter((block) => block.endKnown), duration.seconds, bufferSeconds, now));
        if (knownRanges.length > 0 && blocks.some((block) => !block.endKnown)) {
          reasons.push("unknown_blocker_end");
          unknownBlockerOccurrenceRefs = [...new Set(blocks.filter((block) => !block.endKnown).flatMap((block) => block.occurrenceRef ?? []))].sort();
          unknownBlockerCalendarRefs = [...new Set(blocks.filter((block) => !block.endKnown).flatMap((block) => block.calendarEventRef ?? []))].sort();
        } else {
          noFeasibleOccurrenceRefs.push(occurrence.ref);
        }
      }
    }
    if (reasons.length > 0) {
      drafts.push({
        kind: "unknown_feasibility",
        occurrenceRef: occurrence.ref,
        reasons: [...new Set(reasons)],
        refs: {
          occurrenceRefs: [...new Set([occurrence.ref, ...unknownBlockerOccurrenceRefs])].sort(),
          calendarEventRefs: unknownBlockerCalendarRefs.length > 0 ? unknownBlockerCalendarRefs : observedCalendarBlocks.filter((block) => !block.endKnown
            && Temporal.Instant.compare(block.end, now) > 0
            && permittedWindows.some((permittedWindow) => overlaps(
              instant(permittedWindow.startAt, "permitted range startAt"), instant(permittedWindow.endAt, "permitted range endAt"), block.start, block.end,
            ))).flatMap((block) => block.calendarEventRef ?? []).sort(),
        },
        assumptions: bufferSeconds > 0 ? [{ kind: "buffer", seconds: bufferSeconds }] : [],
        freshness: calendar,
        sortAt: later(now, instant(occurrence.scheduledFor, "occurrence.scheduledFor")),
      });
    }
  }

  drafts.sort(compareDayEvidence);
  const selected = drafts.slice(0, BRIEFING_PLAN_LIMITS.dayEvidenceFindings);
  const findings = selected.map((draft, index): BriefingDayEvidenceFinding => ({
    ...Object.fromEntries(Object.entries(draft).filter(([key]) => key !== "sortAt")),
    id: `evidence_${index + 1}`,
    rank: index + 1,
  } as BriefingDayEvidenceFinding));
  return {
    evidence: {
      coverage,
      freshness: { capturedAt: context.capturedAt, expiresAt: context.expiresAt, calendarFetchedAt: fetchedAt },
      findings,
      omittedFindingCount: drafts.length - findings.length,
    },
    noFeasibleOccurrenceRefs,
  };
}

type PairSide = Readonly<{
  start: Temporal.Instant;
  end: Temporal.Instant;
  assumptions: readonly BriefingDayEvidenceAssumption[];
  ref: string;
  source: BriefingOverlapParticipant["source"];
}>;

function addPairEvidence(
  drafts: DayEvidenceDraft[],
  left: PairSide,
  right: PairSide,
  refs: BriefingDayEvidenceFinding["refs"],
  assumptions: readonly BriefingDayEvidenceAssumption[],
  freshness: BriefingDayEvidenceCalendarFreshness,
  bufferSeconds: number,
  now: Temporal.Instant,
  dayEnd: Temporal.Instant,
): void {
  const overlapStart = later(now, later(left.start, right.start));
  const overlapEnd = earlier(dayEnd, earlier(left.end, right.end));
  if (Temporal.Instant.compare(overlapStart, overlapEnd) < 0) {
    drafts.push({ kind: "known_overlap", interval: intervalBetween(overlapStart, overlapEnd), refs,
      participants: overlapParticipants(left, right), assumptions: dedupeAssumptions(assumptions), freshness, sortAt: overlapStart });
    return;
  }
  if (bufferSeconds === 0) return;
  const gap = Temporal.Instant.compare(left.end, right.start) <= 0
    ? { start: left.end, end: right.start }
    : Temporal.Instant.compare(right.end, left.start) <= 0
      ? { start: right.end, end: left.start }
      : null;
  if (!gap || Temporal.Instant.compare(gap.end, now) <= 0) return;
  const availableSeconds = gap.start.until(gap.end).total({ unit: "seconds" });
  if (availableSeconds >= bufferSeconds) return;
  const visibleStart = later(now, gap.start);
  drafts.push({
    kind: "tight_transition",
    interval: intervalBetween(visibleStart, gap.end),
    availableSeconds,
    requiredBufferSeconds: bufferSeconds,
    refs,
    assumptions: dedupeAssumptions([...assumptions, { kind: "buffer", seconds: bufferSeconds }]),
    freshness,
    sortAt: visibleStart,
  });
}

function calendarFreshness(
  input: BriefingPlanInput,
  now: Temporal.Instant,
  contextIsCurrent: boolean,
): BriefingDayEvidenceCalendarFreshness {
  const states = requestedCalendars(input).map((item) => sourceFreshness(input, item, now, contextIsCurrent));
  if (states.length === 0 || states.every((state) => state === "missing")) return "missing";
  if (states.length === 1) return states[0]!;
  // Several sources: any stale source makes the combined view stale; any gap makes it partial.
  if (states.includes("stale")) return "stale";
  return states.every((state) => state === "current_complete") ? "current_complete" : "current_partial";
}

type PlannerCalendar = NonNullable<BriefingPlanInput["additionalCalendars"]>[number];

/** Google from the `1.0` view first, then separately disclosed Outlook or iCloud sources (Ticket 239). */
function requestedCalendars(input: BriefingPlanInput): readonly PlannerCalendar[] {
  const google = input.context.connectors[0];
  return [...(google && google.state !== "not_requested" ? [google] : []), ...(input.additionalCalendars ?? [])];
}

function isCurrentFreshness(state: BriefingDayEvidenceCalendarFreshness): boolean {
  return state === "current_complete" || state === "current_partial";
}

function sourceFreshness(
  input: BriefingPlanInput,
  connector: PlannerCalendar,
  now: Temporal.Instant,
  contextIsCurrent: boolean,
): BriefingDayEvidenceCalendarFreshness {
  if (connector.state === "unavailable" || !connector.fetchedAt) return "missing";
  const fetchedAt = instant(connector.fetchedAt, "connector.fetchedAt");
  if (!contextIsCurrent || connector.state === "stale" || Temporal.Instant.compare(fetchedAt, now) > 0
    || Temporal.Instant.compare(now, fetchedAt.add({ milliseconds: ADVISOR_DAY_CONTEXT_LIMITS.freshnessMs })) >= 0) return "stale";
  // The `1.0` view's status reflects Google only; added sources carry their own completeness.
  const statusComplete = connector.source !== "google_calendar" || input.context.status === "complete";
  const complete = statusComplete && connector.state === "current" && connector.complete
    && connector.coverage.length > 0 && connector.coverage.every((row) => row.paginationComplete
      && row.startLocalDate === input.context.localDate && row.endLocalDate === input.context.localDate);
  return complete ? "current_complete" : "current_partial";
}

function knownOccurrenceInterval(
  occurrence: AdvisorOccurrence,
  timezone: string,
): Readonly<{ start: Temporal.Instant; end: Temporal.Instant; assumptions: readonly BriefingDayEvidenceAssumption[] }> | null {
  const start = instant(occurrence.scheduledFor, "occurrence.scheduledFor");
  if (occurrence.duration.kind !== "known") return null;
  durationSeconds(occurrence.duration.seconds, "occurrence.duration.seconds");
  const durationEnd = start.add({ milliseconds: durationMilliseconds(occurrence.duration.seconds) });
  const reservedEnd = occurrence.schedule.kind === "range" ? rangeEnd(occurrence, timezone) : null;
  return {
    start,
    end: reservedEnd ? later(reservedEnd, durationEnd) : durationEnd,
    assumptions: [durationAssumption(occurrence), ...(reservedEnd ? [{
      kind: "reserved_range" as const,
      occurrenceRef: occurrence.ref,
      interval: intervalBetween(start, reservedEnd),
    }] : [])],
  };
}

function durationAssumption(occurrence: AdvisorOccurrence): BriefingDayEvidenceAssumption {
  if (occurrence.duration.kind !== "known") throw new Error("Known duration evidence requires a known duration.");
  return { kind: "duration", occurrenceRef: occurrence.ref, source: "context_estimate", seconds: occurrence.duration.seconds, reason: occurrence.duration.source };
}

function blockCalendarRefs(blocks: readonly Block[]): string[] {
  return [...new Set(blocks.flatMap((block) => block.calendarEventRef ?? []))].sort();
}

function dedupeAssumptions(assumptions: readonly BriefingDayEvidenceAssumption[]): BriefingDayEvidenceAssumption[] {
  return [...new Map(assumptions.map((item) => [JSON.stringify(item), item])).values()];
}

function compareDayEvidence(left: DayEvidenceDraft, right: DayEvidenceDraft): number {
  const priority = { known_overlap: 0, tight_transition: 1, feasible_opportunity: 2, unknown_feasibility: 3 } as const;
  return priority[left.kind] - priority[right.kind]
    || Temporal.Instant.compare(left.sortAt, right.sortAt)
    || compareCodePoints(left.refs.occurrenceRefs.join("\0"), right.refs.occurrenceRefs.join("\0"))
    || compareCodePoints(left.refs.calendarEventRefs.join("\0"), right.refs.calendarEventRefs.join("\0"));
}

function dayEvidenceRejections(resolution: DayEvidenceResolution): BriefingPlanRejection[] {
  return resolution.noFeasibleOccurrenceRefs.map((occurrenceRef) => rejection(
    occurrenceRef,
    "no_feasible_window",
    "No configured range can fit the occurrence, buffers, and known commitments.",
  ));
}

export function validateBriefingPlanOptionIds(
  plan: BriefingPlanResult,
  optionIds: readonly string[],
): readonly BriefingPlanOption[] | null {
  if (optionIds.length > BRIEFING_PLAN_LIMITS.alternatives || new Set(optionIds).size !== optionIds.length) return null;
  const options = new Map(plan.options.map((option) => [option.id, option]));
  const selected = optionIds.map((id) => options.get(id));
  return selected.every((option): option is BriefingPlanOption => option !== undefined) ? selected : null;
}

function unavailableResult(
  base: Pick<BriefingPlanResult, "version" | "generatedAt" | "expiresAt" | "revisions" | "dayEvidence">,
  input: BriefingPlanInput,
  unresolved: boolean,
  code: "calendar_missing" | "calendar_not_current" | "context_partial" | "fixed_commitments_incomplete",
  reason: string,
): BriefingPlanResult {
  const route = input.allowedSuggestionTypes.includes("priority") && unresolved
    ? "priority_suggestions"
    : "insufficient_context";
  return result(base, route, "no_feasible_option", [], [{ occurrenceRef: null, code, reason }]);
}

function result(
  base: Pick<BriefingPlanResult, "version" | "generatedAt" | "expiresAt" | "revisions" | "dayEvidence">,
  route: BriefingPlanResult["route"],
  outcome: BriefingPlanResult["outcome"],
  options: readonly BriefingPlanOption[],
  rejections: readonly BriefingPlanRejection[],
): BriefingPlanResult {
  return { ...base, route, outcome, options, rejections };
}

function rejection(
  occurrenceRef: string,
  code: BriefingPlanRejection["code"],
  reason: string,
): BriefingPlanRejection {
  return { occurrenceRef, code, reason };
}

/**
 * Other unresolved occurrences that a move must avoid. By default an unknown length
 * blocks until the day (or range) ends, and a range blocks its whole span. With
 * `flexible` (recipe 1.2), an unknown length blocks nothing; that occurrence only loses
 * its own suggestions. A range with a known length holds only that length, packed at
 * the earliest free time in its span after `now`, so the rest of the span stays open.
 */
function fixedOccurrenceBlocks(
  occurrences: readonly AdvisorOccurrence[],
  movingRef: string,
  context: BriefingPlanInput["context"],
  flexible = false,
  packing?: Readonly<{ calendarBlocks: readonly Block[]; bufferSeconds: number; now: Temporal.Instant }>,
): Block[] {
  // The moving item's own routine slot moves with it, so it never blocks the move.
  const moving = occurrences.find((occurrence) => occurrence.ref === movingRef);
  const others = moving ? occurrences.filter((occurrence) => occurrence.ref === movingRef || !sameRoutineSlot(occurrence, moving)) : occurrences;
  if (flexible) return flexibleOccurrenceBlocks(others, movingRef, context, packing);
  const dayEnd = instant(context.dayEndAt, "context.dayEndAt");
  return others.flatMap((occurrence): Block[] => {
    if (occurrence.ref === movingRef || occurrence.status !== "unresolved" || occurrence.localDate !== context.localDate) return [];
    const start = instant(occurrence.scheduledFor, "occurrence.scheduledFor");
    const known = knownOccurrenceInterval(occurrence, context.timezone);
    const end = known?.end ?? (occurrence.schedule.kind === "range"
      ? later(rangeEnd(occurrence, context.timezone), dayEnd)
      : dayEnd);
    return Temporal.Instant.compare(end, start) > 0 ? [{
      start,
      end,
      endKnown: occurrence.duration.kind === "known",
      allDay: false,
      occurrenceRef: occurrence.ref,
    }] : [];
  });
}

function flexibleOccurrenceBlocks(
  occurrences: readonly AdvisorOccurrence[],
  movingRef: string,
  context: BriefingPlanInput["context"],
  packing: Readonly<{ calendarBlocks: readonly Block[]; bufferSeconds: number; now: Temporal.Instant }> | undefined,
): Block[] {
  // Packing sees every exact occurrence, including the one being moved, so no range is packed into its slot.
  const today = occurrences.filter((occurrence) => occurrence.status === "unresolved" && occurrence.localDate === context.localDate);
  const exactAll = today.flatMap((occurrence): Block[] => {
    if (occurrence.schedule.kind === "range") return [];
    const known = knownOccurrenceInterval(occurrence, context.timezone);
    return known && Temporal.Instant.compare(known.end, known.start) > 0
      ? [{ start: known.start, end: known.end, endKnown: true, allDay: false, occurrenceRef: occurrence.ref }]
      : [];
  });
  const exact = exactAll.filter((block) => block.occurrenceRef !== movingRef);
  const placed: Block[] = [];
  const ranges = today.filter((occurrence) => occurrence.ref !== movingRef)
    .filter((occurrence) => occurrence.schedule.kind === "range" && occurrence.duration.kind === "known")
    .sort((left, right) => compareCodePoints(left.scheduledFor, right.scheduledFor) || compareCodePoints(left.ref, right.ref));
  for (const occurrence of ranges) {
    if (occurrence.duration.kind !== "known") continue;
    const spanStart = later(instant(occurrence.scheduledFor, "occurrence.scheduledFor"), packing?.now ?? instant(occurrence.scheduledFor, "occurrence.scheduledFor"));
    const spanEnd = rangeEnd(occurrence, context.timezone);
    if (Temporal.Instant.compare(spanStart, spanEnd) >= 0) continue;
    const avoid = [...(packing?.calendarBlocks ?? []).filter((block) => !block.allDay), ...exactAll, ...placed];
    const first = freeStartRanges(intervalBetween(spanStart, spanEnd), avoid, occurrence.duration.seconds, packing?.bufferSeconds ?? 0, spanStart)[0];
    if (!first) continue;
    placed.push({ start: first.start, end: first.start.add({ milliseconds: durationMilliseconds(occurrence.duration.seconds) }), endKnown: true, allDay: false, occurrenceRef: occurrence.ref });
  }
  return [...exact, ...placed];
}

function rangeEnd(occurrence: AdvisorOccurrence, timezone: string): Temporal.Instant {
  if (!occurrence.schedule.endTime) throw new Error("Range occurrences require an end time.");
  const date = Temporal.PlainDate.from(occurrence.localDate);
  const startTime = Temporal.PlainTime.from(occurrence.schedule.startTime);
  const endTime = Temporal.PlainTime.from(occurrence.schedule.endTime);
  const endDate = Temporal.PlainTime.compare(endTime, startTime) <= 0 ? date.add({ days: 1 }) : date;
  return endDate.toPlainDateTime(endTime).toZonedDateTime(timezone, { disambiguation: "compatible" }).toInstant();
}

function calendarBlock(event: AdvisorCalendarEvent, context: BriefingPlanInput["context"]): Block[] {
  if (event.state === "cancelled" || event.availability === "free" || event.currentUserResponse === "declined") return [];
  if (event.interval.kind === "all_day") {
    const start = Temporal.PlainDate.from(event.interval.startLocalDate).toZonedDateTime(context.timezone).toInstant();
    const end = Temporal.PlainDate.from(event.interval.endLocalDate).toZonedDateTime(context.timezone).toInstant();
    return [{ start, end, endKnown: true, allDay: true, calendarEventRef: event.ref }];
  }
  const start = instant(event.interval.startAt, "calendar event startAt");
  const end = event.interval.duration.kind === "known"
    ? instant(event.interval.endAt, "calendar event endAt")
    : instant(context.dayEndAt, "context.dayEndAt");
  return Temporal.Instant.compare(end, start) > 0 ? [{
    start,
    end,
    endKnown: event.interval.duration.kind === "known",
    allDay: false,
    calendarEventRef: event.ref,
  }] : [];
}

function freeStartRanges(
  permittedRange: BriefingPlanInterval,
  blocks: readonly Block[],
  durationSeconds: number,
  bufferSeconds: number,
  now: Temporal.Instant,
): ReadonlyArray<Readonly<{ start: Temporal.Instant; end: Temporal.Instant; permittedRange: BriefingPlanInterval }>> {
  const rangeStart = instant(permittedRange.startAt, "permitted range startAt");
  const rangeEnd = instant(permittedRange.endAt, "permitted range endAt");
  const relevant = blocks
    .filter((block) => overlaps(rangeStart, rangeEnd, block.start, block.end))
    .sort((left, right) => Temporal.Instant.compare(left.start, right.start) || Temporal.Instant.compare(left.end, right.end));
  const gaps: Array<Readonly<{ start: Temporal.Instant; end: Temporal.Instant }>> = [];
  let cursor = rangeStart;
  for (const block of relevant) {
    const blockStart = later(rangeStart, block.start);
    const blockEnd = earlier(rangeEnd, block.end);
    if (Temporal.Instant.compare(blockStart, cursor) > 0) gaps.push({ start: cursor, end: blockStart });
    cursor = later(cursor, blockEnd);
  }
  if (Temporal.Instant.compare(cursor, rangeEnd) < 0) gaps.push({ start: cursor, end: rangeEnd });

  return gaps.flatMap((gap) => {
    const start = later(now, gap.start.add({ seconds: bufferSeconds }));
    const end = gap.end.subtract({ milliseconds: durationMilliseconds(durationSeconds + bufferSeconds) });
    return Temporal.Instant.compare(start, end) <= 0 ? [{ start, end, permittedRange }] : [];
  });
}

/**
 * One move per occurrence. Occurrences that overlap a commitment come before ones
 * that only miss the buffer, then earliest current time first. Each occurrence takes
 * its best candidate that keeps the buffer from moves already chosen. `candidates`
 * arrive sorted by preference.
 */
function selectOnePerOccurrence(candidates: readonly Candidate[], limit: number, bufferSeconds: number): Candidate[] {
  const byOccurrence = new Map<string, Candidate[]>();
  for (const candidate of candidates) byOccurrence.set(candidate.occurrenceRef, [...(byOccurrence.get(candidate.occurrenceRef) ?? []), candidate]);
  const order = [...byOccurrence.values()].sort((left, right) =>
    Number(right[0]!.currentOverlaps) - Number(left[0]!.currentOverlaps)
    || Temporal.Instant.compare(instant(left[0]!.current.startAt, "current start"), instant(right[0]!.current.startAt, "current start"))
    || compareCodePoints(left[0]!.occurrenceRef, right[0]!.occurrenceRef));
  const chosen: Candidate[] = [];
  const collides = (start: Temporal.Instant, seconds: number) => chosen.find((other) =>
    overlaps(start.subtract({ seconds: bufferSeconds }), start.add({ milliseconds: durationMilliseconds(seconds + bufferSeconds) }),
      instant(other.proposed.startAt, "chosen start"), instant(other.proposed.endAt, "chosen end")));
  // A candidate that collides slides later within its own free range, past each chosen move.
  const place = (candidate: Candidate): Candidate | null => {
    const seconds = candidate.proposed.duration.seconds;
    let start = instant(candidate.proposed.startAt, "proposed start");
    for (let blocker = collides(start, seconds); blocker; blocker = collides(start, seconds)) {
      start = instant(blocker.proposed.endAt, "chosen end").add({ seconds: bufferSeconds });
      if (Temporal.Instant.compare(start, candidate.latestStart) > 0) return null;
    }
    return start.toString() === candidate.proposed.startAt ? candidate : { ...candidate, proposed: interval(start, seconds),
      distanceMilliseconds: Math.abs(instant(candidate.current.startAt, "current start").until(start).total({ unit: "milliseconds" })) };
  };
  for (const group of order) {
    if (chosen.length >= limit) break;
    for (const candidate of group) {
      const placed = place(candidate);
      if (placed) { chosen.push(placed); break; }
    }
  }
  return chosen;
}

function compareCandidates(left: Candidate, right: Candidate, preference: BriefingPlanInput["policy"]["preference"]): number {
  if (preference === "least_change" && left.distanceMilliseconds !== right.distanceMilliseconds) {
    return left.distanceMilliseconds - right.distanceMilliseconds;
  }
  return Temporal.Instant.compare(instant(left.proposed.startAt, "candidate start"), instant(right.proposed.startAt, "candidate start"))
    || compareCodePoints(left.occurrenceRef, right.occurrenceRef);
}

function interval(start: Temporal.Instant, seconds: number): BriefingPlanInterval {
  return {
    kind: "timed",
    startAt: start.toString(),
    endAt: start.add({ milliseconds: durationMilliseconds(seconds) }).toString(),
    duration: { kind: "known", seconds },
  };
}

/**
 * Where the overlap falls within each side, from the unclipped intervals: all of it,
 * its start, its end, or its middle. Lets prose say "the last 10 minutes of Walk".
 */
function overlapParticipants(left: PairSide, right: PairSide): readonly BriefingOverlapParticipant[] {
  const start = later(left.start, right.start);
  const end = earlier(left.end, right.end);
  const part = (side: PairSide): BriefingOverlapParticipant["part"] => {
    const atStart = Temporal.Instant.compare(start, side.start) === 0;
    const atEnd = Temporal.Instant.compare(end, side.end) === 0;
    return atStart && atEnd ? "all" : atStart ? "start" : atEnd ? "end" : "middle";
  };
  return [left, right].map((side) => ({ ref: side.ref, source: side.source, interval: intervalBetween(side.start, side.end), part: part(side) }));
}

function intervalBetween(start: Temporal.Instant, end: Temporal.Instant): BriefingPlanInterval {
  return {
    kind: "timed",
    startAt: start.toString(),
    endAt: end.toString(),
    duration: { kind: "known", seconds: start.until(end).total({ unit: "seconds" }) },
  };
}

function validateInput(input: BriefingPlanInput): void {
  if (!input.configurationRevision) throw new Error("configurationRevision must be non-empty.");
  if (!Number.isInteger(input.alternatives) || input.alternatives < 1 || input.alternatives > BRIEFING_PLAN_LIMITS.alternatives) {
    throw new Error(`alternatives must be from 1 to ${BRIEFING_PLAN_LIMITS.alternatives}.`);
  }
  const allowed = new Set(input.allowedSuggestionTypes);
  if (allowed.size !== input.allowedSuggestionTypes.length || allowed.size === 0 || [...allowed].some((item) => !["recap", "priority", "schedule"].includes(item))) {
    throw new Error("allowedSuggestionTypes must be non-empty, unique, and supported.");
  }
  if (!Number.isInteger(input.policy.bufferMinutes) || input.policy.bufferMinutes < 0 || input.policy.bufferMinutes > 60) {
    throw new Error("policy.bufferMinutes must be from 0 to 60.");
  }
  if (input.policy.preference !== "earliest" && input.policy.preference !== "least_change") {
    throw new Error("policy.preference is unsupported.");
  }
  if (typeof input.fixedCommitmentsComplete !== "boolean") throw new Error("fixedCommitmentsComplete must be boolean.");
  const added = (input.additionalCalendars ?? []).map((item) => item.source);
  if (added.some((source) => source !== "outlook_calendar" && source !== "icloud_calendar") || new Set(added).size !== added.length) {
    throw new Error("additionalCalendars must list Outlook or iCloud at most once each.");
  }
  if (input.movableOccurrences.length > BRIEFING_PLAN_LIMITS.movableOccurrences) {
    throw new Error("movableOccurrences exceeds its limit.");
  }
  const dayStart = instant(input.context.dayStartAt, "context.dayStartAt");
  const dayEnd = instant(input.context.dayEndAt, "context.dayEndAt");
  const refs = new Set<string>();
  const commonWindows = input.permittedWindows ?? [];
  if (commonWindows.length > BRIEFING_PLAN_LIMITS.windowsPerOccurrence) throw new Error("Common permittedWindows count is invalid.");
  let windowCount = 0;
  for (const permittedRange of commonWindows) validatePermittedWindow(permittedRange, dayStart, dayEnd);
  for (const movable of input.movableOccurrences) {
    if (!movable.occurrenceRef || refs.has(movable.occurrenceRef)) throw new Error("Movable occurrence refs must be non-empty and unique.");
    refs.add(movable.occurrenceRef);
    if (movable.permittedWindows.length > BRIEFING_PLAN_LIMITS.windowsPerOccurrence) {
      throw new Error("permittedWindows count is invalid.");
    }
    windowCount += movable.permittedWindows.length;
    if (movable.durationAssumption) {
      positiveSeconds(movable.durationAssumption.seconds, "durationAssumption.seconds");
      if (!movable.durationAssumption.reason) throw new Error("durationAssumption.reason must be non-empty.");
    }
    for (const permittedRange of movable.permittedWindows) {
      validatePermittedWindow(permittedRange, dayStart, dayEnd);
    }
  }
  if (windowCount > BRIEFING_PLAN_LIMITS.totalWindows) throw new Error("permittedWindows exceeds the total limit.");
}

function validatePermittedWindow(
  permittedRange: BriefingPlanInterval,
  dayStart: Temporal.Instant,
  dayEnd: Temporal.Instant,
): void {
  const start = instant(permittedRange.startAt, "permitted range startAt");
  const end = instant(permittedRange.endAt, "permitted range endAt");
  const seconds = permittedRangeSeconds(permittedRange.duration.seconds);
  if (Temporal.Instant.compare(start, dayStart) < 0 || Temporal.Instant.compare(end, dayEnd) > 0 || Temporal.Instant.compare(end, start) <= 0) {
    throw new Error("Permitted windows must fall within the captured local day.");
  }
  if (Math.abs(start.until(end).total({ unit: "seconds" }) - seconds) > 0.001) {
    throw new Error("Permitted range duration must match its interval.");
  }
}

function durationSeconds(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0 || value > 86_400) throw new Error(`${label} must be from 0 to 86,400 seconds.`);
  return value;
}

function durationMilliseconds(seconds: number): number {
  const milliseconds = Math.ceil(seconds * 1_000);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0) throw new Error("Duration milliseconds are invalid.");
  return milliseconds;
}

function positiveSeconds(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 86_400) throw new Error(`${label} must be a whole number from 1 to 86,400.`);
  return value;
}

function permittedRangeSeconds(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > 172_800) {
    throw new Error("permitted range duration.seconds must be a whole number from 1 to 172,800.");
  }
  return value;
}

function instant(value: string, label: string): Temporal.Instant {
  try {
    return Temporal.Instant.from(value);
  } catch {
    throw new Error(`${label} is invalid.`);
  }
}

function overlaps(leftStart: Temporal.Instant, leftEnd: Temporal.Instant, rightStart: Temporal.Instant, rightEnd: Temporal.Instant): boolean {
  return Temporal.Instant.compare(leftStart, rightEnd) < 0 && Temporal.Instant.compare(rightStart, leftEnd) < 0;
}

function contains(start: Temporal.Instant, end: Temporal.Instant, value: Temporal.Instant): boolean {
  return Temporal.Instant.compare(start, value) <= 0 && Temporal.Instant.compare(value, end) <= 0;
}

function clamp(value: Temporal.Instant, start: Temporal.Instant, end: Temporal.Instant): Temporal.Instant {
  return later(start, earlier(value, end));
}

function later(left: Temporal.Instant, right: Temporal.Instant): Temporal.Instant {
  return Temporal.Instant.compare(left, right) >= 0 ? left : right;
}

function earlier(left: Temporal.Instant, right: Temporal.Instant): Temporal.Instant {
  return Temporal.Instant.compare(left, right) <= 0 ? left : right;
}
