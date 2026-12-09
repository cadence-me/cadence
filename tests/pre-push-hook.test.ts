import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Runs the real .githooks/pre-push through `git push` in throwaway
 * repositories. Stub npm, npx and node on PATH record what the hook runs, so
 * no real check or test runs here.
 */

const repoRoot = path.resolve(__dirname, "..");
const hooksDir = path.join(repoRoot, ".githooks");
const BLOCKED =
  "push blocked by .githooks/pre-push; fix the check or set CADENCE_SKIP_PRE_PUSH=1 and say why in the PR";

let tmp: string;
let stubBin: string;

const baseEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
};
delete baseEnv.CADENCE_ALLOW_STALE_BRANCH;
delete baseEnv.CADENCE_SKIP_PRE_PUSH;
delete baseEnv.CLAUDE_CODE_REMOTE;

function writeStub(name: string, body: string) {
  const file = path.join(stubBin, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(file, 0o755);
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-pre-push-"));
  stubBin = path.join(tmp, "bin");
  fs.mkdirSync(stubBin);
  // `npm run --silent <check>` fails when STUB_FAIL names that check.
  writeStub(
    "npm",
    [
      'echo "npm $*" >>"$STUB_LOG"',
      'if [ -n "$STUB_FAIL" ] && [ "$3" = "$STUB_FAIL" ]; then echo "stub $3 failed: count is stale"; exit 1; fi',
      "exit 0",
    ].join("\n"),
  );
  writeStub(
    "npx",
    [
      'echo "npx $*" >>"$STUB_LOG"',
      'if [ -n "$STUB_FAIL" ] && [ "$2" = "$STUB_FAIL" ]; then echo "stub vitest $2 failed"; exit 1; fi',
      "exit 0",
    ].join("\n"),
  );
  // Report Node 24 so the hook never puts the machine's real Node 24 ahead of the stubs.
  writeStub("node", "echo 24");
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

type Result = { status: number; stdout: string; stderr: string };

function run(cwd: string, args: string[], env: Record<string, string> = {}): Promise<Result> {
  const childEnv = { ...baseEnv, PATH: `${stubBin}:${process.env.PATH}`, ...env };
  return new Promise((resolve) => {
    execFile("git", args, { cwd, encoding: "utf8", env: childEnv }, (error, stdout, stderr) => {
      const code = (error as { code?: unknown } | null)?.code;
      resolve({ status: error ? (typeof code === "number" ? code : -1) : 0, stdout, stderr });
    });
  });
}

async function git(cwd: string, ...args: string[]) {
  // Setup commands bypass both hooks; the orphan branch case needs the branch guard off.
  const result = await run(cwd, args, { CADENCE_SKIP_PRE_PUSH: "1", CADENCE_ALLOW_STALE_BRANCH: "1" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.trim();
}

let template: string;

/** A clone with origin/main, a feature branch with one .ts change, and node_modules. */
beforeAll(async () => {
  template = path.join(tmp, "template");
  fs.mkdirSync(template);
  await git(template, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  await git(template, "clone", "--quiet", "origin.git", "work");
  const work = path.join(template, "work");
  fs.mkdirSync(path.join(work, "tests"));
  fs.writeFileSync(path.join(work, "tests", "scheduled-for-drift.test.ts"), "// governance\n");
  fs.writeFileSync(path.join(work, "README.md"), "base\n");
  await git(work, "add", ".");
  await git(work, "commit", "--quiet", "-m", "base");
  await git(work, "push", "--quiet", "origin", "main");
  await git(work, "config", "core.hooksPath", hooksDir);
  await git(work, "switch", "--quiet", "-c", "feature", "origin/main");
  fs.mkdirSync(path.join(work, "src"));
  fs.writeFileSync(path.join(work, "src", "a.ts"), "export const a = 1;\n");
  fs.writeFileSync(path.join(work, "README.md"), "changed\n");
  await git(work, "add", ".");
  await git(work, "commit", "--quiet", "-m", "feature");
  fs.mkdirSync(path.join(work, "node_modules"));
});

/** A private copy of the template whose clone pushes to the copy's own origin. */
async function makeRepo(name: string) {
  const dir = path.join(tmp, name);
  fs.cpSync(template, dir, { recursive: true });
  const work = path.join(dir, "work");
  await git(work, "remote", "set-url", "origin", path.join(dir, "origin.git"));
  const log = path.join(dir, "calls.log");
  fs.writeFileSync(log, "");
  return { work, log, calls: () => fs.readFileSync(log, "utf8") };
}

describe("pre-push hook", () => {
  it.concurrent("runs the fast checks, the governance tests and vitest related, one line per step", async () => {
    const repo = await makeRepo("pass");
    const result = await run(repo.work, ["push", "--quiet", "origin", "feature"], { STUB_LOG: repo.log });
    expect(result.status).toBe(0);
    const calls = repo.calls();
    for (const check of ["codegen:check", "agents:check", "map:check", "resolvers:check", "migrations:check", "changes:check"]) {
      expect(calls).toContain(`npm run --silent ${check}`);
      expect(result.stderr).toMatch(new RegExp(`pre-push: ok   ${check} \\(\\d+ s\\)`));
    }
    expect(calls).toContain(
      "npx vitest run tests/scheduled-for-drift.test.ts --exclude=.local/** --exclude=.claude/** " +
        "--exclude=tests/acceptance-web-client/**",
    );
    // Only the .ts file is passed; README.md is not.
    expect(calls).toContain(
      "npx vitest related --run --passWithNoTests src/a.ts --exclude=.local/** --exclude=.claude/** " +
        "--exclude=tests/acceptance-web-client/**",
    );
    expect(result.stderr).toContain("pre-push: ok   vitest related for 1 changed file(s)");
    expect(result.stderr).not.toContain(BLOCKED);
    expect(await git(repo.work, "ls-remote", "origin", "refs/heads/feature")).not.toBe("");
  });

  it.concurrent("blocks the push when a check fails and prints that check's output", async () => {
    const repo = await makeRepo("fail");
    const result = await run(repo.work, ["push", "--quiet", "origin", "feature"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "map:check",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("pre-push: FAIL map:check");
    expect(result.stderr).toContain("stub map:check failed: count is stale");
    expect(result.stderr).toContain(BLOCKED);
    // The other checks still ran, so one push shows every failure.
    expect(repo.calls()).toContain("npm run --silent resolvers:check");
    expect(await git(repo.work, "ls-remote", "origin", "refs/heads/feature")).toBe("");
  });

  it.concurrent("blocks the push when the related tests fail", async () => {
    const repo = await makeRepo("fail-related");
    const result = await run(repo.work, ["push", "--quiet", "origin", "feature"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "related",
    });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("pre-push: FAIL vitest related for 1 changed file(s)");
    expect(result.stderr).toContain(BLOCKED);
  });

  it.concurrent("lets a push that only deletes refs through without running checks", async () => {
    const repo = await makeRepo("delete");
    await git(repo.work, "push", "--quiet", "origin", "feature");
    const result = await run(repo.work, ["push", "--quiet", "origin", ":feature"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "agents:check",
    });
    expect(result.status).toBe(0);
    expect(repo.calls()).toBe("");
    expect(await git(repo.work, "ls-remote", "origin", "refs/heads/feature")).toBe("");
  });

  it.concurrent("skips with a note when origin/main does not exist", async () => {
    const repo = await makeRepo("no-base");
    await git(repo.work, "update-ref", "-d", "refs/remotes/origin/main");
    const result = await run(repo.work, ["push", "--quiet", "origin", "feature"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "agents:check",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("pre-push: origin/main does not exist here; checks skipped.");
    expect(repo.calls()).toBe("");
  });

  it.concurrent("skips with a note when merge-base finds no common commit", async () => {
    const repo = await makeRepo("no-merge-base");
    await git(repo.work, "switch", "--quiet", "--orphan", "unrelated");
    await git(repo.work, "commit", "--quiet", "--allow-empty", "-m", "unrelated");
    const result = await run(repo.work, ["push", "--quiet", "origin", "unrelated"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "agents:check",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("pre-push: git merge-base HEAD origin/main failed; checks skipped.");
    expect(repo.calls()).toBe("");
  });

  it.concurrent("honors CADENCE_SKIP_PRE_PUSH=1", async () => {
    const repo = await makeRepo("skip");
    const result = await run(repo.work, ["push", "--quiet", "origin", "feature"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "agents:check",
      CADENCE_SKIP_PRE_PUSH: "1",
    });
    expect(result.status).toBe(0);
    expect(result.stderr).toContain("pre-push: skipped (CADENCE_SKIP_PRE_PUSH=1).");
    expect(repo.calls()).toBe("");
  });

  it.concurrent("skips in Claude Code cloud sessions and without node_modules", async () => {
    const repo = await makeRepo("cloud");
    const cloud = await run(repo.work, ["push", "--quiet", "origin", "feature"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "agents:check",
      CLAUDE_CODE_REMOTE: "true",
    });
    expect(cloud.status).toBe(0);
    expect(repo.calls()).toBe("");

    await git(repo.work, "push", "--quiet", "origin", ":feature");
    fs.rmSync(path.join(repo.work, "node_modules"), { recursive: true });
    const bare = await run(repo.work, ["push", "--quiet", "origin", "feature"], {
      STUB_LOG: repo.log,
      STUB_FAIL: "agents:check",
    });
    expect(bare.status).toBe(0);
    expect(bare.stderr).toContain("pre-push: node_modules is missing; checks skipped. Run npm ci.");
    expect(repo.calls()).toBe("");
  });

  it.concurrent("skips vitest related when no .ts, .tsx or .mjs file changed", async () => {
    const repo = await makeRepo("docs-only");
    await git(repo.work, "switch", "--quiet", "-c", "docs", "origin/main");
    fs.writeFileSync(path.join(repo.work, "README.md"), "docs only\n");
    await git(repo.work, "commit", "--quiet", "-am", "docs");
    const result = await run(repo.work, ["push", "--quiet", "origin", "docs"], { STUB_LOG: repo.log });
    expect(result.status).toBe(0);
    expect(repo.calls()).not.toContain("vitest related");
    expect(result.stderr).toContain("pre-push: skip vitest related");
  });
});
