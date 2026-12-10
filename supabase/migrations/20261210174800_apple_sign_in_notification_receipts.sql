-- Ticket 404 (L-025): a verified Sign in with Apple notification (`consent-revoked` or
-- `account-delete`) forgets the Apple refresh tokens kept for that Apple identity, on
-- every account that holds one, and acts once per notification. Receipts hold only a
-- digest of the notification's `jti`, the event type and the time: no Apple subject,
-- no email. The endpoint refuses notifications older than an hour, so a receipt older
-- than a day can go. A replayed `consent-revoked` that arrives after the person signed
-- in with Apple again finds its receipt and leaves the new token alone. Both functions
-- are executable by service_role only, as the other Apple token functions are.
begin;

create table cadence_calendar_private.apple_notification_receipts (
  jti_digest text primary key check (jti_digest ~ '^[a-f0-9]{64}$'),
  event_type text not null check (event_type in ('consent-revoked', 'account-delete')),
  received_at timestamptz not null default now()
);
create index apple_notification_receipts_received_at_idx
  on cadence_calendar_private.apple_notification_receipts (received_at);
alter table cadence_calendar_private.apple_notification_receipts enable row level security;
revoke all on cadence_calendar_private.apple_notification_receipts from public, anon, authenticated;

-- Deletes the kept tokens of one Apple subject digest across accounts and returns how
-- many went. Anything but a 64-character lowercase hex digest removes nothing.
create function public.apple_sign_in_forget_subject_tokens(apple_subject_digest text)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  removed integer;
begin
  if apple_subject_digest is null or apple_subject_digest !~ '^[a-f0-9]{64}$' then
    return 0;
  end if;
  delete from cadence_calendar_private.apple_sign_in_tokens t
    where t.subject_digest = apple_subject_digest;
  get diagnostics removed = row_count;
  return removed;
end $$;

-- Records the receipt and forgets the tokens in one transaction. A `jti` seen before
-- answers `replayed = true` and forgets nothing. Concurrent deliveries of one `jti`
-- serialize on the primary key, so only one of them forgets.
create function public.apple_sign_in_receive_notification(
  notification_jti_digest text,
  notification_type text,
  apple_subject_digest text
)
returns table (replayed boolean, forgotten_count integer)
language plpgsql security definer set search_path = '' as $$
declare
  inserted integer;
begin
  if notification_jti_digest is null or notification_jti_digest !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_notification_receipt';
  end if;
  if notification_type is null or notification_type not in ('consent-revoked', 'account-delete') then
    raise exception 'invalid_notification_receipt';
  end if;
  -- A malformed subject is refused before the receipt is written: a recorded receipt
  -- that forgot nothing would answer the retry as a replay.
  if apple_subject_digest is null or apple_subject_digest !~ '^[a-f0-9]{64}$' then
    raise exception 'invalid_notification_receipt';
  end if;

  delete from cadence_calendar_private.apple_notification_receipts r
    where r.received_at < now() - interval '1 day';

  insert into cadence_calendar_private.apple_notification_receipts (jti_digest, event_type)
    values (notification_jti_digest, notification_type)
    on conflict (jti_digest) do nothing;
  get diagnostics inserted = row_count;
  if inserted = 0 then
    return query select true, 0;
    return;
  end if;

  return query select false, public.apple_sign_in_forget_subject_tokens(apple_subject_digest);
end $$;

revoke all on function public.apple_sign_in_forget_subject_tokens(text) from public, anon, authenticated;
revoke all on function public.apple_sign_in_receive_notification(text, text, text) from public, anon, authenticated;
grant execute on function public.apple_sign_in_forget_subject_tokens(text) to service_role;
grant execute on function public.apple_sign_in_receive_notification(text, text, text) to service_role;

commit;
