# AGENTS.md

## Project

This repository contains Cadence, a public, open-source personal behavior
tracker product. Its public positioning is "behavioral remodeling assistant"
(`docs/NARRATIVE.md`; `docs/DECISIONS.md`, 2026-11-13, D30). The implemented surfaces are an authenticated web app for one
account at a time, a separate public Astro marketing site under
`apps/marketing`, a macOS desktop app under `apps/desktop`, a remote MCP
server, and Claude and ChatGPT plugins under `integrations/`.

The app lets a user create recurring behaviors, view scheduled occurrences in a timeline, and manually mark each occurrence as Completed or Not Completed. Unmarked occurrences remain Unresolved, and prior-day unresolved occurrences are grouped under Needs decision.

Cadence may support many independent accounts, but each account remains
single-player. This is not a general productivity app, not a social habit
tracker, not a collaboration product, and not an
admin-heavy SaaS product.

Cadence also serves as a practical reference implementation of the BehaviorLog
Bundle standard: `https://github.com/emixd12/BehaviorLog-Bundle`. Since D30 the
standard supports the product story; promoting it is not the product's purpose.

## Primary stack

- Next.js App Router
- TypeScript
- Supabase Postgres
- Supabase Auth: Google, email and Apple sign-in, live on web since November 13, 2026 (D31)
- Supabase Row Level Security
- Tailwind CSS
- shadcn-style components where useful
- Sequenzy for email reminders
- Web Push for browser notifications
- Vitest for resolver tests

