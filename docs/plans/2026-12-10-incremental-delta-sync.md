# Ticket 410: incremental (delta) account sync

Status: design for review (Ticket 410, step A), revised December 13, 2026 after three
adversarial reviews (§12). No product code and no migration have been written. Decision D40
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
- **same** is the resolver's row comparison (`same()` in the resolver): it drops `updated_at`
  and reads pre-travel configuration events in the canonical shape. The **row hash** (§5.6)
  drops `updated_at` only, so equal row hashes imply same.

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

## 2. Hosted: the change index and the delta read

### 2.1 Change index

All tables are private, in `cadence_private`, and not exposed through the Data API (grants
in §2.4).

```sql
account_sync_heads(user_id uuid primary key, epoch uuid not null default gen_random_uuid(),
  seq bigint not null default 0, last_xact xid8, floor bigint not null default 0)
account_sync_changes(user_id uuid, kind text, entity_id text, seq bigint not null,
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
of entity tables). An `AFTER INSERT` trigger on `profiles` creates the head of a new
account. An `AFTER DELETE` trigger on `profiles` removes the head and the change rows. So
the STABLE readers only ever read a head, and a missing head means the account is gone.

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
3. For each user it sets
   `seq = case when last_xact = pg_current_xact_id() then seq else seq + 1 end, last_xact = pg_current_xact_id()`.
4. It upserts the change rows from the staged keys with that seq and `changed_at = now()`,
   then deletes the staged keys and the pending row.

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
touch many users batch per user in separate transactions where they can. Migration A sets
`set local lock_timeout = '5s'` like other migrations, because creating about 27 triggers
takes `SHARE ROW EXCLUSIVE` on each table. `docs/SUPABASE_WORKFLOW.md` gains these rules.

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
- The full apply reply at 15 adds `cursor`. Before it builds its reply the apply runs
  `set constraints all immediate`, so the deferred triggers and the sequence (§2.1) run
  first. If the transaction took a seq `s`, the cursor is `s` and the snapshot is read after
  it: the apply holds its head, so nothing else can commit in between. If it took none, the
  snapshot and the head are read in one statement. A replayed receipt returns the stored
  reply, whose cursor matches its snapshot.

Every completed full round at 15 leaves the device with a baseline and a cursor that agree.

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
   - require `fp(post-apply W rows) == mergedFingerprint`, otherwise raise the existing
     "…differs from the accepted merge.".
   If it took none (every write was a no-op), `T` is empty and the cursor stays
   `baseCursor`.
6. Insert the receipt with the new columns `mode`, `base_cursor` and `result_cursor`
   (nullable; `mode` defaults to `'full'`; any check on `mode` is added `NOT VALID`, because
   the receipts table has no retention). `result_fingerprint` is `fp(post-apply W)`.
7. Reply `{ "status": "applied", "fingerprint", "cursor": {"epoch","seq"}, "rows": [post-apply projected rows of T] }`.
   The reply is also stored as `result_json`. It is small, because T ⊆ W.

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
- The day-note checkpoint keys.

No seeds: the round ends at once, with no read of rows, no plan and no apply. The cursor
stays.

Then apply the following rules until nothing is added. "Any copy" means B, L or H.

| Rule | Brings in | Why (resolver code that reads it) |
|---|---|---|
| R0 spine | Always: the profile, categories, behaviors, schedules, slots, definition and configuration events, note shortcut states, place label settings, place markers, Where dismissals, periods, Behavior source links, import runs. About 150 rows on the fixture | `validateInputGraphs`, `mergeFieldGroups`, `followProfileTimezone`, `uniqueSortOrders`, group checks (`nestedGroupLeaders`, `unmirroredRoutines`, `archivedParentsWithNewSteps`), `retainNoteShortcutExclusions`, `oneSlotPerStartTime`, `withBehaviorHistory` |
| R1 parents | Every parent named by the contract's `parents`, transitively | Graph validation ("read a complete graph"), measured in §1 |
| R2 Occurrence cluster | For an Occurrence in W: every row in any copy that references it. That covers status events, time sessions, reminders, interventions, completion place label, source matches, and moves that name it in any field. It also covers mappings by `local_id`, imported notes by `target_local_id`, and its **schedule-identity twins** in any copy, `(behavior_id, local_date, schedule_start_time, range identity)` for `origin = 'scheduled'`. Each twin brings in its own cluster | `referencedOrProtectedOccurrenceIds`, `protectedOccurrenceIds`, `unifyDataHoldingTwins`, `coalesceGeneratedOccurrences`, `historyBranches`, `compatibleInitialMarks`, `regeneratedTwin`, `regeneratedReminder`, `reconcileOccurrenceReminders`, `oneRunningSessionPerOccurrence`, `clearedMovedLineage`, `withoutOrphanReadOnlyRows`, D39 delete acceptance |
| R3 spine deletes | A spine row that is deleted, new or re-parented on one side brings in every row in any copy that references it, transitively. Example: schedule → its slots → their Occurrences → their clusters | `withoutGeneratedOccurrencesOfRemovedSchedules`, `applyDeleteSemantics` (slot or Occurrence missing), `detachedLikeTheAccount`, `followKeptConfiguration` |
| R3b slot moves | A slot that is new, or whose `behavior_schedule_id` or start time differs between any two copies, brings in every slot in any copy with the same schedule and the same start time as any of its versions, and R3 applies to each of them | `oneSlotPerStartTime` can drop a slot neither side deleted and repoint its Occurrences |
| R4 same day | Day notes in any copy with the same `local_date` as a day note in W | `mergeDayNoteDateCollisions`, `day_notes_user_date_key` |
| R5 unique keys | For every unique key the database or the pre-pass enforces on a synced table, the rows in any copy sharing the key with a row in W. Example: `occurrence_source_matches_once_per_behavior` and the one-standing-completion index | Uniqueness pre-pass |
| R6 place labels | A change to `place_label_settings` brings in every row of the place-label kinds | `retainPlaceLabelInvariants` (disabling labels removes them all) |

**Merge-induced spine changes.** After planning on W, the runtime checks the plan: if a
spine row's merged value matches neither L nor H (the merge itself deleted or changed it)
and rows outside W reference that row, the runtime adds those rows by R3 and plans again.
A second such expansion falls back to a full round. On hosted, a cascade that still escapes
W fails `T ⊆ W` (§3.2); locally, a trigger side effect outside W keeps its own log entry
(§5.2). `tests/sync-known-bugs.*` gains the two-slots-moved-to-one-time case.

**Where hosted rows come from.** No extra hosted read is needed:
`H|W = B|W ⊕ Δ_H|W`. Outside the delta, hosted equals the baseline by invariant I1 (§5.2).
Every lookup above runs against `account_sync_baseline_rows` (covering B and, through the
delta, H) and the local tables (L), using the indexes in §5.1.

**R5 can be checked mechanically.** A SQL test lists every unique index on a synced table
from `pg_indexes`. It fails if `accountSyncWorkingSet` has no declared key for that index
(§8.5).

**R0 grows with account age.** Definition events, configuration events, periods, Where
dismissals, import runs and source links accumulate. The benchmark (§8.5) measures R0's
share of W on the "more Behaviors, weekly edits" fixture. If R0 makes the one-day round
miss its target, W1 narrows it: R0 keeps the definition set (profile, categories, behaviors,
schedules, slots, settings, markers), and the history kinds come in per Behavior that is
in W. The equivalence test (§4.3) must pass before and after.

### 4.3 Proof obligation

**Claim.** Let W contain every key where B, L or H differ, and let W be closed under R0–R6.
Then:

1. `resolve(B,L,H)` restricted to W equals `resolve(B|W, L|W, H|W)`, including writes and
   conflicts.
2. Outside W, the full merge is the identity: B = L = H there (under same), and no rule reads
   a row outside W to decide a row inside it, or the other way round.

The seeds cover every differing key: L differs from B only at log keys (I2, §5.2), and H
differs from B only at delta keys (I1 plus the change index).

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

## 5. The local side (Mac now, iPhone later)

### 5.1 SQLite migration 0035, `0035_incremental_account_sync.sql`

**`account_sync_baselines` is rebuilt** with the table-rebuild pattern. The rebuild:

- **drops `baseline_json`**;
- keeps every existing column, with `baseline_fingerprint` becoming an opaque **baseline
  token** (the full fingerprint after a full round; `sha256(previous token + ":" + idempotencyKey)`
  after a delta round);
- adds:

```sql
hosted_epoch TEXT, hosted_cursor INTEGER, cursor_contract INTEGER, baseline_digest TEXT,
delta_rounds INTEGER NOT NULL DEFAULT 0, full_round_at TEXT,
digest_checked_at TEXT, audit_checked_at TEXT,
force_full INTEGER NOT NULL DEFAULT 0 CHECK (force_full IN (0,1))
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
(`packages/local-runtime/src/account-sync.ts`) from the store's export. Local tables carry the
hosted names:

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
  row under the row hash.
