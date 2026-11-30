import type {
  CoachSignalDoneAtEvent,
  CoachSignalReminder,
  CoachSignalSession,
  CoachBriefAnswerKind,
  CoachSignal,
  CoachSignalAnswer,
  CoachSignalDecision,
  CoachSignalMove,
  CoachSignalOccurrence,
  ResolveCoachSignalsInput,
} from "@cadence/core/resolvers/coach-signals.resolver";
import { DONE_AT_REASON_CODE, isConnectorStatusEvent } from "@cadence/core/resolvers/status.resolver";
import type { PeriodDates } from "@cadence/core/resolvers/period.resolver";

import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import type { Json } from "@/lib/db/database.types";

// Advisor plan Phase 3, workstream 3D: database access for coach signals in shadow.
// `selectDueCoachAccounts` runs on the service role and calls only
// `coach_due_accounts`. Everything else runs on the coach agent's client, as the
// person, under RLS. Reads are bounded by date and paged.

const READ_PAGE = 1000;

export class CoachSignalsError extends Error {
  constructor(public readonly code: string) {
    super(`Coach signals failed: ${code}.`);
    this.name = "CoachSignalsError";
  }
}

export type DueCoachAccount = Readonly<{ userId: string; localDate: string }>;

/** Service role: which accounts are due, in user id order after `after`. */
export async function selectDueCoachAccounts(serviceRole: AppSupabaseClient,
  input: Readonly<{ after: string | null; limit: number }>): Promise<DueCoachAccount[]> {
  const { data, error } = await serviceRole.rpc("coach_due_accounts", { p_after: input.after as string, p_limit: input.limit });
  if (error) throw new CoachSignalsError("due_accounts_failed");
  return (data ?? []).map((row) => ({ userId: row.user_id, localDate: row.local_date }));
}

/** Coach token: replaces the run's local day of signals. Returns how many were stored. */
export async function recordCoachSignals(client: AppSupabaseClient, input: Readonly<{
  runId: string; signalVersion: string; signals: readonly CoachSignal[];
}>): Promise<number> {
  const { data, error } = await client.rpc("coach_record_signals", {
    p_run_id: input.runId,
    p_signal_version: input.signalVersion,
    p_signals: input.signals.map((signal) => ({ kind: signal.kind, behavior_id: signal.behaviorId, facts: signal.facts })) as unknown as Json,
  });
  if (error || typeof data !== "number") throw new CoachSignalsError("record_failed");
  return data;
}

export type CoachAnswersSource = "answers" | "proposals";

export type CoachCompletionDetails = Readonly<{
  doneAtEvents: CoachSignalDoneAtEvent[];
  connectorCompletions: ReadonlyArray<Readonly<{ occurrenceId: string; recordedAt: string }>>;
}>;

export type CoachSignalReads = Readonly<{
  behaviors(): Promise<ResolveCoachSignalsInput["behaviors"]>;
  occurrences(since: string, before: string): Promise<CoachSignalOccurrence[]>;
  decisions(since: string, before: string): Promise<CoachSignalDecision[]>;
  moves(since: string): Promise<CoachSignalMove[]>;
  answers(since: string): Promise<Readonly<{ source: CoachAnswersSource; rows: CoachSignalAnswer[] }>>;
  /** Sent reminders for Occurrences dated in [since, before). */
  reminders(since: string, before: string): Promise<CoachSignalReminder[]>;
  /** Stopped timed sessions for Occurrences dated in [since, before). */
  sessions(since: string, before: string): Promise<CoachSignalSession[]>;
  /**
   * Ticket 372: the first and last day of every Period with a day in [from, to], both
   * inclusive. Dates only: the label and the note are never selected. Optional so a
   * port written before Periods still satisfies the type; the visit then counts none.
   */
  periods?(from: string, to: string): Promise<PeriodDates[]>;
  /**
   * Confirmed `done_at` detail events and connector completion events for Occurrences dated
   * in [since, before). Optional so existing test ports remain valid.
   */
  completionDetails?(since: string, before: string): Promise<CoachCompletionDetails>;
}>;

const PROPOSAL_STATUS_ANSWERS: Readonly<Record<string, CoachBriefAnswerKind>> = {
  accepted: "yes",
  declined: "no",
  other_time: "other_time",
  already_done: "already_done",
  undone: "undo",
};

const ANSWER_KINDS: Readonly<Record<string, CoachBriefAnswerKind>> = {
  yes: "yes",
  accept_all: "yes",
  no: "no",
  other_time: "other_time",
  already_done: "already_done",
  undo: "undo",
  undo_all: "undo",
  never_move: "never_move",
};

