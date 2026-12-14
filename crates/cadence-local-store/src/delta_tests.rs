//! Ticket 410 part B: SQLite migration 0035 (the baseline rows and the local change log) and
//! the delta store commands, against real database files. The rules are in
//! `docs/plans/2026-12-10-incremental-delta-sync.md` §5 and `docs/DESKTOP_DATA_MODEL.md`,
//! "Incremental account sync".

use crate::rows::StoredRow;
use crate::rows::*;
use crate::sync_apply::{self, AccountSyncEntityKind};
use crate::{db, delta, execute, import, invoke_json, Request};
use import::RowFilter;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};

const TOKEN: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const STALE: &str = "Account synchronization started from a stale baseline.";
const INVALID: &str = "Account synchronization result is invalid.";
const NOW: &str = "2026-12-01T00:00:00Z";
/// The Behavior every generated row with a `behavior_id` points at, so `graphs` holds them.
const BEHAVIOR: &str = "behaviors-1";

/// Every synced table and the kind its triggers log (design §5.1, "Table to kind").
const TABLES: &[(&str, &str)] = &[
    ("profiles", "profile"),
    ("travel_settings", "profile"),
    ("categories", "category"),
    ("behaviors", "behavior"),
    ("behavior_schedules", "schedule"),
    ("behavior_schedule_slots", "schedule_slot"),
    ("behavior_definition_events", "definition_event"),
    ("behavior_configuration_events", "configuration_event"),
    ("occurrences", "occurrence"),
    ("occurrence_status_events", "status_event"),
    ("occurrence_time_sessions", "time_session"),
    ("behaviorlog_import_runs", "import_run"),
    ("behaviorlog_import_record_mappings", "mapping"),
    ("imported_notes", "imported_note"),
    ("imported_interventions", "imported_intervention"),
    ("reminder_deliveries", "reminder_delivery"),
    ("note_shortcut_states", "note_shortcut_state"),
    ("place_label_settings", "place_label_settings"),
    ("place_markers", "place_marker"),
    ("completion_place_labels", "completion_place_label"),
    ("where_suggestion_dismissals", "where_suggestion_dismissal"),
    ("day_notes", "day_note"),
    ("periods", "period"),
    ("behavior_source_links", "behavior_source_link"),
    ("occurrence_source_matches", "occurrence_source_match"),
    ("occurrence_moves", "occurrence_move"),
];

static SEQUENCE: AtomicU32 = AtomicU32::new(0);

fn database(label: &str) -> PathBuf {
    let directory = std::env::temp_dir().join(format!(
        "cadence-delta-{label}-{}-{}",
        std::process::id(),
        SEQUENCE.fetch_add(1, Ordering::Relaxed)
    ));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    directory.join("cadence.sqlite3")
}

fn remove(path: &Path) {
    let _ = std::fs::remove_dir_all(path.parent().unwrap());
}

fn store(label: &str) -> (PathBuf, Connection, String) {
    let path = database(label);
    let db = db::open(&path).unwrap();
    let profile = db::profile(&db).unwrap().id;
    (path, db, profile)
}

fn kind(name: &str) -> AccountSyncEntityKind {
    serde_json::from_value(json!(name)).unwrap()
}

