import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readIntegrationDayTimeline } from "@/lib/services/integration-read.service";
import { INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS, validateOperationOutput } from "@cadence/core/integration";
import { readOperationHandlers, type ReadOperationName } from "@/lib/integrations/operations/read";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import type { AppSupabaseClient, BehaviorWithCategory } from "@/lib/db/behaviors.repo";
import type { Occurrence } from "@/lib/types/database";
import { getIntegrationAdherenceReview } from "@/lib/services/integration-adherence.service";
import { getIntegrationDay } from "@/lib/services/integration-day.service";
import { getIntegrationNeedsDecision } from "@/lib/services/integration-needs-decision.service";
import { periodsOverlappingRange, type PeriodRecord } from "@cadence/core/resolvers/period.resolver";

const mocks = vi.hoisted(() => ({
  account: vi.fn(), occurrences: vi.fn(), categories: vi.fn(), occurrence: vi.fn(),
  events: vi.fn(), sessions: vi.fn(), references: vi.fn(), fresh: vi.fn(), sync: vi.fn(), dayNotes: vi.fn(), dayNote: vi.fn(),
  periods: vi.fn(), period: vi.fn(),
}));
vi.mock("@/lib/services/period.service", () => ({ listPeriodsForUser: mocks.periods }));
vi.mock("@/lib/db/periods.repo", () => ({ getPeriod: mocks.period }));
vi.mock("@/lib/db/dayNotes.repo", () => ({ listDayNotesInRange: mocks.dayNotes, listAllDayNotes: () => mocks.dayNotes() }));
vi.mock("@/lib/services/behavior.service", () => ({ getBehaviorReadDataForUser: mocks.account }));
vi.mock("@/lib/services/occurrence.service", () => ({ ensureUserOccurrencesFresh: mocks.fresh }));
vi.mock("@/lib/services/occurrence-sync-state.service", () => ({ readOccurrenceSyncState: mocks.sync }));
vi.mock("@/lib/db/integration-read.repo", () => ({ readIntegrationOccurrences: mocks.occurrences, readIntegrationCategories: mocks.categories, readIntegrationDayNote: mocks.dayNote }));
vi.mock("@/lib/db/occurrences.repo", () => ({ getOccurrenceById: mocks.occurrence }));
vi.mock("@/lib/db/occurrenceStatusEvents.repo", () => ({ listOccurrenceStatusEventsByOccurrenceIds: mocks.events }));
vi.mock("@/lib/db/timeSessions.repo", () => ({ listTimeSessionsForOccurrence: mocks.sessions }));
vi.mock("@/lib/db/integration.repo", () => ({ listExternalReferences: mocks.references }));

const id = (n: number) => `00000000-1111-4111-8111-${n.toString().padStart(12, "0")}`;
const at = "2026-03-08T07:30:00Z";
const context: IntegrationContext = {
  supabase: {} as IntegrationContext["supabase"], userId: id(1), now: new Date(at),
  tokenExpiresAt: new Date("2026-03-08T07:35:00Z"),
  actor: { channel: "mcp", clientId: "test-client", clientLabel: "Test", grantId: id(2), grantedScopes: ["cadence.read"] },
};
function behavior(overrides: Partial<BehaviorWithCategory> = {}): BehaviorWithCategory {
  const slot = { id: id(12), user_id: id(1), behavior_id: id(10), behavior_schedule_id: id(11), kind: "exact", preset: null,
    start_time: "09:00:00", end_time: null, sort_order: 0, created_at: at, updated_at: at };
  return { id: id(10), user_id: id(1), category_id: id(20), category: { id: id(20), name: "Health" }, title: "Walk",
    description: "Outside", location_text: "Park", recurrence_rule: { frequency: "daily", interval: 1 },
    scheduled_time: "09:00:00", timezone: "America/New_York", browser_reminder_enabled: true,
    email_reminder_enabled: false, reminder_offset_minutes: 0, active: true, archived_at: null,
    auto_archived_at: null, end_on: null, end_time: null, pause_from_on: null, pause_from_time: null, pause_back_on: null, default_duration_minutes: 20, archive_notes: [],
    current_configuration_event_id: id(13), created_at: at, updated_at: "2026-03-08T07:30:00.123456+00:00",
    schedule_slots: [slot], schedules: [{ id: id(11), user_id: id(1), behavior_id: id(10), recurrence_rule: { frequency: "daily", interval: 1 }, sort_order: 0,
      created_at: at, updated_at: at, schedule_slots: [slot] }], ...overrides };
}
function occurrence(n: number, overrides: Partial<Occurrence> = {}): Occurrence {
  return { id: id(n), user_id: id(1), behavior_id: id(10), behavior_configuration_event_id: id(13),
    behavior_schedule_slot_id: id(12), completed_at: null, created_at: at, local_date: "2026-03-08", note: "Fresh air",
    schedule_end_time: null, schedule_kind: "exact", schedule_preset: null, schedule_range_identity: null,
    schedule_start_time: "09:00:00", scheduled_for: "2026-03-08T13:00:00Z", status: "unresolved", status_marked_at: null, updated_at: at, ...overrides };
}
function period(n: number, overrides: Partial<PeriodRecord> = {}): PeriodRecord {
  return { id: id(n), user_id: id(1), label: "Sick", start_on: "2026-03-06", end_on: "2026-03-09", note: "Flu note",
    revision: 2, created_at: at, updated_at: at, ...overrides };
}
let behaviors: BehaviorWithCategory[];
let occurrences: Occurrence[];
let periods: PeriodRecord[];
const range = { start_local_date: "2026-03-01", end_local_date: "2026-03-10" };

