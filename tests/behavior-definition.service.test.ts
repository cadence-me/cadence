import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearUserReadCache } from "../lib/cache/user-read-cache";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const BEHAVIOR_ID = "22222222-2222-4222-8222-222222222222";
const CATEGORY_ID = "33333333-3333-4333-8333-333333333333";
const SCHEDULE_SLOT_ID = "44444444-4444-4444-8444-444444444444";
const UPDATED_AT = "2026-07-09T18:30:00.000Z";
const LOADED_AT = "2026-06-26T12:00:00Z";
const ODD_SPACE = { title: "\t Brush teeth　", description: " Evening routine " };

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  requireCurrentUserId: vi.fn(),
  getBehaviorById: vi.fn(),
  getProfileTimezone: vi.fn(),
  listUserBehaviors: vi.fn(),
  updateBehavior: vi.fn(),
  createBehaviorWithAtomicScheduleGraph: vi.fn(),
  updateBehaviorWithAtomicScheduleGraph: vi.fn(),
  syncUserOccurrencesAndReminders: vi.fn(),
  reportMonitoringError: vi.fn(),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/auth/current-user", () => ({ requireCurrentUserId: mocks.requireCurrentUserId }));
vi.mock("@/lib/db/behaviors.repo", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBehaviorById: mocks.getBehaviorById,
  getProfileTimezone: mocks.getProfileTimezone,
  listUserBehaviors: mocks.listUserBehaviors,
  updateBehavior: mocks.updateBehavior,
}));
vi.mock("@/lib/services/occurrence.service", () => ({ syncUserOccurrencesAndReminders: mocks.syncUserOccurrencesAndReminders }));
vi.mock("@/lib/monitoring/privacy-safe-events", () => ({ reportMonitoringError: mocks.reportMonitoringError }));
vi.mock("@/lib/db/behaviorDefinitionEvents.repo", () => ({
  createBehaviorWithDefinitionEvent: vi.fn(),
  createBehaviorWithAtomicScheduleGraph: mocks.createBehaviorWithAtomicScheduleGraph,
  updateBehaviorWithDefinitionEvent: vi.fn(),
  updateBehaviorWithAtomicScheduleGraph: mocks.updateBehaviorWithAtomicScheduleGraph,
}));

const service = () => import("../lib/services/behavior.service");

beforeEach(() => {
  clearUserReadCache();
  vi.clearAllMocks();
  mocks.createClient.mockResolvedValue({ from: vi.fn() });
  mocks.requireCurrentUserId.mockResolvedValue(USER_ID);
  mocks.getProfileTimezone.mockResolvedValue("America/New_York");
  mocks.syncUserOccurrencesAndReminders.mockResolvedValue([]);
});
afterEach(() => vi.useRealTimers());

