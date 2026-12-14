import { Temporal } from "@js-temporal/polyfill";

import {
  earliestStoppedLocalDate, isStoppedByRunFields, plannedRangeEnd,
  type BehaviorRunFields,
} from "./behavior-run.resolver";
import { recurrenceAnchorDate, resolveOccurrenceSchedule } from "./recurrence.resolver";
import type { OccurrenceOrigin, OccurrenceStatus } from "../types/database";
import { DEFAULT_TIMEZONE, type RecurrenceRule } from "../types/recurrence";
import type {
  ScheduleKind,
  TimeRangePreset,
} from "../types/schedule";
import { compareCodePoints } from "../text-order";

export const DEFAULT_OCCURRENCE_HORIZON_DAYS = 30;

export type OccurrenceGenerationBehavior = {
  id: string;
  userId: string;
  configurationEventId: string;
  /** Null only on an unscheduled opportunity Behavior. */
  recurrenceRule: RecurrenceRule | null;
  /** Behaviors of Opportunity: zero schedules is valid and generates nothing. */
  isOpportunity?: boolean;
  schedules?: OccurrenceGenerationSchedule[];
  scheduleSlots: OccurrenceGenerationScheduleSlot[];
  timezone?: string;
  active: boolean;
  /** End and pause (docs/RECURRENCE_RULES.md, "Behavior end and pause"). Absent means none. */
  endOn?: string | null;
  endTime?: string | null;
  pauseFromOn?: string | null;
  pauseFromTime?: string | null;
  pauseBackOn?: string | null;
  createdAt: string;
  anchorDate?: string;
  /** An unstamped shared interval counts from its parent's local creation date. */
  inheritedAnchorDate?: string;
  /**
   * True while the Behavior is a parent with live, active sub-behaviors
   * (`parentOwnsOccurrenceGeneration` in sub-behavior.resolver). Its sub-behaviors own the
   * slot, so the plan adds no rows and removes its untouched future Unresolved rows.
   * Past, marked, noted, timed and moved rows stay.
   */
  hasActiveSubBehaviors?: boolean;
};

export type OccurrenceGenerationSchedule = {
  id: string | null;
  recurrenceRule: RecurrenceRule;
  timeEntries: OccurrenceGenerationScheduleSlot[];
  sortOrder: number;
  anchorDate?: string;
};

export type OccurrenceGenerationScheduleSlot = {
  id: string | null;
  scheduleId?: string | null;
  kind: ScheduleKind;
  preset: TimeRangePreset | null;
  startTime: string;
  endTime: string | null;
  sortOrder: number;
};

export type ExistingOccurrenceForGeneration = {
  id: string;
  scheduledFor: string;
  localDate: string;
  status: OccurrenceStatus;
  scheduleSlotId: string | null;
  scheduleKind: ScheduleKind;
  schedulePreset: TimeRangePreset | null;
  scheduleStartTime: string;
  scheduleEndTime: string | null;
  note: string | null;
  hasTimeSessions: boolean;
  behaviorConfigurationEventId: string | null;
  /**
   * True while a per-day move places the Occurrence away from its planned time
   * (advisor plan, Phase 2A). A schedule edit never deletes a moved Occurrence, and it
   * stands in for the new plan's item on its day, so the day never gets a second copy.
   */
  moved?: boolean;
  /** The moved time, when `moved`. An end or a pause compares against it (rule T4). */
  effectiveStartAt?: string | null;
  effectiveEndAt?: string | null;
  /** Missing means "scheduled". Generation never reads, updates or deletes an opportunity row. */
  origin?: OccurrenceOrigin;
};

export type PlannedOccurrenceInsert = {
  userId: string;
  behaviorId: string;
  scheduledFor: string;
  localDate: string;
  status: "unresolved";
  scheduleSlotId: string | null;
  scheduleKind: ScheduleKind;
  schedulePreset: TimeRangePreset | null;
  scheduleStartTime: string;
  scheduleEndTime: string | null;
  behaviorConfigurationEventId: string;
};

