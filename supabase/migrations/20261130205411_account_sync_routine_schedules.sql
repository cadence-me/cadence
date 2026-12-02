-- Contract 13 carries the parent's named slots and each child's selection. The
-- existing contract registry projects the field away and restores it on legacy writes.
begin;

insert into cadence_private.account_sync_contract_additions(contract,kind,field,default_value)
values (13,'behavior','routine_schedule','null');

-- An old Mac treats an empty parent as an ordinary scheduled Behavior, mirrors all
-- shared times, and cannot decode an explicit routine_schedule history change.
-- Its ordinary accounts and pre-existing full-follow routines remain compatible.
do $migration$
declare
  definition text := pg_get_functiondef('cadence_private.project_account_sync_snapshot(jsonb,integer)'::regprocedure);
  marker text := '  hidden_guesses := cadence_private.account_sync_hidden_guess_dismissals(snapshot, target_contract);';
begin
  if cardinality(string_to_array(definition,marker)) <> 2 then raise exception 'Unexpected account sync projection'; end if;
  execute replace(definition,marker,$patch$  if target_contract < 13 and exists (
    with behaviors as materialized (
      select payload->'value' as b from jsonb_array_elements(snapshot->'entities') payload
      where payload->>'kind' = 'behavior'
    ), active_parents as (
      select distinct b->>'parent_behavior_id' as id from behaviors
      where b->>'parent_behavior_id' is not null and b->'active' = 'true'::jsonb and b->>'archived_at' is null
    )
    select 1 from behaviors left join active_parents p on p.id = b->>'id'
    where b#>>'{routine_schedule,kind}' = 'follow' or
      (b#>>'{routine_schedule,kind}' = 'parent' and (b->>'scheduled_time' is null or p.id is null))
    union all
    select 1 from jsonb_array_elements(snapshot->'entities') e where e->>'kind'='configuration_event'
      and e#>'{value,changed_fields}' ? 'routine_schedule'
  ) then
    raise exception 'Update Cadence before synchronizing routine schedules.' using errcode='22023';
  end if;
$patch$ || marker);
end $migration$;

-- Contract 13 may clear the metadata explicitly, never accidentally by omission.
do $migration$
declare
  definition text := pg_get_functiondef('cadence_private.apply_account_sync_plan(jsonb)'::regprocedure);
  marker text := $old$    if write_kind = 'behavior' and v_contract >= 10 and not ((write -> 'value') ? 'alongside') then$old$;
  compare_marker text := $old$        if (stored_value - array['title','description','updated_at','sub_behavior_sort_order'])
            is distinct from ((write -> 'value') - array['title','description','updated_at','sub_behavior_sort_order'])$old$;
begin
  if cardinality(string_to_array(definition,marker)) <> 2 or cardinality(string_to_array(definition,compare_marker)) <> 2 then
    raise exception 'Unexpected account sync Behavior checks';
  end if;
  definition := replace(definition,marker,$patch$    if write_kind = 'behavior' and v_contract >= 13 and not ((write -> 'value') ? 'routine_schedule') then
      raise exception 'Update Cadence before synchronizing Behavior changes.' using errcode='22023';
    end if;
$patch$ || marker);
  -- Attaching the first child promotes a parent as part of the child's write.
  -- Both stores derive the same metadata without rewriting the parent's history.
  execute replace(definition,compare_marker,compare_marker || $patch$
          and not (stored_value->>'routine_schedule' is null
            and (stored_value - array['title','description','updated_at','sub_behavior_sort_order','routine_schedule'])
                = ((write->'value') - array['title','description','updated_at','sub_behavior_sort_order','routine_schedule'])
            and exists (select from public.behaviors p where p.user_id=current_user_id and p.id::text=write->>'id'
              and write#>'{value,routine_schedule}'=cadence_private.default_parent_schedule(p))
            and exists (select from jsonb_array_elements(sync_payload#>'{plan,writes}') c
              where c->>'kind'='behavior' and c->>'operation'='upsert' and c#>>'{value,parent_behavior_id}'=write->>'id'))
$patch$);
end $migration$;
commit;
