import { readRoutineSchedule } from "./sub-behavior.resolver";
import { sha256 } from "../hash";
import { parseArchiveNotes } from "./archive-note.resolver";
import { NOTE_SHORTCUT_LIMITS, validateNoteShortcutState } from "./note-suggestion.resolver";
import { WHERE_GUESS_DISMISSAL_KEYS } from "./place-label.resolver";
import type { WhereSuggestionKey } from "../types/place-labels";
import { travelHabitSyncJson, travelHabitsFromSyncValue } from "../services/travel-habits";
import { legacyEndDateColumns } from "../services/behavior-run-fields";
import { Temporal } from "@js-temporal/polyfill";
import type { Json } from "../types/json";
import { ACCOUNT_SYNC_CONTRACT } from "../sync-contract/account-sync.contract";

export const ACCOUNT_SYNC_ENTITY_KINDS = ["profile", "category", "behavior", "schedule", "schedule_slot", "definition_event", "configuration_event", "occurrence", "status_event", "time_session", "import_run", "mapping", "imported_note", "imported_intervention", "reminder_delivery", "note_shortcut_state", "place_label_settings", "place_marker", "completion_place_label", "where_suggestion_dismissal", "day_note", "behavior_source_link", "occurrence_source_match", "occurrence_move", "period"] as const;
/**
 * Hosted sync shape this build understands (the number lives in
 * ../sync-contract/account-sync.contract.ts). The server projects snapshots to it and
 * preserves fields added in later contracts. Raise it with every hosted
 * `cadence_private.account_sync_contract_additions`, `account_sync_contract_rows` or
 * `account_sync_contract_row_rules` entry; see docs/DESKTOP_DATA_MODEL.md. Contract 4 adds the `day_notes` Note shortcut state.
 * Contract 5 adds the read-only connector completion kinds (Ticket 320).
 * Contract 7 replaces the Behavior `end_date` with end and pause fields (Ended and
 * Paused). It is breaking, so the server's minimum writer contract is 7 as well.
 * Contract 8 adds Behaviors of Opportunity: `behavior.is_opportunity` (false), nullable
 * `recurrence_rule` and `scheduled_time` on an opportunity Behavior, `occurrence.origin`
 * ("scheduled") and `occurrence.added_by` (null). The minimum writer contract is 8.
 * Contract 9 adds the sub-behavior link fields (`parent_behavior_id`,
 * `sub_behavior_sort_order`, `inherit_parent_schedule`), depth 1. It is additive: the
 * server keeps the minimum writer contract at 8.
 * Contract 10 adds the person's alongside answer, `behavior.alongside` (true, false or
 * null for unanswered; D33, Ticket 363). It is additive: a contract-9 writer never sees
 * the field and the server restores the stored answer on its writes, so the minimum
 * writer contract stays 8.
 * Contract 11 adds no field or kind. It receives a dismissal of a model guess (`home`,
 * `anywhere`, `add_place`) stored while Completion places is off (D37, Ticket 383), which
 * the server hides from contracts 8 to 10 (`account_sync_contract_row_rules`), and the
 * planner keeps such a dismissal while labels are off. It is additive, so the minimum
 * writer contract stays 8.
 * Contract 12 adds the `period` kind: a labeled range of local dates for the whole account
 * (D35, Ticket 374). It uses the generic three-way merge: a removal against an unchanged
 * copy propagates, and a removal against an edited copy is a conflict for review. The
 * server hides the kind from contracts 8 to 11 and keeps hosted Periods on their writes.
 * It is additive, so the minimum writer contract stays 8.
 */
/** Contract 13 adds named shared times, explicit followers and empty parent containers. */
export { ACCOUNT_SYNC_CONTRACT };
export const ACCOUNT_SYNC_ROW_LIMIT = 100_000;
export const ACCOUNT_SYNC_BYTE_LIMIT = 64 * 1024 * 1024;
export const ACCOUNT_SYNC_TIME_LIMIT_MS = 30_000;
export type AccountSyncEntityKind = (typeof ACCOUNT_SYNC_ENTITY_KINDS)[number];
export type AccountSyncEntity = Readonly<{ kind: AccountSyncEntityKind; id: string; value: Json }>;
export type AccountSyncSnapshot = Readonly<{ fingerprint?: string; entities: readonly AccountSyncEntity[] }>;
/** Inputs and result of a same-day merge whose two commits can be interrupted. */
export type AccountSyncDayNoteMerge = Readonly<{ local: AccountSyncEntity; hosted: AccountSyncEntity; merged: AccountSyncEntity }>;
export type AccountSyncDayNoteCheckpoint = Readonly<{
  merges: readonly AccountSyncDayNoteMerge[];
  shortcutState?: Readonly<{ local: AccountSyncEntity | null; merged: AccountSyncEntity | null }>;
}>;
export type AccountSyncWrite = Readonly<{ kind: AccountSyncEntityKind; id: string; operation: "upsert" | "delete"; expected: Json | null; value?: Json }>;
export type AccountSyncConflict = Readonly<{ kind: AccountSyncEntityKind; id: string; reason: "concurrent_update" | "delete_vs_update" | "append_id_collision" | "history_rewrite" | "history_branch"; baseline: Json | null; local: Json | null; hosted: Json | null }>;
export type AccountSyncConflictChoice = "hosted" | "local" | "both";
export type AccountSyncConflictDecision = Readonly<{ kind: AccountSyncEntityKind; id: string; choice: AccountSyncConflictChoice; duplicateId?: string }>;
export type AccountSyncPlan = Readonly<{ localWrites: readonly AccountSyncWrite[]; hostedWrites: readonly AccountSyncWrite[]; conflicts: readonly AccountSyncConflict[]; mergedEntities: readonly AccountSyncEntity[]; fingerprints: Readonly<{ baseline: string; local: string; hosted: string; merged: string | null }>; idempotencyKey: string | null; dayNoteCheckpoint?: AccountSyncDayNoteCheckpoint }>;
export type NoteShortcutExclusionPolicy = "preserve" | "discard_local";

// Ticket 216 rows. Conflicts resolve without review: a deletion wins, otherwise the later record.
const PLACE_LABEL_KINDS = new Set<AccountSyncEntityKind>(["place_label_settings", "place_marker", "completion_place_label", "where_suggestion_dismissal"]);
const PLACE_LABEL_RECORDED_AT: Readonly<Record<string, string>> = { place_label_settings: "updated_at", place_marker: "recorded_at", completion_place_label: "recorded_at", where_suggestion_dismissal: "dismissed_at" };
const HISTORY = new Set<AccountSyncEntityKind>(["definition_event", "configuration_event", "status_event", "mapping"]);
/**
 * Ticket 320 (D28): hosted connector completion records. Only the hosted link form and the
 * connector database functions write them, so the hosted row always wins, the plan never
 * writes them to the hosted account, and a row whose Behavior or Occurrence leaves the
 * merge is dropped, as the hosted cascade drops it.
 */
// Advisor Phase 2A: per-day moves reach a Mac read-only at contract 6; only the server writes them.
const READ_ONLY_KINDS = new Set<AccountSyncEntityKind>(["behavior_source_link", "occurrence_source_match", "occurrence_move"]);
const PROTECTED_DELETE = new Set<AccountSyncEntityKind>(["behavior", "import_run", "imported_note", "imported_intervention", "reminder_delivery", "time_session"]);
// Sync strips source ownership; this placeholder only enables shared state validation.
const SYNC_NOTE_SHORTCUT_OWNER_ID = "00000000-0000-4000-8000-000000000000";

export function accountSyncFingerprint(snapshot: AccountSyncSnapshot): string { return fingerprint(prepare(snapshot).values()); }

export function accountSyncBaselineFingerprint(snapshot: AccountSyncSnapshot): string {
  return accountSyncFingerprint(upgradeRoutineBaseline(snapshot));
}

export function resolveFirstLinkReplacement(input: Readonly<{ accountLinkId: string; baseline: AccountSyncSnapshot; local: AccountSyncSnapshot; hosted: AccountSyncSnapshot }>): AccountSyncPlan {
  const baseline = prepare(upgradeRoutineBaseline(input.baseline)), local = prepare(input.local), hosted = prepare(input.hosted);
  validateInputGraphs(true, baseline, local, hosted);
  const fingerprints = { baseline: fingerprint(baseline.values()), local: fingerprint(local.values()), hosted: fingerprint(hosted.values()) };
  const mergedEntities = [...hosted.values()].sort(compareEntity), merged = fingerprint(mergedEntities);
  return { localWrites: writesBetween(local, hosted), hostedWrites: [], conflicts: [], mergedEntities,
    fingerprints: { ...fingerprints, merged }, idempotencyKey: sha256(`contract:${ACCOUNT_SYNC_CONTRACT}:${input.accountLinkId}:${fingerprints.baseline}:${fingerprints.local}:${fingerprints.hosted}:${merged}:first-link-replacement`) };
}

