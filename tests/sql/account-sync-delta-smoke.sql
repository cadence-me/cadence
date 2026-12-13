-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/account-sync-delta-smoke.sql
-- Ticket 410 (docs/plans/2026-12-10-incremental-delta-sync.md §2, §8.2 step 4): the change
-- index and the delta read. Part 1 runs in one rolled-back transaction: it marks commit
-- points with SET CONSTRAINTS on the commit-time trigger, and stands in for a later
-- transaction by clearing the head's last_xact. Part 2 commits real transactions through a
-- dblink loopback (one seq per transaction, commit order, a multi-user transaction) and
-- deletes what it created, also on failure.
\set ON_ERROR_STOP on

begin;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('41000000-0000-4000-8000-000000000001', 'authenticated', 'authenticated', 'ticket-410-delta-a@example.invalid', '{}', '{}'),
  ('41000000-0000-4000-8000-000000000002', 'authenticated', 'authenticated', 'ticket-410-delta-b@example.invalid', '{}', '{}');

create table pg_temp.ids (name text primary key, id uuid not null);
grant select, insert on pg_temp.ids to authenticated;

create function pg_temp.act_as(owner uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', owner, 'role', 'authenticated')::text, true);
$$;
grant execute on function pg_temp.act_as(uuid) to authenticated;

-- A commit point for this transaction's staged keys (the commit-time step runs now), then a
-- stand-in for a new transaction: the next commit point takes a new seq.
create function pg_temp.commit_point() returns void language plpgsql as $$
begin
  set constraints cadence_private.account_sync_assign_seq immediate;
  set constraints cadence_private.account_sync_assign_seq deferred;
end;
$$;
create function pg_temp.next_transaction() returns void language sql security definer as $$
  select pg_temp.commit_point();
  update cadence_private.account_sync_heads set last_xact = null;
$$;
grant execute on function pg_temp.commit_point() to authenticated;
grant execute on function pg_temp.next_transaction() to authenticated;

create function pg_temp.head(owner uuid) returns cadence_private.account_sync_heads language sql security definer as $$
  select * from cadence_private.account_sync_heads where user_id = owner
$$;
create function pg_temp.change(owner uuid, entity_kind text, entity_id text) returns cadence_private.account_sync_changes language sql security definer as $$
  select * from cadence_private.account_sync_changes where user_id = owner and kind = entity_kind and entity_id = change.entity_id
$$;
grant execute on function pg_temp.head(uuid) to authenticated;
create function pg_temp.synced_tables() returns setof text language sql stable as $$
  select cadence_private.account_sync_kind_table(kind) from unnest(array['category', 'behavior', 'schedule', 'schedule_slot',
    'definition_event', 'configuration_event', 'occurrence', 'status_event', 'time_session', 'import_run', 'mapping', 'imported_note',
    'imported_intervention', 'reminder_delivery', 'note_shortcut_state', 'place_label_settings', 'place_marker', 'completion_place_label',
    'where_suggestion_dismissal', 'day_note', 'behavior_source_link', 'occurrence_source_match', 'occurrence_move', 'period']) kind
  union all select 'profiles' union all select 'travel_settings'
$$;
grant execute on function pg_temp.change(uuid, text, text) to authenticated;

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
grant execute on function pg_temp.create_behavior(text) to authenticated;

-- Heads exist for every profile, including the two created above (profile insert trigger).
do $$ begin
  if exists (select 1 from public.profiles profile where not exists (
      select 1 from cadence_private.account_sync_heads head where head.user_id = profile.id)) then
    raise exception 'A profile has no account sync head';
  end if;
  if (pg_temp.head('41000000-0000-4000-8000-000000000001')).seq <> 0 then
    raise exception 'A new account starts at seq 0';
  end if;
end $$;
select pg_temp.next_transaction();

-- Seed one row of every kind for account A (two Behaviors, one Occurrence with its rows).
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
insert into pg_temp.ids values ('behavior', pg_temp.create_behavior('Delta read')), ('other_behavior', pg_temp.create_behavior('Delta other'));
reset role;

insert into pg_temp.ids values
  ('occurrence', '41000000-0000-4000-8000-0000000000a1'), ('second_occurrence', '41000000-0000-4000-8000-0000000000a2'),
  ('import_run', '41000000-0000-4000-8000-0000000000b1'), ('source_link', '41000000-0000-4000-8000-0000000000c1'),
  ('move', '41000000-0000-4000-8000-0000000000d1'), ('dismissal', '41000000-0000-4000-8000-0000000000e1');

insert into public.categories (id, user_id, name, sort_order) values ('41000000-0000-4000-8000-0000000000f1', '41000000-0000-4000-8000-000000000001', 'Delta category', 5);
insert into public.occurrences (id, user_id, behavior_id, behavior_schedule_slot_id, behavior_configuration_event_id, scheduled_for, local_date,
  schedule_kind, schedule_start_time, status, completed_at, status_marked_at, origin, added_by)
select ids.id, behavior.user_id, behavior.id, slot.id, behavior.current_configuration_event_id, timestamptz '2026-01-10 14:00:00+00', date '2026-01-10',
  'exact', '09:00', case when ids.name = 'occurrence' then 'completed' else 'unresolved' end,
  case when ids.name = 'occurrence' then timestamptz '2026-01-10 14:10:00+00' end, case when ids.name = 'occurrence' then timestamptz '2026-01-10 14:10:00+00' end,
  'scheduled', null
from pg_temp.ids ids
join public.behaviors behavior on behavior.id = (select named.id from pg_temp.ids named where named.name = case when ids.name = 'occurrence' then 'behavior' else 'other_behavior' end)
join public.behavior_schedule_slots slot on slot.behavior_id = behavior.id
where ids.name in ('occurrence', 'second_occurrence');
insert into public.occurrence_status_events (user_id, occurrence_id, behavior_id, status, previous_status, status_semantics, recorded_at, effective_at, local_date, timezone, source_capture_method, source_confidence)
select '41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'occurrence'), (select id from pg_temp.ids where name = 'behavior'),
  'completed', 'unresolved', 'explicit_user_mark', timestamptz '2026-01-10 14:10:00+00', timestamptz '2026-01-10 14:10:00+00', date '2026-01-10', 'America/New_York', 'manual_tap', 'high';
insert into public.occurrence_time_sessions (user_id, occurrence_id, behavior_id, started_at, stopped_at)
select '41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'occurrence'), (select id from pg_temp.ids where name = 'behavior'),
  timestamptz '2026-01-10 13:40:00+00', timestamptz '2026-01-10 14:05:00+00';
insert into public.reminder_deliveries (user_id, occurrence_id, channel, scheduled_send_at, status)
select '41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'second_occurrence'), 'browser_push', timestamptz '2026-01-10 13:50:00+00', 'pending';
insert into public.behaviorlog_import_runs (id, user_id, bundle_format, bundle_fingerprint, import_mode, status)
values ((select id from pg_temp.ids where name = 'import_run'), '41000000-0000-4000-8000-000000000001', 'behaviorlog-bundle', repeat('a', 64), 'preview_only', 'previewed');
insert into public.behaviorlog_import_record_mappings (user_id, import_run_id, record_type, external_id, local_id)
values ('41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'import_run'), 'occurrence', 'ext-occurrence', (select id from pg_temp.ids where name = 'occurrence'));
insert into public.imported_notes (user_id, import_run_id, external_id, target_type, target_external_id, target_local_id, body_markdown, note_role, source_capture_method, source_confidence, imported_created_at)
values ('41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'import_run'), 'ext-note', 'occurrence', 'ext-occurrence',
  (select id from pg_temp.ids where name = 'occurrence'), 'Imported note', 'imported', 'imported', 'high', timestamptz '2026-12-01 00:00:00+00');
insert into public.imported_interventions (user_id, import_run_id, external_id, behavior_external_id, occurrence_external_id, channel, delivery_status, scheduled_send_at)
values ('41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'import_run'), 'ext-intervention', 'ext-behavior', 'ext-occurrence', 'email', 'sent', timestamptz '2026-12-01 08:00:00+00');
insert into public.note_shortcut_states (user_id, id, behavior_id, enabled, entries, excluded_occurrence_ids, revision)
values ('41000000-0000-4000-8000-000000000001', (select id::text from pg_temp.ids where name = 'behavior'), (select id from pg_temp.ids where name = 'behavior'), true, '[]', '[]', 1)
on conflict (user_id, id) do update set revision = excluded.revision;
insert into public.place_label_settings (user_id, enabled, retention, enabled_at) values ('41000000-0000-4000-8000-000000000001', true, '1_year', now())
on conflict (user_id) do update set enabled = true, enabled_at = now();
insert into public.place_markers (user_id, id, place_key, latitude_e6, longitude_e6, accuracy_meters, rule_version, recorded_at)
values ('41000000-0000-4000-8000-000000000001', 'home', repeat('A', 43), 40700000, -74000000, 30, 'place-label-rules@1', now());
insert into public.completion_place_labels (id, user_id, behavior_id, local_date, label, rule_version, recorded_at)
values ((select id from pg_temp.ids where name = 'occurrence'), '41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'behavior'), date '2026-01-10', 'home', 'place-label-rules@1', now());
insert into public.where_suggestion_dismissals (id, user_id, suggestion, rule_version, dismissed_at)
values ((select id from pg_temp.ids where name = 'other_behavior'), '41000000-0000-4000-8000-000000000001', 'home', 'where-suggestion-rules@1', now());
insert into public.day_notes (user_id, local_date, note) values ('41000000-0000-4000-8000-000000000001', date '2026-01-10', 'Delta day note');
insert into public.periods (user_id, label, start_on) values ('41000000-0000-4000-8000-000000000001', 'Delta period', date '2026-12-01');
insert into public.connector_connections (user_id, provider, account_digest, generation, status) values
  ('41000000-0000-4000-8000-000000000001', 'hevy', repeat('d', 64), 1, 'connected');
insert into public.behavior_source_links (id, user_id, behavior_id, source, selector_kind, selector_keys, account_digest, enabled)
values ((select id from pg_temp.ids where name = 'source_link'), '41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'behavior'),
  'hevy', 'provider_keys', array[repeat('a', 64)], repeat('d', 64), true);
insert into public.occurrence_source_matches (user_id, occurrence_id, behavior_id, link_id, source, activity_ref, activity_start_at, activity_end_at, scheduled_start_at, role, state)
values ('41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'occurrence'), (select id from pg_temp.ids where name = 'behavior'),
  (select id from pg_temp.ids where name = 'source_link'), 'hevy', 'hevy/' || repeat('b', 64), timestamptz '2026-01-10 13:40:00+00', timestamptz '2026-01-10 14:05:00+00', timestamptz '2026-01-10 14:00:00+00', 'attached', 'active');
insert into public.occurrence_moves (id, user_id, occurrence_id, behavior_id, local_date, weekday, timezone, kind, from_start_at, from_end_at, from_planned,
  to_start_at, to_end_at, duration_source, chain_root_id, chain_position, source)
values ((select id from pg_temp.ids where name = 'move'), '41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'second_occurrence'),
  (select id from pg_temp.ids where name = 'other_behavior'), date '2026-01-10', 4, 'America/New_York', 'move', timestamptz '2026-01-10 14:00:00+00', timestamptz '2026-01-10 15:00:00+00', true,
  timestamptz '2026-01-10 16:00:00+00', timestamptz '2026-01-10 17:00:00+00', 'planned_length', (select id from pg_temp.ids where name = 'move'), 1, 'person');
update public.profiles set timezone = 'America/New_York' where id = '41000000-0000-4000-8000-000000000001';
insert into public.day_notes (user_id, local_date, note) values ('41000000-0000-4000-8000-000000000002', date '2026-01-10', 'Other account note');
select pg_temp.next_transaction();

-- Every one of the 25 kinds round-trips its key: each entity of account_sync_snapshot() has
-- a change row, and account_sync_project_rows projects exactly the snapshot's value.
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
do $$
declare
  snapshot jsonb := cadence_private.account_sync_snapshot();
  kinds text[];
  missing text;
  differing text;
begin
  select array_agg(distinct entity ->> 'kind' order by entity ->> 'kind') into kinds from jsonb_array_elements(snapshot -> 'entities') entity;
  if cardinality(kinds) <> 25 then
    raise exception 'The fixture must hold all 25 kinds, it holds %: %', cardinality(kinds), kinds;
  end if;
  select string_agg(entity ->> 'kind' || ':' || (entity ->> 'id'), ', ') into missing
  from jsonb_array_elements(snapshot -> 'entities') entity
  where pg_temp.change('41000000-0000-4000-8000-000000000001', entity ->> 'kind', entity ->> 'id') is null;
  if missing is not null then
    raise exception 'Snapshot keys without a change row: %', missing;
  end if;
  select string_agg(entity ->> 'kind' || ':' || (entity ->> 'id'), ', ') into differing
  from jsonb_array_elements(snapshot -> 'entities') entity
  where (select projected.value from cadence_private.account_sync_project_rows(entity ->> 'kind', array[entity ->> 'id']) projected) is distinct from entity -> 'value'
    or (select count(*) from cadence_private.account_sync_project_rows(entity ->> 'kind', array[entity ->> 'id'])) <> 1;
  if differing is not null then
    raise exception 'account_sync_project_rows differs from the snapshot for %', differing;
  end if;
  if exists (select 1 from cadence_private.account_sync_project_rows('day_note', array['not-a-uuid'])) then
    raise exception 'A malformed id must project nothing';
  end if;
end $$;
reset role;

-- One seq per transaction: two statements share it, a later transaction takes the next.
do $$
declare
  owner uuid := '41000000-0000-4000-8000-000000000001';
  before bigint := (pg_temp.head(owner)).seq;
  note_id text := (select id::text from public.day_notes where user_id = owner);
  period_id text := (select id::text from public.periods where user_id = owner);
begin
  update public.day_notes set note = 'Edited once' where user_id = owner;
  if not exists (select 1 from cadence_private.account_sync_staged_keys where kind = 'day_note' and entity_id = note_id) then
    raise exception 'An update did not stage its key';
  end if;
  update public.periods set label = 'Edited period' where user_id = owner;
  perform pg_temp.commit_point();
  if (pg_temp.head(owner)).seq <> before + 1 then raise exception 'A transaction must take exactly one seq'; end if;
  if (pg_temp.change(owner, 'day_note', note_id)).seq <> before + 1 or (pg_temp.change(owner, 'period', period_id)).seq <> before + 1 then
    raise exception 'Both statements of one transaction carry its seq';
  end if;
  if exists (select 1 from cadence_private.account_sync_staged_keys) or exists (select 1 from cadence_private.account_sync_pending) then
    raise exception 'The commit-time step leaves no staging behind';
  end if;
  -- A later statement of the same transaction reuses the seq (last_xact).
  update public.day_notes set note = 'Edited twice' where user_id = owner;
  perform pg_temp.commit_point();
  if (pg_temp.head(owner)).seq <> before + 1 or (pg_temp.change(owner, 'day_note', note_id)).seq <> before + 1 then
    raise exception 'A second write in one transaction takes no new seq';
  end if;
  perform pg_temp.next_transaction();
  update public.day_notes set note = 'Edited three times' where user_id = owner;
  perform pg_temp.commit_point();
  if (pg_temp.head(owner)).seq <> before + 2 then raise exception 'A later transaction takes the next seq'; end if;
end $$;
select pg_temp.next_transaction();

-- Noise columns stage nothing; a projected column stages the key. travel_settings and
-- profiles both stage ('profile', 'profile'). A no-op update stages nothing.
do $$
declare
  owner uuid := '41000000-0000-4000-8000-000000000001';
  before bigint := (pg_temp.head(owner)).seq;
begin
  update public.profiles set display_name = 'Delta tester' where id = owner;
  update public.day_notes set note = note where user_id = owner and false;
  perform pg_temp.commit_point();
  if (pg_temp.head(owner)).seq <> before then raise exception 'A noise-only update took a seq'; end if;
  update public.travel_settings set enabled = enabled where user_id = owner;
  perform pg_temp.commit_point();
  if (pg_temp.head(owner)).seq <> before then raise exception 'An update that changes nothing took a seq'; end if;
  update public.travel_settings set base_location_text = 'Delta base' where user_id = owner;
  perform pg_temp.commit_point();
  if (pg_temp.head(owner)).seq <> before + 1 or (pg_temp.change(owner, 'profile', 'profile')).seq <> before + 1 then
    raise exception 'A travel setting change marks the profile';
  end if;
end $$;
select pg_temp.next_transaction();

-- A savepoint rollback discards its staged keys; a delete leaves a tombstone.
do $$
declare
  owner uuid := '41000000-0000-4000-8000-000000000001';
  before bigint := (pg_temp.head(owner)).seq;
  reminder_id text := (select id::text from public.reminder_deliveries where user_id = owner);
begin
  begin
    update public.day_notes set note = 'Rolled back' where user_id = owner;
    raise exception 'roll back to the savepoint';
  exception when raise_exception then null;
  end;
  perform pg_temp.commit_point();
  if (pg_temp.head(owner)).seq <> before then raise exception 'A rolled-back savepoint took a seq'; end if;
  delete from public.reminder_deliveries where id = reminder_id::uuid;
  perform pg_temp.commit_point();
  if not (pg_temp.change(owner, 'reminder_delivery', reminder_id)).deleted or (pg_temp.head(owner)).seq <> before + 1 then
    raise exception 'A delete leaves a tombstone at the next seq';
  end if;
end $$;
select pg_temp.next_transaction();

-- A multi-user statement takes one seq per user; a deferred trigger that writes a synced row
-- after the commit-time step reuses the transaction's seq.
create table pg_temp.later_work (owner uuid not null);
create function pg_temp.later_write() returns trigger language plpgsql as $$
begin
  update public.periods set note = 'Written at commit' where user_id = new.owner;
  return null;
end;
$$;
create constraint trigger later_write after insert on pg_temp.later_work deferrable initially deferred
  for each row execute function pg_temp.later_write();
do $$
declare
  a uuid := '41000000-0000-4000-8000-000000000001';
  b uuid := '41000000-0000-4000-8000-000000000002';
  before_a bigint := (pg_temp.head(a)).seq;
  before_b bigint := (pg_temp.head(b)).seq;
begin
  update public.day_notes set note = note || '.' where user_id in (a, b);
  -- Queued after the day-note statement, so it fires after the commit-time step.
  insert into pg_temp.later_work values (a);
  set constraints all immediate;
  set constraints all deferred;
  if (pg_temp.head(a)).seq <> before_a + 1 or (pg_temp.head(b)).seq <> before_b + 1 then
    raise exception 'A multi-user statement takes one seq per user';
  end if;
  if (pg_temp.change(a, 'period', (select id::text from public.periods where user_id = a))).seq <> before_a + 1
    or (select note from public.periods where user_id = a) <> 'Written at commit' then
    raise exception 'A deferred trigger write after the sequence reuses the seq';
  end if;
end $$;
select pg_temp.next_transaction();

-- The delta read: envelope, statuses, paging that never splits one transaction's rows.
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
do $$
declare
  owner uuid := '41000000-0000-4000-8000-000000000001';
  head cadence_private.account_sync_heads := pg_temp.head(owner);
  reply jsonb;
  cursor_at bigint;
  group_seq bigint;
begin
  reply := public.read_account_sync_changes(15, head.epoch, head.seq);
  if reply ->> 'status' <> 'ok' or reply -> 'changes' <> '[]'::jsonb or (reply ->> 'complete')::boolean is not true
    or (reply ->> 'nextCursor')::bigint <> head.seq or reply ->> 'userId' <> owner::text then
    raise exception 'A read at the head is empty and complete: %', reply;
  end if;
  if (select array_agg(key order by key) from jsonb_object_keys(reply) key) <> array['changes', 'complete', 'contract', 'epoch', 'floor', 'head', 'nextCursor', 'remaining', 'schemaVersion', 'status', 'userId'] then
    raise exception 'The delta read envelope changed: %', reply;
  end if;
  if public.read_account_sync_changes(15, gen_random_uuid(), head.seq) ->> 'status' <> 'resync_required'
    or public.read_account_sync_changes(15, head.epoch, head.seq + 1) ->> 'status' <> 'resync_required' then
    raise exception 'Another epoch or a cursor past the head needs a full round';
  end if;
  begin
    perform public.read_account_sync_changes(14, head.epoch, 0);
    raise exception 'Contract 14 read the delta';
  exception when invalid_parameter_value then
    if sqlerrm not in ('The account synchronization contract is not supported.', 'Update Cadence before synchronizing account data.') then raise; end if;
  end;
  begin
    perform public.read_account_sync_changes(15, head.epoch, -1);
    raise exception 'A negative cursor was read';
  exception when invalid_parameter_value then null;
  end;

  -- Everything from 0: every change once, in seq order, and the full history fits one page.
  reply := public.read_account_sync_changes(15, head.epoch, 0, 5000);
  if reply ->> 'status' <> 'ok' or not (reply ->> 'complete')::boolean
    or jsonb_array_length(reply -> 'changes') <> (select count(*) from cadence_private.account_sync_changes where user_id = owner) then
    raise exception 'A read from 0 returns every change row';
  end if;
  if exists (
    select 1 from jsonb_array_elements(reply -> 'changes') with ordinality item(change, position)
    join jsonb_array_elements(reply -> 'changes') with ordinality later(change, position) on later.position = item.position + 1
    where (later.change ->> 'seq')::bigint < (item.change ->> 'seq')::bigint
  ) then
    raise exception 'Changes come in seq order';
  end if;

  -- Paging: a page of 1 row still carries the whole transaction that seeded the account.
  select seq into group_seq from cadence_private.account_sync_changes where user_id = owner group by seq having count(*) > 3 order by seq limit 1;
  reply := public.read_account_sync_changes(15, head.epoch, group_seq - 1, 1);
  if exists (select 1 from jsonb_array_elements(reply -> 'changes') item where (item ->> 'seq')::bigint <> group_seq)
    or jsonb_array_length(reply -> 'changes') <> (select count(*) from cadence_private.account_sync_changes where user_id = owner and seq = group_seq)
    or (reply ->> 'nextCursor')::bigint <> group_seq or (reply ->> 'complete')::boolean or (reply ->> 'remaining')::integer < 1 then
    raise exception 'A page never splits one transaction: %', reply;
  end if;
  -- Following nextCursor reaches the head.
  cursor_at := 0;
  for step in 1 .. 100 loop
    reply := public.read_account_sync_changes(15, head.epoch, cursor_at, 2);
    cursor_at := (reply ->> 'nextCursor')::bigint;
    exit when (reply ->> 'complete')::boolean;
  end loop;
  if cursor_at <> head.seq then raise exception 'Paging stops at the head'; end if;
  -- A deleted row reads as a tombstone.
  if not exists (select 1 from jsonb_array_elements(public.read_account_sync_changes(15, head.epoch, 0, 5000) -> 'changes') item
      where item ->> 'kind' = 'reminder_delivery' and item -> 'value' = 'null'::jsonb) then
    raise exception 'A deleted reminder reads as a tombstone';
  end if;
  -- The full read at 15 carries the cursor of the rows it returns; 14 does not.
  if public.read_account_sync_snapshot(15) -> 'cursor' <> jsonb_build_object('epoch', head.epoch, 'seq', head.seq)
    or public.read_account_sync_snapshot(14) ? 'cursor' then
    raise exception 'Only contract 15 full reads carry the cursor';
  end if;
  -- The digest: the XOR of the row hashes of the full projection.
  reply := public.read_account_sync_digest(15);
  if (reply ->> 'cursor')::bigint <> head.seq or reply ->> 'epoch' <> head.epoch::text
    or (reply ->> 'rows')::integer <> jsonb_array_length(public.read_account_sync_snapshot(15) -> 'entities')
    or reply ->> 'digest' <> cadence_private.account_sync_xor_digest(array(
      select cadence_private.account_sync_row_hash(entity) from jsonb_array_elements(public.read_account_sync_snapshot(15) -> 'entities') entity)) then
    raise exception 'The digest describes the projection at the head: %', reply;
  end if;
end $$;
reset role;

-- The XOR digest: zeros for nothing, the hash itself for one row, order-free.
do $$ begin
  if cadence_private.account_sync_xor_digest(array[]::text[]) <> repeat('0', 64)
    or cadence_private.account_sync_xor_digest(array[repeat('ab', 32)]) <> repeat('ab', 32)
    or cadence_private.account_sync_xor_digest(array[repeat('ab', 32), repeat('ab', 32)]) <> repeat('0', 64)
    or cadence_private.account_sync_xor_digest(array[repeat('0f', 32), repeat('f0', 32)]) <> repeat('f', 64) then
    raise exception 'The XOR digest is wrong';
  end if;
end $$;

-- The row hash reproduces the shared vectors (tests/fixtures/account-sync-row-hash-vectors.json;
-- tests/account-sync-working-set.resolver.test.ts checks that this block equals the file).
do $$
declare
  vectors jsonb :=
-- row-hash-vectors:begin
'[{"entity":{"kind":"category","id":"6f1c1e9a-1f53-4f43-9d8c-0a4b1c2d3e4f","value":{"id":"6f1c1e9a-1f53-4f43-9d8c-0a4b1c2d3e4f","name":"Salud 💪 – café","description":null,"sort_order":3,"created_at":"2026-12-01T08:00:00.000000Z","updated_at":"2026-12-02T09:30:00.123456Z"}},"hash":"516d689c6b4b87d1f2e02cd5d158d691fde51857884e10976de948f314dbbaa6"},{"entity":{"kind":"configuration_event","id":"0b9c2f14-5d3e-4c1a-8b2f-1e2d3c4b5a69","value":{"id":"0b9c2f14-5d3e-4c1a-8b2f-1e2d3c4b5a69","behavior_id":"3a7d9e21-4b6c-4f8a-9e1d-2c3b4a596877","event_kind":"schedule_changed","changed_fields":["scheduled_time","reminder_offset_minutes"],"previous_configuration":{"reminder_offset_minutes":-15,"schedules":[{"recurrence_rule":"FREQ=WEEKLY;BYDAY=MO,WE","slots":[{"start_time":"07:30:00","kind":"exact"}]}],"weight":2.5},"next_configuration":{"reminder_offset_minutes":0,"schedules":[],"flags":{"a":true,"b":false,"c":null}},"recorded_at":"2026-12-03T10:00:00.000001Z","effective_at":"2026-12-03T10:00:00.000001Z","effective_local_date":"2026-12-03","timezone":"Europe/Madrid","source":"user","reason_code":null,"created_at":"2026-12-03T10:00:00.000001Z"}},"hash":"b1f396ea95c13d5144606c1fdab6a493cd33d725e374dc140ed7ab6d46ad9a48"},{"entity":{"kind":"day_note","id":"9e8d7c6b-5a49-4382-a716-151413121110","value":{"id":"9e8d7c6b-5a49-4382-a716-151413121110","local_date":"2026-12-04","note":"Line 1\nLine \"2\" \\ end\tñandú 日本","revision":7,"created_at":"2026-12-04T06:00:00.000000Z","updated_at":"2026-12-04T23:59:59.999999Z"}},"hash":"ca9669521c8b84d16973dbf1cec80a881d942927b8ba7a86ce15c3a179efe4c8"},{"entity":{"kind":"status_event","id":"1d2c3b4a-5968-4776-8584-939291908f8e","value":{"id":"1d2c3b4a-5968-4776-8584-939291908f8e","occurrence_id":"aa11bb22-cc33-4d44-8e55-ff6677889900","behavior_id":"3a7d9e21-4b6c-4f8a-9e1d-2c3b4a596877","revises_event_id":null,"previous_status":"unresolved","status":"completed","status_semantics":"explicit_user_mark","source_capture_method":"manual_tap","source_confidence":"high","reason_code":null,"local_date":"2026-12-05","timezone":"Asia/Tokyo","recorded_at":"2026-12-05T01:02:03.456789Z","effective_at":"2026-12-05T01:00:00.000000Z","created_at":"2026-12-05T01:02:03.456789Z"}},"hash":"cda71d63eecd30209329bb896ac3cbc29b505a3c0051086accca6edfd776898c"},{"entity":{"kind":"place_marker","id":"home","value":{"id":"home","place_key":"AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE","latitude_e6":-33868820,"longitude_e6":151209290,"accuracy_meters":35,"rule_version":"place-label-rules@1","recorded_at":"2026-12-06T12:00:00.000000Z"}},"hash":"b21aa964b7afa32c839104a89f660e77839b0d057ae1ff5cd383539ba86c1e83"},{"entity":{"kind":"period","id":"5c4b3a29-1807-4f6e-9d5c-4b3a29180706","value":{"id":"5c4b3a29-1807-4f6e-9d5c-4b3a29180706","label":"Viaje / Trip","start_on":"2026-12-20","end_on":null,"note":null,"revision":1,"created_at":"2026-12-07T00:00:00.000000Z","updated_at":"2026-12-07T00:00:00.000000Z"}},"hash":"cdbd6338262e31c53d71a6ae139cff9230add40ab365f10f11405ac2b6da2f5f"}]'::jsonb;
-- row-hash-vectors:end
  mismatched text;
begin
  select string_agg(vector #>> '{entity,kind}', ', ') into mismatched from jsonb_array_elements(vectors) vector
  where cadence_private.account_sync_row_hash(vector -> 'entity') <> vector ->> 'hash';
  if mismatched is not null then raise exception 'Row hashes differ from the shared vectors: %', mismatched; end if;
end $$;


-- §2.1: an update to any one column of any synced table that changes account_sync_snapshot()
-- must stage a key. Each column is tried with candidate values in turn (a changed value of
-- its type, every literal its check constraints name, another row it may reference, null),
-- each in a savepoint, until the database accepts one. A column the database refuses every
-- candidate for cannot change the snapshot through a product write either.
-- The savepoint test above deleted the reminder; bring one back for this test.
insert into public.reminder_deliveries (user_id, occurrence_id, channel, scheduled_send_at, status)
select '41000000-0000-4000-8000-000000000001', (select id from pg_temp.ids where name = 'second_occurrence'), 'browser_push', timestamptz '2026-01-10 13:55:00+00', 'pending';
create temp table column_results (table_name text, column_name text, outcome text) on commit drop;
select pg_temp.next_transaction();
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
do $$
declare
  owner uuid := '41000000-0000-4000-8000-000000000001';
  target record;
  key_column text;
  owner_column text;
  key_value text;
  before_snapshot text;
  after_snapshot text;
  staged integer;
  candidates text[];
  candidate text;
  accepted boolean;
  last_state text;
  tested integer := 0;
  projected integer := 0;
begin
  for target in
    select c.table_name::text as table_name, c.column_name::text as column_name, c.data_type::text as data_type,
      c.is_nullable = 'YES' as nullable, attribute.attnum, attribute.attrelid
    from information_schema.columns c
    join pg_attribute attribute on attribute.attrelid = format('public.%I', c.table_name)::regclass and attribute.attname = c.column_name
    where c.table_schema = 'public' and c.column_name <> 'user_id' and c.is_generated = 'NEVER'
      and c.table_name in (select pg_temp.synced_tables())
    order by c.table_name, c.column_name
  loop
    owner_column := case when target.table_name = 'profiles' then 'id' else 'user_id' end;
    key_column := case when target.table_name in ('profiles', 'travel_settings', 'place_label_settings') then owner_column else 'id' end;
    if target.column_name = key_column then continue; end if;
    execute format('select %I::text from public.%I where %I = $1 order by 1 limit 1', key_column, target.table_name, owner_column) into key_value using owner;
    if key_value is null then
      insert into column_results values (target.table_name, target.column_name, 'no row');
      continue;
    end if;
    candidates := array_remove(array[case
      when target.data_type in ('text', 'character varying') then format('coalesce(%1$I || ''x'', ''x'')', target.column_name)
      when target.data_type = 'boolean' then format('not coalesce(%1$I, false)', target.column_name)
      when target.data_type in ('integer', 'smallint', 'bigint', 'numeric', 'double precision', 'real') then format('coalesce(%1$I, 0) + 1', target.column_name)
      when target.data_type = 'uuid' then 'gen_random_uuid()'
      when target.data_type like 'timestamp%' then format('coalesce(%1$I, now()) + interval ''1 second''', target.column_name)
      when target.data_type = 'date' then format('coalesce(%1$I, current_date) + 1', target.column_name)
      when target.data_type like 'time%' then format('coalesce(%1$I, time ''08:00'') + interval ''1 minute''', target.column_name)
      when target.data_type = 'jsonb' then format('case when %1$I = ''{}''::jsonb or %1$I = ''[]''::jsonb then ''{"x":1}''::jsonb else ''{}''::jsonb end', target.column_name)
      when target.data_type = 'ARRAY' then format('%1$I || %1$I', target.column_name)
    end], null);
    -- Literals the column's check constraints name, cast to the column's type.
    candidates := candidates || coalesce((
      select array_agg(distinct format('%L::%s', literal[1], format_type(attribute.atttypid, attribute.atttypmod)))
      from pg_constraint constraint_row
      join pg_attribute attribute on attribute.attrelid = constraint_row.conrelid and attribute.attnum = target.attnum
      cross join lateral regexp_matches(pg_get_constraintdef(constraint_row.oid), '''([^'']*)''', 'g') literal
      where constraint_row.conrelid = target.attrelid and constraint_row.contype = 'c' and target.attnum = any(constraint_row.conkey)
        and target.data_type in ('text', 'character varying', 'date', 'time without time zone', 'jsonb')
    ), array[]::text[]);
    -- Another row of the account the column may reference.
    candidates := candidates || coalesce((
      select array_agg(format('(select referenced.%1$I from %2$s referenced where referenced.user_id = %3$L and referenced.%1$I is distinct from %4$I.%5$I order by 1 limit 1)',
        referenced_column.attname, constraint_row.confrelid::regclass, owner, target.table_name, target.column_name))
      from pg_constraint constraint_row
      cross join lateral generate_subscripts(constraint_row.conkey, 1) position
      join pg_attribute referenced_column on referenced_column.attrelid = constraint_row.confrelid and referenced_column.attnum = constraint_row.confkey[position]
      where constraint_row.conrelid = target.attrelid and constraint_row.contype = 'f' and constraint_row.conkey[position] = target.attnum
        and constraint_row.confrelid <> 'public.profiles'::regclass
    ), array[]::text[]);
    if target.nullable then candidates := candidates || array['null']; end if;

    accepted := false;
    last_state := 'no candidate';
    foreach candidate in array candidates loop
      before_snapshot := md5(cadence_private.account_sync_snapshot()::text);
      begin
        execute format('update public.%I set %I = %s where %I = $1 and %I::text = $2', target.table_name, target.column_name, candidate, owner_column, key_column)
          using owner, key_value;
        select count(*) into staged from cadence_private.account_sync_staged_keys where user_id = owner;
        after_snapshot := md5(cadence_private.account_sync_snapshot()::text);
        if after_snapshot <> before_snapshot and staged = 0 then
          raise exception 'Updating %.% changed the snapshot but staged no key', target.table_name, target.column_name using errcode = 'AS411';
        end if;
        insert into column_results values (target.table_name, target.column_name, case when after_snapshot <> before_snapshot then 'staged' else 'unprojected' end);
        raise sqlstate 'AS410';
      exception
        when sqlstate 'AS410' then accepted := true;
        when sqlstate 'AS411' then raise;
        when others then last_state := sqlstate;
      end;
      exit when accepted;
    end loop;
    if accepted then
      tested := tested + 1;
    else
      insert into column_results values (target.table_name, target.column_name, 'refused: ' || last_state);
    end if;
  end loop;
  -- The rows inserted inside a rolled-back savepoint are gone, so count from the outcomes
  -- the loop could keep: the refusals and missing rows (outcomes of accepted updates rolled back).
  if exists (select 1 from column_results where outcome = 'no row') then
    raise exception 'Tables without a fixture row: %', (select string_agg(distinct table_name, ', ') from column_results where outcome = 'no row');
  end if;
  if tested < 200 then
    raise exception 'Only % column updates ran; refused: %', tested, (select string_agg(table_name || '.' || column_name || ' ' || outcome, ', ') from column_results where outcome like 'refused%');
  end if;
  raise notice 'Column updates: % accepted, refused: %', tested, coalesce((select string_agg(table_name || '.' || column_name, ', ') from column_results where outcome like 'refused%'), 'none');
end $$;

-- The union property: snapshot(K0) with the delta from K0's cursor equals snapshot(K1),
-- across product writes in several transactions (updates, inserts, deletes, cascades).
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
create temp table union_start on commit drop as select public.read_account_sync_snapshot(15) as snapshot;
reset role;
do $$
declare
  owner uuid := '41000000-0000-4000-8000-000000000001';
begin
  update public.occurrences set note = 'Union note' where user_id = owner and status = 'unresolved';
  perform pg_temp.next_transaction();
  insert into public.day_notes (user_id, local_date, note) values (owner, date '2026-01-11', 'Union day');
  update public.categories set name = 'Union category' where id = '41000000-0000-4000-8000-0000000000f1';
  perform pg_temp.next_transaction();
  -- A cascade: deleting an Occurrence removes its status events, session, label and source match.
  delete from public.occurrence_source_matches where user_id = owner;
  delete from public.occurrences where id = (select id from pg_temp.ids where name = 'occurrence');
  perform pg_temp.next_transaction();
  update public.place_label_settings set enabled = false, enabled_at = null where user_id = owner;
  perform pg_temp.next_transaction();
end $$;
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
do $$
declare
  start jsonb := (select snapshot from union_start);
  finish jsonb := public.read_account_sync_snapshot(15);
  cursor_at bigint := (start #>> '{cursor,seq}')::bigint;
  delta jsonb := '[]'::jsonb;
  reply jsonb;
  merged jsonb;
begin
  for step in 1 .. 100 loop
    reply := public.read_account_sync_changes(15, (start #>> '{cursor,epoch}')::uuid, cursor_at, 3);
    if reply ->> 'status' <> 'ok' then raise exception 'The union read failed: %', reply; end if;
    delta := delta || (reply -> 'changes');
    cursor_at := (reply ->> 'nextCursor')::bigint;
    exit when (reply ->> 'complete')::boolean;
  end loop;
  if cursor_at <> (finish #>> '{cursor,seq}')::bigint then raise exception 'The delta does not reach the second snapshot''s cursor'; end if;
  -- Later pages win per key; null removes.
  select coalesce(jsonb_agg(entity order by entity ->> 'kind' collate "C", entity ->> 'id' collate "C"), '[]'::jsonb) into merged
  from (
    select original as entity from jsonb_array_elements(start -> 'entities') original
    where not exists (select 1 from jsonb_array_elements(delta) change where change ->> 'kind' = original ->> 'kind' and change ->> 'id' = original ->> 'id')
    union all
    select jsonb_build_object('kind', latest ->> 'kind', 'id', latest ->> 'id', 'value', latest -> 'value')
    from (
      select distinct on (change ->> 'kind', change ->> 'id') change as latest
      from jsonb_array_elements(delta) with ordinality listed(change, position)
      order by change ->> 'kind', change ->> 'id', position desc
    ) latest_changes
    where latest -> 'value' <> 'null'::jsonb
  ) rows;
  if merged <> (select jsonb_agg(entity order by entity ->> 'kind' collate "C", entity ->> 'id' collate "C") from jsonb_array_elements(finish -> 'entities') entity) then
    raise exception 'snapshot(K0) with delta(K0 to K1) is not snapshot(K1)';
  end if;
  if cadence_private.account_sync_fingerprint(merged) <> finish ->> 'fingerprint' then
    raise exception 'The merged fingerprint differs from snapshot(K1)';
  end if;
end $$;
reset role;

-- Cross-row visibility (§2.1), as a contract-16 rule would need it: move the guess-dismissal
-- rule to a pretend contract 16. Turning place labels on must mark the dismissal, whose own
-- row did not change, so a contract-15 delta reader learns that it became visible. A kind
-- added at contract 16 never reaches a contract-15 delta read.
create or replace function cadence_private.account_sync_current_contract() returns integer language sql immutable set search_path = '' as $c$ select 16 $c$;
update cadence_private.account_sync_contract_row_rules set contract = 16 where rule = 'guess_dismissal_without_labels';
update cadence_private.account_sync_contract_additions set contract = 16 where kind = 'period';
select pg_temp.next_transaction();
do $$
declare
  owner uuid := '41000000-0000-4000-8000-000000000001';
  dismissal_id text := (select id::text from pg_temp.ids where name = 'other_behavior');
begin
  if (select enabled from public.place_label_settings where user_id = owner) then raise exception 'Labels should be off here'; end if;
  -- Turning labels off deleted the dismissals; an older writer can still store one.
  insert into public.where_suggestion_dismissals (id, user_id, suggestion, rule_version, dismissed_at)
  values (dismissal_id::uuid, owner, 'home', 'where-suggestion-rules@1', now());
  update public.periods set label = 'Hidden from 15' where user_id = owner;
  perform pg_temp.next_transaction();
end $$;
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
create temp table visibility_start on commit drop as select pg_temp.head('41000000-0000-4000-8000-000000000001') as head;
do $$
declare
  head cadence_private.account_sync_heads := (select head from visibility_start);
  reply jsonb;
begin
  reply := public.read_account_sync_changes(15, head.epoch, 0, 5000);
  if exists (select 1 from jsonb_array_elements(reply -> 'changes') change where change ->> 'kind' = 'period') then
    raise exception 'A kind added at contract 16 reached a contract-15 delta read';
  end if;
  if not exists (select 1 from jsonb_array_elements(public.read_account_sync_changes(16, head.epoch, 0, 5000) -> 'changes') change where change ->> 'kind' = 'period') then
    raise exception 'A contract-16 delta read misses the new kind';
  end if;
  if exists (select 1 from jsonb_array_elements(reply -> 'changes') change where change ->> 'kind' = 'where_suggestion_dismissal' and change -> 'value' <> 'null'::jsonb) then
    raise exception 'A hidden dismissal reached a contract-15 reader';
  end if;
end $$;
reset role;
update public.place_label_settings set enabled = true, enabled_at = now() where user_id = '41000000-0000-4000-8000-000000000001';
select pg_temp.next_transaction();
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
do $$
declare
  head cadence_private.account_sync_heads := (select head from visibility_start);
  reply jsonb := public.read_account_sync_changes(15, head.epoch, head.seq, 5000);
begin
  if not exists (select 1 from jsonb_array_elements(reply -> 'changes') change
      where change ->> 'kind' = 'where_suggestion_dismissal' and change #>> '{value,suggestion}' = 'home') then
    raise exception 'Turning labels on did not mark the dismissal it reveals: %', reply;
  end if;
end $$;
reset role;

-- R5 of the working set: the unique indexes on synced tables. The list below must equal
-- ACCOUNT_SYNC_UNIQUE_KEYS (tests/account-sync-working-set.resolver.test.ts); a new unique
-- index fails here until the working set declares how it brings its rows in.
do $$
declare
  declared text[] := array[
-- unique-indexes:begin
    'behavior_configuration_events_pkey', 'behavior_configuration_events_user_id_behavior_id_id_key', 'behavior_configuration_events_user_id_id_key',
    'behavior_definition_events_pkey', 'behavior_definition_events_user_id_id_key',
    'behavior_schedule_slots_legacy_behavior_start_time_key', 'behavior_schedule_slots_pkey', 'behavior_schedule_slots_schedule_start_time_key', 'behavior_schedule_slots_user_id_id_key',
    'behavior_schedules_owner_behavior_id_key', 'behavior_schedules_pkey', 'behavior_schedules_user_id_id_key',
    'behavior_source_links_one_any_per_source', 'behavior_source_links_one_per_behavior', 'behavior_source_links_pkey', 'behavior_source_links_user_id_key',
    'behaviorlog_import_record_map_import_run_id_record_type_ext_key', 'behaviorlog_import_record_mappings_pkey', 'behaviorlog_import_record_mappings_user_id_id_key',
    'behaviorlog_import_runs_one_applied_import_per_preview_idx', 'behaviorlog_import_runs_one_applied_restore_per_preview_idx', 'behaviorlog_import_runs_pkey', 'behaviorlog_import_runs_user_id_id_key',
    'behaviors_pkey', 'behaviors_user_id_id_key',
    'categories_owner_normalized_name', 'categories_pkey', 'categories_user_id_id_key', 'categories_user_id_name_key',
    'completion_place_labels_pkey',
    'day_notes_pkey', 'day_notes_user_date_key', 'day_notes_user_id_key',
    'imported_interventions_import_run_id_external_id_key', 'imported_interventions_pkey', 'imported_interventions_user_id_id_key',
    'imported_notes_import_run_id_external_id_key', 'imported_notes_pkey', 'imported_notes_user_id_id_key',
    'note_shortcut_states_pkey',
    'occurrence_moves_chain_position_key', 'occurrence_moves_idempotency_key', 'occurrence_moves_pkey', 'occurrence_moves_revises_key', 'occurrence_moves_user_id_id_key',
    'occurrence_source_matches_once_per_behavior', 'occurrence_source_matches_one_standing_completion', 'occurrence_source_matches_pkey', 'occurrence_source_matches_user_id_key',
    'occurrence_status_events_pkey', 'occurrence_status_events_user_id_id_key',
    'occurrence_time_sessions_one_running_per_occurrence_idx', 'occurrence_time_sessions_pkey',
    'occurrences_pkey', 'occurrences_schedule_identity_key', 'occurrences_user_id_id_behavior_id_key', 'occurrences_user_id_id_key',
    'periods_pkey', 'periods_user_id_key',
    'place_label_settings_pkey', 'place_markers_pkey', 'profiles_pkey',
    'reminder_deliveries_imported_intervention_id_key', 'reminder_deliveries_occurrence_id_channel_scheduled_send_at_key', 'reminder_deliveries_pkey',
    'travel_settings_pkey', 'where_suggestion_dismissals_pkey'
-- unique-indexes:end
  ];
  found text[];
begin
  select array_agg(listed.indexname::text order by listed.indexname) into found
  from pg_indexes listed
  where listed.schemaname = 'public' and listed.indexdef ilike 'create unique index%'
    and listed.tablename in (select pg_temp.synced_tables());
  if found is distinct from (select array_agg(item order by item) from unnest(declared) item) then
    raise exception 'Unique indexes on synced tables changed; declare them in ACCOUNT_SYNC_UNIQUE_KEYS and here. Found: %', found;
  end if;
end $$;

-- Every row rule has a control registry row (null controlling kind: row-local).
do $$ begin
  if exists (select 1 from cadence_private.account_sync_contract_row_rules row_rule
      where not exists (select 1 from cadence_private.account_sync_rule_controls control where control.rule = row_rule.rule)) then
    raise exception 'A row rule has no account_sync_rule_controls row: %', (select string_agg(rule, ', ') from cadence_private.account_sync_contract_row_rules row_rule
      where not exists (select 1 from cadence_private.account_sync_rule_controls control where control.rule = row_rule.rule));
  end if;
end $$;

-- Account deletion in any cascade order leaves no head, no change row and no staging.
do $$ begin
  delete from auth.users where id = '41000000-0000-4000-8000-000000000002';
  perform pg_temp.commit_point();
  if exists (select 1 from cadence_private.account_sync_heads where user_id = '41000000-0000-4000-8000-000000000002')
    or exists (select 1 from cadence_private.account_sync_changes where user_id = '41000000-0000-4000-8000-000000000002')
    or exists (select 1 from cadence_private.account_sync_staged_keys) then
    raise exception 'A deleted account left change index rows';
  end if;
end $$;

-- Tombstone retention and force_resync: the purge removes tombstones older than 90 days and
-- raises the floor; a cursor below the floor, or the old epoch after force_resync, reads
-- resync_required.
create temp table retention_start on commit drop as
  select pg_temp.head('41000000-0000-4000-8000-000000000001') as head,
    (select max(seq) from cadence_private.account_sync_changes where user_id = '41000000-0000-4000-8000-000000000001' and deleted) as old_seq;
grant select on retention_start to authenticated, service_role;
update cadence_private.account_sync_changes set changed_at = now() - interval '91 days'
where user_id = '41000000-0000-4000-8000-000000000001' and deleted and seq <= (select old_seq from retention_start);
set local role service_role;
do $$
declare
  purged integer;
begin
  begin
    perform public.purge_account_sync_tombstones(0);
    raise exception 'A purge batch of 0 was accepted';
  exception when invalid_parameter_value then null;
  end;
  purged := public.purge_account_sync_tombstones(10);
  if purged < 1 then raise exception 'The purge removed nothing'; end if;
end $$;
reset role;
do $$ begin
  if exists (select 1 from cadence_private.account_sync_changes where user_id = '41000000-0000-4000-8000-000000000001' and deleted and changed_at < now() - interval '90 days') then
    raise exception 'The purge kept an old tombstone';
  end if;
  if (pg_temp.head('41000000-0000-4000-8000-000000000001')).floor <> (select old_seq from retention_start) then
    raise exception 'The purge raises the floor to the highest purged seq';
  end if;
end $$;
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
do $$
declare
  head cadence_private.account_sync_heads := (select head from retention_start);
  old_seq bigint := (select old_seq from retention_start);
begin
  if public.read_account_sync_changes(15, head.epoch, old_seq - 1) ->> 'status' <> 'resync_required'
    or public.read_account_sync_changes(15, head.epoch, old_seq) ->> 'status' <> 'ok' then
    raise exception 'A cursor below the floor needs a full round';
  end if;
end $$;
reset role;
select cadence_private.account_sync_force_resync('41000000-0000-4000-8000-000000000001');
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000001');
do $$
declare
  head cadence_private.account_sync_heads := (select head from retention_start);
  now_head cadence_private.account_sync_heads := pg_temp.head('41000000-0000-4000-8000-000000000001');
begin
  if now_head.epoch = head.epoch or now_head.floor <> now_head.seq then
    raise exception 'force_resync starts a new epoch at the head';
  end if;
  if public.read_account_sync_changes(15, head.epoch, now_head.seq) ->> 'status' <> 'resync_required'
    or public.read_account_sync_changes(15, now_head.epoch, now_head.seq) ->> 'status' <> 'ok' then
    raise exception 'The old epoch needs a full round after force_resync';
  end if;
end $$;
reset role;

-- Large pages (§2.2, SYNC-05, SYNC-06): a transaction of 9,909 synced rows is sent whole, and
-- a 5,000-row page of smaller transactions is read, each within the authenticated role's
-- 8 s statement timeout (the function's own 25 s applies through PostgREST). A lookup per
-- change row into the projected page was quadratic: 5,000 rows took 5 to 17 s, 9,909 rows 20 s or more.
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('41000000-0000-4000-8000-000000000003', 'authenticated', 'authenticated', 'ticket-410-delta-large@example.invalid', '{}', '{}');
insert into public.day_notes (user_id, local_date, note)
select '41000000-0000-4000-8000-000000000003', date '2000-01-01' + day, 'Large ' || day from generate_series(1, 9900) day;
select pg_temp.next_transaction();
create temp table large_start on commit drop as select pg_temp.head('41000000-0000-4000-8000-000000000003') as head;
grant select on large_start to authenticated;
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000003');
set local statement_timeout = '8s';
do $$
declare
  head cadence_private.account_sync_heads := (select head from large_start);
  reply jsonb := public.read_account_sync_changes(15, head.epoch, 0, 5000);
begin
  if reply ->> 'status' <> 'ok' or jsonb_array_length(reply -> 'changes') <> 9909
    or (reply ->> 'nextCursor')::bigint <> head.seq or not (reply ->> 'complete')::boolean
    or exists (select 1 from jsonb_array_elements(reply -> 'changes') change
      where (change ->> 'seq')::bigint <> head.seq or change ->> 'kind' = 'day_note' and change -> 'value' = 'null'::jsonb) then
    raise exception 'A 9,909-row transaction was not read whole: % % % %', reply ->> 'status',
      jsonb_array_length(reply -> 'changes'), reply ->> 'nextCursor', reply ->> 'remaining';
  end if;
end $$;
reset statement_timeout;
reset role;
do $$
begin
  for batch in 0..5 loop
    update public.day_notes set note = note || '.'
    where user_id = '41000000-0000-4000-8000-000000000003'
      and local_date between date '2000-01-01' + batch * 1000 + 1 and date '2000-01-01' + (batch + 1) * 1000;
    perform pg_temp.next_transaction();
  end loop;
end $$;
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000003');
set local statement_timeout = '8s';
do $$
declare
  head cadence_private.account_sync_heads := (select head from large_start);
  reply jsonb := public.read_account_sync_changes(15, head.epoch, head.seq, 5000);
begin
  if reply ->> 'status' <> 'ok' or jsonb_array_length(reply -> 'changes') <> 5000
    or (reply ->> 'nextCursor')::bigint <> head.seq + 5 or (reply ->> 'remaining')::integer <> 1000
    or (reply ->> 'complete')::boolean
    or not exists (select 1 from jsonb_array_elements(reply -> 'changes') change where change #>> '{value,note}' like 'Large %.') then
    raise exception 'A 5,000-row page is wrong: % % % %', reply ->> 'status',
      jsonb_array_length(reply -> 'changes'), reply ->> 'nextCursor', reply ->> 'remaining';
  end if;
end $$;
reset statement_timeout;
reset role;

rollback;

-- Part 2: real commits. Two dblink sessions on this server write committed rows for two
-- accounts created here, and the block deletes both accounts at the end and on any failure.
-- The local stack's database answers on the Docker network as "db"; a loopback connection is
-- trusted, which dblink refuses for a non-superuser.
begin;
create extension if not exists dblink schema extensions;

create function pg_temp.open_session(session_name text) returns void language plpgsql as $$
declare
  candidate text;
  same_server boolean;
begin
  foreach candidate in array array['db', 'supabase_db_habit-tracking-app'] loop
    begin
      perform extensions.dblink_connect(session_name, format('host=%s port=5432 dbname=%s user=postgres password=postgres application_name=ticket-410-smoke', candidate, current_database()));
      select confirmed into same_server from extensions.dblink(session_name, format(
        'select exists (select 1 from pg_stat_activity where pid = %s and backend_start = %L::timestamptz)',
        pg_backend_pid(), (select backend_start from pg_stat_activity where pid = pg_backend_pid()))) as answer(confirmed boolean);
      if same_server then return; end if;
      perform extensions.dblink_disconnect(session_name);
    exception when sqlclient_unable_to_establish_sqlconnection or connection_exception then null;
    end;
  end loop;
  raise exception 'No dblink connection reaches this database server';
end;
$$;

do $$
declare
  first_owner constant uuid := '41000000-0000-4000-8000-0000000000c1';
  second_owner constant uuid := '41000000-0000-4000-8000-0000000000c2';
  note_a constant uuid := '41000000-0000-4000-8000-0000000000a1';
  note_b constant uuid := '41000000-0000-4000-8000-0000000000b1';
  note_c constant uuid := '41000000-0000-4000-8000-0000000000a2';
  start_seq bigint;
  second_start bigint;
  seq_a bigint;
  seq_b bigint;
begin
  perform pg_temp.open_session('ticket410_first');
  perform pg_temp.open_session('ticket410_second');
  begin
    perform extensions.dblink_exec('ticket410_first', format($remote$
      insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
        (%1$L, 'authenticated', 'authenticated', 'ticket-410-commit-a@example.invalid', '{}', '{}'),
        (%2$L, 'authenticated', 'authenticated', 'ticket-410-commit-b@example.invalid', '{}', '{}');
      insert into public.day_notes (id, user_id, local_date, note) values
        (%3$L, %1$L, date '2026-02-01', 'A'), (%4$L, %1$L, date '2026-02-02', 'B'), (%5$L, %2$L, date '2026-02-01', 'C');
    $remote$, first_owner, second_owner, note_a, note_b, note_c));
    start_seq := (select seq from cadence_private.account_sync_heads where user_id = first_owner);
    second_start := (select seq from cadence_private.account_sync_heads where user_id = second_owner);
    if start_seq is null or second_start is null then raise exception 'A committed account has no head'; end if;

    -- Commit order, not statement order: the first session writes first and commits last.
    perform extensions.dblink_exec('ticket410_first', 'begin');
    perform extensions.dblink_exec('ticket410_first', format('update public.day_notes set note = %L where id = %L', 'A2', note_a));
    perform extensions.dblink_exec('ticket410_second', 'begin');
    perform extensions.dblink_exec('ticket410_second', format('update public.day_notes set note = %L where id = %L', 'B2', note_b));
    perform extensions.dblink_exec('ticket410_second', 'commit');
    perform extensions.dblink_exec('ticket410_first', format('update public.day_notes set note = %L where id = %L', 'A3', note_a));
    perform extensions.dblink_exec('ticket410_first', 'commit');
    select seq into seq_a from cadence_private.account_sync_changes where user_id = first_owner and kind = 'day_note' and entity_id = note_a::text;
    select seq into seq_b from cadence_private.account_sync_changes where user_id = first_owner and kind = 'day_note' and entity_id = note_b::text;
    if seq_b <> start_seq + 1 or seq_a <> start_seq + 2 then
      raise exception 'Seq order is not commit order: B % and A % after %', seq_b, seq_a, start_seq;
    end if;
    -- One seq per transaction: two statements in the first session took one seq.
    if (select seq from cadence_private.account_sync_heads where user_id = first_owner) <> start_seq + 2 then
      raise exception 'A committed transaction took more than one seq';
    end if;

    -- One transaction writing two accounts takes one seq on each head.
    perform extensions.dblink_exec('ticket410_first', format(
      'update public.day_notes set note = note || %L where id in (%L, %L)', '+', note_b, note_c));
    if (select seq from cadence_private.account_sync_heads where user_id = first_owner) <> start_seq + 3
      or (select seq from cadence_private.account_sync_heads where user_id = second_owner) <> second_start + 1
      or (select seq from cadence_private.account_sync_changes where user_id = second_owner and kind = 'day_note' and entity_id = note_c::text) <> second_start + 1 then
      raise exception 'A multi-account transaction did not take one seq per account';
    end if;
    -- A rolled-back transaction leaves no change row and no seq.
    perform extensions.dblink_exec('ticket410_first', 'begin');
    perform extensions.dblink_exec('ticket410_first', format('update public.day_notes set note = %L where id = %L', 'gone', note_a));
    perform extensions.dblink_exec('ticket410_first', 'rollback');
    if (select seq from cadence_private.account_sync_heads where user_id = first_owner) <> start_seq + 3 then
      raise exception 'A rolled-back transaction moved the head';
    end if;
  exception when others then
    perform extensions.dblink_exec('ticket410_second', 'rollback');
    perform extensions.dblink_exec('ticket410_first', 'rollback');
    perform extensions.dblink_exec('ticket410_first', format('delete from auth.users where id in (%L, %L)', first_owner, second_owner));
    perform extensions.dblink_disconnect('ticket410_first');
    perform extensions.dblink_disconnect('ticket410_second');
    raise;
  end;
  perform extensions.dblink_exec('ticket410_first', format('delete from auth.users where id in (%L, %L)', first_owner, second_owner));
  if exists (select 1 from cadence_private.account_sync_heads where user_id in (first_owner, second_owner)) then
    raise exception 'Deleting the committed accounts left their heads';
  end if;
  perform extensions.dblink_disconnect('ticket410_first');
  perform extensions.dblink_disconnect('ticket410_second');
end $$;

rollback;
