import { describe, expect, it } from "vitest";

import { resolveBriefingAnalysis } from "@cadence/core/resolvers/briefing-analysis.resolver";
import {
  COACH_SIGNAL_KINDS,
  resolveCoachSignals,
  type CoachSignalBehavior,
  type CoachSignalDoneAtEvent,
  type CoachSignalOccurrence,
  type ResolveCoachSignalsInput,
} from "@cadence/core/resolvers/coach-signals.resolver";
import { briefingTipCategory, describeBriefingFinding } from "@cadence/core/services/briefing-analysis";
import type { BriefingAnalysisSource } from "@cadence/core/types/briefing-analysis";
const TZ = "America/New_York";
const TODAY = "2026-11-30"; // Monday
const MASK = "11111111-1111-4111-8111-111111111111";
function est(localDate: string, hhmm: string): string {
  // November 2026 after DST end (Nov 1): EST is UTC-5.
  return new Date(`${localDate}T${hhmm}:00-05:00`).toISOString();
}

describe("coach signal and advice cards for completion_time_shift", () => {
  const behavior: CoachSignalBehavior = {
    id: MASK, createdAt: "2026-09-01T12:00:00Z", timezone: TZ, active: true,
    hasLength: true, lengthMinutes: 10, hasPlace: true,
  };
  function runSignal(occurrences: readonly CoachSignalOccurrence[], doneAtEvents: readonly CoachSignalDoneAtEvent[] = []) {
    const input: ResolveCoachSignalsInput = {
      today: TODAY, behaviors: [behavior], occurrences, decisions: [], moves: [], answers: [], doneAtEvents,
    };
    return resolveCoachSignals(input).filter((signal) => signal.kind === "completion_time_shift");
  }

  it("does not offer a new start based on finish times", async () => {
    expect(COACH_SIGNAL_KINDS).toContain("completion_time_shift");
    const dates = ["2026-11-27", "2026-11-28", "2026-11-29"];
    const occurrences: CoachSignalOccurrence[] = dates.map((d) => ({
      id: `occ-${d}`, behaviorId: MASK, localDate: d, status: "completed", scheduleKind: "exact",
      startTime: "22:30:00", completedAt: est(d, "08:30"), statusMarkedAt: est(d, "08:30"),
    }));
    const doneAtEvents: CoachSignalDoneAtEvent[] = dates.map((d) => ({
      occurrenceId: `occ-${d}`, behaviorId: MASK, localDate: d, recordedAt: est(d, "08:30"), effectiveAt: est(d, "08:30"), timezone: TZ,
    }));
    expect(runSignal(occurrences, doneAtEvents)).toEqual([]);
  });

  it("suppresses set-time offers based on taps", () => {
    const dates = ["2026-11-24", "2026-11-25", "2026-11-26", "2026-11-27", "2026-11-28", "2026-11-29"];
    const occurrences: CoachSignalOccurrence[] = dates.map((d) => ({
      id: `occ-${d}`, behaviorId: MASK, localDate: d, status: "completed", scheduleKind: "exact",
      startTime: "22:30:00", completedAt: est(d, "08:30"), statusMarkedAt: est(d, "08:30"),
    }));
    expect(runSignal(occurrences, [])).toEqual([]);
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
