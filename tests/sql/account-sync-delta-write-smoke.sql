-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/account-sync-delta-write-smoke.sql
-- Ticket 410 (docs/plans/2026-12-10-incremental-delta-sync.md §3, §8.2 step 4): the delta
-- apply. Part 1 runs in one rolled-back transaction, standing in for a new transaction by
-- clearing the head's last_xact: the head check, the step-2 mismatch, T not within W, a
-- receipt replay after the head moved, two rounds at one cursor that differ only by a rowless
-- working key, and the cursor in delta and full replies. Part 2 commits real transactions
-- through dblink: the race (a web write that staged a key outside W commits after the apply
-- passed step 2), a concurrent product transaction that must not deadlock with the apply, and
-- a full apply at 15 whose own seq does not follow the head it read (§3.1, §12 I18).
-- Part 2 deletes what it created, also on failure.
\set ON_ERROR_STOP on

begin;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('41000000-0000-4000-8000-000000000011', 'authenticated', 'authenticated', 'ticket-410-write@example.invalid', '{}', '{}');

create function pg_temp.act_as(owner uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', owner, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.next_transaction() returns void language plpgsql security definer as $$
begin
  set constraints cadence_private.account_sync_assign_seq immediate;
  set constraints cadence_private.account_sync_assign_seq deferred;
  update cadence_private.account_sync_heads set last_xact = null;
end;
$$;
create function pg_temp.head(owner uuid) returns cadence_private.account_sync_heads language sql security definer as $$
  select * from cadence_private.account_sync_heads where user_id = owner
$$;
-- A web write (a Server Action writes through the service's own grants).
create function pg_temp.web_write(note_id uuid, note text) returns void language sql security definer as $$
  update public.day_notes set note = web_write.note where id = note_id
$$;
grant execute on function pg_temp.act_as(uuid), pg_temp.next_transaction(), pg_temp.head(uuid), pg_temp.web_write(uuid, text) to authenticated;

-- The caller's rows of these keys, projected at 15: what a device holds for W.
create function pg_temp.working(keys jsonb) returns jsonb language sql as $$
  select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_working_snapshot(keys), 15)
$$;
-- The day note entity of W with a new note.
create function pg_temp.with_note(entities jsonb, note_id uuid, note text) returns jsonb language sql as $$
  select coalesce(jsonb_agg(case when entity ->> 'id' = note_id::text
    then jsonb_set(entity, '{value,note}', to_jsonb(note)) else entity end order by position), '[]'::jsonb)
  from jsonb_array_elements(entities) with ordinality listed(entity, position)
$$;
create function pg_temp.note_write(entities jsonb, note_id uuid, note text) returns jsonb language sql as $$
  select jsonb_build_object('kind', 'day_note', 'id', note_id, 'operation', 'upsert', 'expected', entity -> 'value',
    'value', jsonb_set(entity -> 'value', '{note}', to_jsonb(note)))
  from jsonb_array_elements(entities) entity where entity ->> 'id' = note_id::text
$$;
-- The §3.2 delta idempotency key, as accountSyncDeltaIdempotencyKey computes it.
create function pg_temp.delta_key(epoch uuid, base bigint, keys jsonb, fingerprint text, merged text) returns text language sql as $$
  select encode(extensions.digest(convert_to('contract:15:delta:link:' || epoch || ':' || base || ':token:'
    || encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(keys), 'UTF8'), 'sha256'), 'hex')
    || ':' || fingerprint || ':' || fingerprint || ':' || fingerprint || ':' || merged, 'UTF8'), 'sha256'), 'hex')
$$;
create function pg_temp.delta_payload(keys jsonb, writes jsonb, merged_entities jsonb, epoch uuid, base bigint,
  hosted_fingerprint text default null, key text default null) returns jsonb language sql as $$
  with plan as (
    select jsonb_build_object('writes', writes, 'mergedFingerprint', cadence_private.account_sync_fingerprint(merged_entities),
      'conflicts', '[]'::jsonb) as value, coalesce(hosted_fingerprint, pg_temp.working(keys) ->> 'fingerprint') as hosted
  )
  select jsonb_build_object(
    'schemaVersion', 1, 'contract', 15, 'mode', 'delta', 'epoch', epoch, 'baseCursor', base, 'workingKeys', keys,
    'idempotencyKey', coalesce(key, pg_temp.delta_key(epoch, base, keys, plan.hosted, plan.value ->> 'mergedFingerprint')),
    'baselineFingerprint', plan.hosted, 'localFingerprint', plan.hosted, 'hostedFingerprint', plan.hosted,
    'planFingerprint', encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(plan.value), 'UTF8'), 'sha256'), 'hex'),
    'plan', plan.value, 'attemptedAt', '2026-12-13T12:00:00.000000Z')
  from plan
