// The account sync contract: the one source for the entity kinds, their fields and the
// contract number shared by the TypeScript planner, Cadence for Mac (Rust) and the hosted
// registry. TypeScript imports this module; `npm run codegen` writes the Rust row types
// (apps/desktop/src-tauri/src/local_store/sync_contract.generated.rs), one add-only shape file
// per contract (./shapes/contract-<n>.json) and the SQL shape smoke that the Local Supabase
// rehearsal runs against the migrated database (tests/sql/account-sync-contract-shape.generated.sql)
// from it, and `npm run codegen:check` compares it with the hosted migrations, the SQL smokes
// and lib/db/database.types.ts.
//
// To add a synced column to an existing kind:
// 1. Add the field below with `since: <new contract>` and `default: <value an older row reads as>`.
// 2. Raise ACCOUNT_SYNC_CONTRACT to that contract (take the number from `npm run ids:next`).
// 3. Run `npm run codegen`. It writes the generated Rust, the new shapes/contract-<n>.json and
//    the SQL shape smoke, and warns about every hand-written copy that still disagrees, with the registry INSERT to
//    paste into the new hosted migration.
// 4. Write the hosted migration (ALTER TABLE plus that INSERT) and the SQLite migration, then
//    regenerate lib/db/database.types.ts. `npm run codegen:check` (in `npm run verify`) fails
//    until every copy agrees. `npm run local -- rehearse` runs the SQL shape smoke against
//    every migration applied to the local database.
// The migrations, validators and merge rules stay hand-written; this module holds no rules.
// The kind flags drive TypeScript directly. Their Rust copies stay hand-written in
// sync_apply.rs (the history argument, the delete refusal, the UPSERT_REQUIRED reads);
// codegen:check compares them with appendOnly, protectedDelete and upsertKeyCheck. readOnly,
// privateFirstLink and exactShape have no Rust copy.
//
// Language-neutral except where named: `rust` (on a kind or a field) and `serdeDefault` are
// read only by the Rust renderer. The generated Rust is the template for a future Swift
// generator for iOS, which reads the same entries and adds its own attributes beside these.
//
// No runtime imports: scripts load this file on its own.

/** Hosted sync shape this build understands. Raise it with every hosted registry entry; see docs/DESKTOP_DATA_MODEL.md. */
export const ACCOUNT_SYNC_CONTRACT = 15;

/** Wire types. `json` is any JSON value; `string_array` is a hosted text[] column. `rust` on a field overrides the derived Rust type. */
export type AccountSyncFieldType = "string" | "integer" | "boolean" | "json" | "string_array";
export type AccountSyncFieldDefault = null | boolean | number | string | readonly [];

export type AccountSyncFieldSpec = Readonly<{
  name: string;
  type: AccountSyncFieldType;
  /** The hosted column accepts null (Rust `Option<..>` unless `rust` overrides it). */
  nullable?: true;
  /** The contract that added the field; absent means it came with its kind. */
  since?: number;
  /** The value a row saved before the field existed reads as. A field with `since` needs one. */
  default?: AccountSyncFieldDefault;
  /** Rust `#[serde(default)]`, or `#[serde(default = "<fn>")]` returning `default`. */
  serdeDefault?: true | string;
  /** Rust type when the derived one does not fit. */
  rust?: string;
  /** The Mac requires the key in an upsert although it has no `default`. */
  upsertRequired?: true;
  /**
   * The Mac accepts an upsert without the key although it has a `default`. Only the owner relaxes
   * the Mac's upsert check, so the text starts with "Owner decision" and names the ticket.
   */
  upsertMayOmit?: string;
  /** The owner column; sync strips it and every client fills in its own owner. */
  owner?: true;
  /** Stored on both sides but stripped from every synced value. */
  localOnly?: true;
  /** profile only: the hosted `table.column` the key reads. */
  column?: string;
  /** Documentation lines for the generated field, plain text (each renderer adds its comment syntax). */
  doc?: readonly string[];
}>;

