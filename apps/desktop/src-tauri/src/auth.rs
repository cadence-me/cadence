use crate::local_store::account::{
    self, AccountMetadata, AccountSyncContext, FirstLinkAttempt, FirstLinkBaseline,
};
use crate::local_store::{sync_journal, LocalStore};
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

// The account metadata, first-link and sync-completion transactions live in the shared
// store crate (`crates/cadence-local-store/src/account.rs`, Ticket 407). These commands
// lock the store and call them, in the same order as before.

#[tauri::command]
pub fn auth_account_metadata(
    store: State<'_, LocalStore>,
) -> Result<Option<AccountMetadata>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::read_account_metadata(&db)
}

#[tauri::command]
pub fn auth_record_account_metadata(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
    email: Option<String>,
    authenticated_at: String,
) -> Result<(), String> {
    account::validate_account_metadata(&hosted_user_id, email.as_ref())?;
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::record_account_metadata(&db, hosted_user_id, email, authenticated_at)
}

#[tauri::command]
pub fn auth_clear_account_metadata(store: State<'_, LocalStore>) -> Result<(), String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::clear_account_metadata(&db)
}

#[tauri::command]
pub fn auth_read_day_note_checkpoints(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
) -> Result<Vec<serde_json::Value>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::day_note_checkpoints(&db, &hosted_user_id)
}

#[tauri::command]
pub fn auth_stage_day_note_checkpoint(
    store: State<'_, LocalStore>,
    hosted_user_id: String,
    checkpoint: serde_json::Value,
    attempted_at: String,
) -> Result<(), String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::stage_day_note_checkpoint(&db, &hosted_user_id, &checkpoint, &attempted_at)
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
    account::validate_first_link(
        &choice,
        &attempt_id,
        &local_fingerprint,
        &hosted_fingerprint,
        &pre_attempt_baseline_json,
    )?;
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::begin_first_link(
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

#[tauri::command]
pub fn auth_first_link_baseline(
    store: State<'_, LocalStore>,
) -> Result<Option<FirstLinkBaseline>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::first_link_baseline(&db)
}

#[tauri::command]
pub fn auth_account_sync_context(
    store: State<'_, LocalStore>,
) -> Result<Option<AccountSyncContext>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::account_sync_context(&db)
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
    log_mark: Option<i64>,
    row_hashes: Option<Vec<String>>,
    cursor: Option<serde_json::Value>,
) -> Result<(), String> {
    // Ticket 410: the baseline rows a full round at contract 15 records.
    let rows = account::BaselineRows::from_args(log_mark, row_hashes, cursor)?;
    let mut db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::complete_account_sync(
        &mut db,
        hosted_user_id,
        expected_baseline_fingerprint,
        idempotency_key,
        baseline_fingerprint,
        baseline_json,
        outbox_high_water,
        completed_at,
        &day_note_checkpoint_keys.unwrap_or_default(),
        rows,
    )
}

// Ticket 414: the two-commit sync journal (`crates/cadence-local-store/src/sync_journal.rs`).

// Share the full command payload and its validation with the contract harness and C ABI.
#[tauri::command]
pub fn auth_finish_sync_journal(
    store: State<'_, LocalStore>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Json(args) = request.body() else {
        return Err("Account synchronization result is invalid.".into());
    };
    let mut db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    account::native_command(&mut db, "auth_finish_sync_journal", args).map(|_| ())
}

#[tauri::command]
pub fn auth_write_sync_journal(
    store: State<'_, LocalStore>,
    entry: serde_json::Value,
) -> Result<(), String> {
    let mut db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    sync_journal::write_sync_journal(&mut db, &entry)
}

#[tauri::command]
pub fn auth_read_sync_journal(
    store: State<'_, LocalStore>,
) -> Result<Option<serde_json::Value>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    sync_journal::read_sync_journal(&db)
}

#[tauri::command]
pub fn auth_clear_sync_journal(
    store: State<'_, LocalStore>,
    idempotency_key: String,
) -> Result<(), String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    sync_journal::clear_sync_journal(&db, &idempotency_key)
}

#[cfg(test)]
mod tests {
    use super::*;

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
