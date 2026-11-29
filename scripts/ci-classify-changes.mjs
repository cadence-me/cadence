// Fail-open classifier for `.github/workflows/ci.yml`.
// Decides whether a CI run needs the full suite (`run_full=true`: lint, sharded
// tests, web build, desktop/marketing builds) or can take the docs-only fast
// path (`run_full=false`: only this classifier, `checks`, and `verify`).
//
// Policy:
// - Fail open: any unknown path, non-PR/merge_group event, missing or invalid
//   SHA, ambiguous merge-base, empty diff, or git error outputs `run_full=true`.
// - Strict allowlist: only explicitly safe root Markdown files and `docs/**/*.md`
//   files NOT read by any Vitest test or build outside `checks` qualify as
//   docs-only. `tests/ci-classify-changes.test.ts` guards this boundary.

import { spawnSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Root Markdown files that no Vitest test or build reads outside `checks`.
 *
 * Intentionally omitted (must trigger `run_full=true`):
 * - `README.md`: read by `tests/public-content-contract.test.ts`
 * - `LICENSE`: read by `tests/plugins.test.ts` (`scripts/check-plugins.mjs`)
 */
export const SAFE_ROOT_DOCS = new Set([
  "AGENTS.md",
  "DESIGN.md",
  "PRODUCT.md",
  "SECURITY.md",
  "STATUS.md",
  "THIRD_PARTY_NOTICES.md",
]);

// Markdown files under `docs/` read by Vitest tests outside `checks`. Changes
// to any of these must run the full suite (`run_full=true`).
//
// Non-Markdown files under `docs/` (such as `docs/ontology/briefing-workbench.json`,
// `docs/qa/2026-09-08-note-model-evaluation.mjs`, and fixture JSON) are already
// excluded by the `.md`-only allowlist.
export const DOCS_MARKDOWN_EXCLUDED = new Set([
  "docs/DECISIONS.md",
  "docs/MCP_CONTRACT.md",
  "docs/OPERATIONS.md",
  "docs/TICKETS.md",
  "docs/qa/2026-11-26-mcp-apps-spike.md",
  "docs/qa/agent-secrets.md",
  "docs/qa/mcp-directory-submission.md",
]);

const FAST_PATH_EVENTS = new Set(["pull_request", "merge_group"]);
const HEX_SHA_PATTERN = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i;
const ALL_ZERO_SHA_PATTERN = /^0+$/;

/**
 * Returns true only when `filePath` is a safe docs-only repository path.
 * Every unknown, malformed, or non-allowlisted path returns false (fail open).
 *
 * @param {string} filePath
 * @returns {boolean}
 */
export function isDocsOnlyPath(filePath) {
  if (typeof filePath !== "string" || filePath.length === 0) return false;
  if (
    filePath.startsWith("/") ||
    filePath.includes("\\") ||
    filePath.includes("\0") ||
    filePath.includes("\r") ||
    filePath.includes("\n")
  ) {
    return false;
  }

  const segments = filePath.split("/");
  if (segments.some((segment) => segment === "" || segment === "." || segment === "..")) {
    return false;
  }

  if (SAFE_ROOT_DOCS.has(filePath)) return true;

  if (
    segments[0] === "docs" &&
    segments.length >= 2 &&
    filePath.endsWith(".md") &&
    segments[segments.length - 1].length > 3
  ) {
    return !DOCS_MARKDOWN_EXCLUDED.has(filePath);
  }

  return false;
}

/**
 * Classifies a list of changed repository-relative file paths.
 *
 * @param {readonly string[]} changedFiles
 * @returns {{ runFull: boolean, reason: string, changedFiles: string[], nonDocsFiles: string[] }}
 */
export function classifyFiles(changedFiles) {
  if (!Array.isArray(changedFiles) || changedFiles.length === 0) {
    return {
      runFull: true,
      reason: "no changed files detected; running full CI (fail open)",
      changedFiles: [],
      nonDocsFiles: [],
    };
  }

  const normalized = [...changedFiles];
  const nonDocsFiles = normalized.filter((file) => !isDocsOnlyPath(file));

  if (nonDocsFiles.length > 0) {
    return {
      runFull: true,
      reason: `${nonDocsFiles.length} non-docs file(s) changed`,
      changedFiles: normalized,
      nonDocsFiles,
    };
  }

  return {
    runFull: false,
    reason: `all ${normalized.length} changed file(s) match the docs-only allowlist`,
    changedFiles: normalized,
    nonDocsFiles: [],
  };
}

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {{ ok: boolean, stdout: string, stderr: string }}
 */
function runGit(cwd, args) {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    return {
      ok: false,
      stdout: result.stdout ?? "",
      stderr: result.stderr || result.error?.message || `git exited with status ${result.status}`,
    };
  }
  return { ok: true, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isValidCommitSha(value) {
  return typeof value === "string" && HEX_SHA_PATTERN.test(value) && !ALL_ZERO_SHA_PATTERN.test(value);
}

/**
 * Classifies a CI event and git range into `{ runFull, reason, changedFiles, nonDocsFiles }`.
 * Always fails open (`runFull: true`) on non-fast-path events, invalid/missing commits,
 * ambiguous merge-bases, empty diffs, or git failures.
 *
 * @param {{ eventName?: string, baseSha?: string, headSha?: string, cwd?: string }} options
 * @returns {{ runFull: boolean, reason: string, changedFiles: string[], nonDocsFiles: string[] }}
 */
export function classifyChanges(options = {}) {
  const eventName = typeof options.eventName === "string" ? options.eventName.trim() : "";
  const baseSha = typeof options.baseSha === "string" ? options.baseSha.trim() : "";
  const headSha = typeof options.headSha === "string" ? options.headSha.trim() : "";
  const cwd = options.cwd ?? process.cwd();

  if (!FAST_PATH_EVENTS.has(eventName)) {
    return {
      runFull: true,
      reason: `event '${eventName || "<empty>"}' always runs full CI`,
      changedFiles: [],
      nonDocsFiles: [],
    };
  }

  if (!isValidCommitSha(baseSha)) {
    return {
      runFull: true,
      reason: `missing or invalid base SHA '${baseSha || "<empty>"}'; running full CI (fail open)`,
      changedFiles: [],
      nonDocsFiles: [],
    };
  }

  if (!isValidCommitSha(headSha)) {
    return {
      runFull: true,
      reason: `missing or invalid head SHA '${headSha || "<empty>"}'; running full CI (fail open)`,
      changedFiles: [],
      nonDocsFiles: [],
    };
  }

  const resolvedBase = runGit(cwd, ["rev-parse", "--verify", "--quiet", `${baseSha}^{commit}`]);
  if (!resolvedBase.ok || !resolvedBase.stdout.trim()) {
    return {
      runFull: true,
      reason: `base commit ${baseSha.slice(0, 12)} is unavailable; running full CI (fail open)`,
      changedFiles: [],
      nonDocsFiles: [],
    };
  }
  const baseCommit = resolvedBase.stdout.trim();

  const resolvedHead = runGit(cwd, ["rev-parse", "--verify", "--quiet", `${headSha}^{commit}`]);
  if (!resolvedHead.ok || !resolvedHead.stdout.trim()) {
    return {
      runFull: true,
      reason: `head commit ${headSha.slice(0, 12)} is unavailable; running full CI (fail open)`,
      changedFiles: [],
      nonDocsFiles: [],
    };
  }
  const headCommit = resolvedHead.stdout.trim();

  if (baseCommit === headCommit) {
    return {
      runFull: true,
      reason: "base commit equals head commit; running full CI (fail open)",
      changedFiles: [],
      nonDocsFiles: [],
    };
  }

  let diffBase = baseCommit;
  if (eventName === "pull_request") {
    const mergeBase = runGit(cwd, ["merge-base", "--all", baseCommit, headCommit]);
    if (!mergeBase.ok) {
      return {
        runFull: true,
        reason: `could not compute merge-base for ${baseCommit.slice(0, 12)}..${headCommit.slice(0, 12)}; running full CI (fail open)`,
        changedFiles: [],
        nonDocsFiles: [],
      };
    }
    const bases = mergeBase.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (bases.length !== 1) {
      return {
        runFull: true,
        reason: `expected 1 merge-base but found ${bases.length}; running full CI (fail open)`,
        changedFiles: [],
        nonDocsFiles: [],
      };
    }
    diffBase = bases[0];
  }

  const diff = runGit(cwd, [
    "diff",
    "--no-renames",
    "--no-ext-diff",
    "--name-only",
    "-z",
    diffBase,
    headCommit,
  ]);
  if (!diff.ok) {
    return {
      runFull: true,
      reason: `git diff failed for ${diffBase.slice(0, 12)}..${headCommit.slice(0, 12)}; running full CI (fail open)`,
      changedFiles: [],
      nonDocsFiles: [],
    };
  }

  const changedFiles = diff.stdout.split("\0").filter((entry) => entry.length > 0);
  return classifyFiles(changedFiles);
}

/**
 * @param {string[]} argv
 */
function parseArgs(argv) {
  const options = {
    eventName: "",
    baseSha: "",
    headSha: "",
    githubOutput: "",
    cwd: process.cwd(),
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      if (index + 1 >= argv.length) {
        throw new Error(`Missing value for ${arg}`);
      }
      index += 1;
      return argv[index];
    };

    if (arg === "--event") options.eventName = next();
    else if (arg === "--base") options.baseSha = next();
    else if (arg === "--head") options.headSha = next();
    else if (arg === "--github-output") options.githubOutput = next();
    else if (arg === "--cwd") options.cwd = next();
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

function main(argv) {
  const options = parseArgs(argv);
  const result = classifyChanges(options);
  const flag = result.runFull ? "true" : "false";

  console.log(`[ci-classify] event=${options.eventName || "<empty>"} run_full=${flag}: ${result.reason}`);
  if (result.nonDocsFiles.length > 0) {
    console.log("[ci-classify] non-docs files:");
    for (const file of result.nonDocsFiles.slice(0, 10)) {
      console.log(`  ${file}`);
    }
    if (result.nonDocsFiles.length > 10) {
      console.log(`  ... and ${result.nonDocsFiles.length - 10} more`);
    }
  } else if (result.changedFiles.length > 0) {
    console.log("[ci-classify] docs-only files:");
    for (const file of result.changedFiles.slice(0, 10)) {
      console.log(`  ${file}`);
    }
    if (result.changedFiles.length > 10) {
      console.log(`  ... and ${result.changedFiles.length - 10} more`);
    }
  }

  if (options.githubOutput) {
    appendFileSync(options.githubOutput, `run_full=${flag}\n`, "utf8");
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
