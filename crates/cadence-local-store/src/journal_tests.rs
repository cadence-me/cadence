//! Ticket 414: the durable sync journal and the Occurrence command ledger (SQLite
//! migration 0034), against real database files. The rules are in
//! docs/DESKTOP_DATA_MODEL.md, "Local runtime and sync journal".

use crate::{account, command_ledger, db, invoke_json, sync_journal};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;

const SAVE: &str = "Account synchronization state could not be saved.";
const BASELINE: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMAND: &str = "44444444-4444-4444-8444-444444444444";

fn database(label: &str) -> PathBuf {
    let directory = std::env::temp_dir().join(format!("cadence-journal-{label}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    directory.join("cadence.sqlite3")
}

fn remove(path: &std::path::Path) {
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

/// A store linked to `hosted-one`, with a saved baseline and one unsynchronized outbox row.
fn linked(path: &std::path::Path) -> (Connection, String) {
    let db = db::open(path).unwrap();
    let profile = db::profile(&db).unwrap().id;
    db.execute("INSERT INTO account_link_metadata VALUES(?1,'hosted-one','one@example.test','2026-12-01T00:00:00Z')", [&profile]).unwrap();
    db.execute("INSERT INTO account_sync_baselines(local_profile_id,hosted_user_id,choice,idempotency_key,local_fingerprint,hosted_fingerprint,baseline_fingerprint,baseline_json,backup_path,completed_at) VALUES(?1,'hosted-one','import',?2,?2,?2,?2,'{}',NULL,'2026-12-01T00:00:00Z')", params![profile, BASELINE]).unwrap();
    (db, profile)
}

fn entry(profile: &str, key: char) -> Value {
    json!({
        "schemaVersion": 1, "accountLinkId": "hosted-one", "profileId": profile,
        "idempotencyKey": key.to_string().repeat(64), "mergedFingerprint": "m".repeat(64), "baselineFingerprint": BASELINE,
        "outboxHighWater": 1,
        "localWrites": [{"kind": "category", "id": "web", "operation": "upsert", "expected": {"name": "Work", "sort_order": 0}, "value": {"name": "Office", "sort_order": 0.5}}],
        "hostedWrites": [], "mergedEntities": [{"kind": "profile", "id": "profile", "value": {"timezone": "UTC", "travel_enabled": false}}],
        "localRows": [], "dayNoteCheckpointKeys": [], "firstLink": false, "createdAt": "2026-12-01T15:00:00.000Z",
    })
}

fn count(db: &Connection, table: &str) -> i64 {
    db.query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get(0)).unwrap()
}

fn complete(db: &mut Connection, expected: &str, result: char) -> Result<(), String> {
    account::complete_account_sync(
        db,
        "hosted-one".into(),
        expected.into(),
        result.to_string().repeat(64),
        result.to_string().repeat(64),
        "{}".into(),
        i64::MAX,
        "2026-12-01T15:01:00Z".into(),
        &[],
        None,
    )
}

fn record(db: &mut Connection, id: &str, operation: &str, fingerprint: &str, outcome: Value) -> Result<(), String> {
    command_ledger::record_occurrence_command(db, id, operation, fingerprint, &outcome)
}

#[test]
fn the_journal_writes_reads_replaces_and_clears_only_its_own_key_across_a_reopen() {
    let path = database("write-read-clear");
    let (mut db, profile) = linked(&path);
    assert_eq!(sync_journal::read_sync_journal(&db).unwrap(), None);
    let first = entry(&profile, 'a');
    sync_journal::write_sync_journal(&mut db, &first).unwrap();
    assert_eq!(sync_journal::read_sync_journal(&db).unwrap(), Some(first.clone()));
    let saved: (String, String, String, String, String) = db
        .query_row("SELECT local_profile_id,hosted_user_id,idempotency_key,merged_fingerprint,created_at FROM account_sync_journal", [], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?))
        })
        .unwrap();
    assert_eq!(saved, (profile.clone(), "hosted-one".into(), "a".repeat(64), "m".repeat(64), "2026-12-01T15:00:00.000Z".into()));
    // A crash is a reopen: the entry is still there.
    drop(db);
    let mut db = db::open(&path).unwrap();
    assert_eq!(sync_journal::read_sync_journal(&db).unwrap(), Some(first));
    // One entry per profile: a later write replaces it.
    let second = entry(&profile, 'b');
    sync_journal::write_sync_journal(&mut db, &second).unwrap();
    assert_eq!(count(&db, "account_sync_journal"), 1);
    sync_journal::clear_sync_journal(&db, &"a".repeat(64)).unwrap();
    assert_eq!(sync_journal::read_sync_journal(&db).unwrap(), Some(second));
    sync_journal::clear_sync_journal(&db, &"b".repeat(64)).unwrap();
    assert_eq!(sync_journal::read_sync_journal(&db).unwrap(), None);
    drop(db);
    remove(&path);
}

