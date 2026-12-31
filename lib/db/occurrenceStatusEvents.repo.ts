import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import {
  readAllPostgrestRows,
  USER_SCOPED_READ_ABSOLUTE_CEILING,
} from "@/lib/db/paginated-read";
import { measurePerformanceSpan } from "@/lib/services/performance-timing";
import type { UnmarkReasonCode } from "@cadence/core/resolvers/status.resolver";
import type {
  NewOccurrenceStatusEvent,
  Occurrence,
  OccurrenceStatus,
  OccurrenceStatusEvent,
} from "@/lib/types/database";

export type ApplyOccurrenceStatusTransitionRpcInput = {
  occurrenceId: string;
  expectedStatus: OccurrenceStatus;
  expectedLatestEventId: string | null;
  status: OccurrenceStatus;
  completedAt: string | null;
  statusMarkedAt: string | null;
  cancelPendingReminders: boolean;
  event: {
    statusSemantics: "explicit_user_mark" | "explicit_user_correction";
    recordedAt: string;
    effectiveAt: string | null;
    sourceCaptureMethod: "manual_tap" | "manual_text";
    sourceConfidence: "high";
    /** Ticket 447: `unmark:<source>` on a change to Unresolved whose control is known. */
    reasonCode?: UnmarkReasonCode;
  } | null;
};

export type ApplyOccurrenceStatusTransitionRpcResult = {
  statusChanged: boolean;
  concurrentDuplicate: boolean;
  occurrence: Occurrence;
  statusEvent: OccurrenceStatusEvent | null;
};

type OccurrenceStatusTransitionRpcClient = {
  rpc: (
    fn: "apply_occurrence_status_transition",
    args: {
      target_occurrence_id: string;
      expected_status: OccurrenceStatus;
      expected_latest_event_id: string | null;
      planned_status: OccurrenceStatus;
      planned_completed_at: string | null;
      planned_status_marked_at: string | null;
      planned_event_semantics:
        | "explicit_user_mark"
        | "explicit_user_correction"
        | null;
      planned_event_recorded_at: string | null;
      planned_event_effective_at: string | null;
      planned_event_source_capture_method: "manual_tap" | "manual_text" | null;
      planned_event_source_confidence: "high" | null;
      planned_cancel_pending_reminders: boolean;
      planned_event_reason_code?: UnmarkReasonCode;
    },
  ) => Promise<{ data: unknown; error: unknown }>;
};

const STALE_OCCURRENCE_STATUS_MESSAGE =
  "Occurrence status changed. Review the latest status and try again.";
const STALE_OCCURRENCE_STATUS_RPC_MESSAGES = new Set([
  "Occurrence status changed concurrently. Review the latest status and try again.",
  "Occurrence status history changed concurrently. Review the latest status and try again.",
]);

export async function applyOccurrenceStatusTransitionRpc(
  supabase: AppSupabaseClient,
  input: ApplyOccurrenceStatusTransitionRpcInput,
): Promise<ApplyOccurrenceStatusTransitionRpcResult> {
  const { data, error } = await (
    supabase as unknown as OccurrenceStatusTransitionRpcClient
  ).rpc("apply_occurrence_status_transition", {
    target_occurrence_id: input.occurrenceId,
    expected_status: input.expectedStatus,
    expected_latest_event_id: input.expectedLatestEventId,
    planned_status: input.status,
    planned_completed_at: input.completedAt,
    planned_status_marked_at: input.statusMarkedAt,
    planned_event_semantics: input.event?.statusSemantics ?? null,
    planned_event_recorded_at: input.event?.recordedAt ?? null,
    planned_event_effective_at: input.event?.effectiveAt ?? null,
    planned_event_source_capture_method:
      input.event?.sourceCaptureMethod ?? null,
    planned_event_source_confidence: input.event?.sourceConfidence ?? null,
    planned_cancel_pending_reminders: input.cancelPendingReminders,
    // Ticket 447: only an unmark whose control is known names a reason. The argument selects
    // the thirteen-argument overload; every other write keeps the twelve-argument call.
    ...(input.event?.reasonCode ? { planned_event_reason_code: input.event.reasonCode } : {}),
  });

  if (error) {
    throw normalizeStatusTransitionRpcError(error);
  }

  return normalizeStatusTransitionRpcResult(data);
}

/**
 * Marks every sub-behavior Occurrence in one parent slot in one transaction. Each plan is
 * one `apply_occurrence_status_transition`; one stale child rolls the whole slot back.
 */