$$;
grant execute on function pg_temp.working(jsonb), pg_temp.with_note(jsonb, uuid, text), pg_temp.note_write(jsonb, uuid, text),
  pg_temp.delta_key(uuid, bigint, jsonb, text, text), pg_temp.delta_payload(jsonb, jsonb, jsonb, uuid, bigint, text, text) to authenticated;

-- A failing apply must refuse with the "changed" message, with or without the force-full hint.
create function pg_temp.expect_changed(payload jsonb, force_full boolean, label text) returns void language plpgsql as $$
declare
  message text;
  hint text;
begin
  begin
    perform public.apply_account_sync_plan(payload);
  exception when sqlstate 'P0001' then
    get stacked diagnostics message = message_text, hint = pg_exception_hint;
    if message <> 'The hosted account changed during synchronization.' then
      raise exception '%: unexpected refusal %', label, message;
    end if;
    if (coalesce(hint, '') = 'account_sync_force_full') <> force_full then
      raise exception '%: the hint is "%"', label, hint;
    end if;
    return;
  end;
  raise exception '%: the apply was accepted', label;
end;
$$;
grant execute on function pg_temp.expect_changed(jsonb, boolean, text) to authenticated;

insert into public.day_notes (id, user_id, local_date, note) values
  ('41000000-0000-4000-8000-0000000000d1', '41000000-0000-4000-8000-000000000011', date '2026-03-01', 'In W'),
  ('41000000-0000-4000-8000-0000000000d2', '41000000-0000-4000-8000-000000000011', date '2026-03-02', 'Outside W');
select pg_temp.next_transaction();

set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000011');
do $$
declare
  owner constant uuid := '41000000-0000-4000-8000-000000000011';
  in_w constant uuid := '41000000-0000-4000-8000-0000000000d1';
  outside_w constant uuid := '41000000-0000-4000-8000-0000000000d2';
  rowless constant text := '41000000-0000-4000-8000-0000000000d9';
  keys jsonb := jsonb_build_array(jsonb_build_array('day_note', in_w::text));
  head cadence_private.account_sync_heads := pg_temp.head(owner);
  entities jsonb := pg_temp.working(keys) -> 'entities';
  payload jsonb;
  reply jsonb;
  replay jsonb;
  first_key text;
  second_key text;
