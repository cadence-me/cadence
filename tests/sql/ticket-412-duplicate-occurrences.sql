-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/ticket-412-duplicate-occurrences.sql
-- Ticket 412 (B8): two copies of one scheduled Occurrence that both hold data are one
-- Occurrence. The merge keeps the account's copy, so the account never deletes a twin:
-- the Mac's twin's rows reach it as new rows on the kept Occurrence, which
-- apply_account_sync_plan already accepts. No migration changes the account: an Occurrence
-- that holds data is still never deleted by a plan, even one that carries its rows to a
-- same-identity Occurrence.
--
-- The two plans below are the hosted writes the resolver emits for the divergent-mark review
-- (B10) on a twin pair, one plan per answer. They were produced by running
-- resolveReviewedAccountSync on the same pair (the case "divergent marks with every kind of
-- row on the twin" in tests/account-sync.duplicate-occurrences.test.ts, which pins the same
-- write list) and are mirrored here row for row, with ids and values taken from the
-- account's own snapshot. The account's copy is marked Not completed and holds a plain
-- pending reminder; the Mac's twin is marked Completed and holds a Note, a stopped time
-- session, a sent reminder at the same channel and time, and a completion place label.
-- Keep the account's answer: the kept Occurrence takes the Note and keeps its status; the
--   moved first mark arrives with a system_generated correction that revises it; the session
--   and the sent reminder move (the account's pending reminder leaves first); the label
--   leaves with the twin, since the kept Occurrence is not Completed.
-- Keep the Mac's answer: the kept Occurrence's status becomes Completed; the correction
--   revises the account's mark; the place label arrives under the kept id.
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
insert into pg_temp.ids values ('read', pg_temp.create_behavior('Read')), ('noted', gen_random_uuid()), ('twin', gen_random_uuid());
insert into pg_temp.ids select row_ || '-' || answer, gen_random_uuid()
from unnest(array['kept', 'web-mark', 'web-pending', 'mac-mark', 'correction', 'mac-session', 'mac-sent']) row_,
  unnest(array['account', 'mac']) answer;
reset role;

-- The account's copies of 2026-12-10 and 2026-12-11 09:00 (one per answer), each marked Not
-- completed on the web and holding a plain pending reminder; place labels are on; and a noted
-- Occurrence on 2026-12-12.
insert into public.place_label_settings (user_id, enabled, enabled_at)
values ('41200000-0000-4000-8000-000000000001', true, timestamptz '2026-12-01 00:00:00+00');
insert into public.occurrences (id, user_id, behavior_id, behavior_configuration_event_id, scheduled_for, local_date,
  schedule_kind, schedule_start_time, status, completed_at, status_marked_at, note, origin, added_by)
select (select id from pg_temp.ids where name = name_), user_id, id, current_configuration_event_id, scheduled, day,
  'exact', '09:00', status_, null, marked, note_, 'scheduled', null
from public.behaviors,
  (values ('kept-account', timestamptz '2026-12-10 14:00:00+00', date '2026-12-10', 'not_completed', timestamptz '2026-12-10 13:30:00+00', null::text),
          ('kept-mac', timestamptz '2026-12-11 14:00:00+00', date '2026-12-11', 'not_completed', timestamptz '2026-12-11 13:30:00+00', null),
          ('noted', timestamptz '2026-12-12 14:00:00+00', date '2026-12-12', 'unresolved', null, 'from the web')) planned(name_, scheduled, day, status_, marked, note_)
where id = (select id from pg_temp.ids where name = 'read');
insert into public.occurrence_status_events (id, user_id, occurrence_id, behavior_id, revises_event_id, previous_status, status,
  status_semantics, source_capture_method, source_confidence, local_date, timezone, recorded_at, effective_at)
select (select id from pg_temp.ids where name = 'web-mark-' || answer), '41200000-0000-4000-8000-000000000001',
  occurrence.id, occurrence.behavior_id, null, 'unresolved', 'not_completed',
  'explicit_user_mark', 'manual_tap', 'high', occurrence.local_date, 'America/New_York', occurrence.status_marked_at, occurrence.status_marked_at
from unnest(array['account', 'mac']) answer
join public.occurrences occurrence on occurrence.id = (select id from pg_temp.ids where name = 'kept-' || answer);
delete from public.reminder_deliveries where occurrence_id in (select id from pg_temp.ids where name like 'kept-%');
insert into public.reminder_deliveries (id, user_id, occurrence_id, channel, scheduled_send_at, status)
select (select id from pg_temp.ids where name = 'web-pending-' || answer), '41200000-0000-4000-8000-000000000001',
  occurrence.id, 'browser_push', occurrence.scheduled_for, 'pending'
from unnest(array['account', 'mac']) answer
join public.occurrences occurrence on occurrence.id = (select id from pg_temp.ids where name = 'kept-' || answer);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"41200000-0000-4000-8000-000000000001","role":"authenticated"}', true);

