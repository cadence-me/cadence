import { describe, expect, it, vi } from "vitest";
import { runChatConfirm, runChatUndo, type ChatConfirmRun } from "@/lib/services/chat/chat-confirm";
import { guardFrom, noteHash, type ChatPendingWrite, type ChatToolExecutor, type ChatToolResult } from "@/lib/services/chat/chat-writes";

const success = (result: unknown): ChatToolResult => ({ ok: true, result });
const failure = (code: string) => ({ ok: false as const, error: { code, message: code } });

function account() {
  const step = (id: string) => ({ id, revision: "initial", status: "unresolved", note: "original" });
  const rows = new Map(["one", "two"].map((id) => [id, step(id)]));
  const receipts = new Map<string, ChatToolResult>();
  const slotCall = { name: "set_parent_occurrence_status" as const,
    args: { parent_behavior_id: "parent", occurrence_ids: ["one", "two"], status: "completed" } };
  const slot: ChatPendingWrite = { call: slotCall, guard: guardFrom({ slot: [...rows.values()] }, slotCall),
    item: { kind: "status", text: "Mark the routine done" } };
  const note = (id: string): ChatPendingWrite => ({
    call: { name: "update_occurrence_note", args: { occurrence_id: id, note: "from chat" } },
    guard: guardFrom({ occurrence: rows.get(id) }), noteHash: noteHash(rows.get(id)!.note), item: { kind: "occurrence_note", text: "Save a note" },
  });
  let seq = 0;
  const execute: ChatToolExecutor = async (name, args, options) => {
    const key = options.idempotencyKey;
    if (name === "get_timeline") return success({ days: [{ occurrences: [...rows.values()] }] });
    if (name === "get_behavior") return success({ behavior: { id: "parent", title: "Routine" } });
    const id = String(args.occurrence_id);
    const before = rows.get(id)!;
    if (name === "get_occurrence") return success({ occurrence: before });
    if (!key) throw new Error("Write without a key");
    if (receipts.has(key)) throw new Error("Attempted to run a committed write");
    let result: ChatToolResult;
    if (name === "update_occurrence_note") {
      if (args.expected_revision !== before.revision) return failure("conflict");
      const after = { ...before, note: String(args.note), revision: `r${++seq}` };
      rows.set(id, after);
      result = success({ occurrence: after, changed: true });
    } else if (name === "set_parent_occurrence_status") {
      const changed = [...rows.keys()];
      for (const [stepId, row] of rows) rows.set(stepId, { ...row, status: "completed", revision: `r${++seq}` });
      result = success({ occurrences: [...rows.values()], changed_occurrence_ids: changed, changed: true });
    } else throw new Error(`Unexpected tool ${name}`);
    receipts.set(key, result);
    return result;
  };
  const replay = vi.fn(async (_call: unknown, key: string) => receipts.get(key) ?? failure("conflict"));
  return { rows, receipts, slot, note, execute, replay };
}

