-- Ticket 410 (D40), Migration B: account sync contract 15, the delta read and the delta apply
-- (docs/plans/2026-12-10-incremental-delta-sync.md, §2.2, §3, §5.6, §6).
--
-- Contract 15 is additive. It adds no field, kind or fixed row, so it registers a row rule
-- that hides nothing, (15, 'profile', 'delta_cursor'), which raises
-- cadence_private.account_sync_current_contract() to 15 (contract 14 did the same with
-- branched_history). The writer floor stays 14. Contracts 8 to 14 read and write exactly as
-- before: the cursor, the delta RPCs and the delta apply exist only at 15 and above.
-- account-sync-projection: new contract 15 (adds the delta_cursor row rule, which hides nothing; projected output for contracts 8 to 14 is unchanged)
--
-- At 15:
-- - read_account_sync_snapshot(15) adds "cursor": {"epoch", "seq"}, read from the head in the
--   same statement as the rows. The full apply reply adds the same cursor: it runs
--   `set constraints all immediate` first, so its own commit-time sequence is taken before
--   the snapshot it replies with is read.
-- - public.read_account_sync_changes reads the change rows after a cursor, projected with the
--   same per-kind code as the full snapshot.
-- - public.read_account_sync_digest returns the XOR of the projected snapshot's row hashes,
--   for the device's daily audit of its baseline.
-- - apply_account_sync_plan accepts "mode": "delta": the same lock, receipts and write path,
--   checked against the working set's rows and the cursor instead of the whole account.
begin;

-- Adding the receipt columns and replacing apply_account_sync_plan take short exclusive locks;
-- never queue behind a long transaction for longer than this.
set local lock_timeout = '5s';

insert into cadence_private.account_sync_contract_row_rules (contract, kind, rule)
values (15, 'profile', 'delta_cursor');
insert into cadence_private.account_sync_rule_controls (rule, controlling_kind, dependent_kind)
values ('delta_cursor', null, 'profile');

alter table public.account_sync_apply_receipts
  add column mode text not null default 'full',
  add column base_cursor bigint,
  add column result_cursor bigint;
-- The receipts table has no retention: validate nothing that already exists.
alter table public.account_sync_apply_receipts
  add constraint account_sync_apply_receipts_mode_check check (mode in ('full', 'delta')) not valid;

-- The per-row term of the hosted digest and of a device's baseline rows (§5.6): the same
-- canonical JSON as cadence_private.account_sync_fingerprint, for one entity, without
-- updated_at. TypeScript's accountSyncRowHash computes the same value
-- (tests/fixtures/account-sync-row-hash-vectors.json).
create function cadence_private.account_sync_row_hash(entity jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(
    jsonb_set(entity, '{value}', (entity -> 'value') - 'updated_at')), 'UTF8'), 'sha256'), 'hex')
$$;

-- XOR of 64-character hex row hashes, as 64 hex characters (zeros for none).
create function cadence_private.account_sync_xor_digest(hashes text[])
returns text
language sql
immutable
set search_path = ''
as $$
  with combined as (
    select coalesce(bit_xor(('x' || item)::bit(256)), repeat('0', 256)::bit(256)) as value
    from unnest(hashes) item
  )
  select string_agg(lpad(to_hex(substring(combined.value from 1 + 16 * chunk for 16)::integer), 4, '0'), '' order by chunk)
  from combined cross join generate_series(0, 15) chunk
$$;

-- The caller's rows of exactly these keys ([[kind, id], ...]), unprojected, as a
-- snapshot-shaped object with its fingerprint. A key without a row is absent.
create function cadence_private.account_sync_working_snapshot(p_keys jsonb)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  entities jsonb;
begin
  if current_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  with listed as (
    select item ->> 0 as kind, item ->> 1 as id from jsonb_array_elements(p_keys) item
  ), by_kind as (
    select listed.kind, array_agg(listed.id) as ids from listed group by listed.kind
  )
  select coalesce(jsonb_agg(jsonb_build_object('kind', projected.kind, 'id', projected.id, 'value', projected.value)
    order by projected.kind collate "C", projected.id collate "C"), '[]'::jsonb)
  into entities
  from by_kind
  cross join lateral cadence_private.account_sync_project_rows(by_kind.kind, by_kind.ids) projected;
  return jsonb_build_object('schemaVersion', 1, 'userId', current_user_id,
    'fingerprint', cadence_private.account_sync_fingerprint(entities), 'entities', entities);
end;
$$;

