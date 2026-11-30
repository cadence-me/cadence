import { Temporal } from "@js-temporal/polyfill";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { BriefMoveDayItem } from "@cadence/core/resolvers/brief-move.resolver";
import type { EffectiveWhere } from "@cadence/core/resolvers/effective-where.resolver";
import { MockLanguageModelV4 } from "ai/test";
import { simulateReadableStream } from "ai";
import type { ChatEvent, ChatMessage, ChatPart } from "@cadence/core/types/chat";
import { agentModelSetting } from "@/lib/services/agent-model";
import { modelPrice, usageMicrodollars } from "@/lib/services/agent-model-pricing";
import { buildChatSystemPrompt, CHAT_ALONGSIDE_PAIRING_RULE } from "@/lib/services/chat/chat-prompt";
import { buildChatToolDefinitions, CHAT_PAIRING_TOOL, CHAT_TOOL_SUBJECT, isChatWrite, trimToolResult } from "@/lib/services/chat/chat-tools";
import { createLiveChatExecutor, liveChatConnectorReads } from "@/lib/services/chat/chat-executor";
import { planChatPairings } from "@/lib/services/alongside-pairing.service";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { buildHistoryMessages, messageText, runChatTurn, summarizeOlderMessages } from "@/lib/services/chat/chat-turn";
import { runChatConfirm, runChatUndo } from "@/lib/services/chat/chat-confirm";
import { recordSentPart } from "@/lib/services/chat/chat.service";
import { chatEnabled, chatSources } from "@/lib/services/chat/chat-settings";
import { aiSettingsFromStored } from "@/lib/services/ai-settings.service";
import type { ChatToolExecutor, ChatToolResult } from "@/lib/services/chat/chat-writes";

const mocks = vi.hoisted(() => ({
  google: vi.fn(), outlook: vi.fn(), outlookConnection: vi.fn(), icloud: vi.fn(), icloudConnection: vi.fn(), hevy: vi.fn(), readDay: vi.fn(),
}));
vi.mock("@/lib/services/google-calendar.service", () => ({ getCalendarEventsForAdvisor: mocks.google }));
vi.mock("@/lib/services/outlook-calendar.service", () => ({ getOutlookCalendarEventsForCaller: mocks.outlook, getOutlookCalendarConnection: mocks.outlookConnection }));
vi.mock("@/lib/services/icloud-calendar.service", () => ({ getIcloudCalendarEventsForCaller: mocks.icloud, getIcloudCalendarConnection: mocks.icloudConnection }));
vi.mock("@/lib/services/recorded-activity-sync.service", () => ({ getPersistedHevyActivities: mocks.hevy }));
vi.mock("@/lib/services/brief-move-day.service", async (original) => ({
  ...(await original<typeof import("@/lib/services/brief-move-day.service")>()),
  readBriefMoveDay: mocks.readDay,
}));
vi.mock("@/lib/services/model-armor.service", () => ({
  screenExternalCalendarTextWithModelArmor: async ({ text }: { text: string }) => ({ text, blocked: false }),
}));

const ALL_ON = { notes: true, googleCalendar: true, outlookCalendar: true, icloudCalendar: true, hevy: true };
const usage = { inputTokens: { total: 1000, noCache: 1000, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 50, text: 50, reasoning: 0 } };

type Step = { text?: string; calls?: Array<{ name: string; input: Record<string, unknown> }> };

/** A model that answers each step from a script. */
function scriptedModel(steps: Step[]) {
  let index = 0;
  let callId = 0;
  return new MockLanguageModelV4({
    doStream: async (options) => {
      // Like a real provider, tool choice "none" means the next text-only step.
      let step = steps[Math.min(index++, steps.length - 1)]!;
      if (options.toolChoice?.type === "none") {
        while (step.calls?.length && index < steps.length) step = steps[index++]!;
        step = { text: step.text ?? "" };
      }
      const chunks: unknown[] = [{ type: "stream-start", warnings: [] }];
      if (step.text) chunks.push({ type: "text-start", id: "t" }, { type: "text-delta", id: "t", delta: step.text }, { type: "text-end", id: "t" });
      for (const call of step.calls ?? []) {
        chunks.push({ type: "tool-input-start", id: `call-${callId}`, toolName: call.name });
        chunks.push({ type: "tool-input-end", id: `call-${callId}` });
        chunks.push({ type: "tool-call", toolCallId: `call-${callId++}`, toolName: call.name, input: JSON.stringify(call.input) });
      }
      chunks.push({ type: "finish", usage, finishReason: { unified: step.calls?.length ? "tool-calls" : "stop", raw: undefined } });
      return { stream: simulateReadableStream({ chunks: chunks as never[] }) };
    },
  });
}

const OCC = (id: string, extra: Record<string, unknown> = {}) => ({
  id, behavior_id: `b-${id}`, behavior_title: id === "o1" ? "Meds" : "Walk", local_date: "2026-11-19", timezone: "America/New_York",
  scheduled_for: "2026-11-19T14:00:00Z", effective_start_at: "2026-11-19T14:00:00Z", status: "unresolved", note: "old note", revision: "r1", ...extra,
});

