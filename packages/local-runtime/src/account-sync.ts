import { Temporal } from "@js-temporal/polyfill";
import {
  ACCOUNT_SYNC_CONTRACT, ACCOUNT_SYNC_ENTITY_KINDS, ACCOUNT_SYNC_TIME_LIMIT_MS, accountSyncBaselineFingerprint, accountSyncSnapshotKey,
  accountSyncFingerprint, resolveAccountSync, resolveReviewedAccountSync, type AccountSyncConflictDecision, type AccountSyncDayNoteCheckpoint,
  type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot, type AccountSyncSnapshotKey,
} from "@cadence/core/resolvers/account-sync.resolver";
import { travelHabitSyncJson } from "@cadence/core/services/travel-habits";
import type { Json } from "@cadence/core/types/json";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { withDeadline } from "./cancellation";
import { canonicalJson } from "./canonical-json";
import type {
  AccountSyncContext, AccountSyncPortabilitySnapshot, AccountSyncPorts, Cancellation, DayNoteCheckpoint,
} from "./ports";
import { syncJournalEntry, type SyncJournalEntry } from "./sync-journal";
import { ACCOUNT_DELETED_CODE, runAccountSync, syncFailureStatus, type AccountSyncOperations, type SyncStatus } from "./sync-loop";

// Ticket 408: the account sync round, moved from apps/desktop/src/account/account-sync.ts. Every
// effect goes through the ports; behaviour, texts and errors are unchanged.

export type HostedEnvelope = { schemaVersion: number; userId: string; fingerprint: string; entities: AccountSyncEntity[] };
export type AccountSyncInputs = {
  accountLinkId: string;
  baseline: AccountSyncSnapshot;
  local: AccountSyncSnapshot;
  hosted: AccountSyncSnapshot;
  baselineFingerprint: string;
  hostedFingerprint: string;
  outboxHighWater: number;
  committedDayNoteCheckpoints?: readonly AccountSyncDayNoteCheckpoint[];
  dayNoteCheckpointKeys?: string[];
};
/** Overrides for the three reads, for tests and callers that already hold one of them. */
export type AccountSyncReadOperations = {
  readContext: () => Promise<AccountSyncContext | null>;
  readLocal: () => Promise<AccountSyncPortabilitySnapshot>;
  readHosted: () => Promise<unknown>;
};
export type HostedApplyResult = { fingerprint: string; snapshot: HostedEnvelope };

const DEADLINE_MESSAGE = "The account synchronization attempt exceeded 30 seconds.";
const deadline = <T>(ports: Pick<AccountSyncPorts, "clock">, operation: (cancellation: Cancellation) => Promise<T>) =>
  withDeadline(ports.clock, ACCOUNT_SYNC_TIME_LIMIT_MS, DEADLINE_MESSAGE, operation);

export function readAccountSyncInputs(ports: AccountSyncPorts, profileId: string, operations: Partial<AccountSyncReadOperations> = {}): Promise<AccountSyncInputs> {
  return deadline(ports, (cancellation) => readAccountSyncInputsWithin(ports, profileId, operations, cancellation));
}

async function readAccountSyncInputsWithin(ports: AccountSyncPorts, profileId: string, operations: Partial<AccountSyncReadOperations>, cancellation: Cancellation): Promise<AccountSyncInputs> {
  const readContext = operations.readContext ?? (() => ports.store.readAccountSyncContext());
  const context = await readContext();
  if (!context) throw new Error("Finish linking the account before synchronizing.");
  const [local, hostedValue] = await Promise.all([
    (operations.readLocal ?? (() => ports.store.readImportSnapshot(profileId)))(),
    (operations.readHosted ?? (() => readHostedAccountSyncEnvelope(ports, cancellation)))(),
  ]);
  const hosted = hostedEnvelope(hostedValue);
  if (hosted.userId !== context.hostedUserId) throw new Error("The hosted snapshot belongs to another account.");
  if (!hosted.entities.some(({ kind }) => kind === "profile")) await refuseProfilelessSnapshot(ports);
  return {
    accountLinkId: context.hostedUserId,
    baseline: baselineSnapshot(context.baselineJson),
    local: { entities: portabilityEntities(local) },
    hosted: { fingerprint: hosted.fingerprint, entities: hosted.entities },
    baselineFingerprint: context.baselineFingerprint,
    hostedFingerprint: hosted.fingerprint,
    outboxHighWater: context.outboxHighWater,
    ...await dayNoteRecovery(ports, hosted.userId, context.dayNoteCheckpoints ?? [], cancellation),
  };
}

