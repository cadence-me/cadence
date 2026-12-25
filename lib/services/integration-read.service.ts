import { behaviorRunState, runFieldsFromStored } from "@cadence/core/resolvers/behavior-run.resolver";
import { createHash } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import {
  ADHERENCE_DEFINITION, integrationContractVersion, isIntegrationScope, INTEGRATION_LIMITS as L,
  createIntegrationError, type IntegrationError, type IntegrationErrorCode, type IntegrationErrorOptions,
  type IntegrationOperationInput, type IntegrationOperationOutput,
  type OccurrenceDetailOutput,
} from "@cadence/core/integration";
import { resolvePersistedTimeline } from "@cadence/core/services/timeline.service";
import { resolveAdherenceCounts, selectLeafOccurrences } from "@cadence/core/resolvers/analytics.resolver";
import { resolveOccurrenceTimeTracking } from "@cadence/core/resolvers/time-tracking.resolver";
import { normalizeOccurrenceStatus } from "@cadence/core/services/occurrence.service";
import { notDoneReasonOf } from "@cadence/core/resolvers/status.resolver";
import { TIMELINE_MAX_FUTURE_DAYS } from "@cadence/core/resolvers/timeline.resolver";
import { DEFAULT_TIMEZONE } from "@cadence/core/types/recurrence";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import type { BehaviorWithCategory } from "@/lib/db/behaviors.repo";
import { getOccurrenceById } from "@/lib/db/occurrences.repo";
import { listOccurrenceStatusEventsByOccurrenceIds } from "@/lib/db/occurrenceStatusEvents.repo";
import { listTimeSessionsForOccurrence } from "@/lib/db/timeSessions.repo";
import { listExternalReferences } from "@/lib/db/integration.repo";
import { readIntegrationCategories, readIntegrationDayNote, readIntegrationOccurrences } from "@/lib/db/integration-read.repo";
import { getBehaviorReadDataForUser } from "./behavior.service";
import { ensureUserOccurrencesFresh } from "./occurrence.service";
import { readOccurrenceSyncState } from "./occurrence-sync-state.service";
import {
  integrationInstant, occurrenceParent, serializeIntegrationBehavior, serializeIntegrationOccurrence,
  serializeIntegrationParentGroup, subBehaviorsOf,
} from "./integration-read-serialization";
import type { Occurrence } from "@/lib/types/database";
import { integrationContractOptions } from "./integration-contract-options";
import { listAllDayNotes, listDayNotesInRange } from "@/lib/db/dayNotes.repo";
import { listDayNotes } from "@cadence/core/services/day-note.service";
import { dayNotesByDate } from "@cadence/core/resolvers/day-note.resolver";
import {
  activePeriods, periodCoveredDates, periodsByDate, splitByPeriods, type PeriodRecord,
} from "@cadence/core/resolvers/period.resolver";
import { getPeriod } from "@/lib/db/periods.repo";
import { listOpportunityPoolBehaviors } from "@cadence/core/services/opportunity-pool";
import { listPeriodsForUser } from "./period.service";

export class IntegrationReadError extends Error {
  readonly error: IntegrationError;
  constructor(code: IntegrationErrorCode, message: string, options?: IntegrationErrorOptions) {
    super(message);
    this.error = createIntegrationError(code, message, options);
  }
}

async function readAccount(context: IntegrationContext, maintain = false) {
  const { behaviors, profileTimezone } = await getBehaviorReadDataForUser(context.supabase, context.userId);
  const timezone = profileTimezone ?? DEFAULT_TIMEZONE;
  const now = Temporal.Instant.from(context.now.toISOString());
  const local = now.toZonedDateTimeISO(timezone);
  let generatedThrough: string | null = null;
  if (maintain) {
    await ensureUserOccurrencesFresh(context.supabase, context.userId, {
      behaviors, timezone, now, horizonDays: TIMELINE_MAX_FUTURE_DAYS,
      planReminderDeliveries: false,
    });
    // A concurrent configuration change may fence sync completion. Never claim stale coverage.
    const state = await readOccurrenceSyncState(context.supabase, context.userId);
    if (state && !state.stale && state.timezone === timezone && state.last_synced_local_date === local.toPlainDate().toString()) {
      generatedThrough = state.synced_through_local_date;
    }
  }
  return {
    behaviors, timezone, now, today: local.toPlainDate().toString(),
    localTime: local.toPlainTime().toString({ smallestUnit: "minute" }),
    freshness: { as_of: now.toString(), occurrences_generated_through: generatedThrough },
  };
}