fn count(db: &Connection, sql: &str) -> i64 {
    db.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn link(db: &Connection, profile: &str) {
    db.execute(
        "INSERT INTO account_link_metadata(local_profile_id,hosted_user_id,email,authenticated_at) VALUES(?1,'hosted-one',NULL,?2)",
        params![profile, NOW],
    )
    .unwrap();
}

/// A saved baseline as today's full round leaves it (contract 14: no rows, no cursor).
fn legacy_baseline(db: &Connection, profile: &str) {
    db.execute(
        "INSERT INTO account_sync_baselines(local_profile_id,hosted_user_id,choice,idempotency_key,local_fingerprint,hosted_fingerprint,baseline_fingerprint,baseline_json,backup_path,completed_at) VALUES(?1,'hosted-one','import',?2,?2,?2,?2,'{\"entities\":[]}',NULL,?3)",
        params![profile, TOKEN, NOW],
    )
    .unwrap();
}

/// The distinct `(kind, entity_id)` keys of the log.
fn logged(db: &Connection) -> BTreeSet<(String, String)> {
    let mut statement = db.prepare("SELECT DISTINCT kind,entity_id FROM sync_local_changes").unwrap();
    let keys = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<BTreeSet<(String, String)>>>()
        .unwrap();
    keys
}

fn key(kind: &str, id: &str) -> (String, String) {
    (kind.to_owned(), id.to_owned())
}

fn native(db: &mut Connection, command: &str, args: Value) -> Value {
    invoke_json(db, &format!(r#"{{"nativeCommand":"{command}","args":{args}}}"#))
}

fn ok(answer: Value) -> Value {
    assert!(answer.get("error").is_none(), "unexpected error: {answer}");
    answer["result"].clone()
}

/// `auth_account_sync_context.baselineJson`.
fn saved_baseline(db: &Connection) -> String {
    let context = serde_json::to_value(crate::account::account_sync_context(db).unwrap().unwrap()).unwrap();
    context["baselineJson"].as_str().unwrap().to_owned()
}

fn hash(digit: char) -> String {
    digit.to_string().repeat(64)
}

// ---- Generated rows ------------------------------------------------------------------------

fn json_columns(table: &str) -> &'static [&'static str] {
    match table {
        "profiles" => Profile::JSON_COLUMNS,
        "travel_settings" => TravelSettings::JSON_COLUMNS,
        "categories" => Category::JSON_COLUMNS,
        "behaviors" => Behavior::JSON_COLUMNS,
        "behavior_schedules" => BehaviorSchedule::JSON_COLUMNS,
        "behavior_schedule_slots" => BehaviorScheduleSlot::JSON_COLUMNS,
        "behavior_definition_events" => BehaviorDefinitionEvent::JSON_COLUMNS,
        "behavior_configuration_events" => BehaviorConfigurationEvent::JSON_COLUMNS,
        "occurrences" => Occurrence::JSON_COLUMNS,
        "occurrence_status_events" => OccurrenceStatusEvent::JSON_COLUMNS,
        "occurrence_time_sessions" => OccurrenceTimeSession::JSON_COLUMNS,
        "behaviorlog_import_runs" => BehaviorLogImportRun::JSON_COLUMNS,
        "behaviorlog_import_record_mappings" => BehaviorLogImportRecordMapping::JSON_COLUMNS,
        "imported_notes" => ImportedNote::JSON_COLUMNS,
        "imported_interventions" => ImportedIntervention::JSON_COLUMNS,
        "reminder_deliveries" => ReminderDelivery::JSON_COLUMNS,
        "note_shortcut_states" => NoteShortcutState::JSON_COLUMNS,
        "place_label_settings" => PlaceLabelSettings::JSON_COLUMNS,
        "place_markers" => PlaceMarker::JSON_COLUMNS,
        "completion_place_labels" => CompletionPlaceLabel::JSON_COLUMNS,
        "where_suggestion_dismissals" => WhereSuggestionDismissal::JSON_COLUMNS,
        "day_notes" => DayNote::JSON_COLUMNS,
        "periods" => Period::JSON_COLUMNS,
        "behavior_source_links" => BehaviorSourceLink::JSON_COLUMNS,
        "occurrence_source_matches" => OccurrenceSourceMatch::JSON_COLUMNS,
        "occurrence_moves" => OccurrenceMove::JSON_COLUMNS,
        other => panic!("unknown table {other}"),
    }
}

/// `(name, declared type, not null, has default)` of each column.
fn columns(db: &Connection, table: &str) -> Vec<(String, String, bool, bool)> {
    let mut statement = db.prepare(&format!("SELECT name,type,\"notnull\",dflt_value IS NOT NULL FROM pragma_table_info('{table}')")).unwrap();
    let columns = statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    columns
}

/// Generated rows ignore CHECK constraints and foreign keys: these tests are about which key a
/// row logs and which rows a read returns, not about a row's meaning.
fn permissive(db: &Connection) {
    db.execute_batch("PRAGMA foreign_keys=OFF; PRAGMA ignore_check_constraints=ON;").unwrap();
}

fn lookup_field(kind: &str, column: &str) -> bool {
    delta::LOOKUP_FIELDS
        .iter()
        .any(|(listed, fields, _)| delta::kind_name(*listed) == kind && fields.contains(&column))
}

/// Row `n` of `table`, keyed `{table}-{n}`: NOT NULL columns without a default get a value of
/// their type, lookup fields get a value, every other nullable column is NULL.
fn insert_row(db: &Connection, table: &str, kind: &str, profile: &str, n: u32) -> String {
    let id = row_id(table, n);
    let mut names = Vec::new();
    let mut values: Vec<rusqlite::types::Value> = Vec::new();
    for (name, declared, not_null, has_default) in columns(db, table) {
        let value: rusqlite::types::Value = if name == "id" {
            id.clone().into()
        } else if name == "user_id" {
            profile.to_owned().into()
        } else if name == "behavior_id" && lookup_field(kind, &name) {
            BEHAVIOR.to_owned().into()
        } else if table == "place_label_settings" && name == "enabled" {
            // Markers and labels exist only while labels are on (0020 triggers).
            1.into()
        } else if table == "occurrences" && name == "status" {
            // A completion place label needs a Completed occurrence with its id (0020).
            "completed".to_owned().into()
        } else if name == "local_date" {
            format!("2026-12-{n:02}").into()
        } else if lookup_field(kind, &name) {
            format!("{name}-{n}").into()
        } else if !not_null || has_default {
            continue;
        } else if json_columns(table).contains(&name.as_str()) {
            "[]".to_owned().into()
        } else if name.ends_with("_at") || name.starts_with("scheduled_") {
            NOW.to_owned().into()
        } else if name.ends_with("_date") {
            format!("2026-12-{n:02}").into()
        } else if declared.eq_ignore_ascii_case("INTEGER") {
            0.into()
        } else {
            format!("{name}-{n}").into()
        };
        names.push(format!("\"{name}\""));
        values.push(value);
    }
    let placeholders = (1..=values.len()).map(|index| format!("?{index}")).collect::<Vec<_>>().join(",");
    db.execute(
        &format!("INSERT OR IGNORE INTO {table}({}) VALUES({placeholders})", names.join(",")),
        rusqlite::params_from_iter(values),
    )
    .unwrap_or_else(|failure| panic!("{table}: {failure}"));
    if table == "behaviors" {
        // `graphs` reads each Behavior's revision.
        db.execute("INSERT OR IGNORE INTO behavior_revisions(user_id,behavior_id,revision) VALUES(?1,?2,1)", params![profile, id]).unwrap();
    }
    if kind == "profile" { "profile".into() } else { id }
}

/// One generated row in every synced table but `profiles` (seeded), keyed `{table}-{n}`.
fn insert_every_row(db: &Connection, profile: &str, n: u32) -> BTreeSet<(String, String)> {
    TABLES
        .iter()
        .filter(|(table, _)| *table != "profiles")
        .map(|(table, kind)| key(kind, &insert_row(db, table, kind, profile, n)))
        .collect()
}

/// A completion place label shares its Completed occurrence's id.
fn row_id(table: &str, n: u32) -> String {
    match table {
        "completion_place_labels" => format!("occurrences-{n}"),
        _ => format!("{table}-{n}"),
    }
}

fn row_condition(table: &str, profile: &str, n: u32) -> String {
    match table {
        "profiles" => format!("id='{profile}'"),
        "travel_settings" => format!("user_id='{profile}'"),
        _ => format!("id='{}'", row_id(table, n)),
    }
}

// ---- Triggers --------------------------------------------------------------------------------

#[test]
fn every_synced_table_keeps_its_three_triggers_after_every_migration() {
    let (path, db, _) = store("triggers");
    for (table, _) in TABLES {
        for event in ["insert", "update", "delete"] {
            let name = format!("{table}_sync_log_{event}");
            let found: Option<(String, String)> = db
                .query_row("SELECT tbl_name,sql FROM sqlite_schema WHERE type='trigger' AND name=?1", [&name], |row| Ok((row.get(0)?, row.get(1)?)))
                .optional()
                .unwrap();
            let (owner, sql) = found.unwrap_or_else(|| panic!("{name} is missing"));
            assert_eq!(owner, *table);
            assert!(sql.contains("account_link_metadata") && sql.contains("account_sync_baselines") && sql.contains("account_first_link_attempts"), "{name} is not gated on a link");
        }
    }
    // Exactly the synced tables log, and every synced kind has a table.
    assert_eq!(count(&db, "SELECT count(*) FROM sqlite_schema WHERE type='trigger' AND name LIKE '%\\_sync\\_log\\_%' ESCAPE '\\'"), 3 * TABLES.len() as i64);
    let kinds: BTreeSet<&str> = TABLES.iter().map(|(_, kind)| *kind).collect();
    assert_eq!(kinds.len(), 25);
    // A synced table the generated contract adds fails here until TABLES (and so the trigger
    // check above) names it.
    let listed: BTreeSet<&str> = TABLES.iter().map(|(table, _)| *table).collect();
    for (table, _) in crate::sync_contract::SYNCED_TABLES {
        assert!(listed.contains(table), "{table} is synced but has no log triggers in TABLES");
    }
    for kind_text in &kinds {
        kind(kind_text);
    }
    drop(db);
    remove(&path);
}

#[test]
fn every_column_of_every_synced_table_logs_its_key_only_while_linked() {
    let (path, db, profile) = store("columns");
    permissive(&db);
    // Only the 0035 triggers stay: the guards (append-only history, labels on) would refuse
    // some updates, and the side-effect triggers would log other keys.
    let others: Vec<String> = db
        .prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name NOT LIKE '%\\_sync\\_log\\_%' ESCAPE '\\'")
        .unwrap()
        .query_map([], |row| row.get(0))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    for name in others {
        db.execute(&format!("DROP TRIGGER \"{name}\""), []).unwrap();
    }
    // A local-only store logs nothing.
    let keys = insert_every_row(&db, &profile, 1);
    db.execute("UPDATE profiles SET display_name='Local'", []).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM sync_local_changes"), 0);
    link(&db, &profile);
    assert_eq!(keys.len(), TABLES.len() - 1);
    for (table, kind) in TABLES {
        let id = if *kind == "profile" { "profile".to_owned() } else { row_id(table, 1) };
        let condition = row_condition(table, &profile, 1);
        for (column, _, _, _) in columns(&db, table) {
            db.execute("DELETE FROM sync_local_changes", []).unwrap();
            let changed = db.execute(&format!("UPDATE {table} SET \"{column}\"=\"{column}\" WHERE {condition}"), []).unwrap();
            assert_eq!(changed, 1, "{table}.{column}");
            assert_eq!(logged(&db), BTreeSet::from([key(kind, &id)]), "{table}.{column}");
        }
        if *table == "profiles" {
            continue;
        }
        db.execute("DELETE FROM sync_local_changes", []).unwrap();
        db.execute(&format!("DELETE FROM {table} WHERE {condition}"), []).unwrap();
        assert_eq!(logged(&db), BTreeSet::from([key(kind, &id)]), "{table} delete");
        db.execute("DELETE FROM sync_local_changes", []).unwrap();
        insert_row(&db, table, kind, &profile, 1);
        assert_eq!(logged(&db), BTreeSet::from([key(kind, &id)]), "{table} insert");
        if *kind != "profile" {
            // A changed id logs both keys.
            db.execute("DELETE FROM sync_local_changes", []).unwrap();
            db.execute(&format!("UPDATE {table} SET id='moved' WHERE {condition}"), []).unwrap();
            assert_eq!(logged(&db), BTreeSet::from([key(kind, &id), key(kind, "moved")]), "{table} id");
            db.execute(&format!("UPDATE {table} SET id=?1 WHERE id='moved'"), [&id]).unwrap();
        }
    }
    // A first-link attempt or a saved baseline alone also logs (the metadata is removed first).
    for gate in [
        "INSERT INTO account_first_link_attempts(local_profile_id,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at) VALUES(?1,'hosted-one','import','attempt',?2,?2,?3)",
        "INSERT INTO account_sync_baselines(local_profile_id,hosted_user_id,choice,idempotency_key,local_fingerprint,hosted_fingerprint,baseline_fingerprint,baseline_json,backup_path,completed_at) VALUES(?1,'hosted-one','import',?2,?2,?2,?2,'{}',NULL,?3)",
    ] {
        db.execute_batch("DELETE FROM account_link_metadata; DELETE FROM account_first_link_attempts; DELETE FROM account_sync_baselines; DELETE FROM sync_local_changes;").unwrap();
        db.execute("UPDATE categories SET name=name WHERE id='categories-1'", []).unwrap();
        assert!(logged(&db).is_empty());
        db.execute(gate, params![profile, TOKEN, NOW]).unwrap();
        db.execute("UPDATE categories SET name=name WHERE id='categories-1'", []).unwrap();
        assert_eq!(logged(&db), BTreeSet::from([key("category", "categories-1")]));
    }
    drop(db);
    remove(&path);
}

#[test]
fn the_startup_prune_empties_the_log_only_of_a_local_only_store() {
    let (path, db, profile) = store("prune");
    link(&db, &profile);
    db.execute("UPDATE profiles SET display_name='Linked'", []).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM sync_local_changes"), 1);
    // Linked without a baseline or an attempt (signed in, never linked): pruned at start.
    drop(db);
    let db = db::open(&path).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM sync_local_changes"), 0);
    // With a first-link attempt or a baseline the log is kept.
    db.execute("UPDATE profiles SET display_name='Attempt'", []).unwrap();
    db.execute("INSERT INTO account_first_link_attempts(local_profile_id,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at) VALUES(?1,'hosted-one','import','attempt',?2,?2,?3)", params![profile, TOKEN, NOW]).unwrap();
    drop(db);
    let db = db::open(&path).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM sync_local_changes"), 1);
    db.execute("DELETE FROM account_first_link_attempts", []).unwrap();
    legacy_baseline(&db, &profile);
    drop(db);
    let db = db::open(&path).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM sync_local_changes"), 1);
    // Disconnected: the next start removes it (disconnect already does).
    db.execute_batch("DELETE FROM account_sync_baselines; DELETE FROM account_link_metadata;").unwrap();
    drop(db);
    let db = db::open(&path).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM sync_local_changes"), 0);
    drop(db);
    remove(&path);
}

// ---- Lookups ---------------------------------------------------------------------------------

#[test]
fn the_lookup_fields_match_the_committed_copy_of_the_core_list() {
    // Ticket 410 part A defines ACCOUNT_SYNC_LOOKUP_FIELDS in packages/core; until it lands,
    // tests/fixtures/account-sync-lookup-fields.json is the copy both sides compare with.
    let fixture: Value = serde_json::from_str(include_str!("../../../tests/fixtures/account-sync-lookup-fields.json")).unwrap();
    let expected: Vec<(String, Vec<String>)> = fixture["fields"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| (row["kind"].as_str().unwrap().to_owned(), serde_json::from_value(row["fields"].clone()).unwrap()))
        .collect();
    let actual: Vec<(String, Vec<String>)> = delta::LOOKUP_FIELDS
        .iter()
        .map(|(kind, fields, _)| (delta::kind_name(*kind), fields.iter().map(|field| field.to_string()).collect()))
        .collect();
    assert_eq!(actual, expected);
    assert_eq!(actual.iter().collect::<BTreeSet<_>>().len(), actual.len(), "no duplicate rows");
}

fn plan(db: &Connection, sql: &str) -> Vec<String> {
    let mut statement = db.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
    let nulls = vec![rusqlite::types::Value::Null; statement.parameter_count()];
    let rows = statement
        .query_map(rusqlite::params_from_iter(nulls), |row| row.get::<_, String>(3))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    rows
}

#[test]
fn every_lookup_field_query_uses_an_index_on_both_copies() {
    let (path, db, _) = store("plans");
    for (kind, fields, _) in delta::LOOKUP_FIELDS {
        let fields: Vec<String> = fields.iter().map(|field| field.to_string()).collect();
        let name = delta::kind_name(*kind);
        // B: one of the 0035 partial expression indexes.
        let baseline = plan(&db, &delta::baseline_match_sql(&fields));
        assert!(
            baseline.iter().any(|step| fields.iter().any(|field| step.contains(&format!("INDEX account_sync_baseline_rows_{field} ")))),
            "{name} {fields:?} on B: {baseline:?}"
        );
        // L: an index whose leading terms include the field, never a scan.
        let table = TABLES.iter().find(|(_, listed)| *listed == name).unwrap().0;
        let local = plan(&db, &import::local_match_sql(table, &fields));
        assert!(!local.iter().any(|step| step.starts_with(&format!("SCAN {table}"))), "{name} {fields:?} on L: {local:?}");
        assert!(
            local.iter().any(|step| step.contains("INDEX") && fields.iter().any(|field| step.contains(&format!("{field}=?")))),
            "{name} {fields:?} on L: {local:?}"
        );
    }
    drop(db);
    remove(&path);
}

/// Every element of `readImportSnapshot` for one kind, by id (design §5.7).
fn snapshot_elements(snapshot: &Value, kind: &str) -> BTreeMap<String, Value> {
    let rows: Vec<Value> = match kind {
        "profile" => return BTreeMap::from([("profile".into(), json!({"profile": snapshot["profile"], "travelSettings": snapshot["travelSettings"]}))]),
        "behavior" => snapshot["graphs"].as_array().unwrap().iter().map(|graph| graph["behavior"].clone()).collect(),
        "schedule" => snapshot["graphs"].as_array().unwrap().iter().flat_map(|graph| graph["schedules"].as_array().unwrap().clone()).collect(),
        "schedule_slot" => snapshot["graphs"].as_array().unwrap().iter().flat_map(|graph| graph["slots"].as_array().unwrap().clone()).collect(),
        other => {
            let field = match other {
                "category" => "categories",
                "definition_event" => "definitionEvents",
                "configuration_event" => "configurationEvents",
                "occurrence" => "occurrences",
                "status_event" => "statusEvents",
                "time_session" => "timeSessions",
                "import_run" => "importRuns",
                "mapping" => "mappings",
                "imported_note" => "importedNotes",
                "imported_intervention" => "importedInterventions",
                "reminder_delivery" => "reminderDeliveries",
                "note_shortcut_state" => "noteShortcutStates",
                "place_label_settings" => "placeLabelSettings",
                "place_marker" => "placeMarkers",
                "completion_place_label" => "completionPlaceLabels",
                "where_suggestion_dismissal" => "whereSuggestionDismissals",
                "day_note" => "dayNotes",
                "period" => "periods",
                "behavior_source_link" => "sourceLinks",
                "occurrence_source_match" => "sourceMatches",
                "occurrence_move" => "occurrenceMoves",
                unknown => panic!("unknown kind {unknown}"),
            };
            snapshot[field].as_array().unwrap().clone()
        }
    };
    rows.into_iter().map(|row| (row["id"].as_str().unwrap().to_owned(), row)).collect()
}

#[test]
fn rows_by_id_and_by_match_equal_the_full_snapshot_elements() {
    let (path, db, profile) = store("rows");
    permissive(&db);
    insert_every_row(&db, &profile, 1);
    // A second row where the table allows one (INSERT OR IGNORE: some keep one row per person).
    insert_every_row(&db, &profile, 2);
    let snapshot = import::snapshot(&db, &profile).unwrap();
    for (_, kind_text) in TABLES {
        let kind_value = kind(kind_text);
        let elements = snapshot_elements(&snapshot, kind_text);
        assert!(!elements.is_empty(), "{kind_text} has rows");
        let all: BTreeMap<String, Value> = import::snapshot_rows(&db, &profile, kind_value, &RowFilter::All).unwrap().into_iter().collect();
        assert_eq!(all, elements, "{kind_text}: every row");
        for (id, element) in &elements {
            let ids = vec![id.clone(), "absent".into()];
            assert_eq!(import::snapshot_rows(&db, &profile, kind_value, &RowFilter::Ids(&ids)).unwrap(), vec![(id.clone(), element.clone())], "{kind_text} {id}");
        }
    }
    // Each lookup returns exactly the rows whose fields equal a requested tuple.
    for (kind_value, fields, _) in delta::LOOKUP_FIELDS {
        let name = delta::kind_name(*kind_value);
        let fields: Vec<String> = fields.iter().map(|field| field.to_string()).collect();
        let elements = snapshot_elements(&snapshot, &name);
        let (id, element) = elements.iter().next().unwrap();
        let tuple: Vec<String> = fields.iter().map(|field| element[field].as_str().unwrap().to_owned()).collect();
        let values = vec![tuple.clone(), fields.iter().map(|_| "absent".to_owned()).collect()];
        let found = import::snapshot_rows(&db, &profile, *kind_value, &RowFilter::Match { fields: &fields, values: &values }).unwrap();
        assert!(found.iter().any(|(found_id, _)| found_id == id), "{name} {fields:?}");
        for (found_id, value) in &found {
            assert_eq!(fields.iter().map(|field| value[field].as_str().unwrap().to_owned()).collect::<Vec<_>>(), tuple, "{name} {found_id}");
            assert_eq!(Some(value), elements.get(found_id));
        }
    }
    // A field outside the list, and the profile, are refused.
    let unlisted = vec!["title".to_owned()];
    let values = vec![vec!["x".to_owned()]];
    assert_eq!(import::snapshot_rows(&db, &profile, kind("behavior"), &RowFilter::Match { fields: &unlisted, values: &values }).unwrap_err(), INVALID);
    drop(db);
    remove(&path);
}

// ---- First link and compaction ----------------------------------------------------------------

fn attempt(db: &Connection, profile: &str) {
    db.execute(
        "INSERT INTO account_first_link_attempts(local_profile_id,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at) VALUES(?1,'hosted-one','hydrate','attempt',?2,?2,?3)",
        params![profile, TOKEN, NOW],
    )
    .unwrap();
}

fn first_link(db: &mut Connection, profile: &str, writes: Vec<crate::AccountSyncWrite>, entities: Vec<Value>, log_mark: i64) -> Result<Value, String> {
    let hashes: Vec<String> = (0..entities.len()).map(|index| format!("{:064x}", index + 1)).collect();
    let expected_revision = import::domain_revision(db, profile).unwrap();
    execute(
        db,
        Request::ApplyFirstLinkAccountSync {
            profile_id: profile.into(),
            hosted_user_id: "hosted-one".into(),
            choice: "hydrate".into(),
            attempt_id: "attempt".into(),
            local_fingerprint: TOKEN.into(),
            hosted_fingerprint: TOKEN.into(),
            expected_revision,
            idempotency_key: TOKEN.into(),
            baseline_fingerprint: TOKEN.into(),
            baseline_json: json!({"schemaVersion": 1, "userId": "hosted-one", "fingerprint": TOKEN, "entities": entities}).to_string(),
            day_note_checkpoint_keys: vec![],
            backup_path: None,
            completed_at: "2026-12-01T00:05:00Z".into(),
            writes,
            log_mark: Some(log_mark),
            row_hashes: Some(hashes),
            cursor: Some(delta::SyncCursor { epoch: "epoch-one".into(), seq: 7, contract: 15 }),
        },
    )
}

#[test]
fn a_write_to_every_synced_table_during_a_first_link_seeds_the_next_delta() {
    let (path, mut db, profile) = store("first-link-seeds");
    permissive(&db);
    link(&db, &profile);
    attempt(&db, &profile);
    // The runtime reads L and its mark, then the person writes to every table.
    let mark = import::snapshot(&db, &profile).unwrap()["logMark"].as_i64().unwrap();
    let mut written = insert_every_row(&db, &profile, 1);
    db.execute("UPDATE profiles SET display_name='During'", []).unwrap();
    written.insert(key("profile", "profile"));
    first_link(&mut db, &profile, vec![], vec![], mark).unwrap();
    let context = delta::read_delta_context(&mut db, &profile).unwrap();
    let seeds: BTreeSet<(String, String)> = context["logKeys"]
        .as_array()
        .unwrap()
        .iter()
        .map(|pair| key(pair[0].as_str().unwrap(), pair[1].as_str().unwrap()))
        .collect();
    assert_eq!(seeds, written);
    assert_eq!(seeds.iter().map(|(kind, _)| kind.clone()).collect::<BTreeSet<_>>().len(), 25);
    assert_eq!(context["cursor"], json!({"epoch": "epoch-one", "seq": 7, "contract": 15}));
    assert_eq!(context["forceFull"], json!(false));
    drop(db);
    remove(&path);
}

/// The seeded category's comparison value, and a copy of it as another category.
fn category_values(db: &Connection, profile: &str) -> (String, Value, Value) {
    let category = db::owned::<Category>(db, profile).unwrap().remove(0);
    let value = sync_apply::local_entity_value(db, profile, kind("category"), &category.id).unwrap().unwrap();
    let mut copy = value.clone();
    copy["id"] = json!("90000000-0000-4000-8000-000000000001");
    copy["name"] = json!("Hydrated");
    (category.id, value, copy)
}

#[test]
fn a_first_link_hydration_leaves_only_the_edits_made_during_it() {
    let (path, mut db, profile) = store("hydration");
    link(&db, &profile);
    attempt(&db, &profile);
    let (seeded, before, hydrated) = category_values(&db, &profile);
    // An edit before the snapshot: r covers it.
    db.execute("UPDATE categories SET description='Before' WHERE id=?1", [&seeded]).unwrap();
    let snapshot_value = sync_apply::local_entity_value(&db, &profile, kind("category"), &seeded).unwrap().unwrap();
    assert_ne!(snapshot_value, before);
    let mark = import::snapshot(&db, &profile).unwrap()["logMark"].as_i64().unwrap();
    assert!(mark > 0);
    // An edit during the first link: hosted has the value read at r.
    db.execute("UPDATE categories SET name='During' WHERE id=?1", [&seeded]).unwrap();
    let write = crate::AccountSyncWrite {
        kind: kind("category"),
        id: hydrated["id"].as_str().unwrap().into(),
        operation: sync_apply::AccountSyncOperation::Upsert,
        expected: None,
        value: Some(hydrated.clone()),
    };
    let entities = vec![
        json!({"kind": "category", "id": seeded, "value": snapshot_value}),
        json!({"kind": "category", "id": hydrated["id"], "value": hydrated}),
    ];
    first_link(&mut db, &profile, vec![write], entities, mark).unwrap();
    // The hydration's own write settled; the edit made during the link stays.
    assert_eq!(logged(&db), BTreeSet::from([key("category", &seeded)]));
    assert_eq!(count(&db, "SELECT count(*) FROM account_sync_baseline_rows"), 2);
    let (json_null, digest, rounds): (bool, String, i64) = db
        .query_row("SELECT baseline_json IS NULL,baseline_digest,delta_rounds FROM account_sync_baselines", [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap();
    assert!(json_null);
    assert_eq!(digest, format!("{:064x}", 1 ^ 2));
    assert_eq!(rounds, 0);
    // The context rebuilds baselineJson from the rows.
    let rebuilt: Value = serde_json::from_str(&saved_baseline(&db)).unwrap();
    assert_eq!(rebuilt["userId"], "hosted-one");
    assert_eq!(rebuilt["entities"].as_array().unwrap().len(), 2);
    drop(db);
    remove(&path);
}

/// A linked store after a full round at contract 15 with the seeded category and one more.
fn delta_store(label: &str) -> (PathBuf, Connection, String, String, String) {
    let (path, mut db, profile) = store(label);
    link(&db, &profile);
    legacy_baseline(&db, &profile);
    let categories = db::owned::<Category>(&db, &profile).unwrap();
    let (first, second) = (categories[0].id.clone(), categories[1].id.clone());
    let value = |db: &Connection, id: &str| sync_apply::local_entity_value(db, &profile, kind("category"), id).unwrap().unwrap();
    let entities = json!([
        {"kind": "category", "id": first, "value": value(&db, &first)},
        {"kind": "category", "id": second, "value": value(&db, &second)},
    ]);
    let mark = import::snapshot(&db, &profile).unwrap()["logMark"].clone();
    ok(native(&mut db, "auth_complete_account_sync", json!({
        "hostedUserId": "hosted-one", "expectedBaselineFingerprint": TOKEN, "idempotencyKey": hash('b'),
        "baselineFingerprint": hash('c'), "baselineJson": json!({"schemaVersion": 1, "userId": "hosted-one", "fingerprint": hash('c'), "entities": entities}).to_string(),
        "outboxHighWater": 0, "completedAt": "2026-12-01T00:10:00Z", "logMark": mark, "rowHashes": [hash('1'), hash('2')],
        "cursor": {"epoch": "epoch-one", "seq": 5, "contract": 15},
    })));
    (path, db, profile, first, second)
}

#[test]
fn a_full_round_completion_writes_the_rows_and_a_legacy_completion_clears_them() {
    let (path, mut db, profile, first, _) = delta_store("full-round");
    let context = ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})));
    assert_eq!(context["token"], hash('c'));
    assert_eq!(context["cursor"], json!({"epoch": "epoch-one", "seq": 5, "contract": 15}));
    assert_eq!(context["digest"], xor(&[hash('1'), hash('2')]));
    assert_eq!(context["baselineRowCount"], 2);
    assert_eq!(context["logKeys"], json!([]));
    let hashes = ok(native(&mut db, "auth_read_sync_baseline_hashes", json!({"profileId": profile})));
    assert_eq!(hashes["rows"].as_array().unwrap().len(), 2);
    // Today's runtime completes without rows: the saved JSON is the baseline again, no cursor.
    db.execute("UPDATE categories SET description='Edited' WHERE id=?1", [&first]).unwrap();
    ok(native(&mut db, "auth_complete_account_sync", json!({
        "hostedUserId": "hosted-one", "expectedBaselineFingerprint": hash('c'), "idempotencyKey": hash('d'),
        "baselineFingerprint": hash('e'), "baselineJson": "{\"entities\":[]}", "outboxHighWater": 0, "completedAt": "2026-12-01T00:20:00Z",
    })));
    let context = ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})));
    assert_eq!(context["cursor"], Value::Null);
    assert_eq!(context["baselineRowCount"], 0);
    assert_eq!(context["logKeys"], json!([]));
    assert_eq!(saved_baseline(&db), "{\"entities\":[]}");
    // Half the new arguments are refused.
    let refused = native(&mut db, "auth_complete_account_sync", json!({
        "hostedUserId": "hosted-one", "expectedBaselineFingerprint": hash('e'), "idempotencyKey": hash('f'),
        "baselineFingerprint": hash('f'), "baselineJson": "{\"entities\":[]}", "outboxHighWater": 0, "completedAt": "2026-12-01T00:30:00Z", "logMark": 0,
    }));
    assert_eq!(refused["error"], INVALID);
    drop(db);
    remove(&path);
}

