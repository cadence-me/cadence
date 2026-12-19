# Ticket 410: incremental (delta) account sync

Status: design for review (Ticket 410, step A), revised December 13, 2026 after three
adversarial reviews and a completeness review (§12). No product code and no migration have been written. Decision D40
is drafted in §10 for the orchestrator to record in `docs/DECISIONS.md`. The owner questions
are in §11.

Today every account sync round reads the whole account
(`read_account_sync_snapshot`). It merges that with the whole local store in the pure
resolver (`resolveAccountSync` in `packages/core/src/resolvers/account-sync.resolver.ts`).
It then writes the plan to both sides: `apply_account_sync_plan` on hosted and `sync_apply.rs`
on the Mac. The round costs what the account costs. This design makes a round cost what the
changes since the device's last sync cost. The full path stays for first link, restore,
published Macs, conflict review and every fallback.

Terms used below:

- **B** is the saved baseline: the account as both sides last agreed it.
- **L** is the device's rows. **H** is hosted's rows.
- A **key** is `(kind, id)`, exactly as `account_sync_snapshot()` emits it, both as text.
  The profile's key is `('profile', 'profile')`.
- **K** is a hosted cursor (a change sequence number).
- **r** is the local change-log mark of one round: the log's largest `seq` when the round
  read the local rows.
- **W** is the working set of keys that one delta round reads and plans.
- **same** is the resolver's row comparison (`same()` in the resolver) on normalized rows: it
  drops `updated_at` and reads pre-travel configuration events in the canonical shape
  (`sameShape`). The **row hash** (§5.6) hashes the normalized row minus `updated_at` only, so
  equal row hashes imply same; the converse does not hold.
- A **local value** is a local row composed into its entity value by TypeScript (§5.7).

## 1. Measurements (December 10–13, 2026)

Setup:

- Machine: AMD Ryzen 5 7600X (12 threads), Linux, Node 24, local Supabase via
  `npm run local` (PostgreSQL 17.6).
- The Mac store was the contract-test binary of `crates/cadence-local-store`, a debug build,
  driven by `packages/local-runtime` through the same ports the Mac uses.
- The chaos stack was busy with a `sync-chaos.mjs` campaign. No shared stack was reset.

**Fixture.** No 18,000-entity, one-year fixture existed, so one was built for this
measurement:

1. Seed the account: `npm run local -- seed --account delta-bench --fresh --scenario history`.
2. Grow it with a SQL script in one transaction under `session_replication_role = replica`.
   The script clones 8 top-level Behaviors with their schedules, slots, definition events
   and configuration events, which makes 20 Behaviors. It then bulk-inserts a year of
   Occurrences (one per slot per day, 60% Completed, 15% Not Completed, the rest
   Unresolved). It adds status events for the marked ones, 3,988 reminders,
   423 time sessions and 62 day notes.

The result has **17,749 entities**:

| Kind | Rows |
|---|---|
| Occurrences | 7,613 |
| Status events | 5,552 |
| Reminders | 3,988 |
| Time sessions | 423 |
| Day notes | 62 |
| Behaviors, schedules, slots, definition events, configuration events | 20 each |
| Categories | 8 |

W4-C turns this into a committed seed scenario, `npm run local -- seed --scenario year`
(`scripts/local/seed.mjs`, `SEED_SCENARIOS`). It must go through the product writers or keep
the replica-mode insert. If it keeps the replica-mode insert, it must call
`cadence_private.account_sync_force_resync(user_id)` afterwards (§2.1), because replica mode
skips the change-index triggers. W4-C also builds the two "doubled" variants the benchmark
needs (§8.5): two years of history, and twice the Behaviors with weekly edits.

**Today's full path:**

| Measure | Value |
|---|---|
| Snapshot as JSON | 11.4 MB (12,070,769 bytes on the wire) |
| `read_account_sync_snapshot` wall time | 1.56–1.94 s (median about 1.6 s); 1.43–1.51 s inside Postgres |
| `resolveAccountSync` on 17.7k entities | about 4.9 s with JIT; 24.3 s with `node --jitless` (the iPhone has no JIT) |
| `accountSyncFingerprint` alone | about 0.88 s |
| Apply with no writes | about 1.64 s |
| Apply with 20 writes (10 marks) | 3.03 s; 21 KB request, **11.4 MB reply** |
| **Full Mac round, nothing changed** | **12.4–12.5 s** |
| First link (hydrate) | 16.2 s, of which `applyFirstLinkAccountSync` is 4.27 s |

Breakdown of the 12.4 s round:

| Step | Time |
|---|---|
| Read | 1.55 s |
| Apply | 1.6 s (12 MB reply) |
| `readImportSnapshot` | 0.56 s |
| `auth_account_sync_context` | 0.24 s |
| `validateAccountSyncSnapshot` | 0.30 s |
| `auth_complete_account_sync` | 0.36 s (rewrites the 12 MB `baseline_json`) |
| JavaScript planning, fingerprints and JSON parsing | about 7.8 s |

The round is already close to `ACCOUNT_SYNC_TIME_LIMIT_MS` (30 s) once a slower machine or
`--jitless` is involved. The iOS plan's M5 numbers (3.7 s JIT, 40.9 s no-JIT for the
planner, `docs/ios-plan/04-accounts-sync-offline.md` §5.2) are consistent with these.

**Delta prototype on the same account.** One day of change: 10 marks on the device and
10 marks on the web.

| Measure | Value |
|---|---|
| Working set W after the closure in §4 | 116–123 rows |
| Planner on W | 32–42 ms with JIT; 160 ms jitless |
| Writes compared with the full plan | identical |
| Change-index statement trigger (temporary tables, rolled back), 7,613-row insert | 5.7 → 34.6 ms (about 4 µs per row) |
| Same trigger, 20-row update | +0.5 ms |
| Delta page of 60 rows, projected | 3.1 ms; index scan 0.018 ms |

The trigger figures are for the first draft's statement-time sequence assignment. The
revised design (§2.1) stages keys at statement time and assigns the sequence at commit, so
W1 measures the trigger again (§8.5); the expected cost is about twice the figure above.

The working-set planner first failed with "references missing behavior … read a complete
graph": the routine parent was not in W. That failure is the evidence for closure rule R1
below. It also shows that the resolver itself detects an incomplete working set.

**Pre-existing gap.** On `main`, the following fails with "The public relation inventory
differs from the audited registry":

```sh
npm run -s local -- exec -- node scripts/audit-public-database.mjs
```

The registry lacks the account sync relations and functions (`read_account_sync_snapshot`,
`apply_account_sync_plan`, `account_sync_apply_receipts` and others). W1 fixes the registry
while adding the new relations (§8).

### 1.1 Measured after the build (Ticket 410 Part D, December 13, 2026)

Same machine and local stack as §1. The benchmark is `tests/account-sync-delta.bench.ts`
(docs/OPERATIONS.md, "Local self-verification"). One Mac (the contract binary's store, a
debug build, driven through the Mac's ports by `packages/local-runtime`) and the web share a
seeded account. The web side uses the product services; the hosted horizon run is the cron's
own call (`ensureUserOccurrencesFresh` with reminder planning). Each run reseeds the account,
links the Mac (hydrate), then plays days without syncing and syncs once per day. Hosted plans
come from `auto_explain` (ANALYZE, BUFFERS) in a rolled-back transaction outside the timed
rounds. The no-JIT run is a forked worker under `node --jitless`.

**Fixtures** (`npm run local -- seed --scenario …`, rows D2-2 and D2-3 of §12):

| Scenario | Entities | Snapshot JSON | Seed time |
|---|---|---|---|
| `year` | 17,731 (occurrence 7,781; status event 5,522; reminder 3,847; time session 404; day note 62; 20 Behaviors, 24 slots) | 10.9 MB | 12 s |
| `year-2x-history` | 33,534 (two years) | 20.7 MB | 25 s |
| `year-2x-behaviors` | 40,970 (40 Behaviors; 1,887 weekly edits: 1,927 definition events, 484 configuration events) | 26.4 MB | 42 s |

**A day.** The hosted horizon run and the Mac's generation for the day, the reminder cron's
"sent" updates due that day, 10 web marks and 10 Mac marks (different Behaviors, so no
conflict), and one schedule edit: a simple Behavior's first time moves 5 minutes later, on
the web or the Mac in turn. In the runs measured below a side looked back only six days for
open Occurrences, and from the fourth day some days held fewer marks: on `year` the median
rounds (days 4 and 5) held 10 web and 8–9 Mac marks and later days 9 web and 7–8 Mac, on
`year-2x-history` days 4 and 5 held 10 web and 7–8 Mac (`year-2x-behaviors` always held 10
and 10). A side now looks back over the year and the benchmark reports a day with fewer than 10
marks a side as a failed target; the figures below were not measured again (row D2-8 of §12).

**`year`, with JIT and jitless** (medians of five one-day rounds; the time is the whole
`synchronizeAccount` call):

| Round | JIT | jitless | \|W\| | R0 (share) | Largest read | Apply request / reply |
|---|---|---|---|---|---|---|
| First link (hydrate) | 22.3 s | 47.4 s | – | – | 10.9 MB | – |
| First round after the first link (a web mark and a Mac day note made during the link) | 1.73 s | 4.17 s | 119 | 114 (96%) | 1.7 KB | 7.6 KB / 0.5 KB |
| Full round, nothing changed | 15.8 s | 45.0 s | – | – | 11.5 MB | 0.6 KB / 11.5 MB |
| **One-day delta** | **770 ms** (509–1,086) | **1,399 ms** (1,220–1,654) | 353–506 | 115–119 (23–34%) | 81 KB | ≤ 147 KB / ≤ 77 KB |
| One-day delta without the schedule edit | 350–385 ms | 931–950 ms | 249–286 | 119 (42–48%) | 25 KB | 52 KB / 29 KB |
| One-day delta with the daily audits due | 2.69 s | 5.89 s | 558 | 121 (22%) | 35 KB | 168 KB / 81 KB |
| 35-day catch-up (one schedule edit) | 10.1 s | 23.0 s | 5,145–5,221 | 122 (2%) | 1.08–1.18 MB (one page, 1,754–1,922 rows) | 1.0 MB / 0.5 MB |
| The round after the catch-up (nothing changed, digest audit due) | 2.50 s | 3.90 s | – | – | 0.2 KB | – |

After every run both sides held the same rows (0 of 19,806 to 19,906 keys differ). The
first round after a link and the audit-due round pay the local log audit
(`readImportSnapshot`, 0.7 s, plus the comparison in JavaScript); the round after the
catch-up pays the hosted digest audit, all of it `read_account_sync_digest` (2.45 s inside
Postgres). Both run at most once a day (§5.6).

**Before D2-1** (same harness, JIT): the one-day delta with the schedule edit took 1.82 s
and 2.47 s, with |W| 1,562 and 1,807. R0 was 7% of W. R3b brought the moved slot into its
own group and applied R3 to it, which pulled the slot's whole year into W (about 388
Occurrences with their status events, reminders, time sessions and completion place label
keys). D2-1 narrows R3b to groups where `oneSlotPerStartTime` can drop a slot.

**Doubled fixtures** (JIT, one-day delta, medians):

| Fixture | Time | \|W\| | R0 (share) | Full round | First link | Target (≤ ×1.2) |
|---|---|---|---|---|---|---|
| `year` | 770 ms | 460 | 118 (25%) | 15.8 s | 22.3 s | – |
| `year-2x-history` | 681 ms (×0.88) | 453 (×0.98) | 118 (26%) | 30.2 s | 43.9 s | **met** |
| `year-2x-behaviors` | 3,670 ms (×4.77) | 2,953 (×6.42) | 2,559 (87%) | 40.4 s | 58.2 s | **missed** |

The miss is R0 (§4.2): it holds every definition and configuration event of the account, and
those grow with each Behavior edit, not with the account's size. A year of weekly edits on 40
Behaviors makes R0 2,557 rows; each round reads them by kind from the store, sends them as
baseline rows, and the apply projects them in step 2. Not fixed here; the proposal is row
D2-5 of §12. Part E narrowed R0; its measurements are §1.2.

**Hosted** (`auto_explain`, local stack, all buffers already in cache):

| Statement | `year` | `year-2x-history` | `year-2x-behaviors` |
|---|---|---|---|
| `read_account_sync_changes`, one-day page (about 105 rows) | 23.7–29.3 ms, shared hit about 3,400, about 295 nested statements | 26.1 ms | 22.7 ms |
| `apply_account_sync_plan`, delta, the whole call (the advisory lock is taken right after the request fingerprint and held to commit, so this is the lock window) | 185–234 ms (381–384 keys), shared hit about 11,000 | 212 ms (386 keys) | 1,461 ms (2,900 keys) |
| Step 2 (head and W projected in one statement) | 45–56 ms, shared hit about 2,900 | 54 ms | 584 ms |
| Step 5 (W projected after the writes) | 60.5 ms, shared hit 436 | – | – |

The slowest statements of the read are the page's change rows (9–12 ms), the row hashes
(7–10 ms) and the canonical JSON (7–8 ms). Step 5 is a PL/pgSQL assignment, which
`auto_explain` does not log; the figure is the same expression run right after the call in
the same transaction.

**Targets of §8.5.** The one-day delta on `year`: 770 ms with JIT (target 1 s) and 1.4 s
jitless (target 3 s), **met**. No read or reply above 1 MB in a one-day round (largest
93 KB on any fixture): **met**. Growth on `year-2x-history`: **met**. Growth on
`year-2x-behaviors`: **missed** (×4.8 time, ×6.4 |W|), because of R0. The 35-day catch-up is
not a one-day round, but its single read page (1.1–1.2 MB) and apply request (1.0 MB) are
above 1 MB (row D2-6).

### 1.2 Measured after narrowing R0 (Ticket 410 Part E, December 13, 2026)

Same harness and machine as §1.1, on the local stack, with R0 narrowed to the definition set
and R7 (§4.2, rows E1 to E6 of §12). Another agent's sync simulator ran on the machine during
these runs, so the times are noisier than §1.1's; |W| does not depend on load. Medians of five
one-day rounds; the schedule edit is on the Mac on days 2 and 4 and on the web on days 1, 3
and 5.

| Fixture | JIT | jitless | \|W\| | R0 (share) | Behavior history in W | Before part E (JIT, \|W\|) |
|---|---|---|---|---|---|---|
| `year` | 645 ms (499–747) | 1,713 ms (1,162–1,840) | 438 (333–487) | 74 (15–22%) | 20–22 current configuration events (R1); 1 definition event on Mac-edit days | 770 ms, 460 |
| `year-2x-history` | 734 ms (×1.14) | 1,202 ms (×0.70) | 435 (×0.99) | 74 | as `year` | 681 ms, 453 |
| `year-2x-behaviors` | 938 ms (×1.45) | 1,615 ms (×0.94) | 646 (×1.47) | 145 (20–27%) | 41 current configuration events (R1); on Mac-edit days the edited Behavior's 52 definition and 13 configuration events (R7) | 3,670 ms (×4.77), 2,953 (×6.42) |

R0 is now 74 rows on the 20-Behavior fixtures (it counted every history row before, 115–119)
and 145 on `year-2x-behaviors` (2,559 before). The other rounds of `year` (JIT): full round
16.6 s, first link 22.9 s, 35-day catch-up 11.5 s with |W| 5,632, the first round after the
link 1.7 s with |W| 99, the audit-due round 2.5 s. Jitless: full round 45.7 s, first link
43.2 s, catch-up 19.9 s. Every run converged (0 keys differ). On hosted, the delta apply on
`year-2x-behaviors` takes 296 ms for 526 working keys (1,461 ms for 2,900 before), step 2
67 ms (584 ms before); `year` is unchanged at 191 ms.

**Targets of §8.5.** `year`: 645 ms with JIT and 1.7 s jitless, **met**; no one-day read or
reply above 1 MB (largest 94 KB), **met**. `year-2x-history`: **met**. `year-2x-behaviors`:
jitless time ×0.94 **met**, JIT time ×1.45 and |W| ×1.47 (×1.48 jitless) **still missed**, but
no longer because of history (row E4 of §12): on that fixture a day itself is larger. The
fixture doubles the Behaviors, so the day's generation on the Mac and on hosted makes about
twice the Occurrences (each brings its completion place label key and reminders), and the
definition set holds twice the Behaviors, schedules, slots and current configuration events.
The rounds without the schedule edit, which bring no Behavior history at all, grow the same
way: |W| 274 and 237 on `year`, 460 and 400 on `year-2x-behaviors` (×1.68). What R7 adds is the
edited Behavior's own history on the days the Mac edits it, 65 rows of 642–664.

## 2. Hosted: the change index and the delta read

### 2.1 Change index

All tables are private, in `cadence_private`, and not exposed through the Data API (grants
in §2.4).

```sql
account_sync_heads(user_id uuid primary key references public.profiles(id) on delete cascade,
  epoch uuid not null default gen_random_uuid(),
  seq bigint not null default 0, last_xact xid8, floor bigint not null default 0)
account_sync_changes(user_id uuid references account_sync_heads(user_id) on delete cascade,
  kind text, entity_id text, seq bigint not null,
  deleted boolean not null, changed_at timestamptz not null default now(),
  primary key (user_id, kind, entity_id))
create index on account_sync_changes (user_id, seq);
create index on account_sync_changes (changed_at) where deleted;
-- Per-transaction staging. UNLOGGED: it only ever holds rows of transactions in flight.
account_sync_pending(xact xid8 primary key, gen integer not null)
account_sync_staged_keys(xact xid8, user_id uuid, kind text, entity_id text,
  deleted boolean not null, primary key (xact, user_id, kind, entity_id))
```

**Keys.** `kind` and `entity_id` are the snapshot's own text values, so `note_shortcut_state`
(`'global'`, `'day_notes'`, a Behavior id as text), `place_label_settings`
(`'place_labels'`) and `place_marker` (`'home'`, `'saved_place:<key>'`) fit. `profiles`
(timezone) and `travel_settings` both record `('profile', 'profile')`. The table tracks the
contract's **25 kinds** (`ACCOUNT_SYNC_KIND_NAMES`): 24 tables named by the contract's
`table` field, plus the profile from two tables.

**Heads always exist with a profile.** Migration A inserts one head per existing profile
(`insert … select id from public.profiles on conflict do nothing`: one row per user, no scan
of entity tables). An `AFTER INSERT` row trigger on `profiles` creates the head of a new
account. Deleting the profile removes the head and its change rows through the two foreign
keys above. So the STABLE readers only ever read a head, and a missing head means the
account is gone.