describe("updateBehaviorFromFormData definition history", () => {
  beforeEach(() => {
    mocks.getBehaviorById.mockResolvedValue(storedBehavior());
    mocks.listUserBehaviors.mockResolvedValue([storedBehavior()]);
    mocks.updateBehavior.mockImplementation(async (_s: unknown, _u: string, _b: string, update: Record<string, unknown>) =>
      ({ ...storedBehavior(), ...update, updated_at: UPDATED_AT }));
    mocks.updateBehaviorWithAtomicScheduleGraph.mockImplementation(async (_s: unknown, input: { behavior: Record<string, unknown> }) =>
      ({ ...storedBehavior(), ...input.behavior, updated_at: UPDATED_AT }));
    vi.useFakeTimers();
    vi.setSystemTime(new Date(UPDATED_AT));
  });

  const atomicCall = (expected: Record<string, unknown>) =>
    expect(mocks.updateBehaviorWithAtomicScheduleGraph).toHaveBeenCalledWith(expect.anything(), expect.objectContaining(expected));

  it("appends full previous and next text when normalized definition fields change", async () => {
    await (await service()).updateBehaviorFromFormData(updateFormData({ title: "Brush and floss", description: "Morning and evening routine" }));
    atomicCall({
      behaviorId: BEHAVIOR_ID,
      behavior: expect.objectContaining({ title: "Brush and floss", description: "Morning and evening routine" }),
      expectedDefinition: { title: "Brush teeth", description: "Evening routine" },
      expectedNormalizedDefinition: { title: "Brush teeth", description: "Evening routine" },
      definitionEventPlan: {
        previousTitle: "Brush teeth", nextTitle: "Brush and floss", previousDescription: "Evening routine",
        nextDescription: "Morning and evening routine", changedFields: ["title", "description"], recordedAt: UPDATED_AT, source: "manual", reason: null,
      },
      expectedScheduleGraph: [],
      expectedUpdatedAt: LOADED_AT,
      configurationEventPlan: expect.objectContaining({ changedFields: ["schedule_graph"], reasonCode: "behavior_edited", source: "manual" }),
      schedules: expect.any(Array),
    });
    expect(mocks.updateBehavior).not.toHaveBeenCalled();
    expect(mocks.syncUserOccurrencesAndReminders).toHaveBeenCalledWith(expect.anything(), USER_ID, { behaviors: [storedBehavior()], timezone: "America/New_York" });
  });

  it("does not append an event for a normalized definition no-op", async () => {
    mocks.getBehaviorById.mockResolvedValue(storedBehavior(ODD_SPACE));
    mocks.updateBehavior.mockImplementation(async (_s: unknown, _u: string, _b: string, update: Record<string, unknown>) =>
      ({ ...storedBehavior(ODD_SPACE), ...update, updated_at: UPDATED_AT }));
    await (await service()).updateBehaviorFromFormData(updateFormData({ title: "Brush teeth", description: "Evening routine" }));
    atomicCall({
      expectedDefinition: ODD_SPACE,
      expectedNormalizedDefinition: { title: "Brush teeth", description: "Evening routine" },
      definitionEventPlan: null,
      expectedScheduleGraph: [],
      expectedUpdatedAt: LOADED_AT,
      schedules: expect.any(Array),
      behavior: expect.objectContaining(ODD_SPACE),
    });
    expect(mocks.updateBehavior).not.toHaveBeenCalled();
    expect(mocks.syncUserOccurrencesAndReminders).toHaveBeenCalledOnce();
  });

  it("does not append an event for a schedule-only edit", async () => {
    await (await service()).updateBehaviorFromFormData(updateFormData({ scheduledTime: "08:30" }));
    atomicCall({ definitionEventPlan: null });
    atomicCall({ schedules: [expect.objectContaining({ slots: [expect.objectContaining({ start_time: "08:30" })] })] });
    expect(mocks.updateBehavior).not.toHaveBeenCalled();
    expect(mocks.syncUserOccurrencesAndReminders).toHaveBeenCalledOnce();
  });

  it("clears description in both the snapshot and its definition event", async () => {
    await (await service()).updateBehaviorFromFormData(updateFormData({ description: "" }));
    atomicCall({
      behavior: expect.objectContaining({ description: null }),
      definitionEventPlan: expect.objectContaining({ previousDescription: "Evening routine", nextDescription: null, changedFields: ["description"] }),
    });
  });

  it("passes the revision loaded by the browser to the atomic update", async () => {
    await (await service()).updateBehaviorFromFormData(updateFormData({ expectedUpdatedAt: "2026-06-25T12:00:00Z" }));
    atomicCall({ expectedUpdatedAt: "2026-06-25T12:00:00Z" });
  });

  it.each([
    ["does not replace schedules when the atomic definition update rolls back", { title: "Brush and floss" }, "Definition event insert failed.", "Definition event insert failed."],
    ["rejects a stale schedule-only edit before replacing schedules", { scheduledTime: "08:30" }, "Behavior definition changed after it was read.", "changed after it was read"],
  ])("%s", async (_name, fields, message, expected) => {
    mocks.updateBehaviorWithAtomicScheduleGraph.mockRejectedValueOnce(new Error(message));
    await expect((await service()).updateBehaviorFromFormData(updateFormData(fields))).rejects.toThrow(expected);
    if ("scheduledTime" in fields) atomicCall({ definitionEventPlan: null });
    expect(mocks.updateBehavior).not.toHaveBeenCalled();
    expect(mocks.syncUserOccurrencesAndReminders).not.toHaveBeenCalled();
  });
});

