import { readRoutineSchedule } from "./sub-behavior.resolver";
import { sha256 } from "../hash";
import { parseArchiveNotes } from "./archive-note.resolver";
import { NOTE_SHORTCUT_LIMITS, validateNoteShortcutState } from "./note-suggestion.resolver";
import { WHERE_GUESS_DISMISSAL_KEYS } from "./place-label.resolver";
import type { WhereSuggestionKey } from "../types/place-labels";
import { travelHabitSyncJson, travelHabitsFromSyncValue } from "../services/travel-habits";
import { legacyEndDateColumns } from "../services/behavior-run-fields";
import { toBehaviorConfigurationSnapshot, toStoredBehaviorScheduleGraph } from "../services/behavior.service";
import { toBehaviorConfigurationEventPlanPayload } from "../services/configuration-payload";
import { planBehaviorConfigurationChangeEvent } from "./behavior-configuration.resolver";
import { reexpressPastStops, runFieldsFromStored } from "./behavior-run.resolver";
import type { BehaviorGraphRecord } from "../behavior-store";
import { Temporal } from "@js-temporal/polyfill";
import type { Json } from "../types/json";
import { ACCOUNT_SYNC_CONTRACT, ACCOUNT_SYNC_KIND_NAMES, ACCOUNT_SYNC_SCHEMA, accountSyncFieldDefaults, accountSyncFieldNames, accountSyncKindsWith, accountSyncParents, type AccountSyncKindName } from "../sync-contract/account-sync.contract";

/** Every kind, in contract order; the list lives in ../sync-contract/account-sync.contract.ts. */
export const ACCOUNT_SYNC_ENTITY_KINDS = ACCOUNT_SYNC_KIND_NAMES;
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
export { accountSyncSnapshotKey, type AccountSyncSnapshotKey } from "../sync-contract/account-sync.contract";
export const ACCOUNT_SYNC_ROW_LIMIT = ACCOUNT_SYNC_SCHEMA.limits.rows;
export const ACCOUNT_SYNC_BYTE_LIMIT = ACCOUNT_SYNC_SCHEMA.limits.bytes;
export const ACCOUNT_SYNC_TIME_LIMIT_MS = 30_000;
export type AccountSyncEntityKind = AccountSyncKindName;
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
const HISTORY = new Set<AccountSyncEntityKind>(accountSyncKindsWith("appendOnly"));
/**
 * Ticket 320 (D28): hosted connector completion records. Only the hosted link form and the
 * connector database functions write them, so the hosted row always wins, the plan never
 * writes them to the hosted account, and a row whose Behavior or Occurrence leaves the
 * merge is dropped, as the hosted cascade drops it.
 */
// Advisor Phase 2A: per-day moves reach a Mac read-only at contract 6; only the server writes them.
const READ_ONLY_KINDS = new Set<AccountSyncEntityKind>(accountSyncKindsWith("readOnly"));
const PROTECTED_DELETE = new Set<AccountSyncEntityKind>(accountSyncKindsWith("protectedDelete"));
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