**Account deletion is order-independent.** Deleting `auth.users` cascades to `profiles` and
to every synced table (each references `auth.users(id)` or `profiles(id)` `on delete
cascade`), in RI-trigger order. A child cascade
can stage keys while the head still exists. The commit-time step (below) writes change rows
only for users whose head it locked, an inner join of the staged keys with
`account_sync_heads … for update`. It then deletes every staged key of the transaction,
whatever the user. So no change row survives the deletion, in any cascade order, and no
foreign-key error can abort it.

**What a change row means.** There is one row per key, holding the latest change. The
commit-time upsert overwrites `seq`, `deleted` and `changed_at`.

**Statement time: staging.** Statement-level `AFTER INSERT`, `AFTER UPDATE` and
`AFTER DELETE` triggers on every synced table use transition tables
(`REFERENCING NEW TABLE … OLD TABLE`). For each statement they:

1. Stage each affected key in `account_sync_staged_keys` for `pg_current_xact_id()`:
   an insert stages `deleted = false`; a delete stages `deleted = true`; an update stages
   the key when `to_jsonb(OLD) - noise IS DISTINCT FROM to_jsonb(NEW) - noise`. On conflict
   the later statement's `deleted` wins, so the staged value is the transaction's last word.
2. Skip users with no head (no profile).
3. Upsert the transaction's `account_sync_pending` row with `gen = gen + 1`. Each insert or
   update of that row queues one deferred event (below).

`noise` is a per-table list of columns that no contract projects (for example the
non-timezone columns of `profiles`). It can only make the trigger skip an update, so a
SQL test (§8.5) updates every column of every synced table, one at a time, and fails if
`account_sync_snapshot()` changed while no key was staged. An omission from `noise` only
over-reports, which costs a device an unchanged row.

A row that **leaves the synced set without being deleted** is staged as an update. The
read in §2.2 projects it to `null` for the reader's contract.

**Commit time: the sequence.** `account_sync_pending` carries a constraint trigger,
`AFTER INSERT OR UPDATE … DEFERRABLE INITIALLY DEFERRED FOR EACH ROW`. When an event fires:

1. If `NEW.gen` is not the row's current `gen`, it returns: a later event will do the work.
   So the work runs at the transaction's **last** queued event, after every product
   deferred trigger queued by a synced statement (`verify_behavior_routine` and the
   deferred foreign keys).
2. It locks the heads of every staged user at once,
   `select … from account_sync_heads where user_id = any(…) order by user_id for update`.
   A user with no head (deleted in this transaction) has no row here.
3. For each locked head it sets
   `seq = case when last_xact = pg_current_xact_id() then seq else seq + 1 end, last_xact = pg_current_xact_id()`.
4. It upserts the change rows from the staged keys **joined to the locked heads**, with that
   seq and `changed_at = now()`, then deletes all of the transaction's staged keys and its
   pending row.

A deferred trigger that writes a synced row after step 4 stages new keys and re-creates the
pending row, which queues one more event; it reuses the same seq through `last_xact`.
Rolling back to a savepoint discards that savepoint's staged rows and queued events.

The consequences:

- **One seq per transaction per user.** The head stays locked until commit, so two
  transactions writing the same user serialize at the head, and **commit order equals seq
  order**. Postgres makes a commit visible before it releases its locks, so a reader snapshot
  that sees seq n sees every seq below n. Server time and device clocks play no part.
- **No new lock cycle.** A transaction takes heads only in its last deferred event, after all
  of its row work, and while it holds them it only writes change rows (which no one touches
  without the head). A transaction waiting for a head can hold row locks, but the holder
  never waits for a row lock. Heads are taken in `user_id` order, so multi-user transactions
  (`archive_due_behaviors` handles up to 100 users per transaction; the place-label purge
  deletes across accounts in one statement) cannot deadlock each other either. **Rule:** no
  other code takes a head lock early; `force_resync` and the purge update heads in short
  transactions that hold no other lock first. A deferred check queued by a later write to an
  unsynced table could still fire after the sequence; W1 lists the deferred constraints on
  unsynced tables and confirms none takes a row lock another writer can hold.
- **Cost.** Heads are held only for the commit phase. Writers no longer wait for each other
  from their first synced write. W1 measures the staging and commit cost (§8.5).
- **No writer changes.** Web Server Actions, the MCP server, BehaviorLog imports and restore,
  the occurrence and reminder crons and `apply_account_sync_plan` all write through ordinary
  SQL, so the triggers see them all.

**Cross-row visibility.** A contract's row rule can hide a row depending on another row
(today `project_account_sync_snapshot` and `account_sync_hidden_guess_dismissals` hide guess
dismissals from older contracts by the `place_label_settings` entity). Migration B adds a
registry, `account_sync_rule_controls(rule text, controlling_kind text, dependent_kind text)`.
A staged change to a controlling kind also stages every row of the user's dependent kinds.
A SQL test fails if a rule in `account_sync_contract_row_rules` has no registry row and is
not declared row-local. No rule applies to a contract-15 reader today, because 15 is
current; the registry matters from contract 16.

**Maintenance that bypasses triggers or changes the projection** must be followed by
`cadence_private.account_sync_force_resync(user_id)` or `…_force_resync_all()`. Each sets
`epoch = gen_random_uuid()` and `floor = seq`, so every device does one full round. This
covers:

- writes under `session_replication_role = replica` or with triggers disabled (the
  repository has none today); `TRUNCATE` is never used on product tables;
- a restore from a database backup or point-in-time recovery: a **mandatory** runbook step,
  because new writes after a restore reuse sequence numbers above the restored head, and
  `p_after > head` (§2.2) catches a stale cursor only until the head passes it again;
- a migration that changes projected output for an existing contract without a data write:
  changes to `account_sync_snapshot()`, `normalize_account_sync_row`,
  `project_account_sync_snapshot`, `account_sync_project_rows`, the per-kind exclusions, the
  registry tables (`account_sync_contract_additions`, `…_contract_rows`, `…_row_rules`), or
  DDL that rewrites or defaults a synced column. Such a migration ends with
  `select cadence_private.account_sync_force_resync_all();` or bumps the contract. A check
  (§8.2) fails a migration that touches those names without the call or an explicit
  `-- account-sync-projection: unchanged (<reason>)` line.

Data migrations that update synced rows are ordinary writes: they stage and mark every row
they touch, and a large one sends every device to one full round (§5.5). Migrations that
touch many users batch per user in separate transactions where they can.

**Trigger count.** Postgres allows transition tables only on a trigger for a single event,
so each of the **26 tables** (the 24 kind tables, `profiles` and `travel_settings`) gets three
statement triggers: 78 in all. Add the `AFTER INSERT` row trigger on `profiles` and the
constraint trigger on `account_sync_pending`: 80 triggers. Migration A sets
`set local lock_timeout = '5s'` like other migrations, because creating them takes
`SHARE ROW EXCLUSIVE` on each table. `docs/SUPABASE_WORKFLOW.md` gains these rules.

### 2.2 `public.read_account_sync_changes`

```sql
read_account_sync_changes(p_contract int, p_epoch uuid, p_after bigint, p_max_rows int default 2000)
  returns jsonb  -- SECURITY INVOKER, STABLE, search_path '', statement_timeout 25s
```

**One snapshot.** The function is STABLE, so every statement in it uses the calling query's
snapshot. It reads the caller's head, then the change rows `seq > p_after` in seq order.

**Projection.** It projects the page's rows with the **same code the full snapshot uses**.
W1 factors the per-kind row projection out of `account_sync_snapshot()` into
`cadence_private.account_sync_project_rows(kind text, ids text[])` (INVOKER, `auth.uid()`,
no user parameter). The delta read builds a snapshot-shaped object from the page's rows plus
the controlling rows its contract's registered rules need, runs the same
`project_account_sync_snapshot(…, p_contract)`, and drops the controlling rows that are not
in the page. So the full path and the delta path cannot drift apart.

**What a reader never sees.** Change rows of a kind, or of a fixed row
(`account_sync_contract_rows`), that `p_contract` does not know are **omitted**, because the
reader never held them. A row a data-dependent row rule hides is sent as `value: null`.

**Contract checks.** It refuses below the writer floor with the existing 22023 message,
"Update Cadence before synchronizing account data.". It also refuses any contract below 15.

**Reply:**

```json
{ "schemaVersion": 1, "userId": "…", "contract": 15,
  "status": "ok" | "resync_required" | "too_large" | "no_profile",
  "epoch": "…", "head": 123, "floor": 0, "nextCursor": 118, "complete": false,
  "remaining": 412,
  "changes": [ { "kind": "occurrence", "id": "…", "seq": 117, "value": { … } | null } ] }
```

- `value: null` is a **tombstone**: the row was deleted, or a row rule hides it from this
  contract. A tombstone for a key the device's baseline lacks changes nothing.
- `resync_required` means one of three things: `p_epoch` differs, `p_after < floor`, or
  `p_after > head` (the hosted data went back in time).
- `no_profile` means the account is gone (no profile, so no head) (§7).
- `remaining` is the number of change rows after this page, counted up to 20,001. The client
  can decide on its first page whether to fall back to full (§5.5).

**Paging and bounds.**

- `p_max_rows` is clamped to 1–5,000.
- A page never splits a seq group, so a page always ends at the end of a transaction.
- A single transaction larger than 10,000 rows, or a page larger than 16 MiB, returns
  `too_large`.
- The client keeps reading pages until `complete`. Each page is its own snapshot. A key that
  changes again between pages gets a higher seq, so a later page returns it again.
- The union of the pages, where a later page wins, therefore equals the account at the last
  page's snapshot for every key changed after `p_after`. The new cursor is that page's
  `head`.

### 2.3 Tombstone retention

- `public.purge_account_sync_tombstones(p_max_users int default 100)` deletes change rows
  with `deleted = true` and `changed_at` older than **90 days**, for at most `p_max_users`
  users per call, in `user_id` order, using the partial index on `changed_at`. For each user
  it raises `floor` to the highest purged seq.
- The repository has no pg_cron. The existing daily maintenance route
  (`app/api/occurrences/sync/route.ts`, which already runs `runPlaceLabelMaintenance` with
  the service-role client) calls it in a loop until it purges nothing, through a new
  `lib/services` function.
- A device whose cursor is below `floor` gets `resync_required` and runs one full round.
- Live rows' change entries are never purged: one row per live entity, about 18k rows for the
  measured account.
- Tombstones hold ids only, never content (owner question 1).

### 2.4 RLS, grants and smoke lists

**Tables** (`account_sync_heads`, `account_sync_changes`, `account_sync_pending`,
`account_sync_staged_keys`, `account_sync_rule_controls`):

- RLS is enabled. Heads and changes get one `select` policy each:
  `user_id = (select auth.uid())`, and `grant select … to authenticated`, so the INVOKER read
  can see them. `authenticated` already has `usage` on `cadence_private` (migration
  `20260717161342`).
- The staging tables and the rule registry get no policy and no grant: only the SECURITY
  DEFINER trigger functions touch them (the registry is read by INVOKER code, so it gets
  `grant select … to authenticated` with a `using (true)` policy).
- No grant to `anon` and no write grant to any API role.
- `cadence_private` is not an exposed schema, so no table enters `PUBLIC_DATA_API_RELATIONS`.

**INVOKER helpers** on the read path (`account_sync_project_rows`, and every helper the
INVOKER readers call): `revoke all … from public, anon, service_role`, then
`grant execute … to authenticated`, the convention of `20261027120000` and `20261126250000`.
They take no user parameter and read through RLS.

**DEFINER functions** (the trigger functions, `account_sync_force_resync`,
`…_force_resync_all`, `purge_account_sync_tombstones`): `security definer`,
`set search_path = ''`, `revoke all … from public, anon, authenticated, service_role`. The
purge alone then gets `grant execute … to service_role`.

**Public functions:**

- `read_account_sync_changes`, `read_account_sync_digest`: `revoke all … from public, anon`,
  then `grant execute … to authenticated`. Both enter **`PUBLIC_AUTHENTICATED_FUNCTIONS`** in
  `scripts/supabase-rls-smoke.mjs` and the audited registry in
  `scripts/audit-public-database.mjs`. The smoke checks that anonymous execute is refused and
  that user A's call returns only A's rows.
- `purge_account_sync_tombstones`: enters the audited registry as service-role only. The
  smoke checks that `anon` and `authenticated` are refused.
- `apply_account_sync_plan` keeps its grants. `account_sync_apply_receipts` gains columns
  only (§3.2), so its policy is unchanged.

## 3. The delta apply

### 3.1 The full path at contract 15

At contract 15, two replies gain a key. The key is added only in the contract-15 wrappers,
never inside `account_sync_snapshot()`, so replies below 15 never carry it (the published
Mac readers are strict, `docs/plans/2026-10-27-sync-compatibility.md` A.5):

- `read_account_sync_snapshot(15)` adds `"cursor": {"epoch", "seq"}`, read from the head in
  the same STABLE function, so in the same snapshot as the rows.
- The full apply reply at 15 adds `cursor`. After its writes the apply reads the head and
  the snapshot **in one statement, before the deferred triggers run**, checks
  `mergedFingerprint` against that snapshot exactly as contracts 8 to 14 do, and replies with
  it. Then it runs `set constraints all immediate`, so the deferred triggers and the
  sequence (§2.1) run. If the transaction took a seq `s`, `s` is that head plus one (nothing
  else committed in between) and every key of `s` projects as in the reply, the cursor is
  `s`; otherwise the cursor is the head the statement read, which the reply already includes,
  and the device's next delta read carries `s`'s rows as changes. A deferred product trigger
  can write a synced row the merge does not hold (`verify_behavior_routine` fills a parent's
  default shared times); a check after the triggers refused every retry of such a round (§12
  I18). If the transaction took no seq, the snapshot and the head are read in one statement.
- **A replayed full receipt.** The full apply stores only `result_json = {"status":"applied"}`
  and, on replay, re-projects the current snapshot and refuses unless its fingerprint equals
  `result_fingerprint` (`apply_account_sync_plan`, as of `20261027221625`). Writers outside
  sync do not take the advisory lock, so at 15 the replay reads the head and the re-projected
  snapshot **in one statement**:
  `select h.epoch, h.seq, cadence_private.project_account_sync_snapshot(cadence_private.account_sync_snapshot(), 15) from cadence_private.account_sync_heads h where h.user_id = current_user_id`.
  The reply's cursor is that head, so it matches the snapshot it is sent with, even when the
  head moved after the receipt through writes the fingerprint ignores (`updated_at` only).
  Receipts stay as they are; no cursor is stored for a full apply.

Every completed full round at 15 leaves the device with a baseline and a cursor that agree
in the sense of I1 (§5.2): the baseline is hosted at the cursor, except that when the cursor
is the head below the apply's own seq `s`, the keys of `s` may differ from hosted at the
cursor: they hold the apply's own writes as written, before the deferred triggers (a row only
a trigger wrote keeps its value at the head; a row a trigger rewrote keeps the value the apply
wrote). Their change rows lie after the cursor, so the next delta read carries their committed
values and restores exact agreement (§12 I18).

### 3.2 `apply_account_sync_plan` with `mode: "delta"`

This is the same function with the same lock (`pg_advisory_xact_lock` per user), the same
receipt table and the same shared write path in Ticket 402's apply order. The client calls
it **only when the plan has hosted writes**. A plan with none completes locally with the
read's head as its cursor (§5.2): the pages already hold hosted's rows at that head, and a
receipt per idle round would grow the receipts table without end.

**Payload:**

```json
{ "schemaVersion": 1, "contract": 15, "mode": "delta",
  "idempotencyKey": "…", "epoch": "…", "baseCursor": 118,
  "workingKeys": [["occurrence","…"], …],
  "baselineFingerprint": "fp(B_W)", "localFingerprint": "fp(L_W)",
  "hostedFingerprint": "fp(H_W)", "planFingerprint": "…",
  "plan": { "writes": [ … ], "mergedFingerprint": "fp(merged_W)", "conflicts": [] },
  "attemptedAt": "…" }
```

- `workingKeys` is sorted by `kind` then `id` in code-point order and has no duplicates; the
  server refuses any other order.
- `fp(X_W)` is the existing `accountSyncFingerprint` applied to a snapshot-shaped object that
  holds only the rows of W. The profile is always in W (R0). Postgres already computes the
  same canonical fingerprint for the full path's post-apply check, so both sides reuse that
  canonicalization.

**Server order:**

1. Look up the receipt by `(user_id, idempotency_key)`. A matching request fingerprint
   returns the stored reply. A different one raises, as today. The receipt check comes
   before every compare-and-set, so a lost reply can always be replayed.
2. Check the epoch. Then, **in one statement**, read the head and project the current rows of
   W:
   - `head.seq ≠ baseCursor` raises the existing "The hosted account changed during
     synchronization.";
   - `fp ≠ hostedFingerprint` means the change index missed a write; the error tells the
     client to set `force_full`.
3. Run the shared write path with `plan.writes`.
4. `set constraints all immediate`. The product deferred triggers and the commit-time
   sequence (§2.1) run now, after all of the apply's row work, so the apply takes its head
   here and its writes from deferred triggers are counted.
5. If the transaction took a seq `s`:
   - require `s = baseCursor + 1`, otherwise raise "The hosted account changed during
     synchronization.";
   - find **T**, the keys whose change row carries `s`, and require `T ⊆ workingKeys` (a
     cascade or trigger that reached outside W refuses the round);
   - require `fp(post-apply W rows) == mergedFingerprint`, otherwise raise "The hosted
     account changed during synchronization." with the force-full hint: a deferred product
     trigger wrote a working row the merge does not hold, and the full round (§3.1) checks
     the merge before the triggers (§12 I18).
   If it took none (every write was a no-op), `T` is empty and the cursor stays
   `baseCursor`.
6. Insert the receipt with the new columns `mode`, `base_cursor` and `result_cursor`
   (nullable; `mode` defaults to `'full'`; any check on `mode` is added `NOT VALID`, because
   the receipts table has no retention). `result_fingerprint` is `fp(post-apply W)`.
7. Reply, stored whole as `result_json` (small, because T ⊆ W); a delta replay returns it
   unchanged, because its cursor and rows describe hosted at `s`:

   ```ts
   type DeltaApplyReply = {
     status: "applied";
     fingerprint: string;                       // fp(post-apply W)
     cursor: { epoch: string; seq: number };    // s, or baseCursor when T is empty
     rows: { kind: AccountSyncEntityKind; id: string; value: Json | null }[];
   };
   ```

   `rows` holds **every key of T** exactly once, sorted like `workingKeys`, projected for
   contract 15. `value: null` means the apply deleted the row (or a row rule hides it); the
   device deletes that baseline row.

