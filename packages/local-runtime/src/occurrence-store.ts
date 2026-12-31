import { Temporal } from "@js-temporal/polyfill";
import type {
  MarkDetailResult, OccurrenceDataStore, OccurrenceRecord, OccurrenceStatusEventRecord, StatusTransitionCommit, StatusTransitionResult,
} from "@cadence/core/data-store";
import type { TimeTrackingDataStore } from "@cadence/core/services/time-tracking.service";
import type { TimeSession } from "@cadence/core/types/time-tracking";
import { compareUnicode } from "./canonical-json";
import type { CryptoPort } from "./ports";

/**
 * Ticket 408 (IOS-190c): the local store behind the Occurrence commands, moved from
 * apps/desktop/src/local-occurrence.service.ts. The shared services in
 * `@cadence/core/services/occurrence.service` plan each command; these stores turn the plan into
 * the local store's write. A command's `commandId` becomes the write's id (`mutationId`): the
 * Mac's outbox keeps every write by id and refuses a second, different write with the same id,
 * so one command never writes twice, even after a restart.
 */

export type LocalTimeSessionRow = {
  id: string; user_id: string; occurrence_id: string; behavior_id: string;
  started_at: string; stopped_at: string | null; created_at: string; updated_at: string;
};
export type LocalMutation = { profileId: string; mutationId: string; now: string };
type Owned = { profileId: string };
type LocalTransition = Omit<StatusTransitionCommit, "event" | "commandId"> & { event: OccurrenceStatusEventRecord | null };

/** The local store's Occurrence commands (`local_store` operations on the Mac). */
export type LocalOccurrenceStorePort = Readonly<{
  readOccurrence(input: Owned & { occurrenceId: string }): Promise<OccurrenceRecord | null>;
  readOccurrenceHistory(input: Owned & { occurrenceIds: string[] }): Promise<{ statusEvents: OccurrenceStatusEventRecord[]; timeSessions: LocalTimeSessionRow[] }>;
  readBehaviors(input: Owned): Promise<ReadonlyArray<{ id: string; active: boolean; timezone: string }>>;
  applyStatusTransition(input: LocalMutation & LocalTransition): Promise<StatusTransitionResult>;
  applyParentSlotStatusTransition(input: LocalMutation & { parentBehaviorId: string; transitions: Array<LocalTransition & { expectedSlotStart?: string }> }): Promise<StatusTransitionResult[]>;
  applyMarkDetail(input: LocalMutation & { occurrenceId: string; expectedLatestEventId: string; completedAt: string | null; event: OccurrenceStatusEventRecord }): Promise<MarkDetailResult>;
  updateOccurrenceNote(input: LocalMutation & { occurrenceId: string; expectedNote: string | null; note: string | null; usedShortcut?: boolean }): Promise<OccurrenceRecord | null>;
  startTimeSession(input: LocalMutation & { session: LocalTimeSessionRow }): Promise<LocalTimeSessionRow | null>;
  stopTimeSession(input: LocalMutation & { occurrenceId: string; sessionId: string; stoppedAt: string }): Promise<LocalTimeSessionRow | null>;
  resetTimeSessions(input: LocalMutation & { occurrenceId: string; expectedSessions: LocalTimeSessionRow[] }): Promise<{ deletedIds: string[] }>;
}>;

export type LocalStoreScope = Readonly<{ port: LocalOccurrenceStorePort; crypto: Pick<CryptoPort, "randomId">; profileId: string; now: Temporal.Instant }>;

/** The write context; the command id, when the caller gave one, is the write's id. */
function mutation(scope: LocalStoreScope, commandId?: string): LocalMutation {
  return { profileId: scope.profileId, now: scope.now.toString(), mutationId: commandId ?? scope.crypto.randomId() };
}

