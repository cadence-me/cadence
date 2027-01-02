# Cadence iOS & Mac App Store Blueprint

Covers the iPhone app, the Apple Watch app and the Mac App Store listing.

- **Status:** Running blueprint. Not authorized for implementation. No iOS code, real
  ticket or ticket number exists. `docs/PRODUCT_SPEC.md` lists the native mobile app under
  "Out of scope"; it and Mac App Store work stay out of scope until the owner activates
  the track.
- **Synced through:** `5229e4e0` (`origin/main`, December 31, 2026).
- **Refresh schedule:** Every other day via `.claude/skills/ios-plan-sync/SKILL.md`
  (Claude Opus 5.5 High).

This blueprint follows web development so that when the web app is ready and the owner
says "go", iPhone implementation starts with almost no stop-and-decide friction. Routine
refreshes edit only `docs/IOS_PLAN.md` and `docs/ios-plan/*.md`, never block web tickets
or deploys, and use plan-local `IOS-` step IDs (not real ticket numbers).

---

## 1. Blueprint Modules

| Module | What it covers |
|---|---|
| [01-port-map.md](ios-plan/01-port-map.md) | 1:1 mobile-web screen and flow port map (all 4 tabs, Onboarding/Login, every web feature through Dec 31, 2026), SwiftUI idioms, iPhone width sizing, standing port rules and co-development transition |
| [02-iphone-native.md](ios-plan/02-iphone-native.md) | Pre-packaged v1.0 iPhone-only features: active-timer & default-on upcoming Live Activities (with Completed/Not Completed + Routine card), full Siri/Shortcuts/Spotlight, Widgets & Controls (Mac sharing off), Notifications & When-In-Use Location, plus the Future iPhone-Specific Roadmap |
| [03-apple-watch.md](ios-plan/03-apple-watch.md) | What Watch gets automatically in v1.0 (mirrored notifications, Live Activities, iPhone Controls) and the v1.1 dedicated Watch app (Today, Needs decision, offline Completed/Not Completed, Timer, **voice-dictated quick Notes**, Complications, Smart Stack) |
| [04-accounts-sync-offline.md](ios-plan/04-accounts-sync-offline.md) | Sign-in required on first launch + full offline non-AI tracking once signed in, Apple/Google/Email sign-in, shared TS core + Rust SQLite store, CloudKit/SwiftData evaluation gate, incremental sync-path architecture, command contract, in-app deletion and performance budgets |
| [05-mac-app-store.md](ios-plan/05-mac-app-store.md) | Dual Mac distribution (Mac App Store as primary website install + notarized direct DMG on GitHub), single-codebase sandboxed MAS build variant, updater removal, and App Store compliance |
| [06-app-store-readiness.md](ios-plan/06-app-store-readiness.md) | Non-code pre-launch checklist: Developer Organization upgrade (Identity Scaffolding LLC / D-U-N-S), App Store title + subtitle & trademark clearance, 18+ age rating & state age signals, US-first v1.0 launch, unified AI consent ("not medical advice"), Privacy Label & Manifests, audio provenance, reviewer sign-in, test hardware |
| [07-build-phases.md](ios-plan/07-build-phases.md) | Redrawn build phases and ready-to-mint `IOS-` ticket blueprint (accounts + Live Activities + Siri in v1.0; Watch in v1.1; parallel MAS track), verification strategy, 23 required acceptance scenarios, preserved Claims Ledger, Expert Pass checklist, Review Log and activation steps |

---

## 2. Owner's Guiding Principles & Locked Product Decisions

Recorded November 18 and November 25, 2026 (`docs/DECISIONS.md`):

1. **Owner-triggered start:** iOS work starts when the web app is ready, on the owner's
   instruction. No fixed feature checklist gates activation.
2. **Full web parity, 1:1 flows:** Every web addition reaches iPhone. Screens, navigation
   (Timeline, Chat, Behaviors, Settings; D43 moved Export & Import into Settings on
   December 19, 2026) and flows mirror mobile web 1:1 in native SwiftUI idioms, sized
   cleanly across compact, standard and Pro Max iPhones.
