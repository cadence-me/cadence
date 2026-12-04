import type ts from "typescript";

export type BoundaryViolation = {
  file: string;
  line: number;
  specifier: string;
  reason: string;
  chain: string[];
};
export type BoundaryResult = {
  violations: BoundaryViolation[];
  staleBaseline: string[];
  files: string[];
  sharedFiles: string[];
};
export type BoundaryHost = {
  fileExists(file: string): boolean;
  readFile(file: string): string | undefined;
  realpath?(file: string): string;
  directoryExists?(directory: string): boolean;
};

export const BASELINE: Map<string, string>;
export const KNOWN_VITE_ALIASES: Set<string>;
export const FIX: string;
export function readModule(fileName: string, text: string): {
  imports: { specifier: string; line: number }[];
  useServer: boolean;
};
export function findBoundaryViolations(input: {
  root: string;
  entries: string[];
  compilerOptions: ts.CompilerOptions;
  host: BoundaryHost;
  baseline?: Map<string, string>;
}): BoundaryResult;
export function formatViolation(violation: BoundaryViolation): string;
export function formatReport(result: BoundaryResult): string;
export function desktopEntries(root: string): string[];
export function unknownViteAliases(configText: string): string[];
export function checkRepository(root: string): BoundaryResult;
