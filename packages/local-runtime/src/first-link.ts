import { Temporal } from "@js-temporal/polyfill";
import { resolveBehaviorLogImportMergePreview } from "@cadence/core/resolvers/behaviorlog-import.resolver";
import { assembleBehaviorLogExistingRecords } from "@cadence/core/services/behaviorlog-existing";
import { graphRecord } from "@cadence/core/services/behaviorlog-write-plan";
import { firstLinkIncludesTravel, preparePrivateFirstLinkImport } from "@cadence/core/services/first-account-link";
import type { BehaviorLogFile } from "@cadence/core/types/export";
import type { BehaviorLogImportMergePreviewResult } from "@cadence/core/types/behaviorlog-import";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import type { Json } from "@cadence/core/types/json";
import { accountSyncBaselineFingerprint, accountSyncFingerprint, resolveAccountSync, resolveFirstLinkReplacement, resolveReviewedAccountSync, type AccountSyncConflict, type AccountSyncConflictDecision, type AccountSyncEntity, type AccountSyncPlan, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { applyHostedAccountSync, dayNoteRecovery, normalizeAccountSyncBaseline, portabilityEntities, readHostedAccountSyncEnvelope, syncBaselineRows, type AccountSyncInputs, type HostedApplyResult, type HostedEnvelope } from "./account-sync";
import { canonicalJson } from "./canonical-json";
import type { AccountSyncPortabilitySnapshot, FirstLinkAttempt, FirstLinkChoice, FirstLinkPorts } from "./ports";

// Ticket 408: the first account link, moved from apps/desktop/src/account/first-link.ts. Every
// effect goes through the ports; behaviour, texts and errors are unchanged.

type Choice = FirstLinkChoice;
type JsonRow = Record<string, Json | undefined>;
export type FirstLinkConflict = { inputs: AccountSyncInputs; conflicts: readonly AccountSyncConflict[]; attempt: Attempt & { choice: Choice }; backupPath?: string | null };
export type FirstLinkResult = { status: "complete"; backupPath: string | null } | ({ status: "conflict"; count: number } & Partial<FirstLinkConflict>);
export type FirstLinkCommitOps<T> = {
  importHosted: () => Promise<{ conflictCount: number; conflict?: FirstLinkConflict }>;
  backupLocal: () => Promise<string>;
  readHosted: () => Promise<T>;
  applyLocal: (snapshot: T, backupPath: string | null) => Promise<FirstLinkConflict | { baseline: unknown } | void>;
  saveBaseline: (snapshot: unknown, backupPath: string | null) => Promise<void>;
};
type Attempt = FirstLinkAttempt;
class FirstLinkCommitError extends Error {
  constructor(message: string, readonly backupPath: string, cause: unknown) { super(message, { cause }); }
}

export function firstLinkFailureBackupPath(error: unknown) {
  return error instanceof FirstLinkCommitError ? error.backupPath : undefined;
}

export function stabilizeFirstLinkAttempt(proposed: Attempt, begin: (value: Attempt) => Promise<Attempt>): Promise<Attempt> {
  return begin(proposed);
}

export function assertFirstLinkLocalUnchanged(currentFingerprint: string, pendingFingerprint: string) {
  if (currentFingerprint !== pendingFingerprint) throw new Error("Local data changed after the first-link choice. Cancel the account link and start it again before uploading data.");
}

export async function commitFirstLink<T>(choice: Choice, operations: FirstLinkCommitOps<T>): Promise<FirstLinkResult> {
  if (choice === "import") {
    const imported = await operations.importHosted();
    if (imported.conflictCount) return { status: "conflict", count: imported.conflictCount, ...imported.conflict };
  }
  const backupPath = choice === "ignore" ? await operations.backupLocal() : null;
  try {
    const snapshot = await operations.readHosted();
    const local = await operations.applyLocal(snapshot, backupPath);
    if (local && "conflicts" in local && local.conflicts.length) return { status: "conflict", count: local.conflicts.length, ...local, backupPath };
    await operations.saveBaseline(local && "baseline" in local ? local.baseline : snapshot, backupPath);
    return { status: "complete", backupPath };
  } catch (error) {
    if (!backupPath) throw error;
    throw new FirstLinkCommitError(error instanceof Error ? error.message : "First account link failed.", backupPath, error);
  }
}

export async function finishFirstAccountLink(ports: FirstLinkPorts, input: { profileId: string; hostedUserId: string; choice: Choice; attemptId?: string }): Promise<FirstLinkResult> {
  return run(ports, input);
}

export function completedFirstLinkState(result: Extract<FirstLinkResult, { status: "complete" }>) {
  return { firstLink: { recognized: false, complete: true, backupPath: result.backupPath ?? undefined }, syncReady: true } as const;
}

export function recoverRejectedFirstLinkReview(reviewed: FirstLinkConflict, message: string) {
  return { recognized: true, backupPath: reviewed.backupPath ?? undefined,
    error: `The account data changed before those decisions were applied. Choose the data path again. ${message}` };
}

export async function finishReviewedFirstAccountLink(ports: FirstLinkPorts, input: { profileId: string; reviewed: FirstLinkConflict; decisions: readonly AccountSyncConflictDecision[] }): Promise<Extract<FirstLinkResult, { status: "complete" }>> {
  if (input.reviewed.attempt.choice === "ignore") {
    throw new Error("Ignore no longer uses conflict review. Cancel the account link and start it again.");
  }
  const [local, hosted] = await Promise.all([
    ports.store.readImportSnapshot(input.profileId),
    readHostedSnapshot(ports, input.reviewed.inputs.accountLinkId),
  ]);
  const rawLocal = { entities: portabilityEntities(local) };
  const privateImport = input.reviewed.attempt.choice === "import" && firstLinkIncludesTravel(parseAccountSyncSnapshot(input.reviewed.attempt.preAttemptBaselineJson));
  const current: AccountSyncInputs = { ...input.reviewed.inputs, local: privateImport ? preparePrivateFirstLinkImport(rawLocal, hosted).local : rawLocal, hosted: { fingerprint: hosted.fingerprint, entities: hosted.entities },
    ...(local.dayNotes?.length ? await dayNoteRecovery(ports, hosted.userId) : {}),
    hostedFingerprint: hosted.fingerprint, outboxHighWater: local.revision, logMark: local.logMark, hostedCursor: hosted.cursor ?? null };
  const plan = resolveReviewedAccountSync({ ...current, firstLink: true, reviewedFingerprints: {
    baseline: accountSyncBaselineFingerprint(input.reviewed.inputs.baseline), local: accountSyncFingerprint(input.reviewed.inputs.local), hosted: input.reviewed.inputs.hostedFingerprint,
  }, decisions: input.decisions, noteShortcutExclusionPolicy: input.reviewed.attempt.choice === "import" ? "preserve" : "discard_local" });
  const localReplacement = resolveFirstLinkReplacement({ ...current, local: rawLocal, hosted: { entities: plan.mergedEntities } });
  const reviewedPlan: AccountSyncPlan = { ...plan, localWrites: localReplacement.localWrites };
  const applied = await applyFirstLinkPlan(ports, input.profileId, current, reviewedPlan, { hostedUserId: current.accountLinkId,
    choice: input.reviewed.attempt.choice, attemptId: input.reviewed.attempt.attemptId,
    localFingerprint: input.reviewed.attempt.localFingerprint, hostedFingerprint: input.reviewed.attempt.hostedFingerprint,
    expectedRevision: local.revision, backupPath: input.reviewed.backupPath ?? null });
  void applied;
  return { status: "complete", backupPath: input.reviewed.backupPath ?? null };
}

async function run(ports: FirstLinkPorts, { profileId, hostedUserId, choice, attemptId: requestedAttemptId = ports.crypto.randomId() }: { profileId: string; hostedUserId: string; choice: Choice; attemptId?: string }): Promise<FirstLinkResult> {
  let completionCommitted = false;
  const completed = await ports.store.readImportSnapshot(profileId);
  const proposedLocalFingerprint = firstLinkLocalFingerprint(completed);
  const preAttemptBaselineJson = canonicalJson({ entities: portabilityEntities(completed) });
  const initialHosted = await readHostedSnapshot(ports, hostedUserId);
  const proposedHostedFingerprint = initialHosted.fingerprint;
  const pending = await stabilizeFirstLinkAttempt({ attemptId: requestedAttemptId, localFingerprint: proposedLocalFingerprint, hostedFingerprint: proposedHostedFingerprint, preAttemptBaselineJson },
    (value) => ports.firstLinkStore.beginFirstLink({ hostedUserId, choice, ...value, createdAt: instantNow(ports) }));
  const { attemptId, localFingerprint, hostedFingerprint, preAttemptBaselineJson: savedPreAttemptBaselineJson } = pending;
  assertFirstLinkLocalUnchanged(proposedLocalFingerprint, localFingerprint);
  return commitFirstLink(choice, {
    importHosted: async () => {
      if (firstLinkIncludesTravel(parseAccountSyncSnapshot(savedPreAttemptBaselineJson))) return { conflictCount: 0 };
      const files = await ports.firstLinkStore.readBehaviorLogFiles();
      const preview = resolveBehaviorLogImportMergePreview({ files, existing: existingRecordsFromHostedEnvelope(initialHosted), reminderChannel: "browser_push" });
      const conflictCount = preview.mergePreview.conflictCount || preview.errors.length;
      if (!preview.valid || conflictCount) {
        const { inputs, plan } = planFirstLinkReconciliation({ accountLinkId: hostedUserId, local: { entities: portabilityEntities(completed) },
          hosted: { fingerprint: initialHosted.fingerprint, entities: initialHosted.entities }, choice, localUnchanged: false, outboxHighWater: completed.revision });
        if (!plan.conflicts.length) throw new Error("The first-link import cannot be reconciled automatically. Cancel the account link or change the conflicting records first.");
        return { conflictCount: plan.conflicts.length, conflict: { inputs, conflicts: plan.conflicts, attempt: { attemptId, localFingerprint, hostedFingerprint, preAttemptBaselineJson: savedPreAttemptBaselineJson, choice } } };
      }
      await applyHostedImport(ports, hostedUserId, files, preview, attemptId);
      return { conflictCount: 0 };
    },
    backupLocal: () => ports.firstLinkStore.createProtectedBackup(),
    readHosted: () => readHostedSnapshot(ports, hostedUserId),
    applyLocal: async (snapshot, backupPath) => {
      const result = await replaceLocalFromHosted(ports, profileId, hostedUserId, snapshot, choice, attemptId, localFingerprint, hostedFingerprint, backupPath, savedPreAttemptBaselineJson);
      if (result && "baseline" in result) completionCommitted = true;
      return result && "conflicts" in result ? { ...result, attempt: { attemptId, localFingerprint, hostedFingerprint, preAttemptBaselineJson: savedPreAttemptBaselineJson, choice } } : result;
    },
    saveBaseline: async () => { if (!completionCommitted) throw new Error("The first-link replacement did not commit."); },
  });
}

async function readHostedSnapshot(ports: FirstLinkPorts, userId: string): Promise<HostedEnvelope> {
  const envelope = await readHostedAccountSyncEnvelope(ports);
  if (envelope.userId !== userId) throw new Error("The hosted snapshot belongs to another account.");
  return envelope;
}

export function existingRecordsFromHostedEnvelope(envelope: HostedEnvelope) {
  const categories = hostedRows<PortabilitySnapshot["categories"][number]>(envelope, "category");
  const behaviors = hostedRows<PortabilitySnapshot["graphs"][number]["behavior"]>(envelope, "behavior");
  const schedules = hostedRows<PortabilitySnapshot["graphs"][number]["schedules"][number]>(envelope, "schedule");
  const slots = hostedRows<PortabilitySnapshot["graphs"][number]["slots"][number]>(envelope, "schedule_slot");
  const graphs: PortabilitySnapshot["graphs"] = behaviors.map((behavior) => ({ behavior,
    schedules: schedules.filter((row) => row.behavior_id === behavior.id), slots: slots.filter((row) => row.behavior_id === behavior.id), revision: 0 }));
  return assembleBehaviorLogExistingRecords({
    behaviors: graphs.map((graph) => graphRecord(graph, categories)),
    occurrences: hostedRows<PortabilitySnapshot["occurrences"][number]>(envelope, "occurrence"),
    statusEvents: hostedRows<PortabilitySnapshot["statusEvents"][number]>(envelope, "status_event"),
    definitionEvents: hostedRows<PortabilitySnapshot["definitionEvents"][number]>(envelope, "definition_event"),
    configurationEvents: hostedRows<PortabilitySnapshot["configurationEvents"][number]>(envelope, "configuration_event"),
    timeSessions: hostedRows<PortabilitySnapshot["timeSessions"][number]>(envelope, "time_session"),
    importRuns: hostedRows<PortabilitySnapshot["importRuns"][number]>(envelope, "import_run"),
    mappings: hostedRows<PortabilitySnapshot["mappings"][number]>(envelope, "mapping"),
    importedNotes: hostedRows<PortabilitySnapshot["importedNotes"][number]>(envelope, "imported_note"),
    importedInterventions: hostedRows<PortabilitySnapshot["importedInterventions"][number]>(envelope, "imported_intervention"),
  });
}

function hostedRows<T>(envelope: HostedEnvelope, kind: AccountSyncEntity["kind"]): T[] {
  return envelope.entities.filter((entity) => entity.kind === kind).map((entity) => ({ ...object(entity.value), id: entity.id, user_id: envelope.userId }) as T);
}

function object(value: Json | undefined): JsonRow {
  if (!value || Array.isArray(value) || typeof value !== "object") throw new Error("The hosted account snapshot contains an invalid row.");
  return value;
}

async function applyHostedImport(ports: FirstLinkPorts, userId: string, files: BehaviorLogFile[], preview: BehaviorLogImportMergePreviewResult, attemptId: string) {
  const now = instantNow(ports);
  const previewId = uuidFrom(ports, attemptId, "hosted-preview");
  if (await ports.firstLinkHttp.hasAppliedImport(previewId)) return;
  const summary = visiblePreview(preview);
  const run = { id: previewId, user_id: userId, bundle_format: "behaviorlog.bundle", schema_version: preview.summary.schemaVersion, manifest_sha256: manifestHash(ports, files), bundle_fingerprint: preview.bundleFingerprint,
    producer_name: "Cadence Tracker", producer_version: "0.1.0", subject_id_strategy: null, privacy_redaction_level: null, import_mode: "merge_preview", status: "previewed",
    accepted_preview_run_id: null, accepted_preview_fingerprint: null, dry_run_summary: summary, failure_message: null, started_at: now, completed_at: now, created_at: now, updated_at: now };
  await ports.firstLinkHttp.insertImportRun(run);
  const payload = { accepted_preview_run_id: previewId, accepted_preview_fingerprint: preview.previewFingerprint, import_mode: "merge_by_user_approved_plan", completed_at: now,
    intervention_rules_present: files.some(({ path }) => path === "data/intervention_rules.jsonl"), run: { bundle_format: run.bundle_format, schema_version: run.schema_version, manifest_sha256: run.manifest_sha256,
      bundle_fingerprint: run.bundle_fingerprint, producer_name: run.producer_name, producer_version: run.producer_version, subject_id_strategy: null, privacy_redaction_level: null,
      dry_run_summary: { ...summary, ...(preview.portability ? { portability: preview.portability } : {}) } }, preview };
  const data = await ports.firstLinkHttp.applyBehaviorLogImport(payload);
  if (!data || typeof data !== "object" || (data as Record<string, unknown>).status === "failed") throw new Error("Hosted first-link import failed atomically.");
}

async function replaceLocalFromHosted(ports: FirstLinkPorts, profileId: string, hostedUserId: string, hosted: HostedEnvelope, choice: Choice, attemptId: string,
  originalLocalFingerprint: string, hostedFingerprint: string, backupPath: string | null, preAttemptBaselineJson: string) {
  const local = await ports.store.readImportSnapshot(profileId);
  return reconcileLocalFromHosted(ports, profileId, hostedUserId, hosted, local, choice, attemptId, originalLocalFingerprint, hostedFingerprint, backupPath, preAttemptBaselineJson);
}

export function firstLinkLocalFingerprint(snapshot: Parameters<typeof portabilityEntities>[0]) {
  return accountSyncFingerprint({ entities: portabilityEntities(snapshot) });
}

export function localChangedSinceFirstLinkAttempt(snapshot: Parameters<typeof portabilityEntities>[0], originalFingerprint: string) {
  return firstLinkLocalFingerprint(snapshot) !== originalFingerprint;
}

export async function reconcileLocalFromHosted(ports: FirstLinkPorts, profileId: string, hostedUserId: string, hosted: HostedEnvelope, local: AccountSyncPortabilitySnapshot, choice: Choice,
  attemptId: string, localFingerprint: string, hostedFingerprint: string, backupPath: string | null, preAttemptBaselineJson: string) {
  const localSnapshot: AccountSyncSnapshot = { entities: portabilityEntities(local) };
  const hostedSnapshot: AccountSyncSnapshot = { fingerprint: hosted.fingerprint, entities: hosted.entities };
  const original = parseAccountSyncSnapshot(preAttemptBaselineJson);
  const privateImport = choice === "import" && firstLinkIncludesTravel(original);
  const prepared = privateImport ? preparePrivateFirstLinkImport(localSnapshot, hostedSnapshot) : null;
  const baseline = prepared?.baseline ?? firstLinkAccountSyncBaseline(original, choice);
  const { inputs, plan } = planFirstLinkReconciliation({ accountLinkId: hostedUserId, baseline, local: prepared?.local ?? localSnapshot, hosted: hostedSnapshot, choice,
    ...(local.dayNotes?.length && choice !== "ignore" ? await dayNoteRecovery(ports, hostedUserId) : {}),
    localUnchanged: !localChangedSinceFirstLinkAttempt(local, localFingerprint), outboxHighWater: local.revision });
  if (plan.conflicts.length) return { inputs, conflicts: plan.conflicts };
  const localWrites = privateImport ? resolveFirstLinkReplacement({ ...inputs, local: localSnapshot, hosted: { entities: plan.mergedEntities } }).localWrites : plan.localWrites;
  // Ticket 410 (B4): the first link's baseline rows carry the local read's log mark and the hosted cursor.
  const applied = await applyFirstLinkPlan(ports, profileId, { ...inputs, logMark: local.logMark, hostedCursor: hosted.cursor ?? null }, { ...plan, localWrites }, { hostedUserId, choice, attemptId,
    localFingerprint, hostedFingerprint, expectedRevision: local.revision, backupPath });
  return { baseline: applied.snapshot };
}

export function firstLinkAccountSyncBaseline(baseline: AccountSyncSnapshot, choice: Choice): AccountSyncSnapshot {
  return choice === "import" ? { entities: baseline.entities.filter(({ kind }) => kind !== "note_shortcut_state") } : baseline;
}

export function planFirstLinkReconciliation(input: { accountLinkId: string; baseline?: AccountSyncSnapshot; local: AccountSyncSnapshot; hosted: AccountSyncSnapshot; choice: Choice; localUnchanged: boolean; outboxHighWater: number } & Pick<AccountSyncInputs, "committedDayNoteCheckpoints" | "dayNoteCheckpointKeys">) {
  if (input.choice === "ignore" && !input.localUnchanged) {
    throw new Error("Local data changed after the first-link choice. Cancel the account link and start it again before replacing local data.");
  }
  const baseline = input.baseline ?? (input.localUnchanged ? input.local : { entities: [] });
  const inputs: AccountSyncInputs = { accountLinkId: input.accountLinkId, baseline, local: input.local, hosted: input.hosted,
    committedDayNoteCheckpoints: input.committedDayNoteCheckpoints, dayNoteCheckpointKeys: input.dayNoteCheckpointKeys,
    baselineFingerprint: accountSyncBaselineFingerprint(baseline), hostedFingerprint: accountSyncFingerprint(input.hosted), outboxHighWater: input.outboxHighWater };
  const plan = input.choice === "ignore"
    ? resolveFirstLinkReplacement(inputs)
    : resolveAccountSync({ ...inputs, firstLink: true, firstHostedHydration: input.choice === "hydrate", noteShortcutExclusionPolicy: input.choice === "import" ? "preserve" : "discard_local" });
  return { inputs, plan };
}

function parseAccountSyncSnapshot(value: string): AccountSyncSnapshot {
  const parsed: unknown = JSON.parse(value);
  if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as { entities?: unknown }).entities)) throw new Error("The saved first-link retry baseline is invalid. Cancel the account link and try again.");
  return parsed as AccountSyncSnapshot;
}

