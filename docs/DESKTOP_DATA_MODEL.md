# Desktop data model

Schema version 23 adds the day-note Note shortcuts pool (Ticket 292). Migration
`0023_day_note_shortcut_pool.sql` rebuilds `note_shortcut_states` so it also accepts
`id = 'day_notes'` with a null `behavior_id`, mirroring hosted
`20261111120000_day_note_shortcut_pool.sql`; existing rows and the data-revision
triggers carry over. `readNoteShortcutContext` with `behaviorId: "day_notes"` returns
the profile's non-empty day notes (null `behavior_id` and `scheduled_for`), no
imported IDs, and a `dayPool` object with the profile timezone. `commitNoteShortcutState`
accepts that pool. Like Behavior pools since Ticket 305, the pool is on by default: for
matching, accept and edit only a stored global off switch rejects it, and the pool's own
`enabled` flag does not gate. The local day-note action matches repeated day notes after
each save. `saveDayNote` with `usedShortcut: true` saves the note and adds its day-note ID
to the pool's exclusions in the same transaction; a stale save writes neither, and a
shortcut clear is rejected. Rust tests
`day_note_shortcut_pool_reads_day_notes_commits_and_excludes_shortcut_saves`,
`day_note_shortcut_pool_migration_keeps_existing_shortcut_states` (an upgrade from
schema 22 with data) and `account_sync_round_trips_the_day_note_shortcut_pool` cover it.

Account sync contract 4 (hosted migration
`20261111130000_account_sync_day_note_shortcut_pool.sql`) carries the pool as the
`note_shortcut_state` entity with ID `day_notes`. Contracts 1–3 neither receive nor
write that row, so older Mac builds keep syncing and cannot change it. A linked Mac
and the web then share one day-pool state. Exclusion IDs are unioned like a Behavior
pool's.

Schema version 25 adds read-only copies of the hosted per-day move records (advisor
plan, Phase 2B). Migration `0025_occurrence_moves.sql` creates `occurrence_moves` with
exactly the fields of account sync contract 6 (`OCCURRENCE_MOVE_SYNC_FIELDS`): no client,
idempotency key, request hash or proposal link. Account sync is the only writer. As on the
server, `occurrence_id` has no foreign key, so a move outlives its Occurrence as history;
rows leave with their Behavior. A move never changes the stored Occurrence row, so a status
mark on the Mac after a web move compares equal and needs no conflict review. The native
command `readOccurrenceMoves` returns an Occurrence's records in chain order;
`apps/desktop/src/local-moves.service.ts` derives effective time from them with the shared
`effectiveTimeFromMoves` (latest record decides; an Undo, or the server's `supersede`
record with source `system` after a Behavior timezone change, means the planned time) and attaches it to in-memory copies only. The Timeline, native
reminders, leave reminders (through the Timeline's stops), an opened reminder and place
labels read those copies; native writes always re-read the stored row. A moved Occurrence
keeps its reminder request ID, so its new fire time replaces the planned one. Rust test
`account_sync_round_trips_read_only_occurrence_moves` covers apply, field rejection, chain
order, the cascade and the export read. Mac export writes the moves of the export range to
`raw/cadence/occurrence_moves.jsonl` in the `app.cadence` extension, as the web does, with
`person_reason` null because that reason never syncs to a Mac. Restore does not replay moves.

Schema version 24 adds read-only copies of the hosted connector completion records
(Ticket 320, D28). Migration `0024_connector_completion_records.sql` creates
`behavior_source_links` and `occurrence_source_matches` with only the synced fields
(see `docs/DATA_MODEL.md`, "Account sync contract 5"): no routine digests, account
digest or activity references. Rows cascade with their Behavior or Occurrence, as the
hosted rows do. Account sync contract 5 is their only writer; no native command writes
them. Their deletes apply before an Occurrence or Behavior delete, so a cascade never
removes a row the plan still expects. `readImportSnapshot` returns them as
`sourceLinks` and `sourceMatches`, so the planner sees them unchanged, and
`readOccurrenceHistory` returns `sourceMatches` for the Timeline row's workout times.
Rust test `account_sync_round_trips_read_only_connector_records` covers apply, field
rejection and the cascade.

Schema version 22 turns Note shortcuts on by default (Ticket 305). Migration
`0022_note_shortcuts_on_by_default.sql` sets a stored global `enabled = 0` to 1 once,
matching hosted `20261110170000_turn_on_note_shortcuts_once.sql`, and leaves `revision`
and `updated_at` unchanged so a linked Mac and the hosted row converge without a
conflict. The native commit treats an absent global row as on and no longer checks the
per-Behavior flag. Rust tests `note_shortcuts_are_on_by_default_and_keep_the_global_switch`
and `note_shortcut_default_on_migration_turns_a_stored_off_switch_on_once` cover it.

Schema version 21 adds day notes (Ticket 292). Migration `0021_day_notes.sql` mirrors
hosted `day_notes`: one row per profile and local date, a nullable note of 1–2,000
non-blank characters, a revision of at least 1, and a cascade from `profiles`. The
`saveDayNote` mutation compares the stored note with the expected note and returns
null on a mismatch; clearing keeps the row with a null note, so account sync needs no
tombstone. `readDayNotes` reads an inclusive date range. Rust test
`day_notes_save_edit_clear_and_reject_stale_writes` covers save, edit, clear, replay,
future dates and invalid input.

Account sync contract 3 (hosted migration `20261110140000_account_sync_day_notes.sql`)
adds the `day_note` kind. Contract 2 builds neither see nor write it. Edits to the same
day note on both sides go to conflict review. Two new notes for the same date under
different IDs merge into the hosted row: the hosted ID is kept, the texts are joined
with a blank line, the revision rises above both, and the later `updated_at` wins. The
local row is deleted before the merged row is written. A Note shortcuts exclusion
for the local row also covers the surviving hosted ID. The Mac stores pending
day-note merges in account-scoped `sync_cursors` rows. It checks hosted apply
receipts on retry and clears the observed checkpoints when it saves the baseline.
If the joined text would
exceed 2,000 characters, sync stops and asks the user to shorten one note. First link
treats day notes like private travel rows, because BehaviorLog import does not
restore them.

Schema version 20 adds completion place labels (Ticket 216). Migration
`0020_completion_place_labels.sql` mirrors the four hosted tables in DATA_MODEL:
`place_label_settings`, `place_markers`, `completion_place_labels` and
`where_suggestion_dismissals`, with the same checks on place keys, microdegree
ranges, accuracy, labels and rule versions. Insert and update triggers require the
opt-in, and a label requires a Completed occurrence of the same Behavior and local
date. Deletions run in the store commands, not in triggers, so account sync applies
each deletion exactly once: `applyStatusTransition` deletes the label when status
leaves Completed, and the `commitPlaceLabels` settings save deletes everything when
labels turn off and older labels when retention shortens. The desktop client deletes
labels past retention when it loads them. `commitPlaceLabels` journals only a request
hash and a null result, so the outbox never keeps marker positions. Domain-revision
triggers cover all four tables. Account snapshots carry them as four entity kinds;
older builds fail closed with "Update Cadence". Native backups include the tables.
Schema version 30 (`0030_guess_dismissal_without_labels.sql`, Ticket 383) relaxes the
two dismissal triggers as hosted `20261126230000` does: a dismissal of a model guess
(`home`, `anywhere`, `add_place`) is admitted while labels are off. Saved-place
dismissals and markers keep requiring the opt-in, and turning labels off still deletes
every dismissal. See "Guessed Where dismissals (Ticket 383, D37)".

Schema version 18 adds the optional Behavior Where (Ticket 215). Migration
`0018_behavior_where.sql` adds nullable `behaviors.where_kind` (`anywhere`,
`home` or `place`; null means Not set) and sets `place` for every Behavior with
location text. Two triggers keep the hosted rule that only `place` keeps
`location_text`, because SQLite cannot add a table check to an existing table.
Native row validation rejects an unknown Where and place text on any other value.
Configuration history is not rewritten: the native snapshot normalizer reads a
missing `whereKind` as `place` when `locationText` is set and as null otherwise,
and `where_kind` is an allowed changed field. Account synchronization requires
`where_kind` in every Behavior upsert, so a build that predates it fails closed
with "Update Cadence before synchronizing Behavior changes." Local edits and
export use the shared core rules. Travel Settings and the Behavior form are the
shared web components; desktop links always open Apple Maps.

Schema version 19 adds learned travel habits (Ticket 217). Migration
`0019_travel_habits.sql` adds `preparation_minutes`, `arrival_buffer_minutes`,
`place_modes`, `leave_feedback` and `habits_updated_at` to `travel_settings`, matching
the hosted columns. Existing rows read as nothing learned. Column checks bound the
minutes and the JSON array lengths; two triggers require a habit revision for any
learned value. The native `commitTravelHabits` command and account-sync apply
validate entry shape, ascending order, the 43-character place key, the hex event
reference and canonical microsecond instants before writing. A habit commit compares
`habits_updated_at` with `IS`, so it never conflicts with a travel settings save.
Account synchronization carries the habits in the profile entity, which now has 13
keys. A build that predates them rejects the hosted profile while validating the
snapshot and fails closed with "Update Cadence before synchronizing account data."
Raw SQLite backups include the columns automatically.

Schema version 16 adds optional Behavior locations and the owner-authored travel
settings singleton. Travel defaults to disabled. Migration 0016 stores no device
sample, provider geocode or route result.

Schema version 12 adds retained archive notes. See the Ticket 125 section below.

Schema version 11 adds nullable category descriptions and owner-scoped normalized
name uniqueness. Migration 0011 preserves IDs and distinguishes legacy duplicates.
`manageCategories` validates the expected category snapshot and performs assignment
clearing, configuration events, category tombstones, revisions, and outbox writes
in one transaction. Description fields survive backup upgrades and synchronization.
Ticket 304's move-to-position uses the same command: the shared planner renumbers
`sort_order` for the whole list, and the changed rows are written with their outbox
records in that one transaction, so a move syncs like other category changes.
Older hosted category writes without the description field are rejected.

Schema version 10 adds the durable pre-attempt account snapshot to
`account_first_link_attempts`. Schema version 9 added the table after version 8 added
`account_sync_baselines` and schema version 7 added `account_link_metadata`.
The pending row preserves the attempt identity, pre-commit fingerprints, and
actual pre-attempt account snapshot through restart, retry, or cancellation.
This snapshot prevents a retry from confusing a post-attempt deletion with
preexisting absence. The baseline row stores the completed first-link
choice, deterministic idempotency key, local/hosted/common fingerprints, exact
canonical hosted snapshot, optional protected-backup path, and completion time.
It is written only after any required hosted commit and local atomic apply succeed.
Ignore never writes hosted data. It fingerprints synchronized product entities,
excluding derived native reminder bookkeeping, and rejects changed local data.
The native transaction also checks the current domain revision. First-link
replacement deletes validated old rows before inserting hosted rows, defers
foreign-key checks until commit, and rolls back failures atomically. Existing
pending attempts using the older raw-snapshot fingerprint must be cancelled and
restarted. Exact retries return the saved result; another baseline is rejected.

The local-profile-owned account metadata row maps
the stable local profile to one hosted user ID and may retain email and
authentication time. It stores no access token, refresh token, PKCE verifier,
pending state, provider credential, or synchronization choice. Ticket 121 owns
removal during disconnect.

Ticket 110 implements the local SQLite boundary. This document describes
implemented storage and explicit gaps. It does not establish complete desktop
parity or replace the web contract in `DATA_MODEL.md`.

## Database and migrations

`crates/cadence-local-store` owns `cadence.sqlite3` in Tauri's application data
directory. The earlier `native-boundary-spike.sqlite3` remains separate. Its
`spike_read` and `spike_write` commands remain available.

The store is a Rust crate without Tauri (Ticket 407), so a future iPhone app can link
it. The desktop app's Tauri commands (`apps/desktop/src-tauri/src/local_store.rs`,
`auth.rs`, `files.rs`) resolve the path, lock the store and call it. The account
metadata, first-link and sync-completion transactions are in
`crates/cadence-local-store/src/account.rs`. `crates/cadence-local-store-ffi` exposes the
same requests through a C ABI (`open`, `invoke`, `close`, `free`; ownership rules in its
`README.md`). File names, locations, schema and migration checksums did not change.

