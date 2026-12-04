#!/usr/bin/env node
// Fails when a change edits, deletes or renames an existing migration.
//
//   node scripts/check-migrations-immutable.mjs
//
// Compares the working tree (committed, staged and unstaged changes) with the
// merge base of HEAD and origin/main. A migration file may only be added.
// Exits 0 with a note when Git, the repository data or origin/main is missing,
// for example in the Dagger containers.
//
// The decision is in exported pure functions; tests use in-memory input
// (tests/governance-migrations-immutable.test.ts).

import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MIGRATION_DIRECTORIES = ["supabase/migrations/", "apps/desktop/src-tauri/migrations/"];

const STATUS_WORDS = { M: "modified", D: "deleted", R: "renamed", C: "copied", T: "type changed", U: "unmerged" };

/**
 * Parses `git diff --name-status -z` output into [{ status, path, newPath? }].
 * Rename and copy records (R100, C75) carry two paths.
 */
export function parseNameStatus(text) {
  const fields = text.split("\0");
  const entries = [];
  for (let index = 0; index < fields.length; ) {
    const status = fields[index];
    if (!status) {
      index += 1;
      continue;
    }
    if (/^[RC]/.test(status)) {
      entries.push({ status, path: fields[index + 1], newPath: fields[index + 2] });
      index += 3;
    } else {
      entries.push({ status, path: fields[index + 1] });
      index += 2;
    }
  }
  return entries.filter((entry) => typeof entry.path === "string" && entry.path.length > 0);
}

function isMigration(file) {
  return MIGRATION_DIRECTORIES.some((directory) => file.startsWith(directory));
}

/**
 * Returns the changes that touch an existing migration. An added file passes.
 * A rename or copy fails when its source is a migration; its destination is a
 * new file and passes on its own.
 */
export function findMigrationViolations(entries) {
  const violations = [];
  for (const entry of entries) {
    const kind = entry.status[0];
    if (kind === "A") continue;
    if (!isMigration(entry.path)) continue;
    if (kind === "C") continue; // The source of a copy is unchanged.
    violations.push({ path: entry.path, change: STATUS_WORDS[kind] ?? `changed (${entry.status})` });
  }
  return violations;
}

export function formatMigrationViolations(violations) {
  return [
    "Existing migrations must not change. This change touches:",
    ...violations.map((violation) => `  - ${violation.path} (${violation.change})`),
    "",
    "Why: later migrations patch function bodies by matching the text of earlier ones, tests",
    "read migration files, and a migration that already ran on the hosted database or on an",
    "installed Mac never runs again. Reformatting counts as a change.",
    "",
    "Fix: restore each file (`git checkout $(git merge-base HEAD origin/main) -- <path>`) and put",
    "the change in a new migration. Hosted schema: `npm run supabase -- migration new <name>`.",
    "Desktop SQLite: the next numbered file in apps/desktop/src-tauri/migrations/ (run",
    "`npm run ids:next` for the number).",
  ].join("\n");
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) return null;
  return result.stdout;
}

export function main(root = process.cwd()) {
  if (git(["rev-parse", "--git-dir"], root) === null) {
    console.log("Migration immutability: skipped, this is not a Git checkout or Git is unavailable.");
    return 0;
  }
  if (git(["rev-parse", "--verify", "--quiet", "origin/main^{commit}"], root) === null) {
    console.log("Migration immutability: skipped, origin/main is not available here.");
    return 0;
  }
  const base = git(["merge-base", "HEAD", "origin/main"], root)?.trim();
  if (!base) {
    console.log("Migration immutability: skipped, HEAD and origin/main have no merge base.");
    return 0;
  }
  const diff = git(["diff", "--name-status", "--no-renames", "-z", base, "--", ...MIGRATION_DIRECTORIES], root);
  if (diff === null) {
    console.log("Migration immutability: skipped, `git diff` failed.");
    return 0;
  }
  const violations = findMigrationViolations(parseNameStatus(diff));
  if (violations.length > 0) {
    console.error(formatMigrationViolations(violations));
    return 1;
  }
  console.log(`Migration immutability: no existing migration changed since ${base.slice(0, 8)}.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
