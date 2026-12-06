// A compact, chainable fake of the Supabase query builder for repository tests.
// Every `.from(table)` returns a fresh builder whose chain methods are vi.fn spies that
// return the builder. Awaiting the builder (or calling single/maybeSingle) resolves the
// next queued result for that table; the last queued result repeats. `.rpc(name, args)`
// resolves the next queued result for that function name.
import { vi, type Mock } from "vitest";

export type QueryResult = { data?: unknown; error?: unknown; count?: number | null; status?: number };

const CHAIN = [
  "select", "insert", "update", "upsert", "delete", "eq", "neq", "in", "is", "not", "or", "gt", "gte", "lt", "lte",
  "like", "ilike", "contains", "filter", "match", "order", "limit", "range", "returns", "throwOnError", "abortSignal",
] as const;

export type ChainMethod = (typeof CHAIN)[number];
export type QueryBuilder = { [K in ChainMethod]: Mock } & {
  table: string;
  /** Every chain call in order, as [method, ...args]. */
  calls: unknown[][];
  single: Mock;
  maybeSingle: Mock;
  then: PromiseLike<QueryResult>["then"];
};

export type SupabaseMock = {
  client: { from: Mock; rpc: Mock; schema: Mock };
  from: Mock;
  rpc: Mock;
  /** Builders in creation order. */
  builders: QueryBuilder[];
  /** Builders created for one table, in order. */
  tableBuilders(table: string): QueryBuilder[];
  /** Appends results for a table (or `rpc:<name>`). */
  queue(key: string, ...results: QueryResult[]): SupabaseMock;
};

const normalize = (result: QueryResult | undefined): QueryResult => ({ data: null, error: null, ...result });

export function createSupabaseMock(initial: Record<string, QueryResult | QueryResult[]> = {}): SupabaseMock {
  const queues = new Map<string, QueryResult[]>();
  const take = (key: string): QueryResult => {
    const queue = queues.get(key);
    if (!queue || queue.length === 0) return normalize(undefined);
    return normalize(queue.length > 1 ? queue.shift() : queue[0]);
  };
  const builders: QueryBuilder[] = [];

  const from = vi.fn((table: string) => {
    let settled: Promise<QueryResult> | undefined;
    const settle = () => (settled ??= Promise.resolve(take(table)));
    const builder = { table, calls: [] as unknown[][] } as QueryBuilder;
    for (const method of CHAIN) {
      builder[method] = vi.fn((...args: unknown[]) => {
        builder.calls.push([method, ...args]);
        return builder;
      });
    }
    builder.single = vi.fn(() => settle());
    builder.maybeSingle = vi.fn(() => settle());
    builder.then = ((onFulfilled, onRejected) => settle().then(onFulfilled, onRejected)) as QueryBuilder["then"];
    builders.push(builder);
    return builder;
  });
  const rpc = vi.fn((name: string) => Promise.resolve(take(`rpc:${name}`)));
  const client = { from, rpc, schema: vi.fn() };
  client.schema.mockReturnValue(client);

  const mock: SupabaseMock = {
    client,
    from,
    rpc,
    builders,
    tableBuilders: (table) => builders.filter((builder) => builder.table === table),
    queue(key, ...results) {
      queues.set(key, [...(queues.get(key) ?? []), ...results]);
      return mock;
    },
  };
  for (const [key, value] of Object.entries(initial)) mock.queue(key, ...(Array.isArray(value) ? value : [value]));
  return mock;
}

/** `{ data, error: null }` */
export const ok = <T>(data: T, extra: Omit<QueryResult, "data" | "error"> = {}) => ({ data, error: null, ...extra });
/** `{ data: null, error }` */
export const fail = (error: unknown) => ({ data: null, error });
