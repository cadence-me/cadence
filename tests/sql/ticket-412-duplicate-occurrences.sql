-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/ticket-412-duplicate-occurrences.sql
-- Ticket 412 (B8): two copies of one scheduled Occurrence that both hold data are one
-- Occurrence. The merge keeps the account's copy, so the account never deletes a twin:
-- the Mac's twin's rows reach it as new rows on the kept Occurrence (a status event with
-- its id unchanged and no predecessor, a second first mark), which apply_account_sync_plan
-- already accepts. No migration changes the account: an Occurrence that holds data is still
-- never deleted by a plan, even one that carries its rows to a same-identity Occurrence.
-- Everything rolls back.
\set ON_ERROR_STOP on

begin;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
values ('41200000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ticket-412@example.invalid', '{}', '{}');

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
select set_config('request.jwt.claims', '{"sub":"41200000-0000-4000-8000-000000000001","role":"authenticated"}', true);
insert into pg_temp.ids values ('read', pg_temp.create_behavior('Read')), ('kept', gen_random_uuid()), ('kept-mark', gen_random_uuid()),
  ('mac-mark', gen_random_uuid()), ('noted', gen_random_uuid()), ('twin', gen_random_uuid());
reset role;

-- The account's copy of 2026-12-10 09:00, marked Completed on the web, and a noted
-- Occurrence on 2026-12-11.
insert into public.occurrences (id, user_id, behavior_id, behavior_configuration_event_id, scheduled_for, local_date,
  schedule_kind, schedule_start_time, status, completed_at, status_marked_at, note, origin, added_by)
select (select id from pg_temp.ids where name = name_), user_id, id, current_configuration_event_id, scheduled, day,
  'exact', '09:00', status_, marked, marked, note_, 'scheduled', null
from public.behaviors,
  (values ('kept', timestamptz '2026-12-10 14:00:00+00', date '2026-12-10', 'completed', timestamptz '2026-12-10 13:30:00+00', null::text),
          ('noted', timestamptz '2026-12-11 14:00:00+00', date '2026-12-11', 'unresolved', null, 'from the web')) planned(name_, scheduled, day, status_, marked, note_)
where id = (select id from pg_temp.ids where name = 'read');
update public.occurrences set completed_at = null, status_marked_at = null where id = (select id from pg_temp.ids where name = 'noted');
insert into public.occurrence_status_events (id, user_id, occurrence_id, behavior_id, revises_event_id, previous_status, status,
  status_semantics, source_capture_method, source_confidence, local_date, timezone, recorded_at, effective_at)
select (select id from pg_temp.ids where name = 'kept-mark'), '41200000-0000-4000-8000-000000000001',
  (select id from pg_temp.ids where name = 'kept'), (select id from pg_temp.ids where name = 'read'), null, 'unresolved', 'completed',
  'explicit_user_mark', 'manual_tap', 'high', date '2026-12-10', 'America/New_York', timestamptz '2026-12-10 13:30:00+00', timestamptz '2026-12-10 13:30:00+00';

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"41200000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  kept uuid := (select id from pg_temp.ids where name = 'kept');
  noted uuid := (select id from pg_temp.ids where name = 'noted');
  twin uuid := (select id from pg_temp.ids where name = 'twin');
  mac_mark uuid := (select id from pg_temp.ids where name = 'mac-mark');
  snapshot jsonb;
  moved jsonb;
  occurrence jsonb;
  replacement jsonb;
  refused boolean;
  attempt text;
begin
  -- The Mac's twin was marked Completed too: its mark arrives on the kept Occurrence as a
  -- new row (its id unchanged, no predecessor), so the kept Occurrence holds two first marks.
  snapshot := public.read_account_sync_snapshot(14);
  moved := pg_temp.entity(snapshot, 'status_event', (select id from pg_temp.ids where name = 'kept-mark')::text)
    || jsonb_build_object('id', mac_mark::text, 'recorded_at', '2026-12-10T13:00:00.000000Z', 'effective_at', '2026-12-10T13:00:00.000000Z',
      'created_at', '2026-12-10T13:00:00.000000Z', 'updated_at', '2026-12-10T13:00:00.000000Z');
  perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, jsonb_build_array(jsonb_build_object(
      'kind', 'status_event', 'id', mac_mark::text, 'operation', 'upsert', 'expected', null, 'value', moved)),
    pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'status_event', 'id', mac_mark::text, 'value', moved))),
    repeat('1', 64)));
  if (select count(*) from public.occurrence_status_events where occurrence_id = kept and revises_event_id is null) <> 2 then
    raise exception 'The moved first mark did not arrive on the kept Occurrence.';
  end if;

  -- The account never deletes an Occurrence that holds data: not alone, and not when the plan
  -- carries it to another Occurrence of the same schedule identity.
  snapshot := public.read_account_sync_snapshot(14);
  occurrence := pg_temp.entity(snapshot, 'occurrence', noted::text);
  replacement := occurrence || jsonb_build_object('id', twin::text);
  for attempt in select unnest(array['alone', 'to a twin']) loop
    refused := false;
    begin
      perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot,
        jsonb_build_array(jsonb_build_object('kind', 'occurrence', 'id', noted::text, 'operation', 'delete', 'expected', occurrence))
          || case when attempt = 'alone' then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
            'kind', 'occurrence', 'id', twin::text, 'operation', 'upsert', 'expected', null, 'value', replacement)) end,
        pg_temp.merged(snapshot, jsonb_build_array(jsonb_build_object('kind', 'occurrence', 'id', noted::text, 'value', null))
          || case when attempt = 'alone' then '[]'::jsonb else jsonb_build_array(jsonb_build_object('kind', 'occurrence', 'id', twin::text, 'value', replacement)) end),
        repeat(case attempt when 'alone' then '2' else '3' end, 64)));
    exception when others then
      refused := sqlerrm = 'An Occurrence with a Note, status history, tracked time, or resolved status is protected from synchronization deletion.';
    end;
    if not refused or not exists (select 1 from public.occurrences where id = noted and note = 'from the web') then
      raise exception 'A noted Occurrence was deleted (%).', attempt;
    end if;
  end loop;
end;
$$;

rollback;
