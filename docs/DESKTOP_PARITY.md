# Desktop parity baseline

Each timed event gets one marker at its start, or on the first visible day if it
started earlier. Later days retain duration segments without repeated markers.
Drawers fit their content with 16px padding and reserve only their rendered height.

All-day controls are absent when the day has no all-day events. Otherwise they
show “All day: {first event title}”, with “+N more” for additional visible events.
Dismissed events retain a Restore control. Hover, focus, click, and tap open the
same persistent preview. The preview has no repeated heading or divider. Each
event owns a View details button that opens only that event in the centered details
modal. Closing details returns focus to the original timeline control.


Tickets 132–137: shared layout/context contracts and a synthetic web review bench
passed owner UI review on 2026-09-16. This does not establish desktop feature parity. Ticket 133
must wire the accepted layout into TimelineScreen without changing local tracking.
The accepted desktop baseline keeps timed Calendar context left of one continuous
day-progress axis and the ledger exclusively right. Restore action padding is
12px on narrow layouts and 16px on desktop.
Day headers align with the ledger while the axis continues through headers and
days. Equal-time peers use visible actual-time labels without Behavior-facing
ticks, nodes, or a bracket. Calendar events keep centered-icon stems without
axis nodes. Only identical original start instants group; nearby starts remain separate. Desktop shows Completed and Not Completed text by default and
hides it only when the measured title and actions do not fit. Mobile uses
icon-only accessible actions with 44px targets. The current grouped reference
stays unchanged. There is no right-side All day column. All Day Events sits
beside the ledger-header day title and wraps on narrow layouts. Its hover/focus
preview is a fixed bottom drawer that matches timed Calendar previews and stays non-modal. It reserves
matching viewport space, is at most `min(18rem, 40dvh)` (a maximum, never a fixed height), and scrolls internally. It persists until explicit dismissal
or replacement so a pointer can reach it. Each event’s View details action opens its own centered native details modal;
Close or Escape returns focus without reopening the preview. All-day dismissal
is restorable local presentation state, never a provider deletion or Cadence
status. Timed-event hover/focus previews show duration on a solid 1px magenta axis segment from
the displayed original-day perpendicular-stem contact and highlight matching Behavior rows. Preserve mapped length
to the day body bottom. An overnight continuation starts at the next section top above its heading, continues to the event end without another marker or stem; details retain actual times. No permanent duration bars
appear, except the next trip's span under decision D2 (Ticket 270). Calendar icons use centered perpendicular stems without axis nodes.
No persistent overlap fill or edge appears. Hover/focus changes only overlapping Behavior borders to the owner-selected Poline facet `#DA3278`. Point overlap uses
`start <= activation < end`; estimated-duration overlap is half-open. Completed
and Not Completed fills remain unchanged. The current-time dot uses brand blue and
does not tint a row. All other layout, colors, and typography remain
unchanged. The owner accepted the seventh-revision layout on 2026-09-16.
Ticket 132 is complete; production parity remains in Tickets 133–137.
Ticket 134 must implement the shared `docs/EXTERNAL_EVENT_CONTRACT.md` boundary.
Tickets 134–137 still require native consent, account-scoped cache cleanup,
source-link, offline, lifecycle, and performance acceptance. Existing interaction
registry entries remain the production inventory. See
`docs/qa/day-progress-release.md` for the combined acceptance gates.

The baseline is the BehaviorLog 0.3 working web build on 2026-08-30, including its
uncommitted marketing changes. The four desktop product screens now use local
services and shared UI. Tracking parity is complete locally. Ticket 113's ad hoc
preview and updater acceptance are complete. Apple-trusted distribution is
deferred under Ticket 115.
The native boundary bench does not count as tracking parity.

The original 0.2 native workflows remain supporting evidence. Current 0.3
export, migration, import, and adapter acceptance is recorded separately in
`docs/qa/2026-08-30-desktop-0.3-acceptance.md`. Neither the native boundary bench
nor structural registry checks establish a signed release.

