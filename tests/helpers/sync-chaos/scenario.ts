import { Temporal } from "@js-temporal/polyfill";
import type { AccountSyncEntity } from "@cadence/core/resolvers/account-sync.resolver";
import type { SyncStatus } from "../../../apps/desktop/src/sync-engine";
import { accountSyncRoundTally, forgetPendingAccountSyncApply } from "../../../apps/desktop/src/account/account-sync";
import type { HostedConfig } from "./hosted";
import { INJECTED_NETWORK_FAULT } from "./hosted";
import { classifyError, compareShapes, compareSnapshots, signatureOf, sqliteIntegrity, type StoreView, type Violation } from "./invariants";
import { INJECTED_NATIVE_FAULT } from "./mac-store";
import { OPS, type Op, type OpFamily } from "./ops";
import { createPrng, type Prng } from "./prng";
import { MacSurface, WebSurface, type Surface } from "./surfaces";
import { errorMessage, World, type Mac, type ReviewStrategy, type SyncMode, type TraceEntry } from "./world";

/**
 * One seeded scenario: seven simulated days of edits on Mac A, Mac B and the web, with
 * offline spells, lost requests, lost replies and crashes around sync, then a quiet
 * period in which every device syncs until nothing changes. The result lists every
 * broken invariant; an empty list means the three stores converged cleanly.
 */
export type ScenarioOptions = {
  seed: string;
  config: HostedConfig;
  /** Operation families to leave out, to look past a known failure. */
  disable?: readonly OpFamily[];
  /** Today's date, read once by the caller so a replay can pin it. */
  realToday: string;
  days?: number;
  /** Ticket 410 Part D: run delta-first (`delta`, default) or full-only (`full`). */
  mode?: SyncMode;
  /** Include delta-path fault targets in random sync faults (default: `mode === "delta"`). */
  deltaFaults?: boolean;
  /** Disable random sync/op fault injection (used by `--mode both` so delta and full play the identical timeline). */
  disableFaults?: boolean;
  /** Avoid UUID-order-dependent `mixed` conflict reviews (used by `--mode both` across two independent Postgres runs). */
  deterministicReviews?: boolean;
  /** Assert design §5.2 I1 (row hash) and I2 (same) after every step (default: `mode === "delta"`). */
  checkDeltaInvariants?: boolean;
  /** Include the final hosted entities on the result (used by `--mode both` comparison). */
  returnFinalEntities?: boolean;
};

export type ScenarioResult = {
  seed: string;
  mode: SyncMode;
  start: string;
  anchor: string;
  families: OpFamily[];
  violations: Violation[];
  /** Errors that broke no invariant by themselves, by masked text, for triage. */
  anomalies: Record<string, number>;
  rounds?: Record<string, number>;
  stats: { steps: number; ops: number; syncs: number; faults: number; conflicts: number; quiesceRounds: number; requests: number };
  trace: TraceEntry[];
  finalHosted?: AccountSyncEntity[];
};

/** Weeks that cross a clock change somewhere in the zone list, and a year boundary. */
const FIXED_ANCHORS = ["2026-03-05", "2026-03-26", "2026-09-24", "2026-10-22", "2026-10-29", "2026-12-28", "2027-03-31"];
const OPTIONAL_FAMILIES: OpFamily[] = ["slots", "routine", "time", "timezone", "restore"];
const SYNC_ATTEMPTS = 6;
const QUIESCE_ROUNDS = 8;
const QUIESCE_STRATEGIES: readonly ReviewStrategy[] = ["hosted", "local", "keep-hosted", "keep-local"];

type SyncFault =
  | { layer: "network"; target: string; phase: "before" | "after" }
  | { layer: "native"; target: string; phase: "before" | "after"; crash: boolean };

