#!/usr/bin/env node
// Safe, clean-only Git worktree and branch reaper
// (AGENTS.md, "Git branches and worktrees").
//
//   npm run git:prune              remove clean merged worktrees and local branches
//   npm run git:prune -- --dry-run preview what would be removed without changing Git state
//
// Never uses --force on worktree removal and never deletes dirty or unmerged
// worktrees or branches. Prints a short summary of everything left untouched.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const BASE = "origin/main";
const FETCH_TIMEOUT_MS = 15_000;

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

export function pruneRepository({ dryRun = false, cwd = process.cwd() } = {}) {
  const result = {
    dryRun,
    fetchError: null,
    mainUpdate: null,
    removedWorktrees: [],
    removedBranches: [],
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

  if (!run(["rev-parse", "--verify", "--quiet", BASE]).ok) {
    result.errors.push(`Base ref ${BASE} not found.`);
    return result;
  }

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
    if (tip && isAncestor(tip, BASE)) {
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
    } else {
      result.keptUnmergedWorktrees.push({ path: label, branch: entry.branch });
    }
  }

  // Delete local branches merged into origin/main (excluding main and checked-out branches).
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
  const dryRun = process.argv.includes("--dry-run");
  const result = pruneRepository({ dryRun });
  process.stdout.write(`${formatPruneReport(result)}\n`);
  process.exit(result.fetchError ? 1 : 0);
}
