import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * scripts/git-freshness.mjs and the branch guard in .githooks: the report, the
 * core.hooksPath rewrite and the STATUS.md archive prompt. Every Git command runs in
 * a throwaway copy of a template repository; nothing here touches this checkout's config.
 */

type FreshnessModule = {
  formatReport: (state: Record<string, unknown>) => string;
  formatStatusArchive: (statusArchive: { bytes: number; inProgress: boolean } | null) => string;
  hooksPathAction: (current: string, repoRoots: string[]) => "set" | "keep" | "rewrite" | "foreign";
};

const repoRoot = path.resolve(__dirname, "..");
const hooksDir = path.join(repoRoot, ".githooks");
const script = path.join(repoRoot, "scripts", "git-freshness.mjs");

const gitEnv: NodeJS.ProcessEnv = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.invalid",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.invalid",
  GIT_TERMINAL_PROMPT: "0",
  // Commits, merges and fetches otherwise each spawn `git maintenance run --auto`.
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "maintenance.auto",
  GIT_CONFIG_VALUE_0: "false",
};
delete gitEnv.CADENCE_ALLOW_STALE_BRANCH;
delete gitEnv.CLAUDE_CODE_REMOTE;

type Result = { status: number; stdout: string; stderr: string };

function run(cwd: string, command: string, args: string[], env: Record<string, string> = {}): Promise<Result> {
  return new Promise((resolve) => {
    execFile(command, args, { cwd, encoding: "utf8", env: { ...gitEnv, ...env } }, (error, stdout, stderr) => {
      const code = (error as { code?: unknown } | null)?.code;
      resolve({ status: error ? (typeof code === "number" ? code : -1) : 0, stdout: stdout.trim(), stderr: stderr.trim() });
    });
  });
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await run(cwd, "git", args);
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout;
}

function gitSync(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
}

/** Writes commits and refs from a `git fast-import` stream in one process. */
function fastImport(cwd: string, stream: string[]): void {
  const result = spawnSync("git", ["fast-import", "--quiet"], { cwd, encoding: "utf8", env: gitEnv, input: stream.join("\n") });
  if (result.status !== 0) throw new Error(`git fast-import failed: ${result.stderr}`);
}

let freshness: FreshnessModule;
let tmp: string;
const templates: Record<"behind" | "status" | "gone", string> = { behind: "", status: "", gone: "" };

/**
 * behind: origin with two empty commits on main; the `work` clone is one commit behind
 *   and `other` is level with origin.
 * status: origin plus a `work` clone whose main has a 10-byte STATUS.md.
 * gone: see buildGoneTemplate.
 */
beforeAll(async () => {
  // @ts-expect-error The command is a plain Node ESM script.
  freshness = await import("../scripts/git-freshness.mjs");
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cadence-git-freshness-")));
  for (const name of ["behind", "status"] as const) {
    const dir = path.join(tmp, `template-${name}`);
    const work = path.join(dir, "work");
    fs.mkdirSync(dir);
    gitSync(dir, "init", "--quiet", "--bare", "-b", "main", "origin.git");
    gitSync(dir, "clone", "--quiet", "origin.git", "work");
    if (name === "status") {
      fs.writeFileSync(path.join(work, "STATUS.md"), "x".repeat(10));
      gitSync(work, "add", "STATUS.md");
    }
    gitSync(work, "commit", "--quiet", "--allow-empty", "-m", "base");
    gitSync(work, "push", "--quiet", "origin", "main");
    if (name === "behind") {
      const other = path.join(dir, "other");
      gitSync(dir, "clone", "--quiet", "origin.git", "other");
      gitSync(other, "commit", "--quiet", "--allow-empty", "-m", "ahead");
      gitSync(other, "push", "--quiet", "origin", "main");
    }
    gitSync(work, "fetch", "--quiet", "origin");
    templates[name] = dir;
  }
  templates.gone = buildGoneTemplate(path.join(tmp, "template-gone"));
});

/**
 * The state `git:fresh` cleans up after merges, written with one `git fast-import` per
 * repository instead of a clone, five pushes and two fetches. Both streams write the same
 * commits, so the hashes match. Origin's main is base, ahead, done and a merge of done;
 * origin has no `done` or `wip` branch any more. The `work` clone last fetched before the
 * merge: main is at base, origin/main at ahead, and the stale origin/done is still there.
 * `done` (merged) and `wip` (unmerged, never on origin/main) both track remote branches
 * that are gone.
 */
