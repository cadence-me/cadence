-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/ticket-402-hosted-sync-fixes.sql
-- Ticket 402: hosted fixes for sync chaos simulator bugs B2, B4, B7, B27, B29, B30 and B37
-- (docs/qa/2026-12-09-sync-chaos-simulator.md). Each sync case runs a client change in a
-- rolled-back subtransaction, records the hosted diff as the plan a device would send,
-- then applies it through the real RPC as the signed-in user and checks the deferred
-- constraints. Everything rolls back.
\set ON_ERROR_STOP on

begin;

-- Ticket 405 raised the minimum writer contract to 14 and refuses reads below it. This
-- fixture checks what older contracts read and write, so it lowers the minimum writer to 8
-- and lets every contract read, for its own transaction (rolled back).
create or replace function cadence_private.account_sync_min_writer_contract()
returns integer language sql immutable set search_path = '' as $$ select 8 $$;
create or replace function cadence_private.account_sync_readable_contract(contract integer)
returns integer language sql stable set search_path = '' as $$ select contract $$;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
select ('40200000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
  'authenticated', 'authenticated', 'ticket-402-' || i || '@example.test',
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb
from generate_series(1, 12) i;

create table pg_temp.ids (name text primary key, id uuid not null);
create table pg_temp.cases (
  ordinal integer primary key,
  name text not null,
  owner uuid not null,
  request jsonb not null,
  expected_error text
);
grant select on pg_temp.cases to authenticated;
create table pg_temp.results (ordinal integer primary key, outcome text not null, sqlstate text);
grant insert, select on pg_temp.results to authenticated;

create function pg_temp.user_id(i integer)
returns uuid language sql immutable as $$
  select ('40200000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid
$$;

create function pg_temp.id(fixture_name text)
returns uuid language sql stable as $$
  select id from pg_temp.ids where name = fixture_name
$$;

-- A daily Behavior with the given times, through the web's create RPC.
create function pg_temp.create_behavior(owner uuid, title text, zone text, times time[])
returns uuid
language plpgsql
as $$
declare
  recorded_at timestamptz := clock_timestamp();
  entries jsonb;
  graph jsonb;
  snapshot jsonb;
begin
  select jsonb_agg(jsonb_build_object('id', null, 'kind', 'exact', 'preset', null,
      'start_time', t.start_time::text, 'end_time', null, 'sort_order', t.n - 1) order by t.n)
  into entries from unnest(times) with ordinality t(start_time, n);
  graph := jsonb_build_array(jsonb_build_object('id', null,
    'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1), 'sort_order', 0, 'time_entries', entries));
  snapshot := jsonb_build_object('category_id', null, 'location_text', null, 'where_kind', 'home',
    'schedule_graph', jsonb_build_array(jsonb_build_object(
      'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1), 'sort_order', 0,
      'time_entries', (select jsonb_agg(entry - 'id') from jsonb_array_elements(entries) entry))),
    'browser_reminder_enabled', true, 'email_reminder_enabled', false, 'reminder_offset_minutes', 0,
    'active', true, 'timezone', zone);
  perform set_config('request.jwt.claim.sub', owner::text, true);
  return (public.create_behavior_with_schedule_graph(
    jsonb_build_object('category_id', null, 'title', title, 'description', null,
      'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1),
      'scheduled_time', times[1]::text, 'timezone', zone, 'browser_reminder_enabled', true,
      'email_reminder_enabled', false, 'reminder_offset_minutes', 0, 'active', true, 'archived_at', null,
      'archive_notes', '[]'::jsonb, 'default_duration_minutes', null, 'end_date', null,
      'auto_archived_at', null, 'location_text', null, 'where_kind', 'home', 'created_at', recorded_at),
    jsonb_build_object('previous_title', null, 'next_title', title, 'previous_description', null,
      'next_description', null, 'changed_fields', jsonb_build_array('title'),
      'recorded_at', recorded_at, 'source', 'manual', 'reason', null),
    jsonb_build_object('event_kind', 'baseline', 'previous_configuration', null, 'next_configuration', snapshot,
      'changed_fields', '["category_id","location_text","where_kind","schedule_graph","browser_reminder_enabled","email_reminder_enabled","reminder_offset_minutes","active","timezone"]'::jsonb,
      'recorded_at', recorded_at, 'effective_at', recorded_at,
      'effective_local_date', (recorded_at at time zone zone)::date,
      'timezone', zone, 'source', 'manual', 'reason_code', 'behavior_created'),
    graph) ->> 'id')::uuid;
end;
$$;

create function pg_temp.slot(behavior uuid, at time)
returns uuid language sql stable as $$
  select id from public.behavior_schedule_slots where behavior_id = behavior and start_time = at
$$;

-- A generated future Occurrence carrying the Behavior's current configuration event.
create function pg_temp.occurrence(fixture_name text, behavior uuid, day date, at time, id uuid default gen_random_uuid())
returns uuid
language plpgsql
as $$
begin
  insert into public.occurrences (id, user_id, behavior_id, behavior_schedule_slot_id, behavior_configuration_event_id,
    scheduled_for, local_date, schedule_kind, schedule_start_time, status)
  select occurrence.id, b.user_id, b.id, pg_temp.slot(b.id, at), b.current_configuration_event_id,
    (day + at) at time zone b.timezone, day, 'exact', at, 'unresolved'
  from public.behaviors b where b.id = behavior;
  insert into pg_temp.ids values (fixture_name, occurrence.id);
  return occurrence.id;
end;
$$;

create function pg_temp.status_event(occurrence uuid, previous text, next text, revises uuid, id uuid)
returns uuid
language plpgsql
as $$
begin
  insert into public.occurrence_status_events (id, user_id, occurrence_id, behavior_id, previous_status, status,
    status_semantics, recorded_at, local_date, timezone, revises_event_id)
  select status_event.id, o.user_id, o.id, o.behavior_id, previous, next,
    case when revises is null then 'explicit_user_mark' else 'explicit_user_correction' end,
    clock_timestamp(), o.local_date, 'America/New_York', revises
  from public.occurrences o where o.id = occurrence;
  return status_event.id;
end;
$$;

create function pg_temp.sync_request(before_snapshot jsonb, writes jsonb, merged_fingerprint text, key text, contract integer)
returns jsonb language sql immutable as $$
  with plan as (
    select jsonb_build_object('writes', writes, 'mergedFingerprint', merged_fingerprint, 'conflicts', '[]'::jsonb) value
  )
  select jsonb_build_object(
    'schemaVersion', 1, 'idempotencyKey', key, 'contract', contract,
    'baselineFingerprint', before_snapshot ->> 'fingerprint', 'localFingerprint', before_snapshot ->> 'fingerprint',
    'hostedFingerprint', before_snapshot ->> 'fingerprint',
    'planFingerprint', encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(plan.value), 'UTF8'), 'sha256'), 'hex'),
    'plan', plan.value, 'attemptedAt', '2026-12-10T12:00:00.000000Z')
  from plan
$$;

-- Runs the client change in a rolled-back subtransaction and records the hosted diff as
-- the plan. A removed Occurrence's status history leaves with it (cascade), as a device's
-- plan carries only the Occurrence deletion.
create function pg_temp.prepare_case(ordinal integer, case_name text, owner uuid, contract integer, change text,
  expected_error text default null)
returns void
language plpgsql
as $$
declare
  before_snapshot jsonb;
  after_snapshot jsonb;
  writes jsonb;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);
  before_snapshot := public.read_account_sync_snapshot(contract);
  begin
    execute change;
    after_snapshot := public.read_account_sync_snapshot(contract);
    raise exception using errcode = 'CS001', message = 'Roll back the client change.';
  exception when sqlstate 'CS001' then null;
  end;
  select coalesce(jsonb_agg(w order by w ->> 'kind', w ->> 'id'), '[]'::jsonb) into writes
  from (
    select jsonb_build_object('kind', a.entity ->> 'kind', 'id', a.entity ->> 'id', 'operation', 'upsert',
      'expected', coalesce(b.entity -> 'value', 'null'::jsonb), 'value', a.entity -> 'value') w
    from jsonb_array_elements(after_snapshot -> 'entities') a(entity)
    left join jsonb_array_elements(before_snapshot -> 'entities') b(entity)
      on b.entity ->> 'kind' = a.entity ->> 'kind' and b.entity ->> 'id' = a.entity ->> 'id'
    where b.entity -> 'value' is distinct from a.entity -> 'value'
    union all
    select jsonb_build_object('kind', b.entity ->> 'kind', 'id', b.entity ->> 'id', 'operation', 'delete',
      'expected', b.entity -> 'value')
    from jsonb_array_elements(before_snapshot -> 'entities') b(entity)
    where b.entity ->> 'kind' <> 'status_event' and not exists (
      select 1 from jsonb_array_elements(after_snapshot -> 'entities') a(entity)
      where a.entity ->> 'kind' = b.entity ->> 'kind' and a.entity ->> 'id' = b.entity ->> 'id')
  ) planned(w);
  if jsonb_array_length(writes) = 0 then
    raise exception 'Case "%" planned no writes', case_name;
  end if;
  insert into pg_temp.cases values (ordinal, case_name, owner,
    pg_temp.sync_request(before_snapshot, writes, after_snapshot ->> 'fingerprint', md5(ordinal::text) || md5(case_name), contract),
    expected_error);
