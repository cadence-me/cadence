-- Ticket 410 (D40), Migration A: the hosted account sync change index
-- (docs/plans/2026-12-10-incremental-delta-sync.md, §2.1, §2.3, §2.4).
--
-- Every write to a synced table records the snapshot key it touched, so a device can later
-- read only what changed since its last sync. Statement triggers on the 26 synced tables
-- stage the keys of each statement per transaction; a deferred constraint trigger assigns
-- the account's next sequence number once per transaction, at the transaction's last
-- deferred event, after all of its row work, and writes one change row per key. Heads are
-- locked only there, in user_id order, so writers serialize at commit and commit order is
-- sequence order. No writer changes: web, MCP, imports, restore, crons and
-- apply_account_sync_plan all write through ordinary SQL.
--
-- Rows existing before this migration have no change row. A device reads them through a
-- full round, which also gives it its first cursor (Migration B), so nothing is backfilled
-- apart from one head per profile.
--
-- account_sync_snapshot() is refactored onto cadence_private.account_sync_project_rows, which
-- the delta read (Migration B) reuses, so the full and the delta path project with one code.
-- account-sync-projection: unchanged (account_sync_snapshot() returns byte-identical output; its per-kind row projections move verbatim into account_sync_project_rows)
--
-- Maintenance that bypasses triggers (session_replication_role = replica), a restore from
-- a backup or point-in-time recovery, and a migration that changes projected output without
-- a data write must end with cadence_private.account_sync_force_resync_all() (or the per-user
-- variant): docs/SUPABASE_WORKFLOW.md.
begin;

-- Creating 80 triggers takes SHARE ROW EXCLUSIVE on each synced table; never queue behind a
-- long transaction for longer than this.
set local lock_timeout = '5s';

-- Heads: one per profile. epoch changes on a forced resync; seq is the account's last
-- committed change; last_xact is the transaction that took seq; floor is the lowest cursor
-- a delta read still serves (raised by the tombstone purge and by a forced resync).
create table cadence_private.account_sync_heads (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  epoch uuid not null default gen_random_uuid(),
  seq bigint not null default 0 check (seq >= 0),
  last_xact xid8,
  floor bigint not null default 0 check (floor >= 0 and floor <= seq)
);

-- One row per key with the latest change. kind and entity_id are the snapshot's own text
-- values ('profile'/'profile' for the profile from both of its tables).
create table cadence_private.account_sync_changes (
  user_id uuid not null references cadence_private.account_sync_heads(user_id) on delete cascade,
  kind text not null check (kind ~ '^[a-z_]+$'),
  entity_id text not null check (entity_id <> ''),
  seq bigint not null check (seq > 0),
  deleted boolean not null,
  changed_at timestamptz not null default now(),
  primary key (user_id, kind, entity_id)
);
create index account_sync_changes_user_seq on cadence_private.account_sync_changes (user_id, seq);
create index account_sync_changes_purge on cadence_private.account_sync_changes (changed_at) where deleted;

