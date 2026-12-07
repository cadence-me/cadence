import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_OCCURRENCE_HORIZON_DAYS,
  normalizeOccurrenceScheduleGraph,
  planOccurrenceGeneration,
  planOccurrenceRepair,
  type ExistingOccurrenceForGeneration,
  type OccurrenceGenerationBehavior,
  type OccurrenceGenerationSchedule,
  type PlanOccurrenceGenerationInput,
} from "../lib/resolvers/occurrence.resolver";
import { DEFAULT_TIMEZONE } from "../lib/types/recurrence";

const BASE_BEHAVIOR: OccurrenceGenerationBehavior = {
  id: "behavior-1",
  userId: "user-1",
  configurationEventId: "configuration-event-current",
  recurrenceRule: { frequency: "daily", interval: 1 },
  scheduleSlots: [{ id: null, kind: "exact", preset: null, startTime: "09:00", endTime: null, sortOrder: 0 }],
  timezone: DEFAULT_TIMEZONE,
  active: true,
  createdAt: "2026-01-01T14:00:00Z",
};

const NOW = Temporal.Instant.from("2026-01-02T16:00:00Z");
const DAILY = { frequency: "daily", interval: 1 } as const;
type Plan = ReturnType<typeof planOccurrenceGeneration>;

/** Plans with the base behavior, no rows and NOW unless the test overrides them. */
const plan = (input: Partial<PlanOccurrenceGenerationInput> = {}) =>
  planOccurrenceGeneration({ behavior: BASE_BEHAVIOR, existingOccurrences: [], now: NOW, ...input });
const withBehavior = (overrides: Partial<OccurrenceGenerationBehavior>) => ({ ...BASE_BEHAVIOR, ...overrides });
const atTime = (startTime: string, overrides: Partial<OccurrenceGenerationBehavior> = {}) =>
  withBehavior({ scheduleSlots: [{ ...BASE_BEHAVIOR.scheduleSlots[0]!, startTime }], ...overrides });
const summarizeCreate = (result: Plan) =>
  result.create.map((occurrence) => ({ scheduledFor: occurrence.scheduledFor, localDate: occurrence.localDate }));
const createdDays = (result: Plan) => result.create.map(({ localDate }) => localDate);
const deleteIds = (result: Plan) => result.deleteUnresolved.map((occurrence) => occurrence.id);
const at = (localDate: string, time = "14:00:00Z") => ({ scheduledFor: `${localDate}T${time}`, localDate });

function existingOccurrence(
  id: string,
  scheduledFor: string,
  localDate: string,
  status: ExistingOccurrenceForGeneration["status"] = "unresolved",
): ExistingOccurrenceForGeneration {
  return {
    id,
    scheduledFor,
    localDate,
    status,
    scheduleSlotId: null,
    scheduleKind: "exact",
    schedulePreset: null,
    scheduleStartTime: "09:00",
    scheduleEndTime: null,
    note: null,
    hasTimeSessions: false,
    behaviorConfigurationEventId: "configuration-event-current",
  };
}

/** A schedule with one time entry. */
function schedule(
  id: string,
  sortOrder: number,
  entry: { id: string; startTime: string; kind?: "exact" | "range"; endTime?: string | null },
  recurrenceRule: OccurrenceGenerationSchedule["recurrenceRule"] = DAILY,
): OccurrenceGenerationSchedule {
  const { kind = "exact", endTime = null, ...rest } = entry;
  return { id, recurrenceRule, sortOrder, timeEntries: [{ ...rest, scheduleId: id, kind, preset: null, endTime, sortOrder: 0 }] };
}

