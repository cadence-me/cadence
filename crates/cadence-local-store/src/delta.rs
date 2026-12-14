//! Ticket 410 part B: the store side of incremental (delta) account sync
//! (`docs/plans/2026-12-10-incremental-delta-sync.md` §5; `docs/DESKTOP_DATA_MODEL.md`,
//! "Incremental account sync").
//!
//! - The baseline as rows (`account_sync_baseline_rows`, migration 0035), with the hashes
//!   TypeScript computed (`accountSyncRowHash`). Rust never hashes a row: it stores the hashes
//!   it is sent and keeps `baseline_digest`, their XOR.
//! - The entity-level change log (`sync_local_changes`), written by the 0035 triggers while the
//!   store is linked, compacted only by the transactions that set a new baseline.
//! - The store commands of design §5.3, by their Tauri command name. The desktop Tauri commands
//!   (`apps/desktop/src-tauri/src/auth.rs`), the contract harness and the C ABI all reach them
//!   through [`native_command`], so they share one argument parser and one transaction each.

use super::{
    db::{self, error, Result},
    import::{self, RowFilter},
    sync_apply::{self, AccountSyncEntityKind},
    AccountSyncWrite,
};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

/// More distinct log keys than this and `auth_read_sync_delta_context` sends no key list: the
/// runtime runs a full round (design §5.5, "Large local change").
pub const LOG_KEYS_LIMIT: i64 = 20_000;

const INVALID: &str = "Account synchronization result is invalid.";
const STALE: &str = "Account synchronization started from a stale baseline.";
const READ_FAILED: &str = "Account synchronization state could not be read.";
const SAVE_FAILED: &str = "Account synchronization state could not be saved.";

/// `ACCOUNT_SYNC_LOOKUP_FIELDS` (design §4.5): every `match` lookup the working-set closure may
/// ask, as (kind, fields, rule). The store refuses any other. Migration 0035 indexes each field
/// on both copies; `delta_tests` runs `EXPLAIN QUERY PLAN` for every row and compares the list
/// with `tests/fixtures/account-sync-lookup-fields.json`.
pub const LOOKUP_FIELDS: &[(AccountSyncEntityKind, &[&str], &str)] = {
    use AccountSyncEntityKind as K;
    &[
        (K::Behavior, &["category_id"], "parent"),
        (K::Behavior, &["current_configuration_event_id"], "parent"),
        (K::Behavior, &["parent_behavior_id"], "parent"),
        (K::Schedule, &["behavior_id"], "parent"),
        (K::ScheduleSlot, &["behavior_id"], "parent"),
        (K::ScheduleSlot, &["behavior_schedule_id"], "parent; R3b"),
        (K::DefinitionEvent, &["behavior_id"], "parent"),
        (K::ConfigurationEvent, &["behavior_id"], "parent"),
        (K::Occurrence, &["behavior_id"], "parent"),
        (K::Occurrence, &["behavior_configuration_event_id"], "parent"),
        (K::Occurrence, &["behavior_schedule_slot_id"], "parent"),
        (K::Occurrence, &["behavior_id", "local_date"], "R2 schedule-identity twins"),
        (K::StatusEvent, &["behavior_id"], "parent"),
        (K::StatusEvent, &["occurrence_id"], "parent"),
        (K::StatusEvent, &["revises_event_id"], "parent"),
        (K::TimeSession, &["behavior_id"], "parent"),
        (K::TimeSession, &["occurrence_id"], "parent"),
        (K::ImportRun, &["accepted_preview_run_id"], "parent"),
        (K::Mapping, &["import_run_id"], "parent"),
        (K::Mapping, &["local_id"], "R2"),
        (K::ImportedNote, &["import_run_id"], "parent"),
        (K::ImportedNote, &["target_local_id"], "R2"),
        (K::ImportedIntervention, &["import_run_id"], "parent"),
        (K::ImportedIntervention, &["behavior_id"], "parent"),
        (K::ImportedIntervention, &["occurrence_id"], "parent"),
        (K::ReminderDelivery, &["occurrence_id"], "parent"),
        (K::ReminderDelivery, &["import_run_id"], "parent"),
        (K::ReminderDelivery, &["imported_intervention_id"], "parent"),
        (K::NoteShortcutState, &["behavior_id"], "parent"),
        (K::CompletionPlaceLabel, &["behavior_id"], "parent"),
        (K::BehaviorSourceLink, &["behavior_id"], "parent"),
        (K::OccurrenceSourceMatch, &["behavior_id"], "parent"),
        (K::OccurrenceSourceMatch, &["occurrence_id"], "parent"),
        (K::OccurrenceMove, &["behavior_id"], "parent"),
        (K::OccurrenceMove, &["occurrence_id"], "R2"),
        (K::OccurrenceMove, &["revises_move_id"], "R2 move chains"),
        (K::OccurrenceMove, &["chain_root_id"], "R2 move chains"),
        (K::DayNote, &["local_date"], "R4"),
    ]
};

/// Refuses a `match` lookup that is not a row of [`LOOKUP_FIELDS`]. Field names reach SQL only
/// after this check.
pub(super) fn lookup_fields(kind: AccountSyncEntityKind, fields: &[String]) -> Result<()> {
    if LOOKUP_FIELDS.iter().any(|(listed, listed_fields, _)| {
        *listed == kind && listed_fields.len() == fields.len() && listed_fields.iter().zip(fields).all(|(a, b)| a == b)
    }) {
        Ok(())
    } else {
        Err(INVALID.into())
    }
}

pub(super) fn kind_name(kind: AccountSyncEntityKind) -> String {
    serde_json::to_value(kind).ok().and_then(|value| value.as_str().map(str::to_owned)).unwrap_or_default()
}

fn parse_kind(kind: &str) -> Option<AccountSyncEntityKind> {
    serde_json::from_value(Value::String(kind.to_owned())).ok()
}

