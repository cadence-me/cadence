import { BehaviorValidationError } from "@cadence/core/services/behavior-values";
export { BehaviorValidationError, normalizeRecurrenceRule, recurrenceRuleToJson, recurrenceDefaultsFromRule, defaultRecurrenceDefaults, summarizeRecurrenceRule, normalizeScheduledTime, formatScheduledTimeLabel, formatScheduleSlotLabel, summarizeReminders, formatReminderOffset } from "@cadence/core/services/behavior-values";
import type { BehaviorRunAction } from "@cadence/core/services/behavior.service";
import {
  MAX_BEHAVIOR_SCHEDULES,
  MAX_TIME_ENTRIES_PER_SCHEDULE,
  validateBehaviorForm,
  type BehaviorFormValues,
  type BehaviorRecurrenceFormValues,
  type BehaviorScheduleFormValues,
  type BehaviorScheduleLayoutFormValues,
  type BehaviorScheduleSlotFormValues,
  type BehaviorTimeEntryFormValues,
  type ValidatedBehaviorForm,
} from "@cadence/core/services/behavior-form-validation";
import type { BehaviorActionState, CategoryOption } from "@/lib/types/behavior";

// Ticket 398: every rule and limit lives in `@cadence/core/services/behavior-form-validation`.
// This file only reads a FormData into the validator's plain values.

export type ParsedBehaviorFormData = ValidatedBehaviorForm;

export type ParseBehaviorFormOptions = {
  mode: "create" | "update";
  categories?: CategoryOption[];
  /**
   * Ticket 358 (D33): read the `alongside` field. Hosted callers pass true with
   * `CADENCE_ALONGSIDE` on, and Cadence for Mac with its alongside build switch on
   * (Ticket 363); otherwise the field is ignored. A form without the field keeps the
   * stored answer either way.
   */
  readAlongside?: boolean;
};

export function parseBehaviorFormData(
  formData: FormData,
  options: ParseBehaviorFormOptions,
): ParsedBehaviorFormData {
  const result = validateBehaviorForm(readBehaviorFormValues(formData), options);
  if (!result.ok) throw new BehaviorValidationError(result.message, result.fieldErrors);
  return result.value;
}

/** Reads the Behavior form's fields as plain values; decides nothing. */
function readBehaviorFormValues(formData: FormData): BehaviorFormValues {
  const text = (name: string) => getOptionalString(formData, name);
  const optional = (name: string) => (formData.has(name) ? text(name) : undefined);
  return {
    behaviorId: text("behavior_id"),
    title: text("title"),
    description: text("description"),
    whereKind: optional("where_kind"),
    locationText: text("location_text"),
    categoryId: text("category_id"),
    defaultDurationMinutes: text("default_duration_minutes"),
    endOn: optional("end_on"),
    endTime: text("end_time"),
    endDate: optional("end_date"),
    pauseFromOn: optional("pause_from_on"),
    pauseBackOn: optional("pause_back_on"),
    pauseFromTime: text("pause_from_time"),
    isOpportunity: formData.has("is_opportunity") ? getStrings(formData, "is_opportunity") : undefined,
    alongside: optional("alongside"),
    schedule: readScheduleLayout(formData),
    routineScheduleMode: optional("routine_schedule_mode"),
    routineNames: readRoutineNames(formData),
    routineSlotIds: formData.getAll("routine_slot_id").map(String),
    reminderOffset: text("reminder_offset"),
    browserReminder: text("browser_reminder"),
    emailReminder: text("email_reminder"),
    active: text("active"),
    parentBehaviorId: optional("parent_behavior_id"),
    inheritParentSchedule: text("inherit_parent_schedule"),
    subBehaviorSortOrder: text("sub_behavior_sort_order"),
  };
}

/**
 * End now, Start again, Pause or Resume now from a form: run_action, and for a pause
 * pause_from_on, pause_from_time and pause_back_on. Shared by the web server action and
 * the Mac's local action.
 */
export function parseBehaviorRunActionFormData(formData: FormData): BehaviorRunAction {
  const kind = formData.get("run_action");
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" && value.trim() ? value.trim() : null;
  };
  if (kind === "end_now" || kind === "start_again" || kind === "resume") return { kind };
  if (kind === "pause") {
    const fromOn = text("pause_from_on");
    const backOn = text("pause_back_on");
    if (!fromOn || !backOn) throw new Error("Choose the first paused day and the back-on day.");
    return { kind, pause: { fromOn, fromTime: text("pause_from_time"), backOn } };
  }
  throw new Error("Choose what to do with this behavior.");
}