begin
  if jsonb_array_length(entities) <> 1 then raise exception 'W holds % rows', jsonb_array_length(entities); end if;

  -- The head check: a cursor behind the head is a plain "changed" (the device reads the delta
  -- and replans); another epoch forces a full round.
  payload := pg_temp.delta_payload(keys, jsonb_build_array(pg_temp.note_write(entities, in_w, 'Mac')), pg_temp.with_note(entities, in_w, 'Mac'), head.epoch, head.seq - 1);
  perform pg_temp.expect_changed(payload, false, 'A cursor behind the head');
  payload := pg_temp.delta_payload(keys, jsonb_build_array(pg_temp.note_write(entities, in_w, 'Mac')), pg_temp.with_note(entities, in_w, 'Mac'), gen_random_uuid(), head.seq);
  perform pg_temp.expect_changed(payload, true, 'Another epoch');
  -- The step-2 mismatch: the cursor matches but W's rows are not what the device planned on.
  payload := pg_temp.delta_payload(keys, jsonb_build_array(pg_temp.note_write(entities, in_w, 'Mac')), pg_temp.with_note(entities, in_w, 'Mac'), head.epoch, head.seq, repeat('0', 64));
  perform pg_temp.expect_changed(payload, true, 'Rows that differ at the cursor');
  -- T not within W: a write to a key outside W (as a cascade or trigger would) forces a full round.
  payload := pg_temp.delta_payload(keys, jsonb_build_array(pg_temp.note_write(entities, in_w, 'Mac'),
    pg_temp.note_write(pg_temp.working(jsonb_build_array(jsonb_build_array('day_note', outside_w::text))) -> 'entities', outside_w, 'Escaped')),
    pg_temp.with_note(entities, in_w, 'Mac'), head.epoch, head.seq);
  perform pg_temp.expect_changed(payload, true, 'A write outside W');
  if (select note from public.day_notes where id = outside_w) <> 'Outside W' then raise exception 'A refused apply kept a write'; end if;
  if (pg_temp.head(owner)).seq <> head.seq then raise exception 'A refused apply moved the head'; end if;

  -- An accepted delta apply: its own seq follows the cursor, and the reply carries W's
  -- touched rows and the new cursor.
  payload := pg_temp.delta_payload(keys, jsonb_build_array(pg_temp.note_write(entities, in_w, 'Mac')), pg_temp.with_note(entities, in_w, 'Mac'), head.epoch, head.seq);
  reply := public.apply_account_sync_plan(payload);
  if reply ->> 'status' <> 'applied' or (reply #>> '{cursor,seq}')::bigint <> head.seq + 1 or (reply #>> '{cursor,epoch}')::uuid <> head.epoch then
    raise exception 'The delta reply cursor is wrong: %', reply;
  end if;
  if jsonb_array_length(reply -> 'rows') <> 1 or reply #>> '{rows,0,kind}' <> 'day_note' or reply #>> '{rows,0,value,note}' <> 'Mac' then
    raise exception 'The delta reply rows are wrong: %', reply -> 'rows';
  end if;
  if reply ? 'snapshot' then raise exception 'A delta reply carries the whole snapshot'; end if;
  if (select mode || ':' || base_cursor || ':' || result_cursor from public.account_sync_apply_receipts where idempotency_key = payload ->> 'idempotencyKey')
      <> 'delta:' || head.seq || ':' || (head.seq + 1) then
    raise exception 'The delta receipt does not record its cursors';
  end if;

  -- A receipt replay after the head moved returns the stored reply unchanged.
  perform pg_temp.next_transaction();
  perform pg_temp.web_write(outside_w, 'Web');
  perform pg_temp.next_transaction();
  replay := public.apply_account_sync_plan(payload || jsonb_build_object('attemptedAt', '2026-12-13T12:05:00.000000Z'));
  if replay <> reply then raise exception 'A delta replay after the head moved changed the reply: %', replay; end if;

  -- Two no-op rounds at one cursor that differ only by a rowless working key: distinct keys,
  -- both accepted, both replying with the unchanged cursor.
  head := pg_temp.head(owner);
  entities := pg_temp.working(keys) -> 'entities';
  payload := pg_temp.delta_payload(keys, '[]'::jsonb, entities, head.epoch, head.seq);
  first_key := payload ->> 'idempotencyKey';
  reply := public.apply_account_sync_plan(payload);
  payload := pg_temp.delta_payload(keys || jsonb_build_array(jsonb_build_array('day_note', rowless)), '[]'::jsonb, entities, head.epoch, head.seq);
  second_key := payload ->> 'idempotencyKey';
  if first_key = second_key then raise exception 'A rowless working key did not change the delta key'; end if;
  replay := public.apply_account_sync_plan(payload);
  if (reply #>> '{cursor,seq}')::bigint <> head.seq or (replay #>> '{cursor,seq}')::bigint <> head.seq
    or reply -> 'rows' <> '[]'::jsonb or replay ->> 'fingerprint' <> reply ->> 'fingerprint' then
    raise exception 'No-op delta rounds reply % and %', reply, replay;
  end if;
  if (pg_temp.head(owner)).seq <> head.seq then raise exception 'A no-op delta round moved the head'; end if;
  -- The same key with the other working set is a reuse error, which the distinct keys avoid.
  begin
    perform public.apply_account_sync_plan(payload || jsonb_build_object('idempotencyKey', first_key));
    raise exception 'A reused delta key was accepted for another working set';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'The account synchronization idempotency key was reused with another request.' then raise; end if;
  end;

  -- The full apply at 15 replies with the cursor of its own commit-time seq; at 14 it has none.
  head := pg_temp.head(owner);
  declare
    full_snapshot jsonb := public.read_account_sync_snapshot(15);
    merged jsonb := pg_temp.with_note(full_snapshot -> 'entities', in_w, 'Full');
    full_payload jsonb;
  begin
    full_payload := jsonb_build_object('schemaVersion', 1, 'contract', 15, 'idempotencyKey', repeat('c', 64),
      'baselineFingerprint', full_snapshot ->> 'fingerprint', 'localFingerprint', full_snapshot ->> 'fingerprint',
      'hostedFingerprint', full_snapshot ->> 'fingerprint',
      'plan', jsonb_build_object('writes', jsonb_build_array(pg_temp.note_write(full_snapshot -> 'entities', in_w, 'Full')),
        'mergedFingerprint', cadence_private.account_sync_fingerprint(merged), 'conflicts', '[]'::jsonb),
      'attemptedAt', '2026-12-13T12:00:00.000000Z');
    full_payload := full_payload || jsonb_build_object('planFingerprint',
      encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(full_payload -> 'plan'), 'UTF8'), 'sha256'), 'hex'));
    reply := public.apply_account_sync_plan(full_payload);
    if (reply #>> '{cursor,seq}')::bigint <> head.seq + 1 or (pg_temp.head(owner)).seq <> head.seq + 1 then
      raise exception 'The full reply at 15 has the wrong cursor: %', reply -> 'cursor';
    end if;
    if public.read_account_sync_changes(15, head.epoch, head.seq) #>> '{changes,0,value,note}' <> 'Full' then
      raise exception 'The full apply''s seq does not carry its write';
    end if;
  end;
  perform pg_temp.next_transaction();
  declare
    old_snapshot jsonb := public.read_account_sync_snapshot(14);
    merged jsonb := pg_temp.with_note(old_snapshot -> 'entities', in_w, 'Fourteen');
    old_payload jsonb;
  begin
    old_payload := jsonb_build_object('schemaVersion', 1, 'contract', 14, 'idempotencyKey', repeat('e', 64),
      'baselineFingerprint', old_snapshot ->> 'fingerprint', 'localFingerprint', old_snapshot ->> 'fingerprint',
      'hostedFingerprint', old_snapshot ->> 'fingerprint',
      'plan', jsonb_build_object('writes', jsonb_build_array(pg_temp.note_write(old_snapshot -> 'entities', in_w, 'Fourteen')),
        'mergedFingerprint', cadence_private.account_sync_fingerprint(merged), 'conflicts', '[]'::jsonb),
      'attemptedAt', '2026-12-13T12:00:00.000000Z');
    old_payload := old_payload || jsonb_build_object('planFingerprint',
      encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(old_payload -> 'plan'), 'UTF8'), 'sha256'), 'hex'));
    reply := public.apply_account_sync_plan(old_payload);
    if reply ? 'cursor' or reply ->> 'status' <> 'applied' then
      raise exception 'A contract-14 full reply changed: %', reply - 'snapshot';
    end if;
    -- A contract-14 writer cannot ask for a delta apply.
    begin
      perform public.apply_account_sync_plan(pg_temp.delta_payload(keys, '[]'::jsonb, pg_temp.working(keys) -> 'entities',
        head.epoch, (pg_temp.head(owner)).seq) || jsonb_build_object('contract', 14));
      raise exception 'A contract-14 delta apply was accepted';
    exception when sqlstate '22023' then null;
    end;
  end;
