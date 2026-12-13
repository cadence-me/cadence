# Pre-iOS foundation program: handoff report (Ticket 411)

Draft of December 14, 2026, written from `origin/main` at `32f327ec` (PR #541). Rows
marked **TBD (Wave 5 gate)** wait for Ticket 410 Part D and the Wave 5 verification
suite, which were still running when this draft was written.

Sources: `docs/TICKETS.md` (Tickets 395–414), `STATUS.md`, `docs/status/archive/2026-12.md`,
`docs/DECISIONS.md` (D39, D40), `docs/plans/2026-12-10-incremental-delta-sync.md` ("design"
below), `docs/qa/2026-12-09-sync-chaos-simulator.md` ("findings" below), `docs/IOS_PLAN.md`
and `docs/ios-plan/`, `git log origin/main` and the merged pull requests. Gate results that
are in no repository file yet were measured by the program's orchestrator and are marked
"orchestrator run".

## 1. What the program set out to do, and what it delivered

**Goal.** Two things, both without UI changes and without crossing an owner gate:

1. Fix 38 of the 39 multi-device sync defects that Ticket 395's chaos simulator found
   (B1–B38, B30 included). B39 is UI-only (`components/behaviors/BehaviorList.tsx`) and
   waits for the owner's UI pass. Target: 500 of 500 simulator seeds converge (findings,
   "What ran": 56 of 500 before).
2. Finish the UI-agnostic iOS prerequisites `IOS-190a` to `IOS-190f`
   (`docs/ios-plan/07-build-phases.md`, section P) as ordinary web, Mac and core work,
   without activating iOS (`IOS-188`).

**Delivered.**

- All 38 defects are fixed in code on `main` (section 3). No fix runs on the hosted
  database yet, and no Mac fix has reached a published build: the hosted fixes wait for
  the owner's migration push (section 6), and the Mac fixes ship with the next Mac release.
  The last published Mac is 0.1.20 on contract 13 and SQLite schema 32 (`STATUS.md`,
  "Cadence for Mac 0.1.20").
- Simulator convergence on `main` went from 56 of 500 to 499 of 500 at the Wave 2 gate
  (the one failure was a local gateway error), then 100 of 100 on every later 100-seed
  gate (section 5). The final 500-seed run is **TBD (Wave 5 gate)**.
- `IOS-190a` to `IOS-190e` are done. `IOS-190f` is done except Ticket 410 Part D and the
  owner steps (section 4).
