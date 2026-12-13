import { afterEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { sha256 } from "@cadence/core/hash";
import { createBehavior } from "@cadence/core/services/behavior.service";
import { categorySnapshot } from "@cadence/core/services/category.service";
import {
  ACCOUNT_SYNC_CONTRACT, ACCOUNT_SYNC_ENTITY_KINDS, accountSyncFingerprint, accountSyncPartialFingerprint, accountSyncRowHash, accountSyncSame, accountSyncSortedKeys,
  type AccountSyncEntity, type AccountSyncKey, type AccountSyncWrite,
} from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";
import {
  ACCOUNT_SYNC_LOG_KEYS_LIMIT, accountSyncAuditDue, auditAccountSyncLog, deltaLostReplyRows, deltaPrecondition, planAccountSyncDeltaRound,
  synchronizeAccountDelta, type PlannedDeltaRound,
} from "@cadence/local-runtime/account-sync-delta";
import { localAccountSyncEntity, localProfileEntity, portabilityEntities, recoverSyncJournal, synchronizeAccount } from "@cadence/local-runtime/account-sync";
import { canonicalJson } from "@cadence/local-runtime/canonical-json";
import type {
  AccountHttpPort, AccountSyncBaselineRowWrite, AccountSyncCursor, AccountSyncDeltaContext, AccountSyncDeltaStorePort, AccountSyncPorts, Cancellation,
} from "@cadence/local-runtime/ports";
import { createMemorySyncJournal, type DeltaSyncJournalEntry } from "@cadence/local-runtime/sync-journal";
import { answerLookup, baseAccount, keyOf, occurrenceRow, stamp, type Graph } from "./helpers/account-sync-delta";
import { emptyPortabilitySnapshot } from "./helpers/portability-fixture";
import { createPrng } from "./helpers/sync-chaos/prng";
import { MacStore } from "./helpers/sync-chaos/mac-store";
import { tauriBridge } from "./helpers/sync-chaos/tauri-bridge";
import { macAccountStore, macSyncDeltaStore } from "../apps/desktop/src/account/account-sync";
import { createLocalBehaviorStore } from "../apps/desktop/src/local-behavior.service";
import { createLocalCategoryAction } from "../apps/desktop/src/local-category.service";
import { ensureLocalOccurrencesFresh } from "../apps/desktop/src/local-generation.service";
import { markLocalOccurrence, saveLocalOccurrenceNote, trackLocalOccurrence } from "../apps/desktop/src/local-occurrence.service";
import { saveLocalDayNote } from "../apps/desktop/src/local-day-note.service";
import { localCommand } from "../apps/desktop/src/local-store";
import { reconcileLocalFromHosted } from "@cadence/local-runtime/first-link";

// The contract-binary run gives the Mac's real ports the real SQLite store.
vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});

// Ticket 410 part C (docs/plans/2026-12-10-incremental-delta-sync.md §8.5): the runtime's delta
// round. A fake hosted account keeps a change feed; the first section drives the round over an
// in-memory store, the second over the Mac's real store (the contract binary).

const NOW = "2026-12-13T15:00:00.000Z";
const USER = "hosted-user";
const PROFILE = "local-profile";
const HOSTED_CHANGED = "The hosted account changed during synchronization.";
const TOKEN = "a".repeat(64);

type Change = { kind: AccountSyncEntity["kind"]; id: string; value: Json | null };
const valueText = (row: unknown) => canonicalJson(row && typeof row === "object" && !Array.isArray(row)
  ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== "user_id" && key !== "updated_at")) : row);
const refusal = (hint?: string) => ({ message: HOSTED_CHANGED, code: "P0001", details: null, hint: hint ?? null });
const xorHex = (hashes: readonly string[]) => hashes.reduce((digest, hash) => digest ^ BigInt(`0x${hash}`), BigInt(0)).toString(16).padStart(64, "0");

/**
 * The hosted account: rows, a cursor that takes one seq per commit that changed a row, the
 * change feed after a cursor, the digest, and the receipt of each apply (a replay answers it).
 */
class FakeFeed {
  epoch = "00000000-0000-4000-8000-0000000000e1";
  seq = 1;
  rows = new Map<string, AccountSyncEntity>();
  changes: (Change & { seq: number })[] = [];
  receipts = new Map<string, { result_fingerprint: string; created_at: string; reply: unknown }>();
  commits = 0;
  deltaApplies = 0;
  changeReads = 0;
  digestReads = 0;
  tamperDigest = false;
  /** A read answer the account gives instead of `ok` (SYNC-06), and the rows it says remain (SYNC-02). */
  readStatus: "ok" | "too_large" = "ok";
  remaining = 0;
  /** Runs inside a delta apply before its checks: another device's commit lands first. */
  beforeDeltaApply: (() => void) | null = null;
  /** A request the network lost before it reached the account; `commitLate` applies it. */
  late: Readonly<Record<string, unknown>> | null = null;
  constructor(entities: readonly AccountSyncEntity[]) { for (const row of entities) this.rows.set(keyOf(row.kind, row.id), row); }
  list() { return [...this.rows.values()]; }
  envelope() { return { schemaVersion: 1, userId: USER, fingerprint: accountSyncFingerprint({ entities: this.list() }), entities: this.list() }; }
  cursor() { return { epoch: this.epoch, seq: this.seq }; }
  snapshot() { return { ...this.envelope(), cursor: this.cursor() }; }
  commit(changes: readonly Change[]) {
    if (!changes.length) return;
    this.seq += 1;
    for (const change of changes) {
      if (change.value === null) this.rows.delete(keyOf(change.kind, change.id));
      else this.rows.set(keyOf(change.kind, change.id), { kind: change.kind, id: change.id, value: change.value });
      this.changes.push({ ...change, seq: this.seq });
    }
  }
  /** Another device's edit of one row. */
  write(kind: AccountSyncEntity["kind"], id: string, patch: Record<string, Json> | null) {
    const current = this.rows.get(keyOf(kind, id));
    this.commit([{ kind, id, value: patch === null ? null : { ...(current?.value as Record<string, Json> ?? {}), ...patch } }]);
  }
  bumpHead() { this.seq += 1; }
  /** A new epoch: the feed before it is gone (resync). */
  resync() { this.epoch = "00000000-0000-4000-8000-0000000000e2"; this.changes = []; }
  readChanges(input: { epoch: string; after: number }) {
    this.changeReads += 1;
    const base = { schemaVersion: 1, userId: USER, contract: ACCOUNT_SYNC_CONTRACT, epoch: this.epoch, head: this.seq, floor: 0 };
    if (input.epoch !== this.epoch) return { ...base, status: "resync_required", nextCursor: null, complete: true, remaining: 0, changes: [] };
    const latest = new Map<string, Change & { seq: number }>();
    for (const change of this.changes) if (change.seq > input.after) latest.set(keyOf(change.kind, change.id), change);
    if (this.readStatus === "too_large") return { ...base, status: "too_large", nextCursor: null, complete: true, remaining: 0, changes: [] };
    return { ...base, status: "ok", nextCursor: this.seq, complete: this.remaining === 0, remaining: this.remaining, changes: [...latest.values()] };
  }
  readDigest() {
    this.digestReads += 1;
    const digest = xorHex(this.list().map(accountSyncRowHash));
    return { epoch: this.epoch, cursor: this.seq, digest: this.tamperDigest ? `${digest.slice(0, -1)}${digest.endsWith("0") ? "1" : "0"}` : digest, rows: this.rows.size };
  }
  /** The account compares typed values; the resolver's own test stands in for that. */
  private same(write: AccountSyncWrite, value: Json | null) {
    const current = this.rows.get(keyOf(write.kind, write.id)) ?? null;
    return accountSyncSame(current, value === null ? null : { kind: write.kind, id: write.id, value });
  }
  private checkExpected(writes: readonly AccountSyncWrite[], fail: () => unknown) {
    for (const write of writes) if (!this.same(write, write.expected)) throw fail();
  }
  apply(payload: Readonly<Record<string, unknown>>): unknown {
    const key = payload.idempotencyKey as string;
    const prior = this.receipts.get(key);
    if (prior) return prior.reply;
    const plan = payload.plan as { writes: AccountSyncWrite[]; mergedFingerprint: string };
    if (payload.mode !== "delta") {
      this.checkExpected(plan.writes, () => new Error("Hosted write target changed."));
      const before = new Map(this.rows);
      this.commit(plan.writes.map((write) => ({ kind: write.kind, id: write.id, value: write.operation === "upsert" ? write.value! : null })));
      const envelope = this.envelope();
      if (envelope.fingerprint !== plan.mergedFingerprint) { this.rows = before; throw new Error("Merged fingerprint mismatch."); }
      const reply = { status: "applied", fingerprint: envelope.fingerprint, snapshot: envelope, cursor: this.cursor() };
      this.receipts.set(key, { result_fingerprint: envelope.fingerprint, created_at: NOW, reply });
      if (plan.writes.length) this.commits += 1;
      return reply;
    }
    this.deltaApplies += 1;
    this.beforeDeltaApply?.();
    if (payload.epoch !== this.epoch) throw refusal("account_sync_force_full");
    if (payload.baseCursor !== this.seq) throw refusal();
    const working = new Set((payload.workingKeys as [string, string][]).map(([kind, id]) => keyOf(kind, id)));
    const inW = () => this.list().filter((row) => working.has(keyOf(row.kind, row.id)));
    if (accountSyncPartialFingerprint(inW()) !== payload.hostedFingerprint) throw refusal("account_sync_force_full");
    if (plan.writes.some((write) => !working.has(keyOf(write.kind, write.id)))) throw refusal("account_sync_force_full");
    this.checkExpected(plan.writes, () => refusal());
    const before = new Map(this.rows);
    const changed = plan.writes.filter((write) => !this.same(write, write.operation === "upsert" ? write.value! : null));
    for (const write of plan.writes) {
      if (write.operation === "upsert") this.rows.set(keyOf(write.kind, write.id), { kind: write.kind, id: write.id, value: write.value! });
      else this.rows.delete(keyOf(write.kind, write.id));
    }
    if (accountSyncPartialFingerprint(inW()) !== plan.mergedFingerprint) { this.rows = before; throw refusal("account_sync_force_full"); }
    this.rows = before;
    const rows = changed.map((write) => ({ kind: write.kind, id: write.id, value: write.operation === "upsert" ? write.value! : null }));
    this.commit(rows);
    if (rows.length) this.commits += 1;
    const reply = { status: "applied", fingerprint: plan.mergedFingerprint, cursor: this.cursor(), rows };
    this.receipts.set(key, { result_fingerprint: plan.mergedFingerprint, created_at: NOW, reply });
    return reply;
  }
  commitLate() { const payload = this.late!; this.late = null; this.apply(payload); }
}

