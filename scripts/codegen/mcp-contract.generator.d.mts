import type { CodegenGenerator } from "../codegen.mjs";

export const MANIFEST_PATH: string;
export const CONTRACT_DOC_PATH: string;
export const CONTRACT_DOC_BLOCK: string;
export const DEVELOPER_REFERENCE_PATH: string;
export const FIXTURE_DIRECTORY: string;
/** Fixtures write the contract version as this string, so a bump does not edit them. */
export const CONTRACT_VERSION_TOKEN: string;
/** Published contract versions that reorder existing tools on purpose (rule R5). */
export const DELIBERATE_REORDERS: readonly string[];
/** A fixture's JSON with the version token replaced by `version`. */
export function parseFixture(text: string, version: string): unknown;
export function buildManifest(contract: unknown, apps: unknown): unknown;
export const generator: CodegenGenerator;