async function applyFirstLinkPlan(ports: FirstLinkPorts, profileId: string, inputs: AccountSyncInputs, plan: AccountSyncPlan,
  guard: { hostedUserId: string; choice: Choice; attemptId: string; localFingerprint: string; hostedFingerprint: string; expectedRevision: number; backupPath: string | null }) {
  const completedAt = instantNow(ports);
  if (guard.choice === "ignore" && plan.hostedWrites.length) throw new Error("Ignore cannot write hosted account data.");
  const applyHosted = guard.choice === "ignore"
    ? async (): Promise<Pick<HostedApplyResult, "idempotencyKey" | "fingerprint" | "cursor"> & { snapshot: unknown }> =>
      ({ idempotencyKey: plan.idempotencyKey!, fingerprint: inputs.hostedFingerprint, snapshot: inputs.hosted, cursor: inputs.hostedCursor })
    : () => applyHostedAccountSync(ports, inputs, plan, ports.clock.now(), { profileId, firstLink: true });
  return applyVerifiedFirstLinkPlan(plan.fingerprints.merged, applyHosted, async (applied) => {
    const baseline = normalizeAccountSyncBaseline(applied.snapshot as AccountSyncSnapshot | PortabilitySnapshot);
    await ports.firstLinkStore.applyFirstLinkAccountSync({ profileId, ...guard, idempotencyKey: applied.idempotencyKey, baselineFingerprint: accountSyncBaselineFingerprint(baseline),
      baselineJson: canonicalJson(baseline), dayNoteCheckpointKeys: inputs.dayNoteCheckpointKeys ?? [], completedAt, writes: [...plan.localWrites],
      ...syncBaselineRows(inputs.logMark, baseline, applied.cursor) });
    // The first link recorded its result: a durable journal entry is done (Ticket 408). An
    // in-memory one stays until the next sync, as Ticket 406's remembered plan did.
    if (ports.store.journal.durable) await ports.store.journal.clear(applied.idempotencyKey);
  });
}