/** Turns planned inserts into stored rows, as a replay after the inserts landed. */
const stored = (result: Plan, prefix: string): ExistingOccurrenceForGeneration[] =>
  result.create.map((occurrence, index) => ({
    id: `${prefix}-${index}`,
    scheduledFor: occurrence.scheduledFor,
    localDate: occurrence.localDate,
    status: occurrence.status,
    scheduleSlotId: occurrence.scheduleSlotId,
    scheduleKind: occurrence.scheduleKind,
    schedulePreset: occurrence.schedulePreset,
    scheduleStartTime: occurrence.scheduleStartTime,
    scheduleEndTime: occurrence.scheduleEndTime,
    note: null,
    hasTimeSessions: false,
    behaviorConfigurationEventId: occurrence.behaviorConfigurationEventId,
  }));

describe("planOccurrenceGeneration with per-day moves (advisor Phase 2A)", () => {
  const atTen = atTime("10:00");
  const atFifteen = atTime("15:00");
  const today = (result: Plan) => summarizeCreate(result).filter((occurrence) => occurrence.localDate === "2026-01-02");

  it("keeps a moved Occurrence through a schedule edit and adds no second copy for its day", () => {
    // Planned 09:00 (already past at 11:00), moved for today; the schedule moves to 10:00.
    const moved = { ...existingOccurrence("moved", "2026-01-02T14:00:00Z", "2026-01-02"), moved: true };
    const result = plan({ behavior: atTen, existingOccurrences: [moved], horizonDays: 1 });
    expect(today(result)).toEqual([]);
    expect(deleteIds(result)).toEqual([]);
    expect(summarizeCreate(result)).toEqual([at("2026-01-03", "15:00:00Z")]);
  });

  it("never deletes a moved Occurrence whose planned time is still ahead", () => {
    const unmoved = { ...existingOccurrence("plain", "2026-01-02T19:00:00Z", "2026-01-02"), scheduleStartTime: "14:00" };
    const before = plan({ behavior: atFifteen, existingOccurrences: [unmoved], horizonDays: 1 });
    expect(deleteIds(before)).toEqual(["plain"]);
    expect(today(before)).toEqual([at("2026-01-02", "20:00:00Z")]);
    const after = plan({ behavior: atFifteen, existingOccurrences: [{ ...unmoved, id: "moved", moved: true }], horizonDays: 1 });
    expect(deleteIds(after)).toEqual([]);
    expect(today(after)).toEqual([]);
  });

  it("adds no second copy today when today's item is marked, already started, or kept by a note", () => {
    // Tips with one-tap changes: a Yes on a day whose item cannot move starts tomorrow.
    const kept = [
      existingOccurrence("done", "2026-01-02T14:00:00Z", "2026-01-02", "completed"),
      existingOccurrence("missed", "2026-01-02T14:00:00Z", "2026-01-02"),
      { ...existingOccurrence("noted", "2026-01-02T19:00:00Z", "2026-01-02"), scheduleStartTime: "14:00", note: "Bring shoes" },
    ];
    for (const row of kept) {
      const result = plan({ behavior: atFifteen, existingOccurrences: [row], horizonDays: 1 });
      expect(today(result), row.id).toEqual([]);
      expect(deleteIds(result), row.id).toEqual([]);
      expect(summarizeCreate(result), row.id).toEqual([at("2026-01-03", "20:00:00Z")]);
    }
  });

  it("leaves other days and other slots alone", () => {
    const twoSlots = { ...atTen, scheduleSlots: [atTen.scheduleSlots[0]!, { ...atTen.scheduleSlots[0]!, startTime: "18:00", sortOrder: 1 }] };
    const moved = { ...existingOccurrence("moved", "2026-01-02T14:00:00Z", "2026-01-02"), moved: true };
    // Today keeps the moved item in place of 10:00 and still gets 18:00.
    expect(today(plan({ behavior: twoSlots, existingOccurrences: [moved], horizonDays: 1 }))).toEqual([at("2026-01-02", "23:00:00Z")]);
  });
});