export async function applyParentSlotStatusTransitionRpc(
  supabase: AppSupabaseClient,
  input: { parentBehaviorId: string; expectedSlotStart?: string; transitions: ApplyOccurrenceStatusTransitionRpcInput[] },
): Promise<ApplyOccurrenceStatusTransitionRpcResult[]> {
  const { data, error } = await supabase.rpc("apply_parent_slot_status_transition", {
    target_parent_behavior_id: input.parentBehaviorId,
    transitions: input.transitions.map((transition) => ({
      occurrence_id: transition.occurrenceId,
      ...(input.expectedSlotStart ? { expected_slot_start: input.expectedSlotStart } : {}),
      expected_status: transition.expectedStatus,
      expected_latest_event_id: transition.expectedLatestEventId,
      planned_status: transition.status,
      planned_completed_at: transition.completedAt,
      planned_status_marked_at: transition.statusMarkedAt,
      planned_event_semantics: transition.event?.statusSemantics ?? null,
      planned_event_recorded_at: transition.event?.recordedAt ?? null,
      planned_event_effective_at: transition.event?.effectiveAt ?? null,
      planned_event_source_capture_method: transition.event?.sourceCaptureMethod ?? null,
      planned_event_source_confidence: transition.event?.sourceConfidence ?? null,
      planned_cancel_pending_reminders: transition.cancelPendingReminders,
    })),
  });
  if (error) throw normalizeStatusTransitionRpcError(error);
  const results = (data as { results?: unknown } | null)?.results;
  if (!Array.isArray(results) || results.length !== input.transitions.length) {
    throw new Error("Parent slot change returned an unexpected result.");
  }
  return results.map(normalizeStatusTransitionRpcResult);
}

export async function createOccurrenceStatusEvent(
  supabase: AppSupabaseClient,
  event: NewOccurrenceStatusEvent,
): Promise<OccurrenceStatusEvent> {
  const { data, error } = await supabase
    .from("occurrence_status_events")
    .insert(event)
    .select("*")
    .single();

  if (error) {
    throw error;
  }

  return data;
}

export async function getOccurrenceStatusEventByImportFingerprint(
  supabase: AppSupabaseClient,
  input: {
    userId: string;
    occurrenceId: string;
    recordedAt: string;
    status: string;
  },
): Promise<OccurrenceStatusEvent | null> {
  const { data, error } = await supabase
    .from("occurrence_status_events")
    .select("*")
    .eq("user_id", input.userId)
    .eq("occurrence_id", input.occurrenceId)
    .eq("recorded_at", input.recordedAt)
    .eq("status", input.status)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data ?? null;
}

export async function listOccurrenceStatusEventsByOccurrenceIds(
  supabase: AppSupabaseClient,
  userId: string,
  occurrenceIds: string[],
): Promise<OccurrenceStatusEvent[]> {
  const uniqueOccurrenceIds = Array.from(new Set(occurrenceIds));

  if (uniqueOccurrenceIds.length === 0) {
    return [];
  }

  return measurePerformanceSpan(
    {
      span: "db.list_occurrence_status_events_by_occurrence_ids",
      counts: (events) => ({
        status_events: events.length,
        occurrences: uniqueOccurrenceIds.length,
      }),
    },
    async () => {
      const events: OccurrenceStatusEvent[] = [];

      for (
        let batchStart = 0;
        batchStart < uniqueOccurrenceIds.length;
        batchStart += OCCURRENCE_ID_FILTER_BATCH_SIZE
      ) {
        const occurrenceIdBatch = uniqueOccurrenceIds.slice(
          batchStart,
          batchStart + OCCURRENCE_ID_FILTER_BATCH_SIZE,
        );
        const pageEvents = await readAllPostgrestRows<OccurrenceStatusEvent>({
          label: "Occurrence status events",
          absoluteCeiling:
            USER_SCOPED_READ_ABSOLUTE_CEILING - events.length,
          absoluteCeilingError:
            "Occurrence status events exceed Cadence's absolute read ceiling of 100,000 rows.",
          getRowKey: (event) => event.id,
          createQuery: () =>
            supabase
              .from("occurrence_status_events")
              .select("*")
              .eq("user_id", userId)
              .in("occurrence_id", occurrenceIdBatch)
              .order("recorded_at", { ascending: true })
              .order("id", { ascending: true }),
        });
        events.push(...pageEvents);
      }

      return events.sort(compareOccurrenceStatusEvents);
    },
  );
}

