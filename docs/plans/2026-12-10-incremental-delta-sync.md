# Ticket 410: incremental (delta) account sync

Status: design for review (Ticket 410, step A). No product code and no migration have been
written. Decision D40 is drafted in §10 for the orchestrator to record in
`docs/DECISIONS.md`. The owner questions are in §11.

Today every account sync round reads the whole account
(`read_account_sync_snapshot`). It merges that with the whole local store in the pure
resolver (`resolveAccountSync` in `packages/core/src/resolvers/account-sync.resolver.ts`).
It then writes the plan to both sides: `apply_account_sync_plan` on hosted and `sync_apply.rs`
on the Mac. The round costs what the account costs. This design makes a round cost what the
changes since the device's last sync cost. The full path stays for first link, restore,
published Macs and every fallback.

Terms used below:

- **B** is the saved baseline: the account as both sides last agreed it.
- **L** is the device's rows. **H** is hosted's rows.
- A **key** is `(kind, id)`.
- **K** is a hosted cursor. **h** is the local change-log high-water mark.
- **W** is the working set of keys that one delta round reads and plans.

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
`account_sync_force_resync` afterwards (§2.1), because replica mode skips the change-index
triggers.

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

## 2. Hosted: the change index and the delta read

### 2.1 Change index

There are two private tables in `cadence_private`. They are not exposed through the Data API
(see the grants in §2.4).

```sql
account_sync_heads(user_id uuid primary key, epoch uuid not null default gen_random_uuid(),
  seq bigint not null default 0, last_xact xid8, floor bigint not null default 0)
account_sync_changes(user_id uuid, kind text, entity_id uuid, seq bigint not null,
  deleted boolean not null, changed_at timestamptz not null default now(),
  primary key (user_id, kind, entity_id))
create index on account_sync_changes (user_id, seq);
```

**What a change row means.** There is one row per key, holding the latest change: the
statement-level upsert overwrites `seq`, `deleted` and `changed_at`. The table tracks every
synced table of the contract's 26 kinds (`ACCOUNT_SYNC_KIND_NAMES`). `profiles` and
`travel_settings` both map to the key `('profile', profile id)`.

**How rows are recorded.** Statement-level `AFTER INSERT`, `AFTER UPDATE` and `AFTER DELETE`
triggers use transition tables (`REFERENCING NEW TABLE … OLD TABLE`).

- An update is recorded only when the row's synced projection differs between `OLD` and
  `NEW`. The comparison includes `updated_at`, because the baseline stores it.
- A delete records `deleted = true`.
- A row that **leaves the synced set without being deleted** is recorded the same way, as an
  update of that row. The read in §2.2 projects it to `null` for the reader's contract.
- A projection predicate can depend on **another** row (cross-row visibility). W1 lists
  every such predicate in `account_sync_snapshot()` and adds a trigger on the controlling
  table that also marks the dependent keys. A SQL test (§8.5) fails if a projection predicate
  reads a table that has no marking trigger.

**Sequence assignment under concurrent writers.** Web Server Actions, the MCP server,
BehaviorLog imports and restore, and `apply_account_sync_plan` all write through ordinary
SQL, so the triggers see them all. No writer needs to change. For each statement:

1. The trigger collects the affected `user_id`s in sorted order.
2. For each user it runs
   `INSERT … ON CONFLICT (user_id) DO UPDATE SET seq = CASE WHEN last_xact = pg_current_xact_id() THEN seq ELSE seq + 1 END, last_xact = pg_current_xact_id() RETURNING seq`.
3. It upserts the change rows with that seq.

The consequences:

- **One seq per transaction per user.** The head row stays locked until commit, so two
  transactions writing the same user serialize at the head, and **commit order equals seq
  order**.
- A reader snapshot that sees seq n therefore sees every seq below n. That is the property
  the cursor needs. Server time and device clocks play no part in it.
- **Cost.** A user's writers wait for each other from their first synced write until commit.
  Product transactions take milliseconds. Imports, restore and the sync apply are the long
  ones, and they already hold `pg_advisory_xact_lock` per user or run alone.
- If W1's measurement shows waits that matter, the fallback is to assign the seq at commit
  through a deferred constraint trigger. This design does not adopt it now.
- Transactions that touch two users (only admin and test code) lock heads in `user_id`
  order to avoid deadlocks.

**Other properties of the index:**

- **No backfill.** An account with no head simply has no cursor yet. Its next round is full
  and returns the cursor (§3.1). Existing accounts need no migration-time scan.
- **No foreign key to `auth.users`.** The trigger skips users with no `profiles` row. An
  `AFTER DELETE` on `profiles` removes the user's head and change rows, so account deletion
  leaves nothing behind.