export function resolveAccountSync(input: Readonly<{ accountLinkId?: string; baseline: AccountSyncSnapshot; local: AccountSyncSnapshot; hosted: AccountSyncSnapshot; firstLink?: boolean; firstHostedHydration?: boolean; noteShortcutExclusionPolicy?: NoteShortcutExclusionPolicy; committedDayNoteCheckpoints?: readonly AccountSyncDayNoteCheckpoint[] }>,
  /** Internal: the copies as read, when a reviewed answer has rewritten `local` and `hosted`. */
  readCopies?: Readonly<{ local: Map<string, AccountSyncEntity>; hosted: Map<string, AccountSyncEntity> }>): AccountSyncPlan {
  const accountLinkId = input.accountLinkId ?? "account-link";
  const baselineRead = prepare(upgradeRoutineBaseline(input.baseline)), localRead = prepare(input.local), hosted = prepare(input.hosted);
  // A reviewed answer's own merge (readCopies) starts from copies already rewritten for the
  // answer (and for a twin, which carries the account's lineage before this copy holds it),
  // so it skips this check. What still validates: the copies as read (the first pass) and the
  // merged graph at the end, so a bug in the twin rewrite surfaces only as an output error.
  if (!readCopies) validateInputGraphs(input.firstLink === true, baselineRead, localRead, hosted);
  validateOccurrenceOrigins(baselineRead, localRead, hosted);
  const fingerprints = { baseline: fingerprint(baselineRead.values()), local: fingerprint(localRead.values()), hosted: fingerprint(hosted.values()) };
  // Ticket 412 (B8): a data-holding twin of the account's Occurrence merges as that Occurrence.
  const twins = unifyDataHoldingTwins(baselineRead, localRead, hosted);
  const baseline = twins?.baseline ?? baselineRead, local = twins?.local ?? localRead;
  const compatibleMarks = compatibleInitialMarks(baseline, local, hosted);
  const protectedOccurrences = protectedOccurrenceIds(baseline, local, hosted);
  // The local writes start from the rows as read: the twin's delete and its rows' moves.
  const actualLocal = twins ? localRead : input.committedDayNoteCheckpoints?.length ? new Map(local) : local;
  const dayNoteAliases = recoverDayNoteCheckpoints(baseline, local, input.committedDayNoteCheckpoints);
  const keys = [...new Set([...baseline.keys(), ...local.keys(), ...hosted.keys()])].sort();
  const conflicts: AccountSyncConflict[] = [], mergedEntities: AccountSyncEntity[] = [];
  const collisions: AccountSyncDayNoteMerge[] = [];
  const dayNoteMerges = mergeDayNoteDateCollisions(baseline, local, hosted, collisions);
  for (const merge of collisions) dayNoteAliases.set(merge.local.id, merge.hosted.id);
  const mergedSoFar = new Map<string, AccountSyncEntity>();
  for (const key of keys) {
    const before = mergedEntities.length;
    mergeKey(key);
    for (const entity of mergedEntities.slice(before)) mergedSoFar.set(entityKey(entity), entity);
  }
  function mergeKey(key: string): void {
    const dayNoteMerge = dayNoteMerges.get(key);
    if (dayNoteMerge !== undefined) { if (dayNoteMerge) mergedEntities.push(dayNoteMerge); return; }
    const base = baseline.get(key) ?? null, left = local.get(key) ?? null, right = hosted.get(key) ?? null;
    if (READ_ONLY_KINDS.has((base ?? left ?? right)!.kind)) { if (right) mergedEntities.push(right); return; }
    if (base?.kind === "occurrence" && (!left || !right) && protectedOccurrences.has(base.id)) {
      // B25: both stores refuse to delete an Occurrence with a Note, a mark, tracked time or
      // protected status history, so a review offering the deletion could never apply.
      // The copy that holds the data stays; a removal on the other side is not carried.
      mergedEntities.push(left ?? right ?? base);
      return;
    }
    if (base?.kind === "occurrence" && (!left || !right) && (left || right) && !same(left ?? right, base) && regeneratedTwin(base, !left ? local : hosted, left ?? right)) {
      // B8: the deleting side regenerated the same scheduled time under a new id (End now,
      // then Start again). The edited copy stays; coalescing then drops the clean twin.
      mergedEntities.push((left ?? right)!);
      return;
    }
    if (base?.kind === "reminder_delivery" && (!left || !right) && (left || right) && disposableReminder(base) && same(left ?? right, base)
      && regeneratedReminder(base, !left ? local : hosted)) {
      // A pending reminder nothing claimed or sent is a plan, not history: the side that
      // regenerated it under a new id deleted it, and the unchanged copy follows (the
      // account admits one reminder per Occurrence, channel and send time).
      return;
    }
    if (base?.kind === "time_session" && (!left || !right)) {
      // B21: a reset deletes sessions and the deletion syncs. A session that left only
      // because its Occurrence left on that side follows the Occurrence's own merge.
      const deleter = !left ? local : hosted, occurrenceId = field(base.value, "occurrence_id");
      if (!occurrenceId || !deleter.has(`occurrence:${occurrenceId}`)) { const kept = left ?? right; if (kept) mergedEntities.push(kept); return; }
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
    else {
      // B16, B17, B26: edits to different tracked groups of one row merge field by field.
      const fieldwise = base && left && right ? mergeFieldGroups(base, left, right, mergedSoFar) : null;
      if (fieldwise) mergedEntities.push(fieldwise);
      else conflicts.push(conflict(base, left, right, !base ? "append_id_collision" : !left || !right ? "delete_vs_update" : "concurrent_update"));
    }
  }
  // B9, B10: divergent status history is a reviewable conflict on its Occurrence.
  for (const occurrenceId of historyBranches(baseline, local, hosted, input.firstHostedHydration === true, compatibleMarks)) {
    const key = `occurrence:${occurrenceId}`;
    if (!conflicts.some((item) => item.kind === "occurrence" && item.id === occurrenceId)) {
      conflicts.push(conflict(baseline.get(key) ?? null, local.get(key) ?? null, hosted.get(key) ?? null, "history_branch"));
    }
  }
  // B8: duplicate scheduled Occurrences coalesce; two copies that both hold data stop the sync.
  const coalesced = coalesceGeneratedOccurrences(mergedEntities, baseline, local, hosted);
  // The graph-wide rules run before the group checks, so the checks see the graph the plan writes.
  const finished = finishMergedGraph(coalesced.rows, baseline, local, hosted, readCopies);
  // B18: a Behavior the merge leaves both in a group and leading one (regrouped on each
  // side) is reviewed; its answer takes its sub-behaviors along (resolveReviewedAccountSync).
  // B27: an active sub-behavior joined to a parent the other side archived is reviewed too.
  // B19: one time added on both sides with a different kind, end or preset is reviewed on its Behavior.
  for (const behaviorId of [...nestedGroupLeaders(finished.rows), ...unmirroredRoutines(finished.rows), ...archivedParentsWithNewSteps(finished.rows, baseline), ...finished.differingTimes]) {
    const key = `behavior:${behaviorId}`;
    if (!conflicts.some((item) => item.kind === "behavior" && item.id === behaviorId)) {
      conflicts.push(conflict(baseline.get(key) ?? null, local.get(key) ?? null, hosted.get(key) ?? null, "concurrent_update"));
    }
  }
  if (!conflicts.length && coalesced.bothHoldData) throw new Error("Duplicate scheduled Occurrences contain existing data; review is required before synchronization.");
  if (conflicts.length) return { localWrites: [], hostedWrites: [], conflicts: uniqueConflicts(conflicts), mergedEntities: [], fingerprints: { ...fingerprints, merged: null }, idempotencyKey: null };
  const retained = retainPlaceLabelInvariants(reconcileOccurrenceReminders(
    retainReminderProcessingClaims(retainNoteShortcutExclusions(finished.rows, exclusionSources(input.noteShortcutExclusionPolicy, baseline, local, hosted), dayNoteAliases), baseline, local, hosted),
  ), local, hosted);
  const merged = prepare({ entities: clearedMovedLineage(withBehaviorHistory(withoutOrphanReadOnlyRows(retained), hosted, actualLocal), hosted) }), mergedRows = [...merged.values()].sort(compareEntity), mergedFingerprint = fingerprint(mergedRows);
  validateInputGraphs(false, merged);
  return { localWrites: writesBetween(actualLocal, merged), hostedWrites: hostedPlanWrites(writesBetween(hosted, merged)), conflicts: [], mergedEntities: mergedRows, fingerprints: { ...fingerprints, merged: mergedFingerprint }, idempotencyKey: sha256(`contract:${ACCOUNT_SYNC_CONTRACT}:${accountLinkId}:${fingerprints.baseline}:${fingerprints.local}:${fingerprints.hosted}:${mergedFingerprint}`),
    ...dayNoteCheckpointFor(collisions, actualLocal, merged) };
}

/**
 * The hosted apply deletes an Occurrence's status events with it (ON DELETE CASCADE) and
 * refuses a status event delete of its own; the Mac's apply needs them listed (D39).
 */
function hostedPlanWrites(writes: readonly AccountSyncWrite[]): AccountSyncWrite[] {
  const occurrenceDeletes = new Set(writes.filter(({ kind, operation }) => kind === "occurrence" && operation === "delete").map(({ id }) => id));
  return writes.filter(({ kind, operation, expected }) => !READ_ONLY_KINDS.has(kind)
    && !(kind === "status_event" && operation === "delete" && occurrenceDeletes.has(field(expected, "occurrence_id") ?? "")));
}

// A Behavior's place in a group (its parent link, inheritance and routine schedule) merges as one.
const BEHAVIOR_FIELD_GROUPS: readonly (readonly string[])[] = [["title", "description"], ["routine_schedule", "parent_behavior_id", "inherit_parent_schedule"], ["sub_behavior_sort_order"]];
const OCCURRENCE_STATUS_FIELDS = ["status", "completed_at", "status_marked_at"] as const;
const OCCURRENCE_GENERATION_FIELDS = ["behavior_schedule_slot_id", "scheduled_for", "local_date", "schedule_kind", "schedule_preset", "schedule_start_time", "schedule_end_time"] as const;
const OCCURRENCE_FIELD_GROUPS: readonly (readonly string[])[] = [OCCURRENCE_STATUS_FIELDS, ["note"], [...OCCURRENCE_GENERATION_FIELDS, "behavior_configuration_event_id"]];
const UNMERGED_FIELDS = new Set(["updated_at"]);

/**
 * Tracked field groups of a Behavior or an Occurrence: a Behavior's definition (title and
 * description, definition history), its routine schedule, its sub-behavior position, and
 * every other field together (configuration history, one current event); an Occurrence's
 * status (status history), its Note, and its generated schedule with lineage. A group
 * changed on one side only takes that side's values; a group changed on both sides to
 * different values is a conflict. The later `updated_at` stays.
 */
function fieldGroups(kind: AccountSyncEntityKind, value: Record<string, Json>): (readonly string[])[] | null {
  const listed = kind === "behavior" ? BEHAVIOR_FIELD_GROUPS : kind === "occurrence" ? OCCURRENCE_FIELD_GROUPS : null;
  if (!listed) return null;
  const named = new Set(listed.flat());
  const rest = Object.keys(value).filter((name) => !named.has(name) && !UNMERGED_FIELDS.has(name)).sort(compareText);
  return kind === "behavior" ? [...listed, rest] : [...listed, ...rest.map((name) => [name])];
}

function groupValue(value: Record<string, Json>, names: readonly string[]): string {
  return canonical(Object.fromEntries(names.map((name) => [name, value[name] ?? null])));
}

/** A Behavior's place in a group: its parent, inheritance and routine schedule. */
const GROUPING_FIELDS = ["routine_schedule", "parent_behavior_id", "inherit_parent_schedule"] as const;

/** B16, B17, B26: a field-by-field merge of one row, or null when a group truly conflicts. */
function mergeFieldGroups(base: AccountSyncEntity, left: AccountSyncEntity, right: AccountSyncEntity, merged: ReadonlyMap<string, AccountSyncEntity>, winner?: "local" | "hosted"): AccountSyncEntity | null {
  if (!isObject(base.value) || !isObject(left.value) || !isObject(right.value)) return null;
  const groups = fieldGroups(left.kind, { ...base.value, ...left.value, ...right.value });
  if (!groups) return null;
  const result: Record<string, Json> = { ...base.value };
  for (const names of groups) {
    const leftChanged = groupValue(left.value, names) !== groupValue(base.value, names);
    const rightChanged = groupValue(right.value, names) !== groupValue(base.value, names);
    let source = leftChanged ? left.value : rightChanged ? right.value : base.value;
    if (leftChanged && rightChanged && groupValue(left.value, names) !== groupValue(right.value, names)) {
      const lineageOnly = left.kind === "occurrence" && names.includes("behavior_configuration_event_id")
        && groupValue(left.value, OCCURRENCE_GENERATION_FIELDS) === groupValue(right.value, OCCURRENCE_GENERATION_FIELDS);
      const cleared = left.kind === "occurrence" && names.includes("behavior_schedule_slot_id") ? clearedOnBoth(base.value, left.value, right.value, names) : null;
      if (cleared) source = cleared;
      else if (winner) source = winner === "local" ? left.value : right.value;
      else if (lineageOnly) {
        // B26: each store re-points its future Occurrences at its own configuration event;
        // they follow whichever configuration the Behavior's own merge (or review) keeps.
        const behavior = merged.get(`behavior:${field(left.value, "behavior_id")}`);
        const current = behavior ? field(behavior.value, "current_configuration_event_id") : undefined;
        if (current === undefined) source = left.value;
        else if (current === field(left.value, "behavior_configuration_event_id")) source = left.value;
        // Neither copy's pointer is the kept configuration (an answer kept another one):
        // lineage alone never asks; the account's pointer stays (followKeptConfiguration
        // re-points Unresolved rows).
        else source = right.value;
      }
      else return null;
    }
    for (const name of names) { if (name in source) result[name] = source[name]!; else delete result[name]; }
  }
  for (const name of UNMERGED_FIELDS) {
    const stamps = [base.value[name], left.value[name], right.value[name]].filter((item): item is string => typeof item === "string");
    if (stamps.length) result[name] = stamps.sort(compareText)[stamps.length - 1]!;
  }
  return { ...left, value: result };
}

/**
 * B6: both copies cleared an Occurrence's removed time (and with it its lineage), and one
 * of them changed nothing else in the group: the other copy's values hold both changes.
 */
function clearedOnBoth(base: Record<string, Json>, left: Record<string, Json>, right: Record<string, Json>, names: readonly string[]): Record<string, Json> | null {
  const cleared = ["behavior_schedule_slot_id", "behavior_configuration_event_id"].filter((name) => names.includes(name));
  if (groupValue(left, cleared) !== groupValue(right, cleared)) return null;
  const rest = names.filter((name) => !cleared.includes(name));
  if (groupValue(left, rest) === groupValue(base, rest)) return right;
  if (groupValue(right, rest) === groupValue(base, rest)) return left;
  return null;
}

/** A new, clean scheduled Occurrence on the deleting side with the same schedule identity. */
function regeneratedTwin(base: AccountSyncEntity, deleter: Map<string, AccountSyncEntity>, kept: AccountSyncEntity | null): boolean {
  if (!kept) return false;
  const identity = occurrenceScheduleIdentity(kept);
  if (!identity) return false;
  for (const entity of deleter.values()) {
    if (entity.kind === "occurrence" && entity.id !== base.id && occurrenceScheduleIdentity(entity) === identity) return true;
  }
  return false;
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
  const read = { baseline: prepare(upgradeRoutineBaseline(input.baseline)), local: prepare(input.local), hosted: prepare(input.hosted) };
  const twins = unifyDataHoldingTwins(read.baseline, read.local, read.hosted);
  const baseline = twins?.baseline ?? read.baseline, local = twins?.local ?? read.local, hosted = read.hosted;
  const recoveredAliases = recoverDayNoteCheckpoints(baseline, local, input.committedDayNoteCheckpoints);
  const protectedOccurrences = protectedOccurrenceIds(baseline, local, hosted);
  const branched = new Set(historyBranches(baseline, local, hosted, false, compatibleInitialMarks(baseline, local, hosted)));
  // B28: Behaviors whose group (sub-behaviors, schedules and times) an answer took.
  const takenGroups = new Set<string>();
  // B27, B28: an answer that settles a step's place in a routine (which parent, which of
  // its times) decides that routine as a group: the parent's times and the other steps
  // come from the same side, unless the parent has an answer of its own.
  function takeStepParentGroup(winner: Map<string, AccountSyncEntity>, loser: Map<string, AccountSyncEntity>, mine: AccountSyncEntity | undefined, theirs: AccountSyncEntity | undefined): void {
    if (!mine || !theirs || groupValue(mine.value as Record<string, Json>, GROUPING_FIELDS) === groupValue(theirs.value as Record<string, Json>, GROUPING_FIELDS)) return;
    for (const parentId of new Set([field(mine.value, "parent_behavior_id"), field(theirs.value, "parent_behavior_id")])) {
      if (!parentId || decisions.has(`behavior:${parentId}`) || takenGroups.has(parentId)) continue;
      const chosenParent = winner.get(`behavior:${parentId}`), otherParent = loser.get(`behavior:${parentId}`);
      // A parent only the other side has is not part of the chosen side's routine: it stays as made.
      if (!chosenParent) continue;
      if (otherParent && isObject(chosenParent.value) && isObject(otherParent.value)) {
        loser.set(`behavior:${parentId}`, { ...otherParent, value: { ...otherParent.value, ...Object.fromEntries(GROUPING_FIELDS.map((name) => [name, (chosenParent.value as Record<string, Json>)[name] ?? null])) } });
      }
      takeChosenGroup(parentId, winner, loser, takenGroups, otherParent);
    }
  }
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
    if (decision.choice === "both") {
      if (!canKeepBothAccountSyncConflict(conflict) || !decision.duplicateId) throw new Error("Keep both is unavailable for this synchronization conflict.");
      throw new Error("Keep both is unavailable for this synchronization conflict.");
    }
    const [winner, loser] = decision.choice === "hosted" ? [hosted, local] : [local, hosted];
    if (conflict.kind === "occurrence" && branched.has(conflict.id) && winner.get(key)) {
      // B10: the chosen mark stands, both branches of history stay (they are append-only),
      // and a correction to the chosen status closes every branch that ends elsewhere.
      reconcileBranchedHistory(conflict.id, decision.choice, baseline, local, hosted);
      carryParents(local, hosted, key, takenGroups); carryParents(hosted, local, key, takenGroups);
      continue;
    }
    const base = baseline.get(key), mine = winner.get(key), theirs = loser.get(key);
    const otherBefore = loser.get(key);
    // A row whose groups merge cleanly was reviewed for its place in the graph (B18): the
    // answer takes the whole chosen row.
    const structural = base && mine && theirs ? mergeFieldGroups(base, local.get(key)!, hosted.get(key)!, new Map()) !== null : false;
    let fieldwise = base && mine && theirs && !structural ? mergeFieldGroups(base, local.get(key)!, hosted.get(key)!, new Map(), decision.choice as "local" | "hosted") : null;
    // A Behavior's place in a group travels with its schedule (the answer takes the chosen
    // group's times): an answer that would keep the other side's link takes the chosen link.
    if (fieldwise && conflict.kind === "behavior" && groupValue(fieldwise.value as Record<string, Json>, GROUPING_FIELDS) !== groupValue(mine!.value as Record<string, Json>, GROUPING_FIELDS)) {
      fieldwise = { ...fieldwise, value: { ...(fieldwise.value as Record<string, Json>), ...Object.fromEntries(GROUPING_FIELDS.map((name) => [name, (mine!.value as Record<string, Json>)[name] ?? null])) } };
    }
    if (fieldwise) {
      // B16, B17: the chosen side wins only the groups both sides changed; a group the other
      // side alone changed (with its own history event) stays, so no tracked field reverts.
      local.set(key, fieldwise); hosted.set(key, fieldwise);
      carryParents(local, hosted, key, takenGroups); carryParents(hosted, local, key, takenGroups);
      if (conflict.kind === "behavior") { takeChosenGroup(conflict.id, winner, loser, takenGroups, otherBefore); takeStepParentGroup(winner, loser, mine, otherBefore); }
      continue;
    }
    replace(loser, key, mine ?? null); carryParents(loser, winner, key, takenGroups);
    if (conflict.kind === "behavior") { takeChosenGroup(conflict.id, winner, loser, takenGroups, otherBefore); takeStepParentGroup(winner, loser, mine, otherBefore); }
  }
  // B6: a decision that removes a time entry or a schedule follows the databases' delete semantics.
  const beforeSemantics = { local: new Map(local), hosted: new Map(hosted) };
  applyDeleteSemantics(local);
  applyDeleteSemantics(hosted);
  // An unprotected Occurrence the other copy removed, which this copy left as it was until
  // delete semantics cleared its removed time, leaves too: the answer did not edit it.
  for (const [graph, other, before] of [[local, hosted, beforeSemantics.local], [hosted, local, beforeSemantics.hosted]] as const) {
    for (const [key, entity] of [...graph]) {
      const previous = before.get(key), base = baseline.get(key);
      if (entity.kind !== "occurrence" || other.has(key) || !previous || previous === entity || !base || !same(previous, base) || protectedOccurrences.has(entity.id)) continue;
      graph.delete(key);
    }
    applyDeleteSemantics(graph);
  }
  removeOrphanReminders(local);
  removeOrphanReminders(hosted);
  const resolved = resolveAccountSync({ ...input, committedDayNoteCheckpoints: undefined, baseline: { entities: [...baseline.values()] }, local: { entities: [...local.values()] }, hosted: { entities: [...hosted.values()] } },
    { local: prepare(input.local), hosted: prepare(input.hosted) });
  if (resolved.conflicts.length) throw new Error("The synchronization conflict decisions do not produce a valid account state.");
  const actualBaseline = prepare(upgradeRoutineBaseline(input.baseline)), actualLocal = prepare(input.local), actualHosted = prepare(input.hosted);
  const retained = retainPlaceLabelInvariants(retainReminderProcessingClaims(
    retainNoteShortcutExclusions(resolved.mergedEntities, exclusionSources(input.noteShortcutExclusionPolicy, actualBaseline, actualLocal, actualHosted), recoveredAliases),
    actualBaseline, actualLocal, actualHosted,
  ), actualLocal, actualHosted);
  const merged = prepare({ entities: clearedMovedLineage(withBehaviorHistory(retained, actualHosted, actualLocal), actualHosted) }), mergedEntities = [...merged.values()].sort(compareEntity);
  validateInputGraphs(false, merged);
  const fingerprints = { baseline: initial.fingerprints.baseline, local: initial.fingerprints.local, hosted: initial.fingerprints.hosted, merged: fingerprint(merged.values()) };
  return { ...resolved, ...dayNoteCheckpointFor(resolved.dayNoteCheckpoint?.merges ?? [], actualLocal, merged), mergedEntities, localWrites: writesBetween(actualLocal, merged), hostedWrites: hostedPlanWrites(writesBetween(actualHosted, merged)), fingerprints,
    idempotencyKey: sha256(`contract:${ACCOUNT_SYNC_CONTRACT}:${input.accountLinkId ?? "account-link"}:${fingerprints.baseline}:${fingerprints.local}:${fingerprints.hosted}:${fingerprints.merged}`) };
}