type Fault = "reply_lost" | "not_committed" | "late";
type Events = [string, Readonly<Record<string, unknown>> | undefined][];

function feedHttp(feed: FakeFeed, faults: { next: Fault | null; unavailable?: boolean }): AccountHttpPort {
  return {
    readAccountSyncSnapshot: async () => feed.snapshot(),
    applyAccountSyncPlan: async (payload) => {
      const fault = faults.next;
      faults.next = null;
      if (fault === "not_committed") throw new TypeError("fetch failed");
      if (fault === "late") { feed.late = payload; throw new TypeError("fetch failed"); }
      const reply = feed.apply(payload);
      if (fault === "reply_lost") throw new TypeError("fetch failed");
      return structuredClone(reply);
    },
    readApplyReceipt: async ({ idempotencyKey }) => {
      const receipt = feed.receipts.get(idempotencyKey);
      return receipt ? { result_fingerprint: receipt.result_fingerprint, created_at: receipt.created_at } : null;
    },
    authErrorCode: async () => undefined,
    readChanges: async (input) => {
      if (faults.unavailable) throw { code: "PGRST202", message: "Could not find the function public.read_account_sync_changes", details: null, hint: null };
      return structuredClone(feed.readChanges(input));
    },
    readDigest: async () => feed.readDigest(),
  };
}

const testClock = (now: () => string) => ({
  now, setTimer: (delay: number, callback: () => void) => setTimeout(callback, delay), clearTimer: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
});
const testCrypto = { randomId: () => crypto.randomUUID(), random: () => 0.5, sha256 };
const never: Cancellation = { cancelled: false, onCancel: () => () => undefined };
const rounds = (events: Events) => events.filter(([event]) => event === "account_sync_round").map(([, detail]) => detail);

// ---- Pure: the §5.5 preconditions, the audit cadence, the lost-reply rows --------------------

const context = (patch: Partial<AccountSyncDeltaContext> = {}): AccountSyncDeltaContext => ({
  accountLinkId: USER, cursor: { epoch: "e", seq: 4, contract: ACCOUNT_SYNC_CONTRACT }, forceFull: false, token: TOKEN, digest: null,
  baselineRowCount: 10, logMark: 0, logKeyCount: 0, logKeys: [], outboxHighWater: 0, digestCheckedAt: NOW, auditCheckedAt: NOW, ...patch,
});

describe("delta round preconditions (design §5.5)", () => {
  it("runs full without a baseline or cursor, after a contract change, with force_full, and over the log key limit", () => {
    expect(deltaPrecondition(null)).toBe("no_baseline");
    expect(deltaPrecondition(context({ cursor: null }))).toBe("no_cursor");
    expect(deltaPrecondition(context({ cursor: { epoch: "e", seq: 4, contract: ACCOUNT_SYNC_CONTRACT - 1 } }))).toBe("contract_changed");
    expect(deltaPrecondition(context({ forceFull: true }))).toBe("force_full");
    expect(deltaPrecondition(context({ logKeyCount: ACCOUNT_SYNC_LOG_KEYS_LIMIT + 1, logKeys: [] }))).toBe("local_change_large");
    expect(deltaPrecondition(context({ logKeyCount: 1, logKeys: [["category", "a"]] }))).toBeNull();
  });

  it("runs an audit when it never ran, ran more than 24 hours ago, or its time is in the future (SYNC-07)", () => {
    expect(accountSyncAuditDue(null, NOW)).toBe(true);
    expect(accountSyncAuditDue("2026-12-12T14:59:59.000Z", NOW)).toBe(true);
    expect(accountSyncAuditDue("2026-12-12T15:00:01.000Z", NOW)).toBe(false);
    // A clock that jumped back: the last run reads as later than now.
    expect(accountSyncAuditDue("2026-12-13T15:00:01.000Z", NOW)).toBe(true);
    expect(accountSyncAuditDue("not a time", NOW)).toBe(true);
  });

  it("records, for a refused local finish, the merged rows of W except each local write's key, which keeps this device's row (§5.4 item 4)", () => {
    const rows = deltaLostReplyRows({
      workingKeys: [["category", "a"], ["category", "b"], ["category", "c"]],
      mergedEntities: [{ kind: "category", id: "a", value: { id: "a", name: "Merged A" } }, { kind: "category", id: "b", value: { id: "b", name: "Merged B" } }],
      localWrites: [{ kind: "category", id: "b", operation: "upsert", expected: { id: "b", name: "Mine" }, value: { id: "b", name: "Merged B" } }],
      localRows: [{ kind: "category", id: "b", value: { id: "b", name: "Mine" } }],
    });
    expect(rows.map(({ id, value }) => [id, value])).toEqual([["a", { id: "a", name: "Merged A" }], ["b", { id: "b", name: "Mine" }], ["c", null]]);
    expect(rows[2]!.rowHash).toBeNull();
    expect(rows[0]!.rowHash).toBe(accountSyncRowHash({ kind: "category", id: "a", value: { id: "a", name: "Merged A" } }));
  });
});

// ---- An in-memory store: B and L as graphs, the log, the cursor ----------------------------

const LOCAL_PROFILE = { timezone: "UTC", created_at: "2026-12-01T00:00:00.000000Z" };
const profileEntity = () => localProfileEntity(LOCAL_PROFILE, null);

/** The working-set fixture with the profile composed as the store composes it. */
function fixture(): Graph {
  const graph = baseAccount(createPrng(410));
  graph.set(keyOf("profile", "profile"), profileEntity());
  return graph;
}

