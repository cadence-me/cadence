# 04. Accounts, offline storage and technical architecture

Part of the running iOS blueprint. The hub is `docs/IOS_PLAN.md`. This file is
not a source-of-truth document and authorizes nothing. No iOS code, target,
ticket or ticket number exists. The shared store crate and local runtime the iPhone
reuses exist since December 13, 2026, built for the Mac (Tickets 407, 408, 414, 410).
Mobile work stays out of scope in `docs/PRODUCT_SPEC.md` until the owner activates the
track (`docs/DECISIONS.md`, 2026-11-18 and 2026-11-25).

Step IDs such as `IOS-189a` are plan-local. They are not ticket numbers. Real
ticket numbers are allocated at activation.

Baseline: the October 15, 2026 proposal (`docs/IOS_PLAN.md` at `64b78b80`,
Part B, Sections 0, 2.1, 4.1–4.9, 5.6, 6, 8 and 9), with the owner decisions of
November 18 and November 25, 2026. Code facts below were rechecked on
`64b78b80` where marked.

## 1. Owner decisions

| Date | Decision | Effect here |
|---|---|---|
| 2026-11-18 | The first iOS release has accounts: sign-in and sync | Sync is on the v1.0 critical path. Part B's local-only v1.0 and its milestone order are superseded |
| 2026-11-18 | Evaluate CloudKit and SwiftData against the SQLite store and Supabase sync, at activation | Section 10 |
| 2026-11-25 | v1.0 requires sign-in on first launch. No anonymous local-only mode before sign-in | No first-link local merge on iOS. Closes `docs/IOS_PLAN.md` A.6 row 19 |
| 2026-11-25 | Full local offline support once signed in, matching a linked Mac | Section 2 |

Requiring sign-in first removes one sync case the Mac must handle: linking an
existing local-only working copy to an account (the first-link replacement plan
in `packages/core/src/resolvers/account-sync.resolver.ts`). Every iPhone working
copy starts from the hosted account.

## 2. Offline and online-only features

### 2.1 Works offline once signed in

All non-AI tracking works immediately offline. Writes persist to the local store
and an outbox, and sync when connectivity returns.

- Viewing Timeline, Behaviors, Analytics, Routines and the Opportunity Basket.
- Marking Completed and Not Completed, and changing a resolved status. Unmark and Clear
  decision write to the local store like the Mac's, so the status event carries no
  `reason_code`. Since Ticket 447 (hosted migration `20261231120000`, P-117) the web's
  two controls store `unmark:timeline_row` or `unmark:behavior_review`; the iPhone keeps
  a synced code as data, writes none, and nothing reads it to decide anything. Naming
  the control from the iPhone would need a reason on the local store's status change and
  a sync contract change; not planned for v1.0 (`docs/DESKTOP_PARITY.md`).
- Mark details after a mark: Done at, "Done early?", Just now, Other time and the Not
  Completed reason (`INT-TIMELINE-018`). No sync contract or SQLite change (`2ed46141`).
- Adding and editing auto-saved Notes, including deterministic Note shortcuts.
- Starting and stopping timers.
- Creating, editing, pausing and ending Behaviors; Categories.
- Local reminders: planning, scheduling, readback and coverage.
- Local Export and BehaviorLog Import, in the portability engine.
- Periods (D35): add, edit, end and remove. Account sync carries Periods since contract
  12 (Ticket 374, SQLite `0031_periods.sql`, Mac 0.1.19); the iPhone uses the same kind
  and migration.
- Parent schedules (Ticket 391): named shared times, children that follow selected times
  or their own schedules, and empty parents. Contract 13, SQLite
  `0032_routine_schedules.sql`, Mac 0.1.20.

### 2.2 Online-only, with an offline state

Each shows a plain offline state. None blocks tracking.

| Feature | Offline state |
|---|---|
| Daily Brief, Coach tips and proposals, Chat, AI note patterns, Alongside and Where model guesses | "Needs a connection." Last delivered content stays visible where the web shows it |
| Hosted connectors: Google, Outlook and iCloud Calendar; Hevy live refresh | Last fetched context shown with its age. No refresh |
| Google Calendar for AI features (Calendar MCP grant, 2026-11-25), Chat travel cards, longitudinal calendar-load review | "Needs a connection." Never falls back to the Timeline REST grant |
| Geoapify remote place search | Falls back to saved places, matched locally and instantly, plus free text |
| Live Travel route lookups | Shows the last estimate with an offline note |

Connector completion (D28) runs in the hosted job. The iPhone receives its
results through sync and shows the label.

## 3. Sign-in

Sign-in methods match D31 and satisfy App Store guideline 4.8. Every method
reaches the same account. No passwords.

### 3.1 Sign in with Apple (native)

- `ASAuthorizationAppleIDProvider`. Send a SHA-256 hashed nonce to Apple. Send
  the raw nonce with the identity token to Supabase `signInWithIdToken`.
- The Apple button is at least as prominent as Google's and visible without
  scrolling.
