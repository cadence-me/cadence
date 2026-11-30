# Ticket 350 Execution Record — Organization Transfer (`cadence-me`) and `main` Merge Queue

Date: November 29, 2026 (UTC window: `2026-11-29T17:48Z` – `2026-11-30T00:10Z`)
Ticket: `docs/TICKETS.md`, Ticket 350
Decision: `docs/DECISIONS.md`, 2026-11-21 ("Merge queue; the repository moves to an organization")

## Summary

`emixd12/cadence` transferred to the free GitHub organization `cadence-me` as
`cadence-me/cadence`, preserving repository ID `1261353608`, public visibility,
branch protections, environments, releases, desktop update redirects, historical
Trust evidence URLs, and both Vercel projects. `main` now requires a GitHub merge
queue (`MERGE` commit method, `verify` as the sole required status check).

## Step-by-step execution evidence

### Steps 1–3 (completed prior to transfer day)

1. `CI` runs on `merge_group` (PR #356, November 21, 2026).
2. `scripts/download-public-trust-history.mjs` accepts both legacy origins
   (`https://emixd12.github.io/habit-tracking-app/trust/` and
   `https://emixd12.github.io/cadence/trust/`) when `TRUST_PAGES_ORIGIN` is
   `https://cadence-me.github.io/cadence/` (November 22, 2026).
3. `emixd12/emixd12.github.io` held a staged copy of `cadence/trust/` (commit
   `e33d350`, November 22, 2026) with `tools/capture-trust.mjs`.

### Step 4: Create `cadence-me` organization

- Created free GitHub organization `cadence-me` (`id: 362776812`, `plan.name: free`,
  contact email `hello@cadence-me.com`, personal-account ownership under `emixd12`).
- Removed third-party OAuth application access restrictions on `cadence-me` so `gh`
  operates without per-app approval blocks.

### Step 5: Freeze Trust publication and refresh archive

- Confirmed zero `Public Trust evidence` runs `in_progress` or `queued`.
- Disabled workflow `Public Trust evidence` (`id: 343427146`, state `disabled_manually`).
- Refreshed `emixd12/emixd12.github.io` with
  `node tools/capture-trust.mjs https://emixd12.github.io/cadence/ cadence`:
  - `94` index entries, `57` under `https://emixd12.github.io/cadence/trust/`,
    `116` files verified against `cadence/trust/SHA256SUMS`, `6` written (capturing
    runs `45246485958` and `45464043690` plus updated `latest.json` and `snapshots.json`).
  - Pushed commit `f7479475db5ec036df4c1ea8152bbe5408a05975` to `emixd12/emixd12.github.io`.
  - Pages build workflow `46291786603` completed with `success`.
- Captured pre-transfer SHA-256 digests of all 6 desktop updater feeds and release assets
  under `https://github.com/emixd12/cadence/releases/download/...`.

### Step 6: Transfer repository and install GitHub Apps

- Transferred `emixd12/cadence` → `cadence-me/cadence`.
- Installed **Vercel** (`installationId: 187210196`) and **ChatGPT Codex Connector**
  GitHub Apps on `cadence-me` (verified in `cadence-me` organization installations;
  both fired live on PR #365).
- Re-linked both existing Vercel projects in place (`POST /v9/projects/{id}/link` with
  `cadence-me/cadence`):
  - `cadence` (`prj_9tZKRXZ6IdT56ZLKVSmoJH5AAYhs`): `repoId: 1261353608`,
    `org: cadence-me`, `repoOwnerId: 362776812`, `envCount: 63` preserved.
  - `cadence-marketing` (`prj_BLlsxoaz1wSvWuK7xcZLLkHglQcR`): `repoId: 1261353608`,
    `org: cadence-me`, `repoOwnerId: 362776812`, `rootDirectory: apps/marketing`,
    `envCount: 2` preserved.

### Step 7: Post-transfer verification gate (before any source or variable changes)

- **Repository identity:** `gh api repos/cadence-me/cadence` returned `id: 1261353608`,
  `full_name: cadence-me/cadence`, `private: false`, `default_branch: main`,
  `has_pages: true`.
- **Branch protection & environments:** `main` protection (`verify`, `strict: true`,
  `enforce_admins: true`, `required_conversation_resolution: true`) and environments
  `public-trust-preview`, `public-trust-production`, and `github-pages` stayed intact.
- **New Pages site:** `https://cadence-me.github.io/cadence/trust/snapshots.json`
  returned `HTTP 200` immediately after transfer (no manual seeding required).
- **Archived Trust evidence:** all `116/116` files at
  `https://emixd12.github.io/cadence/trust/...` returned `HTTP 200` (redirects
  disallowed) with exact SHA-256 matches against `SHA256SUMS`.
- **Desktop update feeds & assets via old `emixd12/cadence` redirect URLs (6/6 exact SHA-256 match):**
  - `desktop-stable/latest.json`: `e4b31706f28b8050b2f46f0b5ceb3e37d0757ae39121dcd1e06d81270359ffa0`
  - `desktop-preview/latest.json`: `e4b31706f28b8050b2f46f0b5ceb3e37d0757ae39121dcd1e06d81270359ffa0`
  - `desktop-updater-qa-20260928/latest.json`: `2217e401d538d93abc33c81212a670e7b54c13be6e2931d8bb554ab0c0c790b6`
  - `desktop-stable/Cadence_0.1.19_aarch64.app.tar.gz`: `0ce2fe057e313bb83175d62c98b7abc9fab9a5c6be6bd34351f5775086b4b429`
  - `desktop-stable/Cadence_0.1.19_aarch64.app.tar.gz.sig`: `aad271bfc1d839ec8f717323936d0bc399ac0c8093e5a44f1b7ff6f5c143abbc`
  - `desktop-stable/Cadence_aarch64.dmg`: `4cf7d987a59e9ff994787d57142e40e11712dff4913994a354aa0f8fdfb0f1e5`
- **Vercel builds from `cadence-me/cadence` (commit `7ba3ad7e`):**
  - `cadence`: `dpl_7dCqUePSaQP77uhFSKGJD2rTMCTr` — `READY` (`org: cadence-me`, `repo: cadence`)
  - `cadence-marketing`: `dpl_Dc2uGLqFwYxhERZYfk3scRgvJLYR` — `READY` (`org: cadence-me`, `repo: cadence`)

### Step 8: Remote, Trust variables, source-URL PR, and messaging entry

- Updated local Git `origin` to `git@github.com:cadence-me/cadence.git` (shared by main
  checkout and linked worktrees).
- Set `TRUST_PAGES_ORIGIN=https://cadence-me.github.io/cadence/` at repository scope,
  `public-trust-preview`, and `public-trust-production` (read back and verified).
- Rebased PR #365 (`ticket-350/source-urls`, commit `76d970e2`) onto `main`, filled in
  the November 29, 2026 transfer date in `docs/DESKTOP_BUILD.md` and
  `docs/DESKTOP_RELEASE.md`, logged `P-105` in `docs/MESSAGING_CHANGES.md`, passed all
  local and CI checks (`verify` green, Codex review zero findings), and merged PR #365
  into `main` as `e5d526354339053882a7ef2b683e0cf8e3a84a1e`.
- Automatic Production deployments from `e5d52635` reached `READY`:
  - `cadence`: `dpl_DxZGVN1msomNuQEH3GPnmYXZPnnt`
  - `cadence-marketing`: `dpl_5hLMJGZbpFy9bKZJX3gXpFvJpNBX`

### Step 9: Re-enable Public Trust evidence and verify two publications

- Re-enabled `Public Trust evidence` (`active`).
- Discovered and resolved two pre-existing Trust pipeline blockers unrelated to the
  transfer:
  1. **Expired Vercel token:** `cadence-public-trust-actions` expired on
     `2026-11-25T02:45:00Z` (causing scheduled runs since Nov 25 and initial run
     `46294423158` to fail). Rotated to `cadence-public-trust-actions-2026-11` (scoped to
     `team_BxWfRYU1gqrl6Ba6t7Vm3wp1` / All Projects, 90 days, **expires February 27, 2027**)
     and updated `VERCEL_TOKEN` in both `public-trust-preview` and
     `public-trust-production`.
  2. **Marketing route allowlist cap:** Preview dry-run `46296665391` proved the rotated
     token worked but failed collection with `Route count is outside the bounded allowlist.`
     because the Periods MCP tools grew the combined marketing route list
     (`marketingContracts` + `config/public-marketing-route-candidates.json`) to `103`
     routes against `MAX_ROUTES = 96`. Merged PR #464 (`1671c3cbd674e2a5daef8c785d09893c571d79e3`)
     raising `MAX_ROUTES` to `160` and updating `tests/developer-docs.test.ts` to cover
     the combined list.
- Verified two consecutive Production publications (`initialize_empty_history=false`)
  against `1671c3cbd674e2a5daef8c785d09893c571d79e3`, `dpl_DxZGVN1msomNuQEH3GPnmYXZPnnt`,
  and `dpl_5hLMJGZbpFy9bKZJX3gXpFvJpNBX`:
  - **Publication #1 (`46325912729`):** `success` (`collect` 1m 34s, `publish` 59s).
    Published `20261129T235700Z-1671c3cbd674`. Index grew `94` → `95`.
  - **Publication #2 (`46326163993`):** `success` (`collect` 49s, `publish` 52s).
    Published `20261129T235915Z-1671c3cbd674`. Index grew `95` → `96`.
- Readback of `https://cadence-me.github.io/cadence/trust/snapshots.json` confirmed full
  history preservation (`96` total):
  - `37` under `https://emixd12.github.io/habit-tracking-app/trust/`
  - `57` under `https://emixd12.github.io/cadence/trust/`
  - `2` under `https://cadence-me.github.io/cadence/trust/`

### Step 10: Enable merge queue on `main`

- Enabled `Require merge queue` on the `main` branch protection rule (`BPR_kwDOSy66iM4E519G`).
- GraphQL readback confirmed `mergeQueue` `MQ_kwDOSy66iM4ABdl1`:
  - `mergeMethod: MERGE`
  - `mergingStrategy: ALLGREEN`
  - `maximumEntriesToBuild: 5`, `maximumEntriesToMerge: 5`, `minimumEntriesToMerge: 1`
  - `minimumEntriesToMergeWaitTime: 300`, `checkResponseTimeout: 3600`
  - Required check remains `verify` only; `isAdminEnforced: true`;
    `requiresConversationResolution: true`.

### Step 11: First pull request through the merge queue (timings)

- PR #467 (`docs/ticket-350-merge-queue-note`, head `55b1956b`, updating
  `docs/OPERATIONS.md`) went through the queue cleanly:

| Stage | Timestamp (UTC) | Duration | Reference |
| --- | --- | --- | --- |
| PR opened | `2026-11-30T00:04:10Z` | — | PR #467 |
| PR `pull_request` CI | `00:04:13Z` → `00:06:22Z` | 129 s (2m 09s) | Run `46326690673` |
| Enqueued in `main` merge queue | `2026-11-30T00:07:30Z` | — | `MQE_lQDOSy66iM8AAAABSzMGu84ABdl1zgRpeYc` |
| `merge_group` CI (`gh-readonly-queue/main/pr-467-...`) | `00:07:48Z` → `00:09:48Z` | 120 s (2m 00s) | Run `46327037280` |
| Merged to `main` (`a502f72b`) | `2026-11-30T00:10:14Z` | 164 s enqueue→merge (2m 44s) | Commit `a502f72be372da72ec151981c9de26a12dd841ba` |

`merge_group` job breakdown (`46327037280`):
- `Desktop frontend and marketing builds`: 30 s (`00:07:52Z` → `00:08:22Z`)
- `Repository checks and typecheck`: 45 s (`00:07:52Z` → `00:08:37Z`)
- `Tests (2 of 3)`: 57 s (`00:07:51Z` → `00:08:48Z`)
- `Web build`: 59 s (`00:07:51Z` → `00:08:50Z`)
- `Lint`: 65 s (`00:07:52Z` → `00:08:57Z`)
- `Tests (3 of 3)`: 72 s (`00:07:52Z` → `00:09:04Z`)
- `Tests (1 of 3)`: 111 s (`00:07:51Z` → `00:09:42Z`)
- `verify`: 2 s (`00:09:45Z` → `00:09:47Z`)

## Operational follow-ups

- Never create a repository named `cadence` or `habit-tracking-app` under `emixd12`
  (preserves GitHub redirects for installed Cadence for Mac clients).
- Before the next Mac release, update the local ignored `build-env.sh`
  `CADENCE_UPDATER_ENDPOINT` to
  `https://github.com/cadence-me/cadence/releases/download/desktop-stable/latest.json`.
- Rotate `cadence-public-trust-actions-2026-11` (`VERCEL_TOKEN` in
  `public-trust-preview` and `public-trust-production`) before **February 27, 2027**.