/**
 * Ticket 412 (B8): this copy holds a scheduled Occurrence that the account holds under
 * another id (one schedule identity, generated on each side), and both copies hold data (a
 * mark, a Note, tracked time, status history, or a row that points to it). The schedule
 * identity index admits one, so they are one Occurrence: the account's copy stays, and
 * before the merge this copy's twin is rewritten as it. Its status and Note (with its
 * `updated_at`) go onto the account's row; its generated schedule and lineage are the
 * account's. Every row that points to the twin moves to the kept id: status events, time
 * sessions, reminders, imported interventions and Notes, read-only connector and move rows,
 * a completion place label (its id is the Occurrence's) and Note shortcut exclusions. The
 * account admits one reminder per Occurrence, channel and send time. When the account's copy
 * already holds one there, the twin's moves and the account's leaves only if the twin's is
 * further along (not pending, claimed, sent or imported) and the account's is a plain pending
 * one (pending, unclaimed, unsent, not imported: one the account regenerates, Ticket 405);
 * the account's leaves as a deletion from the common ancestor. In every other collision the
 * twin's leaves. Import mappings stay (append-only provenance).
 * With no baseline row for either copy, the common ancestor is the account's row as
 * generated (Unresolved, no Note), so the ordinary rules decide: a group changed on one
 * side is kept, equal first marks are one history, and divergent marks or Notes are
 * reviewed on the kept Occurrence. Returns null when the copies hold no such twin.
 */
function unifyDataHoldingTwins(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): { baseline: Map<string, AccountSyncEntity>; local: Map<string, AccountSyncEntity> } | null {
  const holders = referencedOrProtectedOccurrenceIds(baseline, local, hosted);
  const accountCopies = new Map<string, AccountSyncEntity>();
  for (const entity of hosted.values()) {
    const identity = occurrenceScheduleIdentity(entity);
    if (identity) accountCopies.set(identity, entity);
  }
  const pairs: [AccountSyncEntity, AccountSyncEntity][] = [];
  for (const entity of local.values()) {
    const identity = occurrenceScheduleIdentity(entity), kept = identity ? accountCopies.get(identity) : undefined;
    if (!kept || kept.id === entity.id || hosted.has(entityKey(entity)) || local.has(entityKey(kept))) continue;
    if (holders.has(entity.id) && holders.has(kept.id)) pairs.push([entity, kept]);
  }
  if (!pairs.length) return null;
  const next = { baseline: new Map(baseline), local: new Map(local) };
  for (const [twin, kept] of pairs) {
    const replaced = replacedAccountReminders(local, twin.id, kept.id, hosted);
    for (const reminder of replaced.values()) next.baseline.set(entityKey(reminder), reminder);
    const asKept = (row: AccountSyncEntity): AccountSyncEntity => ({ ...kept, value: { ...(kept.value as Record<string, Json>),
      ...Object.fromEntries([...OCCURRENCE_STATUS_FIELDS, "note", "updated_at"].map((name) => [name, (row.value as Record<string, Json>)[name] ?? null])) } });
    const baseTwin = next.baseline.get(entityKey(twin));
    if (baseTwin) { next.baseline.delete(entityKey(twin)); if (!next.baseline.has(entityKey(kept))) next.baseline.set(entityKey(kept), asKept(baseTwin)); }
    else if (!next.baseline.has(entityKey(kept))) {
      next.baseline.set(entityKey(kept), { ...kept, value: { ...(kept.value as Record<string, Json>), status: "unresolved", completed_at: null, status_marked_at: null, note: null } });
    }
    next.local.delete(entityKey(twin));
    next.local.set(entityKey(kept), asKept(twin));
    for (const graph of [next.baseline, next.local]) moveTwinRows(graph, twin.id, kept.id, hosted, replaced);
  }
  return next;
}

const OCCURRENCE_ROW_KINDS = new Set<AccountSyncEntityKind>(["status_event", "time_session", "reminder_delivery", "imported_intervention", "occurrence_source_match", "occurrence_move"]);

const reminderSlot = (value: Json) => canonical(["channel", "scheduled_send_at"].map((name) => field(value, name)));
/** A pending reminder nothing claimed, sent or imported: the account regenerates it (Ticket 405). */
const plainPendingReminder = (value: Json) => field(value, "status") === "pending"
  && ["sent_at", "processing_started_at", "import_run_id", "imported_intervention_id"].every((name) => field(value, name) == null);

/** The account's reminders on the kept Occurrence, by slot. */
function accountReminderSlots(keptId: string, hosted: Map<string, AccountSyncEntity>): Map<string, AccountSyncEntity> {
  return new Map([...hosted.values()].filter((row) => row.kind === "reminder_delivery" && field(row.value, "occurrence_id") === keptId).map((row) => [reminderSlot(row.value), row]));
}

/** The account's plain pending reminders that a further-along reminder of the twin (as this copy holds it) replaces, by slot. */
function replacedAccountReminders(local: Map<string, AccountSyncEntity>, twinId: string, keptId: string, hosted: Map<string, AccountSyncEntity>): Map<string, AccountSyncEntity> {
  const account = accountReminderSlots(keptId, hosted), replaced = new Map<string, AccountSyncEntity>();
  for (const row of local.values()) {
    if (row.kind !== "reminder_delivery" || field(row.value, "occurrence_id") !== twinId || plainPendingReminder(row.value)) continue;
    const slot = reminderSlot(row.value), theirs = account.get(slot);
    if (theirs && plainPendingReminder(theirs.value)) replaced.set(slot, theirs);
  }
  return replaced;
}

/** Every row of one copy that points to the twin points to the kept Occurrence (Ticket 412). */
function moveTwinRows(graph: Map<string, AccountSyncEntity>, twinId: string, keptId: string, hosted: Map<string, AccountSyncEntity>, replaced: Map<string, AccountSyncEntity>): void {
  const accountReminders = accountReminderSlots(keptId, hosted);
  for (const [key, entity] of [...graph]) {
    if (!isObject(entity.value)) continue;
    if (OCCURRENCE_ROW_KINDS.has(entity.kind) && entity.value.occurrence_id === twinId) {
      const slot = entity.kind === "reminder_delivery" ? reminderSlot(entity.value) : null;
      if (slot !== null && accountReminders.has(slot) && !replaced.has(slot)) { graph.delete(key); continue; }
      graph.set(key, { ...entity, value: { ...entity.value, occurrence_id: keptId } });
    } else if (entity.kind === "completion_place_label" && entity.id === twinId) {
      graph.delete(key);
      if (!graph.has(`completion_place_label:${keptId}`)) graph.set(`completion_place_label:${keptId}`, { ...entity, id: keptId, value: { ...entity.value, id: keptId } });
    } else if (entity.kind === "imported_note" && entity.value.target_local_id === twinId) {
      graph.set(key, { ...entity, value: { ...entity.value, target_local_id: keptId } });
    } else if (entity.kind === "note_shortcut_state" && Array.isArray(entity.value.excluded_occurrence_ids) && entity.value.excluded_occurrence_ids.includes(twinId)) {
      const excluded = [...new Set(entity.value.excluded_occurrence_ids.map((id) => id === twinId ? keptId : id))];
      graph.set(key, { ...entity, value: { ...entity.value, excluded_occurrence_ids: excluded } });
    }
  }
}

/**
 * Independently generated Occurrences that share one schedule identity become one row
 * (B8). The copy that holds data stays, then a copy edited since the last sync; with
 * neither, the hosted copy stays. Two copies that
 * both hold data cannot both stay and neither store deletes one, so the merge stops.
 */
