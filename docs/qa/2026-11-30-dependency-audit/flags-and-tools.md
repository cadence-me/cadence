# Feature flags, CI actions, tools and container images

Checked on November 30, 2026, against commit `6aa6f579`. Versions below identify inputs before the upgrade trials unless marked as retained. Release channels and public registries supplied the latest versions. The checkout supplied the current versions.

## Feature flags

Every implemented product flag examined has an executable reader. One proposed flag and one environment example are stale candidates.

| Candidate | Evidence | Meaning |
| --- | --- | --- |
| `CADENCE_ADVISOR_AVATAR_MOTION` | `docs/TICKETS.md:19638` and `docs/plans/2026-11-21-advisor-avatar.md:236` still describe the flag. The same plan records the superseding shipping decision at line 161. | Documentation only. The proposed web flag and its proposed Mac equivalent never shipped. |
| `GOOGLE_CALENDAR_AGENT_RETIRE_SECRET` | `.env.example:411` retains the retired authorization setting. No tracked executable reads it. `docs/OPERATIONS.md:3050` describes its removal. | Stale configuration example for a retired endpoint. This was a credential, not a product flag. |

The audit followed indirect dictionary lookups and build-time flags through their callers. The following runtime paths explain the flags that a literal-reference count could misclassify.

| Flag names | Executable evidence |
| --- | --- |
| `CADENCE_SIGN_IN_APPLE`, `CADENCE_SIGN_IN_EMAIL` | `lib/auth/sign-in-methods.ts:57` reads each method’s flag through its dictionary key. The login page calls the filter at `app/(auth)/login/page.tsx:38`. |
| `CADENCE_SIGN_IN_LINKING` | `lib/auth/account-sign-in-methods.ts:18` supplies Settings and auth guards, including `lib/services/sign-in-methods.service.ts:104`. |
| `CADENCE_CONNECTOR_COMPLETION` | `lib/services/connector-completion.service.ts:147` checks it before reconciliation. |
| `CADENCE_ALONGSIDE`, `VITE_CADENCE_ALONGSIDE` | Hosted forms use `lib/services/behavior.service.ts:65`. Desktop checks its build flag and hosted state at `apps/desktop/src/alongside.ts:118`. Release tooling sets the desktop flag. |
| `CADENCE_MCP_ENABLED`, `CADENCE_MCP_APPS` | The OAuth guard checks the first at `lib/services/oauth/protocol.ts:24`. Tool and capability registration reads the second at `lib/mcp/server.ts:35` and line 144. |
| `CADENCE_DAILY_BRIEF_DEVICE_MODEL`, `VITE_CADENCE_CHATGPT_PLAN` | The hosted device-model path checks the first at `lib/services/daily-brief-device.service.ts:57`. The desktop initializer reads the second at `apps/desktop/src/product.tsx:82`. Published builds explicitly clear the desktop flag in `apps/desktop/scripts/release-config.mjs:18`. |
| `CADENCE_COACH_SIGNALS`, `CADENCE_LEAVE_REMINDER_JOB` | The processing routes check them at `app/api/advisor/coach/signals/process/route.ts:69` and `app/api/travel/leave-reminders/process/route.ts:67`. |
| `CADENCE_TRAVEL_PROVIDER_CLEARANCE`, `CADENCE_WEATHER_PROVIDER_CLEARANCE` | Provider gates read them at `lib/services/travel-provider.ts:76` and `lib/services/weather-provider.ts:43`. |
| `CADENCE_GOOGLE_CALENDAR_AI_TRANSPORT`, `CADENCE_MODEL_TRANSPORT` | Calendar reads consult the former at `lib/services/brief-moves.service.ts:199`. The model dispatcher branches on the latter at `lib/services/agent-model.ts:180`. |
| `CADENCE_DISABLE_EMAIL_SENDS`, `CADENCE_DISABLE_BROWSER_PUSH_SENDS`, `CADENCE_DISABLE_REMINDER_BATCHES`, `CADENCE_DISABLE_OCCURRENCE_SYNC_BATCHES`, `CADENCE_DISABLE_EXPORT_DOWNLOADS`, `CADENCE_DISABLE_LEAVE_REMINDER_BATCHES` | `lib/security/launch-circuit-breakers.ts:68` looks up each name dynamically. Readers include `lib/services/reminder.service.ts:308` and line 414, both processing routes, `lib/services/export.service.ts:100` and the leave-reminder route. |
| `CADENCE_ENABLE_TEST_LOGIN`, `CADENCE_ALLOW_HOSTED_TEST_LOGIN`, `CADENCE_LEGACY_KEYCHAIN_QA`, `CADENCE_PERF_LOG` | The auth test route uses `lib/auth/test-login.ts:60` and line 86. `apps/desktop/src-tauri/build.rs:9` defines the native QA switch. `lib/services/performance-timing.ts:67` reads the timing switch. |

