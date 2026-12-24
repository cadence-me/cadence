import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { accountSyncFingerprint, resolveAccountSync, type AccountSyncConflict } from "@cadence/core/resolvers/account-sync.resolver";
import { desktopAccountSectionState } from "../apps/desktop/src/account/account-section-state";
import { applyHostedAccountSync, forgetPendingAccountSyncApply, lostReplyBaseline, readAccountSyncInputs, recoverLostAccountSyncApply, type AccountSyncInputs } from "../apps/desktop/src/account/account-sync";
import { ACCOUNT_DELETED_MESSAGE, STALE_ACCOUNT_SYNC_REVIEW, accountSyncReviewKey, answerAccountSyncReview, runAccountSyncRound, shouldRetryAccountSync, syncFailureStatus,
  type AccountSyncLoopOperations, type SyncStatus } from "../apps/desktop/src/sync-engine";

// Ticket 406: the Mac's account sync loop (B15 stale reviews, B24 lost apply replies, and the
// terminal state for an account deleted elsewhere).

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => native);
beforeEach(() => { native.invoke.mockReset().mockResolvedValue(null); });

const conflict = (title: string, id = "b"): AccountSyncConflict => ({ kind: "behavior", id, reason: "concurrent_update", baseline: { title: "Walk" }, local: { title }, hosted: { title: "Walk the dog" } });
const current: SyncStatus = { state: "current", completedAt: "2026-12-01T15:00:00Z" };
const stale: SyncStatus = { state: "failed", message: STALE_ACCOUNT_SYNC_REVIEW };
function loop(script: { synchronize?: SyncStatus[]; plans?: AccountSyncConflict[][]; answers?: SyncStatus[] }) {
  let planned = 0;
  const operations = {
    synchronize: vi.fn(async () => script.synchronize?.shift() ?? { state: "conflict", count: 1 } as SyncStatus),
    plan: vi.fn(async () => ({ inputs: `inputs-${++planned}`, plan: { conflicts: script.plans?.shift() ?? [conflict("Walk outside")] } })),
    answer: vi.fn(async () => script.answers?.shift() ?? current),
  } satisfies AccountSyncLoopOperations<string>;
  return operations;
}
const decisions = [{ kind: "behavior" as const, id: "b", choice: "hosted" as const }];

describe("a deleted account is terminal", () => {
  it("classifies Supabase Auth's user_not_found before a revoked session, and never retries it", () => {
    const authError = Object.assign(new Error("User from sub claim in JWT does not exist"), { status: 403, code: "user_not_found" });
    expect(syncFailureStatus(authError)).toEqual({ state: "deleted", message: ACCOUNT_DELETED_MESSAGE });
    expect(syncFailureStatus({ code: "user_not_found", message: "gone" })).toEqual({ state: "deleted", message: ACCOUNT_DELETED_MESSAGE });
    // An expired or invalid session stays revoked.
    expect(syncFailureStatus(Object.assign(new Error("invalid JWT"), { status: 401 }))).toEqual({ state: "revoked" });
    expect(shouldRetryAccountSync({ state: "deleted", message: ACCOUNT_DELETED_MESSAGE }, 0)).toBe(false);
  });

  // Checked on the local stack: after the Auth user is deleted, a still-valid access token reads
  // a snapshot with no rows at all (not even the profile), and GET /auth/v1/user answers 403
  // user_not_found. Planning against that snapshot would read as the account deleting every row.
  const context = { hostedUserId: "hosted", baselineFingerprint: "a".repeat(64), outboxHighWater: 0, tombstones: [],
    baselineJson: JSON.stringify({ entities: [{ kind: "profile", id: "profile", value: { timezone: "UTC" } }] }) };
  const empty = { schemaVersion: 1, userId: "hosted", fingerprint: accountSyncFingerprint({ entities: [] }), entities: [] };
  const read = (client: unknown) => readAccountSyncInputs("local", client as SupabaseClient, { readContext: async () => context,
    readLocal: async () => ({ profile: { id: "local", timezone: "UTC", created_at: "2026-01-01T00:00:00Z" }, categories: [], graphs: [], occurrences: [], statusEvents: [], timeSessions: [],
      definitionEvents: [], configurationEvents: [], importRuns: [], mappings: [], importedNotes: [], importedInterventions: [] } as never), readHosted: async () => empty });

  it("never plans against a snapshot without the profile row, and names the deletion only when Auth proves it", async () => {
    const deleted = { auth: { getUser: vi.fn(async () => ({ data: { user: null }, error: { status: 403, code: "user_not_found" } })) } };
    const failure = await read(deleted).catch((error: unknown) => error);
    expect(syncFailureStatus(failure)).toEqual({ state: "deleted", message: ACCOUNT_DELETED_MESSAGE });

    const live = { auth: { getUser: vi.fn(async () => ({ data: { user: { id: "hosted" } }, error: null })) } };
    await expect(read(live)).rejects.toThrow("The hosted account snapshot is invalid.");
    await expect(read({})).rejects.toThrow("The hosted account snapshot is invalid.");
    expect(syncFailureStatus(await read({}).catch((error: unknown) => error)).state).toBe("failed");
  });

  it("names the deletion in the closed account drawer, which opens", () => {
    const input = { known: true, configured: true, connected: false, syncStatus: { state: "offline" } as const, conflictCount: 0, firstLinkPending: false };
    expect(desktopAccountSectionState({ ...input, account: { status: "error", message: ACCOUNT_DELETED_MESSAGE } })).toEqual({ text: "Account deleted", attention: true, on: false });
    expect(desktopAccountSectionState({ ...input, account: { status: "error", message: "Sign-in failed." } }).text).toBe("Sign-in did not finish");
  });

  it("ends a round and an answer with no review", async () => {
    const gone: SyncStatus = { state: "deleted", message: ACCOUNT_DELETED_MESSAGE };
    await expect(runAccountSyncRound(loop({ synchronize: [gone] }))).resolves.toEqual({ status: gone, review: null });
    const operations = loop({ answers: [gone] });
    await expect(answerAccountSyncReview(operations, { inputs: "inputs-0", conflicts: [conflict("Walk outside")] }, decisions)).resolves.toEqual({ status: gone, review: null });
    expect(operations.synchronize).not.toHaveBeenCalled();
  });
});

