import { describe, expect, it, vi } from "vitest";
import type { ChatTravelUiCard } from "@cadence/core/types/chat-travel";
import { createLiveChatExecutor, liveChatConnectorReads, type ChatConnectorReads } from "@/lib/services/chat/chat-executor";
import { runChatConfirm, runChatUndo } from "@/lib/services/chat/chat-confirm";
import { CHAT_CONFIRM_WRITES, CHAT_IMMEDIATE_WRITES, isChatWrite, isImmediateWrite } from "@/lib/services/chat/chat-tools";
import { withRevision } from "@/lib/services/chat/chat-writes";
import { applyChatEvent, EMPTY_CHAT_THREAD } from "@/lib/ui/chat";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import type { CalendarCaller } from "@/lib/services/google-calendar.service";
import { fakeSupabase } from "./helpers/supabase-chain";

const mockGetCalendarEventsForAdvisor = vi.fn();
const mockGetCalendarConnection = vi.fn();
vi.mock("@/lib/services/google-calendar.service", () => ({
  getCalendarEventsForAdvisor: (...args: unknown[]) => mockGetCalendarEventsForAdvisor(...args),
  getCalendarConnection: (...args: unknown[]) => mockGetCalendarConnection(...args),
}));
const mockListTimeSessionsByOccurrenceIds = vi.fn();
vi.mock("@/lib/db/timeSessions.repo", () => ({
  listTimeSessionsByOccurrenceIds: (...args: unknown[]) => mockListTimeSessionsByOccurrenceIds(...args),
}));
vi.mock("@/lib/services/model-armor.service", () => ({
  screenExternalCalendarTextWithModelArmor: async ({ text }: { text: string }) => ({ text, blocked: false }),
}));

const NOTES_ONLY = { notes: true, googleCalendar: false, outlookCalendar: false, icloudCalendar: false, hevy: false };
const GOOGLE_ONLY = { ...NOTES_ONLY, googleCalendar: true };
const noReads = { calendarEvents: async () => ({ events: [], sources: [] }), workouts: async () => ({ workouts: [], sources: [] }) };
const signal = () => new AbortController().signal;
const callerWith = (client: unknown) => ({ user: { id: "user-1" }, client }) as unknown as CalendarCaller;
const ok = (data: unknown) => ({ data, error: null });
const googleEvent = (extra: Record<string, unknown> = {}) => ({
  kind: "timed", state: "confirmed", availability: "busy", currentUserResponse: "accepted", title: "Client Lunch", calendarName: "Work",
  startAt: "2026-11-25T17:00:00Z", endAt: "2026-11-25T18:00:00Z", endUnspecified: false, duration: { kind: "known", seconds: 3600 }, location: "Midtown Cafe", ...extra,
});

