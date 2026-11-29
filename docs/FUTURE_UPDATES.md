# Future Updates

This document tracks ideas that are intentionally deferred until after the first build is complete.

Items in this document are not v1 requirements unless a future task explicitly moves them into the active product docs and tickets.

Rough feature ideas that are not ready for tickets live in
`docs/FEATURE_IDEAS.md`. That file is an idea inbox, not an implementation
contract.

## Day-progress timeline follow-ups

Tickets 132–137 now plan the continuous left-side timeline and read-only Google
Calendar context on web and desktop. Their planned product/UI contracts own
that scope; the original idea remains in `docs/FEATURE_IDEAS.md`.

The owner accepted Ticket 132's UI baseline on 2026-09-16 and prioritized
Ticket 134 infrastructure. Its `docs/EXTERNAL_EVENT_CONTRACT.md` preserves
scheduling facts for future consumers without implementing those consumers.

Tickets 144–145 cover the reusable integration playbook and original consumer
planning. The September 20 correction replaces the external advisor with an
in-app horse briefing. `plans/first-external-consumer.md` retains its path and
now defines the corrected flow. Tickets 146–148 own bounded facts/history,
first-party generation with OpenAI Luna 5.6, and the automatic dismissible bubble.
Existing sign-in replaces delegated consumer authentication. The implementation
and synthetic verification are recorded in `qa/in-app-daily-brief.md`; hosted,
installed-desktop and real-data release evidence remain separate.

Tickets 142–143 implement optional default Behavior duration and scheduled archive.
Those planning fields are no longer deferred; source and release evidence remain
in `STATUS.md` and `docs/qa/behavior-planning-fields.md`.

Tickets 151–155 now plan an internal briefing workbench: versioned configuration,
curated references, deterministic read-only scheduling options, comparison previews
and reviewed preset rollout. These controls are not implemented. Open-ended research,
a public tuning dashboard and execution of suggested moves remain outside this slice.

Still deferred:

- Minor Timeline visual polish after connector infrastructure.
- Applying advisor suggestions or rearranging a schedule. Cadence Daily Brief
  may suggest priorities, timing, sequence, and schedule changes under Tickets
  146–148, but it cannot execute them.
- A write/execution phase for Cadence Daily Brief. This is intended future work,
  not a permanent exclusion. It needs separately scoped operations, permissions,
  preview, explicit human approval, stale-context checks, conflict handling,
  idempotency, audit history, revocation, and atomic apply behavior. Read and
  execution grants remain separate.
  Owner request (Ticket 184 review, October 16, 2026): when a brief offers a
  supported time, let the user move that day's Behavior to it with one action
  after a confirmation step. Start with Cadence Behaviors for the current day.
  Moving external Calendar events comes later and needs a Calendar write grant.
- An external advisor transport. The in-app briefing needs no delegated
  consumer or generic connector framework. The remote MCP server is no longer
  deferred; see "MCP server follow-ups" below.
- Two-way Calendar sync and source-event editing.
- Connectors beyond Google Calendar and the Outlook, iCloud, and Hevy sources
  locally implemented in Tickets 233–240, with live/release acceptance open under 228. Focus Keeper capabilities remain unverified.
- Generic CalDAV coverage for providers such as Fastmail, Zoho, and Yahoo. Each
  needs its own authentication research and ticket. Not implemented.
- Read-only subscription-feed calendars, such as Proton shared links. Link
  possession and freshness limits need disclosure. Not implemented.
- EventKit access to local-only Mac calendars. It is a native permission, not a
  web-capable connector, and is outside the approved iCloud path.
- Apple Account "supported app" authorization for iCloud, if Apple publishes a
  developer path. It could replace app-specific passwords.
- Hevy early-stop pagination or change-feed reads, after Hevy documents workout
  ordering or creation events. Ticket 311 tests both live for connector completion.