function drawSyncFault(rng: Prng, deltaFaults: boolean): SyncFault {
  const base: [SyncFault, number][] = [
    [{ layer: "network", target: "/rpc/read_account_sync_snapshot", phase: "before" }, 1],
    [{ layer: "network", target: "/rpc/read_account_sync_snapshot", phase: "after" }, 1],
    [{ layer: "network", target: "/rpc/apply_account_sync_plan", phase: "before" }, 2],
    [{ layer: "network", target: "/rpc/apply_account_sync_plan", phase: "after" }, 5],
    [{ layer: "native", target: "readImportSnapshot", phase: "before", crash: false }, 1],
    [{ layer: "native", target: "auth_finish_sync_journal", phase: "before", crash: false }, 2],
    [{ layer: "native", target: "auth_finish_sync_journal", phase: "before", crash: true }, 2],
    [{ layer: "native", target: "auth_finish_sync_journal", phase: "after", crash: false }, 2],
    [{ layer: "native", target: "auth_finish_sync_journal", phase: "after", crash: true }, 3],
    [{ layer: "native", target: "auth_complete_account_sync", phase: "before", crash: false }, 2],
    [{ layer: "native", target: "auth_complete_account_sync", phase: "before", crash: true }, 2],
    [{ layer: "native", target: "auth_complete_account_sync", phase: "after", crash: true }, 2],
  ];
  if (!deltaFaults) return rng.weighted<SyncFault>(base);
  return rng.weighted<SyncFault>([
    ...base,
    // Ticket 410 §7 delta-path faults across steps 1–6.
    [{ layer: "network", target: "/rpc/read_account_sync_changes", phase: "before" }, 1],
    [{ layer: "network", target: "/rpc/read_account_sync_changes", phase: "after" }, 1],
    [{ layer: "network", target: "/rpc/read_account_sync_digest", phase: "after" }, 1],
    [{ layer: "native", target: "auth_write_sync_journal", phase: "after", crash: true }, 2],
    [{ layer: "native", target: "auth_apply_account_sync_delta", phase: "before", crash: true }, 2],
    [{ layer: "native", target: "auth_apply_account_sync_delta", phase: "after", crash: true }, 2],
    [{ layer: "native", target: "auth_advance_sync_cursor", phase: "before", crash: true }, 1],
    [{ layer: "native", target: "auth_advance_sync_cursor", phase: "after", crash: true }, 1],
  ]);
}

const injected = (message: string) => message.includes(INJECTED_NATIVE_FAULT) || message.includes(INJECTED_NETWORK_FAULT) || message.includes("injected network fault");
const statusText = (status: SyncStatus) => status.state === "failed" || status.state === "update_required" ? `${status.state}: ${status.message}`
  : status.state === "conflict" ? `conflict x${status.count}` : status.state;