3. **Accounts required + full offline tracking (v1.0):** Sign-in is required on first
   launch (no anonymous pre-sign-in mode), and once signed in all non-AI tracking features
   work fully offline and sync automatically on reconnect (like a linked Mac).
4. **Rich iPhone-native surfaces in v1.0:** Actionable notifications, Home/Lock Screen
   Widgets & Controls (with iPhone widgets disabled on Mac desktops), active-timer AND
   default-on upcoming/due Behavior Live Activities (Completed/Not Completed buttons,
   global + per-Behavior clutter controls, Routine single-card + expand), full Siri,
   Shortcuts & Spotlight (including Daily Brief summary), and When-In-Use location only.
5. **Apple Watch as a distinct v1.1 fast-follow:** v1.0 gives Watch users mirrored
   notifications, Live Activities in the Smart Stack and iPhone Controls for free; v1.1
   ships the dedicated Watch app (Today, Needs decision, offline marks, Timer,
   Complications, Smart Stack and voice-dictated quick Notes).
6. **Future iPhone-specific roadmap (post-v1):** Lightweight context-collection prompts in
   Live Activities, deeper Siri + Cadence Agent / Apple Intelligence analysis, and
   optional always-on location / geofencing.
7. **Mac App Store alongside direct download (separate listings, shared Mac ID):** Keep
   both the Mac App Store (primary easy install on the website) and the notarized direct
   DMG (GitHub/power users), sharing **one Mac bundle ID** (`app.cadence.desktop`) so
   macOS treats them as the same app. Keep **separate App Store listings** for
   iPhone/Watch (`app.cadence.ios`) and Mac (`app.cadence.desktop`)—not Universal
   Purchase—so ratings and reviews stay scoped per platform.
8. **Store & compliance posture:** Organization Developer account (Identity Scaffolding
   LLC via D-U-N-S, unless Apple allows a non-legal org named "Cadence"); distinctive App
   Store title + subtitle after trademark check ("Cadence" under Home Screen icon); 18+
   age rating override + state age signals; US-first v1.0 launch (China mainland
   excluded; EU/global after legal/GDPR pass); unified AI approval covering all Behaviors
   including Medical/Measurements with a "not medical advice" disclaimer.
9. **Platform-fit architecture:** Technical choices (shared TS core, Rust SQLite vs.
   CloudKit/SwiftData evaluation, incremental sync path, OS minimums, background refresh,
   CI) stay engineering-owned and adapt to Apple's platform constraints.
10. **Downstream until activation:** Never slows down or blocks web work. At activation,
    the workflow shifts to real-time co-development with web remaining primary.

---

## 3. Standing Web-to-iPhone Port Rules

These rules keep every-other-day refreshes automatic and low-noise:

- **Auto-port without asking:** Routine web additions—new Behavior fields, Timeline row
  details or actions, Settings options, shared `@cadence/core` resolvers, Advisor/Chat
  capabilities, hosted connector reads, or Mac sync contract / SQLite schema bumps—are
  folded directly into the relevant `docs/ios-plan/*.md` files using mobile-web 1:1
  parity.
- **Log an Open Question only when:** a merged web change creates a genuine product choice
  on an **iOS-only surface** (Live Activities, Widgets, Controls, Siri/Shortcuts/Spotlight,
  Apple Watch, Notifications, Location permissions) or affects **App Store / Mac App Store
  compliance** (privacy label, age rating, AI consent, auth, sandbox).

---

## 4. Open Questions Inbox

**Current open product questions: 0.**

### Resolved

