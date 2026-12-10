import { describe, expect, it } from "vitest";

import {
  BEHAVIOR_DESCRIPTION_MAX_LENGTH,
  BEHAVIOR_FORM_INVALID_MESSAGE,
  BEHAVIOR_LOCATION_TEXT_MAX_LENGTH,
  BEHAVIOR_MONTHLY_DAY_MAX,
  BEHAVIOR_MONTHLY_DAY_MIN,
  BEHAVIOR_RECURRENCE_INTERVAL_MAX,
  BEHAVIOR_RECURRENCE_INTERVAL_MIN,
  BEHAVIOR_REMINDER_OFFSETS_MINUTES,
  BEHAVIOR_REMINDER_OFFSET_MAX,
  BEHAVIOR_REMINDER_OFFSET_MIN,
  BEHAVIOR_TITLE_MAX_LENGTH,
  MAX_BEHAVIOR_SCHEDULES,
  MAX_TIME_ENTRIES_PER_SCHEDULE,
  validateBehaviorForm,
  type BehaviorFormValidationOptions,
  type BehaviorFormValues,
  type BehaviorRecurrenceFormValues,
  type BehaviorScheduleFormValues,
  type BehaviorTimeEntryFormValues,
} from "../packages/core/src/services/behavior-form-validation";

const BEHAVIOR_ID = "22222222-2222-4222-8222-222222222222";
const CATEGORY_ID = "11111111-1111-4111-8111-111111111111";
const SLOT_A = "33333333-3333-4333-8333-333333333333";
const SLOT_B = "44444444-4444-4444-8444-444444444444";

const daily: BehaviorRecurrenceFormValues = {
  kind: "daily", dailyInterval: "1", everyDays: "", weeklyInterval: "", weeklyDays: [], monthlyInterval: "", monthlyDay: "",
};

function exactEntry(time: string, id = ""): BehaviorTimeEntryFormValues {
  return { id, kind: "exact", rangePreset: "", rangeStart: "", rangeEnd: "", exactTime: time };
}

function schedule(entries: BehaviorTimeEntryFormValues[], overrides: Partial<BehaviorScheduleFormValues> = {}): BehaviorScheduleFormValues {
  return { id: "", recurrence: daily, timeEntryCount: String(entries.length), timeEntries: entries, ...overrides };
}

function values(overrides: Partial<BehaviorFormValues> = {}): BehaviorFormValues {
  return {
    behaviorId: "",
    title: "Brush teeth",
    description: "",
    locationText: "",
    categoryId: "",
    defaultDurationMinutes: "",
    endTime: "",
    pauseFromTime: "",
    schedule: { layout: "schedules", count: "1", schedules: [schedule([exactEntry("08:00")])] },
    routineNames: {},
    routineSlotIds: [],
    reminderOffset: "15",
    browserReminder: "",
    emailReminder: "",
    active: "",
    inheritParentSchedule: "",
    subBehaviorSortOrder: "",
    ...overrides,
  };
}

const create: BehaviorFormValidationOptions = { mode: "create" };

function errorsOf(input: BehaviorFormValues, options: BehaviorFormValidationOptions = create) {
  const result = validateBehaviorForm(input, options);
  if (result.ok) throw new Error("expected errors");
  return result;
}

function valueOf(input: BehaviorFormValues, options: BehaviorFormValidationOptions = create) {
  const result = validateBehaviorForm(input, options);
  if (!result.ok) throw new Error(`expected a value: ${JSON.stringify(result)}`);
  return result.value;
}

function withRecurrence(recurrence: Partial<BehaviorRecurrenceFormValues>): BehaviorFormValues {
  return values({ schedule: { layout: "schedules", count: "1", schedules: [schedule([exactEntry("08:00")], { recurrence: { ...daily, ...recurrence } })] } });
}

