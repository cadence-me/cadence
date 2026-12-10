import type { ScannedFile } from "./lib/interaction-markers.mjs";

export interface InteractionSources {
  scan: { files: ScannedFile[]; problems: string[] };
  graph: { reach(file: string): Set<string> };
}
export interface CheckInteractionsOptions {
  /** The repository root; defaults to process.cwd(). */
  root?: string;
  /** Relative to root, or absolute; defaults to interaction-registry.json. */
  registryPath?: string;
  /** Relative to root, or absolute; defaults to interaction-markers.lock.json. */
  lockPath?: string;
  desktopRelease?: boolean;
  /** Command-line problems, reported first. */
  argumentFailures?: string[];
  /** A scanWorkingTree(root) result to reuse while no source file changes; defaults to a fresh scan. */
  sources?: InteractionSources;
}
export function parseArguments(arguments_: string[], root?: string): Required<Pick<CheckInteractionsOptions, "registryPath" | "lockPath" | "desktopRelease" | "argumentFailures">>;
export function scanWorkingTree(root?: string): InteractionSources;
/** status 0 or 1; output is the exact text the command prints (stdout on 0, stderr on 1). */
export function checkInteractions(options?: CheckInteractionsOptions): { status: 0 | 1; output: string };
