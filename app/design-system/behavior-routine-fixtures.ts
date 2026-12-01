import type { BehaviorView } from "@/lib/types/behavior";
import { toScheduleSlotView } from "@cadence/core/services/schedule";
import { recurrenceDefaultsFromRule } from "@cadence/core/services/behavior-values";

function fixtureId(value: number): string {
  return `00000000-0000-4000-8000-${String(value).padStart(12, "0")}`;
}

/** The same morning, noon and evening example as the shared-times Timeline fixture. */
export function routineBehaviorFixtures(base: BehaviorView, state: string | null): BehaviorView[] {
  if (state !== "shared-times" && state !== "independent" && state !== "empty-parent") return [base];
  const daily = { frequency: "daily", interval: 1 } as const;
  function scheduled(id: number, title: string, times: string[]): BehaviorView {
    const slots = times.map((startTime, index) => toScheduleSlotView({
      id: fixtureId(id * 10 + index), kind: "exact", startTime, endTime: null, preset: null, sortOrder: index,
    }));
    const timeSummary = slots.map((slot) => slot.label).join(", ");
    const recurrenceDefaults = recurrenceDefaultsFromRule(daily);
    return { ...base, id: fixtureId(id), title, description: "", whereKind: null, categoryId: "", categoryName: "No category",
      recurrenceDefaults, recurrenceSummary: times.length ? "Daily" : "", scheduleSummary: timeSummary,
      scheduledTime: slots[0]?.startTime ?? "", scheduledTimeLabel: slots[0]?.label ?? "", scheduleSlots: slots,
      schedules: times.length ? [{ id: fixtureId(id * 100), sortOrder: 0, recurrenceDefaults, recurrenceRule: daily,
        recurrenceSummary: "Daily", timeEntries: slots, timeSummary }] : [],
    };
  }
  const shared = state === "shared-times";
  const parent = scheduled(1, "Supplements and medications", shared ? ["08:00", "20:00"] : []);
  parent.routineSchedule = { kind: "parent", times: parent.scheduleSlots.map((slot, index) => ({
    slotId: slot.id, name: index === 0 ? "Morning" : "Evening",
  })) };
  if (state === "empty-parent") return [parent];
  const children = [
    scheduled(2, "Supplement A", ["08:00"]), scheduled(3, "Medication B", ["08:00", "20:00"]),
    scheduled(4, "Supplement C", ["12:00"]),
  ];
  children.forEach((child, index) => {
    child.parentBehaviorId = parent.id;
    child.subBehaviorSortOrder = index;
    child.inheritParentSchedule = shared && index < 2;
    if (child.inheritParentSchedule) {
      child.routineSchedule = { kind: "follow", slotIds: parent.scheduleSlots.slice(0, index + 1).map((slot) => slot.id) };
    }
  });
  return [parent, ...children, scheduled(5, "Lunch walk", ["13:00"])];
}