/// The log's mark: the largest `seq` it ever assigned (AUTOINCREMENT never reuses one), read in
/// the caller's transaction. Equal to the design's `max(seq)` whenever the newest entry is
/// still there; unlike it, it never moves back when compaction deletes the newest entries.
pub fn log_mark(db: &Connection) -> Result<i64> {
    let present: bool = db
        .query_row("SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name='sqlite_sequence')", [], |row| row.get(0))
        .map_err(error)?;
    if !present {
        return Ok(0);
    }
    db.query_row(
        "SELECT coalesce((SELECT seq FROM sqlite_sequence WHERE name='sync_local_changes'),0)",
        [],
        |row| row.get(0),
    )
    .map_err(error)
}

/// At store start: a store with no baseline and no first-link attempt is local-only, no sync
/// can be running, and the next link is a full first link, so the whole log goes (design §5.1).
pub(super) fn prune_local_only_log(db: &Connection) -> Result<()> {
    db.execute(
        "DELETE FROM sync_local_changes WHERE NOT EXISTS (SELECT 1 FROM account_sync_baselines)
            AND NOT EXISTS (SELECT 1 FROM account_first_link_attempts)",
        [],
    )
    .map_err(error)?;
    Ok(())
}

// ---- Digest ---------------------------------------------------------------------------------

