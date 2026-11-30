# Cadence dependency and dead-code audit

The original audit started at `97a101b0e2fe`. Ticket 390 reconciles those trials with the work merged through `c4dcad21`, which includes a separate dependency audit and subsequent correctness fixes. A historical trial records what ran on that trial’s source and lock. The npm and Cargo inventories identify the versions actually present after integration. Release lookups are dated November 30, 2026. [Previously merged audit](../docs/qa/2026-11-30-dependency-audit/README.md)

| Question | Report |
| --- | --- |
| What does each npm workspace declare, including overrides and aliases? | [Direct npm versions](npm-direct.csv) |
| Which versions are locked, including optional platform packages and transitive dependencies? | [Complete npm inventory](npm.csv) · [Cargo inventory](cargo.csv) · [Python inventory](python.csv) |
| Which upgrades passed, failed or were held? | [Direct npm trials](npm-trials.md) · [Transitive npm trials](npm-transitive-trials.csv) · [Script-only npm tools](cli.md) · [Rust trials](cargo-trials.csv) · [Python and CI trials](native-and-ci.md) |
| Which upstream changes could break Cadence? | [npm compatibility notes](npm-compatibility.md) · [Rust, Python and CI compatibility notes](native-and-ci.md) |
| Which external Actions, toolchains and Dagger dependencies are pinned? | [CI and tools](ci-tools.csv) |
| Which code and flags appear unused? | [Dead-code candidates and evidence](dead-code.md) · [Exports with only same-file name matches](module-local-exports.csv) |

The npm inventory also covers dependencies accessed through a different workspace or a transitive installation. The marketing layout loads `@astrojs/markdown-satteri` through Astro, the plugin packager imports `fflate`, and the avatar build script imports `sharp`. The bundled Impeccable skill also optionally imports `htmlparser2` and `puppeteer`. Neither has a project pin or a baseline install in the npm lock. Their registry latest versions were 12.0.0 and 25.19.0 respectively. [htmlparser2 registry](https://registry.npmjs.org/htmlparser2/latest) · [Puppeteer registry](https://registry.npmjs.org/puppeteer/latest)

The compatibility notes identify documented behavior changes, migration requirements and observed failures. Registry metadata alone cannot establish runtime compatibility. Host-provided system libraries, macOS frameworks, external web services and credentials have no package version selected by these manifests.


## Trial evidence

The [original direct npm log summary](evidence/original-direct-npm.tsv) preserves commands, test totals and SHA-256 hashes from the retained per-package logs. “Kept” in that file records the original decision. The CLI 2.122.1 trial passed Vitest but failed the rehearsal's version requirement. The integrated manifest pins 2.105.0.

Each of the 57 original transitive npm candidates passed a focused run. The full Vitest suite then passed on their combined lock. The audit host retains a private archive outside its temporary directories at `~/.local/state/cadence/dependency-audit/2026-11-30-ticket-390-npm-evidence.tar.gz`. After extraction, `sha256sum -c SHA256SUMS` verifies the 100 raw artifacts for direct trials, transitive trials, integration and final checks. The repository retains their summaries. [Evidence locations](evidence/npm-integration.txt)

The original Dagger trial rejected SDK helper 1.0.13 on generation and rolled back the Node image after one timeout. The integrated base independently verified and adopted SDK helper 1.0.11, the Node 24.22.3 image and Rust 1.100.1. [CI version inventory](ci-tools.csv)

## What changed in the lockfiles

The counts below use npm install locations, including local workspace links. A workspace’s manifest record is separate from its installed link. npm can resolve the same package at several locations.

| npm snapshot | Install paths | Comparison |
| --- | ---: | --- |
| Original starting lock, `97a101b0` | 916 | Baseline |
| Original reviewed result | 931 | 15 additions. Eight came from direct trials and seven from transitive trials. |
| Independently merged base, `c4dcad21` | 922 | Separate resolution from the original starting lock, with 16 paths added and 10 removed relative to that starting lock. |
| Ticket 390 result | 922 | Nine version changes relative to the merged base. Every install path in the merged base is present. |

The nine changes are the production Supabase SDK and five matching libraries, the Tauri JavaScript API and deep-link plugin, and brace-expansion. The fixture alias stays at 2.107.0. The CLI is pinned exactly to 2.105.0. The compatibility inventory records the time of its registry lookup.

The original Rust trial ledger records intermediate results. A successful trial can later be superseded when Cargo resolves a parent. Use the final lock columns for selected versions and the original outcome column for what was tested. The application uses sha2 0.10.9. Tauri's dependencies use 0.11.3, which replaced the yanked 0.11.2. [Native trial reconciliation](native-and-ci.md)

The original 86 passing Rust target decisions included eight direct or build dependencies and 78 transitive targets. The final graph retains 84 of those exact target versions. Cargo later removed defmt 1.2.0, and the merged base selected a later nix release. The subsequent transitive sha2 patch adds one successful target decision. Repeating a trial against the integrated source verifies the combination without increasing these counts. [Cargo change ledger](evidence/cargo-lock-changes.csv)

## Verification on the integrated base

The disposable database rehearsal ran the seven allowed images with CLI 2.105.0. It matched 175 migrations and passed 75 rollback SQL files, 94 RLS ownership checks, and 95 local integration tests with zero skips. The local run stopped its seven containers and verified that no synthetic users remained. The Python load harness passed all 138 tests. The native Linux run exercises portable Rust code. On `3c31643f`, the hosted rehearsal passed and the Apple Silicon runner compiled the same lock and passed all 190 native tests. Installed Keychain and release acceptance are separate. [Hosted rehearsal](https://github.com/cadence-me/cadence/actions/runs/46512056324/job/142177713452) · [Apple Silicon tests](https://github.com/cadence-me/cadence/actions/runs/46512056508/job/142177713325)

The integrated checkout passed 8,480 Vitest tests with 318 skips, all 84 browser-runner tests, and all 13 npm check commands. The final native changes each passed 190 Rust tests on Linux. The SQLite contracts passed 25 with one private fixture skipped. [Integrated checks](evidence/integrated-checks.tsv) · [Database rehearsal](evidence/npm-integration.txt) · [Native verification](evidence/cargo-linux.md)