export type PlannedOccurrenceScheduleUpdate = Omit<
  PlannedOccurrenceInsert,
  "userId" | "behaviorId" | "status" | "behaviorConfigurationEventId"
> & {
  id: string;
  previousScheduledFor: string;
  behaviorConfigurationEventId: string;
};

export type PlannedOccurrenceDelete = {
  id: string;
  scheduledFor: string;
  localDate: string;
  scheduleSlotId: string | null;
  scheduleKind: ScheduleKind;
  schedulePreset: TimeRangePreset | null;
  scheduleStartTime: string;
  scheduleEndTime: string | null;
  behaviorConfigurationEventId: string | null;
};

export type OccurrenceGenerationWindow = {
  rangeStart: Temporal.Instant;
  rangeEnd: Temporal.Instant;
  startLocalDate: string;
  endLocalDate: string;
  timezone: string;
};

export type OccurrenceGenerationPlan = {
  create: PlannedOccurrenceInsert[];
  updateUnresolved: PlannedOccurrenceScheduleUpdate[];
  deleteUnresolved: PlannedOccurrenceDelete[];
  generationWindow: OccurrenceGenerationWindow;
};

export type PlanOccurrenceGenerationInput = {
  behavior: OccurrenceGenerationBehavior;
  existingOccurrences: ExistingOccurrenceForGeneration[];
  now: Temporal.Instant;
  horizonDays?: number;
};

export type PlanOccurrenceRepairInput = PlanOccurrenceGenerationInput & {
  repairStartLocalDate: string;
};

export type OccurrenceScheduleNormalizationResult =
  | {
      status: "valid";
      source: "persisted" | "legacy_compatibility";
      schedules: OccurrenceGenerationSchedule[];
    }
  | {
      status: "repairable";
      reason: "single_empty_schedule";
      repairedSchedule: OccurrenceGenerationSchedule;
    }
  | {
      status: "invalid";
      reason:
        | "missing_schedule"
        | "ambiguous_empty_schedule"
        | "malformed_schedule_graph";
    };

export function planOccurrenceGeneration(
  input: PlanOccurrenceGenerationInput,
): OccurrenceGenerationPlan {
  const timezone = input.behavior.timezone || DEFAULT_TIMEZONE;
  const horizonDays = validateHorizonDays(
    input.horizonDays ?? DEFAULT_OCCURRENCE_HORIZON_DAYS,
  );
  const generationWindow = resolveGenerationWindow({
    now: input.now,
    timezone,
    horizonDays,
    earliestStoppedLocalDate: earliestStoppedLocalDate(runFieldsOf(input.behavior, timezone)),
  });

  return planOccurrenceGenerationForWindow(input, generationWindow);
}

export function planOccurrenceRepair(
  input: PlanOccurrenceRepairInput,
): OccurrenceGenerationPlan {
  const timezone = input.behavior.timezone || DEFAULT_TIMEZONE;
  const horizonDays = validateHorizonDays(
    input.horizonDays ?? DEFAULT_OCCURRENCE_HORIZON_DAYS,
  );
  const generationWindow = resolveRepairGenerationWindow({
    now: input.now,
    timezone,
    horizonDays,
    repairStartLocalDate: input.repairStartLocalDate,
  });

  return planOccurrenceGenerationForWindow(input, generationWindow);
}