#[test]
fn the_journal_refuses_another_account_another_profile_an_unlinked_store_and_an_invalid_entry() {
    let path = database("refusals");
    let mut unlinked = db::open(&path).unwrap();
    let profile = db::profile(&unlinked).unwrap().id;
    assert_eq!(sync_journal::write_sync_journal(&mut unlinked, &entry(&profile, 'a')).unwrap_err(), SAVE);
    drop(unlinked);
    remove(&path);

    let path = database("refusals-linked");
    let (mut db, profile) = linked(&path);
    let with = |field: &str, value: Value| {
        let mut changed = entry(&profile, 'a');
        changed[field] = value;
        changed
    };
    for refused in [
        with("accountLinkId", json!("hosted-two")),
        with("profileId", json!("another-profile")),
        with("profileId", json!(7)),
        with("idempotencyKey", json!("a".repeat(63))),
        with("idempotencyKey", json!(null)),
        with("mergedFingerprint", json!(null)),
        with("createdAt", json!(null)),
        json!("not an entry"),
    ] {
        assert_eq!(sync_journal::write_sync_journal(&mut db, &refused).unwrap_err(), SAVE, "{refused}");
    }
    assert_eq!(count(&db, "account_sync_journal"), 0);
    // An entry that names no profile is written for the linked one.
    sync_journal::write_sync_journal(&mut db, &with("profileId", Value::Null)).unwrap();
    let owner: String = db.query_row("SELECT local_profile_id FROM account_sync_journal", [], |row| row.get(0)).unwrap();
    assert_eq!(owner, profile);
    drop(db);
    remove(&path);
}

#[test]
fn the_journal_keeps_a_first_link_of_a_40_mib_account_and_refuses_an_entry_over_256_mib() {
    let path = database("cap");
    let (mut db, profile) = linked(&path);
    // A first-link hydrate carries the merged snapshot and a write for each hosted row: about
    // twice the account, which a 64 MiB bound on the whole entry refused.
    let row = json!({"timezone": "UTC", "note": "x".repeat(40 * 1024 * 1024)});
    let mut hydrate = entry(&profile, 'a');
    hydrate["mergedEntities"] = json!([{"kind": "profile", "id": "profile", "value": row}]);
    hydrate["localWrites"] = json!([{"kind": "profile", "id": "profile", "operation": "upsert", "expected": null, "value": row}]);
    hydrate["firstLink"] = json!(true);
    sync_journal::write_sync_journal(&mut db, &hydrate).unwrap();
    assert_eq!(count(&db, "account_sync_journal"), 1);
    drop(hydrate);
    db.execute("DELETE FROM account_sync_journal", []).unwrap();
    let mut large = entry(&profile, 'b');
    large["padding"] = json!("x".repeat(256 * 1024 * 1024));
    assert_eq!(sync_journal::write_sync_journal(&mut db, &large).unwrap_err(), SAVE);
    assert_eq!(count(&db, "account_sync_journal"), 0);
    drop(db);
    remove(&path);
}

