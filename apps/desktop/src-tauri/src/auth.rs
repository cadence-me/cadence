use crate::local_store::LocalStore;
use rusqlite::{OptionalExtension, TransactionBehavior};
use std::ffi::{c_char, CStr, CString};
use tauri::State;

const ALLOWED_KEYS: &[&str] = &[
    "supabase-session",
    "supabase-pkce",
    "pending-state",
    "pending-calendar-state",
    "pending-ai-calendar-state",
    "pending-calendar-agent-state",
    "pending-outlook-calendar-attempt",
];

#[cfg(target_os = "macos")]
extern "C" {
    fn cadence_auth_open_url(value: *const c_char) -> bool;
    fn cadence_auth_secret_set(key: *const c_char, value: *const c_char) -> bool;
    fn cadence_auth_secret_get(key: *const c_char) -> *mut c_char;
    fn cadence_auth_secret_remove(key: *const c_char) -> bool;
    fn cadence_auth_free(value: *mut c_char);
}

// Cadence ships only for macOS, where `native/auth.m` provides the functions above. Other
// hosts build the crate for tests and the contract harness: there the browser and the
// Keychain are unavailable, so every call fails the way a refused native call does.
#[cfg(not(target_os = "macos"))]
unsafe fn cadence_auth_open_url(_value: *const c_char) -> bool {
    false
}
#[cfg(not(target_os = "macos"))]
unsafe fn cadence_auth_secret_set(_key: *const c_char, _value: *const c_char) -> bool {
    false
}
#[cfg(not(target_os = "macos"))]
unsafe fn cadence_auth_secret_get(_key: *const c_char) -> *mut c_char {
    std::ptr::null_mut()
}
#[cfg(not(target_os = "macos"))]
unsafe fn cadence_auth_secret_remove(_key: *const c_char) -> bool {
    false
}
#[cfg(not(target_os = "macos"))]
unsafe fn cadence_auth_free(_value: *mut c_char) {}

/// Keychain items (same service) that only native code reads and writes. The webview
/// secret commands refuse these names, so ChatGPT tokens never cross the IPC boundary
/// (Ticket 297).
pub(crate) const NATIVE_ONLY_KEYS: &[&str] = &["chatgpt-installation", "chatgpt-session"];

fn key(value: &str) -> Result<CString, String> {
    if !ALLOWED_KEYS.contains(&value) {
        return Err("Unknown secure storage key.".into());
    }
    CString::new(value).map_err(|_| "Invalid secure storage key.".into())
}

fn native_key(value: &str) -> Result<CString, String> {
    if !NATIVE_ONLY_KEYS.contains(&value) {
        return Err("Unknown secure storage key.".into());
    }
    CString::new(value).map_err(|_| "Invalid secure storage key.".into())
}

/// Opens an HTTPS URL in the system browser.
pub(crate) fn open_https_url(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") || url.len() > 8192 {
        return Err("Cadence refused an invalid authentication URL.".into());
    }
    let value = CString::new(url).map_err(|_| "Cadence refused an invalid authentication URL.")?;
    if unsafe { cadence_auth_open_url(value.as_ptr()) } {
        Ok(())
    } else {
        Err("The system browser could not open.".into())
    }
}

#[tauri::command]
pub fn auth_open_url(url: String) -> Result<(), String> {
    open_https_url(&url)
}

fn secret_get(name: &CString) -> Option<String> {
    let pointer = unsafe { cadence_auth_secret_get(name.as_ptr()) };
    if pointer.is_null() {
        return None;
    }
    let value = unsafe { CStr::from_ptr(pointer).to_string_lossy().into_owned() };
    unsafe { cadence_auth_free(pointer) };
    Some(value)
}

fn secret_set(name: &CString, value: String) -> Result<(), String> {
    if value.len() > 64 * 1024 {
        return Err("The authentication session is too large.".into());
    }
    let value = CString::new(value).map_err(|_| "The authentication session is invalid.")?;
    if unsafe { cadence_auth_secret_set(name.as_ptr(), value.as_ptr()) } {
        Ok(())
    } else {
        Err("macOS Keychain did not save the authentication session.".into())
    }
}

fn secret_remove(name: &CString) -> Result<(), String> {
    if unsafe { cadence_auth_secret_remove(name.as_ptr()) } {
        Ok(())
    } else {
        Err("macOS Keychain did not remove the authentication session.".into())
    }
}

