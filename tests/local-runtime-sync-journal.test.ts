import { describe, expect, it } from "vitest";
import { sha256 } from "@cadence/core/hash";
import { accountSyncFingerprint, type AccountSyncEntity, type AccountSyncWrite } from "@cadence/core/resolvers/account-sync.resolver";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { planAccountSync, portabilityEntities, recoverSyncJournal, synchronizeAccount } from "@cadence/local-runtime/account-sync";
import { canonicalJson } from "@cadence/local-runtime/canonical-json";
import type { AccountSyncContext, AccountSyncPorts } from "@cadence/local-runtime/ports";
import { createMemorySyncJournal, type SyncJournalPort } from "@cadence/local-runtime/sync-journal";
import { emptyPortabilitySnapshot } from "./helpers/portability-fixture";

// Ticket 408 (IOS-190e): the persisted two-commit sync journal. Each test crashes the round at
// one step, "restarts" (new ports over the same stores and the same durable journal), and checks
// that the next sync converges with no duplicate and no lost write.

const NOW = "2026-12-01T15:00:00.000Z";
/** Stored rows carry the planner's normalized timestamps, as both real stores do. */
const STORED_AT = "2026-12-01T15:00:00.000000Z";
const USER = "hosted-user";
const PROFILE = "local-profile";
const STALE = "Account synchronization started from a stale baseline.";

type Category = PortabilitySnapshot["categories"][number];
const category = (id: string, name: string): Category => ({ id, user_id: PROFILE, name, description: null, sort_order: 0, created_at: STORED_AT, updated_at: STORED_AT });
/** A row as the planner compares it: the owner column is not synchronized. */
const value = (row: unknown) => canonicalJson(row && typeof row === "object" && !Array.isArray(row)
  ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== "user_id")) : row);

/** The Mac: a portability snapshot of categories, writes compared with their expected rows in one transaction. */
class FakeMac {
  snapshot: PortabilitySnapshot;
  baseline: { fingerprint: string; json: string };
  applies = 0;
  /** Row writes the Mac applied, over every commit. */
  rowWrites = 0;
  completes = 0;
  constructor(categories: Category[]) {
    this.snapshot = { ...emptyPortabilitySnapshot(), categories };
    const entities = portabilityEntities(this.snapshot);
    this.baseline = { fingerprint: accountSyncFingerprint({ entities }), json: JSON.stringify({ entities }) };
  }
  entities() { return portabilityEntities(this.snapshot); }
  names() { return Object.fromEntries(this.snapshot.categories.map((row) => [row.id, row.name])); }
  context(): AccountSyncContext {
    return { hostedUserId: USER, baselineFingerprint: this.baseline.fingerprint, baselineJson: this.baseline.json, outboxHighWater: 1, tombstones: [] };
  }
  apply(writes: readonly AccountSyncWrite[]) {
    const current = new Map(this.entities().map((row) => [`${row.kind}:${row.id}`, row.value]));
    for (const write of writes) {
      if (write.kind !== "category") throw new Error(`Unexpected local write ${write.kind}.`);
      if (value(current.get(`${write.kind}:${write.id}`) ?? null) !== value(write.expected)) throw new Error("An account sync write target changed.");
    }
    let categories = [...this.snapshot.categories];
    for (const write of writes) {
      categories = categories.filter((row) => row.id !== write.id);
      if (write.operation === "upsert") categories.push(write.value as unknown as Category);
    }
    this.snapshot = { ...this.snapshot, categories };
    this.applies += 1;
    this.rowWrites += writes.length;
  }
}

