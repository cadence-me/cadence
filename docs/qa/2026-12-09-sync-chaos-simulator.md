# Multi-device sync chaos simulator: findings

December 9, 2026. Ticket 395. Run instructions: `docs/OPERATIONS.md`, "Multi-device sync
chaos simulator (Ticket 395)".

## What ran

`tests/sync-chaos.sim.test.ts` drives two real `local-store-contract` SQLite stores (Mac A
and Mac B, the shipped Rust store) and the web services against one account on a local
Supabase stack with all 183 migrations applied. Each seed plays seven simulated days of
random actions a person can take: Behavior edits, schedule times added, removed, moved and
swapped, routines attached and detached, marks, Notes, time tracking, timezone changes,
Hevy completions, BehaviorLog backup and restore, and the web's reminder planning. It
injects offline spells, lost requests, lost replies and app crashes around sync. An online
Mac syncs after each local write, as the app does. Conflict reviews are answered per row,
as the review allows. A quiet period then lets both Macs sync until nothing changes.

A seed passes when nothing stalls or deadlocks, no foreign-key, unknown-field, casing or
constraint error appears, both SQLite files pass `PRAGMA integrity_check` and
`foreign_key_check`, and both Macs and Postgres hold identical canonical rows.

**Campaign: 500 seeds (0–499) at commit `a685b9b8`, 7 shards, about an hour.** 56 seeds
converged cleanly (11%) and 444 did not. Together they ran 27,850 actions, 55,436 sync
attempts, 10,071 conflict reviews and 2,435 injected faults (763,649 requests). By
invariant: 420 seeds ended with a sync that stays stopped through the quiet period
(deadlock), 371 had a sync that failed every retry (stall), 244 met a foreign-key or
constraint error, and every one of the 420 differed between the stores because of that
stop. No seed was a silent divergence (both Macs "current", rows different), and no seed
showed shape drift, unknown fields, casing drift or a failed SQLite integrity check.

Seeds per bug (a seed can hit several): B2/B3 322, B25 218, B6 161, B11 131, B13/B17 104,
B14/B16 90, B4/B19 101, B9/B10 80, B8 73, B7 41, B5 39, B18 11, B20 10,
B27 8, B29 6, B28 1. Bugs that break a screen or an action rather than sync show up
as action errors instead: B1 in 86 seeds, B12 in 33, B22 in 25. Seeds that changed the
timezone converged least (6 of 293).

Errors from single actions that broke no invariant were triaged separately and gave
B31–B39.

Every invariant failure was traced to B1–B30 below, and nothing was left over. Each bug has a standalone repro in
`tests/sync-known-bugs.<family>.sim.test.ts` (end to end, needs the stack) and, where the
faulty decision is pure code, `tests/sync-known-bugs.<family>.test.ts` (runs in
`npm run test`). Each repro is a normal test titled "known bug: …" that pins today's faulty
outcome, with a comment saying what correct behavior is; a fix makes it fail, and the fix
then rewrites it as a regression test. Each finding was confirmed by a second, independent
review that re-ran its repros three times and traced every step to a shipped screen.

Rerun after Ticket 405 (December 10, 2026, branch head `88b5d4a3`, migration applied to
the simulator stack only): the full campaign converges on 492 of 500 seeds. Every
remaining failure is B8's open case, two copies of one scheduled Occurrence that both
hold data ("Duplicate scheduled Occurrences contain existing data"; seeds 108, 126, 185,
234, 266, 367, 374, 375), which waits on the owner. Round 3 (code at `8366469c`, stack reset, binary rebuilt):
493 of 500 converge; the same signature remains on seeds 108, 126, 185, 266, 367, 374
and 375.

Rerun after Ticket 412 (code at `be08f5fc`, stack reset, binary rebuilt): the full campaign
converges on 500 of 500 seeds; no signature remains.

## Bugs

Severity: critical stops sync (or every Mac screen) for good after a common action; high
does so after a plausible action; medium leaves a way forward or needs a rarer route; low
confuses the person but leaves a working path.

