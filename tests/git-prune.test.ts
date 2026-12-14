import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type PruneResult = {
  dryRun: boolean;
  removeWorktrees: boolean;
  fetchError: string | null;
  mainUpdate: string | null;
  removedWorktrees: Array<{ path: string; branch: string | null }>;
  removedBranches: string[];
  candidateMergedWorktrees: Array<{ path: string; branch: string | null }>;
  keptRecentWorktrees: Array<{ path: string; branch: string | null }>;
  keptDirtyWorktrees: Array<{ path: string; branch: string | null }>;
  keptUnmergedWorktrees: Array<{ path: string; branch: string | null }>;
  keptUnmergedBranches: string[];
  errors: string[];
};

type PruneModule = {
  parseCliArgs: (argv: string[]) => { dryRun: boolean; removeWorktrees: boolean; minAgeHours: number };
  pruneRepository: (options?: {
    dryRun?: boolean;
    removeWorktrees?: boolean;
    minAgeHours?: number;
    nowMs?: number;
    cwd?: string;
  }) => PruneResult;
  formatPruneReport: (result: PruneResult) => string;
};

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
delete gitEnv.CADENCE_ALLOW_STALE_BRANCH;

function run(cwd: string, command: string, args: string[]) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", env: gitEnv });
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
}

function git(cwd: string, ...args: string[]) {
  const result = run(cwd, "git", args);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

let pruneMod: PruneModule;
let tmp: string;
let template: string;
const WORKTREES = ["wt-clean-merged", "wt-dirty-merged", "wt-unmerged", "wt-fresh-at-origin"];

beforeAll(async () => {
  // @ts-expect-error The command is a plain Node ESM script.
  pruneMod = await import("../scripts/git-prune.mjs");
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cadence-git-prune-")));
  template = path.join(tmp, "template");
  buildFixture(template);
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function buildFixture(dir: string) {
  fs.mkdirSync(dir);
  git(dir, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  git(dir, "clone", "--quiet", "origin.git", "repo");
  const repo = path.join(dir, "repo");
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "--quiet", "-m", "base");
  git(repo, "push", "--quiet", "origin", "main");

  // Clean merged worktree (strictly behind origin/main once remote advances)
  git(repo, "worktree", "add", "--quiet", "-b", "feat/clean-merged", path.join(dir, "wt-clean-merged"), "origin/main");

  // Dirty merged worktree (must never be removed)
  git(repo, "worktree", "add", "--quiet", "-b", "feat/dirty-merged", path.join(dir, "wt-dirty-merged"), "origin/main");
  fs.writeFileSync(path.join(dir, "wt-dirty-merged", "scratch.txt"), "uncommitted\n");

  // Clean unmerged worktree (must never be removed)
  const wtUnmerged = path.join(dir, "wt-unmerged");
  git(repo, "worktree", "add", "--quiet", "-b", "feat/unmerged", wtUnmerged, "origin/main");
  fs.writeFileSync(path.join(wtUnmerged, "new.txt"), "ahead\n");
  git(wtUnmerged, "add", "new.txt");
  git(wtUnmerged, "commit", "--quiet", "-m", "unmerged work");

  // Standalone merged local branch (no worktree)
  git(repo, "branch", "feat/merged-only", "origin/main");

  // Standalone unmerged local branch (no worktree)
  git(repo, "branch", "feat/unmerged-only", "feat/unmerged");

  // Advance origin/main from another clone
  git(dir, "clone", "--quiet", "origin.git", "other");
  const other = path.join(dir, "other");
  git(other, "commit", "--quiet", "--allow-empty", "-m", "remote advance");
  git(other, "push", "--quiet", "origin", "main");
  git(repo, "fetch", "--quiet", "origin");

  // Freshly created worktree sitting directly at origin/main (must never be removed)
  git(repo, "worktree", "add", "--quiet", "-b", "feat/fresh-at-origin", path.join(dir, "wt-fresh-at-origin"), "origin/main");
}

/** A private copy of the template fixture, with its remote and worktree links repointed. */
function makeFixture(name: string) {
  const dir = path.join(tmp, name);
  fs.cpSync(template, dir, { recursive: true });
  const repo = path.join(dir, "repo");
  const [wtCleanMerged, wtDirtyMerged, wtUnmerged, wtFreshAtOrigin] = WORKTREES.map((wt) => path.join(dir, wt));
  git(repo, "remote", "set-url", "origin", path.join(dir, "origin.git"));
  git(repo, "worktree", "repair", wtCleanMerged, wtDirtyMerged, wtUnmerged, wtFreshAtOrigin);
  return { dir, repo, wtCleanMerged, wtDirtyMerged, wtUnmerged, wtFreshAtOrigin };
}

describe("git-prune", () => {
  it("formats a clean summary when nothing needs pruning", () => {
    const text = pruneMod.formatPruneReport({
      dryRun: false,
      removeWorktrees: false,
      fetchError: null,
      mainUpdate: null,
      removedWorktrees: [],
      removedBranches: [],
      candidateMergedWorktrees: [],
      keptRecentWorktrees: [],
      keptDirtyWorktrees: [],
      keptUnmergedWorktrees: [],
      keptUnmergedBranches: [],
      errors: [],
    });
    expect(text).toContain("already clean and up to date");
  });

  it("does not delete sibling worktrees by default without --worktrees", () => {
    const { repo, wtCleanMerged, wtFreshAtOrigin } = makeFixture("default-safe");
    const futureMs = Date.now() + 48 * 3_600_000;
    const result = pruneMod.pruneRepository({ dryRun: false, nowMs: futureMs, cwd: repo });

    expect(result.fetchError).toBeNull();
    expect(result.errors).toEqual([]);
    expect(result.removedWorktrees).toEqual([]);
    expect(result.candidateMergedWorktrees.map((w) => w.branch)).toEqual(["feat/clean-merged"]);
    expect(result.keptRecentWorktrees.map((w) => w.branch)).toEqual(["feat/fresh-at-origin"]);
    expect(result.removedBranches).toEqual(["feat/merged-only"]);
    expect(fs.existsSync(wtCleanMerged)).toBe(true);
    expect(fs.existsSync(wtFreshAtOrigin)).toBe(true);
  });

  it("keeps recently active merged worktrees under the default 24h age guard", () => {
    const { repo, wtCleanMerged } = makeFixture("age-guard");
    const result = pruneMod.pruneRepository({
      dryRun: false,
      removeWorktrees: true,
      minAgeHours: 24,
      cwd: repo,
    });

    expect(result.removedWorktrees).toEqual([]);
    expect(result.keptRecentWorktrees.map((w) => w.branch).sort()).toEqual([
      "feat/clean-merged",
      "feat/fresh-at-origin",
    ]);
    expect(fs.existsSync(wtCleanMerged)).toBe(true);
  });

  it("previews without removing anything under --dry-run --worktrees", () => {
    const { repo, wtCleanMerged, wtDirtyMerged, wtUnmerged, wtFreshAtOrigin } = makeFixture("dry-run");
    const futureMs = Date.now() + 48 * 3_600_000;
    const result = pruneMod.pruneRepository({
      dryRun: true,
      removeWorktrees: true,
      nowMs: futureMs,
      cwd: repo,
    });

    expect(result.fetchError).toBeNull();
    expect(result.errors).toEqual([]);
    expect(result.removedWorktrees.map((w) => w.branch)).toEqual(["feat/clean-merged"]);
    expect(result.removedBranches.sort()).toEqual(["feat/clean-merged", "feat/merged-only"]);
    expect(result.keptRecentWorktrees.map((w) => w.branch)).toEqual(["feat/fresh-at-origin"]);
    expect(result.keptDirtyWorktrees.map((w) => w.branch)).toEqual(["feat/dirty-merged"]);
    expect(result.keptUnmergedWorktrees.map((w) => w.branch)).toEqual(["feat/unmerged"]);
    expect(result.keptUnmergedBranches).toEqual(["feat/unmerged-only"]);

    expect(fs.existsSync(wtCleanMerged)).toBe(true);
    expect(fs.existsSync(wtFreshAtOrigin)).toBe(true);
    expect(fs.existsSync(wtDirtyMerged)).toBe(true);
    expect(fs.existsSync(wtUnmerged)).toBe(true);

    const report = pruneMod.formatPruneReport(result);
    expect(report).toContain("[dry-run]");
    expect(report).toContain("Would remove 1 clean merged worktree(s)");
  });

  it("removes only idle clean merged worktrees with --worktrees, preserving fresh, dirty, and unmerged state", () => {
    const { repo, wtCleanMerged, wtDirtyMerged, wtUnmerged, wtFreshAtOrigin } = makeFixture("apply");
    const futureMs = Date.now() + 48 * 3_600_000;
    const result = pruneMod.pruneRepository({
      dryRun: false,
      removeWorktrees: true,
      nowMs: futureMs,
      cwd: repo,
    });

    expect(result.fetchError).toBeNull();
    expect(result.errors).toEqual([]);
    expect(result.mainUpdate).toContain("Fast-forwarded local main by 1 commit(s)");
    expect(result.removedWorktrees.map((w) => w.branch)).toEqual(["feat/clean-merged"]);
    expect(result.removedBranches.sort()).toEqual(["feat/clean-merged", "feat/merged-only"]);
    expect(result.keptRecentWorktrees.map((w) => w.branch)).toEqual(["feat/fresh-at-origin"]);
    expect(result.keptDirtyWorktrees.map((w) => w.branch)).toEqual(["feat/dirty-merged"]);
    expect(result.keptUnmergedWorktrees.map((w) => w.branch)).toEqual(["feat/unmerged"]);
    expect(result.keptUnmergedBranches).toEqual(["feat/unmerged-only"]);

    expect(fs.existsSync(wtCleanMerged)).toBe(false);
    expect(fs.existsSync(wtFreshAtOrigin)).toBe(true);
    expect(fs.existsSync(wtDirtyMerged)).toBe(true);
    expect(fs.existsSync(wtUnmerged)).toBe(true);

    const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
    expect(branches).not.toContain("feat/clean-merged");
    expect(branches).not.toContain("feat/merged-only");
    expect(branches).toContain("main");
    expect(branches).toContain("feat/fresh-at-origin");
    expect(branches).toContain("feat/dirty-merged");
    expect(branches).toContain("feat/unmerged");
    expect(branches).toContain("feat/unmerged-only");
  });
});
