import { localDateAt } from "../resolvers/time.resolver";
import { isRoutineParent } from "../resolvers/sub-behavior.resolver";
import type { Temporal } from "@js-temporal/polyfill";
import type { BehaviorGraphRecord } from "../behavior-store";
import type { OccurrenceRecord } from "../data-store";
import {
  normalizeOccurrenceScheduleGraph, planOccurrenceGeneration,
  type ExistingOccurrenceForGeneration, type OccurrenceGenerationSchedule,
} from "../resolvers/occurrence.resolver";
import { normalizeOccurrenceStatus } from "./occurrence.service";
import { normalizeRecurrenceRule, storedRecurrenceRuleOrNull } from "./behavior-values";
import { compareScheduleSlots, normalizeScheduleKind, normalizeSchedulePreset, normalizeTime, toScheduleSlotView } from "./schedule";

export function planPersistedOccurrences(input: {
  behavior: BehaviorGraphRecord;
  parent?: Pick<BehaviorGraphRecord, "created_at" | "timezone">;
  occurrences: OccurrenceRecord[];
  timeSessionOccurrenceIds: ReadonlySet<string>;
  now: Temporal.Instant;
  horizonDays?: number;
  /** Sub-behaviors: a parent's active sub-behaviors own its slots. */
  hasActiveSubBehaviors?: boolean;
}) {
  const behavior = input.behavior;
  if (!behavior.current_configuration_event_id) {
    throw new Error("Behavior configuration history is unavailable for occurrence generation.");
  }
  const schedules = storedSchedulesForGeneration(behavior);
  return planOccurrenceGeneration({
    behavior: {
      id: behavior.id, userId: behavior.user_id,
      configurationEventId: behavior.current_configuration_event_id,
      recurrenceRule: storedRecurrenceRuleOrNull(behavior),
      isOpportunity: behavior.is_opportunity === true,
      schedules, scheduleSlots: schedules.flatMap((schedule) => schedule.timeEntries),
      timezone: behavior.timezone, active: behavior.active, ...generationRunFields(behavior),
      createdAt: behavior.created_at,
      inheritedAnchorDate: inheritedScheduleAnchor(behavior, input.parent),
      hasActiveSubBehaviors: input.hasActiveSubBehaviors === true || isRoutineParent(behavior.routine_schedule),
    },
    existingOccurrences: input.occurrences.map((row) =>
      toExistingOccurrenceForGeneration(row, input.timeSessionOccurrenceIds)),
    now: input.now, horizonDays: input.horizonDays,
  });
}

export function inheritedScheduleAnchor(
  behavior: Pick<BehaviorGraphRecord, "parent_behavior_id" | "inherit_parent_schedule">,
  parent?: Pick<BehaviorGraphRecord, "created_at" | "timezone">,
): string | undefined {
  return behavior.parent_behavior_id && behavior.inherit_parent_schedule && parent
    ? localDateAt(parent.created_at, parent.timezone) : undefined;
}

export function toExistingOccurrenceForGeneration(
  row: OccurrenceRecord, timeSessionOccurrenceIds: ReadonlySet<string>,
): ExistingOccurrenceForGeneration {
  return {
    id: row.id, scheduledFor: row.scheduled_for, localDate: row.local_date,
    status: normalizeOccurrenceStatus(row.status), scheduleSlotId: row.behavior_schedule_slot_id,
    scheduleKind: normalizeScheduleKind(row.schedule_kind), schedulePreset: normalizeSchedulePreset(row.schedule_preset),
    scheduleStartTime: normalizeTime(row.schedule_start_time),
    scheduleEndTime: row.schedule_end_time ? normalizeTime(row.schedule_end_time) : null,
    note: row.note, hasTimeSessions: timeSessionOccurrenceIds.has(row.id),
    behaviorConfigurationEventId: row.behavior_configuration_event_id,
    moved: Boolean(row.effective_start_at),
    effectiveStartAt: row.effective_start_at ?? null,
    effectiveEndAt: row.effective_end_at ?? null,
    origin: row.origin === "opportunity" ? "opportunity" : "scheduled",
  };
}


/** The end and pause fields generation reads from a stored Behavior row. */
export function generationRunFields(behavior: {
  end_on?: string | null; end_time?: string | null; pause_from_on?: string | null;
  pause_from_time?: string | null; pause_back_on?: string | null;
}) {
  return {
    endOn: behavior.end_on ?? null,
    endTime: behavior.end_time ?? null,
    pauseFromOn: behavior.pause_from_on ?? null,
    pauseFromTime: behavior.pause_from_time ?? null,
    pauseBackOn: behavior.pause_back_on ?? null,
  };
}

export function storedSchedulesForGeneration(behavior: BehaviorGraphRecord): OccurrenceGenerationSchedule[] {
  const slots = (rows: BehaviorGraphRecord["schedule_slots"], scheduleId?: string) => rows
    .map((row) => toScheduleSlotView({
      id: row.id, scheduleId: row.behavior_schedule_id ?? scheduleId,
      kind: normalizeScheduleKind(row.kind), preset: normalizeSchedulePreset(row.preset),
      startTime: row.start_time, endTime: row.end_time, sortOrder: row.sort_order,
    }))
    .sort(compareScheduleSlots)
    .map(({ id, scheduleId, kind, preset, startTime, endTime, sortOrder }) =>
      ({ id, scheduleId, kind, preset, startTime, endTime, sortOrder }));
  const persisted = (behavior.schedules ?? []).map((schedule) => ({
    id: schedule.id, recurrenceRule: normalizeRecurrenceRule(schedule.recurrence_rule),
    timeEntries: slots(schedule.schedule_slots, schedule.id), sortOrder: schedule.sort_order,
  }));
  if (!behavior.active || isRoutineParent(behavior.routine_schedule)) return persisted;
  const compatibilityRule = storedRecurrenceRuleOrNull(behavior);
  const normalization = normalizeOccurrenceScheduleGraph({
    schedules: persisted,
    isOpportunity: behavior.is_opportunity === true,
    compatibilitySchedule: compatibilityRule ? {
      id: null, recurrenceRule: compatibilityRule,
      timeEntries: slots(behavior.schedule_slots), sortOrder: 0,
    } : null,
  });
  if (normalization.status !== "valid") {
    throw new Error("This behavior schedule needs repair before occurrences can be generated.");
  }
  return normalization.schedules;
}

export { normalizeScheduleKind, normalizeSchedulePreset } from "./schedule";