- Check the Apple credential state when the app comes to the foreground.
  Observe the credential revocation notification and sign out locally on
  revocation.
- Apple returns the name only on first authorization. Store it then.
- Hide My Email accounts do not auto-link to a Google account. If sign-in
  returns a minutes-old account with no data, offer "I use Google instead"
  before the person adds anything.
- Native Sign in with Apple is out of scope in D31 today. It needs a decision
  and a ticket at activation.

### 3.2 Google

- Supabase OAuth with PKCE in `ASWebAuthenticationSession`.
- `Callback.https` with an associated domain. The web route exists and is off
  (Ticket 409): `/.well-known/apple-app-site-association` answers 404 until
  `APPLE_IOS_TEAM_ID` and `APPLE_IOS_BUNDLE_ID` are set. Its `webcredentials` entry
  serves this callback. Its only Universal Link is the emailed sign-in link
  (`/login/confirm` with a `token_hash`); `/auth/callback` is not claimed, so web
  sign-in on an iPhone with the app installed stays in the browser. Apple's CDN can
  take up to 24 hours to fetch changes.

### 3.3 Email code

- A native email field and a 6-digit code screen, matching web and Mac (D31). No
  password and no magic-link-only path on iOS, because the code works without
  leaving the app.
- Compatible with the hosted Turnstile check and rate limits. Not verified how
  Turnstile runs in a native flow; settle at activation.
- Reminder and code email to Apple Private Email Relay addresses needs a
  registered sender with SPF and DKIM alignment.
- The control that sends a new code reads "Send again".

### 3.4 Settings → Sign-in methods

- Lists methods, links a method, and unlinks one. An account keeps at least one
  method (D31).
- Connecting Google Calendar adds that Google account as a sign-in method (D31).
  Ticket 404's audit (`tests/calendar-identity-audit.test.ts`) settled the gap:
  on the web, an Apple or email account with no Google identity connects, because
  Connect adds Google as a sign-in method first (Ticket 335, D31.5). Hosted still
  answers a bearer caller with `add_on_web` and refuses a mismatched Google with
  `same_account_required`; since Ticket 417 (D42 item 4, source after Mac 0.1.21) the
  Mac adds Google itself through Supabase `linkIdentity` (`beginAddGoogleSignIn` on the
  shared coordinator, `lib/ui/google-calendar.ts`) and then connects. The iPhone
  uses the same contract.
- A sign-in never reaches an existing account through an unconfirmed email
  address (D31).

### 3.5 Session secrets

- Supabase refresh and access tokens live in Keychain, never in SQLite, App
  Group files, logs, exports or backups.
- The tracking engine never sees the refresh token. Swift injects the access
  token through `HttpPort`.
- No service-role key and no provider credential ships in the app.

## 4. In-app account deletion (guideline 5.1.1(v), v1.0)

Mandatory at the first submission, because v1.0 creates accounts.

Flow:

1. Settings → Account → Delete account.
2. Re-authentication with a current method: both web and the API need a sign-in no older
   than 15 minutes (`docs/RULES_REGISTER.md` AUTH-01). Then the person types `DELETE`,
   matching web Settings and `POST /api/account/delete` identically (D42).
3. Optional reminder to export first.
4. `POST /api/account/delete` (Ticket 404, December 10, 2026): bearer only,
   native-origin CORS, per-address and per-account limits, kill switch
   `CADENCE_DISABLE_ACCOUNT_DELETION_API`. Results are codes the app maps to its
   own text; `already_deleted` counts as done.
5. Apple token revocation: the server revokes the kept token, or exchanges a
   fresh authorization code the app sends with its bundle ID in
   `appleClientId` when none is kept. Needs `APPLE_SIGN_IN_NATIVE_CLIENT_ID` and
   `_SECRET`. Sign in with Apple server notifications arrive at
   `POST /api/auth/apple-notifications` (off until
   `APPLE_SIGN_IN_NOTIFICATION_AUDIENCES` lists the bundle ID); `consent-revoked`
   and `account-delete` forget the kept token only (confirmed D42).
6. Sequenzy subscriber deletion runs best-effort after Auth deletion succeeds (D42),
   so an email-provider outage never blocks account deletion.
7. Retention notice: 7-day backups, OpenAI retention, other linked devices.
8. Complete local wipe:
   - SQLite database, WAL and SHM;
   - App Group read models (`ReadModels/v1/`);
   - Spotlight index;
   - pending and delivered notifications;
   - Live Activities;
   - watch cache (a wipe message to the watch);
   - Keychain items, including the install UUID slot.

Linked desktop: Cadence for Mac has a terminal "account deleted" state since Ticket
406 (next Mac release). The rule lives in the shared `SyncCoordinator`, so the iPhone
gets it too.

App Review: a reviewer who signs in with Apple sees an empty account. The review
notes explain how to add sample data.

## 5. Runtime options and measurements

### 5.1 Options

