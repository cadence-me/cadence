-- Ticket 405 (B21): resetting tracked time on one device syncs. A time session deletion
-- is an ordinary guarded write: the plan's compare-and-set already locked the row and
-- checked it is the one the device saw. No table, column, contract, snapshot shape or
-- function signature changes; every plan an account sync contract 8 to 13 writer sends
-- today is still accepted.
begin;

do $migration$
declare
  definition text := pg_get_functiondef('cadence_private.apply_account_sync_plan(jsonb)'::regprocedure);
  protected_marker text := $old$      if write_kind in (
        'behavior', 'import_run', 'imported_note', 'imported_intervention',
        'time_session'
      ) and write ->> 'operation' = 'delete' then
$old$;
begin
  if cardinality(string_to_array(definition, protected_marker)) <> 2 then
    raise exception 'Unexpected cadence_private.apply_account_sync_plan definition';
  end if;

  -- An Occurrence with tracked time still refuses deletion (the guard above reads the
  -- stored sessions), so this lets a session leave on its own and never takes data with it.
  definition := replace(definition, protected_marker, $patch$      if write_kind in (
        'behavior', 'import_run', 'imported_note', 'imported_intervention'
      ) and write ->> 'operation' = 'delete' then
$patch$);

  execute definition;
end $migration$;

commit;