Public-product surfaces are scoped in `docs/PUBLIC_PRODUCT_ARCHITECTURE.md`.
The Astro marketing site is implemented as a sibling app. Tauri desktop and
shared-package work is implemented under Tickets 107–114. Ticket 115
(Apple-trusted distribution acceptance) is complete: notarized Cadence for Mac
builds are published on the public `desktop-stable` release. macOS 14 runtime
testing is owner-deferred; the compiled minimum does not establish compatibility.
Tickets 116–122 implement optional Google
account linking and offline-capable desktop synchronization. The desktop track
uses Tauri v2, Vite, React, and local SQLite. Next.js stays at the repository
root. Tickets 146–148 implement the authenticated Cadence Daily Brief in-app horse
briefing; since advisor Phase 3 (2026-11-18) it can move today's items when the person
says Yes (`docs/DECISIONS.md`). Tickets 220–232 implement one remote MCP server, a
Cadence-owned OAuth server, and Claude and ChatGPT plugins; the MCP server is
live on production since October 29, 2026 (Ticket 232). See
`docs/MCP_INTEGRATION.md` and `docs/MCP_CONTRACT.md`. Tickets 375–382, 388 and 389 plan MCP Apps:
views that the MCP server serves and an AI client renders (`docs/DECISIONS.md`,
2026-11-25, D36). The server (Ticket 376) and the "Cadence day" view (Ticket 377,
`packages/mcp-views`) are implemented behind `CADENCE_MCP_APPS`, off in production; host
acceptance (Ticket 378) is not. Tickets 233–240 implement
read-only Outlook Calendar, iCloud Calendar, and Hevy workout-timing connectors on
web and linked desktop; the hosted connectors run on production since October 23,
2026. Ticket 241 owns final disclosure/evidence review; connector release steps 6–7
(production smoke on the owner's accounts and public disclosure copy) and
installed connector acceptance remain open. Tickets 263–285
implement the travel advisory revamp (`docs/DECISIONS.md`, 2026-11-04). Tickets 294–300
let a signed-in Mac user run the Daily Brief on their own ChatGPT plan
(`docs/DECISIONS.md`, 2026-11-07, D27). Tickets 310–324 plan connector completion: a
Behavior can be marked Completed from activity recorded in a connected service, starting
with Hevy (`docs/DECISIONS.md`, 2026-11-10, D28). Tickets 310–324 are complete; connector completion is on in
Production since November 13, 2026. Tickets 356–365 plan alongside Behaviors and the guessed Where
(`docs/DECISIONS.md`, 2026-11-25, D33); none has started. Tickets 331–337 add sign-in by email and Apple beside Google, on Supabase
Auth (`docs/DECISIONS.md`, 2026-11-13, D31); email, Apple and Settings sign-in methods are
live on web since November 13, 2026; the Mac gets them in its next release. Mobile and broader
workspace restructuring remain deferred. The owner
intends an iPhone app and a Mac App Store listing near launch (D30). Neither has tickets;
the launch narrative is written for them, and no mobile code starts without a ticket.

## Codebase map

`docs/ARCHITECTURE_MAP.md` holds the full map: flows, per-area gotchas and the table
of edits that must happen together. Read its section for an area before you first work
there. It is a navigation aid, not a source-of-truth document. This section is the
short version.

`architecture-map.json` (built from `config/architecture-model.json` via `npm run arch:build`)
holds the canonical kebab-case system handles, Altitude-2 modules, and indexed flows; read the
JSON directly instead of parsing the static explorer HTML in `apps/architecture-map/dist`.

Where code lives:

| Path | Role |
|---|---|
| `app/`, `proxy.ts` | Web app. `proxy.ts` is the request proxy; there is no `middleware.ts`. MCP is `app/mcp/route.ts` (`/mcp`), OAuth is `app/oauth/` |
| `components/`, `lib/ui`, `lib/types` | UI and client helpers. Cadence for Mac compiles these too |
| `lib/services`, `lib/db` | I/O services and repositories. `lib/db/database.types.ts` is generated |
| `packages/core` | `@cadence/core`: pure resolvers, portable services, MCP contract, notices. Import by subpath |
| `packages/ui` | `runtime.tsx`, `tokens.css`, `fonts.css` only |
| `apps/desktop` | Tauri app. One IPC command, `local_store`; Rust in `src-tauri/src` |
| `apps/marketing` | Astro static site |
| `supabase/migrations`, `tests/sql` | Schema and psql smokes |
| `scripts/check-*.mjs` | The checks behind the `*:check` commands |

How a web write moves: component form → Server Action beside the page
(`app/(app)/*/actions.ts`) → `lib/services/*.service.ts` → core planner or resolver →
repository or database function. Scheduled work starts from the routes in
`vercel.json`. The Mac replaces Server Actions with `apps/desktop/src/local-actions.ts`
and the hosted database with SQLite.

Setup facts:

- Use Node 24. A new worktree needs `npm ci` before any check runs.
- One test file: `npm run test -- tests/x.test.ts`. One test: add `-t "name"`.
- `npm run typecheck` and `npm run test` do not cover everything. Root `tsc` excludes
  `apps/**`: run `npm run desktop:build` after changing a component the Mac shares.
  `tests/sql/*.sql`, `*.local-integration.test.*`, the `desktop-*-contract` tests and
  `*.live.test.ts` skip or do not run without their own setup.

Footguns that cost a second commit most often:

- Adding or removing a `<button>`, link, form control or `onClick`-style handler changes
  that file's `interaction_marker_count` in `interaction-registry.json`. Update the
  count and the interactions that cite the file.
- A floor, window, order or threshold that decides something from a person's data has a
  row in `docs/RULES_REGISTER.md`. Update the row when you add or change one.
- A new environment variable needs a line in `.env.example`. A new core resolver needs
  an entry in `scripts/check-resolvers.mjs`, a paired test and `docs/AGENT_RESOLVERS.md`.
  A new token in `packages/ui/tokens.css` needs a description comment.
- A shared component must not import `next/*`, a Server Action or server-only code.
  Use `RuntimeLink` and `useRefresh` from `@cadence/ui/runtime`.
- Code in `packages/core` must not read the clock or use names such as `process`,
  `window`, `fetch` or `document`, even as local variable names (`npm run core:check`).
- `app/` and `components/` must not contain `.rpc(`, `.upsert(` or recurrence and
  reminder field names; `npm run resolvers:check` matches the text.
- Never edit or reformat an existing migration. Later migrations patch function
  bodies by text match, and tests read migration files.
- A new MCP tool, a sync contract bump and a desktop SQLite migration each touch a
  fixed list of files. Follow `docs/ARCHITECTURE_MAP.md`, "Edits that must happen
  together".
- Before you allocate a ticket, decision, messaging or legal number, or a sync
  contract or SQLite schema number, run `npm run ids:next`. It reads `origin/main` and
  every remote branch and names the branch that holds the highest number.
- `STATUS.md` must stay under 40,000 bytes. Run `npm run status:archive` only on a
  branch named `chore/status-archive`, as its own docs-only PR, never inside a feature
  commit. `npm run git:fresh` says when it is due.
- Web and Mac code reads `localStorage` and `sessionStorage` only through
  `lib/ui/browser-storage.ts`. ESLint rejects direct access.
- A Supabase select that embeds a table linked by more than one foreign key needs a
  `!<foreign_key>` hint. `npm run resolvers:check` fails without it.
- `.githooks/pre-push` runs the four fast checks, a short list of governance tests and
  `vitest related` before every push. Skip it with `CADENCE_SKIP_PRE_PUSH=1` and say
  why in the PR.
- The retired email provider's name fails `npm run agents:check` in these documents,
  as a substring. Write "send again" for the verb.

`docs/git-friction-audit.md` records which of these recurred in recent history and
the automation proposed for each.

## Agent operating model

Before implementing a task, read in this order:

1. `AGENTS.md`
2. `STATUS.md`, in full. It is bounded to 40,000 bytes and holds open work and
   recent entries. Older history lives in `docs/status/archive/YYYY-MM.md`;
   `docs/status/README.md` maps each ticket number to its archive file. Search
   the archive with grep when a task needs history. Never read it in full.
3. `docs/OPERATIONS.md`, these sections for every task: "Current state",
   "Setup", "Required commands" and "Dagger checks" (under "Standard
   verification"), "Source-of-truth order", "Secrets and local files" and
   "Status updates". Read another section only when the task touches its area.
4. Provider or governance docs relevant to the task:
   - `docs/SUPABASE_WORKFLOW.md`
   - `docs/SEQUENZY_WORKFLOW.md`
   - `docs/DATETIME_STRATEGY.md`
   - `docs/ROUTE_MAP.md`
   - `docs/AGENT_RESOLVERS.md`
   - `docs/VERCEL_WORKFLOW.md`
   - `docs/CRAWL_POLICY.md`
5. Product source-of-truth docs relevant to the task.
6. Existing tests and implementation.

For an audit or a change to a security boundary, read the private history for the
affected paths before editing. This includes ordinary work on credentials, provider
requests, dependency locks, authorization and model-driven writes. Use
`node scripts/security.mjs context --path <repo-relative-path>`. Repeat `--path` as
needed. Follow `docs/SECURITY_CONTEXT.md` for scope, access and recording evidence.
Keep private results out of public issues, commits, pull requests and CI logs.

`STATUS.md` is a current-state ledger. Update it when a ticket starts, completes, becomes blocked, is reopened, or materially changes scope. Do not use it to expand product scope.

If a user prompt conflicts with the docs, report the conflict before editing. If the user intentionally changes product direction, update the relevant docs in the same task.

Installed desktop testing uses dev-signed builds under the owner's standing approval (`docs/DECISIONS.md`, 2026-10-23; commands in `docs/DESKTOP_RELEASE.md`, "Dev-signed builds"). Apple notarization submissions and any publication still need the owner's instruction each time.

Every new or materially changed product/design ticket must state its impact on
web, desktop, marketing, and future mobile. Each platform entry needs an
implementation reference, a follow-up ticket, or an explicit not-applicable
reason. Each such ticket also states its messaging impact: "none" or the
`docs/MESSAGING_CHANGES.md` entry IDs it logged. Use the existing interaction
registry and design-system catalog for cross-platform evidence; do not create a parallel decision inventory.

## Installed and live acceptance

Agents run installed desktop and live checks themselves. Step one of every run is the
test-access preflight for its suites: `npm run qa:preflight -- --suite <suite>` (suites
in `.agentic/test-access.json`; `docs/qa/agent-secrets.md`). It renews what agents may
renew. Exit 10 prints one numbered owner list: send it as one message, end the turn and
rerun the preflight after the owner answers. Then use the first step in this order that
can answer the question:

1. Read state without the UI: read-only SQLite on the installed database, the app's
   APIs as the signed-in user, and logs.
2. Use the web app in the in-app browser. Desktop Settings and Behaviors use the
   same components and the same hosted server.
3. Drive the Mac app window with Computer Use or the apple-automation skill.
4. Ask the owner only for steps that stay the owner's: sign-ins and credentials, consent or permission prompts, provider revocation, settings
   that change synced data or send data to a provider, and creating macOS users.
   Sign-in, credential, consent and permission asks come only from the preflight's list.
   Agents may quit Cadence for Mac with a normal quit event (`docs/DECISIONS.md`,
   2026-11-21).

For test accounts A and B, sign-ins, consent, provider-sending settings, test Calendar
fixtures and permission grants in the Cadence QA Chrome profile are agent steps, using
the "Cadence Agents" vault and `scripts/acceptance/google-signin.mjs`. Agents also
re-enroll the kept Cadence sessions, connect A's Outlook, iCloud and Hevy test identities,
and sign Cadence for Mac in as A on test devices. The owner still sets each paid test's
spend cap and creates the vault items (`docs/DECISIONS.md`, 2026-11-06, "Agents act as the
test accounts, end to end", and 2026-11-07, "Agents also renew sessions, connectors and
test-device sign-in").

Send owner asks as one numbered list. If a tool is missing, name it and ask the
owner to enable it instead of handing its work to the owner. Test devices other
than the owner's Mac are driven over Tailscale SSH with `scripts/test-device.mjs`
(`docs/TEST_DEVICES.md`). Desktop suites: `desktop-owner-mac`, `desktop-test-mac` and
`desktop-release`. Procedure: the project skill `.claude/skills/desktop-acceptance` and
`docs/DESKTOP_RELEASE.md`, "Agent-run installed acceptance".

MCP and AI-client acceptance follows the same rule, with suites `mcp-local`,
`mcp-protocol`, `mcp-clients` and `mcp-web`. Agents run every tier from the
command line: the protocol suite, headless clients, and ChatGPT web and Claude web
in the dedicated QA Chrome profile. They check each step against Cadence's own
records with `npm run mcp:watch`, and resume from the run ledger in
`.intent/acceptance/<run-id>/`. Agents sign in as test accounts A and B from kept
sessions, re-enroll those sessions when they end, click consent for them and read
agent-scoped keys through `npm run agent:secret`. The owner keeps the owner's own
sign-ins, creating keys, vaults and service accounts, owner-secret approvals and
release decisions. Run the testing agent as a
top-level agent so it can ask the owner directly, one numbered list per batch, and
never ask the owner to report outputs. Procedure: the project skill
`.claude/skills/mcp-acceptance` and `docs/qa/mcp-server.md`, "Automated acceptance".

## Source-of-truth documents

Product and implementation docs:

1. `/docs/PRODUCT_SPEC.md`
2. `/docs/DATA_MODEL.md`
3. `/docs/RECURRENCE_RULES.md`
4. `/docs/UI_SPEC.md`
5. `/docs/USER_FLOWS.md`
6. `/docs/INTERACTION_REGISTRY.md` plus `/interaction-registry.json`
7. `/docs/NOTIFICATION_SPEC.md`
8. `/docs/EXPORT_FORMATS.md`
9. `/docs/AGENT_RESOLVERS.md`
10. `/docs/ROUTE_MAP.md`
11. `/docs/DATETIME_STRATEGY.md`
12. `/docs/SUPABASE_WORKFLOW.md`
13. `/docs/SEQUENZY_WORKFLOW.md`
14. `/docs/OPERATIONS.md`
15. `/docs/TICKETS.md`
16. `/docs/DECISIONS.md`
17. `/docs/FUTURE_UPDATES.md`
18. `/docs/PUBLIC_PRODUCT_ARCHITECTURE.md`
19. `/docs/VERCEL_WORKFLOW.md`
20. `/docs/CRAWL_POLICY.md`
21. `/docs/DESKTOP_BUILD.md`
22. `/docs/DESKTOP_DATA_MODEL.md`
23. `/docs/DESKTOP_PARITY.md`
24. `/docs/INTEGRATION_PLAYBOOK.md`
25. `/docs/MCP_INTEGRATION.md`
26. `/docs/MCP_CONTRACT.md` (Ticket 221)
27. `/docs/MESSAGING_CHANGES.md`
28. `/docs/COSTS.md` — update it in the same change as any new paid provider call
29. `/docs/NARRATIVE.md` — positioning, public claims and the marketing register

## iOS running plan

`docs/IOS_PLAN.md` (hub and decision inbox) and `docs/ios-plan/` (modular specs) form a
running blueprint for a future iPhone app, Apple Watch app and Mac App Store listing.
They are not source-of-truth documents and they authorize nothing: mobile and Mac App
Store work stay out of scope until the owner activates the track (`docs/DECISIONS.md`,
2026-11-18 and 2026-11-25).

- The blueprint follows web development. It never blocks or changes a web ticket, a merge
  or a deployment. Web tickets owe it nothing beyond their "Future mobile" line.
- A refresh runs through the `ios-plan-sync` skill (on an every-other-day schedule), in a
  docs-only pull request that touches `docs/IOS_PLAN.md` and `docs/ios-plan/` alone. It
  auto-ports routine web additions using the standing port rules and logs an Open Question
  in `docs/IOS_PLAN.md` only when a change touches an iOS-only surface or App Store rules.
- An owner decision about the plan is the one other way it changes. That pull request
  records the decision in `docs/DECISIONS.md` and updates the blueprint, and where needed
  this section and the skill, together. It stays docs-only.
- Its `IOS-` step IDs are not ticket numbers. Do not cite them in tickets or code.

## Messaging changes

Messaging and compliance is a separate track from development. When a feature
changes what Privacy, Terms, Trust, in-app disclosures, the user guide, marketing or
a provider submission should say, log an entry in `docs/MESSAGING_CHANGES.md` and
continue. These entries never block development, merges or deployments.

- Do not edit that text, or tests that assert it, unless the ticket says so.
- Messaging work runs in its own tickets (Tickets 245 and 246), not inside
  development tickets.
- Only outward actions wait on open entries: provider submissions, public launch
  and public listings.
- Public copy derives from `docs/NARRATIVE.md`. A public claim needs a row in its
  "Claims" table. In-app copy keeps the `PRODUCT.md` voice.

Provider-terms and licence questions stay in `docs/LEGAL.md`. Log a suspected
terms or licence issue there and continue. Such entries never block development,
merges, deployments or ongoing tasks, and no recommendation or ticket depends on a
terms review. Only the owner decides whether an entry changes the work
(`docs/DECISIONS.md`, 2026-11-04).

## Product constraints

Keep the app small.

In scope:
- Google login
- Sign-in by email (a link or a 6-digit code, no password) and by Apple under Tickets
  331–337 (`docs/DECISIONS.md`, 2026-11-13, D31), on web and Mac. Each method sits behind
  a flag that is off in production until its acceptance passes. Every method reaches the
  same account. Connecting Google Calendar adds that Google account as a sign-in method
- Many independent single-account users for the web app
- Behavior CRUD
- Category CRUD or simple category selection
- Recurrence rules
- Occurrence generation
- Timeline-first interface
- Manual statuses: unresolved, completed, not_completed. Connector completion (D28) is
  the only non-manual status writer
- Notes on occurrences
- Browser reminders enabled by default
- Optional email reminders per behavior
- Basic analytics
- JSONL/CSV/full JSON/BehaviorLog export
- Public Astro marketing site
- Local-first macOS desktop tracking parity under Tickets 107–114
- Optional desktop Google account linking and synchronization under Tickets 116–122
- In-app Cadence Daily Brief in the horse bubble under Tickets 146–148; it moves
  today's items only when the person answers Yes (advisor Phase 3)
- Read-only Outlook and iCloud Calendar context and Hevy workout timing under
  Tickets 233–241. One Daily Brief choice covers every connected source, including
  one connected later, with per-source exclusions under Advanced (Ticket 306).
  Daily Brief reads Google Calendar through the Timeline connection (Ticket 307)
- Connector completion under Tickets 310–324 (`docs/DECISIONS.md`, 2026-11-10, D28): a
  Behavior can opt in, through a source link, to being marked Completed from activity
  recorded in a connected service, starting with Hevy. Only an Unresolved Occurrence on
  the activity's own day changes. Each completion is labeled and the user can change it.
  Cadence writes nothing to the provider
- Remote MCP server, Cadence-owned OAuth server, consent and Connected apps
  settings, developer docs, and Claude and ChatGPT plugins under Tickets 220–232:
  full tracking-data read plus scoped, user-confirmed writes (Occurrence status
  and notes; create, edit, archive, and restore Behaviors; no deletes)
- Travel advisory revamp under Tickets 263–285 (`docs/DECISIONS.md`, 2026-11-04): last
  estimates and per-trip refresh; a next-departure line, marker and magenta span for the
  next trip only, without hovering; opt-in leave reminders that reach the user with
  Cadence closed; remembered places (decision D12 drops attendance); tomorrow's first trip; and Outlook
  and iCloud event locations read for routing
- Daily Brief on the user's ChatGPT plan for signed-in Mac users under Tickets 294–300
  (`docs/DECISIONS.md`, 2026-11-07, D27): the Mac connects one ChatGPT account and runs
  only the model call; Cadence's server still builds the context and validates the output.
  ChatGPT tokens stay in the Mac's Keychain. No fallback to Cadence's OpenAI key when the
  plan cannot run a brief; Cadence picks the model from the user's ChatGPT catalog. No
  DevKit code or components
- Settings regroup and simplification under Tickets 301–309 (`docs/DECISIONS.md`,
  2026-11-10): four Settings groups with state rows; auto-save; drag-to-reorder Categories;
  Note shortcuts on by default; one Daily Brief choice for every connected source, which
  replaces the separate per-source disclosures when Tickets 306 and 307 land; and Home from
  the current location
- Alongside Behaviors under Tickets 356–365 (`docs/DECISIONS.md`, 2026-11-25, D33): a
  Behavior setting for things done during other things. The model's guess applies until
  the person answers and is shown as a guess. Overlap is allowed at the same place only.
  Planning also uses a guessed Where, which never requests a route or a reminder. The
  Daily Brief and Chat may pair items for today; the coach may propose a schedule change
  the person confirms. Behind `CADENCE_ALONGSIDE`, off in production
- Periods under Tickets 367–374 (`docs/DECISIONS.md`, 2026-11-25, D35): the person labels
  a range of local dates for the whole account, such as "Sick". A Period is annotation
  only. The Daily Brief, advisor tips, Chat and MCP clients read Periods; the Daily Brief
  also reads day notes. MCP clients can create, edit and end a Period, not remove one
- MCP Apps under Tickets 375–382 (`docs/DECISIONS.md`, 2026-11-25, D36): the MCP server
  serves one "Cadence day" view that an AI client renders. It shows today only, with
  Needs decision as a count line. A click in the view is the user's confirmation and
  writes through the existing scoped tools. Behind a flag (working name
  `CADENCE_MCP_APPS`), off in production until the marketing site overhaul (Ticket 246).
  More views come before the directory submissions (`docs/DECISIONS.md`, 2026-11-28,
  D38): Ticket 388 ranks them and splits one ticket per view, and Ticket 389 polishes the
  day view.
  Submissions, listings and public copy wait for that overhaul
- Workspace split only when explicitly ticketed

Out of scope for v1:
- Multi-user collaboration
- Social features
- Gamification
- Native mobile apps and any other mobile implementation
- Apple Health / Google Fit integration
- Structured measurement templates
- Supply/refill inventory
- General AI chat and autonomous execution, until ticketed. D30 positions Cadence as a
  behavioral remodeling assistant and adds no assistant feature. Tickets 146–148 implement the
  in-app daily briefing in the horse bubble, which since advisor Phase 3 applies
  same-day moves only when the person answers Yes. Outside AI clients may
  call scoped MCP tools at the user's direction (Tickets 220–232); Cadence itself
  runs no server-side AI agent or autonomous execution through MCP
- MCP follow-ups: a REST/webhook adapter, Facets sync, a local stdio MCP server for
  account-free desktop, MCP prompts, MCP resources other than view HTML (D36),
  per-event client provenance in synced history and BehaviorLog, and a production
  reviewer sign-in (see `docs/FUTURE_UPDATES.md`). Also out: MCP Apps views after
  "Cadence day" until Ticket 388 splits a ticket for each (Ticket 382, D38), and Gemini Enterprise
- Calendar sync and event editing, except read-only Google Calendar context in
  Tickets 132–137 and read-only Outlook and iCloud Calendar context in
  Tickets 233–241
- Background location tracking; leave times in Daily Brief model input or MCP; snooze,
  notification action buttons and email leave reminders; a new paid Google place search
- Workout writes, coaching and exercise analysis; automatic Behavior completion from
  recorded activity outside a source link (D28); a second completion source; filling
  tracked time from a workout; notifications about connector completions
- EventKit and local-only Mac calendar access
- Payment/subscription infrastructure
- WorkOS or any other auth vendor; passwords for email accounts; passkeys, two-factor
  sign-in, SMS and company SSO; native Sign in with Apple; merging two existing accounts
  (D31)
- ChatGPT as a Cadence login and ChatGPT plan usage in the hosted web app, until OpenAI
  approves them; plan-based pricing or discounts, until a billing ticket exists (D27)
- Admin dashboards
- PWA offline cache
- Web offline writes or PWA conflict handling
- Automatic missed status
- Speech features

## Domain language

Use these terms consistently:

- Behavior: a recurring thing the user wants to track.
- Occurrence: one scheduled instance of a behavior.
- Unresolved: an occurrence that has not been marked, by the user or by a connector
  completion.
- Completed: stored status meaning the behavior was completed.
- Not completed: stored status meaning the user explicitly says it was not completed. Stored as `not_completed` and displayed as Not Completed in the UI.
- Needs decision: UI group and derived state for unresolved occurrences before today. It is not a stored status.
- Completion source: a connected service whose recorded activity can complete
  occurrences. Hevy is the first (D28).
- Source link: one behavior's opt-in to one completion source.
- Source match: the stored record that ties one recorded activity to one occurrence.
- Connector completion: the status change written from a source match.
- Reconcile: one run of read, match and apply for one account and one completion source.
- Alongside: a Behavior setting meaning it can be done during other things at the same
  place (D33). "Behaviors of Concurrency" is the feature's working title, not a UI term.
- Effective Where: the place planning uses for a Behavior: the person's Where, else
  counted completion places, else a model guess (D33).
- Pairing: a proposal to do an alongside item during another item, the host.
- Period: a range of local dates the person labels for the whole account to say
  something affected those days (D35). It is not a status and not a Behavior pause.

Do not use “missed” as a stored status in v1.

## Architecture rule: resolver-first

Core logic lives in resolvers. Tracking resolver implementations live in
`packages/core/src/resolvers`, and the `/lib/resolvers` modules re-export them.
Web-only resolvers, such as Public Trust evidence, stay in `/lib/resolvers`. Preserve the existing web module APIs through
adapters or compatibility exports. Do not duplicate domain rules per platform.

Resolvers should be pure or nearly pure functions. They should not:
- Render UI
- Query Supabase directly
- Send email
- Send push notifications
- Read browser APIs
- Read environment variables
- Mutate global state

Repositories in `/lib/db` own database access.

Services in `/lib/services` orchestrate repositories and resolvers.

UI components call services/server actions. UI components must not implement recurrence, reminder, analytics, or export logic.

Desktop components use callbacks and client services instead of Server Actions.
Operation-specific DataStore methods own atomic mutations; thin native code
may handle SQLite transactions, files, notifications, and lifecycle. Business
decisions remain in TypeScript.

Desktop synchronization planning follows the same boundary. A pure planner
compares typed local, hosted, and saved common-baseline snapshots. Services own
network, Keychain, SQLite, Supabase, retries, and atomic apply. See
`docs/DESKTOP_BUILD.md#planned-account-mode`.

API routes and cron/process routes must call services. They must not duplicate resolver logic.

Run `npm run resolvers:check` after resolver, service, API route, cron/process, or UI logic changes.

## Required resolver modules

Preserve these modules. Each re-exports its implementation from
`packages/core/src/resolvers`:

- `/lib/resolvers/recurrence.resolver.ts`
- `/lib/resolvers/occurrence.resolver.ts`
- `/lib/resolvers/timeline.resolver.ts`
- `/lib/resolvers/status.resolver.ts`
- `/lib/resolvers/reminder.resolver.ts`
- `/lib/resolvers/analytics.resolver.ts`
- `/lib/resolvers/export.resolver.ts`

The registry, allowed callers, forbidden bypasses, and paired tests live in `/docs/AGENT_RESOLVERS.md`.

## Status rules

Stored statuses:

```ts
type OccurrenceStatus = "unresolved" | "completed" | "not_completed";
```

Rules:
- New occurrences start as unresolved.
- The system must not automatically mark unresolved items as missed.
- At midnight, unresolved items from prior days move into the Needs decision UI group.
- The user can change a resolved status later.
- Notes can be added or edited.
- Needs decision is derived from `status === "unresolved"` and `local_date` before the current local date.
- Unresolved is shown separately and excluded from final adherence calculations.
- A Period (D35) never changes a status, adherence, a reminder or a schedule.
- Connector completion (D28) may mark an Unresolved occurrence Completed from a linked
  source. It never changes a status the user set and never marks Not Completed. After the
  user changes a connector completion, no activity completes that occurrence again.

## Date and time rules

Use the user's timezone, defaulting to America/New_York.

The day boundary is local midnight.

Date/time implementation details are locked in `docs/DATETIME_STRATEGY.md`:

- Use Temporal for timezone-aware recurrence and day-boundary logic.
- Store both UTC instants (`timestamptz`) and local calendar dates (`local_date`).
- Inject `now` into resolvers. Do not call `new Date()` inside resolvers.
- Do not parse `YYYY-MM-DD` with JavaScript `Date`.

## Recurrence rules

Supported v1 recurrence types:

- Daily
- Every N days
- Weekly on selected weekdays
- Every N weeks on selected weekdays
- Monthly on day N

Monthly day rule:
- If a behavior is scheduled for day 31 and a month has no day 31, schedule it on the last day of that month.

Do not implement natural-language recurrence in v1.

Do not expose raw cron syntax in the user interface.

## Reminder rules

Browser reminders:
- Enabled by default for every behavior.
- Only work after the user grants browser notification permission and registers a push subscription.
- If push is unavailable or denied, the app still works.

Email reminders:
- Disabled by default.
- Can be enabled per behavior.
- Can use a reminder offset, such as 1 day before or 3 days before.
- Use Sequenzy as the provider.
- Use the Sequenzy CLI workflow in `docs/SEQUENZY_WORKFLOW.md` for provider setup, template inspection, and test sends.

Reminder delivery rules:
- Reminders should be stored in `reminder_deliveries`.
- Pending reminders should be cancelled when an occurrence is resolved before the reminder sends.
- Failed reminders should be logged.
- Reminder processing should be idempotent.
- Reminder processing must avoid duplicate sends.

Desktop uses native reminders under `docs/DESKTOP_BUILD.md`. Preserve hosted
browser/email semantics. Target 30 days, prioritize nearest eligible reminders,
and show contiguous coverage verified through OS readback. Clearly disclose a
shorter OS-limited horizon; do not assume a universal request cap or add a
background helper. Desktop email delivery remains inactive.

Leave reminders (decision D3, Tickets 275–280) are a separate reminder kind:
- Off by default. They fire at leave time minus get-ready time, once per trip, with one
  update only if the leave time moves 10 minutes or more earlier.
- They use their own hosted-only record, because `reminder_deliveries` requires an
  Occurrence and Calendar events have none. The preference stays outside the synced
  profile.
- Web uses a hosted job and web push. The job starts from Home or the previous stop.
- Mac uses native scheduled notifications from the last estimate, with no background
  helper. They stay out of the Behavior reminder coverage calculation.
- The text names the start or estimate time. `docs/NOTIFICATION_SPEC.md`, "Leave
  reminders", holds the full rules (Ticket 275).

## Supabase CLI rules

Supabase is CLI-first in this repo. Use `docs/SUPABASE_WORKFLOW.md` rather than rediscovering provider steps.

Project-local command form:

```bash
npm run supabase -- <command>
```

Rules:
- Use Supabase migrations for schema changes.
- Never change the hosted database directly.
- Keep local and hosted schema congruent through git-tracked migrations.
- Run `npm run supabase -- db reset` to verify migrations from a clean local database.
- Use `npm run supabase -- db push` for hosted deployment only after user authorization,
  or under the standing approval for additive migrations (`docs/DECISIONS.md`,
  2026-11-10).
- Generate database types after schema changes.

Never change the database schema without:
- A migration file
- Updated `/docs/DATA_MODEL.md`
- Updated TypeScript types if needed
- Tests or manual QA notes

All user-owned tables must include `user_id`.

Exception: `profiles` uses `id` as the authenticated user's id (`auth.users.id`) instead of a separate `user_id`; its RLS ownership rule is `id = auth.uid()`.

All user-owned tables must have RLS policies.

These Supabase ownership and RLS requirements apply to the web database.
Desktop uses one stable local profile and a private SQLite database in local
mode. Tickets 116–122 may link that working copy to one authenticated account.
Use the user's JWT and hosted RLS; never put a service-role key in desktop or
authentication tokens in SQLite. Preserve local ownership, constraints,
history, and atomic mutation/outbox writes. Use current data contracts, not
only the initial Supabase migration. See `docs/DESKTOP_BUILD.md`.

Even though each account is single-player, do not bypass RLS in normal web app
code.

## Sequenzy CLI rules

Sequenzy is CLI-first for provider operations in this repo. Use `docs/SEQUENZY_WORKFLOW.md`.

Project-local command form:

```bash
npm run sequenzy -- <command>
```

Rules:
- Use `npm run sequenzy -- whoami` before provider operations that require auth.
- Use `npm run sequenzy -- login` when the user authorizes login.
- Do not send real emails without an explicit user-approved test recipient or production send instruction.
- Keep `SEQUENZY_API_KEY` server-only.
- Do not expose Sequenzy secrets to the browser.
- Keep provider calls in services/adapters, not resolvers.

## Route rules

The Timeline screen is the main screen.

Primary screens:
- Timeline: `/timeline`
- Chat: `/chat` (advisor plan Phase 5; web first, Mac in Phase 5C)
- Behaviors: `/behaviors`
- Export: `/export`
- Settings: `/settings`

Behavior analytics and selected-day review live on `/behaviors`.
`/analytics` is a protected compatibility redirect to `/behaviors`, not a
primary screen.

Do not create `/dashboard` in v1.

Route ownership and planned API routes live in `docs/ROUTE_MAP.md`.

## Offline and PWA rules

Web offline behavior and PWA caching are deferred from v1.

Desktop tracking must work offline with or without login. Local mode requires
no account. Tickets 116–122 activate tombstones, the transactional outbox, and
cursors for optional account synchronization. Do not add a closed-app
background helper or web PWA synchronization.

Future offline/PWA work is tracked in `/docs/FUTURE_UPDATES.md`.

## Testing rules

Every resolver must have tests.

Minimum tests:
- Recurrence generation
- Monthly day 31 fallback
- Weekly and every-other-week scheduling
- Midnight day boundary
- Timeline grouping for prior unresolved items
- Status transitions
- Reminder delivery generation
- Export formatting

Before considering a ticket complete, and before every push, run these checks:

```bash
npm run agents:check
npm run interactions:check
npm run map:check
npm run resolvers:check
npm run lint
npm run typecheck
npm run test
npm run build
```

Run them with one command from the repository root:

```bash
dagger check --cadence --progress=report
```

`--cadence` limits the run to the Cadence module's eleven checks. Dagger never blocks
work: when it is unavailable, or a check fails for a reason outside your change, run
the npm commands, note the fault in the pull request and continue.

Dagger runs all of them, plus the desktop, marketing and public-trust CI steps,
in containers, and returns unchanged checks from cache. A passing run prints one
line per check. A failing check prints only its own log. Rerun one check with
`dagger check cadence/<name> --progress=report`. If Docker or the Dagger CLI is
unavailable, run the npm commands directly. Setup and limits:
`docs/OPERATIONS.md`, "Dagger checks".

`npm run test` skips the tests in `tests/acceptance-web-client/`. They drive headless
Chrome and cover only the web client acceptance runner. After changing
`scripts/acceptance/**` or another file those tests import, also run
`npm run test:web-client`. On GitHub the `Web client runner` workflow runs it for
those paths. It is not a required check, so read its result before merging. CI
layout: `docs/OPERATIONS.md`, "GitHub Actions CI".

## UI and design rules

The interface should be sparse.

When changing reusable UI, design tokens, component inventories, templates, navigation, layout shells, or design-system pages, invoke the design-system-bench skill.

Occurrence rows should expose:
- Completed
- Not Completed
- Note

Avoid:
- Dense dashboards
- Gamified streaks
- Social language
- Productivity-app sprawl
- Excessive modals
- Complex settings

For UI/design work, use the project-local impeccable workflow before editing UI:

```bash
node .agents/skills/impeccable/scripts/context.mjs
```

Then read `.agents/skills/impeccable/reference/product.md`. If a specific impeccable command is relevant, read the matching reference file.

Keep `DESIGN.md` current. Update it from actual code rather than intentions.

`interaction-registry.json` is the canonical inventory of implemented user
interaction intents. Update it in the same change whenever a user-facing
interaction is added, removed, renamed, moved, gated differently, or given a
materially different side effect. Run `npm run interactions:check`; the command
is also enforced by `npm run agents:check`. Every interaction names its feature.

`npm run map -- <id or text>` shows how a feature, journey, interaction,
component, token, service, table or MCP tool links to the rest of the product. The
map is built from the registries above, never edited by hand
(`docs/PRODUCT_MAP_GUIDE.md`).

Notices (what just happened, what state something is in) live in the notices
library, `packages/core/src/notices/catalog/*.json`. Show one with `<Notice id>`
from `components/feedback/Notice.tsx` or `noticeText(id)` from
`@cadence/core/notices`; never write a notice's words at the call site. When you
change a notice's words or style, add a `previous` record and run
`npm run map:build` to update the committed `docs/NOTICES.md`.

## Completion criteria for any coding task

A task is complete only when:

1. The implementation matches the relevant docs.
2. Resolver logic is tested when resolver logic exists or changes.
3. The checks in "Testing rules" pass.
4. Schema changes include migrations.
5. UI changes are mobile-responsive.
6. No out-of-scope features were added.
7. `STATUS.md` is updated if ticket state changed.
8. The final response explains:
   - What changed
   - Files changed
   - Tests run
   - Any remaining risks or TODOs

## How to handle ambiguity

If ambiguity blocks implementation, ask a narrow question.

If ambiguity does not block implementation, make the simplest assumption consistent with the docs and document it in the final response.

Do not expand scope to solve speculative future requirements.

## Security rules

- Use Supabase Auth for the web app and optional desktop account mode. Sign-in
  methods are Google, email and Apple, all live on web since November 13, 2026
  (D31). Add no other auth vendor and no password sign-in.
- A sign-in must never reach an existing account through an unconfirmed email
  address. An account keeps at least one sign-in method (D31).
- Add desktop account controls only within Tickets 116–122 and Ticket 336. Never
  package a service-role key or a Google or Apple provider credential.
- Keep desktop session secrets in Keychain, not SQLite, browser storage, logs,
  exports, or backups.
- Keep connector credentials (Google and Outlook refresh tokens, iCloud
  app-specific passwords, Hevy API keys) sealed in the hosted private schema.
  Never send them to clients or store them on desktop.
- Restrict hosted data to the authenticated user and local data to its stable profile.
- Use RLS on all user-owned web tables.
- Never commit `.env` files or secrets.
- Never expose service-role keys to the browser.
- MCP integration tokens are opaque, hashed at rest, bound to the MCP URL, and
  revocable. Integration operations reach user data only through RLS as the
  grant's user; the service role is limited to OAuth token-endpoint functions.
  Never log tokens or note text.
- MCP Apps views (D36) make no network request and load no external asset. No
  credential or token reaches the iframe. Render user text as text, never as HTML. A
  view resource read needs a valid grant with `cadence.read` and counts against the
  per-grant read limit.
- The leave reminder job (Ticket 276, decision D3) may act as one user with no session.
  It uses its own token channel, never an MCP grant. Tokens last 5 minutes or less, stay
  server-only and never reach logs. Selecting which accounts are due needs a cross-account
  read, so this one selection uses the service role, as `lib/services/reminder.service.ts`
  does, and reads only account IDs and next check times. All other user data goes through
  RLS as that user.
- Never store device positions, route durations or Google event details on the server.
  Ticket 216's user-recorded place markers stay the one stored device position. Read a
  Calendar title for a leave reminder only at send time, in memory. Never send leave
  times to the Daily Brief model.
- Connector completion (D28) stores workout start and end times and account-scoped
  digests of routine identifiers. Never store routine titles, exercise data or raw
  provider IDs. Connector completions reach tracking data only through RLS as the user,
  through their own database functions; the manual status function never carries
  connector provenance. The completion job (Ticket 321) follows the leave reminder job's
  rules with its own token channel. Cadence never writes to a completion source.
- Use server-side code for privileged operations.
- Treat provider CLI login output, API keys, and approval codes as secrets.

## Style rules

- Prefer simple TypeScript.
- Prefer explicit types.
- Prefer small functions.
- Prefer boring UI.
- Do not introduce unnecessary state-management libraries.
- Do not add a component library unless requested.
- Do not add analytics/tracking scripts unrelated to this app's internal behavior tracking.

## Implementation strategy

Implement in small vertical slices.

## Git branches and worktrees

`main` is production: Vercel deploys it. Every task starts from the latest
`origin/main`.

- Start every session or task with `npm run git:fresh`. It fetches, fast-forwards
  local `main`, prunes merged branches and reports anything stale.
- Branch with an explicit base: `git switch -c <branch> origin/main` or
  `git worktree add -b <branch> <path> origin/main`. Never branch from local
  `main` or an implicit HEAD.
- Use one branch per task and merge it through a small PR as soon as checks
  pass. Do not leave finished work on a branch.
- Turn on auto-merge (merge commit) when you open a PR, without asking the owner
  (`docs/DECISIONS.md`, 2026-11-11, "Auto-merge by default"). Two exceptions:
  - The PR triggers `Desktop native`, `Local Supabase rehearsal` or
    `Web client runner`. Auto-merge waits only for `verify`, so wait for that
    workflow's result and merge the PR yourself.
  - The PR needs a step or a decision before it merges: a hosted migration
    push, a Mac release, an acceptance run or an open owner decision. Open it
    as a draft, which GitHub does not auto-merge.
- When the session-start report says your branch is behind `origin/main`,
  rebase onto `origin/main` before new work, a push or a PR.
- Before a session ends, commit unfinished work and push it as a draft PR. Never
  leave uncommitted changes in a worktree.
- Unfinished features land on `main` behind a production gate, not on a
  long-lived branch. Use a `/design-system` bench (it returns 404 in
  production) or a flag that is off in production. The horse avatar trial is
  the example.
- Vercel skips automatic Preview builds (`ignoreCommand`); CI builds every PR. To get a
  Preview, name the branch `preview/*` or put `[vercel preview]`, `[vercel preview app]`
  or `[vercel preview marketing]` in the commit message. `[vercel force]` forces any build.
- After a merge, remove your worktree and local branch. GitHub deletes merged PR
  branches. The session-start hook deletes local branches whose remote branch
  is gone. Run `npm run git:prune` (`--dry-run` to preview) to delete unattached
  merged local branches and list candidate merged worktrees; pass `--worktrees`
  only with the owner's approval (or from the owner's scheduled prune task) to
  remove clean merged sibling worktrees that are strictly behind `origin/main`
  and idle for at least 24 hours (never `--force`). Never delete another
  session's worktree or uncommitted work without the owner's yes.

### Parallel work patterns

- **Independent tracks (small or unrelated tasks):** run one worktree thread per
  track off `origin/main` and merge small PRs quickly with auto-merge. Aim for
  2–4 active PRs at once so `main` does not churn faster than branches land.
- **Multi-ticket epics:** run one coordinator thread in one epic worktree rather
  than many peer branches. Delegate parallel code and unit-test slices to
  worktree sub-workers, merge each slice into the coordinator's epic branch, and
  discard the sub-worktree immediately. **Sub-workers edit code and unit tests
  only**; only the coordinator updates shared ledgers (`STATUS.md`,
  `docs/TICKETS.md`, `docs/DECISIONS.md`, `interaction-registry.json`,
  `DESIGN.md`) once per PR.

Enforcement does not depend on which agent runs. The Git hook
`.githooks/reference-transaction` refuses to create a local branch that does not
contain `origin/main`, whoever runs Git. Its message explains how to stack on
or review an older branch on purpose. `npm run git:fresh` turns the hook on for
the clone. The Claude Code and Codex session-start hooks (`.claude/settings.json`,
`.codex/hooks.json`) only call that command. Agents without session hooks run it
themselves. Details: `docs/OPERATIONS.md`, "Branches and worktrees".

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
