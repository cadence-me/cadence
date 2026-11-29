import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  classifyChanges,
  classifyFiles,
  DOCS_MARKDOWN_EXCLUDED,
  isDocsOnlyPath,
  SAFE_ROOT_DOCS,
} from "../scripts/ci-classify-changes.mjs";

const REPO_ROOT = resolve(__dirname, "..");
const CLASSIFIER_SCRIPT = join(REPO_ROOT, "scripts/ci-classify-changes.mjs");
const CI_WORKFLOW_PATH = join(REPO_ROOT, ".github/workflows/ci.yml");

const tempDirs: string[] = [];

function cleanGitEnv(): NodeJS.ProcessEnv {
  const env: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("GIT_")) continue;
    env[key] = value;
  }
  env.GIT_CONFIG_NOSYSTEM = "1";
  env.GIT_CONFIG_GLOBAL = "/dev/null";
  env.GIT_AUTHOR_NAME = "Test";
  env.GIT_AUTHOR_EMAIL = "test@example.invalid";
  env.GIT_COMMITTER_NAME = "Test";
  env.GIT_COMMITTER_EMAIL = "test@example.invalid";
  return env as NodeJS.ProcessEnv;
}

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", args, {
    cwd,
    env: cleanGitEnv(),
    encoding: "utf8",
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function initRepo(): string {
  const repo = makeTempDir("cadence-ci-classify-");
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "commit.gpgsign", "false");
  writeRepoFiles(repo, {
    "app/page.tsx": "export default function Page() { return null; }\n",
    "docs/IOS_PLAN.md": "# iOS Plan\n",
    "docs/MCP_CONTRACT.md": "# MCP Contract\n",
    "STATUS.md": "# Status\n",
    "README.md": "# Cadence\n",
  });
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "seed");
  return repo;
}