export function behaviorErrorToActionState(error: unknown): BehaviorActionState {
  if (error instanceof BehaviorValidationError) {
    return {
      status: "error",
      message: error.message,
      fieldErrors: error.fieldErrors,
    };
  }

  const message = getErrorMessage(error);

  if (message === "Behavior schedule graph changed after it was read.") {
    return {
      status: "error",
      message: "This behavior changed elsewhere. Reload it before saving again. Your draft is still here.",
      conflict: true,
    };
  }

  if (error instanceof Error) {
    return {
      status: "error",
      message: error.message,
    };
  }

  return {
    status: "error",
    message: "Something went wrong while saving this behavior.",
  };
}

function getErrorMessage(error: unknown): string | null {
  if (error instanceof Error) {
    return error.message;
  }

  if (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof error.message === "string"
  ) {
    return error.message;
  }

  return null;
}

function readScheduleLayout(formData: FormData): BehaviorScheduleLayoutFormValues {
  const scheduleCount = getOptionalString(formData, "behavior_schedule_count");
  if (scheduleCount) {
    const schedules: BehaviorScheduleFormValues[] = [];
    for (let index = 0; index < MAX_BEHAVIOR_SCHEDULES; index += 1) {
      schedules.push(readSchedule(formData, index));
    }
    return { layout: "schedules", count: scheduleCount, schedules };
  }
  const recurrence = readRecurrence(formData, "");
  const slotCount = getOptionalString(formData, "schedule_slot_count");
  if (!slotCount) {
    return { layout: "legacy", recurrence, scheduledTime: getOptionalString(formData, "scheduled_time") };
  }
  const slots: BehaviorScheduleSlotFormValues[] = [];
  for (let index = 0; index < MAX_TIME_ENTRIES_PER_SCHEDULE; index += 1) {
    slots.push({
      id: getOptionalString(formData, `schedule_slot_id_${index}`),
      kind: getOptionalString(formData, `schedule_kind_${index}`),
      rangePreset: getOptionalString(formData, `schedule_range_preset_${index}`),
      exactTime: getOptionalString(formData, `schedule_exact_time_${index}`),
    });
  }
  return { layout: "slots", recurrence, count: slotCount, slots };
}

function readSchedule(formData: FormData, scheduleIndex: number): BehaviorScheduleFormValues {
  const prefix = `schedule_${scheduleIndex}`;
  const timeEntries: BehaviorTimeEntryFormValues[] = [];
  for (let index = 0; index < MAX_TIME_ENTRIES_PER_SCHEDULE; index += 1) {
    timeEntries.push({
      id: getOptionalString(formData, `${prefix}_time_entry_id_${index}`),
      kind: getOptionalString(formData, `${prefix}_time_entry_kind_${index}`),
      rangePreset: getOptionalString(formData, `${prefix}_time_entry_range_preset_${index}`),
      rangeStart: getOptionalString(formData, `${prefix}_time_entry_range_start_${index}`),
      rangeEnd: getOptionalString(formData, `${prefix}_time_entry_range_end_${index}`),
      exactTime: getOptionalString(formData, `${prefix}_time_entry_exact_time_${index}`),
    });
  }
  return {
    id: getOptionalString(formData, `behavior_schedule_id_${scheduleIndex}`),
    recurrence: readRecurrence(formData, prefix),
    timeEntryCount: getOptionalString(formData, `${prefix}_time_entry_count`),
    timeEntries,
  };
}

function readRecurrence(formData: FormData, prefix: string): BehaviorRecurrenceFormValues {
  const name = (fieldName: string) => (prefix ? `${prefix}_${fieldName}` : fieldName);
  return {
    kind: getOptionalString(formData, name("recurrence_kind")),
    dailyInterval: getOptionalString(formData, name("daily_interval")),
    everyDays: getOptionalString(formData, name("every_days")),
    weeklyInterval: getOptionalString(formData, name("weekly_interval")),
    weeklyDays: getStrings(formData, name("weekly_days")),
    monthlyInterval: getOptionalString(formData, name("monthly_interval")),
    monthlyDay: getOptionalString(formData, name("monthly_day")),
  };
}

/** `routine_name_<slot id>` fields, keyed by the slot id text; the first value wins. */
function readRoutineNames(formData: FormData): Record<string, string> {
  const names: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of formData.entries()) {
    if (!key.startsWith("routine_name_")) continue;
    const slotId = key.slice("routine_name_".length);
    if (slotId in names) continue;
    names[slotId] = typeof value === "string" ? value : "";
  }
  return names;
}

function getStrings(formData: FormData, fieldName: string): string[] {
  return formData.getAll(fieldName).filter((value): value is string => typeof value === "string");
}

function getOptionalString(formData: FormData, fieldName: string): string {
  const value = formData.get(fieldName);
  return typeof value === "string" ? value : "";
}