#[test]
fn key_scoped_compaction_keeps_entries_outside_the_working_set_and_unsettled_edits() {
    let (path, mut db, profile, first, second) = delta_store("key-scoped");
    db.execute("UPDATE categories SET description='One' WHERE id=?1", [&first]).unwrap();
    let context = ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})));
    let h0 = context["logMark"].as_i64().unwrap();
    assert_eq!(context["logKeys"], json!([["category", first]]));
    // An edit outside W between the context read and the row read.
    db.execute("UPDATE categories SET description='Outside' WHERE id=?1", [&second]).unwrap();
    let read = ok(native(&mut db, "auth_read_sync_rows", json!({"profileId": profile, "keys": [["category", first]], "sinceMark": h0})));
    let r = read["logMark"].as_i64().unwrap();
    assert!(r > h0);
    assert_eq!(read["newLogKeys"], json!([["category", second]]));
    let local = read["rows"][0]["local"].clone();
    assert_eq!(read["rows"][0]["baseline"]["id"], json!(first));
    assert_eq!(local["description"], "One");
    // The person edits the key in W again after r.
    db.execute("UPDATE categories SET description='After' WHERE id=?1", [&first]).unwrap();
    let expected = sync_apply::local_entity_value(&db, &profile, kind("category"), &first).unwrap().unwrap();
    let mut hosted = expected.clone();
    hosted["description"] = json!("One");
    let apply = |token: &str, cursor_seq: i64| json!({
        "profileId": profile, "hostedUserId": "hosted-one", "expectedToken": token,
        "expectedCursor": {"epoch": "epoch-one", "seq": cursor_seq, "contract": 15}, "localWrites": [], "logMark": r,
        "workingKeys": [["category", first]], "baselineRows": [{"kind": "category", "id": first, "value": hosted, "rowHash": hash('3')}],
        "cursor": {"epoch": "epoch-one", "seq": 6, "contract": 15}, "token": hash('9'), "outboxHighWater": 0, "completedAt": "2026-12-01T00:30:00Z",
    });
    ok(native(&mut db, "auth_apply_account_sync_delta", apply(&hash('c'), 5)));
    // The key outside W keeps its entry; the edit after r leaves W's key unsettled.
    assert_eq!(logged(&db), BTreeSet::from([key("category", &first), key("category", &second)]));
    let seqs: Vec<i64> = db
        .prepare("SELECT seq FROM sync_local_changes WHERE entity_id=?1 ORDER BY seq").unwrap()
        .query_map([&first], |row| row.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap();
    assert!(seqs.iter().all(|seq| *seq > r), "entries of W up to r are gone");
    let context = ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})));
    assert_eq!(context["token"], hash('9'));
    assert_eq!(context["cursor"]["seq"], 6);
    // The digest moved by the row's old and new hash.
    assert_eq!(context["digest"], xor(&[hash('2'), hash('3')]));
    // The same apply again is stale (token and cursor moved).
    assert_eq!(native(&mut db, "auth_apply_account_sync_delta", apply(&hash('c'), 5))["error"], STALE);
    drop(db);
    remove(&path);
}

