import type { Temporal } from "@js-temporal/polyfill";

type Options = Record<string, unknown>;
type Evidence = Record<string, unknown>;

export interface MutationStage {
  name: string;
  group: string;
  profile: string;
  workload: string;
  users: number;
  spawnRate: number;
  durationSeconds: number;
  integrityCheckpoint: boolean;
  sessionRenewalStrategy: string;
  renewContentionSessions: boolean;
  operatorOverlap?: boolean;
  identityOffset?: number;
}

export interface MutationSuitePlan {
  suite: string;
  fixtureMode: string;
  accountCount: number;
  totalDurationSeconds: number;
  cumulativeRequestCeiling: number;
  stages: MutationStage[];
  taskWeights: Record<string, number>;
  readTaskKeys: string[];
  ceilings: Record<string, number>;
}

export interface MutationStageGate {
  stage: string;
  passed: boolean;
  failures: string[];
  latency_reference?: Evidence;
  [field: string]: unknown;
}

export interface MutationStageOutcome {
  gate: MutationStageGate;
  stopRemainingRamps: boolean;
  stopRemainingBreakpoints: boolean;
}

export function createMutationLoadRunId(now?: Date): string;
export function buildMutationSuitePlan(suite: string): MutationSuitePlan;
export function deriveCumulativeSuiteRequestCeiling(plan: Options): number;
export function summarizeCumulativeRequestUsage(options: Options): Evidence & { reached: boolean };
export function assertMutationAnchorDate(anchorLocalDate: string, now?: Temporal.Instant): void;
export function mutationLatencyReferenceForStage(options: Options): number | undefined;
export function mutationRepresentativeEvidenceStages<T>(stageResults: T[]): T[];
export function requireMutationCalibrationP95(stageResults: unknown[]): number;
export function evaluateMutationLocustStage(options: Options): MutationStageGate;
export function applyMutationStageSemanticEvidenceGate(options: Options): MutationStageGate;
export function evaluateBreakpointStageOutcome(options: Options): MutationStageOutcome;
export function evaluateSpikeRecoveryComparison(options: Options): MutationStageGate;
export function evaluateMutationStageOutcome(options: Options): MutationStageOutcome;
export function mutationStageSkipReason(options: Options): string | null;
export function mutationStageRequiresIntegrityCheckpoint(options: Options): boolean;
export function runRequiredMutationIntegrityCheckpoint(options: Options): Promise<void>;
export function assertSoakSupportedByRampEvidence(options: Options): Evidence;
export function evaluateCompletedSoakPlateauProvenance(options: Options): Evidence;
export function summarizeFailureHalves(
  historyCsv: string,
  finalTotals: { requests: number; failures: number },
): Record<"first" | "second", { requests: number; failures: number }>;
export function collectSessionSecrets(value: unknown, needles: Set<string>, key?: string): void;
export function writeAggregateJson(outputPath: string, value: unknown, replacements?: unknown[]): void;
export function inspectMutationStageArtifacts(options: Options): Evidence;
export function finalProviderEvidence(before: Options, after: Options): Evidence;
export function aggregateSequentialStageMetrics(stageResults: unknown[]): Evidence;
export function buildMutationCapacityEvidence(options: Options): Evidence;
export function stopMutationChildrenForSignal(options: Options): void;
export function runMutationSuite(options?: { suite?: string; runId?: string }): Promise<unknown>;