revoke all on function cadence_private.account_sync_row_hash(jsonb) from public, anon, service_role;
revoke all on function cadence_private.account_sync_xor_digest(text[]) from public, anon, service_role;
revoke all on function cadence_private.account_sync_working_snapshot(jsonb) from public, anon, service_role;
grant execute on function cadence_private.account_sync_row_hash(jsonb) to authenticated;
grant execute on function cadence_private.account_sync_xor_digest(text[]) to authenticated;
grant execute on function cadence_private.account_sync_working_snapshot(jsonb) to authenticated;

-- §2.2. One snapshot (STABLE): the caller's head, then the change rows after p_after in seq
-- order, a page never splitting one transaction's rows. Kinds and fixed rows the reader's
-- contract does not know are omitted; a deleted row, or one a data-dependent row rule hides
-- from the reader, is a tombstone (value null).
create function public.read_account_sync_changes(p_contract integer, p_epoch uuid, p_after bigint, p_max_rows integer default 2000)
returns jsonb
language plpgsql
stable
set search_path = ''
set statement_timeout = '25s'
as $$
declare
  current_user_id uuid := (select auth.uid());
  max_rows integer := least(greatest(coalesce(p_max_rows, 2000), 1), 5000);
  head_epoch uuid;
  head_seq bigint;
  head_floor bigint;
  seqs bigint[];
  boundary bigint;
  group_rows bigint;
  page_end bigint;
  remaining integer;
  page_entities jsonb;
  projected jsonb;
  changes jsonb;
  envelope jsonb;
begin
  if current_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  perform cadence_private.account_sync_readable_contract(p_contract);
  if p_contract is null or p_contract < cadence_private.account_sync_min_delta_contract()
    or p_contract > cadence_private.account_sync_current_contract() then
    raise exception 'The account synchronization contract is not supported.' using errcode = '22023';
  end if;
  if p_after is null or p_after < 0 then
    raise exception 'The account synchronization payload is invalid.' using errcode = '22023';
  end if;

  select head.epoch, head.seq, head.floor into head_epoch, head_seq, head_floor
  from cadence_private.account_sync_heads head where head.user_id = current_user_id;
  envelope := jsonb_build_object('schemaVersion', 1, 'userId', current_user_id, 'contract', p_contract,
    'epoch', head_epoch, 'head', head_seq, 'floor', head_floor,
    'nextCursor', null, 'complete', false, 'remaining', 0, 'changes', '[]'::jsonb);
  if head_epoch is null then
    return envelope || jsonb_build_object('status', 'no_profile', 'complete', true);
  end if;
  if p_epoch is distinct from head_epoch or p_after < head_floor or p_after > head_seq then
    return envelope || jsonb_build_object('status', 'resync_required');
  end if;

  select array_agg(listed.seq order by listed.seq) into seqs
  from (
    select change.seq from cadence_private.account_sync_changes change
    where change.user_id = current_user_id and change.seq > p_after
    order by change.seq
    limit max_rows + 1
  ) listed;
  if seqs is null then
    page_end := p_after;
  elsif cardinality(seqs) <= max_rows then
    page_end := seqs[cardinality(seqs)];
  else
    boundary := seqs[max_rows + 1];
    if seqs[1] = boundary then
      -- One transaction alone is larger than the page: send it whole, up to 10,000 rows.
      select count(*) into group_rows from cadence_private.account_sync_changes change
      where change.user_id = current_user_id and change.seq = boundary;
      if group_rows > 10000 then
        return envelope || jsonb_build_object('status', 'too_large');
      end if;
      page_end := boundary;
    else
      select max(item) into page_end from unnest(seqs[1:max_rows]) item where item < boundary;
    end if;
  end if;

  select count(*)::integer into remaining
  from (
    select 1 from cadence_private.account_sync_changes change
    where change.user_id = current_user_id and change.seq > page_end
    limit 20001
  ) later;

  -- The page's visible rows plus the controlling rows of every rule that hides something from
  -- this contract, projected by the same code as the full snapshot.
  with page_rows as (
    select change.kind, change.entity_id, change.seq
    from cadence_private.account_sync_changes change
    where change.user_id = current_user_id and change.seq > p_after and change.seq <= page_end
      and not exists (
        select 1 from cadence_private.account_sync_contract_additions addition
        where addition.kind = change.kind and addition.field is null and addition.contract > p_contract
      )
      and not exists (
        select 1 from cadence_private.account_sync_contract_rows hidden_row
        where hidden_row.kind = change.kind and hidden_row.id = change.entity_id and hidden_row.contract > p_contract
      )
  ), wanted as (
    select page_rows.kind, array_agg(page_rows.entity_id) as ids from page_rows group by page_rows.kind
    union all
    select distinct control.controlling_kind, null::text[]
    from cadence_private.account_sync_rule_controls control
    where control.controlling_kind is not null
      and exists (
        select 1 from cadence_private.account_sync_contract_row_rules row_rule
        where row_rule.rule = control.rule and row_rule.contract > p_contract
      )
  ), page_values as (
    select distinct on (projected_row.kind, projected_row.id) projected_row.kind, projected_row.id, projected_row.value
    from wanted
    cross join lateral cadence_private.account_sync_project_rows(wanted.kind, wanted.ids) projected_row
    order by projected_row.kind, projected_row.id
  )
  select coalesce(jsonb_agg(jsonb_build_object('kind', page_values.kind, 'id', page_values.id, 'value', page_values.value)
    order by page_values.kind collate "C", page_values.id collate "C"), '[]'::jsonb)
  into page_entities
  from page_values;

  projected := cadence_private.project_account_sync_snapshot(jsonb_build_object('schemaVersion', 1, 'userId', current_user_id,
    'fingerprint', cadence_private.account_sync_fingerprint(page_entities), 'entities', page_entities), p_contract);

  -- The projected page is expanded once and joined: a lookup per change row would scan the
  -- whole page each time, quadratic in the page size.
  select coalesce(jsonb_agg(jsonb_build_object('kind', change.kind, 'id', change.entity_id, 'seq', change.seq,
      'value', projected_row.value)
    order by change.seq, change.kind collate "C", change.entity_id collate "C"), '[]'::jsonb)
  into changes
  from cadence_private.account_sync_changes change
  left join (
    select entity ->> 'kind' as kind, entity ->> 'id' as id, entity -> 'value' as value
    from jsonb_array_elements(projected -> 'entities') entity
  ) projected_row on projected_row.kind = change.kind and projected_row.id = change.entity_id
  where change.user_id = current_user_id and change.seq > p_after and change.seq <= page_end
    and not exists (
      select 1 from cadence_private.account_sync_contract_additions addition
      where addition.kind = change.kind and addition.field is null and addition.contract > p_contract
    )
    and not exists (
      select 1 from cadence_private.account_sync_contract_rows hidden_row
      where hidden_row.kind = change.kind and hidden_row.id = change.entity_id and hidden_row.contract > p_contract
    );

  if octet_length(changes::text) > 16777216 then
    return envelope || jsonb_build_object('status', 'too_large');
  end if;
  return envelope || jsonb_build_object('status', 'ok',
    'nextCursor', case when remaining = 0 then head_seq else page_end end,
    'complete', remaining = 0, 'remaining', remaining, 'changes', changes);
