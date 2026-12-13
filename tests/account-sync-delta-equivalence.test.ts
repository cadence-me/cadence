import { describe, expect, it } from "vitest";
import { accountSyncPartialFingerprint, resolveAccountSync, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncWrite } from "@cadence/core/resolvers/account-sync.resolver";
import { createPrng } from "./helpers/sync-chaos/prng";
import { deltaRound, keyOf, randomHistory, type Graph } from "./helpers/account-sync-delta";

/**
 * Ticket 410 (§4.3): for any history, planning on the working set W gives the plan the full
 * resolver gives: the same conflicts, the same writes on both sides, the same merged rows
 * inside W (and the rows the merge adds), and identity outside W. A full plan that throws
 * makes the delta plan throw too. A delta round may fall back to a full round (W too large,
 * a second spine expansion), never plan something else.
 */

const sortWrites = (writes: readonly AccountSyncWrite[]) => [...writes].sort((left, right) => keyOf(left.kind, left.id) < keyOf(right.kind, right.id) ? -1 : 1);
const entities = (graph: Graph) => ({ entities: [...graph.values()] });

function fullPlan(baseline: Graph, local: Graph, hosted: Graph): AccountSyncPlan | Error {
  try { return resolveAccountSync({ accountLinkId: "link", baseline: entities(baseline), local: entities(local), hosted: entities(hosted) }); }
  catch (error) { return error as Error; }
}

function compare(seed: number, options: Parameters<typeof randomHistory>[1] = {}) {
  const rng = createPrng(`delta-equivalence:${seed}`);
  const { baseline, local, hosted, applied } = randomHistory(rng, options);
  const full = fullPlan(baseline, local, hosted);
  const delta = deltaRound(baseline, local, hosted);
  const context = `seed ${seed}: ${applied.join(", ")}`;
  if (delta.status === "full") return { outcome: "full" as const, reason: delta.reason };
  if (delta.status === "idle") {
    expect(full instanceof Error ? full.message : [...full.localWrites, ...full.hostedWrites, ...full.conflicts], context).toEqual([]);
    return { outcome: "idle" as const };
  }
  if (full instanceof Error) {
    expect(delta.status, `${context}: the full plan throws (${full.message}), the delta plan must not plan`).toBe("error");
    return { outcome: "both_threw" as const };
  }
  if (delta.status === "error") throw new Error(`${context}: the delta plan threw (${delta.error.message}) where the full plan did not`);
  const plan = delta.plan, working = new Set(delta.workingKeys.map(([kind, id]) => keyOf(kind, id)));
  expect(plan.conflicts, context).toEqual(full.conflicts);
  expect(sortWrites(plan.hostedWrites), context).toEqual(sortWrites(full.hostedWrites));
  expect(sortWrites(plan.localWrites), context).toEqual(sortWrites(full.localWrites));
  if (full.conflicts.length) return { outcome: "conflict" as const };
  const all = new Set([...baseline.keys(), ...local.keys(), ...hosted.keys()]);
  const inScope = (entity: AccountSyncEntity) => working.has(keyOf(entity.kind, entity.id)) || !all.has(keyOf(entity.kind, entity.id));
  expect(plan.mergedEntities, context).toEqual(full.mergedEntities.filter(inScope));
  // Outside W the full merge changes nothing: its rows are the baseline's.
  const outside = full.mergedEntities.filter((entity) => !inScope(entity));
  expect(outside.length + plan.mergedEntities.length, context).toBe(full.mergedEntities.length);
  for (const entity of outside) expect(baseline.has(keyOf(entity.kind, entity.id)), `${context}: ${entity.kind} ${entity.id} outside W`).toBe(true);
  expect(plan.fingerprints.merged, context).toBe(accountSyncPartialFingerprint(full.mergedEntities.filter(inScope)));
  return { outcome: "planned" as const, size: working.size, rows: all.size, expansions: delta.expansions };
}

describe("delta planning equals full planning (Ticket 410, §4.3)", () => {
  it("matches the full resolver on 400 random histories", () => {
    const outcomes = new Map<string, number>();
    for (let seed = 0; seed < 400; seed++) {
      const result = compare(seed);
      outcomes.set(result.outcome, (outcomes.get(result.outcome) ?? 0) + 1);
    }
    // Most histories plan on W; the rest conflict or throw on both paths.
    expect(outcomes.get("planned") ?? 0).toBeGreaterThan(200);
  }, 120_000);

  it("matches on histories of only Occurrence edits, where W stays small", () => {
    const shares: number[] = [];
    for (let seed = 0; seed < 150; seed++) {
      const result = compare(1000 + seed, { weights: Object.fromEntries(["rename behavior", "recategorize", "delete slot", "move slot", "add slot", "place labels", "delete schedule", "reconfigure", "timezone", "archive behavior", "end behavior", "delete behavior", "group behavior"].map((name) => [name, 0])) });
      if (result.outcome === "planned") shares.push(result.size / result.rows);
    }
    expect(shares.length).toBeGreaterThan(100);
  }, 120_000);

  it("matches on long histories with many edits on both sides", () => {
    for (let seed = 0; seed < 120; seed++) compare(2000 + seed, { localEdits: 8, hostedEdits: 8 });
  }, 120_000);
});
