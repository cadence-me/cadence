import { describe, expect, it, vi } from "vitest";
import { finishChatReply, markChatConversationGoogleCalendarTouched, readChatHistory } from "@/lib/db/chat.repo";
import { computeSummaryGoogleCalendarExpiresAt, filterChatHistoryForRetention } from "@/lib/services/chat/chat.service";
import { coalesceTargetDates, createEphemeralCalendarSessionCache } from "@/lib/services/chat/chat-calendar-cache";
import { createLiveChatExecutor, liveChatConnectorReads, type ChatCalendarEvent, type ChatConnectorReads } from "@/lib/services/chat/chat-executor";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import type { CalendarCaller } from "@/lib/services/google-calendar.service";
import { argOf, fakeSupabase, type ChainCall } from "./helpers/supabase-chain";

// Chat's Google Calendar retention: the 30-day summary and message expiry, the ephemeral
// read of older Calendar load, and the 31-day past-Calendar drill-down (Ticket 355).

const mockGetCalendarEventsForAdvisor = vi.fn();
const mockGetDailyCalendarLoadForUser = vi.fn();
vi.mock("@/lib/services/google-calendar.service", () => ({
  getCalendarEventsForAdvisor: (...args: unknown[]) => mockGetCalendarEventsForAdvisor(...args),
}));
vi.mock("@/lib/services/daily-calendar-load.service", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/services/daily-calendar-load.service")>(),
  getDailyCalendarLoadForUser: (...args: unknown[]) => mockGetDailyCalendarLoadForUser(...args),
}));

const GOOGLE_ONLY = { notes: true, googleCalendar: true, outlookCalendar: false, icloudCalendar: false, hevy: false };
const noReads = { calendarEvents: async () => ({ events: [], sources: [] }), workouts: async () => ({ workouts: [], sources: [] }) };
const caller = { user: { id: "user-1" }, client: {} } as unknown as CalendarCaller;
const loadDay = (local_date: string, busy_minutes: number, earliest_start_minute: number, latest_end_minute: number, source: string) =>
  ({ local_date, busy_minutes, event_count: 1, earliest_start_minute, latest_end_minute, has_all_day_busy: false, sources: [source] });
/** A table that records each update's payload and answers selects with `data()`. */
const table = (updates: Array<Record<string, unknown>>, data: () => unknown = () => null) => (calls: ChainCall[]) => {
  const payload = argOf(calls, "update") as Record<string, unknown> | undefined;
  if (payload) { updates.push(payload); return { error: null }; }
  return { data: data(), error: null };
};

