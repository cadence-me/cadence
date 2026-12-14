-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/ticket-405-time-session-deletes.sql
-- Ticket 405 (B21): migration 20261210180833. Resetting an Occurrence's tracked time on one
-- device deletes its time sessions; apply_account_sync_plan now accepts those deletes
-- (time_session is no longer a protected delete), and the Occurrence stays. An Occurrence
-- that still has time sessions is still not deleted. A pending reminder nothing claimed or
-- sent may leave without its Occurrence (a store regenerated it); any other reminder may
-- not. The default duration is outside configuration history: a write that changes only it
-- needs no configuration event, and one that also changes a configuration column still
-- does. The contract is 14. Everything rolls back.
\set ON_ERROR_STOP on

begin;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('40500000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ticket-405@example.invalid', '{}', '{}');

create function pg_temp.create_behavior(title text)
returns uuid
language plpgsql
as $$
declare
  recorded_at timestamptz := clock_timestamp();
  graph jsonb := jsonb_build_array(jsonb_build_object(
    'id', null, 'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1), 'sort_order', 0,
    'time_entries', jsonb_build_array(jsonb_build_object('id', null, 'kind', 'exact', 'preset', null,
      'start_time', '09:00:00', 'end_time', null, 'sort_order', 0))));
  snapshot jsonb := jsonb_build_object('category_id', null, 'location_text', null, 'where_kind', null,
    'schedule_graph', graph #- '{0,id}' #- '{0,time_entries,0,id}', 'browser_reminder_enabled', true,
    'email_reminder_enabled', false, 'reminder_offset_minutes', 0, 'active', true, 'timezone', 'America/New_York');
begin
  return (public.create_behavior_with_schedule_graph(
    jsonb_build_object('category_id', null, 'title', title, 'description', null,
      'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1),
      'scheduled_time', '09:00:00', 'timezone', 'America/New_York', 'browser_reminder_enabled', true,
      'email_reminder_enabled', false, 'reminder_offset_minutes', 0, 'active', true, 'archived_at', null,
      'archive_notes', '[]'::jsonb, 'default_duration_minutes', null, 'end_date', null,
      'auto_archived_at', null, 'location_text', null, 'where_kind', null, 'created_at', recorded_at),
    jsonb_build_object('previous_title', null, 'next_title', title, 'previous_description', null,
      'next_description', null, 'changed_fields', jsonb_build_array('title'),
      'recorded_at', recorded_at, 'source', 'manual', 'reason', null),
    jsonb_build_object('event_kind', 'baseline', 'previous_configuration', null, 'next_configuration', snapshot,
      'changed_fields', '["category_id","location_text","where_kind","schedule_graph","browser_reminder_enabled","email_reminder_enabled","reminder_offset_minutes","active","timezone"]'::jsonb,
      'recorded_at', recorded_at, 'effective_at', recorded_at,
      'effective_local_date', (recorded_at at time zone 'America/New_York')::date,
      'timezone', 'America/New_York', 'source', 'manual', 'reason_code', 'behavior_created'),
    graph) ->> 'id')::uuid;
end;
$$;

create function pg_temp.sync_payload(contract integer, snapshot jsonb, writes jsonb, merged_entities jsonb, key text)
returns jsonb language sql immutable as $$
  with plan as (
    select jsonb_build_object('writes', writes, 'mergedFingerprint',
      cadence_private.account_sync_fingerprint(merged_entities), 'conflicts', '[]'::jsonb) value
  )
  select jsonb_build_object(
    'schemaVersion', 1, 'idempotencyKey', key, 'contract', contract,
    'baselineFingerprint', snapshot ->> 'fingerprint', 'localFingerprint', snapshot ->> 'fingerprint',
    'hostedFingerprint', snapshot ->> 'fingerprint',
    'planFingerprint', encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(plan.value), 'UTF8'), 'sha256'), 'hex'),
    'plan', plan.value, 'attemptedAt', '2026-12-10T12:00:00.000000Z'
  )
  from plan
$$;

-- The snapshot's entities with each listed change applied: a value replaces or appends, a
-- null value removes.
create function pg_temp.merged(snapshot jsonb, changes jsonb)
returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(entity order by entity ->> 'kind' collate "C", entity ->> 'id' collate "C"), '[]'::jsonb) from (
    select coalesce((select change from jsonb_array_elements(changes) change
      where change ->> 'kind' = original ->> 'kind' and change ->> 'id' = original ->> 'id'), original) entity
    from jsonb_array_elements(snapshot -> 'entities') original
    union all
    select change from jsonb_array_elements(changes) change
    where not exists (select 1 from jsonb_array_elements(snapshot -> 'entities') original
      where change ->> 'kind' = original ->> 'kind' and change ->> 'id' = original ->> 'id')
  ) rows
  where entity -> 'value' <> 'null'::jsonb
$$;

-- One entity's value in a snapshot, or null.
create function pg_temp.entity(snapshot jsonb, kind text, id text)
returns jsonb language sql immutable as $$
  select entity -> 'value' from jsonb_array_elements(snapshot -> 'entities') entity
  where entity ->> 'kind' = kind and entity ->> 'id' = id
