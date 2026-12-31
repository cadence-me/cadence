import { Temporal } from "@js-temporal/polyfill";

import type { OccurrenceCommandLedger, OccurrenceCommandRecord, OccurrenceDataStore, StatusTransitionCommit } from "../data-store";
import { sha256 } from "../hash";
import { compareCodePoints } from "../text-order";
import { planParentSlotStatusChange } from "../resolvers/sub-behavior.resolver";
import type { OccurrenceStatus } from "../types/database";
import { resolveReminderDeliveryCancellation } from "../resolvers/reminder.resolver";
import { resolveStopTimeTrackingOnStatusTransition } from "../resolvers/time-tracking.resolver";
import {
  MarkDetailRefusal,
  resolveDoneAtDetail,
  resolveNotDoneReasonDetail,
  resolveExpectedNote,
  resolveNoteUpdate,
  resolveStatusEvent,
  resolveStatusTransition,
  type UnmarkSource,
} from "../resolvers/status.resolver";
import {
  startOccurrenceTimeTracking, stopOccurrenceTimeTracking, type TimeTrackingActionResult, type TimeTrackingDataStore,
} from "./time-tracking.service";

// ---- Ticket 408 (IOS-190c): the command contract -------------------------------------------
// Every Occurrence write command accepts a caller-supplied `commandId` and the state the caller
// last saw (`expectedStatus`, `expectedLatestEventId`, `expectedSessionId`, `expectedNote`).
// - A stored state that differs from an expectation refuses the command with an
//   `OccurrenceCommandConflict` and writes nothing.
// - With a ledger, replaying a recorded `commandId` with the same request returns the original
//   outcome and writes nothing; the same id with another request is refused (`command_reused`).
// - The id also reaches the store's commit (`commandId`), so a store that journals its writes by
//   id (Cadence for Mac's outbox) never applies one command twice, even after a restart.
// Expectations are optional: today's callers pass none, or only `expectedStatus` and `expectedNote`.

const STATUS_CHANGED = "Occurrence status changed. Review the latest status and try again.";
const NOTE_CHANGED = "This note changed elsewhere. Review the latest note before saving again.";
/** Cadence for Mac's store refuses a reused write id with this text; a ledger refuses the same way. */
const COMMAND_REUSED = "The mutation ID was already used for a different plan.";
const STORE_CONFLICTS: ReadonlyMap<string, OccurrenceConflictCode> = new Map([
  [STATUS_CHANGED, "status_changed"],
  ["Occurrence status history changed. Review the latest status and try again.", "latest_event_changed"],
]);

export type OccurrenceConflictCode = "status_changed" | "latest_event_changed" | "session_changed" | "note_changed" | "command_reused";

/**
 * A command refused because the stored state is not what the caller expected. `expected` is what
 * the caller saw, `actual` what is stored (undefined when the store did not say). The message is
 * an existing one: no new text reaches a person.
 */
export class OccurrenceCommandConflict extends Error {
  constructor(readonly code: OccurrenceConflictCode, readonly expected: unknown, readonly actual: unknown, message?: string) {
    super(message ?? (code === "note_changed" ? NOTE_CHANGED : code === "command_reused" ? COMMAND_REUSED : STATUS_CHANGED));
    this.name = "OccurrenceCommandConflict";
  }
}

export type OccurrenceCommandOptions = Readonly<{ ledger?: OccurrenceCommandLedger }>;

/** A ledger in memory: replay within one process (tests, and hosts until their store keeps it). */
export function createMemoryOccurrenceCommandLedger(): OccurrenceCommandLedger & { readonly size: number } {
  const records = new Map<string, OccurrenceCommandRecord>();
  return {
    get size() { return records.size; },
    async read(commandId) { return records.get(commandId) ?? null; },
    async record(commandId, record) { if (!records.has(commandId)) records.set(commandId, record); },
  };
}

function stableJson(value: unknown): string {
  if (value === undefined) return JSON.stringify("undefined");
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value).filter(([, item]) => item !== undefined).sort(([left], [right]) => compareCodePoints(left, right))
    .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`).join(",")}}`;
}

