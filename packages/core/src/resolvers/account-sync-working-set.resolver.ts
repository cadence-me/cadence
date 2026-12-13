import type { Json } from "../types/json";
import { accountSyncParents } from "../sync-contract/account-sync.contract";
import {
  ACCOUNT_SYNC_ENTITY_KINDS, ACCOUNT_SYNC_SPINE_KINDS, accountSyncOccurrenceScheduleIdentity, accountSyncSame, accountSyncSortedKeys,
  type AccountSyncEntity, type AccountSyncEntityKind, type AccountSyncKey,
} from "./account-sync.resolver";

/**
 * Ticket 410: the working set W of a delta round (docs/plans/2026-12-10-incremental-delta-sync.md
 * §4.2 and §4.5). W starts from the changed keys and grows by rules R0 to R7 until every row
 * the resolver reads to decide a row of W is in W, so `resolveAccountSync` on the copies
 * restricted to W plans exactly what it plans on whole copies.
 *
 * The function is pure and re-entrant. It never reads a store: it returns the lookups it
 * needs, the runtime answers them from the baseline (B) and local (L) copies, and calls it
 * again with every answer so far. Hosted rows come from the delta (Δ_H) the runtime holds;
 * outside it the hosted copy equals the baseline (invariant I1). Each call recomputes the
 * closure from scratch.
 */

export type { AccountSyncKey };

/** One key as the store holds it, after the runtime composed `local` (§5.7). null: no row. */
export type AccountSyncStoredCopies = Readonly<{ kind: AccountSyncEntityKind; id: string;
  baseline: Json | null; local: Json | null }>;
/** The three copies the planner reads. hosted = Δ_H value if the key is in Δ_H, else baseline. */
export type AccountSyncCopies = AccountSyncStoredCopies & Readonly<{ hosted: Json | null }>;
/** Δ_H: the union of the delta pages, later page wins. null is a tombstone. */
export type AccountSyncHostedChange = Readonly<{ kind: AccountSyncEntityKind; id: string; value: Json | null }>;

export type AccountSyncLookup =
  /** Copies of exactly these keys (parents by id, R1; completion labels and dismissals by id). */
  | Readonly<{ op: "keys"; keys: readonly AccountSyncKey[] }>
  /** Every row of these kinds (R0 definition set, R6 place labels). */
  | Readonly<{ op: "kinds"; kinds: readonly AccountSyncEntityKind[] }>
  /** Rows of `kind` whose top-level text fields equal one of the tuples, in B or in L.
   *  (kind, fields) must be a row of ACCOUNT_SYNC_LOOKUP_FIELDS; core filters further. */
  | Readonly<{ op: "match"; kind: AccountSyncEntityKind; fields: readonly string[]; values: readonly (readonly string[])[] }>;

export type AccountSyncLookupAnswer = Readonly<{ lookup: AccountSyncLookup; rows: readonly AccountSyncStoredCopies[] }>;

export type AccountSyncWorkingSetInput = Readonly<{
  /** Log keys ∪ Δ_H keys (a pending day-note checkpoint makes the round full, §4.2). */
  seeds: readonly AccountSyncKey[];
  hostedChanges: readonly AccountSyncHostedChange[];
  /** A later answer wins per key. */
  answers: readonly AccountSyncLookupAnswer[];
  /** For the 50% rule (§5.5). */
  baselineRowCount: number;
}>;
export type AccountSyncWorkingSetResult =
  | Readonly<{ status: "lookup"; lookups: readonly AccountSyncLookup[] }>
  | Readonly<{ status: "closed"; keys: readonly AccountSyncKey[]; copies: readonly AccountSyncCopies[] }>
  | Readonly<{ status: "full"; reason: "working_set_large" | "unknown_kind" }>;

/** §5.5: a working set above this share of the baseline rows runs a full round instead. */
export const ACCOUNT_SYNC_WORKING_SET_MAX_SHARE = 0.5;

const KINDS = new Set<string>(ACCOUNT_SYNC_ENTITY_KINDS);

/**
 * Ticket 410 part E: the history kinds. Each Behavior's definition and configuration events
 * accumulate with every edit, so R0 leaves them out and R7 brings them in per Behavior
 * (§4.2). The current configuration event of every Behavior still comes in by R1, through
 * the Behavior's `current_configuration_event_id`.
 */