describe("Chat summary retention leak & list_calendar_load false-positive stamping (Findings #2, #11)", () => {
  it("excludes >30-day Google Calendar messages from history/summaries while keeping non-Google and <=30-day messages", () => {
    const nowMs = Date.parse("2026-11-25T12:00:00.000Z");
    const messages = [
      { id: "m-old-google", createdAt: "2026-10-20T12:00:00.000Z" }, // 36 days old
      { id: "m-old-plain", createdAt: "2026-10-20T12:00:00.000Z" }, // 36 days old, no Google
      { id: "m-recent-google", createdAt: "2026-11-10T12:00:00.000Z" }, // 15 days old
    ];
    const googleIds = new Set(["m-old-google", "m-recent-google"]);
    expect(filterChatHistoryForRetention(messages, googleIds, nowMs).map((m) => m.id)).toEqual(["m-old-plain", "m-recent-google"]);
    const latest = { id: "m-latest", createdAt: "2026-11-25T10:00:00.000Z" };
    // The summary expires 30 days after its oldest contributing Google message.
    expect(computeSummaryGoogleCalendarExpiresAt([messages[2]!, latest], googleIds, "Older summary", 1, nowMs)).toBe("2026-12-10T12:00:00.000Z");
    // Non-Google older messages yield null expiry
    expect(computeSummaryGoogleCalendarExpiresAt([messages[1]!, latest], googleIds, "Older summary", 1, nowMs)).toBeNull();
  });

  it("persists summary_google_calendar_expires_at in finishChatReply alongside summary", async () => {
    const convUpdates: Array<Record<string, unknown>> = [];
    const client = fakeSupabase({ chat_conversations: table(convUpdates), chat_messages: table([]) });
    await finishChatReply(client, { conversationId: "conv-1", replyId: "reply-1", parts: [{ type: "text", text: "Done." }], agentRunId: "run-1",
      summary: "Summary text", summaryGoogleCalendarExpiresAt: "2026-12-10T12:00:00.000Z" });
    expect(convUpdates).toHaveLength(1);
    expect(convUpdates[0]?.summary).toBe("Summary text");
    expect(convUpdates[0]?.summary_google_calendar_expires_at).toBe("2026-12-10T12:00:00.000Z");
  });

  it("does NOT fire onGoogleCalendarRead on list_calendar_load when Google returned 0 rows and no ephemeral read occurred", async () => {
    mockGetDailyCalendarLoadForUser.mockReset();
    mockGetDailyCalendarLoadForUser.mockResolvedValue({ days: [loadDay("2026-11-24", 45, 600, 645, "outlook_calendar")] });
    const onGoogleCalendarRead = vi.fn();
    const reads = liveChatConnectorReads(caller, { ...GOOGLE_ONLY, outlookCalendar: true }, new AbortController().signal,
      { today: () => "2026-11-25", timezone: "UTC", onGoogleCalendarRead });
    // Range is within last 30 days so no ephemeral MCP read is triggered, and persisted rows are Outlook-only.
    await reads.calendarLoad!("2026-11-20", "2026-11-25");
    expect(onGoogleCalendarRead).not.toHaveBeenCalled();
  });

  it("does NOT overwrite a previously stamped google_calendar_grant_generation with null (H3)", async () => {
    const convUpdates: Array<Record<string, unknown>> = [];
    const stamped = () => ({ google_calendar_first_touched_at: "2026-11-20T10:00:00.000Z", summary_google_calendar_expires_at: "2026-12-20T10:00:00.000Z" });
    const client = fakeSupabase({ chat_conversations: table(convUpdates, stamped), chat_messages: table([], stamped) });
    await markChatConversationGoogleCalendarTouched(client, { conversationId: "conv-1", replyId: "reply-2", grantGeneration: null, touchedAt: "2026-11-25T10:00:00.000Z" });
    expect(convUpdates).toHaveLength(1);
    expect("google_calendar_grant_generation" in convUpdates[0]!).toBe(false);
  });

  it("preserves the real grant generation during plan_travel_horizon instead of clobbering with null (H3)", async () => {
    const observedGenerations: Array<number | null> = [];
    const onGoogleCalendarRead = (gen: number | null) => { observedGenerations.push(gen); };
    const executor = createLiveChatExecutor({
      context: { userId: "user-1", supabase: {} } as unknown as IntegrationContext, sources: GOOGLE_ONLY,
      reads: { ...noReads, travelHorizonData: async () => {
        // Simulates readSource("googleCalendar") stamping the real generation
        onGoogleCalendarRead(7);
        return { trips: [], occurrences: [], sources: [{ source: "googleCalendar", state: "read" }] };
      } },
      today: () => "2026-11-25", timezone: "UTC", onGoogleCalendarRead,
    });
    expect((await executor("plan_travel_horizon", { horizon_days: 7 }, { idempotencyKey: null })).ok).toBe(true);
    expect(observedGenerations).toEqual([7]);
  });
});