describe("planOccurrenceGeneration with cross-day moves (move_occurrence_to_date)", () => {
  // Planned for 2026-01-03 at 09:00 (14:00Z), moved to 2026-01-05 at 11:00 (16:00Z).
  const crossDay = (): ExistingOccurrenceForGeneration => ({
    ...existingOccurrence("cross", "2026-01-03T14:00:00Z", "2026-01-05"),
    moved: true,
    effectiveStartAt: "2026-01-05T16:00:00Z",
    effectiveEndAt: "2026-01-05T16:30:00Z",
  });
  const others = ["2026-01-02", "2026-01-04", "2026-01-06"].map((localDate) =>
    existingOccurrence(`plain-${localDate}`, `${localDate}T14:00:00Z`, localDate),
  );

  it("does not recreate the planned day, keeps the moved row and leaves its plan alone", () => {
    const result = plan({ existingOccurrences: [crossDay(), ...others], horizonDays: 4 });
    expect(summarizeCreate(result)).toEqual([]);
    expect(deleteIds(result)).toEqual([]);
    expect(result.updateUnresolved).toEqual([]);
  });

  it("adds no copy on the day the row now sits, so the identity key never collides", () => {
    const days = createdDays(plan({ existingOccurrences: [crossDay()], horizonDays: 4 }));
    expect(days).not.toContain("2026-01-03");
    expect(days).not.toContain("2026-01-05");
    expect(days).toEqual(["2026-01-02", "2026-01-04", "2026-01-06"]);
  });

  it("keeps the planned day empty through a schedule edit", () => {
    const result = plan({ behavior: atTime("10:00"), existingOccurrences: [crossDay()], horizonDays: 4 });
    expect(createdDays(result)).not.toContain("2026-01-03");
    expect(deleteIds(result)).toEqual([]);
    expect(result.updateUnresolved).toEqual([]);
  });

  it("treats the row as an ordinary one once Undo puts it back on its planned day", () => {
    const undone = { ...existingOccurrence("cross", "2026-01-03T14:00:00Z", "2026-01-03"), moved: false };
    expect(createdDays(plan({ existingOccurrences: [undone], horizonDays: 4 }))).toEqual(["2026-01-02", "2026-01-04", "2026-01-05", "2026-01-06"]);
  });
});