`interaction-registry.json` is the only interaction inventory. At activation,
it contains 88 existing intents: 63 apply to desktop and 25 have explicit
exclusions. Ticket 111 owns 60 tracking intents. Ticket 112 owns three native
notification intents. Future mobile implementation and parity remain deferred.
These counts describe activation only. The current registry has 90 intents:
64 apply to desktop and 26 have explicit exclusions. All 64 applicable intents
are implemented. The registry is authoritative.

## Current tracking contract

- Timeline shows today, seven future days initially, and seven-day increments
  through 30 future days. Needs decision includes prior unresolved occurrences
  and decisions retained through their current local-day correction window.
- Status writes append history atomically. Repeated resolved choices are
  idempotent. Clear decision belongs in Behavior day review. Notes preserve
  drafts and reject stale saves. Completion audio cannot delay status success.
- Unmark source (Ticket 447) is web only. The Mac's Unmark and Clear decision write a
  status event with no `reason_code`, as before; the local store accepts no reason on a
  status change. A web event's `unmark:<source>` code syncs to the Mac unchanged.
- Timing supports start, stop, and confirmed reset. Persisted running sessions
  survive restarts and midnight. Start eligibility follows the current
  Timeline and Needs decision rules. Stop remains available afterward.
- Behaviors support category selection, title, description, multiple recurrence
  schedules, multiple exact times or time ranges, archive, and restore. Current
  forms permit six schedules and eight time entries per schedule. Default
  categories remain the eight names in `lib/types/database.ts`; category CRUD
  is not an implemented parity requirement.
- Analytics supports 7, 30, and 90-day ranges, selected-day correction, separate
  unresolved counts, and average tracked time derived from stopped sessions.
- Export supports JSONL, CSV, full JSON, and BehaviorLog. Notes and
  timing require explicit inclusion. Prompt tools copy text for an external
  assistant; Cadence does not call an AI service.
- BehaviorLog supports validated previews, create-only import, approved merge,
  and destructive restore with backup and typed confirmation. It preserves
  safely mapped schedules, timing, history, and provenance. Restore and import
  reject stale accepted previews and roll back failed writes. Full JSON is an
  export, not an additional importer.
- Settings supports explicit timezone choice and local timezone detection.
  Timezone changes preserve historical occurrences and append configuration
  history. Desktop adapts first-run setup and notification settings locally.
- Settings uses the web groups, section index, source rows and drawers (Ticket 302,
  `apps/desktop/src/settings-screen.tsx`). Shared sections sit in the same group and
  order as web. Local profile and the Cadence account drawer are in General; Native
  notifications and Reminder coverage sit where web shows Notifications; Local
  database, App updates and Setup guide form a fifth group, This Mac, after Account
  and data. In local mode each source that needs an account shows "Link a Cadence
  account" as row state. A sync conflict keeps the persistent shell cue and opens
  the account drawer by itself. Connected apps, legal links and Delete account stay
  web-only. Sync, reminder and update behaviour are unchanged.
- Note shortcuts use the shared review controls. Since Ticket 305 they are on by
  default with no Settings or per-Behavior switch; matching runs after each Note save
  in the local Note action. Proposals, accepted quick-fill buttons, and local
  deterministic matching stay available offline. Linking synchronizes shortcut state without enabling cloud analysis.
- Periods (Ticket 374, D35) use the shared `PeriodDayControls` under each Timeline date
  and `PeriodList` on Behaviors, with the web's editor: add, edit, End today, Remove and
  the note's own save. The writes run on the local store (SQLite schema 31), offline and
  with or without an account. Period note chips come from the same rule as on web and are
  not stored. Linking synchronizes Periods under account sync contract 12. Local export,
  import and restore carry them. The Daily Brief on a linked Mac shows the hosted words,
  which may name a Period.