beforeEach(() => {
  vi.clearAllMocks(); behaviors = [behavior()]; occurrences = [occurrence(30)]; periods = [period(70)];
  mocks.periods.mockImplementation(async (_client, _user, range?: { from: string; to: string }) =>
    range ? periodsOverlappingRange(periods, range.from, range.to) : [...periods]);
  mocks.period.mockImplementation(async (_client, _user, periodId) => periods.find((row) => row.id === periodId) ?? null);
  mocks.account.mockImplementation(async () => ({ behaviors, profileTimezone: "America/New_York" }));
  mocks.occurrences.mockImplementation(async (_client, _user, range) => occurrences.filter((row) => !range || (row.local_date >= range.startLocalDate && row.local_date <= range.endLocalDate)));
  mocks.occurrence.mockImplementation(async (_client, _user, id) => occurrences.find((row) => row.id === id) ?? null);
  mocks.categories.mockResolvedValue([{ id: id(20), user_id: id(1), name: "Health", description: null, sort_order: 1, created_at: at, updated_at: at }]);
  mocks.references.mockResolvedValue(new Map([[id(10), "external-walk"]]));
  mocks.events.mockResolvedValue([{ id: id(40), user_id: id(1), previous_status: null, status: "unresolved", status_semantics: "system_rule_declared",
    source_capture_method: "system_generated", recorded_at: at, effective_at: null, local_date: "2026-03-08", timezone: "America/New_York" },
    { id: id(41), user_id: id(1), previous_status: "not_completed", status: "not_completed", status_semantics: "explicit_user_correction",
      source_capture_method: "manual_tap", recorded_at: at, effective_at: at, local_date: "2026-03-08", timezone: "America/New_York", reason_code: "not_done:low_energy" }]);
  mocks.sessions.mockResolvedValue([{ id: id(50), user_id: id(1), started_at: "2026-03-08T07:00:00Z", stopped_at: "2026-03-08T07:10:00Z" }]);
  mocks.fresh.mockResolvedValue({ synced: true });
  mocks.dayNotes.mockResolvedValue([
    { id: id(60), user_id: id(1), local_date: "2026-03-08", note: "Travel day", revision: 2, created_at: at, updated_at: at },
    { id: id(61), user_id: id(1), local_date: "2026-03-07", note: null, revision: 3, created_at: at, updated_at: at },
  ]);
  mocks.dayNote.mockImplementation(async (_client, _user, noteId) => ((await mocks.dayNotes()) as { id: string }[]).find((row) => row.id === noteId) ?? null);
  mocks.sync.mockResolvedValue({ stale: false, timezone: "America/New_York", last_synced_local_date: "2026-03-08", synced_through_local_date: "2026-04-07" });
});

const inputs: Record<ReadOperationName, unknown> = {
  get_account_context: {}, list_behaviors: {}, get_behavior: { behavior_id: id(10) }, list_categories: {},
  get_timeline: {}, list_occurrences: range, get_occurrence: { occurrence_id: id(30) }, get_adherence_summary: range,
  list_day_notes: range, list_periods: range, search: { query: "air" }, fetch: { id: `occurrence:${id(30)}` },
};
function assertAllowed(value: unknown): void {
  if (Array.isArray(value)) { value.forEach(assertAllowed); return; }
  if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) {
    for (const forbidden of INTEGRATION_FORBIDDEN_OUTPUT_FIELD_FRAGMENTS) expect(key).not.toContain(forbidden);
    assertAllowed(child);
  }
}

describe("correctness audit", () => {
  it("counts only outstanding decisions in the Cadence day view", async () => {
    occurrences = [occurrence(31, {
      local_date: "2026-03-07",
      scheduled_for: "2026-03-07T14:00:00Z",
      status: "completed",
      completed_at: at,
      status_marked_at: at,
    })];

    const day = await getIntegrationDay(context, {});
    expect(day.needs_decision).toEqual({ count: 0, truncated: false });
  });

  it("counts routine steps once in the MCP adherence summary", async () => {
    const parentId = id(10);
    const childId = id(14);
    behaviors = [
      behavior({ id: parentId, title: "Morning routine" }),
      behavior({ id: childId, parent_behavior_id: parentId, title: "Walk" }),
    ];
    occurrences = [
      occurrence(30, { behavior_id: parentId, status: "completed", completed_at: at, status_marked_at: at }),
      occurrence(31, { behavior_id: childId, status: "not_completed", status_marked_at: at }),
    ];

    const result = await readOperationHandlers.get_adherence_summary(context, range);
    expect(result).toMatchObject({
      ok: true,
      value: {
        overall: { completed: 0, not_completed: 1, adherence_rate: 0 },
        period_split: { inside: { completed: 0, not_completed: 1, adherence_rate: 0 } },
      },
    });
    // The view's review is the same summary (Ticket 436), ending on the account's own today:
    // 07:30Z is still March 8 in New York. The parent has no row of its own.
    const { overall, period_split } = (result as { value: { overall: object; period_split: object } }).value;
    expect(await getIntegrationAdherenceReview(context, { days: 8 })).toMatchObject({
      today_local_date: "2026-03-08", start_local_date: "2026-03-01", end_local_date: "2026-03-08", days: 8, overall, period_split,
      behaviors: [{ behavior_id: childId, behavior_title: "Walk", not_completed: 1 }],
    });
  });
});

