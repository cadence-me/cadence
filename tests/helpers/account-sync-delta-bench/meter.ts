import type { AccountSyncKey } from "@cadence/core/resolvers/account-sync.resolver";
import { ACCOUNT_SYNC_WORKING_SET_R0_KINDS } from "@cadence/core/resolvers/account-sync-working-set.resolver";
import type { AccountSyncPorts } from "@cadence/local-runtime/ports";

/**
 * Ticket 410 benchmark: the Mac's own ports for one account client, with every port call timed
 * and the bytes of each hosted request and reply counted at the fetch boundary. Nothing the
 * runtime decides changes; the meter only watches.
 */
export type WireCall = { rpc: string; requestBytes: number; responseBytes: number; ms: number };

export type RoundResult = {
  label: string;
  mode: "delta" | "full" | "none";
  /** delta: the round's state; full: why it ran full. */
  outcome: string;
  wallMs: number;
  hostedMs: number;
  storeMs: number;
  /** wall − hosted − store: JavaScript planning, fingerprints, JSON. */
  jsMs: number;
  /** |W| as the round's local finish sent it (minted keys included); null for a full round. */
  workingKeys: number | null;
  r0Keys: number | null;
  /** |W| by kind. */
  workingKinds: Record<string, number>;
  /** The runtime's log events of the round other than the round line, with their details. */
  events: { event: string; detail: Readonly<Record<string, unknown>> }[];
  /** Rows the hosted change feed returned, over every page. */
  changeRows: number | null;
  maxReadBytes: number;
  applyRequestBytes: number;
  applyReplyBytes: number;
  calls: Record<string, { count: number; ms: number }>;
  wire: WireCall[];
  error?: string;
};

/** R0's kinds (part E: the definition set; a Behavior's history comes in by R1 and R7, and is not counted as R0). */
const SPINE = new Set<string>(ACCOUNT_SYNC_WORKING_SET_R0_KINDS);
const READS = new Set(["read_account_sync_changes", "read_account_sync_snapshot", "read_account_sync_digest"]);

export class Meter {
  calls: { name: string; ms: number }[] = [];
  wire: WireCall[] = [];
  events: { event: string; detail: Readonly<Record<string, unknown>> }[] = [];
  workingKeys: readonly AccountSyncKey[] | null = null;
  changeRows = 0;
  /** Set by the bench: runs before the hosted call of that name, outside the timed round (EXPLAIN). */
  beforeHosted: ((name: string, input: unknown) => Promise<void> | void) | null = null;
  pausedMs = 0;
  captureErrors: string[] = [];

  reset() {
    this.calls = []; this.wire = []; this.events = []; this.workingKeys = null; this.changeRows = 0; this.pausedMs = 0;
  }

  /** The fetch hook for the account client: one entry per PostgREST RPC with its body sizes. */
  onFetch = (url: string, init: RequestInit | undefined, response: Response, ms: number) => {
    const match = /\/rest\/v1\/rpc\/([a-z_]+)/.exec(url);
    if (!match) return;
    const body = typeof init?.body === "string" ? init.body : "";
    const length = Number(response.headers.get("content-length") ?? Number.NaN);
    this.wire.push({ rpc: match[1]!, requestBytes: Buffer.byteLength(body), responseBytes: Number.isFinite(length) ? length : -1, ms });
  };

  /** Wraps every function of `target` (and of the nested objects named in `nested`) to time it. */
  private timed<T extends object>(target: T, prefix: string, nested: readonly string[] = []): T {
    const wrapped: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(target)) {
      if (typeof value === "function") {
        wrapped[key] = async (...args: unknown[]) => {
          if (this.beforeHosted && prefix === "http") {
            const paused = performance.now();
            // A failed capture is recorded by the bench; it never changes the round.
            try { await this.beforeHosted(key, args[0]); } catch (error) { this.captureErrors.push(error instanceof Error ? error.message : String(error)); }
            this.pausedMs += performance.now() - paused;
          }
          const started = performance.now();
          try {
            const result = await (value as (...input: unknown[]) => Promise<unknown>).apply(target, args);
            if (key === "applyAccountSyncDelta") this.workingKeys = (args[0] as { workingKeys: AccountSyncKey[] }).workingKeys;
            if (key === "readChanges") this.changeRows += Array.isArray((result as { changes?: unknown[] } | null)?.changes) ? (result as { changes: unknown[] }).changes.length : 0;
            return result;
          } finally {
            this.calls.push({ name: `${prefix}.${key}`, ms: performance.now() - started });
          }
        };
      } else if (value && typeof value === "object" && nested.includes(key)) {
        wrapped[key] = this.timed(value as object, `${prefix}.${key}`);
      } else {
        wrapped[key] = value;
      }
    }
    return wrapped as T;
  }

  ports(base: AccountSyncPorts): AccountSyncPorts {
    return {
      ...base,
      store: this.timed(base.store, "store", ["delta", "journal"]),
      http: this.timed(base.http, "http"),
      log: { info: (event, detail) => { this.events.push({ event, detail: detail ?? {} }); base.log?.info(event, detail); } },
    };
  }

  result(label: string, wallMs: number, error?: string): RoundResult {
    const calls: RoundResult["calls"] = {};
    for (const call of this.calls) {
      const entry = calls[call.name] ??= { count: 0, ms: 0 };
      entry.count += 1; entry.ms += call.ms;
    }
    const sum = (prefix: string) => this.calls.filter((call) => call.name.startsWith(prefix)).reduce((total, call) => total + call.ms, 0);
    const hostedMs = sum("http."), storeMs = sum("store.");
    const wall = wallMs - this.pausedMs;
    const rounds = this.events.filter((entry) => entry.event === "account_sync_round").map((entry) => entry.detail);
    const last = rounds.at(-1);
    const mode = last ? (last.mode === "delta" ? "delta" : "full") : "none";
    const apply = this.wire.filter((call) => call.rpc === "apply_account_sync_plan");
    return {
      label, mode, outcome: last ? String(last.mode === "delta" ? last.state : last.reason) : "none",
      wallMs: wall, hostedMs, storeMs, jsMs: wall - hostedMs - storeMs,
      workingKeys: mode === "delta" && this.workingKeys ? this.workingKeys.length : null,
      r0Keys: mode === "delta" && this.workingKeys ? this.workingKeys.filter(([kind]) => SPINE.has(kind)).length : null,
      workingKinds: Object.fromEntries([...(this.workingKeys ?? []).reduce((counts, [kind]) => counts.set(kind, (counts.get(kind) ?? 0) + 1), new Map<string, number>())].sort()),
      events: this.events.filter((entry) => entry.event !== "account_sync_round"),
      changeRows: this.calls.some((call) => call.name === "http.readChanges") ? this.changeRows : null,
      maxReadBytes: Math.max(0, ...this.wire.filter((call) => READS.has(call.rpc)).map((call) => call.responseBytes)),
      applyRequestBytes: apply.reduce((total, call) => total + call.requestBytes, 0),
      applyReplyBytes: apply.reduce((total, call) => total + call.responseBytes, 0),
      calls, wire: [...this.wire], ...(error ? { error } : {}),
    };
  }
}