type Account = Awaited<ReturnType<typeof readAccount>>;
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("base64url");
const changedSince = (updatedAt: string, since?: string) => !since || Temporal.Instant.compare(Temporal.Instant.from(updatedAt), Temporal.Instant.from(since)) >= 0;
const occurrenceKey = (row: Occurrence) => `${row.local_date}/${Temporal.Instant.from(row.scheduled_for).toString({ fractionalSecondDigits: 9 })}/${row.id}`;

function page<T>(context: IntegrationContext, rows: T[], input: { cursor?: string; page_size?: number }, binding: unknown, key: (row: T) => string,
  /** How many of the remaining rows, in order, this page takes. Defaults to the page size. */
  take?: (remaining: T[]) => number) {
  const scope = digest([context.userId, context.actor.clientId, binding]);
  let after = "";
  if (input.cursor) {
    try {
      const parsed: unknown = JSON.parse(Buffer.from(input.cursor, "base64url").toString("utf8"));
      if (!Array.isArray(parsed) || parsed.length !== 2 || parsed[0] !== scope || typeof parsed[1] !== "string") throw new Error();
      after = parsed[1];
    } catch {
      throw new IntegrationReadError("invalid_input", "The cursor does not match this account or query. Start a new first page.");
    }
  }
  const sorted = rows.map((row) => ({ row, key: key(row) })).sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  const remaining = sorted.filter((entry) => entry.key > after);
  const selected = remaining.slice(0, take ? take(remaining.map((entry) => entry.row)) : input.page_size ?? L.defaultPageSize);
  const last = selected.at(-1);
  return {
    rows: selected.map((entry) => entry.row),
    next_cursor: last && remaining.length > selected.length ? Buffer.from(JSON.stringify([scope, last.key])).toString("base64url") : null,
  };
}

function findBehavior(account: Account, id: string): BehaviorWithCategory {
  const behavior = account.behaviors.find((row) => row.id === id);
  if (!behavior) throw new IntegrationReadError("not_found", "No Behavior with that id exists for this account.");
  return behavior;
}

export function serializeAccountOccurrences(
  account: Pick<Account, "behaviors" | "now" | "timezone">, occurrences: Occurrence[],
) {
  const behaviors = new Map(account.behaviors.map((row) => [row.id, row]));
  return occurrences.map((row) => {
    const behavior = behaviors.get(row.behavior_id);
    if (!behavior) throw new IntegrationReadError("service_unavailable", "Tracking data changed during this read. Retry the request.");
    return serializeIntegrationOccurrence(row, behavior, account.now, account.timezone, occurrenceParent(behavior, behaviors));
  });
}
const serializeOccurrences = serializeAccountOccurrences;

async function behaviorResult(context: IntegrationContext, behavior: BehaviorWithCategory, behaviors: readonly BehaviorWithCategory[]) {
  const refs = await listExternalReferences(context.supabase, { entityType: "behavior", entityIds: [behavior.id] });
  return serializeIntegrationBehavior(behavior, refs.get(behavior.id) ?? null, Temporal.Instant.from(context.now.toISOString()),
    subBehaviorsOf(behavior.id, behaviors));
}