describe("Chat confirmation recovery", () => {
  it.each(["slot then step", "step then slot"])("accepts this confirmation's own revisions in either direction: %s", async (order) => {
    const app = account();
    const note = app.note("one");
    const writes = order === "slot then step" ? [app.slot, note] : [note, app.slot];
    const run = await runChatConfirm({ confirmId: "c", writes, executor: app.execute, replay: app.replay });
    expect(run.refusals).toEqual([]);
    expect(run.writes).toHaveLength(2);
    expect(app.rows.get("one")).toMatchObject({ status: "completed", note: "from chat" });
  });

  it("refuses a manual edit after a confirmed routine mark", async () => {
    const app = account();
    const run = await runChatConfirm({
      confirmId: "c", writes: [app.slot, app.note("one")], executor: app.execute,
      onWrite: async () => {
        app.rows.set("one", { ...app.rows.get("one")!, note: "manual", revision: "manual" });
      },
    });
    expect(run.writes).toHaveLength(1);
    expect(run.refusals).toMatchObject([{ reason: "conflict" }]);
    expect(app.rows.get("one")!.note).toBe("manual");
  });

  it("does not let a routine mark authorize overwriting a note edited during the mark", async () => {
    const app = account();
    const writes = [app.slot, app.note("one")];
    const executor: ChatToolExecutor = async (name, args, options) => {
      if (name === "set_parent_occurrence_status") app.rows.set("one", { ...app.rows.get("one")!, note: "manual", revision: "manual" });
      return app.execute(name, args, options);
    };
    const run = await runChatConfirm({ confirmId: "c", writes, executor });
    expect(run.refusals).toMatchObject([{ reason: "conflict" }]);
    expect(app.rows.get("one")).toMatchObject({ note: "manual", status: "completed" });
  });

  it.each(["rate_limited", "internal_error", "service_unavailable"])("saves the earlier Undo on a definitive %s", async (code) => {
    const app = account();
    const saved = vi.fn(async () => {});
    const executor: ChatToolExecutor = async (name, args, options) => options.idempotencyKey === "chat:c:1"
      ? failure(code) : app.execute(name, args, options);
    const run = await runChatConfirm({
      confirmId: "c", writes: [app.note("one"), app.note("two")], executor, onWrite: saved, replay: app.replay,
    });
    expect(run.state).toBe("accepted");
    expect(run.refusals).toMatchObject([{ reason: code }]);
    expect(app.replay).toHaveBeenCalledTimes(code === "rate_limited" ? 0 : 1);
    expect(saved).toHaveBeenCalledOnce();
    const [write] = run.writes;
    expect(await runChatUndo({ outcome: write!.outcome, plan: write!.undo!, executor, idempotencyKey: "undo-one" })).toMatchObject({ ok: true });
    expect(app.rows.get("one")!.note).toBe("original");
  });

  it("recovers a success receipt after an ambiguous error and writes only once", async () => {
    const app = account();
    const executor: ChatToolExecutor = async (name, args, options) => {
      const done = await app.execute(name, args, options);
      return options.idempotencyKey ? failure("internal_error") : done;
    };
    const run = await runChatConfirm({ confirmId: "c", writes: [app.note("one")], executor, replay: app.replay });
    expect(app.replay).toHaveBeenCalledOnce();
    expect(run.refusals).toEqual([]);
    expect(run.writes[0]?.undo?.call.args.note).toBe("original");
    expect(app.receipts.size).toBe(1);
  });

  it("restores the original note when saving its confirmed action failed after commit", async () => {
    const app = account();
    const write = { ...app.note("one"), previousNote: "original" };
    await expect(runChatConfirm({ confirmId: "c", writes: [write], executor: app.execute, replay: app.replay,
      onWrite: async () => { throw new Error("action save interrupted"); },
    })).rejects.toThrow("action save interrupted");
    const resumed = await runChatConfirm({ confirmId: "c", writes: [write], executor: app.execute, replay: app.replay, resumed: true });
    expect(app.receipts.size).toBe(1);
    const [saved] = resumed.writes;
    expect(saved!.undo?.call.args).toMatchObject({ note: "original", expected_revision: app.rows.get("one")!.revision });
    await runChatUndo({ outcome: saved!.outcome, plan: saved!.undo!, executor: app.execute, idempotencyKey: "undo" });
    expect(app.rows.get("one")!.note).toBe("original");
  });

  it("keeps the original Undo and recovers a dependent step after the receipt store returns", async () => {
    const app = account();
    const writes = [app.slot, app.note("two")];
    const saved = new Map<string, ChatConfirmRun["writes"][number]>();
    const executor: ChatToolExecutor = async (name, args, options) =>
      options.idempotencyKey === "chat:c:1" ? failure("service_unavailable") : app.execute(name, args, options);
    await expect(runChatConfirm({ confirmId: "c", writes, executor, replay: async () => failure("service_unavailable"),
      onWrite: async (write) => { saved.set(write.outcome.id, write); },
    })).rejects.toThrow("service_unavailable");
    const [original] = saved.values();
    expect(original!.undo!.calls).toHaveLength(2);
    const resumed = await runChatConfirm({ confirmId: "c", writes, executor: app.execute, replay: app.replay, savedActions: saved, resumed: true });
    expect(resumed.refusals).toEqual([]);
    expect(resumed.writes[0]!.outcome.id).toBe(original!.outcome.id);
    expect(resumed.writes[0]!.undo).toEqual(original!.undo);
    expect(app.replay).toHaveBeenCalledTimes(1);
    expect([...app.receipts.keys()]).toEqual(["chat:c:0", "chat:c:1"]);
  });
});

