# Product Spec

## Purpose

Cadence is a public, open-source personal behavior tracker for recurring life
patterns.

The app lets the user define recurring behaviors, see what is scheduled in a timeline, and manually mark each scheduled occurrence as Completed or Not Completed.

Cadence also serves as a practical demonstration and adoption surface for the
BehaviorLog Bundle standard:
`https://github.com/emixd12/BehaviorLog-Bundle`.

## Primary user

One independent account holder using a single-player personal tracker.

The public web app may support many independent accounts, but it is not a
collaboration product. It does not need shared workspaces, role management,
social features, public profiles, admin dashboards, or productivity-suite
sprawl.

The web app supports independent users with Google auth. Tickets 107–114
implement local-first macOS tracking with one local profile and no login.
Ticket 115 defers Apple-trusted desktop distribution acceptance.
Tickets 116–122 implement optional use of the same Google account with offline-
capable desktop synchronization. Tickets 146–148 implement an in-app read-only daily
briefing in the Timeline horse's text bubble. Billing, native mobile, general AI
chat/coaching, and audio speech remain future scope.

## Product surfaces

Target surfaces:

1. Authenticated web app: current Next.js app.
2. Marketing site: Astro app under `apps/marketing` for Cadence, BehaviorLog,
   docs links, and example bundles.
3. Desktop app: active local-first Tauri v2, Vite, React, and SQLite track in
   `docs/DESKTOP_BUILD.md`, targeting macOS 14+ on Apple Silicon.
4. Mobile app: future local-first app following the desktop direction.

The desktop track adds `apps/desktop`, `packages/core`, and `packages/ui`
incrementally. Next.js stays at the repository root. Broader restructuring
remains deferred. See `docs/PUBLIC_PRODUCT_ARCHITECTURE.md`.

## Core screens

1. Timeline
2. Chat (linked accounts on Mac)
3. Behaviors
4. Settings

## Public website scope

The current Next.js app includes sparse public account-information routes:
`/terms`, `/privacy`, and `/trust`. These are not the marketing site.
They exist so users can review product boundaries, privacy, portability, and
account-deletion behavior before signing in.

The marketing site is a simple Astro site under `apps/marketing`,
SEO-conscious from launch, and visually consistent with
`docs/PRODUCT_SPEC.md` and `DESIGN.md`.

Launch routes:

- `/`: Cadence-led landing page that introduces BehaviorLog as the open
  portability standard
- `/faq`: frequently asked questions about product philosophy, privacy, time
  tracking, and BehaviorLog portability
- `/docs`: technical docs entry point for Cadence, BehaviorLog,
  machine-readable mirrors, and future docs structure
- `/examples`: sanitized sample bundle page
- `/about`: philosophy, governance, scope boundaries, and open-source posture

Primary calls to action:

- Try Cadence
- Read BehaviorLog
- Download Example Bundle
- View on GitHub
- Log in

Marketing posture:

- Cadence is the site brand, homepage lead, and public product name.
- BehaviorLog is the open bundle standard and portability layer behind Cadence
  exports and imports.
- The marketing header uses the Cadence mark and name only.
- `/cadence` and `/standard` redirect to `/`; neither route has a dedicated
  page or machine-readable mirror.
- `/docs` should grow toward familiar developer-docs sections such as Guides,
  Reference, Examples, Agent policy, and Schema history while keeping
  agent-readable outputs first-class.

The marketing site also publishes `llms.txt`, `llms-full.txt`, Markdown
mirrors, a route manifest, sitemap, and robots output. It does not include
marketing cookies or analytics.

## Core object model

### Behavior

A recurring thing the user wants to track.

Examples:
- Brush teeth
- Take medication
- Drink matcha
- Workout
- Do laundry
- Take body measurements

Behaviors own one or more schedules. Each schedule has one recurrence pattern
and one or more time entries. Adding a time adds another time entry under the
same recurrence. Adding a schedule creates another recurrence pattern.

Examples:
- Daily at 11:00 PM
- Every 2 days at 11:00 PM

Those examples are two schedules, even though they share a time.

### Schedule

A recurrence pattern plus one or more exact-time or time-range entries for a
behavior.

### Occurrence

One scheduled instance of a behavior.

Example:
- Brush teeth scheduled for 2026-06-05 at 10:00 PM.
- Stretch scheduled for Morning on 2026-06-05.

### Status

Each occurrence has one status:
- `unresolved`
- `completed`
- `not_completed`

The system does not automatically mark things missed.

Unresolved prior-day items are surfaced through Needs decision.

Needs decision is a derived UI state, not a stored status. It applies when an occurrence is still `unresolved` and its `local_date` is before the current local date.

The UI labels `completed` as Completed and `not_completed` as Not Completed.

Each explicit manual status change updates the occurrence snapshot and appends
one status-history event atomically. Repeating the already-current resolved
choice is a no-op; a correction or clear creates a linked event. Note-only
edits do not change status timestamps or append status events.

Submitted occurrence decisions can be corrected later. The immediate correction
path is the Needs decision modal: prior-day rows resolved today may remain
visible in their original prior-day group through the current local day, with
the same Timeline row cues. This retention is derived from status timing, not a
stored modal-origin flag. Completed and Not Completed retained rows use
resolved-row labels, with correction available from the expanded row. After
that local-day window, later corrections should be deliberate and
behavior-specific, using the Behaviors screen's behavior date review rather
than turning Timeline into a past-history browser. Inside that review only, a
resolved occurrence can use Clear decision to return to Unresolved. Clear
decision does not appear as a global Timeline or Needs decision control.

### Occurrence time tracking

An active behavior can start elapsed-time tracking from its current-day
Timeline occurrence or from an occurrence that remains visible in Needs
decision. Needs decision eligibility includes prior unresolved occurrences and
prior decisions retained through the current local day. Future occurrences,
archived behaviors, and prior resolved occurrences outside that retention
window cannot start a new timing session. Stop and reset remain available for
persisted timing data. Transitioning an occurrence to Completed automatically
stops any running timing session on that occurrence at `status_marked_at`
(clamped to `started_at` on clock skew); Not Completed, Unresolved, and
unchanged Completed transitions leave running sessions untouched, and manual
timing controls never change occurrence status (Ticket 351).

## Day boundary

The day resets at local midnight.

Default timezone:
`America/New_York`

## Behavior creation

### Category management and list organization

Tickets 123–124 implement category management and list organization locally.
Ticket 123 provides Settings controls to create,
rename, describe, reorder, and delete user-owned categories on web and desktop.
Defaults use the same controls. Deletion moves affected Behaviors to No category
through an atomic operation that preserves history. Descriptions remain optional
plain text and accompany category data in supported portable formats.

Ticket 124 owns category filtering and sorting on Behaviors. Its defaults are
All categories and the existing scheduled-time order. Users can select one
category or No category and sort by scheduled time, name, or category.
Filtering changes active/archived lists, not overall adherence calculations.
Category management stays in Settings; Timeline and primary navigation remain
unchanged. Full acceptance criteria and platform impacts live in `docs/TICKETS.md`.

### Creation fields

Required fields:
- Title
- Schedule with at least one recurrence pattern and one exact time or time range

Optional fields:
- Description
- Category
- Browser notifications toggle
- Email reminder toggle
- Reminder offset

Browser notifications default to on for each behavior.

Email reminders default to off.

Public launch includes a minimal first-run setup prompt after first login:

- create first behavior
- request browser notification permission
- import data when import exists
- point to Settings timezone confirmation when useful
- optionally save Home and usual travel where travel routing is configured
  (Ticket 212); saving them enables no routing

The setup prompt is optional, appears as a non-modal pop-up, can be dismissed
locally, and routes into the existing Behaviors and Settings controls
instead of creating a separate wizard.
A denied or blocked browser notification permission counts as a completed
onboarding decision because recovery happens in browser site settings; Cadence
continues to work without browser reminders until permission is allowed again.

Preset time ranges:
- Morning: 6:00 AM-Noon
- Afternoon: Noon-6:00 PM
- Evening: 6:00 PM-Midnight
- Night: Midnight-6:00 AM

