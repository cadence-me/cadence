-- Ticket 410 part B (docs/plans/2026-12-10-incremental-delta-sync.md §5.1;
-- docs/DESKTOP_DATA_MODEL.md, "Incremental account sync"). Local tables only: the account
-- sync contract does not change. No backfill: SQLite cannot compute the TypeScript row hash,
-- so the first round after this migration is a full round (hosted_cursor is NULL) and its
-- completion writes the baseline rows.

-- 1. account_sync_baselines is rebuilt (create, copy, drop, rename) because SQLite cannot drop
-- the NOT NULL of baseline_json. Every existing column and row is kept. No table references
-- account_sync_baselines, so this is not a TABLE_REBUILD_VERSIONS migration; a later rebuild
-- of it must join that list, because account_sync_baseline_rows references it from here on.
CREATE TABLE account_sync_baselines_rebuilt (
  local_profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  hosted_user_id TEXT NOT NULL UNIQUE,
  choice TEXT NOT NULL CHECK (choice IN ('import','ignore','hydrate')),
  idempotency_key TEXT NOT NULL UNIQUE,
  local_fingerprint TEXT NOT NULL CHECK (length(local_fingerprint) = 64),
  hosted_fingerprint TEXT NOT NULL CHECK (length(hosted_fingerprint) = 64),
  -- The baseline token: the full fingerprint after a full round, sha256(previous token ":"
  -- idempotency key) after a delta round.
  baseline_fingerprint TEXT NOT NULL CHECK (length(baseline_fingerprint) = 64),
  -- Kept until the first full round at contract 15 writes the baseline rows; NULL after it.
  baseline_json TEXT CHECK (baseline_json IS NULL OR json_valid(baseline_json)),
  backup_path TEXT,
  completed_at TEXT NOT NULL,
  hosted_epoch TEXT,
  hosted_cursor INTEGER CHECK (hosted_cursor IS NULL OR hosted_cursor >= 0),
  cursor_contract INTEGER CHECK (cursor_contract IS NULL OR cursor_contract >= 1),
  -- XOR of every baseline row's row_hash, 64 lowercase hex characters.
  baseline_digest TEXT CHECK (baseline_digest IS NULL
    OR (length(baseline_digest) = 64 AND baseline_digest NOT GLOB '*[^0-9a-f]*')),
  delta_rounds INTEGER NOT NULL DEFAULT 0 CHECK (delta_rounds >= 0),
  full_round_at TEXT,
  digest_checked_at TEXT,
  audit_checked_at TEXT,
  force_full INTEGER NOT NULL DEFAULT 0 CHECK (force_full IN (0,1)),
  -- A cursor is whole or absent.
  CHECK ((hosted_epoch IS NULL) = (hosted_cursor IS NULL)
    AND (hosted_cursor IS NULL) = (cursor_contract IS NULL))
) STRICT;
INSERT INTO account_sync_baselines_rebuilt (local_profile_id, hosted_user_id, choice,
  idempotency_key, local_fingerprint, hosted_fingerprint, baseline_fingerprint, baseline_json,
  backup_path, completed_at)
SELECT local_profile_id, hosted_user_id, choice, idempotency_key, local_fingerprint,
  hosted_fingerprint, baseline_fingerprint, baseline_json, backup_path, completed_at
FROM account_sync_baselines;
DROP TABLE account_sync_baselines;
ALTER TABLE account_sync_baselines_rebuilt RENAME TO account_sync_baselines;

