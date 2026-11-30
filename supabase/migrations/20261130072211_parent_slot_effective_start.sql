begin;

create or replace function public.apply_parent_slot_status_transition(target_parent_behavior_id uuid, transitions jsonb)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  item jsonb;
  local_days integer;
  effective_starts integer;
  results jsonb := '[]'::jsonb;
begin
  if current_user_id is null then
    raise exception 'Occurrence status changes require an authenticated user.' using errcode = '42501';
  end if;
  if transitions is null or jsonb_typeof(transitions) <> 'array' or jsonb_array_length(transitions) = 0 then
    raise exception 'A parent slot change needs at least one sub-behavior Occurrence.' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.behaviors parent
    where parent.user_id = current_user_id and parent.id = target_parent_behavior_id
      and parent.parent_behavior_id is null
  ) then
    raise exception 'Parent Behavior not found.' using errcode = 'P0002';
  end if;
  if (select count(distinct value ->> 'occurrence_id') from jsonb_array_elements(transitions)) <> jsonb_array_length(transitions) then
    raise exception 'Each sub-behavior Occurrence may appear once.' using errcode = '22023';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(transitions) entry
    left join public.occurrences occurrence
      on occurrence.user_id = current_user_id and occurrence.id = nullif(entry.value ->> 'occurrence_id', '')::uuid
    left join public.behaviors child
      on child.user_id = current_user_id and child.id = occurrence.behavior_id
    where child.parent_behavior_id is distinct from target_parent_behavior_id
  ) then
    raise exception 'Every Occurrence must belong to a sub-behavior of this parent.' using errcode = '22023';
  end if;
  -- Lock in a stable order so neither a concurrent move nor another mark can
  -- change the slot after validation and before the per-step status writes.
  select count(distinct locked.local_date), count(distinct locked.effective_start)
    into local_days, effective_starts
  from (
    select occurrence.local_date, coalesce(occurrence.effective_start_at, occurrence.scheduled_for) as effective_start
    from jsonb_array_elements(transitions) entry
    join public.occurrences occurrence
      on occurrence.user_id = current_user_id and occurrence.id = (entry.value ->> 'occurrence_id')::uuid
    order by occurrence.id
    for update of occurrence
  ) locked;
  if local_days <> 1 then
    raise exception 'A parent slot covers one local day.' using errcode = '22023';
  end if;
  if effective_starts <> 1 then
    raise exception 'A parent slot covers one effective start.' using errcode = '22023';
  end if;

  for item in select value from jsonb_array_elements(transitions) loop
    results := results || jsonb_build_array(public.apply_occurrence_status_transition(
      (item ->> 'occurrence_id')::uuid,
      item ->> 'expected_status',
      nullif(item ->> 'expected_latest_event_id', '')::uuid,
      item ->> 'planned_status',
      nullif(item ->> 'planned_completed_at', '')::timestamptz,
      nullif(item ->> 'planned_status_marked_at', '')::timestamptz,
      nullif(item ->> 'planned_event_semantics', ''),
      nullif(item ->> 'planned_event_recorded_at', '')::timestamptz,
      nullif(item ->> 'planned_event_effective_at', '')::timestamptz,
      nullif(item ->> 'planned_event_source_capture_method', ''),
      nullif(item ->> 'planned_event_source_confidence', ''),
      (item ->> 'planned_cancel_pending_reminders')::boolean
    ));
  end loop;
  return jsonb_build_object('parent_behavior_id', target_parent_behavior_id, 'results', results);
end;
$$;

commit;