- Day note shortcuts (Ticket 292) use the shared `DayNoteShortcutSettings` in a Day note
  shortcuts drawer in General, after Categories, as on web. They follow Ticket 305: on by
  default, matched after each day note save, and gated only by the stored account switch.
  Accepted ones appear as chips only in the day-note editor. Matching reads local day
  notes in SQLite schema 23. Linking synchronizes the pool under account sync contract 4.

- Behaviors of Opportunity (Task 8) work offline, with or without an account. The
  Behaviors screen uses the shared Available as an opportunity toggle, No fixed
  schedule and the Opportunity group. The Timeline injects local add and Remove
  actions into the shared Opportunity Basket and rows: Add to today at a time or in a
  time window, Done now, and Remove for a clean added item, today or in Needs decision.
  SQLite schema 27 stores them; the local store refuses with the hosted words. A linked
  Mac renders the Daily Brief "Add for today" lines (`opportunity_lines_v1`) in the
  shared bubble; an added item arrives by account sync contract 8. The ChatGPT-plan
  brief does not plan these lines.

See `docs/PRODUCT_SPEC.md`, `docs/RECURRENCE_RULES.md`,
`docs/DATETIME_STRATEGY.md`, and `docs/EXPORT_FORMATS.md` for exact semantics.

## Persistence baseline

The SQLite schema in `docs/DESKTOP_DATA_MODEL.md` implements the current model,
not only the original June schema. It includes profiles, categories, Behaviors, schedules, time entries,
Occurrences, timing sessions, definition events, configuration events, status
events, occurrence-generation freshness, import runs, import mappings, passive
imported notes, passive imported interventions, and native reminder state.
Desktop also retains the explicitly requested stable identity, tombstones,
transactional mutation outbox, cursors, and no-op sync boundary.

Required invariants include:

- Occurrence identity uses Behavior, local date, start time, and exact/range-end
  identity. Equal starts with different ranges remain distinct.
- A Behavior write commits its schedule graph, append-only history, current
  configuration pointer, and freshness invalidation atomically.
- Status writes compare both the current status and latest event. The snapshot,
  new event, pending-reminder cancellation, and outbox commit together.
- Generation compares the current configuration and freshness version. It
  preserves resolved rows, rows at or before now, notes, timing, and unknown
  lineage. It never fabricates history for legacy records.
- Only one running timing session exists per Occurrence. Stopped duration is
  derived from timestamps, never stored as a mutable total.
- Import and restore preserve accepted-preview fingerprints, idempotence,
  provenance, append-only history policy, and transaction rollback.
- Passive imported interventions never become operational reminders without
  a separate supported and explicit promotion boundary.

Hosted Auth, RLS, push subscriptions, provider delivery, account deletion, and
distributed rate limits remain web responsibilities. Local ownership still
validates the one profile at the native data boundary.

## Shared extraction boundaries

`packages/core` now owns portable resolvers, domain types, hashing, and shared
operation planning. Web compatibility exports preserve existing module APIs.
`lib/db/behavior-store.ts` and the desktop store implement the same operation
contract. Hosted Auth, cache, and provider delivery remain web adapters.

Portable SHA-256 preserves export and import fingerprints. Core checks reject
framework, provider, Node-only, and browser-runtime imports. FormData parsing
stays outside the core. Shared SQLite/Supabase contracts exercise actual
atomic operations rather than replacement in-memory repositories.

ZIP compression and decompression stay behind an archive adapter. Preserve the
existing 2 MiB archive, 128-entry, 32 MiB per-entry, 64 MiB total, and 100:1
compression limits, CRC validation, path validation, and unsupported-format
rejections. Do not treat a Node polyfill as portability proof.

