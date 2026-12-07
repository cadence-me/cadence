import type { Temporal } from "@js-temporal/polyfill";

export interface ReadSuiteStage {
  name: string;
  users: number;
  spawnRate: number;
  durationSeconds: number;
  cohortFilter: string | null;
}

export const LOCUST_REQUEST_FAILURE_EXIT_CODE: number;
export const REQUIRED_READ_REQUEST_NAMES: readonly string[];
export function buildReadSuitePlan(suite: string): {
  accountCount: number;
  heavyCount: number;
  stages: ReadSuiteStage[];
};
export function createLoadRunId(now?: Date): string;
export function assertAnchorDate(anchorLocalDate: string, now?: Temporal.Instant): void;
export function readZipTextForLoadAssertion(buffer: Buffer): string;
export function runReadSuite(options?: { suite?: string; runId?: string }): Promise<unknown>;
export function evaluateTimedRouteCoverage(stageResults: unknown[]): { passed: boolean; failures: string[] };
export function removeUnsafeArtifacts(filePaths: string[], secretNeedles: string[]): void;