| Option | Rules | UI | Heavy work | Verdict |
|---|---|---|---|---|
| A. Tauri iOS | TS in WKWebView (JIT) | Shared React DOM | Fast | Background writes still need an in-process engine; web-feel UI |
| A-hybrid. Tauri UI + JSContext for background | TS | Shared React DOM | Fast | Maximum-reuse alternative; weaker native quality |
| B. React Native/Expo | TS in Hermes (no JIT) | React Native | Slow; Hermes `Intl` gaps | Rejected |
| **C. SwiftUI + JSContext engines + Rust store** | TS | SwiftUI | Portability slow but bounded; sync needs a separate path | **Recommended**, gated by `IOS-189` |
| D. Full Swift port | Swift | SwiftUI | Swift | Rejected; duplicates ~30k lines |
| D-lite. Swift port of the tracking slice (~3–4k lines) | Mixed | SwiftUI | TS | Fallback if device budgets fail; needs a change to `AGENTS.md`, "Where logic goes" |

Widgets, Live Activities, notification actions and the watch cannot run a web
view. Rules carry over; screens do not.

### 5.2 M5 measurements

Apple M5 Mac, system `jsc`, `--useJIT=false --useRegExpJIT=false` for no-JIT,
reproduced 2026-10-15. These are not iPhone numbers. Assume an iPhone 11 runs
2–3× slower (inference from single-core benchmark ratios). Remeasure on an
iPhone at activation.

| Workload | JIT | No JIT |
|---|---|---|
| Load tracking bundle (192 KB minified) | — | 9–12 ms |
| Load full core (689 KB minified) | — | 13–16 ms |
| Tracking: 20 Behaviors, 37 days, full regeneration | 38–72 ms | 370–387 ms |
| Same, Temporal polyfill on native BigInt | — | 168–204 ms (identical output hash) |
| Sync planner, 4,521 entities | 0.98 s | 10.0 s |
| Sync planner, 18,021 entities (about a year at 20 Behaviors) | 3.7 s | 40.9 s |
| Export, five-year fixture (24.6 MB) | 1.2 s | 15.3 s |
| Import preview, same fixture | 0.44 s | 7.9 s |
| SHA-256 in JS, per MiB | 13 ms | 244 ms |

Readings:

- Tracking fits without JIT once the Temporal polyfill uses native BigInt.
- Portability is slow but bounded; it runs in its own VM with progress.
- The snapshot sync planner does not fit. Ordinary syncs use delta rounds instead
  (Section 11).
- React Native (Hermes, also no JIT) is not an escape.

## 6. Topology

```text
iPhone app process (only writer of cadence.sqlite3)
  SwiftUI screens
  EngineHost       serial executor, VM 1   JSContext: CadenceEngine.js tracking scope
  PortabilityHost  own thread, VM 2        JSContext: same bundle, export/import
  StoreGateway     Rust cadence-local-store (C ABI, JSON) -> cadence.sqlite3
  SyncCoordinator  from packages/local-runtime; foreground only (Section 11)
  Adapters         notifications, Keychain, URLSession, WatchConnectivity, ActivityKit
  ReadModelWriter  atomic JSON in App Group ReadModels/v1/
Widget extension (read-only): widgets, Live Activity UI, Controls UI
watchOS app + watch widgets (v1.1): cache and command queue
Hosted: Supabase, Next.js APIs
```

- One bundle built from `packages/core` and `packages/local-runtime` (Ticket 408) loads
  in both VMs.
- Proposed: sync runs in VM 2, so a rare full round (Section 11.3) never blocks a status
  write in VM 1. `IOS-189a` tests this.
- Every store write passes through `StoreGateway`.
- One `JSVirtualMachine` serializes its contexts, so long work runs in VM 2.
- The dedicated serial executor keeps 100–400 ms calls off the shared thread
  pool. If deep recursion raises `RangeError`, run the VM on a thread with a
  larger stack (unverified).
- Extensions and the watch run no engine. They render read models and route
  writes to the app process.

### 6.1 Tracking engine scope and host ports

- Scope: statuses, Notes, timing, generation and replanning, reminder planning
  and coverage, read models, analytics, Behavior and category writes, timezone
  changes, outbox writes.
- Before device measurement: native SHA-256 through a host function. Ticket 401
  (December 10, 2026) closed the rest on web and Mac: core compares by code point
  or a named locale (`packages/core/src/text-order.ts`; `core:check` rejects
  host-locale calls), and Temporal runs on native BigInt through a `jsbi` alias
  to `packages/core/src/temporal-native-bigint.ts`. The iOS engine bundle must
  apply the same alias.
- Sync and Occurrence host ports exist in `packages/local-runtime/src/ports.ts`
  (Ticket 408): `ClockPort` (time and timers), `CryptoPort` (UUID, jitter, SHA-256),
  `AccountStorePort` with `SyncJournalPort`, `AccountSyncDeltaStorePort`,
  `AccountHttpPort`, the first-link store and HTTP ports, `SecretPort` (access token
  only), `NotifierPort` (asks the host to run the next sync) and `LogPort`.
  `core:check` forbids timers, `AbortController`, `crypto` and `Math.random` there.
  Still to design for iOS: a reminder port, a file port and a display-format port.