/** The account: entities, one receipt per idempotency key, a replay answers the first result. */
class FakeAccount {
  entities: AccountSyncEntity[];
  receipts = new Map<string, { result_fingerprint: string; created_at: string; result: unknown }>();
  /** Row writes the account applied, over every commit. */
  rowWrites = 0;
  commits = 0;
  constructor(entities: AccountSyncEntity[]) { this.entities = entities; }
  envelope() { return { schemaVersion: 1, userId: USER, fingerprint: accountSyncFingerprint({ entities: this.entities }), entities: this.entities }; }
  names() { return Object.fromEntries(this.entities.filter(({ kind }) => kind === "category").map((row) => [row.id, (row.value as { name: string }).name])); }
  apply(payload: Record<string, unknown>) {
    const key = payload.idempotencyKey as string;
    const prior = this.receipts.get(key);
    if (prior) return prior.result;
    const plan = payload.plan as { writes: AccountSyncWrite[]; mergedFingerprint: string };
    const current = new Map(this.entities.map((row) => [`${row.kind}:${row.id}`, row.value]));
    for (const write of plan.writes) {
      if (value(current.get(`${write.kind}:${write.id}`) ?? null) !== value(write.expected)) throw new Error("Hosted write target changed.");
    }
    for (const write of plan.writes) {
      this.entities = this.entities.filter((row) => row.kind !== write.kind || row.id !== write.id);
      if (write.operation === "upsert") this.entities.push({ kind: write.kind, id: write.id, value: write.value! });
    }
    const envelope = this.envelope();
    if (envelope.fingerprint !== plan.mergedFingerprint) throw new Error("Merged fingerprint mismatch.");
    const result = { status: "applied", fingerprint: envelope.fingerprint, snapshot: envelope };
    this.receipts.set(key, { result_fingerprint: envelope.fingerprint, created_at: NOW, result });
    this.commits += 1;
    this.rowWrites += plan.writes.length;
    return result;
  }
}

type Crash = "before_hosted" | "hosted_rejected" | "hosted_reply_lost" | "before_local" | "local_rejected" | "local_committed";

function ports(mac: FakeMac, account: FakeAccount, journal: SyncJournalPort, crash?: Crash): AccountSyncPorts {
  let armed = crash;
  const fire = (point: Crash) => { if (armed !== point) return false; armed = undefined; return true; };
  return {
    clock: { now: () => NOW, setTimer: (delay, callback) => setTimeout(callback, delay), clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>) },
    crypto: { randomId: () => "00000000-0000-4000-8000-000000000001", random: () => 0.5, sha256 },
    store: {
      readAccountSyncContext: async () => mac.context(),
      readImportSnapshot: async () => mac.snapshot,
      validateAccountSyncSnapshot: async () => undefined,
      readDayNoteCheckpoints: async () => [],
      stageDayNoteCheckpoint: async () => undefined,
      applyAccountSync: async ({ writes }) => {
        if (fire("local_rejected")) throw new Error("Injected crash before the local commit.");
        mac.apply(writes);
        if (fire("local_committed")) throw new Error("Injected crash after the local commit.");
      },
      completeAccountSync: async (input) => {
        if (input.expectedBaselineFingerprint !== mac.baseline.fingerprint) throw new Error(STALE);
        mac.baseline = { fingerprint: input.baselineFingerprint, json: input.baselineJson };
        mac.completes += 1;
      },
      journal,
    },
    http: {
      readAccountSyncSnapshot: async () => account.envelope(),
      applyAccountSyncPlan: async (payload) => {
        if (fire("before_hosted")) throw new Error("Injected crash before the hosted call.");
        if (fire("hosted_rejected")) throw new TypeError("fetch failed");
        const result = account.apply(payload);
        if (fire("hosted_reply_lost")) throw new TypeError("fetch failed");
        if (fire("before_local")) throw new Error("Injected crash after the hosted commit.");
        return result;
      },
      readApplyReceipt: async ({ idempotencyKey }) => {
        const receipt = account.receipts.get(idempotencyKey);
        return receipt ? { result_fingerprint: receipt.result_fingerprint, created_at: receipt.created_at } : null;
      },
      authErrorCode: async () => undefined,
    },
  };
}