function coalesceGeneratedOccurrences(rows: readonly AccountSyncEntity[], baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): { rows: AccountSyncEntity[]; bothHoldData: boolean } {
  const protectedIds = referencedOrProtectedOccurrenceIds(baseline, local, hosted);
  const groups = new Map<string, AccountSyncEntity[]>();
  for (const entity of rows) {
    const identity = occurrenceScheduleIdentity(entity);
    if (identity) groups.set(identity, [...(groups.get(identity) ?? []), entity]);
  }
  const dropped = new Set<string>();
  let bothHoldData = false;
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const holders = members.filter(({ id }) => protectedIds.has(id));
    if (holders.length > 1) { bothHoldData = true; continue; }
    // A copy edited since the last sync (with no Note, mark or session) still beats a clean twin.
    const edited = members.filter((entity) => { const before = baseline.get(entityKey(entity)); return before !== undefined && !same(before, entity); });
    const keeper = holders[0] ?? (edited.length === 1 ? edited[0] : undefined) ?? members.find((entity) => hosted.has(entityKey(entity)))
      ?? [...members].sort(compareEntity)[0]!;
    for (const entity of members) if (entity !== keeper) dropped.add(entityKey(entity));
  }
  return { rows: rows.filter((entity) => !dropped.has(entityKey(entity))), bothHoldData };
}

