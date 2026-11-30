import { randomUUID } from "node:crypto";
import type { ChatOutcome, ChatRefusal } from "@cadence/core/types/chat";
import {
  describeOutcome, moveRefusal, outcomeKind, outcomeTargets, readWriteFacts, slotRevision, undoPlanFor, withRevision,
  type ChatPendingWrite, type ChatToolExecutor, type ChatToolResult, type ChatUndoPlan, type ChatWriteCall, type ChatWriteFacts,
} from "./chat-writes";

/**
 * Advisor plan Phase 5 (5A): a Yes on a confirm, and Undo. Neither calls a model.
 * Shared by the routes and the eval harness.
 */

export type ChatConfirmRun = Readonly<{
  state: "accepted" | "expired";
  writes: readonly Readonly<{ outcome: ChatOutcome; call: ChatWriteCall; undo: ChatUndoPlan | null; facts: ChatWriteFacts }>[];
  refusals: readonly ChatRefusal[];
}>;

/**
 * Runs every pending write in order after a Yes. Before any write runs, each listed
 * record is read again: when one changed since the confirm was shown, nothing runs
 * and the confirm expires (T13). Keys come from the confirm's id and position (T14),
 * so a repeated Yes replays instead of writing twice.
 */
export async function runChatConfirm(input: Readonly<{
  confirmId: string;
  writes: readonly ChatPendingWrite[];
  executor: ChatToolExecutor;
  newId?: () => string;
  /** An interrupted Yes may have already committed some of its writes. */
  resumed?: boolean;
  replay?: (call: ChatWriteCall, key: string) => Promise<ChatToolResult>;
}>): Promise<ChatConfirmRun> {
  const newId = input.newId ?? randomUUID;
  const read = (name: Parameters<ChatToolExecutor>[0], args: Readonly<Record<string, unknown>>) => input.executor(name, args, { idempotencyKey: null });
  const facts: ChatWriteFacts[] = [];
  for (const write of input.writes) {
    const current = await readWriteFacts(write.call, read);
    if (!input.resumed && write.guard && revisionOf(current, write.guard.kind) !== write.guard.revision) return { state: "expired", writes: [], refusals: [] };
    facts.push(current);
  }
  const writes: Array<ChatConfirmRun["writes"][number]> = [];
  const refusals: ChatRefusal[] = [];
  const ownRevisions = new Map<string, string>();
  for (const [index, write] of input.writes.entries()) {
    const key = `chat:${input.confirmId}:${index}`;
    // Only this key's committed receipt can explain a changed record on resume.
    // Looking up a missing receipt must never authorize a new write.
    let done: ChatToolResult;
    if (stale) {
      done = input.resumed && input.replay ? await input.replay(call, key)
        : { ok: false, error: { code: "conflict", message: "That item changed since chat asked." } };
    } else {
      done = await input.executor(call.name, call.args, { idempotencyKey: key });
    }
    // Older servers sent confirmed note edits without an expected revision.
    // The old arguments may replay their receipt, but must never start a write.
    if (!done.ok && done.error.code === "idempotency_key_reused" && input.resumed && input.replay
      && call.name === "update_occurrence_note" && call !== write.call) {
      done = await input.replay(write.call, key);
    }
    if (!done.ok && ["internal_error", "service_unavailable", "rate_limited"].includes(done.error.code)) {
      throw new Error(done.error.message);
    }
    const refused = done.ok ? moveRefusal(done.result) : null;
    if (!done.ok || refused) {
      const occurrenceId = typeof call.args.occurrence_id === "string" ? call.args.occurrence_id : undefined;
      refusals.push({
        id: newId(), kind: outcomeKind(call.name), reason: refused?.reason ?? (!done.ok ? done.error.code : "failed"),
        text: refused?.message ?? (stale ? "That item changed since chat asked." : "Cadence could not make that change."), ...(occurrenceId ? { occurrenceId } : {}),
        alternatives: (refused?.alternatives ?? []).map((item) => ({ startAt: item.start_at, startTime: item.start_time })),
      });
      continue;
    }
    const after = guard && resultRevision(done.result, guard);
    if (guard) rememberRevisions(ownRevisions, done.result, guard);
    // A replay read the record after the change. Only receipt-backed Undo plans
    // can safely use that result without the original note or step statuses.
    const changedSinceReceipt = stale && (!guard || after !== revisionOf(current, guard.kind));
    const undo = changedSinceReceipt ? null : undoPlanFor(call, done.result, stale ? {} : current);
    writes.push({ call, undo, facts: current, outcome: {
      id: newId(), kind: outcomeKind(call.name), text: describeOutcome(call, done.result, current), confirmed: true,
      undo: undo ? "available" : "unavailable", ...outcomeTargets(call, done.result),
    } });
  }
  return { state: "accepted", writes, refusals };
}

