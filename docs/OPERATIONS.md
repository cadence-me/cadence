# Agent Operations Runbook

Use this file after `AGENTS.md` and `STATUS.md` to run the repository consistently.

For a new external service, complete the reusable brief in
`docs/INTEGRATION_PLAYBOOK.md` before committing to scope. Keep runtime product
connections separate from agent access to provider accounts.

## Setup

If local `npm` or `node` is not on the shell path, load the workspace
dependencies and use their Node 24 runtime. Do not run release checks with the
older Node installation under `/Users/emi/.local/bin`.

## CLI commands

Project-local CLI tools:

```bash
npm run supabase -- --version
npm run sequenzy -- --version
npm run agentmail:version
```

Supabase and AgentMail are dev dependencies. The Sequenzy command downloads
the exact reviewed CLI version through npm's isolated execution cache, so it
requires npm registry access when that version is not already cached.

### Search Console agent CLI

Use the existing `gcloud` identity `info@identityscaffolding.com` to impersonate
`polyak-agent@polyak-precious--1726112956978.iam.gserviceaccount.com`.
The CLI targets only `sc-domain:cadence-me.com`. It captures short-lived tokens
in memory and preserves existing ADC credentials and global CLI configuration.
No service-account key or additional OAuth client is required.

Cloud IAM impersonation and Search Console property access are separate.
Scoped token minting and the Search Console API succeeded on 2026-10-07;
the service account did not yet have Cadence property access.
The owner must grant this service account **Full** user access in Search Console
before the commands can operate on Cadence. Confirm the grant with `verify`.

```bash
npm run search-console -- verify
npm run search-console -- sitemaps
npm run search-console -- inspect --url http://cadence-me.com/
npm run search-console -- inspect --url https://cadence-me.com/
npm run search-console -- query --start 2026-10-01 --end 2026-10-07 --dimensions page,query
```

Read commands request `https://www.googleapis.com/auth/webmasters.readonly`.
The following writes request `https://www.googleapis.com/auth/webmasters`.
Run a write only after a specific operator instruction names that action and
sitemap URL. Access authorization alone does not authorize sitemap changes.

```bash
npm run search-console -- submit-sitemap --sitemap https://cadence-me.com/sitemap.xml
npm run search-console -- delete-sitemap --sitemap https://cadence-me.com/sitemap.xml
```

Deletion removes the sitemap submission, not website files or search results.
Inspection returns Google's indexed state, not a live crawl. The API cannot
enumerate Page indexing exclusions or request indexing for ordinary HTML pages.
Use the Search Console report or an authorized export for excluded examples.
Performance queries return at most 25,000 rows per invocation and do not paginate.
Before the property grant, `verify` returned HTTP 404 on 2026-10-07.
HTTP 403 or 404 requires checking property access, token scope, API enablement, and quota;
never print tokens to diagnose it. See Google's [authorization guide](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing).
The October 7 alert evidence is in `docs/qa/2026-10-07-search-console-indexing.md`.

CLI verification on 2026-10-07: agents, interactions, resolvers, lint, typecheck,
and build passed. `npm run test -- --maxWorkers=2 --testTimeout=30000` passed
2,523 tests; 29 skipped. The sandbox blocked existing socket tests and font
downloads; authorized reruns passed. Both requested token scopes reached
`sites.list` with HTTP 200 and no Cadence entry. No sitemap write was executed.

## Standard verification

### Local self-verification (Ticket 396)

Use these to check your own work end to end on this machine. Each one prints `--help`, and
every failure names its fix. Exit codes: 0 ok, 1 a check failed, 2 a usage or environment problem.

```bash
npm run local -- up        # start or repair the local stack (loopback, ES256 key, migrations, seeded accounts)
npm run local -- status    # one screen; exit 0 when healthy
npm run local -- exec -- npm run smoke:rls:local   # any command with the proven local environment
npm run local -- psql -c 'select 1'                # psql inside the database container
npm run local -- rehearse  # CI's database gate here, about 75 s (resets the shared local database)
npm run local:see -- /timeline [--mobile] [--script f.mjs] [--keep]   # signed-in render: png, text, aria, report.json
npm run local:mcp -- smoke [--via route]           # every MCP tool on the working tree, real OAuth, validated
```

- The stack is shared by every worktree on the machine. `up`, `reset`, `seed` and `rehearse`
  take a machine-wide lock. Per-worktree output goes to `.local/cadence-local/`. Shared
  state (stack workdir, signing key, proxy socket, lock) goes to
  `${XDG_STATE_HOME:-~/.local/state}/cadence-local/`.
- The app environment is built from key names only. Every key in `.env*` or `.env.example`
  is blank unless the local stack sets it, and `npm run local -- env` proves this through
  `@next/env`. No hosted or provider value reaches a child process.
- Seeded accounts are `cadence-local-<slug>@example.invalid`: `main` for pages, `mcp` for MCP,
  and any slug made with `npm run local -- seed --account <slug> [--fresh]`.
- `seed --scenario` picks the data: `history` (default, ten days), `empty`, or one of the
  year fixtures of the delta sync benchmark (Ticket 410, design §1.1). `year` holds a year of
  history in about 17,700 synced entities (20 Behaviors, 24 times, about 7,800 Occurrences,
  5,500 status events, 3,800 reminders, 400 time sessions, 62 day notes; about 15 s).
  `year-2x-history` holds two years (about 33,500 entities, 25 s); `year-2x-behaviors` holds
  twice the Behaviors with a weekly description edit on each (about 41,000 entities, 45 s).
  Every row goes through the product writers or ordinary service-role SQL, so the change
  index sees it and no `account_sync_force_resync` is needed. The seed report prints the
  entity count by kind.
- The delta sync benchmark (`tests/account-sync-delta.bench.ts`) runs on this stack and a
  debug build of the store's contract binary
  (`npm run desktop:cargo -- build --manifest-path apps/desktop/src-tauri/Cargo.toml --features contract-harness --bin local-store-contract`).
  It reseeds `delta-bench`, `delta-bench-2y` and `delta-bench-wide` first and writes its
  tables to `.local/account-sync-delta-bench/`:

  ```bash
  npm run -s local -- exec -- npx vitest bench --run --project "isolated (bench)" tests/account-sync-delta.bench.ts
  npm run -s local -- exec -- npx vitest bench --run --config tests/helpers/account-sync-delta-bench/vitest.jitless.config.ts
  ```

  The second line is the no-JIT run (the iPhone has no JIT): a forked worker with
  `--jitless`, because vite needs WebAssembly and `--jitless` removes it; the bench then
  sends HTTP through `node:http`, since Node's `fetch` needs WebAssembly too.

  `CADENCE_DELTA_BENCH_FIXTURES=year,year-2x-history,year-2x-behaviors` picks fixtures,
  `CADENCE_DELTA_BENCH_DAYS` (5) sets the one-day rounds, `CADENCE_DELTA_BENCH_CATCHUP`
  (`year`, or `none`) the fixtures that also run the 35-day catch-up,
  `CADENCE_DELTA_BENCH_RESEED=0` skips the reseed, and `CADENCE_DELTA_BENCH_STRICT=1` fails
  the run on a missed target. Without the local stack or the binary it is skipped. It
  is not part of `npm run verify`.
- The app clock cannot be pinned, so "today" in the rendered Timeline and in MCP results is
  the real date.

### Disposable local Supabase rehearsal

`.github/workflows/supabase-rehearsal.yml` runs on relevant pull requests and
manual dispatch. Pull requests use GitHub's merge commit; the job summary records
the checked commit/tree and PR head/base. It runs on a fresh `ubuntu-24.04` VM
with Node 24, read-only repository permission and no hosted secrets or deployment
environment. `scripts/supabase-rehearsal.sh` is restricted to that disposable
runner; use `docs/SUPABASE_WORKFLOW.md` for operator-owned local databases.
The job installs Node.js and dependencies through `.github/actions/setup`, so it
restores `node_modules` from the Actions cache like the `CI` jobs. Before
November 20, 2026 it ran `npm ci` on every run (68 s at the median of 44 runs).

The rehearsal uses the lockfile's CLI 2.105.0 Linux Go backend and existing
project-scoped Docker proxy. It pulls the seven existing pinned images from
`public.ecr.aws/supabase`, the pinned CLI's official default registry and an
existing proxy allowlist entry. The registry and pull inventory come from the
rehearsal helper and the proxy's immutable image list; image pins are not copied.
The rehearsal first pulls the seven approved pins sequentially with standard
Docker through the same proxy. This isolates registry access, reduces concurrent
pull pressure and caches the images before CLI startup. There is no registry or
image fallback, registry login step, or package permission. It copies only
config (without the Auth email template sections, Ticket 332), the empty seed and tracked
migrations into an unlinked workdir, keeps published ports on `127.0.0.1`, and
checks service health before and after `db reset --local`. The tracked migration
version list must exactly match the applied list; its count is derived from the
tested tree. All `tests/sql/*.sql` rollback fixtures then run with
`psql -X -v ON_ERROR_STOP=1`, followed by:

```bash
npm run smoke:rls:local
npm run smoke:account-sync:local
CADENCE_SUPABASE_CONTRACT=1 npx vitest run tests/behavior-store-supabase.contract.test.ts
```

Last, it runs the database-backed `tests/*.local-integration.test.*` files listed
under `run` in `scripts/supabase-rehearsal-integration-tests.json`, one file at a
time, with a 6-minute limit. Before the stack starts, the rehearsal generates a
fresh ES256 key in the private workdir and enables `signing_keys_path` in its
config copy. The CLI passes the key to Auth as container environment, not as a
mount. The helper maps `supabase status -o env` and that key to the
`CADENCE_LOCAL_*` variables in a private file used only by that vitest run. The
run fails if a listed file skips any test or runs none, from vitest's JSON
report. Every other local integration file is under `excluded` with its reason,
usually an app server, a separate opt-in flag or its own isolated project. A unit
test fails when a new `*.local-integration.test.*` file is in neither list. The
tests delete their own users; the final `auth.users` check confirms it. Type drift
(`supabase gen types --local`) is not checked here: the rehearsal excludes
`postgres-meta`, which that command needs.