end;
$$;

-- §5.6, hosted audit: the head and the projected snapshot's digest in one snapshot.
create function public.read_account_sync_digest(p_contract integer)
returns jsonb
language plpgsql
stable
set search_path = ''
set statement_timeout = '25s'
as $$
declare
  current_user_id uuid := (select auth.uid());
  head_epoch uuid;
  head_seq bigint;
  projected jsonb;
begin
  if current_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  perform cadence_private.account_sync_readable_contract(p_contract);
  if p_contract is null or p_contract < cadence_private.account_sync_min_delta_contract()
    or p_contract > cadence_private.account_sync_current_contract() then
    raise exception 'The account synchronization contract is not supported.' using errcode = '22023';
  end if;
  select head.epoch, head.seq, snapshot.value into head_epoch, head_seq, projected
  from (select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), p_contract) as value) snapshot
  left join cadence_private.account_sync_heads head on head.user_id = current_user_id;
  return jsonb_build_object('epoch', head_epoch, 'cursor', head_seq,
    'digest', cadence_private.account_sync_xor_digest(array(
      select cadence_private.account_sync_row_hash(entity) from jsonb_array_elements(projected -> 'entities') entity)),
    'rows', jsonb_array_length(projected -> 'entities'));
end;
$$;

revoke all on function public.read_account_sync_changes(integer, uuid, bigint, integer) from public, anon;
revoke all on function public.read_account_sync_digest(integer) from public, anon;
grant execute on function public.read_account_sync_changes(integer, uuid, bigint, integer) to authenticated;
grant execute on function public.read_account_sync_digest(integer) to authenticated;

