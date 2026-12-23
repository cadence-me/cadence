//! Account link metadata, first-link attempts and account synchronization completion.
//!
//! Moved from the desktop app's `auth.rs` (Ticket 407) so the transactions live with the
//! store and need no Tauri runtime. The desktop Tauri commands in
//! `apps/desktop/src-tauri/src/auth.rs` lock the store and call these functions; the
//! contract harness and the C ABI reach them through [`native_command`].

use rusqlite::{OptionalExtension, TransactionBehavior};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountMetadata {
    local_profile_id: String,
    hosted_user_id: String,
    email: Option<String>,
    authenticated_at: String,
}

pub fn read_account_metadata(
    db: &rusqlite::Connection,
) -> Result<Option<AccountMetadata>, String> {
    db.query_row(
        "SELECT local_profile_id,hosted_user_id,email,authenticated_at FROM account_link_metadata LIMIT 1",
        [],
        |row| Ok(AccountMetadata { local_profile_id: row.get(0)?, hosted_user_id: row.get(1)?, email: row.get(2)?, authenticated_at: row.get(3)? }),
    ).optional().map_err(|_| "Account metadata could not be read.".into())
}

/// Clears the account link and any pending first-link attempt in one transaction.
pub fn clear_account_metadata(db: &rusqlite::Connection) -> Result<(), String> {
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

pub fn day_note_checkpoints(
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

pub fn stage_day_note_checkpoint(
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

pub fn validate_first_link(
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
pub fn begin_first_link(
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

pub fn first_link_baseline(db: &rusqlite::Connection) -> Result<Option<FirstLinkBaseline>, String> {
    db.query_row("SELECT hosted_user_id,idempotency_key,baseline_fingerprint FROM account_sync_baselines LIMIT 1", [], |row| Ok(FirstLinkBaseline { hosted_user_id: row.get(0)?, idempotency_key: row.get(1)?, baseline_fingerprint: row.get(2)? }))
      .optional().map_err(|_| "Account baseline could not be read.".into())
}

pub fn account_sync_context(db: &rusqlite::Connection) -> Result<Option<AccountSyncContext>, String> {
    let baseline: Option<(String, String, String, Option<String>)> = db.query_row(
        "SELECT local_profile_id,hosted_user_id,baseline_fingerprint,baseline_json FROM account_sync_baselines LIMIT 1", [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
    ).optional().map_err(|_| "Account synchronization state could not be read.")?;
    let Some((profile, hosted_user_id, baseline_fingerprint, baseline_json)) = baseline else {
        return Ok(None);
    };
    // Ticket 410: after the first full round at contract 15 the baseline lives in its rows.
    let baseline_json = match baseline_json {
        Some(json) => json,
        None => crate::delta::baseline_json_from_rows(db, &profile, &hosted_user_id)?,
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

#[allow(clippy::too_many_arguments)]
pub fn complete_account_sync(
    db: &mut rusqlite::Connection,
    hosted_user_id: String,
    expected_baseline_fingerprint: String,
    idempotency_key: String,
    baseline_fingerprint: String,
    baseline_json: String,
    outbox_high_water: i64,
    completed_at: String,
    day_note_checkpoint_keys: &[String],
    rows: Option<BaselineRows>,
) -> Result<(), String> {
    finish_sync_journal(
        db, None, hosted_user_id, expected_baseline_fingerprint, idempotency_key,
        baseline_fingerprint, baseline_json, outbox_high_water, completed_at,
        day_note_checkpoint_keys, rows,
    )
}

/// Full rounds supply the local writes. Baseline-only recovery uses the same guarded commit.
#[allow(clippy::too_many_arguments)]
fn finish_sync_journal(
    db: &mut rusqlite::Connection,
    local: Option<(String, Vec<crate::AccountSyncWrite>)>,
    hosted_user_id: String,
    expected_baseline_fingerprint: String,
    idempotency_key: String,
    baseline_fingerprint: String,
    baseline_json: String,
    outbox_high_water: i64,
    completed_at: String,
    day_note_checkpoint_keys: &[String],
    rows: Option<BaselineRows>,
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
    if let Some((profile_id, writes)) = local {
        crate::db::owner(&tx, &profile_id)?;
        crate::sync_apply::apply(&tx, &profile_id, &writes)?;
    }
    tx.execute("UPDATE account_sync_baselines SET idempotency_key=?2,local_fingerprint=?3,hosted_fingerprint=?3,baseline_fingerprint=?3,baseline_json=?4,completed_at=?5 WHERE local_profile_id=?1",
        rusqlite::params![profile,idempotency_key,baseline_fingerprint,baseline_json,completed_at]).map_err(|_| "Account synchronization state could not be saved.")?;
    // Ticket 410 (design §5.3): with baseline rows, they replace the baseline, `baseline_json`
    // goes NULL, the cursor is set, then the log up to r and every settled key are compacted.
    // Without rows (journal recovery), the delta state is cleared and the next round stays full.
    match rows {
        Some(rows) => {
            crate::delta::replace_baseline(&tx, &profile, &baseline_json, &rows.row_hashes, rows.cursor.as_ref(), &completed_at)?;
            crate::delta::compact_full(&tx, &profile, rows.log_mark)?;
        }
        None => crate::delta::clear_delta_state(&tx, &profile)?,
    }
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
    // Another attempt may have replaced this entry while the hosted request was in flight.
    tx.execute(
        "DELETE FROM account_sync_journal WHERE local_profile_id=?1 AND idempotency_key=?2",
        rusqlite::params![profile, idempotency_key],
    )
    .map_err(|_| "Account synchronization state could not be saved.")?;
    tx.commit()
        .map_err(|_| "Account synchronization state could not be saved.".to_string())
}

/// The baseline rows a full round's completion records (Ticket 410, design §5.3).
pub struct BaselineRows {
    /// `readImportSnapshot.logMark`, read with L.
    pub log_mark: i64,
    /// `accountSyncRowHashes` of the completion's `baselineJson`, one per entity in its order.
    pub row_hashes: Vec<String>,
    /// The hosted cursor of the snapshot, or None (a reply without one).
    pub cursor: Option<crate::delta::SyncCursor>,
}

impl BaselineRows {
    /// `logMark`, `rowHashes` and `cursor` of a completion's arguments: all absent (today's
    /// runtime), or `logMark` and `rowHashes` with an optional `cursor`.
    pub fn from_args(
        log_mark: Option<i64>,
        row_hashes: Option<Vec<String>>,
        cursor: Option<serde_json::Value>,
    ) -> Result<Option<Self>, String> {
        let cursor = match cursor {
            None | Some(serde_json::Value::Null) => None,
            Some(value) => Some(serde_json::from_value(value).map_err(|_| "Account synchronization result is invalid.")?),
        };
        match (log_mark, row_hashes) {
            (Some(log_mark), Some(row_hashes)) => Ok(Some(Self { log_mark, row_hashes, cursor })),
            (None, None) if cursor.is_none() => Ok(None),
            _ => Err("Account synchronization result is invalid.".into()),
        }
    }
}

pub fn clear_day_note_checkpoints(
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

pub fn validate_account_metadata(hosted_user_id: &str, email: Option<&String>) -> Result<(), String> {
    if hosted_user_id.is_empty()
        || hosted_user_id.len() > 128
        || email.is_some_and(|value| value.len() > 320)
    {
        return Err("Account metadata is invalid.".into());
    }
    Ok(())
}

pub fn record_account_metadata(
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

/// The account commands by their desktop Tauri command name, with the Tauri command's
/// camelCase arguments in `args`. The contract harness and the C ABI have no Tauri runtime.
/// They reach the account link and synchronization commands here, through the functions
/// the Tauri commands call, so a multi-device test keeps its baseline, outbox and
/// tombstones in the real SQLite store. `auth_clear_account_metadata` and the Keychain
/// commands are not reachable here, as before. Ticket 414 adds the sync journal
/// (`auth_*_sync_journal`) and the Occurrence command ledger (`occurrence_command_*`).
/// Ticket 410 adds the delta store commands of `delta::native_command`.
pub fn native_command(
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
        "auth_complete_account_sync" | "auth_finish_sync_journal" => {
            let local = if command == "auth_finish_sync_journal" {
                let writes = serde_json::from_value(args["localWrites"].clone())
                    .map_err(|_| "Account synchronization result is invalid.")?;
                Some((text("profileId")?, writes))
            } else {
                None
            };
            let keys: Vec<String> = match &args["dayNoteCheckpointKeys"] {
                serde_json::Value::Null => Vec::new(),
                value => serde_json::from_value(value.clone())
                    .map_err(|_| "The contract command has invalid day note keys.")?,
            };
            let row_hashes: Option<Vec<String>> = match &args["rowHashes"] {
                serde_json::Value::Null => None,
                value => Some(serde_json::from_value(value.clone()).map_err(|_| "Account synchronization result is invalid.")?),
            };
            let log_mark = match &args["logMark"] {
                serde_json::Value::Null => None,
                value => Some(value.as_i64().ok_or("Account synchronization result is invalid.")?),
            };
            let rows = BaselineRows::from_args(log_mark, row_hashes, args.get("cursor").cloned())?;
            finish_sync_journal(
                db,
                local,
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
                rows,
            )?;
            Ok(serde_json::Value::Null)
        }
        "auth_write_sync_journal" => {
            crate::sync_journal::write_sync_journal(db, &args["entry"])?;
            Ok(serde_json::Value::Null)
        }
        "auth_read_sync_journal" => Ok(crate::sync_journal::read_sync_journal(db)?
            .unwrap_or(serde_json::Value::Null)),
        "auth_clear_sync_journal" => {
            crate::sync_journal::clear_sync_journal(db, &text("idempotencyKey")?)?;
            Ok(serde_json::Value::Null)
        }
        "occurrence_command_read" => Ok(crate::command_ledger::read_occurrence_command(
            db,
            &text("commandId")?,
        )?
        .unwrap_or(serde_json::Value::Null)),
        "occurrence_command_record" => {
            crate::command_ledger::record_occurrence_command(
                db,
                &text("commandId")?,
                &text("operation")?,
                &text("requestFingerprint")?,
                &args["outcome"],
            )?;
            Ok(serde_json::Value::Null)
        }
        // Ticket 410: the delta store commands (`delta.rs`).
        _ => crate::delta::native_command(db, command, args)
            .unwrap_or_else(|| Err(format!("Unexpected contract command: {command}"))),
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
            db.execute_batch(include_str!("../../../apps/desktop/src-tauri/migrations/0009_first_link_attempt.sql"))
                .unwrap();
            db.execute_batch(include_str!(
                "../../../apps/desktop/src-tauri/migrations/0010_first_link_attempt_baseline.sql"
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
        db.execute_batch(include_str!("../../../apps/desktop/src-tauri/migrations/0009_first_link_attempt.sql"))
            .unwrap();
        db.execute_batch(include_str!(
            "../../../apps/desktop/src-tauri/migrations/0010_first_link_attempt_baseline.sql"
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
          CREATE TABLE account_sync_baselines(local_profile_id TEXT PRIMARY KEY,hosted_user_id TEXT,idempotency_key TEXT,local_fingerprint TEXT,hosted_fingerprint TEXT,baseline_fingerprint TEXT,baseline_json TEXT,completed_at TEXT,
            hosted_epoch TEXT,hosted_cursor INTEGER,cursor_contract INTEGER,baseline_digest TEXT);
          CREATE TABLE account_sync_baseline_rows(local_profile_id TEXT,kind TEXT,entity_id TEXT,value_json TEXT,row_hash TEXT);
          CREATE TABLE sync_local_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT,entity_id TEXT);
          CREATE TABLE mutation_outbox(sequence INTEGER PRIMARY KEY,mutation_id TEXT UNIQUE,user_id TEXT, synced_at TEXT);
          CREATE TABLE tombstones(user_id TEXT,entity_type TEXT,entity_id TEXT,deleted_at TEXT,mutation_id TEXT);
          CREATE TABLE sync_cursors(user_id TEXT,name TEXT,value TEXT,updated_at TEXT,PRIMARY KEY(user_id,name));
          CREATE TABLE account_sync_journal(local_profile_id TEXT PRIMARY KEY,idempotency_key TEXT);
          INSERT INTO account_sync_baselines VALUES('local-profile','hosted-one','old','a','a','aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa','{}','2026-09-01T00:00:00Z',NULL,NULL,NULL,NULL);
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
            None,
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
            None,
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
}