// 100 UUIDs keep the encoded REST URL below the gateway request-line limit.
const OCCURRENCE_ID_FILTER_BATCH_SIZE = 100;

function compareOccurrenceStatusEvents(
  left: OccurrenceStatusEvent,
  right: OccurrenceStatusEvent,
): number {
  if (left.recorded_at < right.recorded_at) {
    return -1;
  }

  if (left.recorded_at > right.recorded_at) {
    return 1;
  }

  return left.id.localeCompare(right.id);
}

export async function getLatestOccurrenceStatusEventForOccurrence(
  supabase: AppSupabaseClient,
  userId: string,
  occurrenceId: string,
): Promise<OccurrenceStatusEvent | null> {
  const { data, error } = await supabase
    .from("occurrence_status_events")
    .select("*")
    .eq("user_id", userId)
    .eq("occurrence_id", occurrenceId)
    .order("recorded_at", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    throw error;
  }

  return data ?? null;
}

function normalizeStatusTransitionRpcError(error: unknown): Error {
  if (
    isRecord(error) &&
    error.code === "P0001" &&
    typeof error.message === "string" &&
    STALE_OCCURRENCE_STATUS_RPC_MESSAGES.has(error.message)
  ) {
    return new Error(STALE_OCCURRENCE_STATUS_MESSAGE);
  }

  if (isRecord(error) && error.code === "22023" && error.message === "A parent slot covers one effective start.") {
    // A move can change the grouping between the client read and the locked database check.
    return new Error(STALE_OCCURRENCE_STATUS_MESSAGE);
  }

  if (error instanceof Error) {
    return error;
  }

  return new Error("Unable to update this occurrence.");
}

function normalizeStatusTransitionRpcResult(
  value: unknown,
): ApplyOccurrenceStatusTransitionRpcResult {
  if (!isRecord(value) || !isRecord(value.occurrence)) {
    throw new Error(
      "Occurrence status transition returned an invalid payload.",
    );
  }

  if (
    typeof value.status_changed !== "boolean" ||
    typeof value.concurrent_duplicate !== "boolean" ||
    typeof value.occurrence.id !== "string" ||
    typeof value.occurrence.status !== "string"
  ) {
    throw new Error(
      "Occurrence status transition returned an invalid payload.",
    );
  }

  const statusEvent = value.status_event;

  if (statusEvent !== null && !isRecord(statusEvent)) {
    throw new Error(
      "Occurrence status transition returned an invalid payload.",
    );
  }

  return {
    statusChanged: value.status_changed,
    concurrentDuplicate: value.concurrent_duplicate,
    occurrence: value.occurrence as unknown as Occurrence,
    statusEvent: statusEvent as OccurrenceStatusEvent | null,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Advisor plan 4G: one same-status detail event ("Done at" or "Why not done"). */
export type ApplyOccurrenceMarkDetailRpcInput = {
  occurrenceId: string;
  expectedLatestEventId: string;
  completedAt: string | null;
  event: { recordedAt: string; effectiveAt: string | null; reasonCode: string };
};

export async function applyOccurrenceMarkDetailRpc(
  supabase: AppSupabaseClient,
  input: ApplyOccurrenceMarkDetailRpcInput,
): Promise<{ occurrence: Occurrence; statusEvent: OccurrenceStatusEvent }> {
  const { data, error } = await (supabase as unknown as {
    rpc: (fn: "apply_occurrence_mark_detail", args: Record<string, string | null>) => Promise<{ data: unknown; error: unknown }>;
  }).rpc("apply_occurrence_mark_detail", {
    target_occurrence_id: input.occurrenceId,
    expected_latest_event_id: input.expectedLatestEventId,
    planned_completed_at: input.completedAt,
    planned_event_recorded_at: input.event.recordedAt,
    planned_event_effective_at: input.event.effectiveAt,
    planned_event_reason_code: input.event.reasonCode,
  });
  if (error) {
    if (isRecord(error) && error.code === "40001") throw new Error(STALE_OCCURRENCE_STATUS_MESSAGE);
    if (isRecord(error) && error.code === "22023" && typeof error.message === "string") throw new Error(error.message);
    throw error instanceof Error ? error : new Error("Unable to update this occurrence.");
  }
  if (!isRecord(data) || !isRecord(data.occurrence) || !isRecord(data.status_event)) {
    throw new Error("Occurrence mark detail returned an invalid payload.");
  }
  return { occurrence: data.occurrence as unknown as Occurrence, statusEvent: data.status_event as unknown as OccurrenceStatusEvent };
}
