# Route Map

The current authenticated product routes belong to the Next.js web app. Public
marketing routes are implemented separately in the sibling Astro app under
`apps/marketing` and are scoped in `docs/PUBLIC_PRODUCT_ARCHITECTURE.md`.

## Current app routes

The route list is the `app/` tree (`page.tsx` and `route.ts` files); scheduled routes are in `vercel.json`.

| Route | Status | Purpose | Notes |
|---|---|---|---|
| `/` | implemented | Auth-aware entry route | Redirects authenticated users to `/timeline` and unauthenticated users to `/login`. |
| `/login/confirm` | implemented (Ticket 332), flag-gated | Page the emailed link opens | Shows one Sign in button that posts the token hash to `/auth/confirm`, so a mail scanner that opens the link does not use it up. Referrer policy `strict-origin`: the token never leaves in a Referer, and the post keeps its Origin. |
| `/auth/test-login` | implemented, dev/test-only | Local QA login route for clean-session onboarding tests | Hidden unless `CADENCE_ENABLE_TEST_LOGIN=1`, blocked in production, restricted to localhost requests, and blocked for hosted Supabase unless `CADENCE_ALLOW_HOSTED_TEST_LOGIN=1` is set. It creates a temporary confirmed Supabase Auth user server-side and signs in with the normal Supabase password flow so protected routes still use ordinary auth cookies and RLS. Each app process permits at most 10 successful temporary-user creations; operators clean up after each run and daily while enabled. |
| `/analytics` | implemented, protected compatibility redirect | Redirects to `/behaviors`, preserving supported range and selected behavior-day query parameters | Analytics is no longer a primary navigation destination. Keep the redirect so bookmarks and older internal links do not hard-break. |
| `/export` | implemented, protected | Export & Import surface for JSONL, CSV, full JSON backup, BehaviorLog bundle, Markdown AI-readable summary export, BehaviorLog bundle import, and BehaviorLog restore preview/apply | Export logic belongs in `export.resolver.ts`; BehaviorLog import validation and merge preview belong in `behaviorlog-import.resolver.ts`; BehaviorLog restore preview decisions belong in `behaviorlog-restore.resolver.ts`; the page supports range, archived-behavior, notes, and a default-off `include_time_tracking=1` option. First-run setup may link to `/export#behaviorlog-import`. |

## Marketing routes

These routes are implemented in `apps/marketing`, not in the authenticated
Next.js app shell. Deployments should keep the authenticated app's existing
entry behavior through an app subdomain or app-specific route if marketing owns
the apex `/`.

Marketing compatibility redirects:

| Route | Status | Destination | Notes |
|---|---|---|---|
| `/cadence` | implemented redirect | `/` | No dedicated page, manifest entry, sitemap entry, or Markdown mirror. |
| `/standard` | implemented redirect | `/` | No dedicated page, manifest entry, sitemap entry, or Markdown mirror. The homepage links to the upstream BehaviorLog repository. |

## Internal development routes

| Route | Status | Purpose | Notes |
|---|---|---|---|
| `/design-system` | implemented, local/dev-only | Internal design-system bench for fixture-backed UI inspection and traceability | Not in primary navigation, not protected product UI, disabled with `notFound()` in production builds, and excluded from product usage scans. |

## Auth route protection

Next.js 16 uses `proxy.ts` instead of the deprecated `middleware.ts`
convention. This app uses root-level `proxy.ts` to refresh Supabase auth
cookies for the protected app routes and `/api/export/*`.
Unauthenticated app-screen requests redirect to Login. Export API requests are
not classified as app-screen routes, so anonymous or invalid sessions continue
to the route handler and receive its JSON `401` response instead of an HTML
redirect.

When Auth refuses the session refresh for now (429, a server error or no answer), the
proxy keeps the session cookie and answers `503` with `Retry-After` instead of
redirecting: a small page that reloads for app screens, `/`, and `/oauth/consent`, and
JSON `{"error":"auth_unavailable"}` for `/api/export/*`. `/login` renders as usual.
Only Auth's 400–404 answers end the session (Ticket 339).