Shared UI uses explicit refresh, navigation, and form callbacks. The web keeps
Next adapters; desktop supplies local services. `packages/ui` owns canonical
tokens, offline IBM Plex Sans CSS, and runtime providers. Desktop bundles the
current product images and audio. The owner authorized the six exact asset
hashes for Cadence distribution on 2026-08-31; see
`docs/qa/2026-08-30-desktop-asset-provenance.md`. MIT exclusions and reserved
marks remain. Font and icon notices remain required and are recorded in
`apps/desktop/README.md`.

## Current evidence (2026-08-31)

- Actual WKWebView proof covers daily Behavior creation, both decisions, saved
  Notes, timing across quit/reopen, reset, archive/restore, selected-day review,
  Settings confirmation, and native pending-request cancellation.
- Native Export proof covers save/cancel, privacy defaults, included Notes/time,
  file selection, preview, approved merge/replay, restore
  acknowledgments, and a completed destructive restore. The restore preserved
  the kept graph, Note, and timing while removing 31 reviewed future rows.
- At 406×800, native navigation, disclosures, content width, and route scroll
  reset passed. Setup navigation reaches asynchronously loaded import controls.
  Evidence and limitations live in
  `docs/qa/2026-08-30-desktop-native-boundary.md`.
- Six real SQLite store contracts and eight portability contracts pass on
  the final 0.3 source. Fresh original-bundle replay, repeated self-export merge,
  and restore preserve accepted source identity and passive records.
  `tests/helpers/behavior-store-contract.ts` also runs create/update/archive/
  restore, history, stale-write, and rollback through the production Supabase
  adapter. Ordinary clients enforce cross-user isolation. The local RLS smoke
  passes 92 checks. Synthetic accounts were cleaned up; no hosted data changed.
- The rich import fixture matches the production SQL atomic import and shared
  native plan. Comparison covers graph topology, status, Note, 60-second timing,
  histories, provenance, accepted-run idempotency, and no operational reminders
  before separate post-commit repair.
- The SQL restore contract exercises self-export/merge/restore with exact Keep
  preservation and reviewed future deletion. Mixed Keep/write fixtures verify
  metadata replacement, separately approved Notes, and partial schedule changes
  without rewriting a kept time entry. Historical self-export after a schedule
  change also passes. SQL fixes remain local until separately deployed.
- Final 0.3 native save, privacy, approved merge, re-export, and zero-create
  replay preview pass. Configuration history and existing passive Notes retain
  their IDs and content. Settings confirms zero operational reminder requests
  after the synthetic archived-history import.
- Shared token declaration maps and browser baselines preserve web and marketing
  styling. Native screenshots provide separate WKWebView evidence.

Offline launch and persistence passed through owner-assisted acceptance on
2026-08-31. The owner confirmed disconnecting networking, launching Cadence,
marking Cadence offline QA Completed, and preserving that decision after
quit/relaunch. The supplied screenshot shows Completed. A read-only SQLite
snapshot at 00:28:19 EDT independently confirmed the saved decision and its
00:26:04.205 mutation, with valid integrity and no foreign-key failures. The
running process started at 00:26:20, after that decision. The reopened native
UI retained Completed before cleanup. Network disconnection was owner-confirmed,
not independently observed.
Ticket 111 is complete locally. Evidence:
`docs/qa/2026-08-30-desktop-lifecycle-release.md#offline-launch-and-persistence-passed`.

Activation routing validates product UUID targets and reads the exact owned
Occurrence outside the feed range. Shared row semantics cover archived, past,
resolved, and future targets. Focused tests and the real SQLite contract pass.
The owner clicked a native product notification after the app quit. Before any
agent launch, Cadence showed the intended 22:41 Occurrence expanded and focused;
the earlier 22:30 row remained collapsed. Tab moved to the target's Track Time
control. Final-product fully quit delivery is also verified. A DOM regression
confirms repeated activation focus and preserves focus during ordinary refresh.
Evidence: `docs/qa/2026-08-30-desktop-lifecycle-release.md#product-notification-click-passed`.

