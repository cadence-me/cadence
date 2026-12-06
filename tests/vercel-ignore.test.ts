import { execFile, spawnSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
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
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  covered,
  listSourceFiles,
  reachableFrom,
  readIgnoreScriptPaths,
  REPO_ROOT as SOURCE_ROOT,
} from "./helpers/repo-import-scan";

const APP_SCRIPT = "scripts/vercel-ignore-app.sh";
const MARKETING_SCRIPT = "scripts/vercel-ignore-marketing.sh";
const MISSING_SHA = "0123456789abcdef0123456789abcdef01234567";
const MARKETING_PAGE = "apps/marketing/src/pages/index.astro";

const SEED_FILES: readonly string[] = [
  "app/page.tsx",
  "components/Button.tsx",
  "lib/services/foo.ts",
  "lib/services/zip.ts",
  "lib/resolvers/export.resolver.ts",
  "packages/core/src/resolvers/export.resolver.ts",
  "packages/ui/tokens.css",
  "public/brand/google-calendar.svg",
  "package-lock.json",
  "docs/IOS_PLAN.md",
  "docs/ontology/briefing-workbench.json",
  "design-system.manifest.json",
  "STATUS.md",
  "apps/desktop/src/main.ts",
  MARKETING_PAGE,
  "tests/example.test.ts",
  "scripts/tool.mjs",
  ".github/workflows/ci.yml",
];

type ScriptEnv = {
  VERCEL_ENV?: string;
  VERCEL_GIT_COMMIT_REF?: string;
  VERCEL_GIT_COMMIT_SHA?: string;
  VERCEL_GIT_PREVIOUS_SHA?: string;
  VERCEL_GIT_COMMIT_MESSAGE?: string;
};
type Outcome = { app: number; marketing: number };

const BASE_ENV = (() => {
  const env: Record<string, string | undefined> = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("VERCEL_") && !key.startsWith("GIT_")) env[key] = value;
  }
  return env as NodeJS.ProcessEnv;
})();

function exec(file: string, args: readonly string[], cwd: string, env = BASE_ENV) {
  return new Promise<{ status: number; stdout: string; stderr: string }>((done) => {
    execFile(file, args, { cwd, env, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = (error as { code?: unknown } | null)?.code;
      done({ status: error ? (typeof code === "number" ? code : -1) : 0, stdout, stderr });
    });
  });
}

const tempDirs: string[] = [];
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, paths: readonly string[]): void {
  for (const path of paths) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), `${path} ${Math.random()}\n`);
  }
}

let template = "";
let seed = "";