The protected app layout also verifies the Supabase user server-side before rendering the app shell. Do not rely on client-only checks for protected app screens.

## Forbidden route

Do not create `/dashboard` in v1. The locked primary route is `/timeline`.

## API routes

| Route | Earliest ticket | Purpose | Required ownership |
|---|---:|---|---|
| `/api/reminders/process` | implemented in 010; Vercel Cron GET support added in 013; auth-failure rate limit and bounded `limit` added in 029; browser-push sending added after notification troubleshooting | Protected process route for due reminder deliveries | Route validates `REMINDER_PROCESS_SECRET` or `CRON_SECRET`, supports Vercel Cron `GET` and manual protected `POST`, rate-limits repeated auth failures, bounds batch size, and calls `reminder.service.ts` for email and browser-push channels. Ticket 067 can stop the batch, email sends, or browser-push sends independently before any delivery claim. An open batch breaker returns `503` plus `Retry-After`. |
| `/api/occurrences/sync` | implemented in 038 | Protected process route for daily occurrence horizon extension | Route validates `REMINDER_PROCESS_SECRET` or `CRON_SECRET`, supports Vercel Cron `GET` and manual protected `POST`, rate-limits repeated auth failures, bounds batch size, and calls `occurrence.service.ts` to keep generated occurrence horizons fresh. Ticket 067 can stop the batch before product writes; the route returns `503` plus `Retry-After`. Ticket 232 starts OAuth expiry maintenance after authentication, independently of the occurrence branch, and awaits it on every exit. Purge still runs with the occurrence breaker open or MCP disabled; purge failure preserves the occurrence response. |
| `/api/travel/leave-reminders/process` | implemented in 277; off until `CADENCE_LEAVE_REMINDER_JOB=enabled` | Protected Vercel Cron route for the leave reminder job (decision D3) | Route validates `CRON_SECRET` only, rate-limits auth failures, then stops with `200 { enabled: false }` while the flag is unset. The `leave_reminder_batches` breaker returns `503` plus `Retry-After`. It reads the Vercel OIDC subject token from the `x-vercel-oidc-token` header, then `VERCEL_OIDC_TOKEN_FILE`, then `VERCEL_OIDC_TOKEN`, and returns `503` without travel clearance, a subject token or a delivery (Ticket 278). It calls `leave-reminder-job.service.ts`: one service-role read selects due accounts, and everything else runs as each user on a minted client. Responses carry counts only. |
| `/api/advisor/coach/signals/process` | implemented in advisor plan Phase 3 (3D); on unless `CADENCE_COACH_SIGNALS=off` | Protected hourly Vercel Cron route (minute 41) for coach signals in shadow | Route validates `CRON_SECRET` only, rate-limits auth failures, then stops with `200 { enabled: false }` when switched off and `503` without the agent signing key. It calls `coach-signals-job.service.ts`: the service role only calls `coach_due_accounts`, a page at a time by user id cursor, and each visit runs as the person on the `coach` agent token, with no model call. Responses carry counts only. |
| `/api/advisor/brief/answer`, `/replan`, `/length`, `/move-preference`, `/recheck` | implemented in advisor plan Phase 3 (3A1) | The brief's move lines: answers, Re-plan, a length correction, "Don't suggest moving this", and the re-check each time the brief opens (`BRIEF_MOVE_ROUTES` in `packages/core/src/types/brief-moves.ts`) | Same authentication and origins as `POST /api/advisor/brief` (web session or Mac Bearer). Routes call `brief-moves.service.ts` through `brief-move-request.ts`, which checks bodies strictly. Moves write through the Daily Brief agent token; answers as the person. Re-plan and Other time share a 30-per-10-minutes limit; the re-check makes no model call and uses no limit. |
| `/api/advisor/brief/answer`, `/replan`, `/recheck`, `/move-preference` (opportunity bodies) | implemented in Behaviors of Opportunity Task 7 | The brief's "Add for today" lines: an answer with `target: "opportunity"` (Yes, No, Other time, Undo, "Don't suggest adding this"), Re-plan with `opportunityProposalId`, the re-check with `opportunityProposalIds`, and `neverSuggestAdd` / `?kind=opportunity` on the preference route (`packages/core/src/types/brief-opportunities.ts`) | Same routes, authentication and limits as the move lines. A body without the opportunity fields behaves exactly as before, and only a brief request with `opportunity_lines_v1` gets `opportunities`. Routes call `brief-opportunities.service.ts`. Proposals write through the Daily Brief agent token; adds, removes and answers as the person. |
| `/api/advisor/chat`, `/confirm`, `/undo`, `/stop`, `/conversations`, `/conversations/[id]` | implemented in advisor plan Phase 5 (5A) | Chat: one streamed reply per question, the Yes/No answer to a waiting change, Undo, Stop, and the conversation list and view (`CHAT_ROUTES` in `packages/core/src/types/chat.ts`) | Web session or Mac Bearer, same origins as the brief routes. The turn route streams NDJSON `ChatEvent`s and refuses with `403 chat_off` when chat is off. Each turn runs as the person on the `chat` agent token, so every Cadence call goes through `executeMcpOperation`. At most 8 tool calls and US$0.25 per question; spend is reserved against the chat share before each model call. A repeated `clientMessageId` replays the stored reply. Calls `lib/services/chat/chat.service.ts` through `chat-request.ts`. |
| `/api/advisor/coach/schedule-proposal` | implemented in advisor plan Phase 4 (4C) | The advisor's base schedule proposal ("Try for two weeks"): GET returns what to show now (`ScheduleProposalView` in `packages/core/src/types/behavior-change-proposals.ts`); POST records Try, Change for good, No, Keep or Go back. Ticket 362: a question that pairs an alongside Behavior with its host carries `pairing` (host id and title) and closes when the host's time changed | Same authentication and origins as the brief routes (web session or Mac Bearer). Calls `behavior-change-proposals.service.ts`. Schedule edits run as the person through the web's existing Behavior edit, with the Behavior's revision; the coach token never writes a Behavior. No model call. |

