import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyHostedAccountSync, normalizeAccountSyncBaseline, planAccountSync, portabilityEntities, readAccountSyncInputs, readHostedAccountSyncEnvelope, synchronizeAccount } from "../apps/desktop/src/account/account-sync";
import { ACCOUNT_SYNC_CONTRACT, accountSyncFingerprint, resolveAccountSync, resolveFirstLinkReplacement, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { sha256 } from "@cadence/core/hash";
import { hasRecognizedLocalData } from "@cadence/core/services/first-account-link";
import { DEFAULT_CATEGORY_NAMES } from "@cadence/core/types/database";
import { emptyPortabilitySnapshot, fixtureIds, PORTABILITY_NOW } from "./helpers/portability-fixture";
import { canonicalJson } from "../apps/desktop/src/account/canonical-json";
import { runAccountSync, shouldRetryAccountSync, syncFailureStatus, type AccountSyncOperations } from "../apps/desktop/src/sync-engine";
import type { SupabaseClient } from "@supabase/supabase-js";

const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => native);
beforeEach(() => { native.invoke.mockReset().mockResolvedValue(null); });

const digest = accountSyncFingerprint({ entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }] });
const context = { hostedUserId: "hosted", baselineFingerprint: digest, baselineJson: JSON.stringify({ entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }] }), outboxHighWater: 7, tombstones: [] };
const hosted = { schemaVersion: 1, userId: "hosted", fingerprint: digest, entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }] };