export function normalizeOccurrenceScheduleGraph(input: {
  schedules: OccurrenceGenerationSchedule[];
  /** Null when the Behavior has no legacy recurrence (an unscheduled opportunity Behavior). */
  compatibilitySchedule: OccurrenceGenerationSchedule | null;
  isOpportunity?: boolean;
}): OccurrenceScheduleNormalizationResult {
  if (input.schedules.length === 0 && input.isOpportunity === true) {
    return { status: "valid", source: "persisted", schedules: [] };
  }

  if (input.schedules.length === 0) {
    return input.compatibilitySchedule && isWellFormedSchedule(input.compatibilitySchedule)
      ? {
          status: "valid",
          source: "legacy_compatibility",
          schedules: [input.compatibilitySchedule],
        }
      : {
          status: "invalid",
          reason: "missing_schedule",
        };
  }

  if (hasDuplicateScheduleIds(input.schedules)) {
    return { status: "invalid", reason: "malformed_schedule_graph" };
  }

  const emptySchedules = input.schedules.filter(
    (schedule) => schedule.timeEntries.length === 0,
  );

  if (emptySchedules.length > 0) {
    if (
      input.schedules.length === 1 &&
      emptySchedules.length === 1 &&
      input.compatibilitySchedule &&
      input.compatibilitySchedule.timeEntries.length === 1 &&
      isWellFormedSchedule(input.compatibilitySchedule)
    ) {
      const emptySchedule = emptySchedules[0];
      const compatibilitySchedule = input.compatibilitySchedule;

      return {
        status: "repairable",
        reason: "single_empty_schedule",
        repairedSchedule: {
          ...emptySchedule,
          timeEntries: compatibilitySchedule.timeEntries.map((entry) => ({
            ...entry,
            scheduleId: emptySchedule.id,
          })),
        },
      };
    }

    return {
      status: "invalid",
      reason: "ambiguous_empty_schedule",
    };
  }

  if (!input.schedules.every(isWellFormedSchedule)) {
    return { status: "invalid", reason: "malformed_schedule_graph" };
  }

  return {
    status: "valid",
    source: "persisted",
    schedules: input.schedules,
  };
}

