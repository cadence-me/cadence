# Implementation Status

## How to use this file

This file holds current state: the open-work table and the newest dated entries.
History lives in `docs/status/archive/`, one file per month, moved there unchanged.
`docs/status/README.md` maps each ticket number to its archive file and heading.
Search the archive with grep for older facts; do not read it in full.
`npm run agents:check` fails when this file is larger than 40,000 bytes.

## Update rules

Update this file whenever a ticket starts, completes, becomes blocked, is reopened, or materially changes scope.

Use these status values:

- `not_started`: No implementation work has begun.
- `in_progress`: Work has begun but is not complete or verified.
- `blocked`: Work cannot continue until a specific dependency or decision is resolved.
- `complete`: Acceptance criteria are satisfied and required verification has run, or unavailable commands are explicitly noted.
- `deferred`: Work is intentionally postponed and should not be implemented in v1 unless the docs change.

When updating a ticket row:

1. Keep the ticket scope anchored to `docs/TICKETS.md`.
2. Record key files changed, not every trivial file.
3. Record verification commands with pass/fail status.
4. Record blockers and follow-ups as concrete next actions.
5. Do not mark a ticket `complete` if `npm run lint`, `npm run typecheck`, `npm run test`, or `npm run build` failed or could not be run without explanation.
6. Do not use this file to expand v1 scope. Put future ideas in `docs/FUTURE_UPDATES.md` unless a user explicitly moves them into scope.

Recent entries and the archive:

- Add each new dated entry at the top of "Recent entries", newest first, with the date in its heading (`## <title> — <Month D, YYYY>`).
- When `npm run agents:check` reports that this file is too large, run `npm run status:archive`. It moves the oldest entries, unchanged, into `docs/status/archive/` and regenerates the index.
- Never delete history. Do not edit or reword archived entries.

## Open work

Sources: `docs/TICKETS.md` `Status:` lines for tickets that are not complete, and dated entries
from October 18, 2026 onward (in "Recent entries" below or in `docs/status/archive/`). "TICKETS"
means `docs/TICKETS.md`; "STATUS" means a dated entry, found here or through
`docs/status/README.md`. Where an entry and `git log` disagree, the row says so. Older
owner-gated items are grouped into one row per area (marked "grouped").

Compiled November 9, 2026; MCP, acceptance tooling and travel rows reconciled November 11, 2026.
Check the cited entry before acting on a row.

