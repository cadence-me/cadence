import { Temporal } from "@js-temporal/polyfill";
import {
  ACCOUNT_SYNC_CONTRACT, ACCOUNT_SYNC_ENTITY_KINDS, ACCOUNT_SYNC_TIME_LIMIT_MS, accountSyncDeltaIdempotencyKey, accountSyncMergeSpineCheck,
  accountSyncPartialFingerprint, accountSyncRowHash, accountSyncRowHashes, accountSyncSame, accountSyncSortedKeys, resolveAccountSync,
  type AccountSyncEntity, type AccountSyncEntityKind, type AccountSyncKey, type AccountSyncPlan, type AccountSyncSnapshot,
} from "@cadence/core/resolvers/account-sync.resolver";
import {
  ACCOUNT_SYNC_LOOKUP_FIELDS, accountSyncWorkingSet,
  type AccountSyncCopies, type AccountSyncHostedChange, type AccountSyncLookup, type AccountSyncLookupAnswer, type AccountSyncStoredCopies,
  type AccountSyncWorkingSetResult,
} from "@cadence/core/resolvers/account-sync-working-set.resolver";
import type { Json } from "@cadence/core/types/json";
import { withDeadline } from "./cancellation";
import { canonicalJson } from "./canonical-json";
import { isRecord, json, localAccountSyncEntity, portabilityEntities } from "./local-entities";
import type {
  AccountSyncBaselineRowWrite, AccountSyncCursor, AccountSyncDeltaContext, AccountSyncDeltaStorePort, AccountSyncPorts, AccountSyncStoreCopies, Cancellation,
} from "./ports";
import type { DeltaSyncJournalEntry } from "./sync-journal";
import { ACCOUNT_DELETED_CODE, type SyncStatus } from "./sync-loop";

/**
 * Ticket 410 (docs/plans/2026-12-10-incremental-delta-sync.md §4, §5): the delta round of the
 * automatic sync. A round reads the hosted changes after its cursor and its own logged keys,
 * closes the working set W around them (`accountSyncWorkingSet`), reads W's rows at the log mark
 * r and checks the closure again, plans with the unchanged resolver on the copies of W, applies
 * on hosted with `mode: "delta"` and finishes locally in one SQLite transaction. Every doubt runs
 * today's full round instead (§5.5); the reason is returned and logged.
 *
 * Review answers, restore, first link and every fallback stay full (`account-sync.ts`).
 */

/** SYNC-02: hosted change rows (`remaining` plus the rows read) above which a round runs full. */
export const ACCOUNT_SYNC_DELTA_MAX_ROWS = 20_000;
/** SYNC-02: bytes of hosted change rows read above which a round runs full. */
export const ACCOUNT_SYNC_DELTA_MAX_BYTES = 16 * 1024 * 1024;
/** SYNC-03: distinct local log keys above which a round runs full (the store's `LOG_KEYS_LIMIT`). */
export const ACCOUNT_SYNC_LOG_KEYS_LIMIT = 20_000;
/** SYNC-07: the hosted digest audit and the local log audit run when their last run is older than this, absent or in the future. */
export const ACCOUNT_SYNC_AUDIT_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** SYNC-08: delta replans after a plain "The hosted account changed during synchronization." before a full round. */
export const ACCOUNT_SYNC_DELTA_REPLANS = 1;
/** SYNC-09: merge-induced spine expansions before a full round. */
export const ACCOUNT_SYNC_SPINE_EXPANSIONS = 1;
/** SYNC-10: row reads at r that may still grow W before a full round. */
export const ACCOUNT_SYNC_ROW_READS = 3;
/** Lookup rounds one closure may take; the working set closes in a handful, so more means a planner fault. */
const LOOKUP_ROUNDS_LIMIT = 100;

const HOSTED_CHANGED = "The hosted account changed during synchronization.";
const FORCE_FULL_HINT = "account_sync_force_full";
const DEADLINE_MESSAGE = "The account synchronization attempt exceeded 30 seconds.";
/** A malformed feed or digest reply reuses the snapshot read's text: no new person-visible string. */
const INVALID_CHANGES = "The hosted account snapshot is invalid.";

/** Why a round ran full (design §5.5). Logged with every full round the delta path hands over. */
export type AccountSyncFullReason =
  | "full_only" | "no_baseline" | "no_cursor" | "contract_changed" | "force_full" | "local_change_large" | "day_note_checkpoint"
  | "resync_required" | "too_large" | "hosted_delta_large" | "unknown_kind" | "delta_unavailable" | "digest_mismatch"
  | "working_set_large" | "planner_error" | "closure_moving" | "merge_induced_spine_change" | "hosted_force_full" | "head_moved_twice"
  | "local_finish_refused" | "invalid_reply";

export type DeltaRoundOutcome = Readonly<{ status: SyncStatus }> | Readonly<{ full: AccountSyncFullReason }>;
type HostedCursor = Readonly<{ epoch: string; seq: number }>;

const deadline = <T>(ports: Pick<AccountSyncPorts, "clock">, operation: (cancellation: Cancellation) => Promise<T>) =>
  withDeadline(ports.clock, ACCOUNT_SYNC_TIME_LIMIT_MS, DEADLINE_MESSAGE, operation);

/** True when the ports carry every delta command (the Mac does; test doubles without them stay full). */
export function deltaRoundsSupported(ports: AccountSyncPorts): ports is AccountSyncPorts & { store: { delta: AccountSyncDeltaStorePort } } {
  return Boolean(ports.store.delta && ports.http.readChanges && ports.http.readDigest);
}