#[tauri::command]
pub fn auth_secret_get(name: String) -> Result<Option<String>, String> {
    Ok(secret_get(&key(&name)?))
}

#[tauri::command]
pub fn auth_secret_set(name: String, value: String) -> Result<(), String> {
    secret_set(&key(&name)?, value)
}

#[tauri::command]
pub fn auth_secret_remove(name: String) -> Result<(), String> {
    secret_remove(&key(&name)?)
}

pub(crate) fn native_secret_get(name: &str) -> Result<Option<String>, String> {
    Ok(secret_get(&native_key(name)?))
}

pub(crate) fn native_secret_set(name: &str, value: String) -> Result<(), String> {
    secret_set(&native_key(name)?, value)
}

pub(crate) fn native_secret_remove(name: &str) -> Result<(), String> {
    secret_remove(&native_key(name)?)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMetadata {
    local_profile_id: String,
    hosted_user_id: String,
    email: Option<String>,
    authenticated_at: String,
}

#[tauri::command]
pub fn auth_account_metadata(
    store: State<'_, LocalStore>,
) -> Result<Option<AccountMetadata>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    read_account_metadata(&db)
}

fn read_account_metadata(db: &rusqlite::Connection) -> Result<Option<AccountMetadata>, String> {
    db.query_row(
        "SELECT local_profile_id,hosted_user_id,email,authenticated_at FROM account_link_metadata LIMIT 1",
        [],
        |row| Ok(AccountMetadata { local_profile_id: row.get(0)?, hosted_user_id: row.get(1)?, email: row.get(2)?, authenticated_at: row.get(3)? }),
    ).optional().map_err(|_| "Account metadata could not be read.".into())
}

#[tauri::command]
pub fn auth_record_account_metadata(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
    email: Option<String>,
    authenticated_at: String,
) -> Result<(), String> {
    validate_account_metadata(&hosted_user_id, email.as_ref())?;
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    record_account_metadata(&db, hosted_user_id, email, authenticated_at)
}

