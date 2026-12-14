import { Temporal } from "@js-temporal/polyfill";
import { invoke } from "@tauri-apps/api/core";
import type { OccurrenceCommandLedger, OccurrenceCommandRecord, OccurrenceDataStore } from "@cadence/core/data-store";
import {
  applyOccurrenceStatusTransition, applyParentSlotStatusTransition, recordOccurrenceDoneAt,
  recordOccurrenceNotDoneReason, startOccurrenceTimeSession, stopOccurrenceTimeSession, updateOccurrenceNote,
} from "@cadence/core/services/occurrence.service";
import { resetOccurrenceTimeTracking, type TimeTrackingDataStore } from "@cadence/core/services/time-tracking.service";
import type { OccurrenceStatus } from "@cadence/core/types/database";
import {
  createLocalOccurrenceStore as createRuntimeOccurrenceStore, createLocalTimeTrackingStore as createRuntimeTimeTrackingStore,
  toTimeSession as toRuntimeTimeSession, type LocalOccurrenceStorePort,
} from "@cadence/local-runtime/occurrence-store";
import type { OccurrenceTimeSession } from "../../../lib/types/database";
import { macCrypto } from "./local-runtime-ports";
import { localCommand } from "./local-store";

// Ticket 408: the Occurrence stores live in the local runtime (`packages/local-runtime`); this
// file gives them Cadence for Mac's store and keeps the entry points the Mac's actions call.

/** Cadence for Mac's `local_store` operations behind the runtime's Occurrence port. */
export const macOccurrencePort: LocalOccurrenceStorePort = {
  readOccurrence: (input) => localCommand("readOccurrence", input),
  readOccurrenceHistory: (input) => localCommand("readOccurrenceHistory", input),
  readBehaviors: async (input) => (await localCommand("readBehaviorGraphs", input)).map(({ behavior }) => behavior),
  applyStatusTransition: (input) => localCommand("applyStatusTransition", input),
  applyParentSlotStatusTransition: (input) => localCommand("applyParentSlotStatusTransition", input),
  applyMarkDetail: (input) => localCommand("applyMarkDetail", input),
  updateOccurrenceNote: (input) => localCommand("updateOccurrenceNote", input),
  startTimeSession: (input) => localCommand("startTimeSession", input),
  stopTimeSession: (input) => localCommand("stopTimeSession", input),
  resetTimeSessions: (input) => localCommand("resetTimeSessions", input),
};

/**
 * Commands replayed by `commandId`, per profile, from the store's ledger
 * (`occurrence_command_ledger`, SQLite migration 0034, Ticket 414): a replay after a restart
 * returns the original outcome. The record is written after the command's write commits, so a
 * quit between the two leaves a write without a record, and its retry is refused by the
 * outbox (`command_reused`), never applied twice. One ledger object per profile: the runtime
 * keys its in-flight commands by the ledger, so two concurrent calls with one id share one run.
 */
const ledgers = new Map<string, OccurrenceCommandLedger>();
export function localOccurrenceLedger(profileId: string): OccurrenceCommandLedger {
  let ledger = ledgers.get(profileId);
  if (!ledger) {
    ledger = {
      read: async (commandId) => (await invoke<OccurrenceCommandRecord | null>("occurrence_command_read", { commandId })) ?? null,
      record: async (commandId, record) => {
        await invoke("occurrence_command_record", { commandId, operation: record.operation, requestFingerprint: record.requestFingerprint, outcome: record.outcome });
      },
    };
    ledgers.set(profileId, ledger);
  }
  return ledger;
}

const scope = (profileId: string, now: Temporal.Instant) => ({ port: macOccurrencePort, crypto: macCrypto, profileId, now });

export function createLocalOccurrenceStore(profileId: string, now: Temporal.Instant): OccurrenceDataStore {
  return createRuntimeOccurrenceStore(scope(profileId, now));
}

export function createLocalTimeTrackingStore(profileId: string, now: Temporal.Instant, commandId?: string): TimeTrackingDataStore {
  return createRuntimeTimeTrackingStore(scope(profileId, now), commandId);
}

/** The optional command contract (IOS-190c); today's actions pass none of it. */
type Command = { commandId?: string };

export async function markLocalOccurrence(profileId: string, input: {
  occurrenceId: string; expectedStatus: OccurrenceStatus; nextStatus: OccurrenceStatus; expectedLatestEventId?: string | null;
} & Command, now = Temporal.Now.instant()) {
  return (await applyOccurrenceStatusTransition(createLocalOccurrenceStore(profileId, now), { ...input, now }, { ledger: localOccurrenceLedger(profileId) })).result;
}

/** Sub-behaviors: marks every sub-behavior Occurrence of one routine slot on the Mac. */
export async function markLocalParentSlot(profileId: string, input: {
  parentBehaviorId: string; occurrenceIds: string[]; expectedSlotStart?: string; nextStatus: OccurrenceStatus;
  expectedStatuses?: Readonly<Record<string, OccurrenceStatus>>;
} & Command, now = Temporal.Now.instant()) {
  return (await applyParentSlotStatusTransition(createLocalOccurrenceStore(profileId, now), { ...input, now }, { ledger: localOccurrenceLedger(profileId) })).results;
}

/** Advisor plan 4G: "Done at" after an early or late Completed mark on the Mac. */
export async function recordLocalDoneAt(profileId: string, input: { occurrenceId: string; doneAt: string; expectedLatestEventId?: string | null } & Command, now = Temporal.Now.instant()) {
  const doneAt = input.doneAt === "just_now" ? "just_now" as const : Temporal.Instant.from(input.doneAt);
  return recordOccurrenceDoneAt(createLocalOccurrenceStore(profileId, now), {
    occurrenceId: input.occurrenceId, doneAt, now,
    ...(input.expectedLatestEventId !== undefined ? { expectedLatestEventId: input.expectedLatestEventId } : {}),
    ...(input.commandId ? { commandId: input.commandId } : {}),
  }, { ledger: localOccurrenceLedger(profileId) });
}

/** Advisor plan 4G: an optional reason on Not Completed on the Mac. */
export async function recordLocalNotDoneReason(profileId: string, input: { occurrenceId: string; reason: string; expectedLatestEventId?: string | null } & Command, now = Temporal.Now.instant()) {
  return recordOccurrenceNotDoneReason(createLocalOccurrenceStore(profileId, now), { ...input, now }, { ledger: localOccurrenceLedger(profileId) });
}

export async function saveLocalOccurrenceNote(profileId: string, input: {
  occurrenceId: string; expectedNote: string; note: string; usedShortcut?: boolean;
} & Command, now = Temporal.Now.instant()) {
  return updateOccurrenceNote(createLocalOccurrenceStore(profileId, now), input, { ledger: localOccurrenceLedger(profileId) });
}

export async function trackLocalOccurrence(profileId: string, occurrenceId: string,
  operation: "start" | "stop" | "reset", now = Temporal.Now.instant(), command: Command & { expectedSessionId?: string | null } = {}) {
  const store = createLocalTimeTrackingStore(profileId, now, command.commandId);
  const ledger = { ledger: localOccurrenceLedger(profileId) };
  if (operation === "start") return startOccurrenceTimeSession(store, { occurrenceId, now, ...command }, ledger);
  if (operation === "stop") return stopOccurrenceTimeSession(store, { occurrenceId, now, ...command }, ledger);
  return resetOccurrenceTimeTracking(store, occurrenceId);
}

export function toTimeSession(session: OccurrenceTimeSession) {
  return toRuntimeTimeSession(session);
}
