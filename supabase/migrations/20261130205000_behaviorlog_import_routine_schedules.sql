-- Import assigns new Behavior and slot IDs. Save the named times and follow selections
-- after all slot mappings exist, before the wrapper captures each new Behavior's baseline.
begin;

create function pg_temp.patch_import(definition text, anchor text, replacement text)
returns text language plpgsql as $$
begin
  if length(definition) - length(replace(definition, anchor, '')) <> length(anchor) then
    raise exception 'Expected exactly one BehaviorLog import anchor: %', anchor;
  end if;
  return replace(definition, anchor, replacement);
end $$;

do $migration$
declare
  definition text;
begin
  select pg_get_functiondef('cadence_private.apply_behaviorlog_import(jsonb)'::regprocedure) into definition;
  definition := pg_temp.patch_import(definition,
    $a$      if schedule_value is null then$a$,
    $p$      if schedule_value is null and (row_value #>> '{cadenceRoutineSchedule,kind}') is distinct from 'parent' then$p$);
  definition := pg_temp.patch_import(definition,
    $a$        (select schedule ->> 'timezone'$a$,
    $p$        coalesce((select schedule ->> 'timezone'$p$);
  definition := pg_temp.patch_import(definition,
    $a$         order by schedule ->> 'externalId' limit 1),$a$,
    $p$         order by schedule ->> 'externalId' limit 1), row_value ->> 'cadenceTimezone',
          (select profile.timezone from public.profiles profile where profile.id = current_user_id)),$p$);
  definition := pg_temp.patch_import(definition,
    $a$auto_archived_at, alongside, archived_at, archive_notes,$a$,
    $p$auto_archived_at, alongside, parent_behavior_id, sub_behavior_sort_order,
        inherit_parent_schedule, routine_schedule, archived_at, archive_notes,$p$);
  definition := pg_temp.patch_import(definition,
    $a$        nullif(row_value ->> 'cadenceAlongside', '')::boolean,$a$,
    $p$        nullif(row_value ->> 'cadenceAlongside', '')::boolean,
        (behavior_ids ->> (row_value ->> 'cadenceParentBehaviorExternalId'))::uuid,
        case when behavior_ids ? (row_value ->> 'cadenceParentBehaviorExternalId')
          then coalesce((row_value ->> 'cadenceSubBehaviorSortOrder')::int, 0) else 0 end,
        coalesce(behavior_ids ? (row_value ->> 'cadenceParentBehaviorExternalId'), false)
          and coalesce((row_value ->> 'cadenceInheritParentSchedule')::boolean, true),
        case when row_value #>> '{cadenceRoutineSchedule,kind}' = 'parent'
          then '{"kind":"parent","times":[]}'::jsonb end,$p$);
  execute definition;

  select pg_get_functiondef('public.apply_behaviorlog_import(jsonb)'::regprocedure) into definition;
  definition := pg_temp.patch_import(definition,
    $a$  behavior_pair record;$a$, $p$  behavior_pair record;
  routine jsonb;
  routines_by_behavior jsonb;$p$);
  definition := pg_temp.patch_import(definition,
    $a$  -- Ticket 077: collapse exported slots$a$,
    $p$  select jsonb_object_agg(item->>'externalId', item->'cadenceRoutineSchedule') into routines_by_behavior
    from jsonb_array_elements(preview #> '{plan,behaviors}') item
    where item #>> '{cadenceRoutineSchedule,kind}' in ('parent', 'follow');

  -- Ticket 077: collapse exported slots$p$);
  -- The existing loop visits only created Behaviors. Mapped Behaviors keep their configuration.
  definition := pg_temp.patch_import(definition,
    $a$    select behavior.current_configuration_event_id$a$,
    $p$    routine := routines_by_behavior -> behavior_pair.external_id;
    if routine is not null then
      update public.behaviors b
      set routine_schedule = case routine->>'kind'
        when 'parent' then jsonb_build_object('kind', 'parent', 'times', (
          select coalesce(jsonb_agg(jsonb_build_object('name', e.value->>'name', 'slotId', m.local_id)
            order by e.ordinality), '[]'::jsonb)
          from jsonb_array_elements(routine->'times') with ordinality e(value, ordinality)
          left join public.behaviorlog_import_record_mappings m on m.user_id = current_user_id
            and m.import_run_id = apply_run_id and m.record_type = 'schedule' and m.external_id = e.value->>'slotId'
        ))
        when 'follow' then case when b.parent_behavior_id is not null then jsonb_build_object('kind', 'follow', 'slotIds', (
          select jsonb_agg(m.local_id order by e.ordinality)
          from jsonb_array_elements_text(routine->'slotIds') with ordinality e(value, ordinality)
          left join public.behaviorlog_import_record_mappings m on m.user_id = current_user_id
            and m.import_run_id = apply_run_id and m.record_type = 'schedule' and m.external_id = e.value
        )) end end
      where b.user_id = current_user_id and b.id = local_behavior_id;
    end if;

    select behavior.current_configuration_event_id$p$);
  execute definition;
end;
$migration$;
drop function pg_temp.patch_import(text,text,text);
commit;