#[tauri::command]
pub fn auth_clear_account_metadata(store: State<'_, LocalStore>) -> Result<(), String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    db.execute_batch("BEGIN IMMEDIATE; DELETE FROM account_first_link_attempts; DELETE FROM account_link_metadata; COMMIT;").map_err(|_| "Account metadata could not be cleared.".to_string())?;
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstLinkBaseline {
    hosted_user_id: String,
    idempotency_key: String,
    baseline_fingerprint: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSyncContext {
    hosted_user_id: String,
    baseline_fingerprint: String,
    baseline_json: String,
    outbox_high_water: i64,
    tombstones: Vec<AccountSyncTombstone>,
    day_note_checkpoints: Vec<serde_json::Value>,
}

const DAY_NOTE_CURSOR: &str = "account-sync/day-notes/";

fn day_note_checkpoints(
    db: &rusqlite::Connection,
    hosted_user_id: &str,
) -> Result<Vec<serde_json::Value>, String> {
    let prefix = format!("{DAY_NOTE_CURSOR}{hosted_user_id}/");
    let mut query = db.prepare("SELECT c.value FROM sync_cursors c JOIN account_link_metadata l ON l.local_profile_id=c.user_id WHERE l.hosted_user_id=?1 AND instr(c.name,?2)=1 ORDER BY c.name")
        .map_err(|_| "Day note synchronization state could not be read.")?;
    let rows = query
        .query_map(rusqlite::params![hosted_user_id, prefix], |row| {
            row.get::<_, String>(0)
        })
        .map_err(|_| "Day note synchronization state could not be read.")?;
    rows.map(|row| {
        serde_json::from_str(&row.map_err(|_| "Day note synchronization state could not be read.")?)
            .map_err(|_| "Day note synchronization state is invalid.".into())
    })
    .collect()
}

#[tauri::command]
pub fn auth_read_day_note_checkpoints(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    day_note_checkpoints(&db, &hosted_user_id)
}

#[tauri::command]
pub fn auth_stage_day_note_checkpoint(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
    checkpoint: serde_json::Value,
    attempted_at: String,
) -> Result<(), String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    stage_day_note_checkpoint(&db, &hosted_user_id, &checkpoint, &attempted_at)
}

fn stage_day_note_checkpoint(
    db: &rusqlite::Connection,
    hosted_user_id: &str,
    checkpoint: &serde_json::Value,
    attempted_at: &str,
) -> Result<(), String> {
    let key = checkpoint["idempotencyKey"]
        .as_str()
        .ok_or("Invalid day note synchronization key.")?;
    if key.len() != 64 || !key.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Invalid day note synchronization key.".into());
    }
    let changed = db.execute("INSERT INTO sync_cursors(user_id,name,value,updated_at)
        SELECT local_profile_id,?2,?3,?4 FROM account_link_metadata WHERE hosted_user_id=?1
        ON CONFLICT(user_id,name) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        rusqlite::params![hosted_user_id,format!("{DAY_NOTE_CURSOR}{hosted_user_id}/{key}"),checkpoint.to_string(),attempted_at])
        .map_err(|_| "Day note synchronization state could not be saved.")?;
    if changed == 0 {
        return Err("The linked account changed before synchronization.".into());
    }
    Ok(())
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountSyncTombstone {
    entity_type: String,
    entity_id: String,
    deleted_at: String,
    mutation_id: String,
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstLinkAttempt {
    attempt_id: String,
    local_fingerprint: String,
    hosted_fingerprint: String,
    pre_attempt_baseline_json: String,
}

#[tauri::command]
pub fn auth_begin_first_link(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
    choice: String,
    attempt_id: String,
    local_fingerprint: String,
    hosted_fingerprint: String,
    pre_attempt_baseline_json: String,
    created_at: String,
) -> Result<FirstLinkAttempt, String> {
    validate_first_link(
        &choice,
        &attempt_id,
        &local_fingerprint,
        &hosted_fingerprint,
        &pre_attempt_baseline_json,
    )?;
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    begin_first_link(
        &db,
        hosted_user_id,
        choice,
        attempt_id,
        local_fingerprint,
        hosted_fingerprint,
        pre_attempt_baseline_json,
        created_at,
    )
}

fn validate_first_link(
    choice: &str,
    attempt_id: &str,
    local_fingerprint: &str,
    hosted_fingerprint: &str,
    pre_attempt_baseline_json: &str,
) -> Result<(), String> {
    if !["import", "ignore", "hydrate"].contains(&choice)
        || attempt_id.is_empty()
        || attempt_id.len() > 128
        || [local_fingerprint, hosted_fingerprint]
            .iter()
            .any(|value| value.len() != 64)
        || pre_attempt_baseline_json.len() > 64 * 1024 * 1024
        || serde_json::from_str::<serde_json::Value>(pre_attempt_baseline_json).is_err()
    {
        return Err("Account link attempt is invalid.".into());
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn begin_first_link(
    db: &rusqlite::Connection,
    hosted_user_id: String,
    choice: String,
    attempt_id: String,
    local_fingerprint: String,
    hosted_fingerprint: String,
    pre_attempt_baseline_json: String,
    created_at: String,
) -> Result<FirstLinkAttempt, String> {
    let profile: String = db
        .query_row("SELECT id FROM profiles LIMIT 1", [], |row| row.get(0))
        .map_err(|_| "The local profile is unavailable.")?;
    let mapped: Option<String> = db
        .query_row(
            "SELECT hosted_user_id FROM account_link_metadata WHERE local_profile_id=?1",
            [&profile],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "Account metadata could not be read.")?;
    if mapped.as_deref() != Some(hosted_user_id.as_str()) {
        return Err("Account link attempt does not match the authenticated account.".into());
    }
    db.execute("INSERT INTO account_first_link_attempts(local_profile_id,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at,pre_attempt_baseline_json) VALUES(?1,?2,?3,?4,?5,?6,?7,?8) ON CONFLICT(local_profile_id) DO NOTHING", rusqlite::params![profile,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at,pre_attempt_baseline_json]).map_err(|_| "Account link attempt could not be saved.".to_string())?;
    db.execute("UPDATE account_first_link_attempts SET pre_attempt_baseline_json=?1 WHERE local_profile_id=?2 AND hosted_user_id=?3 AND choice=?4 AND local_fingerprint=?5 AND pre_attempt_baseline_json IS NULL",
        rusqlite::params![pre_attempt_baseline_json,profile,hosted_user_id,choice,local_fingerprint]).map_err(|_| "Account link attempt could not be saved.".to_string())?;
    read_first_link_attempt(db, &profile, &hosted_user_id, &choice)
}

fn read_first_link_attempt(
    db: &rusqlite::Connection,
    profile: &str,
    hosted_user_id: &str,
    choice: &str,
) -> Result<FirstLinkAttempt, String> {
    let saved: Option<(String,String,String,Option<String>)> = db.query_row("SELECT attempt_id,local_fingerprint,hosted_fingerprint,pre_attempt_baseline_json FROM account_first_link_attempts WHERE local_profile_id=?1 AND hosted_user_id=?2 AND choice=?3", rusqlite::params![profile,hosted_user_id,choice], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?,row.get(3)?))).optional().map_err(|_| "Account link attempt could not be read.".to_string())?;
    let Some((attempt_id, local_fingerprint, hosted_fingerprint, Some(pre_attempt_baseline_json))) =
        saved
    else {
        return Err("The pending account link predates safe retry. Cancel the account link and start it again.".into());
    };
    Ok(FirstLinkAttempt {
        attempt_id,
        local_fingerprint,
        hosted_fingerprint,
        pre_attempt_baseline_json,
    })
}

#[tauri::command]
pub fn auth_first_link_baseline(
    store: State<'_, LocalStore>,
) -> Result<Option<FirstLinkBaseline>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    first_link_baseline(&db)
}

fn first_link_baseline(db: &rusqlite::Connection) -> Result<Option<FirstLinkBaseline>, String> {
    db.query_row("SELECT hosted_user_id,idempotency_key,baseline_fingerprint FROM account_sync_baselines LIMIT 1", [], |row| Ok(FirstLinkBaseline { hosted_user_id: row.get(0)?, idempotency_key: row.get(1)?, baseline_fingerprint: row.get(2)? }))
      .optional().map_err(|_| "Account baseline could not be read.".into())
}

#[tauri::command]
pub fn auth_account_sync_context(
    store: State<'_, LocalStore>,
) -> Result<Option<AccountSyncContext>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account_sync_context(&db)
}

