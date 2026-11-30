# Cadence testing report

**Nine of the 20 risk-ranked behaviors reproduced product bugs. The other 11 passed.** The initial audit added each regression in a separate commit. Eight failed under Vitest. The SQL fixture needed the setup correction documented under rank 7.

## Original verification

| Check | Result |
| --- | --- |
| Baseline default suite on Node 24 | 8,544 passed, 0 failed, 212 skipped |
| Default suite after every addition | 20 sequential full runs. The twentieth finished with 8,553 passed, 8 failed, 214 skipped. The two additional skips are SQLite tests that ran separately. |
| Final default suite | A full rerun on the final base, `6aa6f579`, reproduced the same eight failures. It finished with 8,553 passed and 214 skipped. |
| SQLite contracts | 27 passed, including both new restore tests. One existing test requires a private database copy and was skipped. |
| PostgreSQL fixtures | The audit applied all 175 migrations in a fresh, network-disabled PostgreSQL 17.6 database. All 75 baseline fixtures passed. Adding the regression yielded 74 passes and one failure. |
| Rust native suite | 189 passed |
| Dagger | Ten of eleven checks passed. The test check reproduced the same eight Vitest failures. |
| Repository checks | TypeScript, lint, governance, resolver checks, and the web, Mac, and marketing builds passed. Lint reported 27 warnings. |

## Risk ranking

I ranked gaps by the harm a regression could cause, how many records or accounts it could affect, and how easily someone could recover. An existing happy-path test counted as weak coverage when the failure occurred only during a retry, partial write, or concurrent edit.

| Risk rank | Behavior and consequence | What the new test adds | Result | Full run¹ |
| ---: | --- | --- | --- | --- |
| 1 | Restoring a backup could archive a Behavior someone just edited. | Edits the Behavior in real SQLite after plan preparation. Checks the edit, archive state, Occurrence list, and failed restore receipt. [Test](tests/desktop-portability-contract.test.ts) | Pass | 15 · 8,551/6 |
| 2 | Account deletion requires the admin lookup to identify the signed-in person. | Returns a successful lookup for a different account. Checks that deletion, provider cleanup, and sign-out never start. Earlier coverage supplied an admin error. [Test](tests/account-deletion.service.test.ts) | Pass | 01 · 8,545/0 |
| 3 | A Mac with local data must offer a choice on first account link. | Changes only a default Category description. Earlier tests changed names or added other records. [Test](tests/desktop-first-account-link.test.tsx) | **Bug** | 02 · 8,545/1 |
| 4 | A lost restore response must not repeat destructive work or erase later notes. | Restarts the SQLite process after commit, edits a Period, and retries. Checks one receipt, the newer note, and the missing Period. [Test](tests/desktop-portability-contract.test.ts) | Pass | 17 · 8,552/6 |
| 5 | Retrying account sync after a lost response must preserve a committed edit. | Simulates a successful hosted commit followed by a lost response. Checks that the service uploads the edit once and acknowledges the correct baseline and outbox position. [Test](tests/desktop-account-sync-adapter.test.ts) | Pass | 04 · 8,546/2 |
| 6 | Retrying a Chat confirmation must preserve an intervening manual edit. | Commits the first write, interrupts the second, simulates a manual note edit, and retries with an idempotency receipt. [Test](tests/chat-turn.test.ts) | **Bug** | 11 · 8,549/6 |
| 7 | A routine status change must affect one effective start time. | Selects two steps from one parent and date with different effective starts. Reads both stored statuses and their history in PostgreSQL. Earlier SQL fixtures covered a shared start. [Test](tests/sql/sub-behaviors-smoke.sql) | **Bug** | 14 · 8,551/6 |
| 8 | A routine move must keep its steps together after a partial write. | Fails the second database call and checks both start times. Planner tests alone cannot observe partial persistence. [Test](tests/routine-move-recovery.test.ts) | **Bug** | 09 · 8,548/5 |
| 9 | A workout completion must preserve a manual correction made during matching. | Checks that reconcile passes the observed status-event ID and records a refused write without reporting completion. [Test](tests/connector-completion.service.test.ts) | Pass | 12 · 8,550/6 |
| 10 | Daily Brief’s “Already did it” must complete the Occurrence across a retry. | Records the answer, fails the status write once, and repeats the same answer. Checks the returned and stored status. [Test](tests/brief-move-already-done-retry.test.ts) | **Bug** | 05 · 8,546/3 |
| 11 | Push processing must record provider acceptance when another subscription expires. | Accepts one device’s push and fails cleanup for another. Prior tests handled successful sends and expired subscriptions separately. [Test](tests/reminder.service.test.ts) | **Bug** | 03 · 8,545/2 |
| 12 | Connecting Hevy must import existing workouts across history. | Sends typical recent and historical workouts through the actual backfill normalizer using a local provider fixture. [Test](tests/hevy-provider.test.ts) | **Bug** | 08 · 8,547/5 |
| 13 | Backups must include Occurrences generated while preparing the export. | Starts with an empty Occurrence list, generates one, and checks the generated JSON backup and BehaviorLog record. [Test](tests/export.service.test.ts) | Pass | 10 · 8,549/5 |
| 14 | Background Hevy polling must stop after 21 days of inactivity for an account without a source link. | Runs the job for a newly inactive account. Checks the pause decision and whether the job requests a workout sync. [Test](tests/connector-completion-job.service.test.ts) | **Bug** | 18 · 8,552/7 |
| 15 | One failing account must not interrupt scheduled generation for the next account. | Fails the first profile read. Checks the next account’s generation, reminder planning, freshness marker, and batch totals. [Test](tests/occurrence.service.test.ts) | Pass | 13 · 8,551/6 |
| 16 | Retrying an MCP day-note write must not apply it twice. | Interrupts cache revalidation after commit, then replays the stored receipt. Checks the returned note and one database write. [Test](tests/integration-write.test.ts) | Pass | 07 · 8,548/3 |
| 17 | Removing Google sign-in requires checking both Calendar grants. | Fails each grant lookup independently. Checks identity retention and a successful retry after both lookups recover. [Test](tests/sign-in-calendar-read-failure.test.ts) | Pass | 06 · 8,547/3 |
| 18 | Stopping a timer from another device must preserve a replacement timer. | Stops and restarts between the original read and write. Checks the active session ID and ten minutes of recorded time. [Test](tests/time-tracking.service.test.ts) | Pass | 16 · 8,552/6 |
| 19 | Several route failures must share one paid retry. | Holds the retry reservation open. Checks the number of provider calls before funding and after release. [Test](tests/travel-provider.test.ts) | Pass | 19 · 8,552/8 |
| 20 | Chat must respect an all-day event’s exclusive end date when reusing Calendar results. | Reads a cached Outlook event on its last occupied day and on its exclusive end date. Prior cache tests used timed events. [Test](tests/chat-past-calendar-drilldown.test.ts) | **Bug** | 20 · 8,553/8 |

