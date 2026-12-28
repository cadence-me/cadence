# Locked Product Decisions

These decisions are already resolved. Do not re-ask them unless a later user prompt explicitly changes them.

## Status model

Use explicit manual marking.

Statuses:

- unresolved
- completed
- not_completed

Do not auto-mark an occurrence as missed.

Needs decision is a derived UI state for prior-day unresolved occurrences, not a stored status.

The UI labels `completed` as Completed and `not_completed` as Not Completed.

Occurrence rows keep a current-status snapshot. Internal
`occurrence_status_events` rows store explicit status history for auditability
and BehaviorLog interoperability.

Manual status snapshot and event writes are atomic. Corrections link to the
latest known event, clearing a decision leaves history intact, repeated taps of
the current resolved status are idempotent, and note-only edits do not create
status events.

## Primary route

Use Timeline as the primary screen.

Route:
`/timeline`

Avoid:
`/dashboard`

## Day reset

Use local midnight.

Default timezone:
America/New_York

## Medication tracking

V1 tracks only did/did not.

Do not add:

- Dose amount
- Supply count
- Refill inventory
- Medication calculation logic

## Measurements

No structured measurement templates in v1.

Use:

- Behavior title
- Behavior description
- Occurrence note

### Occurrence elapsed time exception

Ticket 068 permits one duration-only exception. An occurrence can own persisted
start/stop time sessions. Cadence derives recorded duration from each stopped
interval and keeps timing separate from statuses, adherence, notes, and reminder
eligibility. This does not authorize templates, targets, manual duration entry,
or other structured measurements. Start is available on an active behavior's
current-day occurrence and on occurrences still visible in Needs decision.

## Recurrence anchor

Use scheduled date/time.

Recurring behaviors should recur according to their schedule, not from the last completion date.

## Behavior schedules and time entries

Behaviors can have one or more schedules. Each schedule owns one recurrence
pattern and one or more exact times or time ranges. Add time means another time
entry under the same recurrence. Add schedule means another recurrence pattern.

Supported preset ranges:

- Morning: 6:00 AM-Noon
- Afternoon: Noon-6:00 PM
- Evening: 6:00 PM-Midnight
- Night: Midnight-6:00 AM

Range occurrences use the beginning of the range as their scheduled reminder
anchor. Matching generated occurrences with the same behavior, local date,
start time, and end-time/range identity are counted once. Multi-time behavior
completion is derived from individual occurrence statuses only; do not add a
stored partial-completion status or progress label.

## Reminders

Browser notifications:

- Enabled by default on every behavior
- Permission is requested from Settings

Email reminders:

- Optional per behavior
- Configured when creating/editing behavior

## Offline behavior

Internet-required web app is acceptable.

Web offline support and PWA caching remain deferred. The active desktop track
requires offline tracking through SQLite. Tickets 116–122 plan optional account
synchronization while preserving account-free local mode.

Future offline/PWA work is tracked in `/docs/FUTURE_UPDATES.md`.

## Auth

Use Google login through Supabase Auth for the web app and optional desktop
account mode. Desktop always uses one stable local profile and remains usable
without login or network access.

## Supabase operations

Use the Supabase CLI as the standard pathway for database and hosted project operations.

- Use project-local commands through `npm run supabase -- <command>`.
- Use migrations for all schema changes.
- Keep local and hosted schema congruent through git-tracked migrations.
- Do not change the hosted database directly outside migrations.
- Use `docs/SUPABASE_WORKFLOW.md` for command details.

## Owner-scoped time-session query APIs

Keep a bounded, authenticated, `SECURITY INVOKER` RPC for genuinely arbitrary
Occurrence ID sets. The repository batches automatically above 2,000 unique
IDs, merges the results, and restores deterministic global order. Callers and
users do not encounter that implementation limit.

Do not use the ID RPC as the primary historical-data API. Analytics,
behavior-date review, and Export use a joined date-range/keyset-cursor RPC.
PostgreSQL joins Occurrences to Time Sessions directly, filters on stored
Occurrence `local_date`, and returns bounded pages that the repository follows
automatically.

Do not place an unbounded UUID list in a Data API URL. Do not use
`SECURITY DEFINER`, accept a caller-supplied user ID, expose execution to
anonymous roles, or use the service-role client. Existing owner RLS remains
authoritative, and both RPCs explicitly scope rows to `auth.uid()` as defense
in depth. Ticket 094 owns the full contracts and verification requirements.

## Email provider

Use Sequenzy for v1 email reminders.

- Use the Sequenzy CLI as the standard agent pathway for provider operations.
- Use project-local commands through `npm run sequenzy -- <command>`.
- Keep runtime email sending server-only.
- Do not expose `SEQUENZY_API_KEY` to the browser.
- Use `docs/SEQUENZY_WORKFLOW.md` for command details.

## Date and time implementation

Use the strategy in `docs/DATETIME_STRATEGY.md`.

- Default timezone remains `America/New_York`.
- Use local midnight for day boundaries.
- Store `scheduled_for` as `timestamptz` and `local_date` as the local calendar date.
- Use Temporal for timezone-aware implementation when recurrence logic begins.
- Inject `now` into resolvers; do not read the system clock inside resolver logic.

## Agent drift checks

Run `npm run agents:check` and `npm run resolvers:check` before considering any coding task complete.

These checks are part of the repository contract and should be extended when new drift risks appear.

## Product direction

Build a custom, open-source Cadence product.

Do not start by integrating an open-source habit tracker.

Cadence is now a public product posture, not a private-only app. The current
web app should be hardened for many independent single-account users while
remaining single-player and small.

Cadence also demonstrates and promotes the BehaviorLog Bundle standard:
`https://github.com/emixd12/BehaviorLog-Bundle`.

## Public surface architecture

Use separate shells for separate surfaces:

- authenticated web app: current Next.js app,
- marketing site: implemented sibling Astro app,
- desktop app: local-first macOS track implemented under Tickets 107–114, with
  Apple-trusted distribution deferred under Ticket 115,
- mobile app: future local-first app following the desktop direction.

For the active desktop track, keep Next.js at the repository root and add only:

```text
app/              existing Next.js routes, with components/ and lib/ at root
apps/
  marketing/
  desktop/
packages/
  core/
  ui/
```

Create shared packages incrementally after the native boundary proof. Broader
restructuring and mobile remain deferred. Keep npm workspaces.

## Marketing stack

Use Astro for the public marketing site. Keep it SEO-conscious, static-first,
and visually consistent with `docs/PRODUCT_SPEC.md` and `DESIGN.md`.

## Pricing and AI

Billing is not launch scope. The intended future shape is free open-source
desktop/mobile apps plus paid web/shared-account capabilities for cross-surface
saving and future speech-to-speech AI features.

Do not add payment or AI speech features until tickets update the relevant
product, route, data, legal, and operations docs.

## Open-source copyright and security disclosure

Decision date: 2026-08-25. Ticket: 099.

Cadence uses the MIT license with
`Copyright (c) 2026 Identity Scaffolding LLC`.

The MIT scope covers owner-controlled source code, repository documentation,
and synthetic sample content. It excludes tracked binary non-code assets
pending provenance review, including app icons, logos, brand illustrations,
product captures, custom notification icons, design exploration, QA
screenshots, and audio.

Cadence names and logos remain reserved as trademarks. The MIT license grants
no trademark-use permission. Hosted service access, production credentials,
and user-owned behavioral data also remain outside the source license.

Private vulnerability reports use `security@identityscaffolding.com` as the
primary route. GitHub private vulnerability reporting becomes a secondary
route after publication and explicit enablement. The repository owner monitors
the inbox. The owner authorized exactly one harmless synthetic route test. The
sender accepted and retained that one message with sent status on 2026-08-25,
and recipient-side inspection confirmed receipt at the approved mailbox. The
message landed in the junk folder, so the repository owner monitors filtered
folders or maintains appropriate allowlisting. No response deadline, bug
bounty, paid support, contributor license agreement, or copyright assignment
is promised.

## Marketing content, retention, and legal publication

Decision date: 2026-08-27. Ticket: 106.

Cadence's public source remains
`https://github.com/emixd12/habit-tracking-app` under the MIT license. The
application origin remains canonical for `/trust`, `/privacy`, and `/terms`.
Cadence provides prepared prompts, but users export data and choose an external
AI service; Cadence does not send behavior data to an AI provider. Public copy
names exactly JSONL, JSON, CSV, Markdown, and BehaviorLog bundle exports.

The public entity is Identity Scaffolding LLC, a Wyoming limited liability
company assumed authorized in New York, at 30 N Gould St Ste R, Sheridan, WY 82801. The minimum age is 18. New York law governs, subject to nonwaivable
consumer protections. Disputes start with informal resolution and then proceed
in a court of competent jurisdiction in New York State. The initial Terms use
neither mandatory arbitration nor a class-action waiver.

The retention policy remains a proposal, not an approved publication claim.
Its targets are 30 days for routine logs; up to 90 days or the end of an
investigation for security-incident logs; no more than 30 days for backups;
immediately or within seven days for deleted-account live data, with backup
remnants aging out within 30 days; and 12 months after resolution for support
messages. Specific records may be kept longer only for security investigations,
fraud prevention, or legal preservation.

The sanitized 2026-08-27 audit found one-day Vercel Pro runtime logs, seven-day
Supabase Pro API and database logs, and seven-day Supabase Pro daily backups.
No Vercel Observability Plus entitlement, Vercel Log Drain, or Supabase Log
Drain was evidenced. The routine-log and incident-log targets are unsupported.
The backup maximum is supported. Immediate live-data deletion is supported by
the Auth deletion path and database cascades, without a destructive production
test in this audit. Sequenzy transactional retention, browser-push intermediary
retention, and the proposed 12-month support-message period remain unverified.

The Privacy and Terms text dated August 27, 2026 is a draft date, not legal
approval or an effective publication date. Legal-copy publication and public
registration remain blocked until sanitized provider-retention evidence
supports the final claims,
`privacy@identityscaffolding.com` passes one harmless route-confirmation test,
and one legal review approves the final legal text and facts. No gate is
recorded as passed by this decision. The proposed retention policy must change,
or the active provider controls must change under separate authorization,
before the retention gate can pass.

## Ticket 106 publication approval

Decision date: 2026-08-31. Ticket: 106.

The 2026-08-27 decision above remains a historical checkpoint. The owner later
confirmed that active retention settings were verified, the privacy mailbox
passed its harmless route test, legal review approved the final Privacy and
Terms text and facts, and all publication approvals are complete.

The final policy replaces the unsupported 30-day routine-log proposal with the
verified active windows: one day for Vercel runtime logs and seven days for
Supabase API and database logs. Supabase daily backups and deleted-account
backup remnants retain no more than seven days. Browser-push payloads expire
after no more than 24 hours. Support messages retain for 12 months after
resolution. Security-incident records may be preserved for up to 90 days or
the end of the investigation when an investigation requires preservation.

Privacy and Terms are approved for publication. Public registration is
approved. This decision changes no authentication implementation or provider
setting.

## Local-first macOS desktop activation

Decision date: 2026-08-30. Tickets: 107–113.

The owner approved implementation of the desktop plan. Use Tauri v2, Vite,
React, and SQLite for macOS 14+ on Apple Silicon. Tracking requires no login or
network. Keep one stable local profile and current category/timezone defaults.
Preserve current tracking parity, including schedules, timing, history,
lineage, BehaviorLog import/merge/restore, and privacy defaults.

Native SQLite transaction and notification proof must precede broad shared-core
or UI refactoring. Add `apps/desktop`, then extract `packages/core` and
`packages/ui` incrementally. Preserve web APIs and keep Next.js at the root.
Business decisions remain in TypeScript. Thin native code may handle
transactions, files, notification scheduling, and lifecycle.

Retain tombstones, an atomic mutation outbox, cursors, stable local identity,
and a no-op SyncEngine. Do not add live sync, cloud login, or a remote conflict
policy. Reuse BehaviorLog import for transfer; do not add a Full JSON importer.
Native delivery uses BehaviorLog extensions without a schema fork or changes
to hosted delivery semantics.

Target 30 days of native reminders with a clearly displayed, verified
OS-limited horizon. The later 2026-08-30 horizon decision below supersedes the
initial guaranteed-coverage requirement. No background helper is authorized.

Use existing interaction IDs, platform applicability/evidence, and design-system
surface mappings. Every new or materially changed product/design ticket must
address web, desktop, marketing, and future mobile with implementation,
follow-up, or explicit not-applicable reasoning. Structural checks do not prove
semantic parity. Marketing consumes approved claims rather than duplicate UI.

Desktop tracking and the unnotarized preview/updater milestone are complete.
Apple-trusted distribution remains separate and deferred under Ticket 115.
The 2026-08-31 preview decision below records the six assets' distribution
authorization without marking Apple requirements passed.
Public publication remains an explicit release action.
Mobile, Intel releases, email delivery, cloud account controls, and duplicate
public/legal pages remain outside this track.

## Optional desktop account synchronization

Decision date: 2026-08-31. Tickets: 116–122.

The owner approved optional use of the existing Cadence Google account on
desktop. Account-free local mode remains complete. A signed-in desktop keeps
SQLite as its offline working copy and synchronizes with the web account and
other desktop working copies while the app runs with connectivity.

Before the first link, recognized local data requires an explicit choice:
Import local data into the account, or Ignore local data and use account data.
Reuse the existing portability snapshot, fingerprint, preview, conflict action,
and atomic write-plan architecture. Ignore creates a protected local backup
before replacing the working copy.

Use complete typed snapshots, a saved common baseline, and three-way merge for
the first release. Auto-merge nonconflicting changes. Pause the accepted plan
and show a shell cue plus Settings conflict review when intent cannot be
preserved automatically. Do not add a hosted change journal until measurements
show the snapshot ceiling is insufficient.

The owner approved a narrow reminder reconciliation exception on 2026-09-15.
A hosted Sent record takes precedence over a stale local Cancelled record from
a Pending baseline when the delivery identity, schedule, and provenance match.
Preserve hosted send evidence while synchronizing local occurrence decisions;
a local cancellation cannot undo a recorded send. Conflicting user edits and
other reminder conflicts still pause the whole plan. The full matching and
evidence requirements live in `docs/DESKTOP_BUILD.md`.

Reject rather than truncate a snapshot when a collection exceeds 100,000 rows,
canonical JSON exceeds 64 MiB, or a complete attempt exceeds 30 seconds. Advance
the baseline and acknowledge the local outbox only after hosted and local atomic
commits both succeed. Stable idempotency keys make retries safe. The exact
synchronized and device-local fields live in `docs/DESKTOP_BUILD.md`.

Store the live database in the app-managed Application Support location.
Settings shows the exact path and offers Reveal in Finder, Back Up, and Restore.
Raw database Restore is local-mode only. Disconnect offers Keep a local copy,
with its exact path, or Remove account data from this Mac.

Use system-browser PKCE and store session secrets in Keychain. Use only the
user's JWT and hosted RLS. Never package service-role or provider credentials.
Do not add a background helper, billing gate, web PWA writes, desktop email
delivery, mobile implementation, or an account switcher.

The first schema-changing desktop release in this track must upgrade an older
installed version through the real updater after a protected database backup.
Ticket 115 remains a separate deferred Apple-trust gate.

## Preserve compatible initial manual marks during synchronization

Decision date: 2026-09-16. Ticket: 130.

The owner requested a history-preserving repair after independent Mac and web
Completed marks blocked reminder reconciliation. Retain both initial manual
marks when their status and provenance agree and occurrence copies differ only
in status timestamps. Require an Unresolved baseline without status history,
root explicit user marks, and timestamps backed by each copy's own events.
Choose display timestamps with existing latest-event ordering; clocks never
choose between divergent statuses. Retain IDs, timestamps, and provenance on
every original event. Corrections and divergent descendants remain blocked.
Remove the unused review handler that deleted the losing history event.