export function resolveAccountSync(input: Readonly<{ accountLinkId?: string; baseline: AccountSyncSnapshot; local: AccountSyncSnapshot; hosted: AccountSyncSnapshot; firstLink?: boolean; firstHostedHydration?: boolean; noteShortcutExclusionPolicy?: NoteShortcutExclusionPolicy; committedDayNoteCheckpoints?: readonly AccountSyncDayNoteCheckpoint[] }>): AccountSyncPlan {
  const accountLinkId = input.accountLinkId ?? "account-link";
  const baseline = prepare(upgradeRoutineBaseline(input.baseline)), local = prepare(input.local), hosted = prepare(input.hosted);
  validateInputGraphs(input.firstLink === true, baseline, local, hosted);
  validateOccurrenceOrigins(baseline, local, hosted);
  const compatibleMarks = compatibleInitialMarks(baseline, local, hosted);
  const baselineProtectedOccurrences = protectedOccurrenceIds(baseline);
  const protectedOccurrences = protectedOccurrenceIds(baseline, local, hosted);
  const fingerprints = { baseline: fingerprint(baseline.values()), local: fingerprint(local.values()), hosted: fingerprint(hosted.values()) };
  const actualLocal = input.committedDayNoteCheckpoints?.length ? new Map(local) : local;
  const dayNoteAliases = recoverDayNoteCheckpoints(baseline, local, input.committedDayNoteCheckpoints);
  const keys = [...new Set([...baseline.keys(), ...local.keys(), ...hosted.keys()])].sort();
  const conflicts: AccountSyncConflict[] = [], mergedEntities: AccountSyncEntity[] = [];
  const collisions: AccountSyncDayNoteMerge[] = [];
  const dayNoteMerges = mergeDayNoteDateCollisions(baseline, local, hosted, collisions);
  for (const merge of collisions) dayNoteAliases.set(merge.local.id, merge.hosted.id);
  for (const key of keys) {
    const dayNoteMerge = dayNoteMerges.get(key);
    if (dayNoteMerge !== undefined) { if (dayNoteMerge) mergedEntities.push(dayNoteMerge); continue; }
    const base = baseline.get(key) ?? null, left = local.get(key) ?? null, right = hosted.get(key) ?? null;
    if (READ_ONLY_KINDS.has((base ?? left ?? right)!.kind)) { if (right) mergedEntities.push(right); continue; }
    if (base?.kind === "occurrence" && (!left || !right) && protectedOccurrences.has(base.id)) {
      const retained = left ?? right;
      if (retained && (!same(retained, base) || !baselineProtectedOccurrences.has(base.id))) conflicts.push(conflict(base, left, right, "delete_vs_update"));
      else mergedEntities.push(retained ?? base);
      continue;
    }
    const historyConflict = historyProblem(base, left, right);
    if (historyConflict === "history_rewrite" && base) {
      if (HISTORY.has(base.kind) && ((left && !same(left, base)) || (right && !same(right, base)))) throw new Error("The account snapshot rewrites append-only history.");
      const retained = left ?? right ?? base;
      mergedEntities.push(retained);
    }
    else if (historyConflict) throw new Error("The account snapshot contains incompatible append-only history.");
    else if (same(left, right)) { if (left) mergedEntities.push(left); }
    else if (same(left, base)) { if (right) mergedEntities.push(right); }
    else if (same(right, base)) { if (left) mergedEntities.push(left); }
    else if (left?.kind === "occurrence" && compatibleMarks.has(left.id)) mergedEntities.push(compatibleMarks.get(left.id)!);
    else if (hostedSendSupersedesCancellation(base, left, right)) mergedEntities.push(right);
    else if (PLACE_LABEL_KINDS.has((left ?? right ?? base)!.kind)) { const winner = placeLabelConflictWinner(left, right); if (winner) mergedEntities.push(winner); }
    else conflicts.push(conflict(base, left, right, !base ? "append_id_collision" : !left || !right ? "delete_vs_update" : "concurrent_update"));
  }
  historyBranches(baseline, local, hosted, input.firstHostedHydration === true, compatibleMarks);
  if (conflicts.length) return { localWrites: [], hostedWrites: [], conflicts: uniqueConflicts(conflicts), mergedEntities: [], fingerprints: { ...fingerprints, merged: null }, idempotencyKey: null };
  const retained = retainPlaceLabelInvariants(reconcileOccurrenceReminders(
    retainReminderProcessingClaims(retainNoteShortcutExclusions(coalesceGeneratedOccurrences(mergedEntities, baseline, local, hosted), exclusionSources(input.noteShortcutExclusionPolicy, baseline, local, hosted), dayNoteAliases), baseline, local, hosted),
  ), local, hosted);
  const merged = prepare({ entities: withoutOrphanReadOnlyRows(retained) }), mergedRows = [...merged.values()].sort(compareEntity), mergedFingerprint = fingerprint(mergedRows);
  validateInputGraphs(false, merged);
  return { localWrites: writesBetween(actualLocal, merged), hostedWrites: writesBetween(hosted, merged).filter(({ kind }) => !READ_ONLY_KINDS.has(kind)), conflicts: [], mergedEntities: mergedRows, fingerprints: { ...fingerprints, merged: mergedFingerprint }, idempotencyKey: sha256(`contract:${ACCOUNT_SYNC_CONTRACT}:${accountLinkId}:${fingerprints.baseline}:${fingerprints.local}:${fingerprints.hosted}:${mergedFingerprint}`),
    ...dayNoteCheckpointFor(collisions, actualLocal, merged) };
}

export function canKeepBothAccountSyncConflict(_conflict: AccountSyncConflict): boolean {
  // Synchronized rows carry identity and graph references. Duplicating one row alone cannot preserve both graphs.
  void _conflict;
  return false;
}

export function resolveReviewedAccountSync(input: Readonly<{
  accountLinkId?: string; baseline: AccountSyncSnapshot; local: AccountSyncSnapshot; hosted: AccountSyncSnapshot;
  reviewedFingerprints: Readonly<{ baseline: string; local: string; hosted: string }>;
  decisions: readonly AccountSyncConflictDecision[];
  firstLink?: boolean;
  noteShortcutExclusionPolicy?: NoteShortcutExclusionPolicy;
  committedDayNoteCheckpoints?: readonly AccountSyncDayNoteCheckpoint[];
}>): AccountSyncPlan {
  const initial = resolveAccountSync(input);
  if (initial.fingerprints.baseline !== input.reviewedFingerprints.baseline || initial.fingerprints.local !== input.reviewedFingerprints.local || initial.fingerprints.hosted !== input.reviewedFingerprints.hosted) {
    throw new Error("The synchronization conflict review is stale. Review the current changes again.");
  }
  const decisions = new Map(input.decisions.map((decision) => [`${decision.kind}:${decision.id}`, decision]));
  const baseline = prepare(upgradeRoutineBaseline(input.baseline)), local = prepare(input.local), hosted = prepare(input.hosted);
  const recoveredAliases = recoverDayNoteCheckpoints(baseline, local, input.committedDayNoteCheckpoints);
  const protectedOccurrences = protectedOccurrenceIds(baseline, local, hosted);
  for (const conflict of initial.conflicts) {
    const key = `${conflict.kind}:${conflict.id}`, decision = decisions.get(key);
    if (!decision) throw new Error("Every synchronization conflict requires a decision.");
    if (conflict.kind === "occurrence"
      && protectedOccurrences.has(conflict.id)
      && ((decision.choice === "local" && conflict.local === null) || (decision.choice === "hosted" && conflict.hosted === null))) {
      throw new Error("An Occurrence with a Note, status history, tracked time, or resolved status cannot be deleted during synchronization.");
    }
    // Ticket 374: a Period edited on both sides keeps the chosen content under a revision
    // above both, so no copy ever sees its revision fall or repeat with other content.
    const localPeriod = conflict.kind === "period" ? local.get(key) : undefined, hostedPeriod = conflict.kind === "period" ? hosted.get(key) : undefined;
    if (localPeriod && hostedPeriod && decision.choice !== "both") {
      const chosen = decision.choice === "hosted" ? hostedPeriod : localPeriod;
      const revision = Math.min(2_147_483_647, Math.max(Number((localPeriod.value as Record<string, Json>).revision), Number((hostedPeriod.value as Record<string, Json>).revision)) + 1);
      const raised: AccountSyncEntity = { ...chosen, value: { ...(chosen.value as Record<string, Json>), revision } };
      local.set(key, raised); hosted.set(key, raised);
      continue;
    }
    if (decision.choice === "hosted") { replace(local, key, hosted.get(key) ?? null); carryParents(local, hosted, key); }
    else if (decision.choice === "local") { replace(hosted, key, local.get(key) ?? null); carryParents(hosted, local, key); }
    else {
      if (!canKeepBothAccountSyncConflict(conflict) || !decision.duplicateId) throw new Error("Keep both is unavailable for this synchronization conflict.");
      throw new Error("Keep both is unavailable for this synchronization conflict.");
    }
  }
  removeOrphanReminders(local);
  removeOrphanReminders(hosted);
  const resolved = resolveAccountSync({ ...input, committedDayNoteCheckpoints: undefined, baseline: { entities: [...baseline.values()] }, local: { entities: [...local.values()] }, hosted: { entities: [...hosted.values()] } });
  if (resolved.conflicts.length) throw new Error("The synchronization conflict decisions do not produce a valid account state.");
  const actualBaseline = prepare(upgradeRoutineBaseline(input.baseline)), actualLocal = prepare(input.local), actualHosted = prepare(input.hosted);
  const retained = retainPlaceLabelInvariants(retainReminderProcessingClaims(
    retainNoteShortcutExclusions(resolved.mergedEntities, exclusionSources(input.noteShortcutExclusionPolicy, actualBaseline, actualLocal, actualHosted), recoveredAliases),
    actualBaseline, actualLocal, actualHosted,
  ), actualLocal, actualHosted);
  const merged = prepare({ entities: retained }), mergedEntities = [...merged.values()].sort(compareEntity);
  validateInputGraphs(false, merged);
  const fingerprints = { baseline: initial.fingerprints.baseline, local: initial.fingerprints.local, hosted: initial.fingerprints.hosted, merged: fingerprint(merged.values()) };
  return { ...resolved, ...dayNoteCheckpointFor(resolved.dayNoteCheckpoint?.merges ?? [], actualLocal, merged), mergedEntities, localWrites: writesBetween(actualLocal, merged), hostedWrites: writesBetween(actualHosted, merged), fingerprints,
    idempotencyKey: sha256(`contract:${ACCOUNT_SYNC_CONTRACT}:${input.accountLinkId ?? "account-link"}:${fingerprints.baseline}:${fingerprints.local}:${fingerprints.hosted}:${fingerprints.merged}`) };
}

/** Independently generated, untouched local Occurrences reuse the hosted schedule identity. */
function coalesceGeneratedOccurrences(rows: readonly AccountSyncEntity[], baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): AccountSyncEntity[] {
  const retained = new Set(rows.map(entityKey));
  const hostedByIdentity = new Map([...hosted.values()].flatMap(entity => {
    const identity = occurrenceScheduleIdentity(entity);
    return identity && retained.has(entityKey(entity)) ? [[identity, entity.id] as const] : [];
  }));
  const protectedIds = referencedOrProtectedOccurrenceIds(baseline, local, hosted);
  const coalesced = rows.filter(entity => {
    const identity = occurrenceScheduleIdentity(entity);
    const hostedId = identity ? hostedByIdentity.get(identity) : undefined;
    if (!hostedId || hostedId === entity.id) return true;
    if (baseline.has(entityKey(entity)) || hosted.has(entityKey(entity)) || !local.has(entityKey(entity)) || protectedIds.has(entity.id)) {
      throw new Error("Duplicate scheduled Occurrences contain existing data; review is required before synchronization.");
    }
    return false;
  });
  return withoutGeneratedOccurrencesOfRemovedSchedules(coalesced, baseline, protectedIds);
}

/** Occurrences that hold data, or that another row in any copy points to. */
function referencedOrProtectedOccurrenceIds(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): Set<string> {
  const protectedIds = protectedOccurrenceIds(baseline, local, hosted);
  for (const graph of [baseline, local, hosted]) for (const entity of graph.values()) {
    for (const [name, kind] of dependencies(entity)) {
      const id = field(entity.value, name);
      if (kind === "occurrence" && id) protectedIds.add(id);
    }
    if (entity.kind === "mapping" || entity.kind === "imported_note") {
      const id = field(entity.value, entity.kind === "mapping" ? "local_id" : "target_local_id");
      if (id) protectedIds.add(id);
    }
    if (entity.kind === "note_shortcut_state") for (const id of noteShortcutState(entity).excluded) protectedIds.add(id);
  }
  return protectedIds;
}

/**
 * One copy removed a schedule slot while the other, not yet synchronized, generated an
 * Occurrence for it. That Occurrence is new since the baseline, Unresolved, scheduled and
 * holds no data and no row points to it, so the merge drops it; generation makes the current schedule's rows again.
 * Anything else that lost a parent stays and fails graph validation.
 */