- **Q3. Periods on Siri, Shortcuts and Spotlight (resolved 2026-12-19, D42):** Option 1 —
  v1.0 adds two Siri/Shortcuts intents (*"Start a period in Cadence"* and *"End {label}
  today in Cadence"*), no remove intent (matching MCP), and Spotlight never indexes Period
  labels (`ios-plan/02-iphone-native.md`, Sections 2.2–2.3).
- **Q4. In-app account deletion on iPhone: confirmation and Apple notices (resolved 2026-12-19, D42):**
  Both web and iPhone/API require typing `DELETE` and a sign-in within the last 15 minutes
  (`AUTH-01`); Sequenzy subscriber cleanup runs best-effort after Auth deletion; Apple
  `consent-revoked` and `account-delete` server notifications forget the kept refresh token
  only (`ios-plan/04-accounts-sync-offline.md`, Section 4).
- All 19 prior open decisions from the October/November 18 plan—plus the two Mac/iOS App
  Store identifier questions (Q1: separate iPhone/Watch `app.cadence.ios` and Mac
  `app.cadence.desktop` listings; Q2: one shared `app.cadence.desktop` bundle ID across
  both Mac channels)—were resolved on November 25, 2026 (`docs/DECISIONS.md`) or assigned
  to engineering evaluation at activation (`IOS-189`).

Non-code owner action items that can be started anytime before activation (not blocking
planning) are tracked in [06-app-store-readiness.md](ios-plan/06-app-store-readiness.md):
D-U-N-S / Organization upgrade, App Store subtitle & trademark check, audio asset rights,
and test hardware.

*(Future `ios-plan-sync` runs append new product questions here only when triggered by
Section 3.)*

---

## 5. Parity Snapshot

Source: `interaction-registry.json`, schema 1.5.0, updated `2026-12-31`. Total
interaction intents: **246** (recounted 2027-01-01). Mobile status: **201 deferred**,
**45 not applicable**, **0 implemented**. D44's MCP Apps views added eight deferred
intents (`INT-DAYVIEW-005` to `-012`, Tickets 434–437) on three new surfaces and the Day
view. Since then only wording moved: four alongside `web` reasons (Ticket 365) and Ticket
441's **Change Where** trigger on `INT-TRAVEL-011` (web and Mac implemented, mobile
deferred) and Tickets 444–445's Connectors → Hevy row triggers, and Ticket 446's re-tap guard on the Timeline row disclosure; no status or count moved. Since Ticket 392 the registry has no prose companion;
`interaction-registry.json` and `npm run interactions:check` are the whole record. The 12
`mcp_*` view intents are rendered by AI client mobile apps, not by the Cadence iPhone app
(`ios-plan/01-port-map.md`, Section 11).

| Surface | Deferred (iOS target) | Not applicable |
|---|---|---|
| Timeline | 49 | 11 |
| Behaviors | 49 | 1 |
| Settings | 56 | 27 |
| Marketing | 11 | 2 |
| App shell | 9 | 1 |
| Chat | 5 | 0 |
| MCP day view | 8 | 0 |
| MCP Behavior preview view | 2 | 0 |
| MCP Needs decision view | 1 | 0 |
| MCP adherence view | 1 | 0 |
| Login | 4 | 0 |
| Public legal | 3 | 0 |
| Onboarding | 2 | 0 |
| Development login | 1 | 0 |
| OAuth consent | 0 | 3 |
| **Total** | **201** | **45** |

---

## 6. Prerequisite Tracker

Web work is never asked to close an iOS prerequisite; refreshes record progress when web
or Mac work closes one naturally.