export type AccountSyncKindSpec = Readonly<{
  kind: string;
  /** The contract that added the kind. */
  since: number;
  /** Hosted and SQLite table (the same name on both); null for the composite profile. */
  table: string | null;
  /** Rust row struct; null for the composite profile. */
  rust: string | null;
  /** Key in the Mac portability snapshot, and the member inside `graphs` when nested. */
  snapshotKey: string;
  snapshotMember?: string;
  /** Rows are history: a later contract may add rows, never change them. */
  appendOnly?: true;
  /** Only the server writes the kind; a Mac receives it. */
  readOnly?: true;
  /** A sync plan may not delete the row (provenance or delivery history). */
  protectedDelete?: true;
  /** BehaviorLog export cannot carry the kind, so a first link takes the private path. */
  privateFirstLink?: true;
  /** TypeScript refuses a row whose keys differ from `fields` (minus the owner). */
  exactShape?: true;
  /** The Mac refuses an upsert without a key of the generated `UPSERT_REQUIRED` (see upsertRequired in the generator library). */
  upsertKeyCheck?: true;
  /** Documentation lines for the generated row type, plain text (each renderer adds its comment syntax). */
  comment?: readonly string[];
  /** Columns that refer to another synced row. `optional` parents may be null. */
  parents: readonly Readonly<{ field: string; kind: string; optional?: true }>[];
  /** Hosted columns the snapshot leaves out (server-only data). */
  hostedOnly: readonly string[];
  /** In Rust struct order. */
  fields: readonly AccountSyncFieldSpec[];
}>;

/** A contract that changed which rows a reader sees, without a field or a kind. */
export type AccountSyncRowRuleSpec = Readonly<{ contract: number; kind: string; rule: string; registry: "rows" | "row_rules" }>;

export type AccountSyncSchemaSpec = Readonly<{
  contract: number;
  limits: Readonly<{ rows: number; bytes: number }>;
  rowRules: readonly AccountSyncRowRuleSpec[];
  kinds: readonly AccountSyncKindSpec[];
}>;