/**
 * Ticket 406. Every live account has a profile row. A deleted account's access token stays
 * valid until it expires, and the snapshot RPC then answers an empty snapshot: planning
 * against it would read as the account deleting every row. Never plan against it. Supabase
 * Auth answers the same token with 403 `user_not_found` (checked on the local stack); that
 * proves the deletion. Anything else is an invalid snapshot, which fails and retries.
 */
async function refuseProfilelessSnapshot(ports: AccountSyncPorts): Promise<never> {
  let code: unknown;
  try { code = await ports.http.authErrorCode(); } catch { code = undefined; }
  if (code === ACCOUNT_DELETED_CODE) throw Object.assign(new Error("The Cadence account was deleted."), { code: ACCOUNT_DELETED_CODE });
  throw new Error("The hosted account snapshot is invalid.");
}

/** A checkpoint is written before the RPC. Only the hosted account's receipt proves it committed. */
export async function dayNoteRecovery(ports: AccountSyncPorts, hostedUserId: string, checkpoints?: DayNoteCheckpoint[], cancellation?: Cancellation) {
  const pending = checkpoints ?? await ports.store.readDayNoteCheckpoints(hostedUserId);
  const confirmed: { checkpoint: DayNoteCheckpoint; createdAt: string }[] = [];
  for (const checkpoint of pending) {
    const data = await ports.http.readApplyReceipt({ userId: hostedUserId, idempotencyKey: checkpoint.idempotencyKey, withCreatedAt: true, cancellation });
    if (!data) continue;
    if (data.result_fingerprint !== checkpoint.resultFingerprint) throw new Error("The day note synchronization receipt does not match the saved plan.");
    confirmed.push({ checkpoint, createdAt: data.created_at ?? "" });
  }
  confirmed.sort((a, b) => Temporal.Instant.compare(a.createdAt, b.createdAt));
  return { committedDayNoteCheckpoints: confirmed.map(({ checkpoint }) => checkpoint), dayNoteCheckpointKeys: pending.map(checkpoint => checkpoint.idempotencyKey) };
}

// ---- Ticket 406 / 408: a lost apply reply and the sync journal -----------------------------
// The plan is journaled before apply_account_sync_plan is sent and cleared once this device
// records the result. While an entry is there, the next sync first asks the account's receipt
// whether that plan committed (the receipt's result fingerprint is the plan's merged
// fingerprint, as the day-note recovery checks). No receipt: the plan never committed; the
// entry is discarded and the sync plans afresh. A receipt:
// - durable journal (Ticket 408): finish the local apply from the entry, then record the
//   merged result as the baseline. When the local store refuses the entry's writes (a row
//   changed since, or the writes already committed before a crash), fall back to the rule below.
// - otherwise (Ticket 406): record the baseline the lost reply would have given: the merged
//   rows, except the rows the plan still had to write here, which keep this device's version so
//   the next plan brings them in. The person's newer edits then sync as ordinary changes.
// Day-note plans keep their own persisted checkpoint recovery (dayNoteRecovery).

/** The baseline a lost reply would have recorded, minus the rows this device has not written yet. */
export function lostReplyBaseline(plan: Pick<AccountSyncPlan, "localWrites" | "mergedEntities">, local: Pick<AccountSyncSnapshot, "entities">): AccountSyncEntity[] {
  const key = (row: { kind: string; id: string }) => `${row.kind}:${row.id}`;
  const unwritten = new Set(plan.localWrites.map(key));
  const localRows = new Map(local.entities.map((row) => [key(row), row]));
  return [...plan.mergedEntities.filter((row) => !unwritten.has(key(row))),
    ...[...unwritten].flatMap((rowKey) => localRows.get(rowKey) ?? [])];
}