function withoutGeneratedOccurrencesOfRemovedSchedules(rows: readonly AccountSyncEntity[], baseline: Map<string, AccountSyncEntity>, protectedIds: ReadonlySet<string>): AccountSyncEntity[] {
  const present = new Set(rows.map(entityKey));
  return rows.filter(entity => {
    if (entity.kind !== "occurrence" || baseline.has(entityKey(entity)) || protectedIds.has(entity.id)) return true;
    if (field(entity.value, "origin") !== "scheduled") return true;
    const slotId = field(entity.value, "behavior_schedule_slot_id");
    return !slotId || present.has(`schedule_slot:${slotId}`) || !baseline.has(`schedule_slot:${slotId}`);
  });
}

function occurrenceScheduleIdentity(entity: AccountSyncEntity): string | null {
  // Only scheduled rows hold a schedule identity; an added row may share a planned time.
  if (entity.kind !== "occurrence" || field(entity.value, "origin") !== "scheduled") return null;
  const behavior = field(entity.value, "behavior_id"), date = field(entity.value, "local_date");
  const start = field(entity.value, "schedule_start_time"), kind = field(entity.value, "schedule_kind"), end = field(entity.value, "schedule_end_time");
  if (!behavior || !date || !start || (kind !== "exact" && kind !== "range") || (kind === "range" && !end)) return null;
  return JSON.stringify([behavior, Temporal.PlainDate.from(date).toString(), Temporal.PlainTime.from(start).toString(),
    kind === "range" ? Temporal.PlainTime.from(end!).toString() : null]);
}

function exclusionSources(policy: NoteShortcutExclusionPolicy | undefined, baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>) {
  return policy === "discard_local" ? [hosted] : [baseline, local, hosted];
}

function retainNoteShortcutExclusions(mergedEntities: readonly AccountSyncEntity[], sources: readonly Map<string, AccountSyncEntity>[], dayNoteAliases?: ReadonlyMap<string, string>): AccountSyncEntity[] {
  const merged = new Map(mergedEntities.map((entity) => [entityKey(entity), entity]));
  const sourceRows = new Map<string, AccountSyncEntity[]>();
  for (const source of sources) for (const entity of source.values()) {
    if (entity.kind !== "note_shortcut_state") continue;
    const key = entityKey(entity);
    sourceRows.set(key, [...(sourceRows.get(key) ?? []), entity]);
  }
  for (const [key, rows] of sourceRows) {
    const winner = merged.get(key) ?? null;
    const candidates = winner ? [...rows, winner] : rows;
    const excluded = new Set<string>();
    let behaviorId: string | null | undefined;
    let revision = -1;
    let updatedAt = "";
    for (const candidate of candidates) {
      const state = noteShortcutState(candidate);
      if (behaviorId !== undefined && behaviorId !== state.behaviorId) throw new Error("The Note shortcut state identity changed during synchronization.");
      behaviorId = state.behaviorId;
      revision = Math.max(revision, state.revision);
      if (compareText(updatedAt, state.updatedAt) < 0) updatedAt = state.updatedAt;
      for (const id of state.excluded) {
        excluded.add(id);
        const survivingId = candidate.id === "day_notes" ? dayNoteAliases?.get(id) : undefined;
        if (survivingId) excluded.add(survivingId);
        if (excluded.size > ACCOUNT_SYNC_ROW_LIMIT) throw new Error("Note shortcut exclusions exceed 100,000 Occurrences.");
      }
    }
    const retained = [...excluded].sort(compareText);
    if (winner) {
      const state = noteShortcutState(winner);
      if (sameStrings(state.excluded, retained)) continue;
      const nextRevision = incrementRevision(revision);
      merged.set(key, { ...winner, value: { ...(winner.value as Record<string, Json>), excluded_occurrence_ids: retained, revision: nextRevision, updated_at: updatedAt } });
    } else if (retained.length && behaviorId && merged.has(`behavior:${behaviorId}`)) {
      merged.set(key, { kind: "note_shortcut_state", id: key.slice("note_shortcut_state:".length), value: {
        id: key.slice("note_shortcut_state:".length), behavior_id: behaviorId, enabled: false, entries: [],
        excluded_occurrence_ids: retained, revision: incrementRevision(revision), updated_at: updatedAt,
      } });
    }
  }
  return [...merged.values()].sort(compareEntity);
}

function noteShortcutState(entity: AccountSyncEntity): { behaviorId: string | null; excluded: string[]; revision: number; updatedAt: string } {
  const value = entity.value;
  if (entity.kind !== "note_shortcut_state" || !value || Array.isArray(value) || typeof value !== "object"
    || value.id !== entity.id) throw new Error("The Note shortcut state is invalid for synchronization.");
  try {
    const state = { ...value, user_id: SYNC_NOTE_SHORTCUT_OWNER_ID };
    validateNoteShortcutState(state);
    return { behaviorId: state.behavior_id, excluded: state.excluded_occurrence_ids, revision: state.revision, updatedAt: state.updated_at };
  }
  catch { throw new Error("The Note shortcut state is invalid for synchronization."); }
}

function incrementRevision(revision: number): number {
  if (!Number.isSafeInteger(revision) || revision >= NOTE_SHORTCUT_LIMITS.revision) throw new Error("The Note shortcut revision cannot be advanced safely.");
  return revision + 1;
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function replace(target: Map<string, AccountSyncEntity>, key: string, value: AccountSyncEntity | null) { if (value) target.set(key, value); else target.delete(key); }
// A reviewed winner can reference rows the other side lacks: a configuration event its own
// Behavior edit appended, or a Category the other side deleted. Copy those rows, and their own
// parents, from the winner's side so the winner's graph stays complete. A deleted parent comes
// back (decision 2026-11-21): restoring it is safer than losing the winner's reference.
function carryParents(target: Map<string, AccountSyncEntity>, source: Map<string, AccountSyncEntity>, key: string): void {
  const pending = [key];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const entity = target.get(next);
    if (!entity) continue;
    for (const [fieldName, parentKind] of dependencies(entity)) {
      const parentId = field(entity.value, fieldName);
      const parentKey = parentId ? `${parentKind}:${parentId}` : null;
      if (!parentKey || target.has(parentKey)) continue;
      const parent = source.get(parentKey);
      if (!parent) continue;
      target.set(parentKey, parent);
      pending.push(parentKey);
    }
  }
}
function writesBetween(previous: Map<string, AccountSyncEntity>, next: Map<string, AccountSyncEntity>): AccountSyncWrite[] {
  return [...new Set([...previous.keys(), ...next.keys()])].sort().flatMap((key) => same(previous.get(key) ?? null, next.get(key) ?? null) ? [] : [writeFor(previous.get(key) ?? null, next.get(key) ?? null)])
    .sort((left, right) => writeOrder(left) - writeOrder(right) || compareText(`${left.kind}:${left.id}`, `${right.kind}:${right.id}`));
}

function writeOrder(write: AccountSyncWrite): number {
  // A merged same-date day note replaces a local row; its delete must precede the upsert.
  if (write.operation === "delete" && write.kind === "day_note") return -1;
  // Connector rows follow the parents they reference and leave before them.
  if (READ_ONLY_KINDS.has(write.kind)) return 0.5;
  if (write.operation !== "delete") return 0;
  if (write.kind === "reminder_delivery") return 1;
  if (write.kind === "occurrence") return 2;
  return 1;
}

function withoutOrphanReadOnlyRows(entities: readonly AccountSyncEntity[]): AccountSyncEntity[] {
  const present = new Set(entities.map(entityKey));
  return entities.filter((entity) => !READ_ONLY_KINDS.has(entity.kind)
    || dependencies(entity).every(([fieldName, parentKind]) => {
      const parentId = field(entity.value, fieldName);
      return parentId !== null && present.has(`${parentKind}:${parentId}`);
    }));
}

function reconcileOccurrenceReminders(entities: readonly AccountSyncEntity[]): AccountSyncEntity[] {
  const occurrenceIds = new Set(entities.filter(({ kind }) => kind === "occurrence").map(({ id }) => id));
  return entities.filter((entity) => {
    if (entity.kind !== "reminder_delivery") return true;
    const occurrenceId = field(entity.value, "occurrence_id");
    return occurrenceId === null || occurrenceIds.has(occurrenceId);
  });
}

function hostedSendSupersedesCancellation(base: AccountSyncEntity | null, local: AccountSyncEntity | null, hosted: AccountSyncEntity | null): hosted is AccountSyncEntity {
  if (base?.kind !== "reminder_delivery" || local?.kind !== "reminder_delivery" || hosted?.kind !== "reminder_delivery"
    || field(base.value, "status") !== "pending" || field(local.value, "status") !== "cancelled"
    || field(hosted.value, "status") !== "sent") return false;
  const rows = [base, local, hosted];
  if (!rows.every((row) => field(row.value, "id") === row.id)
    || !["browser_push", "email"].includes(field(hosted.value, "channel") ?? "")
    || field(base.value, "sent_at") !== null || field(local.value, "sent_at") !== null) return false;
  const sentAt = field(hosted.value, "sent_at"), scheduledAt = field(hosted.value, "scheduled_send_at");
  if (!sentAt || !scheduledAt) return false;
  try { Temporal.Instant.from(sentAt); Temporal.Instant.from(scheduledAt); } catch { return false; }
  const claim = field(hosted.value, "processing_started_at");
  if ([base, local].some((row) => {
    const existing = field(row.value, "processing_started_at");
    return existing !== null && existing !== claim;
  })) return false;
  // A recorded hosted send survives a stale local cancellation, never a changed delivery identity or schedule.
  const identities = rows.map((row) => canonical(Object.fromEntries(Object.entries(row.value as Record<string, Json>)
    .filter(([key]) => !["status", "error", "sent_at", "processing_started_at", "updated_at"].includes(key)))));
  return identities[0] === identities[1] && identities[0] === identities[2];
}

function retainReminderProcessingClaims(entities: readonly AccountSyncEntity[], ...sources: readonly Map<string, AccountSyncEntity>[]): AccountSyncEntity[] {
  return entities.map((entity) => {
    if (entity.kind !== "reminder_delivery" || !entity.value || Array.isArray(entity.value) || typeof entity.value !== "object"
      || field(entity.value, "processing_started_at") !== null) return entity;
    // A reviewed cancellation cannot erase a processing claim on either database.
    const claim = sources.map((source) => field(source.get(entityKey(entity))?.value ?? null, "processing_started_at"))
      .find((value) => value !== null);
    return claim ? { ...entity, value: { ...entity.value, processing_started_at: claim } } : entity;
  });
}

function removeOrphanReminders(graph: Map<string, AccountSyncEntity>): void {
  for (const [key, entity] of graph) {
    if (entity.kind === "reminder_delivery") {
      const occurrenceId = field(entity.value, "occurrence_id");
      if (occurrenceId && !graph.has(`occurrence:${occurrenceId}`)) graph.delete(key);
    }
  }
}

