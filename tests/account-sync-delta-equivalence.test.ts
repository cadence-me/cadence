import { describe, expect, it } from "vitest";
import { accountSyncPartialFingerprint, resolveAccountSync, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncWrite } from "@cadence/core/resolvers/account-sync.resolver";
import { createPrng } from "./helpers/sync-chaos/prng";
import { closeWorkingSet, deltaRound, keyOf, randomHistory, roundInputs, type Graph } from "./helpers/account-sync-delta";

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
  // §4.3, claim 2: no rule reads a row outside W to decide a row inside it. So the plan on the
  // first closed W, before a spine expansion adds the rows a merge-changed spine row may
  // change, already agrees inside that W and on the rows the merge adds; only rows outside
  // the first W may still be missing from it.
  const firstWorking = new Set(delta.first.workingKeys.map(([kind, id]) => keyOf(kind, id)));
  const inFirst = (entity: AccountSyncEntity) => firstWorking.has(keyOf(entity.kind, entity.id)) || !all.has(keyOf(entity.kind, entity.id));
  expect(delta.first.plan.mergedEntities.filter(inFirst), `${context}: the plan on the first W`).toEqual(full.mergedEntities.filter(inFirst));
  expect(plan.fingerprints.merged, context).toBe(accountSyncPartialFingerprint(full.mergedEntities.filter(inScope)));
  return { outcome: "planned" as const, size: working.size, rows: all.size, expansions: delta.expansions };
}

/** The part E family: six Behaviors with their history; every third history is long, and every
 *  fourth leans on the readers that change a Behavior neither side changed (a profile timezone
 *  change, two times of b1's routine moved to one start). */
const historyFamily = (seed: number): Parameters<typeof randomHistory>[1] => ({ history: true,
  ...(seed % 3 === 0 ? { localEdits: 6, hostedEdits: 6 } : {}), ...(seed % 4 === 1 ? { weights: { timezone: 4, "move a time of b1": 12 } } : {}) });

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

  it("matches on accounts with Behavior history and edits across many Behaviors (part E)", () => {
    // Six Behaviors, each with past definition and configuration events, some stamped after
    // the Behavior's own updated_at or among the round's edits. About 230 of the 300 plan on W.
    let planned = 0;
    for (let seed = 0; seed < 300; seed++) if (compare(3000 + seed, historyFamily(seed)).outcome === "planned") planned++;
    expect(planned).toBeGreaterThan(180);
  }, 180_000);

  it("reaches the R0 boundary on those histories: W leaves history out, and R7 brings some in (part E)", () => {
    // About 295 close; W leaves some history out in about 246 and R7 brings a row that is
    // neither a seed nor a current configuration event in about 180. Before part E, R0 held
    // every history row, so W never left one out.
    let closed = 0, narrowed = 0, broughtByR7 = 0;
    for (let seed = 0; seed < 300; seed++) {
      const { baseline, local, hosted } = randomHistory(createPrng(`delta-equivalence:${3000 + seed}`), historyFamily(seed));
      const inputs = roundInputs(baseline, local, hosted);
      const result = closeWorkingSet({ baseline, local, ...inputs });
      if (result.status !== "closed" || !result.keys.length) continue;
      closed++;
      const working = new Set(result.keys.map(([kind, id]) => keyOf(kind, id)));
      const seeds = new Set(inputs.seeds.map(([kind, id]) => keyOf(kind, id)));
      const history = [...new Set([...baseline.keys(), ...local.keys(), ...hosted.keys()])].filter((key) => key.startsWith("definition_event:") || key.startsWith("configuration_event:"));
      // R1 brings every current configuration event; R7 brings the rest of a Behavior's history.
      const current = new Set([baseline, local, hosted].flatMap((graph) => [...graph.values()].filter((entity) => entity.kind === "behavior")
        .map((entity) => `configuration_event:${String((entity.value as Record<string, unknown>).current_configuration_event_id)}`)));
      if (history.some((key) => !working.has(key))) narrowed++;
      if (history.some((key) => working.has(key) && !seeds.has(key) && !current.has(key))) broughtByR7++;
    }
    expect(closed).toBeGreaterThan(280);
    expect(narrowed / closed).toBeGreaterThan(0.75);
    expect(broughtByR7 / closed).toBeGreaterThan(0.5);
  }, 60_000);
});