/** Recovers a journal entry left behind. True when it recorded the plan's result. */
export async function recoverSyncJournal(ports: AccountSyncPorts): Promise<boolean> {
  const { journal } = ports.store;
  const entry = await journal.read();
  if (!entry) return false;
  const receipt = await ports.http.readApplyReceipt({ userId: entry.accountLinkId, idempotencyKey: entry.idempotencyKey });
  // No receipt: the plan never committed. Another result: not this plan. Plan afresh.
  if (!receipt || receipt.result_fingerprint !== entry.mergedFingerprint) { await journal.clear(entry.idempotencyKey); return false; }
  // A first link records its result with its own guarded commit; the first-link retry owns it.
  if (journal.durable && entry.firstLink) { await journal.clear(entry.idempotencyKey); return false; }
  const entities = journal.durable ? await finishLocalApply(ports, entry) : lostReplyBaseline(entry, { entities: entry.localRows });
  const fingerprint = accountSyncFingerprint({ entities });
  try {
    await ports.store.completeAccountSync({
      hostedUserId: entry.accountLinkId, expectedBaselineFingerprint: entry.baselineFingerprint, idempotencyKey: entry.idempotencyKey,
      baselineFingerprint: fingerprint, baselineJson: JSON.stringify({ schemaVersion: 1, userId: entry.accountLinkId, fingerprint, entities }),
      dayNoteCheckpointKeys: [], outboxHighWater: entry.outboxHighWater, completedAt: ports.clock.now(),
    });
  } catch (failure) {
    // The baseline moved on since (a later sync completed): nothing to recover.
    if (/stale baseline/.test(failure instanceof Error ? failure.message : String(failure))) { await journal.clear(entry.idempotencyKey); return false; }
    throw failure;
  }
  await journal.clear(entry.idempotencyKey);
  return true;
}

/** Durable journal: applies the entry's local writes; the merged rows become the baseline. */
async function finishLocalApply(ports: AccountSyncPorts, entry: SyncJournalEntry): Promise<AccountSyncEntity[]> {
  const context = await ports.store.readAccountSyncContext();
  // The link or its baseline changed since the entry was written: the completion below refuses
  // it as stale, so this device must not take the entry's writes either.
  const current = context?.hostedUserId === entry.accountLinkId && context.baselineFingerprint === entry.baselineFingerprint;
  if (entry.profileId !== null && current) {
    try {
      await ports.store.applyAccountSync({ profileId: entry.profileId, writes: [...entry.localWrites] });
      return [...entry.mergedEntities];
    } catch (failure) {
      ports.log?.info("sync_journal_local_apply_refused", { message: failure instanceof Error ? failure.message : String(failure) });
    }
  }
  return lostReplyBaseline(entry, { entities: entry.localRows });
}

async function completeAccountSync(ports: AccountSyncPorts, inputs: AccountSyncInputs, plan: AccountSyncPlan, hosted: HostedApplyResult, completedAt: string) {
  await ports.store.completeAccountSync({
    hostedUserId: inputs.accountLinkId,
    expectedBaselineFingerprint: inputs.baselineFingerprint,
    idempotencyKey: plan.idempotencyKey!,
    baselineFingerprint: hosted.fingerprint,
    baselineJson: JSON.stringify(hosted.snapshot),
    dayNoteCheckpointKeys: inputs.dayNoteCheckpointKeys ?? [],
    outboxHighWater: inputs.outboxHighWater,
    completedAt,
  });
  // Clears whatever entry is there, as Ticket 406's in-memory plan was forgotten here.
  const left = await ports.store.journal.read();
  if (left) await ports.store.journal.clear(left.idempotencyKey);
}

