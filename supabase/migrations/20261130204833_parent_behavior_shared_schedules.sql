begin;

-- A parent remains a container when the last child leaves. A selective follower
-- points to stable IDs in the parent's graph; its own graph is the effective copy.
alter table public.behaviors add column routine_schedule jsonb;
comment on column public.behaviors.routine_schedule is
  'Parent shared-time names or an inheriting child''s selected parent slot IDs. Null on standalone Behaviors, independent children and legacy followers of all times.';

create function cadence_private.valid_routine_schedule(metadata jsonb)
returns boolean language plpgsql immutable strict set search_path = '' as $$
declare
  entry jsonb;
  ids uuid[] := '{}';
  slot_id uuid;
  entries jsonb;
begin
  if jsonb_typeof(metadata) <> 'object' then return false; end if;
  case metadata->>'kind'
    when 'parent' then entries := metadata->'times';
    when 'follow' then entries := metadata->'slotIds';
    else return false;
  end case;
  if jsonb_typeof(entries) is distinct from 'array' then return false; end if;
  if metadata->>'kind' = 'follow' and jsonb_array_length(entries) = 0 then return false; end if;
  for entry in select value from jsonb_array_elements(entries) loop
    if metadata->>'kind' = 'parent' then
      if jsonb_typeof(entry->'name') is distinct from 'string' or length(trim(entry->>'name')) = 0 then return false; end if;
      slot_id := (entry->>'slotId')::uuid;
    else
      if jsonb_typeof(entry) <> 'string' then return false; end if;
      slot_id := (entry #>> '{}')::uuid;
    end if;
    if slot_id is null or slot_id = any(ids) then return false; end if;
    ids := array_append(ids, slot_id);
  end loop;
  return true;
exception when invalid_text_representation then return false;
end $$;
revoke all on function cadence_private.valid_routine_schedule(jsonb) from public, anon;
grant execute on function cadence_private.valid_routine_schedule(jsonb) to authenticated, service_role;

alter table public.behaviors
  add constraint behaviors_routine_schedule_check check (
    cadence_private.valid_routine_schedule(routine_schedule) and
    case routine_schedule->>'kind'
      when 'parent' then true
      when 'follow' then parent_behavior_id is not null and inherit_parent_schedule
      else routine_schedule is null end
  ),
  drop constraint behaviors_schedule_or_opportunity,
  add constraint behaviors_schedule_or_opportunity check (
    is_opportunity or coalesce(routine_schedule->>'kind' = 'parent', false)
    or (recurrence_rule is not null and scheduled_time is not null)
  );

create function cadence_private.default_parent_schedule(parent public.behaviors)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('kind','parent','times',coalesce(jsonb_agg(
    jsonb_build_object('slotId',id,'name',case when repetition = 1 then clock_label
      else clock_label || ' (' || repetition || ')' end)
    order by schedule_order, slot_order, id), '[]'::jsonb))
  from (
    select slot.id, left(slot.start_time::text,5) as clock_label, schedule.sort_order as schedule_order,
      slot.sort_order as slot_order, row_number() over (partition by left(slot.start_time::text,5)
        order by schedule.sort_order,slot.sort_order,slot.id) as repetition
    from public.behavior_schedule_slots slot
    left join public.behavior_schedules schedule on schedule.id = slot.behavior_schedule_id
    where slot.user_id = parent.user_id and slot.behavior_id = parent.id
  ) times
$$;
revoke all on function cadence_private.default_parent_schedule(public.behaviors) from public, anon;
grant execute on function cadence_private.default_parent_schedule(public.behaviors) to authenticated, service_role;

update public.behaviors parent set routine_schedule = cadence_private.default_parent_schedule(parent)
where exists (select from public.behaviors child where child.user_id = parent.user_id and child.parent_behavior_id = parent.id);

-- Each affected account must reconcile its future Occurrences and reminder deliveries.
update public.occurrence_sync_state state set stale = true, stale_reason = 'behavior_changed'
where exists (select from public.behaviors parent where parent.user_id = state.user_id and parent.routine_schedule is not null);

-- Compare the actual recurrence and times across the two independently identified graphs.
-- A save planned against an older clock cannot attach a stale mirror to the edited parent.
create function cadence_private.selected_schedule_matches(child public.behaviors, parent public.behaviors)
returns boolean language sql stable strict set search_path = '' as $$
  with graph as (
    select slot.behavior_id, schedule.recurrence_rule, slot.kind, slot.preset, slot.start_time, slot.end_time
    from public.behavior_schedule_slots slot
    join public.behavior_schedules schedule on schedule.id = slot.behavior_schedule_id
    where slot.user_id = parent.user_id and (slot.behavior_id = child.id or
      (slot.behavior_id = parent.id and child.routine_schedule->'slotIds' ? slot.id::text))
  ), child_times as (
    select recurrence_rule,kind,preset,start_time,end_time from graph where behavior_id = child.id
  ), shared_times as (
    select recurrence_rule,kind,preset,start_time,end_time from graph where behavior_id = parent.id
  )
  select child.timezone = parent.timezone and not exists (
    (select * from child_times except all select * from shared_times)
    union all
    (select * from shared_times except all select * from child_times)
  )
$$;
revoke all on function cadence_private.selected_schedule_matches(public.behaviors,public.behaviors)
  from public, anon, authenticated, service_role;

-- Existing attach operations can create the first child of a standalone Behavior.
-- Resolve the relation on the final state so a sync plan can write children first.
-- The public graph RPC owns writes. This deferred trigger also runs at commit, after
-- that RPC drops its elevated role; the stored row and parent queries share the owner.
create function cadence_private.check_behavior_routine_schedule()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stored public.behaviors;
  parent public.behaviors;
begin
  select * into stored from public.behaviors where id = new.id and user_id = new.user_id;
  if not found then return null; end if;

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
    if not found then return null; end if; -- The deferred owner foreign key checks this.
    -- The existing graph constraint reports invalid parent/depth links.
    if parent.parent_behavior_id is not null or parent.is_opportunity then return null; end if;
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
      raise exception 'A selected shared time changed before this child was saved.' using errcode = '40001';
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
      raise exception 'The shared time and its followers must be updated together.' using errcode = '40001';
    end if;
  end if;
  return null;
end $$;
revoke all on function cadence_private.check_behavior_routine_schedule() from public, anon, authenticated, service_role;
create constraint trigger verify_behavior_routine_schedule
  after insert or update of parent_behavior_id, inherit_parent_schedule, routine_schedule, scheduled_time, is_opportunity on public.behaviors
  deferrable initially deferred for each row execute function cadence_private.check_behavior_routine_schedule();

-- A direct metadata update (including the promotion above) is an optimistic-lock revision.
create trigger set_behavior_routine_revision before update of routine_schedule on public.behaviors
  for each row when (old.routine_schedule is distinct from new.routine_schedule) execute function public.set_updated_at();

-- Keep existing history immutable. New snapshots record changes to shared-time names and membership.
alter table public.behavior_configuration_events drop constraint behavior_configuration_events_changed_fields_check;
alter table public.behavior_configuration_events add constraint behavior_configuration_events_changed_fields_check check (
  cardinality(changed_fields) > 0 and changed_fields <@ array[
    'category_id', 'location_text', 'where_kind', 'schedule_graph',
    'browser_reminder_enabled', 'email_reminder_enabled', 'reminder_offset_minutes',
    'active', 'timezone', 'end', 'pause', 'is_opportunity', 'parent_behavior_id',
    'inherit_parent_schedule', 'alongside', 'routine_schedule'
  ]::text[]
);

-- Patch the latest deployed function bodies without changing their signatures or grants.
create function pg_temp.patch_routine_function(target regprocedure, marker text, replacement text)
returns void language plpgsql as $$
declare definition text := pg_get_functiondef(target);
begin
  if cardinality(string_to_array(definition, marker)) <> 2 then
    raise exception 'Expected one marker in %: %', target, marker;
  end if;
  execute replace(definition, marker, replacement);
end $$;

select pg_temp.patch_routine_function(
  'public.create_behavior_with_schedule_graph(jsonb,jsonb,jsonb,jsonb)'::regprocedure,
  $old$coalesce((behavior_payload ->> 'is_opportunity')::boolean, false)
  );$old$,
  $new$coalesce((behavior_payload ->> 'is_opportunity')::boolean, false) or coalesce(behavior_payload #>> '{routine_schedule,kind}' = 'parent', false)
  );$new$
);