export function createLocalOccurrenceStore(scope: LocalStoreScope): OccurrenceDataStore {
  const { port, crypto: ids, profileId, now } = scope;
  type StatusContext = NonNullable<Awaited<ReturnType<OccurrenceDataStore["readStatusContext"]>>>;
  let context: StatusContext | null = null;
  // A routine mark reads every sub-behavior Occurrence of the slot before one commit.
  const contexts = new Map<string, StatusContext>();
  const statusEvent = (plan: StatusTransitionCommit, read: StatusContext): OccurrenceStatusEventRecord | null => plan.event ? {
    id: ids.randomId(), user_id: profileId,
    occurrence_id: plan.occurrenceId, behavior_id: read.occurrence.behavior_id,
    local_date: read.occurrence.local_date, timezone: read.timezone,
    previous_status: plan.event.previousStatus, status: plan.event.status,
    status_semantics: plan.event.statusSemantics, recorded_at: plan.event.recordedAt,
    // Ticket 447: only the hosted web records an unmark source. The local store accepts no
    // reason on a status change, and the Mac's actions name none.
    effective_at: plan.event.effectiveAt, reason_code: null,
    revises_event_id: plan.event.statusSemantics === "explicit_user_correction" ? plan.expectedLatestEventId : null,
    source_capture_method: plan.event.sourceCaptureMethod,
    source_confidence: plan.event.sourceConfidence,
    created_at: now.toString(), updated_at: now.toString(),
  } : null;
  return {
    async readStatusContext(occurrenceId) {
      const [occurrence, history, behaviors] = await Promise.all([
        port.readOccurrence({ profileId, occurrenceId }),
        port.readOccurrenceHistory({ profileId, occurrenceIds: [occurrenceId] }),
        port.readBehaviors({ profileId }),
      ]);
      if (!occurrence) return null;
      const behavior = behaviors.find(({ id }) => id === occurrence.behavior_id);
      if (!behavior) throw new Error("Behavior not found.");
      const latest = [...history.statusEvents].sort(compareStatusEvents)[0];
      context = {
        occurrence,
        latestStatusEventId: latest?.id ?? null,
        timezone: behavior.timezone,
        timeSessions: history.timeSessions.map(toTimeSession),
      };
      contexts.set(occurrence.id, context);
      return context;
    },
    async applyStatusTransition({ commandId, ...plan }) {
      if (!context || context.occurrence.id !== plan.occurrenceId) throw new Error("Read the occurrence before changing its status.");
      return port.applyStatusTransition({ ...mutation(scope, commandId), ...plan, event: statusEvent(plan, context) });
    },
    async applyParentSlotStatusTransition({ commandId, parentBehaviorId, commits, expectedSlotStart }) {
      const transitions = commits.map((commit) => {
        const plan = { ...commit };
        delete plan.commandId;
        const read = contexts.get(plan.occurrenceId);
        if (!read) throw new Error("Read the occurrence before changing its status.");
        return { ...plan, ...(expectedSlotStart ? { expectedSlotStart } : {}), event: statusEvent(plan, read) };
      });
      return port.applyParentSlotStatusTransition({ ...mutation(scope, commandId), parentBehaviorId, transitions });
    },
    async applyMarkDetail({ commandId, ...plan }) {
      if (!context || context.occurrence.id !== plan.occurrenceId) throw new Error("Read the occurrence before changing it.");
      const event: OccurrenceStatusEventRecord = {
        id: ids.randomId(), user_id: profileId,
        occurrence_id: plan.occurrenceId, behavior_id: context.occurrence.behavior_id,
        local_date: context.occurrence.local_date, timezone: context.timezone,
        previous_status: plan.event.previousStatus, status: plan.event.status,
        status_semantics: plan.event.statusSemantics, recorded_at: plan.event.recordedAt,
        effective_at: plan.event.effectiveAt, reason_code: plan.event.reasonCode,
        revises_event_id: plan.expectedLatestEventId,
        source_capture_method: plan.event.sourceCaptureMethod,
        source_confidence: plan.event.sourceConfidence,
        created_at: now.toString(), updated_at: now.toString(),
      };
      return port.applyMarkDetail({
        ...mutation(scope, commandId),
        occurrenceId: plan.occurrenceId, expectedLatestEventId: plan.expectedLatestEventId, completedAt: plan.completedAt, event,
      });
    },
    updateOccurrenceNote: ({ commandId, usedShortcut, ...plan }) => port.updateOccurrenceNote({
      ...mutation(scope, commandId), ...plan, ...(usedShortcut ? { usedShortcut: true } : {}),
    }),
  };
}

/** The time-tracking store of one command; `commandId` becomes the id of its one write. */
export function createLocalTimeTrackingStore(scope: LocalStoreScope, commandId?: string): TimeTrackingDataStore {
  const { port, crypto: ids, profileId, now } = scope;
  const sessions = async (occurrenceId: string) =>
    (await port.readOccurrenceHistory({ profileId, occurrenceIds: [occurrenceId] })).timeSessions;
  return {
    readOccurrence: (occurrenceId) => port.readOccurrence({ profileId, occurrenceId }),
    readBehavior: async (id) => (await port.readBehaviors({ profileId })).find((behavior) => behavior.id === id) ?? null,
    listSessions: async (id) => (await sessions(id)).map(toTimeSession),
    async createRunningSession(input) {
      const session = await port.startTimeSession({
        ...mutation(scope, commandId),
        session: { id: ids.randomId(), user_id: profileId, occurrence_id: input.occurrenceId,
          behavior_id: input.behaviorId, started_at: input.startedAt, stopped_at: null,
          created_at: now.toString(), updated_at: now.toString() },
      });
      return session ? toTimeSession(session) : null;
    },
    async stopRunningSession(input) {
      const session = await port.stopTimeSession({ ...mutation(scope, commandId), ...input });
      return session ? toTimeSession(session) : null;
    },
    async resetSessions(occurrenceId, expected) {
      const current = await sessions(occurrenceId);
      const before = [...expected].sort((a, b) => compareUnicode(a.id, b.id));
      const after = current.map(toTimeSession).sort((a, b) => compareUnicode(a.id, b.id));
      if (JSON.stringify(before) !== JSON.stringify(after)) throw new Error("Time tracking changed. Review it before resetting.");
      return (await port.resetTimeSessions({
        ...mutation(scope, commandId), occurrenceId, expectedSessions: current,
      })).deletedIds;
    },
  };
}

export function toTimeSession(session: LocalTimeSessionRow): TimeSession {
  return { id: session.id, userId: session.user_id, occurrenceId: session.occurrence_id,
    behaviorId: session.behavior_id, startedAt: session.started_at, stoppedAt: session.stopped_at };
}

function compareStatusEvents(a: OccurrenceStatusEventRecord, b: OccurrenceStatusEventRecord) {
  return Temporal.Instant.compare(b.recorded_at, a.recorded_at)
    || Temporal.Instant.compare(b.created_at, a.created_at) || compareUnicode(b.id, a.id);
}