function buildGoneTemplate(dir: string): string {
  const work = path.join(dir, "work");
  fs.mkdirSync(dir);
  gitSync(dir, "init", "--quiet", "--bare", "-b", "main", "origin.git");
  gitSync(dir, "init", "--quiet", "-b", "main", "work");
  // Current dates, so `wip` is not reported as a branch with no commit for 14+ days.
  const date = `${Math.floor(Date.now() / 1000)} +0000`;
  const commit = (ref: string, mark: number, message: string, ...parents: string[]) =>
    [
      `commit ${ref}`,
      `mark :${mark}`,
      `committer Test <test@example.invalid> ${date}`,
      `data ${message.length}`,
      message,
      ...parents.map((parent, index) => `${index === 0 ? "from" : "merge"} ${parent}`),
      "",
    ].join("\n");
  const base = commit("refs/heads/main", 1, "base");
  fastImport(path.join(dir, "origin.git"), [
    base,
    commit("refs/heads/main", 2, "ahead", ":1"),
    commit("refs/heads/main", 3, "done", ":2"),
    commit("refs/heads/main", 4, "merge done", ":2", ":3"),
  ]);
  fastImport(work, [
    base,
    commit("refs/remotes/origin/main", 2, "ahead", ":1"),
    commit("refs/heads/done", 3, "done", ":2"),
    "reset refs/remotes/origin/done\nfrom :3\n",
    commit("refs/heads/wip", 4, "wip", ":1"),
  ]);
  fs.appendFileSync(
    path.join(work, ".git", "config"),
    [
      '[remote "origin"]',
      "\turl = ../origin.git",
      "\tfetch = +refs/heads/*:refs/remotes/origin/*",
      ...["done", "wip"].flatMap((branch) => [`[branch "${branch}"]`, "\tremote = origin", `\tmerge = refs/heads/${branch}`]),
      "",
    ].join("\n"),
  );
  return dir;
}

