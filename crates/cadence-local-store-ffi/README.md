# cadence-local-store-ffi

The C ABI over `crates/cadence-local-store`, the local SQLite store Cadence for Mac uses
(Ticket 407). It exists so a future iPhone app, which cannot link Tauri or start
subprocesses, can open the same database format and send the same requests. No app
calls it yet.

Header: [`include/cadence_local_store.h`](include/cadence_local_store.h), written by hand.
The test `the_header_declares_exactly_the_exported_functions` fails if the header and
the exported functions in `src/lib.rs` differ.

## Protocol

`cadence_local_store_invoke` takes one JSON request of the contract harness's line
protocol and answers through the same function the harness uses
(`cadence_local_store::invoke_json`), so the command names and JSON shapes are the
harness's and the desktop app's:

- a typed request tagged by `operation`, exactly what the desktop's `local_store` Tauri
  command receives (`Request` in `crates/cadence-local-store/src/lib.rs`), for example
  `{"operation":"readProfile"}`;
- `{"nativeCommand":"auth_…","args":{…}}` for the account commands, named and shaped as
  the desktop's `auth_*` Tauri commands (`account::native_command`). The same shape
  reaches the sync journal (`auth_write_sync_journal`, `auth_read_sync_journal`,
  `auth_clear_sync_journal`) and the Occurrence command ledger
  (`occurrence_command_read`, `occurrence_command_record`), Ticket 414, and the delta store
  commands (`auth_read_sync_delta_context`, `auth_sync_lookups`, `auth_read_sync_rows`,
  `auth_apply_account_sync_delta`, `auth_advance_sync_cursor`,
  `auth_record_sync_lost_reply`, `auth_read_sync_baseline_hashes`, `auth_append_sync_log`,
  `auth_record_sync_check`; `delta::native_command`), Ticket 410.

The answer is `{"result":…}` or `{"error":"…"}`. Requests over 64 MiB are refused, as in
the harness.

## Exported functions and ownership

| Function | Takes | Returns | Who frees what |
|---|---|---|---|
| `uint64_t cadence_local_store_open(const char *path, char **error_out)` | A UTF-8 path, borrowed for the call. `error_out` may be NULL | A nonzero handle, or 0 on failure | On failure `*error_out` is an error JSON string the caller frees with `cadence_local_store_free`; on success it is set to NULL. With `error_out` NULL the library frees the error itself |
| `char *cadence_local_store_invoke(uint64_t handle, const char *request)` | A UTF-8 JSON request, borrowed for the call | A new JSON answer string | The caller frees the answer with `cadence_local_store_free`, exactly once |
| `bool cadence_local_store_close(uint64_t handle)` | A handle | true if it was open | Closing releases the store; there is nothing to free |
| `bool cadence_local_store_free(char *value)` | A string this library returned | true if it freed it | Releases that string |

- Strings returned by the library are allocated by Rust. Free them only with
  `cadence_local_store_free`, never with `free(3)`. Strings passed in stay the caller's.
- A store is an opaque `uint64_t` handle, never a pointer. Handles are not reused.

## Edge cases

| Case | Result |
|---|---|
| NULL `path` | 0, `{"error":"The database path is missing."}` |
| `path` not UTF-8 | 0, `{"error":"The database path is not valid UTF-8."}` |
| A path SQLite cannot open, or a database it refuses (newer schema, changed migration) | 0, the store's own error, as the desktop app reports it |
| NULL `request` | `{"error":"The request is missing."}` |
| `request` not UTF-8 | `{"error":"The request is not valid UTF-8."}` |
| Invalid JSON or an unknown `operation` | `{"error":"Invalid typed local request: …"}` (the harness's words) |
| Unknown `nativeCommand` | `{"error":"Unexpected contract command: …"}` |
| A handle that is 0, unknown or closed (use after close) | `invoke` answers `{"error":"The local store is closed."}`; `close` returns false |
| A second `close` | false, no effect |
| A panic inside the store | `{"error":"The local store failed while handling the request."}`. The connection lock stays poisoned, as in the desktop app, so later requests on that handle answer `{"error":"The local database lock is unavailable."}` until it is closed and opened again. SQLite rolls back the open transaction |
| `free(NULL)` or a pointer the library did not return | false, nothing is freed |
| A second `free` of the same string | false, nothing is freed, unless a newer answer has since been returned at the same address. Do not rely on it |

Every exported function runs inside `catch_unwind`; a panic becomes the error value above
(`{"error":…}`, 0 or false) and never unwinds into C. The crate refuses to compile with
`panic = "abort"`, which would bypass that. `invoke` returns NULL only if no answer could
be built at all.

## Threads

Every function may be called from any thread. The handle table and the table of
returned strings are each behind a mutex held only briefly. Each store keeps its SQLite
connection behind its own mutex, so requests on one handle run one at a time, in the
order they acquire it; requests on different handles run in parallel (SQLite's file
locks and the store's five-second busy timeout apply between them). `close` while a
request runs on another thread is safe: that request finishes, then the connection
closes; later requests answer that the store is closed.

## Build targets

`cargo test -p cadence-local-store-ffi` (inside `npm run desktop:native:test`) runs the
tests that drive these functions from Rust. The crate builds a `staticlib` for packaging
and an `rlib` for the tests.

A later iPhone ticket packages the static library as an XCFramework. It is not built
today. The slices it needs:

| Slice | Rust target |
|---|---|
| iPhone | `aarch64-apple-ios` |
| iPhone simulator on Apple silicon | `aarch64-apple-ios-sim` |
| macOS (optional, for Mac tests of the Swift wrapper) | `aarch64-apple-darwin` |

Add the iPhone targets with `rustup target add` on the Mac that builds them; the
repository's `rust-toolchain.toml` pins the compiler (1.100.1) and lists no target, so
Linux CI needs none. Then, for each slice, `cargo build --release --locked -p
cadence-local-store-ffi --target <target> --manifest-path apps/desktop/src-tauri/Cargo.toml`,
and `xcodebuild -create-xcframework` with each `libcadence_local_store_ffi.a` and the
`include/` folder. The store's free-space check calls `statfs`; the iPhone app's privacy
manifest must declare a reason for the disk-space API (check Apple's list at that time).
