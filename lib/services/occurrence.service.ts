import { earliestStoppedLocalDate, runFieldsFromStored } from "@cadence/core/resolvers/behavior-run.resolver";
import { Temporal } from "@js-temporal/polyfill";
import { generationRunFields, inheritedScheduleAnchor, toExistingOccurrenceForGeneration } from "@cadence/core/services/occurrence-generation";
import type { OccurrenceDataStore } from "@cadence/core/data-store";
import type { UnmarkSource } from "@cadence/core/resolvers/status.resolver";
import type { TimeTrackingDataStore } from "@cadence/core/services/time-tracking.service";
import { syncMoveConflicts } from "@/lib/services/occurrence-move.service";

import {
  type AppSupabaseClient,
  type BehaviorWithCategory,
  getBehaviorById,
  listBehaviorScheduleSlots,
  listUserBehaviors,
} from "@/lib/db/behaviors.repo";
import {
  applyOccurrenceGenerationPlan,
  getOccurrenceById,
  getOccurrenceWithBehaviorTimezoneById,
  listBehaviorOccurrencesFrom,
  updateOccurrenceNoteIfExpected,
} from "@/lib/db/occurrences.repo";
import { isRoutineParent, parentOwnsOccurrenceGeneration } from "@cadence/core/resolvers/sub-behavior.resolver";
import { toSubBehaviorLinkFacts } from "@cadence/core/services/behavior.service";
import {
  applyOccurrenceMarkDetailRpc,
  applyOccurrenceStatusTransitionRpc,
  applyParentSlotStatusTransitionRpc,
  getLatestOccurrenceStatusEventForOccurrence,
  type ApplyOccurrenceStatusTransitionRpcResult,
} from "@/lib/db/occurrenceStatusEvents.repo";
import {
  DEFAULT_OCCURRENCE_HORIZON_DAYS,
  normalizeOccurrenceScheduleGraph,
  planOccurrenceGeneration,
  resolveGenerationWindow,
  type OccurrenceGenerationSchedule,
  type OccurrenceGenerationScheduleSlot,
  type OccurrenceGenerationPlan,
} from "@/lib/resolvers/occurrence.resolver";
import { listProfileOccurrenceSyncTargets } from "@/lib/db/profiles.repo";
import {
  createRunningTimeSession,
  deleteTimeSessionsForOccurrence,
  listOccurrenceIdsWithTimeSessions,
  listTimeSessionsForOccurrence,
  stopRunningTimeSession,
} from "@/lib/db/timeSessions.repo";
import {
  applyOccurrenceStatusTransition as applySharedStatusTransition,
  applyParentSlotStatusTransition as applySharedParentSlotStatusTransition,
  recordOccurrenceDoneAt as recordSharedDoneAt,
  recordOccurrenceNotDoneReason as recordSharedNotDoneReason,
  updateOccurrenceNote as updateSharedOccurrenceNote,
  startOccurrenceTimeSession as startSharedTimeSession,
  stopOccurrenceTimeSession as stopSharedTimeSession,
  normalizeOccurrenceStatus, parseOccurrenceId, parseOccurrenceStatus, parseOccurrenceNote,
  type DoneAtInput,
  type OccurrenceCommandOptions,
} from "@cadence/core/services/occurrence.service";
import {
  normalizeRecurrenceRule,
  normalizeScheduledTime,
} from "@/lib/services/behavior-form";
import { storedRecurrenceRuleOrNull } from "@cadence/core/services/behavior-values";
import {
  compareScheduleSlots,
  toScheduleSlotView,
} from "@/lib/services/schedule";
import { requireCurrentUserId } from "@/lib/auth/current-user";
import { reportMonitoringError } from "@/lib/monitoring/privacy-safe-events";
import {
  syncReminderDeliveriesForBehaviors,
  syncReminderDeliveriesForBehavior,
} from "@/lib/services/reminder.service";
import {
  decideOccurrenceSyncCoverage,
  markOccurrenceSyncFreshForPlans,
  markOccurrenceSyncStale,
  readOccurrenceSyncState,
  type OccurrenceSyncCoverageDecision,
} from "@/lib/services/occurrence-sync-state.service";
import { matchRepeatedNotesAfterNoteSave } from "@/lib/services/note-shortcut.service";
import { measurePerformanceSpan } from "@/lib/services/performance-timing";
import { createServiceRoleClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type {
  Behavior,
  Occurrence,
  OccurrenceSyncState,
  OccurrenceStatus,
} from "@/lib/types/database";
import { DEFAULT_TIMEZONE } from "@/lib/types/recurrence";
import type { ScheduleKind, TimeRangePreset } from "@/lib/types/schedule";
import type { OccurrenceActionState } from "@/lib/types/timeline";

export type SyncBehaviorOccurrencesOptions = {
  now?: Temporal.Instant;
  horizonDays?: number;
};

export type SyncUserOccurrencesOptions = SyncBehaviorOccurrencesOptions & {
  behaviors?: BehaviorWithCategory[];
  timezone?: string | null;
  planReminderDeliveries?: boolean;
};

export type EnsureUserOccurrencesFreshOptions = SyncUserOccurrencesOptions & {
  syncState?: OccurrenceSyncState | null;
};

export type EnsureUserOccurrencesFreshResult = {
  synced: boolean;
  coverage: OccurrenceSyncCoverageDecision;
  startLocalDate: string;
  endLocalDate: string;
  horizonDays: number;
  plans: OccurrenceGenerationPlan[];
};

export type ProcessOccurrenceSyncHorizonsOptions = {
  now?: Temporal.Instant;
  horizonDays?: number;
  limit?: number;
  supabase?: AppSupabaseClient;
};

export type ProcessOccurrenceSyncHorizonsResult = {
  checked: number;
  synced: number;
  skipped: number;
  failed: number;
};

const DEFAULT_OCCURRENCE_SYNC_PROCESS_LIMIT = 25;
const MAX_OCCURRENCE_SYNC_PROCESS_LIMIT = 100;


export async function syncUserOccurrences(
  supabase: AppSupabaseClient,
  userId: string,
  options: SyncUserOccurrencesOptions = {},
): Promise<OccurrenceGenerationPlan[]> {
  let failureTimezone = options.timezone ?? DEFAULT_TIMEZONE;

  return measurePerformanceSpan(
    {
      span: "service.sync_user_occurrences",
      counts: (plans) => countGenerationPlans(plans),
    },
    async () => {
      const expectedSyncState = await readOccurrenceSyncState(
        supabase,
        userId,
      );
      const behaviors = await measurePerformanceSpan(
        {
          span: "occurrence_sync.behavior_list_reuse",
          counts: (resolvedBehaviors) => ({
            behaviors: resolvedBehaviors.length,
            reused_behavior_list: options.behaviors ? 1 : 0,
          }),
        },
        async () => options.behaviors ?? listUserBehaviors(supabase, userId),
      );
      const now = options.now ?? Temporal.Now.instant();
      const syncTimezone = resolveUserSyncTimezone(
        behaviors,
        options.timezone,
      );
      failureTimezone = syncTimezone ?? failureTimezone;
      const fallbackWindow = resolveGenerationWindow({
        now,
        timezone: syncTimezone ?? DEFAULT_TIMEZONE,
        horizonDays: options.horizonDays,
      });

      if (behaviors.length === 0) {
        await markOccurrenceSyncFreshForPlans(supabase, {
          userId,
          plans: [],
          fallbackWindow,
          syncedAt: now.toString(),
          timezone: syncTimezone,
          expectedBehaviorConfigurationEvents: [],
          expectedSyncState,
        });

        return [];
      }

      const behaviorWindows = behaviors.map((behavior) => ({
        behavior,
        generationWindow: resolveGenerationWindow({
          now,
          timezone: behavior.timezone,
          earliestStoppedLocalDate: earliestStoppedLocalDate(runFieldsFromStored(behavior)),
          horizonDays: options.horizonDays,
        }),
      }));
      const schedulesByBehaviorId = await resolveBehaviorScheduleMap(
        supabase,
        userId,
        behaviors,
      );
      const existingOccurrencesByBehaviorId = await measurePerformanceSpan(
        {
          span: "occurrence_sync.existing_occurrence_reads",
          counts: (occurrencesByBehaviorId) => ({
            behaviors: occurrencesByBehaviorId.size,
            occurrences: countMapValues(occurrencesByBehaviorId),
          }),
        },
        () =>
          listExistingOccurrencesForBehaviorWindows(
            supabase,
            userId,
            behaviorWindows,
          ),
      );
      const existingOccurrences = Array.from(
        existingOccurrencesByBehaviorId.values(),
      ).flat();
      const timeSessionOccurrenceIds = new Set(
        await listOccurrenceIdsWithTimeSessions(supabase, {
          userId,
          occurrenceIds: existingOccurrences.map(
            (occurrence) => occurrence.id,
          ),
        }),
      );
      const linkFacts = behaviors.map(toSubBehaviorLinkFacts);
      const byId = new Map(behaviors.map(row => [row.id, row]));
      const plans = await measurePerformanceSpan(
        {
          span: "occurrence_sync.generation_planning",
          counts: (resolvedPlans) => countGenerationPlans(resolvedPlans),
        },
        async () =>
          Promise.all(
            behaviorWindows.map(async ({ behavior, generationWindow }) => {
              const schedules = schedulesByBehaviorId.get(behavior.id) ?? [];
              const behaviorOccurrences = occurrencesFromWindowStart(
                existingOccurrencesByBehaviorId.get(behavior.id) ?? [],
                generationWindow,
              );

              return planOccurrenceGeneration({
                behavior: {
                  id: behavior.id,
                  userId,
                  configurationEventId:
                    requireCurrentConfigurationEventId(behavior),
                  recurrenceRule: storedRecurrenceRuleOrNull(behavior),
                  isOpportunity: behavior.is_opportunity === true,
                  schedules,
                  scheduleSlots: schedules.flatMap(
                    (schedule) => schedule.timeEntries,
                  ),
                  timezone: behavior.timezone,
                  active: behavior.active,
                  ...generationRunFields(behavior),
                  createdAt: behavior.created_at,
                  inheritedAnchorDate: inheritedScheduleAnchor(behavior, behavior.parent_behavior_id ? byId.get(behavior.parent_behavior_id) : undefined),
                  hasActiveSubBehaviors: !parentOwnsOccurrenceGeneration(toSubBehaviorLinkFacts(behavior), linkFacts),
                },
                existingOccurrences: behaviorOccurrences.map(
                  (occurrence) =>
                    toExistingOccurrenceForGeneration(
                      occurrence,
                      timeSessionOccurrenceIds,
                    ),
                ),
                now,
                horizonDays: options.horizonDays,
              });
            }),
          ),
      );
      const createdCount = plans.reduce(
        (sum, plan) => sum + plan.create.length,
        0,
      );
      const updatedCount = plans.reduce(
        (sum, plan) => sum + plan.updateUnresolved.length,
        0,
      );
      const deletedCount = plans.reduce(
        (sum, plan) => sum + plan.deleteUnresolved.length,
        0,
      );

      await measurePerformanceSpan(
        {
          span: "occurrence_sync.occurrence_writes",
          counts: {
            created: createdCount,
            updated: updatedCount,
            deleted: deletedCount,
          },
        },
        async () => {
          await Promise.all(
            behaviorWindows.map(({ behavior }, index) =>
              applyOccurrenceGenerationPlan(supabase, {
                userId,
                behaviorId: behavior.id,
                expectedConfigurationEventId:
                  requireCurrentConfigurationEventId(behavior),
                now: now.toString(),
                plan: plans[index]!,
              }),
            ),
          );
        },
      );

      const mutatedOccurrences =
        createdCount > 0 || updatedCount > 0 || deletedCount > 0;
      const plannedReminderDeliveries =
        options.planReminderDeliveries !== false;
      if (plannedReminderDeliveries) {
        const reminderOccurrences = mutatedOccurrences
          ? await measurePerformanceSpan(
              {
                span: "occurrence_sync.reminder_occurrence_refresh",
                counts: (occurrencesByBehaviorId) => ({
                  behaviors: occurrencesByBehaviorId.size,
                  occurrences: countMapValues(occurrencesByBehaviorId),
                }),
              },
              () =>
                listExistingOccurrencesForBehaviorWindows(
                  supabase,
                  userId,
                  behaviorWindows,
                ),
            )
          : existingOccurrencesByBehaviorId;
        const reminderOccurrencesByBehaviorId = reminderOccurrences;

        const reminderInputs = behaviorWindows.map(
          ({ behavior, generationWindow }) => ({
            behavior,
            occurrences: occurrencesFromWindowStart(
              reminderOccurrencesByBehaviorId.get(behavior.id) ?? [],
              generationWindow,
            ),
          }),
        );

        await measurePerformanceSpan(
          {
            span: "occurrence_sync.reminder_planning_writes",
            counts: {
              behaviors: reminderInputs.length,
              occurrences: reminderInputs.reduce(
                (sum, input) => sum + input.occurrences.length,
                0,
              ),
            },
          },
          () =>
            syncReminderDeliveriesForBehaviors(
              supabase,
              userId,
              reminderInputs,
              { now },
            ),
        );
      }

      // A schedule edit can put another item where a moved one now sits; record a
      // notice for the person (advisor Phase 2A). Moves are rare, so this reads little.
      if (mutatedOccurrences) {
        await syncMoveConflicts({ supabase, userId, now });
      }

      if (plannedReminderDeliveries) {
        await markOccurrenceSyncFreshForPlans(supabase, {
          userId,
          plans,
          coverageWindows: plans.flatMap((plan, index) => behaviors[index]!.active ? [plan.generationWindow] : []),
          fallbackWindow,
          syncedAt: now.toString(),
          timezone: syncTimezone,
          expectedBehaviorConfigurationEvents: behaviors.map((behavior) => ({
            behaviorId: behavior.id,
            configurationEventId:
              requireCurrentConfigurationEventId(behavior),
          })),
          expectedSyncState,
        });
      }

      return plans;
    },
  ).catch(async (error: unknown) => {
    await markSyncFailedWithoutMaskingError(supabase, {
      userId,
      timezone: failureTimezone,
    });

    throw error;
  });
}

export async function syncUserOccurrencesAndReminders(
  supabase: AppSupabaseClient,
  userId: string,
  options: Omit<SyncUserOccurrencesOptions, "planReminderDeliveries"> = {},
): Promise<OccurrenceGenerationPlan[]> {
  return syncUserOccurrences(supabase, userId, {
    ...options,
    planReminderDeliveries: true,
  });
}

export async function ensureUserOccurrencesFresh(
  supabase: AppSupabaseClient,
  userId: string,
  options: EnsureUserOccurrencesFreshOptions = {},
): Promise<EnsureUserOccurrencesFreshResult> {
  const now = options.now ?? Temporal.Now.instant();
  const timezone =
    options.timezone ??
    resolveUserSyncTimezone(options.behaviors ?? [], null) ??
    DEFAULT_TIMEZONE;
  const horizonDays = options.horizonDays ?? DEFAULT_OCCURRENCE_HORIZON_DAYS;
  const requiredWindow = resolveGenerationWindow({
    now,
    timezone,
    horizonDays,
  });

  return measurePerformanceSpan(
    {
      span: "service.ensure_user_occurrences_fresh",
      counts: (result) => ({
        covered: result.coverage.covered ? 1 : 0,
        synced: result.synced ? 1 : 0,
        horizon_days: result.horizonDays,
        behaviors: result.plans.length,
        created: result.plans.reduce(
          (sum, plan) => sum + plan.create.length,
          0,
        ),
        updated: result.plans.reduce(
          (sum, plan) => sum + plan.updateUnresolved.length,
          0,
        ),
        deleted: result.plans.reduce(
          (sum, plan) => sum + plan.deleteUnresolved.length,
          0,
        ),
      }),
    },
    async () => {
      const behaviors =
        options.behaviors ?? (await listUserBehaviors(supabase, userId));

      try {
        await resolveBehaviorScheduleMap(supabase, userId, behaviors);
      } catch (error) {
        await markSyncFailedWithoutMaskingError(supabase, {
          userId,
          timezone,
        });

        throw error;
      }

      const state = hasPreloadedSyncState(options)
        ? (options.syncState ?? null)
        : await readOccurrenceSyncState(supabase, userId);
      const coverage = decideOccurrenceSyncCoverage(state, {
        timezone,
        startLocalDate: requiredWindow.startLocalDate,
        endLocalDate: requiredWindow.endLocalDate,
      });

      if (coverage.covered) {
        if (options.planReminderDeliveries) {
          await syncCoveredReminderDeliveries(supabase, userId, behaviors, {
            now,
            horizonDays,
          });
        }

        return {
          synced: false,
          coverage,
          startLocalDate: requiredWindow.startLocalDate,
          endLocalDate: requiredWindow.endLocalDate,
          horizonDays,
          plans: [],
        };
      }

      const plans = await syncUserOccurrences(supabase, userId, {
        behaviors,
        horizonDays,
        now,
        planReminderDeliveries: options.planReminderDeliveries ?? false,
        timezone,
      });

      return {
        synced: true,
        coverage,
        startLocalDate: requiredWindow.startLocalDate,
        endLocalDate: requiredWindow.endLocalDate,
        horizonDays,
        plans,
      };
    },
  );
}

async function syncCoveredReminderDeliveries(
  supabase: AppSupabaseClient,
  userId: string,
  behaviors: BehaviorWithCategory[],
  options: {
    now: Temporal.Instant;
    horizonDays: number;
  },
): Promise<void> {
  const behaviorWindows = behaviors.map((behavior) => ({
    behavior,
    generationWindow: resolveGenerationWindow({
      now: options.now,
      timezone: behavior.timezone,
      horizonDays: options.horizonDays,
    }),
  }));
  const occurrencesByBehaviorId = await listExistingOccurrencesForBehaviorWindows(
    supabase,
    userId,
    behaviorWindows,
  );

  await syncReminderDeliveriesForBehaviors(
    supabase,
    userId,
    behaviorWindows.map(({ behavior, generationWindow }) => ({
      behavior,
      occurrences: occurrencesFromWindowStart(
        occurrencesByBehaviorId.get(behavior.id) ?? [],
        generationWindow,
      ),
    })),
    { now: options.now },
  );
}

function hasPreloadedSyncState(
  options: EnsureUserOccurrencesFreshOptions,
): options is EnsureUserOccurrencesFreshOptions & {
  syncState: OccurrenceSyncState | null;
} {
  return options.syncState !== undefined;
}

export async function processOccurrenceSyncHorizons(
  options: ProcessOccurrenceSyncHorizonsOptions = {},
): Promise<ProcessOccurrenceSyncHorizonsResult> {
  const supabase = options.supabase ?? createServiceRoleClient();
  const now = options.now ?? Temporal.Now.instant();
  const horizonDays = options.horizonDays ?? DEFAULT_OCCURRENCE_HORIZON_DAYS;
  const targets = await listProfileOccurrenceSyncTargets(supabase, {
    limit: normalizeOccurrenceSyncProcessLimit(options.limit),
  });
  const result: ProcessOccurrenceSyncHorizonsResult = {
    checked: targets.length,
    synced: 0,
    skipped: 0,
    failed: 0,
  };

  return measurePerformanceSpan(
    {
      span: "service.process_occurrence_sync_horizons",
      counts: (resolvedResult) => ({
        users: resolvedResult.checked,
        synced: resolvedResult.synced,
        skipped: resolvedResult.skipped,
        failed: resolvedResult.failed,
        horizon_days: horizonDays,
      }),
    },
    async () => {
      for (const target of targets) {
        try {
          const behaviors = await listUserBehaviors(supabase, target.id);
          const syncResult = await ensureUserOccurrencesFresh(
            supabase,
            target.id,
            {
              now,
              horizonDays,
              planReminderDeliveries: true,
              timezone: target.timezone || DEFAULT_TIMEZONE,
              behaviors,
            },
          );

          if (syncResult.synced) {
            result.synced += 1;
          } else {
            result.skipped += 1;
          }
        } catch {
          result.failed += 1;
        }
      }

      return result;
    },
  );
}

/**
 * `options.unmarkSource` (Ticket 447): the control the calling action serves. It is kept on
 * the status event only when the form returns the Occurrence to Unresolved.
 */
export async function markOccurrenceStatusFromFormData(
  formData: FormData,
  options: Readonly<{ unmarkSource?: UnmarkSource }> = {},
): Promise<void> {
  const supabase = await createClient();
  const userId = await requireUserId(supabase);
  await applyOccurrenceStatusTransition(supabase, userId, {
    occurrenceId: getOccurrenceIdFromFormData(formData),
    expectedStatus: getExpectedStatusFromFormData(formData),
    nextStatus: getStatusFromFormData(formData),
    now: Temporal.Now.instant(),
    ...(options.unmarkSource ? { unmarkSource: options.unmarkSource } : {}),
  });
}

/**
 * Ticket 408 (IOS-190c): every Occurrence write here takes the optional command contract of
 * `@cadence/core/services/occurrence.service`: `commandId` and the expectations refuse a stale
 * write with an `OccurrenceCommandConflict`. The web keeps no command ledger of its own yet (that
 * needs a hosted table), so `commandId` replays only with a ledger passed in `options`; without
 * one, a repeated command is refused by its expectations instead of being applied twice.
 */
export async function applyOccurrenceStatusTransition(
  supabase: AppSupabaseClient,
  userId: string,
  input: {
    occurrenceId: string;
    expectedStatus?: OccurrenceStatus;
    expectedLatestEventId?: string | null;
    expectedRevision?: string;
    nextStatus: OccurrenceStatus;
    now: Temporal.Instant;
    sourceCaptureMethod?: "manual_tap" | "manual_text";
    commandId?: string;
    /** Ticket 447: the control that sent a change to Unresolved. */
    unmarkSource?: UnmarkSource;
  },
  options: OccurrenceCommandOptions = {},
): Promise<ApplyOccurrenceStatusTransitionRpcResult> {
  const { result, timezone } = await applySharedStatusTransition({
    async readStatusContext(occurrenceId) {
      const [occurrence, latestStatusEvent] = await Promise.all([
        getOccurrenceWithBehaviorTimezoneById(supabase, userId, occurrenceId),
        getLatestOccurrenceStatusEventForOccurrence(supabase, userId, occurrenceId),
      ]);
      if (occurrence && input.expectedRevision && !Temporal.Instant.from(occurrence.updated_at).equals(input.expectedRevision)) {
        throw new Error("Occurrence changed. Review the latest status and try again.");
      }
      return occurrence ? {
        occurrence,
        latestStatusEventId: latestStatusEvent?.id ?? null,
        timezone: occurrence.behavior?.timezone ?? DEFAULT_TIMEZONE,
      } : null;
    },
    applyStatusTransition: (plan) => applyOccurrenceStatusTransitionRpc(supabase, {
      ...plan,
      event: plan.event ? { ...plan.event, sourceCaptureMethod: input.sourceCaptureMethod ?? "manual_tap" } : null,
    }),
  }, input, options);

  if (
    input.nextStatus === "unresolved" &&
    normalizeOccurrenceStatus(result.occurrence.status) === "unresolved"
  ) {
    await repairClearedDecisionReminderCoverage(supabase, userId, {
      occurrence: result.occurrence,
      timezone,
      now: input.now,
    });
  }

  return result;
}

/**
 * Sub-behaviors: marks every listed sub-behavior Occurrence of one parent slot Completed,
 * Not Completed or back to Unresolved, in one transaction. Each child gets its own status
 * event; the RPC cancels pending reminders, including the routine reminder, for resolved
 * rows. A cleared slot gets its reminders back.
 */
export async function applyParentSlotStatusTransition(
  supabase: AppSupabaseClient,
  userId: string,
  input: {
    parentBehaviorId: string;
    occurrenceIds: string[];
    expectedSlotStart?: string;
    nextStatus: OccurrenceStatus;
    now: Temporal.Instant;
    expectedStatuses?: Record<string, OccurrenceStatus>;
    sourceCaptureMethod?: "manual_tap" | "manual_text";
    commandId?: string;
  },
  options: OccurrenceCommandOptions = {},
): Promise<ApplyOccurrenceStatusTransitionRpcResult[]> {
  const { results, timezone } = await applySharedParentSlotStatusTransition({
    async readStatusContext(occurrenceId) {
      const [occurrence, latestStatusEvent] = await Promise.all([
        getOccurrenceWithBehaviorTimezoneById(supabase, userId, occurrenceId),
        getLatestOccurrenceStatusEventForOccurrence(supabase, userId, occurrenceId),
      ]);
      return occurrence ? {
        occurrence,
        latestStatusEventId: latestStatusEvent?.id ?? null,
        timezone: occurrence.behavior?.timezone ?? DEFAULT_TIMEZONE,
      } : null;
    },
    applyParentSlotStatusTransition: ({ parentBehaviorId, commits, expectedSlotStart }) => applyParentSlotStatusTransitionRpc(supabase, {
      parentBehaviorId, expectedSlotStart,
      transitions: commits.map((commit) => ({
        ...commit,
        event: commit.event ? { ...commit.event, sourceCaptureMethod: input.sourceCaptureMethod ?? "manual_tap" } : null,
      })),
    }),
  }, input, options);
  const typed = results as ApplyOccurrenceStatusTransitionRpcResult[];
  if (input.nextStatus === "unresolved") {
    for (const result of typed) {
      await repairClearedDecisionReminderCoverage(supabase, userId, { occurrence: result.occurrence, timezone, now: input.now });
    }
  }
  return typed;
}

/** Form fields: parent_behavior_id, status, one occurrence_id per sub-behavior row. */
export async function markParentSlotStatusFromFormData(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const userId = await requireUserId(supabase);
  const parentBehaviorId = formData.get("parent_behavior_id");
  if (typeof parentBehaviorId !== "string" || !parentBehaviorId) throw new Error("Choose a routine to mark.");
  await applyParentSlotStatusTransition(supabase, userId, {
    parentBehaviorId, expectedSlotStart: formData.get("slot_start")?.toString(),
    occurrenceIds: formData.getAll("occurrence_id").map((value) => parseOccurrenceId(value)),
    nextStatus: getStatusFromFormData(formData),
    now: Temporal.Now.instant(),
  });
}

/**
 * Advisor plan 4G: the web's store for the two mark details. Reads the Occurrence and
 * its latest status event, then commits through `apply_occurrence_mark_detail`.
 */
function markDetailStore(supabase: AppSupabaseClient, userId: string): Pick<OccurrenceDataStore, "readStatusContext" | "applyMarkDetail"> {
  return {
    async readStatusContext(occurrenceId: string) {
      const [occurrence, latestStatusEvent] = await Promise.all([
        getOccurrenceWithBehaviorTimezoneById(supabase, userId, occurrenceId),
        getLatestOccurrenceStatusEventForOccurrence(supabase, userId, occurrenceId),
      ]);
      return occurrence ? {
        occurrence,
        latestStatusEventId: latestStatusEvent?.id ?? null,
        timezone: occurrence.behavior?.timezone ?? DEFAULT_TIMEZONE,
      } : null;
    },
    applyMarkDetail: (plan) => applyOccurrenceMarkDetailRpc(supabase, plan),
  };
}

export async function recordOccurrenceDoneAt(
  supabase: AppSupabaseClient,
  userId: string,
  input: { occurrenceId: string; doneAt: DoneAtInput; now: Temporal.Instant; expectedLatestEventId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
) {
  return recordSharedDoneAt(markDetailStore(supabase, userId), input, options);
}

export async function recordOccurrenceNotDoneReason(
  supabase: AppSupabaseClient,
  userId: string,
  input: { occurrenceId: string; reason: unknown; now: Temporal.Instant; expectedLatestEventId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
) {
  return recordSharedNotDoneReason(markDetailStore(supabase, userId), input, options);
}

export async function repairClearedDecisionReminderCoverage(
  supabase: AppSupabaseClient,
  userId: string,
  input: {
    occurrence: Occurrence;
    timezone: string;
    now: Temporal.Instant;
  },
): Promise<void> {
  try {
    const behavior = await getBehaviorById(
      supabase,
      userId,
      input.occurrence.behavior_id,
    );

    if (!behavior) {
      throw new Error("Behavior not found for reminder repair.");
    }

    await syncReminderDeliveriesForBehavior(supabase, userId, behavior, {
      scheduledFrom: input.occurrence.scheduled_for,
      occurrences: [input.occurrence],
      now: input.now,
    });
  } catch (error) {
    await markSyncFailedWithoutMaskingError(supabase, {
      userId,
      timezone: input.timezone,
    });

    try {
      reportMonitoringError(
        "clear_decision_reminder_repair_failed",
        error,
        { operation: "clear_decision" },
      );
    } catch {
      // Monitoring must not change the already-committed status result.
    }
  }
}

export async function updateOccurrenceNoteFromFormData(
  formData: FormData,
): Promise<void> {
  const supabase = await createClient();
  const userId = await requireUserId(supabase);
  const occurrence = await updateOccurrenceNote(supabase, userId, {
    occurrenceId: getOccurrenceIdFromFormData(formData),
    expectedNote: getExpectedNoteFromFormData(formData),
    note: getNoteFromFormData(formData),
    ...(formData.get("used_shortcut") === "true"
      ? { usedShortcut: true }
      : {}),
  });
  await matchRepeatedNotesAfterNoteSave(supabase, userId, occurrence.behavior_id);
}

export async function updateOccurrenceNote(
  supabase: AppSupabaseClient,
  userId: string,
  input: {
    occurrenceId: string;
    expectedNote: string;
    note: string;
    usedShortcut?: boolean;
    persistNote?: (plan: { occurrenceId: string; expectedNote: string | null; note: string | null }) => Promise<Occurrence | null>;
    commandId?: string;
  },
  options: OccurrenceCommandOptions = {},
): Promise<Occurrence> {
  const { persistNote, ...command } = input;
  // The repository has no command id; the shared service already applied the contract.
  const plain = <T extends { commandId?: string }>(plan: T): Omit<T, "commandId"> => { const copy = { ...plan }; delete copy.commandId; return copy; };
  return updateSharedOccurrenceNote({
    updateOccurrenceNote: persistNote
      ? (plan) => persistNote(plain(plan))
      : (plan) => updateOccurrenceNoteIfExpected(supabase, { userId, ...plain(plan) }),
  }, command, options);
}

/**
 * Ticket 408 (IOS-190c): tracked time with the command contract. `expectedSessionId` is the
 * running session the caller saw (null: none running). The Timeline's own Start and Stop keep
 * using `lib/services/time-tracking.service.ts`; these take the same store and add the contract.
 */
export async function startOccurrenceTimeSession(
  supabase: AppSupabaseClient,
  userId: string,
  input: { occurrenceId: string; now: Temporal.Instant; expectedSessionId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
) {
  return startSharedTimeSession(webTimeTrackingStore(supabase, userId), input, options);
}

export async function stopOccurrenceTimeSession(
  supabase: AppSupabaseClient,
  userId: string,
  input: { occurrenceId: string; now: Temporal.Instant; expectedSessionId?: string | null; commandId?: string },
  options: OccurrenceCommandOptions = {},
) {
  return stopSharedTimeSession(webTimeTrackingStore(supabase, userId), input, options);
}

/** The same store as `lib/services/time-tracking.service.ts`, for a caller that holds the client and user. */
function webTimeTrackingStore(supabase: AppSupabaseClient, userId: string): TimeTrackingDataStore {
  const toSession = (session: Awaited<ReturnType<typeof listTimeSessionsForOccurrence>>[number]) => ({
    id: session.id, userId: session.user_id, occurrenceId: session.occurrence_id,
    behaviorId: session.behavior_id, startedAt: session.started_at, stoppedAt: session.stopped_at,
  });
  return {
    readOccurrence: (id) => getOccurrenceById(supabase, userId, id),
    readBehavior: (id) => getBehaviorById(supabase, userId, id),
    listSessions: async (occurrenceId) => (await listTimeSessionsForOccurrence(supabase, { userId, occurrenceId })).map(toSession),
    async createRunningSession(input) {
      const session = await createRunningTimeSession(supabase, {
        user_id: userId, occurrence_id: input.occurrenceId, behavior_id: input.behaviorId, started_at: input.startedAt,
      });
      return session ? toSession(session) : null;
    },
    async stopRunningSession(input) {
      const session = await stopRunningTimeSession(supabase, { userId, ...input });
      return session ? toSession(session) : null;
    },
    resetSessions: (occurrenceId) => deleteTimeSessionsForOccurrence(supabase, { userId, occurrenceId }),
  };
}

export function occurrenceErrorToActionState(
  error: unknown,
): OccurrenceActionState {
  return {
    status: "error",
    message:
      error instanceof Error
        ? error.message
        : "Unable to update this occurrence.",
  };
}

async function listExistingOccurrencesForBehaviorWindows(
  supabase: AppSupabaseClient,
  userId: string,
  behaviorWindows: Array<{
    behavior: BehaviorWithCategory;
    generationWindow: ReturnType<typeof resolveGenerationWindow>;
  }>,
): Promise<Map<string, Occurrence[]>> {
  return new Map(
    await Promise.all(
      behaviorWindows.map(
        async ({ behavior, generationWindow }) =>
          [
            behavior.id,
            await listBehaviorOccurrencesFrom(
              supabase,
              userId,
              behavior.id,
              existingReadStart(generationWindow).toString(),
            ),
          ] as const,
      ),
    ),
  );
}

/**
 * Zone offsets span 26 hours (UTC-12 to UTC+14). An Occurrence generated in the zone in force
 * before a timezone change keeps its local date, so after a westward change today's row can
 * be scheduled before the new zone's day starts. Reading this much earlier always sees it.
 */
const ZONE_CHANGE_READ_MARGIN = { hours: 26 } as const;

function existingReadStart(
  generationWindow: ReturnType<typeof resolveGenerationWindow>,
): Temporal.Instant {
  return generationWindow.rangeStart.subtract(ZONE_CHANGE_READ_MARGIN);
}

/**
 * The existing Occurrences of a generation window: scheduled from its start, or (Ticket 399,
 * B12) on one of its local days though scheduled earlier because they were generated in the
 * previous zone. The planner then re-times such a row instead of planning a second one for
 * the same day and time, which the insert would refuse.
 */
function occurrencesFromWindowStart(
  occurrences: Occurrence[],
  generationWindow: ReturnType<typeof resolveGenerationWindow>,
): Occurrence[] {
  return occurrences.filter(
    (occurrence) =>
      occurrence.local_date >= generationWindow.startLocalDate ||
      Temporal.Instant.compare(
        Temporal.Instant.from(occurrence.scheduled_for),
        generationWindow.rangeStart,
      ) >= 0,
  );
}

function countMapValues<T>(valuesByKey: Map<string, T[]>): number {
  let count = 0;

  for (const values of valuesByKey.values()) {
    count += values.length;
  }

  return count;
}

function countGenerationPlans(plans: OccurrenceGenerationPlan[]) {
  return {
    behaviors: plans.length,
    created: plans.reduce((sum, plan) => sum + plan.create.length, 0),
    updated: plans.reduce((sum, plan) => sum + plan.updateUnresolved.length, 0),
    deleted: plans.reduce(
      (sum, plan) => sum + plan.deleteUnresolved.length,
      0,
    ),
  };
}

function resolveUserSyncTimezone(
  behaviors: BehaviorWithCategory[],
  explicitTimezone?: string | null,
): string | null {
  if (explicitTimezone) {
    return explicitTimezone;
  }

  const timezoneSource = behaviors.some((behavior) => behavior.active)
    ? behaviors.filter((behavior) => behavior.active)
    : behaviors;
  const timezones = new Set(
    timezoneSource.map((behavior) => behavior.timezone),
  );

  if (timezones.size === 1) {
    return [...timezones][0] ?? DEFAULT_TIMEZONE;
  }

  if (timezones.size === 0) {
    return DEFAULT_TIMEZONE;
  }

  return null;
}

async function markSyncFailedWithoutMaskingError(
  supabase: AppSupabaseClient,
  input: {
    userId: string;
    timezone: string;
  },
): Promise<void> {
  try {
    await markOccurrenceSyncStale(supabase, {
      userId: input.userId,
      reason: "sync_failed",
      timezone: input.timezone,
    });
  } catch {
    // Preserve the sync failure as the error surfaced to the route.
  }
}

function normalizeOccurrenceSyncProcessLimit(
  value: number | undefined,
): number {
  if (value === undefined) {
    return DEFAULT_OCCURRENCE_SYNC_PROCESS_LIMIT;
  }

  if (!Number.isInteger(value) || value < 1) {
    return DEFAULT_OCCURRENCE_SYNC_PROCESS_LIMIT;
  }

  return Math.min(value, MAX_OCCURRENCE_SYNC_PROCESS_LIMIT);
}

async function resolveBehaviorScheduleSlots(
  supabase: AppSupabaseClient,
  userId: string,
  behavior: Behavior | BehaviorWithCategory,
): Promise<OccurrenceGenerationScheduleSlot[]> {
  const scheduleSlots =
    "schedule_slots" in behavior && Array.isArray(behavior.schedule_slots)
      ? behavior.schedule_slots
      : await listBehaviorScheduleSlots(supabase, userId, behavior.id);

  if (scheduleSlots.length === 0) {
    return [
      {
        id: null,
        scheduleId: null,
        kind: "exact",
        preset: null,
        startTime: normalizeScheduledTime(behavior.scheduled_time ?? ""),
        endTime: null,
        sortOrder: 0,
      },
    ];
  }

  return scheduleSlots
    .map((slot) =>
      toScheduleSlotView({
        id: slot.id,
        scheduleId: slot.behavior_schedule_id,
        kind: normalizeScheduleKind(slot.kind),
        preset: normalizeSchedulePreset(slot.preset),
        startTime: slot.start_time,
        endTime: slot.end_time,
        sortOrder: slot.sort_order,
      }),
    )
    .sort(compareScheduleSlots)
    .map((slot) => ({
      id: slot.id,
      scheduleId: slot.scheduleId,
      kind: slot.kind,
      preset: slot.preset,
      startTime: slot.startTime,
      endTime: slot.endTime,
      sortOrder: slot.sortOrder,
    }));
}

async function resolveBehaviorSchedulesForGeneration(
  supabase: AppSupabaseClient,
  userId: string,
  behavior: Behavior | BehaviorWithCategory,
): Promise<OccurrenceGenerationSchedule[]> {
  requireCurrentConfigurationEventId(behavior);

  const persistedSchedules =
    "schedules" in behavior &&
    Array.isArray(behavior.schedules) &&
    behavior.schedules.length > 0
      ? behavior.schedules
        .map((schedule) => {
          const timeEntries = schedule.schedule_slots
            .map((slot) =>
              toScheduleSlotView({
                id: slot.id,
                scheduleId: slot.behavior_schedule_id ?? schedule.id,
                kind: normalizeScheduleKind(slot.kind),
                preset: normalizeSchedulePreset(slot.preset),
                startTime: slot.start_time,
                endTime: slot.end_time,
                sortOrder: slot.sort_order,
              }),
            )
            .sort(compareScheduleSlots)
            .map((slot) => ({
              id: slot.id,
              scheduleId: slot.scheduleId,
              kind: slot.kind,
              preset: slot.preset,
              startTime: slot.startTime,
              endTime: slot.endTime,
              sortOrder: slot.sortOrder,
            }));

          return {
            id: schedule.id,
            recurrenceRule: normalizeRecurrenceRule(schedule.recurrence_rule),
            timeEntries,
            sortOrder: schedule.sort_order,
          };
        })
      : [];

  if (!behavior.active || isRoutineParent(behavior.routine_schedule)) {
    return persistedSchedules;
  }

  // An unscheduled opportunity Behavior stores no recurrence and needs no schedule.
  const compatibilityRule = storedRecurrenceRuleOrNull(behavior);
  const compatibilitySchedule: OccurrenceGenerationSchedule | null =
    compatibilityRule === null || behavior.scheduled_time === null
      ? null
      : {
          id: null,
          recurrenceRule: compatibilityRule,
          timeEntries: await resolveBehaviorScheduleSlots(
            supabase,
            userId,
            behavior,
          ),
          sortOrder: 0,
        };
  const normalization = normalizeOccurrenceScheduleGraph({
    schedules: persistedSchedules,
    compatibilitySchedule,
    isOpportunity: behavior.is_opportunity === true,
  });

  if (normalization.status !== "valid") {
    throw new OccurrenceScheduleIntegrityError(normalization.reason);
  }

  return normalization.schedules;
}

function requireCurrentConfigurationEventId(
  behavior: Behavior | BehaviorWithCategory,
): string {
  const eventId = behavior.current_configuration_event_id;

  if (!eventId) {
    throw new Error(
      "Behavior configuration history is unavailable for occurrence generation.",
    );
  }

  return eventId;
}

class OccurrenceScheduleIntegrityError extends Error {
  readonly reason:
    | "single_empty_schedule"
    | "missing_schedule"
    | "ambiguous_empty_schedule"
    | "malformed_schedule_graph";

  constructor(reason: OccurrenceScheduleIntegrityError["reason"]) {
    super(
      "This behavior schedule needs repair before occurrences can be generated.",
    );
    this.name = "OccurrenceScheduleIntegrityError";
    this.reason = reason;
  }
}

async function resolveBehaviorScheduleMap(
  supabase: AppSupabaseClient,
  userId: string,
  behaviors: Array<Behavior | BehaviorWithCategory>,
): Promise<Map<string, OccurrenceGenerationSchedule[]>> {
  return measurePerformanceSpan(
    {
      span: "occurrence_sync.schedule_slot_resolution",
      counts: (resolvedSchedulesByBehaviorId) => ({
        behaviors: resolvedSchedulesByBehaviorId.size,
        schedules: countMapValues(resolvedSchedulesByBehaviorId),
        schedule_slots: Array.from(
          resolvedSchedulesByBehaviorId.values(),
        ).reduce(
          (sum, schedules) =>
            sum +
            schedules.reduce(
              (scheduleSum, schedule) =>
                scheduleSum + schedule.timeEntries.length,
              0,
            ),
          0,
        ),
      }),
    },
    async () =>
      new Map(
        await Promise.all(
          behaviors.map(
            async (behavior) =>
              [
                behavior.id,
                await resolveBehaviorSchedulesForGeneration(
                  supabase,
                  userId,
                  behavior,
                ),
              ] as const,
          ),
        ),
      ),
  );
}

function normalizeScheduleKind(value: string): ScheduleKind {
  if (value === "exact" || value === "range") {
    return value;
  }

  throw new Error(`Unsupported schedule kind: ${value}.`);
}

function normalizeSchedulePreset(value: string | null): TimeRangePreset | null {
  if (
    value === null ||
    value === "morning" ||
    value === "afternoon" ||
    value === "evening" ||
    value === "night"
  ) {
    return value;
  }

  throw new Error(`Unsupported schedule preset: ${value}.`);
}

async function requireUserId(supabase: AppSupabaseClient): Promise<string> {
  void supabase;

  return requireCurrentUserId("Sign in again before updating occurrences.");
}

function getOccurrenceIdFromFormData(formData: FormData): string {
  return parseOccurrenceId(formData.get("occurrence_id"));
}

function getStatusFromFormData(formData: FormData): OccurrenceStatus {
  return parseOccurrenceStatus(formData.get("status"));
}

function getExpectedStatusFromFormData(formData: FormData): OccurrenceStatus {
  return parseOccurrenceStatus(formData.get("expected_status"), true);
}

function getNoteFromFormData(formData: FormData): string {
  return parseOccurrenceNote(formData.get("note"));
}

function getExpectedNoteFromFormData(formData: FormData): string {
  return parseOccurrenceNote(formData.get("expected_note"), true);
}