/** Occurrences that hold data, or that another row in any copy points to. A pending reminder is not data (B6). */
function referencedOrProtectedOccurrenceIds(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): Set<string> {
  const protectedIds = protectedOccurrenceIds(baseline, local, hosted);
  for (const graph of [baseline, local, hosted]) for (const entity of graph.values()) {
    if (entity.kind === "reminder_delivery" && disposableReminder(entity)) continue;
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
 * The deleting side holds a replacement at the reminder's Occurrence, channel and send time:
 * a pending one it regenerated (Ticket 405), or one further along (Ticket 412: a twin's sent
 * reminder moved onto the account's Occurrence). The account admits one reminder per slot, so
 * the unchanged plain pending copy can never stay beside it.
 */
function regeneratedReminder(base: AccountSyncEntity, deleter: Map<string, AccountSyncEntity>): boolean {
  const identity = (entity: AccountSyncEntity) => canonical(["occurrence_id", "channel", "scheduled_send_at"].map((name) => field(entity.value, name)));
  if (!deleter.has(`occurrence:${field(base.value, "occurrence_id")}`)) return false;
  for (const entity of deleter.values()) {
    if (entity.kind === "reminder_delivery" && entity.id !== base.id && identity(entity) === identity(base)) return true;
  }
  return false;
}

/** A planned reminder nothing has claimed or sent leaves with its Occurrence on both stores. */
function disposableReminder(entity: AccountSyncEntity): boolean {
  return field(entity.value, "status") === "pending" && field(entity.value, "sent_at") === null
    && field(entity.value, "processing_started_at") === null && field(entity.value, "import_run_id") === null
    && field(entity.value, "imported_intervention_id") === null;
}

/**
 * One copy removed a schedule slot while the other, not yet synchronized, generated an
 * Occurrence for it. That Occurrence is new since the baseline, Unresolved, scheduled and
 * holds no data and no row points to it, so the merge drops it; generation makes the current schedule's rows again.
 * Anything else that lost its slot keeps its data and loses the slot (B6, finishMergedGraph).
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

/**
 * The databases' delete semantics, applied to a merged or reviewed graph (B6): a time
 * entry leaves with its schedule (CASCADE); an Occurrence whose time entry left keeps its
 * data with no time entry and no captured lineage (SET NULL, and the lineage rule of
 * Tickets 402 and 403); status history and tracked time leave with their Occurrence
 * (CASCADE, D39); an imported intervention loses a deleted Occurrence or Behavior (SET NULL).
 */
function applyDeleteSemantics(rows: Map<string, AccountSyncEntity>): void {
  for (let changed = true; changed;) {
    changed = false;
    for (const [key, entity] of [...rows]) {
      const missing = (name: string, kind: AccountSyncEntityKind) => {
        const id = field(entity.value, name);
        return id !== null && !rows.has(`${kind}:${id}`);
      };
      const set = (patch: Record<string, Json>) => { rows.set(key, { ...entity, value: { ...(entity.value as Record<string, Json>), ...patch } }); changed = true; };
      if (entity.kind === "schedule_slot" && missing("behavior_schedule_id", "schedule")) { rows.delete(key); changed = true; }
      else if (entity.kind === "occurrence" && missing("behavior_schedule_slot_id", "schedule_slot")) {
        set({ behavior_schedule_slot_id: null, ...(isObject(entity.value) && "behavior_configuration_event_id" in entity.value ? { behavior_configuration_event_id: null } : {}) });
      }
      else if ((entity.kind === "status_event" || entity.kind === "time_session") && missing("occurrence_id", "occurrence")) { rows.delete(key); changed = true; }
      else if (entity.kind === "imported_intervention" && (missing("occurrence_id", "occurrence") || missing("behavior_id", "behavior"))) {
        set({ ...(missing("occurrence_id", "occurrence") ? { occurrence_id: null } : {}), ...(missing("behavior_id", "behavior") ? { behavior_id: null } : {}) });
      }
    }
  }
}

/** Rules that hold for the whole merged graph once each row is merged. */
function finishMergedGraph(rows: readonly AccountSyncEntity[], baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>, readCopies?: Readonly<{ local: Map<string, AccountSyncEntity>; hosted: Map<string, AccountSyncEntity> }>): { rows: AccountSyncEntity[]; differingTimes: string[] } {
  const kept = withoutGeneratedOccurrencesOfRemovedSchedules(rows, baseline, referencedOrProtectedOccurrenceIds(baseline, local, hosted));
  const graph = new Map(kept.map((entity) => [entityKey(entity), entity]));
  const differingTimes = oneSlotPerStartTime(graph, baseline, hosted);
  detachedLikeTheAccount(graph, readCopies?.hosted ?? hosted);
  followProfileTimezone(graph, baseline, readCopies?.local ?? local, readCopies?.hosted ?? hosted);
  applyDeleteSemantics(graph);
  uniqueSortOrders(graph, readCopies?.local ?? local, readCopies?.hosted ?? hosted);
  oneRunningSessionPerOccurrence(graph);
  followKeptConfiguration(graph, baseline, readCopies?.local ?? local, readCopies?.hosted ?? hosted);
  return { rows: [...graph.values()].sort(compareEntity), differingTimes };
}

/**
 * A Behavior the merge detaches from the parent the account's copy has drops its place in
 * the group, as the account does on that update (normalize_behavior_parent_link): no
 * inheritance, position 0, and no selection of the parent's times. A position or selection
 * the other side kept for it would otherwise differ from the account's result.
 */
function detachedLikeTheAccount(graph: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): void {
  for (const [key, entity] of graph) {
    if (entity.kind !== "behavior" || !isObject(entity.value) || field(entity.value, "parent_behavior_id") !== null) continue;
    if (field(hosted.get(key)?.value ?? null, "parent_behavior_id") === null) continue;
    const routine = entity.value.routine_schedule ?? null;
    const value: Record<string, Json> = { ...entity.value, inherit_parent_schedule: false, sub_behavior_sort_order: 0,
      ...(isObject(routine) && routine.kind === "follow" ? { routine_schedule: null } : {}) };
    if (canonical(value) !== canonical(entity.value)) graph.set(key, { ...entity, value });
  }
}

/**
 * B26: an Unresolved Occurrence that points at a configuration event one copy made since
 * the last sync, when the merged Behavior kept another configuration, follows the kept
 * one, so no Occurrence keeps pointing at the losing configuration.
 */
function followKeptConfiguration(graph: Map<string, AccountSyncEntity>, baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): void {
  for (const [key, entity] of graph) {
    if (entity.kind !== "occurrence" || !isObject(entity.value) || entity.value.status !== "unresolved") continue;
    const behaviorKey = `behavior:${field(entity.value, "behavior_id")}`;
    const current = (copy: Map<string, AccountSyncEntity>) => field(copy.get(behaviorKey)?.value ?? null, "current_configuration_event_id");
    const kept = current(graph), pointer = field(entity.value, "behavior_configuration_event_id");
    if (!kept || !pointer || kept === pointer || pointer === current(baseline)) continue;
    if (pointer !== current(local) && pointer !== current(hosted)) continue;
    graph.set(key, { ...entity, value: { ...entity.value, behavior_configuration_event_id: kept } });
  }
}

const RUN_STOP_FIELDS = ["end_on", "end_time", "pause_from_on", "pause_from_time"] as const;

function normalizeTime(value: string): string { return /^\d\d:\d\d$/.test(value) ? `${value}:00` : value.slice(0, 8); }

/**
 * B11: a profile timezone change moves every active Behavior to the new zone
 * (docs/DATETIME_STRATEGY.md: an active Behavior's zone is the profile's, not its own
 * choice), and the account refuses a plan that leaves one behind. Whatever the merge or an
 * answer took for an active Behavior (a row the other copy added or edited in the old zone,
 * a step restored there), it ends in the merged profile zone; its configuration event comes
 * from withBehaviorHistory. Archived Behaviors keep their zone.
 */
function followProfileTimezone(graph: Map<string, AccountSyncEntity>, ...copies: readonly Map<string, AccountSyncEntity>[]): void {
  const zone = (rows: Map<string, AccountSyncEntity>) => field(rows.get("profile:profile")?.value ?? null, "timezone");
  const after = zone(graph);
  if (!after || copies.every((copy) => { const before = zone(copy); return !before || before === after; })) return;
  const changedAt = field(graph.get("profile:profile")?.value ?? null, "updated_at");
  for (const [key, entity] of graph) {
    if (entity.kind !== "behavior" || !isObject(entity.value) || entity.value.active === false || typeof entity.value.timezone !== "string" || entity.value.timezone === after) continue;
    // Rule T1 (docs/DATETIME_STRATEGY.md), as planProfileTimezoneChange: an end or pause
    // start that already happened keeps its moment in the new zone; one still to come
    // keeps its wall-clock time. "Already" is judged at the latest time the rows record
    // (the profile change or the Behavior's history), never a clock.
    const value: Record<string, Json> = { ...entity.value, timezone: after };
    // A row without run columns (a partial snapshot) has no stops to re-express; any other
    // row re-expresses them or the merge stops, so a zone never moves without its stops.
    const stored = entity.value;
    if (RUN_STOP_FIELDS.some((name) => name in stored)) {
      const stamps = [historyStamp(graph, entity.id, [entity.value]), ...(changedAt ? [changedAt] : [])].map((stamp) => Temporal.Instant.from(stamp));
      const now = stamps.reduce((max, stamp) => Temporal.Instant.compare(stamp, max) > 0 ? stamp : max);
      const stops = reexpressPastStops(runFieldsFromStored(entity.value as unknown as Parameters<typeof runFieldsFromStored>[0]), after, now);
      const next: Record<string, string | null> = { end_on: stops.endOn, end_time: stops.endTime, pause_from_on: stops.pauseFromOn, pause_from_time: stops.pauseFromTime };
      for (const [name, stop] of Object.entries(next)) {
        const stored = entity.value[name] ?? null;
        // The stored time keeps its own form when the stop did not move.
        if (name in entity.value && (name.endsWith("_time") ? (stored === null ? null : normalizeTime(String(stored))) : stored) !== stop) value[name] = stop;
      }
    }
    graph.set(key, { ...entity, value });
  }
}

/**
 * B19: both stores hold one time per schedule and start time. The same time added (or
 * moved there) on both sides is one time: the copy the baseline held stays, else the
 * account's, else the lowest id. Occurrences of a dropped copy, and routine references to
 * it (a parent's named times, a follower's selection), move to the kept one. Copies that
 * differ in kind, end or preset are not the same time: their Behaviors are returned for review.
 */
function oneSlotPerStartTime(graph: Map<string, AccountSyncEntity>, baseline: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): string[] {
  const groups = new Map<string, AccountSyncEntity[]>();
  for (const entity of graph.values()) {
    if (entity.kind !== "schedule_slot") continue;
    const owner = field(entity.value, "behavior_schedule_id") ?? `legacy:${field(entity.value, "behavior_id") ?? ""}`;
    const identity = `${owner}\u0000${field(entity.value, "start_time") ?? ""}`;
    groups.set(identity, [...(groups.get(identity) ?? []), entity]);
  }
  const movedTo = new Map<string, string>(), review = new Set<string>();
  const shape = (entity: AccountSyncEntity) => canonical(["kind", "end_time", "preset"].map((name) => (entity.value as Record<string, Json>)[name] ?? null));
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    if (new Set(members.map(shape)).size > 1) {
      for (const member of members) review.add(field(member.value, "behavior_id") ?? "");
      continue;
    }
    const ranked = [...members].sort((left, right) => Number(!baseline.has(entityKey(left))) - Number(!baseline.has(entityKey(right)))
      || Number(!hosted.has(entityKey(left))) - Number(!hosted.has(entityKey(right))) || compareText(left.id, right.id));
    for (const dropped of ranked.slice(1)) { graph.delete(entityKey(dropped)); movedTo.set(dropped.id, ranked[0]!.id); }
  }
  if (movedTo.size) for (const [key, entity] of graph) {
    if (!isObject(entity.value)) continue;
    if (entity.kind === "occurrence") {
      const target = movedTo.get(field(entity.value, "behavior_schedule_slot_id") ?? "");
      if (target) graph.set(key, { ...entity, value: { ...entity.value, behavior_schedule_slot_id: target } });
      continue;
    }
    const routine = entity.kind === "behavior" && isObject(entity.value.routine_schedule ?? null) ? entity.value.routine_schedule as Record<string, Json> : null;
    if (!routine) continue;
    const moved = (id: Json) => typeof id === "string" ? movedTo.get(id) ?? id : id;
    let next: Record<string, Json> | null = null;
    if (Array.isArray(routine.times) && routine.times.some((time) => isObject(time) && movedTo.has(String(time.slotId)))) {
      const seen = new Set<string>();
      next = { ...routine, times: routine.times.map((time) => isObject(time) ? { ...time, slotId: moved(time.slotId ?? null) } : time)
        .filter((time) => !isObject(time) || (seen.has(String(time.slotId)) ? false : (seen.add(String(time.slotId)), true))) };
    } else if (Array.isArray(routine.slotIds) && routine.slotIds.some((id) => movedTo.has(String(id)))) {
      next = { ...routine, slotIds: [...new Set(routine.slotIds.map(moved))] as Json[] };
    }
    if (next) graph.set(key, { ...entity, value: { ...entity.value, routine_schedule: next } });
  }
  return [...review].filter(Boolean).sort(compareText);
}

/**
 * B35, B36: times of one schedule, and schedules of one Behavior, keep unique sort orders.
 * Where two merged rows share a position, a row both copies hold keeps it and the other
 * moves to the next free position; rows already apart never move.
 */
function uniqueSortOrders(graph: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): void {
  const groups = new Map<string, AccountSyncEntity[]>();
  for (const entity of graph.values()) {
    if (!isObject(entity.value) || typeof entity.value.sort_order !== "number") continue;
    const owner = entity.kind === "schedule_slot" ? field(entity.value, "behavior_schedule_id") ?? `legacy:${field(entity.value, "behavior_id") ?? ""}`
      : entity.kind === "schedule" ? field(entity.value, "behavior_id") : null;
    if (owner === null) continue;
    const group = `${entity.kind}\u0000${owner}`;
    groups.set(group, [...(groups.get(group) ?? []), entity]);
  }
  const order = (entity: AccountSyncEntity) => (entity.value as Record<string, number>).sort_order!;
  const shared = (entity: AccountSyncEntity) => local.has(entityKey(entity)) && hosted.has(entityKey(entity));
  for (const members of groups.values()) {
    if (new Set(members.map(order)).size === members.length) continue;
    const ranked = [...members].sort((left, right) => order(left) - order(right) || Number(!shared(left)) - Number(!shared(right)) || compareText(left.id, right.id));
    let previous = -1;
    for (const entity of ranked) {
      const position = Math.max(order(entity), previous + 1);
      if (position !== order(entity)) graph.set(entityKey(entity), { ...entity, value: { ...(entity.value as Record<string, Json>), sort_order: position } });
      previous = position;
    }
  }
}

/**
 * B20: both stores allow one running session per Occurrence. When two devices started
 * one, the session with the greatest id keeps running and each other one stops where the
 * kept one starts (or at once, when the kept one started first), so no tracked time is
 * lost. Upserts run in id order on both stores, so each stop lands before the insert.
 */
function oneRunningSessionPerOccurrence(graph: Map<string, AccountSyncEntity>): void {
  const running = new Map<string, AccountSyncEntity[]>();
  for (const entity of graph.values()) {
    if (entity.kind !== "time_session" || !isObject(entity.value) || entity.value.stopped_at !== null) continue;
    const occurrenceId = field(entity.value, "occurrence_id") ?? "";
    running.set(occurrenceId, [...(running.get(occurrenceId) ?? []), entity]);
  }
  for (const sessions of running.values()) {
    if (sessions.length < 2) continue;
    sessions.sort(compareEntity);
    const keeper = sessions[sessions.length - 1]!, keptStart = field(keeper.value, "started_at")!;
    for (const session of sessions.slice(0, -1)) {
      const start = field(session.value, "started_at")!;
      const stop = Temporal.Instant.compare(Temporal.Instant.from(keptStart), Temporal.Instant.from(start)) > 0 ? keptStart : start;
      const updated = field(session.value, "updated_at");
      graph.set(entityKey(session), { ...session, value: { ...(session.value as Record<string, Json>), stopped_at: stop,
        ...(updated !== null ? { updated_at: Temporal.Instant.compare(Temporal.Instant.from(updated), Temporal.Instant.from(stop)) < 0 ? stop : updated } : {}) } });
    }
  }
}

function isObject(value: Json): value is Record<string, Json> { return Boolean(value) && typeof value === "object" && !Array.isArray(value); }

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

/**
 * B10: keep both branches of an Occurrence's status history and the chosen Occurrence row
 * on both copies. Each branch that ends in another status gets a correction to the chosen
 * status, so the latest event of every branch agrees with the row. The correction's id
 * and times derive from the history itself: the merge reads no clock.
 */
function reconcileBranchedHistory(occurrenceId: string, choice: "local" | "hosted", baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>): void {
  const key = `occurrence:${occurrenceId}`, chosen = (choice === "local" ? local : hosted).get(key)!;
  // The answer decides the status; every other group only one side changed stays (a Note
  // the other side alone added is kept, as in B17).
  const base = baseline.get(key), mine = local.get(key), theirs = hosted.get(key);
  // With no baseline row (both sides added it), each group starts empty: a group only one
  // side set (a Note) stays. Only a row the other side lacks is taken whole.
  const fieldwise = mine && theirs ? mergeFieldGroups(base ?? { ...chosen, value: {} }, mine, theirs, new Map(), choice) : null;
  const row: AccountSyncEntity = fieldwise && isObject(fieldwise.value) && isObject(chosen.value)
    ? { ...chosen, value: { ...fieldwise.value, ...Object.fromEntries(OCCURRENCE_STATUS_FIELDS.map((name) => [name, (chosen.value as Record<string, Json>)[name] ?? null])) } }
    : chosen;
  const status = field(row.value, "status");
  const events = new Map<string, AccountSyncEntity>();
  for (const graph of [baseline, local, hosted]) for (const entity of graph.values()) {
    if (entity.kind === "status_event" && field(entity.value, "occurrence_id") === occurrenceId && !events.has(entityKey(entity))) events.set(entityKey(entity), entity);
  }
  const revised = new Set([...events.values()].map((entity) => field(entity.value, "revises_event_id")).filter((id): id is string => id !== null));
  const leaves = [...events.values()].filter(({ id }) => !revised.has(id)).sort(compareEntity);
  let latest = [...events.values()].flatMap((entity) => ["recorded_at", "created_at"].map((name) => field(entity.value, name)))
    .filter((stamp): stamp is string => stamp !== null).map((stamp) => Temporal.Instant.from(stamp))
    .reduce((max, stamp) => Temporal.Instant.compare(stamp, max) > 0 ? stamp : max, Temporal.Instant.from(field(row.value, "updated_at") ?? "1970-01-01T00:00:00Z"));
  const chosenEffective = field(row.value, status === "completed" ? "completed_at" : "status_marked_at");
  for (const leaf of leaves) {
    if (field(leaf.value, "status") === status) continue;
    latest = latest.add({ microseconds: 1 });
    const at = latest.toString({ fractionalSecondDigits: 6 });
    const id = deterministicUuid(`account-sync-branch:${occurrenceId}:${leaf.id}:${status}`);
    const correction: AccountSyncEntity = { kind: "status_event", id, value: { ...(leaf.value as Record<string, Json>), id,
      revises_event_id: leaf.id, previous_status: field(leaf.value, "status"), status, status_semantics: "explicit_user_correction",
      // The status is the person's answer; the row itself is written by the merge.
      source_capture_method: "system_generated", source_confidence: "high", reason_code: "account_sync_merge",
      recorded_at: at, effective_at: chosenEffective ?? at, created_at: at, updated_at: at } };
    events.set(entityKey(correction), correction);
  }
  for (const graph of [local, hosted]) {
    graph.set(key, row);
    for (const [eventKey, event] of events) graph.set(eventKey, event);
  }
}

/**
 * B18, B27, B28: a Behavior's answer decides its group. Its sub-behaviors (on either side)
 * and the schedules and times of the Behavior and of those sub-behaviors come from the
 * chosen side, which its own store kept consistent, so the answer never leaves a group two
 * levels deep or a follower out of step with the parent times it mirrors. Occurrences of a
 * time that leaves keep their data and lose the time (delete semantics, B6).
 */
function takeChosenGroup(behaviorId: string, winner: Map<string, AccountSyncEntity>, loser: Map<string, AccountSyncEntity>, taken: Set<string>, other: AccountSyncEntity | undefined): void {
  const chosen = winner.get(`behavior:${behaviorId}`);
  const grouping = (entity: AccountSyncEntity | undefined) => entity ? groupValue(entity.value as Record<string, Json>, GROUPING_FIELDS) : null;
  const children = new Set([behaviorId]);
  for (const graph of [winner, loser]) for (const entity of graph.values()) {
    if (entity.kind === "behavior" && field(entity.value, "parent_behavior_id") === behaviorId) children.add(entity.id);
  }
  if (children.size === 1 && grouping(chosen) === grouping(other) && !collidingTimes(behaviorId, winner, loser)) return;
  // A sub-behavior the chosen side has never held (created on the other side) is not the
  // chosen group's to remove: it stays, on its own, with its own times.
  for (const id of [...children]) {
    const own = loser.get(`behavior:${id}`);
    if (id === behaviorId || winner.has(`behavior:${id}`) || !own || !isObject(own.value)) continue;
    children.delete(id);
    loser.set(`behavior:${id}`, { ...own, value: { ...own.value, parent_behavior_id: null, inherit_parent_schedule: false, routine_schedule: null } });
  }
  for (const id of children) taken.add(id);
  const keys = new Set<string>();
  for (const graph of [winner, loser]) for (const [key, entity] of graph) {
    if (entity.kind === "behavior" && children.has(entity.id) && entity.id !== behaviorId) keys.add(key);
    if ((entity.kind === "schedule" || entity.kind === "schedule_slot") && children.has(field(entity.value, "behavior_id") ?? "")) keys.add(key);
  }
  // The group's clean generated Occurrences (Unresolved, no Note, nothing but reminders
  // referring to them) follow the chosen schedules too; any other Occurrence stays on both
  // sides. Reminders of a removed Occurrence leave with it (removeOrphanReminders).
  const referenced = new Set<string>();
  for (const graph of [winner, loser]) for (const entity of graph.values()) {
    const occurrenceId = entity.kind === "occurrence" || entity.kind === "reminder_delivery" ? null : field(entity.value, "occurrence_id");
    if (occurrenceId) referenced.add(occurrenceId);
  }
  const clean = (entity: AccountSyncEntity | undefined) => !entity || (isObject(entity.value) && entity.value.status === "unresolved"
    && (entity.value.note ?? null) === null && entity.value.origin === "scheduled" && !referenced.has(entity.id));
  for (const graph of [winner, loser]) for (const [key, entity] of graph) {
    if (entity.kind === "occurrence" && children.has(field(entity.value, "behavior_id") ?? "") && clean(winner.get(key)) && clean(loser.get(key))) keys.add(key);
  }
  for (const key of [...keys].sort()) {
    const chosenRow = winner.get(key), otherRow = loser.get(key);
    // A step both sides hold takes only its place in the group from the answer; the rest of
    // the row merges by group (a rename or reminder only the other side made stays, and a
    // group both sides changed is that step's own review).
    if (key.startsWith("behavior:") && chosenRow && otherRow && isObject(chosenRow.value) && isObject(otherRow.value)) {
      loser.set(key, { ...otherRow, value: { ...otherRow.value, ...Object.fromEntries(GROUPING_FIELDS.map((name) => [name, (chosenRow.value as Record<string, Json>)[name] ?? null])) } });
    } else replace(loser, key, chosenRow ?? null);
  }
  // An Occurrence both sides keep whose time the answer removed takes its time and lineage
  // from the chosen side, which moved it; its status and Note still merge as usual.
  for (const [key, entity] of [...loser]) {
    if (entity.kind !== "occurrence" || !isObject(entity.value) || !children.has(field(entity.value, "behavior_id") ?? "")) continue;
    const slotId = field(entity.value, "behavior_schedule_slot_id"), chosenRow = winner.get(key);
    if (!slotId || loser.has(`schedule_slot:${slotId}`) || !chosenRow || !isObject(chosenRow.value)) continue;
    const generation = [...OCCURRENCE_GENERATION_FIELDS, "behavior_configuration_event_id"];
    loser.set(key, { ...entity, value: { ...entity.value, ...Object.fromEntries(generation.map((name) => [name, (chosenRow.value as Record<string, Json>)[name] ?? null])) } });
  }
  for (const key of [...keys].sort()) carryParents(loser, winner, key, taken);
}

/** B19: the two sides hold different times of one Behavior at one schedule and start time. */
function collidingTimes(behaviorId: string, winner: Map<string, AccountSyncEntity>, loser: Map<string, AccountSyncEntity>): boolean {
  const seen = new Map<string, string>();
  for (const graph of [winner, loser]) for (const entity of graph.values()) {
    if (entity.kind !== "schedule_slot" || field(entity.value, "behavior_id") !== behaviorId) continue;
    const identity = `${field(entity.value, "behavior_schedule_id") ?? ""}\u0000${field(entity.value, "start_time") ?? ""}`;
    const id = seen.get(identity);
    if (id !== undefined && id !== entity.id) return true;
    seen.set(identity, entity.id);
  }
  return false;
}

/**
 * B27, B28: routine parents whose merged group is out of step: a named time the parent no
 * longer has, a follower naming a time the parent does not name, or an active follower
 * whose own times differ from the parent times it follows. Each side's store keeps its own
 * group consistent, so this only arises from merging two sides' rows one by one.
 */
function unmirroredRoutines(rows: readonly AccountSyncEntity[]): string[] {
  const slots = new Map(rows.filter(({ kind }) => kind === "schedule_slot").map((entity) => [entity.id, entity.value as Record<string, Json>]));
  const time = (slot: Record<string, Json>) => canonical([slot.kind ?? null, slot.preset ?? null, slot.start_time ?? null, slot.end_time ?? null]);
  const routine = (value: Json) => isObject(value) && isObject(value.routine_schedule ?? null) ? value.routine_schedule as Record<string, Json> : null;
  const out = new Set<string>();
  for (const parent of rows) {
    const schedule = parent.kind === "behavior" ? routine(parent.value) : null;
    if (!schedule || schedule.kind !== "parent" || !Array.isArray(schedule.times)) continue;
    const named = schedule.times.map((entry) => isObject(entry) ? String(entry.slotId) : "");
    if (named.some((id) => slots.get(id)?.behavior_id !== parent.id)) { out.add(parent.id); continue; }
    for (const child of rows) {
      const follows = child.kind === "behavior" && field(child.value, "parent_behavior_id") === parent.id ? routine(child.value) : null;
      if (!follows || follows.kind !== "follow" || !Array.isArray(follows.slotIds) || (child.value as Record<string, Json>).active === false) continue;
      const ids = follows.slotIds.map(String);
      const own = [...slots.values()].filter((slot) => slot.behavior_id === child.id).map(time).sort(compareText);
      const mirrored = ids.filter((id) => slots.has(id)).map((id) => time(slots.get(id)!)).sort(compareText);
      if (ids.some((id) => !named.includes(id)) || canonical(own) !== canonical(mirrored)) out.add(parent.id);
    }
  }
  return [...out].sort(compareText);
}

/**
 * Archived parents with an active sub-behavior the merge newly pairs with them: one side
 * archived the parent while the other linked or restored the step. The account refuses an
 * archived Behavior taking sub-behaviors, so the pair is reviewed on the parent.
 */
function archivedParentsWithNewSteps(rows: readonly AccountSyncEntity[], baseline: Map<string, AccountSyncEntity>): string[] {
  const behaviors = new Map(rows.filter(({ kind }) => kind === "behavior").map((entity) => [entity.id, entity.value]));
  const active = (value: Json | undefined) => isObject(value ?? null) && (value as Record<string, Json>).active !== false;
  const out = new Set<string>();
  for (const [id, value] of behaviors) {
    const parentId = field(value, "parent_behavior_id");
    if (!parentId || !active(value) || !behaviors.has(parentId) || active(behaviors.get(parentId))) continue;
    const before = baseline.get(`behavior:${id}`)?.value ?? null, parentBefore = baseline.get(`behavior:${parentId}`)?.value ?? null;
    if (before && field(before, "parent_behavior_id") === parentId && active(before) && parentBefore && !active(parentBefore)) continue;
    out.add(parentId);
  }
  return [...out].sort(compareText);
}

/** Behaviors that have a parent and also lead a group (a routine schedule or a sub-behavior). */
function nestedGroupLeaders(rows: readonly AccountSyncEntity[]): string[] {
  const behaviors = rows.filter(({ kind }) => kind === "behavior");
  const parents = new Set(behaviors.map(({ value }) => field(value, "parent_behavior_id")).filter((id): id is string => id !== null));
  return behaviors.filter(({ id, value }) => field(value, "parent_behavior_id") !== null
    && (parents.has(id) || (isObject(value) && isObject(value.routine_schedule ?? null) && (value.routine_schedule as Record<string, Json>).kind === "parent")))
    .map(({ id }) => id).sort(compareText);
}

/**
 * Fields a Behavior write may change without configuration history (apply_account_sync_plan).
 * The default duration, archive notes and the automatic-archive marker are current Behavior
 * metadata outside the configuration-history vocabulary (docs/DATA_MODEL.md, Tickets 125,
 * 142-143): no store writes an event for them.
 */
const OUTSIDE_CONFIGURATION = ["title", "description", "updated_at", "sub_behavior_sort_order", "default_duration_minutes", "archive_notes", "auto_archived_at"] as const;
/** Legacy columns each store derives from a Behavior's schedules (its first schedule's rule and time). */
const SCHEDULE_MIRRORS = ["recurrence_rule", "scheduled_time"] as const;

/**
 * B11, B14, B16, B17, B18: the account accepts a Behavior's definition or configuration
 * change only with its history event, and both stores describe a Behavior by its current
 * configuration event. Where the merge (or a review answer) leaves a Behavior with a
 * definition or configuration the account does not hold, and no copy brought the event
 * for it, the merge writes that event itself: a system revision from the account's state
 * to the merged one, built by the same snapshot rules the web and the Mac use. Its id and
 * time derive from the rows (no clock), so every device plans the same event.
 */
function withBehaviorHistory(rows: readonly AccountSyncEntity[], hosted: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>): AccountSyncEntity[] {
  const graph = new Map(rows.map((entity) => [entityKey(entity), entity]));
  for (const entity of rows) {
    if (entity.kind !== "behavior" || !isObject(entity.value)) continue;
    // The account's copy, or for a Behavior new to the account, the Mac copy it comes from.
    const reference = hosted.has(entityKey(entity)) ? hosted : local;
    const stored = reference.get(entityKey(entity));
    if (!stored || !isObject(stored.value) || same(stored, entity)) continue;
    const before = stored.value, value: Record<string, Json> = { ...entity.value };
    const broughtRows = (kind: AccountSyncEntityKind) => [...graph.values()].filter((row) => row.kind === kind && field(row.value, "behavior_id") === entity.id && !reference.has(entityKey(row)));
    // A copy's own event covers the change only when it describes the merged row: an answer
    // or a graph rule may have changed the row after the copy wrote its event.
    const broughtDefinition = () => {
      const latest = broughtRows("definition_event").sort((left, right) => compareText(field(left.value, "recorded_at") ?? "", field(right.value, "recorded_at") ?? "") || compareEntity(left, right)).at(-1);
      return latest !== undefined && (field(latest.value, "next_title") ?? null) === (value.title ?? null) && (field(latest.value, "next_description") ?? null) === (value.description ?? null);
    };
    const broughtConfiguration = () => {
      const current = value.current_configuration_event_id ?? null;
      if (!broughtRows("configuration_event").some(({ id }) => id === current)) return false;
      // The copy that wrote the current event describes the Behavior as merged.
      const writer = [local, hosted].find((copy) => copy !== reference && copy.has(`configuration_event:${String(current)}`));
      if (!writer?.has(entityKey(entity))) return true;
      try { return canonical(configurationSnapshotOf(writer, entity.id) as unknown as Json) === canonical(configurationSnapshotOf(graph, entity.id) as unknown as Json); }
      catch { return true; }
    };
    const stamp = historyStamp(graph, entity.id, [before, value]);
    const titleChanged = (before.title ?? null) !== (value.title ?? null), descriptionChanged = (before.description ?? null) !== (value.description ?? null);
    if ((titleChanged || descriptionChanged) && !broughtDefinition()) {
      const id = deterministicUuid(`account-sync-definition:${entity.id}:${canonical(before)}:${canonical(value)}`);
      graph.set(`definition_event:${id}`, { kind: "definition_event", id, value: { id, behavior_id: entity.id,
        previous_title: (before.title ?? null) as Json, next_title: (value.title ?? null) as Json,
        previous_description: (before.description ?? null) as Json, next_description: (value.description ?? null) as Json,
        changed_fields: [...(titleChanged ? ["title"] : []), ...(descriptionChanged ? ["description"] : [])],
        recorded_at: stamp, source: "system", reason: "account_sync_merge", created_at: stamp, updated_at: stamp } });
    }
    const configuration = (row: Record<string, Json>) => canonical(Object.fromEntries(Object.entries(row).filter(([name]) => !(OUTSIDE_CONFIGURATION as readonly string[]).includes(name))));
    if (configuration(before) !== configuration(value) && !broughtConfiguration()) {
      const plan = configurationChange(reference, graph, entity.id, stamp);
      if (plan) {
        const id = deterministicUuid(`account-sync-configuration:${entity.id}:${canonical(plan)}`);
        graph.set(`configuration_event:${id}`, { kind: "configuration_event", id, value: { ...(plan as Record<string, Json>), id, behavior_id: entity.id, created_at: stamp } });
        value.current_configuration_event_id = id;
      } else if (configuration({ ...value, current_configuration_event_id: before.current_configuration_event_id ?? null }) === configuration(before)) {
        // Nothing the account describes changed; the account keeps its current event.
        value.current_configuration_event_id = before.current_configuration_event_id ?? null;
      } else if (sameConfiguration(reference, graph, entity.id)
        && [...graph.values()].some((row) => row.kind === "schedule" && field(row.value, "behavior_id") === entity.id)) {
        // The schedules are the same, so a differing legacy mirror is only derived
        // differently by one store: the account keeps its own. Any other column stays as
        // merged (never dropped); the account's history check decides it.
        for (const name of SCHEDULE_MIRRORS) if (name in before) value[name] = before[name]!;
        if (configuration({ ...value, current_configuration_event_id: before.current_configuration_event_id ?? null }) === configuration(before)) {
          value.current_configuration_event_id = before.current_configuration_event_id ?? null;
        }
      }
    }
    graph.set(entityKey(entity), { ...entity, value });
  }
  return [...graph.values()].sort(compareEntity);
}

/**
 * The account clears an Occurrence's captured lineage whenever an update names one of its
 * schedule columns (clear_occurrence_configuration_lineage), and the sync apply names a
 * column exactly when the plan changes it. It then restores the lineage the plan wrote
 * only when that event is the Behavior's current configuration event (Ticket 402, B2).
 * The plan predicts the same row, so the account's result matches the accepted merge and
 * both copies agree: a moved Occurrence keeps only the current configuration's lineage.
 */
function clearedMovedLineage(rows: readonly AccountSyncEntity[], hosted: Map<string, AccountSyncEntity>): AccountSyncEntity[] {
  const behaviors = new Map(rows.filter(({ kind }) => kind === "behavior").map((entity) => [entity.id, entity]));
  return rows.map((entity) => {
    if (entity.kind !== "occurrence" || !isObject(entity.value)) return entity;
    const stored = hosted.get(entityKey(entity))?.value ?? null;
    const lineage = field(entity.value, "behavior_configuration_event_id");
    if (!isObject(stored) || lineage === null) return entity;
    const value = entity.value;
    if (!["behavior_id", ...OCCURRENCE_GENERATION_FIELDS].some((name) => canonical(stored[name] ?? null) !== canonical(value[name] ?? null))) return entity;
    const current = field(behaviors.get(field(value, "behavior_id") ?? "")?.value ?? null, "current_configuration_event_id");
    return lineage === current ? entity : { ...entity, value: { ...value, behavior_configuration_event_id: null } };
  });
}

/** Both copies describe the same configuration (false when either cannot be described). */
function sameConfiguration(left: Map<string, AccountSyncEntity>, right: Map<string, AccountSyncEntity>, behaviorId: string): boolean {
  try { return canonical(configurationSnapshotOf(left, behaviorId) as unknown as Json) === canonical(configurationSnapshotOf(right, behaviorId) as unknown as Json); }
  catch { return false; }
}

/** A system configuration revision from the account's copy of a Behavior to the merged one, or null. */
function configurationChange(hosted: Map<string, AccountSyncEntity>, merged: Map<string, AccountSyncEntity>, behaviorId: string, recordedAt: string): Json | null {
  try {
    const plan = planBehaviorConfigurationChangeEvent({ previousConfiguration: configurationSnapshotOf(hosted, behaviorId), nextConfiguration: configurationSnapshotOf(merged, behaviorId),
      recordedAt, effectiveAt: recordedAt, source: "system", reasonCode: "account_sync_merge" });
    return plan ? toBehaviorConfigurationEventPlanPayload(plan) : null;
  } catch {
    // A row set too incomplete to describe (no timezone, reminder settings or time kinds)
    // has no configuration history to write; the account's own check then decides.
    return null;
  }
}

function configurationSnapshotOf(rows: Map<string, AccountSyncEntity>, behaviorId: string) {
  const behavior = rows.get(`behavior:${behaviorId}`)!.value as Record<string, Json>;
  if (typeof behavior.timezone !== "string" || typeof behavior.reminder_offset_minutes !== "number") throw new Error("Incomplete Behavior row.");
  const owned = (kind: AccountSyncEntityKind, name: string, id: string) => [...rows.values()].filter((row) => row.kind === kind && field(row.value, name) === id).sort(compareEntity).map(({ value }) => value as Record<string, Json>);
  const record = { ...behavior, schedules: owned("schedule", "behavior_id", behaviorId).map((schedule) => ({ ...schedule, schedule_slots: owned("schedule_slot", "behavior_schedule_id", String(schedule.id)) })) } as unknown as BehaviorGraphRecord;
  return toBehaviorConfigurationSnapshot(record, toStoredBehaviorScheduleGraph(record));
}

/** One microsecond after the latest time the Behavior or its history records. */
function historyStamp(graph: Map<string, AccountSyncEntity>, behaviorId: string, values: readonly Record<string, Json>[]): string {
  const stamps = [...values.map((value) => value.updated_at), ...[...graph.values()]
    .filter((row) => (row.kind === "configuration_event" || row.kind === "definition_event") && field(row.value, "behavior_id") === behaviorId)
    .flatMap((row) => ["recorded_at", "created_at"].map((name) => (row.value as Record<string, Json>)[name]))];
  const latest = stamps.filter((stamp): stamp is string => typeof stamp === "string").map((stamp) => Temporal.Instant.from(stamp))
    .reduce((max, stamp) => Temporal.Instant.compare(stamp, max) > 0 ? stamp : max, Temporal.Instant.from("1970-01-01T00:00:00Z"));
  return latest.add({ microseconds: 1 }).toString({ fractionalSecondDigits: 6 });
}

/** A stable UUID-shaped id from text, for a row the merge itself must add. */
function deterministicUuid(text: string): string {
  const hex = sha256(text);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16)}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function replace(target: Map<string, AccountSyncEntity>, key: string, value: AccountSyncEntity | null) { if (value) target.set(key, value); else target.delete(key); }
// A reviewed winner can reference rows the other side lacks: a configuration event its own
// Behavior edit appended, or a Category the other side deleted. Copy those rows, and their own
// parents, from the winner's side so the winner's graph stays complete. A deleted parent comes
// back (decision 2026-11-21): restoring it is safer than losing the winner's reference.
/**
 * B28: a schedule or time of a Behavior whose group an answer took, or of a follower (whose
 * times mirror its parent's), never comes back as a carried parent; the row that named it
 * loses the reference instead (applyDeleteSemantics).
 */
function keepsGroupTimes(target: Map<string, AccountSyncEntity>, parent: AccountSyncEntity, takenGroups: ReadonlySet<string>): boolean {
  if (parent.kind !== "schedule" && parent.kind !== "schedule_slot") return false;
  const behaviorId = field(parent.value, "behavior_id") ?? "";
  const behavior = target.get(`behavior:${behaviorId}`)?.value ?? null;
  const routine = isObject(behavior) && isObject(behavior.routine_schedule ?? null) ? behavior.routine_schedule as Record<string, Json> : null;
  return takenGroups.has(behaviorId) || routine?.kind === "follow";
}
function carryParents(target: Map<string, AccountSyncEntity>, source: Map<string, AccountSyncEntity>, key: string, takenGroups?: ReadonlySet<string>): void {
  const pending = [key];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const entity = target.get(next);
    if (!entity) continue;
    for (const [fieldName, parentKind] of dependencies(entity)) {
      const parentId = field(entity.value, fieldName);
      const parentKey = parentId ? `${parentKind}:${parentId}` : null;
      if (!parentKey || target.has(parentKey)) continue;
      const parent = source.get(parentKey);
      if (!parent || (takenGroups && keepsGroupTimes(target, parent, takenGroups))) continue;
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

/**
 * Occurrences neither store deletes during synchronization: a resolved status, a Note,
 * tracked time, or status history on an opportunity Occurrence. D39 (B30): the status
 * history of a scheduled, Unresolved Occurrence (a mark and its undo) leaves with it, so
 * it protects nothing here. The rule reads no clock (D39, "Where future is judged").
 */
function protectedOccurrenceIds(...graphs: readonly Map<string, AccountSyncEntity>[]): Set<string> {
  const protectedIds = new Set<string>();
  const origins = new Map<string, string | null>();
  for (const graph of graphs) for (const entity of graph.values()) if (entity.kind === "occurrence") origins.set(entity.id, field(entity.value, "origin"));
  for (const graph of graphs) for (const entity of graph.values()) {
    if (entity.kind === "occurrence") {
      const status = field(entity.value, "status");
      const note = field(entity.value, "note");
      if (status !== "unresolved" || (note !== null && note.trim() !== "")) protectedIds.add(entity.id);
    } else if (entity.kind === "time_session") {
      const occurrenceId = field(entity.value, "occurrence_id");
      if (occurrenceId) protectedIds.add(occurrenceId);
    } else if (entity.kind === "status_event") {
      const occurrenceId = field(entity.value, "occurrence_id");
      if (occurrenceId && origins.get(occurrenceId) !== "scheduled") protectedIds.add(occurrenceId);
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

// Parent references per kind (account-sync.contract.ts `parents`). A label's ID is its occurrence ID;
// a dismissal's ID is its Behavior ID; a move outlives its Occurrence, so only the Behavior is a parent.
const PARENTS = new Map(ACCOUNT_SYNC_ENTITY_KINDS.map((kind) => [kind, accountSyncParents(kind)] as const));
const DEPENDENCIES = new Map(ACCOUNT_SYNC_ENTITY_KINDS.map((kind) => [kind, PARENTS.get(kind)!.map(([field, parent]) => [field, parent] as const)] as const));

function requiredDependency(kind: AccountSyncEntityKind, fieldName: string): boolean {
  return !PARENTS.get(kind)!.some(([field, , optional]) => field === fieldName && optional);
}

function dependencies(entity: AccountSyncEntity): readonly (readonly [string, AccountSyncEntityKind])[] {
  return DEPENDENCIES.get(entity.kind) ?? [];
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
    // The defaults are each field's `default` in account-sync.contract.ts (contract 8: never an
    // opportunity Behavior; 9: standalone; 10: unanswered alongside; 13: no routine schedule).
    value = { ...BEHAVIOR_DEFAULTS(), ...value };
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
    // Contract 8: an Occurrence saved before it was scheduled (account-sync.contract.ts defaults).
    value = { ...OCCURRENCE_DEFAULTS(), ...value };
    validateOccurrenceOrigin(value);
  }
  if (PLACE_LABEL_KINDS.has(entity.kind)) validatePlaceLabelRow(entity.kind, entity.id, value);
  if (entity.kind === "day_note") validateDayNoteRow(entity.id, value);
  if (entity.kind === "period") validatePeriodRow(entity.id, value);
  if (entity.kind === "occurrence_move") validateOccurrenceMoveRow(entity.id, value);
  else if (READ_ONLY_KINDS.has(entity.kind)) validateConnectorRow(entity.kind, entity.id, value);
  return { kind: entity.kind, id: entity.id, value };
}

const BEHAVIOR_DEFAULTS = () => accountSyncFieldDefaults("behavior") as Record<string, Json>;
const OCCURRENCE_DEFAULTS = () => accountSyncFieldDefaults("occurrence") as Record<string, Json>;

function profileTravelHabits(value: Readonly<Record<string, Json | undefined>>) {
  try { return travelHabitsFromSyncValue(value); }
  catch { throw new Error("The synced travel habits are invalid."); }
}

// Exact synced shapes come from account-sync.contract.ts (kinds with exactShape).
const PLACE_LABEL_FIELDS: Readonly<Record<string, readonly string[]>> = Object.fromEntries([...PLACE_LABEL_KINDS].map((kind) => [kind, accountSyncFieldNames(kind)]));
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

const DAY_NOTE_FIELDS = accountSyncFieldNames("day_note");

const CONNECTOR_ROW_FIELDS: Readonly<Record<string, readonly string[]>> = {
  behavior_source_link: accountSyncFieldNames("behavior_source_link"),
  occurrence_source_match: accountSyncFieldNames("occurrence_source_match"),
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

export const OCCURRENCE_MOVE_SYNC_FIELDS = accountSyncFieldNames("occurrence_move");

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

const PERIOD_FIELDS = accountSyncFieldNames("period");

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

/**
 * Occurrences whose status history branches: two events revise the same event (or two
 * root marks) and the merge cannot accept them on its own. Accepted on their own: equal
 * first marks (Ticket 130), a connector and a manual root mark (Tickets 319 and 341), and
 * any branch the hosted account already holds that the local copy adds nothing to (B9):
 * only an accepted merge or review put it there. Every other branch is returned for review
 * (B10, "Corrections and divergent descendants remain blocked": blocked from the automatic
 * merge, answered in the review).
 */
function historyBranches(baseline: Map<string, AccountSyncEntity>, local: Map<string, AccountSyncEntity>, hosted: Map<string, AccountSyncEntity>, firstHostedHydration: boolean, compatibleMarks: ReadonlyMap<string, AccountSyncEntity>): string[] {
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
  const held = (rows: Map<string, AccountSyncEntity>) => {
    const result = new Map<string, Set<string>>();
    for (const row of rows.values()) {
      if (row.kind !== "status_event") continue;
      const predecessor = field(row.value, "revises_event_id") ?? `root:${field(row.value, "occurrence_id") ?? row.id}`;
      if (!result.has(predecessor)) result.set(predecessor, new Set());
      result.get(predecessor)!.add(row.id);
    }
    return result;
  };
  const localHeld = held(local), hostedHeld = held(hosted);
  const hasStatusBaseline = [...baseline.values()].some(({ kind }) => kind === "status_event");
  const branched = new Set<string>();
  for (const predecessor of [...new Set([...left.keys(), ...right.keys()])].sort(compareText)) {
    const localRows = [...new Map((left.get(predecessor) ?? []).map((row) => [row.id, row])).values()];
    const hostedRows = [...new Map((right.get(predecessor) ?? []).map((row) => [row.id, row])).values()];
    const hostedIds = new Set(hostedRows.map(({ id }) => id));
    const status = field(hostedRows[0]?.value ?? null, "status");
    if (firstHostedHydration && !hasStatusBaseline && hostedRows.length > 1 && status !== null
      && hostedRows.every((row) => field(row.value, "status") === status) && localRows.every(({ id }) => hostedIds.has(id))) continue;
    if ([...localRows, ...hostedRows].every((row) => compatibleMarks.has(field(row.value, "occurrence_id") ?? ""))) continue;
    if (predecessor.startsWith("root:") && localRows.every(({ id }) => hostedIds.has(id)) && hostedConnectorAndManualRoots(hostedRows)
      && onlyRoots(predecessor.slice("root:".length), hostedIds, [baseline, local, hosted])) continue;
    const occurrenceId = field((localRows[0] ?? hostedRows[0])!.value, "occurrence_id");
    const hostedAll = hostedHeld.get(predecessor) ?? new Set<string>();
    if ([...(localHeld.get(predecessor) ?? [])].every((id) => hostedAll.has(id))) continue;
    const distinct = new Set([...localRows, ...hostedRows].map(({ id }) => id));
    if (distinct.size < 2) continue;
    if (!occurrenceId) throw new Error("The account snapshot contains branched status history.");
    branched.add(occurrenceId);
  }
  return [...branched].sort(compareText);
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

// ---------------------------------------------------------------------------------------------
// Ticket 410: delta synchronization helpers (docs/plans/2026-12-10-incremental-delta-sync.md
// §3.2, §4.2, §5.6, §8.1). They reuse this file's normalization and canonical JSON, so a delta
// round compares and fingerprints rows exactly as a full round does.

/** One entity key: [kind, id]. Sorted by kind then id in code-point order where a list is sent. */
export type AccountSyncKey = readonly [kind: AccountSyncEntityKind, id: string];

/**
 * The per-row term of the hosted digest and of the device's baseline digest:
 * sha256(canonical({ kind, id, value without updated_at })) over the normalized entity.
 * PostgreSQL computes the same term (cadence_private.account_sync_row_hash); the shared
 * vectors are tests/fixtures/account-sync-row-hash-vectors.json.
 */
export function accountSyncRowHash(entity: AccountSyncEntity): string {
  const normalized = normalize(entity);
  return sha256(canonical({ kind: normalized.kind, id: normalized.id, value: comparableValue(normalized.value) }));
}

/** One row hash per entity, in the snapshot's order. */
export function accountSyncRowHashes(snapshot: AccountSyncSnapshot): string[] {
  return snapshot.entities.map(accountSyncRowHash);
}

/** The resolver's own "unchanged" test on two copies of one key (null: no row), after normalizing both. */
export function accountSyncSame(left: AccountSyncEntity | null, right: AccountSyncEntity | null): boolean {
  return same(left === null ? null : normalize(left), right === null ? null : normalize(right));
}

/** accountSyncFingerprint over exactly these entities: fp(B_W), fp(L_W), fp(H_W) and the merged rows of W. */
export function accountSyncPartialFingerprint(entities: readonly AccountSyncEntity[]): string {
  return fingerprint(prepare({ entities }).values());
}

/** A schedule identity of a scheduled Occurrence (null for any other row), as twin coalescing compares it. */
export function accountSyncOccurrenceScheduleIdentity(entity: AccountSyncEntity): string | null {
  try { return occurrenceScheduleIdentity(normalize(entity)); } catch { return null; }
}

function compareKeys(left: AccountSyncKey, right: AccountSyncKey): number {
  return compareText(left[0], right[0]) || compareText(left[1], right[1]);
}

/** Keys sorted by kind then id (code points), without duplicates. */
export function accountSyncSortedKeys(keys: Iterable<AccountSyncKey>): AccountSyncKey[] {
  const unique = new Map<string, AccountSyncKey>();
  for (const key of keys) unique.set(`${key[0]}:${key[1]}`, [key[0], key[1]]);
  return [...unique.values()].sort(compareKeys);
}

/**
 * The delta apply's idempotency key (§3.2). It covers what the fingerprints miss: a working
 * key with no row in any copy, and the baseline token, which changes after every round.
 */
export function accountSyncDeltaIdempotencyKey(input: Readonly<{ accountLinkId: string; epoch: string; baseCursor: number;
  baselineToken: string; workingKeys: readonly AccountSyncKey[]; baselineFingerprint: string; localFingerprint: string;
  hostedFingerprint: string; mergedFingerprint: string }>): string {
  if (!Number.isSafeInteger(input.baseCursor) || input.baseCursor < 0) throw new Error("The delta base cursor is invalid.");
  for (let index = 1; index < input.workingKeys.length; index++) {
    if (compareKeys(input.workingKeys[index - 1]!, input.workingKeys[index]!) >= 0) throw new Error("The working keys must be sorted and unique.");
  }
  const keys = sha256(canonical(input.workingKeys.map(([kind, id]) => [kind, id]) as Json));
  return sha256(`contract:${ACCOUNT_SYNC_CONTRACT}:delta:${input.accountLinkId}:${input.epoch}:${input.baseCursor}:${input.baselineToken}:${keys}:${input.baselineFingerprint}:${input.localFingerprint}:${input.hostedFingerprint}:${input.mergedFingerprint}`);
}

/** The kinds every working set holds whole (rule R0 of §4.2). */
export const ACCOUNT_SYNC_SPINE_KINDS: readonly AccountSyncEntityKind[] = ["profile", "category", "behavior", "schedule", "schedule_slot",
  "definition_event", "configuration_event", "note_shortcut_state", "place_label_settings", "place_marker", "where_suggestion_dismissal",
  "period", "behavior_source_link", "import_run"];
const SPINE = new Set<AccountSyncEntityKind>(ACCOUNT_SYNC_SPINE_KINDS);

/**
 * §4.2, merge-induced spine changes. A spine row of W whose merged value matches neither
 * the local nor the hosted copy was deleted or changed by the merge itself; rows outside W
 * that reference it may then change too. Called first with `references: []` for
 * `changedSpine`; the runtime then looks up the rows that reference those keys and calls
 * again: `extraSeeds` are those rows outside W. A plan with conflicts writes nothing, so it
 * reports nothing. A row the merge adds (a system history event) has a new id that no row
 * outside W can reference, so it is not reported.
 */
export function accountSyncMergeSpineCheck(input: Readonly<{ plan: AccountSyncPlan; local: AccountSyncSnapshot;
  hosted: AccountSyncSnapshot; workingKeys: readonly AccountSyncKey[]; references: readonly AccountSyncKey[] }>):
  Readonly<{ changedSpine: readonly AccountSyncKey[]; extraSeeds: readonly AccountSyncKey[] }> {
  if (input.plan.conflicts.length) return { changedSpine: [], extraSeeds: [] };
  const index = (entities: readonly AccountSyncEntity[]) => new Map(entities.map((entity) => { const normalized = normalize(entity); return [entityKey(normalized), normalized] as const; }));
  const merged = index(input.plan.mergedEntities), local = index(input.local.entities), hosted = index(input.hosted.entities);
  const working = new Set(input.workingKeys.map(([kind, id]) => `${kind}:${id}`));
  const changedSpine: AccountSyncKey[] = [];
  for (const [kind, id] of input.workingKeys) {
    if (!SPINE.has(kind)) continue;
    const key = `${kind}:${id}`, value = merged.get(key) ?? null;
    if (!same(value, local.get(key) ?? null) && !same(value, hosted.get(key) ?? null)) changedSpine.push([kind, id]);
  }
  return { changedSpine: accountSyncSortedKeys(changedSpine), extraSeeds: accountSyncSortedKeys(input.references.filter(([kind, id]) => !working.has(`${kind}:${id}`))) };
}