- Globals to provide (measured inventory): `crypto.randomUUID` (21 uses),
  `crypto.subtle.digest`, `atob`/`btoa`, `TextEncoder`/`TextDecoder`, `URL`,
  `AbortController`, `fetch`, timers.
- Behavior validation is typed in core: `validateBehaviorForm`
  (`packages/core/src/services/behavior-form-validation.ts`, Ticket 398) takes
  form values without a `FormData` and returns the web's messages and field
  errors.
- Memory: `JSGarbageCollect` after large operations; reject oversized inputs
  before parsing.

## 7. Persistence and entry points

### 7.1 Store

- The store is a shared crate since Ticket 407 (December 13, 2026):
  `crates/cadence-local-store`, with no Tauri dependency and no subprocess. It holds the
  account metadata, first-link, sync-completion, disconnect, backup and restore
  transactions. Free space comes from `statfs`, not `/bin/df`.
- C ABI: `crates/cadence-local-store-ffi` exports `cadence_local_store_open`, `_invoke`
  (JSON in, JSON out), `_close` and `_free`, each inside `catch_unwind`. Handles are
  opaque; every function is thread-safe; requests on one handle run one at a time. It
  refuses a request over 64 MiB. A store that panicked must be closed and opened again.
  Ownership rules: the crate's `README.md`.
- Left for iOS: cross-compile (`aarch64-apple-ios`, `aarch64-apple-ios-sim`; not verified),
  package the static XCFramework (plus macOS for host-side Swift tests), and write the
  Swift wrapper. Keep debug symbols and every archive.
- One schema and migration chain for desktop and iOS, in
  `apps/desktop/src-tauri/migrations/`, which stays the single source until iOS
  activation needs a move (D42 item 10). The crate embeds it and
  `crates/cadence-local-store/migrations.sha256` pins each file's hash; native tests fail on
  a difference. On `13a6f97f` the chain ends at `0035_incremental_account_sync.sql`
  (schema 35): 0034 adds the durable sync journal and the Occurrence command ledger
  (Ticket 414), 0035 adds baseline rows and the local change log (Ticket 410).
- `ACCOUNT_SYNC_CONTRACT = 15`
  (`packages/core/src/sync-contract/account-sync.contract.ts`, Ticket 410). It adds the
  delta cursor and no field. The writer floor is 14: hosted refuses contracts 1–13
  ("Update Cadence before synchronizing account data."). The owner pushed the six
  hosted migrations (`20261210165213`–`20261213140000`) on December 19, 2026; hosted
  now serves contract 15 with floor 14, and Cadence for Mac 0.1.21 speaks it
  (`docs/qa/2026-12-19-desktop-0.1.21-release-packet.md`).
- The sync contract is one source since Ticket 397: `account-sync.contract.ts`
  generates the TypeScript kinds, the Mac's Rust row types
  (`sync_contract.generated.rs`) and add-only SQL shape files. A Swift generator
  follows the Rust one.
- Store rules the iPhone store must copy (Tickets 403, 405 and 412, from the
  sync chaos simulator, Ticket 395): park moved times and Occurrences before
  writing, so no transient duplicate hits a unique index; clear configuration
  lineage when a time is retired; judge stops by instant; leave archived steps
  out of the routine check; accept D39 deletes (an Unresolved, scheduled
  Occurrence with no Note and no time session leaves with its tap-and-undo
  history, with no clock check); accept time-session deletes; move a
  data-holding duplicate's rows onto the kept Occurrence.
- The shared merge drops a new, Unresolved, note-free Occurrence generated for a schedule
  slot the account has removed (fix of November 28, 2026; `docs/DESKTOP_BUILD.md`,
  "Generated Occurrences of a removed schedule slot"). The iPhone inherits it.

### 7.2 `0xDEAD10CC` protection

- Apple terminates an app that holds file or SQLite locks during suspension.
- The database lives in app-private Application Support, never in the App Group.
- Every write runs inside `beginBackgroundTask`.
- File protection `completeUntilFirstUserAuthentication` for the database, WAL,
  SHM and read models.
- Exclude read models and export temp files from backup.

### 7.3 Background entry points

Minimum iOS 27.0.

| Entry point | Process | Mechanism |
|---|---|---|
| In-app controls | App | Engine call |
| Notification action | App, background launch | Delegate assigned in a `UIApplicationDelegateAdaptor` before launch finishes |
| Widget button | App | Intent in the shared package with `allowedExecutionTargets = .main` |
| Live Activity button | App | `LiveActivityIntent` |
| Control (Control Center, Lock Screen, Action button, Apple Watch) | App | `.main` target; `authenticationPolicy` chosen per intent |
| Siri, Shortcuts, Spotlight | App | Shared-package intent, `supportedModes` |
| Watch app action (v1.1) | iPhone app | `sendMessage` or queued `transferUserInfo` |
| Background refresh | App | `BGAppRefreshTask`, reminder top-up only; never sync |

