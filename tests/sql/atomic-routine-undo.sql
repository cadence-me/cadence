\set ON_ERROR_STOP on
begin;

create temporary table undo_fixture on commit drop as
select gen_random_uuid() as owner_id, gen_random_uuid() as parent_id,
       gen_random_uuid() as a_behavior, gen_random_uuid() as b_behavior,
       gen_random_uuid() as a_id, gen_random_uuid() as b_id, gen_random_uuid() as proposal_id,
       now() - interval '1 minute' as revision, date_trunc('hour', now()) + interval '2 hours' as target,
       format('Etc/GMT%s%s', case when hour >= 12 then '+' else '-' end, abs(hour - 12)) as zone
from (select extract(hour from now() at time zone 'UTC')::integer as hour) clock;
grant select on undo_fixture to authenticated;
insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
select owner_id, 'authenticated', 'authenticated', 'routine-undo@example.invalid', '{}', '{}' from undo_fixture;
insert into public.behaviors (id, user_id, title, scheduled_time, recurrence_rule, timezone,
                              parent_behavior_id, inherit_parent_schedule, sub_behavior_sort_order)
select step.id, owner_id, step.title, '09:00', '{"type":"daily"}', zone, step.parent, step.inherits, step.position
from undo_fixture cross join lateral (values (parent_id, 'Routine', null::uuid, false, 0),
  (a_behavior, 'A', parent_id, true, 0), (b_behavior, 'B', parent_id, true, 1)
) as step(id, title, parent, inherits, position);
insert into public.occurrences (id, user_id, behavior_id, scheduled_for, local_date, schedule_kind,
                                schedule_start_time, status, updated_at)
select step.id, owner_id, step.behavior, target - interval '5 hours', (target at time zone zone)::date,
       'exact', '09:00', 'unresolved', revision
from undo_fixture cross join lateral (values (a_id, a_behavior), (b_id, b_behavior)) as step(id, behavior);

insert into public.move_proposals (id, user_id, occurrence_id, behavior_id, local_date, source,
                                   proposed_start_at, proposed_end_at, expected_revision, line)
select proposal_id, owner_id, b_id, b_behavior, (target at time zone zone)::date, 'daily_brief', target,
       target + interval '10 minutes', revision, jsonb_build_object('routine', jsonb_build_object('occurrenceIds', array[a_id,b_id]))
from undo_fixture;

-- Raise an error only after a sibling has already been restored in this transaction.
create function pg_temp.interrupt_undo() returns trigger language plpgsql as $$
begin
  if new.kind = 'revert' and current_setting('cadence.test_fail_undo', true) = 'on'
    and exists (select from public.occurrence_moves m join public.occurrences o on o.id = m.occurrence_id
                where m.user_id = new.user_id and m.kind = 'revert' and o.effective_start_at is null) then
    raise exception 'Injected second Undo failure' using errcode = 'RT002';
  end if;
  return new;
end $$;
create trigger interrupt_undo before insert on public.occurrence_moves for each row execute function pg_temp.interrupt_undo();

set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated')::text, true) from undo_fixture;
create temporary table forward_receipt on commit drop as
select public.move_occurrence_for_day(b_id, revision, target, target + interval '10 minutes', 600, 'behavior_duration',
  jsonb_build_array(jsonb_build_object('occurrence_id', a_id, 'expected_revision', revision,
    'planned_seconds', 300, 'duration_source', 'behavior_duration')),
  'routine-forward', repeat('a', 64), parent_id, target - interval '5 hours', null, proposal_id) as body from undo_fixture;