async function occurrenceDetail(context: IntegrationContext, account: Account, id: string): Promise<OccurrenceDetailOutput> {
  const row = await getOccurrenceById(context.supabase, context.userId, id);
  if (!row) throw new IntegrationReadError("not_found", "No Occurrence with that id exists for this account.");
  const [events, sessions] = await Promise.all([
    listOccurrenceStatusEventsByOccurrenceIds(context.supabase, context.userId, [id]),
    listTimeSessionsForOccurrence(context.supabase, { userId: context.userId, occurrenceId: id }),
  ]);
  return {
    ...serializeIntegrationOccurrence(row, findBehavior(account, row.behavior_id), account.now, account.timezone),
    status_history: events.map((event) => ({
      id: event.id, previous_status: event.previous_status === null ? null : normalizeOccurrenceStatus(event.previous_status),
      status: normalizeOccurrenceStatus(event.status),
      semantics: event.status_semantics as OccurrenceDetailOutput["status_history"][number]["semantics"],
      capture_method: event.source_capture_method as OccurrenceDetailOutput["status_history"][number]["capture_method"],
      recorded_at: integrationInstant(event.recorded_at),
      effective_at: event.effective_at === null ? null : integrationInstant(event.effective_at),
      not_done_reason: notDoneReasonOf(event.reason_code),
      local_date: event.local_date, timezone: event.timezone,
    })),
    time_sessions: sessions.map((session) => ({
      id: session.id, started_at: integrationInstant(session.started_at),
      stopped_at: session.stopped_at === null ? null : integrationInstant(session.stopped_at),
      duration_seconds: session.stopped_at === null ? null : Math.floor(resolveOccurrenceTimeTracking([{
        id: session.id, userId: context.userId, occurrenceId: id, behaviorId: row.behavior_id,
        startedAt: session.started_at, stoppedAt: session.stopped_at,
      }]).recordedSeconds),
    })),
  };
}

export async function getIntegrationAccountContext(context: IntegrationContext): Promise<IntegrationOperationOutput<"get_account_context">> {
  const account = await readAccount(context, true);
  const active = embeddedPeriods(activePeriods(
    await listPeriodsForUser(context.supabase, context.userId, { from: account.today, to: account.today }), account.today));
  return {
    account_ref: digest(["cadence-account-v1", context.actor.clientId, context.userId]),
    timezone: account.timezone, today_local_date: account.today, local_time: account.localTime,
    now: account.now.toString(), granted_scopes: context.actor.grantedScopes.filter(isIntegrationScope),
    // 1.9.0 while CADENCE_ALONGSIDE is on (Ticket 364); the output schema follows the same edition.
    contract_version: integrationContractVersion(integrationContractOptions()) as IntegrationOperationOutput<"get_account_context">["contract_version"],
    active_periods: active.periods, more_active_periods: active.more,
    freshness: account.freshness,
  };
}

export async function listIntegrationBehaviors(context: IntegrationContext, input: IntegrationOperationInput<"list_behaviors">): Promise<IntegrationOperationOutput<"list_behaviors">> {
  const account = await readAccount(context);
  const runState = (row: BehaviorWithCategory) => behaviorRunState(runFieldsFromStored(row), account.now).state;
  const inState = (row: BehaviorWithCategory) => {
    const state = input.state ?? "all";
    if (state === "all") return true;
    if (state === "active" || state === "archived") return row.active === (state === "active");
    if (!row.active) return false;
    return state === "running" ? runState(row) === "running" : runState(row) !== "running";
  };
  const opportunityMatches = (row: BehaviorWithCategory) =>
    input.is_opportunity === undefined || (row.is_opportunity === true) === input.is_opportunity;
  const hierarchy = input.hierarchy ?? "all";
  const inHierarchy = (row: BehaviorWithCategory) => {
    const parentId = row.parent_behavior_id ?? null;
    if (input.parent_behavior_id && parentId !== input.parent_behavior_id) return false;
    return hierarchy === "all" || (hierarchy === "top_level" ? parentId === null : parentId !== null);
  };
  const rows = account.behaviors.filter((row) => inState(row) && opportunityMatches(row) && inHierarchy(row) &&
    (!input.category_id || row.category_id === input.category_id) && changedSince(row.updated_at, input.updated_since),
  );
  const selected = page(context, rows, input, ["behaviors", input.state ?? "all", input.category_id, input.updated_since,
    ...(input.is_opportunity === undefined ? [] : [input.is_opportunity]),
    ...(input.parent_behavior_id || hierarchy !== "all" ? [input.parent_behavior_id ?? null, hierarchy] : [])], (row) => row.id);
  const refs = await listExternalReferences(context.supabase, { entityType: "behavior", entityIds: selected.rows.map((row) => row.id) });
  return { behaviors: selected.rows.map((row) => serializeIntegrationBehavior(row, refs.get(row.id) ?? null, account.now,
    subBehaviorsOf(row.id, account.behaviors))), next_cursor: selected.next_cursor };
}