type InFlightOccurrenceCommand = Readonly<{
  operation: string;
  requestFingerprint: string;
  promise: Promise<OccurrenceCommandRecord>;
}>;

/** Commands of one ledger that are running now: a second call with the same id waits for the first. */
const inFlight = new WeakMap<OccurrenceCommandLedger, Map<string, InFlightOccurrenceCommand>>();

async function runOccurrenceCommand<T>(ledger: OccurrenceCommandLedger | undefined, commandId: string | undefined, operation: string,
  request: Readonly<Record<string, unknown>>, execute: () => Promise<T>): Promise<T> {
  const run = async () => {
    try { return await execute(); } catch (error) {
      if (commandId && error instanceof Error && error.message === COMMAND_REUSED && !(error instanceof OccurrenceCommandConflict)) {
        throw new OccurrenceCommandConflict("command_reused", commandId, undefined);
      }
      throw error;
    }
  };
  if (!commandId || !ledger) return run();
  const requestFingerprint = sha256(stableJson({ operation, request }));
  const replay = (record: OccurrenceCommandRecord) => {
    if (record.operation !== operation || record.requestFingerprint !== requestFingerprint) {
      throw new OccurrenceCommandConflict("command_reused", requestFingerprint, record.requestFingerprint);
    }
    return record.outcome as T;
  };
  const commands = inFlight.get(ledger) ?? new Map<string, InFlightOccurrenceCommand>();
  inFlight.set(ledger, commands);
  const running = commands.get(commandId);
  if (running) {
    // Ticket 433: reject mismatched concurrent reuse immediately instead of letting a second
    // caller inherit the first caller's failure.
    if (running.operation !== operation || running.requestFingerprint !== requestFingerprint) {
      throw new OccurrenceCommandConflict("command_reused", requestFingerprint, running.requestFingerprint);
    }
    return replay(await running.promise);
  }
  // Registered before the first await, so a concurrent call with the same id waits for this one.
  const promise = (async (): Promise<OccurrenceCommandRecord> => {
    const recorded = await ledger.read(commandId);
    if (recorded) return recorded;
    const outcome = await run();
    const record = { operation, requestFingerprint, outcome };
    await ledger.record(commandId, record);
    return record;
  })();
  const entry: InFlightOccurrenceCommand = { operation, requestFingerprint, promise };
  commands.set(commandId, entry);
  try { return replay(await promise); } finally { if (commands.get(commandId) === entry) commands.delete(commandId); }
}

/** A store's own stale-state refusal, as a typed conflict that keeps the store's text. */
function storeConflict(error: unknown, expected: unknown): unknown {
  const code = error instanceof Error && !(error instanceof OccurrenceCommandConflict) ? STORE_CONFLICTS.get(error.message) : undefined;
  return code ? new OccurrenceCommandConflict(code, expected, undefined, (error as Error).message) : error;
}

const withCommandId = (commandId: string | undefined) => commandId ? { commandId } : {};

export async function applyOccurrenceStatusTransition(
  store: Pick<OccurrenceDataStore, "readStatusContext" | "applyStatusTransition">,
  input: {
    occurrenceId: string;
    expectedStatus?: OccurrenceStatus;
    /** The latest status event the caller saw; null when it saw none. */
    expectedLatestEventId?: string | null;
    nextStatus: OccurrenceStatus;
    now: Temporal.Instant;
    commandId?: string;
    /** Ticket 447: the control that sent a change to Unresolved, for the status event. */
    unmarkSource?: UnmarkSource;
  },
  options: OccurrenceCommandOptions = {},
) {
  return runOccurrenceCommand(options.ledger, input.commandId, "occurrence_status", {
    occurrenceId: input.occurrenceId, expectedStatus: input.expectedStatus, expectedLatestEventId: input.expectedLatestEventId, nextStatus: input.nextStatus,
  }, () => statusTransition(store, input));
}