Rules:

- Background launches create no scenes. Create the engine, activate
  `WCSession`, set the notification delegate and register background tasks in
  the app delegate, never in `onAppear`.
- Before first unlock after a reboot, protected data is unavailable. Entry
  points report failure and never claim success. No API redelivers a
  notification response.
- Migrations run only in the foreground. A background launch with a pending
  migration rejects the command visibly.
- A database newer than the app (a TestFlight downgrade) enters "Update
  Cadence" mode: fail closed, with no reset, no read-model writes and no
  background writes.
- Restore detection: an install UUID in SQLite and in a `ThisDeviceOnly`
  Keychain item. A mismatch means a restore to another device: regenerate read
  models, reschedule reminders and require sign-in before surface writes. Treat
  `errSecInteractionNotAllowed` as unavailable, never absent. Clear stale
  Keychain slots on a fresh install only after first unlock.
- Map `SQLITE_FULL` to a visible failure at every entry point.

## 8. Command contract

Writes from notifications, widgets, Live Activities, Controls, Siri and the watch
carry:

```ts
{ commandId, capturedAt, expectedStatus, expectedLatestEventId, expectedSessionId?, expectedNote? }
```

Target rules:

- The store returns a prior result for a known `commandId` before planning.
  Lost replies cannot double-apply.
- Same status already current: success. Different status current: reject with
  "Already marked elsewhere".
- `recorded_at = max(now, latest.recorded_at + 1 µs)`. Completion and timing
  instants use `capturedAt`, clamped between the read model's `generatedAt` and
  now. This absorbs watch clock skew of about ±2 minutes.
- Timer stop names its session (`expectedSessionId`).
- Note writes carry `expectedNote`. A notification "Add Note" rejects if a Note
  exists and opens the Occurrence. Note text from the Lock Screen requires
  authentication.