describe("planOccurrenceGeneration", () => {
  it("plans today plus the next 30 local days by default", () => {
    const result = plan();
    expect(result.generationWindow.startLocalDate).toBe("2026-01-02");
    expect(result.generationWindow.endLocalDate).toBe("2026-02-01");
    expect(result.create).toHaveLength(DEFAULT_OCCURRENCE_HORIZON_DAYS + 1);
    expect(summarizeCreate(result).at(0)).toEqual(at("2026-01-02"));
    expect(summarizeCreate(result).at(-1)).toEqual(at("2026-02-01"));
  });

  it("does not plan duplicate inserts for already generated occurrences", () => {
    const result = plan({
      existingOccurrences: [
        existingOccurrence("existing-1", "2026-01-02T14:00:00+00:00", "2026-01-02"),
        existingOccurrence("existing-2", "2026-01-03T14:00:00+00:00", "2026-01-03"),
      ],
      horizonDays: 1,
    });
    expect(result.create).toEqual([]);
    expect(deleteIds(result)).toEqual([]);
  });

  it("detects missing occurrences inside the generation window", () => {
    const result = plan({
      existingOccurrences: [
        existingOccurrence("existing-1", "2026-01-02T14:00:00Z", "2026-01-02"),
        existingOccurrence("existing-3", "2026-01-04T14:00:00Z", "2026-01-04"),
      ],
      horizonDays: 2,
    });
    expect(summarizeCreate(result)).toEqual([at("2026-01-03")]);
    expect(deleteIds(result)).toEqual([]);
    expect(result.create[0]?.behaviorConfigurationEventId).toBe("configuration-event-current");
  });

  it("plans one occurrence per schedule slot on each matching day", () => {
    const behavior = withBehavior({
      scheduleSlots: [
        { id: "slot-morning", kind: "range", preset: "morning", startTime: "06:00", endTime: "12:00", sortOrder: 0 },
        { id: "slot-evening", kind: "exact", preset: null, startTime: "21:30", endTime: null, sortOrder: 1 },
      ],
    });
    expect(plan({ behavior, horizonDays: 0 }).create).toEqual([
      expect.objectContaining({
        ...at("2026-01-02", "11:00:00Z"),
        scheduleSlotId: "slot-morning",
        scheduleKind: "range",
        schedulePreset: "morning",
        scheduleStartTime: "06:00",
        scheduleEndTime: "12:00",
      }),
      expect.objectContaining({
        scheduledFor: "2026-01-03T02:30:00Z",
        localDate: "2026-01-02",
        scheduleSlotId: "slot-evening",
        scheduleKind: "exact",
        schedulePreset: null,
        scheduleStartTime: "21:30",
        scheduleEndTime: null,
      }),
    ]);
  });

  it("plans nested schedules with independent recurrence rules", () => {
    const behavior = withBehavior({
      schedules: [
        schedule("schedule-daily", 0, { id: "slot-morning", startTime: "09:00" }),
        schedule("schedule-friday", 1, { id: "slot-friday", kind: "range", startTime: "17:00", endTime: "17:30" }, { frequency: "weekly", interval: 1, daysOfWeek: ["friday"] }),
      ],
      scheduleSlots: [],
    });
    const morning = (localDate: string) => ({ ...at(localDate), scheduleSlotId: "slot-morning", scheduleKind: "exact", scheduleStartTime: "09:00", scheduleEndTime: null });
    expect(
      plan({ behavior, horizonDays: 2 }).create.map(({ scheduledFor, localDate, scheduleSlotId, scheduleKind, scheduleStartTime, scheduleEndTime }) => ({
        scheduledFor,
        localDate,
        scheduleSlotId,
        scheduleKind,
        scheduleStartTime,
        scheduleEndTime,
      })),
    ).toEqual([
      morning("2026-01-02"),
      { ...at("2026-01-02", "22:00:00Z"), scheduleSlotId: "slot-friday", scheduleKind: "range", scheduleStartTime: "17:00", scheduleEndTime: "17:30" },
      morning("2026-01-03"),
      morning("2026-01-04"),
    ]);
  });

  it("merges duplicate generated occurrences from overlapping schedules", () => {
    const behavior = withBehavior({
      schedules: [
        schedule("schedule-daily", 0, { id: "slot-daily", startTime: "23:00" }),
        schedule("schedule-every-two-days", 1, { id: "slot-every-two-days", startTime: "23:00" }, { frequency: "interval_days", intervalDays: 2 }),
      ],
      scheduleSlots: [],
    });
    expect(plan({ behavior, horizonDays: 2 }).create.map(({ scheduledFor, localDate, scheduleSlotId }) => ({ scheduledFor, localDate, scheduleSlotId }))).toEqual([
      { scheduledFor: "2026-01-03T04:00:00Z", localDate: "2026-01-02", scheduleSlotId: "slot-daily" },
      { scheduledFor: "2026-01-04T04:00:00Z", localDate: "2026-01-03", scheduleSlotId: "slot-daily" },
      { scheduledFor: "2026-01-05T04:00:00Z", localDate: "2026-01-04", scheduleSlotId: "slot-daily" },
    ]);
  });

  it("keeps exact and range occurrences that share one start time", () => {
    const behavior = withBehavior({
      schedules: [
        schedule("schedule-range", 1, { id: "slot-range", kind: "range", startTime: "09:00", endTime: "10:00" }),
        schedule("schedule-exact", 0, { id: "slot-exact", startTime: "09:00" }),
      ],
      scheduleSlots: [],
    });
    const first = plan({ behavior, horizonDays: 0 });
    expect(first.create).toEqual([
      expect.objectContaining({ scheduledFor: "2026-01-02T14:00:00Z", scheduleSlotId: "slot-exact", scheduleKind: "exact", scheduleEndTime: null }),
      expect.objectContaining({ scheduledFor: "2026-01-02T14:00:00Z", scheduleSlotId: "slot-range", scheduleKind: "range", scheduleEndTime: "10:00" }),
    ]);

    const repeated = plan({ behavior, existingOccurrences: stored(first, "existing"), horizonDays: 0 });
    expect(repeated.create).toEqual([]);
    expect(repeated.deleteUnresolved).toEqual([]);
  });

  it("uses the behavior creation date as the interval anchor", () => {
    const behavior = withBehavior({ recurrenceRule: { frequency: "interval_days", intervalDays: 2 } });
    expect(summarizeCreate(plan({ behavior, horizonDays: 4 }))).toEqual([at("2026-01-03"), at("2026-01-05")]);
  });

  it("updates the instant of a same-identity future unresolved occurrence", () => {
    const result = plan({
      existingOccurrences: [
        existingOccurrence("past-unresolved", "2026-01-01T15:00:00Z", "2026-01-01"),
        existingOccurrence("future-unresolved", "2026-01-02T18:00:00Z", "2026-01-02"),
        existingOccurrence("future-completed", "2026-01-03T15:00:00Z", "2026-01-03", "completed"),
        existingOccurrence("beyond-window-unresolved", "2026-01-05T15:00:00Z", "2026-01-05"),
      ],
      horizonDays: 1,
    });
    expect(deleteIds(result)).toEqual([]);
    expect(result.updateUnresolved).toEqual([
      expect.objectContaining({ id: "future-unresolved", previousScheduledFor: "2026-01-02T18:00:00Z", scheduledFor: "2026-01-02T14:00:00Z" }),
    ]);
  });

  it.each([
    { name: "a stale unresolved occurrence scheduled earlier today", scheduledFor: "2026-01-02T13:00:00Z", extra: {}, updates: false },
    { name: "a stale unresolved occurrence scheduled exactly at now", scheduledFor: NOW.toString(), extra: {}, updates: false },
    { name: "a same-identity unresolved occurrence scheduled later today", scheduledFor: "2026-01-02T18:00:00Z", extra: {}, updates: true },
    { name: "a stale future unresolved occurrence with a non-empty note", scheduledFor: "2026-01-02T18:00:00Z", extra: { note: "Taken after breakfast" }, updates: false },
    { name: "a stale future occurrence with a whitespace-only note", scheduledFor: "2026-01-02T18:00:00Z", extra: { note: "  \n  " }, updates: true },
    { name: "a stale future unresolved occurrence with a time session", scheduledFor: "2026-01-02T18:00:00Z", extra: { hasTimeSessions: true }, updates: false },
  ])("keeps $name (updates: $updates)", ({ scheduledFor, extra, updates }) => {
    const result = plan({ existingOccurrences: [{ ...existingOccurrence("row", scheduledFor, "2026-01-02"), ...extra }], horizonDays: 0 });
    expect(deleteIds(result)).toEqual([]);
    if (updates) expect(result.updateUnresolved).toEqual([expect.objectContaining({ id: "row" })]);
  });

  it("replaces a future row when its range identity changes", () => {
    const result = plan({
      behavior: withBehavior({ scheduleSlots: [{ id: "slot-morning", kind: "range", preset: null, startTime: "17:00", endTime: "18:00", sortOrder: 0 }] }),
      existingOccurrences: [{ ...existingOccurrence("future-unresolved", "2026-01-02T22:00:00Z", "2026-01-02"), scheduleStartTime: "17:00" }],
      horizonDays: 0,
    });
    expect(result.create).toEqual([
      expect.objectContaining({ scheduledFor: "2026-01-02T22:00:00Z", scheduleSlotId: "slot-morning", scheduleKind: "range", scheduleEndTime: "18:00" }),
    ]);
    expect(deleteIds(result)).toEqual(["future-unresolved"]);
    expect(result.updateUnresolved).toEqual([]);
  });

  it("advances linked future same-instant rows to the governing event even when snapshots match", () => {
    const row = { ...existingOccurrence("future-linked", "2026-01-03T14:00:00Z", "2026-01-03"), behaviorConfigurationEventId: "configuration-event-old" };
    expect(plan({ existingOccurrences: [row], horizonDays: 1 }).updateUnresolved).toEqual([
      expect.objectContaining({ id: "future-linked", behaviorConfigurationEventId: "configuration-event-current" }),
    ]);
  });

  it.each([
    { name: "does not retrofit null lineage on a matching legacy future row", lineage: null, extra: {}, status: "unresolved" as const, scheduledFor: "2026-01-03T14:00:00Z" },
    { name: "keeps both null lineage and the historical snapshot on a legacy future row", lineage: null, extra: { scheduleKind: "range" as const, scheduleEndTime: "12:00" }, status: "unresolved" as const, scheduledFor: "2026-01-03T14:00:00Z" },
    ...[
      { name: "at now", scheduledFor: NOW.toString(), status: "unresolved" as const, note: null, hasTimeSessions: false },
      { name: "resolved", scheduledFor: "2026-01-03T14:00:00Z", status: "completed" as const, note: null, hasTimeSessions: false },
      { name: "note-bearing", scheduledFor: "2026-01-03T14:00:00Z", status: "unresolved" as const, note: "Context", hasTimeSessions: false },
      { name: "time-session-bearing", scheduledFor: "2026-01-03T14:00:00Z", status: "unresolved" as const, note: null, hasTimeSessions: true },
    ].map(({ name, scheduledFor, status, note, hasTimeSessions }) => ({
      name: `preserves ${name} row lineage and schedule snapshot`,
      lineage: "configuration-event-old",
      extra: { scheduleKind: "range" as const, scheduleEndTime: "12:00", note, hasTimeSessions },
      status,
      scheduledFor,
    })),
  ])("$name", ({ lineage, extra, status, scheduledFor }) => {
    const localDate = scheduledFor === NOW.toString() ? "2026-01-02" : "2026-01-03";
    const row = { ...existingOccurrence("protected-row", scheduledFor, localDate, status), behaviorConfigurationEventId: lineage, ...extra };
    expect(plan({ existingOccurrences: [row], horizonDays: 1 }).updateUnresolved).toEqual([]);
  });

  it("does not create occurrences for archived behaviors and removes future unresolved rows", () => {
    const result = plan({
      behavior: withBehavior({ active: false }),
      existingOccurrences: [
        existingOccurrence("future-unresolved", "2026-01-02T18:00:00Z", "2026-01-02"),
        existingOccurrence("future-completed", "2026-01-03T14:00:00Z", "2026-01-03", "completed"),
      ],
      horizonDays: 1,
    });
    expect(result.create).toEqual([]);
    expect(deleteIds(result)).toEqual(["future-unresolved"]);
  });

  it("treats end_on as the last local day that runs", () => {
    const result = plan({
      behavior: withBehavior({ endOn: "2026-01-03" }),
      existingOccurrences: [existingOccurrence("end-date-row", "2026-01-04T14:00:00Z", "2026-01-04")],
      horizonDays: 4,
    });
    expect(createdDays(result)).toEqual(["2026-01-02", "2026-01-03"]);
    expect(deleteIds(result)).toEqual(["end-date-row"]);
  });

  it("an end removes a past-due unmarked row after it, as an end entered offline leaves", () => {
    // NOW is 11 AM in New York; the end is 8:30 AM, after which the 9 AM row is still unmarked.
    const result = plan({
      behavior: withBehavior({ endOn: "2026-01-02", endTime: "08:30" }),
      existingOccurrences: [
        existingOccurrence("after-end-past", "2026-01-02T14:00:00Z", "2026-01-02"),
        existingOccurrence("after-end-done", "2026-01-02T14:00:00Z", "2026-01-02", "completed"),
      ],
      horizonDays: 3,
    });
    expect(result.create).toEqual([]);
    expect(deleteIds(result)).toEqual(["after-end-past"]);
  });

  it("a pause removes rows inside it, even one moved into it, and resumes on the back-on day", () => {
    // NOW is 11 AM. The pause starts at noon; the 9 AM row was moved to 1 PM today.
    const moved = {
      ...existingOccurrence("moved-into-pause", "2026-01-02T14:00:00Z", "2026-01-02"),
      moved: true,
      effectiveStartAt: "2026-01-02T18:00:00Z",
      effectiveEndAt: "2026-01-02T18:30:00Z",
    };
    const result = plan({
      behavior: withBehavior({ pauseFromOn: "2026-01-02", pauseFromTime: "12:00", pauseBackOn: "2026-01-05" }),
      existingOccurrences: [moved, existingOccurrence("paused", "2026-01-04T14:00:00Z", "2026-01-04")],
      horizonDays: 5,
    });
    expect(createdDays(result)).toEqual(["2026-01-05", "2026-01-06", "2026-01-07"]);
    expect(deleteIds(result).sort()).toEqual(["moved-into-pause", "paused"]);
  });
});