- **I2:** every key whose live local row and baseline row differ under the row hash has at
  least one entry in `sync_local_changes`.

**After a full round:**

- Replace every baseline row with the returned snapshot.
- Set the cursor from the reply.
- Delete the log entries with `seq <= r`, where r was read before L. Entries written after
  r stay, including the round's own local writes.
- Set the token to the full fingerprint.

**After a delta round:**

- Set the baseline rows of W to **H_W** (`B|W ⊕ Δ_H|W`), overwritten with the server's
  returned rows for T. Never use merged_W: merged can be same as hosted without being equal
  to it, and the baseline mirrors hosted (I1).
- Set the cursor to the reply's cursor, or to the read's head when the plan had no hosted
  writes.
- Delete the log entries with `seq <= r` **whose key is in W**. Every other entry stays: keys
  outside W, writes the person made during the round, the round's own local writes and the
  side effects of local triggers. They seed the next round, which finds the settled ones
  same and deletes them.
- Set the token to `sha256(previous token + ":" + idempotencyKey)`; for a round without a
  hosted apply, the key is computed the same way and only used here.
- Update the digest incrementally.

**Why keys outside W stay right.** Hosted did not change them: the apply's
`s = baseCursor + 1` check proves no other commit, and T ⊆ W (§3.2); a round without hosted
writes stores the read's head, and every key changed up to that head was in the delta. The
device's changes to them still have their log entries, because compaction never deletes an
entry outside W or after r.