export async function applyVerifiedFirstLinkPlan<T extends { fingerprint: string }>(expectedFingerprint: string | null, applyHosted: () => Promise<T>, applyLocal: (applied: T) => Promise<unknown>) {
  const applied = await applyHosted();
  if (!expectedFingerprint || applied.fingerprint !== expectedFingerprint) throw new Error("The reconciled account snapshot fingerprint is invalid.");
  await applyLocal(applied);
  return applied;
}

/** Temporal's form of the clock's instant, as the first link always wrote it. */
function instantNow(ports: FirstLinkPorts) { return Temporal.Instant.from(ports.clock.now()).toString(); }
function visiblePreview(preview: BehaviorLogImportMergePreviewResult) { const value = { ...preview } as Record<string, unknown>; delete value.portability; return value; }
function manifestHash(ports: FirstLinkPorts, files: BehaviorLogFile[]) { return ports.crypto.sha256(files.find(({ path }) => path === "manifest.json")?.content ?? ""); }
function uuidFrom(ports: FirstLinkPorts, seed: string, label: string) { const hex = ports.crypto.sha256(`${seed}:${label}`).slice(0, 32).split(""); hex[12] = "4"; hex[16] = "8"; return `${hex.slice(0,8).join("")}-${hex.slice(8,12).join("")}-${hex.slice(12,16).join("")}-${hex.slice(16,20).join("")}-${hex.slice(20).join("")}`; }