async function statusTransition(
  store: Pick<OccurrenceDataStore, "readStatusContext" | "applyStatusTransition">,
  input: Parameters<typeof applyOccurrenceStatusTransition>[1],
) {
  const context = await store.readStatusContext(input.occurrenceId);
  if (!context) throw new Error("Occurrence not found.");
  const occurrence = {
    status: normalizeOccurrenceStatus(context.occurrence.status),
    completedAt: context.occurrence.completed_at,
    statusMarkedAt: context.occurrence.status_marked_at,
    note: context.occurrence.note,
  };
  if (input.expectedStatus !== undefined && input.expectedStatus !== occurrence.status) {
    throw new OccurrenceCommandConflict("status_changed", input.expectedStatus, occurrence.status);
  }
  if (input.expectedLatestEventId !== undefined && input.expectedLatestEventId !== context.latestStatusEventId) {
    throw new OccurrenceCommandConflict("latest_event_changed", input.expectedLatestEventId, context.latestStatusEventId);
  }
  const update = resolveStatusTransition({ occurrence, nextStatus: input.nextStatus, now: input.now });
  const stopPlan = resolveStopTimeTrackingOnStatusTransition({
    previousStatus: occurrence.status,
    nextStatus: input.nextStatus,
    sessions: context.timeSessions ?? [],
    statusMarkedAt: update.statusMarkedAt,
  });
  const event = resolveStatusEvent({
    occurrence,
    nextStatus: input.nextStatus,
    now: input.now,
    hasPriorStatusEvent: context.latestStatusEventId !== null,
    update,
    ...(input.unmarkSource ? { unmarkSource: input.unmarkSource } : {}),
  });
  // The commit compares the stored row with what was read, which the caller's expectations matched.
  const result = await store.applyStatusTransition({
    ...withCommandId(input.commandId),
    occurrenceId: context.occurrence.id,
    expectedStatus: occurrence.status,
    expectedLatestEventId: context.latestStatusEventId,
    ...update,
    cancelPendingReminders: resolveReminderDeliveryCancellation({ occurrence: update }).cancelPending,
    ...(stopPlan.kind === "stop"
      ? { timeTrackingStop: { sessionId: stopPlan.sessionId, stoppedAt: stopPlan.stoppedAt } }
      : {}),
    event,
  }).catch((error: unknown) => { throw storeConflict(error, { status: occurrence.status, latestStatusEventId: context.latestStatusEventId }); });
  return { result, timezone: context.timezone };
}

/**
 * Sub-behaviors: marks every sub-behavior Occurrence in one parent slot with one status, in
 * one transaction, one status event each. Rows already at the status are left alone.
 * Returns the committed results; an empty list when nothing changed.
 */
export async function applyParentSlotStatusTransition(
  store: Pick<OccurrenceDataStore, "readStatusContext" | "applyParentSlotStatusTransition">,
  input: {
    parentBehaviorId: string;
    occurrenceIds: readonly string[];
    expectedSlotStart?: string;
    nextStatus: OccurrenceStatus;
    now: Temporal.Instant;
    /** Optional per-Occurrence status the caller last saw. */
    expectedStatuses?: Readonly<Record<string, OccurrenceStatus>>;
    commandId?: string;
  },
  options: OccurrenceCommandOptions = {},
) {
  return runOccurrenceCommand(options.ledger, input.commandId, "parent_slot_status", {
    parentBehaviorId: input.parentBehaviorId, occurrenceIds: [...new Set(input.occurrenceIds)].sort(compareCodePoints),
    expectedSlotStart: input.expectedSlotStart, nextStatus: input.nextStatus, expectedStatuses: input.expectedStatuses,
  }, () => parentSlotStatusTransition(store, input));
}