function planOccurrenceGenerationForWindow(
  rawInput: PlanOccurrenceGenerationInput,
  generationWindow: OccurrenceGenerationWindow,
): OccurrenceGenerationPlan {
  // Opportunity rows stay outside the schedule: no plan names them (Behaviors of Opportunity).
  const input: PlanOccurrenceGenerationInput = {
    ...rawInput,
    existingOccurrences: rawInput.existingOccurrences.filter(isScheduledOrigin),
  };
  const timezone = input.behavior.timezone || DEFAULT_TIMEZONE;
  const runFields = runFieldsOf(input.behavior, timezone);
  const stoppedByRun = (occurrence: ExistingOccurrenceForGeneration) =>
    isStoppedByRunFields(runFields, existingStopCandidate(occurrence, timezone));
  // A row moved to another day (move_occurrence_to_date) keeps its planned time, so it
  // still holds its planned day's slot: that day gets no second copy, and the row also
  // holds the slot on the day it now sits.
  const isCrossDay = (occurrence: ExistingOccurrenceForGeneration) =>
    isCrossDayMove(occurrence, timezone);
  const plannedIdentity = (occurrence: ExistingOccurrenceForGeneration): ExistingOccurrenceForGeneration =>
    isCrossDay(occurrence)
      ? { ...occurrence, localDate: plannedLocalDate(occurrence, timezone) }
      : occurrence;
  const existingOccurrenceKeys = new Set([
    ...input.existingOccurrences.map(occurrenceIdentityKey),
    ...input.existingOccurrences.filter(isCrossDay).map((occurrence) => occurrenceIdentityKey(plannedIdentity(occurrence))),
  ]);
  // A row the stop removes by its effective (moved) time keeps its slot empty (T4).
  const stoppedExistingKeys = new Set(
    input.existingOccurrences.filter(stoppedByRun).map(occurrenceIdentityKey),
  );
  // Once a stop starts today or earlier, generation adds no row that already started,
  // so a removed moved row does not come back at its planned time.
  const stopStartedByToday = stopStartsOnOrBefore(runFields, input.now.toZonedDateTimeISO(timezone).toPlainDate().toString());
  const desiredOccurrences = input.behavior.active && !input.behavior.hasActiveSubBehaviors
    ? resolveDesiredOccurrences({
        behavior: input.behavior,
        timezone,
        generationWindow,
      }).filter((occurrence) => !isStoppedByRunFields(runFields, {
        startsAt: occurrence.scheduledFor,
        endsAt: occurrence.scheduleEndTime
          ? plannedRangeEnd(occurrence.localDate, occurrence.scheduleStartTime, occurrence.scheduleEndTime, timezone)
          : null,
      }) && !stoppedExistingKeys.has(occurrenceIdentityKey(occurrence)) && !(
        stopStartedByToday && !existingOccurrenceKeys.has(occurrenceIdentityKey(occurrence)) &&
        !isAfter(occurrence.scheduledFor, input.now)
      ))
    : [];
  const desiredOccurrenceKeys = new Set(
    desiredOccurrences.map(occurrenceIdentityKey),
  );
  const desiredByOccurrenceKey = new Map(
    desiredOccurrences.map((occurrence) => [
      occurrenceIdentityKey(occurrence),
      occurrence,
    ]),
  );
  // An unresolved row this plan removes: inside the generation range, no note or timed session, no
  // longer planned, and still ahead and not moved, or stopped by an end or a pause (T4).
  const removedByPlan = (occurrence: ExistingOccurrenceForGeneration) =>
    occurrence.status === "unresolved" &&
    isWithinGenerationWindow(normalizeInstant(occurrence.scheduledFor), generationWindow) &&
    !hasNonEmptyNote(occurrence.note) &&
    !occurrence.hasTimeSessions &&
    !desiredOccurrenceKeys.has(occurrenceIdentityKey(occurrence)) &&
    (stoppedByRun(occurrence) ||
      (isAfter(normalizeInstant(occurrence.scheduledFor), input.now) && !occurrence.moved));
  const keptByMove = desiredKeysKeptByExisting(
    input.existingOccurrences
      .filter((occurrence) => !removedByPlan(occurrence) && !stoppedByRun(occurrence))
      .map(plannedIdentity),
    desiredOccurrences,
    existingOccurrenceKeys,
    desiredOccurrenceKeys,
  );

  return {
    create: desiredOccurrences
      .filter(
        (occurrence) =>
          !existingOccurrenceKeys.has(occurrenceIdentityKey(occurrence)) &&
          !keptByMove.has(occurrenceIdentityKey(occurrence)),
      )
      .map((occurrence) => ({
        userId: input.behavior.userId,
        behaviorId: input.behavior.id,
        scheduledFor: occurrence.scheduledFor.toString(),
        localDate: occurrence.localDate,
        status: "unresolved",
        scheduleSlotId: occurrence.scheduleSlotId,
        scheduleKind: occurrence.scheduleKind,
        schedulePreset: occurrence.schedulePreset,
        scheduleStartTime: occurrence.scheduleStartTime,
        scheduleEndTime: occurrence.scheduleEndTime,
        behaviorConfigurationEventId: input.behavior.configurationEventId,
      })),
    updateUnresolved: input.existingOccurrences
      .filter(
        (occurrence) =>
          occurrence.status === "unresolved" &&
          isWithinGenerationWindow(
            normalizeInstant(occurrence.scheduledFor),
            generationWindow,
          ) &&
          isAfter(normalizeInstant(occurrence.scheduledFor), input.now) &&
          !hasNonEmptyNote(occurrence.note) &&
          !occurrence.hasTimeSessions &&
          // Rewriting a cross-day row's plan would drop the day it was moved from.
          !isCrossDay(occurrence),
      )
      .flatMap((occurrence) => {
        const desired = desiredByOccurrenceKey.get(
          occurrenceIdentityKey(occurrence),
        );

        if (!desired || occurrence.behaviorConfigurationEventId === null) {
          return [];
        }

        const behaviorConfigurationEventId =
          input.behavior.configurationEventId;

        if (
          (normalizeInstantString(occurrence.scheduledFor) ===
            desired.scheduledFor.toString() &&
            snapshotsMatch(occurrence, desired) &&
            occurrence.behaviorConfigurationEventId ===
              behaviorConfigurationEventId)
        ) {
          return [];
        }

        return [
          {
            id: occurrence.id,
            previousScheduledFor: normalizeInstantString(
              occurrence.scheduledFor,
            ),
            scheduledFor: desired.scheduledFor.toString(),
            localDate: desired.localDate,
            scheduleSlotId: desired.scheduleSlotId,
            scheduleKind: desired.scheduleKind,
            schedulePreset: desired.schedulePreset,
            scheduleStartTime: desired.scheduleStartTime,
            scheduleEndTime: desired.scheduleEndTime,
            behaviorConfigurationEventId,
          },
        ];
      }),
    deleteUnresolved: input.existingOccurrences
      .filter(removedByPlan)
      .map((occurrence) => ({
        id: occurrence.id,
        scheduledFor: normalizeInstantString(occurrence.scheduledFor),
        localDate: occurrence.localDate,
        scheduleSlotId: occurrence.scheduleSlotId,
        scheduleKind: occurrence.scheduleKind,
        schedulePreset: occurrence.schedulePreset,
        scheduleStartTime: occurrence.scheduleStartTime,
        scheduleEndTime: occurrence.scheduleEndTime,
        behaviorConfigurationEventId:
          occurrence.behaviorConfigurationEventId,
      })),
    generationWindow,
  };
}

