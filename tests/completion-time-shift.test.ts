import { describe, expect, it, vi } from "vitest";

import { resolveBriefingAnalysis } from "@cadence/core/resolvers/briefing-analysis.resolver";
import { matchAdviceCards } from "@cadence/core/resolvers/advice-matcher.resolver";
import {
  COACH_SIGNAL_KINDS,
  resolveCoachSignals,
  type CoachSignalBehavior,
  type CoachSignalDoneAtEvent,
  type CoachSignalOccurrence,
  type ResolveCoachSignalsInput,
} from "@cadence/core/resolvers/coach-signals.resolver";
import { ADVICE_CARDS } from "@cadence/core/services/advice-library";
import {
  changeFromCompletionTimePattern,
  codeReason,
  evaluateBehaviorChangeCandidate,
  summarizeCompletionTimes,
  toProposeBehaviorChangeInput,
  validateProposeBehaviorChangeInput,
  type CompletionTimeDoneAtEvent,
  type CompletionTimeItem,
  type PlannedItemMove,
  type ProposalSchedule,
} from "@cadence/core/services/behavior-change-proposal";
import { briefingTipCategory, describeBriefingFinding } from "@cadence/core/services/briefing-analysis";
import type { AdviceAccountFacts, AdviceSignalInput } from "@cadence/core/types/advice-cards";
import type { BriefingAnalysisSource } from "@cadence/core/types/briefing-analysis";
import { checkTipText, seedTipText, tipItems } from "@/lib/services/advisor-tips-writer";
import { withOffers } from "@/lib/services/advisor-tips-job.service";

const TZ = "America/New_York";
const TODAY = "2026-11-30"; // Monday
const MASK = "11111111-1111-4111-8111-111111111111";
const S1 = "22222222-2222-4222-8222-222222222222";
const E1 = "33333333-3333-4333-8333-333333333333";

const dailyMask: ProposalSchedule[] = [{
  id: S1,
  recurrence: { frequency: "daily", interval: 1 },
  time_entries: [{ id: E1, kind: "exact", start_time: "22:30" }],
}];

function est(localDate: string, hhmm: string): string {
  // November 2026 after DST end (Nov 1): EST is UTC-5.
  return new Date(`${localDate}T${hhmm}:00-05:00`).toISOString();
}

function completedItem(localDate: string, markTime: string, overrides: Partial<CompletionTimeItem> = {}): CompletionTimeItem {
  return {
    occurrenceId: `occ-${localDate}`,
    behaviorId: MASK,
    localDate,
    startTime: "22:30",
    kind: "exact",
    status: "completed",
    completedAt: est(localDate, markTime),
    statusMarkedAt: est(localDate, markTime),
    timezone: TZ,
    ...overrides,
  };
}

function doneAt(localDate: string, doneTime: string, recordedTime = doneTime): CompletionTimeDoneAtEvent {
  return {
    occurrenceId: `occ-${localDate}`,
    effectiveAt: est(localDate, doneTime),
    recordedAt: est(localDate, recordedTime),
  };
}