describe("Chat cross-day move execution, revision guard, and undo (Finding #1)", () => {
  type Row = { id: string; behavior_id: string; local_date: string; scheduled_for: string; effective_start_at: string | null;
    effective_end_at: string | null; status: string; updated_at: string };

  function makeOccurrenceDb(initial: Row, behaviorDurationMinutes: number | null = 60, occupiedDates: readonly string[] = []) {
    let row = { ...initial };
    let updateCounter = 0;
    const tables = fakeSupabase({
      // The first eq filters by id.
      occurrences: (calls) => ok(calls.find(([name]) => name === "eq")?.[2] === row.id ? { ...row } : null),
      behaviors: () => ok({ title: "Gym", timezone: "America/New_York", default_duration_minutes: behaviorDurationMinutes }),
    });
    const refuse = (reason: string) => ok({ ok: false, reason });
    const supabase = {
      // Any other table answers as the Behavior row.
      from: (table: string) => tables.from(table === "occurrences" ? table : "behaviors"),
      rpc: async (fn: string, params: Record<string, unknown>) => {
        if (fn !== "move_occurrence_to_date") return { data: null, error: new Error(`Unexpected rpc: ${fn}`) };
        if (params.p_occurrence_id !== row.id) return refuse("not_found");
        if (row.status !== "unresolved") return refuse("already_resolved");
        if (params.p_expected_revision !== row.updated_at) return refuse("revision_changed");
        // Like the SQL function: one row per schedule slot and day.
        if (params.p_target_local_date !== row.local_date && occupiedDates.includes(params.p_target_local_date as string)) return refuse("destination_conflict");
        const targetStart = params.p_target_start_at as string;
        const targetEnd = (params.p_target_end_at as string | null) ?? targetStart; // exact: no planned length
        // The plan never changes; back on the planned day and time clears the effective time.
        const toPlan = params.p_target_local_date === row.scheduled_for.slice(0, 10)
          && Date.parse(targetStart) === Date.parse(row.scheduled_for) && params.p_target_end_at === null;
        const { local_date, scheduled_for, effective_start_at, effective_end_at } = row;
        updateCounter += 1;
        row = { ...row, local_date: params.p_target_local_date as string, effective_start_at: toPlan ? null : targetStart,
          effective_end_at: toPlan ? null : targetEnd, updated_at: `2026-11-25T15:0${updateCounter}:00.000Z` };
        const occurrence = { id: row.id, behavior_id: row.behavior_id, local_date: row.local_date, scheduled_for: row.scheduled_for,
          effective_start_at: row.effective_start_at, effective_end_at: row.effective_end_at, updated_at: row.updated_at };
        return ok({ ok: true, occurrence, previous: { local_date, scheduled_for, effective_start_at, effective_end_at } });
      },
    };
    const live = createLiveChatExecutor({
      context: { userId: "user-1", supabase } as unknown as IntegrationContext, sources: NOTES_ONLY, reads: noReads,
      today: () => "2026-11-25", timezone: "America/New_York",
    });
    // get_occurrence answers from the row, so confirm and undo see its current revision.
    const executor: typeof live = async (name, args, options) => name === "get_occurrence"
      ? { ok: true, result: { occurrence: { ...row, behavior_title: "Gym", timezone: "America/New_York", revision: row.updated_at } } }
      : live(name, args, options);
    return { executor, live, getRow: () => row };
  }
  const plannedRow = (id: string, extra: Partial<Row> = {}): Row => ({ id, behavior_id: `beh-${id}`, local_date: "2026-11-25",
    scheduled_for: "2026-11-25T14:00:00.000Z", effective_start_at: null, effective_end_at: null, status: "unresolved", updated_at: "2026-11-25T12:00:00.000Z", ...extra });
  const confirmMove = (executor: ReturnType<typeof makeOccurrenceDb>["executor"], confirmId: string, id: string) => runChatConfirm({
    confirmId, executor, writes: [{
      call: { name: "move_occurrence_to_date", args: { occurrence_id: id, target_local_date: "2026-11-26", start_time: "10:00" } },
      item: { kind: "move", text: "Move Gym to Thu Nov 26 at 10 am" },
      guard: { kind: "occurrence", id, revision: "2026-11-25T12:00:00.000Z" },
    }],
  });

  it("fills expected_revision in withRevision for move_occurrence_to_date", () => {
    const call = withRevision(
      { name: "move_occurrence_to_date", args: { occurrence_id: "occ-1", target_local_date: "2026-11-26", start_time: "09:00" } },
      { occurrence: { id: "occ-1", revision: "2026-11-25T12:00:00.000Z" } },
    );
    expect(call.args.expected_revision).toBe("2026-11-25T12:00:00.000Z");
  });

  it("executes move_occurrence_to_date on confirm Yes, enforces expected_revision, and restores original date/time on Undo", async () => {
    const db = makeOccurrenceDb(plannedRow("occ-1", { effective_start_at: "2026-11-25T14:00:00.000Z", effective_end_at: "2026-11-25T15:00:00.000Z" }));
    // Stale revision is refused
    const stale = await db.executor("move_occurrence_to_date",
      { occurrence_id: "occ-1", target_local_date: "2026-11-26", start_time: "10:00", expected_revision: "2026-11-25T11:00:00.000Z" }, { idempotencyKey: null });
    expect(stale.ok).toBe(true);
    if (stale.ok) {
      expect((stale.result as { outcome: string; refusal: { reason: string } }).outcome).toBe("refused");
      expect((stale.result as { refusal: { reason: string } }).refusal.reason).toBe("revision_changed");
    }

    // Confirm Yes executes the cross-day move
    const confirmRun = await confirmMove(db.executor, "confirm-1", "occ-1");
    expect(confirmRun.state).toBe("accepted");
    expect(confirmRun.writes).toHaveLength(1);
    expect(db.getRow()).toMatchObject({ local_date: "2026-11-26",
      effective_start_at: "2026-11-26T15:00:00Z", // 10:00 America/New_York = 15:00Z
      effective_end_at: "2026-11-26T16:00:00Z",
      // The recurrence identity stays the plan.
      scheduled_for: "2026-11-25T14:00:00.000Z" });
    const write = confirmRun.writes[0]!;
    expect(write.undo?.call.name).toBe("move_occurrence_to_date");
    expect(write.undo?.call.args.target_local_date).toBe("2026-11-25");

    // Undo restores the original date and time
    expect((await runChatUndo({ outcome: write.outcome, plan: write.undo!, executor: db.executor, idempotencyKey: "undo-1" })).ok).toBe(true);
    expect(db.getRow().local_date).toBe("2026-11-25");
    // Back at the planned time: the row follows its plan again.
    expect(db.getRow().scheduled_for).toBe("2026-11-25T14:00:00.000Z");
    expect(db.getRow().effective_start_at).toBeNull();
  });

  it("refuses a move onto a day that already holds the same slot, without an error", async () => {
    const db = makeOccurrenceDb(plannedRow("occ-daily"), 30, ["2026-11-26"]);
    const result = await db.live("move_occurrence_to_date",
      { occurrence_id: "occ-daily", target_local_date: "2026-11-26", start_time: "10:00", expected_revision: "2026-11-25T12:00:00.000Z" }, { idempotencyKey: null });
    expect(result).toEqual({ ok: true, result: { outcome: "refused",
      refusal: { reason: "destination_conflict", message: "That day already has this item at the same time slot." } } });
    expect(db.getRow().local_date).toBe("2026-11-25");
  });

  it("handles a null-duration cross-day move and Undo back to the plan", async () => {
    const db = makeOccurrenceDb(plannedRow("occ-null-dur"), null);
    const confirmRun = await confirmMove(db.executor, "confirm-null-dur", "occ-null-dur");
    expect(confirmRun.state).toBe("accepted");
    // No duration: the plan stays, and the effective time takes the schedule's own length.
    expect(db.getRow()).toMatchObject({ local_date: "2026-11-26", scheduled_for: "2026-11-25T14:00:00.000Z",
      effective_start_at: "2026-11-26T15:00:00Z", effective_end_at: "2026-11-26T15:00:00Z" });
    const write = confirmRun.writes[0]!;
    expect((await runChatUndo({ outcome: write.outcome, plan: write.undo!, executor: db.executor, idempotencyKey: "undo-null-dur" })).ok).toBe(true);
    expect(db.getRow()).toMatchObject({ local_date: "2026-11-25", scheduled_for: "2026-11-25T14:00:00.000Z", effective_start_at: null, effective_end_at: null });
  });
});