describe("createBehaviorFromFormData", () => {
  beforeEach(() => {
    mocks.createBehaviorWithAtomicScheduleGraph.mockResolvedValue(createdBehavior());
    mocks.getBehaviorById.mockResolvedValue(createdBehavior());
    mocks.listUserBehaviors.mockResolvedValue([createdBehavior()]);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(LOADED_AT));
  });

  it("returns a server-confirmed behavior view after creating the behavior", async () => {
    const result = await (await service()).createBehaviorFromFormData(createFormData());
    expect(result).toMatchObject({ id: BEHAVIOR_ID, title: "Brush teeth", categoryId: CATEGORY_ID, categoryName: "Grooming", scheduleSummary: "7:30 AM", active: true });
    expect(result.scheduleSlots).toEqual([expect.objectContaining({ id: SCHEDULE_SLOT_ID, kind: "exact", startTime: "07:30", label: "7:30 AM" })]);
    expect(mocks.createBehaviorWithAtomicScheduleGraph).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      behavior: expect.objectContaining({
        user_id: USER_ID, title: "Brush teeth", location_text: null, category_id: CATEGORY_ID, scheduled_time: "07:30", timezone: "America/New_York",
      }),
      definitionEventPlan: {
        previousTitle: null, nextTitle: "Brush teeth", previousDescription: null, nextDescription: "Evening routine",
        changedFields: ["title", "description"], recordedAt: "2026-06-26T12:00:00.000Z", source: "manual", reason: null,
      },
      configurationEventPlan: expect.objectContaining({
        eventKind: "baseline",
        changedFields: ["category_id", "location_text", "where_kind", "schedule_graph", "browser_reminder_enabled", "email_reminder_enabled",
          "reminder_offset_minutes", "active", "timezone", "end", "pause", "is_opportunity", "parent_behavior_id", "inherit_parent_schedule"],
        reasonCode: "behavior_created",
        source: "manual",
      }),
      schedules: [expect.objectContaining({
        recurrence_rule: { frequency: "daily", interval: 1 },
        sort_order: 0,
        slots: [expect.objectContaining({ start_time: "07:30", sort_order: 0 })],
      })],
    }));
    expect(mocks.getBehaviorById).toHaveBeenCalledWith(expect.anything(), USER_ID, BEHAVIOR_ID);
    expect(mocks.syncUserOccurrencesAndReminders).toHaveBeenCalledWith(expect.anything(), USER_ID, { behaviors: [createdBehavior()], timezone: "America/New_York" });
  });

  it("ignores an old tab timezone and reads the current profile without the cache", async () => {
    const { readCachedProfileTimezone } = await import("../lib/cache/stable-user-data.cache");
    await readCachedProfileTimezone({} as never, USER_ID);
    mocks.getProfileTimezone.mockResolvedValue("America/Los_Angeles");
    await (await service()).createBehaviorFromFormData(createFormData());
    expect(mocks.createBehaviorWithAtomicScheduleGraph).toHaveBeenCalledWith(
      expect.anything(), expect.objectContaining({ behavior: expect.objectContaining({ timezone: "America/Los_Angeles" }) }),
    );
  });

  it("returns a resavable fallback schedule row when the confirmed behavior has no slot rows", async () => {
    mocks.getBehaviorById.mockResolvedValue(createdBehavior({ schedule_slots: [] }));
    const result = await (await service()).createBehaviorFromFormData(createFormData());
    expect(result.scheduleSlots).toEqual([expect.objectContaining({ id: "", kind: "exact", startTime: "07:30", label: "7:30 AM" })]);
  });

  it("does not run follow-on writes when the atomic behavior graph create fails", async () => {
    mocks.createBehaviorWithAtomicScheduleGraph.mockRejectedValueOnce(new Error("Schedule slot insert failed."));
    await expect((await service()).createBehaviorFromFormData(createFormData())).rejects.toThrow("Schedule slot insert failed.");
    expect(mocks.getBehaviorById).not.toHaveBeenCalled();
    expect(mocks.syncUserOccurrencesAndReminders).not.toHaveBeenCalled();
  });
});