describe("desktop account sync adapter", () => {
  it("upgrades old category baselines without erasing a description edited on another copy", () => {
    const profile = { kind: "profile" as const, id: "profile", value: { timezone: "America/New_York" } };
    const old = { entities: [profile, { kind: "category" as const, id: "category", value: { name: "Home", sort_order: 0 } }] };
    const baseline = normalizeAccountSyncBaseline(old);
    const category = baseline.entities.find(({ kind }) => kind === "category")!;
    expect(category.value).toMatchObject({ description: null });
    const hosted = { entities: [profile, { ...category, value: { name: "Home", sort_order: 0, description: "Household routines" } }] };
    const plan = resolveAccountSync({ accountLinkId: "hosted", baseline, local: baseline, hosted });
    expect(plan.conflicts).toEqual([]);
    expect(plan.hostedWrites).toEqual([]);
    expect(plan.localWrites[0].value).toMatchObject({ description: "Household routines" });
    const competing = { entities: [profile, { ...category, value: { name: "Home", sort_order: 0, description: "Other context" } }] };
    expect(resolveAccountSync({ accountLinkId: "hosted", baseline, local: competing, hosted }).conflicts).toHaveLength(1);
  });
  it("canonicalizes nested Unicode keys in PostgreSQL C order", () => {
    expect(canonicalJson({ nested: { "𐀀": 2, "": 1 } })).toBe('{"nested":{"":1,"𐀀":2}}');
  });
  it("flattens every synchronized portability collection and excludes native state", () => {
    const source = { ...emptyPortabilitySnapshot(), reminderDeliveries: [{ id: "delivery", user_id: "local" }], nativeReminders: [{ id: "native" }],
      noteShortcutStates: [{ id: "global", user_id: "local", behavior_id: null, enabled: true, entries: [], excluded_occurrence_ids: [], revision: 1, updated_at: "2026-09-01T12:00:00Z" }] };
    const entities = portabilityEntities(source);
    expect(entities.map(({ kind }) => kind)).toContain("reminder_delivery");
    expect(entities.map(({ kind }) => kind)).toContain("note_shortcut_state");
    expect(entities.find(({ kind }) => kind === "note_shortcut_state")?.value).not.toHaveProperty("user_id");
    expect(entities.some(({ id }) => id === "native")).toBe(false);
  });
  it("stops on a local snapshot without a required collection, and reads a missing later collection as empty", () => {
    for (const key of ["definitionEvents", "occurrences", "importedNotes"] as const) {
      const source: Record<string, unknown> = { ...emptyPortabilitySnapshot() };
      delete source[key];
      expect(() => portabilityEntities(source as never), key).toThrow(TypeError);
    }
    const older: Record<string, unknown> = { ...emptyPortabilitySnapshot() };
    delete older.dayNotes;
    delete older.periods;
    expect(portabilityEntities(older as never).map(({ kind }) => kind)).toEqual(["profile"]);
  });

  it("reads the saved baseline, local snapshot, hosted RPC envelope, and outbox high-water", async () => {
    const inputs = await readAccountSyncInputs("local", {} as never, { readContext: vi.fn(async () => context), readLocal: vi.fn(async () => emptyPortabilitySnapshot()), readHosted: vi.fn(async () => hosted) });
    expect(inputs).toMatchObject({ accountLinkId: "hosted", baselineFingerprint: digest, hostedFingerprint: digest, outboxHighWater: 7 });
    expect(inputs.local.entities).toHaveLength(1);
  });

  it("uses one atomic hosted snapshot RPC and verifies its fingerprint", async () => {
    const abortSignal = vi.fn(async () => ({ data: hosted, error: null }));
    const rpc = vi.fn(() => ({ abortSignal }));
    const client = { rpc } as unknown as SupabaseClient;
    await expect(readHostedAccountSyncEnvelope(client)).resolves.toEqual(hosted);
    expect(rpc).toHaveBeenCalledExactlyOnceWith("read_account_sync_snapshot", { contract: ACCOUNT_SYNC_CONTRACT });
    expect(abortSignal).toHaveBeenCalledOnce();
    expect(native.invoke).toHaveBeenCalledWith("local_store", { request: { operation: "validateAccountSyncSnapshot", entities: hosted.entities } });

    const invalid = { ...hosted, fingerprint: "0".repeat(64) };
    const invalidClient = { rpc: vi.fn(() => ({ abortSignal: vi.fn(async () => ({ data: invalid, error: null })) })) } as unknown as SupabaseClient;
    await expect(readHostedAccountSyncEnvelope(invalidClient)).rejects.toThrow("fingerprint is invalid");
  });

  it("reports a revoked session when sync RPCs run without a session", async () => {
    // After a failed refresh Supabase drops the session; PostgREST then answers 401 with 42501.
    const denied = (name: string) => ({ code: "42501", message: `permission denied for function ${name}`, details: null, hint: null });
    const snapshotClient = (status: number) => ({ rpc: vi.fn(() => ({ abortSignal: vi.fn(async () => ({ data: null, error: denied("read_account_sync_snapshot"), status })) })) }) as unknown as SupabaseClient;
    const revoked = await readHostedAccountSyncEnvelope(snapshotClient(401)).catch((error: unknown) => error);
    expect(syncFailureStatus(revoked)).toEqual({ state: "revoked" });
    // A signed-in permission failure is not a session problem and keeps its message.
    const forbidden = await readHostedAccountSyncEnvelope(snapshotClient(403)).catch((error: unknown) => error);
    expect(syncFailureStatus(forbidden)).toEqual({ state: "failed", message: "permission denied for function read_account_sync_snapshot" });

    const baseline = { entities: [{ kind: "profile", id: "profile", value: { timezone: "UTC" } }] } as const;
    const local = { entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }] } as const;
    const hostedSnapshot = { entities: [...baseline.entities] };
    const syncPlan = resolveAccountSync({ accountLinkId: "hosted", baseline, local, hosted: hostedSnapshot });
    const inputs = { accountLinkId: "hosted", baseline, local, hosted: hostedSnapshot, baselineFingerprint: accountSyncFingerprint(baseline), hostedFingerprint: accountSyncFingerprint(hostedSnapshot), outboxHighWater: 2 };
    const applyClient = { rpc: vi.fn(async () => ({ data: null, error: denied("apply_account_sync_plan"), status: 401 })) } as never;
    const applyFailure = await applyHostedAccountSync(applyClient, inputs, syncPlan, "2026-09-01T12:00:00Z").catch((error: unknown) => error);
    expect(syncFailureStatus(applyFailure)).toEqual({ state: "revoked" });
  });

  it("stops incompatible downloads before either sync commit or acknowledgement", async () => {
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "auth_account_sync_context") return context;
      // Ticket 414: the sync first reads the durable journal; there is no entry.
      if (command === "auth_read_sync_journal") return null;
      // Ticket 410: no delta state saved (a baseline from before SQLite 0035): the round is full.
      if (command === "auth_read_sync_delta_context") return null;
      if (args?.request.operation === "readImportSnapshot") return emptyPortabilitySnapshot();
      if (args?.request.operation === "validateAccountSyncSnapshot") throw "Update Cadence before synchronizing account data.";
      throw new Error("Unexpected native write");
    });
    const rpc = vi.fn(() => ({ abortSignal: vi.fn(async () => ({ data: hosted, error: null })) }));
    await expect(synchronizeAccount("local", { rpc } as unknown as SupabaseClient)).resolves.toEqual({ state: "update_required", message: "Update required to synchronize" });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("read_account_sync_snapshot", { contract: ACCOUNT_SYNC_CONTRACT });
    expect(native.invoke.mock.calls.some(([name, args]) => name === "auth_complete_account_sync" || name === "auth_finish_sync_journal" || args?.request?.operation === "applyAccountSync")).toBe(false);
  });

  it("converts the legacy first-link portability baseline and produces a real planner result", async () => {
    const legacy = { ...context, baselineJson: JSON.stringify(emptyPortabilitySnapshot()) };
    const result = await planAccountSync("local", {} as never, { readContext: vi.fn(async () => legacy), readLocal: vi.fn(async () => emptyPortabilitySnapshot()), readHosted: vi.fn(async () => hosted) });
    expect(result.plan.conflicts).toEqual([]);
    expect(result.plan.idempotencyKey).toHaveLength(64);
  });

  it.each([false, true])("recovers a saved day-note merge after restart only with its hosted receipt (using a shortcut: %s)", async (shortcut) => {
    const snapshot = emptyPortabilitySnapshot();
    const makeNote = (id: string, note: string) => ({ id, note, local_date: "2026-06-08",
      user_id: snapshot.profile.id, created_at: snapshot.profile.created_at, updated_at: snapshot.profile.created_at, revision: 1 });
    const mac = "29200000-0000-4000-8000-000000000101";
    const web = "29200000-0000-4000-8000-000000000102";
    const local = { ...snapshot, dayNotes: [makeNote(mac, "Mac")], noteShortcutStates: shortcut ? [{
      id: "day_notes", user_id: snapshot.profile.id, behavior_id: null, enabled: true, entries: [],
      excluded_occurrence_ids: [mac], revision: 1, updated_at: snapshot.profile.created_at,
    }] : [] };
    const hostedEntities = portabilityEntities({ ...snapshot, dayNotes: [makeNote(web, "Web")] });
    const envelope = (entities: typeof hostedEntities) => ({ ...hosted, entities, fingerprint: accountSyncFingerprint({ entities }) });
    const first = await planAccountSync("local", {} as SupabaseClient, {
      readContext: async () => context, readLocal: async () => local, readHosted: async () => envelope(hostedEntities),
    });
    const lostResponse = { rpc: vi.fn(async () => { throw new TypeError("Network disconnected"); }) } as unknown as SupabaseClient;
    await expect(applyHostedAccountSync(lostResponse, first.inputs, first.plan)).rejects.toThrow("Network disconnected");
    const checkpoint = native.invoke.mock.calls.find(([name]) => name === "auth_stage_day_note_checkpoint")![1].checkpoint;
    const sentPayload = (lostResponse.rpc as ReturnType<typeof vi.fn>).mock.calls[0]![1].sync_payload as { idempotencyKey: string };
    expect(checkpoint.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(checkpoint.idempotencyKey).toBe(sentPayload.idempotencyKey);
    expect(checkpoint.idempotencyKey).not.toBe(first.plan.idempotencyKey);

    const maybeSingle = vi.fn();
    const query = { eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(), maybeSingle };
    const client = { from: vi.fn(() => query) } as unknown as SupabaseClient;
    const restart = (rows: typeof hostedEntities) => planAccountSync("local", client, {
      readContext: async () => ({ ...context, dayNoteCheckpoints: [JSON.parse(JSON.stringify(checkpoint))] }),
      readLocal: async () => local, readHosted: async () => envelope(rows),
    });
    maybeSingle.mockResolvedValue({ data: null });
    expect((await restart(hostedEntities)).plan.hostedWrites).toEqual(first.plan.hostedWrites);
    maybeSingle.mockResolvedValue({ data: { result_fingerprint: checkpoint.resultFingerprint, created_at: "2026-06-08T17:00:00Z" } });
    const recovered = await restart([...first.plan.mergedEntities]);
    expect(recovered.plan.hostedWrites).toEqual([]);
    expect(recovered.plan.conflicts).toEqual([]);
    expect(recovered.plan.localWrites.filter((row) => row.kind === "day_note")).toMatchObject([
      { id: mac, operation: "delete" }, { id: web, value: { note: "Web\n\nMac" } },
    ]);
    const poolWrites = recovered.plan.localWrites.filter((row) => row.kind === "note_shortcut_state");
    expect(poolWrites).toMatchObject(shortcut ? [{ id: "day_notes", value: { excluded_occurrence_ids: [mac, web] } }] : []);
    expect(query.eq).toHaveBeenCalledWith("user_id", context.hostedUserId);
    expect(query.eq).toHaveBeenCalledWith("idempotency_key", checkpoint.idempotencyKey);
  });

  it("normalizes a first-link portability snapshot before fingerprinting it", () => {
    const normalized = normalizeAccountSyncBaseline(emptyPortabilitySnapshot());
    expect(normalized).toEqual({ entities: [{ kind: "profile", id: "profile", value: {
      timezone: "America/New_York",
      travel_enabled: false,
      base_location_text: null,
      travel_mode: null,
      navigation_preference: null,
      routing_consent_at: null,
      onboarding_completed_at: null,
      updated_at: "2026-06-08T16:00:00Z",
      travel_preparation_minutes: null,
      travel_arrival_buffer_minutes: null,
      travel_place_modes: [],
      travel_leave_feedback: [],
      travel_habits_updated_at: null,
    } }] });
    expect(accountSyncFingerprint(normalized)).toBe(digest);
  });

  it("rejects another account and malformed saved state before planning", async () => {
    await expect(readAccountSyncInputs("local", {} as never, { readContext: vi.fn(async () => context), readLocal: vi.fn(async () => emptyPortabilitySnapshot()), readHosted: vi.fn(async () => ({ ...hosted, userId: "other" })) })).rejects.toThrow("another account");
    await expect(readAccountSyncInputs("local", {} as never, { readContext: vi.fn(async () => ({ ...context, baselineJson: "{}" })), readLocal: vi.fn(async () => emptyPortabilitySnapshot()), readHosted: vi.fn(async () => hosted) })).rejects.toThrow("baseline is invalid");
  });

  it("fails closed when the complete snapshot read exceeds 30 seconds", async () => {
    vi.useFakeTimers();
    const pending = readAccountSyncInputs("local", {} as never, { readContext: vi.fn(async () => context), readLocal: vi.fn(() => new Promise<ReturnType<typeof emptyPortabilitySnapshot>>(() => undefined)), readHosted: vi.fn(async () => hosted) });
    const rejected = expect(pending).rejects.toThrow("exceeded 30 seconds");
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;
    vi.useRealTimers();
  });

  it("applies a typed hosted-write payload with a fresh per-attempt idempotency key", async () => {
    const baseline = { entities: [{ kind: "profile", id: "profile", value: { timezone: "UTC" } }] } as const;
    const local = { entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }] } as const;
    const hostedSnapshot = { entities: [...baseline.entities] };
    const syncPlan = resolveAccountSync({ accountLinkId: "hosted", baseline, local, hosted: hostedSnapshot });
    const mergedFingerprint = accountSyncFingerprint({ entities: syncPlan.mergedEntities });
    const payloads: Record<string, unknown>[] = [];
    const client = { rpc: vi.fn(async (_name: string, args: Record<string, unknown>) => {
      payloads.push(args.sync_payload as Record<string, unknown>);
      return { data: { status: "applied", fingerprint: mergedFingerprint, snapshot: { schemaVersion: 1, userId: "hosted", fingerprint: mergedFingerprint, entities: syncPlan.mergedEntities } }, error: null };
    }) } as never;
    const inputs = { accountLinkId: "hosted", baseline, local, hosted: hostedSnapshot, baselineFingerprint: accountSyncFingerprint(baseline), hostedFingerprint: accountSyncFingerprint(hostedSnapshot), outboxHighWater: 2 };
    const first = await applyHostedAccountSync(client, inputs, syncPlan, "2026-09-01T12:00:00Z");
    const second = await applyHostedAccountSync(client, inputs, syncPlan, "2026-09-01T12:00:00Z");
    expect(first.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(second.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
    expect(first.idempotencyKey).not.toBe(syncPlan.idempotencyKey);
    expect({ ...payloads[0], idempotencyKey: "normalized" }).toEqual({ ...payloads[1], idempotencyKey: "normalized" });
    expect(payloads[0]).toMatchObject({ schemaVersion: 1, contract: ACCOUNT_SYNC_CONTRACT, idempotencyKey: first.idempotencyKey, plan: { writes: [{ kind: "profile", operation: "upsert" }], mergedFingerprint, conflicts: [] } });
  });
});

