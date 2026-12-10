/**
 * Ticket 398: the Behavior form's rules and limits, shared by the web, Cadence for Mac
 * and a future iPhone client. The input is what a form yields once read: raw strings
 * exactly as typed, `undefined` where the form has no such field. Nothing here reads a
 * form, the DOM or the clock; `lib/services/behavior-form.ts` reads a FormData into
 * {@link BehaviorFormValues} and calls {@link validateBehaviorForm}.
 */
import { BehaviorValidationError, isWeekday, validateBehaviorPlanningFields } from "./behavior-values";
import { isBehaviorWhereKind } from "./behavior-where";
import { legacyEndDateColumns } from "./behavior-run-fields";
import { isValidTime, normalizeTime, timeRangePresetToSlot } from "./schedule";
import type { BehaviorInput } from "../behavior-store";
import type { BehaviorPause } from "../resolvers/behavior-run.resolver";
import type { BehaviorFormField } from "../types/behavior";
import type { RecurrenceRule, Weekday } from "../types/recurrence";
import {
  TIME_RANGE_PRESETS,
  type BehaviorScheduleInput,
  type ScheduleSlotInput,
  type TimeRangePreset,
} from "../types/schedule";
import type { RoutineSchedule } from "../types/sub-behavior";

/** Longest title, in UTF-16 code units after trimming. */
export const BEHAVIOR_TITLE_MAX_LENGTH = 160;
/** Longest description, in UTF-16 code units after trimming. */
export const BEHAVIOR_DESCRIPTION_MAX_LENGTH = 1000;
/** Longest place text, in UTF-16 code units after trimming. */
export const BEHAVIOR_LOCATION_TEXT_MAX_LENGTH = 500;
/** Most schedules one Behavior carries. */
export const MAX_BEHAVIOR_SCHEDULES = 6;
/** Most time entries one schedule carries (also the most rows in the one-schedule form). */
export const MAX_TIME_ENTRIES_PER_SCHEDULE = 8;
/** Smallest and largest repeat interval (every N days, weeks or months). */
export const BEHAVIOR_RECURRENCE_INTERVAL_MIN = 1;
export const BEHAVIOR_RECURRENCE_INTERVAL_MAX = 999;
/** Day of the month a monthly recurrence may name. */
export const BEHAVIOR_MONTHLY_DAY_MIN = 1;
export const BEHAVIOR_MONTHLY_DAY_MAX = 31;
/** Reminder offsets a person may choose, in minutes before the Occurrence. */
export const BEHAVIOR_REMINDER_OFFSETS_MINUTES = [0, 15, 60, 1440, 4320] as const;
export const BEHAVIOR_REMINDER_OFFSET_MIN = 0;
export const BEHAVIOR_REMINDER_OFFSET_MAX = 4320;
/** A sub-behavior position is one to four digits. */
export const SUB_BEHAVIOR_SORT_ORDER_PATTERN = /^\d{1,4}$/u;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCHEDULED_TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;
const CONTROL_CHARACTER_PATTERN = /[\u0000-\u001f\u007f]/u;
const ALLOWED_REMINDER_OFFSETS: ReadonlySet<number> = new Set(BEHAVIOR_REMINDER_OFFSETS_MINUTES);

export type BehaviorFormFieldErrors = Partial<Record<BehaviorFormField, string>>;

/** One recurrence as the form carries it: every field raw, "" when absent. */
export type BehaviorRecurrenceFormValues = {
  kind: string;
  dailyInterval: string;
  everyDays: string;
  weeklyInterval: string;
  weeklyDays: readonly string[];
  monthlyInterval: string;
  monthlyDay: string;
};

/** A time entry of the multi-schedule form. */
export type BehaviorTimeEntryFormValues = {
  id: string;
  kind: string;
  rangePreset: string;
  rangeStart: string;
  rangeEnd: string;
  exactTime: string;
};

/** A row of the one-schedule form (`schedule_slot_count`). */
export type BehaviorScheduleSlotFormValues = {
  id: string;
  kind: string;
  rangePreset: string;
  exactTime: string;
};