function writeRepoFiles(repo: string, files: Record<string, string>): void {
  for (const [relPath, content] of Object.entries(files)) {
    const full = join(repo, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
}

function commitFiles(repo: string, files: Record<string, string>, message: string): string {
  writeRepoFiles(repo, files);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
  return git(repo, "rev-parse", "HEAD");
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("ci-classify-changes: path allowlist", () => {
  it.each([
    "docs/IOS_PLAN.md",
    "docs/ios-plan/README.md",
    "docs/ios-plan/architecture.md",
    "docs/status/archive/2026-10.md",
    "docs/status/README.md",
    "docs/qa/new-record.md",
    "docs/plans/2026-11-29-example.md",
    "docs/user-guide/timeline.md",
    "docs/NARRATIVE.md",
    "docs/MESSAGING_CHANGES.md",
    "docs/LEGAL.md",
    "STATUS.md",
    "AGENTS.md",
    "PRODUCT.md",
    "DESIGN.md",
    "SECURITY.md",
    "THIRD_PARTY_NOTICES.md",
  ])("classifies safe docs-only path %s as docs-only", (file) => {
    expect(isDocsOnlyPath(file)).toBe(true);
    expect(classifyFiles([file]).runFull).toBe(false);
  });

  it.each([
    // Test-read and build-read docs / root docs
    "docs/ontology/briefing-workbench.json",
    "docs/qa/2026-09-08-note-model-evaluation.mjs",
    "docs/qa/2026-09-07-note-suggestion-provider-evaluation.fixtures.json",
    "docs/qa/2026-09-07-note-suggestion-provider-evaluation.mjs",
    "docs/MCP_CONTRACT.md",
    "docs/OPERATIONS.md",
    "docs/TICKETS.md",
    "docs/DECISIONS.md",
    "docs/qa/2026-11-26-mcp-apps-spike.md",
    "docs/qa/agent-secrets.md",
    "docs/qa/mcp-directory-submission.md",
    "README.md",
    "LICENSE",
    // Non-markdown files under docs/
    "docs/examples/test-devices.example.json",
    "docs/qa/new-script.ts",
    "docs/qa/new-image.png",
    "docs/qa/results.jsonl",
    // Code, tests, scripts, and configs
    "app/page.tsx",
    "components/timeline/Timeline.tsx",
    "lib/services/behavior.service.ts",
    "packages/core/src/resolvers/time.resolver.ts",
    "packages/ui/tokens.css",
    "apps/desktop/src/main.tsx",
    "apps/marketing/src/pages/index.astro",
    "tests/ci-classify-changes.test.ts",
    "scripts/ci-classify-changes.mjs",
    ".github/workflows/ci.yml",
    ".agentic/test-access.json",
    ".claude/skills/mcp-acceptance/SKILL.md",
    "integrations/skills/daily-check-in/SKILL.md",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "vitest.config.ts",
    "eslint.config.mjs",
    "next.config.ts",
    "vercel.json",
    ".env.example",
    "interaction-registry.json",
    "supabase/migrations/20261128120000_account_sync_periods.sql",
    // Malformed / traversal / unknown paths
    "",
    "/docs/IOS_PLAN.md",
    "docs/../app/page.tsx",
    "docs/./IOS_PLAN.md",
    "docs//IOS_PLAN.md",
    "docs/.md",
    "docs/qa/.md",
    "docs\\IOS_PLAN.md",
    "docs/IOS_PLAN.md\n",
    "UNKNOWN_ROOT.md",
  ])("classifies %j as requiring full CI (fail open)", (file) => {
    expect(isDocsOnlyPath(file)).toBe(false);
    expect(classifyFiles([file]).runFull).toBe(true);
  });

  it("requires full CI on mixed docs and code changes", () => {
    const result = classifyFiles([
      "docs/IOS_PLAN.md",
      "STATUS.md",
      "docs/status/archive/2026-10.md",
      "app/page.tsx",
    ]);
    expect(result.runFull).toBe(true);
    expect(result.nonDocsFiles).toEqual(["app/page.tsx"]);
  });

  it("fails open when the changed file list is empty", () => {
    expect(classifyFiles([]).runFull).toBe(true);
  });
});

describe("ci-classify-changes: git diff and events", () => {
  it("skips full CI on pure docs pull_request and merge_group diffs", () => {
    const repo = initRepo();
    const base = git(repo, "rev-parse", "HEAD");
    git(repo, "switch", "-q", "-c", "docs/ios-sync");
    const head = commitFiles(
      repo,
      {
        "docs/IOS_PLAN.md": "# Updated\n",
        "docs/ios-plan/new-spec.md": "# Spec\n",
        "docs/status/archive/2026-11.md": "# Archive\n",
        "STATUS.md": "# Status updated\n",
        "docs/qa/new-record.md": "# QA\n",
      },
      "docs: update plans",
    );

    const pr = classifyChanges({ eventName: "pull_request", baseSha: base, headSha: head, cwd: repo });
    expect(pr.runFull).toBe(false);
    expect(pr.nonDocsFiles).toEqual([]);
    expect(pr.changedFiles).toHaveLength(5);

    const mergeGroup = classifyChanges({ eventName: "merge_group", baseSha: base, headSha: head, cwd: repo });
    expect(mergeGroup.runFull).toBe(false);
    expect(mergeGroup.nonDocsFiles).toEqual([]);
  });

  it("uses the merge-base on pull_request so code commits landed on main do not hide a docs-only PR", () => {
    const repo = initRepo();
    git(repo, "switch", "-q", "-c", "docs/behind-main");
    const prHead = commitFiles(repo, { "docs/IOS_PLAN.md": "# Updated on branch\n" }, "docs change");

    git(repo, "switch", "-q", "main");
    const newMain = commitFiles(repo, { "app/page.tsx": "export default function Page() { return 1; }\n" }, "main code change");

    const pr = classifyChanges({ eventName: "pull_request", baseSha: newMain, headSha: prHead, cwd: repo });
    expect(pr.runFull).toBe(false);
    expect(pr.changedFiles).toEqual(["docs/IOS_PLAN.md"]);
  });

  it("runs full CI on mixed PRs, test-read docs, code deletions, and renames from code into docs", () => {
    const repo = initRepo();
    const base = git(repo, "rev-parse", "HEAD");

    // 1. Test-read doc edited
    git(repo, "switch", "-q", "-c", "docs/mcp");
    const mcpHead = commitFiles(repo, { "docs/MCP_CONTRACT.md": "# Changed\n" }, "edit MCP contract");
    const mcpResult = classifyChanges({ eventName: "pull_request", baseSha: base, headSha: mcpHead, cwd: repo });
    expect(mcpResult.runFull).toBe(true);
    expect(mcpResult.nonDocsFiles).toEqual(["docs/MCP_CONTRACT.md"]);

    // 2. Rename code file to docs/*.md (must still catch the deleted code path via --no-renames)
    git(repo, "switch", "-q", "-c", "rename/code-to-doc", base);
    git(repo, "mv", "app/page.tsx", "docs/moved-page.md");
    git(repo, "commit", "-q", "-m", "rename code to doc");
    const renameHead = git(repo, "rev-parse", "HEAD");
    const renameResult = classifyChanges({ eventName: "pull_request", baseSha: base, headSha: renameHead, cwd: repo });
    expect(renameResult.runFull).toBe(true);
    expect(renameResult.nonDocsFiles).toEqual(["app/page.tsx"]);

    // 3. Rename excluded doc to another doc name (must still catch the excluded path)
    git(repo, "switch", "-q", "-c", "rename/excluded-doc", base);
    git(repo, "mv", "docs/MCP_CONTRACT.md", "docs/renamed-contract.md");
    git(repo, "commit", "-q", "-m", "rename excluded doc");
    const excludedRenameHead = git(repo, "rev-parse", "HEAD");
    const excludedRenameResult = classifyChanges({
      eventName: "pull_request",
      baseSha: base,
      headSha: excludedRenameHead,
      cwd: repo,
    });
    expect(excludedRenameResult.runFull).toBe(true);
    expect(excludedRenameResult.nonDocsFiles).toEqual(["docs/MCP_CONTRACT.md"]);
  });

  it.each(["push", "workflow_dispatch", "schedule", ""])(
    "always runs full CI on event %j even for docs-only commits",
    (eventName) => {
      const repo = initRepo();
      const base = git(repo, "rev-parse", "HEAD");
      const head = commitFiles(repo, { "docs/IOS_PLAN.md": "# Changed\n" }, "docs on main");
      expect(classifyChanges({ eventName, baseSha: base, headSha: head, cwd: repo }).runFull).toBe(true);
    },
  );

  it("fails open on missing, invalid, unknown, identical, or unrelated SHAs and non-git directories", () => {
    const repo = initRepo();
    const base = git(repo, "rev-parse", "HEAD");
    const head = commitFiles(repo, { "docs/IOS_PLAN.md": "# Changed\n" }, "docs");

    const zeroSha = "0".repeat(40);
    const missingSha = "1234567890abcdef1234567890abcdef12345678";

    expect(classifyChanges({ eventName: "pull_request", baseSha: "", headSha: head, cwd: repo }).runFull).toBe(true);
    expect(classifyChanges({ eventName: "pull_request", baseSha: base, headSha: "", cwd: repo }).runFull).toBe(true);
    expect(classifyChanges({ eventName: "pull_request", baseSha: zeroSha, headSha: head, cwd: repo }).runFull).toBe(true);
    expect(classifyChanges({ eventName: "pull_request", baseSha: "--all", headSha: head, cwd: repo }).runFull).toBe(true);
    expect(classifyChanges({ eventName: "pull_request", baseSha: missingSha, headSha: head, cwd: repo }).runFull).toBe(true);
    expect(classifyChanges({ eventName: "pull_request", baseSha: base, headSha: missingSha, cwd: repo }).runFull).toBe(true);
    expect(classifyChanges({ eventName: "pull_request", baseSha: head, headSha: head, cwd: repo }).runFull).toBe(true);

    // Unrelated orphan branch -> merge-base fails -> fail open
    git(repo, "checkout", "-q", "--orphan", "orphan-docs");
    git(repo, "rm", "-rfq", ".");
    const orphanHead = commitFiles(repo, { "docs/IOS_PLAN.md": "# Orphan\n" }, "orphan docs");
    expect(classifyChanges({ eventName: "pull_request", baseSha: base, headSha: orphanHead, cwd: repo }).runFull).toBe(true);

    // Non-git directory -> fail open
    const plainDir = makeTempDir("cadence-ci-classify-nogit-");
    expect(classifyChanges({ eventName: "pull_request", baseSha: base, headSha: head, cwd: plainDir }).runFull).toBe(true);
  });

  it("writes run_full to --github-output from the CLI", () => {
    const repo = initRepo();
    const base = git(repo, "rev-parse", "HEAD");
    git(repo, "switch", "-q", "-c", "docs/cli");
    const docsHead = commitFiles(repo, { "docs/IOS_PLAN.md": "# CLI\n" }, "docs");

    const outputFile = join(makeTempDir("cadence-ci-output-"), "github-output.txt");
    const docsRun = spawnSync(
      process.execPath,
      [CLASSIFIER_SCRIPT, "--event", "pull_request", "--base", base, "--head", docsHead, "--cwd", repo, "--github-output", outputFile],
      { encoding: "utf8", env: cleanGitEnv() },
    );
    expect(docsRun.status).toBe(0);
    expect(readFileSync(outputFile, "utf8")).toBe("run_full=false\n");

    const pushOutputFile = join(makeTempDir("cadence-ci-output-push-"), "github-output.txt");
    const pushRun = spawnSync(
      process.execPath,
      [CLASSIFIER_SCRIPT, "--event", "push", "--base", base, "--head", docsHead, "--cwd", repo, "--github-output", pushOutputFile],
      { encoding: "utf8", env: cleanGitEnv() },
    );
    expect(pushRun.status).toBe(0);
    expect(readFileSync(pushOutputFile, "utf8")).toBe("run_full=true\n");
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
        env: { ...cleanGitEnv(), RESULTS: payload, RUN_FULL: runFull },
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
const CODE_EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx", ".cjs", ".astro", ".json", ".css"];
const IMPORT_PATTERNS: readonly RegExp[] = [
  /\b(?:import|export)\s+(?:type\s+)?[^'";]*?\bfrom\s*["']([^"']+)["']/g,
  /\bimport\s*["']([^"']+)["']/g,
  /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
  /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  /@import\s+(?:url\()?["']([^"']+)["']/g,
];

function walkSourceFiles(dir: string): string[] {
  const absolute = join(REPO_ROOT, dir);
  if (!existsSync(absolute)) return [];
  if (statSync(absolute).isFile()) return [absolute];
  const files: string[] = [];
  for (const entry of readdirSync(absolute, { withFileTypes: true })) {
    if (["node_modules", "dist", ".next", ".astro", "target", "coverage"].includes(entry.name)) continue;
    if (entry.name.startsWith(".")) continue;
    const child = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...walkSourceFiles(child));
    else if (CODE_EXTENSIONS.some((ext) => entry.name.endsWith(ext))) files.push(join(REPO_ROOT, child));
  }
  return files;
}

function resolveImportCandidate(candidate: string): string | null {
  const attempts = [candidate, ...CODE_EXTENSIONS.map((ext) => `${candidate}${ext}`)];
  attempts.push(...CODE_EXTENSIONS.map((ext) => join(candidate, `index${ext}`)));
  for (const attempt of attempts) {
    if (existsSync(attempt) && statSync(attempt).isFile()) return attempt;
  }
  return null;
}

function resolveSpecifier(specifier: string, importer: string): string | null {
  const bare = specifier.split("?")[0];
  if (bare.startsWith("./") || bare.startsWith("../")) {
    return resolveImportCandidate(resolve(dirname(importer), bare));
  }
  if (bare.startsWith("@/")) {
    const marketingSrc = join(REPO_ROOT, "apps/marketing/src");
    const base = importer.startsWith(`${marketingSrc}/`) ? marketingSrc : REPO_ROOT;
    return resolveImportCandidate(join(base, bare.slice(2)));
  }
  return null;
}

function readVercelIgnorePaths(script: string): string[] {
  const text = readFileSync(join(REPO_ROOT, script), "utf8");
  const block = /^PATHS=\(\n([\s\S]*?)^\)/m.exec(text);
  if (!block) throw new Error(`${script} has no PATHS=( ... ) block`);
  return block[1]
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));
}

function normalizeRepoPath(candidate: string): string | null {
  const clean = candidate.split("#")[0].split("?")[0];
  if (!clean || clean.includes("${") || /^https?:\/\//.test(clean)) return null;
  const absolute = resolve(REPO_ROOT, clean);
  if (!absolute.startsWith(`${REPO_ROOT}/`)) return null;
  if (!existsSync(absolute) || !statSync(absolute).isFile()) return null;
  return relative(REPO_ROOT, absolute).replaceAll("\\", "/");
}

function extractRepoReadsFromTestFile(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const found = new Set<string>();

  const addRelative = (raw: string, baseDir: string) => {
    const clean = raw.split("#")[0].split("?")[0];
    if (!clean || clean.includes("${") || /^https?:\/\//.test(clean)) return;
    const absolute = resolve(baseDir, clean);
    if (!absolute.startsWith(`${REPO_ROOT}/`)) return;
    if (!existsSync(absolute) || !statSync(absolute).isFile()) return;
    found.add(relative(REPO_ROOT, absolute).replaceAll("\\", "/"));
  };

  // 1. new URL("...", import.meta.url)
  for (const match of text.matchAll(/new\s+URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g)) {
    addRelative(match[1], dirname(file));
  }

  // 2. path.resolve/join(__dirname | import.meta.dirname, "...")
  for (const match of text.matchAll(/\b(?:resolve|join)\(\s*(?:__dirname|import\.meta\.dirname)\s*,\s*["']([^"']+)["']\s*\)/g)) {
    addRelative(match[1], dirname(file));
  }

  // 3. path.resolve/join(repoRoot | repositoryRoot | REPO_ROOT | SOURCE_ROOT | root, "...")
  // Skip `root` when the test creates temp repos via `mkdtempSync` to avoid matching temp-dir fixture paths.
  const hasTempDir = /\bmkdtempSync\b/.test(text);
  const rootVarPattern = hasTempDir
    ? /\b(?:resolve|join)\(\s*(?:repoRoot|repositoryRoot|REPO_ROOT|SOURCE_ROOT)\s*,\s*["']([^"']+)["']\s*\)/g
    : /\b(?:resolve|join)\(\s*(?:repoRoot|repositoryRoot|REPO_ROOT|SOURCE_ROOT|root)\s*,\s*["']([^"']+)["']\s*\)/g;
  for (const match of text.matchAll(rootVarPattern)) {
    addRelative(match[1], REPO_ROOT);
  }

  // 4. Direct readFileSync/readFile/copyFileSync with a repo-relative literal
  for (const match of text.matchAll(/\b(?:readFileSync|readFile|copyFileSync)\(\s*(?:(?:path\.)?resolve\(\s*)?["']([^"']+)["']/g)) {
    const rel = normalizeRepoPath(match[1]);
    if (rel) found.add(rel);
  }

  // 5. Files in non-temp-repo tests that read repo files via `docs/...` literals or array/it.each lists
  if (!hasTempDir && /\b(?:readFileSync|readFile)\b/.test(text)) {
    for (const match of text.matchAll(/["'](docs\/[^"'\n]+)["']/g)) {
      const rel = normalizeRepoPath(match[1]);
      if (rel) found.add(rel);
    }
    for (const match of text.matchAll(
      /(?:\bit\.each\(\s*\[([\s\S]*?)\]\s*\)|\[([\s\S]*?)\]\.map\([\s\S]{0,120}?\b(?:readFileSync|readFile)\b)/g,
    )) {
      const listBody = match[1] ?? match[2] ?? "";
      for (const item of listBody.matchAll(/["']([^"'\n]+)["']/g)) {
        const rel = normalizeRepoPath(item[1]);
        if (rel) found.add(rel);
      }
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
    const files = roots.flatMap((entry) => walkSourceFiles(entry));
    const importedDocs = new Set<string>();
    const violations: string[] = [];

    for (const file of files) {
      if (file.endsWith(".json")) continue;
      const text = readFileSync(file, "utf8");
      for (const pattern of IMPORT_PATTERNS) {
        for (const match of text.matchAll(pattern)) {
          const target = resolveSpecifier(match[1], file);
          if (!target) continue;
          const rel = relative(REPO_ROOT, target).replaceAll("\\", "/");
          if (rel.startsWith("docs/")) importedDocs.add(rel);
          if (isDocsOnlyPath(rel)) {
            violations.push(`${relative(REPO_ROOT, file)} imports ${rel}`);
          }
        }
      }
    }

    expect(importedDocs).toContain("docs/ontology/briefing-workbench.json");
    expect(importedDocs).toContain("docs/qa/2026-09-08-note-model-evaluation.mjs");
    expect(violations).toEqual([]);
  });

  it("never classifies any Vercel app or marketing build input as docs-only", () => {
    const buildPaths = [
      ...readVercelIgnorePaths("scripts/vercel-ignore-app.sh"),
      ...readVercelIgnorePaths("scripts/vercel-ignore-marketing.sh"),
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
    const testFiles = walkSourceFiles("tests").filter(
      (file) => relative(REPO_ROOT, file).replaceAll("\\", "/") !== "tests/ci-classify-changes.test.ts",
    );
    const readDocFiles = new Set<string>();
    const violations: string[] = [];

    for (const file of testFiles) {
      for (const rel of extractRepoReadsFromTestFile(file)) {
        if (rel.startsWith("docs/") || /^[^/]+\.md$|^LICENSE$/.test(rel)) {
          readDocFiles.add(rel);
        }
        if (isDocsOnlyPath(rel)) {
          violations.push(`${relative(REPO_ROOT, file)} reads ${rel}`);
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