end $$;
reset role;

-- A large working set within the authenticated role's 8 s statement timeout (the apply's own
-- 25 s applies through PostgREST): T = W = 4,000 day notes. The reply rows and the T-within-W
-- check once looked up each key by scanning the whole set, quadratic in |W|.
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data) values
  ('41000000-0000-4000-8000-000000000012', 'authenticated', 'authenticated', 'ticket-410-write-large@example.invalid', '{}', '{}');
insert into public.day_notes (user_id, local_date, note)
select '41000000-0000-4000-8000-000000000012', date '2000-01-01' + day, 'Large ' || day from generate_series(1, 4000) day;
select pg_temp.next_transaction();
set local role authenticated;
select pg_temp.act_as('41000000-0000-4000-8000-000000000012');
create temp table large_payload on commit drop as
with keys as (
  select jsonb_agg(jsonb_build_array('day_note', id::text) order by id::text collate "C") as value
  from public.day_notes where user_id = '41000000-0000-4000-8000-000000000012'
), working as (
  select keys.value as keys, pg_temp.working(keys.value) -> 'entities' as entities from keys
), head as (
  select pg_temp.head('41000000-0000-4000-8000-000000000012') as value
)
select (head.value).seq as base, pg_temp.delta_payload(working.keys,
  (select jsonb_agg(jsonb_build_object('kind', 'day_note', 'id', entity ->> 'id', 'operation', 'upsert',
      'expected', entity -> 'value', 'value', jsonb_set(entity -> 'value', '{note}', '"Bulk"')) order by position)
    from jsonb_array_elements(working.entities) with ordinality listed(entity, position)),
  (select jsonb_agg(jsonb_set(entity, '{value,note}', '"Bulk"') order by position)
    from jsonb_array_elements(working.entities) with ordinality listed(entity, position)),
  (head.value).epoch, (head.value).seq) as payload