#[test]
fn the_tables_are_strict_and_check_their_keys_json_and_owner() {
    let path = database("checks");
    let (db, profile) = linked(&path);
    let journal = |key: &str, json: &str, owner: Option<&str>| {
        db.execute(
            "INSERT INTO account_sync_journal VALUES(?1,'hosted-one',?2,'m','b',?3,'2026-12-01T15:00:00Z')",
            params![owner, key, json],
        )
    };
    assert!(journal(&"a".repeat(63), "{}", Some(&profile)).is_err());
    assert!(journal(&"a".repeat(65), "{}", Some(&profile)).is_err());
    assert!(journal(&"a".repeat(64), "{not json", Some(&profile)).is_err());
    assert!(journal(&"a".repeat(64), "{}", Some("no-such-profile")).is_err());
    assert!(journal(&"a".repeat(64), "{}", None).is_err(), "a STRICT primary key is NOT NULL");
    assert!(db.execute("INSERT INTO account_sync_journal VALUES(?1,'hosted-one',?2,'m','b','{}',X'00')", params![profile, "a".repeat(64)]).is_err(), "a STRICT column refuses another type");
    journal(&"a".repeat(64), "{}", Some(&profile)).unwrap();

    let ledger = |operation: &str, fingerprint: &str, json: &str| {
        db.execute(
            "INSERT INTO occurrence_command_ledger VALUES(?1,?2,?3,?4,?5,'2026-12-01T15:00:00Z')",
            params![profile, COMMAND, operation, fingerprint, json],
        )
    };
    assert!(ledger("occurrence_delete", &"f".repeat(64), "{}").is_err());
    assert!(ledger("occurrence_status", &"f".repeat(63), "{}").is_err());
    assert!(ledger("occurrence_status", &"f".repeat(64), "{not json").is_err());
    for operation in ["occurrence_status", "parent_slot_status", "occurrence_done_at", "occurrence_not_done_reason", "occurrence_note", "time_session_start", "time_session_stop"] {
        db.execute("DELETE FROM occurrence_command_ledger", []).unwrap();
        ledger(operation, &"f".repeat(64), "{}").unwrap();
    }
    drop(db);
    remove(&path);
}

#[test]
fn completing_a_sync_clears_the_entry_in_the_same_transaction() {
    let path = database("complete");
    let (mut db, profile) = linked(&path);
    sync_journal::write_sync_journal(&mut db, &entry(&profile, 'c')).unwrap();
    // A stale completion rolls back: the entry stays for recovery.
    assert_eq!(complete(&mut db, &"f".repeat(64), 'c').unwrap_err(), "Account synchronization started from a stale baseline.");
    assert_eq!(count(&db, "account_sync_journal"), 1);
    // When the delete fails, the result is not recorded either: one commit.
    db.execute_batch("CREATE TEMP TRIGGER refuse_journal_delete BEFORE DELETE ON main.account_sync_journal BEGIN SELECT RAISE(ABORT, 'refused'); END;").unwrap();
    assert_eq!(complete(&mut db, BASELINE, 'c').unwrap_err(), SAVE);
    let baseline: String = db.query_row("SELECT baseline_fingerprint FROM account_sync_baselines", [], |row| row.get(0)).unwrap();
    assert_eq!(baseline, BASELINE);
    assert_eq!(count(&db, "mutation_outbox WHERE synced_at IS NOT NULL"), 0);
    assert_eq!(count(&db, "account_sync_journal"), 1);
    db.execute_batch("DROP TRIGGER temp.refuse_journal_delete;").unwrap();
    complete(&mut db, BASELINE, 'c').unwrap();
    assert_eq!(count(&db, "account_sync_journal"), 0);
    let baseline: String = db.query_row("SELECT baseline_fingerprint FROM account_sync_baselines", [], |row| row.get(0)).unwrap();
    assert_eq!(baseline, "c".repeat(64));
    drop(db);
    remove(&path);
}