#[test]
fn a_settled_key_in_the_working_set_leaves_no_entry() {
    let (path, mut db, profile, first, _) = delta_store("settled");
    db.execute("UPDATE categories SET description='Mine' WHERE id=?1", [&first]).unwrap();
    let read = ok(native(&mut db, "auth_read_sync_rows", json!({"profileId": profile, "keys": [["category", first], ["category", first]], "sinceMark": 0})));
    assert_eq!(read["rows"].as_array().unwrap().len(), 1, "one entry per key");
    let local = read["rows"][0]["local"].clone();
    // Hosted takes the local value: the key is same after the round, even with another updated_at.
    let mut hosted = sync_apply::local_entity_value(&db, &profile, kind("category"), &first).unwrap().unwrap();
    hosted["updated_at"] = json!("2026-12-01T09:00:00.000000Z");
    assert_eq!(local["description"], "Mine");
    ok(native(&mut db, "auth_apply_account_sync_delta", json!({
        "profileId": profile, "hostedUserId": "hosted-one", "expectedToken": hash('c'),
        "expectedCursor": {"epoch": "epoch-one", "seq": 5, "contract": 15}, "localWrites": [], "logMark": read["logMark"],
        "workingKeys": [["category", first]], "baselineRows": [{"kind": "category", "id": first, "value": hosted, "rowHash": hash('4')}],
        "cursor": {"epoch": "epoch-one", "seq": 9, "contract": 15}, "token": hash('8'), "outboxHighWater": 0, "completedAt": "2026-12-01T00:30:00Z",
    })));
    assert!(logged(&db).is_empty());
    // The digest moved by the row's old and new hash.
    let digest: String = db.query_row("SELECT baseline_digest FROM account_sync_baselines", [], |row| row.get(0)).unwrap();
    assert_eq!(digest, xor(&[hash('2'), hash('4')]));
    drop(db);
    remove(&path);
}