Product now refreshes at the profile's next local midnight, with DST-aware
calendar scheduling and timezone-change cleanup. Product tests verify Needs
decision regrouping and reminder repair before the minute poll. Wake/resume
event tests cover the existing native event drain. Actual system sleep/wake
passed on 2026-08-31: OS logs recorded sleep at 00:17:30 EDT and wake at 00:17:32.
SQLite recorded planning at 00:17:32.668 and coverage at 00:17:35.252, before the
next minute poll and GUI inspection. Settings showed Allowed permission,
complete zero/zero coverage, and no errors without selecting Refresh. This
proves automatic post-wake reconciliation without distinguishing the wake and
resume callbacks. Tickets 111 and 112 are complete locally.
Evidence: `docs/qa/2026-08-30-desktop-lifecycle-release.md#system-sleep-and-wake-passed`.

The registry marks implemented intents using shared semantic tests, real adapter
contracts, and representative native workflows. Final WKWebView Escape dismissal restored launcher focus; Tab, Return,
and Space exercised representative navigation and form opening.
Real updater/recovery acceptance passed through the public preview feed.
Both versions use SQLite schema 6, so shipped-migration testing is not applicable
to Ticket 113. Native rollback tests remain current evidence. The first future
schema-changing update must upgrade an older installed version through the real
updater after a protected database backup.

Ticket 115 has confirmed Apple Developer Program access. Developer ID signing,
notarization, stapled app/DMG verification, quarantined notarized-DMG Gatekeeper
acceptance, and installed acceptance on the current Apple Silicon host remain
open, not passed. The owner deferred macOS 14 runtime acceptance on
September 27 without changing the compiled minimum. Record each candidate's
exact tested macOS version and build. Marketing must not claim notarized or
generally available distribution before Ticket 115 passes, or compatibility
with any untested macOS version.

## Verification boundary

`node scripts/check-interactions.mjs --desktop-release` verifies declarations
and references, not behavior. Preview candidate-building checks remain separate
and do not weaken Ticket 115's Apple validation. The strict production check
passes updater configuration, tools, and all 64 applicable interactions, then
stops on the unavailable Developer ID and notarization inputs.

Query the current pending desktop work without maintaining another inventory:

```bash
jq -r '.interactions[] | select(.platforms.desktop.applicability == "applicable") | [.id, .name, .platforms.desktop.status, (.platforms.desktop.follow_up // "")] | @tsv' interaction-registry.json
```


## Category controls (Tickets 123–124)

Tickets 123–124 share CategoryPanel and BehaviorList between web and desktop.
The SQLite manageCategories command preserves configuration history and applies
mutations with outbox records atomically. Native category creation, rename,
description edits, ordering, filtering, sorting, cancellation, confirmed deletion,
and restart passed in the isolated Category QA app on 2026-09-05. Shared DOM and
real SQLite checks are recorded in the ticket QA note. Hosted rollout and release
publication remain separate.

## Day-progress and Calendar context (Tickets 133–137)

Web and desktop now consume `DayProgressTimeline`, the same layout/context
resolvers, and the versioned event snapshot. Shared synthetic DOM evidence and
native cache contracts establish local implementation. Installed preview.36
passes same-account reconnect, selection, refresh, disconnect/cache cleanup,
preview/details focus return, source links, and tracking-row preservation.
Preview.37 adds the reviewed callback-message correction and restarts with
Calendar context. Installed offline restart preserves cached events with stale
labels; Wi-Fi recovery is verified. The four-state CPU comparison is recorded.
Preview.38 passes live wrong-account rejection. Preview.40 passes protected
there-and-back account switching,
secondary Calendar isolation/cleanup, and primary data restoration at the documented
timestamp precision. Installed future-range extension passes. An isolated WKWebView
app renders the production shared Timeline and passes two-day all-day dismissal and
restoration, repeated-DST-hour labels, preview/details, Escape, and visible focus
return. This bench does not exercise the desktop service lifecycle. Dense/overnight
native fixtures and multi-day resume remain open.
The interaction registry records implemented controls separately from Ticket 137
release acceptance. Marketing has no runtime change; native mobile remains deferred.

