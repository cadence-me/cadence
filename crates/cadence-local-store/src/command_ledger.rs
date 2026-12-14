//! The Occurrence command ledger (Ticket 414, the Rust follow-up of Ticket 408, IOS-190c).
//!
//! `runOccurrenceCommand` (`packages/core/src/services/occurrence.service.ts`) replays a
//! command by its `commandId`: it reads the record first and records the outcome after the
//! command's write commits. The record holds what that function computes: the ledger
//! operation name, the SHA-256 hex of `stableJson({ operation, request })` and the outcome.
//! The first record of an id wins. The outbox cannot hold it (its request and result are the
//! store's, not the command's; see docs/DESKTOP_DATA_MODEL.md). Rows belong to the store's
//! profile and go with it (the cascade on profile removal).

use crate::db::{error, valid_id};
use rusqlite::{OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};

const INVALID: &str = "The occurrence command record is invalid.";

fn profile(db: &rusqlite::Connection) -> Result<String, String> {
    db.query_row("SELECT id FROM profiles LIMIT 1", [], |row| row.get(0))
        .map_err(|_| "The local profile is unavailable.".into())
}

/// `{ operation, requestFingerprint, outcome }` for the id, or null.
pub fn read_occurrence_command(
    db: &rusqlite::Connection,
    command_id: &str,
) -> Result<Option<Value>, String> {
    valid_id(command_id)?;
    let profile = profile(db)?;
    let saved: Option<(String, String, String)> = db
        .query_row(
            "SELECT operation,request_fingerprint,outcome_json FROM occurrence_command_ledger WHERE local_profile_id=?1 AND command_id=?2",
            [&profile, command_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .optional()
        .map_err(error)?;
    saved
        .map(|(operation, request_fingerprint, outcome)| {
            let outcome: Value = serde_json::from_str(&outcome).map_err(|_| INVALID)?;
            Ok(json!({"operation": operation, "requestFingerprint": request_fingerprint, "outcome": outcome}))
        })
        .transpose()
}

/// Records the outcome of a command id unless one is recorded already: the first record
/// wins. The table's CHECKs refuse an unknown operation or a fingerprint that is not 64
/// characters; `ON CONFLICT ... DO NOTHING` skips only the primary-key conflict, where
/// `INSERT OR IGNORE` would also skip a row those CHECKs refuse.
pub fn record_occurrence_command(
    db: &mut rusqlite::Connection,
    command_id: &str,
    operation: &str,
    request_fingerprint: &str,
    outcome: &Value,
) -> Result<(), String> {
    valid_id(command_id)?;
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(error)?;
    let profile = profile(&tx)?;
    tx.execute(
        "INSERT INTO occurrence_command_ledger(local_profile_id,command_id,operation,request_fingerprint,outcome_json,created_at) VALUES(?1,?2,?3,?4,?5,strftime('%Y-%m-%dT%H:%M:%fZ','now')) ON CONFLICT(local_profile_id,command_id) DO NOTHING",
        rusqlite::params![profile, command_id, operation, request_fingerprint, outcome.to_string()],
    )
    .map_err(error)?;
    tx.commit().map_err(error)
}
