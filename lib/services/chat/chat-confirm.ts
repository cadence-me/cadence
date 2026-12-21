import { createHash } from "node:crypto";
import type { ChatOutcome, ChatRefusal } from "@cadence/core/types/chat";
import {
  describeOutcome, moveRefusal, noteHash, outcomeKind, outcomeTargets, readWriteFacts, slotRevision, undoPlanFor, withRevision,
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

type SavedAction = Pick<ChatConfirmRun["writes"][number], "outcome" | "undo">;
type Guard = NonNullable<ChatPendingWrite["guard"]>;

/** A claimed Yes keeps the same action (and Undo) if the connection breaks. */
function actionId(key: string): string {
  const digest = createHash("sha256").update(key).digest("hex");
  return `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
}

/**
 * Runs every pending write in order after a Yes. Before any write runs, each listed
 * record is read again: when one changed since the confirm was shown, nothing runs
 * and the confirm expires (T13). Keys come from the confirm's id and position (T14),
 * so a repeated Yes replays instead of writing twice.
 */
type ConfirmInput = Readonly<{
  confirmId: string;
  writes: readonly ChatPendingWrite[];
  executor: ChatToolExecutor;
  newId?: () => string;
  /** An interrupted Yes may have already committed some of its writes. */
  resumed?: boolean;
  savedActions?: ReadonlyMap<string, SavedAction>;
  onWrite?: (write: ChatConfirmRun["writes"][number]) => Promise<void>;
  replay?: (call: ChatWriteCall, key: string) => Promise<ChatToolResult>;
}>;

export async function runChatConfirm(input: ConfirmInput): Promise<ChatConfirmRun> {
  const read = (name: Parameters<ChatToolExecutor>[0], args: Readonly<Record<string, unknown>>) => input.executor(name, args, { idempotencyKey: null });
  const facts: ChatWriteFacts[] = [];
  if (!input.resumed) {
    for (const write of input.writes) {
      const current = await readWriteFacts(write.call, read);
      if (write.guard && revisionOf(current, write.guard.kind) !== write.guard.revision) return { state: "expired", writes: [], refusals: [] };
      facts.push(current);
    }
  }
  const writes: Array<ChatConfirmRun["writes"][number]> = [];
  const refusals: ChatRefusal[] = [];
  const ownRevisions = new Map<string, string>();
  const ownNotes = new Map<string, string>();
  for (const [index, write] of input.writes.entries()) {
    const key = `chat:${input.confirmId}:${index}`;
    const id = actionId(key);
    const saved = input.savedActions?.get(id);
    const guard = write.guard && advanceGuard(write.guard, ownRevisions);
    const baseline = facts[index];
    const current = saved ? {} : index === 0 && baseline ? baseline : await readWriteFacts(write.call, read);
    const previousNote = guard ? ownNotes.get(guard.id) ?? write.previousNote : undefined;
    const expectedNote = previousNote !== undefined ? noteHash(previousNote) : write.noteHash
      ?? (baseline?.occurrence ? noteHash(baseline.occurrence.note) : undefined);
    const stale = itemChanged(write, guard, current, expectedNote, input.resumed === true);
    // An explicit revision from the displayed item advances only through this Yes's own writes.
    const original = write.call;
    const call = guard && write.guard && guard.revision !== write.guard.revision && original.args.expected_revision === write.guard.revision
      ? { ...original, args: { ...original.args, expected_revision: guard.revision } }
      : withRevision(original, current, guard);
    const replay = () => readReceipt(input.replay, call, write.call, key);
    if (saved) {
      const confirmed = { ...saved, call, facts: current };
      writes.push(confirmed);
      await input.onWrite?.(confirmed);
      // Only a dependent write needs the revision this saved action produced.
      if (guard && input.writes.slice(index + 1).some((next) => next.guard && guardsOverlap(guard, next.guard))) {
        if (call.name === "move_occurrence_to_date" || call.name === "move_occurrence_for_day" || call.name === "revert_occurrence_move") {
          // Move receipts do not store the post-move occurrence revision; the saved Undo carries it.
          const revision = saved.undo?.call.args.expected_revision;
          if (typeof revision === "string") ownRevisions.set(`${guard.kind}:${guard.id}`, revision);
        } else {
          const receipt = await replay();
          if (receipt.ok) rememberRevisions(ownRevisions, ownNotes, call, receipt.result, guard);
          else if (uncertain(receipt) || receipt.error.code === "rate_limited") throw new Error(receipt.error.message);
        }
      }
      continue;
    }
    const { done, replayed } = await confirmedResult(input, call, key, Boolean(stale), replay);
    const refused = done.ok ? moveRefusal(done.result) : null;
    if (!done.ok || refused) {
      const occurrenceId = typeof call.args.occurrence_id === "string" ? call.args.occurrence_id : undefined;
      refusals.push({
        id: input.newId?.() ?? actionId(`${key}:refused`), kind: outcomeKind(call.name), reason: refused?.reason ?? (!done.ok ? done.error.code : "failed"),
        text: refused?.message ?? (stale ? "That item changed since chat asked." : "Cadence could not make that change."), ...(occurrenceId ? { occurrenceId } : {}),
        alternatives: (refused?.alternatives ?? []).map((item) => ({ startAt: item.start_at, startTime: item.start_time })),
      });
      continue;
    }
    // occurrence_moves does not record the post-move occurrence revision, so a replayed
    // move cannot prove the current occurrence row matches the move transaction.
    const moveReplay = replayed && (call.name === "move_occurrence_for_day" || call.name === "revert_occurrence_move");
    const after = guard && !moveReplay ? resultRevision(done.result, guard) : null;
    if (guard && !moveReplay) rememberRevisions(ownRevisions, ownNotes, call, done.result, guard);
    // A replay read the record after the change. Only receipt-backed Undo plans
    // can safely use that result without the original note or step statuses.
    const changedSinceReceipt = (stale || moveReplay) && (!guard || after !== revisionOf(current, guard.kind));
    const undoFacts: ChatWriteFacts = stale
      ? (call.name === "update_occurrence_note" && previousNote !== undefined ? { occurrence: { note: previousNote } } : {})
      : current;
    const undo = changedSinceReceipt ? null : undoPlanFor(call, done.result, undoFacts);
    const confirmed = { call, undo, facts: current, outcome: {
      id: input.newId?.() ?? id, kind: outcomeKind(call.name), text: describeOutcome(call, done.result, current), confirmed: true,
      undo: undo ? "available" : "unavailable", ...outcomeTargets(call, done.result),
    } } satisfies ChatConfirmRun["writes"][number];
    writes.push(confirmed);
    await input.onWrite?.(confirmed);
  }
  return { state: "accepted", writes, refusals };
}

const changedItem = { ok: false as const, error: { code: "conflict", message: "That item changed since chat asked." } };

async function readReceipt(replay: ConfirmInput["replay"], call: ChatWriteCall, original: ChatWriteCall, key: string): Promise<ChatToolResult> {
  if (!replay) return changedItem;
  const receipt = await replay(call, key);
  // Older confirmations could omit or explicitly carry the original revision.
  // Their original arguments may replay a receipt but never start a write.
  if (!receipt.ok && receipt.error.code === "idempotency_key_reused" && call !== original) return replay(original, key);
  return receipt;
}

async function confirmedResult(input: ConfirmInput, call: ChatWriteCall, key: string, stale: boolean,
  replay: () => Promise<ChatToolResult>): Promise<{ done: ChatToolResult; replayed: boolean }> {
  if (stale) {
    if (!input.resumed) return { done: changedItem, replayed: false };
    const receipt = await replay();
    if (!receipt.ok && (uncertain(receipt) || receipt.error.code === "rate_limited")) throw new Error(receipt.error.message);
    return { done: receipt, replayed: true };
  }
  const done = await input.executor(call.name, call.args, { idempotencyKey: key });
  if (done.ok || !input.replay) return { done, replayed: false };
  if (input.resumed && done.error.code === "idempotency_key_reused") {
    const receipt = await replay();
    if (!receipt.ok && (uncertain(receipt) || receipt.error.code === "rate_limited")) throw new Error(receipt.error.message);
    return { done: receipt, replayed: true };
  }
  if (!uncertain(done) && !(input.resumed && done.error.code === "rate_limited")) return { done, replayed: false };
  // A response can fail after commit. A missing receipt establishes that the
  // write failed. If the lookup itself is unavailable, leave its key resumable.
  const receipt = await replay();
  if (receipt.ok) return { done: receipt, replayed: true };
  if (receipt.error.code === "conflict") return { done, replayed: false };
  throw new Error(receipt.error.message);
}

function uncertain(result: Extract<ChatToolResult, { ok: false }>): boolean {
  return result.error.code === "internal_error" || result.error.code === "service_unavailable";
}

function guardsOverlap(first: Guard, second: Guard): boolean {
  if (first.kind === second.kind && first.id === second.id) return true;
  if (!["slot", "occurrence"].includes(first.kind) || !["slot", "occurrence"].includes(second.kind)) return false;
  const ids = new Set(first.id.split(","));
  return second.id.split(",").some((id) => ids.has(id));
}

function itemChanged(write: ChatPendingWrite, guard: Guard | null, current: ChatWriteFacts,
  expectedNote: string | null | undefined, resumed: boolean): boolean {
  // Legacy routine confirms had no step revisions. A resumed Yes may only replay them.
  if (!guard) return resumed && write.call.name !== "create_behavior" && write.call.name !== "create_period";
  if (revisionOf(current, guard.kind) !== guard.revision) return true;
  // A note edited just before a routine mark can share the mark's resulting row
  // revision. Only earlier confirmed note edits may advance the expected note itself.
  return write.call.name === "update_occurrence_note" && guard.revision !== write.guard?.revision
    && expectedNote !== noteHash(current.occurrence?.note);
}

function advanceGuard(guard: Guard, revisions: ReadonlyMap<string, string>): Guard {
  if (!revisions.size) return guard;
  if (guard.kind !== "slot") return { ...guard, revision: revisions.get(`${guard.kind}:${guard.id}`) ?? guard.revision };
  const steps: [string, string][] = JSON.parse(guard.revision);
  return { ...guard, revision: JSON.stringify(steps.map(([id, revision]) => [id, revisions.get(`occurrence:${id}`) ?? revision])) };
}

function rememberRevisions(revisions: Map<string, string>, notes: Map<string, string>, call: ChatWriteCall, result: unknown, guard: Guard): void {
  const revision = resultRevision(result, guard);
  if (!revision || (result as { changed?: boolean }).changed === false) return;
  if (call.name === "update_occurrence_note") notes.set(guard.id, (result as { occurrence: { note?: string | null } }).occurrence.note ?? "");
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
