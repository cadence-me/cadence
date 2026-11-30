\set ON_ERROR_STOP on
begin;

-- Keep the move two hours ahead, on today's date, at any UTC hour.
create temporary table routine_fixture on commit drop as
select gen_random_uuid() as owner_id, gen_random_uuid() as parent_id,
       gen_random_uuid() as first_behavior, gen_random_uuid() as last_behavior,
       gen_random_uuid() as first_id, gen_random_uuid() as last_id,
       gen_random_uuid() as last_proposal, now() - interval '1 minute' as revision,
       format('Etc/GMT%s%s', case when utc_hour >= 12 then '+' else '-' end, abs(utc_hour - 12)) as zone,
       date_trunc('hour', now()) + interval '2 hours' as target
from (select extract(hour from now() at time zone 'UTC')::integer as utc_hour) clock;
grant select on routine_fixture to authenticated;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
select owner_id, 'authenticated', 'authenticated', 'routine-move@example.invalid', '{}'::jsonb, '{}'::jsonb from routine_fixture
union all select 'b8493631-1801-44dd-8069-3d8c09efda2d', 'authenticated', 'authenticated',
                 'other-routine-owner@example.invalid', '{}', '{}';

insert into public.behaviors (id, user_id, title, scheduled_time, recurrence_rule, timezone,
                              parent_behavior_id, inherit_parent_schedule, sub_behavior_sort_order)
select step.id, owner_id, step.title, '09:00', '{"type":"daily"}', zone, step.parent, step.inherits, step.position
from routine_fixture cross join lateral (values
  (parent_id, 'Morning routine', null::uuid, false, 0),
  (first_behavior, 'First step', parent_id, true, 0),
  (last_behavior, 'Last step', parent_id, true, 1)
) as step(id, title, parent, inherits, position);

insert into public.occurrences (id, user_id, behavior_id, scheduled_for, local_date, schedule_kind,
                                schedule_start_time, status, updated_at)
select step.id, owner_id, step.behavior, target - interval '5 hours', (target at time zone zone)::date,
       'exact', '09:00', 'unresolved', revision
from routine_fixture cross join lateral (values (first_id, first_behavior), (last_id, last_behavior)) as step(id, behavior);

insert into public.move_proposals (id, user_id, occurrence_id, behavior_id, local_date, source,
                                   proposed_start_at, proposed_end_at, expected_revision)
select step.proposal, owner_id, step.id, step.behavior, (target at time zone zone)::date, 'daily_brief',
       target, target + step.duration, revision
from routine_fixture cross join lateral (values
  (gen_random_uuid(), first_id, first_behavior, interval '5 minutes'),
  (last_proposal, last_id, last_behavior, interval '10 minutes')
) as step(proposal, id, behavior, duration);

-- The prefix has already updated its Occurrence and move history by the time
-- its proposal closes. Change the last step's revision here to force a refusal.
-- For the error case, raise only when the final step also reaches its proposal.
create function pg_temp.interrupt_routine() returns trigger language plpgsql as $$
declare
  fixture pg_temp.routine_fixture;
  failure text := current_setting('cadence.test_routine_failure', true);
begin
  select * into strict fixture from pg_temp.routine_fixture;
  if new.occurrence_id = fixture.first_id and new.status = 'superseded' and failure = 'revision' then
    update public.occurrences set note = 'temporary revision change' where id = fixture.last_id;
  elsif new.occurrence_id = fixture.last_id and new.status = 'accepted' and failure = 'error' then
    if (select effective_start_at from public.occurrences where id = fixture.first_id) is distinct from fixture.target then
      raise exception 'Final write ran before the first step moved';
    end if;
    raise exception 'Injected final proposal write failure' using errcode = 'RT001';
  end if;
  return new;
end $$;
create trigger interrupt_routine_move after update of status on public.move_proposals
for each row execute function pg_temp.interrupt_routine();

create function pg_temp.move_routine() returns jsonb language sql volatile as $$
  select public.move_occurrence_for_day(
    p_occurrence_id => last_id, p_expected_revision => revision,
    p_to_start_at => target, p_to_end_at => target + interval '10 minutes',
    p_planned_seconds => 600, p_duration_source => 'behavior_duration',
    p_routine_parent_id => parent_id, p_routine_start_at => target - interval '5 hours',
    p_routine_prefix => jsonb_build_array(jsonb_build_object(
      'occurrence_id', first_id, 'expected_revision', revision, 'planned_seconds', 300, 'duration_source', 'behavior_duration')),
    p_idempotency_key => 'move-morning-routine', p_request_hash => repeat('1', 64), p_proposal_id => last_proposal
  ) from pg_temp.routine_fixture