## Connector expansion (Tickets 233–241)

Implemented and independently verified locally through Ticket 240 at `40b1dc2`.
Evidence includes source, synthetic fixtures and native cache unit tests; it does
not establish installed application behavior. In linked-account mode, desktop uses
the same Settings library and Timeline components and calls hosted Outlook,
iCloud, and Hevy brokers with its Supabase session. Outlook consent uses the
existing external-browser and opaque Keychain-state pattern. iCloud and Hevy
credentials are posted once to the hosted service and never stored on the Mac.
Per-source disposable caches stay outside `cadence.sqlite3` and user-created
backups. Disconnect, sign-out, and account switching clear them. Local mode shows
connectors as requiring a linked account. There is no EventKit bridge. Installed
acceptance remains open; Ticket 241 records that gap without claiming release.
Microsoft/Apple/Hevy live access, Microsoft
publisher verification and deployment remain unverified. Hevy requires Pro and
scans at most 500 workouts globally even for today; count stability is not an
atomic snapshot. Each source requires its own default-off Daily Brief disclosure.
Source timing never automatically completes a Behavior.

Decision D28 (November 10, 2026) plans connector completion under Tickets 310–324. Ticket
319's sync rule, label and reconcile call are implemented in source
(`packages/core/src/resolvers/account-sync.resolver.ts`, `apps/desktop/src/local-timeline.service.ts`,
`apps/desktop/src/calendar/use-connectors.ts`) but not in a published Mac build, and the
hosted feature is off, so the sentence above still describes the Mac. Mac impact, linked
mode only:

- Ticket 319: a sync merge rule for a connector completion and a manual mark on the same
  Occurrence, the "From Hevy" label read from the synced status event, and a reconcile
  call through the hosted broker. Published 0.1.9 stops syncing on that collision, so a
  Mac build with Ticket 319 ships before the hosted feature turns on.
- Ticket 320: source links and source matches sync read-only at account sync contract
  5 into SQLite schema 24, so a linked Mac lists workout times offline, as the web row
  does. Implemented in source (`apps/desktop/src/local-timeline.service.ts`,
  `apps/desktop/src-tauri/migrations/0024_connector_completion_records.sql`); not in a
  published Mac build. Older Macs (contract 4 and below) receive neither kind.
- Tickets 330 and 444: a linked Mac edits Connectors → Hevy in Behavior settings and Create
  behavior through the hosted link route (`apps/desktop/src/calendar/source-links.ts`).
  Links stay hosted records; the Mac runs account sync before a save, so a Behavior made
  on the Mac exists on the account, and after it, so SQLite receives the link. Local mode
  shows no control.
- A Mac schedules Behavior reminders locally and learns of a connector completion when
  it syncs. A reminder can still fire for a logged workout while Cadence for Mac is
  closed.

Local mode: not applicable; it has no connectors.

## Travel implementation — Tickets 162–165

`apps/desktop/src/product.tsx` uses the shared Settings and Timeline travel
presentation. `INT-TRAVEL-001` through `INT-TRAVEL-007` in `interaction-registry.json`
own the implemented intents; Ticket 215's toggle, Home, usual travel and Behavior
Where use the shared Settings panel and Behavior form, SQLite migration 0018 and the
account synchronization contract. Ticket 216's completion places (`INT-PLACE-001`
through `INT-PLACE-010`) use the shared panel, marker control and Behavior line over
SQLite migration 0020, the native `commitPlaceLabels` command and the account
synchronization contract; installed CoreLocation acceptance stays open. Desktop map links always open Apple Maps; the existing design catalog owns the Settings and Calendar
bench evidence. `apps/desktop/src/travel.ts` permits hosted estimates only for a
linked, synchronized online account. Local location preferences and tracking work
offline. Foreground Core Location is implemented in `native/location.m`. Ticket 165
adds the fixed-URL `open_location_settings` command behind Open Location Services
(`INT-TRAVEL-007`) and signs production builds with the Hardened Runtime location
entitlement.