/** SYNC-07: an audit is due when it never ran, ran more than 24 hours ago, or its time is in the future (a clock that jumped back). */
export function accountSyncAuditDue(checkedAt: string | null | undefined, now: string): boolean {
  if (!checkedAt) return true;
  let last: Temporal.Instant, current: Temporal.Instant;
  try { last = Temporal.Instant.from(checkedAt); current = Temporal.Instant.from(now); } catch { return true; }
  const age = current.epochMilliseconds - last.epochMilliseconds;
  return age < 0 || age > ACCOUNT_SYNC_AUDIT_INTERVAL_MS;
}

/**
 * The §5.5 conditions the store's context decides before any hosted read; null: a delta round
 * may run. A pending day-note checkpoint and the hosted conditions are checked by the round.
 */
export function deltaPrecondition(context: AccountSyncDeltaContext | null): AccountSyncFullReason | null {
  if (!context) return "no_baseline";
  if (!context.cursor) return "no_cursor";
  if (context.cursor.contract !== ACCOUNT_SYNC_CONTRACT) return "contract_changed";
  if (context.forceFull) return "force_full";
  if (context.logKeyCount > ACCOUNT_SYNC_LOG_KEYS_LIMIT || context.logKeys.length !== context.logKeyCount) return "local_change_large";
  return null;
}

/** A hosted refusal that the server answered: the transaction rolled back, so nothing committed. */
export function definiteHostedRefusal(error: unknown): boolean {
  if (error instanceof TypeError) return false;
  const code = isRecord(error) ? error.code : undefined;
  return typeof code === "string" && code.length > 0;
}

function hostedChangedRefusal(error: unknown): "plain" | "force_full" | null {
  const record = isRecord(error) ? error : null;
  const message = error instanceof Error ? error.message : typeof record?.message === "string" ? record.message : "";
  if (message !== HOSTED_CHANGED) return null;
  return record?.hint === FORCE_FULL_HINT ? "force_full" : "plain";
}

const keyText = (kind: string, id: string) => `${kind}:${id}`;
const keysText = (keys: readonly AccountSyncKey[]) => keys.map(([kind, id]) => keyText(kind, id)).join("\n");
const KINDS = new Set<string>(ACCOUNT_SYNC_ENTITY_KINDS);

/** A hosted value as the full read stores it (`hostedEnvelope`): a category without a description reads as null. */
function hostedValue(kind: AccountSyncEntityKind, value: unknown): Json {
  return json(kind === "category" && isRecord(value) ? { description: null, ...value } : value);
}

function baselineRow(kind: AccountSyncEntityKind, id: string, value: Json | null): AccountSyncBaselineRowWrite {
  return { kind, id, value, rowHash: value === null ? null : accountSyncRowHash({ kind, id, value }) };
}

/** The store's copies with `local` composed into its entity value (§5.7). */
function composed(rows: readonly AccountSyncStoreCopies[]): AccountSyncStoredCopies[] {
  return rows.map((row) => ({ kind: row.kind, id: row.id, baseline: row.baseline === null || row.baseline === undefined ? null : json(row.baseline),
    local: row.local === null || row.local === undefined ? null : localAccountSyncEntity(row.kind, row.local).value }));
}

function restrict(copies: readonly AccountSyncCopies[], copy: "baseline" | "local" | "hosted"): AccountSyncSnapshot {
  return { entities: copies.flatMap((row) => row[copy] === null ? [] : [{ kind: row.kind, id: row.id, value: row[copy] as Json }]) };
}

// ---- The hosted change feed -------------------------------------------------------------------

type HostedDelta = Readonly<{ epoch: string; head: number; changes: readonly AccountSyncHostedChange[] }>;
type ParsedPage = {
  userId: string; status: string; epoch: string | null; head: number | null; nextCursor: number | null; complete: boolean; remaining: number;
  changes: { kind: string; id: string; value: unknown }[];
};

function parsePage(value: unknown): ParsedPage {
  const number = (item: unknown) => typeof item === "number" && Number.isSafeInteger(item) && item >= 0 ? item : null;
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.userId !== "string" || typeof value.status !== "string" || !Array.isArray(value.changes)) throw new Error(INVALID_CHANGES);
  const changes = value.changes.map((change) => {
    if (!isRecord(change) || typeof change.kind !== "string" || typeof change.id !== "string" || !change.id || !("value" in change)) throw new Error(INVALID_CHANGES);
    return { kind: change.kind, id: change.id, value: change.value };
  });
  return { userId: value.userId, status: value.status, epoch: typeof value.epoch === "string" ? value.epoch : null, head: number(value.head),
    nextCursor: number(value.nextCursor), complete: value.complete === true, remaining: number(value.remaining) ?? 0, changes };
}

/** Ticket 406: an account without a profile is deleted (Auth proves it) or the read is invalid. */
export async function refuseProfilelessSnapshot(ports: AccountSyncPorts): Promise<never> {
  let code: unknown;
  try { code = await ports.http.authErrorCode(); } catch { code = undefined; }
  if (code === ACCOUNT_DELETED_CODE) throw Object.assign(new Error("The Cadence account was deleted."), { code: ACCOUNT_DELETED_CODE });
  throw new Error("The hosted account snapshot is invalid.");
}

