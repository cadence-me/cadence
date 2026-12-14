use super::{db, rows::*, AccountSyncWrite};
use chrono::{DateTime, Duration, Timelike, Utc};
use rusqlite::{params, Connection};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};

// Generated from the account sync contract (sync_contract.generated.rs); every match on it below
// is hand-written and exhaustive, so a new kind does not compile until each one has an arm.
pub use super::sync_contract::AccountSyncEntityKind;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum AccountSyncOperation {
    Upsert,
    Delete,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct AccountSyncEntity {
    kind: AccountSyncEntityKind,
    id: String,
    value: Value,
}

// Use the same native row types as apply, before any hosted or local commit.
pub fn validate_snapshot(profile: &str, entities: &[AccountSyncEntity]) -> db::Result<()> {
    validate_entity_counts(entities.iter().map(|entity| entity.kind))?;
    for entity in entities {
        let value = owned_value(profile, &entity.value)?;
        match entity.kind {
            AccountSyncEntityKind::Profile => {
                validate_profile_value(&entity.value)?;
            }
            AccountSyncEntityKind::Category => { decode_row::<Category>(value)?; }
            AccountSyncEntityKind::Behavior => { decode_row::<Behavior>(value)?; }
            AccountSyncEntityKind::Schedule => { decode_row::<BehaviorSchedule>(value)?; }
            AccountSyncEntityKind::ScheduleSlot => { decode_row::<BehaviorScheduleSlot>(value)?; }
            AccountSyncEntityKind::DefinitionEvent => { decode_row::<BehaviorDefinitionEvent>(value)?; }
            AccountSyncEntityKind::ConfigurationEvent => { decode_row::<BehaviorConfigurationEvent>(value)?; }
            AccountSyncEntityKind::Occurrence => { decode_row::<Occurrence>(value)?; }
            AccountSyncEntityKind::StatusEvent => { decode_row::<OccurrenceStatusEvent>(value)?; }
            AccountSyncEntityKind::TimeSession => { decode_row::<OccurrenceTimeSession>(value)?; }
            AccountSyncEntityKind::ImportRun => { decode_row::<BehaviorLogImportRun>(value)?; }
            AccountSyncEntityKind::Mapping => { decode_row::<BehaviorLogImportRecordMapping>(value)?; }
            AccountSyncEntityKind::ImportedNote => { decode_row::<ImportedNote>(value)?; }
            AccountSyncEntityKind::ImportedIntervention => { decode_row::<ImportedIntervention>(value)?; }
            AccountSyncEntityKind::ReminderDelivery => { decode_row::<ReminderDelivery>(value)?; }
            AccountSyncEntityKind::NoteShortcutState => { decode_row::<NoteShortcutState>(value)?; }
            AccountSyncEntityKind::PlaceLabelSettings => { decode_row::<PlaceLabelSettings>(value)?; }
            AccountSyncEntityKind::PlaceMarker => { decode_row::<PlaceMarker>(value)?; }
            AccountSyncEntityKind::CompletionPlaceLabel => { decode_row::<CompletionPlaceLabel>(value)?; }
            AccountSyncEntityKind::WhereSuggestionDismissal => { decode_row::<WhereSuggestionDismissal>(value)?; }
            AccountSyncEntityKind::DayNote => { decode_row::<DayNote>(value)?; }
            AccountSyncEntityKind::BehaviorSourceLink => { decode_row::<BehaviorSourceLink>(value)?; }
            AccountSyncEntityKind::OccurrenceSourceMatch => { decode_row::<OccurrenceSourceMatch>(value)?; }
            AccountSyncEntityKind::OccurrenceMove => { decode_row::<OccurrenceMove>(value)?; }
            AccountSyncEntityKind::Period => { super::period::validate(&decode_row::<Period>(value)?)?; }
        }
    }
    Ok(())
}

fn decode_row<T: DeserializeOwned>(value: Value) -> db::Result<T> {
    serde_json::from_value(value).map_err(|error| {
        if error.to_string().starts_with("unknown field `") {
            "Update Cadence before synchronizing account data."
        } else {
            "A synced row does not match the local model."
        }.to_string()
    })
}

pub fn apply(db: &Connection, profile: &str, writes: &[AccountSyncWrite]) -> db::Result<()> {
    apply_mode(db, profile, writes, false)
}

pub fn apply_first_link(
    db: &Connection,
    profile: &str,
    writes: &[AccountSyncWrite],
) -> db::Result<()> {
    apply_mode(db, profile, writes, true)
}

fn apply_mode(
    db: &Connection,
    profile: &str,
    writes: &[AccountSyncWrite],
    replacement: bool,
) -> db::Result<()> {
    if replacement {
        db.execute_batch("PRAGMA defer_foreign_keys = ON;")
            .map_err(db::error)?;
    }
    validate_entity_counts(writes.iter().map(|write| write.kind))?;
    let occurrence_deletes: HashSet<String> = writes
        .iter()
        .filter(|write| {
            write.kind == AccountSyncEntityKind::Occurrence
                && write.operation == AccountSyncOperation::Delete
        })
        .map(|write| write.id.clone())
        .collect();
    // Ticket 412: twins whose data all moves to the kept Occurrence, judged before any write.
    let mut twin_deletes = HashSet::new();
    if !replacement {
        for write in writes {
            if write.kind == AccountSyncEntityKind::Occurrence
                && write.operation == AccountSyncOperation::Delete
                && moves_to_twin(db, profile, write, writes)?
            {
                twin_deletes.insert(write.id.clone());
            }
        }
    }
    let mut keys = HashSet::new();
    for write in writes {
        db::valid_id(&write.id).or_else(|error| {
            if (matches!(write.kind, AccountSyncEntityKind::Profile) && write.id == "profile")
                || (matches!(write.kind, AccountSyncEntityKind::NoteShortcutState)
                    && (write.id == "global" || write.id == db::DAY_NOTE_SHORTCUT_POOL_ID))
                || (matches!(write.kind, AccountSyncEntityKind::PlaceLabelSettings)
                    && write.id == "place_labels")
                || (matches!(write.kind, AccountSyncEntityKind::PlaceMarker)
                    && db::valid_place_ref(&write.id))
            {
                Ok(())
            } else {
                Err(error)
            }
        })?;
        if !keys.insert(format!("{:?}:{}", write.kind, write.id)) {
            return Err("The account sync plan writes the same record twice.".into());
        }
        validate_write(db, profile, write, replacement, &occurrence_deletes, writes)?;
    }
    let status_depths = dependency_depths(
        writes,
        |write| matches!(write.kind, AccountSyncEntityKind::StatusEvent),
        "revises_event_id",
    )?;
    let import_depths = dependency_depths(
        writes,
        |write| matches!(write.kind, AccountSyncEntityKind::ImportRun),
        "accepted_preview_run_id",
    )?;
    let linked_children = locally_linked_children(db, profile)?;
    let mut ordered: Vec<&AccountSyncWrite> = writes.iter().collect();
    ordered.sort_by_key(|write| {
        let depth = match write.kind {
            AccountSyncEntityKind::StatusEvent => {
                status_depths.get(write.id.as_str()).copied().unwrap_or(0)
            }
            AccountSyncEntityKind::ImportRun => {
                import_depths.get(write.id.as_str()).copied().unwrap_or(0)
            }
            // Sub-behaviors: a stored child is rewritten unlinked before any other Behavior,
            // so a parent that turns into an opportunity in the same batch has no child left.
            AccountSyncEntityKind::Behavior => usize::from(!linked_children.contains(write.id.as_str())),
            _ => 0,
        };
        (
            mutation_order(write, replacement),
            if write.operation == AccountSyncOperation::Delete {
                usize::MAX - depth
            } else {
                depth
            },
            write.id.as_str(),
        )
    });
    let parked = park_moving_identities(db, profile, writes, replacement)?;
    for write in ordered {
        match write.kind {
            AccountSyncEntityKind::Profile => profile_write(db, profile, write)?,
            AccountSyncEntityKind::Category => {
                row_write::<Category>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::Behavior => behavior_write(db, profile, write)?,
            AccountSyncEntityKind::Schedule => {
                row_write::<BehaviorSchedule>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::ScheduleSlot => row_write_parked::<BehaviorScheduleSlot>(
                db, profile, write, false, false, parked.contains(&(write.kind, write.id.as_str())),
            )?,
            AccountSyncEntityKind::DefinitionEvent => {
                row_write::<BehaviorDefinitionEvent>(db, profile, write, !replacement, false)?
            }
            AccountSyncEntityKind::ConfigurationEvent => {
                row_write::<BehaviorConfigurationEvent>(db, profile, write, !replacement, false)?
            }
            AccountSyncEntityKind::Occurrence => row_write_parked::<Occurrence>(
                db, profile, write, false, !replacement && !twin_deletes.contains(&write.id), parked.contains(&(write.kind, write.id.as_str())),
            )?,
            // Ticket 403 (D39): append-only history leaves only with its deleted Occurrence.
            AccountSyncEntityKind::StatusEvent if !replacement && deletes_with_occurrence(write, &occurrence_deletes) => {
                row_write::<OccurrenceStatusEvent>(db, profile, write, false, false)?
            }
            // Ticket 412: a row of a deleted twin arrives on the kept Occurrence, id unchanged.
            AccountSyncEntityKind::StatusEvent if !replacement && twin_move(write, &occurrence_deletes).is_some() => {
                moved_row_write::<OccurrenceStatusEvent>(db, profile, write)?
            }
            AccountSyncEntityKind::StatusEvent => {
                row_write::<OccurrenceStatusEvent>(db, profile, write, !replacement, false)?
            }
            AccountSyncEntityKind::TimeSession if !replacement && twin_move(write, &occurrence_deletes).is_some() => {
                moved_row_write::<OccurrenceTimeSession>(db, profile, write)?
            }
            AccountSyncEntityKind::TimeSession => {
                row_write::<OccurrenceTimeSession>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::ImportRun => {
                row_write::<BehaviorLogImportRun>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::Mapping => row_write::<BehaviorLogImportRecordMapping>(
                db,
                profile,
                write,
                !replacement,
                false,
            )?,
            AccountSyncEntityKind::ImportedNote => {
                row_write::<ImportedNote>(db, profile, write, false, false)?
            }
            // Ticket 405 (B6): deleting the Occurrence earlier in this plan already set the
            // row's occurrence_id to null (ON DELETE SET NULL), as the plan expects next.
            AccountSyncEntityKind::ImportedIntervention => row_write::<ImportedIntervention>(
                db, profile, &after_occurrence_deletes(write, &occurrence_deletes), false, false,
            )?,
            AccountSyncEntityKind::ReminderDelivery if !replacement && twin_move(write, &occurrence_deletes).is_some() => {
                moved_row_write::<ReminderDelivery>(db, profile, write)?
            }
            AccountSyncEntityKind::ReminderDelivery => {
                row_write::<ReminderDelivery>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::NoteShortcutState => {
                row_write::<NoteShortcutState>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::PlaceLabelSettings => {
                row_write::<PlaceLabelSettings>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::PlaceMarker => {
                row_write::<PlaceMarker>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::CompletionPlaceLabel => {
                row_write::<CompletionPlaceLabel>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::WhereSuggestionDismissal => {
                row_write::<WhereSuggestionDismissal>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::DayNote => row_write::<DayNote>(db, profile, write, false, false)?,
            AccountSyncEntityKind::BehaviorSourceLink => {
                row_write::<BehaviorSourceLink>(db, profile, write, false, false)?
            }
            AccountSyncEntityKind::OccurrenceSourceMatch => {
                row_write::<OccurrenceSourceMatch>(db, profile, write, false, false)?
            }
            // Advisor Phase 2B: append-only on the server; a delete only follows its Behavior's.
            AccountSyncEntityKind::OccurrenceMove => {
                row_write::<OccurrenceMove>(db, profile, write, false, false)?
            }
            // Ticket 374: the generic row path. The hosted trigger holds the cap of 500.
            AccountSyncEntityKind::Period => row_write::<Period>(db, profile, write, false, false)?,
        }
    }
    link_sub_behaviors(db, profile, writes)?;
    if writes.iter().any(|w| matches!(w.kind, AccountSyncEntityKind::Behavior | AccountSyncEntityKind::ScheduleSlot)) {
        super::behavior::validate_routine_members(db, profile)?;
    }
    Ok(())
}

/// The stored sub-behaviors of this profile.
fn locally_linked_children(db: &Connection, profile: &str) -> db::Result<HashSet<String>> {
    let mut statement = db
        .prepare("SELECT id FROM behaviors WHERE user_id=?1 AND parent_behavior_id IS NOT NULL")
        .map_err(db::error)?;
    let rows = statement
        .query_map(params![profile], |row| row.get::<_, String>(0))
        .map_err(db::error)?;
    rows.collect::<std::result::Result<HashSet<_>, _>>().map_err(db::error)
}

/// Sub-behaviors: `behavior_write` stores every Behavior unlinked, so the depth-1
/// triggers never see a half-applied regroup. The links go back once every row exists.
fn link_sub_behaviors(db: &Connection, profile: &str, writes: &[AccountSyncWrite]) -> db::Result<()> {
    for write in writes {
        if write.kind != AccountSyncEntityKind::Behavior || write.operation != AccountSyncOperation::Upsert {
            continue;
        }
        let value = write.value.as_ref().ok_or("An account sync upsert requires a value.")?;
        let Some(parent) = value["parent_behavior_id"].as_str() else {
            continue;
        };
        db.execute(
            "UPDATE behaviors SET parent_behavior_id=?3,inherit_parent_schedule=?4,routine_schedule=?5 WHERE user_id=?1 AND id=?2",
            params![profile, write.id, parent, value["inherit_parent_schedule"] == true,
                value["routine_schedule"].as_object().map(|meta| json!(meta).to_string())],
        )
        .map_err(db::error)?;
    }
    Ok(())
}

fn dependency_depths<'a>(
    writes: &'a [AccountSyncWrite],
    matches_kind: impl Fn(&AccountSyncWrite) -> bool,
    parent_field: &str,
) -> db::Result<HashMap<&'a str, usize>> {
    let parents: HashMap<&str, Option<&str>> = writes
        .iter()
        .filter(|write| matches_kind(write))
        .map(|write| {
            let row = match write.operation {
                AccountSyncOperation::Upsert => write.value.as_ref(),
                AccountSyncOperation::Delete => write.expected.as_ref(),
            };
            (
                write.id.as_str(),
                row.and_then(|value| value.get(parent_field))
                    .and_then(Value::as_str),
            )
        })
        .collect();
    let mut depths = HashMap::new();
    for id in parents.keys().copied() {
        if depths.contains_key(id) {
            continue;
        }
        let mut path = Vec::new();
        let mut seen = HashSet::new();
        let mut current = id;
        while !depths.contains_key(current) {
            if !seen.insert(current) {
                return Err("Account sync history contains a dependency cycle.".into());
            }
            path.push(current);
            let Some(parent) = parents
                .get(current)
                .copied()
                .flatten()
                .filter(|parent| parents.contains_key(parent))
            else {
                depths.insert(current, 0);
                path.pop();
                break;
            };
            current = parent;
        }
        let mut depth = depths.get(current).copied().unwrap_or(0);
        while let Some(child) = path.pop() {
            depth += 1;
            depths.insert(child, depth);
        }
    }
    Ok(depths)
}

fn validate_entity_counts(kinds: impl Iterator<Item = AccountSyncEntityKind>) -> db::Result<()> {
    let mut counts = HashMap::new();
    for kind in kinds {
        let count = counts.entry(kind).or_insert(0usize);
        *count += 1;
        if *count > db::READ_LIMIT {
            return Err("An account sync collection exceeds 100,000 writes.".into());
        }
    }
    Ok(())
}

fn behavior_write(db: &Connection, profile: &str, write: &AccountSyncWrite) -> db::Result<()> {
    let current = db::read::<Behavior>(
        db,
        "SELECT * FROM behaviors WHERE user_id=?1 AND id=?2",
        &[profile.to_string().into(), write.id.clone().into()],
    )?
    .into_iter()
    .next();
    let changes_behavior = write.operation == AccountSyncOperation::Upsert
        && match current.as_ref() {
            None => true,
            Some(row) => Some(normalized(row)?) != write.value,
        };
    let mut unlinked = write.clone();
    if let Some(value) = unlinked.value.as_mut().and_then(Value::as_object_mut) {
        if value.get("parent_behavior_id").is_some_and(|parent| !parent.is_null()) {
            if value.get("routine_schedule").is_some_and(|meta| meta["kind"] == "follow") {
                value.insert("routine_schedule".into(), Value::Null);
            }
            value.insert("parent_behavior_id".into(), Value::Null);
            value.insert("inherit_parent_schedule".into(), Value::Bool(false));
        }
    }
    row_write::<Behavior>(db, profile, &unlinked, false, false)?;
    if changes_behavior {
        let changed = db.execute(
            "INSERT INTO behavior_revisions(user_id,behavior_id,revision) VALUES(?1,?2,1) ON CONFLICT(behavior_id) DO UPDATE SET revision=behavior_revisions.revision+1 WHERE behavior_revisions.user_id=excluded.user_id",
            params![profile, write.id],
        ).map_err(db::error)?;
        if changed != 1 {
            return Err("A synced Behavior revision belongs to another profile.".into());
        }
    }
    Ok(())
}

fn validate_write(
    db: &Connection,
    profile: &str,
    write: &AccountSyncWrite,
    replacement: bool,
    occurrence_deletes: &HashSet<String>,
    writes: &[AccountSyncWrite],
) -> db::Result<()> {
    if !replacement
        && write.operation == AccountSyncOperation::Delete
        && matches!(
            write.kind,
            AccountSyncEntityKind::Behavior
                | AccountSyncEntityKind::ImportRun
                | AccountSyncEntityKind::ImportedNote
                | AccountSyncEntityKind::ImportedIntervention
        )
    {
        // Ticket 405 (B21): a time session may leave (Reset tracked time); its Occurrence
        // still refuses deletion while it holds one, so no deletion takes tracked time along.
        return Err(
            "Account sync cannot delete synchronized provenance or delivery history.".into(),
        );
    }
    match write.kind {
        AccountSyncEntityKind::Profile => validate_profile_write(db, write),
        AccountSyncEntityKind::Category => {
            validate_row_write::<Category>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::Behavior => {
            if write.operation == AccountSyncOperation::Upsert {
                let value = write
                    .value
                    .as_ref()
                    .and_then(Value::as_object)
                    .ok_or("An account sync upsert requires a value.")?;
                // Generated from the contract: every later Behavior field, minus the recorded exceptions.
                if Behavior::UPSERT_REQUIRED
                    .iter()
                    .any(|field| !value.contains_key(*field))
                {
                    return Err("Update Cadence before synchronizing Behavior changes.".into());
                }
            }
            validate_row_write::<Behavior>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::Schedule => {
            validate_row_write::<BehaviorSchedule>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::ScheduleSlot => {
            validate_row_write::<BehaviorScheduleSlot>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::DefinitionEvent => {
            validate_row_write::<BehaviorDefinitionEvent>(db, profile, write, !replacement, false)
        }
        AccountSyncEntityKind::ConfigurationEvent => {
            validate_row_write::<BehaviorConfigurationEvent>(
                db,
                profile,
                write,
                !replacement,
                false,
            )
        }
        AccountSyncEntityKind::Occurrence => {
            // Ticket 412: a twin whose data all moves to the kept Occurrence may leave resolved.
            let twin = !replacement && write.operation == AccountSyncOperation::Delete && moves_to_twin(db, profile, write, writes)?;
            validate_row_write::<Occurrence>(db, profile, write, false, !replacement && !twin)?;
            // Contract 8: every Occurrence write names its origin, and a row keeps it.
            if write.operation == AccountSyncOperation::Upsert {
                let value = write
                    .value
                    .as_ref()
                    .and_then(Value::as_object)
                    .ok_or("An account sync upsert requires a value.")?;
                if Occurrence::UPSERT_REQUIRED.iter().any(|field| !value.contains_key(*field)) {
                    return Err("Update Cadence before synchronizing account data.".into());
                }
                if write
                    .expected
                    .as_ref()
                    .is_some_and(|expected| expected.get("origin") != value.get("origin"))
                {
                    return Err("An Occurrence keeps its origin.".into());
                }
            }
            if !replacement && write.operation == AccountSyncOperation::Delete {
                validate_occurrence_delete(db, profile, write, writes)?;
            }
            Ok(())
        }
        // Ticket 403 (D39): append-only history leaves only with its deleted Occurrence.
        AccountSyncEntityKind::StatusEvent if !replacement && deletes_with_occurrence(write, occurrence_deletes) => {
            validate_row_write::<OccurrenceStatusEvent>(db, profile, write, false, false)
        }
        // Ticket 412: an event of a deleted twin moves to the kept Occurrence unchanged.
        AccountSyncEntityKind::StatusEvent if !replacement && twin_move(write, occurrence_deletes).is_some() => {
            validate_row_write::<OccurrenceStatusEvent>(db, profile, write, false, false)?;
            let (from, to) = twin_move(write, occurrence_deletes).expect("checked above");
            if !is_twin(writes, from, to) {
                return Err("Account sync can move history only to the same scheduled Occurrence.".into());
            }
            let (Some(Value::Object(expected)), Some(Value::Object(value))) = (write.expected.as_ref(), write.value.as_ref()) else {
                return Err("Account sync cannot rewrite append-only history.".into());
            };
            if expected.iter().any(|(name, before)| name != "occurrence_id" && value.get(name) != Some(before))
                || value.keys().any(|name| !expected.contains_key(name))
            {
                return Err("Account sync cannot rewrite append-only history.".into());
            }
            Ok(())
        }
        AccountSyncEntityKind::TimeSession if !replacement && twin_move(write, occurrence_deletes).is_some() => {
            validate_row_write::<OccurrenceTimeSession>(db, profile, write, false, false)?;
            let (from, to) = twin_move(write, occurrence_deletes).expect("checked above");
            if !is_twin(writes, from, to) {
                return Err("Account sync can move tracked time only to the same scheduled Occurrence.".into());
            }
            Ok(())
        }
        AccountSyncEntityKind::StatusEvent => {
            validate_row_write::<OccurrenceStatusEvent>(db, profile, write, !replacement, false)
        }
        AccountSyncEntityKind::TimeSession => {
            validate_row_write::<OccurrenceTimeSession>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::ImportRun => {
            validate_row_write::<BehaviorLogImportRun>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::Mapping => validate_row_write::<BehaviorLogImportRecordMapping>(
            db,
            profile,
            write,
            !replacement,
            false,
        ),
        AccountSyncEntityKind::ImportedNote => {
            validate_row_write::<ImportedNote>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::ImportedIntervention => {
            validate_row_write::<ImportedIntervention>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::ReminderDelivery if !replacement => {
            if let Some((from, to)) = twin_move(write, occurrence_deletes) {
                if !is_twin(writes, from, to) {
                    return Err("Account sync can move a reminder only to the same scheduled Occurrence.".into());
                }
            }
            validate_reminder_write(db, profile, write, occurrence_deletes)
        }
        AccountSyncEntityKind::ReminderDelivery => {
            validate_row_write::<ReminderDelivery>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::NoteShortcutState => {
            validate_row_write::<NoteShortcutState>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::PlaceLabelSettings => {
            validate_row_write::<PlaceLabelSettings>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::PlaceMarker => {
            validate_row_write::<PlaceMarker>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::CompletionPlaceLabel => {
            validate_row_write::<CompletionPlaceLabel>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::WhereSuggestionDismissal => {
            validate_row_write::<WhereSuggestionDismissal>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::DayNote => {
            validate_row_write::<DayNote>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::BehaviorSourceLink => {
            validate_row_write::<BehaviorSourceLink>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::OccurrenceSourceMatch => {
            validate_row_write::<OccurrenceSourceMatch>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::OccurrenceMove => {
            validate_row_write::<OccurrenceMove>(db, profile, write, false, false)
        }
        AccountSyncEntityKind::Period => {
            if let (AccountSyncOperation::Upsert, Some(value)) = (write.operation, write.value.as_ref()) {
                super::period::validate(&decode_row::<Period>(owned_value(profile, value)?)?)?;
            }
            validate_row_write::<Period>(db, profile, write, false, false)
        }
    }
}

fn validate_reminder_write(
    db: &Connection,
    profile: &str,
    write: &AccountSyncWrite,
    occurrence_deletes: &HashSet<String>,
) -> db::Result<()> {
    validate_row_write::<ReminderDelivery>(db, profile, write, false, false)?;
    if write.operation == AccountSyncOperation::Delete {
        let expected = write.expected.as_ref();
        let occurrence_id = expected
            .and_then(|value| value.get("occurrence_id"))
            .and_then(Value::as_str)
            .ok_or("A reminder deletion is missing its Occurrence reference.")?;
        // A pending reminder nothing claimed or sent is a plan the account regenerates
        // (Ticket 405): its deletion follows the account even while its Occurrence stays.
        let disposable = expected.is_some_and(|value| {
            value.get("status").and_then(Value::as_str) == Some("pending")
                && ["sent_at", "processing_started_at", "import_run_id", "imported_intervention_id"]
                    .iter()
                    .all(|name| value.get(*name).is_none_or(Value::is_null))
        });
        if !disposable && !occurrence_deletes.contains(occurrence_id) {
            return Err("Account sync can delete a reminder only with its Occurrence.".into());
        }
        return Ok(());
    }
    if write
        .value
        .as_ref()
        .and_then(|value| value.get("occurrence_id"))
        .and_then(Value::as_str)
        .is_some_and(|occurrence_id| occurrence_deletes.contains(occurrence_id))
    {
        return Err("Account sync cannot retain a reminder whose Occurrence is deleted.".into());
    }
    let Some(previous) = write.expected.as_ref() else {
        return Ok(());
    };
    let next = write
        .value
        .as_ref()
        .ok_or("An account sync upsert requires a value.")?;
    let old_status = previous.get("status").and_then(Value::as_str);
    let new_status = next.get("status").and_then(Value::as_str);
    if matches!(old_status, Some("sent" | "failed")) && new_status == Some("pending") {
        return Err("A terminal reminder delivery cannot return to pending.".into());
    }
    if previous
        .get("processing_started_at")
        .is_some_and(|value| !value.is_null())
        && next.get("processing_started_at").is_none_or(Value::is_null)
    {
        return Err("A reminder delivery processing claim cannot be cleared.".into());
    }
    Ok(())
}

fn validate_occurrence_delete(
    db: &Connection,
    profile: &str,
    write: &AccountSyncWrite,
    writes: &[AccountSyncWrite],
) -> db::Result<()> {
    let occurrence = write
        .expected
        .as_ref()
        .ok_or("An Occurrence deletion requires its expected row.")?;
    let protected = occurrence.get("status").and_then(Value::as_str) != Some("unresolved")
        || occurrence
            .get("note")
            .and_then(Value::as_str)
            // Spaces only, as Postgres `btrim` and local generation trim a Note.
            .is_some_and(|note| !note.trim_matches(' ').is_empty())
        || db.query_row(
            "SELECT EXISTS(SELECT 1 FROM occurrence_time_sessions WHERE user_id=?1 AND occurrence_id=?2)",
            params![profile, write.id],
            |row| row.get::<_, bool>(0),
        ).map_err(db::error)?
        || !status_history_may_leave(db, profile, write, occurrence, writes)?;
    if protected && !moves_to_twin(db, profile, write, writes)? {
        return Err("Account sync cannot delete an Occurrence with a Note, status history, tracked time, or resolved status.".into());
    }
    let reminder_ids = db::read::<ReminderDelivery>(
        db,
        "SELECT * FROM reminder_deliveries WHERE user_id=?1 AND occurrence_id=?2",
        &[profile.to_string().into(), write.id.clone().into()],
    )?;
    for reminder in reminder_ids {
        if !writes.iter().any(|candidate| {
            candidate.kind == AccountSyncEntityKind::ReminderDelivery
                && candidate.id == reminder.id
                && (candidate.operation == AccountSyncOperation::Delete
                    || moved_from(candidate) == Some(write.id.as_str()))
        }) {
            return Err(
                "Account sync must delete every attached reminder before its Occurrence.".into(),
            );
        }
    }
    Ok(())
}

/// Ticket 403 (D39, the scheduler wins): a scheduled, Unresolved Occurrence's tap and undo
/// history leaves with it when the plan deletes every one of its status events. Without
/// status history nothing more is required; an opportunity Occurrence keeps its history,
/// as removing one by hand does.
///
/// The guard reads no clock. Generation decides that a row is still in the future when it
/// removes it; sync carries that decision later, often after the row's time has passed, so
/// a time check here would refuse a delete that was right when it was made and every later
/// sync with it. Postgres `apply_account_sync_plan` applies the same rule.
fn status_history_may_leave(
    db: &Connection,
    profile: &str,
    write: &AccountSyncWrite,
    occurrence: &Value,
    writes: &[AccountSyncWrite],
) -> db::Result<bool> {
    let mut statement = db
        .prepare("SELECT id FROM occurrence_status_events WHERE user_id=?1 AND occurrence_id=?2")
        .map_err(db::error)?;
    let events = statement
        .query_map(params![profile, write.id], |row| row.get::<_, String>(0))
        .map_err(db::error)?
        .collect::<std::result::Result<Vec<_>, _>>()
        .map_err(db::error)?;
    if events.is_empty() {
        return Ok(true);
    }
    if occurrence.get("origin").and_then(Value::as_str) != Some("scheduled") {
        return Ok(false);
    }
    Ok(events.iter().all(|id| {
        writes.iter().any(|candidate| {
            candidate.kind == AccountSyncEntityKind::StatusEvent
                && candidate.operation == AccountSyncOperation::Delete
                && candidate.id == *id
        })
    }))
}

/// A status event deletion whose Occurrence the same plan deletes.
fn deletes_with_occurrence(write: &AccountSyncWrite, occurrence_deletes: &HashSet<String>) -> bool {
    write.operation == AccountSyncOperation::Delete
        && write
            .expected
            .as_ref()
            .and_then(|value| value.get("occurrence_id"))
            .and_then(Value::as_str)
            .is_some_and(|occurrence_id| occurrence_deletes.contains(occurrence_id))
}

/// Ticket 412 (B8): a row of an Occurrence the plan deletes that arrives, id unchanged, on
/// another Occurrence: (from, to).
fn twin_move<'a>(write: &'a AccountSyncWrite, occurrence_deletes: &HashSet<String>) -> Option<(&'a str, &'a str)> {
    if write.operation != AccountSyncOperation::Upsert {
        return None;
    }
    let from = moved_from(write)?;
    let to = write.value.as_ref()?.get("occurrence_id")?.as_str()?;
    (from != to && occurrence_deletes.contains(from)).then_some((from, to))
}

fn moved_from(write: &AccountSyncWrite) -> Option<&str> {
    let from = write.expected.as_ref()?.get("occurrence_id")?.as_str()?;
    let to = write.value.as_ref()?.get("occurrence_id")?.as_str()?;
    (from != to).then_some(from)
}

/// The schedule identity of a scheduled Occurrence row (Behavior, local date, start, kind
/// and range end), as `occurrences_schedule_identity` and the resolver read it.
fn schedule_identity(row: &Value) -> Option<(String, String, String, String, Option<String>)> {
    if row.get("origin").and_then(Value::as_str) != Some("scheduled") {
        return None;
    }
    let text = |name: &str| row.get(name).and_then(Value::as_str).map(str::to_string);
    let time = |value: String| if value.len() == 5 { format!("{value}:00") } else { value.chars().take(8).collect() };
    let kind = text("schedule_kind")?;
    Some((
        text("behavior_id")?,
        text("local_date")?,
        time(text("schedule_start_time")?),
        kind.clone(),
        if kind == "range" { Some(time(text("schedule_end_time")?)) } else { None },
    ))
}

/// `to` is the kept twin of `from`: the plan deletes `from` and writes `to` with the same
/// schedule identity.
fn is_twin(writes: &[AccountSyncWrite], from: &str, to: &str) -> bool {
    let row = |id: &str, operation: AccountSyncOperation| writes.iter().find(|candidate| {
        candidate.kind == AccountSyncEntityKind::Occurrence && candidate.operation == operation && candidate.id == id
    });
    let deleted = row(from, AccountSyncOperation::Delete).and_then(|write| write.expected.as_ref()).and_then(schedule_identity);
    let kept = row(to, AccountSyncOperation::Upsert).and_then(|write| write.value.as_ref()).and_then(schedule_identity);
    deleted.is_some() && deleted == kept
}

/// Ticket 412 (B8): an Occurrence that holds data leaves only as the twin of a kept
/// Occurrence with the same schedule identity, and only when nothing it holds is lost:
/// - every status event and time session it holds moves there in this plan;
/// - every imported intervention that points to it moves there (the resolver moves them;
///   `ON DELETE SET NULL` would otherwise drop the link silently);
/// - a non-blank Note means the kept row has a non-blank Note;
/// - a resolved status means the kept row is resolved, unless the twin's status history
///   moves with it (a reviewed answer may then end Unresolved: every event stays);
/// - its completion place label leaves first (the resolver re-keys it to the kept id).
/// Its reminders move there or leave (`validate_occurrence_delete`).
/// Postgres never deletes such a twin: the kept copy is always the account's.
fn moves_to_twin(db: &Connection, profile: &str, write: &AccountSyncWrite, writes: &[AccountSyncWrite]) -> db::Result<bool> {
    let Some(identity) = write.expected.as_ref().and_then(schedule_identity) else {
        return Ok(false);
    };
    let Some(kept) = writes.iter().find(|candidate| {
        candidate.kind == AccountSyncEntityKind::Occurrence
            && candidate.operation == AccountSyncOperation::Upsert
            && candidate.id != write.id
            && candidate.value.as_ref().and_then(schedule_identity).as_ref() == Some(&identity)
    }) else {
        return Ok(false);
    };
    let (Some(twin), Some(kept_row)) = (write.expected.as_ref(), kept.value.as_ref()) else {
        return Ok(false);
    };
    // Spaces only, as `validate_occurrence_delete` trims a Note.
    let noted = |row: &Value| row.get("note").and_then(Value::as_str).is_some_and(|note| !note.trim_matches(' ').is_empty());
    let resolved = |row: &Value| row.get("status").and_then(Value::as_str) != Some("unresolved");
    if noted(twin) && !noted(kept_row) {
        return Ok(false);
    }
    let mut history = false;
    for (table, kind) in [
        ("occurrence_status_events", AccountSyncEntityKind::StatusEvent),
        ("occurrence_time_sessions", AccountSyncEntityKind::TimeSession),
        ("imported_interventions", AccountSyncEntityKind::ImportedIntervention),
    ] {
        let mut statement = db
            .prepare(&format!("SELECT id FROM {table} WHERE user_id=?1 AND occurrence_id=?2"))
            .map_err(db::error)?;
        let ids = statement
            .query_map(params![profile, write.id], |row| row.get::<_, String>(0))
            .map_err(db::error)?
            .collect::<std::result::Result<Vec<_>, _>>()
            .map_err(db::error)?;
        let moved = |id: &String| writes.iter().any(|candidate| {
            candidate.kind == kind
                && candidate.id == *id
                && candidate.operation == AccountSyncOperation::Upsert
                && moved_from(candidate) == Some(write.id.as_str())
                && candidate.value.as_ref().and_then(|value| value.get("occurrence_id")).and_then(Value::as_str) == Some(kept.id.as_str())
        });
        if !ids.iter().all(moved) {
            return Ok(false);
        }
        history |= kind == AccountSyncEntityKind::StatusEvent && !ids.is_empty();
    }
    if resolved(twin) && !resolved(kept_row) && !history {
        return Ok(false);
    }
    let labeled = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM completion_place_labels WHERE user_id=?1 AND id=?2)",
            params![profile, write.id],
            |row| row.get::<_, bool>(0),
        )
        .map_err(db::error)?;
    Ok(!labeled || writes.iter().any(|candidate| {
        candidate.kind == AccountSyncEntityKind::CompletionPlaceLabel
            && candidate.operation == AccountSyncOperation::Delete
            && candidate.id == write.id
    }))
}

/// Ticket 412: the twin's delete (earlier in this plan) cascaded the row away; validation
/// already compared it with the expected row, so it arrives on the kept Occurrence as an
/// insert with its id unchanged.
fn moved_row_write<T>(db: &Connection, profile: &str, write: &AccountSyncWrite) -> db::Result<()>
where
    T: StoredRow + PartialEq + DeserializeOwned,
{
    let current = db::read::<T>(
        db,
        &format!("SELECT * FROM {} WHERE user_id=?1 AND id=?2", T::TABLE),
        &[profile.to_string().into(), write.id.clone().into()],
    )?;
    if !current.is_empty() {
        return Err("A local record changed after sync planning.".into());
    }
    let next = owned_value(profile, write.value.as_ref().ok_or("An account sync upsert requires a value.")?)?;
    let row: T = decode_row(next)?;
    if normalized(&row)?["id"] != write.id {
        return Err("Account sync cannot change a record ID.".into());
    }
    db::insert(db, profile, &row)
}

/// Ticket 403 (B5): rows are written one at a time against non-deferrable unique indexes,
/// so a valid final state (two times swapped, every time shifted, a time removed and
/// another moved onto it) would pass through a duplicate. As the Behavior editor does,
/// park every existing time entry the plan moves or deletes, and every scheduled
/// Occurrence the plan gives a new identity, on a transaction-local value that cannot
/// match a real wall time. Each parked row is then rewritten or deleted by the plan;
/// validation already compared it with the planned expected row in this transaction.
fn park_moving_identities<'a>(
    db: &Connection,
    profile: &str,
    writes: &'a [AccountSyncWrite],
    replacement: bool,
) -> db::Result<HashSet<(AccountSyncEntityKind, &'a str)>> {
    let mut parked = HashSet::new();
    if replacement {
        return Ok(parked);
    }
    let differs = |write: &AccountSyncWrite, fields: &[&str]| {
        let (Some(expected), Some(value)) = (write.expected.as_ref(), write.value.as_ref()) else {
            return false;
        };
        fields.iter().any(|field| expected.get(*field) != value.get(*field))
    };
    for write in writes {
        if write.expected.is_none() {
            continue;
        }
        let (table, column) = match write.kind {
            AccountSyncEntityKind::ScheduleSlot
                if write.operation == AccountSyncOperation::Delete
                    || differs(write, &["behavior_id", "behavior_schedule_id", "start_time"]) =>
            {
                ("behavior_schedule_slots", "start_time")
            }
            AccountSyncEntityKind::Occurrence
                if write.operation == AccountSyncOperation::Upsert
                    && differs(write, &["behavior_id", "local_date", "schedule_start_time", "schedule_end_time", "schedule_kind", "origin"]) =>
            {
                ("occurrences", "schedule_start_time")
            }
            _ => continue,
        };
        let changed = db
            .execute(
                &format!("UPDATE {table} SET {column}='reserved:'||id WHERE user_id=?1 AND id=?2"),
                params![profile, write.id],
            )
            .map_err(db::error)?;
        if changed != 1 {
            return Err("A local record changed after sync planning.".into());
        }
        parked.insert((write.kind, write.id.as_str()));
    }
    Ok(parked)
}

fn validate_profile_write(db: &Connection, write: &AccountSyncWrite) -> db::Result<()> {
    if write.operation == AccountSyncOperation::Delete {
        return Err("Account sync cannot delete the local profile.".into());
    }
    let current = db::profile(db)?;
    let expected = write
        .expected
        .as_ref()
        .and_then(|value| value.get("timezone"))
        .and_then(Value::as_str);
    if expected != Some(current.timezone.as_str()) && write.expected.is_some() {
        return Err("A local record changed after sync planning.".into());
    }
    if write
        .value
        .as_ref()
        .and_then(|value| value.get("timezone"))
        .and_then(Value::as_str)
        .is_none()
    {
        return Err("The synced profile timezone is invalid.".into());
    }
    Ok(())
}

fn validate_row_write<T>(
    db: &Connection,
    profile: &str,
    write: &AccountSyncWrite,
    immutable: bool,
    protected_occurrence: bool,
) -> db::Result<()>
where
    T: StoredRow + PartialEq + DeserializeOwned,
{
    let current = stored_row::<T>(db, profile, &write.id)?;
    let current_json = current.as_ref().map(normalized).transpose()?;
    if current_json.as_ref() != write.expected.as_ref() {
        return Err("A local record changed after sync planning.".into());
    }
    if immutable && current.is_some() {
        return Err(if write.operation == AccountSyncOperation::Delete {
            "Account sync cannot delete append-only history."
        } else {
            "Account sync cannot rewrite append-only history."
        }
        .into());
    }
    if protected_occurrence
        && write.operation == AccountSyncOperation::Delete
        && current_json
            .as_ref()
            .is_some_and(|row| row["status"] != "unresolved")
    {
        return Err("Account sync cannot delete a resolved Occurrence.".into());
    }
    if write.operation == AccountSyncOperation::Upsert {
        let next = owned_value(
            profile,
            write
                .value
                .as_ref()
                .ok_or("An account sync upsert requires a value.")?,
        )?;
        let row: T = decode_row(next)?;
        if normalized(&row)?["id"] != write.id {
            return Err("Account sync cannot change a record ID.".into());
        }
    }
    Ok(())
}

fn mutation_order(write: &AccountSyncWrite, replacement: bool) -> (u8, u8) {
    let parent_first = match write.kind {
        AccountSyncEntityKind::Profile => 0,
        AccountSyncEntityKind::Category | AccountSyncEntityKind::ImportRun => 1,
        AccountSyncEntityKind::Behavior => 2,
        AccountSyncEntityKind::Schedule
        | AccountSyncEntityKind::DefinitionEvent
        | AccountSyncEntityKind::ConfigurationEvent => 3,
        AccountSyncEntityKind::ScheduleSlot => 4,
        AccountSyncEntityKind::Occurrence => 5,
        AccountSyncEntityKind::StatusEvent
        | AccountSyncEntityKind::TimeSession
        | AccountSyncEntityKind::Mapping
        | AccountSyncEntityKind::ImportedNote
        | AccountSyncEntityKind::ImportedIntervention => 6,
        AccountSyncEntityKind::ReminderDelivery => 8,
        AccountSyncEntityKind::NoteShortcutState => 9,
        // Settings precede markers, labels and dismissals; labels follow occurrences.
        AccountSyncEntityKind::PlaceLabelSettings => 10,
        AccountSyncEntityKind::PlaceMarker
        | AccountSyncEntityKind::CompletionPlaceLabel
        | AccountSyncEntityKind::WhereSuggestionDismissal => 11,
        AccountSyncEntityKind::DayNote => 12,
        // Ticket 320: read-only connector rows follow their Behavior and Occurrence.
        AccountSyncEntityKind::BehaviorSourceLink | AccountSyncEntityKind::OccurrenceSourceMatch => 13,
        // Advisor Phase 2B: read-only move records follow their Behavior.
        AccountSyncEntityKind::OccurrenceMove => 14,
        // Ticket 374: Periods reference only the profile.
        AccountSyncEntityKind::Period => 15,
    };
    let rank = if write.operation == AccountSyncOperation::Delete {
        u8::MAX - parent_first
    } else {
        parent_first
    };
    (
        if replacement {
            (write.operation == AccountSyncOperation::Upsert) as u8
        } else if write.operation == AccountSyncOperation::Delete
            && matches!(write.kind, AccountSyncEntityKind::Occurrence | AccountSyncEntityKind::ReminderDelivery | AccountSyncEntityKind::DayNote
                | AccountSyncEntityKind::CompletionPlaceLabel
                | AccountSyncEntityKind::BehaviorSourceLink | AccountSyncEntityKind::OccurrenceSourceMatch
                | AccountSyncEntityKind::OccurrenceMove | AccountSyncEntityKind::StatusEvent)
        {
            // Ticket 403: status events (validated to leave only with their Occurrence) go
            // first, revisions before what they revise, so no cascade rewrites history.
            // A merged same-date day note also leaves its unique date before the replacement row arrives.
            // Connector rows leave before the Occurrence or Behavior whose cascade would remove them.
            // Validated disposable rows must leave their unique schedule slot before replacement.
            // A completion place label leaves before its Occurrence, whose delete would cascade it (Ticket 412).
            0
        } else {
            1 + (write.operation == AccountSyncOperation::Delete) as u8
        },
        rank,
    )
}

fn profile_write(db: &Connection, profile: &str, write: &AccountSyncWrite) -> db::Result<()> {
    if write.operation == AccountSyncOperation::Delete {
        return Err("Account sync cannot delete the local profile.".into());
    }
    let current = profile_value(db, profile)?;
    if write.expected.as_ref() != Some(&current) && write.expected.is_some() {
        return Err("A local record changed after sync planning.".into());
    }
    let next = write
        .value
        .as_ref()
        .ok_or("The synced profile value is missing.")?;
    validate_profile_value(next)?;
    db.execute(
        "UPDATE profiles SET timezone=?2 WHERE id=?1",
        params![profile, next["timezone"].as_str().unwrap()],
    )
    .map_err(db::error)?;
    db.execute(
        "UPDATE travel_settings SET enabled=?2,base_location_text=?3,mode=?4,navigation_preference=?5,routing_consent_at=?6,onboarding_completed_at=?7,updated_at=?8,preparation_minutes=?9,arrival_buffer_minutes=?10,place_modes=?11,leave_feedback=?12,habits_updated_at=?13 WHERE user_id=?1",
        params![profile, next["travel_enabled"].as_bool().unwrap(), next["base_location_text"].as_str(),
            next["travel_mode"].as_str(), next["navigation_preference"].as_str(), next["routing_consent_at"].as_str(),
            next["onboarding_completed_at"].as_str(), next["updated_at"].as_str().unwrap(),
            next["travel_preparation_minutes"].as_i64(), next["travel_arrival_buffer_minutes"].as_i64(),
            next["travel_place_modes"].to_string(), next["travel_leave_feedback"].to_string(),
            next["travel_habits_updated_at"].as_str()],
    ).map_err(db::error)?;
    Ok(())
}

/// The stored row of one synced key as the compare-and-set sees it (design §5.7): `normalized`
/// of the stored row, or `profile_value` for the profile. None: no row. Settled-key compaction
/// (`delta.rs`) compares it with the key's new baseline row; it is the value
/// `validate_row_write` and `profile_write` compare with each write's `expected`.
pub(super) fn local_entity_value(
    db: &Connection,
    profile: &str,
    kind: AccountSyncEntityKind,
    id: &str,
) -> db::Result<Option<Value>> {
    fn stored<T: StoredRow>(db: &Connection, profile: &str, id: &str) -> db::Result<Option<Value>> {
        stored_row::<T>(db, profile, id)?.as_ref().map(normalized).transpose()
    }
    match kind {
        AccountSyncEntityKind::Profile => {
            if id == "profile" { profile_value(db, profile).map(Some) } else { Ok(None) }
        }
        AccountSyncEntityKind::Category => stored::<Category>(db, profile, id),
        AccountSyncEntityKind::Behavior => stored::<Behavior>(db, profile, id),
        AccountSyncEntityKind::Schedule => stored::<BehaviorSchedule>(db, profile, id),
        AccountSyncEntityKind::ScheduleSlot => stored::<BehaviorScheduleSlot>(db, profile, id),
        AccountSyncEntityKind::DefinitionEvent => stored::<BehaviorDefinitionEvent>(db, profile, id),
        AccountSyncEntityKind::ConfigurationEvent => stored::<BehaviorConfigurationEvent>(db, profile, id),
        AccountSyncEntityKind::Occurrence => stored::<Occurrence>(db, profile, id),
        AccountSyncEntityKind::StatusEvent => stored::<OccurrenceStatusEvent>(db, profile, id),
        AccountSyncEntityKind::TimeSession => stored::<OccurrenceTimeSession>(db, profile, id),
        AccountSyncEntityKind::ImportRun => stored::<BehaviorLogImportRun>(db, profile, id),
        AccountSyncEntityKind::Mapping => stored::<BehaviorLogImportRecordMapping>(db, profile, id),
        AccountSyncEntityKind::ImportedNote => stored::<ImportedNote>(db, profile, id),
        AccountSyncEntityKind::ImportedIntervention => stored::<ImportedIntervention>(db, profile, id),
        AccountSyncEntityKind::ReminderDelivery => stored::<ReminderDelivery>(db, profile, id),
        AccountSyncEntityKind::NoteShortcutState => stored::<NoteShortcutState>(db, profile, id),
        AccountSyncEntityKind::PlaceLabelSettings => stored::<PlaceLabelSettings>(db, profile, id),
        AccountSyncEntityKind::PlaceMarker => stored::<PlaceMarker>(db, profile, id),
        AccountSyncEntityKind::CompletionPlaceLabel => stored::<CompletionPlaceLabel>(db, profile, id),
        AccountSyncEntityKind::WhereSuggestionDismissal => stored::<WhereSuggestionDismissal>(db, profile, id),
        AccountSyncEntityKind::DayNote => stored::<DayNote>(db, profile, id),
        AccountSyncEntityKind::BehaviorSourceLink => stored::<BehaviorSourceLink>(db, profile, id),
        AccountSyncEntityKind::OccurrenceSourceMatch => stored::<OccurrenceSourceMatch>(db, profile, id),
        AccountSyncEntityKind::OccurrenceMove => stored::<OccurrenceMove>(db, profile, id),
        AccountSyncEntityKind::Period => stored::<Period>(db, profile, id),
    }
}

/// One stored row of this profile by id: the read `validate_row_write` and `row_write` make.
fn stored_row<T: StoredRow>(db: &Connection, profile: &str, id: &str) -> db::Result<Option<T>> {
    Ok(db::read::<T>(
        db,
        &format!("SELECT * FROM {} WHERE user_id=?1 AND id=?2", T::TABLE),
        &[profile.to_string().into(), id.to_string().into()],
    )?
    .into_iter()
    .next())
}

/// A baseline row's value in the shape `local_entity_value` returns: the same transforms
/// `normalized` applies to a stored row (no `user_id` or `schedule_range_identity`, instants
/// at UTC microseconds), applied to the JSON. Settled-key compaction compares the two.
pub(super) fn normalized_value(value: &Value) -> Value {
    let Some(object) = value.as_object() else { return value.clone() };
    let mut output = object.clone();
    output.remove("user_id");
    output.remove("schedule_range_identity");
    for (key, item) in output.iter_mut() {
        if key.ends_with("_at") || key == "scheduled_for" {
            if let Some(normalized) = item.as_str().and_then(normalize_utc_instant) {
                *item = Value::String(normalized);
            }
        }
    }
    Value::Object(output)
}

fn profile_value(db: &Connection, profile: &str) -> db::Result<Value> {
    let row = db::owned::<TravelSettings>(db, profile)?.into_iter().next()
        .ok_or("Travel settings are unavailable.")?;
    Ok(json!({
        "timezone": db::profile(db)?.timezone,
        "travel_enabled": row.enabled,
        "base_location_text": row.base_location_text,
        "travel_mode": row.mode,
        "navigation_preference": row.navigation_preference,
        "routing_consent_at": row.routing_consent_at.as_deref().and_then(normalize_utc_instant),
        "onboarding_completed_at": row.onboarding_completed_at.as_deref().and_then(normalize_utc_instant),
        "updated_at": normalize_utc_instant(&row.updated_at).ok_or("Travel settings timestamp is invalid.")?,
        // Ticket 217 learned habits share the profile entity with the travel preferences.
        "travel_preparation_minutes": row.preparation_minutes,
        "travel_arrival_buffer_minutes": row.arrival_buffer_minutes,
        "travel_place_modes": row.place_modes,
        "travel_leave_feedback": row.leave_feedback,
        "travel_habits_updated_at": row.habits_updated_at.as_deref().and_then(normalize_utc_instant),
    }))
}

fn validate_profile_value(value: &Value) -> db::Result<()> {
    let row = value.as_object().ok_or("The synced profile value is invalid.")?;
    let expected = ["timezone", "travel_enabled", "base_location_text", "travel_mode", "navigation_preference",
        "routing_consent_at", "onboarding_completed_at", "updated_at", "travel_preparation_minutes",
        "travel_arrival_buffer_minutes", "travel_place_modes", "travel_leave_feedback", "travel_habits_updated_at"];
    if row.len() != expected.len() || expected.iter().any(|key| !row.contains_key(*key))
        || !value["timezone"].is_string() || !value["travel_enabled"].is_boolean()
        || !matches!(value["base_location_text"], Value::Null | Value::String(_))
        || !matches!(value["travel_mode"], Value::Null | Value::String(_))
        || !matches!(value["navigation_preference"], Value::Null | Value::String(_))
        || !matches!(value["routing_consent_at"], Value::Null | Value::String(_))
        || !matches!(value["onboarding_completed_at"], Value::Null | Value::String(_))
        || !value["updated_at"].is_string()
        || !matches!(value["travel_preparation_minutes"], Value::Null | Value::Number(_))
        || !matches!(value["travel_arrival_buffer_minutes"], Value::Null | Value::Number(_))
        || !value["travel_place_modes"].is_array()
        || !value["travel_leave_feedback"].is_array()
        || !matches!(value["travel_habits_updated_at"], Value::Null | Value::String(_))
    {
        return Err("Update Cadence before synchronizing account data.".into());
    }
    let minutes = |key: &str, max: i64| match &value[key] {
        Value::Null => true,
        number => number.as_i64().is_some_and(|minutes| (0..=max).contains(&minutes)),
    };
    let habits_present = !value["travel_preparation_minutes"].is_null() || !value["travel_arrival_buffer_minutes"].is_null()
        || value["travel_place_modes"].as_array().is_some_and(|entries| !entries.is_empty())
        || value["travel_leave_feedback"].as_array().is_some_and(|entries| !entries.is_empty());
    if !minutes("travel_preparation_minutes", 60) || !minutes("travel_arrival_buffer_minutes", 30)
        || super::travel::validate_place_modes(&value["travel_place_modes"]).is_err()
        || super::travel::validate_leave_feedback(&value["travel_leave_feedback"]).is_err()
        || (habits_present && value["travel_habits_updated_at"].is_null())
        || value["travel_habits_updated_at"].as_str().is_some_and(|at| normalize_utc_instant(at).is_none())
    {
        return Err("The synced travel habits are invalid.".into());
    }
    let mode = value["travel_mode"].as_str();
    let navigation = value["navigation_preference"].as_str();
    if mode.is_some_and(|item| !matches!(item, "walking" | "cycling" | "transit" | "driving"))
        || navigation.is_some_and(|item| !matches!(item, "google_maps" | "apple_maps"))
        || (value["travel_enabled"] == true && (mode.is_none() || value["routing_consent_at"].is_null()))
    {
        return Err("The synced travel settings are invalid.".into());
    }
    Ok(())
}

fn row_write<T>(
    db: &Connection,
    profile: &str,
    write: &AccountSyncWrite,
    history: bool,
    protected_occurrence: bool,
) -> db::Result<()>
where
    T: StoredRow + PartialEq + DeserializeOwned,
{
    row_write_parked::<T>(db, profile, write, history, protected_occurrence, false)
}

/// `parked`: the row was validated against `expected` and then parked in this transaction.
fn row_write_parked<T>(
    db: &Connection,
    profile: &str,
    write: &AccountSyncWrite,
    history: bool,
    protected_occurrence: bool,
    parked: bool,
) -> db::Result<()>
where
    T: StoredRow + PartialEq + DeserializeOwned,
{
    let current = db::read::<T>(
        db,
        &format!("SELECT * FROM {} WHERE user_id=?1 AND id=?2", T::TABLE),
        &[profile.to_string().into(), write.id.clone().into()],
    )?
    .into_iter()
    .next();
    let current_json = if parked {
        if current.is_none() {
            return Err("A local record changed after sync planning.".into());
        }
        write.expected.clone()
    } else {
        current.as_ref().map(normalized).transpose()?
    };
    if current_json.as_ref() != write.expected.as_ref() {
        return Err("A local record changed after sync planning.".into());
    }
    match write.operation {
        AccountSyncOperation::Upsert => {
            let next = owned_value(
                profile,
                write
                    .value
                    .as_ref()
                    .ok_or("An account sync upsert requires a value.")?,
            )?;
            let row: T = decode_row(next)?;
            if normalized(&row)?["id"] != write.id {
                return Err("Account sync cannot change a record ID.".into());
            }
            if history && current.is_some() {
                return Err("Account sync cannot rewrite append-only history.".into());
            }
            if current.is_some() {
                db::update(db, profile, &write.id, &row)
            } else {
                db::insert(db, profile, &row)
            }
        }
        AccountSyncOperation::Delete => {
            if history {
                return Err("Account sync cannot delete append-only history.".into());
            }
            if protected_occurrence
                && current_json
                    .as_ref()
                    .is_some_and(|row| row["status"] != "unresolved")
            {
                return Err("Account sync cannot delete a resolved Occurrence.".into());
            }
            let count = db
                .execute(
                    &format!("DELETE FROM {} WHERE user_id=?1 AND id=?2", T::TABLE),
                    params![profile, write.id],
                )
                .map_err(db::error)?;
            if count != 1 {
                return Err("A local record changed after sync planning.".into());
            }
            Ok(())
        }
    }
}

/// The expected row once this plan's Occurrence deletes have run: a reference to a deleted
/// Occurrence reads as null, as the foreign key's ON DELETE SET NULL leaves it.
fn after_occurrence_deletes(write: &AccountSyncWrite, occurrence_deletes: &HashSet<String>) -> AccountSyncWrite {
    let mut next = write.clone();
    if let Some(Value::Object(expected)) = next.expected.as_mut() {
        if expected.get("occurrence_id").and_then(Value::as_str).is_some_and(|id| occurrence_deletes.contains(id)) {
            expected.insert("occurrence_id".into(), Value::Null);
        }
    }
    next
}

fn owned_value(profile: &str, value: &Value) -> db::Result<Value> {
    let mut object: Map<String, Value> = value
        .as_object()
        .cloned()
        .ok_or("A synced row must be an object.")?;
    object.insert("user_id".into(), Value::String(profile.into()));
    Ok(Value::Object(object))
}

pub(super) fn normalized<T: Serialize>(row: &T) -> db::Result<Value> {
    let value =
        serde_json::to_value(row).map_err(|_| "A local row could not be encoded.".to_string())?;
    if !value.is_object() {
        return Err("A local row must be an object.".into());
    }
    Ok(normalized_value(&value))
}

fn normalize_utc_instant(value: &str) -> Option<String> {
    let instant = DateTime::parse_from_rfc3339(value)
        .ok()?
        .with_timezone(&Utc);
    let nanos = instant.nanosecond();
    let micros = nanos / 1_000;
    let remainder = nanos % 1_000;
    let adjustment = if remainder > 500 || (remainder == 500 && micros % 2 == 1) {
        i64::from(1_000 - remainder)
    } else {
        -i64::from(remainder)
    };
    let rounded = instant.checked_add_signed(Duration::nanoseconds(adjustment))?;
    let micros = rounded.nanosecond() / 1_000;
    rounded
        .with_nanosecond(micros * 1_000)
        .map(|value| value.format("%Y-%m-%dT%H:%M:%S%.6fZ").to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{behavior, execute, Request};
    use serde_json::json;
    use std::sync::atomic::{AtomicU64, Ordering};

    static DATABASE_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn snapshot_compatibility_uses_native_rows_without_writing() {
        let (directory, mut connection, profile, category) = database();
        let graph = complete_graph(&profile, category, '8');
        let mut value = normalized(&graph.behavior).unwrap();
        value["default_duration_minutes"] = json!(45);
        value["end_on"] = json!("2026-09-30");
        value["end_time"] = json!("14:00:00");
        value["pause_from_on"] = json!("2026-09-10");
        value["pause_back_on"] = json!("2026-09-14");
        let check = |db: &mut Connection, value: Value| {
            let request = serde_json::from_value::<Request>(json!({
                "operation": "validateAccountSyncSnapshot",
                "entities": [{"kind": "behavior", "id": graph.behavior.id, "value": value}]
            })).unwrap();
            execute(db, request)
        };
        let changes = connection.total_changes();
        assert_eq!(check(&mut connection, value.clone()).unwrap(), Value::Null);
        // A contract 6 field no longer matches the local model.
        let mut legacy = value.clone();
        legacy["end_date"] = json!("2026-10-01");
        assert_eq!(check(&mut connection, legacy).unwrap_err(), "Update Cadence before synchronizing account data.");
        value["future_behavior_field"] = Value::Null;
        assert_eq!(check(&mut connection, value.clone()).unwrap_err(), "Update Cadence before synchronizing account data.");
        value.as_object_mut().unwrap().remove("future_behavior_field");
        value["default_duration_minutes"] = json!("invalid");
        assert_eq!(check(&mut connection, value).unwrap_err(), "A synced row does not match the local model.");
        assert_eq!(changes, connection.total_changes());
        drop(connection);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn utc_instant_normalization_uses_half_even_microseconds() {
        assert_eq!(
            normalize_utc_instant("2026-09-01T12:00:00.123456500Z").as_deref(),
            Some("2026-09-01T12:00:00.123456Z")
        );
        assert_eq!(
            normalize_utc_instant("2026-09-01T12:00:00.123457500Z").as_deref(),
            Some("2026-09-01T12:00:00.123458Z")
        );
        assert_eq!(
            normalize_utc_instant("2026-09-01T12:00:00.999999500Z").as_deref(),
            Some("2026-09-01T12:00:01.000000Z")
        );
    }

    #[test]
    fn account_sync_limits_each_collection_instead_of_the_aggregate() {
        validate_entity_counts(
            std::iter::repeat_n(AccountSyncEntityKind::Category, 60_000)
                .chain(std::iter::repeat_n(AccountSyncEntityKind::Behavior, 60_000)),
        )
        .unwrap();
        assert!(validate_entity_counts(std::iter::repeat_n(
            AccountSyncEntityKind::Occurrence,
            db::READ_LIMIT + 1,
        ))
        .is_err());
    }

    #[test]
    fn account_sync_orders_every_foreign_key_parent_before_its_child() {
        let write = |kind| AccountSyncWrite {
            kind,
            id: "10000000-0000-4000-8000-000000000001".into(),
            operation: AccountSyncOperation::Upsert,
            expected: None,
            value: None,
        };
        assert!(
            mutation_order(&write(AccountSyncEntityKind::ConfigurationEvent), false)
                < mutation_order(&write(AccountSyncEntityKind::Occurrence), false)
        );
        assert!(
            mutation_order(&write(AccountSyncEntityKind::ImportRun), false)
                < mutation_order(&write(AccountSyncEntityKind::ImportedIntervention), false)
        );
        assert!(
            mutation_order(&write(AccountSyncEntityKind::ImportedIntervention), false)
                < mutation_order(&write(AccountSyncEntityKind::ReminderDelivery), false)
        );
        assert!(
            mutation_order(&write(AccountSyncEntityKind::ReminderDelivery), false)
                < mutation_order(&write(AccountSyncEntityKind::NoteShortcutState), false)
        );
        let delete = |kind| AccountSyncWrite {
            operation: AccountSyncOperation::Delete,
            ..write(kind)
        };
        assert!(
            mutation_order(&delete(AccountSyncEntityKind::NoteShortcutState), false)
                < mutation_order(&delete(AccountSyncEntityKind::Behavior), false)
        );
        assert!(
            mutation_order(&delete(AccountSyncEntityKind::Category), true)
                < mutation_order(&write(AccountSyncEntityKind::Category), true)
        );
    }

    fn database() -> (std::path::PathBuf, rusqlite::Connection, String, Category) {
        let directory = std::env::temp_dir().join(format!(
            "cadence-sync-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            DATABASE_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&directory).unwrap();
        let connection = db::open(&directory.join("sync.sqlite3")).unwrap();
        let profile = db::profile(&connection).unwrap().id;
        let category = db::owned::<Category>(&connection, &profile)
            .unwrap()
            .remove(0);
        (directory, connection, profile, category)
    }

    struct CompleteGraph {
        category: Category,
        behavior: Behavior,
        schedule: BehaviorSchedule,
        slot: BehaviorScheduleSlot,
        occurrence: Occurrence,
        status: OccurrenceStatusEvent,
        time: OccurrenceTimeSession,
        reminder: ReminderDelivery,
    }

    fn complete_graph(profile: &str, category: Category, digit: char) -> CompleteGraph {
        let id = |suffix: u8| format!("{digit}0000000-0000-4000-8000-{suffix:012}");
        let stamp = "2026-09-01T12:00:00.000000Z".to_string();
        let behavior = Behavior {
            id: id(1),
            user_id: profile.into(),
            category_id: Some(category.id.clone()),
            title: "Graph".into(),
            description: None,
            location_text: None,
            where_kind: None,
            active: true,
            archive_notes: vec![],
            archived_at: None,
            auto_archived_at: None,
            default_duration_minutes: None,
            end_on: None,
            end_time: None,
            pause_from_on: None,
            pause_from_time: None,
            pause_back_on: None,
            parent_behavior_id: None,
            sub_behavior_sort_order: 0,
            inherit_parent_schedule: false,
            routine_schedule: None,
            alongside: None,
            recurrence_rule: json!({"type":"daily","interval":1}),
            scheduled_time: Some("09:00:00".into()),
            is_opportunity: false,
            timezone: "America/New_York".into(),
            browser_reminder_enabled: true,
            email_reminder_enabled: false,
            reminder_offset_minutes: 0,
            current_configuration_event_id: None,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let schedule = BehaviorSchedule {
            id: id(2),
            user_id: profile.into(),
            behavior_id: behavior.id.clone(),
            recurrence_rule: behavior.recurrence_rule.clone(),
            sort_order: 0,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let slot = BehaviorScheduleSlot {
            id: id(3),
            user_id: profile.into(),
            behavior_id: behavior.id.clone(),
            behavior_schedule_id: Some(schedule.id.clone()),
            kind: "exact".into(),
            preset: None,
            start_time: "09:00:00".into(),
            end_time: None,
            sort_order: 0,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let occurrence = Occurrence {
            id: id(4),
            user_id: profile.into(),
            behavior_id: behavior.id.clone(),
            behavior_configuration_event_id: None,
            behavior_schedule_slot_id: Some(slot.id.clone()),
            scheduled_for: "2026-09-01T13:00:00.000000Z".into(),
            local_date: "2026-09-01".into(),
            schedule_kind: "exact".into(),
            schedule_preset: None,
            schedule_start_time: "09:00:00".into(),
            schedule_end_time: None,
            origin: "scheduled".into(),
            added_by: None,
            schedule_range_identity: None,
            status: "completed".into(),
            completed_at: Some(stamp.clone()),
            status_marked_at: Some(stamp.clone()),
            note: None,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let status = OccurrenceStatusEvent {
            id: id(5),
            user_id: profile.into(),
            behavior_id: behavior.id.clone(),
            occurrence_id: occurrence.id.clone(),
            previous_status: Some("unresolved".into()),
            status: "completed".into(),
            reason_code: None,
            status_semantics: "explicit_user_mark".into(),
            source_capture_method: "manual".into(),
            source_confidence: "declared".into(),
            timezone: "America/New_York".into(),
            local_date: "2026-09-01".into(),
            effective_at: None,
            revises_event_id: None,
            recorded_at: stamp.clone(),
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let time = OccurrenceTimeSession {
            id: id(6),
            user_id: profile.into(),
            behavior_id: behavior.id.clone(),
            occurrence_id: occurrence.id.clone(),
            started_at: "2026-09-01T11:30:00.000000Z".into(),
            stopped_at: Some(stamp.clone()),
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let reminder = ReminderDelivery {
            id: id(7),
            user_id: profile.into(),
            occurrence_id: occurrence.id.clone(),
            channel: "browser_push".into(),
            scheduled_send_at: "2026-09-01T11:00:00.000000Z".into(),
            sent_at: Some(stamp.clone()),
            status: "sent".into(),
            error: None,
            processing_started_at: None,
            import_run_id: None,
            imported_intervention_id: None,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        CompleteGraph {
            category,
            behavior,
            schedule,
            slot,
            occurrence,
            status,
            time,
            reminder,
        }
    }

    fn insert_complete_graph(db: &Connection, profile: &str, graph: &CompleteGraph) {
        db::insert(db, profile, &graph.behavior).unwrap();
        db::insert(db, profile, &graph.schedule).unwrap();
        db::insert(db, profile, &graph.slot).unwrap();
        db::insert(db, profile, &graph.occurrence).unwrap();
        db::insert(db, profile, &graph.status).unwrap();
        db::insert(db, profile, &graph.time).unwrap();
        db::insert(db, profile, &graph.reminder).unwrap();
    }

    fn graph_rows(graph: &CompleteGraph) -> [(AccountSyncEntityKind, String, Value); 8] {
        [
            (
                AccountSyncEntityKind::Category,
                graph.category.id.clone(),
                normalized(&graph.category).unwrap(),
            ),
            (
                AccountSyncEntityKind::Behavior,
                graph.behavior.id.clone(),
                normalized(&graph.behavior).unwrap(),
            ),
            (
                AccountSyncEntityKind::Schedule,
                graph.schedule.id.clone(),
                normalized(&graph.schedule).unwrap(),
            ),
            (
                AccountSyncEntityKind::ScheduleSlot,
                graph.slot.id.clone(),
                normalized(&graph.slot).unwrap(),
            ),
            (
                AccountSyncEntityKind::Occurrence,
                graph.occurrence.id.clone(),
                normalized(&graph.occurrence).unwrap(),
            ),
            (
                AccountSyncEntityKind::StatusEvent,
                graph.status.id.clone(),
                normalized(&graph.status).unwrap(),
            ),
            (
                AccountSyncEntityKind::TimeSession,
                graph.time.id.clone(),
                normalized(&graph.time).unwrap(),
            ),
            (
                AccountSyncEntityKind::ReminderDelivery,
                graph.reminder.id.clone(),
                normalized(&graph.reminder).unwrap(),
            ),
        ]
    }

    #[test]
    fn account_sync_remaps_ownership_and_rejects_stale_rows_atomically() {
        let (_directory, mut connection, profile, category) = database();
        let mut expected = normalized(&category).unwrap();
        let mut next = expected.clone();
        next["name"] = json!("Synced category");
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::Category,
                    id: category.id.clone(),
                    operation: AccountSyncOperation::Upsert,
                    expected: Some(expected.clone()),
                    value: Some(next),
                }],
            },
        )
        .unwrap();
        assert_eq!(
            db::by_id::<Category>(&connection, &profile, &category.id)
                .unwrap()
                .name,
            "Synced category"
        );

        expected["name"] = json!("Synced category");
        let failure = execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Profile,
                        id: "profile".into(),
                        operation: AccountSyncOperation::Upsert,
                        expected: Some(json!({"timezone":"America/New_York"})),
                        value: Some(json!({"timezone":"Europe/London"})),
                    },
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Category,
                        id: category.id,
                        operation: AccountSyncOperation::Delete,
                        expected: Some(json!({"stale":true})),
                        value: None,
                    },
                ],
            },
        )
        .unwrap_err();
        assert_eq!(failure, "A local record changed after sync planning.");
        assert_eq!(
            db::profile(&connection).unwrap().timezone,
            "America/New_York"
        );
    }

    #[test]
    fn account_sync_replaces_a_same_date_day_note_by_deleting_before_upserting() {
        let (_directory, mut connection, profile, _category) = database();
        let local = DayNote {
            id: "00000000-0000-4000-8000-000000000901".into(),
            user_id: profile.clone(),
            local_date: "2026-11-10".into(),
            note: Some("Slept badly".into()),
            revision: 1,
            created_at: "2026-11-10T12:00:00.000000Z".into(),
            updated_at: "2026-11-10T12:00:00.000000Z".into(),
        };
        db::insert(&connection, &profile, &local).unwrap();
        let merged = DayNote {
            id: "00000000-0000-4000-8000-000000000902".into(),
            note: Some("Travel day\n\nSlept badly".into()),
            revision: 2,
            ..local.clone()
        };
        // The planner lists the upsert first; apply order must still delete first.
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::DayNote,
                        id: merged.id.clone(),
                        operation: AccountSyncOperation::Upsert,
                        expected: None,
                        value: Some(normalized(&merged).unwrap()),
                    },
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::DayNote,
                        id: local.id.clone(),
                        operation: AccountSyncOperation::Delete,
                        expected: Some(normalized(&local).unwrap()),
                        value: None,
                    },
                ],
            },
        )
        .unwrap();
        let rows = db::owned::<DayNote>(&connection, &profile).unwrap();
        assert_eq!(rows, vec![merged]);
    }

    #[test]
    fn account_sync_applies_and_deletes_note_shortcut_state_with_cas() {
        let (_directory, mut connection, profile, _category) = database();
        let state = NoteShortcutState {
            id: "global".into(),
            user_id: profile.clone(),
            behavior_id: None,
            enabled: true,
            entries: vec![],
            excluded_occurrence_ids: vec![],
            revision: 1,
            updated_at: "2026-09-01T00:00:00.000000Z".into(),
        };
        let value = normalized(&state).unwrap();
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::NoteShortcutState,
                    id: "global".into(),
                    operation: AccountSyncOperation::Upsert,
                    expected: None,
                    value: Some(value.clone()),
                }],
            },
        )
        .unwrap();
        assert_eq!(
            db::by_id::<NoteShortcutState>(&connection, &profile, "global").unwrap(),
            state
        );

        let failure = execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Profile,
                        id: "profile".into(),
                        operation: AccountSyncOperation::Upsert,
                        expected: Some(json!({"timezone":"America/New_York"})),
                        value: Some(json!({"timezone":"Europe/London"})),
                    },
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::NoteShortcutState,
                        id: "global".into(),
                        operation: AccountSyncOperation::Delete,
                        expected: Some(json!({"stale":true})),
                        value: None,
                    },
                ],
            },
        )
        .unwrap_err();
        assert_eq!(failure, "A local record changed after sync planning.");
        assert_eq!(
            db::profile(&connection).unwrap().timezone,
            "America/New_York"
        );

        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::NoteShortcutState,
                    id: "global".into(),
                    operation: AccountSyncOperation::Delete,
                    expected: Some(value),
                    value: None,
                }],
            },
        )
        .unwrap();
        assert!(db::by_id::<NoteShortcutState>(&connection, &profile, "global").is_err());
    }

    #[test]
    fn account_sync_round_trips_read_only_connector_records() {
        let (_directory, mut connection, profile, category) = database();
        let graph = complete_graph(&profile, category, '3');
        insert_complete_graph(&connection, &profile, &graph);
        let link = BehaviorSourceLink {
            id: "30000000-0000-4000-8000-000000000101".into(),
            user_id: profile.clone(),
            behavior_id: graph.behavior.id.clone(),
            source: "hevy".into(),
            selector_kind: "any".into(),
            enabled: true,
            created_at: "2026-09-01T12:00:00.000000Z".into(),
            updated_at: "2026-09-01T12:00:00.000000Z".into(),
        };
        let matched = OccurrenceSourceMatch {
            id: "30000000-0000-4000-8000-000000000102".into(),
            user_id: profile.clone(),
            occurrence_id: graph.occurrence.id.clone(),
            behavior_id: graph.behavior.id.clone(),
            source: "hevy".into(),
            activity_start_at: "2026-09-01T11:05:00.000000Z".into(),
            activity_end_at: "2026-09-01T11:50:00.000000Z".into(),
            role: "completion".into(),
            state: "active".into(),
            created_at: "2026-09-01T12:00:00.000000Z".into(),
            updated_at: "2026-09-01T12:00:00.000000Z".into(),
        };
        let synced = |row: Value| {
            let mut value = row;
            value.as_object_mut().unwrap().remove("user_id");
            value
        };
        // The match is listed first; apply order still writes the link and parents first.
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::OccurrenceSourceMatch,
                        id: matched.id.clone(),
                        operation: AccountSyncOperation::Upsert,
                        expected: None,
                        value: Some(synced(normalized(&matched).unwrap())),
                    },
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::BehaviorSourceLink,
                        id: link.id.clone(),
                        operation: AccountSyncOperation::Upsert,
                        expected: None,
                        value: Some(synced(normalized(&link).unwrap())),
                    },
                ],
            },
        )
        .unwrap();
        assert_eq!(db::by_id::<BehaviorSourceLink>(&connection, &profile, &link.id).unwrap(), link);
        assert_eq!(db::by_id::<OccurrenceSourceMatch>(&connection, &profile, &matched.id).unwrap(), matched);
        // A field a Mac must not hold is refused.
        let mut leaky = synced(normalized(&link).unwrap());
        leaky.as_object_mut().unwrap().insert("selector_keys".into(), json!(["a"]));
        assert!(validate_snapshot(&profile, &[AccountSyncEntity {
            kind: AccountSyncEntityKind::BehaviorSourceLink,
            id: link.id.clone(),
            value: leaky,
        }])
        .is_err());
        // Deleting the Behavior removes both, as the hosted cascade does.
        connection
            .execute("DELETE FROM behaviors WHERE user_id=?1 AND id=?2", params![profile, graph.behavior.id])
            .unwrap();
        assert!(db::by_id::<BehaviorSourceLink>(&connection, &profile, &link.id).is_err());
        assert!(db::by_id::<OccurrenceSourceMatch>(&connection, &profile, &matched.id).is_err());
    }

    #[test]
    fn account_sync_round_trips_read_only_occurrence_moves() {
        let (_directory, mut connection, profile, category) = database();
        let graph = complete_graph(&profile, category, '4');
        insert_complete_graph(&connection, &profile, &graph);
        let occurrence_before = db::by_id::<Occurrence>(&connection, &profile, &graph.occurrence.id).unwrap();
        let first = OccurrenceMove {
            id: "40000000-0000-4000-8000-000000000201".into(),
            user_id: profile.clone(),
            occurrence_id: graph.occurrence.id.clone(),
            behavior_id: graph.behavior.id.clone(),
            local_date: "2026-09-01".into(),
            weekday: 2,
            timezone: "America/New_York".into(),
            kind: "move".into(),
            from_start_at: "2026-09-01T13:00:00.000000Z".into(),
            from_end_at: "2026-09-01T13:30:00.000000Z".into(),
            from_planned: true,
            to_start_at: "2026-09-01T15:00:00.000000Z".into(),
            to_end_at: "2026-09-01T15:30:00.000000Z".into(),
            to_planned: false,
            duration_source: "planned_length".into(),
            revises_move_id: None,
            chain_root_id: "40000000-0000-4000-8000-000000000201".into(),
            chain_position: 1,
            reason: None,
            source: "person".into(),
            created_at: "2026-09-01T12:00:00.000000Z".into(),
        };
        let undo = OccurrenceMove {
            id: "40000000-0000-4000-8000-000000000202".into(),
            kind: "revert".into(),
            from_start_at: first.to_start_at.clone(),
            from_end_at: first.to_end_at.clone(),
            from_planned: false,
            to_start_at: first.from_start_at.clone(),
            to_end_at: first.from_end_at.clone(),
            to_planned: true,
            duration_source: "restored".into(),
            revises_move_id: Some(first.id.clone()),
            chain_position: 2,
            created_at: "2026-09-01T12:05:00.000000Z".into(),
            ..first.clone()
        };
        // A Behavior timezone change appends a system record that returns the item to its plan.
        let supersede = OccurrenceMove {
            id: "40000000-0000-4000-8000-000000000203".into(),
            kind: "supersede".into(),
            timezone: "Europe/London".into(),
            source: "system".into(),
            reason: Some("timezone_change".into()),
            revises_move_id: Some(undo.id.clone()),
            chain_position: 3,
            created_at: "2026-09-01T12:10:00.000000Z".into(),
            ..undo.clone()
        };
        let synced = |row: &OccurrenceMove| {
            let mut value = normalized(row).unwrap();
            value.as_object_mut().unwrap().remove("user_id");
            value
        };
        let upsert = |row: &OccurrenceMove| AccountSyncWrite {
            kind: AccountSyncEntityKind::OccurrenceMove,
            id: row.id.clone(),
            operation: AccountSyncOperation::Upsert,
            expected: None,
            value: Some(synced(row)),
        };
        execute(
            &mut connection,
            Request::ApplyAccountSync { profile_id: profile.clone(), writes: vec![upsert(&supersede), upsert(&undo), upsert(&first)] },
        )
        .unwrap();
        assert_eq!(db::by_id::<OccurrenceMove>(&connection, &profile, &first.id).unwrap(), first);
        assert_eq!(db::by_id::<OccurrenceMove>(&connection, &profile, &undo.id).unwrap(), undo);
        assert_eq!(db::by_id::<OccurrenceMove>(&connection, &profile, &supersede.id).unwrap(), supersede);
        // A move never touches the Occurrence row, so a later status mark has nothing to conflict with.
        assert_eq!(db::by_id::<Occurrence>(&connection, &profile, &graph.occurrence.id).unwrap(), occurrence_before);
        // Reads come back in chain order for the shared effective-time rule.
        let read = execute(
            &mut connection,
            Request::ReadOccurrenceMoves { profile_id: profile.clone(), occurrence_ids: vec![graph.occurrence.id.clone()] },
        )
        .unwrap();
        let positions: Vec<i64> = read.as_array().unwrap().iter().map(|row| row["chain_position"].as_i64().unwrap()).collect();
        assert_eq!(positions, vec![1, 2, 3]);
        assert_eq!(read[1]["to_planned"], json!(true));
        // Export reads the moves of its date range in created order (export only, never restored).
        let export_moves = |start: &str, end: &str| {
            let values: Vec<rusqlite::types::Value> = vec![profile.clone().into(), start.to_string().into(), end.to_string().into()];
            super::super::export::read_occurrence_moves(&connection, &values)
                .unwrap()
                .into_iter()
                .map(|row| row.id)
                .collect::<Vec<_>>()
        };
        assert_eq!(export_moves("2026-09-01", "2026-09-01"), vec![first.id.clone(), undo.id.clone(), supersede.id.clone()]);
        assert!(export_moves("2026-09-02", "2026-09-03").is_empty());
        // Server-only fields never reach a Mac.
        let mut leaky = synced(&first);
        leaky.as_object_mut().unwrap().insert("idempotency_key".into(), json!("key"));
        assert!(validate_snapshot(&profile, &[AccountSyncEntity {
            kind: AccountSyncEntityKind::OccurrenceMove,
            id: first.id.clone(),
            value: leaky,
        }])
        .is_err());
        // A move outlives its Occurrence as history and leaves with its Behavior.
        connection
            .execute("DELETE FROM occurrences WHERE user_id=?1 AND id=?2", params![profile, graph.occurrence.id])
            .unwrap();
        assert!(db::by_id::<OccurrenceMove>(&connection, &profile, &first.id).is_ok());
        connection
            .execute("DELETE FROM behaviors WHERE user_id=?1 AND id=?2", params![profile, graph.behavior.id])
            .unwrap();
        assert!(db::by_id::<OccurrenceMove>(&connection, &profile, &first.id).is_err());
    }

    #[test]
    fn account_sync_round_trips_the_day_note_shortcut_pool() {
        let (_directory, mut connection, profile, _category) = database();
        let state = NoteShortcutState {
            id: "day_notes".into(),
            user_id: profile.clone(),
            behavior_id: None,
            enabled: true,
            entries: vec![],
            excluded_occurrence_ids: vec!["00000000-0000-4000-8000-000000000292".into()],
            revision: 1,
            updated_at: "2026-11-11T00:00:00.000000Z".into(),
        };
        let value = normalized(&state).unwrap();
        let upsert = |expected: Option<Value>, value: Value| Request::ApplyAccountSync {
            profile_id: profile.clone(),
            writes: vec![AccountSyncWrite {
                kind: AccountSyncEntityKind::NoteShortcutState,
                id: "day_notes".into(),
                operation: AccountSyncOperation::Upsert,
                expected,
                value: Some(value),
            }],
        };
        execute(&mut connection, upsert(None, value.clone())).unwrap();
        assert_eq!(
            db::by_id::<NoteShortcutState>(&connection, &profile, "day_notes").unwrap(),
            state
        );
        let mut tied = value.clone();
        tied["behavior_id"] = json!("00000000-0000-4000-8000-000000000001");
        tied["revision"] = json!(2);
        assert!(execute(&mut connection, upsert(Some(value.clone()), tied)).is_err());
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::NoteShortcutState,
                    id: "day_notes".into(),
                    operation: AccountSyncOperation::Delete,
                    expected: Some(value),
                    value: None,
                }],
            },
        )
        .unwrap();
        assert!(db::by_id::<NoteShortcutState>(&connection, &profile, "day_notes").is_err());
    }

    #[test]
    fn account_sync_applies_profile_travel_habits_and_rejects_unsupported_shapes() {
        let (_directory, mut connection, profile, _category) = database();
        let current = profile_value(&connection, &profile).unwrap();
        assert_eq!(current["travel_place_modes"], json!([]));
        assert_eq!(current["travel_habits_updated_at"], Value::Null);
        let mut next = current.clone();
        next["travel_preparation_minutes"] = json!(15);
        next["travel_place_modes"] = json!([{"place_key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","mode":"walking","chosen_at":"2026-09-01T00:00:00.000000Z"}]);
        next["travel_habits_updated_at"] = json!("2026-09-01T00:00:00.000000Z");
        let write = |expected: &Value, value: Value| Request::ApplyAccountSync {
            profile_id: profile.clone(),
            writes: vec![AccountSyncWrite {
                kind: AccountSyncEntityKind::Profile,
                id: "profile".into(),
                operation: AccountSyncOperation::Upsert,
                expected: Some(expected.clone()),
                value: Some(value),
            }],
        };
        execute(&mut connection, write(&current, next.clone())).unwrap();
        let saved = super::super::travel::read_value(&connection, &profile).unwrap();
        assert_eq!(saved["habits"]["preparationMinutes"], 15);
        assert_eq!(saved["habits"]["placeModes"][0]["mode"], "walking");
        assert_eq!(profile_value(&connection, &profile).unwrap(), next);

        // A build that predates Ticket 217 sends eight keys and fails closed.
        let legacy: Value = Value::Object(next.as_object().unwrap().iter()
            .filter(|(key, _)| !key.starts_with("travel_") || *key == "travel_enabled" || *key == "travel_mode")
            .map(|(key, value)| (key.clone(), value.clone())).collect());
        assert_eq!(execute(&mut connection, write(&next, legacy)).unwrap_err(), "Update Cadence before synchronizing account data.");
        let mut unordered = next.clone();
        unordered["travel_place_modes"] = json!([
            {"place_key":"BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB","mode":"walking","chosen_at":"2026-09-01T00:00:00.000000Z"},
            {"place_key":"AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA","mode":"walking","chosen_at":"2026-09-01T00:00:00.000000Z"}]);
        assert_eq!(execute(&mut connection, write(&next, unordered)).unwrap_err(), "The synced travel habits are invalid.");
        let mut unrevised = next.clone();
        unrevised["travel_habits_updated_at"] = Value::Null;
        assert_eq!(execute(&mut connection, write(&next, unrevised)).unwrap_err(), "The synced travel habits are invalid.");
    }

    #[test]
    fn account_sync_applies_travel_habits_and_place_labels_in_one_plan() {
        // Travel release train: Ticket 217's profile habits and Ticket 216's place-label
        // rows arrive together from a hosted account that has both migrations.
        let (_directory, mut connection, profile, _category) = database();
        let current = profile_value(&connection, &profile).unwrap();
        let mut next = current.clone();
        next["travel_preparation_minutes"] = json!(20);
        next["travel_place_modes"] = json!([{"place_key":"a".repeat(43),"mode":"transit","chosen_at":"2026-09-01T00:00:00.000000Z"}]);
        next["travel_habits_updated_at"] = json!("2026-09-01T00:00:00.000000Z");
        let settings = json!({"id":"place_labels","enabled":true,"retention":"1_year","enabled_at":"2026-09-01T00:00:00.000000Z",
            "marker_prompt_dismissed_at":null,"updated_at":"2026-09-01T00:00:00.000000Z"});
        let marker_id = format!("saved_place:{}", "a".repeat(43));
        let marker = json!({"id":marker_id,"place_key":"a".repeat(43),"latitude_e6":41_878_100,"longitude_e6":-87_629_800,
            "accuracy_meters":20,"rule_version":"place-label-rules@1","recorded_at":"2026-09-01T00:00:00.000000Z"});
        let upsert = |kind: AccountSyncEntityKind, id: &str, expected: Option<Value>, value: Value| AccountSyncWrite {
            kind, id: id.into(), operation: AccountSyncOperation::Upsert, expected, value: Some(value) };
        execute(&mut connection, Request::ApplyAccountSync { profile_id: profile.clone(), writes: vec![
            upsert(AccountSyncEntityKind::PlaceMarker, &marker_id, None, marker),
            upsert(AccountSyncEntityKind::Profile, "profile", Some(current), next.clone()),
            upsert(AccountSyncEntityKind::PlaceLabelSettings, "place_labels", None, settings),
        ] }).unwrap();
        assert_eq!(profile_value(&connection, &profile).unwrap(), next);
        let markers: i64 = connection.query_row("SELECT count(*) FROM place_markers WHERE user_id=?1", [&profile], |row| row.get(0)).unwrap();
        assert_eq!(markers, 1);
        // The same marker's place key also names the remembered mode, so both describe one place.
        let saved = super::super::travel::read_value(&connection, &profile).unwrap();
        assert_eq!(saved["habits"]["placeModes"][0]["placeKey"], "a".repeat(43));
    }

    #[test]
    fn account_sync_rejects_profile_and_history_deletion() {
        let (_directory, mut connection, profile, _category) = database();
        let failure = execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile,
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::Profile,
                    id: "profile".into(),
                    operation: AccountSyncOperation::Delete,
                    expected: Some(json!({"timezone":"America/New_York"})),
                    value: None,
                }],
            },
        )
        .unwrap_err();
        assert_eq!(failure, "Account sync cannot delete the local profile.");
    }

    #[test]
    fn first_link_replacement_requires_the_pending_attempt_and_revision_atomically() {
        let (_directory, mut connection, profile, category) = database();
        let fingerprint = "a".repeat(64);
        connection.execute("INSERT INTO account_link_metadata(local_profile_id,hosted_user_id,email,authenticated_at) VALUES(?1,'hosted-one',NULL,'2026-09-01T00:00:00Z')", [&profile]).unwrap();
        connection.execute("INSERT INTO account_first_link_attempts(local_profile_id,hosted_user_id,choice,attempt_id,local_fingerprint,hosted_fingerprint,created_at,pre_attempt_baseline_json) VALUES(?1,'hosted-one','ignore','attempt',?2,?2,'2026-09-01T00:00:00Z','{\"entities\":[]}')", params![profile,fingerprint]).unwrap();
        let revision: i64 = connection
            .query_row(
                "SELECT revision FROM local_data_revision WHERE user_id=?1",
                [&profile],
                |row| row.get(0),
            )
            .unwrap();
        let deletion = AccountSyncWrite {
            kind: AccountSyncEntityKind::Category,
            id: category.id.clone(),
            operation: AccountSyncOperation::Delete,
            expected: Some(normalized(&category).unwrap()),
            value: None,
        };
        let request = |expected_revision, attempt_id: &str| Request::ApplyFirstLinkAccountSync {
            profile_id: profile.clone(),
            hosted_user_id: "hosted-one".into(),
            choice: "ignore".into(),
            attempt_id: attempt_id.into(),
            local_fingerprint: fingerprint.clone(),
            hosted_fingerprint: fingerprint.clone(),
            expected_revision,
            idempotency_key: fingerprint.clone(),
            baseline_fingerprint: fingerprint.clone(),
            baseline_json: "{\"entities\":[]}".into(),
            day_note_checkpoint_keys: vec![],
            backup_path: Some("/tmp/backup".into()),
            completed_at: "2026-09-01T00:01:00Z".into(),
            writes: vec![deletion.clone()],
            log_mark: None,
            row_hashes: None,
            cursor: None,
        };
        assert!(execute(&mut connection, request(revision + 1, "attempt")).is_err());
        assert!(db::by_id::<Category>(&connection, &profile, &category.id).is_ok());
        assert!(execute(&mut connection, request(revision, "replaced-attempt")).is_err());
        assert!(db::by_id::<Category>(&connection, &profile, &category.id).is_ok());
        connection.execute("INSERT INTO account_sync_baselines(local_profile_id,hosted_user_id,choice,idempotency_key,local_fingerprint,hosted_fingerprint,baseline_fingerprint,baseline_json,backup_path,completed_at) VALUES(?1,'hosted-one','ignore',?2,?2,?2,?2,'{\"entities\":[]}',NULL,'2026-09-01T00:00:00Z')", params![profile,fingerprint]).unwrap();
        assert!(execute(&mut connection, request(revision, "attempt")).is_err());
        assert!(db::by_id::<Category>(&connection, &profile, &category.id).is_ok());
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM account_first_link_attempts",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM mutation_outbox WHERE synced_at IS NULL",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        connection
            .execute("DELETE FROM account_sync_baselines", [])
            .unwrap();
        execute(&mut connection, request(revision, "attempt")).unwrap();
        assert!(db::by_id::<Category>(&connection, &profile, &category.id).is_err());
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM mutation_outbox WHERE synced_at IS NULL",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM account_sync_baselines", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            1
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM account_first_link_attempts",
                    [],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
    }

    #[test]
    fn first_link_replacement_clears_unique_category_before_inserting_its_replacement() {
        let (_directory, mut connection, profile, category) = database();
        let replacement = Category {
            id: "90000000-0000-4000-8000-000000000001".into(),
            user_id: profile.clone(),
            ..category.clone()
        };
        let writes = vec![
            AccountSyncWrite {
                kind: AccountSyncEntityKind::Category,
                id: replacement.id.clone(),
                operation: AccountSyncOperation::Upsert,
                expected: None,
                value: Some(normalized(&replacement).unwrap()),
            },
            AccountSyncWrite {
                kind: AccountSyncEntityKind::Category,
                id: category.id.clone(),
                operation: AccountSyncOperation::Delete,
                expected: Some(normalized(&category).unwrap()),
                value: None,
            },
        ];
        let tx = connection.transaction().unwrap();
        apply_first_link(&tx, &profile, &writes).unwrap();
        tx.commit().unwrap();
        assert!(db::by_id::<Category>(&connection, &profile, &category.id).is_err());
        assert_eq!(
            db::by_id::<Category>(&connection, &profile, &replacement.id)
                .unwrap()
                .name,
            category.name
        );
    }

    #[test]
    fn first_link_replacement_swaps_a_complete_graph_without_foreign_key_damage() {
        let (_directory, mut connection, profile, category) = database();
        let local = complete_graph(&profile, category.clone(), '6');
        insert_complete_graph(&connection, &profile, &local);
        let replacement_category = Category {
            id: "70000000-0000-4000-8000-000000000008".into(),
            ..category
        };
        let hosted = complete_graph(&profile, replacement_category, '7');
        let writes = graph_rows(&local)
            .into_iter()
            .map(|(kind, id, expected)| AccountSyncWrite {
                kind,
                id,
                operation: AccountSyncOperation::Delete,
                expected: Some(expected),
                value: None,
            })
            .chain(
                graph_rows(&hosted)
                    .into_iter()
                    .map(|(kind, id, value)| AccountSyncWrite {
                        kind,
                        id,
                        operation: AccountSyncOperation::Upsert,
                        expected: None,
                        value: Some(value),
                    }),
            )
            .collect::<Vec<_>>();
        let tx = connection.transaction().unwrap();
        apply_first_link(&tx, &profile, &writes).unwrap();
        tx.commit().unwrap();
        assert!(db::by_id::<Behavior>(&connection, &profile, &local.behavior.id).is_err());
        assert!(db::by_id::<Occurrence>(&connection, &profile, &local.occurrence.id).is_err());
        assert_eq!(
            db::by_id::<Category>(&connection, &profile, &hosted.category.id)
                .unwrap()
                .name,
            local.category.name
        );
        assert_eq!(
            db::by_id::<Occurrence>(&connection, &profile, &hosted.occurrence.id)
                .unwrap()
                .behavior_id,
            hosted.behavior.id
        );
        assert_eq!(
            db::by_id::<OccurrenceStatusEvent>(&connection, &profile, &hosted.status.id)
                .unwrap()
                .occurrence_id,
            hosted.occurrence.id
        );
        assert_eq!(
            db::by_id::<OccurrenceTimeSession>(&connection, &profile, &hosted.time.id)
                .unwrap()
                .occurrence_id,
            hosted.occurrence.id
        );
        assert_eq!(
            db::by_id::<ReminderDelivery>(&connection, &profile, &hosted.reminder.id)
                .unwrap()
                .occurrence_id,
            hosted.occurrence.id
        );
        let foreign_key_errors: i64 = connection
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(foreign_key_errors, 0);
    }

    #[test]
    fn first_link_replacement_rolls_back_when_a_parent_delete_cascades_a_retained_child() {
        let (_directory, mut connection, profile, category) = database();
        let local = complete_graph(&profile, category.clone(), '8');
        insert_complete_graph(&connection, &profile, &local);
        let next_behavior = Behavior {
            id: "90000000-0000-4000-8000-000000000001".into(),
            ..local.behavior.clone()
        };
        let mut next_occurrence = local.occurrence.clone();
        next_occurrence.behavior_id = next_behavior.id.clone();
        next_occurrence.behavior_schedule_slot_id = None;
        let writes = vec![
            AccountSyncWrite {
                kind: AccountSyncEntityKind::Behavior,
                id: local.behavior.id.clone(),
                operation: AccountSyncOperation::Delete,
                expected: Some(normalized(&local.behavior).unwrap()),
                value: None,
            },
            AccountSyncWrite {
                kind: AccountSyncEntityKind::Behavior,
                id: next_behavior.id.clone(),
                operation: AccountSyncOperation::Upsert,
                expected: None,
                value: Some(normalized(&next_behavior).unwrap()),
            },
            AccountSyncWrite {
                kind: AccountSyncEntityKind::Occurrence,
                id: local.occurrence.id.clone(),
                operation: AccountSyncOperation::Upsert,
                expected: Some(normalized(&local.occurrence).unwrap()),
                value: Some(normalized(&next_occurrence).unwrap()),
            },
        ];
        let tx = connection.transaction().unwrap();
        assert_eq!(
            apply_first_link(&tx, &profile, &writes).unwrap_err(),
            "A local record changed after sync planning."
        );
        tx.rollback().unwrap();
        assert_eq!(
            db::by_id::<Behavior>(&connection, &profile, &local.behavior.id).unwrap(),
            local.behavior
        );
        assert_eq!(
            normalized(
                &db::by_id::<Occurrence>(&connection, &profile, &local.occurrence.id).unwrap()
            )
            .unwrap(),
            normalized(&local.occurrence).unwrap()
        );
        assert!(db::by_id::<Behavior>(&connection, &profile, &next_behavior.id).is_err());
        assert_eq!(
            db::by_id::<OccurrenceStatusEvent>(&connection, &profile, &local.status.id).unwrap(),
            local.status
        );
        assert_eq!(
            db::by_id::<OccurrenceTimeSession>(&connection, &profile, &local.time.id).unwrap(),
            local.time
        );
        assert_eq!(
            db::by_id::<ReminderDelivery>(&connection, &profile, &local.reminder.id).unwrap(),
            local.reminder
        );
        let foreign_key_errors: i64 = connection
            .query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(foreign_key_errors, 0);
    }

    /// Behaviors of Opportunity, contract 8: an unscheduled opportunity Behavior and an
    /// added Occurrence arrive from the account, keep their fields, keep their origin, and
    /// leave again when the account removes them. Writes without the new fields wait for
    /// an update.
    #[test]
    fn contract_8_round_trips_opportunity_behaviors_and_added_occurrences() {
        let (_directory, mut connection, profile, category) = database();
        let behavior_id = "30000000-0000-4000-8000-000000000001";
        let occurrence_id = "30000000-0000-4000-8000-000000000002";
        let behavior = json!({"id":behavior_id,"category_id":category.id,"title":"Stretch","description":null,
            "recurrence_rule":null,"scheduled_time":null,"timezone":"America/New_York","browser_reminder_enabled":true,
            "email_reminder_enabled":false,"reminder_offset_minutes":0,"active":true,"archived_at":null,"archive_notes":[],
            "current_configuration_event_id":null,"default_duration_minutes":20,"auto_archived_at":null,"location_text":null,
            "where_kind":"anywhere","end_on":null,"end_time":null,"pause_from_on":null,"pause_from_time":null,"pause_back_on":null,
            "is_opportunity":true,"parent_behavior_id":null,"sub_behavior_sort_order":0,"inherit_parent_schedule":false,"alongside":true,"created_at":"2026-09-01T00:00:00.000000Z","updated_at":"2026-09-01T00:00:00.000000Z"});
        let occurrence = json!({"id":occurrence_id,"behavior_id":behavior_id,"behavior_configuration_event_id":null,
            "behavior_schedule_slot_id":null,"scheduled_for":"2026-09-01T19:00:00.000000Z","local_date":"2026-09-01",
            "schedule_kind":"exact","schedule_preset":null,"schedule_start_time":"15:00:00","schedule_end_time":null,
            "status":"unresolved","completed_at":null,"status_marked_at":null,"note":null,"origin":"opportunity",
            "added_by":"daily_brief","created_at":"2026-09-01T12:00:00.000000Z","updated_at":"2026-09-01T12:00:00.000000Z"});
        let write = |kind, id: &str, operation, expected: Option<Value>, value: Option<Value>| AccountSyncWrite {
            kind, id: id.into(), operation, expected, value,
        };
        let apply = |db: &mut Connection, writes: Vec<AccountSyncWrite>| execute(db, Request::ApplyAccountSync { profile_id: profile.clone(), writes });
        validate_snapshot(&profile, &[
            AccountSyncEntity { kind: AccountSyncEntityKind::Behavior, id: behavior_id.into(), value: behavior.clone() },
            AccountSyncEntity { kind: AccountSyncEntityKind::Occurrence, id: occurrence_id.into(), value: occurrence.clone() },
        ]).unwrap();

        // A writer before contract 8 leaves the new fields out.
        let mut old_behavior = behavior.clone();
        old_behavior.as_object_mut().unwrap().remove("is_opportunity");
        assert_eq!(apply(&mut connection, vec![write(AccountSyncEntityKind::Behavior, behavior_id, AccountSyncOperation::Upsert, None, Some(old_behavior))]).unwrap_err(),
            "Update Cadence before synchronizing Behavior changes.");
        // So does a plan written before contract 10 (no alongside answer).
        let mut old_behavior = behavior.clone();
        old_behavior.as_object_mut().unwrap().remove("alongside");
        assert_eq!(apply(&mut connection, vec![write(AccountSyncEntityKind::Behavior, behavior_id, AccountSyncOperation::Upsert, None, Some(old_behavior))]).unwrap_err(),
            "Update Cadence before synchronizing Behavior changes.");

        apply(&mut connection, vec![
            write(AccountSyncEntityKind::Behavior, behavior_id, AccountSyncOperation::Upsert, None, Some(behavior.clone())),
            write(AccountSyncEntityKind::Occurrence, occurrence_id, AccountSyncOperation::Upsert, None, Some(occurrence.clone())),
        ]).unwrap();
        let stored_behavior = db::by_id::<Behavior>(&connection, &profile, behavior_id).unwrap();
        assert!(stored_behavior.is_opportunity);
        // Contract 10 (Ticket 363): the alongside answer arrives with the row.
        assert_eq!(stored_behavior.alongside, Some(true));
        assert_eq!((stored_behavior.recurrence_rule.clone(), stored_behavior.scheduled_time.clone()), (Value::Null, None));
        let stored = db::by_id::<Occurrence>(&connection, &profile, occurrence_id).unwrap();
        assert_eq!((stored.origin.as_str(), stored.added_by.as_deref()), ("opportunity", Some("daily_brief")));
        let current = normalized(&stored).unwrap();
        assert_eq!((current["origin"].clone(), current["added_by"].clone()), (json!("opportunity"), json!("daily_brief")));

        // An Occurrence keeps its origin; an upsert must name it.
        let mut scheduled = current.clone();
        scheduled["origin"] = json!("scheduled");
        scheduled["added_by"] = Value::Null;
        assert_eq!(apply(&mut connection, vec![write(AccountSyncEntityKind::Occurrence, occurrence_id, AccountSyncOperation::Upsert, Some(current.clone()), Some(scheduled))]).unwrap_err(),
            "An Occurrence keeps its origin.");
        let mut unnamed = current.clone();
        unnamed.as_object_mut().unwrap().remove("origin");
        assert_eq!(apply(&mut connection, vec![write(AccountSyncEntityKind::Occurrence, occurrence_id, AccountSyncOperation::Upsert, Some(current.clone()), Some(unnamed))]).unwrap_err(),
            "Update Cadence before synchronizing account data.");
        let mut noted = current.clone();
        noted["note"] = json!("after lunch");
        apply(&mut connection, vec![write(AccountSyncEntityKind::Occurrence, occurrence_id, AccountSyncOperation::Upsert, Some(current.clone()), Some(noted.clone()))]).unwrap();
        noted["note"] = Value::Null;
        let current = normalized(&db::by_id::<Occurrence>(&connection, &profile, occurrence_id).unwrap()).unwrap();
        apply(&mut connection, vec![write(AccountSyncEntityKind::Occurrence, occurrence_id, AccountSyncOperation::Upsert, Some(current.clone()), Some(noted))]).unwrap();

        // The account removed the clean item (remove_opportunity_occurrence); the Mac follows.
        let current = normalized(&db::by_id::<Occurrence>(&connection, &profile, occurrence_id).unwrap()).unwrap();
        apply(&mut connection, vec![write(AccountSyncEntityKind::Occurrence, occurrence_id, AccountSyncOperation::Delete, Some(current), None)]).unwrap();
        assert!(db::by_id::<Occurrence>(&connection, &profile, occurrence_id).is_err());
        let foreign_key_errors: i64 = connection.query_row("SELECT count(*) FROM pragma_foreign_key_check", [], |row| row.get(0)).unwrap();
        assert_eq!(foreign_key_errors, 0);
    }

    /// Sub-behaviors × opportunities: one hosted batch can detach a step and turn its old
    /// parent into an opportunity. The step is rewritten first, so migration 0028's guard
    /// sees no child left; linking a step to an opportunity still fails.
    #[test]
    fn account_sync_detaches_a_step_before_its_parent_becomes_an_opportunity() {
        let (_directory, mut connection, profile, category) = database();
        let parent_id = "31000000-0000-4000-8000-000000000001";
        let child_id = "31000000-0000-4000-8000-000000000002";
        let row = |id: &str, title: &str, parent: Option<&str>| json!({"id":id,"category_id":category.id,"title":title,"description":null,
            "recurrence_rule":{"type":"daily","interval":1},"scheduled_time":"09:00:00","timezone":"America/New_York","browser_reminder_enabled":true,
            "email_reminder_enabled":false,"reminder_offset_minutes":0,"active":true,"archived_at":null,"archive_notes":[],
            "current_configuration_event_id":null,"default_duration_minutes":20,"auto_archived_at":null,"location_text":null,
            "where_kind":"anywhere","end_on":null,"end_time":null,"pause_from_on":null,"pause_from_time":null,"pause_back_on":null,
            "is_opportunity":false,"parent_behavior_id":parent,"sub_behavior_sort_order":0,"inherit_parent_schedule":false,"alongside":null,
            "created_at":"2026-09-01T00:00:00.000000Z","updated_at":"2026-09-01T00:00:00.000000Z"});
        let upsert = |id: &str, expected: Option<Value>, value: Value| AccountSyncWrite {
            kind: AccountSyncEntityKind::Behavior, id: id.into(), operation: AccountSyncOperation::Upsert, expected, value: Some(value),
        };
        let apply = |db: &mut Connection, writes: Vec<AccountSyncWrite>| execute(db, Request::ApplyAccountSync { profile_id: profile.clone(), writes });
        let current = |db: &Connection, id: &str| normalized(&db::by_id::<Behavior>(db, &profile, id).unwrap()).unwrap();
        apply(&mut connection, vec![
            upsert(parent_id, None, row(parent_id, "Skin routine", None)),
            upsert(child_id, None, row(child_id, "Retinol", Some(parent_id))),
        ]).unwrap();
        assert_eq!(db::by_id::<Behavior>(&connection, &profile, child_id).unwrap().parent_behavior_id.as_deref(), Some(parent_id));

        // The parent's id sorts first, yet the stored step is detached before the flag turns on.
        let mut opportunity = current(&connection, parent_id);
        opportunity["is_opportunity"] = json!(true);
        opportunity["routine_schedule"] = Value::Null;
        let mut detached = current(&connection, child_id);
        detached["parent_behavior_id"] = Value::Null;
        let writes = vec![
            upsert(parent_id, Some(current(&connection, parent_id)), opportunity),
            upsert(child_id, Some(current(&connection, child_id)), detached),
        ];
        apply(&mut connection, writes).unwrap();
        assert!(db::by_id::<Behavior>(&connection, &profile, parent_id).unwrap().is_opportunity);
        assert_eq!(db::by_id::<Behavior>(&connection, &profile, child_id).unwrap().parent_behavior_id, None);

        // A step cannot join an opportunity, and the failed batch changes nothing.
        let mut rejoin = current(&connection, child_id);
        rejoin["parent_behavior_id"] = json!(parent_id);
        let writes = vec![upsert(child_id, Some(current(&connection, child_id)), rejoin)];
        let error = apply(&mut connection, writes).unwrap_err();
        assert!(error.contains("opportunity Behavior can't be part of a routine"), "{error}");
        assert_eq!(db::by_id::<Behavior>(&connection, &profile, child_id).unwrap().parent_behavior_id, None);
    }

    #[test]
    fn occurrence_sync_omits_derived_identity_but_rejects_stale_user_data_atomically() {
        let (_directory, mut connection, profile, category) = database();
        let behavior_id = "20000000-0000-4000-8000-000000000001";
        let occurrence_id = "20000000-0000-4000-8000-000000000002";
        connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z',NULL,NULL)", params![behavior_id,profile,category.id]).unwrap();
        connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'unresolved',NULL,NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![occurrence_id,profile,behavior_id]).unwrap();
        let occurrence = db::by_id::<Occurrence>(&connection, &profile, occurrence_id).unwrap();
        assert_eq!(occurrence.schedule_range_identity, Some(-1));
        let expected = normalized(&occurrence).unwrap();
        assert!(expected.get("schedule_range_identity").is_none());
        let mut next = expected.clone();
        next["note"] = json!("synced");
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::Occurrence,
                    id: occurrence_id.into(),
                    operation: AccountSyncOperation::Upsert,
                    expected: Some(expected.clone()),
                    value: Some(next),
                }],
            },
        )
        .unwrap();
        assert_eq!(
            db::by_id::<Occurrence>(&connection, &profile, occurrence_id)
                .unwrap()
                .note
                .as_deref(),
            Some("synced")
        );
        let mut stale = expected;
        stale["note"] = json!("stale");
        let failure = execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Profile,
                        id: "profile".into(),
                        operation: AccountSyncOperation::Upsert,
                        expected: Some(json!({"timezone":"America/New_York"})),
                        value: Some(json!({"timezone":"Europe/London"})),
                    },
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Occurrence,
                        id: occurrence_id.into(),
                        operation: AccountSyncOperation::Upsert,
                        expected: Some(stale),
                        value: Some(json!({})),
                    },
                ],
            },
        )
        .unwrap_err();
        assert_eq!(failure, "A local record changed after sync planning.");
        assert_eq!(
            db::profile(&connection).unwrap().timezone,
            "America/New_York"
        );
        assert_eq!(
            db::by_id::<Occurrence>(&connection, &profile, occurrence_id)
                .unwrap()
                .note
                .as_deref(),
            Some("synced")
        );
    }

    #[test]
    fn account_sync_orders_graph_creation_and_deletion_by_dependency() {
        let (_directory, mut connection, profile, _category) = database();
        let stamp = "2026-09-01T00:00:00Z".to_string();
        let category = Category {
            description: None,
            id: "10000000-0000-4000-8000-000000000001".into(),
            user_id: profile.clone(),
            name: "Graph".into(),
            sort_order: 10,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let behavior = Behavior {
            id: "10000000-0000-4000-8000-000000000002".into(),
            user_id: profile.clone(),
            category_id: Some(category.id.clone()),
            title: "Graph behavior".into(),
            description: None,
            location_text: None,
            where_kind: None,
            active: false,
            archive_notes: vec![BehaviorArchiveNote {
                id: "10000000-0000-4000-8000-000000000005".into(),
                archived_at: stamp.clone(),
                note: Some("Synced archive".into()),
                updated_at: stamp.clone(),
            }],
            archived_at: Some(stamp.clone()),
            auto_archived_at: Some(stamp.clone()),
            default_duration_minutes: Some(45),
            end_on: Some("2026-08-31".into()),
            end_time: Some("14:30:00".into()),
            pause_from_on: Some("2026-08-20".into()),
            pause_from_time: None,
            pause_back_on: Some("2026-08-24".into()),
            parent_behavior_id: None,
            sub_behavior_sort_order: 0,
            inherit_parent_schedule: false,
            routine_schedule: None,
            alongside: None,
            recurrence_rule: json!({"type":"daily","interval":1}),
            scheduled_time: Some("09:00:00".into()),
            is_opportunity: false,
            timezone: "America/New_York".into(),
            browser_reminder_enabled: true,
            email_reminder_enabled: false,
            reminder_offset_minutes: 0,
            current_configuration_event_id: None,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let schedule = BehaviorSchedule {
            id: "10000000-0000-4000-8000-000000000003".into(),
            user_id: profile.clone(),
            behavior_id: behavior.id.clone(),
            recurrence_rule: json!({"type":"daily","interval":1}),
            sort_order: 0,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let slot = BehaviorScheduleSlot {
            id: "10000000-0000-4000-8000-000000000004".into(),
            user_id: profile.clone(),
            behavior_id: behavior.id.clone(),
            behavior_schedule_id: Some(schedule.id.clone()),
            kind: "exact".into(),
            start_time: "09:00:00".into(),
            end_time: None,
            preset: None,
            sort_order: 0,
            created_at: stamp.clone(),
            updated_at: stamp.clone(),
        };
        let rows = [
            (
                AccountSyncEntityKind::ScheduleSlot,
                slot.id.clone(),
                normalized(&slot).unwrap(),
            ),
            (
                AccountSyncEntityKind::Behavior,
                behavior.id.clone(),
                normalized(&behavior).unwrap(),
            ),
            (
                AccountSyncEntityKind::Category,
                category.id.clone(),
                normalized(&category).unwrap(),
            ),
            (
                AccountSyncEntityKind::Schedule,
                schedule.id.clone(),
                normalized(&schedule).unwrap(),
            ),
        ];
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: rows
                    .iter()
                    .map(|(kind, id, value)| AccountSyncWrite {
                        kind: *kind,
                        id: id.clone(),
                        operation: AccountSyncOperation::Upsert,
                        expected: None,
                        value: Some(value.clone()),
                    })
                    .collect(),
            },
        )
        .unwrap();
        let graphs = execute(
            &mut connection,
            Request::ReadBehaviorGraphs {
                profile_id: profile.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            graphs
                .as_array()
                .unwrap()
                .iter()
                .find(|graph| graph["behavior"]["id"] == behavior.id)
                .unwrap()["revision"],
            1
        );
        let snapshot = execute(
            &mut connection,
            Request::ReadImportSnapshot {
                profile_id: profile.clone(),
            },
        )
        .unwrap();
        assert!(snapshot["graphs"]
            .as_array()
            .unwrap()
            .iter()
            .any(|graph| graph["behavior"]["id"] == behavior.id));
        assert_eq!(
            db::by_id::<BehaviorScheduleSlot>(&connection, &profile, &slot.id)
                .unwrap()
                .behavior_id,
            behavior.id
        );
        let stored_behavior = db::by_id::<Behavior>(&connection, &profile, &behavior.id).unwrap();
        assert_eq!(stored_behavior.archive_notes, behavior.archive_notes);
        assert_eq!(stored_behavior.default_duration_minutes, Some(45));
        assert_eq!(stored_behavior.end_on.as_deref(), Some("2026-08-31"));
        assert_eq!(stored_behavior.end_time.as_deref(), Some("14:30:00"));
        assert_eq!(stored_behavior.pause_from_on.as_deref(), Some("2026-08-20"));
        assert_eq!(stored_behavior.pause_back_on.as_deref(), Some("2026-08-24"));
        assert_eq!(
            stored_behavior.auto_archived_at.as_deref(),
            Some("2026-09-01T00:00:00.000000Z")
        );

        let expected_behavior = normalized(&stored_behavior).unwrap();
        let mut legacy_behavior = expected_behavior.clone();
        let legacy_object = legacy_behavior.as_object_mut().unwrap();
        legacy_object.remove("default_duration_minutes");
        legacy_object.remove("end_on");
        legacy_object.remove("auto_archived_at");
        let failure = execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::Behavior,
                    id: behavior.id.clone(),
                    operation: AccountSyncOperation::Upsert,
                    expected: Some(expected_behavior.clone()),
                    value: Some(legacy_behavior),
                }],
            },
        )
        .unwrap_err();
        assert_eq!(
            failure,
            "Update Cadence before synchronizing Behavior changes."
        );
        assert_eq!(
            normalized(&db::by_id::<Behavior>(&connection, &profile, &behavior.id).unwrap())
                .unwrap(),
            expected_behavior
        );
        let mut detached_behavior = behavior.clone();
        detached_behavior.category_id = None;
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Category,
                        id: category.id.clone(),
                        operation: AccountSyncOperation::Delete,
                        expected: Some(normalized(&category).unwrap()),
                        value: None,
                    },
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Behavior,
                        id: behavior.id.clone(),
                        operation: AccountSyncOperation::Upsert,
                        expected: Some(normalized(&behavior).unwrap()),
                        value: Some(normalized(&detached_behavior).unwrap()),
                    },
                ],
            },
        )
        .unwrap();
        assert_eq!(
            db::by_id::<Behavior>(&connection, &profile, &behavior.id)
                .unwrap()
                .category_id,
            None
        );
        assert_eq!(
            behavior::revision(&connection, &profile, &behavior.id).unwrap(),
            2
        );
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![AccountSyncWrite {
                    kind: AccountSyncEntityKind::Behavior,
                    id: behavior.id.clone(),
                    operation: AccountSyncOperation::Upsert,
                    expected: Some(normalized(&detached_behavior).unwrap()),
                    value: Some(normalized(&detached_behavior).unwrap()),
                }],
            },
        )
        .unwrap();
        assert_eq!(
            behavior::revision(&connection, &profile, &behavior.id).unwrap(),
            2
        );
        execute(
            &mut connection,
            Request::ApplyAccountSync {
                profile_id: profile.clone(),
                writes: vec![
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::Schedule,
                        id: schedule.id.clone(),
                        operation: AccountSyncOperation::Delete,
                        expected: Some(normalized(&schedule).unwrap()),
                        value: None,
                    },
                    AccountSyncWrite {
                        kind: AccountSyncEntityKind::ScheduleSlot,
                        id: slot.id.clone(),
                        operation: AccountSyncOperation::Delete,
                        expected: Some(normalized(&slot).unwrap()),
                        value: None,
                    },
                ],
            },
        )
        .unwrap();
        assert!(db::owned::<BehaviorSchedule>(&connection, &profile)
            .unwrap()
            .iter()
            .all(|row| row.id != schedule.id));
        apply_first_link(
            &connection,
            &profile,
            &[AccountSyncWrite {
                kind: AccountSyncEntityKind::Behavior,
                id: behavior.id.clone(),
                operation: AccountSyncOperation::Delete,
                expected: Some(normalized(&detached_behavior).unwrap()),
                value: None,
            }],
        )
        .unwrap();
        assert!(behavior::revision(&connection, &profile, &behavior.id).is_err());
    }

    #[test]
    fn account_sync_orders_import_history_and_delivery_provenance_both_ways() {
        let (_directory, connection, profile, category) = database();
        let stamp = "2026-09-01T00:00:00Z".to_string();
        let behavior_id = "40000000-0000-4000-8000-000000000001";
        let occurrence_id = "40000000-0000-4000-8000-000000000002";
        connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,?4,?4,NULL,NULL)", params![behavior_id,profile,category.id,stamp]).unwrap();
        connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'unresolved',NULL,NULL,NULL,?4,?4)", params![occurrence_id,profile,behavior_id,stamp]).unwrap();
        let parent_id = "10000000-0000-4000-8000-000000000003";
        let child_id = "f0000000-0000-4000-8000-000000000004";
        let intervention_id = "40000000-0000-4000-8000-000000000005";
        let delivery_id = "40000000-0000-4000-8000-000000000006";
        let run = |id: &str, parent: Option<&str>| BehaviorLogImportRun {
            accepted_preview_fingerprint: parent.map(|_| "a".repeat(64)),
            accepted_preview_run_id: parent.map(str::to_string),
            bundle_fingerprint: None,
            bundle_format: "behaviorlog.bundle".into(),
            completed_at: Some(stamp.clone()),
            created_at: stamp.clone(),
            dry_run_summary: json!({}),
            failure_message: None,
            id: id.into(),
            import_mode: if parent.is_some() {
                "create_missing_only"
            } else {
                "preview_only"
            }
            .into(),
            manifest_sha256: None,
            privacy_redaction_level: None,
            producer_name: None,
            producer_version: None,
            schema_version: Some("0.3".into()),
            started_at: stamp.clone(),
            status: if parent.is_some() {
                "applied"
            } else {
                "previewed"
            }
            .into(),
            subject_id_strategy: None,
            updated_at: stamp.clone(),
            user_id: profile.clone(),
        };
        let parent = run(parent_id, None);
        let child = run(child_id, Some(parent_id));
        let intervention = ImportedIntervention {
            behavior_external_id: "behavior".into(),
            behavior_id: Some(behavior_id.into()),
            channel: "browser_push".into(),
            created_at: stamp.clone(),
            delivery_status: "sent".into(),
            external_id: "intervention".into(),
            failure_reason: None,
            id: intervention_id.into(),
            import_run_id: child_id.into(),
            intervention_type: Some("reminder".into()),
            metadata: json!({}),
            occurrence_external_id: "occurrence".into(),
            occurrence_id: Some(occurrence_id.into()),
            redacted_sensitivity_indicators: json!([]),
            scheduled_send_at: stamp.clone(),
            sent_at: Some(stamp.clone()),
            source_capture_method: "imported".into(),
            source_confidence: "declared".into(),
            source_original_id: None,
            updated_at: stamp.clone(),
            user_id: profile.clone(),
        };
        let delivery = ReminderDelivery {
            channel: "browser_push".into(),
            created_at: stamp.clone(),
            error: None,
            id: delivery_id.into(),
            import_run_id: Some(child_id.into()),
            imported_intervention_id: Some(intervention_id.into()),
            occurrence_id: occurrence_id.into(),
            processing_started_at: None,
            scheduled_send_at: stamp.clone(),
            sent_at: Some(stamp.clone()),
            status: "sent".into(),
            updated_at: stamp,
            user_id: profile.clone(),
        };
        let inserts = [
            (
                AccountSyncEntityKind::ReminderDelivery,
                delivery_id,
                normalized(&delivery).unwrap(),
            ),
            (
                AccountSyncEntityKind::ImportRun,
                child_id,
                normalized(&child).unwrap(),
            ),
            (
                AccountSyncEntityKind::ImportedIntervention,
                intervention_id,
                normalized(&intervention).unwrap(),
            ),
            (
                AccountSyncEntityKind::ImportRun,
                parent_id,
                normalized(&parent).unwrap(),
            ),
        ];
        apply_first_link(
            &connection,
            &profile,
            &inserts
                .iter()
                .map(|(kind, id, value)| AccountSyncWrite {
                    kind: *kind,
                    id: (*id).into(),
                    operation: AccountSyncOperation::Upsert,
                    expected: None,
                    value: Some(value.clone()),
                })
                .collect::<Vec<_>>(),
        )
        .unwrap();
        let deletes = [
            (
                AccountSyncEntityKind::ImportRun,
                parent_id,
                normalized(&parent).unwrap(),
            ),
            (
                AccountSyncEntityKind::ImportedIntervention,
                intervention_id,
                normalized(&intervention).unwrap(),
            ),
            (
                AccountSyncEntityKind::ImportRun,
                child_id,
                normalized(&child).unwrap(),
            ),
            (
                AccountSyncEntityKind::ReminderDelivery,
                delivery_id,
                normalized(&delivery).unwrap(),
            ),
        ];
        apply_first_link(
            &connection,
            &profile,
            &deletes
                .iter()
                .map(|(kind, id, expected)| AccountSyncWrite {
                    kind: *kind,
                    id: (*id).into(),
                    operation: AccountSyncOperation::Delete,
                    expected: Some(expected.clone()),
                    value: None,
                })
                .collect::<Vec<_>>(),
        )
        .unwrap();
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM behaviorlog_import_runs", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row("SELECT count(*) FROM reminder_deliveries", [], |row| row
                    .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }

    #[test]
    fn account_sync_orders_status_revisions_before_children() {
        let (_directory, connection, profile, category) = database();
        let behavior_id = "30000000-0000-4000-8000-000000000001";
        let occurrence_id = "30000000-0000-4000-8000-000000000002";
        connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z',NULL,NULL)", params![behavior_id,profile,category.id]).unwrap();
        connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'completed','2026-09-01T13:00:00Z','2026-09-01T13:00:00Z',NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![occurrence_id,profile,behavior_id]).unwrap();
        let parent_id = "f0000000-0000-4000-8000-000000000001";
        let child_id = "10000000-0000-4000-8000-000000000002";
        let event = |id: &str, revises_event_id: Option<&str>| OccurrenceStatusEvent {
            behavior_id: behavior_id.into(),
            created_at: "2026-09-01T13:00:00Z".into(),
            effective_at: None,
            id: id.into(),
            local_date: "2026-09-01".into(),
            occurrence_id: occurrence_id.into(),
            previous_status: Some(
                if revises_event_id.is_some() {
                    "completed"
                } else {
                    "unresolved"
                }
                .into(),
            ),
            reason_code: None,
            recorded_at: "2026-09-01T13:00:00Z".into(),
            revises_event_id: revises_event_id.map(str::to_string),
            source_capture_method: "manual".into(),
            source_confidence: "declared".into(),
            status: "completed".into(),
            status_semantics: "explicit_user_mark".into(),
            timezone: "America/New_York".into(),
            updated_at: "2026-09-01T13:00:00Z".into(),
            user_id: profile.clone(),
        };
        let child = event(child_id, Some(parent_id));
        let parent = event(parent_id, None);
        apply_first_link(
            &connection,
            &profile,
            &[
                AccountSyncWrite {
                    kind: AccountSyncEntityKind::StatusEvent,
                    id: child.id.clone(),
                    operation: AccountSyncOperation::Upsert,
                    expected: None,
                    value: Some(normalized(&child).unwrap()),
                },
                AccountSyncWrite {
                    kind: AccountSyncEntityKind::StatusEvent,
                    id: parent.id.clone(),
                    operation: AccountSyncOperation::Upsert,
                    expected: None,
                    value: Some(normalized(&parent).unwrap()),
                },
            ],
        )
        .unwrap();
        assert_eq!(
            db::by_id::<OccurrenceStatusEvent>(&connection, &profile, child_id)
                .unwrap()
                .revises_event_id
                .as_deref(),
            Some(parent_id)
        );
    }

    #[test]
    fn account_sync_replaces_an_untouched_duplicate_schedule_identity() {
        let (_directory, connection, profile, category) = database();
        let behavior_id = "50000000-0000-4000-8000-000000000001";
        let occurrence_id = "50000000-0000-4000-8000-000000000002";
        connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z',NULL,NULL)", params![behavior_id,profile,category.id]).unwrap();
        connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'unresolved',NULL,NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![occurrence_id,profile,behavior_id]).unwrap();
        let current = db::by_id::<Occurrence>(&connection, &profile, occurrence_id).unwrap();
        let hosted_id = "50000000-0000-4000-8000-000000000099";
        let mut hosted = normalized(&current).unwrap();
        hosted["id"] = json!(hosted_id);
        let writes = vec![
            AccountSyncWrite { kind: AccountSyncEntityKind::Occurrence, id: hosted_id.into(),
                operation: AccountSyncOperation::Upsert, expected: None, value: Some(hosted) },
            AccountSyncWrite { kind: AccountSyncEntityKind::Occurrence, id: occurrence_id.into(),
                operation: AccountSyncOperation::Delete, expected: Some(normalized(&current).unwrap()), value: None },
        ];
        apply(&connection, &profile, &writes).unwrap();
        assert_eq!(connection.query_row("SELECT count(*) FROM occurrences", [], |row| row.get::<_, i64>(0)).unwrap(), 1);
        assert_eq!(db::by_id::<Occurrence>(&connection, &profile, hosted_id).unwrap().status, "unresolved");
    }

    /// Ticket 412 (B8): a marked, noted twin with a revision chain, tracked time, a sent
    /// reminder, a place label and an imported intervention leaves only when everything it
    /// holds moves, id unchanged, to the kept Occurrence of the same schedule identity.
    #[test]
    fn account_sync_moves_a_data_holding_twin_onto_the_kept_occurrence_only() {
        const MARK: &str = "60000000-0000-4000-8000-000000000003";
        const UNDO: &str = "60000000-0000-4000-8000-000000000005";
        const REMARK: &str = "60000000-0000-4000-8000-000000000006";
        const SESSION: &str = "60000000-0000-4000-8000-000000000004";
        const REMINDER: &str = "60000000-0000-4000-8000-000000000007";
        const RUN: &str = "60000000-0000-4000-8000-000000000008";
        const INTERVENTION: &str = "60000000-0000-4000-8000-000000000009";
        let setup = |history: bool| {
            let (directory, connection, profile, category) = database();
            let behavior_id = "60000000-0000-4000-8000-000000000001";
            let twin_id = "60000000-0000-4000-8000-000000000002";
            connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z',NULL,NULL)", params![behavior_id,profile,category.id]).unwrap();
            connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'completed','2026-09-01T12:20:00Z','2026-09-01T12:20:00Z','from the Mac','2026-09-01T00:00:00Z','2026-09-01T12:20:00Z')", params![twin_id,profile,behavior_id]).unwrap();
            // A revision chain: mark, undo, mark again.
            for (id, revises, previous, status, at) in [
                (MARK, None, "unresolved", "completed", "2026-09-01T12:00:00Z"),
                (UNDO, Some(MARK), "completed", "unresolved", "2026-09-01T12:10:00Z"),
                (REMARK, Some(UNDO), "unresolved", "completed", "2026-09-01T12:20:00Z"),
            ].into_iter().filter(|_| history) {
                connection.execute("INSERT INTO occurrence_status_events(behavior_id,created_at,effective_at,id,local_date,occurrence_id,previous_status,reason_code,recorded_at,revises_event_id,source_capture_method,source_confidence,status,status_semantics,timezone,updated_at,user_id) VALUES(?1,?4,?4,?5,'2026-09-01',?2,?6,NULL,?4,?7,'manual_tap','high',?8,'explicit_user_mark','America/New_York',?4,?3)", params![behavior_id,twin_id,profile,at,id,previous,revises,status]).unwrap();
            }
            connection.execute("INSERT INTO occurrence_time_sessions(behavior_id,created_at,id,occurrence_id,started_at,stopped_at,updated_at,user_id) VALUES(?1,'2026-09-01T11:00:00Z',?4,?2,'2026-09-01T11:00:00Z','2026-09-01T11:30:00Z','2026-09-01T11:30:00Z',?3)", params![behavior_id,twin_id,profile,SESSION]).unwrap();
            connection.execute("INSERT INTO reminder_deliveries(id,user_id,occurrence_id,channel,scheduled_send_at,sent_at,status,error,processing_started_at,import_run_id,imported_intervention_id,created_at,updated_at) VALUES(?1,?2,?3,'browser_push','2026-09-01T13:00:00Z','2026-09-01T13:00:00Z','sent',NULL,'2026-09-01T13:00:00Z',NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T13:00:00Z')", params![REMINDER,profile,twin_id]).unwrap();
            connection.execute("INSERT INTO place_label_settings(user_id,id,enabled,retention,enabled_at,marker_prompt_dismissed_at,updated_at) VALUES(?1,'place_labels',1,'90_days','2026-09-01T00:00:00Z',NULL,'2026-09-01T00:00:00Z')", params![profile]).unwrap();
            connection.execute("INSERT INTO completion_place_labels(id,user_id,behavior_id,local_date,label,rule_version,recorded_at) VALUES(?1,?2,?3,'2026-09-01','home','place-label-rules@1','2026-09-01T12:20:00Z')", params![twin_id,profile,behavior_id]).unwrap();
            connection.execute("INSERT INTO behaviorlog_import_runs(accepted_preview_fingerprint,accepted_preview_run_id,bundle_fingerprint,bundle_format,completed_at,created_at,dry_run_summary,failure_message,id,import_mode,manifest_sha256,privacy_redaction_level,producer_name,producer_version,schema_version,started_at,status,subject_id_strategy,updated_at,user_id) VALUES(NULL,NULL,NULL,'behaviorlog','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z','{}',NULL,?1,'create_missing_only',NULL,NULL,NULL,NULL,NULL,'2026-09-01T00:00:00Z','applied',NULL,'2026-09-01T00:00:00Z',?2)", params![RUN,profile]).unwrap();
            connection.execute("INSERT INTO imported_interventions(behavior_external_id,behavior_id,channel,created_at,delivery_status,external_id,failure_reason,id,import_run_id,intervention_type,metadata,occurrence_external_id,occurrence_id,redacted_sensitivity_indicators,scheduled_send_at,sent_at,source_capture_method,source_confidence,source_original_id,updated_at,user_id) VALUES('b-ext',?1,'browser_push','2026-09-01T00:00:00Z','sent','i-ext',NULL,?2,?3,NULL,'{}','o-ext',?4,'[]','2026-09-01T12:45:00Z','2026-09-01T12:45:00Z','imported','high',NULL,'2026-09-01T00:00:00Z',?5)", params![behavior_id,INTERVENTION,RUN,twin_id,profile]).unwrap();
            (directory, connection, profile, twin_id)
        };
        let kept_id = "60000000-0000-4000-8000-000000000099";
        // The plan the resolver writes: the twin leaves, the account's copy arrives (here with
        // the twin's mark and Note merged in), every row of the twin moves onto it, and the
        // place label is re-keyed to the kept id. `leave` names a moved row to leave out.
        let plan = |connection: &Connection, profile: &str, twin_id: &str, start: &str, leave: &str| {
            let twin = normalized(&db::by_id::<Occurrence>(connection, profile, twin_id).unwrap()).unwrap();
            let mut kept = twin.clone();
            kept["id"] = json!(kept_id);
            kept["schedule_start_time"] = json!(start);
            let label = normalized(&db::by_id::<CompletionPlaceLabel>(connection, profile, twin_id).unwrap()).unwrap();
            let mut kept_label = label.clone();
            kept_label["id"] = json!(kept_id);
            let mut writes = vec![
                AccountSyncWrite { kind: AccountSyncEntityKind::Occurrence, id: kept_id.into(), operation: AccountSyncOperation::Upsert, expected: None, value: Some(kept) },
                AccountSyncWrite { kind: AccountSyncEntityKind::Occurrence, id: twin_id.into(), operation: AccountSyncOperation::Delete, expected: Some(twin), value: None },
                AccountSyncWrite { kind: AccountSyncEntityKind::CompletionPlaceLabel, id: twin_id.into(), operation: AccountSyncOperation::Delete, expected: Some(label), value: None },
                AccountSyncWrite { kind: AccountSyncEntityKind::CompletionPlaceLabel, id: kept_id.into(), operation: AccountSyncOperation::Upsert, expected: None, value: Some(kept_label) },
            ];
            let events = [MARK, UNDO, REMARK].into_iter().filter_map(|id| {
                db::by_id::<OccurrenceStatusEvent>(connection, profile, id).ok().map(|event| (AccountSyncEntityKind::StatusEvent, id, normalized(&event).unwrap()))
            });
            let rows = events.chain([
                (AccountSyncEntityKind::TimeSession, SESSION, normalized(&db::by_id::<OccurrenceTimeSession>(connection, profile, SESSION).unwrap()).unwrap()),
                (AccountSyncEntityKind::ReminderDelivery, REMINDER, normalized(&db::by_id::<ReminderDelivery>(connection, profile, REMINDER).unwrap()).unwrap()),
                (AccountSyncEntityKind::ImportedIntervention, INTERVENTION, normalized(&db::by_id::<ImportedIntervention>(connection, profile, INTERVENTION).unwrap()).unwrap()),
            ]);
            for (kind, id, expected) in rows {
                if id == leave {
                    continue;
                }
                let mut value = expected.clone();
                value["occurrence_id"] = json!(kept_id);
                writes.push(AccountSyncWrite { kind, id: id.into(), operation: AccountSyncOperation::Upsert, expected: Some(expected), value: Some(value) });
            }
            writes
        };
        let count = |connection: &Connection, sql: &str| connection.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap();
        fn kept_of(writes: &mut [AccountSyncWrite]) -> &mut Value {
            writes[0].value.as_mut().unwrap()
        }

        // Accepted: every row moves to the twin of the same schedule identity. The twin's
        // delete cascades its rows away first; they arrive on the kept Occurrence in
        // revision order.
        let (_directory, connection, profile, twin_id) = setup(true);
        apply(&connection, &profile, &plan(&connection, &profile, &twin_id, "09:00:00", "")).unwrap();
        assert_eq!(count(&connection, "SELECT count(*) FROM occurrences"), 1);
        let kept = db::by_id::<Occurrence>(&connection, &profile, kept_id).unwrap();
        assert_eq!((kept.status.as_str(), kept.note.as_deref()), ("completed", Some("from the Mac")));
        for id in [MARK, UNDO, REMARK] {
            assert_eq!(db::by_id::<OccurrenceStatusEvent>(&connection, &profile, id).unwrap().occurrence_id, kept_id);
        }
        assert_eq!(db::by_id::<OccurrenceStatusEvent>(&connection, &profile, REMARK).unwrap().revises_event_id.as_deref(), Some(UNDO));
        assert_eq!(db::by_id::<OccurrenceTimeSession>(&connection, &profile, SESSION).unwrap().occurrence_id, kept_id);
        assert_eq!(db::by_id::<ReminderDelivery>(&connection, &profile, REMINDER).unwrap().status, "sent");
        assert_eq!(db::by_id::<ReminderDelivery>(&connection, &profile, REMINDER).unwrap().occurrence_id, kept_id);
        assert_eq!(db::by_id::<ImportedIntervention>(&connection, &profile, INTERVENTION).unwrap().occurrence_id.as_deref(), Some(kept_id));
        assert_eq!(count(&connection, "SELECT count(*) FROM completion_place_labels"), 1);
        assert!(db::by_id::<CompletionPlaceLabel>(&connection, &profile, kept_id).is_ok());

        let refused = |edit: &dyn Fn(&mut Vec<AccountSyncWrite>), leave: &str, start: &str| {
            let (_directory, connection, profile, twin_id) = setup(true);
            let mut writes = plan(&connection, &profile, &twin_id, start, leave);
            edit(&mut writes);
            let error = apply(&connection, &profile, &writes).unwrap_err().to_string();
            assert_eq!(count(&connection, "SELECT count(*) FROM occurrences"), 1, "{error}");
            assert_eq!(db::by_id::<Occurrence>(&connection, &profile, &twin_id).unwrap().note.as_deref(), Some("from the Mac"));
            assert_eq!(count(&connection, "SELECT count(*) FROM occurrence_status_events"), 3);
            assert_eq!(db::by_id::<ImportedIntervention>(&connection, &profile, INTERVENTION).unwrap().occurrence_id.as_deref(), Some(twin_id));
            assert!(error.contains("cannot delete an Occurrence") || error.contains("resolved Occurrence") || error.contains("same scheduled Occurrence") || error.contains("append-only"), "{error}");
            error
        };
        // Refused: a data row stays behind (the time session, or the imported intervention).
        for leave in [SESSION, INTERVENTION] {
            refused(&|_| {}, leave, "09:00:00");
        }
        // Refused: the twin's Note does not reach the kept row (null or blank).
        for note in [Value::Null, json!("  ")] {
            refused(&|writes| kept_of(writes)["note"] = note.clone(), "", "09:00:00");
        }
        // Refused: the Completed status of a twin with no status history (an older or
        // imported row: its status is the only record of the mark) does not reach the kept row.
        let unresolved = |writes: &mut [AccountSyncWrite]| {
            let kept = kept_of(writes);
            kept["status"] = json!("unresolved");
            kept["completed_at"] = Value::Null;
            kept["status_marked_at"] = Value::Null;
        };
        {
            let (_directory, connection, profile, twin_id) = setup(false);
            let mut writes = plan(&connection, &profile, &twin_id, "09:00:00", "");
            writes.retain(|write| write.kind != AccountSyncEntityKind::CompletionPlaceLabel || write.operation == AccountSyncOperation::Delete);
            unresolved(&mut writes);
            let error = apply(&connection, &profile, &writes).unwrap_err().to_string();
            assert!(error.contains("cannot delete an Occurrence") || error.contains("resolved Occurrence"), "{error}");
            assert_eq!(db::by_id::<Occurrence>(&connection, &profile, &twin_id).unwrap().status, "completed");
        }
        // Accepted: with its history moving, a reviewed answer may leave the kept row
        // Unresolved (every event stays).
        {
            let (_directory, connection, profile, twin_id) = setup(true);
            let mut writes = plan(&connection, &profile, &twin_id, "09:00:00", "");
            unresolved(&mut writes);
            writes.retain(|write| write.kind != AccountSyncEntityKind::CompletionPlaceLabel || write.operation == AccountSyncOperation::Delete);
            apply(&connection, &profile, &writes).unwrap();
            assert_eq!(db::by_id::<Occurrence>(&connection, &profile, kept_id).unwrap().status, "unresolved");
            assert_eq!(count(&connection, "SELECT count(*) FROM occurrence_status_events"), 3);
        }

        // Refused: the target is not the same schedule identity.
        refused(&|_| {}, "", "10:00:00");

        // Refused: a plain protected delete, and a move that rewrites the event.
        refused(&|writes| { let only = writes.remove(1); writes.clear(); writes.push(only); }, "", "09:00:00");
        let error = refused(&|writes| {
            let index = writes.iter().position(|write| write.id == MARK).unwrap();
            writes[index].value.as_mut().unwrap()["status"] = json!("not_completed");
        }, "", "09:00:00");
        assert!(error.contains("append-only"), "{error}");
    }

    #[test]
    fn account_sync_deletes_all_reminder_statuses_with_their_unprotected_occurrence() {
        let (_directory, connection, profile, category) = database();
        let behavior_id = "50000000-0000-4000-8000-000000000001";
        let occurrence_id = "50000000-0000-4000-8000-000000000002";
        connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z',NULL,NULL)", params![behavior_id,profile,category.id]).unwrap();
        connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'unresolved',NULL,NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![occurrence_id,profile,behavior_id]).unwrap();
        for (index, status) in ["pending", "sent", "failed", "cancelled"]
            .iter()
            .enumerate()
        {
            let id = format!("50000000-0000-4000-8000-{:012}", index + 3);
            let scheduled = format!("2026-09-01T12:{index:02}:00Z");
            connection.execute("INSERT INTO reminder_deliveries(id,user_id,occurrence_id,channel,scheduled_send_at,sent_at,status,error,processing_started_at,import_run_id,imported_intervention_id,created_at,updated_at) VALUES(?1,?2,?3,'browser_push',?4,NULL,?5,NULL,NULL,NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![id,profile,occurrence_id,scheduled,status]).unwrap();
        }
        let occurrence = db::by_id::<Occurrence>(&connection, &profile, occurrence_id).unwrap();
        let reminders = db::read::<ReminderDelivery>(
            &connection,
            "SELECT * FROM reminder_deliveries WHERE user_id=?1 AND occurrence_id=?2 ORDER BY id",
            &[profile.clone().into(), occurrence_id.to_string().into()],
        )
        .unwrap();
        let mut writes = vec![AccountSyncWrite {
            kind: AccountSyncEntityKind::Occurrence,
            id: occurrence_id.into(),
            operation: AccountSyncOperation::Delete,
            expected: Some(normalized(&occurrence).unwrap()),
            value: None,
        }];
        writes.extend(reminders.iter().map(|reminder| AccountSyncWrite {
            kind: AccountSyncEntityKind::ReminderDelivery,
            id: reminder.id.clone(),
            operation: AccountSyncOperation::Delete,
            expected: Some(normalized(reminder).unwrap()),
            value: None,
        }));

        apply(&connection, &profile, &writes).unwrap();
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM occurrences WHERE id=?1",
                    [occurrence_id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM reminder_deliveries WHERE occurrence_id=?1",
                    [occurrence_id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            0
        );
    }

    #[test]
    fn account_sync_deletes_a_pending_reminder_the_account_regenerated() {
        let (_directory, connection, profile, category) = database();
        let behavior_id = "60000000-0000-4000-8000-000000000011";
        let occurrence_id = "60000000-0000-4000-8000-000000000012";
        let reminder_id = "60000000-0000-4000-8000-000000000013";
        connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z',NULL,NULL)", params![behavior_id,profile,category.id]).unwrap();
        connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'unresolved',NULL,NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![occurrence_id,profile,behavior_id]).unwrap();
        connection.execute("INSERT INTO reminder_deliveries(id,user_id,occurrence_id,channel,scheduled_send_at,sent_at,status,error,processing_started_at,import_run_id,imported_intervention_id,created_at,updated_at) VALUES(?1,?2,?3,'browser_push','2026-09-01T12:00:00Z',NULL,'pending',NULL,NULL,NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![reminder_id,profile,occurrence_id]).unwrap();
        let reminder = db::by_id::<ReminderDelivery>(&connection, &profile, reminder_id).unwrap();
        let reminder_delete = AccountSyncWrite {
            kind: AccountSyncEntityKind::ReminderDelivery,
            id: reminder_id.into(),
            operation: AccountSyncOperation::Delete,
            expected: Some(normalized(&reminder).unwrap()),
            value: None,
        };
        apply(&connection, &profile, std::slice::from_ref(&reminder_delete)).unwrap();
        let count = |table: &str, id: &str| connection.query_row(&format!("SELECT count(*) FROM {table} WHERE id=?1"), [id], |row| row.get::<_, i64>(0)).unwrap();
        assert_eq!(count("reminder_deliveries", reminder_id), 0);
        assert_eq!(count("occurrences", occurrence_id), 1);
    }

    #[test]
    fn account_sync_rejects_orphan_and_protected_occurrence_deletes_atomically() {
        let (_directory, connection, profile, category) = database();
        let behavior_id = "60000000-0000-4000-8000-000000000001";
        let occurrence_id = "60000000-0000-4000-8000-000000000002";
        let reminder_id = "60000000-0000-4000-8000-000000000003";
        connection.execute("INSERT INTO behaviors(id,user_id,category_id,title,description,recurrence_rule,scheduled_time,timezone,browser_reminder_enabled,email_reminder_enabled,reminder_offset_minutes,active,created_at,updated_at,archived_at,current_configuration_event_id) VALUES(?1,?2,?3,'Test',NULL,'{\"type\":\"daily\",\"interval\":1}','09:00:00','America/New_York',1,0,0,1,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z',NULL,NULL)", params![behavior_id,profile,category.id]).unwrap();
        connection.execute("INSERT INTO occurrences(id,user_id,behavior_id,behavior_configuration_event_id,behavior_schedule_slot_id,scheduled_for,local_date,schedule_kind,schedule_preset,schedule_start_time,schedule_end_time,status,completed_at,status_marked_at,note,created_at,updated_at) VALUES(?1,?2,?3,NULL,NULL,'2026-09-01T13:00:00Z','2026-09-01','exact',NULL,'09:00:00',NULL,'unresolved',NULL,NULL,'Protected Note','2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![occurrence_id,profile,behavior_id]).unwrap();
        connection.execute("INSERT INTO reminder_deliveries(id,user_id,occurrence_id,channel,scheduled_send_at,sent_at,status,error,processing_started_at,import_run_id,imported_intervention_id,created_at,updated_at) VALUES(?1,?2,?3,'browser_push','2026-09-01T12:00:00Z',NULL,'failed','error',NULL,NULL,NULL,'2026-09-01T00:00:00Z','2026-09-01T00:00:00Z')", params![reminder_id,profile,occurrence_id]).unwrap();
        let occurrence = db::by_id::<Occurrence>(&connection, &profile, occurrence_id).unwrap();
        let reminder = db::by_id::<ReminderDelivery>(&connection, &profile, reminder_id).unwrap();
        let reminder_value = normalized(&reminder).unwrap();
        let occurrence_delete = AccountSyncWrite {
            kind: AccountSyncEntityKind::Occurrence,
            id: occurrence_id.into(),
            operation: AccountSyncOperation::Delete,
            expected: Some(normalized(&occurrence).unwrap()),
            value: None,
        };
        let reminder_delete = AccountSyncWrite {
            kind: AccountSyncEntityKind::ReminderDelivery,
            id: reminder_id.into(),
            operation: AccountSyncOperation::Delete,
            expected: Some(reminder_value.clone()),
            value: None,
        };
        let reminder_upsert = AccountSyncWrite {
            kind: AccountSyncEntityKind::ReminderDelivery,
            id: reminder_id.into(),
            operation: AccountSyncOperation::Upsert,
            expected: Some(reminder_value.clone()),
            value: Some(reminder_value),
        };

        assert_eq!(
            apply(
                &connection,
                &profile,
                std::slice::from_ref(&reminder_delete)
            )
            .unwrap_err(),
            "Account sync can delete a reminder only with its Occurrence."
        );
        assert_eq!(
            apply(
                &connection,
                &profile,
                &[reminder_upsert, occurrence_delete.clone()]
            )
            .unwrap_err(),
            "Account sync cannot retain a reminder whose Occurrence is deleted."
        );
        assert_eq!(apply(&connection, &profile, &[reminder_delete, occurrence_delete]).unwrap_err(), "Account sync cannot delete an Occurrence with a Note, status history, tracked time, or resolved status.");
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM occurrences WHERE id=?1",
                    [occurrence_id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
        assert_eq!(
            connection
                .query_row(
                    "SELECT count(*) FROM reminder_deliveries WHERE id=?1",
                    [reminder_id],
                    |row| row.get::<_, i64>(0)
                )
                .unwrap(),
            1
        );
    }

    #[test]
    fn an_intervention_expects_its_deleted_occurrence_cleared() {
        let write = |occurrence: &str| AccountSyncWrite {
            kind: AccountSyncEntityKind::ImportedIntervention,
            id: "intervention".into(),
            operation: AccountSyncOperation::Upsert,
            expected: Some(json!({"id": "intervention", "occurrence_id": occurrence})),
            value: Some(json!({"id": "intervention", "occurrence_id": null})),
        };
        let deletes = HashSet::from(["gone".to_string()]);
        assert_eq!(after_occurrence_deletes(&write("gone"), &deletes).expected, Some(json!({"id": "intervention", "occurrence_id": null})));
        assert_eq!(after_occurrence_deletes(&write("kept"), &deletes).expected, write("kept").expected);
    }
}