/// XOR of 64-digit hex hashes.
fn xor(hashes: &[String]) -> String {
    let mut digest = [0u8; 32];
    for hash in hashes {
        for (index, byte) in digest.iter_mut().enumerate() {
            *byte ^= u8::from_str_radix(&hash[index * 2..index * 2 + 2], 16).unwrap();
        }
    }
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[test]
fn the_store_commands_answer_their_json_shapes_and_compare_and_set() {
    let (path, mut db, profile, first, second) = delta_store("commands");
    // Lookups over B and L, echoed with their answers.
    let answer = ok(native(&mut db, "auth_sync_lookups", json!({"profileId": profile, "lookups": [
        {"op": "keys", "keys": [["category", first], ["category", "absent"], ["profile", "profile"]]},
        {"op": "kinds", "kinds": ["category", "category"]},
        {"op": "match", "kind": "occurrence", "fields": ["behavior_id", "local_date"], "values": [["absent", "2026-12-01"]]},
    ]})));
    let answers = answer["answers"].as_array().unwrap();
    assert_eq!(answers[0]["lookup"]["op"], "keys");
    let keyed = answers[0]["rows"].as_array().unwrap();
    assert_eq!(keyed.len(), 3);
    assert_eq!(keyed[0]["baseline"]["id"], json!(first));
    assert_eq!(keyed[0]["local"]["id"], json!(first));
    assert_eq!(keyed[1], json!({"kind": "category", "id": "absent", "baseline": null, "local": null}));
    assert_eq!(keyed[2]["baseline"], Value::Null);
    assert!(keyed[2]["local"]["profile"].is_object());
    let categories = db::owned::<Category>(&db, &profile).unwrap().len();
    assert_eq!(answers[1]["rows"].as_array().unwrap().len(), categories);
    assert_eq!(answers[2]["rows"], json!([]));
    let refused = native(&mut db, "auth_sync_lookups", json!({"profileId": profile, "lookups": [{"op": "match", "kind": "category", "fields": ["name"], "values": [["Work"]]}]}));
    assert_eq!(refused["error"], INVALID);
    assert!(native(&mut db, "auth_sync_lookups", json!({"profileId": "someone-else", "lookups": []}))["error"].is_string());
    // A round without seeds advances the cursor only with the stored token and cursor.
    let advance = |seq: i64, next: i64| json!({"expectedToken": hash('c'), "expectedCursor": {"epoch": "epoch-one", "seq": seq, "contract": 15}, "cursor": {"epoch": "epoch-one", "seq": next, "contract": 15}});
    assert_eq!(native(&mut db, "auth_advance_sync_cursor", advance(4, 6))["error"], STALE);
    // A lower seq or another epoch is never stored: those mean a full round.
    assert_eq!(native(&mut db, "auth_advance_sync_cursor", advance(5, 4))["error"], INVALID);
    let other_epoch = json!({"expectedToken": hash('c'), "expectedCursor": {"epoch": "epoch-one", "seq": 5, "contract": 15}, "cursor": {"epoch": "epoch-two", "seq": 6, "contract": 15}});
    assert_eq!(native(&mut db, "auth_advance_sync_cursor", other_epoch)["error"], INVALID);
    ok(native(&mut db, "auth_advance_sync_cursor", advance(5, 6)));
    assert_eq!(ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})))["cursor"]["seq"], 6);
    // A baseline row outside W is refused, and nothing changes.
    let outside = native(&mut db, "auth_apply_account_sync_delta", json!({
        "profileId": profile, "hostedUserId": "hosted-one", "expectedToken": hash('c'),
        "expectedCursor": {"epoch": "epoch-one", "seq": 6, "contract": 15}, "localWrites": [], "logMark": 0,
        "workingKeys": [["category", first]], "baselineRows": [{"kind": "category", "id": second, "value": null, "rowHash": null}],
        "cursor": {"epoch": "epoch-one", "seq": 7, "contract": 15}, "token": hash('9'), "outboxHighWater": 0, "completedAt": "2026-12-01T00:30:00Z",
    }));
    assert_eq!(outside["error"], INVALID);
    assert_eq!(count(&db, "SELECT count(*) FROM account_sync_baseline_rows"), 2);
    // A logMark above the log's own mark is refused, so compaction never deletes unread entries.
    let ahead = native(&mut db, "auth_apply_account_sync_delta", json!({
        "profileId": profile, "hostedUserId": "hosted-one", "expectedToken": hash('c'),
        "expectedCursor": {"epoch": "epoch-one", "seq": 6, "contract": 15}, "localWrites": [], "logMark": 1_000_000,
        "workingKeys": [["category", first]], "baselineRows": [],
        "cursor": {"epoch": "epoch-one", "seq": 7, "contract": 15}, "token": hash('9'), "outboxHighWater": 0, "completedAt": "2026-12-01T00:30:00Z",
    }));
    assert_eq!(ahead["error"], INVALID);
    assert_eq!(ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})))["cursor"]["seq"], 6);
    // The local audit appends keys and records its time.
    ok(native(&mut db, "auth_append_sync_log", json!({"keys": [["category", second]], "auditedAt": "2026-12-01T01:00:00Z"})));
    assert_eq!(logged(&db), BTreeSet::from([key("category", &second)]));
    let context = ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})));
    assert_eq!(context["auditCheckedAt"], "2026-12-01T01:00:00Z");
    // force_full: set by a check, never cleared by one; a delta round is then stale.
    ok(native(&mut db, "auth_record_sync_check", json!({"digestCheckedAt": "2026-12-01T02:00:00Z"})));
    ok(native(&mut db, "auth_record_sync_check", json!({"forceFull": true})));
    ok(native(&mut db, "auth_record_sync_check", json!({"forceFull": false})));
    let context = ok(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile})));
    assert_eq!(context["forceFull"], true);
    assert_eq!(context["digestCheckedAt"], "2026-12-01T02:00:00Z");
    assert_eq!(native(&mut db, "auth_advance_sync_cursor", advance(6, 7))["error"], STALE);
    // A lost reply: rows of W written, force_full kept, the journal and outbox settled, no compaction.
    ok(native(&mut db, "auth_record_sync_lost_reply", json!({"expectedToken": hash('c'), "baselineRows": [{"kind": "category", "id": second, "value": null, "rowHash": null}], "outboxHighWater": 0})));
    assert_eq!(count(&db, "SELECT count(*) FROM account_sync_baseline_rows"), 1);
    assert_eq!(logged(&db), BTreeSet::from([key("category", &second)]));
    assert_eq!(native(&mut db, "auth_record_sync_lost_reply", json!({"expectedToken": hash('d'), "baselineRows": [], "outboxHighWater": 0}))["error"], STALE);
    // Unknown argument names are refused by every command.
    assert!(native(&mut db, "auth_read_sync_delta_context", json!({"profileId": profile, "extra": 1}))["error"].as_str().unwrap().starts_with("Invalid native contract request"));
    drop(db);
    remove(&path);
}