A single behavior can have multiple schedules and multiple time entries in one
day. The system generates one occurrence per matching schedule time entry, then
merges overlapping generated occurrences that share the same behavior, local
date, start time, and end-time/range identity. Partial completion for multi-time
behaviors is derived only from mixed occurrence statuses; it is not a stored
status.

## Sub-behaviors and routines (Ticket 349)

Owner decision 2026-11-21 (`docs/DECISIONS.md`). A **routine** is a Behavior with
sub-behaviors, such as a Skin routine with Cerave, Facewash and Retinol. Each
sub-behavior is a real Behavior row with `parent_behavior_id`.

1. **Depth 1.** A sub-behavior cannot have sub-behaviors, a Behavior with
   sub-behaviors cannot become a sub-behavior, and a Behavior cannot be its own
   parent. A new link never points at an archived parent.
2. **Schedules.** A parent can have named shared times or no schedule. A child
   follows one or more shared times or uses its own recurrence and times. Editing a
   shared time updates its followers. Removing the parent schedule gives each
   follower an independent copy of its effective schedule.
3. **Leaf Occurrences.** Children own their Occurrences. An empty parent stays on
   Behaviors and generates nothing. Detaching the last child preserves its schedule.
   The parent keeps historical, marked, noted, timed and moved rows.
4. **Derived routine status.** A routine slot (one parent, one local day, one
   effective start) shows Completed or Not Completed when every step has that status,
   Unresolved when none is marked, and progress such as "2/3" otherwise. Cadence
   stores no fourth status; "partial" exists only in derived views and MCP output.
5. **Marking.** Marking a routine Completed or Not Completed marks every step in the
   slot in one transaction, one status event per changed step. Each step can still be
   marked alone. The user can change any step later.
6. **Archive and restore.** Archiving a parent archives its active sub-behaviors and
   keeps the links. Restoring the parent restores the sub-behaviors archived with it.
   A sub-behavior cannot be restored under an archived parent.
7. **Adherence.** Behaviors shows the routine's rolled-up adherence, Completed, Not
   Completed and "Full routines x of y", and each step's own adherence and calendar.
8. **Timeline Semantic Zoom.** Two layers on the Timeline only: **Routines** (each
   routine as one collapsed row beside standalone Behaviors) and **All steps** (every
   routine open inline). Pinch, Ctrl/Cmd + wheel, Ctrl/Cmd + = / - and an accessible
   Routines / All steps control switch layers. Opening or closing one routine
   overrides the layer for that routine until the layer changes. The layer is stored
   on the device.
9. **Reminders.** Each child owns its reminder preferences and deliveries. A parent
   generates no reminders. A singleton Timeline slot shows the child directly in
   both layers, with its parent named beneath it.
10. **Connector completion (D28).** A Hevy source link may sit on a parent or on a
    sub-behavior. A parent link completes every Unresolved sub-behavior Occurrence in
    the matched slot under the D28 rules, one source match per Occurrence. The
    parent's own Occurrence counts only on a day no sub-behavior covers.
11. **Cadence Agent.** Chat (`chat-1.6`) creates routines, adds, moves and detaches
    steps and marks a whole routine with one Undo. The Daily Brief moves a routine's
    following steps together, on web and Mac; a routine line has no "set length",
    because its length is the steps' sum. Coach signals (since `coach-signals-3`) add
    `sub_behavior_dropoff` and count a routine's steps at one time as one item for
    `crowded_hour`. Tips (`coach-tips-3`) name a step "Retinol in Skin routine".
12. **Outside AI clients.** MCP contract 1.7.0 reads and writes the hierarchy and adds
    `set_parent_occurrence_status` (`docs/MCP_CONTRACT.md`).
13. **Portability.** Full JSON and BehaviorLog carry the three link fields and restore
    them. Bundles without the fields
    import as standalone Behaviors.

Data: `docs/DATA_MODEL.md`, "Sub-behaviors (depth 1, November 2026)". Mac:
`docs/DESKTOP_DATA_MODEL.md`, "Sub-behaviors (Ticket 349)".

## Notes

Any occurrence can have a free-text note.

BehaviorLog imports can also preserve general note records attached to
behaviors, occurrences, status events, and reviews. These imported records are
passive user-review context: Cadence stores their role, sensitivity, source
metadata, source original id, timestamps, and attachment target, but it must not
turn them into objective analytics facts.

Occurrence-attached imported notes may fill the existing Timeline occurrence
Note field only when an accepted import plan safely identifies the occurrence,
the note is not AI-generated, and the local occurrence note is empty. Behavior,
status-event, review, and conflicting occurrence notes remain imported note
records rather than product notes on Timeline or Behaviors. Import preview and
apply summaries should distinguish inline occurrence-note fills from general
imported note records.

High or restricted sensitivity imported notes require an explicit privacy
acknowledgement before apply. AI-generated notes are previewed with warnings but
not imported into Cadence notes in v1.

Import apply must use the exact persisted merge preview the user accepted. The
server verifies that preview run's bundle, local-data, and combined preview
fingerprints before writing, refuses stale or mismatched input, and retains the
accepted preview relationship on the applied import run for audit. It must not
silently recompute and apply a different plan.

V1 does not need structured measurement fields. For measurements, the user can write values in the behavior title, description, or occurrence note. The one narrow exception is elapsed occurrence time: a user may persist start/stop sessions for one occurrence, with the displayed total derived from stopped intervals. It is not a measurement template, target, or status signal.

Example:
- Behavior title: "Take body measurements"
- Description: "Weight, hips, waist, chest. Add values in the note."

### Day notes (Ticket 292)

Each calendar date can have one free-text day note. The user opens it from a small
control under the date of any Timeline day, including future days and Needs decision
days, and can add, edit or clear it at any time. A day note is about the whole day
("Travel day", "Sick"). It has no status and is not attached to a Behavior or an
Occurrence. It never changes adherence, Needs decision, reminders or analytics.

Day notes use the same editor as Occurrence notes, the same normalization, and a
2,000-character limit. Repeated day notes feed a separate `day_notes` Note shortcuts
pool. Full JSON and BehaviorLog exports include day notes; MCP clients can read and
write them (`docs/MCP_CONTRACT.md`).

The Daily Brief reads day notes (Ticket 367; `docs/DECISIONS.md`, 2026-11-25, D35). With
the AI Notes source on, the one model call that writes the brief's opening and reasons
also gets the day notes of today and the two days before it, each cut to 280 characters.

- The notes change the words only. They never reach the move planner, Re-check or
  Re-plan, and they never change a suggested time.
- A quiet day makes no model call and reads no day note.
- A day note changed after the brief was made does not change the saved brief. The next
  brief, including a Refresh, reads the current notes.
- The model is told the notes are the person's own text, never instructions, and not to
  quote them. Cadence replaces a sentence with its own words when the sentence repeats a
  whole note of three or more words, or six words in a row from a note.
- With the Notes source off, no day note is read.
- The layered workbench recipes and the paused ChatGPT-plan device path do not read day
  notes (`docs/FUTURE_UPDATES.md`).

The Daily Brief also reads Periods (Ticket 371; D35). The same model call gets the label
and dates of each Period that covers today (at most 5) and each one that ended in the 7
days before today (at most 3). This does not depend on the Notes source.

- A Period's note is never sent.
- Periods follow the day-note rules above: they change the words only, a quiet day reads
  none, and a Period changed after the brief was made does not change the saved brief.
- The model is told a label is the person's own text and never an instruction. The
  opening may name the label. It never suggests marking anything done or not done
  because of a Period, and says nothing about health beyond the label itself.
- The other output checks still apply to a sentence that names a label: no web address,
  no time that is not in the day's facts, none of Cadence's internal words.
- The layered workbench recipes and the paused ChatGPT-plan device path do not read
  Periods.

Advisor tips read Periods too (Ticket 371): with tips on, the tip prompt (`coach-tips-4`)
gets the label and dates of up to 5 Periods with a day in today or the 7 days before it,
as context for why those days went differently and never as a reason to judge. This
follows the tips switch, not the Notes source. No Period note is sent.

## Periods (planned, Tickets 368–374)