| # | Severity | What the person does, and what goes wrong | Lasts | Repro family |
| --- | --- | --- | --- | --- |
| B1 | critical | Archives a Behavior, then changes the timezone on the Mac or the web. Every Mac screen load fails with "The sync plan has a different creation instant or profile timezone." | Permanent; after a restart Settings is unreachable | timezone |
| B2 | critical | Changes the timezone on a linked Mac. Every sync fails with "The hosted synchronization result differs from the accepted merge." Changing the timezone on both devices gives a review neither answer can apply. | Permanent | merge-differs, timezone, review-dead-ends |
| B3 | critical | Removes a time from a Behavior on a linked Mac when past Occurrences exist at that time. Every sync fails with "differs from the accepted merge." | Permanent | merge-differs |
| B4 | critical | On the Mac, swaps two times, shifts every time by an hour, or removes 10:00 and moves 09:00 to 10:00; or, offline, presses End now then Start again (Pause then Resume, Archive then Restore). Every sync fails with a duplicate-key error. | Until the edit is undone on that Mac | slots-routines, occurrence-identity |
| B5 | critical | Makes the same kind of time edit on the web. Every linked Mac fails each sync with "A local ownership, uniqueness, history, or data constraint rejected the transaction." | Until the web edit is undone | slots-routines |
| B6 | high | Removes a time (or a schedule) on an offline Mac while the web plans reminders for it, changes it, or the Mac restored a backup holding reminder history for it. Every sync fails with "references missing schedule_slot" (the November 28 mirror case), and the review answer that keeps the removal fails the same way. | Permanent. Fixed by Ticket 405. | missing-slot, restore |
| B7 | high | Restores a BehaviorLog backup on a linked Mac, or marks and then corrects an Occurrence on an offline Mac. About half the time every sync fails on a foreign key. | Permanent | restore, status-time-history |
| B8 | high | Ends and restarts (or pauses and resumes) a Behavior on the web while the Mac is behind, then marks today's Occurrence on the Mac. "Duplicate scheduled Occurrences contain existing data": both review answers fail, or no review opens. | Permanent once the time has passed. Fixed by Ticket 405 (a copy edited on one side stays) and Ticket 412 (two copies that both hold data merge into the account's copy; a disagreement is the ordinary review). | occurrence-identity |
| B9 | high | Marks one Occurrence Completed on an offline Mac and on the web. The other Mac, which never touched it, fails every sync with "branched status history". | Permanent. Fixed by Ticket 405. | status-time-history |
| B10 | high | Marks one Occurrence differently on two devices. That Mac fails every sync with "branched status history" and never offers a review. Blocking the automatic merge is intended (`docs/DECISIONS.md`: "Corrections and divergent descendants remain blocked."); stopping all sync with no review is listed as an open gap in `docs/ios-plan/04-accounts-sync-offline.md`. | Permanent. Fixed by Ticket 405 (now a review; contract 14: Mac builds below it must update). | status-time-history |
| B11 | high | Adds a Behavior on the web, then changes the timezone on a Mac that has not synced since (or the reverse). Every sync fails with "A profile timezone change requires a timezone write for every active Behavior.", or the new Behavior stays in the old zone. | Until a timezone is saved again elsewhere. Fixed by Ticket 405. | timezone |
| B12 | high | Moves the timezone west on the web with an early-morning Behavior (Tokyo to Madrid). The save fails, and the web Timeline and reminder job fail with "Occurrence insert targets changed after planning." | About a month | timezone |
| B13 | high | Restores a backup taken before a mark. The Occurrence returns to unmarked without a status event, and every sync fails with "An Occurrence status change requires append-only status history." | Until that Occurrence is marked again | restore |
| B14 | high | The web adds a sub-behavior to P while an offline Mac edits P; the review is answered "Use this Mac version". Both Macs then fail every sync with the append-only configuration history rule. | Until P is edited again. Fixed by Ticket 405. | slots-routines |
| B27 | high | A routine time changes on one side while a follower's Occurrence is marked or a step is edited on the other, and the review is answered "Use this Mac version". The account accepts a routine whose follower and parent times no longer match, because its check watches only Behavior columns, never schedule times. Every Mac's SQLite then refuses the account. | Permanent, for every Mac. Merge half fixed by Ticket 405. | routine-shared-time |
| B29 | high | Changes a routine's shared time on an offline Mac while the web adds a step that follows it. The sync never answers: the routine check refuses with SQLSTATE `40001`, which PostgREST retries until the gateway gives up (60 s), and the database keeps retrying after the Mac has gone. `docs/SUPABASE_WORKFLOW.md` forbids `40001` for this. | Every sync, until the routine is edited elsewhere | routine-shared-time |
| B37 | high | Archives one step of a routine, then changes the timezone. The change moves only active Behaviors, but both routine checks compare the archived step's zone with its parent's. Changed on the web: every Mac's sync fails with "The shared time and its followers must be updated together." Changed on a Mac: every later Behavior save on that Mac fails the same way. | Web: until the routine is saved again on the web. Mac: no way out in the app | routine-ops |
| B38 | high | On the Mac, a paused Behavior comes back and that day's early Occurrences pass unmarked; the person then saves a timezone further west. Settings shows "An occurrence delete target changed or is protected.", the timezone saves anyway, and every later Timeline load on that Mac fails with the same message. | Until the timezone moves back east | timezone-ops |
| B15 | medium | Leaves a conflict review open while anything changes (another edit, the web, or midnight). Every answer fails with "The synchronization conflict review is stale." and sync stays paused. **Fixed by Ticket 406.** | Until the app is quit and reopened | review-dead-ends |
| B16 | medium | Edits different fields of one Behavior on the Mac and the web (or archives on one side). "Use this Mac version" always fails with an append-only history error, so keeping the Mac's edit is impossible. | That answer, always. Fixed by Ticket 405. | slots-routines, review-dead-ends |
| B17 | medium | The web marks an Occurrence while an offline Mac adds a Note to it. "Use this Mac version" is always refused; "Use account version" leaves status and history disagreeing. | That answer, always. Fixed by Ticket 405. | status-time-history |
| B18 | medium | Makes X a sub-behavior of Y on an offline Mac while making Y a sub-behavior of Z on the web. Neither review answer applies. | Until X is detached on the Mac. Fixed by Ticket 405. | slots-routines |
| B19 | medium | Adds the same time to a Behavior on an offline Mac and on the web. The review fails with a duplicate-key error either way. | Until the duplicate time is deleted on the Mac. Fixed by Ticket 405. | slots-routines |
| B20 | medium | Starts the timer for one Occurrence on two devices before they sync. The second device fails each sync with a duplicate-key error. | Until one timer is stopped. Fixed by Ticket 405. | status-time-history |
| B21 | medium | Resets tracked time on a linked account. The next sync brings the session back, even on a single Mac. | Every reset. Fixed by Ticket 405 (contract 14: Mac builds below it must update). | status-time-history |
| B22 | medium | Writes a Note on an Occurrence the backup lacks, then restores the backup. The restore always fails with "An import plan writes or deletes the same record more than once." | That backup | restore |
| B23 | medium | Changes the timezone and edits a routine step after a backup. That backup can no longer be restored ("The shared time and its followers must be updated together."). | That backup | restore |
| B24 | medium | Loses the connection just as a sync finishes, then edits the same row again before reconnecting. The review shows a conflict between the person's own two edits. **Fixed by Ticket 406** (within one app session; see the cause). | Until answered | review-dead-ends |
| B28 | medium | Changes or removes a routine's shared time on one device while the other adds a step that follows it (or adds a time to the parent). The merge takes each row on its own and builds a routine the account refuses, with no review, so that Mac's sync fails every time. When a review does open, "Use this Mac version" on the parent is refused ("A shared time must belong to the parent schedule."). | Until the routine is edited on that Mac. Fixed by Ticket 405. | routine-shared-time |
| B31 | medium | Gives a Behavior two schedules that share a start time (daily 07:00 and 10:30, weekends 10:30), which the form allows. Every BehaviorLog restore over current data passes Preview and fails on Apply with "A time entry has a duplicate ID or a different schedule owner." or "A schedule has a duplicate ID or different Behavior." | While two schedules share a time | restore-apply |
| B32 | medium | Clears a Behavior's description after downloading a backup. Restoring that backup passes Preview and fails on Apply with "An imported definition change requires its append-only history event." | That backup, until the description is filled in | restore-apply |
| B33 | medium | After a backup, changes a Behavior's time and attaches a step that follows it, which makes it a routine. Restoring that backup fails on Apply with "A following sub-behavior needs a shared time on its parent schedule."; detaching the step does not help. | That backup | restore-apply |
| B34 | medium | Marks an Occurrence, removes its time on the web, then changes the timezone. Every new backup fails its own restore Preview with `occurrence_local_date_mismatch`. | While the profile stays in that zone | restore-apply |
| B35 | medium | Adds one time to a Behavior on an offline Mac and another on the web. Both merge at the same position, and attaching a step that follows that Behavior on the web then fails with "Time entry sort orders must be unique non-negative integers." | Until the Behavior is saved once in its editor. Fixed by Ticket 405. | routine-ops |
| B36 | medium | Removes a Behavior's first schedule on the web; the Mac's review then keeps one of that schedule's Occurrences. The schedule comes back at the same position as the remaining one, and about half the time every web edit of the Behavior and every web timezone save fail with "Configuration event plan does not match behavior state." | Until the Behavior is saved on a Mac. Fixed by Ticket 405. | timezone-ops |
| B25 | low | The review offers "Use this Mac version" (Deleted) for an Occurrence the other side annotated; that choice is always refused. The other choice works. | That answer. Fixed by Ticket 405. | occurrence-identity, review-dead-ends |
| B26 | low | Edits one reminder setting on both sides. The review asks about the Behavior plus about 30 untouched future Occurrences; a mixed answer leaves them pointing at the losing configuration. | Data stays inconsistent. Fixed by Ticket 405. | review-dead-ends |
| B30 | low (medium with B1) | Marks and un-marks an Occurrence on the web, then moves the Behavior's time. When the Mac next generates (after an edit there, before that time), it deletes the row and its status history; the next sync writes them back with no review. With B1, generation runs at every screen load, so each sync reports current while the Mac lacks rows Postgres holds. | Until the next sync; with B1, permanent. Merge half fixed by Ticket 405 (D39). | silent-divergence |
| B39 | low | Archives a routine. Behaviors > Archived lists its steps under it, each with a Restore button, and every press is refused with "Restore the parent Behavior first." | Until the routine is restored | routine-ops |

