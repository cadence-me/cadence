import type { CodegenContext, CodegenGenerator } from "../codegen.mjs";
export const generator: CodegenGenerator;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the schema object is typed in the contract module
export function loadSchema(ctx: CodegenContext): Promise<any>;