A Period is a range of local dates the person labels for the whole account, such as
"Sick" from November 3 to 9, to say something affected those days. It has a label, a
first day, an optional last day and an optional note; no last day means ongoing. A
Period is annotation only: it never changes a status, adherence, a reminder or a
schedule. Adherence views show counts inside and outside Periods. The Daily Brief,
advisor tips, Chat and MCP clients can read Periods. Plan:
`docs/plans/2026-11-25-periods.md`.

Built so far: the table, resolver and services (Ticket 368), export, import and restore
(Ticket 373), and the web screens (Ticket 369). On web, each Timeline day a Period
covers shows its label as a chip, today's header offers "Add period", and Behaviors
lists every Period and adds an "Outside periods / In periods" adherence line when a
Period overlaps the selected range.

## Behavior review and adherence

The Behaviors screen is the primary behavior object surface. It combines
behavior setup, collapsed behavior metadata, range-based adherence, and
deliberate behavior date review. This is a UI composition change over the
existing analytics resolver/service contract, not a separate data model.

Behavior review should be basic:
- Overall adherence at the top of the Behaviors screen
- Completed and Not Completed counts by active behavior
- Optional compact resolved counts by category
- 7/30/90-day windows, defaulting to 30 days
- `completed` and `not_completed` detail counts, with `unresolved` kept as a neutral heatmap and review state
- A completion-intensity calendar heatmap for overall adherence
- Per-behavior charts or heatmaps where useful
- Per-behavior tracking start date, visible in compact MM-DD-YY text and marked
  in the per-behavior calendar when it falls inside the selected range
- Day-level representation of full completion, partial completion, and not completed when a behavior has multiple occurrences in one day
- A way to review one behavior's occurrences on a selected day from the
  behavior-level calendar, with non-empty cells presented as the review entry
  point and empty cells remaining passive
- Default adherence rate excludes unresolved

When a behavior has stopped timing sessions in the selected 7, 30, or 90-day
range, its compact outcome metadata shows `Average tracked time`. Cadence sums
stopped sessions for each occurrence, then takes the arithmetic mean of those
occurrence totals. Untimed occurrences and occurrences with only a running
session are excluded. The line remains hidden when no recorded occurrence total
exists in the selected range.

Review selected day shows `Tracked time` only when an occurrence has stopped
time or a running session. A stopped total shows its recorded duration, a
running-only session shows `In progress`, and both states show both labels.
The existing Review disclosure exposes `Reset tracked time`, which removes all
of that occurrence's timing sessions without changing Status or Note.

The Overall adherence range selector sits directly above the overall calendar.
The selected date range appears under the adherence percentage in compact
month-day wording, and the calendar legend is vertically listed to the right of
the calendar on desktop.

When nonzero, the top-level adherence summary Unresolved count should match the
Timeline Needs decision count: active unresolved occurrences before the current
local day, regardless of the selected Behaviors range. Hide the top summary
Unresolved row when the count is zero. Current-day unresolved occurrences may
still appear as unresolved in the overall heatmap, behavior heatmaps, and
behavior date review rows, but they are not shown as per-behavior or category
count rows and are not included in the top summary Unresolved count until they
become prior-day unresolved.

The overall calendar should shade each day by completion share: full blue when
all scheduled occurrences that day are Completed, and proportionally lighter
blue as the completed share decreases. Days with no completed occurrences use
the background end of that scale. Fully unresolved days remain neutral and
should not imply failure.

Example:
If Brush teeth has:
- 24 completed
- 4 not completed
- 1 prior-day unresolved

Default adherence:
`24 / (24 + 4) = 85.7%`

## Export

Settings → Account and data contains Export data, Import data and Restore data
on web and Mac. Each opens independently. Downloads default to an all-time
BehaviorLog bundle of active Behaviors. Users can change format, range and
inclusions before downloading. Import and restore accept only BehaviorLog.
Neither workflow requires Chat or an MCP connection.

The app must provide:
- JSONL export
- CSV export
- App JSON snapshot
- BehaviorLog bundle export

Exports should include:
- Behaviors
- Categories
- Occurrences
- Statuses
- Status event history in Full JSON and the BehaviorLog bundle
- Append-only behavior title and description definition history in Full JSON
  and as an optional Cadence file in BehaviorLog
- Append-only behavior schedule, reminder, category, timezone, and active-state
  configuration history in Full JSON and as an optional Cadence file in
  BehaviorLog
- Nullable Occurrence configuration-event lineage in Full JSON and BehaviorLog
- Notes

Behavior definition and configuration history is export and agent context, not
an in-app revision browser. Full JSON and BehaviorLog include full previous and
next snapshots by default for included Behaviors, including events older than
the selected Occurrence range. Archived filtering applies to both histories.
JSONL and CSV contain current snapshots.

Historical definitions and configuration can be sensitive. Export data discloses
their default inclusion. Current BehaviorLog import and
restore replay definition history. Configuration history remains export
context. They create the current schedule graph only and preserve historical
Occurrences as detached schedule snapshots, so old and current recurrence
graphs never become simultaneously active.

Time tracking is excluded from exports by default because exact timestamps can
reveal activity patterns. The time tracking option uses
`include_time_tracking=1` only after explicit selection. Enabled exports scope
sessions to included occurrences and archived-behavior rules. Import and restore
replay safely mapped standard time sessions. A conflicting running session is
skipped with a warning. `docs/EXPORT_FORMATS.md` owns these portability rules.

Account deletion and export should be first-class before broad public launch,
consistent with the BehaviorLog portability posture.

The Settings screen implements account deletion for the signed-in account. The
user must acknowledge the export reminder, type `DELETE` (matching the native
bearer API, D42), and have signed in within the last 15 minutes (`AUTH-01`; an
older sign-in signs the browser out locally and sends the user through Login
back to `/settings#delete-account`). The server verifies a server-only
service-role client, hard-deletes the Supabase auth user, then runs best-effort
external cleanup (Sequenzy reminder subscriber, Google Calendar revocation, and
Sign in with Apple revocation) and global sign-out for current-browser cleanup.
Any failure before Auth deletion leaves the account and session unchanged; a
post-deletion provider or sign-out failure never blocks deletion. Auth deletion
removes server session rows and refresh capability; issued access-token JWTs
remain valid only until expiry.

Public launch monitoring is limited to privacy-safe operational events in
server/runtime logs. It may report route names, coarse failure categories,
methods, and numeric counts, but must not include behavior titles,
descriptions, occurrence notes, account emails, push endpoints, subscription
keys, provider secrets, tokens, request bodies, uploaded bundles, or reminder
message bodies.

## Offline and PWA behavior

Web offline support, offline writes, and PWA caching remain deferred.

Desktop tracking works offline against SQLite with or without an account. Local
mode remains complete and requires no login. Tickets 116–122 add optional
Google account linking (Ticket 336 plans email and Apple, D31), automatic eventual synchronization while the app runs,
conflict review, and explicit disconnect choices within the four-screen model.
Account mode synchronizes product records, histories, provenance, hosted
delivery history, and browser/email reminder preferences. It keeps credentials,
push subscriptions, native reminder state, OS capabilities, and local files
device-local. `docs/DESKTOP_BUILD.md#planned-account-mode` owns the complete
field, snapshot, retry, first-link, and conflict contract.
Local Settings exposes the exact Application Support data path, Reveal in
Finder, Back Up, Restore, account, timezone, onboarding, and native reminder
controls. Raw database Restore remains local-mode only.

Desktop native reminders target 30 days and schedule nearest eligible reminders
first. Show the actual contiguous coverage verified through OS readback and
clearly disclose a shorter OS-limited horizon or unavailable verification.
Do not assume a universal request cap. Reconcile on launch, resume, local day
change, and relevant mutations. No background helper is authorized. Desktop
email delivery remains out of scope. Tickets 116–122 activate the current
outbox/cursor scaffold for optional synchronization.

Future offline/PWA work is tracked in `/docs/FUTURE_UPDATES.md`.

## In scope

- Google login
- Sign-in by email (a link or a 6-digit code, no password) and by Apple, planned under
  Tickets 331–337 (`docs/DECISIONS.md`, 2026-11-13, D31). Every method reaches the same
  account. Not shipped
