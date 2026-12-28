import { supportedDay } from "./schedule-evidence.resolver";
import { weekdayOf } from "../services/behavior-change-proposal";
import { formatClockTimeLabel } from "../services/schedule";
import {
  SCHEDULE_PAIRING_RULES,
  addLocalDays,
  evaluateBehaviorChangeCandidate,
  scheduleWeekdays,
  weekdaysWithSetTime,
  type BehaviorChange,
  type BehaviorChangeEvidence,
  type BehaviorChangePlan,
  type BehaviorChangeSkipReason,
  type DeclinedBehaviorChange,
  type ProposalSchedule,
} from "../services/behavior-change-proposal";
import { WEEKDAYS, type Weekday } from "../types/recurrence";
import { alongsideMayOverlap, type OverlapPlace } from "./alongside.resolver";
import { compareCodePoints } from "../text-order";

/**
 * Ticket 362 (docs/DECISIONS.md, 2026-11-25, D33, "Pairing the schedule"): when the coach
 * may propose a lasting schedule change that puts an alongside Behavior (the guest) at
 * the set time of another Behavior (the host), for the person to confirm. The proposal is
 * an ordinary base schedule proposal (Advisor Phase 4C): Try for two weeks, Change for
 * good or No, applied only through the person's own Behavior edit.
 *
 * D46: count accepted Daily Brief pairings at the proposed local time only.
 * Same-day completions do not establish a time.
 * Roles: the guest is effectively alongside (`resolveAlongside`) and the host is not.
 * Place: both effective Wheres are known or guessed (not unknown) and compatible under
 * `alongsideMayOverlap`, the same rule as pairing for today.
 *
 * "On the days both are scheduled": both Behaviors' schedules must be daily (every day)
 * or weekly (every week) on chosen weekdays, the only rules whose days are fixed
 * weekdays. The shared days are the weekdays on which both have a time. On every shared
 * day the guest has exactly one time and it is a set time, the host has exactly one set
 * time, and those two times are the same on every shared day. The change then moves the
 * guest's set time to the host's on the shared weekdays only (`buildChangedSchedules`
 * splits a schedule when the guest also occurs on other days, which keep their time).
 * Every N days, every N weeks and monthly schedules, ranges, several times on one day
 * and times that differ by weekday are refused, not guessed.
 *
 * Never proposed for: a step that follows its routine's schedule (either side), an
 * Opportunity Behavior without a schedule (either side), a guest marked "Don't suggest
 * moving this", or a guest longer than its host when both lengths are set. The 30-day
 * cooldown after a No, the schedule-count limit and time collisions are the existing
 * proposal rules (`evaluateBehaviorChangeCandidate`).
 *
 * Pure: no database, environment or clock. `today` is the person's local date.
 */

export { SCHEDULE_PAIRING_RULES };

export type SchedulePairingBehavior = Readonly<{
  id: string;
  title: string;
  active: boolean;
  /** The integration contract's schedule list (`proposalSchedules`). */
  schedules: readonly ProposalSchedule[];
  lengthMinutes: number | null;
  /** The effective alongside value (`resolveAlongside`). */
  alongside: boolean;
  /** The effective Where (`resolveEffectiveWhere`); null when not read. */
  where: OverlapPlace;
  isOpportunity: boolean;
  /** A routine step that follows its routine's schedule. */
  followsParentSchedule: boolean;
  /** "Don't suggest moving this". */
  neverSuggestMove: boolean;
}>;

/** One accepted Daily Brief pairing line. */
export type SchedulePairingYes = Readonly<{ guestBehaviorId: string; hostBehaviorId: string; localDate: string; time: string }>;

export type SchedulePairingEvidenceInput = Readonly<{
  yes: readonly SchedulePairingYes[];
}>;

export const NO_SCHEDULE_PAIRING_EVIDENCE: SchedulePairingEvidenceInput = Object.freeze({ yes: [] });

export type SchedulePairingSkipReason =
  | BehaviorChangeSkipReason
  | "same_behavior"
  | "follows_parent_schedule"
  | "opportunity_without_schedule"
  | "never_move"
  | "guest_not_alongside"
  | "host_alongside"
  | "place_unknown"
  | "place_differs"
  | "host_too_short"
  | "no_shared_days"
  | "guest_time_unclear"
  | "host_time_unclear"
  | "times_differ_by_day"
  | "already_paired";

export type SchedulePairingDecision =
  | Readonly<{ ok: true; plan: BehaviorChangePlan & Readonly<{ evidence: Extract<BehaviorChangeEvidence, { source: "alongside_pairing" }> }> }>
  | Readonly<{ ok: false; reason: SchedulePairingSkipReason }>;