Do not add API routes that duplicate resolver logic. API routes are request/response adapters.

## Navigation source

`lib/navigation.ts` owns the scaffolded navigation list and default app route. If a route changes:

1. Update `lib/navigation.ts`.
2. Update `docs/UI_SPEC.md` and `docs/USER_FLOWS.md` if product behavior changes.
3. Update `interaction-registry.json` when the route change adds, removes,
   moves, or materially changes a user interaction.
4. Update or add tests.
5. Run `npm run agents:check`, `npm run interactions:check`, and
   `npm run resolvers:check`.

## Route creation checklist

Before adding a new app or API route:

- Confirm it is in scope for the active ticket.
- Confirm it does not create a dashboard-centric product model.
- Identify the owning resolver/service if the route performs domain work.
- Keep UI pages thin. Move calculations and state planning into resolvers/services.
- Add tests for navigation or route behavior when practical.

## Category controls (Tickets 123–124)

Settings owns category management. Behaviors owns category filtering and sorting.
These controls introduce no routes and do not change Timeline.

## Note shortcut operations (Tickets 126–128)

Existing Behaviors surfaces own shortcut review. Since Ticket 305 there is no opt-in
and no Settings control or `/settings#note-shortcuts` anchor; the Timeline and
Behaviors Note save actions run matching after each save.
Timeline and Behaviors reuse the existing guarded Note save action for insertion
provenance. No new navigation route is added. Authenticated actions call a shared
shortcut service, which calls owner-scoped repositories. A desktop-callable cloud
analysis route remains unavailable until Ticket 126 provider/privacy acceptance;
never expose an arbitrary client-supplied Note corpus or owner ID to a provider.

## Read-only Google Calendar connector (Ticket 134)

These routes return `not_configured` when separate server provider configuration
is absent. The deployed connector has live acceptance evidence; provider scope
approval remains open under Ticket 141.
All API responses are no-store. Cookie writes require same-origin requests; native
clients use verified Supabase bearer sessions and the fixed Tauri origin allowlist.
No route creates, changes, or deletes a provider event.