- **Maintenance that bypasses triggers** (`session_replication_role = replica`, a restore from
  a database backup or point-in-time recovery) must be followed by
  `cadence_private.account_sync_force_resync(user_id)`, or by `…_force_resync_all()`. Each
  sets `epoch = gen_random_uuid()` and `floor = seq`, so every device does one full round.
  The repository has no `session_replication_role` writer today.
  `docs/SUPABASE_WORKFLOW.md` gains this step. `TRUNCATE` is never used on product tables.

### 2.2 `public.read_account_sync_changes`

```sql
read_account_sync_changes(p_contract int, p_epoch uuid, p_after bigint, p_max_rows int default 2000)
  returns jsonb  -- SECURITY INVOKER, STABLE, search_path '', statement_timeout 25s
```

**One snapshot.** The function is STABLE and runs in a single snapshot. It reads the
caller's head, then the change rows `seq > p_after` in seq order. It projects each row with
the **same per-kind projection the full snapshot uses**. W1 factors that projection out of
`account_sync_snapshot()` into
`cadence_private.account_sync_project_rows(user, contract, kind, ids uuid[])`, so the full
path and the delta path cannot drift apart.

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

- `value: null` is a **tombstone**: the row was deleted, or the reader's contract does not
  see it.
- `resync_required` means one of three things: `p_epoch` differs, `p_after < floor`, or
  `p_after > head` (the hosted data went back in time).
- `no_profile` means the account is gone (§7).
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

- Change rows with `deleted = true` and `changed_at` older than **90 days** are purged by a
  daily pg_cron job, `cadence_private.account_sync_purge_tombstones()`.
- The job raises `floor` to the highest purged seq. A device whose cursor is below `floor`
  gets `resync_required` and runs one full round.
- Live rows' change entries are never purged. That is one row per live entity, about 18k
  rows for the measured account.
- Tombstones hold ids only, never content (owner question 1).

### 2.4 RLS, grants and smoke lists

**`cadence_private.account_sync_heads`, `cadence_private.account_sync_changes`:**

- RLS is enabled, with one `select` policy each: `user_id = (select auth.uid())`.
- `grant select … to authenticated`, so the INVOKER read can see them. `authenticated`
  already has `usage` on `cadence_private` (migration `20260717161342`), and the existing
  `account_sync_snapshot()` is INVOKER as well.
- There is no grant to `anon` and no write grant to anyone. Triggers run as SECURITY DEFINER
  functions owned by the migration role.
- `cadence_private` is not an exposed schema, so neither table enters
  `PUBLIC_DATA_API_RELATIONS`.

**`public.read_account_sync_changes`, `public.read_account_sync_digest`:**

- `revoke all … from public, anon`, then `grant execute … to authenticated`.
- Both enter **`PUBLIC_AUTHENTICATED_FUNCTIONS`** in `scripts/supabase-rls-smoke.mjs` and the
  audited registry in `scripts/audit-public-database.mjs`.
- The smoke adds two checks: anonymous execute is refused, and user A's call returns only
  A's rows.

**Other functions:**

- `apply_account_sync_plan` keeps its existing grants.
- The private helpers (`account_sync_force_resync*`, `account_sync_purge_tombstones`,
  `account_sync_project_rows`, the trigger functions) get no grant to API roles.
- `account_sync_apply_receipts` gains columns only (§3.2), so its policy is unchanged.

## 3. The delta apply

### 3.1 The full path at contract 15

At contract 15, two replies gain keys:

- `read_account_sync_snapshot(15)` adds `"cursor": {"epoch", "seq"}`. The STABLE
  `account_sync_snapshot()` reads it in the **same snapshot** as the rows. A user with no
  head yet gets the head created first, with seq 0.
- The full apply reply adds the post-apply `cursor`.

Replies for contracts below 15 never carry new keys. The published Mac readers are strict
(`docs/plans/2026-10-27-sync-compatibility.md` A.5). Every full round at 15 leaves the device
with a baseline and a cursor that agree.

### 3.2 `apply_account_sync_plan` with `mode: "delta"`

This is the same function with the same lock (`pg_advisory_xact_lock` per user), the same
receipt table and the same shared write path in Ticket 402's apply order.

**Payload:**

```json
{ "schemaVersion": 1, "contract": 15, "mode": "delta",
  "idempotencyKey": "…", "epoch": "…", "baseCursor": 118,
  "workingKeys": [["occurrence","…"], …],
  "baselineFingerprint": "fp(B_W)", "localFingerprint": "fp(L_W)",
  "hostedFingerprint": "fp(H_W)", "planFingerprint": "…",
  "plan": { "writes": [ … ], "mergedFingerprint": "fp(merged_W)", "conflicts": [ … ] },
  "attemptedAt": "…" }
```

