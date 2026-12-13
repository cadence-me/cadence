//! The two-commit sync journal (Ticket 414, the Rust follow-up of Ticket 408).
//!
//! A sync commits twice: to the account, then to this store. The local runtime
//! (`packages/local-runtime/src/sync-journal.ts`) writes one `SyncJournalEntry` before the
//! hosted call and clears it once the result is recorded, so a crash between the two commits
//! leaves the entry for the next sync to recover. The entry is kept whole in `entry_json`;
//! the store reads only the fields it checks or indexes. `complete_account_sync` deletes the
//! entry in its own transaction, and both Disconnect paths delete it (the remove path through
//! the profile's cascade). The table is local only and never synchronizes.

use rusqlite::{OptionalExtension, TransactionBehavior};
use serde_json::Value;

const SAVE: &str = "Account synchronization state could not be saved.";
const READ: &str = "Account synchronization state could not be read.";
/// The account synchronization contract's snapshot bound, which the store also puts on a
/// saved baseline and an import plan.
const SNAPSHOT_BYTES: usize = 64 * 1024 * 1024;
/// An entry carries four row sets drawn from snapshots within that bound: the merged snapshot,
/// the local rows, and the local and hosted writes (each write an expected row and a value). A
/// first link is about twice its account, and a sync that rewrites every row on one side about
/// four times, so the entry is bounded at four snapshots, not one.
const MAX_ENTRY_BYTES: usize = 4 * SNAPSHOT_BYTES;

/// Writes (replaces) the profile's entry. Refuses an entry for an account or a profile other
/// than the linked one.
pub fn write_sync_journal(db: &mut rusqlite::Connection, entry: &Value) -> Result<(), String> {
    let text = |name: &str| entry[name].as_str().ok_or(SAVE);
    let (account, key) = (text("accountLinkId")?, text("idempotencyKey")?);
    let (merged, baseline) = (text("mergedFingerprint")?, text("baselineFingerprint")?);
    let created_at = text("createdAt")?;
    let profile = match &entry["profileId"] {
        Value::Null => None,
        Value::String(id) => Some(id.as_str()),
        _ => return Err(SAVE.into()),
    };
    let entry_json = entry.to_string();
    if entry_json.len() > MAX_ENTRY_BYTES {
        return Err(SAVE.into());
    }
    let tx = db
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|_| SAVE)?;
    let linked: Option<(String, String)> = tx
        .query_row(
            "SELECT local_profile_id,hosted_user_id FROM account_link_metadata LIMIT 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|_| SAVE)?;
    let Some((linked_profile, linked_account)) = linked else {
        return Err(SAVE.into());
    };
    if linked_account != account || profile.is_some_and(|id| id != linked_profile) {
        return Err(SAVE.into());
    }
    tx.execute(
        "INSERT OR REPLACE INTO account_sync_journal(local_profile_id,hosted_user_id,idempotency_key,merged_fingerprint,baseline_fingerprint,entry_json,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        rusqlite::params![linked_profile, account, key, merged, baseline, entry_json, created_at],
    )
    .map_err(|_| SAVE)?;
    tx.commit().map_err(|_| SAVE.into())
}

/// The entry of the linked profile, or null. An entry is only ever read for the link it
/// was written under.
pub fn read_sync_journal(db: &rusqlite::Connection) -> Result<Option<Value>, String> {
    let saved: Option<String> = db
        .query_row(
            "SELECT j.entry_json FROM account_sync_journal j JOIN account_link_metadata l ON l.local_profile_id=j.local_profile_id AND l.hosted_user_id=j.hosted_user_id LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|_| READ)?;
    saved
        .map(|text| serde_json::from_str(&text).map_err(|_| READ.to_string()))
        .transpose()
}

/// Deletes the entry only when it holds this idempotency key.
pub fn clear_sync_journal(db: &rusqlite::Connection, idempotency_key: &str) -> Result<(), String> {
    db.execute(
        "DELETE FROM account_sync_journal WHERE idempotency_key=?1",
        [idempotency_key],
    )
    .map_err(|_| SAVE)?;
    Ok(())
}