/** Reads every page after the cursor (§2.2). The union, later page winning, is hosted at the last page's head for every changed key. */
async function readHostedDelta(ports: AccountSyncPorts, context: AccountSyncDeltaContext, cursor: AccountSyncCursor, cancellation: Cancellation): Promise<HostedDelta | Readonly<{ full: AccountSyncFullReason }>> {
  const changes = new Map<string, AccountSyncHostedChange>();
  let after = cursor.seq, bytes = 0, rows = 0;
  for (let first = true; ; first = false) {
    let raw: unknown;
    try { raw = await ports.http.readChanges!({ contract: ACCOUNT_SYNC_CONTRACT, epoch: cursor.epoch, after, cancellation }); }
    catch (error) {
      // A hosted database at 15 without the delta RPC (PostgREST cannot find the function): full at 15 (§6).
      if (isRecord(error) && error.code === "PGRST202") return { full: "delta_unavailable" };
      throw error;
    }
    const page = parsePage(raw);
    if (page.userId !== context.accountLinkId) throw new Error("The hosted snapshot belongs to another account.");
    if (page.status === "no_profile") return refuseProfilelessSnapshot(ports);
    if (page.status === "resync_required") return { full: "resync_required" };
    if (page.status === "too_large") return { full: "too_large" };
    if (page.status !== "ok" || page.epoch === null || page.head === null || page.nextCursor === null) throw new Error(INVALID_CHANGES);
    // The cursor's epoch is part of the request; another one is a resync the server did not name.
    if (page.epoch !== cursor.epoch || page.head < cursor.seq) return { full: "resync_required" };
    rows += page.changes.length;
    if ((first && page.remaining + page.changes.length > ACCOUNT_SYNC_DELTA_MAX_ROWS) || rows > ACCOUNT_SYNC_DELTA_MAX_ROWS) return { full: "hosted_delta_large" };
    bytes += JSON.stringify(page.changes).length;
    if (bytes > ACCOUNT_SYNC_DELTA_MAX_BYTES) return { full: "hosted_delta_large" };
    for (const change of page.changes) {
      // A kind this contract does not know: never fail on it, run full (§6, C10).
      if (!KINDS.has(change.kind)) return { full: "unknown_kind" };
      const kind = change.kind as AccountSyncEntityKind;
      changes.set(keyText(kind, change.id), { kind, id: change.id, value: change.value === null ? null : hostedValue(kind, change.value) });
    }
    if (page.complete) {
      if (page.nextCursor < cursor.seq) throw new Error(INVALID_CHANGES);
      return { epoch: page.epoch, head: page.nextCursor, changes: [...changes.values()] };
    }
    if (page.nextCursor <= after) throw new Error(INVALID_CHANGES);
    after = page.nextCursor;
  }
}

// ---- Audits (§5.6) ----------------------------------------------------------------------------

/**
 * The local log audit (I2): every key whose local value and baseline row are not same gets a
 * log entry, so the next delta round merges it. Entirely local; it never forces a full round.
 * Returns the keys it appended.
 */
export async function auditAccountSyncLog(ports: AccountSyncPorts, profileId: string, context?: AccountSyncDeltaContext): Promise<AccountSyncKey[]> {
  const delta = ports.store.delta;
  if (!delta) throw new Error("This store cannot audit the account synchronization log.");
  const sinceMark = context?.logMark ?? 0;
  // 1. The local rows as the planner composes them, and their row hashes.
  const local = portabilityEntities(await ports.store.readImportSnapshot(profileId));
  const localHashes = new Map(accountSyncRowHashes({ entities: local }).map((hash, index) => [keyText(local[index]!.kind, local[index]!.id), hash]));
  // 2. Candidates: on one side only, or the two hashes differ.
  const { rows } = await delta.readSyncBaselineHashes({ profileId });
  const baselineHashes = new Map(rows.map(([kind, id, hash]) => [keyText(kind, id), hash]));
  const candidates = new Map<string, AccountSyncKey>();
  // A key the log already holds needs no second entry.
  const logged = new Set((context?.logKeys ?? []).map(([kind, id]) => keyText(kind, id)));
  for (const entity of local) if (baselineHashes.get(keyText(entity.kind, entity.id)) !== localHashes.get(keyText(entity.kind, entity.id))) candidates.set(keyText(entity.kind, entity.id), [entity.kind, entity.id]);
  for (const [kind, id] of rows) if (!localHashes.has(keyText(kind, id))) candidates.set(keyText(kind, id), [kind, id]);
  for (const key of logged) candidates.delete(key);
  // 3. Drop a candidate whose two copies, read together, are same: I2 is stated under same.
  const keys: AccountSyncKey[] = [];
  if (candidates.size) {
    const read = await delta.readSyncRows({ profileId, keys: accountSyncSortedKeys(candidates.values()), sinceMark });
    for (const row of composed(read.rows)) {
      const base = row.baseline === null ? null : { kind: row.kind, id: row.id, value: row.baseline };
      const mine = row.local === null ? null : { kind: row.kind, id: row.id, value: row.local };
      let same = false;
      try { same = accountSyncSame(base, mine); } catch { same = false; }
      if (!same) keys.push([row.kind, row.id]);
    }
  }
  // 4. Append the rest and record the audit's time.
  await delta.appendSyncLog({ keys: accountSyncSortedKeys(keys), auditedAt: ports.clock.now() });
  if (keys.length) ports.log?.info("account_sync_log_audit", { appended: keys.length });
  return accountSyncSortedKeys(keys);
}

type DigestCheck = "match" | "mismatch" | "skipped";