fn valid_hash(value: &str) -> bool {
    value.len() == 64 && value.bytes().all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn xor_into(digest: &mut [u8; 32], hash: &str) -> Result<()> {
    if !valid_hash(hash) {
        return Err(INVALID.into());
    }
    for (index, byte) in digest.iter_mut().enumerate() {
        *byte ^= u8::from_str_radix(&hash[index * 2..index * 2 + 2], 16).map_err(|_| INVALID.to_string())?;
    }
    Ok(())
}

fn digest_hex(digest: &[u8; 32]) -> String {
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

/// The stored digest, or the XOR of every stored row hash when none is stored.
fn current_digest(tx: &Connection, profile: &str) -> Result<[u8; 32]> {
    let stored: Option<String> = tx
        .query_row("SELECT baseline_digest FROM account_sync_baselines WHERE local_profile_id=?1", [profile], |row| row.get(0))
        .optional()
        .map_err(error)?
        .flatten();
    let mut digest = [0u8; 32];
    if let Some(stored) = stored {
        xor_into(&mut digest, &stored)?;
        return Ok(digest);
    }
    let mut statement = tx
        .prepare("SELECT row_hash FROM account_sync_baseline_rows WHERE local_profile_id=?1")
        .map_err(error)?;
    let hashes = statement
        .query_map([profile], |row| row.get::<_, String>(0))
        .map_err(error)?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(error)?;
    for hash in hashes {
        xor_into(&mut digest, &hash)?;
    }
    Ok(digest)
}

// ---- Shapes ---------------------------------------------------------------------------------

/// A hosted cursor and the contract it was read for.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SyncCursor {
    pub epoch: String,
    pub seq: i64,
    pub contract: i64,
}

impl SyncCursor {
    fn validate(&self) -> Result<()> {
        if self.epoch.is_empty() || self.epoch.len() > 128 || self.seq < 0 || self.contract < 1 {
            return Err(INVALID.into());
        }
        Ok(())
    }

    /// A cursor a round stores in place of `expected`: the same epoch and never a lower seq. A
    /// new epoch or an older head means a full round, never a stored cursor.
    fn follows(&self, expected: &SyncCursor) -> Result<()> {
        if self.epoch != expected.epoch || self.seq < expected.seq {
            return Err(INVALID.into());
        }
        Ok(())
    }
}

/// `(kind, id)`, sent as `[kind, id]`.
type SyncKey = (AccountSyncEntityKind, String);

fn key_set(keys: &[SyncKey]) -> BTreeSet<(String, String)> {
    keys.iter().map(|(kind, id)| (kind_name(*kind), id.clone())).collect()
}

/// One baseline row to write: `value` null deletes it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BaselineRowWrite {
    pub kind: AccountSyncEntityKind,
    pub id: String,
    pub value: Option<Value>,
    pub row_hash: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Lookup {
    Keys { keys: Vec<SyncKey> },
    Kinds { kinds: Vec<AccountSyncEntityKind> },
    Match { kind: AccountSyncEntityKind, fields: Vec<String>, values: Vec<Vec<String>> },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ProfileArgs {
    profile_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LookupArgs {
    profile_id: String,
    lookups: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct RowsArgs {
    profile_id: String,
    keys: Vec<SyncKey>,
    since_mark: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct DeltaArgs {
    profile_id: String,
    hosted_user_id: String,
    expected_token: String,
    expected_cursor: SyncCursor,
    local_writes: Vec<AccountSyncWrite>,
    log_mark: i64,
    working_keys: Vec<SyncKey>,
    baseline_rows: Vec<BaselineRowWrite>,
    cursor: SyncCursor,
    token: String,
    outbox_high_water: i64,
    completed_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AdvanceArgs {
    expected_token: String,
    expected_cursor: SyncCursor,
    cursor: SyncCursor,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct LostReplyArgs {
    expected_token: String,
    baseline_rows: Vec<BaselineRowWrite>,
    outbox_high_water: i64,
    #[serde(default)]
    completed_at: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct AppendArgs {
    keys: Vec<SyncKey>,
    audited_at: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CheckArgs {
    #[serde(default)]
    force_full: bool,
    #[serde(default)]
    digest_checked_at: Option<String>,
}

fn parse<T: DeserializeOwned>(args: &Value) -> Result<T> {
    let args = if args.is_null() { json!({}) } else { args.clone() };
    serde_json::from_value(args).map_err(|failure| format!("Invalid native contract request: {failure}"))
}

/// The delta store commands by their Tauri command name; `None` for any other name.
pub fn native_command(db: &mut Connection, command: &str, args: &Value) -> Option<Result<Value>> {
    Some(match command {
        "auth_read_sync_delta_context" => parse::<ProfileArgs>(args).and_then(|args| read_delta_context(db, &args.profile_id)),
        "auth_sync_lookups" => parse::<LookupArgs>(args).and_then(|args| sync_lookups(db, &args.profile_id, &args.lookups)),
        "auth_read_sync_rows" => parse::<RowsArgs>(args).and_then(|args| read_sync_rows(db, &args.profile_id, &args.keys, args.since_mark)),
        "auth_apply_account_sync_delta" => parse::<DeltaArgs>(args).and_then(|args| apply_delta(db, args)).map(|_| Value::Null),
        "auth_advance_sync_cursor" => parse::<AdvanceArgs>(args).and_then(|args| advance_cursor(db, args)).map(|_| Value::Null),
        "auth_record_sync_lost_reply" => parse::<LostReplyArgs>(args).and_then(|args| record_lost_reply(db, args)).map(|_| Value::Null),
        "auth_read_sync_baseline_hashes" => parse::<ProfileArgs>(args).and_then(|args| read_baseline_hashes(db, &args.profile_id)),
        "auth_append_sync_log" => parse::<AppendArgs>(args).and_then(|args| append_sync_log(db, args)).map(|_| Value::Null),
        "auth_record_sync_check" => parse::<CheckArgs>(args).and_then(|args| record_sync_check(db, args)).map(|_| Value::Null),
        _ => return None,
    })
}

// ---- Reads ----------------------------------------------------------------------------------

fn outbox_high_water(db: &Connection) -> Result<i64> {
    db.query_row("SELECT coalesce(max(sequence),0) FROM mutation_outbox WHERE synced_at IS NULL", [], |row| row.get(0))
        .map_err(|_| READ_FAILED.to_string())
}

fn cursor_json(epoch: Option<String>, seq: Option<i64>, contract: Option<i64>) -> Value {
    match (epoch, seq, contract) {
        (Some(epoch), Some(seq), Some(contract)) => json!({"epoch": epoch, "seq": seq, "contract": contract}),
        _ => Value::Null,
    }
}

/// `auth_read_sync_delta_context`: what a round needs before it reads hosted, in one read
/// transaction. Null while no baseline exists.
pub fn read_delta_context(db: &mut Connection, profile: &str) -> Result<Value> {
    let tx = db.transaction().map_err(error)?;
    db::owner(&tx, profile)?;
    type Row = (String, String, Option<String>, Option<i64>, Option<i64>, i64, Option<String>, Option<String>, Option<String>);
    let row: Option<Row> = tx
        .query_row(
            "SELECT hosted_user_id,baseline_fingerprint,hosted_epoch,hosted_cursor,cursor_contract,force_full,baseline_digest,digest_checked_at,audit_checked_at FROM account_sync_baselines WHERE local_profile_id=?1",
            [profile],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?, row.get(6)?, row.get(7)?, row.get(8)?)),
        )
        .optional()
        .map_err(|_| READ_FAILED.to_string())?;
    let Some((account_link_id, token, epoch, seq, contract, force_full, digest, digest_checked_at, audit_checked_at)) = row else {
        return Ok(Value::Null);
    };
    let baseline_row_count: i64 = tx
        .query_row("SELECT count(*) FROM account_sync_baseline_rows WHERE local_profile_id=?1", [profile], |row| row.get(0))
        .map_err(|_| READ_FAILED.to_string())?;
    let log_key_count: i64 = tx
        .query_row("SELECT count(*) FROM (SELECT DISTINCT kind,entity_id FROM sync_local_changes)", [], |row| row.get(0))
        .map_err(|_| READ_FAILED.to_string())?;
    let log_keys = if log_key_count > LOG_KEYS_LIMIT {
        Vec::new()
    } else {
        keys_where(&tx, "1", params![])?
    };
    Ok(json!({
        "accountLinkId": account_link_id,
        "cursor": cursor_json(epoch, seq, contract),
        "forceFull": force_full == 1,
        "token": token,
        "digest": digest,
        "baselineRowCount": baseline_row_count,
        "logMark": log_mark(&tx)?,
        "logKeyCount": log_key_count,
        "logKeys": log_keys,
        "outboxHighWater": outbox_high_water(&tx)?,
        "digestCheckedAt": digest_checked_at,
        "auditCheckedAt": audit_checked_at,
    }))
}

/// Distinct log keys matching `condition`, sorted by kind then id (code-point order).
fn keys_where(tx: &Connection, condition: &str, parameters: &[&dyn rusqlite::ToSql]) -> Result<Vec<Value>> {
    let mut statement = tx
        .prepare(&format!("SELECT DISTINCT kind,entity_id FROM sync_local_changes WHERE {condition} ORDER BY kind,entity_id"))
        .map_err(|_| READ_FAILED.to_string())?;
    let rows = statement
        .query_map(parameters, |row| Ok(json!([row.get::<_, String>(0)?, row.get::<_, String>(1)?])))
        .map_err(|_| READ_FAILED.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| READ_FAILED.to_string());
    rows
}

/// The `match` query over B (?1 profile, ?2 kind): one field takes a JSON array of values as
/// ?3; several fields take one tuple as ?3, ?4, …. Each term is written as the 0035 partial
/// expression index is, so the index applies (`delta_tests` checks the plan).
pub(super) fn baseline_match_sql(fields: &[String]) -> String {
    // Without statistics SQLite prefers the covering primary key (every row of the kind) to
    // the expression index, so the index is named: one field's own index, or for a pair the
    // last field's (`local_date` for schedule-identity twins, the narrower of the two).
    let index = fields.last().map(String::as_str).unwrap_or_default();
    let base = format!("SELECT entity_id,value_json FROM account_sync_baseline_rows INDEXED BY account_sync_baseline_rows_{index} WHERE local_profile_id=?1 AND kind=?2");
    let extract = |field: &str| format!("json_extract(value_json, '$.{field}')");
    if let [field] = fields {
        format!("{base} AND {0} IN (SELECT value FROM json_each(?3)) AND {0} IS NOT NULL", extract(field))
    } else {
        let condition = fields
            .iter()
            .enumerate()
            .map(|(index, field)| format!(" AND {0}=?{1} AND {0} IS NOT NULL", extract(field), index + 3))
            .collect::<String>();
        format!("{base}{condition}")
    }
}

/// Baseline rows of one kind, by entity id.
fn baseline_rows(tx: &Connection, profile: &str, kind: AccountSyncEntityKind, filter: &RowFilter) -> Result<BTreeMap<String, Value>> {
    let name = kind_name(kind);
    let base = "SELECT entity_id,value_json FROM account_sync_baseline_rows WHERE local_profile_id=?1 AND kind=?2";
    let mut output = BTreeMap::new();
    let mut run = |sql: &str, parameters: Vec<rusqlite::types::Value>| -> Result<()> {
        let mut statement = tx.prepare(sql).map_err(|_| READ_FAILED.to_string())?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(parameters), |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
            .map_err(|_| READ_FAILED.to_string())?;
        for row in rows {
            let (id, value) = row.map_err(|_| READ_FAILED.to_string())?;
            output.insert(id, serde_json::from_str(&value).map_err(|_| READ_FAILED.to_string())?);
        }
        Ok(())
    };
    let head = vec![profile.to_string().into(), name.into()];
    match filter {
        RowFilter::All => run(base, head)?,
        RowFilter::Ids(ids) => run(
            &format!("{base} AND entity_id IN (SELECT value FROM json_each(?3))"),
            [head, vec![json!(ids).to_string().into()]].concat(),
        )?,
        RowFilter::Match { fields, values } => {
            lookup_fields(kind, fields)?;
            if values.iter().any(|tuple| tuple.len() != fields.len()) {
                return Err(INVALID.into());
            }
            let sql = baseline_match_sql(fields);
            if fields.len() == 1 {
                let wanted: Vec<&String> = values.iter().map(|tuple| &tuple[0]).collect();
                run(&sql, [head, vec![json!(wanted).to_string().into()]].concat())?;
            } else {
                for tuple in values.iter() {
                    let mut parameters = head.clone();
                    parameters.extend(tuple.iter().map(|value| value.clone().into()));
                    run(&sql, parameters)?;
                }
            }
        }
    }
    Ok(output)
}

fn store_row(kind: AccountSyncEntityKind, id: &str, baseline: Option<Value>, local: Option<Value>) -> Value {
    json!({"kind": kind_name(kind), "id": id, "baseline": baseline, "local": local})
}

/// Both copies of the rows `filter` selects: every id found in either, sorted by id. A copy is
/// null only when that row is absent. For `match` the ids that match in either copy are read
/// again by id, so a row whose field differs between B and L keeps both copies: a December 1
/// lookup finds a day note moved locally to December 2 through B and still answers its L copy.
fn copies(tx: &Connection, profile: &str, kind: AccountSyncEntityKind, filter: &RowFilter) -> Result<Vec<Value>> {
    let mut baseline = baseline_rows(tx, profile, kind, filter)?;
    let mut local: BTreeMap<String, Value> = import::snapshot_rows(tx, profile, kind, filter)?.into_iter().collect();
    let ids: BTreeSet<String> = baseline.keys().chain(local.keys()).cloned().collect();
    if matches!(filter, RowFilter::Match { .. }) && !ids.is_empty() {
        let every: Vec<String> = ids.iter().cloned().collect();
        let by_id = RowFilter::Ids(&every);
        baseline = baseline_rows(tx, profile, kind, &by_id)?;
        local = import::snapshot_rows(tx, profile, kind, &by_id)?.into_iter().collect();
    }
    Ok(ids.into_iter().map(|id| store_row(kind, &id, baseline.remove(&id), local.remove(&id))).collect())
}

/// One entry per requested key, in the order asked, without duplicates; absent copies null.
fn keyed_copies(tx: &Connection, profile: &str, keys: &[SyncKey]) -> Result<Vec<Value>> {
    let mut by_kind: BTreeMap<String, (AccountSyncEntityKind, Vec<String>)> = BTreeMap::new();
    for (kind, id) in keys {
        by_kind.entry(kind_name(*kind)).or_insert_with(|| (*kind, Vec::new())).1.push(id.clone());
    }
    let mut found: BTreeMap<(String, String), (Option<Value>, Option<Value>)> = BTreeMap::new();
    for (name, (kind, ids)) in &by_kind {
        let filter = RowFilter::Ids(ids);
        for (id, value) in baseline_rows(tx, profile, *kind, &filter)? {
            found.entry((name.clone(), id)).or_default().0 = Some(value);
        }
        for (id, value) in import::snapshot_rows(tx, profile, *kind, &filter)? {
            found.entry((name.clone(), id)).or_default().1 = Some(value);
        }
    }
    let mut seen = BTreeSet::new();
    let mut output = Vec::new();
    for (kind, id) in keys {
        let key = (kind_name(*kind), id.clone());
        if !seen.insert(key.clone()) {
            continue;
        }
        let (baseline, local) = found.remove(&key).unwrap_or_default();
        output.push(store_row(*kind, id, baseline, local));
    }
    Ok(output)
}

/// `auth_sync_lookups`: answers every lookup over B (the baseline rows) and L (the local
/// tables) in one read transaction (design §4.5).
pub fn sync_lookups(db: &mut Connection, profile: &str, lookups: &[Value]) -> Result<Value> {
    let tx = db.transaction().map_err(error)?;
    db::owner(&tx, profile)?;
    let mut answers = Vec::with_capacity(lookups.len());
    for raw in lookups {
        let lookup: Lookup = serde_json::from_value(raw.clone()).map_err(|failure| format!("Invalid native contract request: {failure}"))?;
        let rows = match &lookup {
            Lookup::Keys { keys } => keyed_copies(&tx, profile, keys)?,
            Lookup::Kinds { kinds } => {
                let unique: BTreeMap<String, AccountSyncEntityKind> = kinds.iter().map(|kind| (kind_name(*kind), *kind)).collect();
                let mut rows = Vec::new();
                for kind in unique.values() {
                    rows.extend(copies(&tx, profile, *kind, &RowFilter::All)?);
                }
                rows
            }
            Lookup::Match { kind, fields, values } => copies(&tx, profile, *kind, &RowFilter::Match { fields, values })?,
        };
        answers.push(json!({"lookup": raw, "rows": rows}));
    }
    Ok(json!({"answers": answers}))
}

/// `auth_read_sync_rows`: the mark r, the copies of `keys` at r and the keys logged in
/// `(since_mark, r]`, in one read transaction (design §4.5, the closure recheck).
pub fn read_sync_rows(db: &mut Connection, profile: &str, keys: &[SyncKey], since_mark: i64) -> Result<Value> {
    let tx = db.transaction().map_err(error)?;
    db::owner(&tx, profile)?;
    let mark = log_mark(&tx)?;
    let rows = keyed_copies(&tx, profile, keys)?;
    let new_log_keys = keys_where(&tx, "seq > ?1 AND seq <= ?2", params![since_mark, mark])?;
    Ok(json!({"logMark": mark, "rows": rows, "newLogKeys": new_log_keys}))
}

/// `auth_read_sync_baseline_hashes`: every baseline row's hash, for the local audit (§5.6).
pub fn read_baseline_hashes(db: &mut Connection, profile: &str) -> Result<Value> {
    let tx = db.transaction().map_err(error)?;
    db::owner(&tx, profile)?;
    let mut statement = tx
        .prepare("SELECT kind,entity_id,row_hash FROM account_sync_baseline_rows WHERE local_profile_id=?1 ORDER BY kind,entity_id")
        .map_err(|_| READ_FAILED.to_string())?;
    let rows = statement
        .query_map([profile], |row| Ok(json!([row.get::<_, String>(0)?, row.get::<_, String>(1)?, row.get::<_, String>(2)?])))
        .map_err(|_| READ_FAILED.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|_| READ_FAILED.to_string())?;
    Ok(json!({"rows": rows}))
}

/// The saved baseline as `{schemaVersion, userId, entities}` from its rows, sorted by kind then
/// id, for `auth_account_sync_context` once `baseline_json` is NULL (design §5.3).
pub(super) fn baseline_json_from_rows(db: &Connection, profile: &str, hosted_user_id: &str) -> Result<String> {
    let mut statement = db
        .prepare("SELECT kind,entity_id,value_json FROM account_sync_baseline_rows WHERE local_profile_id=?1 ORDER BY kind,entity_id")
        .map_err(|_| READ_FAILED.to_string())?;
    let mut rows = statement.query([profile]).map_err(|_| READ_FAILED.to_string())?;
    let encode = |value: &str| serde_json::to_string(value).map_err(|_| READ_FAILED.to_string());
    let mut output = format!("{{\"schemaVersion\":1,\"userId\":{},\"entities\":[", encode(hosted_user_id)?);
    let mut first = true;
    while let Some(row) = rows.next().map_err(|_| READ_FAILED.to_string())? {
        let (kind, id, value): (String, String, String) =
            (row.get(0).map_err(error)?, row.get(1).map_err(error)?, row.get(2).map_err(error)?);
        if !first {
            output.push(',');
        }
        first = false;
        // value_json is valid JSON (a CHECK of the table), so it is embedded as it is stored.
        output.push_str(&format!("{{\"kind\":{},\"id\":{},\"value\":{value}}}", encode(&kind)?, encode(&id)?));
    }
    output.push_str("]}");
    Ok(output)
}

// ---- Writes ---------------------------------------------------------------------------------

fn linked_profile(tx: &Connection) -> Result<String> {
    Ok(db::profile(tx)?.id)
}

type BaselineState = (String, String, Option<String>, Option<i64>, Option<i64>, i64);

fn baseline_state(tx: &Connection, profile: &str) -> Result<Option<BaselineState>> {
    tx.query_row(
        "SELECT hosted_user_id,baseline_fingerprint,hosted_epoch,hosted_cursor,cursor_contract,force_full FROM account_sync_baselines WHERE local_profile_id=?1",
        [profile],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?, row.get(5)?)),
    )
    .optional()
    .map_err(|_| READ_FAILED.to_string())
}

/// Compare-and-set on the token and the cursor; a baseline waiting for a full round
/// (`force_full`) is stale for a delta round.
fn require_cursor(tx: &Connection, profile: &str, hosted_user_id: Option<&str>, token: &str, cursor: &SyncCursor) -> Result<()> {
    let state = baseline_state(tx, profile)?.ok_or(STALE)?;
    let (user, stored_token, epoch, seq, contract, force_full) = state;
    if hosted_user_id.is_some_and(|expected| expected != user)
        || stored_token != token
        || force_full != 0
        || epoch.as_deref() != Some(cursor.epoch.as_str())
        || seq != Some(cursor.seq)
        || contract != Some(cursor.contract)
    {
        return Err(STALE.into());
    }
    Ok(())
}

fn set_cursor(tx: &Connection, profile: &str, cursor: Option<&SyncCursor>) -> Result<()> {
    tx.execute(
        "UPDATE account_sync_baselines SET hosted_epoch=?2,hosted_cursor=?3,cursor_contract=?4 WHERE local_profile_id=?1",
        params![profile, cursor.map(|c| c.epoch.clone()), cursor.map(|c| c.seq), cursor.map(|c| c.contract)],
    )
    .map_err(|_| SAVE_FAILED.to_string())?;
    Ok(())
}

/// Upserts or deletes baseline rows and keeps the digest: each old hash is XORed out and each
/// new one in. `allowed`: the keys the rows must belong to (a delta round's W).
fn write_baseline_rows(tx: &Connection, profile: &str, rows: &[BaselineRowWrite], allowed: Option<&BTreeSet<(String, String)>>) -> Result<()> {
    let mut digest = current_digest(tx, profile)?;
    let mut seen = BTreeSet::new();
    for row in rows {
        let key = (kind_name(row.kind), row.id.clone());
        if row.id.is_empty() || !seen.insert(key.clone()) || allowed.is_some_and(|allowed| !allowed.contains(&key)) {
            return Err(INVALID.into());
        }
        let old: Option<String> = tx
            .query_row(
                "SELECT row_hash FROM account_sync_baseline_rows WHERE local_profile_id=?1 AND kind=?2 AND entity_id=?3",
                params![profile, key.0, key.1],
                |row| row.get(0),
            )
            .optional()
            .map_err(|_| READ_FAILED.to_string())?;
        if let Some(old) = old {
            xor_into(&mut digest, &old)?;
        }
        match &row.value {
            Some(value) => {
                let hash = row.row_hash.as_deref().filter(|hash| valid_hash(hash)).ok_or(INVALID)?;
                xor_into(&mut digest, hash)?;
                tx.execute(
                    "INSERT INTO account_sync_baseline_rows(local_profile_id,kind,entity_id,value_json,row_hash) VALUES(?1,?2,?3,?4,?5)
                     ON CONFLICT(local_profile_id,kind,entity_id) DO UPDATE SET value_json=excluded.value_json,row_hash=excluded.row_hash",
                    params![profile, key.0, key.1, value.to_string(), hash],
                )
                .map_err(|_| SAVE_FAILED.to_string())?;
            }
            None => {
                tx.execute(
                    "DELETE FROM account_sync_baseline_rows WHERE local_profile_id=?1 AND kind=?2 AND entity_id=?3",
                    params![profile, key.0, key.1],
                )
                .map_err(|_| SAVE_FAILED.to_string())?;
            }
        }
    }
    tx.execute(
        "UPDATE account_sync_baselines SET baseline_digest=?2 WHERE local_profile_id=?1",
        params![profile, digest_hex(&digest)],
    )
    .map_err(|_| SAVE_FAILED.to_string())?;
    Ok(())
}

/// Replaces every baseline row with the entities of a full round's `baseline_json`, one hash
/// per entity in its order, and records the full round: `baseline_json` NULL, the digest, the
/// cursor, `force_full` cleared (design §5.3, `auth_complete_account_sync` and the first-link
/// commit). The caller compacts the log afterwards.
pub(super) fn replace_baseline(
    tx: &Connection,
    profile: &str,
    baseline_json: &str,
    row_hashes: &[String],
    cursor: Option<&SyncCursor>,
    completed_at: &str,
) -> Result<()> {
    if let Some(cursor) = cursor {
        cursor.validate()?;
    }
    let snapshot: Value = serde_json::from_str(baseline_json).map_err(|_| INVALID.to_string())?;
    let entities = snapshot["entities"].as_array().ok_or(INVALID)?;
    if entities.len() != row_hashes.len() {
        return Err(INVALID.into());
    }
    tx.execute("DELETE FROM account_sync_baseline_rows WHERE local_profile_id=?1", [profile])
        .map_err(|_| SAVE_FAILED.to_string())?;
    let mut digest = [0u8; 32];
    let mut insert = tx
        .prepare_cached("INSERT INTO account_sync_baseline_rows(local_profile_id,kind,entity_id,value_json,row_hash) VALUES(?1,?2,?3,?4,?5)")
        .map_err(|_| SAVE_FAILED.to_string())?;
    for (entity, hash) in entities.iter().zip(row_hashes) {
        let kind = entity["kind"].as_str().and_then(parse_kind).ok_or(INVALID)?;
        let id = entity["id"].as_str().filter(|id| !id.is_empty()).ok_or(INVALID)?;
        let value = entity.get("value").filter(|value| !value.is_null()).ok_or(INVALID)?;
        xor_into(&mut digest, hash)?;
        insert
            .execute(params![profile, kind_name(kind), id, value.to_string(), hash])
            .map_err(|failure| match failure {
                rusqlite::Error::SqliteFailure(code, _) if code.code == rusqlite::ErrorCode::ConstraintViolation => INVALID.to_string(),
                _ => SAVE_FAILED.to_string(),
            })?;
    }
    tx.execute(
        "UPDATE account_sync_baselines SET baseline_json=NULL,baseline_digest=?2,force_full=0,delta_rounds=0,full_round_at=?3 WHERE local_profile_id=?1",
        params![profile, digest_hex(&digest), completed_at],
    )
    .map_err(|_| SAVE_FAILED.to_string())?;
    set_cursor(tx, profile, cursor)
}

/// A completion from a runtime that sends no baseline rows (today's full round): the saved
/// `baseline_json` is the baseline again, so the rows, digest and cursor go, and the log with
/// them. Safe because the next round is full (no cursor), and the first completion that writes
/// rows reads its own r after this commit.
pub(super) fn clear_delta_state(tx: &Connection, profile: &str) -> Result<()> {
    tx.execute("DELETE FROM account_sync_baseline_rows WHERE local_profile_id=?1", [profile])
        .map_err(|_| SAVE_FAILED.to_string())?;
    tx.execute("UPDATE account_sync_baselines SET baseline_digest=NULL,hosted_epoch=NULL,hosted_cursor=NULL,cursor_contract=NULL WHERE local_profile_id=?1", [profile])
        .map_err(|_| SAVE_FAILED.to_string())?;
    tx.execute("DELETE FROM sync_local_changes", []).map_err(|_| SAVE_FAILED.to_string())?;
    Ok(())
}

fn strip_updated_at(mut value: Value) -> Value {
    if let Some(object) = value.as_object_mut() {
        object.remove("updated_at");
    }
    value
}

/// Settled-key compaction (design §5.2): for each key that still has log entries, compare its
/// stored local row with its new baseline row, both without `updated_at` (a missing row on
/// both sides is equal), and delete every entry of an equal key. Any doubt keeps the entry.
fn settle(tx: &Connection, profile: &str, keys: &BTreeSet<(String, String)>) -> Result<()> {
    let mut logged = tx
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_local_changes WHERE kind=?1 AND entity_id=?2)")
        .map_err(|_| SAVE_FAILED.to_string())?;
    let mut baseline = tx
        .prepare_cached("SELECT value_json FROM account_sync_baseline_rows WHERE local_profile_id=?1 AND kind=?2 AND entity_id=?3")
        .map_err(|_| SAVE_FAILED.to_string())?;
    let mut delete = tx
        .prepare_cached("DELETE FROM sync_local_changes WHERE kind=?1 AND entity_id=?2")
        .map_err(|_| SAVE_FAILED.to_string())?;
    for (kind_text, id) in keys {
        if !logged.query_row(params![kind_text, id], |row| row.get::<_, bool>(0)).map_err(|_| SAVE_FAILED.to_string())? {
            continue;
        }
        let Some(kind) = parse_kind(kind_text) else { continue };
        let Ok(local) = sync_apply::local_entity_value(tx, profile, kind, id) else { continue };
        let stored: Option<String> = baseline
            .query_row(params![profile, kind_text, id], |row| row.get(0))
            .optional()
            .map_err(|_| SAVE_FAILED.to_string())?;
        let Ok(stored) = stored.map(|text| serde_json::from_str::<Value>(&text)).transpose() else { continue };
        let equal = match (local, stored) {
            (None, None) => true,
            (Some(local), Some(stored)) => strip_updated_at(local) == strip_updated_at(sync_apply::normalized_value(&stored)),
            _ => false,
        };
        if equal {
            delete.execute(params![kind_text, id]).map_err(|_| SAVE_FAILED.to_string())?;
        }
    }
    Ok(())
}

/// The round's r must be a mark the log has reached: one above it would delete entries the
/// planner never read.
fn require_read_mark(tx: &Connection, mark: i64) -> Result<()> {
    if mark < 0 || mark > log_mark(tx)? {
        return Err(INVALID.into());
    }
    Ok(())
}

/// After a full round or a first link: entries up to r go, then every settled key's entries.
pub(super) fn compact_full(tx: &Connection, profile: &str, log_mark: i64) -> Result<()> {
    require_read_mark(tx, log_mark)?;
    tx.execute("DELETE FROM sync_local_changes WHERE seq<=?1", [log_mark]).map_err(|_| SAVE_FAILED.to_string())?;
    let mut statement = tx
        .prepare("SELECT DISTINCT kind,entity_id FROM sync_local_changes")
        .map_err(|_| SAVE_FAILED.to_string())?;
    let keys = statement
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|_| SAVE_FAILED.to_string())?
        .collect::<rusqlite::Result<BTreeSet<_>>>()
        .map_err(|_| SAVE_FAILED.to_string())?;
    settle(tx, profile, &keys)
}

/// After a delta round: only keys in W. Entries up to r of those keys go, then the settled
/// ones; every entry of a key outside W stays (design §5.2).
fn compact_working_set(tx: &Connection, profile: &str, log_mark: i64, keys: &BTreeSet<(String, String)>) -> Result<()> {
    require_read_mark(tx, log_mark)?;
    let mut delete = tx
        .prepare_cached("DELETE FROM sync_local_changes WHERE kind=?1 AND entity_id=?2 AND seq<=?3")
        .map_err(|_| SAVE_FAILED.to_string())?;
    for (kind, id) in keys {
        delete.execute(params![kind, id, log_mark]).map_err(|_| SAVE_FAILED.to_string())?;
    }
    settle(tx, profile, keys)
}

/// Marks the outbox up to the round's high-water and drops the tombstones it carried, as
/// `auth_complete_account_sync` does.
fn mark_outbox(tx: &Connection, profile: &str, outbox_high_water: i64, completed_at: &str) -> Result<()> {
    if outbox_high_water < 0 {
        return Err(INVALID.into());
    }
    tx.execute("UPDATE mutation_outbox SET synced_at=?2 WHERE user_id=?1 AND sequence<=?3 AND synced_at IS NULL", params![profile, completed_at, outbox_high_water])
        .map_err(|_| SAVE_FAILED.to_string())?;
    tx.execute("DELETE FROM tombstones WHERE user_id=?1 AND mutation_id IN (SELECT mutation_id FROM mutation_outbox WHERE user_id=?1 AND sequence<=?2 AND synced_at IS NOT NULL)", params![profile, outbox_high_water])
        .map_err(|_| SAVE_FAILED.to_string())?;
    Ok(())
}

fn require_token(token: &str) -> Result<()> {
    if valid_hash(token) { Ok(()) } else { Err(INVALID.into()) }
}

/// `auth_apply_account_sync_delta`: a delta round's local commit, one transaction (design §5.3).
fn apply_delta(db: &mut Connection, args: DeltaArgs) -> Result<()> {
    require_token(&args.expected_token)?;
    require_token(&args.token)?;
    args.expected_cursor.validate()?;
    args.cursor.validate()?;
    args.cursor.follows(&args.expected_cursor)?;
    db::instant_key(&args.completed_at)?;
    let working = key_set(&args.working_keys);
    if working.len() != args.working_keys.len() {
        return Err(INVALID.into());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
    db::owner(&tx, &args.profile_id)?;
    let profile = args.profile_id.as_str();
    // 1. Compare-and-set the token and the cursor.
    require_cursor(&tx, profile, Some(&args.hosted_user_id), &args.expected_token, &args.expected_cursor)?;
    // 2. The local writes, each compared with its expected row; one refusal refuses all.
    sync_apply::apply(&tx, profile, &args.local_writes)?;
    // 3. The baseline rows of W that change (H_W, with the reply's rows for T).
    write_baseline_rows(&tx, profile, &args.baseline_rows, Some(&working))?;
    // 4. The cursor, its contract and the token.
    set_cursor(&tx, profile, Some(&args.cursor))?;
    tx.execute(
        "UPDATE account_sync_baselines SET baseline_fingerprint=?2,delta_rounds=delta_rounds+1,completed_at=?3 WHERE local_profile_id=?1",
        params![profile, args.token, args.completed_at],
    )
    .map_err(|_| SAVE_FAILED.to_string())?;
    tx.execute("INSERT INTO sync_cursors(user_id,name,value,updated_at) VALUES(?1,'account-sync',?2,?3) ON CONFLICT(user_id,name) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
        params![profile, args.token, args.completed_at]).map_err(|_| SAVE_FAILED.to_string())?;
    // 5. Key-scoped compaction over W.
    compact_working_set(&tx, profile, args.log_mark, &working)?;
    // 6. The outbox.
    mark_outbox(&tx, profile, args.outbox_high_water, &args.completed_at)?;
    // 7. The journal.
    tx.execute("DELETE FROM account_sync_journal WHERE local_profile_id=?1", [profile]).map_err(|_| SAVE_FAILED.to_string())?;
    tx.commit().map_err(|_| SAVE_FAILED.to_string())
}

/// `auth_advance_sync_cursor`: a round with no seeds stores the read's head (design §4.2).
fn advance_cursor(db: &mut Connection, args: AdvanceArgs) -> Result<()> {
    require_token(&args.expected_token)?;
    args.expected_cursor.validate()?;
    args.cursor.validate()?;
    args.cursor.follows(&args.expected_cursor)?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
    let profile = linked_profile(&tx)?;
    require_cursor(&tx, &profile, None, &args.expected_token, &args.expected_cursor)?;
    set_cursor(&tx, &profile, Some(&args.cursor))?;
    tx.commit().map_err(|_| SAVE_FAILED.to_string())
}

/// `auth_record_sync_lost_reply`: a refused local finish keeps today's lost-reply baseline for W
/// and waits for a full round. No log compaction (design §5.4 item 4).
fn record_lost_reply(db: &mut Connection, args: LostReplyArgs) -> Result<()> {
    require_token(&args.expected_token)?;
    if let Some(at) = &args.completed_at {
        db::instant_key(at)?;
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
    let profile = linked_profile(&tx)?;
    let state = baseline_state(&tx, &profile)?.ok_or(STALE)?;
    if state.1 != args.expected_token {
        return Err(STALE.into());
    }
    write_baseline_rows(&tx, &profile, &args.baseline_rows, None)?;
    tx.execute("UPDATE account_sync_baselines SET force_full=1 WHERE local_profile_id=?1", [&profile])
        .map_err(|_| SAVE_FAILED.to_string())?;
    let completed_at = match args.completed_at {
        Some(at) => at,
        None => tx.query_row("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now')", [], |row| row.get(0)).map_err(error)?,
    };
    mark_outbox(&tx, &profile, args.outbox_high_water, &completed_at)?;
    tx.execute("DELETE FROM account_sync_journal WHERE local_profile_id=?1", [&profile]).map_err(|_| SAVE_FAILED.to_string())?;
    tx.commit().map_err(|_| SAVE_FAILED.to_string())
}

/// `auth_append_sync_log`: the local audit's keys whose local value is not same as the
/// baseline's (design §5.6). Safe to repeat.
fn append_sync_log(db: &mut Connection, args: AppendArgs) -> Result<()> {
    db::instant_key(&args.audited_at)?;
    if args.keys.iter().any(|(_, id)| id.is_empty()) {
        return Err(INVALID.into());
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
    let profile = linked_profile(&tx)?;
    let changed = tx
        .execute("UPDATE account_sync_baselines SET audit_checked_at=?2 WHERE local_profile_id=?1", params![profile, args.audited_at])
        .map_err(|_| SAVE_FAILED.to_string())?;
    if changed != 1 {
        return Err(SAVE_FAILED.into());
    }
    let mut insert = tx
        .prepare_cached("INSERT INTO sync_local_changes(kind,entity_id) VALUES(?1,?2)")
        .map_err(|_| SAVE_FAILED.to_string())?;
    for (kind, id) in &args.keys {
        insert.execute(params![kind_name(*kind), id]).map_err(|_| SAVE_FAILED.to_string())?;
    }
    drop(insert);
    tx.commit().map_err(|_| SAVE_FAILED.to_string())
}

/// `auth_record_sync_check` (an addition to design §5.3): sets `force_full` (never clears it;
/// a completed full round does) and records the hosted digest audit's time. The runtime needs
/// it for every `force_full` trigger of §5.5 that is not a store transaction of its own (a
/// planner or closure error, `T ⊄ W`, a step-2 mismatch, an unknown kind, a digest mismatch,
/// a full-mode journal recovery) and for `digest_checked_at`.
fn record_sync_check(db: &mut Connection, args: CheckArgs) -> Result<()> {
    if let Some(at) = &args.digest_checked_at {
        db::instant_key(at)?;
    }
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate).map_err(error)?;
    let profile = linked_profile(&tx)?;
    let changed = tx
        .execute(
            "UPDATE account_sync_baselines SET force_full=CASE WHEN ?2 THEN 1 ELSE force_full END,digest_checked_at=coalesce(?3,digest_checked_at) WHERE local_profile_id=?1",
            params![profile, args.force_full, args.digest_checked_at],
        )
        .map_err(|_| SAVE_FAILED.to_string())?;
    if changed != 1 {
        return Err(SAVE_FAILED.into());
    }
    tx.commit().map_err(|_| SAVE_FAILED.to_string())
}
