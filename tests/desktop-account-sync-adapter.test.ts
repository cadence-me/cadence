import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyHostedAccountSync, normalizeAccountSyncBaseline, planAccountSync, portabilityEntities, readAccountSyncInputs, readHostedAccountSyncEnvelope, synchronizeAccount } from "../apps/desktop/src/account/account-sync";
import { ACCOUNT_SYNC_CONTRACT, accountSyncFingerprint, resolveAccountSync } from "@cadence/core/resolvers/account-sync.resolver";
import { emptyPortabilitySnapshot } from "./helpers/portability-fixture";
import { canonicalJson } from "../apps/desktop/src/account/canonical-json";
import { syncFailureStatus } from "../apps/desktop/src/sync-engine";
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
      if (args?.request.operation === "readImportSnapshot") return emptyPortabilitySnapshot();
      if (args?.request.operation === "validateAccountSyncSnapshot") throw "Update Cadence before synchronizing account data.";
      throw new Error("Unexpected native write");
    });
    const rpc = vi.fn(() => ({ abortSignal: vi.fn(async () => ({ data: hosted, error: null })) }));
    await expect(synchronizeAccount("local", { rpc } as unknown as SupabaseClient)).resolves.toEqual({ state: "update_required", message: "Update required to synchronize" });
    expect(rpc).toHaveBeenCalledExactlyOnceWith("read_account_sync_snapshot", { contract: ACCOUNT_SYNC_CONTRACT });
    expect(native.invoke.mock.calls.some(([name, args]) => name === "auth_complete_account_sync" || args?.request.operation === "applyAccountSync")).toBe(false);
  });

  it("replans after losing the hosted commit response without uploading the local edit twice", async () => {
    const local = emptyPortabilitySnapshot();
    local.profile.timezone = "Europe/Rome";
    const expected = portabilityEntities(local);
    const committed = { ...hosted, entities: expected, fingerprint: accountSyncFingerprint({ entities: expected }) };
    let committedOnServer = false;
    const uploads: unknown[][] = [];
    const rpc = vi.fn((name, args) => {
      if (name === "read_account_sync_snapshot") {
        return { abortSignal: async () => ({ data: committedOnServer ? committed : hosted, error: null }) };
      }
      if (name !== "apply_account_sync_plan") throw new Error("Unexpected RPC");
      uploads.push(args.sync_payload.plan.writes);
      if (!committedOnServer) {
        committedOnServer = true;
        return Promise.reject(new TypeError("Network connection lost after commit"));
      }
      return Promise.resolve({ data: { status: "applied", fingerprint: committed.fingerprint, snapshot: committed }, error: null });
    });
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "auth_account_sync_context") return context;
      if (command === "auth_complete_account_sync") return;
      if (args.request.operation === "readImportSnapshot") return local;
      if (["validateAccountSyncSnapshot", "applyAccountSync"].includes(args.request.operation)) return;
      throw new Error("Unexpected native command");
    });
    const client = { rpc } as unknown as SupabaseClient;
    expect(await synchronizeAccount("local", client)).toEqual({ state: "offline" });
    expect(native.invoke.mock.calls.some(([name]) => name === "auth_complete_account_sync")).toBe(false);

    expect(await synchronizeAccount("local", client)).toMatchObject({ state: "current" });
    expect(uploads.flat()).toEqual([
      expect.objectContaining({ kind: "profile", value: expect.objectContaining({ timezone: "Europe/Rome" }) }),
    ]);
    expect(native.invoke).toHaveBeenCalledWith("auth_complete_account_sync", expect.objectContaining({
      baselineFingerprint: committed.fingerprint, outboxHighWater: context.outboxHighWater,
    }));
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
    expect(checkpoint.idempotencyKey).toBe(first.plan.idempotencyKey);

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

  it("applies one deterministic typed hosted-write payload", async () => {
    const baseline = { entities: [{ kind: "profile", id: "profile", value: { timezone: "UTC" } }] } as const;
    const local = { entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York" } }] } as const;
    const hostedSnapshot = { entities: [...baseline.entities] };
    const syncPlan = resolveAccountSync({ accountLinkId: "hosted", baseline, local, hosted: hostedSnapshot });
    const mergedFingerprint = accountSyncFingerprint({ entities: syncPlan.mergedEntities });
    const payloads: unknown[] = [];
    const client = { rpc: vi.fn(async (_name: string, args: Record<string, unknown>) => {
      payloads.push(args.sync_payload);
      return { data: { status: "applied", fingerprint: mergedFingerprint, snapshot: { schemaVersion: 1, userId: "hosted", fingerprint: mergedFingerprint, entities: syncPlan.mergedEntities } }, error: null };
    }) } as never;
    const inputs = { accountLinkId: "hosted", baseline, local, hosted: hostedSnapshot, baselineFingerprint: accountSyncFingerprint(baseline), hostedFingerprint: accountSyncFingerprint(hostedSnapshot), outboxHighWater: 2 };
    await applyHostedAccountSync(client, inputs, syncPlan, "2026-09-01T12:00:00Z");
    await applyHostedAccountSync(client, inputs, syncPlan, "2026-09-01T12:00:00Z");
    expect(payloads[0]).toEqual(payloads[1]);
    expect(payloads[0]).toMatchObject({ idempotencyKey: syncPlan.idempotencyKey, plan: { writes: [{ kind: "profile", operation: "upsert" }], mergedFingerprint, conflicts: [] } });
  });
});
