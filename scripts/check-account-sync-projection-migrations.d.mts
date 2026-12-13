export const CHANGE_INDEX_VERSION: string;
export const PROJECTION_NAMES: string[];
export const SYNCED_TABLES: string[];

export type ProjectionMigration = { file: string; sql: string };
export type ProjectionViolation = { file: string; touches: string[] };

export function stripComments(sql: string): string;
export function projectionTouches(sql: string): string[];
export function declaresProjection(sql: string): boolean;
export function findProjectionViolations(migrations: ProjectionMigration[]): ProjectionViolation[];