export async function getIntegrationBehavior(context: IntegrationContext, input: IntegrationOperationInput<"get_behavior">): Promise<IntegrationOperationOutput<"get_behavior">> {
  const account = await readAccount(context);
  return { behavior: await behaviorResult(context, findBehavior(account, input.behavior_id), account.behaviors) };
}

export async function listIntegrationCategories(context: IntegrationContext, input: IntegrationOperationInput<"list_categories">): Promise<IntegrationOperationOutput<"list_categories">> {
  const rows = (await readIntegrationCategories(context.supabase, context.userId)).filter((row) => changedSince(row.updated_at, input.updated_since));
  const selected = page(context, rows, input, ["categories", input.updated_since], (row) => `${String(row.sort_order + 2147483648).padStart(10, "0")}/${row.id}`);
  return { categories: selected.rows.map((row) => ({
    id: row.id, name: row.name, description: row.description, sort_order: row.sort_order,
    created_at: integrationInstant(row.created_at), updated_at: integrationInstant(row.updated_at),
  })), next_cursor: selected.next_cursor };
}

async function readTimelineSections(context: IntegrationContext, input: IntegrationOperationInput<"get_timeline">) {
  const account = await readAccount(context, true);
  const start = input.start_local_date ?? account.today;
  const days = input.days ?? 1;
  const end = Temporal.PlainDate.from(start).add({ days: days - 1 }).toString();
  const lookback = Temporal.PlainDate.from(account.today).subtract({ days: L.needsDecisionLookbackDays }).toString();
  const includeNeedsDecision = input.include_needs_decision !== false;
  const [range, backlog, dayNoteRows, periodRows] = await Promise.all([
    readIntegrationOccurrences(context.supabase, context.userId, { startLocalDate: start, endLocalDate: end }),
    includeNeedsDecision ? readIntegrationOccurrences(context.supabase, context.userId, {
      startLocalDate: lookback, endLocalDate: Temporal.PlainDate.from(account.today).subtract({ days: 1 }).toString(),
    }) : Promise.resolve([]),
    listDayNotesInRange(context.supabase, context.userId, { from: start, to: end }),
    listPeriodsForUser(context.supabase, context.userId, { from: start, to: end }),
  ]);
  const dayNotes = dayNotesByDate(dayNoteRows);
  const rows = [...new Map([...range, ...backlog].map((row) => [row.id, row])).values()];
  const timeline = resolvePersistedTimeline({
    behaviors: account.behaviors, occurrences: rows, timeSessions: [], now: account.now,
    timezone: account.timezone, startLocalDate: start, futureDays: days - 1,
  });
  const serialized = new Map(serializeOccurrences(account, rows).map((row) => [row.id, row]));
  const dayPeriods = periodsByDate(periodRows, timeline.daySections.map((day) => day.localDate));
  const needsDays = timeline.needsDecision.daySections.filter((day) => day.localDate >= lookback);
  const page = {
    timezone: account.timezone, today_local_date: account.today,
    days: timeline.daySections.map((day) => {
      const covering = embeddedPeriods(dayPeriods[day.localDate] ?? [], L.maxTimelineDayPeriods);
      return {
        local_date: day.localDate, is_today: day.localDate === account.today,
        day_note: dayNotes[day.localDate] ?? null,
        occurrences: day.occurrences.map((row) => serialized.get(row.id)!),
        parent_groups: day.parentGroups.map(serializeIntegrationParentGroup),
        periods: covering.periods, more_periods: covering.more,
      };
    }), freshness: account.freshness,
  };
  return { account, dayNoteRows, page, needsDays, lookback, serialized };
}