type Guard = NonNullable<ChatPendingWrite["guard"]>;

function advanceGuard(guard: Guard, revisions: ReadonlyMap<string, string>): Guard {
  if (!revisions.size) return guard;
  if (guard.kind !== "slot") return { ...guard, revision: revisions.get(`${guard.kind}:${guard.id}`) ?? guard.revision };
  const steps: [string, string][] = JSON.parse(guard.revision);
  return { ...guard, revision: JSON.stringify(steps.map(([id, revision]) => [id, revisions.get(`occurrence:${id}`) ?? revision])) };
}

function rememberRevisions(revisions: Map<string, string>, result: unknown, guard: Guard): void {
  const revision = resultRevision(result, guard);
  if (!revision || (result as { changed?: boolean }).changed === false) return;
  if (guard.kind !== "slot") {
    revisions.set(`${guard.kind}:${guard.id}`, revision);
    return;
  }
  const output = result as { changed_occurrence_ids?: string[] };
  const changed = new Set(output.changed_occurrence_ids ?? []);
  const steps: [string, string][] = JSON.parse(revision);
  for (const [id, after] of steps) {
    if (changed.has(id)) revisions.set(`occurrence:${id}`, after);
  }
}

function resultRevision(result: unknown, guard: NonNullable<ChatPendingWrite["guard"]>): string | null {
  if (!result || typeof result !== "object") return null;
  const output = result as Record<string, unknown>;
  if (guard.kind === "slot") return Array.isArray(output.occurrences) ? slotRevision(output.occurrences) : null;
  const target = output[guard.kind];
  if (guard.kind === "day_note" && target === null) return "none";
  if (!target || typeof target !== "object") return null;
  const row = target as Record<string, unknown>;
  if ((guard.kind === "day_note" ? row.local_date : row.id) !== guard.id) return null;
  // The move receipt includes today's record; its creation time is the revision
  // written by the move transaction, even if the person changed the record later.
  if (output.move && typeof output.move === "object" && "created_at" in output.move && typeof output.move.created_at === "string") {
    return output.move.created_at;
  }
  const revision = row.revision ?? row.updated_at;
  return typeof revision === "string" ? revision : null;
}

function revisionOf(facts: ChatWriteFacts, kind: NonNullable<ChatPendingWrite["guard"]>["kind"]): string | null {
  if (kind === "slot") return facts.slot ? slotRevision(facts.slot) : null;
  if (kind === "day_note") return facts.dayNote === undefined ? null : facts.dayNoteRevision ?? "none";
  if (kind === "period") {
    const period = facts.period as Record<string, unknown> | null | undefined;
    return period && typeof period.revision === "string" ? period.revision : null;
  }
  const record = (facts.occurrence ?? facts.behavior) as Record<string, unknown> | null | undefined;
  return record && typeof record.revision === "string" ? record.revision : null;
}

export type ChatUndoRun = Readonly<{ ok: true; text: string } | { ok: false; reason: "changed" | "failed" }>;

/**
 * Undoes one write. Every Undo carries the state right after the write (a move's
 * revision, a note's revision, a status), so it refuses when the record changed since (T11).
 */
export async function runChatUndo(input: Readonly<{
  outcome: ChatOutcome; plan: ChatUndoPlan; executor: ChatToolExecutor; idempotencyKey: string;
}>): Promise<ChatUndoRun> {
  const calls = input.plan.calls?.length ? input.plan.calls : [input.plan.call];
  if (calls.length > 1 && !(await stepsUnchanged(calls, input.executor))) return { ok: false, reason: "changed" };
  for (const [index, call] of calls.entries()) {
    const key = calls.length > 1 ? `${input.idempotencyKey}:${index}` : input.idempotencyKey;
    const done = await input.executor(call.name, call.args, { idempotencyKey: key });
    if (!done.ok) return { ok: false, reason: done.error.code === "conflict" || done.error.code === "invalid_state" ? "changed" : "failed" };
    if (moveRefusal(done.result)) return { ok: false, reason: "changed" };
  }
  return { ok: true, text: `Undid: ${input.outcome.text}` };
}

/**
 * A routine Undo sets several steps back. Every step is read first, and when any one
 * changed since the mark, none is set back, so Undo never leaves the routine half undone.
 */
async function stepsUnchanged(calls: readonly ChatWriteCall[], executor: ChatToolExecutor): Promise<boolean> {
  for (const call of calls) {
    const expected = call.args.expected_status;
    if (call.name !== "set_occurrence_status" || typeof expected !== "string") continue;
    const read = await executor("get_occurrence", { occurrence_id: call.args.occurrence_id }, { idempotencyKey: null });
    const status = read.ok ? (read.result as { occurrence?: { status?: unknown } } | null)?.occurrence?.status : null;
    if (status !== expected) return false;
  }
  return true;
}
