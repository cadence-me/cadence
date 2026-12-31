\set ON_ERROR_STOP on

-- Ticket 447: a change to Unresolved can name the control that sent it. The
-- thirteen-argument apply_occurrence_status_transition stores 'unmark:timeline_row' or
-- 'unmark:behavior_review' in occurrence_status_events.reason_code; the twelve-argument
-- call keeps writing null. Synthetic local fixtures; rolls back.
begin;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('44700000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ticket-447@example.invalid', '{}', '{}');
insert into public.profiles (id, email, timezone) values
  ('44700000-0000-4000-8000-000000000001', 'ticket-447@example.invalid', 'America/New_York')
on conflict (id) do update set timezone = excluded.timezone;

insert into public.behaviors (id, user_id, title, recurrence_rule, scheduled_time, timezone) values
  ('44710000-0000-4000-8000-000000000001', '44700000-0000-4000-8000-000000000001', 'Take vitamins', '{"type":"daily"}', '08:00', 'America/New_York');

insert into public.occurrences (id, user_id, behavior_id, scheduled_for, local_date, schedule_kind, schedule_start_time, status) values
  ('44720000-0000-4000-8000-000000000001', '44700000-0000-4000-8000-000000000001', '44710000-0000-4000-8000-000000000001', '2026-12-30T13:00:00Z', '2026-12-30', 'exact', '08:00', 'unresolved'),
  ('44720000-0000-4000-8000-000000000002', '44700000-0000-4000-8000-000000000001', '44710000-0000-4000-8000-000000000001', '2026-12-29T13:00:00Z', '2026-12-29', 'exact', '08:00', 'unresolved'),
  ('44720000-0000-4000-8000-000000000003', '44700000-0000-4000-8000-000000000001', '44710000-0000-4000-8000-000000000001', '2026-12-28T13:00:00Z', '2026-12-28', 'exact', '08:00', 'unresolved');

set local role authenticated;
select set_config(
  'request.jwt.claims',
  json_build_object('sub', '44700000-0000-4000-8000-000000000001', 'role', 'authenticated')::text,
  true
);

do $$
declare
  res jsonb;
  mark_id uuid;
  reason text;
  refused boolean;