-- Per-transaction staging. UNLOGGED: it only ever holds rows of transactions in flight
-- (the commit-time step deletes them; a rolled-back transaction's rows are never visible).
create unlogged table cadence_private.account_sync_pending (
  xact xid8 primary key,
  gen integer not null
);
create unlogged table cadence_private.account_sync_staged_keys (
  xact xid8 not null,
  user_id uuid not null,
  kind text not null,
  entity_id text not null,
  deleted boolean not null,
  primary key (xact, user_id, kind, entity_id)
);

-- No profile may commit between the backfill and the head trigger on profiles (created below):
-- it would never get a head. This blocks signups until the migration commits; CREATE TRIGGER
-- on profiles takes the same lock anyway.
lock table public.profiles in share row exclusive mode;
insert into cadence_private.account_sync_heads (user_id)
select id from public.profiles
on conflict (user_id) do nothing;

alter table cadence_private.account_sync_heads enable row level security;
alter table cadence_private.account_sync_changes enable row level security;
alter table cadence_private.account_sync_pending enable row level security;
alter table cadence_private.account_sync_staged_keys enable row level security;

create policy account_sync_heads_select_own on cadence_private.account_sync_heads
  for select to authenticated using (user_id = (select auth.uid()));
create policy account_sync_changes_select_own on cadence_private.account_sync_changes
  for select to authenticated using (user_id = (select auth.uid()));

revoke all on table cadence_private.account_sync_heads, cadence_private.account_sync_changes,
  cadence_private.account_sync_pending, cadence_private.account_sync_staged_keys
  from public, anon, authenticated, service_role;
grant select on table cadence_private.account_sync_heads, cadence_private.account_sync_changes to authenticated;

-- The table behind each synced kind (the contract's `table`; the profile has two).
create function cadence_private.account_sync_kind_table(p_kind text)
returns text
language sql
immutable
set search_path = ''
as $$
  select case p_kind
    when 'category' then 'categories'
    when 'behavior' then 'behaviors'
    when 'schedule' then 'behavior_schedules'
    when 'schedule_slot' then 'behavior_schedule_slots'
    when 'definition_event' then 'behavior_definition_events'
    when 'configuration_event' then 'behavior_configuration_events'
    when 'occurrence' then 'occurrences'
    when 'status_event' then 'occurrence_status_events'
    when 'time_session' then 'occurrence_time_sessions'
    when 'import_run' then 'behaviorlog_import_runs'
    when 'mapping' then 'behaviorlog_import_record_mappings'
    when 'imported_note' then 'imported_notes'
    when 'imported_intervention' then 'imported_interventions'
    when 'reminder_delivery' then 'reminder_deliveries'
    when 'note_shortcut_state' then 'note_shortcut_states'
    when 'place_label_settings' then 'place_label_settings'
    when 'place_marker' then 'place_markers'
    when 'completion_place_label' then 'completion_place_labels'
    when 'where_suggestion_dismissal' then 'where_suggestion_dismissals'
    when 'day_note' then 'day_notes'
    when 'period' then 'periods'
    when 'behavior_source_link' then 'behavior_source_links'
    when 'occurrence_source_match' then 'occurrence_source_matches'
    when 'occurrence_move' then 'occurrence_moves'
  end
$$;

-- Canonical lower-case UUID texts of a key list, as uuid[]; anything else is dropped (no row
-- can carry it), so a malformed key never raises in a keyed read.
create function cadence_private.account_sync_uuid_ids(p_ids text[])
returns uuid[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(array_agg(item::uuid), array[]::uuid[])
  from unnest(p_ids) item
  where item ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
$$;

-- The snapshot's row projection of one kind, for the caller's own rows: every row when
-- p_ids is null, otherwise the rows with those ids. The per-kind expressions are exactly
-- the ones account_sync_snapshot() used before this migration.
create function cadence_private.account_sync_project_rows(p_kind text, p_ids text[])
returns table (kind text, id text, value jsonb)
language plpgsql
stable
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  uuids uuid[] := case when p_ids is null then null else cadence_private.account_sync_uuid_ids(p_ids) end;
begin
  if current_user_id is null then
    raise exception 'Authentication required.' using errcode = '42501';
  end if;
  case p_kind
  when 'profile' then
    return query select 'profile'::text, 'profile'::text, cadence_private.normalize_account_sync_row(jsonb_build_object(
      'timezone', p.timezone,
      'travel_enabled', settings.enabled,
      'base_location_text', settings.base_location_text,
      'travel_mode', settings.mode,
      'navigation_preference', settings.navigation_preference,
      'routing_consent_at', settings.routing_consent_at,
      'onboarding_completed_at', settings.onboarding_completed_at,
      'updated_at', settings.updated_at,
      'travel_preparation_minutes', settings.preparation_minutes,
      'travel_arrival_buffer_minutes', settings.arrival_buffer_minutes,
      'travel_place_modes', settings.place_modes,
      'travel_leave_feedback', settings.leave_feedback,
      'travel_habits_updated_at', settings.habits_updated_at
    ))
    from public.profiles p
    join public.travel_settings settings on settings.user_id = p.id
    where p.id = current_user_id and (p_ids is null or 'profile' = any(p_ids));
  when 'category' then
    return query select 'category'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.categories r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'behavior' then
    return query select 'behavior'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.behaviors r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'schedule' then
    return query select 'schedule'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.behavior_schedules r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'schedule_slot' then
    return query select 'schedule_slot'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.behavior_schedule_slots r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'definition_event' then
    return query select 'definition_event'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.behavior_definition_events r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'configuration_event' then
    return query select 'configuration_event'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.behavior_configuration_events r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'occurrence' then
    return query select 'occurrence'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - array['user_id', 'effective_start_at', 'effective_end_at']) from public.occurrences r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'occurrence_move' then
    return query select 'occurrence_move'::text, r.id::text, cadence_private.normalize_account_sync_row(
      to_jsonb(r) - array['user_id', 'client_ref', 'idempotency_key', 'request_hash', 'proposal_id']) from public.occurrence_moves r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'status_event' then
    return query select 'status_event'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.occurrence_status_events r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'time_session' then
    return query select 'time_session'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.occurrence_time_sessions r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'import_run' then
    return query select 'import_run'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.behaviorlog_import_runs r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'mapping' then
    return query select 'mapping'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.behaviorlog_import_record_mappings r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'imported_note' then
    return query select 'imported_note'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.imported_notes r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'imported_intervention' then
    return query select 'imported_intervention'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.imported_interventions r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'reminder_delivery' then
    return query select 'reminder_delivery'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.reminder_deliveries r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'note_shortcut_state' then
    return query select 'note_shortcut_state'::text, r.id, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.note_shortcut_states r where r.user_id = current_user_id and (p_ids is null or r.id = any(p_ids));
  when 'place_label_settings' then
    return query select 'place_label_settings'::text, r.id, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.place_label_settings r where r.user_id = current_user_id and (p_ids is null or r.id = any(p_ids));
  when 'place_marker' then
    return query select 'place_marker'::text, r.id, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.place_markers r where r.user_id = current_user_id and (p_ids is null or r.id = any(p_ids));
  when 'completion_place_label' then
    return query select 'completion_place_label'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.completion_place_labels r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'where_suggestion_dismissal' then
    return query select 'where_suggestion_dismissal'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.where_suggestion_dismissals r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'day_note' then
    return query select 'day_note'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.day_notes r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'period' then
    return query select 'period'::text, r.id::text, cadence_private.normalize_account_sync_row(to_jsonb(r) - 'user_id') from public.periods r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'behavior_source_link' then
    return query select 'behavior_source_link'::text, r.id::text, cadence_private.normalize_account_sync_row(
      to_jsonb(r) - array['user_id', 'selector_keys', 'account_digest']) from public.behavior_source_links r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  when 'occurrence_source_match' then
    return query select 'occurrence_source_match'::text, r.id::text, cadence_private.normalize_account_sync_row(
      to_jsonb(r) - array['user_id', 'link_id', 'activity_ref', 'activity_revision', 'scheduled_start_at', 'scheduled_end_at',
        'applied_event_id', 'reverted_event_id']) from public.occurrence_source_matches r where r.user_id = current_user_id and (uuids is null or r.id = any(uuids));
  else
    raise exception 'The account synchronization kind is invalid.' using errcode = '22023';
  end case;
end;
$$;

revoke all on function cadence_private.account_sync_kind_table(text) from public, anon, service_role;
revoke all on function cadence_private.account_sync_uuid_ids(text[]) from public, anon, service_role;
revoke all on function cadence_private.account_sync_project_rows(text, text[]) from public, anon, service_role;
grant execute on function cadence_private.account_sync_kind_table(text) to authenticated;
grant execute on function cadence_private.account_sync_uuid_ids(text[]) to authenticated;
grant execute on function cadence_private.account_sync_project_rows(text, text[]) to authenticated;

-- account_sync_snapshot() now reads every kind through account_sync_project_rows.
do $snapshot$
declare
  definition text := pg_get_functiondef('cadence_private.account_sync_snapshot()'::regprocedure);
  start_marker text := $old$  with owned_entities(kind, id, value) as (
$old$;
  end_marker text := $old$  )
  select coalesce(
    jsonb_agg(
      jsonb_build_object('kind', kind, 'id', id, 'value', value)$old$;
  start_at integer;
  end_at integer;
begin
  if cardinality(string_to_array(definition, start_marker)) <> 2
    or cardinality(string_to_array(definition, end_marker)) <> 2 then
    raise exception 'Unexpected cadence_private.account_sync_snapshot definition';
  end if;
  start_at := position(start_marker in definition);
  end_at := position(end_marker in definition);
  if end_at <= start_at then
    raise exception 'Unexpected cadence_private.account_sync_snapshot definition order';
  end if;
  execute overlay(definition placing $new$  with owned_entities(kind, id, value) as (
    select projected.kind, projected.id, projected.value
    from unnest(array[
      'profile', 'category', 'behavior', 'schedule', 'schedule_slot', 'definition_event', 'configuration_event',
      'occurrence', 'occurrence_move', 'status_event', 'time_session', 'import_run', 'mapping', 'imported_note',
      'imported_intervention', 'reminder_delivery', 'note_shortcut_state', 'place_label_settings', 'place_marker',
      'completion_place_label', 'where_suggestion_dismissal', 'day_note', 'period', 'behavior_source_link',
      'occurrence_source_match'
    ]) listed(kind)
    cross join lateral cadence_private.account_sync_project_rows(listed.kind, null) projected
$new$ from start_at for end_at - start_at);
end $snapshot$;

-- The lowest contract that reads deltas (Migration B serves read_account_sync_changes from it).
create function cadence_private.account_sync_min_delta_contract()
returns integer
language sql
immutable
set search_path = ''
as $$ select 15 $$;

-- Cross-row visibility (§2.1): a contract row rule that hides a row of dependent_kind
-- depending on rows of controlling_kind. A staged change to a controlling kind stages every
-- row of the account's dependent kinds, but only for rules that hide something from a delta
-- reader (contract above account_sync_min_delta_contract()); none does today. A rule whose
-- decision reads only the row itself is registered row-local, with controlling_kind null.
-- A SQL smoke fails when a rule of account_sync_contract_row_rules has no row here.
create table cadence_private.account_sync_rule_controls (
  rule text not null check (rule ~ '^[a-z_]+$'),
  controlling_kind text check (controlling_kind ~ '^[a-z_]+$'),
  dependent_kind text not null check (dependent_kind ~ '^[a-z_]+$')
);
create unique index account_sync_rule_controls_key
  on cadence_private.account_sync_rule_controls (rule, coalesce(controlling_kind, ''), dependent_kind);
insert into cadence_private.account_sync_rule_controls (rule, controlling_kind, dependent_kind) values
  -- 20261126260000: an older reader sees an alongside-only revision folded into the closest
  -- earlier visible event, and pointers at it re-pointed.
  ('alongside_history', 'configuration_event', 'configuration_event'),
  ('alongside_history', 'configuration_event', 'behavior'),
  ('alongside_history', 'configuration_event', 'occurrence'),
  -- 20261126250000: a guess dismissal is hidden while Completion places is off.
  ('guess_dismissal_without_labels', 'place_label_settings', 'where_suggestion_dismissal'),
  -- 20261210180833: hides nothing; a contract-13 reader is below the writer floor.
  ('branched_history', null, 'status_event');
alter table cadence_private.account_sync_rule_controls enable row level security;
create policy account_sync_rule_controls_select on cadence_private.account_sync_rule_controls
  for select to authenticated using (true);
revoke all on table cadence_private.account_sync_rule_controls from public, anon, authenticated, service_role;
grant select on table cadence_private.account_sync_rule_controls to authenticated;

-- Every key of one kind for one account, for the rule-control expansion (trigger only).
create function cadence_private.account_sync_user_kind_ids(p_user_id uuid, p_kind text)
returns setof text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_kind = 'profile' then
    return query select 'profile'::text from public.profiles where id = p_user_id;
  elsif cadence_private.account_sync_kind_table(p_kind) is not null then
    return query execute format('select id::text from public.%I where user_id = $1', cadence_private.account_sync_kind_table(p_kind))
      using p_user_id;
  end if;
end;
$$;

-- Statement time: stage the statement's keys for this transaction, then bump the pending
-- row, which queues one deferred commit-time event. Arguments: kind, owner column, key
-- column ('' for the profile, whose key is 'profile'), and the columns no contract
-- projects (`noise`, a text[] literal) that an update may change without staging its key.
create function cadence_private.account_sync_stage_keys()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_kind text := tg_argv[0];
  v_owner text := tg_argv[1];
  v_key text := case when tg_argv[2] = '' then '''profile''' else format('r.%I::text', tg_argv[2]) end;
  v_noise text[] := coalesce(tg_argv[3], '{}')::text[];
  staged bigint;
begin
  if tg_op = 'INSERT' or tg_op = 'DELETE' then
    execute format($q$
      insert into cadence_private.account_sync_staged_keys as staged (xact, user_id, kind, entity_id, deleted)
      select distinct pg_current_xact_id(), r.%1$I, %2$L, %3$s, %4$L::boolean
      from %5$s r
      join cadence_private.account_sync_heads head on head.user_id = r.%1$I
      on conflict (xact, user_id, kind, entity_id) do update set deleted = excluded.deleted
    $q$, v_owner, v_kind, v_key, tg_op = 'DELETE', case when tg_op = 'INSERT' then 'new_rows' else 'old_rows' end);
  else
    execute format($q$
      with before_rows as (
        select r.%1$I as user_id, %3$s as entity_id, to_jsonb(r) - $1 as value from old_rows r
      ), after_rows as (
        select r.%1$I as user_id, %3$s as entity_id, to_jsonb(r) - $1 as value from new_rows r
      ), changed as (
        select coalesce(after_rows.user_id, before_rows.user_id) as user_id,
          coalesce(after_rows.entity_id, before_rows.entity_id) as entity_id,
          bool_and(after_rows.user_id is null) as deleted
        from before_rows
        full join after_rows on after_rows.user_id = before_rows.user_id and after_rows.entity_id = before_rows.entity_id
        where before_rows.value is distinct from after_rows.value
        group by 1, 2
      )
      insert into cadence_private.account_sync_staged_keys as staged (xact, user_id, kind, entity_id, deleted)
      select pg_current_xact_id(), changed.user_id, %2$L, changed.entity_id, changed.deleted
      from changed
      join cadence_private.account_sync_heads head on head.user_id = changed.user_id
      on conflict (xact, user_id, kind, entity_id) do update set deleted = excluded.deleted
    $q$, v_owner, v_kind, v_key) using v_noise;
  end if;
  get diagnostics staged = row_count;
  if staged > 0 then
    insert into cadence_private.account_sync_pending as pending (xact, gen)
    values (pg_current_xact_id(), 1)
    on conflict (xact) do update set gen = pending.gen + 1;
  end if;
  return null;
end;
$$;

-- Commit time: runs at the transaction's last queued event (a later event carries a higher
-- gen), so after every product deferred trigger a synced statement queued. Locks the heads of
-- every staged user in user_id order, takes one seq per transaction per user, writes the
-- change rows of the users whose head it locked, and clears the transaction's staging. A
-- deferred trigger that writes a synced row afterwards stages again and reuses the seq.
create function cadence_private.account_sync_assign_seq()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_xact xid8 := new.xact;
  current_gen integer;
  staged_users uuid[];
begin
  select pending.gen into current_gen from cadence_private.account_sync_pending pending where pending.xact = v_xact;
  if current_gen is null or current_gen <> new.gen then
    return null;
  end if;

  -- Rows whose visibility depends on a staged controlling row (rules that hide something
  -- from a delta reader only).
  insert into cadence_private.account_sync_staged_keys (xact, user_id, kind, entity_id, deleted)
  select v_xact, controlled.user_id, controlled.dependent_kind, ids.entity_id, false
  from (
    select distinct staged.user_id, control.dependent_kind
    from cadence_private.account_sync_staged_keys staged
    join cadence_private.account_sync_rule_controls control on control.controlling_kind = staged.kind
    where staged.xact = v_xact
      and exists (
        select 1 from cadence_private.account_sync_contract_row_rules row_rule
        where row_rule.rule = control.rule and row_rule.contract > cadence_private.account_sync_min_delta_contract()
      )
  ) controlled
  cross join lateral cadence_private.account_sync_user_kind_ids(controlled.user_id, controlled.dependent_kind) ids(entity_id)
  on conflict (xact, user_id, kind, entity_id) do nothing;

  select coalesce(array_agg(distinct staged.user_id), array[]::uuid[]) into staged_users
  from cadence_private.account_sync_staged_keys staged
  where staged.xact = v_xact;

  perform 1 from cadence_private.account_sync_heads head
  where head.user_id = any(staged_users)
  order by head.user_id
  for update;

  update cadence_private.account_sync_heads head
  set seq = case when head.last_xact = v_xact then head.seq else head.seq + 1 end,
    last_xact = v_xact
  where head.user_id = any(staged_users);

  insert into cadence_private.account_sync_changes as change (user_id, kind, entity_id, seq, deleted, changed_at)
  select staged.user_id, staged.kind, staged.entity_id, head.seq, staged.deleted, now()
  from cadence_private.account_sync_staged_keys staged
  join cadence_private.account_sync_heads head on head.user_id = staged.user_id
  where staged.xact = v_xact
  on conflict (user_id, kind, entity_id) do update
    set seq = excluded.seq, deleted = excluded.deleted, changed_at = excluded.changed_at;

  delete from cadence_private.account_sync_staged_keys staged where staged.xact = v_xact;
  delete from cadence_private.account_sync_pending pending where pending.xact = v_xact;
  return null;
end;
$$;

create constraint trigger account_sync_assign_seq
after insert or update on cadence_private.account_sync_pending
deferrable initially deferred
for each row execute function cadence_private.account_sync_assign_seq();

-- A new profile gets its head. The name sorts before profiles_create_default_travel_settings,
-- so the head exists when that trigger's travel_settings insert stages the profile key.
create function cadence_private.account_sync_create_head()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into cadence_private.account_sync_heads (user_id) values (new.id) on conflict (user_id) do nothing;
  return null;
end;
$$;

create trigger account_sync_create_head
after insert on public.profiles
for each row execute function cadence_private.account_sync_create_head();

-- The 26 synced tables: the 24 kind tables, plus profiles and travel_settings for the
-- profile. Three statement triggers each (transition tables allow one event per trigger).
do $triggers$
declare
  synced record;
begin
  for synced in
    select * from (values
      ('profiles', 'profile', 'id', '', '{email,display_name,created_at,updated_at}'),
      ('travel_settings', 'profile', 'user_id', '', '{created_at,preparation_changed_at}'),
      ('categories', 'category', 'user_id', 'id', '{}'),
      ('behaviors', 'behavior', 'user_id', 'id', '{}'),
      ('behavior_schedules', 'schedule', 'user_id', 'id', '{}'),
      ('behavior_schedule_slots', 'schedule_slot', 'user_id', 'id', '{}'),
      ('behavior_definition_events', 'definition_event', 'user_id', 'id', '{}'),
      ('behavior_configuration_events', 'configuration_event', 'user_id', 'id', '{}'),
      ('occurrences', 'occurrence', 'user_id', 'id', '{effective_start_at,effective_end_at}'),
      ('occurrence_status_events', 'status_event', 'user_id', 'id', '{}'),
      ('occurrence_time_sessions', 'time_session', 'user_id', 'id', '{}'),
      ('behaviorlog_import_runs', 'import_run', 'user_id', 'id', '{}'),
      ('behaviorlog_import_record_mappings', 'mapping', 'user_id', 'id', '{}'),
      ('imported_notes', 'imported_note', 'user_id', 'id', '{}'),
      ('imported_interventions', 'imported_intervention', 'user_id', 'id', '{}'),
      ('reminder_deliveries', 'reminder_delivery', 'user_id', 'id', '{}'),
      ('note_shortcut_states', 'note_shortcut_state', 'user_id', 'id', '{}'),
      ('place_label_settings', 'place_label_settings', 'user_id', 'id', '{}'),
      ('place_markers', 'place_marker', 'user_id', 'id', '{}'),
      ('completion_place_labels', 'completion_place_label', 'user_id', 'id', '{}'),
      ('where_suggestion_dismissals', 'where_suggestion_dismissal', 'user_id', 'id', '{}'),
      ('day_notes', 'day_note', 'user_id', 'id', '{}'),
      ('periods', 'period', 'user_id', 'id', '{}'),
      ('behavior_source_links', 'behavior_source_link', 'user_id', 'id', '{selector_keys,account_digest}'),
      ('occurrence_source_matches', 'occurrence_source_match', 'user_id', 'id',
        '{link_id,activity_ref,activity_revision,scheduled_start_at,scheduled_end_at,applied_event_id,reverted_event_id}'),
      ('occurrence_moves', 'occurrence_move', 'user_id', 'id', '{client_ref,idempotency_key,request_hash,proposal_id}')
    ) as listed(table_name, kind, owner_column, key_column, noise)
  loop
    execute format(
      'create trigger account_sync_stage_insert after insert on public.%I referencing new table as new_rows '
      'for each statement execute function cadence_private.account_sync_stage_keys(%L, %L, %L, %L)',
      synced.table_name, synced.kind, synced.owner_column, synced.key_column, synced.noise);
    execute format(
      'create trigger account_sync_stage_update after update on public.%I referencing old table as old_rows new table as new_rows '
      'for each statement execute function cadence_private.account_sync_stage_keys(%L, %L, %L, %L)',
      synced.table_name, synced.kind, synced.owner_column, synced.key_column, synced.noise);
    execute format(
      'create trigger account_sync_stage_delete after delete on public.%I referencing old table as old_rows '
      'for each statement execute function cadence_private.account_sync_stage_keys(%L, %L, %L, %L)',
      synced.table_name, synced.kind, synced.owner_column, synced.key_column, synced.noise);
  end loop;
end $triggers$;

-- A full round is needed by every device of the account (or of every account): maintenance
-- that bypassed the triggers, a database restore, or a projection change without a data
-- write. Each device's next delta read answers resync_required. Run these last in their
-- transaction, after every row write, and hold no other lock before them.
create function cadence_private.account_sync_force_resync(p_user_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update cadence_private.account_sync_heads
  set epoch = gen_random_uuid(), floor = seq
  where user_id = p_user_id
$$;

create function cadence_private.account_sync_force_resync_all()
returns void
language sql
security definer
set search_path = ''
as $$
  update cadence_private.account_sync_heads
  set epoch = gen_random_uuid(), floor = seq
$$;

-- Tombstone retention (§2.3): deletes change rows of deleted keys older than 90 days for at
-- most p_max_users accounts, in user_id order, and raises each account's floor to the
-- highest seq it purged, so a cursor below it reads resync_required. Heads are locked first,
-- in user_id order, as the commit-time step does. Returns the number of rows purged; the
-- daily maintenance route calls it until it returns 0.
create function public.purge_account_sync_tombstones(p_max_users integer default 100)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  cutoff timestamptz := now() - interval '90 days';
  victims uuid[];
  purged integer;
begin
  if p_max_users is null or p_max_users < 1 or p_max_users > 1000 then
    raise exception 'The purge batch size must be between 1 and 1000.' using errcode = '22023';
  end if;
  select coalesce(array_agg(user_id order by user_id), array[]::uuid[]) into victims
  from (
    select distinct change.user_id
    from cadence_private.account_sync_changes change
    where change.deleted and change.changed_at < cutoff
    order by change.user_id
    limit p_max_users
  ) candidates;
  if cardinality(victims) = 0 then
    return 0;
  end if;

  perform 1 from cadence_private.account_sync_heads head
  where head.user_id = any(victims)
  order by head.user_id
  for update;

  with removed as (
    delete from cadence_private.account_sync_changes change
    where change.user_id = any(victims) and change.deleted and change.changed_at < cutoff
    returning change.user_id, change.seq
  ), highest as (
    select user_id, max(seq) as seq, count(*) as removed_rows from removed group by user_id
  ), raised as (
    update cadence_private.account_sync_heads head
    set floor = greatest(head.floor, highest.seq)
    from highest
    where head.user_id = highest.user_id
    returning highest.removed_rows
  )
  select coalesce(sum(removed_rows), 0)::integer into purged from raised;
  return purged;
end;
$$;

revoke all on function cadence_private.account_sync_min_delta_contract() from public, anon, service_role;
grant execute on function cadence_private.account_sync_min_delta_contract() to authenticated;
revoke all on function cadence_private.account_sync_user_kind_ids(uuid, text) from public, anon, authenticated, service_role;
revoke all on function cadence_private.account_sync_stage_keys() from public, anon, authenticated, service_role;
revoke all on function cadence_private.account_sync_assign_seq() from public, anon, authenticated, service_role;
revoke all on function cadence_private.account_sync_create_head() from public, anon, authenticated, service_role;
revoke all on function cadence_private.account_sync_force_resync(uuid) from public, anon, authenticated, service_role;
revoke all on function cadence_private.account_sync_force_resync_all() from public, anon, authenticated, service_role;
revoke all on function public.purge_account_sync_tombstones(integer) from public, anon, authenticated, service_role;
grant execute on function public.purge_account_sync_tombstones(integer) to service_role;

commit;
