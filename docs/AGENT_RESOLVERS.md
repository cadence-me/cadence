# Agent Resolver Registry

This project uses resolver-first development. Every future agent should identify the owning resolver before touching UI, API routes, cron/process routes, or provider integrations.

Run this drift check before considering resolver-affecting work complete:

```bash
npm run resolvers:check
```

## Registry

Tracking implementations live in `packages/core/src/resolvers`. Existing
`lib/resolvers` modules re-export those implementations without changing web
APIs. Public Trust evidence stays in the web runtime. The checker inspects
actual core implementations and verifies each compatibility export.

Core tracking types contain no generated Supabase types. Web row types remain
in `lib/types/database.ts`; FormData action aliases remain in the web Behavior
and Timeline type wrappers. `@cadence/core/types/json` provides the recursive
JSON contract. Relative package imports keep core independent of web aliases.

`npm run core:check` parses imports, exports, dynamic imports, and global access
with the TypeScript AST. It also typechecks every core source with ES libraries
and no DOM or Node ambient types. Runtime dependencies are limited to Temporal
and `ohash/crypto`. Core callers inject clocks and persistence operations.

Ticket 120 adds the pure synchronization planner at
`packages/core/src/resolvers/account-sync.resolver.ts`, paired with
`tests/account-sync.resolver.test.ts`. The planner may
consume typed local, hosted, and common-baseline snapshots, explicit limits and
fingerprints, and prior same-date day-note merges confirmed by a hosted receipt.
It emits typed writes, conflicts, and the day-note merges the service must
checkpoint before applying hosted writes. It must
not import or call Supabase, SQLite, Tauri, Keychain, network, filesystem,
browser, environment, UI, or clock APIs. Services own snapshot reads,
idempotency, retries, atomic adapter calls, and baseline advancement. Ticket 116
added the governance contract before the implementation existed. The first-link
service may explicitly identify the untouched-profile hosted-hydration path.
Only that path may preserve an existing same-status hosted status-event branch;
the planner rejects divergent or later branches.

Shared Behavior writes live in `packages/core/src/services/behavior.service.ts`.
`BehaviorDataStore` commits the complete graph, definition/configuration history,
current configuration pointer, and stale marker atomically. Web and desktop
adapters preserve raw definition, graph, and update-time preconditions. Desktop
also checks the native graph revision. Normalized definition predecessors remain
separate from the raw stored predecessor, matching the web RPC contract.

`services/behavior-values` and `services/schedule` contain the existing portable
form-value and display helpers. FormData parsing and action state adapters stay
in the web runtime. `services/behavior-views` and `services/analytics` assemble
the shared Behavior list and selected-day review data. They retain the existing
analytics resolver for date ranges, statuses, adherence, and time summaries.
Desktop reads repair occurrence coverage before assembling these views.

`services/export-assembly` preserves export row normalization and configuration
history guards. `services/export-download` returns text or bytes through an
injected archive adapter. Prompt constants live at `@cadence/core/export-prompts`;
clipboard access remains in the web/runtime adapter. Native reminder exports
use an optional Cadence raw-file extension, with OS state separated from user
receipt and notification text omitted. Web output without native rows remains
unchanged. ZIP adapters share `lib/services/zip-format.ts` bounds and CRC checks.

`services/behaviorlog-existing` assembles the shared current-record snapshot.
`services/behaviorlog-restore-plan` owns the production restore payload builder;
web and desktop call this same implementation. `services/configuration-payload`
owns its web JSON projection. `services/behaviorlog-write-plan` materializes the
reviewed restore actions into full local rows, using existing definition and
configuration resolvers. `services/behaviorlog-import-plan` projects accepted
merge actions into full local rows. It mirrors the production August 27 SQL
import and portability wrapper; the web still executes that SQL planner. This
remaining duplicate projection requires common SQL/SQLite fixtures before
claiming import parity. Matching and conflict decisions remain in the existing
import resolver. Tests-only legacy write loops are not desktop dependencies.

Desktop preview/apply adapters bind archive bytes, local data and preview
fingerprints to the native preview ledger. Native apply accepts no replacement
row payload. Import mode selection binds a previously unbound preview once;
retries use the stored plan. Restore requires backup, typed confirmation and
sensitivity acknowledgements. Imported interventions remain passive history.
The normal post-commit repair is separate from import apply; imported delivery
history never creates an operational reminder or provider call.

`@cadence/core/hash` preserves SHA-256 UTF-8 hexadecimal output, including lone
surrogate replacement. The browser dependency branch is bundled and checked
against Node with 139 vectors. Existing export/import/restore fixtures remain
unchanged. The canonical BehaviorLog schema lives only at
`packages/core/src/behaviorlog.schema.json`.