/** The hosted digest audit (I1), when the delta read found nothing after the cursor. */
async function auditHostedDigest(ports: AccountSyncPorts, context: AccountSyncDeltaContext, cursor: AccountSyncCursor, cancellation: Cancellation): Promise<DigestCheck> {
  const delta = ports.store.delta!;
  if (!context.digest) return "skipped";
  let reply: unknown;
  try { reply = await ports.http.readDigest!({ contract: ACCOUNT_SYNC_CONTRACT, cancellation }); }
  catch (error) { if (isRecord(error) && error.code === "PGRST202") return "skipped"; throw error; }
  if (!isRecord(reply) || typeof reply.digest !== "string") throw new Error(INVALID_CHANGES);
  // The head moved since the delta read: the two digests describe different cursors.
  if (reply.epoch !== cursor.epoch || reply.cursor !== cursor.seq) return "skipped";
  const checkedAt = ports.clock.now();
  if (reply.digest !== context.digest) {
    await delta.recordSyncCheck({ forceFull: true, digestCheckedAt: checkedAt });
    ports.log?.info("account_sync_digest_mismatch", { cursor: cursor.seq, rows: typeof reply.rows === "number" ? reply.rows : null, baselineRows: context.baselineRowCount });
    return "mismatch";
  }
  await delta.recordSyncCheck({ digestCheckedAt: checkedAt });
  return "match";
}

// ---- Planning ---------------------------------------------------------------------------------

/** A planned delta round, ready to apply. */
export type PlannedDeltaRound = Readonly<{
  context: AccountSyncDeltaContext;
  cursor: AccountSyncCursor;
  epoch: string;
  head: number;
  workingKeys: readonly AccountSyncKey[];
  logMark: number;
  /** Δ_H restricted to W: where H_W differs from B_W. */
  hostedRows: readonly AccountSyncHostedChange[];
  plan: AccountSyncPlan;
  localRows: readonly AccountSyncEntity[];
  idempotencyKey: string;
  fingerprints: Readonly<{ baseline: string; local: string; hosted: string; merged: string }>;
}>;
export type PlanResult = Readonly<{ round: PlannedDeltaRound }> | DeltaRoundOutcome;

type Closure = Readonly<{ keys: readonly AccountSyncKey[]; copies: readonly AccountSyncCopies[]; logMark: number }> | Readonly<{ full: AccountSyncFullReason }>;

/**
 * §4.5: close W through lookups, read its rows at r with the keys logged since h0, and close
 * again on those rows; three row reads that still move W run full.
 */
async function closeWorkingSet(ports: AccountSyncPorts, profileId: string, context: AccountSyncDeltaContext, seeds: readonly AccountSyncKey[],
  hostedChanges: readonly AccountSyncHostedChange[], cancellation: Cancellation): Promise<Closure> {
  const delta = ports.store.delta!;
  const answers: AccountSyncLookupAnswer[] = [];
  let currentSeeds = accountSyncSortedKeys(seeds);
  const step = (): AccountSyncWorkingSetResult => accountSyncWorkingSet({ seeds: currentSeeds, hostedChanges, answers, baselineRowCount: context.baselineRowCount });
  const settle = async (result: AccountSyncWorkingSetResult): Promise<AccountSyncWorkingSetResult> => {
    for (let rounds = 0; result.status === "lookup"; rounds++) {
      if (rounds >= LOOKUP_ROUNDS_LIMIT) throw new Error("The account synchronization working set did not close.");
      if (cancellation.cancelled) throw new Error(DEADLINE_MESSAGE);
      const { answers: stored } = await delta.syncLookups({ profileId, lookups: [...result.lookups] });
      result.lookups.forEach((lookup, index) => answers.push({ lookup, rows: composed(stored[index]?.rows ?? []) }));
      result = step();
    }
    return result;
  };
  let result = await settle(step());
  for (let reads = 0; ; reads++) {
    if (result.status === "full") return { full: result.reason };
    if (result.status !== "closed") throw new Error("The account synchronization working set did not close.");
    if (reads >= ACCOUNT_SYNC_ROW_READS) return { full: "closure_moving" };
    const keys = result.keys;
    const read = await delta.readSyncRows({ profileId, keys: [...keys], sinceMark: context.logMark });
    answers.push({ lookup: { op: "keys", keys }, rows: composed(read.rows) });
    currentSeeds = accountSyncSortedKeys([...currentSeeds, ...read.newLogKeys]);
    result = step();
    // Closed on the rows at r with the same keys: plan on these copies.
    if (result.status === "closed" && keysText(result.keys) === keysText(keys)) return { keys, copies: result.copies, logMark: read.logMark };
    result = await settle(result);
  }
}

/**
 * The rows outside W that may reference a changed spine row (§4.2). The runtime cannot read the
 * contract's parent list (core's sync contract is not a package export), so it asks a superset:
 * every single-field `match` row of ACCOUNT_SYNC_LOOKUP_FIELDS and every kind's key, with the
 * spine row's id. Ids are UUIDs (or a kind's own fixed text), so an extra match is empty or a
 * real reference, and a superset only adds seeds. Δ_H keys are seeds, so a hosted row that
 * references the spine row is in W already.
 */