-- read_account_sync_snapshot(15+) carries the cursor of the rows it returns.
do $read$
declare
  definition text := pg_get_functiondef('public.read_account_sync_snapshot(integer)'::regprocedure);
  marker text := $old$  select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), cadence_private.account_sync_readable_contract(contract))
$old$;
begin
  if cardinality(string_to_array(definition, marker)) <> 2 then
    raise exception 'Unexpected public.read_account_sync_snapshot definition';
  end if;
  execute replace(definition, marker, $new$  select case when contract >= cadence_private.account_sync_min_delta_contract()
    then projected.snapshot || jsonb_build_object('cursor', case when head.user_id is null then null
      else jsonb_build_object('epoch', head.epoch, 'seq', head.seq) end)
    else projected.snapshot end
  from (
    select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), cadence_private.account_sync_readable_contract(contract)) as snapshot
  ) projected
  left join cadence_private.account_sync_heads head on head.user_id = (select auth.uid())
$new$);
end $read$;

-- apply_account_sync_plan: delta mode, and the cursor in full replies at 15.
do $apply$
declare
  definition text := pg_get_functiondef('cadence_private.apply_account_sync_plan(jsonb)'::regprocedure);
  patches text[][] := array[
    -- 1. Declarations.
    array[$old$  hidden_events jsonb := '{}'::jsonb;
begin
$old$, $new$  hidden_events jsonb := '{}'::jsonb;
  v_mode text := 'full';
  v_epoch uuid;
  v_base_cursor bigint;
  v_working jsonb;
  head_epoch uuid;
  head_seq bigint;
  took_seq boolean := false;
  touched_keys jsonb := '[]'::jsonb;
  result_cursor bigint;
begin
$new$],
    -- 2. A delta payload has five more keys.
    array[$old$  if (select count(*) from jsonb_object_keys(sync_payload) as key) <> (case when sync_payload ? 'contract' then 9 else 8 end)
$old$, $new$  if (select count(*) from jsonb_object_keys(sync_payload) as key) <> (case when sync_payload ->> 'mode' = 'delta' then 13 when sync_payload ? 'contract' then 9 else 8 end)
    or (sync_payload ? 'mode' and not (sync_payload ->> 'mode' = 'delta' and sync_payload ?& array['contract', 'epoch', 'baseCursor', 'workingKeys']))
$new$],
    -- 3. Delta fields: contract 15 or later, a UUID epoch, a cursor and sorted unique keys.
    array[$old$  if v_contract < cadence_private.account_sync_min_writer_contract() then
    raise exception 'Update Cadence before synchronizing account data.' using errcode = '22023';
  end if;
$old$, $new$  if v_contract < cadence_private.account_sync_min_writer_contract() then
    raise exception 'Update Cadence before synchronizing account data.' using errcode = '22023';
  end if;
  if sync_payload ? 'mode' then
    v_mode := 'delta';
    if v_contract < cadence_private.account_sync_min_delta_contract() then
      raise exception 'The account synchronization contract is not supported.' using errcode = '22023';
    end if;
    if jsonb_typeof(sync_payload -> 'epoch') is distinct from 'string'
      or (sync_payload ->> 'epoch') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      or jsonb_typeof(sync_payload -> 'baseCursor') is distinct from 'number'
      or (sync_payload ->> 'baseCursor') !~ '^[0-9]{1,18}$'
      or jsonb_typeof(sync_payload -> 'workingKeys') is distinct from 'array'
      or jsonb_array_length(sync_payload -> 'workingKeys') > 200000
    then
      raise exception 'The account synchronization payload is invalid.' using errcode = '22023';
    end if;
    v_epoch := (sync_payload ->> 'epoch')::uuid;
    v_base_cursor := (sync_payload ->> 'baseCursor')::bigint;
    v_working := sync_payload -> 'workingKeys';
    if exists (
      select 1 from jsonb_array_elements(v_working) item
      where jsonb_typeof(item) is distinct from 'array' or jsonb_array_length(item) <> 2
        or jsonb_typeof(item -> 0) is distinct from 'string' or jsonb_typeof(item -> 1) is distinct from 'string'
        or (item ->> 1) = '' or cadence_private.account_sync_kind_table(item ->> 0) is null and (item ->> 0) <> 'profile'
    ) or exists (
      select 1 from (
        select item ->> 0 as kind, item ->> 1 as id,
          lag(item ->> 0) over (order by position) as previous_kind, lag(item ->> 1) over (order by position) as previous_id
        from jsonb_array_elements(v_working) with ordinality listed(item, position)
      ) ordered
      where ordered.previous_kind is not null and (ordered.previous_kind > ordered.kind collate "C"
        or (ordered.previous_kind = ordered.kind and ordered.previous_id >= ordered.id collate "C"))
    ) then
      raise exception 'The account synchronization payload is invalid.' using errcode = '22023';
    end if;
  end if;
$new$],
    -- 4. A replayed delta receipt returns its stored reply; a full replay at 15 reads the head
    --    and the re-projected snapshot in one statement.
    array[$old$    current_snapshot := cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), v_contract);
    if current_snapshot ->> 'fingerprint' <> stored_receipt.result_fingerprint then
