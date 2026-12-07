#!/usr/bin/env node
// Safe, clean-only Git worktree and branch reaper
// (AGENTS.md, "Git"; docs/OPERATIONS.md, "Branches and worktrees").
//
//   npm run git:prune
//     Fetches origin, fast-forwards local main, deletes unattached merged local
//     branches, and reports clean merged, dirty, and unmerged sibling worktrees
//     without deleting other sessions' worktrees.
//
//   npm run git:prune -- --worktrees [--min-age-hours 24]
//     Also removes clean sibling worktrees whose HEAD is strictly behind
//     origin/main (never a fresh worktree at origin/main) and whose checkout has
//     been idle for at least --min-age-hours (default 24). Run only with owner
//     approval or from the owner's scheduled cleanup task.
//
//   npm run git:prune -- --dry-run
//     Previews what would change without modifying Git state.
//
// Never uses --force on worktree removal and never deletes dirty or unmerged
// worktrees or branches.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "origin/main";
const FETCH_TIMEOUT_MS = 15_000;
const DEFAULT_MIN_AGE_HOURS = 24;

function git(args, options = {}) {
  const result = spawnSync("git", args, {
    encoding: "utf8",
    timeout: options.timeout ?? 10_000,
    cwd: options.cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return {
    ok: result.status === 0,
    out: (result.stdout ?? "").trim(),
    err: (result.stderr ?? "").trim() || (result.error ? String(result.error.message) : ""),
  };
}

function realPath(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return path.resolve(target);
  }
}

function parseWorktrees(porcelain) {
  return porcelain
    .split("\n\n")
    .map((block) => {
      const entry = {};
      for (const line of block.split("\n")) {
        const [key, ...rest] = line.split(" ");
        entry[key] = rest.join(" ") || true;
      }
      return {
        path: entry.worktree,
        branch: typeof entry.branch === "string" ? entry.branch.replace("refs/heads/", "") : null,
        bare: Boolean(entry.bare),
      };
    })
    .filter((entry) => entry.path);
}

function displayPath(root, target) {
  const rel = path.relative(root, target);
  if (rel === "") return ".";
  return !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : target;
}

function worktreeLastActivityMs(worktreePath) {
  let latest = 0;
  try {
    latest = Math.max(latest, fs.statSync(worktreePath).mtimeMs);
  } catch {
    // ignore
  }
  const gitDirRes = git(["rev-parse", "--git-dir"], { cwd: worktreePath });
  if (gitDirRes.ok && gitDirRes.out) {
    const gitDir = path.resolve(worktreePath, gitDirRes.out);
    for (const file of ["HEAD", "index", "logs/HEAD"]) {
      try {
        latest = Math.max(latest, fs.statSync(path.join(gitDir, file)).mtimeMs);
      } catch {
        // ignore missing files
      }
    }
  }
  return latest;
}

export function parseCliArgs(argv) {
  const dryRun = argv.includes("--dry-run");
  const removeWorktrees = argv.includes("--worktrees");
  let minAgeHours = DEFAULT_MIN_AGE_HOURS;
  const ageIdx = argv.indexOf("--min-age-hours");
  if (ageIdx !== -1 && argv[ageIdx + 1] !== undefined) {
    const parsed = Number(argv[ageIdx + 1]);
    if (Number.isFinite(parsed) && parsed >= 0) minAgeHours = parsed;
  }
  return { dryRun, removeWorktrees, minAgeHours };
}

export function formatPruneReport(result) {
  const lines = [];
  const prefix = result.dryRun ? "[dry-run] " : "";

  if (result.fetchError) {
    return `Git prune aborted: \`git fetch origin --prune\` failed (${result.fetchError}). Nothing was removed.`;
  }

  if (result.mainUpdate) {
    lines.push(`- ${prefix}${result.mainUpdate}`);
  }

  if (result.removedWorktrees.length > 0) {
    const label = result.dryRun ? "Would remove" : "Removed";
    lines.push(
      `- ${prefix}${label} ${result.removedWorktrees.length} clean merged worktree(s):`,
      ...result.removedWorktrees.map(
        (wt) => `  - ${wt.path}${wt.branch ? ` (${wt.branch})` : ""}`,
      ),
    );
  }

  if (result.removedBranches.length > 0) {
    const label = result.dryRun ? "Would delete" : "Deleted";
    lines.push(
      `- ${prefix}${label} ${result.removedBranches.length} merged local branch(es): ${result.removedBranches.join(", ")}.`,
    );
  }

  if (result.candidateMergedWorktrees.length > 0) {
    lines.push(
      `- Clean merged worktree(s) kept (rerun with \`--worktrees\` with owner approval to remove):`,
      ...result.candidateMergedWorktrees.map(
        (wt) => `  - ${wt.path}${wt.branch ? ` (${wt.branch})` : ""}`,
      ),
    );
  }

  if (result.keptRecentWorktrees.length > 0) {
    lines.push(
      `- Kept ${result.keptRecentWorktrees.length} recently active or freshly branched worktree(s):`,
      ...result.keptRecentWorktrees.map(
        (wt) => `  - ${wt.path}${wt.branch ? ` (${wt.branch})` : ""}`,
      ),
    );
  }

  if (result.keptDirtyWorktrees.length > 0) {
    lines.push(
      `- Kept ${result.keptDirtyWorktrees.length} dirty worktree(s) (uncommitted changes):`,
      ...result.keptDirtyWorktrees.map(
        (wt) => `  - ${wt.path}${wt.branch ? ` (${wt.branch})` : ""}`,
      ),
    );
  }

  if (result.keptUnmergedWorktrees.length > 0) {
    lines.push(
      `- Kept ${result.keptUnmergedWorktrees.length} unmerged worktree(s):`,
      ...result.keptUnmergedWorktrees.map(
        (wt) => `  - ${wt.path}${wt.branch ? ` (${wt.branch})` : ""}`,
      ),
    );
  }

  if (result.keptUnmergedBranches.length > 0) {
    lines.push(
      `- Kept ${result.keptUnmergedBranches.length} unmerged local branch(es): ${result.keptUnmergedBranches.join(", ")}.`,
    );
  }

  if (result.errors.length > 0) {
    lines.push(`- Warnings:`, ...result.errors.map((err) => `  - ${err}`));
  }

  if (lines.length === 0) {
    return `${prefix}Git prune: everything is already clean and up to date with ${BASE}.`;
  }

  return [`${prefix}Git prune summary (base: ${BASE}):`, ...lines].join("\n");
}

export function pruneRepository({
  dryRun = false,
  removeWorktrees = false,
  minAgeHours = DEFAULT_MIN_AGE_HOURS,
  nowMs = Date.now(),
  cwd = process.cwd(),
} = {}) {
  const result = {
    dryRun,
    removeWorktrees,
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
  };

  const run = (args, options = {}) => git(args, { cwd, ...options });
  const isAncestor = (a, b) => run(["merge-base", "--is-ancestor", a, b]).ok;

  const topLevel = run(["rev-parse", "--show-toplevel"]);
  if (!topLevel.ok) {
    result.errors.push("Not inside a Git repository.");
    return result;
  }

  const commonDir = realPath(path.resolve(topLevel.out, run(["rev-parse", "--git-common-dir"]).out));
  const mainRoot = realPath(path.dirname(commonDir));
  const here = realPath(topLevel.out);

  if (!dryRun) {
    run(["worktree", "prune"]);
  }

  const fetch = run(["fetch", "origin", "--prune", "--quiet"], { timeout: FETCH_TIMEOUT_MS });
  if (!fetch.ok) {
    result.fetchError = fetch.err.split("\n")[0] || "timed out";
    return result;
  }

  const baseTipRes = run(["rev-parse", "--verify", "--quiet", BASE]);
  if (!baseTipRes.ok) {
    result.errors.push(`Base ref ${BASE} not found.`);
    return result;
  }
  const baseTip = baseTipRes.out;

  const worktrees = parseWorktrees(run(["worktree", "list", "--porcelain"]).out);

  // Fast-forward local main when safe.
  if (run(["rev-parse", "--verify", "--quiet", "refs/heads/main"]).ok) {
    const behind = Number(run(["rev-list", "--count", `main..${BASE}`]).out) || 0;
    if (behind > 0) {
      const mainTree = worktrees.find((entry) => entry.branch === "main");
      if (!isAncestor("main", BASE)) {
        result.errors.push(`Local main has commits not on ${BASE}; skipped fast-forward.`);
      } else if (dryRun) {
        result.mainUpdate = `Would fast-forward local main by ${behind} commit(s) to ${BASE}.`;
      } else if (!mainTree) {
        const moved = run(["update-ref", "refs/heads/main", BASE, run(["rev-parse", "main"]).out]);
        if (moved.ok) {
          result.mainUpdate = `Fast-forwarded local main by ${behind} commit(s) to ${BASE}.`;
        } else {
          result.errors.push(`Failed to fast-forward local main: ${moved.err}`);
        }
      } else {
        const merged = git(["merge", "--ff-only", "--quiet", BASE], { cwd: mainTree.path });
        if (merged.ok) {
          result.mainUpdate = `Fast-forwarded local main by ${behind} commit(s) in ${displayPath(mainRoot, realPath(mainTree.path))}.`;
        } else {
          result.errors.push(`Local main could not fast-forward cleanly in ${mainTree.path}.`);
        }
      }
    }
  }

  // Track branches that remain checked out after pruning worktrees.
  const checkedOut = new Set(worktrees.map((entry) => entry.branch).filter(Boolean));
  const minAgeMs = minAgeHours * 3_600_000;

  for (const entry of worktrees) {
    const full = realPath(entry.path);
    if (entry.bare || full === here || full === mainRoot || !fs.existsSync(full)) continue;

    const label = displayPath(mainRoot, full);
    const dirty = git(["status", "--porcelain"], { cwd: full }).out !== "";
    if (dirty) {
      result.keptDirtyWorktrees.push({ path: label, branch: entry.branch });
      continue;
    }

    const tip = git(["rev-parse", "HEAD"], { cwd: full }).out;
    if (!tip || !isAncestor(tip, BASE)) {
      result.keptUnmergedWorktrees.push({ path: label, branch: entry.branch });
      continue;
    }

    // A worktree sitting directly at origin/main was freshly created for a session.
    if (tip === baseTip) {
      result.keptRecentWorktrees.push({ path: label, branch: entry.branch });
      continue;
    }

    const lastActivity = worktreeLastActivityMs(full);
    if (minAgeMs > 0 && nowMs - lastActivity < minAgeMs) {
      result.keptRecentWorktrees.push({ path: label, branch: entry.branch });
      continue;
    }

    if (!removeWorktrees) {
      result.candidateMergedWorktrees.push({ path: label, branch: entry.branch });
      continue;
    }

    if (dryRun) {
      result.removedWorktrees.push({ path: label, branch: entry.branch });
      if (entry.branch) checkedOut.delete(entry.branch);
    } else {
      const removed = run(["worktree", "remove", entry.path]);
      if (removed.ok) {
        result.removedWorktrees.push({ path: label, branch: entry.branch });
        if (entry.branch) checkedOut.delete(entry.branch);
      } else {
        result.errors.push(`Could not remove worktree ${label}: ${removed.err}`);
      }
    }
  }

  // Delete unattached local branches merged into origin/main (excluding main and checked-out branches).
  const refs = run(["for-each-ref", "--format=%(refname:short)", "refs/heads"]).out;
  for (const branch of refs.split("\n").filter(Boolean)) {
    if (branch === "main" || checkedOut.has(branch)) continue;
    if (isAncestor(branch, BASE)) {
      if (dryRun) {
        result.removedBranches.push(branch);
      } else {
        const deleted = run(["branch", "-D", branch]);
        if (deleted.ok) {
          result.removedBranches.push(branch);
        } else {
          result.errors.push(`Could not delete branch ${branch}: ${deleted.err}`);
        }
      }
    } else {
      result.keptUnmergedBranches.push(branch);
    }
  }

  return result;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const options = parseCliArgs(process.argv.slice(2));
  const result = pruneRepository(options);
  process.stdout.write(`${formatPruneReport(result)}\n`);
  process.exit(result.fetchError ? 1 : 0);
}
