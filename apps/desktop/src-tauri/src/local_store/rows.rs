// Current web Row fields, translated for the local SQLite boundary (Ticket 110).
// The synced row types and AccountSyncEntityKind are generated from the account sync contract
// (sync_contract.generated.rs, `npm run codegen`); this file keeps the local-only row types.
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use super::sync_contract::*;

pub trait StoredRow: Serialize + serde::de::DeserializeOwned {
    const TABLE: &'static str;
    const JSON_COLUMNS: &'static [&'static str];
    const BOOL_COLUMNS: &'static [&'static str];
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Profile {
    pub created_at: String,
    pub display_name: Option<String>,
    pub email: String,
    pub id: String,
    pub timezone: String,
    pub updated_at: String,
}
impl StoredRow for Profile {
    const TABLE: &'static str = "profiles";
    const JSON_COLUMNS: &'static [&'static str] = &[];
    const BOOL_COLUMNS: &'static [&'static str] = &[];
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct BehaviorArchiveNote {
    pub archived_at: String,
    pub id: String,
    pub note: Option<String>,
    pub updated_at: String,
}

impl Behavior {
    pub fn is_routine_parent(&self) -> bool {
        self.routine_schedule.as_ref().is_some_and(|schedule| schedule["kind"] == "parent")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct TravelSettings {
    pub arrival_buffer_minutes: Option<i64>,
    pub base_location_text: Option<String>,
    pub created_at: String,
    pub enabled: bool,
    pub habits_updated_at: Option<String>,
    pub leave_feedback: Value,
    pub mode: Option<String>,
    pub navigation_preference: Option<String>,
    pub onboarding_completed_at: Option<String>,
    pub place_modes: Value,
    pub preparation_minutes: Option<i64>,
    pub routing_consent_at: Option<String>,
    pub updated_at: String,
    pub user_id: String,
}
impl StoredRow for TravelSettings {
    const TABLE: &'static str = "travel_settings";
    const JSON_COLUMNS: &'static [&'static str] = &["leave_feedback", "place_modes"];
    const BOOL_COLUMNS: &'static [&'static str] = &["enabled"];
}

impl Occurrence {
    pub fn is_opportunity(&self) -> bool {
        self.origin == "opportunity"
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct NoteShortcutEvidence {
    pub occurrence_id: String,
    pub note_hash: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct NoteShortcut {
    pub key: String,
    pub text: Option<String>,
    pub status: String,
    pub source: String,
    pub evidence: Vec<NoteShortcutEvidence>,
    pub created_at: String,
    pub expires_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OccurrenceSyncState {
    pub created_at: String,
    pub last_successful_sync_at: Option<String>,
    pub last_sync_behavior_count: i64,
    pub last_sync_created_count: i64,
    pub last_sync_deleted_count: i64,
    pub last_sync_updated_count: i64,
    pub last_synced_local_date: Option<String>,
    pub stale: bool,
    pub stale_reason: Option<String>,
    pub state_version: i64,
    pub synced_through_local_date: Option<String>,
    pub timezone: String,
    pub updated_at: String,
    pub user_id: String,
}
impl StoredRow for OccurrenceSyncState {
    const TABLE: &'static str = "occurrence_sync_state";
    const JSON_COLUMNS: &'static [&'static str] = &[];
    const BOOL_COLUMNS: &'static [&'static str] = &["stale"];
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct NativeReminderState {
    pub user_id: String,
    pub id: String,
    pub occurrence_id: String,
    pub request_id: String,
    pub fire_at: String,
    pub title: String,
    pub body: String,
    pub status: String,
    pub error: Option<String>,
    pub verified_at: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}
impl StoredRow for NativeReminderState {
    const TABLE: &'static str = "native_reminder_state";
    const JSON_COLUMNS: &'static [&'static str] = &[];
    const BOOL_COLUMNS: &'static [&'static str] = &[];
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct NativeReminderCoverage {
    pub user_id: String,
    pub status: String,
    pub target_through: String,
    pub scheduled_through: String,
    pub first_unscheduled_at: Option<String>,
    pub expected_count: i64,
    pub scheduled_count: i64,
    pub missing_ids: Vec<String>,
    pub reason: Option<String>,
    pub verified_at: Option<String>,
    pub updated_at: String,
    pub dataset_revision: i64,
}
impl StoredRow for NativeReminderCoverage {
    const TABLE: &'static str = "native_reminder_coverage";
    const JSON_COLUMNS: &'static [&'static str] = &["missing_ids"];
    const BOOL_COLUMNS: &'static [&'static str] = &[];
}