afterAll(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

let copies = 0;
/** A private copy of a template whose clones point at the copy's own origin. */
async function makeRepos(template: keyof typeof templates) {
  const dir = path.join(tmp, `case-${(copies += 1)}`);
  fs.cpSync(templates[template], dir, { recursive: true });
  const work = path.join(dir, "work");
  const other = path.join(dir, "other");
  const origin = path.join(dir, "origin.git");
  await git(work, "remote", "set-url", "origin", origin);
  if (fs.existsSync(other)) await git(other, "remote", "set-url", "origin", origin);
  return { dir, work, other };
}

/** A no-op branch guard file, so git-freshness treats `.githooks` as present. */
function addHooksDir(work: string) {
  const hooks = path.join(work, ".githooks");
  fs.mkdirSync(hooks);
  fs.writeFileSync(path.join(hooks, "reference-transaction"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
}

/** Rewrites STATUS.md to `bytes` bytes on origin/main. */
async function pushStatus(work: string, bytes: number) {
  fs.writeFileSync(path.join(work, "STATUS.md"), "x".repeat(bytes));
  await git(work, "commit", "--quiet", "-am", "status");
  await git(work, "push", "--quiet", "origin", "main");
  await git(work, "fetch", "--quiet", "origin");
}

describe("git freshness report", () => {
  const empty = {
    hooks: null,
    fetchError: null,
    mainUpdate: null,
    current: null,
    deleted: [],
    mergedWorktrees: [],
    dirtyStale: [],
    staleBranches: [],
    orphanFolders: [],
  };

  it("prints nothing when everything is current", () => {
    expect(freshness.formatReport(empty)).toBe("");
    expect(freshness.formatReport({ ...empty, current: { branch: "feature", behind: 0 } })).toBe("");
  });

  it("names a stale branch, deleted branches and leftovers", () => {
    const report = freshness.formatReport({
      ...empty,
      current: { branch: "feature", behind: 5 },
      deleted: ["old-a", "old-b"],
      mergedWorktrees: [".claude/worktrees/done"],
      orphanFolders: ["release-0.1.7"],
    });
    expect(report).toContain("`feature` is 5 commit(s) behind origin/main");
    expect(report).toContain("old-a, old-b");
    expect(report).toContain(".claude/worktrees/done");
    expect(report).toContain("release-0.1.7");
  });
});

describe("branch guard Git hook", () => {
  it.concurrent("refuses a new branch behind origin/main and allows a fresh one", async () => {
    const { work } = await makeRepos("behind");
    await git(work, "config", "core.hooksPath", hooksDir);

    const stale = await run(work, "git", ["switch", "-c", "stale"]);
    expect(stale.status).not.toBe(0);
    expect(stale.stderr).toContain("1 commit(s) behind origin/main");
    expect((await run(work, "git", ["rev-parse", "--verify", "--quiet", "refs/heads/stale"])).status).not.toBe(0);

    const worktree = await run(work, "git", ["worktree", "add", "-b", "wt-stale", "../wt-stale", "main"]);
    expect(worktree.status).not.toBe(0);

    expect((await run(work, "git", ["switch", "-c", "fresh", "origin/main"])).status).toBe(0);
    expect((await run(work, "git", ["worktree", "add", "-b", "wt-fresh", "../wt-fresh", "origin/main"])).status).toBe(0);
  });

  it.concurrent("leaves existing branches, commits and deletions alone", async () => {
    const { work } = await makeRepos("behind");
    await git(work, "config", "core.hooksPath", hooksDir);
    for (const args of [["commit", "--allow-empty", "-m", "local"], ["switch", "-c", "x", "origin/main"], ["switch", "main"], ["branch", "-D", "x"]]) {
      expect((await run(work, "git", args)).status).toBe(0);
    }
  });

  it.concurrent("lets pack-refs and gc pack an existing stale branch", async () => {
    const { work } = await makeRepos("behind");
    await git(work, "branch", "old-stale", "main");
    await git(work, "config", "core.hooksPath", hooksDir);
    expect((await run(work, "git", ["pack-refs", "--all"])).status).toBe(0);
    const loose = await run(work, "git", ["update-ref", "refs/heads/loose-again", "main"], { CADENCE_ALLOW_STALE_BRANCH: "1" });
    expect(loose.status).toBe(0);
    expect((await run(work, "git", ["gc", "--quiet"])).status).toBe(0);
    expect((await git(work, "branch", "--format=%(refname:short)")).split("\n").sort()).toEqual([
      "loose-again",
      "main",
      "old-stale",
    ]);
  });

  it.concurrent("honors the escape hatches", async () => {
    const { work } = await makeRepos("behind");
    await git(work, "config", "core.hooksPath", hooksDir);
    expect((await run(work, "git", ["branch", "a"], { CADENCE_ALLOW_STALE_BRANCH: "1" })).status).toBe(0);

    await git(work, "config", "cadence.branchGuard", "warn");
    const warned = await run(work, "git", ["branch", "b"]);
    expect(warned.status).toBe(0);
    expect(warned.stderr).toContain("cadence branch guard");

    await git(work, "config", "cadence.branchGuard", "off");
    const off = await run(work, "git", ["branch", "c"]);
    expect(off.status).toBe(0);
    expect(off.stderr).toBe("");
  });
});

describe("git:fresh command", () => {
  it.concurrent("fast-forwards main, deletes merged gone branches and keeps unmerged work", async () => {
    // `done` was merged and its remote branch deleted; unmerged `wip` lost its remote branch too.
    const { work } = await makeRepos("gone");

    const result = await run(work, "node", [script]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Fast-forwarded local main by 3 commit(s) in the main checkout");
    expect(result.stdout).toContain("Deleted merged local branches whose remote branch is gone: done.");
    expect((await git(work, "branch", "--format=%(refname:short)")).split("\n").sort()).toEqual(["main", "wip"]);
    expect(await git(work, "rev-parse", "main")).toBe(await git(work, "rev-parse", "origin/main"));

    expect((await run(work, "node", [script])).stdout).toBe("");
  });

  it.concurrent("reports a branch that is behind without changing it", async () => {
    const { work } = await makeRepos("behind");
    await git(work, "switch", "--quiet", "-c", "feature", "main");
    const tip = await git(work, "rev-parse", "HEAD");
    const result = await run(work, "node", [script]);
    expect(result.stdout).toContain("`feature` is 1 commit(s) behind origin/main");
    expect(await git(work, "rev-parse", "HEAD")).toBe(tip);
  });
});

describe("core.hooksPath decision", () => {
  const roots = ["/repo/main", "/repo/main/.claude/worktrees/a"];

  it.each([
    ["", "set"],
    [".githooks", "keep"],
    // An absolute path to this repository's .githooks, in any checkout.
    ["/repo/main/.githooks", "rewrite"],
    ["/repo/main/.claude/worktrees/a/.githooks/", "rewrite"],
    // Every other value belongs to the owner.
    ["/elsewhere/.githooks", "foreign"],
    ["/repo/main/hooks", "foreign"],
    ["custom-hooks", "foreign"],
  ])("treats %j as %s", (current, action) => {
    expect(freshness.hooksPathAction(current, roots)).toBe(action);
  });
});

describe("git:fresh core.hooksPath rewrite", () => {
  it.concurrent("rewrites the main checkout's absolute .githooks path to the relative form", async () => {
    const { work } = await makeRepos("status");
    addHooksDir(work);
    await git(work, "config", "core.hooksPath", path.join(work, ".githooks"));
    const result = await run(work, "node", [script]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`Rewrote core.hooksPath from \`${path.join(work, ".githooks")}\` to \`.githooks\``);
    expect(await git(work, "config", "--get", "core.hooksPath")).toBe(".githooks");
  });

  it.concurrent("rewrites from a worktree when the value names another worktree's .githooks", async () => {
    const { dir, work } = await makeRepos("status");
    addHooksDir(work);
    await git(work, "add", ".githooks");
    await git(work, "commit", "--quiet", "-m", "hooks");
    await git(work, "push", "--quiet", "origin", "main");
    const tree = path.join(dir, "tree");
    await git(work, "worktree", "add", "--quiet", "--detach", tree, "HEAD");
    await git(work, "config", "core.hooksPath", path.join(tree, ".githooks"));
    const result = await run(work, "node", [script]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Rewrote core.hooksPath");
    expect(await git(tree, "config", "--get", "core.hooksPath")).toBe(".githooks");
  });

  it.concurrent("reports a foreign value and changes nothing", async () => {
    const { dir, work } = await makeRepos("status");
    addHooksDir(work);
    const foreign = path.join(dir, "other-hooks");
    await git(work, "config", "core.hooksPath", foreign);
    const result = await run(work, "node", [script]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(`core.hooksPath is \`${foreign}\`, so the branch guard in .githooks is off. Tell the owner.`);
    expect(await git(work, "config", "--get", "core.hooksPath")).toBe(foreign);
  });
});

describe("STATUS.md archive prompt", () => {
  it("formats nothing at or below 34,000 bytes", () => {
    expect(freshness.formatStatusArchive(null)).toBe("");
    expect(freshness.formatStatusArchive({ bytes: 34_000, inProgress: false })).toBe("");
  });

  it("asks for a separate archive PR on the fixed branch", () => {
    const line = freshness.formatStatusArchive({ bytes: 36_512, inProgress: false });
    expect(line).toBe(
      "STATUS.md on origin/main is 36,512 bytes of the 40,000 limit; before feature work, run " +
        "`npm run status:archive` on a branch named `chore/status-archive` from origin/main and " +
        "merge it as its own docs-only PR.",
    );
  });

  it("says the archive is in progress when the branch exists", () => {
    const line = freshness.formatStatusArchive({ bytes: 36_512, inProgress: true });
    expect(line).toContain("`origin/chore/status-archive` exists, so the archive is in progress.");
    expect(line).not.toContain("before feature work");
  });

  it.concurrent("reads the size from origin/main and the archive branch from origin", async () => {
    const { work } = await makeRepos("status");
    await pushStatus(work, 35_000);
    const prompt = await run(work, "node", [script]);
    expect(prompt.status).toBe(0);
    expect(prompt.stdout).toContain("STATUS.md on origin/main is 35,000 bytes of the 40,000 limit; before feature work");

    await git(work, "push", "--quiet", "origin", "main:refs/heads/chore/status-archive");
    const inProgress = await run(work, "node", [script]);
    expect(inProgress.stdout).toContain("the archive is in progress");
    expect(inProgress.stdout).not.toContain("before feature work");
  });

  it.concurrent("stays silent when STATUS.md is small", async () => {
    const { work } = await makeRepos("status");
    await pushStatus(work, 1_000);
    expect((await run(work, "node", [script])).stdout).toBe("");
  });
});