describe("the review is planned again (B15)", () => {
  it("plans the review on each conflicting round, applies when no conflict remains, and keeps the review on a failure", async () => {
    await expect(runAccountSyncRound(loop({}))).resolves.toEqual({ status: { state: "conflict", count: 1 }, review: { inputs: "inputs-1", conflicts: [conflict("Walk outside")] } });
    await expect(runAccountSyncRound(loop({ synchronize: [current] }))).resolves.toEqual({ status: current, review: null });
    await expect(runAccountSyncRound(loop({ synchronize: [{ state: "offline" }] }))).resolves.toEqual({ status: { state: "offline" }, review: undefined });
    // The conflict cleared between the two reads: one more sync.
    const cleared = loop({ synchronize: [{ state: "conflict", count: 1 }, current], plans: [[]] });
    await expect(runAccountSyncRound(cleared)).resolves.toEqual({ status: current, review: null });
    expect(cleared.synchronize).toHaveBeenCalledTimes(2);
    // If the conflict clears twice between synchronize and plan, fail retryably instead of opening an empty review (Ticket 431).
    const clearedTwice = loop({ synchronize: [{ state: "conflict", count: 1 }, { state: "conflict", count: 1 }], plans: [[], []] });
    await expect(runAccountSyncRound(clearedTwice)).resolves.toEqual({
      status: { state: "failed", message: "The hosted account changed during synchronization." },
      review: undefined,
    });
    expect(clearedTwice.synchronize).toHaveBeenCalledTimes(2);
  });

  it("applies the same answers to the current data when the stale review asked the same questions", async () => {
    const operations = loop({ answers: [stale, current] });
    await expect(answerAccountSyncReview(operations, { inputs: "inputs-0", conflicts: [conflict("Walk outside")] }, decisions)).resolves.toEqual({ status: current, review: null });
    expect(operations.answer.mock.calls).toEqual([["inputs-0", decisions], ["inputs-1", decisions]]);
  });

  it("shows the current conflicts with the stale message when they changed, without applying the old answers", async () => {
    const operations = loop({ answers: [stale], plans: [[conflict("Walk at dawn")]] });
    await expect(answerAccountSyncReview(operations, { inputs: "inputs-0", conflicts: [conflict("Walk outside")] }, decisions)).resolves.toEqual({
      status: { state: "conflict", count: 1 }, review: { inputs: "inputs-1", conflicts: [conflict("Walk at dawn")], error: STALE_ACCOUNT_SYNC_REVIEW } });
    expect(operations.answer).toHaveBeenCalledTimes(1);
  });

  it("finishes the sync when the stale review has no conflict left", async () => {
    const operations = loop({ answers: [stale], synchronize: [current] });
    await expect(answerAccountSyncReview(operations, { inputs: "inputs-0", conflicts: [conflict("Walk outside")] }, decisions)).resolves.toEqual({ status: current, review: null });
  });

  it("keeps the review with its error for any other refusal, and while the account is unreachable", async () => {
    const review = { inputs: "inputs-0", conflicts: [conflict("Walk outside")] };
    const refused: SyncStatus = { state: "failed", message: "A Behavior definition change requires append-only definition history." };
    await expect(answerAccountSyncReview(loop({ answers: [refused] }), review, decisions)).resolves.toEqual({ status: refused, review: { ...review, error: refused.message } });
    await expect(answerAccountSyncReview(loop({ answers: [stale], synchronize: [{ state: "offline" }] }), review, decisions))
      .resolves.toEqual({ status: { state: "offline" }, review: { ...review, error: STALE_ACCOUNT_SYNC_REVIEW } });
  });

  it("identifies a review by its rows and both versions, not by their order", () => {
    expect(accountSyncReviewKey([conflict("A", "x"), conflict("B", "y")])).toBe(accountSyncReviewKey([conflict("B", "y"), conflict("A", "x")]));
    expect(accountSyncReviewKey([conflict("A", "x")])).not.toBe(accountSyncReviewKey([conflict("A changed", "x")]));
  });
});

