//! Ticket 407 boundaries of the shared store, checked by `npm run desktop:native:test`
//! and the macOS native CI job:
//!
//! - one SQLite migration chain, byte for byte the files existing Mac databases recorded
//!   (`migrations.sha256` beside this crate's `Cargo.toml`);
//! - no Tauri in this crate or the C ABI crate, directly or transitively;
//! - no subprocess in either crate (iOS forbids them).

use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

const CHAIN: &str = "apps/desktop/src-tauri/migrations";
const MANIFEST: &str = "crates/cadence-local-store/migrations.sha256";
const FIX: &str = "A migration is immutable once written (npm run migrations:check). To add one, add \
    the next numbered file to apps/desktop/src-tauri/migrations/, list it in MIGRATIONS in \
    crates/cadence-local-store/src/db.rs, and append its line to \
    crates/cadence-local-store/migrations.sha256 (cd apps/desktop/src-tauri/migrations && \
    sha256sum <file>).";

fn repository() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// The committed manifest: file name to SHA-256, in `sha256sum` format.
fn manifest() -> BTreeMap<String, String> {
    let text = std::fs::read_to_string(repository().join(MANIFEST)).unwrap();
    let mut entries = BTreeMap::new();
    for line in text.lines() {
        let (hash, name) = line
            .split_once("  ")
            .unwrap_or_else(|| panic!("{MANIFEST}: \"{line}\" is not \"<sha256>  <file>\"."));
        assert!(
            hash.len() == 64 && hash.bytes().all(|byte| byte.is_ascii_hexdigit()),
            "{MANIFEST}: \"{line}\" has no SHA-256."
        );
        assert!(
            entries.insert(name.to_owned(), hash.to_owned()).is_none(),
            "{MANIFEST}: {name} is listed twice."
        );
    }
    entries
}

#[test]
fn the_migration_files_match_the_committed_hashes() {
    let mut files = BTreeMap::new();
    for entry in std::fs::read_dir(repository().join(CHAIN)).unwrap() {
        let entry = entry.unwrap();
        let name = entry.file_name().into_string().unwrap();
        files.insert(name, sha256(&std::fs::read(entry.path()).unwrap()));
    }
    assert_eq!(files, manifest(), "{CHAIN}/ differs from {MANIFEST}. {FIX}");
}

#[test]
fn the_embedded_chain_is_the_committed_chain() {
    let embedded: BTreeMap<String, String> = super::db::MIGRATIONS
        .iter()
        .map(|(version, name, source)| {
            (format!("{version:04}_{name}.sql"), sha256(source.as_bytes()))
        })
        .collect();
    assert_eq!(
        embedded.len(),
        super::db::MIGRATIONS.len(),
        "MIGRATIONS lists a file twice."
    );
    assert_eq!(
        embedded,
        manifest(),
        "MIGRATIONS in db.rs embeds a chain that differs from {MANIFEST}. {FIX}"
    );
    let versions: Vec<i64> = super::db::MIGRATIONS.iter().map(|entry| entry.0).collect();
    assert_eq!(versions, (1..=versions.len() as i64).collect::<Vec<_>>());
}

/// Every `.sql` file and every `migrations` folder in the Rust crates and the desktop app.
fn sql_outside_the_chain(directory: &Path, chain: &Path, found: &mut BTreeSet<String>) {
    for entry in std::fs::read_dir(directory).unwrap() {
        let entry = entry.unwrap();
        let path = entry.path();
        let name = entry.file_name().into_string().unwrap();
        if entry.file_type().unwrap().is_dir() {
            if name.starts_with('.') || ["node_modules", "target", "dist"].contains(&name.as_str())
            {
                continue;
            }
            if path.canonicalize().unwrap() == chain {
                continue;
            }
            if name == "migrations" {
                found.insert(path.display().to_string());
            }
            sql_outside_the_chain(&path, chain, found);
        } else if name.ends_with(".sql") {
            found.insert(path.display().to_string());
        }
    }
}

#[test]
fn there_is_no_second_migration_chain() {
    let root = repository();
    let chain = root.join(CHAIN).canonicalize().unwrap();
    let mut found = BTreeSet::new();
    for directory in ["crates", "apps/desktop"] {
        sql_outside_the_chain(&root.join(directory), &chain, &mut found);
    }
    assert!(
        found.is_empty(),
        "The desktop SQLite schema has one migration chain, {CHAIN}/. Move these into it or \
         delete them: {found:?}"
    );
}

/// Cargo.lock's packages: name to the names of their dependencies, for every version.
fn locked_dependencies() -> BTreeMap<String, BTreeSet<String>> {
    let lock =
        std::fs::read_to_string(repository().join("apps/desktop/src-tauri/Cargo.lock")).unwrap();
    let mut graph: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for block in lock.split("[[package]]").skip(1) {
        let name = block
            .lines()
            .find_map(|line| line.strip_prefix("name = \""))
            .and_then(|rest| rest.strip_suffix('"'))
            .expect("every Cargo.lock package has a name")
            .to_owned();
        let mut dependencies = BTreeSet::new();
        if let Some((_, list)) = block.split_once("dependencies = [") {
            let list = list.split(']').next().unwrap();
            for item in list.split(',') {
                // "name", "name version" or "name version (source)".
                let item = item.trim().trim_matches('"');
                if let Some(dependency) = item.split_whitespace().next() {
                    dependencies.insert(dependency.to_owned());
                }
            }
        }
        graph.entry(name).or_default().extend(dependencies);
    }
    graph
}

#[test]
fn neither_store_crate_depends_on_tauri() {
    let graph = locked_dependencies();
    for root in ["cadence-local-store", "cadence-local-store-ffi"] {
        assert!(graph.contains_key(root), "Cargo.lock has no {root}.");
        // Cargo.lock lists the dependencies of every target and enabled feature, so this
        // closure is never smaller than what `cargo tree -p <root>` prints.
        let mut seen = BTreeSet::new();
        let mut next = vec![root.to_owned()];
        while let Some(name) = next.pop() {
            if seen.insert(name.clone()) {
                next.extend(graph.get(&name).into_iter().flatten().cloned());
            }
        }
        let desktop: Vec<_> = seen
            .iter()
            .filter(|name| {
                name.starts_with("tauri")
                    || ["wry", "tao", "cadence-desktop-spike"].contains(&name.as_str())
            })
            .collect();
        assert!(
            desktop.is_empty(),
            "{root} must build without Tauri (the iPhone app cannot link it), but it reaches \
             {desktop:?}. Keep Tauri code in apps/desktop/src-tauri."
        );
    }
}

fn rust_sources(directory: &Path, found: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(directory).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if path.is_dir() {
            if name != "tests" {
                rust_sources(&path, found);
            }
        } else if name.ends_with(".rs") && !name.ends_with("tests.rs") {
            found.push(path);
        }
    }
}

#[test]
fn neither_store_crate_starts_a_subprocess() {
    let mut sources = Vec::new();
    for crate_source in ["crates/cadence-local-store/src", "crates/cadence-local-store-ffi/src"] {
        rust_sources(&repository().join(crate_source), &mut sources);
    }
    assert!(sources.len() > 20, "the source scan found too few files");
    let offenders: Vec<_> = sources
        .iter()
        .filter(|path| {
            let text = std::fs::read_to_string(path).unwrap();
            text.contains("process::Command") || text.contains("Command::new")
        })
        .map(|path| path.display().to_string())
        .collect();
    assert!(
        offenders.is_empty(),
        "iOS forbids subprocesses, so the store crates start none (tests excepted). Use a \
         direct system call instead: {offenders:?}"
    );
}
