import { Temporal } from "@js-temporal/polyfill";
import { recurrenceAnchorDate } from "./resolvers/recurrence.resolver";
import { DEFAULT_TIMEZONE, type RecurrenceRule } from "./types/recurrence";
import type { RoutineSchedule } from "./types/sub-behavior";

/** Source slot IDs, portable schedule IDs and restored local slot IDs can all differ. */
export function mapRoutineScheduleSlots(schedule: RoutineSchedule, slotId: (id: string) => string): RoutineSchedule {
  return schedule.kind === "parent"
    ? { kind: "parent", times: schedule.times.map(time => ({ ...time, slotId: slotId(time.slotId) })) }
    : { kind: "follow", slotIds: schedule.slotIds.map(slotId) };
}

export function localRoutineSchedule(schedule: RoutineSchedule | null, slots: ReadonlyMap<string, string>): RoutineSchedule | null {
  if (!schedule) return null;
  return mapRoutineScheduleSlots(schedule, id => {
    const localId = slots.get(id);
    if (!localId) throw new Error("A shared time has no local schedule slot.");
    return localId;
  });
}

/** BehaviorLog exposes the local date that defines the phase of an interval schedule. */
export function behaviorLogAnchorDate(rule: RecurrenceRule, timezone: string, createdAt?: string | null, parentCreatedAt?: string | null): string {
  const zone = timezone || DEFAULT_TIMEZONE;
  const localDate = (instant: string) => Temporal.Instant.from(instant).toZonedDateTimeISO(zone).toPlainDate().toString();
  return recurrenceAnchorDate(rule, parentCreatedAt ? localDate(parentCreatedAt) : undefined)
    ?? localDate(createdAt ?? "1970-01-01T00:00:00Z");
}