from working cross join head;
set local statement_timeout = '8s';
do $$
declare
  base bigint := (select base from large_payload);
  reply jsonb := public.apply_account_sync_plan((select payload from large_payload));
begin
  if reply ->> 'status' <> 'applied' or (reply #>> '{cursor,seq}')::bigint <> base + 1
    or jsonb_array_length(reply -> 'rows') <> 4000
    or exists (select 1 from jsonb_array_elements(reply -> 'rows') item where item #>> '{value,note}' is distinct from 'Bulk') then
    raise exception 'A 4,000-key delta apply replied % at % with % rows', reply ->> 'status', reply #>> '{cursor,seq}', jsonb_array_length(reply -> 'rows');
  end if;
end $$;
reset statement_timeout;
reset role;

rollback;

-- Part 2: real commits through dblink sessions on this server ("db" on the local stack's
-- Docker network; dblink refuses the trusted loopback for a non-superuser). The account is
-- created and deleted by an admin session, also when a check fails.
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
      if same_server then
        perform extensions.dblink_exec(session_name, 'set lock_timeout = ''10s''');
        perform extensions.dblink_exec(session_name, 'set statement_timeout = ''20s''');
        return;
      end if;
      perform extensions.dblink_disconnect(session_name);
    exception when sqlclient_unable_to_establish_sqlconnection or connection_exception then null;
    end;
  end loop;
  raise exception 'No dblink connection reaches this database server';
end;
$$;
create function pg_temp.session_pid(session_name text) returns integer language sql as $$
  select pid from extensions.dblink(session_name, 'select pg_backend_pid()') as answer(pid integer)
$$;
-- Waits until the session's backend waits for a lock (at most ten seconds).
create function pg_temp.wait_for_lock(pid integer) returns void language plpgsql as $$
begin
  for attempt in 1 .. 200 loop
    perform pg_stat_clear_snapshot();
    if extensions.dblink_is_busy('ticket410_apply') = 0 then
      raise exception 'The apply finished before the web write committed: %', (select coalesce(reply::text, failure) from pg_temp.collect('ticket410_apply'));
    end if;
    if exists (select 1 from pg_stat_activity activity where activity.pid = wait_for_lock.pid and activity.wait_event_type = 'Lock') then
      return;
    end if;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'The apply never waited for the web write''s row lock';
end;
$$;
-- Collects an async apply: its reply, or null and its error message.
create function pg_temp.collect(session_name text, out reply jsonb, out failure text) language plpgsql
set client_min_messages = warning as $$
begin
  select answer.reply into reply from extensions.dblink_get_result(session_name, false) as answer(reply jsonb);
  if reply is null then failure := extensions.dblink_error_message(session_name); end if;
  perform 1 from extensions.dblink_get_result(session_name, false) as answer(reply jsonb);
end;
$$;
create function pg_temp.start_apply(payload jsonb) returns void language sql as $$
  select extensions.dblink_send_query('ticket410_apply', format('select public.apply_account_sync_plan(%L::jsonb)', payload))
$$;
create function pg_temp.act_as(owner uuid) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('sub', owner, 'role', 'authenticated')::text, true);
$$;
create function pg_temp.working(keys jsonb) returns jsonb language sql as $$
  select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_working_snapshot(keys), 15)
$$;
-- A delta payload that sets each listed day note of W to its new note.
create function pg_temp.notes_payload(keys jsonb, notes jsonb, epoch uuid, base bigint) returns jsonb language plpgsql as $$
declare
  entities jsonb := pg_temp.working(keys) -> 'entities';
  writes jsonb;
  merged jsonb;
  plan jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'day_note', 'id', entity ->> 'id', 'operation', 'upsert', 'expected', entity -> 'value',
    'value', jsonb_set(entity -> 'value', '{note}', notes -> (entity ->> 'id'))) order by entity ->> 'id'), '[]'::jsonb)
  into writes from jsonb_array_elements(entities) entity where notes ? (entity ->> 'id');
  select jsonb_agg(case when notes ? (entity ->> 'id') then jsonb_set(entity, '{value,note}', notes -> (entity ->> 'id')) else entity end order by position)
  into merged from jsonb_array_elements(entities) with ordinality listed(entity, position);
  plan := jsonb_build_object('writes', writes, 'mergedFingerprint', cadence_private.account_sync_fingerprint(merged), 'conflicts', '[]'::jsonb);
  return jsonb_build_object('schemaVersion', 1, 'contract', 15, 'mode', 'delta', 'epoch', epoch, 'baseCursor', base, 'workingKeys', keys,
    'idempotencyKey', encode(extensions.digest(convert_to(gen_random_uuid()::text, 'UTF8'), 'sha256'), 'hex'),
    'baselineFingerprint', pg_temp.working(keys) ->> 'fingerprint', 'localFingerprint', pg_temp.working(keys) ->> 'fingerprint',
    'hostedFingerprint', pg_temp.working(keys) ->> 'fingerprint',
    'planFingerprint', encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(plan), 'UTF8'), 'sha256'), 'hex'),
    'plan', plan, 'attemptedAt', '2026-12-13T12:00:00.000000Z');