Settings reads permission through the separate `location_permission` native
command, which returns only authorization state and never requests coordinates or
a prompt. The foreground-position command and Timeline location reads remain
separate; a position timeout does not change the displayed OS grant.

Native storage tests pass 108/108. Web/desktop builds and synthetic desktop/390px
UI checks pass. Those checks do not establish installed permission, restart,
account-switch or navigation acceptance. Ticket 165 keeps those gates open in
`docs/qa/travel-release.md`. Signed Cadence for Mac 0.1.3 was published October 22,
2026 (Tickets 115, 178 and 181); the manual macOS location permission path is handled
under Ticket 165.


Ticket 280 adds native leave reminders on a linked Mac: a Mac-only planner over the
shared departure model, `cadence.leave.` identifiers outside Behavior reminder coverage,
and activation into the event's drawer through `DayProgressContext.openEvent`. Web uses
the hosted job and web push instead (Tickets 277 and 278). Details are in
`docs/DESKTOP_BUILD.md`, "Leave reminders (Ticket 280)". Installed acceptance waits for a
dev-signed build.

Ticket 240 mounts `IcloudCalendarPanel` in the linked Settings library and
consumes the hosted 1.1 snapshot through `calendar/icloud-calendar.ts` and
`calendar/use-connectors.ts`. The disposable iCloud cache binds account,
generation, selection revision, range, timezone and display choices. Logout,
account switch, disconnect and permission withdrawal clear source context.
Daily Brief reuses the hosted, separately consented projection. Installed
Keychain/cache behavior and live Apple access remain unverified; no native
EventKit or local-calendar permission exists.

Ticket 240 review correction: web and desktop retain a known failed or incomplete
refresh warning across cache hits until a complete read succeeds. Desktop cold
opens verify the provider before treating a saved snapshot as current. The shared
rule also applies to Outlook and Hevy desktop snapshots. No native schema changed.

## Hosted client access (Ticket 227)

OAuth consent and Connected apps are web-only in v1. Grants live on the hosted
account, so desktop implementation is not applicable. Manage access in the web
Settings screen. Linked desktop data becomes readable after synchronization;
account-free local data never reaches this server. Marketing and future mobile
are not applicable to this ticket. The interaction registry and design-system
surface catalog carry the same platform decision.

## Sub-behaviors (Ticket 349)

Cadence for Mac has tracking parity for sub-behaviors in local and linked mode:

- Behaviors: the shared `BehaviorCreateSection` gets `parentOptions`, and the shared
  `BehaviorList` runs with `subBehaviorsEnabled`, `createAction` and the local
  `reorderAction` (`apps/desktop/src/behaviors-screen.tsx`,
  `apps/desktop/src/local-actions.ts`). Detach and attach use the local update action.
- Timeline: the local `parentSlotStatusAction` reaches `DayProgressTimeline` and Needs
  decision, so routine rows, bulk marks and Semantic Zoom work as on the web
  (`apps/desktop/src/timeline-screen.tsx`).
- Parent schedules: SQLite schema 32 and account sync contract 13 carry named times, selected slots, and empty parents. The shared Timeline renders singleton steps directly.
- Original links: SQLite schema 28 and account sync contract 9 (`docs/DESKTOP_DATA_MODEL.md`,
  "Sub-behaviors (Ticket 349)").
- Registry: `INT-BEHAVIOR-039` to `INT-BEHAVIOR-045` and `INT-TIMELINE-025` to
  `INT-TIMELINE-027` are implemented for desktop.