## Causes and fix directions

Fixes are the owner's decision; none is implemented here.

- **B1.** `apps/desktop/src/local-generation.service.ts` passes archived Behaviors' plans to
  `summarizeOccurrenceSyncPlans` without active-only coverage windows, so the summary zone
  becomes "multiple" and the Rust `commitSyncState` check (`local_store/occurrence.rs`)
  rejects every commit. The web passes active-only windows
  (`lib/services/occurrence.service.ts`). Fix: do the same on the Mac.
- **B2.** `apply_account_sync_plan` upserts a moved Occurrence by naming `scheduled_for`,
  which fires `clear_occurrence_configuration_lineage` and nulls
  `behavior_configuration_event_id` that the Mac's plan kept, so the result never matches
  the merge. Fix: restore the written lineage after the scheduling update, as
  `apply_occurrence_generation_plan` does, or skip the trigger for sync writes.
- **B3.** The Mac retires a slot (`local_store/behavior.rs`) and SQLite's `ON DELETE SET
  NULL` keeps lineage; Postgres clears it (`docs/DATA_MODEL.md`: any update that names a
  schedule-snapshot column clears captured lineage). Fix: clear lineage on the Mac too.
- **B4, B5.** Both applies write rows one at a time against non-deferrable unique indexes
  (`behavior_schedule_slots_schedule_start_time_key`, `occurrences_schedule_identity_key`)
  and upsert before deleting, so a valid final state passes through a duplicate. The local
  error is hidden behind a generic message (`local_store/db.rs`). Fix: delete first and park
  moved times as the editor does, or make the constraints deferrable.
- **B6.** The merge (`packages/core/src/resolvers/account-sync.resolver.ts`) keeps a
  protected or reminded Occurrence (or restored intervention) whose parent the other side
  removed, then `validateInputGraphs` throws "references missing". Both databases would
  `SET NULL` the reference. Fix: apply the same delete semantics in the merge and in
  reviewed decisions.
- **B7.** `apply_account_sync_plan` orders same-kind rows by id, and
  `behaviorlog_import_runs_accepted_preview_owner_fkey` and
  `occurrence_status_events_revises_event_owner_fkey` are not deferrable. Fix: insert in
  dependency order or defer the constraints.
- **B8.** `coalesceGeneratedOccurrences` throws when the copy that is not the hosted one
  holds data, instead of keeping the copy with data or raising a conflict, and it runs
  after conflicts are returned.
- **B9, B10.** `historyBranches` exempts equal first marks only when both Occurrence copies
  share a status, and throws on any other branch before a review can be offered. Fix:
  exempt an already-accepted hosted pair; make divergent marks a reviewable conflict.
- **B11.** The merge never gives Behaviors created concurrently on the other side the new
  timezone. Fix: move them in the merge when the profile timezone changed on one side.
- **B12.** Web generation reads existing Occurrences from the new zone's day start and
  misses today's old-zone row (`lib/services/occurrence.service.ts`). Web only.
- **B13, B22, B23.** Restore planning (`packages/core/src/services/behaviorlog-write-plan.ts`)
  rewrites status without an event, plans a delete and a write of one Occurrence, and gives
  a replaced follower the bundle's timezone while its parent keeps the current one.
- **B14.** After a reviewed write the hosted parent has a child and no routine schedule; the
  SQLite trigger `behaviors_promote_parent_update` promotes it locally without a
  configuration event, and the server refuses the lone write that follows.
- **B15.** `apps/desktop/src/product.tsx` skips sync while a review is open and keeps the
  stale inputs after a failed answer; nothing plans the review again. Fix: re-plan on a
  stale result. Fixed by Ticket 406: every sync plans an open review again, and a stale
  answer is planned again and applied when the questions are the same
  (`runAccountSyncRound`, `answerAccountSyncReview` in `apps/desktop/src/sync-engine.ts`).
- **B16, B17.** A reviewed "Use this Mac version" copies the whole Mac row over the
  account's, reverting fields tracked by definition, configuration or status history
  without appending an event. Fix: append the events, or merge field-wise.
- **B18.** The review holds only Y; X's link merges one-sided, so no answer has depth one.
- **B19.** Slots merge by id only; two new slots at one time are both kept.
- **B20.** No merge rule keeps one running session per Occurrence.
- **B21.** `time_session` deletes are protected history in the merge and in both applies,
  which contradicts `docs/DESKTOP_DATA_MODEL.md` (reset writes deletion tombstones).
- **B24.** A lost `apply_account_sync_plan` reply leaves the baseline behind; receipt
  recovery exists only for day notes (`apps/desktop/src/account/account-sync.ts`). Fixed
  by Ticket 406 for every kind: the Mac remembers the plan it sent and, on the next sync,
  records the baseline the lost reply would have given once the account's receipt proves
  the plan committed. The plan is kept in memory, so quitting Cadence before the next sync
  still forgets it; a persisted sync journal (the delta-sync ticket) closes that.
- **B27.** The routine check (`verify_behavior_routine_schedule`,
  `supabase/migrations/20261130204833_parent_behavior_shared_schedules.sql`) is a trigger on
  `behaviors` columns only, so a plan that writes only schedule times and Occurrences is
  never checked; a reviewed "Use this Mac version" copies the deleted follower time back
  (`carryParents` in `account-sync.resolver.ts`). SQLite checks the whole routine and refuses.
  Fix: check the routine when its schedule times change, and plan routine groups together.
- **B28.** `resolveAccountSync` merges rows one by one and checks only references and depth.
  Fix: re-mirror followers onto the merged parent, or make a routine group one conflict.
- **B29.** `check_behavior_routine_schedule` raises its two refusals with errcode `40001`
  (same migration). Fix: use a permanent-conflict code, as `docs/SUPABASE_WORKFLOW.md` and
  `docs/DATA_MODEL.md` require.
- **B30.** The two rules disagree in the specs. Generation follows `docs/DATA_MODEL.md`
  around line 1328 (a future Unresolved row is kept only for a Note or a time session), on
  the Mac (`removedByPlan` in `occurrence.resolver.ts`, `protected` in
  `local_store/occurrence.rs`) and on the web. Sync follows `docs/DATA_MODEL.md` around
  lines 1759 and 2130 (status history prevents deletion; `protectedOccurrenceIds` in
  `account-sync.resolver.ts`). The owner decides which rule wins; then the other code path
  follows it.
- **B31.** `actionForSchedule` (`packages/core/src/resolvers/behaviorlog-restore.resolver.ts`)
  falls back to matching a time by Behavior and shape only, so two backed-up 10:30 rows
  claim one stored entry and the other is planned for deletion; the rebuilt graph
  (`behaviorlog-write-plan.ts`) then holds one entry twice. Fix: skip entries already
  matched and prefer the same schedule.
- **B32.** `buildRestorePayload` (`behaviorlog-restore-plan.ts`) picks the description with
  `??`, so a cleared one falls back to the backup's text, with no definition event.
- **B33.** When a kept Behavior's times are rebuilt, `planBehaviorLogRestoreWrite` keeps
  its stored `routine_schedule`, whose shared time names a deleted entry.
- **B34.** The exporter (`export.resolver.ts`, `toJsonOccurrence`) stamps an Occurrence
  with no configuration event with the Behavior's current zone, while its local date
  came from the zone in force when it was generated.
- **B35.** The merge keeps each slot's position as one side wrote it, and
  `mirrorParentSchedule` (`sub-behavior.resolver.ts`) copies positions unchanged. Fix:
  renumber after the merge or when mirroring.
- **B36.** `carryParents` restores the removed schedule at its old position; the web orders
  tied schedules by content (`behavior-configuration.resolver.ts`, `compareSchedules`)
  while Postgres orders them by id.
- **B37.** `planProfileTimezoneChange` moves active Behaviors only (as specified), but
  `validate_routine_members` (`local_store/behavior.rs`) and
  `cadence_private.selected_schedule_matches` include archived steps. Fix: skip archived
  steps in both checks, or move them with their parent.
- **B38.** `run_may_stop_day` (`local_store/occurrence.rs`) compares stored local dates,
  while the planner and Postgres (`behavior_stops_occurrence`) compare instants in the
  Behavior's zone, so the Mac refuses a delete the planner requires.
- **B39.** `BehaviorList.tsx` shows Restore on every archived step, even under an archived
  routine; `setBehaviorActive` refuses it. Fix: hide it there or say the routine comes
  first. Shared component, so web and Mac.
- **B25.** The planner knows the Occurrence is protected but still offers the deleting
  answer, which `resolveReviewedAccountSync` always refuses.
- **B26.** Each store re-points future Occurrences at its own configuration event, and the
  merge treats each as an independent conflict.

## Not bugs

- The web's Completed auto-stop of a timer an offline Mac also stopped opens one ordinary
  review row that resolves either way.
- "Configuration event plan does not match behavior state" on web creates came from the
  simulator posting weekdays out of week order; the form never does. Fixed in the simulator.
- Linux only: Ubuntu keeps backward-compatible zone names such as `Asia/Calcutta` in
  `tzdata-legacy`; macOS ships them. Runs on Linux set `TZDIR` (see `docs/OPERATIONS.md`).
- "The hosted account changed during synchronization." is the server's optimistic check
  when another write lands between a Mac's read and its apply; the next automatic retry
  succeeds.
- "An invalid response was received from the upstream server" (two seeds) was the local
  Kong gateway's 502 when PostgREST closed a kept-alive connection; it is not Cadence code.
- "Restore the parent Behavior first." on a step whose routine is archived is the intended
  guard; offering the button there is B39.

## Limits

- Replays are deterministic for most seeds; a few differ because ids the server generates
  feed later choices.
- Hevy completions run only on seeds anchored to the last 30 real days, because the server
  checks the real clock.
- The simulator calls the same services and local actions the screens call; it does not
  click through React. The stale-review finding (B15) was confirmed by reading
  `product.tsx` and by a function-level repro.
- No real Mac, Keychain, notarized build or hosted database was used.
- A first campaign was discarded: a simulator bug kept the clock from moving during the
  week, so it never crossed a day boundary. The bugs it found were each reproduced on their
  own, but its numbers are not reported. The simulator now fails a seed whose clock falls
  behind its schedule.
- A seed that hits B29 stops at the first request the server never answers (20 s), since
  every later request would wait on the same retry loop. Six seeds stopped this way.
- Seed 146 ended early in the campaign when B1 broke Mac B's first screen load after
  linking; the simulator now records that and continues, and a replay attributes the seed
  to known bugs.