function protectedOccurrenceIds(...graphs: readonly Map<string, AccountSyncEntity>[]): Set<string> {
  const protectedIds = new Set<string>();
  for (const graph of graphs) for (const entity of graph.values()) {
    if (entity.kind === "occurrence") {
      const status = field(entity.value, "status");
      const note = field(entity.value, "note");
      if (status !== "unresolved" || (note !== null && note.trim() !== "")) protectedIds.add(entity.id);
    } else if (entity.kind === "status_event" || entity.kind === "time_session") {
      const occurrenceId = field(entity.value, "occurrence_id");
      if (occurrenceId) protectedIds.add(occurrenceId);
    }
  }
  return protectedIds;
}

function validateInputGraphs(allowEmptyBaseline: boolean, ...graphs: readonly Map<string, AccountSyncEntity>[]): void {
  for (const [index, graph] of graphs.entries()) {
    if (index === 0 && allowEmptyBaseline && graph.size === 0) continue;
    if (!graph.has("profile:profile")) throw new Error("Account synchronization requires complete baseline, local, and hosted graphs with a profile.");
    for (const entity of graph.values()) for (const [fieldName, parentKind] of dependencies(entity)) {
      const parentId = field(entity.value, fieldName);
      if (!parentId && requiredDependency(entity.kind, fieldName)) {
        throw new Error(`The account ${entity.kind} ${entity.id} is missing required reference ${fieldName}; read a complete graph before synchronizing.`);
      }
      if (parentId && !graph.has(`${parentKind}:${parentId}`)) {
        throw new Error(`The account ${entity.kind} ${entity.id} references missing ${parentKind} ${parentId}; read a complete graph before synchronizing.`);
      }
    }
    validateSubBehaviorDepth(graph);
  }
}

/** Sub-behaviors are one level deep: a parent is never itself a sub-behavior. */
function validateSubBehaviorDepth(graph: ReadonlyMap<string, AccountSyncEntity>): void {
  for (const entity of graph.values()) {
    if (entity.kind !== "behavior") continue;
    const parentId = field(entity.value, "parent_behavior_id");
    if (!parentId) continue;
    const parent = graph.get(`behavior:${parentId}`);
    if (parent && field(parent.value, "parent_behavior_id")) {
      throw new Error(`The account behavior ${entity.id} nests sub-behaviors more than one level deep; review the Behavior groups before synchronizing.`);
    }
  }
}

function requiredDependency(kind: AccountSyncEntityKind, fieldName: string): boolean {
  return !(
    (kind === "behavior" && (fieldName === "category_id" || fieldName === "current_configuration_event_id" || fieldName === "parent_behavior_id"))
    || (kind === "schedule_slot" && fieldName === "behavior_schedule_id")
    || (kind === "occurrence" && (fieldName === "behavior_configuration_event_id" || fieldName === "behavior_schedule_slot_id"))
    || (kind === "status_event" && fieldName === "revises_event_id")
    || (kind === "import_run" && fieldName === "accepted_preview_run_id")
    || (kind === "imported_intervention" && (fieldName === "behavior_id" || fieldName === "occurrence_id"))
    || (kind === "reminder_delivery" && (fieldName === "import_run_id" || fieldName === "imported_intervention_id"))
    || kind === "note_shortcut_state"
  );
}

function dependencies(entity: AccountSyncEntity): readonly (readonly [string, AccountSyncEntityKind])[] {
  switch (entity.kind) {
    case "behavior": return [["category_id", "category"], ["current_configuration_event_id", "configuration_event"], ["parent_behavior_id", "behavior"]];
    case "schedule":
    case "definition_event":
    case "configuration_event": return [["behavior_id", "behavior"]];
    case "schedule_slot": return [["behavior_id", "behavior"], ["behavior_schedule_id", "schedule"]];
    case "occurrence": return [["behavior_id", "behavior"], ["behavior_configuration_event_id", "configuration_event"], ["behavior_schedule_slot_id", "schedule_slot"]];
    case "status_event": return [["behavior_id", "behavior"], ["occurrence_id", "occurrence"], ["revises_event_id", "status_event"]];
    case "time_session": return [["behavior_id", "behavior"], ["occurrence_id", "occurrence"]];
    case "import_run": return [["accepted_preview_run_id", "import_run"]];
    case "mapping":
    case "imported_note": return [["import_run_id", "import_run"]];
    case "imported_intervention": return [["import_run_id", "import_run"], ["behavior_id", "behavior"], ["occurrence_id", "occurrence"]];
    case "reminder_delivery": return [["occurrence_id", "occurrence"], ["import_run_id", "import_run"], ["imported_intervention_id", "imported_intervention"]];
    case "note_shortcut_state": return [["behavior_id", "behavior"]];
    // A label's ID is its occurrence ID; a dismissal's ID is its Behavior ID.
    case "completion_place_label": return [["id", "occurrence"], ["behavior_id", "behavior"]];
    case "where_suggestion_dismissal": return [["id", "behavior"]];
    case "behavior_source_link": return [["behavior_id", "behavior"]];
    case "occurrence_source_match": return [["behavior_id", "behavior"], ["occurrence_id", "occurrence"]];
    // A move outlives its Occurrence as history, so only the Behavior is a parent.
    case "occurrence_move": return [["behavior_id", "behavior"]];
    default: return [];
  }
}

/**
 * A Mac can hold a common baseline from before contract 13. Give each existing
 * parent the same backfilled slot names as PostgreSQL and SQLite, so the first
 * offline rename compares against the actual common state.
 */
function upgradeRoutineBaseline(snapshot: AccountSyncSnapshot): AccountSyncSnapshot {
  const missing = new Set<string>();
  const parents = new Set<string>();
  for (const { kind, id, value } of snapshot.entities) {
    if (kind !== "behavior" || !value || typeof value !== "object" || Array.isArray(value)) continue;
    if (!("routine_schedule" in value) && !value.parent_behavior_id && value.is_opportunity !== true) missing.add(id);
    if (typeof value.parent_behavior_id === "string") parents.add(value.parent_behavior_id);
  }
  const slots = new Map<string, { id: string; scheduleId: string | null; order: number; clock: string }[]>();
  for (const id of parents) if (missing.has(id)) slots.set(id, []);
  if (!slots.size) return snapshot;

  const orders = new Map<string, number>();
  for (const { kind, id, value } of snapshot.entities) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const order = typeof value.sort_order === "number" ? value.sort_order : Infinity;
    if (kind === "schedule") orders.set(id, order);
    if (kind === "schedule_slot" && typeof value.behavior_id === "string" && typeof value.start_time === "string") {
      slots.get(value.behavior_id)?.push({ id, scheduleId: field(value, "behavior_schedule_id"), order, clock: value.start_time.slice(0, 5) });
    }
  }
  return { entities: snapshot.entities.map(entity => {
    const times = entity.kind === "behavior" ? slots.get(entity.id) : undefined;
    if (!times) return entity;
    const counts = new Map<string, number>();
    const scheduleOrder = (id: string | null) => id === null ? Infinity : orders.get(id) ?? Infinity;
    times.sort((a, b) => scheduleOrder(a.scheduleId) - scheduleOrder(b.scheduleId) || a.order - b.order || compareText(a.id, b.id));
    const named = times.map(({ id, clock }) => {
      const n = (counts.get(clock) ?? 0) + 1;
      counts.set(clock, n);
      return { slotId: id, name: n === 1 ? clock : `${clock} (${n})` };
    });
    return { ...entity, value: { ...(entity.value as Record<string, Json>), routine_schedule: { kind: "parent", times: named } } };
  }) };
}

function prepare(snapshot: AccountSyncSnapshot): Map<string, AccountSyncEntity> {
  const counts = new Map<AccountSyncEntityKind, number>(), result = new Map<string, AccountSyncEntity>();
  for (const source of snapshot.entities) {
    if (!source.id) throw new Error("Account synchronization entities require an id.");
    const count = (counts.get(source.kind) ?? 0) + 1;
    if (count > ACCOUNT_SYNC_ROW_LIMIT) throw new Error(`The account ${source.kind} collection exceeds 100,000 rows.`);
    counts.set(source.kind, count);
    const entity = normalize(source), key = entityKey(entity);
    if (entity.kind === "note_shortcut_state") noteShortcutState(entity);
    if (result.has(key)) throw new Error(`Duplicate account synchronization entity: ${key}.`);
    result.set(key, entity);
  }
  if (utf8Bytes(canonical([...result.values()].sort(compareEntity))) > ACCOUNT_SYNC_BYTE_LIMIT) throw new Error("The account snapshot exceeds 64 MiB.");
  return result;
}

function normalize(entity: AccountSyncEntity): AccountSyncEntity {
  if (entity.kind === "profile") {
    const value = entity.value && !Array.isArray(entity.value) && typeof entity.value === "object" ? entity.value : {};
    const normalized = normalizeRow({
      timezone: typeof value.timezone === "string" ? value.timezone : null,
      travel_enabled: value.travel_enabled === true,
      base_location_text: typeof value.base_location_text === "string" ? value.base_location_text : null,
      travel_mode: typeof value.travel_mode === "string" ? value.travel_mode : null,
      navigation_preference: typeof value.navigation_preference === "string" ? value.navigation_preference : null,
      routing_consent_at: typeof value.routing_consent_at === "string" ? value.routing_consent_at : null,
      onboarding_completed_at: typeof value.onboarding_completed_at === "string" ? value.onboarding_completed_at : null,
      updated_at: typeof value.updated_at === "string" ? value.updated_at : null,
      // Ticket 217 learned habits. Baselines saved before them read as nothing learned.
      ...travelHabitSyncJson(profileTravelHabits(value)),
    });
    validateProfileSyncValue(normalized);
    return { kind: "profile", id: "profile", value: normalized };
  }
  let value = stripOwnership(entity.value);
  if (entity.kind === "note_shortcut_state") noteShortcutState({ ...entity, value });
  value = normalizeRow(value);
  if (entity.kind === "behavior" && value && !Array.isArray(value) && typeof value === "object") {
    // Older saved baselines predate these columns. Normalization keeps them
    // comparable while every generated write carries the complete row shape.
    value = {
      archive_notes: [],
      default_duration_minutes: null,
      end_on: null,
      end_time: null,
      pause_from_on: null,
      pause_from_time: null,
      pause_back_on: null,
      auto_archived_at: null,
      location_text: null,
      // Contract 8: a Behavior saved before it was never an opportunity Behavior.
      is_opportunity: false,
      // Contract 9: rows written before sub-behaviors are standalone.
      parent_behavior_id: null,
      sub_behavior_sort_order: 0,
      inherit_parent_schedule: false,
      // Contract 10: a row saved before the alongside answer synced is unanswered.
      alongside: null,
      routine_schedule: null,
      ...value,
    };
    // A baseline saved before contract 7 holds end_date; it reads as the new fields.
    if ("end_date" in value) {
      const { end_date: endDate, ...rest } = value as Record<string, Json>;
      try { value = { ...rest, ...legacyEndDateColumns(typeof endDate === "string" ? endDate : null) }; }
      catch { throw new Error("The account Behavior end or pause is invalid."); }
    }
    // Rows written before Ticket 215 carry only location text, which meant A place.
    if (!("where_kind" in value)) value = { ...value, where_kind: typeof value.location_text === "string" ? "place" : null };
    parseArchiveNotes(value.archive_notes);
    validateBehaviorPersistenceFields(value);
  }
  if (entity.kind === "occurrence" && value && !Array.isArray(value) && typeof value === "object") {
    // Contract 8: an Occurrence saved before it was scheduled.
    value = { origin: "scheduled", added_by: null, ...value };
    validateOccurrenceOrigin(value);
  }
  if (PLACE_LABEL_KINDS.has(entity.kind)) validatePlaceLabelRow(entity.kind, entity.id, value);
  if (entity.kind === "day_note") validateDayNoteRow(entity.id, value);
  if (entity.kind === "period") validatePeriodRow(entity.id, value);
  if (entity.kind === "occurrence_move") validateOccurrenceMoveRow(entity.id, value);
  else if (READ_ONLY_KINDS.has(entity.kind)) validateConnectorRow(entity.kind, entity.id, value);
  return { kind: entity.kind, id: entity.id, value };
}