`lib/services/google-calendar.service.ts` owns lifecycle and reads.
`lib/services/google-calendar-request.ts` verifies sessions and request bounds.
`lib/db/google-calendar.repo.ts` owns exact database access. Web callbacks require
the initiating cookie user. Desktop callbacks use a fixed result and opaque
Keychain-correlated state, never credentials.

## Connector routes (Tickets 235–240)

Each provider gets its own routes,
mirroring the Google connector. No generic connector route or new primary screen
is added. All responses are no-store, use the same session, same-origin, and
Tauri-origin rules, and expose no provider write.

Routes call provider services; services own credentials, provider I/O, and
validation. Settings remains the only connector UI location.

## Connector completion routes (Tickets 316 and 321, D28)

Source-neutral routes for connector completion. They use the same caller
authentication as the connector routes above (web cookie session or desktop bearer,
same-origin writes, Tauri origins, no-store) and return stable codes only.

## In-app briefing boundary (Tickets 145–148)

Current code still has disabled `GET /api/advisor/day-context`: 401 without a
credential, 403 for every Bearer credential, and 405 for other methods. It reads
no source data. `docs/qa/advisor-auth-isolation.md` records the historical
external-token finding; delegated authentication is no longer the target design.

Ticket 147 implements first-party `POST /api/advisor/brief`. Reuse server-verified web
sign-in and the existing linked-desktop authenticated request path. The server
derives the owner, local day and allowed fields, calls the bounded internal read
service, then the model adapter. Return validated briefing text and provenance,
not credentials or a raw export. POST starts generation, never a source mutation.
The body holds `installationId`, `retry` and, optionally, the signed
`travelConclusions` token from the latest one-day travel view (Ticket 219 Option A).
The server alone verifies that token; it never widens what the caller may request.

Ticket 298 (decision D27) adds device-model routes for a linked Mac that runs the
model call on the user's ChatGPT plan. All use the same authentication, origins and
`no-store` as `POST /api/advisor/brief`, and `lib/services/daily-brief-device.service.ts`.

Prepare admits the attempt and builds the context; it makes no model call. The signed
envelope binds the user, installation, lease, preferences, configuration and context
revisions, and carries only validation data; the server stores no prepared payload.
Complete verifies the envelope and lease, validates the output and finishes the lease.
Release verifies the signed envelope and caller binding, then releases only its
matching pending lease. It never downgrades a completed attempt or resets retry
quotas; a completed, failed or superseded lease returns `context_changed`.
`docs/OPERATIONS.md`, "Daily Brief
device-model mode (Ticket 298)", holds the envelope and time budget.

Require web origin/CSRF checks, exact desktop broker origins, RLS ownership,
feature/disclosure checks, bounded attempts, output validation and `no-store`.
No model prompt, owner override or arbitrary URL comes from the caller. Account,
disclosure and source changes fence input and delivery. No external-client OAuth,
public client registration or model write capability is part of the route.

The complete
contract remains `docs/plans/first-external-consumer.md`.

### Internal briefing comparisons (Tickets 151–155)

`/design-system?preview=briefing-workbench` renders Synthetic and My account modes.
`GET/POST /api/dev/briefing-comparison` call `briefing-workbench.service.ts`.
Both require development mode, loopback ports 4321–4330 and same-origin Fetch
Metadata. POST additionally requires matching Origin and JSON content type.
Production returns 404. GET uses existing sign-in and returns current briefing
access plus authorized Behavior labels only; it never captures context or generates.
`GET/POST /api/dev/briefing-reviews` call `briefing-review.service.ts` with the same
guard. GET lists or opens saved cases (`source=synthetic|account`, optional `caseId`)
and never returns captured account inputs. Account sources require sign-in
and use the owner's partition.
The expected account reference is a mismatch guard, never an owner selector.
Account mode authenticates through the existing first-party request boundary and
uses revocable briefing/Calendar consent. One capture supplies both history windows.
Responses use no-store; credentials, raw database IDs and raw history stay server-side.
Synthetic mode uses no account reads. Neither mode uses daily generation admission.

