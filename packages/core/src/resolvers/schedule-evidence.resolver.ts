import { Temporal } from "@js-temporal/polyfill";
import { WEEKDAYS, type Weekday } from "../types/recurrence";
import {
  addLocalDays,
  BEHAVIOR_CHANGE_RULES as R,
  weekdayOf,
  type PlannedItemMove,
} from "../services/behavior-change-proposal";
import { formatClockTimeLabel } from "../services/schedule";
import type { CoachSignalSession } from "./coach-signals.resolver";
import { compareCodePoints } from "../text-order";

type Item = Readonly<{
  origin?: string;
  id?: string;
  behaviorId: string;
  localDate: string;
  scheduleKind?: string | null;
  startTime?: string | null;
  status?: string;
  timezone?: string;
  plannedStartAt?: string;
}>;
type Input = Readonly<{
  today: string;
  items: readonly Item[];
  moves: readonly PlannedItemMove[];
  sessions?: readonly CoachSignalSession[];
}>;
type Observation = {
  behaviorId: string;
  date: string;
  weekday: Weekday;
  fromTime: string;
  minute: number | null;
  source: "manual" | "timer" | "unknown";
  excluded?: "duplicate" | "missing" | "invalid_move" | "invalid_time" | "no_completed_timer";
};
export type SchedulePattern = {
  behaviorId: string;
  source: "manual" | "timer";
  supporting: number;
  scheduled: number;
  change: { weekdays: Weekday[]; fromTime: string; toTime: string };
  reason: string;
};

export function supportedDay(count: number, scheduled: number) {
  return count >= R.minSameDirectionMoves && count * 3 >= scheduled * 2;
}

function localMinute(at: string, zone: string, date: string) {
  try {
    const time = Temporal.Instant.from(at).toZonedDateTimeISO(zone);
    return time.toPlainDate().toString() === date ? time.hour * 60 + time.minute : null;
  } catch {
    return null;
  }
}

/** D47. Unknown dates stay in the denominator. Only deliberate moves and first timer starts vote. */
export function resolveScheduleEvidence(input: Input): Observation[] {
  const since = addLocalDays(input.today, -R.windowDays);
  const chains = new Map<string, PlannedItemMove[]>();
  for (const move of input.moves) {
    const chain = chains.get(move.occurrenceId) ?? [];
    chain.push(move);
    chains.set(move.occurrenceId, chain);
  }
  const first = new Map<string, string>();
  for (const session of input.sessions ?? []) {
    const prior = first.get(session.occurrenceId);
    try {
      if (Temporal.Instant.compare(session.stoppedAt, session.startedAt) <= 0) continue;
      if (!prior || Temporal.Instant.compare(session.startedAt, prior) < 0)
        first.set(session.occurrenceId, session.startedAt);
    } catch {
      continue;
    }
  }
  const dates = new Map<string, Observation>();
  for (const item of input.items) {
    const date = item.localDate;
    if (
      item.origin === "opportunity" ||
      item.scheduleKind !== "exact" ||
      !item.startTime ||
      date < since ||
      date >= input.today
    )
      continue;
    const fromTime = item.startTime.slice(0, 5);
    const key = [item.behaviorId, fromTime, date].join("|");
    const duplicate = dates.has(key);
    const row: Observation = {
      behaviorId: item.behaviorId,
      date,
      weekday: weekdayOf(date),
      fromTime,
      minute: null,
      source: "unknown",
    };
    dates.set(key, row);
    if (!item.id || duplicate) {
      row.excluded = duplicate ? "duplicate" : "missing";
      continue;
    }
    const chain = chains.get(item.id)?.sort((a, b) => b.chainPosition - a.chainPosition);
    const last = chain?.[0];
    if (last && chain) {
      row.excluded = "invalid_move";
      if (last.toPlanned || last.kind === "supersede" || chain.length !== last.chainPosition) continue;
      const placement = chain.find((m) => m.kind === "move" && m.toStartAt === last.toStartAt);
      if (placement?.source !== "person") continue;
      row.minute = localMinute(last.toStartAt, last.timezone, date);
      if (row.minute !== null) row.source = "manual";
    } else {
      row.excluded = "no_completed_timer";
      const start = first.get(item.id);
      if (!start || !item.timezone || item.status !== "completed") continue;
      // Historical schedules may have used another zone. Require the current
      // zone to reproduce the stored local schedule before interpreting a start.
      if (item.plannedStartAt) {
        const base = Temporal.PlainTime.from(fromTime);
        if (localMinute(item.plannedStartAt, item.timezone, date) !== base.hour * 60 + base.minute) {
          row.excluded = "invalid_time";
          continue;
        }
      }
      row.minute = localMinute(start, item.timezone, date);
      if (row.minute !== null) row.source = "timer";
    }
    if (row.minute === null) row.excluded = "invalid_time";
    else delete row.excluded;
  }
  return [...dates.values()];
}