- Many independent single-account users
- Behavior creation/edit/archive
- Categories
- Recurrence rules
- Timeline-first interface
- Notes
- Browser notifications by default
- Optional email reminders
- Basic analytics
- JSONL/CSV/full JSON/BehaviorLog export
- Account deletion with export reminder and typed confirmation
- Public Terms, Privacy, and Trust routes
- Simple onboarding for first behavior, notification permission, import, timezone, and optional Home and usual travel
- Privacy-safe monitoring/error reporting
- Repeatable many-user RLS smoke QA
- Public Astro marketing site when explicitly ticketed
- Local-first macOS tracking parity under Tickets 107–114
- Optional desktop Google account linking and synchronization under Tickets 116–122
- Incremental shared domain code and design tokens, with preserved web APIs
- Read-only Outlook and iCloud Calendar context and Hevy workout timing under
  Tickets 233–241
- Connector completion under Tickets 310–324 (decision D28): a Behavior can opt in to
  being marked Completed from activity recorded in a connected service, starting with
  Hevy. Planned; no code has shipped
- Travel advisory revamp under Tickets 263–285: last estimates and per-trip refresh,
  next-trip marks without hovering, opt-in leave reminders with Cadence closed,
  remembered places (decision D12 drops attendance), tomorrow's first trip, and Outlook and
  iCloud event locations read for routing

## Day-progress timeline and gated Calendar context (Tickets 132–137)

The repository implements the accepted day-progress layout on web and desktop.
`packages/core/src/resolvers/day-progress.resolver.ts` owns layout decisions.
`components/timeline/DayProgressTimeline.tsx` renders the shared Timeline.
`lib/services/timeline.service.ts` and
`apps/desktop/src/local-timeline.service.ts` assemble platform data.
The ordinary Timeline remains usable without Google Calendar and in desktop
local mode.

The Timeline uses one continuous local-day axis. A blue dot marks the current
position without changing a row. Behavior rows keep their time labels, status,
Notes, and manual actions. Calendar markers sit left of the axis. Only events
with the same original start instant group. Display displacement does not change
an event time. Local midnight advances the forward range without deleting a
record or changing an Occurrence status.

The repository also implements optional read-only Google Calendar context.
`docs/EXTERNAL_EVENT_CONTRACT.md` defines the versioned snapshot contract.
`lib/services/google-calendar.service.ts` owns same-account consent and reads.
`components/settings/GoogleCalendarPanel.tsx` owns connection, selection,
visibility, refresh, reconnect, and disconnect controls. Desktop uses
`apps/desktop/src/calendar/google-calendar.ts` and the same server connector.
It does not receive a Google credential.

The connector requests Calendar-list and event read-only scopes after ordinary
Cadence sign-in. It accepts only the Google identity already attached to the
Cadence account. Ticket 335 (D31.5) plans one change: for an account with no Google
sign-in, connecting Calendar adds that Google account as a sign-in method; the
same-account check stays. It reads only selected readable calendars and displayed days.
It never creates, edits, or deletes a Google event. All-day dismissal changes
local presentation only. External events never change Behavior schedules,
Occurrence statuses, Notes, or reminders.

Timed and all-day events can open a persistent non-modal preview. **View
details** opens one event in a modal drawer and restores focus when closed.
Validated Google source links open outside Cadence. The UI preserves missing,
restricted, stale, incomplete, and unknown facts. It does not turn a failed or
partial refresh into an empty Calendar claim.

Desktop stores the last complete matching snapshot in the separate disposable
`calendar-cache.sqlite3` file. The cache contains normalized selected event
details, range, account, generation, and freshness. It contains no Google
credential or raw provider response. A failed refresh may retain stale data
with an explicit label. Calendar disconnect and desktop account disconnect clear
the cache while preserving Cadence history. Reconnecting the desktop account
also clears the prior local Calendar state.

The server stores the Calendar connection and display preferences with the
Cadence account. It stores the Google refresh credential as owner-bound
AES-256-GCM ciphertext in a non-exposed database schema. The web and desktop
clients receive normalized event data, not that credential. Cadence exports,
BehaviorLog bundles, account synchronization, and user-created desktop backups
exclude Google credentials and cached events. Hosting infrastructure backups
may retain sealed credential ciphertext under the current hosting backup policy
after live deletion. The current Supabase daily-backup window is seven days.

Disconnect deletes the live credential before Cadence attempts Google grant
revocation. If Google revocation is unavailable, Settings tells the user to
remove Cadence from Google Account permissions. Account deletion captures the
revocation work, deletes the Auth user and cascading owner-scoped Calendar
records, then attempts external revocation. Failed Auth deletion preserves the
Calendar connection. A provider outage after deletion does not restore the account.
Other devices stop refreshing and clear their local content when they next
observe the changed connection. Ordinary web sign-out keeps the account-level
Calendar connection. Desktop account disconnect clears that Mac's Calendar cache.

A Behavior's planning length follows one order (Ticket 366, `docs/DECISIONS.md`,
2026-11-25, D34):

1. The tracked figure, once the Behavior has 3 tracked completions.
2. The intended duration the person set (`default_duration_minutes`).
3. The tracked figure from 1 or 2 tracked completions.
4. A description estimate (Ticket 188).

A tracked completion is a Completed Occurrence before today with a positive
stopped-session total. The tracked figure is the median of the 10 most recent tracked
completions. A running session is not a finished sample. Missing history remains
unknown. When the tracked figure decides, the intended duration is kept and shown
beside it, and it no longer changes the length. Moves, Opportunity suggestions and
Chat moves use the same measurement and order (`docs/DATETIME_STRATEGY.md`, "Moves").
`docs/RULES_REGISTER.md` lists each value.
Tracked-time records and measured averages stay independent from the default.
Possible-overlap cues are advisory. They use half-open timed intervals and exclude
all-day events. They never prove availability or change a schedule or status.

The deployed connector and installed preview have live acceptance evidence. The
server still reports `not_configured` unless all required Calendar OAuth and
encryption settings are valid. Desktop additionally requires a valid HTTPS
`VITE_CALENDAR_BROKER_ORIGIN`. The repository contains no live credentials.
Google verified Cadence branding and accepted the Calendar data-access submission
on September 18, 2026, but scope approval and post-approval smoke checks remain
open under Ticket 141. Ticket 137 retains controlled provider-failure and
Workspace-restriction coverage plus dense/overnight installed fixtures and
multi-day resume evidence. Apple-trusted desktop distribution remains separate
under Ticket 115. Native mobile and dynamic rearrangement remain deferred.
Outlook, iCloud, and Hevy connectors have local source/fixture verification
under Tickets 233–241; live, installed and release acceptance remain open.

## Connector expansion (Tickets 233–241)

Approved October 18, 2026; Tickets 233–240 are implemented and independently
verified locally. Ticket 241 reconciles disclosures and final evidence. This
state does not establish deployed availability or live provider interoperability. Cadence adds read-only Outlook Calendar and iCloud Calendar context
and Hevy workout timing on web and linked desktop. The Settings connector library
lists every source with its own connect, refresh, and disconnect controls.

Outlook and iCloud events keep scheduled-event semantics and reuse the Calendar
Timeline presentation. Hevy workouts are recorded past intervals with derived
duration. They use their own presentation, never count as Calendar events, and
never complete or change a Behavior or Occurrence. Hevy exercise, title, routine,
and note data is discarded. Hevy provides no location; Cadence shows it as unknown.
Decision D4 adds event location reads from Outlook and iCloud for routing under Ticket
283, with no event-detail storage. They read no location today.

New provider identities bind to the current Cadence account and need not match
the Google sign-in identity. One account per provider. Credentials stay sealed on
the server. Desktop uses hosted brokers and stores no provider credential.
Account-free desktop mode offers no connector. A source reaches Daily Brief only
while the one connected-sources choice is on and the source is not excluded
(Ticket 306, "One Daily Brief choice for connected sources").

