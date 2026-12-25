import {
  COACH_SIGNAL_THRESHOLDS,
  coachSignalVersion,
  resolveCoachSignals,
  type CoachSignal,
} from "@cadence/core/resolvers/coach-signals.resolver";
import { periodCoveredDates } from "@cadence/core/resolvers/period.resolver";
import { alongsideEnabled } from "@/lib/services/alongside-flag";
import { readBehaviorPlanningFacts } from "@/lib/services/brief-move-day.service";
import { Temporal } from "@js-temporal/polyfill";

import { finishAgentRun, startAgentRun } from "@/lib/db/agent-runs.repo";
import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import {
  CoachSignalsError,
  createCoachSignalReads,
  recordCoachSignals,
  selectDueCoachAccounts,
  type CoachAnswersSource,
  type CoachSignalReads,
  type DueCoachAccount,
} from "@/lib/db/coach-signals.repo";
import { createAgentClient, type CreateAgentContextOptions } from "@/lib/integrations/agent-caller";

// Advisor plan Phase 3, workstream 3D: coach signals in shadow.
//
// An hourly cron (/api/advisor/coach/signals/process) visits accounts where it is
// early morning local time and that were active in the last seven days. The service
// role only asks the database which accounts are due (`coach_due_accounts`). Each
// visit then runs as the person on the coach agent's token channel: it reads their
// records under RLS, computes signals with no model call
// (packages/core/src/resolvers/coach-signals.resolver.ts) and stores them with
// `coach_record_signals`. Nothing is shown to the person.
//
// Safe to re-run: a visit is one agent_runs row for the account's local day, and
// storing replaces that day's signals. Accounts are taken in user id order, a page
// at a time (cursor), until the run budget is spent; an account left over is picked
// up by the next hourly run, which still falls in its early morning (03:00 to 05:59).
// Results and monitoring carry counts only.

export const COACH_SIGNALS_ENV = "CADENCE_COACH_SIGNALS";
export const COACH_SIGNALS_PAGE_SIZE = 50;
const RUN_BUDGET_MS = 50_000;
const ACCOUNT_CONCURRENCY = 4;

/** On unless the switch is exactly "off". */
export function coachSignalsEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env[COACH_SIGNALS_ENV]?.trim() !== "off";
}

export type { DueCoachAccount };

export type CoachVisitOutcome = Readonly<{ signals: number; answersSource: CoachAnswersSource }>;

export type CoachSignalsJobResult = {
  enabled: boolean;
  pages: number;
  selected: number;
  visited: number;
  skipped: number;
  failed: number;
  signals: number;
};

export type ProcessCoachSignalsOptions = Readonly<{
  env?: Readonly<Record<string, string | undefined>>;
  now?: () => number;
  runBudgetMs?: number;
  pageSize?: number;
  selectDue(input: Readonly<{ after: string | null; limit: number }>): Promise<DueCoachAccount[]>;
  visit(account: DueCoachAccount): Promise<CoachVisitOutcome>;
}>;

export async function processCoachSignals(options: ProcessCoachSignalsOptions): Promise<CoachSignalsJobResult> {
  const total: CoachSignalsJobResult = { enabled: false, pages: 0, selected: 0, visited: 0, skipped: 0, failed: 0, signals: 0 };
  if (!coachSignalsEnabled(options.env)) return total;
  total.enabled = true;
  const clock = options.now ?? Date.now;
  const budgetEndsAt = clock() + (options.runBudgetMs ?? RUN_BUDGET_MS);
  const pageSize = Math.min(Math.max(1, Math.trunc(options.pageSize ?? COACH_SIGNALS_PAGE_SIZE)), 500);
  let after: string | null = null;
  while (clock() < budgetEndsAt) {
    const page = await options.selectDue({ after, limit: pageSize });
    total.pages += 1;
    total.selected += page.length;
    let index = 0;
    const worker = async () => {
      while (index < page.length) {
        const account = page[index++]!;
        if (clock() >= budgetEndsAt) { total.skipped += 1; continue; }
        // A failed account never stops the batch.
        try {
          const outcome = await options.visit(account);
          total.visited += 1;
          total.signals += outcome.signals;
        } catch {
          total.failed += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(ACCOUNT_CONCURRENCY, page.length) }, worker));
    if (page.length < pageSize) break;
    after = page[page.length - 1]!.userId;
  }
  return total;
}

/** Service role: which accounts are due, in user id order after `after`. */
export function hostedDueCoachAccounts(serviceRole: AppSupabaseClient) {
  return (input: Readonly<{ after: string | null; limit: number }>) => selectDueCoachAccounts(serviceRole, input);
}

// ---------------------------------------------------------------------------
// One visit, as the person, on the coach token channel.

/** Ticket 360: the effective alongside value and whether its question is open (`alongsideQuestionOpen`). */
export type AlongsideVisitFacts = Readonly<{ value: boolean; questionOpen: boolean }>;

export type CoachVisitPort = Readonly<{
  startRun(): Promise<Readonly<{ runId: string; localDate: string }>>;
  reads: CoachSignalReads;
  /**
   * Ticket 359: each Behavior's effective alongside value, present only while
   * `CADENCE_ALONGSIDE` is on. With it the visit computes and stores signal version 6.
   */
  alongside?: (behaviorIds: readonly string[], today: string) => Promise<ReadonlyMap<string, boolean | AlongsideVisitFacts>>;
  record(runId: string, signals: readonly CoachSignal[]): Promise<number>;
  finishRun(runId: string, outcome: "success" | "error", errorCode: string | null): Promise<void>;
}>;