**Why this is enough.** Step 2 saw hosted at `baseCursor` and found W as the device planned
it. Every commit after that snapshot takes a seq of at least `baseCursor + 1` before the
apply takes its own, so `s = baseCursor + 1` proves no other transaction committed between
step 2 and the apply's commit. Hosted at `s` is then hosted at `baseCursor` with the apply's
own changes, and those changes are T ⊆ W. Outside W, hosted at `s` equals hosted at
`baseCursor`, which the device's baseline already holds (I1). The apply never takes the head
early, because a head held before row work would create the lock cycle §2.1 avoids.

**Idempotency key:**

```
sha256("contract:15:delta:" + accountLinkId + ":" + epoch + ":" + baseCursor + ":" + baselineToken
  + ":" + sha256(canonical workingKeys) + ":" + fp(B_W) + ":" + fp(L_W) + ":" + fp(H_W) + ":" + mergedFingerprint)
```

The key covers every part of the request fingerprint that the fingerprints miss: a key with
no row in any copy changes `workingKeys` but no fingerprint, and the baseline token
(§5.1) changes after every completed round. It is namespaced by contract and mode, so it
never collides with a full round's key.

### 3.3 The outbox: what the device sends

The Mac's `mutation_outbox` is operation-level, so it cannot list which entities differ from
the baseline. Migration 0035 adds an entity-level change log, `sync_local_changes` (§5.1).

- The device's local changes are the distinct keys in the log. Their current rows come from
  the store, and their baseline rows from `account_sync_baseline_rows`.
- The device does not send the log itself. It sends the plan's writes for hosted, exactly as
  today.
- `mutation_outbox.synced_at` keeps its meaning and is marked in the completing transaction
  for entries at or below `outboxHighWater`, as today.

### 3.4 Atomic cursor advance

- **Hosted:** data, receipt and head advance in the apply's one transaction.
- **Local:** writes, baseline rows, cursor, token, digest, log compaction, outbox marks and
  the journal clear all happen in one SQLite transaction,
  `auth_apply_account_sync_delta` (§5.3).
- A crash between the two commits is the journal's case (§5.4).

## 4. The merge

### 4.1 Rule: the resolver does not change meaning

`resolveAccountSync({ baseline, local, hosted })` runs unchanged on the restricted inputs
`B|W`, `L|W` and `H|W`. All of these hold exactly as they do in a full round, because every
row they read is in W:

- History-branch review (Ticket 405).
- The uniqueness pre-pass and twin unification (Tickets 405, 412).
- Routine-group atomicity and the group checks.
- Delete semantics (`applyDeleteSemantics`, B30/D39's rule for an Unresolved future
  Occurrence with no Note and no time session, the time-session presence check).
- Day-note collisions.
- Profile timezone following.
- Sort orders.
- Place-label invariants.

The only new core code is a pure working-set helper, `accountSyncWorkingSet` in
`packages/core/src/resolvers/account-sync-working-set.resolver.ts`. It computes W as a fixed
point through lookup ports, with no I/O of its own.

### 4.2 Working set W = closure(C)

**Seeds C:**

- Every key in the local change log (§5.1).
- The keys in the hosted delta.
- No day-note checkpoint keys: a **pending** day-note checkpoint at the start of a round (one
  `committedDayNoteCheckpoints` has not cleared) makes the round full, so `dayNoteRecovery`
  and `committedDayNoteCheckpoints` run only in full rounds, exactly as today.

No seeds: the round reads no rows, plans nothing and calls no apply, but it **stores the
read's head** as the cursor (`auth_advance_sync_cursor`, §5.3). The pages up to that head
held nothing this contract sees, so I1 holds at the head. Without this, from contract 16 on,
changes to omitted kinds or fixed rows would leave the cursor behind for good: every round
would rescan them, and the digest audit (which runs only when `head == cursor`) would never
run.

Then apply the following rules until nothing is added. "Any copy" means B, L or H.

