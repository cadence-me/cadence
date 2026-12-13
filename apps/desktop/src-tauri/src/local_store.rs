//! The desktop adapter for the shared store in `crates/cadence-local-store` (Ticket 407).
//! The store, its SQL and its rules live in that crate; this module re-exports it under
//! the old path and keeps the one Tauri command the webview calls with a typed request.

pub use cadence_local_store::*;

use serde_json::Value;
use tauri::State;

#[tauri::command]
pub async fn local_store(store: State<'_, LocalStore>, request: Request) -> Result<Value, String> {
    let mut db = store
        .0
        .lock()
        .map_err(|_| "The local database lock is unavailable.")?;
    execute(&mut db, request)
}