describe("integration read handlers", () => {
  for (const name of Object.keys(inputs) as ReadOperationName[]) {
    it(`${name} returns a contract-valid allowlisted result`, async () => {
      // Excluded nested data cannot pass through even if a repository accidentally returns it.
      Object.assign(behaviors[0], { email_address: "private@example.test", calendar_events: [{ title: "private" }], travel_settings: { latitude: 1 }, daily_brief: "private", import_run_id: id(90) });
      Object.assign(occurrences[0], { push_subscriptions: ["private"], access_token: "private" });
      const result = await readOperationHandlers[name](context, inputs[name]);
      expect(result.ok, JSON.stringify(result)).toBe(true);
      if (!result.ok) return;
      expect(validateOperationOutput(name, result.value).ok).toBe(true);
      assertAllowed(result.value);
      if (name === "fetch") assertAllowed(JSON.parse((result.value as { text: string }).text));
      expect(JSON.stringify(result.value)).not.toContain("private");
      expect(JSON.stringify(result.value)).not.toContain(context.userId);
    });
    it(`${name} checks read scope before accessing data`, async () => {
      const result = await readOperationHandlers[name]({ ...context, actor: { ...context.actor, grantedScopes: ["cadence.behaviors.write"] } }, inputs[name]);
      expect(result).toMatchObject({ ok: false, error: { code: "insufficient_scope" } });
      expect(mocks.account).not.toHaveBeenCalled(); expect(mocks.categories).not.toHaveBeenCalled();
    });
  }

  it.each([
    ["2026-03-08T04:59:59Z", "2026-03-07", "23:59"],
    ["2026-03-08T05:00:00Z", "2026-03-08", "00:00"],
    ["2026-03-08T06:59:59Z", "2026-03-08", "01:59"],
    ["2026-03-08T07:00:00Z", "2026-03-08", "03:00"],
    ["2026-11-01T05:30:00Z", "2026-11-01", "01:30"],
    ["2026-11-01T06:30:00Z", "2026-11-01", "01:30"],
  ])("uses account midnight and DST for %s", async (instant, today, time) => {
    expect(await readOperationHandlers.get_account_context({ ...context, now: new Date(instant) }, {})).toMatchObject({ ok: true, value: { today_local_date: today, local_time: time } });
  });

  it("reads the day note's revision and, for today only, the running opportunities by title (Ticket 437)", async () => {
    const opportunity = (n: number, title: string, extra: object = {}) => behavior({ id: id(n), title, is_opportunity: true, ...extra } as Partial<BehaviorWithCategory>);
    behaviors = [behavior(), opportunity(12, "Walk"), opportunity(13, "Call Mom"), opportunity(14, "Archived", { active: false }), opportunity(15, "Ended", { end_on: "2026-03-01" })];
    const today = await readIntegrationDayTimeline(context);
    expect(today.opportunities.map((row) => row.title)).toEqual(["Call Mom", "Walk"]);
    expect(today.dayNoteRevision).toMatch(/^2026-/);
    const earlier = await readIntegrationDayTimeline(context, "2026-03-07");
    expect(earlier.opportunities).toEqual([]);
    // A cleared note keeps its revision; a date with no row has none.
    expect(earlier).toMatchObject({ dayNoteRevision: expect.any(String), days: [{ day_note: null }] });
    expect((await readIntegrationDayTimeline(context, "2026-03-06")).dayNoteRevision).toBeNull();
  });

  it("derives Needs decision and retains today's decisions like the web Timeline", async () => {
    occurrences = [occurrence(31, { local_date: "2026-03-07" }), occurrence(32, { local_date: "2026-03-06", status: "completed", status_marked_at: "2026-03-08T06:00:00Z" }), occurrence(33, { local_date: "2026-03-05", status: "completed", status_marked_at: "2026-03-07T06:00:00Z" }), occurrence(30)];
    const result = await readOperationHandlers.get_timeline(context, { start_local_date: "2026-03-07", days: 2 });
    expect(result).toMatchObject({ ok: true, value: { needs_decision: { occurrences: [
      { id: id(31), needs_decision: true }, { id: id(32), needs_decision: false },
    ], total_count: 2, truncated: false }, days: [{ local_date: "2026-03-07", is_today: false }, { local_date: "2026-03-08", is_today: true }] } });
  });

  it("pages the same list for show_needs_decision, newest day first, counting only what is left (Ticket 434)", async () => {
    occurrences = [occurrence(31, { local_date: "2026-03-07" }), occurrence(32, { local_date: "2026-03-06", status: "completed", status_marked_at: "2026-03-08T06:00:00Z" }),
      occurrence(33, { local_date: "2026-03-05", status: "completed", status_marked_at: "2026-03-07T06:00:00Z" }), occurrence(34, { local_date: "2026-03-04" }), occurrence(30)];
    const first = await getIntegrationNeedsDecision(context, { max_days: 2 });
    expect(first).toMatchObject({ total_count: 2, has_more_days: true, next_before_local_date: "2026-03-06", lookback_start_local_date: "2025-12-08",
      days: [{ local_date: "2026-03-07", occurrences: [{ id: id(31) }] }, { local_date: "2026-03-06", occurrences: [{ id: id(32), status: "completed" }] }] });
    expect(await getIntegrationNeedsDecision(context, { before_local_date: "2026-03-06" })).toMatchObject({
      total_count: 2, has_more_days: false, next_before_local_date: null, days: [{ local_date: "2026-03-04", occurrences: [{ id: id(34) }] }] });
  });

  it.each([[1, 100, false], [100, 1, false], [101, 0, true]])(
    "counts %i outstanding rows when %i decisions from today remain visible",
    async (unresolved, resolved, truncated) => {
      occurrences = Array.from({ length: unresolved + resolved }, (_, index) => occurrence(100 + index, {
        local_date: "2026-03-07", status: index < unresolved ? "unresolved" : "completed",
        status_marked_at: index < unresolved ? null : at,
      }));
      const day = await getIntegrationDay(context, {});
      expect(day.needs_decision).toEqual({ count: Math.min(unresolved, 100), truncated });
    },
  );

  it("counts a filtered parent's standalone history only on days without a step", async () => {
    behaviors.push(behavior({ id: id(14), parent_behavior_id: id(10) }));
    occurrences = [
      occurrence(30, { local_date: "2026-03-07", status: "completed" }),
      occurrence(31, { status: "not_completed" }),
      occurrence(32, { behavior_id: id(14), status: "completed" }),
    ];
    const summary = await readOperationHandlers.get_adherence_summary(context, { ...range, behavior_ids: [id(10)] });
    expect(summary).toMatchObject({ ok: true, value: {
      overall: { completed: 1, not_completed: 0 }, behaviors: [{ behavior_id: id(10), completed: 1, not_completed: 0 }],
    } });
  });

  it("keeps archived definitions and history readable but hides them from Timeline", async () => {
    behaviors[0].active = false; behaviors[0].archived_at = at;
    behaviors[0].archive_notes = [{ id: id(55), archived_at: at, note: "Season over", updated_at: at }];
    expect(await readOperationHandlers.get_behavior(context, inputs.get_behavior)).toMatchObject({ ok: true, value: { behavior: { state: "archived", revision: "2026-03-08T07:30:00.123456Z", external_ref: "external-walk" } } });
    expect(await readOperationHandlers.list_behaviors(context, { state: "active" })).toMatchObject({ ok: true, value: { behaviors: [] } });
    expect(await readOperationHandlers.list_occurrences(context, range)).toMatchObject({ ok: true, value: { occurrences: [{ id: id(30) }] } });
    expect(await readOperationHandlers.get_timeline(context, {})).toMatchObject({ ok: true, value: { days: [{ occurrences: [] }] } });
  });

  it("uses stable keyset pagination after a row disappears or an earlier row is inserted", async () => {
    occurrences = [occurrence(33), occurrence(31), occurrence(32)];
    const first = await readOperationHandlers.list_occurrences(context, { ...range, page_size: 1 });
    expect(first.ok).toBe(true); if (!first.ok) return;
    expect(first.value.occurrences.map((row) => row.id)).toEqual([id(31)]);
    occurrences = [occurrence(30), occurrence(33), occurrence(32)];
    const second = await readOperationHandlers.list_occurrences(context, { ...range, page_size: 2, cursor: first.value.next_cursor });
    expect(second).toMatchObject({ ok: true, value: { occurrences: [{ id: id(32) }, { id: id(33) }], next_cursor: null } });
    expect(await readOperationHandlers.list_occurrences(context, { ...range, statuses: ["completed"], cursor: first.value.next_cursor })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await readOperationHandlers.list_occurrences({ ...context, userId: id(99) }, { ...range, cursor: first.value.next_cursor })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  });

  it("supports inclusive changed-since reads and intersecting filters", async () => {
    occurrences = [occurrence(30, { local_date: "2026-03-07" }), occurrence(31, { updated_at: "2026-03-07T00:00:00Z" }), occurrence(32, { status: "completed" })];
    expect(await readOperationHandlers.list_occurrences(context, { ...range, updated_since: at, needs_decision_only: true, statuses: ["unresolved"], behavior_ids: [id(10)] })).toMatchObject({ ok: true, value: { occurrences: [{ id: id(30) }] } });
  });

  it("applies the midnight Needs decision boundary to Occurrences", async () => {
    occurrences = [occurrence(30, { local_date: "2026-03-07" })];
    expect(await readOperationHandlers.get_occurrence({ ...context, now: new Date("2026-03-08T04:59:59Z") }, inputs.get_occurrence))
      .toMatchObject({ ok: true, value: { occurrence: { needs_decision: false } } });
    expect(await readOperationHandlers.get_occurrence({ ...context, now: new Date("2026-03-08T05:00:00Z") }, inputs.get_occurrence))
      .toMatchObject({ ok: true, value: { occurrence: { needs_decision: true } } });
  });

  it("paginates categories and Behaviors and rejects cross-operation cursors", async () => {
    behaviors = [behavior({ id: id(11) }), behavior({ id: id(10) })];
    const first = await readOperationHandlers.list_behaviors(context, { page_size: 1 });
    expect(first).toMatchObject({ ok: true, value: { behaviors: [{ id: id(10) }] } });
    if (!first.ok) return;
    expect(await readOperationHandlers.list_behaviors(context, { page_size: 1, cursor: first.value.next_cursor }))
      .toMatchObject({ ok: true, value: { behaviors: [{ id: id(11) }], next_cursor: null } });
    expect(await readOperationHandlers.list_categories(context, { cursor: first.value.next_cursor }))
      .toMatchObject({ ok: false, error: { code: "invalid_input" } });
    mocks.categories.mockResolvedValue([2, 1].map((n) => ({ id: id(20 + n), name: `Category ${n}`, description: null, sort_order: n, created_at: at, updated_at: at })));
    const categories = await readOperationHandlers.list_categories(context, { page_size: 1 });
    expect(categories).toMatchObject({ ok: true, value: { categories: [{ id: id(21) }] } });
    if (!categories.ok) return;
    expect(await readOperationHandlers.list_categories(context, { cursor: categories.value.next_cursor }))
      .toMatchObject({ ok: true, value: { categories: [{ id: id(22) }], next_cursor: null } });
  });

  it("runs only occurrence freshness maintenance and reports concurrent stale coverage honestly", async () => {
    mocks.sync.mockResolvedValue({ stale: true });
    const result = await readOperationHandlers.get_account_context(context, {});
    expect(result).toMatchObject({ ok: true, value: { freshness: { occurrences_generated_through: null } } });
    expect(mocks.fresh).toHaveBeenCalledWith(context.supabase, context.userId, {
      now: Temporal.Instant.from(at), timezone: "America/New_York", behaviors,
      horizonDays: 30, planReminderDeliveries: false,
    });
  });

  it("returns a stable account identity per client, independent of grant", async () => {
    const a = await readOperationHandlers.get_account_context(context, {});
    const b = await readOperationHandlers.get_account_context({ ...context, actor: { ...context.actor, grantId: id(99) } }, {});
    const c = await readOperationHandlers.get_account_context({ ...context, actor: { ...context.actor, clientId: "other" } }, {});
    expect(a).toEqual(b); expect(c).not.toEqual(a);
  });

  it("counts the selected range, including archived Behaviors, excluding Unresolved from adherence", async () => {
    behaviors[0].active = false;
    occurrences = [occurrence(30, { status: "completed" }), occurrence(31, { status: "not_completed" }), occurrence(32), occurrence(33, { local_date: "2026-03-07" })];
    const result = await readOperationHandlers.get_adherence_summary(context, range);
    expect(result).toMatchObject({ ok: true, value: { overall: { completed: 1, not_completed: 1, unresolved: 2, needs_decision: 1, adherence_rate: 0.5 }, behaviors: [{ state: "archived", adherence_rate: 0.5 }] } });
    occurrences = [occurrence(30)];
    expect(await readOperationHandlers.get_adherence_summary(context, range)).toMatchObject({ ok: true, value: { overall: { adherence_rate: null } } });
  });

  it("rejects invalid input and every result cap instead of truncating", async () => {
    expect(await readOperationHandlers.list_behaviors(context, { page_size: 101 })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await readOperationHandlers.get_timeline(context, { days: 15 })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await readOperationHandlers.list_occurrences(context, { start_local_date: "2026-01-01", end_local_date: "2026-12-31" })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    occurrences = Array.from({ length: 101 }, (_, i) => occurrence(100 + i, { local_date: "2026-03-07" }));
    expect(await readOperationHandlers.get_timeline(context, {})).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    expect(await readOperationHandlers.search(context, { query: "air" })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    occurrences = [occurrence(30, { note: "x".repeat(100_000) })];
    expect(await readOperationHandlers.get_occurrence(context, inputs.get_occurrence)).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
  });

  it("keeps existing long notes unchanged and exposes full detail with seconds", async () => {
    occurrences[0].note = "n".repeat(3000);
    expect(await readOperationHandlers.get_occurrence(context, inputs.get_occurrence)).toMatchObject({ ok: true, value: { occurrence: { note: occurrences[0].note, status_history: [{ id: id(40), not_done_reason: null }, { id: id(41), not_done_reason: "low_energy" }], time_sessions: [{ duration_seconds: 600 }] } } });
  });

  it("returns not_found without exposing another account's record or error details", async () => {
    expect(await readOperationHandlers.get_behavior(context, { behavior_id: id(99) })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await readOperationHandlers.get_occurrence(context, { occurrence_id: id(99) })).toMatchObject({ ok: false, error: { code: "not_found" } });
    mocks.account.mockRejectedValue(new Error("secret database details"));
    expect(JSON.stringify(await readOperationHandlers.get_account_context(context, {}))).not.toContain("secret");
  });

  it("searches archive notes and fetches Behavior definitions as quoted data with absolute links", async () => {
    behaviors[0].archive_notes = [{ id: id(55), archived_at: at, note: "Winter rest", updated_at: at }];
    const search = await readOperationHandlers.search(context, { query: "Winter" });
    expect(search).toMatchObject({ ok: true, value: { results: [{ id: `behavior:${id(10)}`, url: `https://app.cadence-me.com/behaviors?behavior=${id(10)}` }] } });
    const fetched = await readOperationHandlers.fetch(context, { id: `behavior:${id(10)}` });
    expect(fetched.ok).toBe(true);
    if (fetched.ok) expect(JSON.parse(fetched.value.text)).toMatchObject({ title: "Walk", location_text: "Park", archive_notes: [{ note: "Winter rest" }] });
  });

  it("searches and fetches day notes as their own record kind, never cleared ones", async () => {
    const search = await readOperationHandlers.search(context, { query: "travel" });
    expect(search).toEqual({ ok: true, value: { results: [{ id: `day_note:${id(60)}`, title: "Day note for 2026-03-08", url: "https://app.cadence-me.com/timeline" }] } });
    mocks.account.mockClear();
    const fetched = await readOperationHandlers.fetch(context, { id: `day_note:${id(60)}` });
    expect(fetched).toMatchObject({ ok: true, value: { id: `day_note:${id(60)}`, metadata: { kind: "day_note", local_date: "2026-03-08" } } });
    if (fetched.ok) {
      expect(fetched.value.metadata).not.toHaveProperty("behavior_id");
      expect(JSON.parse(fetched.value.text)).toEqual({ id: id(60), local_date: "2026-03-08", note: "Travel day", revision: at, updated_at: at });
    }
    expect(mocks.account).not.toHaveBeenCalled();
    expect(await readOperationHandlers.fetch(context, { id: `day_note:${id(61)}` })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await readOperationHandlers.fetch(context, { id: `day_note:${id(99)}` })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  describe("Periods (Ticket 370)", () => {
    const summary = { id: id(70), label: "Sick", start_local_date: "2026-03-06", end_local_date: "2026-03-09", ongoing: false };
    const noteKeys = (value: unknown): string[] => Array.isArray(value) ? value.flatMap(noteKeys)
      : value && typeof value === "object" ? Object.entries(value).flatMap(([key, child]) => [...(key === "note" ? [key] : []), ...noteKeys(child)]) : [];

    it("returns the Periods that cover today as summaries without a note", async () => {
      periods = [period(70), period(71, { label: "Travel", start_on: "2026-03-08", end_on: null, note: "Lisbon" }),
        period(72, { label: "Later", start_on: "2026-03-09", end_on: null }), period(73, { label: "Over", start_on: "2026-03-01", end_on: "2026-03-07" })];
      const result = await readOperationHandlers.get_account_context(context, {});
      expect(result).toMatchObject({ ok: true, value: { more_active_periods: false, active_periods: [
        summary, { id: id(71), label: "Travel", start_local_date: "2026-03-08", end_local_date: null, ongoing: true },
      ] } });
      if (result.ok) expect(noteKeys(result.value)).toEqual([]);
      periods = [];
      expect(await readOperationHandlers.get_account_context(context, {})).toMatchObject({ ok: true, value: { active_periods: [], more_active_periods: false } });
    });

    it("lists the covering Periods on each Timeline day, with inclusive endpoints", async () => {
      const result = await readOperationHandlers.get_timeline(context, { start_local_date: "2026-03-05", days: 6, include_needs_decision: false });
      expect(result.ok).toBe(true); if (!result.ok) return;
      expect(result.value.days.map((day) => [day.local_date, day.periods.map((row) => row.id), day.more_periods])).toEqual([
        ["2026-03-05", [], false], ["2026-03-06", [id(70)], false], ["2026-03-07", [id(70)], false],
        ["2026-03-08", [id(70)], false], ["2026-03-09", [id(70)], false], ["2026-03-10", [], false],
      ]);
      expect(result.value.days[1].periods[0]).toEqual(summary);
      expect(noteKeys(result.value.days.map((day) => day.periods))).toEqual([]);
    });

    it("splits adherence by the union of covered dates and changes no existing number", async () => {
      behaviors = [behavior(), behavior({ id: id(14), title: "Read" })];
      occurrences = [
        occurrence(30, { local_date: "2026-03-05", status: "completed" }), occurrence(31, { local_date: "2026-03-06", status: "not_completed" }),
        occurrence(32, { local_date: "2026-03-07", status: "completed" }), occurrence(33, { local_date: "2026-03-08" }),
        occurrence(34, { local_date: "2026-03-10", status: "completed" }),
        occurrence(35, { local_date: "2026-03-07", status: "not_completed", behavior_id: id(14) }),
      ];
      periods = [];
      const without = await readOperationHandlers.get_adherence_summary(context, range);
      expect(without).toMatchObject({ ok: true, value: { period_split: null } });
      // Two overlapping Periods: 2026-03-07 is covered twice and counted once.
      periods = [period(70), period(71, { label: "Travel", start_on: "2026-03-07", end_on: "2026-03-08" })];
      const result = await readOperationHandlers.get_adherence_summary(context, range);
      expect(result.ok && without.ok).toBe(true); if (!result.ok || !without.ok) return;
      const { period_split: split, ...rest } = result.value;
      const { period_split: _none, ...before } = without.value;
      expect(_none).toBeNull();
      expect(rest).toEqual(before);
      expect(split).toMatchObject({
        periods: [summary, { id: id(71), label: "Travel" }], more_periods: false,
        inside: { completed: 1, not_completed: 2, unresolved: 1, needs_decision: 0, adherence_rate: 1 / 3 },
        outside: { completed: 2, not_completed: 0, unresolved: 0, needs_decision: 0, adherence_rate: 1 },
      });
      const sum = (key: "completed" | "not_completed" | "unresolved") => split!.inside[key] + split!.outside[key];
      expect([sum("completed"), sum("not_completed"), sum("unresolved")]).toEqual([rest.overall.completed, rest.overall.not_completed, rest.overall.unresolved]);
      // The split is computed after the behavior_ids filter.
      const filtered = await readOperationHandlers.get_adherence_summary(context, { ...range, behavior_ids: [id(14)] });
      expect(filtered).toMatchObject({ ok: true, value: { overall: { not_completed: 1, completed: 0 },
        period_split: { inside: { not_completed: 1, completed: 0, adherence_rate: 0 }, outside: { not_completed: 0, completed: 0, adherence_rate: null } } } });
    });

    it("returns full Periods from list_periods, earliest first, with the day-note revision form", async () => {
      periods = [period(71, { label: "Travel", start_on: "2026-03-08", end_on: null, note: null, updated_at: "2026-03-08T07:30:00.123456+00:00" }), period(70)];
      const result = await readOperationHandlers.list_periods(context, range);
      expect(result).toEqual({ ok: true, value: { timezone: "America/New_York", today_local_date: "2026-03-08", next_cursor: null, periods: [
        { ...summary, note: "Flu note", revision: at, updated_at: at },
        { id: id(71), label: "Travel", start_local_date: "2026-03-08", end_local_date: null, ongoing: true, note: null,
          revision: "2026-03-08T07:30:00.123456Z", updated_at: "2026-03-08T07:30:00.123456Z" },
      ] } });
      expect(await readOperationHandlers.list_periods(context, { start_local_date: "2026-03-10", end_local_date: "2026-03-20" }))
        .toMatchObject({ ok: true, value: { periods: [{ id: id(71) }] } });
      expect(await readOperationHandlers.list_periods(context, { start_local_date: "2026-01-01", end_local_date: "2027-01-02" }))
        .toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    });

    it("pages list_periods 40 at a time with a cursor bound to the account and range", async () => {
      periods = Array.from({ length: 95 }, (_, index) => period(1000 + index, { label: `Period ${index}` }));
      const seen: string[] = [];
      let cursor: string | null = null;
      const sizes: number[] = [];
      do {
        const pageResult = await readOperationHandlers.list_periods(context, { ...range, ...(cursor ? { cursor } : {}) });
        expect(pageResult.ok).toBe(true); if (!pageResult.ok) return;
        sizes.push(pageResult.value.periods.length);
        seen.push(...pageResult.value.periods.map((row) => row.id));
        cursor = pageResult.value.next_cursor;
      } while (cursor);
      expect(sizes).toEqual([40, 40, 15]);
      expect(new Set(seen).size).toBe(95);
      const first = await readOperationHandlers.list_periods(context, range);
      if (!first.ok) return;
      expect(await readOperationHandlers.list_periods(context, { start_local_date: "2026-03-02", end_local_date: "2026-03-10", cursor: first.value.next_cursor }))
        .toMatchObject({ ok: false, error: { code: "invalid_input" } });
      expect(await readOperationHandlers.list_periods({ ...context, userId: id(99) }, { ...range, cursor: first.value.next_cursor }))
        .toMatchObject({ ok: false, error: { code: "invalid_input" } });
    });

    it("keeps every read under the result cap with 500 overlapping Periods", async () => {
      const bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");
      // The most an account can hold, all covering every day read, with the longest label and note.
      periods = Array.from({ length: 500 }, (_, index) => period(2000 + index, {
        label: `${String(index).padStart(3, "0")} ${"L".repeat(56)}`, start_on: "2026-01-01", end_on: index % 2 ? null : "2026-12-31", note: "é".repeat(2000),
      }));
      const contextResult = await readOperationHandlers.get_account_context(context, {});
      expect(contextResult).toMatchObject({ ok: true, value: { more_active_periods: true } });
      if (contextResult.ok) expect(contextResult.value.active_periods).toHaveLength(20);

      const timeline = await readOperationHandlers.get_timeline(context, { start_local_date: "2026-03-01", days: 14, include_needs_decision: false });
      expect(timeline.ok, JSON.stringify(timeline).slice(0, 200)).toBe(true);
      if (timeline.ok) {
        expect(timeline.value.days).toHaveLength(14);
        for (const day of timeline.value.days) { expect(day.periods).toHaveLength(10); expect(day.more_periods).toBe(true); }
        expect(bytes(timeline.value)).toBeLessThan(100_000);
      }

      const adherence = await readOperationHandlers.get_adherence_summary(context, { start_local_date: "2026-01-01", end_local_date: "2026-12-31" });
      expect(adherence).toMatchObject({ ok: true, value: { period_split: { more_periods: true, inside: { unresolved: 1 }, outside: { unresolved: 0 } } } });
      if (adherence.ok) expect(adherence.value.period_split!.periods).toHaveLength(20);

      // Long notes: a page holds fewer than 40 Periods rather than passing the cap, and paging still reaches all 500.
      const seen = new Set<string>();
      let cursor: string | null = null;
      let pages = 0;
      do {
        const pageResult = await readOperationHandlers.list_periods(context, { start_local_date: "2026-03-01", end_local_date: "2026-03-31", ...(cursor ? { cursor } : {}) });
        expect(pageResult.ok, JSON.stringify(pageResult).slice(0, 200)).toBe(true); if (!pageResult.ok) return;
        expect(pageResult.value.periods.length).toBeGreaterThan(0);
        expect(pageResult.value.periods.length).toBeLessThanOrEqual(40);
        expect(bytes(pageResult.value)).toBeLessThan(100_000);
        for (const row of pageResult.value.periods) seen.add(row.id);
        cursor = pageResult.value.next_cursor;
        pages += 1;
      } while (cursor && pages < 600);
      expect(seen.size).toBe(500);
      for (const result of [contextResult, adherence]) if (result.ok) expect(bytes(result.value)).toBeLessThan(100_000);
    });

    it("keeps a 14-day Timeline under the result cap with 500 overlapping Periods whose labels are 60 four-byte characters", async () => {
      const label = (index: number) => String.fromCodePoint(0x1f600 + (index % 60)) + "\u{1F9E0}".repeat(59);
      periods = Array.from({ length: 500 }, (_, index) => period(3000 + index, { label: label(index), start_on: "2026-01-01", end_on: index % 2 ? null : "2026-12-31" }));
      expect([...periods[0].label]).toHaveLength(60);
      expect(Buffer.byteLength(periods[0].label, "utf8")).toBe(240);
      const timeline = await readOperationHandlers.get_timeline(context, { start_local_date: "2026-03-01", days: 14, include_needs_decision: false });
      expect(timeline.ok, JSON.stringify(timeline).slice(0, 200)).toBe(true);
      if (!timeline.ok) return;
      expect(validateOperationOutput("get_timeline", timeline.value).ok).toBe(true);
      expect(timeline.value.days).toHaveLength(14);
      for (const day of timeline.value.days) { expect(day.periods).toHaveLength(10); expect(day.more_periods).toBe(true); }
      expect(Buffer.byteLength(JSON.stringify(timeline.value), "utf8")).toBeLessThan(100_000);
      // The other embedded lists keep 20 and stay under the cap with the same labels.
      for (const result of [await readOperationHandlers.get_account_context(context, {}),
        await readOperationHandlers.get_adherence_summary(context, { start_local_date: "2026-01-01", end_local_date: "2026-12-31" })]) {
        expect(result.ok).toBe(true);
        if (result.ok) expect(Buffer.byteLength(JSON.stringify(result.value), "utf8")).toBeLessThan(100_000);
      }
    });

    it("searches Period labels only and never returns a Period note from search or fetch", async () => {
      periods = [period(70, { note: "zebra crossing incident" }), period(71, { label: "Zebra week", start_on: "2026-03-08", end_on: null, note: null })];
      // Text that appears only in a Period note matches nothing.
      expect(await readOperationHandlers.search(context, { query: "crossing" })).toEqual({ ok: true, value: { results: [] } });
      // A label matches, case-insensitively, and the result title holds the label and dates.
      expect(await readOperationHandlers.search(context, { query: "ZEBRA" })).toEqual({ ok: true, value: { results: [
        { id: `period:${id(71)}`, title: "Period: Zebra week (from 2026-03-08, ongoing)", url: "https://app.cadence-me.com/behaviors" },
      ] } });
      const fetched = await readOperationHandlers.fetch(context, { id: `period:${id(70)}` });
      expect(fetched).toMatchObject({ ok: true, value: { id: `period:${id(70)}`, title: "Period: Sick (2026-03-06 to 2026-03-09)", metadata: { kind: "period" } } });
      if (!fetched.ok) return;
      expect(JSON.parse(fetched.value.text)).toEqual({ ...summary, revision: at, updated_at: at });
      expect(JSON.stringify(fetched.value)).not.toContain("zebra");
      expect(JSON.stringify(fetched.value)).not.toContain("note");
      expect(fetched.value.metadata).not.toHaveProperty("behavior_id");
      expect(await readOperationHandlers.fetch(context, { id: `period:${id(99)}` })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});

function clientWithRows(count: number) {
  const rows = Array.from({ length: count }, (_, id) => ({ id: String(id) }));
  const query = {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
    lte: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    range: vi.fn(async (from: number, through: number) => ({ data: rows.slice(from, through + 1), error: null })),
  };
  return { query, client: { from: vi.fn(() => query) } as unknown as AppSupabaseClient };
}

// The service tests above mock this repository; these use the real one.
describe("integration read repository", () => {
  const repo = () => vi.importActual<typeof import("@/lib/db/integration-read.repo")>("@/lib/db/integration-read.repo");
  it("reads beyond PostgREST's page cap with owner and range filters on every page", async () => {
    const { client, query } = clientWithRows(1001);
    const { readIntegrationOccurrences } = await repo();
    expect(await readIntegrationOccurrences(client, "user-a", { startLocalDate: "2026-03-01", endLocalDate: "2026-03-31" })).toHaveLength(1001);
    expect(query.eq.mock.calls).toEqual([["user_id", "user-a"], ["user_id", "user-a"]]);
    expect(query.gte.mock.calls).toEqual([["local_date", "2026-03-01"], ["local_date", "2026-03-01"]]);
    expect(query.lte.mock.calls).toEqual([["local_date", "2026-03-31"], ["local_date", "2026-03-31"]]);
    expect(query.range.mock.calls).toEqual([[0, 999], [1000, 1999]]);
    expect(query.order).toHaveBeenCalledWith("id");
  });
  it("does not silently cap categories and propagates read failures", async () => {
    const { client, query } = clientWithRows(1001);
    const { readIntegrationCategories } = await repo();
    expect(await readIntegrationCategories(client, "user-a")).toHaveLength(1001);
    expect(query.eq).toHaveBeenCalledWith("user_id", "user-a");
    query.range.mockRejectedValueOnce(new Error("database unavailable"));
    await expect(readIntegrationCategories(client, "user-a")).rejects.toThrow("database unavailable");
  });
});
