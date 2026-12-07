// A Supabase client stub for tests that care what a query returns, not how it is built.
// `from(table)` returns a chain where every builder call (select, eq, order, maybeSingle...)
// is recorded and returns the chain; awaiting it gives `tables[table](calls)`.
// Unlisted tables return `{ data: [], error: null }`.
import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";

export type ChainCall = [method: string, ...args: unknown[]];
export type TableReply = (calls: ChainCall[]) => unknown;

export function queryChain(reply: TableReply): unknown {
  const calls: ChainCall[] = [];
  const chain: unknown = new Proxy({}, {
    get: (_target, key) => key === "then"
      ? (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => Promise.resolve().then(() => reply(calls)).then(resolve, reject)
      : (...args: unknown[]) => { calls.push([String(key), ...args]); return chain; },
  });
  return chain;
}

export function fakeSupabase(tables: Record<string, TableReply>): AppSupabaseClient {
  return { from: (table: string) => queryChain(tables[table] ?? (() => ({ data: [], error: null }))) } as unknown as AppSupabaseClient;
}

/** The argument of the first call to `method` in a chain, if any. */
export const argOf = (calls: ChainCall[], method: string) => calls.find(([name]) => name === method)?.[1];