-- 2. The baseline as rows: hosted's projected snapshot at the cursor, one row per entity.
-- row_hash is accountSyncRowHash, computed by TypeScript; the store never hashes.
CREATE TABLE account_sync_baseline_rows (
  local_profile_id TEXT NOT NULL REFERENCES account_sync_baselines(local_profile_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (length(kind) > 0),
  entity_id TEXT NOT NULL CHECK (length(entity_id) > 0),
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  row_hash TEXT NOT NULL CHECK (length(row_hash) = 64 AND row_hash NOT GLOB '*[^0-9a-f]*'),
  PRIMARY KEY (local_profile_id, kind, entity_id)
) STRICT, WITHOUT ROWID;
-- One partial expression index per field of ACCOUNT_SYNC_LOOKUP_FIELDS (the working-set
-- match lookups, design §4.5).

CREATE INDEX account_sync_baseline_rows_behavior_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.behavior_id'))
  WHERE json_extract(value_json, '$.behavior_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_category_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.category_id'))
  WHERE json_extract(value_json, '$.category_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_current_configuration_event_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.current_configuration_event_id'))
  WHERE json_extract(value_json, '$.current_configuration_event_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_parent_behavior_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.parent_behavior_id'))
  WHERE json_extract(value_json, '$.parent_behavior_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_behavior_schedule_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.behavior_schedule_id'))
  WHERE json_extract(value_json, '$.behavior_schedule_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_behavior_schedule_slot_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.behavior_schedule_slot_id'))
  WHERE json_extract(value_json, '$.behavior_schedule_slot_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_behavior_configuration_event_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.behavior_configuration_event_id'))
  WHERE json_extract(value_json, '$.behavior_configuration_event_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_occurrence_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.occurrence_id'))
  WHERE json_extract(value_json, '$.occurrence_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_revises_event_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.revises_event_id'))
  WHERE json_extract(value_json, '$.revises_event_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_import_run_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.import_run_id'))
  WHERE json_extract(value_json, '$.import_run_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_accepted_preview_run_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.accepted_preview_run_id'))
  WHERE json_extract(value_json, '$.accepted_preview_run_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_imported_intervention_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.imported_intervention_id'))
  WHERE json_extract(value_json, '$.imported_intervention_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_local_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.local_id'))
  WHERE json_extract(value_json, '$.local_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_target_local_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.target_local_id'))
  WHERE json_extract(value_json, '$.target_local_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_revises_move_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.revises_move_id'))
  WHERE json_extract(value_json, '$.revises_move_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_chain_root_id ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.chain_root_id'))
  WHERE json_extract(value_json, '$.chain_root_id') IS NOT NULL;
CREATE INDEX account_sync_baseline_rows_local_date ON account_sync_baseline_rows (local_profile_id, kind, json_extract(value_json, '$.local_date'))
  WHERE json_extract(value_json, '$.local_date') IS NOT NULL;