class MemoryDeltaStore implements AccountSyncDeltaStorePort {
  log: { seq: number; key: AccountSyncKey }[] = [];
  logSeq = 0;
  cursor: AccountSyncCursor;
  token = TOKEN;
  forceFull = false;
  readCalls = 0;
  lostReplies: AccountSyncBaselineRowWrite[][] = [];
  appended: AccountSyncKey[][] = [];
  /** Runs before each `readSyncRows` (the closure recheck at r). */
  beforeReadRows: ((call: number) => void) | null = null;
  constructor(public baseline: Graph, public local: Graph, epoch: string, seq: number, private readonly journal: { forget(): void }) {
    this.cursor = { epoch, seq, contract: ACCOUNT_SYNC_CONTRACT };
  }
  /** A local edit: the row and its log entry, as the triggers write them. */
  edit(kind: AccountSyncEntity["kind"], id: string, value: Json | null) {
    if (value === null) this.local.delete(keyOf(kind, id));
    else this.local.set(keyOf(kind, id), { kind, id, value });
    this.log.push({ seq: ++this.logSeq, key: [kind, id] });
  }
  private raw(rows: readonly { kind: AccountSyncEntity["kind"]; id: string; baseline: Json | null; local: Json | null }[]) {
    return rows.map((row) => ({ ...row, local: row.kind === "profile" && row.local !== null ? { profile: LOCAL_PROFILE, travelSettings: null } : row.local }));
  }
  async readSyncDeltaContext() {
    const keys = accountSyncSortedKeys(this.log.map(({ key }) => key));
    return context({ cursor: this.cursor, token: this.token, forceFull: this.forceFull, baselineRowCount: this.baseline.size, logMark: this.logSeq, logKeyCount: keys.length, logKeys: keys });
  }
  async syncLookups(input: { lookups: Parameters<typeof answerLookup>[0][] }) {
    return { answers: input.lookups.map((lookup) => { const answer = answerLookup(lookup, this.baseline, this.local); return { lookup, rows: this.raw(answer.rows) }; }) };
  }
  async readSyncRows(input: { keys: AccountSyncKey[]; sinceMark: number }) {
    this.beforeReadRows?.(this.readCalls++);
    const answer = answerLookup({ op: "keys", keys: input.keys }, this.baseline, this.local);
    const found = new Set(answer.rows.map((row) => keyOf(row.kind, row.id)));
    const rows = [...this.raw(answer.rows), ...input.keys.filter(([kind, id]) => !found.has(keyOf(kind, id))).map(([kind, id]) => ({ kind, id, baseline: null, local: null }))];
    return { logMark: this.logSeq, rows, newLogKeys: accountSyncSortedKeys(this.log.filter(({ seq }) => seq > input.sinceMark).map(({ key }) => key)) };
  }
  async applyAccountSyncDelta(input: Parameters<AccountSyncDeltaStorePort["applyAccountSyncDelta"]>[0]) {
    if (input.expectedToken !== this.token || input.expectedCursor.seq !== this.cursor.seq || this.forceFull) throw new Error("Account synchronization started from a stale baseline.");
    for (const write of input.localWrites) {
      if (valueText(this.local.get(keyOf(write.kind, write.id))?.value ?? null) !== valueText(write.expected)) throw new Error("An account sync write target changed.");
    }
    for (const write of input.localWrites) {
      if (write.operation === "upsert") this.local.set(keyOf(write.kind, write.id), { kind: write.kind, id: write.id, value: write.value! });
      else this.local.delete(keyOf(write.kind, write.id));
    }
    for (const row of input.baselineRows) {
      if (row.value === null) this.baseline.delete(keyOf(row.kind, row.id));
      else this.baseline.set(keyOf(row.kind, row.id), { kind: row.kind, id: row.id, value: row.value as Json });
    }
    const working = new Set(input.workingKeys.map(([kind, id]) => keyOf(kind, id)));
    this.log = this.log.filter(({ seq, key }) => !(working.has(keyOf(key[0], key[1])) && seq <= input.logMark));
    this.cursor = input.cursor;
    this.token = input.token;
    this.journal.forget();
  }
  async advanceSyncCursor(input: { expectedToken: string; cursor: AccountSyncCursor }) { if (input.expectedToken !== this.token) throw new Error("stale"); this.cursor = input.cursor; }
  async recordSyncLostReply(input: { baselineRows: AccountSyncBaselineRowWrite[] }) { this.lostReplies.push(input.baselineRows); this.forceFull = true; this.journal.forget(); }
  async readSyncBaselineHashes() {
    return { rows: [...this.baseline.values()].map((row) => [row.kind, row.id, accountSyncRowHash(row)] as [AccountSyncEntity["kind"], string, string]) };
  }
  async appendSyncLog(input: { keys: AccountSyncKey[] }) { this.appended.push(input.keys); for (const key of input.keys) this.log.push({ seq: ++this.logSeq, key }); }
  async recordSyncCheck(input: { forceFull?: boolean }) { if (input.forceFull) this.forceFull = true; }
}

function memoryWorld() {
  const hosted = fixture();
  const feed = new FakeFeed([...hosted.values()]);
  const journal = createMemorySyncJournal({ durable: true });
  const delta = new MemoryDeltaStore(fixture(), fixture(), feed.epoch, feed.seq, journal);
  const events: Events = [];
  const faults = { next: null as Fault | null };
  const ports: AccountSyncPorts = {
    clock: testClock(() => NOW), crypto: testCrypto, log: { info: (event, detail) => events.push([event, detail]) },
    http: feedHttp(feed, faults),
    store: {
      readAccountSyncContext: async () => null, readImportSnapshot: async () => { throw new Error("Not used."); }, validateAccountSyncSnapshot: async () => undefined,
      readDayNoteCheckpoints: async () => [], stageDayNoteCheckpoint: async () => undefined, applyAccountSync: async () => undefined, completeAccountSync: async () => undefined,
      journal, delta,
    },
  };
  return { feed, journal, delta, events, faults, ports };
}
const planned = async (ports: AccountSyncPorts): Promise<PlannedDeltaRound> => {
  const result = await planAccountSyncDeltaRound(ports, PROFILE, never, false);
  if (!("round" in result)) throw new Error(`Expected a planned round, got ${JSON.stringify(result)}.`);
  return result.round;
};
const occurrence = (graph: Graph, id: string) => graph.get(keyOf("occurrence", id))!.value as Record<string, Json>;