export function readHostedAccountSyncEnvelope(ports: AccountSyncPorts, cancellation?: Cancellation): Promise<HostedEnvelope> {
  if (!cancellation) return deadline(ports, (token) => readHostedAccountSyncEnvelope(ports, token));
  return (async () => {
    const data = await ports.http.readAccountSyncSnapshot({ contract: ACCOUNT_SYNC_CONTRACT, cancellation });
    const envelope = hostedEnvelope(data);
    if (accountSyncFingerprint(envelope) !== envelope.fingerprint) throw new Error("The hosted account snapshot fingerprint is invalid.");
    await ports.store.validateAccountSyncSnapshot(envelope.entities);
    return envelope;
  })();
}

export function planAccountSync(ports: AccountSyncPorts, profileId: string, operations?: Partial<AccountSyncReadOperations>): Promise<{ inputs: AccountSyncInputs; plan: AccountSyncPlan }> {
  return deadline(ports, async (cancellation) => {
    await recoverSyncJournal(ports);
    const inputs = await readAccountSyncInputsWithin(ports, profileId, operations ?? {}, cancellation);
    if (accountSyncFingerprint(inputs.hosted) !== inputs.hostedFingerprint) throw new Error("The hosted account snapshot fingerprint is invalid.");
    return { inputs, plan: resolveAccountSync(inputs) };
  });
}

export async function applyHostedAccountSync(ports: AccountSyncPorts, inputs: AccountSyncInputs, plan: AccountSyncPlan,
  attemptedAt: string, options: { profileId?: string; firstLink?: boolean } = {}): Promise<HostedApplyResult> {
  if (plan.conflicts.length || !plan.idempotencyKey || !plan.fingerprints.merged) throw new Error("Account synchronization conflicts must be resolved before apply.");
  if (plan.fingerprints.baseline !== accountSyncBaselineFingerprint(inputs.baseline) || plan.fingerprints.local !== accountSyncFingerprint(inputs.local) || plan.fingerprints.hosted !== inputs.hostedFingerprint) throw new Error("The account synchronization plan is stale.");
  const rpcPlan = { writes: plan.hostedWrites, mergedFingerprint: plan.fingerprints.merged, conflicts: [] };
  const syncPayload = { schemaVersion: 1, contract: ACCOUNT_SYNC_CONTRACT, idempotencyKey: plan.idempotencyKey, baselineFingerprint: plan.fingerprints.baseline,
      localFingerprint: plan.fingerprints.local, hostedFingerprint: plan.fingerprints.hosted, planFingerprint: ports.crypto.sha256(canonicalJson(rpcPlan)), plan: rpcPlan, attemptedAt };
  if (plan.dayNoteCheckpoint) {
    await ports.store.stageDayNoteCheckpoint({ hostedUserId: inputs.accountLinkId, attemptedAt,
      checkpoint: { idempotencyKey: plan.idempotencyKey, resultFingerprint: plan.fingerprints.merged, ...plan.dayNoteCheckpoint } });
  }
  if (!plan.dayNoteCheckpoint) {
    await ports.store.journal.write(syncJournalEntry({ accountLinkId: inputs.accountLinkId, profileId: options.profileId ?? null,
      baselineFingerprint: inputs.baselineFingerprint, outboxHighWater: inputs.outboxHighWater, plan, local: inputs.local,
      dayNoteCheckpointKeys: inputs.dayNoteCheckpointKeys, firstLink: options.firstLink, createdAt: attemptedAt }));
  }
  const result = await ports.http.applyAccountSyncPlan(syncPayload);
  if (!isRecord(result) || result.status !== "applied" || typeof result.fingerprint !== "string") throw new Error("Hosted account synchronization returned an invalid result.");
  const snapshot = hostedEnvelope(result.snapshot);
  if (snapshot.fingerprint !== result.fingerprint || accountSyncFingerprint(snapshot) !== result.fingerprint) throw new Error("Hosted account synchronization returned an invalid fingerprint.");
  return { fingerprint: result.fingerprint, snapshot };
}

