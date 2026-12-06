import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  findMigrationViolations,
  formatMigrationViolations,
  main,
  parseNameStatus,
} from "../scripts/check-migrations-immutable.mjs";

/**
 * scripts/check-migrations-immutable.mjs: an existing migration may not be
 * edited, deleted or renamed. Git runs only in throwaway repositories.
 */

const script = path.resolve(__dirname, "..", "scripts", "check-migrations-immutable.mjs");
const temporary: string[] = [];

const gitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
};

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, env: gitEnv, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

function write(root: string, file: string, text: string) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
}

let baseRepo = "";

beforeAll(() => {
  baseRepo = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-migrations-base-"));
  temporary.push(baseRepo);
  git(baseRepo, "init", "--quiet", "--initial-branch=main");
  write(baseRepo, "supabase/migrations/20260101000000_first.sql", "create table public.a (id uuid);\n");
  write(baseRepo, "apps/desktop/src-tauri/migrations/0001_first.sql", "create table a (id text);\n");
  write(baseRepo, "README.md", "x\n");
  git(baseRepo, "add", ".");
  git(baseRepo, "commit", "--quiet", "-m", "base");
  git(baseRepo, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(baseRepo, "switch", "--quiet", "-c", "feature");
});

/** Copies the base repository whose origin/main holds one hosted and one desktop migration. */
function repository() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-migrations-"));
  temporary.push(root);
  fs.cpSync(baseRepo, root, { recursive: true });
  return root;
}

function runInProcess(root: string) {
  let stdout = "";
  let stderr = "";
  const log = vi.spyOn(console, "log").mockImplementation((...args) => { stdout += `${args.join(" ")}\n`; });
  const err = vi.spyOn(console, "error").mockImplementation((...args) => { stderr += `${args.join(" ")}\n`; });
  try {
    return { status: main(root), stdout, stderr };
  } finally {
    log.mockRestore();
    err.mockRestore();
  }
}

function runCli(root: string, extraEnv: Record<string, string | undefined> = {}) {
  return spawnSync(process.execPath, [script], { cwd: root, env: { ...gitEnv, ...extraEnv }, encoding: "utf8" });
}

afterAll(() => {
  for (const root of temporary) fs.rmSync(root, { recursive: true, force: true });
});

describe("findMigrationViolations", () => {
  it("passes added migrations and changes outside the migration directories", () => {
    expect(
      findMigrationViolations([
        { status: "A", path: "supabase/migrations/20270101000000_new.sql" },
        { status: "A", path: "apps/desktop/src-tauri/migrations/0099_new.sql" },
        { status: "M", path: "lib/db/behaviors.repo.ts" },
        { status: "D", path: "docs/supabase/migrations/notes.md" },
      ]),
    ).toEqual([]);
  });

  it("fails a modified, deleted or renamed migration in either directory", () => {
    expect(
      findMigrationViolations([
        { status: "M", path: "supabase/migrations/20260607204951_create_database_schema.sql" },
        { status: "D", path: "apps/desktop/src-tauri/migrations/0001_current_local_model.sql" },
        { status: "R100", path: "supabase/migrations/a.sql", newPath: "supabase/migrations/b.sql" },
        { status: "T", path: "supabase/migrations/c.sql" },
      ]),
    ).toEqual([
      { path: "supabase/migrations/20260607204951_create_database_schema.sql", change: "modified" },
      { path: "apps/desktop/src-tauri/migrations/0001_current_local_model.sql", change: "deleted" },
      { path: "supabase/migrations/a.sql", change: "renamed" },
      { path: "supabase/migrations/c.sql", change: "type changed" },
    ]);
  });

  it("says why and what to do instead", () => {
    const message = formatMigrationViolations([{ path: "supabase/migrations/a.sql", change: "modified" }]);
    expect(message).toContain("supabase/migrations/a.sql (modified)");
    expect(message).toContain("patch function bodies by matching the text");
    expect(message).toContain("tests");
    expect(message).toContain("new migration");
  });
});

describe("parseNameStatus", () => {
  it("reads plain and rename records from -z output", () => {
    expect(parseNameStatus("M\0a.sql\0R100\0old.sql\0new.sql\0A\0b c.sql\0")).toEqual([
      { status: "M", path: "a.sql" },
      { status: "R100", path: "old.sql", newPath: "new.sql" },
      { status: "A", path: "b c.sql" },
    ]);
    expect(parseNameStatus("")).toEqual([]);
  });
});

describe("check-migrations-immutable.mjs", () => {
  it("passes when a branch only adds migrations", () => {
    const root = repository();
    write(root, "supabase/migrations/20260201000000_second.sql", "alter table public.a add column b int;\n");
    git(root, "add", ".");
    git(root, "commit", "--quiet", "-m", "add");
    write(root, "apps/desktop/src-tauri/migrations/0002_second.sql", "select 1;\n"); // untracked
    const result = runInProcess(root);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("no existing migration changed");
  });

  it("fails on a committed edit, an uncommitted edit, a deletion and a rename (including CLI exit code)", () => {
    const committed = repository();
    write(committed, "supabase/migrations/20260101000000_first.sql", "create table public.a (id uuid, b int);\n");
    git(committed, "commit", "--quiet", "-am", "edit");
    const committedResult = runCli(committed);
    expect(committedResult.status).toBe(1);
    expect(committedResult.stderr).toContain("supabase/migrations/20260101000000_first.sql (modified)");

    const uncommitted = repository();
    write(uncommitted, "apps/desktop/src-tauri/migrations/0001_first.sql", "create table a (id text) strict;\n");
    const uncommittedResult = runInProcess(uncommitted);
    expect(uncommittedResult.status).toBe(1);
    expect(uncommittedResult.stderr).toContain("apps/desktop/src-tauri/migrations/0001_first.sql (modified)");

    const renamed = repository();
    git(renamed, "mv", "supabase/migrations/20260101000000_first.sql", "supabase/migrations/20260101000001_first.sql");
    git(renamed, "rm", "--quiet", "apps/desktop/src-tauri/migrations/0001_first.sql");
    git(renamed, "commit", "--quiet", "-m", "move");
    const renamedResult = runInProcess(renamed);
    expect(renamedResult.status).toBe(1);
    expect(renamedResult.stderr).toContain("supabase/migrations/20260101000000_first.sql (deleted)");
    expect(renamedResult.stderr).toContain("apps/desktop/src-tauri/migrations/0001_first.sql (deleted)");
  });

  it("exits 0 with a note outside a Git checkout or without origin/main", () => {
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-migrations-plain-"));
    temporary.push(plain);
    const plainResult = runCli(plain, { GIT_CEILING_DIRECTORIES: path.dirname(plain) });
    expect(plainResult.status).toBe(0);
    expect(plainResult.stdout).toContain("skipped");

    const noRemote = repository();
    git(noRemote, "update-ref", "-d", "refs/remotes/origin/main");
    write(noRemote, "supabase/migrations/20260101000000_first.sql", "changed\n");
    const noRemoteResult = runInProcess(noRemote);
    expect(noRemoteResult.status).toBe(0);
    expect(noRemoteResult.stdout).toContain("origin/main is not available");
  });
});