fn finish_args(db: &Connection, profile: &str) -> Value {
    let id: String = db.query_row("SELECT id FROM categories WHERE name='Admin'", [], |row| row.get(0)).unwrap();
    let expected = crate::sync_apply::local_entity_value(
        db, profile, crate::sync_apply::AccountSyncEntityKind::Category, &id,
    ).unwrap().unwrap();
    let mut value = expected.clone();
    value["name"] = json!("Office");
    let baseline = json!({"entities": [{"kind": "category", "id": id, "value": value}]});
    json!({
        "profileId": profile, "hostedUserId": "hosted-one", "expectedBaselineFingerprint": BASELINE,
        "idempotencyKey": "b".repeat(64), "baselineFingerprint": "c".repeat(64),
        "baselineJson": baseline.to_string(), "outboxHighWater": 1, "completedAt": "2026-12-01T15:01:00Z",
        "localWrites": [{"kind": "category", "id": id, "operation": "upsert", "expected": expected, "value": value}],
        "dayNoteCheckpointKeys": ["d".repeat(64)], "logMark": 0, "rowHashes": ["1".repeat(64)],
        "cursor": {"epoch": "epoch-one", "seq": 5, "contract": 15},
    })
}

#[test]
fn full_finish_commits_writes_baseline_rows_cursor_and_matching_journal_cleanup_together() {
    let path = database("finish");
    let (mut db, profile) = linked(&path);
    let args = finish_args(&db, &profile);
    sync_journal::write_sync_journal(&mut db, &entry(&profile, 'b')).unwrap();
    account::stage_day_note_checkpoint(&db, "hosted-one", &json!({"idempotencyKey": "d".repeat(64)}), "2026-12-01T15:00:00Z").unwrap();
    // Reject the last statement, after both the rename and metadata changes.
    db.execute_batch("CREATE TEMP TRIGGER refuse_delete BEFORE DELETE ON main.account_sync_journal BEGIN SELECT RAISE(ABORT, 'refused'); END;").unwrap();
    assert_eq!(account::native_command(&mut db, "auth_finish_sync_journal", &args).unwrap_err(), SAVE);
    assert_eq!(count(&db, "categories WHERE name='Admin'"), 1);
    assert_eq!(count(&db, "account_sync_baselines WHERE baseline_json='{}'"), 1);
    assert_eq!(count(&db, "mutation_outbox WHERE synced_at IS NOT NULL"), 0);
    assert_eq!(count(&db, "account_sync_journal"), 1);
    assert_eq!(account::day_note_checkpoints(&db, "hosted-one").unwrap().len(), 1);
    db.execute_batch("DROP TRIGGER temp.refuse_delete;").unwrap();
    account::native_command(&mut db, "auth_finish_sync_journal", &args).unwrap();
    assert_eq!(count(&db, "categories WHERE name='Office'"), 1);
    assert_eq!(count(&db, "account_sync_journal"), 0);
    assert_eq!(count(&db, "mutation_outbox WHERE synced_at IS NOT NULL"), 1);
    assert!(account::day_note_checkpoints(&db, "hosted-one").unwrap().is_empty());
    let context = account::native_command(&mut db, "auth_read_sync_delta_context", &json!({"profileId": profile})).unwrap();
    assert_eq!(context["token"], args["baselineFingerprint"]);
    assert_eq!(context["cursor"], args["cursor"]);
    assert_eq!(context["baselineRowCount"], 1);
    assert_eq!(context["logKeys"], json!([]));
    drop(db);
    remove(&path);
}