export type BehaviorScheduleFormValues = {
  id: string;
  recurrence: BehaviorRecurrenceFormValues;
  /** Raw `schedule_<n>_time_entry_count`. */
  timeEntryCount: string;
  /** Entries by index; a missing index reads as empty fields. */
  timeEntries: readonly BehaviorTimeEntryFormValues[];
};

/**
 * Which schedule layout the form posts. `schedules` is the current form
 * (`behavior_schedule_count`), `slots` the one-schedule form (`schedule_slot_count`),
 * `legacy` a single `scheduled_time`.
 */
export type BehaviorScheduleLayoutFormValues =
  | {
    layout: "schedules";
    /** Raw `behavior_schedule_count`, never "". */
    count: string;
    /** Schedules by index; a missing index reads as empty fields. */
    schedules: readonly BehaviorScheduleFormValues[];
  }
  | {
    layout: "slots";
    recurrence: BehaviorRecurrenceFormValues;
    /** Raw `schedule_slot_count`, never "". */
    count: string;
    slots: readonly BehaviorScheduleSlotFormValues[];
  }
  | {
    layout: "legacy";
    recurrence: BehaviorRecurrenceFormValues;
    scheduledTime: string;
  };

/**
 * The Behavior form once read. Strings are raw and untrimmed; an optional field is
 * `undefined` when the form does not carry it, which keeps the stored value.
 */
export type BehaviorFormValues = {
  behaviorId: string;
  title: string;
  description: string;
  /** `where_kind`; undefined when absent (location text then means A place). */
  whereKind?: string;
  locationText: string;
  categoryId: string;
  defaultDurationMinutes: string;
  /** `end_on`; undefined when absent. */
  endOn?: string;
  endTime: string;
  /** Earlier `end_date` field, the first day without the Behavior; read only without `end_on`. */
  endDate?: string;
  /** `pause_from_on` and `pause_back_on`; undefined when absent. */
  pauseFromOn?: string;
  pauseBackOn?: string;
  pauseFromTime: string;
  /** Every `is_opportunity` value; undefined when absent. */
  isOpportunity?: readonly string[];
  /** `alongside`; undefined when absent. */
  alongside?: string;
  schedule: BehaviorScheduleLayoutFormValues;
  /** `routine_schedule_mode`; undefined when absent. */
  routineScheduleMode?: string;
  /** `routine_name_<slot id>` values keyed by the slot id text. */
  routineNames: Readonly<Record<string, string>>;
  /** Every `routine_slot_id` value. */
  routineSlotIds: readonly string[];
  reminderOffset: string;
  browserReminder: string;
  emailReminder: string;
  active: string;
  /** `parent_behavior_id`; undefined when absent. */
  parentBehaviorId?: string;
  inheritParentSchedule: string;
  subBehaviorSortOrder: string;
};

export type BehaviorFormValidationOptions = {
  mode: "create" | "update";
  /** The person's categories; a chosen category must be one of them. */
  categories?: ReadonlyArray<{ id: string }>;
  /** Read `alongside` (Ticket 358, D33). Without it the field is ignored. */
  readAlongside?: boolean;
};

export type ValidatedBehaviorForm = BehaviorInput & {
  behaviorId: string;
  scheduleSlots: ScheduleSlotInput[];
};

export type BehaviorFormValidationResult =
  | { ok: true; value: ValidatedBehaviorForm }
  | { ok: false; message: string; fieldErrors: BehaviorFormFieldErrors };

export const BEHAVIOR_FORM_INVALID_MESSAGE = "Check the highlighted fields.";

