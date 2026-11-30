begin;

-- A later edit can change every property used to plan a routine. Retain the
-- original request hash and receipt order in the move transaction itself.
create table cadence_private.routine_move_receipts (
  user_id uuid not null,
  root_move_id uuid primary key,
  foreign key (user_id, root_move_id) references public.occurrence_moves(user_id, id) on delete cascade,
  request_hash text not null,
  move_ids uuid[] not null check (cardinality(move_ids) between 2 and 50)
);
alter table cadence_private.routine_move_receipts enable row level security;
create index routine_move_receipts_members on cadence_private.routine_move_receipts using gin(move_ids);
revoke all on cadence_private.routine_move_receipts from public, anon, authenticated, service_role;

-- Recognize both historical key formats. Older, individually committed steps
-- also carry a hash over the root key, operation, step and UTC destination.
create function cadence_private.routine_child_receipt(root_move public.occurrence_moves, child public.occurrence_moves)
returns boolean language sql stable set search_path = '' as $$
  select root_move.kind = 'move' and child.kind = 'move' and child.user_id = root_move.user_id
    and child.client_ref is not distinct from root_move.client_ref and child.source = root_move.source
    and child.local_date = root_move.local_date and child.to_start_at = root_move.to_start_at
    and (
      (child.request_hash = root_move.request_hash and child.idempotency_key = 'routine:' ||
        encode(sha256(convert_to(jsonb_build_array(root_move.idempotency_key, child.occurrence_id)::text, 'UTF8')), 'hex'))
      or (child.idempotency_key = root_move.idempotency_key || ':step:' || child.occurrence_id::text
        and child.request_hash = encode(sha256(convert_to(
          '{"key":' || to_json(root_move.idempotency_key)::text || ',"occurrenceId":' || to_json(child.occurrence_id)::text ||
          ',"operation":"move_occurrence_for_day","startAt":"' ||
          to_char(child.to_start_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') ||
          rtrim(rtrim(to_char(child.to_start_at at time zone 'UTC', '.US'), '0'), '.') || 'Z"}', 'UTF8')), 'hex'))
    )
$$;

create function cadence_private.routine_forward_move_members(p_anchor public.occurrence_moves)
returns setof public.occurrence_moves language plpgsql stable set search_path = '' as $$
declare
  ids uuid[];
  root_move public.occurrence_moves;
begin
  if p_anchor.id is null or p_anchor.kind <> 'move' then return; end if;
  select r.move_ids into ids from cadence_private.routine_move_receipts r where r.user_id = p_anchor.user_id and r.move_ids @> array[p_anchor.id];
  if found then
    return query select m.* from unnest(ids) with ordinality i(id, n)
      join public.occurrence_moves m on m.id = i.id and m.user_id = p_anchor.user_id order by i.n;
    return;
  end if;
  if p_anchor.idempotency_key is null then return next p_anchor; return; end if;

  -- Old atomic groups shared a hash. Before atomic groups, the child key
  -- contained the root key and the child hash proved which request wrote it.
  select m.* into root_move from public.occurrence_moves m where m.user_id = p_anchor.user_id
    and m.local_date = p_anchor.local_date and cadence_private.routine_child_receipt(m, p_anchor);
  if not found then root_move := p_anchor; end if;
  return query select m.* from public.occurrence_moves m where m.user_id = root_move.user_id
    and m.local_date = root_move.local_date and (m.id = root_move.id or cadence_private.routine_child_receipt(root_move, m))
    order by m.created_at, m.occurrence_id;
end $$;
revoke all on function cadence_private.routine_child_receipt(public.occurrence_moves,public.occurrence_moves),
  cadence_private.routine_forward_move_members(public.occurrence_moves) from public, anon, authenticated, service_role;

-- Return current Occurrences beside the immutable moves, for reminder repair.
create function public.replay_routine_move(p_occurrence_id uuid, p_idempotency_key text, p_request_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor record;
  root_move public.occurrence_moves;
  receipt cadence_private.routine_move_receipts;
  ids uuid[];
  shape jsonb;
  parent_id uuid;
  expected_hash text;
  results jsonb;
begin
  select * into actor from cadence_private.occurrence_move_caller('move_occurrence_for_day');
  if p_occurrence_id is null or p_idempotency_key is null or length(p_idempotency_key) not between 1 and 255
    or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'occurrence_move_invalid_input' using errcode = '22023';
  end if;
  select m.* into root_move from public.occurrence_moves m where m.user_id = auth.uid()
    and m.client_ref is not distinct from actor.client_ref and m.idempotency_key = p_idempotency_key;
  if not found then return null; end if;
  select r.* into receipt from cadence_private.routine_move_receipts r where r.user_id = root_move.user_id and r.root_move_id = root_move.id;
  if found then
    ids := receipt.move_ids;
    expected_hash := receipt.request_hash;
  else
    select array_agg(m.id), jsonb_agg(jsonb_build_array(m.occurrence_id,
        extract(epoch from (m.to_end_at - m.to_start_at))::integer) order by m.occurrence_id)
      into ids, shape from cadence_private.routine_forward_move_members(root_move) m;
    expected_hash := root_move.request_hash;
    if expected_hash is distinct from p_request_hash and cardinality(ids) > 1 then
      -- The first atomic format hashed the membership and parent along with the
      -- request. Recover those inputs from its receipts for upgrades in flight.
      select parent_behavior_id into parent_id from public.behaviors where id = root_move.behavior_id and user_id = root_move.user_id;
      if root_move.request_hash = encode(sha256(convert_to(jsonb_build_array('routine-move-v1', p_request_hash,
        parent_id, root_move.occurrence_id, extract(epoch from root_move.to_start_at), shape,
        root_move.reason, root_move.proposal_id)::text, 'UTF8')), 'hex') then expected_hash := p_request_hash; end if;
    end if;
  end if;
  if root_move.kind <> 'move' or expected_hash is distinct from p_request_hash or not exists
    (select from public.occurrence_moves m where m.id = any(ids) and m.occurrence_id = p_occurrence_id) then
    raise exception 'occurrence_move_idempotency_key_reused' using errcode = '22023';
  end if;
  -- The old sequential writer could compensate a partially applied group. Those
  -- receipts describe an aborted attempt, never an invitation to move it again.
  if receipt.root_move_id is null and exists (select from public.occurrence_moves m
    where m.user_id = root_move.user_id and m.client_ref is not distinct from actor.client_ref and m.kind = 'revert'
      and m.revises_move_id = any(ids) and m.idempotency_key = p_idempotency_key || ':rollback:' || m.occurrence_id::text) then
    return jsonb_build_object('outcome','refused','reason','revision_changed');
  end if;
  select jsonb_agg(cadence_private.occurrence_move_result('replayed',null,o,m) order by i.n) into results
    from unnest(ids) with ordinality i(id,n) join public.occurrence_moves m on m.id = i.id and m.user_id = root_move.user_id
    join public.occurrences o on o.id = m.occurrence_id and o.user_id = root_move.user_id;
  if jsonb_array_length(results) is distinct from cardinality(ids) then
    raise exception 'routine_move_receipt_incomplete';
  end if;
  return jsonb_build_object('outcome','replayed','results',results);
end $$;
revoke all on function public.replay_routine_move(uuid,text,text) from public, anon, service_role;
grant execute on function public.replay_routine_move(uuid,text,text) to authenticated;

-- Install the early receipt path immediately after the caller's key and complete
-- group shape match. A duplicate RPC returns receipts without calling a writer.
do $$
declare
  routine regprocedure := 'public.move_occurrence_for_day(uuid,timestamptz,timestamptz,timestamptz,integer,text,jsonb,text,text,uuid,timestamptz,text,uuid)';
  body text := pg_get_functiondef(routine);
  guard text := '  select b.parent_behavior_id into parent_id';
  done text := '  return jsonb_build_object(''outcome'', case when prior.id is null';
begin
  if strpos(body, guard) = 0 or strpos(body, done) = 0 then raise exception 'unexpected atomic routine move definition'; end if;
  body := replace(body, guard, $part$  if prior.id is not null then
    -- The caller validated the original IDs, lengths, destination and proposal in group_hash.
    select jsonb_agg(cadence_private.occurrence_move_result('replayed',null,o,m) order by entry.n) into results
      from jsonb_array_elements(steps) with ordinality entry(value,n)
      join public.occurrence_moves m on m.user_id = owner_id and m.client_ref is not distinct from actor.client_ref
        and m.occurrence_id = (entry.value->>'occurrence_id')::uuid and m.request_hash = group_hash and m.kind = 'move'
        and m.idempotency_key = case when m.occurrence_id = p_occurrence_id then p_idempotency_key
          else 'routine:' || encode(sha256(convert_to(jsonb_build_array(p_idempotency_key,m.occurrence_id)::text,'UTF8')),'hex') end
      join public.occurrences o on o.user_id = owner_id and o.id = m.occurrence_id;
    if jsonb_array_length(results) is distinct from jsonb_array_length(steps) then raise exception 'routine_move_receipt_incomplete'; end if;
    return jsonb_build_object('outcome','replayed','results',results);
  end if;

$part$ || guard);
  body := replace(body, done, $part$  insert into cadence_private.routine_move_receipts(user_id, root_move_id, request_hash, move_ids)
    select owner_id, (results->-1#>>'{move,id}')::uuid, p_request_hash, array_agg((entry.value#>>'{move,id}')::uuid order by entry.n)
    from jsonb_array_elements(results) with ordinality entry(value,n);
$part$ || done);
  execute body;
end $$;
commit;