export const ACCOUNT_SYNC_BEHAVIOR_HISTORY_KINDS: readonly AccountSyncEntityKind[] = ["definition_event", "configuration_event"];
/** R0: the definition set, every spine kind except the history kinds. */
export const ACCOUNT_SYNC_WORKING_SET_R0_KINDS: readonly AccountSyncEntityKind[] = ACCOUNT_SYNC_SPINE_KINDS.filter((kind) => !ACCOUNT_SYNC_BEHAVIOR_HISTORY_KINDS.includes(kind));
const PLACE_LABEL_ROW_KINDS: readonly AccountSyncEntityKind[] = ["place_marker", "completion_place_label", "where_suggestion_dismissal"];

/** Reverse references: for each parent kind, the (child kind, field) pairs that name it. `field: "id"` edges are asked by key. */
const REFERENCES = new Map<AccountSyncEntityKind, readonly (readonly [AccountSyncEntityKind, string])[]>();
for (const child of ACCOUNT_SYNC_ENTITY_KINDS) {
  for (const [field, parent] of accountSyncParents(child)) {
    REFERENCES.set(parent, [...(REFERENCES.get(parent) ?? []), [child, field] as const]);
  }
}

const parentEdgeRows = ACCOUNT_SYNC_ENTITY_KINDS.flatMap((kind) => accountSyncParents(kind)
  .filter(([field]) => field !== "id")
  .map(([field]) => ({ kind, fields: [field] as readonly string[], rule: ACCOUNT_SYNC_BEHAVIOR_HISTORY_KINDS.includes(kind) && field === "behavior_id"
    ? "R3 (reverse references), R7 (a Behavior's history)" : "R1 R2 R3 R3b R5 (reverse references)" })));

/**
 * Every `match` lookup the working set asks (§4.5). The store indexes each row on both
 * copies. Rows are unique by (kind, fields); `rule` names the rules that ask it.
 */
export const ACCOUNT_SYNC_LOOKUP_FIELDS: readonly Readonly<{ kind: AccountSyncEntityKind; fields: readonly string[]; rule: string }>[] = [
  ...parentEdgeRows,
  { kind: "occurrence", fields: ["behavior_id", "local_date"], rule: "R2 schedule-identity twins (core compares the schedule identity)" },
  { kind: "mapping", fields: ["local_id"], rule: "R2" },
  { kind: "imported_note", fields: ["target_local_id"], rule: "R2" },
  { kind: "occurrence_move", fields: ["occurrence_id"], rule: "R2, R5 occurrence_moves_chain_position_key" },
  { kind: "occurrence_move", fields: ["revises_move_id"], rule: "R2 move chains, R5 occurrence_moves_revises_key" },
  { kind: "occurrence_move", fields: ["chain_root_id"], rule: "R2 move chains" },
  { kind: "day_note", fields: ["local_date"], rule: "R4, R5 day_notes_user_date_key" },
];

/**
 * R5: every unique index on a synced table and the rule that brings in the rows sharing its
 * key. tests/sql/account-sync-delta-smoke.sql lists the unique indexes from pg_indexes and
 * fails when this list misses one. `identity`: the key holds the row id. `spine`: R0 brings
 * in every row of the kind. `read_only`: the kind is never written by a device (the merge
 * keeps the hosted row), or the key's columns are not synchronized at all.
 */
