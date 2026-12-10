-- Ticket 405 (B21): resetting tracked time on one device syncs. A time session deletion
-- is an ordinary guarded write: the plan's compare-and-set already locked the row and
-- checked it is the one the device saw. No table, column, snapshot shape or function
-- signature changes.
--
-- A pending reminder nothing claimed, sent or imported is a plan the account regenerates
-- under a new id at the same Occurrence, channel and send time. When one store regenerated
-- it, the other store's unchanged old row must leave on its own: keeping it breaks
-- reminder_deliveries' unique key and refusing its delete stops every sync. Any other
-- reminder still leaves only with its Occurrence.
--
-- Breaking (docs/DESKTOP_DATA_MODEL.md, "Sync contract"): account sync contract 14. A
-- reviewed answer may leave both branches of one Occurrence's status history (B10), which
-- a contract 13 reader refuses, and a contract 13 writer writes a reset time session back.
-- The row rule raises the current contract to 14 (it hides nothing from any reader), and
-- the minimum writer contract becomes 14: older Mac builds show "Update Cadence". The Mac
-- release with contract 14 must be available before this migration reaches the account.
begin;

do $migration$
declare
  definition text := pg_get_functiondef('cadence_private.apply_account_sync_plan(jsonb)'::regprocedure);
  reminder_marker text := $old$              and occurrence_write ->> 'id' = write #>> '{expected,occurrence_id}'
              and occurrence_write ->> 'operation' = 'delete'
          )
        then
          raise exception 'A reminder can be deleted only with its Occurrence.' using errcode = 'P0001';
$old$;
  protected_marker text := $old$      if write_kind in (
        'behavior', 'import_run', 'imported_note', 'imported_intervention',
        'time_session'
      ) and write ->> 'operation' = 'delete' then
$old$;
begin
  if cardinality(string_to_array(definition, protected_marker)) <> 2 then
    raise exception 'Unexpected cadence_private.apply_account_sync_plan definition';
  end if;

  if cardinality(string_to_array(definition, reminder_marker)) <> 2 then
    raise exception 'Unexpected cadence_private.apply_account_sync_plan reminder guard';
  end if;
  definition := replace(definition, reminder_marker, $patch$              and occurrence_write ->> 'id' = write #>> '{expected,occurrence_id}'
              and occurrence_write ->> 'operation' = 'delete'
          )
          and not (
            write #>> '{expected,status}' = 'pending'
            and write #>> '{expected,sent_at}' is null
            and write #>> '{expected,processing_started_at}' is null
            and write #>> '{expected,import_run_id}' is null
            and write #>> '{expected,imported_intervention_id}' is null
          )
        then
          raise exception 'A reminder can be deleted only with its Occurrence.' using errcode = 'P0001';
$patch$);

  -- An Occurrence with tracked time still refuses deletion (the guard above reads the
  -- stored sessions), so this lets a session leave on its own and never takes data with it.
  definition := replace(definition, protected_marker, $patch$      if write_kind in (
        'behavior', 'import_run', 'imported_note', 'imported_intervention'
      ) and write ->> 'operation' = 'delete' then
$patch$);

  execute definition;
end $migration$;

insert into cadence_private.account_sync_contract_row_rules (contract, kind, rule)
values (14, 'status_event', 'branched_history');

-- Contract 13 writers cannot read branched status history or keep a time session deletion.
create or replace function cadence_private.account_sync_min_writer_contract()
returns integer
language sql
immutable
set search_path = ''
as $$ select 14 $$;

commit;