`fp(X_W)` is the existing `accountSyncFingerprint` applied to a snapshot-shaped object that
holds only the rows of W. The profile is always in W (R0). Postgres already computes the
same canonical fingerprint for the full path's post-apply check, so both sides reuse that
canonicalization.

**Server order:**

1. Look up the receipt by `(user_id, idempotency_key)`. A matching request fingerprint
   returns the stored reply. A different one raises, as today. The receipt check comes
   before every compare-and-set, so a lost reply can always be replayed.
2. Check the epoch. Then check `head.seq == baseCursor`; otherwise raise the existing
   "The hosted account changed during synchronization.".
3. Project the current rows of W and check `fp == hostedFingerprint`. A mismatch here means
   the change index missed a write. The error tells the client to set `force_full`.
4. Run the shared write path with `plan.writes`.
5. Find **T**, the keys whose change row carries this transaction's seq. Require
   `T ⊆ workingKeys` (a cascade or trigger that reached outside W refuses the round), and
   require `fp(post-apply W rows) == mergedFingerprint`. On failure, raise the existing
   "…differs from the accepted merge.".
6. Insert the receipt with the new columns `mode`, `base_cursor` and `result_cursor`
   (nullable; `mode` defaults to `'full'`).
7. Reply `{ "status": "applied", "fingerprint", "cursor": {"epoch","seq"}, "rows": [post-apply projected rows of T] }`.
   - `cursor` is the new head, or `baseCursor` when the plan wrote nothing.
   - The reply is also stored as `result_json`. It is small, because T ⊆ W.

The client calls the apply **even when it has no hosted writes**. The call is cheap and
proves, under the lock, that H_W was the hosted state at `baseCursor`.

**Idempotency key:**

```
sha256("contract:15:delta:" + accountLinkId + ":" + epoch + ":" + baseCursor + ":" + fp(B_W) + ":" + fp(L_W) + ":" + fp(H_W) + ":" + mergedFingerprint)
```

The idempotency key is namespaced by contract and mode, so it can never collide with a full
round's key.

### 3.3 The outbox: what the device sends

The Mac's `mutation_outbox` is operation-level, so it cannot list which entities differ from
the baseline. Migration 0035 adds an entity-level change log, `sync_local_changes` (§5.1).

- The device's local changes since its last sync are the log keys with `seq > h`. Their
  current rows come from the store, and their baseline rows from `account_sync_baseline_rows`.
- The device does not send the log itself. It sends the plan's writes for hosted, exactly as
  today.
- `mutation_outbox.synced_at` keeps its meaning and is marked in the completing transaction
  for entries at or below `outboxHighWater`, as today.

### 3.4 Atomic cursor advance

- **Hosted:** data, receipt and head advance in the apply's one transaction.
- **Local:** writes, baseline rows, cursor, high-water, digest, log compaction, outbox marks
  and the journal clear all happen in one SQLite transaction,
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

- The local change-log keys with `seq > h`.
- The keys in the hosted delta.
- The day-note checkpoint keys.
- Any recheck keys (§5.4).

Then apply the following rules until nothing is added. "Any copy" means B, L or H.

| Rule | Brings in | Why (resolver code that reads it) |
|---|---|---|
| R0 spine | Always: the profile, categories, behaviors, schedules, slots, definition and configuration events, note shortcut states, place label settings, place markers, Where dismissals, periods, Behavior source links, import runs. About 150 rows on the fixture | `validateInputGraphs`, `mergeFieldGroups`, `followProfileTimezone`, `uniqueSortOrders`, group checks (`nestedGroupLeaders`, `unmirroredRoutines`, `archivedParentsWithNewSteps`), `retainNoteShortcutExclusions`, `oneSlotPerStartTime`, `withBehaviorHistory` |
| R1 parents | Every parent named by the contract's `parents`, transitively | Graph validation ("read a complete graph"), measured in §1 |
| R2 Occurrence cluster | For an Occurrence in W: every row in any copy that references it. That covers status events, time sessions, reminders, interventions, completion place label, source matches, and moves that name it in any field. It also covers mappings by `local_id`, imported notes by `target_local_id`, and its **schedule-identity twins** in any copy, `(behavior_id, local_date, schedule_start_time, range identity)` for `origin = 'scheduled'`. Each twin brings in its own cluster | `referencedOrProtectedOccurrenceIds`, `protectedOccurrenceIds`, `unifyDataHoldingTwins`, `coalesceGeneratedOccurrences`, `historyBranches`, `compatibleInitialMarks`, `regeneratedTwin`, `regeneratedReminder`, `reconcileOccurrenceReminders`, `oneRunningSessionPerOccurrence`, `clearedMovedLineage`, `withoutOrphanReadOnlyRows`, D39 delete acceptance |
| R3 spine deletes | A spine row that is deleted, new or re-parented on one side brings in every row in any copy that references it, transitively. Example: schedule → its slots → their Occurrences → their clusters | `withoutGeneratedOccurrencesOfRemovedSchedules`, `applyDeleteSemantics` (slot or Occurrence missing), `detachedLikeTheAccount`, `followKeptConfiguration` |
| R4 same day | Day notes in any copy with the same `local_date` as a day note in W | `mergeDayNoteDateCollisions`, `day_notes_user_date_key` |
| R5 unique keys | For every unique key the database or the pre-pass enforces on a synced table, the rows in any copy sharing the key with a row in W. Example: `occurrence_source_matches_once_per_behavior` and the one-standing-completion index | Uniqueness pre-pass |
| R6 place labels | A change to `place_label_settings` brings in every row of the place-label kinds | `retainPlaceLabelInvariants` (disabling labels removes them all) |