- Connector completion follow-ups (decision D28, Tickets 310–324), each needing its own
  ticket and decision:
  - A second completion source. Focus Keeper is an unverified candidate. It is the
    first real test of the shared structure.
  - Webhook intake for a source that offers it. Hevy does not.
  - Completion timing facts in Daily Brief, under the Daily Brief choice that covers
    the source.
  - A calendar event as a completion suggestion, for example "Therapy" when its event
    ends. A scheduled event is weaker evidence than a recorded activity, so this would
    ask first.
  - Storing a routine's name or contents. D28.3 keeps digests only.
  - Filling tracked time from a workout's duration.
  - Completing an Occurrence from a workout on another day.
  - Sources that report totals or thresholds, such as step counts.
- Different or multiple accounts per provider for one Cadence account, and
  connector access in account-free desktop mode.
- New timezone controls and daylight-saving presentation refinements. Existing
  timezone and day-boundary correctness remains required for the planned feature.
- Native mobile implementation, web offline caching, and closed-app helpers.

Promote these separately only when their own scope is approved. Ticket 134
capability research is recorded in `docs/qa/google-calendar-capabilities.md`.

## Day notes and Periods in the other brief paths

The layered workbench recipes and the ChatGPT-plan device path do not read day notes or Periods yet; only the hosted brief's opening does (Ticket 367, D35).

## Stored Period note shortcuts

The Period note field offers lines that repeat across Period notes, worked out on each read by the rule Occurrence notes and day notes use (`repeatedNoteLineProposals`). Nothing is stored, so a person cannot keep, edit or dismiss one, Settings does not list them, and the model pass that proposes patterns does not read Period notes. A stored pool needs a `period_notes` row in `note_shortcut_states`, whose ID check constraint must be dropped and added again (outside the standing approval for additive pushes), a read function for the pool's context, a sync contract version so the Mac accepts the new ID, and Mac storage. Do it with or after Ticket 374.

## AI-friendly routing provider for prose-level travel reasoning

Follow-up logged November 25, 2026 (unscheduled; cross-referenced with `docs/LEGAL.md` **L-001**
and `docs/DECISIONS.md`, 2026-11-25):

- Today, Cadence keeps Google Routes under `L-001`'s conclusions-only regime and uses a hybrid
  UI in Advisor Chat (deterministic fit/conflict conclusions and free windows sent to the model;
  exact leave-by times and durations rendered directly by Cadence in structured inline travel
  cards without passing raw Google Maps durations to the model).
- Investigate an AI-friendly routing provider — such as **OpenStreetMap / Valhalla** (self-hosted
  or hosted ODbL routing) or **Google Maps Grounding Lite** (under Maps Service Specific Terms
  §10.2.1) — so future Advisor turns can reason directly over travel durations, transit options,
  and mode trade-offs in prose without `L-001` restrictions.

## Confirmation gate for Calendar-informed Advisor Chat writes

Deferred security-hardening / potential feature logged November 25, 2026 (unscheduled;
tracked for risk review in `docs/LEGAL.md` **L-027**):

- Today, Advisor Chat executes the first eligible single-record write immediately with
  an **Undo** action (`lib/services/chat/chat-turn.ts`, T12), while Behavior changes and
  subsequent writes wait for a `Yes / No` confirmation card.
- Because external calendar event titles and locations (`list_calendar_events`) can
  originate from third-party invites, a future defense-in-depth hardening option is to
  disable the immediate-write shortcut—requiring an explicit `Yes / No` confirmation
  card—whenever a Chat turn (or earlier history in the same conversation) has read
  untrusted external calendar text.
- Deferred for now because Google Cloud Model Armor (`INSPECT_AND_BLOCK`, Cloud Logging
  OFF) plus in-app sanitization satisfy Google's MCP prompt-injection screening rule, and
  immediate Chat writes remain low-blast-radius, local-only, non-destructive, and
  reversible via Undo. Revisit before adding irreversible or outbound Chat actions, or
  if Model Armor is ever removed.

## Day note follow-ups

Found during Ticket 292 review and acceptance on November 11, 2026. Neither is scheduled.