describe("Wired liveChatConnectorReads travelHorizonData, longitudinalData, grantGeneration, and no_calendars (Findings #3, #6, #8)", () => {
  it("reads Google Calendar events with connection.generation, extracts trips, and loads occurrences", async () => {
    mockGetCalendarEventsForAdvisor.mockReset();
    mockGetCalendarEventsForAdvisor.mockResolvedValue({ connection: { generation: 9 }, result: { ok: true, snapshot: { events: [googleEvent()] } } });
    const touchedGenerations: Array<number | null> = [];
    const client = fakeSupabase({ occurrences: () => ok([{ id: "occ-1", behavior_id: "beh-1", local_date: "2026-11-25", scheduled_for: "2026-11-25T17:30:00Z",
      effective_start_at: "2026-11-25T17:30:00Z", effective_end_at: "2026-11-25T18:00:00Z", status: "unresolved", schedule_kind: "exact" }]) });
    const reads = liveChatConnectorReads(callerWith(client), GOOGLE_ONLY, signal(),
      { today: () => "2026-11-25", timezone: "UTC", onGoogleCalendarRead: (gen) => { touchedGenerations.push(gen); } });

    const horizon = await reads.travelHorizonData!(7);
    expect(touchedGenerations).toEqual([9]);
    expect(horizon.trips).toHaveLength(1);
    expect(horizon.trips[0]).toMatchObject({ tripLabel: "Client Lunch", destinationLabel: "Midtown Cafe" });
    expect(horizon.occurrences).toHaveLength(1);
    expect(horizon.occurrences[0]?.occurrenceRef).toBe("occ-1");
  });

  it("reports no_calendars when Google AI grant is connected with 0 selected calendars", async () => {
    mockGetCalendarEventsForAdvisor.mockReset();
    mockGetCalendarConnection.mockReset();
    mockGetCalendarEventsForAdvisor.mockRejectedValue({ code: "invalid_request" });
    mockGetCalendarConnection.mockResolvedValue({ status: "connected", preferences: { selectedCalendarIds: [] } });
    const reads = liveChatConnectorReads(callerWith({}), GOOGLE_ONLY, signal(), { today: () => "2026-11-25", timezone: "UTC" });
    expect((await reads.calendarEvents("2026-11-25", "2026-11-25")).sources).toContainEqual({ source: "googleCalendar", state: "no_calendars" });
  });

  it("reports no_calendars and skips onGoogleCalendarRead when advisor read succeeds with 0 selected calendars (M1)", async () => {
    mockGetCalendarEventsForAdvisor.mockReset();
    mockGetCalendarEventsForAdvisor.mockResolvedValue({ connection: { generation: 5 },
      result: { ok: true, snapshot: { requestedRange: { selectedCalendarIds: [] }, events: [] } } });
    const onGoogleCalendarRead = vi.fn();
    const reads = liveChatConnectorReads(callerWith({}), GOOGLE_ONLY, signal(), { today: () => "2026-11-25", timezone: "UTC", onGoogleCalendarRead });
    expect((await reads.calendarEvents("2026-11-25", "2026-11-25")).sources).toContainEqual({ source: "googleCalendar", state: "no_calendars" });
    expect(onGoogleCalendarRead).not.toHaveBeenCalled();
  });
});