**Where hosted rows come from.** No extra hosted read is needed:
`H|W = B|W ⊕ Δ_H|W`. Outside the delta, hosted equals the baseline by invariant I1 (§5.2).
Every lookup above runs against `account_sync_baseline_rows` (covering B and, through the
delta, H) and the local tables (L), using the indexes in §5.1.

**R5 can be checked mechanically.** A SQL test lists every unique index on a synced table
from `pg_indexes`. It fails if `accountSyncWorkingSet` has no declared key for that index
(§8.5).

### 4.3 Proof obligation

**Claim.** Let W contain every key where B, L or H differ, and let W be closed under R0–R6.
Then:

1. `resolve(B,L,H)` restricted to W equals `resolve(B|W, L|W, H|W)`, including writes and
   conflicts.
2. Outside W, the full merge is the identity: B = L = H there, and no rule reads a row
   outside W to decide a row inside it, or the other way round.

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
  `T ⊄ W` refusal, and any hosted fingerprint mismatch at step 3 sets `force_full` instead of
  retrying the delta.

## 5. The local side (Mac now, iPhone later)

### 5.1 SQLite migration 0035, `0035_incremental_account_sync.sql`

**`account_sync_baselines` is rebuilt** with the table-rebuild pattern. The rebuild:

- **drops `baseline_json`**;
- keeps every existing column, with `baseline_fingerprint` becoming an opaque baseline
  token;
- adds:

```sql
hosted_epoch TEXT, hosted_cursor INTEGER, cursor_contract INTEGER,
local_high_water INTEGER NOT NULL DEFAULT 0, baseline_digest TEXT,
delta_rounds INTEGER NOT NULL DEFAULT 0, full_round_at TEXT,
digest_checked_at TEXT, force_full INTEGER NOT NULL DEFAULT 0 CHECK (force_full IN (0,1))
```

**New table for the baseline rows:**

```sql
CREATE TABLE account_sync_baseline_rows (
  local_profile_id TEXT NOT NULL REFERENCES account_sync_baselines(local_profile_id) ON DELETE CASCADE,
  kind TEXT NOT NULL, entity_id TEXT NOT NULL,
  value_json TEXT NOT NULL CHECK (json_valid(value_json)),
  row_hash TEXT NOT NULL CHECK (length(row_hash) = 64),
  PRIMARY KEY (local_profile_id, kind, entity_id)) STRICT, WITHOUT ROWID;
```

- **Indexes:** partial expression indexes on `json_extract(value_json, '$.<field>')` for
  `occurrence_id`, `behavior_id`, `behavior_schedule_slot_id`, `behavior_schedule_id`,
  `import_run_id`, `local_id`, `target_local_id`, and `(behavior_id, local_date)` for
  Occurrences and day notes.
- **Backfill:** `json_each` over the old `baseline_json` fills the rows. `row_hash` is the
  canonical per-row hash defined in §5.6.
- **Cursor after migration:** `hosted_cursor` stays null, so the first round after the update
  is full and stores the cursor.

**New table for the entity-level change log:**

```sql
CREATE TABLE sync_local_changes (seq INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL, entity_id TEXT NOT NULL) STRICT;
CREATE INDEX sync_local_changes_key ON sync_local_changes(kind, entity_id);
```

- Every local table behind a synced kind gets `AFTER INSERT`, `UPDATE` and `DELETE` triggers
  `WHEN EXISTS (SELECT 1 FROM account_sync_baselines)`. A device in local-only mode logs
  nothing, so the log stays bounded.
- The kind and id mapping is the one `rows.rs` uses to build the local snapshot.
- Writes made by the sync apply are logged too. That is safe, and the completing
  transaction removes them (§5.3).
