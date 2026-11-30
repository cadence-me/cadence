import { describe, expect, it, vi } from "vitest";
import { runChatConfirm } from "@/lib/services/chat/chat-confirm";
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
});
