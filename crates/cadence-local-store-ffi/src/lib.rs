//! C ABI over `cadence-local-store` (Ticket 407), for an iPhone app that cannot link Tauri.
//! The header is `include/cadence_local_store.h`; `README.md` beside this crate's
//! `Cargo.toml` states every ownership rule and the build targets.
//!
//! Four functions: `cadence_local_store_open`, `cadence_local_store_invoke`,
//! `cadence_local_store_close` and `cadence_local_store_free`. `invoke` takes one request of
//! the contract harness's line protocol and answers through the same function the harness
//! uses (`cadence_local_store::invoke_json`), so command names and JSON shapes are the
//! harness's: a typed request tagged by `operation`, or `{"nativeCommand":"auth_…",
//! "args":{…}}`, answered as `{"result":…}` or `{"error":"…"}`.
//!
//! Safety at the boundary:
//! - Every exported function runs its body inside `catch_unwind`. A panic becomes an error
//!   value (`{"error":…}`, a 0 handle or `false`); none crosses into C.
//! - A store is named by an opaque handle, not a pointer. A closed or unknown handle is an
//!   error, never a dangling pointer, so use after close and double close are defined.
//! - Every returned string is recorded until `cadence_local_store_free` releases it, so
//!   NULL, a foreign pointer and a second free are refused instead of corrupting memory.
//! - The handle table and the string table each sit behind a mutex, and each store keeps
//!   its connection behind its own mutex, so every function may be called from any thread.

#![deny(unsafe_op_in_unsafe_fn)]

#[cfg(panic = "abort")]
compile_error!(
    "cadence-local-store-ffi turns panics into error values at the C boundary, so it must be \
     built with panic = \"unwind\" (Cargo's default)."
);

use cadence_local_store::LocalStore;
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use std::ffi::{c_char, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// Open stores by handle. A handle is never reused, so a stale one stays closed.
static STORES: Mutex<BTreeMap<u64, Arc<LocalStore>>> = Mutex::new(BTreeMap::new());
static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
/// Addresses of the strings this library returned and the caller has not freed yet.
static STRINGS: Mutex<BTreeSet<usize>> = Mutex::new(BTreeSet::new());

const PATH_MISSING: &str = "The database path is missing.";
const PATH_NOT_UTF8: &str = "The database path is not valid UTF-8.";
const REQUEST_MISSING: &str = "The request is missing.";
const REQUEST_NOT_UTF8: &str = "The request is not valid UTF-8.";
const CLOSED: &str = "The local store is closed.";
const PANICKED: &str = "The local store failed while handling the request.";
/// The desktop's Tauri command answers a poisoned connection lock with the same words.
const LOCK_UNAVAILABLE: &str = "The local database lock is unavailable.";

/// A test-only request that panics while the store's connection is locked.
#[cfg(test)]
const PANIC_FOR_TEST: &str = "{\"operation\":\"panicForTest\"}";

/// The tables are only read and written in a few lines that cannot panic, so a poisoned
/// table is still consistent.
fn table<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Runs `body`, returning `fallback` instead if it panics.
fn guard<T>(fallback: T, body: impl FnOnce() -> T) -> T {
    catch_unwind(AssertUnwindSafe(body)).unwrap_or(fallback)
}

fn error_json(message: &str) -> String {
    json!({ "error": message }).to_string()
}

/// Hands `text` to C as a NUL-terminated string the caller frees with
/// `cadence_local_store_free`.
fn into_c(text: String) -> *mut c_char {
    // JSON escapes every control character, so a serialized value has no NUL byte.
    let value = CString::new(text)
        .unwrap_or_else(|_| CString::new(error_json(PANICKED)).expect("no NUL in the message"));
    let pointer = value.into_raw();
    table(&STRINGS).insert(pointer as usize);
    pointer
}

/// Reads a borrowed C string.
///
/// # Safety
/// `pointer` is NULL or points to a NUL-terminated string that stays valid and unchanged
/// for the returned lifetime.
unsafe fn borrowed<'a>(
    pointer: *const c_char,
    missing: &str,
    not_utf8: &str,
) -> Result<&'a str, String> {
    if pointer.is_null() {
        return Err(missing.into());
    }
    // SAFETY: not NULL, and the caller guarantees a NUL-terminated string.
    unsafe { CStr::from_ptr(pointer) }
        .to_str()
        .map_err(|_| not_utf8.into())
}