export async function readIntegrationDayTimeline(context: IntegrationContext, date?: string) {
  const { account, dayNoteRows, page, needsDays } = await readTimelineSections(context, { start_local_date: date, days: 1 });
  const unresolvedCount = needsDays.reduce((sum, day) => sum + day.unresolvedOccurrenceCount, 0);
  const note = dayNoteRows.find((row) => row.local_date === page.days[0]?.local_date);
  return {
    ...page, unresolvedCount,
    // A cleared note keeps its row, so it keeps a revision.
    dayNoteRevision: note ? integrationInstant(note.updated_at) : null,
    opportunities: page.days[0]?.is_today ? listOpportunityPoolBehaviors(account.behaviors, account.now) : [],
  };
}

/** The Needs decision days of the Timeline read, oldest first, for the MCP `show_needs_decision` tool (Ticket 434). */
export async function readIntegrationNeedsDecisionTimeline(context: IntegrationContext) {
  const { page, needsDays, lookback, serialized } = await readTimelineSections(context, { days: 1 });
  return {
    timezone: page.timezone, today_local_date: page.today_local_date, lookback_start_local_date: lookback,
    days: needsDays.map((day) => ({
      local_date: day.localDate,
      occurrences: day.occurrences.map((row) => serialized.get(row.id)!),
      parent_groups: day.parentGroups.map(serializeIntegrationParentGroup),
      // The section also keeps earlier items decided today, so the person can change them. They are not outstanding.
      unresolvedCount: day.unresolvedOccurrenceCount,
    })),
    freshness: page.freshness,
  };
}

export async function getIntegrationTimeline(context: IntegrationContext, input: IntegrationOperationInput<"get_timeline">): Promise<IntegrationOperationOutput<"get_timeline">> {
  const { page, needsDays, lookback, serialized } = await readTimelineSections(context, input);
  if (input.include_needs_decision === false) return { ...page, needs_decision: null };
  const needs = needsDays.flatMap((day) => day.occurrences);
  if (needs.length > L.maxNeedsDecisionItems) {
    throw new IntegrationReadError("limit_exceeded", "Needs decision exceeds 100 Occurrences. Set include_needs_decision to false and use list_occurrences with needs_decision_only.");
  }
  return { ...page, needs_decision: {
    occurrences: needs.map((row) => serialized.get(row.id)!), total_count: needs.length, truncated: false,
    lookback_start_local_date: lookback, parent_groups: needsDays.flatMap((day) => day.parentGroups).map(serializeIntegrationParentGroup),
  } };
}

function serializeDayNote(row: { id: string; local_date: string; note: string | null; updated_at: string }) {
  return { id: row.id, local_date: row.local_date, note: row.note,
    revision: integrationInstant(row.updated_at), updated_at: integrationInstant(row.updated_at) };
}

export async function listIntegrationDayNotes(context: IntegrationContext, input: IntegrationOperationInput<"list_day_notes">): Promise<IntegrationOperationOutput<"list_day_notes">> {
  const account = await readAccount(context);
  const rows = await listDayNotes({ listDayNotes: (range) => listDayNotesInRange(context.supabase, context.userId, range) },
    { from: input.start_local_date, to: input.end_local_date });
  return {
    timezone: account.timezone,
    day_notes: rows.filter((row) => row.note !== null).map(serializeDayNote),
  };
}