#[test]
fn full_finish_refuses_stale_baselines_and_changed_targets_without_advancing_either_side() {
    let path = database("finish-cas");
    let (mut db, profile) = linked(&path);
    sync_journal::write_sync_journal(&mut db, &entry(&profile, 'b')).unwrap();
    let mut stale = finish_args(&db, &profile);
    let mut changed = stale.clone();
    stale["expectedBaselineFingerprint"] = json!("f".repeat(64));
    changed["localWrites"][0]["expected"]["name"] = json!("Earlier");
    for (args, message) in [
        (stale, "Account synchronization started from a stale baseline."),
        (changed, "A local record changed after sync planning."),
    ] {
        assert_eq!(account::native_command(&mut db, "auth_finish_sync_journal", &args).unwrap_err(), message);
        assert_eq!(count(&db, "categories WHERE name='Admin'"), 1);
        assert_eq!(count(&db, "account_sync_baselines WHERE baseline_json='{}'"), 1);
        assert_eq!(count(&db, "mutation_outbox WHERE synced_at IS NOT NULL"), 0);
        assert_eq!(count(&db, "account_sync_journal"), 1);
    }
    drop(db);
    remove(&path);
}

#[test]
fn neither_completion_deletes_another_attempts_journal() {
    let path = database("finish-other-key");
    let (mut db, profile) = linked(&path);
    let other = entry(&profile, 'f');
    sync_journal::write_sync_journal(&mut db, &other).unwrap();
    let args = finish_args(&db, &profile);
    account::native_command(&mut db, "auth_finish_sync_journal", &args).unwrap();
    assert_eq!(sync_journal::read_sync_journal(&db).unwrap(), Some(other.clone()));
    complete(&mut db, &"c".repeat(64), 'd').unwrap();
    assert_eq!(sync_journal::read_sync_journal(&db).unwrap(), Some(other));
    drop(db);
    remove(&path);
}

#[test]
fn disconnect_keeping_the_local_copy_deletes_the_entry_and_keeps_the_command_ledger() {
    let path = database("disconnect-keep");
    let (mut db, profile) = linked(&path);
    sync_journal::write_sync_journal(&mut db, &entry(&profile, 'a')).unwrap();
    record(&mut db, COMMAND, "occurrence_status", &"f".repeat(64), json!({"status": "completed"})).unwrap();
    assert_eq!(db::disconnect_keep_local_copy(&mut db).unwrap(), profile);
    assert_eq!(count(&db, "account_sync_journal"), 0);
    assert_eq!(count(&db, "occurrence_command_ledger"), 1);
    drop(db);
    remove(&path);
}

#[test]
fn removing_the_account_data_removes_the_profile_and_its_entry_and_ledger_by_cascade() {
    let path = database("disconnect-remove");
    let (mut db, profile) = linked(&path);
    sync_journal::write_sync_journal(&mut db, &entry(&profile, 'a')).unwrap();
    record(&mut db, COMMAND, "occurrence_status", &"f".repeat(64), json!({"status": "completed"})).unwrap();
    let fresh = db::disconnect_remove_account_data(&mut db).unwrap();
    assert_ne!(fresh, profile);
    assert_eq!(count(&db, "account_sync_journal"), 0);
    assert_eq!(count(&db, "occurrence_command_ledger"), 0);
    // The fresh profile starts with an empty ledger.
    assert_eq!(command_ledger::read_occurrence_command(&db, COMMAND).unwrap(), None);
    drop(db);
    remove(&path);
}

