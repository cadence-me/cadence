-- Ticket 402: hosted Postgres fixes for seven multi-device sync defects found by the
-- sync chaos simulator (docs/qa/2026-12-09-sync-chaos-simulator.md): B2, B4, B7, B27,
-- B29, B30 and B37. No table, column, contract, snapshot shape or function signature
-- changes; every plan an account sync contract 8 to 13 writer sends today is still
-- accepted, and the plans these bugs refused now apply.
begin;
-- The trigger changes below lock three tables. Fail fast instead of queueing every read
-- behind a long transaction; a refused run changes nothing and can be run again.
set local lock_timeout = '5s';

-- B37: a timezone change moves only active Behaviors, so an archived step keeps its
-- historical zone. Shared-time checks skip archived steps; restoring one checks it again.
create or replace function cadence_private.selected_schedule_matches(child public.behaviors, parent public.behaviors)
returns boolean
language sql
stable strict
set search_path = ''
as $$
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
  select not child.active or (child.timezone = parent.timezone and not exists (
    (select * from child_times except all select * from shared_times)
    union all
    (select * from shared_times except all select * from child_times)
  ))
$$;
revoke all on function cadence_private.selected_schedule_matches(public.behaviors,public.behaviors)
  from public, anon, authenticated, service_role;

-- B27, B29: the routine check, callable for any Behavior. The two refusals that used
-- SQLSTATE 40001 (which PostgREST retries until the gateway gives up) are permanent
-- conflicts and now raise P0001.
create function cadence_private.verify_behavior_routine(target_user_id uuid, target_behavior_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  stored public.behaviors;
  parent public.behaviors;
begin
  select * into stored from public.behaviors where id = target_behavior_id and user_id = target_user_id;
  if not found then return; end if;

  if stored.routine_schedule->>'kind' = 'parent' then
    if stored.is_opportunity then
      raise exception 'An opportunity Behavior can''t be part of a routine.' using errcode = '23514';
    end if;
    if stored.parent_behavior_id is not null then
      raise exception 'A Behavior with sub-behaviors can''t become a sub-behavior.' using errcode = '23514';
    end if;
  end if;
  if stored.parent_behavior_id is not null then
    select * into parent from public.behaviors
      where id = stored.parent_behavior_id and user_id = stored.user_id for update;
    if not found then return; end if; -- The deferred owner foreign key checks this.
    -- The existing graph constraint reports invalid parent/depth links.
    if parent.parent_behavior_id is not null or parent.is_opportunity then return; end if;
    if parent.routine_schedule is null then
      update public.behaviors b set routine_schedule = cadence_private.default_parent_schedule(b)
        where b.id = parent.id and b.user_id = parent.user_id returning * into parent;
    end if;
    if stored.inherit_parent_schedule and parent.scheduled_time is null then
      raise exception 'Choose an independent schedule for a child of an unscheduled parent.' using errcode = '23514';
    end if;
    if stored.routine_schedule->>'kind' = 'follow' and exists (
      select from jsonb_array_elements_text(stored.routine_schedule->'slotIds') id(value)
      where not (parent.routine_schedule->'times' @> jsonb_build_array(jsonb_build_object('slotId', id.value)))
    ) then
      raise exception 'Choose a shared time that belongs to this parent.' using errcode = '23514';
    end if;
    if stored.routine_schedule->>'kind' = 'follow' and not cadence_private.selected_schedule_matches(stored,parent) then
      raise exception 'A selected shared time changed before this child was saved.' using errcode = 'P0001';
    end if;
  elsif stored.routine_schedule->>'kind' = 'parent' then
    if exists (
      select from jsonb_array_elements(stored.routine_schedule->'times') t(value)
      where not exists (select from public.behavior_schedule_slots slot where slot.user_id = stored.user_id
        and slot.behavior_id = stored.id and slot.id = (t.value->>'slotId')::uuid)
    ) then
      raise exception 'A shared time must belong to the parent schedule.' using errcode = '23514';
    end if;
    if exists (
      select from public.behaviors child where child.user_id = stored.user_id and child.parent_behavior_id = stored.id
      and child.inherit_parent_schedule and (stored.scheduled_time is null or exists (
        select from jsonb_array_elements_text(child.routine_schedule->'slotIds') id(value)
        where not (stored.routine_schedule->'times' @> jsonb_build_array(jsonb_build_object('slotId', id.value)))
      ))
    ) then
      raise exception 'Preserve each child schedule before removing its shared time.' using errcode = '23514';
    end if;
    if exists (select from public.behaviors child where child.user_id = stored.user_id
      and child.parent_behavior_id = stored.id and child.routine_schedule->>'kind' = 'follow'
      and not cadence_private.selected_schedule_matches(child, stored)) then
      raise exception 'The shared time and its followers must be updated together.' using errcode = 'P0001';
    end if;
  end if;
end $$;
revoke all on function cadence_private.verify_behavior_routine(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function cadence_private.check_behavior_routine_schedule()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform cadence_private.verify_behavior_routine(new.user_id, new.id);
  return null;
end $$;
revoke all on function cadence_private.check_behavior_routine_schedule() from public, anon, authenticated, service_role;

-- B37: restoring an archived step, or moving a routine member to another timezone,
-- checks the routine on the committed state too.
drop trigger verify_behavior_routine_schedule on public.behaviors;
create constraint trigger verify_behavior_routine_schedule
  after insert or update of parent_behavior_id, inherit_parent_schedule, routine_schedule, scheduled_time, is_opportunity, active, timezone
  on public.behaviors
  deferrable initially deferred for each row execute function cadence_private.check_behavior_routine_schedule();

-- B27: a plan (or any writer) that changes only schedule rows or times is checked on the
-- committed state too, for the Behavior that owns them (and so its parent or followers).
create function cadence_private.check_schedule_routine()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    perform cadence_private.verify_behavior_routine(old.user_id, old.behavior_id);
  end if;
  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.behavior_id is distinct from old.behavior_id) then
    perform cadence_private.verify_behavior_routine(new.user_id, new.behavior_id);
  end if;
  return null;
end $$;
revoke all on function cadence_private.check_schedule_routine() from public, anon, authenticated, service_role;

create constraint trigger verify_schedule_slot_routine
  after insert or update of behavior_id, behavior_schedule_id, kind, preset, start_time, end_time or delete
  on public.behavior_schedule_slots
  deferrable initially deferred for each row execute function cadence_private.check_schedule_routine();
create constraint trigger verify_schedule_routine
  after insert or update of behavior_id, recurrence_rule or delete
  on public.behavior_schedules
  deferrable initially deferred for each row execute function cadence_private.check_schedule_routine();

-- B7: the depth of each planned row in its own same-kind reference chain. A status
-- correction is written after the event it revises, and an applied import run after the
-- preview it accepted, whatever their ids. Rows outside a chain are absent (depth 0).
create function cadence_private.account_sync_upsert_depths(writes jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  with recursive planned as (
    select w ->> 'kind' as kind, w ->> 'id' as id,
      case w ->> 'kind'
        when 'status_event' then w #>> '{value,revises_event_id}'
        when 'import_run' then w #>> '{value,accepted_preview_run_id}'
      end as parent_id
    from jsonb_array_elements(coalesce(writes, '[]'::jsonb)) w
    where w ->> 'operation' = 'upsert' and w ->> 'kind' in ('status_event', 'import_run')
  ), chain(kind, id, depth) as (
    select root.kind, root.id, 0 from planned root
    where root.parent_id is null or root.parent_id = root.id or not exists (
      select 1 from planned other where other.kind = root.kind and other.id = root.parent_id)
    union
    select child.kind, child.id, chain.depth + 1
    from chain join planned child on child.kind = chain.kind and child.parent_id = chain.id and child.id <> chain.id
    where chain.depth < 100000
  )
  select coalesce(jsonb_object_agg(kind || ':' || id, depth), '{}'::jsonb)
  from (select kind, id, max(depth) as depth from chain group by kind, id having max(depth) > 0) deepest
$$;
revoke all on function cadence_private.account_sync_upsert_depths(jsonb) from public, anon, authenticated, service_role;

do $migration$
declare
  definition text := pg_get_functiondef('cadence_private.apply_account_sync_plan(jsonb)'::regprocedure);
  -- B30 (D39): the sync delete guard.
  guard_marker text := $old$          or exists (
            select 1 from public.occurrence_status_events status_event
            where status_event.user_id = current_user_id and status_event.occurrence_id = row_id
          )
$old$;
  -- B4: deletes and parked moves before the first upsert.
  upsert_marker text := $old$  -- Apply inserts and updates in parent-before-child order.
$old$;
  -- B7: dependency order inside a kind.
  order_marker text := $old$      when 'period' then 21 end,
      value ->> 'id'
  loop
    write_kind := write ->> 'kind';
    if write_kind = 'profile' then$old$;
  -- B2: keep the verified lineage the plan wrote.
  execute_marker text := $old$      'on conflict (id) do update set %2$s', table_name, write_kind, update_list
    ) using write_value;
  end loop;
$old$;
  -- B4: a parked Occurrence always gets its planned start time back.
  column_marker text := $old$        or write -> 'expected' -> attribute.attname is distinct from write -> 'value' -> attribute.attname);