select pg_temp.patch_routine_function(
  'public.create_behavior_with_schedule_graph(jsonb,jsonb,jsonb,jsonb)'::regprocedure,
  $old$    alongside,
    id,$old$,
  $new$    alongside,
    routine_schedule,
    id,$new$
);

select pg_temp.patch_routine_function(
  'public.create_behavior_with_schedule_graph(jsonb,jsonb,jsonb,jsonb)'::regprocedure,
  $old$    nullif(behavior_payload ->> 'alongside', '')::boolean,$old$,
  $new$    nullif(behavior_payload ->> 'alongside', '')::boolean,
    nullif(behavior_payload -> 'routine_schedule','null'::jsonb),$new$
);

select pg_temp.patch_routine_function(
  'public.update_behavior_with_schedule_graph(uuid,jsonb,jsonb,jsonb,timestamptz,jsonb,jsonb,jsonb)'::regprocedure,
  $old$    alongside = case when behavior_payload ? 'alongside'$old$,
  $new$    routine_schedule = case when behavior_payload ? 'routine_schedule' then nullif(behavior_payload->'routine_schedule','null'::jsonb)
      else current_behavior.routine_schedule end,
    alongside = case when behavior_payload ? 'alongside'$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.replace_behavior_schedule_graph(uuid,uuid,jsonb)'::regprocedure,
  $old$select behavior.is_opportunity
$old$,
  $new$select behavior.is_opportunity or coalesce(behavior.routine_schedule->>'kind' = 'parent', false)
$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.replace_behavior_schedule_graph(uuid,uuid,jsonb)'::regprocedure,
  $old$if requested_time_entry_id is null then
        insert into public.behavior_schedule_slots ($old$,
  $new$if requested_time_entry_id is null or (not exists (
        select from public.behavior_schedule_slots s where s.id = requested_time_entry_id
      ) and exists (
        select from public.behaviors b where b.id = target_behavior_id and b.user_id = target_user_id
          and b.routine_schedule->'times' @> jsonb_build_array(jsonb_build_object('slotId', requested_time_entry_id::text))
      )) then
        insert into public.behavior_schedule_slots (
          id,$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.replace_behavior_schedule_graph(uuid,uuid,jsonb)'::regprocedure,
  $old$        values (
          target_user_id,$old$,
  $new$        values (
          coalesce(requested_time_entry_id, gen_random_uuid()),
          target_user_id,$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.current_behavior_configuration_snapshot(uuid,uuid)'::regprocedure,
  $old$    'alongside', behavior.alongside
  )$old$,
  $new$    'alongside', behavior.alongside
  ) || case when behavior.routine_schedule is null then '{}'::jsonb
    else jsonb_build_object('routine_schedule', behavior.routine_schedule) end$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.behavior_configuration_changed_fields(jsonb,jsonb)'::regprocedure,
  $old$then 'alongside' end
  ]::text[], null) else$old$,
  $new$then 'alongside' end,
    case when nullif(next_configuration->'routine_schedule', 'null'::jsonb) is not null then 'routine_schedule' end
  ]::text[], null) else$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.behavior_configuration_changed_fields(jsonb,jsonb)'::regprocedure,
  $old$then 'alongside' end
  ]::text[], null) end$old$,
  $new$then 'alongside' end,
    case when nullif(previous_configuration->'routine_schedule', 'null'::jsonb) is distinct from
      nullif(next_configuration->'routine_schedule', 'null'::jsonb) then 'routine_schedule' end
  ]::text[], null) end$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.behavior_configuration_with_run(jsonb,jsonb)'::regprocedure,
  $old$else jsonb_build_object('alongside', stored -> 'alongside') end$old$,
  $new$else jsonb_build_object('alongside', stored -> 'alongside') end
      || case when planned ? 'routine_schedule' or not (coalesce(stored,'{}'::jsonb) ? 'routine_schedule') then '{}'::jsonb
        else jsonb_build_object('routine_schedule', stored -> 'routine_schedule') end$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.normalize_behavior_parent_link()'::regprocedure,
  $old$    new.inherit_parent_schedule := false;$old$,
  $new$    if new.routine_schedule->>'kind' = 'follow' then new.routine_schedule := null; end if;
    new.inherit_parent_schedule := false;$new$
);

