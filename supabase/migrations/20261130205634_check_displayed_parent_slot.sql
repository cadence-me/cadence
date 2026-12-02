begin;

-- A partially completed group may have only one change left to write. Check that
-- its locked Occurrence still belongs to the time the Timeline displayed.
do $$
declare
  definition text := pg_get_functiondef('public.apply_parent_slot_status_transition(uuid,jsonb)'::regprocedure);
  marker text := 'if effective_starts <> 1 then';
begin
  if cardinality(string_to_array(definition, marker)) <> 2 then
    raise exception 'Expected one effective start check on parent slot status changes.';
  end if;
  execute replace(definition, marker, $check$if effective_starts <> 1 or exists (
    select 1 from jsonb_array_elements(transitions) entry
    join public.occurrences occurrence on occurrence.user_id = current_user_id
      and occurrence.id = (entry.value ->> 'occurrence_id')::uuid
    where (entry.value ->> 'expected_slot_start')::timestamptz <> coalesce(occurrence.effective_start_at, occurrence.scheduled_for)
  ) then$check$);
end $$;
commit;