$old$, $new$    if stored_receipt.mode = 'delta' then
      return stored_receipt.result_json;
    end if;
    select head.epoch, head.seq, projected.snapshot into head_epoch, head_seq, current_snapshot
    from (select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), v_contract) as snapshot) projected
    left join cadence_private.account_sync_heads head on head.user_id = current_user_id;
    if current_snapshot ->> 'fingerprint' <> stored_receipt.result_fingerprint then
$new$],
    array[$old$      'fingerprint', stored_receipt.result_fingerprint,
      'snapshot', current_snapshot
    );
$old$, $new$      'fingerprint', stored_receipt.result_fingerprint,
      'snapshot', current_snapshot
    ) || case when v_contract >= cadence_private.account_sync_min_delta_contract()
      then jsonb_build_object('cursor', jsonb_build_object('epoch', head_epoch, 'seq', head_seq)) else '{}'::jsonb end;
$new$],
    -- 5. Step 2. Delta: the head and the working set's rows in one statement; the head must be
    --    the device's cursor and the rows what the device planned against. Full at 15: the
    --    head and the snapshot in one statement.
    array[$old$  full_snapshot := cadence_private.account_sync_snapshot();
  current_snapshot := cadence_private.project_account_sync_snapshot(full_snapshot, v_contract);
  if current_snapshot ->> 'fingerprint' <> sync_payload ->> 'hostedFingerprint' then
    raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001';
  end if;
$old$, $new$  if v_mode = 'delta' then
    select head.epoch, head.seq, cadence_private.account_sync_working_snapshot(v_working)
    into head_epoch, head_seq, full_snapshot
    from cadence_private.account_sync_heads head where head.user_id = current_user_id;
    if head_epoch is distinct from v_epoch then
      raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001', hint = 'account_sync_force_full';
    end if;
    if head_seq <> v_base_cursor then
      raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001';
    end if;
    current_snapshot := cadence_private.project_account_sync_snapshot(full_snapshot, v_contract);
    if current_snapshot ->> 'fingerprint' <> sync_payload ->> 'hostedFingerprint' then
      -- The cursor matched but the rows did not: the change index missed a write.
      raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001', hint = 'account_sync_force_full';
    end if;
  else
    if v_contract >= cadence_private.account_sync_min_delta_contract() then
      select head.epoch, head.seq, snapshot.value into head_epoch, head_seq, full_snapshot
      from (select cadence_private.account_sync_snapshot() as value) snapshot
      left join cadence_private.account_sync_heads head on head.user_id = current_user_id;
    else
      full_snapshot := cadence_private.account_sync_snapshot();
    end if;
    current_snapshot := cadence_private.project_account_sync_snapshot(full_snapshot, v_contract);
    if current_snapshot ->> 'fingerprint' <> sync_payload ->> 'hostedFingerprint' then
      raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001';
    end if;
  end if;
$new$],
    -- 6. After the writes. Delta: run the deferred triggers and the commit-time sequence now;
    --    the apply's own seq must directly follow the cursor and touch only working keys.
    --    Full at 15: the same, then the head and the snapshot in one statement.
    array[$old$  if jsonb_array_length(sync_payload #> '{plan,writes}') > 0 then
    current_snapshot := cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), v_contract);
  end if;
