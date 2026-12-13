-- Ticket 410 (D40), part A fix: the contract-15 apply checks the accepted merge before the
-- deferred product triggers run (docs/plans/2026-12-10-incremental-delta-sync.md §3.1, §12 I18).
--
-- Migration B (20261213130000) made the full apply at 15 run `set constraints all immediate`
-- and only then read the snapshot it compares with plan.mergedFingerprint. A deferred product
-- trigger can write a synced row there that the device's merge does not hold:
-- cadence_private.verify_behavior_routine fills a parent's default shared times when a
-- written child's parent has none. Contracts 8 to 14 read the snapshot before the deferred
-- triggers, so that write reaches the device as a hosted change on its next round; at 15 the
-- apply refused "The hosted synchronization result differs from the accepted merge." on
-- every retry, and the device never synchronized again (sync chaos seed 52).
--
-- At 15 now:
-- - A full apply reads its head and snapshot in one statement before the deferred triggers,
--   checks the merge against that snapshot as contracts 8 to 14 do, and replies with it.
--   Its cursor is its own seq only when nothing else committed in between and every row the
--   seq carries projects as in that snapshot; otherwise it is the head that statement read,
--   which the snapshot already includes, so the device rereads the seq's rows as changes.
-- - A delta apply whose rows after the deferred triggers differ from the merge refuses with
--   the force-full hint, so the round runs full.
-- Contracts 8 to 14 are unchanged.
-- account-sync-projection: unchanged (only apply_account_sync_plan's check and reply order change; nothing projects differently)
begin;

set local lock_timeout = '5s';

do $apply$
declare
  definition text := pg_get_functiondef('cadence_private.apply_account_sync_plan(jsonb)'::regprocedure);
  patches text[][] := array[
    -- Delta: rows a deferred trigger changed after the merge are a full round, not a refusal
    -- the device would retry unchanged.
    array[$old$      current_snapshot := cadence_private.project_account_sync_snapshot(cadence_private.account_sync_working_snapshot(v_working), v_contract);
      result_cursor := head_seq;
$old$, $new$      current_snapshot := cadence_private.project_account_sync_snapshot(cadence_private.account_sync_working_snapshot(v_working), v_contract);
      if current_snapshot ->> 'fingerprint' <> sync_payload #>> '{plan,mergedFingerprint}' then
        -- A deferred trigger wrote a working row the merge does not hold.
        raise exception 'The hosted account changed during synchronization.' using errcode = 'P0001', hint = 'account_sync_force_full';
      end if;
      result_cursor := head_seq;
$new$],
    -- Full at 15: the snapshot and head before the deferred triggers, then the cursor.
    array[$old$    if jsonb_array_length(sync_payload #> '{plan,writes}') > 0 then
      set constraints all immediate;
      select head.epoch, head.seq, projected.snapshot into head_epoch, head_seq, current_snapshot
      from (select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), v_contract) as snapshot) projected
      left join cadence_private.account_sync_heads head on head.user_id = current_user_id;
    end if;
$old$, $new$    if jsonb_array_length(sync_payload #> '{plan,writes}') > 0 then
      select head.epoch, head.seq, projected.snapshot into head_epoch, head_seq, current_snapshot
      from (select cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), v_contract) as snapshot) projected
      left join cadence_private.account_sync_heads head on head.user_id = current_user_id;
      set constraints all immediate;
      select head.seq, head.last_xact is not distinct from pg_current_xact_id() into result_cursor, took_seq
      from cadence_private.account_sync_heads head where head.user_id = current_user_id;
      if took_seq and result_cursor = head_seq + 1 then
        select coalesce(jsonb_agg(jsonb_build_array(change.kind, change.entity_id)), '[]'::jsonb) into touched_keys
        from cadence_private.account_sync_changes change
        where change.user_id = current_user_id and change.seq = result_cursor;
        if not exists (
          select 1
          from jsonb_array_elements(touched_keys) touched
          left join (
            select entity ->> 'kind' as kind, entity ->> 'id' as id, entity -> 'value' as value
            from jsonb_array_elements(current_snapshot -> 'entities') entity
          ) replied on replied.kind = touched ->> 0 and replied.id = touched ->> 1
          left join (
            select entity ->> 'kind' as kind, entity ->> 'id' as id, entity -> 'value' as value
            from jsonb_array_elements(cadence_private.project_account_sync_snapshot(
              cadence_private.account_sync_working_snapshot(touched_keys), v_contract) -> 'entities') entity
          ) committed on committed.kind = touched ->> 0 and committed.id = touched ->> 1
          where replied.value is distinct from committed.value
        ) then
          head_seq := result_cursor;
        end if;
        touched_keys := '[]'::jsonb;
      end if;
      -- A full receipt stores no cursor.
      result_cursor := null;
    end if;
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