export const ACCOUNT_SYNC_UNIQUE_KEYS: readonly Readonly<{ index: string; kind: AccountSyncEntityKind; coverage: "identity" | "spine" | "read_only" | "lookup"; rule: string }>[] = [
  { index: "behavior_configuration_events_pkey", kind: "configuration_event", coverage: "identity", rule: "id" },
  { index: "behavior_configuration_events_user_id_behavior_id_id_key", kind: "configuration_event", coverage: "identity", rule: "id" },
  { index: "behavior_configuration_events_user_id_id_key", kind: "configuration_event", coverage: "identity", rule: "id" },
  { index: "behavior_definition_events_pkey", kind: "definition_event", coverage: "identity", rule: "id" },
  { index: "behavior_definition_events_user_id_id_key", kind: "definition_event", coverage: "identity", rule: "id" },
  { index: "behavior_schedule_slots_legacy_behavior_start_time_key", kind: "schedule_slot", coverage: "spine", rule: "R0, R3b" },
  { index: "behavior_schedule_slots_pkey", kind: "schedule_slot", coverage: "identity", rule: "id" },
  { index: "behavior_schedule_slots_schedule_start_time_key", kind: "schedule_slot", coverage: "spine", rule: "R0, R3b" },
  { index: "behavior_schedule_slots_user_id_id_key", kind: "schedule_slot", coverage: "identity", rule: "id" },
  { index: "behavior_schedules_owner_behavior_id_key", kind: "schedule", coverage: "identity", rule: "id" },
  { index: "behavior_schedules_pkey", kind: "schedule", coverage: "identity", rule: "id" },
  { index: "behavior_schedules_user_id_id_key", kind: "schedule", coverage: "identity", rule: "id" },
  { index: "behavior_source_links_one_any_per_source", kind: "behavior_source_link", coverage: "spine", rule: "R0" },
  { index: "behavior_source_links_one_per_behavior", kind: "behavior_source_link", coverage: "spine", rule: "R0" },
  { index: "behavior_source_links_pkey", kind: "behavior_source_link", coverage: "identity", rule: "id" },
  { index: "behavior_source_links_user_id_key", kind: "behavior_source_link", coverage: "identity", rule: "id" },
  { index: "behaviorlog_import_record_map_import_run_id_record_type_ext_key", kind: "mapping", coverage: "lookup", rule: "R5: mapping.import_run_id, then record_type and external_id" },
  { index: "behaviorlog_import_record_mappings_pkey", kind: "mapping", coverage: "identity", rule: "id" },
  { index: "behaviorlog_import_record_mappings_user_id_id_key", kind: "mapping", coverage: "identity", rule: "id" },
  { index: "behaviorlog_import_runs_one_applied_import_per_preview_idx", kind: "import_run", coverage: "spine", rule: "R0" },
  { index: "behaviorlog_import_runs_one_applied_restore_per_preview_idx", kind: "import_run", coverage: "spine", rule: "R0" },
  { index: "behaviorlog_import_runs_pkey", kind: "import_run", coverage: "identity", rule: "id" },
  { index: "behaviorlog_import_runs_user_id_id_key", kind: "import_run", coverage: "identity", rule: "id" },
  { index: "behaviors_pkey", kind: "behavior", coverage: "identity", rule: "id" },
  { index: "behaviors_user_id_id_key", kind: "behavior", coverage: "identity", rule: "id" },
  { index: "categories_owner_normalized_name", kind: "category", coverage: "spine", rule: "R0" },
  { index: "categories_pkey", kind: "category", coverage: "identity", rule: "id" },
  { index: "categories_user_id_id_key", kind: "category", coverage: "identity", rule: "id" },
  { index: "categories_user_id_name_key", kind: "category", coverage: "spine", rule: "R0" },
  { index: "completion_place_labels_pkey", kind: "completion_place_label", coverage: "identity", rule: "id" },
  { index: "day_notes_pkey", kind: "day_note", coverage: "identity", rule: "id" },
  { index: "day_notes_user_date_key", kind: "day_note", coverage: "lookup", rule: "R4: day_note.local_date" },
  { index: "day_notes_user_id_key", kind: "day_note", coverage: "identity", rule: "id" },
  { index: "imported_interventions_import_run_id_external_id_key", kind: "imported_intervention", coverage: "lookup", rule: "R5: imported_intervention.import_run_id, then external_id" },
  { index: "imported_interventions_pkey", kind: "imported_intervention", coverage: "identity", rule: "id" },
  { index: "imported_interventions_user_id_id_key", kind: "imported_intervention", coverage: "identity", rule: "id" },
  { index: "imported_notes_import_run_id_external_id_key", kind: "imported_note", coverage: "lookup", rule: "R5: imported_note.import_run_id, then external_id" },
  { index: "imported_notes_pkey", kind: "imported_note", coverage: "identity", rule: "id" },
  { index: "imported_notes_user_id_id_key", kind: "imported_note", coverage: "identity", rule: "id" },
  { index: "note_shortcut_states_pkey", kind: "note_shortcut_state", coverage: "identity", rule: "id" },
  { index: "occurrence_moves_chain_position_key", kind: "occurrence_move", coverage: "lookup", rule: "R5: occurrence_move.occurrence_id, then chain_position" },
  { index: "occurrence_moves_idempotency_key", kind: "occurrence_move", coverage: "read_only", rule: "client_ref and idempotency_key are not synchronized; the kind is read-only" },
  { index: "occurrence_moves_pkey", kind: "occurrence_move", coverage: "identity", rule: "id" },
  { index: "occurrence_moves_revises_key", kind: "occurrence_move", coverage: "lookup", rule: "R5: occurrence_move.revises_move_id" },
  { index: "occurrence_moves_user_id_id_key", kind: "occurrence_move", coverage: "identity", rule: "id" },
  { index: "occurrence_source_matches_once_per_behavior", kind: "occurrence_source_match", coverage: "read_only", rule: "activity_ref is not synchronized; the kind is read-only" },
  { index: "occurrence_source_matches_one_standing_completion", kind: "occurrence_source_match", coverage: "lookup", rule: "R2: occurrence_source_match.occurrence_id" },
  { index: "occurrence_source_matches_pkey", kind: "occurrence_source_match", coverage: "identity", rule: "id" },
  { index: "occurrence_source_matches_user_id_key", kind: "occurrence_source_match", coverage: "identity", rule: "id" },
  { index: "occurrence_status_events_pkey", kind: "status_event", coverage: "identity", rule: "id" },
  { index: "occurrence_status_events_user_id_id_key", kind: "status_event", coverage: "identity", rule: "id" },
  { index: "occurrence_time_sessions_one_running_per_occurrence_idx", kind: "time_session", coverage: "lookup", rule: "R2: time_session.occurrence_id" },
  { index: "occurrence_time_sessions_pkey", kind: "time_session", coverage: "identity", rule: "id" },
  { index: "occurrences_pkey", kind: "occurrence", coverage: "identity", rule: "id" },
  { index: "occurrences_schedule_identity_key", kind: "occurrence", coverage: "lookup", rule: "R2: occurrence (behavior_id, local_date), then the schedule identity" },
  { index: "occurrences_user_id_id_behavior_id_key", kind: "occurrence", coverage: "identity", rule: "id" },
  { index: "occurrences_user_id_id_key", kind: "occurrence", coverage: "identity", rule: "id" },
  { index: "periods_pkey", kind: "period", coverage: "identity", rule: "id" },
  { index: "periods_user_id_key", kind: "period", coverage: "identity", rule: "id" },
  { index: "place_label_settings_pkey", kind: "place_label_settings", coverage: "spine", rule: "R0 (one row per account)" },
  { index: "place_markers_pkey", kind: "place_marker", coverage: "identity", rule: "id" },
  { index: "profiles_pkey", kind: "profile", coverage: "spine", rule: "R0 (one row per account)" },
  { index: "reminder_deliveries_imported_intervention_id_key", kind: "reminder_delivery", coverage: "lookup", rule: "R5: reminder_delivery.imported_intervention_id" },
  { index: "reminder_deliveries_occurrence_id_channel_scheduled_send_at_key", kind: "reminder_delivery", coverage: "lookup", rule: "R2: reminder_delivery.occurrence_id" },
  { index: "reminder_deliveries_pkey", kind: "reminder_delivery", coverage: "identity", rule: "id" },
  { index: "travel_settings_pkey", kind: "profile", coverage: "spine", rule: "R0 (travel settings are part of the profile row)" },
  { index: "where_suggestion_dismissals_pkey", kind: "where_suggestion_dismissal", coverage: "identity", rule: "id" },
];