- **Re-import after a failed day-note step.** When the day-note step of a web BehaviorLog
  import fails after the product records are written, a second import of the same file may
  offer no apply action, because the product records already match. The file still holds
  the day notes. Rare; not verified at runtime.
- **Shortcut evidence from future days.** Only day notes dated today or earlier count
  toward a Day note shortcuts suggestion. A note saved on a future day does not count until
  that day arrives. Decide whether future-dated notes should count.
- **Notes stored with a lone carriage return.** A day note or Occurrence note stored with a
  lone CR (no LF) still cannot be edited from the web form after PR #213, which normalizes
  only CRLF so desktop and MCP keep matching old notes. A hosted data cleanup would fix it
  and needs the owner's authorization.
- **Mac conflict review for day notes.** The Mac sync conflict review shows raw JSON for
  both day-note versions.
- **BehaviorLog day-note apply steps.** Run the import and restore apply steps for day notes
  on a throwaway test account; Ticket 292 acceptance verified only the previews.

## Public product surfaces

Cadence's public-product direction is documented in
`docs/PUBLIC_PRODUCT_ARCHITECTURE.md`.

Deferred surface work includes:

- broader workspace restructuring or moving Next.js out of the repository root,
- mobile app.

Do not implement these without a scoped ticket.

Tickets 107–114 implement the macOS desktop app and incremental extraction
of `packages/core` and `packages/ui`. Their contract lives in
`docs/DESKTOP_BUILD.md`. Ticket 115 defers Apple-trusted distribution. Tickets
116–122 plan optional Google account linking and offline-capable desktop
synchronization. Intel releases and desktop email delivery remain deferred.

Ticket 116's contract is active product architecture, not a future idea.
Tickets 117–122 own its implementation. A hosted change journal remains future
work unless Ticket 120 measurements prove the bounded snapshot design
insufficient.

Implemented surface work:

- Astro marketing site under `apps/marketing`.

## Product map follow-ups

The product map (`docs/PRODUCT_MAP_GUIDE.md`) and its features and journeys landed on
November 20, 2026. The owner asked for two later passes:

- A full UI copy audit: read every piece of in-app text, notice or not, against
  `PRODUCT.md` voice and the text styles in `DESIGN.md`, and propose wording fixes for
  owner review. The notices library covers notices first; this pass covers the rest.
- A comprehensive journey pass: rewrite `docs/UX_JOURNEY_INVENTORY.md` journeys from
  how people use Cadence today (advisor, Chat, Mac, connectors), not only the
  interaction re-filing done on November 20, 2026. J06 and J07 still hold many
  interactions each.

Other open items:

- Desktop-only screens link to the map at component-family level only, because the
  design-system manifest lists web components. A Mac component inventory would let
  the map name Mac components.
- `design-system.usage.json` misses 15 component uses the map's scan finds;
  `npm run map:check` reports them as warnings. Regenerate it on the owner's Mac with
  the design-system-bench verifier, which this container does not have.
- MCP tools link to the services their handlers call, but not yet to features or tables:
  they reach data through database functions and helper calls, so the link needs a
  function-level call graph rather than the map's file-level import scan.
- 21 tokens in `app/globals.css` and the marketing stylesheet have no description
  comment; the map warns about them.
- Notices in the remaining areas: Settings, Behaviors, connectors (Calendar, Hevy,
  travel), export and restore, sign-in, onboarding, Chat and the advisor's tips,
  plus reminder and email words (`channel` reminder and email, from
  `docs/NOTIFICATION_SPEC.md` and the Sequenzy templates). The owner asked for these
  after the advisor work merges (product map answer 8). Each area moves its notices
  into `packages/core/src/notices/catalog/`, lowers its counts in
  `tests/fixtures/notice-role-allowlist.json`, and adds `previous` records for any
  wording or style change.
