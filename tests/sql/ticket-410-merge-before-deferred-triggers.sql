-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/ticket-410-merge-before-deferred-triggers.sql
-- Ticket 410, part A fix (docs/plans/2026-12-10-incremental-delta-sync.md §3.1, §12 I18;
-- sync chaos seed 52). A deferred product trigger can write a synced row during an apply:
-- cadence_private.verify_behavior_routine fills a parent's default shared times when a written
-- child's parent has none. The device's merge does not hold that write. Contracts 8 to 14
-- check the merge before the deferred triggers, so the write reaches the device as a hosted
-- change on its next round. At 15:
-- - the full apply checks the merge before the deferred triggers too, replies with that
--   snapshot, and its cursor is the head before its own seq, so the device rereads the fill;
-- - a delta apply refuses with the force-full hint instead of "differs from the accepted
--   merge", which the device would retry unchanged.
-- Everything rolls back.
\set ON_ERROR_STOP on

begin;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('41000000-0000-4000-8000-000000000021', 'authenticated', 'authenticated', 'ticket-410-deferred@example.invalid', '{}', '{}');

create function pg_temp.act_as(owner uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', owner, 'role', 'authenticated')::text, true);
$$;
-- Stands in for a new transaction: the queued seq runs now and the head forgets this one.
create function pg_temp.next_transaction() returns void language plpgsql security definer as $$
begin
  set constraints all immediate;
  set constraints all deferred;
  update cadence_private.account_sync_heads set last_xact = null;
end;
$$;
create function pg_temp.head(owner uuid) returns cadence_private.account_sync_heads language sql security definer as $$
  select * from cadence_private.account_sync_heads where user_id = owner
$$;
grant execute on function pg_temp.act_as(uuid), pg_temp.next_transaction(), pg_temp.head(uuid) to authenticated;

-- A daily Behavior with the given times, through the web's create RPC.
create function pg_temp.create_behavior(owner uuid, title text, times time[])
returns uuid language plpgsql as $$
declare
  recorded_at timestamptz := clock_timestamp();
  entries jsonb;
  snapshot jsonb;
begin
  select jsonb_agg(jsonb_build_object('id', null, 'kind', 'exact', 'preset', null,
      'start_time', t.start_time::text, 'end_time', null, 'sort_order', t.n - 1) order by t.n)
  into entries from unnest(times) with ordinality t(start_time, n);
  snapshot := jsonb_build_object('category_id', null, 'location_text', null, 'where_kind', 'home',
    'schedule_graph', jsonb_build_array(jsonb_build_object(
      'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1), 'sort_order', 0,
      'time_entries', (select jsonb_agg(entry - 'id') from jsonb_array_elements(entries) entry))),
    'browser_reminder_enabled', true, 'email_reminder_enabled', false, 'reminder_offset_minutes', 0,
    'active', true, 'timezone', 'UTC');
  perform pg_temp.act_as(owner);
  return (public.create_behavior_with_schedule_graph(
    jsonb_build_object('category_id', null, 'title', title, 'description', null,
      'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1),
      'scheduled_time', times[1]::text, 'timezone', 'UTC', 'browser_reminder_enabled', true,
      'email_reminder_enabled', false, 'reminder_offset_minutes', 0, 'active', true, 'archived_at', null,
      'archive_notes', '[]'::jsonb, 'default_duration_minutes', null, 'end_date', null,
      'auto_archived_at', null, 'location_text', null, 'where_kind', 'home', 'created_at', recorded_at),
    jsonb_build_object('previous_title', null, 'next_title', title, 'previous_description', null,
      'next_description', null, 'changed_fields', jsonb_build_array('title'),
      'recorded_at', recorded_at, 'source', 'manual', 'reason', null),
    jsonb_build_object('event_kind', 'baseline', 'previous_configuration', null, 'next_configuration', snapshot,
      'changed_fields', '["category_id","location_text","where_kind","schedule_graph","browser_reminder_enabled","email_reminder_enabled","reminder_offset_minutes","active","timezone"]'::jsonb,
      'recorded_at', recorded_at, 'effective_at', recorded_at,
      'effective_local_date', (recorded_at at time zone 'UTC')::date,
      'timezone', 'UTC', 'source', 'manual', 'reason_code', 'behavior_created'),
    jsonb_build_array(jsonb_build_object('id', null,
      'recurrence_rule', jsonb_build_object('frequency', 'daily', 'interval', 1), 'sort_order', 0, 'time_entries', entries))) ->> 'id')::uuid;
end;
$$;

-- The device's round: its edit runs in a rolled-back subtransaction (before the deferred
-- triggers), and the hosted diff is the plan, the edited snapshot its merge.
create function pg_temp.device_plan(contract integer, change text, key text) returns jsonb language plpgsql as $$
declare
  before_snapshot jsonb := public.read_account_sync_snapshot(contract);
  after_snapshot jsonb;
  writes jsonb;
  plan jsonb;
