import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

type PruneResult = {
  dryRun: boolean;
  fetchError: string | null;
  mainUpdate: string | null;
  removedWorktrees: Array<{ path: string; branch: string | null }>;
  removedBranches: string[];
  keptDirtyWorktrees: Array<{ path: string; branch: string | null }>;
  keptUnmergedWorktrees: Array<{ path: string; branch: string | null }>;
  keptUnmergedBranches: string[];
  errors: string[];
};

type PruneModule = {
  pruneRepository: (options?: { dryRun?: boolean; cwd?: string }) => PruneResult;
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

beforeAll(async () => {
  // @ts-expect-error The command is a plain Node ESM script.
  pruneMod = await import("../scripts/git-prune.mjs");
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-git-prune-"));
});

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function makeFixture(name: string) {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir);
  git(dir, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  git(dir, "clone", "--quiet", "origin.git", "repo");
  const repo = path.join(dir, "repo");
  fs.writeFileSync(path.join(repo, "README.md"), "base\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "--quiet", "-m", "base");
  git(repo, "push", "--quiet", "origin", "main");

  // Clean merged worktree
  const wtCleanMerged = path.join(dir, "wt-clean-merged");
  git(repo, "worktree", "add", "--quiet", "-b", "feat/clean-merged", wtCleanMerged, "origin/main");

  // Dirty merged worktree (must never be removed)
  const wtDirtyMerged = path.join(dir, "wt-dirty-merged");
  git(repo, "worktree", "add", "--quiet", "-b", "feat/dirty-merged", wtDirtyMerged, "origin/main");
  fs.writeFileSync(path.join(wtDirtyMerged, "scratch.txt"), "uncommitted\n");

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

  // Advance origin/main from another clone so main fast-forward is also tested
  git(dir, "clone", "--quiet", "origin.git", "other");
  const other = path.join(dir, "other");
  git(other, "commit", "--quiet", "--allow-empty", "-m", "remote advance");
  git(other, "push", "--quiet", "origin", "main");

  return { dir, repo, wtCleanMerged, wtDirtyMerged, wtUnmerged };
}

describe("git-prune", () => {
  it("formats a clean summary when nothing needs pruning", () => {
    const text = pruneMod.formatPruneReport({
      dryRun: false,
      fetchError: null,
      mainUpdate: null,
      removedWorktrees: [],
      removedBranches: [],
      keptDirtyWorktrees: [],
      keptUnmergedWorktrees: [],
      keptUnmergedBranches: [],
      errors: [],
    });
    expect(text).toContain("already clean and up to date");
  });

  it("previews without removing anything under --dry-run", () => {
    const { repo, wtCleanMerged, wtDirtyMerged, wtUnmerged } = makeFixture("dry-run");
    const result = pruneMod.pruneRepository({ dryRun: true, cwd: repo });

    expect(result.fetchError).toBeNull();
    expect(result.errors).toEqual([]);
    expect(result.removedWorktrees.map((w) => w.branch)).toEqual(["feat/clean-merged"]);
    expect(result.removedBranches.sort()).toEqual(["feat/clean-merged", "feat/merged-only"]);
    expect(result.keptDirtyWorktrees.map((w) => w.branch)).toEqual(["feat/dirty-merged"]);
    expect(result.keptUnmergedWorktrees.map((w) => w.branch)).toEqual(["feat/unmerged"]);
    expect(result.keptUnmergedBranches).toEqual(["feat/unmerged-only"]);

    // Nothing actually removed on disk or in git refs.
    expect(fs.existsSync(wtCleanMerged)).toBe(true);
    expect(fs.existsSync(wtDirtyMerged)).toBe(true);
    expect(fs.existsSync(wtUnmerged)).toBe(true);
    const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
    expect(branches).toContain("feat/clean-merged");
    expect(branches).toContain("feat/merged-only");

    const report = pruneMod.formatPruneReport(result);
    expect(report).toContain("[dry-run]");
    expect(report).toContain("Would remove 1 clean merged worktree(s)");
  });

  it("removes only clean merged worktrees and merged local branches, preserving dirty and unmerged state", () => {
    const { repo, wtCleanMerged, wtDirtyMerged, wtUnmerged } = makeFixture("apply");
    const result = pruneMod.pruneRepository({ dryRun: false, cwd: repo });

    expect(result.fetchError).toBeNull();
    expect(result.errors).toEqual([]);
    expect(result.mainUpdate).toContain("Fast-forwarded local main by 1 commit(s)");
    expect(result.removedWorktrees.map((w) => w.branch)).toEqual(["feat/clean-merged"]);
    expect(result.removedBranches.sort()).toEqual(["feat/clean-merged", "feat/merged-only"]);
    expect(result.keptDirtyWorktrees.map((w) => w.branch)).toEqual(["feat/dirty-merged"]);
    expect(result.keptUnmergedWorktrees.map((w) => w.branch)).toEqual(["feat/unmerged"]);
    expect(result.keptUnmergedBranches).toEqual(["feat/unmerged-only"]);

    expect(fs.existsSync(wtCleanMerged)).toBe(false);
    expect(fs.existsSync(wtDirtyMerged)).toBe(true);
    expect(fs.existsSync(wtUnmerged)).toBe(true);

    const branches = git(repo, "branch", "--format=%(refname:short)").split("\n");
    expect(branches).not.toContain("feat/clean-merged");
    expect(branches).not.toContain("feat/merged-only");
    expect(branches).toContain("main");
    expect(branches).toContain("feat/dirty-merged");
    expect(branches).toContain("feat/unmerged");
    expect(branches).toContain("feat/unmerged-only");
  });
});