describe("behavior form limits", () => {
  it("exports the limits the form enforces", () => {
    expect({
      BEHAVIOR_TITLE_MAX_LENGTH, BEHAVIOR_DESCRIPTION_MAX_LENGTH, BEHAVIOR_LOCATION_TEXT_MAX_LENGTH,
      MAX_BEHAVIOR_SCHEDULES, MAX_TIME_ENTRIES_PER_SCHEDULE,
      BEHAVIOR_RECURRENCE_INTERVAL_MIN, BEHAVIOR_RECURRENCE_INTERVAL_MAX,
      BEHAVIOR_MONTHLY_DAY_MIN, BEHAVIOR_MONTHLY_DAY_MAX,
      BEHAVIOR_REMINDER_OFFSET_MIN, BEHAVIOR_REMINDER_OFFSET_MAX,
      offsets: [...BEHAVIOR_REMINDER_OFFSETS_MINUTES],
    }).toEqual({
      BEHAVIOR_TITLE_MAX_LENGTH: 160, BEHAVIOR_DESCRIPTION_MAX_LENGTH: 1000, BEHAVIOR_LOCATION_TEXT_MAX_LENGTH: 500,
      MAX_BEHAVIOR_SCHEDULES: 6, MAX_TIME_ENTRIES_PER_SCHEDULE: 8,
      BEHAVIOR_RECURRENCE_INTERVAL_MIN: 1, BEHAVIOR_RECURRENCE_INTERVAL_MAX: 999,
      BEHAVIOR_MONTHLY_DAY_MIN: 1, BEHAVIOR_MONTHLY_DAY_MAX: 31,
      BEHAVIOR_REMINDER_OFFSET_MIN: 0, BEHAVIOR_REMINDER_OFFSET_MAX: 4320,
      offsets: [0, 15, 60, 1440, 4320],
    });
  });
});

