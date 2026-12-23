import { Temporal } from "@js-temporal/polyfill";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "@cadence/core/hash";
import { accountSyncFingerprint, type AccountSyncEntity, type AccountSyncWrite } from "@cadence/core/resolvers/account-sync.resolver";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { applyHostedAccountSync, planAccountSync, portabilityEntities, recoverSyncJournal, synchronizeAccount, synchronizeReviewedAccount } from "@cadence/local-runtime/account-sync";
import { canonicalJson } from "@cadence/local-runtime/canonical-json";
import type { AccountSyncContext, AccountSyncPorts } from "@cadence/local-runtime/ports";
import { createMemorySyncJournal, type SyncJournalPort } from "@cadence/local-runtime/sync-journal";
import { emptyPortabilitySnapshot } from "./helpers/portability-fixture";
import { MacStore, type NativeFault } from "./helpers/sync-chaos/mac-store";
import { tauriBridge } from "./helpers/sync-chaos/tauri-bridge";
import { macAccountStore } from "../apps/desktop/src/account/account-sync";
import { createLocalCategoryAction } from "../apps/desktop/src/local-category.service";
import { localCommand } from "../apps/desktop/src/local-store";
import { categorySnapshot } from "@cadence/core/services/category.service";

// The contract-binary run (Ticket 414) gives the Mac's real ports the real SQLite store.
vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});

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
  ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== "user_id").map(([key, item]) => [
    key, key.endsWith("_at") && typeof item === "string" ? Temporal.Instant.from(item).toString({ fractionalSecondDigits: 6 }) : item,
  ])) : row);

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
      if (value(current.get(`${write.kind}:${write.id}`) ?? null) !== value(write.expected)) throw new Error("A local record changed after sync planning.");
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