#[test]
fn the_command_ledger_reads_a_record_and_the_first_record_of_an_id_wins_across_a_reopen() {
    let path = database("ledger");
    let mut db = db::open(&path).unwrap();
    assert_eq!(command_ledger::read_occurrence_command(&db, COMMAND).unwrap(), None);
    let outcome = json!({"result": {"status": "completed", "events": [1, 2.5, null]}, "timezone": "UTC"});
    record(&mut db, COMMAND, "occurrence_status", &"f".repeat(64), outcome.clone()).unwrap();
    let first = json!({"operation": "occurrence_status", "requestFingerprint": "f".repeat(64), "outcome": outcome});
    assert_eq!(command_ledger::read_occurrence_command(&db, COMMAND).unwrap(), Some(first.clone()));
    // A second record of the id changes nothing, whatever it holds.
    record(&mut db, COMMAND, "occurrence_note", &"e".repeat(64), json!({"note": "other"})).unwrap();
    drop(db);
    let mut db = db::open(&path).unwrap();
    assert_eq!(command_ledger::read_occurrence_command(&db, COMMAND).unwrap(), Some(first));
    assert_eq!(count(&db, "occurrence_command_ledger"), 1);
    // Another id is its own record.
    let other = "55555555-5555-4555-8555-555555555555";
    record(&mut db, other, "time_session_stop", &"d".repeat(64), json!(null)).unwrap();
    assert_eq!(command_ledger::read_occurrence_command(&db, other).unwrap().unwrap()["outcome"], Value::Null);
    drop(db);
    remove(&path);
}

#[test]
fn the_command_ledger_refuses_an_unknown_operation_a_short_fingerprint_and_an_id_that_is_not_a_uuid() {
    let path = database("ledger-refusals");
    let mut db = db::open(&path).unwrap();
    let unknown = record(&mut db, COMMAND, "occurrence_delete", &"f".repeat(64), json!({})).unwrap_err();
    assert!(unknown.contains("CHECK constraint failed"), "{unknown}");
    let short = record(&mut db, COMMAND, "occurrence_status", &"f".repeat(63), json!({})).unwrap_err();
    assert!(short.contains("CHECK constraint failed"), "{short}");
    assert_eq!(record(&mut db, "not-a-uuid", "occurrence_status", &"f".repeat(64), json!({})).unwrap_err(), "A local identifier must be a UUID.");
    assert_eq!(command_ledger::read_occurrence_command(&db, "not-a-uuid").unwrap_err(), "A local identifier must be a UUID.");
    assert_eq!(count(&db, "occurrence_command_ledger"), 0);
    drop(db);
    remove(&path);
}

#[test]
fn concurrent_records_of_one_id_keep_exactly_one_outcome() {
    let path = database("ledger-concurrency");
    drop(db::open(&path).unwrap());
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
    let threads = (0..8)
        .map(|index| {
            let (path, barrier) = (path.clone(), barrier.clone());
            std::thread::spawn(move || {
                let mut db = db::connect(&path).unwrap();
                barrier.wait();
                record(&mut db, COMMAND, "occurrence_status", &"f".repeat(64), json!({"writer": index}))
            })
        })
        .collect::<Vec<_>>();
    for thread in threads {
        thread.join().unwrap().unwrap();
    }
    let db = db::open(&path).unwrap();
    assert_eq!(count(&db, "occurrence_command_ledger"), 1);
    let kept = command_ledger::read_occurrence_command(&db, COMMAND).unwrap().unwrap();
    assert!((0..8).contains(&kept["outcome"]["writer"].as_i64().unwrap()));
    drop(db);
    remove(&path);
}