/** Distinct local dates with a Yes per guest and host, in the `windowDays` dates ending today. */
export function pairingYesDays(today: string, yes: readonly SchedulePairingYes[]): ReadonlyMap<string, number> {
  const since = addLocalDays(today, -(SCHEDULE_PAIRING_RULES.windowDays - 1));
  const dates = new Map<string, Set<string>>();
  for (const answer of yes) {
    if (answer.localDate < since || answer.localDate > today || answer.guestBehaviorId === answer.hostBehaviorId) continue;
    const key = pairKey(answer.guestBehaviorId, answer.hostBehaviorId);
    dates.set(key, (dates.get(key) ?? new Set()).add(answer.localDate));
  }
  return new Map([...dates].map(([key, set]) => [key, set.size]));
}

export function schedulePairingEvidence(input: Readonly<{
  today: string;
  guestId: string;
  hostId: string;
  time: string;
  evidence: SchedulePairingEvidenceInput;
}>): Extract<BehaviorChangeEvidence, { source: "alongside_pairing" }> | null {
  const matching = input.evidence.yes.filter(answer => answer.time === input.time);
  const yesDays = pairingYesDays(input.today, matching).get(pairKey(input.guestId, input.hostId)) ?? 0;
  const base = { source: "alongside_pairing" as const, hostBehaviorId: input.hostId, yesDays, windowDays: SCHEDULE_PAIRING_RULES.windowDays };
  if (yesDays >= SCHEDULE_PAIRING_RULES.minYesDays) return { ...base, basis: "brief_yes", signalIds: [] };
  return null;
}

/** Pairings keep their four-date floor and may change only independently supported weekdays. */
export function pairingWeekdays(today: string, yes: readonly SchedulePairingYes[], guestId: string, hostId: string, change: BehaviorChange) {
  const since = addLocalDays(today, 1 - SCHEDULE_PAIRING_RULES.windowDays);
  const dates = new Set(yes.filter(y => y.guestBehaviorId === guestId && y.hostBehaviorId === hostId
    && y.time === change.toTime.slice(0,5) && y.localDate >= since && y.localDate <= today).map(y => y.localDate));
  return change.weekdays.filter(day => supportedDay([...dates].filter(date => weekdayOf(date) === day).length, 4));
}

/** The decision for one guest and host. */
export function evaluateSchedulePairing(input: Readonly<{
  today: string;
  guest: SchedulePairingBehavior;
  host: SchedulePairingBehavior;
  evidence: SchedulePairingEvidenceInput;
  declined: readonly DeclinedBehaviorChange[];
}>): SchedulePairingDecision {
  const { guest, host } = input;
  if (guest.id === host.id) return { ok: false, reason: "same_behavior" };
  if (!guest.active || !host.active) return { ok: false, reason: "inactive_behavior" };
  if (guest.followsParentSchedule || host.followsParentSchedule) return { ok: false, reason: "follows_parent_schedule" };
  if ((guest.isOpportunity && guest.schedules.length === 0) || (host.isOpportunity && host.schedules.length === 0)) {
    return { ok: false, reason: "opportunity_without_schedule" };
  }
  if (guest.neverSuggestMove) return { ok: false, reason: "never_move" };
  if (!guest.alongside) return { ok: false, reason: "guest_not_alongside" };
  if (host.alongside) return { ok: false, reason: "host_alongside" };
  if (!guest.where || guest.where.kind === "unknown" || !host.where || host.where.kind === "unknown") return { ok: false, reason: "place_unknown" };
  if (!alongsideMayOverlap({ where: guest.where }, { kind: "item", where: host.where })) return { ok: false, reason: "place_differs" };
  if (guest.lengthMinutes !== null && host.lengthMinutes !== null && guest.lengthMinutes > host.lengthMinutes) return { ok: false, reason: "host_too_short" };

  const timed = sharedChange(guest.schedules, host.schedules);
  if (!timed.ok) return timed;
  const evidence = schedulePairingEvidence({ today: input.today, guestId: guest.id, hostId: host.id, time: timed.change.toTime, evidence: input.evidence });
  if (!evidence) return { ok: false, reason: "no_evidence" };
  const weekdays = pairingWeekdays(input.today, input.evidence.yes, guest.id, host.id, timed.change);
  if (!weekdays.length) return { ok: false, reason: "no_evidence" };
  const decision = evaluateBehaviorChangeCandidate({
    today: input.today,
    behavior: { id: guest.id, title: guest.title, active: guest.active, schedules: guest.schedules, lengthMinutes: guest.lengthMinutes },
    change: { ...timed.change, weekdays },
    evidence,
    hasOpenProposal: false,
    declined: input.declined,
    reason: schedulePairingReason({ hostTitle: host.title, time: timed.change.toTime, evidence }),
  });
  if (!decision.ok) return decision;
  return { ok: true, plan: { ...decision.plan, evidence } };
}

export type SchedulePairingCandidate = Readonly<{ guestId: string; hostId: string }>;

export type SchedulePairingOutcome = Readonly<{
  guestId: string;
  hostId: string;
  decision: SchedulePairingDecision;
}>;