/** The summary the embedded lists return: no note and no revision. */
function serializePeriodSummary(row: PeriodRecord) {
  return { id: row.id, label: row.label, start_local_date: row.start_on, end_local_date: row.end_on, ongoing: row.end_on === null };
}

/** A full Period. Only `list_periods` returns it from a read; its note never enters `search` or `fetch`. */
function serializePeriod(row: PeriodRecord) {
  return { ...serializePeriodSummary(row), note: row.note,
    revision: integrationInstant(row.updated_at), updated_at: integrationInstant(row.updated_at) };
}

/** The first summaries (20, or 10 on a Timeline day) from Periods already in display order, and whether more exist. */
function embeddedPeriods(rows: readonly PeriodRecord[], limit: number = L.maxEmbeddedPeriods) {
  return { periods: rows.slice(0, limit).map(serializePeriodSummary), more: rows.length > limit };
}

/** Display order as one sortable key: first day, last day with ongoing last, creation time, id. */
const periodKey = (row: PeriodRecord) =>
  `${row.start_on}/${row.end_on ?? "9999-12-31~"}/${Temporal.Instant.from(row.created_at).toString({ fractionalSecondDigits: 9 })}/${row.id}`;

/** Room one `list_periods` page leaves for its Periods, under the 100,000-byte result cap. */
const PERIOD_PAGE_BYTES = 90_000;

/** A page holds at most 40 Periods, and fewer when long notes would pass the result cap. Never less than one. */
function periodPageSize(rows: readonly PeriodRecord[]): number {
  let bytes = 0;
  let count = 0;
  for (const row of rows.slice(0, L.maxPeriodsPerPage)) {
    bytes += Buffer.byteLength(JSON.stringify(serializePeriod(row)), "utf8") + 1;
    if (count > 0 && bytes > PERIOD_PAGE_BYTES) break;
    count += 1;
  }
  return count;
}

export async function listIntegrationPeriods(context: IntegrationContext, input: IntegrationOperationInput<"list_periods">): Promise<IntegrationOperationOutput<"list_periods">> {
  const account = await readAccount(context);
  const rows = await listPeriodsForUser(context.supabase, context.userId, { from: input.start_local_date, to: input.end_local_date });
  const selected = page(context, rows, input, ["periods", input.start_local_date, input.end_local_date], periodKey, periodPageSize);
  return { timezone: account.timezone, today_local_date: account.today,
    periods: selected.rows.map(serializePeriod), next_cursor: selected.next_cursor };
}

export async function listIntegrationOccurrences(context: IntegrationContext, input: IntegrationOperationInput<"list_occurrences">): Promise<IntegrationOperationOutput<"list_occurrences">> {
  const account = await readAccount(context, true);
  const rows = await readIntegrationOccurrences(context.supabase, context.userId, { startLocalDate: input.start_local_date, endLocalDate: input.end_local_date });
  const serialized = new Map(serializeOccurrences(account, rows).map((row) => [row.id, row]));
  const filtered = rows.filter((row) => (!input.behavior_ids || input.behavior_ids.includes(row.behavior_id)) &&
    (!input.statuses || input.statuses.includes(normalizeOccurrenceStatus(row.status))) &&
    (!input.needs_decision_only || serialized.get(row.id)!.needs_decision) && changedSince(row.updated_at, input.updated_since));
  const selected = page(context, filtered, input, ["occurrences", input.start_local_date, input.end_local_date,
    input.behavior_ids?.slice().sort(), input.statuses?.slice().sort(), input.needs_decision_only ?? false,
    input.updated_since, input.needs_decision_only ? account.today : null], occurrenceKey);
  return { timezone: account.timezone, occurrences: selected.rows.map((row) => serialized.get(row.id)!), next_cursor: selected.next_cursor, freshness: account.freshness };
}

export async function getIntegrationOccurrence(context: IntegrationContext, input: IntegrationOperationInput<"get_occurrence">): Promise<IntegrationOperationOutput<"get_occurrence">> {
  return { occurrence: await occurrenceDetail(context, await readAccount(context, true), input.occurrence_id) };
}