The scan covered tracked product code, native build scripts, declarations, release configuration, tests and project decisions. It did not inspect deployed environment values or provider-side flags. A runtime reader establishes reachability, not production traffic. The two runtime flags `CADENCE_CONNECTOR_COMPLETION` and `CADENCE_COACH_SIGNALS` currently lack declarations in `.env.example`.

## GitHub Actions

All eight unique upstream actions already matched their latest stable releases. The published tag commit matched every pinned SHA. Cache restore and save use the same upstream action. The repository’s `./.github/actions/setup` is local.

| Dependency | Current | Latest | Release |
| --- | --- | --- | --- |
| actions/checkout | 7.0.1 | 7.0.1 | [Release](https://github.com/actions/checkout/releases/tag/v7.0.1) |
| actions/setup-node | 7.1.0 | 7.1.0 | [Release](https://github.com/actions/setup-node/releases/tag/v7.1.0) |
| actions/cache | 6.1.0 | 6.1.0 | [Release](https://github.com/actions/cache/releases/tag/v6.1.0) |
| actions/upload-artifact | 7.0.2 | 7.0.2 | [Release](https://github.com/actions/upload-artifact/releases/tag/v7.0.2) |
| actions/download-artifact | 8.0.2 | 8.0.2 | [Release](https://github.com/actions/download-artifact/releases/tag/v8.0.2) |
| actions/configure-pages | 6.0.0 | 6.0.0 | [Release](https://github.com/actions/configure-pages/releases/tag/v6.0.0) |
| actions/upload-pages-artifact | 5.0.0 | 5.0.0 | [Release](https://github.com/actions/upload-pages-artifact/releases/tag/v5.0.0) |
| actions/deploy-pages | 5.0.1 | 5.0.1 | [Release](https://github.com/actions/deploy-pages/releases/tag/v5.0.1) |

## Tool and runtime versions

| Dependency | Current | Latest | Compatibility and evidence |
| --- | --- | --- | --- |
| Dagger CLI and engine | 1.0.0-beta.21 | 1.0.0-beta.30 in the beta series. GitHub marks 0.21.12 as the stable release. | The owner pinned beta.21 in `docs/DECISIONS.md:2300`. A beta refresh changes the prerelease identifier. [Beta tags](https://github.com/dagger/dagger/tags) · [Stable release](https://github.com/dagger/dagger/releases/tag/v0.21.12) |
| Dagger Dang SDK | 1.0.1 | 1.0.1 | The upstream tag matches the locked SHA. [Tags](https://github.com/dagger/dang-sdk/tags) |
| Dagger SDK Helpers | 1.0.6 | 1.0.13 | Retained 1.0.11. Version 1.0.12 changes generated manifest formatting. Version 1.0.13 adopts a new module API name and declares Dagger beta.26. See trials below. [Formatting change](https://github.com/dagger/sdk-helpers/compare/v1.0.11...v1.0.12) · [Changes through 1.0.13](https://github.com/dagger/sdk-helpers/compare/v1.0.12...v1.0.13) |
| Node.js runtime | 24.x in CI, 24.22.1 in the locked image | 24.22.3 in the supported series, 26.13.1 stable overall | The CI selector already tracks Node 24 patches. The project requires major 24. [Release index](https://nodejs.org/dist/index.json) · [Node 24.22.3 notes](https://nodejs.org/en/blog/release/v24.22.3) |
| Rust CI toolchain | 1.97.1 | 1.100.1 | 1.98 checks additional lifetime and layout cases. 1.99 makes `no_mangle_generic_items` a hard error. 1.100 tightens trait-object checks. [Official release history](https://github.com/rust-lang/rust/blob/1.100.1/RELEASES.md) |
| Sequenzy CLI, pinned npm script | 0.0.34 | 0.0.233 | Both releases publish the same executable name. Package inspection found `companies create` now accepts an optional domain. Transactional send accepts multiple addresses. An upstream breaking-change history was unavailable. [Publisher package](https://www.npmjs.com/package/@sequenzy/cli) |
| MCP Inspector, acceptance CLI | 2.13.0 | 2.17.0 | 2.14 raises the Node floor to 24.22.1 on the 24.x series and counts only successful calls in its load-latency metric. [2.14 upgrade notes](https://github.com/modelcontextprotocol/inspector/releases/tag/2.14.0) · [2.17 release](https://github.com/modelcontextprotocol/inspector/releases/tag/2.17.0) |
| Supabase local PostgreSQL major selector | 17 | 17.12 in the selected series, 19.0 overall | The deployed stack selects its exact build. A major PostgreSQL update needs a database migration. [PostgreSQL version policy](https://www.postgresql.org/support/versioning/) |
| Supabase Edge Deno major selector | 2 | 2.9.8 | Supabase resolves the exact version for this selector. [Deno release](https://github.com/denoland/deno/releases/tag/v2.9.8) |
| GitHub runner labels | `ubuntu-latest`, `ubuntu-24.04`, `macos-15` | `ubuntu-latest` maps to 26.04. Latest stable macOS runner label maps to 26. | GitHub maintains image patches behind these labels. Changing either fixed OS family would change its release and installed toolset. [GitHub runner image matrix](https://github.com/actions/runner-images#available-images) |

The desktop’s macOS 14.0 deployment target sets its minimum supported build target. It is not a release input to refresh. The Dagger fixture commit identifies a cross-version test fixture. The package inventories cover JavaScript, Rust and Python library dependencies separately.

## Supabase Docker images

The rehearsal proxy matches the seven exact image names emitted by Supabase CLI 2.105.0. An independent allowlist refresh would make the proxy reject the CLI’s pulls. Each row uses the publisher’s newest stable build from the same mirror where available. [CLI image manifest](https://github.com/supabase/cli/blob/v2.105.0/apps/cli-go/pkg/config/templates/Dockerfile)

| Supabase image | Current | Latest | Known differences |
| --- | --- | --- | --- |
| postgres | 17.6.1.132 | 17.12.0.005 in the standard PG17 series | Both are Supabase distributions of PostgreSQL 17. Intermediate extension compatibility was not verified. [Image releases](https://github.com/supabase/postgres/releases/tag/17.12.0.005) |
| kong | 2.8.1 | 2.8.1 on Supabase GHCR, 3.9.5 upstream | Kong 3 changes route-path semantics and the declarative configuration version. [Supabase package](https://github.com/orgs/supabase/packages/container/package/kong) · [Kong changelog](https://github.com/Kong/kong/blob/3.9.5/CHANGELOG.md) |
| gotrue | 2.189.0 | 2.199.0 | 2.199 removes its database connection-pool advisor. Public API compatibility across the full range was not verified. [Release](https://github.com/supabase/auth/releases/tag/v2.199.0) |
| mailpit | 1.22.3 | 1.31.3 on Supabase GHCR, 1.34.0 upstream | Upstream 1.34 tightens input checks and changes some send API errors. [Supabase package](https://github.com/orgs/supabase/packages/container/package/mailpit) · [Upstream release](https://github.com/axllent/mailpit/releases/tag/v1.34.0) |
| realtime | 2.103.2 | 2.180.3 | Latest release removes the legacy messages-per-second limit from its replication poller. [Release](https://github.com/supabase/realtime/releases/tag/v2.180.3) |
| postgrest | 14.12 | 16.6 | Version 16 drops PostgreSQL 13 and rejects system schemas in `db-schemas`. It deprecates filters that use the original name of an aliased embedded table. [16.0 release](https://github.com/PostgREST/postgrest/releases/tag/v16.0) · [16.6 release](https://github.com/PostgREST/postgrest/releases/tag/v16.6) |
| storage-api | 1.60.4 | 1.101.1 | The release notes reviewed did not establish an API break. Intermediate releases were not exhaustively reviewed. [Release](https://github.com/supabase/storage/releases/tag/v1.101.1) |

## Dagger trials

The baseline ran on a clean, tracked-source copy of the starting commit. The baseline Vitest check passed. The baseline Dang SDK generation check also passed. Each trial changed only one active dependency. A failed trial restored the accepted lockfile before the next trial.

| Dependency trial | Result | Test evidence |
| --- | --- | --- |
| SDK Helpers 1.0.6 → 1.0.13 | Reverted | All eleven Cadence checks passed. The separate `dang-sdk/generate/stale` check failed because the pinned Dang SDK could no longer resolve `sdkHelpers`. |
| SDK Helpers 1.0.6 → 1.0.12 | Reverted | `cadence/test` passed. Generation verification wanted an indentation change in the committed Dagger module manifest. |
| SDK Helpers 1.0.6 → 1.0.11 | Retained | `cadence/test` and `dang-sdk/generate/stale` passed together. The lock retains the old immutable SHA record, consistent with Dagger’s lock updater. |
| Node 24 Bookworm image 24.22.1 → 24.22.3 | Retained | All eleven `dagger check --cadence` checks passed in 87 seconds. The final `cadence/test` and `dang-sdk/generate/stale` checks also passed together. |

The two Docker image indexes use SHA-256 digests `6449e19d8184d84062525b6a7524def03146c2cb04a7f08b076680d0e8e4240a` and `49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623`. Their official platform image configurations identify Node 24.22.1 and 24.22.3 respectively. [Node 24 Bookworm tag](https://hub.docker.com/layers/library/node/24-bookworm/images/sha256-49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623)

The Rust CI pin advanced from 1.97.1 to 1.100.1. The Node 24 Bookworm check image advanced from 24.22.1 to 24.22.3. MCP Inspector and Sequenzy kept their original CLI pins after their checks failed. [Trial results](README.md)