/** Prefer the most accepted matching time, then stable ids. */
export function planSchedulePairings(input: Readonly<{
  today: string;
  behaviors: readonly SchedulePairingBehavior[];
  evidence: SchedulePairingEvidenceInput;
  declined: readonly DeclinedBehaviorChange[];
}>): SchedulePairingOutcome[] {
  const byId = new Map(input.behaviors.map((behavior) => [behavior.id, behavior]));
  const pairs = new Map<string, SchedulePairingCandidate>();
  for (const [key, days] of pairingYesDays(input.today, input.evidence.yes)) {
    if (days < 1) continue;
    const [guestId, hostId] = key.split("|") as [string, string];
    pairs.set(key, { guestId, hostId });
  }
  const ordered = [...pairs.values()].map(pair => {
    const guest = byId.get(pair.guestId), host = byId.get(pair.hostId);
    const decision: SchedulePairingDecision = guest && host
      ? evaluateSchedulePairing({ today: input.today, guest, host, evidence: input.evidence, declined: input.declined })
      : { ok: false, reason: "inactive_behavior" };
    return { ...pair, decision };
  });
  const days = ({ decision }: SchedulePairingOutcome) => decision.ok ? decision.plan.evidence.yesDays : 0;
  ordered.sort((left, right) => days(right) - days(left)
    || compareCodePoints(left.guestId, right.guestId) || compareCodePoints(left.hostId, right.hostId));

  const planned = new Set<string>();
  const outcomes: SchedulePairingOutcome[] = [];
  for (const pair of ordered) {
    if (planned.has(pair.guestId)) {
      outcomes.push({ ...pair, decision: { ok: false, reason: "open_proposal" } });
      continue;
    }
    if (pair.decision.ok) planned.add(pair.guestId);
    outcomes.push(pair);
  }
  return outcomes;
}

/**
 * Whether the host still has the proposal's new time on every weekday the change covers,
 * so the change still puts the guest at its host's time. Checked when the proposal is
 * shown and again before a Yes applies it.
 */
export function schedulePairingHostHolds(host: Readonly<{ active: boolean; schedules: readonly ProposalSchedule[] }> | null,
  change: Pick<BehaviorChange, "weekdays" | "toTime">): boolean {
  if (!host || !host.active) return false;
  const days = new Set(weekdaysWithSetTime(host.schedules, change.toTime));
  return change.weekdays.every((day) => days.has(day));
}

export function schedulePairingReason(input: Readonly<{
  hostTitle: string;
  time: string;
  evidence: Extract<BehaviorChangeEvidence, { source: "alongside_pairing" }>;
}>): string {
  return `On ${input.evidence.yesDays} of the last ${input.evidence.windowDays} days, you chose to pair this with ${input.hostTitle} at ${formatClockTimeLabel(input.time)}.`;
}

// ------------------------------------------------------------------ helpers

function pairKey(guestId: string, hostId: string): string {
  return `${guestId}|${hostId}`;
}

type Entry = ProposalSchedule["time_entries"][number];

/** Per weekday: every time entry the schedules put there, or null when a schedule is not on fixed weekdays. */
function entriesByWeekday(schedules: readonly ProposalSchedule[]): Map<Weekday, Entry[]> | null {
  const days = new Map<Weekday, Entry[]>();
  for (const schedule of schedules) {
    const weekdays = scheduleWeekdays(schedule);
    if (weekdays === null) return null;
    for (const day of weekdays) days.set(day, [...(days.get(day) ?? []), ...schedule.time_entries]);
  }
  return days;
}

function sharedChange(guestSchedules: readonly ProposalSchedule[], hostSchedules: readonly ProposalSchedule[]):
  Readonly<{ ok: true; change: BehaviorChange }> | Readonly<{ ok: false; reason: SchedulePairingSkipReason }> {
  const guest = entriesByWeekday(guestSchedules), host = entriesByWeekday(hostSchedules);
  if (!guest || !host) return { ok: false, reason: "unsupported_schedule" };
  const shared = WEEKDAYS.filter((day) => (guest.get(day)?.length ?? 0) > 0 && (host.get(day)?.length ?? 0) > 0);
  if (!shared.length) return { ok: false, reason: "no_shared_days" };
  let fromTime: string | null = null, toTime: string | null = null;
  for (const day of shared) {
    const mine = guest.get(day)!, theirs = host.get(day)!;
    if (mine.length !== 1) return { ok: false, reason: "guest_time_unclear" };
    if (mine[0]!.kind !== "exact") return { ok: false, reason: "range_time" };
    if (theirs.length !== 1 || theirs[0]!.kind !== "exact") return { ok: false, reason: "host_time_unclear" };
    const from = startOf(mine[0]!), to = startOf(theirs[0]!);
    if ((fromTime !== null && from !== fromTime) || (toTime !== null && to !== toTime)) return { ok: false, reason: "times_differ_by_day" };
    fromTime = from;
    toTime = to;
  }
  if (fromTime === toTime) return { ok: false, reason: "already_paired" };
  return { ok: true, change: { weekdays: shared, fromTime: fromTime!, toTime: toTime! } };
}

function startOf(entry: Entry): string {
  return "start_time" in entry ? entry.start_time.slice(0, 5) : "";
}
