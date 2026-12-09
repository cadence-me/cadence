/** Bundles a TypeScript entry in memory and resolves to its module namespace. One bundle per entry path in a process. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a module namespace has no static type here
export function loadTs(entryAbsolutePath: string, options?: { root?: string }): Promise<any>;
