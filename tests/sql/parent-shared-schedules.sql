\set ON_ERROR_STOP on
begin;

insert into auth.users(id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('47700000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'parent-times@example.invalid', '{}', '{}');

-- Build the same graph and separate configuration plan as the shared service.
-- IDs belong to the physical graph. The configuration records what the schedule means.
create function pg_temp.item(id uuid, title text, parent_id uuid, inherits boolean, metadata jsonb,
                             slot_times time[], slot_ids uuid[] default '{}',
                             rule jsonb default '{"frequency":"daily","interval":1}')
returns jsonb language plpgsql as $$
declare
  graph jsonb := '[]';
  snapshot_graph jsonb := '[]';
  slots jsonb;
  snapshot_slots jsonb;
  config jsonb;
  fields text[] := array['category_id','location_text','where_kind','schedule_graph',
    'browser_reminder_enabled','email_reminder_enabled','reminder_offset_minutes','active',
    'timezone','end','pause','is_opportunity','parent_behavior_id','inherit_parent_schedule'];
begin
  if cardinality(slot_times) > 0 then
    select jsonb_agg(value || jsonb_build_object('id',slot_ids[n]) order by n),
           jsonb_agg(value order by n)
    into slots, snapshot_slots
    from unnest(slot_times) with ordinality t(start_time,n)
    cross join lateral (select jsonb_build_object('kind','exact','preset',null,'start_time', start_time::text,
      'end_time',null,'sort_order',n - 1) as value) s;
    graph := jsonb_build_array(jsonb_build_object('id', null,'recurrence_rule',rule,'sort_order',0,'time_entries',slots));
    snapshot_graph := jsonb_build_array(jsonb_build_object('recurrence_rule',rule,'sort_order',0,'time_entries',snapshot_slots));
  end if;
  config := jsonb_build_object('category_id',null,'location_text',null,'where_kind',null,'schedule_graph',snapshot_graph,
      'browser_reminder_enabled',true,'email_reminder_enabled',false,'reminder_offset_minutes',0,'active',true,
      'timezone','UTC','end',null,'pause',null,'is_opportunity',false,'parent_behavior_id',parent_id,'inherit_parent_schedule',inherits);
  if metadata is not null then
    config := config || jsonb_build_object('routine_schedule',metadata);
    fields := array_append(fields,'routine_schedule');
  end if;
  return jsonb_build_object('behavior_payload',jsonb_build_object('id',id,'title',title,'scheduled_time',slot_times[1],
    'recurrence_rule',case when cardinality(slot_times) > 0 then rule end,'timezone','UTC','active',true,
    'browser_reminder_enabled',true,'email_reminder_enabled',false,'reminder_offset_minutes',0,
    'parent_behavior_id',parent_id,'inherit_parent_schedule',inherits,'routine_schedule',metadata),
    'definition_event_plan',jsonb_build_object('next_title',title,'changed_fields',array['title'],'source','manual','recorded_at',now()),
    'configuration_event_plan',jsonb_build_object('event_kind','baseline','previous_configuration',null,
      'next_configuration',config,'changed_fields',fields,'recorded_at',now(),'effective_at',now(),
      'effective_local_date',(now() at time zone 'UTC')::date,'timezone','UTC','source','manual','reason_code','behavior_created'),
    'schedule_graph',graph);
end $$;

-- Read the current fixture's private predecessor graph as the graph RPC itself would.
create function pg_temp.change(id uuid, parent_id uuid, inherits boolean, metadata jsonb,
                               remove_graph boolean default false, first_time time default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  b public.behaviors;
  old_config jsonb;
  next_config jsonb;
  old_graph jsonb;
  next_graph jsonb;
  patch jsonb;
begin
  select * into strict b from public.behaviors where user_id = auth.uid() and public.behaviors.id = change.id;
  old_graph := cadence_private.current_behavior_schedule_graph(b.user_id, b.id);
  next_graph := old_graph;
  old_config := cadence_private.current_behavior_configuration_snapshot(b.user_id, b.id);
  next_config := (old_config - 'routine_schedule') || jsonb_build_object('parent_behavior_id',parent_id,'inherit_parent_schedule',inherits);
  if metadata is not null then next_config := next_config || jsonb_build_object('routine_schedule',metadata); end if;
  patch := jsonb_build_object('routine_schedule',metadata, 'parent_behavior_id',parent_id, 'inherit_parent_schedule',inherits);
  if remove_graph then
    next_graph := '[]';
    next_config := next_config || '{"schedule_graph":[]}'::jsonb;
    patch := patch || '{"recurrence_rule":null,"scheduled_time":null}'::jsonb;
  elsif first_time is not null then
    next_graph := jsonb_set(old_graph, '{0,time_entries,0,start_time}', to_jsonb(first_time));
    next_config := jsonb_set(next_config, '{schedule_graph,0,time_entries,0,start_time}', to_jsonb(first_time));
    patch := patch || jsonb_build_object('scheduled_time',first_time);
  end if;
  return jsonb_build_object('target_behavior_id',b.id,'behavior_payload',to_jsonb(b) || patch,
    'expected_updated_at',b.updated_at,'expected_definition',jsonb_build_object('stored_title',b.title,'stored_description',b.description),
    'expected_schedule_graph',old_graph,'schedule_graph',next_graph,
    'configuration_event_plan',jsonb_build_object('event_kind','revision','previous_configuration',old_config,
      'next_configuration',next_config,'changed_fields',cadence_private.behavior_configuration_changed_fields(old_config,next_config),
      'recorded_at',now(),'effective_at',now(),'effective_local_date',(now() at time zone 'UTC')::date,
      'timezone','UTC','source','manual','reason_code','behavior_edited'));
end $$;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"47700000-0000-4000-8000-000000000001","role":"authenticated"}',true);

do $$
declare
  p uuid := gen_random_uuid();
  a uuid := gen_random_uuid();
  b uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  morning uuid := gen_random_uuid();
  evening uuid := gen_random_uuid();
  parent_metadata jsonb := jsonb_build_object('kind','parent','times',jsonb_build_array(
    jsonb_build_object('name','Morning','slotId',morning),jsonb_build_object('name','Evening','slotId',evening)));
  step_a jsonb := jsonb_build_object('kind','follow','slotIds',array[morning]);
  step_b jsonb := jsonb_build_object('kind','follow','slotIds',array[morning,evening]);
  empty_parent uuid := gen_random_uuid();
  empty_item jsonb;
begin
  perform public.create_behavior_group_with_schedule_graphs(jsonb_build_array(
    pg_temp.item(p,'Supplements and medications',null,false,parent_metadata,array['08:00','20:00']::time[],array[morning,evening]),
    pg_temp.item(a,'Supplement A',p,true,step_a,array['08:00']::time[]),
    pg_temp.item(b,'Medication B',p,true,step_b,array['08:00','20:00']::time[]),
    pg_temp.item(c,'Supplement C',p,false,null,array['12:00']::time[])));
  set constraints all immediate;
  if (select count(*) from public.behavior_schedule_slots where behavior_id = p and id in (morning,evening)) <> 2
     or (select routine_schedule from public.behaviors where id = b) is distinct from step_b
     or not exists (select from public.behavior_configuration_events where behavior_id = p
       and next_configuration->'routine_schedule' = parent_metadata and 'routine_schedule' = any(changed_fields))
     or (select array_agg(start_time order by start_time) from public.behavior_schedule_slots where behavior_id = a)
       is distinct from array['08:00']::time[] then
    raise exception 'Shared graph IDs, names, child membership or configuration history were lost';
  end if;

  -- A child planned before a shared time was edited must not silently attach at the old time.
  set constraints all deferred;
  begin
    empty_item := pg_temp.item(gen_random_uuid(),'Stale follow',p,true,step_a,array['07:00']::time[]);
    perform public.create_behavior_with_schedule_graph(empty_item->'behavior_payload',empty_item->'definition_event_plan',
      empty_item->'configuration_event_plan',empty_item->'schedule_graph');
    set constraints all immediate;
    raise exception 'A stale child schedule passed the shared-time check';
  -- A permanent conflict (P0001), never 40001, which PostgREST retries (Ticket 402, B29).
  exception when raise_exception then
    if sqlerrm <> 'A selected shared time changed before this child was saved.' then raise; end if;
  end;
  set constraints all immediate;

  -- Removing a still-followed time must fail without changing the other members.
  begin
    perform public.update_behavior_group_with_schedule_graphs(jsonb_build_array(
      pg_temp.change(p,null,false,jsonb_set(parent_metadata,'{times}',(parent_metadata->'times') - 0))));
    raise exception 'Allowed a referenced shared time to disappear';
  exception when check_violation then null;
  end;

  set constraints all deferred;
  perform public.update_behavior_group_with_schedule_graphs(jsonb_build_array(
    pg_temp.change(p,null,false,parent_metadata,false,'09:15'),
    pg_temp.change(a,p,true,step_a,false,'09:15'),pg_temp.change(b,p,true,step_b,false,'09:15')));
  set constraints all immediate;
  if (select array_agg(start_time order by start_time) from public.behavior_schedule_slots where behavior_id = a)
       is distinct from array['09:15']::time[]
     or (select array_agg(start_time order by start_time) from public.behavior_schedule_slots where behavior_id = b)
       is distinct from array['09:15','20:00']::time[]
     or (select array_agg(start_time order by start_time) from public.behavior_schedule_slots where behavior_id = c)
       is distinct from array['12:00']::time[] then
    raise exception 'Editing Morning lost a selected time or changed the independent schedule';
  end if;

  empty_item := pg_temp.item(empty_parent,'Independent routine',null,false,'{"kind":"parent","times":[]}',array[]::time[]);
  perform public.create_behavior_with_schedule_graph(empty_item->'behavior_payload',empty_item->'definition_event_plan',
    empty_item->'configuration_event_plan',empty_item->'schedule_graph');
  if not exists (select from public.behaviors where id = empty_parent and scheduled_time is null and recurrence_rule is null)
     or exists (select from public.behavior_schedules where behavior_id = empty_parent) then
    raise exception 'Empty parent requires a fabricated schedule';
  end if;

  begin
    perform public.apply_occurrence_generation_plan(auth.uid(),empty_parent,
      (select current_configuration_event_id from public.behaviors where id = empty_parent), now(),'[{}]','[]','[]');
    raise exception 'A stale planner could generate an Occurrence for an empty parent';
  exception when check_violation then null;
  end;
  if exists (select from public.occurrences where behavior_id = empty_parent) then raise exception 'Empty parent has an Occurrence'; end if;

  -- A conversion unlinks a follower from the shared time before removing the parent graph.
  -- The newest state controls deferred validation, including sync when children arrive first.
  set constraints all deferred;
  perform public.update_behavior_group_with_schedule_graphs(jsonb_build_array(
    pg_temp.change(p,null,false,'{"kind":"parent","times":[]}',true),
    pg_temp.change(a,p,false,null),pg_temp.change(b,p,false,null)));
  perform public.update_behavior_group_with_schedule_graphs(jsonb_build_array(
    pg_temp.change(a,null,false,null),pg_temp.change(b,null,false,null),pg_temp.change(c,null,false,null)));
  set constraints all immediate;
  if not exists (select from public.behaviors where id = p and routine_schedule->>'kind' = 'parent')
     or not exists (select from public.behaviors where id = b and parent_behavior_id is null and not inherit_parent_schedule)
     or (select array_agg(start_time order by start_time) from public.behavior_schedule_slots where behavior_id = b)
       is distinct from array['09:15','20:00']::time[] then
    raise exception 'Removing the parent schedule or detaching its last child lost the stored schedule';
  end if;
end $$;

do $interval$
declare
  p uuid := gen_random_uuid();
  s uuid := gen_random_uuid();
  c uuid := gen_random_uuid();
  parent_meta jsonb := jsonb_build_object('kind','parent','times',jsonb_build_array(jsonb_build_object('name','Morning','slotId',s)));
  child_meta jsonb := jsonb_build_object('kind','follow','slotIds',array[s]);
  rule jsonb := '{"frequency":"interval_days","intervalDays":2}';
  parent_day date := (now() at time zone 'UTC')::date;
  item jsonb;
begin
  set constraints all deferred;
  perform public.create_behavior_group_with_schedule_graphs(jsonb_build_array(
    pg_temp.item(p,'Every other day',null,false,parent_meta,array['08:00']::time[],array[s],rule),
    pg_temp.item(c,'Same phase',p,true,child_meta,array['08:00']::time[],'{}',rule || jsonb_build_object('anchorDate',parent_day))));
  set constraints all immediate;
  if (select recurrence_rule->>'anchorDate' from public.behavior_schedules where behavior_id = c) is distinct from parent_day::text then
    raise exception 'The hosted schedule lost the follower phase';
  end if;
  set constraints all deferred;
  begin
    item := pg_temp.item(gen_random_uuid(),'Different phase',p,true,child_meta,array['08:00']::time[],'{}',
      rule || jsonb_build_object('anchorDate',parent_day + 1));
    perform public.create_behavior_with_schedule_graph(item->'behavior_payload',item->'definition_event_plan',
      item->'configuration_event_plan',item->'schedule_graph');
    set constraints all immediate;
    raise exception 'The server accepted a child that follows a different set of days';
  -- A permanent conflict (P0001), never 40001, which PostgREST retries (Ticket 402, B29).
  exception when raise_exception then
    if sqlerrm <> 'A selected shared time changed before this child was saved.' then raise; end if;
  end;
end;
$interval$;
rollback;