async function spineReferences(ports: AccountSyncPorts, profileId: string, changed: readonly AccountSyncKey[]): Promise<AccountSyncKey[]> {
  const ids = [...new Set(changed.map(([, id]) => id))].sort();
  const singleFields = ACCOUNT_SYNC_LOOKUP_FIELDS.filter((row) => row.fields.length === 1);
  const lookups: AccountSyncLookup[] = [
    { op: "keys", keys: accountSyncSortedKeys(ACCOUNT_SYNC_ENTITY_KINDS.flatMap((kind) => ids.map((id) => [kind, id] as const))) },
    ...singleFields.map((row): AccountSyncLookup => ({ op: "match", kind: row.kind, fields: row.fields, values: ids.map((id) => [id]) })),
  ];
  const { answers } = await ports.store.delta!.syncLookups({ profileId, lookups });
  const found: AccountSyncKey[] = [];
  for (const answer of answers) for (const row of answer.rows) {
    if ((row.baseline !== null && row.baseline !== undefined) || (row.local !== null && row.local !== undefined)) found.push([row.kind, row.id]);
  }
  return accountSyncSortedKeys(found);
}

/**
 * Plans one delta round without writing to hosted: the round, or its status (nothing to plan,
 * conflicts), or the reason to run full. `firstAttempt` runs the due audits (§5.6); a replan
 * after a refusal skips them. Exported for tests.
 */
export async function planAccountSyncDeltaRound(ports: AccountSyncPorts, profileId: string, cancellation: Cancellation, firstAttempt = true): Promise<PlanResult> {
  const delta = ports.store.delta!;
  let context = await delta.readSyncDeltaContext({ profileId });
  let precondition = deltaPrecondition(context);
  if (precondition) return { full: precondition };
  // The local audit runs inside the serialized loop, before the round reads its seeds, so the
  // keys it appends are merged by this round.
  if (firstAttempt && accountSyncAuditDue(context!.auditCheckedAt, ports.clock.now())) {
    if (cancellation.cancelled) throw new Error(DEADLINE_MESSAGE);
    // A local row the audit cannot compose is a planner fault: a full round, never a new message.
    try { await auditAccountSyncLog(ports, profileId, context!); }
    catch (error) { return plannerFault(ports, error); }
    context = await delta.readSyncDeltaContext({ profileId });
    precondition = deltaPrecondition(context);
    if (precondition) return { full: precondition };
  }
  const ctx = context!, cursor = ctx.cursor!;
  // A pending day-note checkpoint: its recovery runs only in full rounds (§4.2).
  if ((await ports.store.readDayNoteCheckpoints(ctx.accountLinkId)).length) return { full: "day_note_checkpoint" };

  const read = await readHostedDelta(ports, ctx, cursor, cancellation);
  if ("full" in read) {
    if (read.full === "unknown_kind") await delta.recordSyncCheck({ forceFull: true });
    return read;
  }
  const values = read.changes.flatMap((change) => change.value === null ? [] : [{ kind: change.kind, id: change.id, value: change.value }]);
  // The same refusal as the full read for a row this build cannot store ("Update Cadence …").
  if (values.length) await ports.store.validateAccountSyncSnapshot(values);
  if (firstAttempt && read.head === cursor.seq && accountSyncAuditDue(ctx.digestCheckedAt, ports.clock.now())) {
    if ((await auditHostedDigest(ports, ctx, cursor, cancellation)) === "mismatch") return { full: "digest_mismatch" };
  }

  const hostedKeys = read.changes.map((change): AccountSyncKey => [change.kind, change.id]);
  // No seeds: nothing to plan; store the read's head (§4.2).
  if (!ctx.logKeys.length && !hostedKeys.length) {
    if (read.head !== cursor.seq) {
      if (cancellation.cancelled) throw new Error(DEADLINE_MESSAGE);
      await delta.advanceSyncCursor({ expectedToken: ctx.token, expectedCursor: cursor, cursor: { epoch: read.epoch, seq: read.head, contract: ACCOUNT_SYNC_CONTRACT } });
    }
    return { status: { state: "current", completedAt: ports.clock.now() } };
  }

  let extraSeeds: AccountSyncKey[] = [];
  for (let expansions = 0; ; expansions++) {
    let closure: Closure;
    try { closure = await closeWorkingSet(ports, profileId, ctx, [...ctx.logKeys, ...extraSeeds], read.changes, cancellation); }
    catch (error) {
      if (cancellation.cancelled) throw error;
      return plannerFault(ports, error);
    }
    if ("full" in closure) {
      if (closure.full === "unknown_kind") await delta.recordSyncCheck({ forceFull: true });
      return closure;
    }
    const baseline = restrict(closure.copies, "baseline"), local = restrict(closure.copies, "local"), hosted = restrict(closure.copies, "hosted");
    let plan: AccountSyncPlan;
    try { plan = resolveAccountSync({ accountLinkId: ctx.accountLinkId, baseline, local, hosted }); }
    catch (error) { return plannerFault(ports, error); }
    // A round that finds conflicts writes nothing; the loop plans the review in full (§4.4).
    if (plan.conflicts.length) return { status: { state: "conflict", count: plan.conflicts.length } };
    // A day-note checkpoint plan is not applied: the round reruns full (§4.4).
    if (plan.dayNoteCheckpoint) return { full: "day_note_checkpoint" };
    // §4.2: the merge itself changed a spine row; rows outside W that reference it join W once.
    const check = accountSyncMergeSpineCheck({ plan, local, hosted, workingKeys: closure.keys, references: [] });
    if (check.changedSpine.length) {
      const references = await spineReferences(ports, profileId, check.changedSpine);
      const expanded = accountSyncMergeSpineCheck({ plan, local, hosted, workingKeys: closure.keys, references });
      if (expanded.extraSeeds.length) {
        if (expansions >= ACCOUNT_SYNC_SPINE_EXPANSIONS) return { full: "merge_induced_spine_change" };
        extraSeeds = accountSyncSortedKeys([...extraSeeds, ...expanded.extraSeeds]);
        continue;
      }
    }
    if (!plan.fingerprints.merged) throw new Error("The synchronization plan has no stable commit identity.");
    // I6: keys the plan minted (new ids) join workingKeys, so T ⊆ W holds and their baseline rows and log entries are W's.
    const workingKeys = accountSyncSortedKeys([...closure.keys, ...plan.hostedWrites.map(({ kind, id }): AccountSyncKey => [kind, id]),
      ...plan.localWrites.map(({ kind, id }): AccountSyncKey => [kind, id])]);
    const fingerprints = { baseline: accountSyncPartialFingerprint(baseline.entities), local: accountSyncPartialFingerprint(local.entities),
      hosted: accountSyncPartialFingerprint(hosted.entities), merged: plan.fingerprints.merged };
    const idempotencyKey = accountSyncDeltaIdempotencyKey({ accountLinkId: ctx.accountLinkId, epoch: read.epoch, baseCursor: read.head, baselineToken: ctx.token,
      workingKeys, baselineFingerprint: fingerprints.baseline, localFingerprint: fingerprints.local, hostedFingerprint: fingerprints.hosted, mergedFingerprint: fingerprints.merged });
    const working = new Set(workingKeys.map(([kind, id]) => keyText(kind, id)));
    const written = new Set(plan.localWrites.map(({ kind, id }) => keyText(kind, id)));
    return { round: {
      context: ctx, cursor, epoch: read.epoch, head: read.head, workingKeys, logMark: closure.logMark,
      hostedRows: read.changes.filter((change) => working.has(keyText(change.kind, change.id))),
      plan, localRows: local.entities.filter((row) => written.has(keyText(row.kind, row.id))), idempotencyKey, fingerprints,
    } };
  }
}

