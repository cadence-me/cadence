export interface InteractionControl {
  /** "button[onClick]", "input", "ActionLink[onClick]", "self.addEventListener[notificationclick]". */
  label: string;
  /** Ids named by data-interaction on the control itself; [] when none. */
  ids: string[];
}
export interface ScannedFile {
  path: string;
  controls: InteractionControl[];
}
export interface SourceExclusion {
  path?: unknown;
  reason?: unknown;
  [key: string]: unknown;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- registry entries are checked at run time
type Interaction = any;

export const LOCK_PATH: string;
export const LOCK_HEADER: string;
export const SOURCE_ROOTS: string[];
export const SOURCE_EXTENSIONS: RegExp;
export const COUNTED_TAGS: string[];
export const COUNTED_HANDLERS: string[];
export const ID_ATTRIBUTE: string;
export const INTERACTION_ID: RegExp;
export function legacyMarkerMatches(content: string): string[];
export function markersInLabel(label: string): number;
export function markerTotal(labels: string[]): number;
export function scanSource(file: string, content: string): { controls: InteractionControl[]; problems: string[] };
export function diskReader(root: string): { list(relDir: string): string[]; read(relPath: string): string; isFile(relPath: string): boolean };
export function scanSources(reader: { list(relDir: string): string[]; read(relPath: string): string | null }): { files: ScannedFile[]; problems: string[] };
export function lockLines(files: ScannedFile[]): string[];
export function renderLock(files: ScannedFile[]): string;
export function parseLock(text: string): Map<string, string[]> | null;
export function interactionIdsByFile(interactions: Interaction[]): Map<string, Set<string>>;
export function describeLockDrift(options: {
  lock: Map<string, string[]>;
  files: ScannedFile[];
  interactions: Interaction[];
  exclusions: SourceExclusion[];
  lockPath?: string;
  /** What the message asks for after the review; defaults to running codegen and committing the lock. */
  afterReview?: string;
}): string[];
export function inspectSourceLinks(options: {
  files: ScannedFile[];
  exclusions: SourceExclusion[];
  interactions: Interaction[];
  registryPath?: string;
}): string[];
export function catalogedSourcePaths(files: ScannedFile[], exclusions: SourceExclusion[]): Set<string>;
export function importGraph(reader: { read(relPath: string): string | null; isFile(relPath: string): boolean }): { reach(file: string): Set<string> };
export function inspectDesktopReach(options: {
  interactions: Interaction[];
  files: ScannedFile[];
  exclusions: SourceExclusion[];
  exceptions: unknown[];
  graph: { reach(file: string): Set<string> };
  registryPath?: string;
}): string[];
