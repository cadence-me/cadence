-- Local-only: npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/ticket-404-apple-notification-receipts.sql
-- Ticket 404: a verified Sign in with Apple notification forgets the kept Apple tokens
-- of one subject digest on every account, once per notification `jti`. Anonymous and
-- signed-in callers can neither run the functions nor read the tables. Everything
-- rolls back.
\set ON_ERROR_STOP on

begin;

insert into auth.users (id, aud, role, email, raw_app_meta_data, raw_user_meta_data)
select ('40400000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
  'authenticated', 'authenticated', 'ticket-404-' || i || '@example.test',
  '{"provider":"apple","providers":["apple"]}'::jsonb, '{}'::jsonb
from generate_series(1, 3) i;

-- Accounts 1 and 2 hold a token for subject A; account 2 also holds one for subject B;
-- account 3 holds one for subject B only.
insert into cadence_calendar_private.apple_sign_in_tokens (user_id, subject_digest, sealed_refresh_token)
values
  ('40400000-0000-4000-8000-000000000001', repeat('a', 64), 'sealed-1a'),
  ('40400000-0000-4000-8000-000000000002', repeat('a', 64), 'sealed-2a'),
  ('40400000-0000-4000-8000-000000000002', repeat('b', 64), 'sealed-2b'),
  ('40400000-0000-4000-8000-000000000003', repeat('b', 64), 'sealed-3b');

-- A receipt older than a day, to be pruned by the next notification.
insert into cadence_calendar_private.apple_notification_receipts (jti_digest, event_type, received_at)
values (repeat('9', 64), 'account-delete', now() - interval '25 hours');

set local role service_role;
do $$
declare
  malformed text;
  removed integer;
  outcome record;
begin
  foreach malformed in array array[repeat('A', 64), repeat('a', 63), repeat('a', 65), 'not-hex', '', repeat('g', 64), repeat('a', 64) || ' ']
  loop
    removed := public.apple_sign_in_forget_subject_tokens(malformed);
    if removed <> 0 then
      raise exception 'A malformed digest removed % rows.', removed;
    end if;
  end loop;
  if public.apple_sign_in_forget_subject_tokens(null) <> 0 then
    raise exception 'A null digest removed rows.';
  end if;

  -- A malformed or missing subject digest is refused before any receipt is written, so
  -- the same notification can still act when it arrives with a valid subject.
  foreach malformed in array array['not-hex', repeat('A', 64), '']
  loop
    begin
      perform public.apple_sign_in_receive_notification(repeat('5', 64), 'account-delete', malformed);
      raise exception 'A malformed subject digest was accepted.';
    exception when raise_exception then
      if sqlerrm <> 'invalid_notification_receipt' then raise; end if;
    end;
  end loop;
  begin
    perform public.apple_sign_in_receive_notification(repeat('5', 64), 'account-delete', null);
    raise exception 'A null subject digest was accepted.';
  exception when raise_exception then
    if sqlerrm <> 'invalid_notification_receipt' then raise; end if;
  end;

  -- First delivery of a consent-revoked for subject A removes exactly its two rows.
  select * into outcome from public.apple_sign_in_receive_notification(repeat('1', 64), 'consent-revoked', repeat('a', 64));
  if outcome.replayed or outcome.forgotten_count <> 2 then
    raise exception 'First delivery did not forget exactly two rows: %.', outcome;
  end if;
end $$;
reset role;

do $$
begin
  if exists (select 1 from cadence_calendar_private.apple_sign_in_tokens where subject_digest = repeat('a', 64)) then
    raise exception 'A token for subject A survived.';
  end if;
  if (select count(*) from cadence_calendar_private.apple_sign_in_tokens
      where user_id::text like '40400000-%' and subject_digest = repeat('b', 64)) <> 2 then
    raise exception 'Tokens for subject B changed.';
  end if;
  if exists (select 1 from cadence_calendar_private.apple_notification_receipts where jti_digest = repeat('9', 64)) then
    raise exception 'A receipt older than a day was not pruned.';
  end if;
  if exists (select 1 from cadence_calendar_private.apple_notification_receipts where jti_digest = repeat('5', 64)) then
    raise exception 'A refused subject digest recorded a receipt.';
  end if;
  if (select event_type from cadence_calendar_private.apple_notification_receipts where jti_digest = repeat('1', 64)) <> 'consent-revoked' then
    raise exception 'The receipt was not recorded.';
  end if;
end $$;

-- The person signs in with Apple again: a new token is kept for subject A.
insert into cadence_calendar_private.apple_sign_in_tokens (user_id, subject_digest, sealed_refresh_token)
values ('40400000-0000-4000-8000-000000000001', repeat('a', 64), 'sealed-1a-new');

set local role service_role;
do $$
declare
  outcome record;
begin
  -- A replay of the same jti forgets nothing, even though a new token is kept.
  select * into outcome from public.apple_sign_in_receive_notification(repeat('1', 64), 'consent-revoked', repeat('a', 64));
  if not outcome.replayed or outcome.forgotten_count <> 0 then
    raise exception 'A replayed notification acted: %.', outcome;
  end if;

  -- A malformed jti digest or an event that does not forget is refused.
  begin
    perform public.apple_sign_in_receive_notification('not-hex', 'account-delete', repeat('b', 64));
    raise exception 'A malformed jti digest was accepted.';
  exception when raise_exception then
    if sqlerrm <> 'invalid_notification_receipt' then raise; end if;
  end;
  begin
    perform public.apple_sign_in_receive_notification(repeat('2', 64), 'email-disabled', repeat('b', 64));
    raise exception 'An email event was accepted.';
  exception when raise_exception then
    if sqlerrm <> 'invalid_notification_receipt' then raise; end if;
  end;
end $$;
reset role;

do $$
begin
  if (select sealed_refresh_token from cadence_calendar_private.apple_sign_in_tokens
      where user_id = '40400000-0000-4000-8000-000000000001' and subject_digest = repeat('a', 64)) is distinct from 'sealed-1a-new' then
    raise exception 'The replay forgot the newly kept token.';
  end if;
  if (select count(*) from cadence_calendar_private.apple_sign_in_tokens
      where user_id::text like '40400000-%' and subject_digest = repeat('b', 64)) <> 2 then
    raise exception 'A refused call forgot tokens.';
  end if;
  if exists (select 1 from cadence_calendar_private.apple_notification_receipts where jti_digest = repeat('2', 64)) then
    raise exception 'A refused call recorded a receipt.';
  end if;
end $$;

-- Anonymous and signed-in callers can run neither function nor read either table.
create function pg_temp.expect_denied(statement text)
returns void language plpgsql as $$
begin
  begin
    execute statement;
  exception when insufficient_privilege then
    return;
  end;
  raise exception 'Expected permission denied for: %', statement;
end $$;
grant execute on function pg_temp.expect_denied(text) to anon, authenticated;

set local role anon;
select pg_temp.expect_denied($$select public.apple_sign_in_forget_subject_tokens(repeat('b', 64))$$);
select pg_temp.expect_denied($$select * from public.apple_sign_in_receive_notification(repeat('3', 64), 'account-delete', repeat('b', 64))$$);
select pg_temp.expect_denied($$select * from cadence_calendar_private.apple_notification_receipts$$);
select pg_temp.expect_denied($$select * from cadence_calendar_private.apple_sign_in_tokens$$);
reset role;

set local role authenticated;
set local request.jwt.claims = '{"sub":"40400000-0000-4000-8000-000000000003","role":"authenticated"}';
select pg_temp.expect_denied($$select public.apple_sign_in_forget_subject_tokens(repeat('b', 64))$$);
select pg_temp.expect_denied($$select * from public.apple_sign_in_receive_notification(repeat('3', 64), 'account-delete', repeat('b', 64))$$);
select pg_temp.expect_denied($$select * from cadence_calendar_private.apple_notification_receipts$$);
select pg_temp.expect_denied($$delete from cadence_calendar_private.apple_notification_receipts$$);
reset role;

do $$
begin
  if (select count(*) from cadence_calendar_private.apple_sign_in_tokens
      where user_id::text like '40400000-%' and subject_digest = repeat('b', 64)) <> 2 then
    raise exception 'A denied caller forgot tokens.';
  end if;
  if has_function_privilege('anon', 'public.apple_sign_in_forget_subject_tokens(text)', 'execute')
    or has_function_privilege('authenticated', 'public.apple_sign_in_forget_subject_tokens(text)', 'execute')
    or has_function_privilege('anon', 'public.apple_sign_in_receive_notification(text, text, text)', 'execute')
    or has_function_privilege('authenticated', 'public.apple_sign_in_receive_notification(text, text, text)', 'execute')
    or has_table_privilege('authenticated', 'cadence_calendar_private.apple_notification_receipts', 'select')
    or has_table_privilege('anon', 'cadence_calendar_private.apple_notification_receipts', 'select') then
    raise exception 'An app role holds a privilege it must not.';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'cadence_calendar_private.apple_notification_receipts'::regclass) then
    raise exception 'Row level security is off on the receipts table.';
  end if;
end $$;

rollback;