$$;

grant execute on function pg_temp.sync_payload(integer, jsonb, jsonb, jsonb, text) to authenticated;
grant execute on function pg_temp.merged(jsonb, jsonb) to authenticated;
grant execute on function pg_temp.entity(jsonb, text, text) to authenticated;

create table pg_temp.ids (name text primary key, id uuid not null);
grant select, insert on pg_temp.ids to authenticated;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"40500000-0000-4000-8000-000000000001","role":"authenticated"}', true);
insert into pg_temp.ids values ('read', pg_temp.create_behavior('Read')), ('occurrence', gen_random_uuid()), ('session', gen_random_uuid()),
  ('pending', gen_random_uuid()), ('failed', gen_random_uuid()), ('claimed', gen_random_uuid());
reset role;

-- An opportunity Occurrence with 30 minutes of tracked time.
insert into public.occurrences (id, user_id, behavior_id, behavior_configuration_event_id, scheduled_for, local_date,
  schedule_kind, schedule_start_time, status, origin, added_by)
select (select id from pg_temp.ids where name = 'occurrence'), user_id, id, current_configuration_event_id,
  timestamptz '2026-12-10 17:00:00+00', date '2026-12-10', 'exact', '12:00', 'unresolved', 'opportunity', 'user'
from public.behaviors where id = (select id from pg_temp.ids where name = 'read');
insert into public.occurrence_time_sessions (id, user_id, occurrence_id, behavior_id, started_at, stopped_at)
select (select id from pg_temp.ids where name = 'session'), '40500000-0000-4000-8000-000000000001',
  (select id from pg_temp.ids where name = 'occurrence'), (select id from pg_temp.ids where name = 'read'),
  timestamptz '2026-12-10 11:00:00+00', timestamptz '2026-12-10 11:30:00+00';
insert into public.reminder_deliveries (id, user_id, occurrence_id, channel, scheduled_send_at, status, error)
select (select id from pg_temp.ids where name = state), '40500000-0000-4000-8000-000000000001',
  (select id from pg_temp.ids where name = 'occurrence'), 'browser_push', send_at, state, case when state = 'failed' then 'error' end
from (values ('pending', timestamptz '2026-12-10 16:50:00+00'), ('failed', timestamptz '2026-12-10 16:40:00+00')) reminder(state, send_at);
-- Claimed by the reminder job (processing_started_at set), not sent yet.
insert into public.reminder_deliveries (id, user_id, occurrence_id, channel, scheduled_send_at, status, processing_started_at)
select (select id from pg_temp.ids where name = 'claimed'), '40500000-0000-4000-8000-000000000001',
  (select id from pg_temp.ids where name = 'occurrence'), 'email', timestamptz '2026-12-10 16:50:00+00', 'pending', timestamptz '2026-12-10 16:50:01+00';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"40500000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  b uuid := (select id from pg_temp.ids where name = 'read');
  o uuid := (select id from pg_temp.ids where name = 'occurrence');
  session_id uuid := (select id from pg_temp.ids where name = 'session');
  snapshot jsonb;
  session jsonb;
  occurrence jsonb;
  behavior jsonb;
  changed jsonb;
  refused boolean := false;
  kept text;