function profileTravelHabits(value: Readonly<Record<string, Json | undefined>>) {
  try { return travelHabitsFromSyncValue(value); }
  catch { throw new Error("The synced travel habits are invalid."); }
}

const PLACE_LABEL_FIELDS: Readonly<Record<string, readonly string[]>> = {
  place_label_settings: ["id", "enabled", "retention", "enabled_at", "marker_prompt_dismissed_at", "updated_at"],
  place_marker: ["id", "place_key", "latitude_e6", "longitude_e6", "accuracy_meters", "rule_version", "recorded_at"],
  completion_place_label: ["id", "behavior_id", "local_date", "label", "rule_version", "recorded_at"],
  where_suggestion_dismissal: ["id", "suggestion", "rule_version", "dismissed_at"],
};
const PLACE_KEY = /^[A-Za-z0-9_-]{43}$/;

/** Mirrors the hosted and SQLite constraints so an invalid row never reaches either database. */
function validatePlaceLabelRow(kind: AccountSyncEntityKind, id: string, value: Json): void {
  const fields = PLACE_LABEL_FIELDS[kind]!;
  if (!value || Array.isArray(value) || typeof value !== "object" || value.id !== id
    || Object.keys(value).length !== fields.length || !fields.every((name) => name in value)) {
    throw new Error("Update Cadence before synchronizing place labels.");
  }
  const instant = (name: string, nullable = false) => {
    const item = value[name];
    if (nullable && item === null) return true;
    try { return typeof item === "string" && Boolean(Temporal.Instant.from(item)); } catch { return false; }
  };
  const integer = (name: string, limit: number, minimum = -limit) => Number.isInteger(value[name]) && (value[name] as number) >= minimum && (value[name] as number) <= limit;
  const valid = kind === "place_label_settings"
    ? id === "place_labels" && typeof value.enabled === "boolean" && ["90_days", "1_year", "until_deleted"].includes(String(value.retention))
      && instant("enabled_at", true) && instant("marker_prompt_dismissed_at", true) && instant("updated_at")
      && (!value.enabled || value.enabled_at !== null)
    : kind === "place_marker"
      ? typeof value.place_key === "string" && PLACE_KEY.test(value.place_key) && (id === "home" || id === `saved_place:${value.place_key}`)
        && integer("latitude_e6", 90_000_000) && integer("longitude_e6", 180_000_000) && integer("accuracy_meters", 100, 0)
        && value.rule_version === "place-label-rules@1" && instant("recorded_at")
      : kind === "completion_place_label"
        ? typeof value.behavior_id === "string" && typeof value.local_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.local_date)
          && typeof value.label === "string" && (["home", "elsewhere"].includes(value.label) || (value.label.startsWith("saved_place:") && PLACE_KEY.test(value.label.slice(12))))
          && value.rule_version === "place-label-rules@1" && instant("recorded_at")
        : typeof value.suggestion === "string" && (["home", "anywhere", "add_place"].includes(value.suggestion) || (value.suggestion.startsWith("saved_place:") && PLACE_KEY.test(value.suggestion.slice(12))))
          && value.rule_version === "where-suggestion-rules@1" && instant("dismissed_at");
  if (!valid) throw new Error(`The synced ${kind.replaceAll("_", " ")} is invalid.`);
}

/** A deletion wins: deleted location data stays deleted. Otherwise the later record wins; a tie keeps hosted. */
function placeLabelConflictWinner(local: AccountSyncEntity | null, hosted: AccountSyncEntity | null): AccountSyncEntity | null {
  if (!local || !hosted) return null;
  const at = (entity: AccountSyncEntity) => Temporal.Instant.from(field(entity.value, PLACE_LABEL_RECORDED_AT[entity.kind]!)!);
  return Temporal.Instant.compare(at(local), at(hosted)) > 0 ? local : hosted;
}

function placeLabelsEnabled(entities: Iterable<AccountSyncEntity>): boolean {
  for (const entity of entities) {
    if (entity.kind !== "place_label_settings") continue;
    return Boolean(entity.value && typeof entity.value === "object" && !Array.isArray(entity.value) && entity.value.enabled === true);
  }
  return false;
}

/**
 * Matches the hosted and SQLite triggers: nothing location-derived survives while labels
 * are off, and a label needs a Completed occurrence of its Behavior and local date.
 * Ticket 383 (D37, contract 11): a dismissal of a model guess (`home`, `anywhere`,
 * `add_place`) is not location-derived and survives while labels are already off. Turning
 * labels off (`enabled: true -> false` on either live database) still clears every
 * dismissal, matching Postgres's `clear_place_labels_on_disable` trigger and the Mac store.
 */
function retainPlaceLabelInvariants(
  entities: readonly AccountSyncEntity[],
  ...sources: readonly Map<string, AccountSyncEntity>[]
): AccountSyncEntity[] {
  const enabled = placeLabelsEnabled(entities);
  const disabledDuringSync = !enabled && sources.some((source) => placeLabelsEnabled(source.values()));
  const occurrences = new Map(entities.filter(({ kind }) => kind === "occurrence").map((entity) => [entity.id, entity]));
  return entities.filter((entity) => {
    if (!PLACE_LABEL_KINDS.has(entity.kind) || entity.kind === "place_label_settings") return true;
    if (!enabled) {
      return !disabledDuringSync && entity.kind === "where_suggestion_dismissal"
        && WHERE_GUESS_DISMISSAL_KEYS.includes(field(entity.value, "suggestion") as WhereSuggestionKey);
    }
    if (entity.kind !== "completion_place_label") return true;
    const occurrence = occurrences.get(entity.id);
    return Boolean(occurrence) && field(occurrence!.value, "status") === "completed"
      && field(occurrence!.value, "behavior_id") === field(entity.value, "behavior_id")
      && field(occurrence!.value, "local_date") === field(entity.value, "local_date");
  });
}

const DAY_NOTE_FIELDS = ["id", "local_date", "note", "revision", "created_at", "updated_at"] as const;

const CONNECTOR_ROW_FIELDS: Readonly<Record<string, readonly string[]>> = {
  behavior_source_link: ["id", "behavior_id", "source", "selector_kind", "enabled", "created_at", "updated_at"],
  occurrence_source_match: ["id", "occurrence_id", "behavior_id", "source", "activity_start_at", "activity_end_at", "role", "state", "created_at", "updated_at"],
};
const SYNC_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Ticket 320: the synced shape is exact, so routine digests and activity references never reach a Mac. */
function validateConnectorRow(kind: AccountSyncEntityKind, id: string, value: Json): void {
  const fields = CONNECTOR_ROW_FIELDS[kind]!;
  const instant = (item: Json | undefined) => { try { return typeof item === "string" && Boolean(Temporal.Instant.from(item)); } catch { return false; } };
  if (!value || Array.isArray(value) || typeof value !== "object" || value.id !== id || !SYNC_UUID.test(id)
    || Object.keys(value).length !== fields.length || !fields.every((name) => name in value)) {
    throw new Error("Update Cadence before synchronizing connector completions.");
  }
  const valid = value.source === "hevy" && typeof value.behavior_id === "string" && SYNC_UUID.test(value.behavior_id)
    && instant(value.created_at) && instant(value.updated_at)
    && (kind === "behavior_source_link"
      ? (value.selector_kind === "any" || value.selector_kind === "provider_keys") && typeof value.enabled === "boolean"
      : typeof value.occurrence_id === "string" && SYNC_UUID.test(value.occurrence_id)
        && instant(value.activity_start_at) && instant(value.activity_end_at)
        && Temporal.Instant.compare(Temporal.Instant.from(value.activity_end_at as string), Temporal.Instant.from(value.activity_start_at as string)) > 0
        && (value.role === "completion" || value.role === "attached") && (value.state === "active" || value.state === "removed"));
  if (!valid) throw new Error("The synced connector completion is invalid.");
}

export const OCCURRENCE_MOVE_SYNC_FIELDS = [
  "id", "occurrence_id", "behavior_id", "local_date", "weekday", "timezone", "kind",
  "from_start_at", "from_end_at", "from_planned", "to_start_at", "to_end_at", "to_planned", "duration_source",
  "revises_move_id", "chain_root_id", "chain_position", "reason", "source", "created_at",
] as const;

/** Advisor Phase 2A: mirrors the hosted occurrence_moves checks. The synced shape is exact. */
function validateOccurrenceMoveRow(id: string, value: Json): void {
  const instant = (item: Json | undefined) => { try { return typeof item === "string" && Boolean(Temporal.Instant.from(item)); } catch { return false; } };
  const uuid = (item: Json | undefined) => typeof item === "string" && SYNC_UUID.test(item);
  if (!value || Array.isArray(value) || typeof value !== "object" || value.id !== id || !SYNC_UUID.test(id)
    || Object.keys(value).length !== OCCURRENCE_MOVE_SYNC_FIELDS.length || !OCCURRENCE_MOVE_SYNC_FIELDS.every((name) => name in value)) {
    throw new Error("Update Cadence before synchronizing moved Occurrences.");
  }
  let date = false;
  try { date = typeof value.local_date === "string" && Temporal.PlainDate.from(value.local_date, { overflow: "reject" }).toString() === value.local_date; } catch { date = false; }
  const position = value.chain_position;
  const valid = date && uuid(value.occurrence_id) && uuid(value.behavior_id) && uuid(value.chain_root_id)
    && (value.revises_move_id === null || uuid(value.revises_move_id))
    && Number.isInteger(value.weekday) && (value.weekday as number) >= 1 && (value.weekday as number) <= 7
    && typeof value.timezone === "string" && value.timezone.length > 0
    && (value.kind === "move" || value.kind === "revert" || value.kind === "supersede")
    && instant(value.from_start_at) && instant(value.from_end_at) && instant(value.to_start_at) && instant(value.to_end_at)
    && typeof value.from_planned === "boolean" && typeof value.to_planned === "boolean"
    && typeof value.duration_source === "string"
    && Number.isInteger(position) && (position as number) >= 1
    && ((position === 1) === (value.revises_move_id === null))
    && (value.reason === null || typeof value.reason === "string")
    && ["daily_brief", "coach", "chat", "mcp", "person", "system"].includes(value.source as string)
    && instant(value.created_at);
  if (!valid) throw new Error("The synced move is invalid.");
}