function resolveRepairGenerationWindow(input: {
  now: Temporal.Instant;
  timezone: string;
  horizonDays: number;
  repairStartLocalDate: string;
}): OccurrenceGenerationWindow {
  const startDate = Temporal.PlainDate.from(input.repairStartLocalDate);
  const today = input.now.toZonedDateTimeISO(input.timezone).toPlainDate();
  const endDate = today.add({ days: input.horizonDays });

  if (Temporal.PlainDate.compare(startDate, endDate) > 0) {
    throw new RangeError(
      "repairStartLocalDate must be on or before the repair horizon.",
    );
  }

  return {
    rangeStart: startOfLocalDay(startDate, input.timezone),
    rangeEnd: startOfLocalDay(endDate.add({ days: 1 }), input.timezone).subtract({
      nanoseconds: 1,
    }),
    startLocalDate: startDate.toString(),
    endLocalDate: endDate.toString(),
    timezone: input.timezone,
  };
}

function hasDuplicateScheduleIds(
  schedules: OccurrenceGenerationSchedule[],
): boolean {
  const ids = schedules
    .map((schedule) => schedule.id)
    .filter((id): id is string => id !== null);

  return new Set(ids).size !== ids.length;
}

function isWellFormedSchedule(
  schedule: OccurrenceGenerationSchedule,
): boolean {
  if (schedule.timeEntries.length === 0) {
    return false;
  }

  const startTimes = schedule.timeEntries.map((entry) => entry.startTime);

  if (new Set(startTimes).size !== startTimes.length) {
    return false;
  }

  return schedule.timeEntries.every((entry) => {
    if (entry.scheduleId && schedule.id && entry.scheduleId !== schedule.id) {
      return false;
    }

    if (entry.kind === "exact") {
      return entry.preset === null && entry.endTime === null;
    }

    return entry.endTime !== null && entry.endTime !== entry.startTime;
  });
}