type Copies = { kind: AccountSyncEntityKind; id: string; baseline: Json | null; local: Json | null };

const keyText = (kind: string, id: string) => `${kind}:${id}`;
const matchText = (kind: string, fields: readonly string[]) => `${kind}|${fields.join(",")}`;
const isObject = (value: Json | null | undefined): value is Record<string, Json> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: Json | null, field: string): string | null => {
  if (!isObject(value)) return null;
  const candidate = value[field];
  return typeof candidate === "string" ? candidate : null;
};
const clock = (value: string | null) => value === null ? "" : /^\d\d:\d\d$/.test(value) ? `${value}:00` : value.slice(0, 8);

export function accountSyncWorkingSet(input: AccountSyncWorkingSetInput): AccountSyncWorkingSetResult {
  for (const [kind] of input.seeds) if (!KINDS.has(kind)) return { status: "full", reason: "unknown_kind" };
  for (const { kind } of input.hostedChanges) if (!KINDS.has(kind)) return { status: "full", reason: "unknown_kind" };
  for (const answer of input.answers) for (const row of answer.rows) if (!KINDS.has(row.kind)) return { status: "full", reason: "unknown_kind" };
  // No seeds: nothing differs anywhere, so the round reads no rows and plans nothing (§4.2).
  if (!input.seeds.length && !input.hostedChanges.length) return { status: "closed", keys: [], copies: [] };
  const limit = Math.max(0, input.baselineRowCount) * ACCOUNT_SYNC_WORKING_SET_MAX_SHARE;

  // What the answers tell: the stored copies per key, which keys and kinds are fully known,
  // and which match tuples were asked.
  const hosted = new Map<string, AccountSyncHostedChange>();
  for (const change of input.hostedChanges) hosted.set(keyText(change.kind, change.id), change);
  const stored = new Map<string, Copies>();
  const knownKeys = new Set<string>(), knownKinds = new Set<AccountSyncEntityKind>(), knownTuples = new Map<string, Set<string>>();
  for (const { lookup, rows } of input.answers) {
    if (lookup.op === "keys") for (const [kind, id] of lookup.keys) {
      knownKeys.add(keyText(kind, id));
      stored.set(keyText(kind, id), { kind, id, baseline: null, local: null });
    }
    if (lookup.op === "kinds") {
      for (const kind of lookup.kinds) knownKinds.add(kind);
      for (const [key, copies] of stored) if (lookup.kinds.includes(copies.kind)) stored.set(key, { ...copies, baseline: null, local: null });
    }
    if (lookup.op === "match") {
      const known = knownTuples.get(matchText(lookup.kind, lookup.fields)) ?? new Set<string>();
      for (const tuple of lookup.values) known.add(JSON.stringify(tuple));
      knownTuples.set(matchText(lookup.kind, lookup.fields), known);
    }
    for (const row of rows) {
      stored.set(keyText(row.kind, row.id), { kind: row.kind, id: row.id, baseline: row.baseline ?? null, local: row.local ?? null });
      knownKeys.add(keyText(row.kind, row.id));
    }
  }
  const isKnown = (kind: AccountSyncEntityKind, id: string) => knownKinds.has(kind) || knownKeys.has(keyText(kind, id));
  const copiesOf = (kind: AccountSyncEntityKind, id: string): AccountSyncCopies => {
    const key = keyText(kind, id), row = stored.get(key) ?? { kind, id, baseline: null, local: null }, change = hosted.get(key);
    return { kind, id, baseline: row.baseline, local: row.local, hosted: change ? change.value : row.baseline };
  };
  const versions = (copies: AccountSyncCopies): Json[] => [copies.baseline, copies.local, copies.hosted].filter((value): value is Json => value !== null);

  // Rows of a kind in any copy: the stored rows the answers returned and the Δ_H rows.
  const rowsOfKind = new Map<AccountSyncEntityKind, string[]>();
  const candidates = new Set<string>([...stored.keys(), ...hosted.keys()]);
  for (const key of candidates) {
    const kind = (stored.get(key)?.kind ?? hosted.get(key)!.kind);
    rowsOfKind.set(kind, [...(rowsOfKind.get(kind) ?? []), key]);
  }
  const indexes = new Map<string, Map<string, string[]>>();
  /** Keys of `kind` whose `fields` equal `tuple` in any copy, or null when the store has not answered that tuple yet. */
  const matching = (kind: AccountSyncEntityKind, fields: readonly string[], tuple: readonly string[]): string[] | null => {
    const name = matchText(kind, fields);
    if (!knownKinds.has(kind) && !knownTuples.get(name)?.has(JSON.stringify(tuple))) {
      // Not asked yet; Δ_H rows still count, but the store's rows are missing.
      return null;
    }
    let index = indexes.get(name);
    if (!index) {
      index = new Map();
      for (const key of rowsOfKind.get(kind) ?? []) {
        const [entityKind, ...rest] = key.split(":");
        const copies = copiesOf(entityKind as AccountSyncEntityKind, rest.join(":"));
        for (const value of versions(copies)) {
          const values = fields.map((field) => text(value, field));
          if (values.some((item) => item === null)) continue;
          const tupleKey = JSON.stringify(values);
          const keys = index.get(tupleKey) ?? [];
          if (!keys.includes(key)) keys.push(key);
          index.set(tupleKey, keys);
        }
      }
      indexes.set(name, index);
    }
    return index.get(JSON.stringify(tuple)) ?? [];
  };

  const working = new Map<string, AccountSyncKey>();
  const r3 = new Set<string>();
  const queue: string[] = [];
  const pendingKeys = new Map<string, AccountSyncKey>();
  const pendingKinds = new Set<AccountSyncEntityKind>();
  const pendingMatches = new Map<string, { kind: AccountSyncEntityKind; fields: readonly string[]; values: Map<string, readonly string[]> }>();
  const processed = new Set<string>(), processedR3 = new Set<string>();
  const historyAsked = new Set<string>();

  /** viaR3: brought in by R3 from a row it references, so R3 continues from it (not through Behaviors, see R3_STOPS). */
  const add = (kind: AccountSyncEntityKind, id: string, viaR3 = false, root = false) => {
    const key = keyText(kind, id);
    if (!working.has(key)) { working.set(key, [kind, id]); queue.push(key); }
    if ((root || (viaR3 && !R3_STOPS.has(kind))) && !r3.has(key)) { r3.add(key); if (processed.has(key)) queue.push(key); }
  };
  const ask = (kind: AccountSyncEntityKind, fields: readonly string[], tuple: readonly string[], then: (key: string) => void) => {
    const found = matching(kind, fields, tuple);
    // Δ_H rows match in memory whether or not the store answered.
    if (found === null) {
      const name = matchText(kind, fields);
      const pending = pendingMatches.get(name) ?? { kind, fields, values: new Map() };
      pending.values.set(JSON.stringify(tuple), tuple);
      pendingMatches.set(name, pending);
      for (const key of rowsOfKind.get(kind) ?? []) {
        if (!hosted.has(key)) continue;
        const change = hosted.get(key)!;
        if (change.value !== null && fields.every((field, index) => text(change.value, field) === tuple[index])) then(key);
      }
      return;
    }
    for (const key of found) then(key);
  };
  const addKey = (viaR3: boolean) => (key: string) => {
    const at = key.indexOf(":");
    add(key.slice(0, at) as AccountSyncEntityKind, key.slice(at + 1), viaR3);
  };
  /** R7: every definition and configuration event of the Behavior, in any copy. */
  const behaviorHistory = (behaviorId: string) => {
    if (historyAsked.has(behaviorId)) return;
    historyAsked.add(behaviorId);
    for (const kind of ACCOUNT_SYNC_BEHAVIOR_HISTORY_KINDS) ask(kind, ["behavior_id"], [behaviorId], addKey(false));
  };
  /** R7 for every Behavior in any copy that `matches` in one of its versions. */
  const behaviorHistoryWhere = (matches: (value: Json) => boolean) => {
    for (const behaviorKey of rowsOfKind.get("behavior") ?? []) {
      const behaviorId = behaviorKey.slice("behavior:".length);
      if (versions(copiesOf("behavior", behaviorId)).some(matches)) behaviorHistory(behaviorId);
    }
  };

  // R0: every row of the definition set, in every working set.
  for (const kind of ACCOUNT_SYNC_WORKING_SET_R0_KINDS) {
    if (!knownKinds.has(kind)) pendingKinds.add(kind);
    for (const key of rowsOfKind.get(kind) ?? []) addKey(false)(key);
  }
  for (const [kind, id] of input.seeds) add(kind, id);
  for (const change of input.hostedChanges) add(change.kind, change.id);

  while (queue.length) {
    if (working.size > limit) return { status: "full", reason: "working_set_large" };
    const key = queue.shift()!;
    const [kind, id] = working.get(key)!;
    if (!isKnown(kind, id)) { pendingKeys.set(key, [kind, id]); continue; }
    const copies = copiesOf(kind, id), present = versions(copies);
    if (!processed.has(key)) {
      processed.add(key);
      // R1: the parents of every version.
      for (const value of present) for (const [field, parent] of accountSyncParents(kind)) {
        const parentId = field === "id" ? id : text(value, field);
        if (parentId) add(parent, parentId);
      }
      if (kind === "occurrence") occurrenceCluster(id, present);
      if (kind === "occurrence_move") for (const value of present) {
        for (const field of ["revises_move_id", "chain_root_id"]) { const target = text(value, field); if (target) add("occurrence_move", target); }
        const occurrenceId = text(value, "occurrence_id");
        if (occurrenceId) ask("occurrence_move", ["occurrence_id"], [occurrenceId], addKey(false));
        const revises = text(value, "revises_move_id");
        if (revises) ask("occurrence_move", ["revises_move_id"], [revises], addKey(false));
        ask("occurrence_move", ["revises_move_id"], [id], addKey(false));
        ask("occurrence_move", ["chain_root_id"], [id], addKey(false));
      }
      // R3: a row deleted, new or re-parented on one side brings in what references it.
      if (rootOfR3(kind, copies)) add(kind, id, false, true);
      // R3b: a slot new or moved brings in every slot that shares a version's schedule and start time.
      if (kind === "schedule_slot" && slotMoved(copies)) slotNeighbours(key, present);
      // R4: day notes of the same date.
      if (kind === "day_note") for (const value of present) { const date = text(value, "local_date"); if (date) ask("day_note", ["local_date"], [date], addKey(false)); }
      // R5: unique keys that span rows outside the spine and the Occurrence cluster.
      if (kind === "imported_note" || kind === "imported_intervention") for (const value of present) {
        const run = text(value, "import_run_id"), external = text(value, "external_id");
        if (run && external) ask(kind, ["import_run_id"], [run], (match) => { if (sharesField(match, "external_id", external)) addKey(false)(match); });
      }
      if (kind === "mapping") for (const value of present) {
        const run = text(value, "import_run_id"), recordType = text(value, "record_type"), external = text(value, "external_id");
        if (run && recordType && external) ask("mapping", ["import_run_id"], [run], (match) => {
          if (sharesField(match, "record_type", recordType) && sharesField(match, "external_id", external)) addKey(false)(match);
        });
      }
      if (kind === "reminder_delivery") for (const value of present) {
        const intervention = text(value, "imported_intervention_id");
        if (intervention) ask("reminder_delivery", ["imported_intervention_id"], [intervention], addKey(false));
      }
      // R7: a Behavior the Mac changed (the merge may then leave it unlike the account's copy,
      // write its history and stamp it after its latest event), and every active Behavior when
      // the profile's timezone differs (followProfileTimezone moves them to the merged zone, and
      // withBehaviorHistory writes the event). R3b adds the Behaviors whose routine names a
      // time that may be dropped. A Behavior only the account changed merges as the account's
      // copy, so the merge writes no history for it.
      if (kind === "behavior" && macChanged(copies)) behaviorHistory(id);
      if (kind === "profile" && new Set(present.map((value) => text(value, "timezone")).filter((zone) => zone !== null)).size > 1) {
        behaviorHistoryWhere((value) => isObject(value) && value.active !== false);
      }
      // R6: a change to the place label settings brings in every place-label row.
      if (kind === "place_label_settings" && !allSame(copies)) for (const labelKind of PLACE_LABEL_ROW_KINDS) {
        if (!knownKinds.has(labelKind)) pendingKinds.add(labelKind);
        for (const labelKey of rowsOfKind.get(labelKind) ?? []) addKey(false)(labelKey);
      }
    }
    if (r3.has(key) && !processedR3.has(key)) {
      processedR3.add(key);
      for (const [child, field] of REFERENCES.get(kind) ?? []) {
        if (field === "id") add(child, id, true);
        else ask(child, [field], [id], addKey(true));
      }
    }
  }

  if (working.size > limit) return { status: "full", reason: "working_set_large" };
  const lookups: AccountSyncLookup[] = [];
  if (pendingKinds.size) lookups.push({ op: "kinds", kinds: ACCOUNT_SYNC_ENTITY_KINDS.filter((kind) => pendingKinds.has(kind)) });
  if (pendingKeys.size) lookups.push({ op: "keys", keys: accountSyncSortedKeys(pendingKeys.values()) });
  for (const { kind, fields, values } of pendingMatches.values()) {
    lookups.push({ op: "match", kind, fields, values: [...values.values()].sort((left, right) => JSON.stringify(left) < JSON.stringify(right) ? -1 : 1) });
  }
  if (lookups.length) return { status: "lookup", lookups };
  const keys = accountSyncSortedKeys(working.values());
  return { status: "closed", keys, copies: keys.map(([kind, id]) => copiesOf(kind, id)) };

  function occurrenceCluster(occurrenceId: string, present: readonly Json[]): void {
    // R2: every row in any copy that references the Occurrence.
    for (const [child, field] of REFERENCES.get("occurrence") ?? []) {
      if (field === "id") add(child, occurrenceId);
      else ask(child, [field], [occurrenceId], addKey(false));
    }
    ask("occurrence_move", ["occurrence_id"], [occurrenceId], addKey(false));
    ask("mapping", ["local_id"], [occurrenceId], addKey(false));
    ask("imported_note", ["target_local_id"], [occurrenceId], addKey(false));
    // Schedule-identity twins in any copy; each twin brings in its own cluster.
    const identities = new Set(present.map((value) => accountSyncOccurrenceScheduleIdentity({ kind: "occurrence", id: occurrenceId, value })).filter((identity): identity is string => identity !== null));
    if (!identities.size) return;
    for (const value of present) {
      const behaviorId = text(value, "behavior_id"), date = text(value, "local_date");
      if (!behaviorId || !date) continue;
      ask("occurrence", ["behavior_id", "local_date"], [behaviorId, date], (match) => {
        const at = match.indexOf(":"), copies = copiesOf("occurrence", match.slice(at + 1));
        if (versions(copies).some((candidate) => { const identity = accountSyncOccurrenceScheduleIdentity({ kind: "occurrence", id: copies.id, value: candidate }); return identity !== null && identities.has(identity); })) addKey(false)(match);
      });
    }
  }

  function slotNeighbours(own: string, present: readonly Json[]): void {
    const groups = new Set(present.map((value) => `${text(value, "behavior_schedule_id") ?? `legacy:${text(value, "behavior_id") ?? ""}`}\u0000${clock(text(value, "start_time"))}`));
    const members = new Set<string>();
    const visit = (match: string) => {
      const at = match.indexOf(":"), copies = copiesOf("schedule_slot", match.slice(at + 1));
      if (versions(copies).some((value) => groups.has(`${text(value, "behavior_schedule_id") ?? `legacy:${text(value, "behavior_id") ?? ""}`}\u0000${clock(text(value, "start_time"))}`))) members.add(match);
    };
    for (const value of present) {
      const schedule = text(value, "behavior_schedule_id"), behavior = text(value, "behavior_id");
      if (schedule) ask("schedule_slot", ["behavior_schedule_id"], [schedule], visit);
      else if (behavior) ask("schedule_slot", ["behavior_id"], [behavior], visit);
    }
    // D2-1: oneSlotPerStartTime drops a slot only where two share a start, so a slot alone in
    // its group brings in nothing: its own history is not read for a move (a new or re-parented
    // slot is an R3 root anyway). The group is complete once the store answered the asks.
    members.add(own);
    if (members.size <= 1) return;
    for (const member of members) addKey(true)(member);
    // R7: oneSlotPerStartTime repoints a routine that names a dropped time (a parent's named
    // times, a follower's selection), so that Behavior's history may be written.
    const ids = new Set([...members].map((member) => member.slice("schedule_slot:".length)));
    behaviorHistoryWhere((value) => routineSlotIds(value).some((slotId) => ids.has(slotId)));
  }

  function sharesField(match: string, field: string, expected: string): boolean {
    const at = match.indexOf(":"), copies = copiesOf(match.slice(0, at) as AccountSyncEntityKind, match.slice(at + 1));
    return versions(copies).some((value) => text(value, field) === expected);
  }
}