describe("weighted completion-time patterns and proposals", () => {
  it("qualifies with 3 confirmed done_at early days (weight 1.0 each) and proposes the morning time", () => {
    const dates = ["2026-11-27", "2026-11-28", "2026-11-29"];
    const items = [
      completedItem(dates[0]!, "08:25"),
      completedItem(dates[1]!, "08:30"),
      completedItem(dates[2]!, "08:35"),
    ];
    const events = [
      doneAt(dates[0]!, "08:25"),
      doneAt(dates[1]!, "08:30"),
      doneAt(dates[2]!, "08:35"),
    ];
    const [pattern] = summarizeCompletionTimes({ today: TODAY, items, doneAtEvents: events });
    expect(pattern).toMatchObject({
      behaviorId: MASK,
      fromTime: "22:30",
      confirmedDays: 3,
      unconfirmedEarlyDays: 0,
      totalDays: 3,
      weightedScore: 3,
      basis: "confirmed",
      direction: "earlier",
      medianTargetTime: "08:30",
      targetSpreadMinutes: 5,
    });
    const found = changeFromCompletionTimePattern(pattern!, { schedules: dailyMask });
    expect(found?.change).toEqual({
      weekdays: ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
      fromTime: "22:30",
      toTime: "08:30",
    });
    expect(codeReason(found!.evidence, found!.change)).toBe("You finished it around 8:30 AM on 3 of the last 28 days.");

    const decision = evaluateBehaviorChangeCandidate({
      today: TODAY,
      behavior: { id: MASK, title: "Red light mask", active: true, schedules: dailyMask },
      change: found!.change,
      evidence: found!.evidence,
      hasOpenProposal: false,
      declined: [],
    });
    expect(decision.ok).toBe(true);
    if (!decision.ok) return;
    const wire = toProposeBehaviorChangeInput(decision.plan, TODAY, null);
    expect(validateProposeBehaviorChangeInput(wire).ok).toBe(true);
  });

  it("qualifies with 3 confirmed done_at late days (weight 1.0 each) and moves later", () => {
    const dates = ["2026-11-27", "2026-11-28", "2026-11-29"];
    const items = dates.map((d, i) => completedItem(d, ["13:25", "13:30", "13:35"][i]!, { startTime: "09:00" }));
    const events = dates.map((d, i) => doneAt(d, ["13:25", "13:30", "13:35"][i]!));
    const [pattern] = summarizeCompletionTimes({ today: TODAY, items, doneAtEvents: events });
    expect(pattern).toMatchObject({
      fromTime: "09:00",
      direction: "later",
      basis: "confirmed",
      weightedScore: 3,
      medianTargetTime: "13:30",
    });
    const found = changeFromCompletionTimePattern(pattern!);
    expect(found?.change.toTime).toBe("13:30");
  });

  it("requires 6 unconfirmed early taps (0.5 each) on their own and uses honest marking copy", () => {
    const five = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    const fiveItems = five.map((d) => completedItem(d, "08:30"));
    const [fivePattern] = summarizeCompletionTimes({ today: TODAY, items: fiveItems });
    expect(fivePattern?.weightedScore).toBe(2.5);
    expect(changeFromCompletionTimePattern(fivePattern!)).toBeNull();

    const six = ["2026-11-24", ...five];
    const sixItems = six.map((d, i) => completedItem(d, ["08:15", "08:20", "08:30", "08:35", "08:40", "08:45"][i]!));
    const [sixPattern] = summarizeCompletionTimes({ today: TODAY, items: sixItems });
    expect(sixPattern).toMatchObject({
      confirmedDays: 0,
      unconfirmedEarlyDays: 6,
      totalDays: 6,
      weightedScore: 3,
      basis: "unconfirmed_early",
      direction: "earlier",
      medianTargetTime: "08:33",
    });
    const found = changeFromCompletionTimePattern(sixPattern!, { schedules: dailyMask });
    expect(found?.change.toTime).toBe("08:30");
    expect(codeReason(found!.evidence, found!.change)).toBe("You marked it Completed around 8:30 AM on 6 of the last 28 days.");
  });

  it("combines 2 confirmed + 2 unconfirmed early days (score 3.0) and prefers confirmed times for toTime", () => {
    const items = [
      completedItem("2026-11-26", "08:25"),
      completedItem("2026-11-27", "08:35"),
      completedItem("2026-11-28", "09:10"),
      completedItem("2026-11-29", "09:15"),
    ];
    const events = [
      doneAt("2026-11-26", "08:25"),
      doneAt("2026-11-27", "08:35"),
    ];
    const [pattern] = summarizeCompletionTimes({ today: TODAY, items, doneAtEvents: events });
    expect(pattern).toMatchObject({
      confirmedDays: 2,
      unconfirmedEarlyDays: 2,
      totalDays: 4,
      weightedScore: 3,
      basis: "mixed",
      // Confirmed median is 08:30 (not pulled to 08:53 by the two later unconfirmed morning taps).
      medianTargetTime: "08:30",
      targetSpreadMinutes: 45,
    });
    const found = changeFromCompletionTimePattern(pattern!, { schedules: dailyMask });
    expect(found?.change.toTime).toBe("08:30");
    expect(codeReason(found!.evidence, found!.change)).toBe("You finished or marked it around 8:30 AM on 4 of the last 28 days.");
  });

  it("uses weighted median when 1 confirmed mixes with 4 unconfirmed early days", () => {
    const items = [
      completedItem("2026-11-25", "08:30"),
      completedItem("2026-11-26", "08:40"),
      completedItem("2026-11-27", "08:50"),
      completedItem("2026-11-28", "09:10"),
      completedItem("2026-11-29", "09:20"),
    ];
    const events = [doneAt("2026-11-25", "08:30")];
    const [pattern] = summarizeCompletionTimes({ today: TODAY, items, doneAtEvents: events });
    expect(pattern).toMatchObject({
      confirmedDays: 1,
      unconfirmedEarlyDays: 4,
      weightedScore: 3,
      basis: "mixed",
      // Weights [1.0@8:30, 0.5@8:40, 0.5@8:50, 0.5@9:10, 0.5@9:20] -> half=1.5 lands between 8:40 and 8:50 -> 8:45.
      medianTargetTime: "08:45",
      targetSpreadMinutes: 35,
    });
  });

  it("keeps 3 tightly clustered confirmed days even if one unconfirmed early tap sits far away", () => {
    const items = [
      completedItem("2026-11-26", "08:25"),
      completedItem("2026-11-27", "08:30"),
      completedItem("2026-11-28", "08:35"),
      completedItem("2026-11-29", "14:00"), // stray unconfirmed early tap
    ];
    const events = [
      doneAt("2026-11-26", "08:25"),
      doneAt("2026-11-27", "08:30"),
      doneAt("2026-11-28", "08:35"),
    ];
    const [pattern] = summarizeCompletionTimes({ today: TODAY, items, doneAtEvents: events });
    expect(pattern).toMatchObject({
      basis: "confirmed",
      confirmedDays: 3,
      unconfirmedEarlyDays: 0,
      medianTargetTime: "08:30",
      targetSpreadMinutes: 5,
    });
  });

  it("gives unconfirmed late taps weight 0 and enforces the 60-minute spread guard", () => {
    const lateDates = ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27"];
    const unconfirmedLate = lateDates.map((d) => completedItem(d, "17:00", { startTime: "09:00" }));
    expect(summarizeCompletionTimes({ today: TODAY, items: unconfirmedLate })).toEqual([]);

    // 6 unconfirmed early taps spread > 60 min from median -> rejected by PROP-02 spread guard.
    const spreadDates = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    const scattered = spreadDates.map((d, i) => completedItem(d, ["07:00", "08:00", "09:00", "10:00", "13:00", "15:00"][i]!));
    const [scatteredPattern] = summarizeCompletionTimes({ today: TODAY, items: scattered });
    expect(scatteredPattern!.targetSpreadMinutes).toBeGreaterThan(60);
    expect(changeFromCompletionTimePattern(scatteredPattern!)).toBeNull();
  });

  it("ignores < 60-minute early unconfirmed taps, connector completions, moved items, and stale done_at events", () => {
    const dates = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    // 45 minutes early (< 60) -> ignored.
    expect(summarizeCompletionTimes({ today: TODAY, items: dates.map((d) => completedItem(d, "21:45")) })).toEqual([]);
    // Connector completions -> ignored for unconfirmed early taps.
    expect(summarizeCompletionTimes({ today: TODAY, items: dates.map((d) => completedItem(d, "08:30", { connectorCompleted: true })) })).toEqual([]);
    // Moved occurrences -> excluded from completion-time patterns (owned by summarizeMoves).
    const moves: PlannedItemMove[] = dates.map((d) => ({
      occurrenceId: `occ-${d}`, kind: "move", chainPosition: 1, toPlanned: false, toStartAt: est(d, "08:30"), timezone: TZ,
    }));
    expect(summarizeCompletionTimes({ today: TODAY, items: dates.map((d) => completedItem(d, "08:30")), moves })).toEqual([]);
    // Stale done_at event recorded BEFORE statusMarkedAt (from an earlier unmarked cycle) does not confirm a late mark.
    const staleItems = ["2026-11-27", "2026-11-28", "2026-11-29"].map((d) => completedItem(d, "17:00", { startTime: "09:00" }));
    const staleEvents = ["2026-11-27", "2026-11-28", "2026-11-29"].map((d) => doneAt(d, "14:00", "14:00"));
    expect(summarizeCompletionTimes({ today: TODAY, items: staleItems, doneAtEvents: staleEvents })).toEqual([]);
  });
});