describe("runAccountSync", () => {
  const snapshot: AccountSyncSnapshot = { fingerprint: "a".repeat(64), entities: [] };
  const plan: AccountSyncPlan = { localWrites: [], hostedWrites: [], conflicts: [], mergedEntities: [], fingerprints: { baseline: "a".repeat(64), local: "a".repeat(64), hosted: "a".repeat(64), merged: "a".repeat(64) }, idempotencyKey: "b".repeat(64) };
  const operations = (overrides: Partial<AccountSyncOperations> = {}): AccountSyncOperations => ({
    readInputs: vi.fn().mockResolvedValue({ baseline: snapshot, local: snapshot, hosted: snapshot, outboxHighWater: 4 }),
    plan: vi.fn(() => plan), applyHosted: vi.fn().mockResolvedValue({ fingerprint: "b".repeat(64) }),
    applyLocal: vi.fn().mockResolvedValue(undefined), complete: vi.fn().mockResolvedValue(undefined),
    now: () => "2026-09-01T12:00:00Z", ...overrides,
  });

  it("advances the baseline and captured outbox only after both commits", async () => {
    const order: string[] = [];
    const ops = operations({
      applyHosted: vi.fn(async () => { order.push("hosted"); return { fingerprint: "b".repeat(64) }; }),
      applyLocal: vi.fn(async () => { order.push("local"); }),
      complete: vi.fn(async ({ outboxHighWater }) => { expect(outboxHighWater).toBe(4); order.push("complete"); }),
    });
    await expect(runAccountSync(ops)).resolves.toEqual({ state: "current", completedAt: "2026-09-01T12:00:00Z" });
    expect(order).toEqual(["hosted", "local", "complete"]);
  });

  it("never applies a partial plan when conflicts exist", async () => {
    const ops = operations({ plan: () => ({ ...plan, conflicts: [{ kind: "behavior", id: "one", reason: "concurrent_update", baseline: {}, local: {}, hosted: {} }] }) });
    await expect(runAccountSync(ops)).resolves.toEqual({ state: "conflict", count: 1 });
    expect(ops.applyHosted).not.toHaveBeenCalled(); expect(ops.applyLocal).not.toHaveBeenCalled(); expect(ops.complete).not.toHaveBeenCalled();
  });

  it("leaves acknowledgement pending after either commit boundary fails", async () => {
    for (const failed of ["hosted", "local"] as const) {
      const ops = operations(failed === "hosted" ? { applyHosted: vi.fn().mockRejectedValue(new Error("hosted failed")) } : { applyLocal: vi.fn().mockRejectedValue(new Error("local failed")) });
      expect((await runAccountSync(ops)).state).toBe("failed"); expect(ops.complete).not.toHaveBeenCalled();
    }
  });

  it("reports network unavailability as offline", async () => {
    const ops = operations({ readInputs: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")) });
    await expect(runAccountSync(ops)).resolves.toEqual({ state: "offline" });
  });

  it("rejects a conflict-free plan without a stable commit identity", async () => {
    const ops = operations({ plan: () => ({ ...plan, idempotencyKey: null }) });
    await expect(runAccountSync(ops)).resolves.toMatchObject({ state: "failed", message: "The synchronization plan has no stable commit identity." });
    expect(ops.applyHosted).not.toHaveBeenCalled();
  });

  it("stops safely for structured revoked-session failures", () => {
    expect(syncFailureStatus({ status: 401, message: "JWT expired" })).toEqual({ state: "revoked" });
    expect(syncFailureStatus(new Error("JWT cryptographic operation failed"))).toEqual({ state: "revoked" });
    expect(syncFailureStatus(new Error("session plan validation failed"))).toEqual({ state: "failed", message: "session plan validation failed" });
  });
});

describe("desktop account correctness audit", () => {
  const macNoteId = "10000000-0000-4000-8000-000000000001";
  const hostedNoteId = "10000000-0000-4000-8000-000000000002";
  const snapshot = (...rows: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }, ...rows] });
  const dayNote = (id: string, note: string | null, revision = 1): AccountSyncEntity => ({
    kind: "day_note", id, value: { id, local_date: "2026-06-08", note, revision, created_at: PORTABILITY_NOW, updated_at: PORTABILITY_NOW },
  });

  it("keeps a merged day note unchanged when the hosted commit succeeded before a local failure", async () => {
    let baseline = snapshot();
    let local = snapshot(dayNote(macNoteId, "Mac entry"));
    let hosted = snapshot(dayNote(hostedNoteId, "Web entry"));
    const receipts = new Map<string, string>();
    let failLocal = true;
    const operations: AccountSyncOperations = {
      readInputs: async () => ({ baseline, local, hosted, outboxHighWater: 1 }),
      plan: resolveAccountSync,
      async applyHosted(plan) {
        const key = plan.idempotencyKey!;
        const prior = receipts.get(key);
        if (prior) return { fingerprint: prior };
        expect(plan.fingerprints.hosted).toBe(accountSyncFingerprint(hosted));
        for (const write of plan.hostedWrites) {
          if (write.kind !== "day_note" || write.operation !== "upsert" || !write.value) throw new Error("Unexpected write for this day-note fixture");
          hosted = snapshot({ kind: write.kind, id: write.id, value: write.value });
        }
        const fingerprint = accountSyncFingerprint(hosted);
        expect(fingerprint).toBe(plan.fingerprints.merged);
        receipts.set(key, fingerprint);
        return { fingerprint };
      },
      async applyLocal(plan) {
        if (failLocal) { failLocal = false; throw new Error("Local write interrupted"); }
        local = { entities: plan.mergedEntities };
      },
      async complete() { baseline = hosted; },
      now: () => PORTABILITY_NOW,
    };
    const hostedNote = () => hosted.entities.find(({ kind }) => kind === "day_note")?.value;

    const first = await runAccountSync(operations);
    expect(first).toEqual({ state: "failed", message: "Local write interrupted" });
    expect(shouldRetryAccountSync(first, 0)).toBe(true);
    expect(hostedNote()).toMatchObject({ note: "Web entry\n\nMac entry" });
    expect(await runAccountSync(operations)).toMatchObject({ state: "current" });
    expect(hostedNote()).toMatchObject({ note: "Web entry\n\nMac entry" });
  });

  it("keeps a shortcut-assisted day note excluded when sync gives it the hosted note ID", () => {
    const local = snapshot(dayNote(macNoteId, "Shortcut text"), {
      kind: "note_shortcut_state", id: "day_notes", value: {
        id: "day_notes", behavior_id: null, enabled: true, entries: [],
        excluded_occurrence_ids: [macNoteId], revision: 1, updated_at: PORTABILITY_NOW,
      },
    });
    // Clearing a hosted day note keeps its ID with a null note.
    const plan = resolveAccountSync({ baseline: snapshot(), local, hosted: snapshot(dayNote(hostedNoteId, null, 2)) });
    expect(plan.mergedEntities.filter(({ kind }) => kind === "day_note")).toMatchObject([{ id: hostedNoteId, value: { note: "Shortcut text" } }]);
    expect(plan.mergedEntities.find(({ kind }) => kind === "note_shortcut_state")?.value)
      .toMatchObject({ excluded_occurrence_ids: expect.arrayContaining([hostedNoteId]) });
  });

  it("requires a first-link choice after editing only a default Category description", () => {
    const local = emptyPortabilitySnapshot();
    const nextId = fixtureIds();
    local.categories = DEFAULT_CATEGORY_NAMES.map((name, sort_order) => ({
      id: nextId(), user_id: local.profile.id, name, sort_order, description: null,
      created_at: PORTABILITY_NOW, updated_at: PORTABILITY_NOW,
    }));
    expect(hasRecognizedLocalData(local)).toBe(false);
    local.categories[0]!.description = "Appointments and prescriptions";
    expect(hasRecognizedLocalData(local)).toBe(true);
  });
});