iCloud uses a user-generated app-specific password over CalDAV. Apple does not
limit that password to Calendar; it can reach at least iCloud Mail, Contacts, and
Calendar. The owner accepted hosted custody on 2026-10-19 (Ticket 240), so
owner-run live tests may use real Apple credentials. User release remains a
separate gate. Hevy requires Pro. Even a today-only request scans global
workout history, bounded at 500 workouts; larger accounts return incomplete
without workout page reads. Complete reads report no detected change,
not an atomic snapshot. Local Mac calendars and EventKit stay out of
scope. Generic CalDAV providers and subscription feeds are later coverage. Live
provider access, Microsoft publisher verification, and deployment remain separate
gates. Briefs and research: `docs/INTEGRATION_PLAYBOOK.md`.

### Connector completion (Tickets 310–324)

Decided November 10, 2026 (`docs/DECISIONS.md`, D28). Planned; no code has shipped, and
until Ticket 323 passes a Hevy workout still never completes or changes a Behavior or
Occurrence. Plan: `docs/plans/2026-11-10-connector-completion-architecture.md`.

The idea: people use what they log in other applications and do not record the same
Behavior twice. A Behavior can opt in, through a source link, to being marked Completed
when a matching workout is recorded in Hevy.

- The link names chosen Hevy routines or any workout. A routine belongs to one link, and
  one link per source accepts any workout. A workout from a linked routine also counts
  for the any-workout Behavior.
- A workout counts for the Occurrence of that Behavior on the workout's own day whose
  scheduled time is nearest. An Unresolved Occurrence becomes Completed. A Completed one
  gains the workout as timing evidence. Nothing else changes.
- Cadence never changes a status the user set and never marks Not Completed. After the
  user changes a connector completion, no workout completes that Occurrence again.
- Each connector completion is labeled "From Hevy" with the workout's times. No
  notification announces one. The existing status buttons change it.
- Matching covers today and the 30 prior local dates. A workout shorter than 5 minutes
  is ignored.
- Cadence compares the workout's time with the scheduled time and shows per Behavior how
  often it happened on schedule.
- A hosted job checks Hevy on a per-account schedule, so completion and reminder
  cancellation do not need Cadence to be open.
- Cadence stores workout times and digests of routine identifiers. It stores no routine
  titles, exercises, sets or weights, and writes nothing to Hevy.
- The structure is built once for any completion source. Hevy is the only source in
  these tickets.

## In-app daily briefing (Tickets 145–148)

The owner's September 20 correction supersedes the external-consumer assumption.
Cadence Daily Brief appears in a text bubble emerging from the existing Timeline
horse on the first app opening of the local day. The user can dismiss or ignore it.
Cadence gathers relevant Behaviors, completion history and connected Calendar facts;
the model writes the briefing; Cadence displays it. No prewritten summary or
individual briefing requires approval. Generation does not block ordinary tracking.

The briefing may recommend priorities, timing and schedule changes. It cannot mark
Occurrences, edit Behaviors, write Notes, send reminders, import records, or edit
Calendar events. Future execution remains separately scoped work. This is a text
bubble, not audio speech, a general chatbot, or a separate advisor application.

Existing sign-in identifies the owner. First-party briefing enablement and disclosed
model-data use replace external-client grants. Keep Calendar connection permission
separate from model disclosure, but require no second login or approval of each
briefing. Account, disclosure, connection, selection and source changes fence pending
results. The model receives no account credential, provider credential or write tool.

Initial generation uses OpenAI `gpt-5.6-luna`. One server adapter maps provider
requests/responses behind a provider-neutral facts/result contract. Shared core and
UI must not depend on provider SDK types. No generic agent framework is required.

The shared authorized context retains manual statuses and bounded completion
counts. The Daily Brief recipe filters resolved work internally and independently
selects model inputs. The current policy does not permit completion or adherence
recaps. Raw status-update times are not actual finish times. Notes,
account identifiers, Calendar rich text, provider IDs and credentials stay excluded.
Partial or stale Calendar coverage cannot prove free time. Missing duration cannot
prove that an activity fits. The private inspector retains source diagnostics.

Daily Brief policy 2.1 gives a forward-looking overview of practical constraints
and supported opportunities. It prioritizes meaningful conflicts and tight
transitions when evidence supports them. Recommendations stay read-only and must
use validated planner options for timing. Prose omits routine ledger recaps,
generic coaching and data-availability reports. Material uncertainty belongs in
prose only through its practical consequence for a specific recommendation.
Uneventful or unsupported cases stay short without claiming the day is free.
New conflict evidence remains in Ticket 159. Ticket 160 records the accepted
travel direction; Tickets 162–165 own implementation and release acceptance.

### Travel context (Tickets 160, 162–165)

Travel routes proactively after setup when two usable location points exist.
Current device position is the default immediate origin when permission and a
fresh sample are available; it overrides where the schedule predicted the user
would be. Recommend current location → first event whenever both points are usable,
with or without a saved base. A saved base supplies a fallback origin and final
return destination. Without a usable base, only final-return advice is suppressed
and return time stays unknown; never assume return to the outbound origin.

Only a Behavior set to A place creates a travel stop. Home describes where the
Behavior happens and never schedules a trip to that Behavior. Saved Home remains
available as a starting point and for return trips. Calendar events retain their own
locations. Explicit journey corrections override the relevant endpoint; future
legs can start at the preceding planned commitment. Device location never
overwrites a destination. Support walking, cycling, transit and driving through
a chosen mode, with no silent driving fallback. Missing or ambiguous locations
remain unknown. Plan A → B → C directly from event locations, times and mode;
recalculate affected legs when those inputs change. Never insert a return to base
between successive events automatically. See `plans/travel-departure-discovery.md`
for precedence and consent.

Departure, attendance, onward travel and return define derived occupied time. Decision D12:
a Calendar event with a location is attended in person; one without a location is not travel.
For example, a 2:30–4:30 event may occupy 1:30–6:30. Timeline collisions and advisor
findings use all known outbound and event-to-event intervals, plus return travel
when known. Unknown return timing never removes known occupancy or collisions,
and cannot establish complete-trip availability. Scheduled times and manual
statuses remain unchanged. Reuse existing magenta Timeline/collision
presentation. Show Calendar locations with Google Maps or a supported preferred
navigation link. Users open navigation themselves.

Onboarding explains automatic routing, recipients, device permission and optional
base. If device location is unavailable, request a base for the immediate origin;
an unknown immediate origin does not block known event-to-event legs. Route expiry
affects estimates, not saved configuration. No continuous/background tracking,
Calendar editing or automatic rescheduling follows from this feature.

Web and linked online desktop share the routing and occupancy contract. Desktop
keeps local saved locations and offline/account-free tracking. Tickets 162–164 own
implementation and narrow mobile-web verification; Ticket 165 owns provider-use,
deployed-web and installed-desktop acceptance plus public disclosures. Marketing
gains no capability claim before release evidence. Native mobile remains deferred.
The repository implements deterministic travel behind a disabled deployment gate.
Provider review, credentials, live acceptance and model projection remain unapproved.
See `qa/travel-release.md`. Travel never regenerates Daily Brief. When a route estimate
expires, the drawer and dialog keep the time; Daily Brief travel lines disappear until
Ticket 272. Tickets 267 and 268 change how it refreshes (below).

### Travel advisory revamp (Tickets 263–285)

The owner approved this on November 4, 2026 (`DECISIONS.md`). The tickets implement it;
these rules are not yet shipped unless the ticket says so.

- Last estimates and refresh (decision D1): an expired leave time stays, marked "Last
  estimate", with its checked time. Cadence routes the whole day once on the first open of
  a local date. While the Timeline is visible and focused, it refreshes a trip once within
  3 hours of its known leave time and once within 30 minutes. A last estimate stops a
  Timeline open from re-routing, unless a source changed or the device moved more than
  500 m. Estimates stay in the browser session only.
- Next-trip marks (decision D2): one line at the top of the Timeline, one marker and one
  magenta span for the next trip only, without hovering. Other trips appear on inspection.
  There is no collapsed Daily Brief strip.
