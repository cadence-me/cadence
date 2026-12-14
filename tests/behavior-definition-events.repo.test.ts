import { describe, expect, it, vi } from "vitest";
import { createBehaviorDefinitionEvent, createBehaviorWithAtomicScheduleGraph, createBehaviorWithDefinitionEvent, listBehaviorDefinitionEvents, updateBehaviorWithAtomicScheduleGraph, updateBehaviorWithDefinitionEvent } from "../lib/db/behaviorDefinitionEvents.repo";
import type { AppSupabaseClient } from "../lib/db/behaviors.repo";
import type { BehaviorDefinitionEvent, BehaviorConfigurationEvent } from "../lib/types/database";
import { createSupabaseMock, fail, ok, type QueryResult } from "./helpers/supabase-query-mock";
import { listBehaviorConfigurationEvents } from "../lib/db/behaviorConfigurationEvents.repo";
import { storedConfigurationEvent } from "./helpers/export-row-fixture";

describe("behavior-definition-events.repo", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111";
  const BEHAVIOR_ID = "22222222-2222-4222-8222-222222222222";
  const AT = "2026-07-09T18:30:00Z";
  const REMINDERS = { browser_reminder_enabled: true, email_reminder_enabled: false, reminder_offset_minutes: 0, active: true, archived_at: null };
  const DAILY = { recurrence_rule: { frequency: "daily", interval: 1 }, scheduled_time: "07:30" };
  const FRIDAY = { recurrence_rule: { frequency: "weekly", interval: 1, daysOfWeek: ["friday"] }, scheduled_time: "11:30" };
  const NEW_BEHAVIOR = { user_id: USER_ID, title: "Brush teeth", description: null, timezone: "America/New_York", ...REMINDERS };
  const EXPECTED = { expectedDefinition: { title: "Brush teeth", description: null }, expectedNormalizedDefinition: { title: "Brush teeth", description: null } };
  const RENAME_PLAN = () => ({ ...initialPlan(), previousTitle: "Brush teeth", nextTitle: "Brush and floss" });

  const rpcClient = (result: QueryResult) => {
    const mock = createSupabaseMock();
    mock.rpc.mockResolvedValue(result);
    return { rpc: mock.rpc, supabase: mock.client as unknown as AppSupabaseClient };
  };
  const pagedClient = (...results: QueryResult[]) => {
    const mock = createSupabaseMock({ behavior_definition_events: results });
    return { mock, supabase: mock.client as unknown as AppSupabaseClient };
  };

  describe("behavior definition events repository", () => {
    it("persists manual create, definition history, schedules, and stale state through one RPC", async () => {
      const behavior = storedBehaviorRow();
      const { rpc, supabase } = rpcClient(ok(behavior));
      await expect(createBehaviorWithAtomicScheduleGraph(supabase, {
        behavior: { ...NEW_BEHAVIOR, ...FRIDAY },
        definitionEventPlan: initialPlan(),
        configurationEventPlan: initialConfigurationPlan(),
        schedules: [weeklyFridaySchedule()],
      })).resolves.toEqual(behavior);
      expect(rpc).toHaveBeenCalledWith("create_behavior_with_schedule_graph", expect.objectContaining({
        schedule_graph: [expect.objectContaining({ time_entries: [expect.objectContaining({ start_time: "11:30" })] })],
      }));
    });

    it("binds an atomic manual update to exact definition, schedule, and row-version state", async () => {
      const { rpc, supabase } = rpcClient(ok(storedBehaviorRow({ title: "Brush and floss" })));
      const expectedScheduleGraph = [weeklyFridaySchedule()];
      await updateBehaviorWithAtomicScheduleGraph(supabase, {
        behaviorId: BEHAVIOR_ID,
        behavior: { title: "Brush and floss", description: null, ...FRIDAY, ...REMINDERS },
        ...EXPECTED,
        expectedScheduleGraph,
        expectedUpdatedAt: AT,
        definitionEventPlan: RENAME_PLAN(),
        configurationEventPlan: null,
        schedules: expectedScheduleGraph,
      });
      expect(rpc).toHaveBeenCalledWith("update_behavior_with_schedule_graph", expect.objectContaining({
        target_behavior_id: BEHAVIOR_ID,
        expected_updated_at: AT,
        expected_schedule_graph: expect.any(Array),
        schedule_graph: expect.any(Array),
      }));
    });

    it("persists behavior create and its pure initial-event plan through one RPC", async () => {
      const behavior = storedBehaviorRow();
      const { rpc, supabase } = rpcClient(ok(behavior));
      const result = await createBehaviorWithDefinitionEvent(supabase, {
        behavior: { ...NEW_BEHAVIOR, category_id: null, ...DAILY },
        definitionEventPlan: initialPlan(),
      });
      expect(result).toEqual(behavior);
      expect(rpc).toHaveBeenCalledWith("create_behavior_with_definition_event", expect.objectContaining({
        behavior_payload: expect.objectContaining({ title: "Brush teeth", timezone: "America/New_York" }),
        definition_event_plan: expect.objectContaining({ changed_fields: ["title"], recorded_at: AT }),
      }));
    });

    it("persists behavior update and its pure change-event plan through one RPC", async () => {
      const behavior = storedBehaviorRow({ title: "Brush and floss" });
      const { rpc, supabase } = rpcClient(ok(behavior));
      const result = await updateBehaviorWithDefinitionEvent(supabase, {
        behaviorId: BEHAVIOR_ID,
        behavior: { category_id: null, title: "Brush and floss", description: null, ...DAILY, ...REMINDERS },
        ...EXPECTED,
        definitionEventPlan: RENAME_PLAN(),
      });
      expect(result).toEqual(behavior);
      expect(rpc).toHaveBeenCalledWith("update_behavior_with_definition_event", expect.objectContaining({
        target_behavior_id: BEHAVIOR_ID,
        behavior_payload: expect.objectContaining({ title: "Brush and floss" }),
        expected_definition: { stored_title: "Brush teeth", stored_description: null, normalized_title: "Brush teeth", normalized_description: null },
        definition_event_plan: expect.objectContaining({ previous_title: "Brush teeth", next_title: "Brush and floss" }),
      }));
    });

    it("surfaces an atomic RPC failure to prevent follow-on service writes", async () => {
      const rpcError = new Error("Definition event constraint failed.");
      const { supabase } = rpcClient(fail(rpcError));
      await expect(updateBehaviorWithDefinitionEvent(supabase, {
        behaviorId: BEHAVIOR_ID,
        behavior: { title: "Brush and floss" },
        ...EXPECTED,
        definitionEventPlan: RENAME_PLAN(),
      })).rejects.toBe(rpcError);
    });

    it("sends imported created_at explicitly with an atomic baseline", async () => {
      const { rpc, supabase } = rpcClient(ok(storedBehaviorRow()));
      await createBehaviorWithDefinitionEvent(supabase, {
        behavior: { ...NEW_BEHAVIOR, ...DAILY, created_at: "2026-05-01T12:00:00Z" },
        definitionEventPlan: { ...initialPlan(), recordedAt: "2026-05-01T12:00:00Z", source: "import" },
      });
      expect(rpc).toHaveBeenCalledWith("create_behavior_with_definition_event", expect.objectContaining({
        behavior_payload: expect.objectContaining({ created_at: "2026-05-01T12:00:00Z" }),
        definition_event_plan: expect.objectContaining({ recorded_at: "2026-05-01T12:00:00Z", source: "import" }),
      }));
    });

    it("inserts an append-only definition event", async () => {
      const event = storedEvent();
      const { mock, supabase } = pagedClient(ok(event));
      const result = await createBehaviorDefinitionEvent(supabase, {
        user_id: USER_ID, behavior_id: BEHAVIOR_ID, previous_title: null, next_title: "Brush teeth", previous_description: null,
        next_description: null, changed_fields: ["title"], recorded_at: AT, source: "manual", reason: null,
      });
      expect(result).toEqual(event);
      expect(mock.from).toHaveBeenCalledWith("behavior_definition_events");
      expect(mock.builders[0]!.insert).toHaveBeenCalledWith(expect.objectContaining({ user_id: USER_ID, behavior_id: BEHAVIOR_ID, changed_fields: ["title"] }));
    });

    it("lists only the authenticated user's history in stable event order", async () => {
      const events = [storedEvent()];
      const { mock, supabase } = pagedClient(ok([{ id: events[0]!.id, recorded_at: events[0]!.recorded_at }]), ok(events));
      expect(await listBehaviorDefinitionEvents(supabase, USER_ID)).toEqual(events);
      const page = mock.builders[1]!;
      expect(page.eq).toHaveBeenCalledWith("user_id", USER_ID);
      expect(page.order).toHaveBeenNthCalledWith(1, "recorded_at", { ascending: true });
      expect(page.order).toHaveBeenNthCalledWith(2, "id", { ascending: true });
    });

    it("reads every definition event past the Data API cap with one fixed high-water", async () => {
      const events = Array.from({ length: 1_001 }, (_, index) => storedEvent({ id: definitionEventId(index) }));
      const { mock, supabase } = pagedClient(
        ok([{ id: events.at(-1)?.id, recorded_at: events.at(-1)?.recorded_at }]),
        ok(events.slice(0, 1_000)),
        ok(events.slice(1_000)),
      );
      const result = await listBehaviorDefinitionEvents(supabase, USER_ID);
      expect(result).toHaveLength(1_001);
      expect(result.at(-1)?.id).toBe(definitionEventId(1_000));
      expect(mock.builders[2]!.or).toHaveBeenCalledWith(
        `recorded_at.gt.${AT},and(recorded_at.eq.${AT},id.gt.${definitionEventId(999)})`,
      );
    });

    it("fails loudly when a later page is empty before the captured high-water", async () => {
      const firstPage = Array.from({ length: 1_000 }, (_, index) => storedEvent({ id: definitionEventId(index) }));
      const { supabase } = pagedClient(ok([{ id: definitionEventId(1_000), recorded_at: AT }]), ok(firstPage), ok([]));
      await expect(listBehaviorDefinitionEvents(supabase, USER_ID)).rejects.toThrow(
        "Behavior definition history pagination ended before the captured high-water event.",
      );
    });
  });

  function weeklyFridaySchedule() {
    return {
      id: null,
      recurrence_rule: { frequency: "weekly", interval: 1, daysOfWeek: ["friday"] },
      sort_order: 0,
      slots: [{ id: null, kind: "exact", preset: null, start_time: "11:30", end_time: null, sort_order: 0 }],
    };
  }

  function storedEvent(overrides: Partial<BehaviorDefinitionEvent> = {}): BehaviorDefinitionEvent {
    return {
      id: "33333333-3333-4333-8333-333333333333", user_id: USER_ID, behavior_id: BEHAVIOR_ID, previous_title: null, next_title: "Brush teeth",
      previous_description: null, next_description: null, changed_fields: ["title"], recorded_at: AT, source: "manual", reason: null,
      created_at: AT, updated_at: AT, ...overrides,
    };
  }

  const definitionEventId = (index: number) => `event-${String(index).padStart(4, "0")}`;

  function initialPlan() {
    return {
      previousTitle: null, nextTitle: "Brush teeth", previousDescription: null, nextDescription: null,
      changedFields: ["title"] as ("title" | "description")[], recordedAt: AT, source: "manual" as const, reason: null,
    };
  }

  function initialConfigurationPlan() {
    const changedFields = ["category_id", "schedule_graph", "browser_reminder_enabled", "email_reminder_enabled", "reminder_offset_minutes", "active", "timezone"] as const;
    return {
      eventKind: "baseline" as const,
      previousConfiguration: null,
      nextConfiguration: {
        categoryId: null,
        scheduleGraph: [{
          recurrenceRule: { frequency: "weekly", interval: 1, daysOfWeek: ["friday"] },
          sortOrder: 0,
          timeEntries: [{ kind: "exact", preset: null, startTime: "11:30:00", endTime: null, sortOrder: 0 }],
        }],
        browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true, timezone: "America/New_York",
      },
      changedFields: [...changedFields] as (typeof changedFields)[number][],
      recordedAt: AT, effectiveAt: AT, effectiveLocalDate: "2026-07-09", timezone: "America/New_York", source: "manual" as const,
      reasonCode: "behavior_created",
    };
  }

  function storedBehaviorRow(overrides: Record<string, unknown> = {}) {
    return { id: BEHAVIOR_ID, category_id: null, ...NEW_BEHAVIOR, ...DAILY, created_at: AT, updated_at: AT, ...overrides };
  }
});

