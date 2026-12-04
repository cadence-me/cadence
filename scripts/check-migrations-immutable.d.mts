export const MIGRATION_DIRECTORIES: string[];

export type NameStatusEntry = { status: string; path: string; newPath?: string };
export type MigrationViolation = { path: string; change: string };

export function parseNameStatus(text: string): NameStatusEntry[];
export function findMigrationViolations(entries: NameStatusEntry[]): MigrationViolation[];
export function formatMigrationViolations(violations: MigrationViolation[]): string;
export function main(root?: string): number;