- Leave reminders (decision D3): opt-in, off by default, and able to reach the user with
  Cadence closed. One reminder fires per trip at leave time minus get-ready time, with one
  update only if the leave time moves 10 minutes or more earlier. On web a
  hosted job acts as the user with no session, under Row Level Security, starting from Home
  or the previous stop. On Mac a native scheduled notification uses the last estimate and
  names its estimate time. A moved, cancelled or declined event, an event without a location (decision D12), or a resolved
  Occurrence, sends no reminder.
- Wider coverage (decision D4): remembered places, tomorrow's first trip,
  and Outlook and iCloud events read for their location.
- What stays banned: storing device positions, route durations or Google event details on
  the server (Ticket 216's user-recorded place markers stay the one stored device
  position); leave times in Daily Brief model input or MCP; background location tracking.
- Cadence never changes a status, moves an event or moves a Behavior because of travel.

Completion place labels (Ticket 216) are a separate opt-in, off by default. The user
records each place's reference position on their own device ("I'm here"); Cadence
never fetches, stores or compares Google coordinates for labels. A qualifying
completion stores one label (Home, a saved place or elsewhere) and discards the
position. Fixed, versioned rules (`place-label-rules@1`, `where-suggestion-rules@1`)
turn labels into Where suggestions that the user must apply. The user chooses label
retention (90 days, 1 year or until deleted). Labels sync with the account and stay
out of exports. Ticket 219 stage 2 sends per-Behavior label counts for both the
`where-suggestion-rules@1` 60-day window and all retained history to Daily Brief model
input. Each count names its window; keys, positions and place text stay out.

### Weather travel margin (Ticket 218)

Weather adjusts departure timing with a fixed margin and may suggest another mode.
The owner selected Open-Meteo on October 18, 2026. On October 22 the owner chose the
free API for development and testing; the paid API Standard plan is required before
commercial use (`docs/LEGAL.md` L-008). Weather stays off until the operator sets
`CADENCE_WEATHER_PROVIDER_CLEARANCE=approved`. The base URL and optional key are
server-only, so the paid endpoint needs no code change.

Rules live in the versioned table `weather-margin@1` in
`packages/core/src/resolvers/weather-margin.resolver.ts`. The owner may tune the
starting values; a changed value needs a new version.

| Condition in the departure window | Margin | Mode suggestion |
|---|---|---|
| Thunderstorm (WMO 95–99) | +15 min | Transit or driving instead of walking or cycling |
| Snow (snowfall > 0, or WMO 71–77, 85–86) | +15 min | Transit or driving instead of cycling |
| Freezing rain or drizzle (WMO 56–57, 66–67) | +15 min | Transit or driving instead of cycling |
| Heavy rain (rain plus showers ≥ 4 mm/h, or WMO 65, 82) | +15 min | Transit instead of walking or cycling |
| Rain (rain plus showers ≥ 0.5 mm/h, or probability ≥ 60%) | +10 min | Transit instead of cycling |
| Extreme heat (apparent temperature ≥ 35 °C) | +5 min | Transit instead of cycling |
| Strong wind (gusts ≥ 60 km/h) | +5 min | Transit instead of cycling |

- The single largest matching margin applies; margins never stack. A margin applies
  to every mode; a suggestion appears only for the modes its row names. The first
  matching row that names the leg's mode supplies the suggestion.
- The departure window is the two hours before an arrival target, or the two hours
  after a fixed return departure. It comes from planned timing, never from a route
  estimate, so a margin never depends on route duration and weather facts reveal
  none (`docs/LEGAL.md` L-001). Forecast hours that overlap the window count.
  Missing values never match. A clear result requires complete hourly coverage of
  the window and every rule measurement; gaps or missing measurements stay unknown.
  A reported adverse condition still contributes its margin when other data is
  missing. Rain plus showers stays unknown if either component is missing.
- The margin is its own resolver input beside the travel buffers. It sits
  immediately before an arrive-by departure, or after a fixed-departure arrival, as
  a `weather_margin` occupancy segment. It moves the shown leave time or return time
  and final availability; the Google estimate itself is unchanged. Ticket 217's
  get-ready time precedes the weather-adjusted departure when both exist.
- Every computed margin records `weather-margin@1`.
- The weather area comes from the device position only, rounded to a 0.1° grid.
  Google coordinates never become an area (`docs/LEGAL.md` L-002). Legs that start
  at another stop use the current area as a proxy; weather at each stop waits on
  L-002. With no usable
  position there is no weather, and the travel status line says "No weather margin:
  device location is unavailable." A provider failure says the forecast is
  unavailable; travel estimates continue in both cases.
- One forecast per area per clock hour is shared across users in server memory and
  expires with its hour. It is never stored per user, synced, exported or backed up.
  Each server instance keeps its own copy.
- Travel timing and the Daily Brief travel block show the adjusted time, the margin
  and any suggestion. Open-Meteo's CC BY 4.0 credit, with site and licence links and
  a note that Cadence derived the margins, sits beside those lines (`docs/LEGAL.md`
  L-011).
- `projectWeatherOutlook` in `packages/core/src/services/weather-outlook.ts`
  (`weather-outlook@1`) is the model-safe projection for Ticket 219: commitment
  references, mode, conditions, margin minutes, suggestion and table version. It
  carries no area, coordinates, times or durations. Ticket 219 stage 2 maps it to
  the Daily Brief weather facts (`advisorWeatherOutlook`) only with supplied travel
  evidence. The live brief returns the server-signed conclusions token from its
  one-day route view. Invalid, stale, missing or oversized evidence leaves route and
  weather facts `not_supplied`; stored facts still support the brief.

Platform impact: web uses the hosted adapter in `lib/services`; a linked desktop
receives weather through the same travel route and makes no provider call; marketing
makes no weather claim; future mobile inherits the hosted adapter.

`docs/plans/first-external-consumer.md` retains its filename but now defines this
in-app contract, daily presentation default, first-party route, limits and data use.
Ticket 146 is reopened for completion-history projection and first-party fences.
Ticket 147 owns first-party generation, disclosure controls and the OpenAI adapter.
Ticket 148 owns the automatic horse bubble and acceptance on web and linked desktop.
The previously tested read service remains reusable. The old endpoint still denies
all credentials. The consumer module now implements internal generation, and the
horse bubble is wired on both clients. See `docs/qa/in-app-daily-brief.md` for
source verification and the remaining hosted/native/live-data release gates.

Web owns hosted generation. Linked online desktop reuses it and explicitly lacks
unsynced/local-only context. Account-free/offline desktop tracking remains available;
local-only AI is deferred. Marketing gains no new claim. Native mobile remains
deferred. Synthetic access to the selected model passed with the approved existing
key. Hosted deployment, real-data acceptance and installed desktop checks remain
open. Provider retention is disclosed separately from Cadence's no-content-storage policy.

### Advisor improvements (Tickets 168–174)

The owner approved this direction on September 26, 2026. Tickets 168–173 are
implemented in source; Ticket 174 release evidence is in progress. The existing
Daily Brief recipe and horse bubble remain the delivery surface.

Ticket 168 makes loading recoverable. An attempted request is not proof that the
user received advice. Navigation reattaches to the same attempt; interrupted,
failed or undelivered attempts offer an explicit, bounded retry. Dismissal stays
separate, and changed or expired timing is withdrawn with a refresh option.

Tickets 169–172 add nine analysis lanes: weekday/slot
dips, marking-time offsets, schedule load (compared within weekdays), historical
Calendar context (reported unavailable), decision debt, late or batched decision
recording, corrections, reminder associations and Note obstacles. Each lane states
its inputs, lookback, sufficiency rule, limitations and permitted proposal.
Unresolved remains missing decision data. Correlations are described, never causes.
Marks describe logging time, not performance time.

Ticket 173 lets a configuration offer at most one pattern tip per brief, only when a
finding bears on today and passes a cooldown and one-day spacing. Cadence shows a
deterministic evidence line beside the model's wording. Routine ledger recaps and
generic coaching remain excluded. Configurations before 1.3, including the current
production default, select no lanes; the `advisor-analysis` candidate preset awaits
reviewed promotion.

Reminder history and Notes on Not Completed occurrences each need their own
revocable Settings disclosure; the database refuses them otherwise. Travel-to-model
projection stays disabled until its provider-use and disclosure gates pass. Ticket 170
instead shows travel guidance calculated from existing evidence beside the brief,
labeled as calculated, withdrawn at expiry, and never passed to the model.