export async function getIntegrationAdherenceSummary(context: IntegrationContext, input: IntegrationOperationInput<"get_adherence_summary">): Promise<IntegrationOperationOutput<"get_adherence_summary">> {
  return (await readIntegrationAdherence(context, () => input)).summary;
}

/** The adherence summary of a range that may depend on the account's today. `rangeFor` may refuse by throwing. */
export async function readIntegrationAdherence(
  context: IntegrationContext, rangeFor: (today: string) => IntegrationOperationInput<"get_adherence_summary">,
): Promise<{ today: string; summary: IntegrationOperationOutput<"get_adherence_summary"> }> {
  const account = await readAccount(context, true);
  const input = rangeFor(account.today);
  const stored = await readIntegrationOccurrences(context.supabase, context.userId, { startLocalDate: input.start_local_date, endLocalDate: input.end_local_date });
  const parents = new Map(account.behaviors.map((behavior) => [behavior.id, behavior.parent_behavior_id]));
  const rows = selectLeafOccurrences(stored.map((row) => ({
    behaviorId: row.behavior_id, parentBehaviorId: parents.get(row.behavior_id), localDate: row.local_date,
    status: normalizeOccurrenceStatus(row.status), origin: row.origin === "opportunity" ? "opportunity" as const : "scheduled" as const,
  }))).filter((row) => !input.behavior_ids || input.behavior_ids.includes(row.behaviorId));
  const periodRows = await listPeriodsForUser(context.supabase, context.userId, { from: input.start_local_date, to: input.end_local_date });
  const counts = (occurrences: typeof rows) => {
    const summary = resolveAdherenceCounts({ todayLocalDate: account.today, occurrences });
    return { completed: summary.completedCount, not_completed: summary.notCompletedCount,
      unresolved: summary.unresolvedCount, needs_decision: summary.needsDecisionCount, adherence_rate: summary.rate,
      opportunity_completed_count: summary.opportunityCompletedCount ?? 0 };
  };
  // The same rows and the same counting as `overall`, split by the union of covered dates.
  const split = splitByPeriods(rows, periodCoveredDates(periodRows, input.start_local_date, input.end_local_date));
  const listed = embeddedPeriods(periodRows);
  const periodSplit = periodRows.length === 0 ? null
    : { periods: listed.periods, more_periods: listed.more, inside: counts(split.inside), outside: counts(split.outside) };
  return { today: account.today, summary: {
    start_local_date: input.start_local_date, end_local_date: input.end_local_date,
    timezone: account.timezone, adherence_definition: ADHERENCE_DEFINITION, overall: counts(rows),
    behaviors: account.behaviors.filter((row) => !input.behavior_ids || input.behavior_ids.includes(row.id)).map((behavior) => ({
      behavior_id: behavior.id, behavior_title: behavior.title, state: behavior.active ? "active" : "archived",
      ...counts(rows.filter((row) => row.behaviorId === behavior.id)),
    })),
    period_split: periodSplit,
  } };
}

const behaviorUrl = (id: string) => `https://app.cadence-me.com/behaviors?behavior=${id}`;
const occurrenceUrl = (row: { behavior_id: string; local_date: string }) => `https://app.cadence-me.com/behaviors?behavior=${row.behavior_id}&day=${row.local_date}&range=90`;
const dayNoteUrl = "https://app.cadence-me.com/timeline";
const dayNoteTitle = (localDate: string) => `Day note for ${localDate}`;
const periodUrl = "https://app.cadence-me.com/behaviors";
/** Label and dates only. A Period's note is never part of a search or fetch result. */
const periodTitle = (row: Pick<PeriodRecord, "label" | "start_on" | "end_on">) =>
  `Period: ${row.label} (${row.end_on === null ? `from ${row.start_on}, ongoing` : `${row.start_on} to ${row.end_on}`})`;