describe("coach signal and advice cards for completion_time_shift", () => {
  const behavior: CoachSignalBehavior = {
    id: MASK, createdAt: "2026-09-01T12:00:00Z", timezone: TZ, active: true,
    hasLength: true, lengthMinutes: 10, hasPlace: true,
  };
  const account: AdviceAccountFacts = {
    account_age_days: 90, active_behaviors: 3, behaviors_with_window: 0, behaviors_with_set_time: 3,
    behaviors_without_length: 0, behaviors_without_place: 0, morning_items: 2, afternoon_items: 0, evening_items: 1,
    max_items_same_hour: 1, behaviors_created_last_14_days: 0,
  };

  function runSignal(occurrences: readonly CoachSignalOccurrence[], doneAtEvents: readonly CoachSignalDoneAtEvent[] = []) {
    const input: ResolveCoachSignalsInput = {
      today: TODAY, behaviors: [behavior], occurrences, decisions: [], moves: [], answers: [], doneAtEvents,
    };
    return resolveCoachSignals(input).filter((signal) => signal.kind === "completion_time_shift");
  }

  it("emits completion_time_shift and matches the confirmed/mixed card with a set_time offer", async () => {
    expect(COACH_SIGNAL_KINDS).toContain("completion_time_shift");
    const dates = ["2026-11-27", "2026-11-28", "2026-11-29"];
    const occurrences: CoachSignalOccurrence[] = dates.map((d) => ({
      id: `occ-${d}`, behaviorId: MASK, localDate: d, status: "completed", scheduleKind: "exact",
      startTime: "22:30:00", completedAt: est(d, "08:30"), statusMarkedAt: est(d, "08:30"),
    }));
    const doneAtEvents: CoachSignalDoneAtEvent[] = dates.map((d) => ({
      occurrenceId: `occ-${d}`, behaviorId: MASK, localDate: d, recordedAt: est(d, "08:30"), effectiveAt: est(d, "08:30"), timezone: TZ,
    }));
    const [signal] = runSignal(occurrences, doneAtEvents);
    expect(signal).toMatchObject({
      kind: "completion_time_shift",
      behaviorId: MASK,
      facts: { basis: "confirmed", direction: "earlier", confirmed_days: 3, weighted_score: 3, median_target_time: "08:30" },
    });

    const inputSignal: AdviceSignalInput = { id: "91", ...signal! };
    const matches = matchAdviceCards({ cards: ADVICE_CARDS, signals: [inputSignal], account, today: TODAY });
    const match = matches.find((m) => m.signal.kind === "completion_time_shift")!;
    expect(match.card.id).toBe("set-it-when-you-actually-do-it");
    expect(match.card.offer).toEqual({ kind: "set_time" });
    const [item] = tipItems([match], new Map([[MASK, "Red light mask"]]));
    const seed = seedTipText(match, item!.behaviorTitle)!;
    expect(seed).toBe("You finished Red light mask around 8:30 AM on 3 days of the last 28.");
    expect(checkTipText(seed, match, item!.behaviorTitle)).toEqual({ ok: true });

    const offersSpy = vi.fn().mockResolvedValue([{ key: "0", proposalId: "prop-1", reason: null }]);
    const [tip] = await withOffers({ offers: offersSpy }, {
      runId: "run-1", localDate: TODAY, matches: [match], cards: ADVICE_CARDS,
      setup: { behaviors: [behavior], occurrences, titles: new Map([[MASK, "Red light mask"]]) },
      tips: [{ text: seed, cardId: match.card.id, cardRevision: match.card.revision, behaviorId: MASK, factIds: match.factIds, factValues: {}, source: "seed" }],
    });
    expect(offersSpy).toHaveBeenCalledWith("run-1", TODAY, [expect.objectContaining({
      kind: "set_time", signalKind: "completion_time_shift", behaviorId: MASK, cardId: "set-it-when-you-actually-do-it",
    })]);
    expect(tip?.proposalId).toBe("prop-1");
  });

  it("matches the honest unconfirmed-early card when evidence is purely unconfirmed early taps", () => {
    const dates = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    const occurrences: CoachSignalOccurrence[] = dates.map((d) => ({
      id: `occ-${d}`, behaviorId: MASK, localDate: d, status: "completed", scheduleKind: "exact",
      startTime: "22:30:00", completedAt: est(d, "08:30"), statusMarkedAt: est(d, "08:30"),
    }));
    const [signal] = runSignal(occurrences, []);
    expect(signal?.facts).toMatchObject({ basis: "unconfirmed_early", unconfirmed_early_days: 6, weighted_score: 3 });

    const matches = matchAdviceCards({ cards: ADVICE_CARDS, signals: [{ id: "92", ...signal! }], account, today: TODAY });
    const match = matches.find((m) => m.signal.kind === "completion_time_shift")!;
    expect(match.card.id).toBe("set-it-where-you-mark-it-early");
    const seed = seedTipText(match, "Red light mask")!;
    expect(seed).toBe("You marked Red light mask Completed around 8:30 AM on 6 days of the last 28.");
    expect(seed).not.toMatch(/finish/i);
    expect(checkTipText(seed, match, "Red light mask")).toEqual({ ok: true });
  });
});