#[test]
fn the_contract_line_protocol_reaches_every_new_command() {
    let path = database("native");
    let (mut db, profile) = linked(&path);
    let call = |db: &mut Connection, command: &str, args: Value| invoke_json(db, &format!(r#"{{"nativeCommand":"{command}","args":{args}}}"#));
    let written = entry(&profile, 'a');
    assert_eq!(call(&mut db, "auth_write_sync_journal", json!({"entry": written})), json!({"result": null}));
    assert_eq!(call(&mut db, "auth_read_sync_journal", json!({})), json!({"result": written}));
    assert_eq!(call(&mut db, "auth_clear_sync_journal", json!({"idempotencyKey": "a".repeat(64)})), json!({"result": null}));
    assert_eq!(call(&mut db, "auth_read_sync_journal", json!({})), json!({"result": null}));
    assert_eq!(call(&mut db, "auth_clear_sync_journal", json!({})), json!({"error": "The contract command lacks idempotencyKey."}));
    assert_eq!(call(&mut db, "occurrence_command_read", json!({"commandId": COMMAND})), json!({"result": null}));
    let recorded = json!({"commandId": COMMAND, "operation": "occurrence_note", "requestFingerprint": "f".repeat(64), "outcome": {"note": "Mine"}});
    assert_eq!(call(&mut db, "occurrence_command_record", recorded), json!({"result": null}));
    assert_eq!(
        call(&mut db, "occurrence_command_read", json!({"commandId": COMMAND})),
        json!({"result": {"operation": "occurrence_note", "requestFingerprint": "f".repeat(64), "outcome": {"note": "Mine"}}})
    );
    drop(db);
    remove(&path);
}

/// Every row of every table but the migration ledger and the two new tables.
fn rows(db: &Connection) -> BTreeMap<String, Vec<String>> {
    let tables = db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('schema_migrations','account_sync_journal','occurrence_command_ledger') ORDER BY name")
        .unwrap()
        .query_map([], |row| row.get::<_, String>(0))
        .unwrap()
        .collect::<rusqlite::Result<Vec<_>>>()
        .unwrap();
    tables
        .into_iter()
        .map(|table| {
            let mut statement = db.prepare(&format!("SELECT * FROM \"{table}\"")).unwrap();
            let columns = statement.column_count();
            let mut values = statement
                .query_map([], |row| Ok((0..columns).map(|index| format!("{:?}", row.get_ref(index).unwrap())).collect::<Vec<_>>().join("|")))
                .unwrap()
                .collect::<rusqlite::Result<Vec<_>>>()
                .unwrap();
            values.sort();
            (table, values)
        })
        .collect()
}

#[test]
fn a_schema_33_database_upgrades_to_34_in_place_and_keeps_every_row() {
    let path = database("upgrade");
    {
        let mut old = db::connect(&path).unwrap();
        db::migrate(&mut old, &db::MIGRATIONS[..33]).unwrap();
        assert_eq!(db::schema_version(&old).unwrap(), 33);
        db::seed(&mut old).unwrap();
        let profile = db::profile(&old).unwrap().id;
        old.execute("INSERT INTO account_link_metadata VALUES(?1,'hosted-one','one@example.test','2026-12-01T00:00:00Z')", [&profile]).unwrap();
        old.execute("INSERT INTO account_sync_baselines VALUES(?1,'hosted-one','import',?2,?2,?2,?2,'{}',NULL,'2026-12-01T00:00:00Z')", params![profile, BASELINE]).unwrap();
        old.execute("INSERT INTO sync_cursors VALUES(?1,'account-sync',?2,'2026-12-01T00:00:00Z')", params![profile, BASELINE]).unwrap();
        old.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES('60000000-0000-4000-8000-000000000001',?1,NULL,'Walk',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-12-01T00:00:00Z','2026-12-01T00:00:00Z',NULL,NULL)", [&profile]).unwrap();
    }
    let before = {
        let old = db::connect(&path).unwrap();
        assert!(!rows(&old).values().all(Vec::is_empty));
        (rows(&old), old.query_row("SELECT count(*) FROM schema_migrations", [], |row| row.get::<_, i64>(0)).unwrap())
    };
    assert_eq!(before.1, 33);
    // Migration 0035 (Ticket 410) changes account_sync_baselines, so this upgrade stops at 34;
    // delta_tests covers 34 to 35.
    let mut upgraded = db::connect(&path).unwrap();
    db::migrate(&mut upgraded, &db::MIGRATIONS[..34]).unwrap();
    assert_eq!(db::schema_version(&upgraded).unwrap(), 34);
    assert_eq!(rows(&upgraded), before.0);
    assert_eq!(count(&upgraded, "account_sync_journal"), 0);
    assert_eq!(count(&upgraded, "occurrence_command_ledger"), 0);
    // The upgraded schema is exactly a new store's, with every migration recorded.
    db::validate_backup(&upgraded).unwrap();
    drop(upgraded);
    remove(&path);
}