/** The Mac renamed "mac"; the account renamed "web". The plan writes "mac" to the account and "web" to the Mac. */
function world() {
  const mac = new FakeMac([category("mac", "Home"), category("web", "Work")]);
  const account = new FakeAccount(portabilityEntities({ ...emptyPortabilitySnapshot(), categories: [category("mac", "Home"), category("web", "Work")] }));
  mac.snapshot = { ...mac.snapshot, categories: [category("mac", "Household"), category("web", "Work")] };
  account.entities = portabilityEntities({ ...emptyPortabilitySnapshot(), categories: [category("mac", "Home"), category("web", "Office")] });
  return { mac, account, journal: createMemorySyncJournal({ durable: true }) };
}
const converged = { mac: "Household", web: "Office" };

/** After the crash and a restart: one more sync converges, and a sync after it has nothing to write. */
async function expectConverges({ mac, account, journal }: ReturnType<typeof world>) {
  await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
  expect(journal.entry).toBeNull();
  expect(mac.names()).toEqual(converged);
  expect(account.names()).toEqual(converged);
  // No duplicate: the account took the Mac's rename once, and the Mac took the account's once.
  expect(account.rowWrites).toBe(1);
  expect(mac.rowWrites).toBe(1);
  const next = await planAccountSync(ports(mac, account, journal), PROFILE);
  expect(next.plan.conflicts).toEqual([]);
  expect(next.plan.hostedWrites).toEqual([]);
  expect(next.plan.localWrites).toEqual([]);
}

