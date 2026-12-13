//! Ticket 407 replaced the `/bin/df -Pk` subprocess with `statfs`/`statvfs`. These tests
//! show the storage recovery preflight still sees the number `df` reports, so its
//! thresholds (three times the database and WAL, then the copy sizes) are unchanged.

use super::available_bytes;
use std::path::Path;

/// What `df -Pk` reports as available for `path`, in bytes, parsed the way the old code did.
fn df_available_bytes(path: &Path) -> u64 {
    let output = std::process::Command::new("df")
        .args(["-Pk"])
        .arg(path)
        .output()
        .expect("df runs on every development and CI host");
    assert!(output.status.success());
    let blocks: u64 = std::str::from_utf8(&output.stdout)
        .unwrap()
        .lines()
        .last()
        .and_then(|line| line.split_whitespace().nth(3))
        .and_then(|value| value.parse().ok())
        .expect("df -Pk prints the available KiB in the fourth column");
    blocks * 1024
}

#[test]
fn free_space_matches_df_in_whole_kibibytes() {
    let directory = std::env::temp_dir();
    let before = df_available_bytes(&directory);
    let native = available_bytes(&directory).unwrap();
    let after = df_available_bytes(&directory);
    assert_eq!(native % 1024, 0, "df reported whole KiB, so the native call does too");
    // Other processes write to the same disk between the three reads; allow for that,
    // and for GNU df rounding up where this rounds down.
    let low = before.min(after).saturating_sub(64 * 1024 * 1024);
    let high = before.max(after) + 64 * 1024 * 1024;
    assert!(
        (low..=high).contains(&native),
        "native {native} bytes, df {before} and {after} bytes"
    );
}

#[test]
fn free_space_of_a_missing_folder_fails_with_the_old_message() {
    assert_eq!(
        available_bytes(Path::new("/cadence-missing-folder/for-free-space")).unwrap_err(),
        "Storage recovery could not read available disk space."
    );
}

#[test]
fn free_space_of_a_path_with_a_nul_byte_fails_with_the_old_message() {
    use std::os::unix::ffi::OsStrExt;
    let path = Path::new(std::ffi::OsStr::from_bytes(b"/tmp/with\0nul"));
    assert_eq!(
        available_bytes(path).unwrap_err(),
        "Storage recovery could not read available disk space."
    );
}
