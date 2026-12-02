begin;

-- A new follower may have joined on a different day. Its stored phase can be
-- explicit while the equivalent legacy parent still uses its creation date.
create or replace function cadence_private.selected_schedule_matches(child public.behaviors, parent public.behaviors)
returns boolean language sql stable strict set search_path = '' as $$
  with graph as (
    select slot.behavior_id, schedule.recurrence_rule - 'anchorDate' as rule,
      case when coalesce(schedule.recurrence_rule->>'intervalDays', schedule.recurrence_rule->>'interval')::int > 1
        then coalesce(schedule.recurrence_rule->>'anchorDate', (parent.created_at at time zone parent.timezone)::date::text)
      end as phase,
      slot.kind, slot.preset, slot.start_time, slot.end_time
    from public.behavior_schedule_slots slot
    join public.behavior_schedules schedule on schedule.id = slot.behavior_schedule_id
    where slot.user_id = parent.user_id and (slot.behavior_id = child.id or
      (slot.behavior_id = parent.id and child.routine_schedule->'slotIds' ? slot.id::text))
  ), child_times as (
    select rule,phase,kind,preset,start_time,end_time from graph where behavior_id = child.id
  ), shared_times as (
    select rule,phase,kind,preset,start_time,end_time from graph where behavior_id = parent.id
  )
  select child.timezone = parent.timezone and not exists (
    (select * from child_times except all select * from shared_times)
    union all
    (select * from shared_times except all select * from child_times)
  )
$$;

-- An imported interval rule uses the BehaviorLog schedule's local anchor.
-- Exact times and windows share the same conversion.
do $migration$
declare
  definition text := pg_get_functiondef('cadence_private.behaviorlog_import_schedule_shape(jsonb)'::regprocedure);
  head text := '  select case';
  tail text := '  end;';
begin
  if length(definition) - length(replace(definition, head, '')) <> length(head)
    or length(definition) - length(replace(definition, tail, '')) <> length(tail)
  then raise exception 'Unexpected BehaviorLog schedule conversion definition'; end if;
  definition := replace(definition, head,
    $replacement$  select case when shape is not null and (schedule #>> '{recurrence,interval}')::int > 1
        and schedule->>'anchorLocalDate' is not null
      then jsonb_set(shape, '{recurrence_rule,anchorDate}', schedule->'anchorLocalDate')
      else shape end
  from (select case$replacement$);
  execute replace(definition, tail, '  end as shape) imported;');
end;
$migration$;
commit;