describe("Chat Google Calendar retention & ephemeral >30d load (Q2, Q4, Q8)", () => {
  it("stamps Google Calendar provenance immediately and preserves earliest first_touched_at", async () => {
    const convUpdates: Array<Record<string, unknown>> = [];
    const msgUpdates: Array<Record<string, unknown>> = [];
    let storedConv: Record<string, unknown> = { google_calendar_first_touched_at: null, summary_google_calendar_expires_at: null };
    const client = fakeSupabase({
      chat_conversations: (calls) => {
        const payload = argOf(calls, "update") as Record<string, unknown> | undefined;
        if (!payload) return { data: storedConv, error: null };
        convUpdates.push(payload);
        storedConv = { google_calendar_first_touched_at: payload.google_calendar_first_touched_at, summary_google_calendar_expires_at: payload.summary_google_calendar_expires_at };
        return { error: null };
      },
      chat_messages: table(msgUpdates),
    });
    const stamp = (replyId: string, touchedAt: string) =>
      markChatConversationGoogleCalendarTouched(client, { conversationId: "conv-1", replyId, grantGeneration: 4, touchedAt });

    await stamp("reply-1", "2026-11-01T12:00:00.000Z");
    expect(convUpdates[0]).toEqual({
      google_calendar_first_touched_at: "2026-11-01T12:00:00.000Z",
      google_calendar_grant_generation: 4,
      summary_google_calendar_expires_at: "2026-12-01T12:00:00.000Z",
    });
    expect(msgUpdates[0]).toEqual({ contains_google_calendar: true });

    // A later turn on Nov 15 MUST NOT push out first_touched_at or summary expiry.
    await stamp("reply-2", "2026-11-15T12:00:00.000Z");
    expect(convUpdates[1]?.google_calendar_first_touched_at).toBe("2026-11-01T12:00:00.000Z");
    expect(convUpdates[1]?.summary_google_calendar_expires_at).toBe("2026-12-01T12:00:00.000Z");
  });

  it("enforces <=30-day read-time summary expiry while keeping conversation messages intact", async () => {
    const makeClient = (expiresAt: string | null) => fakeSupabase({
      chat_messages: () => ({ data: [{ id: "m-1", role: "user", created_at: "2026-10-01T10:00:00.000Z",
        parts: [{ type: "text", text: "What is on my calendar?" }], state: "complete" }], error: null }),
      chat_conversations: () => ({ data: { summary: "Earlier summary mentioning calendar", summary_google_calendar_expires_at: expiresAt }, error: null }),
    });
    const nowMs = Date.parse("2026-11-25T12:00:00.000Z");
    const expired = await readChatHistory(makeClient("2026-11-20T00:00:00.000Z"), "conv-1", undefined, nowMs);
    expect(expired.summary).toBeNull();
    expect(expired.messages).toHaveLength(1);
    const active = await readChatHistory(makeClient("2026-12-10T00:00:00.000Z"), "conv-1", undefined, nowMs);
    expect(active.summary).toBe("Earlier summary mentioning calendar");
    expect(active.messages).toHaveLength(1);
  });

  it("computes >30-day Google Calendar load ephemerally in memory and degrades gracefully on MCP budget exceeded", async () => {
    mockGetCalendarEventsForAdvisor.mockReset();
    mockGetDailyCalendarLoadForUser.mockReset();
    mockGetDailyCalendarLoadForUser.mockResolvedValue({ days: [loadDay("2026-11-20", 60, 540, 600, "google_calendar")] });
    mockGetCalendarEventsForAdvisor.mockResolvedValue({ grantGeneration: 2, result: { ok: true, snapshot: { events: [{
      kind: "timed", state: "confirmed", availability: "busy", currentUserResponse: "accepted", title: "Quarterly review", calendarName: "Work",
      startAt: "2026-10-15T14:00:00Z", endAt: "2026-10-15T15:30:00Z", endUnspecified: false, duration: { kind: "known", seconds: 90 * 60 }, location: null,
    }] } } });
    const touchedCalls: Array<number | null> = [];
    const reads = liveChatConnectorReads(caller, GOOGLE_ONLY, new AbortController().signal,
      { today: () => "2026-11-25", timezone: "UTC", onGoogleCalendarRead: (gen) => { touchedCalls.push(gen); } });

    const load = await reads.calendarLoad!("2026-10-10", "2026-11-25");
    expect(touchedCalls.length).toBeGreaterThan(0);
    expect(mockGetCalendarEventsForAdvisor).toHaveBeenCalledWith(caller, "2026-10-10", "2026-10-25",
      expect.objectContaining({ allowPastDates: true, ephemeralOnly: true }));
    expect(load.days.find((d) => d.local_date === "2026-10-15")?.busy_minutes).toBe(90);

    // Graceful degradation on mcp_daily_budget_exceeded:
    mockGetCalendarEventsForAdvisor.mockRejectedValueOnce({ code: "mcp_daily_budget_exceeded" });
    const executor = createLiveChatExecutor({ context: {} as IntegrationContext, sources: GOOGLE_ONLY, reads, today: () => "2026-11-25", timezone: "UTC" });
    const evRes = await executor("list_calendar_events", { start_date: "2026-11-25", end_date: "2026-11-25" }, { idempotencyKey: null });
    expect(evRes.ok).toBe(true);
    if (evRes.ok) {
      const payload = evRes.result as { note: string | null; sources: Array<{ source: string; state: string }> };
      expect(payload.sources).toContainEqual({ source: "googleCalendar", state: "unavailable" });
      expect(payload.note).toContain("Google Calendar is temporarily unavailable for AI features.");
    }
  });
});