#[test]
fn a_match_lookup_answers_both_copies_of_a_row_whose_field_differs_between_them() {
    let (path, mut db, profile, _, _) = delta_store("match-copies");
    // L: the day note is on December 1; B: it was on November 30 at the last round.
    let id = insert_row(&db, "day_notes", "day_note", &profile, 1);
    let local = import::snapshot_rows(&db, &profile, kind("day_note"), &RowFilter::Ids(&[id.clone()])).unwrap();
    let mut before = local[0].1.clone();
    before["local_date"] = json!("2026-11-30");
    db.execute(
        "INSERT INTO account_sync_baseline_rows(local_profile_id,kind,entity_id,value_json,row_hash) VALUES(?1,'day_note',?2,?3,?4)",
        params![profile, id, before.to_string(), hash('3')],
    )
    .unwrap();
    for date in ["2026-11-30", "2026-12-01"] {
        let answer = ok(native(&mut db, "auth_sync_lookups", json!({"profileId": profile, "lookups": [
            {"op": "match", "kind": "day_note", "fields": ["local_date"], "values": [[date]]},
        ]})));
        let rows = answer["answers"][0]["rows"].as_array().unwrap();
        assert_eq!(rows.len(), 1, "{date}");
        assert_eq!(rows[0]["id"], json!(id));
        assert_eq!(rows[0]["baseline"]["local_date"], "2026-11-30", "{date}");
        assert_eq!(rows[0]["local"]["local_date"], "2026-12-01", "{date}");
    }
    drop(db);
    remove(&path);
}

