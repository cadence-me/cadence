begin;

-- The final step carries the group key and optional proposal. The prefix runs in
-- order. A refusal rolls back the prefix, including history and proposal writes.
create function public.move_occurrence_for_day(
  p_occurrence_id uuid,
  p_expected_revision timestamptz,
  p_to_start_at timestamptz,
  p_to_end_at timestamptz,
  p_planned_seconds integer,
  p_duration_source text,
  p_routine_prefix jsonb,
  p_idempotency_key text,
  p_request_hash text,
  p_routine_parent_id uuid,
  p_routine_start_at timestamptz,
  p_reason text default null,
  p_proposal_id uuid default null
) returns jsonb
language plpgsql security definer
set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  actor record;
  parent_id uuid;
  final_occurrence public.occurrences;
  steps jsonb;
  step record;
  requested_ids uuid[];
  slot_ids uuid[];
  shape jsonb;
  group_hash text;
  prior public.occurrence_moves;
  result jsonb;
  refusal jsonb;
  results jsonb := '[]';
begin
  -- Resolve the grant and move scope before reading any account data.
  select * into actor from cadence_private.occurrence_move_caller('move_occurrence_for_day');

  if p_routine_prefix is null or jsonb_typeof(p_routine_prefix) <> 'array' then
    raise exception 'occurrence_move_invalid_input' using errcode = '22023';
  end if;
  if jsonb_array_length(p_routine_prefix) not between 1 and 49 or octet_length(p_routine_prefix::text) > 65536
    or p_occurrence_id is null or p_expected_revision is null or p_to_start_at is null or not isfinite(p_to_start_at)
    or p_to_end_at is null or p_planned_seconds is null or p_planned_seconds not between 0 and 86400
    or p_to_end_at <> p_to_start_at + make_interval(secs => p_planned_seconds)
    or p_routine_parent_id is null or p_routine_start_at is null or not isfinite(p_routine_start_at)
    or p_duration_source is null or p_idempotency_key is null or length(p_idempotency_key) not between 1 and 255
    or p_request_hash is null or p_request_hash !~ '^[a-f0-9]{64}$' then
    raise exception 'occurrence_move_invalid_input' using errcode = '22023';
  end if;
  steps := p_routine_prefix || jsonb_build_array(jsonb_build_object(
    'occurrence_id', p_occurrence_id, 'expected_revision', p_expected_revision,
    'planned_seconds', p_planned_seconds, 'duration_source', p_duration_source));
  for step in select value from jsonb_array_elements(steps) loop
    if jsonb_typeof(step.value) <> 'object' then
      raise exception 'occurrence_move_invalid_input' using errcode = '22023';
    end if;
    if not (step.value ?& array['occurrence_id','expected_revision','planned_seconds','duration_source'])
      or step.value - array['occurrence_id','expected_revision','planned_seconds','duration_source'] <> '{}'
      or jsonb_typeof(step.value->'occurrence_id') <> 'string'
      or jsonb_typeof(step.value->'expected_revision') <> 'string'
      or jsonb_typeof(step.value->'planned_seconds') <> 'number'
      or jsonb_typeof(step.value->'duration_source') <> 'string' then
      raise exception 'occurrence_move_invalid_input' using errcode = '22023';
    end if;
  end loop;
  if exists (select 1 from jsonb_to_recordset(steps) as s(expected_revision timestamptz, planned_seconds integer)
             where not isfinite(s.expected_revision) or s.planned_seconds not between 0 and 86400) then
    raise exception 'occurrence_move_invalid_input' using errcode = '22023';
  end if;
  select array_agg(distinct s.occurrence_id order by s.occurrence_id),
         jsonb_agg(jsonb_build_array(s.occurrence_id, s.planned_seconds) order by s.occurrence_id)
    into requested_ids, shape
    from jsonb_to_recordset(steps) as s(occurrence_id uuid, planned_seconds integer);
  if cardinality(requested_ids) <> jsonb_array_length(steps) then
    raise exception 'occurrence_move_invalid_input' using errcode = '22023';
  end if;
  -- On replay the day read sees new revisions and kept lengths. Bind the caller's
  -- original request and the actual membership, destination, and per-step lengths.
  group_hash := encode(sha256(convert_to(jsonb_build_array('routine-move-v1', p_request_hash,
    p_routine_parent_id, p_occurrence_id, extract(epoch from p_to_start_at), shape, p_reason, p_proposal_id)::text, 'UTF8')), 'hex');

  -- Use the ordinary move writer's account/client/key lock and receipt namespace.
  perform pg_advisory_xact_lock(hashtextextended(owner_id::text || coalesce(actor.client_ref::text, 'person') || p_idempotency_key, 226));
  select m.* into prior from public.occurrence_moves m
    where m.user_id = owner_id and m.client_ref is not distinct from actor.client_ref
      and m.idempotency_key = p_idempotency_key;
  if found and prior.request_hash is distinct from group_hash then
    raise exception 'occurrence_move_idempotency_key_reused' using errcode = '22023';
  end if;

  select b.parent_behavior_id into parent_id from public.occurrences o
    join public.behaviors b on b.user_id = o.user_id and b.id = o.behavior_id
    where o.user_id = owner_id and o.id = p_occurrence_id and b.inherit_parent_schedule
      and b.parent_behavior_id = p_routine_parent_id;
  if parent_id is not null then
    -- Serialize membership edits and lock the day's occurrences in a stable order.
    -- Lock child behaviors before their occurrences so concurrent generation cannot
    -- insert another slot member between the membership check and the final move.
    perform 1 from public.behaviors b where b.user_id = owner_id and b.id = parent_id for update;
    perform 1 from public.behaviors b where b.user_id = owner_id and b.parent_behavior_id = parent_id order by b.id for update;
    perform 1 from public.occurrences o
      join public.behaviors b on b.user_id = o.user_id and b.id = o.behavior_id
      where o.user_id = owner_id and b.parent_behavior_id = parent_id and o.local_date =
        (select f.local_date from public.occurrences f where f.user_id = owner_id and f.id = p_occurrence_id)
      order by o.id for update of o;
  end if;
  select o.* into final_occurrence from public.occurrences o where o.user_id = owner_id and o.id = p_occurrence_id;
  begin
    if not found then
      refusal := cadence_private.occurrence_move_result('refused', 'occurrence_not_found', final_occurrence, null);
      raise sqlstate 'CD001';
    end if;
    select array_agg(o.id order by o.id) into slot_ids from public.occurrences o
      join public.behaviors b on b.user_id = o.user_id and b.id = o.behavior_id
      where o.user_id = owner_id and b.parent_behavior_id = parent_id and b.inherit_parent_schedule
        and o.local_date = final_occurrence.local_date and o.status = 'unresolved' and o.schedule_kind = 'exact'
        and coalesce(o.effective_start_at, o.scheduled_for) = coalesce(final_occurrence.effective_start_at, final_occurrence.scheduled_for)
        -- An unrelated item may since have joined a successfully moved slot.
        and (prior.id is null or o.id = any(requested_ids));
    if slot_ids is distinct from requested_ids
      or (prior.id is null and p_routine_start_at <> coalesce(final_occurrence.effective_start_at, final_occurrence.scheduled_for))
      or (prior.id is not null and p_routine_start_at not in (prior.from_start_at, prior.to_start_at)) or
      (p_proposal_id is not null and not exists (select 1 from public.move_proposals p
        where p.user_id = owner_id and p.id = p_proposal_id and p.occurrence_id = p_occurrence_id
          and (prior.id is not null or p.status = 'proposed'))) then
      refusal := cadence_private.occurrence_move_result('refused', 'revision_changed', final_occurrence, null);
      raise sqlstate 'CD001';
    end if;

    -- jsonb_array_elements preserves request order; the proposal closes on the last write.
    for step in select s.* from jsonb_array_elements(steps) with ordinality as entry(value, n)
      cross join lateral jsonb_to_record(entry.value) as s(occurrence_id uuid, expected_revision timestamptz,
        planned_seconds integer, duration_source text) order by entry.n loop
      result := public.move_occurrence_for_day(step.occurrence_id, step.expected_revision,
        p_to_start_at, p_to_start_at + make_interval(secs => step.planned_seconds),
        step.planned_seconds, step.duration_source, p_reason,
        case when step.occurrence_id = p_occurrence_id then p_proposal_id end,
        case when step.occurrence_id = p_occurrence_id then p_idempotency_key
             else 'routine:' || encode(sha256(convert_to(jsonb_build_array(p_idempotency_key, step.occurrence_id)::text, 'UTF8')), 'hex') end,
        group_hash);
      if result->>'outcome' = 'refused' then
        refusal := result;
        raise sqlstate 'CD001';
      end if;
      if (prior.id is null and result->>'outcome' <> 'applied')
        or (prior.id is not null and (result->>'outcome' <> 'replayed'
          or result#>>'{latest_move,id}' is distinct from result#>>'{move,id}')) then
        refusal := cadence_private.occurrence_move_result('refused', 'revision_changed', final_occurrence, null);
        raise sqlstate 'CD001';
      end if;
      results := results || jsonb_build_array(result);
    end loop;
  exception when sqlstate 'CD001' then
    if refusal is null then raise; end if;
    -- The child RPC's activity was rolled back with its transaction. Record the
    -- one surviving group outcome for the same authenticated integration caller.
    if actor.integration then
      perform public.integration_record_activity('move_occurrence_for_day',
        array_remove(array[(refusal#>>'{occurrence,id}')::uuid], null), 'conflict', refusal->>'reason');
    end if;
    return refusal;
  end;
  return jsonb_build_object('outcome', case when prior.id is null then 'applied' else 'replayed' end, 'results', results);
end;
$$;

revoke all on function public.move_occurrence_for_day(uuid,timestamptz,timestamptz,timestamptz,integer,text,jsonb,text,text,uuid,timestamptz,text,uuid)
  from public, anon, service_role;
grant execute on function public.move_occurrence_for_day(uuid,timestamptz,timestamptz,timestamptz,integer,text,jsonb,text,text,uuid,timestamptz,text,uuid)
  to authenticated;
commit;