This narrowly extends the earlier first-hydration compatibility decision.
The existing three-way planner, outbox, compare-and-set apply, and baseline
acknowledgement remain unchanged. No new framework or schema is needed.
Current [PowerSync conflict guidance](https://docs.powersync.com/handling-writes/custom-conflict-resolution)
supports domain-specific reconciliation and explicit unresolved conflicts.
[Automerge conflict semantics](https://automerge.org/docs/reference/documents/conflicts/)
also distinguish deterministic convergence from preserving conflicting values.
Neither requires replacing Cadence's existing transport to handle equal marks.
Desktop owns the shared planner and tests; web retains existing atomic apply
and append-only protection. Marketing has no runtime change; desktop guidance
explains the rule. Future mobile remains deferred.

## Preserve same-status hosted history during first hydration

Decision date: 2026-09-02. Ticket: 119.

The owner chose compatibility handling instead of rewriting pre-existing hosted
status-event rows. The desktop planner preserves a hosted branch when every
event has the same status and Cadence is automatically hydrating an untouched
local profile for the first time. It copies every event unchanged into the
local working copy and first common baseline.

The exception does not apply to recognized local data, local-only branches,
cross-copy branches, divergent statuses, or branches added after a common
baseline exists. Those cases continue to fail before writes. The policy changes
no hosted row and creates no schema migration.

Platform impact:

| Platform | Implementation, follow-up, or not-applicable reason |
|---|---|
| Web | No implementation change; existing hosted history remains unchanged |
| Desktop | `account-sync.resolver.ts` and the first-link service own the narrow hydration exception |
| Marketing | Not applicable; this is data-preservation behavior, not a new product claim |
| Future mobile | No implementation is authorized; reuse the shared planner policy if mobile account linking is later approved |

## Unnotarized desktop preview and asset authorization

Decision date: 2026-08-31. Ticket: 113.

The owner authorized an ad hoc signed Apple Silicon preview using Cadence's
existing identity and local data. Apple enrollment, Developer ID signing,
notarization, and original final-release acceptance are explicitly deferred,
not passed. They must not block preview preparation. macOS 14 remains the
declared minimum; compatibility requires actual testing.

Separate candidate-building prerequisites from final release checks. Preserve
strict production checks, signature/archive validation, data protection, and
honest updater evidence. Prepare previews and a dedicated HTTPS update feed
locally for `emixd12/habit-tracking-app`; public artifacts or feed exposure
required approval of the concrete files and destination. Ticket 113 and
`docs/DESKTOP_RELEASE.md` own the completed preview record; Ticket 115 owns
Apple-trusted distribution.

The owner confirmed ownership and authorized distribution inside Cadence of the
six exact file/hash pairs in `docs/qa/2026-08-30-desktop-asset-provenance.md`.
Do not request the same permission again. Existing MIT asset exclusions,
third-party notices, and reserved trademark rights remain unchanged. This does
not authorize unrelated relicensing or public hosting.

## Apple-trusted desktop distribution split

Decision date: 2026-08-31. Tickets: 113 and 115.

The owner closed Ticket 113 around its completed unnotarized Apple Silicon
preview and updater acceptance. Ticket 115 now owns Apple Developer Program
access, Developer ID Application signing, notarization submission and stapling,
quarantined notarized-DMG Gatekeeper acceptance, and actual Apple Silicon
macOS 14 execution. Ticket 115 is deferred because those resources are
unavailable. Marketing must not claim notarized or generally available
distribution until Ticket 115 passes.

Production checks remain strict. The current preview versions both use SQLite
schema 6, so shipped-migration testing is not applicable to Ticket 113. Native
rollback tests remain current evidence. The first future schema-changing desktop
update must upgrade an older installed version through the real updater after a
protected database backup. Do not create a disposable migration build or a
separate migration ticket now.

## macOS 14 runtime acceptance deferral

Decision date: 2026-09-27. Ticket: 115.

The owner deferred macOS 14 runtime acceptance. It no longer blocks Ticket 115.
Keep the declared and compiled macOS 14 deployment target unchanged. Run the
production acceptance matrix on the current Apple Silicon host and record the
exact tested macOS version and build for each candidate. Do not claim macOS 14
compatibility or support for untested newer versions. Developer ID signing,
notarization, stapled app/DMG verification, quarantined downloaded-DMG
Gatekeeper launch, production Keychain, and upgrade acceptance remain gates.

## Desktop native reminder horizon

Decision date: 2026-08-30. Tickets: 108 and 112.

The owner accepted replacing guaranteed 30-day native coverage with a clearly
displayed OS-limited horizon. Keep 30 days as the target and schedule nearest
eligible reminders first. Verify retained pending requests through OS readback.
Report contiguous coverage only; the first missing intended request ends it.
Clearly disclose the actual scheduled-through date/time, shorter coverage, and
unavailable verification. Scheduling callbacks alone do not prove retention.

The native probe's 100-of-128 retained requests motivated this change; it does
not establish a universal 100-request cap. Reconcile on launch, resume, local
day change, and relevant mutations without hardcoding that observed ceiling.

This decision permits a shorter verified horizon, not silent truncation or a
background helper. Hosted reminder semantics stay unchanged. Native activation
proof still precedes broad refactoring, and all other implementation, parity,
and release requirements remain. This decision does not complete Ticket 108.

## 2026-09-07: Recurring Note shortcuts contract (Tickets 126–128)

Implement deterministic repeated-text matching independently of provider selection.
Use a separate owned shortcut-state table and existing guarded Note saves. This
preserves historical Note meaning and gives web/desktop the same offline-capable
review workflow. The finalized limits, source exclusions, lifecycle, and insertion
rules are in PRODUCT_SPEC; storage and privacy are in DATA_MODEL and EXPORT_FORMATS.

Imported inline Occurrences and saved shortcut-assisted Notes never count as
fresh evidence. Accepted edits remain user-controlled. Removal retains only a
90-day suppression key, not the deleted text. Native backups and account sync
retain state; portable tracking exports omit assistance metadata. Feature switches
synchronize, but cloud consent never does. Provider evaluation uses synthetic
Notes only and cannot imply permission to send personal Notes or incur new costs.

## 2026-09-15: Day-progress timeline promoted to Tickets 132–137

The owner approved ticket creation for a continuous left-side timeline beside
unchanged ledger rows. Whole current/future days remain connected; item-only
time labels and a moving dot provide temporal orientation. Readability takes
priority over exact proportional spacing when items collide.

The owner answered five scope questions:

- Deliver web and desktop together.
- Require Cadence sign-in and use the same Google account for Calendar.
- Estimate duration from tracked averages when sufficient; otherwise use unknown.
- Show overlap cues only; leave rearranging for a future ticket.
- Cache the displayed external-event range on desktop and label stale data.

The planned product/UI contracts and Tickets 132–137 own the details. Google
access is read-only. Calendar editing, other accounts/connectors, and native
mobile stay deferred. Ticket 132 validates layout and statistical defaults;
Ticket 134 verifies provider capabilities and secure credential custody.
This decision authorizes planning, not implementation or provider deployment.

## 2026-09-16: Day-progress UI accepted; external-event infrastructure next

The owner explicitly closed the seventh-revision UI review and requested connector
infrastructure before minor design polish. Ticket 132 is complete; this does not
claim production or native release acceptance. Tickets 133–137 retain those gates.

Ticket 134 owns a documented, versioned external-event interface, using the
existing shared types. Preserve scheduled starts, ends, derived duration or
unknown, timezone, recurrence identity, availability, provenance, and coverage
for future consumers. `docs/EXTERNAL_EVENT_CONTRACT.md` defines acceptance.
Use MCP's schema/capability ideas without adding an MCP server or generic plugin
framework. Dynamic rearranging, model invocation, and Calendar writes remain
deferred. Ticket 137 verifies interface documentation alongside the combined release.

Superseded in part on 2026-10-18: the "no MCP server" line no longer applies.
See "2026-10-18: Cadence MCP server and AI plugins" below.

## 2026-09-18: Cadence Daily Brief selected as the first external consumer

Historical decision: the September 20 correction below supersedes the external
consumer, invocation, delegated-auth and model-selection assumptions.

Decision date: 2026-09-18. Tickets: 145–148.

The owner selected **Cadence Daily Brief**, a private external daily-planning
advisor, as Cadence's first external consumer. This decision accepts planning
for the smallest authenticated read-only interface. It replaces the proposal's
manual-copy recommendation. Historical launch exclusions remain unchanged
except for this explicitly planned external read-only consumer.

Cadence Daily Brief may read relevant Cadence context and separately authorized
connector context. The initial connector is the existing read-only Google
Calendar connection. The contract may support other relevant connectors later,
but this decision adds no connector, generic framework, or MCP requirement.
Connector consent for Cadence does not authorize onward disclosure. The consumer
needs its own revocable, account-bound consent for each data class and connector.

The advisor may suggest priorities, timing, sequence, and schedule changes. It
cannot execute a suggestion. Read authority never grants write authority.
Cadence and provider writes are an intended future phase, not a permanent
exclusion. That phase must separately define named operations, permissions,
preview, explicit human approval, stale-context checks, conflict handling,
idempotency, audit history, revocation, and atomic apply behavior.

The initial interface includes only the current local day's active Behavior and
Occurrence facts needed for planning: opaque consumer-scoped references, title,
local date, scheduled instant and exact/window bounds, status, duration seconds
or unknown, source, sample count, and lookback days. Its envelope includes schema
version, timezone, capture/expiry, Cadence revision, grant generation, and completeness. Initial connector context includes
only opaque event/calendar/recurrence-instance references, timed interval or
all-day date span, duration or unknown end, source timezone/fallback, event state,
availability, current-user response, connector kind, schema/adapter versions,
coverage, fetched time, revisions/generations, freshness, completeness, and failures.
It excludes Calendar title, description, location,
attendees, organizer, conference data, attachments, source URLs, and provider
identifiers by default. Missing, stale, or partial connector data never means free
time.

Ticket 146 plans the minimal shared day-context service. Ticket 147 plans
consumer-bound authentication, consent, and the bounded read API. Ticket 148
plans the private advisor integration and acceptance. The hosted first consumer
requires a linked Cadence account. Account-free desktop stays available and gains
no native helper. Web owns the initial service and API. Marketing changes only
after an implemented capability supports a public claim. Native mobile remains
deferred.

This is planning approval only. It authorizes no live data transmission, model
call, provider action, or write. The consumer and read-only scope are settled;
Tickets 146–148 do not require another consumer-selection confirmation.

## 2026-09-20: Cadence Daily Brief belongs inside Cadence

Decision date: 2026-09-20. Corrects the September 18 decision and Tickets 145–148.

The owner clarified that Cadence itself displays the daily briefing. On first app
opening, a text bubble emerges from the existing horse. The user can dismiss or
ignore it. Cadence gathers Behaviors, completion history and connected Calendar
facts; the AI writes the briefing; Cadence displays the result. “Approved daily
summary” meant the model's input information, not a prewritten output or approval
step. The product must not require approval of each briefing.

Reuse existing sign-in. The model runs behind Cadence's server boundary with no
account credentials or execution tools. Read-only allows recommending priorities,
timing and schedule changes, but never marking behaviors complete or editing
Calendar events. Future writes remain separate intended work.

The owner selected OpenAI Luna 5.6 initially and requested an agent-agnostic
architecture. Use `gpt-5.6-luna` through one replaceable server adapter over neutral
facts/result contracts. A separate consumer host, delegated OAuth client, advisor
login and general agent framework are no longer required.

The former source acceptance remains dated evidence. Reopen Ticket 146 for bounded
completion history and first-party fences. Re-scope Ticket 147 to authenticated
server generation and model-data controls. Re-scope Ticket 148 to automatic
horse-bubble presentation and web/linked-desktop acceptance. Align documentation
before continuing runtime implementation. The stable plan path remains
`docs/plans/first-external-consumer.md`.

Web and linked online desktop receive the planned horse bubble; account-free and
offline desktop tracking remain available. Hosted context excludes unsynced/local
records. Marketing gains no claim until implementation and acceptance; native
mobile stays deferred. Preserve existing style and Timeline controls. The plan's
once-per-local-day/install dismissal policy is an implementation default, not an
additional explicit owner decision. Model-data disclosure, actual access, retention,
provider requirements and live testing still need concrete implementation evidence.

## 2026-09-20: Ticket the internal briefing control surface

The owner asked for tickets following the proposed workbench for tone, scope,
reference materials, suggestion options and rescheduling/planner logic. Tickets
151–155 capture that planning request. They extend the existing design bench,
retain provider-neutral configuration, and compare outputs against fixed facts.

The planned first slice uses curated references and deterministic constraint
checks before model explanation. Planning produces recommendations only; applying
moves remains separately scoped. The internal workbench does not replace the
in-app horse bubble or add a customer admin dashboard. Configuration drafts do
not change the active daily briefing until a reviewed configuration rollout.

This records authorization to create the tickets. It does not mark implementation,
UI acceptance, live-data transmission or deployment complete. Cross-platform impact
and verification requirements are stated in each ticket.

## 2026-09-21: Travel uses current location and complete-trip occupancy

The owner corrected Ticket 160's initial manual-only, driving-only, per-request,
advisor-only proposal. The accepted direction routes proactively from usable
location pairs, with permitted current device position as the default immediate
origin. Behaviors gain optional locations. Calendar locations remain event-owned;
precedence depends on origin, destination and planned-leg roles.

Later correction on the same date supersedes the earlier global saved-base rule.
A missing base suppresses only the final return recommendation; return time stays
unknown. Recommend current location → first event and plan A → B → C whenever
the relevant locations, times and mode are usable. Recalculate affected legs when
those inputs change. For the next immediate departure, current device position
overrides where the schedule predicted the user would be.

Use the saved base for the final return when one exists. Never insert a return to
base between successive events automatically or substitute the outbound origin
for a missing base. Known outbound and event-to-event travel remains in Timeline
occupancy and collision detection. Unknown return time cannot establish complete-trip
availability. Onboarding requests a base when the immediate origin is unavailable,
without blocking otherwise usable event-to-event legs.

Support multiple transport modes. Include departure, attendance, onward travel
and return in derived occupancy and collision detection. Reuse existing magenta
Timeline/collision presentation. Show Calendar locations with Google Maps or a
supported preferred-navigation link. Saved locations persist until edited/removed;
estimate expiry does not reintroduce per-trip origin approval.

The revised brief is `plans/travel-departure-discovery.md`. Tickets 162–165 cover
web and desktop implementation, shared rules, existing UI and release acceptance.
Marketing claims need deployed evidence; native mobile remains deferred. This
decision approves product direction. Discovery does not perform provider setup,
location reads, private routing or deployment. Provider-use and model-disclosure
requirements remain implementation/release work.

## 2026-09-26: Ticket advisor recovery and structured recommendations

The owner reported absent or stuck-loading advisor output and overly terse advice.
They explicitly clarified that routing means both travel/departure timing and
fitting Behaviors around Calendar events. They approved the proposed direction
and requested implementation tickets after the source analysis.

Tickets 168–174 record recovery first, bounded analysis evidence, combined day
planning, adherence timing/load patterns, recurring obstacles/decision recording,
useful prose with occasional tips, and workbench/release evaluation. The export
prompt library seeds the analysis lanes. Each lane must state its source needs,
coverage, sample sufficiency and limitations; future connectors may add evidence.

Daily Brief remains read-only in the existing horse bubble. Permit concise
historical evidence when it explains a practical tip, while retaining the ban on
routine ledger recaps and generic coaching. Unresolved is not failure, correlations
are not causes, and recorded marks do not prove actual performance times.

This authorizes filing the implementation scope, not executing it. No code,
consent, provider configuration or deployed behavior changes. Optional sources
and travel-to-model use retain their explicit disclosure/provider gates. Existing
release evidence remains open where unverified; Ticket 174 coordinates it.

## 2026-09-26: Implement advisor analysis behind a candidate preset

Tickets 168–173 are implemented in source; Ticket 174 evaluation is in progress.
Implementation decisions, recorded for owner review:

- Recovery allows one automatic start plus three deliberate retries per installation,
  local day and disclosure revision, including after server completion. A Timeline
  change or expiry withdraws delivered text and offers a refresh instead of keeping
  possibly outdated advice on screen.
- Analysis lanes are deterministic and threshold-based. The model receives at most one
  selected finding, never internal records. Reminder history and Notes need separate,
  revocable disclosures, enforced in the database. Older clients' saves revoke them.
- The production default selects no lanes. `advisor-analysis` is a candidate preset;
  promotion is a reviewed repository change after owner wording review.
- Travel stays out of model input. The bubble shows travel lines calculated from
  existing evidence, labeled as not written by the model.
- The model payload now carries deterministic local-time labels. Synthetic runs showed
  that the model stated UTC instants as local times, a defect that predates these tickets.
- Historical Calendar associations report unavailable; no historical Calendar read
  was added.

## 2026-09-27: Replay-based briefing bench and stored daily brief

Historical decision record, reconciled October 21, 2026. The later workbench
execution uses Tickets 175–177 and 182–184; Tickets 178–181 belong to desktop
release work. Ticket 185 remains the stored-brief lifecycle gate. Its later
packet calls the 07:00 cutoff pending despite the confirmation recorded below;
reconcile that discrepancy without assuming the owner withdrew the instruction.
This entry preserves the original direction and does not activate storage or
supersede current consent, privacy, deployment or acceptance gates.

The owner asked to test the advisor across many days and all lanes on their own
dogfooded account, with less clutter, and consented to using their data (including
model transmission) for this evaluation. They decided: the day's brief is the first
run at or after 7:00 AM local, stored so later openings and a reopen after dismissal
show it without a new model run; the workbench budget rises to 100 model calls per
hour; workbench runs are saved with their settings in compact, git-ignored local
storage; replay reads Google Calendar for past dates.

This reverses the documented "no stored briefing text" and "do not reopen dismissed
output" rules once implemented. `docs/plans/briefing-bench-refactor.md` records the
pain points, current system, conflicts to resolve and phases (proposed Tickets
175–181). No code changed with this decision. The owner confirmed the 7:00 AM
interpretation: the first opening at or after 7:00 AM local generates and stores the
day's brief; earlier openings show none. Past Calendar reads under Google
verification remain to be confirmed before their phase.

## 2026-09-27: Briefing workbench saves reviews locally, including account captures

The owner asked to implement Phases 0–2 of the briefing-bench audit
(`docs/plans/2026-09-27-briefing-bench-review.md`) as Tickets 175–177, and authorized
full account capture for the development workbench.

- The complete rendered brief is the review unit. The editorial target is a roughly
  45-second read: one or two planning points and at most one supported observation.
  80–120 visible words is a working range, not a validated formula.
- The workbench saves cases, candidates, runs, prose feedback, agent proposals and
  owner decisions under `.local/briefing-bench/`. This replaces the earlier rule that
  private comparison output stays in memory and clears when the tab is hidden.
  Account cases save the captured inputs once so they can be rerun exactly. Storage
  is owner-partitioned, 0700/0600, expires after 30 days and supports deletion.
  Expiry blocks reads and writes. Physical cleanup runs when the local workbench
  accesses expired cases; no background deletion runs while the workbench is closed.
  `.gitignore` only prevents commits; it is not access control.
- A saved case reruns on its captured clock. Reruns still need current consent: same
  owner, enabled briefing, captured sources still disclosed, and captured Behaviors
  still active. A deleted or archived Behavior withdraws the case from reruns.
- Feedback becomes a proposal through a Markdown packet read by an existing coding
  agent. No agent framework or embedded chat is added. Proposals are validated and
  displayed, never executed, and never become production rules; promotion stays a
  reviewed repository change.
- Model-weight training, historical reconstruction (Phase 3), batch and lane-preview
  review with call budgets (Phase 4), promotion (Phase 5) and stored daily briefs
  are not implemented.

## 2026-09-30: Daily Brief evaluation criteria and versioned coverage profiles

The owner supplied Ticket 184's evaluation criteria before reviewing candidate outputs.

- Useful briefs provide actionable adherence insights through behavioral analysis
  and planning for the day's Behaviors and outside connector events. Use available
  evidence within existing authorization, disclosure and evidence-quality limits.
- The complete brief has a general one-minute reading cap. Prefer concise, precise
  wording. This supersedes the earlier 45-second evaluation target. A configurable
  reading length remains a possible future setting, not an implemented feature.
- Quiet days prioritize supported longitudinal insights over day-management tips.
- Prefer different analysis lanes across days, while revisiting persistent patterns
  of high importance or impact when useful. Wording variation may help presentation;
  it does not itself remove substantive repetition.
- The initial coverage is six tuning cases, ten reserved evaluation cases and one
  seven-day sequence. Name it `daily-brief-balanced@1`. Support distinct coverage
  profiles and retain their revisions and evaluation iterations separately.

`docs/plans/2026-09-28-briefing-owner-review.md` defines this first profile and its
frozen cases. `docs/qa/briefing-workbench.md` records iteration state. Candidate
acceptance, promotion, deployment and stored-brief decisions remain separate.
This is an evaluation direction; runtime policy and production presets are unchanged.

## 2026-10-08: Rename the repository to emixd12/cadence

Ticket 186. The owner renamed the existing repository; it keeps ID `1261353608`,
history, releases and settings. This supersedes the source URL in "Marketing
content, retention, and legal publication": Cadence's public MIT source is
`https://github.com/emixd12/cadence`. The name `habit-tracking-app` must stay
unused so GitHub keeps redirecting old links and installed desktop update feeds.
Historical Trust evidence stays at its original Pages URLs through the
`emixd12.github.io` archive. The local Supabase project ID `habit-tracking-app`,
package names, desktop identity and production domains are unchanged.

## 2026-10-18: Cadence MCP server and AI plugins

Decision date: 2026-10-18. Tickets: 220–232. Brief: `docs/MCP_INTEGRATION.md`.
Operation contract: `docs/MCP_CONTRACT.md` (Ticket 221).

The owner directed Cadence to ship one remote MCP server plus Claude and ChatGPT
plugins. A connected AI client may read all of the user's tracking data and make a
small set of scoped writes that the user confirms in that client. Wave 1 is
Tickets 220–223.

Owner decisions:

1. **Sign-in model.** Cadence runs its own OAuth 2.1 authorization server. It
   issues opaque access and refresh tokens. Tokens are bound to the MCP URL
   (audience), stored only as hashes, and revocable at once. Refresh tokens
   rotate, and reuse revokes the token family.
2. **Write tools.** Occurrence status, Occurrence notes, create Behavior, edit
   Behavior, and archive and restore a Behavior. No deletes. Categories,
   settings, timezone, and the account stay unchanged through MCP.
3. **Facets readiness.** Foundations only: client attribution, retry-safe
   (idempotent) writes, external record links, and "changed since" reads. Facets
   sync, a REST API, and webhooks are follow-ups in `docs/FUTURE_UPDATES.md`.
4. **Developer docs.** A `/developers` section on cadence-me.com, inside
   `apps/marketing`.

Authorization rationale. Supabase's OAuth server was rejected. Its OAuth tokens
are standard Supabase JWTs with `role: authenticated`. Existing RLS policies and
authenticated RPCs would admit them for the same `sub`, and no documented control
blocks the Supabase Auth user API. Revoking a grant also does not invalidate an
issued JWT before `exp`. `docs/qa/advisor-auth-isolation.md` records these
findings. Cadence-owned opaque tokens avoid all three problems: the token is
useless outside `/mcp`, and every request checks the live grant. Server code then
acts as the user through normal RLS with a short-lived internal token (Ticket
223). The service role is limited to token-endpoint functions.

Separate read and write grants. `cadence.read` is required. The write scopes
`cadence.occurrences.write` and `cadence.behaviors.write` are separate grants. The
user can switch either off on the consent screen. A read grant never authorizes a
write, as `docs/INTEGRATION_PLAYBOOK.md` requires.

Facets boundary. Cadence tracks Completed and Not Completed adherence for
routines that may be created elsewhere, such as in Facets. Doses, amounts,
refills, inventory, and medication metadata stay outside Cadence. The
"Medication tracking" decision above is unchanged.

AI scope. Outside AI clients may call scoped Cadence tools at the user's
direction. Cadence still ships no general AI coaching or chat and no server-side
autonomous execution. The in-app Daily Brief stays read-only (Tickets 146–148).

Conflicts this decision resolves:

- "2026-09-16: Day-progress UI accepted" said to use MCP's ideas "without adding
  an MCP server." That line is superseded. The external-event contract is
  unchanged.
- `docs/FUTURE_UPDATES.md` deferred the MCP transport and required "a scoped
  ticket and privacy review" before MCP tools. Tickets 220–232 are that ticket
  set, and Ticket 231 is the privacy review. The deferral is removed.
- `docs/qa/advisor-auth-isolation.md` says a custom OAuth or opaque-token
  framework "would violate the ticket's stated constraint." That constraint
  belonged to Ticket 147. This decision adopts a Cadence-owned OAuth server for
  MCP. The QA record stays as dated history, and the advisor endpoint stays
  fail-closed.
- `AGENTS.md` listed "General AI coaching/chat and autonomous execution" as out
  of scope. It now states that outside clients calling scoped tools at the user's
  direction are in scope.
- `AGENTS.md` says Cadence is "not a medical dosing app." That stays true. The
  Facets foundations are adherence-only.
- `docs/INTEGRATION_PLAYBOOK.md` allows no connector SDK or provider registry
  before a second accepted integration. The integration operations layer is one
  transport adapter over one contract. It is not a registry or SDK.

Platform impact: web hosts the OAuth server, consent screen, Connected apps, and
MCP endpoint. Desktop gets no code in v1; linked desktop sees MCP-made changes
through existing sync, and account-free desktop data is unreachable. Marketing
hosts developer docs and listing disclosures. Future mobile is not applicable;
a later client can reuse the contract.

This decision authorizes the tickets. It authorizes no hosted migration push,
signing-key import, deployment, legal publication, or directory submission. Those
remain owner-only actions.

## 2026-10-17: Travel redesign budget, Behavior Where and model input

The travel review found hosted routing stopped since September 25 because the
nonrenewing 40-refresh pilot budget ran out. The owner decided:

- Travel spend has an absolute ceiling of US$5 per user per month at Google list
  price. The ceiling is permissive; the design should spend well below it.
- Behavior Where is optional: Not set, Anywhere, Home or a saved place. Not set
  differs from Anywhere. Cadence may suggest a Where from completion place labels
  stored only after a separate opt-in. A suggestion never changes a Behavior.
- The Daily Brief model receives slow-changing travel facts, learned travel habits
  and a weather outlook. Core calculates all times. Exact leave-by times stay in the
  calculated line beside the brief. Addresses, coordinates, place IDs and raw
  provider responses never reach the model.
- Travel Settings shrink to the toggle with its disclosure, Home and usual travel.
  Learned values replace buffer settings.

Tickets 213–219 record the scope. This decision approves product direction only.
It grants no provider spending, migration, deployment, new provider or model-data
transmission. The disclosure update and the Google terms review gate model input.

## 2026-10-18: Google route data in model input; legal register

The owner set a risk regime for Google Maps data in Daily Brief model input:

- Cadence may send the model only its own deterministic conclusions derived from
  Google route data. Examples: "run fits before the afternoon trip: yes", "travel
  day", "the Home Behavior does not fit today because of travel".
- It never sends route durations, rounded trip lengths, leave-by times, or anything
  from which a route duration can be recovered. A departure time shown next to an
  event time, for example, reveals the duration.
- Exact timing stays in the calculated line beside the brief.
- The owner accepts this as a business risk without asking Google first. Asking Google
  in writing stays an open item.

This replaces the Google terms review gate from the 2026-10-17 decision. The
disclosure update still gates model input.

The owner also created one legal register, [`docs/LEGAL.md`](LEGAL.md), for all legal
matters and questions. Entry L-001 records this regime. Open questions from
`docs/plans/2026-10-17-weather-provider-comparison.md` moved there.

## 2026-10-18: Weather provider is Open-Meteo

The owner selected Open-Meteo as Ticket 218's weather provider, as recommended in
`docs/plans/2026-10-17-weather-provider-comparison.md`. Its CC BY 4.0 licence allows
caching one forecast per area per hour, sharing it across users and sending derived
facts to the model. It covers the world with hourly forecasts.

- `docs/COSTS.md` assumes the API Standard plan at US$29 per month. The plan choice
  stays open in `docs/LEGAL.md` entry L-008.
- The weather area comes from the device position (`docs/LEGAL.md` entry L-002).
- The Google Weather API would conflict with the regime above, because its forecast
  facts would be Google content in model input.

This selects the provider. Buying the plan and creating the API key wait for the
owner's authorization when Ticket 218 is implemented.

## 2026-10-19: Accept hosted custody of the iCloud app-specific password

Ticket 240. The owner accepted the documented risk that Cadence's hosted server
holds a sealed iCloud app-specific password, although Apple does not limit that
password to Calendar; it can reach at least iCloud Mail and Contacts. Cadence
still uses it only for read-only CalDAV `PROPFIND`/`REPORT` calls, and disconnect
and account deletion still tell the user to revoke it. This unblocks owner-run
live tests with a real Apple credential. Hosted migration, deployment and user
release remain separate approvals.

## 2026-10-21: Request Calendars.Read for Outlook Calendar

Ticket 242. Live testing showed Microsoft Graph rejects personal Microsoft
account tokens that carry only `Calendars.ReadBasic`, contrary to its permission
tables; `Calendars.Read` works. The owner requires personal accounts to work, so
the Outlook connector requests `Calendars.Read` for all Microsoft accounts. This
supersedes the earlier choice of `Calendars.ReadBasic` as the least-privileged
scope. Cadence still requests only the contract's fields and never downloads
bodies, attachments or extensions; disclosures say Microsoft's permission is
broader than what Cadence reads.

## 2026-10-22: Travel budget posture confirmed

Tickets 213–219. The owner confirmed the posture that the October 17 records marked as
an assumption. The US$5 travel ceiling applies per user per calendar month, in the
user's timezone, and covers Google Maps calls only. Hosting, the Daily Brief model and
weather are tracked separately in `docs/COSTS.md`. This matches the implemented
monthly ledger in Ticket 213. Recorded from the owner's October 22 decisions, relayed
by the orchestrating agent session.

## 2026-10-22: Privacy conflicts never block development before launch

Until the pre-launch privacy pass, privacy, disclosure and marketing-language
conflicts are logged in `docs/MESSAGING_CHANGES.md` and never block development.
In-progress work proceeds as if no privacy policy constrains it. The pass is not yet
ticketed. Provider-terms and licence questions stay in `docs/LEGAL.md`; `docs/LEGAL.md`
L-011 moved to P-003. `AGENTS.md` ("Privacy changes") states the rule. This decision
changes no hosted text and authorizes no deployment. Recorded from the owner's October
22 decisions, relayed by the orchestrating agent session.

## 2026-10-22: Ticket 165 macOS location permission and directions test

Signed Cadence for Mac 0.1.3 was published on October 22, 2026 (Tickets 115, 178 and
181). In September testing of signed rc.3, macOS did not show the first location
prompt; enabling Cadence by hand in Location Services worked
(`docs/qa/travel-release.md`, September 29). That file records no 0.1.3 retest. The
owner chose both options:

- A: in-app guidance for the manual macOS permission path, System Settings › Privacy &
  Security › Location Services › Cadence.
- B: investigate why the first permission prompt does not appear.

The navigation directions test runs after Ticket 215 deploys. Platform impact: desktop
implements A and B; web, marketing and future mobile are not affected. Recorded from
the owner's October 22 decisions, relayed by the orchestrating agent session.

## 2026-10-22: Ticket 216 "I'm here" place markers and confirmed starting values

The owner chose option B. Place positions come from the user's own device: the user
records an "I'm here" marker at Home or a saved place, through a UI that asks the user
to record it. Cadence compares the completion position with those markers. It fetches
no Google coordinates and compares nothing with them, which resolves `docs/LEGAL.md`
L-003.

- The distances and suggestion rules in Ticket 216 are confirmed as starting values.
  They are versioned and auditable, so a later change is traceable.
- The user chooses label retention from two or three options. This replaces the fixed
  90-day proposal.
- Full JSON export of labels and markers moves to backlog Ticket 244. It does not
  block Ticket 216.
- Privacy-text changes are logged as `docs/MESSAGING_CHANGES.md` P-001.

Recorded from the owner's October 22 decisions, relayed by the orchestrating agent
session.

## 2026-10-22: Ticket 217 starting values confirmed

The owner confirmed Ticket 217's proposed defaults and step sizes as starting values:
a 10-minute get-ready time, a 5-minute arrival buffer, 5-minute feedback steps within
0–30 minutes, and at most one leave-time question a day. Privacy-text changes for
stored habits and feedback taps are logged as `docs/MESSAGING_CHANGES.md` P-002.
Recorded from the owner's October 22 decisions, relayed by the orchestrating agent
session.

## 2026-10-22: Ticket 218 free Open-Meteo plan for testing and a fixed margin table

- Development and testing use the free Open-Meteo plan. The paid API Standard plan is
  required before commercial use; `docs/LEGAL.md` L-008 stays open until Cadence
  subscribes.
- The weather margin is a versioned, fixed table: minutes per weather condition, never
  a share of trip time.
- Privacy and attribution items are logged as `docs/MESSAGING_CHANGES.md` P-003.

This supersedes the open plan choice in "2026-10-18: Weather provider is Open-Meteo".
Recorded from the owner's October 22 decisions, relayed by the orchestrating agent
session.

## 2026-10-22: Ticket 219 disclosures logged, not blocking

The Daily Brief model-data disclosure, the re-consent for travel, habit and weather
facts, and the marketing language are logged as `docs/MESSAGING_CHANGES.md` P-004 to
P-006. They do not block development. This supersedes, for development, the
disclosure gate in "2026-10-17: Travel redesign budget, Behavior Where and model
input" and "2026-10-18: Google route data in model input; legal register". The
written question to Google about the `docs/LEGAL.md` L-001 regime is sent from
info@identityscaffolding.com; L-001 stays accepted risk. Recorded from the owner's
October 22 decisions, relayed by the orchestrating agent session.

## 2026-10-23: Ticket 219 live conclusions reach the brief through a signed token

The owner chose Option A. The travel routes response carries a server-signed (HMAC)
token that holds only Cadence's deterministic route and weather conclusions. The
Daily Brief request returns the token, and the server verifies it before the
conclusions enter model input. This needs a new server-only secret and makes no
extra Google calls. Live conclusions reach the model only after the secret is
provisioned.

Option B, routing the day again during brief generation, was rejected: it adds paid
calls and breaks Ticket 170's rule against extra paid routing merely to generate
prose. The `docs/LEGAL.md` L-001 regime still applies, including its open point on
yes/no conclusions that bound a route duration from one side. Privacy text: P-004 in
`docs/MESSAGING_CHANGES.md`.

Ticket 219 implements the token on the travel release train (PR #138). Platform
impact: web hosts the token and its verification; linked desktop uses the same hosted
routes and brief generation; marketing claims are reviewed under P-006; future
mobile would use the hosted path. Recorded from the owner's October 23 decisions,
relayed by the orchestrating agent session.

## 2026-10-23: Place-label counts cover the suggestion window and full history

Daily Brief model input carries per-Behavior place-label counts for two periods,
labeled separately: the 60-day suggestion window and the user's full retained label
history. This keeps the retention copy's promise that longer retention lets the
advisor learn more. Counts carry no place keys, positions or text. Privacy text:
P-001 and P-004 in `docs/MESSAGING_CHANGES.md`. Recorded from the owner's October 23
decisions, relayed by the orchestrating agent session.

## 2026-10-23: Dev-signed desktop builds; the owner gates notarization and publication

The owner is Cadence's only user. Each desktop change had been producing its own
notarized release candidate, with an owner approval, two-Mac installed acceptance, a
release packet and publication steps. Nine Developer ID candidates were built after
September 27, and only 0.1.3 was published. Signing and notarization themselves took
about three minutes for the 0.1.5 candidate.

- A dev-signed build carries the production Developer ID signature, entitlements and
  provisioning profile, without a secure timestamp. It is not notarized, has no DMG or
  updater archive, and is never published. Building it contacts no Apple service. `apps/desktop/scripts/release.mjs dev-build` builds it and
  `apps/desktop/scripts/install-dev-build.mjs` installs it. Commands, version rules
  and rollback: `docs/DESKTOP_RELEASE.md`, "Dev-signed builds".
- Standing approval: agents may build dev-signed builds and install them on the
  owner's Macs without asking each time. Installation goes through the install
  script, which keeps its protected copies. Cadence must already be quit; agents
  never quit it. Builds come from main, or from a branch whose SQLite migrations
  match `origin/main`.
- A dev-signed build satisfies a ticket's installed desktop acceptance. Checks that
  need a notarized or downloaded artifact stay with releases: Gatekeeper on a
  quarantined download, the DMG, and updates from the published feed.
- Still the owner's call each time: any Apple notarization submission (`release.mjs
  build`), any upload, feed or marketing-link change, `--allow-unmerged-migrations`,
  and restoring a protected database copy, which discards later changes.
- The owner decides when a batch ships as a notarized release. Merging a desktop
  change no longer implies a signed candidate. The release gates in
  `docs/DESKTOP_RELEASE.md` are unchanged.

Platform impact: desktop release tooling only. Web, marketing and future mobile are
not affected. Recorded from the owner's October 23 instruction in the release-process
session.

## 2026-10-23: Remove the "not a medical dosing app" agent directive

The owner removed "not a medical dosing app" from the `AGENTS.md` product
description. Agents kept raising it against advisor work (for example, Daily
Brief moves for medication Behaviors), and it is not meaningful during
development. "Medication dose tracking" is also removed from the out-of-scope
list; no dose-tracking feature is planned or ticketed by this change. Public
README and marketing wording is unchanged; review it in the pre-launch privacy
and marketing pass (`docs/MESSAGING_CHANGES.md`).

This supersedes the line in "2026-10-18: Cadence MCP server and AI plugins"
that says the phrase "stays true."

## 2026-10-24: Right-sized desktop release acceptance and a version-free download link

Cadence for Mac 0.1.3 shipped on October 22 after three notarized candidates. Each one
repeated the full two-Mac installed matrix and a long packet. Moving the download link
then took a marketing PR, a production marketing deployment and a Trust redeploy. The
owner approved three changes, quoted below. This entry supersedes the October 23 line
"The release gates in `docs/DESKTOP_RELEASE.md` are unchanged."

- **Acceptance.** Every notarized release after 0.1.3 needs four checks on the exact
  artifact:
  - all 14 artifact checks in `release.mjs build`;
  - notarization, plus Gatekeeper on a quarantined download;
  - an upgrade from the last published version, with the data comparison;
  - the real updater, when the SQLite schema changes or the last published version
    changed its updater files.

  Area checks run only when `git diff` from the last published commit touches their
  files. They cover sign-in callback replays, session renewal and revoked-session tests,
  Calendar callback replays, native reminders, and the second Mac or a new macOS user.
  Evidence from a dev-signed build or an earlier candidate counts while those files are
  unchanged. Packets follow `docs/qa/desktop-release-packet-template.md`. The file lists
  are in `docs/DESKTOP_RELEASE.md`, "Release acceptance".
- **The test Mac stays on the last published release.** Dev-signed builds go only to
  the owner's Mac. This narrows the October 23 standing approval, which covered both
  Macs.
- **The real-updater test runs during publication.** Published builds read only the
  stable feed. So the stable feed changes first, and the test Mac updates through it and
  passes the data comparison. Only then do the download link and the preview feed move.
  On failure, the previous feed is restored.
- **The download link is version-free.** The `desktop-stable` release carries a copy of
  the current DMG named `Cadence_aarch64.dmg`, and **Download for Mac** links to it.
  Each publication replaces that asset, so it needs no marketing PR, deployment or Trust
  marketing-ID refresh. The public Trust evidence never requests a release asset, and
  the files it digests were byte-identical before and after the change (October 24).
  Every merge to `main` still rebuilds marketing and needs the Trust refresh.
- **One upload authorized.** The owner authorized uploading a copy of the published 0.1.3
  DMG (SHA-256 `aaa4ce67a79622584cd82ebb5111edd966e6834c030871a96b79d950d60e6539`) to
  `desktop-stable` as `Cadence_aarch64.dmg`, before the link change merges.
- **Unchanged.** The owner instructs each notarization, every other upload, each feed
  change, each publication and each merge of a release change.

The owner's words: "I approve all three release-policy changes in PR #143 as proposed,
and I authorize uploading a copy of the published 0.1.3 DMG to the desktop-stable
release as Cadence_aarch64.dmg."

Platform impact: the desktop release process, and the marketing download link
(`INT-MKT-012`). Web and future mobile are not affected. Recorded from the owner's
October 24 sign-off, relayed by the orchestrating agent session.

## 2026-10-24: Local Dagger checks before every push; no Dagger Cloud

The repository defines its CI checks as a Dagger module (`dagger.toml`,
`.dagger/modules/cadence/main.dang`). The owner chose to run them locally only:

- The owner and agents run `dagger check` before every push. Unchanged checks
  return from cache, so repeat verification costs about 1 s on the owner's Mac.
- GitHub Actions `CI` stays the free merge gate.
- Dagger Cloud and Cloud Checks are not used. They cost at least US$20 per month.
- A `ci.yml` step that runs `dagger check` on the GitHub runner is optional and
  not added. The runner starts with an empty cache, so each run would take about
  as long as a cold local run.

The owner's words: "I want us to skip Cloud Checks."

Platform impact: development tooling only. Web, desktop, marketing and future
mobile behavior is unchanged; the Dagger checks build web, desktop frontend and
marketing exactly as `CI` does.

## 2026-10-27: Messaging and compliance is a separate track

The owner separated messaging and compliance work from development. It replaces the
2026-10-22 rule that covered privacy text only.

- `docs/PRIVACY_CHANGES.md` is renamed `docs/MESSAGING_CHANGES.md`. It now covers
  Privacy and Terms, Trust, in-app copy, the user guide, marketing (including the
  README) and provider submissions such as Google OAuth verification. `P-` IDs keep
  their numbers.
- Development tickets log the change and continue. They do not edit that text or
  the tests that assert it unless the ticket says so. Each ticket states its
  messaging impact beside its platform impact.
- Messaging work runs in its own tickets: Ticket 245 (Google verification for the
  Daily Brief Calendar client) and Ticket 246 (pre-launch messaging pass).
- Only outward actions wait on open entries: provider submissions, public launch and
  public listings. Merges, hosted migrations and deployments never do.
- Consequence: PR #152 no longer waits for the Google submission evidence. Ticket 245
  records that evidence. P-012 gates the Google submission, not development.
- `docs/LEGAL.md` keeps provider terms, licences and legal risk decisions.
- No `agents:check` enforcement for now.

## 2026-10-27: Never-run macOS user check removed from release acceptance

The owner removed the "Second Mac or new macOS user" area check from desktop release
acceptance. This narrows the 2026-10-24 "Right-sized desktop release acceptance" entry,
which listed it among the area checks.

- The check is no longer a release gate or a ticket gate. Release packets record it as
  "Not required: removed by owner decision, October 27, 2026".
- The idea stays in `docs/FUTURE_UPDATES.md`, "Never-run Mac or macOS user test
  workflow". In the owner's words, "it should not interfere with development until it is
  added to workflow."
- Its trigger files are dropped from the area-check table. The reminder files remain
  under the Native reminders check.
- Creating a macOS user stays an owner action (`AGENTS.md`).

Platform impact: desktop release process only; web, marketing and future mobile are not
affected. Messaging impact: none.

## 2026-10-29: Google Maps support evidence and continued development

The owner asked to preserve the Google Maps correspondence in the repository's legal
documents and continue developing the feature set. Recorded from the owner's October
29 instruction at 13:15 UTC:

> I think this all should be saved in the repo’s legal documents as evidence that we
> should not worry about this and just continue developing with our feature set

[LEGAL.md L-001](LEGAL.md#l-001-google-maps-content-in-daily-brief-model-input) links
[the sanitized case 76805292 record](legal/2026-10-29-google-maps-case-76805292.md).
Google's support consultation ended without authoritative approval or a finding of
noncompliance. This owner direction is separate from that outcome: it records
continued development, not a legal finding that there is no risk.

L-001 remains medium / accepted risk under the existing October 18 limits. The binary
conclusion and Grounding Lite questions, including one-sided duration inference,
remain unresolved. No existing model-input restriction, runtime gate, public-launch
or provider-submission requirement is removed. The October 22 and October 27 rules
separating development from messaging work are unchanged. No code, public policy
text, deployment or new outreach is authorized by this documentation change.

Platform impact: documentation only; web, desktop, marketing and future mobile
behavior is unchanged. Messaging impact: none.

## 2026-10-29: Claude cloud sessions with provider keys as network secrets

The owner created a personal `cadence` Claude Code cloud environment to start and
steer work from a phone. The owner's words: "I want to enable the setup that
maximizes the capabilities that we can run on the cloud environment. I want to be
able to do as much work as possible from my phone."

- The environment uses Trusted network access.
- The committed SessionStart hook `scripts/claude-cloud-session.sh` installs Node 24
  and dependencies in each cloud session. Local sessions skip it.
- Provider API keys are stored only as the environment's network secrets, so they
  never enter the session VM. Environment variables hold no secrets.
- The Supabase service-role key, app runtime secrets and Apple or Tauri signing
  material stay out of cloud environments.
- A network secret grants no new authority. Hosted writes, deploys, restarts and
  real sends still need the owner's instruction each time.
- Cloud sessions run the required checks as npm commands, not Dagger. The Dagger
  CLI and engine images are outside the Trusted allowlist, and each session would
  start with an empty cache. GitHub Actions `CI` stays the merge gate.
- macOS-only work stays on the owner's Mac.

Procedure and limits: `docs/OPERATIONS.md`, "Claude cloud sessions".

Platform impact: development tooling only. Web, desktop, marketing and future mobile
behavior is unchanged. Messaging impact: none.

## 2026-11-01: Dependabot dispositions for the desktop 0.1.7 release

Emi's release brief for 0.1.7 authorized the agent to decide every Dependabot alert
disposition under this rule: fix every alert a compatible update can fix; dismiss as
`not_used` or `inaccurate` only with evidence of target platforms, features, call
paths and input boundaries; dismiss as `tolerable_risk` only a development-scope
package that is absent from every shipped artifact (the Next.js production build, the
marketing build and the desktop bundle) when no compatible fix exists. An applicable
production or desktop-runtime package without a compatible fix blocks the release.
The Public Trust collector and its tests are unchanged: its dependency check still
requires 0 production audit findings and 0 open Dependabot alerts.

**Rust `zip` (#58 GHSA-m665-v7pm-7grj, #59 GHSA-q7v9-x93c-xqv3, #60
GHSA-8hxf-qr8p-62x4): fixed.** `zip` 4.6.1 reached `Cargo.lock` only through
`tauri-plugin-updater` 2.10.1, which declares it for `cfg(target_os = "windows")`
alone. `cargo tree -i zip --target aarch64-apple-darwin --locked` printed nothing,
so the shipped macOS binary never compiled it. The compatible fix is
`tauri-plugin-updater` 2.14.1, the first release that requires `zip` ^9; it needs
`tauri` ^2.12, which the pinned 2.12.4 satisfies. `Cargo.lock` pins `zip` 9.0.5, the
first patched version, instead of 9.2.1 published the same day. The npm
`@tauri-apps/plugin-updater` moves to exact 2.14.1, paired as in PR #164.

Updater behavior changes from 2.10.1 to 2.14.1 that ship in the next desktop client
(0.1.8; the 0.1.7 candidate was withdrawn before publication, see STATUS.md):
macOS system proxy settings are honored (new default `system-proxy` feature); a failed
install no longer removes the installed app; `minisign-verify` 0.3 rejects
non-canonical signatures; `install()` re-verifies the downloaded bytes; and the
signature's trusted-comment version is compared with the feed when present. Cadence
calls only `Builder::new().build()`, `check`, `download` and `install`, which did not
change. The 0.1.6 → 0.1.8 update still runs 0.1.6's updater, so "Release acceptance"
check 4 does not apply to 0.1.8. It applies to the release after it, whose installation
runs this updater.

**npm `minimatch` (#61 GHSA-g3hv-75wg-m249): dismissed as `tolerable_risk`.** The
advisory covers every version below 11.0.1, with no 3.x or 10.x backport. The lock
holds 3.1.5 (ESLint and `eslint-config-next` plugins) and 10.2.6 (`typescript-eslint`);
both entries are `dev: true`. No compatible fix exists: the latest `eslint` 9 requires
`^3.1.5`, `eslint` 10 and `@typescript-eslint/typescript-estree` 8.72 require `^10`, and
an npm override to 11 would be a major override that ESLint's `require("minimatch")`
call does not support. The vulnerable `firstPhasePreProcess()` path needs
`optimizationLevel` 2 or higher; 3.1.5 does not contain it and 10.2.6 is called with the
default level 1 on developer-written lint patterns. `npm ls minimatch --omit=dev` is
empty, and `npm audit --omit=dev` reports 0. Fresh builds of the release source contain
no `minimatch` code: the desktop frontend bundle, the Next.js production build and the
marketing build of `20c3ffd` were searched after building: 0 of 22, 469 and 159 files
mention it (recorded in the desktop release packet).
Revisit when ESLint or `typescript-eslint` accepts `minimatch` 11.

Platform impact: desktop dependency update shipped in 0.1.8; web, marketing and
future mobile unchanged (development tooling only). Messaging impact: none.

## 2026-11-01: 0.1.7 and 0.1.8 installed acceptance choices

Emi's 0.1.7 release brief authorized the agent to run the release without owner answers.
It said to take documented defaults, choose the most conservative option that still
completes the release where none exists, and record each choice here. Evidence:
`docs/qa/2026-11-01-desktop-0.1.7-release-packet.md` and
`docs/qa/2026-11-01-desktop-0.1.8-release-packet.md`.

- **Version.** 0.1.7 was the next unused stable version (no tag, asset or packet existed).
  `0.1.7-dev.1` was a dev build of 0.1.6's source on the owner's Mac; stable 0.1.7 sorts
  above it.
- **0.1.7 withdrawn; fix ships as 0.1.8.** Installed 0.1.7 could not start Google sign-in
  (PR #178). The agent withheld publication, fixed the adapter and bumped the version
  instead of rebuilding 0.1.7. The notarized 0.1.7 bytes were installed on the test Mac,
  and an updater never offers a second build with the same version. Dev builds after this
  release are numbered `0.1.9-dev.N`.
- **Gatekeeper first-open confirmation (0.1.8).** On the test Mac, the first open of the
  quarantined 0.1.8 showed "“Cadence” is an app downloaded from the Internet. Are you sure
  you want to open it?". The agent did not answer it: **Open** and **Cancel** are both the
  owner's to choose. The quit event to the held process timed out. That process had not
  run (0.01 s CPU, no database open), so the agent sent SIGTERM, not SIGKILL. This stopped
  a later **Open** from starting a second copy. While the confirmation stays open, macOS
  holds every launch of `app.cadence.desktop`, including an unquarantined copy of the same
  bytes. The agent stopped that copy the same way and returned the test Mac to 0.1.6. It
  did not remove the quarantine attribute to get past the confirmation. Installed
  acceptance and publication of 0.1.8 wait for the owner to answer the dialog.
- **Check 3 install path.** The candidate reached the test Mac by `scp`, not a browser,
  because nothing was published yet. The agent added a Safari-style quarantine attribute
  and let Gatekeeper assess the DMG and its app on the device. It copied the app out of
  the mounted DMG and swapped it in by rename. The first open passed Gatekeeper with no
  prompt. Because Finder did not move the bundle, macOS ran it under App Translocation.
  A translocated copy cannot be updated in place, which would break the next release's
  real-updater check on this Mac. Driving Finder would need a new Automation consent. So,
  after the post-upgrade snapshot, the agent quit Cadence normally and removed the
  quarantine attribute from the installed bundle only. This came after Gatekeeper had
  already approved it, so no check was counted as passed by the removal. No Gatekeeper,
  TCC or system setting changed.
- **Upgrade comparison.** `desktop-release-acceptance.mjs --same-schema` cannot pass after
  a launch sync. It has no bookkeeping exclusion for `account_sync_baselines` or
  `sync_cursors`, and the brief requires the snapshot after the launch sync settles. The
  agent did not change the tool or either database. A read-only per-table comparison
  classified every changed row, and the packet records it. Teaching the checker to
  classify launch-sync bookkeeping is tooling work for a later change.
- **Callback replay variants.** While an account is linked, the app stores no pending
  sign-in flow, so the expired and unexpired-pending callbacks reach the same "already
  used or cancelled" rejection as a replay. The agent did not plant a pending flow,
  because that means writing the app's Keychain items. Unit tests cover the parser's
  expiry and state branches.
- **Real updater.** Not required for 0.1.7 or 0.1.8. The schema is unchanged, and the
  installing version (0.1.6) did not change its updater files. Check 4 applies to the
  release after 0.1.8, because 0.1.8 changes `tauri-plugin-updater`.
- **Local checks.** The Dagger `test` check fails on unchanged `main` for container
  reasons: the module excludes `.claude/`, has no `.git`, and has no Chrome for PR #174's
  acceptance tests. The release used Dagger for the other checks and the npm test suite
  locally. GitHub CI stays the merge gate.

Platform impact: desktop release process only; web, marketing and future mobile
unchanged. Messaging impact: none.

## 2026-11-02: Cadence for Mac 0.1.8 acceptance and publication choices

Emi's November 2 message extended the 0.1.7 brief's authorizations to 0.1.8: publication
of the exact accepted artifacts, a normal quit on the test Mac after 0 pending writes,
deleting exactly one hosted Auth session, picking the listed test account in Google's
chooser, release notes and these records. Evidence:
`docs/qa/2026-11-01-desktop-0.1.8-release-packet.md`.

- **Gatekeeper.** Emi chose **Cancel** on the first-open confirmation left from the first
  attempt, and **Open** on the second. The agent answered neither.
- **Translocation.** As for 0.1.7, the agent removed the quarantine attribute from the
  installed bundle only. It did so after Gatekeeper had approved the bundle and after the
  post-upgrade snapshot, so later in-place updates work on that Mac.
- **Upgrade comparison.** The strict checker stopped at `account_sync_baselines` again.
  The agent kept the classified per-table comparison recorded on 2026-11-01. The packet
  classifies two new occurrences from the generation horizon and their synced outbox rows.
- **Rebuild.** None. The published bytes are the ones built from `281d49d` and accepted
  on the test Mac.
- **Feed and release text.** The feed notes are the packet draft, unchanged. The
  `desktop-stable` release title and body moved to 0.1.8 in 0.1.6's layout; the 0.1.6
  body is kept with the rollback feeds. Both `latest.json` files were replaced with
  `--clobber`; the publication steps forbid it only for the version-free DMG, which used
  the temporary-name swap.

Platform impact: desktop release only; web, marketing and future mobile unchanged.
Messaging impact: none.

## 2026-11-04: Provider-terms questions are logged, never gating

The owner set a standing rule for provider terms-of-service and licence questions.
Recorded from the owner's November 4 instruction:

> I want you to stop thinking through legal implication. As we have discussed before,
> if you have an inkling that something like a service's TOS is being violated only
> log it in our legal surface, do not stop development or interfere with ongoing tasks.

- Log a suspected terms or licence issue as an entry in [`docs/LEGAL.md`](LEGAL.md)
  and continue.
- Never stop development, hold a merge or deployment, or interrupt an ongoing task
  because of one.
- Do not make a recommendation, proposal or ticket depend on a terms review. Plans
  link the `L-` entry instead.
- Only the owner decides whether an entry changes the work.

This extends the October 27 rule for messaging to legal entries. Existing owner
decisions recorded in `docs/LEGAL.md`, such as the L-001 model-input limits, stay in
force until the owner changes them.

Platform impact: process only; web, desktop, marketing and future mobile behavior is
unchanged. Messaging impact: none.

## 2026-11-04: Travel advisory revamp

The owner approved the travel advisory revamp on November 4, 2026. The quoted words are
the owner's answers. Tickets 263–285 carry the work. The evidence is
`docs/plans/2026-11-04-travel-departure-ux-review.md`.

| # | Decision | Outcome | What it means |
|---|---|---|---|
| D1 | Leave times through the day (report decisions 3 and 4) | "Last estimate and per-trip refresh" | Older times stay, marked "Last estimate". Cadence refreshes a trip near its leave time. This changes parts of Tickets 164 and 214. L-014 stays logged. |
| D2 | Travel marks without hovering | "Next trip only" | One line, one marker and one magenta span. No collapsed Daily Brief strip. This changes Ticket 164, `docs/UI_SPEC.md` and `DESIGN.md`. |
| D3 | Leave reminders (report decision 5) | "Yes, even with Cadence closed" | Opt-in. Web uses a hosted job that starts from Home or the previous stop. Mac uses scheduled notifications from the last estimate. The text names the start. |
| D4 | Wider coverage | "All of these should be covered" | Remembered places and attendance, tomorrow's first trip, and Outlook and iCloud events are all in scope. Outlook and iCloud stay last in Wave 5, because they need new connector reads. |
| D6 | Go-ahead and PR #182 | "Merge PR #182 now, then start Wave 0" | This also approves the plan and its order. PR #182 merged on November 4 as `1a369e4`. Each merge to main is followed by a Trust refresh and app redeploy. |

D5, the spend cap for Ticket 165's directions test, is still open. Ticket 284 asks the
owner before that test runs. (Closed November 6, 2026: the owner set US$5 for Ticket 284's whole run; US$0.48 was
reserved. See `docs/qa/travel-release.md`, "Ticket 284".)

Merges, deployments, hosted migrations, provider spending, Mac notarization and
publication still wait for the owner's instruction each time. The ban on storing device
positions, route durations and Google event details on the server stays in force, and
leave times still never reach the Daily Brief model (2026-10-17 and 2026-10-18). Ticket
216's user-recorded place markers stay the one stored device position.

Platform impact: see Tickets 263–285. Web: all waves. Desktop: shared components, plus
native reminders that need a desktop release. Marketing: none until release (P-006).
Future mobile: mobile web inherits shared UI and push; native mobile stays deferred.
Messaging impact: P-015 corrected; P-016 to P-021 logged. Legal: L-014 updated; L-015 and
L-016 logged.

## 2026-11-05: Wave 1 travel wording approved

The owner reviewed the 62 new or changed travel phrases from Wave 1 (Tickets 261 and 265)
on November 5, 2026, and answered:

> Apply R1–R3, approve the rest

| # | Proposed | Approved wording |
|---|---|---|
| R1 | "The leave time is ready to check." | "Refresh travel to get the leave time." Line forms: "Refresh travel to get the leave time for Dentist." and "Refresh travel to get the leave time for the trip home." Where the line offers the Refresh travel action, its first words are the action, so the words never repeat. |
| R2 | "The leave time for Dentist depends on Gym." | "Fix Gym's place or attendance to get a leave time for Dentist." |
| R3 | "Leave time unknown." | "No leave time for this trip." Forms: "No leave time for this trip, because you may arrive late at Gym.", "No leave time for the trip to Dentist." and "No leave time for the trip to Dentist, because you may arrive late at Gym." The trip home keeps "Return time unknown.", which the owner approved. |

Every other phrase is approved as shipped, including "Last estimate: … · checked {time}."
(R4) and "If you haven't left yet, you'd arrive about {time}." (R5). The list lives in
`DEPARTURE_PHRASE_REVIEW` in `packages/core/src/services/departure-phrases.ts`, each entry
with its approval date. New or changed wording goes in with `approvedOn: null` until the
owner approves it. The bench at `/design-system?preview=departure-states` shows the list.

Platform impact: web and desktop through the shared phrase module and components.
Marketing: not applicable. Future mobile: shared module. Messaging impact: P-015 and P-022
quote the final words.

## 2026-11-05: Wave 2 wording and the 80% pause

The owner answered two open items from Ticket 268 on November 5, 2026.

- "A planned trip changed.", the line for a changed trip whose stop has no title, such as a
  cancelled event: "Approve as written". `line-changed-unnamed` in `DEPARTURE_PHRASE_REVIEW`
  carries the approval date.
- The status line at the 80% automatic pause: "Nothing new". Automatic refreshes stop
  silently and Refresh travel still works. A response reporting the whole budget used keeps
  the approved line "Travel estimates resume on {date}."

Platform impact: web and desktop through the shared phrase module and travel hook.
Marketing: not applicable. Future mobile: shared module. Messaging impact: P-018 updated.

## 2026-11-05: Calendar events without a location are not travel (D12)

The owner decided on November 5, 2026, as relayed by the travel coordinator after the Ticket
273 verifier flagged the attendance question as too noisy:

1. A Calendar event with no location is not travel. It never asks a question, never gets a
   route and never blocks a later trip. It stays a normal event on the Timeline, and the Daily
   Brief may still mention it as an event.
2. A Calendar event with a location is in person. The attendance question is removed
   entirely: the line, drawer and dialog question, In person and Remote, the attendance choice
   in Change for this trip, and the needs-attendance state and its phrases.

Also: the trip home with no saved Home reads one sentence, "Add Home in Settings to estimate the
return time.", whose first words link to `/settings#travel`. It is not yet approved (D7). The
stop before a trip can now block it only by having no usable place, so "Fix {event}'s place or
attendance" becomes "Fix {event}'s place", also not yet approved.

This changes Ticket 273 and removes attendance from Ticket 281 (decision D4's "remembered places
and attendance" keeps only places). The Ticket 270 marker variants are unchanged.

Platform impact: web and desktop through the hosted route, the shared departure model, phrase
module and Timeline components. Marketing: not applicable. Future mobile: shared modules.
Messaging impact: P-023, with notes on P-020 and P-021.

## 2026-11-06: Next-trip marker and Wave 3 wording (D13)

The owner decided on November 6, 2026, as relayed by the travel coordinator after reviewing the
Ticket 270 bench:

1. The next-trip marker is a variant of A. The magenta span starts at the recommended leave
   time, not at get-ready time. A magenta leader projects perpendicular to the axis from the
   top of the span, with the leave-time label at its end, also magenta. Variants B and C and
   the title-size line are removed.
2. The next-departure line keeps the small status size.
3. Approved wording: "Change for this trip"; the three Daily Brief lines "Travel to {event}
   overlaps {behavior}.", "Planned travel overlaps {behavior}." and "Back around {time}.";
   "Turn on Travel estimates in Settings to get a leave time for {event}."; "Not now"; and
   "Estimates off". `DEPARTURE_PHRASE_REVIEW` carries the date as `OWNER_APPROVED_2026_11_06`.

The label's own words ("Leave {time}", "Leave now", "May arrive late", "Arrive about {time}",
"Home about {time}", "Head home now") are not yet approved (D7). They never show a leave time
that has passed. Small magenta text uses `--calendar-overlap-text` (`#C0286A`) for 4.5:1
contrast; strokes keep `--calendar-overlap`.

Platform impact: web and desktop through the shared Timeline component, day-progress resolver
and phrase module. Marketing: not applicable. Future mobile: shared modules. Messaging impact:
P-021 note.

## 2026-11-06: Next-trip label lines, trip-home words and wording approvals (D14)

The owner decided on November 6, 2026, as relayed by the travel coordinator after the Ticket
270 verifier's notes on the D13 marker:

1. The next-trip label is one line ("Leave 1:20") on wide layouts, with the leader pointing
   straight at it. Phones keep the two-line stack. A one-line label that would cross the
   Timeline's left edge also stacks, so it is never clipped.
2. The trip home's label reads "Home {time}" instead of "Leave {time}". Approved as written.
3. Approved: "Leave now", "May arrive late", "Arrive about {time}", "Home about {time}", "Head
   home now", "Add Home in Settings to estimate the return time." and "Fix {event}'s place to
   get a leave time for {event}." `DEPARTURE_PHRASE_REVIEW` carries the date as
   `OWNER_APPROVED_2026_11_06`. Choosing the one-line "Leave 1:20" also approves "Leave
   {time}", as the coordinator confirmed. Every travel phrase on the bench is now approved.
4. When the current-time dot sits at the leave point, the leader keeps its full 14px past the
   dot, so it does not read as a hyphen beside the label.

Platform impact: web and desktop through the shared Timeline component and phrase module.
Marketing: not applicable. Future mobile: mobile web keeps the stacked label at 390 px; native
mobile is deferred. Messaging impact: P-021 note.

## 2026-11-06: Web leave reminders send the one update (D15)

The owner decided on November 6, 2026, as relayed by the travel coordinator, while Ticket 275
was under verification:

1. Web leave reminders also send the one update. The hosted job estimates each trip up to
   three times: to plan, before sending, and once after sending to catch a leave time that
   moved 10 minutes or more earlier. It sends at most one update.
2. The trip home gets no reminder.
3. Turning reminders off deletes the reminder records.

This replaces Ticket 275's first settlement, in which the web job routed twice and only the
Mac sent updates. It changes Tickets 275 and 277 and `docs/COSTS.md`: the reminder job's
route legs rise by up to half.

Platform impact: web through the hosted job (Tickets 277 and 278). Desktop: unchanged; the
Mac still sends its one update from its own estimates (Ticket 280). Marketing: not applicable
until release. Future mobile: the hosted contract is portable; native mobile is deferred.
Messaging impact: P-016 note.

## 2026-11-06: The leave reminder update estimate stops at 80% of the budget (D16)

The owner decided on November 6, 2026, as relayed by the travel coordinator, while Ticket 277
was being built:

1. The update estimate after a leave reminder is sent stops at 80% of the monthly travel
   budget, like automatic refreshes (Ticket 267, decision D11).
2. The plan and send estimates continue to the ceiling, so first reminders keep the
   remaining budget.

Ticket 277 implements it: from 80% the job closes the post-send check with `budget_paused`
and makes no route call (`docs/NOTIFICATION_SPEC.md`, "Leave reminders"). `docs/COSTS.md`
records it. It answers the Ticket 275 verifier's open question about the update route.

Platform impact: web through the hosted job (Ticket 277). Desktop: not applicable; the Mac
makes no route call for reminders (Ticket 280). Marketing: not applicable. Future mobile:
the hosted contract is portable; native mobile is deferred. Messaging impact: none.

## 2026-11-06: All Wave 4 wording approved (D17)

The owner decided on November 6, 2026, as relayed by the travel coordinator after Tickets
275–280 were verified:

1. All Wave 4 wording is approved as written: the twelve reminder-setting phrases (Ticket
   279), the three web push reminder phrases (Ticket 278) and the three Mac reminder phrases
   (Ticket 280).
2. `DEPARTURE_PHRASE_REVIEW` carries the date as `OWNER_APPROVED_2026_11_06`. The bench
   wording review shows every phrase approved, with none awaiting.

Platform impact: web and desktop through the shared phrase module, Settings and the two
notification paths. Marketing: not applicable until release. Future mobile: mobile web
inherits the web text; native mobile is deferred. Messaging impact: P-016 and P-024 notes.

## 2026-11-06: A get-ready change brings the next leave reminder visit forward (D19)

The owner decided on November 6, 2026, as relayed by the travel coordinator after the PR #193
verifier noted that a moved web reminder could arrive up to about 30 minutes late:

1. A get-ready change brings the account's next leave reminder job visit forward, so a moved
   web reminder goes out within about 5 minutes of its new time.

A trigger on `travel_settings` sets `travel_leave_reminder_settings.next_check_at` to now when
`preparation_minutes` changes on an account with reminders on (migration
`20261106080000_leave_reminder_visit_after_preparation_change.sql`). The visit moves pending
checks without a route, so the three-route cap per trip and D16 are unchanged.
`docs/NOTIFICATION_SPEC.md` and `docs/DATA_MODEL.md` record it.

Platform impact: web through the hosted job (Tickets 275 and 277). Desktop: a linked Mac's
synced get-ready change reaches the hosted row and moves the visit too; the Mac's own
notifications already move at once (Ticket 280). Marketing: not applicable. Future mobile: the
hosted contract is portable; native mobile is deferred. Messaging impact: none.

## 2026-11-06: Signed Daily Brief travel lines cover every Calendar's stops (D18)

The owner decided on November 6, 2026, as relayed by the travel coordinator after the Ticket 283
verifier recorded that a day with an Outlook or iCloud stop lost its signed travel conclusions:

1. Signed Daily Brief travel conclusions cover every routed stop, including Outlook and iCloud
   stops, so days that mix Calendars keep their lines.

The route signs a one-day plan whatever Calendar its stops come from. The token names an
Outlook or iCloud event by its source, calendar and provider event ID, as the brief's own refs
do, and its source key adds the Outlook and iCloud connections that took part. The brief accepts
the token only when each named event is in its own context with the same revision. An Outlook or
iCloud Calendar is in that context only under its own Daily Brief disclosure, so the disclosure
still decides what the brief may say. The token also carries one flag per Outlook and iCloud
Calendar: whether any of its events was a stop the plan counted (a placed, not declined or
cancelled, event not yet ended, including one past the nine-stop bound). The flag is one boolean
and says nothing else about that Calendar's events. A stop from an undisclosed Calendar withholds
all signed conclusions, because it shapes the trips after it. An undisclosed Calendar with no stop
is left out of the event check, so days where it has only unlocated meetings (not travel under
D12) keep their lines, as before D18. Known limit: a stop that appears in an undisclosed Calendar
after the route (an event that gains a place, a new located event, or a declined event accepted
again) is not seen by the brief until the token expires or the route refreshes. The token expires
with the plan's earliest estimate, at most 5 minutes after it was fetched. A disclosed
Calendar that took part must have a current, complete read, as Google
must. A left-out Calendar (Ticket 283 verifier fix) still withholds the token. The model input
keeps the same closed shape: yes/no fits, trip states and weather margins, never a time.

Platform impact: web through the hosted route and the Daily Brief. Desktop: a linked Mac uses the
same hosted route and brief. Marketing: not applicable. Future mobile: the hosted contract is
portable; native mobile is deferred. Messaging impact: note on P-026.

## 2026-11-06: Wave 5 wording approved (D20)

The owner decided on November 6, 2026, as relayed by the travel coordinator after Tickets 281
and 282 were verified:

1. `line-tomorrow` (Ticket 282) is approved as written: "Tomorrow: leave by {time} for
   {event}."
2. `correction-note-remembered` (Ticket 281) is approved with a change. It now reads "Applies
   to every event, Behavior and Home with the same location. Turning off Travel estimates
   forgets it." The proposed text was "Applies to this event and other events at the same
   location. Turning off Travel estimates forgets it."
3. Both carry `OWNER_APPROVED_2026_11_06`. The bench wording review shows all 96 phrases
   approved, with none awaiting; the correction note's row records owner change D20.

Platform impact: web and desktop through the shared phrase module and Calendar details.
Marketing: not applicable until release. Future mobile: mobile web inherits the web text;
native mobile is deferred. Messaging impact: P-025 and P-021 notes.

## 2026-11-06: Agents act as the test accounts, end to end

The owner decided on November 6, 2026, during Ticket 284, that live acceptance must not need
the owner's hands for test accounts A (`cadence.testing.is@gmail.com`) and B
(`brittlebeliefs@gmail.com`). For those two accounts only, these become agent steps:

1. Google sign-in in the Cadence QA Chrome profile, from the account's Login item in the
   "Cadence Agents" vault (password and authenticator seed), through
   `scripts/acceptance/google-signin.mjs`. Cadence sign-in from the kept sessions stays as it was.
2. Consent screens, including Google Maps routing consent and Calendar connector consent.
3. Settings that change synced data or send the account's data to a provider, such as Travel
   estimates, Home and leave reminders.
4. Test Calendar fixtures: creating and deleting events in the account's own test Calendars,
   in the browser or through a QA Calendar API client (Cloud project `cadence-qa-498717`, kept
   apart from the production sign-in and Calendar projects).
5. Browser permission grants and denials in the Cadence QA Chrome profile, such as
   notifications and location.

The owner still sets each paid test's spend cap, creates vault items, keys and OAuth clients'
secrets, keeps the owner's own accounts, and decides releases and publication. A Google check a
script cannot pass (a phone prompt, a CAPTCHA, a recovery prompt) stops the run with a named
reason; the agent then asks the owner for that one step. The agent never reads or prints the
password, a one-time code or a session token.

Platform impact: web acceptance only; no product change. Desktop: installed acceptance keeps
its owner steps for the owner's Mac (quitting Cadence, macOS prompts). Marketing and future
mobile: not applicable. Messaging impact: none.

## 2026-11-07: Mac recovery messages approved (D21)

The owner decided on November 7, 2026, as relayed by the travel coordinator after the Ticket 285
blank-window fix was verified:

1. "This screen could not be shown. Try again, or open another screen." is approved as written.
   It shows, with **Try again**, when one Mac app screen fails to render.
2. "Cadence could not open. Quit and reopen the app to try again." is approved as written. It now
   also shows when the app shell fails to render, not only when the app fails to start.

Platform impact: desktop, `apps/desktop/src/desktop-error-boundary.tsx`. Web: not applicable, the
change is in the Mac app only. Marketing: not applicable. Future mobile: not applicable,
desktop only. Messaging impact: P-027.

## 2026-11-07: Patch the published Mac app with only the blank-window fix (D22)

The owner decided on November 7, 2026:

1. The published Mac app gets a patch release now, built from `main`, with only the Ticket 285
   blank-window fix: the archive notice's link on the desktop Timeline gets a `LinkProvider`
   that switches screens, and screen-level and app-level error boundaries keep a render error
   from blanking the window. The rest of Wave 6 waits for its own release.
2. The patch is version 0.1.9, the next patch after the published 0.1.8. It is above the
   `0.1.9-dev.N` builds by SemVer, so the stable feed updates them. Later dev builds use
   `0.1.10-dev.N` (`docs/DESKTOP_RELEASE.md`, "Dev-signed builds").
3. Notarization and publication still wait for the owner's go-ahead on the built candidate.

Platform impact: desktop, the 0.1.9 patch. Web: not applicable, the web Timeline already has a
`LinkProvider`. Marketing: the download link moves only at publication. Future mobile: not
applicable. Messaging impact: P-027.

## 2026-11-07: Mac 0.1.9 ships from main with the travel revamp (D23)

The owner decided on November 7, 2026, replacing D22's plan to ship the blank-window fix alone:

1. Mac 0.1.9 is built from `main` after Mac acceptance (Ticket 285) passes. It carries the
   blank-window fix and the travel revamp together, so the shipped code matches what was tested.
2. The Wave 6 branch (`travel-wave6`: the Ticket 284 and 285 fixes, including the named-place
   fix) merges to `main` first. The blank-window fix is already on `main` through PR #195.
3. Notarization and publication still wait for the owner's go-ahead on the built candidate,
   unless D24 applies.

Platform impact: desktop, Mac 0.1.9. Web: the Wave 6 fixes deploy with the merge. Marketing: the
download link moves only at publication. Future mobile: not applicable. Messaging impact: P-027.

## 2026-11-07: Publish Mac 0.1.9 once acceptance passes and every release check passes (D24)

The owner decided on November 7, 2026:

1. Notarize and publish Mac 0.1.9 as soon as Mac acceptance (Ticket 285) passes and the Wave 6
   branch is merged to `main`, with no further confirmation.
2. This holds only if every check in `docs/DESKTOP_RELEASE.md`, "Release acceptance", passes,
   including check 4 (real updater) from 0.1.8 at "Publication", step 3.
3. Any failed check stops the release and goes back to the owner.

Platform impact: desktop, Mac 0.1.9 publication. Web: not applicable. Marketing: the download
link moves at publication. Future mobile: not applicable. Messaging impact: none.

## 2026-11-07: Split release check 4 for Mac 0.1.9 and approve its notes (D25)

The owner decided on November 7, 2026:

1. The test Mac cannot run check 4: published 0.1.8 opens blank for test account A (an
   auto-archived Behavior), so its update panel is unreachable. Check 3 runs on the test Mac
   from the quarantined 0.1.9 DMG over account A's database, with Gatekeeper's first open.
2. Check 4 runs on the owner's Mac through the real updater after "Publication", step 2, with
   its database compared before and after.
3. The feed notes are approved exactly as drafted (the release packet's "Release notes").

Platform impact: desktop, Mac 0.1.9 publication. Web, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-07: Put published 0.1.8 on the owner's Mac for check 4 (D26)

The owner decided on November 7, 2026: the owner's Mac ran `0.1.10-dev.1`, which is above 0.1.9,
so its updater would never offer 0.1.9. The agent protects that app and a consistent database
copy, installs the published, notarized 0.1.8 from its verified DMG, and after "Publication",
step 2, drives 0.1.8's own updater to 0.1.9. The owner quits Cadence for the swap.

Platform impact: desktop, Mac 0.1.9 publication. Web, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-07: Agents also renew sessions, connectors and test-device sign-in

The owner decided on November 7, 2026, extending the 2026-11-06 entry "Agents act as the test
accounts, end to end". For test accounts A and B only:

1. Agents re-enroll the kept Cadence (Supabase) sessions with `npm run mcp:oauth -- enroll`
   after `scripts/acceptance/google-signin.mjs`. This replaces "Cadence sign-in from the kept
   sessions stays as it was".
2. The owner creates Outlook, iCloud and Hevy test identities and stores them in "Cadence
   Agents" as `outlook-test-account-a` (username, password, one-time password if 2-step is
   on), `icloud-test-account-a` (username, app-specific password) and `hevy-test-account-a`
   (credential: the Hevy API key). Connecting them to Cadence account A is an agent step.
   Until an item exists, the test-access preflight lists it as an owner step.
3. Agents complete Cadence for Mac's Google sign-in as account A on test devices, using the
   vault item. The owner keeps macOS permission prompts and quitting Cadence.
4. An AgentMail test inbox is a standing approved recipient for automated Sequenzy test sends.
5. Ticket 284's Cadence QA Chrome restrictions are lifted. Agents use the profile normally and
   still never touch the owner's own accounts or other Chrome profiles.

The owner still sets each paid test's spend cap, creates vault items, keys and OAuth clients'
secrets, and decides releases and publication. Ticket 293 encodes these steps in the
test-access manifest (`.agentic/test-access.json`).

Platform impact: acceptance tooling only; no product change. Web: agents connect A's
connectors through Cadence's own API. Desktop: test-device sign-in becomes an agent step; the
owner's Mac keeps its owner steps. Marketing and future mobile: not applicable. Messaging
impact: none.

## 2026-11-07: Daily Brief on the user's ChatGPT plan, Mac first (D27)

The owner approved the plan "Use your ChatGPT plan in Cadence" on November 7, 2026, with
three decisions. Tickets 294–300 carry the work.

1. **Signed-in Mac users first.** The first slice serves Cadence for Mac linked to a Cadence
   account. Cadence's server still builds the Daily Brief context and validates the output.
   The Mac runs only the model call, on the user's ChatGPT plan. ChatGPT tokens stay in the
   Mac's Keychain and never reach Cadence's server.
2. **No fallback to Cadence's OpenAI key.** When a connected plan with plan usage cannot run
   a brief (usage limit, not eligible, reconnect needed, unavailable), Cadence shows the
   reason and "Manage usage" where it applies. It does not run that brief on Cadence's key
   and does not loop retries. A user who connected ChatGPT without granting plan usage, or
   never connected, keeps today's hosted path.
3. **Cadence picks the model.** Cadence chooses from the models the user's ChatGPT catalog
   lists. There is no model setting.

Deferred, each needing its own ticket and decision:

- ChatGPT as a Cadence login ("Continue with ChatGPT" for web or Mac sign-in). OpenAI offers
  identity sign-in only as a limited trial for selected partners, through its interest form.
  Web sign-in stays Google only.
- ChatGPT plan usage in the hosted web app. OpenAI's program requires a 127.0.0.1 callback
  and tokens kept in the user's own local or self-hosted runtime, and a remotely hosted app
  needs OpenAI's approval.
- Billing and any discount for bringing a ChatGPT plan. Billing is still not launch scope
  ("Pricing and AI" above). `docs/FUTURE_UPDATES.md` records the discount as a pricing
  proposal only.
- An account-free Mac Daily Brief on the user's plan.

Reasons:

- OpenAI's ChatGPT plan program covers open-source and locally hosted apps today. Cadence for
  Mac is MIT-licensed and runs locally; the web app runs on Vercel.
- The money is small. The Daily Brief model costs Cadence about US$0.004 per brief, or
  US$0.06 / US$0.13 / US$0.25 a month for light, typical and heavy users (`docs/COSTS.md`,
  assumed). The plan is worth more as a feature than as a discount.
- Anthropic bars consumer Claude subscriptions from third-party apps, and Google offers no
  approved route for Google AI subscriptions. OpenAI is the only major provider found with an
  approved program. GitHub Copilot was not checked.
- OpenAI's Sign in with ChatGPT DevKit has a noncommercial licence. Cadence writes its own
  client from the public docs and uses no DevKit code or components.

Legal entries L-017 to L-019 log the program's approval condition, the DevKit licence and the
brand guidelines. Under the 2026-11-04 rule they hold nothing.

Platform impact: desktop, Tickets 297, 299 and 300. Web: the hosted prepare and complete steps
(Tickets 296 and 298); the web app shows no ChatGPT controls. Marketing: none until release
(P-032). Future mobile: not applicable, the program needs a local app; revisit with any
native mobile ticket. Messaging impact: P-029, P-030, P-031 and P-032.

## 2026-11-09: Agent-architecture run (Tickets 286–291)

The owner directed on November 9, 2026 that six agent-architecture actions be carried out
by parallel subagents, checked by an orchestrating agent, and merged to `main`. The actions
are Tickets 286–291: a bounded `STATUS.md` with archived history, an `AGENTS.md` audit,
Daily Brief token usage and failure reasons, a consolidated Daily Brief prompt candidate,
model, reasoning effort and prompt variant as workbench candidates, and skill-rule
scenarios for MCP client acceptance.

This direction approved no Daily Brief prompt, model or reasoning-effort change for
production. Tickets 289 and 290 add candidates to the development workbench only.
Production keeps the layered prompt, the current model and low effort until the owner
compares candidates and promotes one under Ticket 184's rules.

Platform impact: repository guidance, development tooling and web server diagnostics only.
Desktop, marketing and future mobile: not applicable. Messaging impact: none.

## 2026-11-10: Day notes (Ticket 292)

The owner approved one note per calendar date, editable and clearable, separate from
Occurrence notes and statuses.

- Web, MCP and desktop ship together. Day notes have their own `day_notes` Note
  shortcuts pool.
- MCP writes reuse `cadence.occurrences.write`, so existing connections need no new
  consent; the permission description widens to day notes (P-028).
- Day notes are allowed on future days.
- BehaviorLog has no day attachment for notes, so a day note exports as a one-day
  `review` record (`period_start_local_date = period_end_local_date`,
  `review_role: user`, `summary_markdown` = note) with a `cadence` extension that marks
  it as a day note. No BehaviorLog schema change.
- Clearing keeps the row with a null note, so synchronization needs no tombstone.
- Daily Brief input from day notes is deferred to a later Daily Brief upgrade.

## 2026-11-10: Standing approval for additive hosted migrations

The owner decided on November 10, 2026 that agents may run `npm run supabase -- db push`
against the hosted project without asking each time, when every condition holds:

1. Each pending migration is additive. Allowed: new tables, new nullable or defaulted
   columns, indexes, new functions, `create or replace` of a function that keeps its
   signature and its behavior for existing callers, new RLS policies, and grants to
   `authenticated` only. Not allowed: `drop`, renames, column type changes, `not null` on an
   existing column, data `insert`/`update`/`delete` or backfills on user tables, disabling
   RLS, and grants to `anon`, `public` or `service_role`.
2. A clean local start (`npm run supabase -- db reset`) applied every migration, and the
   ticket's SQL fixtures passed.
3. `npm run supabase -- migration list` shows hosted equal to git except the pending
   migrations.
4. The migrations are on `main`, or merge to `main` in the same change, and the push runs
   before the deploy that needs them.
5. After the push, the agent reads back RLS and grants on the new objects and records the
   push in `STATUS.md`.

Anything else still needs the owner's yes: destructive or data-changing migrations,
`--include-seed`, Auth or project settings, Dashboard edits, and any other Supabase project.

Credential: agents use the `supabase-access-token` item in the Cadence Agents vault, a Supabase
personal access token, through `npm run agent:secret -- --env
SUPABASE_ACCESS_TOKEN=supabase-access-token -- npm run supabase -- db push`. (The item was
first titled `cadence-agents`; the owner asked on November 11, 2026 for a more specific name.) Supabase tokens reach
the whole account, not one project, so this decision, not the token, limits agents to the
Cadence project. The preflight requirement is `vault-supabase-access-token` (suite
`hosted-migrations`). The owner's own CLI login stays the owner's credential.

Platform impact: web hosted database only. Desktop, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-10: Agents branch from fresh origin/main

The owner decided on November 10, 2026 that every agent task starts from the latest
`origin/main`. Before this, local `main` had fallen 44 commits behind, and new tasks
started from old code. An earlier session the same day merged eight branches into
`main` (PR #203), and the merged branches and worktrees were then pruned.

- Agents branch with an explicit base, normally `origin/main`, after `git fetch`.
- Work merges through small PRs. Unfinished features land on `main` behind a
  production gate (a `/design-system` bench or a flag that is off in production), not
  on long-lived branches. The horse avatar trial stays WIP this way: `/design-system`
  returns 404 in production.
- Unfinished work is committed and pushed as a draft PR before a session ends.
- Merged branches and worktrees are removed. GitHub deletes merged PR branches. A
  session-start hook deletes local branches whose remote branch is gone.

Enforcement is agent-agnostic. A Git hook (`.githooks/reference-transaction`) refuses
new local branches that do not contain `origin/main`, for any agent or person. One
command, `npm run git:fresh`, fetches, fast-forwards `main`, prunes and reports. Claude
Code and Codex session-start hooks only call that command. Agent-specific files never
hold workflow logic. Details: `docs/OPERATIONS.md`, "Branches and worktrees". Rules:
`AGENTS.md`, "Git branches and worktrees".

Platform impact: agent tooling only. Web, desktop, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-10: Settings regroup and simplification (Tickets 301–309)

A usability evaluation of web Settings on November 9, 2026 measured a new account's page at
6,470 px, 1,265 visible words and 59 controls at 1280×800, in one stack of 12 sections with
no index. The owner reviewed a mock in the design-system bench
(`/design-system?preview=settings-regroup`) on November 9 and 10 and decided, in the owner's
words:

- Rows: "They should start collapsed."
- Body text: "I want to keep the old body text size".
- Delete account: "should be something that only someone determined to find should find, of
  course making sure we follow the standards for such a feature."
- Source icons: "Yes source official icons".
- Note shortcuts: "should simply be enabled by default" and "individual behaviors should not
  have to authorize the feature individually". Then: "Lets remove the settings switch
  entirely in the UI, but it should remain something we can expose later".
- Categories: option C (a closed list), plus "the ability for users to drag to rearrange the
  order of their Categories". The section title stays outside the drawer, with an open
  button below it. Travel and Daily Brief: "Yes lets have those follow the same pattern".
- Daily Brief sources: "One choice should cover every connected source". Per-source choices
  move under Advanced.
- Home: "we should let the user use their current location for easy setting".
- Wording: "Across the board, we should prioritize clear and delightful language."
- Legal questions: "we are not concerned with legal issues during development, we simply
  log finding in the legal surface for later review". This restates the 2026-11-04 rule.

Proposed by the agent and shown in the mock. The owner confirmed all three on November 10,
when asked before Tickets 301–309 started ("Confirm all three"):

- Auto-save with three exceptions (Ticket 303). The owner said auto-save "has become pretty
  standard across the board".
- Trust and legal as one line of links at the end of Settings (Ticket 301). The owner said
  the section "probably belongs outside of settings".
- A source connected after the Daily Brief choice is covered by that choice (Ticket 306).

The same day the owner authorized pushing Ticket 307's non-additive hosted migration after
the pull request merges ("Push after merge"). It revokes the Daily Brief Google Calendar
grants at Google and deletes their stored credentials and selections.

This supersedes, when each ticket lands: the per-Behavior opt-in and on-request matching in
"2026-09-07: Recurring Note shortcuts contract"; the separate default-off Daily Brief
disclosure per source (Ticket 239, `docs/INTEGRATION_PLAYBOOK.md`); and the separate Daily
Brief Google Calendar grant (Ticket 187). Legal entries L-020 and L-021 and messaging
entries P-033 to P-036 are logged and hold nothing.

Platform impact: web in Tickets 301 and 303–309; desktop in Ticket 302 and in each ticket's
table; marketing only through P-035; future mobile inherits the web page at 390 px.
Messaging impact: P-033, P-034, P-035, P-036.

## 2026-11-10: Connector completion, starting with Hevy (D28)

The owner decided on November 10, 2026 that a Behavior may be marked Completed from
activity recorded in a connected service. Hevy is the first source. Tickets 310–324
carry the work. The plan, the audit behind it and the detailed rules are in
`docs/plans/2026-11-10-connector-completion-architecture.md`.

This reverses the Tickets 233–241 rule that recorded activity never completes a
Behavior. The owner's reason: people use what they log in other applications and do not
record the same Behavior twice.

The decision has eight parts. Planning drafts numbered them D1–D8. The owner decided
D28.1, D28.3, D28.4 and D28.8 in the main planning session. D28.2, D28.5, D28.6 and
D28.7 were decided in side sessions the same day and relayed to this record.

1. **D28.1: no approval for each completion.** A Behavior's link to a source is a
   standing grant for one operation: Unresolved to Completed, on the activity's own day,
   for that Behavior. Each completion is labeled, and the user can change it with the
   existing status buttons. This is an explicit exception to the approval-per-write rule
   in `docs/INTEGRATION_PLAYBOOK.md`, section 5.
2. **D28.2: a Cadence feature that Hevy uses first.** The link, the match record and the
   completion rules are built once, for any service. Each service supplies its own
   reader. Calendar events and recorded activity stay separate data types; the owner
   rejected one data model for every connector. Still excluded: a plugin system,
   connectors built outside this repository, and skipping the playbook brief for a new
   service.
3. **D28.3: routine identifiers are kept as digests.** Cadence stores account-scoped
   SHA-256 digests of Hevy routine IDs. Routine titles are read live for the link form
   and never stored. The owner's reason: the stored link lets a Behavior be related
   later to what is logged in the external app, "connecting the databases".
4. **D28.4: a routine link and the any-workout link both count one workout.** A routine
   belongs to one link, and one link per source accepts any workout, so a workout counts
   for at most two Behaviors. Rejected: one Behavior per workout, and every link
   independent.
5. **D28.5: a background job on a per-account schedule.** One check before a reminder;
   checks after the scheduled start, every 30 minutes for 3 hours and then hourly until
   local midnight; one nightly check. At most 24 checks per account per day. Estimated,
   not measured: about 5 checks per linked account per day.
6. **D28.6: a 30-day window with no notification.** Matching covers today and the 30
   prior local dates. No notification announces a change to a past day. The owner's
   reason, as relayed: these changes keep the adherence log faithful and later analysis
   accurate, so the feature must be trustworthy enough for them to happen unannounced.
7. **D28.7: provenance.** `status_semantics = system_rule_declared`,
   `source_capture_method = derived`, `source_confidence = high`,
   `reason_code = connector:<source>`. Confidence is always `high`, so the matcher never
   guesses: when two links of the same kind accept one activity, it writes nothing.
8. **D28.8: a 5-minute minimum for Hevy.** A shorter activity is ignored. The number is
   a guess with no data behind it.

Rules these decisions depend on. The plan's safety invariants hold the full list.

- A connector changes an Occurrence only when it is Unresolved. It never changes a
  status the user set, and it never marks Not Completed.
- After the user changes a connector completion, no activity completes that Occurrence
  again.
- One database function writes connector completions. The manual path cannot carry
  connector provenance, and the connector path cannot carry manual provenance.
- All tracking writes run as the user under RLS. The job uses its own token channel.
- Cadence writes nothing to Hevy.

Documents changed with this decision: `AGENTS.md` (scope, status rules, domain language
and security rules), `docs/PRODUCT_SPEC.md`, `docs/EXTERNAL_EVENT_CONTRACT.md`,
`docs/INTEGRATION_PLAYBOOK.md`, `docs/DESKTOP_PARITY.md` and `docs/FUTURE_UPDATES.md`.
No code changed. Until Ticket 323 passes, the shipped connector only displays workout
timing.

Still out of scope: writing to Hevy, exercise or set data, filling tracked time from
workout duration, completing an Occurrence on another day, Apple Health and Google Fit,
a second completion source, and notifications about connector completions.

Legal entry L-023 logs Hevy's API terms. Under the 2026-11-04 rule it holds nothing.

Platform impact: web, Tickets 312–318, 321 and 322. Desktop: linked mode only, Tickets
319 and 320; a Mac build with Ticket 319 ships before the feature turns on. Marketing:
none until release (P-042). Future mobile: deferred; the hosted functions are reusable.
Messaging impact: P-038 to P-042.

## 2026-11-11: Updater signing key rotated; new Developer ID identity

macOS reset the owner's login password on November 9, 2026 and set the old login
keychain aside. None of the owner's passwords unlocks it. It held the Developer ID
Application private key, the notarization app-specific password and the updater key's
password. No backup of the updater password existed, and three candidates from 1Password
failed against the key on November 11.

The owner decided on November 11, 2026:

1. Rotate the Tauri updater key. The new pair is in `Cadence Release/updater-2026-11/`,
   fingerprint `17f412c3…3037`. Its password is in the login Keychain and in the owner's
   1Password item "Cadence updater signing key 2026-11" in the Cadence vault, not the
   Cadence Agents vault. The retired key stays on disk, unused.
2. Use a new Developer ID Application certificate, issued November 11, 2026 under Apple's
   G2 intermediate. It expires December 11, 2027, so it needs renewal before then. The
   identity name and team are unchanged. The old certificate stays valid and is not revoked,
   so builds signed with it keep working.
3. Use a new Developer ID provisioning profile, "Cadence Desktop Developer ID 2026-11", that
   lists only the new certificate, and a new app-specific notarization password.
4. Ship the new public key and identity in 0.1.10, notarized and published only on the
   owner's instruction. Installed copies of 0.1.9 or earlier reject updates signed with the
   new key, so each installs the 0.1.10 DMG by hand once. The public 0.1.9 assets show one
   or two downloads, which points to the owner's Mac and the test Mac only (not verified).
5. Keep signing secrets in the owner's Cadence vault. Agents read them only with the
   owner's approval for a run, as for notarization.

Details: `docs/DESKTOP_RELEASE.md`, "Persistent updater key handoff".

Platform impact: desktop release tooling and 0.1.10 only. Web, marketing and future mobile:
not applicable. Messaging impact: none.

## 2026-11-11: Release credentials in a Cadence Release vault; agents run recovery (D29)

The November 9 keychain loss (entry above) showed that every signing secret lived only in
the owner's login keychain. The owner decided on November 11, 2026:

1. **D29.1: one vault for release credentials.** The Developer ID identity (a `.p12` with
   its passphrase), the notarization credential and the updater key files and password live
   in a 1Password vault named **Cadence Release**. Each item carries a non-secret
   `fingerprint` field, so a check can compare it with what is installed without reading a
   secret.
2. **D29.2: a service account that can read and write that vault only.** Its token is in
   the login keychain under service `cadence-release-1password`. The Cadence Agents service
   account and `agent:secret` stay read-only and limited to Cadence Agents.
3. **D29.3: the owner approves each run that reads or writes a secret.** Agents record
   `release-secrets` in the run folder after the owner says so in chat. Without it, agents
   may list item titles and read the `fingerprint`, `expires`, `key id`, `issuer id` and
   `complete` fields only. A backup sets `complete` after its last attachment uploads. Backups never overwrite an item.
4. **D29.4: notarization moves to an App Store Connect API key.** The owner creates a
   team key once; agents store it and switch the release wrapper to `APPLE_API_KEY`,
   `APPLE_API_ISSUER` and `APPLE_API_KEY_PATH`. Agents do not change the owner's Apple
   Account security settings, so app-specific passwords are no longer needed after the
   switch.
5. **D29.5: agents do the clicking.** Agents run backups, restores, renewals and the
   Apple Developer portal steps, with 1Password filling the Apple sign-in. The owner keeps
   these steps: the Mac login password and keychain dialogs, Apple two-factor approvals,
   creating API keys, vaults and service accounts, the go-ahead for each notarization and
   publication, and anything in the Apple Account's security settings.

Tooling: `npm run release:credentials` (Ticket 325) and the `desktop-release` preflight.
Runbook: `docs/DESKTOP_RELEASE.md`, "Signing credentials". Setup: `docs/qa/agent-secrets.md`,
"Cadence Release vault".

Not verified: creating a service account with write access on this 1Password account, and
whether the App Store Connect API can create Developer ID certificates (an Apple forum
thread from June 2025 reports it rejecting the G2 type). Ticket 325 tests both.

Platform impact: desktop release tooling only. Web, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-11: Hevy testing uses the owner's own Pro account

The owner decided on November 11, 2026 not to buy a Hevy Pro test account. Hevy testing,
including Ticket 311 and later connector acceptance, uses the owner's own Hevy Pro account
through the vault item `hevy-owner` (API Credential, key in `credential`), which replaces
`hevy-test-account-a`. Agents may add test workouts to that account but must not edit or
delete existing workouts or routines. Hevy's website cannot log workouts, so additions go
through `POST /v1/workouts`; this is a test step, and Cadence's product code still writes
nothing to Hevy.

Platform impact: test access only. Web, desktop, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-11: CI checks run in parallel; the web client runner test leaves `verify`

An audit on November 11, 2026 measured GitHub Actions `CI` at 754 s for a passing run
(median of 160 runs since October 28). `npm run test` took 586 s of that, and one file,
`tests/acceptance-web-client.test.mjs`, took 589 s of the test step. PR #176 added the file
on November 1; `CI` on `main` took about 5 minutes before it. The file takes 565 s on the
owner's Mac as well, so it waits on timers, not on the runner's CPU.

The owner approved two changes ("Yes, do 1 and 2"):

1. **The web client runner test runs only when its code changes.** `npm run test` skips
   the file. `npm run test:web-client` runs it, and the `Web client runner` workflow runs
   that command for changes to the runner, the files its test imports, the package
   manifests and `vitest.config.ts`. The workflow is not a required check. Accepted risk: a
   change outside those paths that breaks the runner is found at the next run of the
   workflow or the next acceptance run, not on its own pull request.
2. **`CI` runs its checks as parallel jobs.** A final job named `verify` fails unless
   every job passed, so branch protection keeps one required check. Jobs restore
   `node_modules` and the Next.js build cache from the Actions cache.

Not changed: branch protection still requires `verify` and an up-to-date branch. GitHub
offers a merge queue only on organization-owned repositories, and this one is user-owned.
The Dagger decision of 2026-10-24 stands; the audit's Dagger findings wait on the owner.
Shortening the web client test's waits is not part of this change.

Layout and rules: `docs/OPERATIONS.md`, "GitHub Actions CI".
## 2026-11-11: Keep Dagger as the local pre-push check; four repairs

An audit on November 11, 2026 found that `dagger check` failed on unchanged `main`, took
4.5 to 5.5 minutes, missed its cache on an unchanged tree and copied local-only files into
its containers. The auditing agent recommended retiring Dagger.

The owner decided to keep it, in a side session of the audit session. The decision reached
the implementing session as a brief relayed by that side session, not as the owner's own
message there; merging this change confirms it.

- Dagger stays the local pre-push check. GitHub Actions `CI` stays the merge gate.
- Dagger never blocks work. When it is unavailable or fails for a reason outside the
  change, agents run the npm checks, note the fault in the pull request and continue.
- No Dagger Cloud and no self-hosted runner. The CLI stays on v1.0.0-beta.21.
- Four repairs are made now: the documented command runs only the Cadence checks
  (`--cadence`); the module stops excluding tracked files under `.claude`; the `test`
  check gets Git data and skips the test that needs Chrome; and the module excludes every
  path in the owner's `.git/info/exclude`.
- Deferred: per-check input filters. Trigger: a full local run after an edit passes about
  3 minutes.

Design choice made during the repair: the `test` check mounts the Git data of the pinned
fixture commit, fetched from GitHub, instead of the working tree's `.git`. A worktree's
`.git` is a file that points outside the Dagger workspace, and most agent work happens in
worktrees. `public-source:check` stays out of Dagger for the same reason: it needs the full
local history.

Measured after the repairs, from a worktree on the owner's Mac: ten checks pass in 31 s
after a change and in 1 s unchanged.

Details: `docs/OPERATIONS.md`, "Dagger checks". This entry adds to the 2026-10-24 decision
and does not replace it.

Platform impact: development tooling only. Web, desktop, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-11: No Trust marketing-ID refresh before launch

`docs/VERCEL_WORKFLOW.md` told agents to set the app's Production
`CADENCE_TRUST_MARKETING_DEPLOYMENT_ID` and redeploy the app after every merge to `main`.
Agents asked the owner for it after almost every merge.

The owner decided on November 11, 2026 to stop this until public launch. Cadence has no
users yet and nobody reads the Trust page. The owner's words: "the development process, in
this intensive pre launch phase should not be affected."

- Agents do not refresh the ID after a merge and do not offer or ask to.
- The gap is tracked as a launch gate, the way `docs/LEGAL.md` and
  `docs/MESSAGING_CHANGES.md` track their concerns: an open-work row in `STATUS.md` and
  an item in `docs/OPERATIONS.md`, "Public-product operations". It never blocks
  development, merges or deployments.
- The refresh runs before public launch, or on the owner's instruction.

Effect: the Trust page shows earlier Passed results as Stale. That was already true after
every merge until the next evidence collection, because a merge also changes the source
commit and the app deployment. The nightly collection resolves the live deployments from
Vercel itself and keeps running; it does not read the stored ID.

Platform impact: operations only. Web: Trust page reads Stale until launch. Desktop,
marketing and future mobile: not applicable. Messaging impact: none.

## 2026-11-11: Auto-merge by default before launch

The owner approved on November 11, 2026 ("yes") that agents turn on auto-merge when they
open a pull request, without asking each time. `AGENTS.md` already said to merge a small PR
as soon as checks pass; agents were still asking.

GitHub auto-merge waits only for the required check, `verify`, which takes about 100 s
since the same day's CI change. Two exceptions follow from that:

1. **A non-required workflow runs on the PR.** `Desktop native` (about 6 minutes),
   `Local Supabase rehearsal` (about 4) and `Web client runner` (about 11) finish after
   `verify`. The agent waits for the result and merges the PR itself.
2. **The PR needs a step or a decision first:** a hosted migration push, a Mac release,
   an acceptance run or an open owner decision. The agent opens it as a draft.

Accepted risk: the Codex review takes 2 to 4 minutes, so its findings can arrive after the
merge. The agent that opened the PR fixes a real finding in a follow-up PR. Cadence has no
users yet, so a bad merge costs a follow-up fix.

Revisit at public launch, when a bad merge reaches users.

Platform impact: development process only. Web, desktop, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-11-12: Keep the ChatGPT plan Daily Brief hidden until the owner turns it on

The owner decided on November 12, 2026 that the Mac's "Use your ChatGPT plan" path stays
hidden from users for now. The Daily Brief on Cadence's own OpenAI key costs users nothing
extra, so few would choose the plan path, and offering both would confuse them. The work
in Tickets 294–299 continues, but nothing reaches users until the owner turns it on later.

- Hosted: `CADENCE_DAILY_BRIEF_DEVICE_MODEL` stays unset in production (Ticket 298).
- Mac: Ticket 299 puts its Settings card and Daily Brief wiring behind a desktop switch that
  is off by default, so a build can ship with the feature dormant.
- Ticket 299 also adds a step that releases the brief attempt when the Mac's model call
  fails, so a retry does not wait for the 75-second lease (owner approval, November 12).
- Disconnecting the Cadence account on the Mac also disconnects ChatGPT: Cadence revokes the
  refresh token and clears the session from Keychain (owner approval, November 12).
- The account-free Mac path is a future item (`docs/FUTURE_UPDATES.md`, "ChatGPT plan
  follow-ups").
- Pause after Ticket 299 (owner, November 12): Tickets 294–299 stay as built and hidden;
  Ticket 300 is deferred until the owner turns the feature on. The account-free Mac path
  stays a future item (`docs/FUTURE_UPDATES.md`, "ChatGPT plan follow-ups").
- With plan usage connected but the server's device mode off, the Mac shows "ChatGPT could
  not run" and does not use Cadence's key (owner kept the strict D27 reading, November 12).

Platform impact: desktop, Ticket 299 gates its UI; web, the flag stays off; marketing,
no claim until the owner turns it on (P-032); future mobile, not applicable. Messaging
impact: none.

## 2026-11-12: Finish connector completion (Tickets 319–324) without further owner steps

The owner answered the remaining connector completion questions in chat on November 12, 2026.

1. **iCloud.** The owner added `icloud-test-account-a` to the Cadence Agents vault, using the
   owner's own Apple Account with an app-specific password. Agents connect it for account A.
2. **Messaging and legal review never gate this track.** Ticket 241 step 7 and P-038 to
   P-042 stay in the messaging and legal track; Ticket 323 and the flag do not wait for them.
3. **Hevy writes on the owner's account.** Agents may create, edit and delete test routines
   and test workouts on the owner's Hevy account (`hevy-owner`), including deletions on
   hevy.com with the owner's Hevy login from the vault. If agents cannot sign in there, the
   owner deletes the test workouts.
4. **One Hevy Pro account.** No second Pro account. The "reconnect with another account"
   row runs as far as one account allows; the rest is covered by tests.
5. **Outlook revocation.** Agents may revoke Cadence's grant in test account A's Microsoft
   account (Ticket 241 step 6 follow-up).
6. **Flag.** Turn on `CADENCE_CONNECTOR_COMPLETION` in Vercel Production and redeploy once
   Ticket 323's matrix passes. After one full day, measure the job's usage. If it projects
   over US$5 a month above the baseline, turn the flag off and tell the owner. Record the
   measurement in `docs/COSTS.md`.
7. **Ticket 324.** Agents may build and merge it after Ticket 323, web only.

Platform impact: web, the flag and Ticket 324; desktop, installed acceptance on published
0.1.10; marketing, none; future mobile, not applicable. Messaging impact: none.

## 2026-11-13: Launch narrative: behavioral remodeling assistant (D30)

The owner set the public positioning for the beta launch on November 13, 2026. The
product has changed since the August marketing redesign, and its public surfaces each
tell a different, older story. `docs/NARRATIVE.md` is now the one source for public
copy.

1. **D30.1: positioning.** Cadence is a "behavioral remodeling assistant". The
   record-first story with BehaviorLog portability as the headline is retired. Cadence
   keeps its exports and BehaviorLog support. Never "coach": the posture is scientific.
2. **D30.2: price.** Public copy says Cadence is free during the beta and will not stay
   free. No price, tier or usage limit is public. The owner works out pricing separately.
   This replaces "Cadence is currently available without charge."
3. **D30.3: AI angle.** Lead with MCP and the Claude and ChatGPT plugins. No public claim
   about using a ChatGPT plan inside Cadence; that path stays hidden (2026-11-12).
4. **D30.4: marketing register.** Marketing surfaces may use promotional copy. It is
   elegant, scientific and philosophically serious, and avoids sensational words.
   In-app copy keeps the `PRODUCT.md` voice.
5. **D30.5: platforms.** The owner intends an iPhone app and a Mac App Store listing near
   launch, and possibly Android later. The narrative is written for web, Mac, iPhone and
   AI clients. No public claim or store page precedes a shipped app.
6. **D30.6: company roadmap.** Other company products stay out of Cadence launch copy.

Assumptions made while recording this. The owner accepted the draft as written on
November 13, 2026, without changing them:

- "Assistant" is positioning. It adds no feature. In-app chat and autonomous execution
  still need their own tickets (`AGENTS.md`, out of scope for v1).
- D30.5 records intent. Native mobile work still needs tickets before any code.
- The marketing register applies to marketing surfaces only.

Superseded text:

- "Pricing and AI" above and `docs/PUBLIC_PRODUCT_ARCHITECTURE.md`, "Pricing and future
  AI": the free-apps-plus-paid-web shape is no longer the stated direction. Billing is
  still not built and still needs a billing ticket.
- The 2026-08-27 marketing content plan's pricing line and behavioral-remodeling hero.
- `PRODUCT.md`: "no promotional copy" now applies to the product only.

Platform impact: web, desktop and future mobile, none (no product change); marketing, a
rewrite under its own ticket. Messaging impact: P-048.

## 2026-11-13: Sign-in by email and Apple on Supabase Auth; WorkOS not adopted (D31)

The owner asked for more ways to create a Cadence account and sign in, and asked whether
WorkOS would reduce the work. The owner answered four questions on November 13, 2026.
Google is the only sign-in method until Tickets 331–337 ship.

The four answers are D31.1, the no-password rule in D31.2, D31.4 and the first two
sentences of D31.5. The rest of D31.2, D31.3, D31.5 and D31.6 comes from the plan the
owner approved with the tickets.

1. **D31.1: auth provider.** Supabase Auth stays. Cadence does not adopt WorkOS or any
   other auth vendor.
2. **D31.2: methods.** A person can create an account and sign in with Google, with email,
   or with Apple, on web and on the Mac. An email account has no password: Cadence emails
   a link or a 6-digit code, and either one signs the person in. Apple uses the web flow
   through the Supabase Apple provider.
3. **D31.3: one account.** Every method a person uses reaches the same account. A sign-in
   never reaches an existing account through an unconfirmed email address. An account
   keeps at least one method. Cadence does not merge two accounts that already exist.
4. **D31.4: ChatGPT.** ChatGPT sign-in is dropped from this track on web, the Mac and the
   ChatGPT plugin. The D27 deferral of "ChatGPT as a Cadence login" (2026-11-07) stands.
   Revisit when OpenAI opens the program. No ticket is filed.
5. **D31.5: Google Calendar.** Connecting Google Calendar adds that Google account to the
   Cadence account as a sign-in method. The same-account check stays. A Google account
   already attached to another Cadence account is refused. Existing Calendar connections
   need no reconnect.
6. **D31.6: rollout.** Each new method sits behind its own flag, off in production until
   its acceptance passes. With every new flag off, production sign-in is unchanged.

The owner approved Tickets 331–337 and independent testing on the same day. Agents collect
owner-only steps (credentials, consent, Apple two-factor prompts) in one list and continue
with the rest.

Why not WorkOS. The planning agent read the provider documents on November 13, 2026
("Sources" below). This entry did not recheck them.

- Supabase Auth already offers each method asked for: email link and code, Apple, and
  custom OIDC providers. Not rechecked.
- WorkOS AuthKit adds no method Cadence lacks. Its documents list Google, Microsoft,
  GitHub and Apple, and no ChatGPT provider. Its Magic Auth is a 6-digit code, not a link.
  Not rechecked.
- Replacing Supabase Auth would rewrite the security core. WorkOS user IDs are not UUIDs
  (not rechecked), so `auth.uid()` would fail. The migrations call `auth.uid()` 232 times
  (counted on `origin/main` `8bd2e165`, on 224 lines), and every user-owned table points at `auth.users`.
  The Mac Keychain session, MCP consent, the leave reminder and connector completion job
  tokens, the Calendar identity check, account deletion and the test login all depend on
  Supabase Auth. Existing accounts would need migrating.
- WorkOS in front of Supabase Auth, as one provider, keeps the database but adds a second
  vendor and a sign-in page on a WorkOS domain (a custom domain is US$99 a month, not
  rechecked). Supabase would then see every user as a WorkOS identity, which breaks the
  Google identity check that Calendar relies on.
- Price did not decide this: AuthKit is free up to 1 million monthly users (not
  rechecked). WorkOS fits products sold to companies that need SSO and directory sync.
  Each Cadence account is single-player.
- No vendor removes the remaining work: Apple's developer setup and secret rotation, auth
  email delivery, the one-account rule, the Calendar identity check and a Mac release.

Findings the tickets start from:

- Google Calendar is tied to the sign-in identity. `calendarGoogleSubject`
  (`lib/services/google-calendar-oauth.ts`) throws `same_account_required` for a user
  without exactly one Google identity. Verified in source.
- The local Auth config (`supabase/config.toml`) has email sign-up on, confirmation off
  and manual identity linking off. Verified. The hosted values are not verified; Ticket
  332 reads them first.
- Auth email needs a real sender. Supabase's built-in sender allows 2 emails an hour, to
  team addresses only. Sequenzy documents an SMTP relay for Supabase Auth. Not rechecked.
  Whether the hosted Supabase plan allows custom SMTP is not verified.
- Apple's web flow needs a new client secret every 6 months, or sign-in fails. Apple
  gives the person's name only on the first sign-in. A Hide My Email address differs from
  the person's Google address, so matching by email does not join the two. Not rechecked.
- The iPhone app and Mac App Store listing (D30.5) will need Sign in with Apple or an
  equivalent once they offer Google sign-in (App Store guideline 4.8), and Apple token
  revocation on account deletion. From memory, not rechecked (`docs/LEGAL.md`, L-024 and
  L-025).
- OpenAI offers website sign-in to selected commercial partners through a limited trial,
  by interest form (OpenAI's documents, read November 13, 2026; not rechecked). OpenAI
  publishes an OIDC discovery document, so a Supabase custom OIDC provider should fit.
  Not tested. Recorded for the revisit in D31.4.

Sources, read by the planning agent on November 13, 2026 and not rechecked for this entry:

- OpenAI, Sign in with ChatGPT: `https://developers.openai.com/siwc/llms-full.txt`
- WorkOS pricing: `https://workos.com/pricing.md`
- WorkOS, Supabase with AuthKit: `https://workos.com/docs/integrations/supabase-authkit.md`
- WorkOS social login: `https://workos.com/docs/authkit/social-login.md`
- WorkOS Magic Auth: `https://workos.com/docs/authkit/magic-auth.md`
- Supabase custom OAuth and OIDC providers:
  `https://supabase.com/docs/guides/auth/custom-oauth-providers.md`
- Supabase WorkOS third-party auth:
  `https://supabase.com/docs/guides/auth/third-party/workos.md`
- Supabase identity linking: `https://supabase.com/docs/guides/auth/auth-identity-linking.md`
- Supabase custom SMTP: `https://supabase.com/docs/guides/auth/auth-smtp.md`
- Supabase Sign in with Apple:
  `https://supabase.com/docs/guides/auth/social-login/auth-apple.md`
- Sequenzy, Supabase custom SMTP: `https://docs.sequenzy.com/guides/supabase-custom-smtp`
- From memory, with no document read: App Store Review Guidelines 4.8 and 5.1.1(v).

Assumptions. The owner confirmed the first two on November 13, 2026 (see "Owner answers
on D31" below):

- Web ships first. The Mac follows in the next Mac release.
- One email carries both the link and the code.
- Agents drive the Apple Developer portal under D29. The owner approves Apple two-factor
  prompts.

Out of scope: passwords for email accounts, passkeys, two-factor sign-in, SMS, company
SSO, native Sign in with Apple, iPhone and Mac App Store work, merging two existing
accounts, changes to MCP grants or tokens, and public copy.

Rollback: each method has its own flag and its own provider switch in Supabase Auth.
Turning a method off hides it and blocks new sign-ins by it. An account whose only method
is off cannot sign in until the method returns, so a method is turned off for good only
after its accounts have a second method. Tickets 331–334 change no existing account or
table. Ticket 335 keeps existing Calendar credentials readable.

Superseded text: "Google login" as the only sign-in method in `AGENTS.md`,
`docs/PRODUCT_SPEC.md`, `docs/USER_FLOWS.md`, `docs/ROUTE_MAP.md` and
`docs/DESKTOP_BUILD.md` now names the planned methods. Product behavior changes only when
each ticket ships.

Platform impact: web, Tickets 331–335; desktop, Ticket 336; marketing, no change (public
text is logged in P-051); future mobile, mobile web uses the same login page, and a native
app needs its own ticket (L-024). Messaging impact: P-051.

## 2026-11-13: Service-role functions for the sealed Apple token (Tickets 333 and 334)

The owner said yes on November 13, 2026, 18:18Z (owner blockers row 10, sign-in track)
to agents pushing the Apple sign-in migrations that grant `execute` to `service_role` on
the functions that keep, read and delete the sealed Apple refresh token: Ticket 333's
`20261113180000_apple_sign_in_tokens.sql` (`apple_sign_in_keep_token`,
`apple_sign_in_read_tokens`) and Ticket 334's forget-token function. The 2026-11-10
standing approval excludes grants to `service_role`; this yes covers only these
functions. Each push still meets the standing approval's other conditions and reads the
grants back.

Platform impact: web hosted database only. Desktop, marketing and future mobile: not
applicable. Messaging impact: none (P-053 already covers the kept token).

## 2026-11-13: Owner answers on D31: assumptions confirmed, 6-digit code

Amends D31; no new decision number. The owner answered the Owner blockers rows on
November 13, 2026, about 17:36Z:

1. **Row 7, D31 assumptions: confirmed.** Web ships first and the Mac follows in the next
   Mac release (Ticket 336). One email carries both the link and the code (Ticket 332's
   template `supabase/templates/sign-in.html`).
2. **Row 8, code length: 6 digits.** Hosted `mailer_otp_length` changed from 8 to 6 on
   November 13, 17:44Z. `EMAIL_SIGN_IN_CODE_LENGTH` and local `otp_length` were already 6.

The same answers granted: agents change the hosted Auth settings for Tickets 332–335
(row 1); sign-in email may go to the AgentMail test inbox on production (row 6); the sender
is `login@cadence-me.com`, name "Cadence", and agents add `cadence-me.com` as a Sequenzy
sending domain (row 2); Sequenzy stays on the free plan for now (row 2). Evidence of what
was applied: `docs/qa/2026-11-13-ticket-332-hosted-auth-changes.md`.

## 2026-11-16: Advisor plan: three agents and per-day moves (D32)

The owner approved the advisor plan on November 15 and 16, 2026. Cadence's advisor
becomes three agents on one shared core, all inside the Next.js app on Vercel (AI SDK, AI
Gateway, Vercel Workflows):

1. **Daily Brief** plans today. It proposes moving Unresolved Occurrences to another time
   today and applies a move when the person says Yes. A move changes today only; the
   Behavior's schedule stays. The brief keeps text-like lines (Yes · No · Other time,
   Accept all, Already did it, Undo) and no typing.
2. **Coach** (the horse) gives short, counted advice backed by reviewed research cards and
   can propose a base schedule change for the person to confirm. "Coach" is an internal
   term. In the UI the character is called the "advisor"; custom names come later.
3. **Chat** is its own page and runs the same operations MCP clients can.

The plan wins over `PRODUCT.md` and `DESIGN.md` where they disagree; both were updated on
November 16 (Phase 1C). Per-day moves are their own append-only records and never touch
`scheduled_for`; their time and race rules are in `docs/DATETIME_STRATEGY.md`, "Moves".
Every reader of when an Occurrence happens goes through the time helper
(`packages/core/src/resolvers/time.resolver.ts`), guarded by a drift test.

The owner also decided: a starting budget of US$5 per account per month (Daily Brief
US$0.50 protected, advisor quips US$1.00, Chat US$3.50, all adjustable); run content kept
30 days with no opt-in, metadata long-term (settles Ticket 185); models chosen by cost and
quality evaluation; one shared alert style for errors; `docs/MCP_CONTRACT.md` describes a
deprecation path instead of "published tool names never change".

Public text this makes stale is logged in `docs/MESSAGING_CHANGES.md` (P-059 to P-061) and
fixed in one pass after the heavy development, as the messaging track already does. The
scope lines in `AGENTS.md` that call the Daily Brief read-only and keep general AI chat and
server-side agents out of scope change when the advisor tickets are written.

Platform impact: web first; each phase is finished only when it reaches the Mac app, MCP
output and export. Marketing: no change until the messaging pass. Future mobile: the race
rules live on the server, so a phone app inherits them. Messaging impact: P-059, P-060,
P-061.

## 2026-11-18: Running iOS plan follows web development

The owner said on November 18, 2026 that iOS work starts once the web app has every beta
launch feature, and asked for a plan that stays current until then without interfering
with web development. The owner approved the design the same day ("Set it up").

1. **One running plan.** `docs/IOS_PLAN.md` holds the October 15, 2026 iOS and watchOS
   proposal, restored from tag `archive/advisor-analysis-wip-2026-10-22`, plus a
   current-state part. It is not authorized for implementation.
2. **Downstream only.** The `ios-plan-sync` skill reads merged work (decisions, tickets'
   "Future mobile" lines, the interaction registry) and updates the plan. A sync edits
   that file alone. It never blocks a ticket, a merge or a deployment, and web tickets
   get no new duty.
3. **No ticket numbers.** The proposal's ticket numbers 188–211 were never allocated and
   Ticket 188 was reused. Plan steps now carry `IOS-` IDs. Real numbers are allocated at
   activation.
4. **Owner's guiding principles**, recorded in the plan (A.1): feature parity with the
   web app; platform additions such as Live Activities; the Apple Watch app as a distinct
   feature; architecture adapted to the platform, with Apple-provided services
   considered.

Open, recorded in the plan (A.6) and not decided here: whether the first iOS release has
accounts, whether CloudKit or SwiftData replaces any part of the storage design, and the
list of beta launch features that triggers activation.

Scope is unchanged. Native mobile stays out of scope in `AGENTS.md` and D30.5 still
applies: no mobile code starts without a ticket.

Platform impact: planning process only. Web, desktop and marketing: not applicable.
Future mobile: `docs/IOS_PLAN.md`. Messaging impact: none.

## 2026-11-18: Owner answers on the running iOS plan

The owner answered five of the plan's open decisions on November 18, 2026.

1. **Accounts in the first iOS release.** "Feature parity means we have to offer
   accounts." This supersedes the October proposal's local-only first release. Sync,
   in-app account deletion, a reviewer sign-in path and the Daily Brief AI consent move
   ahead of the first release. The plan records these consequences (A.2); its release
   table and milestones are not yet redrawn.
2. **CloudKit and SwiftData.** They can be evaluated. The evaluation runs at activation.
3. **Scope of web additions.** The web app guides: every addition to it must be reflected
   in the iPhone app. The plan's list of additions (A.5) now records how each might land,
   not whether.
4. **Mac App Store listing.** It joins the running plan (A.9). Nothing is designed.

5. **Activation.** The plan keeps no list of beta launch features. iOS work starts when
   the owner says so ("I'll just say when").

Scope is unchanged. Native mobile and Mac App Store work stay out of scope in `AGENTS.md`
until the owner activates the track.

Platform impact: planning process only. Web, desktop and marketing: not applicable.
Future mobile: `docs/IOS_PLAN.md`. Messaging impact: none.


## 2026-11-18: The Daily Brief applies moves (advisor Phase 3A1)

The Daily Brief now writes records. When the person answers Yes, Cadence moves that
item for today through the Phase 2 move functions, recorded with source `daily_brief`.
The technical rules are in `docs/DATETIME_STRATEGY.md`, "Brief moves". The choices:

- **One free-slot rule** in `@cadence/core` decides every "is this time free" question,
  for the brief, Yes, Other time, Re-plan and the Timeline's own moves.
- **Every item has a length.** When neither the Behavior nor the logs give one, the
  model estimates it from the title and description once per Behavior, and the brief
  shows it as an estimate. A correction becomes the Behavior's default length.
- **Calendar and travel arrive with each request.** The server keeps no calendar copy.
  Travel times arrive as a signed token from the device's last travel check, used once.
  Calendar events and travel are fixed; only Cadence items move. Planning makes no
  extra route lookups; after a Yes, the normal travel refresh recomputes leave-by lines.
- **Calendar titles for one day.** A line may name the event it avoids. That title is
  replaced with a generic reason when the day ends.
- **Every answer is recorded** (append-only) so the coach and evaluation can learn
  from it. Retention follows advisor content (P-060).
- **"Don't suggest moving this"** per Behavior; the brief offers it after No or Undo on
  four different days.
- **Re-plan and Other time** are limited to 30 per account per 10 minutes.
- **Proposals last the day.** The 5-minute expiry and the withdrawal on any Timeline
  change are gone; Yes is checked against the current day instead.
- **The advisor sees moves.** Its day context carries each item's effective time, who
  moved it, today's answers and open move conflicts.

Platform impact: web and Mac call the same routes (`/api/advisor/brief/answer`,
`/replan`, `/length`, `/move-preference`); the rules live on the server, so a future
phone app inherits them. Marketing: no change until the messaging pass. Messaging
impact: P-066, P-067, P-068.

## 2026-11-19: Brief moves name the cause and re-check on open

The owner approved two changes after reviewing the web brief's refusal screens. A
suggestion should rarely be refused, and when it is, the person should see why.

- **Re-check when the brief opens.** Every time the brief opens or reopens, Cadence
  checks each undecided line against the current Timeline with the same rule Yes uses.
  A line whose time is now taken arrives already re-planned, with a reason that says
  why ("5:30 PM is taken now, so 6:30 PM instead."). No model call, and it does not use
  up Re-plan. When nothing else fits today the line is removed.
- **Name the cause.** A refused Yes or Other time says what is in the slot now and that
  it changed after the brief ("5:30 PM is taken now: you moved Piano practice there
  after this brief was written."), and returns the same cause as data.

Platform impact: `POST /api/advisor/brief/recheck` and `refusal.cause` serve web (3B)
and Mac (3C) alike; a future phone app inherits them. Marketing: none. Messaging
impact: none (in-app refusal wording only).

## 2026-11-21: Agents may quit Cadence for Mac

The owner approved this in chat during the 0.1.13 release ("let claude quit Cadence"). It
replaces "quitting Cadence" as an owner-only step (2026-10-23 and the installed-acceptance
list in `AGENTS.md`).

- **Who and where.** An agent may quit Cadence for Mac on the owner's Mac and on test
  devices, for an install, a restore or an updater check.
- **How.** Only a normal quit event: `osascript -e 'tell application id
  "app.cadence.desktop" to quit'`, locally or through `scripts/test-device.mjs exec`.
  Read first that no writes are pending. Never force quit, and never quit while a
  sign-in, consent or permission prompt is open.
- **Permission rule.** The agent session allows those exact quit commands in its
  `.claude/settings.local.json`; the auto-mode classifier refused them without it.
- **Unchanged.** Restoring a protected database, notarizing, uploading and publishing
  still need the owner's instruction each time. Sign-ins, consent and permission prompts
  stay as `AGENTS.md` lists them.

Platform impact: Mac acceptance only; web, marketing and future mobile not applicable.
Messaging impact: none.

## 2026-11-21: Agents may bring Cadence to the front on test devices

The owner approved this during the 0.1.13 release and asked that it stand from now on. macOS
suspends Cadence's page while its window sits behind another app, so accessibility reads and
presses (update buttons, conflict review, Settings) fail until Cadence is in front.

- An agent may bring Cadence for Mac to the front on a test device with `osascript -e 'tell
  application id "app.cadence.desktop" to activate'` through `scripts/test-device.mjs exec`,
  without asking first, even when the owner is using that Mac.
- Keep it as short as the step needs and say so in the run report. Type nothing into another
  app, and never close or hide the owner's windows.
- Clicking a notification banner and answering permission or consent prompts stay with the
  owner.

Platform impact: Mac acceptance only; web, marketing and future mobile not applicable.
Messaging impact: none.

## 2026-11-21: Sub-behaviors and Timeline Semantic Zoom

The owner decided the sub-behaviors design in chat on November 21, 2026 (Ticket 349). A
routine, such as a Skin routine with Cerave, Facewash and Retinol, is a Behavior with
sub-behaviors.

- **Model.** Sub-behaviors are real `behaviors` rows with `parent_behavior_id`,
  `sub_behavior_sort_order` and `inherit_parent_schedule`. Depth is 1.
- **Schedule.** A sub-behavior follows its parent's schedule by default and may set its
  own.
- **Completion and adherence.** While a parent has active sub-behaviors, the
  sub-behaviors own the generated Occurrences, so nothing is counted twice. Marking the
  parent marks every step of the slot in one transaction. Marking single steps shows
  derived progress such as 2/3. No fourth stored status is added.
- **Semantic Zoom.** Timeline only, two layers: Routines (collapsed) and All steps
  (open inline). Pinch, Ctrl/Cmd + wheel and an accessible control switch layers; a
  per-routine open or close stays until the layer changes.
- **Outside AI clients.** MCP contract 1.7.0 creates routines with their steps, groups
  and ungroups through `update_behavior`, filters by hierarchy, returns parent groups
  on `get_timeline` and adds `set_parent_occurrence_status`.
- **Cadence Agent.** The full cascade: Chat (`chat-1.6`), Daily Brief routine moves,
  coach signals (`sub_behavior_dropoff`; no `crowded_hour` from one routine's steps)
  and advisor tips.
- **Portability and connectors.** Full JSON and BehaviorLog round-trip the links. Hevy
  source links work on a parent or a sub-behavior under D28. Following steps share one
  reminder per slot.
- **Mac.** Parity through SQLite schema 28 and account sync contract 9. The minimum
  writer contract stays 8, so Cadence for Mac 0.1.14 keeps syncing.
- **Behaviors of Opportunity.** An opportunity Behavior is never part of a routine: it
  cannot be a parent or a sub-behavior. The resolver, the database trigger, the MCP
  contract and the Behavior form all refuse it (rebase onto PR #351, November 21).
- **Rollout.** Only the owner's dogfooding account exists, so no compatibility shims
  for older Mac builds or legacy data are added beyond the default column values.

Platform impact: web and Mac (Ticket 349); marketing not applicable (no public claim
changes; P-084); future mobile inherits the model when a mobile ticket exists.
Messaging impact: P-082, P-083, P-084.

## 2026-11-21: Merge queue; the repository moves to an organization

The owner decided this on November 21, 2026 ("I think we should do this, guide me through
the setup"), after a CI audit. Branch protection requires an up-to-date branch, so every
merge sends each other open pull request through an update and a second full `CI` run. A
merge queue tests each pull request on top of the ones ahead of it and removes that loop.
GitHub offers a queue on a public repository only when an organization owns it (GitHub
docs, read November 21, 2026), and `emixd12/cadence` is user-owned.

- **Move.** The owner creates a free organization and transfers the repository to it
  under the name `cadence`. Expected cost: $0. The repository stays public.
- **Queue.** After the transfer, `main` requires a merge queue with the merge-commit
  method. `verify` stays the one required check. `CI` already runs on `merge_group`.
- **Desktop update feeds.** Installed Macs read `github.com/emixd12/cadence/releases/...`.
  GitHub redirects those URLs after a transfer. Never create a repository named `cadence`
  under `emixd12`: it would end the redirects, as the 2026-10-08 rename entry says for
  `habit-tracking-app`.
- **Trust evidence.** GitHub does not redirect Pages. `emixd12.github.io/cadence/trust/`
  stops serving at the transfer unless the `emixd12.github.io` archive holds a copy first,
  as it does for the `/habit-tracking-app/trust/` files. New evidence then publishes under
  the organization's Pages origin, and `TRUST_PAGES_ORIGIN` (repository variable and both
  `public-trust-*` environments) and the feed URL in
  `lib/services/public-trust-evidence.service.ts` change with it.
- **GitHub Apps.** Vercel and the Codex review app are installed for the user account and
  need installing for the organization.
- **Source links.** Code and docs that name `emixd12/cadence` change after the transfer.
  Privacy and Terms name the URL too; that text gets a `docs/MESSAGING_CHANGES.md` entry,
  not an edit. The old links keep redirecting.

Declined the same day: Blacksmith runners (about $110 to $120 a month, estimated, for a
gain in 95th-percentile waiting only) and moving lint, typecheck, tests and install to
Bun ("skip this for now"; it conflicts with the npm check commands in `AGENTS.md` and
with the Dagger module).

Not decided: running `Desktop native`, `Local Supabase rehearsal` and `Web client runner`
as required checks inside the queue.

Platform impact: none on web, desktop, marketing or future mobile until the transfer.
Messaging impact: none yet; the transfer adds one entry for the source URL.

## 2026-11-21: Advisor avatar track

The owner asked on November 21, 2026 for the advisor's avatar to be finished in three
steps, and for the whole track to be scoped and mapped before work starts.

1. **Base image first.** The large drawing (`public/brand/cadence-advisor-window-draft.webp`)
   is the baseline. The small avatar must read as the same drawing. The image is refined in
   review rounds, with an image model or in code, until the owner approves it.
2. **Then the animations.** The trial's animations (`app/design-system/HorseAvatarTrial.tsx`)
   were built for the earlier side-profile drawing and are rebuilt on the approved one.
3. **Then scope and tests.** Each animation is tied to something the advisor does, and
   Cadence gains a way to compare animation variants on real accounts and refine them.

What this entry settles:

- The states and gestures live in one catalog,
  `packages/core/src/advisor-avatar/catalog.json`, read by the product map
  (`avatar:` items). One pure resolver decides the state.
- The trial's badge and orbiting dots do not carry over: placement K says the advisor has
  no dot. The label "Advisor · 1 new" stays the signal.
- The animated avatar ships behind a flag that is off in production until the owner
  accepts it.

What stays open, for the owner (`docs/plans/2026-11-21-advisor-avatar.md`, "Open owner
decisions"): the line weight at small sizes, image model spend, the preparing arc, the
advisor on the Chat page, and recording interface use. The last one touches the
`AGENTS.md` rule "Do not add analytics/tracking scripts unrelated to this app's internal
behavior tracking". The plan uses first-party rows in Cadence's own database and no
third-party script. Tickets 347 and 348 wait for the owner's confirmation, and `AGENTS.md`
changes then, not now.

Platform impact: web and Mac share the catalog, resolver and component (Tickets 343–346);
marketing not applicable; future mobile reads the same catalog when ticketed. Messaging
impact: P-081 (logged; applies only if Ticket 347 is confirmed).

## 2026-11-21: Advisor avatar: owner answers after round 1

The owner answered the avatar plan's open decisions on November 21, 2026.

1. **Style.** The old side-profile drawing (`public/brand/cadence-horse-avatar.png`) is the
   primary style reference. The other horse drawings on the site are secondary. Every
   horse should read as one style. At small sizes the avatar stays "elegant and faint",
   between the round 1 candidates A and B.
2. **Image model.** The cloud session's OpenAI key may be used for avatar image rounds.
   `docs/OPERATIONS.md`, "Claude cloud sessions", listed it for briefing bench runs only.
3. **The preparing arc** stays for now, on top of the eye and mane motion. A thin arc is
   not the dot or badge that placement K rules out.
4. **Chat.** The advisor appears on the Chat page too.
5. **Recording interface use** is set aside ("think about this later"). Tickets 347 and
   348 are deferred. The `AGENTS.md` tracking-scripts rule is unchanged and P-081 stays
   logged as planned.

Platform impact: web and Mac, through Tickets 343–346; marketing not applicable; future
mobile reads the same catalog. Messaging impact: none new.

## 2026-11-22: Advisor avatar master approved; motion ships without a flag

The owner approved the three-tone vector trace as the avatar's master on November 22,
2026 ("Lets go with the vector trace as the master"), asked for the earlier animations to
be adapted right away, and asked for a quick production deployment of the updated avatar.

- **Master.** `assets/advisor-avatar/master.svg`. Shipped sizes are made from it by
  `npm run avatar:build`. The drawing is candidate 1 of round 2, re-rendered by
  `gpt-image-2.6-sunburst` at quality `max` and traced in code.
- **No flag.** The 2026-11-21 entry said the animated avatar ships behind a flag that is
  off in production until the owner accepts it. This entry replaces that: the motion is on
  for every account with an advisor when the pull request merges. Reduced motion still
  shows the still drawing.
- **Chat.** The Chat page shows the avatar at 48px beside its links.
- **Unchanged.** Tickets 347 and 348 (tests on real accounts) stay deferred.

Platform impact: web on merge; Mac in its next release (shared components and files, not
checked on an installed Mac); marketing not applicable; future mobile reads the same
catalog. Messaging impact: none.

## 2026-11-23: Marking an Occurrence Completed stops its running timer

Owner decision on November 23, 2026 (Ticket 351):

- **Completed auto-stops a running session.** Transitioning an Occurrence to `completed`
  (from `unresolved` or `not_completed`, including routine bulk marks and MCP) atomically
  stops any running `occurrence_time_sessions` row on that Occurrence at
  `status_marked_at` (clamped to `started_at` on clock skew).
- **Not Completed and Unresolved do not.** `not_completed` marks the behavior as not done,
  so it cannot carry a completion time; `unresolved` and unchanged `completed` re-marks
  also leave running sessions untouched.
- **One-way coupling stays.** Stopping a timer manually still never changes status,
  timestamps, status history, notes, or reminders. Starting a new timer after marking
  `completed` remains allowed on today's occurrences and same-day retained Needs decision
  rows.
- **No backfill.** Existing already-completed occurrences with running sessions are not
  retroactively stopped by the migration.

Platform impact: web implemented (Postgres `apply_occurrence_status_transition`,
`TimeTracker` refresh sync); desktop implemented (`apps/desktop/src-tauri/src/local_store/occurrence.rs`,
ships in the next Mac release); marketing not applicable; future mobile inherits the same
core rule. Messaging impact: none.

## 2026-11-24: Note shortcuts revamp — inline by default, full history, floor of 2, and AI pattern analysis

Owner decision on November 24, 2026:

- **Remove Settings & Behavior-settings management UI.** Remove the Day note shortcuts drawer from
  Settings → General (web and desktop) and the static Note shortcuts section from Behavior Details
  and Settings. The existing `Settings → AI features → Notes` toggle (approved during onboarding) is
  sufficient for AI-backed note pattern analysis; deterministic matching stays always on.
- **Show chips inline by default with inline dismiss.** `NoteEditor` renders both accepted and
  proposed shortcuts directly above the note textarea (ranked by frequency + recency, capped at 5
  chips), with a lightweight inline `×` dismiss button on each chip. No trip to Settings is needed
  before shortcuts appear.
- **Full history and floor of 2.** Remove the 90-day cutoff (scan full history up to today, capped
  at 500 notes per pool and 100 evidence refs per entry), lower the minimum evidence floor from 3 to
  2 distinct Occurrences / day notes (Postgres `note_shortcut_entries_valid`, Rust SQLite validator,
  and core resolver), normalize trailing punctuation in `notePatternKey`, and match repeated lines
  across multi-line notes.
- **Hybrid AI pattern analysis.** Layer `openai/gpt-5.6-luna` structured extraction (`source: "model"`)
  on top of deterministic matching after in-app note saves, gated on `ai.approved && sources.notes`,
  requiring at least 3 eligible notes and a 12-hour per-pool cooldown, and merged through pure
  `mergeModelNoteSuggestions`.

Platform impact: web implemented (awaits hosted migration push for `20261124103000_note_shortcuts_min_two_evidence.sql`);
desktop implemented (shared components, `apps/desktop/src/product.tsx`, `settings-screen.tsx`, Rust validator in `db.rs`;
ships in next Mac release); marketing not applicable; future mobile inherits the same core resolver. Messaging impact: none.

## 2026-11-24: Remove dedicated Recorded activity · Hevy section from Timeline header

Owner decision on November 24, 2026:

- **No dedicated connector status/activity section above the Timeline.** Remove
  `RecordedActivityList` (`"Recorded activity · Hevy"` / `"No recorded workouts today."`) from
  `DayProgressTimeline`. Connector status belongs in Settings; empty states and internal
  contract labels should not occupy Timeline header space or stack as more connectors are added.
- **Keep internal recorded-activity capture and completion intact.** `DayProgressTimeline` still
  receives today's recorded-activity snapshot so manual workout counting (`countableWorkouts`)
  keeps working on occurrences; background connector completion (`occurrence_source_matches`),
  Daily Brief, and Chat reads are unchanged.

Platform impact: web implemented (`components/timeline/DayProgressTimeline.tsx`, `RecordedActivityList`
removed); desktop implemented (shares `DayProgressTimeline`, ships in next Mac release); marketing not
applicable; future mobile deferred. Messaging impact: `P-085`.

## 2026-11-24: Advisor speech pill on banner, larger avatar, and removal of AdvisorDayLine

Owner decision on November 24, 2026:

- **Remove `AdvisorDayLine` under today's date.** Keep tips, briefs, schedule questions, and
  check-ins inside the Advisor side panel so the Timeline header stays low-density and regular
  tracking flows stay uncluttered.
- **Replace `"Advisor · 1 new"` with a speech pill.** When the advisor has something waiting and
  the panel is closed, hide the `"Advisor"` label and show a rounded speech pill with a concise
  teaser (`advisorBubbleTeaser`) pointing to the horse: side-by-side to the right on desktop/Mac
  (left tail) and stacked directly below on phones (top tail). When nothing is waiting (or while
  the panel is open), show the quiet `"Advisor"` label below the horse.
- **Larger avatar, natural scroll, out of the phone top bar.** Increase the Timeline horse to
  **72px** on desktop/Mac (enabling full mane-ripple detail in `AdvisorAvatar`) and **60px** on
  phones, moving the mobile horse out of the top nav bar onto the wave banner. Let the entire
  advisor header scroll naturally with the page.

Platform impact: web implemented (`components/advisor/AdvisorParts.tsx`, `AdvisorTimelineFrame.tsx`,
`AdvisorAvatar.tsx`, `lib/ui/advisor.ts`, `components/timeline/DayProgressTimeline.tsx`,
`packages/core/src/advisor-avatar/catalog.json`, `public/brand/advisor/advisor-{60,72}-{1,2,3}x.webp`);
desktop implemented (shares components and lists new assets in `apps/desktop/vite.config.ts`, ships
in next Mac release); marketing not applicable; future mobile deferred. Messaging impact: `P-086`.

## 2026-11-24: Persisting connector activity (`recorded_activities`, `daily_calendar_load`) and bounded past calendar drill-down

Owner decision on November 24, 2026 (Tickets 352–355):

- **Retention horizon:** Persisted connector activity (`recorded_activities` and `daily_calendar_load`)
  is kept **until the connector is disconnected or the Cadence account is deleted**, at which point
  rows for that source/account are hard-deleted. Both tables are hosted-only Postgres tables with
  owner RLS, excluded from `account_sync`, desktop SQLite, and BehaviorLog exports.
- **Recorded activity ledger (`recorded_activities`, Ticket 352):** Persist minimized workout timing
  from Hevy (and future activity connectors) in a capability-scoped `recorded_activities` table
  matching `RecordedActivity` (opaque `activity_ref`, `kind`, `start_at`, `end_at`, `local_start_date`,
  `duration_seconds`, optional opaque `selector_digest`, `provider_updated_at`, `state`,
  `account_digest`, `connection_generation`, `synced_at`). No titles, exercises, sets, weights, or
  raw provider IDs are stored. Initial connect runs a bounded backfill and initializes its own
  incremental `ledger_cursor` (separate from connector completion's `read_cursor`); disconnect
  hard-deletes the source's rows. `occurrence_source_matches` stays focused on Behavior-completion
  provenance.
- **Unlinked Hevy daily background sync, freshness & telemetry (Ticket 353):** Include connected,
  unlinked Hevy accounts in the background job (`connector-completion-job.service.ts`) on a
  lightweight **daily** schedule (once per 24h in the user's timezone, ahead of morning Brief),
  prioritizing linked Behavior-completion accounts ahead of unlinked daily syncs within the 50s cron
  budget. Pause unlinked daily polling after **21 days** of no Cadence activity and automatically
  re-arm on next app open. Keep a **15-minute** on-demand incremental freshness window on Brief,
  Chat, and Timeline reads, and switch Daily Brief, Chat (`list_workouts`, removing the 31-day cap),
  and Timeline (`countableWorkouts`) to read from `recorded_activities`. Emit non-PII telemetry via
  `reportMonitoringEvent` (`surface`, `account_mode`, `sync_outcome`, `sync_duration_ms`,
  `pages_fetched`).
- **Calendar context: derived daily rollups + bounded live past drill-down (Tickets 354–355):**
  Do **not** persist raw Calendar events (Google, Outlook, iCloud). Instead, persist a compact
  per-source daily busy-load rollup (`daily_calendar_load`: `busy_minutes`, `event_count`,
  `earliest_start_minute`, `latest_end_minute`, `has_all_day_busy`, `connection_generation`,
  `synced_at`) populated via write-through on normal calendar reads plus a bounded 30-day backfill
  on selection/connect, with hard-delete on disconnect or calendar-selection change (no background
  calendar cron). Widen Chat's `list_calendar_events` to allow past dates with a strict ≤31-day
  span cap per call, coalescing nearby requested dates into minimal bounding-window reads with a
  short-lived ephemeral session cache (filtered in the user's timezone), keeping live fields to
  `title`, `start`, `end`, `calendar`, `location`, `all_day`, and `busy` (no descriptions or
  attendees), and guiding the agent to inspect `daily_calendar_load` first and sample top outlier
  days.

Platform impact: web implemented (hosted Postgres migrations, services, cron extension, Brief/Chat/Timeline
consumers); desktop unaffected (hosted-only, no SQLite migration or `account_sync` contract bump; linked
Macs inherit hosted Brief/Chat/Timeline reads automatically); marketing not applicable; future mobile
deferred (inherits hosted path). Messaging impact: `P-087`, `P-088`, `P-089`. Legal: `L-023` updated,
`L-026` logged.

## 2026-11-25: Note closure redesign (collapsed 1-line summary + auto-save + Done)

Owner decision on November 25, 2026:

- **Collapsed 1-line closure for both Day notes and Occurrence notes.** Both `DayNoteControl` and
  `OccurrenceNoteForm` default to a compact one-line disclosure (`Add day note` / `Add note` when
  empty, or `Day note` / `Note` followed by a single-line truncated preview when saved). Clicking the
  summary opens `NoteEditor` inline without repeating a duplicate visible label above the textarea.
  Closing returns to the one-line summary with a quiet `Saved` indicator that fades after ~2.5s.
  Closing an Occurrence note collapses only the note itself, leaving the expanded parent occurrence
  row or behavior review open.
- **Auto-save + Done.** `NoteEditor` auto-saves after a ~750ms typing pause, saves immediately when
  tapping a Note shortcut chip, and flushes any unsaved draft on blur outside the editor without
  snapping the box shut. Clicking **Done** (or pressing `Cmd/Ctrl+Enter` or `Escape`) flushes any
  pending save and collapses once confirmed. Compare-and-set (`expected_note`) protection and
  `DesktopDraftGuard` stay intact: on conflict or error, the editor stays open with the draft
  preserved, shows the factual alert, and offers **Try again**.

Platform impact: web implemented (`components/notes/NoteEditor.tsx`,
`components/timeline/DayNoteControl.tsx`, `components/timeline/OccurrenceNoteForm.tsx`); desktop
implemented (shares the same components, ships in next Mac release); marketing not applicable; future
mobile deferred. Messaging impact: none.

## 2026-11-25: Google Workspace Calendar MCP migration, AI Tools Addendum compliance, and conversational travel organizing

Owner decisions Q1–Q8 on November 25, 2026 (`docs/LEGAL.md` **L-027**, **L-026**, **L-001**;
plan: `docs/plans/2026-11-25-google-workspace-mcp-migration.md`):

- **Q1 — Mandatory Calendar MCP + Option B AI travel rebuild + hybrid Chat travel organizing:**
  Migrate all AI Google Calendar reads (Daily Brief, Advisor Chat, Google `daily_calendar_load`)
  to `calendarmcp.googleapis.com` using the separate agent-classified OAuth client
  (`cadence-calendar-agent-prod`), closing all four REST-to-AI leak paths (direct reads,
  `daily_calendar_load`, Travel signed tokens, client-relayed `calendarBusy`, plus latent
  `day_loads`). Rebuild Google-event travel fit and travel-time buffers for AI from authorized
  MCP events (replacing `etag`-dependent matching in `withSuppliedConclusions` so Outlook and
  iCloud stay intact). Protect MCP and Routes quotas via short-TTL per-user MCP snapshot/list
  caching (5–15 min, keyed by `(userId, grantGeneration, selectionRevision)`) and
  provenance-safe Routes estimate reuse by `(accountId, origin, destination, mode, departure time bucket)`.
  Fold conversational travel organizing into this pre-Feb-1 track: hybrid Chat UI under `L-001`
  (deterministic fit/conflict conclusions & free windows to the LLM; structured exact leave-by
  and duration travel cards rendered inline by Cadence), **today + 7-day lookahead**, cross-day
  occurrence moves and recurring schedule remodeling (with explicit user confirmation), and a
  two-layer longitudinal baseline (rolling ≤30-day live MCP/travel layer + indefinite
  first-party behavioral records layer). Log an AI-friendly routing provider investigation in
  `docs/FUTURE_UPDATES.md`. If Google Data Access verification slips past Feb 1, 2027,
  temporarily disable Google Calendar in AI inputs until approved.
- **Q2 — `daily_calendar_load` ≤30-day cap + ephemeral >30-day Chat lookbacks + opted-in longitudinal review:**
  Populate Google rows in `daily_calendar_load` strictly from AI MCP reads (no Timeline REST
  write-through or Timeline-save backfill), cap persisted Google rows at **≤30 days**, and
  hard-delete atomically on AI disconnect (Outlook/iCloud keep 366-day rollups). Extend Chat's
  `list_calendar_load` to compute missing >30-day Google spans ephemerally in memory via MCP
  and discard them immediately after the turn. Add an explicit, separate user opt-in (with
  Settings off switch) for an activity-gated (active within 7–14 days) weekly/monthly
  longitudinal calendar-load review whose >30-day Google inputs are discarded immediately and
  whose persisted summary follows the ≤30-day cap and disconnect purge.
- **Q3 & Q6 — Canonical Settings home, chained onboarding, independent AI picker, no cutover banner:**
  Keep one canonical `Connected sources → Google Calendar` row (status pill: `Not connected` /
  `Timeline only` / `AI only` / `Timeline & AI`), split internally into **Timeline & Travel**
  and **AI features (Daily Brief & Chat)** with separate disconnects. Chain AI connect
  immediately after Timeline connect when AI features are enabled. Keep the AI picker
  collapsed by default as selected-calendar pills with simple checkboxes only, seeded once from
  Timeline's selected calendars on first AI connect (with a one-time note only if hidden
  calendars could not be copied), plus a quiet drift hint under Timeline's picker (*"AI features
  use a separate selection (N calendars)."*) with one-click **Sync to AI**. In `AI features`,
  show a compact inline **Connect Google Calendar for AI** shortcut when Timeline is connected
  and AI is not, and a read summary + **Manage in Connected sources** link under Choose sources.
  No 2-week pre-cutover banner; cut production over once Phases 0–4 pass QA.
- **Q4 — Atomic §2(d) disconnect deletion, keep Chat threads until disconnect with ≤30d summary cap:**
  On AI disconnect or token revocation only (not on AI source toggle-off or AI features off),
  atomically delete Google-Calendar-touched Chat conversations (warning that Undo clears while
  completed schedule changes stay) along with `daily_brief_days`, `move_proposals`,
  `opportunity_proposals`, `agent_run_contents`, Google `daily_calendar_load`, and longitudinal
  review rows. Keep Calendar-touched Chat threads until disconnect/delete while capping
  `chat_conversations.summary` at ≤30 days. Backfill-tag existing chats since Nov 19 with
  `subject: "calendar"`. Stale Oct 16 & Oct 23 `.local/briefing-bench/` live captures deleted
  November 25, 2026.
- **Q5 — Google Cloud Model Armor + keep T12 immediate Chat writes:**
  Enable Google Cloud Model Armor (`INSPECT_AND_BLOCK`, Cloud Logging OFF) alongside in-app
  sanitization/framing; keep T12 immediate single-record Chat writes with Undo (confirmation
  gate deferred in `docs/FUTURE_UPDATES.md`).
- **Q7 — Bundle into Cadence for Mac `0.1.16`:**
  Hold Mac `0.1.16` to bundle the versioned `purpose=ai_mcp` broker and shared Settings UI
  after Phase 4.
- **Q8 — Standard Tier ($0) budget posture:**
  Stay on Standard Tier ($0, billing off) on `cadence-calendar-agent-prod` with a 3,500 req/day
  monitoring alert, 40 req/user/day per-account cap, snapshot + `list_calendars` caching, and
  graceful degradation (one-line notice, never falling back to REST); defer any global monthly
  spend cap until Scaled Tier is needed.

Platform impact: web (Phases 1A–6 + hybrid Chat travel UI + longitudinal review), desktop
(bundled in Cadence for Mac `0.1.16` with `purpose=ai_mcp` and shared Settings UI), marketing
(Ticket 246 follow-up), future mobile (deferred; inherits separated REST/MCP contract).
Messaging impact: `P-090` (relates to `P-010`, `P-012`, `P-035`, `P-060`, `P-065`, `P-066`,
`P-088`, `P-089`). Legal: `L-001`, `L-021`, `L-026`, `L-027`.
## 2026-11-25: Alongside Behaviors and the guessed Where (D33)

The owner decided the "Behaviors of Concurrency" design in chat on November 25, 2026
(Tickets 356–365). Some Behaviors can happen during other things: a red-light helmet
takes 10 minutes and leaves the person free. Cadence calls such a Behavior **alongside**.

What existed before: since Daily Brief recipe 1.2 the length-estimate call also returns
a model guess, `alongside`, cached per Behavior in `behavior_advisor_estimates`. The
free-slot rule treated a guessed item as blocking nothing and never moved it. The person
could not see or change the guess, and only the Daily Brief read it.

The choices:

- **A setting the person owns.** `behaviors.alongside` is a nullable boolean. Null means
  unanswered. It is part of the Behavior configuration, account sync, export and the MCP
  contract.
- **The guess applies and is shown.** One resolver returns the effective value and its
  source: the person's answer, else the cached model guess, else false. Every planner
  reads that resolver. Where a guess drives a result, the UI labels it as a guess. After
  the person answers, the model is no longer asked about that Behavior.
- **Same-place overlap only.** An alongside item may overlap a Cadence item or a calendar
  event at the same place, or where either side's place is unknown or Anywhere. It may
  not overlap travel or an item somewhere else; there it blocks like any other item.
  This replaces "an alongside item blocks nothing" in the one free-slot rule.
- **A guessed Where.** One resolver returns a Behavior's effective Where and its source:
  the person's setting, else counted completion place labels, else a model guess
  (`home`, `anywhere`, `elsewhere` or `unknown`) returned by the same estimate call, else
  unknown. The model never names a specific place and never sees coordinates or place
  labels. A guessed Where is used for planning only. It never requests a route, a leave
  time or a leave reminder. A dismissed Where suggestion stops the question, not the
  guess: planning keeps the baseline.
- **Pairing for today.** The Daily Brief may propose doing an alongside item during
  another item ("Do Red light helmet during Reading at 8:00 PM") as a move for today,
  with Yes · No · Other time. Chat can do the same on request. A resolver picks the host;
  the model only writes the words. Hosts are Cadence items. The brief proposes a pairing
  only when both places are known or guessed. A pairing is an ordinary move; no link
  between the two items is stored.
- **Pairing the schedule.** The coach may propose a lasting schedule change that puts an
  alongside Behavior at its host's time, for the person to confirm. It needs the
  `done_together` signal or the same pairing accepted on four different days.
- **The agent asks.** When the answer is missing and the guess is yes, Cadence may ask
  "Can this be done alongside other things?" in the Behavior form, on a Timeline row
  after it is marked Completed (the "Done at · Just now · Other time" pattern), as one
  Daily Brief line, as an advisor tip and in Chat. One answer on any surface writes the
  Behavior setting and closes the question everywhere. The Where question keeps its
  existing suggestion surface.
- **Timeline.** An alongside item keeps its row and gets a small label. Overlap cues stop
  for overlaps the rule allows. No parallel-lane layout.
- **Routines and Opportunity.** A sub-behavior or an Opportunity Behavior may be
  alongside. A routine block is alongside only when every step that follows it is.
- **Rollout.** Everything lands behind `CADENCE_ALONGSIDE`, off in production until
  Ticket 365's acceptance passes. No new model call: the guesses ride the existing
  estimate call and pairing lines ride the existing brief call.

Out of scope: calendar events as pairing hosts, a stored pairing link, a parallel-lane
Timeline layout, per-Behavior overlap exceptions, and any route or reminder from a
guessed Where.

Platform impact: web Tickets 356–362 and 364; desktop Ticket 363, in the next Mac
release; marketing not applicable until the messaging pass; future mobile inherits the
resolvers in `@cadence/core` and the server rules. Messaging impact: P-093.

## 2026-11-25: Modular iOS blueprint, v1.0 product scope, and every-other-day refresh

The owner completed a three-round product planning pass on November 25, 2026 to turn the
running iOS plan into a granular, build-ready blueprint that stays continuously aligned
with web development until activation. No mobile or Mac App Store code or real tickets are
authorized yet.

1. **Modular structure and every-other-day refresh.** `docs/IOS_PLAN.md` becomes the hub
   and decision inbox, paired with seven focused modules under `docs/ios-plan/` (port map,
   iPhone-native features, Apple Watch, accounts/sync/offline, Mac App Store, App Store
   readiness, and redrawn build phases). The `ios-plan-sync` skill runs on an
   every-other-day schedule (using Claude Opus 5.5 High), edits only `docs/IOS_PLAN.md`
   and `docs/ios-plan/`, auto-ports routine web changes using standing mobile-web parity
   rules, and logs an Open Question for the owner only when a web change affects an
   iOS-only surface (Live Activities, Widgets, Controls, Siri, Watch, Notifications,
   Location) or App Store rules. Once iOS activates, the workflow transitions to real-time
   co-development with web remaining the primary surface.
2. **Sign-in required, full offline tracking once signed in (v1.0).** The iPhone app
   requires sign-in on first launch (matching web, no pre-sign-in anonymous mode) and
   supports full local offline use once signed in for all non-AI tracking features
   (marking, notes, timers, Behavior edits, local reminders, local export/import), syncing
   automatically when connectivity returns like a linked Mac. AI features, connectors and
   live routing require connectivity.
3. **Screen fidelity.** iPhone mirrors mobile web's five primary screens (Timeline, Chat,
   Behaviors, Export & Import, Settings) and flows 1:1, translated into native SwiftUI
   idioms and explicitly sized across compact, standard and Pro Max iPhone widths plus
   Dynamic Type.
4. **v1.0 iPhone-native surfaces.** Alongside full web parity, accounts and offline
   tracking, v1.0 ships:
   - **Actionable notifications** and **Home/Lock Screen Widgets & Controls** (Small,
     Medium interactive, Lock Screen, Control Center / Action Button Controls); **iPhone
     widgets on Mac desktops are disabled** because Cadence for Mac exists.
   - **Live Activities:** active timers auto-start a Live Activity (elapsed time + Stop
     and Complete); upcoming/due Behaviors show a Live Activity **by default** before
     their scheduled time with direct **Completed** and **Not Completed** buttons, paired
     with both a global Settings switch and a per-Behavior toggle to control clutter;
     Routines render as one card ("Complete routine" + tap to expand/open steps).
   - **Full Siri, Shortcuts and Spotlight:** voice/Shortcut commands for Completed/Not
     Completed (with Undo), Behavior/day Notes, Start/Stop timer, Opportunity Basket
     add/done, Today / Needs decision queries, read-only Daily Brief summary (tap to open
     for moves), and Spotlight indexing with a Settings opt-out.
   - **Location:** "While Using the App" only in v1.0 (matching web/Mac; no background
     location or geofencing).
5. **v1.1 fast-follow: dedicated Apple Watch app.** While v1.0 gives Watch users mirrored
   actionable notifications, Live Activities in the Smart Stack and iPhone Controls
   automatically, v1.1 adds the native watchOS app: Today's list, Needs decision, offline
   Completed/Not Completed queue, Start/Stop timer, Watch face complications, Smart Stack
   cards and **voice-dictated quick Notes**. No Behavior editing, Chat or Settings on
   Watch.
6. **Future iPhone-specific roadmap (post-v1).** Tracked in `docs/ios-plan/02-iphone-native.md`:
   (a) non-cluttered context-collection prompts inside Live Activities (such as "Just now /
   earlier?", "At Home?", "Alongside?"), (b) deeper Siri + Cadence Agent / Apple
   Intelligence analysis, and (c) optional always-on location / geofencing to power
   smarter Agent and Travel features.
7. **Mac App Store dual distribution and App Store identifiers.** Keep **both** the Mac
   App Store (primary easy install on the website) and the notarized direct download DMG
   (GitHub/power users), built from one codebase with a sandboxed MAS build variant that
   removes the built-in self-updater. Use **separate App Store listings** for iPhone/Watch
   (`app.cadence.ios`) and Mac (`app.cadence.desktop`)—not a combined Universal Purchase
   listing—so ratings and reviews stay scoped per platform across the separate SwiftUI and
   Tauri codebases. Use **one shared bundle ID** (`app.cadence.desktop`) across both the
   Mac App Store build and the direct GitHub DMG build so macOS treats them as the same
   app (one Keychain group, one notification identity, one `cadence://` handler, and no
   duplicate installs).
8. **App Store and business readiness.** Upgrade the Apple Developer membership to an
   Organization account (Identity Scaffolding LLC, as Apple requires a legal entity with a
   D-U-N-S number; "Cadence" would be preferred only if Apple permitted a non-legal org
   name); scope a distinctive App Store title + subtitle after trademark clearance while
   keeping "Cadence" under the Home Screen icon; ship v1.0 **US-first** with an **18+ age
   rating override** and state age-signal gating (China mainland excluded; EU/global after
   legal/GDPR pass); follow web's unified AI approval covering all Behaviors including
   Medical and Measurements with a clear "not medical advice" disclaimer in the native AI
   consent sheet.

Scope is unchanged. Native mobile and Mac App Store implementation stay out of scope in
`AGENTS.md` until the owner activates the track.

Platform impact: planning process and blueprint docs only. Web, desktop and marketing:
not applicable. Future mobile: `docs/IOS_PLAN.md` and `docs/ios-plan/`. Messaging impact:
none.
## 2026-11-25: Tracked time decides a Behavior's length from 3 tracked completions (D34)

The owner decided this in chat on November 25, 2026 (Ticket 366). Tracked time is a
measurement; a duration the person typed is a statement of intent. Before this decision
a saved default duration outranked tracked time for good, and the Timeline row offered
"Set default" in every state.

The choices:

- **The floor is 3.** From 3 tracked completions, the tracked figure is the Behavior's
  planning length. Below 3, a saved duration wins, and without one the tracked figure
  from 1 or 2 completions still shows.
- **The saved duration becomes the intended duration.** From 3 tracked completions it
  no longer changes the length. Cadence keeps it, shows it beside the tracked figure,
  and the advisor may compare the two ("this takes longer than intended"). The UI says
  "Intended duration"; the column stays `default_duration_minutes`.
- **The Timeline row stops asking.** From 3 tracked completions the row has no
  "Set intended duration" action. The Behavior form keeps the field.
- **A median replaces the mean.** The tracked figure is the median of the 10 most
  recent tracked completions, so one timer left running cannot move it.

Added the same day, after the first review:

- **One measurement.** Moves measure the way the Timeline does: one sample is one
  Completed Occurrence before today with its time sessions added together. Move for
  today, Daily Brief moves, Opportunity suggestions and Chat moves share one function.
- **Chat moves follow the rule.** The owner's reason: the tracked figure is closer to
  what the person actually does.
- **The length tip updates the intended duration** and says so.
- **A rules register.** `docs/RULES_REGISTER.md` lists these rules, their values and
  what to look at in real use, so they can be changed later with a reason.

Not decided here: the wording the Daily Brief, coach and Chat use to compare tracked
and intended time. That is prompt work with its own ticket.

Platform impact: web and desktop in Ticket 366 (shared resolvers and components; the
Mac gets it in its next release); marketing not applicable; future mobile inherits the
`@cadence/core` resolvers. Messaging impact: P-094.

## 2026-11-25: Periods, and day notes and Periods in the Daily Brief (D35)

The owner decided on November 25, 2026 to add **Periods**: the person labels a range of
local dates for the whole account, for example "Sick" from November 3 to 9, to say that
something affected those days. Plan: `docs/plans/2026-11-25-periods.md`. Tickets 367–374.

- **Name.** The feature is a Period. "Status" stays the Occurrence word.
- **Annotation only.** A Period never changes a status, adherence, a reminder or a
  schedule. Stopping a Behavior's schedule stays with pause. Adherence reads gain counts
  inside and outside Periods; the adherence definition does not change.
- **Label.** Free text, with the person's past labels offered as suggestions. No fixed
  kinds.
- **Shape.** A label, a first day, an optional last day and an optional note. No last day
  means ongoing. Periods may overlap and may lie in the future. Dates are local dates.
- **MCP scope.** Period writes reuse `cadence.occurrences.write`, as day notes do, so
  existing connections need no new consent.
- **No removal over MCP.** An agent can create, edit and end a Period. Removing one stays
  in the app.
- **The Daily Brief reads Period labels and dates, and day notes.** This reverses the
  Ticket 292 line "Daily Brief input from day notes is deferred to a later Daily Brief
  upgrade". The `docs/FUTURE_UPDATES.md` sentence that made a disclosure update a
  precondition is withdrawn: disclosure text is messaging-track work, logged in
  `docs/MESSAGING_CHANGES.md`, and never blocks development.

Decided by the agent after an outside plan review, for the owner to change:

- Advisor tips also read Period labels and dates, under the tips' own switch. Tips
  already read day notes.
- No coach signal is suppressed because of a Period. `completion_drop` facts gain counts
  of Period days.
- MCP search matches a Period's label only, and fetched text never holds its note.
- BehaviorLog import and restore match a Period by label, first day and last day, not by
  id.
- No flag. Nothing that creates a Period merges before export can carry it.
- The MCP contract with Periods is 1.8.0. The flag-gated alongside edition moves from
  1.8.0 to 1.9.0.

Platform impact: web in Tickets 367–373; desktop in Ticket 374 (it needs Ticket 363 on
`main` and a Mac release); marketing not applicable; future mobile inherits the
`@cadence/core` resolvers and the hosted functions. Messaging impact: P-095, P-096.

## 2026-11-25: MCP Apps moves into scope, starting with one "Cadence day" view (D36)

The owner decided on November 25, 2026 to move **MCP Apps** into scope: interactive views
that Cadence's MCP server serves and an AI client renders inside the conversation. This
reverses the deferral in `docs/FUTURE_UPDATES.md` ("MCP server follow-ups") and the
exclusion in `docs/MCP_INTEGRATION.md`, section 1. Plan:
`docs/plans/2026-11-25-mcp-apps-expansion.md`, reviewed by two outside auditors. Tickets
375–382. Nothing is implemented yet.

- **One view first.** "Cadence day" shows today only: each Occurrence with Completed, Not
  Completed and Note. Needs decision is one count line, not a list. Later views are
  deferred in Ticket 382.
- **A click is the confirmation.** A click on a status button or a note save in the view
  is the user's confirmation, as on `/timeline`. The view writes through the existing
  scoped tools under the user's existing grant. No new scope.
- **Production flag.** The flag (working name `CADENCE_MCP_APPS`) stays off in production
  until the marketing site overhaul (P-048, Ticket 246). Build and acceptance run on the
  local stack and on preview deployments now. Turning the flag on in production also
  needs the consent fix (Ticket 379) and the contract fold below.
- **Everything outward waits for that overhaul.** Directory submissions, the Claude
  Verified listing, the ChatGPT plugin resubmission, Google's Connected Apps interest form
  and console, and public copy all wait, and each needs the owner's instruction.
  Preparation that publishes nothing proceeds now (Ticket 380).
- **Hosts that must pass acceptance before release:** Claude web, ChatGPT web, Claude
  Desktop, Claude mobile, VS Code Copilot and Gemini Apps Developer Mode (Ticket 378).
- **Gemini sign-in.** If consumer Gemini cannot connect to Cadence's OAuth server as it
  is, the server may be adapted for it in its own ticket with a security review
  (Ticket 381). That ticket states exactly which D31 and MCP security rules change.
  Gemini Enterprise stays out of scope.
- **Contract edition: sequential.** During the trial `show_day` lives in the MCP
  transport layer (`lib/mcp/`), outside the contract registry, so Cadence Chat never sees
  it. For general release it joins the registry as the next minor version after the
  alongside edition folds in under Ticket 365. The plan names that edition 1.8.0. D35
  gives 1.8.0 to Periods and moves the alongside edition to 1.9.0, so `show_day` takes the
  minor version after whichever number the alongside edition holds when it folds in.
- **MCP resources.** The server gains MCP resources for view HTML only. MCP prompts and
  other resources stay deferred.
- **View rules.** A view makes no network request and loads no external asset. No
  credential reaches the iframe. User text renders as text, never HTML. A resource read
  needs a valid grant and counts against the read limit. Calendar events, travel, leave
  times, Daily Brief text and location stay excluded from MCP, so no view shows them.

Platform impact: web in Tickets 375–381 (the MCP server is hosted); desktop not
applicable, because Cadence for Mac renders no MCP view and receives view-made changes
through existing account sync; marketing waits for the overhaul (Ticket 246); future
mobile has no Cadence code, and host mobile apps render the view. Messaging impact:
P-097, P-098, P-099, P-100, P-101.

## 2026-11-25: Alongside follow-ups after the audit (D37)

The owner answered in chat on November 25, 2026, after an independent audit of Tickets
356–364 and a list of known gaps.

- **The guessed Where always shows (Ticket 383).** The Behavior form shows a guessed
  Where whether or not Completion places is on, as D33 requires. Position markers and
  completion counts stay behind Completion places. A guess can be dismissed while the
  setting is off. The owner approved the hosted push of the migration that relaxes the
  dismissal trigger.
- **Calendar events get a coarse place (Ticket 384).** Each busy event carries Home, a
  saved-place key or unknown, computed from its location text for the request only.
  Nothing is stored or sent to a model. Calendar events as pairing hosts stay out of
  scope.
- **An advice card for the alongside question (Ticket 385).** The existing
  `stack-after-a-routine` card does not cover doing two things at once. A new card rests
  on Milkman, Minson and Volpp (2014). It shows no tip until the owner reviews it.
- **Where leaves the estimate hash (Ticket 386).** The model never receives Where, so a
  Where change no longer discards the cached length and guess. Each estimate is asked
  again once.
- **Hosted push approved.** The owner approved pushing `20261126210000` and
  `20261126220000` (each replaces a check constraint; the second inserts one row into
  the private sync contract registry). `20261126220000` waits until the question about
  contract-9 Mac builds and configuration history is settled.
- **On hold.** Widening schedule pairing beyond daily and fixed-weekday schedules.

Platform impact: web Tickets 383–386; desktop inside Tickets 383 and 384; marketing not
applicable; future mobile inherits the resolvers. Messaging impact: P-103.

## 2026-11-28: MCP Apps: more views before submission, and ChatGPT desktop as a required host (D38)

The owner decided in chat on November 28, 2026, after the first host runs of Ticket 378
(`docs/qa/2026-11-28-mcp-apps-claude-chatgpt.md`). This changes two points of D36.

- **Later views move ahead of submission.** D36 deferred every view after "Cadence day"
  until the first view was released. The owner now wants more views, or at least some of
  them, built before Cadence is submitted to the host directories. Ticket 382 no longer
  waits for the first view's release.
- **Discovery first (Ticket 388).** Ticket 382 holds a list of four candidate views, but
  no order, no check against what each host can render and no cut line. Ticket 388
  produces the ranked list, marks which views come before submission, and splits one
  ticket per chosen view. It builds nothing.
- **Polish runs beside discovery (Ticket 389).** The day view gets the fixes the host
  runs found: a saved confirmation for notes, a clear way to edit a saved note, and the
  read-only notice in VS Code.
- **ChatGPT desktop joins the required hosts.** The hosts that must pass acceptance
  before release are now Claude web, ChatGPT web, ChatGPT desktop, Claude Desktop, Claude
  mobile, VS Code Copilot and Gemini Apps Developer Mode (Ticket 378).
- **New order.** (1) Tickets 388 and 389, in parallel. (2) The view tickets split from
  Ticket 388 that are marked "before submission". (3) Ticket 378 acceptance on every
  required host, covering the day view and each new view, ending on a preview deployment.
  (4) Ticket 380 screenshots, taken from the final views. (5) The production flag, on the
  owner's instruction. (6) Directory submissions, on the owner's instruction. Views marked
  "after submission" follow as their own tickets.
- **Unchanged from D36.** The flag stays off in production until the marketing site
  overhaul. Every outward step still needs the owner's instruction. The view rules, the
  data exclusions and "a click is the confirmation" apply to every new view. No new scope
  and no new MCP resource kind is approved here; a view that needs one says so in its
  own ticket.

Platform impact: web in Tickets 388, 389 and the tickets split from 388; desktop not
applicable, because Cadence for Mac renders no MCP view; marketing waits for the
overhaul (Ticket 246), and each new view logs its own listing entry; future mobile has
no Cadence code, and host mobile apps render each view. Messaging impact: none from this
decision; each view ticket logs its own entries.

## 2026-12-10: A rescheduled future Occurrence leaves with its tap-and-undo history (D39)

The owner decided on December 10, 2026, between the two rules the sync chaos simulator
found in conflict (bug B30, `docs/qa/2026-12-09-sync-chaos-simulator.md`). Generation
removed a future Unresolved Occurrence that the new schedule no longer produces unless it
had a Note or a time session; account sync refused to delete any Occurrence with status
history. The owner chose Option B: the scheduler wins.

- **The rule.** When a Behavior is rescheduled, a future, currently Unresolved, scheduled
  Occurrence with no Note and no time session may be deleted together with its earlier
  status history (a mark and its undo). Generation, the Mac and account sync apply the
  same rule, so a device that removes the row no longer gets it written back.
- **Still strictly protected.** Completed and Not Completed Occurrences, past Occurrences,
  Occurrences with a Note or a time session, and opportunity Occurrences with status
  history (`remove_opportunity_occurrence`'s rule) are never deleted this way.
- **Where "future" is judged.** By generation, on the web or the Mac, at the moment it
  reschedules: it removes only rows that are still in the future then. Account sync
  carries that removal to the other store later, sometimes days later, after the row's
  time has passed. So the sync guards (Postgres `apply_account_sync_plan`, the Mac's sync
  apply) and the account merge read no clock: they accept the delete of an Unresolved,
  scheduled Occurrence with no Note and no time session together with all of its status
  events. A clock in those guards refused a delete that was right when it was made, and
  the device then failed every later sync (found by the independent reviews of Tickets
  402 and 403). This is the program's reading of the owner's rule, recorded here so the
  owner can change it.
- **Why.** The Unresolved row records no outcome; its history records only a tap that was
  undone. Keeping it would leave a time the schedule no longer has, and the two rules
  disagreeing kept devices apart without a review.

Platform impact: web through the hosted account sync guard (Ticket 402) and generation,
which already follows the rule; desktop through the account sync merge resolver, a later
ticket, while its local generation already follows the rule; marketing not applicable;
future mobile inherits the shared resolvers. Messaging impact: none, the product shows no
message about it.

## 2026-12-13: Account sync reads only what changed since the device's last sync (D40)

Ticket 410 measured a full account sync round on a one-year account of 17,749 entities at
12.4 s on a desktop-class machine. That round moves an 11.4 MB snapshot each way, and the
merge alone takes 24 s without a JIT. Account sync becomes incremental.

- **Cursor.** Hosted keeps one change sequence per account. Every synced write takes the
  next number once per transaction, at commit and in commit order, whoever writes it: web,
  MCP, import, restore or sync. A device stores the cursor it last agreed with hosted.
- **Delta round.** A device reads the rows changed after its cursor and its own logged
  changes. It merges only those rows and the rows the merge rules need beside them (the
  working set), with the same resolver and unchanged rules. Hosted accepts the result only
  if no other write committed since the read. A delta round must give exactly what a full
  round would give. The simulator checks both against each other.
- **Full round stays.** First link, local BehaviorLog restore, conflict review, an update of
  the device's contract, a cursor older than 90 days, a large catch-up, an edit that
  interrupts a round's local writes, or any detected disagreement runs today's full round.
  Published Macs (contracts 8–13 today) keep the full round unchanged.
- **Contract 15** is additive. It needs the contract-14 floor that is already waiting and
  raises no floor beyond it. A device behind a floor raise sees "Update required to
  synchronize" exactly as before.
- **Retention.** Hosted keeps the ids of deleted rows for 90 days so that devices can learn
  of the delete. Account deletion removes them at once.

Platform impact: web, none visible. Desktop: SQLite schema 35 and the delta round.
Marketing: none. Future iPhone: ordinary rounds fit the no-JIT budget; first link does not
change. Messaging: none.

Status: decided as the direction for Ticket 410 (design `docs/plans/2026-12-10-incremental-delta-sync.md`,
reviewed by three independent adversarial reviews and two completeness checks). Awaiting the
owner, and changeable by the owner before rollout: the 90-day retention, the daily digest
audit, the writer floor of 14 at push time, the rollout order (hosted push first or the Mac
first), and whether rare full rounds on iPhone are acceptable (design §11). Nothing reaches
people until the owner pushes the hosted migrations and releases the Mac build.

## 2026-12-17: Beta launch audience and narrative revision (D41)

The owner decided on December 17, 2026, answering the open questions from the
November 13 launch work and the Ticket 328 report. `docs/NARRATIVE.md` is revised under
Ticket 415.

1. **D41.1: beta audience.** Professionals who already use AI agents are the primary
   beta audience. Time-pressed parents in professional jobs share the copy with one
   example changed; people who train to a plan in Hevy get a small test.
   Self-improvement practitioners wait for the iPhone app. No separate executive
   campaign.
2. **D41.2: protocol followers and self-trackers are targeted** in the beta, which
   reverses the report's recommendation to hold them. Copy supports their own
   remodeling schemes and makes no health, treatment or outcome claim.
3. **D41.3: people in recovery are added** as a beta segment, because many keep a daily
   record of what they did. Copy describes the record only: no treatment, sobriety or
   outcome claim, and no named program or fellowship.
4. **D41.4: open source is kept low.** Whether Cadence stays open source is an open
   question. Public copy does not lead with it or promise it; where a reader needs it,
   the source is stated as public.
5. **D41.5: few disclaimers.** A limit appears only where a claim would mislead without
   it, as one short line beside that claim.
6. **D41.6: claim 3 leads with what the record contains,** then names who can read it.
7. **D41.7: citations and defined measures** are a commitment for marketing copy.
   Re-verifying the sources of the evidence base is its own task.
8. **D41.8: process.** Ten or more interviews (an agent drafts the guide and outreach,
   the owner runs the calls) and research on newsletters, creators, podcasts and press
   are approved. The site rewrite (Ticket 246) and interview preparation run in
   parallel. The official MCP Registry and Glama listings follow right after the site
   rewrite. Android stays out of public copy. Named contact lists live outside this
   public repository and are kept as code with validation.
9. **D41.9: MCP Apps and alongside Behaviors are beta launch features.** Their copy is
   drafted now in `docs/NARRATIVE.md` and goes live with each feature, once its flag is
   on in production.

`docs/NARRATIVE.md` also absorbs the product decisions made after November 13: Chat and
the advisor (D32), which replace "Do not imply an in-app conversation"; routines,
Periods (D35), tracked time (D34) and sign-in (D31) as claims; and alongside Behaviors
(D33) and MCP Apps (D36, D38) as claims held until their flags are on.

Platform impact: web, desktop and future mobile, none (no product change). Marketing:
the narrative revision; the site rewrite follows under Ticket 246. Messaging impact:
P-108.
## 2026-12-19: Service-role functions for Apple notifications and sync tombstone purge (Tickets 404 and 410)

The owner said yes on December 19, 2026 (in chat, answering Ticket 411 handoff report §7 item 10)
to pushing the migrations that grant `execute` to `service_role` on three functions:

- `public.apple_sign_in_forget_subject_tokens` and `public.apple_sign_in_receive_notification`
  in `20261210174800_apple_sign_in_notification_receipts.sql` (Ticket 404), so verified Apple
  `consent-revoked` and `account-delete` notices forget the kept refresh token once.
- `public.purge_account_sync_tombstones(integer)` in `20261213120000_account_sync_change_index.sql`
  (Ticket 410 Part A), so the daily `/api/occurrences/sync` maintenance route purges sync
  tombstones older than 90 days in batches.

The 2026-11-10 standing approval excludes grants to `service_role`, and the merged migration
files cannot carry a dated approval line in their headers (`migrations:check`). This entry
records the explicit owner approval for these three functions only. The push still verifies
RLS and reads back the grants afterwards.

Platform impact: web hosted database only. Desktop, marketing and future mobile: not
applicable. Messaging impact: none.

## 2026-12-19: The agent sits in the centre of the phone top bar, the menu on the left

Owner decision on December 19, 2026. Replaces the phone half of "Larger avatar, natural scroll,
out of the phone top bar" (2026-11-24).

- Under 1024px the top bar holds the menu button on the left and the advisor avatar in the
  centre, as other assistants do. The logo leaves the bar and stays in the drawer.
- The avatar grows from 60px to 72px, stays in view while the page scrolls, and is centred on
  the wave line, which moves into the bar. The speech pill sits below the bar and scrolls.
- On wide screens the wave line is now centred on the horse too.

Platform impact: web implemented; desktop implemented in source (narrow window, shared
`components/layout/MobileTopBar.tsx`), ships in the next Mac release; marketing not applicable;
future mobile should follow this bar. Messaging impact: `P-111`.
## 2026-12-19: Pre-iOS foundation program owner decisions (D42)

On December 19, 2026, after the hosted contract-15 migration push and Cadence for Mac
`0.1.21` release, the owner answered every open product and design question from the
Pre-iOS foundation handoff report (`docs/qa/2026-12-14-pre-ios-foundation-report.md` §7),
`docs/IOS_PLAN.md` (Q3, Q4), and `docs/plans/2026-12-10-incremental-delta-sync.md` (§11,
§12):

1. **Account deletion confirmation and re-authentication (web and native identical, Ticket 404 / Q4).**
   Web Settings and `POST /api/account/delete` use the same confirmation and freshness rules:
   the person always types `DELETE` (even when the account has a normal email address), and
   the newest sign-in must be at most 15 minutes old (`AUTH-01`). On web, a stale sign-in
   signs the browser out locally and redirects to `/login?next=%2Fsettings%23delete-account&error=delete_reauth_required`
   so returning lands straight on the open Delete account drawer.
2. **Sequenzy cleanup during account deletion is best-effort (Ticket 404).**
   Deleting the Sequenzy reminder-email subscriber runs **after** Supabase Auth deletion
   succeeds, matching Google Calendar and Sign in with Apple revocation. A Sequenzy outage or
   non-2xx/404 response logs a privacy-safe warning (`account_deletion_email_subscriber_failed`,
   outcome `"failed"`) and never blocks a person from deleting their Cadence account.
3. **Sign in with Apple server notifications (`consent-revoked`, `account-delete`, Ticket 404 / Q4).**
   Confirmed: Cadence forgets the kept Apple refresh token only and leaves the Cadence account
   and its other sign-in methods untouched.
4. **Mac Google Calendar "Add Google" parity for Apple/email-only accounts (Ticket 417).**
   The owner directed Mac parity with web: Apple-only and email-only accounts can add Google
   as a sign-in method from Mac Calendar settings instead of being sent to the web. Tracked
   and built in Ticket 417 without breaking already-published `0.1.21` Macs.
5. **Sync merge rule for regenerated Occurrences (Ticket 412 / B8 / D39).**
   Confirmed: an Occurrence's non-empty Note or time session wins over a schedule edit, while
   an Unresolved scheduled Occurrence with no Note and no time session is deleted together
   with its status events (clock-free sync guards).
6. **Delta sync operational parameters (Ticket 410 design §11 & §12).**
   Confirmed: 90-day sync tombstone retention (`SYNC-01`, purged on account deletion); 24-hour
   hosted digest audit (`SYNC-07`); writer floor 14 (already pushed and verified in `0.1.21`
   rollout); rare full rounds on iPhone (first link, fallbacks, conflict review) accepted for
   v1.0 without a separate streaming first-link redesign; design §8.5 `year-2x-behaviors`
   growth target confirmed as a per-change target (met by Part E); and the ~1.1 MB 35-day
   catch-up page size accepted without adding a byte-level page cap.
7. **In-app wording for deleted linked Mac and timer conflicts (Tickets 406 & 408).**
   Confirmed Ticket 406's two Mac texts (`P-107`: `"Your Cadence account was deleted. This
   Mac stopped syncing and keeps all its data."` and `"Account deleted"`). Deferred Ticket
   408's timer-conflict copy until the UI actually surfaces that error.
8. **iPhone Periods on Siri, Shortcuts and Spotlight (`docs/IOS_PLAN.md` Q3).**
   Selected **Option 1**: v1.0 adds two Siri/Shortcuts intents (*"Start a period in Cadence"*
   and *"End {label} today in Cadence"*), no remove intent (matching MCP), and Spotlight
   never indexes Period labels.
9. **Universal Links and APNs configuration (Ticket 409).**
   Confirmed: `/login/confirm` opens in the iPhone app via `apple-app-site-association` when
   the iOS track activates, and `APPLE_APNS_ENVIRONMENT` stays explicitly required (no
   silent fallback to sandbox or production).
10. **Shared runtime and SQLite storage boundaries (Tickets 407, 408, 414).**
    Confirmed: skip a hosted web Occurrence command ledger for now (web remains online-only);
    keep the 256 MiB sync journal size cap; and keep SQLite migrations under
    `apps/desktop/src-tauri/migrations/` as the single source of truth until iOS activation
    needs a move.

Platform impact: web implements item 1 and item 2 immediately in Ticket 416; desktop
implements item 4 in Ticket 417 (and already ships items 5–7 in `0.1.21`); marketing is
not applicable (user-guide follow-ups logged in `P-107` and `P-109`); future mobile records
items 1–3, 5–6, 8–10 in `docs/IOS_PLAN.md` and `docs/ios-plan/*.md`. Messaging impact:
`P-107` confirmed; `P-109` logged for web account deletion parity.

## 2026-12-19 — Data portability belongs in Settings (D43)

Ticket 418 supersedes the dedicated navigation destination, including the
future iOS tab in the earlier port decision. Chat and MCP support analysis.
Retire the prepared prompts and Markdown summary. Keep file access independent
of AI and account linking. Web and Mac share Export data, Import data and
Restore data in Account and data. Preserve four structured formats and keep
destructive restore separate from import. Old web links redirect to Settings.

## 2026-12-21: MCP Apps view cut line (#1–4), Cadence visual grammar and mobile host parity (D44)

The owner decided in chat on December 21, 2026, completing Ticket 388 (`docs/qa/2026-12-21-mcp-apps-view-discovery.md`).

- **Before-submission cut line (#1–4).** Four views are approved to build before directory submissions, each split into its own ticket: (1) Needs decision triage (Ticket 434), (2) Behavior preview and create/edit confirm (Ticket 435), (3) Weekly/range adherence review (Ticket 436), and (4) Day view v2 controls—day-note editing, Move/Undo, and Opportunity add/remove (Ticket 437). Candidates #5–9 (Periods manager, Behavior library, Behavior detail, Week timeline, Opportunity picker) remain in Ticket 382 as "after submission"; #10 (Search & history) is "not planned" (keep as native chat text).
- **Per-view creation enabled.** Creation from an MCP Apps view is decided per view; Ticket 435 enables creating and editing Behaviors through `create_behavior` and `update_behavior` (`cadence.behaviors.write`) after inline preview and confirmation.
- **Cadence visual grammar inside host-aware cards.** MCP views remain host-aware for light/dark theme, outer background and safe-area insets, while using Cadence's own visual grammar inside: `0px` square corners, Ash Line hairlines, Cold Surface inline note blocks, no-bold (`400`) typography, tabular numerals, underlined secondary actions, and Monolith Blue (`#3572b3`) / Rust Signal semantic colors (with dark-mode contrast pairs) instead of host inverse-fill overrides. Applied to the Day view in Ticket 389 and inherited by Tickets 434–437. Inlining a Latin-subset `IBM Plex Sans` weight-400 `.woff2` (~24–30 KB base64, well under the 1 MB cap) is evaluated and gated on verifying host `font-src data:` behavior during Ticket 378.
- **Mobile host parity in acceptance.** **ChatGPT Mobile** and **Gemini Mobile** join Ticket 378's required host acceptance matrix alongside Claude web/Desktop/mobile, ChatGPT web/desktop, VS Code Copilot and Gemini web Developer Mode.

Platform impact: web in Ticket 388 (bench mocks and docs), Ticket 389 (Day view styling alignment), Tickets 434–437 (new views) and Ticket 378 (acceptance); desktop not applicable; marketing deferred to Ticket 380 / Ticket 246; future mobile has no Cadence code (host mobile apps render each view). Messaging impact: none from this decision; Tickets 434–437 state their own.

## 2026-12-25: Advisor tracked-vs-intended duration scope (D45)

The owner confirmed the three open decisions for Ticket 387 on December 25, 2026:

1. **Daily Brief length mention:** Leave tracked-vs-intended length comparisons to coach tips for now; do not add `intendedSeconds` to the Daily Brief model input yet (no new Daily Brief recipe candidate and no `docs/MESSAGING_CHANGES.md` entry).
2. **Shorter-than-intended Behaviors:** Stay silent when a Behavior takes less time than intended. Do not add a `shorter` advice card; `set-the-length-it-takes` remains `longer`-only.
3. **Window alignment:** Align the coach `session_length` signal (`packages/core/src/resolvers/coach-signals-v2.resolver.ts`) with the Timeline's 10 most recent tracked completions and floor of 3 (LEN-01–LEN-04), reading Completed Occurrences before today within the 56-day coach visit history (`lib/services/coach-signals-job.service.ts`) and keeping TIP-03's 0.8 and 1.2 ratios so the coach tip and the Timeline row never disagree.

Platform impact: web (`packages/core/src/resolvers/coach-signals-v2.resolver.ts`, `lib/services/coach-signals-job.service.ts`, `docs/RULES_REGISTER.md`); desktop receives the same hosted coach tips with no Mac change; marketing not applicable; future mobile inherits `@cadence/core`. Messaging impact: none (no model input or user-facing wording change).

## 2026-12-27: Evidence for schedule pairings (D46)

Ticket 439.

Supersedes D33 for recurring schedule proposals. Completing two items on the same day
says nothing about the time they belong together. Require accepted Daily Brief pairings
of the same items in the same roles at the proposed local time on four distinct dates
in the last 28 days including today. Recheck on display and before applying. Expire
unsupported pending proposals without changing a schedule. Today's moves are unchanged.

## 2026-12-28: Advisor evidence (D47)

Ticket 442. The approved rules in `docs/plans/2026-12-27-advisor-evidence.md`
supersede D33's same-day trigger, narrow D46 to supported weekdays, and replace
PROP-01/09 and SIG-15. An accepted proposal still requires the person's answer.