describe("the delta round over an in-memory store", () => {
  it("journals a version-2 delta entry before the hosted apply, and the local commit clears it", async () => {
    const { feed, journal, delta, ports } = memoryWorld();
    delta.edit("category", "cat-2", { ...(delta.local.get("category:cat-2")!.value as Record<string, Json>), name: "Work (Mac)" });
    feed.write("category", "cat-1", { name: "Health (web)" });
    const baseCursor = feed.seq;
    const seen: (DeltaSyncJournalEntry | null)[] = [];
    const apply = ports.http.applyAccountSyncPlan;
    const watched: AccountSyncPorts = { ...ports, http: { ...ports.http, applyAccountSyncPlan: async (payload) => { seen.push(journal.entry as DeltaSyncJournalEntry | null); return apply(payload); } } };
    await expect(synchronizeAccountDelta(watched, PROFILE, () => recoverSyncJournal(watched))).resolves.toMatchObject({ status: { state: "current" } });
    const entry = seen[0]!;
    expect(entry).toMatchObject({ schemaVersion: 2, mode: "delta", accountLinkId: USER, profileId: PROFILE, epoch: feed.epoch, baseCursor,
      expectedCursor: { epoch: feed.epoch, seq: 1, contract: ACCOUNT_SYNC_CONTRACT }, baselineFingerprint: TOKEN, firstLink: false });
    expect(Object.keys(entry.hostedRequest).sort()).toEqual(["attemptedAt", "baseCursor", "baselineFingerprint", "contract", "epoch", "hostedFingerprint", "idempotencyKey",
      "localFingerprint", "mode", "plan", "planFingerprint", "schemaVersion", "workingKeys"]);
    // A runtime that knows only version 1 compares the receipt with this and discards the entry.
    expect(entry.mergedFingerprint).toBe(sha256(`delta:${(entry.hostedRequest.plan as { mergedFingerprint: string }).mergedFingerprint}`));
    expect(entry.workingKeys).toEqual(accountSyncSortedKeys(entry.workingKeys));
    expect(entry.hostedRows).toEqual([expect.objectContaining({ kind: "category", id: "cat-1" })]);
    expect(entry.hostedWrites).toEqual([expect.objectContaining({ kind: "category", id: "cat-2" })]);
    expect(journal.entry).toBeNull();
    expect(delta.cursor.seq).toBe(feed.seq);
    expect(delta.token).toBe(sha256(`${TOKEN}:${entry.idempotencyKey}`));
    expect((delta.local.get("category:cat-1")!.value as { name: string }).name).toBe("Health (web)");
    expect((delta.baseline.get("category:cat-2")!.value as { name: string }).name).toBe("Work (Mac)");
    expect(delta.log).toEqual([]);
  });

  it("gives two rounds that differ only by a working key without a row distinct idempotency keys", async () => {
    const first = memoryWorld();
    const note = { ...occurrence(first.delta.local, "o-b1-1-0"), note: "Mac note" };
    first.delta.edit("occurrence", "o-b1-1-0", note);
    const second = memoryWorld();
    second.delta.edit("occurrence", "o-b1-1-0", note);
    // Logged, then gone again: a key in W with no row in B, L or H.
    second.delta.log.push({ seq: ++second.delta.logSeq, key: ["time_session", "ghost"] });
    const [a, b] = [await planned(first.ports), await planned(second.ports)];
    expect(b.workingKeys).toContainEqual(["time_session", "ghost"]);
    expect(a.workingKeys).not.toContainEqual(["time_session", "ghost"]);
    expect(a.fingerprints).toEqual(b.fingerprints);
    expect(a.idempotencyKey).not.toBe(b.idempotencyKey);
  });

  it("closes W again on the rows at r: a time session started on an Occurrence in W joins W, so D39 does not delete the Occurrence", async () => {
    const { feed, delta, ports } = memoryWorld();
    const target = "o-b2-4-0";
    // The web removed the unresolved future Occurrence (D39) and its pending reminder.
    feed.commit([{ kind: "occurrence", id: target, value: null }, { kind: "reminder_delivery", id: `r-${target}`, value: null }]);
    const session = { id: "ts-mac", occurrence_id: target, behavior_id: "b2", started_at: "2026-12-05T09:00:00.000000Z", stopped_at: null,
      created_at: "2026-12-05T09:00:00.000000Z", updated_at: "2026-12-05T09:00:00.000000Z" };
    // After the lookups closed W and before the rows at r were read, the Mac starts timing it.
    delta.beforeReadRows = (call) => { if (call === 0) delta.edit("time_session", "ts-mac", session); };
    const round = await planned(ports);
    expect(round.workingKeys).toContainEqual(["time_session", "ts-mac"]);
    expect(delta.readCalls).toBe(2);
    expect(round.plan.localWrites).not.toContainEqual(expect.objectContaining({ kind: "occurrence", id: target, operation: "delete" }));
    expect(round.plan.mergedEntities).toContainEqual(expect.objectContaining({ kind: "occurrence", id: target }));
    expect(round.plan.hostedWrites).toContainEqual(expect.objectContaining({ kind: "time_session", id: "ts-mac", operation: "upsert" }));
  });

  it("runs full when three row reads at r each move W (SYNC-10)", async () => {
    const { delta, ports } = memoryWorld();
    delta.edit("occurrence", "o-b1-1-0", { ...occurrence(delta.local, "o-b1-1-0"), note: "Mac note" });
    delta.beforeReadRows = (call) => delta.edit("time_session", `ts-${call}`, { id: `ts-${call}`, occurrence_id: "o-b1-1-0", behavior_id: "b1",
      started_at: "2026-12-02T08:00:00.000000Z", stopped_at: null, created_at: "2026-12-02T08:00:00.000000Z", updated_at: "2026-12-02T08:00:00.000000Z" });
    await expect(planAccountSyncDeltaRound(ports, PROFILE, never, false)).resolves.toEqual({ full: "closure_moving" });
    expect(delta.readCalls).toBe(3);
  });

  it.each([
    ["too_large", (world: ReturnType<typeof memoryWorld>) => { world.feed.readStatus = "too_large"; }],
    ["hosted_delta_large", (world: ReturnType<typeof memoryWorld>) => { world.feed.remaining = 20_000; }],
    ["day_note_checkpoint", (world: ReturnType<typeof memoryWorld>) => {
      Object.assign(world.ports.store, { readDayNoteCheckpoints: async () => [{ id: "dn-1", local_date: "2026-12-02", note: "Staged", revision: 2 }] });
    }],
    // Every row of the account changed on the web: W is the whole baseline (SYNC-04).
    ["working_set_large", (world: ReturnType<typeof memoryWorld>) => { world.feed.commit(world.feed.list().map((row) => ({ kind: row.kind, id: row.id, value: row.value }))); }],
  ] as const)("plans no delta round for %s (§5.5)", async (reason, cause) => {
    const world = memoryWorld();
    world.feed.write("category", "cat-1", { name: "Health (web)" });
    cause(world);
    await expect(planAccountSyncDeltaRound(world.ports, PROFILE, never, false)).resolves.toEqual({ full: reason });
    expect(world.feed.deltaApplies).toBe(0);
  });

  it("sets force_full and runs full when the planner fails on W (§4.3)", async () => {
    const { delta, ports, events } = memoryWorld();
    delta.edit("category", "cat-2", { ...(delta.local.get("category:cat-2")!.value as Record<string, Json>), name: "Work (Mac)" });
    delta.syncLookups = async () => { throw new Error("The synchronization graph is incomplete."); };
    await expect(planAccountSyncDeltaRound(ports, PROFILE, never, false)).resolves.toEqual({ full: "planner_error" });
    expect(delta.forceFull).toBe(true);
    expect(events.map(([event]) => event)).toContain("account_sync_delta_planner_error");
  });

  it("brings the rows that reference a spine row the merge changed into W once, and runs full when a second expansion is needed (§4.2, SYNC-09)", async () => {
    // Each side moves a different time of b2's schedule to 12:00: the merge keeps one time per
    // start time, so it drops a slot neither side deleted (the core test's case).
    const slot = (id: string, start: string): AccountSyncEntity => ({ kind: "schedule_slot", id, value: { id, behavior_id: "b2", behavior_schedule_id: "s-b2", kind: "exact",
      start_time: start, end_time: null, preset: null, sort_order: 1, created_at: stamp(1), updated_at: stamp(1) } });
    const everywhere = (world: ReturnType<typeof memoryWorld>, row: AccountSyncEntity) => {
      for (const graph of [world.delta.baseline, world.delta.local, world.feed.rows]) graph.set(keyOf(row.kind, row.id), row);
    };
    const setup = () => {
      const world = memoryWorld();
      everywhere(world, slot("z-local", "10:00:00"));
      everywhere(world, slot("a-hosted", "14:00:00"));
      // An Occurrence of each slot that neither side touched.
      for (const slotId of ["z-local", "a-hosted"]) everywhere(world, occurrenceRow(`o-${slotId}`, "b2", slotId, "2026-12-08", "10:00:00"));
      world.delta.edit("schedule_slot", "z-local", slot("z-local", "12:00:00").value);
      world.feed.commit([{ kind: "schedule_slot", id: "a-hosted", value: slot("a-hosted", "12:00:00").value }]);
      return world;
    };
    const once = setup();
    const round = await planned(once.ports);
    const kept = round.plan.mergedEntities.filter((row) => row.kind === "schedule_slot" && ["z-local", "a-hosted"].includes(row.id));
    expect(kept).toHaveLength(1);
    const dropped = kept[0]!.id === "z-local" ? "a-hosted" : "z-local";
    expect(round.workingKeys).toContainEqual(["occurrence", `o-${dropped}`]);

    // A store whose spine lookup finds a new Occurrence of the dropped slot each time: the second expansion is refused.
    const twice = setup();
    const lookups = twice.delta.syncLookups.bind(twice.delta);
    let spineReads = 0;
    twice.delta.syncLookups = async (input) => {
      // The spine-reference read asks for its ids under every kind at once.
      const [first] = input.lookups;
      if (first?.op === "keys" && new Set(first.keys.map(([kind]) => kind)).size === ACCOUNT_SYNC_ENTITY_KINDS.length) {
        spineReads += 1;
        for (const slotId of ["z-local", "a-hosted"]) everywhere(twice, occurrenceRow(`o-${slotId}-${spineReads}`, "b2", slotId, "2026-12-09", "10:00:00"));
      }
      return lookups(input);
    };
    await expect(planAccountSyncDeltaRound(twice.ports, PROFILE, never, false)).resolves.toEqual({ full: "merge_induced_spine_change" });
    expect(spineReads).toBe(2);
  });

  it("treats a reply that does not parse as a lost reply: force_full, the W baseline recorded, the journal cleared (§5.4 item 4)", async () => {
    const { feed, journal, delta, ports } = memoryWorld();
    delta.edit("category", "cat-2", { ...(delta.local.get("category:cat-2")!.value as Record<string, Json>), name: "Work (Mac)" });
    const apply = ports.http.applyAccountSyncPlan;
    const tampered: AccountSyncPorts = { ...ports, http: { ...ports.http, applyAccountSyncPlan: async (payload) => ({ ...(await apply(payload) as Record<string, unknown>), cursor: { epoch: "another", seq: 1 } }) } };
    await expect(synchronizeAccountDelta(tampered, PROFILE, async () => undefined)).resolves.toEqual({ full: "invalid_reply" });
    expect(feed.deltaApplies).toBe(1);
    expect(delta.forceFull).toBe(true);
    expect(delta.lostReplies[0]).toContainEqual(expect.objectContaining({ kind: "category", id: "cat-2", value: expect.objectContaining({ name: "Work (Mac)" }) }));
    expect(journal.entry).toBeNull();
  });

  it("a key in W whose copies differ only where sameShape bridges writes nothing and is compacted; the audit appends nothing for it (§5.6, I2)", async () => {
    const { feed, journal, delta, ports } = memoryWorld();
    const key = keyOf("configuration_event", "cfg-b1");
    const preTravel = delta.local.get(key)!;
    // The September 22 hosted travel migration canonicalized the account's row, and a full round
    // recorded it as the baseline; this Mac still holds the pre-travel shape.
    const canonical: AccountSyncEntity = { ...preTravel, value: { ...(preTravel.value as Record<string, Json>), changed_fields: ["location_text"], next_configuration: { location_text: null } } };
    for (const graph of [feed.rows, delta.baseline]) graph.set(key, canonical);
    expect(valueText(preTravel.value)).not.toBe(valueText(canonical.value));
    expect(accountSyncSame(preTravel, canonical)).toBe(true);
    // A log entry for the key: L differs from B and H only where sameShape bridges.
    delta.edit("configuration_event", "cfg-b1", preTravel.value);
    const round = await planned(ports);
    expect(round.workingKeys).toContainEqual(["configuration_event", "cfg-b1"]);
    expect(round.plan.hostedWrites).toEqual([]);
    expect(round.plan.localWrites).toEqual([]);
    await expect(synchronizeAccountDelta(ports, PROFILE, async () => undefined)).resolves.toMatchObject({ status: { state: "current" } });
    expect(feed.deltaApplies).toBe(0);
    expect(journal.entry).toBeNull();
    expect(delta.local.get(key)).toEqual(preTravel);
    expect((await delta.readSyncDeltaContext()).logKeyCount).toBe(0);

    // The audit's hashes differ (row hashes keep raw values), but the two copies are same.
    const snapshot = { ...emptyPortabilitySnapshot(), configurationEvents: [preTravel.value] } as unknown as ReturnType<typeof emptyPortabilitySnapshot>;
    const localProfile = portabilityEntities(snapshot).find((row) => row.kind === "profile")!;
    Object.assign(ports.store, { readImportSnapshot: async () => snapshot });
    delta.readSyncBaselineHashes = async () => ({ rows: [["configuration_event", "cfg-b1", accountSyncRowHash(canonical)], ["profile", "profile", accountSyncRowHash(localProfile)]] });
    const read = vi.spyOn(delta, "readSyncRows");
    await expect(auditAccountSyncLog(ports, PROFILE)).resolves.toEqual([]);
    expect(read).toHaveBeenCalledWith(expect.objectContaining({ keys: [["configuration_event", "cfg-b1"]] }));
    expect(delta.appended).toEqual([[]]);
    expect((await delta.readSyncDeltaContext()).logKeyCount).toBe(0);
  });

  it("adds the keys the plan minted to workingKeys, so every hosted write is a working key and the apply succeeds (I6)", async () => {
    const { feed, delta, ports } = memoryWorld();
    // A title edit without its history event: the merge writes the definition event itself.
    delta.edit("behavior", "b1", { ...(delta.local.get(keyOf("behavior", "b1"))!.value as Record<string, Json>), title: "Stretch (Mac)" });
    const round = await planned(ports);
    const minted = round.plan.hostedWrites.filter((write) => write.kind === "definition_event");
    expect(minted).toHaveLength(1);
    expect(feed.rows.has(keyOf("definition_event", minted[0]!.id))).toBe(false);
    expect(round.workingKeys).toContainEqual(["definition_event", minted[0]!.id]);
    await expect(synchronizeAccountDelta(ports, PROFILE, async () => undefined)).resolves.toMatchObject({ status: { state: "current" } });
    expect(feed.deltaApplies).toBe(1);
    expect(feed.rows.get(keyOf("definition_event", minted[0]!.id))?.value).toMatchObject({ next_title: "Stretch (Mac)", reason: "account_sync_merge" });
    expect(delta.baseline.has(keyOf("definition_event", minted[0]!.id))).toBe(true);
  });

  it.each([
    // The rows across pages exceed SYNC-02 although the first page's own count did not.
    ["rows", (index: number) => Array.from({ length: index === 0 ? 15_000 : 6_000 }, (_, row) => ({ kind: "category", id: `c-${index}-${row}`, value: null }))],
    // The bytes read across pages exceed 16 MiB although each page is under it.
    ["bytes", (index: number) => [{ kind: "category", id: `c-${index}`, value: { id: `c-${index}`, name: "x".repeat(9 * 1024 * 1024) } }]],
  ] as const)("counts the hosted change %s page by page and runs full once they pass SYNC-02", async (_measure, changes) => {
    const world = memoryWorld();
    const base = world.feed.seq;
    const pages: number[] = [];
    Object.assign(world.ports.http, { readChanges: async ({ after }: { after: number }) => {
      const index = after - base;
      pages.push(index);
      return { schemaVersion: 1, userId: USER, contract: ACCOUNT_SYNC_CONTRACT, epoch: world.feed.epoch, head: base + 2, floor: 0, status: "ok",
        nextCursor: after + 1, complete: index === 1, remaining: 0, changes: changes(index) };
    } });
    await expect(planAccountSyncDeltaRound(world.ports, PROFILE, never, false)).resolves.toEqual({ full: "hosted_delta_large" });
    expect(pages).toEqual([0, 1]);
  });

  it("the local audit drops a candidate whose copies are same and appends one that is not (§5.6)", async () => {
    const snapshot = { ...emptyPortabilitySnapshot(), categories: [
      { id: "cat-a", user_id: PROFILE, name: "Renamed", description: null, sort_order: 0, created_at: "2026-12-01T00:00:00.000000Z", updated_at: "2026-12-02T00:00:00.000000Z" },
      { id: "cat-b", user_id: PROFILE, name: "Same", description: null, sort_order: 1, created_at: "2026-12-01T00:00:00.000000Z", updated_at: "2026-12-01T00:00:00.000000Z" },
    ] };
    const local = portabilityEntities(snapshot);
    const value = (id: string) => local.find((row) => row.id === id)!.value as Record<string, Json>;
    const delta = {
      readSyncBaselineHashes: vi.fn(async () => ({ rows: [
        ...local.filter((row) => row.kind !== "category").map((row) => [row.kind, row.id, accountSyncRowHash(row)] as [AccountSyncEntity["kind"], string, string]),
        ["category", "cat-a", accountSyncRowHash({ kind: "category", id: "cat-a", value: { ...value("cat-a"), name: "Before" } })],
        // A stale hash: the candidate's two copies are the same row.
        ["category", "cat-b", "f".repeat(64)],
      ] as [AccountSyncEntity["kind"], string, string][] })),
      readSyncRows: vi.fn(async ({ keys }: { keys: AccountSyncKey[] }) => ({ logMark: 3, newLogKeys: [], rows: keys.map(([kind, id]) => ({ kind, id,
        baseline: id === "cat-a" ? { ...value("cat-a"), name: "Before" } : value(id), local: snapshot.categories.find((row) => row.id === id)! })) })),
      appendSyncLog: vi.fn(async () => undefined),
    };
    const ports = { ...memoryWorld().ports, store: { ...memoryWorld().ports.store, readImportSnapshot: async () => snapshot, delta: delta as unknown as AccountSyncDeltaStorePort } };
    await expect(auditAccountSyncLog(ports, PROFILE)).resolves.toEqual([["category", "cat-a"]]);
    expect(delta.readSyncRows).toHaveBeenCalledWith({ profileId: PROFILE, keys: [["category", "cat-a"], ["category", "cat-b"]], sinceMark: 0 });
    expect(delta.appendSyncLog).toHaveBeenCalledWith({ keys: [["category", "cat-a"]], auditedAt: NOW });
  });
});

