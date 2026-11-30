begin;

-- A historic routine may have just one committed step. Record that Undo too.
alter table cadence_private.routine_move_receipts drop constraint routine_move_receipts_move_ids_check;
alter table cadence_private.routine_move_receipts add check (cardinality(move_ids) between 1 and 50);

-- Each routine Undo targets the original move IDs. The request key and every
-- individual revert commit together. Retrying returns today's rows beside the
-- original receipts so reminder repair follows any later changes.
create function public.revert_routine_occurrence_move(
  p_occurrence_id uuid, p_expected_revision timestamptz, p_idempotency_key text,
  p_move_id uuid default null, p_request_hash text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  actor record;
  anchor public.occurrence_moves;
  prior public.occurrence_moves;
  forward_move public.occurrence_moves;
  undo_id uuid;
  root_undo_id uuid;
  occ public.occurrences;
  lead public.occurrences;
  receipt cadence_private.routine_move_receipts;
  move_ids uuid[];
  undo_ids uuid[] := '{}';
  member_id uuid;
  member_key text;
  intent_hash text;
  outcome text := 'replayed';
  result jsonb;
  results jsonb;
begin
  select * into actor from cadence_private.occurrence_move_caller('revert_occurrence_move');
  if p_occurrence_id is null or p_expected_revision is null or not isfinite(p_expected_revision)
    or p_idempotency_key is null or length(p_idempotency_key) not between 1 and 255
    or (p_request_hash is not null and p_request_hash !~ '^[a-f0-9]{64}$') then
    raise exception 'occurrence_move_invalid_input' using errcode = '22023';
  end if;
  -- Daily Brief names an exact move and reads the current revision on every
  -- attempt. With no named move, the original revision is part of the intent.
  intent_hash := encode(sha256(convert_to(jsonb_build_array('routine-undo-v1', p_occurrence_id,
    p_move_id, case when p_move_id is null then extract(epoch from p_expected_revision) end,
    p_request_hash)::text, 'UTF8')), 'hex');
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text || coalesce(actor.client_ref::text, 'person') || p_idempotency_key, 226));
  select m.* into prior from public.occurrence_moves m where m.user_id = owner_id
    and m.client_ref is not distinct from actor.client_ref and m.idempotency_key = p_idempotency_key;
  if found and (prior.kind <> 'revert' or prior.occurrence_id <> p_occurrence_id
    or (p_move_id is not null and prior.revises_move_id <> p_move_id)) then
    raise exception 'occurrence_move_idempotency_key_reused' using errcode = '22023';
  end if;
  select r.* into receipt from cadence_private.routine_move_receipts r where r.user_id = owner_id and r.root_move_id = prior.id;
  if found then
    if receipt.request_hash <> intent_hash then raise exception 'occurrence_move_idempotency_key_reused' using errcode = '22023'; end if;
    undo_ids := receipt.move_ids;
  else
    select o.* into lead from public.occurrences o where o.user_id = owner_id and o.id = p_occurrence_id;
    if not found then return cadence_private.occurrence_move_result('refused', 'occurrence_not_found', lead, null); end if;
    select m.* into anchor from public.occurrence_moves m where m.user_id = owner_id and m.occurrence_id = p_occurrence_id
      and (p_move_id is null or m.id = p_move_id) order by m.chain_position desc limit 1;
    if not found or anchor.kind <> 'move' then
      return cadence_private.occurrence_move_result('refused', case when p_move_id is null then 'nothing_to_undo' else 'not_latest_move' end, lead, null);
    end if;
    select array_agg(m.id order by m.ordinality) into move_ids
      from cadence_private.routine_forward_move_members(anchor) with ordinality m;
    if not (anchor.id = any(move_ids)) or move_ids is null then raise exception 'routine_move_receipt_incomplete'; end if;
    -- The old loop committed its lead first. An authentic routine proposal or
    -- an old sibling receipt distinguishes it from a one-item Undo reusing the key.
    if prior.id is not null and (p_move_id is null or (p_request_hash is not null and prior.request_hash <> p_request_hash)
      or not (exists (select from public.move_proposals p where actor.source = 'daily_brief' and p.user_id = owner_id
          and p.move_id = anchor.id and p.occurrence_id = p_occurrence_id and jsonb_typeof(p.line->'routine') = 'object')
        or exists (select from public.occurrence_moves m where m.user_id = owner_id and m.kind = 'revert'
          and m.revises_move_id = any(move_ids) and m.revises_move_id <> anchor.id and m.client_ref is not distinct from actor.client_ref
          and m.idempotency_key = p_idempotency_key || ':step:' || m.occurrence_id::text))) then
      raise exception 'occurrence_move_idempotency_key_reused' using errcode = '22023';
    end if;
    -- Lock in occurrence ID order. The single-step writer checks the exact move
    -- for every member, including any work missing from an old partial Undo.
    perform 1 from public.occurrences o join public.occurrence_moves m on m.user_id = o.user_id and m.occurrence_id = o.id
      where o.user_id = owner_id and m.id = any(move_ids) order by o.id for update of o;
    begin
      foreach member_id in array move_ids loop
        select m.* into strict forward_move from public.occurrence_moves m where m.id = member_id and m.user_id = owner_id;
        select o.* into occ from public.occurrences o where o.user_id = owner_id and o.id = forward_move.occurrence_id;
        if occ.id is null then
          result := cadence_private.occurrence_move_result('refused', 'revision_changed', lead, null);
          raise sqlstate 'CD001';
        end if;
        undo_id := null;
        if prior.id is not null then
          select m.id into undo_id from public.occurrence_moves m where m.user_id = owner_id and m.revises_move_id = member_id
            and m.client_ref is not distinct from actor.client_ref and m.kind = 'revert' and (m.id = prior.id
              or (m.idempotency_key = p_idempotency_key || ':step:' || occ.id::text and m.request_hash =
                encode(sha256(convert_to('{"key":' || to_json(p_idempotency_key)::text || ',"occurrenceId":' || to_json(occ.id)::text ||
                  ',"operation":"revert_occurrence_move"}', 'UTF8')), 'hex')));
        end if;
        if undo_id is null then
          member_key := case when member_id = anchor.id then p_idempotency_key else 'routine-undo:' ||
            encode(sha256(convert_to(jsonb_build_array(p_idempotency_key, member_id)::text, 'UTF8')), 'hex') end;
          result := public.revert_occurrence_move(occ.id,
            case when member_id = anchor.id then p_expected_revision else occ.updated_at end, member_id, member_key, intent_hash);
          if result->>'outcome' <> 'applied' then
            if member_id <> anchor.id or result->>'outcome' <> 'refused' then
              result := cadence_private.occurrence_move_result('refused', 'revision_changed', lead, null);
            end if;
            raise sqlstate 'CD001';
          end if;
          outcome := 'applied';
          undo_id := (result#>>'{move,id}')::uuid;
        end if;
        if member_id = anchor.id then root_undo_id := undo_id; end if;
        undo_ids := array_append(undo_ids, undo_id);
      end loop;
      insert into cadence_private.routine_move_receipts(user_id,root_move_id,request_hash,move_ids)
        values(owner_id,root_undo_id,intent_hash,undo_ids);
    exception when sqlstate 'CD001' then
      if result->>'outcome' is distinct from 'refused' then raise; end if;
      if actor.integration then
        perform public.integration_record_activity('revert_occurrence_move', array[p_occurrence_id], 'conflict', result->>'reason');
      end if;
      return result;
    end;
  end if;
  select jsonb_agg(cadence_private.occurrence_move_result(outcome,null,o,m) order by i.n) into results
    from unnest(undo_ids) with ordinality i(id,n) join public.occurrence_moves m on m.id = i.id and m.user_id = owner_id
    join public.occurrences o on o.id = m.occurrence_id and o.user_id = owner_id;
  if jsonb_array_length(results) is distinct from cardinality(undo_ids) then raise exception 'routine_undo_receipt_incomplete'; end if;
  if actor.integration and outcome = 'replayed' then
    perform public.integration_record_activity('revert_occurrence_move', array[p_occurrence_id], 'success', null);
  end if;
  return jsonb_build_object('outcome', outcome, 'results', results);
end $$;
revoke all on function public.revert_routine_occurrence_move(uuid,timestamptz,text,uuid,text) from public, anon, service_role;
grant execute on function public.revert_routine_occurrence_move(uuid,timestamptz,text,uuid,text) to authenticated;
commit;