fn account_sync_context(db: &rusqlite::Connection) -> Result<Option<AccountSyncContext>, String> {
    let baseline: Option<(String, String, String)> = db.query_row(
        "SELECT hosted_user_id,baseline_fingerprint,baseline_json FROM account_sync_baselines LIMIT 1", [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    ).optional().map_err(|_| "Account synchronization state could not be read.")?;
    let Some((hosted_user_id, baseline_fingerprint, baseline_json)) = baseline else {
        return Ok(None);
    };
    let outbox_high_water = db
        .query_row(
            "SELECT coalesce(max(sequence),0) FROM mutation_outbox WHERE synced_at IS NULL",
            [],
            |row| row.get(0),
        )
        .map_err(|_| "Account synchronization state could not be read.")?;
    let mut statement = db.prepare("SELECT entity_type,entity_id,deleted_at,mutation_id FROM tombstones ORDER BY entity_type,entity_id")
        .map_err(|_| "Account synchronization state could not be read.")?;
    let tombstones = statement
        .query_map([], |row| {
            Ok(AccountSyncTombstone {
                entity_type: row.get(0)?,
                entity_id: row.get(1)?,
                deleted_at: row.get(2)?,
                mutation_id: row.get(3)?,
            })
        })
        .map_err(|_| "Account synchronization state could not be read.")?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| "Account synchronization state could not be read.")?;
    let day_note_checkpoints = day_note_checkpoints(db, &hosted_user_id)?;
    Ok(Some(AccountSyncContext {
        hosted_user_id,
        baseline_fingerprint,
        baseline_json,
        outbox_high_water,
        tombstones,
        day_note_checkpoints,
    }))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn auth_complete_account_sync(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
    expected_baseline_fingerprint: String,
    idempotency_key: String,
    baseline_fingerprint: String,
    baseline_json: String,
    outbox_high_water: i64,
    completed_at: String,
    day_note_checkpoint_keys: Option<Vec<String>>,
) -> Result<(), String> {
    let mut db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    complete_account_sync(
        &mut db,
        hosted_user_id,
        expected_baseline_fingerprint,
        idempotency_key,
        baseline_fingerprint,
        baseline_json,
        outbox_high_water,
        completed_at,
        &day_note_checkpoint_keys.unwrap_or_default(),
    )
}

#[allow(clippy::too_many_arguments)]
fn complete_account_sync(
    db: &mut rusqlite::Connection,
    hosted_user_id: String,
    expected_baseline_fingerprint: String,
    idempotency_key: String,
    baseline_fingerprint: String,
    baseline_json: String,
    outbox_high_water: i64,
    completed_at: String,
    day_note_checkpoint_keys: &[String],
) -> Result<(), String> {
    if baseline_json.len() > 64 * 1024 * 1024
        || outbox_high_water < 0
        || [
            &expected_baseline_fingerprint,
            &idempotency_key,
            &baseline_fingerprint,
        ]
        .iter()
        .any(|value| value.len() != 64)
        || serde_json::from_str::<serde_json::Value>(&baseline_json).is_err()
    {
        return Err("Account synchronization result is invalid.".into());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| "Account synchronization state could not be saved.")?;
    let profile: String = tx
        .query_row("SELECT id FROM profiles LIMIT 1", [], |row| row.get(0))
        .map_err(|_| "The local profile is unavailable.")?;
    let current: Option<(String, String)> = tx.query_row("SELECT hosted_user_id,baseline_fingerprint FROM account_sync_baselines WHERE local_profile_id=?1", [&profile], |row| Ok((row.get(0)?,row.get(1)?)))
        .optional().map_err(|_| "Account synchronization state could not be read.")?;
    if current.as_ref() != Some(&(hosted_user_id.clone(), expected_baseline_fingerprint)) {
        return Err("Account synchronization started from a stale baseline.".into());
    }
    tx.execute("UPDATE account_sync_baselines SET idempotency_key=?2,local_fingerprint=?3,hosted_fingerprint=?3,baseline_fingerprint=?3,baseline_json=?4,completed_at=?5 WHERE local_profile_id=?1",
        rusqlite::params![profile,idempotency_key,baseline_fingerprint,baseline_json,completed_at]).map_err(|_| "Account synchronization state could not be saved.")?;
    tx.execute("UPDATE mutation_outbox SET synced_at=?2 WHERE user_id=?1 AND sequence<=?3 AND synced_at IS NULL", rusqlite::params![profile,completed_at,outbox_high_water])
        .map_err(|_| "Account synchronization state could not be saved.")?;
    tx.execute("DELETE FROM tombstones WHERE user_id=?1 AND mutation_id IN (SELECT mutation_id FROM mutation_outbox WHERE user_id=?1 AND sequence<=?2 AND synced_at IS NOT NULL)", rusqlite::params![profile,outbox_high_water])
        .map_err(|_| "Account synchronization state could not be saved.")?;
    tx.execute("INSERT INTO sync_cursors(user_id,name,value,updated_at) VALUES(?1,'account-sync',?2,?3) ON CONFLICT(user_id,name) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        rusqlite::params![profile,baseline_fingerprint,completed_at]).map_err(|_| "Account synchronization state could not be saved.")?;
    clear_day_note_checkpoints(
        &tx,
        &profile,
        &hosted_user_id,
        &idempotency_key,
        day_note_checkpoint_keys,
    )?;
    tx.commit()
        .map_err(|_| "Account synchronization state could not be saved.".to_string())
}

pub(crate) fn clear_day_note_checkpoints(
    db: &rusqlite::Connection,
    profile: &str,
    hosted_user_id: &str,
    applied_key: &str,
    observed_keys: &[String],
) -> Result<(), String> {
    let mut delete = db
        .prepare_cached("DELETE FROM sync_cursors WHERE user_id=?1 AND name=?2")
        .map_err(|_| "Day note synchronization state could not be cleared.")?;
    for key in std::iter::once(applied_key).chain(observed_keys.iter().map(String::as_str)) {
        delete
            .execute(rusqlite::params![
                profile,
                format!("{DAY_NOTE_CURSOR}{hosted_user_id}/{key}")
            ])
            .map_err(|_| "Day note synchronization state could not be cleared.")?;
    }
    Ok(())
}

fn validate_account_metadata(hosted_user_id: &str, email: Option<&String>) -> Result<(), String> {
    if hosted_user_id.is_empty()
        || hosted_user_id.len() > 128
        || email.is_some_and(|value| value.len() > 320)
    {
        return Err("Account metadata is invalid.".into());
    }
    Ok(())
}

fn record_account_metadata(
    db: &rusqlite::Connection,
    hosted_user_id: String,
    email: Option<String>,
    authenticated_at: String,
) -> Result<(), String> {
    let profile: String = db
        .query_row("SELECT id FROM profiles LIMIT 1", [], |row| row.get(0))
        .map_err(|_| "The local profile is unavailable.")?;
    let existing: Option<String> = db
        .query_row(
            "SELECT hosted_user_id FROM account_link_metadata WHERE local_profile_id=?1",
            [&profile],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| "Account metadata could not be read.")?;
    if existing.as_deref().is_some_and(|id| id != hosted_user_id) {
        return Err(
            "Disconnect the current account before signing in with a different account.".into(),
        );
    }
    db.execute(
        "INSERT INTO account_link_metadata(local_profile_id,hosted_user_id,email,authenticated_at) VALUES(?1,?2,?3,?4) ON CONFLICT(local_profile_id) DO UPDATE SET email=excluded.email,authenticated_at=excluded.authenticated_at WHERE account_link_metadata.hosted_user_id=excluded.hosted_user_id",
        rusqlite::params![profile, hosted_user_id, email, authenticated_at],
    ).map_err(|_| "Account metadata could not be saved.".to_string())?;
    Ok(())
}

/// The contract harness has no Tauri runtime. It reaches the account link and
/// synchronization commands here, through the functions the commands above call, so a
/// multi-device test keeps its baseline, outbox and tombstones in the real SQLite store.
#[cfg(feature = "contract-harness")]
pub(crate) fn contract_command(
    db: &mut rusqlite::Connection,
    command: &str,
    args: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let text = |name: &str| {
        args[name]
            .as_str()
            .map(str::to_owned)
            .ok_or_else(|| format!("The contract command lacks {name}."))
    };
    let serialized = |value: Result<serde_json::Value, serde_json::Error>| {
        value.map_err(|_| "The contract result could not be serialized.".to_string())
    };
    match command {
        "auth_account_metadata" => serialized(serde_json::to_value(read_account_metadata(db)?)),
        "auth_record_account_metadata" => {
            let email = args["email"].as_str().map(str::to_owned);
            let hosted_user_id = text("hostedUserId")?;
            validate_account_metadata(&hosted_user_id, email.as_ref())?;
            record_account_metadata(db, hosted_user_id, email, text("authenticatedAt")?)?;
            Ok(serde_json::Value::Null)
        }
        "auth_read_day_note_checkpoints" => Ok(serde_json::Value::Array(day_note_checkpoints(
            db,
            &text("hostedUserId")?,
        )?)),
        "auth_stage_day_note_checkpoint" => {
            stage_day_note_checkpoint(
                db,
                &text("hostedUserId")?,
                &args["checkpoint"],
                &text("attemptedAt")?,
            )?;
            Ok(serde_json::Value::Null)
        }
        "auth_begin_first_link" => {
            let (choice, attempt_id) = (text("choice")?, text("attemptId")?);
            let (local, hosted) = (text("localFingerprint")?, text("hostedFingerprint")?);
            let baseline = text("preAttemptBaselineJson")?;
            validate_first_link(&choice, &attempt_id, &local, &hosted, &baseline)?;
            serialized(serde_json::to_value(begin_first_link(
                db,
                text("hostedUserId")?,
                choice,
                attempt_id,
                local,
                hosted,
                baseline,
                text("createdAt")?,
            )?))
        }
        "auth_first_link_baseline" => serialized(serde_json::to_value(first_link_baseline(db)?)),
        "auth_account_sync_context" => serialized(serde_json::to_value(account_sync_context(db)?)),
        "auth_complete_account_sync" => {
            let keys: Vec<String> = match &args["dayNoteCheckpointKeys"] {
                serde_json::Value::Null => Vec::new(),
                value => serde_json::from_value(value.clone())
                    .map_err(|_| "The contract command has invalid day note keys.")?,
            };
            complete_account_sync(
                db,
                text("hostedUserId")?,
                text("expectedBaselineFingerprint")?,
                text("idempotencyKey")?,
                text("baselineFingerprint")?,
                text("baselineJson")?,
                args["outboxHighWater"]
                    .as_i64()
                    .ok_or("The contract command lacks outboxHighWater.")?,
                text("completedAt")?,
                &keys,
            )?;
            Ok(serde_json::Value::Null)
        }
        _ => Err(format!("Unexpected contract command: {command}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_metadata_keeps_local_identity_and_rejects_another_account() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE profiles(id TEXT PRIMARY KEY); INSERT INTO profiles VALUES('local-profile'); CREATE TABLE account_link_metadata(local_profile_id TEXT PRIMARY KEY, hosted_user_id TEXT NOT NULL UNIQUE, email TEXT, authenticated_at TEXT NOT NULL);").unwrap();
        record_account_metadata(
            &db,
            "hosted-one".into(),
            Some("one@example.test".into()),
            "2026-08-31T00:00:00Z".into(),
        )
        .unwrap();
        let saved = read_account_metadata(&db).unwrap().unwrap();
        assert_eq!(saved.local_profile_id, "local-profile");
        assert_eq!(saved.hosted_user_id, "hosted-one");
        assert!(record_account_metadata(
            &db,
            "hosted-two".into(),
            None,
            "2026-08-31T00:01:00Z".into()
        )
        .is_err());
    }

    #[test]
    fn day_note_checkpoints_survive_reopen_and_only_the_observed_attempts_are_cleared() {
        let path = std::env::temp_dir().join(format!(
            "cadence-day-note-sync-{}.sqlite3",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        let first = serde_json::json!({"idempotencyKey": "a".repeat(64), "resultFingerprint": "c".repeat(64), "merges": []});
        let second = serde_json::json!({"idempotencyKey": "b".repeat(64), "resultFingerprint": "d".repeat(64), "merges": []});
        {
            let db = rusqlite::Connection::open(&path).unwrap();
            db.execute_batch("CREATE TABLE account_link_metadata(local_profile_id TEXT PRIMARY KEY,hosted_user_id TEXT UNIQUE);
                INSERT INTO account_link_metadata VALUES ('local-profile','hosted-one');
                CREATE TABLE sync_cursors(user_id TEXT,name TEXT,value TEXT,updated_at TEXT,PRIMARY KEY(user_id,name));").unwrap();
            stage_day_note_checkpoint(&db, "hosted-one", &first, "2026-11-29T00:00:00Z").unwrap();
        }
        let db = rusqlite::Connection::open(&path).unwrap();
        assert_eq!(
            day_note_checkpoints(&db, "hosted-one").unwrap(),
            vec![first]
        );
        assert!(day_note_checkpoints(&db, "hosted-two").unwrap().is_empty());
        stage_day_note_checkpoint(&db, "hosted-one", &second, "2026-11-29T00:01:00Z").unwrap();
        clear_day_note_checkpoints(
            &db,
            "local-profile",
            "hosted-one",
            &"e".repeat(64),
            &["a".repeat(64)],
        )
        .unwrap();
        assert_eq!(
            day_note_checkpoints(&db, "hosted-one").unwrap(),
            vec![second]
        );
        drop(db);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn first_link_attempt_baseline_survives_reopen() {
        let path = std::env::temp_dir().join(format!(
            "cadence-first-link-baseline-{}.sqlite3",
            std::process::id()
        ));
        let _ = std::fs::remove_file(&path);
        {
            let db = rusqlite::Connection::open(&path).unwrap();
            db.execute_batch("CREATE TABLE profiles(id TEXT PRIMARY KEY); INSERT INTO profiles VALUES('local-profile'); CREATE TABLE account_link_metadata(local_profile_id TEXT PRIMARY KEY, hosted_user_id TEXT NOT NULL UNIQUE, email TEXT, authenticated_at TEXT NOT NULL); INSERT INTO account_link_metadata VALUES('local-profile','hosted-one',NULL,'2026-09-01T00:00:00Z');").unwrap();
            db.execute_batch(include_str!("../migrations/0009_first_link_attempt.sql"))
                .unwrap();
            db.execute_batch(include_str!(
                "../migrations/0010_first_link_attempt_baseline.sql"
            ))
            .unwrap();
            db.execute("INSERT INTO account_first_link_attempts(local_profile_id,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at,pre_attempt_baseline_json) VALUES('local-profile','hosted-one','import','attempt',?1,?1,'2026-09-01T00:00:00Z',?2)", rusqlite::params!["a".repeat(64), "{\"entities\":[{\"kind\":\"behavior\",\"id\":\"one\",\"value\":{\"id\":\"one\"}}]}"]).unwrap();
        }
        let reopened = rusqlite::Connection::open(&path).unwrap();
        let saved: String = reopened
            .query_row(
                "SELECT pre_attempt_baseline_json FROM account_first_link_attempts",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert!(saved.contains("\"behavior\""));
        drop(reopened);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn migrated_first_link_attempt_without_baseline_fails_with_cancel_instruction() {
        let db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE profiles(id TEXT PRIMARY KEY); INSERT INTO profiles VALUES('local-profile');").unwrap();
        db.execute_batch(include_str!("../migrations/0009_first_link_attempt.sql"))
            .unwrap();
        db.execute_batch(include_str!(
            "../migrations/0010_first_link_attempt_baseline.sql"
        ))
        .unwrap();
        db.execute("INSERT INTO account_first_link_attempts(local_profile_id,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at) VALUES('local-profile','hosted-one','import','attempt',?1,?1,'2026-09-01T00:00:00Z')", ["a".repeat(64)]).unwrap();
        let error = read_first_link_attempt(&db, "local-profile", "hosted-one", "import")
            .err()
            .unwrap();
        assert!(error.contains("Cancel the account link and start it again"));
    }

    #[test]
    fn account_sync_completion_advances_only_the_captured_outbox_atomically() {
        let mut db = rusqlite::Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE profiles(id TEXT PRIMARY KEY); INSERT INTO profiles VALUES('local-profile');
          CREATE TABLE account_sync_baselines(local_profile_id TEXT PRIMARY KEY,hosted_user_id TEXT,idempotency_key TEXT,local_fingerprint TEXT,hosted_fingerprint TEXT,baseline_fingerprint TEXT,baseline_json TEXT,completed_at TEXT);
          CREATE TABLE mutation_outbox(sequence INTEGER PRIMARY KEY,mutation_id TEXT UNIQUE,user_id TEXT, synced_at TEXT);
          CREATE TABLE tombstones(user_id TEXT,entity_type TEXT,entity_id TEXT,deleted_at TEXT,mutation_id TEXT);
          CREATE TABLE sync_cursors(user_id TEXT,name TEXT,value TEXT,updated_at TEXT,PRIMARY KEY(user_id,name));
          INSERT INTO account_sync_baselines VALUES('local-profile','hosted-one','old','a','a','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','{}','2026-09-01T00:00:00Z');
          INSERT INTO mutation_outbox VALUES(1,'one','local-profile',NULL),(2,'two','local-profile',NULL);
          INSERT INTO tombstones VALUES('local-profile','behavior','gone','2026-09-01T00:01:00Z','one');").unwrap();
        let digest = "b".repeat(64);
        complete_account_sync(
            &mut db,
            "hosted-one".into(),
            "a".repeat(64),
            "c".repeat(64),
            digest.clone(),
            "{}".into(),
            1,
            "2026-09-01T00:02:00Z".into(),
            &[],
        )
        .unwrap();
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM mutation_outbox WHERE synced_at IS NOT NULL",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM tombstones", [], |row| row
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
        assert_eq!(
            db.query_row("SELECT value FROM sync_cursors", [], |row| row
                .get::<_, String>(0))
                .unwrap(),
            digest
        );
        assert!(complete_account_sync(
            &mut db,
            "hosted-one".into(),
            "a".repeat(64),
            "d".repeat(64),
            "e".repeat(64),
            "{}".into(),
            2,
            "2026-09-01T00:03:00Z".into(),
            &[],
        )
        .is_err());
        assert_eq!(
            db.query_row(
                "SELECT count(*) FROM mutation_outbox WHERE synced_at IS NOT NULL",
                [],
                |row| row.get::<_, i64>(0)
            )
            .unwrap(),
            1
        );
    }

    #[test]
    fn webview_secret_commands_refuse_native_only_chatgpt_items() {
        for name in NATIVE_ONLY_KEYS {
            assert!(!ALLOWED_KEYS.contains(name));
            assert!(auth_secret_get((*name).into()).is_err());
            assert!(auth_secret_set((*name).into(), "value".into()).is_err());
            assert!(auth_secret_remove((*name).into()).is_err());
        }
        for name in ALLOWED_KEYS {
            assert!(native_key(name).is_err());
        }
    }

    #[test]
    fn allows_pending_ai_calendar_state_key() {
        assert!(ALLOWED_KEYS.contains(&"pending-ai-calendar-state"));
        assert!(key("pending-ai-calendar-state").is_ok());
    }

    #[test]
    fn every_keychain_operation_uses_the_fixed_data_protection_query() {
        let source = include_str!("../native/auth.m");
        assert!(source.contains("kSecUseDataProtectionKeychain: @YES"));
        assert!(source.contains("kSecAttrSynchronizable: @NO"));
        for operation in [
            "SecItemUpdate",
            "SecItemAdd",
            "SecItemCopyMatching",
            "SecItemDelete",
        ] {
            assert!(source.contains(operation));
        }
        assert_eq!(source.matches("keychainQuery(").count(), 4);
    }
}