describe("chat past calendar drill-down, coalescing & ephemeral cache (Ticket 355)", () => {
  const event = (date: string, title: string, extra: Partial<ChatCalendarEvent> = {}): ChatCalendarEvent => ({
    title, calendar: "Work", source: "googleCalendar", start: `${date}T15:00:00Z`, end: `${date}T16:00:00Z`, all_day: false, location: null, busy: true, ...extra,
  });
  const read = [{ source: "googleCalendar" as const, state: "read" as const }];

  it("coalesces nearby target dates into minimal bounding spans within 31 days", () => {
    expect(coalesceTargetDates(["2026-10-02", "2026-10-04", "2026-10-05", "2026-11-10"])).toEqual([
      { start: "2026-10-02", end: "2026-10-05" },
      { start: "2026-11-10", end: "2026-11-10" },
    ]);
  });

  it("reuses ephemeral session cache for overlapping spans without repeat provider calls", async () => {
    const fetchSpan = vi.fn(async () => ({ events: [event("2026-11-01", "Planning"), event("2026-11-03", "Review")], sources: read }));
    const cache = createEphemeralCalendarSessionCache(fetchSpan, "America/New_York");
    expect((await cache.readSpan("2026-11-01", "2026-11-05")).events).toHaveLength(2);
    expect(fetchSpan).toHaveBeenCalledTimes(1);
    expect((await cache.readSpan("2026-11-03", "2026-11-03")).events.map((e) => e.title)).toEqual(["Review"]);
    expect(fetchSpan).toHaveBeenCalledTimes(1);
  });

  it("filters cached evening events using the person's local timezone rather than UTC date", async () => {
    // 2026-11-24 20:00–21:30 America/New_York (EST = UTC-5) -> UTC date is 2026-11-25!
    const eveningEst = event("2026-11-24", "Late Dinner", { calendar: "Personal", start: "2026-11-25T01:00:00Z", end: "2026-11-25T02:30:00Z" });
    const fetchSpan = vi.fn(async () => ({ events: [eveningEst], sources: read }));
    const cache = createEphemeralCalendarSessionCache(fetchSpan, "America/New_York");
    await cache.readSpan("2026-11-24", "2026-11-25");
    expect((await cache.readSpan("2026-11-24", "2026-11-24")).events.map((e) => e.title)).toEqual(["Late Dinner"]);
    expect((await cache.readSpan("2026-11-25", "2026-11-25")).events).toEqual([]);
    expect(fetchSpan).toHaveBeenCalledTimes(1);
  });

  it("allows past dates in list_calendar_events up to 31 days, rejects >31 days, and supports list_calendar_load", async () => {
    const calendarEvents = vi.fn(async () => ({ events: [event("2026-10-15", "Offsite")], sources: read }));
    const calendarLoad = vi.fn(async () => ({ days: [{ ...loadDay("2026-10-15", 360, 540, 1020, "google_calendar"), event_count: 5, sources: ["google_calendar" as const] }], sources: read }));
    const reads: ChatConnectorReads = { calendarEvents, calendarLoad, workouts: async () => ({ workouts: [], sources: [] }) };
    const exec = createLiveChatExecutor({ context: {} as never, sources: GOOGLE_ONLY, reads, today: () => "2026-11-24" });

    expect((await exec("list_calendar_load", { start_date: "2026-09-01", end_date: "2026-11-24" }, { idempotencyKey: null })).ok).toBe(true);
    expect(calendarLoad).toHaveBeenCalledWith("2026-09-01", "2026-11-24");
    expect((await exec("list_calendar_events", { start_date: "2026-10-10", end_date: "2026-10-20" }, { idempotencyKey: null })).ok).toBe(true);
    expect(calendarEvents).toHaveBeenCalledWith("2026-10-10", "2026-10-20");
    expect((await exec("list_calendar_events", { start_date: "2026-09-01", end_date: "2026-10-15" }, { idempotencyKey: null })).ok).toBe(false);
  });
});