## Travel routing boundary (Tickets 163 and 165)

`GET /api/travel/routes` authenticates the current account and returns only whether
the operator clearance and server credential are configured. Clients must check it
before requesting a device location. `POST /api/travel/routes` is `no-store` and
accepts a one- or two-local-day range, `scope: timeline|day` (default `timeline`),
one bounded transient device sample, and up
to eight corrected Calendar-event facts. The server derives the owner, settings,
optional Calendar snapshot, Behavior occurrences, source revisions, selected mode,
and endpoints. It rejects a
clearance-disabled request before reading its body or any route source.

The route never accepts an owner ID, API key, provider URL, raw route result, or
chosen fallback mode. It returns the account-bound mode, navigation preference,
settings revision, earliest expiry, and endpoint-free travel evidence. The service
rechecks settings, Behavior and Occurrence revisions, and Calendar connection and
event revisions before and after provider work. It makes no tracking, Calendar, Behavior, Occurrence, or
Daily Brief mutation. A generated brief requests day scope once through the shared
client; estimates remain display-only and never enter model input. Timeline scope
routes only the next three hours. Both scopes retain the eight-leg safety bound.
Ticket 218 adds optional weather to the same response: `evidence.weather` carries the
state (`applied`, `no_position` or `unavailable`) and the Open-Meteo credit, and each
leg may carry its fixed weather margin. The server derives the weather area from the
request's device sample only; the route accepts no area, forecast or provider URL.
Ticket 219 Option A: with `TRAVEL_CONCLUSIONS_SIGNING_SECRET` set, a one-day response
also carries `conclusionsToken`. It is Cadence's own conclusions for that view,
HMAC-signed and bound to the user, local date, stored travel inputs and the view's
expiry. Clients keep it in page memory only and return it unchanged as
`travelConclusions` in `POST /api/advisor/brief`. The server verifies it there; any
failure leaves trip and weather facts `not_supplied` and never fails the brief.
Decision D18: the token covers stops from every Calendar. It names Outlook and iCloud events
by source, and the brief accepts it only when each named event is in its own context, which
holds Outlook or iCloud only under that Calendar's Daily Brief disclosure.

`GET /api/travel/habits` (Ticket 217) returns names for remembered places: "Home"
or the Behavior's own place text, keyed by place key. Calendar-only places get no
name. `PUT /api/travel/habits` accepts exactly `{ expectedUpdatedAt, change }` with one
of four changes (get-ready time, arrival buffer, place mode, leave-time answer). The
server derives the owner, plans the change with the shared core rules and compares
the habit revision only; a stale revision returns 409. Neither method calls a
provider or accepts an owner ID, position or route result.

`GET /api/travel/leave-reminders` (Ticket 279, decision D3) returns the account's leave
reminder switch as `{ enabled }`; an account with no row reads `false` and the read
creates none. `PUT` accepts exactly `{ enabled }`. Turning it on needs Travel estimates on
(409 `travel_off`); turning it off always saves, and the database then deletes the
account's reminder rows (decision D15). Both methods accept the web session or a linked
Mac's bearer token, with the same native-origin CORS as the other travel routes, and run
under RLS as that user. Neither calls a provider.

`POST /api/travel/home-lookup` (Ticket 308) serves **Use my current location** beside Home.
It accepts the web session or a linked Mac's bearer token, with the same native-origin CORS,
and returns `503 provider_clearance_required` or `not_configured` before reading the body.
The body is exactly `{ latitude, longitude, accuracyMeters }`, at most 1,000 bytes; the
position never goes in a URL. It calls `travel-home-lookup.service.ts`, which requires Travel
estimates on with the disclosure accepted (409 `travel_off`), rejects an accuracy above 100 m
(422 `inaccurate_position`), consumes the account's `travel_home_lookup` rate limit (five an
hour, 429 `rate_limited` with `Retry-After`), reserves US$0.005 through
`reserve_travel_provider_spend` (429 `quota_exceeded`), and makes one Google reverse-geocoding
request. The `no-store` response is `{ address }`, a street address or `null`. It saves
nothing: the person edits the field and saves Home through `PUT /api/travel/settings`. The
position is not stored, logged, synced, exported or returned, and errors carry codes only.

