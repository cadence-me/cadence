-- Ticket 414, the Rust follow-up of Ticket 408 (docs/DESKTOP_DATA_MODEL.md, "Local runtime
-- and sync journal"). Two local tables that never synchronize: the account sync contract
-- does not change. Pure additions; no existing row is read or rewritten.

-- The two-commit sync journal: one entry per profile, written before the hosted apply
-- (`auth_write_sync_journal`) and deleted in the transaction that records the result
-- (`auth_complete_account_sync`), by `auth_clear_sync_journal`, and on Disconnect.
CREATE TABLE account_sync_journal (
    local_profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
    hosted_user_id TEXT NOT NULL,
    idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) = 64),
    merged_fingerprint TEXT NOT NULL,
    baseline_fingerprint TEXT NOT NULL,
    entry_json TEXT NOT NULL CHECK (json_valid(entry_json)),
    created_at TEXT NOT NULL
) STRICT;

-- Occurrence commands replayed by id across a restart (IOS-190c): the runtime's own
-- OccurrenceCommandRecord. The first record of an id wins.
CREATE TABLE occurrence_command_ledger (
    local_profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
    command_id TEXT NOT NULL,
    operation TEXT NOT NULL CHECK (operation IN ('occurrence_status', 'parent_slot_status',
        'occurrence_done_at', 'occurrence_not_done_reason', 'occurrence_note',
        'time_session_start', 'time_session_stop')),
    request_fingerprint TEXT NOT NULL CHECK (length(request_fingerprint) = 64),
    outcome_json TEXT NOT NULL CHECK (json_valid(outcome_json)),
    created_at TEXT NOT NULL,
    PRIMARY KEY (local_profile_id, command_id)
) STRICT;
