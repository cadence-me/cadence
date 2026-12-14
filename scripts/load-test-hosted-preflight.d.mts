export const HOSTED_HARD_CEILINGS: Readonly<Record<string, number>>;
export class HostedPreflightError extends Error {}
type Summary = Record<string, unknown>;
export function validateHostedPreflightManifest(manifest: unknown, options?: { now?: Date }): Summary;
export function parseHostedPreflightArgs(args: string[]): { manifestPath: string };
export function readHostedPreflightManifest(file: string, options?: { repositoryRoot?: string }): unknown;
export function runHostedPreflight(args: string[], options?: { now?: Date }): Summary;