export async function synchronizeAccount(ports: AccountSyncPorts, profileId: string): Promise<SyncStatus> {
  let inputs: AccountSyncInputs | null = null;
  let planned: AccountSyncPlan | null = null;
  let hosted: HostedApplyResult | null = null;
  const operations: AccountSyncOperations = {
    readInputs: async () => {
      const result = await planAccountSync(ports, profileId);
      inputs = result.inputs;
      planned = result.plan;
      return result.inputs;
    },
    plan: () => {
      if (!planned) throw new Error("The synchronization plan is unavailable.");
      return planned;
    },
    applyHosted: async (plan) => {
      if (!inputs) throw new Error("The synchronization inputs are unavailable.");
      hosted = await applyHostedAccountSync(ports, inputs, plan, ports.clock.now(), { profileId });
      return { fingerprint: hosted.fingerprint };
    },
    applyLocal: async (plan) => {
      await ports.store.applyAccountSync({ profileId, writes: [...plan.localWrites] });
    },
    // runAccountSync passes the fingerprint and high-water these hold.
    complete: async ({ plan, completedAt }) => {
      if (!inputs || !hosted || !plan.idempotencyKey) throw new Error("The synchronization result is unavailable.");
      await completeAccountSync(ports, inputs, plan, hosted, completedAt);
    },
    now: () => ports.clock.now(),
  };
  return runAccountSync(operations);
}

export async function synchronizeReviewedAccount(ports: AccountSyncPorts, profileId: string, reviewed: AccountSyncInputs,
  decisions: readonly AccountSyncConflictDecision[]): Promise<SyncStatus> {
  try {
    await recoverSyncJournal(ports);
    const current = await readAccountSyncInputs(ports, profileId);
    const plan = resolveReviewedAccountSync({ ...current, reviewedFingerprints: {
      baseline: accountSyncBaselineFingerprint(reviewed.baseline), local: accountSyncFingerprint(reviewed.local), hosted: reviewed.hostedFingerprint,
    }, decisions });
    const hosted = await applyHostedAccountSync(ports, current, plan, ports.clock.now(), { profileId });
    await ports.store.applyAccountSync({ profileId, writes: [...plan.localWrites] });
    const completedAt = ports.clock.now();
    await completeAccountSync(ports, current, plan, hosted, completedAt);
    return { state: "current", completedAt };
  } catch (error) {
    return syncFailureStatus(error);
  }
}

export function portabilityEntities(snapshot: AccountSyncPortabilitySnapshot): AccountSyncEntity[] {
  const travel = snapshot.travelSettings ?? {
    enabled: false, baseLocationText: null, mode: null, navigationPreference: null,
    routingConsentAt: null, onboardingCompletedAt: null, updatedAt: snapshot.profile.created_at,
  };
  const entities: AccountSyncEntity[] = [{ kind: "profile", id: "profile", value: {
    timezone: snapshot.profile.timezone,
    travel_enabled: travel.enabled,
    base_location_text: travel.baseLocationText,
    travel_mode: travel.mode,
    navigation_preference: travel.navigationPreference,
    routing_consent_at: travel.routingConsentAt,
    onboarding_completed_at: travel.onboardingCompletedAt,
    updated_at: travel.updatedAt,
    ...travelHabitSyncJson(travel.habits),
  } }];
  add(entities, "category", snapshot.categories);
  for (const graph of snapshot.graphs) {
    add(entities, "behavior", [graph.behavior]);
    add(entities, "schedule", graph.schedules);
    add(entities, "schedule_slot", graph.slots);
  }
  // The snapshot key of each kind comes from the account sync contract; tsc fails when it is
  // not a key of the snapshot. The order is kept as it was, because the saved baseline JSON keeps it.
  // A required collection has no fallback: a snapshot without it stops the sync (add() throws)
  // instead of reading as empty. Only a collection that older snapshots lack reads as empty.
  for (const kind of REQUIRED_FLAT_KINDS) add(entities, kind, snapshot[accountSyncSnapshotKey(kind)]);
  for (const kind of OPTIONAL_FLAT_KINDS) add(entities, kind, snapshot[accountSyncSnapshotKey(kind)] ?? []);
  return entities;
}

