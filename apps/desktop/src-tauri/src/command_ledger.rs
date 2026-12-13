//! Ticket 414: the Occurrence command ledger's Tauri commands. The table and its rules live
//! in the shared store crate (`crates/cadence-local-store/src/command_ledger.rs`); the
//! contract harness and the C ABI reach the same functions through `native_command`.

use crate::local_store::{command_ledger, LocalStore};
use tauri::State;

#[tauri::command]
pub fn occurrence_command_read(
    store: State<'_, LocalStore>,
    command_id: String,
) -> Result<Option<serde_json::Value>, String> {
    let db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    command_ledger::read_occurrence_command(&db, &command_id)
}

#[tauri::command]
pub fn occurrence_command_record(
    store: State<'_, LocalStore>,
    command_id: String,
    operation: String,
    request_fingerprint: String,
    outcome: serde_json::Value,
) -> Result<(), String> {
    let mut db = store.0.lock().map_err(|_| "SQLite lock is unavailable.")?;
    command_ledger::record_occurrence_command(
        &mut db,
        &command_id,
        &operation,
        &request_fingerprint,
        &outcome,
    )
}