/** Reads under RLS as the person. Every query is bounded by date and paged. */
export function createCoachSignalReads(client: AppSupabaseClient, userId: string): CoachSignalReads {
  return {
    async behaviors() {
      const { data, error } = await client.from("behaviors")
        .select("id,created_at,timezone,active,archived_at,default_duration_minutes,where_kind,is_opportunity,recurrence_rule,parent_behavior_id,inherit_parent_schedule").eq("user_id", userId);
      if (error) throw new CoachSignalsError("read_behaviors_failed");
      return (data ?? []).map((row) => ({
        id: row.id, createdAt: row.created_at, timezone: row.timezone, active: row.active && row.archived_at === null,
        hasLength: row.default_duration_minutes !== null, lengthMinutes: row.default_duration_minutes,
        hasPlace: row.where_kind !== null,
        isOpportunity: row.is_opportunity === true, hasSchedule: row.recurrence_rule !== null,
        parentBehaviorId: row.parent_behavior_id ?? null, inheritParentSchedule: row.inherit_parent_schedule === true,
      }));
    },
    async occurrences(since, before) {
      const rows = await pages("read_occurrences_failed", (from, to) => client.from("occurrences")
        .select("id,behavior_id,local_date,status,schedule_kind,schedule_start_time,scheduled_for,origin,completed_at,status_marked_at").eq("user_id", userId)
        .gte("local_date", since).lt("local_date", before).order("id").range(from, to));
      return rows.flatMap((row) => isStatus(row.status)
        ? [{
          id: row.id, behaviorId: row.behavior_id, localDate: row.local_date, status: row.status,
          scheduleKind: row.schedule_kind === "range" ? "range" as const : "exact" as const,
          startTime: row.schedule_start_time, plannedStartAt: row.scheduled_for,
          origin: row.origin === "opportunity" ? "opportunity" as const : "scheduled" as const,
          completedAt: row.completed_at ?? null,
          statusMarkedAt: row.status_marked_at ?? null,
        }] : []);
    },
    async decisions(since, before) {
      // First explicit decisions only: a mark from Unresolved, made by the person.
      const rows = await pages("read_decisions_failed", (from, to) => client.from("occurrence_status_events")
        .select("id,occurrence_id,behavior_id,local_date,recorded_at,timezone").eq("user_id", userId)
        .eq("status_semantics", "explicit_user_mark").in("status", ["completed", "not_completed"])
        .or("previous_status.is.null,previous_status.eq.unresolved")
        .gte("local_date", since).lt("local_date", before).order("id").range(from, to));
      return rows.map((row) => ({
        occurrenceId: row.occurrence_id, behaviorId: row.behavior_id, localDate: row.local_date,
        recordedAt: row.recorded_at, timezone: row.timezone,
      }));
    },
    async moves(since) {
      const rows = await pages("read_moves_failed", (from, to) => client.from("occurrence_moves")
        .select("id,occurrence_id,behavior_id,local_date,timezone,kind,chain_position,from_start_at,to_start_at,to_planned,source")
        .eq("user_id", userId).gte("local_date", since).order("id").range(from, to));
      return rows.flatMap((row) => row.kind === "move" || row.kind === "revert" || row.kind === "supersede"
        ? [{
          occurrenceId: row.occurrence_id, behaviorId: row.behavior_id, localDate: row.local_date, timezone: row.timezone,
          kind: row.kind, chainPosition: row.chain_position, fromStartAt: row.from_start_at, toStartAt: row.to_start_at,
          toPlanned: row.to_planned,
          source: row.source,
        }] : []);
    },
    async reminders(since, before) {
      // Joined to the Occurrence for its local date; a reminder belongs to its item's day.
      const rows = await pages("read_reminders_failed", (from, to) => client.from("reminder_deliveries")
        .select("id,occurrence_id,sent_at,occurrences!reminder_deliveries_occurrence_owner_fkey!inner(local_date)").eq("user_id", userId).eq("status", "sent")
        .not("sent_at", "is", null).gte("occurrences.local_date", since).lt("occurrences.local_date", before)
        .order("id").range(from, to));
      return rows.flatMap((row) => row.sent_at ? [{ occurrenceId: row.occurrence_id, sentAt: row.sent_at }] : []);
    },
    async sessions(since, before) {
      const rows = await pages("read_sessions_failed", (from, to) => client.from("occurrence_time_sessions")
        .select("id,occurrence_id,behavior_id,started_at,stopped_at,occurrences!inner(local_date)").eq("user_id", userId)
        .not("stopped_at", "is", null).gte("occurrences.local_date", since).lt("occurrences.local_date", before)
        .order("id").range(from, to));
      return rows.flatMap((row) => row.stopped_at
        ? [{ occurrenceId: row.occurrence_id, behaviorId: row.behavior_id, startedAt: row.started_at, stoppedAt: row.stopped_at }] : []);
    },
    async periods(from, to) {
      // Owner-only select under RLS (migration 20261126130000). Until that migration is
      // on the database the table is missing: the visit then counts no Period days
      // instead of failing, as the answers read does.
      const rows = await pages("read_periods_failed", (start, end) => client.from("periods")
        .select("id,start_on,end_on").eq("user_id", userId)
        .lte("start_on", to).or(`end_on.is.null,end_on.gte.${from}`).order("id").range(start, end), isMissingRelation);
      return (rows ?? []).map((row) => ({ start_on: row.start_on, end_on: row.end_on }));
    },
    async completionDetails(since, before) {
      const rows = await pages("read_completion_details_failed", (from, to) => client.from("occurrence_status_events")
        .select("id,occurrence_id,behavior_id,local_date,status,status_semantics,source_capture_method,recorded_at,effective_at,timezone,reason_code")
        .eq("user_id", userId)
        .eq("status", "completed")
        .or(`reason_code.eq.${DONE_AT_REASON_CODE},status_semantics.eq.system_rule_declared`)
        .gte("local_date", since).lt("local_date", before).order("id").range(from, to));
      const doneAtEvents: CoachSignalDoneAtEvent[] = [];
      const connectorCompletions: Array<{ occurrenceId: string; recordedAt: string }> = [];
      for (const row of rows) {
        if (row.reason_code === DONE_AT_REASON_CODE && row.effective_at) {
          doneAtEvents.push({
            occurrenceId: row.occurrence_id,
            behaviorId: row.behavior_id,
            localDate: row.local_date,
            recordedAt: row.recorded_at,
            effectiveAt: row.effective_at,
            timezone: row.timezone,
          });
        } else if (isConnectorStatusEvent({
          statusSemantics: row.status_semantics,
          sourceCaptureMethod: row.source_capture_method,
          reasonCode: row.reason_code,
        })) {
          connectorCompletions.push({ occurrenceId: row.occurrence_id, recordedAt: row.recorded_at });
        }
      }
      return { doneAtEvents, connectorCompletions };
    },
    async answers(since) {
      // Workstream 3A1 records every answer in move_proposal_answers. Until that table
      // exists, read the answer each proposal ended with.
      const answers = await readAnswerRows(client, userId, since);
      if (answers) return { source: "answers", rows: answers };
      const rows = await pages("read_proposals_failed", (from, to) => client.from("move_proposals")
        .select("id,behavior_id,local_date,status").eq("user_id", userId).eq("source", "daily_brief")
        .gte("local_date", since).order("id").range(from, to));
      return {
        source: "proposals",
        rows: rows.flatMap((row) => {
          const kind = PROPOSAL_STATUS_ANSWERS[row.status];
          return kind ? [{ behaviorId: row.behavior_id, localDate: row.local_date, kind }] : [];
        }),
      };
    },
  };
}