export async function visitCoachAccount(port: CoachVisitPort): Promise<CoachVisitOutcome> {
  const run = await port.startRun();
  try {
    const today = run.localDate;
    const T = COACH_SIGNAL_THRESHOLDS;
    const historyStart = addDays(today, -T.historyDays);
    const [behaviors, occurrences, decisions, moves, answers, reminders, sessions, periods, completionDetails] = await Promise.all([
      port.reads.behaviors(),
      // Through today: today's items give the per-weekday move counts and account facts.
      // Every rate still ends yesterday.
      port.reads.occurrences(historyStart, addDays(today, 1)),
      // 28 days: reminder response reads the whole period; late marking keeps its own 14.
      port.reads.decisions(addDays(today, -T.reminderDecisionDays), today),
      port.reads.moves(addDays(today, -T.repeatedMove.weekdayLookbackDays)),
      port.reads.answers(addDays(today, -T.briefAnswers.windowDays)),
      port.reads.reminders(addDays(today, -T.reminderDecisionDays), today),
      // Ticket 387 (D45): read sessions across the full 56-day Occurrence history so the
      // 10 most recent tracked completions align with the Timeline (LEN-01 to LEN-04).
      port.reads.sessions(historyStart, today),
      // Ticket 372: Periods with a day in the Occurrence read window. A port without the
      // read counts none.
      port.reads.periods ? port.reads.periods(historyStart, today) : [],
      port.reads.completionDetails ? port.reads.completionDetails(addDays(today, -T.reminderDecisionDays), today) : null,
    ]);
    // Dates only reach the resolver, so no Period label or note can reach a fact.
    const periodDates = [...periodCoveredDates(periods, historyStart, today)].sort();
    const connectorByOccurrence = new Map<string, string>();
    for (const item of completionDetails?.connectorCompletions ?? []) {
      const prev = connectorByOccurrence.get(item.occurrenceId);
      if (!prev || item.recordedAt > prev) connectorByOccurrence.set(item.occurrenceId, item.recordedAt);
    }
    const annotatedOccurrences = connectorByOccurrence.size > 0
      ? occurrences.map((row) => {
        const connectorAt = row.id ? connectorByOccurrence.get(row.id) : undefined;
        const isConnector = Boolean(connectorAt && row.statusMarkedAt && connectorAt >= row.statusMarkedAt);
        return isConnector ? { ...row, connectorCompleted: true } : row;
      })
      : occurrences;
    // Versions 4 and 6 (flag on): every Behavior carries its effective alongside value.
    const alongside = port.alongside ? await port.alongside(behaviors.map((behavior) => behavior.id), today) : null;
    const read = alongside ? behaviors.map((behavior) => {
      const entry = alongside.get(behavior.id);
      // Ticket 360: a port that reads the question also says whether it is open.
      return typeof entry === "object"
        ? { ...behavior, alongside: entry.value, alongsideQuestionOpen: entry.questionOpen }
        : { ...behavior, alongside: entry === true };
    }) : behaviors;
    const signals = resolveCoachSignals({
      today,
      behaviors: read,
      occurrences: annotatedOccurrences,
      decisions,
      moves,
      answers: answers.rows,
      reminders,
      sessions,
      periodDates,
      ...(completionDetails ? { doneAtEvents: completionDetails.doneAtEvents } : {}),
    });
    const stored = await port.record(run.runId, signals);
    await port.finishRun(run.runId, "success", null);
    return { signals: stored, answersSource: answers.source };
  } catch (error) {
    const code = error instanceof CoachSignalsError ? error.code : "visit_failed";
    await port.finishRun(run.runId, "error", code).catch(() => undefined);
    throw error;
  }
}

export function createHostedCoachVisitPort(userId: string, options: CreateAgentContextOptions = {}): CoachVisitPort {
  const { client } = createAgentClient(userId, "coach", options);
  return createCoachVisitPort(client, userId);
}

export function createCoachVisitPort(client: AppSupabaseClient, userId: string,
  env: Readonly<Record<string, string | undefined>> = process.env): CoachVisitPort {
  const alongside = alongsideEnabled(env);
  // coach-signals-6 while CADENCE_ALONGSIDE is on (Ticket 359); coach-signals-5 otherwise (Ticket 372).
  const version = coachSignalVersion(alongside);
  return {
    async startRun() {
      const run = await startAgentRun(client, { trigger: "scheduled", model: null, promptVersion: version });
      return { runId: run.runId, localDate: run.localDate };
    },
    reads: createCoachSignalReads(client, userId),
    ...(alongside ? { alongside: async (behaviorIds: readonly string[], today: string) => {
      const facts = await readBehaviorPlanningFacts(client, userId, behaviorIds, today, { env });
      return new Map([...facts].map(([id, item]) => [id, { value: item.alongside.value, questionOpen: item.questionOpen === true }]));
    } } : {}),
    record: (runId, signals) => recordCoachSignals(client, { runId, signalVersion: version, signals }),
    async finishRun(runId, outcome, errorCode) {
      await finishAgentRun(client, {
        runId, outcome, errorCode, errorReason: null, inputHash: null, modelCalls: 0,
        inputTokens: null, cachedInputTokens: null, outputTokens: null, reasoningTokens: null,
      });
    },
  };
}

function addDays(localDate: string, days: number): string {
  return Temporal.PlainDate.from(localDate).add({ days }).toString();
}

