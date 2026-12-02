import { BehaviorValidationError, isWeekday, validateBehaviorPlanningFields } from "@cadence/core/services/behavior-values";
import { isBehaviorWhereKind } from "@cadence/core/services/behavior-where";
export { BehaviorValidationError, normalizeRecurrenceRule, recurrenceRuleToJson, recurrenceDefaultsFromRule, defaultRecurrenceDefaults, summarizeRecurrenceRule, normalizeScheduledTime, formatScheduledTimeLabel, formatScheduleSlotLabel, summarizeReminders, formatReminderOffset } from "@cadence/core/services/behavior-values";
import type { RoutineSchedule } from "@cadence/core/types/sub-behavior";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import type { BehaviorPause } from "@cadence/core/resolvers/behavior-run.resolver";
import type { BehaviorRunAction } from "@cadence/core/services/behavior.service";
import { legacyEndDateColumns } from "@cadence/core/services/behavior-run-fields";
import type {
  BehaviorActionState,
  BehaviorFormField,
  CategoryOption,
} from "@/lib/types/behavior";
import type { RecurrenceRule, Weekday } from "@/lib/types/recurrence";
import {
  isValidTime,
  normalizeTime,
  timeRangePresetToSlot,
} from "@/lib/services/schedule";
import {
  TIME_RANGE_PRESETS,
  type BehaviorScheduleInput,
  type ScheduleSlotInput,
  type TimeRangePreset,
} from "@/lib/types/schedule";

export type ParsedBehaviorFormData = BehaviorInput & {
  behaviorId: string;
  scheduleSlots: ScheduleSlotInput[];
};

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

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCHEDULED_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_BEHAVIOR_SCHEDULES = 6;
const MAX_TIME_ENTRIES_PER_SCHEDULE = 8;
const ALLOWED_REMINDER_OFFSETS = new Set([0, 15, 60, 1440, 4320]);
export function parseBehaviorFormData(
  formData: FormData,
  options: ParseBehaviorFormOptions,
): ParsedBehaviorFormData {
  const fieldErrors: Partial<Record<BehaviorFormField, string>> = {};
  const behaviorId = getOptionalString(formData, "behavior_id");
  const title = getOptionalString(formData, "title").trim();
  const description = getOptionalString(formData, "description").trim();
  // Forms without Where (MCP input) keep the earlier rule: location text means A place.
  const whereKind = formData.has("where_kind") ? getOptionalString(formData, "where_kind").trim() || null : undefined;
  const locationText = whereKind === undefined || whereKind === "place"
    ? getOptionalString(formData, "location_text").trim()
    : "";
  const categoryId = getOptionalString(formData, "category_id").trim();
  const duration = getOptionalString(formData, "default_duration_minutes").trim();
  const defaultDurationMinutes = duration ? Number(duration) : null;
  const { endOn, endTime, pause } = parseRunFields(formData);
  try { validateBehaviorPlanningFields({ defaultDurationMinutes, endOn, endTime, pause }); }
  catch (error) {
    if (!(error instanceof BehaviorValidationError)) throw error;
    Object.assign(fieldErrors, error.fieldErrors);
  }

  if (options.mode === "update" && !UUID_PATTERN.test(behaviorId)) {
    fieldErrors.behavior_id = "Choose an existing behavior to edit.";
  }

  if (!title) {
    fieldErrors.title = "Enter a title.";
  } else if (title.length > 160) {
    fieldErrors.title = "Keep the title to 160 characters or fewer.";
  }

  if (description.length > 1000) {
    fieldErrors.description =
      "Keep the description to 1,000 characters or fewer.";
  }
  if (whereKind != null && !isBehaviorWhereKind(whereKind)) {
    fieldErrors.where_kind = "Choose where this happens.";
  } else if (whereKind === "place" && !locationText) {
    fieldErrors.location_text = "Enter the place.";
  } else if (locationText.length > 500 || /[\u0000-\u001f\u007f]/u.test(locationText)) {
    fieldErrors.location_text = "Keep the place to 500 characters and remove control characters.";
  }

  if (categoryId && !UUID_PATTERN.test(categoryId)) {
    fieldErrors.category_id = "Choose one of your categories.";
  } else if (
    categoryId &&
    options.categories &&
    !options.categories.some((category) => category.id === categoryId)
  ) {
    fieldErrors.category_id = "Choose one of your categories.";
  }

  const isOpportunity = parseOpportunityFlag(formData);
  const alongside = options.readAlongside ? parseAlongsideAnswer(formData, fieldErrors) : undefined;
  const { recurrenceRule, schedules, scheduleSlots } =
    parseSchedulesAndLegacyFieldsFromForm(formData, fieldErrors, isOpportunity === true || formData.get("routine_schedule_mode") === "parent");
  const routineSchedule = parseRoutineSchedule(formData, scheduleSlots, fieldErrors);
  const reminderOffsetMinutes = parseReminderOffset(formData, fieldErrors);
  const link = parseSubBehaviorLinkFields(formData, behaviorId);

  if (Object.keys(fieldErrors).length > 0) {
    throw new BehaviorValidationError("Check the highlighted fields.", fieldErrors);
  }
  if ("error" in link) throw new BehaviorValidationError(link.error, {});

  return {
    behaviorId,
    defaultDurationMinutes,
    ...(endOn === undefined ? {} : { endOn, endTime }),
    ...(pause === undefined ? {} : { pause }),
    title,
    description: description || null,
    whereKind: whereKind === undefined ? undefined : isBehaviorWhereKind(whereKind) ? whereKind : null,
    locationText: locationText || null,
    categoryId: categoryId || null,
    recurrenceRule,
    scheduledTime: scheduleSlots[0]?.startTime ?? "09:00",
    schedules,
    scheduleSlots,
    browserReminderEnabled: getCheckboxValue(formData, "browser_reminder"),
    emailReminderEnabled: getCheckboxValue(formData, "email_reminder"),
    reminderOffsetMinutes,
    active:
      options.mode === "create" ? true : getCheckboxValue(formData, "active"),
    ...(isOpportunity === undefined ? {} : { isOpportunity }),
    ...(alongside === undefined ? {} : { alongside }),
    ...(routineSchedule === undefined ? {} : { routineSchedule }),
    ...link,
  };
}