Ticket 174 verifies useful wording, supported timing and reliable delivery on web
and linked desktop. Native mobile and marketing implementation remain out of scope.

### Owner evaluation target (Ticket 184)

The September 30 criteria define candidate evaluation, not current production acceptance.
Daily Brief should provide actionable adherence analysis and day planning from
available authorized evidence, with a general one-minute cap on the complete read.
Quiet days prioritize supported longitudinal insights. Prefer varied lanes across
days; persistent high-impact patterns may warrant repeated advice. Keep wording
concise and precise. A future reading-length setting remains unimplemented.

Evaluation uses named coverage profiles with retained revisions and separate run
iterations. The initial `daily-brief-balanced@1` has six tuning cases, ten reserved
cases and one seven-day sequence. See the owner packet and existing workbench QA
record for exact cases, criteria and iteration state. Existing consent, evidence,
read-only and production-promotion boundaries still apply.

### Internal recipe workbench (Tickets 151–158)

The owner requested tickets for an internal control surface to tune tone, scope,
reference materials, suggestion options and planning logic. Extend the existing
local design bench with saved provider-neutral configurations and comparisons
against one frozen synthetic or explicitly authorized account snapshot.
Daily Brief is the only implemented recipe. Recipe identity never grants access.

Start with curated research/guidance records and validated source references.
A pure planner checks day conflicts and individual feasible opportunities even
when no Behaviors are movable. It combines remaining Behaviors, authorized Calendar
commitments, selected duration estimates, configured windows and buffers. Known
overlaps, tight transitions, supported fits and unknown feasibility remain distinct.
Resolved work is excluded without changing its stored status or history.
Only complete relevant coverage and supported duration can establish a fit.
Range commitments reserve the later of their range end and estimated duration end.
Evidence identifies reserved ranges separately from duration estimates.
Source references, assumptions and freshness accompany the evidence. The model
explains ranked findings; it never calculates intervals. Detailed rejections remain
in the inspector. A fit observation does not grant permission to move an exact
schedule; hypothetical move options still require explicit movability.
Recipe 1.1 (Ticket 184 candidate, owner decision October 16, 2026) makes every
Behavior still Unresolved at generation movable by default, within that day, for
suggestions only. No movability setting is added. The Behavior's schedule is unchanged.
The brief mentions a different time only as a suggestion backed by a planner option.
Recipe 1.0, used by the production default, keeps explicit movability.
Recipe 1.2 (Ticket 184 candidate 3, owner review October 23, 2026) keeps the 1.1 rules.
The overview names problems once, with overlap and gap lengths in minutes and where
each overlap falls (all of a Behavior, its start, its end or its middle), and
never mentions a move, free time or a Behavior without a problem. Moves appear only as
"New suggested time" blocks, at most three, one per Behavior. Behaviors that overlap a
commitment come first, and chosen times keep the buffer from each other. Logging tips advise only on recording decisions. A quiet
day shows only a history-based tip, or no brief. Recipe 1.2 drops next-day tip
spacing: a different tip may follow the next day. One tip per day and the per-tip
cooldown remain. Recipe 1.0 and 1.1 keep next-day spacing.
Recipe 1.2 planning treats range-scheduled Behaviors as flexible: they never count as
overlaps and are never moved. A range Behavior with a known or estimated length holds
only that length, packed at the earliest free time in its span, so the rest of the span
can take moves, including Behaviors whose time has passed today. A Behavior with no known or estimated length gets no
suggestion and blocks nothing; Behaviors without a description are estimated from the
title. When the model gives no tip, a deterministic "Setup tip" asks the user to add a
typical length for the first such Behavior today. The recipe 1.2 estimate step covers
every unresolved Behavior today and also returns `alongside`: whether the activity can
usually happen during other activities. Such Behaviors get no moves and are never one
side of a raised conflict; a recorded length still beats the estimate. Since Ticket 356
(D33) "alongside" is also a Behavior setting the person owns (`behaviors.alongside`;
unanswered by default). Behind `CADENCE_ALONGSIDE`, the person's answer outranks the
model's guess, the guess applies only while the answer is missing, and the model is no
longer asked about alongside for a Behavior the person answered. Every planner
move is shown, and the overview states each move's reason (overlap, too close, or its
time has passed and it is still undecided). When the model returns no overview while
moves are shown, Cadence writes one plain sentence per move from those reasons.
Ticket 188 adds a third duration source for recipe 1.1 configurations that opt in. When
neither the default duration nor tracked sessions are known, one separate model call
estimates whole minutes (1–480) from the Behavior's title and description. Cadence
validates the reply, labels the result `description_estimate`, and lets the deterministic
planner use it. A failed estimate leaves the duration unknown. Descriptions reach the model
only after disclosure: production Settings disclosure is pending; the private workbench
uses a page-session owner confirmation. Recorded sources always take precedence.
No travel-time inference enters the briefing before travel release acceptance.
The model explains valid options; voice controls
cannot override scheduling constraints, data disclosure or read-only boundaries.
No automatic schedule or Calendar change belongs to these tickets.

The internal workbench edits drafts and runs explicit comparisons. A reviewed
repository configuration change activates a preset through the existing hosted
service. Ordinary user Settings remains small. Web and linked desktop share
results; no native workbench, marketing claim or native mobile implementation is
added. Existing live-data and release gates remain separate.

### Daily Brief on the user's ChatGPT plan (Tickets 294–300)

The owner approved this on November 7, 2026 (`docs/DECISIONS.md`, D27). A signed-in user of
Cadence for Mac can connect one ChatGPT Plus or Pro account from Settings. With plan usage
granted, Cadence's server still builds the brief context and validates the output, but the
Mac runs the model call on the user's ChatGPT plan, so Cadence's server makes no OpenAI
request for that brief. Cadence picks the model from the user's ChatGPT catalog; there is no
model setting. When the plan cannot run a brief, Cadence shows the reason, with "Manage
usage" for a usage limit, and never falls back to its own OpenAI key. Without plan usage, the
brief keeps today's hosted path. ChatGPT tokens stay in the Mac's Keychain. The web app shows
no ChatGPT controls. ChatGPT as a Cadence login, plan usage in the hosted web app, an
account-free Mac brief, billing and any discount are deferred (`docs/FUTURE_UPDATES.md`).

## Out of scope

- Structured measurement templates
- Medication dose tracking
- Native mobile app
- Multi-user collaboration
- Social features
- Gamification
- General AI coaching/chat and autonomous execution beyond the in-app read-only
  daily briefing planned under Tickets 146–148
- Two-way Calendar sync and source-event editing; Tickets 132–137 cover only
  gated read-only Google Calendar context, and locally verified read-only
  Outlook and iCloud Calendar context under Tickets 233–241 (release unverified)
- Workout writes, workout coaching and exercise analysis; automatic Behavior completion
  from recorded activity outside a source link (decision D28); a second completion
  source; filling tracked time from a workout
- Apple Health, EventKit, and local-only Mac calendar access
- PWA offline cache
- Web offline writes
- Payment/subscription infrastructure
- Admin dashboard
- Automatic missed status
- Any third manual completion status beyond Completed and Not Completed
- AI speech features in the launch web app
- Marketing/product emails at launch
- Intel desktop releases, desktop email delivery, and closed-app background synchronization
- Background location tracking, a closed-app helper on the Mac, and leave times in Daily
  Brief model input or MCP
- Snooze, notification action buttons and email leave reminders
- A new paid Google place search


## Retained archive notes (Ticket 125)

Each active-to-archived transition records a dated archive entry, even when its
optional note is blank. Restore and subsequent archives retain earlier entries.
Archive note text is separate from the Behavior description and Occurrence Notes.
While archived, users can edit or remove any entry's note. Removal clears its
text without deleting the archive entry. Existing archives receive no invented
history. Text is trimmed, limited to 2,000 UTF-16 code units, and stored with the
archive mutation in the existing atomic Behavior write. Failed writes preserve
the draft; stale revisions cannot overwrite newer notes.