- `migrations.sha256` and the embedded list in `crates/cadence-local-store` gain the file.

### 5.2 How the baseline evolves

There are two invariants. Both are asserted by the simulator after every step (§8.5).

- **I1:** `account_sync_baseline_rows` equals hosted's projected snapshot at
  `(hosted_epoch, hosted_cursor)`, for `cursor_contract`.
- **I2:** every key where the local store differs from the baseline has a log entry with
  `seq > local_high_water`.

**After a full round:**

- Replace every baseline row with the returned snapshot.
- Set the cursor from the reply. Set `h` to the log maximum read before L was read.
- Set the token to the full fingerprint.

**After a delta round:**

- Upsert or delete only the rows of W: merged_W, with the server's returned rows for T.
- Set the cursor to the reply's cursor. Set `h` to the high-water read before L.
- Set the token to `sha256(previous token + ":" + idempotencyKey)`.
- Update the digest incrementally.

Keys outside W keep their rows. Hosted did not change them (the head compare-and-set proves
it), and the device did not change them (they are not in the log after `h`).

### 5.3 Store commands (Rust, `crates/cadence-local-store` + Tauri)

| Command | Does |
|---|---|
| `auth_read_sync_delta_context(profile)` | Returns `{accountLinkId, epoch, cursor, cursorContract, localHighWater, logKeys (seq > h, distinct), forceFull, token, digest, digestCheckedAt}` |
| `auth_read_sync_rows(profile, keys)` | Returns `{highWater, rows: [{kind, id, baseline \| null, local \| null}]}`, read in one read transaction |
| `auth_sync_neighbors(profile, query)` | Lookups for §4.2: rows referencing ids, twins by schedule identity, day notes by date, all rows of given kinds (spine, place labels), in baseline and local |
| `auth_apply_account_sync_delta(profile, payload)` | One transaction (below) |

`auth_apply_account_sync_delta` runs these steps in one transaction:

1. Compare-and-set the token and the cursor.
2. Record `m0 = max(seq)` of the log.
3. Apply `localWrites` with the existing per-row compare against `localRows`, using the same
   code as `sync_apply.rs`.