// Every kind outside the profile and the Behavior graphs, split by whether the snapshot key is
// optional. tsc fails when a kind is missing, or when a kind sits in the wrong list.
type FlatKind = Exclude<AccountSyncEntity["kind"], "profile" | "category" | "behavior" | "schedule" | "schedule_slot">;
type FlatKindWithOptionalKey = {
  [K in FlatKind]: undefined extends AccountSyncPortabilitySnapshot[AccountSyncSnapshotKey<K>] ? K : never;
}[FlatKind];
const REQUIRED_FLAT_KINDS = [
  "definition_event", "configuration_event", "occurrence", "status_event", "time_session", "import_run", "mapping",
  "imported_note", "imported_intervention",
] as const satisfies readonly Exclude<FlatKind, FlatKindWithOptionalKey>[];
const OPTIONAL_FLAT_KINDS = [
  "reminder_delivery", "note_shortcut_state", "place_label_settings",
  "place_marker", "completion_place_label", "where_suggestion_dismissal", "day_note", "period",
  "behavior_source_link", "occurrence_source_match", "occurrence_move",
] as const satisfies readonly FlatKindWithOptionalKey[];
type UnlistedKind = Exclude<FlatKind, (typeof REQUIRED_FLAT_KINDS)[number] | (typeof OPTIONAL_FLAT_KINDS)[number]>;
export const everyKindReachesThePlanner: [UnlistedKind] extends [never] ? true : UnlistedKind = true;

export function normalizeAccountSyncBaseline(snapshot: AccountSyncSnapshot | AccountSyncPortabilitySnapshot): AccountSyncSnapshot {
  return "entities" in snapshot ? { entities: snapshot.entities.map(entity) } : { entities: portabilityEntities(snapshot) };
}

function add(output: AccountSyncEntity[], kind: AccountSyncEntity["kind"], rows: readonly unknown[]) {
  for (const row of rows) {
    if (!isRecord(row) || typeof row.id !== "string") throw new Error(`The local ${kind} snapshot contains an invalid row.`);
    const value = kind === "category" ? { description: null, ...row }
      : kind === "note_shortcut_state" ? Object.fromEntries(Object.entries(row).filter(([key]) => key !== "user_id"))
      : row;
    output.push({ kind, id: row.id, value: json(value) });
  }
}

function baselineSnapshot(value: string): AccountSyncSnapshot {
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { throw new Error("The saved account baseline is invalid."); }
  if (isRecord(parsed) && Array.isArray(parsed.entities)) return { fingerprint: typeof parsed.fingerprint === "string" ? parsed.fingerprint : undefined, entities: parsed.entities.map(entity) };
  if (isPortabilitySnapshot(parsed)) return normalizeAccountSyncBaseline(parsed);
  throw new Error("The saved account baseline is invalid.");
}

export function hostedEnvelope(value: unknown): HostedEnvelope {
  if (!isRecord(value) || value.schemaVersion !== 1 || typeof value.userId !== "string" || typeof value.fingerprint !== "string" || !/^[a-f0-9]{64}$/.test(value.fingerprint) || !Array.isArray(value.entities)) {
    throw new Error("The hosted account snapshot is invalid.");
  }
  return { schemaVersion: 1, userId: value.userId, fingerprint: value.fingerprint, entities: value.entities.map(entity) };
}

function entity(value: unknown): AccountSyncEntity {
  if (!isRecord(value) || typeof value.kind !== "string" || !ACCOUNT_SYNC_ENTITY_KINDS.includes(value.kind as AccountSyncEntity["kind"]) || typeof value.id !== "string" || !("value" in value)) throw new Error("The account snapshot contains an invalid entity.");
  return { kind: value.kind as AccountSyncEntity["kind"], id: value.id, value: json(value.kind === "category" && isRecord(value.value) ? { description: null, ...value.value } : value.value) };
}
function isPortabilitySnapshot(value: unknown): value is PortabilitySnapshot {
  return isRecord(value) && isRecord(value.profile) && typeof value.profile.timezone === "string" && Array.isArray(value.categories) && Array.isArray(value.graphs) && Array.isArray(value.occurrences);
}
function isRecord(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }
function json(value: unknown): Json {
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.map(json);
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined).map(([key, item]) => [key, json(item)]));
  throw new Error("The account snapshot contains a non-JSON value.");
}
