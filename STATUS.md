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
| Ticket 395: sync chaos simulator | Complete; 39 bugs found. The pre-iOS foundation program fixed 38 of them (all but B39): Tickets 399, 402, 403, 405, 406 and 412 are done. Ticket 409 (iPhone repository hygiene, token generator, AASA and APNs stubs) is complete and stays off until its environment variables are set. Tickets 407 (shared Rust store crate), 408 (local runtime, sync journal, command contract), and 414 (durable sync journal & command ledger, SQLite 34) are complete. Ticket 410 (incremental delta sync, D40, contract 15, SQLite 35, Parts A–E) and Ticket 411 (handoff report) are complete. Wave 5 gate passed: 500/500 converged in `--mode delta` (498/500 first pass; seeds 80 and 363 hit transient Kong 502s and converged 1/1 alone; 0 `divergence`, 0 `delta-i1`, 0 `delta-i2`), 30/30 `--mode both`, 12/12 §7/§8.5 delta scenarios, 65/65 `sync-known-bugs` in both modes, `desktop:contract:test` 102/1 skipped, `cargo test --workspace` 254, `local rehearse` 12 phases, `local:mcp smoke` 30/30, `public-source:check` clean. **Rolled out & decisions implemented December 19, 2026:** owner-approved `service_role` grants recorded (`docs/DECISIONS.md`, 2026-12-19), all six hosted migrations (`20261210165213`–`20261213140000`) pushed to production (hosted contract 15, floor 14, RLS and grants verified), Cadence for Mac 0.1.21 (SQLite 35, contract 15) notarized, verified via real updater on `test-mac`, and published, all open product/design questions resolved in D42 / Ticket 416 (with web/API account deletion parity), and Mac Google Calendar "Add Google" parity built in Ticket 417 | Ticket 417 ships in the next Mac release after `0.1.21`; remaining items are B39 UI pass and owner-triggered M0/M1 iOS activation | TICKETS; `docs/DECISIONS.md` (D42); `docs/qa/2026-12-14-pre-ios-foundation-report.md`; [0.1.21 release packet](docs/qa/2026-12-19-desktop-0.1.21-release-packet.md) |
| Ticket 392 | In review (PR #487) | Owner decides the merge | TICKETS |
| Ticket 390 | Complete | Dependency audit fixes verified | TICKETS |
| Tickets 383–386: alongside follow-ups after the audit (D37) | Complete and live (PR #407; hosted migrations `20261126200000`–`20261126260000` pushed November 28, 2026) | None of their own; Ticket 365 holds the last check | TICKETS, Tickets 383–386; DECISIONS, 2026-11-25 (D37) |
| Tickets 375–382, 388, 389, 434–437: MCP Apps (D36, D38, D44) | 375–377, 379, 381, 388 complete; behind `CADENCE_MCP_APPS` (off in prod). 389 `in_progress`: PR #562 + D44 Cadence grammar in `day.css`, awaiting host check. 388 split 434–437: 434–437 complete in source (Dec 24, 2026); 382 holds #5–9. 378 (adds ChatGPT/Gemini Mobile) & 380 `in_progress` | Claude web & ChatGPT web passed on a tunnel (Dec 25, 2026); next: phones, desktop apps, Gemini, VS Code, then the preview run. Owner looks at the five 380 captures. Prod flag & submissions wait for Ticket 246 + owner | TICKETS 375–382, 388–389, 434–437; `docs/qa/2026-12-21-mcp-apps-view-discovery.md`; DECISIONS D36, D38, D44 |
| Tickets 367–374: Periods, and day notes and Periods in the Daily Brief (D35) | 367–373 complete and live on web November 26, 2026; hosted migrations `20261126130000`, `20261126135000` and `20261126140000` pushed; 374 (Mac) `in_progress` since November 28, 2026 | Chat writes Periods since PR #423 (owner's yes, November 26; hosted migration `20261126150000` pushed). 374: implemented in two pull requests (store and sync at contract 12 and SQLite 0031; screens, export, import and restore). Hosted migration `20261128120000` pushed November 28, 2026. Remaining: a dev-signed installed check and a Mac release on the owner's instruction. Not yet done: a look at `/timeline` and `/behaviors` in a browser against a database, a live MCP client run, a live brief | TICKETS, Tickets 367–374; `docs/plans/2026-11-25-periods.md`; STATUS, "Periods: Tickets 367–373 — November 26, 2026" |
| Ticket 366: tracked time decides a Behavior's length from 3 tracked completions (D34) | Merged November 25, 2026 (PR #403); the Timeline row checked on production web November 26 as test account A | Installed Mac check with the next Mac release | TICKETS, Ticket 366; DECISIONS, 2026-11-25 (D34) |
| Ticket 387: the advisor compares tracked time with the intended duration | Complete (Dec 25, 2026, D45) | Coach `session_length` aligned with LEN-01–LEN-04 (floor 3, 10 most recent completions, 56-day session read); silent on `shorter`; Daily Brief model input unchanged | TICKETS, Ticket 387; DECISIONS (D45) |
| Tickets 356–365: alongside Behaviors and the guessed Where (D33) | 356–364 complete. **Live:** `CADENCE_ALONGSIDE` on in Production since November 28, 2026; in Cadence for Mac since 0.1.19. 365 `in_progress`: December 25 acceptance passed on Production web, Mac 0.1.21 and MCP; defect D2 (false "Possible overlap") fixed on web in PR #589 | Owner: Google Maps spend cap for the one check not run (a move into a trip, refused); the next Mac release carries the D2 fix. Follow-up to decide: a Behavior write waits for an account-wide sync (25 s with 98 Behaviors) | TICKETS, Tickets 356–365; `docs/qa/2026-12-25-alongside-release-acceptance.md`; DECISIONS, 2026-11-25 (D33, D37) |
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
| Tickets 289–290: Daily Brief prompt, model and effort candidates | Comparison on H1–H10 and S1 ran Dec 25, 2026 (94 calls, US$0.0430 under US$2 cap; no extra M1 models); production stays pinned (`layered`, `low`) | Owner promotion/rejection call under Ticket 184: `consolidated` hit 8/37 `validation_unknown_ref` delivery failures (do not promote as-is); `medium` effort passed 20/20 at +33% cost and 2.5x p95 latency (keep `low`) | TICKETS, Tickets 289–290; `docs/qa/daily-brief-prompt-consolidation.md`, "Owner comparison run — December 25, 2026" |
| Ticket 291: skill-rule acceptance scenarios | Complete (Dec 25, 2026): local `claude-code` (Nov 11) and production `anthropic-api` + `openai-api` (Dec 25, ~US$1.36 of US$2 cap) passed all three scenarios; 0 active grants, test Behaviors archived | Optional follow-up: investigate initial `limit_exceeded` on first `get_timeline`/`list_behaviors` call in API runs | TICKETS, Ticket 291; `docs/qa/mcp-server.md`, "Production API-client run — December 25, 2026" |
| Leave reminder send-time Calendar read (follow-up) | Entry says "not pushed"; `git log` shows PR #200 merged as `2d16bf12` | Deployment not recorded: unclear — see source | STATUS, "Follow-up: keep a leave reminder when the send-time Calendar read fails — November 8, 2026" |
| Behavior place edit withdraws its leave time (web) | Entry says "not pushed"; `git log` shows PR #198 merged as `d643a6e7` | Not yet rechecked live | STATUS, "Follow-up after the Wave 6 deploy: a Behavior place edit withdraws its leave time — November 7, 2026" |
| Mac leave reminders for newly added Calendar events | PR #198 in 0.1.10; installed run on November 12 inconclusive (event too close to plan a reminder) | Rerun on the test Mac with an event at least two hours ahead | STATUS, "Cadence for Mac 0.1.10 notarized — November 12, 2026" |
| Updater key rotation and new Developer ID identity | 0.1.10 published November 12, 05:29–05:33Z, with the rotated key and new identity; 0.1.9 and earlier install it by hand once | Renew the certificate before December 11, 2027. PR #241 and PR #243 shipped dormant in 0.1.11 after ordinary installed acceptance | DECISIONS, 2026-11-11; STATUS, "Cadence for Mac 0.1.10 notarized — November 12, 2026"; release packet, "PR review follow-up" |
| Ticket 325: release credential backup and restore | Identity, notarization-password and updater backups verified November 12; API-key backup and checks recorded as passed in `dd4cb67b`; notarization uses the API key (0.1.10) | Certificate-renewal spike | DECISIONS, 2026-11-11 (D29); TICKETS, Ticket 325; STATUS, "Ticket 325: live backups verified — November 12, 2026"; 0.1.10 release packet |
| Cadence for Mac 0.1.21 | Published December 19, 2026. Built from `4532e248` (PR #549), notarized by Apple (app + DMG), upgraded on `test-mac` from 0.1.20 via the real updater (SQLite 32 → 35, contract 13 → 15, live contract-15 launch sync + delta round + hosted digest audit, all 24 checked tables preserved, 0 secret findings, 90/90 native reminders). Public download and both feeds passed anonymous readback, Minisign, Gatekeeper, and `syspolicy_check distribution`. | Revoked-session recovery awaits owner approval. macOS 14 runtime remains unverified. Ticket 245 tracks the Google AI Calendar warning. | [0.1.21 release packet](docs/qa/2026-12-19-desktop-0.1.21-release-packet.md) |
| Ticket 285: installed Mac acceptance | Run November 6–7, including Calendar-event activation on published 0.1.9 | Closure not stated: unclear — see source; user guide line for `P-027` still to add | TICKETS, Ticket 285; STATUS, "Ticket 285 defect fixed: blank Mac window from the archive notice — November 7, 2026" |
| Ticket 284: web acceptance with the real clock | Evidence recorded, awaiting verification; seven findings fixed on `travel-wave6` (merged as PR #196 per `git log`) | Verification of the evidence and fixes; Ticket 283 Outlook or iCloud routed event not checked (no test connector) | TICKETS, Ticket 284; STATUS, "Travel advisory revamp Wave 6: Ticket 284 web acceptance with the real clock — November 6, 2026" |
| Travel revamp Tickets 260–283 | Merged as PRs #189–#194 and #196, November 5–7, 2026; live on web; Mac parts released in 0.1.9; hosted equals git, so the 275–277 migrations are applied; TICKETS reconciled November 11, 2026 | Release acceptance continues under Tickets 165, 284 and 285; production setting of `CADENCE_LEAVE_REMINDER_JOB` not checked | TICKETS, Tickets 260–283; STATUS, "Ledger cleanup — November 11, 2026" |
| Ticket 165: travel release acceptance | In progress | Denied state; installed Open Location Services and Check again; installed status-only permission regression. Directions matrix: web rows in Ticket 284, installed Mac row in Ticket 285 | TICKETS, Ticket 165; STATUS, Ticket 284 and Ticket 285 entries (November 6–7) |
| Ticket 187 / Calendar MCP migration (PR #398) | Live on web (`cadence-lo22vs16w`, November 25, 2026): `calendarmcp.googleapis.com` + Model Armor `INSPECT_AND_BLOCK` + `P-090` Privacy live; Phase 0 live wire check passed (`docs/qa/2026-11-25-google-calendar-mcp-spike.md`) | Google sensitive-scope verification (Ticket 245) held until the pre-beta marketing site overhaul (`P-048` / Ticket 246) ships (submit before Feb 1, 2027); Mac `0.1.17` publication | TICKETS, Tickets 187 & 245; `docs/qa/2026-11-25-google-calendar-mcp-spike.md` |
| Launch narrative (D30, D41; 327, 328 done; 415, 246 in review) | NARRATIVE revised Dec 17 (D41); site rewrite PR #556 in review, claims checked against production Dec 19 | Merge #546 then #556 and deploy. **Then Ticket 245:** re-record the demo video and submit `cadence-calendar-agent-prod` before Feb 1, 2027 | NARRATIVE; D41; P-048, P-108; Tickets 245, 246 |
| Tickets 245–246: messaging track | Filed October 27; not development tickets | 245: Google verification submission (`cadence-calendar-agent-prod`, `P-090` Privacy live, dry-run video verified Nov 25; **held until pre-beta marketing site overhaul (`P-048` / Ticket 246) ships — re-record & submit before Feb 1, 2027**). 246: pre-launch messaging pass | TICKETS, Tickets 245–246; P-048, P-090; `docs/qa/2026-11-25-google-calendar-mcp-spike.md` |
| Ticket 212: home and travel in onboarding | Live on web since October 24 | Authenticated browser QA of the setup row against a real routing report; installed desktop QA | TICKETS, Ticket 212 |
| Ticket 216: completion place labels | Live on web since October 24 | iPhone Safari re-prompt check; installed signed-desktop CoreLocation acceptance; `P-001` | TICKETS, Ticket 216 |
| Ticket 217: learned travel habits | Live on web since October 24 | Production QA; installed desktop acceptance; `P-002` | TICKETS, Ticket 217 |
| Ticket 218: weather travel margin | Code live; weather off | Operator clearance (`CADENCE_WEATHER_PROVIDER_CLEARANCE`); paid plan; deployed-web and installed acceptance; `P-003` | TICKETS, Ticket 218 |
| Ticket 219: travel facts in Daily Brief input | Stages 1 and 2 live on web | Google's reply to support case 76805292 and the day-level-facts decision; `P-004`, `P-012`; installed desktop acceptance | TICKETS, Ticket 219 |
| Ticket 184: owner-reviewed briefing candidate | Candidate 3 (`daily_brief@1.2`) is not promoted as-is (Nov 16, 2026 decision); production stays on `cadence-default`; promotion/rollback rules govern Tickets 289–290 | Owner reviews Dec 25 comparison results for Tickets 289–290; any revised candidate needs newly reserved holdout cases | TICKETS, Ticket 184; `docs/qa/daily-brief-prompt-consolidation.md` |
| Ticket 188: duration estimates from descriptions | Implementation started; recovered for owner review October 22 | Landing decision: unclear — see source | TICKETS, Ticket 188; STATUS, "Tickets 187, 184 candidate 2 and 188 recovered for review — October 22, 2026" |
| Ticket 130: account synchronization | TICKETS says in progress (2026-09-08) | The owner decides its state | TICKETS, Ticket 130; STATUS, "Ticket ledger reconciled with production — October 27, 2026" |
| Account sync timezone rule | PR #159 merged October 28; hosted push authorized | Not verified: a timezone change synced from an installed Mac after the push; authenticated hosted sync against the new rule | STATUS, "Account sync timezone rule for archived Behaviors — October 27, 2026" |
| Ticket 232: MCP production acceptance | Live acceptance complete October 31 | Trust Preview → Production run: unclear — see source | STATUS, "Ticket 232 live acceptance complete — October 31, 2026" |
| Trust evidence binding (launch gate) | Marketing-ID refresh paused before public launch; the Trust page reads Stale; the nightly collection still runs | Before launch: automate the refresh after each production deploy, run it once, collect Production evidence and confirm Passed. No agent refreshes or asks before then | DECISIONS, 2026-11-11, "No Trust marketing-ID refresh before launch"; `docs/OPERATIONS.md`, "Public-product operations" |
| MCP acceptance tooling, Tickets 247–258 | Complete except conditional Ticket 253 (on hold); TICKETS reconciled November 11, 2026 | None: the consent 500 before hydration is fixed (Ticket 379, November 26) | STATUS, "Automated MCP client acceptance: Tickets 247–258 — October 31, 2026"; TICKETS, Ticket 253 |
| Connector Tickets 236, 240–242 (Hevy, iCloud, Outlook) | Hevy, Outlook (personal account) and iCloud (owner's Apple Account) passed on production web and installed Mac 0.1.10 (November 11–12); cross-tenant Outlook checks skipped by owner decision | Not verified on production: an iCloud event on Timeline (no events in the selected calendars), the Outlook `cadence://` completion, sign-out and account-switch cache cleanup, Hevy key entry on the Mac. Owner revokes the "Cadence QA" app-specific password when testing ends. 241 step 7 copy is live and awaits the owner's review | TICKETS, Tickets 236, 240, 241, 242; STATUS, "iCloud production acceptance — November 12, 2026" |
| Tickets 243–244: travel backlog | Filed October 22; backlog | None scheduled | TICKETS, Tickets 243–244 |
| Daily Brief release acceptance (grouped): Tickets 147, 148, 155, 161, 168, 169, 172, 173, 174, 182, 183 | In progress or implemented in source; reconciled Dec 25, 2026 (Ticket 185 settled Nov 16, 2026 in Phase 1A storage) | Ticket 174 carries hosted, deployed-web and installed-desktop gates; 182–183 owner-run live checks | TICKETS, Ticket 174 and each listed ticket |
| Google Calendar Timeline (grouped): Tickets 133–137, 141, 150 | In progress; reconciled October 27: still open | Post-approval web and native consent smoke checks; 137 provider-failure, Workspace and installed fixture cases; 150 live custom-name check | TICKETS, Tickets 137, 141, 150 |
| Earlier travel tickets (grouped): 160, 162–164, 166, 167, 170, 171 | Implemented in source or discovery complete | Release gates sit in Tickets 165 and 174; owner re-acceptance for 166–167 | TICKETS, each listed ticket |
| Desktop release follow-ups (grouped): Tickets 142, 143 | Complete in source; web deployed September 18 | Installed-native release acceptance | TICKETS, Tickets 142–143 |
| Operations (grouped): Tickets 091, 104, 105, 128 | 091 and 105 in progress; 104 and 128 blocked; reconciled October 27 | 104: operator diagnostics or an authorized route test; 105: verify deployed browser-push delivery after the reviewed web-push 4.0.0 upgrade; 128: a revised candidate needs a new measured gate | TICKETS, Tickets 091, 104, 105, 128 |

## Recent entries

## Ticket 445: Simplified Behavior Connectors — December 29, 2026

Complete. Refactored Behavior Connectors into registry-driven collapsible rows with a
source-keyed coordinator on web and linked Macs. All focused tests, builds and checks passed.

## Ticket 444: Behavior connectors — December 29, 2026

Complete. Web and linked Macs group Hevy under Connectors in Behavior settings and creation.
All 45 focused tests and `npm run verify` passed.

## Ticket 443: Advisor validation and retries — December 28, 2026

Complete in source. Rechecked the effective weekday set and schedule, preserved
retries after failed validation and supplied manual history in the one-tap database
fixtures. Both service suites passed all 54 tests.

## Ticket 442: Advisor schedule evidence — December 28, 2026

Implemented D47. Shared schedule evidence now limits changes to supported weekdays.
Retired same-date and finish-based advice, rechecked pending questions and added
regression cases. Web and Mac share the rules. No hosted data changes.

## Ticket 441: Behavior locations and travel — December 28, 2026

Complete in source. Keep trips to Home Behaviors when away and label them as heading
home. Expanded Timeline rows open the Where field on web and Mac. All 227 focused tests passed.

## Ticket 440: Travel refresh reliability — December 27, 2026

Complete in source. Web and Mac share the refresh and permission fixes in lib/ui/travel.ts.
The hosted route distinguishes manual requests and exact arrival targets.
Regression coverage in travel-refresh-day and travel-lifecycle. `npm run verify` passed, including web and Mac frontend builds. The six focused suites passed all 293 tests with simulated providers.

## Ticket 439: Advisor schedule pairings — December 27, 2026

Complete in source. The schedule pairing resolver now requires four accepted Brief
pairings at the proposed local time in 28 days (D46). The proposal service rechecks
pending questions before display and application. The advisor labels the current
time, explains the pairing and spells out assumptions. No account edits or migration.
`npm run verify` passed lint, typecheck and web and desktop builds. After removing
an iOS plan edit, `npm run changes:check` passed. Five-second test timeouts cleared
on `npm run test -- --testTimeout=30000 --maxWorkers=5` (9,655 passed, 157 skipped).

## Ticket 438: Overnight travel stops — December 27, 2026

Complete in source. Reproduced the invalid travel commitment for an evening range
ending at midnight. Shared departure-stops now uses plannedRangeEnd. The same
read-only replay passed with simulated providers. `npm run verify` passed, including web and desktop builds.

## Ticket 365: Alongside acceptance on Production web, Mac 0.1.21 and MCP — December 25, 2026

Every check that ran passes, after one fix. Defect D2 (allowed same-place overlaps showed "Possible overlap" with Travel estimates on) is fixed in PR #589 and confirmed on Production web; Macs keep it until the next release.
MCP Tier 0 passes 122/122 (1 skipped) and the new Tier 1 `alongside` scenario passes in Claude Code and the Inspector. The production flag was already on and was not changed.
Not run: a move into a trip on hosted web (Maps spend cap) and the two paid API clients (API spend cap). Verified with `npm run verify`. Record: `docs/qa/2026-12-25-alongside-release-acceptance.md`.

## Tickets 289–290 comparison, Ticket 291 production run, and Tickets 184–185 ledger reconciliation — December 25, 2026

- **Tickets 289–290 (Daily Brief comparison):** Ran P1–P3 and E1 on reserved cases `H1–H10` and 7-day sequence `S1` (`openai/gpt-5.6-luna`, 94 calls, US$0.0430 total under the US$2.00 cap; no extra M1 models). `layered` passed 57/57 (`low` 37/37, `medium` 20/20); `consolidated` failed 8/37 (21.6%) with `validation_unknown_ref` and leaked `option_1` on P3 `H4`. Production stays pinned on `cadence-default` (`layered`, `low`); recorded in `docs/qa/daily-brief-prompt-consolidation.md` for owner promotion/rejection call under Ticket 184.
- **Ticket 291 (Production MCP skill-rule acceptance):** Complete. All three scenarios (`skill-check-in-unconfirmed`, `skill-routine-unconfirmed`, `skill-routine-confirmed`) passed in production on test account A for `anthropic-api` (`claude-opus-5-5`) and `openai-api` (`gpt-6-luna`), ~US$1.36 of the US$2.00 cap, 0 active grants remaining, test Behaviors archived (`docs/qa/mcp-server.md`).
- **Tickets 184 & 185 ledger cleanup:** Updated `STATUS.md` so Ticket 185 is no longer listed as awaiting product decisions (settled Nov 16, 2026 in Phase 1A storage) and Ticket 184 reflects the Nov 16 decision not to promote candidate 3 as-is. Verified with `npm run verify`.

## Ticket 387 complete: Align coach session_length with Timeline tracked length (D45) — December 25, 2026

Recorded owner decisions in `docs/DECISIONS.md` (D45): leave tracked-vs-intended length comparisons to coach tips (no Daily Brief model input change), stay silent when a Behavior takes less time than intended, and align `session_length` with LEN-01–LEN-04 (Completed Occurrences before today, floor of 3, median of the 10 most recent completions via `recentMedianSeconds`, keeping TIP-03's 0.8/1.2 ratios). Updated `packages/core/src/resolvers/coach-signals-v2.resolver.ts`, `lib/services/coach-signals-job.service.ts` (56-day session read window), `docs/RULES_REGISTER.md` (TIP-01, TIP-02, SIG-06), `tests/coach-signals-v2.resolver.test.ts`, and `tests/coach-signals-job.service.test.ts`. Verified with `npm run verify`.

## Tickets 378 and 380: first host pass of the four MCP views — December 25, 2026

The day, Needs decision, Behavior preview and adherence views work in Claude web and ChatGPT web on a local stack behind a tunnel.
Five listing captures from Claude web exist outside the repository. Nothing was submitted, and production was not touched.
Claude allows inline `data:` fonts and ChatGPT blocks them, which is the check D44 waited for.
Phones, desktop apps, Gemini, VS Code and the Preview run remain. Record: `docs/qa/2026-12-25-mcp-apps-host-run.md`.

## Ticket 430 complete in source: Atomic full-sync local finish — December 23, 2026

Mac full sync now commits local writes, baseline metadata and matching journal cleanup together.
The shared runtime preserves pending work on storage failures and surfaces conflicting edits after a crash.
The changes live in `crates/cadence-local-store/src/account.rs` and `packages/local-runtime/src/account-sync.ts`.
`npm run core:check`, `npm run desktop:native:test`, `npm run desktop:contract:test` and `npm run verify` passed.
The contract suite skipped the optional private database test.

## Ticket 433 complete in source: Hardening bundle for occurrence command ledger, user read cache, and desktop updater — December 23, 2026

Stored `{ operation, requestFingerprint, promise }` in `packages/core/src/services/occurrence.service.ts` `inFlight` to reject mismatched concurrent `commandId` reuse immediately with `command_reused`, guarded `cache.delete`/`pruneCache`/write in `lib/cache/user-read-cache.ts` with `cache.get(key) === slot`, and guarded `snoozeTimer` scheduling in `apps/desktop/src/desktop-updater.ts` against stopped state. Verified with `npm run core:check` and `npm run verify`.

## Ticket 432 complete in source: Harden desktop calendar and connector refresh coordination — December 23, 2026

Cleared `running` on `clear()`, identity-checked `.finally()`, guarded `read()`, upgraded overlapping `manual`/`open` cache-read refreshes in place without competing native `begin` calls, added post-`begin` epoch checks, and fenced stale validation cache clears across `apps/desktop/src/calendar/coordinator.ts`, `connector-coordinator.ts`, and `cache.ts`. Verified with `npm run verify`.

## Ticket 431 complete in source: Harden SyncCoordinator lifecycle and sync-loop empty-review fallback — December 23, 2026

Added `sessionGeneration` fencing on `stop()`, preserved underlying-operation serialization across `stop()`, drained waiters on stop/suppressed follow-ups, guarded `answer()` re-entrancy and post-round review revalidation in `packages/local-runtime/src/sync-coordinator.ts`, wired manual Disconnect and sync-request cleanup in `apps/desktop/src/product.tsx`, and replaced `runAccountSyncRound`'s empty-review fallback with a retryable failure in `packages/local-runtime/src/sync-loop.ts`. Verified with `npm run core:check` and `npm run verify`.

## Ticket 429 complete in source: Fence reminder worker completions on status and claim token — December 23, 2026

Fenced `markReminderDeliverySent`, `markReminderDeliveryFailed`, and `cancelPendingReminderDeliveryById` on `status = 'pending'` and the claimed `processing_started_at` token across email and browser push workers (`lib/db/reminderDeliveries.repo.ts`, `lib/services/reminder.service.ts`), aligned unclaimed-only reactivation in `packages/core/src/resolvers/reminder.resolver.ts` and `reactivateCancelledReminderDeliveriesById`, and updated `docs/DATA_MODEL.md`. Verified with `npm run verify`.

## Ticket 428 complete in source: Full-sync per-attempt idempotency key and receipt recovery — December 23, 2026

Minted per-attempt 64-hex full-sync idempotency keys via `CryptoPort.randomId()` inside `applyHostedAccountSync` (persisted in the sync journal and staged day-note checkpoints, passed to completion/first-link, and cleared immediately on definite hosted refusals) across `packages/local-runtime/src/account-sync.ts`, `sync-journal.ts`, `first-link.ts`, and `account-sync-delta.ts`, with no SQL migration and updated `docs/DESKTOP_DATA_MODEL.md`. Verified with `npm run core:check` and `npm run verify`.

## Ticket 426 complete: Harden auth-failure rate-limit IPs and Web Push endpoints — December 22, 2026

Stopped trusting spoofable `CF-Connecting-IP` by default in `getClientIp()`, bounded `InMemoryRateLimiter.buckets`, and enforced a browser push host allowlist at registration and dispatch. Verified with `npm run verify -- --fast`.

## Ticket 423 complete: PR #473 non-migration fixes — December 21, 2026

Ported 5 fixes (PR #563): Chat cache/confirm, Hevy backfill/inactivity, Brief recovery. PR #564 holds migrations. `verify --fast` ok.

## Ticket 389 in progress (complete in source): Day view polish — December 21, 2026

Added `day-view.note-saved` inline after Save note, `Edit note` label on rows with a saved note, and a 15s `callServerTool` timeout + read-only fallback (`packages/mcp-views`, `day-view-html.ts`, `McpViewBench.tsx`, `tests/mcp-day-view.dom.test.ts`). Verified with `npm run verify`. Remaining: confirm on Claude web, VS Code Copilot, and one phone host.

## Ticket 422 complete: Dependabot guardrails, cooldown, and non-major auto-merge — December 21, 2026

- Updated `.github/dependabot.yml` with a 7-day cooldown and `ignore` guardrails (`@types/node >= 25.0.0`, `typescript` major, `supabase` major).
- Added `.github/workflows/dependabot-auto-merge.yml` to enable squash auto-merge on minor and patch Dependabot PRs (branch protection still enforces `verify`).
- Closed failing major Dependabot PRs #497 (`@types/node` 26), #499 (`typescript` 7), and #500 (`supabase` 3).
- Verification: `npm run verify -- --fast` passed.

## Ticket 421 complete: Inline "Saved" note status placement and Readable Ash italic styling — December 20, 2026

Updated `components/notes/NoteEditor.tsx` (`NOTE_ACTION_FOOTER_CLASS`, `NOTE_SAVED_STATUS_CLASS`, `NoteSavedIndicator`) so `Saved`/`Saving...` renders inline beside `Done` in Readable Ash italic across Occurrence, Day, Period, and archive notes on web and Mac. Verified with `npm run verify`.

## Ticket 417 complete in source: Mac Google Calendar "Add Google" parity (D42) — December 19, 2026

Implemented web parity for linked Apple-only and email-only accounts on Mac (`apps/desktop/src/account/auth.ts`, `google-calendar.ts`, `GoogleCalendarPanel.tsx`, `DailyBriefSettingsPanel.tsx`, `docs/DESKTOP_BUILD.md`), keeping `0.1.21` Macs safe via `googleSignIn: "add_on_web"`, enforcing `AUTH-01` (15-min freshness) and PKCE `linkIdentity`. Verified with `npm run verify`; ships after `0.1.21`.

## Ticket 420 in progress: pull to refresh moves the page — December 19, 2026

Owner request. The Timeline follows the finger and opens a gap with the galloping horse while it reloads, on the web and the Mac (`components/timeline/TimelineReloadLine.tsx`). Remaining: merge, a check on a real phone and an installed Mac build.

## Ticket 419 in progress: phone top bar with the agent in the centre — December 19, 2026

Owner request. Under 1024px the web and the Mac's narrow window share `components/layout/MobileTopBar.tsx`: menu on the left, 72px advisor avatar in the centre on the wave line, no logo. Remaining: merge, and a check on an installed Mac build.