- Two decisions: D39 (a rescheduled future Occurrence leaves with its tap-and-undo
  history; the owner's Option B) and D40 (incremental delta sync).
- Contract and schema moves in source: account sync contract 13 → 14 (Ticket 405) → 15
  (Ticket 410), writer floor 14; desktop SQLite schema 32 → 33 (Ticket 403) → 34
  (Ticket 414) → 35 (Ticket 410 Part B). Source: `ACCOUNT_SYNC_CONTRACT = 15` in
  `packages/core/src/sync-contract/account-sync.contract.ts`; migrations `0033`–`0035` in
  `apps/desktop/src-tauri/migrations/`.
- Six hosted migrations await the owner (section 6). Nothing was pushed, no real email
  was sent, no Mac build was published and nothing was spent.

## 2. Tickets minted

Ticket numbers came from the orchestrator's allocation. Ticket 397 went to a parallel
session (MCP and sync-contract codegen, PRs #504–#508, #518) and is not part of this
program. Ticket 413 was minted from the same range by the owner's own session.

| Ticket | Wave | Title (short) | PR(s) and merge commit | Closed | Platform impact |
|---|---|---|---|---|---|
| 398 | 0 | Typed Behavior form validation in core | #510 `a9ec17bb` | `IOS-190b` | Web, desktop: none visible. Mobile: `validateBehaviorForm` without `FormData` |
| 399 | 0 | Eight web-only and restore/export defects | #512 `fb000a28` | B12, B13, B22, B23, B31, B32, B33, B34 | Web: B12 generation and the core restore/export fixes. Desktop: restore apply succeeds in those cases |
| 400 | 0 | Linux Rust toolchain and contract harness bootstrap | #511 `3ac2b108` | Tooling (Ticket 396 follow-up) | Desktop: no shipped change; `npm run desktop:cargo` runs cargo in a container on Linux |
| 401 | 1 | Core determinism, Temporal on native BigInt, clock-time formatter | #514 `2edd3ea5` | `IOS-190a` | Web, desktop: in-browser lists sort in fixed `en-US` collation. Mobile: same orders and fingerprints in every locale |
| 402 | 1 | Hosted Postgres fixes for seven defects (D39) | #515 `4f21b3dd` | B2, B4, B7, B27 (hosted), B29, B30 (hosted), B37 (hosted) | Web: schedule rows are checked by the routine rule. Desktop: Macs on contracts 8–13 sync the refused edits once pushed. Migration `20261210165213` |
| 403 | 1 | Mac local generation and SQLite store fixes | #517 `ae9530d7` | B1, B3, B5, B30 (SQLite), B37 (SQLite), B38 | Desktop: SQLite schema 33 with the next Mac release |
| 404 | 1 | Bearer account deletion API, Apple revocation parity, Apple notifications, Calendar identity audit | #516 `962ca661`; #520 `6d123fdd` | `IOS-190f` (auth slice), L-025 progress | Web: Settings deletion also deletes the Sequenzy subscriber. Mobile: the in-app deletion API. Migration `20261210174800` |
| 405 | 2 | Account merge resolver fixes (contract 14) | #522 `8dad83f3` | B6, B8 (part), B9, B10, B11, B14, B16–B21, B25, B26, B27 (merge), B28, B30 (merge), B35, B36 | Desktop: contract 14; older Macs show "Update Cadence" once the floor migration is pushed. Migration `20261210180833` |
| 406 | 2 | Mac sync loop: stale reviews, lost replies, deleted account | #521 `3c55123c` | B15, B24 (within one app session) | Desktop: two new texts (P-107) |
| 407 | 3 | Shared Rust store crate, C ABI, `statfs`, one migration chain, pinned toolchain | #530 `743b3549` | `IOS-190d`; `IOS-MAS-1` `/bin/df` item | Desktop: no behaviour change. Mobile: store without Tauri or subprocesses, with a C ABI |
| 408 | 3 | `packages/local-runtime`, sync coordinator, two-commit journal, command contract | #531 `38838cfe` | `IOS-190e`, `IOS-190c` | Desktop: sync runs outside React and Tauri, same behaviour. Web: optional command contract in the Occurrence service |
| 409 | 3 | iPhone repository hygiene, token generator, AASA and APNs stubs | #529 `3d76767d` | `IOS-190f` (APNs contract), `06-app-store-readiness.md` §6.2 `.gitignore` item | Web: one route, 404 until configured. Nothing on unless its variables are set |
| 410 | 4 | Incremental delta account sync (D40, contract 15) | Design #535 `50d07f07`; Part A #537 `02b178a5`; Part B #536 `bc54fbe2`; seed-52 fix #539 `f4b1aa31`; Part C #540 `d4a8b44d`; Part D **TBD (Wave 5 gate)** | `IOS-190f` (sync path) | Web: a sequence number per synced write. Desktop: SQLite schema 35, delta rounds. Migrations `20261213120000`, `20261213130000`, `20261213140000`. Status `in progress` |
| 411 | 5 | This report | Branch `t3/411-pre-ios-report`, no PR yet | — | Records only |
| 412 | 2 | Duplicate scheduled Occurrences that both hold data merge (B8, rest) | #523 `9a8471df` | B8 (rest) | Desktop: ships with the contract 14 Mac release. No migration |
| 413 | — | 14-day Vercel build billing check and `.vercelignore` fix (owner's session) | #526 `ade1bb87` | Not a program ticket | Web: restored production builds that failed from December 10, because Ticket 395's `tests/helpers/sync-chaos/ops.ts` reached the Vercel build (Ticket 413) |
| 414 | 3 | Durable sync journal and command ledger in the store crate (Rust half of 408) | #534 `eae135ba` | `IOS-190c`, `IOS-190e` (durable store side); B24 across a restart | Desktop: SQLite schema 34 |

Records-only pull requests in the same window: STATUS archives #503, #519, #524, #533 and
#541, the Wave 2 gate record #527, and the iOS plan sync #528.

## 3. B1–B38 disposition

Severity and symptom of each bug: findings, "Bugs". Where a bug sat in several layers,
every ticket that fixed a layer is listed. "Hosted" fixes reach people after the owner's
push (section 6); "Mac" fixes after the next Mac release; the merge resolver runs on the
Mac against the account (Ticket 412, "Which copy stays"), so resolver fixes need both.

| Bug | Fixed by | Layer and note |
|---|---|---|
| B1 | 403 | Mac generation passes coverage windows of active Behaviors only |
| B2 | 402 | Hosted apply restores the configuration lineage the plan wrote |
| B3 | 403 | SQLite migration 0033 clears lineage when a time is retired |
| B4 | 402 | Hosted apply deletes first and parks moved rows. The Mac's half of the same edits is B5 |
| B5 | 403 | `sync_apply.rs` parks moved times and Occurrences; constraint errors name the constraint |
| B6 | 405 | Merge applies SET NULL and cascade delete semantics |
| B7 | 402 | Hosted upserts follow each row's reference depth |
| B8 | 405, 412 | 405 keeps the copy that holds data; 412 merges two copies that both hold data into the account's copy. The 412 rule awaits the owner (section 7) |
| B9 | 405 | Branches the account already holds are exempt |
| B10 | 405 | Divergent marks are a review, not a halt (contract 14) |
| B11 | 405 | A profile zone change moves every active merged Behavior (rule T1). Follow-up in section 9 |
| B12 | 399 | Web generation reads 26 hours back after a westward zone change |
| B13 | 399 | Restore appends a status event |
| B14 | 405 | The merge keeps the promotion; 403 deliberately left the SQLite trigger unchanged (Ticket 403, B14) |
| B15 | 406 | Every sync re-plans an open review |
| B16 | 405 | Field-group merge; minted definition and configuration events |
| B17 | 405 | Same, for Occurrences |
| B18 | 405 | Nested groups reviewed on the parent |
| B19 | 405 | One time added on both sides is one time |
| B20 | 405 | One running time session per Occurrence |
| B21 | 405 | Time session deletes sync; hosted half is migration `20261210180833` |
| B22 | 399 | No Note write for an Occurrence being deleted |
| B23 | 399 | A replaced sub-behavior takes its parent's zone |
| B24 | 406, 408, 414 | 406 recovers a lost reply within one session; 408 and 414 make the journal durable across a quit or crash |
| B25 | 405 | The always-refused choice is never offered |
| B26 | 405 | Configuration conflicts grouped per Behavior |
| B27 | 402, 405 | 402 runs the routine check on schedule rows (hosted); 405 reviews unmirrored routines (merge) |
| B28 | 405 | Routine groups planned on the parent |
| B29 | 402 | `40001` replaced with `P0001` |
| B30 | 402, 403, 405 | D39 in all three layers: hosted guard, SQLite apply, merge (`docs/DECISIONS.md`, D39) |
| B31 | 399 | `actionForSchedule` skips matched entries |
| B32 | 399 | Cleared description stays without a definition event |
| B33 | 399 | Preview replaces the shared time's entry in place. Ticket 402 notes the remaining case now fails at commit instead of committing an inconsistent routine (Ticket 402, "Known follow-ups") |
| B34 | 399 | Exporter uses the zone in force at generation |
| B35 | 405 | Unique time positions after merge |
| B36 | 405 | Unique schedule positions after merge |
| B37 | 402, 403 | Archived steps skipped in both routine checks |
| B38 | 403 | Stop check by instant in the Behavior's zone |
| B39 | Not fixed | UI-only, deferred to the owner's UI pass (program brief; findings, B39) |

## 4. `IOS-190a` to `IOS-190f`

Step definitions: `docs/ios-plan/07-build-phases.md`, section P.

| Step | Delivered | Left |
|---|---|---|
| `IOS-190a` locale-independent core, Temporal on native BigInt, host clock-time formatter | Ticket 401, PR #514: `packages/core/src/text-order.ts`, `core:check` guard, `jsbi` alias to `packages/core/src/temporal-native-bigint.ts`, `formatClockTimeLabel(value, formatClockTime?)` | iOS side: apply the same `jsbi` alias in the iOS engine bundle and pass a formatter that follows the phone's 12/24-hour setting (07-build-phases, `IOS-190a` row) |
| `IOS-190b` typed Behavior validation | Ticket 398, PR #510: `packages/core/src/services/behavior-form-validation.ts` | The MCP limits in `packages/core/src/integration/limits.ts` still repeat some limits (Ticket 398) |
| `IOS-190c` command contract | Ticket 408, PR #531: `commandId` and `expectedStatus`, `expectedLatestEventId`, `expectedSessionId`, `expectedNote` in core, the web service and the local runtime; Ticket 414, PR #534: durable `occurrence_command_ledger` in the Mac store | No caller passes a `commandId` yet (Ticket 408). A hosted ledger for the web needs a migration and an owner decision (Tickets 408, 414) |
| `IOS-190d` store crate and C ABI | Ticket 407, PR #530: `crates/cadence-local-store`, `crates/cadence-local-store-ffi`, `statfs` instead of `/bin/df`, migration hash manifest, `rust-toolchain.toml`. Extended by Tickets 414 (schema 34) and 410 Part B (schema 35) | XCFramework and Swift wrapper (iPhone build ticket); `rust-toolchain.toml` lists no target, while `IOS-188a` expects `aarch64-apple-ios` and `aarch64-apple-ios-sim` (Ticket 407; 07-build-phases, `IOS-188a`); migration files stay in `apps/desktop/src-tauri/migrations/` (owner question, section 7) |
| `IOS-190e` local runtime and sync journal | Ticket 408, PR #531: `@cadence/local-runtime` with `SyncCoordinator`, the two-commit journal and ports; Ticket 414, PR #534: the journal is durable on the Mac; Ticket 410 Part C, PR #540: the delta round runs in the runtime | Nothing in the step; the iPhone host supplies its own ports at activation (Ticket 408, "Future mobile") |
| `IOS-190f` incremental sync, APNs, deletion | Deletion: Ticket 404 (#516, #520) and the Mac's terminal deleted state, Ticket 406 (#521). APNs and AASA: Ticket 409 (#529), all off. Incremental sync: Ticket 410 (#535, #537, #536, #539, #540) | Ticket 410 Part D (simulator delta mode, scenarios, year fixture, benchmark): **TBD (Wave 5 gate)**. The hosted push and Mac release (section 6). APNs transport, registration route and table, and the `.p8` key (Ticket 409 follow-ups). Owner steps for deletion: native client secret, notification URL, migration push (Ticket 404, question 6) |

The plan built incremental sync "if M1 selects it" (07-build-phases, `IOS-190f`). The
program built it ahead of the M1 gate on the strength of the measurement in design §1
(full round 12.4 s on a 17,749-entity account; merge 24.3 s without JIT); D40 records the
direction and leaves rollout to the owner.

## 5. `sync:chaos` convergence

A seed converges when nothing stalls or deadlocks, no foreign-key, unknown-field, casing
or constraint error appears, both SQLite files pass their integrity checks, and both Macs
and Postgres hold identical rows (findings, "What ran").

### Gates on `main`

| When | `main` | Run | Result | Source |
|---|---|---|---|---|
| Before the program | `a685b9b8` | 500 seeds | 56 of 500 converged (11%) | Findings, "What ran"; Ticket 395 |
| Wave 2 gate | `9a8471df` | 500 seeds | 499/500, no divergence; seed 183 was a local gateway error and converged alone | `STATUS.md`, "Ticket 395" row; orchestrator run |
| Wave 3 gate | `38838cf` | `desktop:contract:test`, chaos 0–99, `npm run verify` | `desktop:contract:test` 30 passed / 1 skipped; chaos 0–99 100/100; verify ok except a desktop-parity timeout that passes alone | `STATUS.md`, "Ticket 395" row; orchestrator run |
| After Ticket 414 | `eae135b` | chaos 0–99 | 100/100 | `STATUS.md`, "Ticket 395" row |
| Ticket 410 parts A+B | `bc54fbe` | chaos 0–99 | 99/100; seed 52 stalled (contract-15 full apply checked the merge after deferred triggers) | Orchestrator run; Ticket 410, "Part A fix" |
| Seed-52 fix | migration `20261213140000` (PR #539, merged as `f4b1aa31`) | chaos 0–99 | 100/100 | `STATUS.md`, "Ticket 395" row; orchestrator run |
| Ticket 410 part C | PR #540 | seeds 0–29 and 52 | 31/31 | Orchestrator run |
| Ticket 410 part D (delta mode, scenarios, year fixture, benchmark) | TBD | TBD | **TBD (Wave 5 gate)** | — |
| Wave 5 gate | TBD | 500 seeds | **TBD (Wave 5 gate)** | — |

### Runs on work branches (from the tickets)

| Ticket | Run | Result |
|---|---|---|
| 406 | seeds 0–47 | 20 of 48; no failure named a stale review or a lost reply (Ticket 406, Verification) |
| 405 round 2 | 500 seeds | 492 of 500; all failures were the B8 "both hold data" stop (Ticket 405, Verification round 2) |
| 405 round 3 | 500 seeds | 493 of 500; same signature, seeds 108, 126, 185, 266, 367, 374, 375 (Ticket 405, Verification round 3) |
| 412 | 500 seeds before review fixes; 0–149 after | 500 of 500; then 149 of 150, seed 17 a gateway error that converges alone (Ticket 412) |
| 407 | seeds 0–29 | 30 of 30 (Ticket 407) |
| 410 Part B | seeds 0–29 | 30 of 30, no violation (Ticket 410, Part B) |
| 410 Part C | seeds 0–29 | 30 of 30; rounds: 697 delta current, 5 delta conflict, 90 delta failed (injected), 583 full `working_set_large`, 64 full `no_cursor`, 9 full `force_full` (Ticket 410, Part C) |

### Wave 5 verification suite

| Check | Result |
|---|---|
| `npm run verify` | TBD (Wave 5 gate) |
| `npm run local -- rehearse` | TBD (Wave 5 gate) |
| `npm run local:mcp -- smoke` | TBD (Wave 5 gate) |
| `npm run desktop:contract:test` | TBD (Wave 5 gate) |
| `cargo test --workspace` | TBD (Wave 5 gate) |
| `npm run sync:chaos` (500 seeds) | TBD (Wave 5 gate) |
| `npm run public-source:check` | TBD (Wave 5 gate) |
| Delta benchmark: full round against a one-day delta on the year fixture | TBD (Wave 5 gate). Design §1 prototype: full Mac round with no change 12.4 s; planner on a one-day working set 32–42 ms with JIT, 160 ms without |

## 6. Hosted migrations awaiting the owner's push

These are every file in `supabase/migrations/` dated December 10, 2026 or later on
`origin/main`; there is no other. None is pushed. `supabase db push` applies pending
migrations in timestamp order (design §6), so the order below is fixed: a later file
cannot go before an earlier one.

| # | Migration | Ticket | What it does | Constraint |
|---|---|---|---|---|
| 1 | `20261210165213_hosted_account_sync_fixes.sql` | 402 | Fixes B2, B4, B7, B27, B29, B30, B37 in `apply_account_sync_plan`, the routine checks and `selected_schedule_matches`. No table, column, contract or signature change; contracts 8–13 still accepted. `lock_timeout` 5 s | First run the two read-only queries in PR #515's review comment as `postgres`. Any row they return is a routine B27 or B37 already left inconsistent, whose next edit would be refused until repaired (Ticket 402). Can go on its own, before the rest |
| 2 | `20261210174800_apple_sign_in_notification_receipts.sql` | 404 | Adds `cadence_calendar_private.apple_notification_receipts`, `public.apple_sign_in_forget_subject_tokens` and `public.apple_sign_in_receive_notification` (security definer, `search_path = ''`, `service_role` execute only), so a verified Apple `consent-revoked` or `account-delete` forgets the kept token once | Needs the owner's approval of its `service_role` grants. The header lacks the dated approval line that `20261113200000` carries (PR #520 review comment); `migrations:check` refuses an edit to a merged migration, so where that approval is recorded is an owner question (section 7). Do not set `APPLE_SIGN_IN_NOTIFICATION_AUDIENCES` in production before it is pushed (Ticket 404). Independent of sync; because of timestamp order it goes no later than #3 |
| 3 | `20261210180833_account_sync_time_session_deletes.sql` | 405 | Time session deletes sync (B21); a regenerated pending reminder may leave alone; three Behavior metadata columns need no configuration event; contract 14 and **writer floor 14**; reads below 14 refused | Only after a Mac release that speaks contract 14 or higher. Once pushed, Macs on contracts 8–13 show "Update required to synchronize" (Ticket 405; design §6) |
| 4 | `20261213120000_account_sync_change_index.sql` | 410 Part A | Heads, the `account_sync_changes` index, 80 triggers on 26 synced tables, tombstones, `account_sync_force_resync(_all)`, `purge_account_sync_tombstones`; `account_sync_snapshot()` refactored with identical output. `lock_timeout` 5 s | In one combined push with #3, #5 and #6, after a contract-15 Mac release or just before it (owner question; design §6 and §11, question 3) |
| 5 | `20261213130000_account_sync_delta_contract_15.sql` | 410 Part A | Contract 15; `read_account_sync_changes`, `read_account_sync_digest`; cursor in the contract-15 full replies; `mode: "delta"` in `apply_account_sync_plan`; receipt columns | Same combined push. Needs #3 (contract 15 contains contract 14's rules) |
| 6 | `20261213140000_account_sync_merge_check_before_deferred_triggers.sql` | 410 (PR #539) | The contract-15 full apply checks the merge before the deferred triggers (chaos seed 52); a delta apply changed by a deferred trigger refuses with the force-full hint | Same combined push, never without it: #5 alone stalls a contract-15 Mac on the seed-52 case for good (Ticket 410, "Part A fix") |

After a restore of the hosted database or a point-in-time recovery, the operator must run
`account_sync_force_resync_all()` before reopening writes (design §7; migration
`20261213120000` header).

Mac-side schema changes ship with the Mac release and need no push: SQLite `0033`
(Ticket 403), `0034` (Ticket 414) and `0035` (Ticket 410 Part B).

## 7. Open owner questions

None blocks the code on `main`. Each blocks a rollout or confirms a rule the program chose.

1. **B8 rule (Ticket 412; also Ticket 405's open question).** The account's copy is kept,
   everything on the other copy moves onto it, disagreements are the ordinary review,
   nothing is deleted. The orchestrator chose this reading; no decision is recorded.
2. **D39's clock-free guards (`docs/DECISIONS.md`, D39).** The sync guards read no clock, so
   a delete made while the row was in the future is accepted after its time has passed.
   Recorded as "the program's reading of the owner's rule ... so the owner can change it".
3. **Ticket 410, design §11.**
   1. Keep the ids of deleted rows for 90 days (SYNC-01)?
   2. A daily hosted digest audit, about 1.5 s of hosted time per active device per day (SYNC-07)?
   3. Rollout order: release a contract-15 Mac build, then push all four sync migrations;
      or push first, so published Macs show "Update required" until the build is out.
      A separate contract-14 release first repeats the window.
   4. A writer floor of 14 at push time, so Macs on contracts 8–13 must update.
   5. On iPhone, the rare full rounds (first link, fallbacks, review, after an update)
      stay slow without JIT (24 s planner on the measured account). Acceptable, or a
      separate streaming first-link design?
4. **Ticket 409** (`docs/status/archive/2026-12.md`, Ticket 409 entry). Should
   `/login/confirm` (the emailed sign-in link) open in the iPhone app, and should more
   paths become Universal Links? Should `APPLE_APNS_ENVIRONMENT` default to `sandbox`
   instead of being required?
5. **Ticket 408.** A dedicated text for a time-session conflict, instead of reusing the
   status text, before a UI shows it. A hosted Occurrence command ledger for the web
   (a migration; also Ticket 414).
6. **Ticket 407.** Moving the SQLite migration files into the crate needs an approved
   change to `migrations:check` for pure renames.
7. **Ticket 414.** Confirm the 256 MiB bound on a sync journal entry.
8. **Ticket 406.** The wording of the Mac's deleted-account state ("Your Cadence account
   was deleted. This Mac stopped syncing and keeps all its data."; "Account deleted";
   P-107) is "open for the owner".
9. **Ticket 404** (also `docs/IOS_PLAN.md`, Q4). (1) On Apple `account-delete` or
   `consent-revoked`, also remove the Apple method or delete the account when it is the
   only method? Built: forget the token only. (2) Require a sign-in within 15 minutes for
   the web action too? (3) Match the API's `DELETE` confirmation and the web's email
   confirmation? (4) Keep a Sequenzy outage blocking deletion, or make it best effort?
   (5) Offer "add Google" for Calendar on the Mac? (6) Owner steps before an iPhone
   release: native client secret, notification URL, migration push.
10. **Where to record the `service_role` grant approval for `20261210174800`** (PR #520
    review comment), given that the file can no longer be edited.
11. **Every hosted migration push** in section 6, and the contract-14/15 Mac release
    (`AGENTS.md`, "The owner decides").

## 8. Remaining before M0/M1 Xcode activation

M0 is `IOS-188` (activation: the owner says "go", then `docs/PRODUCT_SPEC.md` scope lines
change) and `IOS-188a` (membership, identifiers, portal, repository hygiene, toolchain
targets, the Xcode shell). M1 is `IOS-189a` and `IOS-189b` (engine spike and real-device
budget run). Source: `docs/ios-plan/07-build-phases.md`, section 2.

| Item | Status | Source |
|---|---|---|
| B39 (archived routine steps each show a refused Restore) | Not fixed; waits for the owner's UI pass | Findings, B39 |
| Open Question Q3: Periods on Siri, Shortcuts and Spotlight | Open since November 27, 2026. Until answered the blueprint follows option 2 (app only in v1.0); option 1 is recommended | `docs/IOS_PLAN.md`, Q3 |
| Open Question Q4: in-app deletion confirmation and Apple notices | Open since December 12, 2026 (not in the program brief; found here) | `docs/IOS_PLAN.md`, Q4 |
| Apple Developer Organization upgrade | Decided November 25, 2026. Every checklist line is unchecked (legal name, D-U-N-S, written question whether team ID `HK26VT477G` survives, the upgrade, auto-renew). The owner's brief says to proceed on the Individual team `HK26VT477G` if the upgrade is pending; the AASA route takes the Team ID as a variable, so a later Organization ID is a variable change | `06-app-store-readiness.md` §1; Ticket 409; `docs/OPERATIONS.md`, "iPhone push and associated domains (Ticket 409)" |
| APNs `.p8` key in the Cadence Agents vault (Mac and forge) | No repository record says the key exists. The path is ready: item `apns-auth-key`, read through `npm run agent:secret` on both machines; the owner creates the key at activation | `docs/OPERATIONS.md`, "iPhone push and associated domains (Ticket 409)"; Ticket 409 follow-ups |
| Trademark clearance, App Store title and subtitle | Unchecked; candidates listed | `06-app-store-readiness.md` §2 |
| Audio provenance of `public/sounds/completion-chime.mp3` | Unchecked; the two untracked achievement-sound rips are to be deleted from the owner's checkout | `06-app-store-readiness.md` §6.1 |
| Test iPhones (iPhone SE 2nd gen or iPhone 11; a Dynamic Island iPhone; Developer Mode; a test Apple Account) | Unchecked. `IOS-189b` needs the low-end phones | `06-app-store-readiness.md` §6.5; 07-build-phases, `IOS-189b` |
| Repository hygiene | `.gitignore` entries done (Ticket 409); the owner still moves the two untracked signing files out of `apps/desktop/signing/`; the secret scan is not added | `06-app-store-readiness.md` §6.2; Ticket 409 |
| `rust-toolchain.toml` iOS targets | Pinned at 1.100.1 with no target (Ticket 407); `IOS-188a` adds `aarch64-apple-ios` and `aarch64-apple-ios-sim` | Ticket 407; 07-build-phases, `IOS-188a` |
| Hosted push and Mac release | Section 6. The iPhone needs the hosted account at contract 15 for delta rounds | Design §6 |
| Deletion owner steps | Native client secret, notification URL registered with Apple, push of `20261210174800` | Ticket 404, question 6; `06-app-store-readiness.md` §8 |

## 9. Follow-ups

Each was checked against `origin/main` at `32f327ec`; only open items are listed.

| Follow-up | State on `main` | Source |
|---|---|---|
| Raise the timeout of `tests/desktop-parity.test.ts` and other load-sensitive tests | `desktop-parity` sets no per-test timeout and `vitest.config.ts` sets no `testTimeout`, so Vitest's 5 s default applies. Other files that timed out only under load: `advisor-coach-eval`, `load-test-lifecycle`, `product-map-warning-ratchet`, `interaction-marker-count-message` | Ticket 401 and 407 verification notes; Wave 3 gate |
| Remove the no-op `forgetPendingAccountSyncApply` calls | `macSyncJournal.forget` does nothing (`apps/desktop/src/account/account-sync.ts:34`); still called at `apps/desktop/src/product.tsx:603` and `:760`, `tests/helpers/sync-chaos/scenario.ts:146` and `:169`, `tests/helpers/sync-chaos/world.ts:195` | Ticket 414 follow-ups |
| Hosted Occurrence command ledger for the web | Not built; needs a migration and an owner decision | Tickets 408, 414 |
| Full regeneration of `lib/db/database.types.ts` | Not done. Ticket 402 found a local regeneration gives a large unrelated diff (older migrations, newer generator); Ticket 410 Part A added the delta types in a 23-line commit (`581e8177`) instead | Ticket 402 |
| Dependency audit: `libc` | `docs/qa/2026-11-30-dependency-audit/rust.csv` line 184 lists `libc` as `transitive`; it is now a direct `=0.2.191` dependency of the store crate (`crates/cadence-local-store/Cargo.toml:27`). PR #530 called the file `cargo.csv`; there is no such file | PR #530; Ticket 407 |
| iOS plan path cites (next iOS plan sync) | `docs/ios-plan/05-mac-app-store.md:50` cites `apps/desktop/src-tauri/src/local_store/recovery.rs:242` running `/bin/df`; the file is now `crates/cadence-local-store/src/recovery.rs` and reads `statfs`. `04-accounts-sync-offline.md` §7.1 still says `recovery.rs` spawns `/bin/df`. 07-build-phases rows `IOS-190c`, `IOS-190d`, `IOS-190e` still describe the work as left, and 06 §6.2 shows the `.gitignore` item unchecked. Last sync was through `ade1bb87` | `docs/IOS_PLAN.md`, Sync Log |
| Privacy manifest reason for `statfs` | Open for the iPhone and Mac App Store manifests | Ticket 407; `06-app-store-readiness.md` §5.2 |
| `jiff` time zone data on iOS | Open. `jiff` 1.0.3 is built with the `tzdb-zoneinfo` feature (`crates/cadence-local-store/Cargo.toml:22`); whether that finds zone data on an iPhone is unchecked | `docs/status/archive/2026-12.md`, Ticket 407 entry |
| Many `working_set_large` fallbacks on small accounts (SYNC-04, 50% share) | In Part C's 30-seed run, 583 of 1,448 rounds were full `working_set_large`. Part D may resolve it: **TBD (Wave 5 gate)** | Ticket 410, Part C; `docs/RULES_REGISTER.md` SYNC-04 |
| After a merged profile zone move, future Unresolved Occurrences keep old-zone times until the web generates | Open; the fix is in `apps/desktop/src` | Ticket 405, "Left for a follow-up" (1) |
| The leftover "Duplicate scheduled Occurrences contain existing data" throw | Kept as a guard at `packages/core/src/resolvers/account-sync.resolver.ts:206`; no Wave 2 gate seed failed on it | Ticket 412; Wave 2 gate |
| Simulator needs its own HS256 stack | Still true: `tests/helpers/sync-chaos/hosted.ts:42` mints HS256 tokens, which the `npm run local` stack refuses | Ticket 400, "Found, not changed" |
| Stale `CADENCE_SQLITE_CONTRACT_BINARY` in the chaos stack's env file | A worktree build does not refresh the cached binary it names; unset it before a run | Ticket 412, verification after review |
| iPhone APNs pieces | node:http2 transport, registration route and table, the five variables, and whether more paths become Universal Links | Ticket 409 follow-ups |
| XCFramework and Swift wrapper for the store | iPhone build ticket | Ticket 407 follow-ups |