async function parentSlotStatusTransition(
  store: Pick<OccurrenceDataStore, "readStatusContext" | "applyParentSlotStatusTransition">,
  input: Parameters<typeof applyParentSlotStatusTransition>[1],
) {
  if (!store.applyParentSlotStatusTransition) throw new Error("Parent slot marking is not available here.");
  const ids = [...new Set(input.occurrenceIds)];
  if (ids.length === 0) throw new Error("Choose the sub-behaviors to mark.");
  const contexts = await Promise.all(ids.map(async (occurrenceId) => {
    const context = await store.readStatusContext(occurrenceId);
    if (!context) throw new Error("Occurrence not found.");
    return context;
  }));
  const rows = contexts.map((context) => ({
    id: context.occurrence.id,
    status: normalizeOccurrenceStatus(context.occurrence.status),
    context,
  }));
  for (const row of rows) {
    const expected = input.expectedStatuses?.[row.id];
    if (expected !== undefined && expected !== row.status) {
      throw new OccurrenceCommandConflict("status_changed", expected, row.status);
    }
  }
  const changing = planParentSlotStatusChange({ occurrences: rows, nextStatus: input.nextStatus });
  if (changing.length === 0) return { results: [], timezone: contexts[0]!.timezone };
  const commits: StatusTransitionCommit[] = changing.map(({ context, status }) => {
    const occurrence = {
      status,
      completedAt: context.occurrence.completed_at,
      statusMarkedAt: context.occurrence.status_marked_at,
      note: context.occurrence.note,
    };
    const update = resolveStatusTransition({ occurrence, nextStatus: input.nextStatus, now: input.now });
    const stopPlan = resolveStopTimeTrackingOnStatusTransition({
      previousStatus: status,
      nextStatus: input.nextStatus,
      sessions: context.timeSessions ?? [],
      statusMarkedAt: update.statusMarkedAt,
    });
    return {
      occurrenceId: context.occurrence.id,
      expectedStatus: status,
      expectedLatestEventId: context.latestStatusEventId,
      ...update,
      cancelPendingReminders: resolveReminderDeliveryCancellation({ occurrence: update }).cancelPending,
      ...(stopPlan.kind === "stop"
        ? { timeTrackingStop: { sessionId: stopPlan.sessionId, stoppedAt: stopPlan.stoppedAt } }
        : {}),
      event: resolveStatusEvent({
        occurrence, nextStatus: input.nextStatus, now: input.now,
        hasPriorStatusEvent: context.latestStatusEventId !== null, update,
      }),
    };
  });
  const results = await store.applyParentSlotStatusTransition({ ...withCommandId(input.commandId), parentBehaviorId: input.parentBehaviorId, commits,
    ...(input.expectedSlotStart ? { expectedSlotStart: Temporal.Instant.from(input.expectedSlotStart).toString() } : {}) })
    .catch((error: unknown) => { throw storeConflict(error, input.expectedStatuses); });
  return { results, timezone: contexts[0]!.timezone };
}

/** Sentinel telling `recordOccurrenceDoneAt` to confirm the Occurrence's own `status_marked_at`. */
export const DONE_AT_JUST_NOW = "just_now" as const;
export type DoneAtInput = Temporal.Instant | typeof DONE_AT_JUST_NOW;

/**
 * Advisor plan 4G: "Done at" after an early or late Completed mark. `doneAt` is either
 * `"just_now"` (confirming the Occurrence's stored `status_marked_at`) or an instant from
 * the start of the item's local day up to the tap time.
 */
