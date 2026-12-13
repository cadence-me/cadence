//! Ticket 410 part B: the Tauri commands of the delta store commands
//! (`docs/plans/2026-12-10-incremental-delta-sync.md` §5.3). Each takes the camelCase
//! arguments of its port method and hands them to `delta::native_command` in the shared store
//! crate (`crates/cadence-local-store/src/delta.rs`), the function the contract harness and the
//! C ABI call, so the three parse and run one command the same way.

use crate::local_store::{delta, LocalStore};
use serde_json::{json, Map, Value};
use tauri::State;

fn run(store: &State<'_, LocalStore>, command: &str, args: Value) -> Result<Value, String> {
    let mut db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    delta::native_command(&mut db, command, &args)
        .unwrap_or_else(|| Err(format!("Unexpected contract command: {command}")))
}

#[tauri::command]
pub fn auth_read_sync_delta_context(store: State<'_, LocalStore>, profile_id: String) -> Result<Value, String> {
    run(&store, "auth_read_sync_delta_context", json!({ "profileId": profile_id }))
}

#[tauri::command]
pub fn auth_sync_lookups(store: State<'_, LocalStore>, profile_id: String, lookups: Value) -> Result<Value, String> {
    run(&store, "auth_sync_lookups", json!({ "profileId": profile_id, "lookups": lookups }))
}

#[tauri::command]
pub fn auth_read_sync_rows(
    store: State<'_, LocalStore>,
    profile_id: String,
    keys: Value,
    since_mark: i64,
) -> Result<Value, String> {
    run(&store, "auth_read_sync_rows", json!({ "profileId": profile_id, "keys": keys, "sinceMark": since_mark }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn auth_apply_account_sync_delta(
    store: State<'_, LocalStore>,
    profile_id: String,
    hosted_user_id: String,
    expected_token: String,
    expected_cursor: Value,
    local_writes: Value,
    log_mark: i64,
    working_keys: Value,
    baseline_rows: Value,
    cursor: Value,
    token: String,
    outbox_high_water: i64,
    completed_at: String,
) -> Result<(), String> {
    run(&store, "auth_apply_account_sync_delta", json!({
        "profileId": profile_id, "hostedUserId": hosted_user_id, "expectedToken": expected_token,
        "expectedCursor": expected_cursor, "localWrites": local_writes, "logMark": log_mark,
        "workingKeys": working_keys, "baselineRows": baseline_rows, "cursor": cursor, "token": token,
        "outboxHighWater": outbox_high_water, "completedAt": completed_at,
    }))
    .map(|_| ())
}

#[tauri::command]
pub fn auth_advance_sync_cursor(
    store: State<'_, LocalStore>,
    expected_token: String,
    expected_cursor: Value,
    cursor: Value,
) -> Result<(), String> {
    run(&store, "auth_advance_sync_cursor", json!({
        "expectedToken": expected_token, "expectedCursor": expected_cursor, "cursor": cursor,
    }))
    .map(|_| ())
}

#[tauri::command]
pub fn auth_record_sync_lost_reply(
    store: State<'_, LocalStore>,
    expected_token: String,
    baseline_rows: Value,
    outbox_high_water: i64,
    completed_at: Option<String>,
) -> Result<(), String> {
    run(&store, "auth_record_sync_lost_reply", json!({
        "expectedToken": expected_token, "baselineRows": baseline_rows,
        "outboxHighWater": outbox_high_water, "completedAt": completed_at,
    }))
    .map(|_| ())
}

#[tauri::command]
pub fn auth_read_sync_baseline_hashes(store: State<'_, LocalStore>, profile_id: String) -> Result<Value, String> {
    run(&store, "auth_read_sync_baseline_hashes", json!({ "profileId": profile_id }))
}

#[tauri::command]
pub fn auth_append_sync_log(store: State<'_, LocalStore>, keys: Value, audited_at: String) -> Result<(), String> {
    run(&store, "auth_append_sync_log", json!({ "keys": keys, "auditedAt": audited_at })).map(|_| ())
}

#[tauri::command]
pub fn auth_record_sync_check(
    store: State<'_, LocalStore>,
    force_full: Option<bool>,
    digest_checked_at: Option<String>,
) -> Result<(), String> {
    let mut args = Map::new();
    args.insert("forceFull".into(), Value::Bool(force_full.unwrap_or(false)));
    args.insert("digestCheckedAt".into(), digest_checked_at.map_or(Value::Null, Value::String));
    run(&store, "auth_record_sync_check", Value::Object(args)).map(|_| ())
}