/** Every rule of the Behavior form. Pure: the same values always give the same result. */
export function validateBehaviorForm(
  values: BehaviorFormValues,
  options: BehaviorFormValidationOptions,
): BehaviorFormValidationResult {
  const fieldErrors: BehaviorFormFieldErrors = {};
  const behaviorId = values.behaviorId;
  const title = values.title.trim();
  const description = values.description.trim();
  // Forms without Where (MCP input) keep the earlier rule: location text means A place.
  const whereKind = values.whereKind === undefined ? undefined : values.whereKind.trim() || null;
  const locationText = whereKind === undefined || whereKind === "place" ? values.locationText.trim() : "";
  const categoryId = values.categoryId.trim();
  const duration = values.defaultDurationMinutes.trim();
  const defaultDurationMinutes = duration ? Number(duration) : null;
  const { endOn, endTime, pause } = resolveRunFields(values);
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
  } else if (title.length > BEHAVIOR_TITLE_MAX_LENGTH) {
    fieldErrors.title = `Keep the title to ${BEHAVIOR_TITLE_MAX_LENGTH} characters or fewer.`;
  }

  if (description.length > BEHAVIOR_DESCRIPTION_MAX_LENGTH) {
    fieldErrors.description = "Keep the description to 1,000 characters or fewer.";
  }
  if (whereKind != null && !isBehaviorWhereKind(whereKind)) {
    fieldErrors.where_kind = "Choose where this happens.";
  } else if (whereKind === "place" && !locationText) {
    fieldErrors.location_text = "Enter the place.";
  } else if (locationText.length > BEHAVIOR_LOCATION_TEXT_MAX_LENGTH || CONTROL_CHARACTER_PATTERN.test(locationText)) {
    fieldErrors.location_text = `Keep the place to ${BEHAVIOR_LOCATION_TEXT_MAX_LENGTH} characters and remove control characters.`;
  }

  if (categoryId && !UUID_PATTERN.test(categoryId)) {
    fieldErrors.category_id = "Choose one of your categories.";
  } else if (categoryId && options.categories && !options.categories.some((category) => category.id === categoryId)) {
    fieldErrors.category_id = "Choose one of your categories.";
  }

  const isOpportunity = values.isOpportunity === undefined
    ? undefined
    : values.isOpportunity.some((value) => value === "on" || value === "true");
  const alongside = options.readAlongside ? resolveAlongsideAnswer(values.alongside, fieldErrors) : undefined;
  const { recurrenceRule, schedules, scheduleSlots } = resolveSchedules(
    values.schedule,
    fieldErrors,
    isOpportunity === true || values.routineScheduleMode === "parent",
  );
  const routineSchedule = resolveRoutineSchedule(values, scheduleSlots, fieldErrors);
  const reminderOffsetMinutes = resolveReminderOffset(values.reminderOffset, fieldErrors);
  const link = resolveSubBehaviorLink(values, behaviorId);

  if (Object.keys(fieldErrors).length > 0) {
    return { ok: false, message: BEHAVIOR_FORM_INVALID_MESSAGE, fieldErrors };
  }
  if ("error" in link) return { ok: false, message: link.error, fieldErrors: {} };

  return {
    ok: true,
    value: {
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
      browserReminderEnabled: isChecked(values.browserReminder),
      emailReminderEnabled: isChecked(values.emailReminder),
      reminderOffsetMinutes,
      active: options.mode === "create" ? true : isChecked(values.active),
      ...(isOpportunity === undefined ? {} : { isOpportunity }),
      ...(alongside === undefined ? {} : { alongside }),
      ...(routineSchedule === undefined ? {} : { routineSchedule }),
      ...link,
    },
  };
}

/** A checkbox reads as ticked for "on" or "true". */
function isChecked(value: string): boolean {
  return value === "on" || value === "true";
}

function resolveRoutineSchedule(
  values: BehaviorFormValues,
  slots: ScheduleSlotInput[],
  errors: BehaviorFormFieldErrors,
): RoutineSchedule | null | undefined {
  const mode = values.routineScheduleMode;
  if (mode === undefined) return undefined;
  if (mode === "own") return null;
  if (mode === "parent") {
    const times = slots.map((slot) => ({
      slotId: slot.id ?? "",
      name: ownValue(values.routineNames, `${slot.id}`).trim(),
    }));
    if (times.some((time) => !UUID_PATTERN.test(time.slotId) || !time.name) ||
      new Set(times.map((time) => time.slotId)).size !== times.length) {
      errors.schedule = "Give each shared time a name and a separate time entry.";
    }
    return { kind: "parent", times };
  }
  if (mode === "follow") {
    const slotIds = [...values.routineSlotIds];
    if (!slotIds.length || slotIds.some((id) => !UUID_PATTERN.test(id)) || new Set(slotIds).size !== slotIds.length) {
      errors.schedule = "Choose at least one shared time.";
    }
    return { kind: "follow", slotIds };
  }
  errors.schedule = "Choose a schedule for this behavior.";
  return undefined;
}

