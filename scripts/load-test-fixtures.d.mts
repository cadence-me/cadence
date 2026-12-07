type Options = Record<string, unknown>;
export type FixtureRow = Record<string, unknown>;

export interface LoadAccount extends FixtureRow {
  email: string;
  password: string;
  owner_marker: string;
  forbidden_marker: string;
}

export interface FixturePlan {
  behaviors: FixtureRow[];
  definitionEvents: FixtureRow[];
  schedules: FixtureRow[];
  slots: FixtureRow[];
  occurrences: FixtureRow[];
  reminders: FixtureRow[];
  statusEvents: FixtureRow[];
  syncState: FixtureRow;
  selectors: Record<string, string>;
  expected: {
    counts: Record<string, number>;
    baselineDigests?: Record<string, string>;
    mutationLimits?: Record<string, number>;
  };
}

export interface FixtureIntegrityEvaluation {
  totalViolations: number;
  violations: Record<string, number>;
  checks: Record<string, number>;
  metrics: Record<string, Record<string, unknown>>;
}

export const RUN_ID_PATTERN: RegExp;
export const LOAD_COHORTS: readonly string[];
export class LoadFixtureError extends Error {
  retryable?: boolean;
}
export function validateLoadRunId(value: unknown): string;
export function readLocalSupabaseConfig(env?: Record<string, string>, envFilePath?: string): Options;
export function buildLoadEmail(runId: string, cohort: string, ordinal: number): string;
export function buildAccountAllocation(options?: Options): string[];
export function buildAccountPlan(options: Options): LoadAccount[];
export function classifyRunUser(user: FixtureRow, runId: string): string;
export function evaluateLoadRunOperatorIsolation(options: Options): Options;
export function resolvePrivateRunPaths(
  runId: string,
  runDirectory?: string,
): { directory: string; metadataPath: string; sessionPath: string };
export function resolveAuthPacing(options: Options): Options;
export function buildFixturePlan(options: Options): FixturePlan;
export function refreshLoadRunSessions(options?: Options): Promise<unknown>;
export function markLoadRunOccurrenceSyncStale(options?: Options): Promise<unknown>;
export function buildSessionArtifact(metadata: Options, baseUrl: string): Options;
export function insertAppendOnlyRowsIdempotently(client: unknown, table: string, rows: FixtureRow[]): Promise<void>;
export function evaluateFixtureIntegrity(
  snapshot: Record<string, FixtureRow[]>,
  metadata: Options,
): FixtureIntegrityEvaluation;
export function evaluateTimezoneOccurrencePreservationSnapshot(options: Options): Options;
export function definitionEventHasValidAppendOnlyTimestamps(event: FixtureRow): boolean;
export function shouldFallbackToPasswordSignIn(error: unknown): boolean;
export function validateCleanupConfirmation(options: Options): Options;
export function parseLoadFixtureArgs(argv: string[], env?: Record<string, string>): Options;
export function summarizeLifecycleResult(label: string, summary: Options): string;
