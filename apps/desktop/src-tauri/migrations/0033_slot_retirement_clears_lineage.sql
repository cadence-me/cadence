-- Ticket 403 (B3). Postgres clears an Occurrence's captured configuration lineage on any
-- update that names a schedule-snapshot column (docs/DATA_MODEL.md), including the
-- ON DELETE SET NULL that retires its time entry. SQLite's SET NULL kept the lineage, so a
-- linked Mac that removed a time with past Occurrences sent rows the account rewrote and
-- every sync failed with "differs from the accepted merge". Clear it here too, in every
-- path that deletes a time entry (the editor, account sync and restore).
-- Existing rows are not rewritten: a null time entry alone does not show a retirement.
CREATE TRIGGER behavior_schedule_slots_clear_occurrence_lineage
BEFORE DELETE ON behavior_schedule_slots
BEGIN
  UPDATE occurrences SET behavior_configuration_event_id = NULL
  WHERE user_id = OLD.user_id AND behavior_schedule_slot_id = OLD.id
    AND behavior_configuration_event_id IS NOT NULL;
END;