/** Any planner error on W ("read a complete graph", a missing reference) sets force_full instead of retrying the delta (§4.3). */
async function plannerFault(ports: AccountSyncPorts, error: unknown): Promise<DeltaRoundOutcome> {
  ports.log?.info("account_sync_delta_planner_error", { message: error instanceof Error ? error.message : String(error) });
  await ports.store.delta!.recordSyncCheck({ forceFull: true });
  return { full: "planner_error" };
}

// ---- Applying ---------------------------------------------------------------------------------

type DeltaReply = Readonly<{ cursor: HostedCursor; rows: readonly AccountSyncHostedChange[] }>;

/** The §3.2 reply: the apply's cursor and every key of T, each a working key. Null: not a valid reply for this request. */
function parseDeltaReply(value: unknown, input: { epoch: string; baseCursor: number; workingKeys: readonly AccountSyncKey[]; mergedFingerprint: string }): DeltaReply | null {
  if (!isRecord(value) || value.status !== "applied" || value.fingerprint !== input.mergedFingerprint || !isRecord(value.cursor) || !Array.isArray(value.rows)) return null;
  const { epoch, seq } = value.cursor;
  if (epoch !== input.epoch || (seq !== input.baseCursor && seq !== input.baseCursor + 1)) return null;
  const working = new Set(input.workingKeys.map(([kind, id]) => keyText(kind, id)));
  const rows: AccountSyncHostedChange[] = [];
  for (const row of value.rows) {
    if (!isRecord(row) || typeof row.kind !== "string" || typeof row.id !== "string" || !("value" in row) || !working.has(keyText(row.kind, row.id))) return null;
    const kind = row.kind as AccountSyncEntityKind;
    rows.push({ kind, id: row.id, value: row.value === null ? null : hostedValue(kind, row.value) });
  }
  return { cursor: { epoch, seq: seq as number }, rows };
}

type LocalFinish = Readonly<{
  profileId: string; accountLinkId: string; token: string; expectedCursor: AccountSyncCursor; idempotencyKey: string; outboxHighWater: number;
  localWrites: AccountSyncPlan["localWrites"]; workingKeys: readonly AccountSyncKey[]; logMark: number; hostedRows: readonly AccountSyncHostedChange[];
  mergedEntities: readonly AccountSyncEntity[]; localRows: readonly AccountSyncEntity[];
}>;

/** The new baseline token after a delta round (§5.2). */
export function deltaBaselineToken(ports: Pick<AccountSyncPorts, "crypto">, token: string, idempotencyKey: string): string {
  return ports.crypto.sha256(`${token}:${idempotencyKey}`);
}

/** The baseline rows of W after the round: H_W where it differs from B_W, overwritten by the reply's rows for T (§5.2). */
function deltaBaselineRows(hostedRows: readonly AccountSyncHostedChange[], replyRows: readonly AccountSyncHostedChange[]): AccountSyncBaselineRowWrite[] {
  const rows = new Map<string, AccountSyncHostedChange>();
  for (const row of [...hostedRows, ...replyRows]) rows.set(keyText(row.kind, row.id), row);
  return accountSyncSortedKeys([...rows.values()].map(({ kind, id }): AccountSyncKey => [kind, id]))
    .map(([kind, id]) => baselineRow(kind, id, rows.get(keyText(kind, id))!.value));
}