function candidate(rows: Observation[]) {
  const { behaviorId, weekday, fromTime } = rows[0]!;
  const base = Temporal.PlainTime.from(fromTime);
  const planned = base.hour * 60 + base.minute;
  const shifted = rows.filter((row) => row.minute !== null && Math.abs(row.minute - planned) >= R.minShiftMinutes);
  const source = shifted[0]?.source;
  if (!source || source === "unknown" || shifted.some((r) => r.source !== source)) return null;
  const earlier = shifted.filter((r) => r.minute! < planned);
  const later = shifted.filter((r) => r.minute! > planned);
  const votes = earlier.length > later.length ? earlier : later;
  if (!supportedDay(votes.length, rows.length)) return null;
  const times = votes.map((r) => r.minute!).sort((a, b) => a - b);
  const median = (times[Math.floor(times.length / 2)]! + times[Math.floor((times.length - 1) / 2)]!) / 2;
  const target = Math.min(1440 - R.roundToMinutes, Math.round(median / R.roundToMinutes) * R.roundToMinutes);
  if (
    Math.abs(target - planned) < R.minShiftMinutes ||
    times.some((t) => Math.abs(t - median) > R.maxTargetSpreadMinutes)
  )
    return null;
  const toTime = Temporal.PlainTime.from({ hour: Math.floor(target / 60), minute: target % 60 }).toString({
    smallestUnit: "minute",
  });
  return {
    behaviorId,
    source,
    supporting: votes.length,
    scheduled: rows.length,
    change: { weekdays: [weekday], fromTime, toTime },
    reason: "",
  } satisfies SchedulePattern;
}

export function schedulePatterns(input: Input): SchedulePattern[] {
  const groups = new Map<string, Observation[]>();
  for (const row of resolveScheduleEvidence(input)) {
    const key = [row.behaviorId, row.fromTime, row.weekday].join("|");
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const combined = new Map<string, SchedulePattern>();
  for (const group of groups.values()) {
    const next = candidate(group);
    if (!next) continue;
    const key = [next.behaviorId, next.source, next.change.fromTime, next.change.toTime].join("|");
    const current = combined.get(key);
    if (!current) combined.set(key, next);
    else {
      current.supporting += next.supporting;
      current.scheduled += next.scheduled;
      current.change.weekdays.push(...next.change.weekdays);
    }
  }
  for (const pattern of combined.values()) {
    pattern.change.weekdays.sort((a, b) => WEEKDAYS.indexOf(a) - WEEKDAYS.indexOf(b));
    const action = pattern.source === "timer" ? "started the timer around" : "moved this to about";
    pattern.reason = `You ${action} ${formatClockTimeLabel(pattern.change.toTime)} on ${pattern.supporting} of ${pattern.scheduled} scheduled dates in the last 28 days.`;
  }
  return [...combined.entries()]
    .sort(([a, x], [b, y]) => y.supporting - x.supporting || compareCodePoints(a, b))
    .map(([, p]) => p);
}