do $$
declare
  noted uuid := (select id from pg_temp.ids where name = 'noted');
  twin uuid := (select id from pg_temp.ids where name = 'twin');
  answer text;
  kept uuid;
  snapshot jsonb;
  occurrence jsonb;
  account_mark jsonb;
  pending jsonb;
  mac_mark jsonb;
  correction jsonb;
  kept_value jsonb;
  writes jsonb;
  changes jsonb;
  day text;
  replacement jsonb;
  refused boolean;
  attempt text;
begin
  foreach answer in array array['account', 'mac'] loop
    kept := (select id from pg_temp.ids where name = 'kept-' || answer);
    snapshot := public.read_account_sync_snapshot(14);
    occurrence := pg_temp.entity(snapshot, 'occurrence', kept::text);
    account_mark := pg_temp.entity(snapshot, 'status_event', (select id from pg_temp.ids where name = 'web-mark-' || answer)::text);
    pending := pg_temp.entity(snapshot, 'reminder_delivery', (select id from pg_temp.ids where name = 'web-pending-' || answer)::text);
    day := occurrence ->> 'local_date';
    -- The twin's first mark, id unchanged, now on the kept Occurrence.
    mac_mark := account_mark || jsonb_build_object('id', (select id from pg_temp.ids where name = 'mac-mark-' || answer)::text,
      'status', 'completed', 'recorded_at', day || 'T13:00:00.000000Z', 'effective_at', day || 'T13:00:00.000000Z',
      'created_at', day || 'T13:00:00.000000Z', 'updated_at', day || 'T13:00:00.000000Z');
    -- The resolver's correction: recorded just after the latest event, revising the other branch.
    correction := account_mark || jsonb_build_object('id', (select id from pg_temp.ids where name = 'correction-' || answer)::text,
      'revises_event_id', case answer when 'account' then mac_mark ->> 'id' else account_mark ->> 'id' end,
      'previous_status', case answer when 'account' then 'completed' else 'not_completed' end,
      'status', case answer when 'account' then 'not_completed' else 'completed' end,
      'status_semantics', 'explicit_user_correction', 'source_capture_method', 'system_generated', 'reason_code', 'account_sync_merge',
      'recorded_at', day || 'T13:30:00.000001Z', 'created_at', day || 'T13:30:00.000001Z', 'updated_at', day || 'T13:30:00.000001Z',
      'effective_at', case answer when 'account' then account_mark ->> 'effective_at' else mac_mark ->> 'effective_at' end);
    kept_value := occurrence || jsonb_build_object('note', 'from the Mac') || case answer when 'account' then '{}'::jsonb
      else jsonb_build_object('status', 'completed', 'completed_at', mac_mark ->> 'effective_at', 'status_marked_at', mac_mark ->> 'effective_at') end;
    writes := jsonb_build_array(
      jsonb_build_object('kind', 'occurrence', 'id', kept::text, 'operation', 'upsert', 'expected', occurrence, 'value', kept_value),
      jsonb_build_object('kind', 'reminder_delivery', 'id', pending ->> 'id', 'operation', 'delete', 'expected', pending),
      jsonb_build_object('kind', 'reminder_delivery', 'id', (select id from pg_temp.ids where name = 'mac-sent-' || answer)::text, 'operation', 'upsert', 'expected', null,
        'value', pending || jsonb_build_object('id', (select id from pg_temp.ids where name = 'mac-sent-' || answer)::text, 'status', 'sent',
          'sent_at', pending ->> 'scheduled_send_at', 'processing_started_at', pending ->> 'scheduled_send_at',
          'created_at', day || 'T12:00:00.000000Z', 'updated_at', pending ->> 'scheduled_send_at')),
      jsonb_build_object('kind', 'status_event', 'id', mac_mark ->> 'id', 'operation', 'upsert', 'expected', null, 'value', mac_mark),
      jsonb_build_object('kind', 'status_event', 'id', correction ->> 'id', 'operation', 'upsert', 'expected', null, 'value', correction),
      jsonb_build_object('kind', 'time_session', 'id', (select id from pg_temp.ids where name = 'mac-session-' || answer)::text, 'operation', 'upsert', 'expected', null,
        'value', jsonb_build_object('id', (select id from pg_temp.ids where name = 'mac-session-' || answer)::text, 'occurrence_id', kept::text,
          'behavior_id', occurrence ->> 'behavior_id', 'started_at', day || 'T12:00:00.000000Z', 'stopped_at', day || 'T12:20:00.000000Z',
          'created_at', day || 'T12:00:00.000000Z', 'updated_at', day || 'T12:20:00.000000Z')))
      || case answer when 'account' then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
        'kind', 'completion_place_label', 'id', kept::text, 'operation', 'upsert', 'expected', null,
        'value', jsonb_build_object('id', kept::text, 'behavior_id', occurrence ->> 'behavior_id', 'local_date', day, 'label', 'home',
          'rule_version', 'place-label-rules@1', 'recorded_at', day || 'T13:00:00.000000Z'))) end;
    select jsonb_agg(jsonb_build_object('kind', write ->> 'kind', 'id', write ->> 'id',
      'value', case write ->> 'operation' when 'delete' then 'null'::jsonb else write -> 'value' end))
    into changes from jsonb_array_elements(writes) write;
    perform public.apply_account_sync_plan(pg_temp.sync_payload(14, snapshot, writes, pg_temp.merged(snapshot, changes),
      repeat(case answer when 'account' then '1' else '4' end, 64)));

    if (select status from public.occurrences where id = kept) <> (case answer when 'account' then 'not_completed' else 'completed' end)
      or (select note from public.occurrences where id = kept) is distinct from 'from the Mac' then
      raise exception 'The kept Occurrence did not take the % answer.', answer;
    end if;
    if (select count(*) from public.occurrence_status_events where occurrence_id = kept) <> 3
      or (select count(*) from public.occurrence_status_events where occurrence_id = kept and revises_event_id is null) <> 2
      or not exists (select 1 from public.occurrence_status_events where id = (correction ->> 'id')::uuid
        and revises_event_id = (correction ->> 'revises_event_id')::uuid and source_capture_method = 'system_generated') then
      raise exception 'The moved mark and its correction did not arrive (% answer).', answer;
    end if;
    if not exists (select 1 from public.occurrence_time_sessions where occurrence_id = kept and stopped_at is not null)
      or (select array_agg(status) from public.reminder_deliveries where occurrence_id = kept) is distinct from array['sent']
      or exists (select 1 from public.completion_place_labels where id = kept) <> (answer = 'mac') then
      raise exception 'The tracked time, reminder or place label did not arrive as planned (% answer).', answer;
    end if;
  end loop;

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