/** The time ids a Behavior's routine names: a parent's `times[].slotId`, a follower's `slotIds`. */
function routineSlotIds(value: Json): string[] {
  if (!isObject(value) || !isObject(value.routine_schedule ?? null)) return [];
  const routine = value.routine_schedule as Record<string, Json>;
  const times = Array.isArray(routine.times) ? routine.times.map((time) => isObject(time) ? time.slotId : null) : [];
  const selected = Array.isArray(routine.slotIds) ? routine.slotIds : [];
  return [...times, ...selected].filter((slotId): slotId is string => typeof slotId === "string");
}

/**
 * R7 (a): the local copy is not the baseline's, under the resolver's own `same`. A baseline
 * Behavior without `routine_schedule` counts as changed too: `upgradeRoutineBaseline` may give
 * it one before the merge, and the merge then no longer sees the local copy as unchanged.
 */
function macChanged(copies: AccountSyncCopies): boolean {
  if (isObject(copies.baseline) && !("routine_schedule" in copies.baseline)) return true;
  try { return !accountSyncSame(entity(copies.kind, copies.id, copies.baseline), entity(copies.kind, copies.id, copies.local)); }
  catch { return true; }
}

function entity(kind: AccountSyncEntityKind, id: string, value: Json | null): AccountSyncEntity | null {
  return value === null ? null : { kind, id, value };
}