begin
  begin
    execute change;
    after_snapshot := public.read_account_sync_snapshot(contract);
    raise exception using errcode = 'CS001', message = 'Roll back the device edit.';
  exception when sqlstate 'CS001' then null;
  end;
  select coalesce(jsonb_agg(jsonb_build_object('kind', a.entity ->> 'kind', 'id', a.entity ->> 'id', 'operation', 'upsert',
      'expected', coalesce(b.entity -> 'value', 'null'::jsonb), 'value', a.entity -> 'value') order by a.entity ->> 'kind', a.entity ->> 'id'), '[]'::jsonb)
  into writes
  from jsonb_array_elements(after_snapshot -> 'entities') a(entity)
  left join jsonb_array_elements(before_snapshot -> 'entities') b(entity)
    on b.entity ->> 'kind' = a.entity ->> 'kind' and b.entity ->> 'id' = a.entity ->> 'id'
  where b.entity -> 'value' is distinct from a.entity -> 'value';
  plan := jsonb_build_object('writes', writes, 'mergedFingerprint', after_snapshot ->> 'fingerprint', 'conflicts', '[]'::jsonb);
  return jsonb_build_object('schemaVersion', 1, 'contract', contract, 'idempotencyKey', key,
    'baselineFingerprint', before_snapshot ->> 'fingerprint', 'localFingerprint', before_snapshot ->> 'fingerprint',
    'hostedFingerprint', before_snapshot ->> 'fingerprint',
    'planFingerprint', encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(plan), 'UTF8'), 'sha256'), 'hex'),
    'plan', plan, 'attemptedAt', '2026-12-13T12:00:00.000000Z', 'merged', after_snapshot);
end;
$$;

create table pg_temp.fixture (name text primary key, id uuid not null);
grant select on pg_temp.fixture to authenticated;

-- A parent with two times and a child on its own schedule. Attaching the child fills the
-- parent's default shared times (the deferred check runs at the next transaction).
do $$
declare
  owner constant uuid := '41000000-0000-4000-8000-000000000021';
  parent uuid := pg_temp.create_behavior(owner, 'Morning', array['07:00', '09:00']::time[]);
  child uuid := pg_temp.create_behavior(owner, 'Stretch', array['07:30']::time[]);
begin
  insert into pg_temp.fixture values ('parent', parent), ('child', child);
  update public.behaviors set parent_behavior_id = parent, sub_behavior_sort_order = 0 where id = child;
end $$;
select pg_temp.next_transaction();
do $$
begin
  if (select routine_schedule ->> 'kind' from public.behaviors where id = (select id from pg_temp.fixture where name = 'parent')) is distinct from 'parent' then
    raise exception 'The fixture parent has no default shared times';
  end if;
end $$;