### Historical briefing and sequence evaluation (Tickets 182–183)

`GET/POST /api/dev/briefing-history` exposes defaults and explicit no-model historical
exploration/case saves through `briefing-history.service.ts`. `POST
/api/dev/briefing-sequence` simulates or starts a reserved chronological job; GET
reads retained partial output and DELETE cancels queued work. The service delegates
to existing comparison generation. All routes use the existing development-only,
loopback/same-origin guard and authenticated account partitions. A past Calendar
read uses a separate development adapter with live authorization. No new hosted RPC,
production route, migration or production tip-history write is introduced.
`POST /api/dev/briefing-reviews` also writes a local selected-case sequence report.

## MCP server and OAuth authorization server (Tickets 220–232)

`docs/MCP_INTEGRATION.md` owns the
boundary and `docs/MCP_CONTRACT.md` (Ticket 221) owns the operation contract.
All routes honor one server-only kill switch (Ticket 226). Tokens never appear in
URLs or logs. Protocol responses use `Cache-Control: no-store`.

`proxy.ts` must add `/oauth/:path*` for cookie refresh on the consent screen
(Ticket 227). `/mcp`, `/oauth/token`, `/oauth/register`, `/oauth/revoke`, and the
`.well-known` routes use no cookie session.

### Implemented OAuth transport (Ticket 226)

These Node route handlers call services, never tracking repositories. Native
`.well-known` segments need no rewrites. All endpoints fail closed under
`CADENCE_MCP_ENABLED`; all responses prohibit caching. Consent UI and Settings
remain Ticket 227. `getOAuthConsent` and `completeOAuthConsent` in
`lib/services/oauth/consent.ts` take a signed-in user client and enforce browser
binding; completion additionally requires a same-origin POST. Ticket 228 calls
`verifyMcpAccessToken` before creating its RLS integration context.


### Implemented MCP transport (Ticket 228)

`app/mcp/route.ts` calls `lib/mcp/server.ts` on the Node runtime with a 60-second
Vercel maximum. The official SDK handles stateless Streamable HTTP, discovery,
version negotiation and JSON-RPC. No MCP session, subscriptions, prompts or
resources persist. While `CADENCE_MCP_APPS` is `true` (off in production), the same
route also serves the MCP Apps trial: `show_day` in `tools/list` and `tools/call`, and
`resources/list` and `resources/read` for view HTML only, each with the read scope, the
per-grant read limit, an activity row and the fixed log label
(`docs/MCP_INTEGRATION.md`, section 17; Ticket 376). `OPTIONS` is credential-free browser preflight; every other
request verifies a Cadence Bearer token before protocol handling. Cookie sessions
never authorize MCP. Scope/rate admission calls the shared integration operation
layer; user data remains RLS-scoped. Transport limits and verified protocol versions
are recorded in `MCP_INTEGRATION.md` and `qa/mcp-server.md`.


## Calendar purpose routing (Tickets 187 and 307)

Ticket 307 retires the separate Daily Brief grant. Daily Brief reads the Timeline
connection's selected calendars inside its authorized briefing services.
`purpose=agent` stays parseable for desktop builds released before Ticket 307:
`GET /api/google-calendar/connection?purpose=agent` returns a `not_configured` view,
and every other agent request fails with `not_configured`. Absent purpose or
`purpose=standard` keeps Timeline behavior; other values fail validation.
`/api/google-calendar/events` remains standard-only. A late agent consent callback
(`a_` state) installs nothing and returns `agentCalendar=error`. Desktop ignores
callbacks that name a purpose.

| Route | Methods | Purpose |
|---|---|---|
| *(retired)* `/api/google-calendar/agent-grants/retire` | — | Removed on 2026-11-25 (WS-1B) when the separate Google Calendar AI MCP grant was reactivated. |