export async function searchIntegrationRecords(context: IntegrationContext, input: IntegrationOperationInput<"search">): Promise<IntegrationOperationOutput<"search">> {
  const account = await readAccount(context, true);
  const query = input.query.trim().toLocaleLowerCase("en-US");
  const matches = (text: string | null) => text?.toLocaleLowerCase("en-US").includes(query) ?? false;
  const behaviors = account.behaviors.filter((row) => matches(row.title) || matches(row.description) ||
    serializeIntegrationBehavior(row, null).archive_notes.some((note) => matches(note.note)));
  const [occurrenceRows, dayNoteRows, periodRows] = await Promise.all([
    readIntegrationOccurrences(context.supabase, context.userId),
    listAllDayNotes(context.supabase, context.userId),
    listPeriodsForUser(context.supabase, context.userId),
  ]);
  const occurrences = occurrenceRows.filter((row) => matches(row.note));
  const dayNotes = dayNoteRows.filter((row) => matches(row.note));
  // Label only: a Period note is returned by list_periods and the Period writes, nowhere else.
  const periods = periodRows.filter((row) => matches(row.label));
  if (behaviors.length + occurrences.length + dayNotes.length + periods.length > L.maxSearchResults) throw new IntegrationReadError("limit_exceeded", "More than 20 records match. Use more specific search text.");
  return { results: [
    ...behaviors.map((row) => ({ id: `behavior:${row.id}`, title: row.title, url: behaviorUrl(row.id) })),
    ...occurrences.map((row) => ({ id: `occurrence:${row.id}`, title: `${findBehavior(account, row.behavior_id).title} — ${row.local_date}`, url: occurrenceUrl(row) })),
    ...dayNotes.map((row) => ({ id: `day_note:${row.id}`, title: dayNoteTitle(row.local_date), url: dayNoteUrl })),
    ...periods.map((row) => ({ id: `period:${row.id}`, title: periodTitle(row), url: periodUrl })),
  ].sort((a, b) => a.id.localeCompare(b.id)) };
}

export async function fetchIntegrationRecord(context: IntegrationContext, input: IntegrationOperationInput<"fetch">): Promise<IntegrationOperationOutput<"fetch">> {
  const [kind, id] = input.id.split(":");
  if (kind === "day_note") {
    const row = await readIntegrationDayNote(context.supabase, context.userId, id);
    if (!row || row.note === null) throw new IntegrationReadError("not_found", "No day note with that id exists for this account.");
    const dayNote = serializeDayNote(row);
    return { id: input.id, title: dayNoteTitle(dayNote.local_date), text: JSON.stringify(dayNote, null, 2), url: dayNoteUrl,
      metadata: { kind: "day_note", local_date: dayNote.local_date } };
  }
  if (kind === "period") {
    const row = await getPeriod(context.supabase, context.userId, id);
    if (!row) throw new IntegrationReadError("not_found", "No Period with that id exists for this account.");
    // The fetched text leaves the note out on purpose; `revision` is what update_period and end_period take.
    const period = { ...serializePeriodSummary(row), revision: integrationInstant(row.updated_at), updated_at: integrationInstant(row.updated_at) };
    return { id: input.id, title: periodTitle(row), text: JSON.stringify(period, null, 2), url: periodUrl, metadata: { kind: "period" } };
  }
  const account = await readAccount(context, kind === "occurrence");
  if (kind === "behavior") {
    const behavior = await behaviorResult(context, findBehavior(account, id), account.behaviors);
    return { id: input.id, title: behavior.title, text: JSON.stringify(behavior, null, 2), url: behaviorUrl(id), metadata: { kind, behavior_id: id } };
  }
  const occurrence = await occurrenceDetail(context, account, id);
  return { id: input.id, title: `${occurrence.behavior_title} — ${occurrence.local_date}`, text: JSON.stringify(occurrence, null, 2), url: occurrenceUrl(occurrence),
    metadata: { kind: "occurrence", behavior_id: occurrence.behavior_id, local_date: occurrence.local_date, status: occurrence.status } };
}
