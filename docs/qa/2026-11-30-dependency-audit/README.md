# Dependency and dead-code audit, November 30, 2026

The npm trials kept upgrades to 13 direct dependencies, including both AI providers, the Supabase client, ESLint, Playwright and Vitest. Eight direct dependency or CLI trials failed. Seven direct Rust dependencies advanced, including Tauri 2.12.7, its build package and Reqwest. Locust advanced to 2.47.0. The Rust CI pin advanced to 1.100.1, Dagger SDK Helpers to 1.0.11, and the Node 24 check image to 24.22.3.

## Dependency inventory

| Inventory | Contents |
| --- | --- |
| [Direct npm dependencies](npm-direct.md) | All six manifests and two separately pinned CLIs, with before, after, latest and outcome |
| [Full npm inventory](npm.tsv) | Every original and final npm lock location, npm aliases, local workspaces, compatibility signals and registry links |
| [npm compatibility notes](npm-compatibility.md) | Upstream breaking changes, including changes within patch and minor releases |
| [npm trial ledger](npm-trials.tsv) | Every named target, test counts, commands, rollback reasons and resolver-selected dependencies |
| [Rust inventory](rust.csv) | All 479 baseline crate versions and all 505 final crate versions, with registry latest and minimum Rust changes |
| [Rust trial ledger](rust-trials.csv) | Cargo resolver refusals, passing trials, test failures, exact test filters and Mac coverage |
| [Rust child resolutions](rust-child-resolutions.csv) | Parent constraints and downgrade probes for resolver-selected children |
| [Rust and Python compatibility](rust-python-compatibility.md) | Published API changes and affected Cadence operations |
| [Python inventory](python.csv) | Locust and its full dependency resolution for Python 3.11+, with platform markers and the tested macOS Python 3.14 versions |
| [CI, tools and feature flags](flags-and-tools.md) | GitHub Actions, Dagger, runtimes, Supabase service images, feature flags and their readers |
| [Vendored dependencies and public assets](vendored-and-assets.md) | Copied scripts, schemas, datasets, a project skill and public image candidates |

The audit started at commit `6aa6f579`. The npm lockfile started with 911 external package locations and ended with 917. A blank Before or After cell means that lock location was added or retired. npm can move the same package between locations. Each row identifies the underlying registry package and its alias.

The npm and Cargo trials ran in independent checkouts. Each ecosystem changed one target at a time and tested the resulting graph. The package managers installed required children with their parents. Eight incidental lock changes also passed independent replay, one lock location per trial. The trial ledger distinguishes passing tests, reversions, parent constraints and versions already reached through a previous trial. The production Supabase client advanced to 2.119.2. Its historical fixture stayed on 2.107.0.

The accepted npm graph includes `typescript-eslint` 8.72.2. Versions 8.73 and 8.74 require minimatch 11 in that subtree. ESLint 10.16 independently requires minimatch 11 in its own dependency tree. The project retained older minimatch versions for other consumers.

The Cargo ledger records 94 passing target trials. Seven targeted direct dependencies and 87 targeted transitive dependencies. Two targets changed again later. The final graph contains 505 crate versions across 441 names. Cargo’s remaining bulk update would change seven mutually pinned WebAssembly packages. Each one-package attempt kept the original version.

## Reversions

| Target | Reason |
| --- | --- |
| MCP Inspector 2.17.0 | The acceptance readiness test requires the 2.13.0 diagnostic. |
| Sequenzy CLI 0.0.233 | The repository governance check requires the reviewed CLI pin. |
| Tauri JS API 2.13.0 and deep-link 2.6.3 | Each independent trial failed the desktop JS/Rust version pairing test. |
| Supabase CLI 2.122.1 | The local SQL rehearsal requires CLI 2.105.0. |
| Preact 10.29.8 and Vite 8.4.0 | Each changed the committed MCP day-view bytes and failed the deterministic build test. |
| Frozen Supabase fixture 2.119.2 | Clean installation failed because the candidate lock lacked its required Phoenix 0.4.2 dependency. |
| Rust deep-link plugin 2.6.3 | Native tests passed, but the JavaScript plugin remained at 2.6.2. The pairing check rejected the update. |
| rusqlite 0.43.0 | The column-name API now returns an iterator. Cadence’s existing `.iter()` call failed to compile. |
| sha2 0.11.2 | Cadence formats a digest as lowercase hex. Compilation failed because the new return type lacks `LowerHex`. |
| Dagger SDK Helpers 1.0.12 and 1.0.13 | 1.0.12 changed generated formatting. 1.0.13 broke module lookup. 1.0.11 passed. |

## Dead-code candidates

The scan found 59 exported declarations without a tracked consumer, including 24 functions, 12 values and 23 types. Three private helpers serve only an unused calendar hook. Three class methods and one getter have no tracked caller. One historical script has no tracked caller. Two services have only test callers. The day-load service deserves a wiring review because the resolver register describes a production writer. [Functions, files and source evidence](dead-code.md)

Another 28 exports form package contracts with no tracked consumer. A separate list covers 1,014 declarations that have local uses but no observed external use of their export. Seven public images have no tracked filename reference. External callers, bookmarks and production traffic remain unverified. [Export visibility](export-visibility.tsv) · [Image references](vendored-and-assets.md)

Every implemented feature flag examined has a reader. The unused avatar-motion proposal survives in documentation. The retired Google Calendar endpoint also left an unused credential name in the environment example. [Flag evidence](flags-and-tools.md)

## Verification

The complete Node 24 suite passed on both macOS and Linux. macOS ran 8,544 tests and skipped 212. Linux ran 8,438 and skipped 318. The separate headless browser suite passed all 84 tests. The npm graph passed all 11 Dagger checks, including lint, type checking and builds for web, desktop and marketing. Python passed all 138 tests before and after the Locust upgrade. The universal Python resolution also lists five platform-conditional packages absent on the tested Mac.

All 189 native tests passed on the final lockfile with Rust 1.97.1 and again with Rust 1.100.1. The SQLite contract suite passed 25 tests. Its private-database test skipped because no private database was supplied. The desktop dependency pairing check passed.

Each npm row compares the published Node engine, peer constraints, export keys, module type and command names where available. Unchanged metadata alone cannot establish API compatibility. The audit measured registry versions on November 30, 2026. Compatibility notes record documented changes and package metadata. Platform-specific optional binaries require their matching platform for runtime verification. The audit did not exercise live provider accounts or change production settings. All candidate source files and assets remain in the repository.