/** Mirrors the hosted and SQLite day_notes checks (Ticket 292). */
function validateDayNoteRow(id: string, value: Json): void {
  const instant = (item: Json | undefined) => { try { return typeof item === "string" && Boolean(Temporal.Instant.from(item)); } catch { return false; } };
  if (!value || Array.isArray(value) || typeof value !== "object" || value.id !== id
    || Object.keys(value).length !== DAY_NOTE_FIELDS.length || !DAY_NOTE_FIELDS.every((name) => name in value)) {
    throw new Error("Update Cadence before synchronizing day notes.");
  }
  const note = value.note;
  let date = false;
  try { date = typeof value.local_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.local_date) && Temporal.PlainDate.from(value.local_date, { overflow: "reject" }).toString() === value.local_date; } catch { date = false; }
  if (!date || !(note === null || (typeof note === "string" && note.trim() !== "" && [...note].length <= 2000))
    || !Number.isInteger(value.revision) || (value.revision as number) < 1 || (value.revision as number) > 2_147_483_647
    || !instant(value.created_at) || !instant(value.updated_at)) {
    throw new Error("The synced day note is invalid.");
  }
}

const PERIOD_FIELDS = ["id", "label", "start_on", "end_on", "note", "revision", "created_at", "updated_at"] as const;

/**
 * Mirrors the hosted and SQLite `periods` table checks (Ticket 374). The synced shape is
 * exact, so a later field stops an older build with "Update Cadence" before it can drop it.
 * The messages never carry the label or the note.
 */
function validatePeriodRow(id: string, value: Json): void {
  const instant = (item: Json | undefined) => { try { return typeof item === "string" && Boolean(Temporal.Instant.from(item)); } catch { return false; } };
  const date = (item: Json | undefined) => { try { return typeof item === "string" && /^\d{4}-\d{2}-\d{2}$/.test(item) && Temporal.PlainDate.from(item, { overflow: "reject" }).toString() === item; } catch { return false; } };
  if (!value || Array.isArray(value) || typeof value !== "object" || value.id !== id || !SYNC_UUID.test(id)
    || Object.keys(value).length !== PERIOD_FIELDS.length || !PERIOD_FIELDS.every((name) => name in value)) {
    throw new Error("Update Cadence before synchronizing periods.");
  }
  const { label, note, start_on: startOn, end_on: endOn } = value;
  const trimSpaces = (text: string) => text.replace(/^ +| +$/g, "");
  const valid = typeof label === "string" && label === trimSpaces(label) && [...label].length >= 1 && [...label].length <= 60 && !/[\r\n]/.test(label)
    && date(startOn) && (endOn === null || (date(endOn) && (endOn as string) >= (startOn as string)))
    && (note === null || (typeof note === "string" && trimSpaces(note) !== "" && [...note].length <= 2000))
    && Number.isInteger(value.revision) && (value.revision as number) >= 1 && (value.revision as number) <= 2_147_483_647
    && instant(value.created_at) && instant(value.updated_at);
  if (!valid) throw new Error("The synced period is invalid.");
}

/**
 * Two devices can each create a note for the same date offline under different IDs.
 * Only one row may exist per date, so the hosted ID is kept and both texts are combined.
 * Returns merged entities by key; null marks a key whose row is dropped.
 */
function mergeDayNoteDateCollisions(
  baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>,
  collisions: AccountSyncDayNoteMerge[],
): Map<string, AccountSyncEntity | null> {
  const result = new Map<string, AccountSyncEntity | null>();
  const hostedByDate = new Map([...hosted.values()].filter(({ kind }) => kind === "day_note").map((entity) => [field(entity.value, "local_date"), entity]));
  for (const left of local.values()) {
    if (left.kind !== "day_note") continue;
    const right = hostedByDate.get(field(left.value, "local_date"));
    if (!right || right.id === left.id || hosted.has(entityKey(left)) || local.has(entityKey(right))
      || baseline.has(entityKey(left)) || baseline.has(entityKey(right))) continue;
    const merged = combinedDayNote(left, right);
    result.set(entityKey(left), null);
    result.set(entityKey(right), merged);
    collisions.push({ local: left, hosted: right, merged });
  }
  return result;
}

function combinedDayNote(left: AccountSyncEntity, right: AccountSyncEntity): AccountSyncEntity {
  const leftNote = field(left.value, "note"), rightNote = field(right.value, "note");
  const note = !leftNote ? rightNote : !rightNote || leftNote === rightNote ? leftNote : `${rightNote}\n\n${leftNote}`;
  if (note !== null && [...note].length > 2000) {
    throw new Error(`Two devices saved different day notes for ${field(left.value, "local_date")}. Shorten one so both fit in 2,000 characters, then sync again.`);
  }
  const value = right.value as Record<string, Json>, leftValue = left.value as Record<string, Json>;
  const later = Temporal.Instant.compare(String(leftValue.updated_at), String(value.updated_at)) > 0 ? leftValue.updated_at : value.updated_at;
  return note === rightNote ? right : { ...right, value: {
    ...value, note, revision: Math.min(2_147_483_647, Math.max(Number(value.revision), Number(leftValue.revision)) + 1), updated_at: later,
  } };
}

const DAY_NOTE_POOL_KEY = "note_shortcut_state:day_notes";

function dayNoteCheckpointFor(merges: readonly AccountSyncDayNoteMerge[], local: Map<string, AccountSyncEntity>, merged: Map<string, AccountSyncEntity>): Pick<AccountSyncPlan, "dayNoteCheckpoint"> {
  if (!merges.length) return {};
  const before = local.get(DAY_NOTE_POOL_KEY) ?? null;
  const after = merged.get(DAY_NOTE_POOL_KEY) ?? null;
  return { dayNoteCheckpoint: { merges, ...(same(before, after) ? {} : { shortcutState: { local: before, merged: after } }) } };
}

/** Replay the confirmed note and shortcut changes together before comparing later edits. */
function recoverDayNoteCheckpoints(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, checkpoints: readonly AccountSyncDayNoteCheckpoint[] = []) {
  const aliases = new Map<string, string>();
  const localPool = local.get(DAY_NOTE_POOL_KEY) ?? null;
  for (const { merges, shortcutState } of checkpoints) {
    const pending = merges.some(({ merged }) => !baseline.has(entityKey(merged)));
    for (const merge of merges) {
      recoverDayNoteMerge(baseline, local, merge);
      aliases.set(merge.local.id, merge.hosted.id);
    }
    if (!pending || !shortcutState) continue;
    for (const row of [shortcutState.local, shortcutState.merged]) {
      if (row) {
        if (entityKey(row) !== DAY_NOTE_POOL_KEY) throw new Error("The saved day note shortcut state is invalid.");
        noteShortcutState(row);
      }
    }
    replace(baseline, DAY_NOTE_POOL_KEY, shortcutState.merged);
    // Only substitute the committed copy if the Mac still holds the original pool.
    // Actual local changes go through the normal three-way comparison.
    replace(local, DAY_NOTE_POOL_KEY, same(localPool, shortcutState.local) ? shortcutState.merged : localPool);
  }
  return aliases;
}

/** Once the hosted receipt exists, that merged row is the common ancestor of later note edits. */
function recoverDayNoteMerge(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, merge: AccountSyncDayNoteMerge): void {
  for (const entity of [merge.local, merge.hosted, merge.merged]) {
    if (entity.kind !== "day_note") throw new Error("The saved day note synchronization plan is invalid.");
    validateDayNoteRow(entity.id, entity.value);
  }
  if (merge.local.id === merge.hosted.id || merge.hosted.id !== merge.merged.id
    || field(merge.local.value, "local_date") !== field(merge.hosted.value, "local_date")
    || canonical(combinedDayNote(merge.local, merge.hosted).value) !== canonical(merge.merged.value)) {
    throw new Error("The saved day note synchronization plan is invalid.");
  }
  const sourceKey = entityKey(merge.local), targetKey = entityKey(merge.merged);
  if (baseline.has(targetKey)) return; // Another acknowledged sync already incorporated this merge.
  const source = local.get(sourceKey);
  baseline.set(targetKey, merge.merged);
  if (!source) return; // Local apply finished before its acknowledgement.
  if (local.has(targetKey)) throw new Error("The local copy contains two day notes for the same date.");
  local.delete(sourceKey);
  if (field(source.value, "note") === field(merge.local.value, "note")) {
    local.set(targetKey, merge.merged);
    return;
  }
  // The person edited the Mac's contribution while offline. Keep the original
  // hosted contribution; an independent later hosted edit now goes to normal review.
  const rebased = combinedDayNote(source, merge.hosted);
  const value = rebased.value as Record<string, Json>;
  const sourceValue = source.value as Record<string, Json>, mergedValue = merge.merged.value as Record<string, Json>;
  local.set(targetKey, { ...rebased, value: { ...value,
    revision: Math.min(2_147_483_647, Math.max(Number(sourceValue.revision), Number(mergedValue.revision)) + 1),
    updated_at: Temporal.Instant.compare(String(sourceValue.updated_at), String(mergedValue.updated_at)) >= 0 ? sourceValue.updated_at : mergedValue.updated_at,
  } });
}

function validateProfileSyncValue(value: Json): void {
  if (!value || Array.isArray(value) || typeof value !== "object"
    || typeof value.timezone !== "string"
    || typeof value.travel_enabled !== "boolean"
    || !(value.base_location_text === null || typeof value.base_location_text === "string")
    || !(value.travel_mode === null || ["walking", "cycling", "transit", "driving"].includes(String(value.travel_mode)))
    || !(value.navigation_preference === null || ["google_maps", "apple_maps"].includes(String(value.navigation_preference)))
    || !(value.routing_consent_at === null || typeof value.routing_consent_at === "string")
    || !(value.onboarding_completed_at === null || typeof value.onboarding_completed_at === "string")
    || !(value.updated_at === null || typeof value.updated_at === "string")
    || (value.travel_enabled && (!value.travel_mode || !value.routing_consent_at))) {
    throw new Error("The synced travel settings are invalid.");
  }
}

const OPPORTUNITY_ADDED_BY = new Set(["user", "daily_brief", "chat", "mcp"]);

/** Mirrors the hosted occurrences checks: an added row names who added it, a scheduled row nobody. */
function validateOccurrenceOrigin(value: Record<string, Json | undefined>): void {
  const origin = value.origin, addedBy = value.added_by;
  const valid = (origin === "scheduled" && addedBy === null)
    || (origin === "opportunity" && typeof addedBy === "string" && OPPORTUNITY_ADDED_BY.has(addedBy));
  if (!valid) throw new Error("The account Occurrence origin is invalid.");
}