it("cleans delayed end rows while preserving decisions, notes, and tracked time", () => {
  const row = (id: string) => existingOccurrence(id, "2026-01-04T14:00:00Z", "2026-01-04");
  const result = plan({
    behavior: withBehavior({ active: false, endOn: "2026-01-03" }),
    existingOccurrences: [row("bare"), { ...row("note"), note: "Keep" }, { ...row("tracked"), hasTimeSessions: true }, { ...row("done"), status: "completed" }],
    now: Temporal.Instant.from("2026-01-08T15:00:00Z"),
  });
  expect(result.generationWindow.startLocalDate).toBe("2026-01-03");
  expect(result.create).toEqual([]);
  expect(deleteIds(result)).toEqual(["bare"]);
});

describe("normalizeOccurrenceScheduleGraph", () => {
  const compatibilitySchedule = {
    id: null,
    recurrenceRule: { frequency: "weekly" as const, interval: 1, daysOfWeek: ["friday" as const] },
    timeEntries: [{ id: null, scheduleId: null, kind: "exact" as const, preset: null, startTime: "11:30", endTime: null, sortOrder: 0 }],
    sortOrder: 0,
  };

  it("returns a typed repairable result for one legacy-compatible empty schedule", () => {
    expect(normalizeOccurrenceScheduleGraph({ schedules: [{ ...compatibilitySchedule, id: "schedule-empty", timeEntries: [] }], compatibilitySchedule })).toEqual({
      status: "repairable",
      reason: "single_empty_schedule",
      repairedSchedule: {
        ...compatibilitySchedule,
        id: "schedule-empty",
        timeEntries: [expect.objectContaining({ id: null, scheduleId: "schedule-empty", startTime: "11:30" })],
      },
    });
  });

  it("rejects an ambiguous multi-schedule graph instead of filtering the empty schedule", () => {
    const schedules = [
      { ...compatibilitySchedule, id: "schedule-valid" },
      { ...compatibilitySchedule, id: "schedule-empty", timeEntries: [], sortOrder: 1 },
    ];
    expect(normalizeOccurrenceScheduleGraph({ schedules, compatibilitySchedule })).toEqual({ status: "invalid", reason: "ambiguous_empty_schedule" });
  });
});