// ---- Upgrade ---------------------------------------------------------------------------------

/// Every row of every table that 0035 keeps as it is, plus the kept columns of the rebuilt one.
fn kept_rows(db: &Connection) -> BTreeMap<String, Vec<String>> {
    let tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migrations','account_sync_baselines','account_sync_baseline_rows','sync_local_changes') ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    let mut output = BTreeMap::new();
    let mut read = |name: String, sql: String| {
        let mut statement = db.prepare(&sql).unwrap();
        let width = statement.column_count();
        let mut values = statement
            .query_map([], |row| Ok((0..width).map(|index| format!("{:?}", row.get_ref(index).unwrap())).collect::<Vec<_>>().join("|")))
            .unwrap()
            .collect::<rusqlite::Result<Vec<_>>>()
            .unwrap();
        values.sort();
        output.insert(name, values);
    };
    for table in tables {
        read(table.clone(), format!("SELECT * FROM \"{table}\""));
    }
    read(
        "account_sync_baselines".into(),
        "SELECT local_profile_id,hosted_user_id,choice,idempotency_key,local_fingerprint,hosted_fingerprint,baseline_fingerprint,baseline_json,backup_path,completed_at FROM account_sync_baselines".into(),
    );
    output
}

#[test]
fn a_schema_34_database_upgrades_to_35_in_place_and_keeps_every_row() {
    let path = database("upgrade");
    {
        let mut old = db::connect(&path).unwrap();
        db::migrate(&mut old, &db::MIGRATIONS[..34]).unwrap();
        assert_eq!(db::schema_version(&old).unwrap(), 34);
        db::seed(&mut old).unwrap();
        let profile = db::profile(&old).unwrap().id;
        link(&old, &profile);
        old.execute("INSERT INTO account_sync_baselines VALUES(?1,'hosted-one','import',?2,?2,?2,?2,'{\"entities\":[]}','/tmp/backup',?3)", params![profile, TOKEN, NOW]).unwrap();
        old.execute("INSERT INTO sync_cursors VALUES(?1,'account-sync',?2,?3)", params![profile, TOKEN, NOW]).unwrap();
        old.execute("INSERT INTO account_sync_journal VALUES(?1,'hosted-one',?2,?2,?2,'{\"schemaVersion\":1}',?3)", params![profile, TOKEN, NOW]).unwrap();
        old.execute("INSERT INTO occurrence_command_ledger VALUES(?1,'command-one','occurrence_note',?2,'{\"note\":\"Mine\"}',?3)", params![profile, TOKEN, NOW]).unwrap();
        old.execute("UPDATE categories SET description='Kept'", []).unwrap();
    }
    let before = kept_rows(&db::connect(&path).unwrap());
    assert!(before["account_sync_journal"].len() == 1 && before["occurrence_command_ledger"].len() == 1 && before["account_sync_baselines"].len() == 1);
    let upgraded = db::open(&path).unwrap();
    assert_eq!(db::schema_version(&upgraded).unwrap(), 35);
    assert_eq!(kept_rows(&upgraded), before);
    // The new columns start empty, nothing is backfilled, and the baseline is the saved JSON.
    let row: (Option<String>, Option<i64>, Option<i64>, Option<String>, i64, i64, Option<String>) = upgraded
        .query_row("SELECT hosted_epoch,hosted_cursor,cursor_contract,baseline_digest,delta_rounds,force_full,full_round_at FROM account_sync_baselines", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?))
        })
        .unwrap();
    assert_eq!(row, (None, None, None, None, 0, 0, None));
    assert_eq!(count(&upgraded, "SELECT count(*) FROM account_sync_baseline_rows"), 0);
    assert_eq!(count(&upgraded, "SELECT count(*) FROM sync_local_changes"), 0);
    assert_eq!(saved_baseline(&upgraded), "{\"entities\":[]}");
    // The rebuilt table is STRICT and refuses a half cursor.
    let strict: String = upgraded.query_row("SELECT sql FROM sqlite_schema WHERE name='account_sync_baselines'", [], |row| row.get(0)).unwrap();
    assert!(strict.trim_end().ends_with("STRICT"));
    assert!(upgraded.execute("UPDATE account_sync_baselines SET hosted_epoch='epoch-one'", []).is_err());
    // The upgraded schema is exactly a new store's.
    db::validate_backup(&upgraded).unwrap();
    drop(upgraded);
    remove(&path);
}