/** The account: entities, one receipt per idempotency key, enforcing Postgres's permanent receipt checks. */
class FakeAccount {
  entities: AccountSyncEntity[];
  receipts = new Map<string, { result_fingerprint: string; created_at: string; requestSignature: string; result: unknown }>();
  /** Row writes the account applied, over every commit. */
  rowWrites = 0;
  commits = 0;
  constructor(entities: AccountSyncEntity[]) { this.entities = entities; }
  envelope() { return { schemaVersion: 1, userId: USER, fingerprint: accountSyncFingerprint({ entities: this.entities }), entities: this.entities }; }
  names() { return Object.fromEntries(this.entities.filter(({ kind }) => kind === "category").map((row) => [row.id, (row.value as { name: string }).name])); }
  apply(payload: Record<string, unknown>) {
    const key = payload.idempotencyKey as string;
    const requestSignature = canonicalJson({
      baselineFingerprint: payload.baselineFingerprint,
      localFingerprint: payload.localFingerprint,
      hostedFingerprint: payload.hostedFingerprint,
      planFingerprint: payload.planFingerprint,
      attemptedAt: payload.attemptedAt,
    });
    const prior = this.receipts.get(key);
    if (prior) {
      if (prior.requestSignature !== requestSignature) {
        throw Object.assign(new Error("The account synchronization idempotency key was reused with another request."), { code: "22023" });
      }
      if (this.envelope().fingerprint !== prior.result_fingerprint) {
        throw Object.assign(new Error("The account changed after this synchronization receipt."), { code: "P0001" });
      }
      return prior.result;
    }
    const plan = payload.plan as { writes: AccountSyncWrite[]; mergedFingerprint: string };
    if (this.envelope().fingerprint !== payload.hostedFingerprint) {
      throw Object.assign(new Error("The hosted account changed during synchronization."), { code: "P0001" });
    }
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
    this.receipts.set(key, { result_fingerprint: envelope.fingerprint, created_at: NOW, requestSignature, result });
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
    crypto: { randomId: () => crypto.randomUUID(), random: () => 0.5, sha256 },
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
      schemaVersion: 2, mode: "full", accountLinkId: USER, profileId: PROFILE, idempotencyKey: expect.stringMatching(/^[a-f0-9]{64}$/), mergedFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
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

  it("legacy split store crash after the local apply committed, before the result was recorded: the replayed writes are refused, the lost-reply baseline is recorded, and nothing is written twice", async () => {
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

function singleCategoryWorld(name = "Alpha") {
  const initial = [category("c1", name)];
  const mac = new FakeMac(initial);
  const account = new FakeAccount(portabilityEntities({ ...emptyPortabilitySnapshot(), categories: initial }));
  return { mac, account, journal: createMemorySyncJournal({ durable: true }) };
}

describe("atomic full-sync finish (Ticket 430)", () => {
  function tear() {
    const { mac, account, journal } = singleCategoryWorld();
    account.entities = portabilityEntities({ ...mac.snapshot, categories: [category("c1", "Beta")] });
    const base = ports(mac, account, journal);
    const finish = vi.fn<NonNullable<AccountSyncPorts["store"]["finishAccountSync"]>>(async (input) => {
      if (input.expectedBaselineFingerprint !== mac.baseline.fingerprint) throw new Error(STALE);
      mac.apply(input.localWrites);
      mac.baseline = { fingerprint: input.baselineFingerprint, json: input.baselineJson };
      await journal.clear(input.idempotencyKey);
    });
    const atomic = { ...base, store: { ...base.store, finishAccountSync: finish, applyAccountSync: vi.fn(base.store.applyAccountSync) } };
    const edit = (name: string) => { mac.snapshot = { ...mac.snapshot, categories: [category("c1", name)] }; };
    return { mac, account, journal, atomic, finish, edit };
  }

  it("crashing before finish leaves Alpha intact and a later edit conflicts with Beta at recovery", async () => {
    const { mac, account, journal, atomic, finish, edit } = tear();
    const initial = mac.baseline;
    finish.mockRejectedValueOnce(new Error("Crash before finish"));
    await expect(synchronizeAccount(atomic, PROFILE)).resolves.toMatchObject({ state: "failed" });
    expect(mac.names()).toEqual({ c1: "Alpha" });
    expect(mac.baseline).toEqual(initial);
    expect(journal.entry).not.toBeNull();
    edit("Gamma");
    await expect(synchronizeAccount(atomic, PROFILE)).resolves.toEqual({ state: "conflict", count: 1 });
    expect(mac.names()).toEqual({ c1: "Gamma" });
    expect(account.names()).toEqual({ c1: "Beta" });
    expect(mac.completes).toBe(1);
    expect(journal.entry).toBeNull();

    const review = await planAccountSync(atomic, PROFILE);
    await expect(synchronizeReviewedAccount(atomic, PROFILE, review.inputs, [{ kind: "category", id: "c1", choice: "hosted" }]))
      .resolves.toMatchObject({ state: "current" });
    expect(finish).toHaveBeenCalledTimes(3);
    expect(atomic.store.applyAccountSync).not.toHaveBeenCalled();
    expect(mac.completes).toBe(1);
    expect(mac.names()).toEqual({ c1: "Beta" });
    expect(journal.entry).toBeNull();
  });

  it("losing the finish reply preserves an exact Beta to Alpha edit on the next sync", async () => {
    const { mac, account, journal, atomic, finish, edit } = tear();
    const lost = { ...atomic, store: { ...atomic.store, finishAccountSync: async (input: Parameters<typeof finish>[0]) => {
      await finish(input);
      throw new Error("Lost IPC reply");
    } } };
    await expect(synchronizeAccount(lost, PROFILE)).resolves.toEqual({ state: "failed", message: "Lost IPC reply" });
    expect(mac.names()).toEqual({ c1: "Beta" });
    expect(mac.baseline.fingerprint).toBe(account.envelope().fingerprint);
    expect(journal.entry).toBeNull();
    edit("Alpha");
    await expect(recoverSyncJournal(atomic)).resolves.toBe(false);
    await expect(synchronizeAccount(atomic, PROFILE)).resolves.toMatchObject({ state: "current" });
    expect(mac.names()).toEqual({ c1: "Alpha" });
    expect(account.names()).toEqual({ c1: "Alpha" });
  });

  it.each(["SQLite lock is unavailable.", "disk I/O error", "constraint failed"])("keeps the journal and baseline on %s", async (message) => {
    const { mac, journal, atomic, finish } = tear();
    const initial = mac.baseline;
    finish.mockRejectedValueOnce(new Error("Crash before finish"));
    await synchronizeAccount(atomic, PROFILE);
    const pending = journal.entry;
    expect(pending).not.toBeNull();
    finish.mockRejectedValueOnce(new Error(message));
    await expect(recoverSyncJournal(atomic)).rejects.toThrow(message);
    expect(journal.entry).toEqual(pending);
    expect(mac.baseline).toEqual(initial);
    expect(mac.completes).toBe(0);
    await expect(recoverSyncJournal(atomic)).resolves.toBe(true);
    expect(mac.names()).toEqual({ c1: "Beta" });
    expect(journal.entry).toBeNull();
  });

  it("discards only the stale attempt when the baseline moved before the atomic finish", async () => {
    const { mac, journal, atomic, finish } = tear();
    finish.mockRejectedValueOnce(new Error("Crash before finish"));
    await synchronizeAccount(atomic, PROFILE);
    mac.baseline = { ...mac.baseline, fingerprint: "f".repeat(64) };
    await expect(recoverSyncJournal(atomic)).resolves.toBe(false);
    expect(finish).toHaveBeenCalledTimes(2);
    expect(mac.applies).toBe(0);
    expect(mac.completes).toBe(0);
    expect(journal.entry).toBeNull();
  });
});

describe("per-attempt full-sync identity and receipt recovery (Ticket 428)", () => {

  it("repeated Alpha -> Beta -> Alpha -> Beta full syncs mint distinct attempt keys and never collide with permanent receipts", async () => {
    const { mac, account, journal } = singleCategoryWorld("Alpha");
    let tick = 0;
    const makePorts = (): AccountSyncPorts => ({
      ...ports(mac, account, journal),
      clock: { now: () => `2026-12-01T15:00:0${++tick}.000Z`, setTimer: (d, cb) => setTimeout(cb, d), clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) },
    });

    for (const nextName of ["Beta", "Alpha", "Beta", "Alpha"]) {
      mac.snapshot = { ...mac.snapshot, categories: [category("c1", nextName)] };
      const status = await synchronizeAccount(makePorts(), PROFILE);
      expect(status).toMatchObject({ state: "current" });
      expect(mac.names()).toEqual({ c1: nextName });
      expect(account.names()).toEqual({ c1: nextName });
      expect(journal.entry).toBeNull();
    }
    expect(account.receipts.size).toBe(4);
  });

  it("clears the full sync journal on a definite hosted refusal and never matches a historical receipt for the same merged fingerprint", async () => {
    const { mac, account, journal } = singleCategoryWorld("Alpha");
    // Step 1: Alpha -> Beta (leaves a permanent receipt with result_fingerprint = fp(Beta)).
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Beta")] };
    await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
    // Step 2: Beta -> Alpha.
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Alpha")] };
    await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
    // Step 3: Local edits back to Beta, while hosted refuses with P0001 ("The hosted account changed during synchronization.").
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Beta")] };
    const base = ports(mac, account, journal);
    const refusing: AccountSyncPorts = {
      ...base,
      http: {
        ...base.http,
        applyAccountSyncPlan: async () => {
          throw Object.assign(new Error("The hosted account changed during synchronization."), { code: "P0001" });
        },
      },
    };
    await expect(synchronizeAccount(refusing, PROFILE)).resolves.toEqual({ state: "failed", message: "The hosted account changed during synchronization." });
    // Definite refusal cleared the journal immediately so recovery never runs against an uncommitted attempt.
    expect(journal.entry).toBeNull();
    // Next clean sync converges to Beta (not silently reverted to Alpha).
    await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
    expect(mac.names()).toEqual({ c1: "Beta" });
    expect(account.names()).toEqual({ c1: "Beta" });
  });

  it("network failure before hosted commit leaves a fresh-key journal entry that ignores historical receipts for the same merged fingerprint", async () => {
    const { mac, account, journal } = singleCategoryWorld("Alpha");
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Beta")] };
    await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Alpha")] };
    await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
    // Edit back to Beta, then hit a network failure before hosted commits.
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Beta")] };
    await expect(synchronizeAccount(ports(mac, account, journal, "hosted_rejected"), PROFILE)).resolves.toEqual({ state: "offline" });
    expect(journal.entry).not.toBeNull();
    // Recovery asks for this attempt's key (not the historical Beta receipt), sees no receipt, and clears the journal.
    await expect(recoverSyncJournal(ports(mac, account, journal))).resolves.toBe(false);
    expect(journal.entry).toBeNull();
    expect(account.names()).toEqual({ c1: "Alpha" });
    // Next sync pushes Beta cleanly.
    await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
    expect(mac.names()).toEqual({ c1: "Beta" });
    expect(account.names()).toEqual({ c1: "Beta" });
  });

  it("reviewed conflict syncs use fresh per-attempt keys and clear the journal on definite hosted refusal", async () => {
    const { mac, account, journal } = singleCategoryWorld("Alpha");
    // Produce a real historical receipt for Beta first.
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Beta")] };
    await expect(synchronizeAccount(ports(mac, account, journal), PROFILE)).resolves.toMatchObject({ state: "current" });
    // Concurrent edits: local -> Gamma, hosted -> Beta (keep local -> Gamma, then conflict again back to Beta).
    mac.snapshot = { ...mac.snapshot, categories: [category("c1", "Alpha")] };
    account.entities = portabilityEntities({ ...emptyPortabilitySnapshot(), categories: [category("c1", "Gamma")] });
    const planned = await planAccountSync(ports(mac, account, journal), PROFILE);
    expect(planned.plan.conflicts).toHaveLength(1);
    // Definite hosted refusal during reviewed sync clears the journal.
    const base = ports(mac, account, journal);
    const refusing: AccountSyncPorts = {
      ...base,
      http: {
        ...base.http,
        applyAccountSyncPlan: async () => {
          throw Object.assign(new Error("The hosted account changed during synchronization."), { code: "P0001" });
        },
      },
    };
    await expect(synchronizeReviewedAccount(refusing, PROFILE, planned.inputs, [{ kind: "category", id: "c1", choice: "local" }]))
      .resolves.toEqual({ state: "failed", message: "The hosted account changed during synchronization." });
    expect(journal.entry).toBeNull();
    // Re-apply succeeds cleanly with a fresh key and converges to Alpha.
    await expect(synchronizeReviewedAccount(ports(mac, account, journal), PROFILE, planned.inputs, [{ kind: "category", id: "c1", choice: "local" }]))
      .resolves.toMatchObject({ state: "current" });
    expect(mac.names()).toEqual({ c1: "Alpha" });
    expect(account.names()).toEqual({ c1: "Alpha" });
    expect(journal.entry).toBeNull();
  });

  it("day-note checkpoints use per-attempt keys so an uncommitted retry never matches an earlier receipt", async () => {
    const baseSnapshot = emptyPortabilitySnapshot();
    const note = (id: string, text: string) => ({
      id, user_id: PROFILE, local_date: "2026-12-01", note: text, revision: 1, created_at: STORED_AT, updated_at: STORED_AT,
    });
    const macNoteId = "29200000-0000-4000-8000-000000000201";
    const webNoteId = "29200000-0000-4000-8000-000000000202";
    const mac = new FakeMac([]);
    mac.snapshot = { ...baseSnapshot, dayNotes: [note(macNoteId, "Mac")] };
    const account = new FakeAccount(portabilityEntities({ ...baseSnapshot, dayNotes: [note(webNoteId, "Web")] }));
    const staged: Array<{ idempotencyKey: string; resultFingerprint: string }> = [];
    const journal = createMemorySyncJournal({ durable: true });
    const base = ports(mac, account, journal);
    const dayNotePorts: AccountSyncPorts = {
      ...base,
      store: {
        ...base.store,
        stageDayNoteCheckpoint: async ({ checkpoint }) => { staged.push(checkpoint); },
      },
      http: {
        ...base.http,
        applyAccountSyncPlan: async () => { throw new TypeError("fetch failed"); },
      },
    };
    const planned = await planAccountSync(dayNotePorts, PROFILE);
    expect(planned.plan.dayNoteCheckpoint).toBeDefined();
    await expect(applyHostedAccountSync(dayNotePorts, planned.inputs, planned.plan, NOW, { profileId: PROFILE })).rejects.toThrow("fetch failed");
    await expect(applyHostedAccountSync(dayNotePorts, planned.inputs, planned.plan, NOW, { profileId: PROFILE })).rejects.toThrow("fetch failed");
    expect(staged).toHaveLength(2);
    expect(staged[0]!.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(staged[1]!.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(staged[0]!.idempotencyKey).not.toBe(staged[1]!.idempotencyKey);
    expect(staged[0]!.idempotencyKey).not.toBe(planned.plan.idempotencyKey);
  });
});

// ---- Ticket 414: the same crash points against the real store (the contract binary) --------
// The Mac's ports are the app's (`macAccountStore`, Tauri commands answered by the
// `local-store-contract` binary over a SQLite file); the account is the fake above. A crash
// kills the binary (SIGKILL) and starts it again over the same file, so whatever survives is
// what SQLite committed: the journal entry, or not.

type RealCrash = Crash | "journal_write";

describe.skipIf(!process.env.CADENCE_SQLITE_CONTRACT)("the durable sync journal against the real store (Ticket 414)", () => {
  let store: MacStore | null = null;
  afterEach(async () => { await store?.destroy(); store = null; });

  /** A Mac linked to the account with a saved baseline: the first link of a store with only its seeded rows. */
  async function realWorld() {
    store = new MacStore("journal");
    await store.create();
    const mac = store;
    /** Commits of `auth_finish_sync_journal` that wrote rows, counted at SQLite (a lost reply still committed). */
    const local = { rowWrites: 0, commits: 0 };
    tauriBridge.invoke = async (command, args) => {
      const count = command === "auth_finish_sync_journal" && Array.isArray(args?.localWrites) ? args.localWrites.length : 0;
      try {
        const result = await mac.invoke(command, args);
        if (count) { local.commits += 1; local.rowWrites += count; }
        return result;
      } catch (error) {
        if (count && String(error).startsWith("Injected native fault after")) { local.commits += 1; local.rowWrites += count; }
        throw error;
      }
    };
    const profile = await localCommand("readProfile", {});
    await tauriBridge.invoke("auth_record_account_metadata", { hostedUserId: USER, email: null, authenticatedAt: NOW });
    const snapshot = await localCommand("readImportSnapshot", { profileId: profile.id });
    const entities = portabilityEntities(snapshot);
    const fingerprint = accountSyncFingerprint({ entities });
    await tauriBridge.invoke("auth_begin_first_link", { hostedUserId: USER, choice: "ignore", attemptId: "journal-attempt", localFingerprint: fingerprint,
      hostedFingerprint: fingerprint, preAttemptBaselineJson: JSON.stringify({ entities }), createdAt: NOW });
    await localCommand("applyFirstLinkAccountSync", { profileId: profile.id, hostedUserId: USER, choice: "ignore", attemptId: "journal-attempt",
      localFingerprint: fingerprint, hostedFingerprint: fingerprint, expectedRevision: snapshot.revision, idempotencyKey: "0".repeat(64), baselineFingerprint: fingerprint,
      baselineJson: JSON.stringify({ schemaVersion: 1, userId: USER, fingerprint, entities }), backupPath: null, completedAt: NOW, writes: [] });
    // The account renames "Admin"; the Mac adds "Travel". The plan writes "Travel" to the account and "Office" to the Mac.
    const admin = snapshot.categories.find((row) => row.name === "Admin")!;
    const account = new FakeAccount(entities.map((row) => row.kind === "category" && row.id === admin.id ? { ...row, value: { ...row.value as object, name: "Office" } } : row));
    const added = await createLocalCategoryAction(() => undefined)({ status: "idle", message: "" }, form({ intent: "create", name: "Travel", description: "",
      expected: categorySnapshot(await localCommand("readCategories", { profileId: profile.id })) }));
    expect(added.status).toBe("success");
    return { mac, account, profileId: profile.id, adminId: admin.id, local };
  }
  type RealWorld = Awaited<ReturnType<typeof realWorld>>;

  function form(fields: Record<string, string>) {
    const data = new FormData();
    for (const [key, item] of Object.entries(fields)) data.set(key, item);
    return data;
  }

  /** The app's ports over the real store; `crash` injects one crash at a step of the round. */
  function realPorts(world: RealWorld, crash?: RealCrash): AccountSyncPorts {
    const fault = (target: string, phase: NativeFault["phase"]) => world.mac.failNext({ target, phase, crash: true });
    if (crash === "journal_write") fault("auth_write_sync_journal", "before");
    if (crash === "before_local") fault("auth_finish_sync_journal", "before");
    if (crash === "local_committed") fault("auth_finish_sync_journal", "after");
    const hostedCrash = crash === "before_hosted" || crash === "hosted_rejected" || crash === "hosted_reply_lost" ? crash : undefined;
    const base = ports(new FakeMac([]), world.account, createMemorySyncJournal(), hostedCrash);
    const store = macAccountStore();
    return { ...base, store: crash === "local_rejected"
      ? { ...store, finishAccountSync: async () => { throw new Error("A local ownership, uniqueness, history, or data constraint rejected the transaction (injected)."); } }
      : store };
  }
  const journalEntry = () => tauriBridge.invoke("auth_read_sync_journal");
  const names = async (world: RealWorld) => Object.fromEntries((await localCommand("readCategories", { profileId: world.profileId }))
    .filter((row) => row.name === "Travel" || row.id === world.adminId).map((row) => [row.name === "Travel" ? "travel" : "admin", row.name]));
  const accountNames = (world: RealWorld) => Object.fromEntries(Object.entries(world.account.names())
    .filter(([id, name]) => name === "Travel" || id === world.adminId).map(([id, name]) => [id === world.adminId ? "admin" : "travel", name]));
  const realConverged = { admin: "Office", travel: "Travel" };

  async function expectRealConverges(world: RealWorld) {
    world.mac.clearFault();
    await expect(synchronizeAccount(realPorts(world), world.profileId)).resolves.toMatchObject({ state: "current" });
    await expect(journalEntry()).resolves.toBeNull();
    expect(await names(world)).toEqual(realConverged);
    expect(accountNames(world)).toEqual(realConverged);
    // Every write applied once: the account took the Mac's new category once, the Mac took the rename once.
    expect(world.account.rowWrites).toBe(1);
    expect(world.local).toEqual({ commits: 1, rowWrites: 1 });
    const next = await planAccountSync(realPorts(world), world.profileId);
    expect(next.plan.conflicts).toEqual([]);
    expect(next.plan.hostedWrites).toEqual([]);
    expect(next.plan.localWrites).toEqual([]);
  }

  it("journals the entry in SQLite before the hosted call and clears it in the transaction that records the result", async () => {
    const world = await realWorld();
    const seen: unknown[] = [];
    const base = realPorts(world);
    const watched: AccountSyncPorts = { ...base, http: { ...base.http, applyAccountSyncPlan: async (payload) => { seen.push(await journalEntry()); return base.http.applyAccountSyncPlan(payload); } } };
    await expect(synchronizeAccount(watched, world.profileId)).resolves.toMatchObject({ state: "current" });
    expect(seen).toEqual([expect.objectContaining({ schemaVersion: 2, mode: "full", accountLinkId: USER, profileId: world.profileId, firstLink: false,
      localWrites: [expect.objectContaining({ kind: "category", id: world.adminId })], hostedWrites: [expect.objectContaining({ kind: "category" })] })]);
    await expect(journalEntry()).resolves.toBeNull();
    await expectRealConverges(world);
  });

  it("a crash while writing the entry: nothing was journaled or sent, and the next sync plans afresh", async () => {
    const world = await realWorld();
    await expect(synchronizeAccount(realPorts(world, "journal_write"), world.profileId)).resolves.toMatchObject({ state: "failed" });
    await expect(journalEntry()).resolves.toBeNull();
    expect(world.account.commits).toBe(0);
    await expectRealConverges(world);
  });

  it.each(["before_hosted", "hosted_rejected"] as const)("%s: the entry survives the crash, no receipt, discarded, the sync plans afresh", async (crash) => {
    const world = await realWorld();
    await synchronizeAccount(realPorts(world, crash), world.profileId);
    await world.mac.crash();
    await expect(journalEntry()).resolves.toMatchObject({ accountLinkId: USER });
    expect(world.account.commits).toBe(0);
    await expectRealConverges(world);
  });

  it("the reply was lost after the hosted commit: after a restart the Mac finishes its apply from the stored entry", async () => {
    const world = await realWorld();
    await expect(synchronizeAccount(realPorts(world, "hosted_reply_lost"), world.profileId)).resolves.toEqual({ state: "offline" });
    await world.mac.crash();
    expect(await names(world)).toEqual({ admin: "Admin", travel: "Travel" });
    await expect(recoverSyncJournal(realPorts(world))).resolves.toBe(true);
    // Finished from the entry: the rename is on the Mac and the baseline is the account's snapshot.
    expect(await names(world)).toEqual(realConverged);
    const context = await tauriBridge.invoke("auth_account_sync_context") as AccountSyncContext;
    expect(context.baselineFingerprint).toBe(accountSyncFingerprint({ entities: world.account.entities }));
    await expectRealConverges(world);
  });

  it.each(["before_local", "local_rejected"] as const)("%s: the local apply did not commit; the next sync finishes it from the stored entry", async (crash) => {
    const world = await realWorld();
    await expect(synchronizeAccount(realPorts(world, crash), world.profileId)).resolves.toMatchObject({ state: "failed" });
    expect(world.account.commits).toBe(1);
    expect(world.local.commits).toBe(0);
    await expect(journalEntry()).resolves.toMatchObject({ accountLinkId: USER });
    await expectRealConverges(world);
  });

  it("a storage failure during recovery keeps the same SQLite entry and baseline for retry", async () => {
    const world = await realWorld();
    const base = realPorts(world);
    const before = await base.store.readAccountSyncContext();
    await expect(synchronizeAccount(realPorts(world, "hosted_reply_lost"), world.profileId)).resolves.toEqual({ state: "offline" });
    const pending = await journalEntry();
    expect(pending).not.toBeNull();
    world.mac.failNext({ target: "auth_finish_sync_journal", phase: "before", crash: true });
    await expect(recoverSyncJournal(base)).rejects.toThrow("Injected native fault before");
    await expect(journalEntry()).resolves.toEqual(pending);
    await expect(base.store.readAccountSyncContext()).resolves.toEqual(before);
    expect(world.local.commits).toBe(0);
    await expectRealConverges(world);
  });

  async function rename(world: RealWorld, name: string) {
    const saved = await createLocalCategoryAction(() => undefined)({ status: "idle", message: "" }, form({
      intent: "update", category_id: world.adminId, name, description: "",
      expected: categorySnapshot(await localCommand("readCategories", { profileId: world.profileId })),
    }));
    expect(saved.status).toBe("success");
  }

  it("a crash before finish keeps the old row, then an edited target needs review and the answer commits atomically", async () => {
    const world = await realWorld();
    await expect(synchronizeAccount(realPorts(world, "before_local"), world.profileId)).resolves.toMatchObject({ state: "failed" });
    expect(await names(world)).toMatchObject({ admin: "Admin" });
    await rename(world, "Workshop");
    const base = realPorts(world);
    const review = await planAccountSync(base, world.profileId);
    expect(review.plan.conflicts).toMatchObject([{ id: world.adminId, local: { name: "Workshop" }, hosted: { name: "Office" } }]);
    expect(await names(world)).toMatchObject({ admin: "Workshop" });
    await expect(journalEntry()).resolves.toBeNull();
    await expect(synchronizeReviewedAccount(base, world.profileId, review.inputs, [{ kind: "category", id: world.adminId, choice: "hosted" }]))
      .resolves.toMatchObject({ state: "current" });
    expect(world.local.commits).toBe(1);
    await expectRealConverges(world);
  });

  it.each(["automatic", "recovery"] as const)("lost %s finish reply leaves no journal and preserves the next edit back to Admin", async (phase) => {
    const world = await realWorld();
    if (phase === "recovery") {
      await expect(synchronizeAccount(realPorts(world, "hosted_reply_lost"), world.profileId)).resolves.toEqual({ state: "offline" });
      await expect(recoverSyncJournal(realPorts(world, "local_committed"))).rejects.toThrow("Injected native fault after");
    } else {
      await expect(synchronizeAccount(realPorts(world, "local_committed"), world.profileId)).resolves.toMatchObject({ state: "failed" });
    }
    expect(world.local.commits).toBe(1);
    expect(await names(world)).toEqual(realConverged);
    await expect(journalEntry()).resolves.toBeNull();
    const base = realPorts(world);
    await expect(base.store.readAccountSyncContext()).resolves.toMatchObject({ baselineFingerprint: world.account.envelope().fingerprint });
    await rename(world, "Admin");
    await expect(recoverSyncJournal(base)).resolves.toBe(false);
    await expect(synchronizeAccount(base, world.profileId)).resolves.toEqual({ state: "current", completedAt: NOW });
    expect(await names(world)).toMatchObject({ admin: "Admin" });
    expect(accountNames(world)).toMatchObject({ admin: "Admin" });
  });
});