create function pg_temp.undo_routine() returns jsonb language sql volatile as $$
  select public.revert_routine_occurrence_move(p_occurrence_id => b_id, p_expected_revision => o.updated_at,
    p_move_id => (body#>>'{results,1,move,id}')::uuid, p_idempotency_key => 'routine-undo')
  from pg_temp.undo_fixture join public.occurrences o on o.id = b_id cross join pg_temp.forward_receipt
$$;

do $$
begin
  if not exists (select from pg_temp.forward_receipt where body->>'outcome' = 'applied') then raise exception 'Fixture move failed'; end if;
  perform set_config('cadence.test_fail_undo', 'on', true);
  begin
    perform pg_temp.undo_routine();
    raise exception 'The second Undo did not run';
  exception when sqlstate 'RT002' then null;
  end;
  if exists (select from public.occurrence_moves where kind = 'revert')
    or (select count(*) from public.occurrences cross join pg_temp.undo_fixture where effective_start_at = target) <> 2 then
    raise exception 'A late database error left a partial Undo';
  end if;
  perform set_config('cadence.test_fail_undo', '', true);
end $$;

-- A mark on another step protects its time. The selected step still undoes.
savepoint before_sibling_mark;
do $$
declare
  undone jsonb;
  replay jsonb;
begin
  update public.occurrences set status = 'completed', completed_at = now(), status_marked_at = now()
    where id = (select a_id from pg_temp.undo_fixture);
  undone := pg_temp.undo_routine();
  if undone->>'outcome' is distinct from 'applied' or jsonb_array_length(undone->'results') is distinct from 1
    or not exists (select from public.occurrences o, pg_temp.undo_fixture f
      where o.id = f.a_id and o.status = 'completed' and o.effective_start_at = f.target)
    or not exists (select from public.occurrences o, pg_temp.undo_fixture f
      where o.id = f.b_id and o.effective_start_at is null) then
    raise exception 'Undo failed to preserve the marked step and restore the other step: %', undone;
  end if;
  update public.occurrences set status = 'unresolved', completed_at = null, status_marked_at = null
    where id = (select a_id from pg_temp.undo_fixture);
  replay := pg_temp.undo_routine();
  if replay->>'outcome' is distinct from 'replayed' or jsonb_array_length(replay->'results') is distinct from 1
    or replay#>>'{results,0,move,id}' is distinct from undone#>>'{results,0,move,id}'
    or (select count(*) from public.occurrence_moves where kind = 'revert') <> 1 then
    raise exception 'Retry changed the original Undo membership: %', replay;
  end if;
end $$;
rollback to before_sibling_mark;

savepoint before_selected_mark;
do $$
declare
  refused jsonb;
begin
  update public.occurrences set status = 'completed', completed_at = now(), status_marked_at = now()
    where id = (select b_id from pg_temp.undo_fixture);
  refused := pg_temp.undo_routine();
  if refused->>'outcome' is distinct from 'refused' or refused->>'reason' is distinct from 'occurrence_resolved'
    or exists (select from public.occurrence_moves where kind = 'revert')
    or (select count(*) from public.occurrences cross join pg_temp.undo_fixture where effective_start_at = target) <> 2 then
    raise exception 'Undo changed a routine with a marked selected step: %', refused;
  end if;
end $$;
rollback to before_selected_mark;

savepoint before_manual_move;
do $$
declare
  changed jsonb;
  refused jsonb;
begin
  select public.move_occurrence_for_day(a_id, o.updated_at, target + interval '1 hour', target + interval '65 minutes',
    300, 'behavior_duration') into changed from pg_temp.undo_fixture join public.occurrences o on o.id = a_id;
  refused := pg_temp.undo_routine();
  if changed->>'outcome' is distinct from 'applied' or refused->>'outcome' is distinct from 'refused'
    or exists (select from public.occurrence_moves where kind = 'revert')
    or not exists (select from public.occurrences cross join pg_temp.undo_fixture
                   where id = a_id and effective_start_at = target + interval '1 hour') then
    raise exception 'Undo ignored a later move or partly reverted the routine: %', refused;
  end if;
end $$;
rollback to before_manual_move;

-- Before group Undo existed, the Brief could commit B and lose the response
-- before reverting A. The saved proposal identifies that interrupted routine.
savepoint before_legacy_undo;
do $$
declare
  partial jsonb;
  resumed jsonb;
  retry jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated',
    'cadence_channel', 'daily_brief')::text, true) from pg_temp.undo_fixture;
  perform public.agent_ensure_grant();
  select public.revert_occurrence_move(b_id, o.updated_at, (body#>>'{results,1,move,id}')::uuid,
    'routine-undo', repeat('b',64)) into partial
    from pg_temp.undo_fixture join public.occurrences o on o.id = b_id cross join pg_temp.forward_receipt;
  resumed := pg_temp.undo_routine();
  retry := pg_temp.undo_routine();
  if partial->>'outcome' is distinct from 'applied' or resumed->>'outcome' is distinct from 'applied'
    or retry->>'outcome' is distinct from 'replayed' or jsonb_array_length(retry->'results') is distinct from 2
    or not exists (select from jsonb_array_elements(retry->'results') r where r#>>'{move,id}' = partial#>>'{move,id}')
    or (select count(*) from public.occurrence_moves where kind = 'revert') <> 2
    or exists (select from public.occurrences where effective_start_at is not null) then
    raise exception 'Could not safely finish and replay the legacy partial Undo: %, %', resumed, retry;
  end if;
end $$;
rollback to before_legacy_undo;

savepoint before_legacy_replay;
do $$
declare
  legacy record;
  child_key text;
  legacy_hash text;
  replay jsonb;
begin
  for legacy in select o.id, o.updated_at, m.id as move_id, o.id = f.b_id as is_lead
    from pg_temp.undo_fixture f join public.occurrences o on o.user_id = f.owner_id
    join public.occurrence_moves m on m.user_id = o.user_id and m.occurrence_id = o.id order by is_lead desc loop
    child_key := case when legacy.is_lead then 'routine-undo' else 'routine-undo:step:' || legacy.id::text end;
    legacy_hash := case when legacy.is_lead then repeat('c',64) else encode(sha256(convert_to(
      '{"key":"routine-undo","occurrenceId":"' || legacy.id::text || '","operation":"revert_occurrence_move"}', 'UTF8')), 'hex') end;
    perform public.revert_occurrence_move(legacy.id, legacy.updated_at, legacy.move_id, child_key, legacy_hash);
  end loop;
  replay := pg_temp.undo_routine();
  if replay->>'outcome' is distinct from 'replayed' or jsonb_array_length(replay->'results') is distinct from 2
    or (select count(*) from public.occurrence_moves) <> 4 then
    raise exception 'Already-complete legacy Undo should replay both receipts: %', replay;
  end if;
end $$;
rollback to before_legacy_replay;

do $$
declare
  ok jsonb;
  replay jsonb;
  moved jsonb;
begin
  ok := pg_temp.undo_routine();
  if ok->>'outcome' is distinct from 'applied' or jsonb_array_length(ok->'results') is distinct from 2
    or exists (select from public.occurrences where effective_start_at is not null)
    or (select count(*) from public.occurrence_moves where kind = 'revert') <> 2 then
    raise exception 'Undo did not restore both steps: %', ok;
  end if;
  -- The reply was lost. The person moves A again, and the Brief re-reads B's revision on retry.
  select public.move_occurrence_for_day(a_id, o.updated_at, target + interval '1 hour', target + interval '65 minutes',
    300, 'behavior_duration') into moved from pg_temp.undo_fixture join public.occurrences o on o.id = a_id;
  replay := pg_temp.undo_routine();
  if moved->>'outcome' is distinct from 'applied' or replay->>'outcome' is distinct from 'replayed'
    or (select jsonb_agg(r#>'{move,id}' order by r#>>'{move,id}') from jsonb_array_elements(replay->'results') r)
       is distinct from (select jsonb_agg(r#>'{move,id}' order by r#>>'{move,id}') from jsonb_array_elements(ok->'results') r)
    or not exists (select from jsonb_array_elements(replay->'results') r cross join pg_temp.undo_fixture
                   where (r#>>'{occurrence,id}')::uuid = a_id and (r#>>'{occurrence,effective_start_at}')::timestamptz = target + interval '1 hour')
    or (select count(*) from public.occurrence_moves) <> 5 then
    raise exception 'Replay lost an Undo receipt or overwrote the later move: %', replay;
  end if;
end $$;

-- An account cannot replay another account's key. Anonymous sessions have no grant.
do $$
declare
  denied jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', gen_random_uuid(), 'role', 'authenticated')::text, true);
  select public.revert_routine_occurrence_move(b_id, revision, 'routine-undo', (body#>>'{results,1,move,id}')::uuid)
    into denied from pg_temp.undo_fixture cross join pg_temp.forward_receipt;
  if denied->>'outcome' is distinct from 'refused' or denied->>'reason' is distinct from 'occurrence_not_found'
    or denied->'occurrence' is distinct from 'null'::jsonb or denied ? 'results' then
    raise exception 'Second account could inspect or revert the routine: %', denied;
  end if;
end $$;
set local role anon;
do $$
begin
  if has_function_privilege('anon','public.revert_routine_occurrence_move(uuid,timestamptz,text,uuid,text)','execute') then
    raise exception 'Anonymous callers can invoke routine Undo';
  end if;
  begin
    perform public.revert_routine_occurrence_move(gen_random_uuid(), now(), 'anonymous');
    raise exception 'Anonymous routine Undo succeeded';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