There is one migration chain, `apps/desktop/src-tauri/migrations/`, the files existing
databases recorded. The crate embeds it (`MIGRATIONS` in `db.rs`), and
`crates/cadence-local-store/migrations.sha256` holds each file's SHA-256: the native
tests fail when a file, the embedded chain and the manifest differ, or when another
`.sql` file or `migrations` folder appears under `crates/` or `apps/desktop/`. A new
migration adds its file, its `MIGRATIONS` entry and its manifest line.

The database uses foreign keys, WAL, a five-second busy timeout, and owner-only
file permissions on Unix. One transaction applies pending migrations and
records their version, name, exact source, and application time. A failed
migration rolls back its DDL and ledger writes. An altered applied migration or
newer database version stops opening; the application does not delete or reset
the database.

Ticket 117 exposes the exact `cadence.sqlite3` Application Support path without
allowing relocation. Native backup uses SQLite's online backup API, validates
integrity, foreign keys, stable profile, and exact migration history, then
atomically publishes the selected destination. Raw restore is local-mode only.
It validates and stages the selected snapshot, creates an owner-only protected
pre-restore backup under `Backups`, checkpoints and closes the live connection,
removes stale WAL/SHM sidecars, atomically replaces the main file, and reopens it.
Any replacement or reopen failure rolls back to the original database.

Migration `0001_current_local_model.sql` translates the current web Row
contracts through the August 2026 migrations. It does not replay only the
initial June schema. SQLite stores UUIDs and temporal values as text, booleans
as constrained integers, and JSON as validated text. Native IPC returns JSON
objects, arrays, booleans, and nullable values matching current web Row types.
Migration `0002_native_reminder_coverage.sql` adds durable verification receipts
without altering the already applied first migration.
Migration `0003_bound_behaviorlog_plans.sql` stores reviewed portability plans.
Migration `0004_status_history_cascade.sql` permits SQLite's revision-link cleanup
only while deleting an entire owning Occurrence. Direct history updates still
fail. Migration `0005_domain_preview_revision.sql` tracks actual domain changes
independently of reminder receipts and preview ledgers.
Migration `0006_passive_intervention_channels.sql` accepts the standard
BehaviorLog 0.3 Intervention channels and delivery statuses in passive imported
history. The shared importer still maps `planned` to stored `pending`.
The migration preserves existing rows, operational provenance links, domain
revision, and outbox entries. It keeps foreign keys enabled throughout its
transaction. Browser/email operational delivery constraints remain unchanged;
imported Interventions never schedule native requests.
Migration `0016_travel_settings.sql` adds nullable `behaviors.location_text`
and `travel_settings`. It backfills one disabled row for the stable profile and
adds a profile trigger for fresh databases. The row stores optional user-authored
base text, mode, navigation preference, routing consent, onboarding time and CAS
revision. Raw SQLite backup/restore includes these rows automatically. Migration
validation upgrades older backups before use.

Instants use UTC ISO strings ending in `Z`, with up to nine fractional digits.
Native comparisons preserve nanoseconds. Local dates use `YYYY-MM-DD`.
Wall times use `HH:mm:ss` with optional microseconds and no trailing fractional
zeroes. These canonical keys prevent equivalent textual times from defeating
uniqueness. TypeScript and Temporal own recurrence, timezone conversion,
normalization, duration arithmetic, and eligibility decisions.

## Local identity

Initialization commits one generated profile UUID, the current default
categories, an initial stale Occurrence sync state, and an initialization outbox
entry. Reopening preserves the UUID and does not recreate removed categories.
The single-profile unique index prevents a second local profile.

The profile keeps the current web Row shape. `email` is an empty string and
`display_name` is null on initialization. These fields do not represent cloud
identity or a notification recipient. The default timezone is
`America/New_York`. Defaults are Medical, Grooming, Fitness, Food / Drink,
Home, Measurements, Admin, and Other.

Every owned table has `user_id` referencing this profile. Composite foreign
keys also preserve Behavior, schedule, Occurrence, and history ownership.
Every IPC operation checks the supplied profile against the stable local
profile. SQLite has no Supabase Auth or RLS; those remain web responsibilities.

When the final native identifier is `app.cadence.desktop`, startup can adopt
`cadence.sqlite3` from its fixed `app.cadence.desktop-spike` Application Support
sibling. This is a one-time prototype identity transition. Startup leaves an
existing final database untouched. Both paths remain native; no IPC command
accepts an adoption source or destination.