¹ Each cell gives the addition number, then passing/failing **default Vitest** counts for that run. Failures carry forward. Ranks 1 and 4 also ran against SQLite. Rank 7 also ran against PostgreSQL. Two runs had unrelated failures. On run 08, an existing advisor evaluation exceeded five seconds. All 11 tests in its file passed on an isolated rerun. On run 19, Git failed to create a temporary file in an existing Vercel test. Both tests passed in runs 20 and 21.

## Bugs exposed

- **3 · First account link.** The desktop check reports no local data when only a default Category description changed. The Mac then enters automatic hydration. The test reproduces the missed choice. Data loss on an installed Mac remains unverified. [Recognition](packages/core/src/services/first-account-link.ts) · [First-link caller](apps/desktop/src/product.tsx)
- **6 · Chat confirmation.** A retry replaced “Saved from Timeline” with the older proposed note. The resumed confirmation skips revision checks for pending writes as well as completed writes. [Confirmation](lib/services/chat/chat-confirm.ts)
- **7 · Routine status.** The original fixture reported two Completed statuses and two events. Its setup used a direct update that PostgreSQL’s effective-time trigger discarded. That run alone did not establish the mixed-time defect. The follow-up verification below uses the move RPC. [MCP write](lib/services/integration-write.service.ts) · [Database function](supabase/migrations/20261122010000_sub_behaviors.sql)
- **8 · Routine move.** A timeout on the second step left the first at 14:00 and the second at 09:00. The service calls its rollback path for a refusal. A database error exits before rollback. [Move service](lib/services/occurrence-move.service.ts)
- **10 · Daily Brief completion.** The retry returned “applied” while the Occurrence was still Unresolved. The service had saved the answer before the status write failed. [Daily Brief answers](lib/services/brief-moves.service.ts)
- **11 · Browser reminders.** Cleanup of an expired subscription rejected the batch after the other provider submission succeeded. The processor never recorded the delivery as sent. Recovering the pending claim can submit it again. Device display was outside this test. [Reminder processor](lib/services/reminder.service.ts)
- **12 · Hevy history.** A nonempty backfill returned `requestedRange: cannot exceed 31 days`. The history reader supplies a range starting in 2000 to a normalizer for bounded reads. This affects initial history import. [Backfill](lib/services/hevy-provider.ts) · [Range validation](packages/core/src/services/recorded-activity-validation.ts)
- **14 · Inactive account polling.** The job requested an unlinked workout sync on day 22 before pausing. The inactivity rule only prevented the following visit. [Completion job](lib/services/connector-completion-job.service.ts)
- **20 · Calendar date boundary.** Chat returned the cached Outlook offsite on November 4. Its exclusive end was November 4, so November 3 was its last occupied day. [Calendar cache](lib/services/chat/chat-calendar-cache.ts) · [Outlook normalization](lib/services/outlook-calendar-provider.ts)