export async function runScenario(options: ScenarioOptions): Promise<ScenarioResult> {
  // Separate from the world's stream: the schedule is fixed before the first store exists.
  const plan = { rng: createPrng(`${options.seed}/plan`) };
  const recent = Temporal.PlainDate.from(options.realToday).subtract({ days: 8 }).toString();
  const anchor = plan.rng.weighted<string>([["recent", 6], ...FIXED_ANCHORS.map((date): [string, number] => [date, 1])]);
  const startDate = anchor === "recent" ? recent : anchor;
  const start = Temporal.Instant.from(`${startDate}T${String(plan.rng.between(0, 23)).padStart(2, "0")}:00:00Z`);
  const disabled = new Set(options.disable ?? []);
  const families = new Set<OpFamily>(["behavior", "occurrence", "generation"]);
  for (const family of OPTIONAL_FAMILIES) if (plan.rng.chance(0.6)) families.add(family);
  if (anchor === "recent" && options.config.dbContainer && plan.rng.chance(0.6)) families.add("hevy");
  for (const family of disabled) families.delete(family);
  const days = options.days ?? 7;
  const mode: SyncMode = options.mode ?? "delta";
  const disableFaults = options.disableFaults ?? false;
  const allowMixedReviews = !(options.deterministicReviews ?? false);
  const deltaFaults = options.deltaFaults ?? (mode === "delta");
  const checkDeltaInvariants = options.checkDeltaInvariants ?? (mode === "delta");

  const world = await World.create(options.config, options.seed, start, mode);
  const tallyBefore = new Map(accountSyncRoundTally());
  const violations: Violation[] = [];
  const anomalies: Record<string, number> = {};
  const stats = { steps: 0, ops: 0, syncs: 0, faults: 0, conflicts: 0, quiesceRounds: 0, requests: 0 };
  let finalHosted: AccountSyncEntity[] | undefined;
  const note = (signature: string) => { anomalies[signature] = (anomalies[signature] ?? 0) + 1; };
  const violate = (violation: Violation) => {
    if (!violations.some((existing) => existing.invariant === violation.invariant && existing.signature === violation.signature)) violations.push(violation);
  };
  const opRng = world.rng.fork("ops"), faultRng = world.rng.fork("faults"), reviewRng = world.rng.fork("review");
  // A request the server never answers keeps a transaction retrying there until the account
  // is deleted, and every later request waits on it. The seed ends at the first one.
  const hung = () => [world.web, ...world.macs.map((mac) => mac.actor)].find((actor) => actor.hung);
  const stopIfHung = () => {
    const actor = hung();
    if (actor) throw new RequestHung(`${actor.name} sent ${actor.hung} and the server never answered`);
  };

  try {
    const [macA, macB] = world.macs as [Mac, Mac];
    const surfaces: Record<string, Surface> = { "mac-a": new MacSurface(world, macA), "mac-b": new MacSurface(world, macB), web: new WebSurface(world) };
    await world.link(macA);
    world.record("mac-a", "link", "ok");
    if (checkDeltaInvariants) for (const v of await world.checkDeltaInvariants(macA)) violate(v);

    // The week, laid out before anything runs so the schedule depends on the seed alone.
    type Step = { at: Temporal.Instant; actor: "mac-a" | "mac-b" | "web"; kind: "op" | "sync" | "restart" | "link" | "offline" | "online" };
    const steps: Step[] = [];
    for (let day = 0; day < days; day += 1) {
      const count = plan.rng.between(9, 14);
      const minutes = Array.from({ length: count }, () => plan.rng.between(1, 1438)).sort((a, b) => a - b);
      for (const [position, minute] of minutes.entries()) {
        const actor = plan.rng.weighted<Step["actor"]>([["mac-a", 4], ["mac-b", 3], ["web", 3]]);
        const kind = actor === "web" ? "op" : plan.rng.weighted<Step["kind"]>([["op", 62], ["sync", 34], ["restart", 4]]);
        steps.push({ at: start.add({ hours: day * 24, minutes: minute, seconds: position * 7 }), actor, kind });
      }
    }
    const linkAt = plan.rng.chance(0.6) ? 0 : plan.rng.between(5, Math.floor(steps.length / 2));
    steps.splice(linkAt, 0, { at: steps[linkAt]!.at, actor: "mac-b", kind: "link" });
    for (const actor of ["mac-a", "mac-b"] as const) {
      if (!plan.rng.chance(0.65)) continue;
      const from = plan.rng.between(linkAt + 1, steps.length - 12);
      const to = Math.min(steps.length - 4, from + plan.rng.between(6, 30));
      steps.splice(to, 0, { at: steps[to]!.at, actor, kind: "online" });
      steps.splice(from, 0, { at: steps[from]!.at, actor, kind: "offline" });
    }

    /** One sync as the app runs it: the attempt, then its automatic retries. */
    const syncWithRetries = async (mac: Mac, fault: SyncFault | null): Promise<SyncStatus> => {
      let status: SyncStatus = { state: "offline" };
      for (let attempt = 0; attempt < SYNC_ATTEMPTS; attempt += 1) {
        const armed = attempt === 0 ? fault : null;
        if (armed?.layer === "network") mac.actor.failNext(armed);
        if (armed?.layer === "native") mac.store.failNext(armed);
        status = await world.sync(mac, Boolean(armed));
        const unused = armed ? (armed.layer === "network" ? mac.actor.clearFault() : mac.store.clearFault()) : false;
        stats.syncs += 1;
        if (armed && !unused) stats.faults += 1;
        world.record(mac.name, "sync", status.state === "current" ? "ok" : armed && !unused ? "fault" : "error",
          `${statusText(status)}${armed ? ` [${armed.layer} ${armed.phase} ${armed.target}${"crash" in armed && armed.crash ? " crash" : ""}${unused ? " unused" : ""}]` : ""}`);
        // A crash loses the app's memory of an open review along with everything else in React.
        if (armed && !unused && "crash" in armed && armed.crash) { mac.review = null; forgetPendingAccountSyncApply(mac.client); }
        if (status.state === "conflict") { stats.conflicts += 1; break; }
        if (status.state !== "failed" && status.state !== "offline") break;
        if (mac.actor.offline) break;
        if (!(armed && !unused)) note(`sync ${signatureOf(statusText(status))}`);
        world.advance({ seconds: 5 });
      }
      return status;
    };

    const enabledOps = (surface: Surface) => OPS.filter((op) => families.has(op.family) && op.on.includes(surface.kind));
    const runOp = async (surface: Surface, op: Op, crashTarget: string | null) => {
      const mac = surface instanceof MacSurface ? surface.mac : null;
      if (mac && crashTarget) mac.store.failNext({ target: crashTarget, phase: "after", crash: true });
      try {
        const detail = await op.run({ world, surface, rng: opRng });
        stats.ops += 1;
        world.record(surface.name, op.name, detail === null ? "skipped" : "ok", detail ?? undefined);
      } catch (error) {
        const message = errorMessage(error);
        const faulted = injected(message);
        world.record(surface.name, op.name, faulted ? "fault" : "error", message);
        if (!faulted) note(`op ${op.name}: ${signatureOf(message)}`);
        if (faulted) { stats.faults += 1; if (mac) { mac.review = null; forgetPendingAccountSyncApply(mac.client); } }
      } finally {
        mac?.store.clearFault();
      }
    };

    for (const step of steps) {
      stopIfHung();
      world.step += 1;
      stats.steps += 1;
      if (Temporal.Instant.compare(step.at, world.now) > 0) world.advance(world.now.until(step.at));
      else world.advance({ minutes: 2 });
      // The week must really pass: a clock that stops would hide every day boundary.
      if (Temporal.Instant.compare(world.now, step.at) < 0) throw new Error(`The simulated clock is behind step ${world.step}: ${world.now.toString()} < ${step.at.toString()}`);
      const mac = step.actor === "web" ? null : world.mac(step.actor);
      if (step.kind === "link") {
        if (!macB.linked) {
          await world.link(macB);
          world.record("mac-b", "link", "ok");
          if (checkDeltaInvariants) for (const v of await world.checkDeltaInvariants(macB)) violate(v);
        }
        continue;
      }
      if (mac && !mac.linked) { world.record(step.actor, step.kind, "skipped", "not linked yet"); continue; }
      if (step.kind === "offline" || step.kind === "online") {
        mac!.actor.offline = step.kind === "offline";
        world.record(step.actor, step.kind, "ok");
        if (step.kind === "online") {
          await syncWithRetries(mac!, null);
          if (checkDeltaInvariants) for (const v of await world.checkDeltaInvariants(mac!)) violate(v);
        }
        continue;
      }
      if (step.kind === "restart") {
        await world.restart(mac!);
        world.record(step.actor, "restart", "ok");
        if (checkDeltaInvariants) for (const v of await world.checkDeltaInvariants(mac!)) violate(v);
        continue;
      }
      if (step.kind === "sync") {
        if (mac!.review && faultRng.chance(0.75)) {
          const status = await world.resolveReview(mac!, reviewRng, undefined, allowMixedReviews);
          stats.syncs += 1;
          world.record(step.actor, "review", status?.state === "current" ? "ok" : "error", `${mac!.lastReview}: ${status ? statusText(status) : ""}`);
          if (status && status.state !== "current") note(`review (${mac!.lastReview}) ${signatureOf(statusText(status))}`);
          if (checkDeltaInvariants) for (const v of await world.checkDeltaInvariants(mac!)) violate(v);
          continue;
        }
        const status = await syncWithRetries(mac!, !disableFaults && !mac!.actor.offline && faultRng.chance(0.3) ? drawSyncFault(faultRng, deltaFaults) : null);
        // Most people answer a review when it appears; the rest leave it open while the account moves on.
        if (status.state === "conflict" && mac!.review && faultRng.chance(0.6)) {
          const reviewed = await world.resolveReview(mac!, reviewRng, undefined, allowMixedReviews);
          stats.syncs += 1;
          world.record(step.actor, "review", reviewed?.state === "current" ? "ok" : "error", `${mac!.lastReview}: ${reviewed ? statusText(reviewed) : ""}`);
          if (reviewed && reviewed.state !== "current") note(`review (${mac!.lastReview}) ${signatureOf(statusText(reviewed))}`);
        }
        if (checkDeltaInvariants) for (const v of await world.checkDeltaInvariants(mac!)) violate(v);
        continue;
      }
      const surface = surfaces[step.actor]!;
      const candidates = enabledOps(surface);
      const op = opRng.weighted(candidates.map((candidate): [Op, number] => [candidate, candidate.weight]));
      const crashTarget = !disableFaults && mac && faultRng.chance(0.03) ? faultRng.pick(["applyOccurrenceGeneration", "commitSyncState", "updateBehaviorGraph", "applyStatusTransition"]) : null;
      await runOp(surface, op, crashTarget);
      // The app syncs after every local write (product.tsx refresh -> syncAfterRefresh); a lid
      // closed right after the edit is the exception.
      if (mac && !mac.actor.offline && plan.rng.chance(0.8)) {
        const status = await syncWithRetries(mac, !disableFaults && faultRng.chance(0.15) ? drawSyncFault(faultRng, deltaFaults) : null);
        if (status.state === "conflict" && mac.review && faultRng.chance(0.6)) {
          const reviewed = await world.resolveReview(mac, reviewRng, undefined, allowMixedReviews);
          stats.syncs += 1;
          world.record(step.actor, "review", reviewed?.state === "current" ? "ok" : "error", `${mac.lastReview}: ${reviewed ? statusText(reviewed) : ""}`);
          if (reviewed && reviewed.state !== "current") note(`review (${mac.lastReview}) ${signatureOf(statusText(reviewed))}`);
        }
      }
      if (checkDeltaInvariants) {
        if (mac) {
          for (const v of await world.checkDeltaInvariants(mac)) violate(v);
        } else {
          for (const linkedMac of world.macs) {
            if (linkedMac.linked) for (const v of await world.checkDeltaInvariants(linkedMac)) violate(v);
          }
        }
      }
    }

    stopIfHung();
    // The quiet period: every device is online, nothing fails, and each Mac syncs in turn.
    world.advance({ minutes: 30 });
    if (!macB.linked) { await world.link(macB); world.record("mac-b", "link", "ok"); }
    for (const mac of world.macs) { mac.actor.offline = false; mac.actor.clearFault(); mac.store.clearFault(); }
    const views = async (): Promise<StoreView[]> => [
      { name: "mac-a", entities: await world.macEntities(macA) },
      { name: "mac-b", entities: await world.macEntities(macB) },
      { name: "postgres", entities: (await world.hostedEnvelope()).entities },
    ];
    let converged = false;
    let last: StoreView[] = [];
    const reviewFailures: string[] = [];
    for (let round = 1; round <= QUIESCE_ROUNDS && !converged; round += 1) {
      stats.quiesceRounds = round;
      world.step += 1;
      for (const mac of world.macs) {
        world.advance({ minutes: 3 });
        // A review left open during the week was planned against older data; reopening the app plans it again.
        if (mac.review) await world.restart(mac);
        let status = await syncWithRetries(mac, null);
        if (status.state === "conflict" && mac.review) {
          // The person answers at once. Rounds try each side throughout, then each side
          // while keeping every row the other side deleted, as the per-row radio buttons allow.
          const reviewed = await world.resolveReview(mac, reviewRng, QUIESCE_STRATEGIES[(round - 1) % QUIESCE_STRATEGIES.length]);
          stats.syncs += 1;
          world.record(mac.name, "quiesce-review", reviewed?.state === "current" ? "ok" : "error", `${mac.lastReview}: ${reviewed ? statusText(reviewed) : ""}`);
          if (reviewed?.state !== "current") {
            note(`quiet review (${mac.lastReview}) ${signatureOf(reviewed ? statusText(reviewed) : "none")}`);
            reviewFailures.push(`${mac.name} ${mac.lastReview}: ${reviewed ? statusText(reviewed) : "none"}`);
            status = { state: "conflict", count: mac.review?.conflicts.length ?? 0 };
            mac.lastSync = status;
          }
        }
        stopIfHung();
      }
      last = await views();
      converged = world.macs.every((mac) => mac.lastSync?.state === "current") && compareSnapshots(last).length === 0;
    }
    if (!converged) {
      const stuck = world.macs.filter((mac) => mac.lastSync?.state !== "current");
      for (const mac of stuck) {
        const reviews = reviewFailures.filter((failure) => failure.startsWith(mac.name));
        const signature = mac.lastSync!.state === "conflict" && reviews.length
          ? `conflict review rejected: ${[...new Set(reviews.map((failure) => signatureOf(failure.slice(mac.name.length + 1))))].sort().join(" / ")}`
          : signatureOf(statusText(mac.lastSync!));
        violate({ invariant: "deadlock", signature, detail: `${mac.name} could not sync after ${QUIESCE_ROUNDS} quiet rounds: ${statusText(mac.lastSync!)}; reviews: ${reviews.slice(-4).join(" ;; ")}` });
      }
      // Both Macs report "current", yet the rows differ: the person is told everything synced.
      if (!stuck.length) violate({ invariant: "deadlock", signature: "every Mac reports current but the stores differ", detail: `Still different after ${QUIESCE_ROUNDS} quiet rounds.` });
    }
    for (const violation of compareSnapshots(last)) violate(violation);
    for (const violation of compareShapes(last)) violate(violation);
    for (const mac of world.macs) for (const violation of sqliteIntegrity(mac.name, mac.store.databasePath)) violate(violation);
    if (checkDeltaInvariants) for (const mac of world.macs) for (const violation of await world.checkDeltaInvariants(mac)) violate(violation);
    for (const violation of await postgresCounts(world, last[2]!)) violate(violation);
    if (options.returnFinalEntities) finalHosted = [...last[2]!.entities];

    // Every error any layer returned during the week, read for broken references and row shapes.
    const seen: [string, string][] = [
      ...world.macs.flatMap((mac) => mac.store.errors.map((error): [string, string] => [`${mac.name} native ${error.target}`, error.message])),
      ...world.trace.filter((entry) => entry.outcome === "error" && entry.detail).map((entry): [string, string] => [`${entry.actor} ${entry.op}`, entry.detail!]),
    ];
    for (const [source, message] of seen) {
      if (injected(message)) continue;
      const errorClass = classifyError(message);
      if (errorClass) violate({ invariant: "error-class", signature: `${errorClass}: ${signatureOf(message)}`, detail: `${source}: ${message.slice(0, 500)}` });
    }
    // A sync that fails every retry with the network up and no fault armed is stuck until something else changes.
    const failures = world.syncFailures.filter((failure) => !failure.faulted && failure.status.state === "failed");
    const runs = new Map<string, number>();
    for (const failure of failures) {
      const key = `${failure.mac}@${failure.step}`;
      runs.set(key, (runs.get(key) ?? 0) + 1);
      if (runs.get(key) === SYNC_ATTEMPTS - 1 && failure.status.state === "failed" && !injected(failure.status.message)) {
        violate({ invariant: "stall", signature: signatureOf(failure.status.message), detail: `${failure.mac} at step ${failure.step}: ${failure.status.message.slice(0, 400)}` });
      }
    }
  } catch (error) {
    if (error instanceof RequestHung) violate({ invariant: "stall", signature: "request never answered", detail: error.message });
    else violate({ invariant: "harness", signature: signatureOf(errorMessage(error)), detail: error instanceof Error ? (error.stack ?? error.message).slice(0, 1200) : errorMessage(error) });
  } finally {
    stats.requests = world.macs.reduce((sum, mac) => sum + mac.store.requests + mac.actor.requests, world.web.requests);
    await world.destroy().catch((error) => violate({ invariant: "harness", signature: "teardown failed", detail: errorMessage(error) }));
  }
  const rounds: Record<string, number> = {};
  for (const [key, count] of accountSyncRoundTally()) {
    const delta = count - (tallyBefore.get(key) ?? 0);
    if (delta > 0) rounds[key] = delta;
  }
  return {
    seed: options.seed, mode, start: start.toString(), anchor, families: [...families].sort(),
    violations, anomalies, ...(Object.keys(rounds).length ? { rounds } : {}), stats, trace: world.trace, ...(finalHosted ? { finalHosted } : {}),
  };
}

class RequestHung extends Error {}

const TABLES: [string, string][] = [
  ["behavior", "behaviors"], ["schedule", "behavior_schedules"], ["schedule_slot", "behavior_schedule_slots"],
  ["occurrence", "occurrences"], ["status_event", "occurrence_status_events"], ["time_session", "occurrence_time_sessions"],
  ["category", "categories"],
];

/** The tables themselves, read as the signed-in person, against the snapshot the sync contract serves. */
async function postgresCounts(world: World, postgres: StoreView): Promise<Violation[]> {
  const violations: Violation[] = [];
  for (const [kind, table] of TABLES) {
    const { count, error } = await world.web.client.from(table as never).select("id", { count: "exact", head: true }).eq("user_id", world.userId);
    if (error) { violations.push({ invariant: "harness", signature: `count ${table} failed`, detail: errorMessage(error) }); continue; }
    const held = postgres.entities.filter((entity) => entity.kind === kind).length;
    if (count !== held) violations.push({ invariant: "postgres-drift", signature: `${table} holds another row count than the snapshot`, detail: `${table}: ${String(count)} rows, snapshot ${held}` });
  }
  return violations;
}