describe("planOccurrenceRepair", () => {
  it("repairs missing weekly Fridays from the stable local anchor while preserving existing status", () => {
    const friday: OccurrenceGenerationSchedule["recurrenceRule"] = { frequency: "weekly", interval: 1, daysOfWeek: ["friday"] };
    const behavior = withBehavior({
      recurrenceRule: friday,
      schedules: [{ ...schedule("schedule-friday", 0, { id: "slot-friday", startTime: "11:30" }, friday), anchorDate: "2026-06-26" }],
      scheduleSlots: [],
      createdAt: "2026-06-26T12:00:00Z",
    });
    const completed = {
      ...existingOccurrence("completed-2026-06-26", "2026-06-26T15:30:00Z", "2026-06-26", "completed"),
      scheduleSlotId: "slot-friday",
      scheduleStartTime: "11:30",
    };
    const repair = (existingOccurrences: ExistingOccurrenceForGeneration[]) =>
      planOccurrenceRepair({ behavior, existingOccurrences, now: Temporal.Instant.from("2026-07-17T16:00:00Z"), repairStartLocalDate: "2026-06-26", horizonDays: 0 });

    const result = repair([completed]);
    expect(createdDays(result)).toEqual(["2026-07-03", "2026-07-10", "2026-07-17"]);
    expect(result.updateUnresolved).toEqual([]);
    expect(deleteIds(result)).toEqual([]);
    expect(repair([completed, ...stored(result, "repaired")]).create).toEqual([]);
  });
});

