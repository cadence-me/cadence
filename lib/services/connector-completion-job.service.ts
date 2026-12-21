import { effectiveStartAt } from "@cadence/core/resolvers/time.resolver";
import { Temporal } from "@js-temporal/polyfill";
import {
  isUnlinkedAccountInactive,
  resolveCompletionCheckSchedule,
  resolveUnlinkedDailySyncSchedule,
  type CompletionCheckOccurrence,
  type CompletionReadStrategy,
} from "@cadence/core/resolvers/completion-check-schedule.resolver";
import type { RecordedActivitySourceV1_1 } from "@cadence/core/types/recorded-activity";

import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { getProfileTimezone } from "@/lib/db/behaviors.repo";
import { readConnectorConnection } from "@/lib/db/connectors.repo";
import { listSourceLinks } from "@/lib/db/sourceLinks.repo";
import { createConnectorCompletionCaller } from "@/lib/integrations/connector-completion-caller";
import { DEFAULT_TIMEZONE } from "@/lib/types/recurrence";
import {
  connectorCompletionEnabled,
  reconcileConnectorCompletions,
  type ReconcileResult,
} from "./connector-completion.service";
import type { ConnectorCaller } from "./connector-credentials";

// Ticket 321 (D28.5): the background connector completion job, modeled on the leave
// reminder job (Tickets 276 and 277). The service role selects due accounts from
// `connector_completion_state` and reads nothing else. Every other read and write
// runs as the account's user through a minted five-minute token on the
// `connector_completion` channel. Results carry counts only.

export const CONNECTOR_COMPLETION_JOB_DEFAULT_BATCH = 20;
export const CONNECTOR_COMPLETION_JOB_BATCH_MAX = 100;
const RUN_BUDGET_MS = 50_000;
const ACCOUNT_CONCURRENCY = 4;
/**
 * Ticket 311 chose strategy A, an events cursor (`docs/qa/2026-11-hevy-change-feed.md`):
 * a quiet account costs one Hevy page per check, so the job runs the full D28.5 schedule.
 */
export const CONNECTOR_COMPLETION_READ_STRATEGY: CompletionReadStrategy = "cheap";

export type DueCompletionAccount = Readonly<{
  userId: string;
  source: RecordedActivitySourceV1_1;
  nextCheckAt: string;
  syncPriority?: 1 | 2;
}>;

export type CompletionScheduleContext = Readonly<{
  timezone: string;
  occurrences: readonly CompletionCheckOccurrence[];
  checkCountDate: string | null;
  checkCount: number;
  consecutiveFailures: number;
  lastAttemptedAt: string | null;
  reconnectRequired: boolean;
  /** Ticket 353: true when the account has at least one enabled source link. */
  hasEnabledLinks?: boolean;
  lastUserActivityAt?: string | null;
}>;

export type CompletionJobAccountPort = Readonly<{
  reconcile(now: Temporal.Instant): Promise<ReconcileResult>;
  /** Ticket 353: lightweight incremental ledger sync for connected unlinked accounts. */
  syncUnlinkedLedger?(now: Temporal.Instant): Promise<{ failed: boolean }>;
  readScheduleContext(now: Temporal.Instant): Promise<CompletionScheduleContext>;
  writeSchedule(input: Readonly<{
    nextCheckAt: string | null;
    checkCountDate: string;
    checkCount: number;
    syncPriority?: 1 | 2;
    pausedForInactivity?: boolean;
    /** Only pause if a foreground visit has not re-armed the account since the read. */
    expectedLastUserActivityAt?: string;
  }>): Promise<void>;
}>;

export type ConnectorCompletionJobResult = {
  enabled: boolean;
  selected: number;
  visited: number;
  skipped: number;
  failed: number;
  completed: number;
  attached: number;
  removed: number;
};

export type ProcessConnectorCompletionsOptions = Readonly<{
  limit?: number;
  now?: () => Temporal.Instant;
  env?: Readonly<Record<string, string | undefined>>;
  runBudgetMs?: number;
  strategy?: CompletionReadStrategy;
  selectDueAccounts(input: Readonly<{ dueBy: Date; limit: number }>): Promise<DueCompletionAccount[]>;
  openAccount(account: DueCompletionAccount, now: Temporal.Instant): Promise<CompletionJobAccountPort> | CompletionJobAccountPort;
}>;