/** An in-memory account: two items today. Records every call and key. */
function fakeExecutor() {
  const state: Record<string, ReturnType<typeof OCC>> = { o1: OCC("o1"), o2: OCC("o2") };
  const calls: Array<{ name: string; args: Record<string, unknown>; key: string | null }> = [];
  const dayNote: { note: string | null; revision: string } = { note: "Busy day", revision: "d1" };
  let revision = 1;
  const executor: ChatToolExecutor = async (name, args, { idempotencyKey }): Promise<ChatToolResult> => {
    calls.push({ name, args: { ...args }, key: idempotencyKey });
    const id = args.occurrence_id as string;
    switch (name) {
      case "get_timeline": return { ok: true, result: { days: [{ occurrences: Object.values(state) }] } };
      case "get_occurrence": return state[id] ? { ok: true, result: { occurrence: state[id] } } : { ok: false, error: { code: "not_found", message: "no" } };
      case "list_calendar_events": return { ok: true, result: { events: [{ title: "Team dinner", start: "2026-11-19T23:00:00Z" }], sources: [{ source: "googleCalendar", state: "read" }] } };
      case "set_occurrence_status": {
        const previous = state[id]!.status;
        if (args.expected_status && args.expected_status !== previous) return { ok: false, error: { code: "conflict", message: "changed" } };
        state[id] = { ...state[id]!, status: args.status as string, revision: `r${++revision}` };
        return { ok: true, result: { occurrence: state[id], previous_status: previous, changed: previous !== args.status } };
      }
      case "update_occurrence_note": {
        if (args.expected_revision && args.expected_revision !== state[id]!.revision) return { ok: false, error: { code: "conflict", message: "changed" } };
        state[id] = { ...state[id]!, note: args.note as string, revision: `r${++revision}` };
        return { ok: true, result: { occurrence: state[id], changed: true } };
      }
      case "move_occurrence_for_day": {
        if (args.expected_revision && args.expected_revision !== state[id]!.revision) return { ok: false, error: { code: "conflict", message: "changed" } };
        if (args.start_time === "19:00") {
          return { ok: true, result: { outcome: "refused", occurrence: state[id], move: null, refusal: { reason: "calendar_busy", message: "Your 7 pm has Team dinner on your calendar.",
            alternatives: [{ start_at: "2026-11-20T01:30:00Z", start_time: "20:30" }] } } };
        }
        state[id] = { ...state[id]!, effective_start_at: "2026-11-19T23:00:00Z", revision: `r${++revision}` };
        return { ok: true, result: { outcome: "moved", occurrence: state[id], move: { id: "m1" }, refusal: null } };
      }
      case "revert_occurrence_move":
        if (args.expected_revision && args.expected_revision !== state[id]!.revision) return { ok: false, error: { code: "conflict", message: "changed" } };
        state[id] = { ...state[id]!, effective_start_at: state[id]!.scheduled_for, revision: `r${++revision}` };
        return { ok: true, result: { outcome: "undone", occurrence: state[id], move: { id: "m2" }, refusal: null } };
      case "get_behavior": return { ok: true, result: { behavior: { id: args.behavior_id, title: "Stretch", revision: "b1" } } };
      case "add_opportunity_occurrence": {
        if (args.start_time === "19:00") {
          return { ok: true, result: { outcome: "refused", occurrence: null, refusal: { reason: "calendar_busy", message: "Your calendar is busy at that time.",
            alternatives: [{ start_at: "2026-11-20T01:30:00Z", start_time: "20:30" }] } } };
        }
        const done = args.mark_completed === true;
        state.o3 = { ...OCC("o3"), behavior_id: args.behavior_id as string, behavior_title: "Stretch", effective_start_at: "2026-11-19T20:00:00Z",
          status: done ? "completed" : "unresolved", note: null as unknown as string, revision: `r${++revision}` };
        return { ok: true, result: { outcome: done ? "logged" : "added", occurrence: state.o3, refusal: null } };
      }
      case "remove_opportunity_occurrence": {
        const item = state[id];
        if (!item) return { ok: false, error: { code: "not_found", message: "no" } };
        if (args.expected_revision && args.expected_revision !== item.revision) {
          return { ok: true, result: { outcome: "refused", occurrence: item, refusal: { reason: "revision_changed", message: "Stretch changed since it was read." } } };
        }
        delete state[id];
        return { ok: true, result: { outcome: "removed", occurrence: item, refusal: null } };
      }
      case "list_day_notes": return { ok: true, result: { day_notes: dayNote.note === null ? [] : [{ local_date: "2026-11-19", ...dayNote }] } };
      case "update_day_note":
        if (args.expected_revision && args.expected_revision !== dayNote.revision) return { ok: false, error: { code: "conflict", message: "changed" } };
        dayNote.note = args.note as string; dayNote.revision = `d${++revision}`;
        return { ok: true, result: { day_note: { local_date: "2026-11-19", ...dayNote }, changed: true } };
      default: return { ok: true, result: {} };
    }
  };
  return { executor, calls, state, dayNote };
}