## Review scope and exclusions

The audit inventoried all 2,852 tracked paths at `14fa515d`. A static scan read 2,191 source and test files across the web app, desktop, marketing, shared packages, migrations, plugins, scripts, and load tests. I compared documented behavior, implementation paths, and nearby tests for the shortlisted risks. I counted file-content assertions separately from tests that execute a write or inspect the resulting records. The audit did not measure line coverage.

- **Already covered.** Recurrence tests exercise both daylight-saving transitions and month-end clamping. OAuth tests exercise refresh rotation, replay, expiry, and narrowed scopes. Native tests cover corrupt backups, WAL capture, and rollback. [Recurrence](tests/recurrence.resolver.test.ts) · [OAuth](tests/oauth-server.test.ts) · [SQLite](apps/desktop/src-tauri/src/local_store/db.rs)
- **Lower-ranked candidates.** An exploratory test reproduced repeated Mac generation scans after a timezone change with only archived Behaviors. Two consecutive loads scanned twice. I left this performance case out of the committed 20. A second exploratory test passed for a pending hosted reminder whose slot the Mac removed offline. [Mac generation](apps/desktop/src/local-generation.service.ts) · [Sync planner](packages/core/src/resolvers/account-sync.resolver.ts)
- **Other surfaces.** The audit included marketing routes, shared UI, MCP views, plugin manifests, CI, release scripts, and load drivers. Their remaining presentation and tooling gaps ranked below the selected writes and recovery paths. Binary assets, generated bundles, and historical ledgers received no new tests.
- **Environment-dependent acceptance.** I used synthetic records, local provider doubles, native SQLite, and disposable PostgreSQL. Hosted accounts, real Hevy and Calendar connections, physical push display, paid model calls, notarization, and installed-device acceptance were outside this run. The default Vitest command also excludes the separate Chrome acceptance-runner suite.

## Reproducing the results

Use Node 24 and the repository dependencies. Run `npm test` for the default suite. Run `npm run desktop:contract:test` for the native SQLite contracts.

For the PostgreSQL case, apply the repository migrations to a disposable Supabase-compatible database. Run `PGOPTIONS="-c cadence.occurrence_move_write=on" psql -X -v ON_ERROR_STOP=1 -f tests/sql/sub-behaviors-smoke.sql` against that database. This setting lets this fixture seed the moved step. The local rehearsal scopes it to that fixture. The assertion checks both stored statuses and the number of status events.

## Verification after the fixes