describe("Daily Brief realistic-timing and correction-patterns with done_at events", () => {
  it("prefers confirmed done_at times, drops the marking-time limitation when all confirmed, and skips mark details in correction-patterns", () => {
    const dates = ["2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    const source: BriefingAnalysisSource = {
      version: "1.0",
      observedAt: "2026-11-30T12:00:00Z",
      revision: "rev-1",
      timezone: TZ,
      localDate: TODAY,
      startLocalDate: "2026-09-01",
      lookbackDays: 90,
      completeness: "complete",
      occurrences: dates.map((d, i) => ({
        ref: `occ_${i}`,
        behaviorRef: "beh_mask",
        localDate: d,
        scheduledFor: est(d, "22:30"),
        scheduleKind: "exact",
        startTime: "22:30",
        endTime: null,
        status: "completed",
        statusMarkedAt: est(d, "09:00"),
        completedAt: est(d, "08:30"),
        configurationRef: "cfg_1",
      })),
      statusEvents: {
        state: "available",
        records: dates.flatMap((d, i) => [
          {
            ref: `ev_mark_${i}`, occurrenceRef: `occ_${i}`, previousStatus: "unresolved", status: "completed",
            semantics: "explicit_user_mark" as const, recordedAt: est(d, "09:00"), revisesRef: null,
          },
          {
            ref: `ev_done_${i}`, occurrenceRef: `occ_${i}`, previousStatus: "completed", status: "completed",
            semantics: "explicit_user_correction" as const, recordedAt: est(d, "09:01"),
            effectiveAt: est(d, "08:30"), reasonCode: "done_at", revisesRef: `ev_mark_${i}`,
          },
        ]),
      },
      configurationPeriods: {
        state: "available",
        records: [{
          ref: "cfg_1", behaviorRef: "beh_mask", effectiveAt: "2026-10-01T04:00:00Z", effectiveLocalDate: "2026-10-01",
          startsSchedulePeriod: true, browserReminderEnabled: true, emailReminderEnabled: false,
        }],
      },
      reminders: { state: "not_requested" },
      notes: { state: "not_requested" },
      today: { scheduledCount: 1, scheduledBehaviorRefs: ["beh_mask"], unresolved: [{ ref: "occ_today", behaviorRef: "beh_mask", startTime: "22:30" }] },
    };

    const result = resolveBriefingAnalysis({
      source,
      lanes: ["realistic-timing", "correction-patterns"],
      historyDays: 28,
      behaviorRefs: "all",
      expiresAt: "2026-12-01T00:00:00Z",
    });
    const timing = result.findings.find((f) => f.laneId === "realistic-timing")!;
    expect(timing.proposal.detail).toMatchObject({ direction: "earlier", typicalMarkedTime: "08:30", timingBasis: "confirmed" });
    expect(timing.counts.confirmedSamples).toBe(5);
    expect(timing.limitations).toEqual([]);
    expect(briefingTipCategory(timing)).toBe("pattern");
    expect(describeBriefingFinding(timing, { title: "Red light mask", plain: true }))
      .toBe("Red light mask: usually finished around 8:30 AM for its 10:30 PM time (5 times).");
    // done_at events are mark details, never status corrections.
    expect(result.findings.find((f) => f.laneId === "correction-patterns")).toBeUndefined();
  });
});