/** Runs a turn to its end; returns its result, the events it streamed and the fake account. */
async function ran(steps: Step[], fake = fakeExecutor(), extra: Partial<Parameters<typeof runChatTurn>[0]> = {}) {
  const events: ChatEvent[] = [];
  let id = 0;
  const result = await runChatTurn({
    setting: agentModelSetting("chat"), model: scriptedModel(steps),
    instructions: buildChatSystemPrompt({ timezone: "America/New_York", today: "2026-11-19", localTime: "09:00", weekday: "Thursday", sourcesOff: [] }),
    tools: buildChatToolDefinitions(ALL_ON), history: [], userMessage: "hi", executor: fake.executor, replyId: "reply-1",
    signal: AbortSignal.timeout(5_000), onEvent: (event) => events.push(event), newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, "0")}`,
    ...extra,
  });
  return { result, events, fake };
}
const tool = (name: string, input: Record<string, unknown> = {}) => ({ name, input });
const READ_TIMELINE: Step = { calls: [tool("get_timeline")] };
const MARK_MEDS: Step = { calls: [tool("set_occurrence_status", { occurrence_id: "o1", status: "completed" })] };
const MOVE_WALK: Step = { calls: [tool("move_occurrence_for_day", { occurrence_id: "o2", start_time: "18:00" })] };
const noLimit = { spend: async () => ({ ok: true as const, settle: async () => undefined }) };
/** Runs the Undo of a turn's first write. */
const undoFirst = (result: Awaited<ReturnType<typeof runChatTurn>>, fake: ReturnType<typeof fakeExecutor>, idempotencyKey: string) =>
  runChatUndo({ outcome: result.writes[0]!.outcome, plan: result.writes[0]!.undo!, executor: fake.executor, idempotencyKey });
type PendingWrite = Parameters<typeof runChatConfirm>[0]["writes"][number];
/** A waiting status write on `id` read at revision r1. */
const pendingStatus = (id: string, title: string): PendingWrite => ({ call: { name: "set_occurrence_status", args: { occurrence_id: id, status: "completed" } },
  item: { text: `Mark ${title} done`, kind: "status" }, guard: { kind: "occurrence", id, revision: "r1" } });

describe("chat turn (5A)", () => {
  it("answers a read with a muted tool line and streamed text", async () => {
    const { result, events } = await ran([READ_TIMELINE, { text: "You have Meds and Walk today." }]);
    expect(events.map((event) => event.type)).toEqual(["tool", "text"]);
    expect(result.parts).toEqual([
      { type: "tool", tool: expect.objectContaining({ subject: "timeline", text: "Looked at your Timeline", state: "done" }) },
      { type: "text", text: "You have Meds and Walk today." },
    ]);
    expect(result.writes).toHaveLength(0);
    expect(result.pending).toBeNull();
  });

  it("shows the lookup line when the model starts the call, before the read finishes", async () => {
    const order: string[] = [];
    const fake = fakeExecutor();
    const executor: ChatToolExecutor = async (...args) => { order.push(`run:${args[0]}`); return fake.executor(...args); };
    await ran([READ_TIMELINE, { text: "ok" }], { ...fake, executor },
      { onEvent: (event) => { if (event.type === "tool") order.push("line"); } });
    expect(order).toEqual(["line", "run:get_timeline"]);
  });

  it("runs the first single-record write at once with an Undo", async () => {
    const { result, fake } = await ran([MARK_MEDS, { text: "Done." }]);
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0]!.outcome).toMatchObject({ kind: "status", text: "Marked Meds done.", undo: "available", confirmed: false, occurrenceId: "o1" });
    expect(fake.state.o1!.status).toBe("completed");
    // T14: the write carries a key from the reply id and its position.
    expect(fake.calls.find((call) => call.name === "set_occurrence_status")!.key).toMatch(/^chat:reply-1:\d+$/);
  });

  it("pauses a second write in the same question, even when both arrive in one step (T12)", async () => {
    const { result, fake } = await ran([{ calls: [
      tool("set_occurrence_status", { occurrence_id: "o1", status: "completed" }),
      tool("set_occurrence_status", { occurrence_id: "o2", status: "completed" }),
    ] }, { text: "Meds is marked; Walk is waiting for your Yes." }]);
    expect(result.writes.map((write) => write.outcome.text)).toEqual(["Marked Meds done."]);
    expect(fake.state.o2!.status).toBe("unresolved");
    expect(result.pending?.confirm).toMatchObject({ question: "Make this change?", state: "pending", items: [{ text: "Mark Walk done", kind: "status" }] });
    expect(result.pending?.writes[0]!.guard).toEqual({ kind: "occurrence", id: "o2", revision: "r1" });
  });

  it("always asks before a Behavior change", async () => {
    const { result, fake } = await ran([{ calls: [tool("create_behavior", { title: "Stretch", schedules: [] })] }, { text: "Waiting for your Yes." }]);
    expect(result.writes).toHaveLength(0);
    expect(result.pending?.confirm.items).toEqual([{ text: "Create a new Behavior, Stretch", kind: "create_behavior" }]);
    expect(fake.calls.some((call) => call.name === "create_behavior")).toBe(false);
  });

  it("shows a calendar refusal with other times and runs no second write", async () => {
    const { result, events, fake } = await ran([
      { calls: [tool("move_occurrence_for_day", { occurrence_id: "o2", start_time: "19:00" })] },
      { calls: [tool("move_occurrence_for_day", { occurrence_id: "o2", start_time: "20:30" })] },
      { text: "7 pm clashes with Team dinner. 8:30 pm is free." },
    ]);
    const refusal = events.find((event) => event.type === "refusal");
    expect(refusal).toMatchObject({ refusal: { reason: "calendar_busy", alternatives: [{ startTime: "20:30" }] } });
    // The model tried the other time on its own: it waits for a Yes instead.
    expect(fake.calls.filter((call) => call.name === "move_occurrence_for_day")).toHaveLength(1);
    expect(result.pending?.confirm.items[0]!.text).toBe("Move Walk to 8:30 pm today");
  });

  it("shows the medical disclaimer once and lets the model still help with timing", async () => {
    const { result } = await ran([
      { text: "Cadence does not advise on dosing.", calls: [tool("medical_notice")] },
      { calls: [tool("get_timeline"), tool("medical_notice")] },
      { text: "Your Magnesium is at 9 pm tonight." },
    ]);
    expect(result.modelCalls).toBe(3);
    expect(result.parts.filter((part) => part.type === "text").map((part) => part.type === "text" && part.text))
      .toEqual(["Cadence does not advise on dosing.", "Your Magnesium is at 9 pm tonight."]);
    expect(result.parts.filter((part) => part.type === "notice")).toEqual([{ type: "notice", notice: { kind: "medical", text: "Cadence does not advise on medical matters." } }]);
    expect(result.toolCalls).toEqual(["get_timeline"]);
  });

  it("lets the model answer when it calls the medical notice before writing anything", async () => {
    const { result } = await ran([{ calls: [tool("medical_notice")] }, { text: "Cadence does not advise on medical matters; a pharmacist can help." }]);
    expect(result.modelCalls).toBe(2);
    expect(result.parts.map((part) => part.type)).toEqual(["notice", "text"]);
  });

  it("stops at 8 tool calls and answers", async () => {
    const reads = Array.from({ length: 12 }, () => (READ_TIMELINE as Step));
    const { result, fake } = await ran([...reads, { text: "Here is what I found." }]);
    expect(fake.calls.filter((call) => call.name === "get_timeline")).toHaveLength(8);
    expect(result.parts.at(-1)).toEqual({ type: "text", text: "Here is what I found." });
  });

  it("shows outcomes first, then the budget line, when the budget runs out mid-question (T20)", async () => {
    let reservations = 0;
    const { result, events } = await ran(
      [MARK_MEDS, { text: "Done." }],
      fakeExecutor(),
      { spend: async () => (++reservations === 1 ? { ok: true, settle: async () => undefined } : { ok: false, retryAt: "2026-12-01T00:00:00Z" }) },
    );
    expect(events.map((event) => event.type)).toEqual(["outcome", "alert"]);
    expect(result.stop).toBe("budget_reached");
    expect(result.parts.at(-1)).toMatchObject({ type: "alert", alert: { code: "budget_reached", retryAt: "2026-12-01T00:00:00Z" } });
  });

  it("stops at the question's spending ceiling", async () => {
    const reads = Array.from({ length: 6 }, () => (READ_TIMELINE as Step));
    const { result } = await ran([...reads, { text: "ok" }], fakeExecutor(), {
      setting: agentModelSetting("chat"), limits: { questionCeilingMicrodollars: 1 },
      ...noLimit,
    });
    expect(result.stop).toBe("ceiling");
    expect(result.modelCalls).toBe(1);
  });

  it("judges the ceiling on measured spend, not the reservation estimate", async () => {
    const setting = agentModelSetting("chat");
    const perCall = usageMicrodollars(modelPrice(setting.model)!, { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 50 })!;
    const { result } = await ran([READ_TIMELINE, READ_TIMELINE, { text: "ok" }], fakeExecutor(), {
      setting, limits: { questionCeilingMicrodollars: perCall * 4 },
      ...noLimit,
    });
    expect(result.stop).toBe("answered");
    expect(result.modelCalls).toBe(3);
  });

  it("stops at the next safe point when the person presses Stop", async () => {
    const stop = new AbortController();
    const fake = fakeExecutor();
    const executor: ChatToolExecutor = async (name, args, options) => {
      const result = await fake.executor(name, args, options);
      if (name === "set_occurrence_status") stop.abort();
      return result;
    };
    const { result } = await ran([
      { calls: [tool("set_occurrence_status", { occurrence_id: "o1", status: "completed" }),
        tool("update_occurrence_note", { occurrence_id: "o2", note: "later" })] },
      { calls: [tool("set_occurrence_status", { occurrence_id: "o2", status: "completed" })] },
      { text: "Done." },
    ], { ...fake, executor }, { stop: stop.signal });
    expect(result.stop).toBe("stopped");
    expect(result.modelCalls).toBe(1);
    // The write that ran stays with its Undo; the waiting one is dropped, not offered.
    expect(result.writes).toHaveLength(1);
    expect(result.pending).toBeNull();
    expect(result.parts.map((part) => part.type)).toEqual(["outcome", "notice"]);
    expect(result.parts.at(-1)).toEqual({ type: "notice", notice: { kind: "stopped", text: "Stopped." } });
    expect(fake.calls.filter((call) => call.name === "update_occurrence_note")).toHaveLength(0);
  });

  it("never lets the model choose an idempotency key", async () => {
    const { fake } = await ran([{ calls: [tool("set_occurrence_status", { occurrence_id: "o1", status: "completed", idempotency_key: "model-chosen-key" })] }, { text: "ok" }]);
    const write = fake.calls.find((call) => call.name === "set_occurrence_status")!;
    expect(write.args.idempotency_key).toBeUndefined();
    expect(write.key).not.toBe("model-chosen-key");
  });
});

describe("chat confirm and Undo (5A)", () => {
  it("runs every pending write after Yes, with keys from the confirm", async () => {
    const fake = fakeExecutor();
    const run = await runChatConfirm({ confirmId: "c1", writes: [pendingStatus("o1", "Meds"), pendingStatus("o2", "Walk")], executor: fake.executor });
    expect(run.state).toBe("accepted");
    expect(run.writes.map((write) => write.outcome.text)).toEqual(["Marked Meds done.", "Marked Walk done."]);
    expect(run.writes.every((write) => write.outcome.confirmed)).toBe(true);
    expect(fake.calls.filter((call) => call.name === "set_occurrence_status").map((call) => call.key)).toEqual(["chat:c1:0", "chat:c1:1"]);
  });

  it("does nothing on Yes when a listed record changed (T13)", async () => {
    const fake = fakeExecutor();
    fake.state.o2 = { ...fake.state.o2!, revision: "r9" };
    const run = await runChatConfirm({ confirmId: "c1", executor: fake.executor, writes: [pendingStatus("o2", "Walk")] });
    expect(run.state).toBe("expired");
    expect(fake.calls.some((call) => call.name === "set_occurrence_status")).toBe(false);
  });

  it("adds an opportunity at once, and Undo takes it back off today", async () => {
    const { result, fake } = await ran([{ calls: [tool("add_opportunity_occurrence", { behavior_id: "b-stretch", start_time: "15:00" })] }, { text: "Added." }]);
    const write = result.writes[0]!;
    expect(write.outcome).toMatchObject({ kind: "opportunity", text: "Added Stretch to today at 3 pm.", undo: "available" });
    expect(write.undo?.call).toEqual({ name: "remove_opportunity_occurrence", args: { occurrence_id: "o3", expected_revision: fake.state.o3!.revision } });
    expect(await runChatUndo({ outcome: write.outcome, plan: write.undo!, executor: fake.executor, idempotencyKey: "chat:undo:o1" })).toMatchObject({ ok: true });
    expect(fake.state.o3).toBeUndefined();
  });

  it("offers no Undo for Done now, and shows a taken time as a refusal with other times", async () => {
    const { result: logged } = await ran([{ calls: [tool("add_opportunity_occurrence", { behavior_id: "b-stretch", mark_completed: true })] }, { text: "ok" }]);
    expect(logged.writes[0]!.outcome).toMatchObject({ kind: "opportunity", undo: "unavailable" });
    expect(logged.writes[0]!.undo).toBeNull();
    const busy = await ran([{ calls: [tool("add_opportunity_occurrence", { behavior_id: "b-stretch", start_time: "19:00" })] }, { text: "ok" }]);
    expect(busy.result.writes).toHaveLength(0);
    expect(busy.events.find((event) => event.type === "refusal")).toMatchObject({
      refusal: { kind: "opportunity", reason: "calendar_busy", alternatives: [{ startTime: "20:30" }] },
    });
  });

  it("waits for a Yes before a second opportunity in the same question", async () => {
    const { result } = await ran([{ calls: [
      tool("add_opportunity_occurrence", { behavior_id: "b-stretch", start_time: "15:00" }),
      tool("add_opportunity_occurrence", { behavior_id: "b-read", preset: "evening" }),
    ] }, { text: "ok" }]);
    expect(result.writes).toHaveLength(1);
    expect(result.pending?.writes.map((write) => write.item)).toEqual([{ text: "Add Stretch to today this evening", kind: "opportunity" }]);
  });

  it("Undo after a note edit restores the old text (T11)", async () => {
    const { result, fake } = await ran([{ calls: [tool("update_occurrence_note", { occurrence_id: "o1", note: "new note" })] }, { text: "Saved." }]);
    expect(fake.state.o1!.note).toBe("new note");
    const undo = await undoFirst(result, fake, "chat:undo:x1");
    expect(undo).toEqual({ ok: true, text: "Undid: Saved a note on Meds." });
    expect(fake.state.o1!.note).toBe("old note");
  });

  it("Undo refuses when the person changed the item since", async () => {
    const { result, fake } = await ran([MARK_MEDS, { text: "ok" }]);
    fake.state.o1 = { ...fake.state.o1!, status: "not_completed" };
    const undo = await undoFirst(result, fake, "chat:undo:x2");
    expect(undo).toEqual({ ok: false, reason: "changed" });
  });

  it("Undo of a move reverts it", async () => {
    const { result, fake } = await ran([MOVE_WALK, { text: "ok" }]);
    const undo = await undoFirst(result, fake, "chat:undo:x3");
    expect(undo.ok).toBe(true);
    expect(fake.calls.at(-1)).toMatchObject({ name: "revert_occurrence_move", args: { occurrence_id: "o2", expected_revision: expect.any(String) } });
  });

  it("Undo of a move refuses after the person moved the item again", async () => {
    const { result, fake } = await ran([MOVE_WALK, { text: "ok" }]);
    // The person moves Walk again from the Timeline.
    fake.state.o2 = { ...fake.state.o2!, effective_start_at: "2026-11-20T00:00:00Z", revision: "r-timeline" };
    const undo = await undoFirst(result, fake, "chat:undo:x4");
    expect(undo).toEqual({ ok: false, reason: "changed" });
    expect(fake.state.o2!.effective_start_at).toBe("2026-11-20T00:00:00Z");
  });

  it("does nothing on Yes when the day note changed while waiting", async () => {
    const fake = fakeExecutor();
    const run = () => runChatConfirm({ confirmId: "c2", executor: fake.executor, writes: [
      { call: { name: "update_day_note", args: { local_date: "2026-11-19", note: "Chat's text" } }, item: { text: "Save a day note", kind: "day_note" }, guard: { kind: "day_note", id: "2026-11-19", revision: "d1" } },
    ] });
    fake.dayNote.note = "Person's newer text"; fake.dayNote.revision = "d7";
    expect((await run()).state).toBe("expired");
    expect(fake.dayNote.note).toBe("Person's newer text");
  });

  it("preserves a manual note edit when a partially applied Yes is retried", async () => {
    const fake = fakeExecutor();
    const writes: Parameters<typeof runChatConfirm>[0]["writes"] = [
      {
        call: { name: "set_occurrence_status", args: { occurrence_id: "o1", status: "completed" } },
        item: { text: "Mark Meds done", kind: "status" },
        guard: { kind: "occurrence", id: "o1", revision: "r1" },
      },
      {
        call: { name: "update_occurrence_note", args: { occurrence_id: "o2", note: "Chat's note" } },
        item: { text: "Save a note on Walk", kind: "occurrence_note" },
        guard: { kind: "occurrence", id: "o2", revision: "r1" },
      },
    ];
    const receipts = new Map<string, ChatToolResult>();
    let interrupt = true;
    const executor: ChatToolExecutor = async (name, args, options) => {
      const key = options.idempotencyKey;
      if (!key) return fake.executor(name, args, options);
      const receipt = receipts.get(key);
      if (receipt) return receipt;
      if (name === "update_occurrence_note" && interrupt) {
        interrupt = false;
        throw new Error("Connection interrupted");
      }
      const result = await fake.executor(name, args, options);
      receipts.set(key, result);
      return result;
    };
    const confirm = { confirmId: "c-interrupted", writes, executor };
    await expect(runChatConfirm(confirm)).rejects.toThrow("Connection interrupted");
    expect(fake.state.o1!.status).toBe("completed");
    expect(fake.state.o2!.note).toBe("old note");

    fake.state.o2 = { ...fake.state.o2!, note: "Saved from Timeline", revision: "r-timeline" };
    await runChatConfirm({ ...confirm, resumed: true });

    expect(fake.state.o2!.note).toBe("Saved from Timeline");
    expect(fake.calls.filter((call) => call.name === "set_occurrence_status")).toHaveLength(1);
  });

  it("a resumed Yes finishes without re-checking guards its own writes changed", async () => {
    const fake = fakeExecutor();
    fake.state.o1 = { ...fake.state.o1!, status: "completed", revision: "r5" }; // the first Yes already ran this write
    const run = await runChatConfirm({ confirmId: "c3", executor: fake.executor, resumed: true, writes: [pendingStatus("o1", "Meds")] });
    expect(run.state).toBe("accepted");
  });
});

describe("chat writes survive a failed turn (5A)", () => {
  it("stores each write before the turn goes on", async () => {
    const stored: string[] = [];
    await ran([MARK_MEDS, { text: "Done." }], fakeExecutor(), { onWrite: async (write) => { stored.push(write.outcome.text); } });
    expect(stored).toEqual(["Marked Meds done."]);
  });

  it("keeps streamed parts in order, joining text deltas", () => {
    const parts: ChatPart[] = [];
    const outcome = { id: "o", kind: "status" as const, text: "Marked Meds done.", confirmed: false, undo: "available" as const };
    for (const event of [{ type: "text", delta: "Marking " }, { type: "text", delta: "it." }, { type: "outcome", outcome },
      { type: "confirm", confirm: {} }, { type: "text", delta: "Then" }] as ChatEvent[]) recordSentPart(parts, event);
    expect(parts).toEqual([{ type: "text", text: "Marking it." }, { type: "outcome", outcome }, { type: "text", text: "Then" }]);
  });
});

describe("chat history and tools (5A)", () => {
  const message = (role: "user" | "assistant", text: string, index: number): ChatMessage => ({ id: `m${index}`, role, createdAt: "2026-11-19T00:00:00Z", parts: [{ type: "text", text }] });

  it("resends at most the history cap plus a code-written summary (T21)", () => {
    const history = Array.from({ length: 40 }, (_, index) => message(index % 2 ? "assistant" : "user", `message ${index}`, index));
    const messages = buildHistoryMessages({ history, summary: summarizeOlderMessages(history, 20), userMessage: "now?" }, 20);
    expect(messages).toHaveLength(21);
    for (const words of ["Summary of earlier messages", "Person: message 0"]) expect(String(messages.at(-1)!.content)).toContain(words);
  });

  it("tells the model after any history that earlier replies are not a source", () => {
    const first = buildHistoryMessages({ history: [], userMessage: "hi" }, 20);
    expect(first.at(-1)!.content).toBe("hi");
    const later = buildHistoryMessages({ history: [message("user", "hi", 0), message("assistant", "Hello.", 1)], userMessage: "and Walk?" }, 20);
    expect(String(later.at(-1)!.content)).toMatch(/^and Walk\?\n\n\(Cadence note: earlier replies are not a source\./);
  });

  it("leaves read lines out of resent history but keeps outcomes", () => {
    const text = messageText({ id: "a", role: "assistant", createdAt: "", parts: [
      { type: "tool", tool: { id: "t", subject: "calendar", text: "Looked at your calendar", state: "done" } },
      { type: "text", text: "You have Team dinner at 7." },
      { type: "outcome", outcome: { id: "o", kind: "status", text: "Marked Meds done.", confirmed: false, undo: "done" } },
    ] });
    expect(text).toBe("You have Team dinner at 7.\n[Cadence: Marked Meds done. Then undone.]");
  });

  it("cuts tool results to 12 KB, shortening lists first", () => {
    const big = { items: Array.from({ length: 500 }, (_, index) => ({ index, title: "x".repeat(80) })) };
    const trimmed = trimToolResult(big);
    expect(Buffer.byteLength(trimmed)).toBeLessThanOrEqual(12 * 1024);
    expect(JSON.parse(trimmed).items.at(-1)).toHaveProperty("omitted");
  });

  it("hides note tools when Notes is off and calendar tools when every calendar is off", () => {
    const names = buildChatToolDefinitions({ notes: false, googleCalendar: false, outlookCalendar: false, icloudCalendar: false, hevy: true }).map((tool) => tool.name);
    for (const hidden of ["list_day_notes", "update_occurrence_note", "list_calendar_events"]) expect(names).not.toContain(hidden);
    for (const shown of ["list_workouts", "search_advice"]) expect(names).toContain(shown);
  });

  it("gives the model no top-level anyOf and no idempotency key", () => {
    for (const tool of buildChatToolDefinitions(ALL_ON)) {
      expect(tool.inputSchema).not.toHaveProperty("anyOf");
      expect(tool.inputSchema).not.toHaveProperty("oneOf");
      expect(Object.keys((tool.inputSchema.properties ?? {}) as object)).not.toContain("idempotency_key");
    }
  });
});

describe("chat follows the AI features setting (4F)", () => {
  const none = { googleCalendar: false, outlookCalendar: false, icloudCalendar: false, hevy: false };
  const allOn = { approvedAt: "2026-11-20T09:00:00Z", revision: 1, dailyBriefEnabled: true, tipsEnabled: true, chatEnabled: true,
    includeNotes: true, includeReminderHistory: true, useConnectedSources: true, excludedSources: none };

  it("is off before the approval and when chat is turned off", () => {
    expect(chatEnabled(aiSettingsFromStored({ ...allOn, approvedAt: null }))).toBe(false);
    expect(chatEnabled(aiSettingsFromStored({ ...allOn, chatEnabled: false }))).toBe(false);
    expect(chatEnabled(aiSettingsFromStored(allOn))).toBe(true);
  });

  it("reads only the sources left on", () => {
    expect(chatSources(aiSettingsFromStored({ ...allOn, includeNotes: false, excludedSources: { ...none, hevy: true } })))
      .toEqual({ notes: false, googleCalendar: true, outlookCalendar: true, icloudCalendar: true, hevy: false });
    expect(Object.values(chatSources(aiSettingsFromStored({ ...allOn, chatEnabled: false })))).toEqual([false, false, false, false, false]);
  });
});

// Chat engine: a calendar or Hevy read that fails is logged with its source and code only.
describe("chat connector read logs", () => {
  const caller = { client: {}, user: { id: "owner" } } as never;
  const on = { notes: true, googleCalendar: false, outlookCalendar: true, icloudCalendar: false, hevy: true };
  let warn: MockInstance<typeof console.warn>;
  beforeEach(() => { warn = vi.spyOn(console, "warn").mockImplementation(() => undefined); });
  afterEach(() => { vi.restoreAllMocks(); vi.resetAllMocks(); });
  const readsFor = () => liveChatConnectorReads(caller, on, new AbortController().signal);

  it("logs a failed Outlook read with its source and code, and no message text", async () => {
    mocks.outlook.mockRejectedValue(Object.assign(new Error("secret provider text"), { code: "provider_unavailable" }));
    const read = await readsFor().calendarEvents("2026-11-21", "2026-11-21");
    expect(read.sources).toEqual([{ source: "googleCalendar", state: "off" }, { source: "outlookCalendar", state: "failed" }, { source: "icloudCalendar", state: "off" }]);
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.parse(String(warn.mock.calls[0]![0]));
    expect(logged).toMatchObject({ name: "chat_source_read_failed", context: { source: "outlookCalendar", code: "provider_unavailable", error_name: "Error" } });
    expect(JSON.stringify(logged)).not.toContain("secret");
  });

  it("logs a failed Hevy read the same way", async () => {
    mocks.hevy.mockRejectedValue(Object.assign(new Error("x"), { code: "timeout" }));
    await readsFor().workouts("2026-11-15", "2026-11-21");
    expect(JSON.parse(String(warn.mock.calls[0]![0]))).toMatchObject({ context: { source: "hevy", code: "timeout" } });
  });

  it("reports Outlook connected with no calendars chosen, points to Settings, and logs nothing", async () => {
    mocks.outlook.mockRejectedValue(Object.assign(new Error("invalid_request"), { code: "invalid_request" }));
    mocks.outlookConnection.mockResolvedValue({ status: "connected", preferences: { selectedSourceIds: [] } });
    const reads = readsFor();
    const read = await reads.calendarEvents("2026-11-21", "2026-11-21");
    expect(read.sources).toContainEqual({ source: "outlookCalendar", state: "no_calendars" });
    expect(warn).not.toHaveBeenCalled();
    const run = createLiveChatExecutor({ context: {} as never, sources: on, reads, today: () => "2026-11-21" });
    const result = await run("list_calendar_events", { start_date: "2026-11-21", end_date: "2026-11-21" }, {} as never);
    for (const words of ["Outlook Calendar is connected, but no calendars are chosen", "Connected sources"]) expect(JSON.stringify(result)).toContain(words);
  });

  it("still reports a failure when Outlook has calendars chosen", async () => {
    mocks.outlook.mockRejectedValue(Object.assign(new Error("invalid_request"), { code: "invalid_request" }));
    mocks.outlookConnection.mockResolvedValue({ status: "connected", preferences: { selectedSourceIds: ["cal-1"] } });
    const read = await readsFor().calendarEvents("2026-11-21", "2026-11-21");
    expect(read.sources).toContainEqual({ source: "outlookCalendar", state: "failed" });
  });
});

// Ticket 361 (D33): Chat can propose a pairing and, on the person's Yes, apply the same
// ordinary move. With CADENCE_ALONGSIDE off the tool is neither offered nor run.
describe("Chat's pairing tool", () => {
  const TZ = "America/New_York";
  const DAY = "2026-11-25";
  const local = (time: string) => Temporal.PlainDateTime.from(`${DAY}T${time}`).toZonedDateTime(TZ).toInstant();
  const HOME: EffectiveWhere = { kind: "home", source: "person" };

  function item(id: string, start: string, minutes: number, extra: Partial<BriefMoveDayItem> = {}): BriefMoveDayItem {
    const begin = local(start);
    return {
      occurrenceId: id, behaviorId: `b-${id}`, title: id, status: "unresolved", localDate: DAY, scheduleKind: "exact",
      start: begin, end: begin.add({ minutes }), length: { minutes, source: "behavior_duration", assumed: false },
      alongside: false, alongsideSource: "default", where: HOME, revision: `rev-${id}`, behaviorRevision: `brev-${id}`, ...extra,
    };
  }
  const DAY_ITEMS = [item("helmet", "14:00", 10, { alongside: true, alongsideSource: "guess", title: "Red light helmet" }), item("reading", "20:00", 45, { title: "Reading" })];
  const day = (items: readonly BriefMoveDayItem[], neverMove: readonly string[] = []) => ({ items, behaviors: new Map(), occurrences: new Map(),
    neverMoveBehaviorIds: new Set(neverMove), staleEstimateBehaviorIds: new Set() });
  const noEvidence = async () => ({ doneTogether: [], crowdedHours: [] });

  beforeEach(() => { vi.resetAllMocks(); mocks.readDay.mockResolvedValue(day(DAY_ITEMS)); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("is offered only with CADENCE_ALONGSIDE on, last, as a read", () => {
    const off = buildChatToolDefinitions(ALL_ON).map((tool) => tool.name);
    expect(off).not.toContain(CHAT_PAIRING_TOOL);
    expect(buildChatToolDefinitions(ALL_ON, { alongside: false }).map((tool) => tool.name)).toEqual(off);
    const on = buildChatToolDefinitions(ALL_ON, { alongside: true }).map((tool) => tool.name);
    expect(on).toEqual([...off, CHAT_PAIRING_TOOL]);
    expect(isChatWrite(CHAT_PAIRING_TOOL)).toBe(false);
    expect(CHAT_TOOL_SUBJECT[CHAT_PAIRING_TOOL]).toBe("timeline");
    expect(CHAT_ALONGSIDE_PAIRING_RULE).toMatch(/move_occurrence_for_day/);
  });

  it("plans only pairings that help, unless the person asked about one item", async () => {
    const base = { supabase: {} as never, userId: "u", localDate: DAY, timezone: TZ, now: local("08:00"), calendarBusy: [], readEvidence: noEvidence };
    expect(await planChatPairings(base)).toEqual({ pairings: [] });
    const asked = await planChatPairings({ ...base, occurrenceId: "helmet" });
    expect(asked.pairings).toEqual([{
      occurrence_id: "helmet", title: "Red light helmet", expected_revision: "rev-helmet", current_start_at: local("14:00").toString(),
      start_at: local("20:00").toString(), start_time: "20:00",
      host: { occurrence_id: "reading", title: "Reading", start_at: local("20:00").toString() }, helps: [],
    }]);
    // "Don't suggest moving this" stops Chat's own suggestions, not one the person asked for.
    mocks.readDay.mockResolvedValue(day(DAY_ITEMS, ["b-helmet"]));
    const evidence = async () => ({ doneTogether: [{ behaviorId: "b-helmet", otherBehaviorId: "b-reading" }], crowdedHours: [] });
    expect(await planChatPairings({ ...base, readEvidence: evidence })).toEqual({ pairings: [] });
    expect((await planChatPairings({ ...base, readEvidence: evidence, occurrenceId: "helmet" })).pairings).toHaveLength(1);
  });

  it("runs from the executor only with the flag on, checking today's calendar", async () => {
    const calendarEvents = vi.fn(async () => ({ events: [], sources: [] }));
    const executor = createLiveChatExecutor({
      context: { userId: "u", supabase: {}, now: new Date(local("08:00").epochMilliseconds) } as unknown as IntegrationContext,
      sources: ALL_ON, reads: { calendarEvents, workouts: async () => ({ workouts: [], sources: [] }) } as never,
      today: () => DAY, timezone: TZ,
    });
    expect(await executor(CHAT_PAIRING_TOOL, { occurrence_id: "helmet" }, { idempotencyKey: null })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(calendarEvents).not.toHaveBeenCalled();
    vi.stubEnv("CADENCE_ALONGSIDE", "on");
    const result = await executor(CHAT_PAIRING_TOOL, { occurrence_id: "helmet" }, { idempotencyKey: null });
    expect(result).toMatchObject({ ok: true, result: { pairings: [{ occurrence_id: "helmet", start_time: "20:00", host: { title: "Reading" } }] } });
    expect(calendarEvents).toHaveBeenCalledWith(DAY, DAY);
  });
});