describe("post-write graph repair failure", () => {
  it.each(["create", "update"] as const)("keeps the committed %s successful and reports the repair failure", async (operation) => {
    const failure = new Error("reminder repair failed");
    const behavior = operation === "create" ? createdBehavior() : storedBehavior();
    mocks.getBehaviorById.mockResolvedValue(behavior);
    mocks.listUserBehaviors.mockResolvedValue([behavior]);
    mocks.createBehaviorWithAtomicScheduleGraph.mockResolvedValue(behavior);
    mocks.updateBehaviorWithAtomicScheduleGraph.mockImplementation(async (_s: unknown, input: { behavior: Record<string, unknown> }) =>
      ({ ...behavior, ...input.behavior, updated_at: UPDATED_AT }));
    mocks.syncUserOccurrencesAndReminders.mockRejectedValueOnce(failure);
    const { createBehaviorFromFormData, updateBehaviorFromFormData } = await service();
    if (operation === "create") {
      await expect(createBehaviorFromFormData(createFormData())).resolves.toMatchObject({ id: BEHAVIOR_ID, title: "Brush teeth" });
    } else {
      await expect(updateBehaviorFromFormData(updateFormData({ title: "Brush and floss", description: "Morning and evening routine" }))).resolves.toBeUndefined();
    }
    expect(mocks.reportMonitoringError).toHaveBeenCalledWith("behavior_graph_post_write_sync_failed", failure, { operation });
  });
});

function formData(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries({
    category_id: CATEGORY_ID, schedule_slot_count: "1", schedule_kind_0: "exact", recurrence_kind: "daily", daily_interval: "1",
    reminder_offset: "0", browser_reminder: "on", ...fields,
  })) form.set(name, value);
  return form;
}

const createFormData = () => formData({ title: "Brush teeth", description: "Evening routine", timezone: "America/New_York", schedule_exact_time_0: "07:30" });

function updateFormData(overrides: { title?: string; description?: string; expectedUpdatedAt?: string; scheduledTime?: string } = {}): FormData {
  return formData({
    behavior_id: BEHAVIOR_ID,
    expected_updated_at: overrides.expectedUpdatedAt ?? LOADED_AT,
    title: overrides.title ?? "Brush teeth",
    description: overrides.description ?? "Evening routine",
    schedule_exact_time_0: overrides.scheduledTime ?? "07:30",
    active: "on",
  });
}

function storedBehavior(overrides: Record<string, unknown> = {}) {
  return {
    id: BEHAVIOR_ID, user_id: USER_ID, category_id: CATEGORY_ID, title: "Brush teeth", description: "Evening routine",
    recurrence_rule: { frequency: "daily", interval: 1 }, scheduled_time: "07:30", timezone: "America/New_York",
    browser_reminder_enabled: true, email_reminder_enabled: false, reminder_offset_minutes: 0, active: true, archived_at: null,
    created_at: LOADED_AT, updated_at: LOADED_AT, category: { id: CATEGORY_ID, name: "Grooming" }, schedules: [], schedule_slots: [],
    ...overrides,
  };
}

/** The create flow's confirmed row: one exact slot and no `schedules` key. */
function createdBehavior(overrides: Record<string, unknown> = {}) {
  const { schedules: _schedules, ...behavior } = storedBehavior({
    schedule_slots: [{
      id: SCHEDULE_SLOT_ID, user_id: USER_ID, behavior_id: BEHAVIOR_ID, kind: "exact", preset: null, start_time: "07:30", end_time: null,
      sort_order: 0, created_at: LOADED_AT, updated_at: LOADED_AT,
    }],
    ...overrides,
  });
  void _schedules;
  return behavior;
}
