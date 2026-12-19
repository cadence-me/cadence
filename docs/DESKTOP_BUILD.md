# Desktop Build

Since November 29, 2026 (Ticket 350), the source repository is `cadence-me/cadence`.
It is the same repository (same ID) as `emixd12/cadence` and, before October 8, 2026
(Ticket 186), `emixd12/habit-tracking-app`. The preview feed is
`https://github.com/cadence-me/cadence/releases/download/desktop-preview/latest.json`.
Installed clients keep the endpoints they were built with; GitHub redirects them, and
feed, archive and signature checks pass through the old URLs. Do not create a
repository named `cadence` or `habit-tracking-app` under `emixd12`: that would end the
redirects.
Historical release observations below retain their original names and URLs.
Evidence: `docs/qa/cadence-project-rename.md`.


The owner activated the local-first macOS track on 2026-08-30. Tickets 107–114
are complete. Ticket 115 separately owns Apple-trusted distribution and is in progress.
Tickets 116–122 implement optional Google account linking and offline-capable
synchronization. Ticket 336 plans email and Apple sign-in in the account panel
(`docs/DECISIONS.md`, 2026-11-13, D31); not shipped. This document replaces the earlier unscheduled proposal.
`STATUS.md` records implementation and verification.

## Scope and defaults

Build tracking parity with the current web application using Tauri v2, Vite,
React, and SQLite. Local mode requires no login or network. Optional account
mode keeps SQLite as the offline working copy. Target Apple Silicon first, with
macOS 14 as the declared minimum. Runtime compatibility is verified only on
tested systems; macOS 14 execution is deferred and remains unverified. Preserve
the existing web deployment and Astro marketing site. Mobile remains deferred.

Use one stable local profile. The default timezone remains America/New_York,
with local timezone selection. Seed the current default categories: Medical,
Grooming, Fitness, Food / Drink, Home, Measurements, Admin, and Other.

Tracking parity and Ticket 113's ad hoc, unnotarized preview/updater acceptance
are complete. Candidate `0.1.1-rc.1` passes Developer ID signing, notarization, and
strict artifact checks. Installed acceptance remains open under Ticket 115. The owner deferred macOS 14
runtime acceptance on September 27 without changing the declared or compiled minimum.
Tickets 116–122 add optional account synchronization. Exclude Intel
releases, desktop email delivery, duplicated public/legal pages, billing, AI
integrations, and closed-app background synchronization. Keep imported email
configuration as data without sending.

## Native dependency CI