// ---- The Mac's real store (the contract binary) -----------------------------------------------

type RealWorld = Awaited<ReturnType<typeof realWorldSetup>>;
let store: MacStore | null = null;

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, item] of Object.entries(fields)) data.set(key, item);
  return data;
}

async function editCategories(fields: Record<string, string>) {
  const profile = await localCommand("readProfile", {});
  const categories = await localCommand("readCategories", { profileId: profile.id });
  const result = await createLocalCategoryAction(() => undefined)({ status: "idle", message: "" }, form({ description: "", ...fields, expected: categorySnapshot(categories) }));
  expect(result.message).toBe("Categories saved.");
}
const categoryId = async (name: string) => (await localCommand("readCategories", { profileId: (await localCommand("readProfile", {})).id })).find((row) => row.name === name)?.id;

async function realWorldSetup(options: { link?: "store" | "runtime"; duringLink?: (profileId: string) => Promise<void> } = {}) {
  store = new MacStore("delta");
  await store.create();
  const mac = store;
  tauriBridge.invoke = (command, args) => mac.invoke(command, args);
  const profile = await localCommand("readProfile", {});
  const now = Temporal.Now.instant();
  // Enough history that a category's working set stays under half the baseline (§5.5).
  await createBehavior(createLocalBehaviorStore(profile.id, now), { userId: profile.id, timezone: profile.timezone, recordedAt: now.toString(), newId: () => crypto.randomUUID(),
    values: { title: "Stretch", description: null, categoryId: null, recurrenceRule: { frequency: "daily", interval: 1 }, scheduledTime: "07:00",
      schedules: [{ recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 0, timeEntries: ["07:00", "11:00", "15:00", "19:00"].map((startTime, sortOrder) => ({ kind: "exact" as const, preset: null, startTime, endTime: null, sortOrder })) }],
      browserReminderEnabled: false, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true } });
  await ensureLocalOccurrencesFresh(profile, now);
  await tauriBridge.invoke("auth_record_account_metadata", { hostedUserId: USER, email: null, authenticatedAt: now.toString() });
  const snapshot = await localCommand("readImportSnapshot", { profileId: profile.id });
  const entities = portabilityEntities(snapshot);
  const fingerprint = accountSyncFingerprint({ entities });
  const feed = new FakeFeed(entities);
  const events: Events = [];
  const faults = { next: null as Fault | null, unavailable: false };
  const clock = { offsetMs: 0 };
  const ports = (): AccountSyncPorts => ({
    clock: testClock(() => new Date(Date.now() + clock.offsetMs).toISOString()), crypto: testCrypto,
    log: { info: (event, detail) => events.push([event, detail]) }, store: macAccountStore(), http: feedHttp(feed, faults),
  });
  await tauriBridge.invoke("auth_begin_first_link", { hostedUserId: USER, choice: "ignore", attemptId: "delta-attempt", localFingerprint: fingerprint,
    hostedFingerprint: fingerprint, preAttemptBaselineJson: JSON.stringify({ entities }), createdAt: now.toString() });
  if (options.link === "runtime") {
    // The runtime's first link (B4): its baseline rows carry the local read's log mark and the hosted cursor.
    const firstLinkPorts = { ...ports(), firstLinkStore: {
      beginFirstLink: async () => { throw new Error("Not used."); },
      // `duringLink`: an edit after the link's local read and before its local commit.
      applyFirstLinkAccountSync: async (input: Record<string, unknown>) => { await options.duringLink?.(profile.id); await localCommand("applyFirstLinkAccountSync", input as never); },
      createProtectedBackup: async () => { throw new Error("Not used."); }, readBehaviorLogFiles: async () => [],
    }, firstLinkHttp: { hasAppliedImport: async () => false, insertImportRun: async () => undefined, applyBehaviorLogImport: async () => ({}) } };
    const linked = await reconcileLocalFromHosted(firstLinkPorts, profile.id, USER, feed.snapshot(), snapshot, "ignore", "delta-attempt", fingerprint, fingerprint, null,
      JSON.stringify({ entities }));
    expect(linked).toHaveProperty("baseline");
  } else {
    await localCommand("applyFirstLinkAccountSync", { profileId: profile.id, hostedUserId: USER, choice: "ignore", attemptId: "delta-attempt",
      localFingerprint: fingerprint, hostedFingerprint: fingerprint, expectedRevision: snapshot.revision, idempotencyKey: "0".repeat(64), baselineFingerprint: fingerprint,
      baselineJson: JSON.stringify({ schemaVersion: 1, userId: USER, fingerprint, entities }), backupPath: null, completedAt: now.toString(), writes: [] });
  }
  const world = { mac, feed, events, faults, clock, ports, profileId: profile.id };
  if (options.link !== "runtime") {
    // A baseline from before SQLite 0035 has no rows and no cursor: the first round is full and records both (B4).
    await expect(synchronizeAccount(ports(), profile.id)).resolves.toMatchObject({ state: "current" });
    expect(rounds(events)).toEqual([{ mode: "full", reason: "no_cursor" }]);
    events.length = 0;
  }
  return world;
}

