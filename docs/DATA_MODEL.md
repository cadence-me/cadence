# Data Model

Use Supabase Postgres for the web app. The SQL definitions and RLS requirements
below describe its current schema. Tickets 107–114 implement a separate local
SQLite desktop adapter under `docs/DESKTOP_BUILD.md`; desktop schema work must
preserve the current domain contracts and document its own migrations.

The web app may support many independent accounts. It is still single-player
per account: no shared workspaces, no collaboration records, and no social data
model are in scope.

All user-owned tables must include `user_id`.

Exception: `profiles` uses `id` as the authenticated user's id (`auth.users.id`) instead of a separate `user_id`; its RLS ownership rule is `id = auth.uid()`.

All user-owned tables must have Row Level Security policies.

Use migrations for all schema changes.

Schema operations are CLI-first. Use `docs/SUPABASE_WORKFLOW.md` for local stack, migration, hosted deployment, and local/hosted congruence rules. Do not change the hosted database directly outside git-tracked migrations.

After schema changes, regenerate TypeScript database types from Supabase CLI output and commit them with the migration.

## Travel locations and preferences (Ticket 162)

Ticket 160 establishes optional user-authored Behavior locations and saved base,
transport mode and supported navigation preference. Base absence affects only
the final return leg; known outbound and event-to-event legs remain usable for
recommendations, occupancy and collisions. Return time remains unknown without
a usable base. Do not make saved base a global routing or recommendation constraint.
Calendar event locations remain Calendar-owned source data. Journey corrections
are scoped to an instance/revision; they do not silently overwrite source locations.

Migration `20260922010000_add_travel_settings.sql` adds nullable
`behaviors.location_text` and one `travel_settings` row per profile. Both fields
store only user-authored text. A location is trimmed, contains no control
characters and has at most 500 characters. Removing a Behavior location or base
sets that value to null. Account deletion removes both through existing cascades.

Migration `20261019180000_add_behavior_where.sql` (Ticket 215) adds nullable
`behaviors.where_kind`: null means Not set, otherwise `anywhere`, `home` or
`place`. `behaviors_where_place_text_valid` requires `location_text` exactly when
`where_kind = 'place'`; the place text stays in `location_text`. The migration
sets `where_kind = 'place'` for every Behavior that had location text. It calls
no provider and does not change `updated_at`; place lookups wait for the next
travel refresh. Travel Settings calls `base_location_text` Home.

The migration ships before the web deployment, so the graph writers and
`insert_behavior_configuration_event` also accept the previous web build. A
payload without `where_kind` stores `place` when it has location text, clears
A place when the text is cleared, and otherwise keeps the stored Where. A plan
whose snapshots lack `where_kind` is compared with Where read the same way and
with `where_kind` removed from the expected changed fields. Stored events always
use the database snapshots. A pre-Where plan that would contradict a stored
Anywhere or Home is refused; a title-only edit keeps it.

`travel_settings` stores disabled-by-default routing state, optional base, mode,
supported navigation preference, explicit routing-consent time, onboarding time
and revision time. Enabling requires both a mode and consent. Disabling clears
consent. Calendar, device and model permissions remain separate and never imply
routing consent. Owner RLS permits authenticated select/update only; a profile
trigger owns row creation.

Account sync carries travel settings in its singleton profile entity and carries
Behavior locations in Behavior rows. Behavior locations participate in existing
configuration history. SQLite migration 0016 provides the same rows and checks.
Older saved baselines and BehaviorLog imports normalize missing location fields
to null and travel to disabled. Existing BehaviorLog formats remain unchanged.

Migration `20261024210000_travel_habits.sql` (Ticket 217) adds learned travel
habits to `travel_settings`. Every value comes from the user: an edit in Travel
Settings, a travel mode chosen for a place, or a leave-time answer.

- `preparation_minutes` (get-ready time, 0–60) and `arrival_buffer_minutes`
  (0–30). Null follows the versioned defaults in
  `packages/core/src/services/travel-habits.ts` (`travel-habit-defaults@1`:
  10 and 5 minutes).
- `place_modes`: at most 100 `{place_key, mode, chosen_at}` entries in ascending
  `place_key` order. `place_key` is the Ticket 216 place key: the unpadded
  base64url SHA-256 of the normalized place text, equal to the
  `travel_place_cache` text key. No place text is stored.
- `leave_feedback`: the newest 30 `{event_ref, local_date, answer, answered_at,
  rules_version}` answers, at most one per local date, in ascending date order.
  `event_ref` is the hex SHA-256 of `calendar:<event id>` or
  `behavior:<occurrence id>`. Answers hold no title, time or location.
- `habits_updated_at`: null until the first habit change. Habit writes compare
  this revision only, so they never conflict with a Settings save; Settings saves
  compare `updated_at` and leave the habit columns alone.
- `preparation_changed_at` (migration `20261106060000_travel_preparation_changed_at.sql`,
  Ticket 277): the database's own time of the last hosted change to
  `preparation_minutes`. A trigger sets it on every insert and update, so a client
  value is never kept. It is not synced. The leave reminder job uses it to tell
  whether the get-ready time changed after a reminder was sent, because a Mac writes
  `habits_updated_at` from its own clock and syncs offline changes later.

Check functions validate entry shape, order, bounds and canonical
microsecond instants. A row without a habit revision must hold no learned values.
Owner RLS and grants are unchanged. Account sync carries the habits in the
singleton profile entity as `travel_preparation_minutes`,
`travel_arrival_buffer_minutes`, `travel_place_modes`, `travel_leave_feedback` and
`travel_habits_updated_at`, so the profile value has 13 keys. Older saved
baselines read the missing keys as nothing learned. A desktop build that predates
Ticket 217 rejects the 13-key hosted profile and fails closed on every
synchronization with "Update Cadence before synchronizing account data." until
updated, as Ticket 215 builds do for Where. Route durations are never stored to
learn habits.

Device samples used for travel and route results remain transient. Exclude them
from account sync, exports, backups, logs and analytics. Ticket 268 keeps today's route
results for display in the browser session only: one `sessionStorage` entry,
`cadence:travel-session`, holds one account's view for one local date and the refresh
plan's last-request record. It stores no device sample, no Daily Brief token and no
event title or place text; source keys and each stop's revision are kept only as digests. Sign-out, an account
change, travel turned off, a travel settings change and a new local date clear it, and it
ends with the browser session. The Mac webview's `sessionStorage` lasts for the app
session; it never enters SQLite, sync or backups. Ticket 274 keeps today's leave-time
question candidates in a second `sessionStorage` entry, `cadence:travel-leave-question`:
one account and one local date, at most 32 `{eventRef, endsAt}` pairs and a Not now flag.
`eventRef` is the same hex SHA-256 as `leave_feedback.event_ref`; `endsAt` is the event's
end, or its start when no end is known. It holds no title, place or other event text; the
question takes its title from the current Calendar or Behavior read and is skipped when
the event is gone. Sign-out, an account change, travel turned off and a new local date
clear it, and it ends with the browser session. The Mac keeps it the same way and never
writes it to SQLite, sync or backups. Ticket 273 adds one `localStorage` flag,
`cadence:travel-offer-dismissed` = `"true"`, after Not now on the Timeline's offer to turn
on Travel estimates. It holds no event text and stays on that device. Ticket 216 place markers
are the one stored device position: the user records each with "I'm here", and
they sync and enter desktop backups (see `place_markers` below). Since Ticket 214, a provider geocode persists
only as a place ID in `travel_place_cache` (below); its coordinates are never stored. Shared resolvers derive
travel occupancy and collisions without changing scheduled times or statuses.
Each leg carries its own endpoints, timing, mode, provenance and freshness so one
unknown leg does not discard known legs. Current device position overrides a
predicted scheduled origin for the immediate departure. Input changes invalidate
affected legs; no automatic base detour is inserted between successive events.
See `plans/travel-departure-discovery.md` for retention and disclosure boundaries.

Migration `20261017150000_travel_monthly_budget.sql` (Ticket 213) replaces the
pilot allowance below. `travel_spend_owner_month` keeps one row per owner and
owner-local month; `travel_spend_global_day` keeps one row per UTC day. Both hold
reserved list-price microdollars only. Authenticated callers reserve through the
security-definer `reserve_travel_provider_spend(requested_microdollars)` before
every provider call, including retries. The function locks the owner row, then the
global row, and refuses a request that would exceed US$5.00 for the owner's local
month or US$10.00 across all owners for the UTC day. A refusal reserves nothing
and returns the renewal instant. Reservations are never refunded. Owners may read
their own month rows; nobody but the function writes either table, and clients
cannot read the global table. The pilot tables and `consume_travel_route_quota()`
remain as history; the application no longer calls them.

Migration `20261017150100_travel_place_cache.sql` (Ticket 214) adds
`travel_place_cache`: owner, a 43-character base64url SHA-256 of the normalized
typed location text, the lookup outcome (`resolved`, `unresolved` or `ambiguous`),
a place ID for resolved rows only, and the lookup time. It stores no location
text, coordinates or route content. Google permits storing place IDs indefinitely.
The refresh service reuses resolved rows for 365 days and other outcomes for 30
days. Owner RLS permits select, insert, update and delete. A trigger deletes the
owner's rows when `travel_settings.enabled` changes to false, whether Settings or
desktop account sync wrote the change. Account deletion cascades. The cache is
excluded from account sync, exports and backups.
Migration `20261018051402_fence_travel_place_cache_consent.sql` serializes cache
writes with the owner's travel-settings row. A late lookup cannot repopulate the
cache after travel is disabled. The trigger rejects foreign ownership and skips
writes without current routing consent.
Ticket 281 (remembered places, no migration) reuses this table. When a Calendar event
has a location and its corrected destination resolves, the refresh service upserts a
`resolved` row under the key of the event's original location text with the corrected
place ID. That text then resolves to the corrected place after a reload, for other
events, Behaviors and Home with the same normalized text, under the same 365-day reuse.
The row is indistinguishable from a lookup and holds no place or event text. Correcting
again replaces it; turning travel off deletes it with the rest of the cache. Correcting an
event back to its own location text undoes it: that refresh looks the text up again, and the
result replaces the row. While that correction stays, until the Timeline closes, each refresh
repeats this one lookup. Decision
D12 dropped the planned attendance record, so nothing about attendance is stored.

Migration `20260922013000_add_travel_route_quota.sql` keeps owner-local-day and
global UTC-day counters. Authenticated callers consume quota through one
security-definer function; they cannot write counters or read global counters.
A transaction lock serializes the lifetime global sum. The initial nonrenewing
US$20 allowance admits at most 40 refreshes, reserving US$0.50 each before any
provider call. Failed and partial refreshes retain their reservation. Existing
six-per-owner-day and 100-per-global-day caps still apply. Never prune global
rows or reset the allowance without explicit owner authorization.

Under the pilot, one refresh made at most 19 non-retried geocodes and 18 route calls,
including driving refinement and one batch retry. Since Ticket 214, a refresh looks up
at most nine places not yet stored and makes at most eight route calls plus one retry,
one call per leg. At verified September 22, 2026 USA list
prices, their upper bound is US$0.365 before tax and without free credits.
The US$0.50 reservation leaves US$0.135 per refresh for margin; it is not a
measurement of billed cost. Recheck pricing and call bounds before changing
the adapter or increasing the allowance. Cloud budget alerts provide an
additional notification and do not enforce this limit.

## Tables

Columns, types, defaults and indexes: `supabase/migrations/` and the generated `lib/db/database.types.ts`.

### `account_sync_apply_receipts`

Ticket 120 stores one immutable hosted receipt per authenticated user and
idempotency key. The receipt binds the request, baseline, local, hosted, and
result fingerprints to the exact returned snapshot. Authenticated clients may
select their own receipts. They cannot insert, update, or delete receipts.
Ticket 410 adds `mode` (`full` or `delta`), `base_cursor` and `result_cursor`; a delta
receipt stores its whole reply (see "Account sync change index and delta rounds").

`read_account_sync_snapshot()` is a `SECURITY INVOKER` function. It returns one
owner-scoped, canonical snapshot of the synchronized tables. It rejects any
collection above 100,000 rows or a result above 64 MiB.

`apply_account_sync_plan(jsonb)` is a `SECURITY INVOKER` function. Its private
writer repeats authentication and exact payload validation before using its
elevated boundary. It compares every expected row before writing, preserves
append-only history and provenance, rejects protected Occurrence deletion,
applies typed writes in dependency order, and stores the receipt in the same
transaction. The function accepts the adapter's exact `writes`,
`mergedFingerprint`, and `conflicts` plan. It does not
stage BehaviorLog import or restore runs.

The desktop planner preserves existing same-status hosted status-event branches
only while automatically hydrating an untouched local profile for the first
time. It copies every event unchanged and saves them in the first common
baseline. Divergent-status, local-only, cross-copy, and later branches remain
invalid. This compatibility rule changes no hosted row or schema.

Ticket 120 adds an immutable owner-scoped receipt for desktop account-sync
idempotency. Its primary key is `(user_id, idempotency_key)`. It binds the
request, baseline, local, hosted, and result fingerprints to the exact result
JSON. Authenticated clients may select only their own receipts. They receive no
insert, update, or delete grant. The authenticated-only atomic apply function
writes the receipt in the same transaction as accepted hosted product changes.

The hosted snapshot function reads the Ticket 116 boundary in one transaction,
orders typed entities deterministically, rejects more than 100,000 rows in any
collection, and rejects a complete result above 64 MiB. It excludes Auth
secrets, push subscriptions, occurrence-generation state, device-local
native notification state, and the hosted-only leave reminder tables (Ticket 275).

### `profiles`

`profiles.email` is identity-owned reminder-recipient data. The Auth user
creation trigger seeds it from `auth.users.email`, and an Auth email-update
trigger keeps it synchronized when the identity provider changes the address.
Authenticated Data API clients may select their own profile and update only
`timezone`. They cannot insert or delete profile rows, or update `email`,
`display_name`, `id`, `created_at`, or `updated_at` directly. Account deletion
continues through the server-side Auth user deletion boundary and its cascade.

**No passwords on Auth users (Ticket 332, D31.2).** Trigger `refuse_auth_password`
(`before insert or update of encrypted_password on auth.users`, function
`cadence_private.refuse_auth_password()`, migration
`20261113160000_refuse_auth_passwords.sql`) sets `encrypted_password` to `''` whenever a
new or changed password arrives for an address whose domain is not reserved for testing
(`.test`, `.invalid`, `.example`, `.localhost`, `example.com`, `example.net`,
`example.org`). It covers password sign-up, the random password Supabase Auth sets on a
code or link sign-up, and `updateUser({ password })`. Existing passwords are untouched.
Reserved test addresses keep their password for the test login and local smoke tests;
with email confirmation on, only a service-role caller can confirm such an address. The
function calls only built-in functions because it runs as the Auth service's role. Local
check: `tests/email-sign-in.local-integration.test.ts`.

