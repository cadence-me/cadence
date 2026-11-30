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