/// Opens, creating and migrating if needed, the SQLite database at `path`.
///
/// Returns a nonzero handle, or 0 on failure. When `error_out` is not NULL it receives
/// NULL on success, or on failure an error JSON string (`{"error":"…"}`) that the caller
/// owns and frees with `cadence_local_store_free`.
///
/// # Safety
/// `path` is NULL or a NUL-terminated string valid for the call. `error_out` is NULL or
/// points to writable storage for one pointer.
#[no_mangle]
pub unsafe extern "C" fn cadence_local_store_open(
    path: *const c_char,
    error_out: *mut *mut c_char,
) -> u64 {
    guard(0, || {
        let opened = catch_unwind(AssertUnwindSafe(|| -> Result<u64, String> {
            // SAFETY: forwarded from this function's contract.
            let path = unsafe { borrowed(path, PATH_MISSING, PATH_NOT_UTF8) }?;
            let store = cadence_local_store::open(std::path::Path::new(path))?;
            let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
            table(&STORES).insert(handle, Arc::new(store));
            Ok(handle)
        }))
        .unwrap_or_else(|_| Err(PANICKED.into()));
        let (handle, error) = match opened {
            Ok(handle) => (handle, std::ptr::null_mut()),
            Err(message) => (0, into_c(error_json(&message))),
        };
        if error_out.is_null() {
            if !error.is_null() {
                // SAFETY: `error` came from `into_c` just above and nobody else has it.
                unsafe { cadence_local_store_free(error) };
            }
        } else {
            // SAFETY: the caller guarantees `error_out` is writable.
            unsafe { *error_out = error };
        }
        handle
    })
}

/// Answers one request for the store `handle`.
///
/// `request` is one JSON request of the contract harness's line protocol. The answer is a
/// new NUL-terminated JSON string, `{"result":…}` or `{"error":"…"}`, that the caller owns
/// and frees with `cadence_local_store_free`. A missing or invalid request, a closed
/// handle and a panic inside the store are all `{"error":"…"}`. After a panic the store's
/// connection lock stays poisoned, as in the desktop app: every later request on that
/// handle answers an error until it is closed and opened again. NULL is returned only if
/// the answer could not be built at all.
///
/// # Safety
/// `request` is NULL or a NUL-terminated string valid for the call.
#[no_mangle]
pub unsafe extern "C" fn cadence_local_store_invoke(
    handle: u64,
    request: *const c_char,
) -> *mut c_char {
    guard(std::ptr::null_mut(), || {
        // SAFETY: forwarded from this function's contract.
        let answer = catch_unwind(AssertUnwindSafe(|| unsafe { answer(handle, request) }))
            .unwrap_or_else(|_| error_json(PANICKED));
        into_c(answer)
    })
}

/// # Safety
/// As for `cadence_local_store_invoke`.
unsafe fn answer(handle: u64, request: *const c_char) -> String {
    // SAFETY: forwarded from the caller's contract.
    let request = match unsafe { borrowed(request, REQUEST_MISSING, REQUEST_NOT_UTF8) } {
        Ok(request) => request,
        Err(message) => return error_json(&message),
    };
    // Clone the store out so the handle table is not held while the request runs.
    let Some(store) = table(&STORES).get(&handle).cloned() else {
        return error_json(CLOSED);
    };
    let Ok(mut db) = store.0.lock() else {
        return error_json(LOCK_UNAVAILABLE);
    };
    #[cfg(test)]
    if request == PANIC_FOR_TEST {
        panic!("test-only panic while the store is locked");
    }
    cadence_local_store::invoke_json(&mut db, request).to_string()
}

/// Closes the store `handle`. Returns true if it was open, false for 0, an unknown handle
/// or a handle already closed. A request already running on another thread finishes
/// first; the connection closes when it does. Later requests answer an error.
#[no_mangle]
pub extern "C" fn cadence_local_store_close(handle: u64) -> bool {
    guard(false, || {
        let removed = table(&STORES).remove(&handle);
        removed.is_some()
    })
}

/// Frees a string this library returned. Returns true if it freed one, false for NULL, a
/// pointer this library did not return, or one already freed (the second free of a
/// pointer is refused unless a newer string has since been returned at the same address,
/// so do not rely on that).
///
/// # Safety
/// `value` is NULL or a pointer; it is only dereferenced if this library returned it and
/// it has not been freed.
#[no_mangle]
pub unsafe extern "C" fn cadence_local_store_free(value: *mut c_char) -> bool {
    guard(false, || {
        if value.is_null() || !table(&STRINGS).remove(&(value as usize)) {
            return false;
        }
        // SAFETY: `into_c` made `value` with `CString::into_raw` and recorded it; removing
        // the record above succeeded once, so this is its only release.
        drop(unsafe { CString::from_raw(value) });
        true
    })
}

#[cfg(test)]
mod tests;