begin
  -- 1. A mark through the thirteen-argument overload with no reason stores null.
  res := public.apply_occurrence_status_transition(
    '44720000-0000-4000-8000-000000000001', 'unresolved', null,
    'completed', '2026-12-30T13:10:00Z', '2026-12-30T13:10:00Z',
    'explicit_user_mark', '2026-12-30T13:10:00Z', '2026-12-30T13:10:00Z',
    'manual_tap', 'high', true, null::text
  );
  mark_id := (res->'status_event'->>'id')::uuid;
  if res->'status_event'->>'reason_code' is not null then
    raise exception 'A mark must store no reason; got %', res->'status_event'->>'reason_code';
  end if;

  -- 2. Unmark from the Timeline row stores its source and revises the mark.
  res := public.apply_occurrence_status_transition(
    '44720000-0000-4000-8000-000000000001', 'completed', mark_id,
    'unresolved', null, null,
    'explicit_user_correction', '2026-12-30T13:10:06Z', null,
    'manual_tap', 'high', false, 'unmark:timeline_row'
  );
  select reason_code into reason from public.occurrence_status_events where id = (res->'status_event'->>'id')::uuid;
  if reason is distinct from 'unmark:timeline_row'
    or res->'occurrence'->>'status' <> 'unresolved'
    or (res->'status_event'->>'revises_event_id')::uuid is distinct from mark_id then
    raise exception 'Expected an unmark:timeline_row correction of the mark; got %', res;
  end if;

  -- 3. Clear decision in a Behavior's review list stores its own source.
  res := public.apply_occurrence_status_transition(
    '44720000-0000-4000-8000-000000000002', 'unresolved', null,
    'not_completed', null, '2026-12-30T14:00:00Z',
    'explicit_user_mark', '2026-12-30T14:00:00Z', '2026-12-30T14:00:00Z',
    'manual_tap', 'high', true, null::text
  );
  res := public.apply_occurrence_status_transition(
    '44720000-0000-4000-8000-000000000002', 'not_completed', (res->'status_event'->>'id')::uuid,
    'unresolved', null, null,
    'explicit_user_correction', '2026-12-30T14:00:30Z', null,
    'manual_tap', 'high', false, 'unmark:behavior_review'
  );
  if res->'status_event'->>'reason_code' is distinct from 'unmark:behavior_review' then
    raise exception 'Expected unmark:behavior_review; got %', res->'status_event'->>'reason_code';
  end if;

  -- 4. The twelve-argument call is unchanged: a mark and an unmark both store null.
  res := public.apply_occurrence_status_transition(
    '44720000-0000-4000-8000-000000000003', 'unresolved', null,
    'completed', '2026-12-30T15:00:00Z', '2026-12-30T15:00:00Z',
    'explicit_user_mark', '2026-12-30T15:00:00Z', '2026-12-30T15:00:00Z',
    'manual_tap', 'high', true
  );
  mark_id := (res->'status_event'->>'id')::uuid;
  res := public.apply_occurrence_status_transition(
    '44720000-0000-4000-8000-000000000003', 'completed', mark_id,
    'unresolved', null, null,
    'explicit_user_correction', '2026-12-30T15:00:05Z', null,
    'manual_text', 'high', false
  );
  if res->'status_event'->>'reason_code' is not null or res->'occurrence'->>'status' <> 'unresolved' then
    raise exception 'The twelve-argument unmark must store no reason; got %', res;
  end if;

  -- 5. Refused, writing nothing: an unknown reason, and a reason on a mark.
  refused := false;
  begin
    perform public.apply_occurrence_status_transition(
      '44720000-0000-4000-8000-000000000003', 'unresolved', (res->'status_event'->>'id')::uuid,
      'completed', '2026-12-30T15:10:00Z', '2026-12-30T15:10:00Z',
      'explicit_user_correction', '2026-12-30T15:10:00Z', '2026-12-30T15:10:00Z',
      'manual_tap', 'high', true, 'unmark:timeline_row'
    );
  exception when sqlstate '22023' then refused := true;
  end;
  if not refused then raise exception 'A reason on a Completed mark must be refused.'; end if;

  refused := false;
  begin
    perform public.apply_occurrence_status_transition(
      '44720000-0000-4000-8000-000000000001', 'unresolved', (select id from public.occurrence_status_events
        where occurrence_id = '44720000-0000-4000-8000-000000000001' order by recorded_at desc limit 1),
      'unresolved', null, null, null, null, null, null, null, false, 'unmark:somewhere_else'
    );
  exception when sqlstate '22023' then refused := true;
  end;
  if not refused then raise exception 'An unknown unmark reason must be refused.'; end if;

  -- 6. An unmark that changes nothing appends no event, so it can carry no reason.
  refused := false;
  begin
    perform public.apply_occurrence_status_transition(
      '44720000-0000-4000-8000-000000000001', 'unresolved', (select id from public.occurrence_status_events
        where occurrence_id = '44720000-0000-4000-8000-000000000001' order by recorded_at desc limit 1),
      'unresolved', null, null, null, null, null, null, null, false, 'unmark:timeline_row'
    );
  exception when sqlstate '22023' then refused := true;
  end;
  if not refused then raise exception 'An unchanged status must refuse a reason.'; end if;

  if (select count(*) from public.occurrence_status_events
      where user_id = '44700000-0000-4000-8000-000000000001') <> 6 then
    raise exception 'Expected exactly six status events.';
  end if;
  if (select count(*) from public.occurrence_status_events
      where user_id = '44700000-0000-4000-8000-000000000001' and reason_code like 'unmark:%') <> 2 then
    raise exception 'Expected exactly two events with an unmark reason.';
  end if;
end $$;

reset role;

-- Grants: authenticated only, on both signatures.
do $$
declare
  fn regprocedure;
begin
  foreach fn in array array[
    'public.apply_occurrence_status_transition(uuid,text,uuid,text,timestamptz,timestamptz,text,timestamptz,timestamptz,text,text,boolean)'::regprocedure,
    'public.apply_occurrence_status_transition(uuid,text,uuid,text,timestamptz,timestamptz,text,timestamptz,timestamptz,text,text,boolean,text)'::regprocedure
  ] loop
    if not has_function_privilege('authenticated', fn, 'execute')
      or has_function_privilege('anon', fn, 'execute')
      or has_function_privilege('service_role', fn, 'execute') then
      raise exception 'Unexpected execute privileges on %', fn;
    end if;
  end loop;
end $$;

rollback;