### 5.3 Store commands (Rust, `crates/cadence-local-store` + Tauri)

| Command | Does |
|---|---|
| `auth_read_sync_delta_context(profile)` | Returns `{accountLinkId, epoch, cursor, cursorContract, logKeys (distinct), forceFull, token, digest, digestCheckedAt, auditCheckedAt}` |
| `auth_read_sync_rows(profile, keys)` | Returns `{logMark: r, rows: [{kind, id, baseline \| null, local \| null}]}`, with r and the rows read in one read transaction |
| `auth_sync_neighbors(profile, query)` | Lookups for §4.2: rows referencing ids, twins by schedule identity, day notes by date, slots by schedule and start time, all rows of given kinds (spine, place labels), in baseline and local |
| `auth_apply_account_sync_delta(profile, payload)` | One transaction (below) |
| `auth_record_sync_lost_reply(profile, payload)` | One transaction: writes the given baseline rows for W, sets `force_full = 1`, marks the outbox, clears the journal; no log compaction |
| `auth_audit_sync_log(profile)` | The local audit (§5.6): appends a log entry for every key whose local row hash differs from its baseline row hash and that has no entry; returns the count |

`auth_apply_account_sync_delta` runs these steps in one transaction:

1. Compare-and-set the token and the cursor.
2. Apply `localWrites` with the existing per-row compare against `localRows`, using the same
   code as `sync_apply.rs`. A refused row refuses the whole transaction, as today.