4. Upsert or delete the baseline rows of W.
5. Set the cursor, `h`, `cursor_contract`, the token and the digest.
6. Delete log entries with `seq <= h`, and entries with `seq > m0` (the apply's own writes).
   Entries between them are user writes made during the round, and they stay.
7. Insert recheck keys.
8. Mark the outbox up to `outboxHighWater`.
9. Clear the journal.

`auth_account_sync_context` (the full path) builds `baselineJson` from the rows, so the
runtime's full round does not change.

### 5.4 Journal (Tickets 408 and 414)

`SyncJournalEntry` becomes `schemaVersion: 2` and adds these fields:

```
mode: "full" | "delta"   epoch   baseCursor   workingKeys   localHighWater   hostedRequest
```

`hostedRequest` is the exact apply payload, which is small in delta mode. Version 1 entries
still read as full. For a delta entry, `mergedEntities` and `localRows` hold W only, far
below the 256 MiB bound.

**Recovery after a restart:**

1. **No delta entry:** nothing to do.
2. **Replay `hostedRequest`** (the same idempotency key):
   - **The stored reply comes back:** finish locally with `auth_apply_account_sync_delta`,
     using the reply's rows and cursor. The receipt's `result_fingerprint == mergedFingerprint`
     rule is unchanged.
   - **It is refused** (no receipt, and the head moved): discard the entry. Nothing local
     changed, and the log entries at or below `h` were not compacted, so the next round
     redoes the work.
3. **The local finish refuses rows that changed during the outage:** keep today's lost-reply
   rule, restricted to W. Store the reply's rows as baseline for T, set the cursor to the
   reply's cursor, and insert the refused keys as recheck keys into `sync_local_changes`. The
   next round re-merges them.

First link (`firstLink: true`) and BehaviorLog restore journal entries stay full, as today.

### 5.5 When a device runs a full round

The runtime decides before reading. It runs a full round when any of these holds:

| Condition | Trigger |
|---|---|
| No cursor | First link (always full; first link and its journal stay unchanged) |
| Cursor was never set | The first round after updating to 15 |
| Contract changed | `cursor_contract ≠ ACCOUNT_SYNC_CONTRACT` |
| `force_full` | Set by a local BehaviorLog restore, a digest mismatch, a planner or closure error, a `T ⊄ W` refusal, or a step-3 fingerprint mismatch |
| Hosted says so | `resync_required` or `too_large` |
| Large hosted delta | `remaining` + page rows > **20,000**, or more than 16 MiB read |
| Large local change | More than **20,000** distinct local change keys |
| Large working set | `|W|` > **50%** of baseline rows (the full path is cheaper then) |
| Head moves twice | The head compare-and-set failed twice in a row: the round is retried full once (rare; the full path has its own compare-and-set) |

A full round clears `force_full`. Thresholds go to `docs/RULES_REGISTER.md` (§10).

### 5.6 Drift audit

- `baseline_digest` is the XOR of the per-row `row_hash` values. `row_hash` is the SHA-256 of
  canonical `{kind, id, value}` with `updated_at` dropped, using the existing fingerprint's
  canonicalization. The device keeps the digest in O(changed rows).
- At most once every **24 hours**, when the delta read shows `head == cursor`, the runtime
  calls `public.read_account_sync_digest(p_contract)`. It returns
  `{epoch, cursor, digest, rows}` (`bit_xor` over the same per-row hash; one full scan,
  about 1.5 s server-side on the fixture, with a reply of a few bytes).
- A mismatch at the same cursor sets `force_full` and records a sync event. This catches a
  change-index miss (I1) that the step-3 check did not happen to hit.

## 6. Contract and compatibility

**Contract 15 is additive:**

- Register `(15, 'profile', 'delta_cursor')` in `account_sync_contract_row_rules`. The rule
  hides nothing. It only makes 15 current, the same device contract 14 used.
- Set `ACCOUNT_SYNC_CONTRACT = 15`.
- Add `shapes/contract-15.json` through `npm run codegen`, with no field changes. Regenerate
  `sync_contract.generated.rs`.
- The delta RPCs, `cursor` and `mode: "delta"` exist only at 15 and above.

**The writer floor does not change.** It is 8 on hosted today, and 14 in source, waiting for
the contract-14 Mac release. Published Macs speak 8–14. They keep the full snapshot and the
full apply byte for byte: the projection to their contract is unchanged, and no new envelope
keys appear below 15.

**Rollout order:**

1. Push the hosted migration (owner approval).
2. Then release the Mac at 15.

If the Mac somehow meets a hosted database without the delta RPC (PostgREST `PGRST202`), the
runtime runs the full path at 15. Hosted without contract 15 refuses it as an unknown
contract, so the rollout order is required.

**Version skew ("Update required"):**

- **An additive hosted bump to 16:** a contract-15 Mac keeps working on both paths. Its delta
  read and full read are projected to 15. A change to a field it cannot see arrives as an
  unchanged row, which costs a little and does nothing.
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
| **35 days offline** | Within the 90-day retention, so the device reads the delta. Both sides generated Occurrences for the missed days, with different ids. R2 pairs them by schedule identity, and `unifyDataHoldingTwins` and `coalesceGeneratedOccurrences` unify them exactly as in a full round. Estimate on the fixture: Δ_H ≈ 35/365 × 17.7k ≈ 1.7k rows, the local log about the same, so W ≈ 3.5–4k rows. Linear scaling from the measured planner gives about 1 s with JIT. W4-C's benchmark measures it. A hosted schedule change during the absence brings in its generated Occurrences through R3 |
| **Horizon extension collisions** | A twin made on one side and edited on the other is handled by the same R2 twin rule. The 405/412 rules decide; nothing new |
| **Offline longer than 90 days, or cursor below floor** | `resync_required`, then one full round |
| **Crash, step 1** (during the delta read or planning) | Nothing written; the next round starts again |
| **Crash, step 2** (after the journal write, before the hosted apply) | Replay finds no receipt and the head is unchanged: the hosted apply goes ahead with the same key, which is the normal path. If the head moved, the entry is discarded |
| **Crash, step 3** (hosted committed, reply lost) | Replay returns the stored reply; finish locally |
| **Crash, step 4** (during the local transaction) | SQLite rolls back; same as step 3 |
| **Crash, step 5** (after the local commit) | The journal was cleared in the same transaction; nothing to do |
| **Crash, step 6** (during the digest audit) | Read only; no effect |
| **Clock skew** | Cursors are server seqs and local autoincrement seqs. Retention uses server time. `updated_at` tie-breaks are the resolver's, unchanged from full |
| **Concurrent web or MCP edit during a round** | The head compare-and-set refuses. The runtime re-reads the delta from `K_plan` (cheap), widens W, replans and retries up to 2 times |
| **Account deletion** | Heads and changes are removed with the profile. The delta read returns `no_profile`, and the runtime takes the existing Ticket 406 path for a hosted account that no longer exists. The local data stays and becomes local-only |
| **Disconnect** | Clears the baseline row (cascades to the baseline rows), the cursor, `sync_local_changes` and the journal, as today plus the new tables |
| **Re-link** | A first link, which is full |
| **Hosted BehaviorLog restore or import while a device is offline** | Ordinary writes, so the change index records them. A large restore exceeds 20,000 rows, and the device falls back to full |
| **Local restore on this device** | Stays full: it sets `force_full` |
| **Device restored from a backup with an old cursor** | The restored store is self-consistent at K_old: I1 and I2 hold for K_old. The delta from K_old is correct if K_old ≥ floor; otherwise the round is full. Local writes after the backup that already reached hosted come back as hosted changes. A restored journal entry is replayed: a kept receipt returns its stored reply, otherwise the entry is discarded |
| **Hosted restored from backup or point-in-time recovery** | The operator runs `account_sync_force_resync_all()`. A device cursor beyond the restored head also returns `resync_required` |

## 8. Plan of work

### 8.1 Interface between the workstreams

These are frozen when step B starts:

- **RPCs:** `read_account_sync_changes(p_contract, p_epoch, p_after, p_max_rows)`, with the
  reply in §2.2. `read_account_sync_digest(p_contract)`, replying
  `{epoch, cursor, digest, rows}`.
- **Apply:** `apply_account_sync_plan` with the delta payload and reply in §3.2. The full
  replies at 15 add `cursor: {epoch, seq}`.
- **Core:** `ACCOUNT_SYNC_CONTRACT = 15`. `accountSyncWorkingSet(seeds, lookups) → { keys, reason? }`.
  The canonical `accountSyncRowHash(entity)` and the fingerprint over partial snapshots.

### 8.2 Workstream 1: Postgres, core resolver, SQL smokes

Owned paths: `supabase/migrations/`, `packages/core/src/resolvers/`,
`packages/core/src/sync-contract/`, `scripts/account-sync-rpc-smoke.mjs`, `tests/sql/`,
`scripts/supabase-rls-smoke.mjs`, `scripts/audit-public-database.mjs`.

1. **Migration A:** the change index, triggers, heads, purge job, force-resync helpers and
   `account_sync_project_rows`. Refactor `account_sync_snapshot()` onto it. Patch functions
   with `pg_get_functiondef` and `replace()`, per `docs/SUPABASE_WORKFLOW.md`.
2. **Migration B:** contract 15, `read_account_sync_changes`, `read_account_sync_digest`,
   the cursor in the full replies, delta mode in `apply_account_sync_plan`, and the receipt
   columns.
3. **Core:** `accountSyncWorkingSet`, the row hash, contract 15 and codegen. The equivalence
   property test.
4. **SQL smokes:**
   - `tests/sql/account-sync-delta-smoke.sql`: one seq per transaction, commit order, the
     tombstone and floor, `resync_required`, paging that never splits a group, the union
     property, a cross-row visibility mark, the unique-index list against the declared R5
     keys, and the projection-predicate list against the marking triggers.
   - `tests/sql/account-sync-delta-write-smoke.sql`: the head compare-and-set, the step-3
     mismatch, `T ⊄ W`, receipt replay after the head moved, and the zero-write apply.
5. **RPC smoke:** `scripts/account-sync-rpc-smoke.mjs` gains contract-15 requests (delta read
   and delta apply) and confirms that contracts 8–14 still get unchanged envelopes.
6. **Registries:** the RLS smoke lists and the audited registry, including the
   pre-existing gap in §1.

### 8.3 Workstream 2: store crate, local runtime, Mac

Owned paths: `crates/cadence-local-store/`, `apps/desktop/src-tauri/migrations/0035_*`,
`apps/desktop/src-tauri/src/`, `packages/local-runtime/`, `apps/desktop/src/`.

1. Migration 0035, the backfill and triggers, with crate tests for I2: every write path logs
   its keys.
2. The store commands in §5.3, plus Tauri wiring.
3. **Runtime:** a delta round in `account-sync.ts` behind the fallbacks in §5.5. It reads
   pages, computes W through ports, makes a final consistent row read (expand again if `h`
   moved, at most 3 times), plans, journals, applies and completes. Also journal v2 recovery
   and the digest audit.
4. **Ports:** `AccountHttpPort.readChanges` and `readDigest`, and the `AccountStorePort`
   delta commands. The contract-test binary implements them.

### 8.4 Order

1. **Step B** freezes §8.1.
2. W1 steps 1–3 and W2 steps 1–2 run in parallel; W2 tests against a fake HTTP port.
3. W1 steps 4–6 and W2 steps 3–4.
4. W4-C runs the integration: the simulator, the fixture scenario and the benchmark.
5. Hosted migration push (owner).
6. Mac release at 15 (owner).

### 8.5 Tests

- **Unit:**
  - each closure rule R0–R6 with a minimal history that fails without it;
  - the fallback conditions;
  - journal v2 encoding;
  - the log compaction split at `h` and `m0`.
- **Equivalence property test** (§4.3).
- **SQL smokes** (above), run by the Supabase rehearsal.
- **Simulator:**
  - `tests/sync-chaos.sim.test.ts` and `scripts/sync-chaos.mjs` gain a `--mode delta` that
    plays the same campaign delta-first, and compares end states with the full-only run;
  - crash injection at each step in §7;
  - a 35-day offline catch-up scenario with horizon generation on both sides and a schedule
    change;
  - a backup-restore scenario;
  - every `tests/sync-known-bugs.*` case runs in both modes.
- **Benchmark** (`tests/account-sync-delta.bench.ts`, on the `year` fixture), timing three
  rounds:
  - a full round;
  - a one-day delta (10 local and 10 web marks);
  - a 35-day catch-up.
- **Benchmark target:** the one-day delta round finishes in under 1 s on this machine
  (measured planner today: 40 ms), with no read or reply above 1 MB. Doubling the fixture
  must not change the one-day delta time by more than 20%. Cost follows the changes, not
  the account.

## 9. What changes in records (done by the implementing tickets)

- **`docs/DATA_MODEL.md`:** the change index, the delta RPC, delta mode, the receipt columns
  and contract 15.
- **`docs/DESKTOP_DATA_MODEL.md`:** migration 0035, the baseline rows, the change log, journal
  v2 and the fallbacks.
- **`docs/SUPABASE_WORKFLOW.md`:** force resync after replica-mode or restore maintenance.
- **`docs/RULES_REGISTER.md`:** the rows in §10.
- **`docs/TICKETS.md` and `STATUS.md`:** at start and at completion.
- **Impact:**
  - Web: none visible. Hosted writers pay a statement trigger, about 4 µs per row.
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
>   next number once per transaction, in commit order, whoever writes it: web, MCP, import,
>   restore or sync. A device stores the cursor it last agreed with hosted.
> - **Delta round.** A device reads the rows changed after its cursor and its own logged
>   changes. It merges only those rows and the rows the merge rules need beside them (the
>   working set), with the same resolver and unchanged rules. It applies the result on
>   hosted only if hosted has not moved since the read. A delta round must give exactly what
>   a full round would give. The simulator checks both against each other.
> - **Full round stays.** First link, local BehaviorLog restore, an update of the device's
>   contract, a cursor older than 90 days, a large catch-up, or any detected disagreement
>   runs today's full round. Published Macs (contracts 8–14) keep the full round unchanged.
> - **Contract 15** is additive and raises no writer floor. A device behind a floor raise sees
>   "Update required to synchronize" exactly as before.
> - **Retention.** Hosted keeps the ids of deleted rows for 90 days so that devices can learn
>   of the delete. Account deletion removes them at once.
>
> Platform impact: web, none visible. Desktop: SQLite schema 35 and the delta round.
> Marketing: none. Future iPhone: ordinary rounds fit the no-JIT budget; first link does not
> change. Messaging: none.

**Proposed `docs/RULES_REGISTER.md` rows** (IDs assigned by the implementing ticket):

| Rule | Value | Where |
|---|---|---|
| Tombstone retention before a cursor needs a full resync | 90 days | `account_sync_purge_tombstones` |
| Delta rows read before a device falls back to full | 20,000 rows or 16 MiB | `ACCOUNT_SYNC_DELTA_MAX_ROWS`, local runtime |
| Local change keys before a device falls back to full | 20,000 | local runtime |
| Working-set share of the baseline above which a full round runs | 50% | local runtime |
| Delta page size (default and maximum) | 2,000 and 5,000 rows | `read_account_sync_changes` |
| Largest single transaction a delta page carries | 10,000 rows | `read_account_sync_changes` |
| Drift audit cadence | 24 h | local runtime |

## 11. Owner questions

1. **Retention.** Is keeping the ids (no content) of deleted rows for 90 days acceptable,
   given that account deletion removes them at once? A shorter window sends more devices
   offline that long to a full round.
2. **Audit.** Is a daily digest comparison acceptable? It costs about 1.5 s of hosted time per
   active device per day, and a mismatch silently runs one full round.
3. **Floor.** Should contract 15 leave the writer floor where it is? This design requires no
   floor raise. Older Macs keep syncing in full.
4. **Rollout.** Approve the hosted migration push, then the Mac release at 15, in that order.
   The contract-14 floor migration (`20261210180833`) is independent and stays waiting.
5. **iPhone.** The full rounds that remain (first link, fallbacks, after an update) still
   exceed the no-JIT budget on the measured account (planner 24 s jitless here). Is a slow
   but rare full round acceptable for the iPhone? The alternative is a separate streaming
   first-link design.