function parseRoutineSchedule(
  form: FormData,
  slots: ScheduleSlotInput[],
  errors: Partial<Record<BehaviorFormField, string>>,
): RoutineSchedule | null | undefined {
  const mode = form.get("routine_schedule_mode");
  if (mode === null) return undefined;
  if (mode === "own") return null;
  if (mode === "parent") {
    const times = slots.map((slot) => ({
      slotId: slot.id ?? "",
      name: getOptionalString(form, `routine_name_${slot.id}`).trim(),
    }));
    if (times.some((time) => !UUID_PATTERN.test(time.slotId) || !time.name) ||
      new Set(times.map((time) => time.slotId)).size !== times.length) {
      errors.schedule = "Give each shared time a name and a separate time entry.";
    }
    return { kind: "parent", times };
  }
  if (mode === "follow") {
    const slotIds = form.getAll("routine_slot_id").map(String);
    if (!slotIds.length || slotIds.some((id) => !UUID_PATTERN.test(id)) || new Set(slotIds).size !== slotIds.length) {
      errors.schedule = "Choose at least one shared time.";
    }
    return { kind: "follow", slotIds };
  }
  errors.schedule = "Choose a schedule for this behavior.";
  return undefined;
}

/**
 * Ticket 358 (D33): "Can be done alongside other things". `yes` and `no` are the
 * person's answer; an empty value is unanswered (null). A form without the field keeps
 * the stored answer (undefined).
 */
function parseAlongsideAnswer(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): boolean | null | undefined {
  if (!formData.has("alongside")) return undefined;
  const value = getOptionalString(formData, "alongside").trim();
  if (value === "yes") return true;
  if (value === "no") return false;
  if (value === "") return null;
  fieldErrors.alongside = "Choose Yes, No or Not answered.";
  return undefined;
}

/**
 * Sub-behavior fields (depth 1). A form without `parent_behavior_id` keeps the stored
 * link; an empty value makes the Behavior standalone. `inherit_parent_schedule` is "true"
 * or "false"; without it a new link inherits. `sub_behavior_sort_order` is optional.
 */
