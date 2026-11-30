import { effectiveStartAt } from "../resolvers/time.resolver";
import { Temporal } from "@js-temporal/polyfill";
import type { BehaviorGraphRecord } from "../behavior-store";
import type { OccurrenceRecord } from "../data-store";
import { resolveAnalytics } from "../resolvers/analytics.resolver";
import type { PeriodDates } from "../resolvers/period.resolver";
import type { AnalyticsOccurrenceInput, AnalyticsTimeSessionInput, AnalyticsView } from "../types/analytics";
import type { OccurrenceStatus } from "../types/database";
import { DEFAULT_TIMEZONE } from "../types/recurrence";
import { formatEffectiveOccurrenceScheduleLabel } from "./schedule";

export type AnalyticsSelection = {
  rangeDays?: number; selectedBehaviorId?: string | null; selectedDayLocalDate?: string | null;
};

export function assembleAnalyticsView(input: AnalyticsSelection & {
  behaviors: BehaviorGraphRecord[]; occurrences: OccurrenceRecord[]; needsDecisionOccurrences: OccurrenceRecord[];
  timeSessions: Array<Parameters<typeof toAnalyticsTimeSessionInput>[0]>; now: Temporal.Instant; timezone: string;
  /** Ticket 369: the account's Periods, for the "Outside periods / In periods" line. */
  periods?: readonly PeriodDates[];
}): AnalyticsView {
  const { occurrences, needsDecisionOccurrences, timeSessions, now, timezone } = input;
  const options = input;
  const behaviorById = new Map(input.behaviors.map((behavior) => [behavior.id, behavior]));
  return resolveAnalytics({
    occurrences: occurrences
      .map((occurrence) => toAnalyticsOccurrenceInput(occurrence, behaviorById))
      .filter((occurrence): occurrence is AnalyticsOccurrenceInput =>
        Boolean(occurrence),
      ),
    needsDecisionOccurrences: needsDecisionOccurrences
      .map((occurrence) => toAnalyticsOccurrenceInput(occurrence, behaviorById))
      .filter((occurrence): occurrence is AnalyticsOccurrenceInput =>
        Boolean(occurrence),
      ),
    timeSessions: timeSessions.map(toAnalyticsTimeSessionInput),
    now,
    timezone,
    rangeDays: options.rangeDays,
    selectedBehaviorId: options.selectedBehaviorId,
    selectedDayLocalDate: options.selectedDayLocalDate,
    periods: input.periods,
  });
}

function toAnalyticsTimeSessionInput(
  session: {
    id: string;
    user_id: string;
    occurrence_id: string;
    behavior_id: string;
    started_at: string;
    stopped_at: string | null;
  },
): AnalyticsTimeSessionInput {
  return {
    id: session.id,
    userId: session.user_id,
    occurrenceId: session.occurrence_id,
    behaviorId: session.behavior_id,
    startedAt: session.started_at,
    stoppedAt: session.stopped_at,
  };
}

function toAnalyticsOccurrenceInput(
  occurrence: OccurrenceRecord,
  behaviorById: Map<string, BehaviorGraphRecord>,
): AnalyticsOccurrenceInput | null {
  const behavior = behaviorById.get(occurrence.behavior_id);

  if (!behavior) {
    return null;
  }

  const timezone = behavior.timezone || DEFAULT_TIMEZONE;
  return {
    id: occurrence.id,
    behaviorId: occurrence.behavior_id,
    behaviorTitle: behavior.title,
    behaviorActive: behavior.active,
    behaviorCreatedAt: behavior.created_at,
    categoryName: behavior.category?.name ?? "No category",
    scheduledFor: effectiveStartAt(occurrence),
    scheduledTimeLabel: formatEffectiveOccurrenceScheduleLabel(occurrence, timezone),
    localDate: occurrence.local_date,
    status: normalizeOccurrenceStatus(occurrence.status),
    note: occurrence.note ?? "",
    timezone,
    origin: occurrence.origin === "opportunity" ? "opportunity" : "scheduled",
    ...(behavior.parent_behavior_id ? {
      parentBehaviorId: behavior.parent_behavior_id,
      parentBehaviorTitle: behaviorById.get(behavior.parent_behavior_id)?.title,
      subBehaviorSortOrder: behavior.sub_behavior_sort_order ?? 0,
    } : {}),
  };
}

function normalizeOccurrenceStatus(value: string): OccurrenceStatus {
  if (value === "unresolved" || value === "completed" || value === "not_completed") {
    return value;
  }

  throw new Error(`Unsupported occurrence status: ${value}.`);
}