-- The same lookups on the local tables: (user_id, field), the shape the planner picks without
-- statistics. An index that only starts with the field (a partial or UNIQUE one) loses to
-- the user_id prefix of another index, so those fields get one too.
CREATE INDEX behaviors_sync_lookup_category_id ON behaviors (user_id, category_id);
CREATE INDEX behaviors_sync_lookup_current_configuration_event_id ON behaviors (user_id, current_configuration_event_id);
CREATE INDEX behavior_schedule_slots_sync_lookup_behavior_schedule_id ON behavior_schedule_slots (user_id, behavior_schedule_id);
CREATE INDEX occurrences_sync_lookup_behavior_id ON occurrences (user_id, behavior_id);
CREATE INDEX occurrences_sync_lookup_behavior_configuration_event_id ON occurrences (user_id, behavior_configuration_event_id);
CREATE INDEX occurrences_sync_lookup_behavior_schedule_slot_id ON occurrences (user_id, behavior_schedule_slot_id);
CREATE INDEX occurrence_status_events_sync_lookup_behavior_id ON occurrence_status_events (user_id, behavior_id);
CREATE INDEX occurrence_status_events_sync_lookup_revises_event_id ON occurrence_status_events (user_id, revises_event_id);
CREATE INDEX occurrence_time_sessions_sync_lookup_behavior_id ON occurrence_time_sessions (user_id, behavior_id);
CREATE INDEX occurrence_time_sessions_sync_lookup_occurrence_id ON occurrence_time_sessions (user_id, occurrence_id);
CREATE INDEX behaviorlog_import_runs_sync_lookup_accepted_preview_run_id ON behaviorlog_import_runs (user_id, accepted_preview_run_id);
CREATE INDEX behaviorlog_import_record_mappings_sync_lookup_import_run_id ON behaviorlog_import_record_mappings (user_id, import_run_id);
CREATE INDEX behaviorlog_import_record_mappings_sync_lookup_local_id ON behaviorlog_import_record_mappings (user_id, local_id);
CREATE INDEX imported_notes_sync_lookup_import_run_id ON imported_notes (user_id, import_run_id);
CREATE INDEX imported_notes_sync_lookup_target_local_id ON imported_notes (user_id, target_local_id);
CREATE INDEX imported_interventions_sync_lookup_import_run_id ON imported_interventions (user_id, import_run_id);
CREATE INDEX imported_interventions_sync_lookup_behavior_id ON imported_interventions (user_id, behavior_id);
CREATE INDEX imported_interventions_sync_lookup_occurrence_id ON imported_interventions (user_id, occurrence_id);
CREATE INDEX reminder_deliveries_sync_lookup_occurrence_id ON reminder_deliveries (user_id, occurrence_id);
CREATE INDEX reminder_deliveries_sync_lookup_import_run_id ON reminder_deliveries (user_id, import_run_id);
CREATE INDEX reminder_deliveries_sync_lookup_imported_intervention_id ON reminder_deliveries (user_id, imported_intervention_id);
CREATE INDEX note_shortcut_states_sync_lookup_behavior_id ON note_shortcut_states (user_id, behavior_id);
CREATE INDEX occurrence_source_matches_sync_lookup_behavior_id ON occurrence_source_matches (user_id, behavior_id);
CREATE INDEX occurrence_moves_sync_lookup_behavior_id ON occurrence_moves (user_id, behavior_id);
CREATE INDEX occurrence_moves_sync_lookup_revises_move_id ON occurrence_moves (user_id, revises_move_id);
CREATE INDEX occurrence_moves_sync_lookup_chain_root_id ON occurrence_moves (user_id, chain_root_id);

-- 3. The entity-level change log. Every write to a table behind a synced kind appends that
-- kind's key while the store is linked: an account link, a baseline or a first-link attempt
-- exists. Updates log whatever changed; a no-op update only adds a seed. Sync applies and
-- local triggers (0032, 0033) log like any other write. The store deletes the whole log at
-- start when it has no baseline and no first-link attempt (local-only mode).
CREATE TABLE sync_local_changes (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (length(kind) > 0),
  entity_id TEXT NOT NULL CHECK (length(entity_id) > 0)
) STRICT;
CREATE INDEX sync_local_changes_key ON sync_local_changes (kind, entity_id);