function resolveDesiredOccurrences(input: {
  behavior: OccurrenceGenerationBehavior;
  timezone: string;
  generationWindow: OccurrenceGenerationWindow;
}): Array<{
  scheduledFor: Temporal.Instant;
  localDate: string;
  scheduleSlotId: string | null;
  scheduleKind: ScheduleKind;
  schedulePreset: TimeRangePreset | null;
  scheduleStartTime: string;
  scheduleEndTime: string | null;
}> {
  return dedupeDesiredOccurrences(
    resolveGenerationSchedules(input.behavior).flatMap((schedule) =>
      schedule.timeEntries.flatMap((slot) =>
        resolveOccurrenceSchedule({
          recurrenceRule: schedule.recurrenceRule,
          scheduledTime: slot.startTime,
          timezone: input.timezone,
          anchorDate:
            schedule.anchorDate ?? recurrenceAnchorDate(schedule.recurrenceRule, input.behavior.inheritedAnchorDate)
            ?? resolveAnchorDate(input.behavior, input.timezone),
          rangeStart: input.generationWindow.rangeStart,
          rangeEnd: input.generationWindow.rangeEnd,
        }).map((occurrence) => ({
          ...occurrence,
          scheduleSlotId: slot.id,
          scheduleKind: slot.kind,
          schedulePreset: slot.preset,
          scheduleStartTime: slot.startTime,
          scheduleEndTime: slot.endTime,
        })),
      ),
    ),
  ).sort((left, right) =>
    Temporal.Instant.compare(left.scheduledFor, right.scheduledFor),
  );
}

function resolveGenerationSchedules(
  behavior: OccurrenceGenerationBehavior,
): OccurrenceGenerationSchedule[] {
  if (behavior.isOpportunity === true && (behavior.schedules?.length ?? 0) === 0 && behavior.scheduleSlots.length === 0) {
    return [];
  }

  if (behavior.schedules && behavior.schedules.length > 0) {
    return [...behavior.schedules]
      .sort((left, right) => {
        const sortComparison = left.sortOrder - right.sortOrder;

        if (sortComparison !== 0) {
          return sortComparison;
        }

        return compareCodePoints(left.id ?? "", right.id ?? "");
      })
      .map((schedule) => ({
        ...schedule,
        timeEntries: sortGenerationScheduleSlots(schedule.timeEntries),
      }));
  }

  if (!behavior.recurrenceRule) {
    return [];
  }

  return [
    {
      id: null,
      recurrenceRule: behavior.recurrenceRule,
      timeEntries: sortGenerationScheduleSlots(behavior.scheduleSlots),
      sortOrder: 0,
      anchorDate: behavior.anchorDate,
    },
  ];
}

function sortGenerationScheduleSlots(
  slots: OccurrenceGenerationScheduleSlot[],
): OccurrenceGenerationScheduleSlot[] {
  return [...slots].sort((left, right) => {
    const sortComparison = left.sortOrder - right.sortOrder;

    if (sortComparison !== 0) {
      return sortComparison;
    }

    return compareCodePoints(left.id ?? "", right.id ?? "");
  });
}

function dedupeDesiredOccurrences<T extends {
  scheduledFor: Temporal.Instant;
  localDate: string;
  scheduleKind: ScheduleKind;
  scheduleStartTime: string;
  scheduleEndTime: string | null;
}>(occurrences: T[]): T[] {
  const occurrencesByKey = new Map<string, T>();

  for (const occurrence of occurrences) {
    const key = occurrenceIdentityKey(occurrence);

    if (!occurrencesByKey.has(key)) {
      occurrencesByKey.set(key, occurrence);
    }
  }

  return Array.from(occurrencesByKey.values());
}

/**
 * Desired items a kept Occurrence stands in for. When a schedule edit gives a day a new
 * identity (a new planned time), an Occurrence the edit keeps (moved, marked, already
 * started, or holding a note or timed session) keeps its row, and the new plan's item for
 * that day is not created, so the day never shows a second copy. Each kept Occurrence
 * takes the desired item of its own schedule slot, otherwise the one nearest its planned
 * time. Rules: docs/DATETIME_STRATEGY.md, "Moves" and "Base schedule proposals".
 */