end;
$$;
-- A full payload at 15 that sets each listed day note to its new note.
create function pg_temp.full_notes_payload(notes jsonb) returns jsonb language plpgsql as $$
declare
  hosted jsonb := public.read_account_sync_snapshot(15);
  writes jsonb;
  merged jsonb;
  plan jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'day_note', 'id', entity ->> 'id', 'operation', 'upsert', 'expected', entity -> 'value',
    'value', jsonb_set(entity -> 'value', '{note}', notes -> (entity ->> 'id'))) order by entity ->> 'id'), '[]'::jsonb)
  into writes from jsonb_array_elements(hosted -> 'entities') entity where entity ->> 'kind' = 'day_note' and notes ? (entity ->> 'id');
  select jsonb_agg(case when entity ->> 'kind' = 'day_note' and notes ? (entity ->> 'id') then jsonb_set(entity, '{value,note}', notes -> (entity ->> 'id')) else entity end order by position)
  into merged from jsonb_array_elements(hosted -> 'entities') with ordinality listed(entity, position);
  plan := jsonb_build_object('writes', writes, 'mergedFingerprint', cadence_private.account_sync_fingerprint(merged), 'conflicts', '[]'::jsonb);
  return jsonb_build_object('schemaVersion', 1, 'contract', 15,
    'idempotencyKey', encode(extensions.digest(convert_to(gen_random_uuid()::text, 'UTF8'), 'sha256'), 'hex'),
    'baselineFingerprint', hosted ->> 'fingerprint', 'localFingerprint', hosted ->> 'fingerprint', 'hostedFingerprint', hosted ->> 'fingerprint',
    'planFingerprint', encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(plan), 'UTF8'), 'sha256'), 'hex'),
    'plan', plan, 'attemptedAt', '2026-12-13T12:00:00.000000Z');
end;
$$;

do $$
declare
  owner constant uuid := '41000000-0000-4000-8000-0000000000e1';
  note_x constant uuid := '41000000-0000-4000-8000-0000000000e2';
  note_a constant uuid := '41000000-0000-4000-8000-0000000000e3';
  note_b constant uuid := '41000000-0000-4000-8000-0000000000e4';
  note_y constant uuid := '41000000-0000-4000-8000-0000000000e5';
  keys jsonb;
  head cadence_private.account_sync_heads;
  apply_pid integer;
  outcome record;
  payload jsonb;
  changes jsonb;
