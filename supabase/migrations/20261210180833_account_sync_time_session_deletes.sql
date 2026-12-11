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
-- A build below the floor can never complete a sync round (each round ends in the apply,
-- which refuses it), so its read is refused with the same message: it shows "Update
-- Cadence" instead of failing on rows it cannot read (branched status history). That also
-- refuses a first link answered with "ignore", which needed only the read: every later
-- sync of that build would fail.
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
  history_marker text := $old$        if (stored_value - array['title','description','updated_at','sub_behavior_sort_order'])
            is distinct from ((write -> 'value') - array['title','description','updated_at','sub_behavior_sort_order'])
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

  if cardinality(string_to_array(definition, history_marker)) <> 2 then
    raise exception 'Unexpected cadence_private.apply_account_sync_plan configuration history check';
  end if;
  definition := replace(definition, history_marker, $patch$        if (stored_value - array['title','description','updated_at','sub_behavior_sort_order',
              'default_duration_minutes','archive_notes','auto_archived_at'])
            is distinct from ((write -> 'value') - array['title','description','updated_at','sub_behavior_sort_order',
              'default_duration_minutes','archive_notes','auto_archived_at'])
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

-- Reads below the writer floor are refused like writes. A contract above the current one
-- or a null contract still fails in the projection ("not supported").
create function cadence_private.account_sync_readable_contract(contract integer)
returns integer
language plpgsql
stable
set search_path = ''
as $$
begin
  if contract is not null and contract >= 1 and contract < cadence_private.account_sync_min_writer_contract() then
    raise exception 'Update Cadence before synchronizing account data.' using errcode = '22023';
  end if;
  return contract;
end;
$$;
revoke all on function cadence_private.account_sync_readable_contract(integer) from public, anon, service_role;
grant execute on function cadence_private.account_sync_readable_contract(integer) to authenticated;

do $reads$
declare
  read_by_contract text := pg_get_functiondef('public.read_account_sync_snapshot(integer)'::regprocedure);
  read_legacy text := pg_get_functiondef('public.read_account_sync_snapshot()'::regprocedure);
  contract_marker text := $old$cadence_private.account_sync_snapshot(), contract)$old$;
  legacy_marker text := $old$cadence_private.account_sync_snapshot(), 1)$old$;
begin
  if cardinality(string_to_array(read_by_contract, contract_marker)) <> 2
    or cardinality(string_to_array(read_legacy, legacy_marker)) <> 2 then
    raise exception 'Unexpected public.read_account_sync_snapshot definition';
  end if;
  execute replace(read_by_contract, contract_marker,
    $new$cadence_private.account_sync_snapshot(), cadence_private.account_sync_readable_contract(contract))$new$);
  execute replace(read_legacy, legacy_marker,
    $new$cadence_private.account_sync_snapshot(), cadence_private.account_sync_readable_contract(1))$new$);
end $reads$;

commit;
