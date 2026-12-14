//! The account-mode guards behind the desktop's database info, restore and disconnect
//! commands. Moved from `apps/desktop/src-tauri/src/files.rs` (Ticket 407) with the
//! store; only the module paths changed.

use crate::{is_local_mode, require_local_mode};

#[test]
fn database_info_mode_follows_account_metadata() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE account_link_metadata(local_profile_id TEXT PRIMARY KEY); INSERT INTO account_link_metadata VALUES('local-profile');").unwrap();
    assert!(!is_local_mode(&db).unwrap());
    db.execute("DELETE FROM account_link_metadata", []).unwrap();
    assert!(is_local_mode(&db).unwrap());
}

#[test]
fn restore_guard_rejects_linked_mode_before_file_work() {
    let db = rusqlite::Connection::open_in_memory().unwrap();
    db.execute_batch("CREATE TABLE account_link_metadata(local_profile_id TEXT PRIMARY KEY); INSERT INTO account_link_metadata VALUES('local-profile');").unwrap();
    assert_eq!(
        require_local_mode(&db).unwrap_err(),
        "Disconnect the account before restoring a database."
    );
    db.execute("DELETE FROM account_link_metadata", []).unwrap();
    require_local_mode(&db).unwrap();
}

#[test]
fn restore_rechecks_account_mode_after_the_picker_boundary() {
    let directory =
        std::env::temp_dir().join(format!("cadence-restore-mode-race-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&directory);
    std::fs::create_dir_all(&directory).unwrap();
    let live = directory.join("cadence.sqlite3");
    let backup = directory.join("backup.sqlite3");
    let store = crate::open(&live).unwrap();
    crate::backup_database(&store, &live, &backup).unwrap();
    {
        let db = store.0.lock().unwrap();
        let profile: String = db
            .query_row("SELECT id FROM profiles", [], |row| row.get(0))
            .unwrap();
        db.execute("INSERT INTO account_link_metadata VALUES(?1,'hosted-one',NULL,'2026-09-01T00:00:00Z')", [profile]).unwrap();
    }
    assert_eq!(
        crate::restore_database(&store, &live, &backup).unwrap_err(),
        "Disconnect the account before restoring a database."
    );
    std::fs::remove_dir_all(directory).unwrap();
}