- Evidence: `tests/desktop-sub-behaviors.test.ts`, shared DOM tests and `cargo test`.
  Installed acceptance on a dev-signed build is still open.
- Daily Brief routine moves: the Mac renders the shared `BriefMoveLines`, so a routine
  line reads with the routine's title and Yes, Other time, Undo, Accept all and Undo all
  go to the hosted answer route with the Mac session (`apps/desktop/src/daily-brief.ts`).
  The server reads `routine` from its stored line; the request carries only the
  proposal. Each applied answer asks account sync to pull every moved step, and the
  local Timeline groups the steps at the moved time again. A routine line offers no
  "set length", because its length is the steps' sum. Evidence:
  `tests/desktop-brief-routine-moves.dom.test.tsx`, `tests/desktop-occurrence-moves.test.tsx`.
- SQLite 0028 keeps opportunities out of routines: triggers refuse a child of an
  opportunity parent and turning a Behavior with children (or a child) into an
  opportunity, as hosted `20261122020000` does. Sync apply writes stored children
  first, so a batch that detaches a step and flags its old parent applies cleanly.

## Alongside (Ticket 363, D33)

Cadence for Mac shows the alongside setting in local and linked modes behind two gates:
the build switch `VITE_CADENCE_ALONGSIDE=1` (`apps/desktop/src/alongside.ts`; release
and preview builds force it empty and the signing check refuses it, so published builds
stay dark until the owner turns it on in Ticket 365), and on a linked Mac the server's
`CADENCE_ALONGSIDE`, read from `GET /api/behaviors/alongside`. While the server answers
`enabled: false` the Mac hides every alongside surface for that account. Without the
switch the Mac renders exactly as before.

- Behaviors: the shared `BehaviorForm` field "Can be done alongside other things"
  (create and edit) through `BehaviorList` `alongsideViews` and `BehaviorCreateSection`
  `alongside`. The local actions read the field (`readAlongside`) and write it through
  the DataStore with a configuration revision. A linked Mac's current guess shows with
  one tap to accept, and a guessed Where shares the Where suggestion line
  (`createLocalPlaceLabelClient` `whereGuesses`). Since Ticket 383 the line shows, and
  Dismiss works, whether or not Completion places is on, as on the web; SQLite schema 30
  and account sync contract 11 carry the dismissal (`docs/DESKTOP_DATA_MODEL.md`,
  "Guessed Where dismissals"). Local mode has no guess.
- Timeline: the "Alongside" label (and "Alongside (guess)" for a linked Mac's guess),
  overlap cues under the same-place rule, and the row question "Done alongside other
  things? Yes · No" after a Completed mark, through `attachTimelineAlongside` and the
  local `markDetailActions.alongside` (`apps/desktop/src/local-timeline.service.ts`,
  `apps/desktop/src/local-actions.ts`). The facts come from
  `@cadence/core/services/alongside-facts`, the web's builder.
- Local mode has no model guess: an unanswered Behavior reads as not alongside and no
  row asks. The person's answer and local completion place labels still apply.
- Daily Brief: the Mac asks for `alongside_question_v1` and answers on
  `/api/advisor/brief/alongside` with its session; the answer arrives by account sync.
  Pairing lines are move lines and render through the existing move transport.
- Data: SQLite schema 29 and account sync contract 10 (`docs/DESKTOP_DATA_MODEL.md`,
  "Alongside answer"); schema 30 and contract 11 for guessed Where dismissals while
  Completion places is off (Ticket 383). Guesses stay in memory only.
- Portability: exports, BehaviorLog import and restore carry the stored answer with the
  switch on.
- Evidence: `tests/desktop-alongside.test.ts`, `tests/account-sync.resolver.test.ts`,
  `tests/sql/behavior-alongside-smoke.sql` and `cargo test`. Installed acceptance on a
  dev-signed build is Ticket 365.