begin
  -- Ticket 410 (contract 15) moved the current contract on; this fixture needs contract 14's rules.
  if cadence_private.account_sync_current_contract() < 14 then
    raise exception 'Expected account sync contract 14 or later, found %.', cadence_private.account_sync_current_contract();
  end if;
  if cadence_private.account_sync_min_writer_contract() <> 14 then
    raise exception 'Expected the minimum writer contract 14, found %.', cadence_private.account_sync_min_writer_contract();
  end if;

  -- A build below the writer floor cannot complete a sync round, so its read is refused too, with
  -- the message the Mac maps to "Update Cadence"; the pre-contract read (no argument) as well.
  for kept in select unnest(array['13', 'legacy']) loop
    refused := false;
    begin
      if kept = 'legacy' then perform public.read_account_sync_snapshot(); else perform public.read_account_sync_snapshot(13); end if;
    exception when others then
      refused := sqlerrm = 'Update Cadence before synchronizing account data.' and sqlstate = '22023';
    end;
    if not refused then
      raise exception 'A % read below the writer floor was not refused.', kept;
    end if;
  end loop;
  refused := false;
  begin
    perform public.read_account_sync_snapshot(cadence_private.account_sync_current_contract() + 1);
  exception when others then
    refused := sqlerrm = 'The account synchronization contract is not supported.';
  end;
  if not refused then
    raise exception 'A read above the current contract was not refused as unsupported.';
  end if;

  -- An Occurrence that still has tracked time is not deleted.
  snapshot := public.read_account_sync_snapshot(14);
  occurrence := pg_temp.entity(snapshot, 'occurrence', o::text);
  begin
    perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
        'kind', 'occurrence', 'id', o::text, 'operation', 'delete', 'expected', occurrence)),
      pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'occurrence', 'id', o::text, 'value', null))),
      repeat('4', 64)));
  exception when others then
    refused := sqlerrm = 'An Occurrence with a Note, status history, tracked time, or resolved status is protected from synchronization deletion.';
  end;
  if not refused or not exists (select 1 from public.occurrences where id = o) then
    raise exception 'An Occurrence with tracked time was deleted during synchronization.';
  end if;

  -- Resetting tracked time on a device: the time session delete applies, the Occurrence stays.
  snapshot := public.read_account_sync_snapshot(14);
  session := pg_temp.entity(snapshot, 'time_session', session_id::text);
  if session is null then
    raise exception 'Contract 14 does not read the time session.';
  end if;
  perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
      'kind', 'time_session', 'id', session_id::text, 'operation', 'delete', 'expected', session)),
    pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'time_session', 'id', session_id::text, 'value', null))),
    repeat('5', 64)));
  if exists (select 1 from public.occurrence_time_sessions where id = session_id) then
    raise exception 'The time session delete did not apply.';
  end if;
  if not exists (select 1 from public.occurrences where id = o) then
    raise exception 'Deleting a time session removed its Occurrence.';
  end if;

  -- A pending reminder leaves on its own; a failed or claimed one leaves only with its Occurrence.
  snapshot := public.read_account_sync_snapshot(14);
  for kept in select unnest(array['failed', 'claimed']) loop
    refused := false;
    begin
      perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
          'kind', 'reminder_delivery', 'id', (select id from pg_temp.ids where name = kept)::text, 'operation', 'delete',
          'expected', pg_temp.entity(snapshot, 'reminder_delivery', (select id from pg_temp.ids where name = kept)::text))),
        pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'reminder_delivery', 'id', (select id from pg_temp.ids where name = kept)::text, 'value', null))),
        repeat(case kept when 'failed' then '7' else '9' end, 64)));
    exception when others then
      refused := sqlerrm = 'A reminder can be deleted only with its Occurrence.';
    end;
    if not refused then
      raise exception 'A % reminder left without its Occurrence.', kept;
    end if;
  end loop;
  perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
      'kind', 'reminder_delivery', 'id', (select id from pg_temp.ids where name = 'pending')::text, 'operation', 'delete',
      'expected', pg_temp.entity(snapshot, 'reminder_delivery', (select id from pg_temp.ids where name = 'pending')::text))),
    pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'reminder_delivery', 'id', (select id from pg_temp.ids where name = 'pending')::text, 'value', null))),
    repeat('8', 64)));
  if exists (select 1 from public.reminder_deliveries where id = (select id from pg_temp.ids where name = 'pending'))
    or not exists (select 1 from public.occurrences where id = o) then
    raise exception 'The pending reminder delete did not apply alone.';
  end if;

  -- The default duration, the archive notes and the automatic-archive stamp are outside
  -- configuration history (the web saves them without an event). A write that changes only
  -- the default duration applies without a configuration event.
  snapshot := public.read_account_sync_snapshot(14);
  behavior := pg_temp.entity(snapshot, 'behavior', b::text);
  changed := behavior || jsonb_build_object('default_duration_minutes', 45);
  perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
      'kind', 'behavior', 'id', b::text, 'operation', 'upsert', 'expected', behavior, 'value', changed)),
    pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'behavior', 'id', b::text, 'value', changed))),
    repeat('a', 64)));
  if (select default_duration_minutes from public.behaviors where id = b) is distinct from 45 then
    raise exception 'A default duration write without a configuration event did not apply.';
  end if;

  -- The same write with a configuration column riding along still needs its event.
  snapshot := public.read_account_sync_snapshot(14);
  behavior := pg_temp.entity(snapshot, 'behavior', b::text);
  changed := behavior || jsonb_build_object('default_duration_minutes', 60, 'reminder_offset_minutes', 15);
  refused := false;
  begin
    perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
        'kind', 'behavior', 'id', b::text, 'operation', 'upsert', 'expected', behavior, 'value', changed)),
      pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'behavior', 'id', b::text, 'value', changed))),
      repeat('b', 64)));
  exception when others then
    refused := sqlerrm = 'A Behavior configuration change requires append-only configuration history.';
    if not refused then raise; end if;
  end;
  if not refused or (select default_duration_minutes from public.behaviors where id = b) is distinct from 45 then
    raise exception 'A configuration change riding along with the default duration applied without its event.';
  end if;

  -- Behaviors and import rows stay protected.
  snapshot := public.read_account_sync_snapshot(14);
  refused := false;
  begin
    perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
        'kind', 'behavior', 'id', b::text, 'operation', 'delete', 'expected', pg_temp.entity(snapshot, 'behavior', b::text))),
      pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'behavior', 'id', b::text, 'value', null))),
      repeat('6', 64)));
  exception when others then
    refused := sqlerrm = 'Synchronization preserves protected product and provenance rows.';
  end;
  if not refused then
    raise exception 'A Behavior delete applied during synchronization.';
  end if;
end;
$$;

reset role;
rollback;