function desiredKeysKeptByExisting(
  existing: readonly ExistingOccurrenceForGeneration[],
  desired: readonly ReturnType<typeof resolveDesiredOccurrences>[number][],
  existingKeys: ReadonlySet<string>,
  desiredKeys: ReadonlySet<string>,
): Set<string> {
  const kept = new Set<string>();
  const orphans = existing.filter((occurrence) => !desiredKeys.has(occurrenceIdentityKey(occurrence)));
  for (const occurrence of orphans) {
    const planned = normalizeInstant(occurrence.scheduledFor);
    const candidates = desired.filter((item) => {
      const key = occurrenceIdentityKey(item);
      return item.localDate === occurrence.localDate && !existingKeys.has(key) && !kept.has(key);
    });
    const distance = (item: (typeof candidates)[number]) =>
      Math.abs(item.scheduledFor.since(planned).total({ unit: "seconds" }));
    const choice = [...candidates].sort((left, right) =>
      Number(right.scheduleSlotId === occurrence.scheduleSlotId) - Number(left.scheduleSlotId === occurrence.scheduleSlotId)
        || distance(left) - distance(right)
        || Temporal.Instant.compare(left.scheduledFor, right.scheduledFor))[0];
    if (choice) kept.add(occurrenceIdentityKey(choice));
  }
  return kept;
}

/** The local date of an Occurrence's planned time in the Behavior's timezone. */
function plannedLocalDate(
  occurrence: Pick<ExistingOccurrenceForGeneration, "scheduledFor">,
  timezone: string,
): string {
  return normalizeInstant(occurrence.scheduledFor).toZonedDateTimeISO(timezone).toPlainDate().toString();
}

/**
 * True for a moved row whose day differs from its planned time's day: a cross-day move
 * (move_occurrence_to_date) changes `local_date` and the effective time and keeps the
 * planned time and the schedule fields, so the planned day stays derivable.
 */
function isCrossDayMove(
  occurrence: Pick<ExistingOccurrenceForGeneration, "scheduledFor" | "localDate" | "moved">,
  timezone: string,
): boolean {
  return Boolean(occurrence.moved) && plannedLocalDate(occurrence, timezone) !== occurrence.localDate;
}

function occurrenceIdentityKey(occurrence: {
  localDate: string;
  scheduleKind: ScheduleKind;
  scheduleStartTime: string;
  scheduleEndTime: string | null;
}): string {
  return [
    occurrence.localDate,
    occurrence.scheduleStartTime,
    occurrence.scheduleKind,
    occurrence.scheduleEndTime ?? "",
  ].join("|");
}

export function resolveGenerationWindow(input: {
  now: Temporal.Instant;
  timezone?: string;
  horizonDays?: number;
  /** The earliest day an end or a pause may still clear (`earliestStoppedLocalDate`). */
  earliestStoppedLocalDate?: string | null;
}): OccurrenceGenerationWindow {
  const timezone = input.timezone || DEFAULT_TIMEZONE;
  const horizonDays = validateHorizonDays(
    input.horizonDays ?? DEFAULT_OCCURRENCE_HORIZON_DAYS,
  );
  const today = input.now.toZonedDateTimeISO(timezone).toPlainDate();
  const endDate = today.add({ days: horizonDays });
  // Read from a stop that is already past, so rows a stop entered elsewhere left behind go too.
  const startDate = input.earliestStoppedLocalDate && input.earliestStoppedLocalDate < today.toString()
    ? Temporal.PlainDate.from(input.earliestStoppedLocalDate) : today;
  const rangeStart = startOfLocalDay(startDate, timezone);
  const rangeEnd = startOfLocalDay(endDate.add({ days: 1 }), timezone).subtract({
    nanoseconds: 1,
  });

  return {
    rangeStart,
    rangeEnd,
    startLocalDate: startDate.toString(),
    endLocalDate: endDate.toString(),
    timezone,
  };
}

function stopStartsOnOrBefore(fields: BehaviorRunFields, localDate: string): boolean {
  const endDay = fields.endOn && !fields.endTime
    ? Temporal.PlainDate.from(fields.endOn).add({ days: 1 }).toString() : fields.endOn;
  return Boolean((endDay && endDay <= localDate) || (fields.pauseFromOn && fields.pauseBackOn
    && fields.pauseFromOn <= localDate && localDate < fields.pauseBackOn));
}