$old$;
begin
  if cardinality(string_to_array(definition, guard_marker)) <> 2
    or cardinality(string_to_array(definition, upsert_marker)) <> 2
    or cardinality(string_to_array(definition, order_marker)) <> 2
    or cardinality(string_to_array(definition, execute_marker)) <> 2
    or cardinality(string_to_array(definition, column_marker)) <> 2
  then
    raise exception 'Unexpected cadence_private.apply_account_sync_plan definition';
  end if;

  -- Option B (D39), the scheduler wins: an Unresolved, scheduled Occurrence with no Note and
  -- no tracked time may leave with its earlier tap-and-undo status history. Resolved, noted,
  -- timed and opportunity rows with status history stay protected. The guard reads no
  -- clock: generation removes only rows still in the future, and a device carries that
  -- decision here later, often after the row's time has passed. A time check would refuse
  -- a delete that was right when it was made, on every later sync. The Mac's sync apply
  -- follows the same rule.
  definition := replace(definition, guard_marker, $patch$          or (exists (
            select 1 from public.occurrence_status_events status_event
            where status_event.user_id = current_user_id and status_event.occurrence_id = row_id
          ) and not exists (
            select 1 from public.occurrences scheduled
            where scheduled.user_id = current_user_id and scheduled.id = row_id
              and scheduled.origin = 'scheduled' and scheduled.status = 'unresolved'
          ))
$patch$);

  -- Unique schedule identities are not deferrable (generation's ON CONFLICT relies on the
  -- index), so the apply never passes through a duplicate: planned Occurrence and time
  -- deletions run first (reminders before their Occurrence; the guards above already ran),
  -- then every existing time or Occurrence whose identity moves is parked at a distinct
  -- sub-second start time that no whole-minute schedule uses, then the upserts write the
  -- final values. The deletion loop below finds these rows gone. An Occurrence is parked
  -- when any identity column moves, because a row that keeps its time and changes its day
  -- can land on the old place of another row that moves in the same plan.
  definition := replace(definition, upsert_marker, $patch$  delete from public.reminder_deliveries delivery
  where delivery.user_id = current_user_id
    and delivery.id::text in (
      select planned ->> 'id' from jsonb_array_elements(sync_payload #> '{plan,writes}') planned
      where planned ->> 'kind' = 'reminder_delivery' and planned ->> 'operation' = 'delete'
    );
  delete from public.occurrences occurrence
  where occurrence.user_id = current_user_id
    and occurrence.id::text in (
      select planned ->> 'id' from jsonb_array_elements(sync_payload #> '{plan,writes}') planned
      where planned ->> 'kind' = 'occurrence' and planned ->> 'operation' = 'delete'
    );
  delete from public.behavior_schedule_slots slot
  where slot.user_id = current_user_id
    and slot.id::text in (
      select planned ->> 'id' from jsonb_array_elements(sync_payload #> '{plan,writes}') planned
      where planned ->> 'kind' = 'schedule_slot' and planned ->> 'operation' = 'delete'
    );
  update public.behavior_schedule_slots slot
  set start_time = time '00:00' + parked.ordinal * interval '1 microsecond'
  from (
    select planned ->> 'id' as id, row_number() over (order by planned ->> 'id') as ordinal
    from jsonb_array_elements(sync_payload #> '{plan,writes}') planned
    where planned ->> 'kind' = 'schedule_slot' and planned ->> 'operation' = 'upsert'
      and jsonb_typeof(planned -> 'expected') = 'object'
      and (planned #> '{expected,start_time}' is distinct from planned #> '{value,start_time}'
        or planned #> '{expected,behavior_schedule_id}' is distinct from planned #> '{value,behavior_schedule_id}'
        or planned #> '{expected,behavior_id}' is distinct from planned #> '{value,behavior_id}')
  ) parked
  where slot.user_id = current_user_id and slot.id::text = parked.id;
  update public.occurrences occurrence
  set schedule_start_time = time '00:00' + parked.ordinal * interval '1 microsecond'
  from (
    select planned ->> 'id' as id, row_number() over (order by planned ->> 'id') as ordinal
    from jsonb_array_elements(sync_payload #> '{plan,writes}') planned
    where planned ->> 'kind' = 'occurrence' and planned ->> 'operation' = 'upsert'
      and jsonb_typeof(planned -> 'expected') = 'object'
      and (planned #> '{expected,behavior_id}' is distinct from planned #> '{value,behavior_id}'
        or planned #> '{expected,local_date}' is distinct from planned #> '{value,local_date}'
        or planned #> '{expected,schedule_kind}' is distinct from planned #> '{value,schedule_kind}'
        or planned #> '{expected,schedule_start_time}' is distinct from planned #> '{value,schedule_start_time}'
        or planned #> '{expected,schedule_end_time}' is distinct from planned #> '{value,schedule_end_time}')
  ) parked
  where occurrence.user_id = current_user_id and occurrence.id::text = parked.id;

$patch$ || upsert_marker);

  definition := replace(definition, order_marker, $patch$      when 'period' then 21 end,
      coalesce(((select cadence_private.account_sync_upsert_depths(sync_payload #> '{plan,writes}'))
        ->> ((value ->> 'kind') || ':' || (value ->> 'id')))::integer, 0),
      value ->> 'id'
  loop
    write_kind := write ->> 'kind';
    if write_kind = 'profile' then$patch$);

  -- The Occurrence upsert leaves out a schedule column the plan does not change. A parked
  -- row whose start time the plan keeps (only its day, kind or end time moves) must still
  -- get that start time back, so the upsert names it for every parked row. The condition
  -- repeats the parking condition above.
  definition := replace(definition, column_marker, $patch$        or write -> 'expected' -> attribute.attname is distinct from write -> 'value' -> attribute.attname
        or (attribute.attname = 'schedule_start_time' and jsonb_typeof(write -> 'expected') = 'object' and (
          write #> '{expected,behavior_id}' is distinct from write #> '{value,behavior_id}'
          or write #> '{expected,local_date}' is distinct from write #> '{value,local_date}'
          or write #> '{expected,schedule_kind}' is distinct from write #> '{value,schedule_kind}'
          or write #> '{expected,schedule_end_time}' is distinct from write #> '{value,schedule_end_time}')));
$patch$);

  -- Naming a schedule column clears captured lineage (clear_occurrence_configuration_lineage).
  -- As the generation boundary does, a lineage-only update then restores the event the plan
  -- wrote when it is the Behavior's current configuration event.
  definition := replace(definition, execute_marker, $patch$      'on conflict (id) do update set %2$s', table_name, write_kind, update_list
    ) using write_value;
    if table_name = 'public.occurrences' and write #>> '{value,behavior_configuration_event_id}' is not null then
      update public.occurrences occurrence
      set behavior_configuration_event_id = (write #>> '{value,behavior_configuration_event_id}')::uuid
      from public.behaviors behavior
      where occurrence.user_id = current_user_id and occurrence.id = row_id
        and occurrence.behavior_configuration_event_id is null
        and behavior.user_id = current_user_id and behavior.id = occurrence.behavior_id
        and behavior.current_configuration_event_id = (write #>> '{value,behavior_configuration_event_id}')::uuid;
    end if;
  end loop;
$patch$);

  execute definition;
end $migration$;

commit;