describe("account sync contract", () => {
  it("matches the newest contract registered in hosted migrations", () => {
    const migrations = join(process.cwd(), "supabase/migrations");
    const contracts: number[] = [];
    for (const file of readdirSync(migrations).filter((name) => name.endsWith(".sql")).sort()) {
      const sql = readFileSync(join(migrations, file), "utf8");
      for (const insert of sql.matchAll(/insert into cadence_private\.account_sync_contract_(?:additions|rows|row_rules)[^;]*;/g)) {
        for (const row of insert[0].matchAll(/\(\s*(\d+)\s*,\s*'[a-z_]+'/g)) contracts.push(Number(row[1]));
      }
    }
    expect(contracts.length).toBeGreaterThan(0);
    expect(ACCOUNT_SYNC_CONTRACT).toBe(Math.max(...contracts));
  });

  it("does not reuse another contract's receipt when the projected data is identical", () => {
    const snapshot: AccountSyncSnapshot = { entities: [{ kind: "profile", id: "profile", value: { timezone: "UTC" } }] };
    const input = { accountLinkId: "contract-upgrade", baseline: snapshot, local: snapshot, hosted: snapshot };
    const standard = resolveAccountSync(input);
    const reviewed = resolveReviewedAccountSync({ ...input, reviewedFingerprints: standard.fingerprints, decisions: [] });
    const replacement = resolveFirstLinkReplacement(input);
    for (const [plan, suffix] of [[standard, ""], [reviewed, ""], [replacement, ":first-link-replacement"]] as const) {
      const { baseline, local, hosted, merged } = plan.fingerprints;
      const legacyKeyMaterial = `${input.accountLinkId}:${baseline}:${local}:${hosted}:${merged}${suffix}`;
      expect(plan.idempotencyKey).not.toBe(sha256(legacyKeyMaterial));
      expect(plan.idempotencyKey).not.toBe(sha256(`contract:${ACCOUNT_SYNC_CONTRACT - 1}:${legacyKeyMaterial}`));
      expect(plan.idempotencyKey).toBe(sha256(`contract:${ACCOUNT_SYNC_CONTRACT}:${legacyKeyMaterial}`));
    }
  });
});