end;
$$;

-- A client timezone change of one Behavior: a revision event, then the row.
create function pg_temp.zone_change(behavior uuid, owner uuid)
returns text language sql stable as $$
  select format($c$
    select cadence_private.insert_behavior_configuration_event(%2$L, %1$L,
      cadence_private.current_behavior_configuration_snapshot(%2$L, %1$L),
      jsonb_set(cadence_private.current_behavior_configuration_snapshot(%2$L, %1$L), '{timezone}', '"Asia/Tokyo"'),
      jsonb_build_object('event_kind', 'revision',
        'previous_configuration', cadence_private.current_behavior_configuration_snapshot(%2$L, %1$L),
        'next_configuration', jsonb_set(cadence_private.current_behavior_configuration_snapshot(%2$L, %1$L), '{timezone}', '"Asia/Tokyo"'),
        'changed_fields', '["timezone"]'::jsonb, 'recorded_at', now(), 'effective_at', now(),
        'effective_local_date', (now() at time zone 'Asia/Tokyo')::date, 'timezone', 'Asia/Tokyo',
        'source', 'manual', 'reason_code', 'timezone_changed'));
    update public.behaviors set timezone = 'Asia/Tokyo' where id = %1$L;
  $c$, behavior, owner)
$$;

-- Fixtures.
do $$
declare
  owner uuid;
  day date := (now() at time zone 'America/New_York')::date + 5;
  b uuid;
  o uuid;
  first_event uuid;