Built (Tickets 408 and 414, December 13, 2026; `docs/DATA_MODEL.md`, "Occurrence command
contract"):

- Status, routine-slot status, Done at, Not Completed reason, Note, and timer start and
  stop take `commandId` (a UUID) and the expectations above, in core, on the web and in
  `packages/local-runtime/src/occurrence-store.ts`. They are optional; no current caller
  sends a `commandId`.
- A difference writes nothing and throws `OccurrenceCommandConflict` with a `code`
  (`status_changed`, `latest_event_changed`, `session_changed`, `note_changed`,
  `command_reused`), `expected` and `actual`. Its messages are existing texts.
- The store keeps the ledger (`occurrence_command_ledger`, SQLite schema 34), so a replay
  after a restart returns the original outcome. The iPhone gets it through the C ABI. If
  the app quits between the write and its record, the outbox refuses the replay
  (`command_reused`); nothing is written twice. Command IDs are never reused, so the
  entry point treats that refusal as already applied.
- The web has no hosted ledger. A repeated command there is refused by its expectations.
- Since Ticket 433 (December 23, 2026) a second concurrent call with the same
  `commandId` and different details is refused at once with `command_reused`.

Left for the iPhone host:

- "Same status already current: success" is not in core. The contract refuses with
  `status_changed`, so the intent layer compares `actual` with the requested status and
  reports success when they match.
- `capturedAt` is not a field of the built contract. The commands take `now`; passing a
  clamped capture time, as above, is iOS work (`IOS-192`, and the watch in v1.1).

## 9. Read models

- `timeline.json`, `widget.json` and `watch.json`, written atomically. Each
  carries `generatedAt`, `validUntil`, `schemaVersion`, `databaseRevision`, the
  profile timezone, and several upcoming local midnights with precomputed
  groupings.
- Each actionable row carries its expected status, latest event ID, and the
  engine-computed result of each action (status, tone, group). Swift shows that
  result immediately and never decides a status rule.
- Times are structured values. Swift formats them with `Date.FormatStyle` in the
  Behavior timezone, honoring the person's 12/24-hour and region settings. The
  engine formats notification text through a host-supplied formatter, so
  coverage readback compares exact strings. Core's
  `formatClockTimeLabel(value, formatClockTime?)`
  (`packages/core/src/services/schedule.ts`) takes that host `ClockTimeFormatter`
  since Ticket 401; the default stays 12-hour English.
- After each commit: write read models, then debounce `WidgetCenter` reloads,
  `ControlCenter.shared.reloadControls(ofKind:)`, Live Activity updates and the
  watch context. Reload once more when the app moves to the background.
- A sync apply is a commit like any other: it rewrites read models once, after
  the local transaction.

## 10. Evaluation gate: Apple-provided storage

Owner decision, November 18, 2026: evaluate CloudKit and SwiftData at
activation, inside `IOS-189`.

### 10.1 Candidates

| Layer | Baseline | Apple candidate |
|---|---|---|
| Local store | Rust `crates/cadence-local-store` over SQLite (shared schema 35, sync contract 15) | SwiftData |
| Sync | Supabase sync with the shared planner | CloudKit |

### 10.2 Known constraints going in

- CloudKit cannot serve web or other non-Apple users. Primary tracking data
  must reach the web app, so CloudKit would be a second sync backend beside
  Supabase. That is unacceptable for primary tracking data. CloudKit is
  acceptable only for Apple-only auxiliary state, if any such state exists.
- SwiftData could serve as a native local store or cache. The comparison
  weighs:
  - schema parity with the desktop SQLite chain, which the Mac and iOS would
    otherwise share;
  - SQLite migration and migration-checksum guarantees, which CI checks today;
  - zero rule duplication: domain rules stay in TypeScript, so SwiftData must
    not need Swift copies of status, recurrence or reminder rules;
  - atomic mutation plus outbox writes in one transaction;
  - access from the JSContext engine through `StorePort`;
  - background-launch safety under `0xDEAD10CC`.

### 10.3 Exit

Record the result in `docs/DECISIONS.md` at activation. The baseline stays
Rust SQLite plus Supabase unless an Apple option passes every row above.

## 11. Sync path

### 11.1 Problem

Accounts are in v1.0, so sync is on the v1.0 critical path.

- A full round downloads the whole account and plans over full snapshots.
- Without JIT, the snapshot planner took 10.0 s for 4,521 entities and 40.9 s
  for 18,021 entities on an M5 (0.98 s and 3.7 s with JIT). An iPhone 11 is
  likely 2–3× slower.
- That cannot run in the no-JIT tracking engine, in the foreground or in a
  background entry.

### 11.2 Built: delta rounds (Ticket 410, D40)

Ticket 410 builds the incremental sync this plan recommended, for every client. Design:
`docs/plans/2026-12-10-incremental-delta-sync.md`. Rules: `docs/RULES_REGISTER.md`
SYNC-01 to SYNC-10.

- Hosted keeps one change sequence per account, not one per entity kind. A device stores
  one cursor and logs the keys of its own writes.
- A delta round reads the rows changed on both sides and the rows the merge rules need
  beside them, then runs the unchanged resolver on that working set. Cost follows the
  changes, not the account size.
- It runs in `packages/local-runtime` (`account-sync-delta.ts`) behind ports. The iPhone
  host supplies the same store commands through the C ABI and the same hosted functions.
- Hosted keeps the IDs of deleted rows for 90 days (`SYNC-01`, purged on account
  deletion) and runs a 24-hour digest audit (`SYNC-07`); both confirmed by D42 item 6,
  as is the ~1.1 MB 35-day catch-up page with no byte cap.

Measured December 13, 2026 on a one-year account (17,731 entities) with
`node --jitless` on the build machine. These are not iPhone numbers.

| Round | With JIT | Without JIT |
|---|---|---|
| One day of changes | 0.77 s | 1.4 s |
| One day, daily audits due | 2.7 s | 5.9 s |
| 35 days offline | 10.1 s | 23.0 s |
| Full round | 15.8 s | 45.0 s |
| First link (a new device) | 22.3 s | 47.4 s |

State on `bcc1a5ce`:

- Parts A–E are complete. Part E (Ticket 410e) narrowed R0 to the definition set and
  brings a Behavior's history in per Behavior: the `year` one-day round is 645 ms with
  JIT and 1.7 s without, and on `year-2x-behaviors` it is 1.6 s without JIT instead of
  growing with every Behavior edit. D42 keeps the §8.5 growth target as a per-change
  target (met).
- The Part D simulator gate passed: 500 of 500 seeds converged in delta mode, with no
  divergence (Ticket 411).
- **Live since December 19, 2026.** Hosted serves contract 15, and Cadence for Mac 0.1.21
  ran a live delta round and hosted digest audit after its real-updater upgrade. The
  iPhone syncs at contract 15 from its first build.

### 11.3 What still runs a full round

First sign-in on a device, a conflict review, a BehaviorLog restore, a sync contract
change, a cursor older than 90 days, a very large catch-up, and any detected mismatch run
a full round.

- On the iPhone each of these is slow (table above). First sign-in misses its 15 s target
  (Section 13) even on the build machine. `IOS-189b` measures it on device.
- A read-and-plan attempt stops after 30 seconds (`ACCOUNT_SYNC_TIME_LIMIT_MS`). A slower
  phone may pass that on a full round or a long catch-up (inference, not measured).
- D42 item 6 (December 19, 2026) accepts rare full rounds on iPhone (first link,
  fallbacks, conflict review) for v1.0, without a separate streaming first-link design.
  `IOS-189b` still measures them on device.

### 11.4 Fallback: full rounds in a hidden `WKWebView`

Only if full rounds miss their budget on device. Risks:

- JIT in `WKWebView` is widely reported but undocumented.
- Background web content is suspended, so sync stays foreground-only.
- Lockdown Mode may disable JIT, which returns the no-JIT cost.
- It adds a third JavaScript runtime to the app.

### 11.5 Rules in every path

- Sync journal for two-commit recovery: built and durable (Tickets 408 and 414). The
  runtime stores the planned writes, the merged result and the idempotency key before the
  hosted call. After a crash or termination the next sync checks the hosted receipt and
  finishes the local side. The iPhone uses the same table and commands.
- Full-sync finish is atomic since Ticket 430 (December 23, 2026): local writes and the
  baseline commit in one SQLite transaction, and completion clears only the matching
  journal key. The store crate exposes the command through the C ABI; a host opts in
  through `finishAccountSync`, so the iPhone's account port must call it (`IOS-190d`).
  Each full-sync attempt mints its own idempotency key and a definite hosted refusal
  clears its journal entry (Ticket 428). Contract 15 and schema 35 are unchanged.
- `history_branch` is a reviewable conflict since Ticket 405: divergent marks
  open the Occurrence review (B10), and the answer appends a
  `system_generated` correction; other entities still sync.
- Uniqueness rules are in the merge since Tickets 405 and 412: the same time
  added on both sides is one time, one running session per Occurrence
  survives, positions stay unique, and two data-holding copies of one scheduled
  Occurrence merge onto the account's copy.
- Loop rules (Ticket 406): every sync re-plans an open review; a stale answer
  is re-planned; a deleted account is a terminal `deleted` state that never
  retries. They live in `SyncCoordinator` and `sync-loop.ts` in
  `packages/local-runtime` (Ticket 408), outside React. The `deleted` text there says
  "This Mac"; the iPhone needs its own. Ticket 431 (December 23, 2026) fences rounds and
  review answers by session after `stop()`, drains waiting callers, and turns an empty
  conflict review into a retryable failure; the iPhone calls `stop()` on sign-out as the
  Mac does on Disconnect.
- Sync runs only in the foreground, debounced, never inside a background entry.
  `BGAppRefreshTask` never syncs.
- Version skew: a hosted synced-field change before the iOS update shows
  "Update required".
- Linked devices each fire reminders. A per-device "Reminders on this device"
  setting (not synchronized) follows, with a desktop follow-up.

## 12. Project layout and build

```text
apps/ios/
  Cadence.xcodeproj         targets created by the owner from Xcode templates
  Config/Base.xcconfig      #include? "Local.xcconfig" (gitignored: team, bundle prefix)
  Cadence/                  app entry, delegate adaptor, scene wiring
  CadenceWidgets/           extension entry
  CadenceWatch/             watch entry (v1.1)
  CadenceWatchWidgets/      watch widget entry (v1.1)
  Packages/CadenceKit/      all code: Models, DesignSystem, ReadModels, Engine,
                            Store, Notifications, Intents (AppIntentsPackage), WatchBridge
crates/cadence-local-store/, crates/cadence-local-store-ffi/
packages/local-runtime/     shared TS local-first services, SyncCoordinator
packages/mobile-engine/     JSContext entry points and host bindings
rust-toolchain.toml         pins Rust 1.100.1; the iOS build adds its targets with rustup
```

- On `13a6f97f` the two crates, `packages/local-runtime` and `rust-toolchain.toml` exist.
  `apps/ios/` and `packages/mobile-engine/` do not.
- App Intents live in the shared package. `AppDependencyManager` injects the
  engine in the app process.
- Agents edit `Package.swift`, not `project.pbxproj`. No XcodeGen or Tuist.
- `npm run ios:prepare` builds the engine bundle, XCFramework, generated Swift
  contracts and tokens outside Xcode (tokens: `scripts/generate-ios-tokens.mjs`, Ticket
  409). The Xcode build only verifies a stamp
  file; Xcode build scripts are sandboxed and lack the shell `PATH`.
- Entitlements derive the App Group and keychain group from the bundle prefix.
  Agents never pass `-allowProvisioningUpdates` or change signing without owner
  approval.

## 13. Performance budgets (`IOS-189`)

Fix targets before measuring. Run 20 cold launches and 100 writes per device in
Release builds. Record device, OS build, thermal state and bundle hash. If a
metric stays above twice its target after one optimization pass, decide the
fallback with the owner.

| Metric (iPhone SE 2nd gen and iPhone 11) | Target |
|---|---|
| First Timeline frame from read model, cold | ≤ 500 ms p95 |
| Tracking engine ready, cold | ≤ 300 ms p95 |
| Status commit plus read-model rewrite | ≤ 300 ms p95 |
| Background entry (cold) to committed write and read model | ≤ 2 s p95 |
| Day-change replan, 20 Behaviors | ≤ 1.5 s p95 |
| Export, typical one-year account | ≤ 15 s with progress |
| Import preview, typical one-year account | ≤ 10 s with progress |
| Engine heap steady state | ≤ 80 MB |
| Widget extension memory, largest read model | ≤ 15 MB |
| **v1.0 addition:** foreground sync, typical one-year account, 1 day of changes | ≤ 2 s p95, off the main thread, never blocking a status write |
| **v1.0 addition:** first sync after sign-in, typical one-year account | ≤ 15 s with progress; tracking usable before it ends |

The two sync rows are new for v1.0 and are proposals, not measured on a phone. On the
build machine without JIT the one-day round took 1.4 s and the first link 47.4 s
(Section 11.2), so the second row is at risk. D42 item 6 accepts rare slow full rounds,
first link included, for v1.0.

Web contrast (Ticket 365 observation O1, December 25, 2026): on hosted web a Behavior
write shows only after an account-wide sync, 25.1 s on a 98-Behavior test account. The
iPhone commits Behavior writes to the local store and rewrites the read model first, so
the "Status commit plus read-model rewrite" row covers them; a sync round never gates
what the person sees.

Fallbacks: tracking misses → D-lite (policy change). Portability misses →
heavy-job `WKWebView` evaluation or algorithm work. Sync misses → owner
decision between a streaming first link and the `WKWebView` fallback.

## 14. Observability

- No third-party SDK.
- A local ring buffer records operation timings, error codes and the bundle
  hash. It never records Note text, Behavior names or tokens.
- `MetricManager` (iOS 27) collects metrics and diagnostics. `MXMetricManager`
  is deprecated in iOS 27.2. The person exports diagnostics on request.
- `os.Logger`: dynamic values are private by default. Mark only codes and IDs
  public. Sysdiagnose collects logs.
- Xcode Organizer shows crashes only from people who share analytics. Keep
  dSYMs for the app, every extension and the Rust library.

## 15. Acceptance

From Part B, Section 10.1, account rows now in v1.0:

1. Offline Lock Screen Not Completed against web Completed → reviewable
   conflict; other entities still sync.
2. iPhone offline 3 days while web or desktop extends the horizon → no
   uniqueness violation.
3. Kill after the hosted commit, then edit a pushed entity → converges.
4. Account deleted on iOS while desktop syncs → desktop terminal state.
5. Hosted synced-field change before the iOS update → "Update required".
6. Airplane mode for a day of normal use: every Section 2.1 feature works; sync
   on reconnect leaves web and iPhone identical.
7. Each Section 2.2 feature offline: its offline state shows; tracking is
   unaffected.
8. Sign in with Apple revoked in iOS Settings while Cadence is in the
   background → signed out on foreground.
9. Account deletion → every Section 4 local item is gone, including the watch
   cache and Keychain.
10. TestFlight N+1 to N with a newer schema → fails closed.
11. iCloud restore to a new device → sign-in required before surface writes.
12. Storage full during a notification action → visible failure, no
    corruption.

## 16. Cross-platform prerequisites

Web and desktop work the iPhone needs. Web work is never asked to close one; the
iOS track tickets them at activation.

| Change | Web | Desktop |
|---|---|---|
| Delta sync, contract 15 | Live since December 19, 2026 (Ticket 410; hosted contract 15, floor 14) | Released in 0.1.21 (December 19, 2026) |
| `history_branch` as a reviewable conflict | Done (Ticket 405) | Done (Ticket 405) |
| Uniqueness rules in the merge | Done (Tickets 405, 412) | Done (Tickets 405, 412) |
| Sync journal; `SyncCoordinator` into `packages/local-runtime` | — | Done (Tickets 408, 414); lifecycle fencing (Ticket 431) |
| Atomic full-sync finish; per-attempt full-sync key | — | Done in source (Tickets 428, 430; `finishAccountSync` over the C ABI) |
| `commandId` replay in the command contract | Done in core; no hosted ledger (Ticket 408) | Done (Tickets 408, 414) |
| Code-point or explicit-locale comparisons in core | Done (Ticket 401) | Done (Ticket 401) |
| Temporal polyfill on native BigInt | Done (Ticket 401) | Done (Ticket 401) |
| Locale-aware time display; host formatter for notification text | Done in core (Ticket 401) | Done in core (Ticket 401) |
| Typed Behavior validation in core | Done (Ticket 398) | Done (Ticket 398) |
| Store crate, FFI, `auth.rs` operations | — | Done (Ticket 407); XCFramework left for iOS |
| Terminal "account deleted" state | — | Done (Ticket 406) |
| Deletion API with bearer auth, Apple revocation, server notifications, Sequenzy deletion | Done (Ticket 404; web types `DELETE` since Ticket 416; notification migration pushed December 19; native client secret and notification URL left) | Done (Ticket 404 API) |
| Add Google as a sign-in method from Calendar settings | Done (Ticket 335) | Done in source (Ticket 417); source is at 0.1.22, release not recorded on `main` |
| `apple-app-site-association` | Built, off until two variables are set (Ticket 409) | — |
| APNs Live Activity sender | Contract built, no transport, route or storage (Ticket 409) | — |
| Private Email Relay sender registration | Hosted | — |

## 17. Open items

- Native Sign in with Apple needs a D31 scope change at activation.
- How the hosted Turnstile check runs in the native email-code flow.
- Whether the iPhone can send a first link or a journal entry over the C ABI's 64 MiB
  request limit for a very large account (the journal itself allows 256 MiB, confirmed D42).
- Whether any Apple-only auxiliary state exists that CloudKit could hold.