function ownValue(record: Readonly<Record<string, string>>, key: string): string {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] ?? "" : "";
}

/**
 * Ticket 358 (D33): "Can be done alongside other things". `yes` and `no` are the
 * person's answer; an empty value is unanswered (null). A form without the field keeps
 * the stored answer (undefined).
 */
function resolveAlongsideAnswer(
  raw: string | undefined,
  fieldErrors: BehaviorFormFieldErrors,
): boolean | null | undefined {
  if (raw === undefined) return undefined;
  const value = raw.trim();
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
function resolveSubBehaviorLink(
  values: BehaviorFormValues,
  behaviorId: string,
): Pick<ValidatedBehaviorForm, "parentBehaviorId" | "inheritParentSchedule" | "subBehaviorSortOrder"> | { error: string } {
  if (values.parentBehaviorId === undefined) return {};
  const parentBehaviorId = values.parentBehaviorId.trim() || null;
  if (parentBehaviorId && (!UUID_PATTERN.test(parentBehaviorId) || parentBehaviorId === behaviorId)) {
    return { error: "Choose another Behavior as the parent." };
  }
  const inherit = values.inheritParentSchedule.trim();
  const sortOrder = values.subBehaviorSortOrder.trim();
  if (sortOrder && !SUB_BEHAVIOR_SORT_ORDER_PATTERN.test(sortOrder)) {
    return { error: "Choose a valid position among the sub-behaviors." };
  }
  return {
    parentBehaviorId,
    ...(parentBehaviorId && inherit ? { inheritParentSchedule: inherit === "true" || inherit === "on" } : {}),
    ...(parentBehaviorId && sortOrder ? { subBehaviorSortOrder: Number(sortOrder) } : {}),
  };
}

/**
 * The end and pause a form carries. A form without the fields keeps the stored values
 * (undefined). `end_date`, the first day without the Behavior, is the earlier form
 * field: it reads as `end_on` the day before (rule T9).
 */
function resolveRunFields(values: BehaviorFormValues): {
  endOn?: string | null; endTime?: string | null; pause?: BehaviorPause | null;
} {
  const text = (value: string | undefined) => (value ?? "").trim() || null;
  let endOn: string | null | undefined;
  let endTime: string | null | undefined;
  if (values.endOn !== undefined) {
    endOn = text(values.endOn);
    endTime = endOn ? text(values.endTime) : null;
  } else if (values.endDate !== undefined) {
    const endDate = text(values.endDate);
    // An invalid date passes through as is so the validator reports it.
    try { endOn = endDate && endDate > "0001-01-01" ? legacyEndDateColumns(endDate).end_on : endDate; }
    catch { endOn = endDate; }
    endTime = null;
  }
  let pause: BehaviorPause | null | undefined;
  if (values.pauseFromOn !== undefined || values.pauseBackOn !== undefined) {
    const fromOn = text(values.pauseFromOn);
    const backOn = text(values.pauseBackOn);
    pause = fromOn || backOn ? { fromOn: fromOn ?? "", fromTime: text(values.pauseFromTime), backOn: backOn ?? "" } : null;
  }
  return { endOn, endTime, pause };
}

function defaultExactSlot(id: string | null, sortOrder: number): ScheduleSlotInput {
  return { id, kind: "exact", preset: null, startTime: "09:00", endTime: null, sortOrder };
}

function resolveSchedules(
  schedule: BehaviorScheduleLayoutFormValues,
  fieldErrors: BehaviorFormFieldErrors,
  allowNoSchedule: boolean,
): {
  recurrenceRule: RecurrenceRule;
  schedules: BehaviorScheduleInput[];
  scheduleSlots: ScheduleSlotInput[];
} {
  if (schedule.layout === "schedules") {
    const schedules = resolveBehaviorSchedules(schedule, fieldErrors, allowNoSchedule);
    const recurrenceRule = schedules[0]?.recurrenceRule ?? { frequency: "daily", interval: 1 };
    const scheduleSlots = schedules.flatMap((item) => item.timeEntries);
    return { recurrenceRule, schedules, scheduleSlots };
  }

  const recurrenceRule = resolveRecurrenceRule(schedule.recurrence, fieldErrors);
  const scheduleSlots = schedule.layout === "slots"
    ? resolveScheduleSlots(schedule, fieldErrors)
    : [resolveLegacyScheduledTimeSlot(schedule.scheduledTime, fieldErrors)];

  return {
    recurrenceRule,
    schedules: [{ id: null, recurrenceRule, timeEntries: scheduleSlots, sortOrder: 0 }],
    scheduleSlots,
  };
}

const EMPTY_RECURRENCE: BehaviorRecurrenceFormValues = {
  kind: "", dailyInterval: "", everyDays: "", weeklyInterval: "", weeklyDays: [], monthlyInterval: "", monthlyDay: "",
};
const EMPTY_SCHEDULE: BehaviorScheduleFormValues = {
  id: "", recurrence: EMPTY_RECURRENCE, timeEntryCount: "", timeEntries: [],
};
const EMPTY_TIME_ENTRY: BehaviorTimeEntryFormValues = {
  id: "", kind: "", rangePreset: "", rangeStart: "", rangeEnd: "", exactTime: "",
};
const EMPTY_SCHEDULE_SLOT: BehaviorScheduleSlotFormValues = { id: "", kind: "", rangePreset: "", exactTime: "" };

function resolveBehaviorSchedules(
  schedule: Extract<BehaviorScheduleLayoutFormValues, { layout: "schedules" }>,
  fieldErrors: BehaviorFormFieldErrors,
  allowNoSchedule: boolean,
): BehaviorScheduleInput[] {
  const count = Number(schedule.count);

  // An opportunity Behavior may have no schedule; the core service stores no recurrence.
  if (allowNoSchedule && count === 0) return [];

  if (!Number.isInteger(count) || count < 1) {
    fieldErrors.schedule = "Add at least one schedule.";
    return [{ id: null, recurrenceRule: { frequency: "daily", interval: 1 }, timeEntries: [defaultExactSlot(null, 0)], sortOrder: 0 }];
  }

  if (count > MAX_BEHAVIOR_SCHEDULES) {
    fieldErrors.schedule = `Use ${MAX_BEHAVIOR_SCHEDULES} or fewer schedules.`;
  }

  const upperBound = Math.min(count, MAX_BEHAVIOR_SCHEDULES);
  const schedules: BehaviorScheduleInput[] = [];
  for (let index = 0; index < upperBound; index += 1) {
    schedules.push(resolveBehaviorScheduleAt(schedule.schedules[index] ?? EMPTY_SCHEDULE, index, fieldErrors));
  }

  if (schedules.every((item) => item.timeEntries.length === 0)) {
    fieldErrors.schedule = "Add at least one time entry.";
  }

  return schedules;
}

function resolveBehaviorScheduleAt(
  values: BehaviorScheduleFormValues,
  index: number,
  fieldErrors: BehaviorFormFieldErrors,
): BehaviorScheduleInput {
  const id = values.id.trim();
  if (id && !UUID_PATTERN.test(id)) {
    fieldErrors.schedule = "Choose one of this behavior's schedules.";
  }
  return {
    id: id || null,
    recurrenceRule: resolveRecurrenceRule(values.recurrence, fieldErrors),
    timeEntries: resolveTimeEntries(values, fieldErrors),
    sortOrder: index,
  };
}

function resolveTimeEntries(
  values: BehaviorScheduleFormValues,
  fieldErrors: BehaviorFormFieldErrors,
): ScheduleSlotInput[] {
  const count = Number(values.timeEntryCount);

  if (!Number.isInteger(count) || count < 1) {
    fieldErrors.schedule = "Each schedule needs at least one time.";
    return [defaultExactSlot(null, 0)];
  }

  if (count > MAX_TIME_ENTRIES_PER_SCHEDULE) {
    fieldErrors.schedule = `Use ${MAX_TIME_ENTRIES_PER_SCHEDULE} or fewer times per schedule.`;
  }

  const upperBound = Math.min(count, MAX_TIME_ENTRIES_PER_SCHEDULE);
  const seenStartTimes = new Set<string>();
  const entries: ScheduleSlotInput[] = [];
  for (let index = 0; index < upperBound; index += 1) {
    const entry = resolveTimeEntryAt(values.timeEntries[index] ?? EMPTY_TIME_ENTRY, index, fieldErrors);
    if (seenStartTimes.has(entry.startTime)) {
      fieldErrors.schedule = "Use each start time only once within a schedule.";
    }
    seenStartTimes.add(entry.startTime);
    entries.push({ ...entry, sortOrder: index });
  }
  return entries;
}

function isScheduledTime(value: string): boolean {
  return SCHEDULED_TIME_PATTERN.test(value) && isValidTime(value);
}

function resolveTimeEntryAt(
  values: BehaviorTimeEntryFormValues,
  index: number,
  fieldErrors: BehaviorFormFieldErrors,
): ScheduleSlotInput {
  const id = values.id.trim();
  const kind = values.kind;

  if (id && !UUID_PATTERN.test(id)) {
    fieldErrors.schedule = "Choose one of this schedule's time entries.";
  }

  if (kind === "range") {
    const preset = values.rangePreset;
    if (isTimeRangePreset(preset)) {
      return timeRangePresetToSlot({ id: id || null, preset, sortOrder: index });
    }

    const startTime = values.rangeStart.trim();
    const endTime = values.rangeEnd.trim();
    if (!isScheduledTime(startTime) || !isScheduledTime(endTime)) {
      fieldErrors.schedule = "Choose a valid time range.";
      return { id: id || null, kind: "range", preset: null, startTime: "09:00", endTime: "09:30", sortOrder: index };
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

  const startTime = values.exactTime.trim();
  if (!isScheduledTime(startTime)) {
    fieldErrors.schedule = "Choose a scheduled time.";
    return defaultExactSlot(id || null, index);
  }

  return { id: id || null, kind: "exact", preset: null, startTime: normalizeTime(startTime), endTime: null, sortOrder: index };
}

function resolveRecurrenceRule(
  values: BehaviorRecurrenceFormValues,
  fieldErrors: BehaviorFormFieldErrors,
): RecurrenceRule {
  switch (values.kind) {
    case "daily":
      return { frequency: "daily", interval: resolveInterval(values.dailyInterval, fieldErrors) };

    case "every_days":
      return { frequency: "interval_days", intervalDays: resolveInterval(values.everyDays, fieldErrors) };

    case "weekly":
      return {
        frequency: "weekly",
        interval: resolveInterval(values.weeklyInterval, fieldErrors),
        daysOfWeek: resolveWeekdays(values.weeklyDays, fieldErrors),
      };

    case "monthly":
      return {
        frequency: "monthly",
        interval: resolveInterval(values.monthlyInterval, fieldErrors),
        dayOfMonth: resolveIntegerInRange(
          values.monthlyDay,
          BEHAVIOR_MONTHLY_DAY_MIN,
          BEHAVIOR_MONTHLY_DAY_MAX,
          "recurrence",
          fieldErrors,
        ),
      };

    default:
      fieldErrors.recurrence = "Choose a recurrence.";
      return { frequency: "daily", interval: 1 };
  }
}

function resolveWeekdays(values: readonly string[], fieldErrors: BehaviorFormFieldErrors): Weekday[] {
  const weekdays = values.filter(isWeekday);
  if (weekdays.length === 0) {
    fieldErrors.recurrence = "Choose at least one weekday.";
  }
  return weekdays;
}

function resolveReminderOffset(raw: string, fieldErrors: BehaviorFormFieldErrors): number {
  const value = resolveIntegerInRange(
    raw,
    BEHAVIOR_REMINDER_OFFSET_MIN,
    BEHAVIOR_REMINDER_OFFSET_MAX,
    "reminders",
    fieldErrors,
  );
  if (!ALLOWED_REMINDER_OFFSETS.has(value)) {
    fieldErrors.reminders = "Choose a reminder offset.";
  }
  return value;
}

function resolveScheduleSlots(
  schedule: Extract<BehaviorScheduleLayoutFormValues, { layout: "slots" }>,
  fieldErrors: BehaviorFormFieldErrors,
): ScheduleSlotInput[] {
  const count = Number(schedule.count);

  if (!Number.isInteger(count) || count < 1) {
    fieldErrors.schedule = "Add at least one scheduled time or range.";
    return [defaultExactSlot(null, 0)];
  }

  if (count > MAX_TIME_ENTRIES_PER_SCHEDULE) {
    fieldErrors.schedule = `Use ${MAX_TIME_ENTRIES_PER_SCHEDULE} or fewer scheduled times or ranges.`;
  }

  const slots: ScheduleSlotInput[] = [];
  const seenStartTimes = new Set<string>();
  const upperBound = Math.min(count, MAX_TIME_ENTRIES_PER_SCHEDULE);
  for (let index = 0; index < upperBound; index += 1) {
    const slot = resolveScheduleSlotAt(schedule.slots[index] ?? EMPTY_SCHEDULE_SLOT, index, fieldErrors);
    if (seenStartTimes.has(slot.startTime)) {
      fieldErrors.schedule = "Use each scheduled start time only once.";
    }
    seenStartTimes.add(slot.startTime);
    slots.push({ ...slot, sortOrder: index });
  }

  if (slots.length === 0) {
    fieldErrors.schedule = "Add at least one scheduled time or range.";
  }

  return slots;
}

function resolveLegacyScheduledTimeSlot(raw: string, fieldErrors: BehaviorFormFieldErrors): ScheduleSlotInput {
  const scheduledTime = raw.trim();
  if (!isScheduledTime(scheduledTime)) {
    fieldErrors.schedule = "Choose a scheduled time.";
    return defaultExactSlot(null, 0);
  }
  return { id: null, kind: "exact", preset: null, startTime: normalizeTime(scheduledTime), endTime: null, sortOrder: 0 };
}

function resolveScheduleSlotAt(
  values: BehaviorScheduleSlotFormValues,
  index: number,
  fieldErrors: BehaviorFormFieldErrors,
): ScheduleSlotInput {
  const id = values.id.trim();
  const kind = values.kind;

  if (id && !UUID_PATTERN.test(id)) {
    fieldErrors.schedule = "Choose one of this behavior's schedule rows.";
  }

  if (kind === "range") {
    const preset = values.rangePreset;
    if (isTimeRangePreset(preset)) {
      return timeRangePresetToSlot({ id: id || null, preset, sortOrder: index });
    }
    fieldErrors.schedule = "Choose a time range.";
    return timeRangePresetToSlot({ id: id || null, preset: "morning", sortOrder: index });
  }

  if (kind !== "exact") {
    fieldErrors.schedule = "Choose exact time or time range.";
  }

  const startTime = values.exactTime.trim();
  if (!isScheduledTime(startTime)) {
    fieldErrors.schedule = "Choose a scheduled time.";
    return defaultExactSlot(id || null, index);
  }

  return { id: id || null, kind: "exact", preset: null, startTime: normalizeTime(startTime), endTime: null, sortOrder: index };
}

function resolveInterval(raw: string, fieldErrors: BehaviorFormFieldErrors): number {
  return resolveIntegerInRange(
    raw,
    BEHAVIOR_RECURRENCE_INTERVAL_MIN,
    BEHAVIOR_RECURRENCE_INTERVAL_MAX,
    "recurrence",
    fieldErrors,
  );
}

function resolveIntegerInRange(
  raw: string,
  minimum: number,
  maximum: number,
  errorField: BehaviorFormField,
  fieldErrors: BehaviorFormFieldErrors,
): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    fieldErrors[errorField] = `Enter a whole number from ${minimum} to ${maximum}.`;
    return minimum;
  }
  return value;
}

function isTimeRangePreset(value: string): value is TimeRangePreset {
  return value in TIME_RANGE_PRESETS;
}