function parseSubBehaviorLinkFields(
  formData: FormData,
  behaviorId: string,
): Pick<ParsedBehaviorFormData, "parentBehaviorId" | "inheritParentSchedule" | "subBehaviorSortOrder"> | { error: string } {
  if (!formData.has("parent_behavior_id")) return {};
  const parentBehaviorId = getOptionalString(formData, "parent_behavior_id").trim() || null;
  if (parentBehaviorId && (!UUID_PATTERN.test(parentBehaviorId) || parentBehaviorId === behaviorId)) {
    return { error: "Choose another Behavior as the parent." };
  }
  const inherit = getOptionalString(formData, "inherit_parent_schedule").trim();
  const sortOrder = getOptionalString(formData, "sub_behavior_sort_order").trim();
  if (sortOrder && !/^\d{1,4}$/u.test(sortOrder)) {
    return { error: "Choose a valid position among the sub-behaviors." };
  }
  return {
    parentBehaviorId,
    ...(parentBehaviorId && inherit ? { inheritParentSchedule: inherit === "true" || inherit === "on" } : {}),
    ...(parentBehaviorId && sortOrder ? { subBehaviorSortOrder: Number(sortOrder) } : {}),
  };
}

/**
 * Behaviors of Opportunity. The form posts a hidden `is_opportunity=false` before the
 * checkbox, so an unticked box reads as false. A form without the field (an older
 * caller) keeps the stored flag.
 */
function parseOpportunityFlag(formData: FormData): boolean | undefined {
  if (!formData.has("is_opportunity")) return undefined;
  return formData.getAll("is_opportunity").some((value) => value === "on" || value === "true");
}

/**
 * The end and pause a form carries. A form without the fields keeps the stored values
 * (undefined). `end_date`, the first day without the Behavior, is the earlier form
 * field: it reads as `end_on` the day before (rule T9).
 */