begin
  -- B4: two times swap, then every time shifts by an hour; the 08:00 slot sorts first.
  owner := pg_temp.user_id(1);
  b := pg_temp.create_behavior(owner, 'Swap', 'America/New_York', array['09:00','10:00']::time[]);
  insert into pg_temp.ids values ('swap', b);
  perform pg_temp.occurrence('swap_09', b, day, '09:00');
  perform pg_temp.occurrence('swap_10', b, day, '10:00');
  owner := pg_temp.user_id(8);
  b := pg_temp.create_behavior(owner, 'Shift', 'America/New_York', array['08:00','09:00']::time[]);
  insert into pg_temp.ids values ('shift', b);
  update public.behavior_schedule_slots set id = '40200000-0000-4000-8000-0000000000a1' where id = pg_temp.slot(b, '08:00');
  update public.behavior_schedule_slots set id = '40200000-0000-4000-8000-0000000000a2' where id = pg_temp.slot(b, '09:00');
  perform pg_temp.occurrence('shift_08', b, day, '08:00', '40200000-0000-4000-8000-0000000000b1');
  perform pg_temp.occurrence('shift_09', b, day, '09:00', '40200000-0000-4000-8000-0000000000b2');

  -- B4: End now then Start again offline replaces a future Occurrence with a new row at the
  -- same identity.
  owner := pg_temp.user_id(2);
  b := pg_temp.create_behavior(owner, 'Restart', 'America/New_York', array['09:00']::time[]);
  insert into pg_temp.ids values ('restart', b);
  perform pg_temp.occurrence('restart_old', b, day, '09:00', '40200000-0000-4000-8000-0000000000c9');

  -- B4: an identity column moves while the start time stays. The row is parked, and the
  -- upsert must still write its start time back.
  owner := pg_temp.user_id(9);
  b := pg_temp.create_behavior(owner, 'Ranged', 'America/New_York', array['09:00']::time[]);
  perform pg_temp.occurrence('kept_start_kind', b, day, '09:00');
  owner := pg_temp.user_id(10);
  b := pg_temp.create_behavior(owner, 'Later day', 'America/New_York', array['09:00']::time[]);
  perform pg_temp.occurrence('kept_start_day', b, day, '09:00');
  -- Two rows each move a day later with their time kept; the first id lands on the day the
  -- second still holds until its own upsert.
  owner := pg_temp.user_id(11);
  b := pg_temp.create_behavior(owner, 'Day chain', 'America/New_York', array['09:00']::time[]);
  perform pg_temp.occurrence('chain_first', b, day, '09:00', '40200000-0000-4000-8000-0000000000d1');
  perform pg_temp.occurrence('chain_second', b, day + 1, '09:00', '40200000-0000-4000-8000-0000000000d2');

  -- B7: a mark and its correction, the correction's id sorting first.
  owner := pg_temp.user_id(3);
  b := pg_temp.create_behavior(owner, 'Marked', 'America/New_York', array['09:00']::time[]);
  insert into pg_temp.ids values ('marked', b);
  perform pg_temp.occurrence('marked_occurrence', b, day - 6, '09:00');

  -- B2: the Behavior moves to another zone with a new configuration event.
  owner := pg_temp.user_id(4);
  b := pg_temp.create_behavior(owner, 'Moved', 'America/New_York', array['09:00']::time[]);
  insert into pg_temp.ids values ('moved', b);
  perform pg_temp.occurrence('moved_current', b, day, '09:00');
  perform pg_temp.occurrence('moved_old', b, day + 1, '09:00');

  -- B30: a future Unresolved Occurrence after a tap and an undo, and every protected case.
  owner := pg_temp.user_id(5);
  b := pg_temp.create_behavior(owner, 'Rescheduled', 'America/New_York', array['09:00','18:00']::time[]);
  insert into pg_temp.ids values ('rescheduled', b);
  for o in select unnest(array[
    pg_temp.occurrence('undone_future', b, day, '09:00'),
    pg_temp.occurrence('undone_noted', b, day + 1, '09:00'),
    pg_temp.occurrence('undone_timed', b, day + 2, '09:00'),
    pg_temp.occurrence('completed_future', b, day + 3, '09:00')
  ]) loop
    first_event := pg_temp.status_event(o, 'unresolved', 'completed', null, gen_random_uuid());
    perform pg_temp.status_event(o, 'completed', 'unresolved', first_event, gen_random_uuid());
  end loop;
  update public.occurrences set note = 'Kept' where id = pg_temp.id('undone_noted');
  insert into public.occurrence_time_sessions (user_id, occurrence_id, behavior_id, started_at, stopped_at)
  values (owner, pg_temp.id('undone_timed'), b, now() - interval '1 hour', now());
  update public.occurrences set status = 'completed', completed_at = now(), status_marked_at = now()
  where id = pg_temp.id('completed_future');
  perform pg_temp.status_event(pg_temp.id('completed_future'), 'unresolved', 'completed',
    (select id from public.occurrence_status_events where occurrence_id = pg_temp.id('completed_future')
     order by recorded_at desc limit 1), gen_random_uuid());
  -- An opportunity row with status history stays permanent (remove_opportunity_occurrence's rule).
  insert into public.occurrences (id, user_id, behavior_id, behavior_configuration_event_id, scheduled_for, local_date,
    schedule_kind, schedule_start_time, status, origin, added_by)
  select gen_random_uuid(), owner, b, current_configuration_event_id, (day + time '12:00') at time zone timezone, day,
    'exact', '12:00', 'unresolved', 'opportunity', 'user'
  from public.behaviors where id = b
  returning id into o;
  insert into pg_temp.ids values ('undone_opportunity', o);
  first_event := pg_temp.status_event(o, 'unresolved', 'completed', null, gen_random_uuid());
  perform pg_temp.status_event(o, 'completed', 'unresolved', first_event, gen_random_uuid());

  -- B30: the same tap and undo on a row whose time has passed, on its own account.
  owner := pg_temp.user_id(12);
  b := pg_temp.create_behavior(owner, 'Removed earlier', 'America/New_York', array['09:00']::time[]);
  o := pg_temp.occurrence('undone_past', b, day - 10, '09:00');
  first_event := pg_temp.status_event(o, 'unresolved', 'completed', null, gen_random_uuid());
  perform pg_temp.status_event(o, 'completed', 'unresolved', first_event, gen_random_uuid());

  -- B7: a restore preview and the apply run that accepts it, the apply's id sorting first.
  owner := pg_temp.user_id(6);
  insert into pg_temp.ids values ('restore_user', owner);
end;
$$;

-- Sync cases.
do $$
declare
  contract integer := cadence_private.account_sync_current_contract();
begin
  -- B4.
  perform pg_temp.prepare_case(1, 'B4: two times swap, contract 8', pg_temp.user_id(1), 8, format($c$
    update public.behavior_schedule_slots set start_time = '23:59' where id = %1$L;
    update public.behavior_schedule_slots set start_time = '09:00' where id = %2$L;
    update public.behavior_schedule_slots set start_time = '10:00' where id = %1$L;
    update public.occurrences set schedule_start_time = '23:59' where id = %3$L;
    update public.occurrences set schedule_start_time = '09:00', scheduled_for = scheduled_for - interval '1 hour' where id = %4$L;
    update public.occurrences set schedule_start_time = '10:00', scheduled_for = scheduled_for + interval '1 hour' where id = %3$L;
  $c$, pg_temp.slot(pg_temp.id('swap'), '09:00'), pg_temp.slot(pg_temp.id('swap'), '10:00'),
    pg_temp.id('swap_09'), pg_temp.id('swap_10')));
  perform pg_temp.prepare_case(2, 'B4: every time shifts by an hour, current contract', pg_temp.user_id(8), contract, format($c$
    update public.behavior_schedule_slots set start_time = '10:00' where id = '40200000-0000-4000-8000-0000000000a2';
    update public.behavior_schedule_slots set start_time = '09:00' where id = '40200000-0000-4000-8000-0000000000a1';
    update public.occurrences set schedule_start_time = '10:00', scheduled_for = scheduled_for + interval '1 hour' where id = %1$L;
    update public.occurrences set schedule_start_time = '09:00', scheduled_for = scheduled_for + interval '1 hour' where id = %2$L;
  $c$, pg_temp.id('shift_09'), pg_temp.id('shift_08')));
  perform pg_temp.prepare_case(3, 'B4: End now then Start again', pg_temp.user_id(2), contract, format($c$
    with replaced as (delete from public.occurrences where id = %1$L returning *)
    insert into public.occurrences (id, user_id, behavior_id, behavior_schedule_slot_id, behavior_configuration_event_id,
      scheduled_for, local_date, schedule_kind, schedule_start_time, status)
    select '40200000-0000-4000-8000-0000000000c1', user_id, behavior_id, behavior_schedule_slot_id,
      behavior_configuration_event_id, scheduled_for, local_date, schedule_kind, schedule_start_time, status
    from replaced;
  $c$, pg_temp.id('restart_old')));

  perform pg_temp.prepare_case(14, 'B4: an exact time becomes a range with the same start', pg_temp.user_id(9), contract, format($c$
    update public.occurrences set schedule_kind = 'range', schedule_end_time = '10:00' where id = %1$L;
  $c$, pg_temp.id('kept_start_kind')));
  perform pg_temp.prepare_case(15, 'B4: a row moves two days later and keeps its time, contract 8', pg_temp.user_id(10), 8, format($c$
    update public.occurrences set local_date = local_date + 2, scheduled_for = scheduled_for + interval '2 days' where id = %1$L;
  $c$, pg_temp.id('kept_start_day')));
  perform pg_temp.prepare_case(16, 'B4: two rows each move a day later and keep their time', pg_temp.user_id(11), contract, $c$
    update public.occurrences set local_date = local_date + 1, scheduled_for = scheduled_for + interval '1 day'
    where id = '40200000-0000-4000-8000-0000000000d2';
    update public.occurrences set local_date = local_date + 1, scheduled_for = scheduled_for + interval '1 day'
    where id = '40200000-0000-4000-8000-0000000000d1';
  $c$);

  -- B7.
  perform pg_temp.prepare_case(4, 'B7: a correction whose id sorts before the mark it revises', pg_temp.user_id(3), contract, format($c$
    update public.occurrences set status = 'not_completed', status_marked_at = now() where id = %1$L;
    select pg_temp.status_event(%1$L, 'unresolved', 'completed', null, '40200000-0000-4000-8000-0000000000ff');
    select pg_temp.status_event(%1$L, 'completed', 'not_completed', '40200000-0000-4000-8000-0000000000ff',
      '40200000-0000-4000-8000-000000000001');
  $c$, pg_temp.id('marked_occurrence')));
  perform pg_temp.prepare_case(5, 'B7: an applied restore whose id sorts before its preview', pg_temp.user_id(6), contract, format($c$
    insert into public.behaviorlog_import_runs (id, user_id, bundle_format, bundle_fingerprint, import_mode, status)
    values ('40200000-0000-4000-8000-0000000000fe', %1$L, 'behaviorlog', repeat('a', 64), 'restore_preview', 'previewed');
    insert into public.behaviorlog_import_runs (id, user_id, bundle_format, bundle_fingerprint, import_mode, status,
      accepted_preview_run_id, accepted_preview_fingerprint, completed_at)
    values ('40200000-0000-4000-8000-000000000002', %1$L, 'behaviorlog', repeat('a', 64), 'restore_apply', 'applied',
      '40200000-0000-4000-8000-0000000000fe', repeat('b', 64), now());
  $c$, pg_temp.user_id(6)));

  -- B2: the moved Occurrence keeps the new current event the plan wrote. A moved row that
  -- keeps an older event still loses it (any schedule update clears captured lineage), so
  -- that plan differs from its merge. Failing cases of one account run before its applied one.
  perform pg_temp.prepare_case(6, 'B2: a moved row that keeps an older event loses it', pg_temp.user_id(4), contract,
    pg_temp.zone_change(pg_temp.id('moved'), pg_temp.user_id(4)) || format($c$
    update public.occurrences set scheduled_for = (local_date + schedule_start_time) at time zone 'Asia/Tokyo'
      where id = %1$L;
    update public.occurrences set behavior_configuration_event_id = %2$L where id = %1$L;
    $c$, pg_temp.id('moved_old'), (select current_configuration_event_id from public.behaviors where id = pg_temp.id('moved'))),
    'The hosted synchronization result differs from the accepted merge.');
  perform pg_temp.prepare_case(7, 'B2: a timezone move keeps the new configuration event', pg_temp.user_id(4), contract,
    pg_temp.zone_change(pg_temp.id('moved'), pg_temp.user_id(4)) || format($c$
    update public.occurrences set scheduled_for = (local_date + schedule_start_time) at time zone 'Asia/Tokyo'
      where id = %1$L;
    update public.occurrences o set behavior_configuration_event_id = b.current_configuration_event_id
      from public.behaviors b where o.id = %1$L and b.id = o.behavior_id;
    $c$, pg_temp.id('moved_current')));

  -- B30 (D39).
  perform pg_temp.prepare_case(13, 'B30: a future tapped and undone Occurrence leaves with its history', pg_temp.user_id(5), contract,
    format('delete from public.occurrences where id = %L', pg_temp.id('undone_future')));
  -- Generation judged the row future when a device removed it; the delete arrives after
  -- the row's time and must still apply, or that device could never sync again.
  perform pg_temp.prepare_case(8, 'B30: a delete decided earlier still applies after the row''s time', pg_temp.user_id(12), contract,
    format('delete from public.occurrences where id = %L', pg_temp.id('undone_past')));
  perform pg_temp.prepare_case(9, 'B30: a future Occurrence with a Note stays', pg_temp.user_id(5), contract,
    format('delete from public.occurrences where id = %L', pg_temp.id('undone_noted')),
    'An Occurrence with a Note, status history, tracked time, or resolved status is protected from synchronization deletion.');
  perform pg_temp.prepare_case(10, 'B30: a future Occurrence with tracked time stays', pg_temp.user_id(5), contract,
    format('delete from public.occurrences where id = %L', pg_temp.id('undone_timed')),
    'An Occurrence with a Note, status history, tracked time, or resolved status is protected from synchronization deletion.');
  perform pg_temp.prepare_case(11, 'B30: a future Completed Occurrence stays', pg_temp.user_id(5), contract,
    format('delete from public.occurrences where id = %L', pg_temp.id('completed_future')),
    'An Occurrence with a Note, status history, tracked time, or resolved status is protected from synchronization deletion.');
  perform pg_temp.prepare_case(12, 'B30: an opportunity Occurrence with status history stays', pg_temp.user_id(5), contract,
    format('delete from public.occurrences where id = %L', pg_temp.id('undone_opportunity')),
    'An Occurrence with a Note, status history, tracked time, or resolved status is protected from synchronization deletion.');
end;
$$;

-- Case 6 must plan a lineage the server will not keep: the moved row keeps the old event.
do $$
begin
  if not exists (
    select 1 from pg_temp.cases c, jsonb_array_elements(c.request #> '{plan,writes}') w
    where c.ordinal = 6 and w ->> 'id' = pg_temp.id('moved_old')::text
      and w #>> '{value,behavior_configuration_event_id}' = w #>> '{expected,behavior_configuration_event_id}'
      and w #> '{value,scheduled_for}' is distinct from w #> '{expected,scheduled_for}'
  ) then
    raise exception 'Case 6 does not move a row that keeps an older event';
  end if;
end;
$$;

set local role authenticated;
do $$
declare
  sync_case record;
  applied jsonb;
begin
  for sync_case in select * from pg_temp.cases order by ordinal loop
    perform set_config('request.jwt.claim.sub', sync_case.owner::text, true);
    set constraints all deferred;
    begin
      applied := public.apply_account_sync_plan(sync_case.request);
      set constraints all immediate;
      if applied ->> 'status' <> 'applied' or applied ->> 'fingerprint' <> sync_case.request #>> '{plan,mergedFingerprint}' then
        raise exception 'Case "%" returned the wrong result', sync_case.name;
      end if;
      insert into pg_temp.results values (sync_case.ordinal, 'applied', null);
    exception when others then
      insert into pg_temp.results values (sync_case.ordinal, sqlerrm, sqlstate);
    end;
  end loop;
  set constraints all deferred;
end;
$$;
reset role;

do $$
declare
  failure record;
begin
  for failure in
    select c.name, c.expected_error, r.outcome, r.sqlstate from pg_temp.cases c join pg_temp.results r using (ordinal)
    where r.outcome is distinct from coalesce(c.expected_error, 'applied')
      or (c.expected_error is not null and r.sqlstate <> 'P0001')
    order by c.ordinal
  loop
    raise exception 'Case "%": expected %, got % (%)', failure.name,
      coalesce(failure.expected_error, 'applied'), failure.outcome, failure.sqlstate;
  end loop;
  if (select count(*) from pg_temp.results) <> (select count(*) from pg_temp.cases) then
    raise exception 'A sync case did not run';
  end if;

  -- B4 end states.
  if (select start_time from public.behavior_schedule_slots where id = '40200000-0000-4000-8000-0000000000a1') <> '09:00'
    or (select schedule_start_time from public.occurrences where id = pg_temp.id('swap_09')) <> '10:00'
    or exists (select 1 from public.occurrences where id = pg_temp.id('restart_old'))
    or not exists (select 1 from public.occurrences where id = '40200000-0000-4000-8000-0000000000c1')
  then
    raise exception 'A B4 case did not reach its final state';
  end if;
  -- B4: no row keeps a parked sub-second start time.
  if exists (select 1 from public.occurrences where user_id::text like '40200000-%' and extract(second from schedule_start_time) <> 0)
    or exists (select 1 from public.behavior_schedule_slots where user_id::text like '40200000-%' and extract(second from start_time) <> 0)
    or (select schedule_start_time from public.occurrences where id = pg_temp.id('kept_start_kind')) <> '09:00'
    or (select schedule_start_time from public.occurrences where id = pg_temp.id('kept_start_day')) <> '09:00'
    or (select local_date from public.occurrences where id = pg_temp.id('chain_first'))
      <> (select local_date - 1 from public.occurrences where id = pg_temp.id('chain_second'))
  then
    raise exception 'B4: a parked row did not get its planned start time back';
  end if;
  -- B2: the moved Occurrence keeps the new current event.
  if (select o.behavior_configuration_event_id from public.occurrences o where o.id = pg_temp.id('moved_current'))
    is distinct from (select current_configuration_event_id from public.behaviors where id = pg_temp.id('moved'))
  then
    raise exception 'B2: the moved Occurrence lost its configuration event';
  end if;
  -- B30: the undone rows and their history left; every protected row stayed.
  if exists (select 1 from public.occurrence_status_events
      where occurrence_id in (pg_temp.id('undone_future'), pg_temp.id('undone_past')))
    or exists (select 1 from public.occurrences where id in (pg_temp.id('undone_future'), pg_temp.id('undone_past')))
    or (select count(*) from public.occurrences where id in (pg_temp.id('undone_noted'),
      pg_temp.id('undone_timed'), pg_temp.id('completed_future'), pg_temp.id('undone_opportunity'))) <> 4
  then
    raise exception 'B30: the deletion guard removed or kept the wrong rows';
  end if;
end;
$$;

-- B27, B29, B37: the routine check on the committed state, outside sync.
create function pg_temp.item(id uuid, title text, parent_id uuid, inherits boolean, metadata jsonb, slot_times time[],
                             slot_ids uuid[] default '{}')
returns jsonb language plpgsql as $$
declare
  rule jsonb := '{"frequency":"daily","interval":1}';
  slots jsonb;
  snapshot_slots jsonb;
  config jsonb;
  fields text[] := array['category_id','location_text','where_kind','schedule_graph',
    'browser_reminder_enabled','email_reminder_enabled','reminder_offset_minutes','active',
    'timezone','end','pause','is_opportunity','parent_behavior_id','inherit_parent_schedule'];
begin
  select jsonb_agg(value || jsonb_build_object('id',slot_ids[n]) order by n), jsonb_agg(value order by n)
  into slots, snapshot_slots
  from unnest(slot_times) with ordinality t(start_time,n)
  cross join lateral (select jsonb_build_object('kind','exact','preset',null,'start_time', start_time::text,
    'end_time',null,'sort_order',n - 1) as value) s;
  config := jsonb_build_object('category_id',null,'location_text',null,'where_kind',null,
    'schedule_graph',jsonb_build_array(jsonb_build_object('recurrence_rule',rule,'sort_order',0,'time_entries',snapshot_slots)),
    'browser_reminder_enabled',true,'email_reminder_enabled',false,'reminder_offset_minutes',0,'active',true,
    'timezone','UTC','end',null,'pause',null,'is_opportunity',false,'parent_behavior_id',parent_id,'inherit_parent_schedule',inherits);
  if metadata is not null then
    config := config || jsonb_build_object('routine_schedule',metadata);
    fields := array_append(fields,'routine_schedule');
  end if;
  return jsonb_build_object('behavior_payload',jsonb_build_object('id',id,'title',title,'scheduled_time',slot_times[1],
    'recurrence_rule',rule,'timezone','UTC','active',true,
    'browser_reminder_enabled',true,'email_reminder_enabled',false,'reminder_offset_minutes',0,
    'parent_behavior_id',parent_id,'inherit_parent_schedule',inherits,'routine_schedule',metadata),
    'definition_event_plan',jsonb_build_object('next_title',title,'changed_fields',array['title'],'source','manual','recorded_at',now()),
    'configuration_event_plan',jsonb_build_object('event_kind','baseline','previous_configuration',null,
      'next_configuration',config,'changed_fields',fields,'recorded_at',now(),'effective_at',now(),
      'effective_local_date',(now() at time zone 'UTC')::date,'timezone','UTC','source','manual','reason_code','behavior_created'),
    'schedule_graph',jsonb_build_array(jsonb_build_object('id',null,'recurrence_rule',rule,'sort_order',0,'time_entries',slots)));
end $$;

-- Runs a statement, checks the deferred constraints, and returns the outcome; the
-- statement's effects remain only when it succeeds.
create function pg_temp.outcome(statement text)
returns text language plpgsql as $$
begin
  set constraints all deferred;
  begin
    execute statement;
    set constraints all immediate;
  exception when others then
    set constraints all deferred;
    return sqlstate || ' ' || sqlerrm;
  end;
  set constraints all deferred;
  return 'ok';
end $$;

do $$
declare
  owner uuid := pg_temp.user_id(7);
  p uuid := '40200000-0000-4000-8000-000000000d01';
  c uuid := '40200000-0000-4000-8000-000000000d02';
  d uuid := '40200000-0000-4000-8000-000000000d03';
  morning uuid := '40200000-0000-4000-8000-000000000d04';
  routine jsonb := jsonb_build_object('kind','parent','times',jsonb_build_array(jsonb_build_object('name','Morning','slotId',morning)));
  step jsonb := jsonb_build_object('kind','follow','slotIds',array[morning]);
  result text;
begin
  perform set_config('request.jwt.claim.sub', owner::text, true);
  perform public.create_behavior_group_with_schedule_graphs(jsonb_build_array(
    pg_temp.item(p,'Morning routine',null,false,routine,array['08:00']::time[],array[morning]),
    pg_temp.item(c,'Stretch',p,true,step,array['08:00']::time[]),
    pg_temp.item(d,'Floss',p,true,step,array['08:00']::time[])));
  if pg_temp.outcome('select 1') <> 'ok' then raise exception 'The routine fixture is inconsistent'; end if;

  -- B27: a shared time that moves without its followers (only schedule rows change).
  result := pg_temp.outcome(format('update public.behavior_schedule_slots set start_time = %L where id = %L', '09:00', morning));
  if result <> 'P0001 The shared time and its followers must be updated together.' then
    raise exception 'B27/B29: a parent time change without its followers gave %', result;
  end if;
  -- B27: a follower time that moves without its parent.
  result := pg_temp.outcome(format('update public.behavior_schedule_slots set start_time = %L where behavior_id = %L', '09:00', c));
  if result <> 'P0001 A selected shared time changed before this child was saved.' then
    raise exception 'B27/B29: a follower time change without its parent gave %', result;
  end if;
  -- B27: a follower's recurrence that no longer matches.
  result := pg_temp.outcome(format($s$update public.behavior_schedules set recurrence_rule = '{"frequency":"weekly","daysOfWeek":[1]}' where behavior_id = %L$s$, c));
  if result <> 'P0001 A selected shared time changed before this child was saved.' then
    raise exception 'B27: a follower recurrence change without its parent gave %', result;
  end if;
  -- B27: a shared time removed while its routine still names it.
  result := pg_temp.outcome(format('delete from public.behavior_schedule_slots where id = %L', morning));
  if result not like '23514 %' then
    raise exception 'B27: removing a named shared time gave %', result;
  end if;
  -- The whole routine moving together is accepted.
  result := pg_temp.outcome(format('update public.behavior_schedule_slots set start_time = %L where behavior_id in (%L, %L, %L)',
    '09:00', p, c, d));
  if result <> 'ok' then raise exception 'B27: a routine that moved together gave %', result; end if;

  -- B37: a timezone change moves active Behaviors only; an archived step keeps its zone, and
  -- a later save of the routine (which refused with 40001 before) passes.
  result := pg_temp.outcome(format($s$
    update public.behaviors set active = false, archived_at = now() where id = %3$L;
    update public.behaviors set timezone = 'Europe/Madrid' where id in (%1$L, %2$L);
    update public.behaviors set routine_schedule = routine_schedule where id = %1$L;
  $s$, p, c, d));
  if result <> 'ok' then raise exception 'B37: a timezone change with an archived step gave %', result; end if;
  -- Restoring that step in its old zone is checked again.
  result := pg_temp.outcome(format('update public.behaviors set active = true, archived_at = null where id = %L', d));
  if result <> 'P0001 A selected shared time changed before this child was saved.' then
    raise exception 'B37: restoring a step in another zone gave %', result;
  end if;
  result := pg_temp.outcome(format($s$update public.behaviors set active = true, archived_at = null, timezone = 'Europe/Madrid' where id = %L$s$, d));
  if result <> 'ok' then raise exception 'B37: restoring a step in its parent''s zone gave %', result; end if;
end;
$$;

-- B30: the delete guard no longer reads status history for a future scheduled row, and
-- 40001 is gone from the routine check.
do $$
begin
  if pg_get_functiondef('cadence_private.verify_behavior_routine(uuid,uuid)'::regprocedure) like '%40001%'
    or pg_get_functiondef('cadence_private.check_behavior_routine_schedule()'::regprocedure) like '%40001%'
  then
    raise exception 'B29: a routine refusal still uses SQLSTATE 40001';
  end if;
end;
$$;

rollback;