**Apple refresh tokens for revocation (Ticket 333, L-025).** Supabase Auth hands Apple's
refresh token to the sign-in callback once and keeps none, so Cadence keeps it to revoke
its Sign in with Apple authorization when the account is deleted. Table
`cadence_calendar_private.apple_sign_in_tokens` (migration
`20261113180000_apple_sign_in_tokens.sql`): `user_id` (references `auth.users`, cascade),
`subject_digest` (SHA-256 of Apple's `sub` with a Cadence prefix, 64 hex characters; no raw
Apple ID is stored), `sealed_refresh_token` (AES-256-GCM with the connector key, associated
data bound to the user and digest), `updated_at`; primary key `(user_id, subject_digest)`.
RLS on, no grants to `anon` or `authenticated`. Two `security definer` functions, executable
by `service_role` only: `apple_sign_in_keep_token(owner_id, apple_subject_digest,
token_ciphertext)` upserts and raises `apple_identity_required` unless the user has an
Apple identity in `auth.identities`; `apple_sign_in_read_tokens(owner_id)` returns the
user's rows. Account deletion reads the rows before deleting the Auth user (they cascade)
and revokes after. A third, `apple_sign_in_forget_token(owner_id, apple_subject_digest)`
(Ticket 334, migration `20261113200000_apple_sign_in_forget_token.sql`, `service_role`
only, owner's yes November 13, 18:18Z), deletes one row: removing Apple as a sign-in
method reads that identity's token before the unlink, revokes it at Apple after, and
forgets the row even when Apple refuses or is unreachable. Local check:
`tests/apple-sign-in.local-integration.test.ts`. The bearer deletion API (Ticket 404,
`POST /api/account/delete`) reads and revokes these rows through the same path as Settings.
Sign in with Apple notifications (Ticket 404, migration
`20261210174800_apple_sign_in_notification_receipts.sql`, `service_role` only):
`apple_sign_in_forget_subject_tokens(apple_subject_digest)` deletes the rows of one subject
digest on every account and returns the count (a digest that is not 64 lowercase hex
characters removes nothing). `apple_sign_in_receive_notification(notification_jti_digest,
notification_type, apple_subject_digest)` returns `(replayed, forgotten_count)`: in one
transaction it deletes receipts older than a day, records the receipt and, only when the
`jti` digest is new, calls the forget function. A `jti` digest or subject digest that is
not 64 lowercase hex characters, or another event type, is refused before a receipt is
written. Table
`cadence_calendar_private.apple_notification_receipts`: `jti_digest` (primary key, SHA-256
of Apple's `jti` with a Cadence prefix), `event_type` (`consent-revoked` or
`account-delete`), `received_at`. No Apple subject or email. RLS on, no grants to `anon` or
`authenticated`. Local check: `tests/sql/ticket-404-apple-notification-receipts.sql`.

**At least one Auth identity per user (Ticket 334, D31.3).** Trigger `keep_one_auth_identity`
(`before delete on auth.identities`, function `cadence_private.keep_one_auth_identity()`,
migration `20261113190000_keep_one_auth_identity.sql`) locks the user's `auth.users` row
with `FOR UPDATE`, then refuses (`P0001`, `cadence_last_identity`) to delete an identity when
no other identity of that user remains. Supabase Auth's own last-identity check does not
lock, so two unlinks at once each passed it and left none; with the lock they run one after
the other and the second fails (Auth answers 500, which Cadence shows as "Add another way to
sign in before removing this one."). Any other identity counts, whatever its provider. A
confirmed address does not count, although it receives sign-in codes while email sign-in is
on, because that depends on a flag; the rule can only refuse a deletion, so it never locks
anyone out. Deleting the user is unaffected: its identities cascade after the user row is
gone, so the lookup finds no user and lets them through. Automatic linking removes
unconfirmed identities only after adding the new one. The function is owned by `postgres`,
is not security definer, has no grant to `anon` or `authenticated`, and names only `auth`
tables, which the Auth service's role owns. Local check:
`tests/sign-in-methods.local-integration.test.ts`.

**Calendar's Google sign-in stays while Calendar is connected (Ticket 335, D31.5).**
Migration `20261113210000_calendar_google_identity_lock.sql` extends
`keep_one_auth_identity`: after the last-identity check it refuses (`P0001`,
`cadence_calendar_connected`) to delete a `google` identity whose `provider_id` is the
`google_subject` of a `connected` `google_calendar_connections` row of that user. The
function is now security definer (owner `postgres`, search path empty), because the
trigger runs as the Auth service's role, which cannot read `public`; it still has no grant
to `public`, `anon` or `authenticated`. The same migration makes
`calendar_install_credential` lock the user's `auth.users` row before it checks the
identity, so an unlink and a Calendar install for one account run one after the other:
whichever commits second sees the other (measured before the fix: Calendar connected with no
Google sign-in in 8 of 40 trials). Lock order on both paths is identity row (delete only),
then user row, then the Calendar row. `calendar_begin_attempt` now moves a Calendar row that
is not `connected` to the Google identity it was given (which it has already checked belongs
to the account), so a person who removed one Google sign-in and added another can connect
again. Grants on both `calendar_*` functions are unchanged (`service_role`). Local check:
`tests/calendar-google-sign-in.local-integration.test.ts`.

### `categories`

Default categories:

- Medical
- Grooming
- Fitness
- Food / Drink
- Home
- Measurements
- Admin
- Other

Default categories are seeded for convenience and remain user-owned.
Ticket 123 adds nullable plain-text descriptions through migration
`20260905035835_user_defined_categories.sql` and SQLite migration 0011.
Normalized names are unique per owner using trimmed ASCII case folding.
Legacy duplicates retain their IDs and assignments; later duplicates receive an
ID suffix. New names allow 1–120 characters without control characters.
Descriptions allow 2,000 characters. Existing unchanged legacy names remain valid.
`manage_categories` locks the account, checks category and affected Behavior
snapshots, and applies the complete category change atomically. Ticket 304's
move-to-position reuses it: the shared planner sends the full reordered list with
renumbered `sort_order` values, so no schema change was needed.

### `behaviors`

`is_opportunity` puts the Behavior in the opportunity pool. `recurrence_rule` and
`scheduled_time` are null only on an opportunity Behavior with no schedules. See
"Behaviors of Opportunity" below.

`where_kind` is the optional Behavior Where. Not set and Anywhere request no
route. Home routes to the saved Home when the user is elsewhere and requests no
route without one. A place routes to `location_text`, an optional user-authored
routing destination that only `place` keeps. Both columns are part of the
Behavior configuration revision and account-sync row. Neither is a provider
geocode; they never store coordinates or place identifiers. A Where suggestion
never changes these columns on its own.

`alongside` is the person's answer to whether the Behavior can be done alongside other
things. Null means unanswered. See "Alongside setting" below.

`recurrence_rule` and `scheduled_time` store the first schedule's recurrence
and first time-entry start for compatibility, sorting, and simple summaries.
The schedule source of truth is `behavior_schedules` plus
`behavior_schedule_slots`.

`current_configuration_event_id` identifies the event for the Behavior's
current semantic configuration. The column stays nullable to permit the
deferred Behavior/event creation cycle, but every committed app-created
Behavior has a pointer. The history-aware configuration-event helper updates
it immediately after each validated append. Its composite, deferred foreign
key requires the event to have the same owner and Behavior.

`timezone` is copied from `profiles.timezone` when a behavior is created. When
the user saves a new timezone in Settings, active behaviors are updated to the
new timezone and future unresolved occurrences are resynced. Archived behavior
rows and past or resolved occurrence history remain historical records.
The profile update, active-Behavior updates, configuration events, and one
`timezone_changed` stale-state write share one owner-scoped database
transaction. A failed Behavior precondition rolls back the profile update.
Occurrence generation stays outside that transaction and can be retried while
the committed sync state remains stale. Desktop applies the same rule, and
account sync accepts it: a synced timezone change never needs a write for an
archived Behavior (see `public.apply_account_sync_plan(jsonb)` below).

### `travel_settings`

Supported modes are walking, cycling, transit and driving; Settings calls the
mode usual travel. `base_location_text` is the optional Home. Since Ticket 215,
Settings no longer shows `navigation_preference`; saves pass the stored value
through unchanged, and links follow the platform (Apple Maps on Apple devices,
Google Maps elsewhere). The column and its sync field remain for compatibility. Missing
base suppresses final-return advice only. Device samples, provider geocodes,
route results and Calendar/model grants never enter this table. Learned habits
(Ticket 217) are described under Travel locations and preferences above.

### Completion place labels (Ticket 216)

Migration `20261024200000_completion_place_labels.sql` adds four owner-scoped
tables. Owner RLS permits each table's own reads and writes; nothing reads another
account. Cadence never fetches, stores or compares Google coordinates here.

A saved place has no table of its own. Its place key is the same one-way key as
`travel_place_cache.text_key`, so Behaviors with equally normalized place text
share a marker. A Home marker stores the place key of the Home text when it was
recorded; readers ignore it after Home changes.

Triggers keep every writer consistent, including MCP and account sync:

- Markers, labels and dismissals require `place_label_settings.enabled`, read
  under a share lock held until the write commits. A concurrent opt-out either
  deletes the admitted write or completes first and makes the write fail.
  Exception (Ticket 383, migration `20261126230000`): a dismissal whose suggestion is
  one a model guess can produce (`home`, `anywhere`, `add_place`) is admitted while
  labels are off. A `saved_place:` dismissal still needs labels on. The web service
  accepts one while off only for the guess the Behavior's line shows, and only while
  `CADENCE_ALONGSIDE` is on.
- A label requires a Completed occurrence of the same Behavior and local date,
  read under a share lock.
- A status change away from Completed deletes that occurrence's label.
- Turning labels off deletes the owner's labels, markers and dismissals, guess
  dismissals included. Ticket 383 keeps that rule: the Settings confirmation promises
  it, and a stored `home` or `anywhere` key does not say whether labels or a guess
  produced it. A guess dismissal stored while labels are off stays until the next
  turn-off or the Behavior's deletion.

Check constraints accept only known rule versions, so a new rule value needs a
migration. `public.save_place_label_settings(...)` is the web settings save: a
compare-and-set on `updated_at` that also deletes labels older than the caller's
retention cutoff in the same transaction. `public.purge_expired_completion_place_labels()`
is executable by `service_role` only; the daily occurrence-sync cron calls it to
delete labels past each owner's retention in the profile's local date.

Account sync adds four entity kinds: `place_label_settings` (ID `place_labels`),
`place_marker` (ID `home` or `saved_place:<key>`), `completion_place_label` and
`where_suggestion_dismissal`. Conflicts on these kinds resolve without review: a
deletion wins over an edit, and otherwise the later record wins. The planner drops
labels whose merged occurrence is not Completed and every row while labels are
off, matching the triggers, so the post-apply fingerprint matches. Exports omit
all four tables (export inclusion is a backlog decision, not Ticket 216).

Guess dismissals while labels are off (Ticket 383, account sync contract 11). The
planner keeps a `where_suggestion_dismissal` whose suggestion is `home`, `anywhere` or
`add_place` while labels are off, as the hosted trigger does, and the Mac's SQLite
schema 30 admits it (`docs/DESKTOP_DATA_MODEL.md`). Turning labels off still deletes
it: the side that turned labels off deleted the row, so the merge carries the deletion,
and a guess dismissal made after the turn-off survives. Mac builds on contracts 8 to 10
would drop such a row (an ordinary sync would delete it from the hosted account) or
refuse it (a first-link replacement would fail), so migration
`20261126250000_account_sync_where_guess_dismissals.sql` hides it from them:

- `cadence_private.account_sync_contract_row_rules(contract, kind, rule)` lists rules
  that hide rows of an existing kind by their values. Its one row is
  `(11, 'where_suggestion_dismissal', 'guess_dismissal_without_labels')`.
  `account_sync_current_contract()` is the highest contract in the three registries.
- `cadence_private.account_sync_hidden_guess_dismissals(snapshot, contract)` returns
  the IDs that rule hides: every guess dismissal while the snapshot has no
  `place_label_settings` row with `enabled` true, for a contract below 11.
- `project_account_sync_snapshot` leaves those rows out of reads, apply comparisons,
  receipts and fingerprints for contracts below 11.
- `apply_account_sync_plan`, for such a contract, keeps rows hidden at read time out of
  its result check unless the plan wrote them, so a plan that turns labels on applies
  and the next read shows the rows. A dismissal upsert from such a contract for a hidden
  row (planned against no row) replaces it.

Local check `tests/sql/ticket-383-mac-guess-dismissal-sync-smoke.sql`.

### Leave reminders (Ticket 275)

Migration `20261106040000_travel_leave_reminders.sql` adds two hosted-only tables for
leave reminders (decisions D3 and D15). `docs/NOTIFICATION_SPEC.md`, "Leave reminders", has the
rules. Nothing reads or writes them until Tickets 276–280 ship.

- The preference lives outside `travel_settings` and outside the synced profile.
  `travel_settings` is an account-sync row, so a new column there would need a new
  sync contract, and the last contract change stopped older Mac builds from syncing.
  Account sync never reads either table, so contracts 1 and 2 are unchanged.
- `trip_digest` is a lowercase hex SHA-256 over the destination's event reference
  (Ticket 217's `travelEventRef`) and its start instant. A moved event is therefore a
  new trip. The rows hold no title, place, position, route duration, leave time or
  provider result. `error` accepts only a short code, so free text cannot be stored.
- `planned_preparation_minutes` (migration
  `20261106070000_leave_reminder_planned_preparation.sql`) is the get-ready time, in
  whole minutes, that the plan route used for a pending check. When the get-ready time
  changes before sending, the job moves the check by the difference without a route.
  Null on rows planned before the column; their check stays where it is.
- Shape checks: `pending` needs `next_check_at` and no `sent_at`; `sent` needs
  `sent_at`; `failed` needs `error`. A `sent` row may keep `next_check_at` for the
  update route and be claimed only while it does; once `update_sent_at` is set it has
  neither. `failed` and `cancelled` rows have no `next_check_at`, claim or
  `update_sent_at`. A third route is allowed only on a `sent` row.
  The settings row has `enabled_at` exactly when on, and no times when off.
- Triggers: turning reminders on sets `enabled_at` and `next_check_at` to now; a
  later save cannot change `enabled_at`. Turning them off clears both times and
  deletes the account's reminder rows. A reminder can become `pending` only while
  reminders are on, and that check locks the settings row, so a concurrent switch to
  off cannot leave a pending row. `sent` and `failed` are final, `route_count` never
  goes down, `update_sent_at` is set at most once, a `sent` row cannot reopen its
  check, and a reminder keeps its owner, trip and date.
- A real change to `travel_settings.preparation_minutes` sets the settings row's
  `next_check_at` to now when reminders are on and the visit is later (decision D19,
  migration `20261106080000_leave_reminder_visit_after_preparation_change.sql`). The
  trigger runs as the writer, so owner RLS limits it to that account's row, and it
  changes nothing else. A visit already due stays. A running visit's lease is replaced,
  so that visit's release misses and the next run visits again; each reminder keeps
  its own claim. A release that misses its lease still brings a later `next_check_at`
  forward to that visit's own next check, never later. `tests/sql/ticket-277-visit-after-preparation-change-smoke.sql`
  covers it.
- Row Level Security: owners read, insert and update their own settings row, and
  read, insert, update and delete their own reminders. The job acts as the user
  (Ticket 276), so it uses these same policies. `anon` has no access.
- The service role is revoked from both tables except `select (user_id, enabled,
  next_check_at)` on the settings table. That is the job's one cross-account read:
  it selects due accounts and sees nothing else.
- Retention: turning reminders off deletes the rows. While on, the job deletes rows
  dated before the account's previous local date. Account deletion cascades.
- `tests/sql/ticket-275-leave-reminders-smoke.sql` runs these rules against a local
  database; `tests/travel-leave-reminders-migration.test.ts` checks the migration
  text.

#### The job's caller (Ticket 276)

Migration `20261106050000_leave_reminder_google_subject.sql` adds one function and no
table. The job acts as the user with a minted leave reminder token
(`lib/integrations/leave-reminder-caller.ts`; `docs/SUPABASE_WORKFLOW.md`, "Leave
reminder token channel"). That client has no Auth user, but the Calendar service checks
the connection's Google subject, so:

```sql
public.leave_reminder_google_subject() returns text  -- security definer
```

- Returns the caller's own Google provider id from `auth.identities`, or null unless the
  account has exactly one Google identity. It reads no other field and no other account.
- Raises `leave_reminder_token_required` unless `auth.jwt() ->> 'cadence_channel'` is
  `leave_reminder`, so normal sessions and MCP tokens cannot call it.
- Execute is granted to `authenticated` only; `anon` and the service role have none.
- `tests/sql/ticket-276-leave-reminder-identity-smoke.sql` checks these rules.

### `behavior_definition_events`

`behavior_definition_events` is append-only history for behavior title and
description definitions. The first row is a baseline: `previous_title` and
`previous_description` are null, `next_*` holds the initial definition, and
`recorded_at` matches the behavior's `created_at`. Existing behaviors are
backfilled with `source = 'system'`; normal Behavior form creates and edits use
`source = 'manual'`. Create-only and approved-merge imports write an atomic
`source = 'import'` baseline for each newly created behavior. Restore writes a
`source = 'import'` baseline for a created behavior or a transition for a
replaced normalized definition. When the bundle carries the Behavior's
definition history instead, restore replays it and otherwise keeps the stored
title and description (a cleared description stays cleared), so no definition
changes without its event.

`changed_fields` is ordered as title, then description. A baseline always
includes `title` and includes `description` only when the initial description
is non-null. The migration backfill preserves the exact stored baseline text;
it does not silently trim legacy rows. Later rows include only definition
fields whose trimmed values changed, while still preserving the complete
previous and next title and description values. Category, schedule, reminder,
archive, and timezone-only changes do not create definition events. `reason`
is schema-only in the Behavior form; import paths use `behaviorlog_import` or
`behaviorlog_restore` as machine-readable provenance.

Authenticated app clients may select their own rows. History-aware RPCs own
inserts. Clients have no direct insert, update, or delete grant. Database
cascades still remove events when the owning behavior or account is deleted.

Manual Behavior form writes use owner-checked `SECURITY DEFINER` functions
`create_behavior_with_schedule_graph` and
`update_behavior_with_schedule_graph`. The service passes the pure resolver's
optional definition-event plan and the complete validated schedule graph into
the function; SQL does not calculate changed fields or recurrence. The
behavior row, optional definition event, every schedule parent and time entry,
and `occurrence_sync_state.stale = true` commit or roll back together.

Updates lock the owned behavior and bind the write to its exact stored
definition, `updated_at`, and schedule graph. This preserves the definition
ABA guard and also rejects stale schedule-only submissions. A null event plan
must preserve the exact stored title and description bytes, so
canonical-equivalent tabs or Unicode edge whitespace cannot be rewritten
without history. Authenticated callers cannot execute the earlier
definition-only functions.

Manual edit forms submit the `updated_at` value loaded with the browser draft.
The atomic update reports a deterministic stale draft as a non-retryable
application error, so PostgREST returns the conflict instead of retrying it as
a serialization failure. The private graph writer uses the same non-retryable
`P0001` code when a retained schedule or time-entry ID belongs to another graph.
Migration `20260830223000` closes those two older `40001` branches without
changing tables, grants, or function signatures.

Create-only and approved-merge BehaviorLog imports use the same atomic create
function with `source = 'import'`, and preserve the imported behavior
`created_at` as the baseline `recorded_at`. The destructive restore wrapper
locks existing restored behaviors, requires a resolver-planned baseline for
every new behavior and a transition for every title/description overwrite,
then inserts those events in the same transaction as product rows, provenance
mappings, and the applied-run ledger.

Desktop parity verification also exercises that production restore transaction
through ordinary local Supabase clients. The accepted preview's Keep actions
exclude those rows from product writes after exact payload-digest validation.
The full accepted schedule payload remains available for graph validation.
Unchanged graphs retain parent IDs and timestamps; partial changes write only
changed schedule rows. Separately accepted Note/status actions may update those
fields on a kept Occurrence without rewriting its schedule identity.

### `behavior_configuration_events`

`behavior_configuration_events` stores append-only configuration history. A
snapshot contains `category_id`, `location_text`, `where_kind`, the complete
semantic schedule graph, browser and email reminder settings, reminder offset,
active state, and timezone. Ticket 215 did not rewrite earlier events. A snapshot
without `where_kind` reads as `place` when it has location text and as Not set
otherwise, in SQL change detection, core normalization and exports.
`where_kind` is an allowed changed field after `location_text`.
Schedule and time-entry IDs are excluded. Stable sort order, recurrence JSON,
local times, and reminder values define the semantic graph.

Baselines use `previous_configuration = null`. Revisions store complete prior
and next snapshots and canonical changed fields. No-op saves append no event.
`effective_local_date` uses `effective_at` in the next snapshot's timezone.
Stored timezone aliases remain unchanged, so an alias-to-canonical Settings
save remains an honest revision.

The rollout backfill records `source = 'system'` and
`reason_code = 'history_capture_started'` at migration time. It does not claim
capture began at Behavior creation. Manual create, edit, archive, restore,
Settings timezone changes, create/merge imports, and destructive restore write
events inside atomic owner boundaries. Restore derives parent graphs from
validated schedule rows and locked prior graphs. It does not trust client prior
snapshots or parent graphs. Archive-only restore preserves the prior schedule
graph as retained archived context.

Authenticated clients may select owned events. They cannot insert, update, or
delete event rows directly. Direct authenticated writes to Behaviors, schedule
parents, and schedule slots are revoked; app writes use history-aware RPCs.
Direct category deletion stays disabled because `ON DELETE SET NULL` bypasses
history. The owner-scoped `manage_categories` RPC clears affected assignments
and captures each Behavior configuration event atomically. Existing historical snapshots remain unchanged.

Generated Occurrences link to these events when verified lineage exists. Full
JSON and BehaviorLog expose the complete included-Behavior history and
Occurrence lineage as documented in `docs/EXPORT_FORMATS.md`.

### `behavior_schedules`

Each behavior has one or more schedules. A schedule owns one recurrence pattern
and must have one or more owned time entries. Manual form transactions reject
empty, duplicate, malformed, stale, or cross-owner schedule graphs before the
transaction commits.

Legacy behavior rows without schedule parents may still be normalized at
runtime to one schedule using `behaviors.recurrence_rule`,
`behaviors.scheduled_time`, and legacy flat schedule slots. A persisted
schedule parent with no child time entry is different: it is an integrity
failure, not a valid empty schedule. Ticket 060's idempotent migration repairs
every such parent with one exact compatibility slot using the owning
behavior's stored `scheduled_time`; active repaired schedules also receive
only missing Unresolved occurrences from the stable local creation-date anchor
through the normal future horizon. Existing occurrences and statuses are not
updated or recreated. Archived repaired schedules receive the slot but no new
occurrences.

### `behavior_schedule_slots`

Supported range presets:

- Morning: 6:00 AM-Noon
- Afternoon: Noon-6:00 PM
- Evening: 6:00 PM-Midnight
- Night: Midnight-6:00 AM

Each schedule must have at least one time entry. A behavior can have multiple
schedules and multiple time entries per schedule. A nullable
`behavior_schedule_id` preserves legacy/import paths that only know flat
behavior-level slots; new writes should set it. The composite foreign key
requires linked schedules and slots to belong to the same behavior. Occurrence
generation creates one occurrence per matching schedule time entry, then
merges candidates with the same behavior, local date, start time, and range
identity. An exact entry and a range entry that share a start time remain
distinct. Stable sort order breaks ties only when every identity field matches.

### `occurrences`

The schedule identity is a partial unique index over scheduled rows only (see
"Occurrence uniqueness"). `origin` and `added_by` are described in "Behaviors of
Opportunity".

`status` is the current-status snapshot for fast Timeline, Analytics, and
app-native export reads. Status history is stored separately in
`occurrence_status_events`.

`behavior_configuration_event_id` is nullable for legacy, imported, and
restored Occurrences whose governing event is unknown. The migration does not
invent lineage for existing rows. New generated Occurrences store the current
Behavior event. A linked, unresolved Occurrence strictly after the injected
current instant may advance to a new current event only when the same local
date, start time, and range identity remain in the new graph and Ticket 078
protections do not apply. A
null-lineage row never receives inferred lineage during generation.

Occurrence plan writes lock the Behavior and compare the exact expected current
event before inserting, updating, or deleting. Deletes compare the planned
instant, lineage, and complete schedule snapshot. Insert conflicts or changed
update/delete targets reject the plan as stale. Direct authenticated inserts
cannot set lineage. Direct authenticated updates are limited to status
snapshots and notes; generation and restore boundaries own schedule and lineage
changes.

Any update that names an Occurrence identity or schedule-snapshot column clears
captured lineage, even when the value is unchanged. This prevents destructive
restore conflict updates from retaining a now-false event reference. Status and
note-only updates preserve lineage. The generation-plan boundary performs its
guarded snapshot update first, then restores the verified current event in a
separate lineage-only update within the same transaction. Account sync apply does
the same (Ticket 402, B2): after an Occurrence upsert that names a schedule column,
a lineage-only update restores the event the plan wrote when that event is the
Behavior's current configuration event once the plan's Behavior writes are applied.
Any other captured lineage is still cleared, so a plan that moves a row and keeps an
older event differs from its merge.

### Per-day moves (advisor Phase 2A)

Migrations `20261117100000_occurrence_moves.sql` and
`20261117105000_occurrence_move_supersede_records.sql`. Rules for when a move is
allowed live in `docs/DATETIME_STRATEGY.md`, "Moves".

A move changes when one Occurrence happens on its own day. It never changes
`scheduled_for`, the schedule snapshot or the Occurrence's identity, so
generation, account sync and restore keep treating the row as planned.

**`occurrences.effective_start_at`, `occurrences.effective_end_at`** (both
`timestamptz`, nullable, set together, end not before start). Null means the
Occurrence sits at its planned time. Only the move functions write them: the
`keep_occurrence_effective_time` trigger ignores any other writer unless the
transaction sets `cadence.occurrence_move_write`, and `authenticated` has no
column privilege on them. Readers use `effectiveStartAt` and `effectiveEndAt` in
`packages/core/src/resolvers/time.resolver.ts`.

**`occurrence_moves`**: one append-only row per applied change, owned by
`user_id`, read by the owner through RLS, written only by security-definer
functions. Each Occurrence has a chain (`chain_root_id`, `chain_position` 1, 2,
3..., `revises_move_id` pointing at the previous record).
- `kind`: `move` (new time), `revert` (Undo back to the plan, `to_planned`
  true) or `supersede` (written by the server, `source` = `system`, when the
  Behavior's timezone changes).
- `client_ref`, `idempotency_key`, `request_hash`: writer replay protection,
  never synced or exported.
- `occurrence_id` has no foreign key, so a removed Occurrence keeps its history.
The latest record of a chain decides effective time on the server and on every
device: a `move` places the Occurrence at `to_start_at`; `revert` and
`supersede` return it to the plan.

**Routine move receipts.** A grouped move stores the original request hash and the
ordered move IDs in `cadence_private.routine_move_receipts`. It commits this record
with the moves. A retry looks up the caller's idempotency key and returns the original
moves with the current Occurrences. Reminder repair uses each Occurrence's current
status and time. Routine Undo stores only the revert IDs it applied. A sibling
marked before Undo keeps its time, even if someone reopens it before retrying.
The original move IDs identify the members even after a step leaves the slot. The Mac does not
sync these private receipts.

**Timezone change.** Changing a Behavior's timezone appends a `supersede` record
to each unresolved moved Occurrence and clears its effective time. Resolved
Occurrences keep their moved time as history. Changing back does not revive the
move, because the chain now ends in the supersede.

**`occurrence_move_reasons`**: the optional reason chip a person tapped after a
move (`running_late`, `conflict`, `low_energy`, `other`). One per move; the first
tap is kept. Cascades with its move.

**`move_proposals`**: what an agent offered (`source` `daily_brief`, `coach`,
`chat`) and what the person did with it (`status`). Server only, mutable status,
never synced. Links to the move it produced through `move_id`. The brief's re-check
on open (`withdraw_brief_move_proposal`, Daily Brief agent token only) closes an
undecided brief line as `withdrawn` when nothing else fits today. Ticket 361 (D33): a pairing line
stores `reason = 'alongside_pairing'` and, in `line`, a `pairing` object
(`hostOccurrenceId`, `hostBehaviorId`, `hostTitle`, `hostStartAt`, `needs`) recording the
host it was offered with. That is history, not a link: nothing reads it to move the guest,
and a later move of the host leaves the guest where it is. A Yes writes an ordinary
`occurrence_moves` row for the guest with `reason = 'alongside_pairing'`. No schema change:
both `reason` columns accept any lowercase code.

**`move_conflicts`**: a notice that a later base-schedule change put another
Occurrence of the same Behavior next to a moved one on the same day. `status`
`open` until the person keeps, reverts or moves it, or it clears on its own.
With `CADENCE_ALONGSIDE` on, an overlap the same-place rule allows (an alongside item
with an item at the same place, or where a place is unknown or Anywhere) opens no
conflict, and an alongside item at another place collides like any other item
(`briefMoveConflicts`). With the flag off, an alongside item never collides, as before.

**Account sync.** Contract 6 adds `occurrence_move` rows, read-only, without
`user_id`, `client_ref`, `idempotency_key`, `request_hash` or `proposal_id`.
Occurrence rows in the snapshot never carry effective time; each device derives
it from the synced chain with `effectiveTimeFromMoves`. Reasons, proposals and
conflicts are not synced.

### `occurrence_time_sessions`

One partial unique index permits at most one running session per
`(user_id, occurrence_id)`. Users may retain multiple stopped sessions. Owner
RLS grants select, insert, update, and delete only to the authenticated owner.
The table cascades on occurrence or account deletion. Duration is derived from
`stopped_at - started_at`; no mutable duration column exists. Ticket 068 adds
no backfill and does not change occurrence, status-event, note, reminder,
import, or export rows. Under Ticket 351, `apply_occurrence_status_transition`
atomically sets `stopped_at = greatest(started_at, planned_status_marked_at)` on
any running session for the target Occurrence when a changed transition sets
`status = 'completed'`; `not_completed`, `unresolved`, and unchanged `completed`
transitions leave running sessions untouched.

Ticket 094 adds
`occurrence_time_sessions_user_started_id_idx (user_id, started_at, id)` for
owner-scoped history cursors. A rollback-only local fixture used 3,650 daily
Occurrences and 7,300 stopped sessions for one owner. Before the index, the
all-time first page sorted a 7,300-row sequential scan in 2.801 ms. A later
cursor page scanned 7,300 rows, removed 5,114, and ran in 1.516 ms. After the
index, both pages used the new index and returned 1,000 rows in 0.798 ms and
0.876 ms. The 90-day plan kept the existing Occurrence local-date index and
remained similar at 0.783 ms before and 0.863 ms after. These local synthetic
plans justify the index shape. They are not capacity benchmarks.

Timeline and single-Occurrence timing reads use the bounded arbitrary-ID RPC
documented below. Analytics, selected-day review, and time-tracking exports use
the joined historical RPC. Exports read sessions only when
`include_time_tracking=1`. Stopped rows receive derived duration output;
running rows keep null duration. Import and restore replay safely mapped
standard time sessions. A running session is skipped when its target Occurrence
already has a running session.

### `occurrence_sync_state`

`occurrence_sync_state` is a per-user freshness contract for generated
occurrence rows. Write paths mark it stale when behavior schedules, account
timezone, or import/restore flows can affect generated occurrences. A successful
account occurrence sync marks it fresh with the local-date horizon that was
covered and aggregate counts for observability. Freshness coverage is accepted
only after every active behavior has a structurally valid normalized schedule
graph and all occurrence and requested reminder-planning writes succeed. An
empty or ambiguous persisted schedule graph raises a safe integrity error and
best-effort records `stale_reason = 'sync_failed'`; it cannot be filtered out
and then recorded as fresh.

Full sync fences all Behaviors and counts every plan, including archived cleanup.
Only active schedule windows establish the coverage timezone and dates. With no
active schedules, the profile-timezone fallback window establishes empty coverage.
Archived historical timezones must not turn fresh coverage into `multiple`.

Every update increments `state_version` in a database trigger. Authenticated
clients can write the existing freshness columns but cannot insert or update
`state_version` directly. A final fresh write must match the state existence
and version captured before generation planning.

The protected occurrence/reminder repair process reads this ledger rather than
the oldest profiles. It orders stale rows first, followed by the earliest or
missing `synced_through_local_date`, oldest `updated_at`, and `user_id` as a
stable tie-break. After choosing that ordered batch, it resolves each target's
current timezone from `profiles`; the ledger's copied timezone is not used to
mark coverage fresh. This matters for archived behaviors, whose historical
timezone may differ from the current profile timezone. Updating a successful
or failed attempt therefore rotates bounded batches fairly as the account
population grows.

`occurrence_sync_state_batch_order_idx` uses that exact ordering: `stale DESC`,
`synced_through_local_date ASC NULLS FIRST`, `updated_at ASC`, then `user_id ASC`.
Keep the repository query and index order aligned when the batch policy changes.

### `occurrence_status_events`

This table is the internal append-only status history used for BehaviorLog
alignment. On first manual resolution, store `explicit_user_mark`. When a user
changes one resolved status to another, store `explicit_user_correction` and
link `revises_event_id` to the latest prior status event for that occurrence.

Normal authenticated manual status changes call the owner-scoped
`public.apply_occurrence_status_transition(...)` database function. The
function locks the occurrence, compares both the current status and latest
status-event id with the service's resolver-planned predecessor, updates the
current snapshot, inserts exactly one event, and cancels pending reminders for
a newly resolved snapshot in the same statement transaction. Corrections use
the locked latest event as `revises_event_id` when one exists. A repeated tap
of an already-current resolved status is an idempotent no-op; an ABA-stale or
otherwise competing plan is rejected instead of creating a broken correction
chain. The stale-plan branches use a non-retryable application SQLSTATE.
They must not use `40001`, because that code means serialization failure and
can make PostgREST retry a deterministic stale plan until timeout. Note-only
writes do not use this function and do not alter status timestamps or history.

Do not backfill an absent internal event for a legacy resolved snapshot because
the snapshot cannot prove a manual action or high-confidence provenance. The
BehaviorLog exporter may instead emit a derived, medium-confidence event at
export time so the snapshot remains interoperable without changing internal
history.

BehaviorLog import validation starts as a dry-run preview. The create-only core
import path may then insert clearly new behaviors, compatible schedule slots,
occurrences, and status events from a valid accepted preview with
`import_mode = 'create_missing_only'`.

Merge-preview import is also dry-run only. It may compare imported records
against local records and store the generated preview snapshot in
`behaviorlog_import_runs` with `import_mode = 'merge_preview'`, but it must not
insert, update, restore, overwrite, delete, deduplicate, or otherwise mutate
product records.

Create-only import rules:

- Use `behaviorlog_import_runs` as the auditable preview/apply ledger.
- Use `behaviorlog_import_record_mappings` to map external BehaviorLog ids to
  local Cadence ids for idempotence and provenance.
- Insert occurrences as `unresolved` first, then append imported
  `occurrence_status_events`, then update the occurrence current-status snapshot
  from the latest imported event for that occurrence.
- Treat `occurrences.jsonl.current_status` as a snapshot only. Do not synthesize
  explicit status history from the snapshot during import.
- Preserve `unresolved` as unresolved; do not convert silence into
  `not_completed`.
- Skip unsupported recurrence profiles or schedule windows with warnings.
- Do not merge, restore, overwrite, delete, or deduplicate local product records
  by mutation in create-only mode.
- Import non-AI `data/notes.jsonl` records into `imported_notes` when their
  behavior, occurrence, status-event, or review attachment can be represented.
  Occurrence-attached notes may also fill `occurrences.note` only when the
  imported occurrence is safely identified and the current local note is empty.
- Import `data/interventions.jsonl` records into `imported_interventions` as
  passive delivery history. Store external behavior/occurrence ids and local
  behavior/occurrence ids when safely known. Drop or redact sensitive transport
  fields before storage.
- Do not import Context/Profile records, Analytics Profile records, optional
  CSV-only data, reminder deliveries, or provider side effects until a later
  ticket explicitly adds that write path.

Merge-preview rules:

- Emit user-reviewable deterministic actions: `create_new`,
  `map_to_existing`, `skip_existing`, and `conflict_requires_decision`.
- Use existing `behaviorlog_import_record_mappings` as provenance evidence when
  deciding whether an imported BehaviorLog id maps to a local record.
- Compare behaviors by mapped id, title/category identity, source original id,
  archive state, and compatible schedule shape.
- Compare schedules by mapped behavior, recurrence profile, recurrence payload,
  timezone, active dates, and exact-time or preset range slot shape.
- Compare occurrences by mapped behavior, mapped schedule, `scheduled_for_utc`,
  `local_date`, and timezone.
- Reject an occurrence when its `local_date` differs from the date derived from
  `scheduled_for_utc` in its timezone, or its schedule belongs to another
  behavior.
- Compare status events by mapped occurrence, external event id, recorded time,
  status, status semantics, and revision target.
- Reject duplicate intervention ids before preview or apply.
- Keep `status_events.jsonl` authoritative over occurrence `current_status`
  snapshots. `unresolved` remains a valid unresolved state, not a failure.
- Treat status events as append-only history. Merge preview may identify an
  existing duplicate event, but future writes must not overwrite local history.
- Parse optional `data/notes.jsonl` and include note role,
  sensitivity/source metadata, source original id, timestamps, attachment
  target, and storage decision details in preview output.
- Non-AI behavior, occurrence, status-event, and review notes may be planned as
  passive `imported_notes` rows. AI-generated notes are skipped with warnings.
- Occurrence-attached, non-AI notes may additionally plan an inline
  `occurrences.note` fill only when the target occurrence is safely identified
  and the current local note is empty. Conflicting occurrence notes are stored
  as passive imported notes and do not replace the local note.
- High or restricted note sensitivity must produce a preview warning and require
  explicit privacy acknowledgement before any accepted plan can import that note
  body.
- Preview Intervention Profile records with the passive history fields that
  will be stored and the sensitive delivery fields that will be dropped or
  redacted. Intervention merge actions may plan `imported_interventions` rows,
  but must not plan operational reminder deliveries.

User-approved merge apply rules:

- Apply only import runs with `import_mode = 'merge_by_user_approved_plan'`
  that contain an accepted Ticket 020 `mergePreview` snapshot in
  `dry_run_summary`.
- Refuse to apply while any accepted action remains
  `conflict_requires_decision`.
- For `create_new`, use the same create safeguards as create-only import:
  create compatible behaviors, schedule slots, and occurrences only when the
  validated plan can represent them in Cadence.
- For `map_to_existing`, write provenance mappings only. Do not overwrite local
  behavior, schedule, or occurrence fields except for the limited occurrence-note
  fill rules below.
- Append status events that are not already mapped or duplicated. Preserve
  `revises_event_id` when both the imported event and revision target have
  local mappings.
- Update occurrence current-status snapshots only after status events are
  appended and only when the imported event is the latest event by effective
  time, then recorded time, then stable id tie-breaker.
- Do not replace a local explicit high-confidence status decision with an
  ambiguous or lower-confidence imported status event.
- Applying the same accepted plan must be idempotent through
  `behaviorlog_import_record_mappings`.
- If apply fails after partial work, mark the import run `failed` with the
  failure message. Do not silently continue after inconsistent parent mappings.
- Note mappings use the imported note row id as `local_id`, not the attachment
  target id. This preserves provenance for behavior, occurrence, status-event,
  and review notes with one mapping contract.
- Occurrence-attached notes may fill `occurrences.note` only when the target
  occurrence has been created, mapped, or otherwise safely identified and the
  current local note is empty.
- If the local occurrence note is non-empty and differs from the imported note,
  apply still stores the passive imported note row but must not change
  `occurrences.note` unless a later explicit note-replacement decision model is
  accepted.
- Note imports must not update occurrence status fields, status-event history,
  reminder deliveries, analytics inputs, or adherence logic.
- Accepted intervention actions store passive `imported_interventions` rows and
  provenance mappings. They must not write `reminder_deliveries`, schedule,
  send, cancel, retry, claim reminders, or call providers.
- Do not write Context/Profile records, Analytics Profile records, optional
  CSV-only data, reminder deliveries, or provider side effects in this phase.

### `behaviorlog_import_runs`

This table is the auditable import ledger. It records BehaviorLog bundle and
schema metadata, manifest/fingerprint hashes, producer information, privacy
profile hints, the requested import mode, a dry-run summary snapshot, status,
and start/completion timestamps. It does not mean imported product records have
been written; `status = 'previewed'` only means the bundle was validated and
previewed.

Successful applies also retain `dry_run_summary.portability` version 1. It
contains validated standard configuration events, source Occurrence timezone
and lineage metadata, and the known Cadence category registry. Existing record
mappings connect external identities to local rows on re-export. The 256 KiB
UTF-8 limit rejects oversized metadata; it never truncates history. Preview
ledger rows omit this metadata. No raw archive, credentials, or notification
replay state is retained through this field.

Imported historical Occurrences keep null local configuration lineage unless
the source can prove it. Migration
`20260831001533_preserve_unknown_imported_configuration_lineage.sql` removes
the atomic import function's assignment of the current configuration to new
historical Occurrences. It does not rewrite existing user records.

`merge_preview` rows store the accepted bundle fingerprint, local-data
fingerprint, and combined preview fingerprint in `dry_run_summary`. A
create-only or user-approved merge apply must reference one persisted, accepted
`merge_preview` row through `accepted_preview_run_id` and retain that row's
combined preview fingerprint in `accepted_preview_fingerprint`. Before writing,
the service rechecks the submitted bundle and current local graph against all
three accepted fingerprints. It rejects unaccepted preview data, a missing or
mismatched preview run, an altered bundle, changed local data, or a recomputed
preview that no longer matches. The applied ledger row therefore preserves the
auditable relationship to the exact reviewed preview without storing raw bundle
contents.

`restore_preview` rows are read-only restore previews. Their `dry_run_summary`
stores the restore preview fingerprint, local-data fingerprint, bundle
fingerprint, non-restorable account/provider/browser fields, destructive action
counts, sensitivity warnings, status-history policy planning, and
machine-readable create/replace/archive/delete/keep/skip actions. A
`restore_preview` row must not imply product records were restored.

BehaviorLog restore preview is behavior-data portability only. It can preview
destructive changes to behaviors, schedule slots, occurrences, status events,
inline occurrence notes, passive imported notes, and passive imported
intervention history, but it does not restore auth identity, profile email,
browser permissions, push subscriptions, provider accounts, provider secrets, or
external provider state.

Destructive restore apply uses `import_mode = 'restore_apply'` and requires a
previous accepted `restore_preview` snapshot. The service must require a
matching preview fingerprint, matching local-data fingerprint, explicit typed
confirmation, a fresh-backup acknowledgement, high/restricted note
acknowledgement when relevant, and stale-preview refusal before any archive,
replace, or delete operation is allowed.

Restore apply uses the transaction-scoped
`public.apply_behaviorlog_restore(restore_payload jsonb)` database function.
The function runs under the authenticated user context, filters every archive,
delete, update, and insert by `auth.uid()`, and applies the prepared restore
payload in dependency order. This keeps destructive restore atomic at the
database statement/function boundary instead of using a long multi-call client
workflow. The function is callable by the `authenticated` role only, not
`anon`, and it keeps behavior upserts keyed by the Behavior `id` primary key.
Internal trigger helpers such as `public.handle_new_user()` and
`public.set_updated_at()` are not directly executable by app roles.

The restore payload may archive behaviors absent from the bundle, delete local
schedule slots, occurrences, status events when a replacement policy is
explicitly selected, inline occurrence notes, passive imported notes, and
passive imported interventions according to the accepted preview. It may upsert
BehaviorLog-represented behaviors, schedule slots, occurrences,
occurrence-status events, passive imported notes, and passive imported
interventions. It must not restore auth identity, profile email, browser
permissions, push subscriptions, provider accounts, provider secrets, or
external provider state. It must not call notification providers or processing
routes.

Restore preview and accepted-preview fingerprinting materialize the complete
owner-scoped local graph before planning. User Behaviors, Behavior schedules,
schedule slots, Occurrences, Occurrence status events, imported Notes,
BehaviorLog record mappings, and imported interventions use deterministic
PostgREST range pagination. Behavior schedule rows are read separately and
reassembled instead of relying on capped embedded-resource arrays. Status
events also batch large Occurrence-ID filters before restoring global order.
Each list rejects duplicate/non-advancing pages and fails above the shared
100,000-row absolute read ceiling. A page failure or ceiling failure aborts the
preview or fingerprint; the service never plans or applies from partial local
data.

### `behaviorlog_import_record_mappings`

Mapping rows connect external BehaviorLog record ids to local Cadence ids for a
single import run. The unique constraint makes repeated mapping inserts
idempotent for the same run, record type, and external id. The table supports
behavior, schedule, occurrence, status event, note, and intervention mappings so
later import phases can share one provenance contract. External ids are
BehaviorLog ids and may be non-UUID values; restore apply may map ids such as
`sch_<uuid>` to deterministic local UUID schedule-slot ids while preserving the
original external id here.

### `imported_notes`

`imported_notes` stores passive BehaviorLog note context for behavior,
occurrence, status-event, and review attachments. `target_local_id` points to
the local behavior, occurrence, or status-event row when one is safely known;
review notes may have no local target. Because the attachment is polymorphic,
the application service must only set `target_local_id` from resolver-approved
mappings and must not use notes for status, adherence, reminder, or analytics
calculations. Note mappings in `behaviorlog_import_record_mappings` point to
`imported_notes.id`. Import deduplication matches the external note id,
attachment type, and attachment external id across the account, not only the
current import run. Different attachment or body content is a merge conflict.

High and restricted sensitivity notes are allowed only after preview warnings
and explicit apply acknowledgement. AI-generated notes are skipped in v1.

### `imported_interventions`

`imported_interventions` stores passive BehaviorLog Intervention Profile
history. It records the BehaviorLog intervention id, external behavior and
occurrence ids, local behavior and occurrence ids when known, intervention type,
channel, delivery status, scheduled/sent timestamps, sanitized failure reason,
source metadata, and redaction indicators. It must not contain raw provider
secrets, raw push endpoints, subscription keys, recipient identifiers, message
bodies, or raw provider payloads.

Migration `20260831014424_preserve_behaviorlog_passive_intervention_values.sql`
retains all canonical BehaviorLog 0.3 passive channels and delivery states.
The canonical `planned` state still maps to the existing stored `pending`
value. Native observations use `other` and may record `delivered`; neither
delivery nor OS verification proves user reading. This migration changes only
the passive table's checks. Operational reminder channels, delivery states,
RLS policies, grants, and stored rows remain unchanged.

Rows are provenance and review context only. They do not create, schedule,
send, cancel, retry, claim, or otherwise mutate operational
`reminder_deliveries`. Intervention mappings in
`behaviorlog_import_record_mappings` point to `imported_interventions.id` and
make repeated accepted applies idempotent.

Imported intervention promotion is a separate opt-in workflow. It may convert
selected future pending reminder interventions into operational
`reminder_deliveries` only after explicit user selection and confirmation.
The promotion workflow must leave sent, failed, cancelled, dismissed, past,
ambiguous, unresolved-parent, resolved-occurrence, inactive-behavior,
disabled-channel, and current-setting-mismatched intervention rows as passive
history.

### `reminder_deliveries`

`import_run_id` and `imported_intervention_id` are nullable provenance fields
used only for explicit imported-intervention promotion. App-generated reminder
deliveries keep both fields null. Promoted deliveries must set both fields and
must still satisfy the normal idempotence key
`(occurrence_id, channel, scheduled_send_at)`, so promotion cannot create a
second operational delivery for the same occurrence/channel/send time.

Authenticated owner-scoped writes continue to plan pending deliveries, cancel
pending deliveries, and reactivate unclaimed cancelled deliveries (both
`resolveReminderDeliveryReconciliation` and
`reactivateCancelledReminderDeliveriesById` require
`processing_started_at IS NULL`). A before-update guard prevents
non-`service_role` callers from moving `sent` or `failed` deliveries back to
`pending`, or from clearing a non-null `processing_started_at`. Server-only
reminder processing retains the `service_role` exception for provider-result
recording and claim maintenance; worker completions (`markReminderDeliverySent`,
`markReminderDeliveryFailed`, and `cancelPendingReminderDeliveryById`) fence on
both `status = 'pending'` and the worker's claimed `processing_started_at`
token so stale or superseded workers cannot overwrite `sent`, `cancelled`, or
reclaimed deliveries (Ticket 429).

### `launch_rate_limits`

`launch_rate_limits` is operational account data. It stores no behavior text,
Note, request body, export content, IP address, recipient, endpoint, or billing
data. Authenticated clients may read only their own counter through RLS. They
cannot insert, update, or delete counters directly. The fixed, authenticated
`consume_launch_rate_limit` function owns atomic counter changes.

Ticket 067 defines `export_download` as six attempts in one 60-second window
per account across application instances and export formats. A denied attempt
does not start export reads or return a partial artifact. Account deletion
removes the counter through the Auth user cascade.

Ticket 308 adds `travel_home_lookup`: five Home lookups from the current location per
account in one 3,600-second window. The other actions keep six attempts per 60 seconds. The
counter stores no position, address or request body. A denied attempt makes no spend
reservation and no provider call.

### `push_subscriptions`

An active push endpoint belongs to at most one account. The database enforces
this with a partial unique index on `endpoint` where `active = true`, while the
existing `(user_id, endpoint)` constraint keeps a user's stored endpoint rows
idempotent. The ownership-hardening migration deactivates older active
duplicates for the same endpoint before creating the index, retaining the most
recently updated row as active.

Current-device readiness is not inferred from the browser alone. Cadence
compares the browser subscription's exact endpoint, `p256dh`, and `auth` key
material with an active row visible to the signed-in user through normal RLS.
If the browser holds a subscription that is not persisted for the current
account, the client unsubscribes that stale browser state before creating a
fresh subscription. If the fresh subscription cannot be persisted, the client
unsubscribes it and reports setup failure instead of reloading as enabled.

The browser status and registration API uses the ordinary authenticated
Supabase client. It does not use the service-role key or a privileged ownership
transfer function. A provider that reissues an endpoint still active for a
different account is rejected by the unique index; Cadence removes the new
browser subscription and the user can retry after the obsolete endpoint has
been deactivated. The prior owner's database row can remain active briefly, but
successful browser unsubscribe invalidates its provider endpoint, so it cannot
deliver to that browser. A later normal push attempt receives the provider's
gone/not-found response and uses the existing delivery cleanup to mark that row
inactive. If browser unsubscribe itself fails, Cadence refuses to create a new
subscription and the user can retry the existing Settings action after clearing
the obsolete subscription in browser/site settings.

Each account may have at most 20 active rows. The cap trigger takes a
transaction-scoped advisory lock derived from `user_id` when an active insert
or activation occurs. It keeps the registering row plus the 19 most recently
updated other active rows and deactivates older rows. The migration first applies the
same `updated_at`, `created_at`, and `id` ordering to any pre-existing excess.
This makes the 21st registration an LRU eviction and prevents concurrent
successful registrations from leaving more than 20 active rows.

Registration consumes the `push_subscription_registration` action in
`launch_rate_limits`. Its fixed policy allows six attempts per authenticated
account in one 60-second window. Sign out posts the current browser endpoint
when available and deactivates only the matching RLS-visible active row before
the local Auth session is cleared. A missing endpoint or missing row is a no-op.
Existing browser subscriptions need no stored client migration because
PushManager supplies their endpoint at submit time.

### Account deletion

Public launch includes an account deletion path from Settings. The current
implementation requires an export acknowledgement and typed confirmation. The
server then constructs and verifies a server-only Supabase service-role client,
hard-deletes the authenticated `auth.users` row, and attempts global sign-out
to clear the current cookie-backed session. Configuration, verification, and
deletion failures occur before sign-out, so the account and session remain
available for a recoverable error.

Hard deletion cascades through Supabase Auth session rows and prevents refresh.
Already-issued stateless access-token JWTs can remain valid until their `exp`
claim. Global sign-out cannot retroactively revoke those JWTs. Cadence relies on
the ownership cascades below and the configured JWT lifetime for that bounded
window.

Deletion removes user-owned hosted records through the existing `on delete
cascade` ownership graph. Until a detailed retention policy is adopted, the
product posture is:

- retain user data while the account exists,
- delete user-owned records on account deletion,
- do not expose routine admin access to user behavior content,
- avoid sending sensitive behavior content to monitoring tools.

The first public-launch monitoring implementation reports privacy-safe
structured runtime events only. Monitoring context may include route names,
methods, coarse event names, and numeric counts. It must not include behavior
titles, behavior descriptions, occurrence notes, account emails, raw push
endpoints, subscription keys, provider secrets, tokens, request bodies, uploaded
BehaviorLog bundles, or reminder message bodies.

## RLS requirements

For every user-owned table:

- Select only where `user_id = auth.uid()`
- Insert only where `user_id = auth.uid()`
- Update only where `user_id = auth.uid()`
- Delete only where `user_id = auth.uid()`

Exceptions: `occurrence_status_events`, `behavior_definition_events`, and
`behavior_configuration_events` are append-only. Configuration and definition
history inserts use history-aware RPCs; authenticated clients receive select
only on configuration history and no direct mutation grant. Database cascades
may still remove events with their owning occurrence, Behavior, or account.

`launch_rate_limits` allows authenticated owner-scoped select only. Its
`SECURITY DEFINER` consume function checks `auth.uid()`, accepts only the fixed
`export_download` action, pins an empty `search_path`, and is executable by
`authenticated` only. `public` and `anon` execute privileges are revoked.

For `profiles`, use `id = auth.uid()` because the primary key is the
authenticated user's id. RLS still owns row visibility, while grants limit
authenticated profile mutation to the `timezone` column. Auth trigger
functions, not the authenticated Data API role, own profile creation and email
synchronization.

Normal app code should use the authenticated user context.

Do not expose the service-role key to client-side code.

Service-role access is reserved for narrow server-only maintenance,
scheduled-processing, or deletion workflows. It must not become the normal path
for user-facing reads or writes.

OAuth and integration records (Ticket 222) live in the non-exposed
`cadence_oauth_private` schema. Its tables enable RLS and grant nothing to
`public`, `anon`, `authenticated`, or `service_role`. The only new
service-role boundary is the token-endpoint function set: client registration
and lookup, code exchange, refresh rotation, access-token verification, token
revocation, OAuth rate limits, retention purge, and the incident revoke-all
function. Those functions read and write only OAuth records, never Cadence
product rows. Consent, Connected apps, and integration bookkeeping functions
are `authenticated`-only and check `auth.uid()`. Integration operations reach
product data through the user's RLS with the internal token from Ticket 223.
See [OAuth and integration persistence](#oauth-and-integration-persistence-ticket-222).

`travel_leave_reminder_settings` has no delete policy or grant; turning reminders off
is an update. Its service-role access is the column-level select described under
[Leave reminders](#leave-reminders-ticket-275), the leave reminder job's one
cross-account read.

## Abuse and public-product protections

Before broad public launch, add standard protections around sensitive routes
and account creation:

- provider-level auth abuse protection where available,
- route/action validation for all mutations,
- practical rate limiting for public or secret-protected endpoints,
- a static RLS policy registry test covering every user-owned table,
- a repeatable multi-user RLS smoke command for local or hosted Supabase,
- monitoring that avoids sensitive behavior payloads,
- clear secret ownership for Supabase, Sequenzy, VAPID, and cron/process
  secrets.

Run `npm run smoke:rls` against the intended Supabase target when performing
hosted many-independent-user QA. The command creates two temporary auth users
with service-role access for setup and cleanup, then signs in through ordinary
publishable-key clients to verify that one user cannot read, insert, or update
another user's profile/category/behavior rows.

## Behavior edits and occurrence preservation

When a behavior changes:

- Unresolved occurrences strictly after the injected current instant may be
  regenerated.
- An unresolved occurrence with a non-empty note or any time session is
  preserved, even when it is scheduled in the future and the new schedule no
  longer produces it.
- Status history alone does not preserve one (D39, the scheduler wins). A future
  scheduled Occurrence that was marked and then set back to Unresolved, with no Note
  and no time session, is removed with its status events when the new schedule no
  longer produces it. Generation decides this with the clock, on the web and on the Mac,
  and removes only rows still in the future. Account sync carries the decision and reads
  no clock (see "Account sync apply" below and D39); status history still protects
  resolved and opportunity Occurrences everywhere, and past Occurrences from generation.
- Unresolved occurrences scheduled at or before the injected current instant
  are preserved. Same-day preserved occurrences remain Unresolved until the
  user decides them.
- Past occurrences are preserved.
- Resolved occurrences are preserved.
- Archived behaviors generate no new occurrences.
- Occurrences preserve schedule snapshots so historical rows still display the
  time or range that existed when they were generated.
- Existing null-lineage Occurrences remain null. Linked future unprotected
  same-identity Occurrences may advance to the new current configuration event.
- The final fresh-state write takes the same per-user advisory lock as Behavior
  configuration writers. It verifies the exact Behavior/current-event set and
  the planning-start sync-state existence/version. Every sync-state update
  increments `state_version`. A concurrent revision, occurrence-only
  import/restore, or zero-Behavior timezone change cannot clear a newer stale
  marker.

## Occurrence uniqueness

Columns, types, defaults and indexes: `supabase/migrations/` and the generated `lib/db/database.types.ts`.

The schedule identity covers scheduled rows only, so an opportunity Occurrence never
blocks a planned one. Generation names the index with
`on conflict (...) where origin = 'scheduled'`.

`schedule_range_identity` is a stored generated integer. Exact entries use
`-1`; ranges use the end time expressed as microseconds after midnight. This
keeps exact `00:00` and ranges ending at `00:00` distinct while giving
PostgREST a real conflict-target column. Occurrence generation must be
idempotent.

The `(user_id, id, behavior_id)` uniqueness constraint exists so status events
can enforce same-user ownership for their occurrence and behavior snapshot.

## Occurrence command contract (Ticket 408, IOS-190c)

Every Occurrence write command in `packages/core/src/services/occurrence.service.ts` (status,
routine-slot status, "Done at", "Why not done", Note, and time-session start and stop) accepts,
on the web (`lib/services/occurrence.service.ts`) and in the local runtime
(`packages/local-runtime/src/occurrence-store.ts`) alike:

- `commandId`, chosen by the caller (a UUID; the Mac's store requires one). With a command
  ledger (`OccurrenceCommandLedger` in `packages/core/src/data-store.ts`), a command that
  committed is recorded with a fingerprint of what the caller asked (never the time it asked).
  Replaying the same `commandId` with the same request returns the original outcome and writes
  nothing; the same `commandId` with another request is refused. Two concurrent calls with one
  `commandId` make one write. The id also reaches the store's commit, so a store that keeps
  writes by id never applies one command twice.
- The state the caller last saw: `expectedStatus` and `expectedLatestEventId` (null: no status
  event yet) for status and mark details, `expectedSessionId` (null: none running) for time
  sessions, `expectedNote` for the Note (required, as before). A stored state that differs
  refuses the command and writes nothing; so does the store's own compare-and-set when the row
  changed between the read and the commit. For time sessions the write targets the session that
  was checked: a session that replaced it before the write is a `session_changed` conflict, so
  Stop never stops a session the caller did not see.

A refusal is an `OccurrenceCommandConflict` (an `Error`) with `code` (`status_changed`,
`latest_event_changed`, `session_changed`, `note_changed`, `command_reused`), `expected` and
`actual`. Its message is an existing text: "Occurrence status changed. Review the latest status
and try again." for status, latest-event and session conflicts, "This note changed elsewhere.
Review the latest note before saving again." for the Note, and "The mutation ID was already used
for a different plan." for a reused id. Today's callers pass no `commandId` and only the
expectations they passed before, so they behave as before; no UI changed.

Where replay is kept:

- **Cadence for Mac**: the `commandId` is the write's `mutationId`, and `mutation_outbox` keeps
  every write by id, so a command never writes twice, including after a restart (the store
  refuses the second request with the text above, as a `command_reused` conflict). The store
  keeps the ledger (`occurrence_command_ledger`, SQLite schema 34, Ticket 414;
  `docs/DESKTOP_DATA_MODEL.md`), so the original outcome is returned after a restart too. The
  record is written after the write commits: a quit between the two leaves the write without a
  record, and its replay is refused by the outbox, never applied twice.
- **Web**: no hosted ledger exists yet, so `commandId` replays only with a ledger passed by the
  caller. Without one, a repeated command is refused by its expectations (a status replay with
  `expectedLatestEventId` sees the event it wrote) instead of being applied twice. A durable web
  ledger needs a hosted table and a migration (not part of Ticket 408).

## Database functions

### `public.read_account_sync_snapshot()` and `public.apply_account_sync_plan(jsonb)`

`read_account_sync_snapshot` is a stable `SECURITY INVOKER` authenticated read.
It preserves ordinary owner RLS and returns one canonical typed snapshot.
Canonical object keys and entity kind/ID pairs use explicit `COLLATE "C"` byte order.
Clients use matching Unicode code-point order and half-even microsecond rounding.

Migration `20260911031421_accelerate_account_sync_canonical_json.sql` replaces
the recursive SQL fingerprint serializer with PL/pgSQL branch queries. It keeps
the same JSON bytes, text return type, immutable/invoker properties, empty search
path, and existing execution grants. No table or generated TypeScript type changes.
The SQL smoke check at `tests/sql/account-sync-canonical-smoke.sql` compares the
prior algorithm with nested, escaped, Unicode, numeric, and large synthetic input.

`apply_account_sync_plan` verifies `auth.uid()`, exact payload fields, bounds,
canonical fingerprints, the current hosted snapshot, zero unresolved
conflicts, row preconditions, and idempotency before applying any write. It
uses the existing owner-validating BehaviorLog restore boundary for graph,
history, provenance, and protected-Occurrence changes. It applies profile
timezone and reminder-delivery supplemental writes with compare-and-swap
checks. A profile timezone change must leave every Behavior that is active
before and after the plan in the new timezone. Its upsert carries that timezone,
or it has no upsert and already uses it. An upsert that archives a Behavior also
satisfies the rule, and archived Behaviors need no write: they keep their
historical timezone. Migration
`20261027221625_account_sync_active_behavior_timezones.sql` set this rule. The
earlier rule required a timezone upsert for every Behavior, archived ones
included, so each sync of a timezone change failed on an account with an
archived Behavior (0.1.6 release finding F1).
`tests/sql/account-sync-active-behavior-timezone-smoke.sql` covers contracts 1
and 2. The product writes and immutable receipt share one transaction. Public,
anonymous, and service-role execution remain revoked; only `authenticated` may
execute it. This narrow `SECURITY DEFINER` boundary avoids granting direct
authenticated writes to protected history and graph tables.

### Account sync apply order and routine checks (Ticket 402)

Migration `20261210165213_hosted_account_sync_fixes.sql` fixes the hosted side of the
sync chaos simulator bugs B2, B4, B7, B27, B29, B30 and B37
(`docs/qa/2026-12-09-sync-chaos-simulator.md`). No contract, snapshot shape or
signature changes; contracts 8 to 13 keep their plans.

- **Final states only (B4).** `behavior_schedule_slots_schedule_start_time_key` and
  `occurrences_schedule_identity_key` stay non-deferrable unique indexes, because
  Occurrence generation names the second one in `on conflict`. The apply instead
  deletes the planned reminders, Occurrences and schedule times before its first
  upsert (every guard has already run), then parks each existing time or Occurrence
  whose identity the plan moves at a distinct sub-second start time no whole-minute
  schedule uses, then upserts the final values. Swapping two times, shifting every
  time, or End now then Start again offline no longer passes through a duplicate.
- **Dependency order inside a kind (B7).** Within one kind the upserts run by their
  depth in the plan's own reference chain, then by id
  (`cadence_private.account_sync_upsert_depths`): a status correction after the event
  it revises (`revises_event_id`), an applied import run after the preview it accepted
  (`accepted_preview_run_id`). Both foreign keys stay non-deferrable.
- **Routine checks on schedule rows (B27).** The routine check is
  `cadence_private.verify_behavior_routine(user, behavior)`. Besides the Behavior
  trigger, deferred constraint triggers on `behavior_schedule_slots` (Behavior,
  schedule, kind, preset, start and end) and `behavior_schedules` (Behavior,
  recurrence) run it for the owning Behavior on the committed state, so a plan that
  changes only times cannot leave a follower and its shared time apart. The Behavior
  trigger also watches `active` and `timezone`.
- **Permanent conflicts (B29).** "A selected shared time changed before this child was
  saved." and "The shared time and its followers must be updated together." raise
  `P0001`, never `40001`, which PostgREST retries until the gateway times out.
- **Archived steps (B37).** `selected_schedule_matches` treats an archived step as
  matching: a timezone change moves active Behaviors only, so an archived step keeps
  its historical zone. Restoring it checks it again.

Fixture: `tests/sql/ticket-402-hosted-sync-fixes.sql`. Hosted state (2026-12-10): not
pushed to the hosted database; awaiting the owner.

### Account sync merge rules (Ticket 405)

`resolveAccountSync` (`packages/core/src/resolvers/account-sync.resolver.ts`) closes the
merge half of the remaining sync chaos simulator bugs
(`docs/qa/2026-12-09-sync-chaos-simulator.md`). The merge stays pure: no I/O, no clock,
and results do not depend on input, key or locale order. No synced field or kind changes,
but the meaning does: a reviewed answer may leave both branches of one Occurrence's
status history on the account, and a time session deletion syncs. A contract 13 Mac
refuses the first and writes a reset session back, so this is a breaking change
(`docs/DESKTOP_DATA_MODEL.md`, "Sync contract"): `ACCOUNT_SYNC_CONTRACT` became 14 (15
since Ticket 410, which raises no floor) and the
migration raises `account_sync_min_writer_contract()` to 14 (row rule
`status_event`/`branched_history`, which hides nothing). Once the owner pushes the
migration, Mac builds below contract 14 show "Update Cadence", so the contract 14 Mac
release must be available first. A build below the floor can never complete a sync round
(every round ends in `apply_account_sync_plan`, and local writes apply only after it); a
first link answered with "ignore" needed only the read and is now refused too, because
every later sync of that build would fail. So
`read_account_sync_snapshot` refuses contracts below `account_sync_min_writer_contract()`
too, with the same message ("Update Cadence before synchronizing account data.",
`22023`); that includes the pre-contract read with no argument. Without it, a contract 13
Mac reading branched status history fails while planning with "The hosted account
snapshot contains branched status history." The older projections stay in
`project_account_sync_snapshot`, covered by the SQL fixtures.

- **Delete semantics (B6).** The merge and a reviewed answer follow the databases: a
  removed time entry leaves its Occurrences with a null time entry and no captured
  lineage (`ON DELETE SET NULL`), a removed schedule takes its time entries, a removed
  Occurrence takes its status events and time sessions, and an imported intervention
  loses a removed Occurrence or Behavior. A missing parent no longer stops a sync. The
  Mac's apply expects the null its own foreign key leaves on an imported intervention
  whose Occurrence the same plan deletes. When both copies cleared an Occurrence's
  removed time and only one also moved it, the moved copy holds both changes.
- **Protected Occurrences (B25, B30).** An Occurrence with a Note, a mark, tracked time,
  or (for an opportunity Occurrence) status history that one side removed stays, with
  no review, because neither store deletes it. Status history alone does not protect
  a scheduled Occurrence (D39): an Unresolved, scheduled Occurrence with no Note and no
  time session that one side's generation removed stays removed. The account's plan
  carries only the Occurrence delete (Postgres cascades its events); the Mac's plan
  lists every status event too.
- **Duplicate scheduled Occurrences (B8).** Copies of one schedule identity become one:
  the copy that holds data stays, else a copy edited since the last sync, else the
  account's, else the lowest id. A copy edited
  on one side that the other side regenerated under a new id (End now, Start again)
  stays. Two copies that both hold data are one Occurrence (Ticket 412, below).
- **Duplicate scheduled Occurrences that both hold data (Ticket 412).** When this copy
  holds a scheduled Occurrence the account holds under another id (one schedule identity:
  Behavior, local date, start time, range end) and both copies hold data (a mark, a Note,
  tracked time, status history, or a row pointing to it), the schedule identity index
  admits one, so they are one Occurrence. The account's copy stays (the merge runs on a
  Mac against the account, which holds one copy of each identity, so the account's copy
  always exists). Before the merge this copy's twin is rewritten as the kept row: the
  twin's status, completion time, mark time, Note and `updated_at` go onto the account's
  row; the generated schedule and lineage are the account's. Every row that points to the
  twin moves to the kept id with its own id unchanged: status events, time sessions,
  reminders, imported interventions and Notes (`target_local_id`), read-only connector
  matches and moves, the completion place label (whose id is the Occurrence's) and Note
  shortcut exclusions. The account admits one reminder per Occurrence, channel and send
  time. When the account's copy already holds one there, the twin's moves and the
  account's leaves only if the twin's is further along (not pending, or claimed, sent or
  imported) and the account's is a plain pending one (pending, unclaimed, unsent, not
  imported: one the account regenerates, Ticket 405). The account deletes its pending row
  before the moved one arrives. In every other collision the twin's leaves. Import mappings keep the twin's id (append-only provenance). With no baseline row
  for either copy, the common ancestor is the account's row as generated (Unresolved, no
  Note), so the ordinary rules decide: a group one side changed is kept, equal first marks
  are one history with no review, divergent marks are the B10 review on the kept
  Occurrence (its answer keeps every event and appends the correction), two different
  Notes are the ordinary review, all tracked time stays and one running session survives
  (B20). Nothing a person entered is deleted. The twin's events arrive on the kept
  Occurrence unchanged, so it can hold two first marks (two roots), which is the branched
  history contract 14 already admits; each predecessor link stays inside its own chain.
  The account never deletes a twin, so Postgres needs no change; the Mac deletes its twin
  only when nothing it holds is lost in that plan: every status event, time session and
  imported intervention moves to the kept Occurrence of the same identity, a Note reaches
  the kept row, and so does a resolved status unless the twin's status history moves with it
  (`docs/DESKTOP_DATA_MODEL.md`). A Mac that already holds only the
  account's copy just receives the moved rows.
- **Status history (B9, B10).** A branch the account already holds and the Mac adds
  nothing to is taken as it is, so a pair of equal marks one Mac merged never stops
  another Mac. Divergent marks or corrections are a review on the Occurrence. The
  answer decides the status only: every other group of the row one side alone changed
  (a Note the other side added) stays, also when both sides added the Occurrence (each
  group then starts empty). It keeps every event (history is append-only) and
  appends a correction to the chosen status at each branch that ends elsewhere, with a
  deterministic id: `explicit_user_correction` (the status is the person's answer),
  `system_generated` capture, `reason_code` `account_sync_merge`. A connector match counts
  only a manual Completed mark, so it does not attach to a Completed the review chose.
- **Field groups (B16, B17, B26).** A Behavior merges by group: definition (title and
  description), its place in a group (parent, inheritance and routine schedule), its
  sub-behavior position, and every other configuration field together. An Occurrence
  merges its status, its Note, its generated schedule with lineage, and each other
  field. A group changed on one side takes that side's values; a group changed on both
  sides to different values is a review, and its answer decides only that group. An
  Occurrence's lineage alone follows the configuration the Behavior's merge keeps, and
  an Unresolved Occurrence pointing at a configuration event one side made since the
  baseline moves to the configuration the merged Behavior keeps, so no Occurrence
  points at the losing configuration.
- **History events the merge writes (B11, B14, B16, B17, B18).** The account accepts a
  Behavior's definition or configuration change only with its history event. When the
  merged Behavior differs from the account's copy (or, for a Behavior new to the
  account, from the Mac's) and no copy brought an event that describes the merged row
  (the latest definition event's next title and description; the current configuration
  event, written by a copy whose configuration equals the merged one), the merge writes it: a
  `system` definition event, or a `system` configuration revision built by the same
  snapshot rules the web and the Mac use, with `reason_code` `account_sync_merge`. Its
  id and recorded time derive from the rows (one microsecond after the latest time the
  Behavior or its history records), so every device plans the same event.
- **Profile timezone (B11).** When the merged profile timezone differs from any copy's
  (baseline, Mac or account), every active merged Behavior ends in the merged profile
  zone, with its configuration event, whatever the merge or an answer took for it (a row
  the other side added or edited in the old zone, a step restored there). An active
  Behavior's zone is the profile's (`docs/DATETIME_STRATEGY.md`), and the account refuses
  a plan that leaves one behind. Archived Behaviors keep their zone. As in
  `planProfileTimezoneChange` (rule T1), an end or pause start that already happened is
  re-expressed in the new zone so its moment stays, and one still to come keeps its wall
  clock; "already" is judged at the latest time the rows record (the profile's
  `updated_at` or the Behavior's history), never a clock. A top-level Behavior the other
  side restored in the old zone moves the same way. The merge does not regenerate
  Occurrences, set the stale sync marker or supersede today's moves. The web's next
  generation (Timeline load or the reminder job) regenerates the moved Behavior's future
  Unresolved Occurrences in the new zone, and the next sync carries them to the Mac (the
  Mac's own generation leaves existing rows as they are); until then both stores show the
  old-zone times. Today's moves are not superseded by a merged timezone change.
- **Groups (B18, B27, B28).** A Behavior the merge leaves both under a parent and leading
  a group, and a routine whose followers no longer mirror the parent times they follow
  (or whose parent names a time it lacks), is a review on that Behavior or parent. So is
  an archived parent with an active sub-behavior the merge newly pairs with it (one side
  archived the parent while the other linked the step). The answer takes the Behavior's
  group (its sub-behaviors' places in it, the schedules and times of the Behavior and its
  sub-behaviors, and their clean generated Occurrences: Unresolved, no Note, nothing but
  reminders referring to them) from the chosen side, which its own store kept
  consistent, with any row those reference. Every other group of a sub-behavior merges as
  usual: a rename or reminder only the other side made stays, and a group both sides
  changed is that sub-behavior's own review. An answer that would keep the other side's
  link while taking the chosen side's times takes the chosen side's link. A sub-behavior the chosen side never held stays,
  unlinked, with its own times. A later answer never carries back a time or schedule of
  a group an answer took, or of a follower; the row that named it loses the reference.
- **Times and positions (B19, B35, B36).** The same time added to one schedule on both
  sides is one time: the copy the baseline held stays, else the account's, else the
  lowest id, and Occurrences of a dropped copy, a parent's named time and a follower's
  selection move to the kept one. Two copies at one start time that differ in kind, end
  or preset are a review on the Behavior, whose answer takes the chosen side's times. The
  group checks run on the graph after these rules. Times of one
  schedule and schedules of one Behavior keep unique positions: where two merged rows
  share one, a row both copies hold keeps it and the other moves to the next free
  position. Following a parent whose stored times still share a position numbers the
  copied times by their order.
- **Time tracking (B20, B21).** One running session per Occurrence survives: the session
  with the greatest id keeps running, and each other one stops where it starts (both
  applies write same-kind upserts in id order). Reset tracked time deletes sessions, and
  the deletion syncs: migration `20261210180833_account_sync_time_session_deletes.sql`
  removes `time_session` from `apply_account_sync_plan`'s protected deletes, and a
  session edited on the other side meanwhile is a review. An Occurrence with a time
  session still refuses deletion.
- **What the account does to a written row.** The plan predicts the rows the account
  stores, since the account refuses a result that differs from the accepted merge. An
  update that changes an Occurrence's schedule columns clears its captured lineage
  (`clear_occurrence_configuration_lineage`) and the apply restores only the Behavior's
  current configuration event, so a moved Occurrence keeps its lineage only when that is
  the current event. A Behavior detached from the parent the account's copy has gets no
  inheritance, position 0 and no selection of the parent's times
  (`normalize_behavior_parent_link`). When a Behavior has schedules and the merge leaves
  its configuration snapshot equal to the account's, the legacy mirror columns
  (`recurrence_rule`, `scheduled_time`, derived from the schedules) keep the account's
  values: a store derived them differently, and the account accepts a configuration column
  change only with a configuration event. No other column is reverted.
- **Behavior metadata outside configuration history.** The default duration, archive
  notes and the automatic-archive marker are not in the configuration snapshot, and the
  web saves them without a configuration event (Tickets 125, 142–143). They merge with the
  rest of the Behavior's configuration group, and the account's history check in
  `apply_account_sync_plan` no longer requires an event for them (migration
  `20261210180833`). Before, a Mac edit of the default duration alone stopped every sync.
- **Regenerated reminders.** A pending reminder nothing has claimed, sent or imported is
  a plan, not history. When one side replaced it with a new pending row at the same
  Occurrence, channel and send time (the Occurrence stays there) and the other side left
  the old row as it was, the old row leaves too: the account admits one reminder per
  Occurrence, channel and send time. Both stores accept that delete without the
  Occurrence: the Mac's apply and, in migration
  `20261210180833_account_sync_time_session_deletes.sql`, `apply_account_sync_plan`
  (its guard "A reminder can be deleted only with its Occurrence." now exempts such a
  row). Without a replacement, a reminder one side removed still comes back, and a
  claimed, sent, failed or cancelled reminder still leaves only with its Occurrence. The
  store guards are deliberately wider than the merge: they accept any pending, unclaimed,
  unsent, non-imported reminder leaving alone, because such a row holds nothing a person
  made and the merge decides when it leaves. The `error` column is not consulted: the
  reminder job records a failure as `failed`, and re-arming a reminder clears its error,
  so a pending row is a plan whatever its error says.
- **Reviewed answers that move a step.** An answer that settles a step's place takes the
  group of each parent it names from the chosen side, unless the parent has an answer of
  its own; a parent only the other side has stays as that side made it. Where an answer
  leaves an Unresolved Occurrence unchanged and only delete semantics cleared its removed
  time on that side, it follows the other side's deletion.

Fixture: `tests/sql/ticket-405-time-session-deletes.sql`. Hosted state (2026-12-10): not
pushed to the hosted database; awaiting the owner.

### Account sync contracts (October 27, 2026)

Migration `20261027120000_account_sync_contracts.sql` adds contract
versioning. A contract is the snapshot shape one client build understands.
Plan: `docs/plans/2026-10-27-sync-compatibility.md`. Applied to hosted on October 27,
2026.

- `cadence_private.account_sync_contract_additions(contract, kind, field,
  default_value)` lists what each contract after 1 adds. Contract 4 adds one row
  of an existing kind instead, in `cadence_private.account_sync_contract_rows`
  (see "Day-note shortcut pool (Ticket 292)"). A row with no `field`
  adds a whole entity kind. Each added field has a `default_value`, which is used
  when no stored value exists. Contract 1 is the desktop 0.1.5 shape (SQLite
  schema 18). Contract 2 adds five Ticket 217 travel-habit profile keys and the
  four Ticket 216 place-label kinds.
- `cadence_private.account_sync_snapshot()` is the full snapshot that the public
  reader used to return.
- `cadence_private.project_account_sync_snapshot(snapshot, contract)` removes
  later kinds and fields and recomputes the fingerprint over the result.
- `public.read_account_sync_snapshot(contract integer)` returns that
  projection. The no-argument form returns contract 1 for builds that predate
  contracts.
- `apply_account_sync_plan` accepts an optional numeric `contract` payload field.
  A missing field means contract 1. It projects the hosted, merged and receipt
  fingerprints to that contract. For an older contract, it rejects writes to later
  kinds or fields. It fills each upsert's `value` and each write's object `expected`
  with the stored value of every hidden field, or that field's default. This
  includes compare-and-set checks for permitted deletes. Old inserts receive
  registered defaults; old updates retain hidden values. Existing protected-row
  and append-only-history rules still apply. A null or out-of-range read contract
  is refused. A write contract above
  `account_sync_current_contract()` is refused. A contract below
  `account_sync_min_writer_contract()` (now 1) gets "Update Cadence".

`tests/sql/account-sync-contract-smoke.sql` freezes the contract 2 columns of
every synced table. It fails when a column is added without a registry entry and
default. `tests/desktop-account-sync-adapter.test.ts` keeps `ACCOUNT_SYNC_CONTRACT` equal
to the newest registered contract.

The client includes its contract in the idempotency key. Identical projected
snapshots under two contracts therefore cannot collide with receipts whose request
fingerprints include different contract fields. Existing contract-1 receipt keys
remain valid for the published 0.1.5 client.

`tests/sql/account-sync-contract-write-smoke.sql` exercises the no-argument 0.1.5
profile, later-field/kind rejection, hidden-habit preservation, projected receipt
replay, populated hidden settings/markers and account isolation. A rolled-back contract-3 Category column verifies
old inserts, updates and deletes, plus rejection and replanning after a concurrent
row revision. Neither fixture changes the deployed registry.

Projection does not disable product lifecycle rules. For example, an older client
changing a Completed Occurrence to another status still removes its completion
place label through the existing trigger. The compatibility guarantee preserves
unknown data during unrelated writes; it does not retain labels that became invalid.

The apply boundary serializes plans per account and locks each written entity
identity before its ownership check. Immutable receipts retain fingerprints,
not duplicated account snapshots. A replay reconstructs its response only
while the receipt result still matches the current hosted snapshot; otherwise,
the client must replan.

### Account sync change index and delta rounds (Ticket 410, D40)

Migrations `20261213120000_account_sync_change_index.sql` (A) and
`20261213130000_account_sync_delta_contract_15.sql` (B) let a device read only what changed
since its last sync. Design: `docs/plans/2026-12-10-incremental-delta-sync.md`. Part A of
Ticket 410 adds the hosted side; until part C the Mac runs full rounds at contract 15 and
ignores the cursor.

**Change index (A).** All tables are in `cadence_private`; authenticated callers may select
their own head and change rows, and nothing else.

- `account_sync_heads(user_id, epoch, seq, last_xact, floor)`: one per profile (created by the
  `account_sync_create_head` row trigger on `profiles`; Migration A creates one for every
  existing profile and backfills nothing else). `seq` is the account's last committed change;
  `epoch` changes on a forced resync; `floor` is the lowest cursor a delta read still serves.
- `account_sync_changes(user_id, kind, entity_id, seq, deleted, changed_at)`: one row per
  snapshot key with its latest change, keyed `(user_id, kind, entity_id)`, indexed on
  `(user_id, seq)`. The profile is one key, `('profile', 'profile')`, written from `profiles`
  and `travel_settings`.
- `account_sync_pending` and `account_sync_staged_keys`: unlogged per-transaction staging.
- `account_sync_rule_controls(rule, controlling_kind, dependent_kind)`: for each contract row
  rule, the kind whose rows decide a dependent row's visibility (null: the rule reads only
  the row itself). A staged change to a controlling kind marks every row of the dependent
  kind, but only for rules that hide something from a delta reader (contract 16 and later);
  none does today. `tests/sql/account-sync-delta-smoke.sql` fails when a row rule has no row
  here.

Each of the 26 synced tables (the 24 kind tables, `profiles` and `travel_settings`) has three
statement triggers with transition tables (`account_sync_stage_insert`, `_update`, `_delete`):
78, plus the profile head trigger and the deferred constraint trigger
`account_sync_assign_seq` on `account_sync_pending`, 80 in all. A statement stages the keys
whose row changed (an update that changes only a noise column stages nothing: on `profiles`
`email`, `display_name`, `created_at`, `updated_at`; on `travel_settings` `created_at`,
`preparation_changed_at`; on `occurrences` the generated `effective_start_at` and
`effective_end_at`; on `behavior_source_links` `selector_keys` and `account_digest`; on
`occurrence_source_matches` the unsynchronized match columns; on `occurrence_moves`
`client_ref`, `idempotency_key`, `request_hash`, `proposal_id`). At the transaction's last
deferred event, `account_sync_assign_seq` locks the heads of every staged account in
`user_id` order, takes one `seq` per account per transaction (a later deferred write in the
same transaction reuses it through `last_xact`), upserts the change rows and clears the
staging. Heads are held only for the commit phase, so commit order is `seq` order and no new
lock cycle exists. No writer changed: web, MCP, imports, restore, crons and
`apply_account_sync_plan` write ordinary SQL. `account_sync_snapshot()` now projects through
`account_sync_project_rows(kind, ids)` with byte-identical output, which the delta read reuses.

`account_sync_force_resync(user_id)` and `account_sync_force_resync_all()` give an account a
new epoch with `floor = seq`, so every device runs one full round (docs/SUPABASE_WORKFLOW.md
says when). `public.purge_account_sync_tombstones(p_max_users)` (service role only) deletes
change rows of deleted keys older than 90 days (SYNC-01) for at most `p_max_users` accounts
(1 to 1,000) and raises their floors; the daily maintenance route
(`app/api/occurrences/sync/route.ts`, `runAccountSyncMaintenance`) calls it in batches of
100 accounts until it returns 0, at most 50 times a run. Account deletion removes the head
and its change rows by cascade.

**Delta read and apply (B), contract 15.** Contract 15 adds no field, kind or fixed row: it
registers the row rule `(15, 'profile', 'delta_cursor')`, which hides nothing, and its
control row. The writer floor stays 14, and contracts 8 to 14 read and write exactly as
before.

- `read_account_sync_snapshot(15)` adds `"cursor": {"epoch", "seq"}`, read from the head in
  the same statement as the rows.
- `public.read_account_sync_changes(p_contract, p_epoch, p_after, p_max_rows)` (authenticated,
  contract 15 and later) returns the caller's change rows after `p_after` in `seq` order,
  projected with the full snapshot's per-kind code. Pages hold 2,000 rows by default and
  5,000 at most (SYNC-05) and never split one transaction's rows. Another epoch, or a cursor
  below the floor or above the head, answers `resync_required`; a single transaction above
  10,000 rows (SYNC-06) or a page over 16 MiB answers `too_large`. The runtime turns either
  into a full round. Kinds and fixed rows the reader's contract does not know are omitted; a
  deleted row, or one a data-dependent row rule hides, is a tombstone (`value` null).
- `public.read_account_sync_digest(p_contract)` returns the head and the XOR of the projected
  snapshot's row hashes (`cadence_private.account_sync_row_hash`, the same term as
  TypeScript's `accountSyncRowHash`; vectors in `tests/fixtures/account-sync-row-hash-vectors.json`).
- `apply_account_sync_plan` accepts `"mode": "delta"` with `epoch`, `baseCursor` and the sorted
  `workingKeys`. It reads the head and the working set's rows in one statement: another
  epoch, or rows that differ from `hostedFingerprint` at the device's cursor, refuse with
  "The hosted account changed during synchronization." and the hint `account_sync_force_full`;
  a head that moved past the cursor refuses with the same message and no hint (the device
  reads the delta and replans). After the writes it runs the commit-time step at once
  (`set constraints all immediate`): its own `seq` must be `baseCursor + 1` and every key it
  touched must be a working key, else it refuses (a cascade or product trigger wrote outside
  the working set: hint `account_sync_force_full`). Working rows that then differ from the
  merge (a deferred product trigger wrote one) refuse with the same hint. The reply carries
  the touched rows and the new cursor instead of the whole snapshot, and the receipt stores
  it whole, so a replay returns it unchanged.
- A full apply at 15 checks the merge, as contracts 8 to 14 do, against the snapshot it reads
  with the head in one statement **before** the deferred triggers run, and replies with that
  snapshot. Its cursor is its own `seq` when that is the head plus one and every row the
  `seq` carries projects as in the reply; otherwise it is that head, and the device's next
  delta read carries the rows a deferred trigger wrote (`verify_behavior_routine` filling a
  parent's default shared times when a written child's parent has none) as hosted changes.
  The receipt stores no cursor.
- `account_sync_apply_receipts` gains `mode` (`full` or `delta`), `base_cursor` and
  `result_cursor`.

**Hosted product triggers that write synced rows.** A delta apply whose writes fire one of
these may write outside the working set; it then refuses with `account_sync_force_full` and
the device runs a full round, as designed (§4.4):

| Trigger | On | Writes |
|---|---|---|
| `on_auth_user_created` (`handle_new_user`) | `auth.users` insert | `profiles`, `categories` |
| `on_auth_user_email_updated` (`sync_profile_email_from_auth_user`) | `auth.users` update | `profiles.email` (a noise column: stages nothing) |
| `profiles_create_default_travel_settings` | `profiles` insert | `travel_settings` |
| `supersede_moves_on_timezone_change` | `behaviors` timezone update | `occurrence_moves`, `occurrences` |
| `occurrences_delete_label_when_not_completed` | `occurrences` status update | `completion_place_labels` |
| `place_label_settings_clear_on_disable` | `place_label_settings` disable | `completion_place_labels`, `place_markers`, `where_suggestion_dismissals` |

Foreign-key cascades between synced tables (`on delete cascade` and `set null`) write outside
the working set in the same way. The other product triggers on synced tables change only
their own row or write unsynced tables (`withdraw_moves_on_resolve`,
`bring_leave_reminder_visit_forward`, `travel_settings_clear_place_cache`).

**Measured cost** (local stack, Postgres 17.6, December 13, 2026; median of five committed
transactions, triggers disabled for the baseline):

| Write | Without the index | With the index | Added |
|---|---|---|---|
| 7,613-row Occurrence insert, statement (staging) | 189.2 ms | 197.6 ms | 8.4 ms |
| Same insert, commit-time step | 2.5 ms | 77.1 ms | 74.6 ms (about 10 µs per row) |
| 20-row Occurrence update, statement (staging) | 0.97 ms | 1.33 ms | 0.36 ms |
| Same update, commit-time step | 0.09 ms | 0.61 ms | 0.52 ms |

The commit-time step dominates large writes (it upserts one change row per key); an
ordinary web write pays under 1 ms.

### `public.consume_launch_rate_limit(p_action text)`

Ticket 067 adds one atomic distributed counter for authenticated structured
exports. The function rejects anonymous callers and unsupported actions. It
returns `allowed`, `limit_count`, `remaining`, `reset_at`, and
`retry_after_seconds`. The caller cannot choose its limit or window.

The function does not bypass product-row RLS, read exports, or mutate user
content. It writes only the caller's `launch_rate_limits` row. The export
service consumes the decision after authentication and before export reads.
Ticket 308 lets the Home lookup service consume `travel_home_lookup` (five per hour) after
it checks Travel estimates and before it reserves travel spend.

### `public.get_export_page_read_bundle(range_start_local_date date, range_end_local_date date)`

Ticket 043 adds a narrow Export-page read RPC to reduce repeated authenticated
Data API round trips. It returns one JSON bundle containing:

- profile timezone,
- occurrence sync state,
- categories,
- behaviors with category labels and schedule slots,
- occurrences in the selected export range,
- status events attached to those occurrences,
- reminder deliveries attached to those occurrences.

The function is `SECURITY INVOKER`, sets `search_path = public`, and filters
all user-owned rows to `(select auth.uid())`. It is executable by
`authenticated` only; `public` and `anon` execute privileges are revoked.

Export range resolution, occurrence freshness decisions, export formatting,
BehaviorLog bundle creation, and adherence math remain in TypeScript
services/resolvers. The RPC is a page-specific read bundle, not a generic data
access layer.

### `public.list_my_occurrence_time_sessions(occurrence_ids uuid[])`

Ticket 094 adds this non-overloaded arbitrary-ID read. The input contains only
Occurrence IDs. It never accepts an account identifier, role, JWT payload,
filter expression, or SQL text.

The function is `STABLE` and `SECURITY INVOKER`, with `search_path = ''` and
fully qualified references. It requires a non-null `auth.uid()`, explicitly
filters `occurrence_time_sessions.user_id` to that owner, and retains table RLS
as defense in depth. The migration revokes the exact signature from `PUBLIC`,
`anon`, `authenticated`, and `service_role`, then grants execute only to
`authenticated`. Normal callers use an authenticated Supabase client.

The function returns only `id`, `user_id`, `occurrence_id`, `behavior_id`,
`started_at`, and `stopped_at`. It orders rows by `started_at ASC, id ASC`.
Null and empty arrays return no rows. Duplicate input IDs do not duplicate
sessions. A direct call above 2,000 IDs fails with a non-sensitive validation
error.

`listTimeSessionsByOccurrenceIds` is the only application boundary for this
RPC. It normalizes duplicate IDs and makes sequential calls with at most 2,000
IDs each. Each call also follows PostgREST response ranges in 1,000-row pages.
A typical 666-ID input returning fewer than 1,000 sessions therefore uses one
request. An exact 1,000-row response triggers a continuation request. The
repository propagates any page error, deduplicates returned sessions by session
ID, and globally sorts all pages and ID batches by `started_at ASC, id ASC`.
Callers never receive a batching or response-page limit.

Timeline and single-Occurrence timing reads use this repository method.
Analytics and Export do not use it for historical ranges.

### `public.list_my_occurrence_time_session_history(date, date, boolean, timestamptz, timestamptz, uuid, integer)`

Ticket 094 adds this separately named historical read.

The function joins `occurrences` to `occurrence_time_sessions` on owner,
Occurrence, and Behavior identity. It joins `behaviors` to apply the current
archive choice with `(include_archived OR behavior.active)`. The requested
history window uses `occurrences.local_date`. The function never derives the
product date from `started_at` and never accepts an Occurrence-ID array.

The start date, end date, archive choice, and high-water instant are required.
The start date must not follow the end date. First-page cursor fields are both
null. Later pages supply both fields. Page size must be from 1 through 1,000.
The query applies `session.started_at <= through_started_at` on every page and
uses strict `(started_at, id)` tuple comparison after the cursor. It returns
the same six minimal columns in `started_at ASC, id ASC` order.

`listTimeSessionHistory` uses a page size of 1,000 and follows keyset pages
until a shorter page returns. An exact 1,000-row page therefore triggers a
continuation call. The repository reuses one service-supplied high-water value
for every page, rejects duplicate or non-advancing rows, and fails above the
shared 100,000-row absolute read ceiling. An all-time request maps its null
application start to the explicit `0001-01-01` database sentinel.

This function has the same `STABLE`, `SECURITY INVOKER`, empty `search_path`,
explicit `auth.uid()` ownership, owner RLS, and authenticated-only exact
signature grant as the arbitrary-ID function.

`analytics.service.ts` supplies its resolved dates, `includeArchived: true`,
and injected `now` as the high-water value. Selected-day and Behavior history
consume that Analytics data. `export.service.ts` calls the historical method
only when `include_time_tracking=1`; it supplies the resolved export dates,
requested archive choice, and injected `now`. Repositories remain the only RPC
callers. Pages, routes, components, and resolvers do not call either function.

## Authenticated read cache

Ticket 044 adds a small server-side read-through cache for low-volatility
authenticated data. Cache keys include the authenticated `userId`, a bucket
name, and an optional variant such as an import-run limit. Keys must not include
emails, provider tokens, secrets, request bodies, behavior text, occurrence
notes, or push subscription material.

Cached buckets:

- `profile_timezone`
- `profile_settings`
- `behavior_list`
- `category_list`
- `behaviorlog_import_runs`

Cache misses still read through the ordinary authenticated Supabase client and
RLS. The cache does not use service-role access for normal app reads.

Invalidation is explicit:

- behavior create/update/archive/restore invalidates behavior/category/timezone
  read buckets,
- Settings timezone changes invalidate profile and behavior buckets,
- BehaviorLog import/restore previews and status updates invalidate import-run
  buckets,
- BehaviorLog import/restore applies invalidate behavior/category buckets,
- account deletion clears all cached buckets for the deleted user.

Occurrence rows, occurrence status events, reminder deliveries, push
subscriptions, and account deletion authorization data remain uncached.

### `public.get_export_page_summary(date, date, boolean, boolean, timestamptz)`

Ticket 418 removed the application caller. The database still exposes this
authenticated, STABLE SECURITY INVOKER counts-only read from Ticket 091.
It uses an empty search path, explicit owner predicates, and existing RLS.
Only authenticated users receive EXECUTE; anonymous and service roles do not.
The function returns Behavior counts, Completed/Not Completed/Unresolved
counts, and optional time-session counts for the inclusive local-date range.
Time-session counts use the supplied `through_started_at` cutoff, matching downloads.
Inactive Behaviors require `include_archived`; all-time uses 0001-01-01 through
9999-12-31, including saved future Occurrences. It returns no record arrays,
Notes, history, or export artifacts. Download reads retain the existing RPC.


## Archive note history (Ticket 125)

`behaviors.archive_notes` is non-null JSONB with default `[]`. Each entry has a
UUID `id`, UTC `archived_at`, nullable plain-text `note`, and UTC `updated_at`.
The same Behavior owner and RLS policies protect the history. The database
validates shape, unique IDs, timestamps, and text bounds. The shared resolver
normalizes text and validates the precise UI length limit.

The existing Behavior graph transaction saves archive state and notes together.
Restore preserves entries. Editing/removing text uses the loaded Behavior
revision and retains entry identity and archive time. Notes do not create
configuration or definition events. Account synchronization carries the whole
Behavior history and rejects old writes that omit the new field. Old saved
baselines normalize the missing field to an empty history.

Migration: `20260906010951_add_behavior_archive_notes.sql`. Legacy archived
rows remain empty; the migration does not fabricate past archive cycles.

## Behavior duration and scheduled archive (Tickets 142–143)

`behaviors.default_duration_minutes` is a nullable integer from 1 through
1,440. It is the person's intended duration. Since Ticket 366 it supplies the
planning length only while the Behavior has fewer than 3 tracked completions; the
column, its name and its sync and export fields are unchanged. `behaviors.end_date` is
the nullable four-digit-year local date on which the Behavior first becomes
archived. `behaviors.auto_archived_at` is the nullable, finite automatic-archive
instant used by the durable in-app notice. A marker requires an inactive
Behavior with an `archived_at` instant.

Atomic create, edit, import, restore, export, and account-sync paths carry all
three fields. Legacy edit payloads that omit a field preserve its stored value.
Account-sync writes must contain all three keys so an older client cannot erase
newer data. These optional fields are current Behavior metadata, outside the
existing configuration-history field vocabulary. Automatic archive still records
an `active` transition. Occurrence writers check the locked, current end date
for inserts, updates, and elapsed-row cleanup, independent of configuration lineage.
Migration:
`20260918010100_add_behavior_duration_and_scheduled_archive.sql`.

Superseded by Behavior end and pause below: `end_date` and the archive job are
gone. `auto_archived_at` stays for history and BehaviorLog; nothing sets it now.

## Behavior end and pause (Ended and Paused plan, November 2026)

Behaviors never archive by themselves. Five nullable local columns replace
`behaviors.end_date`:

| Column | Type | Meaning |
| --- | --- | --- |
| `end_on` | `date` | Last local day the Behavior runs. |
| `end_time` | `time` | Local time on `end_on` when it stops. Null means the end of that day. Requires `end_on`. |
| `pause_from_on` | `date` | First paused local day. |
| `pause_from_time` | `time` | Local time on `pause_from_on` when the pause starts. Null means the start of that day. Requires `pause_from_on`. |
| `pause_back_on` | `date` | Local day it runs again, from the start of the day. Later than `pause_from_on`. |

`behaviors_end_valid` and `behaviors_pause_valid` enforce whole minutes and the
pairing rules. The pause columns are all set or all null, apart from the
optional time. Values are local to the Behavior's timezone, never instants.

The backfill sets `end_on = end_date - 1` for every real end date, without
touching `updated_at`. The migration drops `end_date`, its check,
`archive_due_behaviors`, `archive_my_due_behaviors`,
`cadence_private.archive_due_behaviors_for_owner` and
`behavior_end_date_boundary`.

The configuration snapshot gains `end` (`{on, time}` or null) and `pause`
(`{from_on, from_time, back_on}` or null). `changed_fields` accepts `end` and
`pause`, and baselines list both. The `updated_at` trigger watches the five
columns. A configuration plan without `end` and `pause` keys (an older writer)
reads as keeping the stored values, through
`cadence_private.behavior_configuration_with_run`, as a plan without
`where_kind` already does.

Private helpers `behavior_local_instant`, `behavior_end_instant`,
`behavior_planned_range_end` and `behavior_stops_occurrence` turn local values
into instants with the "compatible" rule. `apply_occurrence_generation_plan`
refuses an insert or update of a stopped row ("Behavior end or pause changed
after occurrence planning.") and allows deleting a stopped Unresolved row even
when it is past or moved. The rules are in docs/RECURRENCE_RULES.md, "Behavior
end and pause".

Account synchronization moves to contract 7, and the minimum writer contract is
7. Contract 7 adds the five columns with null defaults. A baseline saved under an
older contract reads `end_date` as `end_on = end_date - 1`. The Settings
timezone RPC accepts a per-Behavior `run` object so past stops keep their
moment. The advisor snapshot carries the five fields and drops
`dueArchiveCount`. Export, BehaviorLog import and restore carry the five fields;
BehaviorLog reads a legacy `end_date` the same way.

Migration: `20261120120000_behavior_end_and_pause.sql`.

## Behaviors of Opportunity (November 2026)

A Behavior can be available as an opportunity: the person adds it to today when a
chance comes, instead of, or as well as, its schedule.

| Column | Type | Meaning |
| --- | --- | --- |
| `behaviors.is_opportunity` | `boolean not null default false` | The Behavior is in the opportunity pool. It is a capability, not a run state: running, Ended, Paused and archived compose with it. |
| `behaviors.recurrence_rule`, `behaviors.scheduled_time` | now nullable | Null only when the Behavior is an opportunity with no schedules (`behaviors_schedule_or_opportunity`). |
| `occurrences.origin` | `text not null default 'scheduled'` | `scheduled`: made by generation. `opportunity`: added from the pool. |
| `occurrences.added_by` | `text` | `user`, `daily_brief`, `chat` or `mcp` on an opportunity row; null on a scheduled row (`occurrences_origin_added_by_pair`). |

Schedules. `cadence_private.validate_behavior_schedule_graph(jsonb, allow_empty
boolean default false)` replaces the one-argument form. `replace_behavior_schedule_graph`
checks the graph against the saved flag after the Behavior row is written, so an
opportunity Behavior may have no schedules and any other Behavior keeps one to six.
Turning the flag off with no schedule is refused ("A behavior needs between one and six
schedules."). `create_behavior_with_schedule_graph` and
`update_behavior_with_schedule_graph` read `is_opportunity` from the payload; an update
payload without the key keeps the stored value. A JSON null `recurrence_rule` stores SQL
null. BehaviorLog restore carries `is_opportunity`, `origin` and `added_by` when the
restored record has them.

Configuration history. The snapshot gains `is_opportunity`. `changed_fields` accepts
`is_opportunity`, listed last, and baselines list it. A plan whose snapshots have no
`is_opportunity` key (an older writer) reads as keeping the stored flag and need not list
the field (`cadence_private.behavior_configuration_with_run` and
`cadence_private.behavior_configuration_planned_fields`). The `updated_at` trigger
watches `is_opportunity`.

Generation. `apply_occurrence_generation_plan` refuses a plan that updates or deletes an
opportunity row ("Occurrence generation cannot change an opportunity Occurrence.", 22023)
and scopes its update and delete to `origin = 'scheduled'`. Schedule edits, pauses and
ends therefore never remove an opportunity row.

Functions (both `security definer`, `authenticated` only, owner from `auth.uid()`, one
per-account advisory lock):

Function signatures: `supabase/migrations/` and the generated `lib/db/database.types.ts`.

`add_opportunity_occurrence` requires the Behavior to be the caller's, an opportunity,
active and not archived, and running both now and at the planned time
(`behavior_stops_occurrence`). The day must be today in the Behavior's timezone. Times
are whole minutes; a range whose end is at or before its start ends the next day, as a
planned range does. The row has no schedule slot and carries the Behavior's current
configuration event. With `mark_completed` it is stored Completed with `completed_at` and
`status_marked_at` at the call time, and one `occurrence_status_events` row
(`unresolved` to `completed`, `explicit_user_mark`, `manual_tap` for `user`,
`manual_text` for `chat` and `mcp`, `high`) in the same transaction. A Daily Brief
cannot mark Completed. A repeat call with the same `planned_occurrence_id` and fields
returns the stored row with `created: false`; a different row with that ID is refused.

`remove_opportunity_occurrence` deletes the caller's opportunity row only when it is
Unresolved, has no Note, no tracked time, no status history and no active source match.
Status history makes it permanent because removing it would delete append-only events;
the account sync delete guard applies the same rule to opportunity rows. A scheduled
Occurrence follows D39 instead (see "Behavior edits and occurrence preservation"). Pending reminders are cancelled,
then the row is deleted with its reminders. Account sync has no hosted tombstone: the
row leaves the next hosted snapshot and linked devices remove it on apply.

Account synchronization moves to contract 8, and the minimum writer contract is 8 (no
contract 7 fallback). Contract 8 adds `behavior.is_opportunity` (default `false`),
`occurrence.origin` (default `"scheduled"`) and `occurrence.added_by` (default null).
Behavior writes must carry `is_opportunity` and Occurrence writes `origin` and
`added_by` ("Update Cadence before synchronizing Occurrence changes.").

Migration: `20261121100000_behaviors_of_opportunity.sql`. Fixture:
`tests/sql/behaviors-of-opportunity-smoke.sql`.

`get_export_page_read_bundle` adds `is_opportunity` to each Behavior and `origin` and
`added_by` to each Occurrence, so the hosted Full JSON, JSONL and BehaviorLog exports
carry them. Migration: `20261121110000_opportunity_export_read.sql` (function body only;
signature, security and grants unchanged).

MCP contract 1.6.0 and Cadence chat (Task 6): the MCP write receipt source
(`cadence_private.integration_write_source`) keeps `is_opportunity` in a Behavior
receipt, and `chat_actions.kind` accepts `opportunity` for chat's adds and removals.
The two MCP tools call `add_opportunity_occurrence` and `remove_opportunity_occurrence`
as the user; no new table or column. Migration:
`20261121120000_opportunity_mcp_and_chat.sql` (function body and one check constraint).

Daily Brief "Add for today" lines (Task 7). Server only, never synced, owner-read RLS,
writes only through security-definer functions, as `move_proposals`:

| Table or column | Meaning |
| --- | --- |
| `opportunity_proposals` | One offered line: `behavior_id`, `local_date`, `agent_run_id`, `status` (`proposed`, `accepted`, `declined`, `other_time`, `superseded`, `withdrawn`, `undone`), `proposed_start_at`/`proposed_end_at`, stock `reason` code, `line` (what the shown line needs, no model or calendar text), `replaces_proposal_id`, and `occurrence_id`, the Occurrence Yes or Other time added (kept as a record after Undo, so not a foreign key). Rows are deleted 30 days after their day by `record_brief_opportunity_proposals`. |
| `opportunity_proposal_answers` | One append-only row per answer: `kind` (`yes`, `no`, `other_time`, `undo`, `never_add`), `outcome` (`applied`, `refused`), `refusal_reason`, `occurrence_id`, `source` (`person`, `daily_brief`), `idempotency_key`. Deleted with its proposal. |
| `behavior_move_preferences.never_suggest_add` | "Don't suggest adding this", per Behavior. `boolean not null default false`. |

Functions: `record_brief_opportunity_proposals(uuid, date, jsonb, boolean)` and
`withdraw_brief_opportunity_proposal(uuid)` (the Daily Brief agent token only);
`answer_opportunity_proposal(uuid, text, text, text, uuid, text)` (the person or the Daily
Brief agent; Yes and Other time must name an added Occurrence of the same Behavior and
day); `set_behavior_opportunity_preference(uuid, boolean)` (the person only; switching it
on closes the Behavior's undecided lines). Yes and Other time add the Occurrence through
`add_opportunity_occurrence` as the person with `added_by = 'daily_brief'`; Undo removes it
through `remove_opportunity_occurrence`. `cadence_advisor_private.coach_signals.kind`
accepts `opportunity_ready_to_schedule`. Migration:
`20261121130000_brief_opportunity_proposals.sql` (additive).

## Sub-behaviors (depth 1, November 2026)

A Behavior can sit under one parent Behavior. The schedule and hierarchy columns on `behaviors` are:

| Column | Type | Meaning |
| --- | --- | --- |
| `parent_behavior_id` | `uuid` | Parent Behavior, or null on standalone and parent Behaviors. |
| `sub_behavior_sort_order` | `integer` | Display order among siblings, `>= 0`. Default 0. Not in configuration history. |
| `inherit_parent_schedule` | `boolean` | True while a child follows shared times, end and pause. Default false. |
| `routine_schedule` | `jsonb` | A parent stores named times and their slot IDs. A selective follower stores the IDs it follows. A null value on a following child means all times. |

Rules:

1. `behaviors_parent_behavior_id_fkey` and `behaviors_parent_owner_fkey`
   (`(user_id, parent_behavior_id)` to `(user_id, id)`) keep the parent in the same
   account. Both are deferred, so a sync plan or a restore may write a child before
   its parent. Deleting a parent sets the link to null.
2. `behaviors_parent_not_self`, `behaviors_sub_behavior_sort_order_check` and
   `behaviors_inherit_requires_parent` (no inheritance without a parent).
3. The deferred constraint trigger `enforce_behavior_sub_behavior_depth` checks the
   committed row: the parent has no parent, the Behavior has no children (archived
   children count), and a new or changed link never points at an archived parent.
4. `normalize_behavior_parent_link` clears inheritance and order when a link is
   removed. The `updated_at` trigger watches the three columns.

A parent's identity persists after its last child leaves. An empty schedule has no
schedule rows, primary recurrence or scheduled time. Each following child stores its
effective schedule graph on its own rows. Removing the parent's schedule converts its
followers to independent schedules in the same transaction. Existing Occurrences and
status history retain their identities.

The configuration snapshot gains `parent_behavior_id` and `inherit_parent_schedule`;
`changed_fields` accepts both and baselines list both. A plan without the keys (an
older writer) keeps the stored link, through
`cadence_private.behavior_configuration_with_link`.

RPCs (all as the signed-in user):

- `create_behavior_with_schedule_graph` accepts an optional `id` and the three link
  fields.
- `create_behavior_group_with_schedule_graphs(items jsonb)`: a parent and 1 to 50
  sub-behaviors in one transaction. The first item is the parent; every other item
  names it.
- `update_behavior_with_schedule_graph` changes each link field only when the
  payload carries it. `update_behavior_group_with_schedule_graphs(items jsonb)` runs
  1 to 51 updates in one transaction: a parent edit with its mirrors, or a parent
  archived or restored with its sub-behaviors.
- `reorder_sub_behaviors(parent uuid, ordered uuid[])`: dense order; the list must
  name each live sub-behavior once.
- `apply_parent_slot_status_transition(parent uuid, transitions jsonb)`: one
  `apply_occurrence_status_transition` per child Occurrence of one parent, on one
  local day. One status event per child; one failure rolls back the slot.

Export, the advisor snapshot, the MCP receipt source and BehaviorLog restore carry the
three columns. Account sync contract 9 adds them (defaults `null`, `0`, `false`); the
minimum writer contract stays 8 (Behaviors of Opportunity), so contract-8 writers such
as Cadence for Mac 0.1.14 keep syncing and keep the stored values. A contract-9 Behavior
write must carry all three. Account sync apply leaves `sub_behavior_sort_order` out of its
configuration-history check, so a reorder syncs without a configuration event
(`20261122040000_account_sync_sub_behavior_order`); a link or inheritance change still needs one.

An opportunity Behavior (`is_opportunity`) is never part of a routine: it cannot be a
parent or a sub-behavior. The deferred depth trigger also runs when `is_opportunity`
changes and refuses either case ("An opportunity Behavior can't be part of a routine.",
migration `20261122020000`).

Migration: `20261122010000_sub_behaviors.sql`. Smoke: `tests/sql/sub-behaviors-smoke.sql`.

Shared times are checked on the committed state whenever a routine member's Behavior
row, schedule or times change; an archived step is not compared, and the refusals are
permanent conflicts (`P0001`). See "Account sync apply order and routine checks
(Ticket 402)".

### Portability and connector completion on routines

Migration `20261122020000_sub_behavior_portability_connectors.sql`:

1. `connector_match_precondition` accepts an Occurrence of a sub-behavior of the
   source link's Behavior. Both Behaviors must be active. A source link on a parent
   completes the sub-behavior Occurrences of the matched slot under the D28 rules,
   one source match per sub-behavior Occurrence.
2. `apply_connector_completion` and `attach_source_activity` find the existing match
   by the Occurrence's own Behavior, so a parent link and a sub-behavior's own link
   never write two matches for one Occurrence.
3. `enforce_behavior_sub_behavior_depth` lets an archived sub-behavior keep a link to
   an archived parent (restore and import). A new link to an archived parent from an
   active Behavior is still refused.

Smoke: `tests/sql/sub-behavior-portability-connectors-smoke.sql`.

Coach signal kind `sub_behavior_dropoff`: migration
`20261122030000_coach_signal_sub_behavior_dropoff.sql` widens the `coach_signals.kind`
check (see "Coach signals in shadow").

Hosted state (2026-11-21): the three migrations are not pushed to the hosted database.
They are additive; push them before this code reaches production.

## Alongside setting (Ticket 356, D33)

`behaviors.alongside boolean` (nullable, no default) is the person's answer to "Can this
be done alongside other things?". Null means unanswered. Migration:
`20261125140000_behavior_alongside.sql` (additive).

- **Effective value.** Readers never use the column alone. `resolveAlongside` in
  `packages/core/src/resolvers/alongside.resolver.ts` returns `{ value, source }`: the
  person's answer (`person`), else the cached model guess (`guess`), else false
  (`default`). A routine block is alongside only when every step that follows it is.
- **The cached guess.** `behavior_advisor_estimates.alongside` holds the model's guess
  from the Daily Brief estimate call, read only while its `input_hash` matches the
  Behavior's title and description (since Ticket 386 Where is not hashed: the model never
  receives it, so a Where change keeps the cached length and guesses). With `CADENCE_ALONGSIDE` on, a Behavior the
  person answered is asked for its length only. That row is stored with a distinct
  length-only hash and `alongside = false`, so it never reads as a guess; clearing the
  answer makes the estimate stale and the next brief asks about alongside again.
- **Writers.** `create_behavior_with_schedule_graph` stores the payload's `alongside`
  (absent: null). `update_behavior_with_schedule_graph` changes it only when the payload
  carries the key; JSON null clears it. A change through the RPC is a revision: the RPC
  sets every column the `updated_at` trigger watches. The trigger itself is unchanged.
- **Flag.** While `CADENCE_ALONGSIDE` is not `on`, no web code selects the column by
  name and planners read the cached guess, then false, as before Ticket 356. Since
  Ticket 363 a web edit built from a stored Behavior (`select *`) carries the stored
  answer back unchanged, so configuration history compares like with like.
- **Configuration history and account sync (Ticket 363).** Migration
  `20261126220000_account_sync_alongside.sql` makes the answer part of the Behavior
  configuration: `current_behavior_configuration_snapshot` carries `alongside` (true,
  false or null), `behavior_configuration_changed_fields` and the `changed_fields` check
  include `alongside` (the last field, after `inherit_parent_schedule`), and changing the
  answer is a configuration revision. A plan without the key keeps the stored answer
  (`behavior_configuration_with_run`, `behavior_configuration_planned_fields`), as a plan
  without `is_opportunity` does. Existing history is not rewritten: a snapshot without
  the key was unanswered. Core writes the reason code `alongside_answered` for a single
  answer to the question (`setBehaviorAlongside`): the Mac's Timeline row and, since the
  audit fixes, the web Timeline row and the Daily Brief line. A question answers only an
  unanswered Behavior. Form, MCP and Chat edits keep `behavior_edited`.
- **History rule: an unanswered Behavior leaves no trace (defect D1).** A stored event
  carries the answer only when either side has one, flag on or off. A baseline names
  `alongside` only for a Behavior created with an answer. A revision names it only when
  the answer changes, and then both snapshots carry it (null for an unanswered side). A
  revision of an answered Behavior that keeps the answer carries it on both sides without
  naming it. An event whose two sides are both unanswered has no `alongside` key in
  either snapshot and no such changed field, so it is stored byte for byte as before the
  setting existed. The rule lives in `withHistoryAlongside`
  (`packages/core/src/resolvers/behavior-configuration.resolver.ts`, used by every plan,
  web and Mac) and, for events the database writes itself, in
  `cadence_private.behavior_configuration_history_snapshot` (the configuration event
  writer and the BehaviorLog import baseline rewrite) and the baseline branch of
  `behavior_configuration_changed_fields`. The live snapshot that plans are compared with
  still always carries the key. Checks: `tests/sql/behavior-alongside-smoke.sql` and
  `tests/alongside-history.local-integration.test.ts` (the real write path against a
  local database).
- **Account sync (Ticket 363).** Account sync contract 10 carries `behavior.alongside`:
  the snapshot, the expected-row comparison and the synced insert and update lists
  include it, and a contract-10 Behavior write must carry it. Contract-8 and contract-9
  writers keep syncing: the projection hides the field and the stored answer is restored
  on their writes, so an older Cadence for Mac never clears it. The minimum writer
  contract stays 8. Cadence for Mac stores the answer in SQLite schema 29
  (`docs/DESKTOP_DATA_MODEL.md`). Smoke: `tests/sql/behavior-alongside-smoke.sql`.
- **Answer history and older contracts.** Cadence for Mac 0.1.14 to 0.1.17 (contracts 8
  and 9) fail every export on a changed field they do not know, and their SQLite table
  refuses a revision with no changed field or identical snapshots. Migration
  `20261126260000_account_sync_alongside_history.sql` registers the row rule
  `('configuration_event', 'alongside_history')` at contract 10 in
  `cadence_private.account_sync_contract_row_rules`. For contracts below 10 the
  projection removes `alongside` from every configuration event's `changed_fields` and
  snapshots, hides each revision whose only changed field is `alongside`
  (`cadence_private.account_sync_hidden_configuration_events`), and presents a Behavior's
  `current_configuration_event_id` or an Occurrence's `behavior_configuration_event_id`
  that points at a hidden revision as the closest earlier visible revision of the same
  Behavior (by `recorded_at`, `created_at`, `id`). The next visible revision's previous
  snapshot then equals that revision's next snapshot. Such a contract's apply maps a
  pointer it read back to the stored hidden revision when its write keeps it, so its
  compare-and-set and result checks pass and the stored pointer stays. A revision such a
  build writes itself carries no answer in its snapshots; the Behavior keeps its answer.
- **Guesses for a linked Mac (Ticket 363).** `GET /api/behaviors/alongside`
  (`readAlongsideGuesses` in `lib/services/alongside-view.service.ts`) returns the
  account's current guesses (`alongside` and `whereGuess` per Behavior, from
  `behavior_advisor_estimates` while the `input_hash` is current), or `enabled: false`
  and no reads while `CADENCE_ALONGSIDE` is off. It reads no place labels; the Mac uses
  its own. The Mac keeps the answer in memory only.
- **Brief asks (Ticket 360).** `public.brief_alongside_asks` records that a saved
  Daily Brief included a Behavior's alongside question, so a later day's brief does not
  ask about that Behavior again: `user_id`, `behavior_id`, `local_date` (the first
  saved brief that asked), `created_at`; primary key `(user_id, behavior_id)`, so a
  repeat keeps the first date. No text. Owner-only RLS: `select` and `insert` policies on
  `auth.uid() = user_id`, grants `select, insert` to `authenticated`, none to `anon`;
  no update or delete. Account deletion (the `auth.users` cascade) and Behavior deletion
  (the `(user_id, behavior_id)` foreign key) remove its rows. Hosted-only: not in
  account sync, exports, BehaviorLog or MCP. Written on the person's own client
  (`lib/db/brief-alongside-asks.repo.ts`) after `save_daily_brief` stores a brief whose
  `alongsideQuestion` is set; read for the pick's `askedBehaviorIds`, counting only
  rows from earlier local dates, so a refresh the same day may ask again. Only the
  Daily Brief reads it; the Timeline row, the form and Chat do not, and an answer on any
  surface still closes the question through `behaviors.alongside`. Nothing reads or
  writes it while `CADENCE_ALONGSIDE` is off. Migration
  `20261126200000_alongside_pairing_evidence_and_brief_asks.sql` (additive).
- **Exports and MCP (Ticket 364).** With `CADENCE_ALONGSIDE` on, Full JSON, JSONL, CSV
  and BehaviorLog (`extensions.app.cadence.alongside`) carry the column, configuration
  history carries the answer in every snapshot of an event that carries or names it
  (Ticket 363, defect D1), BehaviorLog
  import and restore write it, and MCP contract 1.9.0 returns and accepts it. Migration
  `20261125180000_alongside_mcp_and_portability.sql` (additive function patches) keeps
  it in MCP write receipts, `cadence_private.apply_behaviorlog_import` (from the plan
  row's `cadenceAlongside`) and `apply_behaviorlog_restore_product_writes` (changed only
  when the restored record carries the key). The cached guess is never exported or
  returned. See `docs/EXPORT_FORMATS.md` and `docs/MCP_CONTRACT.md`, "Alongside".

## Effective Where (Ticket 357, D33)

Migration `20261125150000_advisor_estimate_where_guess.sql` (additive) adds
`behavior_advisor_estimates.where_guess text`, checked to `home`, `anywhere`,
`elsewhere` or `unknown`. Null means no guess. It never holds a place name, coordinate
or place key. Ticket 357 added the column and its read path.

- **Writer (Ticket 359).** Migration `20261125190000_advisor_estimate_where_guess_writer.sql`
  (`create or replace`, same signature) makes `upsert_behavior_advisor_estimates` write
  `where_guess` from each item: one of the four values, otherwise null. Its `ON CONFLICT`
  update always sets it, so a guess made under an earlier `input_hash` never survives a
  new estimate. With `CADENCE_ALONGSIDE` on, the estimate call is recipe 1.3: both its
  requests (the alongside one and the length-only one) also return `whereGuess`, and
  `cacheBehaviorEstimates` stores it. Since Ticket 386 it stores the guess also for a
  Behavior whose `where_kind` the person set: the request is the same either way, readers
  (`currentEstimate`) skip the guess while `where_kind` is set, and clearing Where reads
  it again with no model call. Recipe 1.3 rows hash with `whereAsked` (`behaviorEstimateInputHash`), so turning
  the flag on asks each Behavior once more and the flag-on reader accepts only recipe 1.3
  rows. With the flag off the request is recipe 1.2, the rows carry no `where_guess` key
  and the function stores null. The model input stays the title and description under a
  local ref; no Where, place key, place label, coordinate or `location_text` is sent
  (`tests/advisor-where-guess.test.ts`). Smoke: `tests/sql/advisor-estimate-where-guess-writer-smoke.sql`.

- **Effective Where.** `resolveEffectiveWhere` in
  `packages/core/src/resolvers/effective-where.resolver.ts` returns
  `{ kind: home | anywhere | elsewhere | place | unknown, placeKey?, source }`. Order:
  the Behavior's `where_kind` (`person`; a place carries the one-way key of its
  `location_text`); else `completion_place_labels` in the 60 days ending on the planned
  day, when at least 6 exist and one label holds at least 80% of them (`evidence`; the
  same thresholds as the Where suggestion rules); else the cached `where_guess` while the
  estimate's `input_hash` is current, `unknown` counting as no guess (`guess`); else
  `unknown` (`none`).
- **Readers.** Only `lib/services/brief-move-day.service.ts`, while `CADENCE_ALONGSIDE` is
  on: `readBriefMoveDay` and, since Ticket 359, `readBehaviorPlanningFacts`, which gives
  every other advisor reader the same effective alongside value and Where. It then also
  reads `behaviors.location_text` and the Behaviors' labels (label and local date only).
  With the flag off none of these is read.
- **Advisor readers (Ticket 359).** With the flag on: the advisor day context gives each
  occurrence `planning: { alongside, alongsideSource, where: { kind, source, placeKey? } }`
  (`placeKey` only for a saved place; the brief's model facts never carry `planning`);
  the Daily Brief consumer reads it for the same-place rule and lets the person's answer
  outrank the run's own estimate; Chat's timeline and Behavior reads (`get_timeline`,
  `list_occurrences`, `get_occurrence`, `list_behaviors`, `get_behavior`) and the first
  turn's Timeline carry `planning: { alongside, alongside_source, where, where_source }`
  (the Where kind only, never a key); an exact-time opportunity add checks the added
  Behavior's side of the same-place rule; the coach reads the effective alongside value
  (see "Coach signals in shadow", versions 4 and 6).
- **Planning only.** The free-slot rule uses it for the same-place overlap rule
  (`docs/DATETIME_STRATEGY.md`, "Brief moves"). Travel, departure and leave-reminder code
  reads `where_kind` alone, and `tests/effective-where.boundary.test.ts` pins that. A
  dismissed Where suggestion does not change it.
- **Calendar event places (Ticket 384, D37).** The other side of the rule for a calendar
  event: `calendarEventPlace` gives each busy event Home, a saved place's key or nothing
  (unknown), from its location text keyed with `travelPlaceKey`. A saved place is a
  place-Where Behavior's `location_text`; Home is `travel_settings.base_location_text`.
  `lib/services/planning-places.service.ts` reads both only while `CADENCE_ALONGSIDE` is
  on and keeps only their keys. Nothing new is stored: the label lives for one request,
  the Daily Brief's location sidecar stays outside the day context, and no label, key or
  location reaches a model, a log, a repository or an MCP result
  (`tests/calendar-event-place.test.ts`). The Timeline view's `planningPlaces`
  (keys only) lets the web and Mac Timelines label events on the device. No migration.

## Note shortcut state (Tickets 126–128)

`note_shortcut_states` stores records separately from historical Notes. Its
composite primary key is `(user_id, id)`. `id` is `global` with null `behavior_id`,
or the exact Behavior UUID text with that owned `behavior_id`. Composite ownership
foreign keys and RLS reject foreign Behaviors; account/Behavior deletion cascades.
Global arrays must be empty.
Since Ticket 305 an absent global state means on, and only a stored global
`enabled = false` turns the feature off. Behavior rows keep `enabled` for storage
and synchronization, but it no longer gates matching or quick-fill. Migration
`20261110153050_allow_default_on_note_shortcuts.sql` replaces only the enablement
gate of `commit_note_shortcut_state`; `20261110170000_turn_on_note_shortcuts_once.sql`
sets every stored global `enabled = false` to true once, leaving `revision` and
`updated_at` unchanged so it converges with desktop SQLite migration 0022 without a
sync conflict. Arrays, enum values, IDs, lengths, and ownership
are validated at storage boundaries. Mutations compare the captured state and
commit atomically; concurrent changes fail rather than overwrite. Rendered management
actions also carry a content fingerprint, because equal integer revisions from
independent devices do not prove equal state.
Revision values range from 0 through 2,147,483,647 on every platform. Commands
reject an increment at the ceiling before mutation. Synchronization rejects
over-limit snapshots before planning or applying writes.

Each entry has a SHA-256 normalized-pattern `key`, nullable `text`, `status`
(proposed/accepted/dismissed), `source` (repeated_text/model), `evidence` containing
only Occurrence IDs and exact Note SHA-256 hashes, `created_at`, and nullable
`expires_at`. Accepted text is user-controlled. Dismissed records retain no text
or evidence. Bounds and expiry follow PRODUCT_SPEC. Evidence hashes are private,
not anonymized public data. Saving a shortcut-assisted Note and adding its ID to
`excluded_occurrence_ids` is one guarded transaction. Existing saves that omit
this optional flag retain all previously recorded exclusions.
The 128-slot bound counts each accepted entry twice, reserving room to suppress
both original and edited text on removal. PostgreSQL, SQLite, and core validation
enforce the same bound before accepting additional retained state.

Normal and reviewed account synchronization retains the sorted union of exclusion
IDs from the common baseline and both copies. It changes no winning shortcut text,
status, suppression key, or setting. If review selects deletion while the owned
Behavior survives, synchronization writes a disabled state with no entries and
the retained IDs; since Ticket 305 that flag no longer gates. Deleting the Behavior may cascade the state. An explicit
first-link local-dataset discard does not retain exclusions from that discarded
copy. A union above 100,000 IDs fails instead of truncating.

Analysis runs after an in-app Note save and reads current owned sources. Before
proposal persistence, compare source Notes, current state, global enablement, and
Behavior lifecycle again atomically. It writes only when the current entries change.
No stale result may revive removed text or overwrite an accepted edit. No raw
Note text enters logs or monitoring. Cloud consent is separate, device-specific,
and never a synchronized state field. Provider analysis remains disabled until
the Ticket 126 evaluation authorizes it.

Expiry immediately removes proposals/suppressions from eligibility and UI. The next
explicit shortcut mutation prunes expired records. No background cleanup job is
added. Until that mutation, expired private records can remain in the database and
protected native backups. User removal clears live shortcut text immediately;
existing backups retain their prior snapshot under the existing backup policy.

### Dependency-safe account apply (Ticket 130)

Migration `20260908174627_guard_dependency_safe_account_sync.sql` strengthens
`cadence_private.apply_account_sync_plan(jsonb)` without adding tables. It permits
reminder deletion only with the parent Occurrence deletion, requires every attached
reminder deletion, and rejects retained reminders for a deleted parent. Notes,
tracked time, and resolved Occurrences prevent deletion. Status history prevents it
too, except on an Unresolved, scheduled Occurrence (D39, Ticket 402). That row leaves
with its earlier tap-and-undo status history (the events cascade). The guard does not
compare the row's time with the clock: generation removed the row while it was still in
the future, and the device's plan can arrive after that time has passed, so a time check
would refuse the same delete on every later sync. The Mac's sync apply follows the same
rule (`docs/DESKTOP_DATA_MODEL.md`). The
existing JWT ownership, RLS, expected-row, transaction, and receipt checks remain.


### Full-history BehaviorLog capacity (2026-09-16)

Preserved portability metadata allows 8 MiB per applied import ledger. The
shared validator rejects overflow before apply, without truncating history.
No columns or public RPC signatures change. Migration
`20260916195000_bound_behaviorlog_import_action_memory.sql` changes the private
merge-action lookup to release per-call memory and indexes accepted actions
once per SQL import phase. First-match semantics, owner checks, fingerprint
binding, atomic rollback, and append-only history remain unchanged. Counter
updates omit the duplicated import ledger until the final response. The import
RPC receives a bounded 60-second timeout instead of the interactive eight
seconds. Account snapshot reads allow 25 seconds, inside the existing desktop
30-second synchronization deadline. The 64 MiB snapshot limit is unchanged.
Migration `20261112120000_account_sync_apply_large_account.sql` gives
`public.apply_account_sync_plan(jsonb)` the same 25-second timeout. PostgREST applies
the timeout set on the called function, so before this migration an apply ran under
the 8-second `authenticated` limit and timed out on a large account's first link. The
apply now builds the account snapshot once before its compare. It reuses that snapshot
for the older-contract restore, and as its result when the plan has no hosted writes.
Results are unchanged.
Restore preview ledgers retain action, external ID, and local ID for SQL mapping
authorization. Full preview records are recomputed and fingerprint-checked before
apply. Applied replay returns its receipt without claiming a compact ledger is a
full preview. No historical product records are omitted.

## Day notes (Ticket 292)

`day_notes` stores one note per user and calendar date:

Columns, types, defaults and indexes: `supabase/migrations/` and the generated `lib/db/database.types.ts`.

RLS allows the owner to select rows. Direct writes are revoked.
`public.save_day_note(target_local_date, expected_note, next_note)` binds ownership
to `auth.uid()` and compares the stored note with `expected_note`; it returns no row
on a mismatch. Clearing keeps the row with a null note, so synchronization never
deletes day notes. A day note has no status, Behavior or Occurrence reference and
never feeds adherence, Needs decision, reminders or analytics. Migration:
`20261110120000_day_notes.sql`; local check `tests/sql/ticket-292-day-notes.sql`.
Desktop mirrors the table in SQLite (`docs/DESKTOP_DATA_MODEL.md`).

Ticket 367 (D35) adds a reader and no schema: with the AI Notes source on
(`include_notes`), the hosted Daily Brief reads the rows for today and the two local
days before it through `listDayNotesInRange`, as the signed-in user under RLS, and
sends each note, cut to 280 characters, in the opening request's `dayNotes` facts. A
quiet day reads none. The facts of each model call, day notes included, are kept in
`agent_run_contents` until that row expires, as Behavior titles and the tip run's day
notes already are. `agent_runs.prompt_version` records the revision of the instructions
that were sent, so a brief with day notes carries a different revision from one without.
Day-note text is never written to application logs.

Ticket 371 (D35) adds a second reader and no schema: the same Daily Brief call reads
`periods` (below) for today and the 7 local days before it, whatever the Notes source
says. See "Periods", "Readers".

### Day-note shortcut pool (Ticket 292)

Migration `20261111120000_day_note_shortcut_pool.sql` lets `note_shortcut_states`
hold one more row per user: `id = 'day_notes'` with a null `behavior_id`. RLS and
grants are unchanged. The row uses the same entry, bound and expiry rules as a
Behavior pool, but its evidence `occurrence_id` values and `excluded_occurrence_ids`
are day-note IDs; the field names stay so storage, validators and sync keep one
shape. `public.read_day_note_shortcut_context()` returns the owner's non-empty day
notes (`behavior_id` and `scheduled_for` null), an empty `importedOccurrenceIds`
list, and a `dayPool` object with the owner and profile timezone for the 90-day
window. Day-note import and restore write no provenance mappings, so imported day
notes count as evidence like typed ones. `public.commit_note_shortcut_state` accepts the
`day_notes` target with that six-key context. It replaces Ticket 305's definition
(`20261110153050`) and keeps its rule for the day pool: on by default, and only a stored
global off switch rejects matching, accept and edit; the pool's own `enabled` flag does not
gate. Ticket 305's one-time turn-on (`20261110170000`) touches only `id = 'global'`
and runs before this migration, so no day-pool row exists for it to change. `public.save_day_note_with_shortcut` saves a
shortcut-assisted day note through `save_day_note` and adds its ID to the pool's
exclusions in one transaction. Behavior contexts never return day notes, and
Occurrence notes never read the day pool. Local check
`tests/sql/ticket-292-day-note-shortcuts.sql`.

Account sync contracts 1–3 never carry the day pool. Shipped Mac builds reject a
Note shortcut state whose ID is not `global` or a Behavior UUID. Migration
`20261111120000` first filtered `id <> 'day_notes'` out of the `note_shortcut_state`
union in `cadence_private.account_sync_snapshot()`. Migration
`20261111130000_account_sync_day_note_shortcut_pool.sql` (Ticket 292's desktop slice)
removes that filter and adds sync contract 4:

- `cadence_private.account_sync_contract_rows(contract, kind, id)` lists single rows
  of an existing kind that a contract adds. Its one row is
  `(4, 'note_shortcut_state', 'day_notes')`. Only the migration owner writes it;
  `authenticated` can read it.
- `account_sync_current_contract()` is the highest contract in either registry: 4 from
  this migration, 5 from Ticket 320's `20261111160000`.
- `project_account_sync_snapshot` also drops a registered row for contracts below
  its contract, so reads, apply comparisons, receipts and fingerprints for
  contracts 1–3 still leave it out.
- `apply_account_sync_plan` rejects any write to a registered row from a lower
  contract, and accepts the `day_notes` Note shortcut state ID only from contract 4.
  That write must keep a null `behavior_id`.

The Mac app mirrors the row in SQLite schema 23 (`docs/DESKTOP_DATA_MODEL.md`).
Local checks `tests/sql/ticket-292-day-note-shortcut-sync.sql` and the account-sync
contract fixtures.

## Periods (Ticket 368, D35)

`periods` stores labeled ranges of local dates that the person declares for the whole
account, for example "Sick", November 3 to 9. A Period is annotation only. It has no
status, Behavior or Occurrence reference and never changes a status, adherence, Needs
decision, a reminder or a schedule. Periods may overlap and may lie in the future.

| Column | Type | Notes |
| --- | --- | --- |
| `id` | uuid | Primary key. |
| `user_id` | uuid | Owner; references `profiles(id)`, cascades on account deletion. |
| `label` | text | One line, 1 to 60 characters, no leading or trailing spaces. |
| `start_on` | date | First local date, inclusive. Past, today or future. |
| `end_on` | date, nullable | Last local date, inclusive, on or after `start_on`. Null means ongoing. |
| `note` | text, nullable | Normalized like a day note; non-blank, at most 2,000 characters, or null. |
| `revision` | integer | Starts at 1 and increases on each change. |
| `created_at`, `updated_at` | timestamptz | Server time. |

Dates are local calendar dates, never instants, like Behavior pause and day notes. A
timezone change does not move a Period.

Constraints: `periods_user_id_key` unique `(user_id, id)`; `periods_label_valid`;
`periods_range_valid`; `periods_note_valid`; `periods_revision_valid`. There is no
uniqueness rule on label or dates. Index: `periods_user_start_idx (user_id, start_on)`.

RLS allows the owner to select rows. Direct writes are revoked from every Data API
role, and `service_role` has no grant. Four `security definer` functions with an empty
`search_path` bind ownership to `auth.uid()` and are executable by `authenticated` only:

- `public.create_period(p_label, p_start_on, p_end_on, p_note)` returns the new row.
- `public.create_period_if_absent(p_label, p_start_on, p_end_on, p_note)` (Ticket 373, migration `20261126135000_create_period_if_absent.sql`) takes the cap trigger's per-user lock, then returns the owner's oldest Period with exactly that label, `start_on` and `end_on` (null matches null) unchanged, or inserts one; the extra `created` column says which. BehaviorLog import and restore use it so two overlapping applies store one Period. Check: `tests/sql/periods-if-absent.sql`.
- `public.update_period(p_id, p_expected_revision, p_label, p_start_on, p_end_on, p_note)`
  compares the stored `revision` with `p_expected_revision`. It returns no row when they
  differ, when the Period is gone, or when it belongs to another account. A write that
  changes nothing returns the row with the same `revision` and `updated_at`. Any other
  write raises `revision` by 1 and sets `updated_at`.
- `public.delete_period(p_id, p_expected_revision)` returns the deleted id, or no row on
  a mismatch.

The functions validate their input and raise SQLSTATE `22023` with a plain message.
`cadence_private.period_input_error` holds the shared rules. Its label rule is stricter
than the table check: it also refuses Unicode whitespace at either end and Unicode line
breaks, as `packages/core/src/resolvers/period.resolver.ts` does. A writer that inserts
directly is held to the table checks only, so it must send resolver-normalized values.

**Cap.** An account holds at most 500 Periods. The `before insert` trigger
`periods_enforce_account_cap` (function `cadence_private.periods_enforce_account_cap`)
takes a per-user advisory transaction lock, counts the owner's rows and raises SQLSTATE
`54000` at 500. Because it is a trigger, the cap holds for every writer: the user
functions above and any later function that inserts directly, such as integration
writes, import or the account sync apply path. The lock makes two concurrent creates at
499 run one after the other, so only one succeeds. `lib/db/periods.repo.ts` turns `54000`
from `create_period` into the limit message.

**Hard delete.** Removing a Period deletes its row. Adding it again makes a new Period
with a new id. There is no soft-delete column and no tombstone: account sync plans a
delete as "in the saved baseline, absent on one side", which needs no deleted row on the
server. Account deletion removes Periods through the `profiles` cascade.

**Account sync (Ticket 374).** Migration `20261128120000_account_sync_periods.sql`
registers `(12, 'period', null, null)` in
`cadence_private.account_sync_contract_additions`, so account sync contract 12 carries
the kind `period`: every column except `user_id`. `account_sync_snapshot()` reads the
owner's rows, and `apply_account_sync_plan` validates, locks, upserts and deletes them on
the generic UUID row path, with a compare-and-set on the whole row. The table checks
still apply to a synced row. Contracts 8 to 11 never see the kind and cannot write it;
their other writes keep hosted Periods. The minimum writer contract stays 8. The same
migration replaces the cap trigger function for one case: account sync writes with
`insert ... on conflict (id) do update`, and Postgres fires a `before insert` trigger
before it finds the conflict, so the function now lets through a row whose id the
account already holds. That is an edit, not a new Period. A new id meets the same count
as before, for every writer. The apply step also runs a plan's Period removals before its
upserts, so a plan that removes one Period and adds another fits at 500. Cadence for Mac stores Periods in SQLite schema 31
(`docs/DESKTOP_DATA_MODEL.md`, "Periods"). Smoke:
`tests/sql/ticket-374-period-sync-smoke.sql`.

Ticket 368 added no entry point. Migration: `20261126130000_periods.sql`; local check
`tests/sql/periods.sql`. `periods` and the three functions are in the RLS smoke lists
(`scripts/supabase-rls-smoke.mjs`).

### Readers: Daily Brief and advisor tips (Ticket 371)

Ticket 371 (D35) adds two readers and no schema. Both read `label`, `start_on` and
`end_on` through `listPeriodsOrNone` in `lib/db/periods.repo.ts`, as the user under RLS.
Neither reads or sends `note`. A missing `periods` table (PostgREST `PGRST205`, Postgres
`42P01`) reads as no Periods, so the code may deploy before the migration.

- **Daily Brief.** A brief that calls the model reads the Periods with a day in today or
  the 7 local days before it, through the signed-in user's client. It is not gated by the
  AI Notes source (`include_notes`). `resolveBriefPeriods` sends the opening request
  `periods` (covering today, at most 5, display order) and `recentPeriods` (ended in the 7
  days before today, at most 3, most recently ended first), each as
  `{ label, since, until }` with dates written like `today` ("Friday, October 30"; a date
  in another year carries its year) and a null `until` for an ongoing Period. Each key is
  absent when empty. A quiet day reads none. A failed read leaves the brief without
  Periods. Periods never reach the move planner, Re-check or Re-plan, and a changed
  Period does not change a saved brief.
- **Advisor tips.** With tips on, a run that has a tip to word reads the Periods with a
  day in today or the 7 local days before it, through the coach agent's client as the
  user. It is under the tips switch, not the notes choice. `resolveTipPeriods` sends the
  tip prompt `periods: [{ label, start, end }]` (at most 5, display order, ISO local
  dates). A failed read leaves the prompt without Periods.

The facts of each model call, Period labels included, are kept in `agent_run_contents`
until that row expires, as Behavior titles and day notes are.
`agent_runs.prompt_version` records the revision of the brief instructions that were
sent, so a brief with Periods carries a different revision from one without; tip runs
record `coach-tips-4`. Period labels are never written to application logs.

### Period integration writes (Ticket 370)

Migration `20261126140000_period_integration_writes.sql` lets an MCP grant, and Cadence
Chat's own grant, create, edit and end a Period. It adds no table and no column, and drops nothing.
There is no integration operation that removes a Period.

- `public.integration_lock_write` is patched by text to allow `create_period`,
  `update_period` and `end_period` under `cadence.occurrences.write`. Every operation it
  allowed before keeps its scope. The patch raises when its anchor line is missing.
- `public.integration_apply_period_write(p_key, p_hash, p_operation, p_period_id,
  p_expected_revision, p_label, p_start_on, p_end_on, p_note)` is `security invoker` with
  an empty `search_path`, executable by `authenticated` only. In one transaction it
  locks or replays by idempotency key, writes as the grant's user through
  `create_period` or `update_period`, stores a version-2 receipt of at most 100,000
  bytes and records the activity with the Period id.
- **Revision.** The contract's revision is the row's `updated_at` as a UTC instant, the
  form day notes use. The function refuses a write whose `p_expected_revision` differs
  from the stored row (`integration_conflict`), then passes the row's integer
  `revision` to `update_period`, which compares and sets it. A missing Period, or
  another account's, is `integration_not_found`.
- **End.** The service sends the full planned row. For `end_period` the function
  accepts only a change of `end_on`, to a day on or after `start_on` and earlier than
  the stored `end_on` (or any such day when the Period is ongoing). Anything else is
  `integration_period_end_refused`. "Today" comes from the profile timezone in
  `lib/services/integration-write.service.ts`, never from the caller.
- **Cap.** The insert passes the cap trigger. Its SQLSTATE `54000` becomes the contract
  error `limit_exceeded`.
- `chat_actions.kind` accepts `period` for Chat's Period writes. A separate migration,
  `20261126150000_chat_period_actions.sql`, holds only that change: it drops
  `chat_actions_kind_check` and adds it again with the new value in one transaction.
  Because it contains a `drop`, it is outside the standing approval for hosted pushes
  and needs the owner's yes. Local check: `tests/sql/chat-period-actions.sql`.

Local check: `tests/sql/period-integration-write.sql`, which also re-checks
`update_day_note` through `integration_lock_write`. The function is in the RLS smoke
function list. Period labels and notes are never written to logs or to the activity
record, which holds the operation name and the Period id.

## Google Calendar connector (Ticket 134)

Migration `20260917002649_google_calendar_connector.sql` adds owner-scoped
`google_calendar_connections` and `google_calendar_preferences`. Connections
are authenticated SELECT-only. Preferences have explicit column UPDATE grants,
owner SELECT/UPDATE RLS, and a database-incremented selection revision.
Every row references its Auth owner and cascades on deletion.

The non-exposed `cadence_calendar_private` schema holds sealed refresh credentials
and five-minute OAuth attempts. Both tables enable RLS and deny client grants.
Exact `calendar_*` server-only RPC signatures consume attempts atomically, install
credentials with generation/state compare-and-swap, and fence disconnects. They
use empty search paths and fully qualified names. PUBLIC, anon, and authenticated
cannot execute them. The server repository is the only caller. This narrowly
scoped credential exception does not authorize privileged Cadence domain reads.

AES-256-GCM binds ciphertext to purpose, owner, Google subject, generation, and
attempt hash where applicable. A key ID selects the decryption keyring. Credentials
never enter exports, sync snapshots, or desktop backups. Hosting infrastructure
backups may retain sealed ciphertext under the existing provider retention policy.
Local ownership/race verification: `tests/sql/google-calendar-contract.sql`.

Ticket 335 (migration `20261113210000`) locks the account's `auth.users` row in
`calendar_install_credential`, lets `calendar_begin_attempt` move a row that is not
`connected` to the account's current Google identity, and refuses removing the Google
identity a connected row uses (see "Calendar's Google sign-in stays while Calendar is
connected" above). A connected row is never rebound.

## Hevy, Outlook, and iCloud connector lifecycle (Ticket 235)

Migration `20261019040000_connector_lifecycle.sql` adds owner metadata for the
new hosted connectors. Google Calendar tables, functions, ciphertext, and
same-subject rules are unchanged.

- `connector_connections`: primary key `(user_id, provider)`, so each Cadence
  account has at most one connection per provider. `provider` is `hevy`,
  `outlook_calendar`, or `icloud_calendar`. `account_digest` is a SHA-256 of the
  provider-namespaced identity (Hevy `user/info` id, Outlook `tid` plus `sub`, or
  the iCloud principal href); it is never an email address. `generation` advances
  on every install, disconnect, and `reconnect_required` transition. `status` is
  `connected`, `disconnected`, or `reconnect_required`. Authenticated owners
  have column SELECT on everything except `attempt_hash`, and no write grants.
- `connector_preferences`: owner SELECT and column UPDATE of
  `selected_source_ids`, `hidden_source_ids`, `visible`, and `show_all_day`.
  The existing `cadence_calendar_private.advance_selection()` trigger advances
  `selection_revision` on every update. Hidden IDs must be a subset of selected
  IDs; Hevy rows hold no selections.
- `cadence_calendar_private.connector_credentials` holds one sealed credential
  per owner and provider, keyed to the connection's identity and generation.
  `cadence_calendar_private.connector_attempts` holds one five-minute Outlook
  OAuth attempt per owner with a sealed PKCE verifier. Both enable RLS and deny
  every client grant, including direct service-role table reads.

Exact `connector_*` RPCs are executable only by `service_role`, use empty search
paths, and take the owner from the authenticated caller or a consumed attempt.
Install is a compare-and-swap on generation (and on the attempt hash for
Outlook). A bound identity must disconnect before a different provider account
connects; `reconnect_required` keeps the binding. Reads require owner, provider,
identity digest, and generation to match a connected row. Refresh rotation
replaces ciphertext only inside the live generation. Disconnect affects one
provider: it advances the generation, releases the identity, and deletes that
provider's credential, attempts, and selections. Every row cascades from its
Auth owner, so failed Auth deletion preserves connections and successful
deletion removes them. None of these providers documents app-side revocation.

AES-256-GCM uses the separate `CONNECTOR_CREDENTIAL_*` keyring. Associated data
binds the `cadence-connector-v1` tag, provider, purpose (`credential` or
`verifier`), owner, identity digest, generation, and attempt hash. Credentials,
raw provider responses, and source records stay out of exports, BehaviorLog,
account synchronization, desktop SQLite, and user-created backups. Hosting
infrastructure backups may retain sealed ciphertext under the existing provider
retention policy. Local verification: `tests/sql/context-connectors-contract.sql`
and `tests/connector-lifecycle.test.ts`.

## Connector completion (Ticket 314, D28)

Migration `20261111140000_connector_completion.sql`. Three hosted tables, each with
`user_id`, RLS and cascade on account deletion. No grant to `anon` or
`service_role`. Ticket 321 adds the job's account selection separately.

- `behavior_source_links`: one Behavior's opt-in to one completion source. Columns
  `id`, `user_id`, `behavior_id`, `source` (`hevy`), `selector_kind` (`any` or
  `provider_keys`), `selector_keys` (account-scoped SHA-256 digests, 1–32 for
  `provider_keys`, none for `any`), `account_digest`, `enabled`, timestamps. Unique on
  `(user_id, behavior_id, source)`; a partial unique index allows one enabled `any`
  link per `(user_id, source)` (D28.4). The owner inserts, updates `selector_kind`,
  `selector_keys` and `enabled`, and deletes through RLS. A trigger binds
  `account_digest` to the source's connected account digest, so a client never
  chooses it, refuses a write while the source is not connected (turning a link off
  is allowed), and refuses a routine digest that another enabled link of the source
  already holds (invariant 11). Deleting the Behavior cascades.
- `occurrence_source_matches`: one recorded activity tied to one Occurrence.
  `activity_ref` is the contract's opaque account-scoped activity ID, never the raw
  provider ID. `role` is `completion` (the activity that changed the status, with
  `applied_event_id`) or `attached` (further evidence on a Completed Occurrence).
  `state` is `active` or `removed`; `reverted_event_id` records a connector revert.
  `scheduled_start_at` and `scheduled_end_at` (null for an exact time) are copied from
  the Occurrence by the database. Unique on `(user_id, source, activity_ref,
  behavior_id)`: an activity matches a Behavior at most once, ever. A partial unique
  index allows one `completion` match with a null `reverted_event_id` per Occurrence:
  that is a standing connector completion, and it keeps standing after the user
  changes the status. The owner reads it; only the functions below write it. The
  link foreign key sets null on link deletion, so matches stay as history.
- `connector_completion_state`: primary key `(user_id, source)`. `next_check_at`,
  `last_reconciled_at` (the last successful read), `last_attempted_at`,
  `read_cursor` (`g<connection generation>|<UTC since>`, the Hevy events cursor from
  Ticket 311; null reads in full), `consecutive_failures`, and `check_count_date` with
  `check_count` for the 24-a-day ceiling. The owner reads, inserts and updates it.

Write functions. All three are `security definer` with `search_path = ''`, take the
owner from `auth.uid()`, scope every read and write to that owner, and refuse any
`cadence_channel` claim other than none or `connector_completion`. Each locks the
Occurrence. The injected recorded instant must be within five minutes of the
database clock. Shared preconditions: the link is enabled and owned, its Behavior is
active and unarchived and owns the Occurrence; the source is `connected` with the
link's account digest; the activity ended at or before the recorded instant; its
start is within 48 hours of `scheduled_for`; and the Occurrence's local date is
today or one of the 30 prior dates in the Behavior's timezone (D28.6). A failed
precondition returns `{ applied | attached | removed: false, reason }` and writes
nothing. Malformed input raises SQLSTATE `22023`; no path uses `40001`.

- `apply_connector_completion(link, occurrence, activity_ref, start, end, revision,
  expected_latest_event_id, recorded_at)`: also requires Unresolved status, the
  expected latest status event, no match for the activity and Behavior, and no
  standing connector completion. In one transaction it sets the Occurrence Completed
  (`completed_at` = activity end, `status_marked_at` = recorded instant), inserts one
  status event with the D28.7 values (`system_rule_declared`, `derived`, `high`,
  `reason_code = connector:<source>`, `effective_at` = activity end, revising the
  prior latest event when one exists), inserts the `completion` match and cancels
  pending reminders. Callers cannot pass provenance.
- `attach_source_activity(...)`: also requires Completed status. Inserts an
  `attached` match. When an active match already exists for the same activity,
  Behavior and Occurrence and the revision is newer, it refreshes that match's
  timing facts only. It never changes a status, a status timestamp, a status event
  or a reminder (invariant 13).
- `remove_source_match(match, recorded_at)`: marks one match `removed`. When the
  Occurrence then has no active match, a connector completion stands on it, it is
  still Completed, and that completion's event is still its latest status event, it
  writes an Unresolved event with connector provenance, clears the status
  timestamps and sets `reverted_event_id`. Otherwise no status changes.

- `attach_unlinked_source_activity(occurrence, source, activity_ref, start, end,
  revision, recorded_at)` (Ticket 324, migration
  `20261113050000_count_unlinked_workout.sql`): a user session only (the job channel is
  refused). Requires an active Behavior with no enabled link to the source, a connected
  source, an ended activity on the Occurrence's own local date inside the 31-day window,
  Completed status whose latest event is the user's (`manual_tap` or `manual_text`), and no
  match for the activity and Behavior. Inserts an `attached` match with `link_id` null.
  A match with no link is the user's record: it never changes a status, and reconcile
  never removes or refreshes it. The service marks Completed first and attaches second; a
  failed attachment leaves the user's mark, and the same request retries the attachment.

`apply_occurrence_status_transition` is unchanged and still rejects `derived`.
Fixtures: `tests/sql/ticket-314-connector-completion-smoke.sql` and
`tests/sql/ticket-324-count-unlinked-workout-smoke.sql`. Repositories:
`lib/db/sourceLinks.repo.ts` and `lib/db/sourceMatches.repo.ts`.

### Account sync contract 5 (Ticket 320)

Migration `20261111160000_account_sync_connector_completion.sql` registers
`behavior_source_link` and `occurrence_source_match` as whole kinds at contract 5 in
`cadence_private.account_sync_contract_additions`, so contracts 1–4 neither receive nor
write them. `cadence_private.account_sync_snapshot()` adds each with only the fields a
Mac shows:

- `behavior_source_link`: `id`, `behavior_id`, `source`, `selector_kind`, `enabled`,
  `created_at`, `updated_at`. Never `selector_keys` or `account_digest`.
- `occurrence_source_match`: `id`, `occurrence_id`, `behavior_id`, `source`,
  `activity_start_at`, `activity_end_at`, `role`, `state`, `created_at`, `updated_at`.
  Never `activity_ref`, `activity_revision`, the scheduled window, `link_id` or the
  status event references.

Both kinds are read-only through account sync. They are not in
`apply_account_sync_plan`'s writable list, so every contract's write to them is
rejected; the link form and the connector functions stay their only writers. The
client planner lets the hosted row win, sends no hosted write for them, and drops a row
whose Behavior or Occurrence leaves the merge, as the hosted cascade does. Fixture:
`tests/sql/ticket-320-connector-completion-sync.sql`.

## Advisor day-context reads (Ticket 146)

Migration `20260919010100_add_advisor_cadence_snapshot.sql` adds owner-scoped
`read_advisor_cadence_snapshot` and `read_advisor_cadence_revision` RPCs. The
private payload helper assembles profile timezone, selected active Behaviors,
today's persisted Occurrences, duration-estimate samples, and sync coverage in
one database snapshot. The companion revision detects changed source data.
These reads use the authenticated owner's RLS context. They do not use a
service-role fallback or perform tracking maintenance.

Current-day completeness requires fresh sync coverage and no due archive.
The fresh-write configuration/state-version fence certifies current Behavior
configurations. The snapshot's `staleConfigurationCount` is diagnostic only:
occurrence generation deliberately preserves older or null lineage for past
occurrences and protected history. A lineage mismatch alone must not reject
a freshly synchronized snapshot. Stale coverage still fails closed.

The snapshot's internal duration history never leaves the web service. The
consumer projection contains opaque references and aggregate duration estimates.
The 10,000-Occurrence and 20,000-session history ceilings include an overflow
sentinel. Overflow produces unknown measured duration rather than an estimate
from truncated samples. Explicit Behavior default durations remain available.

The RPCs are internal first-party read boundaries, not advisor credentials or
grants. The disabled advisor endpoint cannot invoke them. The September 20
in-app plan reuses first-party ownership; it requires no delegated consumer token.
Migration `20260921003928_revise_advisor_completion_history.sql` extends the
shared payload/revision with all-status history. `cadence.history` contains
Completed, Not Completed and Unresolved counts per selected active Behavior for
90 complete local days. The 10,001st row makes every count null and completeness
unknown. Session overflow affects duration only; raw history never reaches the model.

Migration `20260921003952_add_daily_brief_controls.sql` adds three private,
owner-keyed RLS tables. Direct clients have no table privileges:

- `daily_brief_preferences`: enabled, optional Calendar disclosure, revision,
  captured Calendar connection generation/selection revision and update time.
- `daily_brief_runs`: latest local day/timezone, disclosure revision, status,
  attempt token and timestamps per installation. At most eight installations
  remain; new installations evict the oldest inactive attempt.
- `daily_brief_rate_limits`: at most six recent start timestamps per owner.

Public invoker RPC wrappers call narrowly granted private definer functions.
Every RPC derives `auth.uid()` and requires a matching current `auth.sessions`
row, including `not_after`. No user metadata authorizes disclosure. Atomic
owner locks enforce one account-wide active generation, six starts/minute and a
75-second lease. Completed daily requests do not generate again; only explicit
retry restarts a failed/expired attempt. A retry without a saved attempt follows
normal initial admission. Completion tokens prevent late requests from finishing
replacement leases; a delivery-fence failure can downgrade its own completion.

Migration `20261112043335_release_pending_daily_brief.sql` (Ticket 298) adds
`release_daily_brief(installation, lease, preference revision)`. Its public invoker
wrapper calls a private definer function under the same current-session check and
owner lock. It changes only the owner's matching pending lease to Failed, clears
its expiry and records the finish time. It cannot change a completed, failed or
superseded attempt. It preserves admission counts and account rate limits, so the
next request must still be a bounded deliberate retry. Device release and failed
completion cleanup use this RPC. Only a request that completed its own lease uses
`finish_daily_brief(false)` after its final context fence fails. No table shape or
synchronization contract changes.

Migration `20260926150000_daily_brief_bounded_recovery.sql` (Ticket 168) adds
`daily_brief_runs.admissions` (1–4). Server completion does not prove that the
user saw the brief, so an explicit retry may now replace a completed attempt as
well as a failed or expired one. Admissions count per installation, local date and
disclosure revision: one automatic start plus three deliberate retries. The fifth
returns `retry_exhausted`. The one-active-generation rule and six starts/minute
still apply first; no quota or admission record is cleared. A new local day or
disclosure revision starts at one. The column stores no prompt or generated text.

Migration `20261019041000_daily_brief_connector_disclosure.sql` (Ticket 239):

- `daily_brief_preferences` adds `include_outlook_calendar`,
  `include_icloud_calendar`, and `include_hevy` (default false; each requires
  `enabled`). `include_calendar` stays Google Calendar only. Each disclosure
  stores the connector fence current when it was granted:
  `outlook_connection_generation` and `outlook_selection_revision`,
  `icloud_connection_generation` and `icloud_selection_revision`, and
  `hevy_connection_generation`. Check constraints require the fence exactly when
  the disclosure is on. Existing rows read every new disclosure as off.
- `save_daily_brief_preferences_v3` saves all seven controls. Enabling Outlook or
  iCloud needs a connected `connector_connections` row with a non-empty
  `connector_preferences.selected_source_ids`; Hevy needs a connected row. A
  missing source raises `55000`. `save_daily_brief_preferences_v2` now delegates
  with the three new disclosures off, and the original three-argument save still
  delegates to v2, so older clients revoke them. Every save bumps the revision and
  deletes the owner's `daily_brief_runs`.
- `daily_brief_connector_fence_is_current(user_id)` (private, not granted to
  clients) checks each disclosed source's connected status, generation, and
  selection revision. `daily_brief_calendar_fence_is_current` keeps its signature
  and now also requires it, so the installed `begin_daily_brief` and
  `finish_daily_brief` fence the new sources without being rewritten.
- `read_daily_brief_preferences` returns the new keys. The repository treats a
  missing key as off and rejects a disclosure without its fence.

Migration `20261120100000_ai_features_approval.sql` (advisor 4F, owner decision D2):

- One AI features approval covers Daily Brief, Advisor tips, Chat and every source.
  The source choices on `daily_brief_preferences` (Notes, reminder history, the
  connected-sources choice and its four exclusions) are now shared by all three
  features. The two checks that required them off while Daily Brief is off
  (`..._optional_sources_need_enablement`, `..._source_choice_needs_enablement`)
  are dropped. `save_daily_brief_preferences_v4` still enforces the old rule for
  older clients.
- `cadence_advisor_private.ai_feature_settings` (user_id, approved_at, tips_enabled,
  chat_enabled, revision, updated_at), RLS forced, no table grants. No row means the
  person has not answered: tips and Chat read as off.
- `read_ai_settings()` returns the approval, the three switches and the shared
  source choices. It reads by `auth.uid()`, so the person's session and Cadence's
  agent tokens (coach, chat) can both call it. App helper:
  `lib/services/ai-settings.service.ts` (`readAiSettings`, `aiFeatureOn`,
  `aiSourceAllowed`).
- `save_ai_settings(daily_brief_enabled, tips_enabled, chat_enabled,
  use_connected_sources, four exclusions, include_reminder_history, include_notes,
  expected_revision)` needs the person's own session. It records `approved_at` on
  first save. It writes the Daily Brief row only when one of its fields changes, so a
  tips or Chat change keeps today's saved brief. A stale Daily Brief revision raises
  `55000`.

Migration `20261110150000_daily_brief_connected_sources.sql` (Ticket 306, additive):

- `daily_brief_preferences` adds nullable `use_connected_sources`,
  `exclude_google_calendar`, `exclude_outlook_calendar`, `exclude_icloud_calendar`
  and `exclude_hevy`. A check constraint keeps all five null or all set; another
  requires every one false while Daily Brief is off. Null means the row predates
  the one choice. No existing row is rewritten.
- `read_daily_brief_preferences` keeps every earlier key and adds
  `use_connected_sources` and `excluded_sources` (`google_calendar`,
  `outlook_calendar`, `icloud_calendar`, `hevy`). For a null row it derives them:
  the choice is on when Daily Brief is on and at least one source was allowed; then
  every source that was not allowed is excluded. With nothing allowed the choice is
  off and nothing is excluded.
- `save_daily_brief_preferences_v4(enabled, use_connected_sources, four exclusions,
  include_reminder_history, include_notes, expected_revision)` stores the choice,
  sets the per-source `include_*` columns false and their fences null, bumps the
  revision and deletes the owner's `daily_brief_runs` (and tip deliveries when
  Daily Brief turns off). Disabled with any other value on raises `22023`; a stale
  revision raises `55000`. It does not require a source to be connected: a source
  connected later is covered. Granted to `authenticated` only.
- `daily_brief_calendar_fence_is_current` keeps its signature and now checks only
  the caller. Covered sources follow their current connection, so `begin_daily_brief`
  and `finish_daily_brief` fence on the stored revision; the service fences each
  run on the connection and selection it read at the start.
- The per-source `include_*` columns and `save_daily_brief_preferences_v3` remain
  for clients built before this migration.

Migration `20260926170000_daily_brief_analysis_sources.sql` (Tickets 169, 172, 173):

- `daily_brief_preferences` adds `include_reminder_history` and `include_notes`
  (default false; both require `enabled`). `save_daily_brief_preferences_v2` saves
  all four controls. The original three-argument save now revokes both optional
  sources, so an older client never keeps or grants them silently. Every save
  bumps the revision, which fences in-flight briefs.
- `read_advisor_analysis_snapshot(target_local_date, history_start_local_date,
  selected_behavior_ids, include_reminders, include_notes, revision_only)` is a
  public invoker wrapper over a private definer function. It requires the current
  session, today's owner-local date and exactly 90 prior days, and filters every
  table by the caller. It returns history occurrences (slot, status, latest mark,
  configuration event), status events, configuration events (kind, effective time,
  changed fields, reminder toggles), and optionally reminder deliveries and Notes.
  Undisclosed optional sources return `not_permitted`; requested flags cannot
  override disclosure. Notes come only from Not Completed occurrences, trimmed to
  280 characters, at most 200 most recent. Row limits plus one signal a cap
  (10,000 occurrences, 20,000 events, 2,000 configuration events, 10,000
  deliveries). The payload's SHA-256 revision fences delivery; `revision_only`
  returns only that hash.
- `daily_brief_tip_deliveries` stores `(user_id, fingerprint, last_shown_local_date)`.
  The fingerprint is a server SHA-256 of lane, Behavior, subject and evidence band;
  no finding or generated text is stored. A shown tip records its own band and the
  two adjacent bands, so evidence at a band edge stays in cooldown. `record_daily_brief_tip` writes only for
  the caller's completed attempt with the same lease and preference revision within
  two minutes of completion. Rows older than 30 days and beyond 64 per owner are
  pruned. Disabling Daily Brief deletes them; account deletion cascades.

Preferences start disabled. Saving controls increments their revision and clears
attempts. Calendar disclosure records the current selected-calendar revisions;
a changed connection/selection requires renewed disclosure. Disabling clears
attempt rows. All three tables cascade on account deletion. Latest attempt/rate
metadata otherwise persists until replacement; this is not a timed deletion SLA.
No prompts, model output, raw facts or credentials are persisted in these tables.
Rollback disables the feature or removes the server key; keep additive migrations
until a separately reviewed removal migration is needed.

Migration `20260927173716_fix_daily_brief_nonretryable_conflicts.sql` changes
the Daily Brief stale-preference and stale-Calendar guards from `40001` to
`55000`. These are application conflicts; retrying the same database transaction
cannot refresh the supplied revision or renew disclosure. The repository already
maps `55000` to `context_changed`, which the route returns as HTTP 409. The
migration preserves the installed function bodies and privileges. It patches
the v2 preference writer when present, otherwise the original writer. No table,
RPC signature, generated TypeScript type, consent rule or admission limit changes.

Migration `20260919010200_add_advisor_read_admission.sql` adds private operational
read-admission state. Each row binds its lease to `user_id` and `client_id`; it
contains no titles, context, provider payloads, or credentials. Account deletion
cascades to these rows. The acquire/release RPCs derive ownership from `auth.uid()`.
An account-wide transaction lock serializes admission. At most six reads start
per minute across the account, with one active lease per account/client.
Lease-specific release cannot release a replacement request.

The table enables RLS and denies direct client table privileges. Exact function
grants exclude anon and service-role callers. Cleanup removes old owner metadata
on later calls; inactivity can retain rows until the next call or account deletion.
This is not a guaranteed one-day deletion schedule. The first-party generation
metadata policy is documented above and in `docs/OPERATIONS.md`.

## Advisor historical completion-time projection

The advisor snapshot now projects existing `occurrences.status_marked_at` as
`historyOccurrences[].statusMarkedAt`. No table, capture field or status semantics
change. Current Completed snapshots provide one mark per Occurrence; the separate
status-event ledger remains audit history, not independent timing samples.
No fallback uses note-update times or ambiguous historical event backfills.

The private snapshot payload and its revision hash include the mark, so a changed
completion mark invalidates pending contexts. Owner filters, RLS, selected active
Behaviors and bounded history reads remain. The optional parser field supports
unmigrated environments as `source_unavailable`, never invented finish-time data.
Shared summaries use `docs/DATETIME_STRATEGY.md`; no raw private mark timestamps
enter the model or inspector. The SQL function signature still returns JSON, so
public generated database types have no new columns or RPC arguments.

## OAuth and integration persistence (Ticket 222)

Migration `20261018160000_add_oauth_integration_persistence.sql` adds the
database objects for Cadence's OAuth authorization server and MCP integration
bookkeeping. It changes no existing product table. Forward migration
`20261018164000_expand_integration_replay_capacity.sql` raises the private
idempotency result bound without changing columns, RPC signatures, or grants.

Platform impact: hosted web database only. Desktop: not applicable. No synced
table changes, and these records never enter account-sync snapshots, desktop
SQLite, exports, BehaviorLog bundles, or backups made by Cadence. Marketing and
future mobile: not applicable.

### Schema and access

All tables are in `cadence_oauth_private`, which the Data API does not expose.
Every table enables RLS without policies. `public`, `anon`, `authenticated`, and
`service_role` have no schema usage and no table grants. Clients reach the data
only through the `SECURITY DEFINER` functions below. Each pins
`search_path = ''` and uses fully qualified names.

| Table | Contents | Owner link |
|---|---|---|
| `clients` | DCR registrations and cached CIMD metadata: `client_id`, `registration_type` (`dcr` or `cimd`), name, client and logo URIs, redirect URIs (1–10; HTTPS or loopback HTTP, no fragments), `application_type`, bounded metadata JSON, `verified_client`, CIMD `metadata_expires_at`, DCR `registration_expires_at`, `disabled_at` | Not user data |
| `grants` | One active grant per user, client, and resource: granted scopes, created, updated, last used, revoked time and reason | `user_id` cascade |
| `authorization_codes` | Code SHA-256 hash, grant, client, redirect URI, PKCE S256 challenge, resource, scopes, expiry at most 10 minutes after creation, `consumed_at`, issued `family_id` | `user_id` cascade |
| `token_families` | One family per code exchange; absolute expiry; revoked time and reason | `user_id` cascade |
| `tokens` | Access and refresh token SHA-256 hashes, type, family, grant, scopes, resource, expiry, refresh `rotated_at`, `revoked_at` | `user_id` cascade |
| `activity` | Grant, client, operation name, up to 25 target UUIDs, outcome, error code, time. No free text or payloads | `user_id` cascade |
| `idempotency_records` | User + client + key, operation, request hash, `pending` or `completed`, stored result (at most 512 KiB of `jsonb::text`), 24-hour expiry | `user_id` cascade |
| `external_references` | User + client + entity type + entity id + external id (Facets foundations). Unique per user and client on both the external id and the entity. v1 supports `behavior` only and cascades from `behaviors` | `user_id` cascade |
| `rate_limit_counters` | Fixed-window counters for `mcp_read` and `mcp_write` per grant, and `client_registration` per SHA-256 source hash | Grant cascade |

Scopes are exactly `cadence.read` (always required), `cadence.occurrences.write`,
and `cadence.behaviors.write`. `verified_client` (`claude`, `claude_code`,
`chatgpt`) is accepted only for the exact known identity. A check constraint
enforces it: Claude Code's CIMD URL, ChatGPT's CIMD URL or `chatgpt.com`
connector redirects, and Claude's `claude.ai` or `claude.com` MCP callback for
DCR. Migration `20261031003000_allow_claude_web_cimd_label.sql` also accepts
`claude` for Claude web's CIMD URL
(`https://claude.ai/oauth/mcp-oauth-client-metadata`) with exactly the
`https://claude.ai/api/mcp/auth_callback` redirect; before it, storing that client
failed the check and `/oauth/authorize` returned 503. The app applies the same
condition before labelling, so any other redirect list registers unverified.
Local verification: `tests/sql/ticket-232-claude-web-cimd-label.sql` and
`tests/oauth-claude-web.local-integration.test.ts`.

`launch_rate_limits` is not reused. It is keyed by account and requires a user,
while client registration happens before sign-in and MCP limits apply per grant.

### Retry result size

The contract still caps outputs at 100,000 UTF-8 bytes of compact
`JSON.stringify(value)`. Existing output notes remain untruncated; the
2,000-code-point note limit applies only to MCP inputs. PostgreSQL measures
storage with `octet_length(result::text)`, including JSONB separator whitespace
and numeric exponent expansion. A 100,000-byte storage bound is therefore too
small. Even 256 KiB can reject a contract-valid Behavior with many schedules
whose recurrence intervals use large exponents.

The 512 KiB bound remains unchanged. The original projected-JSON storage tests
still cover JSONB numeric expansion and the independent 524,288/524,289-byte
storage boundary. Ticket 225 now stores only `{version: 2, output_json: string}`,
where `output_json` is the exact compact public response, capped at 100,000 UTF-8
bytes inside the product transaction. It does not store raw rows or a second
copy of the response. JSONB string escaping adds at most one byte per input byte
(the JSON text contains no raw control characters), plus fewer than 100 fixed
wrapper bytes. Thus every accepted response uses at most 200,100 bytes, below
524,288, regardless of Unicode, escapes, schedule count or exponent-form numbers.
Numbers remain inside the string and never expand into PostgreSQL numeric text.
Revisit this proof if the receipt shape or wire cap changes. Existing version-1
receipts remain readable for their original 24-hour window; new writes never
produce them. Storage capacity does not replace precommit response validation.

`tests/integration-idempotency.local-integration.test.ts` validates both direct
projected JSON and the minimal version-2 receipt through real authenticated
begin/complete/replay RPCs. It covers long notes, exact wire limits, Unicode,
escapes and large exponent-form numbers. Set `CADENCE_LOCAL_SUPABASE_DB_URL` only
to an isolated loopback database; each SQL case rolls back. The write-handler
live suite also proves 99,999/100,000-byte acceptance and 100,001-byte rollback.

Deployment evidence: repository and workspace records report no hosted push of
Ticket 222. Hosted state was not queried during this correction; no hosted action
was authorized. The forward migration supports both clean resets and databases
that already applied the original migration. Regenerated public database types
remain unchanged because this migration changes only a private check constraint.

### Lifetimes

| Record | Lifetime |
|---|---|
| Authorization code | 10 minutes, single use |
| Access token | Up to 1 hour, capped by the family's 90-day absolute expiry |
| Refresh token | 30 days idle, capped by the family's 90-day absolute expiry |
| Unused DCR registration | 24 hours until its first consent |
| CIMD metadata cache | Caller-supplied, at most 24 hours |
| Idempotency record | 24 hours; a `pending` claim older than 2 minutes can be reclaimed |
| Activity | 90 days |
| Rate-limit windows | `mcp_read` 120 per 60 s, `mcp_write` 30 per 60 s, `client_registration` 10 per hour |

The functions fix these values; callers cannot choose them.

### Token-endpoint functions (`service_role` only)

- `oauth_register_client(...)` inserts a DCR client or upserts cached CIMD
  metadata. It rejects a CIMD refresh that collides with a DCR id.
- `oauth_get_client(client_id)` returns client metadata, or null for unknown,
  disabled, or expired unused clients. `metadata_stale` tells the caller to
  refetch CIMD metadata.
- `oauth_exchange_authorization_code(...)` locks the code, burns it on any
  failed check (expiry, client, exact redirect URI, resource, PKCE S256, revoked
  grant), and issues one access and one refresh token in a new family. A second
  use of a consumed code revokes the family issued from it.
- `oauth_rotate_refresh_token(...)` rotates a refresh token. It may narrow
  scopes but never widen them. Reuse of a rotated token revokes the whole
  family, including the newest access and refresh tokens. Both new token expiries
  are capped by the family's absolute deadline.
- `oauth_verify_access_token(hash, resource)` checks type, expiry, revocation,
  family, grant, client, and exact resource. It returns the user, grant,
  client, and effective scopes: the token's scopes intersected with the
  grant's. It rejects a family at or after its absolute deadline, even for
  previously issued overlong tokens, and returns the earlier token/family expiry.
  It updates `last_used_at` at most once a minute.
- `oauth_revoke_token(hash, client_id)` implements RFC 7009. A refresh token
  revokes its family; an access token revokes itself.
- `oauth_consume_rate_limit(action, grant_id, source_hash)` returns `allowed`,
  `limit_count`, `remaining`, `reset_at`, and `retry_after_seconds`.
- `oauth_purge_expired()` deletes expired codes, access tokens, families past
  absolute expiry, unused DCR clients, idempotency records, activity older than
  90 days, and idle counters. Run it from scheduled maintenance.
- `oauth_revoke_all_grants()` is the incident function. It revokes every active
  grant with its families, tokens, and unconsumed codes.

Migration `20261019025157_enforce_oauth_family_deadline.sql` replaces only
`oauth_rotate_refresh_token` and `oauth_verify_access_token`. It preserves their
signatures, service-role execution grants, SECURITY DEFINER and empty search
path. It changes no rows or table shapes. New code exchanges already create a
fresh 90-day family with one-hour access and thirty-day refresh expiries.
The local regression `tests/sql/ticket-232-oauth-family-deadline.sql` covers
existing overlong tokens, expired/equal/future deadlines and ordinary issuance.

Token-endpoint functions that can revoke return `{ ok: false, error }` instead of
raising. Raising would roll back the reuse revocation.

### User-session functions (`authenticated` only)

- `oauth_approve_consent(...)` validates the client, the redirect URI (exact, or
  port-agnostic for loopback), the scopes, and the resource. It creates or
  updates the caller's grant, clears the client's unused-registration expiry,
  and stores a 10-minute code hash. Re-consent stores exactly the approved
  scopes, so an explicit narrowing applies immediately. Step-up keeps earlier
  scopes through `oauth_finish_pending` (below).
- `oauth_list_grants()` lists the caller's active grants for Connected apps.
- `oauth_revoke_grant(grant_id)` revokes the caller's grant, all of its tokens,
  and its pending codes. The next token check fails.
- `oauth_list_activity(limit, before)` returns the caller's last 90 days of
  activity (operation, outcome, error code, time), at most 100 rows a page.

### Integration-session functions (`authenticated` with `cadence_grant_id`)

These require the internal token's `cadence_grant_id` claim for a grant the
caller owns. Ordinary web sessions lack the claim and are rejected. Client
attribution comes from the grant, never from arguments.

- `integration_record_activity(operation, target_ids, outcome, error_code)`
  also deletes the caller's activity older than 90 days.
- `integration_idempotency_begin(key, operation, request_hash)` returns
  `started`, `replay` with the stored result, `mismatch`, or `in_progress`.
  `integration_idempotency_complete` stores the result.
  `integration_idempotency_release` drops a pending claim after a failed write.
  The claim and the product write are separate calls, so a crash between them
  leaves a pending claim that expires after 2 minutes.
- `integration_link_external_reference(entity_type, entity_id, external_id)`
  returns `linked`, `existing`, or `conflict`. It requires a caller-owned
  Behavior. `integration_find_external_reference` and
  `integration_list_external_references` (at most 200 ids) read links for the
  current client.

### Account deletion

Deleting the Auth user cascades through grants, codes, families, tokens,
activity, idempotency records, external references, and per-grant counters.
DCR and CIMD client rows are not user data and remain until purge.

Repositories: `lib/db/oauth.repo.ts` (token endpoint, consent, Connected apps)
and `lib/db/integration.repo.ts` (integration session). Local verification:
`tests/sql/ticket-222-oauth-persistence-smoke.sql`.

### OAuth pending authorization (Ticket 226)

Migration `20261018170000_oauth_authorization_requests.sql` adds private
`pending_authorizations`. This is pre-login protocol state, not a user-owned
tracking table. It stores a random request UUID, SHA-256 browser-secret hash,
client ID, exact redirect URI, S256 challenge, resource, requested tracking
scopes, `offline_access`, client state (up to 4,096 characters since migration
`20261128060000_oauth_state_length.sql`, Ticket 381; 1,024 before), and a ten-minute expiry. RLS is enabled;
no API role has direct table access. Expired rows are removed at creation and by
`oauth_purge_expired`. A request becomes account-bound only through explicit
consent with the signed-in user's database client.

`oauth_create_pending` is service-role-only. Authenticated
`oauth_read_pending` and `oauth_finish_pending` require the browser-secret hash.
The finish function locks and consumes the request in the same transaction as
`oauth_approve_consent`. Since Ticket 259 it accepts any valid advertised scope
set (see below); before that it accepted only a subset of requested scopes.
A null scope list denies and consumes without creating a grant.

Migration `20261030230000_oauth_reconsent_keeps_granted_scopes.sql` (Ticket 232
follow-up) keeps earlier permissions on step-up re-consent. `oauth_read_pending`
also returns `granted_scopes`: the caller's active grant scopes for the same
client and resource, or an empty list. The consent screen shows them as already
granted and selected. `oauth_finish_pending` accepts any subset of requested plus
already granted scopes. Another account's grant and revoked grants never count.
No table or signature changes; both functions keep their grants. Local
verification: `tests/sql/ticket-232-oauth-reconsent-scopes.sql`. The server
also requires a same-origin POST and a matching HttpOnly cookie. Neither the
browser secret nor the client state appears in the consent URL.

Migration `20261031210000_oauth_consent_offers_advertised_scopes.sql` (Ticket
259) lets the user approve scopes the client did not request. The consent screen
offers all three tracking scopes with every write selected (owner decision,
October 31, 2026). `oauth_finish_pending` now checks only `scopes_valid`:
`cadence.read` is required, only the three advertised scopes are allowed, and
duplicates are rejected. The removed check limited approval to requested or
already granted scopes. `oauth_approve_consent` still stores exactly the
submitted set, so the grant and the code (and the token response) hold what the
user left on, and an explicit narrowing still narrows. Step-up keeps earlier
scopes because `oauth_read_pending` still returns `granted_scopes` and the
screen submits them selected. No table or signature changes; the function keeps
its grants (authenticated only). Local verification:
`tests/sql/ticket-259-consent-offers-advertised-scopes.sql` and the updated
`tests/sql/ticket-232-oauth-reconsent-scopes.sql`. The hosted push needs the
owner's explicit go.

Codes and token families gain an `offline_access` boolean, separate from the
three data-access scopes. Token responses include that permission when approved.
The existing one-hour access, thirty-day refresh idle and ninety-day absolute
family lifetimes remain. PKCE and browser-secret checks compare fixed-size
hashes without a data-dependent early exit. Token lookup remains an indexed
SHA-256 hash lookup. OAuth admission adds `oauth_request` (60/minute per source)
and `oauth_global` (600/minute across sources) to the existing private counters.
Registration additionally retains its 10/hour source limit and 24-hour unused
registration expiry. Tracking tables and desktop sync contracts do not change.

## Integration write transactions (Ticket 225)

Migration `20261018180000_integration_atomic_writes.sql` adds two authenticated
integration functions. Neither grants direct access to the private schema or
adds columns to synced tables.

- `integration_lock_write(key, operation, hash)` validates the active grant,
  authenticated owner, and operation scope. Its privileged work is limited to
  private replay bookkeeping. It holds an advisory lock and a replay-row lock
  until the calling transaction finishes.
- `integration_apply_write(operation, key, hash, rpc, args, as_of, external_ref)`
  runs as the authenticated caller under RLS. A fixed allowlist routes resolver
  plans to the existing status and Behavior graph transactions. Notes use the
  same normalized, expected-note update as the web service, with an additional
  `updated_at` check. Behavior reads share the existing configuration-writer
  advisory lock; no direct Behavior UPDATE privilege is added.

Forward migration `20261018190000_validate_integration_write_results.sql`
replaces the initial raw-snapshot receipt with a validated public response.
The public RPC signature and caller-RLS boundary remain unchanged. Pure helper
functions live in the unexposed `cadence_private` schema with pinned empty
search paths and authenticated-only execution.

Preparation runs the existing product RPC in a PL/pgSQL exception block. A
private SQLSTATE rolls back every product, event, reminder and link write while
retaining the local response-source value. TypeScript runs the same public
serializers and contract schema validator against that actual prospective row.
No business rules move into SQL. This adds one RPC round trip and one rolled-back
execution per new write; completed retries skip preparation.

Commit reruns the same resolver plan under the existing row/advisory locks.
It compares a SHA-256 fingerprint of the actual response-source data with the
prepared fingerprint before persisting anything. All serializer inputs,
including account timezone, derived-state clock, category and note text,
participate. A concurrent change that affects the response returns `conflict`
and rolls back the complete write. Only database-generated UUIDs and the root
revision timestamp are excluded: fixed, typed output paths receive their actual
committed values. Schedule metadata unused by serializers is omitted. UUIDs
remain valid UUID strings; timestamps use the same UTC fractional formatting
as Temporal. No user-authored field or derived label is patched.

The JSON patch helper preserves JavaScript number/string encoding and object
order. SQL measures the exact final compact UTF-8 text after scalar replacement;
anything above 100,000 bytes raises `limit_exceeded` before commit. The schema
validated by TypeScript therefore still applies to the committed response,
including at the exact byte boundary. A defensive response check remains in the
service, but it is no longer the write admission check.

Only `{version: 2, output_json}` persists in the retry record. Identifiers and
status needed for repair come from that output. The response retains its original
revision, timezone and derived day state across later edits. External references,
product rows, history, reminder cancellation, the receipt and successful activity
commit together. Any conflict, output failure or receipt failure rolls them back.
The handler releases its pending claim on rejection and records a failed attempt;
a process interruption leaves only the normal expiring pending claim. Successful
lost-response retries repair the usual occurrence/reminder work and web caches.

Status writes keep `explicit_user_mark` / `explicit_user_correction`, confidence
`high`, and use the already-supported `manual_text` capture method. The existing
status RPC now accepts `manual_text` alongside `manual_tap`. Behavior definition
and configuration events retain `manual` and the existing reason codes. No
vocabulary or desktop migration changes. Linked desktop receives ordinary
Behavior, Occurrence, and event rows through existing synchronization.
Marketing and future mobile have no implementation changes.

Verification: `tests/integration-write.test.ts` and opt-in
`tests/integration-write.local-integration.test.ts` cover validation, permission
checks, concurrency, exact replay, rollback, ownership, and web/desktop row
compatibility. Use only an isolated loopback database and the local integration
test environment documented in `docs/SUPABASE_WORKFLOW.md`.

## Advisor agents: first-party caller, run log and spend budget (advisor plan Phase 1A)

Migrations `20261116200000_agent_first_party_caller.sql` and
`20261116201000_agent_runs_and_spend_budget.sql`. Plan: the advisor three-agent
design plan, "Shared infrastructure". No user-visible change except the
`budget_reached` notice.

### First-party caller

Cadence's own agents (`daily_brief`, `coach`, `chat`) call the integration
operations as the signed-in person. Each agent mints its own token channel
(`cadence_channel` = the agent name, no `cadence_grant_id` claim;
`lib/integrations/agent-caller.ts`).

- `cadence_oauth_private.clients` gains `registration_type = 'first_party'`: one
  row per agent (`client_id` `cadence:agent:<agent>`, labels "Cadence Daily
  Brief", "Cadence advisor", "Cadence chat"), no redirect URIs, never purged.
  `active_client()` skips them, so no OAuth flow can reach them.
- `cadence_oauth_private.agent_channels` (channel, client_ref, default_scopes)
  holds each agent's scopes: `daily_brief` and `coach` read only, `chat` the MCP
  set. Phase 2 adds move and propose scopes. A change here takes effect on the
  agent's next run, without a deploy.
- `agent_ensure_grant()` creates or refreshes the person's grant for the token's
  agent (`resource = 'urn:cadence:first-party'`) and returns grant id, client id,
  label and scopes. `current_integration_grant()` resolves an agent token to
  that grant, so idempotency records (keyed by `client_ref`), activity (labelled
  by `client_name`) and rate-limit counters (keyed by grant) work unchanged.
  MCP tokens cannot resolve a first-party grant.
- `oauth_list_grants`, `oauth_list_activity` and `oauth_revoke_grant` ignore
  first-party grants (Settings shows connected AI apps only);
  `oauth_revoke_all_grants` leaves them in place.

### Run log (settles Ticket 185)

Schema `cadence_advisor_private`, RLS on with no policies; reached only through
the functions below, which accept only an agent token and take the agent and
person from it.

- `agent_runs`: one row per run. Agent, trigger (`on_demand`, `retry`,
  `refresh`, `scheduled`, `chat_turn`), model, prompt version, local date and timezone,
  input hash, model calls, input/cached/output/reasoning tokens, cost (sum of
  the run's settled reservations), tool calls, outcome (`success`,
  `refused_budget`, `invalid_output`, `model_error`, `timeout`, `superseded`,
  `error`), error code and reason, linked proposal ids, start and finish times.
  No text. Kept long-term.
- `agent_run_contents`: text for a run (`input` and `output`, with a sequence
  number). `expires_at` is 30 days after it is written, or the end of the run's
  local day when the text is calendar-derived. The Daily Brief marks its facts
  and output calendar-derived when they include calendar events or travel facts.
- Functions: `agent_run_start`, `agent_run_finish`, `agent_run_store_content`
  (also deletes the person's expired content). `purge_expired_agent_run_contents()`
  is service-role only; the daily `/api/occurrences/sync` cron runs it
  (`lib/services/agent-run-maintenance.service.ts`).
- `daily_brief_runs` keeps the brief's per-installation lease and rate limits.
  Coach and chat get their own leases when they are built.

### Spend budget

- `agent_budget_settings` (one row: monthly total, global daily breaker),
  `agent_budget_shares` (per-agent monthly share, `protected`),
  `agent_budget_account_overrides` (optional per-account total or share).
  Values and how to change them: `docs/COSTS.md`, "Advisor agent budget".
- `agent_spend_reservations`: one row per model call, with the estimate, the
  settled actual and the account's local month. `agent_spend_global_day` counts
  all accounts per UTC day.
- `reserve_agent_spend(run_id, model, estimate)` refuses (`agent_share`,
  `account_total` or `global_day`, with retry-after and reset time) or reserves.
  `settle_agent_spend(reservation_id, actual)` settles once.

### Account deletion

Deleting the Auth user cascades through agent grants, runs, contents,
reservations and overrides. Seeded first-party clients and budget settings are
not user data.

Repositories: `lib/db/agent-runs.repo.ts`. Local verification:
`tests/sql/advisor-1a-agent-foundations-smoke.sql` and
`tests/agent-caller.local-integration.test.ts`.

## Saved Daily Brief (advisor plan Phase 3, workstream 3A2)

Migration `20261118130000_daily_brief_saved_days.sql` keeps the brief that was shown,
so every later open that day, on any device, gets the same brief with no model call.
This is the one place Daily Brief output is stored outside `agent_run_contents`.

- `daily_brief_days` (private, owner-only forced RLS, no client table privileges): one
  row per account and local date. Timezone, the run id of the shown brief, `briefing`
  (the shown brief as JSON without its move lines, at most 64 KB), `with_moves`
  (whether the shown brief offered move lines), `refreshes_used` (0–2),
  `briefs_shown` (1–10) and first and last save times. Move lines are not copied here:
  they live in `move_proposals` and are read back with their current answers.
- `begin_daily_brief(installation, retry, expected_revision, refresh, moves)` returns
  `saved` with the stored brief when one exists for today in the same timezone, unless
  the request is a refresh or a client that wants move lines found a brief saved
  without them (that upgrade is a new, uncounted morning brief). A refresh with two
  already used returns `refresh_limit_reached`; a refresh with nothing saved is the
  morning brief. The three-argument form stays for callers built before Phase 3.
- `save_daily_brief(installation, lease, expected_revision, run_id, refresh,
  with_moves, briefing)` stores the brief and completes the lease in one step. The app
  shows a brief only after this returns true. A refresh save counts one refresh; a
  failed attempt counts nothing.
- `agent_brief_refresh_funded(typical_microdollars)` (the `daily_brief` agent only)
  says whether one more brief still leaves the rest of the month's morning briefs
  funded from the Daily Brief share. The service refuses a refresh with
  `budget_reached` otherwise.
- Retention: `purge_ended_daily_brief_days()` (service role) clears `briefing` once
  the row's local day has ended. The daily maintenance run calls it beside
  `purge_expired_agent_run_contents()` and 3A1's brief move text purge. The count row
  stays; account deletion cascades.
- Invalidation: migration `20261119090000_daily_brief_saved_days_preference_reset.sql`
  adds a trigger on `daily_brief_preferences`. Any write that changes the revision
  clears the owner's saved `briefing` (and `with_moves`), so the next open builds a new
  morning brief under the new source choice. `refreshes_used` is kept, so changing a
  setting never grants extra refreshes.

## Coach signals in shadow (advisor plan Phase 3, workstream 3D)

Migration `20261118233000_coach_shadow_signals.sql`. Plan: the advisor three-agent
design plan, "Persistent coach", "How it runs", steps 1 and 2 in shadow. Nothing is
shown to the person; Phase 4 matches the signals to advice cards.

- `cadence_advisor_private.coach_signals`: one row per signal per account per local
  day. `kind` is `completion_drop`, `repeated_move`, `late_marking`,
  `new_behavior_settled` or `brief_answers` (version 1), or, since version 2 (Phase 4,
  migration `20261119220500`), `weekly_numbers`, `weekday_gap`, `time_of_day_gap`,
  `timing_mode_gap`, `steady_behavior`, `never_done`, `dip_recovery`, `day_shape`,
  `unmarked_items`, `marking_time`, `done_together`, `crowded_hour`, `setup_gaps`,
  `reminder_response`, `session_length` or `moved_vs_unmoved`, or, since version 3
  (`coach-signals-3`, migration `20261122030000`), `sub_behavior_dropoff`: one step of a
  routine is done much less often than its sibling steps over 28 days. Its facts are
  `parent_behavior_id`, `step_rate`, `step_completed`, `step_resolved`,
  `sibling_rate`, `sibling_resolved`, `other_steps` and `gap`. Version 4
  (`coach-signals-4`, Ticket 359) is written only while `CADENCE_ALONGSIDE` is on and adds
  no kind: each Behavior carries its effective alongside value, `crowded_hour` leaves
  alongside items out of the hour, and `done_together` facts add booleans `alongside` and
  `other_alongside` (the signal's Behavior and the other one). Ticket 360 extends version
  4: `setup_gaps` also reports an open alongside question (not answered while Cadence
  guesses yes, `alongsideQuestionOpen`). A Behavior's row adds boolean
  `alongside_unanswered` and appears when that alone is true; the account-wide row adds
  the count `without_alongside_answer`. Ticket 385's card `do-it-during-something-else`
  reads the Behavior row's `alongside_unanswered`; it ships as a draft and shows no tip
  until the owner reviews it. `signal_version`'s check is
  a pattern, so no migration was needed. With the flag off the visit writes the base
  version, unchanged. Versions 5 and 6 (`coach-signals-5`, and `coach-signals-6` while
  `CADENCE_ALONGSIDE` is on; Ticket 372, D35) replace versions 3 and 4 and add no kind.
  The visit reads the first and last day of the account's Periods under RLS (never a
  label or a note) and every `completion_drop` row gains two counts:
  `recent_period_days`, the days of the recent 14 that a Period covers, and
  `baseline_period_days`, the days of the 28 before them. Both are 0 when no Period
  covers a day. A Period is annotation only: the counts change no rate, no threshold
  and no decision about which signals fire. Version 6 is version 4 plus these counts.
  No migration was needed. Rows stored under versions 3 and 4 stay as written and stay
  readable: no reader branches on `signal_version`, a visit replaces only its own local
  day, and a `completion_drop` row without the two counts reads as "not counted". At most
  one row per kind per Behavior and one account-wide row per kind; `behavior_id` is null for an
  account-wide signal; `facts` (at most 4 KB) holds counts, dates, weekdays and
  local times of day only, never titles, notes, Period labels or calendar data; `signal_version`
  names the resolver version; `run_id` links the visit's `agent_runs` row. RLS on,
  no policies, no grants to any API role. Rows older than 180 days are removed when
  the same account is visited again.
- `coach_due_accounts(after, limit)`: service role only. Returns user ids (in id
  order after the cursor) and local dates for accounts where it is 03:00 to 05:59
  local time, active in the last seven days (a status mark, a move or a sign-in),
  with no successful visit that local day and fewer than three tries. Reads no
  other column for the caller.
- `coach_record_signals(run_id, signal_version, signals)`: coach token only, for an
  unfinished coach run of the caller. Replaces that local day's signals, so a
  re-run is safe.
- Each visit is one `agent_runs` row: agent `coach`, trigger `scheduled`, no model
  call. Thresholds and definitions: `packages/core/src/resolvers/coach-signals.resolver.ts`.
  Job: `lib/services/coach-signals-job.service.ts` (database access in `lib/db/coach-signals.repo.ts`), hourly cron
  `/api/advisor/coach/signals/process`. It reads `move_proposal_answers` when that
  table exists (Phase 3A1) and each brief proposal's final status otherwise. It reads
  `periods` when that table exists (migration `20261126130000`) and counts no Period
  day otherwise.
- Account deletion cascades; deleting a Behavior removes its signals.
- `advisor_read_pairing_evidence(local_date)` (Ticket 361, D33; migration
  `20261126200000_alongside_pairing_evidence_and_brief_asks.sql`): the Daily Brief and
  Chat agent tokens only (`daily_brief`, `chat`); the person's session, the coach token
  and MCP grant tokens get `42501`. Security definer, stable, empty `search_path`,
  execute granted to `authenticated` only. Returns, for the caller's own account,
  `{"done_together": [{"behavior_id", "other_behavior_id"}], "crowded_hours": [hour]}`
  and nothing else: no other kind, fact, date or account. A pair counts only when both
  Behaviors are the caller's; an hour only as a whole number from 0 to 23. It reads the
  signals of `local_date`, or of the day before while none are stored for `local_date`
  yet. The pairing planner's I/O (`lib/services/alongside-pairing.service.ts`, through
  `lib/db/pairing-evidence.repo.ts`) calls it on the caller's own agent client; a
  refused or failed read means no evidence. Only `coach_read_signals` reads the full
  rows, on the coach token. Local verification:
  `tests/sql/alongside-pairing-evidence-and-brief-asks.sql`.

Local verification: `tests/coach-signals.local-integration.test.ts`.

## Advisor tips (advisor plan Phase 4, workstream 4B)

Migration `20261119221000_advisor_tips.sql`. Each morning, after the signals visit,
the tip run turns up to three matched advice cards into one-line tips.

- `cadence_advisor_private.coach_tips`: one row per tip. `local_date` and `position`
  (1 to 3, unique per account and day); `text` (at most 280 characters, one line);
  `card_id` and `card_revision` (the advice card in
  `packages/core/src/services/advice-library.ts`); `behavior_id` (null for an
  account-wide tip; set null when the Behavior is deleted, the tip stays); `fact_ids`
  and `fact_values` (the counted facts the tip states, for the 14-day card rest and the
  7-day fact rest); `source` `model` or `seed` (the card's own wording filled by code);
  `run_id`; `shown_at` (set when the app first shows it); `reaction` `helpful`,
  `not_now` or `dont_suggest` with `reacted_at`. Tips are kept (decision D7), not purged
  after 30 days; account deletion cascades. RLS on, no policies, no grants to API roles.
- `cadence_advisor_private.coach_tip_suppressions`: cards the person turned off with
  "Don't suggest this again", per account. The matcher and `coach_write_tips` skip them
  on every later day and device.
- Coach token (the tip run): `coach_read_signals(date)`, `coach_tip_history(since)`
  (tips and suppressed cards), `coach_write_tips(run_id, tips)` (at most three; replaces
  today's tips not yet shown or answered; skips suppressed cards and cards already used
  today).
- Service role: `coach_tips_due_accounts(after, limit)`: accounts at 03:00 to 08:59 local
  with today's signals stored, no successful tip run today and fewer than three tries.
- The person (web session or the Mac's bearer token): `advisor_next_tip(spacing)` returns
  the next unshown tip for today and marks it shown, at most one new tip per call and
  two hours apart (`state` `tip` or `none` with `reason` `no_tips_today`, `all_shown` or
  `later`, and `next_at`). Nothing waits on undecided brief lines.
  `advisor_react_tip(tip_id, reaction)` records a reaction (P0002 when the tip is not
  the caller's); `dont_suggest` also adds the suppression.
- Each tip run is one `agent_runs` row: agent `coach`, prompt version `coach-tips-1`,
  trigger `scheduled` (or `on_demand` for a new account's first-day tips, which make no
  model call). Job: `lib/services/advisor-tips-job.service.ts`; wording and checks:
  `lib/services/advisor-tips-writer.ts`; routes: `lib/services/advisor-tips-request.ts`
  behind `GET /api/advisor/tips/next` and `POST /api/advisor/tips/reaction`.
- 4E (migration `20261120140000_advisor_recent_tips.sql`): `advisor_recent_tips(days, limit)`,
  the person only, returns tips shown on the last `days` local days before today, newest
  first (at most `limit`), for the advisor panel's "Earlier" list behind
  `GET /api/advisor/tips/recent`. Read only.

Local verification: `tests/sql/advisor-4b-tips.sql`.

## Chat conversations (advisor plan Phase 5, workstream 5A)

Migration `20261119230000_chat_conversations.sql` adds four tables. All are
owned by `auth.users` with `on delete cascade`, so deleting the account deletes
them; nothing else expires them.

- `chat_conversations`: title (first question, 1 to 120 characters) and a
  code-written `summary` of messages beyond the 20 that are resent to the model.
- `chat_messages`: `role`, `parts` (the stored `ChatPart` list, at most 256 KB),
  `client_message_id` (user messages; unique per user, so a retried question
  replays the stored reply), `reply_to` (assistant messages; unique), `state`
  (`streaming` or `complete`), `agent_run_id`, and `stop_requested_at` (set by
  Stop on a streaming reply; the running turn checks it every second, ends at its
  next safe point, keeps what it already did and drops changes waiting for a Yes).
- `chat_actions`: one row per change chat made. `kind` is `status`,
  `occurrence_note`, `day_note`, `move`, `create_behavior`, `update_behavior`,
  `archive_behavior`, `restore_behavior`, `opportunity` or `period` (a Period write,
  which has no Undo). `id` is the outcome id the
  client sends to Undo. `undo_plan` holds the exact write that reverses it;
  `undo_state` is `available`, `undoing`, `done` or `unavailable`. Each confirmed
  write saves its action and Undo before the next write runs. Retries use the same
  action ID and preserve the original Undo plan and any later Undo state.
- `chat_confirms`: the writes waiting for one Yes. `state` is `pending`,
  `answering`, `accepted`, `declined` or `expired`; `expires_at` is 15 minutes
  after creation (the check allows at most an hour). A newer question in the
  conversation expires pending confirms, and a Yes re-reads every listed record
  and expires the confirm if its revision changed. A pending Occurrence note edit
  keeps its previous text with the private write so a committed note can recover
  its Undo if saving the action fails. Older confirms only kept a digest.

Access: RLS on all four; `authenticated` has select, insert and update, no
delete. The only policy admits the `chat` agent token for its own user
(`cadence_channel = 'chat'` and no `cadence_grant_id`). The person's own session,
MCP grants and the other agents see no rows. Chat writes to Cadence records use
fixed idempotency keys: `chat:<replyId>:<n>` at once, `chat:<confirmId>:<n>`
after Yes, `chat:undo:<outcomeId>` for Undo.

## Base schedule proposals (advisor plan Phase 4, workstream 4C)

Migration `20261119213000_behavior_change_proposals.sql`. When the person keeps moving
the same Behavior the same way on the same weekday, the advisor proposes changing the
schedule itself: "Change your schedule: Gym at 6:30 PM every Tuesday from Tuesday, Nov 24
(now 7:00 AM)." Answers: Try for two weeks, Change for good, No. Rules that need no
database: `packages/core/src/services/behavior-change-proposal.ts`. Service:
`lib/services/behavior-change-proposals.service.ts`.

- `cadence_advisor_private.behavior_change_proposals`: server only, never synced or
  exported. Behavior, weekdays, old and new exact time, direction, the exact schedule
  list before and after (integration-contract shape, at most six each), first affected
  day, reason (one sentence, at most 200 characters), evidence (counts and ids only),
  `status` (`proposed`, `accepted_trial`, `accepted`, `declined`, `kept`, `reverted`,
  `expired`), `close_reason`, trial dates and the one-time notice. RLS on, no policies,
  no grants to any API role. One open proposal (`proposed` or `accepted_trial`) per
  account, enforced by a partial unique index (per Behavior since Nov 20, below). Deleting the account or the Behavior
  deletes its proposals.
- `coach_propose_behavior_change(run_id, proposal)`: coach token only, for an unfinished
  coach run of the caller. Refuses (as data, not an error) when a proposal is open, when
  the same Behavior and direction got a No in the last 30 days, or when the Behavior is not
  active. `coach_behavior_change_state()` gives the nightly job the same facts.
- `read_behavior_change_proposal(today)` and `answer_behavior_change_proposal(id, answer,
  today, check_in_date)`: the person only (no agent channel, no MCP grant). Reading first
  closes what time has closed: a proposal unanswered for seven days expires; a trial's
  check-in unanswered for seven days is kept and the person is told once.
- The coach never edits a Behavior. Try, Change for good and Go back run the person's own
  schedule edit (`updateBehaviorForUser`, with the Behavior's revision), then record the
  answer. Go back is offered only while the schedule still equals what the trial set.

### Tips with one-tap changes (Nov 20)

Migration `20261120160000_tips_one_tap_changes.sql`. A tip whose card offers a change
carries its question; other tips link to the editor field their card names.

- `behavior_change_proposals` gains `change_kind` (`time` or `length`) and
  `from_minutes`/`to_minutes`. A time row needs weekdays (1 to 7), both times and both
  schedule lists; a length row needs only the two lengths and tip evidence
  (`behavior_change_proposals_kind_fields`). `direction` adds `longer` and `shorter`;
  evidence `source` adds `tip` (card id and the tip's sentence); `first_affected_date`
  may be today (a Yes applies today); `close_reason` adds `undone`.
- One open proposal per Behavior, not per account (partial unique index
  `behavior_change_proposals_one_open_per_behavior`). The panel still shows one at a
  time. `coach_propose_behavior_change` refuses a second one for the same Behavior with
  `open_id` and, for a tip's question, `open_card_id`, so a re-run links to it.
- `read_behavior_change_proposal(today, proposal_id)` with an id returns that proposal
  whatever its status (the answer route reads the one it answers).
  `answer_behavior_change_proposal` adds `undo` (accepted to reverted, `undone`), and a
  No also answers the tip that carries the question "not now".
- `coach_tips` gains `proposal_id` (the question the tip carries, set null when the
  proposal is deleted), `link_target` (`time`, `length`, `where`, `description`,
  `behavior`, `unmarked`, `behaviors`; `20261126240000_alongside_tip_link_target.sql`,
  Ticket 385, replaces the check to add `alongside`, the Behavior form's "Can be done
  alongside other things") and `link_behavior_id`. `coach_write_tips` takes
  them and drops a proposal of another Behavior; `tip_json` returns them;
  `coach_tip_history` adds `proposal_declined`, so the tip run rests that card for that
  Behavior 30 days.
- The tip run (prompt version `coach-tips-2`) stores each question before writing the
  tips. The change comes from code: moves grouped by the set time they came from (3
  same-direction moves in 28 days, targets within 60 minutes, at least 30 minutes away,
  rounded to 15 minutes; two or more weekdays change every day with that time), or the
  usual session length rounded to 5 minutes.

Local verification: `tests/sql/tips-one-tap-changes-smoke.sql` and
`tests/tips-one-tap.local-integration.test.ts` (a Yes moves today's unmarked Occurrence;
a day already moved by hand keeps its move).

### Pairing the schedule (Ticket 362, D33)

Migration `20261126210000_alongside_schedule_pairing.sql`. With `CADENCE_ALONGSIDE` on, the
coach may propose moving an alongside Behavior (the guest) to the set time of another
Behavior (the host), as an ordinary time proposal. Rules:
`packages/core/src/resolvers/alongside-schedule-pairing.resolver.ts` and
`docs/DATETIME_STRATEGY.md`, "Pairing the schedule".

- Evidence `source` adds `alongside_pairing`: `basis` (`done_together` or `brief_yes`),
  `host_behavior_id`, `signal_ids`, `yes_days` and `window_days`. Ids and counts only, never
  titles. The evidence check was dropped and re-added with the new value, as Nov 20 did for
  `tip`; every existing row still passes.
- `behavior_change_proposals_pairing_fields`: a pairing row is a `time` change, has a known
  `basis` and names a host in uuid form that is not the guest. No foreign key: the host is
  checked when the proposal is shown and before a Yes applies it, and a missing or moved
  host closes the proposal as `schedule_changed`.
- D46 keeps historical rows readable. New proposals use only `brief_yes` with empty
  `signal_ids`. The coach reads accepted `move_proposals` rows and
  `behavior_move_preferences` under RLS. The view (`GET /api/advisor/coach/schedule-proposal`)
  adds `pairing: {hostBehaviorId, hostTitle}` to such a question; Macs ignore it.

Local verification: `tests/sql/ticket-362-alongside-schedule-pairing-smoke.sql`.

## Mark details and day load (advisor plan Phase 4, workstream 4G)

Migration `20261119220000_mark_details_and_day_load.sql`. Rules that need no database:
`packages/core/src/resolvers/status.resolver.ts` (mark details) and
`packages/core/src/resolvers/day-load.resolver.ts` (day load).

- Mark details are status events, not a new table. "Done at" and a not-done reason are
  each one `occurrence_status_events` row that keeps the status (`previous_status` =
  `status`), with `explicit_user_correction` provenance and `revises_event_id` = the
  latest event. `reason_code` is `done_at` or `not_done:<no_time|forgot|low_energy|away|chose_not_to>`.
  History stays append-only, so account sync and export carry them with no new rules.
  Counters of marks must skip these events.
- Done at: the event's `effective_at` is the done time and the Occurrence's
  `completed_at` becomes that time. `status_marked_at` keeps the tap time. The done time
  must fall on the item's local day and not after the tap. Both late (120+ minutes after)
  and early (60+ minutes before) Completed marks offer the line; tapping **Just now**
  writes a `done_at` event at the stored `status_marked_at` (floored to seconds) so
  confirmed tap times are distinct from unconfirmed taps. A reason keeps `effective_at`
  at the tap and does not change the Occurrence.
- Migration `20261202051349_completion_time_shift_proposals.sql`: widens
  `cadence_advisor_private.coach_signals` to accept `completion_time_shift`, widens
  `cadence_advisor_private.behavior_change_proposals` to accept evidence source
  `completion_time` (with `change_kind = 'time'` and `basis` in `'confirmed'`, `'mixed'`,
  `'unconfirmed_early'`), and extends `cadence_advisor_private.advisor_analysis_payload`
  to include `completedAt` on occurrences and `effectiveAt` / `reasonCode` on status
  events for `realistic-timing` and `correction-patterns`.
- `apply_occurrence_mark_detail(occurrence, expected_latest_event_id, completed_at,
  recorded_at, effective_at, reason_code)`: `authenticated`, security invoker (the
  person's own RLS). Checks the expected latest event and the current status, then
  writes the event and, for done at, `completed_at`, in one transaction.
- `cadence_advisor_private.day_loads`: one row per account per local day, server only,
  never synced or exported. Calendar minutes and event count (both null when no
  calendar was read in full: source off, none connected, a read failed or returned part
  of the day), Cadence item minutes from real lengths only (a set length or a logged
  average), items counted, items left out for having no length, `load_version`,
  `run_id`. No titles. RLS on, no policies, no grants to any API role.
- `coach_record_day_load(run_id, local_date, load_version, load)`: coach token only, for
  an unfinished coach run of the caller. The day must be the run's day or up to 180
  days before it. Replaces that day's row. Rows older than 400 days are removed when
  the account is visited again. `coach_day_loads(from, to)`: coach token only, at most
  400 days.
- Account deletion cascades. Deleting the run leaves the row with a null `run_id`.

## Unmark source (Ticket 447)

Migration `20261231120000_unmark_source_reason_code.sql`. Rule:
`resolveStatusEvent` in `packages/core/src/resolvers/status.resolver.ts`.

- Two web controls return a resolved Occurrence to Unresolved: **Unmark** under Change
  status in a Timeline row, and **Clear decision** in a Behavior's review list. Each has
  its own server action, and the action names its control. The resulting
  `occurrence_status_events` row (`previous_status` resolved, `status` `unresolved`,
  `explicit_user_correction`, `manual_tap`) stores it in `reason_code`:
  `unmark:timeline_row` or `unmark:behavior_review`. No column was added.
- `reason_code` stays null on an unmark from an integration (`manual_text`: MCP tools,
  MCP views and chat), from Cadence for Mac, from a routine slot, and on every event
  written before this migration. A mark never carries an unmark reason, even though the
  same action serves Completed and Not Completed.
- `apply_occurrence_status_transition` has a second signature with a thirteenth
  argument, `planned_event_reason_code`. It accepts null, or one of the two codes on a
  change to Unresolved, and refuses anything else (`22023`). The twelve-argument
  signature is unchanged for its callers and calls the new one with null. The web sends
  the thirteenth argument only when the plan has a reason.
- The code is the person's own record: it syncs to a linked Mac and exports like any
  other `reason_code`. Nothing reads it to decide anything; it answers "which control
  cleared this mark?" when a person asks.
- Evidence: `tests/sql/ticket-447-unmark-source.sql`,
  `tests/integration-write.local-integration.test.ts`, `tests/status.resolver.test.ts`,
  `tests/unmark-source-actions.test.ts`.

## Agent Calendar grant (Ticket 187, retired by Ticket 307)

Ticket 307 retires this grant. Daily Brief reads Google Calendar timing through the
standard Timeline connection (`google_calendar_connections` and
`google_calendar_preferences`) and its selected calendars. Migration
`20261110160000_daily_brief_google_calendar_timeline.sql` (not additive):

- refuses to run while `cadence_calendar_agent_private.credentials` holds a row; the
  retirement route revokes each token at Google and deletes it first
  (`docs/OPERATIONS.md`, "Retiring the Daily Brief Calendar grant (Ticket 307)");
- stores the one connected-sources choice for every Daily Brief preference row through
  the private `map_daily_brief_google_calendar_to_timeline()` (not granted to any
  role). A row from before Ticket 306 is mapped as that migration derives it, except
  that Google Calendar stays allowed only if the account allowed Calendar timing and
  its Timeline connection is connected. A stored choice that covers Google Calendar
  without a connected Timeline connection gets Google Calendar excluded. Every
  per-source `include_*` column is set false and its fence null. Each changed row
  bumps its revision and loses its `daily_brief_runs`;
- deletes every row in `cadence_calendar_agent_private.attempts`,
  `google_calendar_agent_preferences` and `google_calendar_agent_connections`. The
  empty tables remain until a cleanup ticket drops them;
- revokes `service_role` execute on the five `calendar_agent_*` functions;
- makes `read_daily_brief_preferences` also return `google_calendar_source:
  "timeline"`. The app reads no Google Calendar for Daily Brief without it;
- makes `save_daily_brief_preferences_v3` (and so v2 and the original save) store the
  one choice through v4, excluding every source the caller leaves off.

`tests/sql/ticket-307-daily-brief-google-calendar-timeline.sql` replaces
`tests/sql/google-calendar-agent-contract.sql`. It verifies the mapping, the empty and
unreachable grant, the read marker and the older-client save. The rollback note is
in the migration header.

Ticket 187 record:

Migration `20261022180000_separate_agent_calendar_grant.sql` adds independent owner-scoped
`google_calendar_agent_connections` and `google_calendar_agent_preferences` tables.
Connections add `oauth_client_id`; generation, attempt hash, status and selection revision mirror the standard grant.
The `cadence_calendar_agent_private` schema stores sealed credentials and five-minute, client-bound attempts.
Owner RLS and column grants match standard Calendar. Only the server credential repository can call `calendar_agent_*` RPCs.
Every owner row cascades on Auth deletion. Agent credentials and attempts never enter exports, synchronization or desktop backups.

Agent AES-GCM associated data includes its OAuth client ID and agent namespace in addition to owner, subject and generation.
Standard ciphertext retains its existing format. Tokens and selections are never copied between grants.
Daily Brief SQL admission, completion and preference fences now reference the agent tables.
The migration clears existing Calendar disclosure, increments its preference revision, and removes affected outstanding brief attempts.
Behavior-only preferences and attempts remain unchanged. Fresh agent consent and model disclosure are required.
`tests/sql/google-calendar-agent-contract.sql` verified grant isolation, RLS, replay and disconnect boundaries until Ticket 307.

The migration was written October 12, 2026 as `20261012213059_…` and never applied to hosted.
On October 22 it was renamed to sort after hosted migrations already applied through `20261019025157`.
Its preference save keeps errcode `55000` for stale revisions, matching `20260927173716_fix_daily_brief_nonretryable_conflicts.sql`.
