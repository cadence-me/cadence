begin;

-- A pre-13 Mac uses the child's creation date even when the child follows a
-- different interval phase. It also ignores an explicit phase after detach.
do $migration$
declare
  definition text := pg_get_functiondef('cadence_private.project_account_sync_snapshot(jsonb,integer)'::regprocedure);
  marker text := '  hidden_guesses := cadence_private.account_sync_hidden_guess_dismissals(snapshot, target_contract);';
begin
  if cardinality(string_to_array(definition, marker)) <> 2 then raise exception 'Unexpected account sync projection'; end if;
  execute replace(definition, marker, $patch$  if target_contract < 13 and exists (
    with rows as materialized (
      select e->>'kind' as kind, e->>'id' as id, e->'value' as value
      from jsonb_array_elements(snapshot->'entities') e where e->>'kind' in ('behavior','schedule')
    ), intervals as (
      select case when kind='behavior' then id else value->>'behavior_id' end as owner
      from rows where coalesce(value#>'{recurrence_rule,intervalDays}',value#>'{recurrence_rule,interval}') > '1'::jsonb
    )
    select 1 from rows where value->'recurrence_rule' ? 'anchorDate'
    union all
    select 1 from rows child join rows parent on parent.kind='behavior' and parent.id=child.value->>'parent_behavior_id'
    where child.kind='behavior' and child.value->'inherit_parent_schedule'='true'::jsonb
      and exists (select from intervals where owner=child.id)
      and ((parent.value->>'created_at')::timestamptz at time zone (parent.value->>'timezone'))::date <>
          ((child.value->>'created_at')::timestamptz at time zone (child.value->>'timezone'))::date
  ) then
    raise exception 'Update Cadence before synchronizing interval recurrence dates.' using errcode='22023';
  end if;
$patch$ || marker);
end $migration$;

commit;