| Domain | Owner resolver | Allowed callers | Forbidden bypasses | Source docs | Required test | Drift check |
|---|---|---|---|---|---|---|
| Time helper and effective time | `packages/core/src/resolvers/time.resolver.ts` | Every service, resolver and UI adapter that needs "now", today's local date, local day bounds or an Occurrence's effective time; `lib/services/clock.ts` supplies the web runtime clock; resolver tests | Reading `scheduled_for` directly for when an Occurrence happens, `new Date()` or `Temporal.Now` outside the runtime clock adapters, adding 24 hours to find the next local midnight, server timezone as a person's timezone | `docs/DATETIME_STRATEGY.md` | `tests/time.resolver.test.ts`, `tests/scheduled-for-drift.test.ts` | Core receives a `CadenceClock`; only runtime adapters read the system clock. `effectiveStartAt` returns the latest applied per-day move, otherwise the planned time. The drift test fails when a file mentions `scheduled_for` more often than `tests/fixtures/governance/scheduled-for-allowlist.json` allows. |
| Per-day moves | `packages/core/src/resolvers/move.resolver.ts` | `lib/services/occurrence-move.service.ts` (the only caller of `move_occurrence_for_day` / `revert_occurrence_move`), the MCP move tools, the web move actions, advisor agents; resolver tests | Writing `occurrence_moves` or `effective_start_at` outside the database move functions, checking a free slot against planned instead of effective times, guessing a moved item's length without `resolveMoveDuration`, inventing refusal text | `docs/DATETIME_STRATEGY.md` | `tests/move.resolver.test.ts`, `tests/sql/advisor-2a-occurrence-move-functions.sql` | The database enforces status, revision, today, range and same-day rules for every caller; this resolver adds durations, the free-slot check, conflicts after schedule edits, and up to three alternatives. |
| Day load | `packages/core/src/resolvers/day-load.resolver.ts` | `lib/services/day-load.service.ts` (the coach's early-morning visit stores one row per day in `cadence_advisor_private.day_loads`); resolver tests | Counting a model's length estimate or the 30-minute default, counting all-day, cancelled or declined events, storing titles, double-counting overlapping events | `docs/DATETIME_STRATEGY.md` | `tests/day-load.resolver.test.ts` | Real lengths only: calendar events' own start and end clipped to the local day, and a Behavior's set length or logged completion average. Items with neither are counted in `items_no_length`. |
| Daily calendar busy-load rollup | `packages/core/src/resolvers/calendar-load.resolver.ts` (re-exported by `lib/resolvers/calendar-load.resolver.ts`) | `lib/services/daily-calendar-load.service.ts` (write-through from Google, Outlook, and iCloud calendar reads into `public.daily_calendar_load`); resolver tests | Persisting raw calendar events, titles, descriptions, locations, or attendees; counting cancelled, declined, or free events; double-counting overlapping timed events; overwriting rollups from incomplete snapshots | `docs/DATETIME_STRATEGY.md`, `docs/DECISIONS.md` (2026-11-24) | `tests/calendar-load.resolver.test.ts` | Emits one entry per local date in the requested inclusive range (including zero-load days), unioning overlapping timed busy spans (`0..1440`) and tracking `eventCount`, `earliestStartMinute`, `latestEndMinute`, and `hasAllDayBusy` without reading any event text. |
| Chat 7-day travel horizon and etag-free event revision matching | `packages/core/src/resolvers/travel-horizon.resolver.ts` (re-exported by `lib/resolvers/travel-horizon.resolver.ts`) | Advisor Chat travel-organizing tools, `withSuppliedConclusions` revision matching across Google MCP, Outlook, and iCloud; resolver tests | Sending raw route durations, distances, leave-by times, coordinates, or raw addresses to any LLM (`L-001`); matching supplied travel conclusions only on `etag` | `docs/LEGAL.md`, `docs/plans/2026-11-25-google-workspace-mcp-migration.md` | `tests/travel-horizon.resolver.test.ts` | Strictly separates `modelSummary` (deterministic fit/conflict conclusions, heavy-travel flags, coarse daypart free-window buckets, and cross-day shift candidates) from `uiCards` (exact leave-by times and route durations rendered inline by Cadence). `buildTravelEventRevisionFingerprint` and `matchTravelConclusionsToEvents` match on normalized source/calendar/event identity, start/end instants, location digest, status, and availability without requiring `etag`. |
| First-party longitudinal behavioral patterns | `packages/core/src/resolvers/longitudinal-patterns.resolver.ts` (re-exported by `lib/resolvers/longitudinal-patterns.resolver.ts`) | Advisor Chat longitudinal tools and opted-in weekly/monthly longitudinal review service; resolver tests | Mixing raw calendar event text into persisted longitudinal outputs; storing >30-day Google Calendar load aggregates as non-ephemeral; reading system clock or database inside resolver | `docs/plans/2026-11-25-google-workspace-mcp-migration.md` | `tests/longitudinal-patterns.resolver.test.ts` | Separates Layer 2 (`cadence_first_party` proposal outcomes, post-travel-shift completion lift, tracked duration medians/IQR, location affinity, and confirmed remodel suggestions) from optional Layer 1 (`rolling_calendar_mcp` <=30d or `ephemeral_calendar_mcp` >30d numeric load summary). |
| Behavior end and pause | `packages/core/src/resolvers/behavior-run.resolver.ts` | `packages/core/src/services/behavior.service.ts` (run actions, end and pause validation), `occurrence.resolver.ts` (generation and cleanup), `settings.service.ts` (timezone change), reminders, MCP read serialization, Timeline notices; resolver tests | Storing an end or pause as an instant, writing a run state, archiving a Behavior because its end passed, comparing a moved row by its planned time, deleting marked, noted or timed rows, inventing notice text | `docs/RECURRENCE_RULES.md` ("Behavior end and pause") | `tests/behavior-run.resolver.test.ts`, `tests/occurrence.resolver.test.ts`, `tests/sql/behavior-end-and-pause-smoke.sql` | The run state is derived from local fields and an injected now. The database repeats the stop rule in `cadence_private.behavior_stops_occurrence` and refuses inserts of stopped rows. |
| Brief moves free-slot rule | `packages/core/src/resolvers/brief-move.resolver.ts` | `lib/services/brief-moves.service.ts` (brief lines, Yes, Accept all, Other time, Re-plan), the Daily Brief planner, the Timeline's "Move for today" free times; resolver tests | Deciding whether a time is free anywhere else, offering a time the Yes check would refuse, giving an item no length, padding travel spans that already carry margins | `docs/DATETIME_STRATEGY.md` | `tests/brief-move.resolver.test.ts`, `tests/sql/advisor-3a1-brief-move-answers.sql` | Lengths come from the Behavior, the logged average, the cached estimate, then 30 minutes; 10-minute gaps around items and calendar events; an "alongside" item blocks only what `alongsideMayOverlap` refuses while `CADENCE_ALONGSIDE` is on (items then carry `where`), and nothing while it is off (Ticket 357). |
| Alongside effective value | `packages/core/src/resolvers/alongside.resolver.ts` (re-exported by `lib/resolvers/alongside.resolver.ts`) | `lib/services/brief-move-day.service.ts` (each day item's `alongside` and `alongsideSource`), `lib/services/brief-moves.service.ts` (which Behaviors the estimate step asks about alongside), `brief-move.resolver.ts` (routine blocks); `alongsideMayOverlap` in `brief-move.resolver.ts` and `lib/services/daily-brief-consumer.ts` (Ticket 357); later readers in Tickets 358–364; resolver tests | Reading `behaviors.alongside` or `behavior_advisor_estimates.alongside` alone as the effective value, letting a guess outrank the person's answer, asking the model about alongside for a Behavior the person answered, deciding a routine block's value elsewhere | `docs/DECISIONS.md` (2026-11-25, D33), `docs/DATA_MODEL.md` ("Alongside setting") | `tests/alongside.resolver.test.ts` | `resolveAlongside({ setting, guess })` returns `{ value, source }`: the person's answer (`person`), else the cached guess (`guess`), else false (`default`). `alongsideGuessWanted(setting)` is true only while unanswered. `resolveRoutineBlockAlongside` is alongside only when every step is. The caller passes `setting: null` while `CADENCE_ALONGSIDE` is off. `alongsideMayOverlap(alongsideItem, other)` (Ticket 357): never travel; yes when either place is unknown or Anywhere or both are the same place; no for Home against a place away from home or two different place keys. Ticket 358: `alongsideFormView` gives the form's answer and a guess only while unanswered; `alongsideRowView` gives the Timeline label source and effective Where only for alongside values; `lib/services/alongside-view.service.ts` reads both, and `timeline-context.resolver.ts` skips Calendar overlaps the rule allows. Ticket 384: `planningPlaceCatalog` keys Home's text and the saved places' texts; `calendarEventPlace(locationText, catalog)` gives a calendar event Home, a saved place's key or null (unknown) by `travelPlaceKey`; `parseCalendarEventPlace` reads one from a request strictly; `briefMoveBlocksForSubject` and the Timeline cue pass it to `alongsideMayOverlap`. The label lives for one request and never reaches a model, a log or storage (`tests/calendar-event-place.boundary.test.ts`). Ticket 360: `alongsideQuestionOpen(behavior, guess)` is the one rule for when any surface may ask (not answered, guess yes); `alongsideFormView` carries it as `questionOpen`, `readAlongsideBehaviorFacts` and `readBehaviorPlanningFacts` as `questionOpen`, and `pickBriefAlongsideQuestion` picks the brief's one question (earliest open item today). |
| Effective Where | `packages/core/src/resolvers/effective-where.resolver.ts` (re-exported by `lib/resolvers/effective-where.resolver.ts`) | `lib/services/brief-move-day.service.ts` (each day item's `where`, and `readBehaviorPlanningFacts` for the day context, Chat and the coach, Ticket 359; only while `CADENCE_ALONGSIDE` is on); later planning readers in Tickets 358 and 360–363; resolver tests | Reading it in travel, departure, route or leave-reminder code; sending a place key, place label or coordinate to a model; storing anything but `home`, `anywhere`, `elsewhere` or `unknown` in `where_guess`; letting a guess or evidence outrank the person's Where | `docs/DECISIONS.md` (2026-11-25, D33), `docs/DATA_MODEL.md` ("Effective Where") | `tests/effective-where.resolver.test.ts`, `tests/effective-where.boundary.test.ts` | `resolveEffectiveWhere({ whereKind, locationText, labels, guess, localDate })` returns `{ kind, placeKey?, source }`: the person's Where (`person`), else a label holding at least 80% of at least 6 labels in the 60 days ending on `localDate` (`evidence`), else a `home`, `anywhere` or `elsewhere` guess (`guess`), else `unknown` (`none`). |
| Alongside pairing | `packages/core/src/resolvers/alongside-pairing.resolver.ts` (re-exported by `lib/resolvers/alongside-pairing.resolver.ts`) | `lib/services/brief-moves.service.ts` (the Daily Brief's pairing lines, their Re-check and Re-plan, only while `CADENCE_ALONGSIDE` is on), `lib/services/alongside-pairing.service.ts` (Chat's `plan_alongside_pairings` tool); resolver tests | Choosing a host or a pairing time anywhere else, pairing with a calendar event, a host whose place or the guest's is unknown, a step that follows its routine's time on its own, proposing a pairing that does not help, storing a link between guest and host that later moves follow | `docs/DECISIONS.md` (2026-11-25, D33, "Pairing for today"), `docs/DATETIME_STRATEGY.md` ("Brief moves", "Pairing") | `tests/alongside-pairing.resolver.test.ts` | Ticket 361. `planAlongsidePairings(input)` returns at most one pairing per guest and per host: guest an Unresolved exact alongside item today with a known or guessed Where; host an Unresolved exact item today that is not alongside, at least as long, starting from now, with a compatible known or guessed Where (`alongsideMayOverlap`). A done_together partner first, then the nearest host. It helps only when the guest's hour holds `COACH_SIGNAL_V2_THRESHOLDS.crowdedHour.minItemsPerDay` items or a `crowded_hour` signal names it, the guest overlaps travel or an item elsewhere, or a done_together partner is a host today. The target (the host's start) passes `checkBriefMoveSlot` on the guest's blocks, as Yes does. `planBriefPairingLines` turns them into brief lines with reason code `alongside_pairing` after the move lines, under `BRIEF_MOVE_MAX_LINES`. |
| Alongside schedule pairing | `packages/core/src/resolvers/alongside-schedule-pairing.resolver.ts` (re-exported by `lib/resolvers/alongside-schedule-pairing.resolver.ts`) | `lib/services/behavior-change-proposals.service.ts` (`proposeSchedulePairingsForVisit` on the coach's nightly tip run, only while `CADENCE_ALONGSIDE` is on; the host check when a pairing proposal is shown and before a Yes applies it); offline coach pairing eval; resolver tests | Proposing a lasting pairing anywhere else, without done_together or four Yes days, for a step that follows its routine's schedule, an Opportunity Behavior without a schedule or a guest marked "Don't suggest moving this", at an unknown or different place, on every N days, every N weeks or monthly schedules, or applying it without the person's answer | `docs/DECISIONS.md` (2026-11-25, D33, "Pairing the schedule"), `docs/DATETIME_STRATEGY.md` ("Pairing the schedule") | `tests/alongside-schedule-pairing.resolver.test.ts` | Ticket 362. `planSchedulePairings(input)` decides every pair a done_together signal or a Yes answer names, at most one plan per guest. Evidence: the signal names the pair, or Yes to the same pairing line on `SCHEDULE_PAIRING_RULES.minYesDays` (4) local dates in the last `windowDays` (28). Guest alongside, host not; both Wheres known or guessed and compatible (`alongsideMayOverlap`). Both schedules daily or weekly every week; on each shared weekday one set time each, the same on every shared day; the guest's time moves to the host's on those weekdays only. `evaluateBehaviorChangeCandidate` then applies the cooldown, split and collision rules. `schedulePairingHostHolds` re-checks the host. |
| Daily Brief opportunity lines | `packages/core/src/resolvers/brief-opportunity.resolver.ts` (re-exported by `lib/resolvers/brief-opportunity.resolver.ts`) | `lib/services/brief-opportunities.service.ts` (brief lines, Yes, Other time, Re-plan, Re-check); resolver tests | Offering an "Add for today" time outside the one free-slot rule, a line on a stale calendar, more than two opportunity lines or more than eight brief lines in total, a line for a Behavior declined today or switched to "Don't suggest adding this" | `docs/DATETIME_STRATEGY.md` | `tests/brief-opportunity.resolver.test.ts` | Reuses `briefMoveItemBlocks`, `checkBriefMoveSlot` and `briefMoveFreeStarts`; planned move lines block their new times. Behaviors not on Today come first, never or longest-ago Completed first; "anywhere" and "home" before "place"; a home item is not offered between the first and last travel span; a place item says travel not checked. |
| Behaviors of Opportunity | `packages/core/src/resolvers/opportunity.resolver.ts` (re-exported by `lib/resolvers/opportunity.resolver.ts`) | `packages/core/src/resolvers/timeline.resolver.ts` (`canRemove`), web and Mac add/remove services, the Daily Brief and MCP add paths; resolver tests | Components deciding pool membership or Remove eligibility, a Remove offered for a noted, timed, marked or matched row, a default time that ignores the free-slot rule, generation plans that name an `origin = 'opportunity'` row | `docs/RECURRENCE_RULES.md`, `docs/DATA_MODEL.md` | `tests/opportunity.resolver.test.ts` | The pool is active, running and `is_opportunity` Behaviors. Remove needs opportunity origin, Unresolved, no note, no time session, known-empty status history and no active source match, as `remove_opportunity_occurrence` does. The default time is `now` rounded up to 5 minutes, or the nearest free start under `briefMoveFreeStarts`. Occurrence generation skips opportunity rows; analytics keeps adherence scheduled-only and counts added completions apart. |
| Recurrence expansion | `packages/core/src/resolvers/recurrence.resolver.ts` | `lib/services/occurrence.service.ts`, resolver tests | React components, API routes, Supabase repositories, provider adapters, direct `Date` arithmetic | `docs/RECURRENCE_RULES.md`, `docs/DATETIME_STRATEGY.md` | `tests/recurrence.resolver.test.ts` | Resolver must not import React, Next, Supabase, browser globals, provider clients, or env vars. |
| Occurrence generation and repair planning | `packages/core/src/resolvers/occurrence.resolver.ts` | `lib/services/occurrence.service.ts`, resolver tests | Database inserts inside resolver, UI deciding future occurrence or repair windows, API routes deduplicating occurrences, UI expanding or repairing behavior schedules or time entries | `docs/DATA_MODEL.md`, `docs/RECURRENCE_RULES.md` | `tests/occurrence.resolver.test.ts` | Generated occurrence and explicit repair plans must be pure; repository owns persistence and unique constraints. Schedule normalization returns `valid`, single-parent `repairable`, or typed `invalid` results. Active empty or ambiguous persisted graphs cannot be filtered into a successful no-op or fresh horizon. Multiple valid schedules expand through their own recurrence and time entries; duplicate candidates with the same behavior, local date, start time, and end-time/range identity merge before persistence. The Ticket 060 migration may mirror recurrence rules only for its one-time idempotent repair and must retain parity fixtures. |
| Behavior definition history planning | `packages/core/src/resolvers/behavior-definition.resolver.ts` | `packages/core/src/services/behavior.service.ts`, web/desktop Behavior adapters, resolver tests | UI or repositories comparing title/description revisions, schedule/reminder/category/archive/timezone edits creating definition events, database writes inside the resolver | `docs/DATA_MODEL.md`, `docs/PRODUCT_SPEC.md`, `docs/EXPORT_FORMATS.md` | `tests/behavior-definition.resolver.test.ts` | Initial events always mark title changed and mark description changed only when it is non-null; edits compare trimmed title/description values, append only for changed definition fields, and retain full previous/next text in the plan. Source is `manual`, `import`, or `system`; user-entered reasons remain schema-only in this ticket. |
| Behavior configuration history planning | `packages/core/src/resolvers/behavior-configuration.resolver.ts` | `packages/core/src/services/behavior.service.ts`, desktop graph normalization, `lib/services/settings.service.ts`, `lib/services/behaviorlog-import-write.service.ts`, `lib/services/behaviorlog-restore.service.ts`, resolver tests | UI or repositories comparing configuration snapshots, client-supplied prior state being trusted, schedule IDs defining semantic equality, database access or clock reads inside the resolver | `docs/DATA_MODEL.md`, `docs/RECURRENCE_RULES.md`, `docs/DATETIME_STRATEGY.md` | `tests/behavior-configuration.resolver.test.ts` | Baselines contain every field in the existing configuration-history vocabulary; optional default duration and end date remain current Behavior metadata, with live end-date guards in atomic occurrence writers. Revisions compare normalized category, complete ID-free schedule graph, reminder settings, active state, and timezone. Stable JSON keys, weekday order, local-time shape, and schedule sort order define equality. Stored timezone aliases are preserved. Callers inject recorded/effective instants; no-op changes return null. SQL re-derives locked prior and committed next snapshots before inserting append-only events. |
| Desktop account synchronization planning | `packages/core/src/resolvers/account-sync.resolver.ts` | `apps/desktop/src/sync-engine.ts`, account-sync services, resolver tests | Network, Supabase, SQLite, Tauri, Keychain, filesystem, environment, UI, or clock access; adapters choosing winners; applying a nonconflicting subset while any conflict remains | `docs/DESKTOP_BUILD.md`, `docs/DESKTOP_DATA_MODEL.md`, `docs/TICKETS.md` | `tests/account-sync.resolver.test.ts` | The planner consumes normalized local, hosted, and saved common-baseline entities. It synchronizes only Ticket 116 fields, preserves domain revisions, removes ownership identity, bounds every collection to 100,000 rows and the complete snapshot to 64 MiB, emits deterministic preconditioned writes, and fails closed with zero writes when any conflict remains. The explicit untouched-profile first hydration may preserve hosted same-status status-event branches; divergent or later branches still fail. |
| Sub-behaviors (depth 1) | `packages/core/src/resolvers/sub-behavior.resolver.ts` | Behavior services (group, ungroup, reorder, schedule mirroring, parent slot marking), `packages/core/src/resolvers/occurrence.resolver.ts` callers, `timeline.resolver.ts`, `analytics.resolver.ts`, `reminder.resolver.ts`, import/restore/sync validation, resolver tests | Components, routes, MCP handlers or repositories checking depth, deciding parent rollup status, copying parent schedules, or storing a `partial` status | `docs/RECURRENCE_RULES.md`, `docs/DATA_MODEL.md`, `docs/UI_SPEC.md` | `tests/sub-behavior.resolver.test.ts` | One level only: no self-parenting, no grandchildren, a parent with sub-behaviors can't become one. A parent with live, active sub-behaviors generates no new Occurrences (`hasActiveSubBehaviors` on occurrence generation); its past rows stay. Parent slot status (`completed`, `not_completed`, `unresolved`, `partial`, with `2/3` progress) is derived and never stored. Inheriting sub-behaviors store a mirror of the parent's schedule on their own rows. Adherence counts leaf Occurrences once (`selectLeafOccurrences`). Inheriting sub-behaviors share one routine reminder per slot with the parent's settings. |
| Timeline grouping | `packages/core/src/resolvers/timeline.resolver.ts` | `lib/services/timeline.service.ts`, Timeline UI via service output, resolver tests | Components deriving Needs decision, components filtering prior unresolved or same-day retained decided items, components calculating multi-time grouped completion labels, stored `needs_decision` or partial status | `docs/UI_SPEC.md`, `docs/USER_FLOWS.md`, `docs/DATETIME_STRATEGY.md` | `tests/timeline.resolver.test.ts` | UI must receive grouped data or call a service; no `/dashboard` model. Multi-time behavior groups keep row-specific statuses and do not show progress labels. Same-day Needs decision retention is derived from `status_marked_at` and local midnight, without a stored flag. |
| Optimistic Timeline status projection | `packages/core/src/resolvers/timeline-optimistic-status.resolver.ts` | Timeline client service and UI state adapter, resolver tests | Components duplicating status projection or changing committed history | `docs/UI_SPEC.md` | `tests/timeline-optimistic-status.test.ts` | The resolver projects pending UI state without persistence; confirmed service output remains authoritative. |
| Occurrence time tracking | `packages/core/src/resolvers/time-tracking.resolver.ts` | `lib/services/time-tracking.service.ts`, `packages/core/src/services/occurrence.service.ts`, `packages/core/src/resolvers/timeline.resolver.ts`, Timeline display formatting, resolver tests | Components deciding start/stop/reset eligibility, services doing instant arithmetic, repositories calculating durations, status/reminder mutation from time controls | `docs/PRODUCT_SPEC.md`, `docs/DATA_MODEL.md`, `docs/UI_SPEC.md`, `docs/USER_FLOWS.md`, `docs/DATETIME_STRATEGY.md` | `tests/time-tracking.resolver.test.ts` | Temporal instants and explicit `now` own current-day and visible Needs decision start eligibility, start, stop, completion-triggered auto-stop planning (`resolveStopTimeTrackingOnStatusTransition`, Ticket 351), stopped-session totals, formatting, and reset planning. The Timeline resolver may call the eligibility helper. The service owns authentication, owner-scoped persistence, and idempotent race recovery. UI may call only the formatting helper for its display-only once-per-second counter. |
| Status transitions | `packages/core/src/resolvers/status.resolver.ts` | `lib/services/occurrence.service.ts`, resolver tests | Buttons mutating status rules directly, automatic missed state, repositories deciding status semantics | `docs/USER_FLOWS.md`, `docs/DATA_MODEL.md`, `docs/DECISIONS.md` | `tests/status.resolver.test.ts` | Stored status remains `unresolved`, `completed`, or `not_completed`; Needs decision remains derived; status-event semantics are planned by the resolver and persisted by the service. |
| Reminder delivery planning | `packages/core/src/resolvers/reminder.resolver.ts` | `lib/services/reminder.service.ts`, resolver tests | Sending email/push in resolver, provider SDK imports, API routes calculating delivery offsets | `docs/NOTIFICATION_SPEC.md`, `docs/SEQUENZY_WORKFLOW.md` | `tests/reminder.resolver.test.ts` | Resolver returns delivery records only; services send and record results idempotently. |
| Native reminder selection and verified coverage | `packages/core/src/resolvers/native-reminder.resolver.ts` | Desktop reminder services and native boundary bench adapters, resolver tests | UI choosing capacity or claiming coverage from requested IDs, OS calls or clock reads inside resolver | `docs/DESKTOP_BUILD.md` | `tests/native-reminder.resolver.test.ts` | Inject `now`, target horizon, and non-negative integer capacity. Compare actual pending ID, instant, title, and body against every eligible request. Unknown readback is always unverified. Coverage stops before the first missing time group. |
| Analytics calculations | `packages/core/src/resolvers/analytics.resolver.ts` | `packages/core/src/services/analytics.ts`, web/desktop analytics adapters, Behaviors review UI via service output, resolver tests | Components calculating adherence or timing durations/averages, components filtering behavior date review rows, unresolved counted as failed completion, gamified streak logic | `docs/UI_SPEC.md`, `docs/PRODUCT_SPEC.md`, `docs/DATA_MODEL.md` | `tests/analytics.resolver.test.ts` | Unresolved is separate and excluded from final adherence unless docs change. Analytics owns stopped-session totals per occurrence, selected-range behavior averages, and selected-day timing summaries using time-tracking resolver duration helpers. Behavior date review rows include all occurrence statuses for the selected behavior and local date so UI can reuse status, note, and reset services without recalculating the data contract. |
| Export formatting | `packages/core/src/resolvers/export.resolver.ts` | `lib/services/export.service.ts`, export API routes via service output, resolver tests | API routes hand-formatting CSV/JSONL/BehaviorLog files, UI building export records, repositories deciding export shape | `docs/EXPORT_FORMATS.md`, `docs/DATA_MODEL.md` | `tests/export.resolver.test.ts` | JSONL, app-native CSV, full JSON, BehaviorLog core JSONL, optional BehaviorLog CSV views, optional BehaviorLog Intervention Profile records, and AI summary stay doc-compatible. |
| BehaviorLog import validation and merge preview | `packages/core/src/resolvers/behaviorlog-import.resolver.ts` | `lib/services/behaviorlog-import.service.ts`, `lib/services/behaviorlog-import-write.service.ts`, resolver tests | Database writes inside the resolver, destructive restore/merge logic, API routes parsing JSONL or deciding conflicts, treating occurrence `current_status` as history, using imported notes for status/adherence/reminder/analytics calculations, writing imported-intervention rows inside the resolver, writing reminder deliveries during import apply, provider calls from imported intervention rows | `docs/EXPORT_FORMATS.md`, `docs/DATA_MODEL.md`, `docs/NOTIFICATION_SPEC.md` | `tests/behaviorlog-import.resolver.test.ts`, `tests/behaviorlog-import-merge-preview.test.ts`, `tests/behaviorlog-import-interventions.test.ts`, `tests/behaviorlog-import-notes.test.ts`, `tests/behaviorlog-import-intervention-history.test.ts` | Import validation and merge preview are dry-run/plan-only; create-only and user-approved merge product writes are service/repository-owned and must consume a valid accepted preview. Merge preview emits deterministic `create_new`, `map_to_existing`, `skip_existing`, and `conflict_requires_decision` decisions plus stable conflict codes. Status history comes from `status_events.jsonl`, while `current_status` remains a snapshot. Optional notes preserve role, sensitivity, source metadata, source original id, timestamps, and attachment target; non-AI behavior, occurrence, status-event, and review notes may plan passive `imported_notes` rows. Occurrence notes may additionally plan inline safe-fill only when the target is safely identified and the local note is empty. High/restricted note sensitivity requires warnings and apply acknowledgement, and AI-generated notes are skipped. Optional interventions are parsed, hash/reference/channel/status validated, summarized by channel/status/linked behavior, and marked `preview_only`; preview shows passive `imported_interventions` storage decisions plus dropped/redacted sensitive fields. Accepted applies may write passive imported-intervention history through services/repositories, but must not create reminder deliveries, schedule/send/cancel/retry/claim reminders, or call Sequenzy/Web Push/provider APIs. Unknown core top-level fields are validation errors and app-specific fields must live under `extensions`. |
| BehaviorLog restore preview/apply | `packages/core/src/resolvers/behaviorlog-restore.resolver.ts` | `lib/services/behaviorlog-restore.service.ts`, Export restore UI via service output, resolver/service/UI tests | Merge preview standing in for destructive restore decisions, database writes inside the resolver, UI deciding create/replace/archive/delete/keep/skip actions, converting unresolved to `not_completed`, restoring auth/profile/provider/browser state, writing reminder deliveries, sending/cancelling reminders, provider calls | `docs/EXPORT_FORMATS.md`, `docs/DATA_MODEL.md`, `docs/USER_FLOWS.md` | `tests/behaviorlog-restore.resolver.test.ts`, `tests/behaviorlog-restore.service.test.ts`, `tests/behaviorlog-restore-apply.service.test.ts`, `tests/behaviorlog-restore-ui.test.tsx` | Restore preview is preview-only and separate from merge preview. It consumes a validated BehaviorLog import plan plus the current user-owned local graph and emits machine-readable create, replace, archive, delete, keep, and skip actions for behaviors, schedules, occurrences, status events, inline occurrence notes, passive imported notes, and passive imported interventions. Destructive actions are flagged explicitly. Preview includes non-restorable account/provider/browser fields, sensitivity warnings, redacted intervention summaries, status-history policy planning with `preserve_append_only_history` as default, local/bundle/preview fingerprints, and no product data mutation. Restore apply is service-owned, gated by a valid accepted preview, matching fingerprints, backup acknowledgement, typed confirmation, and sensitivity acknowledgement when relevant. CSV views do not drive restore decisions, status events remain authoritative, and occurrence `current_status` remains a snapshot only. |
| Imported intervention promotion | `packages/core/src/resolvers/imported-intervention-promotion.resolver.ts` | `lib/services/imported-intervention-promotion.service.ts`, resolver/service tests, future explicit UI or API contract via service output | Import preview/apply writing operational deliveries, UI deciding eligibility, repositories deciding current reminder setting matches, promotion routes calling providers or reminder processing routes, promotion of past/resolved/inactive/mismatched records | `docs/NOTIFICATION_SPEC.md`, `docs/DATA_MODEL.md`, `docs/EXPORT_FORMATS.md`, `docs/USER_FLOWS.md` | `tests/imported-intervention-promotion.test.ts` | Promotion is separate from BehaviorLog import apply. The resolver requires explicit selected imported-intervention ids and confirmation, filters to future pending reminder interventions, compares against current `resolveReminderDeliveries` output, and returns delivery plans with import provenance only. Services own user-scoped reads/writes and must not call Sequenzy, Web Push, browser APIs, provider SDKs, or notification-processing routes. |
| Public trust evidence validation and freshness | `lib/resolvers/public-trust-evidence.resolver.ts` | Evidence workflow scripts, future Trust services/routes/UI through normalized output, resolver tests | UI or routes inventing statuses, publishers omitting failed or unavailable checks, mutable evidence links, environment or deployment reads inside the resolver | `schemas/public-trust-evidence.schema.json`, `docs/PUBLIC_PRODUCT_ARCHITECTURE.md`, `docs/VERCEL_WORKFLOW.md` | `tests/public-trust-evidence.resolver.test.ts` | Validation requires all nine checks, exact snapshot subjects, sanitized fields, immutable commit- or workflow-run-pinned evidence URLs, and fixed check-specific deadlines. Consumers inject the current source and deployment identifiers plus `now`; only matching unexpired Passed results remain Passed. Failed, Stale, Not run, and Unavailable remain visible. |

## Native reminder coverage contract

`planNativeReminderRequests` consumes current Behavior and Occurrence records.
It reuses the existing reminder offset/status rules, maps the native reminder
intent from `browser_reminder_enabled`, and never enables email delivery.
Stable request IDs are `cadence.local.<occurrence UUID>`.
`apps/desktop/src/local-reminder.service.ts` owns SQLite intent transactions,
OS calls, readback, bounded nearest-first repair, and verification receipts.
Generation includes advance offsets plus a day for timezone transitions.
Imported offsets above one year fail visibly instead of claiming coverage.

`selectNativeReminderRequests` accepts requests with `id`, `title`, `body`, and
`fireAt`, plus injected Temporal `now`, `targetThrough`, and `capacity`. It
returns the nearest eligible requests, ordered by instant then ID. Capacity
must be a non-negative safe integer; the resolver assumes no platform limit.

Past requests remain ineligible. Future instants round upward to whole seconds
because native calendar triggers retain seconds. This prevents early delivery.
The rounded instant must remain within `now < fireAt <= targetThrough`.
Requests that round beyond the horizon wait for a later planning window.

`assessNativeReminderCoverage` receives all requests, not only the selected
subset, and the actual pending readback. Pending timestamps may be null; those
requests cannot verify coverage. Non-null timestamps must match the canonical
expected instant exactly. Pending timestamps are never rounded to hide a
readback mismatch. Titles and bodies must also match exactly.

`scheduledCount` counts verified expected requests, including matches after a
gap. `missingIds` lists expected requests without a verified match.
`scheduledThrough` is the last fully covered instant before the first missing
time group, or `now` when none exists. A partly retained same-time group does
not advance coverage. Complete coverage extends to `targetThrough`, including
a known empty expected set. A null pending readback always returns `unverified`,
zero verified requests, and coverage through `now`, even for an empty expected
set. Duplicate IDs and invalid instants fail rather than silently collapsing.

## BehaviorLog Conformance Harness

`tests/behaviorlog-conformance.test.ts` materializes a BehaviorLog bundle
generated by `packages/core/src/resolvers/export.resolver.ts` as a temporary `.behaviorlog/`
directory, runs `scripts/behaviorlog-conformance.mjs`, and then confirms the
same files remain readable by the dry-run import resolver.

The script runs the pinned upstream `emixd12/BehaviorLog-Bundle`
`reference/validate.mjs` snapshot stored under
`tests/fixtures/behaviorlog-reference/`. The snapshot source commit and date are
recorded in `tests/fixtures/behaviorlog-reference/SNAPSHOT.md`; update that file
when intentionally adopting a newer upstream conformance contract.

## Current implementation state

The registry reflects the implemented resolver set in this repository. All
listed resolver files and paired tests exist, with restore apply covered at the
service/UI boundary because destructive database work is orchestration rather
than pure resolver logic.

`npm run resolvers:check` enforces the registry shape and resolver purity
constraints.

## Layer ownership

Repositories in `lib/db`:

- Query and mutate Supabase.
- Enforce SQL-level constraints through migrations and RLS.
- Do not perform business calculations.

Services in `lib/services`:

- Orchestrate repositories and resolvers.
- Enforce auth and user scoping.
- Prepare data for UI, API routes, and cron/process routes.
- Own external side effects such as Sequenzy and Web Push adapters.

Resolvers in `lib/resolvers`:

- Own calculations, grouping, state planning, and formatting.
- Are pure or nearly pure.
- Receive clock/timezone context explicitly.
- Are unit-tested.

`export.resolver.ts` owns timing-session filtering, derived stopped-session
durations, deterministic export formatting, and default omission. The export
service owns the owner-scoped timing repository read and must not call it unless
the explicit time-tracking option is enabled.

UI components and pages:

- Display data.
- Call server actions/services.
- Do not duplicate recurrence, reminder, analytics, export, or status logic.

API and cron/process routes:

- Validate request/auth/secret.
- Call services.
- Return responses.
- Do not duplicate business logic.

## Review rule

Before finalizing a task, inspect whether logic was duplicated across:

- UI
- API routes
- Services
- Cron/process routes
- Repositories

If duplicated, centralize in a resolver or service and update tests.

## Source-of-truth resolution

When files disagree, resolve in this order:

1. `AGENTS.md`
2. `STATUS.md` for current implementation state only
3. `docs/DECISIONS.md`
4. `docs/DATETIME_STRATEGY.md`
5. `docs/SUPABASE_WORKFLOW.md` and `docs/SEQUENZY_WORKFLOW.md` for provider operations
6. `docs/PRODUCT_SPEC.md`
7. `docs/DATA_MODEL.md`
8. `docs/RECURRENCE_RULES.md`
9. `docs/UI_SPEC.md`
10. `docs/USER_FLOWS.md`
11. `docs/NOTIFICATION_SPEC.md`
12. `docs/EXPORT_FORMATS.md`
13. Existing tests
14. Existing implementation
15. Current ticket prompt, when it intentionally changes scope

`docs/FUTURE_UPDATES.md` describes deferred work and must not override v1 source-of-truth docs unless a future task explicitly moves that work into scope.

If a current user prompt intentionally changes the product, update the relevant docs in the same task.

## Adding a resolver

When adding a resolver:

1. Create the resolver file listed in the registry.
2. Create the paired test file listed in the registry.
3. Keep inputs/outputs serializable unless Temporal values are explicitly part of the local resolver contract.
4. Keep Supabase calls, provider SDK calls, browser APIs, and env reads out of the resolver.
5. Add or update service/repository code only after the resolver contract is clear.
6. Run `npm run resolvers:check`, `npm run test`, `npm run typecheck`, and `npm run build`.


### Archive notes

`packages/core/src/resolvers/archive-note.resolver.ts` owns archive note parsing,
normalization, append, and text replacement. Services inject IDs and timestamps.
The resolver has no I/O or clock access. Behavior services, export/import
resolvers, account-sync validation, and tests may call it. Paired checks live in
`tests/archive-note.resolver.test.ts`; see Ticket 125 and `docs/DATA_MODEL.md`.

## Day notes (Ticket 292)

`packages/core/src/resolvers/day-note.resolver.ts` owns day-note date parsing,
normalization, the character limit, read ranges, and Timeline attachment. It also
owns the Daily Brief's day-note rules (Ticket 367): `briefDayNoteRange` (today and the
two local days before it), `resolveBriefDayNotes` (the day words and the 280-character
cut) and `textQuotesDayNote` (the check that a sentence repeats a note).
`lib/services/daily-brief.service.ts` reads the rows and `lib/services/brief-opening.ts`
runs the check; neither may choose the days, cut a note or compare text itself.
`tests/day-note.resolver.test.ts` pairs its checks with the shared
`services/day-note.service.ts`, which orchestrates the owner-scoped
`DayNoteDataStore`. Web and desktop adapters compare-and-set on the stored note.
UI, MCP handlers and repositories must not normalize or validate day notes
themselves. The resolver has no I/O or clock access.

`packages/core/src/resolvers/behaviorlog-day-note.resolver.ts` reads Cadence
day-note `review` records from a BehaviorLog bundle and plans restore and import
writes: import reports a different saved note as a conflict, restore replaces it.
Shared `services/behaviorlog-day-note.service.ts` saves the plan through the
`DayNoteDataStore` after the main import or restore commits; web and desktop
import and restore services call it. Paired checks live in
`tests/behaviorlog-day-note.resolver.test.ts`; rules in `docs/EXPORT_FORMATS.md`.

## Periods (Ticket 368)

`packages/core/src/resolvers/period.resolver.ts` owns every Period rule: label and
note normalization, the limits (`PERIOD_LIMITS`), create and edit validation, the
"End today" rule, date coverage, range overlap, display order, the union of covered
dates, the inside and outside split used with `resolveAdherenceCounts`, label
suggestions, the date-range text and the natural key used by import. It also owns what
the Daily Brief and advisor tips read (Ticket 371): `briefPeriodRange` and
`resolveBriefPeriods` (Periods covering today, at most 5, and those that ended in the 7
days before it, at most 3), and `tipPeriodRange` and `resolveTipPeriods` (Periods with a
day in today or the 7 days before it, at most 5). Both return labels and dates only.
`lib/services/daily-brief.service.ts` (`readBriefPeriods`) and
`lib/services/advisor-tips-job.service.ts` read the rows through
`lib/db/periods.repo.ts` (`listPeriodsOrNone`) and must not choose or cap Periods
themselves. `textQuotesDayNote` in the day-note resolver takes the labels as text a
sentence may repeat.
`lib/resolvers/period.resolver.ts` re-exports it. `tests/period.resolver.test.ts`
pairs its checks; table and functions are in `docs/DATA_MODEL.md`, "Periods".

Shared `services/period.service.ts` orchestrates the owner-scoped `PeriodDataStore`
(`tests/period.service.test.ts`). `lib/services/period.service.ts` adds the sign-in
check and reads "today" from the profile timezone at the time of the write
(`tests/period-web.service.test.ts`). Adapters compare-and-set on `revision`.

Screens (Ticket 369) read Periods through the same resolver: `toPeriodView` gives the
fields a screen may hold, `attachTimelinePeriods` adds `periods`, `periodsByDate` and
`periodLabelSuggestions` to a Timeline view, and `periodsNewestFirst` orders the
Behaviors list. `resolvePeriodAdherence` in `analytics.resolver.ts` writes the "Outside
periods / In periods" line from `periodCoveredDates`, `splitByPeriods` and
`resolveAdherenceCounts`; `resolveAnalytics` adds it as `periodAdherence` only when a
Period overlaps the range, and changes no other number
(`tests/analytics.resolver.test.ts`). `components/periods/` calls `resolvePeriodCreate`
before a save and `resolvePeriodEndState` to decide whether to offer End today; it
holds no rule of its own. `lib/services/period.service.ts` maps a failed write to a
`PeriodActionState` (`periodErrorToActionState`). The Timeline, analytics and Periods
list reads use `listPeriodsOrNone` in `lib/db/periods.repo.ts`, so a database without
the `periods` table reads as no Periods.

- A Period is annotation only. No resolver, service or job may change an Occurrence
  status, adherence, a reminder or a schedule because of a Period.
- `today` is injected. The resolver has no I/O and no clock access, and compares
  `YYYY-MM-DD` local dates without JavaScript `Date`.
- UI, MCP handlers, export code and repositories must not validate, normalize,
  order or date-match Periods themselves.
- Period labels and notes are the person's own words and can describe health. Never
  log them.

`packages/core/src/resolvers/behaviorlog-period.resolver.ts` (Ticket 373) reads Cadence
Period `review` records (extension `period: true`) from a BehaviorLog bundle and plans
import and restore writes. It matches by `periodNaturalKey`, never by the file's id.
Import only adds. Restore also sets the note of a matching Period when the file carries
a note field. Neither removes a Period or plans past `PERIOD_LIMITS.perAccount`. Shared
`services/behaviorlog-period.service.ts` saves the plan through the `PeriodDataStore`
after the main import or restore commits and never throws; the web import and restore
services call it, and the Mac follows in Ticket 374. `export.resolver.ts` writes the
records and the Full JSON `periods` array. Paired checks live in
`tests/behaviorlog-period.resolver.test.ts`, with `tests/behaviorlog-period.service.test.ts`
and `tests/period-export.test.ts`; rules in `docs/EXPORT_FORMATS.md`, "Periods". Its
messages give counts only.

## Connector completion matching (Tickets 313 and 321)

`packages/core/src/resolvers/activity-match.resolver.ts` decides which recorded
activity completes or attaches to which Occurrence of a Behavior with a source link
(D28). It implements the matching rules in
`docs/plans/2026-11-10-connector-completion-architecture.md`, section 3, with `now`,
the source's minimum duration (`RECORDED_ACTIVITY_MIN_MATCH_SECONDS`), links,
Occurrences, evidence and prior matches injected. It returns `complete`, `attach`,
`remove` and `skip` entries, each with a reason code. Which Occurrence an activity
belongs to never depends on a status or on input order. It also owns the timing
classifier (`classifyConnectorTiming`: on time within ±30 minutes of an exact time
or inside a range) and `selectTimingMatch` (the active match nearest the scheduled
start). A match with no link (`isHandCounted`, Ticket 324) is never removed. Paired
test: `tests/activity-match.resolver.test.ts`. `countableSourceWorkouts` in
`packages/core/src/services/timeline-source-evidence.ts` picks the workouts a row may
count by hand; paired test: `tests/source-count.service.test.ts`.

`resolveConnectorStatusEvent` in `packages/core/src/resolvers/status.resolver.ts`
plans connector status events with the D28.7 values. It is separate from
`resolveStatusEvent`, whose plan type cannot express connector provenance. Paired
test: `tests/status.resolver.test.ts`.

`packages/core/src/resolvers/completion-check-schedule.resolver.ts` (Ticket 321)
computes each linked account's `next_check_at` under D28.5 from injected `now`, the
profile timezone, today's Unresolved linked Occurrences with their pending reminder
times, the day's check count, failures and the read strategy. Paired test:
`tests/completion-check-schedule.resolver.test.ts`. Allowed caller:
`lib/services/connector-completion-job.service.ts`.

Allowed callers: `lib/services/connector-completion.service.ts`, the background job
service, analytics and Timeline assembly for timing, and tests. Forbidden bypasses:
components, routes or repositories choosing Occurrences, deciding status effects or
computing timing; provider adapters writing statuses; the matcher reading clocks,
providers, Supabase or environment variables. The database functions of Ticket 314
recheck every precondition and stay the only write path.

## Coach signals (advisor plan Phase 3, workstream 3D)

`packages/core/src/resolvers/coach-signals.resolver.ts` computes the coach's shadow
signals from injected records: the visit's local date, Behaviors, 42 days of
Occurrence statuses, first explicit decisions, today's and the last 28 days' move
records, and brief answers. It reads no clock, database or environment. Thresholds
live in `COACH_SIGNAL_THRESHOLDS`; facts carry counts, dates, weekdays and local times
of day, never titles or notes. Paired test: `tests/coach-signals.resolver.test.ts`.
Allowed caller: `lib/services/coach-signals-job.service.ts`. Storage and the job:
`docs/DATA_MODEL.md`, "Coach signals in shadow".

Version 2 (`coach-signals-2`, advisor plan Phase 4, workstream 4B) adds sixteen kinds in
`packages/core/src/resolvers/coach-signals-v2.resolver.ts`, called from the same resolver,
and widens the reads to 56 days of Occurrences (through today, with set time, schedule
kind and planned start), 35 days of moves, and 28 days of decisions, sent reminders and
stopped timed sessions. Planned length is only a length the person set: never a model
estimate or the 30-minute default. Rates count Completed and Not Completed
marks only; time of day is the set time. It also exports `resolveCoachAccountFacts`, the
setup facts the advice matcher uses, and `repeated_move` gains per-weekday move counts.
Fact names follow `ADVICE_SIGNAL_FACTS` in `packages/core/src/types/advice-cards.ts`.
Paired test: `tests/coach-signals-v2.resolver.test.ts`.

Versions 5 and 6 (`coach-signals-5`, and `coach-signals-6` while `CADENCE_ALONGSIDE` is
on; Ticket 372, D35) replace versions 3 and 4. The resolver takes an optional
`periodDates`: the local dates covered by any Period in the read window, which
`lib/services/coach-signals-job.service.ts` computes with `periodCoveredDates` from the
dates `lib/db/coach-signals.repo.ts` reads under RLS. `completion_drop` facts gain the
counts `recent_period_days` and `baseline_period_days`, 0 without a Period. The input is
dates only, so a Period's label or note cannot reach a fact. A Period is annotation
only: the resolver must not read `periodDates` to suppress, delay or re-threshold a
signal, and `tests/coach-signals.resolver.test.ts` proves the emitted signals and every
other fact are identical with and without it.

## Advice matcher (advisor plan Phase 4, workstream 4A)

`packages/core/src/resolvers/advice-matcher.resolver.ts` ranks advice cards for one
account from injected coach signals, the account's setup facts (`AdviceAccountFacts`),
the local date, the cards already shown and the cards the person turned off. It makes no
model call, uses no embeddings and reads no clock, database or environment. Only a card's
`does_not_apply_when` rules exclude it; there is no category or health exclusion (Phase 4
decision D6). Cards, sources and the fact-name contract live in
`packages/core/src/data/advice-library.json` and `packages/core/src/types/advice-cards.ts`;
`packages/core/src/services/advice-library.ts` validates them and fills quip seeds. Paired
tests: `tests/advice-matcher.resolver.test.ts` and `tests/advice-library.test.ts`. Allowed
caller: the coach's daily quip run (4B). Forbidden bypasses: routes, components or the
model choosing cards.

## Advisor avatar (Ticket 344)

`packages/core/src/resolvers/advisor-avatar.resolver.ts` decides which state and gesture
the advisor's avatar shows. Its input is what the advisor already knows: whether something
waits, whether the panel is open, the brief's kind, whether an answer is in flight, whether
Chat is replying, and counts of applied and refused answers. It reads no clock, storage or
UI; the caller passes whether this is the first open of the local day. The catalog
(`packages/core/src/advisor-avatar/catalog.json`) holds each item's meaning and priority.
Paired test: `tests/advisor-avatar.resolver.test.ts`. Allowed callers:
`components/advisor/AdvisorProvider.tsx` and `components/chat/ChatPage.tsx`. Forbidden
bypass: a component choosing a state or gesture itself.

## Chat starters (advisor plan Phase 5B)

`packages/core/src/resolvers/chat-starters.resolver.ts` picks up to three starter
questions for an empty Chat conversation from injected facts: today's items, unmarked
items, this week and the last four weeks of done and not-done marks, per-Behavior rates,
and optional coach signal kinds. It makes no model call and reads no clock, database or
environment; the local date only rotates questions within a lane. Questions live in
`packages/core/src/data/chat-starters.json`, grouped by lane, and may name the advice card
they draw on. At most two questions are about patterns; the rest are about today or
general. Paired test: `tests/chat-starters.resolver.test.ts`. Allowed caller:
`lib/services/chat/chat-starters.ts` behind `GET /api/advisor/chat/starters`, which falls
back to the three general questions when any read fails. Forbidden bypasses: the model
writing starters, or components choosing them.

## Note shortcuts (Tickets 126–128)

`packages/core/src/resolvers/note-suggestion.resolver.ts` owns source eligibility,
normalization, repeated-text matching, evidence thresholds, expiry, suppression,
and review transitions. `tests/note-suggestion.resolver.test.ts` pairs its boundary
checks. Shared `services/note-shortcut.service` orchestrates the owner-scoped
`NoteShortcutStore`; web and desktop adapters perform atomic reads and CAS writes.
Since Ticket 305 `noteShortcutsEnabled` owns the default-on rule (an absent global
state is on; the per-Behavior flag never gates), and the shared service's
`matchRepeatedNoteShortcuts` runs the same analysis after a Note save, writing only
when current entries change. Native and SQL commit gates mirror that rule.
UI, API, repositories, and native code must not independently derive patterns.
No network, storage, environment, clock reads, or UI may enter this resolver.
The same resolver owns the day-note pool (Ticket 292, pool ID `day_notes`): its
context carries `dayPool` (owner and timezone) instead of a Behavior, and it reads
only day notes. It follows the same Ticket 305 gate: only a stored global off switch
blocks it, and `matchRepeatedNoteShortcuts` accepts `day_notes` after a day-note save.
`tests/day-note-shortcuts.test.ts` and `tests/local-day-note-shortcuts.test.ts` pair its
window, threshold, expiry, limit, exclusion and default-on checks.

## Day-progress contract ownership (Tickets 132–137)

Ticket 132 established the pure contracts and accepted synthetic baseline.
Tickets 133–136 implemented the production Timeline callers. Ticket 134 extends
the existing event types through the documented
`docs/EXTERNAL_EVENT_CONTRACT.md` schema/validation boundary. Register any new
pure owner with paired tests; current runtime owners are listed below.

| Domain | Owner resolver | Allowed callers | Forbidden bypasses | Source of truth | Required test | Drift check |
|---|---|---|---|---|---|---|
| Day-progress layout | `packages/core/src/resolvers/day-progress.resolver.ts` | Synthetic design bench, shared Timeline UI, web/desktop services, and resolver tests | UI calculating independent dot/span mappings, changing actual times for collision spacing, fixed 24-hour local days | `docs/UI_SPEC.md`, `docs/DATETIME_STRATEGY.md` | `tests/day-progress.resolver.test.ts` | Geometry and injected instants only; no DOM, clocks, providers, or writes |
| Duration and external context | `packages/core/src/resolvers/timeline-context.resolver.ts` | Shared Timeline assembly, owner-scoped web/desktop services, synthetic fixtures, and resolver tests | Averaging sessions instead of Occurrences, treating unknown as zero, running samples, automatic decisions or schedule writes | `docs/PRODUCT_SPEC.md` | `tests/timeline-context.resolver.test.ts` | Positive stopped Completed totals, median of the 10 most recent, tracked figure ahead of the intended duration from 3 tracked completions (Ticket 366), explicit unknown/freshness, half-open timed overlaps |
| Briefing analysis lanes | `packages/core/src/resolvers/briefing-analysis.resolver.ts` | `lib/services/briefing-pipeline.ts`, the private workbench through that pipeline, synthetic fixtures, and resolver tests | Components, API routes, provider adapters or prompts computing rates, treating Unresolved as failure, splitting periods at reminder/category-only revisions, reading undisclosed sources, or claiming causes | `docs/TICKETS.md` | `tests/briefing-analysis.resolver.test.ts` | Selected window before aggregation, stated sufficiency/materiality thresholds, capped or undisclosed inputs unavailable, weekday strata for load |
| Travel itinerary and occupancy | `packages/core/src/resolvers/travel.resolver.ts` | Owner-scoped routing services, Timeline/advisor projections, synthetic fixtures, and resolver tests | Provider I/O, location reads, moving schedules, treating unknown travel as zero, or returning raw points in evidence | `docs/TICKETS.md`, `docs/plans/travel-departure-discovery.md` | `tests/travel.resolver.test.ts`, `tests/travel-model-projection.test.ts` | Injected instants, revision fences, exact route segments, half-open collisions, and a conclusions-only model projection (Ticket 219) |
| Learned travel habits | `packages/core/src/services/travel-habits.ts` | Refresh service, web and desktop travel settings services, Travel Settings, Timeline mode choice and leave-time question | Restating defaults, steps or bounds; learning from position or route durations; storing place text or event titles | `docs/TICKETS.md` (Ticket 217), `docs/DATA_MODEL.md` | `tests/travel-habits.test.ts` | Versioned rules constant, injected instants, canonical stored order, one answer per local date |
| Departure model | `packages/core/src/resolvers/departure.resolver.ts` | Next-departure line, drawer, dialog, Daily Brief block and leave reminders (Tickets 261, 269, 271, 272, 273, 277, 280), resolver tests | Components choosing the next trip or a state, surfaces writing their own departure wording, provider I/O, clocks or environment reads, sending any of its output to the Daily Brief model | `docs/TICKETS.md` (Ticket 265) | `tests/departure.resolver.test.ts` | Injected `now` and timezone. Words live only in `packages/core/src/services/departure-phrases.ts`. |
| Weather travel margin | `packages/core/src/resolvers/weather-margin.resolver.ts` | `travel.resolver.ts`, `lib/services/weather-forecast.service.ts` (area and cache hour), the Ticket 219 slot validator in `advisor-day-context.ts` (table margins only), synthetic fixtures, and resolver tests | Provider I/O, location reads, Google coordinates as an area, margins scaled by route duration, stacked margins, or a model inventing rules | `docs/TICKETS.md` (Ticket 218) | `tests/weather-margin.resolver.test.ts` | Versioned `weather-margin@1` table, largest single margin, planned-timing windows, 0.1° device grid, injected instants |
| Completion place labels and Where suggestions | `packages/core/src/resolvers/place-label.resolver.ts` | `lib/services/place-labels.service.ts`, `apps/desktop/src/local-place-labels.service.ts`, `components/travel/PlaceLabels.tsx` for the device comparison, `packages/core/src/services/briefing-travel.ts` for Ticket 219 label counts, resolver tests | Fetching, storing or comparing Google coordinates; keeping completion samples; UI or repositories choosing labels, qualifying completions or suggestions; changing a Behavior from a suggestion; changing a rule value without a new version | `docs/TICKETS.md` | `tests/place-label.resolver.test.ts` | `place-label-rules@1` and `where-suggestion-rules@1` are frozen and pinned by tests. Callers inject instants, today and device clock. The resolver compares a device sample with device-recorded markers and returns a label, never a position. Suggestions read labels only and carry their rule version. `projectPlaceLabelCounts` returns counts only and has no model caller until Ticket 219. |

- `packages/core/src/resolvers/timeline.resolver.ts` retains day selection,
  Needs decision, Occurrence status projection, and future-range ownership.
- `packages/core/src/resolvers/day-progress.resolver.ts`, paired with
  `tests/day-progress.resolver.test.ts`, owns monotonic time anchors, collision
  layout, and dot/span positions from explicit dates, `now`, and geometry inputs.
  UI may measure rows and render output; it must not duplicate temporal rules.
- `packages/core/src/resolvers/timeline-context.resolver.ts`, paired
  with `tests/timeline-context.resolver.test.ts`, owns estimate eligibility,
  half-open interval overlap, unknown-duration handling, and activity labels.
  Reuse existing time-tracking totals and analytics mean logic without changing
  current analytics semantics. Do not duplicate duration rules per platform.
- Shared Timeline assembly and web/desktop services may call these pure
  resolvers. Services supply owner-scoped history and normalized event inputs.
  Provider adapters own Google payload validation, consent, token lifecycle,
  network access, pagination, and refresh. Repositories/native boundaries own
  atomic storage; services own cache expiry, freshness, and disconnect cleanup.
- Resolvers receive injected clocks and typed data. They never read Google,
  Supabase, Keychain, SQLite, DOM, network, environment, or global clock APIs.
  Overlap output cannot authorize schedule, status, reminder, or provider writes.

Core wildcard exports expose these new contracts directly. Existing web resolver
compatibility exports and current Timeline APIs remain unchanged. The new
contracts do not establish provider, native, or production UI acceptance.

## Travel contract ownership (Tickets 162–165)

`packages/core/src/resolvers/travel.resolver.ts` owns immediate-origin precedence,
journey-scoped corrections, direct itinerary legs, known occupancy segments and
half-open collision evidence. Services resolve points and call providers. The
resolver receives injected instants, source revisions and grant revisions.

`TravelEvidenceResult` is safe for API and UI use. It excludes route requests,
coordinates, place IDs and saved location text. Its optional model projection
(`TravelTimingModelProjection` 2.0, Ticket 219) holds only Cadence's own
conclusions: travel day, trips by destination ref with mode and a known/unknown
estimate, and a fits/does_not_fit/unknown conclusion per unresolved Behavior.
The resolver compares instants internally; no instant, duration, interval or
provider field leaves it. An unknown or non-current leg makes every overlapping
fit `unknown`, never free. Production routing still passes `disabled`; see the
Ticket 219 section below for how conclusions reach model input.

`resolveTravelAfterDecisions` in the travel resolver removes legs and occupancy
affected by manual decisions, preserves unaffected estimates, and withholds a
complete-trip claim until routing refreshes. Ticket 265: `legs` and occupancy lose every
leg to or from a resolved stop, so shipped rows and drawers change nothing. A leg from a
resolved stop to a later stop moves to `unknownLegs` as `origin_unknown` with
`blockerResolved`, so the departure model reports `trip_changed` and the next trip does not
skip that stop. An unknown onward leg from a resolved stop stays, and an `origin_unknown` leg
whose blocking stop was resolved gains `blockerResolved`. An unknown trip home from a
resolved stop leaves. `blockerResolved` is set on the client only: the hosted route never
sends it, and only the departure model reads it. The shared Timeline calls it;
`tests/travel.resolver.test.ts` covers removal and restoration without mutation.

`packages/core/src/resolvers/weather-margin.resolver.ts` (Ticket 218) owns the
versioned `weather-margin@1` table, the departure window, the 0.1° device-position
grid and the hourly cache key. `resolveTravelEvidence` takes its weather input beside
the buffers, never inside them, and records the table version on every margin. The
window comes from planned timing, so weather facts reveal no route duration.
`packages/core/src/services/weather-outlook.ts` projects model-safe weather facts
for Ticket 219, paired with `tests/weather-outlook.test.ts`; nothing sends them to a
model yet. The Open-Meteo adapter `lib/services/weather-provider.ts` owns the request,
units and payload validation; `lib/services/weather-forecast.service.ts` owns the
shared hourly cache. Neither restates a table value.

`packages/core/src/services/travel-refresh-policy.ts` (Tickets 213–214) owns the
three-hour routing window, place-lookup reuse periods, typed-text normalization
and the 500 m movement rule, paired with `tests/travel-refresh-policy.test.ts`.
Ticket 267 adds the trip refresh plan there: `resolveTravelRefreshPlan` says which
request is due now (whole day, named trips or none) and when the next falls due, from
the trips the client knows (`travelRefreshTrips`), its last-request state
(`recordTravelRefresh`), focus, source key, device sample and the response's `budget`.
It also owns trip identity (`travelTripKey`, `travelTripMatches`), the 80% budget pause
(`travelBudgetPausesAutomatic`) and the unavailable reason for a leg ready only after
its destination ends. Clients must not restate the triggers or thresholds. Ticket 268's
`travelRefreshTripsFromEvidence` builds the plan's trips from a route response alone, and
`lib/ui/travel.ts` follows the plan on open, focus, return to the window and plan timers.
A kept view from older sources first passes `changedTravelStops` and
`withdrawChangedTravelTrips` (travel resolver), so a moved, re-placed or cancelled stop's trips
read as changed instead of keeping their old times. When the new sources only add stops the kept
view's evidence already routed at their listed start, end and place key
(`travelSourcesOnlyAddRoutedStops`, with `travelStopRoutes` from `lib/ui/travel.ts`), the hook
keeps that view as current with no new request: the hosted route read a new Calendar event before
this device's Calendar list did. A new stop that moved or changed place in between is not
adopted, so the source change asks again (follow-up after Mac 0.1.9,
`tests/travel-refresh-day.dom.test.tsx`).
Movement over 500 m plans a trip request for the next outbound trip only, no sooner than
`TRAVEL_MOVEMENT_REFRESH_FLOOR_SECONDS` after the last request that routed from the device.
`mergeTravelLastEstimates` in the travel resolver merges each response into the kept view
per trip, so a trip refresh never erases another trip's time and a known leave time stays
as a last estimate; `travelUnreliableSegments` gives a trip after a late arrival its whole
uncertain span for Timeline collisions. Both are paired with `tests/travel-timeline.test.ts`
and `tests/travel-lifecycle.dom.test.tsx`.
`lib/services/travel-route-refresh.service.ts` and `lib/ui/travel.ts` call it; they
must not restate those rules. Provider SKU prices and the traffic-aware window stay
in the provider adapter `lib/services/travel-provider.ts`.

`packages/core/src/services/travel-habits.ts` (Ticket 217) owns the learned-habit
rules in the versioned `TRAVEL_HABIT_RULES` constant (`travel-habit-defaults@1`):
defaults, steps and bounds, habit-change planning, the remembered mode per place,
the stored and synchronized shape, and the once-a-day leave-time question. It is
paired with `tests/travel-habits.test.ts`. `travelHabitBuffers` produces the
resolver's `TravelBuffers`, including `preparationSeconds`; the travel resolver turns
get-ready time into a `preparation_buffer` segment before an outbound departure
without moving the route. The refresh service, web and desktop settings services,
Travel Settings and the Timeline call these functions; they must not restate the
steps, bounds or prompt rules. Place keys come from Ticket 216's
`packages/core/src/services/travel-place-key.ts`.

`packages/core/src/resolvers/departure.resolver.ts` (Ticket 265) answers what to do next,
for each remaining trip and for the next trip, from evidence after
`resolveTravelAfterDecisions`. `packages/core/src/services/departure-phrases.ts` holds every
phrase. Surfaces read the state and phrase; they must not recompute either. The time an
estimate will appear comes only from `travelEstimateAppearsAt` in
`travel-refresh-policy.ts`. Ticket 267 made it the refresh plan's fallback time, and an
onward trip's time counts back from when it can leave. `travelLegsAfterLateArrival` in the
travel resolver finds a trip that would leave before the previous trip arrives: the evidence
then withholds `completeTrip`, and the model reports `time_unknown`. Its output carries leave
times and event titles, so it never enters Daily Brief model input.

Ticket 261: `DayProgressTimeline` resolves the model once and passes it to the drawer, dialog
and expanded Behavior row. Its stops come from `departureStops` in
`packages/core/src/services/departure-stops.ts`, whose `behaviorEndAt` is the only Behavior
end rule; `lib/services/travel-route-refresh.service.ts` uses it too. A trip with no
estimate whose stop is missing from the stops lasts no longer than its plan's local day.
The timeline-context resolver's `overlapLabel` names the trip a Behavior overlaps and its
shown times, from the colliding segments and their leg.

## Day-progress production consumers (Tickets 133–136)

`DayProgressTimeline` consumes the shared day-progress layout resolver and the
timeline-context resolver. Web and local Timeline services supply bounded
90-day occurrence/session history through `resolvePersistedTimeline`. Core returns
per-Behavior estimates; presentation does not calculate sample eligibility.
Provider adaptation and validated scheduling projection live in the external-event
contract modules. No Calendar text or geometry drives recurrence or status writes.

## Advisor context ownership (Tickets 146–148)

Ticket 146's day-context service reuses Timeline, duration, status, and
external-event validation/projection owners. The API in Ticket 147 must call that
service, never duplicate domain rules or query tables directly. Pure projection
and validation receive typed input and injected time. Repositories own bounded,
consistent owner-scoped reads; services own consent, source freshness, and errors.

Existing Timeline/export page entry points perform archive/generation maintenance.
The advisor service must not reuse those side effects under read permission.
Incomplete coverage produces a typed result, not generation or status writes.
Connector credential/health bookkeeping remains explicitly separate from tracking
and provider-event mutation.

`packages/core/src/services/advisor-day-context.ts` owns the minimized projection
and exact runtime contract. `lib/db/advisor-context.repo.ts` owns the snapshot
and revision RPC reads. `lib/services/advisor-day-context.service.ts` owns
assembly, bounds, deadlines, and revalidation. The disabled route currently
imports only `lib/services/advisor-auth.service.ts` and never reads context.
`lib/services/daily-brief-consumer.ts` now owns internal provider-neutral
generation and output validation; it performs no domain mutation.

Ticket 296 splits that generation into two steps. `prepareDailyBrief` runs the
estimate call, planning and prompt assembly, and returns the model request
(`instructions`, `facts`) with `DailyBriefValidationData`. `validateDailyBrief`
turns model output into a briefing from that data alone. The validation data is
plain JSON, so it survives serialization and the model call can run on a device
(decision D27). `generateDailyBrief` composes the two steps and keeps its
behavior. `tests/daily-brief-prepare-validate.test.ts` proves the composition
after a JSON round trip. Both steps stay server-side: Ticket 298's prepare and
complete routes call them, and the Mac runs only the model call.
`briefing-pipeline.ts` still hashes with `node:crypto`, so neither step runs in
a browser today.

`lib/services/daily-brief-chatgpt-plan.ts` is the ChatGPT plan adapter (Ticket 296).
The Mac runs it with the user's ChatGPT access token. It picks the model from the
account's catalog in the owner's order (`gpt-6.1-sol`, `gpt-6.1-terra`, `gpt-6-luna`)
and sends the prepared request in the plan contract. It reads the event stream through
`response.completed`, whatever its Content-Type, and returns the parsed output for
`validateDailyBrief`. Failures become `ChatGPTPlanError` codes: `usage_limit`,
`not_eligible`, `reconnect`, `retry_later`, `advisor_unavailable` and `timeout`. It
imports only types and `daily-brief-schema.ts`, the output schema it shares with
`daily-brief-model.ts`, so it runs in the Mac webview. It never logs bodies or keeps
provider text. `tests/daily-brief-chatgpt-plan.test.ts` covers the contract, stream
parsing, error mapping and the round trip with prepare and validate.

Ticket 297 keeps OAuth discovery, sign-in, token refresh, revocation and catalog reads
in `apps/desktop/src-tauri/src/chatgpt/`. Ticket 299 adds a command returning only a
fresh access token for one model call, after checking plan usage under the session lock.
Refresh tokens and persistent token storage stay in native-only Keychain items. The
connection client's lifecycle notifications contain no tokens or account details.
This boundary implements no model-selection or briefing rules.

Ticket 299's `apps/desktop/src/daily-brief.ts` coordinates the prepared request, the
shared plan adapter and hosted completion behind its default-off desktop switch. It
retains the server's settings for route selection and normalizes device-only availability
for the Mac UI. Native status, model calls and completion are bounded and cancelled when
the connection changes. Any failure after preparation attempts pending-only release;
cleanup cannot undo a completed brief. Account-scoped controls stop new operations before
account teardown, while the shared launcher discards stale attempts and reloads settings.
`tests/desktop-chatgpt-plan.test.ts`, the connection and auth tests, and the component
tests cover these boundaries. Signed release environments pin the switch off before Vite
loads env files; explicitly enabled development builds remain available for testing.

Ticket 298 owners. `lib/services/daily-brief-device.service.ts` runs admission, the
shared live capture (`captureLiveDailyBriefContext` in `daily-brief.service.ts`),
`prepareDailyBrief` without an estimate generator, and later `validateDailyBrief`; it
imports no model adapter. `lib/services/daily-brief-device-envelope.ts` signs and
verifies the envelope (HMAC-SHA256, constant-time comparison, current and previous
secret) and reads the flag and secret; resolvers read neither.
`readBriefingContextFence` in `briefing-account-context.service.ts` digests the stored
inputs `assertCurrent` compares, so complete can fence them without a capture in
memory. The prepare, complete and release routes only call the service.
Release verifies the same signed binding and calls the repository's pending-only
`releaseDailyBrief`. Failed completion cleanup uses it too; only the request that
completed its own lease can undo that completion after a failed final fence.
`tests/daily-brief-device.test.ts` and the Ticket 298 block of
`tests/briefing-account-context.test.ts` cover forged, expired and misbound envelopes,
superseded leases, completion replay, failed-model release, unknown refs, the flag,
spans and the round trip. `tests/sql/ticket-298-device-brief-release-smoke.sql` checks
real ownership, current-session enforcement, pending-only mutation and preserved
retry quotas in Local Supabase rehearsal.

The September 20 in-app correction reopens Ticket 146 for bounded completion
history, using existing analytics/status rules. Ticket 147 adds first-party
generation and one server provider adapter over this internal service. The model
receives validated facts and has no domain services or tools. Ticket 148 owns
only automatic invocation and presentation in the horse bubble. Refactor or retire
the external HTTP consumer instead of routing the server through its own HTTP API.
These owners are implemented in source; live release evidence remains separate.

The in-app implementation calls `daily-brief.service.ts` from thin briefing routes.
`daily-brief.repo.ts` owns session-bound preferences/admission and active Behavior
IDs. `daily-brief-consumer.ts` validates facts/output through a provider-neutral
callback; `daily-brief-model.ts` owns the only model call, through the AI SDK layer in
`agent-model.ts`. These modules cannot
call tracking mutations. Shared `types/daily-brief.ts` contains no provider SDK types.
Completion counts belong to the existing core context projection, with contract,
service, repository/migration and model-adapter tests. UI clients render validated
text, read-only suggestions and trusted source metadata.


## Connector expansion ownership (Tickets 233–241)

Planned October 18, 2026. Ticket 234 implemented the shared contracts. Tickets 236
(Hevy), 237 (Outlook), and 240 (iCloud) implement their provider adapters locally.
`STATUS.md` records provider-specific live acceptance and remaining release gates.
Installed desktop acceptance remains unverified. No new required resolver module
is added. `packages/core` owns the extended event validator
(`services/external-event-validation.ts`) and the separate recorded-activity
types, validation, and normalization (`types/recorded-activity.ts`,
`services/recorded-activity-validation.ts`). The consumer projection is
`projectAdvisorActivityConnector` in `services/advisor-day-context.ts`. These are
pure functions with injected time; required tests are
`tests/external-event-contract.test.ts`, `tests/recorded-activity-contract.test.ts`,
and `tests/advisor-day-context.test.ts`. Provider adapters
in `lib/services/<provider>-*.ts` own provider I/O, the method/path allowlists,
and field discard. Services own credentials, generations, and fences. Repositories
in `lib/db` own owner-scoped persistence. UI renders validated results only.

`lib/services/connector-read-deadline.ts` bounds Outlook, iCloud and Hevy reads
from the initial database query through the final credential fence. Late database
completion cannot start provider work after cancellation. Calendar preference
writes compare the selection revision captured before provider validation, so a
concurrent save or disconnect cannot be overwritten. Service tests and
`tests/connector-service-deadline.test.ts` cover these boundaries.

Ticket 240 uses `icloud-calendar-request.ts` for bounded PROPFIND/REPORT,
redirect validation and XML parsing; `icloud-calendar-provider.ts` for discovery,
server-expanded events and field minimization; and `icloud-calendar.service.ts`
for credential custody, identity and generation/selection fences. It reuses
`connectors.repo.ts`, without a provider-specific repository or migration.
`tests/icloud-calendar-provider.test.ts` and `tests/icloud-calendar.service.test.ts`
cover synthetic boundaries. Web and desktop consume the same 1.1 snapshot;
Daily Brief reads it only under the separate source disclosure.

Ticket 237 implements the Outlook slice: `lib/services/outlook-calendar-provider.ts`
(Graph GET allowlist, next-link validation, deadline, and calendarView mapping),
`outlook-calendar-oauth.ts` (Microsoft identity), `outlook-calendar.service.ts`
(lifecycle and fences through `connector-credentials.ts`), and the pinned CLDR
table `outlook-calendar-windows-zones.ts`. It reuses `connectors.repo.ts`; no
`outlook-calendar.repo.ts` is needed. Routes call only the service. Paired tests:
`tests/outlook-calendar-{provider,oauth}.test.ts` and
`tests/outlook-calendar.service.test.ts`. No resolver changed.

Ticket 236 implements Hevy: `lib/services/hevy-provider.ts` owns the fixed GET
allowlist and calls the core `normalizeRecordedWorkout` and
`validateRecordedActivitySnapshot`; `lib/services/hevy.service.ts` owns lifecycle,
fences, and the `applyHevyActivityRefresh` cache rule. Paired tests:
`tests/hevy-provider.test.ts` and `tests/hevy.service.test.ts`. No resolver changed.

Ticket 238 moves the pure cache rule to
`packages/core/src/services/recorded-activity-refresh.ts`
(`applyRecordedActivityRefresh`, the same-scope guard
`applyScopedRecordedActivityRefresh`, and the timing-only day projection
`projectRecordedActivityDay`); `hevy.service.ts` re-exports it as
`applyHevyActivityRefresh`. `combineExternalEventFreshness` in
`services/external-event-projection.ts` merges calendar freshness so no-overlap is
asserted only when every active source can. Web clients (`lib/ui/connectors.ts`)
and desktop clients (`apps/desktop/src/calendar/{outlook-calendar,hevy,connector-*}.ts`)
call these helpers and never import server credential, crypto, or provider
modules. Paired tests: `tests/recorded-activity-refresh.test.ts`,
`tests/connectors-client.test.ts`, and `tests/desktop-calendar.test.ts`. No
resolver changed.

Recorded activity never feeds `status.resolver.ts`, `timeline.resolver.ts`
Occurrence grouping, reminders, analytics, or exports. Calendar overlap cues keep
using scheduled events only. Daily Brief reads new sources through the existing
day-context service after their separate disclosure. Run `npm run resolvers:check`
after each slice.

## Briefing configuration, references and planning (Tickets 151–155)

Scope and acceptance remain in `docs/TICKETS.md`.

`packages/core/src/services/briefing-config.ts` owns exact versioned configuration
validation and authorized scope intersection. `briefing-presets.json` stores only
repository configuration. Shorter history filters daily records before aggregation
in the existing context service; duration estimation retains its labeled 90-day window.

`packages/core/src/resolvers/briefing-plan.resolver.ts` owns deterministic, bounded,
read-only proposals and evidence-based routing. Its paired test is
`tests/briefing-plan.resolver.test.ts`. The allowed caller is
`lib/services/briefing-pipeline.ts`; UI and API routes cannot calculate proposals.
Calendar intervals remain fixed. Exact Behavior schedules require explicit
hypothetical movability. Unknown duration and incomplete/stale coverage cannot
establish available time. Every output carries source/configuration revisions and expiry.

Ticket 159 separates day evidence from move options. The same planner detects
supported overlaps and tight transitions without movable selections. Configured
windows and selected durations support individual fit observations only with
complete relevant coverage. Resolved work stays out of remaining-work evidence.
Day evidence never grants move permission. The existing inspector retains full
evidence and rejection details; the model explains ranked supported findings.
No travel evidence enters this boundary. Ticket 219 travel conclusions reach the
model beside the plan, never through planner intervals.
Ticket 239 adds optional `additionalCalendars` (Outlook or iCloud, each at most
once) to the planner input. Their events are fixed blocks beside Google, and every
requested Calendar source must be current and complete before a scheduling option
or feasible opportunity is claimed; combined freshness is the weakest source.
`splitBriefingContext` in `briefing-config.ts` turns a `1.1` day context into the
Google-only `1.0` view plus the disclosed sources, and
`projectBriefingConnectorSources` builds separate calendar and
`past_recorded_activity` model branches. Recorded Hevy workouts never enter the
planner, availability, duration estimates, or Behavior status.

`packages/core/src/data/briefing-references.json` stores the editable curated catalog.
`packages/core/src/services/briefing-references.ts` validates its metadata and owns
selection omissions and trusted source metadata. `daily-brief-consumer.ts` validates
structured suggestions against supplied source and option IDs. The model has no
retrieval or mutation capability. ID validation never establishes research support.

`lib/services/briefing-workbench.service.ts` accepts two validated configurations and
either one known synthetic fixture or an explicit authenticated My account request.
Both modes require the development/loopback/same-origin boundary. Synthetic mode
never reads account data. Account mode uses `briefing-account-context.service.ts`,
which also owns production briefing authorization, source checks and expiry checks.
`readAdvisorDayContexts` captures one raw snapshot and projects one or two history
windows before aggregation. The single-context API remains a compatibility wrapper.
Planning uses the frozen capture clock; a live clock still enforces expiry.
The comparison path never calls daily generation begin/finish admission. Existing
bounded read-admission metadata remains separate from tracking writes and the daily
allowance. The bench retains private results and account selections only in memory.

The workbench guide renders `docs/ontology/briefing-workbench.json` and the actual
preset/reference documents. Ontology terms link back to owning contract symbols;
they explain rules without calculating or overriding them. The paired ontology test
checks links and contract coverage. Repository editing remains outside the browser;
the guide exposes no filesystem write API or model-generation path.

### Recipe projection and duration sources (Tickets 156–158)

`resolveBehaviorDurationSources` in the existing timeline-context resolver exposes
configured defaults, eligible historical means and stopped elapsed totals. Its
compatibility wrapper preserves Timeline estimate behavior. The advisor service
reuses this owner and opts into raw totals only when a configuration requests them.
It never derives finish time from a status-update timestamp. Existing 90-day,
three-sample, running-session exclusion and capped-history rules still apply.

`projectBriefingContext` in `services/briefing-config.ts` owns the recipe's model
projection. It removes resolved work/status fields, excluded sources and raw duration
candidates. The internal planner uses selected duration sources with retained manual
state. `prepareBriefing` returns selected facts and input decisions to the private
inspector; it does not return internal context. `daily-brief-consumer.ts` serializes
that same selected projection and owns Daily Brief policy 2.1 instructions.
Recipe/policy versions contribute to the effective revision and result metadata.

### Travel facts in Daily Brief model input (Ticket 219)

Stages 1 and 2 are implemented on the combined travel release branch. `docs/LEGAL.md` L-001 bounds them:
Google route data reaches the model only as Cadence's own conclusions.

- `packages/core/src/types/briefing-travel.ts` defines `AdvisorTravelContext`, the
  optional `travel` block of a day context: Behavior Where (`not_set` means
  "location not set"), routing on/off, usual travel, route conclusions or an
  unavailable reason, learned habits, weather rule conclusions and both recent and retained label counts.
- `validateAdvisorDayContext` closes that block: enums, refs already in the
  context and bounded whole minutes or counts in the slots. It rejects any
  instant, duration, extra field or free text.
- `packages/core/src/services/briefing-travel.ts` owns `buildAdvisorTravelContext`
  (stored preferences plus optional conclusions) and `projectBriefingTravelFacts`.
  `projectBriefingContext` calls it to narrow the block to the facts the model
  receives. Conclusions shaped by a Calendar event need the Calendar source;
  a trip to an excluded stop withholds all conclusions, never part of them.
- `scopeBriefingContext` drops travel, so the planner never sees it; planner
  intervals would otherwise reveal travel timing.
- `lib/services/briefing-account-context.service.ts` derives stored Where, habit and
  label-count facts. Home and place text are read only to derive keys and references;
  neither reaches model input. The account workbench receives stored facts only.
- The live brief can return the route service's signed conclusions token. Admission
  verifies owner, local date, expiry, current source values and the complete Calendar
  snapshot, including events that did not become trips. Home, habits, timezone,
  occurrences and duration history are bound to the token. Delivery rechecks those
  stored sources when conclusions were admitted; token expiry during generation is
  still allowed. Missing or invalid evidence supplies no route or weather facts.
- `travelDurationHistoryRange` and `travelDurationRevision` share the planning and
  verification history definition. The route service also fences Home, habits,
  timezone and occurrence status before spending and before returning. Note edits
  alone do not invalidate paid routing work. Oversized signed snapshots are omitted
  within the existing token limit; the brief retains its stored facts.
- `lib/services/briefing-fixtures.ts` builds `travel_day` and `travel_unknown` from
  invented places and estimates through the real travel resolver (Maps Terms
  3.2.3(c)(vii)). `daily-brief-consumer.ts` appends `DAILY_BRIEF_TRAVEL_INSTRUCTIONS`
  only when the facts carry travel.

Paired tests: `tests/travel-model-projection.test.ts`, `tests/briefing-travel.test.ts`
(including no route duration, departure, arrival or derived time pair in the full
model payload) and `tests/briefing-account-context.test.ts`.

## Time helper (advisor plan, Phase 1C)

`packages/core/src/resolvers/time.resolver.ts` is the one place Cadence asks for the
time: `todayIn` (today's local date for a person or a Behavior), `localDateAt`,
`localDayBounds` (a half-open local day that can last 23 or 25 hours),
`zonedInstant` (wall-clock time with the "compatible" daylight-saving rule) and
`effectiveStartAt` (the time an Occurrence actually sits at). Core cannot read the
clock, so callers pass a `CadenceClock`: `systemClock` from `lib/services/clock.ts`
on the web, `fixedClock` in tests. Until per-day moves land, effective time is the
planned time; callers that use it pick up moves without another change.

`tests/scheduled-for-drift.test.ts` counts the lines that mention `scheduled_for`
or `scheduledFor` in each shipped source file and compares them with
`tests/fixtures/governance/scheduled-for-allowlist.json`, seeded with the 2026-11-16
readers. A new reader fails the build. Counts only go down as readers move to the
helper. Raise one only when the code needs the planned time on purpose (identity,
recurrence, export), with the reason in the pull request. Rules:
`docs/DATETIME_STRATEGY.md`, "Time helper" and "Moves".

## Historical completion timing resolver

`packages/core/src/resolvers/completion-timing.resolver.ts` owns sample eligibility,
deduplication, local clock conversion, circular median and sufficiency. Allowed
callers: `lib/services/advisor-day-context.service.ts`, synthetic
`lib/services/briefing-fixtures.ts`, and tests. UI, repositories and model prompts
must not recompute timing patterns. Paired tests:
`tests/completion-timing.resolver.test.ts`, `tests/briefing-completion-timing.test.ts`.
The strict context validator checks summary scope, counts, ranges and provenance;
`projectBriefingContext` removes deselected Behavior and timing facts.

## Advisor analysis ownership (Tickets 168–174)

Implemented in source September 26, 2026. `docs/TICKETS.md` owns acceptance.

- Ticket 168: `components/briefing/DailyBriefLauncher.tsx` and
  `lib/ui/daily-brief-session.ts` own presentation state and page-session reuse;
  `lib/ui/daily-brief.ts` owns bounded transport for web and desktop.
  `daily-brief.repo.ts` keeps admission ownership; presentation markers cannot
  override server quotas or disclosure fences.
- Ticket 169: `lib/db/advisor-analysis.repo.ts` reads the revision-fenced analysis
  snapshot. `lib/services/briefing-analysis-source.ts` projects it into opaque lane
  records; `briefing-account-context.service.ts` composes the read, disclosure
  gating, revision fence and tip fingerprints. Configuration selection never grants
  a source; the database enforces optional-source disclosure.
- Tickets 171–172: `packages/core/src/resolvers/briefing-analysis.resolver.ts` owns
  lane contracts, finding calculations and `selectBriefingTip`, paired with
  `tests/briefing-analysis.resolver.test.ts`. Allowed caller:
  `lib/services/briefing-pipeline.ts` (and the workbench through it).
  `packages/core/src/services/briefing-analysis.ts` owns the model projection of the
  one selected finding and the deterministic evidence line.
- Ticket 170: `packages/core/src/services/brief-travel-guidance.ts` projects existing
  `travel.resolver.ts` evidence for display beside the brief, paired with
  `tests/brief-travel-guidance.test.ts`. It never routes or estimates. Exact
  leave-by times stay in that line; the model never recomputes intervals. Ticket
  219 below owns the travel facts that may reach model input.
- Ticket 173: `briefing-pipeline.ts` selects findings; `daily-brief-consumer.ts`
  validates the tip and drops quoted or unsupported Note themes;
  `daily-brief.service.ts` records a tip only after a completed, current attempt.
  Workbench runs never read or record tip history.
- Ticket 174: `lib/services/briefing-analysis-fixtures.ts` supplies synthetic
  scenarios. Neither snapshot capture nor analysis calls Timeline/export
  maintenance or mutates source records.

No component, API route, provider adapter or prompt computes rates, fits or travel
intervals. These tickets add no connector registry, new connector or agent runtime.

### Historical workbench evaluation (Tickets 182–183)

`lib/services/briefing-history.service.ts` composes existing authenticated repositories,
`projectAdvisorCadenceSource`, `resolveBehaviorDurationSources`, and the existing
briefing pipeline for explicitly Retrospective evaluation. Synthetic fixtures shift
calendar dates through Temporal. It does not infer as-of status/Note state or bypass
production snapshot restrictions. `briefing-sequence.service.ts` uses the pipeline
for no-model selection and delegates validated generation to the comparison service.
Components render coverage and decisions; they do not calculate domain findings.
Focused history, sequence, budget and Days tests own these adapters.

## Integration operations ownership (Tickets 220–232)

Planned, not implemented. This section registers one new allowed-caller category,
**integration operations**, for the remote MCP server (`docs/MCP_INTEGRATION.md`).

| Layer | Planned location | May call | Must not |
|---|---|---|---|
| Operation contract | `packages/core/src/integration/` (Ticket 221) | Nothing outside core | Read the network, database, environment, or clock |
| Request context | `lib/integrations/request-context.ts` (Ticket 223) | Supabase client factory with a short-lived internal user token | Use the service role for user data |
| Integration operations | `lib/integrations/operations/read/` and `write/` (Tickets 224–225) | Existing services and core services through injected-client functions | Query tables directly, duplicate resolver rules, or call another transport |
| MCP transport | `app/mcp/route.ts`, `lib/mcp/` (Ticket 228) | Token verification, request context, integration operations | Call services, repositories, or resolvers directly |
| OAuth endpoints | `/oauth/*`, `.well-known` (Ticket 226) | OAuth repositories and token-endpoint functions | Read or write tracking data |

Integration operations are allowed callers of the same services that pages,
server actions, and API routes call: timeline, analytics, Behavior, Occurrence
status, Occurrence note, and occurrence-freshness services. They receive
`now` and the timezone through the request context. They reuse
`applyOccurrenceStatusTransition`, `updateOccurrenceNote`, and core
`createBehavior`, `updateBehavior`, and `setBehaviorActive`, so MCP writes
produce the same rows and status history as the web app.

Forbidden bypasses: no recurrence, Needs decision, adherence, or status logic in
`lib/mcp/` or `lib/integrations/`; no service-role reads of user data; no handler
that skips the scope check. This is one transport adapter over one contract, not a
connector SDK or provider registry. `npm run resolvers:check` still applies to every
new module. Required tests are named in Tickets 221–228 in `docs/TICKETS.md`.

### MCP Apps transport reads (Ticket 376, D36)

The trial tool `show_day` and the view resources are outside the contract registry, so
they cannot run through `lib/integrations/operations/`. They keep the same layers:

| Layer | Location | May call | Must not |
|---|---|---|---|
| Wire shape | `lib/mcp/apps/` (`show-day.ts`, `view-resources.ts`, `config.ts`, `day-view-html.ts`) | `getIntegrationDay`, `lib/integrations/transport-read.ts`, the contract's schema builders and validator | Decide a day's rows, grouping, Needs decision or a connector label; query a table; read another service |
| Admission and activity | `lib/integrations/transport-read.ts` | The per-grant rate limit and `recordIntegrationActivity`, as `operations/execute.ts` does | Return data when the limit or the activity write fails |
| Day projection | `lib/services/integration-day.service.ts` | `getIntegrationTimeline` and `readTimelineSourceEvidence` | Add a rule of its own; copy a Timeline field it does not name |
| Connector label reader | `lib/services/timeline-source-evidence.service.ts` | `resolveTimelineSourceEvidence` (core), the source-match and status-event repositories | Decide "from a connected service" outside the core resolver |

`lib/mcp/apps/` is the one place in the MCP transport that calls a service directly,
and it calls only `getIntegrationDay`. `show_day` adds no recurrence, Needs decision,
status or adherence logic: the day comes from the `get_timeline` read, and
`connector_completion` is the core resolver's `fromConnector`, the rule the web
Timeline uses. The web Timeline service and `show_day` share
`readTimelineSourceEvidence`. Cadence Chat builds its tools from the registry and never
calls these modules. Tests: `tests/mcp-apps-server.test.ts`,
`tests/mcp-apps-show-day.test.ts`, `tests/integration-day.service.test.ts`,
`tests/mcp-apps-chat.test.ts`.

### OAuth expiry maintenance (Ticket 232)

`app/api/occurrences/sync/route.ts` calls
`lib/services/oauth-maintenance.service.ts` only after scheduler authentication.
The service calls `purgeExpiredOAuthRecords` in `lib/db/oauth.repo.ts` using the
server-only client; only the existing purge RPC touches OAuth persistence. The
repository validates all seven raw counts and propagates cancellation. No
resolver, product-table access, new scheduler or client transport is involved.
Maintenance is independent of occurrence batch breaker/enablement/profile work;
the route awaits settlement on every authenticated exit. Tests:
`tests/oauth-maintenance.service.test.ts`, `tests/oauth-maintenance.transport.test.ts`,
`tests/oauth-maintenance-monitoring-route.test.ts`,
`tests/oauth-maintenance.local-integration.test.ts`,
`tests/oauth-integration.repo.test.ts`, `tests/occurrence-sync-route.test.ts`, and
`tests/sql/ticket-232-oauth-maintenance-smoke.sql`.

## Agent Calendar authorization (Ticket 187)

`google-calendar.service.ts` selects the explicit grant purpose before credential access.
Advisor day context, account briefing context and private history use only the agent grant.
`google-calendar.repo.ts` owns purpose-specific RLS tables and server-only credential RPCs.
The provider parser and pure Calendar resolvers remain shared. No resolver handles OAuth or secrets.
Pending range requests include grant purpose and client identity. Agent errors never use standard credentials.
Saved account cases containing Calendar inputs require an agent capture marker plus current owner, disclosure and connection fences before rerun.