- Ended and Paused web (PR #328) added raw status and alert lines in
  `BehaviorList.tsx`, `BehaviorRunControls.tsx` and the action results in
  `BehaviorRunNotices.tsx`; #319 added one in `OccurrenceMarkDetails.tsx`; #325 added three in `components/chat/`. Move them into
  the catalog with the remaining areas.

## Agent readability roadmap

The Ticket 031 marketing site includes static HTML, Markdown mirrors,
`llms.txt`, `llms-full.txt`, a route manifest, sitemap, and robots output.

Deferred agent-readability work:

- Add a server or edge log measurement pipeline for agent and crawler traffic.
  Client-side analytics cannot measure this traffic because agents and crawlers
  do not execute JavaScript.
- Revisit emerging agent discovery and verification layers when they become
  stable enough to adopt, including Web Bot Auth or `Signature-Agent`, inline
  `text/llms.txt`, MCP server cards, A2A agent cards, and agentic-commerce
  protocols.

Do not add measurement providers, bot-management rules, MCP tools, or emerging
agent-commerce protocols without a scoped ticket and privacy review. Tickets
220–232 are that scope for the Cadence MCP server, and Ticket 231 is its privacy
review. MCP server cards remain deferred.

## MCP server follow-ups

The owner approved the remote MCP server and Claude and ChatGPT plugins on
2026-10-18 (Tickets 220–232; `docs/DECISIONS.md`, `docs/MCP_INTEGRATION.md`).
These related items stay deferred until separately scoped:

- MCP Apps views after the first one. The owner moved MCP Apps into scope on
  November 25, 2026 (D36): Tickets 375–381 cover the "Cadence day" view, and Ticket 382
  holds the later views (Needs decision, weekly adherence review, Behavior preview and
  confirm, and more controls in the day view). On November 28, 2026 (D38) the owner moved
  those views ahead of the directory submissions: Ticket 388 ranks them and splits one
  ticket per view. A view with no ticket stays deferred. Gemini Enterprise stays out.
- A REST API and webhook adapter over the same operation contract.
- Facets sync. Tickets 220–232 add only foundations: client attribution,
  retry-safe writes, external record links, and "changed since" reads.
- A local stdio MCP server for account-free desktop data, which never reaches
  the hosted server.
- Per-event client provenance in synced status history and BehaviorLog exports.
  In v1, hosted integration activity records which client made a write; synced
  tables do not change.
- MCP prompts, and MCP resources other than view HTML. V1 exposes tools only; D36 adds
  resources for MCP Apps view HTML alone (Ticket 376).
- An OpenAI-compatible profile tool. The optional `openai/profile` marker
  requires an identity-only output schema incompatible with `get_account_context`.
  V1 connects without it; account labels and duplicate detection may be less reliable.
- A production sign-in path for directory reviewers. It needs an owner decision.

## Paid shared account and speech features

Future commercial work may add:

- paid product capabilities that do not gate the account synchronization
  planned in Tickets 116–122,
- optional cloud sync for a future mobile client,
- future speech-to-speech AI behavior-review features.

Billing, general AI chat/coaching and audio speech remain deferred. The in-app
read-only horse briefing is the narrow implemented AI feature under Tickets 146–148.
It adds no payment infrastructure, subscription gate, general chatbot or voice.

## ChatGPT plan follow-ups

Tickets 294–300 let a signed-in Mac user run the Daily Brief on their own ChatGPT plan
(`docs/DECISIONS.md`, 2026-11-07, D27). These follow-ups are deferred. Each needs its own
ticket and owner decision.

- **"Continue with ChatGPT" as a Cadence login on web.** OpenAI offers identity sign-in only
  as a limited trial for selected partners. It needs a client ID from OpenAI through its
  interest form (`https://openai.com/form/sign-in-with-chatgpt-interest/`). Web sign-in
  stays Google only until then.
- **ChatGPT plan usage in the hosted web app.** OpenAI's program requires a 127.0.0.1
  callback and tokens kept in the user's own local or self-hosted runtime, and a remotely
  hosted app needs OpenAI's approval
  (`docs/LEGAL.md` L-017). The web Daily Brief keeps Cadence's OpenAI key.
- **Agentic features on the account-free Mac through ChatGPT.** Owner direction, November
  12, 2026 (not a priority yet): a Mac in local mode could use the user's ChatGPT account
  for the in-app agentic features, starting with the Daily Brief. Using them everywhere
  still needs a Cadence account. Once OpenAI approves ChatGPT sign-in and plan usage,
  Cadence account users could also apply their OpenAI subscription across Cadence. Today
  the brief context comes from Cadence's server, so the Mac must be linked to an account.
  A local brief needs the context builder and validator to run on the Mac (they use
  `node:crypto` today) and sees only the Mac's own data, since connectors are hosted.
  Tickets 294–300 stay as built; this adds a second path and needs its own ticket.
- **Pricing proposal: a discount for bringing a ChatGPT plan.** The Daily Brief model costs
  Cadence about US$0.13 a month for a typical user (`docs/COSTS.md`), so a discount could be
  at most about 13 cents a month. A stronger model or more briefs for plan users may be worth
  more than a discount. Billing is not launch scope; this needs a billing ticket first.
- **In-app agent chat on the user's ChatGPT plan.** An owner idea from November 7, 2026: a
  chat inside Cadence that runs on the user's ChatGPT plan. It is out of v1 scope, because
  `AGENTS.md` lists general AI coaching and chat as out of scope. It needs its own product
  decision covering tools, writes, safety and cost. Tickets 294–300 build nothing for chat.
  They keep the ChatGPT connection and streaming adapter free of Daily Brief specifics, so
  such a feature could reuse them (`docs/TICKETS.md`, Tickets 294–300 shared rules).

The owner decides when to submit OpenAI's interest form for web sign-in and hosted plan
usage. No ticket asks for it now.

## Location permission VM images

A spike on October 27–29, 2026 showed that Cadence for Mac's location permission
states can be tested in disposable Tart VMs: one image per state (never asked,
allowed, denied), each set by the owner once. `scripts/location-vm.mjs` installs a
published DMG in a copy, checks Gatekeeper, reads the Device location line, presses
**Check again** and **Open Location Services**, and deletes the copy. VMs cannot get
a position fix, so fix and route checks stay on real hardware. Details, evidence and
setup: `plans/2026-10-27-location-vm-images.md`.

Future work may make these runs part of installed acceptance. The spike also found
that an answer to the first prompt given after Cadence's 12-second request deadline
is lost; that fix needs its own ticket.

Platform impact: desktop only. Web, marketing and future mobile: not applicable.
Messaging impact: none.

## Web PWA and offline support

Future work may add:
- Installable PWA metadata
- App shell caching
- Cached timeline access
- Local pending status changes while offline
- Upload of pending changes when the connection returns
- Sync conflict handling

Do not implement this in v1.

This restriction applies to the web app. Desktop tracking uses local SQLite
and requires offline writes. Tickets 116–122 may activate its mutation outbox
and cursors without authorizing web offline work.

## Local pending action queue

If web offline status logging is added later, use a small local pending action queue rather than cookies.

Candidate storage:
- IndexedDB
- LocalStorage only if the queue remains very small

Pending action shape should include:
- occurrence_id
- user_id if available locally
- desired status
- note change if included
- local action timestamp

Future sync rules must answer:
- What happens if the occurrence was changed on the server before sync?
- Whether latest explicit user action wins
- Whether the user should review conflicts
- How pending actions are surfaced in the UI

## Future cache resolver

If offline/PWA support moves into scope, add:
- `/lib/resolvers/cache.resolver.ts`
- tests for cache shape and pending action planning
- service worker or PWA config files

The cache resolver should stay pure and should not read browser APIs directly.

## Never-run Mac or macOS user test workflow

A future development or test workflow could install Cadence from the candidate DMG on a
Mac, or a macOS user, where Cadence never ran. It would cover the first permission
prompts (location and notifications), the denied state after turning Cadence off in
System Settings, and the first account link.

It is not a release gate, ticket gate or development requirement until it is adopted
into a workflow (`docs/DECISIONS.md`, 2026-10-27). Creating the macOS user stays an
owner action.