select pg_temp.patch_routine_function(
  'public.apply_behaviorlog_restore_product_writes(jsonb)'::regprocedure,
  $old$    alongside,
$old$,
  $new$    alongside,
    routine_schedule,
$new$
);

select pg_temp.patch_routine_function(
  'public.apply_behaviorlog_restore_product_writes(jsonb)'::regprocedure,
  $old$    nullif(row ->> 'alongside', '')::boolean,$old$,
  $new$    nullif(row ->> 'alongside', '')::boolean,
    nullif(row->'routine_schedule', 'null'::jsonb),$new$
);

select pg_temp.patch_routine_function(
  'public.apply_behaviorlog_restore_product_writes(jsonb)'::regprocedure,
  $old$    alongside = case when exists ($old$,
  $new$    routine_schedule = case when exists (
      select from jsonb_array_elements(restore_payload->'behaviors') source
      where source->>'id' = excluded.id::text and source ? 'routine_schedule'
    ) then excluded.routine_schedule else public.behaviors.routine_schedule end,
    alongside = case when exists ($new$
);

select pg_temp.patch_routine_function(
  'public.get_export_page_read_bundle(date,date)'::regprocedure,
  $old$'inherit_parent_schedule', b.inherit_parent_schedule,$old$,
  $new$'inherit_parent_schedule', b.inherit_parent_schedule,
            'routine_schedule', b.routine_schedule,$new$
);

select pg_temp.patch_routine_function(
  'cadence_private.integration_write_source(jsonb,text)'::regprocedure,
  $old$'inherit_parent_schedule','default_duration_minutes'$old$,
  $new$'inherit_parent_schedule','routine_schedule','default_duration_minutes'$new$
);

-- A stale generator must never create a row for a container after its last child leaves.
select pg_temp.patch_routine_function(
  'public.apply_occurrence_generation_plan(uuid,uuid,uuid,timestamptz,jsonb,jsonb,jsonb)'::regprocedure,
  $old$  if current_configuration_event_id is null$old$,
  $new$  if jsonb_array_length(occurrence_inserts) > 0 and exists (
    select from public.behaviors b where b.user_id = target_user_id and b.id = target_behavior_id
      and b.routine_schedule->>'kind' = 'parent'
  ) then
    raise exception 'A parent Behavior cannot generate its own Occurrences.' using errcode = '23514';
  end if;

  if current_configuration_event_id is null$new$
);

drop function pg_temp.patch_routine_function(regprocedure,text,text);
commit;