describe("behavior-configuration-events.repo", () => {
  const USER_ID = "11111111-1111-4111-8111-111111111111";
  const RECORDED_AT = "2026-08-15T03:00:00Z";

  describe("behavior configuration events repository", () => {
    it("normalizes Mac-written snapshots while preserving hosted rows and pagination metadata", async () => {
      const snapshot = storedConfigurationEvent().next_configuration;
      const macSnapshot = {
        categoryId: snapshot.category_id,
        scheduleGraph: snapshot.schedule_graph.map((schedule) => ({
          recurrenceRule: schedule.recurrence_rule,
          sortOrder: schedule.sort_order,
          timeEntries: schedule.time_entries.map((entry) => ({
            kind: entry.kind,
            preset: entry.preset,
            startTime: entry.start_time,
            endTime: entry.end_time,
            sortOrder: entry.sort_order,
          })),
        })),
        browserReminderEnabled: snapshot.browser_reminder_enabled,
        emailReminderEnabled: snapshot.email_reminder_enabled,
        reminderOffsetMinutes: snapshot.reminder_offset_minutes,
        active: snapshot.active,
        timezone: snapshot.timezone,
      };
      const hosted = { ...storedEvent("event-0000"), previous_configuration: null };
      const mac = { ...storedEvent("event-0001"), previous_configuration: macSnapshot, next_configuration: macSnapshot };
      const from = vi
        .fn()
        .mockReturnValueOnce(queryBuilder({ data: [{ id: mac.id, recorded_at: RECORDED_AT }], error: null }))
        .mockReturnValueOnce(queryBuilder({ data: [hosted, mac], error: null }));

      const result = await listBehaviorConfigurationEvents({ from } as unknown as AppSupabaseClient, USER_ID);

      expect(result[0]).toEqual(hosted);
      expect(result[1]).toEqual({
        ...mac,
        previous_configuration: { ...snapshot, location_text: null },
        next_configuration: { ...snapshot, location_text: null },
      });
      expect(mac.next_configuration).toHaveProperty("scheduleGraph");
    });

    it("reads past the Data API row cap with a fixed high-water and keyset cursor", async () => {
      const events = Array.from({ length: 1_001 }, (_, index) => storedEvent(`event-${String(index).padStart(4, "0")}`));
      const highWaterBuilder = queryBuilder({ data: [{ id: events[1_000].id, recorded_at: RECORDED_AT }], error: null });
      const firstPageBuilder = queryBuilder({ data: events.slice(0, 1_000), error: null });
      const secondPageBuilder = queryBuilder({ data: events.slice(1_000), error: null });
      const from = vi.fn().mockReturnValueOnce(highWaterBuilder).mockReturnValueOnce(firstPageBuilder).mockReturnValueOnce(secondPageBuilder);
      const supabase = { from } as unknown as AppSupabaseClient;

      const result = await listBehaviorConfigurationEvents(supabase, USER_ID);

      expect(result).toHaveLength(1_001);
      expect(result[0]?.id).toBe("event-0000");
      expect(result.at(-1)?.id).toBe("event-1000");
      expect(secondPageBuilder.or).toHaveBeenCalledWith(`recorded_at.gt.${RECORDED_AT},and(recorded_at.eq.${RECORDED_AT},id.gt.event-0999)`);
      expect(firstPageBuilder.lte).toHaveBeenCalledWith("recorded_at", RECORDED_AT);
    });

    it("returns exactly 100,000 events when the high-water is the ceiling row", async () => {
      const supabase = pagedSupabase(100_000);

      const result = await listBehaviorConfigurationEvents(supabase, USER_ID);

      expect(result).toHaveLength(100_000);
      expect(result.at(-1)?.id).toBe("event-099999");
    });

    it("fails loudly when the captured high-water proves a 100,001st event", async () => {
      const supabase = pagedSupabase(100_001);

      await expect(listBehaviorConfigurationEvents(supabase, USER_ID)).rejects.toThrow(
        "Configuration history exceeds Cadence's 100,000-event export ceiling.",
      );
    });

    it("fails loudly when a later page is empty before the captured high-water", async () => {
      const firstPage = Array.from({ length: 1_000 }, (_, index) => storedEvent(eventId(index)));
      const highWaterBuilder = queryBuilder({ data: [{ id: eventId(1_000), recorded_at: RECORDED_AT }], error: null });
      const firstPageBuilder = queryBuilder({ data: firstPage, error: null });
      const emptyPageBuilder = queryBuilder({ data: [], error: null });
      const from = vi.fn().mockReturnValueOnce(highWaterBuilder).mockReturnValueOnce(firstPageBuilder).mockReturnValueOnce(emptyPageBuilder);

      await expect(listBehaviorConfigurationEvents({ from } as unknown as AppSupabaseClient, USER_ID)).rejects.toThrow(
        "Behavior configuration history pagination ended before the captured high-water event.",
      );
    });
  });

  function pagedSupabase(eventCount: number): AppSupabaseClient {
    let fromCall = 0;

    return {
      from: vi.fn(() => {
        if (fromCall === 0) {
          fromCall += 1;
          return queryBuilder({ data: [{ id: eventId(eventCount - 1), recorded_at: RECORDED_AT }], error: null });
        }

        const pageIndex = fromCall - 1;
        const start = pageIndex * 1_000;
        const pageLength = Math.max(0, Math.min(1_000, eventCount - start));

        fromCall += 1;
        return queryBuilder({ data: Array.from({ length: pageLength }, (_, index) => storedEvent(eventId(start + index))), error: null });
      }),
    } as unknown as AppSupabaseClient;
  }

  function eventId(index: number): string {
    return `event-${String(index).padStart(6, "0")}`;
  }

  function queryBuilder(response: { data: unknown[]; error: Error | null }) {
    const builder = {
      select: vi.fn(),
      eq: vi.fn(),
      lte: vi.fn(),
      order: vi.fn(),
      limit: vi.fn(),
      or: vi.fn(),
      then: (onFulfilled: (value: typeof response) => unknown, onRejected?: (reason: unknown) => unknown) =>
        Promise.resolve(response).then(onFulfilled, onRejected),
    };

    for (const method of ["select", "eq", "lte", "order", "limit", "or"] as const) {
      builder[method].mockReturnValue(builder);
    }

    return builder;
  }

  // One shared snapshot: the 100,000-row ceiling cases build every row from it.
  const SNAPSHOT = storedConfigurationEvent().next_configuration;

  function storedEvent(id: string): BehaviorConfigurationEvent {
    return {
      id,
      user_id: USER_ID,
      behavior_id: "22222222-2222-4222-8222-222222222222",
      event_kind: "revision",
      previous_configuration: SNAPSHOT,
      next_configuration: SNAPSHOT,
      changed_fields: ["schedule_graph"],
      recorded_at: RECORDED_AT,
      effective_at: RECORDED_AT,
      effective_local_date: "2026-08-14",
      timezone: "America/New_York",
      source: "manual",
      reason_code: "behavior_form_update",
      created_at: RECORDED_AT,
    };
  }
});