function parseRunFields(formData: FormData): {
  endOn?: string | null; endTime?: string | null; pause?: BehaviorPause | null;
} {
  const text = (name: string) => getOptionalString(formData, name).trim() || null;
  let endOn: string | null | undefined;
  let endTime: string | null | undefined;
  if (formData.has("end_on")) {
    endOn = text("end_on");
    endTime = endOn ? text("end_time") : null;
  } else if (formData.has("end_date")) {
    const endDate = text("end_date");
    // An invalid date passes through as is so the validator reports it.
    try { endOn = endDate && endDate > "0001-01-01" ? legacyEndDateColumns(endDate).end_on : endDate; }
    catch { endOn = endDate; }
    endTime = null;
  }
  let pause: BehaviorPause | null | undefined;
  if (formData.has("pause_from_on") || formData.has("pause_back_on")) {
    const fromOn = text("pause_from_on");
    const backOn = text("pause_back_on");
    pause = fromOn || backOn ? { fromOn: fromOn ?? "", fromTime: text("pause_from_time"), backOn: backOn ?? "" } : null;
  }
  return { endOn, endTime, pause };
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

function parseSchedulesAndLegacyFieldsFromForm(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
  allowNoSchedule: boolean,
): {
  recurrenceRule: RecurrenceRule;
  schedules: BehaviorScheduleInput[];
  scheduleSlots: ScheduleSlotInput[];
} {
  if (getOptionalString(formData, "behavior_schedule_count")) {
    const schedules = parseBehaviorSchedulesFromForm(formData, fieldErrors, allowNoSchedule);
    const recurrenceRule = schedules[0]?.recurrenceRule ?? {
      frequency: "daily",
      interval: 1,
    };
    const scheduleSlots = schedules.flatMap((schedule) => schedule.timeEntries);

    return {
      recurrenceRule,
      schedules,
      scheduleSlots,
    };
  }

  const recurrenceRule = parseRecurrenceRuleFromForm(formData, fieldErrors);
  const scheduleSlots = parseScheduleSlotsFromForm(formData, fieldErrors);

  return {
    recurrenceRule,
    schedules: [
      {
        id: null,
        recurrenceRule,
        timeEntries: scheduleSlots,
        sortOrder: 0,
      },
    ],
    scheduleSlots,
  };
}

function parseBehaviorSchedulesFromForm(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
  allowNoSchedule: boolean,
): BehaviorScheduleInput[] {
  const rawCount = getOptionalString(formData, "behavior_schedule_count");
  const count = Number(rawCount);

  // An opportunity Behavior may have no schedule; the core service stores no recurrence.
  if (allowNoSchedule && count === 0) return [];

  if (!Number.isInteger(count) || count < 1) {
    fieldErrors.schedule = "Add at least one schedule.";
    return [
      {
        id: null,
        recurrenceRule: { frequency: "daily", interval: 1 },
        timeEntries: [
          {
            id: null,
            kind: "exact",
            preset: null,
            startTime: "09:00",
            endTime: null,
            sortOrder: 0,
          },
        ],
        sortOrder: 0,
      },
    ];
  }

  if (count > MAX_BEHAVIOR_SCHEDULES) {
    fieldErrors.schedule = `Use ${MAX_BEHAVIOR_SCHEDULES} or fewer schedules.`;
  }

  const upperBound = Math.min(count, MAX_BEHAVIOR_SCHEDULES);
  const schedules: BehaviorScheduleInput[] = [];

  for (let index = 0; index < upperBound; index += 1) {
    schedules.push(parseBehaviorScheduleAtIndex(formData, index, fieldErrors));
  }

  if (schedules.every((schedule) => schedule.timeEntries.length === 0)) {
    fieldErrors.schedule = "Add at least one time entry.";
  }

  return schedules;
}

function parseBehaviorScheduleAtIndex(
  formData: FormData,
  index: number,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): BehaviorScheduleInput {
  const id = getOptionalString(formData, `behavior_schedule_id_${index}`).trim();

  if (id && !UUID_PATTERN.test(id)) {
    fieldErrors.schedule = "Choose one of this behavior's schedules.";
  }

  return {
    id: id || null,
    recurrenceRule: parseRecurrenceRuleFromForm(
      formData,
      fieldErrors,
      `schedule_${index}`,
    ),
    timeEntries: parseTimeEntriesForSchedule(formData, index, fieldErrors),
    sortOrder: index,
  };
}

function parseTimeEntriesForSchedule(
  formData: FormData,
  scheduleIndex: number,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): ScheduleSlotInput[] {
  const rawCount = getOptionalString(
    formData,
    `schedule_${scheduleIndex}_time_entry_count`,
  );
  const count = Number(rawCount);

  if (!Number.isInteger(count) || count < 1) {
    fieldErrors.schedule = "Each schedule needs at least one time.";
    return [
      {
        id: null,
        kind: "exact",
        preset: null,
        startTime: "09:00",
        endTime: null,
        sortOrder: 0,
      },
    ];
  }

  if (count > MAX_TIME_ENTRIES_PER_SCHEDULE) {
    fieldErrors.schedule = `Use ${MAX_TIME_ENTRIES_PER_SCHEDULE} or fewer times per schedule.`;
  }

  const upperBound = Math.min(count, MAX_TIME_ENTRIES_PER_SCHEDULE);
  const seenStartTimes = new Set<string>();
  const entries: ScheduleSlotInput[] = [];

  for (let index = 0; index < upperBound; index += 1) {
    const entry = parseTimeEntryAtIndex(
      formData,
      scheduleIndex,
      index,
      fieldErrors,
    );
    const entryKey = entry.startTime;

    if (seenStartTimes.has(entryKey)) {
      fieldErrors.schedule = "Use each start time only once within a schedule.";
    }

    seenStartTimes.add(entryKey);
    entries.push({
      ...entry,
      sortOrder: index,
    });
  }

  return entries;
}

function parseTimeEntryAtIndex(
  formData: FormData,
  scheduleIndex: number,
  index: number,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): ScheduleSlotInput {
  const id = getOptionalString(
    formData,
    `schedule_${scheduleIndex}_time_entry_id_${index}`,
  ).trim();
  const kind = getOptionalString(
    formData,
    `schedule_${scheduleIndex}_time_entry_kind_${index}`,
  );

  if (id && !UUID_PATTERN.test(id)) {
    fieldErrors.schedule = "Choose one of this schedule's time entries.";
  }

  if (kind === "range") {
    const preset = getOptionalString(
      formData,
      `schedule_${scheduleIndex}_time_entry_range_preset_${index}`,
    );

    if (isTimeRangePreset(preset)) {
      return timeRangePresetToSlot({
        id: id || null,
        preset,
        sortOrder: index,
      });
    }

    const startTime = getOptionalString(
      formData,
      `schedule_${scheduleIndex}_time_entry_range_start_${index}`,
    ).trim();
    const endTime = getOptionalString(
      formData,
      `schedule_${scheduleIndex}_time_entry_range_end_${index}`,
    ).trim();

    if (
      !SCHEDULED_TIME_PATTERN.test(startTime) ||
      !isValidTime(startTime) ||
      !SCHEDULED_TIME_PATTERN.test(endTime) ||
      !isValidTime(endTime)
    ) {
      fieldErrors.schedule = "Choose a valid time range.";
      return {
        id: id || null,
        kind: "range",
        preset: null,
        startTime: "09:00",
        endTime: "09:30",
        sortOrder: index,
      };
    }

    if (normalizeTime(startTime) === normalizeTime(endTime)) {
      fieldErrors.schedule = "Use a range with different start and end times.";
    }

    return {
      id: id || null,
      kind: "range",
      preset: null,
      startTime: normalizeTime(startTime),
      endTime: normalizeTime(endTime),
      sortOrder: index,
    };
  }

  if (kind !== "exact") {
    fieldErrors.schedule = "Choose exact time or time range.";
  }

  const startTime = getOptionalString(
    formData,
    `schedule_${scheduleIndex}_time_entry_exact_time_${index}`,
  ).trim();

  if (!SCHEDULED_TIME_PATTERN.test(startTime) || !isValidTime(startTime)) {
    fieldErrors.schedule = "Choose a scheduled time.";
    return {
      id: id || null,
      kind: "exact",
      preset: null,
      startTime: "09:00",
      endTime: null,
      sortOrder: index,
    };
  }

  return {
    id: id || null,
    kind: "exact",
    preset: null,
    startTime: normalizeTime(startTime),
    endTime: null,
    sortOrder: index,
  };
}

function parseRecurrenceRuleFromForm(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
  prefix = "",
): RecurrenceRule {
  const kind = getOptionalString(formData, recurrenceFieldName(prefix, "recurrence_kind"));

  switch (kind) {
    case "daily":
      return {
        frequency: "daily",
        interval: parsePositiveIntegerField(
          formData,
          recurrenceFieldName(prefix, "daily_interval"),
          "recurrence",
          fieldErrors,
        ),
      };

    case "every_days":
      return {
        frequency: "interval_days",
        intervalDays: parsePositiveIntegerField(
          formData,
          recurrenceFieldName(prefix, "every_days"),
          "recurrence",
          fieldErrors,
        ),
      };

    case "weekly":
      return {
        frequency: "weekly",
        interval: parsePositiveIntegerField(
          formData,
          recurrenceFieldName(prefix, "weekly_interval"),
          "recurrence",
          fieldErrors,
        ),
        daysOfWeek: parseWeekdays(formData, fieldErrors, prefix),
      };

    case "monthly":
      return {
        frequency: "monthly",
        interval: parsePositiveIntegerField(
          formData,
          recurrenceFieldName(prefix, "monthly_interval"),
          "recurrence",
          fieldErrors,
        ),
        dayOfMonth: parseIntegerFieldInRange(
          formData,
          recurrenceFieldName(prefix, "monthly_day"),
          1,
          31,
          "recurrence",
          fieldErrors,
        ),
      };

    default:
      fieldErrors.recurrence = "Choose a recurrence.";
      return { frequency: "daily", interval: 1 };
  }
}

function recurrenceFieldName(prefix: string, fieldName: string): string {
  return prefix ? `${prefix}_${fieldName}` : fieldName;
}

function parseWeekdays(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
  prefix = "",
): Weekday[] {
  const weekdays = formData
    .getAll(recurrenceFieldName(prefix, "weekly_days"))
    .filter((value): value is string => typeof value === "string")
    .filter(isWeekday);

  if (weekdays.length === 0) {
    fieldErrors.recurrence = "Choose at least one weekday.";
  }

  return weekdays;
}

function parseReminderOffset(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): number {
  const value = parseIntegerFieldInRange(
    formData,
    "reminder_offset",
    0,
    4320,
    "reminders",
    fieldErrors,
  );

  if (!ALLOWED_REMINDER_OFFSETS.has(value)) {
    fieldErrors.reminders = "Choose a reminder offset.";
  }

  return value;
}

function parseScheduleSlotsFromForm(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): ScheduleSlotInput[] {
  const rawCount = getOptionalString(formData, "schedule_slot_count");

  if (!rawCount) {
    return [parseLegacyScheduledTimeSlot(formData, fieldErrors)];
  }

  const count = Number(rawCount);

  if (!Number.isInteger(count) || count < 1) {
    fieldErrors.schedule = "Add at least one scheduled time or range.";
    return [
      {
        id: null,
        kind: "exact",
        preset: null,
        startTime: "09:00",
        endTime: null,
        sortOrder: 0,
      },
    ];
  }

  if (count > MAX_TIME_ENTRIES_PER_SCHEDULE) {
    fieldErrors.schedule = `Use ${MAX_TIME_ENTRIES_PER_SCHEDULE} or fewer scheduled times or ranges.`;
  }

  const slots: ScheduleSlotInput[] = [];
  const seenStartTimes = new Set<string>();
  const upperBound = Math.min(count, MAX_TIME_ENTRIES_PER_SCHEDULE);

  for (let index = 0; index < upperBound; index += 1) {
    const slot = parseScheduleSlotAtIndex(formData, index, fieldErrors);

    if (seenStartTimes.has(slot.startTime)) {
      fieldErrors.schedule = "Use each scheduled start time only once.";
    }

    seenStartTimes.add(slot.startTime);
    slots.push({
      ...slot,
      sortOrder: index,
    });
  }

  if (slots.length === 0) {
    fieldErrors.schedule = "Add at least one scheduled time or range.";
  }

  return slots;
}

function parseLegacyScheduledTimeSlot(
  formData: FormData,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): ScheduleSlotInput {
  const scheduledTime = getOptionalString(formData, "scheduled_time").trim();

  if (!SCHEDULED_TIME_PATTERN.test(scheduledTime) || !isValidTime(scheduledTime)) {
    fieldErrors.schedule = "Choose a scheduled time.";
    return {
      id: null,
      kind: "exact",
      preset: null,
      startTime: "09:00",
      endTime: null,
      sortOrder: 0,
    };
  }

  return {
    id: null,
    kind: "exact",
    preset: null,
    startTime: normalizeTime(scheduledTime),
    endTime: null,
    sortOrder: 0,
  };
}

function parseScheduleSlotAtIndex(
  formData: FormData,
  index: number,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): ScheduleSlotInput {
  const id = getOptionalString(formData, `schedule_slot_id_${index}`).trim();
  const kind = getOptionalString(formData, `schedule_kind_${index}`);

  if (id && !UUID_PATTERN.test(id)) {
    fieldErrors.schedule = "Choose one of this behavior's schedule rows.";
  }

  if (kind === "range") {
    const preset = getOptionalString(formData, `schedule_range_preset_${index}`);

    if (isTimeRangePreset(preset)) {
      return timeRangePresetToSlot({
        id: id || null,
        preset,
        sortOrder: index,
      });
    }

    fieldErrors.schedule = "Choose a time range.";
    return timeRangePresetToSlot({
      id: id || null,
      preset: "morning",
      sortOrder: index,
    });
  }

  if (kind !== "exact") {
    fieldErrors.schedule = "Choose exact time or time range.";
  }

  const startTime = getOptionalString(
    formData,
    `schedule_exact_time_${index}`,
  ).trim();

  if (!SCHEDULED_TIME_PATTERN.test(startTime) || !isValidTime(startTime)) {
    fieldErrors.schedule = "Choose a scheduled time.";
    return {
      id: id || null,
      kind: "exact",
      preset: null,
      startTime: "09:00",
      endTime: null,
      sortOrder: index,
    };
  }

  return {
    id: id || null,
    kind: "exact",
    preset: null,
    startTime: normalizeTime(startTime),
    endTime: null,
    sortOrder: index,
  };
}

function parsePositiveIntegerField(
  formData: FormData,
  fieldName: string,
  errorField: BehaviorFormField,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): number {
  return parseIntegerFieldInRange(
    formData,
    fieldName,
    1,
    999,
    errorField,
    fieldErrors,
  );
}

function parseIntegerFieldInRange(
  formData: FormData,
  fieldName: string,
  minimum: number,
  maximum: number,
  errorField: BehaviorFormField,
  fieldErrors: Partial<Record<BehaviorFormField, string>>,
): number {
  const value = Number(getOptionalString(formData, fieldName));

  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    fieldErrors[errorField] =
      `Enter a whole number from ${minimum} to ${maximum}.`;
    return minimum;
  }

  return value;
}

function isTimeRangePreset(value: string): value is TimeRangePreset {
  return value in TIME_RANGE_PRESETS;
}

function getOptionalString(formData: FormData, fieldName: string): string {
  const value = formData.get(fieldName);

  return typeof value === "string" ? value : "";
}

function getCheckboxValue(formData: FormData, fieldName: string): boolean {
  const value = formData.get(fieldName);

  return value === "on" || value === "true";
}
