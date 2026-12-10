import type { CodegenContext, CodegenGenerator } from "../codegen.mjs";
export const generator: CodegenGenerator;
/* eslint-disable @typescript-eslint/no-explicit-any -- the schema object is typed in the contract module */
export function loadSchema(ctx: CodegenContext): Promise<any>;
export function copyFailures(schema: any, ctx: CodegenContext): string[];
export function shapeResult(schema: any, ctx: CodegenContext): { failures: string[]; skipped: string | null };
