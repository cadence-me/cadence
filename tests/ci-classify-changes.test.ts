import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  classifyChanges,
  classifyFiles,
  DOCS_MARKDOWN_EXCLUDED,
  isDocsOnlyPath,
  SAFE_ROOT_DOCS,
} from "../scripts/ci-classify-changes.mjs";
import { importsOf, listSourceFiles, readIgnoreScriptPaths, REPO_ROOT, toRepoPath } from "./helpers/repo-import-scan";

const CLASSIFIER_SCRIPT = join(REPO_ROOT, "scripts/ci-classify-changes.mjs");
const CI_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/ci.yml");

const GIT_ENV = (() => {
  const env: Record<string, string | undefined> = {
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  for (const [key, value] of Object.entries(process.env)) if (!key.startsWith("GIT_")) env[key] = value;
  return env as NodeJS.ProcessEnv;
})();

const tempDirs: string[] = [];
function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("ci-classify-changes: path allowlist", () => {
  it.each([
    ...["docs/IOS_PLAN.md", "docs/ios-plan/README.md", "docs/ios-plan/architecture.md", "docs/status/archive/2026-10.md"],
    ...["docs/status/README.md", "docs/qa/new-record.md", "docs/plans/2026-11-29-example.md", "docs/user-guide/timeline.md"],
    ...["docs/NARRATIVE.md", "docs/MESSAGING_CHANGES.md", "docs/LEGAL.md", "STATUS.md", "AGENTS.md", "PRODUCT.md"],
    ...["DESIGN.md", "SECURITY.md", "THIRD_PARTY_NOTICES.md"],
  ])("classifies safe docs-only path %s as docs-only", (file) => {
    expect(isDocsOnlyPath(file)).toBe(true);
    expect(classifyFiles([file]).runFull).toBe(false);
  });

  it.each([
    // Test-read and build-read docs / root docs
    ...["docs/ontology/briefing-workbench.json", "docs/qa/2026-09-08-note-model-evaluation.mjs"],
    ...["docs/qa/2026-09-07-note-suggestion-provider-evaluation.fixtures.json", "docs/qa/2026-09-07-note-suggestion-provider-evaluation.mjs"],
    ...["docs/MCP_CONTRACT.md", "docs/OPERATIONS.md", "docs/TICKETS.md", "docs/DECISIONS.md", "docs/qa/2026-11-26-mcp-apps-spike.md"],
    ...["docs/qa/agent-secrets.md", "docs/qa/mcp-directory-submission.md", "README.md", "LICENSE"],
    // Non-markdown files under docs/
    ...["docs/examples/test-devices.example.json", "docs/qa/new-script.ts", "docs/qa/new-image.png", "docs/qa/results.jsonl"],
    // Code, tests, scripts, and configs
    ...["app/page.tsx", "components/timeline/Timeline.tsx", "lib/services/behavior.service.ts", "packages/ui/tokens.css"],
    ...["packages/core/src/resolvers/time.resolver.ts", "apps/desktop/src/main.tsx", "apps/marketing/src/pages/index.astro"],
    ...["tests/ci-classify-changes.test.ts", "scripts/ci-classify-changes.mjs", ".github/workflows/ci.yml", ".agentic/test-access.json"],
    ...[".claude/skills/mcp-acceptance/SKILL.md", "integrations/skills/daily-check-in/SKILL.md", "package.json", "package-lock.json"],
    ...["tsconfig.json", "vitest.config.ts", "eslint.config.mjs", "next.config.ts", "vercel.json", ".env.example"],
    ...["interaction-registry.json", "interaction-markers.lock.json", "supabase/migrations/20261128120000_account_sync_periods.sql"],
    // Malformed / traversal / unknown paths
    ...["", "/docs/IOS_PLAN.md", "docs/../app/page.tsx", "docs/./IOS_PLAN.md", "docs//IOS_PLAN.md", "docs/.md", "docs/qa/.md"],
    ...["docs\\IOS_PLAN.md", "docs/IOS_PLAN.md\n", "UNKNOWN_ROOT.md"],
  ])("classifies %j as requiring full CI (fail open)", (file) => {
    expect(isDocsOnlyPath(file)).toBe(false);
    expect(classifyFiles([file]).runFull).toBe(true);
  });

  it("requires full CI on mixed docs and code changes", () => {
    const result = classifyFiles(["docs/IOS_PLAN.md", "STATUS.md", "docs/status/archive/2026-10.md", "app/page.tsx"]);
    expect(result.runFull).toBe(true);
    expect(result.nonDocsFiles).toEqual(["app/page.tsx"]);
  });

  it("fails open when the changed file list is empty", () => {
    expect(classifyFiles([]).runFull).toBe(true);
  });
});

// classifyChanges only reads the repository, so every case shares one history:
//   seed ── docs (main: docs on main) ── code (main moves on with a code change)
//    ├── docs/ios-sync, docs/behind-main, docs/mcp, rename/code-to-doc, rename/excluded-doc
//   orphan-docs (unrelated history)
describe("ci-classify-changes: git diff and events", () => {
  let repo = "";
  const sha: Record<string, string> = {};

  function git(...args: string[]): string {
    const result = spawnSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trim();
  }

  function commitFiles(files: Record<string, string>, message: string): string {
    for (const [relPath, content] of Object.entries(files)) {
      mkdirSync(dirname(join(repo, relPath)), { recursive: true });
      writeFileSync(join(repo, relPath), content);
    }
    git("add", "-A");
    git("commit", "-q", "-m", message);
    return git("rev-parse", "HEAD");
  }

  function commitMove(from: string, to: string): string {
    git("mv", from, to);
    git("commit", "-q", "-m", `rename ${from}`);
    return git("rev-parse", "HEAD");
  }

  beforeAll(() => {
    repo = makeTempDir("cadence-ci-classify-");
    git("init", "-q", "-b", "main");
    git("config", "commit.gpgsign", "false");
    sha.base = commitFiles(
      {
        "app/page.tsx": "export default function Page() { return null; }\n",
        "docs/IOS_PLAN.md": "# iOS Plan\n",
        "docs/MCP_CONTRACT.md": "# MCP Contract\n",
        "STATUS.md": "# Status\n",
        "README.md": "# Cadence\n",
      },
      "seed",
    );
    git("switch", "-q", "-c", "docs/ios-sync");
    sha.docsSync = commitFiles(
      {
        "docs/IOS_PLAN.md": "# Updated\n",
        "docs/ios-plan/new-spec.md": "# Spec\n",
        "docs/status/archive/2026-11.md": "# Archive\n",
        "STATUS.md": "# Status updated\n",
        "docs/qa/new-record.md": "# QA\n",
      },
      "docs: update plans",
    );
    git("switch", "-q", "-c", "docs/behind-main", sha.base);
    sha.behindMain = commitFiles({ "docs/IOS_PLAN.md": "# Updated on branch\n" }, "docs change");
    git("switch", "-q", "-c", "docs/mcp", sha.base);
    sha.mcp = commitFiles({ "docs/MCP_CONTRACT.md": "# Changed\n" }, "edit MCP contract");
    // Renames must still report the deleted path (the classifier diffs with --no-renames).
    git("switch", "-q", "-c", "rename/code-to-doc", sha.base);
    sha.codeToDoc = commitMove("app/page.tsx", "docs/moved-page.md");
    git("switch", "-q", "-c", "rename/excluded-doc", sha.base);
    sha.excludedDoc = commitMove("docs/MCP_CONTRACT.md", "docs/renamed-contract.md");
    git("switch", "-q", "main");
    sha.docsOnMain = commitFiles({ "docs/IOS_PLAN.md": "# Changed\n" }, "docs on main");
    sha.newMain = commitFiles({ "app/page.tsx": "export default function Page() { return 1; }\n" }, "main code change");
    git("checkout", "-q", "--orphan", "orphan-docs");
    git("rm", "-rfq", ".");
    sha.orphan = commitFiles({ "docs/IOS_PLAN.md": "# Orphan\n" }, "orphan docs");
  });

  const classify = (eventName: string, baseSha: string, headSha: string, cwd = repo) =>
    classifyChanges({ eventName, baseSha, headSha, cwd });

  it.each(["pull_request", "merge_group"])("skips full CI on a pure docs %s diff", (eventName) => {
    const result = classify(eventName, sha.base, sha.docsSync);
    expect(result.runFull).toBe(false);
    expect(result.nonDocsFiles).toEqual([]);
    expect(result.changedFiles).toHaveLength(5);
  });

  it("uses the merge-base on pull_request so code commits landed on main do not hide a docs-only PR", () => {
    const pr = classify("pull_request", sha.newMain, sha.behindMain);
    expect(pr.runFull).toBe(false);
    expect(pr.changedFiles).toEqual(["docs/IOS_PLAN.md"]);
  });

  it.each([
    ["a test-read doc edit", "mcp", ["docs/MCP_CONTRACT.md"]],
    ["a rename from code into docs", "codeToDoc", ["app/page.tsx"]],
    ["a rename of an excluded doc to another doc name", "excludedDoc", ["docs/MCP_CONTRACT.md"]],
  ])("runs full CI on %s", (_name, head, nonDocsFiles) => {
    const result = classify("pull_request", sha.base, sha[head]);
    expect(result.runFull).toBe(true);
    expect(result.nonDocsFiles).toEqual(nonDocsFiles);
  });

  it.each(["push", "workflow_dispatch", "schedule", ""])(
    "always runs full CI on event %j even for docs-only commits",
    (eventName) => {
      expect(classify(eventName, sha.base, sha.docsOnMain).runFull).toBe(true);
    },
  );

  const zeroSha = "0".repeat(40);
  const missingSha = "1234567890abcdef1234567890abcdef12345678";
  it.each([
    ["a missing base", () => ["", sha.docsOnMain]],
    ["a missing head", () => [sha.base, ""]],
    ["a zero base", () => [zeroSha, sha.docsOnMain]],
    ["an option-like base", () => ["--all", sha.docsOnMain]],
    ["an unknown base", () => [missingSha, sha.docsOnMain]],
    ["an unknown head", () => [sha.base, missingSha]],
    ["identical SHAs", () => [sha.docsOnMain, sha.docsOnMain]],
    ["an unrelated orphan head", () => [sha.base, sha.orphan]],
  ])("fails open on %s", (_name, range) => {
    const [baseSha, headSha] = range();
    expect(classify("pull_request", baseSha, headSha).runFull).toBe(true);
  });

  it("fails open in a non-git directory", () => {
    expect(classify("pull_request", sha.base, sha.docsOnMain, makeTempDir("cadence-ci-classify-nogit-")).runFull).toBe(true);
  });

  it.each([
    ["pull_request", "run_full=false\n"],
    ["push", "run_full=true\n"],
  ])("writes run_full to --github-output from the CLI on %s", (event, expected) => {
    const outputFile = join(makeTempDir("cadence-ci-output-"), "github-output.txt");
    const run = spawnSync(
      process.execPath,
      [CLASSIFIER_SCRIPT, "--event", event, "--base", sha.base, "--head", sha.behindMain, "--cwd", repo, "--github-output", outputFile],
      { encoding: "utf8", env: GIT_ENV },
    );
    expect(run.status).toBe(0);
    expect(readFileSync(outputFile, "utf8")).toBe(expected);
  });
});

describe("ci.yml workflow contract", () => {
  const workflow = readFileSync(CI_WORKFLOW_PATH, "utf8");

  it("wires the changes classifier, gates heavy jobs, and keeps verify with if: always()", () => {
    expect(workflow).toContain("node scripts/ci-classify-changes.mjs");
    expect(workflow).toMatch(/verify:\n\s+name: verify\n\s+if: always\(\)\n\s+needs: \[changes, checks, lint, test, build, sites\]/);
    for (const job of ["lint", "test", "build", "sites"]) {
      const pattern = new RegExp(`${job}:\\n\\s+name:[^\\n]+\\n\\s+needs: \\[changes\\]\\n\\s+if: needs\\.changes\\.outputs\\.run_full == 'true'`);
      expect(workflow, `${job} should be gated on changes.outputs.run_full`).toMatch(pattern);
    }
    // `checks` must always run and must not be gated by `run_full`.
    const checksBlock = workflow.slice(workflow.indexOf("  checks:\n"), workflow.indexOf("  lint:\n"));
    expect(checksBlock).not.toContain("run_full");
  });

  it("enforces verify semantics for both fast-path and full runs without external binaries", () => {
    const scriptMatch = workflow.match(/node -e '([\s\S]*?)'\n?$/);
    expect(scriptMatch).not.toBeNull();
    const verifyScript = scriptMatch![1];

    const checkVerify = (runFull: string, results: Record<string, string>) => {
      const payload = JSON.stringify(
        Object.fromEntries(Object.entries(results).map(([job, result]) => [job, { result }])),
      );
      const run = spawnSync(process.execPath, ["-e", verifyScript], {
        env: { ...GIT_ENV, RESULTS: payload, RUN_FULL: runFull },
        encoding: "utf8",
      });
      if (run.error) throw run.error;
      return run.status === 0;
    };

    const allSuccess = { changes: "success", checks: "success", lint: "success", test: "success", build: "success", sites: "success" };
    const fastPath = { changes: "success", checks: "success", lint: "skipped", test: "skipped", build: "skipped", sites: "skipped" };

    expect(checkVerify("true", allSuccess)).toBe(true);
    expect(checkVerify("false", fastPath)).toBe(true);
    expect(checkVerify("false", allSuccess)).toBe(true);

    // Every failure or unexpected skip mode must fail verify.
    expect(checkVerify("true", { ...allSuccess, lint: "skipped" })).toBe(false);
    expect(checkVerify("true", { ...allSuccess, test: "failure" })).toBe(false);
    expect(checkVerify("true", { ...allSuccess, build: "cancelled" })).toBe(false);
    expect(checkVerify("true", { ...allSuccess, sites: "skipped" })).toBe(false);
    expect(checkVerify("false", { ...fastPath, checks: "failure" })).toBe(false);
    expect(checkVerify("false", { ...fastPath, checks: "skipped" })).toBe(false);
    expect(checkVerify("false", { ...fastPath, changes: "failure" })).toBe(false);
    expect(checkVerify("false", { ...fastPath, lint: "failure" })).toBe(false);
    expect(checkVerify("false", { ...fastPath, test: "cancelled" })).toBe(false);
    expect(checkVerify("", fastPath)).toBe(false);
    expect(checkVerify("unexpected", fastPath)).toBe(false);
  });
});

// Drift guard: no file read or imported by `tests/` or app/marketing/desktop
// builds may be classified as docs-only.

/** The repository-relative path of an existing file, or null for URLs, templates and directories. */
function repoFileAt(raw: string, baseDir = REPO_ROOT): string | null {
  const clean = raw.split("#")[0].split("?")[0];
  if (!clean || clean.includes("${") || /^https?:\/\//.test(clean)) return null;
  const absolute = resolve(baseDir, clean);
  if (!absolute.startsWith(`${REPO_ROOT}/`)) return null;
  if (!existsSync(absolute) || !statSync(absolute).isFile()) return null;
  return toRepoPath(absolute);
}

function extractRepoReadsFromTestFile(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found = new Set<string>();
  const add = (raw: string, baseDir?: string) => {
    const rel = repoFileAt(raw, baseDir);
    if (rel) found.add(rel);
  };

  // 1. new URL("...", import.meta.url)
  for (const match of text.matchAll(/new\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g)) {
    add(match[1], dirname(file));
  }

  // 2. path.resolve/join(__dirname | import.meta.dirname, "...")
  for (const match of text.matchAll(/\b(?:resolve|join)\(\s*(?:__dirname|import\.meta\.dirname)\s*,\s*["']([^"']+)["']\s*\)/g)) {
    add(match[1], dirname(file));
  }

  // 3. path.resolve/join(repoRoot | repositoryRoot | REPO_ROOT | SOURCE_ROOT | root, "...")
  // Skip `root` when the test creates temp repos via `mkdtempSync` to avoid matching temp-dir fixture paths.
  const hasTempDir = /\bmkdtempSync\b/.test(text);
  const rootVarPattern = hasTempDir
    ? /\b(?:resolve|join)\(\s*(?:repoRoot|repositoryRoot|REPO_ROOT|SOURCE_ROOT)\s*,\s*["']([^"']+)["']\s*\)/g
    : /\b(?:resolve|join)\(\s*(?:repoRoot|repositoryRoot|REPO_ROOT|SOURCE_ROOT|root)\s*,\s*["']([^"']+)["']\s*\)/g;
  for (const match of text.matchAll(rootVarPattern)) add(match[1]);

  // 4. Direct readFileSync/readFile/copyFileSync with a repo-relative literal
  for (const match of text.matchAll(/\b(?:readFileSync|readFile|copyFileSync)\(\s*(?:(?:path\.)?resolve\(\s*)?["']([^"']+)["']/g)) {
    add(match[1]);
  }

  // 5. Files in non-temp-repo tests that read repo files via `docs/...` literals or array/it.each lists
  if (!hasTempDir && /\b(?:readFileSync|readFile)\b/.test(text)) {
    for (const match of text.matchAll(/["'](docs\/[^"'\n]+)["']/g)) add(match[1]);
    for (const match of text.matchAll(
      /(?:\bit\.each\(\s*\[([\s\S]*?)\]\s*\)|\[([\s\S]*?)\]\.map\([\s\S]{0,120}?\b(?:readFileSync|readFile)\b)/g,
    )) {
      for (const item of (match[1] ?? match[2] ?? "").matchAll(/["']([^"'\n]+)["']/g)) add(item[1]);
    }
  }

  return [...found];
}

describe("ci-classify-changes: drift guard", () => {
  it("keeps every path in SAFE_ROOT_DOCS and DOCS_MARKDOWN_EXCLUDED pointing at an existing repo file", () => {
    for (const file of [...SAFE_ROOT_DOCS, ...DOCS_MARKDOWN_EXCLUDED]) {
      expect(existsSync(join(REPO_ROOT, file)), `${file} should exist in the repository`).toBe(true);
    }
  });

  it("never classifies any file imported by app, desktop, marketing, packages, or tests as docs-only", () => {
    const roots = [
      "app",
      "components",
      "lib",
      "packages",
      "apps/desktop/src",
      "apps/desktop/vite.config.ts",
      "apps/marketing/src",
      "apps/marketing/scripts",
      "apps/marketing/astro.config.mjs",
      "tests",
      "next.config.ts",
      "vitest.config.ts",
      "eslint.config.mjs",
    ];
    const importedDocs = new Set<string>();
    const violations: string[] = [];
    for (const file of roots.flatMap(listSourceFiles)) {
      for (const rel of importsOf(file).map(toRepoPath)) {
        if (rel.startsWith("docs/")) importedDocs.add(rel);
        if (isDocsOnlyPath(rel)) violations.push(`${toRepoPath(file)} imports ${rel}`);
      }
    }

    expect(importedDocs).toContain("docs/ontology/briefing-workbench.json");
    expect(importedDocs).toContain("docs/qa/2026-09-08-note-model-evaluation.mjs");
    expect(violations).toEqual([]);
  });

  it("never classifies any Vercel app or marketing build input as docs-only", () => {
    const buildPaths = [
      ...readIgnoreScriptPaths("scripts/vercel-ignore-app.sh"),
      ...readIgnoreScriptPaths("scripts/vercel-ignore-marketing.sh"),
    ];
    expect(buildPaths).toContain("docs/ontology/briefing-workbench.json");
    expect(buildPaths.filter((path) => isDocsOnlyPath(path))).toEqual([]);
  });

  it("never classifies any file checked by .agentic/test-access.json probes as docs-only", () => {
    const manifest = JSON.parse(readFileSync(join(REPO_ROOT, ".agentic/test-access.json"), "utf8")) as {
      requirements: Array<{ id: string; probe?: { argv?: string[] } }>;
    };
    const probedFiles: string[] = [];
    for (const requirement of manifest.requirements) {
      const argv = requirement.probe?.argv ?? [];
      const fileFlagIndex = argv.indexOf("--file");
      if (fileFlagIndex !== -1 && argv[fileFlagIndex + 1]) {
        probedFiles.push(argv[fileFlagIndex + 1]);
      }
    }
    expect(probedFiles).toContain("docs/DECISIONS.md");
    expect(probedFiles.filter((file) => isDocsOnlyPath(file))).toEqual([]);
  });

  it("never classifies any repo file read by tests/ as docs-only", () => {
    const testFiles = listSourceFiles("tests").filter((file) => toRepoPath(file) !== "tests/ci-classify-changes.test.ts");
    const readDocFiles = new Set<string>();
    const violations: string[] = [];

    for (const file of testFiles) {
      for (const rel of extractRepoReadsFromTestFile(file)) {
        if (rel.startsWith("docs/") || /^[^/]+\.md$|^LICENSE$/.test(rel)) {
          readDocFiles.add(rel);
        }
        if (isDocsOnlyPath(rel)) {
          violations.push(`${toRepoPath(file)} reads ${rel}`);
        }
      }
    }

    // Sanity check that the scanner finds all known test-read doc/root files.
    for (const expected of [
      "docs/MCP_CONTRACT.md",
      "docs/OPERATIONS.md",
      "docs/TICKETS.md",
      "docs/qa/2026-11-26-mcp-apps-spike.md",
      "docs/qa/agent-secrets.md",
      "docs/qa/mcp-directory-submission.md",
      "docs/ontology/briefing-workbench.json",
      "README.md",
      "LICENSE",
    ]) {
      expect(readDocFiles, `expected scanner to find ${expected}`).toContain(expected);
    }

    expect(violations).toEqual([]);
  });
});