/** §5.4 item 4: today's lost-reply baseline restricted to W: the merged rows, except each local write's key, which keeps this device's row (or none). */
export function deltaLostReplyRows(input: Pick<LocalFinish, "workingKeys" | "mergedEntities" | "localWrites" | "localRows">): AccountSyncBaselineRowWrite[] {
  const merged = new Map(input.mergedEntities.map((row) => [keyText(row.kind, row.id), row.value]));
  const local = new Map(input.localRows.map((row) => [keyText(row.kind, row.id), row.value]));
  const unwritten = new Set(input.localWrites.map(({ kind, id }) => keyText(kind, id)));
  return input.workingKeys.map(([kind, id]) => {
    const key = keyText(kind, id);
    return baselineRow(kind, id, (unwritten.has(key) ? local.get(key) : merged.get(key)) ?? null);
  });
}

type FinishResult = "finished" | "lost_reply" | "stale" | "refused";

/**
 * The local commit of a round whose hosted side is done: `auth_apply_account_sync_delta`. A
 * refused finish (a row a local write targets changed after planning, or force_full set during
 * the round) records the lost-reply baseline for W with force_full (§5.4 item 4). A round
 * without hosted writes committed nothing on hosted, so its refused finish records nothing.
 */
async function finishDeltaLocally(ports: AccountSyncPorts, input: LocalFinish, reply: DeltaReply | null, hostedCommitted = true): Promise<FinishResult> {
  const delta = ports.store.delta!;
  const completedAt = ports.clock.now();
  if (reply) {
    try {
      await delta.applyAccountSyncDelta({
        profileId: input.profileId, hostedUserId: input.accountLinkId, expectedToken: input.token, expectedCursor: input.expectedCursor,
        localWrites: [...input.localWrites], logMark: input.logMark, workingKeys: [...input.workingKeys],
        baselineRows: deltaBaselineRows(input.hostedRows, reply.rows),
        cursor: { epoch: reply.cursor.epoch, seq: reply.cursor.seq, contract: ACCOUNT_SYNC_CONTRACT },
        token: deltaBaselineToken(ports, input.token, input.idempotencyKey), outboxHighWater: input.outboxHighWater, completedAt,
      });
      return "finished";
    } catch (failure) {
      ports.log?.info("account_sync_delta_local_finish_refused", { message: failure instanceof Error ? failure.message : String(failure) });
      // Nothing committed on hosted: the full round starts from the same baseline.
      if (!hostedCommitted) return "refused";
    }
  }
  try {
    await delta.recordSyncLostReply({ expectedToken: input.token, baselineRows: deltaLostReplyRows(input), outboxHighWater: input.outboxHighWater, completedAt });
  } catch (failure) {
    // The baseline moved on since (another round completed): nothing of this round to record.
    if (/stale baseline/.test(failure instanceof Error ? failure.message : String(failure))) { await ports.store.journal.clear(input.idempotencyKey); return "stale"; }
    throw failure;
  }
  return "lost_reply";
}

function deltaPayload(round: PlannedDeltaRound, attemptedAt: string, ports: AccountSyncPorts) {
  const rpcPlan = { writes: round.plan.hostedWrites, mergedFingerprint: round.fingerprints.merged, conflicts: [] };
  return { schemaVersion: 1, contract: ACCOUNT_SYNC_CONTRACT, mode: "delta", idempotencyKey: round.idempotencyKey, epoch: round.epoch, baseCursor: round.head,
    workingKeys: round.workingKeys.map(([kind, id]) => [kind, id]), baselineFingerprint: round.fingerprints.baseline, localFingerprint: round.fingerprints.local,
    hostedFingerprint: round.fingerprints.hosted, planFingerprint: ports.crypto.sha256(canonicalJson(rpcPlan)), plan: rpcPlan, attemptedAt };
}

/** The journal entry of a delta round with hosted writes, written before the hosted apply (§5.4). */
export function deltaJournalEntry(ports: AccountSyncPorts, profileId: string, round: PlannedDeltaRound, payload: Readonly<Record<string, unknown>>, createdAt: string): DeltaSyncJournalEntry {
  return {
    schemaVersion: 2, mode: "delta", accountLinkId: round.context.accountLinkId, profileId, idempotencyKey: round.idempotencyKey,
    mergedFingerprint: ports.crypto.sha256(`delta:${round.fingerprints.merged}`), baselineFingerprint: round.context.token,
    outboxHighWater: round.context.outboxHighWater, localWrites: round.plan.localWrites, hostedWrites: round.plan.hostedWrites,
    mergedEntities: round.plan.mergedEntities, localRows: round.localRows, dayNoteCheckpointKeys: [], firstLink: false, createdAt,
    epoch: round.epoch, baseCursor: round.head, expectedCursor: round.cursor, workingKeys: round.workingKeys, logMark: round.logMark,
    hostedRows: round.hostedRows, hostedRequest: payload,
  };
}

function finishInput(profileId: string, entry: Pick<DeltaSyncJournalEntry, "accountLinkId" | "baselineFingerprint" | "expectedCursor" | "idempotencyKey" | "outboxHighWater"
  | "localWrites" | "workingKeys" | "logMark" | "hostedRows" | "mergedEntities" | "localRows">): LocalFinish {
  return { profileId, accountLinkId: entry.accountLinkId, token: entry.baselineFingerprint, expectedCursor: entry.expectedCursor, idempotencyKey: entry.idempotencyKey,
    outboxHighWater: entry.outboxHighWater, localWrites: entry.localWrites, workingKeys: entry.workingKeys, logMark: entry.logMark, hostedRows: entry.hostedRows,
    mergedEntities: entry.mergedEntities, localRows: entry.localRows };
}

