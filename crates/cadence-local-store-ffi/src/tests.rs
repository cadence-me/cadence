//! Drives the C ABI from Rust through the exported functions: open → invoke → free → close,
//! and every refusal the header documents.

use super::*;
use serde_json::Value;
use std::path::PathBuf;
use std::ptr::{null, null_mut};

/// A fresh folder for one test's database.
fn database(name: &str) -> PathBuf {
    let directory =
        std::env::temp_dir().join(format!("cadence-ffi-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    directory.join("cadence.sqlite3")
}

fn c(text: &str) -> CString {
    CString::new(text).unwrap()
}

fn open(path: &std::path::Path) -> u64 {
    let path = c(path.to_str().unwrap());
    let mut error = null_mut();
    let handle = unsafe { cadence_local_store_open(path.as_ptr(), &mut error) };
    assert!(error.is_null(), "open failed: {}", take(error));
    assert_ne!(handle, 0);
    handle
}

/// Reads and frees a string the library returned.
fn take(pointer: *mut c_char) -> String {
    assert!(!pointer.is_null());
    let text = unsafe { CStr::from_ptr(pointer) }.to_str().unwrap().to_owned();
    assert!(unsafe { cadence_local_store_free(pointer) });
    text
}

fn invoke(handle: u64, request: &str) -> Value {
    let request = c(request);
    let answer = unsafe { cadence_local_store_invoke(handle, request.as_ptr()) };
    serde_json::from_str(&take(answer)).unwrap()
}

fn error(answer: &Value) -> &str {
    answer["error"].as_str().unwrap_or_else(|| panic!("expected an error: {answer}"))
}

#[test]
fn open_invoke_free_close_round_trip() {
    let path = database("round-trip");
    let handle = open(&path);
    let profile = invoke(handle, r#"{"operation":"readProfile"}"#);
    let id = profile["result"]["id"].as_str().unwrap().to_owned();
    assert_eq!(
        invoke(handle, r#"{"operation":"readProfile"}"#)["result"]["id"],
        id.as_str()
    );
    // The account commands use the harness's nativeCommand shape.
    assert_eq!(
        invoke(handle, r#"{"nativeCommand":"auth_account_metadata","args":{}}"#),
        json!({ "result": null })
    );
    let read = c(&format!(
        r#"{{"operation":"readCategories","profileId":"{id}"}}"#
    ));
    let answer = unsafe { cadence_local_store_invoke(handle, read.as_ptr()) };
    let categories: Value = serde_json::from_str(&take(answer)).unwrap();
    let categories = categories["result"].as_array().unwrap();
    assert!(!categories.is_empty(), "a new store seeds its default categories");
    assert!(categories.iter().all(|row| row["user_id"] == id.as_str()));
    assert!(cadence_local_store_close(handle));
    // Reopening the same file keeps the same profile: the data was written to disk.
    let reopened = open(&path);
    assert_eq!(
        invoke(reopened, r#"{"operation":"readProfile"}"#)["result"]["id"],
        id.as_str()
    );
    assert!(cadence_local_store_close(reopened));
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

#[test]
fn the_ffi_answers_exactly_as_the_contract_harness_does() {
    let path = database("same-answers");
    let handle = open(&path);
    let direct_path = database("same-answers-direct");
    let direct = cadence_local_store::open(&direct_path).unwrap();
    for request in [
        r#"{"operation":"readSyncState","profileId":"nobody"}"#,
        r#"{"operation":"readProfile","unexpected":true}"#,
        r#"{"nativeCommand":"auth_first_link_baseline","args":{}}"#,
        "not json",
    ] {
        let mut db = direct.0.lock().unwrap();
        assert_eq!(
            invoke(handle, request),
            cadence_local_store::invoke_json(&mut db, request)
        );
    }
    assert!(cadence_local_store_close(handle));
    drop(direct);
    for path in [path, direct_path] {
        std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
    }
}

#[test]
fn the_sync_journal_is_written_read_and_cleared_through_the_c_abi() {
    // Ticket 414: the journal commands use the harness's nativeCommand shape too.
    let path = database("sync-journal");
    let handle = open(&path);
    let profile = invoke(handle, r#"{"operation":"readProfile"}"#)["result"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        invoke(handle, r#"{"nativeCommand":"auth_record_account_metadata","args":{"hostedUserId":"hosted-one","email":null,"authenticatedAt":"2026-12-01T00:00:00Z"}}"#),
        json!({ "result": null })
    );
    let entry = json!({
        "schemaVersion": 1, "accountLinkId": "hosted-one", "profileId": profile,
        "idempotencyKey": "a".repeat(64), "mergedFingerprint": "b".repeat(64), "baselineFingerprint": "c".repeat(64),
        "outboxHighWater": 0, "localWrites": [], "hostedWrites": [], "mergedEntities": [], "localRows": [],
        "dayNoteCheckpointKeys": [], "firstLink": false, "createdAt": "2026-12-01T15:00:00.000Z",
    });
    let read = r#"{"nativeCommand":"auth_read_sync_journal","args":{}}"#;
    assert_eq!(invoke(handle, read), json!({ "result": null }));
    assert_eq!(
        invoke(handle, &format!(r#"{{"nativeCommand":"auth_write_sync_journal","args":{{"entry":{entry}}}}}"#)),
        json!({ "result": null })
    );
    assert_eq!(invoke(handle, read), json!({ "result": entry }));
    // The entry is on disk: a reopened store reads it.
    assert!(cadence_local_store_close(handle));
    let handle = open(&path);
    assert_eq!(invoke(handle, read), json!({ "result": entry }));
    let clear = |key: &str| format!(r#"{{"nativeCommand":"auth_clear_sync_journal","args":{{"idempotencyKey":"{key}"}}}}"#);
    assert_eq!(invoke(handle, &clear(&"d".repeat(64))), json!({ "result": null }));
    assert_eq!(invoke(handle, read), json!({ "result": entry }));
    assert_eq!(invoke(handle, &clear(&"a".repeat(64))), json!({ "result": null }));
    assert_eq!(invoke(handle, read), json!({ "result": null }));
    assert!(cadence_local_store_close(handle));
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

#[test]
fn the_delta_store_commands_answer_through_the_c_abi() {
    // Ticket 410: the delta store commands use the harness's nativeCommand shape too.
    let path = database("delta");
    let handle = open(&path);
    let profile = invoke(handle, r#"{"operation":"readProfile"}"#)["result"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let category = invoke(handle, &format!(r#"{{"operation":"readCategories","profileId":"{profile}"}}"#))["result"][0]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    // No baseline yet: no delta context.
    let context = format!(r#"{{"nativeCommand":"auth_read_sync_delta_context","args":{{"profileId":"{profile}"}}}}"#);
    assert_eq!(invoke(handle, &context), json!({ "result": null }));
    let rows = invoke(
        handle,
        &format!(r#"{{"nativeCommand":"auth_read_sync_rows","args":{{"profileId":"{profile}","keys":[["category","{category}"]],"sinceMark":0}}}}"#),
    );
    assert_eq!(rows["result"]["logMark"], 0);
    assert_eq!(rows["result"]["newLogKeys"], json!([]));
    assert_eq!(rows["result"]["rows"][0]["baseline"], Value::Null);
    assert_eq!(rows["result"]["rows"][0]["local"]["id"], category.as_str());
    // Shapes are checked: an unknown argument is an error.
    let refused = invoke(handle, r#"{"nativeCommand":"auth_read_sync_delta_context","args":{"profileId":"x","extra":1}}"#);
    assert!(error(&refused).starts_with("Invalid native contract request"));
    assert!(cadence_local_store_close(handle));
    std::fs::remove_dir_all(path.parent().unwrap()).unwrap();
}

#[test]
fn invalid_json_and_unknown_commands_are_errors() {
    let handle = open(&database("unknown"));
    assert!(error(&invoke(handle, "{not json")).starts_with("Invalid typed local request:"));
    assert!(error(&invoke(handle, r#"{"operation":"dropEverything"}"#))
        .starts_with("Invalid typed local request: unknown variant `dropEverything`"));
    assert_eq!(
        error(&invoke(handle, r#"{"nativeCommand":"auth_secret_get","args":{}}"#)),
        "Unexpected contract command: auth_secret_get"
    );
    assert!(error(&invoke(handle, r#"{"nativeCommand":"#))
        .starts_with("Invalid native contract request:"));
    assert!(cadence_local_store_close(handle));
}

#[test]
fn null_pointers_and_invalid_utf8_are_refused() {
    // open: NULL path, with and without an error out-pointer.
    let mut message = null_mut();
    assert_eq!(unsafe { cadence_local_store_open(null(), &mut message) }, 0);
    assert_eq!(take(message), r#"{"error":"The database path is missing."}"#);
    assert_eq!(unsafe { cadence_local_store_open(null(), null_mut()) }, 0);
    let invalid = [0xff_u8, 0xfe, 0];
    assert_eq!(
        unsafe { cadence_local_store_open(invalid.as_ptr().cast(), &mut message) },
        0
    );
    assert_eq!(
        take(message),
        r#"{"error":"The database path is not valid UTF-8."}"#
    );
    // A path SQLite cannot open is the store's own error.
    let missing = c("/cadence-missing-folder/cadence.sqlite3");
    assert_eq!(
        unsafe { cadence_local_store_open(missing.as_ptr(), &mut message) },
        0
    );
    assert!(error(&serde_json::from_str(&take(message)).unwrap()).len() > 0);

    let handle = open(&database("null"));
    let answer = unsafe { cadence_local_store_invoke(handle, null()) };
    assert_eq!(take(answer), r#"{"error":"The request is missing."}"#);
    let answer = unsafe { cadence_local_store_invoke(handle, invalid.as_ptr().cast()) };
    assert_eq!(take(answer), r#"{"error":"The request is not valid UTF-8."}"#);
    assert!(!unsafe { cadence_local_store_free(null_mut()) });
    assert!(!cadence_local_store_close(0));
    assert!(cadence_local_store_close(handle));
}

#[test]
fn a_panic_inside_a_request_is_an_error_not_an_abort() {
    let path = database("panic");
    let handle = open(&path);
    assert_eq!(
        error(&invoke(handle, PANIC_FOR_TEST)),
        "The local store failed while handling the request."
    );
    // As in the desktop app, the poisoned connection lock refuses later requests...
    assert_eq!(
        error(&invoke(handle, r#"{"operation":"readProfile"}"#)),
        "The local database lock is unavailable."
    );
    // ...until the store is closed and opened again.
    assert!(cadence_local_store_close(handle));
    let reopened = open(&path);
    assert!(invoke(reopened, r#"{"operation":"readProfile"}"#)["result"]["id"].is_string());
    assert!(cadence_local_store_close(reopened));
}

#[test]
fn use_after_close_and_double_close_are_errors() {
    let handle = open(&database("closed"));
    assert!(cadence_local_store_close(handle));
    assert!(!cadence_local_store_close(handle));
    assert_eq!(
        error(&invoke(handle, r#"{"operation":"readProfile"}"#)),
        "The local store is closed."
    );
    assert_eq!(
        error(&invoke(u64::MAX, r#"{"operation":"readProfile"}"#)),
        "The local store is closed."
    );
}

#[test]
fn a_string_is_freed_once_and_foreign_pointers_are_refused() {
    let handle = open(&database("free"));
    let request = c(r#"{"operation":"readProfile"}"#);
    let answer = unsafe { cadence_local_store_invoke(handle, request.as_ptr()) };
    assert!(table(&STRINGS).contains(&(answer as usize)));
    assert!(unsafe { cadence_local_store_free(answer) });
    assert!(!table(&STRINGS).contains(&(answer as usize)));
    // A second free is refused while no newer answer reuses the address.
    if !table(&STRINGS).contains(&(answer as usize)) {
        assert!(!unsafe { cadence_local_store_free(answer) });
    }
    // A string this library did not return is never released.
    let foreign = c("not ours").into_raw();
    assert!(!unsafe { cadence_local_store_free(foreign) });
    drop(unsafe { CString::from_raw(foreign) });
    assert!(cadence_local_store_close(handle));
}

#[test]
fn requests_from_several_threads_are_serialized_and_close_is_safe_meanwhile() {
    let handle = open(&database("threads"));
    let workers: Vec<_> = (0..8)
        .map(|_| {
            std::thread::spawn(move || {
                let mut answered = 0;
                for _ in 0..25 {
                    let answer = invoke(handle, r#"{"operation":"readProfile"}"#);
                    if answer["result"]["id"].is_string() {
                        answered += 1;
                    } else {
                        assert_eq!(error(&answer), "The local store is closed.");
                    }
                }
                answered
            })
        })
        .collect();
    std::thread::sleep(std::time::Duration::from_millis(20));
    assert!(cadence_local_store_close(handle));
    let answered: usize = workers.into_iter().map(|worker| worker.join().unwrap()).sum();
    assert!(answered <= 200);
    assert_eq!(
        error(&invoke(handle, r#"{"operation":"readProfile"}"#)),
        "The local store is closed."
    );
}

#[test]
fn the_header_declares_exactly_the_exported_functions() {
    let header = include_str!("../include/cadence_local_store.h");
    let source = include_str!("lib.rs");
    let declared: BTreeSet<&str> = header
        .split(|character: char| !(character.is_alphanumeric() || character == '_'))
        .filter(|word| word.starts_with("cadence_local_store_"))
        .collect();
    let exported: BTreeSet<&str> = source
        .split("extern \"C\" fn ")
        .skip(1)
        .map(|rest| rest.split('(').next().unwrap())
        .collect();
    assert_eq!(declared, exported);
    for declaration in [
        "uint64_t cadence_local_store_open(const char *path, char **error_out);",
        "char *cadence_local_store_invoke(uint64_t handle, const char *request);",
        "bool cadence_local_store_close(uint64_t handle);",
        "bool cadence_local_store_free(char *value);",
    ] {
        assert!(header.contains(declaration), "the header lacks {declaration}");
    }
    assert_eq!(source.matches("#[no_mangle]").count(), exported.len());
}