describe("the persisted two-commit sync journal (Ticket 408)", () => {
  it("journals both stores' writes, the merged result and the idempotency key before the hosted call, and clears them after the Mac records the result", async () => {
    const state = world();
    const seen: unknown[] = [];
    const base = ports(state.mac, state.account, state.journal);
    const watched: AccountSyncPorts = { ...base, http: { ...base.http, applyAccountSyncPlan: async (payload) => { seen.push(state.journal.entry); return base.http.applyAccountSyncPlan(payload); } } };
    await expect(synchronizeAccount(watched, PROFILE)).resolves.toMatchObject({ state: "current" });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      schemaVersion: 1, accountLinkId: USER, profileId: PROFILE, idempotencyKey: expect.stringMatching(/^[a-f0-9]{64}$/), mergedFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
      localWrites: [expect.objectContaining({ kind: "category", id: "web" })], hostedWrites: [expect.objectContaining({ kind: "category", id: "mac" })],
      localRows: [expect.objectContaining({ id: "web", value: expect.objectContaining({ name: "Work" }) })], firstLink: false,
    });
    expect(state.journal.entry).toBeNull();
    expect(state.mac.names()).toEqual(converged);
  });

  it("crash before the hosted call: no receipt, so the entry is discarded and the sync plans afresh", async () => {
    const state = world();
    await expect(synchronizeAccount(ports(state.mac, state.account, state.journal, "before_hosted"), PROFILE)).resolves.toMatchObject({ state: "failed" });
    expect(state.journal.entry).not.toBeNull();
    expect(state.account.commits).toBe(0);
    await expectConverges(state);
  });

  it("crash during the hosted call that did not commit: the same", async () => {
    const state = world();
    await expect(synchronizeAccount(ports(state.mac, state.account, state.journal, "hosted_rejected"), PROFILE)).resolves.toEqual({ state: "offline" });
    expect(state.account.commits).toBe(0);
    await expectConverges(state);
  });

  it("crash during the hosted call that committed (the reply was lost): the Mac finishes its apply from the journal", async () => {
    const state = world();
    await expect(synchronizeAccount(ports(state.mac, state.account, state.journal, "hosted_reply_lost"), PROFILE)).resolves.toEqual({ state: "offline" });
    expect(state.account.commits).toBe(1);
    expect(state.mac.names()).toEqual({ mac: "Household", web: "Work" });
    await expect(recoverSyncJournal(ports(state.mac, state.account, state.journal))).resolves.toBe(true);
    // Finished from the entry: the account's rename is on the Mac and the baseline is the merged result.
    expect(state.mac.names()).toEqual(converged);
    expect(state.mac.baseline.fingerprint).toBe(accountSyncFingerprint({ entities: state.account.entities }));
    await expectConverges(state);
  });

  it("crash after the hosted commit, before the local apply: the same", async () => {
    const state = world();
    await expect(synchronizeAccount(ports(state.mac, state.account, state.journal, "before_local"), PROFILE)).resolves.toMatchObject({ state: "failed" });
    expect(state.mac.applies).toBe(0);
    await expectConverges(state);
  });

  it("crash during the local apply, before it committed: the same", async () => {
    const state = world();
    await expect(synchronizeAccount(ports(state.mac, state.account, state.journal, "local_rejected"), PROFILE)).resolves.toMatchObject({ state: "failed" });
    expect(state.account.commits).toBe(1);
    expect(state.mac.applies).toBe(0);
    await expectConverges(state);
  });

  it("crash after the local apply committed, before the result was recorded: the replayed writes are refused, the lost-reply baseline is recorded, and nothing is written twice", async () => {
    const state = world();
    await expect(synchronizeAccount(ports(state.mac, state.account, state.journal, "local_committed"), PROFILE)).resolves.toMatchObject({ state: "failed" });
    expect(state.mac.names()).toEqual(converged);
    expect(state.mac.completes).toBe(0);
    await expectConverges(state);
  });

  it("a person's edit made after the crash still syncs: a refused replay falls back to the lost-reply baseline", async () => {
    const state = world();
    await synchronizeAccount(ports(state.mac, state.account, state.journal, "before_local"), PROFILE);
    // The person renames the row the plan still had to write here.
    state.mac.snapshot = { ...state.mac.snapshot, categories: [category("mac", "Household"), category("web", "Workshop")] };
    await expect(recoverSyncJournal(ports(state.mac, state.account, state.journal))).resolves.toBe(true);
    expect(state.mac.names()).toEqual({ mac: "Household", web: "Workshop" });
    // The next plan sees the person's edit against the Mac's old version, and the account's rename: one review, nothing lost.
    const next = await planAccountSync(ports(state.mac, state.account, state.journal), PROFILE);
    expect(next.plan.conflicts).toMatchObject([{ kind: "category", id: "web", local: expect.objectContaining({ name: "Workshop" }), hosted: expect.objectContaining({ name: "Office" }) }]);
  });

  it("discards an entry whose baseline moved on, without writing the Mac", async () => {
    const state = world();
    await synchronizeAccount(ports(state.mac, state.account, state.journal, "before_local"), PROFILE);
    state.mac.baseline = { ...state.mac.baseline, fingerprint: "f".repeat(64) };
    await expect(recoverSyncJournal(ports(state.mac, state.account, state.journal))).resolves.toBe(false);
    expect(state.journal.entry).toBeNull();
    expect(state.mac.applies).toBe(0);
  });

  it("without a durable journal keeps Ticket 406's rule: the merged rows, with this Mac's version of the rows still to write", async () => {
    const state = { ...world(), journal: createMemorySyncJournal() };
    await synchronizeAccount(ports(state.mac, state.account, state.journal, "before_local"), PROFILE);
    await expect(recoverSyncJournal(ports(state.mac, state.account, state.journal))).resolves.toBe(true);
    expect(state.mac.applies).toBe(0);
    const baseline = JSON.parse(state.mac.baseline.json) as { entities: AccountSyncEntity[] };
    expect(baseline.entities.find(({ id }) => id === "web")?.value).toMatchObject({ name: "Work" });
    expect(baseline.entities.find(({ id }) => id === "mac")?.value).toMatchObject({ name: "Household" });
    await expectConverges(state);
  });

  it("a non-durable journal forgets its entry on restart; the next sync then plans afresh against the committed account", async () => {
    const state = { ...world(), journal: createMemorySyncJournal() };
    await synchronizeAccount(ports(state.mac, state.account, state.journal, "hosted_reply_lost"), PROFILE);
    state.journal.forget();
    await expectConverges(state);
  });
});