function allSame(copies: AccountSyncCopies): boolean {
  const base = entity(copies.kind, copies.id, copies.baseline);
  try { return accountSyncSame(base, entity(copies.kind, copies.id, copies.local)) && accountSyncSame(base, entity(copies.kind, copies.id, copies.hosted)); }
  catch { return false; }
}

/**
 * R3 continues through the rows it brings in (a schedule, its slots, their Occurrences), but
 * not through a Behavior or a category that is itself unchanged: the resolver reads them with
 * the spine, and a category's removal changes no Occurrence. A Behavior that is itself
 * deleted or new is still a root.
 */
const R3_STOPS = new Set<AccountSyncEntityKind>(["behavior", "category"]);

/**
 * The parent fields whose change re-parents a row for R3. A Behavior's own references
 * (category, parent Behavior, current configuration) are read only with the spine, so they
 * do not bring in the Behavior's rows.
 */
const REPARENT_FIELDS: Partial<Record<AccountSyncEntityKind, readonly string[]>> = {
  schedule: ["behavior_id"],
  schedule_slot: ["behavior_id", "behavior_schedule_id"],
  occurrence: ["behavior_id", "behavior_schedule_slot_id", "behavior_configuration_event_id"],
};

function rootOfR3(kind: AccountSyncEntityKind, copies: AccountSyncCopies): boolean {
  if (!REFERENCES.has(kind)) return false;
  const present = [copies.baseline, copies.local, copies.hosted];
  // Deleted on one side, or new since the baseline.
  if (copies.baseline !== null ? present.some((value) => value === null) : present.some((value) => value !== null)) return true;
  const fields = REPARENT_FIELDS[kind] ?? [];
  return fields.some((field) => new Set(present.map((value) => text(value, field))).size > 1);
}

function slotMoved(copies: AccountSyncCopies): boolean {
  if (copies.baseline === null) return true;
  const present = [copies.baseline, copies.local, copies.hosted].filter((value): value is Json => value !== null);
  return new Set(present.map((value) => text(value, "behavior_schedule_id"))).size > 1 || new Set(present.map((value) => clock(text(value, "start_time")))).size > 1;
}