describe("planOccurrenceGeneration with Behaviors of Opportunity", () => {
  const added = (id: string, localDate: string, time = "14:00:00Z"): ExistingOccurrenceForGeneration => ({
    ...existingOccurrence(id, `${localDate}T${time}`, localDate),
    origin: "opportunity",
  });
  const unscheduled = withBehavior({ isOpportunity: true, recurrenceRule: null, schedules: [], scheduleSlots: [] });

  it("generates nothing for an opportunity Behavior with no schedule", () => {
    const result = plan({ behavior: unscheduled, horizonDays: 3 });
    expect(result.create).toEqual([]);
    expect(result.updateUnresolved).toEqual([]);
    expect(result.deleteUnresolved).toEqual([]);
  });

  it("never deletes or updates an added Occurrence of an unscheduled Behavior", () => {
    const result = plan({ behavior: unscheduled, existingOccurrences: [added("today", "2026-01-02", "17:00:00Z"), added("later", "2026-01-03")], horizonDays: 3 });
    expect(result.deleteUnresolved).toEqual([]);
    expect(result.updateUnresolved).toEqual([]);
  });

  it("keeps an added Occurrence through a schedule edit and still creates the scheduled one at the same time", () => {
    const sameTime = added("added-9am", "2026-01-03");
    const edited = plan({ behavior: atTime("10:00", { isOpportunity: true }), existingOccurrences: [sameTime], horizonDays: 1 });
    expect(deleteIds(edited)).toEqual([]);
    expect(edited.updateUnresolved.map(({ id }) => id)).toEqual([]);
    const sameIdentity = plan({ behavior: withBehavior({ isOpportunity: true }), existingOccurrences: [sameTime], horizonDays: 1 });
    expect(summarizeCreate(sameIdentity)).toContainEqual(at("2026-01-03"));
  });

  it("keeps added Occurrences when the Behavior ends, pauses or is archived", () => {
    const rows = [added("a", "2026-01-03"), added("b", "2026-01-04")];
    for (const change of [{ endOn: "2026-01-02" }, { pauseFromOn: "2026-01-03", pauseBackOn: "2026-01-10" }, { active: false }]) {
      expect(deleteIds(plan({ behavior: { ...unscheduled, ...change }, existingOccurrences: rows, horizonDays: 3 }))).toEqual([]);
    }
  });

  it("still removes the scheduled row an end stops, beside a kept added row", () => {
    const result = plan({
      behavior: withBehavior({ isOpportunity: true, endOn: "2026-01-02" }),
      existingOccurrences: [existingOccurrence("scheduled", "2026-01-03T14:00:00Z", "2026-01-03"), added("added", "2026-01-03")],
      horizonDays: 3,
    });
    expect(deleteIds(result)).toEqual(["scheduled"]);
  });

  it("accepts zero schedules only for an opportunity Behavior", () => {
    expect(normalizeOccurrenceScheduleGraph({ schedules: [], compatibilitySchedule: null, isOpportunity: true })).toEqual({ status: "valid", source: "persisted", schedules: [] });
    expect(normalizeOccurrenceScheduleGraph({ schedules: [], compatibilitySchedule: null })).toEqual({ status: "invalid", reason: "missing_schedule" });
  });
});