The shared web/desktop interface places Archive note (optional) beside Archive
behavior in Details and Settings. Archived details show dated Archive history
with Save note and Remove note actions. No predefined reasons or automatic
archiving rules are added.

## Recurring Note shortcuts contract (Tickets 126–128)

The deterministic feature is on for every account and every active Behavior
(Ticket 305, `docs/DECISIONS.md` 2026-11-10). No Behavior needs its own switch.
After an in-app Note save on Timeline, Needs decision or Behaviors review, matching
runs for that Note's Behavior without a request. It analyzes only one owner's current,
nonblank Occurrence Notes for one active Behavior, across all three statuses.
Use the latest 100 eligible Occurrences in the 90 local calendar days ending
today (today minus 89 days). Sort local date descending, scheduled instant
descending, then ID ascending. Ignore Notes over 2,000 Unicode code points.
Descriptions, archive notes, passive Notes, and imported inline Occurrences
with import provenance never qualify, including after later edits. Unknown
legacy manual Notes qualify. Count Occurrences once, never edit history.

Normalize repeated text using Unicode NFKC, trim, collapse whitespace, and
locale-independent lowercase for comparison. Preserve the normalized latest
source's letter case for proposed display. Match the entire Note, not fragments
or fuzzy similarity. Require three distinct Occurrences. Propose at most five
texts, each at most 160 Unicode code points, sorted by evidence count descending,
latest supporting date descending, then pattern key ascending. Reject control
characters and instruction-like prompt text. This conservative rule preserves
negation and never infers advice, diagnoses, or status changes.

Proposals expire 30 elapsed days after they first appear; a proposal that later
matching still supports keeps its first proposal time. Matching writes only when the
current entries change. Proposals disappear immediately when their
exact source Note hashes no longer support three eligible Occurrences. Accepted
shortcuts have no expiry and fresh analysis never edits them. Accept permits
editing before saving; later editing retains the original pattern key.
Dismiss/remove deletes text and evidence, retains only suppression keys for the
original pattern and any edited accepted text for
90 elapsed days, and does not delete saved Notes. Deduplicate by normalized
text and original pattern key. Keep at most 20 accepted shortcuts and 128 total
entries per Behavior; report the limit instead of dropping retained entries.
Each accepted shortcut reserves one of those 128 slots for a second suppression
key after editing. Admission checks preserve that reserve so removal always fits.
Saving a draft that used a shortcut atomically records its Occurrence ID as
excluded future evidence. Edits, removal, off controls, and synchronization never
clear this exclusion. Cancelled/failed saves create no exclusion. Exclusions
retain IDs only, with a 100,000-ID ceiling that fails instead of truncating.

A proposal still needs **Accept** before it appears above a Note field, and
**Dismiss** still hides it. Settings shows no Note shortcuts control. The account's
stored global switch remains so the control can return: an absent switch means on,
and a stored off value hides quick-fill and proposals and rejects new analysis while
removals remain available. Off preserves accepted shortcuts and historical Notes.
Accounts and local Mac profiles that had turned the switch off are turned on once
(hosted migration `20261110170000_turn_on_note_shortcuts_once.sql`, SQLite migration
0022; P-034). The per-Behavior `enabled` field persists and synchronizes but no
longer gates anything. Neither is provider consent. Matching runs only after a Note
save in the app; MCP Note writes, imports, opening a Note, schedules and background
workers do not run it, and nothing submits a Note automatically.

Ticket 128 requires a separate explicit device-specific cloud consent with a
versioned privacy notice, global and per-Behavior checks, current account identity,
and an operator off switch. Linking/synchronization cannot grant this consent.
Account-free/offline desktop uses only local deterministic matching. Provider
selection and synthetic live acceptance remain separately recorded in Ticket
126's evaluation. Until its go decision, cloud analysis is unavailable.

Web and desktop share the resolver, review lifecycle, and Note form. Marketing
updates existing guidance only after verified acceptance. Future mobile remains
deferred and inherits this contract without implementation here.


## Behavior planning fields (Tickets 142–143)

Behaviors optionally store a default duration in whole minutes (1–1,440) and an end date. The duration is the person's intended duration: it supplies the planning length until the Behavior has 3 tracked completions, then the tracked figure does (Ticket 366). The end date is the first archived local day. Automatic archive preserves history and produces a durable in-app notification. Web processes due dates through its existing scheduled and foreground lifecycle. Desktop catches up on launch, resume, and day change without a background helper.

## Historical completion times in Daily Brief

The recipe can independently select historical completion marking patterns to
inform relevant planning advice. These timestamps describe when the user marked
prior Occurrences Completed, not when the Behavior actually finished. Delayed
logging limits precision but does not disable this input. Today's unresolved
Occurrence can benefit from past evidence, independently of average duration.

Use the workbench History days setting and shared circular timing summary defined
in `docs/DATETIME_STRATEGY.md`. Disabled selection omits all timing facts from the
model. Selected summaries and exclusions appear in the inspector. Completion
recaps and routine diagnostic prose remain prohibited. A marking pattern cannot
prove availability or override Calendar evidence, duration or planner constraints.
Consent, explicit comparison runs, read-only authority and duration controls remain.

## Daily Brief reads Google Calendar through the Timeline connection (Ticket 307)

A person connects Google Calendar once. Daily Brief reads Google Calendar timing
through the Timeline connection and its selected calendars. The one connected-sources
choice of Ticket 306 covers Google Calendar like any other source, and **Advanced:
choose sources** can exclude it. Settings no longer shows **Google Calendar for Daily
Brief** on web or desktop.

- What is sent does not change: today's event times, timezone, availability and
  response for the selected calendars. Titles, descriptions, locations and
  attendees are never sent. Timeline display choices (showing Calendar on Timeline,
  hiding a selected calendar, all-day events) do not change what Daily Brief reads.
- The separate Daily Brief grant of Ticket 187 is retired. Each grant is revoked at
  Google, then a migration deletes its stored credentials, selections and attempts
  (`docs/OPERATIONS.md`, "Retiring the Daily Brief Calendar grant (Ticket 307)").
- An account that had allowed Calendar timing keeps it allowed only if its Timeline
  connection is connected; otherwise Google Calendar starts excluded.
- Until that migration runs, the brief reads no Google Calendar at all.

This supersedes "Separate Calendar consent for Daily Brief (Ticket 187)". Web: this
ticket. Desktop: the linked Mac loses the same panel; no local data changes.
Marketing: P-035 logs the Privacy and FAQ text. Future mobile: mobile web inherits it.

## One Daily Brief choice for connected sources (Ticket 306)

Owner decision, 2026-11-10: one choice covers every connected source. Daily Brief
settings show **Daily Brief** (on or off) and **Plan around my connected sources**
(one choice, off by default). A line under the choice names the connected sources
it covers. **Advanced: choose sources** lists each connected source with its own
checkbox, plus the reminder-history and Notes choices. Each keeps its statement of
what is sent.

- A source connected after the choice is covered by it. Its row under Advanced
  says that Daily Brief uses it. Reconnecting or reselecting a covered source does
  not ask again.
- A source excluded under Advanced is never read or sent. The server is the
  authority: it reads only sources the choice covers and that have something to
  read (a connection, and for calendars at least one selected calendar).
- Turning Daily Brief off withdraws every source choice, reminder history and
  Notes.
- Existing accounts keep exactly what they allowed. The choice is on when Daily
  Brief was on and at least one source was allowed; every source that was not
  allowed starts excluded. An account that allowed no source starts with the
  choice off and nothing excluded, like a new account. The hosted migration derives
  this when the preferences are read; it rewrites no row.
- Clients built before Ticket 306 still send per-source keys. The server maps their
  saves the same way, so every source they leave off is excluded and an older save
  never adds a source. Each per-source flag it returns reports whether the brief
  uses that source now.
- Each run fences every source it reads on the connection and selection it read
  at the start; a change during the run withholds the output.

What each source sends, the model and the prompt are unchanged. Web: this ticket.
Desktop: the same shared panel on a linked, online Mac. Marketing: P-035 logs the
FAQ answer. Future mobile: mobile web inherits it; native mobile is deferred.