export async function recordOccurrenceDoneAt(
  store: Pick<OccurrenceDataStore, "readStatusContext" | "applyMarkDetail">,
  input: { occurrenceId: string; doneAt: DoneAtInput; now: Temporal.Instant; expectedLatestEventId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
) {
  return runOccurrenceCommand(options.ledger, input.commandId, "occurrence_done_at", {
    occurrenceId: input.occurrenceId, doneAt: input.doneAt === DONE_AT_JUST_NOW ? DONE_AT_JUST_NOW : input.doneAt.toString(),
    expectedLatestEventId: input.expectedLatestEventId,
  }, async () => {
  const context = await store.readStatusContext(input.occurrenceId);
  if (!context) throw new Error("Occurrence not found.");
  expectLatestEvent(input.expectedLatestEventId, context.latestStatusEventId);
  if (!context.latestStatusEventId) throw new MarkDetailRefusal("not_completed");
  if (context.occurrence.status !== "completed" || !context.occurrence.status_marked_at) throw new MarkDetailRefusal("not_completed");
  const doneAt = input.doneAt === DONE_AT_JUST_NOW
    ? Temporal.Instant.from(context.occurrence.status_marked_at)
    : input.doneAt;
  const plan = resolveDoneAtDetail({
    occurrence: { status: context.occurrence.status, statusMarkedAt: context.occurrence.status_marked_at, localDate: context.occurrence.local_date },
    timezone: context.timezone,
    doneAt,
    now: input.now,
  });
  const latestStatusEventId = context.latestStatusEventId;
  return store.applyMarkDetail({ ...withCommandId(input.commandId), occurrenceId: context.occurrence.id, expectedLatestEventId: latestStatusEventId, ...plan })
    .catch((error: unknown) => { throw storeConflict(error, latestStatusEventId); });
  });
}

function expectLatestEvent(expected: string | null | undefined, actual: string | null) {
  if (expected !== undefined && expected !== actual) throw new OccurrenceCommandConflict("latest_event_changed", expected, actual);
}

/** Advisor plan 4G: an optional one-tap reason on Not Completed. */
export async function recordOccurrenceNotDoneReason(
  store: Pick<OccurrenceDataStore, "readStatusContext" | "applyMarkDetail">,
  input: { occurrenceId: string; reason: unknown; now: Temporal.Instant; expectedLatestEventId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
) {
  return runOccurrenceCommand(options.ledger, input.commandId, "occurrence_not_done_reason", {
    occurrenceId: input.occurrenceId, reason: input.reason, expectedLatestEventId: input.expectedLatestEventId,
  }, async () => {
  const context = await store.readStatusContext(input.occurrenceId);
  if (!context) throw new Error("Occurrence not found.");
  expectLatestEvent(input.expectedLatestEventId, context.latestStatusEventId);
  if (!context.latestStatusEventId) throw new MarkDetailRefusal("not_not_completed");
  const plan = resolveNotDoneReasonDetail({
    occurrence: { status: context.occurrence.status, statusMarkedAt: context.occurrence.status_marked_at },
    reason: input.reason,
    now: input.now,
  });
  const latestStatusEventId = context.latestStatusEventId;
  return store.applyMarkDetail({
    ...withCommandId(input.commandId),
    occurrenceId: context.occurrence.id,
    expectedLatestEventId: latestStatusEventId,
    completedAt: plan.completedAt,
    event: plan.event,
  }).catch((error: unknown) => { throw storeConflict(error, latestStatusEventId); });
  });
}

export async function updateOccurrenceNote(
  store: Pick<OccurrenceDataStore, "updateOccurrenceNote">,
  input: { occurrenceId: string; expectedNote: string; note: string; usedShortcut?: boolean; commandId?: string },
  options: OccurrenceCommandOptions = {},
) {
  return runOccurrenceCommand(options.ledger, input.commandId, "occurrence_note", {
    occurrenceId: input.occurrenceId, expectedNote: input.expectedNote, note: input.note, usedShortcut: input.usedShortcut === true,
  }, async () => {
    const update = resolveNoteUpdate({ note: input.note });
    const expectedNote = resolveExpectedNote(input.expectedNote);
    const occurrence = await store.updateOccurrenceNote({
      ...withCommandId(input.commandId),
      occurrenceId: input.occurrenceId,
      expectedNote,
      note: update.note,
      ...(input.usedShortcut ? { usedShortcut: true } : {}),
    });
    if (!occurrence) throw new OccurrenceCommandConflict("note_changed", expectedNote, undefined);
    return occurrence;
  });
}

/**
 * Starts tracked time. `expectedSessionId` is the running session the caller saw: null when it
 * saw none running. The store this is given makes the write (a Mac store takes the command id
 * as the write's id when it is created).
 */
export async function startOccurrenceTimeSession(
  store: TimeTrackingDataStore,
  input: { occurrenceId: string; now: Temporal.Instant; expectedSessionId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
): Promise<TimeTrackingActionResult> {
  return runOccurrenceCommand(options.ledger, input.commandId, "time_session_start", {
    occurrenceId: input.occurrenceId, expectedSessionId: input.expectedSessionId,
  }, async () => {
    await expectRunningSession(store, input.occurrenceId, input.expectedSessionId);
    return startOccurrenceTimeTracking(writingExpectedSession(store, input.expectedSessionId), input.occurrenceId, input.now);
  });
}

/** Stops tracked time. `expectedSessionId` is the running session the caller saw (null: none). */
export async function stopOccurrenceTimeSession(
  store: TimeTrackingDataStore,
  input: { occurrenceId: string; now: Temporal.Instant; expectedSessionId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
): Promise<TimeTrackingActionResult> {
  return runOccurrenceCommand(options.ledger, input.commandId, "time_session_stop", {
    occurrenceId: input.occurrenceId, expectedSessionId: input.expectedSessionId,
  }, async () => {
    await expectRunningSession(store, input.occurrenceId, input.expectedSessionId);
    return stopOccurrenceTimeTracking(writingExpectedSession(store, input.expectedSessionId), input.occurrenceId, input.now);
  });
}

/**
 * The write targets the session that was checked. A session that replaced it between the check
 * and the write is a conflict, not a target: Stop never stops a session the caller did not see,
 * and Start never starts one when the caller saw another running. The store's own write then
 * refuses when that session itself changed (it stops only a running row, starts only when none runs).
 */
function writingExpectedSession(store: TimeTrackingDataStore, expected: string | null | undefined): TimeTrackingDataStore {
  if (expected === undefined) return store;
  return {
    readOccurrence: (id) => store.readOccurrence(id),
    readBehavior: (id) => store.readBehavior(id),
    listSessions: (occurrenceId) => store.listSessions(occurrenceId),
    resetSessions: (occurrenceId, sessions) => store.resetSessions(occurrenceId, sessions),
    async createRunningSession(input) {
      if (expected !== null) throw new OccurrenceCommandConflict("session_changed", expected, null);
      return store.createRunningSession(input);
    },
    async stopRunningSession(input) {
      if (input.sessionId !== expected) throw new OccurrenceCommandConflict("session_changed", expected, [input.sessionId]);
      return store.stopRunningSession(input);
    },
  };
}

async function expectRunningSession(store: TimeTrackingDataStore, occurrenceId: string, expected: string | null | undefined) {
  if (expected === undefined) return;
  const running = (await store.listSessions(occurrenceId)).filter((session) => session.stoppedAt === null).map((session) => session.id);
  const matches = expected === null ? running.length === 0 : running.length === 1 && running[0] === expected;
  if (!matches) throw new OccurrenceCommandConflict("session_changed", expected, running.length ? running : null);
}

export function normalizeOccurrenceStatus(value: string): OccurrenceStatus {
  if (value === "unresolved" || value === "completed" || value === "not_completed") return value;
  throw new Error(`Unsupported occurrence status: ${value}.`);
}

export function parseOccurrenceId(value: unknown): string {
  if (typeof value !== "string" || !value) throw new Error("Choose an occurrence to update.");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw new Error("Choose a valid occurrence to update.");
  }
  return value;
}

export function parseOccurrenceStatus(value: unknown, expected = false): OccurrenceStatus {
  if (value === "unresolved" || value === "completed" || value === "not_completed") return value;
  throw new Error(expected ? "Refresh this occurrence and try again." : "Choose a valid occurrence status.");
}

export function parseOccurrenceNote(value: unknown, expected = false): string {
  if (typeof value === "string") return value;
  throw new Error(expected ? "Refresh this occurrence before saving its note." : "Enter a note before saving.");
}