/** An Occurrence keeps the origin it was created with on every side (contract 8). */
function validateOccurrenceOrigins(...graphs: readonly Map<string, AccountSyncEntity>[]): void {
  const origins = new Map<string, string | null>();
  for (const graph of graphs) for (const entity of graph.values()) {
    if (entity.kind !== "occurrence") continue;
    const origin = field(entity.value, "origin");
    if (origins.has(entity.id) && origins.get(entity.id) !== origin) {
      throw new Error("The account snapshot changes where an Occurrence came from; an Occurrence keeps its origin.");
    }
    origins.set(entity.id, origin);
  }
}

function validateBehaviorPersistenceFields(value: Record<string, Json | undefined>): void {
  if (typeof value.is_opportunity !== "boolean") throw new Error("The account Behavior opportunity flag is invalid.");
  const routine = readRoutineSchedule(value.routine_schedule);
  if (value.routine_schedule != null && (!routine || value.is_opportunity
      || (routine.kind === "parent" && value.parent_behavior_id !== null)
      || (routine.kind === "follow" && (!value.parent_behavior_id || !value.inherit_parent_schedule || !routine.slotIds.length)))) {
    throw new Error("The account Behavior routine schedule is invalid.");
  }
  if (!value.is_opportunity && routine?.kind !== "parent" && (value.recurrence_rule === null || value.scheduled_time === null)) {
    throw new Error("The account Behavior needs a schedule unless it is an opportunity Behavior.");
  }
  const duration = value.default_duration_minutes;
  if (duration !== null
    && (typeof duration !== "number" || !Number.isInteger(duration) || duration < 1 || duration > 1_440)) {
    throw new Error("The account Behavior default duration is invalid.");
  }
  for (const field of ["end_on", "pause_from_on", "pause_back_on"] as const) {
    const day = value[field];
    if (day === null) continue;
    if (typeof day !== "string") throw new Error("The account Behavior end or pause is invalid.");
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < "0001-01-02"
        || Temporal.PlainDate.from(day).toString() !== day) throw new Error();
    } catch { throw new Error("The account Behavior end or pause is invalid."); }
  }
  for (const field of ["end_time", "pause_from_time"] as const) {
    const time = value[field];
    if (time !== null && (typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d:00$/.test(time))) {
      throw new Error("The account Behavior end or pause is invalid.");
    }
  }
  if ((value.end_time !== null && value.end_on === null)
    || ((value.pause_from_on === null) !== (value.pause_back_on === null))
    || (value.pause_from_time !== null && value.pause_from_on === null)
    || (typeof value.pause_from_on === "string" && typeof value.pause_back_on === "string"
      && value.pause_back_on <= value.pause_from_on)) {
    throw new Error("The account Behavior end or pause is invalid.");
  }
  const parentId = value.parent_behavior_id, sortOrder = value.sub_behavior_sort_order;
  if (!(parentId === null || (typeof parentId === "string" && parentId.length > 0 && parentId !== value.id))
    || typeof sortOrder !== "number" || !Number.isInteger(sortOrder) || sortOrder < 0
    || typeof value.inherit_parent_schedule !== "boolean"
    || (parentId === null && value.inherit_parent_schedule)) {
    throw new Error("The account Behavior sub-behavior link is invalid.");
  }
  if (!(value.alongside === null || typeof value.alongside === "boolean")) {
    throw new Error("The account Behavior alongside answer is invalid.");
  }
  const autoArchivedAt = value.auto_archived_at;
  if (autoArchivedAt !== null) {
    if (typeof autoArchivedAt !== "string") throw new Error("The account automatic archive marker is invalid.");
    try { Temporal.Instant.from(autoArchivedAt); }
    catch { throw new Error("The account automatic archive marker is invalid."); }
    if (value.active !== false || typeof value.archived_at !== "string") {
      throw new Error("The account automatic archive marker requires an archived Behavior.");
    }
  }
  const locationText = value.location_text;
  if (locationText !== null && (typeof locationText !== "string" || locationText.trim() !== locationText
    || locationText.length < 1 || locationText.length > 500 || /[\u0000-\u001f\u007f]/u.test(locationText))) {
    throw new Error("The account Behavior location is invalid.");
  }
  const whereKind = value.where_kind;
  if (!(whereKind === null || whereKind === "anywhere" || whereKind === "home" || whereKind === "place")
    || (whereKind === "place") !== (locationText !== null)) {
    throw new Error("The account Behavior Where is invalid.");
  }
}
function normalizeRow(value: Json): Json {
  if (!value || Array.isArray(value) || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "schedule_range_identity").map(([key, item]) => {
    if (!(key.endsWith("_at") || key === "scheduled_for") || typeof item !== "string") return [key, item];
    try {
      const instant = Temporal.Instant.from(item).round({ smallestUnit: "microsecond", roundingMode: "halfEven" });
      return [key, instant.toString({ fractionalSecondDigits: 6 })];
    } catch { return [key, item]; }
  })) as Json;
}
function stripOwnership(value: Json): Json {
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value)
    .filter((entry): entry is [string, Json] => entry[0] !== "user_id" && entry[1] !== undefined)
  ) as Json;
}
function historyProblem(base: AccountSyncEntity | null, left: AccountSyncEntity | null, right: AccountSyncEntity | null): AccountSyncConflict["reason"] | null {
  const sample = base ?? left ?? right;
  if (!sample) return null;
  if (base && protectedDelete(sample) && (!left || !right)) return "history_rewrite";
  if (!HISTORY.has(sample.kind)) return null;
  if (base && (!same(base, left) || !same(base, right))) return "history_rewrite";
  if (!base && left && right && !same(left, right)) return "append_id_collision";
  return null;
}
function protectedDelete(entity: AccountSyncEntity): boolean {
  return PROTECTED_DELETE.has(entity.kind) || (entity.kind === "occurrence" && field(entity.value, "status") !== "unresolved");
}
// Equal initial manual marks carry the same decision, but retain distinct audit evidence.
// Corrections and divergent descendants require causal resolution, not timestamp arbitration.
function compatibleInitialMarks(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): Map<string, AccountSyncEntity> {
  const events = new Map<string, Map<string, AccountSyncEntity>>(), result = new Map<string, AccountSyncEntity>();
  const priorOccurrences = new Set([...baseline.values()].filter(({ kind }) => kind === "status_event").map((row) => field(row.value, "occurrence_id")));
  for (const graph of [local, hosted]) for (const row of graph.values()) {
    if (row.kind !== "status_event") continue;
    const occurrenceId = field(row.value, "occurrence_id");
    if (!occurrenceId || priorOccurrences.has(occurrenceId)) continue;
    if (!events.has(occurrenceId)) events.set(occurrenceId, new Map());
    events.get(occurrenceId)!.set(row.id, row);
  }
  for (const [id, byId] of events) {
    const rows = [...byId.values()], base = baseline.get(`occurrence:${id}`), left = local.get(`occurrence:${id}`), right = hosted.get(`occurrence:${id}`);
    if (rows.length < 2 || !base || !left || !right || field(base.value, "status") !== "unresolved") continue;
    if (rows.some(isConnectorRootMark)) {
      const choice = connectorAndManualMark(id, rows, left, right, local, hosted);
      if (choice) result.set(id, choice);
      continue;
    }
    const status = field(left.value, "status"), behaviorId = field(left.value, "behavior_id");
    if (!["completed", "not_completed"].includes(status ?? "") || field(right.value, "status") !== status
      || field(left.value, "id") !== id || field(right.value, "id") !== id
      || withoutFields(left.value, ["completed_at", "status_marked_at", "updated_at"]) !== withoutFields(right.value, ["completed_at", "status_marked_at", "updated_at"])) continue;
    const evidence = withoutFields(rows[0].value, ["id", "recorded_at", "effective_at", "created_at", "updated_at"]);
    if (!rows.every((row) => field(row.value, "id") === row.id && field(row.value, "behavior_id") === behaviorId
      && field(row.value, "status") === status && field(row.value, "previous_status") === "unresolved"
      && field(row.value, "revises_event_id") === null && field(row.value, "status_semantics") === "explicit_user_mark"
      && field(row.value, "source_capture_method") === "manual_tap" && field(row.value, "source_confidence") === "high"
      && withoutFields(row.value, ["id", "recorded_at", "effective_at", "created_at", "updated_at"]) === evidence)) continue;
    try {
      for (const row of rows) for (const key of ["recorded_at", "effective_at", "created_at"]) Temporal.Instant.from(field(row.value, key) ?? "");
    } catch { continue; }
    const matches = (occurrence: AccountSyncEntity, event: AccountSyncEntity) => field(occurrence.value, "status_marked_at") === field(event.value, "recorded_at")
      && (status === "completed" ? field(occurrence.value, "completed_at") === field(event.value, "effective_at")
        : field(occurrence.value, "completed_at") === null && field(occurrence.value, "status_marked_at") === field(event.value, "effective_at"));
    if (!rows.some((row) => local.has(entityKey(row)) && matches(left, row))
      || !rows.some((row) => hosted.has(entityKey(row)) && matches(right, row))) continue;
    // Match existing latest-event ordering only to select display timestamps for an agreed status.
    rows.sort((a, b) => Temporal.Instant.compare(field(a.value, "recorded_at")!, field(b.value, "recorded_at")!)
      || Temporal.Instant.compare(field(a.value, "created_at")!, field(b.value, "created_at")!) || compareText(a.id, b.id));
    const latest = rows[rows.length - 1];
    if (matches(left, latest)) result.set(id, left);
    else if (matches(right, latest)) result.set(id, right);
  }
  return result;
}