describe("a lost apply reply (B24)", () => {
  const profile = { kind: "profile" as const, id: "profile", value: { timezone: "UTC" } };
  const category = (id: string, name: string) => ({ kind: "category" as const, id, value: { id, name, sort_order: 0, description: null } });
  // The Mac renamed "mac"; the account renamed "web". The merged plan writes "mac" to the account and "web" to the Mac.
  const baseline = { entities: [profile, category("mac", "Home"), category("web", "Work")] };
  const local = { entities: [profile, category("mac", "Household"), category("web", "Work")] };
  const hosted = { entities: [profile, category("mac", "Home"), category("web", "Office")] };
  const plan = resolveAccountSync({ accountLinkId: "hosted", baseline, local, hosted });
  const inputs: AccountSyncInputs = { accountLinkId: "hosted", baseline, local, hosted, baselineFingerprint: "b".repeat(64),
    hostedFingerprint: accountSyncFingerprint(hosted), outboxHighWater: 4 };
  function account(receipt: { result_fingerprint: string } | null) {
    const maybeSingle = vi.fn(async () => ({ data: receipt, error: null, status: 200 }));
    const eq2 = vi.fn(() => ({ maybeSingle }));
    const eq1 = vi.fn(() => ({ eq: eq2 }));
    const select = vi.fn(() => ({ eq: eq1 }));
    return { from: vi.fn(() => ({ select })), rpc: vi.fn(async () => { throw new TypeError("fetch failed"); }), eq1, eq2 };
  }
  const lose = async (client: ReturnType<typeof account>) =>
    expect(applyHostedAccountSync(client as unknown as SupabaseClient, inputs, plan, "2026-12-01T15:00:00Z")).rejects.toThrow("fetch failed");
  // Ticket 414: the Mac's store keeps the journal entry (SQLite `account_sync_journal`), so it
  // survives a restart. This models its commands: completing a sync deletes the entry in the
  // same commit, and a stale completion (`staleOnce`) commits nothing.
  const journal = { entry: null as { idempotencyKey: string } | null, staleOnce: false };
  beforeEach(() => {
    journal.entry = null;
    journal.staleOnce = false;
    native.invoke.mockImplementation(async (command: string, args?: { entry?: { idempotencyKey: string }; idempotencyKey?: string }) => {
      if (command === "auth_write_sync_journal") journal.entry = JSON.parse(JSON.stringify(args!.entry));
      if (command === "auth_read_sync_journal") return journal.entry;
      if (command === "auth_clear_sync_journal" && journal.entry?.idempotencyKey === args!.idempotencyKey) journal.entry = null;
      if (command === "auth_complete_account_sync") {
        if (journal.staleOnce) { journal.staleOnce = false; throw "Account synchronization started from a stale baseline."; }
        journal.entry = null;
      }
      return null;
    });
  });
  const completions = () => native.invoke.mock.calls.filter(([command]) => command === "auth_complete_account_sync");

  it("keeps the merged rows, and this Mac's version of the rows the plan had still to write here", () => {
    expect(plan.conflicts).toEqual([]);
    expect(plan.localWrites.map(({ id }) => id)).toEqual(["web"]);
    expect(lostReplyBaseline(plan, local)).toEqual(expect.arrayContaining([category("mac", "Household"), category("web", "Work")]));
    expect(lostReplyBaseline(plan, local)).toHaveLength(3);
    // The next plan sends the person's newer edit and brings the account's rename, with no conflict.
    const recovered = { entities: lostReplyBaseline(plan, local) };
    const next = resolveAccountSync({ accountLinkId: "hosted", baseline: recovered, local: { entities: [profile, category("mac", "Our home"), category("web", "Work")] },
      hosted: { entities: plan.mergedEntities } });
    expect(next.conflicts).toEqual([]);
    expect(next.hostedWrites.map(({ id }) => id)).toEqual(["mac"]);
    expect(next.localWrites.map(({ id }) => id)).toEqual(["web"]);
  });

  it("records that baseline once the account's receipt proves the plan committed", async () => {
    const client = account({ result_fingerprint: plan.fingerprints.merged! });
    await lose(client);
    const attemptKey = journal.entry!.idempotencyKey;
    expect(attemptKey).toMatch(/^[a-f0-9]{64}$/);
    expect(attemptKey).not.toBe(plan.idempotencyKey);
    await expect(recoverLostAccountSyncApply(client as unknown as SupabaseClient, () => "2026-12-01T15:01:00Z")).resolves.toBe(true);
    expect(client.eq1).toHaveBeenCalledWith("user_id", "hosted");
    expect(client.eq2).toHaveBeenCalledWith("idempotency_key", attemptKey);
    const entities = lostReplyBaseline(plan, local), fingerprint = accountSyncFingerprint({ entities });
    expect(native.invoke).toHaveBeenCalledWith("auth_complete_account_sync", {
      hostedUserId: "hosted", expectedBaselineFingerprint: "b".repeat(64), idempotencyKey: attemptKey, baselineFingerprint: fingerprint,
      baselineJson: JSON.stringify({ schemaVersion: 1, userId: "hosted", fingerprint, entities }), dayNoteCheckpointKeys: [], outboxHighWater: 4, completedAt: "2026-12-01T15:01:00Z" });
    // Forgotten once recorded.
    expect(journal.entry).toBeNull();
    await expect(recoverLostAccountSyncApply(client as unknown as SupabaseClient)).resolves.toBe(false);
    expect(completions()).toHaveLength(1);
  });

  it("forgets the plan without a receipt, with another result, or after a later sync", async () => {
    for (const receipt of [null, { result_fingerprint: "c".repeat(64) }]) {
      const client = account(receipt);
      await lose(client);
      await expect(recoverLostAccountSyncApply(client as unknown as SupabaseClient)).resolves.toBe(false);
      await expect(recoverLostAccountSyncApply(client as unknown as SupabaseClient)).resolves.toBe(false);
      expect(client.from).toHaveBeenCalledTimes(1);
    }
    const later = account({ result_fingerprint: plan.fingerprints.merged! });
    await lose(later);
    journal.staleOnce = true;
    await expect(recoverLostAccountSyncApply(later as unknown as SupabaseClient)).resolves.toBe(false);
    await expect(recoverLostAccountSyncApply(later as unknown as SupabaseClient)).resolves.toBe(false);
    expect(later.from).toHaveBeenCalledTimes(1);
    expect(completions()).toHaveLength(1);
  });

  it("recovers after a restart: the store kept the entry, so the receipt is read and the baseline recorded", async () => {
    const lost = account({ result_fingerprint: plan.fingerprints.merged! });
    await lose(lost);
    const attemptKey = journal.entry!.idempotencyKey;
    // Quitting Cadence: a new account client, and the app's own forget leaves the stored entry alone.
    forgetPendingAccountSyncApply(lost as unknown as SupabaseClient);
    const restarted = account({ result_fingerprint: plan.fingerprints.merged! });
    await expect(recoverLostAccountSyncApply(restarted as unknown as SupabaseClient, () => "2026-12-01T15:01:00Z")).resolves.toBe(true);
    expect(restarted.eq2).toHaveBeenCalledWith("idempotency_key", attemptKey);
    const entities = lostReplyBaseline(plan, local), fingerprint = accountSyncFingerprint({ entities });
    expect(completions()).toEqual([["auth_complete_account_sync", expect.objectContaining({ idempotencyKey: attemptKey, baselineFingerprint: fingerprint, completedAt: "2026-12-01T15:01:00Z" })]]);
    expect(journal.entry).toBeNull();
    await expect(recoverLostAccountSyncApply(restarted as unknown as SupabaseClient)).resolves.toBe(false);
  });

  it("keeps the plan when the receipt cannot be read, to ask again on the next sync", async () => {
    const client = account(null);
    await lose(client);
    client.from.mockImplementationOnce(() => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: { message: "fetch failed" }, status: 0 }) }) }) }) }) as never);
    await expect(recoverLostAccountSyncApply(client as unknown as SupabaseClient)).rejects.toMatchObject({ message: "fetch failed" });
    await expect(recoverLostAccountSyncApply(client as unknown as SupabaseClient)).resolves.toBe(false);
    expect(client.from).toHaveBeenCalledTimes(2);
  });
});
