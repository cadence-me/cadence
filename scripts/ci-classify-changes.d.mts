export const SAFE_ROOT_DOCS: ReadonlySet<string>;
export const DOCS_MARKDOWN_EXCLUDED: ReadonlySet<string>;

export type ClassificationResult = {
  runFull: boolean;
  reason: string;
  changedFiles: string[];
  nonDocsFiles: string[];
};

export function isDocsOnlyPath(filePath: string): boolean;
export function classifyFiles(changedFiles: readonly string[]): ClassificationResult;
export function classifyChanges(options?: {
  eventName?: string;
  baseSha?: string;
  headSha?: string;
  cwd?: string;
}): ClassificationResult;
