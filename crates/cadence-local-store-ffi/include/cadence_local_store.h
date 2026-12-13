/*
 * Cadence local store, C ABI (Ticket 407).
 *
 * Written by hand. The Rust test `the_header_declares_exactly_the_exported_functions`
 * (crates/cadence-local-store-ffi/src/tests.rs) fails if a declaration here and an
 * exported function in src/lib.rs differ. Rules in full: crates/cadence-local-store-ffi/README.md.
 *
 * Strings are NUL-terminated UTF-8. Requests and answers are the contract harness's
 * line protocol: a typed request tagged by "operation", or
 * {"nativeCommand":"auth_...","args":{...}}; answers are {"result":...} or {"error":"..."}.
 *
 * Ownership:
 *   - Every char * this library returns (an answer, or an open error) is owned by the
 *     caller and must be released exactly once with cadence_local_store_free, never with
 *     free(3). Strings passed in stay owned by the caller and are only read during the call.
 *   - A store is an opaque handle, not a pointer. 0 is never a valid handle.
 *
 * Every function catches Rust panics and reports them as an error value; none unwinds
 * into the caller. Every function may be called from any thread. Requests on one handle
 * run one at a time; requests on different handles run in parallel.
 */

#ifndef CADENCE_LOCAL_STORE_H
#define CADENCE_LOCAL_STORE_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/*
 * Opens, creating and migrating if needed, the SQLite database at path.
 * Returns a nonzero handle, or 0 on failure (NULL or non-UTF-8 path, or the store's own
 * error). If error_out is not NULL it receives NULL on success, or on failure an error
 * JSON string the caller frees with cadence_local_store_free.
 */
uint64_t cadence_local_store_open(const char *path, char **error_out);

/*
 * Answers one JSON request for handle with a new JSON string the caller frees with
 * cadence_local_store_free. A NULL or non-UTF-8 request, invalid JSON, an unknown
 * command, a closed or unknown handle and an internal panic all answer {"error":"..."}.
 * After a panic the handle answers errors until it is closed and opened again.
 * Returns NULL only if no answer could be built.
 */
char *cadence_local_store_invoke(uint64_t handle, const char *request);

/*
 * Closes handle. Returns true if it was open; false for 0, an unknown handle or a second
 * close. A request already running on another thread finishes first. Later requests on
 * the handle answer {"error":"The local store is closed."}.
 */
bool cadence_local_store_close(uint64_t handle);

/*
 * Frees a string this library returned. Returns true if it freed one; false for NULL, a
 * pointer this library did not return, or a string already freed. Do not rely on the
 * second-free refusal: once freed, the address can be reused for a newer answer.
 */
bool cadence_local_store_free(char *value);

#ifdef __cplusplus
}
#endif

#endif /* CADENCE_LOCAL_STORE_H */