The November 30 fixes address all nine defects in the ranking. Each fix has its own commit. All 23 added code blocks from the original 20 regressions are intact. During verification, main independently gained the first-link and push-cleanup fixes and a Hevy backfill fix. This branch also covers importing the selected Category description and removes the ledger’s artificial history start date. [Concurrent changes](https://github.com/cadence-me/cadence/pull/471)

| Check | Result |
| --- | --- |
| Full Vitest suite on Node 24, based on `c4dcad21` | 8,610 passed, 0 failed, 214 skipped |
| Chrome acceptance-runner suite | 84 passed |
| Native Rust suite | 190 passed |
| Native SQLite contracts | 27 passed, 1 private-database check skipped |
| PostgreSQL 17.6 | All 177 migrations applied. All 76 SQL fixtures passed. |

For rank 7, an authenticated call to `move_occurrence_for_day` moved one child to a different start. Before the fix, a parent mark completed both children. After the fix, both remained Unresolved and PostgreSQL recorded zero status events.

For rank 8, PostgreSQL now moves the whole routine in one transaction. The database fixture forces a refusal after an earlier member moves. It also raises a database error during the final proposal update. In both cases the original times and proposal states survive, with no move receipts. A successful retry returns the original receipts. [Database test](tests/sql/atomic-routine-move.sql)

## Follow-up to the Fable 5.2 review

The follow-up keeps the 20 ranked regression tests intact. It adds coverage for five findings from the review of `9422865c`.

| Finding | Change and verification |
| --- | --- |
| Daily Brief first tap | “Already did it” checks the displayed revision and the saved proposal. Tests cover an edited note, an older screen, and a retry after a manual reset to Unresolved. A stale screen gets the documented `revision_changed` response. [Revision tests](tests/brief-move-answer-revision.test.ts) |
| Chat confirmation | Chat tracks the revisions its own routine and step writes produced. It saves each success and its Undo before the next write. Tests exercise both write orders, a concurrent note edit, rate limits, ambiguous failures, and recovery without duplicate actions. An authenticated PostgreSQL check also confirmed that the note writer refuses a stale revision even when the expected text still matches. [Recovery tests](tests/chat-confirm-recovery.test.ts) |
| Routine move replay | A retry returns the original move receipts alongside the current Occurrences. Marking or moving a step later no longer blocks reminder repair. Tests also recover a Daily Brief Yes after its move committed and before its answer was recorded. [Service tests](tests/routine-move-transaction.test.ts) · [PostgreSQL fixture](tests/sql/atomic-routine-move.sql) |
| Routine Undo | PostgreSQL restores eligible steps in one transaction. A marked sibling keeps its time. Marking the selected step or moving an Unresolved step again prevents Undo. The fixture checks rollback after an injected error and retries from the older step-by-step service. [PostgreSQL fixture](tests/sql/atomic-routine-undo.sql) |
| Mac routine status | The native SQLite test applies synced moves, refuses a mark across different effective starts, and checks both statuses, history, and the outbox. It then accepts equal UTC starts expressed with different fractional precision. [Native test](apps/desktop/src-tauri/src/local_store/tests.rs) |

At `8d24aaaa`, the Node 24 Vitest run passed 8,626 tests and skipped 214. The Chrome suite
passed 84 tests. Rust passed 191 tests. SQLite passed 27 contract tests and skipped
one that requires a private database. PostgreSQL 17.6 applied all 179 migrations
from a clean database and passed all 77 SQL fixtures. All 11 Dagger checks passed.

### Follow-up verification

Fable 5.2 verified the five findings at `8d24aaaa`. It ran 414 passing Vitest tests, the native Mac regression, and both PostgreSQL routine fixtures. One Vitest test skipped. The review identified three more cases.

| Case | Regression coverage |
| --- | --- |
| Lost Daily Brief Yes response | Yes and Accept all reuse the original request key after a lost response, including after a reload in the same tab. A successful response releases the key. [Client tests](tests/brief-move-answer-key.test.ts) |
| Lost Chat action after a note edit | The test interrupts the save after the note commits, retries the confirmation, and runs Undo. Undo restores the previous note. New confirmations save that text privately. Older confirmations with only its hash cannot reconstruct it after an interrupted save. [Chat recovery tests](tests/chat-confirm-recovery.test.ts) |
| Routine Undo after marking a sibling | The fixture verifies that Undo preserves the marked sibling and restores the selected step. A retry after reopening the sibling returns the original receipt. A separate case verifies that marking the selected step prevents every revert. [PostgreSQL fixture](tests/sql/atomic-routine-undo.sql) |

At `6f2c9add`, the full Node 24 suite passed 8,629 tests and skipped 214.
Chrome passed 84 tests. Rust passed 191, including the Mac effective-start test.
SQLite passed 27 contract tests and skipped one that needs a private database.
A fresh PostgreSQL 17.6 database applied all 180 migrations and passed all 77 SQL fixtures.
An initial concurrent run hit timing failures. The full Vitest rerun used six workers.
All 11 Dagger checks passed when run separately.
The 19 files containing the original 20 regressions match `9422865c` byte for byte.
Five migrations await hosted rollout before the service deploys.

### Independent review of the final fixes

Fable 5.2 verified all three follow-up fixes at `0e39db99` and found no blocking bug.
It passed 17 focused Vitest tests and the native Mac effective-start regression.
It also reran the PostgreSQL routine Undo fixture and confirmed that the fixture rolled back.

Fable recorded three non-blocking observations from code inspection. It did not reproduce them.

- If the server refuses a Daily Brief Yes and its response is lost, the next tap can omit the refusal message.
- A very long existing Occurrence note could exceed the 65,536-byte limit when Chat saves a pending confirmation.
- An abandoned retry key stays in the tab until it closes. Each key applies only to the same proposal and revision.
