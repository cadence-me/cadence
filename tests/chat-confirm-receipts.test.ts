import { describe, expect, it, vi } from "vitest";
import { writeOperationHandlers } from "@/lib/integrations/operations/write";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { runChatConfirm } from "@/lib/services/chat/chat-confirm";
import { createLiveChatExecutor, type ChatConnectorReads } from "@/lib/services/chat/chat-executor";
import type { ChatToolExecutor, ChatWriteCall } from "@/lib/services/chat/chat-writes";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));

const id = "22500000-0000-4000-8000-000000000001";
const revision = "2026-11-29T12:00:00Z";
const key = "chat:confirmation:0";
const refusal = { ok: false as const, error: { code: "conflict", message: "Item changed." } };

describe("Chat confirmation receipts", () => {
  it("keeps a later manual edit on the same Occurrence as a replayed move", async () => {
    const current = { id, revision: "manual-edit", note: "Timeline note" };
    const executor: ChatToolExecutor = async (name) => {
      expect(name).toBe("get_occurrence");
      return { ok: true, result: { occurrence: current } };
    };
    const replay = vi.fn(async (call: ChatWriteCall) => {
      if (call.name === "move_occurrence_for_day") {
        return { ok: true as const, result: { occurrence: current, outcome: "moved", move: { created_at: "move-created-at" } } };
      }
      expect(call.args.expected_revision).toBe(revision);
      return refusal;
    });
    const guard = { kind: "occurrence" as const, id, revision };
    const result = await runChatConfirm({ confirmId: "confirmation", executor, replay, resumed: true, writes: [
      { call: { name: "move_occurrence_for_day", args: { occurrence_id: id, start_time: "13:00" } }, guard, item: { text: "Move Walk", kind: "move" } },
      { call: { name: "update_occurrence_note", args: { occurrence_id: id, note: "Chat note" } }, guard, item: { text: "Save a note", kind: "occurrence_note" } },
    ] });
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0]!.undo).toBeNull();
    expect(result.refusals).toMatchObject([{ reason: "conflict" }]);
    expect(replay).toHaveBeenCalledTimes(2);
  });

  it("uses the post-move occurrence revision rather than move.created_at for Undo and follow-up writes", async () => {
    let row = { id, revision, note: "Original note" };
    const executor: ChatToolExecutor = async (name, args) => {
      if (name === "get_occurrence") return { ok: true, result: { occurrence: row } };
      if (name === "move_occurrence_for_day") {
        expect(args.expected_revision).toBe(revision);
        row = { ...row, revision: "post-move-occurrence-revision" };
        return { ok: true, result: { occurrence: row, outcome: "moved", move: { created_at: "move-created-at" } } };
      }
      if (name === "update_occurrence_note") {
        expect(args.expected_revision).toBe("post-move-occurrence-revision");
        row = { ...row, note: String(args.note), revision: "post-note-revision" };
        return { ok: true, result: { occurrence: row, changed: true } };
      }
      throw new Error(`Unexpected tool ${name}`);
    };
    const guard = { kind: "occurrence" as const, id, revision };
    const result = await runChatConfirm({ confirmId: "confirmation", executor, writes: [
      { call: { name: "move_occurrence_for_day", args: { occurrence_id: id, start_time: "13:00" } }, guard, item: { text: "Move Walk", kind: "move" } },
      { call: { name: "update_occurrence_note", args: { occurrence_id: id, note: "Chat note" } }, guard, item: { text: "Save a note", kind: "occurrence_note" } },
    ] });
    expect(result.refusals).toEqual([]);
    expect(result.writes).toHaveLength(2);
    expect(result.writes[0]!.undo?.call.args.expected_revision).toBe("post-move-occurrence-revision");
    expect(row.note).toBe("Chat note");
  });

  it("recovers an old note receipt whose original request omitted a revision", async () => {
    const current = { id, revision: "later", note: "Manual edit" };
    const executor: ChatToolExecutor = async (name) => {
      expect(name).toBe("get_occurrence");
      return { ok: true, result: { occurrence: current } };
    };
    const replay = vi.fn(async (call: ChatWriteCall) => call.args.expected_revision
      ? { ok: false as const, error: { code: "idempotency_key_reused", message: "Different input." } }
      : { ok: true as const, result: { occurrence: { ...current, note: "Chat note", revision: "saved" }, changed: true } });
    const result = await runChatConfirm({ confirmId: "confirmation", resumed: true, executor, replay, writes: [{
      call: { name: "update_occurrence_note", args: { occurrence_id: id, note: "Chat note" } },
      guard: { kind: "occurrence", id, revision }, item: { text: "Save a note", kind: "occurrence_note" },
    }] });
    expect(replay).toHaveBeenCalledTimes(2);
    expect(result.writes).toHaveLength(1);
    expect(result.refusals).toEqual([]);
    expect(result.writes[0]!.undo).toBeNull();
  });

  it("releases an unused key without writing and replays a committed note receipt", async () => {
    const output = { local_date: "2026-11-29", changed: true, day_note: { id, local_date: "2026-11-29", note: "Walk", revision, updated_at: revision } };
    let committed = false;
    const rpc = vi.fn(async (name: string) => {
      if (name === "integration_idempotency_begin") return { data: [committed
        ? { state: "replay", result: { version: 2, output_json: JSON.stringify(output) } } : { state: "started" }], error: null };
      if (name === "integration_idempotency_release" || name === "integration_record_activity") return { data: true, error: null };
      throw new Error(`Unexpected RPC ${name}`);
    });
    const caller = { userId: id, supabase: { rpc }, actor: { channel: "chat", grantedScopes: ["cadence.occurrences.write"] } } as unknown as IntegrationContext;
    const input = { local_date: "2026-11-29", note: "Walk", idempotency_key: key };
    expect(await writeOperationHandlers.update_day_note(caller, input, { replayOnly: true })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(rpc.mock.calls.map(([name]) => name)).toContain("integration_idempotency_release");
    committed = true;
    expect(await writeOperationHandlers.update_day_note(caller, input, { replayOnly: true })).toEqual({ ok: true, value: output });
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain("integration_apply_day_note_write");
  });

  it("looks for the move receipt without calling a move function", async () => {
    const query = {
      select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error: null }),
    };
    const from = vi.fn(() => query);
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    const caller = { userId: id, now: new Date(revision), supabase: { from, rpc },
      actor: { channel: "chat", grantedScopes: ["cadence.occurrences.write", "cadence.occurrences.move"] } } as unknown as IntegrationContext;
    const args = { occurrence_id: id, expected_revision: revision, idempotency_key: key };
    for (const name of ["move_occurrence_for_day", "revert_occurrence_move"] as const) {
      const input = name === "move_occurrence_for_day" ? { ...args, start_time: "13:00" } : args;
      expect(await writeOperationHandlers[name](caller, input, { replayOnly: true })).toMatchObject({ ok: false, error: { code: "conflict" } });
    }
    expect(from.mock.calls).toEqual([["occurrence_moves"], ["occurrence_moves"]]);
    expect(rpc).toHaveBeenCalledWith("integration_record_activity", expect.any(Object));
    expect(rpc).toHaveBeenCalledTimes(2);

    const executor = createLiveChatExecutor({ context: caller, today: () => "2026-11-29",
      reads: {} as ChatConnectorReads, sources: { googleCalendar: false, outlookCalendar: false, icloudCalendar: false, hevy: false, notes: true } });
    expect(await executor("move_occurrence_to_date", args, { idempotencyKey: key, replayOnly: true }))
      .toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(from).toHaveBeenCalledTimes(2);
    expect(rpc).toHaveBeenCalledTimes(2);
  });
});
