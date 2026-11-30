# Rust, Python and CI dependencies

The November 30, 2026 Cargo inventory compares the original audit checkout (`97a101b0`), the integrated main branch (`c4dcad21`, including PR #475), and the delivered worktree. Each row identifies a registry crate and an exact release, including target-specific dependencies and releases present only during a successful trial. The three snapshot columns identify the role and declaration in that snapshot. A blank locked version means the release was absent. The application crate is local. [Cargo inventory](cargo.csv)

| Snapshot | Registry package/version pairs | Distinct crate names |
| --- | ---: | ---: |
| Original | 479 | 439 |
| Integrated main | 505 | 441 |
| Final | 482 | 444 |

The final crate graph contains 15 direct application or build dependencies. The inventory gives the highest non-yanked stable release from the crates.io sparse index, the latest in each Cargo compatibility series, and minimum Rust versions where published. All 482 final releases were non-yanked at the time of the check. Parent requirements can narrow the versions Cargo will select. [Cargo version requirements](https://doc.rust-lang.org/cargo/reference/specifying-dependencies.html)

[python.csv](python.csv) covers Locust and the 36 transitive packages selected on CPython 3.12.16 for Linux x86-64. The repository pins Locust only. A clean installation with another interpreter or platform can select different transitive packages. The integrated audit also lists platform-conditional packages in its [universal Python inventory](../docs/qa/2026-11-30-dependency-audit/python.csv). The latest column uses PyPI release metadata. [Locust on PyPI](https://pypi.org/project/locust/)

[ci-tools.csv](ci-tools.csv) covers all external Actions referenced by the workflows and the composite setup action, both Dagger modules, the engine, the Node image and the configured CI and database version policies. All eight external GitHub Actions pins matched their upstream release tags. The Dagger module in this repository, the composite setup action, installed system frameworks and hosted runner images have no independent package versions in these lockfiles.

## Tested upgrades and reversions

| Dependency | Original trial | Delivered result |
| --- | --- | --- |
| Locust | 2.46.2 → 2.47.0 | The load harness passed all 138 Python tests before and after. This version also landed on main. |
| Dagger SDK Helpers | 1.0.6 → 1.0.13 | Rolled back in the original trial. The Cadence test check passed from cache, but `dagger check dang-sdk/generate/stale` failed to resolve `sdkHelpers` and passed again after restoration. PR #475 kept 1.0.11 after 1.0.12 changed generated formatting and 1.0.13 failed module lookup. The delivered pin is 1.0.11. [Module manifest](https://github.com/dagger/sdk-helpers/blob/v1.0.13/dagger-module.toml) |
| Dagger Node 24 Bookworm image | 24.22.1 → 24.22.3 | The original candidate timed out in the Phase 3 brief fixture at five seconds. Its other 8,441 executed tests passed. PR #475 subsequently passed all 11 Dagger checks and advanced the pinned image to the delivered 24.22.3. |
| Dagger engine | 1.0.0-beta.21 | The project pins this prerelease. The latest identified prerelease is beta.30. |
| Rust CI toolchain | 1.97.1 → 1.100.1 | PR #475 advanced the workflow pin. The integrated Linux trials used the delivered compiler, 1.100.1. |
| Node.js and PostgreSQL | Node 24.x, PostgreSQL 17.x | Hosts select patch versions within those configured major lines. |

The integrated branch's independent Mac, Python and Dagger results include additional trials and test details. [PR #475 audit](../docs/qa/2026-11-30-dependency-audit/README.md)

## Cargo trial outcomes

The first audit passed 86 targeted crate versions, comprising eight direct/build and 78 transitive targets. A follow-up on the same original source passed one further transitive patch, sha2 0.11.2 → 0.11.3. **85 of the combined 87 passing target versions appear in the final graph**, comprising all eight direct/build targets and 77 of the 79 transitive ones. The integrated verification below repeated four of these target versions. The test and disposition columns distinguish successful intermediate candidates, resolver refusals, rollbacks and targets reached through a different dependency. The lockfile evidence records every added and dropped release per passing step. [Trial ledger](cargo-trials.csv) · [Lockfile changes](evidence/cargo-lock-changes.csv)

- The eight direct/build targets were base64, cc, icu_normalizer, reqwest, serde_json, tauri, tauri-build and tauri-plugin-deep-link. The base64 direct edge moved from 0.22.1 to 0.23.1, a release already present transitively. A global replacement failed because it would have removed 0.22 from parents that still required it at that stage. The final graph also retains 0.21.7 for swift-rs. Ticket 297 originally reused the updater's reqwest, rustls, ring and base64 for the ChatGPT connection. The manifest preserves that rationale.
- defmt 1.2.0 passed at step `original-026`. The jiff update removed it at `original-053`. nix 0.31.4 passed at `original-063`. The final zip 9.9.0 graph from integrated main uses nix 0.32.0.
- The direct rusqlite 0.43.0 and sha2 0.11.2 trials failed compilation and were rolled back. The integrated retry of direct sha2 0.11.3 failed at the same three formatting sites. Cadence's direct sha2 edge stays at 0.10.9. The separate 0.11.3 edge is consumed by tauri-codegen and wry.
- Nine final releases have newer patches in their Cargo compatibility series. crypto-common holds generic-array at 0.14.7 and cfg-expr holds target-lexicon at 0.13.5. Seven js-sys, web-sys and wasm-bindgen family releases could not advance individually because of exact version requirements. Each has its own outcome in the ledger.

Three steps changed integrated main. Each step ran the full Linux library suite of 190 tests. The Tauri JavaScript API and native runtime must align at major/minor, and deep-link must match exactly. The native runtime/build pair was tested as one resolution. [Tauri guidance](https://v2.tauri.app/develop/updating-dependencies/)

| Target | Integrated → final | Native result | Registry releases removed / added |
| --- | --- | --- | ---: |
| Deep-link | 2.6.2 → 2.6.3 | 190 passed | 1 / 1 |
| Tauri and tauri-build | 2.12.7 → 2.13.0 and 2.7.6 → 2.8.0 | 190 passed | 79 / 56 |
| Transitive sha2 | 0.11.2 (yanked) → 0.11.3 | 190 passed | 1 / 1 |

These counts include Cargo's required child resolutions. Tauri 2.13.0 pulls Linux GTK bindings from gtk 0.18.2 to 0.19.0 and **webkit2gtk from 2.0.2 to 3.0.0**, a transitive major change. Both the exact versions removed and introduced and the hashes of their lockfiles appear in the lockfile evidence. The integrated-to-final net change is 58 release identities added and 81 removed with 424 retained. Five crate names entered (`async-channel`, `concurrent-queue`, `event-listener`, `event-listener-strategy`, `parking`) and two left (`proc-macro-error`, `proc-macro-error-attr`). These are changes in package resolution.

Compared with the original audit, 203 release identities entered, 200 left and 279 remained. Eleven crate names entered (`async-channel`, `concurrent-queue`, `const-oid`, `constant_time_eq`, `event-listener`, `event-listener-strategy`, `hybrid-array`, `link-section`, `parking`, `utf_types`, `zeroize_derive`). Six left (`defmt`, `defmt-macros`, `defmt-parser`, `proc-macro-error`, `proc-macro-error-attr`, `tinyvec_macros`).

## Native test coverage

Deep-link 2.6.2 failed to compile on Linux at both baselines against the locked rust-ini 0.21.3 (`ParseOption` gained fields). Only the original baseline comparison temporarily selected rust-ini 0.21.1, which introduced trim-in-place 0.1.8. A preliminary 0.21.2 selection was yanked. The original lock was restored before the first dependency trial. Deep-link 2.6.3 built against 0.21.3, the version in both committed baselines and the final lock. [Plugin fix](https://github.com/tauri-apps/plugins-workspace/pull/3711)

Original-source trials ran 189 library tests with Rust 1.97.1. The integrated source ran 190 with Rust 1.100.1. Both used Debian Bookworm x86-64. An unmodified Linux link of the integrated source failed for five Apple bridge symbols. A temporary build-script edit linked abort-on-call definitions so SQLite, recovery, sync, protocol and adapter tests could run. The database fixtures used tmpfs because the container overlay reused an inode during a file-replacement assertion. The source and manifests delivered to the product contain the original platform code. On each follow-up final graph the gated TypeScript contracts against the real Rust and SQLite binary passed 25 tests. One private all-time database case skipped for lack of its optional database copy. The integrated branch had earlier recorded 189 passing tests on macOS with its own lock. The Apple Silicon CI job for `3c31643f` linked the final crate graph and passed all 190 native tests. Installed Keychain acceptance is separate. [Apple Silicon job](https://github.com/cadence-me/cadence/actions/runs/46512056508/job/142177713325) [Commands and output](evidence/cargo-linux.md) · [Integrated branch results](../docs/qa/2026-11-30-dependency-audit/README.md)

## Compatibility changes

| Upgrade path | Upstream change with possible caller impact |
| --- | --- |
| Node 24.x → 26.x | Node 26 removes legacy internal stream module aliases, the deprecated HTTP `writeHeader` alias and the experimental transform-types flag. Native addons also need a compatible ABI. [Node 26 release](https://nodejs.org/en/blog/release/v26.0.0/) |
| Rust 1.97.1 → 1.100.1 | Rust 1.100 changes never-type fallback across editions, makes closure captures in some patterns more precise, and checks more trait objects for dynamic dispatch compatibility. Previously accepted code can fail compilation. [Rust compatibility notes](https://github.com/rust-lang/rust/blob/1.100.1/RELEASES.md#version-11000-2026-11-12) |
| PostgreSQL 17.x → 19.x | Existing clusters need an explicit major-version migration. Text search and trigram indexing use the database locale provider for character classification in 19. [PostgreSQL migration notes](https://www.postgresql.org/docs/19/release-19.html) |
| Locust 2.47.0 | The web control endpoints `/stop` and `/stats/reset` require POST. No Cadence load harness call uses either endpoint. `FastHttpUser` now percent-encodes request targets. [Release notes](https://github.com/locustio/locust/releases/tag/2.47.0) |
| Tauri 2.12.4 → 2.13.0 and tauri-build 2.7.3 → 2.8.0 | Minimum Rust rises to 1.92. Unix webview URLs gain a trailing slash, which changes exact URL comparisons. Data-store identifier APIs are deprecated in favor of profile identifiers. Linux upgrades GTK bindings and WebKitGTK bindings, and the `linux-libxdo` feature stops changing behavior. [Runtime changelog](https://github.com/tauri-apps/tauri/blob/tauri-v2.13.0/crates/tauri/CHANGELOG.md) |
| Tauri deep-link 2.6.2 → 2.6.3 | Linux can register MIME handlers without the desktop database utility. iOS entitlement generation preserves unrelated domains and fixes generated URL type names. [Plugin changelog](https://github.com/tauri-apps/plugins-workspace/blob/deep-link-v2.6.3/plugins/deep-link/CHANGELOG.md) |
| rusqlite 0.40.2 → 0.43.0 | 0.41 changes column-name and column-metadata methods to return iterators, widens zeroblob sizes to u64 and requires SQLite 3.45.3 or newer. 0.43 rejects empty and comment-only SQL. The Cadence trial failed at `src/local_store/db.rs:661` because the returned iterator has no `.iter()` method. [0.41 release](https://github.com/rusqlite/rusqlite/releases/tag/v0.41.0) · [0.43 release](https://github.com/rusqlite/rusqlite/releases/tag/v0.43.0) |
| Direct sha2 0.10.9 → 0.11.2 / 0.11.3 | Changes digest traits to 0.11, uses newtypes for the hash types, moves low-level compression functions into `block_api` and removes several crate features. 0.11.2 requires Rust 1.88. The Cadence trial failed at `src/local_store/recovery.rs:365` because the digest result no longer implements the required `LowerHex` trait. [Changelog](https://github.com/RustCrypto/hashes/blob/sha2-v0.11.2/sha2/CHANGELOG.md) |
| Transitive sha2 0.11.2 → 0.11.3 | Upstream yanked 0.11.2. The replacement fixes big-endian AArch64 hash backends, an explicit AArch64 backend compilation error and a 32-bit RISC-V backend. [Changelog](https://github.com/RustCrypto/hashes/blob/sha2-v0.11.3/sha2/CHANGELOG.md) |
| base64 0.22.1 → 0.23.1 | Adds the decoded value to `DecodeError::InvalidLastSymbol`, enables the SIMD implementation feature by default and raises minimum Rust to 1.71. [Release notes](https://github.com/marshallpierce/rust-base64/blob/v0.23.1/RELEASE-NOTES.md) |
| icu_normalizer 2.3.0 → 2.4.0 | Compiled data moves to Unicode 18. The UTF-8 normalization fix affects normalization of previously mishandled input. [ICU4X changelog](https://github.com/unicode-org/icu4x/blob/icu%402.4.0/CHANGELOG.md) |
| reqwest 0.13.4 → 0.13.5 | DNS address-family preference changes when using Hickory DNS. This patch also fixes multi-proxy authentication. Its release notes list no removal of a public API. [Changelog](https://github.com/seanmonstar/reqwest/blob/v0.13.5/CHANGELOG.md) |
| cc 1.4.0 → 1.12.0 | A `Build` captures the process environment on first use. C/C++ compilations now inherit `CPPFLAGS`. This can change native build inputs on a configured machine. [1.6 release](https://github.com/rust-lang/cc-rs/releases/tag/cc-v1.6.0) · [1.12 release](https://github.com/rust-lang/cc-rs/releases/tag/cc-v1.12.0) |
| serde_json 1.0.151 → 1.0.154 | Error locations for invalid UTF-8 move to the first bad byte. Negative zero handling changes with `arbitrary_precision`. 1.0.154 adds ordering support in no-std builds. [1.0.152](https://github.com/serde-rs/json/releases/tag/v1.0.152) · [1.0.153](https://github.com/serde-rs/json/releases/tag/v1.0.153) · [1.0.154](https://github.com/serde-rs/json/releases/tag/v1.0.154) |

For indirect Rust crates, the inventory identifies compatibility-series boundaries and upstream minimum Rust versions where the registry supplies them. The integrated compatibility review also documents libc’s Apple and AIX type change, the removal of hashbrown’s public raw API, digest and crypto-common API changes, and tower-http 0.7 compression negotiation. Other indirect entries carry registry version and toolchain comparisons. [Additional upstream compatibility notes](../docs/qa/2026-11-30-dependency-audit/rust-python-compatibility.md)