it("stores the first Undo before the next write and shows it only once after a resumed Yes", async () => {
  const { answerChatConfirm } = await import("@/lib/services/chat/chat.service");
  const storage = await import("@/lib/db/chat.repo");
  const settings = await import("@/lib/services/chat/chat-settings");
  const executors = await import("@/lib/services/chat/chat-executor");
  const { applyConfirmResponse } = await import("@/lib/ui/chat");
  const { CHAT_FIXTURE_CONFIRM } = await import("@/app/design-system/chat-fixtures");
  const app = account();
  const writes = [app.note("one"), app.note("two")];
  const message = CHAT_FIXTURE_CONFIRM.messages.find((row) => row.parts.some((part) => part.type === "confirm"))!;
  const confirm = message.parts.find((part) => part.type === "confirm")!.confirm;
  const row = { id: confirm.id, conversationId: "conversation", messageId: message.id, confirm, writes,
    state: "answering", expiresAt: confirm.expiresAt };
  let parts = message.parts;
  const actions = new Map<string, StoredAction>();
  type StoredAction = Parameters<typeof storage.saveChatActions>[1]["actions"][number];
  const profile = { select: () => profile, eq: () => profile, maybeSingle: async () => ({ data: { timezone: "UTC" } }) };
  const session = { caller: { user: { id: "person" }, client: { from: () => profile } }, context: { supabase: {} } };
  const answer = () => answerChatConfirm(session as unknown as Parameters<typeof answerChatConfirm>[0], { confirmId: row.id, answer: "yes" });
  let disconnected = true;
  try {
    vi.spyOn(storage, "claimChatConfirm").mockResolvedValueOnce({ row, claimed: true }).mockResolvedValue({ row, claimed: true, resumed: true });
    vi.spyOn(storage, "releaseChatConfirm").mockResolvedValue();
    vi.spyOn(storage, "finishChatConfirm").mockResolvedValue();
    vi.spyOn(storage, "saveChatActions").mockImplementation(async (_client, input) => {
      for (const action of input.actions) if (!actions.has(action.outcome.id)) actions.set(action.outcome.id, action);
    });
    vi.spyOn(storage, "updateChatMessageParts").mockImplementation(async (_client, _messageId, change) => { parts = change(parts); });
    vi.spyOn(storage, "readConfirmedChatActions").mockImplementation(async () => [...actions.values()].map((action) => ({
      outcome: action.outcome, undoPlan: action.undoPlan as never,
    })));
    vi.spyOn(settings, "readChatAiSettings").mockResolvedValue({} as never);
    vi.spyOn(settings, "chatSources").mockReturnValue({ notes: true, hevy: false, googleCalendar: false, icloudCalendar: false, outlookCalendar: false });
    vi.spyOn(executors, "liveChatConnectorReads").mockReturnValue({} as never);
    vi.spyOn(executors, "createLiveChatExecutor").mockReturnValue(async (name, args, options) => {
      if (args.occurrence_id === "two" && options.idempotencyKey && disconnected) {
        expect(actions.size).toBe(1);
        return failure("service_unavailable");
      }
      if (options.replayOnly) return app.receipts.get(options.idempotencyKey!) ?? failure("conflict");
      return app.execute(name, args, options);
    });
    await expect(answer()).rejects.toThrow("service_unavailable");
    expect(parts.filter((part) => part.type === "outcome")).toHaveLength(1);
    expect([...actions.values()][0]!.undoPlan).toMatchObject({ call: { args: { note: "original" } } });
    const partial = { ...CHAT_FIXTURE_CONFIRM, messages: CHAT_FIXTURE_CONFIRM.messages.map((item) =>
      item.id === message.id ? { ...item, parts } : item) };
    disconnected = false;
    const done = await answer();
    expect(done.confirm.state).toBe("accepted");
    expect(app.receipts.size).toBe(2);
    expect(actions.size).toBe(2);
    const ids = (items: typeof parts) => items.flatMap((part) => part.type === "outcome" ? [part.outcome.id] : []);
    const live = applyConfirmResponse(partial, done).messages.find((item) => item.id === message.id)!;
    expect(ids(parts)).toEqual([...actions.keys()]);
    expect(ids(live.parts)).toEqual([...actions.keys()]);
  } finally {
    vi.restoreAllMocks();
  }
});