type CommitResult = DeltaRoundOutcome | "replan";

async function commitDeltaRound(ports: AccountSyncPorts, profileId: string, round: PlannedDeltaRound): Promise<CommitResult> {
  const delta = ports.store.delta!;
  const attemptedAt = ports.clock.now();
  const finish: LocalFinish = finishInput(profileId, {
    accountLinkId: round.context.accountLinkId, baselineFingerprint: round.context.token, expectedCursor: round.cursor, idempotencyKey: round.idempotencyKey,
    outboxHighWater: round.context.outboxHighWater, localWrites: round.plan.localWrites, workingKeys: round.workingKeys, logMark: round.logMark,
    hostedRows: round.hostedRows, mergedEntities: round.plan.mergedEntities, localRows: round.localRows,
  });
  if (!round.plan.hostedWrites.length) {
    // No hosted writes: no apply and no journal; the read's head is the cursor (§3.2). A refused
    // finish committed nothing anywhere, so the full round starts from the same baseline.
    const result = await finishDeltaLocally(ports, finish, { cursor: { epoch: round.epoch, seq: round.head }, rows: [] }, false);
    if (result === "finished") return { status: { state: "current", completedAt: ports.clock.now() } };
    return { full: "local_finish_refused" };
  }
  const payload = deltaPayload(round, attemptedAt, ports);
  await ports.store.journal.write(deltaJournalEntry(ports, profileId, round, payload, attemptedAt));
  let raw: unknown;
  try { raw = await ports.http.applyAccountSyncPlan(payload); }
  catch (error) {
    const refusal = hostedChangedRefusal(error);
    // A definite refusal committed nothing: the entry goes, and the log was not compacted.
    if (definiteHostedRefusal(error) || refusal) await ports.store.journal.clear(round.idempotencyKey);
    if (refusal === "plain") return "replan";
    if (refusal === "force_full") { await delta.recordSyncCheck({ forceFull: true }); return { full: "hosted_force_full" }; }
    // A transport error or a timeout: the entry stays; the next round replays it.
    throw error;
  }
  const reply = parseDeltaReply(raw, { epoch: round.epoch, baseCursor: round.head, workingKeys: round.workingKeys, mergedFingerprint: round.fingerprints.merged });
  if (!reply) ports.log?.info("account_sync_delta_invalid_reply", {});
  const result = await finishDeltaLocally(ports, finish, reply);
  if (result === "finished") return { status: { state: "current", completedAt: ports.clock.now() } };
  return { full: reply ? "local_finish_refused" : "invalid_reply" };
}

// ---- Recovery (§5.4 item 3) -------------------------------------------------------------------

/**
 * A delta entry left behind: replay its request (the receipt check comes first on hosted). The
 * stored reply, or a late commit, finishes locally; a definite refusal discards the entry; a
 * transport error keeps it (the error is thrown). True when this device recorded a result.
 */
export async function recoverDeltaSyncJournal(ports: AccountSyncPorts, entry: DeltaSyncJournalEntry): Promise<boolean> {
  const { journal } = ports.store;
  if (!ports.store.delta || entry.profileId === null) { await journal.clear(entry.idempotencyKey); return false; }
  let raw: unknown;
  try { raw = await ports.http.applyAccountSyncPlan(entry.hostedRequest); }
  catch (error) {
    const refusal = hostedChangedRefusal(error);
    if (!definiteHostedRefusal(error) && !refusal) throw error;
    ports.log?.info("sync_journal_delta_refused", { message: error instanceof Error ? error.message : isRecord(error) ? String(error.message) : String(error) });
    // The hinted refusal means this device's view is wrong: the next round is full (§5.5), as in commitDeltaRound.
    if (refusal === "force_full") await ports.store.delta.recordSyncCheck({ forceFull: true });
    await journal.clear(entry.idempotencyKey);
    return false;
  }
  const merged = entry.hostedRequest.plan && isRecord(entry.hostedRequest.plan) ? entry.hostedRequest.plan.mergedFingerprint : undefined;
  const reply = typeof merged === "string" ? parseDeltaReply(raw, { epoch: entry.epoch, baseCursor: entry.baseCursor, workingKeys: entry.workingKeys, mergedFingerprint: merged }) : null;
  const result = await finishDeltaLocally(ports, finishInput(entry.profileId, entry), reply);
  return result !== "stale";
}

// ---- The round --------------------------------------------------------------------------------

/**
 * One automatic sync as a delta round. `recover` runs the journal recovery (version 1 and 2)
 * first, under the same deadline as the reads, before anything decides between full and delta.
 * Returns the round's status, or the reason the caller must run a full round now.
 */
export async function synchronizeAccountDelta(ports: AccountSyncPorts, profileId: string, recover: () => Promise<unknown>): Promise<DeltaRoundOutcome> {
  for (let attempt = 0; ; attempt++) {
    const planned = await deadline(ports, async (cancellation) => {
      if (attempt === 0) await recover();
      return planAccountSyncDeltaRound(ports, profileId, cancellation, attempt === 0);
    });
    if (!("round" in planned)) return planned;
    const committed = await commitDeltaRound(ports, profileId, planned.round);
    if (committed !== "replan") return committed;
    // SYNC-08: one replan from the cursor; a second plain refusal runs one full round.
    if (attempt >= ACCOUNT_SYNC_DELTA_REPLANS) return { full: "head_moved_twice" };
    ports.log?.info("account_sync_delta_replan", { cursor: planned.round.head });
  }
}