`npm run desktop:dependencies:check` verifies the versions selected by both
lockfiles. The Tauri JavaScript API and native runtime must share a major/minor
version; JavaScript/native plugins must match exactly, including the patch.
Both `agents:check` and the desktop frontend build run this guard. Update the
JavaScript API, CLI, native `tauri` and matching `tauri-build` together, and
regenerate both lockfiles. Keep the API and CLI pinned alongside the native
runtime. See [Tauri's dependency guidance](https://v2.tauri.app/develop/updating-dependencies/).

`.github/workflows/desktop-native.yml` checks changes to native sources,
Cargo manifests and locks, npm manifests and locks, the bundled icon, and the
workflow itself. It runs on GitHub's Apple Silicon `macos-15` runner with Node
24 and Rust `1.100.1`. Release QA packets record the compiler used for each build.
The job builds the real desktop frontend assets, then runs these commands with
`MACOSX_DEPLOYMENT_TARGET=14.0`:

```bash
cargo +1.100.1 check --locked --target aarch64-apple-darwin --manifest-path apps/desktop/src-tauri/Cargo.toml
cargo +1.100.1 test --locked --lib --target aarch64-apple-darwin --manifest-path apps/desktop/src-tauri/Cargo.toml
```

The job restores `node_modules` through `.github/actions/setup` and restores
compiled Rust dependencies from the Actions cache. The Rust cache key covers the
runner, the toolchain, the deployment target and `Cargo.lock`. Pull requests only
read that cache; a push to `main` or a manual run saves it once per key. Cargo
still compiles the application crate on every run. Before November 20, 2026 the
job ran `npm ci` and compiled every dependency twice on each run (374 s at the
median of 24 runs).

The library tests use synthetic data and temporary SQLite databases. The job
requires no signing keys or account credentials and publishes no artifacts.
Treat this as native compilation and unit-test evidence for the checked commit.
Apple signing, notarization, installed updater/Keychain behavior, and runtime
compatibility on the declared macOS 14 minimum retain their separate release
acceptance gates in `docs/DESKTOP_RELEASE.md`.

## Current parity baseline

`docs/DESKTOP_PARITY.md` records the current implementation baseline and its
evidence. `interaction-registry.json` remains the canonical interaction
inventory. Preserve current behavior rather than recreating an earlier v1:

| Capability | Existing contract | Desktop requirement |
|---|---|---|
| Timeline | `docs/UI_SPEC.md`, `docs/USER_FLOWS.md` | Today/future grouping, Needs decision retention, manual statuses, Notes, timing, correction, and completion feedback |
| Behaviors | `docs/PRODUCT_SPEC.md`, `docs/RECURRENCE_RULES.md` | Multiple schedules/time entries, exact/custom/preset ranges, recurrence, categories, edit/archive/restore, analytics, selected-day review |
| History and identity | `docs/DATA_MODEL.md` | Definition/configuration history, status events, timing sessions, configuration lineage, range-aware Occurrence identity, stale-write guards, and protected Occurrences |
| Portability | `docs/EXPORT_FORMATS.md` | All five formats, prompt tools, privacy defaults, BehaviorLog import/merge, destructive restore, and provenance |
| Settings | `docs/USER_FLOWS.md`, `docs/NOTIFICATION_SPEC.md` | Local timezone, optional onboarding, native notification permission/readiness, and scheduled-through coverage |

Definition-history and safely mapped time-session replay already exist in the
BehaviorLog import/restore contract. Configuration history remains export
context; imports construct only the current generating schedule graph and keep
historical Occurrences detached. Do not regress these distinctions.

## Workspace and shared core

Add only the scheduled workspaces:

```text
app/, components/, lib/   existing Next.js web app, retained at repository root
apps/marketing/          existing Astro marketing site
apps/desktop/            Tauri v2 + Vite + React
packages/core/           incrementally extracted portable domain code
packages/ui/             canonical tokens and framework-light primitives
```

Ticket 108 must prove native boundaries before Ticket 109 performs broad
extraction. Do not create packages solely to reserve names. Keep npm workspaces
and current web APIs; no app-root move, new task orchestrator, or unrelated
`packages/db`/`packages/config` extraction is required.

Move portable domain types, resolvers, and orchestration incrementally.
Resolvers remain pure and receive `now`; Temporal owns local dates and DST.
Compatibility exports and web adapters preserve existing callers while code
moves. Supabase Auth, RLS, caching, server routes, and provider delivery remain
web adapter responsibilities.

Define operation-specific `DataStore` methods for actual consumers. Behavior
create/update/archive/restore, status changes, import, and restore need atomic
operations with their existing preconditions. Avoid a generic CRUD interface.
Use one shared adapter contract suite against local Supabase and real SQLite.

The shared core cannot import Next.js, Supabase, Tauri, concrete adapters,
Node-only APIs, or browser globals. Ticket 109 adds a deterministic portability
check and keeps existing resolver checks aware of moved implementations.
Structural checks detect boundary drift; common fixtures and adapter tests
establish behavioral evidence.

Replace Node-only hashing with portable hashing that preserves exact existing
fingerprints. Isolate ZIP handling behind an archive adapter. Retain the
existing file-count, size, decompression, ratio, path, and preview-binding
safety limits from `docs/EXPORT_FORMATS.md`.

## Local persistence

Translate the **current** data model and all applicable migrations, not only
`20260607204951_create_database_schema.sql`. Include schedules, schedule slots,
timing, definition/configuration/status history, configuration lineage,
Occurrence freshness state, reminder records, import runs/mappings, imported
Notes/interventions, and export-relevant provenance.

Use text UUIDs and canonical temporal strings. Preserve explicit local dates
and UTC instants. Enable SQLite foreign-key enforcement and preserve owner,
range-aware uniqueness, append-only history, idempotency, stale-edit guards,
and Occurrence preservation rules. First-run seeding must not replace the
profile or recreate removed categories on every launch.

The local database lives in the application data directory. Git-tracked
SQLite migrations must support existing databases, rollback on failure, and
recovery evidence before release. Supabase migrations and generated web types
remain independent; desktop work does not authorize hosted schema changes.

Use a thin native transaction boundary when required. Do not assume separate
SQL-plugin calls share a connection or transaction. Business decisions stay in
TypeScript; native code may execute validated operations atomically, manage
files, schedule notifications, and handle lifecycle events.

The implemented local-only release retains this synchronization scaffold:

- tombstones for syncable deletions;
- a mutation outbox committed in the same transaction as the domain mutation;
- persisted cursors and stable local identity;
- a no-op `SyncEngine` with no network delivery.

The scaffold must preserve current deletion, history, and uniqueness semantics.
Tickets 116–122 activate it through a typed snapshot, saved common baseline,
three-way merge, authenticated hosted apply, and conflict review. The old
blanket last-writer-wins proposal does not override current concurrency
protections.

## Planned account mode

Account-free local mode remains complete. Optional account mode signs in to the
person's Cadence account by any method the hosted app has on (Ticket 336, below)
and synchronizes web plus multiple desktop
working copies while each app runs with connectivity. It adds no closed-app
background helper.

First link detects recognized local data and requires Import local data into
the account or Ignore local data and use account data. Both paths reuse the
portability snapshot, fingerprint, preview, conflict-action, and atomic-plan
architecture. Ignore creates a protected local backup before replacement.

Ticket 119 recognizes local data from the typed portability snapshot. It ignores
only the untouched seeded profile and exact default-category set. A description
on a seeded Category counts as local data. Its native
protected-backup command creates, validates, and returns the exact owner-only
backup path without a save dialog. The account choice UI exposes import, ignore,
and cancel separately. Desktop reads complete RLS-scoped hosted rows through the
signed-in Supabase client, imports through `public.apply_behaviorlog_import`,
hydrates through the shared BehaviorLog restore plan and one local atomic apply,
then saves the common baseline. It uses deterministic attempt, preview, apply,
and planned row IDs so an incomplete two-commit attempt can retry safely. It
routes an irreconcilable preview to Ticket 121 without writing either copy.

The live database stays in the app-managed Application Support location.
Settings shows the exact path and offers Reveal in Finder, Back Up, and Restore.
Raw database Restore is local-mode only. Disconnect offers Keep a local copy,
with its exact path, or Remove account data from this Mac.

Ticket 117 implements those local database controls through fixed native
commands. No command accepts a live database path. Backup uses a consistent
online SQLite snapshot and atomic destination replacement. Restore requires the
typed confirmation, validates exact schema compatibility, creates a protected
pre-restore snapshot, replaces the managed database atomically, and reopens it.
Ticket 121 must connect the native local-mode gate to account disconnect state.

Ticket 118 implements the local authentication boundary. Settings starts
Google PKCE in the system browser, and the installed app registers
`cadence://auth/callback`. Native code installs its callback handler before the
Tauri window starts. Tauri's official deep-link plugin delivers cold-launch
and running-app callbacks for only the `cadence` scheme. Native code opens only
HTTPS URLs and exposes fixed Keychain slots. The client validates origin, state, and age,
consumes state before code exchange, and rejects denial, cancellation, replay,
and malformed callbacks. SQLite stores only the stable-local-profile to hosted
user mapping, email, and authentication time. A successful session changes no
product row and remains Ticket 119 input. The hosted redirect allowlist and
installed-app round trip remain acceptance gates. The exact hosted entry is now
verified. The configured ad hoc bundle builds and verifies its signature, but
macOS rejects Data Protection Keychain writes without a valid signed access
group. Apple-signed production builds use the Data Protection Keychain path.
Ad hoc public previews use the existing login-Keychain path and must contain its
compiled release-verification marker. Preview.15 completed the installed Google
round trip through that preview-only path. See
`docs/qa/2026-08-31-desktop-authentication.md`.

### Sign-in methods (Ticket 336)

Ticket 336 (D31.2) offers the web's methods in Settings › Account. The contract
lives in `lib/auth/desktop-sign-in.ts`, imported by both sides.

1. **Which methods.** The Mac reads `GET /api/auth/sign-in-methods` on the hosted
   origin (`VITE_CALENDAR_BROKER_ORIGIN`, the same origin as Calendar, Daily Brief
   and Travel) each time the panel can offer sign-in. The route returns the methods
   of `enabledSignInMethods` (`lib/auth/sign-in-methods.ts`), so each flag that is
   off in production hides that method on the Mac with no Mac release. Labels and
   order match the web login page. The code length comes with the list; a length
   this build cannot accept hides email. Without the origin, or when the list cannot
   be read, the Mac offers Google alone, which has no flag.
2. **Google and Apple.** The system browser and the PKCE callback above. The saved
   flow records the method. After Apple, the Mac sends Apple's refresh token once to
   `POST /api/auth/apple-sign-in-token` with the user's JWT; the server seals it for
   revocation on account deletion (Ticket 333, L-025). A failure never blocks sign-in.
   The Keychain copy of every session leaves out `provider_token` and
   `provider_refresh_token`.
3. **Email.** The person types the address in the panel. The Mac saves the flow
   (state, time, method, address) in the `pending-state` Keychain item and opens
   `/login/email/mac` in the system browser, with the state and address in the URL
   fragment, which no server or log receives. The page removes the fragment from the address
bar at once; the browser's own history may still keep the first URL, on the person's own
browser. That page passes Turnstile, when the
   hosted project has it on, and posts to `POST /auth/email/mac`, which calls Supabase
   Auth's code request with the Turnstile token. Without Turnstile the page sends at
   once. The person types the 6-digit code in the panel, and the Mac verifies it with
   its own Supabase client (`verifyOtp`); the session goes to the Keychain like a
   PKCE session. A wrong code keeps the request so a typo can be fixed; Supabase Auth
   limits verify attempts. A code request older than one hour, a used request and a
   restart past that hour need a new code. The request survives a restart within the
   hour. The page's Return to Cadence link (`cadence://auth/callback?state=…&email_code=sent`)
   only brings the app forward. Any other callback during an email request is stray:
   the request stays and the panel shows a notice.
4. **Guard.** Every method finishes through one step: a session for a different
   hosted user than the linked profile is removed and refused, and local data,
   baseline and outbox stay unchanged.
5. **Adding Google from Calendar settings (Ticket 417, D42).** For a linked Apple-only
   or email-only account, `GET /api/google-calendar/connection` continues returning
   `googleSignIn: "add_on_web"` for bearer callers so published `0.1.21` Macs remain safe
   and never attempt Calendar OAuth without a Google identity. Mac builds from Ticket 417
   onward supply `beginAddGoogleSignIn` on the Calendar coordinator, rendering the same
   Connect button and hint as web. Clicking Connect checks the 15-minute recent-sign-in
   bound (`AUTH-01`) and one-Google-identity limit: if the last sign-in is older than
   15 minutes, the Mac clears only the local auth session (keeping SQLite, local account
   metadata, and sync baseline intact) and opens `#account` so the person can sign in
   again to the same account without disconnecting. With a fresh sign-in, it runs
   `supabase.auth.linkIdentity` for Google via PKCE to `cadence://auth/callback?state=…`. On return, `DesktopAuth`
   exchanges the code, verifies the linked user ID matches, refreshes the panel with the
   web-parity prompt (`calendarAfterGoogleSignIn`), and lets the next click start standard
   Google Calendar consent.

Why the browser for the email code request: CAPTCHA in Supabase Auth applies to every
client of the project, so the request must carry a Turnstile token. The token can only
come from a browser challenge on a hostname the widget allows. A Cadence route alone
cannot produce one, and bypassing CAPTCHA on the server would need the service role and
would leave the route without bot protection. A widget in the app's webview would need
Cloudflare's script and frame in the app's content security policy, and Turnstile on the
`tauri://localhost` origin is not verified. Cadence's own page in the system browser uses
the widget and hostnames the web already uses, keeps every secret on the server, and
matches Google and Apple, which also use the browser.

The hosted Auth redirect allowlist requires the narrow dynamic-query entry
`cadence://auth/callback?state=*`. The base `cadence://auth/callback` remains
the registered native callback and should stay allow-listed only if native
registration or provider denial proves it necessary. Do not use the broad
`cadence://auth/callback*` pattern. Cadence requires state, authorization code,
and provider errors in the callback query.

Use system-browser PKCE, Keychain session storage, the user's JWT, and hosted
RLS. Never put authentication secrets in SQLite, frontend storage, logs,
exports, or backups. Hosted apply uses ordinary-user, bounded,
`SECURITY INVOKER` contracts where one atomic multi-table commit is required.
Local domain writes, tombstones, and outbox entries remain one SQLite
transaction. A successful network write never weakens either boundary.

The desktop validates each hosted snapshot against its native row models after
fingerprint verification and before planning or writing either copy. This shared
read path covers normal sync, reviewed sync, and first link. Unknown row fields
show Update required to synchronize; malformed known fields remain validation
failures. Native apply retains its own validation. A compatible schema change
still requires installed-desktop acceptance alongside the hosted rollout.

### Synchronized and device-local data

The synchronized account snapshot contains the current typed contracts for:

- profile timezone and account-owned categories;
- Behaviors, schedules, schedule time entries, definition history, and
  configuration history;
- Occurrences, status history, Notes, and time sessions;
- import runs, provenance mappings, passive imported Notes, passive imported
  interventions/observations, and their retained configuration context;
- browser and email reminder preferences; and
- hosted browser/email reminder-delivery history.

The snapshot excludes authentication tokens, PKCE state, Keychain records,
browser push subscriptions and endpoints, native notification requests,
native reminder coverage and delivery evidence, OS permission state, local
file paths and backups, updater state, local preview ledgers, UI preferences,
and device health or capability data. Desktop email delivery remains inactive.
Synchronized reminder preferences may produce native intent only through the
existing desktop reminder planner; hosted delivery history never proves native
delivery or user receipt.

The hosted account owns hosted row ownership through its authenticated user ID.
The stable local profile owns the SQLite working copy. Account-link metadata
maps those identities without rewriting historical IDs or storing a token.
First-link classification, choice, backup, hydration, and baseline creation
belong to Ticket 119. Ticket 117 owns database path and backup controls;
Ticket 118 owns authentication; Ticket 121 owns conflict review and disconnect.

### Snapshot and merge boundary

Each side is read as one internally consistent typed snapshot. A snapshot fails
closed when any collection exceeds 100,000 rows, its canonical UTF-8 JSON
exceeds 64 MiB, or the complete read, validation, fingerprint, and planning
attempt exceeds 30 seconds. No truncated snapshot may synchronize. Ticket 120
must measure these limits with representative and ceiling fixtures before
release. It canonicalizes top-level UTC instant columns to PostgreSQL microsecond precision
with half-even rounding. Snapshot entities and nested object keys use Unicode code-point
order, matching PostgreSQL `COLLATE "C"` UTF-8 byte order. Semantic comparison and fingerprints include
`scheduled_for` plus every `*_at` column except top-level `updated_at`. Local
dates, local times, and nested JSON provenance remain byte-for-byte domain values. Top-level `updated_at` remains in
snapshots and compare-and-set guards, but equality and fingerprints exclude it
because hosted triggers replace it with server time. Exceeding a limit leaves both
copies and the saved baseline unchanged,
reports an actionable error, and records no successful synchronization state.
A hosted change journal requires a later measured ticket; it is not a fallback
inside Tickets 116–122.

The pure synchronization planner compares local, hosted, and saved common
baseline snapshots. It returns a deterministic typed plan, conflicts, and
canonical input fingerprints. It auto-merges independent changes and valid
append-only history. It never silently uses last-writer-wins. One unresolved
conflict rejects the whole accepted plan; Ticket 121 owns the user's resolution
and stale-decision checks. Network, Supabase, SQLite, Keychain, clocks, retry
scheduling, and UI stay outside the planner.

The native SQLite apply orders parent rows before children. It also orders
status-event revisions by `revises_event_id` and import runs by
`accepted_preview_run_id`; UUID order is not a dependency order. Cycles fail
before any write.

Ticket 121 implements that review in Settings and keeps a persistent shell cue
while the whole plan is paused. A reviewed plan must match the saved baseline,
local, and hosted fingerprints captured for the review. Mutable-row conflicts
offer the account or Mac value. Keep both remains unavailable because no current
synchronized conflict can duplicate its complete identity graph safely.
Ordinary and reviewed reminder writes retain an existing `processing_started_at`
when the chosen row has no claim. A conflict choice cannot clear that operational
marker; both database guards forbid it. This preserves the selected status.
For a Pending baseline, a local Cancelled reminder and hosted Sent reminder
reconcile automatically when the delivery identity, schedule, provenance, and
all non-delivery-state fields match across all three copies. The hosted record
must contain a valid send timestamp; any existing local or baseline processing
claim must match the hosted claim. Preserve the complete hosted delivery record
and merge local occurrence decisions independently. This applies to browser push
and email logs, not native notification evidence. It introduces no
latest-write-wins rule. Other reminder conflicts and conflicting user edits
retain the existing whole-plan review gate.
Append-only ID collisions and incompatible new branches fail before user review.
Matching initial manual marks may converge after an Unresolved baseline when
all new events are roots with the same resolved status, provenance, and Behavior.
Both occurrence copies must match outside status timestamps, and each copy's
timestamps must match its own event evidence. Retain every event unchanged;
use existing latest-event ordering only to select display timestamps for the
agreed status. Corrections and divergent descendants cannot use this exception.
After convergence, the shared baseline contains every accepted event, so a later
one-sided correction does not reopen the original duplicate marks.

Connector completion (Ticket 319, D28) adds one more convergence. After an
Unresolved baseline, a connector root mark on one side (`system_rule_declared`,
`derived`, `high`, `reason_code` `connector:<source>`, Completed) and the user's root
mark on the other (`explicit_user_mark`, `manual_tap` or `manual_text`, `high`)
converge. Both events are retained unchanged, and each occurrence copy must match its
own event. With the same status, existing latest-event ordering selects display
timestamps. With different statuses, the user's mark wins. This is a provenance rule,
not timestamp arbitration: a connector only fills an Unresolved Occurrence, and the
user's decision is final (D28.1). Two connector marks for one Occurrence still fail.
After that convergence the hosted account holds both root events (Ticket 341). A copy
that later reads the account, at first link, re-link, Import or a later sync, accepts
exactly that hosted pair when it adds no root event of its own for the Occurrence; the
hosted occurrence row already shows the user's mark. Two manual roots with different
statuses, two connector roots and a third root still fail.
Published 0.1.9 lacks this rule, so a Mac build with it ships before
`CADENCE_CONNECTOR_COMPLETION` turns on (Ticket 323). During the
first automatic hydration of an untouched local profile only, the planner may
preserve a hosted same-status branch when every local event in that branch is
already one of the hosted events. Divergent statuses and other cross-copy branches
still fail. A one-sided deletion of protected history is repaired from the
retained copy.

Disconnect clears Keychain secrets before native link-state mutation. Keep a
local copy preserves product rows and returns the exact live path. Remove account
data creates and validates a protected backup, replaces the linked working copy
with a fresh local profile, and returns both exact paths. Native restore derives
account mode from SQLite and rejects linked mode before opening its file picker.

Every synchronization attempt has a stable idempotency key derived from the
account link, baseline fingerprint, and accepted input fingerprints. Repeating
an attempt returns the same committed result or safely replans after a changed
input. Hosted commit and local apply may not share a transaction, so services
retry the incomplete side and advance the baseline, cursor, and outbox
acknowledgements only after both commits succeed. Failures use bounded backoff
with jitter while the app runs; launch, resume, connectivity recovery, relevant
mutation, and **Sync now** may retry. Offline writes remain available.
Before combining independently created day notes for the same date, the Mac
saves both source rows, the planned result, and the apply key in SQLite.
If the merge changes day-note shortcut state, the checkpoint also keeps its
original local value and its committed value.
On retry, including after a restart, the Mac checks the hosted receipt against
the saved result. A confirmed merge supplies the baseline for later note edits.
Both devices can still edit the note, and conflicting edits go to review.
Idle desktop sessions do not poll full snapshots.
Native resume owns foreground synchronization; successful synchronization refreshes
the displayed local copy directly. Tokens refresh on the next account request.
No retry may duplicate histories, resurrect tombstones, discard newer changes, or apply
an unreviewed conflict decision.

## UI and cross-platform cascade

Keep the current sparse design and four-screen structure: Timeline, Behaviors,
Export & Import, and Settings. Desktop uses callbacks and client services
instead of Server Actions. Product components must not own domain rules or
database/native calls.

Extract canonical tokens into `packages/ui` incrementally. Keep runtime-specific
shells and product components. Bundle fonts, images, and completion audio for
offline use, subject to redistribution-rights verification before release.
Use BehaviorLog import for web-to-desktop transfer; do not add a Full JSON
importer.

Extend `design-system.surfaces.json` with desktop implementations and native
bench evidence. Keep product usage counts separate from bench previews.
Extend the existing interaction registry with platform applicability,
implementation status, and evidence. Reuse interaction IDs when the intent
does not change. Do not create a second interaction or decision registry.

Each new or materially changed product/design ticket must address web, desktop,
marketing, and future mobile. Each entry must link implementation, identify a
follow-up ticket, or explain why it is not applicable. Marketing consumes
approved product claims; it does not duplicate application UI. Mobile stays
deferred even when it benefits from portable contracts.

Existing checks must reject missing references. The desktop release check must
reject incomplete applicable interaction parity. Neither check alone proves
semantic or visual parity; fixture, adapter, and WKWebView evidence remains
required.

Candidate-building prerequisites must be separate from final release readiness.
A planned updater interaction may require candidate artifacts for its acceptance
test. It must not block their creation or be falsely promoted to implemented.
Keep the existing production release checks strict. Preview candidates retain
applicable signature, archive/content, and data-protection checks.

## Native reminders

Preserve hosted browser/email reminder semantics. Desktop schedules local
notifications through a thin macOS adapter. The standard Tauri desktop
notification implementation does not provide scheduled delivery; see its
[implementation](https://raw.githubusercontent.com/tauri-apps/plugins-workspace/v2/plugins/notification/src/desktop.rs).

Target the next 30 days, scheduling the nearest eligible reminders first.
The owner accepted a clearly displayed OS-limited horizon on 2026-08-30;
30 days is a target, not guaranteed coverage. Verify retained pending requests
through OS readback and derive coverage from the contiguous intended sequence.
The first missing request ends verified coverage; a later retained request
cannot extend it. Show the actual scheduled-through date/time and clearly
disclose shorter coverage or unavailable verification. Successful scheduling
callbacks alone do not prove coverage. Do not hardcode a universal request cap.

Reconcile on launch, resume, local day change, and relevant mutations. Persist
native request identifiers and map activation back to the intended Timeline
Occurrence. Cancellation and replacement must remain idempotent after
resolution, edits, archival, repeated reconciliation, and restart.

Native delivery uses BehaviorLog's existing extension mechanism. Do not fork
the upstream schema or change the hosted delivery channels. Do not imply that
OS acceptance proves the user received or read a notification.

The desktop adapter allows up to 850 ms for each pending/delivered readback
phase to settle. One stable incomplete readback may trigger nearest-request
repair. It counts occupied desired identifiers separately from exact content
matches and preserves matching nearest requests. Unstable readback remains
limited; it never establishes a universal OS capacity. Archival, resolution,
and deletion also cancel and verify delivered-only Notification Center entries.
Already delivered entries for unresolved active Occurrences remain available.

Verify permission denial, scheduled delivery, cancellation, replacement,
activation, sleep/resume, fully quit delivery, and OS scheduling limits on
macOS. A shorter OS-limited horizon is acceptable only when coverage is verified
and clearly displayed. Unverified or overstated coverage still fails the gate.
Do not silently truncate coverage or add a background helper.

The initial native probe found that macOS 26.5.2 retained 100 of 128 requests
and evicted 28 without scheduling callback errors. This is observed evidence,
not a universal 100-request limit. The owner's 2026-08-30 horizon decision
replaces the guaranteed 30-day requirement. It does not complete Ticket 108 or
waive native activation proof before broad refactoring. See
[native evidence](qa/2026-08-30-desktop-native-boundary.md).

### Leave reminders (Ticket 280)

Leave reminders are a separate kind (decisions D3 and D15; `docs/NOTIFICATION_SPEC.md`,
"Mac: native notifications"). They use the same thin macOS adapter with their own
identifiers, `cadence.leave.<trip digest>` and `cadence.leave.<trip digest>.update`.
The Rust command and `native/notifications.m` accept exactly 64 lowercase hex digits,
optionally followed by `.update`. Behavior reminder reconciliation and coverage only
read `cadence.local.<UUID>` identifiers, so leave reminders never change coverage.

- Planner: `packages/core/src/services/mac-leave-reminder-plan.ts`, pure, with `now`
  injected. It reads the Timeline's departure model (Ticket 265), so it uses the last
  estimate and never makes a route call. The digest is SHA-256 of the destination's
  commitment ref and start, so a moved event is a new trip.
- Service: `apps/desktop/src/local-leave-reminder.service.ts` runs one reconcile at a
  time. `use-leave-reminders.ts` triggers it on launch once the saved session is read,
  on account change, on resume and wake, on a new estimate, trip or local day, and after
  the Settings switch saves. There is no background helper.
- Enabled only on a linked Mac with Travel estimates on (SQLite travel settings) and the
  hosted switch on (Ticket 279's `GET /api/travel/leave-reminders`). Offline, the last
  value read is used. Off, sign-out or another account removes every pending and
  delivered leave reminder.
- Device memory lives in WKWebView `localStorage` under `cadence.leave-reminders.v1`:
  account ID, the last switch value, and per trip the digest, local date, fire time and
  the leave time it named, plus the one update. No title, place, position or duration.
  Nothing goes to SQLite, synchronization or the server. A record is kept only after
  macOS reads the request back, so a rejected request is planned again.
- A reminder whose fire time has passed counts as sent. After that, one update fires at
  once if a later estimate moves the leave time 10 minutes or more earlier and it is
  still ahead. A reminder whose time has passed when the Mac first knows the trip fires
  10 seconds later, while the leave time is ahead.
- Activation opens Timeline and the event's drawer once today's Calendar read has the
  event at the same start; a Behavior destination opens its Occurrence like a Behavior
  reminder.

Installed acceptance (scheduled delivery with Cadence quit, update, activation) waits
for a dev-signed build; a release waits for the owner.

## Implementation sequence

| Phase | Ticket | Completion requirement |
|---|---|---|
| Activate | 107 | Owning docs, current parity baseline, and cross-platform contract are recorded; unrelated changes survive |
| Native proof | 108 | Persistent SQLite writes, atomic rollback, scheduling/cancellation, activation, and restart evidence pass before broad refactoring |
| Shared foundations | 109 | Portable core/tokens move incrementally with preserved web APIs, fingerprints, and green checks |
| Local persistence | 110 | Current schema, stable seed, atomic operations/outbox, and both adapter contracts pass |
| Tracking parity | 111 | Four screens and all current tracking/portability interactions pass offline and WKWebView QA |
| Native reminders | 112 | Nearest-first reconciliation, verified OS-limited coverage, visible horizon, and lifecycle evidence pass |
| Preview and updater acceptance | 113 | Authorized ad hoc preview, public feed, failure paths, explicit update/restart, and data preservation pass |
| Apple-trusted distribution | 115 | In progress; requires Developer ID, notarization, stapled artifacts, quarantined-DMG Gatekeeper, and acceptance on the current Apple Silicon host |
| Account-sync contract | 116 | Product, data, security, offline, and merge boundaries agree before runtime work |
| Local database controls | 117 | Exact path, Finder reveal, consistent backup, and protected local-only restore pass native QA |
| Desktop authentication | 118 | System-browser PKCE, deep link, Keychain storage, and one-account session pass |
| First account link | 119 | Recognized local data takes the explicit protected import-or-ignore path |
| Two-way synchronization | 120 | Typed three-way merge, outbox/cursor activation, RLS-safe atomic apply, and offline retry pass |
| Conflict review and disconnect | 121 | Conflict cue/review and both path-disclosed disconnect outcomes pass |
| Migration and release acceptance | 122 | Real-updater schema migration and web-plus-two-desktop matrix pass before claims |

## Completed unnotarized preview milestone

The 2026-08-31 owner decision authorized Ticket 113. The completed milestone
preserved Cadence, `app.cadence.desktop`, and existing local data. It produced
Apple Silicon artifacts with ad hoc signing and no Apple credentials or
notarization. It added no backend, CI infrastructure, background helper, cloud
login, or live sync.

The completed milestone uses the existing `emixd12/habit-tracking-app`
repository, clearly labeled preview files, and a dedicated HTTPS preview feed.
It does not depend on the latest-release pointer. Repository credentials remain
outside the app and feed. The owner approved the concrete published packet.

Ticket 113 checked existing updater keys before generating one persistent pair.
The password-protected private key remains outside the repository with owner-
only access. Exact key paths, password-manager backup steps, secure password
retention, and the public fingerprint are documented without secrets. Updater
integrity signing does not replace Apple signing.

Testing on the current laptop used a protected database backup. Two preview
versions passed real HTTPS update, downloaded DMG launch, explicit install and
restart, invalid-signature/tamper rejection, unavailable-download recovery,
preserved local identity/history, and reminder reconciliation. Both versions
use schema 6, so shipped-migration testing is not applicable to Ticket 113.
Existing native rollback tests remain current evidence. The first future schema-
changing desktop update must upgrade an older installed version through the real
updater with a protected database backup.

Document expected macOS security warnings and use Apple's per-app approval
workflow where needed. Do not disable Gatekeeper globally or remove quarantine
to claim an installation passed. The exact six asset hashes in
[`the asset record`](qa/2026-08-30-desktop-asset-provenance.md) now carry the
owner's Cadence bundling authorization. Preserve third-party notices, MIT asset
exclusions, and reserved trademark rights; no broader relicensing is authorized.

## Verification and release

Run agent, interaction, resolver, design-system, lint, typecheck, test, web-build,
and marketing checks throughout the track. Add native build/test and core
portability checks when their implementations exist. Record unavailable checks
explicitly; do not claim native runtime proof from browser simulation.

Required evidence includes:

- shared adapter contracts against local Supabase and real SQLite;
- midnight/DST, monthly fallback, overlapping schedules, stale edits, timing
  restart, and protected Occurrence preservation;
- import/restore rollback, stale-preview rejection, archive limits,
  sensitive-data defaults, and BehaviorLog round trips;
- offline launch, restart persistence, keyboard access, responsive layouts,
  and actual WKWebView rendering;
- native notification permissions, cancellation, activation, sleep/resume,
  fully quit delivery, contiguous OS-readback coverage, and visible shorter horizons;
- Ticket 113 updater signatures, local-data-preserving upgrades, and bundled-
  asset redistribution rights;
- Ticket 115 Developer ID signing, notarization, stapled app/DMG validation,
  quarantined notarized-DMG Gatekeeper acceptance, and candidate acceptance
  on the current Apple Silicon host with its exact macOS version recorded.

Ticket 115 owns acceptance of the Developer ID signed and notarized `.app` and `.dmg`
artifacts. Tauri requires [signed updater artifacts](https://v2.tauri.app/plugin/updater/).
Local commands, signing requirements, and installed-upgrade evidence live in
[`DESKTOP_RELEASE.md`](DESKTOP_RELEASE.md). Installed testing between releases uses
Developer ID signed, unnotarized
[dev-signed builds](DESKTOP_RELEASE.md#dev-signed-builds).

Apple membership is available as of September 27, 2026. The Developer ID identity
and matching provisioning profile are installed. Apple accepted the notarization
credentials. Apple accepted the `0.1.1-rc.1` app and DMG. Both staples, Gatekeeper, and strict
artifact verification pass; installed acceptance remains open.
The current host runs macOS 27.0 on Apple Silicon. macOS 14 runtime acceptance
is deferred and does not block Ticket 115. Do not claim support for macOS 14
or another untested macOS version from the compiled minimum.
Ticket 115 is now in progress under the owner-authorized
[September 27 plan](plans/2026-09-27-apple-developer-unblocked-work.md).
Public production publication remains an explicit owner-authorized action.

## Completion place labels (Ticket 216)

Place markers, labels, the opt-in and suggestion dismissals synchronize as
`place_label_settings`, `place_marker`, `completion_place_label` and
`where_suggestion_dismissal` entities. Their conflicts resolve without review: a
deletion wins, otherwise the later record wins. "I'm here" and completion labels
use the existing `foreground_location` command; a completion read passes
`requestPermission = false`, so it never shows the macOS prompt. Local-only desktop
keeps the rows in SQLite until an account is linked; first link treats them as
private data like Home and Where.

## Generated Occurrences of a removed schedule slot

A Mac that has not synchronized for a while generates Occurrences at launch from the
schedule it holds. When the account has removed that schedule slot since the saved
baseline, the three-way merge drops the slot and would leave those Occurrences without a
parent. The merge drops such an Occurrence when it is new since the baseline, scheduled,
Unresolved, has no Note and no row in any copy points to it
(`withoutGeneratedOccurrencesOfRemovedSchedules` in
`packages/core/src/resolvers/account-sync.resolver.ts`). The Mac deletes its copy and
generation makes the current schedule's rows. Any other row that lost a parent still
stops synchronization with the "references missing" error. Before this rule, the first
sync after such a gap failed with that error on every attempt (found on the owner's Mac,
November 28, 2026).

## Note shortcuts (Tickets 126–128)

The local deterministic fallback uses current owned SQLite Occurrence Notes and
shared pure matching. Accepted shortcuts, suppression keys, settings, and reuse
exclusions persist through restart and protected backup/restore. They synchronize
as `note_shortcut_state` entities with the existing conflict review and atomic apply.
Unknown entity kinds make old clients fail safely and require an update.
Since Ticket 305 the local Note action runs matching after each save, and desktop
Settings shows no Note shortcuts control.

Account linking never enables cloud analysis. Provider consent is device-specific
and separate from synchronized feature preferences. Account-free and offline
desktop sends no Notes to a provider. Ticket 128 must validate current linked
identity, connectivity, consent revocation, and hosted source revisions before
any model proposal can persist. Native runtime and upgrade acceptance remain
required evidence; browser mocks cannot substitute for those checks.

## Repair and automatic-update implementation (Tickets 129–131)

Tickets 129 and 130 form the first repair release. Ticket 131 follows separately.
The repair bounds native reminder receipts, coalesces refreshes to one running and
one pending reconciliation, and preserves delivery evidence until SQLite commit.
Migration 0014 performs guarded recovery before local tracking opens. The sync
planner and SQLite/Postgres apply boundaries reject incomplete dependency graphs.

Ticket 131 starts the existing signed updater independently of Settings. Checks
persist their last attempt and run at startup or after 24 hours; resume and online
events run overdue checks. Manual checks bypass the interval. Automatic download
defaults on. One session controller retains a candidate across screen navigation.
Download, installation, and restart remain distinct states and actions. A nonmodal
notice offers inline review or a 24-hour version-specific snooze.

Restart refuses pending writes, account operations, synchronization, or unsaved
drafts. Explicit discard clears tracked drafts only when writes are idle. The
native restart command holds the existing LocalStore mutex through restart.
The response producer is `cadence_private.apply_account_sync_plan(jsonb)`.
Desktop recognizes SQLSTATE `22023` only with either exact message:

- `Update Cadence before synchronizing category changes.`
- `Update Cadence before synchronizing Behavior changes.`

The guards originate in migrations `20260905035835` and `20260906010951`.
These responses produce update-required synchronization state. Other errors retain
their existing classification. Local tracking remains available.

Installed recovery, signed repair upgrade, account convergence, and automatic
update acceptance remain release gates. Automated tests do not establish these.

## Calendar context integration (Tickets 133–137)

The shared `components/timeline/DayProgressTimeline.tsx` renders the production
forward timeline. Existing desktop callbacks retain status, Note, timing, and
notification activation behavior. Pure core resolvers own geometry and estimates.

`VITE_CALENDAR_BROKER_ORIGIN` selects the HTTPS Cadence connector shared by Calendar,
Daily Brief, and Travel. It remains optional for preview and local builds.
Production `check` and `build` require it. `build` verifies its presence in fresh frontend output.
Use `https://app.cadence-me.com` for the current production service.
The production and development CSP allow that exact origin and retain
`https://cadence-blush-three.vercel.app` for installed compatibility.
Production preflight rejects origins without an exact reviewed `connect-src` entry.
Changing the broker requires a matching reviewed CSP change; do not widen this
allowance to arbitrary HTTPS hosts. Frontend presence does not prove installed acceptance.
Desktop authenticates using the existing Supabase session in Keychain. A separate
short-lived `pending-calendar-state` Keychain entry correlates consent callbacks.
Google credentials remain on the server. The separate disposable event cache is
described in `docs/DESKTOP_DATA_MODEL.md`. Local account-free tracking remains usable.
Live native consent, source links, offline cache, minimization, and prior-version
upgrade acceptance remain required under `docs/qa/day-progress-release.md`.

## ChatGPT connection (Ticket 297)

Decision D27 (`docs/DECISIONS.md`, 2026-11-07) lets a signed-in Mac run the Daily Brief
model call on the user's ChatGPT plan. Ticket 297 adds only the connection; it has no UI.
Ticket 299 adds the Settings card and the Daily Brief wiring.

- `apps/desktop/src-tauri/src/chatgpt/` owns sign-in, the token endpoint, refresh,
  revocation and the model catalog. The client follows OpenAI's public docs and the
  Ticket 295 spike (`scripts/chatgpt-plan-spike.ts`). It uses no DevKit code.
- Sign-in reads OpenID discovery from `https://auth.openai.com`. It accepts only
  endpoints on that origin and requires a revocation endpoint. It opens the authorize
  URL in the system browser with PKCE S256, `state`, `nonce`, `resource`, the host ID and
  the documented scopes. The first sign-in sends `client_id=dynamic_agent_client` and
  `agent_name_hint=Cadence`. Later sign-ins reuse the issued `oaiapp_` client ID.
- A one-shot listener binds `127.0.0.1` on an OS-chosen port and serves only
  `GET /auth/callback`. It checks `state`, stops after 5 minutes or on cancel, and
  closes after one callback. Incomplete requests cannot extend the deadline or block
  cancellation. Other paths get 404. The callback page reflects nothing.
- Rust exchanges the code and validates the RS256 ID token against the JWKS: issuer,
  audience (the issued client ID), authorized party when present, issued-at, nonce and
  expiry. Plan usage requires the granted scope `chatgpt.tokens.use.direct`. Cadence
  revokes a grant it cannot verify or persist to Keychain.
- Refresh is single-flight. One async lock covers read, refresh and save, so concurrent
  callers share one refresh. Each rotated refresh token is saved before the new access
  token is used. A rejected refresh drops the tokens and sets needs reconnect.
- Disconnect revokes the refresh token at OpenAI, with up to three attempts for network
  errors and 5xx. Then it clears local tokens, even when revocation failed, and reports
  the outcome.
- Connection states: disconnected, connected without plan usage, connected with plan
  usage, and needs reconnect.
- Rust reads the catalog, `GET https://api.openai.com/v1/models`. The webview receives
  `slug` and `visibility` rows only. Model selection is not part of this ticket.
- Commands: `chatgpt_status`, `chatgpt_connect`, `chatgpt_cancel_connect`,
  `chatgpt_disconnect`, `chatgpt_models` and (Ticket 299) `chatgpt_access_token`. The
  TypeScript client is `apps/desktop/src/chatgpt/connection.ts`. App commands need no
  capability entry in this build, like the existing `auth_*` commands.
- Ticket 299: `chatgpt_access_token` returns `{ accessToken }` only, refreshed in Rust when
  it is near expiry, and nothing for a session without plan usage. The session lock covers
  the scope check, including scopes returned by refresh. The webview keeps it in
  memory for one Daily Brief model call and never stores or logs it. The CSP `connect-src`
  adds exactly `https://api.openai.com` for that call; `auth.openai.com` stays Rust-only.
- Ticket 299 switch (owner decision, November 12, 2026): the "Use your ChatGPT plan" card
  and the plan path of the Daily Brief exist only in a build with
  `VITE_CADENCE_CHATGPT_PLAN=1` (`apps/desktop/src/chatgpt/plan-switch.ts`). Vite inlines
  the value, so a default build ships the feature dormant. Signed release and preview
  builds explicitly pin an empty value, overriding activation in Vite env files. For a dev build, run
  `VITE_CADENCE_CHATGPT_PLAN=1 npm run desktop:dev` (or set it for the dev-signed build);
  the hosted deployment also needs `CADENCE_DAILY_BRIEF_DEVICE_MODEL`, which stays unset in
  production.
- Ticket 363 switch (D33): the alongside setting (form field, Timeline label and row
  question, the brief's alongside question and alongside in exports) exists only in a
  build with `VITE_CADENCE_ALONGSIDE=1` (`apps/desktop/src/alongside.ts`). Release and
  preview builds pin an empty value and the signing check refuses a set one, so published
  builds stay dark until the owner turns the feature on (Ticket 365). On a linked Mac the
  hosted `GET /api/behaviors/alongside` also decides: `enabled: false` (production with
  `CADENCE_ALONGSIDE` off) hides every alongside surface for that account, and export,
  BehaviorLog import and restore then leave the answer out as with the switch off. The
  Mac reads the guesses after the account changes and after each completed
  synchronization, otherwise at most once a minute. The column itself syncs in every
  build (contract 10). For installed acceptance, set the switch for
  the dev-signed build and use a hosted deployment with `CADENCE_ALONGSIDE=on`.
- Ticket 299 flow, with the switch on, ChatGPT connected with plan usage and Settings
  reporting `deviceModelAvailable`: `POST /api/advisor/brief/device/prepare`, the plan
  model call (`chooseChatGPTPlanModel`, `generateChatGPTPlanDailyBrief`), then
  `/complete`. A failure after prepare calls the pending-only `/release`, including a
  completion transport failure. Native reads and the model phase have deadlines, and
  connection changes cancel the attempt. No
  fallback to Cadence's key (D27). Not connected, or connected without plan usage, keeps
  the hosted `POST /api/advisor/brief`. Disconnecting the Cadence account or cancelling
  its initial link first runs `chatgpt_disconnect`. Failed remote revocation does not
  block account teardown once local tokens are cleared; a Keychain cleanup error does.
- HTTPS uses `reqwest` with `rustls` and `ring`, the build `tauri-plugin-updater`
  already ships. Responses stop at 2 MiB while streaming, including responses with no
  Content-Length. Ticket 297 initially reused versions already present in `Cargo.lock`.
- Tokens stay in two native-only Keychain items (`docs/DESKTOP_DATA_MODEL.md`, "ChatGPT
  connection credentials"). They never reach SQLite, frontend storage, logs, exports,
  backups or error text. The webview secret commands refuse both item names.