function runFieldsOf(behavior: OccurrenceGenerationBehavior, timezone: string): BehaviorRunFields {
  return {
    active: behavior.active,
    timezone,
    endOn: behavior.endOn ?? null,
    endTime: behavior.endTime ?? null,
    pauseFromOn: behavior.pauseFromOn ?? null,
    pauseFromTime: behavior.pauseFromTime ?? null,
    pauseBackOn: behavior.pauseBackOn ?? null,
  };
}

function existingStopCandidate(occurrence: ExistingOccurrenceForGeneration, timezone: string) {
  if (occurrence.moved && occurrence.effectiveStartAt) {
    return {
      startsAt: normalizeInstant(occurrence.effectiveStartAt),
      endsAt: occurrence.scheduleKind === "range" && occurrence.effectiveEndAt
        ? normalizeInstant(occurrence.effectiveEndAt) : null,
    };
  }
  return {
    startsAt: normalizeInstant(occurrence.scheduledFor),
    endsAt: occurrence.scheduleKind === "range" && occurrence.scheduleEndTime
      ? plannedRangeEnd(occurrence.localDate, occurrence.scheduleStartTime, occurrence.scheduleEndTime, timezone)
      : null,
  };
}

function resolveAnchorDate(
  behavior: OccurrenceGenerationBehavior,
  timezone: string,
): string {
  if (behavior.anchorDate) {
    return behavior.anchorDate;
  }

  return Temporal.Instant.from(behavior.createdAt)
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
    .toString();
}

function snapshotsMatch(
  existing: ExistingOccurrenceForGeneration,
  desired: {
    scheduleSlotId: string | null;
    scheduleKind: ScheduleKind;
    schedulePreset: TimeRangePreset | null;
    scheduleStartTime: string;
    scheduleEndTime: string | null;
    localDate: string;
  },
): boolean {
  return (
    existing.localDate === desired.localDate &&
    existing.scheduleSlotId === desired.scheduleSlotId &&
    existing.scheduleKind === desired.scheduleKind &&
    existing.schedulePreset === desired.schedulePreset &&
    existing.scheduleStartTime === desired.scheduleStartTime &&
    existing.scheduleEndTime === desired.scheduleEndTime
  );
}

function startOfLocalDay(
  localDate: Temporal.PlainDate,
  timezone: string,
): Temporal.Instant {
  return localDate
    .toPlainDateTime(Temporal.PlainTime.from("00:00"))
    .toZonedDateTime(timezone, { disambiguation: "compatible" })
    .toInstant();
}

function normalizeInstant(value: string): Temporal.Instant {
  return Temporal.Instant.from(value);
}

function normalizeInstantString(value: string): string {
  return normalizeInstant(value).toString();
}

function isAtOrAfter(
  candidate: Temporal.Instant,
  floor: Temporal.Instant,
): boolean {
  return Temporal.Instant.compare(candidate, floor) >= 0;
}

function isAtOrBefore(
  candidate: Temporal.Instant,
  ceiling: Temporal.Instant,
): boolean {
  return Temporal.Instant.compare(candidate, ceiling) <= 0;
}

function isAfter(
  candidate: Temporal.Instant,
  floor: Temporal.Instant,
): boolean {
  return Temporal.Instant.compare(candidate, floor) > 0;
}

export function isScheduledOrigin(occurrence: { origin?: string | null }): boolean {
  return (occurrence.origin ?? "scheduled") === "scheduled";
}

function hasNonEmptyNote(note: string | null): boolean {
  return (note?.trim() ?? "").length > 0;
}

function isWithinGenerationWindow(
  candidate: Temporal.Instant,
  generationWindow: OccurrenceGenerationWindow,
): boolean {
  return (
    isAtOrAfter(candidate, generationWindow.rangeStart) &&
    isAtOrBefore(candidate, generationWindow.rangeEnd)
  );
}

function validateHorizonDays(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw new RangeError("horizonDays must be a non-negative integer.");
  }

  return value;
}