export const ACCOUNT_SYNC_SCHEMA = {
  contract: ACCOUNT_SYNC_CONTRACT,
  limits: { rows: 100_000, bytes: 64 * 1024 * 1024 },
  rowRules: [
    { contract: 4, kind: "note_shortcut_state", rule: "day_notes", registry: "rows" },
    { contract: 10, kind: "configuration_event", rule: "alongside_history", registry: "row_rules" },
    { contract: 11, kind: "where_suggestion_dismissal", rule: "guess_dismissal_without_labels", registry: "row_rules" },
    // Ticket 405: a reviewed answer may leave both branches of one Occurrence's status history
    // (B10) and a time session may be deleted (B21). Contract 13 readers refuse the first and
    // write reset sessions back, so contract 14 is also the minimum writer.
    { contract: 14, kind: "status_event", rule: "branched_history", registry: "row_rules" },
    // Ticket 410 (D40): incremental account sync. Contract 15 adds no field, kind or fixed row;
    // it is the first contract that reads a cursor, the change rows after it and the delta
    // apply. The rule hides nothing: it only raises the hosted current contract to 15.
    { contract: 15, kind: "profile", rule: "delta_cursor", registry: "row_rules" },
  ],
  kinds: [
    {
      kind: "profile", since: 1, table: null, rust: null, snapshotKey: "profile",
      parents: [],
      hostedOnly: ["travel_settings.created_at", "travel_settings.preparation_changed_at"],
      fields: [
        { name: "timezone", type: "string", column: "profiles.timezone" },
        { name: "travel_enabled", type: "boolean", column: "travel_settings.enabled" },
        { name: "base_location_text", type: "string", nullable: true, column: "travel_settings.base_location_text" },
        { name: "travel_mode", type: "string", nullable: true, column: "travel_settings.mode" },
        { name: "navigation_preference", type: "string", nullable: true, column: "travel_settings.navigation_preference" },
        { name: "routing_consent_at", type: "string", nullable: true, column: "travel_settings.routing_consent_at" },
        { name: "onboarding_completed_at", type: "string", nullable: true, column: "travel_settings.onboarding_completed_at" },
        { name: "updated_at", type: "string", column: "travel_settings.updated_at" },
        { name: "travel_preparation_minutes", type: "integer", nullable: true, since: 2, default: null, column: "travel_settings.preparation_minutes" },
        { name: "travel_arrival_buffer_minutes", type: "integer", nullable: true, since: 2, default: null, column: "travel_settings.arrival_buffer_minutes" },
        { name: "travel_place_modes", type: "json", since: 2, default: [], column: "travel_settings.place_modes" },
        { name: "travel_leave_feedback", type: "json", since: 2, default: [], column: "travel_settings.leave_feedback" },
        { name: "travel_habits_updated_at", type: "string", nullable: true, since: 2, default: null, column: "travel_settings.habits_updated_at" },
      ],
    },
    {
      kind: "category", since: 1, table: "categories", rust: "Category", snapshotKey: "categories",
      parents: [],
      hostedOnly: [],
      fields: [
        { name: "description", type: "string", nullable: true, serdeDefault: true },
        { name: "created_at", type: "string" },
        { name: "id", type: "string" },
        { name: "name", type: "string" },
        { name: "sort_order", type: "integer" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "behavior", since: 1, table: "behaviors", rust: "Behavior", snapshotKey: "graphs", snapshotMember: "behavior",
      protectedDelete: true, upsertKeyCheck: true,
      parents: [{ field: "category_id", kind: "category", optional: true }, { field: "current_configuration_event_id", kind: "configuration_event", optional: true }, { field: "parent_behavior_id", kind: "behavior", optional: true }],
      hostedOnly: [],
      fields: [
        { name: "active", type: "boolean" },
        { name: "alongside", type: "boolean", nullable: true, since: 10, default: null, serdeDefault: true, doc: ["D33 (migration 0029): the person's alongside answer; None is unanswered."] },
        { name: "archive_notes", type: "json", default: [], rust: "Vec<BehaviorArchiveNote>", serdeDefault: true, upsertMayOmit: "Owner decision (Ticket 397, December 10, 2026), not drift: a Behavior upsert may omit this key. The Mac has never required it, and requiring it would refuse writes the Mac accepts today." },
        { name: "archived_at", type: "string", nullable: true },
        { name: "auto_archived_at", type: "string", nullable: true, default: null },
        { name: "browser_reminder_enabled", type: "boolean" },
        { name: "category_id", type: "string", nullable: true },
        { name: "created_at", type: "string" },
        { name: "current_configuration_event_id", type: "string", nullable: true },
        { name: "default_duration_minutes", type: "integer", nullable: true, default: null },
        { name: "description", type: "string", nullable: true },
        { name: "email_reminder_enabled", type: "boolean" },
        { name: "end_on", type: "string", nullable: true, since: 7, default: null },
        { name: "end_time", type: "string", nullable: true, since: 7, default: null },
        { name: "id", type: "string" },
        { name: "is_opportunity", type: "boolean", since: 8, default: false, serdeDefault: true, doc: ["Behaviors of Opportunity: in the opportunity pool; may then have no schedules."] },
        { name: "inherit_parent_schedule", type: "boolean", since: 9, default: false, serdeDefault: true },
        { name: "routine_schedule", type: "json", nullable: true, since: 13, default: null, serdeDefault: true, upsertMayOmit: "Owner decision (Ticket 397, December 10, 2026), not drift: a Behavior upsert may omit this key although contract 13 added it. The Mac has not required it since contract 13 (commit c8aa987c), and requiring it would refuse writes the Mac accepts today." },
        { name: "location_text", type: "string", nullable: true, default: null, serdeDefault: true },
        { name: "parent_behavior_id", type: "string", nullable: true, since: 9, default: null, serdeDefault: true, doc: ["Sub-behaviors (migration 0028): the parent Behavior, one level deep."] },
        { name: "pause_back_on", type: "string", nullable: true, since: 7, default: null },
        { name: "pause_from_on", type: "string", nullable: true, since: 7, default: null },
        { name: "pause_from_time", type: "string", nullable: true, since: 7, default: null },
        { name: "recurrence_rule", type: "json", nullable: true, rust: "Value" },
        { name: "reminder_offset_minutes", type: "integer" },
        { name: "scheduled_time", type: "string", nullable: true },
        { name: "sub_behavior_sort_order", type: "integer", since: 9, default: 0, serdeDefault: true },
        { name: "timezone", type: "string" },
        { name: "title", type: "string" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "where_kind", type: "string", nullable: true, serdeDefault: true, upsertRequired: true },
      ],
    },
    {
      kind: "schedule", since: 1, table: "behavior_schedules", rust: "BehaviorSchedule", snapshotKey: "graphs", snapshotMember: "schedules",
      parents: [{ field: "behavior_id", kind: "behavior" }],
      hostedOnly: [],
      fields: [
        { name: "behavior_id", type: "string" },
        { name: "created_at", type: "string" },
        { name: "id", type: "string" },
        { name: "recurrence_rule", type: "json" },
        { name: "sort_order", type: "integer" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "schedule_slot", since: 1, table: "behavior_schedule_slots", rust: "BehaviorScheduleSlot", snapshotKey: "graphs", snapshotMember: "slots",
      parents: [{ field: "behavior_id", kind: "behavior" }, { field: "behavior_schedule_id", kind: "schedule", optional: true }],
      hostedOnly: [],
      fields: [
        { name: "behavior_id", type: "string" },
        { name: "behavior_schedule_id", type: "string", nullable: true },
        { name: "created_at", type: "string" },
        { name: "end_time", type: "string", nullable: true },
        { name: "id", type: "string" },
        { name: "kind", type: "string" },
        { name: "preset", type: "string", nullable: true },
        { name: "sort_order", type: "integer" },
        { name: "start_time", type: "string" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "definition_event", since: 1, table: "behavior_definition_events", rust: "BehaviorDefinitionEvent", snapshotKey: "definitionEvents",
      appendOnly: true,
      parents: [{ field: "behavior_id", kind: "behavior" }],
      hostedOnly: [],
      fields: [
        { name: "behavior_id", type: "string" },
        { name: "changed_fields", type: "string_array" },
        { name: "created_at", type: "string" },
        { name: "id", type: "string" },
        { name: "next_description", type: "string", nullable: true },
        { name: "next_title", type: "string" },
        { name: "previous_description", type: "string", nullable: true },
        { name: "previous_title", type: "string", nullable: true },
        { name: "reason", type: "string", nullable: true },
        { name: "recorded_at", type: "string" },
        { name: "source", type: "string" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "configuration_event", since: 1, table: "behavior_configuration_events", rust: "BehaviorConfigurationEvent", snapshotKey: "configurationEvents",
      appendOnly: true,
      parents: [{ field: "behavior_id", kind: "behavior" }],
      hostedOnly: [],
      fields: [
        { name: "behavior_id", type: "string" },
        { name: "changed_fields", type: "string_array" },
        { name: "created_at", type: "string" },
        { name: "effective_at", type: "string" },
        { name: "effective_local_date", type: "string" },
        { name: "event_kind", type: "string" },
        { name: "id", type: "string" },
        { name: "next_configuration", type: "json" },
        { name: "previous_configuration", type: "json", nullable: true },
        { name: "reason_code", type: "string" },
        { name: "recorded_at", type: "string" },
        { name: "source", type: "string" },
        { name: "timezone", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "occurrence", since: 1, table: "occurrences", rust: "Occurrence", snapshotKey: "occurrences", upsertKeyCheck: true,
      parents: [{ field: "behavior_id", kind: "behavior" }, { field: "behavior_configuration_event_id", kind: "configuration_event", optional: true }, { field: "behavior_schedule_slot_id", kind: "schedule_slot", optional: true }],
      hostedOnly: ["effective_end_at", "effective_start_at"],
      fields: [
        { name: "added_by", type: "string", nullable: true, since: 8, default: null, serdeDefault: true, doc: ["Behaviors of Opportunity: who added an opportunity row; null for scheduled rows."] },
        { name: "behavior_configuration_event_id", type: "string", nullable: true },
        { name: "behavior_id", type: "string" },
        { name: "behavior_schedule_slot_id", type: "string", nullable: true },
        { name: "completed_at", type: "string", nullable: true },
        { name: "created_at", type: "string" },
        { name: "id", type: "string" },
        { name: "local_date", type: "string" },
        { name: "note", type: "string", nullable: true },
        { name: "origin", type: "string", since: 8, default: "scheduled", serdeDefault: "scheduled_origin", doc: ["`scheduled` (made by generation) or `opportunity` (added to a day)."] },
        { name: "schedule_end_time", type: "string", nullable: true },
        { name: "schedule_kind", type: "string" },
        { name: "schedule_preset", type: "string", nullable: true },
        { name: "schedule_range_identity", type: "integer", nullable: true, localOnly: true },
        { name: "schedule_start_time", type: "string" },
        { name: "scheduled_for", type: "string" },
        { name: "status", type: "string" },
        { name: "status_marked_at", type: "string", nullable: true },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "status_event", since: 1, table: "occurrence_status_events", rust: "OccurrenceStatusEvent", snapshotKey: "statusEvents",
      appendOnly: true,
      parents: [{ field: "behavior_id", kind: "behavior" }, { field: "occurrence_id", kind: "occurrence" }, { field: "revises_event_id", kind: "status_event", optional: true }],
      hostedOnly: [],
      fields: [
        { name: "behavior_id", type: "string" },
        { name: "created_at", type: "string" },
        { name: "effective_at", type: "string", nullable: true },
        { name: "id", type: "string" },
        { name: "local_date", type: "string" },
        { name: "occurrence_id", type: "string" },
        { name: "previous_status", type: "string", nullable: true },
        { name: "reason_code", type: "string", nullable: true },
        { name: "recorded_at", type: "string" },
        { name: "revises_event_id", type: "string", nullable: true },
        { name: "source_capture_method", type: "string" },
        { name: "source_confidence", type: "string" },
        { name: "status", type: "string" },
        { name: "status_semantics", type: "string" },
        { name: "timezone", type: "string" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "time_session", since: 1, table: "occurrence_time_sessions", rust: "OccurrenceTimeSession", snapshotKey: "timeSessions",
      // Ticket 405 (B21): Reset tracked time deletes sessions, and the deletion syncs.
      parents: [{ field: "behavior_id", kind: "behavior" }, { field: "occurrence_id", kind: "occurrence" }],
      hostedOnly: [],
      fields: [
        { name: "behavior_id", type: "string" },
        { name: "created_at", type: "string" },
        { name: "id", type: "string" },
        { name: "occurrence_id", type: "string" },
        { name: "started_at", type: "string" },
        { name: "stopped_at", type: "string", nullable: true },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "import_run", since: 1, table: "behaviorlog_import_runs", rust: "BehaviorLogImportRun", snapshotKey: "importRuns",
      protectedDelete: true,
      parents: [{ field: "accepted_preview_run_id", kind: "import_run", optional: true }],
      hostedOnly: [],
      fields: [
        { name: "accepted_preview_fingerprint", type: "string", nullable: true },
        { name: "accepted_preview_run_id", type: "string", nullable: true },
        { name: "bundle_fingerprint", type: "string", nullable: true },
        { name: "bundle_format", type: "string" },
        { name: "completed_at", type: "string", nullable: true },
        { name: "created_at", type: "string" },
        { name: "dry_run_summary", type: "json" },
        { name: "failure_message", type: "string", nullable: true },
        { name: "id", type: "string" },
        { name: "import_mode", type: "string" },
        { name: "manifest_sha256", type: "string", nullable: true },
        { name: "privacy_redaction_level", type: "string", nullable: true },
        { name: "producer_name", type: "string", nullable: true },
        { name: "producer_version", type: "string", nullable: true },
        { name: "schema_version", type: "string", nullable: true },
        { name: "started_at", type: "string" },
        { name: "status", type: "string" },
        { name: "subject_id_strategy", type: "string", nullable: true },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "mapping", since: 1, table: "behaviorlog_import_record_mappings", rust: "BehaviorLogImportRecordMapping", snapshotKey: "mappings",
      appendOnly: true,
      parents: [{ field: "import_run_id", kind: "import_run" }],
      hostedOnly: [],
      fields: [
        { name: "created_at", type: "string" },
        { name: "external_id", type: "string" },
        { name: "id", type: "string" },
        { name: "import_run_id", type: "string" },
        { name: "local_id", type: "string" },
        { name: "record_type", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "imported_note", since: 1, table: "imported_notes", rust: "ImportedNote", snapshotKey: "importedNotes",
      protectedDelete: true,
      parents: [{ field: "import_run_id", kind: "import_run" }],
      hostedOnly: [],
      fields: [
        { name: "body_markdown", type: "string" },
        { name: "created_at", type: "string" },
        { name: "external_id", type: "string" },
        { name: "id", type: "string" },
        { name: "import_run_id", type: "string" },
        { name: "imported_created_at", type: "string" },
        { name: "imported_updated_at", type: "string", nullable: true },
        { name: "metadata", type: "json" },
        { name: "note_role", type: "string" },
        { name: "sensitivity", type: "string", nullable: true },
        { name: "source_capture_method", type: "string" },
        { name: "source_confidence", type: "string" },
        { name: "source_original_id", type: "string", nullable: true },
        { name: "target_external_id", type: "string" },
        { name: "target_local_id", type: "string", nullable: true },
        { name: "target_type", type: "string" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "imported_intervention", since: 1, table: "imported_interventions", rust: "ImportedIntervention", snapshotKey: "importedInterventions",
      protectedDelete: true,
      parents: [{ field: "import_run_id", kind: "import_run" }, { field: "behavior_id", kind: "behavior", optional: true }, { field: "occurrence_id", kind: "occurrence", optional: true }],
      hostedOnly: [],
      fields: [
        { name: "behavior_external_id", type: "string" },
        { name: "behavior_id", type: "string", nullable: true },
        { name: "channel", type: "string" },
        { name: "created_at", type: "string" },
        { name: "delivery_status", type: "string" },
        { name: "external_id", type: "string" },
        { name: "failure_reason", type: "string", nullable: true },
        { name: "id", type: "string" },
        { name: "import_run_id", type: "string" },
        { name: "intervention_type", type: "string", nullable: true },
        { name: "metadata", type: "json" },
        { name: "occurrence_external_id", type: "string" },
        { name: "occurrence_id", type: "string", nullable: true },
        { name: "redacted_sensitivity_indicators", type: "json" },
        { name: "scheduled_send_at", type: "string" },
        { name: "sent_at", type: "string", nullable: true },
        { name: "source_capture_method", type: "string" },
        { name: "source_confidence", type: "string" },
        { name: "source_original_id", type: "string", nullable: true },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "reminder_delivery", since: 1, table: "reminder_deliveries", rust: "ReminderDelivery", snapshotKey: "reminderDeliveries",
      protectedDelete: true,
      parents: [{ field: "occurrence_id", kind: "occurrence" }, { field: "import_run_id", kind: "import_run", optional: true }, { field: "imported_intervention_id", kind: "imported_intervention", optional: true }],
      hostedOnly: [],
      fields: [
        { name: "channel", type: "string" },
        { name: "created_at", type: "string" },
        { name: "error", type: "string", nullable: true },
        { name: "id", type: "string" },
        { name: "import_run_id", type: "string", nullable: true },
        { name: "imported_intervention_id", type: "string", nullable: true },
        { name: "occurrence_id", type: "string" },
        { name: "processing_started_at", type: "string", nullable: true },
        { name: "scheduled_send_at", type: "string" },
        { name: "sent_at", type: "string", nullable: true },
        { name: "status", type: "string" },
        { name: "updated_at", type: "string" },
        { name: "user_id", type: "string", owner: true },
      ],
    },
    {
      kind: "note_shortcut_state", since: 1, table: "note_shortcut_states", rust: "NoteShortcutState", snapshotKey: "noteShortcutStates",
      parents: [{ field: "behavior_id", kind: "behavior", optional: true }],
      hostedOnly: [],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "behavior_id", type: "string", nullable: true },
        { name: "enabled", type: "boolean" },
        { name: "entries", type: "json", rust: "Vec<NoteShortcut>" },
        { name: "excluded_occurrence_ids", type: "json", rust: "Vec<String>" },
        { name: "revision", type: "integer" },
        { name: "updated_at", type: "string" },
      ],
    },
    {
      kind: "place_label_settings", since: 2, table: "place_label_settings", rust: "PlaceLabelSettings", snapshotKey: "placeLabelSettings",
      privateFirstLink: true, exactShape: true,
      comment: ["Ticket 216: completion place labels. Positions are integer microdegrees."],
      parents: [],
      hostedOnly: [],
      fields: [
        { name: "user_id", type: "string", owner: true },
        { name: "id", type: "string" },
        { name: "enabled", type: "boolean" },
        { name: "retention", type: "string" },
        { name: "enabled_at", type: "string", nullable: true },
        { name: "marker_prompt_dismissed_at", type: "string", nullable: true },
        { name: "updated_at", type: "string" },
      ],
    },
    {
      kind: "place_marker", since: 2, table: "place_markers", rust: "PlaceMarker", snapshotKey: "placeMarkers",
      privateFirstLink: true, exactShape: true,
      parents: [],
      hostedOnly: [],
      fields: [
        { name: "user_id", type: "string", owner: true },
        { name: "id", type: "string" },
        { name: "place_key", type: "string" },
        { name: "latitude_e6", type: "integer" },
        { name: "longitude_e6", type: "integer" },
        { name: "accuracy_meters", type: "integer" },
        { name: "rule_version", type: "string" },
        { name: "recorded_at", type: "string" },
      ],
    },
    {
      kind: "completion_place_label", since: 2, table: "completion_place_labels", rust: "CompletionPlaceLabel", snapshotKey: "completionPlaceLabels",
      privateFirstLink: true, exactShape: true,
      parents: [{ field: "id", kind: "occurrence" }, { field: "behavior_id", kind: "behavior" }],
      hostedOnly: [],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "behavior_id", type: "string" },
        { name: "local_date", type: "string" },
        { name: "label", type: "string" },
        { name: "rule_version", type: "string" },
        { name: "recorded_at", type: "string" },
      ],
    },
    {
      kind: "where_suggestion_dismissal", since: 2, table: "where_suggestion_dismissals", rust: "WhereSuggestionDismissal", snapshotKey: "whereSuggestionDismissals",
      privateFirstLink: true, exactShape: true,
      parents: [{ field: "id", kind: "behavior" }],
      hostedOnly: [],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "suggestion", type: "string" },
        { name: "rule_version", type: "string" },
        { name: "dismissed_at", type: "string" },
      ],
    },
    {
      kind: "day_note", since: 3, table: "day_notes", rust: "DayNote", snapshotKey: "dayNotes",
      privateFirstLink: true, exactShape: true,
      comment: ["Ticket 292: one note per calendar date; never attached to an Occurrence."],
      parents: [],
      hostedOnly: [],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "local_date", type: "string" },
        { name: "note", type: "string", nullable: true },
        { name: "revision", type: "integer" },
        { name: "created_at", type: "string" },
        { name: "updated_at", type: "string" },
      ],
    },
    {
      kind: "behavior_source_link", since: 5, table: "behavior_source_links", rust: "BehaviorSourceLink", snapshotKey: "sourceLinks",
      readOnly: true, exactShape: true,
      comment: ["Ticket 320: a read-only copy of a hosted source link. Account sync is its only writer."],
      parents: [{ field: "behavior_id", kind: "behavior" }],
      hostedOnly: ["account_digest", "selector_keys"],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "behavior_id", type: "string" },
        { name: "source", type: "string" },
        { name: "selector_kind", type: "string" },
        { name: "enabled", type: "boolean" },
        { name: "created_at", type: "string" },
        { name: "updated_at", type: "string" },
      ],
    },
    {
      kind: "occurrence_source_match", since: 5, table: "occurrence_source_matches", rust: "OccurrenceSourceMatch", snapshotKey: "sourceMatches",
      readOnly: true, exactShape: true,
      comment: ["Ticket 320: a read-only copy of a hosted source match: one recorded workout's", "times on one Occurrence. Account sync is its only writer."],
      parents: [{ field: "behavior_id", kind: "behavior" }, { field: "occurrence_id", kind: "occurrence" }],
      hostedOnly: ["activity_ref", "activity_revision", "applied_event_id", "link_id", "reverted_event_id", "scheduled_end_at", "scheduled_start_at"],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "occurrence_id", type: "string" },
        { name: "behavior_id", type: "string" },
        { name: "source", type: "string" },
        { name: "activity_start_at", type: "string" },
        { name: "activity_end_at", type: "string" },
        { name: "role", type: "string" },
        { name: "state", type: "string" },
        { name: "created_at", type: "string" },
        { name: "updated_at", type: "string" },
      ],
    },
    {
      kind: "occurrence_move", since: 6, table: "occurrence_moves", rust: "OccurrenceMove", snapshotKey: "occurrenceMoves",
      readOnly: true, exactShape: true,
      comment: ["Advisor Phase 2B: a read-only copy of a hosted per-day move or undo record. Account", "sync is its only writer. Effective time is derived from these in TypeScript with the", "shared core helper and never stored on the Occurrence."],
      parents: [{ field: "behavior_id", kind: "behavior" }],
      hostedOnly: ["client_ref", "idempotency_key", "proposal_id", "request_hash"],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "occurrence_id", type: "string" },
        { name: "behavior_id", type: "string" },
        { name: "local_date", type: "string" },
        { name: "weekday", type: "integer" },
        { name: "timezone", type: "string" },
        { name: "kind", type: "string" },
        { name: "from_start_at", type: "string" },
        { name: "from_end_at", type: "string" },
        { name: "from_planned", type: "boolean" },
        { name: "to_start_at", type: "string" },
        { name: "to_end_at", type: "string" },
        { name: "to_planned", type: "boolean" },
        { name: "duration_source", type: "string" },
        { name: "revises_move_id", type: "string", nullable: true },
        { name: "chain_root_id", type: "string" },
        { name: "chain_position", type: "integer" },
        { name: "reason", type: "string", nullable: true },
        { name: "source", type: "string" },
        { name: "created_at", type: "string" },
      ],
    },
    {
      kind: "period", since: 12, table: "periods", rust: "Period", snapshotKey: "periods",
      privateFirstLink: true, exactShape: true,
      comment: ["Ticket 374 (D35): a labeled range of local dates for the whole account."],
      parents: [],
      hostedOnly: [],
      fields: [
        { name: "id", type: "string" },
        { name: "user_id", type: "string", owner: true },
        { name: "label", type: "string" },
        { name: "start_on", type: "string" },
        { name: "end_on", type: "string", nullable: true },
        { name: "note", type: "string", nullable: true },
        { name: "revision", type: "integer" },
        { name: "created_at", type: "string" },
        { name: "updated_at", type: "string" },
      ],
    },
  ],
} as const satisfies AccountSyncSchemaSpec;

// Derived views for TypeScript consumers. They read the schema above and hold no data of their own.
type AccountSyncKindEntry = (typeof ACCOUNT_SYNC_SCHEMA.kinds)[number];
export type AccountSyncKindName = AccountSyncKindEntry["kind"];
/** The portability snapshot key of one kind, as a literal type. */
export type AccountSyncSnapshotKey<K extends AccountSyncKindName> = Extract<AccountSyncKindEntry, { kind: K }>["snapshotKey"];
type AccountSyncKindFlag = "appendOnly" | "readOnly" | "protectedDelete" | "privateFirstLink" | "exactShape";

const KIND_SPECS: readonly AccountSyncKindSpec[] = ACCOUNT_SYNC_SCHEMA.kinds;
const specOf = (kind: AccountSyncKindName): AccountSyncKindSpec => KIND_SPECS.find((entry) => entry.kind === kind)!;

/** Every kind, in contract order (the Rust enum and the hosted lists use the same order). */
export const ACCOUNT_SYNC_KIND_NAMES = KIND_SPECS.map((entry) => entry.kind) as readonly AccountSyncKindName[];

/** The kinds that carry a flag, in contract order. */
export function accountSyncKindsWith(flag: AccountSyncKindFlag): AccountSyncKindName[] {
  return KIND_SPECS.filter((entry) => entry[flag] === true).map((entry) => entry.kind as AccountSyncKindName);
}

/** Keys of a synced value of the kind: every field but the owner and local-only columns. */
export function accountSyncFieldNames(kind: AccountSyncKindName): readonly string[] {
  return specOf(kind).fields.filter((field) => !field.owner && !field.localOnly).map((field) => field.name);
}

/** What a row saved before each later field reads as, in field order. Each call returns new arrays. */
export function accountSyncFieldDefaults(kind: AccountSyncKindName): Record<string, null | boolean | number | string | unknown[]> {
  return Object.fromEntries(specOf(kind).fields.flatMap((field) => {
    if (field.default === undefined) return [];
    const value: null | boolean | number | string | unknown[] = Array.isArray(field.default) ? [...field.default] : field.default as null | boolean | number | string;
    return [[field.name, value]];
  }));
}

/** Parent references of the kind as [field, parent kind, optional]. */
export function accountSyncParents(kind: AccountSyncKindName): readonly (readonly [string, AccountSyncKindName, boolean])[] {
  return specOf(kind).parents.map((parent) => [parent.field, parent.kind as AccountSyncKindName, parent.optional === true] as const);
}

/** The portability snapshot key of the kind. */
export function accountSyncSnapshotKey<K extends AccountSyncKindName>(kind: K): AccountSyncSnapshotKey<K> {
  return specOf(kind).snapshotKey as AccountSyncSnapshotKey<K>;
}