export async function processConnectorCompletions(options: ProcessConnectorCompletionsOptions): Promise<ConnectorCompletionJobResult> {
  const total: ConnectorCompletionJobResult = { enabled: false, selected: 0, visited: 0, skipped: 0, failed: 0, completed: 0, attached: 0, removed: 0 };
  if (!connectorCompletionEnabled(options.env)) return total;
  total.enabled = true;
  const clock = options.now ?? (() => Temporal.Now.instant());
  const started = clock();
  const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? CONNECTOR_COMPLETION_JOB_DEFAULT_BATCH)), CONNECTOR_COMPLETION_JOB_BATCH_MAX);
  const accounts = await options.selectDueAccounts({ dueBy: new Date(started.epochMilliseconds), limit });
  total.selected = accounts.length;
  const budgetEndsAt = started.epochMilliseconds + (options.runBudgetMs ?? RUN_BUDGET_MS);
  let index = 0;
  const worker = async () => {
    while (index < accounts.length) {
      const account = accounts[index++]!;
      if (clock().epochMilliseconds >= budgetEndsAt) { total.skipped += 1; continue; }
      // A failed account never stops the batch.
      try {
        const port = await options.openAccount(account, clock());
        const outcome = await visitAccount(port, clock, options.strategy ?? CONNECTOR_COMPLETION_READ_STRATEGY);
        total.visited += 1;
        if (outcome.failed) total.failed += 1;
        total.completed += outcome.result?.counts.completed ?? 0;
        total.attached += outcome.result?.counts.attached ?? 0;
        total.removed += outcome.result?.counts.removed ?? 0;
      } catch {
        total.failed += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(ACCOUNT_CONCURRENCY, accounts.length) }, worker));
  return total;
}

async function visitAccount(port: CompletionJobAccountPort, clock: () => Temporal.Instant, strategy: CompletionReadStrategy) {
  let result: ReconcileResult | null = null;
  let failed = false;
  try {
    result = await port.reconcile(clock());
    failed = result.status === "provider_failed";
  } catch {
    failed = true;
  }
  const now = clock();
  const context = await port.readScheduleContext(now);
  const today = now.toZonedDateTimeISO(context.timezone).toPlainDate().toString();
  const checkCount = (context.checkCountDate === today ? context.checkCount : 0) + 1;

  // Ticket 353: connected, unlinked accounts run a lightweight daily incremental
  // ledger sync instead of stopping on `no_links`, paused after 21 days of inactivity.
  const isUnlinkedConnected = result?.status === "no_links" && !context.reconnectRequired && context.hasEnabledLinks === false;
  if (isUnlinkedConnected && port.syncUnlinkedLedger) {
    const lastUserActivityAt = context.lastUserActivityAt ?? null;
    const syncAt = clock();
    if (!isUnlinkedAccountInactive(syncAt, lastUserActivityAt)) {
      try {
        const ledger = await port.syncUnlinkedLedger(syncAt);
        failed = ledger.failed;
      } catch {
        failed = true;
      }
    }
    const unlinkedSchedule = resolveUnlinkedDailySyncSchedule({
      now: clock(),
      timezone: context.timezone,
      consecutiveFailures: failed ? context.consecutiveFailures + 1 : 0,
      lastAttemptAt: clock().toString(),
      lastUserActivityAt,
      reconnectRequired: context.reconnectRequired,
    });
    await port.writeSchedule({
      nextCheckAt: unlinkedSchedule.nextCheckAt,
      checkCountDate: today,
      checkCount,
      syncPriority: 2,
      pausedForInactivity: unlinkedSchedule.pausedForInactivity,
      ...(unlinkedSchedule.pausedForInactivity && lastUserActivityAt ? { expectedLastUserActivityAt: lastUserActivityAt } : {}),
    });
    return { result, failed };
  }

  const schedule = resolveCompletionCheckSchedule({
    now,
    timezone: context.timezone,
    strategy,
    occurrences: context.occurrences,
    checksToday: checkCount,
    consecutiveFailures: context.consecutiveFailures,
    lastAttemptAt: context.lastAttemptedAt,
    reconnectRequired: context.reconnectRequired || result?.status === "not_connected" || result?.status === "no_links",
  });
  await port.writeSchedule({
    nextCheckAt: schedule.nextCheckAt,
    checkCountDate: today,
    checkCount,
    ...(context.hasEnabledLinks !== undefined ? { syncPriority: 1 as const, pausedForInactivity: false } : {}),
  });
  return { result, failed };
}

/**
 * Service role: due accounts only, reading `user_id`, `source`, `next_check_at`,
 * `sync_priority` and `paused_for_inactivity`. Linked completion accounts
 * (`sync_priority = 1`) are always selected ahead of unlinked daily syncs (`2`).
 */
export function hostedDueCompletionAccountSelection(serviceRole: AppSupabaseClient) {
  return async (input: Readonly<{ dueBy: Date; limit: number }>): Promise<DueCompletionAccount[]> => {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > CONNECTOR_COMPLETION_JOB_BATCH_MAX) {
      throw new RangeError(`Connector completion batch must be 1–${CONNECTOR_COMPLETION_JOB_BATCH_MAX} accounts.`);
    }
    const { data, error } = await serviceRole
      .from("connector_completion_state")
      .select("user_id, source, next_check_at, sync_priority, paused_for_inactivity")
      .lte("next_check_at", input.dueBy.toISOString())
      .eq("paused_for_inactivity", false)
      .order("sync_priority", { ascending: true })
      .order("next_check_at", { ascending: true })
      .limit(input.limit);
    if (error) throw error;
    return (data ?? []).flatMap((row) => row.next_check_at && row.source === "hevy"
      ? [{
        userId: row.user_id,
        source: row.source,
        nextCheckAt: row.next_check_at,
        syncPriority: row.sync_priority === 2 ? 2 : 1,
      }] : []);
  };
}