// Ticket 319 (D28): a connector completion on one side and the user's first mark on
// the other, after an Unresolved baseline, converge. This is a provenance rule, not
// timestamp arbitration: with different statuses the user's mark wins. Both events
// stay unchanged. Two connector marks for one Occurrence still fail.
function isConnectorRootMark(row: AccountSyncEntity): boolean {
  return field(row.value, "status_semantics") === "system_rule_declared"
    && field(row.value, "source_capture_method") === "derived"
    && field(row.value, "source_confidence") === "high"
    && (field(row.value, "reason_code") ?? "").startsWith("connector:")
    && field(row.value, "status") === "completed";
}
function isManualRootMark(row: AccountSyncEntity): boolean {
  return field(row.value, "status_semantics") === "explicit_user_mark"
    && ["manual_tap", "manual_text"].includes(field(row.value, "source_capture_method") ?? "")
    && field(row.value, "source_confidence") === "high"
    && ["completed", "not_completed"].includes(field(row.value, "status") ?? "");
}
function connectorAndManualMark(
  id: string,
  rows: readonly AccountSyncEntity[],
  left: AccountSyncEntity,
  right: AccountSyncEntity,
  local: Map<string, AccountSyncEntity>,
  hosted: Map<string, AccountSyncEntity>,
): AccountSyncEntity | null {
  if (rows.length !== 2) return null;
  const connector = rows.find(isConnectorRootMark), manual = rows.find(isManualRootMark);
  if (!connector || !manual || connector === manual) return null;
  const connectorLocal = local.has(entityKey(connector)), connectorHosted = hosted.has(entityKey(connector));
  const manualLocal = local.has(entityKey(manual)), manualHosted = hosted.has(entityKey(manual));
  // Each mark exists on exactly one side, and the two sides differ.
  if (connectorLocal === connectorHosted || manualLocal === manualHosted || connectorLocal === manualLocal) return null;
  for (const row of rows) {
    if (field(row.value, "id") !== row.id || field(row.value, "occurrence_id") !== id
      || field(row.value, "previous_status") !== "unresolved" || field(row.value, "revises_event_id") !== null) return null;
  }
  for (const key of ["behavior_id", "local_date", "timezone"]) {
    if (field(connector.value, key) !== field(manual.value, key)) return null;
  }
  try {
    for (const row of rows) for (const key of ["recorded_at", "effective_at", "created_at"]) Temporal.Instant.from(field(row.value, key) ?? "");
  } catch { return null; }
  const connectorSide = connectorLocal ? left : right, manualSide = connectorLocal ? right : left;
  if (field(connectorSide.value, "id") !== id || field(manualSide.value, "id") !== id
    || withoutFields(connectorSide.value, ["status", "completed_at", "status_marked_at", "updated_at"])
      !== withoutFields(manualSide.value, ["status", "completed_at", "status_marked_at", "updated_at"])) return null;
  const projects = (occurrence: AccountSyncEntity, event: AccountSyncEntity) => {
    const status = field(event.value, "status");
    return field(occurrence.value, "status") === status
      && field(occurrence.value, "status_marked_at") === field(event.value, "recorded_at")
      && (status === "completed"
        ? field(occurrence.value, "completed_at") === field(event.value, "effective_at")
        : field(occurrence.value, "completed_at") === null && field(occurrence.value, "status_marked_at") === field(event.value, "effective_at"));
  };
  if (!projects(connectorSide, connector) || !projects(manualSide, manual)) return null;
  if (field(connector.value, "status") !== field(manual.value, "status")) return manualSide;
  // Same status: existing latest-event ordering selects display timestamps only.
  const ordered = [...rows].sort((a, b) => Temporal.Instant.compare(field(a.value, "recorded_at")!, field(b.value, "recorded_at")!)
    || Temporal.Instant.compare(field(a.value, "created_at")!, field(b.value, "created_at")!) || compareText(a.id, b.id));
  return ordered[ordered.length - 1] === connector ? connectorSide : manualSide;
}

// Ticket 341 (D28): the Ticket 319 convergence pushes both root marks to the hosted
// account, and the hosted occurrence already shows the user's mark. A copy that later
// reads that account (first link, re-link, Import or another linked Mac) adopts the
// hosted pair as settled history, provided it adds no root mark of its own. Two manual
// roots, two connector roots and any local root mark still fail.
function hostedConnectorAndManualRoots(rows: readonly AccountSyncEntity[]): boolean {
  if (rows.length !== 2) return false;
  const connector = rows.find(isConnectorRootMark), manual = rows.find(isManualRootMark);
  if (!connector || !manual || connector === manual) return false;
  for (const row of rows) {
    if (field(row.value, "id") !== row.id || field(row.value, "previous_status") !== "unresolved" || field(row.value, "revises_event_id") !== null) return false;
  }
  for (const key of ["occurrence_id", "behavior_id", "local_date", "timezone"]) {
    if (!field(connector.value, key) || field(connector.value, key) !== field(manual.value, key)) return false;
  }
  try {
    for (const row of rows) for (const key of ["recorded_at", "effective_at", "created_at"]) Temporal.Instant.from(field(row.value, key) ?? "");
  } catch { return false; }
  return true;
}

// Every copy, baseline included, holds no root mark for the Occurrence beyond the hosted pair.
function onlyRoots(occurrenceId: string, allowed: ReadonlySet<string>, graphs: readonly Map<string, AccountSyncEntity>[]): boolean {
  return graphs.every((graph) => [...graph.values()].every((row) => row.kind !== "status_event"
    || field(row.value, "occurrence_id") !== occurrenceId || field(row.value, "revises_event_id") !== null || allowed.has(row.id)));
}

function withoutFields(value: Json, excluded: readonly string[]): string {
  return canonical(Object.fromEntries(Object.entries(value as Record<string, Json>).filter(([key]) => !excluded.includes(key))));
}

function historyBranches(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>, firstHostedHydration: boolean, compatibleMarks: ReadonlyMap<string, AccountSyncEntity>): void {
  const successors = (rows: Map<string, AccountSyncEntity>) => {
    const result = new Map<string, AccountSyncEntity[]>();
    for (const row of rows.values()) {
      if (row.kind !== "status_event" || baseline.has(entityKey(row))) continue;
      const predecessor = field(row.value, "revises_event_id") ?? `root:${field(row.value, "occurrence_id") ?? row.id}`;
      result.set(predecessor, [...(result.get(predecessor) ?? []), row]);
    }
    return result;
  };
  const left = successors(local), right = successors(hosted);
  const hasStatusBaseline = [...baseline.values()].some(({ kind }) => kind === "status_event");
  for (const predecessor of new Set([...left.keys(), ...right.keys()])) {
    const localRows = [...new Map((left.get(predecessor) ?? []).map((row) => [row.id, row])).values()];
    const hostedRows = [...new Map((right.get(predecessor) ?? []).map((row) => [row.id, row])).values()];
    const hostedIds = new Set(hostedRows.map(({ id }) => id));
    const status = field(hostedRows[0]?.value ?? null, "status");
    if (firstHostedHydration && !hasStatusBaseline && hostedRows.length > 1 && status !== null
      && hostedRows.every((row) => field(row.value, "status") === status) && localRows.every(({ id }) => hostedIds.has(id))) continue;
    if ([...localRows, ...hostedRows].every((row) => compatibleMarks.has(field(row.value, "occurrence_id") ?? ""))) continue;
    if (predecessor.startsWith("root:") && localRows.every(({ id }) => hostedIds.has(id)) && hostedConnectorAndManualRoots(hostedRows)
      && onlyRoots(predecessor.slice("root:".length), hostedIds, [baseline, local, hosted])) continue;
    if (localRows.length > 1) throw new Error("The local account snapshot contains branched status history.");
    if (hostedRows.length > 1) throw new Error("The hosted account snapshot contains branched status history.");
    if (localRows[0] && hostedRows[0] && localRows[0].id !== hostedRows[0].id) throw new Error("The account snapshot contains branched status history.");
  }
}
function field(value: Json, key: string): string | null {
  if (!value || Array.isArray(value) || typeof value !== "object") return null;
  const candidate = value[key];
  return typeof candidate === "string" ? candidate : null;
}
function same(left: AccountSyncEntity | null, right: AccountSyncEntity | null): boolean { return left === right || (left !== null && right !== null && canonical(comparableValue(sameShape(left))) === canonical(comparableValue(sameShape(right)))); }
// The September 22, 2026 hosted travel migration canonicalized every configuration event:
// configurations gained `location_text: null` and baseline changed_fields gained "location_text".
// Compare pre-travel local/baseline rows in that canonical shape; fingerprints keep raw values.
// Ticket 215 rewrote no history: snapshots without `where_kind` derive it when read.
function sameShape(entity: AccountSyncEntity): Json {
  const value = entity.value;
  if (entity.kind !== "configuration_event" || !value || Array.isArray(value) || typeof value !== "object") return value;
  const next: Record<string, Json | undefined> = { ...value };
  for (const key of ["previous_configuration", "next_configuration"]) {
    const configuration = next[key];
    if (configuration && !Array.isArray(configuration) && typeof configuration === "object" && !("location_text" in configuration)) next[key] = { ...configuration, location_text: null };
  }
  const fields = next.changed_fields;
  if (next.event_kind === "baseline" && Array.isArray(fields) && fields.every((item) => typeof item === "string") && !fields.includes("location_text")) next.changed_fields = [...fields, "location_text"];
  return next as Json;
}
function writeFor(previous: AccountSyncEntity | null, next: AccountSyncEntity | null): AccountSyncWrite {
  const entity = next ?? previous;
  if (!entity) throw new Error("Account synchronization cannot write an unknown entity.");
  return next ? { kind: next.kind, id: next.id, operation: "upsert", expected: previous?.value ?? null, value: next.value } : { kind: entity.kind, id: entity.id, operation: "delete", expected: entity.value };
}
function conflict(base: AccountSyncEntity | null, local: AccountSyncEntity | null, hosted: AccountSyncEntity | null, reason: AccountSyncConflict["reason"]): AccountSyncConflict {
  const sample = local ?? hosted ?? base;
  if (!sample) throw new Error("Account synchronization cannot report an unknown entity.");
  return { kind: sample.kind, id: sample.id, reason, baseline: base?.value ?? null, local: local?.value ?? null, hosted: hosted?.value ?? null };
}
function uniqueConflicts(values: AccountSyncConflict[]): AccountSyncConflict[] { return [...new Map(values.map((value) => [`${value.kind}:${value.id}:${value.reason}`, value])).values()].sort((a, b) => compareText(`${a.kind}:${a.id}:${a.reason}`, `${b.kind}:${b.id}:${b.reason}`)); }
function entityKey(entity: AccountSyncEntity): string { return `${entity.kind}:${entity.id}`; }
function compareEntity(left: AccountSyncEntity, right: AccountSyncEntity): number { return compareText(entityKey(left), entityKey(right)); }
function compareText(left: string, right: string): number {
  const leftPoints = Array.from(left), rightPoints = Array.from(right);
  for (let index = 0; index < Math.min(leftPoints.length, rightPoints.length); index++) {
    const difference = leftPoints[index].codePointAt(0)! - rightPoints[index].codePointAt(0)!;
    if (difference) return difference < 0 ? -1 : 1;
  }
  return leftPoints.length < rightPoints.length ? -1 : leftPoints.length > rightPoints.length ? 1 : 0;
}
function fingerprint(entities: Iterable<AccountSyncEntity>): string {
  return sha256(canonical([...entities].sort(compareEntity).map((entity) => ({ ...entity, value: comparableValue(entity.value) }))));
}
function comparableValue(value: Json): Json {
  if (!value || Array.isArray(value) || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== "updated_at")) as Json;
}
function utf8Bytes(value: string): number {
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 0x80) bytes++;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length && value.charCodeAt(index + 1) >= 0xdc00 && value.charCodeAt(index + 1) <= 0xdfff) { bytes += 4; index++; }
    else bytes += 3;
  }
  return bytes;
}
function canonical(value: Json | readonly AccountSyncEntity[]): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item as Json)).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => compareText(a, b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item as Json)}`).join(",")}}`;
  return JSON.stringify(value);
}
