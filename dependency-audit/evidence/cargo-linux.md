# Linux Rust and SQLite verification

Final Cargo.lock SHA-256 is `4bf7078658f525d8b4ea61a3ea0129f60c4c5e95fac9fd2f87770fb848da3c54`. The lockfile ledger gives the SHA-256 of each tested intermediate state, its exact registry release changes and Cargo's result line. The source was taken from `97a101b0` for original trials and from `c4dcad21` for the integrated runs. [Lockfile evidence](cargo-lock-changes.csv)

## Observed results

Original baseline with deep-link 2.6.2 and rust-ini 0.21.3

```text
error[E0063]: missing fields `enabled_indented_mutiline_value` and `enabled_preserve_key_leading_whitespace` in initializer of `ParseOption`
```

Original baseline comparison with rust-ini 0.21.1

```text
test result: ok. 189 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 24.61s
```

Original source with transitive sha2 0.11.3

```text
test result: ok. 189 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 15.33s
```

Integrated baseline with deep-link 2.6.2 and rust-ini 0.21.3

```text
error[E0063]: missing fields `enabled_indented_mutiline_value` and `enabled_preserve_key_leading_whitespace` in initializer of `ParseOption`
```

Integrated deep-link 2.6.3 with the unmodified build script

```text
= note: rust-lld: error: undefined symbol: cadence_auth_secret_get
```

Integrated deep-link 2.6.3 with the test bridge

```text
test result: ok. 190 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 15.30s
```

Integrated Tauri 2.13.0 and tauri-build 2.8.0

```text
test result: ok. 190 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 15.50s
```

Integrated transitive sha2 0.11.3

```text
test result: ok. 190 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 20.76s
```

Rejected integrated direct sha2 0.11.3

```text
error[E0277]: the trait bound `Array<u8, UInt<UInt<UInt<UInt<_, B0>, B0>, B0>, B0>>: LowerHex` is not satisfied
```

Original source with the gated SQLite contracts

```text
Test Files  3 passed (3)
Tests  25 passed | 1 skipped (26)
```

Integrated source with the gated SQLite contracts

```text
Test Files  3 passed (3)
Tests  25 passed | 1 skipped (26)
```

The integrated suite compiled the real SQLite engine and Cadence implementation. The Apple Keychain and browser-opening functions remained unreachable during these tests. The optional `CADENCE_PRIVATE_DATABASE` case lacked its private database fixture. The direct sha2 retry failed at three hex-formatting sites in `src/local_store/recovery.rs`. Restoring that direct dependency returned the lockfile to the hash above.

## Reproduce the integrated final run

Use Linux x86-64 with Docker and Node 24. Start in the delivered checkout with its npm dependencies installed. The following Bash commands create an isolated source directory and build outputs in a caller-selected scratch directory with space for a Rust build. The temporary build script links five C symbols missing on Linux. Each reports its name and aborts on any call.

```bash
project=$(pwd)
scratch=$(mktemp -d)
mkdir -p "$scratch/repo" "$scratch/cargo" "$scratch/target"
git archive c4dcad21 | tar -x -C "$scratch/repo"
cp apps/desktop/src-tauri/{Cargo.toml,Cargo.lock} "$scratch/repo/apps/desktop/src-tauri/"
ln -s "$project/node_modules" "$scratch/repo/node_modules"
cat > "$scratch/repo/keychain-test-link.c" <<'C'
#include <stdlib.h>
#include <stdio.h>
#define MISSING_MAC(name) void name(void) { fputs(#name " requires macOS\n", stderr); abort(); }
MISSING_MAC(cadence_auth_secret_get)
MISSING_MAC(cadence_auth_secret_set)
MISSING_MAC(cadence_auth_secret_remove)
MISSING_MAC(cadence_auth_free)
MISSING_MAC(cadence_auth_open_url)
C
cc -c -o "$scratch/repo/keychain-test-link.o" "$scratch/repo/keychain-test-link.c"
sed -i '/^fn main() {/a\    println!("cargo:rustc-link-arg=/repo/keychain-test-link.o");' \
  "$scratch/repo/apps/desktop/src-tauri/build.rs"
docker build -t cadence-cargo-verification:1.100.1 - <<'DOCKERFILE'
FROM rust:1.97.1-bookworm
RUN apt-get update && apt-get install -y --no-install-recommends libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev
RUN rustup toolchain install 1.100.1 --profile minimal --no-self-update && rustup default 1.100.1
DOCKERFILE
audit_cargo() {
  docker run --rm --tmpfs /tmp:rw,nosuid,nodev,size=1g \
    -u "$(id -u):$(id -g)" -e CARGO_HOME=/cargo -e CARGO_TARGET_DIR=/target \
    -e CARGO_BUILD_JOBS=4 -e CARGO_PROFILE_TEST_DEBUG=0 -e CARGO_PROFILE_DEV_DEBUG=0 \
    -v "$scratch/repo:/repo" -v "$scratch/cargo:/cargo" -v "$scratch/target:/target" \
    -w /repo/apps/desktop/src-tauri cadence-cargo-verification:1.100.1 cargo "$@"
}
audit_cargo test --locked --lib -- --test-threads=4
audit_cargo build --locked --features contract-harness --bin local-store-contract
mkdir -p "$scratch/repo/apps/desktop/src-tauri/target/debug"
ln -s "$scratch/target/debug/local-store-contract" \
  "$scratch/repo/apps/desktop/src-tauri/target/debug/local-store-contract"
(cd "$scratch/repo" && CADENCE_SQLITE_CONTRACT=1 node_modules/.bin/vitest run \
  tests/desktop-store-contract.test.ts tests/desktop-portability-contract.test.ts \
  tests/desktop-opportunity-contract.test.ts)
```

The original-source baseline comparison used Rust 1.97.1 and temporarily ran `cargo update -p rust-ini --precise 0.21.1`. The first upgrade started again from the committed lock. Integrated runs started with the committed main lock, updated the matching exact declarations in the test manifest and used these three successive resolver commands. Each update was followed by the library test command above.

```bash
audit_cargo update -p tauri-plugin-deep-link@2.6.2 --precise 2.6.3
audit_cargo update -p tauri -p tauri-build
audit_cargo update -p sha2@0.11.2 --precise 0.11.3
```

Restoring a later repository checkout or refreshing registry metadata can produce a different dependency graph. For the delivered graph, copy the final Cargo files and use the locked test commands above.