| Prerequisite | State (2027-01-01) | Evidence |
|---|---|---|
| Xcode 27 | Done (not rechecked Jan 1) | `xcodebuild -version`: 27.2 on owner's Mac (checked Nov 18; simulator runtimes not rechecked). The 0.1.21 build host used Xcode 27.3 (Dec 19 release packet) |
| CI exists for a later iOS job | Done | `.github/workflows/ci.yml` + 5 workflows (Ticket 422 added `dependabot-auto-merge.yml`, Dec 21); merge queue required on `main` since Nov 29 (Ticket 350); since Ticket 392 (Dec 4) `npm run verify` runs every check and `changes:check` keeps blueprint edits in their own pull request; `codegen:check` is its first step since Ticket 397 (Dec 10). `desktop-native.yml` also runs on `crates/**` since Ticket 407. Six workflows unchanged (rechecked Jan 1); merge queue setting not rechecked |
| Sign in with Apple on web | Done | D31; live Nov 13, 2026 |
| Sign in with Apple on Mac | Done (published) | Shipped in Cadence for Mac 0.1.11 (Nov 14); last recorded release 0.1.21 (Dec 19); `tauri.conf.json` 0.1.22 since PR #579 (Dec 24, publication not recorded on `main`; rechecked Jan 1); Ticket 337 Apple-linking check not rechecked |
| Native Sign in with Apple (iOS) | Open | Planned for v1.0 (`IOS-203`) |
| Apple token revocation and deletion API | Built; owner steps left | Ticket 404 (Dec 10): `POST /api/account/delete` (bearer, typed `DELETE`, sign-in within 15 minutes) revokes the kept token or a fresh native authorization code, then removes the Sequenzy subscriber best-effort (D42, Ticket 416); web Settings also types `DELETE` since Ticket 416. The notification migration `20261210174800` and its `service_role` grants were pushed Dec 19. `L-025` open: native client secret and notification URL await the owner; `POST /api/auth/apple-notifications` stays off until configured |
| Public AI disclosure | Appears done | `apps/marketing/src/data/routes.ts` names OpenAI (rechecked Jan 1); Privacy names the Calendar MCP grant and Model Armor (`P-090`, live); the Ticket 246 site rewrite merged Dec 21 (#556); day notes and Periods in AI input still to disclose (`P-095`, `P-096` logged) |
| Command contract (`expectedStatus` / `expectedNote` / `commandId`) | Done | Tickets 408 and 414 (Dec 13): every Occurrence write takes `commandId` and the caller's expectations in core, on the web and in the local runtime; the store ledger (SQLite schema 34) replays outcomes after a restart. D42 item 10 confirms no hosted ledger for the web. Ticket 433 (Dec 23) refuses a concurrent reuse of one `commandId` at once. Left for iOS: two host-side rules (`IOS-190c`) |
| Code-point comparisons in core | Done | Ticket 401 (Dec 10) replaced all 122 calls on 112 lines with `packages/core/src/text-order.ts`; `core:check` rejects host-locale calls. **0** host-locale calls outside `text-order.ts` in core or `packages/local-runtime` (rechecked Jan 1). One explicit-locale call is new: `localeCompare(…, "en-US")` in `adherence-review.resolver.ts:36` (Ticket 436, server-side MCP adherence sort) |
| Locale-aware time display | Done in core | `formatClockTimeLabel(value, formatClockTime?)` at `packages/core/src/services/schedule.ts:34` takes a host `ClockTimeFormatter` (Ticket 401; rechecked Jan 1). The iPhone passes one that honors 12/24-hour |
| `history_branch` as reviewable conflict | Done | Ticket 405 (Dec 10): divergent marks open the Occurrence review (B10). `account-sync.resolver.ts:2151` throws only when a branch has no Occurrence id (rechecked Jan 1) |
| Temporal polyfill on native BigInt | Done on web and Mac | Ticket 401: `jsbi` aliased to `packages/core/src/temporal-native-bigint.ts` in `next.config.ts`, `apps/desktop/vite.config.ts` and `vitest.config.ts` (rechecked Jan 1). The iOS engine bundle needs the same alias (`IOS-189a`) |
| Shared store crate and C FFI | Done for the Mac; iOS packaging left | Ticket 407 (Dec 13): `crates/cadence-local-store` and `crates/cadence-local-store-ffi`, no Tauri and no subprocess, `rust-toolchain.toml` at Rust 1.100.1 (rechecked Jan 1). Ticket 430 (Dec 23) adds the atomic full-sync finish command over the C ABI (`finishAccountSync`). SQLite schema 35, sync contract 15; migrations stay in `apps/desktop/src-tauri/migrations/` until iOS needs a move (D42 item 10). No XCFramework or iOS cross-compile yet (`IOS-190d`) |
| `packages/local-runtime` | Done | Ticket 408 (Dec 13): `SyncCoordinator`, sync round, first link and Occurrence stores outside React, behind ports. Durable sync journal since Ticket 414; per-attempt full-sync keys (Ticket 428) and lifecycle fencing (Ticket 431) since Dec 23 |
| Delta sync | Done, live | Ticket 410 (D40, contract 15), Parts A–E complete; Part D's gate converged 500 of 500 seeds. Live since Dec 19: the owner pushed the six hosted migrations (contract 15, floor 14) and released Cadence for Mac 0.1.21, which ran a live delta round and digest audit. One-day round 1.7 s without JIT after Part E (1.6 s on `year-2x-behaviors`), first link 47.4 s (Dec 13), not iPhone numbers. D42 accepts rare full rounds on iPhone for v1.0 (`ios-plan/04-accounts-sync-offline.md`, Section 11.3) |
| Associated domains file (AASA) | Built, off | Ticket 409: `app/.well-known/apple-app-site-association/route.ts` answers 404 until `APPLE_IOS_TEAM_ID` and `APPLE_IOS_BUNDLE_ID` are set (file present, rechecked Jan 1). D42 confirms `/login/confirm` opens in the app at activation |
| APNs Live Activity sender | Partly, off | Ticket 409: sender contract and token validator; D42 keeps `APPLE_APNS_ENVIRONMENT` explicitly required. Left: HTTP/2 transport, registration route and table, push job, owner's APNs key (`IOS-190f`) |
| Swift design-token generator | Done | Ticket 409: `scripts/generate-ios-tokens.mjs`; its output is not yet compiled with Swift |
| `.gitignore` Xcode & signing patterns | Done | Ticket 409: all eight patterns present (rechecked Jan 1) |
| Desktop signing files out of repo | Open (not rechecked Jan 1) | Two files were in `apps/desktop/signing/` in the owner's Mac checkout on Dec 1; the syncs since Dec 3 ran on another machine |
| Completion-chime provenance | Open (not rechecked Jan 1) | No record on `main`; two Xbox sound files were in `public/sounds/` in the owner's Mac checkout on Dec 1; the syncs since Dec 3 ran on another machine |
| Calendar identity decoupling | Done on web; Mac in source | Ticket 404 audit (`tests/calendar-identity-audit.test.ts`): an Apple or email account connects on the web because Connect adds Google first (Ticket 335, D31.5). Ticket 417 (D42 item 4, Dec 19) lets the Mac add Google from Calendar settings too; in source since 0.1.21 (source now 0.1.22). `same_account_required` stays at `lib/services/google-calendar-oauth.ts:60` and `:122` (rechecked Jan 1) |
| Organization membership & D-U-N-S | Unknown | No record on `main`; owner approved upgrade (see `06-app-store-readiness.md`) |
| App Store title/subtitle & trademark | Unknown | Owner approved scoping subtitle + clearance (see `06-app-store-readiness.md`) |
| Test hardware (iPhones & Watches) | Unknown | No record on `main` (see `06-app-store-readiness.md`) |
| App Store Connect API key | Partly (not rechecked Jan 1) | D29.4 created one for notarization; Developer-role reuse for iOS/MAS not checked |
| Age rating (18+) & state age signals | Open | Planned for v1.0 (`IOS-209`) |

---

## 7. Claims to Recheck at Activation

Technical platform claims in [07-build-phases.md](ios-plan/07-build-phases.md) ("Claims
ledger") and [04-accounts-sync-offline.md](ios-plan/04-accounts-sync-offline.md) rest on
Apple documentation and M5 measurements from October 15, 2026. Routine syncs do not
re-read Apple docs. Recheck these at activation:

- Every row of the Claims Ledger in [07-build-phases.md](ios-plan/07-build-phases.md)
  (especially iOS 27 / watchOS 27 APIs, APNs Live Activity push-to-start, and device support).
- App Store Review Guidelines 4.8, 5.1.1(v), 5.1.2(i), Mac App Sandbox rules, and state
  age-assurance laws (Utah, Louisiana, Texas).
- No-JIT performance measurements on real iPhone hardware (iPhone SE 2nd gen / iPhone 11).
- App Store name search and trademark availability for the chosen title + subtitle.

---

## 8. Sync Log

| Date | Synced through | Changes |
|---|---|---|
| 2027-01-01 | `5229e4e0` | Reviewed 3 merged PRs (#606–#608; #605 was the last sync, #606 archived `STATUS.md` only). Ticket 446 (P-116) into module 01 Section 6.2: for 3 seconds after a mark made with a row's own buttons, a tap where they were leaves the row closed (shared `isRetapOnReplacedStatusActions`); title, VoiceOver and keyboard still open it. Ticket 447 (P-117) into module 04 Section 2.1 and module 01 Section 8: the web's Unmark and Clear decision now store `unmark:timeline_row` / `unmark:behavior_review` in `reason_code` (hosted 13-argument status RPC); the iPhone, like the Mac, writes locally with no code and keeps synced codes as data. Schema 35 and contract 15 unchanged. Registry 246 intents (201 deferred), updated 2026-12-31. No new Open Questions. |
| 2026-12-30 | `adbad9bb` | Reviewed 2 merged PRs (#601, #602; #600 was the last sync). Tickets 444 and 445 (P-114, P-115) into module 01 Section 8: Behavior settings and Create behavior group completion links under **Connectors**, one compact collapsible row per connected source (Hevy first) with icon, name and status, auto-opening when it needs attention; choices and saving unchanged. Registry wording only (Connectors → Hevy row triggers). Schema 35 and contract 15 unchanged. Registry 246 intents (201 deferred). No new Open Questions. |
| 2026-12-28 | `eff1fac8` | Reviewed 6 merged PRs (#593–#595, #597–#599; #592 was the last sync). D46, D47 and Tickets 439, 442 and 443 into module 01 Sections 6.9 and 6.10 and module 02 Section 1: coach time proposals now count only surviving manual moves and first valid timer starts per weekday (PROP-01, PROP-09; finishes and taps carry no weight, so off-Timeline marks never move a set time); schedule pairings need four accepted Brief pairings at the same time and three per weekday (PAIR-01); same-day "together" advice retired (SIG-15); cards show "currently scheduled at", weekdays and start date, rechecked on display and answer; new pairing-guess wording. Ticket 441 (P-113) into module 01 Sections 6.2 and 6.5 and `IOS-194a`/`IOS-205`: Where with Change on expanded rows (`INT-TRAVEL-011`), Head home for Home Behaviors. Tickets 438 and 440 into module 01 Section 6.5 and module 02 Section 4.5: midnight-ending ranges, manual refresh flag, budget coordination, device routes cleared on permission loss, signed travel times kept in memory. Schema 35 and contract 15 unchanged. Registry 246 intents (201 deferred). No new Open Questions. |
| 2026-12-26 | `9dba91b9` | Reviewed 6 merged PRs (#586–#591; #585 was the last sync). Ticket 365's defect D2 fix (PRs #589, #591, `docs/UI_SPEC.md`) into module 01 Section 6.9: the same-place rule now also silences the overlap cue between two Cadence items that travel evidence lists, on both rows, when either is alongside (shared core; Mac with its next release). D45 and Ticket 387 into module 01 Sections 6.4 and the Coach lines: the coach `session_length` tip reads the Timeline's 10-completion window (floor 3, ratios 0.8 and 1.2), with no tip for shorter Behaviors and no Daily Brief input change. Ticket 378's first host pass (all four MCP Apps views in Claude web and ChatGPT web) into module 01 Section 11. Ticket 365's web write-latency observation contrasted with the local-first iPhone write in module 04 Section 13. Tickets 289–291 (Daily Brief comparison not promoted, MCP skill-rule run) change no iPhone surface. Schema 35 and contract 15 unchanged. Registry 246 intents (201 deferred). No new Open Questions. |
| 2026-12-24 | `bcc1a5ce` | Reviewed 20 merged PRs (#561, #564, #565, #567–#584). D44 and Tickets 434–437 into module 01 Section 11: four more MCP Apps views (Needs decision, Behavior preview with create and edit, adherence, Day view v2 with day-note edit, Move and Undo, opportunities), host-rendered with no iPhone counterpart; ChatGPT Mobile and Gemini Mobile join the host matrix. Atomic routine move and Undo (PR #564) into the Daily Brief lines. Tickets 428, 430, 431 and 433 into modules 04 and 07: atomic full-sync finish over the C ABI (`finishAccountSync`, the iPhone must opt in), per-attempt full-sync keys, `SyncCoordinator` fencing (`stop()` on sign-out), concurrent `commandId` refusal; schema 35 and contract 15 unchanged. Mac source at 0.1.22 (publication not recorded) and Ticket 424's secondary Download for Mac link into module 05. Registry 246 intents (201 deferred). No new Open Questions. |
| 2026-12-22 | `43754d1b` | Reviewed 19 merged PRs (#485, #544, #546–#559, #562, #563, #566); #552 had already folded D42 (Q3, Q4) into modules 02 and 04. D43 and Ticket 418 into modules 01, 05 and 07: four tabs, with Export data, Import data and Restore data in Settings → Account and data; Markdown summary and prompts retired; four formats. Ticket 419's top bar (72 pt avatar centred on the wave line, no logo) and Ticket 420's horse pull to refresh into module 01 and `IOS-193`/`IOS-206`; Ticket 421's inline italic "Saved". Delta sync live since December 19 (hosted contract 15, floor 14; Mac 0.1.21); Parts D–E done; D42 items 6, 9 and 10 (rare full rounds accepted, 90-day tombstones, 24-hour digest, APNs environment required, migrations stay in desktop) into modules 04, 06 and 07. Ticket 417's Mac "Add Google" into module 04. Apple notification migration pushed. Registry 238 intents (193 deferred). No new Open Questions. |
| 2026-12-14 | `13a6f97f` | Reviewed 15 merged PRs (#527–#543); none changes a screen. Closed prerequisites: shared Rust store crate with a C ABI and no subprocess (Ticket 407, `IOS-190d`, `IOS-MAS-1`), `packages/local-runtime` and the durable sync journal (Tickets 408, 414, `IOS-190e`), command contract with `commandId` replay (`IOS-190c`), `.gitignore` and token generator (Ticket 409). Delta sync (D40, Ticket 410) replaces the sync recommendation in module 04: built, not live, with no-JIT measurements; first sign-in stays slow. Association file and APNs sender built and off (Ticket 409). `statfs` now needs a privacy-manifest reason. Baseline SQLite schema 35, contract 15. Registry 244 intents (199 deferred). No new Open Questions. |
| 2026-12-12 | `ade1bb87` | Reviewed 25 merged PRs (#494–#526). Closed prerequisites: code-point comparisons, Temporal on native BigInt and a host clock-time formatter (Ticket 401, `IOS-190a`); typed Behavior validation (Ticket 398, `IOS-190b`); `history_branch` review and uniqueness rules in the merge (Tickets 405, 412); Calendar identity (Ticket 404 audit). Ticket 404's deletion API, Apple revocation and notification endpoint into the deletion flow, Settings row, Mac 5.1.1(v) and owner portal steps; Mac terminal "account deleted" state (Ticket 406). Sync baseline now SQLite schema 33 and contract 14, generated from one contract source (Ticket 397); D39 and the chaos-simulator store rules (Tickets 395, 402, 403, 405, 412) into module 04. Registry 244 intents (199 deferred), schema 1.5.0. New Open Question Q4 (deletion confirmation and Apple notices). |
| 2026-12-05 | `49e180ce` | Reviewed 4 merged PRs (#487, #488, #489, #491); none changes the product. Ticket 392 (#487) cut `AGENTS.md` to a short file that defers scope to `docs/PRODUCT_SPEC.md` and deleted `docs/INTERACTION_REGISTRY.md`: re-pointed 15 stale citations in modules 01–05 and 07 to `docs/PRODUCT_SPEC.md`, `docs/NOTIFICATION_SPEC.md`, `docs/DESKTOP_RELEASE.md`, D31 and the remaining `AGENTS.md` sections. Activation (`IOS-188`, step 5) now amends `docs/PRODUCT_SPEC.md` scope lines and records native Sign in with Apple against D31, not `AGENTS.md`. #489 already pointed the scope sentence at the product spec. No sync contract or SQLite change (schema 32, contract 13). Registry unchanged at 244 intents (199 deferred); `localeCompare` 110 lines. No new Open Questions. |
| 2026-12-03 | `2ed46141` | Reviewed 1 merged PR (#478). Timeline mark details into the port map, Timeline step, offline list and Watch row: "Done early?" 60+ minutes before the set time, Just now writes a confirmed `done_at`, saved notice. Coach time proposals from completion times (SIG-21, PROP-09) noted as hosted. New native rule: Live Activity, widget, Control, notification, Siri and watch marks leave the tap time unconfirmed. No sync contract or SQLite change. Registry unchanged at 244 intents (199 deferred); `localeCompare` 110. No new Open Questions. |
| 2026-12-01 | `a91f32dd` | Reviewed 42 merged PRs. Parent schedules (Ticket 391) into the Timeline, Behavior editor, Live Activity routine card, Watch Today rows and offline list: named shared times, single-child slot rows, empty parents. Mac Periods (Ticket 374) and parent schedules move the sync baseline to SQLite schema 32 and contract 13. Alongside live in Production since Nov 28: answered-elsewhere notice, Ticket 384 overlap rule, pairing guess note, Ticket 383 guessed Where with labels off. D38 noted as host-rendered MCP views. Mac 0.1.20 facts; repository now `cadence-me/cadence`. Registry unchanged at 244 intents (199 deferred); `localeCompare` 108. No new Open Questions. |
| 2026-11-27 | `19d73443` | Reviewed 31 merged PRs. Periods (D35) into Timeline, Behaviors, Chat, Export and offline (follows Ticket 374's sync shape). D34 intended-duration line and editor field. Alongside row label, mark and Daily Brief questions; D37 guessed-Where note. Google Calendar dual grant (Timeline & Travel, AI via Calendar MCP), Chat travel cards, longitudinal review opt-in. AI consent and privacy label list day notes, Periods and Model Armor. MCP Apps day view marked host-rendered. Mac 0.1.17 facts. Registry 244 intents (199 deferred); `localeCompare` 105. New Open Question Q3 (Periods on Siri and Spotlight). |
| 2026-11-25 | `64b78b80` | **Modular blueprint launch (Owner planning pass, Rounds 1–3).** Replaced single-file October baseline with this hub + 7 focused modules under `docs/ios-plan/`. Folded in all web features merged Nov 18–25 (Advisor Coach/Chat/Avatar/Speech Pill, Routines & Semantic Zoom, Opportunity Basket, Alongside Behaviors D33, Ended/Paused Behaviors, Auto-stop Timer, Note Shortcuts revamp & Auto-save Closure, Geoapify Place Search, Persisted Connector Activity). Redrew v1.0 around accounts + offline tracking + Live Activities (Completed/Not Completed) + full Siri/Shortcuts/Spotlight, v1.1 around Watch (with voice Notes), dual Mac App Store + DMG distribution, US-first 18+ launch, and every-other-day refresh cadence. Recounted registry (232 intents; 187 deferred) and prerequisites (`localeCompare` now 102). |
| 2026-11-18 | `1f80c1c3` | Owner answers recorded: accounts in the first release, CloudKit and SwiftData to be evaluated, every web addition in iOS scope, Mac App Store listing joins the plan, activation on owner's instruction with no feature list. Cursor unchanged. |
| 2026-11-18 | `1f80c1c3` | Restored October 15 proposal from tag `archive/advisor-analysis-wip-2026-10-22` (`985b6862`). Renamed proposed ticket numbers 188–211 to plan-local `IOS-` IDs. Added Part A. Corrected ten stale lines in Part B. |