Adoption holds a read snapshot and uses the SQLite online backup API, including
committed WAL pages. It validates database integrity, foreign keys, and the
single stable profile. It applies tracked migrations to a private staging copy,
checkpoints the copy, and publishes a complete file without replacing an
existing destination. The file uses owner-only permissions. The original
database remains available. Interrupted staging cannot become an empty new
profile; startup retries from the original database. Corruption, an invalid
profile, or a partial destination stops startup instead of silently seeding.
SQLite documents snapshot semantics in its [online backup API](https://www.sqlite.org/backup.html).

OS notification permission and requests do not migrate with the database.
The prototype app must cancel its requests before the identity transition.
The final app must obtain its own permission and reconcile actual OS readback.

## Stored tables

| Tables | Contract |
|---|---|
| `profiles`, `categories` | Stable local identity and current default category Rows |
| `behaviors`, `behavior_schedules`, `behavior_schedule_slots` | Full current Behavior graph, optional Where and user-authored place text, compatibility fields, custom and preset ranges, retained IDs and creation instants |
| `travel_settings` | Disabled-by-default routing preference, optional user-authored base, separate consent and CAS revision, and learned habits with their own revision (Ticket 217); no device, provider or route-duration data |
| `behavior_definition_events` | Definition history; updates cannot rewrite events |
| `behavior_configuration_events` | Configuration snapshots and deferred current-event pointer ownership |
| `occurrences` | Schedule snapshots, nullable configuration lineage, status snapshot, note, explicit local date |
| `occurrence_status_events` | Status history, predecessor references, provenance, timestamps |
| `occurrence_time_sessions` | Start/stop instants and at most one running session per Occurrence |
| `occurrence_sync_state` | Versioned local generation freshness and covered local-date range |
| `reminder_deliveries` | Existing browser/email contract and import provenance, without provider delivery |
| `native_reminder_state`, `native_reminder_coverage` | Desired native requests, retained cancellation intent, and explicit coverage receipts |
| `periods` | Labeled ranges of local dates for the whole profile (Ticket 374); annotation only, capped at 500 by the store commands |
| `behaviorlog_import_runs`, `behaviorlog_import_record_mappings` | Current preview/apply metadata, accepted preview links, and record provenance |
| `imported_notes`, `imported_interventions` | Current passive imported context; no implicit reminder delivery |
| `behavior_revisions` | Native monotonic graph revision, outside the portable Behavior Row |
| `mutation_outbox`, `tombstones`, `sync_cursors` | Pending local mutations and deletions, the acknowledged sync fingerprint, and day-note merge checkpoints |
| `behaviorlog_local_previews`, `local_data_revision` | Stored reviewed import plans and domain-only preview concurrency guard |
| `account_link_metadata`, `account_first_link_attempts`, `account_sync_baselines` | Nonsecret hosted identity mapping, pending first-link retry identity plus bounded pre-attempt snapshot, and completed common baseline; no authentication token |

Hosted-only Auth, push subscription, provider, and launch-rate-limit tables are
not copied. Import operations accept shared, explicit write plans. They do not
implement provider delivery or replay native reminder requests from exports.

Occurrence uniqueness is `(behavior_id, local_date, schedule_start_time,
schedule_range_identity)`. SQLite generates the range identity as `-1` for an
exact time and end-time microseconds for a range. Exact entries and ranges with
the same start remain distinct. Parent-slot start-time uniqueness matches the
current web schema.

## Native command

`local_store({ request })` accepts a typed, unknown-field-rejecting request.
Operation names and envelope fields use camelCase. Domain Rows use the current
snake_case web names. No request accepts SQL, a table name, or a file path.

Read operations execute within a consistent read transaction. Reads reject a
result above 100,000 rows instead of returning a partial result.

Operations, arguments and results: `crates/cadence-local-store/src/`.

Every mutation also requires `profileId`, `mutationId`, and `now`. IDs and
planned row timestamps come from TypeScript. The native transaction checks
preconditions, applies the operation, and writes its request and result to the
outbox before committing. Repeating the same mutation ID and exact request
returns its previous result. Reusing an ID with a different plan fails.

Mutation `graph` is `{ behavior: Behavior, schedules: BehaviorSchedule[],
slots: BehaviorScheduleSlot[] }`. It contains no nested slot arrays or revision.
Read results add the revision separately. `expectedNormalizedDefinition` is
`{ title, description }`; the shared resolver supplies it. This preserves the
web distinction between exact stored predecessor bytes and normalized history
text without duplicating JavaScript whitespace rules in Rust.

Generation `create` contains full planned Occurrence Rows. `update` contains
`{ expected: Occurrence, next: Occurrence }` pairs. `delete` contains the full
expected Rows. SQLite computes `schedule_range_identity`; clients cannot write
the generated value.

## Atomic guarantees

Graph revisions reject stale and ABA edits. A write validates owned parents,
nonempty schedule graphs, definition expectations, complete prior/next
configuration projections, and retained creation history. TypeScript owns
changed-field planning and normalization. A null definition event preserves
the exact stored title and description bytes. Retained time entries can swap
times or move to a retained/new parent without losing historical Occurrence
links. Retired entries receive tombstones. Every graph mutation marks
Occurrence sync state stale and increments its version.

Generation checks the exact current configuration event. It rejects changed
expected rows and duplicate inserts atomically. It preserves resolved rows,
rows at or before the injected instant, nonblank notes, timing history, and
unknown lineage on update. Updates preserve range identity and historical
creation/status/note fields. Generation itself does not change the sync-state
version. Final freshness commits compare the captured version, so an
intervening graph mutation cannot be hidden by a late successful sync.

Status writes compare both the current status and latest event ID. An immediate
concurrent duplicate follows the existing web result contract; a later ABA
history fails. Event, status snapshot, pending reminder cancellation intent,
and outbox write commit together. SQLite cancellation does not prove macOS
notification cancellation; the native reconciliation service must perform and
verify that external action. Note edits use exact expected-note comparison and
preserve configuration lineage.

Timing writes preserve status and reminder state. A partial unique index
prevents two running sessions for one Occurrence. Stop validates instant order.
Reset compares the full expected session set and commits deletion tombstones
with its outbox entry.

Timezone changes include every active Behavior exactly once. Each update is
`{ graph, expectedRevision, configurationEvent }`. The command checks the
profile timezone, sync version, graph revisions, and exact schedule/definition
preservation. A null event is valid only for an unchanged graph already using
the target timezone. Profile, changed Behavior rows, configuration history,
one sync-state invalidation, and outbox entry commit together. Archived
Behaviors and historical Occurrences remain unchanged. TypeScript validates
timezone semantics and plans later Occurrence regeneration.

Export reads hold one transaction across every returned collection. Definition
and configuration histories remain complete even when the requested Occurrence
range excludes their dates. Linked status, delivery, and native reminder rows
follow the Occurrence range. Optional time sessions must start at or before the
injected `throughStartedAt`; comparison preserves nanoseconds. Archived graphs
remain available for shared export filtering.

All-time export reads include every saved future Occurrence without generating
a new future horizon. Export snapshots also include passive imported notes,
passive interventions, applied import runs, and provenance mappings. Notes
still require the export option. Applied-run portability metadata retains
validated source configuration history, Occurrence timezone/lineage, and known
category registry values. Its 8 MiB limit rejects overflow. Preview ledgers
omit this metadata; retained history never becomes an OS notification request.

The native save command keeps the user-selected destination outside frontend
IPC. It writes an owner-only temporary file, synchronizes its contents,
replaces the destination atomically, and synchronizes the parent directory.
A directory synchronization failure reports that the new file was already
written; it does not claim that the previous file survived the replacement.

## Native reminder intent and coverage

Columns, types, defaults and indexes: `apps/desktop/src-tauri/migrations/`.

Request IDs use
`cadence.local.<occurrence UUID>`. The OS adapter accepts and enumerates this
owned namespace alongside the separate `cadence-spike.` test namespace.

The plan command requires future whole-second UTC instants, unverified
`planned` state, unresolved Occurrences, and enabled active Behaviors. The
shared resolver rounds future deadlines upward before submission. A plan
contains the entire desired set. Existing planned, scheduled, or failed Rows
must remain in the plan or appear in `cancelIds`. Cancellation IDs are local
reminder Row UUIDs; unknown UUIDs are idempotent no-ops. Cancelled rows remain
stored for retry. A failed OS cancellation preserves `cancelled` intent and
records its error. A plan commit never records successful OS scheduling.

Reminder reads expose the latest profile outbox sequence as `revision`.
Every plan and receipt compares `expectedRevision` under the write lock.
Every intervening data mutation invalidates existing coverage. An OS result
arriving after a data change cannot publish a stale successful receipt.
Idempotent mutation retries return their original result and revision.

Initial coverage is null. Status is
`complete`, `limited`, or `unverified`. The receipt argument omits `user_id`,
`updated_at`, and `dataset_revision`. Complete or limited receipts require an
explicit verification instant equal to the mutation's injected `now`;
unverified receipts require null. Shared TypeScript owns coverage assessment
from actual OS readback, including the earliest unscheduled deadline. Native
checks count/boundary consistency without deriving scheduling policy.

Receipt `observed` entries contain `{ id, status, error, delivery? }`, where
`id` is the local reminder Row UUID. A delivered observation requires exact
`delivery` evidence: `requestId`, `fireAt`, `title`, `body`, and `deliveredAt`.
Other observation statuses reject that evidence field. SQLite checks it
against the owned current Row and the receipt instant before committing.
Allowed observations are `scheduled`, `cancelled`,
`failed`, and `delivered`. Observations cannot reschedule cancelled intent.
Exact OS delivery evidence may correct a retired request to `delivered` for
history only, including when an earlier refresh retired it before the native
event drain. The desktop adapter validates the request identity, fire time,
content, and delivery instant against the current owned Row before writing
that observation. A replaced request's stale evidence must not match.
Failed persistence retains pending evidence for retry before expiry cleanup;
it must not silently discard the observation or claim user receipt/reading.
Readback or cancellation errors leave coverage unverified. SQLite cannot make
an OS action atomic with a data transaction; reconciliation and subsequent
readback remain necessary. Deleting an Occurrence cascades its native state
Rows. Reconciliation must also cancel enumerated product requests absent from
the desired set, including requests without a remaining SQLite Row.

## Reviewed import and restore plans

`readImportSnapshot` returns profile, categories, flat graphs with revisions,
definition/configuration/status histories, Occurrences, time sessions, reminder
Rows, import runs, provenance mappings, passive notes, and passive interventions
from one transaction. Each collection retains the 100,000-row rejection limit.
`readImportRuns` provides the smaller recent-ledger read used by page summaries.

Preview preparation writes only the preview ledger, plan binding, and outbox.
It never writes tracking records. The stored plan uses the shared
`LocalImportWritePlan` type: explicit graph writes, new definition/status events,
expected/next Occurrence and time-session Rows, category creates, passive
note/intervention writes and deletes, mappings, and a result summary. Graph
writes include a configuration-event chain ending at the exact final graph.
Native validation rejects unknown fields and accepts no SQL or table names.

Import-run ledgers allow up to 32 MiB per row. Preview ledgers retain review
fingerprints, validation counts, sensitive-note consent, and compact restore
actions. Parsed import plans and redundant merge-action detail stay out of the
ledger. Native restore authorization still checks every accepted action ID.
The initial response includes the full preview; apply reconstructs it from the
exact archive and checks freshness before binding the write plan. Repeated
apply returns the stored result without presenting a new review.

Ordinary domain rows retain the 1 MiB limit; Note shortcut states retain 8 MiB.
Import preparation allows 64 MiB because restore carries expected and next
rows together. Other mutations retain 32 MiB, except the existing 64 MiB Note
shortcut commit. Account snapshots retain 64 MiB and 100,000 entities.
Oversized requests fail before writes; oversized ledgers fail atomically.
Older desktop versions with the 1 MiB ledger limit need an update before
accepting larger synchronized import runs.

An import preview may initially store a null plan while the user chooses a mode.
One later binding may replace null with a typed plan. That binding requires
identical preview ledger bytes and unchanged domain revision. A nonnull plan
cannot be changed or cleared. Apply accepts only the stored preview identity,
mode, and fingerprints; it cannot substitute another write payload. A missing
plan fails before any apply ledger or outbox write.

Domain revision advances through triggers on actual profile, category, graph,
Occurrence, history, timing, passive-context, and mapping changes. Reminder
intent, coverage receipts, sync-freshness metadata, preview bindings, and outbox
writes do not advance this revision. The reminder API separately retains its
global outbox revision. Background reminder reconciliation therefore does not
stale a reviewed import, while tracking changes still do. Shared TypeScript
computes the content fingerprints and plans from the captured snapshot.

Native apply checks exact expected Rows, graph revisions, parent ownership,
configuration lineage, current graph/event agreement, provenance targets, and
status predecessor cycles. Create-only cannot rewrite existing tracking data.
Merge can append schedules and accepted status/note effects, but cannot delete
tracking records or overwrite nonblank notes. Restore permits its explicit
typed replacements and deletes. Native validates destructive target IDs and
provenance mappings against stored restore actions. History Rows remain
append-only; deleting an accepted Occurrence may cascade its dependent history,
with deletion tombstones recorded in the same transaction.

Product writes run within a savepoint inside the operation transaction. A late
failure rolls back product changes, then records the failed apply ledger and
outbox result. A successful apply commits the ledger, mappings, tombstones,
domain changes, sync invalidation, and outbox together. Reapplying a stored
successful preview returns the original result. Failed plans require a new
preview before another attempt. Reviewed row timestamps stay fixed; the native
adapter records the actual apply ledger start/completion instants separately.

Imported interventions stay passive. Native reminder export extensions are not
accepted write-plan fields. Apply does not call an OS notification API, email
provider, or push provider. The desktop service must reconcile current native
reminder intent after an accepted tracking change.

## Verification and remaining work

Rust tests exercise real temporary SQLite databases, restart persistence,
outbox failure rollback, migration DDL rollback, graph revisions, range
uniqueness, status ABA and duplicate behavior, note protection, timing restart,
atomic reset tombstones, timezone transaction rollback, reminder revision races,
failed cancellation persistence, and export timestamp boundaries. The
feature-gated `local-store-contract` binary
provides a JSON-lines transport for real TypeScript adapter tests against this
same native boundary. It accepts a temporary database path only and is excluded
from normal builds. It does not expose a SQL operation. A line of the form
`{"nativeCommand": "auth_…", "args": {…}}` runs one of the account commands the
app registers as separate Tauri commands (account metadata, day-note checkpoints,
first link, sync context and `auth_complete_account_sync`) through the same Rust
functions, without the Keychain, so the multi-device sync simulator
(`tests/sync-chaos.sim.test.ts`, Ticket 395) can link and synchronize two real
stores.

`tests/desktop-store-contract.test.ts` exercises actual shared planning and
desktop adapters against the runner. Full shared local-Supabase/SQLite contract
coverage remains required before Ticket 110 completes.


## Archive notes (Ticket 125)

SQLite schema 12 adds `behaviors.archive_notes` as validated JSON text with
default `[]`. The native row serializer exposes the JSON array matching the
web model. Existing graph writes, revisions, and outbox transactions persist
each archive cycle atomically. Restore/rearchive preserves prior entries.
Validated schema-11 backups upgrade before replacement. Older archives receive
no fabricated history. Account-sync conflicts require explicit review.

## Behavior duration and scheduled archive (Tickets 142–143)

SQLite schema 15 adds nullable `behaviors.default_duration_minutes`,
`behaviors.end_date`, and `behaviors.auto_archived_at`. SQLite and native row
validation enforce the 1–1,440 minute bound, real ISO local dates, valid
instants, and marker-to-archive consistency. Full graph, import, restore,
export, and account-sync rows carry the fields. Direct synchronization rejects
older Behavior rows missing the new keys; normalized legacy baselines use null.

## Behavior end and pause (Ticket 342)

SQLite schema 26 replaces `behaviors.end_date` with `end_on`, `end_time`,
`pause_from_on`, `pause_from_time` and `pause_back_on`, the hosted account sync
contract 7 fields (docs/DATA_MODEL.md, "Behavior end and pause"). The migration
backfills `end_on = end_date - 1` with no time; `auto_archived_at` stays for items
the retired job archived. SQLite checks and native row validation match the hosted
`behaviors_end_valid` and `behaviors_pause_valid` constraints: real dates, whole-minute
times, a time only with its day, and a back-on day after the first paused day.
The configuration snapshot carries `end` and `pause` like core's
`toBehaviorConfigurationSnapshot`; older snapshots read both as null. A timezone
operation may re-express an end or pause start that already happened (rule T1),
naming `end` or `pause` in its changed fields; the back-on day never moves.
Generation refuses a stale plan that creates a row on a day the end or pause stops
entirely, and lets an end or pause delete an elapsed bare row it stops; marked, noted
and timed rows stay. Ticket 403 (B38): the guard judges the row as the planner and
Postgres (`behavior_stops_occurrence`) do, by its instants (planned, or a move's) in the
Behavior's current timezone, not by its stored local date, which keeps the zone it was
planned in. A range ends at its end time on its stored local day in that zone, as core's
`plannedRangeEnd` derives it. The local archive job is removed.

## Behaviors of Opportunity (Task 8)

SQLite schema 27 (`0027_behaviors_of_opportunity.sql`) mirrors the hosted
migration `20261121100000_behaviors_of_opportunity` (docs/DATA_MODEL.md,
"Behaviors of Opportunity"):

1. `behaviors.is_opportunity` (0 or 1, default 0). `recurrence_rule` and
   `scheduled_time` may be null, but only on an opportunity Behavior. Such a
   Behavior may have no schedules; every other Behavior keeps one or more.
2. `occurrences.origin` (`scheduled` or `opportunity`, default `scheduled`) and
   `occurrences.added_by` (`user`, `daily_brief`, `chat` or `mcp`). An opportunity
   row names who added it; a scheduled row has none. A trigger keeps both fixed
   after insert.
3. `occurrences_schedule_identity_key` is a partial unique index over scheduled
   rows only, so an added row never blocks a planned one or a second added row at
   the same time.

SQLite cannot drop NOT NULL or replace a table UNIQUE, so the migration rebuilds
both tables with every column, check, trigger and index, and copies each row
(Behaviors not opportunities, Occurrences scheduled). The runner turns foreign keys
off before the transaction for this version only, uses legacy renames while the old
table is gone, and runs `pragma_foreign_key_check` before commit. Children such as
status history, time sessions and reminders stay in place.

The configuration snapshot carries `isOpportunity` (older snapshots read false), and
`is_opportunity` is an allowed changed field. Generation refuses a plan that creates,
updates or deletes an opportunity row. `addOpportunityOccurrence` inserts one added
row, and for Done now its Completed status event, in one transaction; the same planned
ID and fields replay. `removeOpportunityOccurrence` deletes a clean added row (Unresolved,
blank Note, no time sessions, no status history, no active source match), cancels its
pending reminders and writes tombstones. Both use the hosted functions' refusal words.
TypeScript (`apps/desktop/src/local-opportunity.service.ts`) plans the row: today in
the Behavior timezone, the run check and the instant.

Account sync contract 8 carries `behavior.is_opportunity`, `occurrence.origin` and
`occurrence.added_by`. A Behavior write without `is_opportunity` and an Occurrence
write without `origin` and `added_by` ask for an update; a write that changes an
existing Occurrence's origin is refused. A removed added row leaves the hosted
snapshot, and the planner sends the delete either way.

## Sub-behaviors (Ticket 349)

SQLite schema 28 (`apps/desktop/src-tauri/migrations/0028_sub_behaviors.sql`) adds
the hosted link columns (`docs/DATA_MODEL.md`, "Sub-behaviors"):

1. `parent_behavior_id` (FK to `behaviors.id`, on delete set null, never itself),
   `sub_behavior_sort_order` (`>= 0`) and `inherit_parent_schedule` (0 or 1, needs a
   parent). Existing rows become standalone; no row is lost from schema 27.
2. Triggers enforce depth 1 on insert and update: no self link, the parent has no
   parent, a Behavior with sub-behaviors cannot gain a parent, and both rows share the
   profile. An opportunity Behavior is never a parent or a sub-behavior: the insert and
   link-update triggers refuse an opportunity row or parent, and
   `behaviors_sub_behavior_opportunity_update` refuses turning a Behavior with children
   (or a child) into an opportunity (hosted `20261122020000`). A BEFORE DELETE trigger clears the children's link and inherit flag so the
   FK set-null passes the row check. `db::error` maps trigger messages to product words.
3. The configuration snapshot carries `parentBehaviorId` and `inheritParentSchedule`;
   older snapshots read as null and false. Allowed changed fields add
   `parent_behavior_id` and `inherit_parent_schedule`.

Native commands (`crates/cadence-local-store/src/sub_behavior.rs`), each one transaction:
`createBehaviorGroup` (a parent, then 1 to 50 children naming it),
`updateBehaviorGroup` (1 to 51 graph updates), `reorderSubBehaviors` (dense order,
every live child listed once, bumps revision and `updated_at`) and
`applyParentSlotStatusTransition` (every Occurrence a child of the parent on one local
day, one status event each, all or nothing).

**Account sync contract 9.** Behavior upserts must carry
the three fields; a write without them is refused with "Update Cadence". A reorder changes only
`sub_behavior_sort_order`, which hosted apply keeps out of configuration history
(`20261122040000`), so `reorderSubBehaviors` writes no configuration event. The planner
treats `parent_behavior_id` as an optional Behavior-to-Behavior dependency and checks
depth 1 on every input and on the merged graph. Apply writes Behaviors unlinked first,
then restores the links once every row exists, so a regroup never trips the depth
triggers. Stored children are written before other Behaviors, so a batch that detaches
a step and turns its old parent into an opportunity passes the opportunity trigger. Import apply also writes unlinked graphs first. The minimum writer contract
stays 8, so Cadence for Mac 0.1.14 (contract 8) keeps syncing. A Behavior row with
`is_opportunity` and a parent is refused locally, as on the server.

SQLite schema 32 stores `routine_schedule` with the same named times and selected
parent slot IDs as web. Migration promotes existing parents and keeps their slot IDs.
Contract 13 syncs this metadata with the Behavior and its schedule graph. Empty
parents remain in the list and generate no Occurrences or native reminders. The
check that a follower's times match its parent's skips archived steps (Ticket 403,
B37): a timezone change moves active Behaviors only, so an archived step keeps its old
zone until it is restored, when the check applies again.

Daily Brief routine moves need no local write: the hosted brief moves a routine's steps
together (`docs/PRODUCT_SPEC.md`, "Sub-behaviors and routines"), and their
`occurrence_moves` rows arrive by account sync like any other move.

## Alongside answer (Ticket 363, D33)

SQLite schema 29 (`apps/desktop/src-tauri/migrations/0029_behavior_alongside.sql`) adds
`behaviors.alongside` (NULL unanswered, 1 yes, 0 no; a check refuses anything else), the
hosted `behaviors.alongside` (`docs/DATA_MODEL.md`, "Alongside setting"). Existing rows
become unanswered; no row is lost from schema 28.

1. The native configuration snapshot carries `alongside`; an older snapshot without the
   key reads as unanswered. The allowed changed fields add `alongside`, so a change
   needs a revision whose snapshots carry the answer (`crates/cadence-local-store/src/behavior.rs`). The
   Mac follows the hosted history rule (`docs/DATA_MODEL.md`, "Alongside setting"): the
   shared planner (`withHistoryAlongside`) leaves the key and the changed field out of an
   unanswered Behavior's events, and the native store compares snapshots with the key
   read as null but stores each event as planned, so synced history agrees with the
   hosted one (`unanswered_configuration_history_is_stored_without_the_answer`).
2. The DataStore writes the answer through the existing graph commands: the Behavior
   form's update, and the Timeline row question through core `setBehaviorAlongside`
   (one revision, reason code `alongside_answered`). No new native command.
3. **Account sync contract 10.** Behavior upserts must
   carry `alongside`; a write without it is refused with "Update Cadence", locally and
   on the server. A baseline saved under contract 9 has no field and reads as
   unanswered, so the first contract-10 sync after the upgrade pulls a hosted answer
   without writing it back (`tests/account-sync.resolver.test.ts`, "the alongside
   answer"). The minimum writer contract stays 8: the server hides the field from a
   contract-8 or contract-9 Mac and restores the stored answer on its writes
   (`tests/sql/behavior-alongside-smoke.sql`), so an older build keeps syncing without
   clearing it. Hosted migration `20261126260000` also hides the answer's configuration
   history from those contracts: no event they read names it, a revision that changed
   only the answer is hidden, and a Behavior or Occurrence pointing at one reads as
   pointing at the revision before it. Without this, a 0.1.14 to 0.1.17 export would
   fail on the unknown changed field.
4. **Model guesses are never stored.** A linked Mac reads the account's current guesses
   (`GET /api/behaviors/alongside`) and keeps the last answer in memory, so it still
   applies offline within the session. Guesses never reach SQLite, native backups,
   exports or account sync. A local-only Mac has none: an unanswered Behavior reads as
   not alongside, and the answer and local completion place labels still apply.
5. Exports and BehaviorLog import and restore carry the stored answer only with the
   Mac's alongside build switch on (`VITE_CADENCE_ALONGSIDE=1`), as the web does with
   `CADENCE_ALONGSIDE` on (Ticket 364).

## Periods (Ticket 374, D35)

SQLite schema 31 (`apps/desktop/src-tauri/migrations/0031_periods.sql`) adds `periods`,
mirroring hosted `public.periods`: `id`, `user_id`, `label` (1 to 60 characters, one
line, no space at either end), `start_on`, nullable `end_on` on or after `start_on`,
nullable `note` of 1 to 2,000 characters, `revision` and the two instants. Primary key
`(user_id, id)`; index `(user_id, start_on)`. The table starts empty and no existing
row changes.

1. **Commands** (`crates/cadence-local-store/src/period.rs`): `readPeriods` (every Period, or with both
   dates those with a day inside the range), `readPeriod`, `createPeriod`,
   `createPeriodIfAbsent`, `updatePeriod` and `deletePeriod`. Each write is one
   transaction with its outbox entry. `createPeriod` and `createPeriodIfAbsent` refuse
   a 501st Period with the words of `PERIOD_LIMIT_MESSAGE`. `createPeriodIfAbsent`
   returns an existing Period with the same label, first day and last day (ongoing
   matches ongoing) unchanged. `updatePeriod` and `deletePeriod` compare `revision`
   and return null on a mismatch; an unchanged update keeps the revision.
   `deletePeriod` removes the row and records a tombstone.
   `apps/desktop/src/local-period.service.ts` adapts the commands to the shared
   `PeriodDataStore`, so `@cadence/core/services/period.service` runs unchanged.
2. **Account sync contract 12.** `ACCOUNT_SYNC_CONTRACT = 12` adds the entity kind
   `period` with the exact fields above, less `user_id`. It uses the generic three-way
   merge: a removal against an unchanged copy propagates; a removal against an edited
   copy, and two different edits, are conflicts for review. When a reviewed conflict
   between two edits is decided, the kept content takes a revision one above both
   sides. The synced shape is exact, so a later field stops this build with "Update
   Cadence before synchronizing periods." Error messages never carry a label or a note.
3. **The cap in sync.** The local sync apply path does not count. The hosted trigger
   refuses a merge that would pass 500 Periods; the Mac then shows the sync error and
   keeps its rows.
4. **First link.** A local Period makes the first link use the private import path, so
   the Period keeps its id, revision and note.
5. **Older builds.** Contracts 8 to 11 (Cadence for Mac 0.1.14 to 0.1.17) never read
   the kind and cannot write it. Their other writes keep hosted Periods
   (`tests/sql/ticket-374-period-sync-smoke.sql`). The minimum writer contract stays 8.
6. **Snapshots.** `readImportSnapshot` (the account sync source) and
   `readExportSnapshot` return `periods`.
7. **Screens and portability.** `loadLocalTimeline` attaches every Period to the
   Timeline view (`attachTimelinePeriods`), and `readLocalPeriodList` feeds the Behaviors
   list. `createLocalPeriodActions` gives the shared components the four writes; "End
   today" reads the profile timezone at the time of the write. A failed write shows a
   rule sentence, the limit or a fixed fallback, never store text. Local export passes
   the snapshot's Periods to the shared export assembly. Local import and restore save
   Periods through `createPeriodIfAbsent` after the main commit; a fresh restore also
   sets the note of a matching Period, and a retry does not.

Tests: `periods_create_edit_delete_with_cap_revision_and_tombstone` and
`periods_migration_keeps_existing_rows_and_starts_empty` (native),
`tests/local-period.service.test.ts`, `tests/local-period-actions.test.ts`, and "Period
synchronization (Ticket 374, contract 12)" in `tests/account-sync.resolver.test.ts`.

## Guessed Where dismissals (Ticket 383, D37)

SQLite schema 30 (`apps/desktop/src-tauri/migrations/0030_guess_dismissal_without_labels.sql`)
admits a `where_suggestion_dismissals` row with suggestion `home`, `anywhere` or
`add_place` while Completion places is off. No column changes and no row is lost from
schema 29.

1. A linked Mac shows the hosted guessed Where in the Behavior form whether or not
   Completion places is on (`createLocalPlaceLabelClient` `whereGuesses`), with the
   build switch on and the server answering `enabled: true`. `dismissSuggestion`
   passes the shown guess (`shownWhereGuessKey`) to the core planner, so while labels
   are off only that guess can be dismissed, as on the web. Local mode has no guess,
   so nothing new shows and nothing can be dismissed while off. The dismissal row is
   the person's own choice; no guess is stored.
2. **Account sync contract 11.** No field or kind
   changes. The planner keeps a guess dismissal while labels are off and still drops
   markers, labels and saved-place dismissals. Turning labels off on either side still
   deletes every dismissal: that side removed the row, so the merge carries the
   deletion, and a guess dismissal made after the turn-off survives
   (`tests/account-sync.resolver.test.ts`, "Ticket 383 guess dismissals while labels
   are off"). A baseline saved under contract 10 lacks a hidden row, so the first
   contract-11 sync downloads it without a hosted write.
3. **Older builds.** Contracts 8 to 10 (Cadence for Mac 0.1.14 to 0.1.17, and builds of
   the alongside branch before this change) would delete such a row on an ordinary
   sync, because their planner drops every dismissal while labels are off, and fail a
   first-link replacement, because their schema-29 trigger refuses it. The server hides
   it from them (`docs/DATA_MODEL.md`, "Guess dismissals while labels are off"); their
   writes keep it, and a plan of theirs that turns labels on applies and shows it on the
   next read (`tests/sql/ticket-383-mac-guess-dismissal-sync-smoke.sql`). The minimum
   writer contract stays 8.

## Note shortcut state (Tickets 126–128)

Schema 13 mirrors the owned `note_shortcut_states` contract in DATA_MODEL with
JSON arrays stored as validated SQLite text. Operation-specific reads/commits
own state CAS, ownership checks, outbox writes, revisions, and tombstones.
SQLite and native validation enforce the same 2,147,483,647 revision ceiling as web.
Shortcut-assisted Note saves atomically retain their Occurrence exclusion ID.
Any late failure rolls back both writes. Native backups include the table;
validated older backups migrate before replacement. No provider secret or cloud
consent is stored in this synchronized table.

Account snapshots include `note_shortcut_state` entities. Whole-row conflicts
use existing explicit conflict review; deletion cannot silently resurrect text.
Older clients that cannot understand the entity fail sync and request an update.
Old Note-save payloads remain valid and cannot clear exclusions. Empty pre-feature
state meant disabled before Ticket 305; it now means the deterministic feature is on.
It never implies cloud consent. Account switching cannot reuse another
owner's state. Offline restart preserves accepted text, dismissals, and settings.
Normal and reviewed sync unions exclusion IDs without merging shortcut entries or
settings. A selected state deletion becomes a disabled, entry-free exclusion marker
while its Behavior survives. Explicit first-link replacement may discard the local
dataset and its exclusions. The 100,000-ID and 64 MiB limits still fail atomically.
Shortcut-management outbox rows retain only the canonical request SHA-256 and a
text-free result marker. Exact retry hashes return the already-applied requested
state; changed payloads cannot reuse the mutation ID. Source Notes and shortcut
text are not copied into the mutation journal.

## Bounded reminder receipts and recovery (Ticket 129)

SQLite migration 0014 retains one `mutation_outbox` receipt per local owner and
native reminder operation. `commitNativeReminderPlan` and
`recordNativeReminderCoverage` store a payload hash and revision, mark the receipt
synchronized, and preserve the sequence high-water mark. An exact retained retry
returns current state. Changed payloads and stale revisions fail. Domain mutations
and unsynchronized domain outbox entries keep their existing contracts.

Startup recovery runs before exposing LocalStore. It checks disk space (`statfs` on
Apple platforms, `statvfs` elsewhere, in whole KiB as `df -Pk` reported it before
Ticket 407, without a subprocess), reserves
a protected backup, and records durable recovery stages. Verification compares
integrity, foreign keys, account metadata, baselines, product rows, and non-reminder
outbox data. Cleanup, checkpoint, VACUUM, and reopen must pass before tracking
starts. Settings reports database, WAL, shared memory, and retained recovery files.
The backup remains until the user acknowledges and deletes that exact recovery copy.

Schema 0013 remains in chronological order as a compatibility prerequisite. The
repair release includes its table migration without activating Note shortcut UI.

## Sync contract

Desktop sends `ACCOUNT_SYNC_CONTRACT` from
`packages/core/src/sync-contract/account-sync.contract.ts` with every hosted read and
apply. The server returns only that contract's kinds and fields, and it keeps
hosted fields that this build cannot see. The native reader stays strict. Any
unexpected field therefore signals a server projection fault, not a newer
schema.

The contract also namespaces client idempotency keys. A build with a new contract
must not reuse an older contract's receipt, even when their projected data is
identical. Native schema upgrades still require a new desktop build.

Rules for a schema change:

- **Additive** (a new optional field or kind): give the column a default and
  register it in `cadence_private.account_sync_contract_additions` under the next
  contract. Raise `ACCOUNT_SYNC_CONTRACT` and add matching SQLite fields.
  Published builds keep synchronizing without the new data.
- **Breaking** (a rename, a removal, a change in meaning or allowed values, or a
  cross-row invariant that old builds could violate): also raise
  `account_sync_min_writer_contract()`. Builds below it show "Update Cadence".

One source (Ticket 397). `packages/core/src/sync-contract/account-sync.contract.ts`
holds every kind, field, `since`, default and row rule. TypeScript imports it.
`npm run codegen` writes from it:

- `crates/cadence-local-store/src/sync_contract.generated.rs`: the
  `AccountSyncEntityKind` enum, the synced row structs (`deny_unknown_fields`), their
  `StoredRow` impls and `UPSERT_REQUIRED`. `rows.rs` re-exports them. This renderer is
  the template for a future Swift generator for iOS, so the schema stays
  language-neutral except for the `rust` type overrides and `serdeDefault`.
- `packages/core/src/sync-contract/shapes/contract-<n>.json`: one add-only file per
  contract from 13. A file on `origin/main` never changes meaning; a shape change needs
  a new contract.
- `tests/sql/account-sync-contract-shape.generated.sql`: the shape smoke. The Local
  Supabase rehearsal runs it against all migrations. It checks the current contract,
  the exact columns and nullability of every synced table, the three hosted registries,
  and, for every contract from 1 to the current one, the kinds and fields
  `project_account_sync_snapshot` shows.

`npm run codegen:check` compares the schema with the hand-written copies (the hosted
registry rows, the frozen list in `tests/sql/account-sync-contract-smoke.sql`,
`lib/db/database.types.ts`, the `import.rs` snapshot keys and the kind flags in
`sync_apply.rs`). The frozen list stays hand-written as an independent witness, and
covers every synced table, `occurrence_moves` included.

Owner decision (Ticket 397, December 10, 2026): a Mac Behavior upsert may omit
`archive_notes` and `routine_schedule`. Both have defaults, so the generated
`Behavior::UPSERT_REQUIRED` would otherwise name them, and the Mac has never required
them. This is recorded as `upsertMayOmit` in the schema, not as drift. `codegen:check`
refuses an `upsertMayOmit` that does not start with "Owner decision": an agent never
adds one to make a check pass.

## Dependency-safe synchronization (Ticket 130)

An accepted Occurrence deletion removes attached reminder deliveries in both
copies, regardless of reminder status. A retained Occurrence keeps its reminders.
The pure planner rejects incomplete graphs and protects Notes, status history,
time history, and resolved Occurrences. SQLite applies child deletion first and
rejects orphan-producing plans atomically. Hosted apply uses the same final-graph
guard. A failed apply leaves the saved baseline and pending outbox unchanged.

Independent offline generation can create different UUIDs for one schedule
identity. The planner reuses the hosted Occurrence only when the extra local row
is new since the baseline, unresolved, and has no Note, history, tracked time,
reminder, import reference, or Note shortcut exclusion. SQLite removes validated
disposable Occurrences before inserting their replacements in the same atomic
apply. Any duplicate with existing data stops synchronization for review.


Recovery fails closed if a crash leaves a reserved staging file before its
identity reaches the durable marker. Cadence preserves that file and stops before
cleanup. Operator inspection is required; Cadence never adopts an unproven file.

## Disposable Calendar cache (Ticket 134)

`calendar-cache.sqlite3` is separate from `cadence.sqlite3`. It holds the validated
versioned external-event snapshot, owner, generation, range, and freshness receipt.
Native replacement is atomic and accepts only complete matching requests. Failed
refreshes retain the last complete snapshot. Clear invalidates in-flight writes.
Account-free mode cannot read cached external details. Sign-out and account
disconnect clear content even when the user keeps local Cadence records.
The Outlook and iCloud snapshots (Ticket 238) share this file, one scope per source, and
each source's disconnect clears its own. Since Ticket 283 they hold event locations, as the
Google snapshot always has, so the Mac can route those events (P-026).

No Google credential, Supabase session, raw provider payload, or sync baseline
belongs in this file. Existing backup/restore and account sync continue to operate
on `cadence.sqlite3` only. The cache is disposable and never a restore input.

## ChatGPT connection credentials (Ticket 297)

The ChatGPT connection (decision D27) stores nothing in `cadence.sqlite3`, the
Calendar cache or frontend storage. It uses two Keychain items under the app's
existing `app.cadence.desktop.auth` service. Each is a generic password that does not
synchronize and is readable only after first unlock on this device. Only native code
reads them: the webview `auth_secret_*` commands refuse both names.

| Keychain account | Contents | Lifetime |
|---|---|---|
| `chatgpt-installation` | Host ID (`urn:uuid:`, created once per installation) and the issued `oaiapp_` client ID | Kept across Disconnect, so later sign-ins reuse both |
| `chatgpt-session` | Client ID, ID-token subject, ChatGPT email, granted scopes, access token, refresh token, access-token expiry and a needs-reconnect flag | Rewritten by each refresh; Disconnect removes it |

The host ID stays on this Mac. Account synchronization, exports, backups and restore
never carry either item. A Rust test proves that exports, backups and the database
hold no ChatGPT credential. After a rejected refresh, the session keeps only the
email, subject, scopes and the needs-reconnect flag, so the app can name the account
to reconnect. The sign-in `state`, `nonce` and PKCE verifier live only in process
memory while the callback listener runs.

## Multi-device sync fixes (Ticket 403)

SQLite schema 33 (`0033_slot_retirement_clears_lineage.sql`) and the store commands
close the Mac's half of seven defects the sync chaos simulator found
(`docs/qa/2026-12-09-sync-chaos-simulator.md`).

1. **Retired times clear lineage (B3).** Postgres clears an Occurrence's captured
   configuration lineage on any update that names a schedule-snapshot column, including
   the `ON DELETE SET NULL` that retires its time entry (`docs/DATA_MODEL.md`). A
   `BEFORE DELETE` trigger on `behavior_schedule_slots` does the same in every local
   path (editor, account sync, restore). Existing rows are not rewritten.
2. **Sync apply passes no duplicate (B5).** Account sync writes rows one at a time
   against non-deferrable unique indexes. Before writing, it parks every existing time
   entry the plan moves or deletes, and every scheduled Occurrence the plan gives a new
   identity, on a transaction-local `reserved:<id>` value, as the Behavior editor does;
   every parked row is rewritten or deleted before commit. Occurrence deletions still go
   first. A constraint refusal now names the constraint SQLite reports ("UNIQUE constraint
   failed: table.column", a CHECK expression or a trigger's message); these carry schema
   names and migration text only, never a person's text.
3. **The scheduler wins (B30, D39).** A future, currently Unresolved Occurrence with no
   Note and no time session may be deleted when its Behavior is rescheduled, with its
   earlier tap and undo status history. Generation decides that, with the clock: it
   removes only rows still in the future. Account sync apply carries the decision and
   reads no clock, because the delete often arrives after the row's time has passed and a
   time check would then refuse it on every sync. It accepts the delete of a scheduled,
   Unresolved Occurrence with no Note and no time session when the plan deletes every one
   of its status events, the same rule as Postgres `apply_account_sync_plan`. Status
   events leave first, revisions before what they revise. A status event delete without
   its Occurrence is still refused. Completed and Not Completed rows, rows with a Note or
   a time session, and opportunity Occurrences with status history stay protected. A Note
   is trimmed of spaces only, as in Postgres.
4. **Local Occurrence coverage (B1).** Local generation passes coverage windows from active
   Behaviors only, as the web does, so an archived Behavior's old timezone no longer makes
   the summary zone "multiple" and `commitSyncState` accepts the commit.

B37 and B38 are recorded with the routine and the end-and-pause rules above.

## Account sync loop (Ticket 406)

The loop around the account merge lives in `packages/local-runtime/src/sync-loop.ts` since
Ticket 408 (`runAccountSyncRound`, `answerAccountSyncReview`; `apps/desktop/src/sync-engine.ts`
re-exports it); `product.tsx`, through the runtime's `SyncCoordinator`, and the sync simulator
both call it. Three rules close two defects the sync chaos simulator found
(`docs/qa/2026-12-09-sync-chaos-simulator.md`) and add one terminal state.

1. **A review is planned again (B15).** An open account review no longer stops sync. Every
   sync (a save, Sync now, the online event, the retry timer, a resume) plans against the
   current local and account data: no conflict left applies the sync and closes the review;
   otherwise the review shows the current conflicts. Nothing is written while a conflict
   remains. An answer refused as stale ("The synchronization conflict review is stale.
   Review the current changes again.") is planned again the same way: when the new plan asks
   the same questions (the same rows, reasons and both versions), the same answers are
   applied to the current data; when the questions changed, the review shows them with that
   message, and earlier answers are not applied. The review keeps the answers being chosen
   while its questions stay the same; new questions start unanswered. The first-link review
   keeps its own flow. An answer and a sync round never overlap: an answer waits for the
   round that is running, and a sync asked for while an answer is being applied runs after
   it. Otherwise a background round could record the answer's result first (the answer would
   then fail on a stale baseline although it was applied) or show an answered review again.
2. **A lost apply reply is recovered (B24).** Before `apply_account_sync_plan` is sent, the
   Mac remembers the plan; it forgets it once it records the result. While it remembers one,
   the next sync first reads that plan's receipt (`account_sync_apply_receipts`, by
   idempotency key, as the day-note recovery does). No receipt, or a result fingerprint
   other than the plan's merged fingerprint: the plan did not commit, and the sync plans
   afresh. A matching receipt: the Mac records the baseline the lost reply would have given
   it, which is the merged rows, except the rows the plan still had to write on this Mac,
   which keep this Mac's version so that the next plan brings the account's version in. The
   person's newer edits then sync as ordinary changes, with no conflict against the Mac's
   own earlier write. The CAS on the saved baseline refuses the recovery after any later
   sync. Contract 13 is unchanged. Limits: the plan is kept in memory, so quitting Cadence
   between the lost reply and the next sync forgets it (the next edit of a row the lost
   plan wrote can then still show a conflict, as before); and a plan that merged day notes
   keeps the persisted day-note checkpoint recovery instead. A durable journal of the
   attempted plan, which a restart would keep, is left to the delta-sync ticket. The
   remembered plan is also forgotten when the link is dropped (Disconnect, or the deleted
   state below), so it is never looked up after another account is linked.
3. **A deleted account is terminal.** After the account is deleted elsewhere (Ticket 404),
   its access token stays valid until it expires and `read_account_sync_snapshot` answers a
   snapshot with no rows at all, not even the profile. The Mac never plans against a
   snapshot without the profile row. It asks Supabase Auth (`GET /auth/v1/user`), which
   answers 403 `user_not_found` for a deleted account (checked on the local stack); any
   error with that code is the `deleted` sync status, checked before `revoked`. Any other
   profile-less snapshot fails as invalid and retries. `deleted` never retries and opens no
   review: the Mac drops the link as "Disconnect, keep local copy" does
   (`disconnect_keep_local_copy`), keeps every local row, and the account panel says once:
   "Your Cadence account was deleted. This Mac stopped syncing and keeps all its data." The
   closed account drawer reads "Account deleted". The person may sign in again; that is a
   first link like any other. If dropping the link fails (the Keychain or the ChatGPT session
   refuses), the saved session is still on the Mac, so the app does not say the link is
   gone: sync stays stopped for the session, the account stays shown as linked with the
   same message and the failure, and Disconnect can be tried again. The next launch sees
   the deletion again and retries by itself. Once the access token has expired, a deleted account cannot
   be told apart from an expired session, and the Mac shows the existing revoked state
   ("Reconnect account").

## Account sync merge fixes (Ticket 405)

The shared merge (`resolveAccountSync`, `packages/core`) changed for the multi-device sync
defects in `docs/qa/2026-12-09-sync-chaos-simulator.md`; its rules are in
`docs/DATA_MODEL.md` ("Account sync merge rules (Ticket 405)"). The Mac plans with the same
resolver, so the rules reach Cadence for Mac with its next release. No SQLite schema change.

**Contract 14 (breaking).** A reviewed answer may now leave both branches of one Occurrence's
status history on the account (B10), which a contract 13 build refuses ("The hosted account
snapshot contains branched status history."), and a contract 13 build writes a reset time
session back (B21). `ACCOUNT_SYNC_CONTRACT` is 14; migration
`20261210180833_account_sync_time_session_deletes.sql` registers row rule
`status_event`/`branched_history` (it hides nothing from any reader; it makes 14 the
current contract) and raises `account_sync_min_writer_contract()` to 14. No field or kind
changes, so `shapes/contract-14.json` equals contract 13's shape plus the rule. Once the
owner pushes the migration, every Mac build below contract 14 shows "Update Cadence". A
build below the floor can never complete a sync round (every round ends in the apply, and
local writes apply only after it). The one thing it could still do was a first link
answered with "ignore" (take the account's data), which needs only the read
(`first-link.ts`); every later sync of that build would then fail, so that is refused as
well. The migration therefore refuses its read too, with the message the
Mac already maps to `update_required` ("Update Cadence before synchronizing account
data.", `22023`). Without that, a contract 13 build reading branched history would fail
while planning with the message above instead. The
contract 14 Mac release must therefore be available before the migration reaches the
account: both steps are the owner's. Idempotency keys include the contract, so no contract
14 plan reuses a contract 13 receipt; a contract 13 receipt is only looked up to recover an
attempt that already applied.

Three changes in `sync_apply.rs`:

1. **Time session deletes (B21).** "Reset tracked time" deletes an Occurrence's sessions;
   sync apply now accepts a `time_session` delete, as Postgres does after migration
   `20261210180833_account_sync_time_session_deletes.sql`. An Occurrence with a time
   session still refuses deletion.
2. **Intervention after its Occurrence (B6).** When a plan deletes an Occurrence and updates
   a passive imported intervention that pointed at it, the Occurrence delete (which runs
   first) already set the intervention's `occurrence_id` to null (`ON DELETE SET NULL`).
   The intervention's compare-and-set now expects that null instead of refusing with "A
   local record changed after sync planning."
3. **Regenerated reminders.** A store that regenerates an Occurrence's reminders replaces
   a pending row with a new one at the same send time, and the merge then deletes the
   other store's old row. Sync apply now accepts a `reminder_delivery` delete without
   its Occurrence when the expected row is pending, unsent, unclaimed and not imported
   (Postgres does the same after migration `20261210180833`);
   any other reminder still leaves only with its Occurrence ("Account sync can delete a
   reminder only with its Occurrence.").

## Duplicate scheduled Occurrences that both hold data (Ticket 412)

The merge keeps the account's copy of a scheduled Occurrence when the Mac holds a twin of it
(same schedule identity, another id) and both hold data (`docs/DATA_MODEL.md`). The Mac's
plan deletes the twin and moves its rows to the kept Occurrence with their ids unchanged.
`sync_apply.rs` accepts that, narrowly:

- **The twin's delete.** An Occurrence with a Note, a resolved status, tracked time or
  status history may leave only when the same plan upserts an Occurrence with its schedule
  identity (scheduled origin, Behavior, local date, start time, kind and range end) and
  moves every one of its status events, time sessions and imported interventions there (an
  upsert whose expected row names the twin and whose value names the kept Occurrence;
  `imported_interventions.occurrence_id` is `ON DELETE SET NULL`, so one left behind would
  lose its link silently). A non-blank Note on the twin needs a non-blank Note on the kept
  row. A resolved twin needs a resolved kept row, unless its status history moves with it:
  a reviewed answer that keeps the account's undo may end Unresolved with every event kept,
  while a twin with no history records its mark only in its status. Its reminders move
  there or leave; its completion place label leaves (labels now leave before Occurrences,
  so the cascade cannot remove one first). Anything left behind, another identity, a lost
  Note or a lost status, and the delete is refused as before.
- **The moved rows.** A status event may change only its `occurrence_id`, and only to the
  twin of the Occurrence the plan deletes ("Account sync cannot rewrite append-only
  history." otherwise). The twin's delete runs first and cascades the rows away, so each
  arrives on the kept Occurrence as an insert with its id unchanged (validation already
  compared it with the expected row). The SQLite append-only trigger is not involved, so
  no SQLite migration changes.

Postgres needs no change: the kept copy is the account's, so the account receives the
moved rows as new rows and never deletes a twin.

## Local runtime and sync journal (Ticket 408)

The account sync round, the review loop, the retry rule, the first account link and the
Occurrence stores run in `packages/local-runtime` (`@cadence/local-runtime`), outside React
and Tauri (`docs/ARCHITECTURE_MAP.md`). The Mac constructs them with Tauri- and
Supabase-backed ports; `product.tsx` subscribes to the `SyncCoordinator`'s state (the sync
status and the open review) and asks it to sync or to apply an answer. The rules, their timing,
the texts and the errors are the ones Tickets 406 and earlier set: retry an offline or failed
round at most five times, one second doubling to 30 seconds with ±25% jitter; a round and an
answer never overlap; a sync asked for during a round runs after a round that finished
current; `deleted` stops sync. One ordering detail changed: the key that identifies a review's
questions sorts by code point instead of the host locale (the key is only compared for
equality, so the same questions still match).

**The two-commit sync journal.** A sync commits twice, to the account
(`apply_account_sync_plan`) and to this Mac (`applyAccountSync`). While the pure resolver
keeps its deterministic `plan.idempotencyKey`, each full-sync hosted apply (automatic full
rounds, reviewed conflict answers, first link, and day-note checkpoints; Ticket 428) derives a
per-attempt 64-hex idempotency key from `plan.idempotencyKey` and `CryptoPort.randomId()` and
persists it before the hosted call, so repeated transitions back to an earlier state never
collide with a permanent historical receipt in `account_sync_apply_receipts`. Before the hosted
call the runtime writes one journal entry (`SyncJournalEntry`): the account and profile, the
attempt's idempotency key, the merged fingerprint, the saved baseline it started from, the
outbox high-water, both stores' writes, the merged rows, this Mac's planning-time version of
each row it writes, the day-note checkpoint keys and whether it is a first link. A definite
hosted refusal (a server-returned error code whose transaction rolled back) clears that
attempt's journal entry at once; once this Mac records the result (`auth_complete_account_sync`)
that attempt's entry is cleared. A day-note plan writes no entry; it keeps its persisted
checkpoint under the same per-attempt key. The next sync recovers an entry first:

1. The account's receipt for the idempotency key decides. No receipt, or another result
   fingerprint: the plan never committed; the entry is discarded and the sync plans afresh.
2. A matching receipt with a durable journal: the runtime finishes the local apply from the
   entry (the writes still carry their expected rows, so the store refuses them if a row
   changed since) and records the merged rows as the baseline, under the saved-baseline CAS.
   When the store refuses the writes, which happens when the person edited a row the plan
   writes, or when the writes had already committed before a crash, the runtime records
   Ticket 406's lost-reply baseline instead (the merged rows, with this Mac's version of the
   rows still to write); the next plan then brings those rows in, or finds them equal, and
   nothing is written twice. An entry whose link or baseline moved on is discarded without
   writing. A first-link entry is cleared once the first link commits, and is never replayed
   (the first-link retry owns it).
3. A matching receipt without a durable journal: Ticket 406's rule, unchanged.

Crash points, each tested through the ports (`tests/local-runtime-sync-journal.test.ts`):
before the hosted call, during it (committed or not), after the hosted commit and before the
local apply, during the local apply (before or after its commit). Each converges on the next
sync with every write applied once.

**What holds today on the Mac.** Since Ticket 414 the Mac's store keeps the journal (SQLite
schema 34, `account_sync_journal`), and the Mac's journal is durable (`durable: true`, over
`auth_write_sync_journal`, `auth_read_sync_journal` and `auth_clear_sync_journal`): quitting
Cadence or a crash between the hosted commit and the local record keeps the entry, and the next
sync finishes the local apply from it (rule 2). `auth_complete_account_sync` deletes the entry in
the transaction that records the result, and both Disconnect paths delete it, so an account
deleted elsewhere (which runs "Disconnect, keep local copy") leaves none behind. Before Ticket 414
the journal lived in memory per account client (`durable: false`, Ticket 406's rule), and
quitting forgot it. The crash points above are also tested against the real store
(`tests/local-runtime-sync-journal.test.ts`, the contract-binary run, which kills the store
process at each point): every write applies once.

**The Occurrence command contract on the Mac (IOS-190c).** The commands take a
caller-supplied `commandId` and the caller's expectations (`docs/DATA_MODEL.md`, "Occurrence
command contract"). The Mac uses the `commandId` as the write's `mutationId`: the outbox keeps
every write by id (`mutation_outbox.mutation_id` is unique) and refuses another request with
the same id ("The mutation ID was already used for a different plan."), so one command never
writes twice, even after a restart; the runtime turns that refusal into a typed
`command_reused` conflict. A replay returns the original outcome from the store's ledger
(`occurrence_command_ledger`, SQLite schema 34, Ticket 414), after a restart too. Today's
actions pass no `commandId`, so they behave as before.

**Rust follow-up (built in Ticket 414: SQLite schema 34,
`0034_sync_journal_and_command_ledger.sql`).** Two pieces; nothing else in the runtime changes,
and no hosted change is needed (the receipt table already holds what recovery reads). Both
tables are local only, never synchronize (the account sync contract stays 14), and are pure
additions: a schema 33 database upgrades in place and keeps every row. The commands are Tauri
commands (`apps/desktop/src-tauri/src/auth.rs`, `command_ledger.rs`) and `nativeCommand`s of
the contract harness and the C interface (`account::native_command`), over the functions in
`crates/cadence-local-store/src/sync_journal.rs` and `command_ledger.rs`. Where the built
store differs from the plan below:

- `auth_read_sync_journal` returns the entry only for the current link (the row's profile and
  account are the linked ones), so an entry never outlives its link.
- Every journal refusal (another account or profile, no link, an entry that lacks a field the
  table needs, a key that is not 64 characters, more than 256 MiB) is "Account synchronization
  state could not be saved."; a read failure is "Account synchronization state could not be
  read.".
- The entry is bounded at 256 MiB, four times the 64 MiB account snapshot bound (the bound
  the store also puts on a saved baseline and an import plan), not at 64 MiB as planned
  below. The entry holds the merged snapshot and the writes as well as the local rows: a
  first-link hydrate or import is about twice its account, and a sync that rewrites every row
  on one side about four times, since each write carries an expected row and a value. A 64 MiB
  bound on the whole entry refused the first link of an account between about 32 and 64 MiB,
  which the in-memory journal accepted. The contract line protocol and the C interface still
  refuse any request over 64 MiB.
- `occurrence_command_record` uses `INSERT ... ON CONFLICT (local_profile_id, command_id) DO
  NOTHING`, not `INSERT OR IGNORE`: the first record still wins, but SQLite's `OR IGNORE` also
  skips a row that fails a CHECK, so an unknown operation or a short fingerprint would be
  dropped without an error. The commands carry no profile: both use the store's profile, as
  `auth_complete_account_sync` does. `created_at` is the store's clock. `commandId` must be a
  UUID ("A local identifier must be a UUID.", as for every write id), and a constraint refusal
  uses the store's existing constraint text.
- "Disconnect, keep local copy" deletes the journal entry and keeps the command ledger, which
  belongs to the kept local data as the outbox does; removing the account data removes both
  with the profile (the cascade).
- `auth_finish_sync_journal` is not built. Recovery is already crash-safe without it: a crash
  after the local apply committed and before the result was recorded leaves the entry; the
  replayed writes are then refused (their expected rows changed), the lost-reply baseline is
  recorded, and the next plan finds those rows equal, so nothing is written twice or lost (the
  contract-binary run tests that crash point). The optional command would only record the
  merged baseline in that window instead of the lost-reply one.


1. Table `account_sync_journal` (one row per profile):
   `local_profile_id TEXT PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE`,
   `hosted_user_id TEXT NOT NULL`, `idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) = 64)`,
   `merged_fingerprint TEXT NOT NULL`, `baseline_fingerprint TEXT NOT NULL`,
   `entry_json TEXT NOT NULL CHECK (json_valid(entry_json))` (the whole `SyncJournalEntry`,
   at most 64 MiB like an import plan; built as 256 MiB, see above), `created_at TEXT NOT NULL`; `STRICT`. Commands:
   - `auth_write_sync_journal { entry: SyncJournalEntry }` → `null`. One `IMMEDIATE`
     transaction: `INSERT OR REPLACE` for the profile. Refuses an entry whose
     `accountLinkId` is not the linked account ("Account synchronization state could not be
     saved.").
   - `auth_read_sync_journal {}` → `SyncJournalEntry | null`.
   - `auth_clear_sync_journal { idempotencyKey: string }` → `null`. Deletes the row only when
     it holds that key.
   - `auth_complete_account_sync` gains, in its existing transaction, `DELETE FROM
     account_sync_journal WHERE local_profile_id=?1` (so recording a result and clearing its
     entry are one commit), and `disconnect_keep_local_copy` / the remove path delete the row.
   - Optional, to close the last window: `auth_finish_sync_journal { idempotencyKey,
     writes, baselineFingerprint, baselineJson, outboxHighWater, completedAt }` applies the
     writes (the `applyAccountSync` validation), records the baseline under the CAS and deletes
     the row in one transaction; the runtime would then call it instead of `applyAccountSync`
     plus `auth_complete_account_sync` during recovery.
   The Mac adapter (`macAccountStore` in `apps/desktop/src/account/account-sync.ts`) then
   returns a journal with `durable: true` over these commands, and the simulator's
   `MacStore.ACCOUNT_COMMANDS` lists them. Tests to switch from the in-memory adapter:
   `tests/local-runtime-sync-journal.test.ts` gains a run against the contract binary; the
   B24 case in `tests/desktop-sync-loop.test.ts` ("forgets the plan ... after a restart")
   becomes "recovers after a restart"; Rust tests for write/read/clear, the clearing inside
   `complete_account_sync`, and the cascade on disconnect.
2. Command replay by id: a table that keeps the runtime's own `OccurrenceCommandRecord`.
   The outbox cannot serve: its `request_json` is the store-level payload (it carries `now`, a
   random event id and the `mutationId`), not the command-level request the fingerprint is
   taken over; its `result_json` is not the command's outcome (a status command returns
   `{ result, timezone }`, a time-session command a `TimeTrackingActionResult` built from
   re-reads); and an "already running" or "already stopped" no-op writes no outbox row.
   Table `occurrence_command_ledger`:
   `local_profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE`,
   `command_id TEXT NOT NULL`, `operation TEXT NOT NULL CHECK (operation IN ('occurrence_status',
   'parent_slot_status', 'occurrence_done_at', 'occurrence_not_done_reason', 'occurrence_note',
   'time_session_start', 'time_session_stop'))`, `request_fingerprint TEXT NOT NULL CHECK
   (length(request_fingerprint) = 64)`, `outcome_json TEXT NOT NULL CHECK (json_valid(outcome_json))`
  , `created_at TEXT NOT NULL`, `PRIMARY KEY (local_profile_id, command_id)`;
   `STRICT`. The values are exactly what `runOccurrenceCommand` in
   `packages/core/src/services/occurrence.service.ts` computes: the ledger operation name, the
   SHA-256 hex of `stableJson({ operation, request })`, and `JSON.stringify(outcome)`
   (every outcome is plain JSON today). Commands:
   - `occurrence_command_read { commandId: string }` → `{ operation: string;
     requestFingerprint: string; outcome: unknown } | null` (the outcome parsed from
     `outcome_json`).
   - `occurrence_command_record { commandId: string; operation: string; requestFingerprint:
     string; outcome: unknown }` → `null`. `INSERT OR IGNORE` in one `IMMEDIATE` transaction:
     the first record of an id wins, as in the in-memory ledger.
   - The disconnect paths that remove the local profile's data delete its rows (the cascade
     covers profile removal).
   The Mac adapter (`localOccurrenceLedger` in `apps/desktop/src/local-occurrence.service.ts`)
   then returns a ledger over these two commands instead of the in-memory one. The record is
   written after the command's write commits, as today: a quit between the two leaves the write
   without a record, and the retry after the restart is still refused by the outbox
   (`command_reused`), never applied twice. Tests to switch: the restart case in
   `tests/occurrence-command-contract.test.ts` ("after a restart ... a replay is refused by the
   store") becomes "after a restart a replay returns the original outcome" against the
   contract binary; Rust tests for read, record (first wins), the operation check and the
   cascade.


## Incremental account sync: store side (Ticket 410 part B, SQLite schema 35)

The design is `docs/plans/2026-12-10-incremental-delta-sync.md` (§5); its §12 lists where the
built store differs. Part B is the store; the runtime that calls these commands is part C
(the next section). Nothing a person sees changes. Migration
`0035_incremental_account_sync.sql` is local only; the account sync contract stays 14 until
contract 15 ships.

**Migration 0035.**

- `account_sync_baselines` is rebuilt (create, copy, drop, rename) as a `STRICT` table that
  keeps every column and row. `baseline_json` becomes nullable: it keeps today's value until a
  full round at contract 15 writes the baseline rows, then it is `NULL` and
  `auth_account_sync_context` builds `baselineJson` from the rows (`{schemaVersion, userId,
  entities}`, sorted by kind then id, without `fingerprint`). New columns: `hosted_epoch`,
  `hosted_cursor`, `cursor_contract` (all three set or all `NULL`), `baseline_digest` (the
  XOR of the row hashes, 64 lowercase hex characters), `delta_rounds`, `full_round_at`,
  `digest_checked_at`, `audit_checked_at` and `force_full` (0 or 1). No table referenced it
  before, so 0035 is not a `TABLE_REBUILD_VERSIONS` migration; a later rebuild of it must
  join that list, because `account_sync_baseline_rows` references it now.
- `account_sync_baseline_rows (local_profile_id, kind, entity_id, value_json, row_hash)`,
  `STRICT, WITHOUT ROWID`, removed with its baseline (`ON DELETE CASCADE`). `row_hash` is the
  TypeScript `accountSyncRowHash` (64 lowercase hex characters); Rust stores it and never
  computes one. One partial expression index per field of `ACCOUNT_SYNC_LOOKUP_FIELDS`
  (`account_sync_baseline_rows_<field>`), and a `(user_id, <field>)` index on the local
  tables for each lookup the planner would otherwise answer by scanning the person's rows
  (`<table>_sync_lookup_<field>`). Without table statistics SQLite prefers the covering
  primary key to an expression index, so the baseline query names its index (`INDEXED BY`).
- `sync_local_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind, entity_id)`, `STRICT`,
  indexed on `(kind, entity_id)`: the entity-level change log.
- No backfill. SQLite cannot compute the row hash, so the first round after the update is a
  full round (no cursor) that reads `baseline_json` as today.

**The change log.** Each of the 26 tables below has `<table>_sync_log_insert`, `_update` and
`_delete` triggers that append the key while the store is linked: an
`account_link_metadata`, `account_sync_baselines` or `account_first_link_attempts` row exists.
So writes made during a first link are logged, and a local-only store logs nothing. Every
update logs (no column comparison: over-logging only adds a seed); an update that changes an
`id` logs the old and the new key. Writes by a sync apply and by other triggers (0032, 0033)
log like any other write. At store start a store with no baseline and no first-link attempt
deletes the whole log; both Disconnect paths delete it too.

| Kind | Local table | Logged key |
|---|---|---|
| `profile` | `profiles`, `travel_settings` | `('profile', 'profile')` |
| `category` | `categories` | `('category', id)` |
| `behavior` | `behaviors` | `('behavior', id)` |
| `schedule` | `behavior_schedules` | `('schedule', id)` |
| `schedule_slot` | `behavior_schedule_slots` | `('schedule_slot', id)` |
| `definition_event` | `behavior_definition_events` | `('definition_event', id)` |
| `configuration_event` | `behavior_configuration_events` | `('configuration_event', id)` |
| `occurrence` | `occurrences` | `('occurrence', id)` |
| `status_event` | `occurrence_status_events` | `('status_event', id)` |
| `time_session` | `occurrence_time_sessions` | `('time_session', id)` |
| `import_run` | `behaviorlog_import_runs` | `('import_run', id)` |
| `mapping` | `behaviorlog_import_record_mappings` | `('mapping', id)` |
| `imported_note` | `imported_notes` | `('imported_note', id)` |
| `imported_intervention` | `imported_interventions` | `('imported_intervention', id)` |
| `reminder_delivery` | `reminder_deliveries` | `('reminder_delivery', id)` |
| `note_shortcut_state` | `note_shortcut_states` | `('note_shortcut_state', id)` |
| `place_label_settings` | `place_label_settings` | `('place_label_settings', 'place_labels')` |
| `place_marker` | `place_markers` | `('place_marker', id)` |
| `completion_place_label` | `completion_place_labels` | `('completion_place_label', id)` |
| `where_suggestion_dismissal` | `where_suggestion_dismissals` | `('where_suggestion_dismissal', id)` |
| `day_note` | `day_notes` | `('day_note', id)` |
| `period` | `periods` | `('period', id)` |
| `behavior_source_link` | `behavior_source_links` | `('behavior_source_link', id)` |
| `occurrence_source_match` | `occurrence_source_matches` | `('occurrence_source_match', id)` |
| `occurrence_move` | `occurrence_moves` | `('occurrence_move', id)` |

**Rule for later store migrations.** A migration that touches a synced table (a rebuild or a
data change) ends with `UPDATE account_sync_baselines SET force_full = 1` and recreates the
three log triggers and the `<table>_sync_lookup_<field>` indexes of every table it rebuilds. `delta_tests` fails when a table above lacks
one of its triggers after all migrations.

**The log mark and compaction.** The log's mark is the largest `seq` it ever assigned
(`sqlite_sequence`), so it never moves back when compaction deletes the newest entries.
`readImportSnapshot` returns it as `logMark`, read with the rows. Every transaction that sets a
new baseline compacts:

- a full round (`auth_complete_account_sync` with rows) and the first-link commit delete the
  entries with `seq <= logMark`;
- a delta round deletes the entries with `seq <= logMark` only for keys in `workingKeys`;
  every other entry stays (keys outside the working set, local trigger side effects);
- then settled-key compaction deletes every entry of a key whose stored local value equals its
  new baseline row, both without `updated_at` (Rust's `local_entity_value`, the value the
  compare-and-set uses; a missing row on both sides is equal). Any doubt keeps the entry. This
  removes a round's own writes, so a first-link hydration leaves only the edits made during it.

Each of these refuses a `logMark` above the log's current mark, which would delete entries the
planner never read. A delta round and `auth_advance_sync_cursor` refuse a new cursor from
another epoch or with a lower `seq` than the expected one; either means a full round.

A completion without rows (today's runtime) keeps `baseline_json`, and deletes the baseline
rows, the digest, the cursor and the whole log: the next round is full anyway, and the log
does not grow while no runtime reads it.

**Store commands** (Tauri commands in `apps/desktop/src-tauri/src/sync_delta.rs`, and
`nativeCommand`s of the contract harness and the C interface, all over
`crates/cadence-local-store/src/delta.rs`; the TypeScript shapes are the type declarations in
`packages/local-runtime/src/ports.ts`). A read is one read transaction, a write one
`IMMEDIATE` transaction. Keys are `[kind, id]`. A row copy is `{kind, id, baseline, local}`:
`baseline` is the stored row value, `local` the raw local row (§5.7: the element
`readImportSnapshot` returns for that key; for the profile `{profile, travelSettings}`), each
`null` when absent.

| Command | Arguments | Result |
|---|---|---|
| `auth_read_sync_delta_context` | `profileId` | `null` without a baseline; otherwise `{accountLinkId, cursor, forceFull, token, digest, baselineRowCount, logMark, logKeyCount, logKeys, outboxHighWater, digestCheckedAt, auditCheckedAt}`; `logKeys` is empty above 20,000 distinct keys |
| `auth_sync_lookups` | `profileId, lookups` (`keys`, `kinds`, `match`) | `{answers: [{lookup, rows}]}`; `keys` gives one copy per requested key in order, `kinds` and `match` every id found in either copy, sorted by id; a `match` then reads both copies of each such id by id, so a copy is null only when that row is absent, not when its field differs from the other copy's; a `match` must be a row of `ACCOUNT_SYNC_LOOKUP_FIELDS` and compares text exactly |
| `auth_read_sync_rows` | `profileId, keys, sinceMark` | `{logMark, rows, newLogKeys}`: the mark r, one copy per key at r, the keys logged in `(sinceMark, r]` |
| `auth_apply_account_sync_delta` | `profileId, hostedUserId, expectedToken, expectedCursor, localWrites, logMark, workingKeys, baselineRows, cursor, token, outboxHighWater, completedAt` | `null`. Compare-and-set on the token and cursor (and `force_full = 0`), the local writes with their expected rows, the baseline rows (each in `workingKeys`; `value: null` deletes), the cursor, token, `delta_rounds`, `completed_at` and the `account-sync` cursor, key-scoped compaction, the outbox, the journal |
| `auth_advance_sync_cursor` | `expectedToken, expectedCursor, cursor` | `null`; the same compare-and-set, then the cursor only |
| `auth_record_sync_lost_reply` | `expectedToken, baselineRows, outboxHighWater, completedAt?` | `null`; writes the rows, sets `force_full`, marks the outbox, clears the journal; no compaction |
| `auth_read_sync_baseline_hashes` | `profileId` | `{rows: [kind, id, rowHash][]}` |
| `auth_append_sync_log` | `keys, auditedAt` | `null`; one entry per key, and `audit_checked_at` |
| `auth_record_sync_check` | `forceFull?, digestCheckedAt?` | `null`; sets `force_full` (never clears it) and `digest_checked_at` |

`auth_complete_account_sync` and `applyFirstLinkAccountSync` take `logMark`, `rowHashes` (one
per entity of `baselineJson`, in its order) and an optional `cursor`, all or none: with them
they replace the baseline rows, set `baseline_json = NULL`, the digest, the cursor,
`full_round_at`, `delta_rounds = 0` and `force_full = 0`, then compact. A local BehaviorLog
restore sets `force_full`. Refusals reuse the existing texts: "Account synchronization started
from a stale baseline." (a compare-and-set), "Account synchronization result is invalid." (a
shape the store cannot store: a hash that is not 64 lowercase hex characters, a row outside
the working set, a lookup outside the list), "Account synchronization state could not be read."
or "could not be saved.".

## Incremental account sync: runtime side (Ticket 410 part C)

The delta round lives in the local runtime (`packages/local-runtime/src/account-sync-delta.ts`);
the Mac supplies the ports (`apps/desktop/src/account/account-sync.ts`: the nine store
commands above as `macSyncDeltaStore`, and `read_account_sync_changes` and
`read_account_sync_digest` through the Supabase client, with the snapshot read's cancellation
and session handling). The design's §12 lists where the runtime differs from its text. Nothing a
person sees changes: no new text, and the sync status reads as before.

**Which rounds are delta.** Only the automatic `synchronize` of the sync loop. The conflict
review (plan and answer), restore and the first link stay full rounds. Every round first runs
the journal recovery (version 1 and 2), then decides. `synchronizeAccount(ports, profileId,
{ deltaRounds: false })` runs every round full (tests; not a setting a person sees). A store or
an account without the delta commands runs full, as before.

**One delta round.**

1. Read `auth_read_sync_delta_context`. The local log audit runs here when due (below).
2. Read the hosted change pages after the cursor; their union (later page wins) is Δ_H.
3. No logged keys and no Δ_H: store the read's head with `auth_advance_sync_cursor` (nothing
   to plan). The hosted digest audit runs when the read's head equals the cursor and it is due.
4. Close the working set W with `accountSyncWorkingSet` (core), answering its lookups with
   `auth_sync_lookups`; each local copy is composed by `localAccountSyncEntity`. Then read W's
   rows at the log mark r (`auth_read_sync_rows`, with the keys logged since the context's
   mark) and close again on them. Three reads that still move W run full (SYNC-10).
5. Plan with `resolveAccountSync` on the copies restricted to W. Conflicts: the round writes
   nothing and answers `conflict`; the review plans in full. A day-note checkpoint plan runs
   full.
6. The merge-induced spine check: when the merge changes a spine row, the rows that reference
   it join W once (SYNC-09); a second expansion runs full.
7. `workingKeys` is W with every key the plan writes (new ids included, design §12 I6). The
   idempotency key covers the working keys and the baseline token; the new token is
   `sha256(token + ":" + idempotencyKey)`.
8. Without hosted writes: no apply, no journal; the local commit stores the read's head. With
   hosted writes: write a version-2 journal entry, apply with `mode: "delta"`, then commit
   locally with `auth_apply_account_sync_delta` (the reply's rows for T override Δ_H in the
   baseline rows; `value: null` deletes a row). That commit clears the journal.

**Journal version 2.** `syncJournalEntry` writes `schemaVersion: 2, mode: "full"` for a full
round (the same fields as version 1). A delta round writes `mode: "delta"` with `epoch`,
`baseCursor` (the read's head), `expectedCursor` (the stored cursor, for the store's
compare-and-set), `workingKeys`, `logMark`, `hostedRows` (Δ_H) and `hostedRequest` (the exact
apply payload). Its `mergedFingerprint` is `sha256("delta:" + merged)`, so a runtime that knows
only version 1 finds no matching receipt and discards the entry. Recovery of a delta entry
replays `hostedRequest` (the account answers a known idempotency key with its stored reply):

| Replay answers | Recovery |
|---|---|
| The stored reply, or a late commit's | Finish locally from the entry (`auth_apply_account_sync_delta`) |
| A definite refusal (an error the account answered, with a code) | Discard the entry; the round plans afresh |
| A transport error | Keep the entry; the round fails and retries |
| A reply, but the local commit is refused (a written row changed since, or `force_full` was set) | `auth_record_sync_lost_reply`: today's lost-reply baseline restricted to W (merged rows; each local write's key keeps this device's row) with `force_full`, so the next round is full |

A version-1 entry or a version-2 full entry recovers as before; its completion carries no
rows, which clears the cursor, so the next round is full.

**Fallbacks (design §5.5).** Each runs one full round now, logged as `account_sync_round
{mode: "full", reason}`:

| Reason | When |
|---|---|
| `no_baseline`, `no_cursor` | No delta state yet (the first round after updating) |
| `contract_changed` | The cursor was read for another contract |
| `force_full` | The store holds `force_full` (a restore, a lost reply, an audit mismatch, a migration) |
| `local_change_large` | More than 20,000 distinct logged keys (SYNC-03) |
| `day_note_checkpoint` | A pending day-note checkpoint, or a plan that needs one |
| `resync_required`, `too_large` | The change feed's answer (tombstones purged, a transaction too large) |
| `hosted_delta_large` | More than 20,000 change rows or 16 MiB to read (SYNC-02) |
| `unknown_kind` | A kind this contract does not know; also sets `force_full` |
| `delta_unavailable` | The account has no change feed yet (PostgREST `PGRST202`) |
| `digest_mismatch` | The hosted digest audit disagreed; also sets `force_full` |
| `working_set_large` | W above half the baseline rows (SYNC-04) |
| `planner_error` | The planner failed on W; also sets `force_full` |
| `closure_moving` | Three row reads at r moved W (SYNC-10) |
| `merge_induced_spine_change` | A second merge-induced spine expansion (SYNC-09) |
| `hosted_force_full` | The apply refused with HINT `account_sync_force_full`; also sets `force_full` |
| `head_moved_twice` | A second plain "The hosted account changed during synchronization." (SYNC-08) |
| `local_finish_refused`, `invalid_reply` | The local commit was refused or the reply was invalid (lost-reply baseline above) |

A plain refusal clears the journal entry and replans once from the new head. A delta round
that goes offline fails as today and retries; it does not fall back. A store error while the
working set closes, or a local row the log audit cannot compose, is a planner fault: it sets
`force_full` and runs full (`planner_error`). A hinted refusal of a journal replay also sets
`force_full`.

**Audits (design §5.6, SYNC-07).** Both run when the last run is absent, older than 24 hours,
or in the future (a clock that went back), only in delta-eligible rounds.

- The hosted digest audit runs when the read shows the head at the cursor: it compares
  `read_account_sync_digest` with the stored digest when the digest's epoch and cursor equal
  the stored cursor. A match records `digest_checked_at`; a mismatch sets `force_full`, logs
  `account_sync_digest_mismatch` and runs one full round.
- The local log audit hashes every local entity (`portabilityEntities`) against
  `auth_read_sync_baseline_hashes`, reads the candidates' two copies, drops those that are
  same and those already logged, and appends the rest with `auth_append_sync_log`, which
  records `audit_checked_at`. It never runs a full round.

**Full rounds and the first link (B4).** A full round's completion and the first-link commit
send `logMark` (the local read's mark), `rowHashes` (`accountSyncRowHash` of each baseline
entity, in order) and `cursor` (the hosted read's or the apply reply's, null when absent), all
together. A store without a log mark gets none.

**Counting.** The runtime logs every round as `account_sync_round` (`{mode: "delta", state}` or
`{mode: "full", reason}`). The Mac counts them in memory (`accountSyncRoundTally`) and, with
`CADENCE_SYNC_ROUND_LOG=1` in a test run (the sync simulator), writes every runtime event to
the console. A built app never prints them.

**Tests.** `tests/local-runtime-delta-sync.test.ts`: the preconditions, the audit cadence and
the lost-reply rows; the round over an in-memory store (journal encoding, the idempotency key
of a rowless working key, the closure check at r with a time session started on an Occurrence
the web deleted, three moving reads, the hosted `too_large` and large-delta answers, a large
working set, a staged day-note checkpoint, a planner error, one spine expansion and the refused
second, a reply that does not parse); and against the real store through the contract binary
(both sides in one delta round, no seeds, a key changed back, a null reply row, a tombstone
absent from B, each fallback, both refusals, each recovery branch, both audits, the first round
after a first link) and the §5.7 pinning test, which gives every key of a store holding 18
kinds a log entry above r and a TypeScript-composed baseline row, and checks that Rust's
settled-key compaction removes every entry.