// One seeded repository; each test works on its own copy.
beforeAll(() => {
  template = tempDir("cadence-vercel-ignore-template-");
  mkdirSync(join(template, "scripts"));
  for (const script of [APP_SCRIPT, MARKETING_SCRIPT]) copyFileSync(join(SOURCE_ROOT, script), join(template, script));
  writeFiles(template, SEED_FILES);
  const steps = [
    ["init", "-q", "-b", "main"],
    ["config", "user.email", "test@example.com"],
    ["config", "user.name", "Test"],
    ["config", "commit.gpgsign", "false"],
    ["add", "-A"],
    ["commit", "-q", "-m", "seed"],
  ];
  for (const args of steps) {
    const result = spawnSync("git", args, { cwd: template, env: BASE_ENV, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  seed = spawnSync("git", ["rev-parse", "HEAD"], { cwd: template, env: BASE_ENV, encoding: "utf8" }).stdout.trim();
});

afterAll(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

class Repo {
  readonly root = tempDir("cadence-vercel-ignore-");

  constructor() {
    cpSync(template, this.root, { recursive: true });
  }

  async git(...args: string[]): Promise<string> {
    const result = await exec("git", args, this.root);
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trim();
  }

  async commit(paths: readonly string[], message: string): Promise<string> {
    writeFiles(this.root, paths);
    await this.git("add", "-A");
    await this.git("commit", "-q", "-m", message);
    return this.git("rev-parse", "HEAD");
  }

  async docsCommits(count: number): Promise<string> {
    for (let index = 0; index < count; index += 1) await this.commit([`docs/note-${index}.md`], `docs ${index}`);
    return this.git("rev-parse", "HEAD");
  }

  // Vercel clones with --depth=10. A file:// URL makes git honor --depth locally.
  async shallowClone(extra: readonly string[] = []): Promise<string> {
    const target = join(tempDir("cadence-vercel-ignore-clone-"), "clone");
    const result = await exec("git", ["clone", "-q", "--depth=10", ...extra, `file://${this.root}`, target], tmpdir());
    if (result.status !== 0) throw new Error(`git clone failed: ${result.stderr}`);
    return target;
  }
}

// Vercel runs each ignoreCommand from its project's root directory. The scripts run one
// after the other because both may fetch into the same shallow clone.
async function runBoth(env: ScriptEnv, root: string): Promise<Outcome> {
  const childEnv = { ...BASE_ENV };
  for (const [key, value] of Object.entries(env)) if (value !== undefined) childEnv[key] = value;
  const app = await exec("bash", [APP_SCRIPT], root, childEnv);
  const marketing = await exec("bash", [`../../${MARKETING_SCRIPT}`], join(root, "apps/marketing"), childEnv);
  for (const result of [app, marketing]) if (result.status < 0) throw new Error(`script did not exit: ${result.stderr}`);
  return { app: app.status, marketing: marketing.status };
}

function production(head: string, message: string, base = seed): ScriptEnv {
  return {
    VERCEL_ENV: "production",
    VERCEL_GIT_COMMIT_REF: "main",
    VERCEL_GIT_COMMIT_SHA: head,
    VERCEL_GIT_PREVIOUS_SHA: base,
    VERCEL_GIT_COMMIT_MESSAGE: message,
  };
}

describe("vercel ignore scripts: previews", () => {
  // [name, branch, changed paths, commit message, message sent by Vercel?, previous SHA, expected]
  const cases: Array<[string, string, readonly string[], string, boolean, "base" | "head" | "" | undefined, Outcome]> = [
    ["skips both on a default branch push without opt-in, even when both surfaces change", "feat/thing", ["app/page.tsx", MARKETING_PAGE], "feat: thing", true, "base", { app: 0, marketing: 0 }],
    ["builds only the app for a preview/* branch that touches app/", "preview/app", ["app/page.tsx"], "app change", false, "base", { app: 1, marketing: 0 }],
    ["builds only marketing for a preview/* branch that touches apps/marketing/", "preview/site", [MARKETING_PAGE], "site change", false, "base", { app: 0, marketing: 1 }],
    ["reads the commit message from git when Vercel does not supply it", "feat/git-msg", ["app/page.tsx"], "app [vercel preview]", false, undefined, { app: 1, marketing: 0 }],
    ["matches [Vercel Preview] case-insensitively and diffs a first deploy against the main merge-base", "feat/opt-in", [MARKETING_PAGE], "site [Vercel Preview]", true, "", { app: 0, marketing: 1 }],
    ["[vercel preview app] forces the app on a docs-only commit", "feat/docs", ["docs/IOS_PLAN.md"], "docs [vercel preview app]", true, "base", { app: 1, marketing: 0 }],
    ["[vercel preview marketing] forces marketing on a docs-only commit", "feat/docs", ["docs/IOS_PLAN.md"], "docs [vercel preview marketing]", true, "base", { app: 0, marketing: 1 }],
    ["builds a same-commit manual redeploy on a preview branch without opt-in", "feat/redeploy", ["docs/IOS_PLAN.md"], "docs", true, "head", { app: 1, marketing: 1 }],
  ];

  it.concurrent.each(cases)("%s", async (_name, branch, paths, message, sendMessage, previous, expected) => {
    const repo = new Repo();
    await repo.git("switch", "-q", "-c", branch);
    const head = await repo.commit(paths, message);
    const env: ScriptEnv = { VERCEL_ENV: "preview", VERCEL_GIT_COMMIT_REF: branch, VERCEL_GIT_COMMIT_SHA: head };
    if (sendMessage) env.VERCEL_GIT_COMMIT_MESSAGE = message;
    if (previous !== undefined) {
      env.VERCEL_GIT_PREVIOUS_SHA = previous === "base" ? seed : previous === "head" ? head : previous;
    }
    expect(await runBoth(env, repo.root)).toEqual(expected);
  });
});

describe("vercel ignore scripts: production", () => {
  const none = { app: 0, marketing: 0 };
  const appOnly = { app: 1, marketing: 0 };
  const both = { app: 1, marketing: 1 };
  const changes: Array<[string, Outcome]> = [
    ...["docs/IOS_PLAN.md", "STATUS.md", "apps/desktop/src/main.ts", "tests/example.test.ts", "scripts/tool.mjs", ".github/workflows/ci.yml"].map(
      (path): [string, Outcome] => [path, none],
    ),
    ...["app/page.tsx", "components/Button.tsx", "lib/services/foo.ts", "docs/ontology/briefing-workbench.json", "design-system.manifest.json"].map(
      (path): [string, Outcome] => [path, appOnly],
    ),
    [MARKETING_PAGE, { app: 0, marketing: 1 }],
    // Shared dependencies build both.
    ...["packages/ui/tokens.css", "public/brand/google-calendar.svg", "lib/resolvers/export.resolver.ts", "packages/core/src/resolvers/export.resolver.ts", "lib/services/zip.ts", "package-lock.json"].map(
      (path): [string, Outcome] => [path, both],
    ),
  ];

  it.concurrent.each(changes)("when only %s changes, builds %o", async (path, expected) => {
    const repo = new Repo();
    const head = await repo.commit([path], "change");
    expect(await runBoth(production(head, "change"), repo.root)).toEqual(expected);
  });

  const docsCases: Array<[string, string, (env: ScriptEnv, head: string) => ScriptEnv, Outcome]> = [
    ["detects production from the main ref when VERCEL_ENV is absent", "change", (env) => ({ ...env, VERCEL_ENV: undefined }), none],
    ["fails open when VERCEL_GIT_PREVIOUS_SHA is empty", "change", (env) => ({ ...env, VERCEL_GIT_PREVIOUS_SHA: "" }), both],
    ["fails open when VERCEL_GIT_PREVIOUS_SHA is missing", "change", (env) => ({ ...env, VERCEL_GIT_PREVIOUS_SHA: undefined }), both],
    ["fails open when VERCEL_GIT_PREVIOUS_SHA is not in the clone", "change", (env) => ({ ...env, VERCEL_GIT_PREVIOUS_SHA: MISSING_SHA }), both],
    ["builds a same-commit redeploy", "change", (env, head) => ({ ...env, VERCEL_GIT_PREVIOUS_SHA: head }), both],
    ["[vercel force] builds both on a docs-only main commit", "docs [vercel force]", (env) => env, both],
    [
      "ignores preview force markers in a squash-merge body on main",
      "docs: squash (#1)\n\n* docs [vercel preview app]\n* docs [vercel preview marketing]",
      (env) => env,
      none,
    ],
  ];

  it.concurrent.each(docsCases)("docs-only commit: %s", async (_name, message, adjust, expected) => {
    const repo = new Repo();
    const head = await repo.commit(["docs/IOS_PLAN.md"], message);
    expect(await runBoth(adjust(production(head, message), head), repo.root)).toEqual(expected);
  });
});

describe("vercel ignore wiring", () => {
  it("keeps the five crons and adds the app ignoreCommand", () => {
    const config = JSON.parse(readFileSync(join(SOURCE_ROOT, "vercel.json"), "utf8")) as {
      ignoreCommand?: string;
      crons?: Array<{ path: string; schedule: string }>;
    };
    expect(config.ignoreCommand).toBe("bash scripts/vercel-ignore-app.sh");
    expect(config.crons).toEqual([
      { path: "/api/reminders/process", schedule: "*/5 * * * *" },
      { path: "/api/occurrences/sync", schedule: "5 0 * * *" },
      { path: "/api/travel/leave-reminders/process", schedule: "*/5 * * * *" },
      { path: "/api/connectors/completions/process", schedule: "7,22,37,52 * * * *" },
      { path: "/api/advisor/coach/signals/process", schedule: "41 * * * *" },
    ]);
  });

  it("points the marketing project at its ignore script", () => {
    const config = JSON.parse(readFileSync(join(SOURCE_ROOT, "apps/marketing/vercel.json"), "utf8")) as {
      $schema?: string;
      ignoreCommand?: string;
    };
    expect(config).toEqual({
      $schema: "https://openapi.vercel.sh/vercel.json",
      ignoreCommand: "bash ../../scripts/vercel-ignore-marketing.sh",
    });
  });

  it.each([[APP_SCRIPT], [MARKETING_SCRIPT]])("%s exists and is executable", (script) => {
    expect(() => accessSync(join(SOURCE_ROOT, script), constants.X_OK)).not.toThrow();
  });
});

describe("vercel ignore scripts: clone shape and merges", () => {
  it.concurrent("fetches a base commit older than the shallow clone depth", async () => {
    const repo = new Repo();
    const head = await repo.docsCommits(12);
    const clone = await repo.shallowClone();
    expect((await exec("git", ["cat-file", "-e", `${seed}^{commit}`], clone)).status).not.toBe(0);
    expect(await runBoth(production(head, "docs 11"), clone)).toEqual({ app: 0, marketing: 0 });
  });

  it.concurrent("builds after a targeted fetch when a dependency changed beyond the clone depth", async () => {
    const repo = new Repo();
    await repo.commit(["lib/services/zip.ts"], "zip change");
    const head = await repo.docsCommits(12);
    const clone = await repo.shallowClone();
    expect(await runBoth(production(head, "docs 11"), clone)).toEqual({ app: 1, marketing: 1 });
  });

  it.concurrent("fails open when the base commit does not exist on the remote", async () => {
    const repo = new Repo();
    const head = await repo.docsCommits(12);
    const clone = await repo.shallowClone();
    expect(await runBoth(production(head, "docs 11", MISSING_SHA), clone)).toEqual({ app: 1, marketing: 1 });
  });

  it.concurrent.each([
    ["preview/app", ["app/page.tsx"], { app: 1, marketing: 0 }],
    ["preview/site", [MARKETING_PAGE], { app: 0, marketing: 1 }],
  ] as const)("fetches origin/main in a single-branch clone of %s", async (branch, paths, expected) => {
    const repo = new Repo();
    await repo.git("switch", "-q", "-c", branch);
    await repo.commit(paths, "surface change");
    const head = await repo.docsCommits(12);
    await repo.git("switch", "-q", "main");
    await repo.commit(["docs/main-only.md"], "main moves on");
    const clone = await repo.shallowClone(["--single-branch", "--branch", branch]);
    expect((await exec("git", ["rev-parse", "--verify", "--quiet", "origin/main"], clone)).status).not.toBe(0);
    const env: ScriptEnv = {
      VERCEL_ENV: "preview",
      VERCEL_GIT_COMMIT_REF: branch,
      VERCEL_GIT_COMMIT_SHA: head,
      VERCEL_GIT_PREVIOUS_SHA: "",
      VERCEL_GIT_COMMIT_MESSAGE: "docs 11",
    };
    expect(await runBoth(env, clone)).toEqual(expected);
  });

  it.concurrent("detects a dependency change brought in by a --no-ff merge commit on main", async () => {
    const repo = new Repo();
    await repo.git("switch", "-q", "-c", "feat/zip");
    await repo.commit(["lib/services/zip.ts"], "zip change");
    await repo.git("switch", "-q", "main");
    await repo.git("merge", "-q", "--no-ff", "-m", "Merge feat/zip", "feat/zip");
    const head = await repo.git("rev-parse", "HEAD");
    expect(await runBoth(production(head, "Merge feat/zip"), repo.root)).toEqual({ app: 1, marketing: 1 });
  });
});

// Drift guard: every file a build reads must sit inside its script's PATHS.
describe("vercel ignore scripts: dependency boundary", () => {
  it("covers every file the marketing build imports from outside apps/marketing", () => {
    const paths = readIgnoreScriptPaths(MARKETING_SCRIPT);
    const entries = [
      ...listSourceFiles("apps/marketing/src"),
      join(SOURCE_ROOT, "apps/marketing/scripts/build-example-bundle.mjs"),
      join(SOURCE_ROOT, "apps/marketing/astro.config.mjs"),
    ];
    const reached = [...reachableFrom(entries)].filter((file) => !file.startsWith("apps/marketing/"));
    expect(reached.length).toBeGreaterThan(0);
    expect(reached.filter((file) => !covered(file, paths)).sort()).toEqual([]);
    const workspaceManifests = ["package.json", "package-lock.json", "packages/core/package.json", "packages/ui/package.json"];
    expect(workspaceManifests.filter((file) => !covered(file, paths))).toEqual([]);
  });

  it("covers every file the app imports from outside its source roots", () => {
    const paths = readIgnoreScriptPaths(APP_SCRIPT);
    const entries = ["app", "components", "lib", "packages", "proxy.ts", "next.config.ts"].flatMap(listSourceFiles);
    const coreRoots = ["app", "components", "lib", "packages", "public", "proxy.ts", "next.config.ts"];
    const outside = [...reachableFrom(entries)].filter((rel) => !covered(rel, coreRoots));
    expect(outside.length).toBeGreaterThan(0);
    expect(outside.filter((file) => !covered(file, paths)).sort()).toEqual([]);
  });
});

// .vercelignore uses .gitignore syntax, so git check-ignore is the reference matcher.
describe(".vercelignore keeps build inputs", () => {
  const PROTECTED: readonly string[] = [
    "apps/marketing",
    "docs/ontology/briefing-workbench.json",
    "design-system.manifest.json",
    "design-system.surfaces.json",
    "design-system.usage.json",
    "tests/fixtures",
    "apps/marketing/src/data/vocabulary.ts",
    APP_SCRIPT,
    MARKETING_SCRIPT,
    "vercel.json",
    "apps/marketing/vercel.json",
    // Same directory names as excluded root folders, one level down.
    "lib/supabase/server.ts",
    "lib/integrations/agent-caller.ts",
    // npm ci needs every apps/* and packages/* workspace manifest the lockfile names.
    "apps/desktop/package.json",
    "packages/core/package.json",
    "packages/ui/package.json",
    "packages/mcp-views/package.json",
  ];
  const SKIPPED_DIRS = new Set(["node_modules", "dist", ".astro"]);

  function filesUnder(path: string): string[] {
    const absolute = join(SOURCE_ROOT, path);
    if (!existsSync(absolute)) throw new Error(`${path} does not exist`);
    if (statSync(absolute).isFile()) return [path];
    return readdirSync(absolute, { withFileTypes: true })
      .filter((entry) => !(entry.isDirectory() && SKIPPED_DIRS.has(entry.name)))
      .flatMap((entry) => (entry.isDirectory() ? filesUnder(`${path}/${entry.name}`) : [`${path}/${entry.name}`]));
  }

  function ignoredBy(paths: readonly string[]): string[] {
    const matcher = tempDir("cadence-vercelignore-");
    copyFileSync(join(SOURCE_ROOT, ".vercelignore"), join(matcher, ".gitignore"));
    spawnSync("git", ["init", "-q"], { cwd: matcher, env: BASE_ENV });
    const result = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], {
      cwd: matcher,
      env: BASE_ENV,
      input: paths.join("\n"),
      encoding: "utf8",
    });
    // Exit 1 means no path matched.
    if (result.status !== 0 && result.status !== 1) throw new Error(`git check-ignore failed: ${result.stderr}`);
    return result.stdout.split("\n").filter((line) => line.length > 0).sort();
  }

  it("ignores no protected file or file an ignore script lists as a build input", () => {
    const inputs = [...PROTECTED, ...readIgnoreScriptPaths(APP_SCRIPT), ...readIgnoreScriptPaths(MARKETING_SCRIPT)];
    const files = [...new Set(inputs.flatMap((path) => filesUnder(path)))];
    expect(files).toContain("tests/fixtures/advisor-day-context.valid.json");
    expect(ignoredBy(files)).toEqual([]);
  });

  it("drops the large non-runtime folders", () => {
    const dropped = [
      "apps/desktop/src/main.tsx",
      "load-tests/k6.js",
      "integrations/claude/plugin.json",
      "supabase/migrations/0001_init.sql",
      "assets/logo.png",
      ".github/workflows/ci.yml",
      "docs/status/archive/2026-10.md",
      "docs/ios-plan/README.md",
      "tests/sql/smoke.sql",
      "tests/acceptance-web-client/runner.test.ts",
      "tests/vercel-ignore.test.ts",
      "tests/setup.mjs",
    ];
    expect(ignoredBy(dropped)).toEqual([...dropped].sort());
  });
});