3. Upsert or delete the baseline rows of W (H_W with the reply's rows for T).
4. Set the cursor, `cursor_contract`, the token and the digest.
5. Delete log entries with `seq <= r` whose key is in W.
6. Mark the outbox up to `outboxHighWater`.
7. Clear the journal.

`auth_account_sync_context` (the full path) builds `baselineJson` from the rows, so the
runtime's full round does not change. `auth_complete_account_sync` and the first-link commit
gain the r compaction of §5.2.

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
| Day-note checkpoint | The delta plan carries a `dayNoteCheckpoint` (§4.4) |
| Head moves twice | The apply refused with "hosted account changed" twice in a row: the round is retried full once (rare; the full path has its own compare-and-set) |

A completed full round clears `force_full`. Thresholds go to `docs/RULES_REGISTER.md` (§10).

**First link.** First link reads r before it reads L. Its commit deletes log entries with
`seq <= r` and keeps the rest. A write made while first link plans (a day note, a travel
setting, a reminder marked sent, in tables the first-link revision guard does not cover)
therefore has an entry after r and seeds the first delta round.

### 5.6 Audits

**Row hash.** `row_hash` is the SHA-256 of canonical `{kind, id, value}` with `updated_at`
dropped, using the existing fingerprint's canonicalization. Core exports it as
`accountSyncRowHash`; Rust implements the same function and a shared test vector file pins
both. `baseline_digest` is the XOR of the baseline's row hashes, kept in O(changed rows).

**Hosted audit (I1).** When the delta read shows `head == cursor`, the runtime calls
`public.read_account_sync_digest(p_contract)`. It returns `{epoch, cursor, digest, rows}`
(`bit_xor` over the same per-row hash; one full scan, about 1.5 s server-side on the
fixture, with a reply of a few bytes). A mismatch at the same cursor sets `force_full` and
records a sync event. This catches a change-index miss that the step-2 check did not hit.

**Local audit (I2).** `auth_audit_sync_log` compares the row hash of every live local synced
row with its baseline row hash, entirely on the device, and appends a log entry for every
differing key that has none. It does not force a full round: the next delta round merges
those keys like any other change. Keys that differ in a way `same` ignores (pre-travel
configuration events) are rechecked on each audit and settle without writes.

**Cadence.** Each audit runs when its `…_checked_at` is null, more than **24 hours** old, or
in the future (a device clock that jumped back must not stop the audits).

**Store migrations.** A store migration that touches a synced table (a table rebuild, a data
change) ends with `UPDATE account_sync_baselines SET force_full = 1` and recreates the three
log triggers of every rebuilt table. A crate test runs all migrations and fails if a table in
§5.1 lacks any of its three log triggers. `docs/DESKTOP_DATA_MODEL.md` states this rule.

## 6. Contract and compatibility

**Contract 15 is additive:**

- Register `(15, 'profile', 'delta_cursor')` in `account_sync_contract_row_rules`. The rule
  hides nothing. It only makes 15 current, the same device contract 14 used.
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
| **Concurrent web or MCP edit during a round** | A commit after the read moves the head: step 2 refuses, or step 5 finds `s ≠ baseCursor + 1`. The runtime re-reads the delta from the cursor (cheap), widens W, replans and retries up to 2 times |
| **The person edits during a round** | An edit to a row the plan writes locally refuses the local transaction; §5.4 item 4 records today's lost-reply baseline and runs one full round. An edit to any other row keeps its log entry and seeds the next round |
| **Account deletion** | Heads and changes are removed with the profile. The delta read returns `no_profile`, and the runtime takes the existing Ticket 406 path for a hosted account that no longer exists. The local data stays and becomes local-only |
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
- **Core:** `ACCOUNT_SYNC_CONTRACT = 15`. `accountSyncWorkingSet(seeds, lookups) → { keys, reason? }`.
  `accountSyncRowHash(entity)`, the fingerprint over partial snapshots, the delta
  idempotency key (§3.2) and the merge-induced spine check (§4.2).
- **Test vectors:** a shared JSON file of row hashes and keys that both the TypeScript and the
  Rust row hash must reproduce.

### 8.2 Workstream 1: Postgres, core resolver, SQL smokes

Owned paths: `supabase/migrations/`, `packages/core/src/resolvers/`,
`packages/core/src/sync-contract/`, `scripts/account-sync-rpc-smoke.mjs`, `tests/sql/`,
`scripts/supabase-rls-smoke.mjs`, `scripts/audit-public-database.mjs`, the purge call in
`lib/services/` and `app/api/occurrences/sync/route.ts`, and a new
`scripts/check-account-sync-projection-migrations.mjs` wired into `migrations:check`.

1. **Migration A:** the head backfill and profile triggers, the staging tables, the
   statement and commit-time triggers, the change index, the purge and force-resync helpers,
   and `account_sync_project_rows`. Refactor `account_sync_snapshot()` onto it. Patch
   functions with `pg_get_functiondef` and `replace()`, per `docs/SUPABASE_WORKFLOW.md`.
   `set local lock_timeout`.
2. **Migration B:** contract 15, the rule-control registry, `read_account_sync_changes`,
   `read_account_sync_digest`, the cursor in the contract-15 full replies, delta mode in
   `apply_account_sync_plan`, and the receipt columns.
3. **Core:** `accountSyncWorkingSet` with R0–R6 and R3b, the row hash, the delta key,
   contract 15 and codegen. The equivalence property test.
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
     product transaction and the apply.
5. **RPC smoke:** `scripts/account-sync-rpc-smoke.mjs` gains contract-15 requests (delta read
   and delta apply), confirms that contracts 8–14 still get unchanged envelopes, and simulates
   a contract-16 kind addition: a contract-15 delta read never returns the new kind.
6. **Registries and checks:** the RLS smoke lists and the audited registry, including the
   pre-existing gap in §1; the projection-migration check of §2.1.

### 8.3 Workstream 2: store crate, local runtime, Mac

Owned paths: `crates/cadence-local-store/`, `apps/desktop/src-tauri/migrations/0035_*`,
`apps/desktop/src-tauri/src/`, `packages/local-runtime/`, `apps/desktop/src/`.

1. Migration 0035, the backfill and triggers, with crate tests for I2: every column of every
   table in §5.1 logs its key; every table keeps its three triggers after all migrations; a
   write to each synced table during a first link appears in the next delta's seeds; the
   local-only startup prune.
2. The store commands in §5.3, plus Tauri wiring, and the Rust row hash against the shared
   vectors.
3. **Runtime:** a delta round in `account-sync.ts` behind the fallbacks in §5.5, for the
   automatic `synchronize` operation only (§4.4). It recovers the journal, reads pages,
   computes W through ports, reads the rows of W with r in one read transaction, plans, runs
   the merge-induced spine check, journals (hosted writes only), applies and completes. Also
   journal v2 recovery and both audits.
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
  - each closure rule R0–R6 and R3b with a minimal history that fails without it;
  - the fallback conditions;
  - journal v2 encoding and each recovery branch of §5.4, including a refused local finish
    (baseline = today's lost-reply rule, `force_full` set) and a transport error (entry kept);
  - key-scoped compaction: an edit landing between the context read and the row read, and a
    local trigger side effect outside W, both keep their entries;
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
  - every `tests/sync-known-bugs.*` case runs in both modes, plus the two-slots-moved case.
- **Benchmark** (`tests/account-sync-delta.bench.ts`, on the `year` fixture and its two
  doubled variants), timing, with JIT and with `node --jitless`:
  - a full round;
  - a one-day delta: 10 local and 10 web marks, one day of horizon generation on both sides
    (the hosted 00:05 UTC `/api/occurrences/sync` run and local generation), the day's
    reminder-delivery updates, and one schedule edit;
  - a 35-day catch-up.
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

## 11. Owner questions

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
   here). Is a slow but rare full round acceptable for the iPhone? The alternative is a
   separate streaming first-link design.

## 12. Review answers

Three adversarial reviews (convergence C, durability D, compatibility and security S) were
answered on December 13, 2026. Each finding was checked against the code.

| # | Finding | Answer |
|---|---|---|
| C1 | Step 2 reads the head without a lock; a writer mid-transaction gets seq K+1, the apply takes K+2 and the cursor skips it | **Changed.** Real. Step 2 reads the head and W in one statement, and step 5 requires the apply's own seq to be `baseCursor + 1` (§3.2). The suggested early `FOR UPDATE` on the head was not taken: a head held before row work deadlocks against a product transaction that holds row locks and waits for the head. Race smoke added (§8.2) |
| C2 | The baseline is both merge ancestor and hosted mirror; the lost-reply rule needs the device's row as ancestor | **Changed.** Real. A refused local finish records today's `lostReplyBaseline` restricted to W and sets `force_full`, so the next round is exactly today's full round on today's baseline (§5.4 item 4). No ancestor table: the full round is the simplest rule that is equal to today by construction, and the delta round's short window makes it rare |
| C3 | Compaction by seq alone deletes entries of keys outside W (h moved; local trigger side effects) | **Changed.** Real (0032 and 0033 triggers confirmed). Compaction is key-scoped: only entries with `seq <= r` whose key is in W are deleted; everything else, including side effects and the round's own writes, seeds the next round (§5.2). The stored high-water and the three-expansion cap are gone |
| C4 | Local triggers log nothing during first link; the first-link guard misses eight tables | **Changed.** Real (`reminder_deliveries`, `travel_settings`, `day_notes`, `periods`, `behavior_source_links`, `occurrence_source_matches`, `occurrence_moves`, `behaviorlog_import_runs` have no revision trigger). Triggers log unconditionally; first link compacts at r read before L; local-only stores prune at start (§5.1, §5.5). Crate test added |
| C5 | Nothing audits I2 | **Changed.** Local audit `auth_audit_sync_log` appends entries for differing keys daily (§5.6); store migrations that touch a synced table set `force_full` and recreate the triggers, with a crate test |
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
| S12 | A cursor added in `account_sync_snapshot()` leaks below 15 | **Changed.** The cursor is added only in the contract-15 wrappers; a replayed full receipt returns its stored, consistent cursor (§3.1) |
| S13 | No pg_cron; purge needs an index, batching and a grant | **Changed.** Purge is a service-role-only public function called from the daily maintenance route, per user in batches, with a partial index; the multi-user writer list is corrected (§2.3, §2.1) |