$old$, $new$  if v_mode = 'delta' then
    set constraints all immediate;
    select head.seq, head.last_xact is not distinct from pg_current_xact_id() into head_seq, took_seq
    from cadence_private.account_sync_heads head where head.user_id = current_user_id;
    if took_seq then
      if head_seq <> v_base_cursor + 1 then
        raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001';
      end if;
      select coalesce(jsonb_agg(jsonb_build_array(change.kind, change.entity_id)
        order by change.kind collate "C", change.entity_id collate "C"), '[]'::jsonb)
      into touched_keys
      from cadence_private.account_sync_changes change
      where change.user_id = current_user_id and change.seq = head_seq;
      if exists (
        select touched ->> 0, touched ->> 1 from jsonb_array_elements(touched_keys) touched
        except
        select working ->> 0, working ->> 1 from jsonb_array_elements(v_working) working
      ) then
        -- A cascade or a trigger wrote outside the working set.
        raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001', hint = 'account_sync_force_full';
      end if;
      current_snapshot := cadence_private.project_account_sync_snapshot(cadence_private.account_sync_working_snapshot(v_working), v_contract);
      result_cursor := head_seq;
    else
      -- Every write was a no-op: hosted is as step 2 read it, at the device's cursor.
      result_cursor := v_base_cursor;
    end if;
  elsif v_contract >= cadence_private.account_sync_min_delta_contract() then
    if jsonb_array_length(sync_payload #> '{plan,writes}') > 0 then
      set constraints all immediate;
      select head.epoch, head.seq, projected.snapshot into head_epoch, head_seq, current_snapshot
      from (select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), v_contract) as snapshot) projected
      left join cadence_private.account_sync_heads head on head.user_id = current_user_id;
    end if;
  elsif jsonb_array_length(sync_payload #> '{plan,writes}') > 0 then
    current_snapshot := cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), v_contract);
  end if;
$new$],
    -- 7. The reply and the receipt. A delta reply is small (its rows are the apply's own
    --    keys), so it is stored whole and a replay returns it unchanged.
    array[$old$  result := jsonb_build_object(
    'status', 'applied',
    'fingerprint', current_snapshot ->> 'fingerprint',
    'snapshot', current_snapshot
  );

  insert into public.account_sync_apply_receipts (
    user_id, idempotency_key, request_fingerprint, baseline_fingerprint,
    local_fingerprint, hosted_fingerprint, result_fingerprint, result_json
  ) values (
    current_user_id, v_idempotency_key, request_fingerprint,
    sync_payload ->> 'baselineFingerprint', sync_payload ->> 'localFingerprint',
    sync_payload ->> 'hostedFingerprint', current_snapshot ->> 'fingerprint', jsonb_build_object('status', 'applied')
  );
$old$, $new$  if v_mode = 'delta' then
    result := jsonb_build_object(
      'status', 'applied',
      'fingerprint', current_snapshot ->> 'fingerprint',
      'cursor', jsonb_build_object('epoch', v_epoch, 'seq', result_cursor),
      'rows', coalesce((
        select jsonb_agg(jsonb_build_object('kind', touched ->> 0, 'id', touched ->> 1, 'value', entity_row.value)
          order by position)
        from jsonb_array_elements(touched_keys) with ordinality listed(touched, position)
        left join (
          select entity ->> 'kind' as kind, entity ->> 'id' as id, entity -> 'value' as value
          from jsonb_array_elements(current_snapshot -> 'entities') entity
        ) entity_row on entity_row.kind = touched ->> 0 and entity_row.id = touched ->> 1
      ), '[]'::jsonb)
    );
  else
    result := jsonb_build_object(
      'status', 'applied',
      'fingerprint', current_snapshot ->> 'fingerprint',
      'snapshot', current_snapshot
    ) || case when v_contract >= cadence_private.account_sync_min_delta_contract()
      then jsonb_build_object('cursor', jsonb_build_object('epoch', head_epoch, 'seq', head_seq)) else '{}'::jsonb end;
  end if;

  insert into public.account_sync_apply_receipts (
    user_id, idempotency_key, request_fingerprint, baseline_fingerprint,
    local_fingerprint, hosted_fingerprint, result_fingerprint, result_json,
    mode, base_cursor, result_cursor
  ) values (
    current_user_id, v_idempotency_key, request_fingerprint,
    sync_payload ->> 'baselineFingerprint', sync_payload ->> 'localFingerprint',
    sync_payload ->> 'hostedFingerprint', current_snapshot ->> 'fingerprint',
    case when v_mode = 'delta' then result else jsonb_build_object('status', 'applied') end,
    v_mode, v_base_cursor, result_cursor
  );
$new$]
  ];
  patch text[];
begin
  foreach patch slice 1 in array patches loop
    if cardinality(string_to_array(definition, patch[1])) <> 2 then
      raise exception 'Unexpected cadence_private.apply_account_sync_plan definition near: %', left(patch[1], 80);
    end if;
    definition := replace(definition, patch[1], patch[2]);
  end loop;
  execute definition;
end $apply$;

commit;