type AnswerRow = { id: string; behavior_id: string; local_date: string; kind: string; outcome: string | null };

/** Null when the answers table is not there yet. Refused answers changed nothing and are left out. */
async function readAnswerRows(client: AppSupabaseClient, userId: string, since: string): Promise<CoachSignalAnswer[] | null> {
  // The table arrives with workstream 3A1, so it is not in the generated types yet.
  const untyped = client as unknown as { from(table: string): ReturnType<AppSupabaseClient["from"]> };
  const rows = await pages<AnswerRow>("read_answers_failed", (from, to) => untyped.from("move_proposal_answers")
    .select("id,behavior_id,local_date,kind,outcome").eq("user_id", userId).gte("local_date", since)
    .order("id").range(from, to) as unknown as PromiseLike<PageResult<AnswerRow>>, isMissingRelation);
  if (rows === null) return null;
  return rows.flatMap((row) => {
    const kind = ANSWER_KINDS[row.kind];
    return kind && row.outcome !== "refused" ? [{ behaviorId: row.behavior_id, localDate: row.local_date, kind }] : [];
  });
}

function isMissingRelation(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "PGRST205" || code === "42P01";
}

type PageResult<Row> = { data: Row[] | null; error: unknown };

async function pages<Row>(code: string, query: (from: number, to: number) => PromiseLike<PageResult<Row>>): Promise<Row[]>;
async function pages<Row>(code: string, query: (from: number, to: number) => PromiseLike<PageResult<Row>>,
  missing: (error: unknown) => boolean): Promise<Row[] | null>;
async function pages<Row>(code: string, query: (from: number, to: number) => PromiseLike<PageResult<Row>>,
  missing?: (error: unknown) => boolean): Promise<Row[] | null> {
  const rows: Row[] = [];
  for (let from = 0; ; from += READ_PAGE) {
    const { data, error } = await query(from, from + READ_PAGE - 1);
    if (error) {
      if (from === 0 && missing?.(error)) return null;
      throw new CoachSignalsError(code);
    }
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < READ_PAGE) return rows;
    if (from >= 50 * READ_PAGE) throw new CoachSignalsError(`${code}_too_many`);
  }
}

function isStatus(value: string): value is CoachSignalOccurrence["status"] {
  return value === "unresolved" || value === "completed" || value === "not_completed";
}
