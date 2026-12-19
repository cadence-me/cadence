import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { compareModeEndStates, type Violation } from "./helpers/sync-chaos/invariants";
import type { OpFamily } from "./helpers/sync-chaos/ops";
import { runScenario, type ScenarioResult } from "./helpers/sync-chaos/scenario";

// Multi-device sync chaos simulator (Ticket 395; delta mode Ticket 410 Part D). Two real
// `local-store-contract` SQLite stores and the web edit one account on a loopback Supabase
// stack for seven simulated days; every seed must end with both Macs and Postgres holding
// the same rows.
//
//   CADENCE_SYNC_CHAOS=1            opens the suite (with the CADENCE_LOCAL_SUPABASE_* names)
//   CADENCE_SYNC_CHAOS_SEEDS=0-499  seeds to run: a range, or a comma list
//   CADENCE_SYNC_CHAOS_SHARD=2/8    run every eighth seed, starting at the third
//   CADENCE_SYNC_CHAOS_DISABLE=...  operation families to leave out
//   CADENCE_SYNC_CHAOS_MODE=delta   delta (default), full, or both (compare end states)
//   CADENCE_SYNC_CHAOS_OUT=dir      write summary.jsonl and one trace per failing seed
//   CADENCE_SYNC_CHAOS_TODAY=date   pin "today" to replay a seed from another day
vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;
type ChaosMode = "delta" | "full" | "both";

function configuredMode(): ChaosMode {
  const raw = process.env.CADENCE_SYNC_CHAOS_MODE ?? "delta";
  if (raw === "delta" || raw === "full" || raw === "both") return raw;
  throw new Error(`Invalid CADENCE_SYNC_CHAOS_MODE: ${raw}`);
}

function seeds(): number[] {
  const spec = process.env.CADENCE_SYNC_CHAOS_SEEDS ?? "0-499";
  const all = spec.split(",").flatMap((part) => {
    const [low, high] = part.split("-").map(Number);
    return Array.from({ length: (high ?? low!) - low! + 1 }, (_, index) => low! + index);
  });
  const [shard, of] = (process.env.CADENCE_SYNC_CHAOS_SHARD ?? "0/1").split("/").map(Number);
  return all.filter((seed) => seed % of! === shard);
}

describe.skipIf(!config)("multi-device sync chaos", () => {
  const out = process.env.CADENCE_SYNC_CHAOS_OUT;
  const disable = (process.env.CADENCE_SYNC_CHAOS_DISABLE ?? "").split(",").filter(Boolean) as OpFamily[];
  const realToday = process.env.CADENCE_SYNC_CHAOS_TODAY ?? new Date().toISOString().slice(0, 10);
  const mode = configuredMode();
  if (out) mkdirSync(out, { recursive: true });

  it.each(seeds())("seed %i converges", async (seed) => {
    let result: ScenarioResult;
    let fullTrace: ScenarioResult["trace"] | undefined;
    if (mode === "both") {
      // Faults and UUID-order-dependent `mixed` reviews are off in `both` mode so delta and full
      // play the identical campaign and must converge to the same semantic rows.
      const delta = await runScenario({
        seed: `chaos-${seed}`, config: config!, disable, realToday, mode: "delta", disableFaults: true, deterministicReviews: true, returnFinalEntities: true,
      });
      const full = await runScenario({
        seed: `chaos-${seed}`, config: config!, disable, realToday, mode: "full", disableFaults: true, deterministicReviews: true, returnFinalEntities: true,
      });
      fullTrace = full.trace;
      const modeDiffs: Violation[] = delta.finalHosted && full.finalHosted
        ? compareModeEndStates(delta.finalHosted, full.finalHosted)
        : [];
      const anomalies: Record<string, number> = { ...delta.anomalies };
      for (const [key, count] of Object.entries(full.anomalies)) anomalies[key] = (anomalies[key] ?? 0) + count;
      result = {
        ...delta,
        violations: [
          ...delta.violations,
          ...full.violations.map((v) => ({ ...v, detail: `[full] ${v.detail}` })),
          ...modeDiffs,
        ],
        anomalies,
        finalHosted: undefined,
      };
    } else {
      result = await runScenario({ seed: `chaos-${seed}`, config: config!, disable, realToday, mode });
    }
    if (out) {
      const { trace, finalHosted: _omit, ...summary } = result;
      void _omit;
      appendFileSync(path.join(out, "summary.jsonl"), `${JSON.stringify(summary)}\n`);
      if (result.violations.length || process.env.CADENCE_SYNC_CHAOS_TRACE === "all") {
        writeFileSync(path.join(out, `${result.seed}.json`), `${JSON.stringify({ ...summary, trace, ...(fullTrace ? { fullTrace } : {}) }, null, 1)}\n`);
      }
    }
    expect(result.violations.map((violation) => `${violation.invariant}: ${violation.signature} (${violation.detail})`)).toEqual([]);
  }, 600_000);
});