describe("plan_travel_horizon route estimates (PR #398 review)", () => {
  // The Timeline refresh's display projection: one routed outbound leg to the lunch.
  const journeyRef = "2026-11-25:2026-11-25";
  const evidence = {
    version: 1, journeyRef,
    legs: [{
      leg: { id: "leg-1", role: "outbound", journeyRef, originCommitmentRef: null, destinationCommitmentRef: "event-lunch", mode: "driving",
        readyAt: "2026-11-25T16:20:00Z", provenance: {} },
      state: "current",
      estimate: { durationSeconds: 25 * 60, departureAt: "2026-11-25T16:30:00Z", arrivalAt: "2026-11-25T16:55:00Z",
        warnings: [], fallback: false, attribution: "Google", observedAt: "2026-11-25T12:00:00Z", expiresAt: "2026-11-25T18:00:00Z" },
      reason: null,
    }],
    unknownLegs: [],
    segments: [{ id: "seg-1", kind: "commitment", startAt: "2026-11-25T17:00:00Z", endAt: "2026-11-25T18:00:00Z", sourceRefs: ["event-lunch"], legId: null }],
    occupiedSpans: [], collisions: [], completeTrip: true, finalAvailabilityAt: null,
  };

  async function planWith(travelRouteEvidence: (localDate: string) => Promise<unknown>) {
    mockGetCalendarEventsForAdvisor.mockReset();
    mockGetCalendarEventsForAdvisor.mockResolvedValue({ connection: { generation: 1 }, result: { ok: true, snapshot: { events: [googleEvent()] } } });
    const requestedDays: string[] = [];
    const reads = liveChatConnectorReads(callerWith(fakeSupabase({})), GOOGLE_ONLY, signal(), {
      today: () => "2026-11-25", timezone: "UTC",
      travelRouteEvidence: async (localDate) => { requestedDays.push(localDate); return (await travelRouteEvidence(localDate)) as never; },
    });
    const executor = createLiveChatExecutor({ context: {} as IntegrationContext, sources: GOOGLE_ONLY, reads, today: () => "2026-11-25", timezone: "UTC" });
    const result = await executor("plan_travel_horizon", { horizon_days: 7 }, { idempotencyKey: null });
    return { result, requestedDays, horizon: await reads.travelHorizonData!(7) };
  }

  it("fills leave-by and duration from the routed leg, shows them only in the inline card", async () => {
    const { result, requestedDays, horizon } = await planWith(async () => evidence);
    // Only days with a located event are routed.
    expect(requestedDays[0]).toBe("2026-11-25");
    expect(new Set(requestedDays)).toEqual(new Set(["2026-11-25"]));
    expect(horizon.trips[0]).toMatchObject({ departureAt: "2026-11-25T16:30:00Z", arrivalAt: "2026-11-25T16:55:00Z", durationSeconds: 1500, mode: "driving" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.uiTravelCards).toHaveLength(1);
    expect(result.uiTravelCards?.[0]).toMatchObject({ tripLabel: "Client Lunch", leaveByLocalTime: "16:30", durationMinutes: 25 });
    // L-001: the model payload carries no leave-by time, duration or place.
    const modelPayload = JSON.stringify(result.result);
    for (const hidden of ["16:30", "leaveByLocalTime", "durationMinutes", "Midtown Cafe"]) expect(modelPayload).not.toContain(hidden);
  });

  it("keeps the trip without estimates when routing fails", async () => {
    const { result, horizon } = await planWith(async () => { throw new Error("context_changed"); });
    expect(horizon.trips).toHaveLength(1);
    expect(horizon.trips[0]).toMatchObject({ departureAt: null, durationSeconds: null, arrivalAt: "2026-11-25T17:00:00Z" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.uiTravelCards ?? []).toHaveLength(0);
  });

  it("keeps the trip without estimates when travel is off (no evidence)", async () => {
    const { horizon } = await planWith(async () => null);
    expect(horizon.trips[0]).toMatchObject({ departureAt: null, durationSeconds: null });
  });
});

describe("get_longitudinal_patterns tracked durations (PR #398 review)", () => {
  const longitudinalReads = (rows: readonly Record<string, unknown>[]) =>
    liveChatConnectorReads(callerWith(fakeSupabase({ occurrences: () => ok(rows) })), NOTES_ONLY, signal(), { today: () => "2026-11-25", timezone: "UTC" });
  const session = (id: string, occurrence_id: string, started_at: string, stopped_at: string | null) =>
    ({ id, user_id: "user-1", occurrence_id, behavior_id: "beh-1", started_at, stopped_at });

  it("takes tracked minutes from finished time sessions, never from planned or moved times", async () => {
    mockListTimeSessionsByOccurrenceIds.mockReset();
    mockListTimeSessionsByOccurrenceIds.mockResolvedValue([
      session("s-1", "occ-timed", "2026-11-24T14:00:00Z", "2026-11-24T14:20:00Z"),
      session("s-2", "occ-timed", "2026-11-24T15:00:00Z", "2026-11-24T15:25:00Z"),
      // A running session (no stop) adds nothing.
      session("s-3", "occ-running", "2026-11-25T14:00:00Z", null),
    ]);
    const reads = longitudinalReads([
      { id: "occ-timed", behavior_id: "beh-1", local_date: "2026-11-24", status: "completed" },
      // Moved, still unresolved, no session: an hour of moved time is not tracked time.
      { id: "occ-moved", behavior_id: "beh-1", local_date: "2026-11-25", status: "unresolved", effective_start_at: "2026-11-25T15:00:00Z", effective_end_at: "2026-11-25T16:00:00Z" },
      { id: "occ-running", behavior_id: "beh-1", local_date: "2026-11-25", status: "unresolved" },
    ]);
    const data = await reads.longitudinalData!(7);
    expect(mockListTimeSessionsByOccurrenceIds).toHaveBeenCalledWith(expect.anything(), { userId: "user-1", occurrenceIds: ["occ-timed", "occ-moved", "occ-running"] });
    expect(data.occurrences.map((record) => [record.localDate, record.status, record.trackedDurationMinutes])).toEqual([
      ["2026-11-24", "completed", 45],
      ["2026-11-25", "unresolved", null],
      ["2026-11-25", "unresolved", null],
    ]);
  });

  it("gives no tracked minutes when the session history cannot be read", async () => {
    mockListTimeSessionsByOccurrenceIds.mockReset();
    mockListTimeSessionsByOccurrenceIds.mockRejectedValue(new Error("db down"));
    const data = await longitudinalReads([{ id: "occ-1", behavior_id: "beh-1", local_date: "2026-11-24", status: "completed" }]).longitudinalData!(7);
    expect(data.occurrences).toHaveLength(1);
    expect(data.occurrences[0]?.trackedDurationMinutes).toBeNull();
  });
});

describe("Chat 7-day travel organizing & hybrid UI cards (L-001, Q1, Q5)", () => {
  it("emits exact travel_card payloads to UI while sending ZERO durations or leave-by times to LLM", async () => {
    const emittedCards: ChatTravelUiCard[] = [];
    const reads: ChatConnectorReads = { ...noReads, travelHorizonData: async () => ({
      sources: [{ source: "googleCalendar", state: "read" }],
      trips: [{ localDate: "2026-11-25", tripLabel: "Dentist", destinationLabel: "Downtown Clinic", mode: "driving",
        departureAt: "2026-11-25T14:15:00Z", arrivalAt: "2026-11-25T14:50:00Z", durationSeconds: 35 * 60, bufferMinutes: 10 }],
      occurrences: [{ occurrenceRef: "occ-1", behaviorId: "beh-1", localDate: "2026-11-25", startAt: "2026-11-25T14:30:00Z",
        endAt: "2026-11-25T15:00:00Z", durationMinutes: 30, flexible: true }],
    }) };
    const executor = createLiveChatExecutor({ context: {} as IntegrationContext, sources: GOOGLE_ONLY, today: () => "2026-11-25",
      timezone: "America/New_York", onTravelCards: (cards) => emittedCards.push(...cards), reads });

    const result = await executor("plan_travel_horizon", { horizon_days: 7 }, { idempotencyKey: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // UI receives exact travel cards
    expect(emittedCards).toHaveLength(1);
    expect(result.uiTravelCards).toHaveLength(1);
    expect(emittedCards[0]).toMatchObject({ tripLabel: "Dentist", durationMinutes: 35, leaveByLocalTime: "09:15" });
    // LLM receives ONLY deterministic modelSummary — zero durations, leave-by times, or addresses
    const serializedModelPayload = JSON.stringify(result.result);
    for (const hidden of ["durationMinutes", "leaveByLocalTime", "arrivalLocalTime", "Downtown Clinic"]) expect(serializedModelPayload).not.toContain(hidden);
    expect(serializedModelPayload).toContain("does_not_fit");
    expect(serializedModelPayload).toContain("crossDayCandidates");
  });

  it("folds travel_card stream events into ChatThreadState cleanly", () => {
    const started = applyChatEvent(EMPTY_CHAT_THREAD, { type: "start", conversationId: "c1", userMessageId: "u1", messageId: "m1", protocol: "1" }, "cm-1");
    const card: ChatTravelUiCard = { localDate: "2026-11-25", tripLabel: "Dentist", destinationLabel: "Downtown Clinic", mode: "driving",
      leaveByLocalTime: "09:15", durationMinutes: 35, arrivalLocalTime: "09:50", bufferMinutes: 10, conflictSummary: "Overlaps 1 scheduled Behavior." };
    expect(applyChatEvent(started, { type: "travel_card", card }, "cm-1").messages[0]?.parts).toEqual([{ type: "travel_card", card }]);
  });

  it("requires confirmation for cross-day moves and recurring remodeling while keeping T12 same-day writes immediate", () => {
    expect(CHAT_CONFIRM_WRITES).toContain("move_occurrence_to_date");
    expect(CHAT_CONFIRM_WRITES).toContain("update_behavior");
    expect(isChatWrite("move_occurrence_to_date")).toBe(true);
    expect(isImmediateWrite("move_occurrence_to_date")).toBe(false);
    expect(isImmediateWrite("update_behavior")).toBe(false);
    // T12 same-day single-record writes remain immediate with Undo
    expect(CHAT_IMMEDIATE_WRITES).toContain("move_occurrence_for_day");
    expect(CHAT_IMMEDIATE_WRITES).toContain("set_occurrence_status");
    expect(isImmediateWrite("move_occurrence_for_day")).toBe(true);
    expect(isImmediateWrite("set_occurrence_status")).toBe(true);
  });
});