#[test]
fn the_baseline_rows_table_checks_its_hashes_json_and_owner() {
    let (path, db, profile) = store("strict");
    link(&db, &profile);
    legacy_baseline(&db, &profile);
    let insert = |owner: &str, value: &str, hash: &str| {
        db.execute("INSERT INTO account_sync_baseline_rows(local_profile_id,kind,entity_id,value_json,row_hash) VALUES(?1,'category','one',?2,?3)", params![owner, value, hash])
    };
    assert!(insert(&profile, "{}", &"A".repeat(64)).is_err(), "upper-case hash");
    assert!(insert(&profile, "{}", &"a".repeat(63)).is_err(), "short hash");
    assert!(insert(&profile, "{", &"a".repeat(64)).is_err(), "invalid JSON");
    assert!(insert("someone-else", "{}", &"a".repeat(64)).is_err(), "no baseline");
    insert(&profile, "{}", &"a".repeat(64)).unwrap();
    assert!(db.execute("INSERT INTO sync_local_changes(kind,entity_id) VALUES('','x')", []).is_err());
    // Removing the baseline removes its rows.
    db.execute("DELETE FROM account_sync_baselines", []).unwrap();
    assert_eq!(count(&db, "SELECT count(*) FROM account_sync_baseline_rows"), 0);
    drop(db);
    remove(&path);
}