| Rule | Brings in | Why (resolver code that reads it) |
|---|---|---|
| R0 definition set | Always: the profile, categories, behaviors, schedules, slots, note shortcut states, place label settings, place markers, Where dismissals, periods, Behavior source links, import runs (`ACCOUNT_SYNC_WORKING_SET_R0_KINDS`). Not the history kinds, definition and configuration events (part E, row E1 of §12): R1 brings every Behavior's current configuration event through `current_configuration_event_id`, and R7 the rest of a Behavior's history. 74 rows on `year` (§1.2) | `validateInputGraphs`, `mergeFieldGroups`, `followProfileTimezone`, `uniqueSortOrders`, group checks (`nestedGroupLeaders`, `unmirroredRoutines`, `archivedParentsWithNewSteps`), `retainNoteShortcutExclusions`, `oneSlotPerStartTime`, `configurationSnapshotOf` (the Behavior, its schedules and slots, for `withBehaviorHistory`'s configuration plans), `followKeptConfiguration` and `clearedMovedLineage` (a Behavior's current pointer) |
| R1 parents | Every parent named by the contract's `parents`, transitively | Graph validation ("read a complete graph"), measured in §1 |
| R2 Occurrence cluster | For an Occurrence in W: every row in any copy that references it. That covers status events, time sessions, reminders, interventions, completion place label, source matches, and moves that name it in any field. It also covers mappings by `local_id`, imported notes by `target_local_id`, and its **schedule-identity twins** in any copy, `(behavior_id, local_date, schedule_start_time, range identity)` for `origin = 'scheduled'`. Each twin brings in its own cluster | `referencedOrProtectedOccurrenceIds`, `protectedOccurrenceIds`, `unifyDataHoldingTwins`, `coalesceGeneratedOccurrences`, `historyBranches`, `compatibleInitialMarks`, `regeneratedTwin`, `regeneratedReminder`, `reconcileOccurrenceReminders`, `oneRunningSessionPerOccurrence`, `clearedMovedLineage`, `withoutOrphanReadOnlyRows`, D39 delete acceptance |
| R3 spine deletes | A spine row that is deleted, new or re-parented on one side brings in every row in any copy that references it, transitively. Example: schedule → its slots → their Occurrences → their clusters | `withoutGeneratedOccurrencesOfRemovedSchedules`, `applyDeleteSemantics` (slot or Occurrence missing), `detachedLikeTheAccount`, `followKeptConfiguration` |
| R3b slot moves | A slot that is new, or whose `behavior_schedule_id` or start time differs between any two copies, brings in every slot in any copy with the same schedule and the same start time as any of its versions, and R3 applies to each of them. When no other slot shares any of those (schedule, start time) pairs, nothing is added: the slot alone drops nothing (D2-1) | `oneSlotPerStartTime` can drop a slot neither side deleted and repoint its Occurrences |
| R4 same day | Day notes in any copy with the same `local_date` as a day note in W | `mergeDayNoteDateCollisions`, `day_notes_user_date_key` |
| R5 unique keys | For every unique key the database or the pre-pass enforces on a synced table, the rows in any copy sharing the key with a row in W. Example: `occurrence_source_matches_once_per_behavior` and the one-standing-completion index | Uniqueness pre-pass |
| R6 place labels | A change to `place_label_settings` brings in every row of the place-label kinds | `retainPlaceLabelInvariants` (disabling labels removes them all) |
| R7 Behavior history | Every definition and configuration event in any copy of a Behavior (a) whose local copy is not its baseline copy, or whose baseline copy has no `routine_schedule` (row E6); (b) with a version that is active, when the profile's timezone differs between copies; (c) whose routine names, in a version, a slot of an R3b group that holds more than one slot (a parent's `times[].slotId`, a follower's `slotIds`). Asked by `behavior_id` on both kinds, which are parent edges already in `ACCOUNT_SYNC_LOOKUP_FIELDS` | `withBehaviorHistory` writes a system event for a Behavior whose merged row differs from the account's copy; `historyStamp` stamps it one microsecond after the latest stamp among **all** the Behavior's events, and the event's id derives from the rows, so an event of that id already held is replaced. A Behavior's merged row differs from the account's only when the Mac changed it (a; one only the account changed merges as the account's copy, and `detachedLikeTheAccount` and `mergeFieldGroups` change only a Behavior both sides changed), when `followProfileTimezone` moves it to the merged zone (b; its own `historyStamp` also judges which stops already happened), or when `oneSlotPerStartTime` repoints its routine to a kept time (c) |

**Merge-induced spine changes.** After planning on W, the runtime checks the plan: if a
spine row's merged value matches neither L nor H (the merge itself deleted or changed it)
and rows outside W reference that row, the runtime adds those rows by R3 and plans again.
A second such expansion falls back to a full round. On hosted, a cascade that still escapes
W fails `T ⊆ W` (§3.2); locally, a trigger side effect outside W keeps its own log entry
(§5.2). `tests/sync-known-bugs.*` gains the two-slots-moved-to-one-time case.

**Where hosted rows come from.** No extra hosted read is needed:
`H|W = B|W ⊕ Δ_H|W`. Outside the delta, hosted equals the baseline by invariant I1 (§5.2).
The store answers lookups over B (`account_sync_baseline_rows`) and L (the local tables)
only, using the indexes in §5.1. Core evaluates the same lookups over the Δ_H rows it holds
in memory. A row that matches in H is either a B row (returned by the store, since "any copy"
includes B) or a Δ_H row (a seed), so the store never needs Δ_H. The exact interface is §4.5.

**R5 can be checked mechanically.** A SQL test lists every unique index on a synced table
from `pg_indexes`. It fails if `accountSyncWorkingSet` has no declared key for that index
(§8.5).

**R0 grows with account age.** Periods, Where dismissals, import runs and source links
accumulate slowly; definition and configuration events accumulate with every Behavior edit.
The benchmark (§8.5) found that R0 made the one-day round miss its growth target on the
"more Behaviors, weekly edits" fixture (row D2-5 of §12), so part E narrowed it (rows E1 to
E6, measured in §1.2): R0 keeps the definition set (profile, categories, behaviors, schedules, slots,
settings, markers and the other small spine kinds), R1 brings each Behavior's current
configuration event, and R7 brings the whole history of a Behavior whose merged row may
differ from the account's. "Per Behavior that is in W" narrows nothing, because R0 puts
every Behavior in W; "per Behavior that is a seed" (D2-5's proposal) misses the Behaviors a
merge rule changes, (b) and (c) of R7. Keeping only the latest definition event and the
current configuration event is not enough either: `historyStamp` reads the latest stamp
among all of a Behavior's events, and that can be a configuration event that is not current
(the side of a concurrent edit the merge did not keep) or a system event an earlier merge
stamped after the Behavior's `updated_at`. The equivalence test (§4.3) passes before and
after.

### 4.3 Proof obligation

**Claim.** Let W contain every key where B, L or H differ, and let W be closed under R0–R7.
Then:

1. `resolve(B,L,H)` restricted to W equals `resolve(B|W, L|W, H|W)`, including writes and
   conflicts.
2. Outside W, the full merge is the identity: B = L = H there (under same), and no rule reads
   a row outside W to decide a row inside it, or the other way round.

The seeds cover every differing key: L is not same as B only at log keys (I2, §5.2, with the
recheck at r of §4.5), and H differs from B only at delta keys (I1 plus the change index).
Keys where L and B differ but are same need no seed: the resolver treats them as unchanged.

**Delta ≡ full for any history.** The design discharges this four ways:

- **A property test in core** (`tests/account-sync-delta-equivalence.test.ts`). It generates
  histories with the simulator's operation generators, then compares the full resolver with
  `accountSyncWorkingSet` plus the resolver on W. Merged state, both write lists and
  conflicts must match.
- **The simulator** (§8.5) runs every campaign twice, full-only and delta-first, from the same
  seed. It asserts the same end state for every device and for hosted, and invariants I1 and
  I2 after every step.
- **The hosted property** `snapshot(K0) ⊕ delta(K0 → K1) == snapshot(K1)`, tested in SQL
  across random product writes.
- **At runtime**, any planner error on W ("read a complete graph", a missing reference), any
  `T ⊄ W` refusal, and any hosted fingerprint mismatch at step 2 sets `force_full` instead of
  retrying the delta.

### 4.4 What stays on the full path in a delta world

- **Conflict review.** A delta round that finds conflicts writes nothing and answers
  `conflict`, as `synchronize` does today. The review loop's `plan` and `answer` operations
  (`runAccountSyncRound`, `answerAccountSyncReview` in `packages/local-runtime/src/sync-loop.ts`)
  stay full: `plan` reads full inputs for the review, and `synchronizeReviewedAccount`
  re-reads full inputs and compares them with the reviewed full fingerprints, exactly as
  today. Only the automatic `synchronize` operation may run a delta round. While a review is
  open, each automatic round is a cheap delta followed by today's full `plan`.
- **Day-note checkpoints.** A delta plan that carries a `dayNoteCheckpoint` is not applied;
  the round reruns full, so the day-note checkpoint and `dayNoteRecovery` stay exactly as
  they are. Same-date day notes on two sides are rare.
- **Hosted product triggers that write synced rows.** Some product triggers write synced rows
  outside W during the delta apply, for example `supersede_moves_on_timezone_change`
  (`20261117105000`) inserts `occurrence_moves` and updates the Occurrences of a Behavior whose
  timezone changes, which a profile timezone change produces through `followProfileTimezone`.
  Such a round fails `T ⊆ W` (§3.2) and runs full: correct, and expected. W1 lists every
  product trigger that writes synced rows (as §2.1 does for deferred constraints), and the
  simulator and benchmark mark those scenarios as full by design rather than as failures.

### 4.5 The working-set interface (frozen at step B)

`accountSyncWorkingSet` is pure and re-entrant. The runtime calls it, answers the lookups it
asks for through the store, and calls it again with every answer so far, until it returns
`closed` or `full`. It recomputes the closure from scratch on each call.

```ts
// packages/core/src/resolvers/account-sync-working-set.resolver.ts (W1)
export type AccountSyncKey = readonly [kind: AccountSyncEntityKind, id: string];

/** One key as the store holds it, after the runtime composed `local` (§5.7). null: no row. */
export type AccountSyncStoredCopies = Readonly<{ kind: AccountSyncEntityKind; id: string;
  baseline: Json | null; local: Json | null }>;
/** The three copies the planner reads. hosted = Δ_H value if the key is in Δ_H, else baseline. */
export type AccountSyncCopies = AccountSyncStoredCopies & Readonly<{ hosted: Json | null }>;
/** Δ_H: the union of the delta pages, later page wins. null is a tombstone. */
export type AccountSyncHostedChange = Readonly<{ kind: AccountSyncEntityKind; id: string; value: Json | null }>;

export type AccountSyncLookup =
  /** Copies of exactly these keys (parents by id, R1; completion labels and dismissals by id). */
  | Readonly<{ op: "keys"; keys: readonly AccountSyncKey[] }>
  /** Every row of these kinds (R0 definition set, R6 place labels). */
  | Readonly<{ op: "kinds"; kinds: readonly AccountSyncEntityKind[] }>
  /** Rows of `kind` whose top-level text fields equal one of the tuples, in B or in L.
   *  (kind, fields) must be a row of ACCOUNT_SYNC_LOOKUP_FIELDS; core filters further. */
  | Readonly<{ op: "match"; kind: AccountSyncEntityKind; fields: readonly string[]; values: readonly (readonly string[])[] }>;

export type AccountSyncLookupAnswer = Readonly<{ lookup: AccountSyncLookup; rows: readonly AccountSyncStoredCopies[] }>;

export type AccountSyncWorkingSetInput = Readonly<{
  seeds: readonly AccountSyncKey[];                  // log keys ∪ Δ_H keys (a pending day-note checkpoint makes the round full, §4.2)
  hostedChanges: readonly AccountSyncHostedChange[];
  answers: readonly AccountSyncLookupAnswer[];       // a later answer wins per key
  baselineRowCount: number;                          // for the 50% rule (§5.5)
}>;
export type AccountSyncWorkingSetResult =
  | Readonly<{ status: "lookup"; lookups: readonly AccountSyncLookup[] }>
  | Readonly<{ status: "closed"; keys: readonly AccountSyncKey[]; copies: readonly AccountSyncCopies[] }>
  | Readonly<{ status: "full"; reason: "working_set_large" | "unknown_kind" }>;

export function accountSyncWorkingSet(input: AccountSyncWorkingSetInput): AccountSyncWorkingSetResult;
export const ACCOUNT_SYNC_LOOKUP_FIELDS: readonly Readonly<{ kind: AccountSyncEntityKind; fields: readonly string[]; rule: string }>[];
```

`closed.keys` is sorted by kind then id in code-point order, without duplicates: it is the
apply's `workingKeys`. `closed.copies` holds one entry per key, absent rows as null, and is
what the planner restricts B, L and H to.

`ACCOUNT_SYNC_LOOKUP_FIELDS` is the whole list of `match` lookups. W2 indexes every row of it
on both copies, and a crate test runs `EXPLAIN QUERY PLAN` for each and fails on a scan.

| Kind | Fields | Rule |
|---|---|---|
| every child kind | each `parents[].field` of the contract (`account-sync.contract.ts`), except `field: "id"` (asked with `keys`) | R2, R3, R3b (reverse references); R7 asks `definition_event` and `configuration_event` by `behavior_id` |
| `occurrence` | `behavior_id`, `local_date` | R2 schedule-identity twins; core then compares `occurrenceScheduleIdentity` (it normalizes times, so the store must not compare them) |
| `mapping` | `local_id` | R2 |
| `imported_note` | `target_local_id` | R2 |
| `occurrence_move` | `occurrence_id`; `revises_move_id`; `chain_root_id` | R2 (`occurrence_id` is not a contract parent edge of `occurrence_move`, whose only parent is `behavior_id`, but the resolver reads and repoints it: `OCCURRENCE_ROW_KINDS`, `moveTwinRows`; move chains name moves, not parents) |
| `day_note` | `local_date` | R4 |
| `schedule_slot` | `behavior_schedule_id` (a parent edge) | R3b; core then compares start times in every version |
| each R5 unique key | its first field that is a parent edge or listed here | R5; core compares the rest of the key |

**Store semantics.** For `match`, B compares `json_extract(value_json, '$.<field>')` and L
compares the column of the same name in the kind's local table (local tables carry the
hosted names, §5.1). Both compare text exactly. A row returned for B but absent in L (or the
reverse) comes back with the other copy null. Every lookup reads B and L in one read
transaction.

**The closure is checked again at r.** Seeds come from `auth_read_sync_delta_context` (log
mark `h0`) and the lookups run before the rows are read, so a local write between them
could add a neighbour the closure never saw. Example: a new time session on an Occurrence in
W, which would let D39 delete that Occurrence and the local cascade remove the session. So:

1. Close W through lookups.
2. `auth_read_sync_rows(W, sinceMark: h0)` returns, in one read transaction, the mark r, the
   copies of W at r and `newLogKeys`: the distinct keys with log entries in `(h0, r]`.
3. Call `accountSyncWorkingSet` again with `seeds ∪ newLogKeys` and the rows at r as the
   latest answers. If it returns `closed` with the same keys, plan on the copies at r.
4. Otherwise answer its lookups and repeat from step 2 (with the same `h0`). After **3** row
   reads the runtime runs a full round instead.

This is enough: a row that matches a lookup in L at r but did not when the lookup ran has
changed since `h0`, so it is in `newLogKeys`, so it is a seed of step 3.

## 5. The local side (Mac now, iPhone later)

### 5.1 SQLite migration 0035, `0035_incremental_account_sync.sql`

**`account_sync_baselines` is rebuilt** with the table-rebuild pattern (create, copy, drop,
rename), because SQLite cannot drop a column's `NOT NULL`. The rebuild:

- makes **`baseline_json` nullable**. It keeps today's value until the first full round at
  15, which writes the baseline rows and sets it to `NULL`; nothing writes it again;
- keeps every other column, with `baseline_fingerprint` becoming an opaque **baseline
  token** (the full fingerprint after a full round; `sha256(previous token + ":" + idempotencyKey)`
  after a delta round);
- adds:

```sql
hosted_epoch TEXT, hosted_cursor INTEGER, cursor_contract INTEGER, baseline_digest TEXT,
delta_rounds INTEGER NOT NULL DEFAULT 0, full_round_at TEXT,
digest_checked_at TEXT, audit_checked_at TEXT,
force_full INTEGER NOT NULL DEFAULT 0 CHECK (force_full IN (0,1))
```

No table references `account_sync_baselines` today (only `0008` names it), and 0035 creates
`account_sync_baseline_rows` after the rename. So 0035 does not join `TABLE_REBUILD_VERSIONS`
in `crates/cadence-local-store/src/db.rs` (`[27, 32]`, the migrations that rebuild a table
other tables reference). Any later rebuild of `account_sync_baselines` must join it.

**New table for the baseline rows:**

```sql
CREATE TABLE account_sync_baseline_rows (
  local_profile_id TEXT NOT NULL REFERENCES account_sync_baselines(local_profile_id) ON DELETE CASCADE,
  kind TEXT NOT NULL, entity_id TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  row_hash TEXT NOT NULL CHECK (length(row_hash) = 64),
  PRIMARY KEY (local_profile_id, kind, entity_id)) STRICT, WITHOUT ROWID;
```

- **Indexes:** one partial expression index per distinct field name in
  `ACCOUNT_SYNC_LOOKUP_FIELDS` (§4.5), on
  `(local_profile_id, kind, json_extract(value_json, '$.<field>')) WHERE json_extract(value_json, '$.<field>') IS NOT NULL`:
  `behavior_id`, `category_id`, `current_configuration_event_id`, `parent_behavior_id`,
  `behavior_schedule_id`, `behavior_schedule_slot_id`, `behavior_configuration_event_id`,
  `occurrence_id`, `revises_event_id`, `import_run_id`, `accepted_preview_run_id`,
  `imported_intervention_id`, `local_id`, `target_local_id`, `revises_move_id`,
  `chain_root_id`, `local_date`. The local tables get an index where a listed column lacks one.
- **No backfill.** 0035 writes no baseline rows: SQLite has no SHA-256, and the row hash must
  be the TypeScript one (§5.6). `hosted_cursor` is null after the migration, so the first
  round is full; it reads B from `baseline_json` as today (`auth_account_sync_context`), and
  its completion writes every baseline row with the hashes the runtime computed. The delta
  path needs a cursor, so it never reads `baseline_json`.

**New table for the entity-level change log:**

```sql
CREATE TABLE sync_local_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, entity_id TEXT NOT NULL) STRICT;
CREATE INDEX sync_local_changes_key ON sync_local_changes(kind, entity_id);
```

- Every local table behind a synced kind gets `AFTER INSERT`, `AFTER UPDATE` and
  `AFTER DELETE` triggers that append the key. They log **unconditionally**, so writes made
  while a first link is running are logged too (§5.5). An update logs whenever any column
  changes; over-logging only adds a seed.
- Writes made by the sync apply and by local triggers (`behavior_schedule_slots_clear_occurrence_lineage`
  in 0033, `behaviors_sub_behavior_parent_delete` in 0032) are logged like any other write.
- **Bound in local-only mode.** At store start, when the store has no
  `account_sync_baselines` row and no `account_first_link_attempts` row, the store deletes
  the whole log. No sync can be running at that moment, and the next link is a full first
  link.
- `migrations.sha256` and the embedded list in `crates/cadence-local-store` gain the file.

**Which table logs which key.** The local snapshot is built by `portabilityEntities`
(`packages/local-runtime/src/account-sync.ts`) from the store's import snapshot
(`import::snapshot` in `crates/cadence-local-store/src/import.rs`, the `readImportSnapshot`
command). Local tables carry the hosted names:

| Kind | Local table(s) | Logged key |
|---|---|---|
| `profile` | `profiles` (timezone), `travel_settings` | `('profile', 'profile')` from both |
| `category` | `categories` | `('category', id)` |
| `behavior` | `behaviors` | `('behavior', id)` |
| `schedule` | `behavior_schedules` | `('schedule', id)` |
| `schedule_slot` | `behavior_schedule_slots` | `('schedule_slot', id)` |
| `definition_event` | `behavior_definition_events` | `('definition_event', id)` |
| `configuration_event` | `behavior_configuration_events` | `('configuration_event', id)` |
| `occurrence` | `occurrences` | `('occurrence', id)` |
| `status_event` | `occurrence_status_events` | `('status_event', id)` |
| `time_session` | `occurrence_time_sessions` | `('time_session', id)` |
| `import_run` | `behaviorlog_import_runs` | `('import_run', id)` |
| `mapping` | `behaviorlog_import_record_mappings` | `('mapping', id)` |
| `imported_note` | `imported_notes` | `('imported_note', id)` |
| `imported_intervention` | `imported_interventions` | `('imported_intervention', id)` |
| `reminder_delivery` | `reminder_deliveries` | `('reminder_delivery', id)` |
| `note_shortcut_state` | `note_shortcut_states` | `('note_shortcut_state', id)` (text) |
| `place_label_settings` | `place_label_settings` | `('place_label_settings', 'place_labels')` |
| `place_marker` | `place_markers` | `('place_marker', id)` (text) |
| `completion_place_label` | `completion_place_labels` | `('completion_place_label', id)` |
| `where_suggestion_dismissal` | `where_suggestion_dismissals` | `('where_suggestion_dismissal', id)` |
| `day_note` | `day_notes` | `('day_note', id)` |
| `period` | `periods` | `('period', id)` |
| `behavior_source_link` | `behavior_source_links` | `('behavior_source_link', id)` |
| `occurrence_source_match` | `occurrence_source_matches` | `('occurrence_source_match', id)` |
| `occurrence_move` | `occurrence_moves` | `('occurrence_move', id)` |

Any other table the export reads to build a synced value logs the key of that value. W2's
crate test writes every column of every table the local snapshot reads, one at a time, and
fails when the projected snapshot changed without a log entry for the changed key.

### 5.2 How the baseline evolves

There are two invariants. Both are asserted by the simulator after every step (§8.5).

- **I1:** while `force_full = 0` and the cursor is set, `account_sync_baseline_rows` equals
  hosted's projected snapshot at `(hosted_epoch, hosted_cursor)` for `cursor_contract`, row by
  row under the row hash, except at keys whose change row carries a seq after the cursor:
  there the baseline may differ from hosted at the cursor (it holds the apply's own writes as written, before the deferred triggers). Only a full reply at 15 whose
  cursor is below its own seq leaves such keys (§3.1, §12 I18), and every one of them is in
  the next delta read, so I1 holds exactly once the delta up to the head is read. A delta
  read can therefore return a row equal to its baseline row; it is no change. The hosted
  audit (§5.6) runs only at `head == cursor`, where no such key exists.
- **I2:** every key whose local value (§5.7) and baseline row are **not same** has at least
  one entry in `sync_local_changes`. I2 is stated under same, not under the row hash, because
  the resolver and compaction work under same: a key in W whose L differs from H only where
  `sameShape` bridges (a pre-travel configuration event) gets no write, its entry is
  compacted and its baseline becomes H_W, and that is correct.

**After a full round:**

- Replace every baseline row with the returned snapshot.
- Set the cursor from the reply.
- Delete the log entries with `seq <= r`, where r was read before L. Entries written after
  r stay, except those of settled keys (below).
- Set the token to the full fingerprint.

**After a delta round:**

- Set the baseline rows of W to **H_W** (`B|W ⊕ Δ_H|W`), overwritten with the server's
  returned rows for T. Never use merged_W: merged can be same as hosted without being equal
  to it, and the baseline mirrors hosted (I1).
- Set the cursor to the reply's cursor, or to the read's head when the plan had no hosted
  writes.
- Delete the log entries with `seq <= r` **whose key is in W**, and every entry of a settled
  key in W (below). Every other entry stays: keys outside W, writes the person made during
  the round that left a key unsettled, and the side effects of local triggers outside W.
  They seed the next round, which finds the settled ones same and deletes them.
- Set the token to `sha256(previous token + ":" + idempotencyKey)`; for a round without a
  hosted apply, the key is computed the same way and only used here.
- Update the digest incrementally.

**Settled-key compaction (the round's own writes).** The round's local writes log entries
after r. Left alone, a first-link hydration (about 17.7k rows on the fixture) or any large
full round would seed the next round with most of the account, cross the 50% rule and run a
second full round. So every completing transaction (`auth_apply_account_sync_delta`,
`auth_complete_account_sync`, and the first-link commit inside `ApplyFirstLinkAccountSync`)
ends with this step, after the new baseline rows are written:

- For each key that still has log entries (delta: only keys in W), compare its stored local
  row with its new baseline row, both without `updated_at`. A missing row on both sides is
  equal. If equal, delete **every** entry of that key.
- The comparison is Rust's `local_entity_value` (§5.7): `normalized::<T>()` of the stored
  row, or `profile_value()` for the profile. These are the values `sync_apply.rs` already
  compares with each write's `expected`, so the store's compare-and-set already depends on
  them equalling the TypeScript-composed values. Equal there implies same.
- The decision is made in the transaction that sets the baseline, so no edit can fall
  between the comparison and the baseline it is compared with. An edit that leaves a key
  unequal keeps its entry.

**Why keys outside W stay right.** Hosted did not change them: the apply's
`s = baseCursor + 1` check proves no other commit, and T ⊆ W (§3.2); a round without hosted
writes stores the read's head, and every key changed up to that head was in the delta. The
device's changes to them still have their log entries, because compaction never deletes an
entry outside W, and deletes an entry after r only for a key whose local row equals its new
baseline row.

### 5.3 Store commands (Rust, `crates/cadence-local-store` + Tauri)

Each command is one SQLite transaction (reads: one read transaction). The TypeScript port
methods on `AccountStorePort` (`packages/local-runtime/src/ports.ts`) carry these exact
shapes; the contract-test binary implements them.

```ts
type AccountSyncKey = readonly [kind: AccountSyncEntityKind, id: string];
/** Raw local row (§5.7): for every kind but the profile, the element import::snapshot returns
 *  for that key; for the profile, { profile: <db::profile row>, travelSettings: <travel::read_value> }
 *  (travel::read_value always returns an object or an error; the null default lives in portabilityEntities). */
type LocalSyncRow = Json;
type StoreSyncRow = { kind: AccountSyncEntityKind; id: string; baseline: Json | null; local: LocalSyncRow | null };
/** value null deletes the baseline row. rowHash: accountSyncRowHash, computed by TypeScript. */
type BaselineRowWrite = { kind: AccountSyncEntityKind; id: string; value: Json | null; rowHash: string | null };
type Cursor = { epoch: string; seq: number; contract: number };
```

| Command (port method) | Input | Result |
|---|---|---|
| `auth_read_sync_delta_context` (`readSyncDeltaContext`) | `profileId` | `{accountLinkId, cursor: Cursor \| null, forceFull, token, digest \| null, baselineRowCount, logMark: h0, logKeyCount, logKeys: AccountSyncKey[]` (empty when `logKeyCount` > 20,000)`, outboxHighWater, digestCheckedAt, auditCheckedAt}` |
| `auth_sync_lookups` (`syncLookups`) | `profileId, lookups: AccountSyncLookup[]` (§4.5) | `{answers: {lookup, rows: StoreSyncRow[]}[]}`, all read in one read transaction |
| `auth_read_sync_rows` (`readSyncRows`) | `profileId, keys: AccountSyncKey[], sinceMark: h0` | `{logMark: r, rows: StoreSyncRow[], newLogKeys: AccountSyncKey[]}`; `newLogKeys` are the distinct keys with entries in `(h0, r]` (§4.5) |
| `auth_apply_account_sync_delta` (`applyAccountSyncDelta`) | `{profileId, hostedUserId, expectedToken, expectedCursor: Cursor, localWrites: AccountSyncWrite[], logMark: r, workingKeys, baselineRows: BaselineRowWrite[], cursor: Cursor, token, outboxHighWater, completedAt}` | `null`; steps below |
| `auth_advance_sync_cursor` (`advanceSyncCursor`) | `{expectedToken, expectedCursor: Cursor, cursor: Cursor}` | `null`; a round with no seeds (§4.2): compare-and-set, then store the cursor; nothing else changes |
| `auth_record_sync_lost_reply` (`recordSyncLostReply`) | `{expectedToken, baselineRows: BaselineRowWrite[], outboxHighWater}` | `null`; writes the rows, sets `force_full = 1`, marks the outbox, clears the journal; no log compaction |
| `auth_read_sync_baseline_hashes` (`readSyncBaselineHashes`) | `profileId` | `{rows: [kind, id, rowHash][]}`, for the local audit (§5.6) |
| `auth_append_sync_log` (`appendSyncLog`) | `{keys: AccountSyncKey[], auditedAt}` | `null`; appends one entry per key and sets `audit_checked_at` |

Changed existing commands:

- `readImportSnapshot` (`import::snapshot`) adds `logMark`, `max(seq)` of the log read in
  the same read transaction, so a full round's r is read with L.
- `auth_account_sync_context` returns `baselineJson` from `baseline_json` while it is not
  null, otherwise builds it from the baseline rows, so the runtime's full round does not
  change.
- `auth_complete_account_sync` and the first-link commit in `ApplyFirstLinkAccountSync` add
  `logMark`, `rowHashes: string[]` (one per entity of `baselineJson`, in its order) and
  `cursor: Cursor | null`. They replace the baseline rows, set `baseline_json = NULL`, set
  the digest and cursor, delete entries with `seq <= r`, then run settled-key compaction
  (§5.2).

`auth_apply_account_sync_delta` runs these steps in one transaction:

1. Compare-and-set the token and the cursor.
2. Apply `localWrites` with the existing per-row compare of each write's expected value
   (`validate_row_write`), using the same code as `sync_apply.rs`. A refused row refuses the whole transaction, as today.
3. Upsert or delete `baselineRows` (H_W with the reply's rows for T). Every row of W that
   changes is listed; Rust XORs each old `row_hash` out of the digest and each new one in.
4. Set the cursor, `cursor_contract`, the token, `delta_rounds = delta_rounds + 1`.
5. Delete log entries with `seq <= r` whose key is in `workingKeys`, then run settled-key
   compaction over `workingKeys` (§5.2).
6. Mark the outbox up to `outboxHighWater`.
7. Clear the journal.

Rust never computes a row hash. It stores the hashes TypeScript sends and XORs hex strings.

### 5.4 Journal (Tickets 408 and 414)

`SyncJournalEntry` becomes `schemaVersion: 2` and adds these fields:

```
mode: "full" | "delta"   epoch   baseCursor   workingKeys   logMark   hostedRows   hostedRequest
```

`hostedRows` is H_W, needed to set the baseline after recovery. `hostedRequest` is the exact
apply payload. Both are small in delta mode. Version 1 entries read as full. For a delta
entry, `mergedEntities` and `localRows` hold W only, far below the 256 MiB bound. Only a plan
with hosted writes writes an entry (a plan without them commits nothing on hosted).

**Recovery runs before the round decides between full and delta.**

1. **No entry:** nothing to do.
2. **A full entry** (version 1, or version 2 with `mode: "full"`): today's recovery
   (`recoverSyncJournal`, `lostReplyBaseline`), then set `force_full = 1`. A full recovery
   never takes a cursor from a receipt, because `lostReplyBaseline` keeps device versions
   that hosted does not hold.
3. **A delta entry:** replay `hostedRequest` (same idempotency key; the receipt check is
   first, §3.2).
   - **The stored reply comes back:** finish locally with `auth_apply_account_sync_delta`,
     using the entry's writes, rows, r and the reply's rows and cursor.
   - **The hosted apply commits now** (no receipt, and hosted still matched): the same as
     above; this is the normal path, late.
   - **A definite refusal** ("The hosted account changed during synchronization.", the
     step-2 fingerprint error, an epoch error): discard the entry. Nothing local changed and
     the log was not compacted, so the next round redoes the work.
   - **A transport error or a timeout:** keep the entry; the next round tries again.
4. **The local finish is refused** (a row in `localWrites` changed after planning; this
   happens whenever the person edits such a row during a round, not only after a crash):
   use today's lost-reply rule restricted to W. Call `auth_record_sync_lost_reply` with
   baseline rows for W = merged_W, except every `localWrites` key, which keeps its
   `localRows` version (or no row). It sets `force_full`, so the next round is a full round
   on exactly the baseline today's full path would have, and I1 is suspended until then.

First link (`firstLink: true`) and BehaviorLog restore journal entries stay full, as today.

### 5.5 When a device runs a full round

The runtime decides after journal recovery and before reading. It runs a full round when
any of these holds:

| Condition | Trigger |
|---|---|
| No cursor | First link (always full; first link and its journal stay unchanged) |
| Cursor was never set | The first round after updating to 15 |
| Contract changed | `cursor_contract ≠ ACCOUNT_SYNC_CONTRACT` |
| `force_full` | Set by a local BehaviorLog restore, a hosted digest mismatch, a planner or closure error, a `T ⊄ W` refusal, a step-2 fingerprint mismatch, a full-mode journal recovery, a refused local finish (§5.4), an unknown kind in a delta page, or a store migration that touches a synced table (§5.6) |
| Hosted says so | `resync_required` or `too_large` |
| Large hosted delta | `remaining` + page rows > **20,000**, or more than 16 MiB read |
| Large local change | More than **20,000** distinct keys in the log |
| Large working set | `|W|` > **50%** of baseline rows (the full path is cheaper then) |
| Merge-induced spine change | A second expansion would be needed (§4.2) |
| Closure keeps moving | Three row reads at r did not close W (§4.5) |
| Day-note checkpoint | The delta plan carries a `dayNoteCheckpoint` (§4.4) |
| Head moved twice | The apply refused with "The hosted account changed during synchronization." (step 2 or step 5): the runtime re-reads the delta from its cursor, widens W and replans **once**. A second refusal in the same round runs one full round (the full path has its own compare-and-set) |

A completed full round clears `force_full`. Thresholds go to `docs/RULES_REGISTER.md` (§10).

**First link.** First link reads r with L (`readImportSnapshot.logMark`). Its commit deletes
log entries with `seq <= r`, then runs settled-key compaction (§5.2), which removes the
entries of the hydration's own writes. A write made while first link plans (a day note, a
travel setting, a reminder marked sent, in tables the first-link revision guard does not
cover) leaves its key unequal to the new baseline, so its entry stays and seeds the first
delta round. The round after a first link is therefore a delta round over the person's own
edits, not a second full round.

### 5.6 Audits

**Row hash.** A new per-row expression, defined once in core and built from the same canonicalization as the existing fingerprint. (Neither fingerprint has a per-entity term today: the TypeScript `fingerprint()` and the `20261027120000` SQL function each hash one canonical JSON array of all entities.)

```ts
// packages/core/src/resolvers/account-sync.resolver.ts
export function accountSyncRowHash(entity: AccountSyncEntity): string; // = sha256(canonical({ kind, id, value: comparableValue(normalize(entity).value) }))
export function accountSyncRowHashes(snapshot: AccountSyncSnapshot): string[]; // one per entity, in order; uses the fingerprint's canonicalization
export function accountSyncSame(left: AccountSyncEntity | null, right: AccountSyncEntity | null): boolean; // normalize (prepare) both sides first, then the resolver's same()
```

`normalize` is the resolver's (`prepare`), `comparableValue` drops `updated_at`, and
`canonical` is the fingerprint's. Postgres computes the same term with
`encode(extensions.digest(convert_to(cadence_private.canonical_account_sync_json(jsonb_set(entity, '{value}', (entity -> 'value') - 'updated_at')), 'UTF8'), 'sha256'), 'hex')`,
a new per-row expression using the same canonicalization as `cadence_private.account_sync_fingerprint`, which already agrees with
`accountSyncFingerprint` on every full apply. The digest XORs the hashes as bits: `bit_xor(('x' || row_hash)::bit(256))`, rendered back to 64 hex characters. **Only TypeScript and Postgres compute row
hashes**; Rust stores them (§5.3). A shared test vector file
(`tests/fixtures/account-sync-row-hash-vectors.json`: entities with numbers, nested JSON,
non-ASCII text and instants, and their hashes) is checked by a core unit test and by the SQL
smoke. `baseline_digest` is the XOR of the baseline's row hashes, kept in O(changed rows).

**Hosted audit (I1).** When the delta read shows `head == cursor`, the runtime calls
`public.read_account_sync_digest(p_contract)`. It returns `{epoch, cursor, digest, rows}`
(`bit_xor` over the same per-row hash; one full scan, about 1.5 s server-side on the
fixture, with a reply of a few bytes). A mismatch at the same cursor sets `force_full` and
records a sync event. This catches a change-index miss that the step-2 check did not hit.

**Local audit (I2).** Run by the runtime (`auditAccountSyncLog` in
`packages/local-runtime/src/account-sync.ts`), between rounds inside the same serialized
sync loop, entirely on the device:

1. `readImportSnapshot`, then `portabilityEntities` (§5.7) and `accountSyncRowHashes`.
2. `readSyncBaselineHashes`. A candidate is a key present on one side only, or whose two
   hashes differ (a null baseline hash always differs).
3. For the candidates, `readSyncRows` returns the baseline values; a candidate whose local
   value and baseline row are `accountSyncSame` is dropped. This is what keeps I2 under same.
4. `appendSyncLog` with the rest.

It costs about one full local read and hash pass (about 0.56 s plus 1 s on the fixture,
§1) and no hosted time. It does not force a full round: the next delta round merges those
keys like any other change. Because it composes values with the same TypeScript code as the
planner, it also catches a Rust `local_entity_value` that drifted (§5.7).

**Cadence.** Each audit runs when its `…_checked_at` is null, more than **24 hours** old, or
in the future (a device clock that jumped back must not stop the audits).

**Store migrations.** A store migration that touches a synced table (a table rebuild, a data
change) ends with `UPDATE account_sync_baselines SET force_full = 1` and recreates the three
log triggers of every rebuilt table. A crate test runs all migrations and fails if a table in
§5.1 lacks any of its three log triggers. `docs/DESKTOP_DATA_MODEL.md` states this rule.

### 5.7 Local entity values

**TypeScript is the single place that composes a local value** for anything that feeds the
planner, the row hash or the local audit. Rust returns raw rows; it composes a value only to
compare, where an error would show up as a refused write today.

| Use | Composed by | How |
|---|---|---|
| Planner inputs, full and delta; row hashes; local audit | TypeScript: `localAccountSyncEntity(kind, row)` and `localProfileEntity(profile, travelSettings)`, exported from `packages/local-runtime/src/account-sync.ts` | `portabilityEntities` is refactored to call these per row, so the full path and the delta path compose with one function |
| Keyed reads and lookups (`auth_read_sync_rows`, `auth_sync_lookups`) | Rust returns raw rows | The per-kind readers of `import::snapshot` are factored into `import::snapshot_rows(db, profile, kind, filter)` (by ids or by §4.5 fields). A crate test asserts that, for every kind, the rows by id equal the full snapshot's elements for those ids |
| Compare-and-set in `sync_apply.rs` (today) and settled-key compaction (new) | Rust `local_entity_value(db, profile, kind, id)`: `normalized::<T>()` of the stored row (`T` the contract-generated row struct), or `profile_value()` for the profile | Factored out of `validate_row_write` and `profile_write`; no new transform |

**The TypeScript transforms**, exactly as `portabilityEntities` and `add()` apply them today:

| Kind | Transform of the raw row |
|---|---|
| `profile` | `{timezone: profile.timezone, travel_enabled, base_location_text, travel_mode, navigation_preference, routing_consent_at, onboarding_completed_at, updated_at, ...travelHabitSyncJson(habits)}` from `travel::read_value`'s camelCase fields. With no travel settings: `enabled: false`, every other field `null`, `updated_at = profile.created_at` |
| `category` | `{description: null, ...row}` |
| `note_shortcut_state` | the row without `user_id` |
| every other kind | the raw row, unchanged (`behavior`, `schedule`, `schedule_slot` come from `import::snapshot`'s `graphs` members) |

The resolver's `normalize` (inside `prepare`) then applies to every copy alike: it drops
`user_id` and `schedule_range_identity`, rounds every `*_at` and `scheduled_for` instant to
UTC microseconds (half-even, six digits), fills Behavior and Occurrence defaults, reads a
legacy `end_date` and derives `where_kind`, and normalizes the profile. Rust's
`normalized()` applies the same row transforms (`user_id`, `schedule_range_identity`,
`normalize_utc_instant`); its structs carry every contract field, so no default is needed.

**The pinning test.** A contract test in `packages/local-runtime` (through the contract-test
binary) writes generated rows of every kind and asserts
`local_entity_value(kind, id) == normalize(localAccountSyncEntity(kind, raw)).value` for each.
A Rust value that differs only over-logs or refuses a write; the daily local audit, which
uses only TypeScript, catches one that wrongly says equal.

## 6. Contract and compatibility

**Contract 15 is additive:**

- Register `(15, 'profile', 'delta_cursor')` in `account_sync_contract_row_rules`, and
  `{ contract: 15, kind: "profile", rule: "delta_cursor", registry: "row_rules" }` in
  `ACCOUNT_SYNC_SCHEMA.rowRules`. **Why a row that hides nothing:**
  `cadence_private.account_sync_current_contract()` is the largest contract in
  `account_sync_contract_additions`, `…_contract_rows` and `…_contract_row_rules`
  (`20261126250000`). Contract 15 adds no field, kind or fixed row, so without a registry
  row hosted would stay at 14 and refuse `p_contract = 15` as "not supported". Contract 14
  did the same with `branched_history`, which also hides nothing. No projection code reads
  `delta_cursor`; the rule-control test of §2.1 lists it as row-local.
- Set `ACCOUNT_SYNC_CONTRACT = 15`.
- Add `shapes/contract-15.json` through `npm run codegen`, with no field changes. Regenerate
  `sync_contract.generated.rs`.
- The delta RPCs, `cursor` and `mode: "delta"` exist only at 15 and above.

**Where contracts stand (December 13, 2026).** Hosted serves current contract 13 with writer
floor 8. Source is at contract 14 with floor 14: migrations `20261210165213` and
`20261210180833` are not pushed, and the second waits for the contract-14 Mac release
(`STATUS.md`). **Published Macs speak 8–13.** Contract 15 contains contract 14's
`branched_history` row rule and time-session delete semantics, so 15 cannot exist on hosted
without `20261210180833`, which raises the floor to 14.

**Rollout dependency.** `supabase db push` applies pending migrations in timestamp order, so
Migrations A and B cannot reach hosted before `20261210165213` and `20261210180833`. The
order is therefore:

1. Release a Mac build that speaks 15 (owner; owner question 3 asks whether a separate
   contract-14 release comes first).
2. Push `20261210165213` (after the read-only queries in Ticket 402), `20261210180833`,
   Migration A and Migration B together (owner).

Between the two steps, the window is one of these:

- a Mac at 15 against hosted at 13 gets "The account synchronization contract is not
  supported." and shows a failed sync;
- if hosted is pushed first instead, every published Mac (8–13) gets "Update Cadence before
  synchronizing account data." and shows "Update required to synchronize" with no build to
  update to.

The owner chooses the window (owner question 3). This design raises no floor beyond the 14
that `20261210180833` already sets.

If the Mac meets a hosted database with contract 15 but without the delta RPC (PostgREST
`PGRST202`), the runtime runs the full path at 15.

**Version skew ("Update required"):**

- **An additive hosted bump to 16:** a contract-15 Mac keeps working on both paths. The delta
  read omits kinds and fixed rows that 15 does not know (§2.2), and the full read is
  projected to 15. A change to a field it cannot see arrives as an unchanged row, which costs
  a little and does nothing. A row hidden by a data-dependent rule arrives as a tombstone. If
  a delta page ever contains a kind 15 does not know, the contract-15 runtime sets
  `force_full` and runs the full round instead of failing. The RPC smoke simulates a
  contract-16 addition (§8.2).
- **A floor raise above a Mac's contract:** `read_account_sync_snapshot`,
  `read_account_sync_changes` and `apply_account_sync_plan` all raise the same 22023
  "Update Cadence before synchronizing account data.". `syncFailureStatus` in
  `packages/local-runtime/src/sync-loop.ts` already maps that message to `update_required`
  ("Update required to synchronize"), and the existing "Update Cadence" handling shows it.
  The delta RPCs must use that exact message and errcode.
- **After the update:** `cursor_contract` differs, so the first round is full.

## 7. Failure and edge cases

| Case | Behaviour |
|---|---|
| **35 days offline** | Within the 90-day retention, so the device reads the delta. Both sides generated Occurrences for the missed days, with different ids. R2 pairs them by schedule identity, and `unifyDataHoldingTwins` and `coalesceGeneratedOccurrences` unify them exactly as in a full round. Estimate on the fixture: Δ_H ≈ 35/365 × 17.7k ≈ 1.7k rows, the local log about the same, so W ≈ 3.5–4k rows. Linear scaling from the measured planner gives about 1 s with JIT. W4-C's benchmark measures it. A hosted schedule change during the absence brings in its generated Occurrences through R3 or R3b |
| **Horizon extension collisions** | A twin made on one side and edited on the other is handled by the same R2 twin rule. The 405/412 rules decide; nothing new |
| **Offline longer than 90 days, or cursor below floor** | `resync_required`, then one full round |
| **Crash, step 1** (during the delta read or planning) | Nothing written; the next round starts again |
| **Crash, step 2** (after the journal write, before the hosted apply) | Replay finds no receipt; if hosted still matches, the apply commits now with the same key, which is the normal path. Otherwise a definite refusal discards the entry |
| **Crash, step 3** (hosted committed, reply lost) | Replay returns the stored reply; finish locally |
| **Crash, step 4** (during the local transaction) | SQLite rolls back; same as step 3 |
| **Crash, step 5** (after the local commit) | The journal was cleared in the same transaction; nothing to do |
| **Crash, step 6** (during an audit) | The hosted audit only reads; the local audit appends log entries in one transaction, which is safe to repeat |
| **Clock skew** | Cursors are server seqs and local autoincrement seqs. Retention uses server time. Audit cadence also runs when the stored time is in the future. `updated_at` tie-breaks are the resolver's, unchanged from full |
| **Concurrent web or MCP edit during a round** | A commit after the read moves the head: step 2 refuses, or step 5 finds `s ≠ baseCursor + 1`. The runtime re-reads the delta from the cursor (cheap), widens W, replans and retries **once**; a second refusal in the round runs one full round (§5.5) |
| **The person edits during a round** | An edit to a row the plan writes locally refuses the local transaction; §5.4 item 4 records today's lost-reply baseline and runs one full round. An edit to any other row keeps its log entry and seeds the next round |
| **Account deletion** | Heads and changes are removed with the profile through the foreign keys, and the commit-time step writes no change row for a user without a head, whatever the cascade order (§2.1). The delta read returns `no_profile`, and the runtime takes the existing Ticket 406 path for a hosted account that no longer exists. The local data stays and becomes local-only |
| **Disconnect** | Clears the baseline row (cascades to the baseline rows), the cursor, `sync_local_changes` and the journal, as today plus the new tables |
| **Re-link** | A first link, which is full |
| **Hosted BehaviorLog restore or import while a device is offline** | Ordinary writes, so the change index records them. A large restore exceeds 20,000 rows, and the device falls back to full |
| **Local restore on this device** | Stays full: it sets `force_full` |
| **Device restored from a backup with an old cursor** | The restored store is self-consistent at K_old: I1 and I2 hold for K_old. The delta from K_old is correct if K_old ≥ floor; otherwise the round is full. Local writes after the backup that already reached hosted come back as hosted changes. A restored journal entry is replayed: a kept receipt returns its stored reply, otherwise the entry is refused and discarded |
| **Hosted restored from backup or point-in-time recovery** | The operator **must** run `account_sync_force_resync_all()` before reopening writes (runbook step in `docs/SUPABASE_WORKFLOW.md`). `p_after > head` is only a partial guard (§2.1) |

## 8. Plan of work

### 8.1 Interface between the workstreams

These are frozen when step B starts:

- **RPCs:** `read_account_sync_changes(p_contract, p_epoch, p_after, p_max_rows)`, with the
  reply in §2.2. `read_account_sync_digest(p_contract)`, replying
  `{epoch, cursor, digest, rows}`.
- **Apply:** `apply_account_sync_plan` with the delta payload and reply in §3.2, called only
  with hosted writes. The full replies at 15 add `cursor: {epoch, seq}`.
- **Core:** `ACCOUNT_SYNC_CONTRACT = 15`. `accountSyncWorkingSet(input)`, its types and
  `ACCOUNT_SYNC_LOOKUP_FIELDS` exactly as in §4.5. `accountSyncRowHash`,
  `accountSyncRowHashes` and `accountSyncSame` (§5.6), the fingerprint over partial
  snapshots, the delta idempotency key (§3.2) and the merge-induced spine check (§4.2),
  with these signatures (W1 ships them before W2 step 3):

  ```ts
  /** accountSyncFingerprint over exactly these entities: same canonicalization, sorted by (kind, id). fp(B_W), fp(L_W), fp(H_W). */
  export function accountSyncPartialFingerprint(entities: readonly AccountSyncEntity[]): string;
  /** The §3.2 key; workingKeys must be sorted and unique (throws otherwise). */
  export function accountSyncDeltaIdempotencyKey(input: Readonly<{ accountLinkId: string; epoch: string; baseCursor: number;
    baselineToken: string; workingKeys: readonly AccountSyncKey[]; baselineFingerprint: string; localFingerprint: string;
    hostedFingerprint: string; mergedFingerprint: string }>): string;
  /** §4.2: rows outside W that reference a spine row whose merged value matches neither L nor H.
   *  extraSeeds empty: plan stands. Non-empty: feed them to accountSyncWorkingSet once and plan again;
   *  non-empty a second time: the runtime runs a full round. */
  export function accountSyncMergeSpineCheck(input: Readonly<{ plan: AccountSyncPlan; local: AccountSyncSnapshot;
    hosted: AccountSyncSnapshot; workingKeys: readonly AccountSyncKey[]; references: readonly AccountSyncKey[] }>):
    Readonly<{ changedSpine: readonly AccountSyncKey[]; extraSeeds: readonly AccountSyncKey[] }>;
  ```

  `references` is the answer to `match` lookups (§4.5) for the changed spine rows: the runtime
  first calls it with `references: []` to get `changedSpine`, asks the store and hosted delta
  for rows referencing those keys, then calls it again; the second call's `extraSeeds` are
  those rows minus W.
- **Store:** the `AccountStorePort` methods and JSON shapes in §5.3; the local value
  composition in §5.7 (`localAccountSyncEntity`, `localProfileEntity`).
- **Test vectors:** `tests/fixtures/account-sync-row-hash-vectors.json`, which the
  TypeScript row hash and the Postgres per-row expression must both reproduce (§5.6).

### 8.2 Workstream 1: Postgres, core resolver, SQL smokes

Owned paths: `supabase/migrations/`, `packages/core/src/resolvers/`,
`packages/core/src/sync-contract/`, `scripts/account-sync-rpc-smoke.mjs`, `tests/sql/`,
`scripts/supabase-rls-smoke.mjs`, `scripts/audit-public-database.mjs`, the purge call in
`lib/services/` and `app/api/occurrences/sync/route.ts`, and a new
`scripts/check-account-sync-projection-migrations.mjs` wired into `migrations:check`.

1. **Migration A:** the head backfill, the head and change foreign keys, the profile insert trigger, the staging tables, the
   statement and commit-time triggers, the change index, the purge and force-resync helpers,
   and `account_sync_project_rows`. Refactor `account_sync_snapshot()` onto it. Patch
   functions with `pg_get_functiondef` and `replace()`, per `docs/SUPABASE_WORKFLOW.md`.
   `set local lock_timeout`.
2. **Migration B:** contract 15, the rule-control registry, `read_account_sync_changes`,
   `read_account_sync_digest`, the cursor in the contract-15 full replies, delta mode in
   `apply_account_sync_plan`, and the receipt columns.
3. **Core:** `accountSyncWorkingSet` with R0–R6 and R3b and `ACCOUNT_SYNC_LOOKUP_FIELDS`,
   the row hash and the vectors, `accountSyncSame`, the delta key, contract 15 and codegen.
   The equivalence property test.
4. **SQL smokes:**
   - `tests/sql/account-sync-delta-smoke.sql`: one seq per transaction, commit order, a
     multi-user transaction, a deferred trigger write counted in the same seq, a savepoint
     rollback, the tombstone and floor, `resync_required`, paging that never splits a group,
     the union property, a cross-row visibility mark, the unique-index list against the
     declared R5 keys, the rule list against the control registry, every one of the 25 kinds
     round-tripping its key against `account_sync_snapshot()` (including `profile`,
     `note_shortcut_state`, `place_label_settings` and `place_marker`), and the
     every-column update test of §2.1.
   - `tests/sql/account-sync-delta-write-smoke.sql`: the head check, the step-2 mismatch,
     `T ⊄ W`, receipt replay after the head moved, two rounds at one cursor that differ only
     by a rowless working key (distinct keys, no reuse error), and **the race**: a second
     session holds an open web write that has staged a key outside W; the apply passes step 2,
     the web write commits, and the apply must refuse with "hosted account changed". A
     concurrent-writer case checks that no 40P01 deadlock occurs between a multi-statement
     product transaction and the apply. A full apply at 15 whose own seq lands after another
     transaction's replies with the head it read (§12 I18).
5. **RPC smoke:** `scripts/account-sync-rpc-smoke.mjs` gains contract-15 requests (delta read
   and delta apply), confirms that contracts 8–14 still get unchanged envelopes, and simulates
   a contract-16 kind addition: a contract-15 delta read never returns the new kind.
6. **Registries and checks:** the RLS smoke lists and the audited registry, including the
   pre-existing gap in §1; the projection-migration check of §2.1.

### 8.3 Workstream 2: store crate, local runtime, Mac

Owned paths: `crates/cadence-local-store/`, `apps/desktop/src-tauri/migrations/0035_*`,
`apps/desktop/src-tauri/src/`, `packages/local-runtime/`, `apps/desktop/src/`.

1. Migration 0035 (rebuild, rows table, indexes, log and triggers; no backfill), with crate
   tests for I2: every column of every table in §5.1 logs its key; every table keeps its
   three triggers after all migrations; a write to each synced table during a first link
   appears in the next delta's seeds; the local-only startup prune; each
   `ACCOUNT_SYNC_LOOKUP_FIELDS` query uses an index.
2. The store commands in §5.3, plus Tauri wiring: `import::snapshot_rows`,
   `local_entity_value` and settled-key compaction, with the crate test of §5.7 and a
   compaction test (a first-link hydration leaves only the edits made during it).
3. **Runtime:** a delta round in `account-sync.ts` behind the fallbacks in §5.5, for the
   automatic `synchronize` operation only (§4.4). It recovers the journal, reads pages,
   computes W through ports, reads the rows of W with r and rechecks the closure (§4.5),
   plans, runs the merge-induced spine check, journals (hosted writes only), applies and
   completes. Also `localAccountSyncEntity` and `localProfileEntity` (§5.7) with
   `portabilityEntities` rebuilt on them, journal v2 recovery, and both audits.
4. **Ports:** `AccountHttpPort.readChanges` and `readDigest`, and the `AccountStorePort`
   delta commands. The contract-test binary implements them.

### 8.4 Order

1. **Step B** freezes §8.1.
2. W1 steps 1–3 and W2 steps 1–2 run in parallel; W2 tests against a fake HTTP port.
3. W1 steps 4–6 and W2 steps 3–4.
4. W4-C runs the integration: the simulator, the fixture scenarios and the benchmark.
5. Mac release at 15 (owner), then the combined hosted push (owner), in the order of §6.

### 8.5 Tests

- **Unit:**
  - each closure rule R0–R7 and R3b with a minimal history that fails without it;
  - the fallback conditions;
  - journal v2 encoding and each recovery branch of §5.4, including a refused local finish
    (baseline = today's lost-reply rule, `force_full` set) and a transport error (entry kept);
  - key-scoped compaction: an edit landing between the context read and the row read, and a
    local trigger side effect outside W, both keep their entries;
  - settled-key compaction: the round's own writes leave no entry, an edit after r that
    leaves its key unequal keeps its entry;
  - the closure recheck at r (§4.5): a time session added on an Occurrence in W between the
    lookups and the row read joins W, so D39 does not delete the Occurrence; three moving
    reads fall back to full;
  - a round with no seeds stores the read's head (§4.2);
  - a key in W that differs from H only where `sameShape` bridges: no write, entry
    compacted, I2 (under same) still holds;
  - a delta apply reply row with `value: null` deletes the baseline row;
  - the local audit drops a candidate that is same and appends one that is not;
  - two consecutive rounds that differ only in a rowless working key get distinct
    idempotency keys;
  - a tombstone for a key absent from B, and an unknown kind in a delta page (`force_full`);
  - the audit cadence with a clock in the future.
- **Equivalence property test** (§4.3).
- **SQL smokes** (above), run by the Supabase rehearsal.
- **Simulator:**
  - `tests/sync-chaos.sim.test.ts` and `scripts/sync-chaos.mjs` gain a `--mode delta` that
    plays the same campaign delta-first, and compares end states with the full-only run;
  - crash injection at each step in §7, and edits injected during the local phase;
  - a conflict reviewed and answered while delta rounds run;
  - a 35-day offline catch-up scenario with horizon generation on both sides and a schedule
    change;
  - a backup-restore scenario;
  - every `tests/sync-known-bugs.*` case runs in both modes, plus the two-slots-moved case;
  - I1 (row hash) and I2 (same) are asserted after every step.
- **Benchmark** (`tests/account-sync-delta.bench.ts`, on the `year` fixture and its two
  doubled variants), timing, with JIT and with `node --jitless`:
  - a full round;
  - a one-day delta: 10 local and 10 web marks, one day of horizon generation on both sides
    (the hosted 00:05 UTC `/api/occurrences/sync` run and local generation), the day's
    reminder-delivery updates, and one schedule edit;
  - a 35-day catch-up;
  - the first round after a first link (expected: a delta round over the edits made during
    the link, not a second full round; §5.5).
  It records |W| and R0's share of W, and on hosted the
  `EXPLAIN (ANALYZE, BUFFERS)` of `read_account_sync_changes` and of the apply's step-2 and
  step-5 projections, plus the time the apply holds the advisory lock and the head. W1 also
  measures the staging and commit-time trigger cost on the 7,613-row insert.
- **Benchmark target:** the one-day delta round finishes in under 1 s with JIT and under 3 s
  jitless on this machine (measured planner today: 40 ms and 160 ms), with no read or reply
  above 1 MB. On each doubled fixture (two years of history; twice the Behaviors with weekly
  edits) the one-day delta's time and |W| must not grow by more than 20%. Cost follows the
  changes, not the account. If the second fixture fails on R0, W1 narrows R0 (§4.2).

## 9. What changes in records (done by the implementing tickets)

- **`docs/DATA_MODEL.md`:** the change index, the staging and commit-time sequence, the delta
  RPC, delta mode, the receipt columns and contract 15.
- **`docs/DESKTOP_DATA_MODEL.md`:** migration 0035, the baseline rows, the change log and its
  table map, journal v2, the fallbacks, the audits and the store-migration rule.
- **`docs/SUPABASE_WORKFLOW.md`:** force resync after replica-mode maintenance, after a restore
  (mandatory), and after a migration that changes projected output; the data-migration rule;
  the projection-migration check.
- **`docs/RULES_REGISTER.md`:** the rows in §10.
- **`docs/TICKETS.md` and `STATUS.md`:** at start and at completion.
- **Impact:**
  - Web: none visible. Hosted writers pay statement-time staging and a commit-time upsert
    (W1 measures).
  - Desktop: faster rounds.
  - Marketing: none.
  - Future iPhone: this is what makes the no-JIT budget reachable for ordinary rounds.
  - Messaging: none.

## 10. Draft of D40 and proposed register rows

> ## 2026-12-10: Account sync reads only what changed since the device's last sync (D40)
>
> Ticket 410 measured a full account sync round on a one-year account of 17,749 entities at
> 12.4 s on a desktop-class machine. That round moves an 11.4 MB snapshot each way, and the
> merge alone takes 24 s without a JIT. Account sync becomes incremental.
>
> - **Cursor.** Hosted keeps one change sequence per account. Every synced write takes the
>   next number once per transaction, at commit and in commit order, whoever writes it: web,
>   MCP, import, restore or sync. A device stores the cursor it last agreed with hosted.
> - **Delta round.** A device reads the rows changed after its cursor and its own logged
>   changes. It merges only those rows and the rows the merge rules need beside them (the
>   working set), with the same resolver and unchanged rules. Hosted accepts the result only
>   if no other write committed since the read. A delta round must give exactly what a full
>   round would give. The simulator checks both against each other.
> - **Full round stays.** First link, local BehaviorLog restore, conflict review, an update of
>   the device's contract, a cursor older than 90 days, a large catch-up, an edit that
>   interrupts a round's local writes, or any detected disagreement runs today's full round.
>   Published Macs (contracts 8–13 today) keep the full round unchanged.
> - **Contract 15** is additive. It needs the contract-14 floor that is already waiting and
>   raises no floor beyond it. A device behind a floor raise sees "Update required to
>   synchronize" exactly as before.
> - **Retention.** Hosted keeps the ids of deleted rows for 90 days so that devices can learn
>   of the delete. Account deletion removes them at once.
>
> Platform impact: web, none visible. Desktop: SQLite schema 35 and the delta round.
> Marketing: none. Future iPhone: ordinary rounds fit the no-JIT budget; first link does not
> change. Messaging: none.

**Proposed `docs/RULES_REGISTER.md` rows** (IDs assigned by the implementing ticket):

| Rule | Value | Where |
|---|---|---|
| Tombstone retention before a cursor needs a full resync | 90 days | `purge_account_sync_tombstones` |
| Delta rows read before a device falls back to full | 20,000 rows or 16 MiB | `ACCOUNT_SYNC_DELTA_MAX_ROWS`, local runtime |
| Local change keys before a device falls back to full | 20,000 | local runtime |
| Working-set share of the baseline above which a full round runs | 50% | local runtime |
| Delta page size (default and maximum) | 2,000 and 5,000 rows | `read_account_sync_changes` |
| Largest single transaction a delta page carries | 10,000 rows | `read_account_sync_changes` |
| Hosted digest audit and local log audit cadence | 24 h (or a stored time in the future) | local runtime |
| Delta replans after "The hosted account changed during synchronization." before a full round | 1 | local runtime |
| Merge-induced spine expansions before a full round | 1 | local runtime |
| Row reads at r that may still grow W before a full round | 3 | local runtime (§4.5) |

## 11. Owner questions

*Resolved December 19, 2026 (`docs/DECISIONS.md` D42, and deployed in hosted contract 15 / Cadence for Mac 0.1.21): 90-day retention confirmed (Q1); 24-hour hosted digest audit confirmed (Q2); hosted push + Mac 0.1.21 rollout completed (Q3); writer floor 14 confirmed and pushed (Q4); rare full rounds on iPhone accepted for v1.0 (Q5); §8.5 `year-2x-behaviors` confirmed as a per-change target and ~1.1 MB 35-day catch-up page accepted without a byte cap (§12 D2-6, E4).*

1. **Retention.** Is keeping the ids (no content) of deleted rows for 90 days acceptable,
   given that account deletion removes them at once? A shorter window sends more devices
   offline that long to a full round.
2. **Audit.** Is a daily hosted digest comparison acceptable? It costs about 1.5 s of hosted
   time per active device per day, and a mismatch silently runs one full round. (The local
   audit costs no hosted time.)
3. **Rollout window.** Delta sync cannot ship without the contract-14 floor
   (`20261210180833`), which is pushed in the same hosted push. Which window do you accept:
   (a) release one Mac build at 15, skipping a separate 14 release, then push all four
   migrations at once, so updated Macs show a failed sync until the push; or (b) push first,
   so published Macs show "Update required to synchronize" until the build is out? Either way
   the two steps should be minutes apart. Releasing a contract-14 build first, then 15 later,
   is also possible but repeats the window.
4. **Floor.** After that push the floor is 14, and Macs on 8–13 must update. Delta sync adds
   no further raise. Confirm that a 14 floor is acceptable at the time of the push.
5. **iPhone.** The full rounds that remain (first link, fallbacks, conflict review, after an
   update) still exceed the no-JIT budget on the measured account (planner 24 s jitless
   here). The round right after a first link is not one of them: settled-key compaction
   (§5.2) removes the hydration's own log entries, so that round is a small delta, and the
   benchmark checks it (§8.5). Is a slow but rare full round acceptable for the iPhone? The
   alternative is a separate streaming first-link design.

## 12. Review answers

Three adversarial reviews (convergence C, durability D, compatibility and security S) were
answered on December 13, 2026, then a completeness review (round 1, R below). Each finding
was checked against the code.

| # | Finding | Answer |
|---|---|---|
| C1 | Step 2 reads the head without a lock; a writer mid-transaction gets seq K+1, the apply takes K+2 and the cursor skips it | **Changed.** Real. Step 2 reads the head and W in one statement, and step 5 requires the apply's own seq to be `baseCursor + 1` (§3.2). The suggested early `FOR UPDATE` on the head was not taken: a head held before row work deadlocks against a product transaction that holds row locks and waits for the head. Race smoke added (§8.2) |
| C2 | The baseline is both merge ancestor and hosted mirror; the lost-reply rule needs the device's row as ancestor | **Changed.** Real. A refused local finish records today's `lostReplyBaseline` restricted to W and sets `force_full`, so the next round is exactly today's full round on today's baseline (§5.4 item 4). No ancestor table: the full round is the simplest rule that is equal to today by construction, and the delta round's short window makes it rare |
| C3 | Compaction by seq alone deletes entries of keys outside W (h moved; local trigger side effects) | **Changed.** Real (0032 and 0033 triggers confirmed). Compaction is key-scoped: only entries with `seq <= r` whose key is in W are deleted; everything else, including side effects and the round's own writes, seeds the next round (§5.2). The stored high-water and the three-expansion cap are gone |
| C4 | Local triggers log nothing during first link; the first-link guard misses eight tables | **Changed.** Real (`reminder_deliveries`, `travel_settings`, `day_notes`, `periods`, `behavior_source_links`, `occurrence_source_matches`, `occurrence_moves`, `behaviorlog_import_runs` have no revision trigger). Triggers log unconditionally; first link compacts at r read before L; local-only stores prune at start (§5.1, §5.5). Crate test added |
| C5 | Nothing audits I2 | **Changed.** A daily local audit appends entries for keys that are not same (§5.6; its composition is pinned in round 1, R2 and R5); store migrations that touch a synced table set `force_full` and recreate the triggers, with a crate test |
| C6 | Idempotency key misses `workingKeys`; two zero-write rounds collide | **Changed.** The key adds `sha256(workingKeys)` and the baseline token; `workingKeys` must be sorted and unique; a plan without hosted writes no longer calls the apply (§3.2) |
| C7 | Conflict review in delta mode is unspecified | **Changed.** Real gap, but the reported loop does not occur with the existing loop: `plan` and `answer` are separate full operations. The design now says only automatic `synchronize` may be delta; review stays full (§4.4) |
| C8 | STABLE readers cannot create a head; an absent head's epoch is undefined | **Changed.** Migration A backfills one head per profile and a profile insert trigger creates new ones; a missing head means `no_profile` (§2.1) |
| C9 | `entity_id uuid` cannot hold text ids; profile key is `'profile'` | **Changed.** Confirmed in `account_sync_snapshot()`. `entity_id text`, `ids text[]`, profile key `('profile','profile')`; 25-kind round-trip smoke (§2.1, §8.2) |
| C10 | `value: null` for kinds a reader does not know breaks the strict 15 parser | **Changed.** The delta read omits unknown kinds and fixed rows; the 15 runtime sets `force_full` on an unknown kind and ignores a tombstone absent from B; contract-16 simulation in the RPC smoke (§2.2, §6) |
| C11 | R3 misses `oneSlotPerStartTime` dropping a slot neither side deleted | **Changed.** R3b for slot moves, plus a general merge-induced spine check that expands once and otherwise falls back to full; known-bugs case added (§4.2) |
| C12 | Baseline for W\T set to merged_W breaks I1 | **Changed.** Baseline rows of W are H_W with the reply's rows for T (§5.2) |
| C13 | Hosted migrations that change projection without data writes break I1 | **Changed.** Such migrations call `force_resync_all()` or bump the contract; a migration check enforces it (§2.1, §8.2) |
| C14 | The local trigger key mapping is undefined | **Changed.** Table of 25 kinds, their local tables and logged keys, with `profiles` and `travel_settings` both logging `('profile','profile')`; column-by-column crate test (§5.1) |
| D1 | Same race as C1, and the full apply's cursor at 15 | **Changed.** As C1. The full apply at 15 runs `set constraints all immediate` and reads its cursor and snapshot consistently (§3.1) |
| D2 | Delta lost-reply rule contradicts `lostReplyBaseline`; all `localWrites` keys are unwritten | **Changed.** As C2: every `localWrites` key keeps its `localRows` version, then a full round. The entry is discarded only on a definite refusal; a transport error keeps it (§5.4). The amendment to I1 is that I1 holds only while `force_full = 0` |
| D3 | Idempotency key misses `workingKeys` | **Changed.** As C6 |
| D4 | h can cover keys never added to W | **Changed.** As C3 |
| D5 | `uuid` keys | **Changed.** As C9 |
| D6 | Missing head semantics | **Changed.** As C8 |
| D7 | Projection changes without row writes, hosted and local | **Changed.** As C13 and C5 |
| D8 | Full-mode recovery cursor is unspecified | **Changed.** Full recovery always sets `force_full` and never takes a cursor from a receipt (§5.4 item 2) |
| D9 | Day-note checkpoint plans in delta mode | **Changed.** A delta plan with a checkpoint reruns full; day-note recovery is unchanged (§4.4) |
| D10 | After PITR, new seqs reuse numbers above the restored head | **Changed.** The force-resync step after a restore is mandatory and the doc states that `p_after > head` is a partial guard (§2.1, §7). Mixing a timeline id into the epoch was not taken: whether a Supabase restore changes any value a function can read is not verified, so the design does not rely on it |
| D11 | Head lock order against row locks; multi-user transactions | **Changed.** Sequence assignment moved to commit time, in `user_id` order, after all row work (§2.1). The cross-user list is corrected |
| D12 | Audit stops when the clock jumps back | **Changed.** Audits also run when the stored time is in the future (§5.6) |
| S1 | Same race as C1 | **Changed.** As C1 |
| S2 | Hosted is at 13; 15 needs the floor-14 migration; published Macs speak 8–13 | **Changed.** Confirmed in `STATUS.md` and `20261210180833`. §6 states the real order; owner questions 3 and 4 rewritten |
| S3 | Grants for `account_sync_project_rows` and the DEFINER helpers | **Changed.** INVOKER helpers granted to `authenticated` with no user parameter; DEFINER functions `search_path = ''` and revoked from all API roles; service-role grant for the purge only (§2.4) |
| S4 | `uuid` keys | **Changed.** As C9 |
| S5 | Missing head | **Changed.** As C8 |
| S6 | Statement-time head locks create deadlocks with the apply's row locks | **Changed.** Real. Commit-time sequence through a deferred constraint trigger that runs at the transaction's last event; deadlock case in the write smoke (§2.1, §8.2) |
| S7 | Unknown kinds for older readers; cross-row rules live in JSON-level projection | **Changed.** Omission rule as C10; the delta read runs the same `project_account_sync_snapshot` over the page plus controlling rows; rule-control registry with a SQL test (§2.1, §2.2) |
| S8 | The update comparison cannot use the shared projection; a hand list misses new columns | **Changed.** The trigger compares whole rows minus a `noise` list, so only over-reporting is possible; every-column SQL test (§2.1) |
| S9 | The benchmark cannot show cost follows change | **Changed.** Two doubled fixtures, |W| and R0 share, jitless timings, hosted `EXPLAIN (ANALYZE, BUFFERS)`, a realistic one-day delta, and a pre-specified R0 narrowing (§4.2, §8.5) |
| S10 | Data migrations hold every user's head; Migration A locks | **Changed.** Commit-time assignment holds heads only during commit; data-migration rule, `lock_timeout` in Migration A and a `NOT VALID` receipt check (§2.1, §3.2) |
| S11 | Deferred constraint triggers write after T is computed | **Changed.** The apply runs `set constraints all immediate` before T, the fingerprint and the reply (§3.2) |
| S12 | A cursor added in `account_sync_snapshot()` leaks below 15 | **Changed.** The cursor is added only in the contract-15 wrappers. The first answer also said a replayed full receipt returns a stored cursor; that was wrong and is corrected in round 1 (R4 below) |
| S13 | No pg_cron; purge needs an index, batching and a grant | **Changed.** Purge is a service-role-only public function called from the daily maintenance route, per user in batches, with a partial index; the multi-user writer list is corrected (§2.3, §2.1) |

**Round 1: completeness review.**

| # | Gap | Answer |
|---|---|---|
| R1 | The `lookups` type of `accountSyncWorkingSet` is undefined | **Changed.** §4.5 pins the types: a pure, re-entrant function that returns `lookup`, `closed` or `full`; three lookup ops (`keys`, `kinds`, `match`); `ACCOUNT_SYNC_LOOKUP_FIELDS` lists every `match` (contract parent edges, twins by `behavior_id` + `local_date`, `local_id`, `target_local_id`, move chains, day notes by date). The store answers over B and L only; core derives H = B ⊕ Δ_H. §5.3 pins the store's JSON shapes |
| R2 | How a local value is formed for keyed reads, the row hash and the audit | **Changed.** Verified: `portabilityEntities` composes the profile from `profiles.timezone`, `travel_settings` and `travelHabitSyncJson`, defaults `category.description`, strips `note_shortcut_state.user_id`; the resolver's `normalize` does the rest; Rust's `normalized()`/`profile_value()` already reproduce it for the compare-and-set. §5.7: TypeScript is the single composer for the planner, hashes and audit; Rust returns raw rows (`import::snapshot_rows`) and composes only to compare; a contract test pins Rust against TypeScript |
| R3 | Account deletion: child cascades may stage keys before the head goes | **Changed.** Heads reference `profiles` and changes reference heads, both `on delete cascade`; the commit-time upsert joins staged keys to the locked heads and drops the rest (§2.1) |
| R4 | S12: a full replay re-projects the snapshot; it has no stored cursor | **Changed.** Confirmed in `20261027221625`. At 15 the replay reads the head and the re-projected snapshot in one statement (§3.1) |
| R5 | I2 under the row hash fails for `sameShape`-bridged keys | **Changed.** I2 is stated under same; the local audit drops candidates that are same; simulator and unit test (§5.2, §5.6, §8.5) |
| R6 | The round's own writes seed the next round; a first link forces a second full round | **Changed.** Settled-key compaction in every completing transaction, compared with Rust's existing compare-and-set values against the new baseline row (§5.2); first link, benchmark and owner question 5 updated |
| R7 | 0035 cannot compute `row_hash` in SQL | **Changed.** No backfill: `baseline_json` becomes nullable and serves the first, forced full round, whose completion writes the rows with TypeScript hashes. Rust never hashes. 0035 rebuilds `account_sync_baselines`, which no table references, so it does not join `TABLE_REBUILD_VERSIONS` (§5.1) |
| R8 | Delta reply rows for deleted keys | **Changed.** `rows` lists every key of T; `value: null` deletes the baseline row (§3.2) |
| R9 | A round with no seeds never advances the cursor | **Changed.** It stores the read's head with `auth_advance_sync_cursor` (§4.2, §5.3) |
| R10 | The closure is not checked again at r | **Changed.** `auth_read_sync_rows` returns `newLogKeys` since `h0`; the closure reruns on the rows at r; three moving reads fall back to full (§4.5) |
| R11 | Retry count, expansion limit, trigger count, the no-op rule | **Changed.** One replan, then full (§5.5, §7); register rows for the replan, the expansion and the recheck limits (§10); 80 triggers (§2.1); `delta_cursor` justified by `account_sync_current_contract()` and the contract-14 precedent (§6) |
| R12 | Unresolved S12, C5/D7, C14, C3/C4 residue | **Changed.** As R4, R2 and R5 (audit composition), R2 (C14), R10 and R6 |
| R13 | Round 2 critic minors: `occurrence_move.occurrence_id` lookup, row-hash wording and digest cast, signatures of the three frozen core APIs, pending day-note checkpoints, product triggers writing synced rows, `validate_row_write`, `accountSyncSame` normalizes first, `travelSettings` non-null | **Changed** by the orchestrator (§4.2, §4.4, §4.5, §5.3, §5.6, §8.1) |

**Implementation (Ticket 410 Part A).** Where the build differs from the text above, found
while building and testing it on December 13, 2026. Each is recorded in `docs/DATA_MODEL.md`
or in the code that holds it.

| # | Divergence | Why |
|---|---|---|
| I1 | The rule-control registry (`cadence_private.account_sync_rule_controls`) is created in Migration A, not B | The commit-time staging in Migration A reads it to stage the dependent rows of a controlling change; Migration B adds the contract-15 row (`delta_cursor`, row-local) and the delta read uses it to add controlling rows to a page |
| I2 | A rule whose decision reads only its own row is registered with `controlling_kind` null (row-local), so the SQL rule-list test covers every rule in the resolver | Without it the rule list could not be compared one to one with the registry |
| I3 | The delta apply distinguishes two refusals, both with the existing text "The hosted account changed during synchronization.": a plain one (head moved, or the apply's own seq is not `baseCursor + 1`) and one with HINT `account_sync_force_full` (another epoch, a W fingerprint mismatch at the cursor, `T ⊄ W`) | A plain refusal is a race that one replan at the new cursor resolves (SYNC-08); the hinted ones mean the device's view is wrong and only a full round helps. No new text |
| I4 | R3 re-parents only on the narrow parent fields (`schedule.behavior_id`; `schedule_slot.behavior_id`, `behavior_schedule_id`; `occurrence.behavior_id`, `behavior_schedule_slot_id`, `behavior_configuration_event_id`), and R3 does not continue through an unchanged Behavior or category | A Behavior's own references are read with the spine; following them pulled whole Behaviors into W with no rule reading them (the equivalence test shows the narrower closure is enough, and each rule is load-bearing under mutation) |
| I5 | R3 also roots at a configuration event that is deleted or new | Occurrences reference configuration events, and the B10 and current-configuration rules read them together |
| I6 | `workingKeys` must include the keys a plan writes to the hosted account that were minted during planning (new ids) | `T ⊆ W` is checked against `workingKeys`; Part C must add them before computing the idempotency key |
| I7 | Lookup rows in `ACCOUNT_SYNC_LOOKUP_FIELDS` are deduplicated by (kind, fields) with the rule names joined | Several rules ask the same question; one lookup answers them |
| I8 | R5 adds the BehaviorLog mapping rule (mappings that share `import_run_id`, `record_type` and `external_id`) and nine more unique keys: the mapping lookup, mapping and import-run identities, the two one-applied-per-preview indexes (spine), the running-session-per-Occurrence index (R2) and the time-session primary key | The unique-index list against the declared R5 keys (SQL smoke) found them; 68 indexes are declared |
| I9 | `accountSyncMergeSpineCheck` compares per key: a spine row is changed when its merged value equals neither L nor H. A row the merge dropped that one side also dropped is not reported | That is the literal §4.2 text; the case that matters (each side moves a different slot to one start time, so the merge drops a slot neither side deleted) is reported and tested |
| I10 | The working-set share check (SYNC-04) is in core: `accountSyncWorkingSet` returns `full` with reason `working_set_large` | One place for the rule, with `now`-free inputs; the runtime does not need its own count |
| I11 | The contract-16 kind-addition simulation is in `tests/sql/account-sync-delta-smoke.sql` (it overrides `account_sync_current_contract()` inside a rolled-back transaction); the RPC smoke checks instead that every kind a contract-15 delta read returns is in the contract-13, 14 and 15 shapes | The RPC smoke runs against committed state and cannot install a temporary contract |
| I12 | The registry fix covers every public relation (41 added) and every authenticated function (117 names; the audit deduplicates overloads), and adds `SERVICE_ROLE_ONLY_FUNCTIONS` (seven, the purge included) | §1 named the gap for account sync only; the audit compares the whole catalog, so a partial list kept failing |
| I13 | The purge parameter is `p_max_users` (accounts per call, 100 from the maintenance route, up to 50 calls), not rows | Purging per account holds one head at a time and matches the per-user batching of §2.3 |
| I14 | `lib/db/database.types.ts` was edited by hand for the receipt columns and the three new functions | A full regeneration from the local stack also rewrites about 600 lines of drift that predates this ticket and breaks the type check; that is left for a separate change |
| I15 | The SQL smokes commit real transactions through `dblink` to host `db` on the local stack's Docker network | `dblink` refuses a trusted loopback connection for a non-superuser; commit order, the race and the deadlock case need committed transactions |
| I16 | Measured commit-time cost on the local stack: 74.6 ms for a 7,613-row insert (8.4 ms more while staging), against the §1 estimate of about 70 ms in all; a 20-row update adds 0.36 ms and 0.52 ms | Recorded in `docs/DATA_MODEL.md`; the hosted figure will differ |
| I17 | The equivalence property test (`tests/account-sync-delta-equivalence.test.ts`) draws histories from a pure generator in `tests/helpers/account-sync-delta.ts`, not from the simulator's operation generators named in §4.3. It covers the simulator's families as graph edits: Occurrence marks, notes, deletes, regenerated twins and added completed Occurrences; time sessions; slot add, move and delete; schedule delete; reconfiguration; renames and recategorization; Behavior archive, end (with the later empty Occurrences removed), delete and routine attach or detach; day notes, place labels, reminders and the time zone. Imports, mappings, periods and source links are not generated | The simulator's operations (`tests/helpers/sync-chaos/ops.ts`) are asynchronous edits through the Mac store and the hosted database, so they cannot drive a pure core test. The simulator's own delta-first campaigns (§8.5, Part D) run those operations against W |
| I18 | Part A fix, chaos seed 52 (`20261213140000`). The full apply at 15 checks `mergedFingerprint` against the snapshot read with the head before `set constraints all immediate`, as contracts 8 to 14 do, and replies with that snapshot; its cursor is its own seq `s` only when `s` is that head plus one and every key of `s` projects as in the reply, otherwise that head. A delta apply whose post-trigger W differs from the merge refuses with the force-full hint instead of "…differs from the accepted merge." (§3.1, §3.2 step 5; D1 and S11 answered the cursor and T, not the merge check) | Migration B checked the merge after the deferred triggers. `verify_behavior_routine` fills a parent's default shared times when a written child's parent has none, a row the device's merge does not hold, so at 15 every retry refused and the device stalled (seed 52: a BehaviorLog restore on a Mac cleared a parent's shared times and archived its sub-behavior). At 14 the same round applies and the fill arrives as a hosted change next round. A cursor below `s` only makes the device reread rows it holds; a "differs" refusal in a delta round would be retried unchanged. Because the reply's snapshot already holds `s`'s own rows when the cursor falls back to the head, I1 (§5.2) and the closing line of §3.1 are stated with that exception: a baseline key whose change row lies after the cursor may hold its later value until the next delta read. A device must accept such a cursor (it is never behind its stored cursor), treat a reread row equal to its baseline row as no change, and run the full round on the force-full hint from a delta merge mismatch |

**Implementation (Ticket 410 Part B).** The store half, built and tested on December 13, 2026.

| # | Design text | Built |
|---|---|---|
| B1 | Part B (store): the change-log triggers log "unconditionally" (§5.1) | **Built differently.** The triggers log while the store is linked: an `account_link_metadata`, `account_sync_baselines` or `account_first_link_attempts` row exists. A first link always has the metadata and the attempt, so its writes are logged as §5.5 needs; a local-only store logs nothing, so the log stays bounded between restarts, not only at the startup prune (which is kept) |
| B2 | Part B: an update logs "whenever any column changes" | **Built differently.** Every `UPDATE` logs, with no column comparison (a no-op update only adds a seed). An update that changes `id` logs the old and the new key |
| B3 | Part B: `logMark` is `max(seq)` (§5.3) | **Built differently.** It is the largest `seq` the log ever assigned (`sqlite_sequence`), equal to `max(seq)` while the newest entry exists. It never moves back when compaction deletes the newest entries |
| B4 | Part B: what a completion without `rowHashes` does (today's runtime at 14) | **Added.** It keeps `baseline_json`, and deletes the baseline rows, the digest, the cursor and the whole log. The next round is full anyway (no cursor), rows from an older round would be stale, and the log would otherwise grow while no runtime reads it. `logMark`, `rowHashes` and `cursor` come all or none (`cursor` may be null); half of them is "Account synchronization result is invalid." |
| B5 | Part B: who writes `force_full` and `digest_checked_at` for the triggers that are not store transactions (§5.5, §5.6) | **Added.** `auth_record_sync_check {forceFull?, digestCheckedAt?}`: sets `force_full` (never clears it; a completed full round does) and records the hosted digest audit's time. A local BehaviorLog restore sets `force_full` inside its own transaction, so the runtime cannot miss it |
| B6 | Part B: the delta apply's compare-and-set | **Tightened.** `auth_apply_account_sync_delta` and `auth_advance_sync_cursor` also require `force_full = 0` (a baseline waiting for a full round is stale for a delta round). `workingKeys` must be distinct, and every `baselineRows` key must be in `workingKeys`, once ("Account synchronization result is invalid.") |
| B7 | Part B: the delta apply's other effects | **Added.** It also sets `completed_at` and the `account-sync` row of `sync_cursors` to the new token, as `auth_complete_account_sync` does. `auth_record_sync_lost_reply` takes an optional `completedAt` for the outbox (the store's clock otherwise) |
| B8 | Part B: row copies for `keys` | **Pinned.** `auth_read_sync_rows` and a `keys` lookup return one copy per requested key, in request order, without duplicates, both copies `null` for an absent key; `kinds` and `match` return every id found in either copy, sorted by id. A `match` reads both copies of each such id by id, so a copy is `null` only when that row is absent, never because its field differs between B and L (a December 1 lookup that finds, through B, a day note moved locally to December 2 still returns its L copy; a null there would read as a deletion, and a later answer wins per key). `baselineJson` built from rows is `{schemaVersion: 1, userId, entities}` sorted by kind then id, without `fingerprint` (after a delta round the token is not a snapshot fingerprint; the runtime reads `fingerprint` as optional) |
| B9 | Part B: the lookup indexes (§5.1, "an index where a listed column lacks one") | **Built differently.** Without table statistics SQLite prefers the covering primary key of `account_sync_baseline_rows` to an expression index, and on the local tables the `user_id` prefix of any index to an index that starts with the field (a partial or UNIQUE one). So the baseline query names its index (`INDEXED BY`; the pair `behavior_id`, `local_date` uses `local_date`'s), and every local lookup field gets a `(user_id, field)` index unless one exists (26). A crate test runs `EXPLAIN QUERY PLAN` for every row on both copies |
| B10 | Part B: constraints beyond §5.1 | **Added.** `account_sync_baselines` is rebuilt `STRICT`, with the cursor triple all set or all null, `hosted_cursor >= 0`, `cursor_contract >= 1` and a lowercase-hex digest; `row_hash` is lowercase hex; `kind` and `entity_id` are non-empty in both new tables. Both Disconnect paths delete the whole log; the baseline rows go with their baseline (`ON DELETE CASCADE`) |
| B11 | Part B: `ACCOUNT_SYNC_LOOKUP_FIELDS` is part A's (core) | **Through a copy.** Part A had not merged, so `tests/fixtures/account-sync-lookup-fields.json` holds the list from §4.5 and the contract parents, and a crate test compares `delta::LOOKUP_FIELDS` with it (kind and fields; the rule text is descriptive). `tests/account-sync-lookup-fields.test.ts` compares core's constant with the same file, so the three lists cannot drift |

**Implementation (Ticket 410 Part C).** The runtime half, built and tested on December 13, 2026.

| # | Design text | Built |
|---|---|---|
| PC1 | §4.2: the spine check reads the references of a changed spine row | **Built differently.** `spineReferences` reads a superset: a `keys` lookup over every kind for each changed id, plus a `match` on every single-field row of `ACCOUNT_SYNC_LOOKUP_FIELDS`. `accountSyncParents` is not exported from core, and a superset can only add rows to W, never miss one |
| PC2 | §5.4: the delta journal entry (`epoch`, `baseCursor`, `workingKeys`, `logMark`, the hosted rows) | **Added.** It also stores `expectedCursor` (the store's cursor at planning, for the apply's compare-and-set) and the exact hosted request (`hostedRequest`). `hostedRows` is Δ_H as read. Recovery replays `hostedRequest`, so the hosted receipt check answers with the stored reply or commits late; both finish locally |
| PC3 | §5.4: a round with no hosted writes | **Pinned.** It writes no journal entry and calls no hosted apply; the read's head is the new cursor. If the store refuses that finish, nothing committed anywhere, so the runtime records nothing and runs one full round (`local_finish_refused`) |
| PC4 | §5.4: the lost reply | **Extended.** A reply that does not parse (wrong epoch, cursor behind `baseCursor`, rows outside W, a different fingerprint) is handled as a lost reply: `auth_record_sync_lost_reply`, then a full round (`invalid_reply`) |
| PC5 | §5.4: recovery of a full (version 1 or 2, `mode: "full"`) entry | **Kept.** Today's recovery, unchanged; it does not set `force_full`, because its completion (no `rowHashes` before this part, B4) clears the cursor and the next round is full anyway |
| PC6 | §5.4: "a definite refusal" | **Defined.** A hosted error with a non-empty string `code` (PostgREST and Postgres errors). A transport error or a timeout carries none: the entry stays and the error is thrown, so the round reports a failed sync and the next one replays |
| PC7 | §5.6: the local log audit | **Narrowed.** It runs at the start of the first attempt of a round when due, skips keys already in the log, compares the remaining baseline rows with the local rows (`accountSyncSame`), and appends the differing keys with `auth_append_sync_log`. A local row it cannot compose is a planner fault (full round) It appends; it does not force a full round |
| PC8 | §5.6: the hosted digest audit | **Narrowed.** It compares only when the hosted digest is at the device's epoch and cursor (head equals cursor); otherwise it waits for a later round. A hosted account without `read_account_sync_digest` (PGRST202) skips it. A mismatch sets `force_full` and runs one full round (`digest_mismatch`) |
| PC9 | §8.3: count delta and full rounds by reason | **Built through the log port.** Each round logs `account_sync_round` with `{mode: "delta", state}` or `{mode: "full", reason}`. The Mac counts them in memory (`accountSyncRoundTally`) and prints them only in a test run or the sync simulator with `CADENCE_SYNC_ROUND_LOG=1` (documented in `.env.example`, outside the part's listed paths; Vite exposes no such variable to a build); nothing a person sees changes |
| PC10 | §5.7: the pinning test | **18 kinds.** `tests/local-runtime-delta-sync.test.ts` writes one row of every kind the store composes, except the connector and import kinds, which need a connector run; the comparison of the composed value with the store's own `local_entity_value` happens in the store's settle (Rust), which the test drives |
| PC11 | §8.3: a full-only switch | **Added.** `synchronizeAccount(..., { deltaRounds: false })` runs every automatic round full (reason `full_only`). Tests use it; there is no setting a person sees |
| PC12 | SYNC-02: 16 MiB of delta | **Measured as JSON.** The runtime adds the JSON length of each page; above `ACCOUNT_SYNC_DELTA_MAX_BYTES` it runs one full round (`hosted_delta_large`) |
| PC13 | §8.5: an edit during the first link | **As written.** The link's `expectedRevision` guard refuses an edit between its read and its commit only on a table with a revision trigger; the eight tables of C4 (a day note, for example) have none, so such an edit commits and keeps its log entry, because the link compacts at the mark it read before the local rows. The test saves a day note inside the runtime first link's local commit: the first automatic round is a delta round that pushes it. A second test covers an edit made after the link |
| PC14 | §5.4: the first link and the "ignore" choice | **Added.** The ignore choice sends the cursor of its own hosted read, so the baseline it records carries a cursor and the next round can be delta |
| PC15 | §5.5: `local_change_large` | **Extended.** Also used when the context's key list does not match its count (the store sends no list above SYNC-03) |
| PC16 | §8.5: one test per §5.5 fallback | **Split by store.** The precondition fallbacks (`no_cursor`, `contract_changed`, `force_full`, `local_change_large`) are pure tests; `too_large`, `hosted_delta_large`, `working_set_large`, `day_note_checkpoint` (a staged checkpoint), `planner_error`, `closure_moving`, `merge_induced_spine_change` and `invalid_reply` run over the in-memory store; `force_full`, `resync_required`, `delta_unavailable`, `unknown_kind`, `head_moved_twice`, `hosted_force_full`, `digest_mismatch` and the refused local finish run over the real store. A plan that itself carries a day-note checkpoint has no runtime test (core's resolver tests cover the plan) |
| PC17 | The bridge list | `package.json` (`desktop:contract:test`) gained `tests/local-runtime-delta-sync.test.ts`, outside the part's listed paths, so the contract run covers the real-store tests |

**Implementation (Ticket 410 Part D, benchmark).** The fixtures and the benchmark, built and run on December 13, 2026 (measurements in §1.1).

| # | Design text | Built |
|---|---|---|
| D2-1 | §4.2 R3b: "R3 applies to each of them" | **Narrowed (core).** R3 applies to the group only when the group holds a slot other than the moved one, in any copy. `oneSlotPerStartTime` drops a slot only where two share a schedule and a start time, so a slot alone in its group drops nothing and its unchanged Occurrences need not come in; a new or re-parented slot is still an R3 root through R3. The benchmark found it: every schedule edit pulled the moved slot's year into W (one-day delta 1.8–2.5 s, \|W\| 1.6–1.8k; now 0.77 s, about 460). Test: "R3b: a time moved to a start no other time has keeps its own history out (D2-1)" in `tests/account-sync-working-set.resolver.test.ts`, which fails without the change; the equivalence test passes, and a one-off run of 1,500 slot-heavy and 2,000 more random histories through it passed too |
| D2-2 | §1: the `year` scenario through the product writers or the replica-mode insert with `account_sync_force_resync` | **Product writers and service-role SQL.** Behaviors, edits, generation and marks go through the product services; the reminder "sent" updates, day notes and finished time sessions are ordinary service-role writes. No replica mode, so the change-index triggers see every row and no forced resync is needed. The shape differs from §1's hand-built account: Occurrences exist only where the schedule rules make them, and 4 of the 8 added Behaviors have two times a day (24 slots, not 20), which brings the account to 17,731 entities (§1: 17,749) |
| D2-3 | §8.5: "two years of history; twice the Behaviors with weekly edits" | **Built as** `year-2x-history` (730 days, 33,534 entities) and `year-2x-behaviors` (28 added Behaviors, 40 in all, each edited weekly through `updateBehavior`: a new description each week and the reminder offset toggled every fourth week; 40,970 entities) |
| D2-4 | §8.5: the measurement method | **Pinned.** `auto_explain` without an `EXPLAIN` wrapper (under one it logs no nested statement). Step 5 is a PL/pgSQL assignment, which `auto_explain` does not log, so the bench runs the same expression after the call in the same rolled-back transaction. The advisory-lock window is the call's own time: the lock is taken right after the request fingerprint and held to commit. The no-JIT run is a forked worker under `--jitless` (`tests/helpers/account-sync-delta-bench/vitest.jitless.config.ts`), whose HTTP goes through `node:http`, because Node's `fetch` and vite both need WebAssembly |
| D2-5 | §8.5: on `year-2x-behaviors` the one-day delta grows by at most 20% | **Missed, not fixed.** ×4.8 time and ×6.4 \|W\|. R0 holds every definition and configuration event (1,927 and 484 on that fixture), which grow with each Behavior edit. Proposal: R0 keeps each Behavior's current configuration event and its latest definition event, and a Behavior's other history rows come in only when the Behavior, or one of those rows, is a seed (or R1 or R3 brings it in). The resolver's readers to check are `withBehaviorHistory` (the latest definition event and the current configuration of a Behavior whose merged row differs from the account's) and `historyStamp` (the latest stamp among a Behavior's history rows); both look only at Behaviors that changed, which are seeds. The equivalence generator needs an edit-history family first. This changes R0 in core, which is larger than a benchmark fix. The proposal also corrects this section's own wording: §4.2 says a Behavior's history comes in "per Behavior that is in W", but R0 puts every Behavior in W, so the narrowing has to be per Behavior that is a seed. **The §8.5 growth target on `year-2x-behaviors` stays open until the owner decides on this proposal or opens a follow-up ticket for it** |
| D2-6 | §8.5: "no read or reply above 1 MB" | **Met for one-day rounds; above it on the 35-day catch-up.** Its one change page holds 1,754–1,922 rows (1.08–1.18 MB), and its apply request is 1.0 MB (the reply 0.5 MB). Proposal, if the rule is meant for catch-ups: cap a page of `read_account_sync_changes` at about 1 MB as well as by rows (a page still never splits a transaction). The catch-up takes 10.1 s with JIT and 23.0 s jitless, under the 30 s limit (`ACCOUNT_SYNC_TIME_LIMIT_MS`) but near it for a slower phone |
| D2-7 | Part D's listed paths | **Outside them:** `scripts/local/cli.mjs` (help text of `seed --scenario`), and the D2-1 change in `packages/core/src/resolvers/account-sync-working-set.resolver.ts` with its test |
| D2-8 | §8.5: "10 local and 10 web marks" a day | **Fewer on some measured days.** A side took its marks from the open Occurrences of its own Behaviors in the last six days, and on `year` and `year-2x-history` a side's Behaviors make fewer than ten Occurrences a day, so from the fourth day a round held 7–9 Mac marks and 9–10 web marks; `year-2x-behaviors` held 10 and 10. The figures in §1.1 come from those runs and were not measured again. A side now looks back 365 days (`MARK_LOOKBACK_DAYS` in `tests/helpers/account-sync-delta-bench/marks.ts`; the seeded year leaves a quarter of its older Occurrences open), and `judge` reports a one-day round with fewer than 10 marks a side as a failed target. Test: `tests/account-sync-delta-bench-marks.test.ts` |

**Implementation (Ticket 410 Part E, narrowing R0).** Built and measured on December 13, 2026 (measurements in §1.1, "Part E").

| # | Design text | Built |
|---|---|---|
| E1 | §4.2 R0: "always: … definition and configuration events"; D2-5's proposal (R0 keeps each Behavior's current configuration event and latest definition event, the rest per seeded Behavior) | **Narrowed (core).** R0 is the definition set, `ACCOUNT_SYNC_WORKING_SET_R0_KINDS`: every spine kind except `definition_event` and `configuration_event` (`ACCOUNT_SYNC_BEHAVIOR_HISTORY_KINDS`). Nothing new keeps the current configuration event: R1 already brings it for every Behavior through `current_configuration_event_id` (every version). D2-5's proposal is too narrow: `historyStamp` takes the latest stamp among all of a Behavior's events, and that can be a configuration event that is not current (the losing side of a concurrent edit) or a system event an earlier merge stamped after the Behavior's `updated_at` (the merge never moves `updated_at`); and a Behavior can change in the merge without being a seed (E2 (b), (c)). `ACCOUNT_SYNC_SPINE_KINDS` in `account-sync.resolver.ts` is unchanged, so the merge-induced spine check still reports a history row the merge rewrites |
| E2 | §4.2: "the history kinds come in per Behavior that is in W" | **Built as R7**, per Behavior whose merged row may differ from the account's copy, because only for such a Behavior does `withBehaviorHistory` write an event (and only then read `historyStamp`): (a) its copies differ (narrowed to the local copy by E6; this also covers `detachedLikeTheAccount` and `mergeFieldGroups`); (b) the profile's timezone differs between copies and a version is active (`followProfileTimezone`; rare, and such a round usually runs full anyway, §4.4); (c) a version's routine names a slot of an R3b group with more than one slot (`oneSlotPerStartTime` repoints a parent's `times[].slotId` or a follower's `slotIds`). The whole history of such a Behavior comes in, through the `behavior_id` lookups on both kinds, which are parent edges already in `ACCOUNT_SYNC_LOOKUP_FIELDS` and in the store's `delta::LOOKUP_FIELDS`, indexed on both copies (B9): no new lookup, no SQLite migration (0036 not used). `uniqueSortOrders` moves only schedules and slots, and `followKeptConfiguration` and `clearedMovedLineage` read only a Behavior's current pointer, so neither needs history. Readers checked and not depending on rows across Behaviors: `validateInputGraphs` (a history row's only parent is its Behavior, in R0), `historyProblem` (per key), B10 (`historyBranches`, status history, R2) |
| E3 | §4.3: the equivalence property test | **Extended.** A history family (`randomHistory({ history: true })`, `addBehaviorHistory`, `HISTORY_OPS` in `tests/helpers/account-sync-delta.ts`): six Behaviors, each with one to four past definition and configuration events, half with a late system definition event and 40% with a late non-current configuration event (late: after the Behavior's `updated_at`, sometimes among the round's own edit stamps), b1 leading a routine half the time, and edits with and without their events across all six Behaviors; 300 histories, every fourth leaning on timezone changes and on moving b1's times. The test also compares the plan on the **first** closed W, before any spine expansion, with the full plan inside that W and on the rows the merge adds (claim 2 of §4.3): without that check the merge-induced spine expansion re-plans a Behavior the merge changed with its references, which hides a closure gap for (b) and (c). Mutations, each reverted: no R7, no (a), no (b), no (c), and D2-5's rule each fail the property test (and a unit test per reader); the old R0 passes every equivalence case and fails only the new boundary test (W never leaves history out) |
| E4 | §8.5: the growth target on `year-2x-behaviors` (D2-5) | **Narrowed from ×4.77 time and ×6.42 \|W\| to ×1.45 and ×1.47 (JIT; jitless time ×0.94), still above 1.2** (§1.2). The remaining growth is not history: that fixture doubles the Behaviors, so each day generates about twice the Occurrences on both sides and the definition set doubles; rounds with no history in W grow ×1.68. R7 adds 65 rows (the edited Behavior's events) on the two days in five the Mac edits a Behavior with a year of weekly edits; narrowing that further would mean predicting inside the working set whether `withBehaviorHistory` writes an event, which only the merge knows. The target as written ("twice the Behaviors with weekly edits", §8.5) cannot be met by any W that holds the day's changes; the owner decides whether it is meant per change (then it is met) or should be restated |
| E6 | §4.2 R7 (a): "a Behavior whose copies differ" | **Narrowed:** a Behavior whose **local** copy is not the baseline's (`accountSyncSame`), or whose baseline copy has no `routine_schedule` (`upgradeRoutineBaseline` may rewrite it before the merge). A Behavior only the account changed merges as the account's copy, which is `withBehaviorHistory`'s reference, so no history is written for it: on the benchmark the web's schedule edits (days 1, 3, 5) bring no history |
| E5 | Part E's listed paths | **Outside them:** `tests/helpers/account-sync-delta-bench/meter.ts` counts R0 with `ACCOUNT_SYNC_WORKING_SET_R0_KINDS` instead of every spine kind, a measurement fix: R0's count would otherwise include the history rows R1 and R7 bring |

**Implementation (Ticket 410 Part D, simulator).** The delta chaos simulator, §7/§8.5 deterministic scenarios, and Wave 5 500-seed gate, built and run on December 19, 2026.

| # | Design text | Built |
|---|---|---|
| DS-1 | §8.5: `--mode delta` compares end states with the full-only run | **Split into `--mode delta \| full \| both` (`delta` default).** `scripts/sync-chaos.mjs` and `tests/sync-chaos.sim.test.ts` default to `--mode delta` (with §7 delta-path fault injection and per-step I1/I2 checks) so `npm run sync:chaos` exercises delta rounds by default. `--mode both` runs `delta` and `full` back-to-back on the same seed with random fault injection and UUID-order-dependent `mixed` reviews turned off so both play the identical campaign, then checks semantic multiset equivalence (`compareModeEndStates` in `tests/helpers/sync-chaos/invariants.ts`) after mapping Postgres `gen_random_uuid()` IDs through relationship-preserving iterative canonical labels (1-WL refinement over outgoing and incoming references) and normalizing server wall-clock timestamps, `import_run.dry_run_summary` arrays, and B35/B36 UUID tie-broken `sort_order` values |
| DS-2 | §8.5: crash injection at §7 steps, concurrent edits, conflict review, 35-day catch-up, backup restore, `sync-known-bugs.*` in both modes, two-slots-moved, I1/I2 after every step | **As written.** `tests/sync-delta-scenarios.sim.test.ts` covers all six §7 crash steps (each asserting the injected fault fired), concurrent outside-W and in-W local edits during delta commit, conflict review while delta rounds run, a 35-day offline catch-up with horizon generation on both sides and a schedule change, a BehaviorLog backup restore, and the two-slots-moved delta-vs-full comparison (12 tests). `tests/helpers/sync-chaos/script.ts` reads `CADENCE_SYNC_CHAOS_MODE` (`delta` default, `full` supported) so all 13 `tests/sync-known-bugs.*.sim.test.ts` files (65 tests) run in both modes. `World.checkDeltaInvariants` asserts I1 (baseline row hashes vs hosted at cursor) and I2 (`!accountSyncSame(local, baseline)` present in `sync_local_changes`) after every step and after quiesce |
| DS-3 | Simulator target selection across independent runs | `tests/helpers/sync-chaos/ops.ts` (`slot.delete`, `slot.retime`, `slot.swap`, `hevy.complete`) and `tests/helpers/sync-chaos/world.ts` (`resolveReview`) sort candidates by stable content keys rather than Postgres-generated UUIDs or UUID tie-broken `sort_order`, so `--mode both` replays the same choices in both runs. `ScenarioResult` records per-seed `rounds` from `accountSyncRoundTally()`, summarized by `scripts/sync-chaos.mjs` |