$$;

create function pg_temp.assert_untouched() returns void language plpgsql as $$
begin
  if (select count(*) from public.occurrences o cross join pg_temp.routine_fixture f
      where o.id in (f.first_id, f.last_id) and o.effective_start_at is null and o.effective_end_at is null
        and o.updated_at = f.revision and o.note is null) <> 2
    or exists (select from public.occurrence_moves)
    or (select count(*) from public.move_proposals where status = 'proposed' and move_id is null) <> 2 then
    raise exception 'Partial routine move left an Occurrence, move receipt or proposal changed';
  end if;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated')::text, true)
from routine_fixture;

do $$
declare
  result jsonb;
  retry jsonb;
  fixture pg_temp.routine_fixture;
begin
  select * into strict fixture from pg_temp.routine_fixture;
  perform set_config('cadence.test_routine_failure', 'revision', true);
  result := pg_temp.move_routine();
  if result->>'outcome' is distinct from 'refused' or result->>'reason' is distinct from 'revision_changed'
    or (result#>>'{occurrence,id}')::uuid is distinct from fixture.last_id then
    raise exception 'Expected a refusal from the last step after the first step moved, got %', result;
  end if;
  perform pg_temp.assert_untouched();

  perform set_config('cadence.test_routine_failure', 'error', true);
  begin
    perform pg_temp.move_routine();
    raise exception 'Expected the injected final proposal error';
  exception when sqlstate 'RT001' then null;
  end;
  perform pg_temp.assert_untouched();

  perform set_config('cadence.test_routine_failure', '', true);
  result := pg_temp.move_routine();
  if result->>'outcome' is distinct from 'applied' or jsonb_array_length(result->'results') is distinct from 2
    or (result#>>'{results,0,occurrence,id}')::uuid is distinct from fixture.first_id
    or (result#>>'{results,1,occurrence,id}')::uuid is distinct from fixture.last_id
    or (select count(*) from public.occurrences where effective_start_at = fixture.target and
        effective_end_at = fixture.target + case id when fixture.first_id then interval '5 minutes' else interval '10 minutes' end) <> 2
    or not exists (select from public.occurrence_moves where occurrence_id = fixture.first_id
                   and id = (result#>>'{results,0,move,id}')::uuid)
    or (select status from public.move_proposals where occurrence_id = fixture.first_id) is distinct from 'superseded'
    or not exists (select from public.move_proposals where id = fixture.last_proposal and status = 'accepted'
                   and move_id = (result#>>'{results,1,move,id}')::uuid) then
    raise exception 'Move did not apply both step intervals and their proposal changes: %', result;
  end if;

  -- A lost response leaves the caller with its original revisions and key.
  retry := pg_temp.move_routine();
  if retry->>'outcome' is distinct from 'replayed' or jsonb_array_length(retry->'results') is distinct from 2
    or retry#>>'{results,0,move,id}' is distinct from result#>>'{results,0,move,id}'
    or retry#>>'{results,1,move,id}' is distinct from result#>>'{results,1,move,id}'
    or (select count(*) from public.occurrence_moves) <> 2
    or exists (select from public.occurrence_moves where source <> 'person') then
    raise exception 'Retry did not return the original two receipts: %', retry;
  end if;

  -- A later mark and a newer move must not obscure the earlier commit. The
  -- response pairs the original move IDs with today's rows for reminder repair.
  update public.occurrences set status = 'completed', completed_at = now(), status_marked_at = now()
    where id = fixture.first_id;
  perform public.move_occurrence_for_day(fixture.last_id,
    (select updated_at from public.occurrences where id = fixture.last_id),
    fixture.target + interval '1 hour', fixture.target + interval '70 minutes', 600, 'kept_length');
  retry := pg_temp.move_routine();
  if retry->>'outcome' is distinct from 'replayed'
    or retry#>>'{results,0,occurrence,status}' is distinct from 'completed'
    or (retry#>>'{results,1,occurrence,effective_start_at}')::timestamptz is distinct from fixture.target + interval '1 hour'
    or retry#>>'{results,0,move,id}' is distinct from result#>>'{results,0,move,id}'
    or retry#>>'{results,1,move,id}' is distinct from result#>>'{results,1,move,id}'
    or (select count(*) from public.occurrence_moves) <> 3 then
    raise exception 'An intervening write obscured the committed routine or was overwritten: %', retry;
  end if;
  if public.replay_routine_move(fixture.first_id, 'move-morning-routine', repeat('1',64)) is distinct from retry then
    raise exception 'The service lookup failed to return the same historical receipts and current rows';
  end if;
  if public.replay_routine_move(fixture.first_id, 'no-such-key', repeat('1',64)) is not null then
    raise exception 'Lookup returned a receipt for an absent key';
  end if;
  begin
    perform public.replay_routine_move(fixture.first_id, 'move-morning-routine', repeat('2',64));
    raise exception 'A different request replayed the routine';
  exception when invalid_parameter_value then
    if sqlerrm <> 'occurrence_move_idempotency_key_reused' then raise; end if;
  end;
end $$;

-- Cross-account and cross-client lookups cannot observe the person's commit.
do $$
declare f pg_temp.routine_fixture;
begin
  select * into strict f from pg_temp.routine_fixture;
  begin
    perform 1 from cadence_private.routine_move_receipts;
    raise exception 'An authenticated caller read the private receipt table';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', 'b8493631-1801-44dd-8069-3d8c09efda2d',
    'role', 'authenticated')::text, true);
  if public.replay_routine_move(f.first_id, 'move-morning-routine', repeat('1',64)) is not null then
    raise exception 'Another account read the routine receipt';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f.owner_id, 'role', 'authenticated',
    'cadence_channel', 'daily_brief')::text, true);
  perform public.agent_ensure_grant();
  if public.replay_routine_move(f.first_id, 'move-morning-routine', repeat('1',64)) is not null then
    raise exception 'Another client of this account read the routine receipt';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f.owner_id, 'role', 'authenticated',
    'cadence_channel', 'coach')::text, true);
  perform public.agent_ensure_grant();
  begin
    perform public.replay_routine_move(f.first_id, 'move-morning-routine', repeat('1',64));
    raise exception 'A read-only grant obtained a move receipt';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', f.owner_id,'role','authenticated')::text, true);
end $$;

-- Rows from the first atomic format have the same per-member receipts but
-- no group metadata. Both original receipts still replay after membership changes.
reset role;
delete from cadence_private.routine_move_receipts where user_id = (select owner_id from routine_fixture);
set local role authenticated;
do $$
declare f pg_temp.routine_fixture; recovered jsonb;
begin
  select * into strict f from pg_temp.routine_fixture;
  recovered := public.replay_routine_move(f.first_id, 'move-morning-routine', repeat('1',64));
  if recovered->>'outcome' is distinct from 'replayed' or jsonb_array_length(recovered->'results') <> 2
    or exists (select from jsonb_array_elements(recovered->'results') item where (item#>>'{move,to_start_at}')::timestamptz <> f.target) then
    raise exception 'Legacy group metadata could not be recovered from the original moves';
  end if;
end $$;

-- The older sequential writer used one key per step. Recover its recorded steps
-- from those keys, and recognize its compensation if it had to roll back.
do $$
declare f pg_temp.routine_fixture; target timestamptz; root jsonb; child jsonb; recovered jsonb; child_hash text;
begin
  select * into strict f from pg_temp.routine_fixture;
  target := f.target + interval '2 hours';
  update public.occurrences set status = 'unresolved', completed_at = null, status_marked_at = null where id = f.first_id;
  root := public.move_occurrence_for_day(f.first_id, (select updated_at from public.occurrences where id = f.first_id),
    target, target + interval '5 minutes',300,'kept_length',null,null,'legacy-yes',repeat('3',64));
  child_hash := encode(sha256(convert_to(format(
    '{"key":"legacy-yes","occurrenceId":"%s","operation":"move_occurrence_for_day","startAt":"%sZ"}',
    f.last_id, to_char(target at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS')), 'UTF8')), 'hex');
  child := public.move_occurrence_for_day(f.last_id, (select updated_at from public.occurrences where id = f.last_id),
    target, target + interval '10 minutes',600,'kept_length',null,null,'legacy-yes:step:' || f.last_id,child_hash);
  recovered := public.replay_routine_move(f.first_id, 'legacy-yes', repeat('3',64));
  if root->>'outcome' is distinct from 'applied' or child->>'outcome' is distinct from 'applied'
    or jsonb_array_length(recovered->'results') is distinct from 2 or not exists (
      select from jsonb_array_elements(recovered->'results') item where item#>>'{move,id}' = child#>>'{move,id}'
    ) then raise exception 'Legacy step receipts did not replay'; end if;
  perform public.revert_occurrence_move(f.first_id, (select updated_at from public.occurrences where id = f.first_id),
    (root#>>'{move,id}')::uuid,'legacy-yes:rollback:' || f.first_id,repeat('4',64));
  recovered := public.replay_routine_move(f.first_id, 'legacy-yes', repeat('3',64));
  if recovered->>'outcome' is distinct from 'refused' then
    raise exception 'Compensated legacy request reported success';
  end if;
end $$;
rollback;