-- profiles: ('profile', 'profile')
CREATE TRIGGER profiles_sync_log_insert AFTER INSERT ON profiles
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('profile', 'profile');
END;
CREATE TRIGGER profiles_sync_log_update AFTER UPDATE ON profiles
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('profile', 'profile');
END;
CREATE TRIGGER profiles_sync_log_delete AFTER DELETE ON profiles
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('profile', 'profile');
END;
-- travel_settings: ('profile', 'profile')
CREATE TRIGGER travel_settings_sync_log_insert AFTER INSERT ON travel_settings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('profile', 'profile');
END;
CREATE TRIGGER travel_settings_sync_log_update AFTER UPDATE ON travel_settings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('profile', 'profile');
END;
CREATE TRIGGER travel_settings_sync_log_delete AFTER DELETE ON travel_settings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('profile', 'profile');
END;
-- categories: ('category', id)
CREATE TRIGGER categories_sync_log_insert AFTER INSERT ON categories
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('category', NEW.id);
END;
CREATE TRIGGER categories_sync_log_update AFTER UPDATE ON categories
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('category', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'category', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER categories_sync_log_delete AFTER DELETE ON categories
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('category', OLD.id);
END;
-- behaviors: ('behavior', id)
CREATE TRIGGER behaviors_sync_log_insert AFTER INSERT ON behaviors
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('behavior', NEW.id);
END;
CREATE TRIGGER behaviors_sync_log_update AFTER UPDATE ON behaviors
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('behavior', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'behavior', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behaviors_sync_log_delete AFTER DELETE ON behaviors
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('behavior', OLD.id);
END;
-- behavior_schedules: ('schedule', id)
CREATE TRIGGER behavior_schedules_sync_log_insert AFTER INSERT ON behavior_schedules
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('schedule', NEW.id);
END;
CREATE TRIGGER behavior_schedules_sync_log_update AFTER UPDATE ON behavior_schedules
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('schedule', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'schedule', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behavior_schedules_sync_log_delete AFTER DELETE ON behavior_schedules
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('schedule', OLD.id);
END;
-- behavior_schedule_slots: ('schedule_slot', id)
CREATE TRIGGER behavior_schedule_slots_sync_log_insert AFTER INSERT ON behavior_schedule_slots
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('schedule_slot', NEW.id);
END;
CREATE TRIGGER behavior_schedule_slots_sync_log_update AFTER UPDATE ON behavior_schedule_slots
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('schedule_slot', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'schedule_slot', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behavior_schedule_slots_sync_log_delete AFTER DELETE ON behavior_schedule_slots
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('schedule_slot', OLD.id);
END;
-- behavior_definition_events: ('definition_event', id)
CREATE TRIGGER behavior_definition_events_sync_log_insert AFTER INSERT ON behavior_definition_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('definition_event', NEW.id);
END;
CREATE TRIGGER behavior_definition_events_sync_log_update AFTER UPDATE ON behavior_definition_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('definition_event', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'definition_event', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behavior_definition_events_sync_log_delete AFTER DELETE ON behavior_definition_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('definition_event', OLD.id);
END;
-- behavior_configuration_events: ('configuration_event', id)
CREATE TRIGGER behavior_configuration_events_sync_log_insert AFTER INSERT ON behavior_configuration_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('configuration_event', NEW.id);
END;
CREATE TRIGGER behavior_configuration_events_sync_log_update AFTER UPDATE ON behavior_configuration_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('configuration_event', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'configuration_event', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behavior_configuration_events_sync_log_delete AFTER DELETE ON behavior_configuration_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('configuration_event', OLD.id);
END;
-- occurrences: ('occurrence', id)
CREATE TRIGGER occurrences_sync_log_insert AFTER INSERT ON occurrences
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence', NEW.id);
END;
CREATE TRIGGER occurrences_sync_log_update AFTER UPDATE ON occurrences
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'occurrence', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER occurrences_sync_log_delete AFTER DELETE ON occurrences
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence', OLD.id);
END;
-- occurrence_status_events: ('status_event', id)
CREATE TRIGGER occurrence_status_events_sync_log_insert AFTER INSERT ON occurrence_status_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('status_event', NEW.id);
END;
CREATE TRIGGER occurrence_status_events_sync_log_update AFTER UPDATE ON occurrence_status_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('status_event', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'status_event', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER occurrence_status_events_sync_log_delete AFTER DELETE ON occurrence_status_events
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('status_event', OLD.id);
END;
-- occurrence_time_sessions: ('time_session', id)
CREATE TRIGGER occurrence_time_sessions_sync_log_insert AFTER INSERT ON occurrence_time_sessions
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('time_session', NEW.id);
END;
CREATE TRIGGER occurrence_time_sessions_sync_log_update AFTER UPDATE ON occurrence_time_sessions
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('time_session', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'time_session', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER occurrence_time_sessions_sync_log_delete AFTER DELETE ON occurrence_time_sessions
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('time_session', OLD.id);
END;
-- behaviorlog_import_runs: ('import_run', id)
CREATE TRIGGER behaviorlog_import_runs_sync_log_insert AFTER INSERT ON behaviorlog_import_runs
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('import_run', NEW.id);
END;
CREATE TRIGGER behaviorlog_import_runs_sync_log_update AFTER UPDATE ON behaviorlog_import_runs
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('import_run', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'import_run', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behaviorlog_import_runs_sync_log_delete AFTER DELETE ON behaviorlog_import_runs
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('import_run', OLD.id);
END;
-- behaviorlog_import_record_mappings: ('mapping', id)
CREATE TRIGGER behaviorlog_import_record_mappings_sync_log_insert AFTER INSERT ON behaviorlog_import_record_mappings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('mapping', NEW.id);
END;
CREATE TRIGGER behaviorlog_import_record_mappings_sync_log_update AFTER UPDATE ON behaviorlog_import_record_mappings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('mapping', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'mapping', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behaviorlog_import_record_mappings_sync_log_delete AFTER DELETE ON behaviorlog_import_record_mappings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('mapping', OLD.id);
END;
-- imported_notes: ('imported_note', id)
CREATE TRIGGER imported_notes_sync_log_insert AFTER INSERT ON imported_notes
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('imported_note', NEW.id);
END;
CREATE TRIGGER imported_notes_sync_log_update AFTER UPDATE ON imported_notes
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('imported_note', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'imported_note', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER imported_notes_sync_log_delete AFTER DELETE ON imported_notes
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('imported_note', OLD.id);
END;
-- imported_interventions: ('imported_intervention', id)
CREATE TRIGGER imported_interventions_sync_log_insert AFTER INSERT ON imported_interventions
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('imported_intervention', NEW.id);
END;
CREATE TRIGGER imported_interventions_sync_log_update AFTER UPDATE ON imported_interventions
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('imported_intervention', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'imported_intervention', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER imported_interventions_sync_log_delete AFTER DELETE ON imported_interventions
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('imported_intervention', OLD.id);
END;
-- reminder_deliveries: ('reminder_delivery', id)
CREATE TRIGGER reminder_deliveries_sync_log_insert AFTER INSERT ON reminder_deliveries
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('reminder_delivery', NEW.id);
END;
CREATE TRIGGER reminder_deliveries_sync_log_update AFTER UPDATE ON reminder_deliveries
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('reminder_delivery', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'reminder_delivery', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER reminder_deliveries_sync_log_delete AFTER DELETE ON reminder_deliveries
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('reminder_delivery', OLD.id);
END;
-- note_shortcut_states: ('note_shortcut_state', id)
CREATE TRIGGER note_shortcut_states_sync_log_insert AFTER INSERT ON note_shortcut_states
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('note_shortcut_state', NEW.id);
END;
CREATE TRIGGER note_shortcut_states_sync_log_update AFTER UPDATE ON note_shortcut_states
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('note_shortcut_state', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'note_shortcut_state', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER note_shortcut_states_sync_log_delete AFTER DELETE ON note_shortcut_states
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('note_shortcut_state', OLD.id);
END;
-- place_label_settings: ('place_label_settings', id)
CREATE TRIGGER place_label_settings_sync_log_insert AFTER INSERT ON place_label_settings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('place_label_settings', NEW.id);
END;
CREATE TRIGGER place_label_settings_sync_log_update AFTER UPDATE ON place_label_settings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('place_label_settings', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'place_label_settings', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER place_label_settings_sync_log_delete AFTER DELETE ON place_label_settings
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('place_label_settings', OLD.id);
END;
-- place_markers: ('place_marker', id)
CREATE TRIGGER place_markers_sync_log_insert AFTER INSERT ON place_markers
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('place_marker', NEW.id);
END;
CREATE TRIGGER place_markers_sync_log_update AFTER UPDATE ON place_markers
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('place_marker', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'place_marker', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER place_markers_sync_log_delete AFTER DELETE ON place_markers
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('place_marker', OLD.id);
END;
-- completion_place_labels: ('completion_place_label', id)
CREATE TRIGGER completion_place_labels_sync_log_insert AFTER INSERT ON completion_place_labels
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('completion_place_label', NEW.id);
END;
CREATE TRIGGER completion_place_labels_sync_log_update AFTER UPDATE ON completion_place_labels
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('completion_place_label', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'completion_place_label', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER completion_place_labels_sync_log_delete AFTER DELETE ON completion_place_labels
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('completion_place_label', OLD.id);
END;
-- where_suggestion_dismissals: ('where_suggestion_dismissal', id)
CREATE TRIGGER where_suggestion_dismissals_sync_log_insert AFTER INSERT ON where_suggestion_dismissals
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('where_suggestion_dismissal', NEW.id);
END;
CREATE TRIGGER where_suggestion_dismissals_sync_log_update AFTER UPDATE ON where_suggestion_dismissals
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('where_suggestion_dismissal', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'where_suggestion_dismissal', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER where_suggestion_dismissals_sync_log_delete AFTER DELETE ON where_suggestion_dismissals
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('where_suggestion_dismissal', OLD.id);
END;
-- day_notes: ('day_note', id)
CREATE TRIGGER day_notes_sync_log_insert AFTER INSERT ON day_notes
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('day_note', NEW.id);
END;
CREATE TRIGGER day_notes_sync_log_update AFTER UPDATE ON day_notes
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('day_note', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'day_note', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER day_notes_sync_log_delete AFTER DELETE ON day_notes
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('day_note', OLD.id);
END;
-- periods: ('period', id)
CREATE TRIGGER periods_sync_log_insert AFTER INSERT ON periods
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('period', NEW.id);
END;
CREATE TRIGGER periods_sync_log_update AFTER UPDATE ON periods
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('period', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'period', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER periods_sync_log_delete AFTER DELETE ON periods
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('period', OLD.id);
END;
-- behavior_source_links: ('behavior_source_link', id)
CREATE TRIGGER behavior_source_links_sync_log_insert AFTER INSERT ON behavior_source_links
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('behavior_source_link', NEW.id);
END;
CREATE TRIGGER behavior_source_links_sync_log_update AFTER UPDATE ON behavior_source_links
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('behavior_source_link', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'behavior_source_link', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER behavior_source_links_sync_log_delete AFTER DELETE ON behavior_source_links
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('behavior_source_link', OLD.id);
END;
-- occurrence_source_matches: ('occurrence_source_match', id)
CREATE TRIGGER occurrence_source_matches_sync_log_insert AFTER INSERT ON occurrence_source_matches
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence_source_match', NEW.id);
END;
CREATE TRIGGER occurrence_source_matches_sync_log_update AFTER UPDATE ON occurrence_source_matches
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence_source_match', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'occurrence_source_match', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER occurrence_source_matches_sync_log_delete AFTER DELETE ON occurrence_source_matches
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence_source_match', OLD.id);
END;
-- occurrence_moves: ('occurrence_move', id)
CREATE TRIGGER occurrence_moves_sync_log_insert AFTER INSERT ON occurrence_moves
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence_move', NEW.id);
END;
CREATE TRIGGER occurrence_moves_sync_log_update AFTER UPDATE ON occurrence_moves
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence_move', NEW.id);
  INSERT INTO sync_local_changes (kind, entity_id) SELECT 'occurrence_move', OLD.id WHERE OLD.id IS NOT NEW.id;
END;
CREATE TRIGGER occurrence_moves_sync_log_delete AFTER DELETE ON occurrence_moves
  WHEN EXISTS (SELECT 1 FROM account_link_metadata)
    OR EXISTS (SELECT 1 FROM account_sync_baselines)
    OR EXISTS (SELECT 1 FROM account_first_link_attempts)
BEGIN
  INSERT INTO sync_local_changes (kind, entity_id) VALUES ('occurrence_move', OLD.id);
END;
