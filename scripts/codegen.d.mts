export const GENERATOR_DIRECTORY: string;
export const GENERATOR_SUFFIX: string;

/** Read-only Git access; `ctx.git` is null when the root has no Git data of its own. */
export interface CodegenGit {
  /** Merge base of HEAD and refs/remotes/origin/main, or null. */
  mergeBase(): string | null;
  /** The file's text at a commit, or null when the commit or the file is missing. */
  show(ref: string, relPath: string): string | null;
}

/** What generate(ctx) and verify(ctx) receive. Paths are posix and relative to `root`. */
export interface CodegenContext {
  root: string;
  /** True when this run writes nothing (--check, --list). */
  check: boolean;
  read(relPath: string): string | null;
  exists(relPath: string): boolean;
  /** Every file under a directory, recursive and sorted; [] when it is missing. */
  list(relDir: string): string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a module namespace has no static type here
  loadTs(relEntry: string): Promise<any>;
  readonly git: CodegenGit | null;
}

/** A whole file, or with `block` the lines between two marker lines of a hand-written file. */
export interface CodegenOutput {
  path: string;
  block?: string;
  content: string;
}

export interface CodegenGenerator {
  name: string;
  description: string;
  sources: string[];
  generate(ctx: CodegenContext): { outputs: CodegenOutput[] } | Promise<{ outputs: CodegenOutput[] }>;
  verify?(ctx: CodegenContext): string[] | Promise<string[]>;
  /** Lines printed under a stale output in both modes: what changed and what to review. */
  describeStale?(ctx: CodegenContext, output: CodegenOutput): string[] | Promise<string[]>;
}

export interface CodegenResult {
  exitCode: 0 | 1;
  stdout: string;
  stderr: string;
  /** Generators that ran. */
  generators: number;
  /** Outputs that passed the output policy. */
  outputs: number;
  stale: Array<{ path: string; block: string | null; generator: string; line: string }>;
  failures: string[];
  written: string[];
  plan: Array<{ name: string; outputs: CodegenOutput[]; failures: string[] }>;
}

export function blockMarkers(filePath: string, block: string): { begin: string; end: string } | null;
export function createContext(options: { root: string; check?: boolean; git?: CodegenGit | null }): CodegenContext;
export function discoverGenerators(root: string): Promise<{ generators: CodegenGenerator[]; failures: string[] }>;
export function runCodegen(options: {
  root: string;
  check?: boolean;
  only?: string | null;
  list?: boolean;
  /** Skips discovery; tests pass fake generators here. */
  generators?: CodegenGenerator[];
  /** Replaces the detected Git access; null means "no Git data". */
  git?: CodegenGit | null;
}): Promise<CodegenResult>;
export function parseArguments(argv: string[]): { check: boolean; list: boolean; only: string | null; error?: undefined } | { error: string };