-- The device's edit: the parent's shared times are cleared through a configuration revision,
-- and the child is written too (any write of a child runs the deferred check on its parent).
-- A BehaviorLog restore on a Mac produced this pair in chaos seed 52.
create function pg_temp.edit() returns text language sql stable as $$
  select format($c$
    select cadence_private.insert_behavior_configuration_event(%1$L, %2$L,
      cadence_private.current_behavior_configuration_snapshot(%1$L, %2$L),
      cadence_private.current_behavior_configuration_snapshot(%1$L, %2$L) - 'routine_schedule',
      jsonb_build_object('event_kind', 'revision',
        'previous_configuration', cadence_private.current_behavior_configuration_snapshot(%1$L, %2$L),
        'next_configuration', cadence_private.current_behavior_configuration_snapshot(%1$L, %2$L) - 'routine_schedule',
        'changed_fields', '["routine_schedule"]'::jsonb, 'recorded_at', now(), 'effective_at', now(),
        'effective_local_date', (now() at time zone 'UTC')::date, 'timezone', 'UTC',
        'source', 'manual', 'reason_code', 'routine_changed'));
    update public.behaviors set routine_schedule = null where id = %2$L;
    update public.behaviors set sub_behavior_sort_order = 1 where id = %3$L;
  $c$, '41000000-0000-4000-8000-000000000021', (select id from pg_temp.fixture where name = 'parent'),
    (select id from pg_temp.fixture where name = 'child'))
$$;
-- The three device rounds, planned as the database owner against one hosted state (each
-- apply below rolls back): contract 15 full, contract 14 full, contract 15 delta.
create table pg_temp.requests (name text primary key, request jsonb not null);
grant select on pg_temp.requests to authenticated;
select pg_temp.next_transaction();
select pg_temp.act_as('41000000-0000-4000-8000-000000000021');
do $$
declare
  head cadence_private.account_sync_heads := pg_temp.head('41000000-0000-4000-8000-000000000021');
  request jsonb;
  keys jsonb;
  merged_w jsonb;
  hosted_w jsonb;
  plan jsonb;
