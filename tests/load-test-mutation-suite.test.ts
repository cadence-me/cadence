import { Temporal } from "@js-temporal/polyfill";
import { beforeAll, describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let suiteModule: any;

beforeAll(async () => {
  // @ts-expect-error The supervised load command is a plain Node ESM module.
  suiteModule = await import("../scripts/load-test-mutation-suite.mjs");
});

const P95 = "p95 exceeded 2x the calibrated representative mixed warm baseline";
const FIVE_XX = "one or more unexpected 5xx responses were recorded";
const FAILURE_RATE = "unexpected request failures were not below 0.5%";
const LABEL = "calibrated representative mixed warm baseline";
const HEADER = "Timestamp,User Count,Type,Name,Requests/s,Failures/s,Total Request Count,Total Failure Count";
const RAMPS = ["ramp-10", "ramp-25", "ramp-50", "ramp-100"];
const BREAKPOINTS = ["breakpoint-10", "breakpoint-25", "breakpoint-50", "breakpoint-75", "breakpoint-100"];

const plan = (suite: string) => suiteModule.buildMutationSuitePlan(suite);
const names = (suite: string) => plan(suite).stages.map((stage: { name: string }) => stage.name);
const stageGate = (stage: string, failures: string[] = [P95]) => ({
  stage,
  passed: failures.length === 0,
  failures,
});
const outcome = (stage: string, group: string, failures: string[] = [P95]) =>
  suiteModule.evaluateMutationStageOutcome({ result: { stage, group }, gate: stageGate(stage, failures) });
const breakpointOutcome = (group: string, stage: string, failures: string[]) =>
  suiteModule.evaluateBreakpointStageOutcome({ result: { group }, gate: stageGate(stage, failures) });
const executed = (stage: string) => ({
  stage,
  group: stage.split("-")[0],
  users: Number(stage.split("-").pop()),
});
const plateau = (stage: string, plateau_passed = true) => ({ stage, passed: true, plateau_passed });
const terminal = (stage: string) => ({ stage, passed: true, plateau_passed: false, expected_terminal: true });
const latencyBreach = (stage: string) => ({
  stage,
  passed: true,
  plateau_passed: false,
  recorded_ramp_latency_breach: true,
  failures: [],
  performance_failures: [P95],
});
const locustResult = (overrides: Record<string, unknown> = {}, p95 = 101) => ({
  stage: "ramp-10",
  group: "ramp",
  workload: "mixed",
  users: 10,
  metrics: { requests: 100, failure_ratio_percent: 0, latency_ms: { p95 } },
  unexpected_5xx: 0,
  exception_count: 0,
  resources: { breaches: [] },
  duration_seconds: 240,
  achieved_duration_seconds: 240,
  achieved_peak_users: 10,
  locust_exit_code: 0,
  ...overrides,
});
const oneUser = { users: 1, duration_seconds: 180, achieved_duration_seconds: 180, achieved_peak_users: 1 };

describe("Ticket 065 supervised mutation suite", () => {
  it("declares the strict full sequence and one-hour bounded soak", () => {
    const full = plan("full");
    expect(full).toMatchObject({
      suite: "full",
      fixtureMode: "mutation",
      accountCount: 100,
      totalDurationSeconds: 9_120,
      cumulativeRequestCeiling: 4_000_000,
      thinkTimeSeconds: { minimum: 2, maximum: 5 },
    });
    expect(names("full")).toEqual([
      "smoke-1",
      "mixed-calibration-1",
      "mixed-baseline-5",
      "mixed-baseline-10",
      ...RAMPS,
      "spike-baseline-10",
      "spike-hold-100",
      "spike-recovery-10",
      "soak-25",
      ...BREAKPOINTS,
      "timezone-changed-5",
      "contention-1",
      "operator-overlap-10",
    ]);
    const byName = (name: string) => full.stages.find((stage: { name: string }) => stage.name === name);
    expect(byName("mixed-calibration-1")).toMatchObject({
      group: "mixed_calibration",
      profile: "mixed_calibration",
      workload: "mixed",
      users: 1,
      durationSeconds: 180,
      integrityCheckpoint: true,
    });
    expect(byName("soak-25")).toMatchObject({
      users: 25,
      durationSeconds: 3_600,
      integrityCheckpoint: true,
      sessionRenewalStrategy: "password_sign_in",
      renewContentionSessions: false,
    });
    expect(
      full.stages
        .filter((stage: { name: string }) => stage.name !== "soak-25")
        .every(
          (stage: { sessionRenewalStrategy: string }) => stage.sessionRenewalStrategy === "refresh_token",
        ),
    ).toBe(true);
    expect(
      full.stages.filter((stage: { renewContentionSessions: boolean }) => stage.renewContentionSessions),
    ).toEqual([expect.objectContaining({ name: "contention-1" })]);
  });

  it("uses exact mutation, spike, breakpoint, contention, and operator bounds", () => {
    const spike = plan("spike");
    expect(spike.stages.map((stage: { users: number }) => stage.users)).toEqual([1, 10, 100, 10]);
    expect(spike.stages[2]).toMatchObject({ name: "spike-hold-100", spawnRate: 100, durationSeconds: 300 });
    const breakpoint = plan("breakpoint");
    expect(breakpoint.stages.map((stage: { users: number }) => stage.users)).toEqual([
      1, 10, 25, 50, 75, 100,
    ]);
    expect(
      breakpoint.stages.every((stage: { integrityCheckpoint: boolean }) => stage.integrityCheckpoint),
    ).toBe(true);
    expect(plan("contention")).toMatchObject({
      accountCount: 1,
      stages: [{ name: "contention-1", users: 1, workload: "contention" }],
    });
    expect(plan("operator").stages[1]).toMatchObject({ users: 10, operatorOverlap: true, identityOffset: 0 });
  });

  it("leases a disjoint refreshed identity window for changed-timezone traffic", () => {
    const full = plan("full");
    const byName = (name: string) => full.stages.find((stage: { name: string }) => stage.name === name);
    expect(byName("timezone-changed-5")).toMatchObject({ users: 5, identityOffset: 95 });
    expect(byName("operator-overlap-10")).toMatchObject({ users: 10, identityOffset: 0 });
    expect(plan("timezone").stages[0]).toMatchObject({ users: 5, identityOffset: 0 });
  });

  it.each([
    ["baseline", ["mixed-baseline-5", "mixed-baseline-10"], 1_380, 600_000],
    ["ramp", RAMPS, 1_140, 1_000_000],
    ["spike", ["spike-baseline-10", "spike-hold-100", "spike-recovery-10"], 1_080, 800_000],
    ["soak", [...RAMPS, "soak-25"], 4_740, 1_200_000],
    ["breakpoint", BREAKPOINTS, 1_380, 1_200_000],
    ["operator", ["operator-overlap-10"], 480, 400_000],
  ])("prepends calibration to the comparable %s suite", (suite, stages, duration, requestCeiling) => {
    const suitePlan = plan(suite);
    expect(names(suite)).toEqual(["mixed-calibration-1", ...stages]);
    expect(suitePlan.totalDurationSeconds).toBe(duration);
    expect(suitePlan.cumulativeRequestCeiling).toBe(requestCeiling);
    if (suite === "operator") expect(suitePlan.accountCount).toBe(11);
  });

  it.each([
    ["smoke", "smoke-1"],
    ["timezone", "timezone-changed-5"],
    ["contention", "contention-1"],
  ])("does not prepend calibration to the %s suite", (suite, expectedStage) => {
    expect(names(suite)).toEqual([expectedStage]);
    expect(plan(suite).stages).toHaveLength(1);
  });

  it("applies calibration only to comparable mixed stages and uses mutation-specific gate wording", () => {
    const reference = (group: string, workload: string, calibratedMixedP95?: number) =>
      suiteModule.mutationLatencyReferenceForStage({
        stage: { stage: `${group}-stage`, group, workload },
        calibratedMixedP95,
      });
    for (const group of ["mixed_baseline", "ramp", "spike", "soak", "breakpoint", "operator_overlap"]) {
      expect(reference(group, "mixed", 50)).toBe(50);
    }
    for (const [group, workload] of [
      ["smoke", "mixed"],
      ["mixed_calibration", "mixed"],
      ["timezone_changed", "timezone_changed"],
      ["contention", "contention"],
    ]) {
      expect(reference(group, workload)).toBeUndefined();
    }
    expect(() =>
      suiteModule.mutationLatencyReferenceForStage({
        stage: { stage: "ramp-10", group: "ramp", workload: "mixed" },
      }),
    ).toThrow(/calibrated representative mixed warm baseline/);

    expect(
      suiteModule.evaluateMutationLocustStage({ result: locustResult(), calibratedMixedP95: 50 }),
    ).toMatchObject({
      stage: "ramp-10",
      passed: false,
      failures: [P95],
      latency_reference: { role: "applied", stage: "mixed-calibration-1", label: LABEL, p95_ms: 50 },
    });
    expect(
      suiteModule.evaluateMutationLocustStage({
        result: locustResult({ stage: "mixed-calibration-1", group: "mixed_calibration", ...oneUser }, 42),
      }),
    ).toMatchObject({
      passed: true,
      latency_reference: { role: "established", stage: "mixed-calibration-1", label: LABEL, p95_ms: 42 },
    });
    const smokeGate = suiteModule.evaluateMutationLocustStage({
      result: locustResult({ stage: "smoke-1", group: "smoke", ...oneUser }, 1_000),
      calibratedMixedP95: 50,
    });
    expect(smokeGate).toMatchObject({ passed: true, failures: [] });
    expect(smokeGate.latency_reference).toBeUndefined();
  });

  it("keeps calibration out of representative mix evidence and requires it for capacity claims", () => {
    const calibration = {
      stage: "mixed-calibration-1",
      group: "mixed_calibration",
      workload: "mixed",
      users: 1,
      metrics: { latency_ms: { p95: 42 }, requests_per_second: 2 },
    };
    const ramp = {
      stage: "ramp-10",
      group: "ramp",
      workload: "mixed",
      users: 10,
      metrics: { requests_per_second: 8 },
    };
    const ramp100 = { ...ramp, stage: "ramp-100", users: 100, metrics: { requests_per_second: 20 } };
    expect(suiteModule.mutationRepresentativeEvidenceStages([calibration, ramp])).toEqual([ramp]);
    expect(suiteModule.requireMutationCalibrationP95([calibration, ramp])).toBe(42);
    expect(() =>
      suiteModule.buildMutationCapacityEvidence({
        stageResults: [ramp],
        stageGates: [{ stage: "ramp-10", passed: true }],
      }),
    ).toThrow(/capacity evidence requires.*calibrated/i);
    expect(
      suiteModule.buildMutationCapacityEvidence({
        stageResults: [calibration, ramp],
        stageGates: [
          { stage: "mixed-calibration-1", passed: true },
          { stage: "ramp-10", passed: true },
        ],
      }),
    ).toMatchObject({
      highest_sustainable_local_users: 10,
      latency_reference: { stage: "mixed-calibration-1", label: LABEL, p95_ms: 42 },
    });
    expect(
      suiteModule.buildMutationCapacityEvidence({
        stageResults: [calibration, ramp, ramp100],
        stageGates: [
          { stage: "mixed-calibration-1", passed: true },
          plateau("ramp-10"),
          plateau("ramp-100", false),
        ],
      }),
    ).toMatchObject({ highest_sustainable_local_users: 10, stage: "ramp-10" });
  });

  it("treats only a breakpoint performance breach as a bounded terminal result", () => {
    expect(breakpointOutcome("breakpoint", "breakpoint-50", [P95])).toMatchObject({
      gate: {
        passed: true,
        plateau_passed: false,
        expected_terminal: true,
        failures: [],
        performance_failures: [P95],
      },
      stopRemainingBreakpoints: true,
    });
    expect(breakpointOutcome("breakpoint", "breakpoint-50", [P95, FIVE_XX])).toMatchObject({
      gate: { passed: false, plateau_passed: false, expected_terminal: false },
      stopRemainingBreakpoints: false,
    });
    expect(breakpointOutcome("ramp", "ramp-50", [P95])).toMatchObject({
      gate: { passed: false, expected_terminal: false },
      stopRemainingBreakpoints: false,
    });
  });

  it("records a p95-only ramp breach while continuing every declared ramp plateau", () => {
    expect(outcome("ramp-25", "ramp")).toMatchObject({
      gate: {
        passed: true,
        plateau_passed: false,
        expected_terminal: false,
        recorded_ramp_latency_breach: true,
        failures: [],
        performance_failures: [P95],
      },
      stopRemainingRamps: false,
      stopRemainingBreakpoints: false,
    });
    for (const failures of [[P95, FIVE_XX], [FAILURE_RATE]]) {
      expect(outcome("ramp-50", "ramp", failures)).toMatchObject({
        gate: { passed: false, plateau_passed: false, expected_terminal: false },
        stopRemainingRamps: false,
      });
    }
    expect(outcome("spike-baseline-10", "spike", [])).toMatchObject({
      gate: { passed: true },
      stopRemainingRamps: false,
      stopRemainingBreakpoints: false,
    });
    for (const group of [
      "ramp",
      "spike",
      "soak",
      "breakpoint",
      "timezone_changed",
      "contention",
      "operator_overlap",
    ]) {
      expect(suiteModule.mutationStageSkipReason({ stage: { group }, rampTerminated: true })).toBeNull();
    }
  });

  it("keeps an unmatched semantic readback as a stage safety failure", () => {
    const requestName = "INT-TIMELINE-005 POST /timeline server-action";
    const gate = suiteModule.applyMutationStageSemanticEvidenceGate({
      result: {
        metrics: { requests_by_name: [{ method: "POST", name: requestName, requests: 2, failures: 0 }] },
        semantic_verifications: {
          schema_version: "1.0.0",
          successful_submissions: { [requestName]: 2 },
          semantic_verifications: { [requestName]: 1 },
          pending_verifications: { [requestName]: 1 },
        },
      },
      gate: stageGate("ramp-25", []),
    });
    expect(gate).toMatchObject({
      passed: false,
      failures: [
        expect.stringMatching(
          /semantic verification: successful Server Action POSTs lack one-to-one semantic readback/i,
        ),
      ],
      semantic_verification: { passed: false },
    });
    expect(
      suiteModule.evaluateMutationStageOutcome({ result: { stage: "ramp-25", group: "ramp" }, gate }),
    ).toMatchObject({ gate: { passed: false, expected_terminal: false }, stopRemainingRamps: false });
  });

  it("allows a p95-only spike hold breach as expected stress", () => {
    expect(outcome("spike-hold-100", "spike")).toMatchObject({
      gate: {
        passed: true,
        plateau_passed: false,
        expected_stress: true,
        failures: [],
        performance_failures: [P95],
      },
      stopRemainingRamps: false,
      stopRemainingBreakpoints: false,
    });
    expect(outcome("spike-baseline-10", "spike")).toMatchObject({
      gate: { passed: false, expected_stress: false },
    });
  });

  it.each([
    [[P95, FIVE_XX]],
    [[FAILURE_RATE]],
    [["Locust returned a nonzero critical exit code"]],
    [["p95 exceeded a non-reference stress ceiling"]],
  ])("does not treat spike hold failures %j as expected stress", (failures) => {
    expect(outcome("spike-hold-100", "spike", failures)).toMatchObject({
      gate: { passed: false, plateau_passed: false, expected_stress: false },
    });
  });

  it("keeps the spike recovery stage gate distinct from its comparison gate", () => {
    const comparisonGate = suiteModule.evaluateSpikeRecoveryComparison({
      baseline: { failure_ratio_percent: 0, latency_ms: { p95: 100 } },
      recovery: { failure_ratio_percent: 0, latency_ms: { p95: 110 } },
    });
    expect(comparisonGate).toEqual({ stage: "spike-recovery-comparison", passed: true, failures: [] });
    expect(new Set([stageGate("spike-recovery-10", []).stage, comparisonGate.stage])).toHaveLength(2);
  });

  it("fails the distinct spike recovery comparison outside the 10% bounds", () => {
    expect(
      suiteModule.evaluateSpikeRecoveryComparison({
        baseline: { failure_ratio_percent: 0.1, latency_ms: { p95: 100 } },
        recovery: { failure_ratio_percent: 0.12, latency_ms: { p95: 111 } },
      }),
    ).toEqual({
      stage: "spike-recovery-comparison",
      passed: false,
      failures: [
        "recovery p95 exceeded 10% above the pre-ramp 10-user baseline",
        "recovery failure ratio did not return within 10% of the pre-ramp baseline",
      ],
    });
  });

  it("forces ramp-latency, terminal, and expected-stress integrity before continuation and propagates violations", async () => {
    const stageDefinition = { integrityCheckpoint: false };
    const spikeOutcome = outcome("spike-hold-100", "spike");
    for (const [stageOutcome, continuation] of [
      [outcome("ramp-50", "ramp"), "next-ramp-plateau"],
      [spikeOutcome, "recovery"],
    ]) {
      expect(suiteModule.mutationStageRequiresIntegrityCheckpoint({ stageDefinition, stageOutcome })).toBe(
        true,
      );
      const order = ["gate-outcome"];
      await suiteModule.runRequiredMutationIntegrityCheckpoint({
        stageDefinition,
        stageOutcome,
        checkpoint: async () => {
          order.push("integrity-checkpoint");
          return { violations: 0 };
        },
      });
      order.push(continuation);
      expect(order).toEqual(["gate-outcome", "integrity-checkpoint", continuation]);
    }
    const abortOrder: string[] = [];
    await expect(
      suiteModule.runRequiredMutationIntegrityCheckpoint({
        stageDefinition,
        stageOutcome: spikeOutcome,
        checkpoint: async () => {
          abortOrder.push("integrity-checkpoint");
          throw new Error("reminder_count_below_baseline=30");
        },
      }),
    ).rejects.toThrow(/reminder_count_below_baseline=30/);
    expect(abortOrder).toEqual(["integrity-checkpoint"]);
  });

  it("requires complete same-run ramp evidence and a boundary above a later soak", () => {
    const planStages = [...RAMPS, "soak-25"].map((stage) => {
      const { group, users } = executed(stage);
      return { name: stage, group, users };
    });
    const supported = (stageResults: unknown[], stageGates: unknown[]) =>
      suiteModule.assertSoakSupportedByRampEvidence({
        soakStage: { name: "soak-25", users: 25 },
        planStages,
        stageResults,
        stageGates,
      });
    const allRamps = RAMPS.map(executed);
    expect(() =>
      supported([executed("ramp-10"), executed("ramp-25")], [plateau("ramp-10"), latencyBreach("ramp-25")]),
    ).toThrow(/soak-25.*every declared same-run ramp.*ramp-50, ramp-100/i);
    expect(
      supported(allRamps, [
        plateau("ramp-10"),
        plateau("ramp-25"),
        latencyBreach("ramp-50"),
        latencyBreach("ramp-100"),
      ]),
    ).toMatchObject({
      passed: true,
      basis: "recorded_ramp_latency_boundary",
      soak_users: 25,
      supporting_ramp_users: 50,
    });
    expect(() =>
      supported(allRamps, [
        plateau("ramp-10"),
        latencyBreach("ramp-25"),
        plateau("ramp-50"),
        latencyBreach("ramp-100"),
      ]),
    ).toThrow(/soak-25.*strictly below.*ramp-25/i);
    expect(
      supported(
        allRamps,
        RAMPS.map((stage) => plateau(stage)),
      ),
    ).toMatchObject({
      passed: true,
      basis: "passing_ramp_plateau",
      soak_users: 25,
      supporting_ramp_users: 100,
    });
    expect(names("soak")).toEqual(["mixed-calibration-1", ...RAMPS, "soak-25"]);
  });

  it.each([
    {
      results: ["ramp-10", "ramp-25", "soak-25", "breakpoint-25"],
      gates: [plateau("ramp-10"), plateau("ramp-25"), terminal("breakpoint-25")],
      expected: {
        passed: false,
        basis: "performance_terminal",
        soak_users: [25],
        boundary_stage: "breakpoint-25",
        boundary_users: 25,
        failures: [expect.stringMatching(/soak-25.*strictly below.*breakpoint-25/i)],
      },
    },
    {
      results: ["ramp-10", "ramp-25", "soak-25", "breakpoint-50"],
      gates: [plateau("ramp-10"), plateau("ramp-25"), terminal("breakpoint-50")],
      expected: {
        passed: true,
        basis: "performance_terminal",
        boundary_stage: "breakpoint-50",
        boundary_users: 50,
        failures: [],
      },
    },
    {
      results: [...RAMPS, "soak-25"],
      gates: [plateau("ramp-10"), plateau("ramp-25"), latencyBreach("ramp-50"), latencyBreach("ramp-100")],
      expected: {
        passed: true,
        basis: "recorded_ramp_latency_boundary",
        boundary_stage: "ramp-50",
        boundary_users: 50,
        failures: [],
      },
    },
    {
      results: ["ramp-10", "ramp-25", "soak-25"],
      gates: [plateau("ramp-10"), latencyBreach("ramp-25")],
      expected: {
        passed: false,
        basis: "recorded_ramp_latency_boundary",
        boundary_stage: "ramp-25",
        boundary_users: 25,
        failures: expect.arrayContaining([
          expect.stringMatching(/passing same-run ramp plateau at 25 users/i),
          expect.stringMatching(/strictly below.*ramp-25/i),
        ]),
      },
    },
    {
      results: ["ramp-10", "ramp-25", "soak-25", "breakpoint-50"],
      gates: [plateau("ramp-10"), plateau("ramp-25"), plateau("breakpoint-50")],
      expected: {
        passed: true,
        basis: "passing_plateau",
        boundary_stage: "breakpoint-50",
        boundary_users: 50,
        failures: [],
      },
    },
    {
      results: ["ramp-10", "ramp-25", "soak-25"],
      gates: [plateau("ramp-10"), plateau("ramp-25")],
      expected: {
        passed: false,
        basis: "passing_plateau",
        boundary_stage: "ramp-25",
        boundary_users: 25,
        failures: [expect.stringMatching(/no passing executed plateau above 25 users/i)],
      },
    },
    {
      results: ["soak-25"],
      gates: [],
      expected: {
        passed: false,
        basis: "passing_plateau",
        boundary_stage: null,
        boundary_users: null,
        failures: expect.arrayContaining([
          expect.stringMatching(/passing same-run ramp plateau at 25 users/i),
          expect.stringMatching(/no passing executed plateau above 25 users/i),
        ]),
      },
    },
  ])("reconciles completed soak users against $results ($expected.basis)", ({ results, gates, expected }) => {
    expect(
      suiteModule.evaluateCompletedSoakPlateauProvenance({
        stageResults: results.map(executed),
        stageGates: gates,
      }),
    ).toMatchObject(expected);
  });

  it("keeps declared normal weights read dominant", () => {
    const full = plan("full");
    const weights: number[] = Object.values(full.taskWeights);
    expect(weights.reduce((a, b) => a + b, 0)).toBe(100);
    expect(full.readTaskKeys.reduce((total: number, key: string) => total + full.taskWeights[key], 0)).toBe(
      65,
    );
    expect(full.ceilings).toMatchObject({
      maximum_users: 100,
      maximum_profile_runtime_seconds: 3_600,
      maximum_soak_runtime_seconds: 3_900,
      maximum_requests: 200_000,
      maximum_requests_per_second: 60,
    });
  });

  it("derives and enforces a finite selected-suite request ceiling from the per-stage cap", () => {
    expect(plan("smoke").cumulativeRequestCeiling).toBe(200_000);
    expect(
      suiteModule.deriveCumulativeSuiteRequestCeiling({
        stages: [{}, {}, {}],
        ceilings: { maximum_requests: 200_000 },
      }),
    ).toBe(600_000);
    expect(
      suiteModule.summarizeCumulativeRequestUsage({
        stageResults: [{ metrics: { requests: 120 } }, { metrics: { requests: 75 } }],
        operatorRequestCount: 5,
        ceiling: 201,
      }),
    ).toEqual({
      locust_requests: 195,
      operator_requests: 5,
      total_requests: 200,
      ceiling: 201,
      reached: false,
    });
    expect(
      suiteModule.summarizeCumulativeRequestUsage({
        stageResults: [{ metrics: { requests: 195 } }],
        operatorRequestCount: 5,
        ceiling: 200,
      }).reached,
    ).toBe(true);
  });

  it("computes sequential aggregate rates from counts over total achieved duration", () => {
    const byName = (method: string, requests: number, failures: number, requests_per_second: number) => ({
      method,
      name: `${method} ${method === "GET" ? "timeline" : "status"}`,
      requests,
      failures,
      requests_per_second,
    });
    expect(
      suiteModule.aggregateSequentialStageMetrics([
        {
          achieved_duration_seconds: 10,
          metrics: {
            requests: 120,
            requests_per_second: 12,
            requests_by_name: [byName("GET", 100, 1, 10), byName("POST", 20, 0, 2)],
          },
        },
        {
          achieved_duration_seconds: 30,
          metrics: {
            requests: 120,
            requests_per_second: 4,
            requests_by_name: [byName("GET", 60, 0, 2), byName("POST", 60, 2, 2)],
          },
        },
      ]),
    ).toMatchObject({
      achieved_duration_seconds: 40,
      requests: 240,
      requests_per_second: 6,
      requests_by_name: [byName("GET", 160, 1, 4), byName("POST", 80, 2, 2)],
    });
  });

  it("creates exact run IDs and rejects a mutation anchor rollover", () => {
    expect(suiteModule.createMutationLoadRunId(new Date("2026-07-29T12:34:56.000Z"))).toMatch(
      /^20260729t123456z-[a-f0-9]{12}$/,
    );
    const now = Temporal.Instant.from("2026-07-29T16:00:00Z");
    expect(() => suiteModule.assertMutationAnchorDate("2026-07-29", now)).not.toThrow();
    expect(() => suiteModule.assertMutationAnchorDate("2026-07-28", now)).toThrow(
      /crossed the mutation fixture anchor/,
    );
  });

  it("rejects undeclared suites and path-like run IDs before lifecycle work", async () => {
    expect(() => plan("unbounded")).toThrow(/Mutation-load suite/);
    await expect(suiteModule.runMutationSuite({ suite: "smoke", runId: "../../outside" })).rejects.toThrow(
      /CADENCE_LOAD_RUN_ID/,
    );
  });

  it.each([
    [
      "splits cumulative Locust history into independent soak halves",
      [
        "1,25,,Aggregated,1,0,0,0",
        "2,25,,Aggregated,2,0,100,1",
        "3,25,,Aggregated,2,0,220,1",
        "4,25,,Aggregated,2,0,350,2",
      ],
      { requests: 400, failures: 3 },
      { first: { requests: 100, failures: 1 }, second: { requests: 300, failures: 2 } },
    ],
    [
      "retains empty fail-closed history",
      [],
      { requests: 0, failures: 0 },
      { first: { requests: 0, failures: 0 }, second: { requests: 0, failures: 0 } },
    ],
    [
      "retains sparse fail-closed history without masking the stage gate",
      ["1,0,,Aggregated,0,0,0,0"],
      { requests: 25, failures: 1 },
      { first: { requests: 0, failures: 0 }, second: { requests: 25, failures: 1 } },
    ],
  ])("%s", (_name, rows, totals, expected) => {
    expect(suiteModule.summarizeFailureHalves([HEADER, ...rows, ""].join("\n"), totals)).toEqual(expected);
  });

  it.each([
    [
      ["1,25,,Aggregated,1,0,100,1", "2,25,,Aggregated,2,0,220,2"],
      219,
      2,
      /must not regress behind cumulative history/i,
    ],
    [
      ["1,25,,Aggregated,1,0,100,1", "2,25,,Aggregated,2,0,220,2"],
      220,
      1,
      /must not regress behind cumulative history/i,
    ],
    [[], 10, 11, /valid cumulative request counts/i],
  ])(
    "rejects final stats totals behind or invalid for history %j (%i/%i)",
    (rows, requests, failures, error) => {
      expect(() =>
        suiteModule.summarizeFailureHalves([HEADER, ...rows, ""].join("\n"), { requests, failures }),
      ).toThrow(error);
    },
  );

  it("reconciles every processed send while retaining concurrent user cancellations", () => {
    const before = {
      reminderStatuses: { pending: 20, cancelled: 10, sent: 0, failed: 0 },
      operatorReminderStatuses: { pending: 10, processing: 0, cancelled: 0, sent: 0, failed: 0 },
    };
    const after = {
      reminderStatuses: { pending: 4, cancelled: 16, sent: 10, failed: 0 },
      operatorReminderStatuses: { pending: 0, processing: 0, cancelled: 0, sent: 10, failed: 0 },
      integrityChecks: { duplicateDeliveries: 0 },
    };
    expect(suiteModule.finalProviderEvidence(before, after)).toEqual({
      sent: 10,
      failed: 0,
      cancelled: 6,
      processing: 0,
      duplicateKeys: 0,
    });
  });

  it("publishes the synthetic run id while retaining private selectors", () => {
    const needles = new Set<string>();
    suiteModule.collectSessionSecrets(
      {
        run_id: "20260729t120000z-abcdef123456",
        identities: [
          {
            cookies: { session: "private-cookie" },
            selectors: {
              occurrence_id: "11111111-1111-4111-8111-111111111111",
              owner_marker: "cadence-owner-aaaaaaaaaaaaaaaaaaaa",
            },
          },
        ],
      },
      needles,
    );
    expect(needles).not.toContain("20260729t120000z-abcdef123456");
    for (const secret of [
      "private-cookie",
      "11111111-1111-4111-8111-111111111111",
      "cadence-owner-aaaaaaaaaaaaaaaaaaaa",
    ]) {
      expect(needles).toContain(secret);
    }
  });
});