const sync = (world: RealWorld) => synchronizeAccount(world.ports(), world.profileId);
const deltaContext = async (world: RealWorld) => (await macSyncDeltaStore.readSyncDeltaContext({ profileId: world.profileId }))!;
const journalEntry = () => tauriBridge.invoke("auth_read_sync_journal") as Promise<DeltaSyncJournalEntry | null>;
const hostedNames = (world: RealWorld) => world.feed.list().filter((row) => row.kind === "category").map((row) => (row.value as { name: string }).name).sort();
const localNames = async (world: RealWorld) => (await localCommand("readCategories", { profileId: world.profileId })).map((row) => row.name).sort();
/** Converged: both copies hold the same categories, and the next round plans nothing (and is a delta round). */
async function expectConverged(world: RealWorld) {
  expect(await localNames(world)).toEqual(hostedNames(world));
  world.events.length = 0;
  const commits = world.feed.commits;
  await expect(sync(world)).resolves.toMatchObject({ state: "current" });
  expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
  expect(world.feed.commits).toBe(commits);
  const ctx = await deltaContext(world);
  expect(ctx).toMatchObject({ forceFull: false, cursor: { epoch: world.feed.epoch, seq: world.feed.seq } });
}

describe.skipIf(!process.env.CADENCE_SQLITE_CONTRACT)("delta rounds against the real store (Ticket 410)", () => {
  afterEach(async () => { await store?.destroy(); store = null; });

  it("a full round records the baseline rows, the log mark and the cursor; the next round is a delta round that syncs both sides", async () => {
    const world = await realWorldSetup();
    const ctx = await deltaContext(world);
    expect(ctx).toMatchObject({ forceFull: false, cursor: { epoch: world.feed.epoch, seq: world.feed.seq, contract: ACCOUNT_SYNC_CONTRACT }, logKeyCount: 0 });
    expect(ctx.digest).toBe(xorHex(world.feed.list().map(accountSyncRowHash)));
    expect(ctx.baselineRowCount).toBe(world.feed.rows.size);
    await editCategories({ intent: "create", name: "Travel" });
    const admin = world.feed.list().find((row) => row.kind === "category" && (row.value as { name: string }).name === "Admin")!;
    world.feed.write("category", admin.id, { name: "Office" });
    const seen: unknown[] = [];
    const ports = world.ports();
    const watched: AccountSyncPorts = { ...ports, http: { ...ports.http, applyAccountSyncPlan: async (payload) => { seen.push(await journalEntry()); return ports.http.applyAccountSyncPlan(payload); } } };
    await expect(synchronizeAccount(watched, world.profileId)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect(seen).toEqual([expect.objectContaining({ schemaVersion: 2, mode: "delta", profileId: world.profileId })]);
    await expect(journalEntry()).resolves.toBeNull();
    expect(world.feed.deltaApplies).toBe(1);
    expect(hostedNames(world)).toContain("Travel");
    expect(await localNames(world)).toContain("Office");
    expect((await deltaContext(world)).logKeyCount).toBe(0);
    await expectConverged(world);
  });

  it("closes W again at r on the real store: a time session started during the round joins W and reaches the account with its Occurrence", async () => {
    const world = await realWorldSetup();
    const profile = await localCommand("readProfile", {});
    const today = Temporal.Now.plainDateISO(profile.timezone).toString();
    const occurrences = await localCommand("readOccurrences", { profileId: world.profileId, startLocalDate: today, endLocalDate: today }) as { id: string; note: string | null }[];
    const target = occurrences[0]!;
    // The Occurrence is in W (its Note is logged); time tracking works on today's Timeline.
    await saveLocalOccurrenceNote(world.profileId, { occurrenceId: target.id, expectedNote: target.note ?? "", note: "Felt good" });
    const store = macSyncDeltaStore;
    let calls = 0;
    const ports = world.ports();
    const watched: AccountSyncPorts = { ...ports, store: { ...ports.store, delta: { ...store, readSyncRows: async (input) => {
      if (calls++ === 0) await trackLocalOccurrence(world.profileId, target.id, "start");
      return store.readSyncRows(input);
    } } } };
    const status = await synchronizeAccount(watched, world.profileId);
    expect(status, JSON.stringify([status, world.events])).toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect(calls).toBe(2);
    const session = world.feed.list().find((row) => row.kind === "time_session" && (row.value as { occurrence_id: string }).occurrence_id === target.id);
    expect(session).toBeDefined();
    expect(world.feed.rows.get(keyOf("occurrence", target.id))?.value).toMatchObject({ note: "Felt good" });
    expect((await deltaContext(world)).logKeyCount).toBe(0);
  });

  it("a round without seeds stores the read's head; nothing at all writes nothing", async () => {
    const world = await realWorldSetup();
    world.feed.bumpHead();
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect((await deltaContext(world)).cursor).toEqual({ epoch: world.feed.epoch, seq: world.feed.seq, contract: ACCOUNT_SYNC_CONTRACT });
    expect(world.feed.deltaApplies).toBe(0);
  });

  it("a key changed and changed back plans no write, and its log entries are compacted", async () => {
    const world = await realWorldSetup();
    const id = (await categoryId("Admin"))!;
    await editCategories({ intent: "update", category_id: id, name: "Office" });
    await editCategories({ intent: "update", category_id: id, name: "Admin" });
    expect((await deltaContext(world)).logKeyCount).toBeGreaterThan(0);
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect(world.feed.deltaApplies).toBe(0);
    expect((await deltaContext(world)).logKeyCount).toBe(0);
  });

  it("a delta reply row with value null deletes the baseline row; a tombstone for a key absent from B is a no-op", async () => {
    const world = await realWorldSetup();
    await editCategories({ intent: "create", name: "Travel" });
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    const id = (await categoryId("Travel"))!;
    expect((await macSyncDeltaStore.readSyncBaselineHashes({ profileId: world.profileId })).rows.some(([, rowId]) => rowId === id)).toBe(true);
    await editCategories({ intent: "delete", category_id: id, confirm_delete: "yes", expected_assignments: "[]" });
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(world.feed.rows.has(keyOf("category", id))).toBe(false);
    expect((await macSyncDeltaStore.readSyncBaselineHashes({ profileId: world.profileId })).rows.some(([, rowId]) => rowId === id)).toBe(false);
    world.feed.commit([{ kind: "category", id: crypto.randomUUID(), value: null }]);
    world.events.length = 0;
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect((await deltaContext(world)).cursor?.seq).toBe(world.feed.seq);
    expect((await deltaContext(world)).digest).toBe(xorHex(world.feed.list().map(accountSyncRowHash)));
    await expectConverged(world);
  });

  it.each([
    ["force_full", () => macSyncDeltaStore.recordSyncCheck({ forceFull: true })],
    ["resync_required", (world: RealWorld) => { world.feed.resync(); }],
    ["delta_unavailable", (world: RealWorld) => { world.faults.unavailable = true; }],
    // A kind of a later contract in the feed (the snapshot at this contract leaves it out).
    ["unknown_kind", (world: RealWorld) => { world.feed.changes.push({ kind: "future_kind" as AccountSyncEntity["kind"], id: "x", value: { id: "x" }, seq: ++world.feed.seq }); }],
  ] as const)("runs one full round for %s and converges", async (reason, cause) => {
    const world = await realWorldSetup();
    await editCategories({ intent: "create", name: "Travel" });
    await cause(world);
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "full", reason }]);
    expect(hostedNames(world)).toContain("Travel");
    world.faults.unavailable = false;
    await expectConverged(world);
  });

  it("replans once after a plain refusal, and runs full after a second (SYNC-08)", async () => {
    const world = await realWorldSetup();
    await editCategories({ intent: "create", name: "Travel" });
    const admin = world.feed.list().find((row) => row.kind === "category" && (row.value as { name: string }).name === "Admin")!;
    let moves = 1;
    world.feed.beforeDeltaApply = () => { if (moves-- > 0) world.feed.write("category", admin.id, { name: `Office ${moves}` }); };
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect(world.events.some(([event]) => event === "account_sync_delta_replan")).toBe(true);
    await expect(journalEntry()).resolves.toBeNull();
    await editCategories({ intent: "create", name: "Garden" });
    moves = 2;
    world.events.length = 0;
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "full", reason: "head_moved_twice" }]);
    world.feed.beforeDeltaApply = null;
    await expectConverged(world);
  });

  it("a refusal hinted account_sync_force_full sets force_full and runs full (I3)", async () => {
    const world = await realWorldSetup();
    await editCategories({ intent: "create", name: "Travel" });
    // A row changed without a feed entry: the account's W no longer matches this device's.
    const admin = world.feed.list().find((row) => row.kind === "category" && (row.value as { name: string }).name === "Admin")!;
    world.feed.beforeDeltaApply = () => { world.feed.rows.set(keyOf("category", admin.id), { ...admin, value: { ...admin.value as object, name: "Silent" } }); world.feed.beforeDeltaApply = null; };
    const check = vi.spyOn(macSyncDeltaStore, "recordSyncCheck");
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(check).toHaveBeenCalledWith({ forceFull: true });
    check.mockRestore();
    expect(rounds(world.events)).toEqual([{ mode: "full", reason: "hosted_force_full" }]);
    expect(await localNames(world)).toContain("Silent");
    await expectConverged(world);
  });

  describe("journal recovery (design §5.4)", () => {
    it("a stored reply: the hosted apply committed and the reply was lost; the next round replays it and finishes locally", async () => {
      const world = await realWorldSetup();
      await editCategories({ intent: "create", name: "Travel" });
      world.faults.next = "reply_lost";
      await expect(sync(world)).resolves.toEqual({ state: "offline" });
      expect(await journalEntry()).toMatchObject({ schemaVersion: 2, mode: "delta" });
      expect(world.feed.commits).toBe(1);
      world.events.length = 0;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      await expect(journalEntry()).resolves.toBeNull();
      expect(world.feed.commits).toBe(1);
      expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
      await expectConverged(world);
    });

    it("a late commit: the request reached the account after the error; the replay answers its receipt", async () => {
      const world = await realWorldSetup();
      await editCategories({ intent: "create", name: "Travel" });
      world.faults.next = "late";
      await expect(sync(world)).resolves.toEqual({ state: "offline" });
      world.feed.commitLate();
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.feed.commits).toBe(1);
      await expectConverged(world);
    });

    it("a definite refusal of the replay discards the entry and the round plans afresh", async () => {
      const world = await realWorldSetup();
      await editCategories({ intent: "create", name: "Travel" });
      world.faults.next = "not_committed";
      await expect(sync(world)).resolves.toEqual({ state: "offline" });
      const admin = world.feed.list().find((row) => row.kind === "category" && (row.value as { name: string }).name === "Admin")!;
      world.feed.write("category", admin.id, { name: "Office" });
      world.events.length = 0;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.events.some(([event]) => event === "sync_journal_delta_refused")).toBe(true);
      expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
      await expectConverged(world);
    });

    it("a refusal of the replay hinted account_sync_force_full discards the entry and sets force_full", async () => {
      const world = await realWorldSetup();
      await editCategories({ intent: "create", name: "Travel" });
      world.faults.next = "not_committed";
      await expect(sync(world)).resolves.toEqual({ state: "offline" });
      expect(await journalEntry()).toMatchObject({ schemaVersion: 2, mode: "delta" });
      // A row of W changed without a feed entry: the replay's W fingerprint no longer matches.
      const admin = world.feed.list().find((row) => row.kind === "category" && (row.value as { name: string }).name === "Admin")!;
      world.feed.rows.set(keyOf("category", admin.id), { ...admin, value: { ...admin.value as object, name: "Silent" } });
      const check = vi.spyOn(macSyncDeltaStore, "recordSyncCheck");
      world.events.length = 0;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(check).toHaveBeenCalledWith({ forceFull: true });
      check.mockRestore();
      await expect(journalEntry()).resolves.toBeNull();
      expect(world.events.some(([event]) => event === "sync_journal_delta_refused")).toBe(true);
      expect(rounds(world.events)).toEqual([{ mode: "full", reason: "force_full" }]);
      expect(await localNames(world)).toContain("Silent");
      await expectConverged(world);
    });

    it("a transport error on the replay keeps the entry", async () => {
      const world = await realWorldSetup();
      await editCategories({ intent: "create", name: "Travel" });
      world.faults.next = "not_committed";
      await expect(sync(world)).resolves.toEqual({ state: "offline" });
      const entry = await journalEntry();
      world.faults.next = "not_committed";
      await expect(sync(world)).resolves.toEqual({ state: "offline" });
      await expect(journalEntry()).resolves.toEqual(entry);
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      await expectConverged(world);
    });

    it("a refused local finish records the lost-reply baseline for W with force_full, and the next round is full", async () => {
      const world = await realWorldSetup();
      const admin = world.feed.list().find((row) => row.kind === "category" && (row.value as { name: string }).name === "Admin")!;
      world.feed.write("category", admin.id, { name: "Office" });
      await editCategories({ intent: "create", name: "Travel" });
      const ports = world.ports();
      const lost = vi.spyOn(macSyncDeltaStore, "recordSyncLostReply");
      // After the hosted commit, the row the round writes on this Mac changes (to the account's
      // value, so the full round after it finds no conflict).
      const watched: AccountSyncPorts = { ...ports, http: { ...ports.http, applyAccountSyncPlan: async (payload) => {
        const reply = await ports.http.applyAccountSyncPlan(payload);
        await editCategories({ intent: "update", category_id: admin.id, name: "Office" });
        return reply;
      } } };
      await expect(synchronizeAccount(watched, world.profileId)).resolves.toMatchObject({ state: "current" });
      expect(lost).toHaveBeenCalledTimes(1);
      expect(lost.mock.calls[0]![0].baselineRows).toContainEqual(expect.objectContaining({ kind: "category", id: admin.id }));
      lost.mockRestore();
      expect(rounds(world.events)).toEqual([{ mode: "full", reason: "local_finish_refused" }]);
      await expect(journalEntry()).resolves.toBeNull();
      expect(hostedNames(world)).toEqual(expect.arrayContaining(["Office", "Travel"]));
      await expectConverged(world);
    });

    it("a version-1 entry (Ticket 408) recovers as a full entry; the next round is full (no_cursor) and converges", async () => {
      const world = await realWorldSetup();
      await editCategories({ intent: "create", name: "Travel" });
      // A full round whose reply was lost, its entry rewritten as a build before Ticket 410 wrote it.
      world.faults.next = "reply_lost";
      await expect(synchronizeAccount(world.ports(), world.profileId, { deltaRounds: false })).resolves.toEqual({ state: "offline" });
      const fields = { ...(await journalEntry()) } as Record<string, unknown>;
      expect(fields).toMatchObject({ schemaVersion: 2, mode: "full" });
      delete fields.mode;
      await tauriBridge.invoke("auth_write_sync_journal", { entry: { ...fields, schemaVersion: 1 } });
      expect(await journalEntry()).toMatchObject({ schemaVersion: 1 });
      expect(world.feed.commits).toBe(1);
      world.events.length = 0;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      await expect(journalEntry()).resolves.toBeNull();
      expect(world.feed.commits).toBe(1);
      expect(world.feed.deltaApplies).toBe(0);
      expect(rounds(world.events)).toEqual([{ mode: "full", reason: "no_cursor" }]);
      expect(hostedNames(world)).toContain("Travel");
      await expectConverged(world);
    });
  });

  describe("audits (design §5.6, SYNC-07)", () => {
    it("checks the hosted digest when the read shows head == cursor, and a mismatch sets force_full and records an event", async () => {
      const world = await realWorldSetup();
      // The full round recorded no digest check yet: the first delta round with nothing new audits.
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.feed.digestReads).toBe(1);
      const checkedAt = (await deltaContext(world)).digestCheckedAt;
      expect(checkedAt).not.toBeNull();
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.feed.digestReads).toBe(1);
      world.feed.tamperDigest = true;
      world.clock.offsetMs = 25 * 60 * 60 * 1000;
      world.events.length = 0;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.events.map(([event]) => event)).toContain("account_sync_digest_mismatch");
      expect(rounds(world.events)).toEqual([{ mode: "full", reason: "digest_mismatch" }]);
    });

    it("audits again when the last check is in the future (a clock that jumped back)", async () => {
      const world = await realWorldSetup();
      world.clock.offsetMs = 48 * 60 * 60 * 1000;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.feed.digestReads).toBe(1);
      world.clock.offsetMs = 0;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.feed.digestReads).toBe(2);
      world.clock.offsetMs = 60_000;
      await expect(sync(world)).resolves.toMatchObject({ state: "current" });
      expect(world.feed.digestReads).toBe(2);
    });
  });

  // §5.7, the pinning test: Rust's `local_entity_value` (the compare-and-set and settled-key
  // compaction) against TypeScript's `localAccountSyncEntity`. Every key of the store gets a log
  // entry above r and a baseline row composed by TypeScript; the store then deletes the entries
  // of every key whose stored row equals that baseline row in Rust. An entry left names a kind
  // whose two compositions drifted apart.
  it("pins Rust's local_entity_value to localAccountSyncEntity for every kind the store holds (§5.7)", async () => {
    const world = await realWorldSetup();
    const profile = await localCommand("readProfile", {});
    const today = Temporal.Now.plainDateISO(profile.timezone).toString();
    const [first, second] = await localCommand("readOccurrences", { profileId: world.profileId, startLocalDate: today, endLocalDate: today }) as { id: string; status: "unresolved"; behavior_id: string }[];
    await markLocalOccurrence(world.profileId, { occurrenceId: first!.id, expectedStatus: first!.status, nextStatus: "completed" });
    await trackLocalOccurrence(world.profileId, second!.id, "start");
    await saveLocalOccurrenceNote(world.profileId, { occurrenceId: second!.id, expectedNote: "", note: "Pinned" });
    const at = "2026-12-13T12:00:00.000000Z";
    const upsert = (kind: AccountSyncEntity["kind"], value: Record<string, Json>): AccountSyncWrite => ({ kind, id: value.id as string, operation: "upsert", expected: null, value });
    await localCommand("applyAccountSync", { profileId: world.profileId, writes: [
      upsert("place_label_settings", { id: "place_labels", enabled: true, retention: "1_year", enabled_at: at, marker_prompt_dismissed_at: null, updated_at: at }),
      upsert("place_marker", { id: "home", place_key: "h".repeat(43), latitude_e6: 40712776, longitude_e6: -74005974, accuracy_meters: 20, rule_version: "place-label-rules@1", recorded_at: at }),
      upsert("day_note", { id: crypto.randomUUID(), local_date: "2026-12-10", note: "Quiet day", revision: 1, created_at: at, updated_at: at }),
      upsert("period", { id: crypto.randomUUID(), label: "Holidays", start_on: "2026-12-20", end_on: null, note: null, revision: 1, created_at: at, updated_at: at }),
      upsert("note_shortcut_state", { id: first!.behavior_id, behavior_id: first!.behavior_id, enabled: true, entries: [], excluded_occurrence_ids: [], revision: 1, updated_at: at }),
      upsert("where_suggestion_dismissal", { id: first!.behavior_id, suggestion: "anywhere", rule_version: "where-suggestion-rules@1", dismissed_at: at }),
      upsert("completion_place_label", { id: first!.id, behavior_id: first!.behavior_id, local_date: today, label: "home", rule_version: "place-label-rules@1", recorded_at: at }),
      upsert("reminder_delivery", { id: crypto.randomUUID(), occurrence_id: second!.id, channel: "browser_push", status: "pending", scheduled_send_at: at,
        sent_at: null, error: null, processing_started_at: null, import_run_id: null, imported_intervention_id: null, created_at: at, updated_at: at }),
    ] });
    const entities = portabilityEntities(await localCommand("readImportSnapshot", { profileId: world.profileId }));
    const keys = accountSyncSortedKeys(entities.map(({ kind, id }): AccountSyncKey => [kind, id]));
    const kinds = [...new Set(keys.map(([kind]) => kind))].sort();
    expect(kinds).toEqual(expect.arrayContaining(["behavior", "category", "completion_place_label", "configuration_event", "day_note", "definition_event",
      "note_shortcut_state", "occurrence", "period", "place_label_settings", "place_marker", "profile", "reminder_delivery", "schedule", "schedule_slot",
      "status_event", "time_session", "where_suggestion_dismissal"]));
    const before = await deltaContext(world);
    await macSyncDeltaStore.appendSyncLog({ keys, auditedAt: new Date().toISOString() });
    const { rows } = await macSyncDeltaStore.readSyncRows({ profileId: world.profileId, keys, sinceMark: before.logMark });
    const baselineRows = rows.map((row) => {
      const entity = localAccountSyncEntity(row.kind, row.local);
      return { kind: row.kind, id: row.id, value: entity.value, rowHash: accountSyncRowHash(entity) };
    });
    // The TypeScript composition of each raw row is the planner's local entity.
    expect(baselineRows.map(({ kind, id, value }) => ({ kind, id, value }))).toEqual(accountSyncSortedKeys(keys).map(([kind, id]) => entities.find((row) => row.kind === kind && row.id === id)));
    await macSyncDeltaStore.applyAccountSyncDelta({ profileId: world.profileId, hostedUserId: USER, expectedToken: before.token, expectedCursor: before.cursor!,
      localWrites: [], logMark: before.logMark, workingKeys: keys, baselineRows, cursor: before.cursor!, token: "b".repeat(64), outboxHighWater: before.outboxHighWater,
      completedAt: new Date().toISOString() });
    const after = await deltaContext(world);
    expect(after.logKeys).toEqual([]);
  });

  it("the first round after a first link is a delta round over the edits made since the link's local read", async () => {
    const world = await realWorldSetup({ link: "runtime" });
    const ctx = await deltaContext(world);
    expect(ctx).toMatchObject({ forceFull: false, cursor: { epoch: world.feed.epoch, seq: world.feed.seq, contract: ACCOUNT_SYNC_CONTRACT }, logKeyCount: 0 });
    await editCategories({ intent: "create", name: "Travel" });
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect(hostedNames(world)).toContain("Travel");
    await expectConverged(world);
  });

  it("the first round after a first link is a delta round over an edit made during the link (a day note has no revision guard)", async () => {
    const note = "Saved during the link";
    const world = await realWorldSetup({ link: "runtime", duringLink: async (profileId) => {
      await saveLocalDayNote(profileId, { localDate: "2026-12-10", expectedNote: "", note }, Temporal.Now.instant());
    } });
    // The link compacted the log at the mark it read before the local rows: the day note's entry stays.
    const ctx = await deltaContext(world);
    expect(ctx).toMatchObject({ forceFull: false, cursor: { epoch: world.feed.epoch, seq: world.feed.seq, contract: ACCOUNT_SYNC_CONTRACT } });
    expect(ctx.logKeys.map(([kind]) => kind)).toContain("day_note");
    expect(world.feed.list().some((row) => row.kind === "day_note")).toBe(false);
    await expect(sync(world)).resolves.toMatchObject({ state: "current" });
    expect(rounds(world.events)).toEqual([{ mode: "delta", state: "current" }]);
    expect(world.feed.list().find((row) => row.kind === "day_note")?.value).toMatchObject({ local_date: "2026-12-10", note });
    expect((await deltaContext(world)).logKeyCount).toBe(0);
    await expectConverged(world);
  });
});