describe("validateBehaviorForm", () => {
  it("returns the trimmed, typed Behavior input", () => {
    const value = valueOf(values({ title: "  Brush teeth  ", description: "  Two minutes ", browserReminder: "on", emailReminder: "true", active: "" }));
    expect(value).toMatchObject({
      title: "Brush teeth",
      description: "Two minutes",
      locationText: null,
      categoryId: null,
      defaultDurationMinutes: null,
      recurrenceRule: { frequency: "daily", interval: 1 },
      scheduledTime: "08:00",
      browserReminderEnabled: true,
      emailReminderEnabled: true,
      reminderOffsetMinutes: 15,
      active: true,
    });
    expect(value).not.toHaveProperty("endOn");
    expect(value).not.toHaveProperty("pause");
    expect(value).not.toHaveProperty("isOpportunity");
    expect(value).not.toHaveProperty("parentBehaviorId");
  });

  it("reads active from the form only when updating", () => {
    expect(valueOf(values({ behaviorId: BEHAVIOR_ID, active: "" }), { mode: "update" }).active).toBe(false);
    expect(valueOf(values({ behaviorId: BEHAVIOR_ID, active: "on" }), { mode: "update" }).active).toBe(true);
    expect(errorsOf(values({ behaviorId: "nope" }), { mode: "update" }).fieldErrors.behavior_id).toBe("Choose an existing behavior to edit.");
  });

  it("limits the title to 160 characters after trimming", () => {
    expect(errorsOf(values({ title: "   " })).fieldErrors.title).toBe("Enter a title.");
    expect(valueOf(values({ title: ` ${"a".repeat(160)} ` })).title).toHaveLength(160);
    const result = errorsOf(values({ title: "a".repeat(161) }));
    expect(result.message).toBe(BEHAVIOR_FORM_INVALID_MESSAGE);
    expect(result.fieldErrors.title).toBe("Keep the title to 160 characters or fewer.");
  });

  it("limits the description to 1,000 characters", () => {
    expect(valueOf(values({ description: "d".repeat(1000) })).description).toHaveLength(1000);
    expect(errorsOf(values({ description: "d".repeat(1001) })).fieldErrors.description)
      .toBe("Keep the description to 1,000 characters or fewer.");
  });

  it("checks Where and the place text", () => {
    expect(valueOf(values({ locationText: " Gym " })).locationText).toBe("Gym");
    expect(valueOf(values({ whereKind: "home", locationText: "Gym" })).locationText).toBeNull();
    expect(valueOf(values({ whereKind: "" })).whereKind).toBeNull();
    expect(errorsOf(values({ whereKind: "moon" })).fieldErrors.where_kind).toBe("Choose where this happens.");
    expect(errorsOf(values({ whereKind: "place", locationText: "  " })).fieldErrors.location_text).toBe("Enter the place.");
    expect(valueOf(values({ whereKind: "place", locationText: "p".repeat(500) })).locationText).toHaveLength(500);
    const placeError = "Keep the place to 500 characters and remove control characters.";
    expect(errorsOf(values({ whereKind: "place", locationText: "p".repeat(501) })).fieldErrors.location_text).toBe(placeError);
    expect(errorsOf(values({ locationText: "Gym\u0007" })).fieldErrors.location_text).toBe(placeError);
    expect(errorsOf(values({ locationText: "Gym\u007f" })).fieldErrors.location_text).toBe(placeError);
  });

  it("accepts only one of the person's categories", () => {
    const categories = [{ id: CATEGORY_ID }];
    expect(valueOf(values({ categoryId: CATEGORY_ID }), { mode: "create", categories }).categoryId).toBe(CATEGORY_ID);
    expect(valueOf(values({ categoryId: CATEGORY_ID })).categoryId).toBe(CATEGORY_ID);
    expect(errorsOf(values({ categoryId: "x" })).fieldErrors.category_id).toBe("Choose one of your categories.");
    expect(errorsOf(values({ categoryId: SLOT_A }), { mode: "create", categories }).fieldErrors.category_id)
      .toBe("Choose one of your categories.");
  });

  it("passes the duration, end and pause to the planning rules", () => {
    expect(valueOf(values({ defaultDurationMinutes: " 30 " })).defaultDurationMinutes).toBe(30);
    expect(errorsOf(values({ defaultDurationMinutes: "abc" })).fieldErrors).toHaveProperty("default_duration_minutes");
    expect(valueOf(values({ endOn: "2026-12-31", endTime: "18:00" }))).toMatchObject({ endOn: "2026-12-31", endTime: "18:00" });
    expect(valueOf(values({ endOn: "", endTime: "18:00" }))).toMatchObject({ endOn: null, endTime: null });
    // The earlier end_date is the first day without the Behavior (rule T9).
    expect(valueOf(values({ endDate: "2027-01-01" }))).toMatchObject({ endOn: "2026-12-31", endTime: null });
    expect(valueOf(values({ pauseFromOn: "", pauseBackOn: "" })).pause).toBeNull();
    expect(valueOf(values({ pauseFromOn: "2026-12-01", pauseBackOn: "2026-12-05", pauseFromTime: "" })).pause)
      .toEqual({ fromOn: "2026-12-01", fromTime: null, backOn: "2026-12-05" });
  });

  it("checks recurrence kinds and interval bounds", () => {
    const rangeError = "Enter a whole number from 1 to 999.";
    expect(errorsOf(withRecurrence({ kind: "" })).fieldErrors.recurrence).toBe("Choose a recurrence.");
    expect(valueOf(withRecurrence({ dailyInterval: "999" })).recurrenceRule).toEqual({ frequency: "daily", interval: 999 });
    expect(errorsOf(withRecurrence({ dailyInterval: "1000" })).fieldErrors.recurrence).toBe(rangeError);
    expect(errorsOf(withRecurrence({ dailyInterval: "0" })).fieldErrors.recurrence).toBe(rangeError);
    expect(errorsOf(withRecurrence({ dailyInterval: "1.5" })).fieldErrors.recurrence).toBe(rangeError);
    expect(valueOf(withRecurrence({ kind: "every_days", everyDays: "3" })).recurrenceRule).toEqual({ frequency: "interval_days", intervalDays: 3 });
    expect(valueOf(withRecurrence({ kind: "weekly", weeklyInterval: "2", weeklyDays: ["monday", "funday", "friday"] })).recurrenceRule)
      .toEqual({ frequency: "weekly", interval: 2, daysOfWeek: ["monday", "friday"] });
    expect(errorsOf(withRecurrence({ kind: "weekly", weeklyInterval: "1", weeklyDays: [] })).fieldErrors.recurrence).toBe("Choose at least one weekday.");
    expect(valueOf(withRecurrence({ kind: "monthly", monthlyInterval: "1", monthlyDay: "31" })).recurrenceRule)
      .toEqual({ frequency: "monthly", interval: 1, dayOfMonth: 31 });
    expect(errorsOf(withRecurrence({ kind: "monthly", monthlyInterval: "1", monthlyDay: "32" })).fieldErrors.recurrence)
      .toBe("Enter a whole number from 1 to 31.");
    expect(errorsOf(withRecurrence({ kind: "monthly", monthlyInterval: "1", monthlyDay: "0" })).fieldErrors.recurrence)
      .toBe("Enter a whole number from 1 to 31.");
  });

  it("accepts only the listed reminder offsets", () => {
    for (const offset of BEHAVIOR_REMINDER_OFFSETS_MINUTES) {
      expect(valueOf(values({ reminderOffset: String(offset) })).reminderOffsetMinutes).toBe(offset);
    }
    expect(errorsOf(values({ reminderOffset: "30" })).fieldErrors.reminders).toBe("Choose a reminder offset.");
    expect(errorsOf(values({ reminderOffset: "4321" })).fieldErrors.reminders).toBe("Enter a whole number from 0 to 4320.");
    expect(errorsOf(values({ reminderOffset: "-1" })).fieldErrors.reminders).toBe("Enter a whole number from 0 to 4320.");
    // An empty offset reads as 0, as Number("") does.
    expect(valueOf(values({ reminderOffset: "" })).reminderOffsetMinutes).toBe(0);
  });

  describe("schedules layout", () => {
    const layout = (count: string, schedules: BehaviorScheduleFormValues[]) =>
      values({ schedule: { layout: "schedules", count, schedules } });

    it("allows up to six schedules and reads no more than six", () => {
      const six = Array.from({ length: 6 }, (_, index) => schedule([exactEntry(`0${index}:00`)]));
      expect(valueOf(layout("6", six)).schedules).toHaveLength(6);
      const seven = errorsOf(layout("7", [...six, schedule([exactEntry("07:00")])]));
      expect(seven.fieldErrors.schedule).toBe("Use 6 or fewer schedules.");
    });

    it("needs at least one schedule unless the Behavior may have none", () => {
      expect(errorsOf(layout("0", [])).fieldErrors.schedule).toBe("Add at least one schedule.");
      expect(errorsOf(layout("x", [])).fieldErrors.schedule).toBe("Add at least one schedule.");
      expect(valueOf(values({ isOpportunity: ["false", "on"], schedule: { layout: "schedules", count: "0", schedules: [] } }))).toMatchObject({
        isOpportunity: true, schedules: [], scheduleSlots: [], scheduledTime: "09:00", recurrenceRule: { frequency: "daily", interval: 1 },
      });
      expect(valueOf(values({ isOpportunity: ["false"] })).isOpportunity).toBe(false);
    });

    it("allows up to eight times per schedule", () => {
      const eight = Array.from({ length: 8 }, (_, index) => exactEntry(`1${index}:00`));
      expect(valueOf(layout("1", [schedule(eight)])).scheduleSlots).toHaveLength(8);
      const nine = [...eight, exactEntry("19:00")];
      expect(errorsOf(layout("1", [schedule(nine)])).fieldErrors.schedule).toBe("Use 8 or fewer times per schedule.");
      expect(errorsOf(layout("1", [schedule([], { timeEntryCount: "0" })])).fieldErrors.schedule).toBe("Each schedule needs at least one time.");
    });

    it("checks each time entry", () => {
      const one = (entry: BehaviorTimeEntryFormValues) => layout("1", [schedule([entry])]);
      expect(errorsOf(layout("1", [schedule([exactEntry("08:00"), exactEntry(" 08:00 ")])])).fieldErrors.schedule)
        .toBe("Use each start time only once within a schedule.");
      expect(errorsOf(one(exactEntry("24:00"))).fieldErrors.schedule).toBe("Choose a scheduled time.");
      expect(errorsOf(one(exactEntry("8:00"))).fieldErrors.schedule).toBe("Choose a scheduled time.");
      expect(valueOf(one(exactEntry("23:59"))).scheduledTime).toBe("23:59");
      expect(errorsOf(one({ ...exactEntry("08:00"), kind: "" })).fieldErrors.schedule).toBe("Choose exact time or time range.");
      expect(errorsOf(one(exactEntry("08:00", "bad-id"))).fieldErrors.schedule).toBe("Choose one of this schedule's time entries.");
      expect(errorsOf(layout("1", [schedule([exactEntry("08:00")], { id: "bad-id" })])).fieldErrors.schedule)
        .toBe("Choose one of this behavior's schedules.");
      const range = (rangeStart: string, rangeEnd: string, rangePreset = "") =>
        one({ id: "", kind: "range", rangePreset, rangeStart, rangeEnd, exactTime: "" });
      expect(valueOf(range("", "", "morning")).scheduleSlots[0]).toMatchObject({ kind: "range", preset: "morning" });
      expect(valueOf(range("07:00", "07:45")).scheduleSlots[0]).toMatchObject({ kind: "range", preset: null, startTime: "07:00", endTime: "07:45" });
      expect(errorsOf(range("07:00", "")).fieldErrors.schedule).toBe("Choose a valid time range.");
      expect(errorsOf(range("07:00", "07:00")).fieldErrors.schedule).toBe("Use a range with different start and end times.");
    });
  });

  describe("one-schedule layouts", () => {
    const slots = (count: string, rows: Array<{ id?: string; kind: string; rangePreset?: string; exactTime?: string }>) =>
      values({
        schedule: {
          layout: "slots", recurrence: daily, count,
          slots: rows.map((row) => ({ id: row.id ?? "", kind: row.kind, rangePreset: row.rangePreset ?? "", exactTime: row.exactTime ?? "" })),
        },
      });

    it("checks the rows of the slot form", () => {
      expect(valueOf(slots("2", [{ kind: "exact", exactTime: "07:00" }, { kind: "range", rangePreset: "evening" }])).scheduleSlots)
        .toHaveLength(2);
      expect(errorsOf(slots("0", [])).fieldErrors.schedule).toBe("Add at least one scheduled time or range.");
      const nine = Array.from({ length: 9 }, (_, index) => ({ kind: "exact", exactTime: `1${index}:00` }));
      expect(errorsOf(slots("9", nine)).fieldErrors.schedule).toBe("Use 8 or fewer scheduled times or ranges.");
      expect(errorsOf(slots("2", [{ kind: "exact", exactTime: "07:00" }, { kind: "exact", exactTime: "07:00" }])).fieldErrors.schedule)
        .toBe("Use each scheduled start time only once.");
      expect(errorsOf(slots("1", [{ kind: "range", rangePreset: "dawn" }])).fieldErrors.schedule).toBe("Choose a time range.");
      expect(errorsOf(slots("1", [{ kind: "exact", exactTime: "07:00", id: "x" }])).fieldErrors.schedule)
        .toBe("Choose one of this behavior's schedule rows.");
    });

    it("reads a single legacy scheduled time", () => {
      const legacy = (scheduledTime: string) => values({ schedule: { layout: "legacy", recurrence: daily, scheduledTime } });
      expect(valueOf(legacy(" 06:30 ")).scheduledTime).toBe("06:30");
      expect(errorsOf(legacy("")).fieldErrors.schedule).toBe("Choose a scheduled time.");
    });
  });

  it("checks the alongside answer only when asked to", () => {
    const read = { mode: "create", readAlongside: true } as const;
    expect(valueOf(values({ alongside: "yes" }), read).alongside).toBe(true);
    expect(valueOf(values({ alongside: " no " }), read).alongside).toBe(false);
    expect(valueOf(values({ alongside: "" }), read).alongside).toBeNull();
    expect(valueOf(values({}), read)).not.toHaveProperty("alongside");
    expect(errorsOf(values({ alongside: "maybe" }), read).fieldErrors.alongside).toBe("Choose Yes, No or Not answered.");
    expect(valueOf(values({ alongside: "maybe" }))).not.toHaveProperty("alongside");
  });

  it("checks the routine schedule", () => {
    expect(valueOf(values({ routineScheduleMode: "own" })).routineSchedule).toBeNull();
    expect(errorsOf(values({ routineScheduleMode: "other" })).fieldErrors.schedule).toBe("Choose a schedule for this behavior.");
    const parent = values({
      routineScheduleMode: "parent",
      routineNames: { [SLOT_A]: " Morning ", [SLOT_B]: "Evening" },
      schedule: { layout: "schedules", count: "1", schedules: [schedule([exactEntry("07:00", SLOT_A), exactEntry("19:00", SLOT_B)])] },
    });
    expect(valueOf(parent).routineSchedule).toEqual({
      kind: "parent", times: [{ slotId: SLOT_A, name: "Morning" }, { slotId: SLOT_B, name: "Evening" }],
    });
    expect(errorsOf({ ...parent, routineNames: { [SLOT_A]: "Morning" } }).fieldErrors.schedule)
      .toBe("Give each shared time a name and a separate time entry.");
    expect(valueOf(values({ routineScheduleMode: "follow", routineSlotIds: [SLOT_A] })).routineSchedule)
      .toEqual({ kind: "follow", slotIds: [SLOT_A] });
    for (const routineSlotIds of [[], ["x"], [SLOT_A, SLOT_A]]) {
      expect(errorsOf(values({ routineScheduleMode: "follow", routineSlotIds })).fieldErrors.schedule).toBe("Choose at least one shared time.");
    }
  });

  it("checks the sub-behavior link after the field errors", () => {
    expect(valueOf(values({ parentBehaviorId: "" }))).toMatchObject({ parentBehaviorId: null });
    expect(valueOf(values({ parentBehaviorId: CATEGORY_ID, inheritParentSchedule: "false", subBehaviorSortOrder: "9999" })))
      .toMatchObject({ parentBehaviorId: CATEGORY_ID, inheritParentSchedule: false, subBehaviorSortOrder: 9999 });
    expect(valueOf(values({ parentBehaviorId: CATEGORY_ID, inheritParentSchedule: "on" })).inheritParentSchedule).toBe(true);
    expect(validateBehaviorForm(values({ parentBehaviorId: "x" }), create))
      .toEqual({ ok: false, message: "Choose another Behavior as the parent.", fieldErrors: {} });
    expect(validateBehaviorForm(values({ behaviorId: BEHAVIOR_ID, parentBehaviorId: BEHAVIOR_ID }), { mode: "update" }))
      .toEqual({ ok: false, message: "Choose another Behavior as the parent.", fieldErrors: {} });
    expect(validateBehaviorForm(values({ parentBehaviorId: CATEGORY_ID, subBehaviorSortOrder: "10000" }), create))
      .toEqual({ ok: false, message: "Choose a valid position among the sub-behaviors.", fieldErrors: {} });
    // Field errors win over a link error.
    expect(errorsOf(values({ title: "", parentBehaviorId: "x" })).message).toBe(BEHAVIOR_FORM_INVALID_MESSAGE);
  });
});