| Ticket or area | State | Next action or blocker | Source |
| --- | --- | --- | --- |
| Ticket 395: sync chaos simulator | Complete; 39 bugs found. The pre-iOS foundation program is fixing 38 of them (all but B39): Tickets 399, 402 and 403 are done, the merge resolver ticket is next | The owner approves pushing migration `20261210165213_hosted_account_sync_fixes.sql` to the hosted database, after the two read-only queries in Ticket 402 | TICKETS; `docs/qa/2026-12-09-sync-chaos-simulator.md` |
| Ticket 392 | In review (PR #487) | Owner decides the merge | TICKETS |
| Ticket 390 | Complete | Dependency audit fixes verified | TICKETS |
| Tickets 383–386: alongside follow-ups after the audit (D37) | 383 (web + Mac, SQLite schema 30, account sync contract 11), 384, 385 (`do-it-during-something-else` reviewed and active, 2026-11-28) and 386 complete in PR #407; hosted migrations `20261126200000`–`20261126260000` pushed November 28, 2026; PR #407 merged November 28, 2026 | Finish Ticket 365 acceptance | TICKETS, Tickets 383–386; DECISIONS, 2026-11-25 (D37) |
| Tickets 375–382, 388, 389: MCP Apps (D36, D38) | 375, 376, 377, 379 and 381 complete; all behind `CADENCE_MCP_APPS`, off in production. 378 (acceptance) `in_progress`: Claude web, ChatGPT web, VS Code Copilot and Claude on iPhone render the day view and write from it; Gemini shows text only; Claude Desktop renders no view. 380 (listing preparation) `in_progress`. 388 (view discovery) and 389 (day view polish) not started. 382 (later views) waits for 388 | Order under D38: 388 and 389 in parallel; then the views 388 marks "before submission"; then 378's final run on every required host, now including ChatGPT desktop, ending on a preview; then 380 screenshots. Production flag, listings and public copy wait for the marketing site overhaul (Ticket 246) and the owner's instruction | TICKETS, Tickets 375–382, 388, 389; `docs/qa/2026-11-28-mcp-apps-claude-chatgpt.md`; `docs/plans/2026-11-25-mcp-apps-expansion.md`; DECISIONS, 2026-11-25 (D36) and 2026-11-28 (D38) |
| Tickets 367–374: Periods, and day notes and Periods in the Daily Brief (D35) | 367–373 complete and live on web November 26, 2026; hosted migrations `20261126130000`, `20261126135000` and `20261126140000` pushed; 374 (Mac) `in_progress` since November 28, 2026 | Chat writes Periods since PR #423 (owner's yes, November 26; hosted migration `20261126150000` pushed). 374: implemented in two pull requests (store and sync at contract 12 and SQLite 0031; screens, export, import and restore). Hosted migration `20261128120000` pushed November 28, 2026. Remaining: a dev-signed installed check and a Mac release on the owner's instruction. Not yet done: a look at `/timeline` and `/behaviors` in a browser against a database, a live MCP client run, a live brief | TICKETS, Tickets 367–374; `docs/plans/2026-11-25-periods.md`; STATUS, "Periods: Tickets 367–373 — November 26, 2026" |
| Ticket 366: tracked time decides a Behavior's length from 3 tracked completions (D34) | Merged November 25, 2026 (PR #403); the Timeline row checked on production web November 26 as test account A | Installed Mac check with the next Mac release | TICKETS, Ticket 366; DECISIONS, 2026-11-25 (D34) |
| Ticket 387: the advisor compares tracked time with the intended duration | Not started; coach tips already compare for "longer" | Owner decides the three open decisions in the ticket | TICKETS, Ticket 387 |
| Tickets 356–365: alongside Behaviors and the guessed Where (D33) | 356–364 and 383–386 complete, flag off; 365 local-stack acceptance done and defect D1 fixed. All on `main` since PR #407 merged November 28, 2026 (362, 363, 360/361 follow-ups, audit fixes, 383–386, local acceptance evidence and the D1 history/older-contract fix); hosted migrations `20261125140000`–`20261125190000` and `20261126200000`–`20261126260000` pushed. Web behind `CADENCE_ALONGSIDE`, Mac behind `VITE_CADENCE_ALONGSIDE` | Finish Ticket 365 (Preview as account A, installed Mac dev-signed build, MCP acceptance). Older Macs (contracts 8–9) stay safe via `20261126260000` and `20261126250000`. The owner decides the Production flag and the Mac release | TICKETS, Tickets 356–365; DECISIONS, 2026-11-25 (D33, D37) |
| Public Trust Vercel token rotation (Ticket 350), dated Nov 29, 2026 | `cadence-public-trust-actions-2026-11` expires **Feb 27, 2027** | Rotate `VERCEL_TOKEN` in both `public-trust-*` envs before expiry | `docs/qa/2026-11-29-ticket-350-org-transfer-and-merge-queue.md` |
| Tickets 343–348: advisor avatar | 343 master confirmed in round 4 on November 22 ("go with A"); round 5: exact-size files per size and screen density, built November 22 ("Go with B"). 343–346 complete on web November 22: vector master approved, sized files, resolver, animated avatar on the Timeline, panel and Chat, shipped without a flag on the owner's instruction. 347, 348 deferred by the owner | Installed Mac check with the next Mac release; a brief move in flight does not reach the avatar yet; the old trial bench stays | TICKETS, Tickets 343–348; `docs/plans/2026-11-21-advisor-avatar.md`; DECISIONS, 2026-11-21 and 2026-11-22 |
| Tickets 331–337: sign-in by email and Apple (D31) | 331–335 complete. Email (`CADENCE_SIGN_IN_EMAIL`, 21:35Z), Apple and Settings sign-in methods (`CADENCE_SIGN_IN_APPLE`, `CADENCE_SIGN_IN_LINKING`, 21:36Z) **live on production web** since November 13, 2026; hosted migrations equal git; final production check passed November 13, 22:05–22:20Z. 336 published in Cadence for Mac 0.1.11 (November 14, 06:14Z; release packet). 337 web rows done | 337: acceptance row 6 on the installed 0.1.11 (each method links, syncs, refuses a second account); row 3's Apple half (a Google account adds Apple, then signs in with it: needs the owner's Apple Account). Follow-ups: next row | TICKETS, Tickets 331–337; DECISIONS, 2026-11-13 (D31); `docs/qa/2026-11-13-sign-in-final-verification.md` |
| Sign-in follow-ups (from the November 13 final check) | Open, none blocks users today | (1) Done November 14: reminder email sender renamed from "Identity Scaffolding" to "Cadence" (next entry). (2) Done November 14: replies to `hello@`, `login@` and `support@cadence-me.com` reach a Microsoft 365 shared mailbox (next entry). (3) Sequenzy open tracking on (pixel in sign-in email). (4) SMTP key is full access; a `transactional_sender` key would do. (5) Turnstile widget allows `localhost` and `127.0.0.1`. (6) Test login host check passes from the LAN under `next dev`. (7) First link refused for branched status history: Ticket 341 (row below). (8) After a refused CAPTCHA the email form clears the typed address. (9) Shared per-IP OTP and verify limits: fixed and live under Ticket 338 (next row). (10) 32 acceptance OAuth clients and the `localhost` redirect entries remain on production. (11) Token refresh in `proxy.ts` shared one per-address limit and a refused refresh signed people out: fixed and live under Ticket 339 (next row) | `docs/qa/2026-11-13-sign-in-final-verification.md` |
| Tickets 338–340: sign-in limits per person | **Live in production since November 14, 2026, 01:44Z.** Hosted `security_sb_forwarded_for_enabled` on; Vercel Production `CADENCE_TURNSTILE_SECRET_KEY` and `SUPABASE_SECRET_KEY` (existing `default` key) set, owner-approved 01:34Z. Two-network checks passed for wrong codes, refresh and the sign-in callback | Follow-up ticket needed: forward Change address (`PUT /user`); hosted measurement shows it works. Remove-a-method check not run (no spare provider account) | TICKETS, Tickets 338–340; `docs/qa/2026-11-13-ticket-338-email-rate-limit.md`, section G |
| Ticket 341: account link accepts a hosted connector and manual mark pair | Resolver fix and tests rebuilt on current main (replaces PR #283) | Installed check: a dev-signed build on the test Mac re-links account A without restoring its database; ships with the next Mac release | TICKETS, Ticket 341 |
| Sign in with Apple client-secret rotation (Ticket 333), row dated November 13, 2026 | Current secret made November 13, 2026, 18:58Z; **expires May 12, 2027**; **rotate by April 12, 2027**. Held by the Supabase Apple provider and Vercel Production `APPLE_SIGN_IN_CLIENT_SECRET` | Rotate with `docs/OPERATIONS.md`, "Sign in with Apple (Ticket 333)" (owner approves the key read); the same section covers a missed rotation. Update this row with the new dates | OPERATIONS, "Sign in with Apple (Ticket 333)" |
| Tickets 310–324: connector completion (D28) | 310–324 complete; `CADENCE_CONNECTOR_COMPLETION` on in Production since November 13, 2026, 04:30 UTC. Ticket 323 matrix passed on a local stack, deployed web and the installed Mac 0.1.10 (`docs/qa/2026-11-12-connector-completion-acceptance.md`) | Owner deletes the Hevy test workouts and routines, then an agent records the `deleted`-event rows. One-day Vercel usage measurement due after November 14, 04:30 UTC (US$5/month ceiling, `docs/COSTS.md`). Mac count control is a follow-up | TICKETS, Tickets 310–324; DECISIONS, 2026-11-12 |
| First account link times out for a large account | Fixed: PR #247 merged as `7e829202` with hosted migration `20261112120000`; the owner's Mac first link passed November 12 at 05:52Z | The Mac error-text fix shipped in 0.1.11 | STATUS, "Owner's Mac first link after the hosted fix — November 12, 2026" |
| Ticket 326: configuration history in two key shapes (defect D2, web export 500) | Read-side fix on branch `claude/fix-export-camelcase-60ae30`: export, BehaviorLog restore and Daily Brief history normalize camelCase snapshots; the export route logs failures | Merge and check export as account A on production; Mac account sync still uploads camelCase snapshots (writer fix ships with a later Mac release); optional data migration needs the owner's approval | TICKETS, Ticket 326; STATUS, "Ticket 326: web export reads Mac-written configuration history — November 11, 2026" |
| Ticket 293: test-access preflight | Merged November 10, 2026; awaiting verification | First live preflight run per suite | TICKETS, Ticket 293; STATUS, "Ticket 293: test-access preflight for acceptance runs — November 7, 2026" |
| Tickets 294–300: Daily Brief on the user's ChatGPT plan | 294–299 merged; hidden behind `VITE_CADENCE_CHATGPT_PLAN`; 300 deferred | Paused by the owner on November 12: the feature stays hidden and Ticket 300 waits until the owner turns it on. The production device-model flag must stay unset; L-019 logo gap and P-029 to P-031, P-045 and P-046 messaging review remain activation gates | TICKETS, Tickets 294–300; `docs/DECISIONS.md`, 2026-11-12 |
| Tickets 289–290: Daily Brief prompt, model and effort candidates | Candidates in the development workbench; production pinned; comparison on H1–H10 and S1 prepared November 11 | Owner sets a spend cap (US$2 asked) and optionally names extra models; agents run the comparison; the owner promotes or rejects under Ticket 184's rules | TICKETS, Tickets 289–290; `docs/qa/daily-brief-prompt-consolidation.md`, "Prepared owner comparison" |
| Ticket 291: skill-rule acceptance scenarios | Local-stack run with `claude-code` passed all three scenarios November 11 | Production run with the API clients; needs a spend cap for the QA keys | TICKETS, Ticket 291; `docs/qa/mcp-server.md`, "First local run — November 11, 2026" |
| Leave reminder send-time Calendar read (follow-up) | Entry says "not pushed"; `git log` shows PR #200 merged as `2d16bf12` | Deployment not recorded: unclear — see source | STATUS, "Follow-up: keep a leave reminder when the send-time Calendar read fails — November 8, 2026" |
| Behavior place edit withdraws its leave time (web) | Entry says "not pushed"; `git log` shows PR #198 merged as `d643a6e7` | Not yet rechecked live | STATUS, "Follow-up after the Wave 6 deploy: a Behavior place edit withdraws its leave time — November 7, 2026" |
| Mac leave reminders for newly added Calendar events | PR #198 in 0.1.10; installed run on November 12 inconclusive (event too close to plan a reminder) | Rerun on the test Mac with an event at least two hours ahead | STATUS, "Cadence for Mac 0.1.10 notarized — November 12, 2026" |
| Updater key rotation and new Developer ID identity | 0.1.10 published November 12, 05:29–05:33Z, with the rotated key and new identity; 0.1.9 and earlier install it by hand once | Renew the certificate before December 11, 2027. PR #241 and PR #243 shipped dormant in 0.1.11 after ordinary installed acceptance | DECISIONS, 2026-11-11; STATUS, "Cadence for Mac 0.1.10 notarized — November 12, 2026"; release packet, "PR review follow-up" |
| Ticket 325: release credential backup and restore | Identity, notarization-password and updater backups verified November 12; API-key backup and checks recorded as passed in `dd4cb67b`; notarization uses the API key (0.1.10) | Certificate-renewal spike | DECISIONS, 2026-11-11 (D29); TICKETS, Ticket 325; STATUS, "Ticket 325: live backups verified — November 12, 2026"; 0.1.10 release packet |
| Cadence for Mac 0.1.20 | Published December 1. The real 0.1.19 updater installed schema 32 and sync contract 13. All 39 SQLite tables retained their domain data. The public download and both feeds passed readback. | Revoked-session recovery awaits owner approval. macOS 14 runtime remains unverified. Ticket 245 tracks the Google AI Calendar warning. | [0.1.20 release packet](docs/qa/2026-12-01-desktop-0.1.20-release-packet.md) |
| Ticket 285: installed Mac acceptance | Run November 6–7, including Calendar-event activation on published 0.1.9 | Closure not stated: unclear — see source; user guide line for `P-027` still to add | TICKETS, Ticket 285; STATUS, "Ticket 285 defect fixed: blank Mac window from the archive notice — November 7, 2026" |
| Ticket 284: web acceptance with the real clock | Evidence recorded, awaiting verification; seven findings fixed on `travel-wave6` (merged as PR #196 per `git log`) | Verification of the evidence and fixes; Ticket 283 Outlook or iCloud routed event not checked (no test connector) | TICKETS, Ticket 284; STATUS, "Travel advisory revamp Wave 6: Ticket 284 web acceptance with the real clock — November 6, 2026" |
| Travel revamp Tickets 260–283 | Merged as PRs #189–#194 and #196, November 5–7, 2026; live on web; Mac parts released in 0.1.9; hosted equals git, so the 275–277 migrations are applied; TICKETS reconciled November 11, 2026 | Release acceptance continues under Tickets 165, 284 and 285; production setting of `CADENCE_LEAVE_REMINDER_JOB` not checked | TICKETS, Tickets 260–283; STATUS, "Ledger cleanup — November 11, 2026" |
| Ticket 165: travel release acceptance | In progress | Denied state; installed Open Location Services and Check again; installed status-only permission regression. Directions matrix: web rows in Ticket 284, installed Mac row in Ticket 285 | TICKETS, Ticket 165; STATUS, Ticket 284 and Ticket 285 entries (November 6–7) |
| Ticket 187 / Calendar MCP migration (PR #398) | Live on web (`cadence-lo22vs16w`, November 25, 2026): `calendarmcp.googleapis.com` + Model Armor `INSPECT_AND_BLOCK` + `P-090` Privacy live; Phase 0 live wire check passed (`docs/qa/2026-11-25-google-calendar-mcp-spike.md`) | Google sensitive-scope verification (Ticket 245) held until the pre-beta marketing site overhaul (`P-048` / Ticket 246) ships (submit before Feb 1, 2027); Mac `0.1.17` publication | TICKETS, Tickets 187 & 245; `docs/qa/2026-11-25-google-calendar-mcp-spike.md` |
| Launch narrative follow-ups (D30, Ticket 327 complete) | `docs/NARRATIVE.md` accepted November 13; positioning is "behavioral remodeling assistant"; no public copy changed | Owner decides the beta audience from the Ticket 328 report and approves interviews; the pre-beta marketing site overhaul (`P-048`), listings, visual identity and the social system each need a ticket; claims table not checked against production. **Reminder:** once the marketing site overhaul deploys, return to Ticket 245 to re-record the demo video & submit `cadence-calendar-agent-prod` before Feb 1, 2027 | TICKETS, Tickets 327 & 245; DECISIONS, 2026-11-13 (D30); P-048, P-090 |
| Tickets 245–246: messaging track | Filed October 27; not development tickets | 245: Google verification submission (`cadence-calendar-agent-prod`, `P-090` Privacy live, dry-run video verified Nov 25; **held until pre-beta marketing site overhaul (`P-048` / Ticket 246) ships — re-record & submit before Feb 1, 2027**). 246: pre-launch messaging pass | TICKETS, Tickets 245–246; P-048, P-090; `docs/qa/2026-11-25-google-calendar-mcp-spike.md` |
| Ticket 212: home and travel in onboarding | Live on web since October 24 | Authenticated browser QA of the setup row against a real routing report; installed desktop QA | TICKETS, Ticket 212 |
| Ticket 216: completion place labels | Live on web since October 24 | iPhone Safari re-prompt check; installed signed-desktop CoreLocation acceptance; `P-001` | TICKETS, Ticket 216 |
| Ticket 217: learned travel habits | Live on web since October 24 | Production QA; installed desktop acceptance; `P-002` | TICKETS, Ticket 217 |
| Ticket 218: weather travel margin | Code live; weather off | Operator clearance (`CADENCE_WEATHER_PROVIDER_CLEARANCE`); paid plan; deployed-web and installed acceptance; `P-003` | TICKETS, Ticket 218 |
| Ticket 219: travel facts in Daily Brief input | Stages 1 and 2 live on web | Google's reply to support case 76805292 and the day-level-facts decision; `P-004`, `P-012`; installed desktop acceptance | TICKETS, Ticket 219 |
| Ticket 184: owner-reviewed briefing candidate | Candidate 3 (`daily_brief@1.2`) from the October 23 review | Held-out cases, quality acceptance, promotion and rollback execution | TICKETS, Ticket 184; STATUS, "Ticket 184 candidate 3 — October 23, 2026" |
| Ticket 188: duration estimates from descriptions | Implementation started; recovered for owner review October 22 | Landing decision: unclear — see source | TICKETS, Ticket 188; STATUS, "Tickets 187, 184 candidate 2 and 188 recovered for review — October 22, 2026" |
| Ticket 130: account synchronization | TICKETS says in progress (2026-09-08) | The owner decides its state | TICKETS, Ticket 130; STATUS, "Ticket ledger reconciled with production — October 27, 2026" |
| Account sync timezone rule | PR #159 merged October 28; hosted push authorized | Not verified: a timezone change synced from an installed Mac after the push; authenticated hosted sync against the new rule | STATUS, "Account sync timezone rule for archived Behaviors — October 27, 2026" |
| Ticket 232: MCP production acceptance | Live acceptance complete October 31 | Trust Preview → Production run: unclear — see source | STATUS, "Ticket 232 live acceptance complete — October 31, 2026" |
| Trust evidence binding (launch gate) | Marketing-ID refresh paused before public launch; the Trust page reads Stale; the nightly collection still runs | Before launch: automate the refresh after each production deploy, run it once, collect Production evidence and confirm Passed. No agent refreshes or asks before then | DECISIONS, 2026-11-11, "No Trust marketing-ID refresh before launch"; `docs/OPERATIONS.md`, "Public-product operations" |
| MCP acceptance tooling, Tickets 247–258 | Complete except conditional Ticket 253 (on hold); TICKETS reconciled November 11, 2026 | None: the consent 500 before hydration is fixed (Ticket 379, November 26) | STATUS, "Automated MCP client acceptance: Tickets 247–258 — October 31, 2026"; TICKETS, Ticket 253 |
| Connector Tickets 236, 240–242 (Hevy, iCloud, Outlook) | Hevy, Outlook (personal account) and iCloud (owner's Apple Account) passed on production web and installed Mac 0.1.10 (November 11–12); cross-tenant Outlook checks skipped by owner decision | Not verified on production: an iCloud event on Timeline (no events in the selected calendars), the Outlook `cadence://` completion, sign-out and account-switch cache cleanup, Hevy key entry on the Mac. Owner revokes the "Cadence QA" app-specific password when testing ends. 241 step 7 copy is live and awaits the owner's review | TICKETS, Tickets 236, 240, 241, 242; STATUS, "iCloud production acceptance — November 12, 2026" |
| Tickets 243–244: travel backlog | Filed October 22; backlog | None scheduled | TICKETS, Tickets 243–244 |
| Daily Brief release acceptance (grouped): Tickets 147, 148, 155, 161, 168, 169, 172, 173, 174, 182, 183, 185 | In progress or implemented in source; reconciled October 27: still open | Ticket 174 carries hosted, deployed-web and installed-desktop gates; 182–183 owner-run live checks; 185 awaits owner product decisions | TICKETS, Ticket 174 and each listed ticket |
| Google Calendar Timeline (grouped): Tickets 133–137, 141, 150 | In progress; reconciled October 27: still open | Post-approval web and native consent smoke checks; 137 provider-failure, Workspace and installed fixture cases; 150 live custom-name check | TICKETS, Tickets 137, 141, 150 |
| Earlier travel tickets (grouped): 160, 162–164, 166, 167, 170, 171 | Implemented in source or discovery complete | Release gates sit in Tickets 165 and 174; owner re-acceptance for 166–167 | TICKETS, each listed ticket |
| Desktop release follow-ups (grouped): Tickets 142, 143 | Complete in source; web deployed September 18 | Installed-native release acceptance | TICKETS, Tickets 142–143 |
| Operations (grouped): Tickets 091, 104, 105, 128 | 091 and 105 in progress; 104 and 128 blocked; reconciled October 27 | 104: operator diagnostics or an authorized route test; 105: verify deployed browser-push delivery after the reviewed web-push 4.0.0 upgrade; 128: a revised candidate needs a new measured gate | TICKETS, Tickets 091, 104, 105, 128 |

## Recent entries

## Ticket 403 complete: Mac fixes for six sync defects, SQLite schema 33 — December 10, 2026

Pre-iOS foundation program, Wave 1. Cadence for Mac's local generation and SQLite store fix their half of B1, B3, B5, B30, B37 and B38; SQLite migration `0033_slot_retirement_clears_lineage.sql` adds one trigger and rewrites no rows. B14 is not fixed here: it needs the account merge, the next ticket. An independent Rust review found that the first B30 guard could refuse a valid delete on every sync; the guard now reads no clock, as in Postgres (D39). On Linux: `cargo test --lib` 205 passed, `npm run desktop:contract:test` passed, all 63 simulator repro tests passed with Tickets 402 and 403 together. Not verified: a macOS build beyond CI, and the upgrade on a real installed database. The fixes reach people with the next Mac release. Platform impact: Ticket 403 table. Messaging impact: none.

## Ticket 402 complete: hosted fixes for seven sync defects, D39 recorded — December 10, 2026

Pre-iOS foundation program, Wave 1. One migration, `20261210165213_hosted_account_sync_fixes.sql`, fixes the Postgres half of B2, B4, B7, B27, B29, B30 and B37, with no contract, snapshot or signature change. D39 (the owner's decision: the scheduler wins) is recorded; the sync delete guard reads no clock, because generation judges "future" and a device's delete can arrive later. An independent SQL review found one blocker (a parked Occurrence kept its temporary start time), fixed with three new fixture cases. `npm run local -- rehearse` passed; all 63 simulator repro tests passed. **Not pushed to the hosted database: the owner approves that.** Platform impact: Ticket 402 table. Messaging impact: none.

## Ticket 397 complete: generated registries replace three section 9 rituals — December 10, 2026

`npm run codegen` writes, and `codegen:check` (the first `verify` step) byte-compares, the
MCP contract outputs and lock (#504, #508), the interaction marker lock (#506) and the
account sync Rust types, shape files and SQL shape smoke (#507). Adding an MCP read tool
went from 21 files to 14, with no copy-keeping edits left. A button and a synced column
keep their file count, but their hand-typed copies are now generated or checked.
Two flaky tests found on the way were fixed in #505 and #513.

Platform impact: Ticket 397 table (no run-time change). Messaging impact: none.

## Ticket 404 complete: account deletion API for native clients — December 10, 2026

Pre-iOS foundation program, Wave 1 (auth slice of plan step `IOS-190f`). `POST /api/account/delete` deletes the caller's account with a bearer token, a typed `DELETE` and a sign-in within 15 minutes (`docs/RULES_REGISTER.md` AUTH-01), through the same service as Settings on the web. Deletion on web and API now also deletes the Sequenzy subscriber, and stops with the account unchanged when Sequenzy fails. `POST /api/auth/apple-notifications` verifies Apple's signed notifications and is off unless configured. An independent security review found no blocker; its fixes are included. Open: the database function that lets a notification forget a kept Apple token (next pull request), and five owner questions in the ticket. No real provider was called. Platform impact: Ticket 404 table. Messaging impact: none.

## Ticket 401 complete: core gives the same results in every locale — December 10, 2026

Pre-iOS foundation program, Wave 1 (plan step `IOS-190a`). Core no longer reads the host's default locale: `packages/core/src/text-order.ts` replaces every bare `localeCompare` and locale case call, and `npm run core:check` rejects new ones. The Temporal polyfill runs on native BigInt through a `jsbi` alias in the Next.js, Mac and Vitest configurations, and `formatClockTimeLabel` accepts an injected formatter. No pinned fingerprint or export changed. Lists sorted in the browser or the Mac now use English collation whatever the person's language. `npm run verify` passed except load timeouts in three files that pass alone. Platform impact: Ticket 401 table. Messaging impact: none.

## Ticket 399 complete: eight restore, export and web generation defects fixed — December 10, 2026

Pre-iOS foundation program, Wave 0. Fixes B12 (web generation after a westward timezone change), B13, B22, B23 (restore write plan), B31, B33 (restore matching), B32 (cleared description) and B34 (export timezone of an Occurrence with no configuration event) from `docs/qa/2026-12-09-sync-chaos-simulator.md`; each "known bug" repro is now a regression test. Review added: status events ordered by instant, and a provenance mapping reserves a time entry only for rows the backup holds. B33 covers one unmatched shared time and one entry to create. `npm run verify`, `npm run local -- rehearse` and the restore sim repros passed. Web and Mac share the planners. Platform impact: Ticket 399 table. Messaging impact: none.

## Ticket 400 complete: Rust and the desktop contract harness run on Linux — December 10, 2026

Pre-iOS foundation program, Wave 0. Closes the Ticket 396 follow-up (Rust bootstrap and the `auth.rs` cfg gate). `npm run desktop:cargo` runs cargo natively or in the `cadence-native-dependency-audit:1.100.1` image with no sudo; `scripts/legacy-zoneinfo.mjs` supplies legacy zone names. On the Linux host: `cargo test --lib` 194 passed, `npm run desktop:contract:test` passed, a 4-seed `sync:chaos` smoke ran. Not verified: the macOS build (CI covers it). The simulator still needs its own stack (HS256 tokens). Platform impact: Ticket 400 table. Messaging impact: none.

## Ticket 398 complete: typed Behavior form validation in core — December 10, 2026

Pre-iOS foundation program, Wave 0 (plan step `IOS-190b`). The Behavior form's rules and limits moved from `lib/services/behavior-form.ts` to the pure `packages/core/src/services/behavior-form-validation.ts`; the lib file only reads `FormData`. No behavior or message changed. `npm run verify` passed. Platform impact: Ticket 398 table. Messaging impact: none.

## Ticket 396 complete: local self-verification tools for agents — December 9, 2026

- Three new tools let an agent verify its work end to end on its own machine. `npm run local` runs a safe, seeded local Supabase with drift checks, an ES256 signing key, a proven app environment, a `psql` shim and a ~75 s local `rehearse`. `npm run local:see -- <route>` renders a signed-in page as png, text, aria tree and report. `npm run local:mcp -- smoke` runs every MCP tool on the working tree with real OAuth. All of it lives in `scripts/local/`; no product code changed.
- Verified for real from a cold stack. Three reviews (cold path, safety, code) and a re-verification ran, and every blocker and major finding was fixed. 228 local and governance tests pass.
- Follow-ups recorded in Ticket 396: the "Could not load recent chats." sidebar error when AI is off; migration `20261202051349` cannot be re-run; a Rust toolchain bootstrap and an `auth.rs` cfg gate for the desktop contract harness on Linux; parallel `npm run verify`.

## Ticket 395 complete: multi-device sync chaos simulator, 39 bugs with repros — December 9, 2026

- **Built:** `npm run sync:chaos` plays seeded seven-day weeks on two real SQLite stores (the
  `local-store-contract` binary) and the web against a local Supabase stack with all 183
  migrations, with offline spells, lost requests and replies, and crashes around sync.
  Gated behind `CADENCE_SYNC_CHAOS=1`; `docs/OPERATIONS.md` has the steps.
- **Result:** 500 seeds; 56 converged cleanly. Every failure in the other 444 traces to a
  confirmed bug; none diverged silently (both Macs "current" with different rows).
- **Bugs:** 39 confirmed (B1–B39, 5 critical), each with a standalone "known bug" repro in
  `tests/sync-known-bugs.*`; findings in `docs/qa/2026-12-09-sync-chaos-simulator.md`. The
  November 28 mirror case (entry below) is B6 and still stops sync. No fix is included;
  the owner decides which to schedule.

Platform impact: Ticket 395 table (no product behavior change). Messaging impact: none.

## Ticket 394 complete: test runtime cut 70% and low-signal test noise pruned — December 7, 2026

Benchmarked and categorized all 694 test files, retired 37 immutable-migration-text / redundant static-markup files, merged 113 fragmented suites into cohesive domain targets, extracted 12 shared helpers in `tests/helpers/`, sped up the slowest CLI/git/DOM suites (`desktop-release-acceptance.mjs` via `node:sqlite` + macOS CI automation, template/`fast-import` git repos, `/bin/sh` stubs, injectable `OAUTH_MAINTENANCE_TIMEOUT_MS`), and tuned `vitest.config.ts` + `scripts/vitest-config-helpers.mjs` (`pool: "threads"`, conservative pure-Node `node-shared` project with regression tests, excluding 41 always-skipped gated suites from default discovery while preserving CLI option parsing).

- **Metrics:** `npm run test` wall-clock `48.69s` → `14.61s` real / `14.04s` Vitest (−70.0% / −70.8% cool run; `16.47s` real / `15.99s` Vitest back-to-back 3-run median; 3-shard CI `6.66s` / `6.24s` / `5.64s`), test files `694` → `545` (−149 net), test LOC `164,444` → `132,956` (−31,488 / −19.1%; −29,992 net across tests + helpers). Full migration inventory and benchmark record: `docs/qa/2026-12-07-ticket-394-test-suite-audit.md`. Pushed back on forcing 40% LOC deletion to avoid dropping real behavioral, resolver, security, or contract regression coverage.
- **Verification:** `npm run verify -- --fast` passed all steps (`agents:check`, `map:check`, `resolvers:check`, `migrations:check`, `changes:check`, `lint`, `typecheck`, `test`, `test:web-client`, `desktop:typecheck`), plus `tests/desktop-release-acceptance.test.ts` on macOS arm64 (72/72 passed).

Platform impact: Ticket 394 table (no product behavior change). Messaging impact: none.

## Agent instruction audit and ablation — December 3, 2026

Ticket 392, in review (PR #487). `AGENTS.md` shrank from 49,047 to 3,143 bytes after a pre-registered ablation found no score
difference between the full, domain-only and minimal files (18 runs, all 20 of 20). New
checks replace the prose: `npm run verify`, `migrations:check`, `changes:check` and the
`tests/governance-*` tests. Four guidance docs are deleted; `docs/ARCHITECTURE_MAP.md` stays by owner decision. Evidence:
`docs/qa/2026-12-03-instruction-ablation/RESULTS.md`. Open: turn the "edits that must happen
together" lists (new MCP tool, sync contract bump, SQLite migration) into tests.

## Ticket 391 parent schedules released on web and Mac — December 1, 2026

Vercel deployed merge commit `2be35a42` from PR #480. Supabase applied all seven migrations
through `20261130211055`. The production readback verified the schedule guards, sync contract
13 and row-level security. All 25 checks passed on the merge commit.

Cadence for Mac 0.1.20 reached the stable and preview feeds and the public download.
The 0.1.19 updater preserved all 78 Behaviors, 284 Occurrences and 219 reminder deliveries
on the test Mac. [Release packet](docs/qa/2026-12-01-desktop-0.1.20-release-packet.md)

## Early completion prompt and weighted proposals — November 30, 2026

Early `done_at` prompt (60 min), persisted **Just now**, `completion_time_shift` signal + cards, and `20261202051349_completion_time_shift_proposals.sql`. Web + Mac; messaging none.

## Ticket 390 dependency audit review — November 30, 2026

Fable verified the locks and logs. Dagger, hosted rehearsal and 190 macOS tests passed. See `dependency-audit/README.md`.