begin
  request := pg_temp.device_plan(15, pg_temp.edit(), repeat('a', 64));
  if not exists (select 1 from jsonb_array_elements(request #> '{plan,writes}') w where w ->> 'kind' = 'configuration_event')
    or (select count(*) from jsonb_array_elements(request #> '{plan,writes}') w where w ->> 'kind' = 'behavior') <> 2 then
    raise exception 'The device plan is not the parent, the child and a configuration event: %', request #> '{plan,writes}';
  end if;
  insert into pg_temp.requests values ('full 15', request);
  insert into pg_temp.requests values ('full 14', pg_temp.device_plan(14, pg_temp.edit(), repeat('b', 64)));

  -- The delta round's W: every written key and the profile.
  select jsonb_agg(jsonb_build_array(k.kind, k.id) order by k.kind collate "C", k.id collate "C") into keys
  from (
    select w ->> 'kind' as kind, w ->> 'id' as id from jsonb_array_elements(request #> '{plan,writes}') w
    union select 'profile', 'profile'
  ) k;
  select jsonb_agg(entity order by entity ->> 'kind' collate "C", entity ->> 'id' collate "C") into merged_w
  from jsonb_array_elements(request #> '{merged,entities}') entity
  where exists (select 1 from jsonb_array_elements(keys) k where k ->> 0 = entity ->> 'kind' and k ->> 1 = entity ->> 'id');
  hosted_w := cadence_private.project_account_sync_snapshot(cadence_private.account_sync_working_snapshot(keys), 15);
  plan := jsonb_build_object('writes', request #> '{plan,writes}', 'mergedFingerprint', cadence_private.account_sync_fingerprint(merged_w),
    'conflicts', '[]'::jsonb);
  insert into pg_temp.requests values ('delta 15', jsonb_build_object('schemaVersion', 1, 'contract', 15, 'mode', 'delta',
    'epoch', head.epoch, 'baseCursor', head.seq, 'workingKeys', keys, 'idempotencyKey', repeat('c', 64),
    'baselineFingerprint', hosted_w ->> 'fingerprint', 'localFingerprint', hosted_w ->> 'fingerprint',
    'hostedFingerprint', hosted_w ->> 'fingerprint',
    'planFingerprint', encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(plan), 'UTF8'), 'sha256'), 'hex'),
    'plan', plan, 'attemptedAt', '2026-12-13T12:00:00.000000Z'));
end $$;

set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000021');
do $$
declare
  owner constant uuid := '41000000-0000-4000-8000-000000000021';
  parent_id constant text := (select id::text from pg_temp.fixture where name = 'parent');
  head cadence_private.account_sync_heads := pg_temp.head(owner);
  request jsonb;
  reply jsonb;
  changes jsonb;
  message text;
  hint text;
begin
  -- Contract 15, full: applied; the reply is the accepted merge (the parent without shared
  -- times); its cursor is the head before the apply's seq, so the device's next delta read
  -- carries the deferred fill as a hosted change.
  request := (select r.request from pg_temp.requests r where r.name = 'full 15');
  begin
    reply := public.apply_account_sync_plan(request - 'merged');
    if reply ->> 'status' <> 'applied' or reply ->> 'fingerprint' <> request #>> '{plan,mergedFingerprint}'
      or reply #>> '{snapshot,fingerprint}' <> request #>> '{plan,mergedFingerprint}' then
      raise exception 'The full reply at 15 is not the accepted merge: %', reply - 'snapshot';
    end if;
    if (select entity #> '{value,routine_schedule}' from jsonb_array_elements(reply #> '{snapshot,entities}') entity
        where entity ->> 'kind' = 'behavior' and entity ->> 'id' = parent_id) <> 'null'::jsonb then
      raise exception 'The full reply at 15 carries the deferred fill';
    end if;
    if (pg_temp.head(owner)).seq <> head.seq + 1 then raise exception 'The full apply took no seq'; end if;
    if (reply #>> '{cursor,seq}')::bigint <> head.seq or (reply #>> '{cursor,epoch}')::uuid <> head.epoch then
      raise exception 'The full reply at 15 has cursor %, not the head before its seq (%)', reply -> 'cursor', head.seq;
    end if;
    changes := public.read_account_sync_changes(15, head.epoch, (reply #>> '{cursor,seq}')::bigint);
    if (select change #>> '{value,routine_schedule,kind}' from jsonb_array_elements(changes -> 'changes') change
        where change ->> 'kind' = 'behavior' and change ->> 'id' = parent_id) is distinct from 'parent' then
      raise exception 'The delta read after the reply cursor lacks the deferred fill: %', changes -> 'changes';
    end if;
    if (select result_fingerprint || ':' || mode || ':' || coalesce(result_cursor::text, 'none')
        from public.account_sync_apply_receipts where idempotency_key = repeat('a', 64))
        <> (request #>> '{plan,mergedFingerprint}') || ':full:none' then
      raise exception 'The full receipt at 15 changed';
    end if;
    raise exception using errcode = 'CS002', message = 'Roll back the contract-15 full apply.';
  exception when sqlstate 'CS002' then null;
  end;

  -- Contract 14, full: as before the fix (the control).
  request := (select r.request from pg_temp.requests r where r.name = 'full 14');
  begin
    reply := public.apply_account_sync_plan(request - 'merged');
    if reply ->> 'status' <> 'applied' or reply ? 'cursor' or reply ->> 'fingerprint' <> request #>> '{plan,mergedFingerprint}' then
      raise exception 'The contract-14 full reply changed: %', reply - 'snapshot';
    end if;
    raise exception using errcode = 'CS002', message = 'Roll back the contract-14 full apply.';
  exception when sqlstate 'CS002' then null;
  end;

  -- Contract 15, delta, the parent in W: the round runs full instead of a refusal the device
  -- would retry unchanged.
  request := (select r.request from pg_temp.requests r where r.name = 'delta 15');
  begin
    perform public.apply_account_sync_plan(request);
    raise exception 'A delta apply whose rows a deferred trigger changed was accepted';
  exception when sqlstate 'P0001' then
    get stacked diagnostics message = message_text, hint = pg_exception_hint;
    if message <> 'The hosted account changed during synchronization.' or coalesce(hint, '') <> 'account_sync_force_full' then
      raise exception 'A delta apply whose rows a deferred trigger changed refused "%" (hint "%")', message, hint;
    end if;
  end;
end $$;
reset role;

rollback;