begin
  perform pg_temp.open_session('ticket410_admin');
  perform pg_temp.open_session('ticket410_web');
  perform pg_temp.open_session('ticket410_apply');
  begin
    perform extensions.dblink_exec('ticket410_admin', format($remote$
      insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
      values (%1$L, 'authenticated', 'authenticated', 'ticket-410-race@example.invalid', '{}', '{}');
      insert into public.day_notes (id, user_id, local_date, note) values
        (%2$L, %1$L, date '2026-04-01', 'X'), (%3$L, %1$L, date '2026-04-02', 'A'),
        (%4$L, %1$L, date '2026-04-03', 'B'), (%5$L, %1$L, date '2026-04-04', 'Y');
    $remote$, owner, note_x, note_a, note_b, note_y));
    perform extensions.dblink_exec('ticket410_apply', format('set request.jwt.claims = %L',
      json_build_object('sub', owner, 'role', 'authenticated')::text));
    perform extensions.dblink_exec('ticket410_apply', 'set role authenticated');
    apply_pid := pg_temp.session_pid('ticket410_apply');
    perform pg_temp.act_as(owner);

    -- The race (§3.2, C1): a web write stages a key outside W and holds a row of W; the apply
    -- passes step 2 at the cursor, waits for the row, and the web write commits first and
    -- takes cursor + 1. The apply's own seq is cursor + 2, so it must refuse.
    select * into head from cadence_private.account_sync_heads where user_id = owner;
    keys := jsonb_build_array(jsonb_build_array('day_note', note_a::text));
    perform extensions.dblink_exec('ticket410_web', 'begin');
    perform extensions.dblink_exec('ticket410_web', format('update public.day_notes set note = %L where id = %L', 'Web', note_b));
    perform 1 from extensions.dblink('ticket410_web', format('select 1 from public.day_notes where id = %L for update', note_a)) as locked(one integer);
    perform pg_temp.start_apply(pg_temp.notes_payload(keys, jsonb_build_object(note_a, 'Mac'), head.epoch, head.seq));
    perform pg_temp.wait_for_lock(apply_pid);
    perform extensions.dblink_exec('ticket410_web', 'commit');
    outcome := pg_temp.collect('ticket410_apply');
    if outcome.reply is not null or outcome.failure not like '%The hosted account changed during synchronization.%' then
      raise exception 'The race was not refused: reply %, error %', outcome.reply, outcome.failure;
    end if;
    if (select note from public.day_notes where id = note_a) <> 'A'
      or (select seq from cadence_private.account_sync_heads where user_id = owner) <> head.seq + 1
      or (select seq from cadence_private.account_sync_changes where user_id = owner and kind = 'day_note' and entity_id = note_b::text) <> head.seq + 1 then
      raise exception 'The refused apply left a write or a seq behind';
    end if;
    -- The device reads the delta, replans at the new cursor, and the apply goes through.
    perform pg_temp.start_apply(pg_temp.notes_payload(keys, jsonb_build_object(note_a, 'Mac'), head.epoch, head.seq + 1));
    outcome := pg_temp.collect('ticket410_apply');
    if (outcome.reply #>> '{cursor,seq}')::bigint is distinct from head.seq + 2 then
      raise exception 'The replanned apply failed: reply %, error %', outcome.reply, outcome.failure;
    end if;

    -- No deadlock (§2.1, S6): a multi-statement product transaction writes a synced row, holds
    -- a row the apply needs, and writes another synced row while the apply holds its first row
    -- and waits. Heads are taken only at commit, so the web write commits and the apply refuses
    -- with "changed", never 40P01.
    select * into head from cadence_private.account_sync_heads where user_id = owner;
    keys := jsonb_build_array(jsonb_build_array('day_note', note_x::text), jsonb_build_array('day_note', note_a::text));
    perform extensions.dblink_exec('ticket410_web', 'begin');
    perform extensions.dblink_exec('ticket410_web', format('update public.day_notes set note = %L where id = %L', 'Web 1', note_y));
    perform 1 from extensions.dblink('ticket410_web', format('select 1 from public.day_notes where id = %L for update', note_a)) as locked(one integer);
    perform pg_temp.start_apply(pg_temp.notes_payload(keys, jsonb_build_object(note_x, 'Mac X', note_a, 'Mac A'), head.epoch, head.seq));
    perform pg_temp.wait_for_lock(apply_pid);
    perform extensions.dblink_exec('ticket410_web', format('update public.day_notes set note = %L where id = %L', 'Web 2', note_b));
    perform extensions.dblink_exec('ticket410_web', 'commit');
    outcome := pg_temp.collect('ticket410_apply');
    if outcome.failure like '%deadlock%' then raise exception 'The apply deadlocked: %', outcome.failure; end if;
    if outcome.reply is not null or outcome.failure not like '%The hosted account changed during synchronization.%' then
      raise exception 'The concurrent writer case ended with reply %, error %', outcome.reply, outcome.failure;
    end if;
    -- The other order: the apply commits while the product transaction is open, and the
    -- product transaction takes the next seq when it commits.
    select * into head from cadence_private.account_sync_heads where user_id = owner;
    perform extensions.dblink_exec('ticket410_web', 'begin');
    perform extensions.dblink_exec('ticket410_web', format('update public.day_notes set note = %L where id = %L', 'Web 3', note_y));
    perform pg_temp.start_apply(pg_temp.notes_payload(keys, jsonb_build_object(note_x, 'Mac X', note_a, 'Mac A'), head.epoch, head.seq));
    outcome := pg_temp.collect('ticket410_apply');
    if (outcome.reply #>> '{cursor,seq}')::bigint is distinct from head.seq + 1 then
      raise exception 'The apply beside an open product transaction failed: reply %, error %', outcome.reply, outcome.failure;
    end if;
    perform extensions.dblink_exec('ticket410_web', format('update public.day_notes set note = %L where id = %L', 'Web 4', note_b));
    perform extensions.dblink_exec('ticket410_web', 'commit');
    if (select seq from cadence_private.account_sync_changes where user_id = owner and kind = 'day_note' and entity_id = note_b::text) <> head.seq + 2
      or (select seq from cadence_private.account_sync_changes where user_id = owner and kind = 'day_note' and entity_id = note_y::text) <> head.seq + 2 then
      raise exception 'The product transaction did not take the seq after the apply';
    end if;

    -- A full apply at 15 (§3.1, §12 I18): a product transaction takes cursor + 1 after the
    -- apply read its head and snapshot and before the apply's own seq, which is then
    -- cursor + 2. The reply's cursor is the head it read, which its snapshot holds, so the
    -- device's next delta read carries both seqs.
    select * into head from cadence_private.account_sync_heads where user_id = owner;
    payload := pg_temp.full_notes_payload(jsonb_build_object(note_x, 'Mac full'));
    perform extensions.dblink_exec('ticket410_web', 'begin');
    perform extensions.dblink_exec('ticket410_web', format('update public.day_notes set note = %L where id = %L', 'Web 5', note_b));
    perform extensions.dblink_exec('ticket410_web', 'set constraints all immediate');
    perform pg_temp.start_apply(payload);
    perform pg_temp.wait_for_lock(apply_pid);
    perform extensions.dblink_exec('ticket410_web', 'commit');
    outcome := pg_temp.collect('ticket410_apply');
    if outcome.reply ->> 'status' is distinct from 'applied' or outcome.reply ->> 'fingerprint' <> payload #>> '{plan,mergedFingerprint}' then
      raise exception 'The full apply beside a concurrent seq failed: reply %, error %', outcome.reply - 'snapshot', outcome.failure;
    end if;
    if (outcome.reply #>> '{cursor,seq}')::bigint is distinct from head.seq or (outcome.reply #>> '{cursor,epoch}')::uuid is distinct from head.epoch then
      raise exception 'The full reply has cursor %, not the head it read (%)', outcome.reply -> 'cursor', head.seq;
    end if;
    if (select entity #>> '{value,note}' from jsonb_array_elements(outcome.reply #> '{snapshot,entities}') entity
        where entity ->> 'kind' = 'day_note' and entity ->> 'id' = note_b::text) is distinct from 'Web 4' then
      raise exception 'The full reply holds the product transaction''s write';
    end if;
    if (select seq from cadence_private.account_sync_heads where user_id = owner) <> head.seq + 2
      or (select seq from cadence_private.account_sync_changes where user_id = owner and kind = 'day_note' and entity_id = note_b::text) <> head.seq + 1
      or (select seq from cadence_private.account_sync_changes where user_id = owner and kind = 'day_note' and entity_id = note_x::text) <> head.seq + 2 then
      raise exception 'The product transaction and the full apply did not take cursor + 1 and cursor + 2';
    end if;
    changes := public.read_account_sync_changes(15, head.epoch, head.seq);
    if (select count(*) from jsonb_array_elements(changes -> 'changes') change
        where change ->> 'kind' = 'day_note' and (change ->> 'id' = note_b::text and change #>> '{value,note}' = 'Web 5'
          or change ->> 'id' = note_x::text and change #>> '{value,note}' = 'Mac full')) <> 2 then
      raise exception 'The delta read from the full reply''s cursor lacks a seq: %', changes -> 'changes';
    end if;
  exception when others then
    begin perform extensions.dblink_cancel_query('ticket410_apply'); exception when others then null; end;
    begin perform extensions.dblink_disconnect('ticket410_apply'); exception when others then null; end;
    begin perform extensions.dblink_exec('ticket410_web', 'rollback'); exception when others then null; end;
    begin perform extensions.dblink_disconnect('ticket410_web'); exception when others then null; end;
    perform extensions.dblink_exec('ticket410_admin', format('delete from auth.users where id = %L', owner));
    perform extensions.dblink_disconnect('ticket410_admin');
    raise;
  end;
  perform extensions.dblink_exec('ticket410_admin', format('delete from auth.users where id = %L', owner));
  perform extensions.dblink_disconnect('ticket410_apply');
  perform extensions.dblink_disconnect('ticket410_web');
  perform extensions.dblink_disconnect('ticket410_admin');
end $$;

rollback;