Registry evidence, October 27, 2026: authenticated GHCR
[run 40561396997](https://github.com/emixd12/cadence/actions/runs/40561396997)
failed the isolated `postgres:17.6.1.132` pull with the fixed
`registry_rate_limit` signal, before any migration check. Read-only manifest
probes at 18:37–18:38 UTC returned 429/`TOOMANYREQUESTS` for six GHCR pins and
ECR's `storage-api:v1.60.4`; the other manifests returned 200. No missing-manifest
response or `Retry-After` header was observed. Only PostgREST could be compared
across both registries and its indexes were byte-identical. The other six
cross-registry identities were not reverified. ECR availability is not guaranteed.

Each image pull permits at most four attempts, with 10-, 20-, and 40-second
backoff only for explicit throttling or specific network interruptions
(`unexpected EOF`, connection reset, I/O timeout, or TLS handshake timeout).
Authentication, missing manifests, proxy rejection, disk/certificate errors,
unknown failures, truncated diagnostics, and process time limits stop retries.
The delay must fit inside the remaining startup budget. This follows the
[ECR throttling/backoff guidance](https://docs.aws.amazon.com/AmazonECR/latest/userguide/common-errors.html)
and the documented retry treatment of
[closed connections and read timeouts](https://docs.aws.amazon.com/boto3/latest/guide/retries.html).
Docker also has its own layer retries within the same command deadline;
[Docker 28.0.4](https://github.com/moby/moby/blob/v28.0.4/distribution/errors.go)
does not retry `TOOMANYREQUESTS` internally.

Local API credentials stay inside the existing config reader. Startup/reset
output is suppressed; failures identify the phase and show only container names,
health, ports and networks. Failed pulls and starts also report their exit code
and bounded diagnostics from at most the final 64 KiB of private output: fixed
failure categories/signals, approved registry and image names, allowlisted HTTP
status codes, the fixed retry delay, and whether earlier output was omitted. No raw message, URL, query,
header, key or credential is emitted. Signals are observations; they do not prove
which failure caused the exit. Plain "rate limit" text does not establish registry
throttling. The proxy logs any rejected request as method and path only. Sequential
pulls share the first start's 8-minute budget; the second start gets 8 minutes
from a stopped stack with this project's two volumes removed. An unrecovered image
pull stops the rehearsal before startup. The 30-minute job
stops only its Cadence containers before ending the proxy. Docker cleanup is
limited to the CLI's prunes filtered by this project's label; the shared network
is never pruned, and nothing touches hosted resources. The runner discards its
temporary volumes afterward.

A successful run establishes migration replay and local database contracts for
the recorded source. Provider acceptance, the Outlook support/scope decision,
installed desktop compatibility and the authorized hosted rollout remain
separate gates. A workflow definition or fake-daemon proxy test is not a completed
database rehearsal.

### Day-progress review bench (Ticket 132)

The development-only `/design-system?preview=day-progress` surface compares
synthetic layouts using actual Occurrence controls. Select the first free
loopback port in 4321–4330 and pass it explicitly to Next. The bench is disabled
in production and must not query account or provider data. Owner layout review
passed on 2026-09-16; Ticket 132 is complete. `docs/qa/day-progress-layout.md` records
the accepted baseline; `docs/qa/day-progress-release.md` separates later release gates.
Ticket 134 starts with `docs/EXTERNAL_EVENT_CONTRACT.md`, then connector
credentials, retrieval, and cache infrastructure. Minor UI polish is deferred.

Calendar capability research lives in `docs/qa/google-calendar-capabilities.md`.
Research does not authorize provider configuration or real-account access.
No Calendar connector or cache is enabled by the synthetic bench.

### Required commands

Run `npm run verify` (`scripts/verify.mjs` lists the steps); `-- --fast` skips the builds.

### GitHub Actions CI

`.github/workflows/ci.yml` runs on every pull request and every push to `main`.
Its checks run as parallel jobs:

| Job | Runs |
| --- | --- |
| `changes` | `scripts/ci-classify-changes.mjs`, outputting `run_full` (`true` or `false`) |
| `checks` | `agents:check`, `interactions:check`, `map:check`, `resolvers:check`, `migrations:check`, `changes:check` (pull requests and pushes, not the merge queue), the full-history check, `public-source:check`, `public-trust:check`, `public-trust:fixtures`, `typecheck` |
| `lint` | `lint` (skipped when `changes.outputs.run_full == 'false'`) |
| `test` | `npm run test` in three shards (`--shard=N/3`), one runner each (skipped when `changes.outputs.run_full == 'false'`) |
| `build` | `build`, with the Next.js build cache (skipped when `changes.outputs.run_full == 'false'`) |
| `sites` | `desktop:build`, `marketing:build`, `marketing:check` (skipped when `changes.outputs.run_full == 'false'`) |
| `verify` | Nothing itself. Requires `changes` and `checks` to pass, every remaining job to pass when `run_full == 'true'`, and every remaining job to be `success` or `skipped` when `run_full == 'false'` |

**Docs-only fast path.** `changes` runs `scripts/ci-classify-changes.mjs` on
every `CI` event and fails open (`run_full=true`) on anything uncertain:

- `push` to `main`, `workflow_dispatch`, and any event other than `pull_request`
  or `merge_group` always output `run_full=true` so `main` receives full
  verification and refreshes the Next.js build cache.
- On `pull_request` (diffing `merge-base(base_sha, head_sha)..head_sha`) and
  `merge_group` (diffing `base_sha..head_sha`), `run_full=false` is emitted only
  when every changed file matches the allowlist: safe root Markdown files
  (`AGENTS.md`, `DESIGN.md`, `PRODUCT.md`, `SECURITY.md`, `STATUS.md`,
  `THIRD_PARTY_NOTICES.md`) and `docs/**/*.md` files that no Vitest test or build
  reads outside `checks`.
- Any unknown path, non-Markdown file under `docs/` (such as
  `docs/ontology/briefing-workbench.json` or evaluation scripts/fixtures),
  test-read doc (`README.md`, `LICENSE`, `docs/DECISIONS.md`,
  `docs/MCP_CONTRACT.md`, `docs/OPERATIONS.md`, `docs/TICKETS.md`,
  `docs/qa/2026-11-26-mcp-apps-spike.md`, `docs/qa/agent-secrets.md`,
  `docs/qa/mcp-directory-submission.md`), missing or invalid SHA, empty diff, or
  git error fails open to `run_full=true`. Diffs pass `--no-renames` so renaming
  a code file or test-read doc into `docs/` still triggers full CI.
- `tests/ci-classify-changes.test.ts` scans `tests/`, app/desktop/marketing
  imports, Vercel ignore scripts, and `.agentic/test-access.json` probes to fail
  CI if any test-read or build-read file would ever be classified as docs-only.

`CI` also runs on `merge_group`, the event the `main` merge queue sends for the commit
it is about to put on `main`. Since November 29, 2026 (Ticket 350; `docs/DECISIONS.md`,
2026-11-21), `main` requires the merge queue with the merge-commit method.

Branch protection on `main` requires only the check named `verify`. Do not rename
that job or remove its `if: always()`: GitHub counts a skipped required check as
passing, and without `always()` the job is skipped when a job it needs fails. A new
job blocks merges only after it is added to `verify`'s `needs` list.

Every check and build job except `changes` and `verify` calls
`.github/actions/setup`. It installs Node.js 24 and restores
`node_modules` from the Actions cache. `.github/actions/setup/dependency-key.mjs`
computes the cache key from the lockfile, `.npmrc` and every `package.json`. It
leaves out the npm scripts that `npm ci` never runs, so adding a script such as
`test:web-client` no longer reinstalls the same packages. Any other manifest change
runs `npm ci` instead. The key names the Node.js major version, not the patch,
because runner images with two Node.js 24 patches serve jobs of the same run. Before
November 21, 2026 the key covered each whole manifest and the Node.js patch: 19
merges to `main` changed it in 30 days, and 8 would have under the current key. A
new workspace folder outside `apps/` and `packages/` needs a line in that script;
`tests/ci-dependency-key.test.ts` fails until it has one. The `build` job
restores `.next/cache` from the newest cache saved on `main`; only pushes to `main`
save it. Lint runs without the ESLint cache: lint is not the slowest job, so the
cache would not shorten a run.

`.github/workflows/web-client-runner.yml` runs `npm run test:web-client` when a pull
request or a push to `main` changes the web client acceptance runner, a file its
tests import, the package manifests or `vitest.config.ts`. The tests drive headless
Chrome against stub chat sites and took about ten minutes of each 12.5-minute CI
run while they were part of `npm run test`. Since November 20, 2026 they are ten
files in `tests/acceptance-web-client/` that share `harness.mjs`, and the workflow
runs all ten at once with `--maxWorkers=10`. The 71 tests and their names did not
change. The job took 609 s at the median as one file and 110 s after the
split (one run). Add a test to the file for its area, or to a new file that calls
`startWebClientHarness()`. The workflow is not a required check, like
`desktop-native.yml` and `supabase-rehearsal.yml`. Read its result before merging a
change to those paths. Decision: `docs/DECISIONS.md`, 2026-11-11, "CI checks run in
parallel".

Measured on November 11, 2026: `CI` took 754 s before the split (median of 160
runs), 145 s on the first run after it and 100 s with warm caches.

### Dagger checks

Do not install `dagger.io/js/vitest` while the CLI is v1.0.0-beta.21. Its test
discovery uses a brace glob that this engine's workspace search does not match,
so `dagger check` would skip every test and still pass.

Install the pinned CLI once, and keep Docker Desktop running:

```bash
curl -fsSL https://dl.dagger.io/dagger/install.sh | DAGGER_VERSION=1.0.0-beta.21 BIN_DIR="$HOME/.local/bin" sh
```

Run from the repository root:

```bash
dagger check --cadence                # the Cadence checks, concurrently
dagger check -l --cadence             # list them
dagger check cadence/typecheck        # one check
dagger check cadence/lint cadence/test
dagger check --cadence -i             # open a shell where an exec fails
dagger call cadence shell terminal    # shell in the checks' container
```

Agents run `dagger check --cadence --progress=report` before every push. Always
pass `--cadence`. A bare `dagger check` also runs `dang-sdk/generate/stale`, a
check that belongs to the Dang SDK module. Set `DAGGER_NO_NAG=1` to drop the Dagger Cloud
sign-up hint from the output.

Dagger never blocks work (`docs/DECISIONS.md`, 2026-11-11, "Keep Dagger"). When
Docker or the Dagger CLI is unavailable, or a check fails for a reason outside
your change, run the npm commands above, note the fault in the pull request and
continue. GitHub Actions `CI` stays the merge gate.

**What the container sees.** Dagger does not read `.git/info/exclude`, so the module
lists each of the owner's entries there by name. When you add a local-only path to `.git/info/exclude`, add it to
the exclude list in `main.dang` as well. Otherwise Dagger copies it into the
check containers and the engine cache, and every change to it reruns all checks.

**Git in the `test` check.** Two test files call `git`. A working tree's own
`.git` cannot be mounted: in a Git worktree it is a file that points outside the
workspace, and Dagger cannot open this repository because of its `worktreeConfig`
extension. The `test` check mounts the Git data of one pinned commit instead,
`fixtureCommit` in `main.dang`. Dagger fetches it once from GitHub and caches it.
It must equal `FIXTURE_SOURCE` in `scripts/build-mcp-hosted-fixtures.mjs`;
`tests/dagger-module.test.mjs` fails when they differ. Inside the container,
`HEAD` is that commit, not your local commit. This works the same from the main checkout and from a worktree.

**Not covered.** `public-source:check` needs the full local history, and
the tests in `tests/acceptance-web-client/` need installed Google Chrome, which the
image lacks; containers on the owner's Mac cannot `apt-get` it. GitHub Actions
runs both. Dagger runs only on local machines: do not enable Dagger Cloud, Cloud
Checks or Cloud engines (`docs/DECISIONS.md`, 2026-10-24).

Each check reads the whole working tree, minus the excluded paths. So any edit,
even to a doc, reruns every check, but not the dependency install. Per-check
input filters are deferred until a full run after an edit passes about 3
minutes.

For UI changes, also run the app and inspect at least:

- `/timeline`
- the affected route
- a desktop viewport
- a narrow mobile viewport around 390px wide

### Claude cloud sessions

Claude Code cloud sessions run in the owner's personal `cadence` cloud
environment on claude.ai. Each session gets a fresh clone on an Anthropic-hosted
Ubuntu 24.04 x86_64 VM with about 4 vCPUs, 16 GB of RAM and 30 GB of disk.
The environment uses **Trusted** network access, which reaches npm, nodejs.org,
GitHub, Google Fonts and the Docker registries. Its environment variables
should hold only `BASH_DEFAULT_TIMEOUT_MS=600000` and
`BASH_MAX_TIMEOUT_MS=1800000`.
Decision: `docs/DECISIONS.md`, 2026-10-29.

`.claude/settings.json` runs `scripts/claude-cloud-session.sh` at every session
start. The script exits at once unless `CLAUDE_CODE_REMOTE` is `true`, so local
sessions are unaffected. In a cloud session it:

- installs the latest Node 24 from nodejs.org into `/opt/node24` after checking
  its SHA-256 sum, and puts it first on `PATH` for later commands. The image's
  default is Node 22.
- sets `NODE_USE_ENV_PROXY=1` for the install and later commands, so Node
  requests use the session proxy. Without it, the AgentMail CLI postinstall
  downloads its binary but never exits, and `npm ci` hangs.
- runs `npm ci` when a `package.json`, the lockfile or the script changed. If
  the install fails or runs past 240 seconds, it retries with
  `--ignore-scripts`, which skips the AgentMail CLI binary download. The
  retry has the same limit, so the hook ends inside its 900-second timeout.
  The cache records whether install scripts ran. Every cached resume repeats
  the `--ignore-scripts` warning until a complete install succeeds.
- prints the Node version, the install result and the limits below into the
  session's context.

Dagger is not installed in cloud sessions. Run the checks in "Required
commands" as npm commands. `public-source:check` needs full history; run
`git fetch --unshallow` first when the clone is shallow.

Cloud sessions cover web, resolver, marketing and docs work, the Vite desktop
frontend build, and pull requests. Tauri native builds, dev-signed installs,
installed acceptance, Apple signing and notarization, test-device driving and
any interactive provider sign-in stay on the owner's Mac.

The GitHub proxy authenticates git and REST requests for the attached
repository. It refuses GraphQL, so `gh pr` and `gh issue` fail; use Claude's
GitHub tools or `gh api repos/cadence-me/cadence/...`. It also refuses branch
deletion and tag pushes. Branch protection on `main` limits every other push.

Provider API keys go into the environment's **Network secrets**, never its
environment variables. Anthropic's proxy adds a network secret to requests for
the secret's hosts after they leave the VM, so the key never enters the
session. Every command in the session can read an environment variable.

| Provider | Network secret host | Header | Cloud use |
| --- | --- | --- | --- |
| Supabase Management API | `api.supabase.com` | `Authorization: Bearer` | Read-only diagnostics and migration inventory (see `docs/SUPABASE_WORKFLOW.md`) |
| Vercel | `api.vercel.com` | `Authorization: Bearer` | Deployments and logs; the Trust refresh at launch |
| Sequenzy | `api.sequenzy.com` | `Authorization: Bearer` | Template inspection; real sends follow `docs/SEQUENZY_WORKFLOW.md` |
| Cloudflare | `api.cloudflare.com` | `Authorization: Bearer` | DNS reads and verification |
| OpenAI | `api.openai.com` | `Authorization: Bearer` | Briefing bench runs, billed as `docs/COSTS.md` describes; advisor avatar image rounds (Ticket 343; `docs/DECISIONS.md`, 2026-11-21) |

The proxy replaces any `Authorization` header a request already carries. A CLI
that refuses to start without a local token therefore works with a
placeholder. For the Supabase CLI, set `SUPABASE_ACCESS_TOKEN` to `sbp_`
followed by 40 zeros.

A secret authorizes nothing new: hosted writes, deploys, restarts and real
sends still need the owner's instruction each time. Supabase, Vercel and
AgentMail connectors enabled on the owner's claude.ai account also work in a
cloud session, because their traffic goes through Anthropic's servers.

Never put these in a cloud environment: `SUPABASE_SERVICE_ROLE_KEY`, app
runtime secrets (VAPID private key, cron and reminder secrets, connector
encryption keys, OAuth client secrets, the integration JWT signing key), and
Apple or Tauri signing material. No cloud workflow needs them.

Verified in a cloud session on 2026-10-29:

- The first hook version hung. The AgentMail CLI postinstall downloaded its
  binary on the direct route but never exited, so `npm ci` ran past the hook's
  900-second timeout. With `NODE_USE_ENV_PROXY=1` the postinstall exits in
  about 1 second.
- The fixed hook, run by hand, took 22 to 29 seconds from an empty
  `node_modules`. It installed Node 24.22.2 and the AgentMail CLI binary
  without the `--ignore-scripts` fallback. A repeat run with no changes took
  0.1 seconds.
- The hook fired automatically when the session resumed, and its
  `CLAUDE_ENV_FILE` lines applied: Node 24 and `NODE_USE_ENV_PROXY` were set
  in later commands.
- The `--ignore-scripts` fallback installed all packages in 20 seconds.
- The `npm ci` time limit works. In a test copy with the postinstall forced to
  hang and a 60-second limit, `timeout` stopped the first attempt and npm
  exited within 4 seconds. The fallback then installed everything, and the
  hook reported the timeout. No install process was left running.
- All nine checks passed as npm commands: `agents:check` 5 s,
  `interactions:check` 1 s, `resolvers:check` under 1 s, `lint` 36 s,
  `typecheck` 6 s, `test` 104 s, `build` 70 s, `desktop:build` 3 s and
  `marketing:build` 9 s.
- The clone is shallow.
- `gh api repos/emixd12/cadence` works. `gh pr list` fails with HTTP 403
  because the proxy refuses GraphQL.
- Before the owner added network secrets, the Supabase, Vercel, Cloudflare,
  OpenAI and Sequenzy APIs returned 400, 401 or 403. After, all five returned
  200, both without an `Authorization` header and with a placeholder one. The
  Sequenzy root path returns 200 without authentication, so check Sequenzy on
  `/api/v1/templates`.
- `npm run supabase -- projects list` listed the hosted project with a
  placeholder `SUPABASE_ACCESS_TOKEN`.
- Raw TCP to the Supabase pooler on ports 5432 and 6543 timed out, so
  `npm run supabase -- db push` cannot reach hosted Postgres. `db push` itself
  was not run. Push hosted migrations from the Mac.
- Docker is installed but not running. `service docker start` fails on
  `ulimit`; `dockerd > /tmp/dockerd.log 2>&1 &` starts it.
- `npm run supabase -- start` failed because `public.ecr.aws` answered every
  pull with "Data limit exceeded". With `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io`
  the images pulled and the migrations applied in 86 seconds. Then the edge
  runtime container failed, because the VM refuses to raise its open-file
  limit.
- `SUPABASE_INTERNAL_IMAGE_REGISTRY=docker.io npm run supabase -- start -x edge-runtime`
  started the stack in 43 seconds with cached images. `db reset` took
  31 seconds, `npm run smoke:rls:local` passed in 3 seconds, and
  `stop --no-backup` took 12 seconds.

Not yet verified in a cloud session:

- the hook firing at a fresh session start, as opposed to a resume. The first
  cloud session after this hook reaches `main` confirms it.

### Branches and worktrees

The rule is in `AGENTS.md`, "Git". The decision is in
`docs/DECISIONS.md`, 2026-11-10, "Agents branch from fresh origin/main". Every
piece works the same for any agent and for the owner. Agent-specific files only
call the shared command.

| Piece | File | Runs for |
| --- | --- | --- |
| Branch guard | `.githooks/reference-transaction` | Any Git client, once `core.hooksPath` is `.githooks` |
| Pre-push checks | `.githooks/pre-push` | Any Git client, once `core.hooksPath` is `.githooks` |
| Freshness and pruning | `scripts/git-freshness.mjs` (`npm run git:fresh`) | Anyone who runs it |
| Claude Code adapter | `.claude/settings.json` SessionStart, and `worktree.baseRef: fresh` | Claude Code sessions |
| Codex adapter | `.codex/hooks.json` SessionStart | Codex sessions, after the owner trusts the hook |

**Branch guard.** Git runs the hook for every ref update. The hook acts only when
a local branch is created. It refuses the new branch when it does not contain
`origin/main` as last fetched. That covers `git switch -c`, `git checkout -b`,
`git branch` and `git worktree add -b`, from any tool. Existing branches,
commits, rebases, deletions, tags and remote-tracking refs pass. Escape hatches,
which the refusal message also names:

- `CADENCE_ALLOW_STALE_BRANCH=1 git ...` for one command, such as stacking on or
  reviewing an older branch, or renaming one;
- `git config cadence.branchGuard warn`, which prints the message but allows the
  branch;
- `git config cadence.branchGuard off`.

`core.hooksPath` lives in the repository's shared config, so one setting covers
the main checkout and every worktree on the machine. The value must be the
relative `.githooks`: Git then runs each worktree's own copy of the hooks. An
absolute path makes every worktree run one checkout's copy. A worktree whose
branch predates a hook has no copy of it until it is rebased.

**Pre-push checks.** Git runs `.githooks/pre-push` before every push. It runs,
in order:

- `npm run agents:check` (which runs the interaction check), `map:check`,
  `resolvers:check`, `migrations:check` and `changes:check` (on committed work);
- a fixed list of tests that read source, docs or registries through `fs`,
  which `vitest related` cannot find: `tests/scheduled-for-drift.test.ts`,
  `tests/developer-docs.test.ts`, `tests/acceptance-watch.test.mjs`,
  `tests/integration-contract.test.ts`, `tests/desktop-parity.test.ts`,
  and four `tests/governance-*.test.ts` files (`governance-service-role-boundary`
  also checks public environment variable names; the list is `GOVERNANCE_TESTS`
  in the hook);
- `npx vitest related --run` for the `.ts`, `.tsx` and `.mjs` files changed
  between `git merge-base HEAD origin/main` and `HEAD`. It excludes
  `.local/**`, `.claude/**` and `tests/acceptance-web-client/**`, as
  `vitest.config.ts` does.

It prints one line per step. When a step fails, it prints that step's output,
runs the remaining steps and blocks the push. It uses Node 24 from
`/opt/homebrew/opt/node@24/bin` when the shell's `node` is another major
version. It lets the push through, with a one-line note, when the push only
deletes branches, `origin/main` is missing, `git merge-base` fails,
`node_modules` is missing, or the session is a Claude Code cloud session
(`CLAUDE_CODE_REMOTE=true`). Skip it for one push with
`CADENCE_SKIP_PRE_PUSH=1 git push ...`, and say why in the PR.

Measured on the owner's Mac on November 25, 2026: 7 seconds when the branch
changes only docs, and 30 to 45 seconds when it changes one widely used
component (`components/feedback/Notice.tsx`, 48 related test files). With a
load average above 100 from parallel agents, one run took 97 seconds and a DOM
test hit its 5-second timeout, which blocked the push. The hook
checks the working tree, so uncommitted changes count. It does not replace
`npm run test`, `lint`, `typecheck` or `build`.

**`npm run git:fresh`.** It exits 0 on every error and prints nothing when
everything is current. In about one second, it:

- sets `core.hooksPath` to `.githooks` when it is unset. When the value is an
  absolute path to the `.githooks` directory of this repository's main checkout
  or one of its worktrees, it rewrites the value to `.githooks` and says so.
  When another value is set, it reports that and changes nothing;
- runs `git fetch origin --prune` with a 15-second limit;
- fast-forwards local `main` to `origin/main`. Where `main` is checked out, it
  runs `git merge --ff-only`, which refuses when uncommitted changes overlap.
  Elsewhere, it moves the ref. It never moves `main` if `main` has commits that
  are not on `origin/main`;
- deletes a local branch only when it is merged into `origin/main`, its remote
  branch is gone and no worktree has it checked out;
- reports, without changing anything: how far the current branch is behind
  `origin/main`; clean worktrees whose branch is already merged; worktrees with
  uncommitted changes and no commit for 14 days; unmerged branches with no
  commit for 14 days; and folders in `.claude/worktrees` that Git does not track;
- prompts for a `STATUS.md` archive when `STATUS.md` on `origin/main` is above
  34,000 bytes (see "Status updates").

It skips Claude Code cloud sessions (`CLAUDE_CODE_REMOTE=true`), which start
from a fresh clone.

GitHub deletes the head branch after a PR merges (repository setting, turned on
November 10, 2026).

Branch protection on `main` also blocks a merge while the PR has an open code-scanning
alert or an unresolved review thread, even when `verify` passes. Fix the alert
and resolve the threads before merging (seen on PR #210, November 11, 2026).

Tests: `tests/git-freshness.test.ts` (including hooks and STATUS archive checks)
and `tests/pre-push-hook.test.ts` run the real hooks and command against
throwaway repositories. The pre-push tests put stub `npm`, `npx` and `node`
commands on `PATH`.

### Codex local timing QA action

The project-local Codex environment includes **Run Local Timing App**. Stop any
other app process on port 3000 before starting it from the Codex action menu.
The action starts or reuses local Supabase, applies pending local migrations
without resetting local data, loads the local runtime keys into the app process,
and starts Next.js with the temporary local test-login route enabled. It overrides
hosted values from `.env.local` only for that app process.
The action delegates the full sequence to `scripts/run-local-timing-app.mjs` so
interactive CLI commands cannot consume the remaining terminal input.

On `/login`, choose **Continue as temporary test user**, create a Behavior
scheduled for today, and open its Timeline Occurrence to test **Track Time**,
**Stop**, and **Reset tracked time**. Local Supabase still requires Docker or a
compatible container runtime.

For many-independent-user RLS smoke QA, point the Supabase environment variables
at the intended local or hosted project and run:

```bash
npm run smoke:rls
```

The command uses service-role credentials only to create and clean up temporary
auth users. Data access checks run through ordinary signed-in publishable-key
clients.

## Installed and live acceptance

Agents run installed desktop and live checks themselves. Step one of every run is the
test-access preflight for its suites: `npm run qa:preflight -- --suite <suite>` (suites
in `.agentic/test-access.json`; `docs/qa/agent-secrets.md`). It renews what agents may
renew. Exit 10 prints one numbered owner list: send it as one message, end the turn and
rerun the preflight after the owner answers. Then use the first step in this order that
can answer the question:

1. Read state without the UI: read-only SQLite on the installed database, the app's
   APIs as the signed-in user, and logs.
2. Use the web app in the in-app browser. Desktop Settings and Behaviors use the
   same components and the same hosted server.
3. Drive the Mac app window with Computer Use or the apple-automation skill.
4. Ask the owner only for steps that stay the owner's: sign-ins and credentials, consent or permission prompts, provider revocation, settings
   that change synced data or send data to a provider, and creating macOS users.
   Sign-in, credential, consent and permission asks come only from the preflight's list.
   Agents may quit Cadence for Mac with a normal quit event (`docs/DECISIONS.md`,
   2026-11-21).

For test accounts A and B, sign-ins, consent, provider-sending settings, test Calendar
fixtures and permission grants in the Cadence QA Chrome profile are agent steps, using
the "Cadence Agents" vault and `scripts/acceptance/google-signin.mjs`. Agents also
re-enroll the kept Cadence sessions, connect A's Outlook, iCloud and Hevy test identities,
and sign Cadence for Mac in as A on test devices. The owner still sets each paid test's
spend cap and creates the vault items (`docs/DECISIONS.md`, 2026-11-06, "Agents act as the
test accounts, end to end", and 2026-11-07, "Agents also renew sessions, connectors and
test-device sign-in").

Send owner asks as one numbered list. If a tool is missing, name it and ask the
owner to enable it instead of handing its work to the owner. Test devices other
than the owner's Mac are driven over Tailscale SSH with `scripts/test-device.mjs`
(`docs/TEST_DEVICES.md`). Desktop suites: `desktop-owner-mac`, `desktop-test-mac` and
`desktop-release`. Procedure: the project skill `.claude/skills/desktop-acceptance` and
`docs/DESKTOP_RELEASE.md`, "Agent-run installed acceptance".

MCP and AI-client acceptance follows the same rule, with suites `mcp-local`,
`mcp-protocol`, `mcp-clients` and `mcp-web`. Agents run every tier from the
command line: the protocol suite, headless clients, and ChatGPT web and Claude web
in the dedicated QA Chrome profile. They check each step against Cadence's own
records with `npm run mcp:watch`, and resume from the run ledger in
`.intent/acceptance/<run-id>/`. Agents sign in as test accounts A and B from kept
sessions, re-enroll those sessions when they end, click consent for them and read
agent-scoped keys through `npm run agent:secret`. The owner keeps the owner's own
sign-ins, creating keys, vaults and service accounts, owner-secret approvals and
release decisions. Run the testing agent as a
top-level agent so it can ask the owner directly, one numbered list per batch, and
never ask the owner to report outputs. Procedure: the project skill
`.claude/skills/mcp-acceptance` and `docs/qa/mcp-server.md`, "Automated acceptance".

## Local Locust protocol smoke

Ticket 063's Locust harness is local-only. It refuses non-loopback Cadence and
Supabase URLs, even when `.env.local` contains valid hosted credentials. Docker
and the project-local Supabase stack must already be running.

Install the pinned Python environment and run its governance tests:

```bash
npm run load:install
npm run load:manifest:check
npm run load:python:test
```

Start the supervised one-user Locust web UI:

```bash
npm run load:web
```

Run the bounded one-user authenticated protocol proof:

```bash
npm run load:protocol:smoke
```

Both modes use `scripts/load-test-protocol-smoke.mjs` to create exactly one
run-scoped `cadence-load-...@example.invalid` account, seed only synthetic
owned data, inject the local Supabase configuration, start the local app, and
remove the exact account and session file on exit. Locust receives ordinary
auth cookies, never the service-role key. Do not invoke Locust directly for an
acceptance run because that bypasses target preflight, persistence checks, and
verified cleanup.

Session material and generated CSV/HTML output live under ignored
`load-tests/.runs/`; the session file and directory are owner-only. Never copy
cookies, passwords, tokens, keys, Auth user IDs, product row IDs, emails,
fixture text, notes, response bodies, or provider payloads into reports. Only
sanitized aggregate summaries and the synthetic run ID may be committed. A
cleanup failure is a failed run and blocks later load tickets.

The exact architecture, assertion contract, and Ticket 064–066 provider gates
are in `docs/LOAD_TESTING_PLAN.md`.

## Local many-account read-load lifecycle

Ticket 064 extends the one-account protocol proof into a disposable
many-account read baseline. It is still local-only: target classification must
be exactly `local`, and both the Cadence and Supabase endpoints must be
loopback. Never use a hosted application, hosted Supabase project, Vercel
deployment, or production data as a fallback.

Use `docs/LOAD_TESTING_RUNBOOK.md` for the exact setup, preflight, run, abort,
integrity, cleanup, and recovery sequence. Use one of the canonical supervised
commands:

```bash
npm run load:read:smoke
npm run load:read:baseline
npm run load:read:ramp
npm run load:read:full
```

Each command is an independent run with its own identities, artifacts, and
exact cleanup. `load:read:smoke` runs the three-minute read smoke and two-minute
warm calibration. `load:read:baseline` adds the 5-user and 10-user 10-minute
baselines. `load:read:ramp` also runs the four-minute 10/25/50/100-user
plateaus and five-minute recovery. `load:read:full` adds the separately tagged
five-user, five-minute Heavy schedule stage and is the complete Ticket 064
sequence. Do not substitute a raw Locust invocation that bypasses the
supervisor.

The reusable local lifecycle is:

1. Pass Ticket 063's manifest, Python, and authenticated protocol checks.
2. Validate local endpoints, declared run ID, ignored owner-only artifact
   paths, profile, durations, user ceiling, and abort ceilings before creating
   an account.
3. Provision exact run-scoped `cadence-load-...@example.invalid` identities and
   seed the requested Empty, Typical daily, Review-heavy, Export-heavy, or
   explicitly tagged Heavy schedule cohorts.
4. Sign in and prepare sessions before statistics. Assign one unique ordinary
   session and cookie jar to every active virtual user, including while it
   selects a public-document task; fail if the pool is exhausted.
5. Run pre-load integrity, the 1-user three-minute smoke, 1-user two-minute
   warm calibration, 5- and 10-user 10-minute baselines, four-minute
   10/25/50/100-user plateaus, and the five-minute return-to-10-user recovery
   stage.
6. Apply the nominal latency, failure, ownership, provider-isolation, and
   resource gates before advancing at every plateau.
7. Run post-load integrity and the local two-user RLS smoke against the local
   target.
8. Remove every exact run-created Auth user, owned product row, private session
   artifact, and sensitive report copy. Verify zero residuals. Retain only
   inspected aggregate JSON/CSV/HTML evidence.

The service-role key is restricted to server-side exact setup and cleanup,
including their pre/post aggregate boundary checks. It must not reach a Locust
worker. Every timed protected request uses an ordinary signed-in session and
product RLS. Account creation, password sign-in, and cookie generation are
outside normal route statistics.

Default read profiles do not mutate product data, enable email delivery, create
push subscriptions, invoke reminder/occurrence process routes, contact
providers, or submit import, restore, account-deletion, or other destructive
actions. Heavy schedule data is excluded from the default mix and runs only in
an explicitly tagged capacity profile. A full default 100-user fixture may
hold five additional inactive Heavy schedule identities for that separate
stage; they are not part of the default 100-user ramp.

Stop immediately for a non-local target, identity sharing or exhaustion,
service-role exposure, cross-account data, an unexpected `5xx`, provider or
process traffic, a mutation attempt, a breached declared ceiling, failed
integrity, or loss of guaranteed cleanup. Abort still requires safe post-run
inspection and exact cleanup. Cleanup refuses empty, malformed, wildcard, or
broad run selectors and is safe to retry for the same exact run ID.

The supervisor builds and runs Next.js in local production mode and records the
mode, hardware, runtime, Supabase mode, cohort mix, warm/cold state, RPS,
p50/p75/p95/p99, failure ratio, response bytes, integrity results, and cleanup
outcome. Local persistent-Node results do not represent Vercel's instance
lifecycle, autoscaling, cold starts, regional network path, or platform limits
and must not be reported as hosted or production capacity.

The supervisor obtains local Supabase connection values from
`npm run supabase -- status -o env` without trusting `.env.local`, builds the
production app, writes aggregate evidence under
`load-tests/.runs/<run-id>/`, and runs post-load integrity, the same ownership
proof exposed by `npm run smoke:rls`, artifact inspection, and exact cleanup
automatically. A database reset is not required for Ticket 064 and must not be
used as fixture cleanup.

## Local mutation, contention, and operator load lifecycle

Ticket 065 remains local-only and uses the same supervised exact-account
lifecycle. Install and verify the pinned harness first, then select one
independent command:

```bash
npm run load:mutation:smoke
npm run load:mutation:baseline
npm run load:mutation:ramp
npm run load:mutation:spike
npm run load:mutation:soak
npm run load:mutation:breakpoint
npm run load:mutation:timezone
npm run load:mutation:contention
npm run load:mutation:operator
npm run load:mutation:full
```

The default mixed task-selection declaration is 65% protected/export GET-read
tasks and 35% rendered Server Action mutation tasks; reports record the
achieved HTTP ratio after preparation and verification reads. The
representative calibration and mixed stages use the declared 2–5-second think
time, which must appear in both declaration and summary evidence. `timezone`
is a separately tagged, low-frequency changed-timezone profile; `contention`
coordinates two ordinary sessions on the same synthetic occurrence; and
`operator` is the only profile that overlaps protected occurrence/reminder
processing. The supervisor keeps the process secret outside Locust and directs
synthetic email sends only to its loopback fake Sequenzy server. It creates no
active push subscription and must never contact real Sequenzy, Web Push,
OAuth, or another provider.

The Daily tracker owns a dedicated past Needs decision fixture. It completes
that row and clears it back to Unresolved through the selected behavior/day
review's bounded 90-day server-rendered occurrence actions. Separate Timeline
reads and integrity checks retain the Needs decision derivation evidence. The
associated due/past evidence must reconcile seven nonnegative integer fields:
`tracked_occurrences > 0`,
`tracked_deliveries === tracked_occurrences`,
`exercised_occurrences <= tracked_occurrences`,
`clear_events >= exercised_occurrences`,
`unresolved_occurrences === tracked_occurrences`,
`cancelled_deliveries === exercised_occurrences`, and
`reactivated_deliveries === 0`. `exercised_occurrences` counts unique tracked
rows while `clear_events` counts every Clear, so repeated clears may make the
event count larger; both counts must be zero or nonzero together. Suites that
complete `smoke-1` or `mixed-calibration-1` require positive final exercise.
Standalone changed-timezone and contention suites require zero exercise,
Clear, and cancellation counts because they do not execute this path.
Definition-history integrity allows at most five seconds of absolute positive
or negative clock skew and requires nondecreasing revision timestamps.

Before changed-timezone traffic, the supervisor privately fingerprints every
then-past or then-resolved occurrence, including rows resolved by earlier
stages, and requires exact aggregate reconciliation afterward. Before any
protected operator mutation and before every operator request, the local Auth,
profile, sync-owner, and reminder-owner sets must be isolated to the exact run.
The operator plan reserves one non-Locust identity and must causally prove its
private stale state became a newer fresh horizon after occurrence sync.
Retained evidence contains counts only.

Zero **real-provider** sends are permitted. The operator profile intentionally
sends bounded synthetic deliveries to the loopback fake provider; those fake
sends are expected and must reconcile. Non-operator suites require zero
fake-provider requests.

Capacity-oriented mutation sequences establish their latency reference with
one three-minute `mixed_calibration` user. That composite user exposes the
same 100-point task-selection weights as the ordinary Daily tracker, Behavior
maintainer, reflective reviewer, and exporter roles, but it is still one
synthetic identity and a small request sample. Its aggregate p95 is therefore
only a coarse, provisional task-mix reference. The two-times p95 rule is a
local stop/go gate for the same supervised run; it is not a regression
threshold, service-level objective, hosted-capacity estimate, or substitute
for the full cohort and stable-name coverage gates.

Interpret ramp, spike, and breakpoint outcomes without weakening safety:

- A ramp stage that breaches only the exact calibrated-p95 gate is recorded
  with `plateau_passed: false` and
  `recorded_ramp_latency_breach: true`. It forces an integrity checkpoint but
  does not skip a later ramp: all 10/25/50/100-user plateaus execute.
- An unexpected request-failure ratio or any semantic, safety, `5xx`,
  exception, resource, runtime, duration/user, or ceiling failure is fatal.
  It is never converted into a recorded ramp latency breach.
- Breakpoint remains bounded: its first nominal performance failure may be
  retained as a non-passing terminal boundary and skip later breakpoint
  plateaus after the required integrity checkpoint.
- A p95-only breach during `spike-hold-100` may be recorded as expected stress.
  The spike baseline, spike recovery, unexpected failures, `5xx` responses,
  exceptions, resource or ceiling breaches, and every semantic or safety
  failure remain fatal. Require both the primary `spike-recovery-10` gate and
  the distinct `spike-recovery-comparison` gate; the latter records the
  mandatory latency and failure-ratio return to within 10% of the baseline.
- Before the supervisor continues from a ramp latency breach, expected
  breakpoint terminal, or expected stress result, it must run an immediate
  mutation-integrity checkpoint.
  Any violation aborts the suite. Later independent groups do not convert the
  terminal stage into a passing plateau.
- `soak-25` requires all four same-run ramp plateaus and a passing ramp-25.
  It must be strictly below the lowest integrity-clean recorded ramp latency
  boundary; when no ramp boundary was observed, a passing plateau strictly
  above 25 users supplies the boundary. The standalone soak command includes
  calibration, all four ramps, and the 60-minute soak. Final reconciliation
  also checks the later breakpoint boundary.

The soak's app-memory gate uses retained monotonic five-second observations,
not a cold first sample and one hot terminal sample. It compares the median of
the warmed `[5 minutes, 10 minutes)` window with the median of the final five
minutes. Each window requires at least 50 valid app-RSS samples, boundary
coverage within 15 seconds, and no gap over 15 seconds. The terminal median may
grow by no more than the larger of 128 MiB or 25% of the warmed median.
Invalid or incomplete raw evidence fails closed, the instantaneous 4 GiB
process ceilings remain unchanged, and the exact-run checker independently
recomputes the window result. This is a bounded-growth assertion for the
declared workload, not a general memory-leak diagnosis.

Never combine a calibration, plateau, integrity checkpoint, or cleanup result
from different run IDs. Report capacity as the highest executed
`plateau_passed` user count and its achieved requests per second, together with
the first terminal boundary when one exists. If no complete run passes all
selected profiles, final integrity, local RLS smoke, fake-provider
reconciliation, artifact inspection, and exact cleanup, report no Ticket 065
capacity result.

After an authoritative ramp or full run finishes, audit the exact retained
evidence independently:

```bash
npm run load:mutation:evidence:check -- --run-id '<exact-run-id>'
```

This checker recomputes the canonical suite/stage contract, exact report
schemas, artifact inventory and digests, raw CSV/HTML/semantic totals, history
and RPS evidence, resources, integrity and due/past gates, provider/RLS
outcomes, sanitization, and exact cleanup. Both the supervised lifecycle and
the exact-run checker must pass; never edit or merge run directories to obtain
acceptance.

Use `npm run load:mutation:full` only when roughly three hours of uninterrupted
local machine time is available. Every mutation command builds the local
production app, creates a new exact run, runs integrity and RLS gates, stops
its local fake provider, and cleans up in `finally`. The first `SIGINT`,
`SIGTERM`, or `SIGHUP` is cooperative: it stops new stages and active Locust
traffic while allowing integrity, RLS, provider shutdown, artifact inspection,
exact cleanup, and `completion.json` to finish. A missing completion marker
means the lifecycle is incomplete and requires manual exact-run recovery. Do
not invoke raw Locust, run profiles in parallel, substitute a hosted target,
or tune ceilings during an evidence run.

Generic HTTP connection resets or refusals against the local app count as
ordinary request failures; they do not satisfy the repeated database-refusal
gate without explicit database context or an unambiguous database-capacity
message. A runtime-guard abort retains exactly one sanitized initiating reason
in the existing Locust exceptions CSV and then shuts down once. Any exception
row remains a failed stage.

Run the full sequence on an otherwise quiet machine. Host load is part of the
measured system, and a broad latency increase across unrelated request names
can indicate shared-host contention, but aggregate host load does not prove
which process caused it. Treat such a failed run as exploratory: preserve its
sanitized evidence, finish exact cleanup, stop unrelated builds or local load,
and retry from a new exact run with unchanged source, profiles, and gates.
Never raise a ceiling or reuse the earlier calibration to make a retry pass.
If the boundary repeats under controlled quiet conditions, treat it as product
or local-stack evidence rather than dismissing it as contamination.

## Ticket 066 hosted preflight

Ticket 066 hosted traffic is blocked. The repository has no dedicated Cadence
Vercel staging project or separate Supabase staging project. Vercel Enterprise
status and approval are not documented. The owner has not supplied the exact
hostname, authorization reference, approved traffic window and source IPs,
cost ceiling, or monitoring retention.

The static command below validates one owner-approved stage only:

```bash
chmod 600 load-tests/.hosted/ticket-066-stage.json
npm run load:hosted:preflight -- --manifest load-tests/.hosted/ticket-066-stage.json
```

The manifest must be a regular non-symlink file with owner-only permissions.
A repository-local manifest must live under ignored `load-tests/.hosted/`.
The validator rejects production target reuse, non-Enterprise Vercel plans,
missing approval, unsafe data/provider posture, expired windows, unmonitored
runs, broad or invalid sources, automatic stage advance, dirty or mismatched
commits, and missing hosted safety checks. Its output omits hostnames, project
refs, source IPs, and approval references.

The command performs no network request and starts no Locust worker. Do not
create a hosted target, deploy migrations, contact provider support, or run
hosted traffic without the owner's separate authorization. Follow the hosted
section in `docs/LOAD_TESTING_RUNBOOK.md` after every blocker is resolved.

For an interrupted run whose automatic cleanup failed—or whose
`completion.json` is missing—preserve the private exact run metadata and use
mutation mode for inspection and exact cleanup:

```bash
npm run load:integrity -- --run-id "$CADENCE_LOAD_RUN_ID" --mutation
npm run load:cleanup -- --run-id "$CADENCE_LOAD_RUN_ID" --mutation --dry-run
npm run load:cleanup -- --run-id "$CADENCE_LOAD_RUN_ID" --confirm-run-id "$CADENCE_LOAD_RUN_ID" --mutation
```

Never broaden the selector beyond the exact run ID or use a database reset as
recovery. The complete profile durations, fake-provider lifecycle, abort
gates, report inventory, and interrupted-run procedure are in
`docs/LOAD_TESTING_RUNBOOK.md`. Local mutation results describe only the
recorded machine, persistent-Node build, local Supabase Docker stack, synthetic
fixtures, and fake provider; they are not hosted or production capacity.

## Ticket 067 launch cost and surge operations

Ticket 067 local guardrails are implemented. Provider controls and the human
drill remain blocked until the owner approves exact budgets, contacts,
availability tradeoffs, and provider targets. Repository work does not
authorize provider-setting changes, production firewall publication, project
pauses, plan changes, purchases, limit increases, or real incident actions.

### Private cost policy and preflight

Keep the owner policy under the ignored `.launch-safety/` directory. Use a
regular, non-symlink JSON file with owner-only permissions. Do not store account
identifiers, invoice data, payment data, recipient addresses, project refs,
credentials, raw provider exports, or alert payloads in the policy.

The policy schema requires:

- normal monthly budget plus warning, urgent, emergency, and maximum unplanned
  USD thresholds in strictly increasing order;
- maximum accepted hard-stop outage and enabled-or-declined hard-stop posture;
- billing owner, incident owner, alert acknowledgement, emergency control,
  pause, limit-change, and resume roles;
- tested primary and backup notification roles and channel kinds;
- one sanitized plan and cost inventory for Vercel app, Vercel marketing,
  Supabase, Sequenzy, domain, and monitoring;
- fixed or metered dimensions, quotas, overage path, baseline, control coverage,
  and coverage gap for every provider;
- verified Vercel notifications, hard-limit posture, log-only firewall evidence,
  and OAuth/Cron tests;
- verified Supabase Spend Cap posture plus covered and uncovered item records;
- a verified Sequenzy account limit, alert, or manual review control;
- request, error, latency, function, database, Auth, egress, reminder backlog,
  and provider-send monitoring signals;
- separate anonymous, OAuth, authenticated-read, export, push-write, Server
  Action, reminder-process, and occurrence-sync controls;
- Levels 0 through 3 with entry, exit, owner, response time, evidence,
  prohibited actions, rollback, and escalation;
- explicit acknowledgement that alerts can lag, usage can already be incurred,
  provider controls can fail, and some billing categories remain uncovered.

Run the fail-closed static check:

```bash
mkdir -p .launch-safety
chmod 600 .launch-safety/ticket-067-policy.json
npm run launch:cost:preflight -- --manifest .launch-safety/ticket-067-policy.json
```

The command reads no payment data and makes no network request. It prints only
provider, monitoring, traffic-control counts, and the hard-stop posture. It
rejects stale reviews, missing owners, unordered thresholds, untested contacts,
missing costs, missing rollback, unacknowledged gaps, unsafe files, and private
recipient or credential fields.

### Runtime controls

The following server-only variables default to empty and preserve normal
product behavior:

| Variable                                    | Stops                                                    | Preserves                                                          |
| ------------------------------------------- | -------------------------------------------------------- | ------------------------------------------------------------------ |
| `CADENCE_DISABLE_EMAIL_SENDS=1`             | Sequenzy sends before due email rows are read or claimed | Browser push, pending email rows, Timeline, status, Notes, exports |
| `CADENCE_DISABLE_BROWSER_PUSH_SENDS=1`      | Web Push sends before due push rows are read or claimed  | Email, pending push rows, core tracking                            |
| `CADENCE_DISABLE_REMINDER_BATCHES=1`        | The protected reminder batch before any channel work     | Pending rows and all ordinary app access                           |
| `CADENCE_DISABLE_OCCURRENCE_SYNC_BATCHES=1` | The protected background occurrence batch before writes  | On-demand owner-scoped freshness and ordinary decisions            |
| `CADENCE_DISABLE_EXPORT_DOWNLOADS=1`        | Structured export downloads before export reads          | Export page review, Timeline, status, Notes, account access        |
| `CADENCE_DISABLE_LEAVE_REMINDER_BATCHES=1`  | The leave reminder job (Ticket 277) before any account is read | Pending leave reminder rows, Behavior reminders, all app access |

Set `CADENCE_LAUNCH_BREAKER_REASON_CODE` to one of `abuse`,
`application_regression`, `cost_surge`, `operator_drill`, or
`provider_incident`. Unknown text becomes `unspecified` and never enters logs.
Monitoring records only breaker, open state, reason, and aggregate blocked
invocation count.

Production environment changes and the deployment needed to apply them require
exact owner authorization. Capture the prior values and deployment first.
Enable only the proven cost source. Verify the new deployment, the expected
`503` plus `Retry-After` route response where applicable, privacy-safe breaker
event, unaffected core tracking, and unchanged queue counts. Roll back by
restoring the prior variables, deploying, and repeating those checks.

Structured exports also use an atomic Supabase-backed limit of six downloads
per account per 60 seconds across formats and application instances. The limit
returns stable `429` and `Retry-After` guidance before export reads. It does not
use IP address, block shared networks, or affect the Export page.

After a clean local migration reset, verify the database-owned decision and
direct-write boundary with:

```bash
npm run smoke:launch-rate-limit:local
```

The command uses only local Supabase. It permits six calls, rejects the seventh,
proves authenticated clients cannot overwrite the counter, and rolls back the
test account and counter.

### Monitoring lens

Use sanitized aggregates only:

- Vercel requests, statuses, latency, function invocations, duration, memory,
  CPU, transfer, builds, monitoring usage, and firewall actions;
- Supabase compute, disk, egress, Auth MAU, logs, database health, connections,
  project count, backups, and add-ons;
- Cadence `5xx`, `429`, breaker events, export-limit events, occurrence-sync
  results, reminder checked/claimed/sent/failed/cancelled counts, and queue age;
- Sequenzy plan allowance, current-cycle aggregate sends, provider failures,
  and account throttle or alert state;
- domain renewal and monitoring or alerting fixed costs.

Do not capture behavior titles, descriptions, Notes, account emails, user IDs,
push endpoints, request bodies, bundle contents, provider payloads, secrets, or
raw recipient data.

### Four-level response protocol

Level 0 — normal:

- Enter below the private warning threshold with stable usage and latency.
- Review usage and notification delivery daily during launch, then weekly.
- Test primary and backup alert delivery monthly without generating billable
  stress traffic.
- Exit when any warning threshold or anomaly is sustained.
- Owner: the private billing and incident owner roles.

Level 1 — warning:

- Enter at the private warning USD threshold or a sustained unexpected usage,
  error, latency, queue, Auth, egress, or send increase.
- Acknowledge within 30 minutes. Identify source, route, method, provider,
  deployment, and expected launch traffic.
- Increase observation. Do not change limits or availability without evidence.
- Exit after two stable observation windows below the entry signal.
- Escalate to Level 2 at the urgent threshold or proven cost amplification.

Level 2 — urgent:

- Enter at the private urgent USD threshold, proven abusive traffic, export
  amplification, reminder backlog, provider-send surge, or application
  regression that accelerates cost.
- Acknowledge within 15 minutes. Enable only the proven scoped breaker or a
  previously reviewed traffic control.
- Preserve Timeline decisions, Auth, RLS, audit history, and pending queues when
  safe.
- Exit after cost acceleration stops and two observation windows stabilize.
- Escalate at the emergency threshold, control failure, integrity concern, or
  unacceptable queue growth.

Level 3 — emergency:

- Enter at the private emergency threshold, maximum unplanned exposure risk,
  active attack beyond scoped controls, provider restriction, or integrity
  threat.
- Acknowledge within five minutes. The authorized owner decides on Attack
  Challenge Mode, provider support, or the approved spend hard stop.
- A Vercel hard stop can pause every production project on the team. A Supabase
  restriction can affect organization services. Confirm blast radius first.
- Publish user communication when availability changes.
- Exit only through the safe-resumption gate below.

Every level prohibits automatic plan upgrades, add-on purchases, compute
resizes, budget increases, unreviewed firewall publication, production data
inspection, broad IP blocking, secret disclosure, and silent mutation loss.

### Safe resumption

One named owner records the go decision only after:

1. cost stops accelerating;
2. traffic, error rate, latency, function, database, Auth, and egress signals
   stabilize;
3. pending, claimed, failed, and cancelled reminder queues are understood;
4. `npm run smoke:rls`, migration congruence, integrity checks, and one ordinary
   authenticated flow pass against the intended target;
5. OAuth callback, Vercel Cron, ordinary status and Note changes, exports below
   the limit, accessibility, and shared-network cases remain usable;
6. rollback steps and the next observation window are assigned.

Resume one scoped subsystem at a time. Start with one bounded request or batch.
Do not unpause unrelated Vercel projects automatically. Increasing a Vercel
spend amount does not resume paused projects.

### Drill

Run the zero-network technical tabletop at any time:

```bash
npm run launch:surge:drill -- --synthetic
```

It simulates a legitimate spike, anonymous abuse, export amplification,
reminder backlog, provider-send surge, hard-stop decision, and false-positive
throttle. Synthetic success proves only state-machine coverage. It does not
prove current provider settings, human alert delivery, owner response, or
production capacity.

After the private policy passes, run the same drill against that policy:

```bash
npm run launch:surge:drill -- --manifest .launch-safety/ticket-067-policy.json
```

Complete a non-production human tabletop with the billing owner and backup.
Record only sanitized outcomes under `docs/qa/launch-safety/`. Do not generate
billable load to test alerts or hard stops.

## Clean-session onboarding QA

Use the dev/test-only login route when a clean browser session needs to exercise
first-run onboarding but Google account access would block the test.

Enable it locally:

```bash
CADENCE_ENABLE_TEST_LOGIN=1
```

If the local app points at a hosted Supabase project, also set:

```bash
CADENCE_ALLOW_HOSTED_TEST_LOGIN=1
```

Safety gates:

- `/auth/test-login` is blocked unless `CADENCE_ENABLE_TEST_LOGIN=1`.
- The route is blocked when `NODE_ENV=production` or `VERCEL_ENV=production`.
- The route only accepts localhost request hosts.
- Hosted Supabase projects require `CADENCE_ALLOW_HOSTED_TEST_LOGIN=1`.
- The service-role key is used only server-side to create a temporary confirmed
  Supabase Auth user. The route then signs in through the ordinary Supabase
  password flow so app code still uses normal auth cookies and RLS.
- One app process reserves at most 10 successful temporary-user creations.
  Creation and successful failure-cleanup release unused reservations. Restart
  the local app after the quota is reached; the quota is intentionally not a
  distributed production control and does not weaken the environment gates.

Clean up stale temporary test users:

```bash
npm run test-login:cleanup
```

The cleanup command deletes only `cadence-test-*@example.invalid` users older
than `CADENCE_TEST_LOGIN_MAX_AGE_HOURS`, defaulting to 24 hours, and reports
counts without printing emails, ids, or auth responses.

Run cleanup after every clean-session QA run. While test login remains enabled,
also run cleanup at least once per day. Disable test login when QA ends. Cleanup
removes database users; restarting the local app resets the separate per-process
creation quota.

## Auth route protection

Protected-route proxy gating uses Supabase Auth `getClaims()` to validate the
cookie-backed access token and refresh cookies when needed. This follows the
current Supabase SSR guidance for page protection and avoids using
`getSession()` in server code.

The proxy matcher also includes `/api/export/*` so long-running authenticated
download clients receive refreshed Supabase cookies. Export APIs are not
treated as protected app-screen routes: an anonymous or invalid export request
continues to its route handler and returns the documented JSON `401` response
instead of redirecting to Login.

Keep strict `getUser()` lookups where the app needs the full Auth user record
or security-sensitive account actions. Ordinary app-route user id and account
label reads should use verified Supabase Auth claims through the shared current
user helper; RLS-backed database access still runs through the ordinary
authenticated Supabase client.

Authenticated sessions can preview the login screen without ending the session
at `/login?preview=1`. The explicit preview URL works in every environment. The
app shell links to it only outside production, so it does not become a normal
production navigation destination. Requests to `/login` without `preview=1`
keep the standard authenticated redirect behavior.

Sign-in method flags (Ticket 331, D31.6): `CADENCE_SIGN_IN_APPLE` and
`CADENCE_SIGN_IN_EMAIL`. A method shows on Login and starts only when its flag
is exactly `on` and its ticket has shipped (email: Ticket 332; Apple: Ticket
333). Leave a flag unset in Production until Ticket 337 passes for that method.
`CADENCE_SIGN_IN_EMAIL` is `on` in Production since November 13, 2026, 21:35Z
(`docs/qa/2026-11-13-ticket-332-production-acceptance.md`, "Go-live run").
`CADENCE_SIGN_IN_APPLE` and `CADENCE_SIGN_IN_LINKING` (Settings Sign-in methods,
Ticket 334) are `on` since 21:36Z
(`docs/qa/2026-11-13-ticket-333-production-acceptance.md`). Google has no flag.
Read back November 13, 2026, 22:05Z (`docs/qa/2026-11-13-sign-in-final-verification.md`).

Email sign-in (Ticket 332): `/login/email` posts the address to
`/auth/sign-in/email`, which asks Supabase Auth for one email with a link and a
code (no PKCE, so either works in any browser). The code posts to
`/auth/email/verify`. The link opens `/login/confirm`, whose button posts the
token hash to `/auth/confirm`. An HTTP-only cookie, `cadence_email_sign_in`,
holds the address and return path for one hour. `CADENCE_TURNSTILE_SITE_KEY`
adds Cloudflare Turnstile to the request forms; set it only together with
hosted Auth CAPTCHA. The code length is `EMAIL_SIGN_IN_CODE_LENGTH` in
`lib/auth/email-sign-in.ts` and must equal `otp_length` locally and on hosted
Auth (6 on both since November 13, 2026). Local check:
`docs/qa/2026-11-13-ticket-332-email-sign-in.md`.

Production sign-in email (since November 13, 2026):

- **Sender.** Hosted Auth sends through Sequenzy SMTP (`smtp.sequenzy.com`, port
  587, user `api`) as `Cadence <login@cadence-me.com>`, with the key in the Cadence
  Agents vault item `sequenzy-supabase-smtp-key` (Sequenzy company "Identity
  Scaffolding", which holds `cadence-me.com`). Email rate limit: 30 an hour.
- **Sequenzy company settings** (shared with reminder email): default Reply-To
  `Cadence <login@cadence-me.com>` (Sequenzy requires one; the domain has no
  mailbox, so replies do not reach anyone); click tracking off, account-wide and for
  transactional sends, so links are not rewritten; open tracking on; the free-plan
  "Sent with Sequenzy" footer stays.
- **Bot check.** Hosted Auth CAPTCHA is on with Cloudflare Turnstile. The widget is
  `cadence-turnstile-secret-key` (site key `0x4AAAAAAGAC-PYcXe6PWyGo`, Managed),
  hostnames `cadence-me.com` (covers `app.`), `cadence-blush-three.vercel.app`,
  `localhost` and `127.0.0.1`. Its secret is in hosted Auth and in the vault item
  `turnstile-secret-key`; the site key is `CADENCE_TURNSTILE_SITE_KEY` in Vercel
  Production. A test deployment's host must be added to the widget for the check
  to pass there; remove it afterwards.
- **What needs a token** with CAPTCHA on: requesting an email (`/auth/v1/otp`),
  sign-up and password grants. Typed codes, link tokens, refresh, Google and Apple
  starts and the admin API do not. Scripts that request sign-in email against the
  hosted project need a token; the test login and `admin.generateLink` paths do
  not.
- **Per-person limits (Ticket 338).** Auth limits `/otp` and `/verify` to 30 per
  5 minutes per IP address, and Cadence calls them from Vercel, so without forwarding
  everyone shares Vercel's few addresses. With `SUPABASE_SECRET_KEY` (an `sb_secret_`
  key) and `CADENCE_TURNSTILE_SECRET_KEY` set, Cadence runs the Turnstile check itself
  and sends the person's address in `Sb-Forwarded-For`; hosted Auth must have
  `security_sb_forwarded_for_enabled` on. Not set in Production yet. Steps and undo:
  `docs/qa/2026-11-13-ticket-338-email-rate-limit.md`, section D. Local check:
  `node scripts/auth-rate-limit-local.mjs up` and
  `tests/email-sign-in-rate-limit.local-integration.test.ts`.
- **Change record:** `docs/qa/2026-11-13-ticket-332-hosted-auth-changes.md`.

### Sign in with Apple (Ticket 333)

**Live on production web since November 13, 2026, 21:36Z** (`CADENCE_SIGN_IN_APPLE=on`, with
`CADENCE_SIGN_IN_LINKING=on`). Rollback: unset the flag in Vercel Production and redeploy;
Login hides Apple at once and existing Apple accounts keep their sessions.

Continue with Apple starts Supabase Auth's Apple provider through
`/auth/sign-in/apple`. Apple returns to Supabase
(`https://qjodzutjxtmtzczbloxa.supabase.co/auth/v1/callback`), and Supabase returns to
`/auth/callback?next=…&via=apple`. Production needs no allow-list entry, because Supabase
accepts any redirect on the Site URL's host. Any other host needs
`https://<host>/auth/callback**`: the allow list matches the whole URL, query included. Hosted
setup, in order, with before, after and rollback values:
`docs/qa/2026-11-13-ticket-333-apple-hosted-changes.md`. Local check:
`docs/qa/2026-11-13-ticket-333-apple-sign-in.md`.

Values and where they live:

| Value | Where | Notes |
| --- | --- | --- |
| Services ID (the OAuth `client_id`) | Supabase Apple provider `external_apple_client_id`; Vercel `APPLE_SIGN_IN_SERVICES_ID` | Not secret. Must not contain the team ID |
| Client secret (ES256 JWT, at most about 182 days) | Supabase `external_apple_secret`; Vercel `APPLE_SIGN_IN_CLIENT_SECRET` (Production and Preview) | The same value in both places |
| Sign in with Apple key (`.p8`) and its Key ID | Cadence Release vault (owner blockers row 4B) | Keys do not expire. Each read needs the owner's approval |
| Team ID | `HK26VT477G` | |

Account deletion revokes Cadence's authorization at Apple
(`POST https://appleid.apple.com/auth/revoke` with the kept refresh token) after the Auth
user is deleted. A failed revocation never fails the deletion. Monitoring events, none of
which carries a token or address: `apple_sign_in_token_missing` (Auth returned no refresh
token), `apple_sign_in_token_not_kept` (connector key unset), `apple_sign_in_token_store_failed`,
`account_deletion_apple_token_absent`, `account_deletion_apple_token_read_failed` and
`account_deletion_apple_revocation_failed` (with `reason`: `not_configured`,
`unreadable_token`, `provider_refused` or `provider_unavailable`).

**Account deletion API (Ticket 404).** `POST /api/account/delete` lets a signed-in native
client (Cadence for Mac, the future iPhone app) delete the account through the same service
as Settings on the web. Bearer token only, native-origin CORS as on the Calendar routes. Body
(at most 8 KB): `{"confirmation":"DELETE","appleAuthorizationCode"?:"…","appleClientId"?:"…"}`. The token's newest
sign-in (`amr`) must be at most 15 minutes old, as for changing sign-in methods. Order: the
service role confirms the user, the Sequenzy subscriber is deleted by external ID (the account
ID; `DELETE /api/v1/subscribers/external`; 404 counts as done; any other failure stops with the
account unchanged), the Auth user is deleted, then Google Calendar and Apple are revoked, best
effort. For an Apple account with no kept refresh token, a fresh authorization code is
exchanged at Apple after the deletion succeeds and its refresh token revoked at once, so a
failed deletion leaves no new Apple token behind; the code's `sub` must be one of the
account's Apple identities. A code is bound to the client it was issued to: with no
`appleClientId` it is exchanged with the Services ID (the web flow the Mac uses), and a native
app sends its bundle ID, which must equal `APPLE_SIGN_IN_NATIVE_CLIENT_ID` (or the Services
ID); any other value gives `apple: "failed"`. Answers (JSON, `no-store`): `200 {"result":"deleted","apple":
"not_apple"|"revoked"|"no_token"|"failed","emailSubscriber":"deleted"|"not_found"|"not_configured"}`;
`200 {"result":"already_deleted"}` for a genuine, unexpired token whose account is gone (a
retry after a lost reply, or another device; once the token expires the answer is `401
unauthenticated`, and signing in again shows the account is gone); `400 confirmation_required|invalid_request`; `401
unauthenticated`; `403 reauth_required`; `429 rate_limited` (5 failed bearer checks a minute per
address, 5 attempts per 10 minutes per account; in memory per instance); `503
unavailable|deletion_failed` (account unchanged). Kill switch: `CADENCE_DISABLE_ACCOUNT_DELETION_API=1`
(503 after authentication; Settings on the web is unaffected). Monitoring events, none with a
token, code, address or Apple ID: `account_deletion_api_completed` (`result`, `apple`,
`email_subscriber`), `account_deletion_api_failed`, `account_deletion_email_subscriber_failed`
(`status`). Since Ticket 404 Settings on the web also deletes the Sequenzy subscriber first.

**Sign in with Apple server-to-server notifications (Ticket 404).** `POST
/api/auth/apple-notifications` is off (404) unless `APPLE_SIGN_IN_NOTIFICATION_AUDIENCES` lists
the client IDs Apple signs for (the Services ID, later the iPhone bundle ID). Register the URL
in the Apple Developer portal under the primary App ID's Sign in with Apple configuration (an
owner step; not done). Apple posts `{"payload":"<JWT>"}`; Cadence verifies the RS256 signature
against `https://appleid.apple.com/auth/keys` (cached an hour, refetched for an unknown key at
most once a minute), the issuer, the audience, `exp` and an age of at most an hour, before it
reads the event. `consent-revoked` and `account-delete` forget the kept Apple refresh token;
the Apple sign-in method and the account stay (open question in Ticket 404). `email-disabled`
and `email-enabled` record nothing. A notification without a `jti` is refused (400). A
forgetting event goes to `apple_sign_in_receive_notification`, which records a receipt keyed
by a digest of the `jti` and, on the first delivery only, deletes the kept tokens of that
Apple subject on every account, in one transaction. A replay answers the same 200 and acts no
further, so a replayed `consent-revoked` cannot forget a token kept by a later sign-in. A
verified notification is reported as `apple_notification_received` with `event_type` and
`action` (`forgotten`, `replayed` or `ignored`); `forgotten` does not say whether any row
existed. The migration `20261210174800_apple_sign_in_notification_receipts.sql` awaits the
owner's approval to push to the hosted database; until it is pushed a forgetting event fails
at the database and answers 503, and Apple retries. Do not set
`APPLE_SIGN_IN_NOTIFICATION_AUDIENCES` in production before that migration is pushed. Other events: `apple_notification_rejected` (`reason`), `apple_notification_unavailable`
(503, so Apple may send it again). 20 rejected payloads a minute per address answer 429.

**Client-secret rotation (every 5 months).** Apple rejects a client secret after its
`exp`, at most 15,777,000 seconds (about 182 days) after it was made. Rotate 30 days before
that. `STATUS.md` "Open work" holds the dated row with the current secret's expiry. The
first secret was made November 13, 2026: it expires May 12, 2027; rotate by April 12, 2027.

1. Run `npm run qa:preflight -- --suite hosted-migrations` (it checks the Supabase token).
2. Make a run folder under `.intent/acceptance/` and record the owner's `release-secrets`
   approval in it (`node scripts/acceptance/access/record.mjs record --scope run --run-dir
   <run-dir> --id release-secrets --source "owner approved in chat"`). Each read needs a
   fresh approval (D29).
3. Make the secret. The reader takes the `.p8` from the vault item named in
   `apps/desktop/release-credentials.json` (`appleSignIn`) into memory only, checks its Key
   ID, signs the secret and prints one JSON line (`secret`, `issuedAt`, `expiresAt`,
   `keyId`, `clientId`):
   `SECRET_JSON="$(node apps/desktop/scripts/release-credentials.mjs apple-sign-in-secret --run <run-dir> --days 180)"`.
   Call node directly (npm adds lines to stdout) and capture the line in a variable in the
   same shell command that uses it; never print it. The vault ledger
   (`<run-dir>/events.jsonl`) lists each field read, without values. `agent:secret` never
   reads that vault (`docs/qa/agent-secrets.md`, "Cadence Release vault").
   `scripts/apple-client-secret.mjs` still works alone, with the key in
   `APPLE_SIGN_IN_PRIVATE_KEY`, for a key that is not in the vault.
4. `PATCH /v1/projects/qjodzutjxtmtzczbloxa/config/auth` with `external_apple_secret`
   (Management API, through `agent:secret` as in the Ticket 332 change list). Read it back
   twice: a change can take a few seconds to show.
5. Set `APPLE_SIGN_IN_CLIENT_SECRET` in Vercel Production and Preview to the same value,
   then redeploy Production.
6. Sign in with the test Apple Account on a Preview with `CADENCE_SIGN_IN_APPLE=on`
   (Ticket 337 row), and check that no `auth_callback_provider_error` event follows.
7. Update the dated row in `STATUS.md` with the new expiry and the next rotate-by date
   (expiry minus 30 days).

**Missed rotation: what happens and how to recover.** After the secret expires, Apple
answers `invalid_client`. Every Apple sign-in and sign-up fails: Supabase returns to
`/auth/callback` with an error, and the person sees "The sign-in could not be verified."
Google and email sign-in are not affected, and signed-in sessions continue, because
Supabase refreshes its own sessions without Apple. Account deletion still deletes, but
its Apple revocation fails with `provider_refused`. To recover, run steps 2–7 at once:
the same key makes a valid secret, and sign-in works as soon as Supabase holds it. Then
read the monitoring log for `account_deletion_apple_revocation_failed` events since the
expiry. Their tokens were deleted with the accounts and cannot be revoked; the person
can remove Cadence at account.apple.com under Sign in with Apple. Record the count in
`STATUS.md`. If the key itself was revoked or lost, create a new key in the Apple
Developer portal (owner blockers row 4), store it in the vault, and run the same steps.

## Provider workflows

- Supabase: `docs/SUPABASE_WORKFLOW.md`
- Sequenzy: `docs/SEQUENZY_WORKFLOW.md`
- Vercel: `docs/VERCEL_WORKFLOW.md`

## Cadence mailbox (Microsoft 365)

Set up November 14, 2026 under the owner's approval (07:19Z). Mail to
`hello@`, `login@` and `support@cadence-me.com` reaches one shared mailbox in
Identity Scaffolding's existing Microsoft 365 tenant (Business Basic, Exchange
Online included). Sequenzy keeps sending app email as `hello@` and
`login@cadence-me.com`. Before this, the domain had no MX record, so replies to
sign-in and reminder email bounced.

Tenant objects:

- Accepted domain `cadence-me.com`, Authoritative, not the default domain. Added
  in admin.microsoft.com, Settings > Domains, with the manual TXT verification
  and "Add your own DNS records". Microsoft's offer to sign in to Cloudflare was
  declined; DNS stays in Cloudflare.
- Shared mailbox "Cadence", primary `hello@cadence-me.com`, aliases
  `login@cadence-me.com` and `support@cadence-me.com`. Exchange added
  `cadence-hello@identityscaffolding.com` automatically; it was removed so the
  mailbox has no address on the Identity Scaffolding domain. Shared mailboxes
  need no licence.
- The admin user has Full Access and Send As on the mailbox. Sending from an
  alias was left off: it is a tenant-wide setting
  (`SendFromAliasEnabled`), which would also change the Identity Scaffolding
  domain.
- Microsoft DKIM keys for `cadence-me.com` (selectors `selector1` and
  `selector2`), with signing on in the Defender portal, Email authentication
  settings > DKIM.

Cloudflare DNS for `cadence-me.com`, all DNS-only. Changed with the agents'
`cloudflare-api-token` (an account token, `cfat_` prefix, which has DNS edit on
this zone; `npm run cloudflare:verify` reports 401 because it calls the user-token
verify endpoint):

| Record | Before | After |
| --- | --- | --- |
| TXT `@` (SPF) | `v=spf1 include:spf.sequenzydns.com ~all` | `v=spf1 include:spf.protection.outlook.com include:spf.sequenzydns.com ~all` |
| TXT `@` (Microsoft verification) | none | `MS=ms55298285` |
| MX `@` | none | `0 cadenceme-com01i.mail.protection.outlook.com` |
| CNAME `autodiscover` | none | `autodiscover.outlook.com` |
| CNAME `selector1._domainkey` | none | `selector1-cadenceme-com01i._domainkey.identityscaffolding.k-v1.dkim.mail.microsoft` |
| CNAME `selector2._domainkey` | none | `selector2-cadenceme-com01i._domainkey.identityscaffolding.k-v1.dkim.mail.microsoft` |

Unchanged: Sequenzy's `sq1` and `sq2._domainkey` CNAMEs, its `rp` and `rp2`
return-path CNAMEs, `_dmarc` (`v=DMARC1; p=none;`), the Google site
verification TXT and the A records. Microsoft suggests `-all` in SPF; the record
keeps `~all` because DMARC is still `p=none`. Sequenzy's SPF alignment comes from
the `rp`/`rp2` return-path subdomains, so the root include is belt and braces.

Checks:

```bash
dig +short MX cadence-me.com
dig +short TXT cadence-me.com
dig +short CNAME selector1._domainkey.cadence-me.com
dig +short TXT _dmarc.cadence-me.com
```

Undo, in this order: turn DKIM signing off for `cadence-me.com` in Defender;
delete the shared mailbox "Cadence" in the Exchange admin center; remove
`cadence-me.com` in Settings > Domains; then delete the MX, autodiscover,
`selector1`/`selector2` and `MS=` records and set the SPF TXT back to
`v=spf1 include:spf.sequenzydns.com ~all`. Do not touch the Sequenzy or DMARC
records. Replies bounce again after the MX is removed.

## AgentMail Test Inboxes

AgentMail is the repo-standard test inbox layer for agent-led email QA. Use it
to create disposable or task-scoped inboxes for login, auth email,
transactional reminder, SMTP/provider, and app-runtime email testing. It is not
the production sender for auth email or app-runtime communication.

The CLI is repo-scoped and loads `AGENTMAIL_API_KEY` from `.env.local` when the
process environment does not already provide it. Use the project wrapper rather
than a global AgentMail install:

```bash
npm run agentmail:version
npm run agentmail -- --help
npm run agentmail -- inboxes list --limit 20 --format json
npm run agentmail -- inboxes create --display-name "Cadence QA Login" --username cadence-qa-login --domain agentmail.to --format json
npm run agentmail -- inboxes:messages list --inbox-id inb_xxx --limit 10 --format json
npm run agentmail -- inboxes:messages get --inbox-id inb_xxx --message-id msg_xxx --format json
npm run agentmail -- inboxes:threads list --inbox-id inb_xxx --limit 10 --format json
```

General QA loop:

1. Create or reuse an AgentMail inbox and keep the inbox ID plus generated email
   address in private task notes.
2. Use the AgentMail email address as the test recipient in the app flow.
3. Trigger the app flow through the owning auth, notification, or communication
   path.
4. Poll messages or threads, then retrieve the relevant message by ID.
5. Extract only the needed delivery evidence, such as subject, headers, or a
   reduced verification result.
6. Redact email addresses, raw tokens, links, message bodies, names, and
   provider identifiers before adding findings to reports.
7. For production-readiness claims, verify the actual owning email provider and
   app outbox too. AgentMail proves inbox receipt for a test recipient; it does
   not prove real customer delivery configuration.

AgentMail test inbox access belongs to service-access and operations work. It
must not become product, account, notification, export, or provider truth.
Auth and notification behavior still route through their owning contracts.

## Public-product operations

Before broad public launch, scope and verify:

- many-independent-user RLS smoke tests,
- account deletion and export/account portability,
- basic abuse protections and validation,
- monitoring/error reporting without sensitive behavior payloads,
- Terms of Service, Privacy Policy, and privacy/trust content,
- owner mapping for Vercel, Supabase, Sequenzy, VAPID, and cron secrets,
- Trust evidence binding: the marketing-ID refresh is paused before launch
  (`docs/DECISIONS.md`, 2026-11-11), so the Trust page reads Stale. Before launch,
  automate the refresh after each production deploy, run it once, collect
  Production evidence and confirm the page shows Passed.

Implemented baseline:

- static RLS policy registry test for user-owned tables,
- Settings account deletion with export acknowledgement and typed confirmation,
- public `/terms`, `/privacy`, and `/trust` routes,
- auth-failure rate limiting for push subscription and reminder processing
  routes,
- bounded reminder processing batch size,
- protected occurrence horizon sync at `/api/occurrences/sync`, scheduled daily
  through Vercel Cron and guarded by `REMINDER_PROCESS_SECRET` or `CRON_SECRET`.
- behavior create/edit/archive/restore marks occurrence sync state stale and
  defers heavy occurrence/reminder repair to the next freshness-aware read
  route or the protected sync process; Settings timezone changes still sync
  immediately because timezone, active behavior schedules, and future
  unresolved occurrences must change together.

Completed public-launch sign-off:

- Ticket 034 fixed the restore-apply readiness defect, verified hosted schema
  congruence, passed hosted multi-user RLS smoke QA, audited hosted
  Auth/provider settings, and recorded sanitized results in `STATUS.md`.

Remaining owner decisions before broader launch:

- email/password authentication: settled by D31.2 (2026-11-13). Email sign-in is
  by link or code and an account has no password. The hosted email provider stays
  on, because email sign-in needs it; hosted Auth has no setting that turns
  passwords off alone. Migration `20261113160000_refuse_auth_passwords.sql`
  (Ticket 332) drops any new password for a real address; addresses on names
  reserved for testing keep theirs for the test login. Pushing it is step 2 of
  `docs/qa/2026-11-13-ticket-332-hosted-auth-changes.md`;
- decide whether localhost callback URLs remain allow-listed for development;
- CAPTCHA: Cloudflare Turnstile is on for hosted Auth since November 13, 2026
  (Ticket 332) and is project-wide; its effects on the test login and the Mac are
  listed in the same file. Leaked-password protection does not apply once no account
  has a password.

Implemented follow-up:

- first-run onboarding for behavior creation, notification permission, optional
  import, and timezone through a dismissible Timeline setup pop-up,
- privacy-safe monitoring/error reporting through structured runtime logs that
  avoid sensitive behavior payloads.

## Gated schedule-integrity repair deployment

Ticket 060's schedule repair is a normal git-tracked Supabase migration, but it
mutates existing product rows. Complete the following sequence before and
after hosted deployment:

1. Run `npm run supabase -- db reset` and
   `npm run smoke:schedule-integrity:local`. The smoke is rollback-only and
   covers idempotent repair, preserved statuses, atomic form create/update,
   stale-write refusal, cross-owner refusal, and rollback after a forced slot
   failure.
2. Obtain explicit owner authorization for the linked hosted project, create a
   fresh user-owned export/backup, and compare local and hosted migration
   history. Do not use Dashboard SQL or Table Editor repair.
3. Deploy only with `npm run supabase -- db push`.
4. Run the protected occurrence sync/reminder-planning path once for affected
   stale accounts. The migration itself never creates past reminders.
5. Record only aggregate proof: active empty schedules, orphan/cross-owner
   slots, repaired slot/occurrence counts, duplicate counts, past reminder
   counts, and freshness outcome. Do not record user, behavior, schedule,
   occurrence, provider, email, or note identifiers.
6. Browser-QA Timeline, Behaviors, Needs decision, and behavior review without
   changing preserved resolved occurrences. Recheck migration congruence and
   the Supabase security advisor afterward.

Marketing cookies and analytics are not launch scope, but any future addition
should include consent and documentation updates.

## Marketing site operations

The public marketing site lives in `apps/marketing` as a sibling Astro app. It
does not run inside the authenticated Next.js app shell.

Project-local commands:

```bash
npm run marketing:dev
npm run marketing:build
npm run marketing:check
npm run marketing:preview
```

`npm run marketing:build` runs `astro check`, builds the static site, and
generates the sanitized example BehaviorLog bundle under the marketing public
directory before Astro copies assets into `dist`.

`npm run marketing:check` runs `astro check` and verifies the built agent
readability outputs in `apps/marketing/dist`: Markdown mirrors, `llms.txt`,
`llms-full.txt`, route manifest, sitemap, robots, metadata markers, and the
example bundle path.

The current marketing crawl policy is recorded in `docs/CRAWL_POLICY.md`.
Update that document before changing robots or Content-Signal behavior.

Use those files instead of searching repeatedly for provider setup.

## Design workflow

For UI/design tasks, use the project-local impeccable workflow:

```bash
node .agents/skills/impeccable/scripts/context.mjs
```

Then read `.agents/skills/impeccable/reference/product.md` for app UI guidance. If a specific impeccable command is relevant, read its reference before implementing.

`DESIGN.md` is seeded. After real UI exists beyond the scaffold, run the impeccable `document` workflow or otherwise update `DESIGN.md` from actual code rather than from intentions.

The local design-system bench is also the cross-surface catalog surface:

- `design-system.surfaces.json` owns the canonical surface list, component
  families, shared contracts, and per-surface implementation mappings.
- `design-system.manifest.json` and `design-system.usage.json` remain the
  current strict live inventory for the authenticated Next.js web app.
- `/design-system` renders foundations, global surface/component-family
  mappings, and fixture-backed web-app trace cards.

When changing reusable UI, tokens, surface contracts, component-family
inventory, or bench mapping, update the relevant design-system files and run:

```bash
npm run design-system:check
```

## Interaction registry

`interaction-registry.json` is the canonical machine-readable inventory of
implemented user interaction intents across the marketing site, public
account-information surfaces, login, and authenticated app. Its contract is
`interaction-registry.schema.json`, and `npm run interactions:check` enforces it.

Update the registry whenever a user-facing interaction is added, removed,
renamed, moved to another route, gated differently, or given a materially
different side effect or test-coverage posture.

Every file with a control (a counted element such as `<button>`, or a counted
handler such as `onClick`) is cited by an interaction's `implementation` list, or
listed in `source_exclusions` with a reason (developer benches and fixtures).

`interaction-markers.lock.json` lists every control, one line each, with an empty
line between files. It is generated: never edit it by hand. After adding,
removing or changing a control:

1. Run `npm run codegen`. It rewrites the lock and prints, per file, the controls
   added or removed and the interactions that cite the file.
2. Re-read those interactions' text (name, triggers, effects, platforms) and
   correct it when the change alters what they say.
3. Commit the lock with the source change.

`npm run codegen:check` and `npm run interactions:check` fail on a stale lock and
print the same per-file message. To resolve a merge conflict in the lock, merge
the sources, then run `npm run codegen`.

An implemented desktop record (`platforms.desktop`) must cite the `apps/desktop`
files whose imports, directly or through other files, reach the control: at
least one interactive file of the top-level `implementation`, and every shared
file the desktop record cites. To find the file, follow the imports from
`apps/desktop/src/main.tsx` through `apps/desktop/src/product.tsx` to the screen
that renders or wires the control. A type-only import (`import type`, or a list
whose every name is marked `type`) does not count: the compiler erases it, so it
renders nothing. Drop a shared file from the desktop record when the Mac does not
render it.

When the Mac control lives only in an `apps/desktop` file (for example the
account row in `desktop-app.tsx`), add that file to the top-level
`implementation` too, and only then. Know the limit: a file cited in both lists
witnesses itself, so the check confirms only that the file exists and holds
controls. It cannot catch a wrong citation there. Read the file and find the
control before you cite it. `tests/desktop-parity.test.ts` records this limit as
a known pass. There is no exception list. If no
`apps/desktop` file reaches the control, the desktop claim is wrong: do not cite
an unrelated file and do not change the status; report the evidence to the
owner.

### Naming the interaction in source (`data-interaction`)

A control may name its interaction:
`<button type="button" data-interaction="INT-EXPORT-009" onClick={copy}>`. It is
optional, and no product file uses it today. Opt a file in when the owner asks,
or when the file holds controls for several interactions and a reviewer must
know which interaction each control belongs to. Leave a file out when it is a
`.astro` template (the check rejects the attribute there) or is listed in
`source_exclusions`. On an HTML element the attribute renders into the page,
so anyone who views the page source can read it.

To opt a file in:

1. Put `data-interaction` on every control in the file, on the element itself
   (it is not inherited from an ancestor). The value is a string literal of one
   or more `INT-<DOMAIN>-NNN` ids separated by spaces.
2. Make sure each named interaction cites the file in its `implementation` list.
3. Run `npm run codegen` and commit the lock. The file's lines gain the ids, for
   example `components/export/PromptCopyAction.tsx button[onClick]@INT-EXPORT-009`.

The opt-in covers the whole file. Once one control carries an id, a control
without one fails the check, so every later control in that file must name its
interaction. Removing a named control, or changing its kind or its id, changes
the lock. To opt a file out, remove the attribute from every control and run
`npm run codegen`.

Run:

```bash
npm run interactions:check
```

`interactions:check` imports TypeScript, so run it after `npm ci`. The interaction
validator is also invoked from `npm run agents:check`, so new interactive source
files cannot silently bypass the catalog.

## Public Trust evidence contract

Run `npm run public-trust:check` before publishing or consuming a Trust
snapshot. `schemas/public-trust-evidence.schema.json` owns the versioned public
shape. `lib/resolvers/public-trust-evidence.resolver.ts` owns validation,
sanitization gates, exact subject matching, and freshness normalization.

The release evidence workflow owns collection and publication. It must retain
all nine checks, including Failed, Not run, and Unavailable. Store snapshots at
immutable commit- or workflow-run-pinned public URLs. GitHub Pages paths must
contain the workflow run and both deployment IDs. Retain published snapshots
indefinitely. A replaceable `latest.json` pointer may select the newest valid
snapshot, but it never changes retained snapshots.

Collectors must name the exact source commit, application deployment,
marketing deployment, and workflow run. They must never copy a prior result
under a new subject. The contract fixes each deadline from completion time:
24 hours for provenance, public artifact, live-route, and migration checks;
seven days for dependency, code-scanning, secret-scanning, and RLS checks.
Consumers inject the current subject and time. They derive Stale for an expired
or mismatched Passed result and never hide missing or adverse results.

Only publish counts, digests, public dependency names, public route paths, and
sanitized public identifiers. Never publish scanner details, private repository
metadata, credentials, headers, user identifiers, behavioral data, notes,
provider payloads, or private hostnames. Ticket 101 defines and tests this
contract only. It does not run a production check or publish evidence.

## Public repository release audit

Ticket 098 is an evidence-only gate. It never changes repository visibility,
rewrites history, rotates credentials, or deploys application or database
changes.

Run the local source and database checks with:

```bash
npm run public-source:check
npm run public-database:audit:local
npm run smoke:rls:local
```

Run `public-source:check` in addition to a genuine history-aware secret scanner
across every Git ref. Keep raw scanner reports in a private temporary directory.
Never print or commit matches, fingerprints, provider identifiers, or private
repository metadata.

For the browser-boundary proof, build both applications with unique synthetic
values for every documented public setting and server-only credential setting.
Pass only the synthetic value lists to `public-artifacts:check` through
`CADENCE_TICKET_098_PUBLIC_CANARIES` and
`CADENCE_TICKET_098_SERVER_CANARIES`. The public list maps each value to its
single allowed artifact root. The check fails if a server value appears, a
public value crosses surfaces, or a declared public value is absent from its
allowed build.

Record only sanitized aggregate evidence in
`docs/PUBLIC_REPOSITORY_RELEASE.md`. A pass applies only to the exact reviewed
commit, deployed application version, hosted migration boundary, and GitHub
metadata snapshot. Any unresolved high or critical production dependency,
undeployed security fix, real credential, cross-account path, or incomplete
surface review keeps the gate at fail.

## Source license and private security reporting

Cadence source code, repository documentation, and synthetic samples use the
root MIT `LICENSE`, with Identity Scaffolding LLC as the 2026 copyright holder.
`README.md` owns the exact split-scope statement. Tracked binary non-code assets
remain outside that grant pending provenance review. Cadence names and logos
remain reserved as trademarks; the MIT license is not trademark permission.

`THIRD_PARTY_NOTICES.md` preserves the pinned BehaviorLog validator's upstream
MIT notice. Do not remove or replace that notice when updating the snapshot.
Recheck the upstream license at the new pinned commit during any snapshot
update.

`SECURITY.md` owns the public disclosure contract. The primary private route is
`security@identityscaffolding.com`. GitHub private vulnerability reporting is
also enabled. Never direct reporters to a public issue for credentials, user
data, behavioral content, or an unpatched vulnerability.

The repository owner monitors the inbox. The owner authorized exactly one
harmless synthetic test email to the approved address. The sender accepted and
retained that one message with sent status on 2026-08-25. Recipient-side
inspection confirmed receipt at the approved mailbox. The message landed in the
junk folder. Monitor junk and quarantine folders or maintain appropriate
allowlisting so filtered private reports receive review. The Ticket 099
authorization is exhausted; do not repeat that send under its authority.
Ticket 104 may perform at most one new harmless route test only after the owner
separately authorizes its recipient and send. No other follow-up send is
authorized. Record only delivery and acknowledgement outcome; never commit
screenshots, message content, message headers, sender details, recipient
internals, or provider identifiers.

Self-hosters own secret storage, provider accounts, access controls, upgrades,
backups, monitoring, and incident response. Browser configuration may include
documented `NEXT_PUBLIC_` values and the VAPID public key. Service-role keys,
OAuth secrets, provider keys, VAPID private keys, process secrets, database
credentials, and provider tokens remain server-only.

## Public repository publication

Ticket 100 uses the canonical repository at
`https://github.com/cadence-me/cadence`. Every GitHub and production
mutation needs explicit owner approval for that exact action.

Use this order:

1. Complete the sanitized repository access and integration inventory.
2. Push the prepared files to a non-default branch and open a pull request.
3. Require the `CI / verify` check only after that pull request passes from a
   fresh clone without production credentials.
4. Protect `main` from deletion and force pushes and require pull requests plus
   the passing check. If GitHub Free rejects protection while private, record
   the rejection, use the approved visibility change, and apply protection
   immediately before merging.
5. Read back protection, merge the reviewed release files, and verify both
   Vercel projects remain healthy.
6. If the repository is still private, obtain a separate visibility approval
   and make the existing repository public.
7. Enable secret scanning and push protection, Dependabot alerts and security
   updates, private vulnerability reporting, and CodeQL default setup.
8. Review every initial alert before announcing completion.
9. Verify an unauthenticated clone, `LICENSE`, `SECURITY.md`, and the marketing
   GitHub link. Then run the Ticket 100 production checks.

Ticket 100 completed the external publication sequence on 2026-08-25. Public `main` released
`cb82e0014fc12d6dbf18fb4719e102a2b5908662`. Strict `verify` protection,
administrator enforcement, required pull requests, and force-push and deletion
blocks are active. The dependency graph, Dependabot security controls, secret
scanning and push protection, private vulnerability reporting, and CodeQL
default setup are active. Initial open secret, dependency, and CodeQL alert
counts are zero after one documented false-positive disposition.

Ticket 100 is `complete`. The production account-deletion failure recovery
criterion passed through the deployed browser Server Action on 2026-08-26.

The production application and marketing deployments at that release commit
are recorded in `docs/PUBLIC_REPOSITORY_RELEASE.md`. The hosted 92-check RLS
smoke cleaned its three temporary users. One isolated browser-push delivery
passed and its complete synthetic record graph was removed. No email, domain,
environment, secret, plan, billing, or real-user-data mutation occurred.

Fresh production Google OAuth completed with the existing account. The account,
session, and visible behavior inventory remained intact during the invalid
confirmation check. No destructive owner-account deletion was attempted.

### Account-deletion failure canary

`CADENCE_ACCOUNT_DELETION_FAILURE_CANARY_USER_ID` is an optional server-only
production verification control. Keep it unset during normal operation. When
set, it must contain one exact Auth user UUID. A malformed value fails closed.
A nonmatching user follows the normal deletion path.

For the matching authenticated user, the service still requires export
acknowledgement and exact typed confirmation. It creates the service-role client
and verifies the Auth user normally. Immediately before Auth deletion, it
returns the existing recoverable deletion error without calling Auth deletion,
signing out, clearing cookies, or invalidating account data. Do not expose or
log the configured UUID. Do not use this variable as general fault injection.

Complete the remaining Ticket 100 check only with explicit authorization for
the production environment changes, deployments, disposable-account creation,
and cleanup:

1. Create one disposable Google-authenticated Cadence account.
2. Record its Auth user UUID and minimum cleanup identifiers only in private operator notes.
3. Add one synthetic canary Behavior or record owned by the disposable account.
4. Set `CADENCE_ACCOUNT_DELETION_FAILURE_CANARY_USER_ID` to that Auth user UUID.
5. Deploy the exact reviewed commit to production.
6. Sign in as the disposable account.
7. Complete the real export acknowledgement.
8. Enter the exact deletion confirmation.
9. Invoke the deployed account-deletion Server Action through the browser.
10. Confirm Settings returns the recoverable deletion error.
11. Confirm the account remains authenticated.
12. Confirm the profile and synthetic canary data still exist.
13. Remove `CADENCE_ACCOUNT_DELETION_FAILURE_CANARY_USER_ID` from production.
14. Redeploy the same reviewed application with the canary unset.
15. Delete the disposable account through the approved administrative or normal path.
16. Verify that the disposable profile and every temporary record are gone.
17. Record sanitized evidence without identifiers, tokens, payloads, secrets, or user data.
18. Mark Ticket 100 `complete` only after every step passes.

The authorized run completed every step against reviewed Git tree
`916eafe3ef34190b47bd4338a1ddcae52dcc4999`, which matches production commit
`c86a6d4a366a6e322a23b6977f9c2d812efdef25`. Canary deployment
`dpl_HFhFd4T5Z4YjbVFbzkmGTrXybvEB` returned the recoverable error while the
session, profile, one synthetic Behavior, and 31 occurrences remained. The
variable was removed and read back as absent. Clean deployment
`dpl_7TUcDZSMsonnLnhte8cvwCes5gHD` restored normal deletion from the same tree.
Normal Settings deletion removed the disposable Auth user, and Auth plus all
18 user-owned tables reported zero remaining rows. The evidence record retains
no disposable identifier, email, token, payload, secret, or user data.

The repository owner is the incident rollback owner. A visibility rollback is
appropriate only for an active incident. It cannot retract existing public
clones or forks. Contain the incident, rotate exposed credentials, preserve
evidence privately, and redeploy a verified fix before restoring normal
publication.

## Secrets and local files

- `.env.example` is names only plus safe default URLs.
- If a tool prints credentials, redact them in final summaries.

## Status updates

Follow "Update rules" at the top of `STATUS.md`. Add each entry under "Recent
entries", newest first, and keep "Open work" current.

Run the archive in its own docs-only PR, never inside a feature commit. Use the
branch `chore/status-archive`, created from `origin/main`. The fixed name makes
a second session's archive collide on push instead of moving the same entries
twice. Merge that PR before
your feature branch adds more entries.

## Ticket 102 Public Trust publication

For a release that changes the Trust consumer, deploy marketing first. Set the
application project's `CADENCE_TRUST_MARKETING_DEPLOYMENT_ID` to that Ready
deployment, then deploy the application. Dispatch Production evidence against
the resulting merge commit and both Ready deployment IDs. Until that snapshot
is public, the consumer must show older Passed results as Stale.

Trust detail sanitization recognizes exact tool-reference paths from the checked-in
developer catalog only in marketing route observations and failure prefixes.
It still screens failure reasons, other fields and original URLs. Validation
does not rewrite published details or restored history bytes. A validator fix
is a new evidence-code revision; do not claim it shares a deployed source SHA.

Run `.github/workflows/public-trust-evidence.yml` manually against Preview
first. Name the exact source commit, Ready application deployment, and Ready
marketing deployment. Select `run_rls` only when the owner authorizes
disposable hosted users. After Preview passes, repeat with the protected
`public-trust-production` environment and matching Production deployments.
Production collection binds each configured public origin to the exact named
deployment through the deployment's Vercel alias inventory before fetching it.
The daily schedule resolves the latest Ready Production deployments. It reuses
an unexpired RLS result only while all three release subjects still match.

The collection job grants `GITHUB_TOKEN` `security-events: read` for CodeQL
alerts and `vulnerability-alerts: read` for Dependabot alerts, following
[GitHub's workflow permission reference](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions).
Secret-scanning alerts require a separate GitHub App or personal access token;
the current workflow has neither and reports that result as Unavailable. A
permission declaration does not establish a Passed result: verify the collected
evidence in Preview before Production publication.

Alert counts represent a complete observed pagination walk, using at most ten
pages of 100 alerts each. A further page, failed request, malformed response, or
inconsistent pagination makes that provider aggregate Unavailable rather than
publishing a partial count. Provider APIs do not give an atomic snapshot across
pages. Secret-scanning requests preserve `hide_secret=true`, and the collector
returns only aggregate data; alert contents and provider error bodies are not
included in logs or public evidence.

The protected environments own `VERCEL_TOKEN`, `SUPABASE_ACCESS_TOKEN`,
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, and
`SUPABASE_SERVICE_ROLE_KEY`. Environment variables own both Vercel project
IDs, the team ID, Supabase project reference, the Pages origin, and scheduled Production origins. Rotate a
secret at its provider, replace the Actions environment secret, then dispatch
Preview before Production. Never print raw provider responses or credentials.

The workflow validates the schema and detail sanitization before staging a
Pages artifact. It restores every indexed immutable snapshot, adds one path
containing the workflow run ID and both Vercel deployment IDs, and changes
`latest.json` in the same Pages deployment. An adverse check publishes a
Failed snapshot and then fails the workflow. A schema, sanitization, history,
or provider-input failure deploys nothing. Snapshots and detail files remain
indefinitely addressable.

Preview is a dry run. It retains the validated collection as a private Actions
artifact and never changes GitHub Pages or the public `latest.json`. Only an
explicit Production run or the Production schedule enters the Pages job.
Set `initialize_empty_history` only for the first Production publication after
confirming GitHub Pages has no successful deployment. Every later run leaves it
false, so a missing history index stops publication instead of deleting history.
Protected Preview deployments receive one-hour share bypasses during input
preparation. The collector exchanges each bypass for a short-lived cookie and
does not include either value in validated or uploaded evidence.

For failure triage, inspect the sanitized snapshot and failing workflow step.
Temporary Preview access failures report only the application/marketing operation
and HTTP status, never provider response bodies, headers, or access values. The
label and status do not prove the cause. If the second request fails, the first
share may remain active for its one-hour TTL; removing private runner files does
not revoke that share.
Fix the release or provider outage, then dispatch a new run. Do not edit old
evidence. A provider outage becomes Unavailable only when collection can still
produce valid sanitized evidence. Otherwise the prior Pages deployment stays
active. Roll Pages back by redeploying the last valid Pages artifact. Never
delete an immutable snapshot. After rollback, verify `trust/latest.json` in an
unauthenticated browser before resuming the schedule.

## Ticket 106 marketing-content publication gates

Ticket 106 changes public content only after three hard gates pass:

1. Inspect active provider capabilities and record sanitized evidence that the
   proposed retention schedule is supportable. Do not infer capability from a
   policy target or publish private provider payloads.
2. Create `privacy@identityscaffolding.com` and confirm it with one harmless
   route test. A documented address alone does not prove the mailbox exists.
3. Obtain one legal review of the final Privacy and Terms text, entity facts,
   retention language, disclaimers, liability language, and dispute process.

The proposed schedule is 30 days for routine logs; up to 90 days or the end of
an investigation for security-incident logs; no more than 30 days for backups;
immediately or within seven days for deleted-account live data, with backup
remnants aging out within 30 days; and 12 months after resolution for support
messages. Longer retention is limited to security investigations, fraud
prevention, or legal preservation.

### Sanitized retention audit, 2026-08-31

The read-only audit found the following active capabilities. It retained no
credentials, user data, message content, private provider payloads, or resource
identifiers:

| Surface                     | Sanitized finding                                                                                                                                                      | Target result                                                                                                            | Official reference                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Vercel                      | An authenticated read-only check confirmed the team uses Pro. The Observability Plus configuration endpoint was unavailable. Two team Log Drains existed, but neither covered a Cadence project. Default Pro runtime-log retention is one day. | Does not support 30-day routine logs or 90-day incident logs.                                                            | <https://vercel.com/docs/observability/runtime-logs>, <https://vercel.com/docs/drains> |
| Supabase                    | Connected read-only project and organization checks confirmed the Cadence project is `ACTIVE_HEALTHY` in a Pro organization. Pro API and database logs retain seven days. | Does not support 30-day routine logs or 90-day incident logs.                                                            | <https://supabase.com/docs/guides/monitoring-and-debugging/logs>, <https://supabase.com/pricing> |
| Supabase backups            | The active organization remains Pro. Pro daily backups retain seven days; the prior account audit found daily backups rather than PITR.                                | Supports the maximum 30-day backup and backup-remnant targets.                                                           | <https://supabase.com/docs/guides/platform/backups>                                    |
| Account deletion            | The implemented path deletes the Supabase Auth user and user-owned rows use `ON DELETE CASCADE`. No destructive production deletion test was performed for this audit. | The implementation supports immediate live-data removal when deletion succeeds; the audit did not independently test it. | <https://supabase.com/docs/reference/javascript/auth-admin-deleteuser>                 |
| Google sign-in              | Cadence uses Google through Supabase Auth. No separate Google retention setting was evidenced in this audit.                                                           | Not independently verified.                                                                                              | <https://supabase.com/docs/guides/auth/social-login/auth-google>                       |
| Sequenzy                    | An authenticated account check exposed no retention setting. Sequenzy says subscriber data remains while an account is active and is deleted within 30 days after account termination, but it gives no transactional-message or delivery-history window. | Partially verified; transactional retention remains unknown.                                                            | <https://www.sequenzy.com/privacy>                                                      |
| Browser push                | Cadence sends each payload with a 24-hour TTL. RFC 8030 permits a push service to retain it for that period or less and forbids delivery after expiry. Browser-vendor operational-log retention remains undisclosed. | The queued payload has a verified one-day maximum; intermediary operational logs remain unverified.                    | <https://www.rfc-editor.org/rfc/rfc8030.html#section-5.2>                              |
| Privacy and support mailbox | DNS routes the domain through Microsoft 365. `privacy@identityscaffolding.com` was not route-confirmed, and no tenant retention policy was available to the audit.       | Mailbox and 12-month retention gates fail.                                                                               | <https://learn.microsoft.com/en-us/purview/retention-policies-exchange>                |

The proposed routine-log and incident-log claims are unsupported. Do not add a
Cadence Log Drain, change a provider plan, or change retention settings without
a separate authorized task and cost review. Backups and deleted-account backup
remnants fit within the proposed 30-day maximum. Browser-push payload storage is
bounded to one day. Sequenzy transactional retention, browser-vendor
operational-log retention, and support-message retention remain unknown.

Provider-retention verification therefore fails. The privacy mailbox is not
confirmed, and legal review has not occurred. Keep the Privacy and Terms drafts
unpublished and public registration closed. Existing authenticated accounts
remain available.

### Ticket 106 completion attestation, 2026-08-31

The preceding audit remains the historical read-only checkpoint. The owner
later confirmed that active retention settings were verified against the final
policy, `privacy@identityscaffolding.com` passed its harmless route test, legal
review approved the final Privacy and Terms text and facts, and all publication
approvals are complete. This attestation contains no credentials, user data,
message content, private provider payloads, or resource identifiers.

The final policy follows the verified active windows. Routine logs retain for
no more than seven days: Vercel runtime logs retain one day and Supabase API and
database logs retain seven days. Supabase daily backups and deleted-account
backup remnants retain no more than seven days. Browser-push payloads expire
after no more than 24 hours. Support messages retain for 12 months after
resolution. Security-incident records may be preserved for up to 90 days or
the end of the investigation when an investigation requires preservation.

All three publication gates pass. Privacy and Terms may publish, and public
registration is approved. The completion changes no authentication provider
setting.

## Connector completion operation (Tickets 314–323, D28)

`CADENCE_CONNECTOR_COMPLETION` gates the feature on the hosted app. Only the exact
value `on` enables it; any other value or no value leaves reconcile, the link `PUT`
and the background job inert, with no provider call (invariant 9). Default: off.
Turn it on only after Ticket 323's acceptance and after a published Mac build
contains Ticket 319's sync rule; published 0.1.9 stops syncing when a connector and
the user mark the same Occurrence. Turning it off again stops new writes at once;
past connector completions and match rows stay as history.

Hosted schema: migration `20261111140000_connector_completion.sql` (Ticket 314) is
additive and grants nothing to `anon` or `service_role`, so it fits the standing
approval for additive migrations (`docs/DECISIONS.md`, 2026-11-10) once its five
conditions hold. The job's service-role account selection (Ticket 321) is a separate
migration, `20261111150000`; the owner approved its hosted push on November 10, 2026.

Logs and telemetry from reconcile carry counts and stable codes only. Never log a
routine title, an activity reference, a provider identifier, a credential or a token.

## Alongside setting operation (Tickets 356–365, D33)

`CADENCE_ALONGSIDE` gates the person's alongside setting on the hosted app. Only the
exact value `on` enables it; any other value or no value leaves planning as it was
before Ticket 356: planners read the cached model guess, then false, the estimate step
asks the model about alongside for every Behavior, and no web code reads
`behaviors.alongside`. Default: off. Server-only.

Turn it on only after all ten alongside migrations are on the database:

1. `20261125140000_behavior_alongside.sql`
2. `20261125150000_advisor_estimate_where_guess.sql`
3. `20261125180000_alongside_mcp_and_portability.sql`
4. `20261125190000_advisor_estimate_where_guess_writer.sql`
5. `20261126200000_alongside_pairing_evidence_and_brief_asks.sql`
6. `20261126210000_alongside_schedule_pairing.sql`
7. `20261126220000_account_sync_alongside.sql` (before the Ticket 363 code deploys)
8. `20261126230000_where_guess_dismissal_without_labels.sql` (Ticket 383)
9. `20261126250000_account_sync_where_guess_dismissals.sql` (Ticket 383, Cadence for Mac)
10. `20261126260000_account_sync_alongside_history.sql` (Ticket 363, Cadence for Mac)

The seventh differs: it must reach the database before the Ticket 363 code deploys,
whatever the flag (below). With the flag on, the move-day read selects the column. The migration is
additive and grants nothing new, so it fits the standing approval for additive
migrations (`docs/DECISIONS.md`, 2026-11-10) once its conditions hold. The owner turns
the flag on in Production after Ticket 365's acceptance. Turning it off again restores
the guess-only behavior at once; stored answers stay.

The ninth must reach the database no later than the eighth. The eighth lets the web store
a guess dismissal while Completion places is off; without the ninth, Cadence for Mac on
account sync contracts 8 to 10 (0.1.14 to 0.1.17 and earlier builds of this branch) would
delete that row on an ordinary sync or fail a first-link replacement on it. The ninth
hides such rows from those contracts and registers contract 11. It must also reach the
database before a contract-11 Mac build is used, since the server refuses an unknown
contract. It inserts one contract-registry row and changes the projection and apply
functions for older contracts, so it needs the owner's yes before a hosted push.

The tenth must reach the database before the flag turns on, and after the ninth, whose
registry it uses. Only with the flag on can a configuration revision name the answer.
Cadence for Mac on account sync contracts 8 and 9 (0.1.14 to 0.1.17) would then fail every
export on that changed field. The tenth hides the answer's history from those contracts:
no event they read names it, a revision that changed only the answer is hidden, and a
Behavior or Occurrence pointing at one reads as pointing at the revision before it. It
inserts one contract-registry row and changes the projection and apply functions for
older contracts, so it needs the owner's yes before a hosted push. Push it with the
seventh and ninth.

One more alongside migration is not needed for the flag but orders a content change:
`20261126240000_alongside_tip_link_target.sql` (Ticket 385) lets a tip link open a
Behavior's alongside control. It must be on the database before the advice card
`do-it-during-something-else` is activated (status `active`, with `reviewer` and
`reviewed_at`). While the card is a draft, no code path writes that link target. It
replaces a check constraint, so it is not additive and the standing approval does not
cover its hosted push; the owner approves it.

Since Ticket 363 the column syncs at account sync contract 10 and is part of
configuration history, whatever the flag (schema is schema). An unanswered Behavior's
history names the answer nowhere: no changed field and no snapshot key, flag on or off
(defect D1 of the 2026-11-26 local acceptance). With the flag off nothing writes an
answer, so deploying this code with the flag off writes history byte for byte as
before. Migration
`20261126220000_account_sync_alongside.sql` must reach the database before a build of
this code deploys: it replaces the `changed_fields` check constraint and inserts one
contract-registry row, as the sub-behaviors contract did, so it needs the owner's yes
before a hosted push. With the flag off, web code still selects the column by name
nowhere; `GET /api/behaviors/alongside` answers `enabled: false`, and a linked Cadence for
Mac then shows no alongside surface. The Mac's own switch is the build variable
`VITE_CADENCE_ALONGSIDE`, which release and preview builds force empty
(`docs/DESKTOP_BUILD.md`). See `docs/DATA_MODEL.md`, "Alongside setting".

Since Ticket 364 the flag also selects the MCP contract edition and the export shape.
With it on, the MCP endpoint, its errors and Cadence chat's tool list speak contract
1.9.0 (`alongside` on Behaviors and Occurrences, optional on `create_behavior` and
`update_behavior`), and Full JSON, JSONL, CSV and BehaviorLog exports carry the answer,
in configuration history too; BehaviorLog import and restore read it. With it off they
serve contract 1.8.0 and the pre-364 export bytes for an account without an answer
(pinned by `tests/export-import-restore-alongside.test.ts`). An answered account's
flag-off export names the answer nowhere and leaves out revisions that changed only the
answer (`docs/EXPORT_FORMATS.md`). Turn it on only after migration
`20261125180000_alongside_mcp_and_portability.sql` is also on the database: it keeps
the answer in MCP write receipts and lets import and restore store it. Without it, an
MCP write would report the answer as null and an import or restore would drop it.
Clients cache `tools/list` for up to five minutes, so a flag change reaches them after
that. Turning the flag off strips `alongside` from replayed MCP results recorded while
it was on.

Since Ticket 359 the flag also selects the advisor readers' versions. With it on, the
Daily Brief estimate call is recipe 1.3 (it also returns the coarse Where guess), Chat's
prompt is `chat-1.8` and its timeline and Behavior reads carry `planning`, the advisor day
context carries `planning`, and the coach writes `coach-signals-6` (`coach-signals-5`
with the flag off; Ticket 372 moved the pair from 3 and 4). Turn it on only after
migration `20261125190000_advisor_estimate_where_guess_writer.sql` is also on the database:
without it the guess is never stored, so planning falls back to evidence or unknown. Turning
the flag on asks the estimate model once more for each cached Behavior (recipe 1.3 rows use
a new input hash); turning it off asks once more for recipe 1.2.

## MCP Apps trial flag (Ticket 376, D36)

`CADENCE_MCP_APPS` gates the MCP Apps trial on the hosted MCP endpoint. Only the exact
value `true` enables it; any other value or no value leaves `/mcp` as it was before
Ticket 376. Default: off. Server-only. It has no effect unless `CADENCE_MCP_ENABLED` is
also `true`. Leave it unset in Production until the marketing site overhaul (Ticket
246), Ticket 379 and the host acceptance in Ticket 378.

- **On.** `tools/list` ends with the transport tool `show_day`, the server declares
  `resources` and the `io.modelcontextprotocol/ui` extension, and `resources/list` and
  `resources/read` serve the one view `ui://cadence/day/v1.html`.
- **Off.** No tool, no resources capability and no resource method. `tools/list` is
  byte-identical to the published contract.
- **No migration.** The trial adds no table, column or function. Its activity rows use
  the operation labels `show_day`, `list_view_resources` and `read_view_resource` in the
  existing activity table.
- **Reads count.** Each `show_day` call and each resource request costs one read from
  the grant's 120-a-minute limit.
- **Rollback.** Unset the flag and redeploy or restart. The flag is read on every
  request. Clients cache `tools/list` for up to five minutes; a call to `show_day` in
  that window returns the tool error `invalid_input`, "Unknown Cadence tool name.".
- **Until Ticket 377 lands** the view is a static placeholder page.
- **Acceptance.** `npm run mcp:accept:protocol` expects `show_day` after the registry
  tools only when the server declares the extension.

Details: `docs/MCP_INTEGRATION.md`, section 17, and `docs/MCP_CONTRACT.md`, "MCP Apps
trial".

## iPhone push and associated domains (Ticket 409)

Server pieces for the future iPhone app (`docs/IOS_PLAN.md`). All are off: no variable
below is set anywhere, and nothing in the web or Mac app calls them. Default: off.
Server-only. No migration.

- **Associated domains.** `/.well-known/apple-app-site-association` returns 404 until
  `APPLE_IOS_TEAM_ID` (10 characters, for example `HK26VT477G`) and
  `APPLE_IOS_BUNDLE_ID` (`app.cadence.ios`) are both set and well formed. Then it returns
  `application/json`, cacheable for an hour, with `applinks` for the emailed sign-in link
  (`/login/confirm` with a `token_hash`) and `webcredentials` for the app ID
  `<Team ID>.<bundle ID>`. The route is outside the `proxy.ts` matcher, so it needs no
  session and never redirects. Changing the Team ID (an Organization Team ID later) is a
  variable change and a redeploy. Apple's CDN can take up to a day to pick up a change.
- **Live Activity pushes.** `lib/services/apns-live-activity.service.ts` sends start,
  update and end pushes through an injected HTTP/2 transport. It also needs
  `APPLE_APNS_KEY_ID`, `APPLE_APNS_PRIVATE_KEY` (the `.p8` file's contents; escaped `\n`
  line breaks are accepted) and `APPLE_APNS_ENVIRONMENT` (`sandbox` or `production`).
  With any of them blank or malformed it returns `not_configured` and sends nothing.
  The token registration validator is in `lib/services/apns-live-activity.types.ts`;
  no table or route stores registrations yet.
- **The `.p8` key.** The owner creates it in the Apple Developer account at iPhone
  activation; agents never create, request or download it. It is read from the
  environment on each send, never logged, written to disk or returned in a result.
  Never put the `.p8` file in the repository (`.gitignore` excludes `*.p8`).
  - Agent runs on the Mac and on the Linux server: the owner saves the key's contents in
    the **Cadence Agents** 1Password vault as an API Credential item `apns-auth-key`,
    key in the `credential` field. A run receives it for one child process only:

    ```bash
    npm run agent:secret -- --caller ticket-409 \
      --env APPLE_APNS_PRIVATE_KEY=apns-auth-key \
      -- <command>
    ```

    The wrapper reads the service-account token from the macOS Keychain on the Mac and
    from the mode-0600 token file under `~/.config/cadence-agent/` on Linux
    (`docs/qa/agent-secrets.md`, "Linux / dev server setup"). Check the item without
    reading it: `npm run agent:secret -- --check --env APPLE_APNS_PRIVATE_KEY=apns-auth-key`.
  - Hosted: the owner sets the five variables in the application project as sensitive
    values (`docs/VERCEL_WORKFLOW.md`, "Environment Variables"). Agents do not.
- **Generated Swift tokens.** `node scripts/generate-ios-tokens.mjs --out
  <path>/CadenceTokens.swift` writes design tokens from `packages/ui/tokens.css`;
  `--check <path>` exits 1 when that file is stale. No generated Swift file is committed.
- **Rollback.** Unset the variables and redeploy.

## Desktop implementation and release gates

Tickets 107–114 implement the macOS track in `docs/DESKTOP_BUILD.md`. Ticket 115
owns Apple-trusted distribution acceptance and is in progress. Tickets 116–122 implement optional
desktop account synchronization. Preserve unrelated working-tree edits and both
current deployments. Next.js stays at the repository root.

Use Node.js 24.x and the pinned desktop dependencies. Native builds also need
Rust, macOS/Xcode tooling, and the configured Apple Silicon target. Record
missing tools or credentials explicitly; do not report frontend builds or
browser mocks as macOS execution.

Desktop commands introduced by Ticket 108:

```bash
npm run desktop:dev
npm run desktop:dev:web
npm run desktop:build
npm run desktop:typecheck
npm run desktop:native:test
npm run desktop:native:build
```

`desktop:native:test` and `desktop:contract:test` run cargo through
`scripts/desktop-cargo.mjs` (Ticket 400). On macOS, and on Linux with cargo and the
Tauri libraries (`webkit2gtk-4.1`, `javascriptcoregtk-4.1`, `libsoup-3.0`), that is
the host's own cargo, unchanged. On any other Linux host it runs the same cargo command
in the Docker image `cadence-native-dependency-audit:1.100.1` (Rust 1.100.1 plus those
libraries) as the calling user, with no sudo: the repository is mounted at its own
path, so output lands in the usual `apps/desktop/src-tauri/target`, and cargo's registry
is cached in `~/.cache/cadence-desktop-cargo`. If the image is missing the script prints
the command that builds it from `scripts/desktop-cargo.Dockerfile`.
`CADENCE_DESKTOP_CARGO=native|container` forces a mode. Any other cargo command for the
crate: `npm run desktop:cargo -- test --lib` (the manifest is added).

The manifest is the root of a Cargo workspace (Ticket 407) that also holds
`crates/cadence-local-store` (the local SQLite store, no Tauri) and
`crates/cadence-local-store-ffi` (its C ABI). `desktop:native:test` passes
`--workspace`; for one crate, `npm run desktop:cargo -- test -p cadence-local-store`.
`npm run desktop:cargo -- tree -p cadence-local-store` must print no `tauri` package;
a native test enforces it. `rust-toolchain.toml` pins Rust 1.100.1 for every crate.
The non-macOS build links because `src/auth.rs` replaces the Keychain and browser functions with ones
that fail; the app itself ships only for macOS. Native code, Keychain and WKWebView
behaviour can only be verified on a Mac.

`desktop:build` verifies frontend output. `desktop:native:build` produces
an ad hoc signed development app with a bound bundle identity; it does not
satisfy Developer ID signing, notarization, or final-release gates. The local
signing config must not be used for final release builds. Ticket 113's separate
ad hoc preview procedure is recorded in `docs/DESKTOP_RELEASE.md`.
For installed testing on the owner's Macs, `release.mjs dev-build` and
`install-dev-build.mjs` build and install Developer ID signed, unnotarized apps; see
`docs/DESKTOP_RELEASE.md`, "Dev-signed builds".
`desktop:dev:web` exposes the
developer bench without claiming native APIs work in a browser. For Codex local QA, select the first free port
in 4321–4330 and bind loopback. Never let the server choose outside that pool.
Open a Codex browser session scoped to the selected origin.

Run the standard repository checks, `npm run interactions:check`,
`npm run design-system:check`, `npm run marketing:check`, and
`npm run marketing:build` throughout the track. The strict
`npm run desktop:parity:check` must fail until applicable interactions have
implementation and required evidence. It now passes all 64 applicable desktop
interactions; structural success alone does not satisfy Ticket 115.
Preview candidate-building checks must be separate from updater acceptance that
requires those candidates. Do not falsify registry evidence or relax production
release checks to build a preview.

`preview-build` also requires `VITE_SUPABASE_URL` plus either
`VITE_SUPABASE_PUBLISHABLE_KEY` or the legacy `VITE_SUPABASE_ANON_KEY`.
The URL must use HTTPS, and the key must be public. The release preflight rejects
missing configuration, service-role keys, and secret-key formats before Tauri runs.
Release tooling runs the desktop frontend build with the reviewed environment,
disables Tauri's nested frontend build, and verifies both public values exist in
the fresh frontend output before Tauri runs. Native staged-app configured-state
acceptance remains the packaging and runtime gate.
Production `check` and `build` also require public `VITE_CALENDAR_BROKER_ORIGIN`.
Calendar, Daily Brief, and Travel share this origin; use `https://app.cadence-me.com`.
Production preflight rejects credentials, paths, queries, fragments, and origins
without an exact reviewed native CSP `connect-src` entry. Fresh frontend output
must contain the configured origin before Tauri runs. Build reports record public
variable names and presence without values; this does not prove installed acceptance.
Preview and local builds may omit the broker origin. Both CSP policies retain
the legacy broker and allow the current production origin without arbitrary widening.
Ad hoc preview builds also select the legacy macOS login-Keychain path and fail
verification when its compiled marker is absent. Production candidates do not
inherit this preview-only flag and retain the Data Protection Keychain path.

Tickets 118–122 may require Supabase auth configuration, migrations, and hosted
RLS verification. Follow `docs/SUPABASE_WORKFLOW.md`. Do not change hosted auth,
schema, or deployments without explicit owner authorization. Ticket 122 must
upgrade an older installed desktop version through the real updater after a
protected database backup; unit migration tests do not replace that gate.

Run real adapter contracts separately from the default test suite:

```bash
npm run desktop:contract:test
SUPABASE_TELEMETRY_DISABLED=1 CADENCE_SUPABASE_CONTRACT=1 npx vitest run tests/behavior-store-supabase.contract.test.ts
```

On Linux without `tzdata-legacy`, `desktop:contract:test` runs vitest through
`scripts/legacy-zoneinfo.mjs`, which points `TZDIR` at `.local/zoneinfo`, a copy of the
system zoneinfo with every link from its `tzdata.zi` (for example `Asia/Calcutta`). When
the system already has those names, nothing changes.

The Supabase contract accepts only the isolated local API on port 55321. It
captures local CLI credentials internally, uses ordinary sessions for domain
operations, and limits admin access to synthetic account setup and cleanup.
It compares shared Behavior and portability plans with the production SQL
adapter. Never point it at hosted data. Do not accept request timeouts as proof
of rollback: deterministic stale writes must return application conflicts.

### Multi-device sync chaos simulator (Ticket 395)

`tests/sync-chaos.sim.test.ts` runs two real `local-store-contract` SQLite stores
(Mac A and Mac B) and the web services against one account on a local Supabase
stack with every migration applied. Each seed plays seven simulated days of
random edits, offline periods, timezone changes, routine and slot edits, time
tracking, Hevy completions, BehaviorLog restores, crashes and failed requests,
then lets both Macs synchronize until they settle. A seed passes when nothing
stalled or deadlocked, no foreign-key, unknown-field, casing or constraint error
appeared, and both Macs and Postgres hold the same rows. Files named
`*.sim.test.ts` (the simulator and the `tests/sync-known-bugs.*.sim.test.ts`
repros) are excluded from `npm run test` unless `CADENCE_SYNC_CHAOS=1`.

1. Start a local stack with every migration applied whose API accepts HS256 tokens
   signed with its `JWT_SECRET` (the simulator mints its own sessions). The
   `npm run local` stack does not serve the simulator: it signs with a generated ES256
   key and rejects those tokens. Start a second copy of the default configuration with
   its own `project_id` and ports in a copied `config.toml`, behind a copy of
   `scripts/supabase-docker-proxy.mjs` that names that project. Every published binding
   must show `127.0.0.1`. Never reset or stop a stack another session uses.
2. Build the contract binary: `npm run desktop:cargo -- build --features
   contract-harness --bin local-store-contract`. On Linux without the Tauri libraries
   this builds in Docker (see "Desktop commands" above); it lands in
   `apps/desktop/src-tauri/target/debug/local-store-contract`.
3. Export, without printing them, `CADENCE_SYNC_CHAOS=1`,
   `CADENCE_LOCAL_SUPABASE_URL` (`API_URL` from `supabase status -o env` in that
   stack's workdir, loopback only), `CADENCE_LOCAL_SUPABASE_SERVICE_KEY`
   (`SERVICE_ROLE_KEY`), `CADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY` (`PUBLISHABLE_KEY`),
   `CADENCE_LOCAL_SUPABASE_JWT_SECRET` (`JWT_SECRET`) and, for Hevy completions,
   `CADENCE_LOCAL_SUPABASE_DB_CONTAINER` (the stack's `supabase_db_…` container).
   Keeping them in a mode-0600 file outside the repository and loading it with
   `set -a; . <file>; set +a` is the simplest way. `CADENCE_SQLITE_CONTRACT_BINARY`
   overrides the binary path. `npm run sync:chaos` refuses to start, naming what is
   missing, when a stack variable is absent.
   Node stores `Asia/Kolkata` as `Asia/Calcutta`, a backward-compatible name that macOS
   ships and Linux keeps in `tzdata-legacy`. When the system zoneinfo lacks it,
   `sync:chaos` points `TZDIR` at `.local/zoneinfo` (built by
   `scripts/legacy-zoneinfo.mjs`, no sudo). A replay through `npx vitest` needs
   `node scripts/legacy-zoneinfo.mjs -- npx vitest …` for the same effect.
4. Run `npm run sync:chaos` (seeds 0–499 in 6 shards, `--mode delta` by default) or
   `npm run sync:chaos -- --seeds 0-47 --shards 4`. `--mode delta | full | both` selects
   delta-first rounds (with design §7 delta faults and per-step I1/I2 checks), full-only
   rounds, or both back-to-back with end-state comparison (`CADENCE_SYNC_CHAOS_MODE` for
   direct `vitest` runs, including `tests/sync-known-bugs.*.sim.test.ts` and
   `tests/sync-delta-scenarios.sim.test.ts`). It prints the failures grouped
   by signature and writes `summary.jsonl` and one trace per failing seed under
   `.local/sync-chaos/`. It exits 0 only when every seed ran and converged; it lists
   seeds that wrote no result, which means a shard crashed or was stopped. A seed
   whose request the server never answers within 20 s ends there as a stall. Replay one seed with
   `CADENCE_SYNC_CHAOS_SEEDS=17 CADENCE_SYNC_CHAOS_TRACE=all CADENCE_SYNC_CHAOS_OUT=<dir> node scripts/legacy-zoneinfo.mjs -- npx vitest run tests/sync-chaos.sim.test.ts`;
   `CADENCE_SYNC_CHAOS_TODAY=<date>` pins the day a campaign ran.

On Linux, after the stack is up and its variables are in a file, the whole sequence is:

```bash
npm run desktop:cargo -- build --features contract-harness --bin local-store-contract
set -a; . ~/.config/cadence/sync-chaos.env; set +a   # your file; values never printed
CADENCE_SYNC_CHAOS=1 npm run sync:chaos -- --seeds 0-3 --shards 2
```

Each seed creates and deletes its own synthetic user. The simulator never resets
the database. The `tests/sync-known-bugs.*` files pin each defect the simulator
found, at its current faulty outcome; a fix changes the test it fixes.

Before broad extraction, verify persistent SQLite writes, atomic rollback,
native scheduling/cancellation, notification activation, and restart behavior.
The first production release, 0.1.3, verified the shared local-Supabase/real-SQLite
contract suite, full tracking parity, offline launch, actual WKWebView rendering,
upgrade preservation, and accurate verified native reminder coverage. Later releases
follow `docs/DESKTOP_RELEASE.md`, "Release acceptance": four checks on every release,
including the real updater when the SQLite schema changes, and area checks only when
the release changes that area's files. Publication follows "Publication" in the same
file and changes no marketing source.

Native reminders target the next 30 days and prioritize nearest eligible
reminders. The owner accepted a clearly displayed OS-limited horizon on
2026-08-30. Read pending requests back from the OS and verify contiguous
coverage before the first missing intended request. Display the actual
scheduled-through date/time and clearly disclose shorter or unverified
coverage. Successful callbacks and the furthest retained request are not proof.
Do not assume the observed 100-request retention is a universal cap.

Reconcile on launch, resume, local day change, and relevant mutations. Exercise
permission denial, cancellation, sleep/resume, fully quit delivery, activation,
and OS limits. Shorter verified coverage may pass; inaccurate coverage fails.
Do not silently truncate the schedule or install a background helper. Native
activation proof before broad extraction and every other release gate remain
required; the horizon decision does not complete Ticket 108.

Keep signing/updater credentials out of source, logs, and browser code. Ticket
113's ad hoc Apple Silicon preview and updater acceptance are complete. Ticket
115 owns Apple Developer Program access, Developer ID signing, notarization,
stapled app/DMG verification, quarantined notarized-DMG Gatekeeper acceptance,
and installed acceptance on the current Apple Silicon host. The owner deferred
macOS 14 runtime acceptance without changing the declared and compiled minimum.
Record the candidate's exact tested macOS version and build. See
`docs/DESKTOP_RELEASE.md`.

The owner authorized Cadence distribution of the six exact asset hashes in
`docs/qa/2026-08-30-desktop-asset-provenance.md`. Keep MIT exclusions, reserved
marks, and third-party notices unchanged. The approved preview feed is public.
Any production publication, uploads, hosted migrations, deployments, and
provider changes remain separate explicit actions. Ticket 106
legal/public-registration gates passed under the completion attestation above.

## Ticket 104 security inbox follow-up

Read-only inspection on 2026-09-04 confirmed the prior synthetic message
reached a filtered folder. The root cause is not verified because provider
diagnostics require operator access. No filtering rule has changed. Keep
provider diagnostics and configuration details in private operator notes.

The repository owner owns review of Inbox, Junk/Spam, and quarantine
each business day, plus immediate review after any authorized route test.
Keep malware and spam filtering enabled. Provider access and one separately
authorized harmless test remain required for Ticket 104 acceptance. The prior
Ticket 099 message does not substitute for a new test.

## Ticket 105 browser-push compatibility exception

PR #218 upgrades web-push from 3.6.7 to 4.0.0. The older version used legacy
`url.parse()` for VAPID audiences and HTTPS requests, producing DEP0169 on Node
24. Version 4 uses WHATWG `URL` and preserves the named `sendNotification` and
`WebPushError` APIs used by Cadence. Its ESM package also loads from the real
package regression test's `require()` on the supported Node 24 runtime.
Do not patch node_modules, suppress warnings, or replace the push provider.

For later dependency upgrades, run
`npx vitest run tests/web-push-compatibility.test.ts tests/web-push-subject.test.ts tests/reminder.service.test.ts`,
then the full release checks and an authorized Preview deployment. The real
package test uses generated synthetic keys and a fake HTTPS transport. It
checks encryption, VAPID, endpoint/query preservation, TTL, and successful
response handling without network traffic. It rejects every Node deprecation,
including a reintroduced DEP0169. A real push send requires separate authorization.

## Note shortcut rollout (Tickets 126–128)

Deterministic matching uses the owned database only and needs no external model.
Keep all provider calls disabled until Ticket 126's synthetic evaluation and
provider/privacy go decision are documented. Cloud consent cannot synchronize.
Do not log Notes, shortcut text, evidence hashes, provider payloads, or account IDs.
Record aggregate synthetic checks and sanitized failures only.

Ticket 305 adds `20261110153050_allow_default_on_note_shortcuts.sql` (commit gate
only) and `20261110170000_turn_on_note_shortcuts_once.sql` (a once-only data change
that turns stored global off switches on; not additive), plus SQLite migration 0022.
Web code that matches after a save needs the first migration on the hosted database
before it deploys. Fixture: `tests/sql/ticket-305-note-shortcuts-default-on.sql`.

Apply tracked Postgres and SQLite migrations with the normal local replay,
ownership, rollback, backup, and old-client compatibility checks. Hosted migration,
deployment, distribution, new provider access, and spending beyond authorization
remain explicit gates. Marketing/privacy copy must state the actual provider,
training use, retention/deletion limits, data sent, device-specific consent,
revocation, and fallback before cloud analysis becomes available.

## Google Calendar connector operation (Tickets 134–137)

Local implementation does not authorize provider setup, live-account access, hosted
migration, deployment, or desktop distribution. Keep the connector unavailable
until those gates pass. Use a separate Google Cloud project from Supabase sign-in.
Request only OpenID and the Calendar-list/events read-only scopes documented in
`docs/qa/google-calendar-capabilities.md`. Exact scope validation rejects broader
grants. Complete the provider's sensitive-scope verification before public use.

Server environment names: `GOOGLE_CALENDAR_CLIENT_ID`,
`GOOGLE_CALENDAR_CLIENT_SECRET`, `GOOGLE_CALENDAR_CALLBACK_URL`,
`GOOGLE_CALENDAR_ENCRYPTION_KEY` (canonical base64, 32 bytes),
`GOOGLE_CALENDAR_KEY_ID`, and optional `GOOGLE_CALENDAR_DECRYPTION_KEYS`
(JSON map of prior key IDs to canonical base64 keys). The callback must use the
configured HTTPS `/auth/google-calendar/callback` path. Desktop uses only public
`VITE_CALENDAR_BROKER_ORIGIN`; it never packages these server secrets. Since Ticket
307, Daily Brief reads this connection's selected calendars when the one
connected-sources choice covers Google Calendar.

Hevy, Outlook, and iCloud credentials (Ticket 235) use a separate server-only
keyring: `CONNECTOR_CREDENTIAL_ENCRYPTION_KEY` (canonical base64, 32 bytes),
`CONNECTOR_CREDENTIAL_KEY_ID`, and optional `CONNECTOR_CREDENTIAL_DECRYPTION_KEYS`.
Never reuse the Google key. Missing configuration reports `not_configured`. The
same rotation rules below apply.

Outlook Calendar (Ticket 237) adds server-only `OUTLOOK_CALENDAR_CLIENT_ID` (the
Entra application GUID), `OUTLOOK_CALENDAR_CLIENT_SECRET`, and
`OUTLOOK_CALENDAR_CALLBACK_URL` (exact HTTPS `/auth/outlook-calendar/callback`,
on the same host as the web session).

App registration steps (owner-run, not authorized in local work):

1. Register one multitenant app that also accepts personal Microsoft accounts
   (authority `common`), with the exact web redirect URI above.
2. Under API permissions, keep only the delegated Microsoft Graph
   `Calendars.Read` permission (Ticket 242). Remove the default `User.Read` that the
   portal adds to new registrations. Add no application permissions and no
   `Calendars.ReadBasic`, write, shared-calendar, `profile`, or `email` permission.
   Graph rejects personal-account tokens that carry only `Calendars.ReadBasic`
   (401, empty body), so that permission cannot serve personal accounts.
3. Create a client secret and store it only in the server environment.

The token check refuses any present Graph permission other than
`Calendars.Read`, so a leftover `User.Read` makes every connect fail as
`consent_denied`. Microsoft echoes an earlier `Calendars.ReadBasic` consent next to
`Calendars.Read` (live, October 22, 2026); because it is a subset of `Calendars.Read`,
it is accepted only alongside it, and a `Calendars.ReadBasic`-only grant is refused. A connection created before Ticket 242 with only
`Calendars.ReadBasic` moves to `reconnect_required` on its next read; the user
reconnects and grants `Calendars.Read`. `Calendars.Read` allows reading event
details, so data minimization is in the adapter: every Graph request, including
provider next links, selects only contract fields and never bodies, attachments, or
extensions. An omitted `scope` in the token response is accepted because
Microsoft documents that it then covers the requested scopes. Status reports `not_configured` until both these values and the
connector keyring are present. Disconnect deletes Cadence's sealed refresh token
only. Microsoft documents no app-side revocation for these scopes, so Settings
must send users to their Microsoft account or My Apps permissions page. Publisher
verification and per-tenant consent policy remain release gates. Local
implementation does not authorize app registration or live-account access.

For key rotation, retain old decrypt keys while credentials use those key IDs.
This includes the Apple refresh tokens in
`cadence_calendar_private.apple_sign_in_tokens` (Ticket 333), sealed with the same
connector key: a row is resealed only when that person signs in with Apple again, so
check the key ID prefix of `sealed_refresh_token` before removing an old key.
New consent seals with the current key. Remove an old key only after every
connection using it reconnects or disconnects. Missing keys fail closed and
require reconnect. Never print configuration values or provider payloads.

Global disconnect fences new reads and deletes stored credentials before attempting
Google revocation. A revocation outage leaves a factual warning to remove the grant
in Google Account settings. Other devices clear content on their next connector
check. Account deletion captures revocation work without changing the Calendar connection,
then attempts revocation only after Auth deletion succeeds. Failed Auth deletion
preserves the connection; provider outages do not block completed deletion.
The private credential row cascades with the Auth user. Ordinary web sign-out
retains the global connection; desktop sign-out clears the local event cache.

Hosted ciphertext can exist in infrastructure backups under the existing retention
policy. Cadence exports, account synchronization, and user-created desktop backups
exclude credentials and cached events. Test the local SQL contract before any hosted
rollout. The combined release ledger remains `docs/qa/day-progress-release.md`.

## Connector expansion acceptance and operation (Tickets 233–241)

Tickets 233–241 have independent local source/synthetic approval.
`docs/status/archive/2026-10.md`, under "Owner-run live acceptance — October 19, 2026",
records the later authorized provider tests.
Those tests do not establish installed-desktop, hosted-deployment or public-release
acceptance. Repository review alone does not authorize real provider reads,
publication, deployment, or hosted configuration changes.

Outlook uses only delegated `Calendars.Read` plus identity/offline scopes
(Ticket 242), with explicit field selection. One personal account and one
home-tenant work/school account (per-user consent) passed live on 2026-10-22.
Cross-tenant behavior and publisher verification remain release gates. Hevy
requires Pro. Its key has no documented read-only scope;
the adapter permits only account verification, count and workout-list GETs.
A today-only read still scans global history, up to 500 workouts/50 pages.
Larger accounts return incomplete without workout page reads. Stable before/after
counts and page counts mean no detected change, not an atomic snapshot.
Concurrent changes may escape detection. Cadence discards workout detail fields;
only timing reaches Timeline or separately authorized Daily Brief.

iCloud uses hosted CalDAV with sealed Apple Account email and app-specific
password. That password is broader than Calendar. The owner accepted hosted
custody on 2026-10-19; release remains a separate gate. The recorded local live test
covered discovery, server-expanded recurrence, all-day and cross-zone events.
Installed and deployed acceptance remain unverified. Unsupported recurrence/timezones
are quarantined as incomplete; they do not prove an empty calendar. No EventKit
or local-only Mac Calendar access is implemented.

Each source has a separate default-off Daily Brief disclosure. Generation and
calendar-selection changes require renewed permission. Disablement and older
client preference saves revoke the new choices. Only current, disclosed timing
can reach the model; raw provider details and credentials cannot. Source failures
never change manual Behavior status. Travel routes Outlook and iCloud events with a
location under the Google rules since Ticket 283; the Daily Brief read never asks for
locations. Existing
production brief retention remains unchanged: no prompt/text history in Cadence,
bounded operational metadata, `store:false` with provider retention still possible.

Credentials remain sealed in the hosted private schema. Web snapshots stay in
memory; desktop uses disposable per-source caches outside tracking exports,
account synchronization and user-created backups. Infrastructure backups can
retain ciphertext under the existing seven-day policy. Failed/incomplete reads
may retain stale complete snapshots; offline clients learn of remote removal
when they next check. Desktop sign-out/account switch clears local caches.
Disconnect and successful Auth deletion remove live credentials but do not revoke
Microsoft, Apple or Hevy access. Direct users to Microsoft app permissions/My Apps,
Apple app-specific-password revocation, or Hevy key removal/regeneration.

Reuse unchanged lifecycle/disclosure migration evidence and native unit-test
results from the shared PR Context. Main's #110 fix for the inherited
`tests/sql/behavior-end-date-lifecycle-smoke.sql:138` test failure is included in
the reviewed PR stack. Repeat the migration smoke suite in a disposable local
database before hosted rollout.
Full-suite desktop-release-acceptance tests have intermittently exceeded their
unchanged five-second timeout, then passed unchanged. No base-SHA CI link proves
the cause of that timing observation. Never reset retained `habit-tracking-app`.
Ticket 241 evidence lives in the workspace task and shared PR Context notes.
Local disclosure edits do not supersede release approval for published notices.

## Public Calendar verification execution (Tickets 138–141)

The 2026-09-17 continuation used the owner-selected Cloudflare dashboard.
The empty Cadence zone now has two DNS-only Vercel A records and Google's TXT
challenge. Both domains return HTTPS 200; Search Console confirmed ownership
for Identity Scaffolding. Nameservers, unrelated zones, and old aliases remain.
Exact records, callback inventory, isolated release provenance, and rollback
are in `VERCEL_WORKFLOW.md#authorized-dashboard-continuation-2026-09-17`.
The CLI wrapper remains unlinked because no Cloudflare token was created.

Supabase retains every old redirect and adds the exact new `/auth/callback`.
Its Site URL is now `https://app.cadence-me.com`. The separate Calendar client
retains the legacy callback and adds the exact new callback. Its authorized
domains retain legacy entries and add verified `cadence-me.com`. The owner
confirmed production-audience expansion on September 17; Google reports In
production. Google verified and published the consent name `Cadence` after an
app-name/homepage mismatch correction. The September 20 check confirms Calendar
data access and the sensitive events-readonly scope are verified. Post-approval
web/native consent smoke checks remain outstanding; rollout gates remain. The owner retained `info@identityscaffolding.com` as support/developer
inbox and named Emiliano Bache Rodriguez as its human monitor. The replacement verified-brand video is Unlisted at
https://youtu.be/vUi5s2B51Uo. Google accepted the data-access submission on
September 18, 2026 at 10:52 EDT; approval was observed September 20. Daily 09:00 local
Verification Center follow-up is active in the existing task; it reports meaningful
changes only. Emiliano remains responsible for the inbox. The isolated releases are promoted; production IDs,
post-promotion public checks, and rollback are recorded in release QA.

Calendar domain migration adds optional server setting
`GOOGLE_CALENDAR_LEGACY_CALLBACK_URL`. Keep primary and legacy exact callbacks
registered on the same Calendar OAuth client during the transition. The routes
select the configured callback matching their request origin, preserving web
cookies and installed broker compatibility. Encryption settings and scopes do
not change. Unknown request origins fail before provider access. Deploy and
smoke-test both origins before treating this local regression evidence as live
acceptance. Keep the sign-in project separate.

Ticket 139 adds a September 17 Privacy revision after the approved August 31
baseline. The earlier approval still applies to its original text. The recorded
September 17 review scope covers the Optional Google Calendar section,
provider-table corrections,
Calendar retention rows, and Limited Use disclosure/link. The owner approved
that text and recorded scope for publication on September 17. This owner decision
supersedes the separate new-review publication blocker; it is not an independent
legal review. The August 31 approval remains unchanged. Domain, deployment,
technical acceptance, and Google review gates still apply.
Homepage and FAQ now publicly describe pending Calendar review after the
production-audience change. Repository user-guide copy matches that state;
production status is not approval.
Canonical Privacy, Terms, and Trust remain on app routes. Ticket 139 is
complete after public publication and saved Google link verification. No Terms
revision or marketing legal-page duplicate was needed.

The timed recording script, scope justifications, playback checklist, and
submission fields live in `qa/google-calendar-capabilities.md`. Record actual
English web/native flows only after final domains, disclosures, and callback
smoke checks pass. The owner approved a dedicated Gmail identity for demonstration
and ongoing Cadence tests. Use only a known name and harmless test calendars/events.
Do not invent personal details or reuse a password. A human must choose the
password, complete verification, and accept account terms. Identify the destination
YouTube channel before any unlisted upload. A script does not complete Ticket 140,
and Testing or submission does not complete Ticket 141. Keep Google’s approval
separate from Ticket 137 technical acceptance and Ticket 115 Apple trust.

## In-app daily briefing planning (Tickets 145–148)

The September 20 owner correction places Cadence Daily Brief in the existing
Timeline horse's text bubble. Read `docs/plans/first-external-consumer.md` and
`docs/DECISIONS.md` before continuing. The old filename is retained for links;
the external consumer, delegated OAuth, second login and prewritten-summary
approval assumptions are superseded.

Ticket 146 reopens completion-history inputs and first-party fencing. Ticket 147
uses existing sign-in for bounded server generation with OpenAI `gpt-5.6-luna`.
Keep a small provider-neutral facts/result boundary and one server adapter.
Ticket 148 implements automatic daily opening, dismiss/ignore/retry behavior and
web/linked-desktop acceptance. Recommendations cannot execute changes.

Model-data disclosure is separate from ordinary Calendar display permission.
Verify actual model access, server secret custody, retention/deletion, Google
onward-use requirements and exact live-test authority before real-data testing.
Do not put keys or app sessions in prompts or client bundles. Do not ask users
to approve a generated briefing as a prerequisite to reading it.

### Existing September 19 implementation

The old endpoint still denies every credential. Do not enable delegated access;
Ticket 147 explicitly retires or repurposes that adapter. The read service,
private admission metadata, SQL checks and synthetic consumer are dated evidence
in `qa/advisor-read-only.md`. `qa/advisor-auth-isolation.md` documents a historical
external-token risk, not a current first-party implementation blocker.
### Implemented generation and operational lifecycle

`POST /api/advisor/brief` uses existing web/desktop authentication and strict live
session RPCs. `GET/PUT /api/advisor/preferences` manage explicit model-data controls.
Enablement defaults off. The server reads `OPENAI_API_KEY`; clients receive no key.
The old GET remains a permanently disabled compatibility boundary. The former
external consumer module now implements provider-neutral internal generation.

OpenAI `gpt-5.6-luna` uses Responses with `store:false`, no background execution,
no tools, strict JSON output and a 2,000-token output budget. Response parsing caps
bytes at 64 KiB and briefing text at 2,000 characters. Read/model phases each cap
at 30 seconds; the entire generation attempt caps at 60 seconds. Source and
session/disclosure fences run before submission and delivery. Context expires
within five minutes or at local midnight; the UI removes expired text.

Cadence retains no prompt or briefing history. Private operational rows retain
current preferences, at most eight latest installation attempts and six start
timestamps. Disablement clears attempts; account deletion cascades all metadata.
Browser storage holds only an installation ID and presentation metadata. Memory
may reuse a pending result, but never persist generated text. Provider retention
still applies: `store:false` does not promise zero abuse-monitoring or prompt-cache
retention. See [OpenAI data controls](https://developers.openai.com/api/docs/guides/your-data).

The owner approved reuse of the existing key. A synthetic-only Luna request passed
with the production adapter. No real account/Calendar data was sent. Hosted migration
push, production key configuration, real-data acceptance and installed desktop
acceptance remain separate recorded deployment checks. Do not publish an AI claim
until those checks pass. Disable through Settings or remove the server key to roll
back generation without affecting tracking or Calendar event records.

## Internal briefing workbench (Tickets 151–155)

Open `/design-system?preview=briefing-workbench` on the selected loopback development
port. Compare opens first; Days supports chronological review, and Saved reviews
holds local cases and exact prose feedback. Opening controls never invokes a model.
A new comparison captures one snapshot for A/B. Historical exploration performs
explicit no-model reads. Save one selected day before running it. Captured inputs
preserve their original clock; current reads of past dates are Retrospective.
Unsupported reconstruction remains unavailable. Per-source coverage explains gaps,
late changes, unknown duration and missing historical Note/reminder state.

The workbench reserves provider calls before generation. The process-wide hourly
ceiling defaults to 100 (`CADENCE_BRIEFING_BENCH_CALL_LIMIT`, 1–100), replacing the
old six-comparison limit. At most two provider calls execute concurrently across
tabs. Every dispatch counts, including rejection, failure and dispatched cancellation.
Undispatched cancellation releases its reservation. Calls, tokens and price remain
different measures; unavailable provider usage is reported as unavailable.
Production admission remains separate. Restarting the process resets this local budget.

Days requires a no-model chronological plan before generation. Warm-up is explicit
(empty in the UI); simulation assumes selected tips were delivered. Actual sequence
history retains only successful tips and never writes production tip history.
Diagnostic previews bypass cross-lane ranking/cooldown, preserve evidence and consent
checks, and remain separate from complete daily-brief quality review. Retry creates
a new attempt. Cancel stops queued work, preserves completed output, and claims no
provider refund. Saved runs persist; unsaved sequence output remains inspectable in
process memory for one hour. Private browser state clears on account/consent changes.

My account uses existing sign-in and Daily Brief disclosure. Optional Calendar reads
also require current disclosure, connection and selection. Past Calendar is a separate
explicit request and remains Retrospective; it never activates the historical
Calendar-pattern lane. Current owner, source access and retained Behavior access
are checked before transmissions. Live time controls auth/expiry/cancellation;
replay time controls evaluation only. Local-only and unsynced desktop data are absent.
The owner runs private comparisons personally; agents do not run them.

Cases, candidates, runs, feedback and reports live under `.local/briefing-bench/`
with owner-only permissions and 30-day retention enforced on access. Inputs above
the capture cap become Review only or fail an explicit historical save. Old cases
remain readable. Individual cases support deletion. Review packets and sequence
reports stay local; never commit private case text or identifiers.

The preset data lives in `packages/core/src/data/briefing-presets.json`.
`activeBriefingConfig()` in `lib/services/briefing-pipeline.ts` selects the default.
Drafts, simulations, feedback and lane previews never promote a preset. Ticket 184
requires owner-set criteria and explicit comparison acceptance before promotion.
Ticket 185 is a separate stored-production-brief proposal, not this local case store.

Catalog summaries are original paraphrases with source dates and limitations in
`packages/core/src/data/briefing-references.json`. Review the original source before
changing a summary; bump its revision and catalog version. Mark a withdrawn source
`withdrawn`; selection reports an omission and cannot validate a citation to it.
Reference text is untrusted. A valid ID proves provenance, not evidential support.

Open **Glossary: statuses and settings** for searchable contract definitions.
`docs/ontology/briefing-workbench.json` gives each term a stable ID, its owning code
symbols and related terms. Definitions explain runtime contracts; they do not replace
the types, validators or resolvers. Preserve term IDs when wording changes. Update
the ontology with contract changes; `tests/briefing-pipeline.test.ts` checks coverage
and trace targets. A glossary fragment such as `#briefing-term-config.tone` opens
the definition directly.

Open **Preset and reference documents** to inspect and download the exact JSON used
by the pipeline. Copy a file path into any editor, or use the VS Code link when
installed. These are repository documents, separate from browser drafts. Editing
`cadence-default` changes the local daily configuration after reload; it still needs
ordinary review and deployment for hosted promotion. Reference edits must retain
unique IDs, valid dates, HTTPS sources, provenance and limitations. Bump the entry
revision and catalog version. Reference kinds and statuses are validated on import.
After editing, run `npm run test -- tests/briefing-config.test.ts tests/advice-library.test.ts tests/briefing-pipeline.test.ts`,
then reload the workbench. Viewing documents never captures account context or
generates a comparison. Original-source links open only when explicitly clicked.

Rollback: restore the reviewed `cadence-default` entry from this change, including
empty referenceIds and movableBehaviorRefs. For full feature rollback, use the
existing Daily Brief disablement. Never reset admission/dismissal metadata to force
regeneration. Hosted deployment, real-data and installed linked/offline desktop
acceptance remain separate under Tickets 147–148 and 155. See
`docs/qa/briefing-workbench.md` for source and synthetic evidence.


## Daily Brief recipe configuration (Tickets 156–158)

Daily Brief (`daily_brief`, recipe 1.0) is the only supported recipe. Configuration
1.2 binds context choices, presentation, references and planning to that recipe.
The exact legacy 1.0 shape migrates to Daily Brief with its existing history and
Calendar choices. Saved drafts retain their storage key and normalize on load.
Unknown recipes, recipe versions, configuration versions and extra fields fail
validation. Exported configurations use 1.2. Selecting a recipe grants no access.

The repository default excludes completion-history counts from the model. Explicit
controls independently select completion history, recorded elapsed totals, historical
average duration and configured default duration. Actual finish timestamps remain unavailable; historical marking times are independently selectable under configuration 1.2.
manual status-update timestamps are not actual finish times. Duration preference and
fallback are explicit. A selected average can use eligible server-side history even
when raw totals/counts are excluded. The 90-complete-day estimate window and three
positive, stopped Completed Occurrence minimum remain. Shorter history scope filters
selected raw elapsed totals and completion counts before serialization.

The private inspector returns only selected model facts, input decisions and planner
evidence. It never returns the internal planner context or excluded raw duration
candidates. Recipe, configuration, source and policy revisions fence pending results.
Policy 2.1 suppresses completion/adherence recaps and raw diagnostics in prose. It
permits practical uncertainty only for a specific recommendation and cannot infer
availability or a fit from absent sources. Existing access and explicit-run rules
remain; agents do not run My account comparisons. Ticket 161 owns model-quality and
rollout review. Authored synthetic examples live in `docs/qa/briefing-workbench.md`.


## Travel rollout and rollback (Tickets 162–165)

Travel remains unavailable unless `CADENCE_TRAVEL_PROVIDER_CLEARANCE=approved`
and a restricted `GOOGLE_MAPS_SERVER_API_KEY` are configured on the server.
Do not set these until the operator gates in `qa/travel-release.md` pass.
Apply both tracked travel migrations and deploy matching web/desktop sync contracts
as one reviewed rollout. Older desktop clients must update before account sync.
No release version or hosted rollout has been verified for this work.

The repository bounds admission to 24 owner-local-day admissions and 100 UTC-day recomputations. Rejected attempts do not count.
Each request covers at most eight route legs, two concurrent route calls, one transient
retry and 45 seconds of provider work. Geocoding and driving refinement also consume
provider billable calls; the request counter is not a monetary spending cap.
Configure provider quotas and a reviewed budget before enabling the gate.

Ticket 308's Home lookup (`POST /api/travel/home-lookup`) uses the same clearance and
credentials. Locally the Geocoding v3 key serves reverse geocoding unchanged. Hosted calls
use Geocoding v4 `GeocodeLocation`, which has its own Google quota; check that quota and that
the `cadence-travel` token's `cloud-platform` scope is accepted before the first hosted
lookup (not verified on November 10, 2026). Each lookup reserves US$0.005 under the monthly
travel ceiling after a five-per-hour account limit. No new environment variable.

Rollback first removes the clearance flag. Foreground clients clear transient evidence
when they refresh, lose focus, go offline or reach their five-minute expiry.
User-authored locations and tracking remain intact. Do not roll back the additive
schema while newer desktop clients can synchronize. Travel never resets Daily Brief
admission or dismissal. Ticket 219 limits travel facts in model input to the
conclusions-only regime in `docs/TICKETS.md`; never durations or times.

## Travel conclusions signing secret (Ticket 219 Option A)

`TRAVEL_CONCLUSIONS_SIGNING_SECRET` is a server-only HMAC key. `POST /api/travel/routes`
signs Cadence's own conclusions for a one-day view with it. That means yes/no fits,
trips, unknowns and weather rule conclusions; no durations or times. The Daily Brief
request returns that token unchanged, and the server verifies the signature, owner,
local date, expiry and current stored travel inputs before using it.

- Without the secret, routes issue no token and every brief reports trip and weather
  facts as `not_supplied`. Briefs never fail because of a token.
- Generate at least 32 random characters, for example `openssl rand -base64 48`.
  Never prefix it with `NEXT_PUBLIC_` or `VITE_`. Never put it in desktop builds,
  logs, exports, tickets or chat.
- Provisioning in Vercel (Production and Preview, sensitive) is an owner-gated rollout
  step. Redeploy after setting it.
- Rotation: move the current value to `TRAVEL_CONCLUSIONS_SIGNING_SECRET_PREVIOUS`, set
  a new current value and redeploy. Remove the previous value after the longest view
  expiry has passed; route views expire within minutes. The previous key only
  verifies; it never signs, and it never works without a current key.
- Rollback: remove the secret. Clients keep working and briefs omit trip facts.
- Local testing: put a generated value only in git-ignored `.env.development.local`.
  Tests use inline test-only values.

## Daily Brief device-model mode (Ticket 298)

Decision D27: a linked Mac runs the Daily Brief model call on the user's ChatGPT plan.
Cadence's server still admits the attempt, builds the context and validates the output,
and makes no model call for these briefs, not even a duration estimate.

- `POST /api/advisor/brief/device/prepare` runs today's admission, context and freshness
  steps and returns `{ state: "prepared", request: { instructions, facts }, envelope,
  expiresAt }`, or the hosted path's `pending` and `already_attempted` states.
- `POST /api/advisor/brief/device/complete` takes `{ installationId, envelope, output }`.
  It verifies the envelope and its binding, checks the preferences revision, validates
  the output, finishes the lease, checks the stored inputs again and records the tip.
- `POST /api/advisor/brief/device/release` takes `{ installationId, envelope }` after a
  device model failure. It verifies the envelope and its user/installation binding,
  awaits `release_daily_brief`, then returns `{ state: "released" }`. Only a matching
  pending lease changes; completed, failed and superseded leases return
  `context_changed`. A deliberate retry keeps the normal admission and rate limits.
- The envelope is `base64url(raw DEFLATE of JSON).base64url(HMAC-SHA256)`. It binds a
  one-way account digest, the installation ID, the lease token, the preferences and
  configuration revisions and a digest of the stored context inputs, and it carries the
  validation data. The server stores no prepared payload. It is signed, not encrypted:
  it holds the user's own data, which the request already sends to the same Mac.
- The envelope expires 75 seconds after admission, the lease length `begin_daily_brief`
  sets, or at the context expiry if that is sooner. Prepare has 35 seconds, with provider
  reads ending 5 seconds early. That leaves the Mac at least 40 seconds for the model
  call and complete. A superseded or expired lease makes complete return
  `context_changed`.
- Only recipe 1.0 runs in this mode; another active recipe returns
  `device_recipe_unsupported` (503). A forged, altered or misbound envelope returns
  `brief_envelope_invalid` (400); an expired one returns `context_expired`.
- `CADENCE_DAILY_BRIEF_DEVICE_MODEL` turns the mode on (`1` or `true`); anything else
  leaves all three routes returning `not_configured`. The mode also needs
  `CADENCE_DAILY_BRIEF_ENVELOPE_SECRET`, at least 32 random characters
  (`openssl rand -base64 48`). It does not need `OPENAI_API_KEY`.
  `GET /api/advisor/preferences` reports `deviceModelAvailable`, and a server with only
  this mode still lets a user turn the brief on.
- Never prefix the secret with `NEXT_PUBLIC_` or `VITE_`. Never put it in desktop builds,
  logs, exports, tickets or chat. Performance spans (`daily_brief.device.*`) record
  names, durations and codes only, never prompts, facts, output or envelopes.
- Rotation: move the current value to `CADENCE_DAILY_BRIEF_ENVELOPE_SECRET_PREVIOUS`, set
  a new current value and redeploy. Remove the previous value after 75 seconds. The
  previous key only verifies; it never signs, and it never works without a current key.
- Rollback: clear `CADENCE_DAILY_BRIEF_DEVICE_MODEL`. Hosted briefs are unaffected.
- Apply `20261112043335_release_pending_daily_brief.sql` before activating this mode.
  The additive RPC leaves existing hosted briefs and desktop synchronization unchanged.
  The owner's November 12 decision keeps `CADENCE_DAILY_BRIEF_DEVICE_MODEL` unset in
  production. Provisioning in Vercel is an owner-gated rollout step. Local testing: put generated
  values only in git-ignored `.env.development.local`. Tests use inline test-only values.

## Historical completion-time context

Configuration 1.2 replaces the unsupported timestamp placeholder with opt-in
`includeHistoricalCompletionTimes`. Exact 1.0/1.1 drafts normalize with this input
disabled. Presets also default to disabled. Pipeline 2.1 and prose policy 2.1 fence the new contract.
Apply the historical completion-time snapshot migration through the usual reviewed
local/hosted workflow before expecting real-account evidence. An older snapshot
reports source unavailable without blocking unrelated briefing inputs. No new
actual-finish capture exists. Private comparisons remain owner-run only.

## Deterministic day evidence (Ticket 159)

Planner 1.1, pipeline 2.2 and prose policy 2.2 separate observations from move
permission. Existing configured windows apply to day evidence even with no movable
Behaviors. The private comparison inspector retains full evidence and rejection
details. The model receives ranked supported findings and no rejection diagnostics.
An individual feasible opportunity is not a combined schedule or move permission.
Incomplete coverage, stale sources and unsupported durations never prove a fit.
All-day reservations block availability without inventing timed-overlap warnings.
Travel remains excluded pending its existing release gates.

No new control, database migration, provider authority or automatic rerun is added.
Existing configuration revision fencing covers the new planner and policy versions.
Ticket 161 still owns model-quality review, owner-run private comparisons and rollout.

## OAuth authorization server (Ticket 226)

OAuth and discovery fail closed unless server-only `CADENCE_MCP_ENABLED=true`.
Set it to `false` to disable `/oauth/*` and the three discovery endpoints.
Ticket 228 must call the same `requireOAuthEnabled` gate for `/mcp`.
Environment changes require the hosting platform to restart affected instances;
this setting is not a database switch or a promise of instantaneous propagation.
An incident can additionally call existing `oauth_revoke_all_grants` through the
restricted token-endpoint client. Do not roll back the additive schema.

`CADENCE_OAUTH_ISSUER` defaults to `https://app.cadence-me.com`. It must be an
exact HTTPS origin without a trailing slash. The resource is exactly its `/mcp`
URL. Only non-production development permits HTTP localhost/127.0.0.1 on ports
4321–4330. Host and forwarded headers never select the issuer. Apply the tracked
migration before enabling the endpoints. Existing server-only Supabase service
credentials call only OAuth RPCs; tracking data always uses the separate RLS path.

Access tokens expire after one hour. Refresh tokens rotate on every use, expire
after thirty idle days, and cannot outlive their ninety-day family. Reused codes
or refresh tokens revoke their entire family. Grant revocation applies on the
next verification; last-used writes occur at most once per minute. Codes and
browser-bound pending requests expire after ten minutes. Unused DCR registrations
expire after 24 hours. Ticket 232 calls `oauth_purge_expired` from the existing
00:05 UTC `/api/occurrences/sync` schedule through
`lib/services/oauth-maintenance.service.ts`. After scheduler authentication,
maintenance runs independently of occurrence work and MCP enablement. The route
awaits both paths, including breaker-open and early occurrence failures. The
occurrence breaker still skips occurrence work and returns its existing
503/Retry-After. Purge failure does not change the occurrence response.
The route observes rejected maintenance immediately and still awaits settlement.
Even if both maintenance reporting attempts throw, the occurrence response or
original exception survives. Missing success events do not advance freshness.

Maintenance propagates an eight-second AbortSignal into the Supabase RPC and
awaits transport settlement. It clears the timer on every exit, rejects malformed
raw counts, and never retries immediately. HTTP cancellation does not establish
PostgreSQL cancellation; failures/timeouts have unknown database outcome.
Verify the target's database-side statement/lock bounds and route duration budget
before activation. Additional bounds require separate schema/config approval.

`oauth_maintenance_completed` records seven nonnegative integer deletion counts
using fixed labels: codes, access, families, clients, retries, activity and
counters, each suffixed `_deleted`. Its platform timestamp is last-success
freshness. `oauth_maintenance_failed` and `oauth_maintenance_timed_out` contain
no exception payloads or success counts and do not advance freshness. Check
successful-run age within 26 hours; stale or failing maintenance holds activation
and requires operator attention. Automated alerts are not implemented.

The same daily route purges account sync change-index tombstones older than 90 days
(Ticket 410). `account_sync_maintenance_completed` records `tombstones_deleted`;
`account_sync_maintenance_failed` and `account_sync_maintenance_timed_out` carry no detail.
Until the owner pushes the Ticket 410 migrations, the purge function is missing on the hosted
database and each run reports `account_sync_maintenance_skipped` (`reason: not_installed`).

Healthy daily runs physically delete expired rows within roughly one extra day;
failures extend retention. Expired credentials already fail validation. Backup
retention is separate. Used DCR and CIMD registrations do not expire; retain
shared metadata. Dedicated test registration deletion needs separately approved
ID-bound cleanup, or owner-accepted retention.

Prefer observing the scheduled run. A manual call also performs all-account due
archive processing, occurrence generation and reminder planning. It is not a
synthetic-only maintenance probe and needs authority for those side effects.

CIMD fetches use HTTPS on port 443, approved DNS addresses pinned to the TLS
connection, at most two redirects, a five-second total network deadline, a
16 KiB response limit, and JSON content-type checks. Private, loopback,
link-local, multicast, reserved and transition addresses fail closed. Metadata
cache freshness follows max-age up to one hour; no-cache/no-store lasts at most
one second. Client names and links remain untrusted; Ticket 227 displays an
unverified label and redirect host. It must not fetch client logos server-side.

Every protocol endpoint uses durable 600/minute global and 60/minute source
admission; registration also uses 10/hour per source. Only Vercel's overwritten
`x-vercel-forwarded-for` header identifies sources on Vercel. Other hosting and
local development share the `unattributed` bucket, preventing spoofed headers
from creating unlimited buckets. A different trusted proxy needs an explicit
adapter before raising limits. Request bodies cap at 16 KiB and two seconds;
OAuth database calls share an eight-second deadline. Public metadata, token,
register and revoke responses allow credential-free CORS and prohibit caching.

Monitoring uses endpoint HTTP status and private rate-limit counts. Do not log
request bodies, query strings, cookies, Authorization headers, client state,
OAuth codes, tokens, note text, or database exception payloads. Disable request
query/header capture in hosting and error-reporting tools before rollout. The
service returns fixed OAuth errors instead of underlying exception messages.

Local synthetic verification: start only `cadence-mcp-226` using the isolated
workdir and loopback Docker proxy in PR Context, then run:

```bash
CADENCE_OAUTH_TEST_WORKDIR=/tmp/oauth226/sb CADENCE_SUPABASE_CLI=/opt/homebrew/bin/supabase node scripts/smoke-oauth-local.mjs
```

The script accepts only API port 56721, starts `next dev` on the first free
loopback port from 4321–4330, checks discovery with HTTP and curl, and exercises
code exchange, refresh, revocation and error paths. It uses the authenticated
consent RPC in place of Ticket 227's future UI. It deletes its synthetic user
and registrations and stops its own development server. It never reads or
copies `.env.local`; local Supabase keys enter the child environment in memory.
A clean isolated database reset and generated-type comparison remain required.

## Retiring the Daily Brief Calendar grant (Ticket 307)

Ticket 307 retires the separate Daily Brief Google Calendar grant of Ticket 187.
Daily Brief now reads Google Calendar timing through the Timeline connection and its
selected calendars, covered by the one connected-sources choice of Ticket 306. What
is sent is unchanged: today's event times, timezone, availability and response.
The owner authorized pushing the non-additive migration after the pull request
merges (`docs/DECISIONS.md`, 2026-11-10).

Hosted runbook, in this order:

1. Push `20261110150000_daily_brief_connected_sources.sql` (Ticket 306, additive)
   under the standing approval, before the deploy that needs it.
2. Merge and let the web deploy. The Ticket 307 app reads no Google Calendar for
   Daily Brief until step 4: the preference read must report
   `google_calendar_source = timeline`. It starts no new Daily Brief grant, installs
   nothing from a late agent callback, and answers older desktop builds' agent
   requests as `not_configured`. Keep `GOOGLE_CALENDAR_AGENT_PROJECT_ID`,
   `GOOGLE_CALENDAR_AGENT_CLIENT_ID` and `GOOGLE_CALENDAR_AGENT_CLIENT_SECRET` set:
   step 3 needs them to open and revoke the stored tokens. Before the merge, the owner
   sets a new random `GOOGLE_CALENDAR_AGENT_RETIRE_SECRET` in Production (Sensitive) and
   stores the same value in the vault item `google-calendar-agent-retire-secret`, so the
   deploy carries it.
3. Revoke the grants at Google. Call the one-off route until it reports
   `"remaining": 0`. Each call handles up to 100 grants and is safe to repeat:
   ```bash
   curl -sS -X POST -H "Authorization: Bearer $GOOGLE_CALENDAR_AGENT_RETIRE_SECRET" \
     https://<production-host>/api/google-calendar/agent-grants/retire
   ```
   The response holds counts only: `revoked`, `unrevocable` (a token Cadence cannot
   open, removed without revocation), `failed` (Google did not confirm; the credential
   stays for the next call) and `remaining`. `not_configured` means the agent client
   or sealing key is missing; restore them and call again. `503` means
   `GOOGLE_CALENDAR_AGENT_RETIRE_SECRET` is unset in Production. The route has its own
   secret, not `CRON_SECRET`, so the caller gets no access to the cron routes. Agents read it
   from the Cadence Agents vault item `google-calendar-agent-retire-secret` through
   `npm run agent:secret`. Never print it.
4. Push `20261110160000_daily_brief_google_calendar_timeline.sql`. It refuses to run
   while any Daily Brief credential remains (`55000`), so step 3 must finish first.
   It maps preferences, deletes every attempt, selection and connection row of the
   retired grant, and revokes service-role access to the five `calendar_agent_*`
   functions. An account that had allowed Calendar timing keeps it allowed only if
   its Timeline connection is connected; otherwise Google Calendar starts excluded.
5. Read back as a test account: `GET /api/advisor/preferences` reports
   `sourceStatus.googleCalendar` from the Timeline connection, and a brief with
   Google covered carries the Calendar connector.
6. After step 4, remove the three agent environment values and
   `GOOGLE_CALENDAR_AGENT_RETIRE_SECRET` from Vercel, and delete the vault item
   `google-calendar-agent-retire-secret`. A later cleanup ticket
   may drop the empty tables, the retirement route and the agent repository branches.
   Done: Vercel values removed November 11, 2026; vault item deleted November 13, 2026.

Rollback: revoked tokens cannot be restored, so a restored grant needs new consent.
Before step 4, redeploying the previous app restores the old panel with no data loss.
After step 4, follow the migration header: restore the service-role grants, re-create
`read_daily_brief_preferences` and `save_daily_brief_preferences_v3` from the earlier
migrations, and redeploy an app from before Ticket 307. Mapped preference rows keep
their stored choice.

History: Ticket 187 (`20261022180000_separate_agent_calendar_grant.sql`) added a
separate Google Cloud project and client for Daily Brief Calendar reads. Its rollout
checklist is `docs/plans/2026-10-12-agent-calendar-cloud-rollout.md`; evidence is in
`docs/qa/2026-10-12-agentic-calendar.md`. Both are historical after Ticket 307.