export function createHostedCompletionAccountPort(account: DueCompletionAccount, now: Temporal.Instant): CompletionJobAccountPort {
  const caller = createConnectorCompletionCaller(account.userId, { now: new Date(now.epochMilliseconds) });
  return createCompletionAccountPort(caller, account.source);
}

export function createCompletionAccountPort(caller: ConnectorCaller, source: RecordedActivitySourceV1_1): CompletionJobAccountPort {
  const client = caller.client;
  const userId = caller.user.id;
  return {
    reconcile: () => reconcileConnectorCompletions(caller, source, { deadlineMs: 20_000 }),
    async syncUnlinkedLedger() {
      const { syncHevyLedger } = await import("./recorded-activity-sync.service");
      const res = await syncHevyLedger(caller, { deadlineMs: 20_000, freshnessSeconds: 0, touchUserActivity: false });
      return { failed: res.outcome === "failed" || res.outcome === "timeout" };
    },
    async readScheduleContext(now) {
      const [timezone, links, connection, state] = await Promise.all([
        getProfileTimezone(client, userId),
        listSourceLinks(client, userId, source),
        readConnectorConnection(client, userId, source),
        client.from("connector_completion_state")
          .select("check_count_date,check_count,consecutive_failures,last_attempted_at,last_user_activity_at")
          .eq("user_id", userId).eq("source", source).maybeSingle(),
      ]);
      if (state.error) throw state.error;
      const behaviorIds = [...new Set(links.filter((link) => link.enabled).map((link) => link.behavior_id))];
      const occurrences = await todaysUnresolved(client, userId, behaviorIds, now);
      return {
        timezone: timezone ?? DEFAULT_TIMEZONE,
        occurrences,
        checkCountDate: state.data?.check_count_date ?? null,
        checkCount: state.data?.check_count ?? 0,
        consecutiveFailures: state.data?.consecutive_failures ?? 0,
        lastAttemptedAt: state.data?.last_attempted_at ?? null,
        reconnectRequired: connection?.status !== "connected",
        hasEnabledLinks: behaviorIds.length > 0,
        lastUserActivityAt: state.data?.last_user_activity_at ?? null,
      };
    },
    async writeSchedule(input) {
      const update = client.from("connector_completion_state")
        .update({
          next_check_at: input.nextCheckAt,
          check_count_date: input.checkCountDate,
          check_count: input.checkCount,
          ...(input.syncPriority !== undefined ? { sync_priority: input.syncPriority } : {}),
          ...(input.pausedForInactivity !== undefined ? { paused_for_inactivity: input.pausedForInactivity } : {}),
        })
        .eq("user_id", userId).eq("source", source);
      const { error } = await (input.expectedLastUserActivityAt
        ? update.eq("last_user_activity_at", input.expectedLastUserActivityAt)
        : update);
      if (error) throw error;
    },
  };
}

/** Today's Unresolved Occurrences of linked Behaviors, each with its pending reminder times. */
async function todaysUnresolved(client: AppSupabaseClient, userId: string, behaviorIds: readonly string[], now: Temporal.Instant): Promise<CompletionCheckOccurrence[]> {
  if (behaviorIds.length === 0) return [];
  // A link on a parent reaches its sub-behaviors, which own the routine's Occurrences.
  const list = behaviorIds.join(",");
  const behaviors = await client.from("behaviors").select("id,timezone").eq("user_id", userId)
    .or(`id.in.(${list}),parent_behavior_id.in.(${list})`);
  if (behaviors.error) throw behaviors.error;
  const reachedIds = (behaviors.data ?? []).map((row) => row.id);
  const dates = [...new Set((behaviors.data ?? []).map((row) => now.toZonedDateTimeISO(row.timezone ?? DEFAULT_TIMEZONE).toPlainDate().toString()))];
  if (dates.length === 0) return [];
  const occurrences = await client.from("occurrences").select("id,behavior_id,local_date,scheduled_for,effective_start_at")
    .eq("user_id", userId).eq("status", "unresolved").in("behavior_id", reachedIds).in("local_date", dates);
  if (occurrences.error) throw occurrences.error;
  const rows = occurrences.data ?? [];
  if (rows.length === 0) return [];
  const reminders = await client.from("reminder_deliveries").select("occurrence_id,scheduled_send_at")
    .eq("user_id", userId).eq("status", "pending").in("occurrence_id", rows.map((row) => row.id));
  if (reminders.error) throw reminders.error;
  return rows.map((row) => ({
    scheduledStartAt: Temporal.Instant.from(effectiveStartAt(row)).toString(),
    reminderAt: (reminders.data ?? []).filter((reminder) => reminder.occurrence_id === row.id)
      .map((reminder) => Temporal.Instant.from(reminder.scheduled_send_at).toString()),
  }));
}
