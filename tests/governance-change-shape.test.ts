import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

import { findChangeShapeViolations, main, parseArguments } from "../scripts/check-change-shape.mjs";

/**
 * scripts/check-change-shape.mjs: the two mixes that agents made in most runs of the
 * instruction ablation once the long instruction file was gone.
 */
describe("change shape", () => {
  it("passes ordinary feature work with its specifications and ledgers", () => {
    expect(
      findChangeShapeViolations([
        "components/periods/PeriodEditor.tsx",
        "docs/UI_SPEC.md",
        "docs/MESSAGING_CHANGES.md",
        "docs/TICKETS.md",
        "STATUS.md",
      ]),
    ).toEqual([]);
  });

  it("refuses a user guide edit beside product code and says to log a messaging entry", () => {
    const [message, ...rest] = findChangeShapeViolations([
      "components/periods/PeriodEditor.tsx",
      "docs/user-guide/timeline.md",
    ]);
    expect(rest).toEqual([]);
    expect(message).toContain("docs/user-guide/timeline.md");
    expect(message).toContain("docs/MESSAGING_CHANGES.md");
  });

  it("allows a user guide edit in a change with no product code", () => {
    expect(findChangeShapeViolations(["docs/user-guide/timeline.md", "docs/TICKETS.md"])).toEqual([]);
  });

  it("allows a guide edit beside product code once the messaging log records it", () => {
    // A new interaction needs a guide anchor (scripts/check-interactions.mjs), so a
    // feature must be able to add one.
    expect(
      findChangeShapeViolations([
        "components/periods/PeriodEditor.tsx",
        "interaction-registry.json",
        "docs/user-guide/timeline.md",
        "docs/MESSAGING_CHANGES.md",
      ]),
    ).toEqual([]);
  });

  it("never counts the internal QA appendix as user guide wording", () => {
    expect(
      findChangeShapeViolations(["components/periods/PeriodEditor.tsx", "docs/user-guide/internal-qa.md"]),
    ).toEqual([]);
  });

  it("refuses an iOS plan edit beside other work", () => {
    const messages = findChangeShapeViolations(["docs/ios-plan/01-port-map.md", "docs/UI_SPEC.md"]);
    expect(messages).toHaveLength(1);
    expect(messages[0]).toContain("docs-only pull request");
  });

  it("allows an iOS plan refresh alone, or with the owner decision that changes it", () => {
    expect(findChangeShapeViolations(["docs/IOS_PLAN.md", "docs/ios-plan/01-port-map.md"])).toEqual([]);
    expect(findChangeShapeViolations(["docs/IOS_PLAN.md", "docs/DECISIONS.md", "AGENTS.md"])).toEqual([]);
  });
});

describe("check-change-shape.mjs ranges", () => {
  const temporary: string[] = [];
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    return result.stdout.trim();
  };
  const write = (root: string, file: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), `${file}\n`);
  };
  const commit = (root: string, file: string) => {
    write(root, file);
    git(root, "add", ".");
    git(root, "commit", "--quiet", "-m", file);
    return git(root, "rev-parse", "HEAD");
  };
  /** main has README; `parent` adds code; `feature`, stacked on it, adds a guide page. */
  function repository() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-change-shape-"));
    temporary.push(root);
    git(root, "init", "--quiet", "--initial-branch=main");
    commit(root, "README.md");
    git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(root, "switch", "--quiet", "-c", "parent");
    const parent = commit(root, "lib/a.ts");
    git(root, "switch", "--quiet", "-c", "feature");
    const feature = commit(root, "docs/user-guide/timeline.md");
    return { root, parent, feature };
  }
  const quiet = <T,>(run: () => T) => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      return run();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  };

  afterAll(() => {
    for (const root of temporary) fs.rmSync(root, { recursive: true, force: true });
  });

  it("reads --base and --head", () => {
    expect(parseArguments(["--base", "abc", "--head", "def"])).toEqual({ base: "abc", head: "def" });
    expect(parseArguments([])).toEqual({ base: null, head: null });
  });

  it("judges a stacked pull request against its own base, not origin/main", () => {
    const { root, parent, feature } = repository();
    expect(quiet(() => main(root))).toBe(1);
    expect(quiet(() => main(root, { base: parent, head: feature }))).toBe(0);
  });

  it("ignores uncommitted and untracked files when given a head", () => {
    const { root, parent } = repository();
    git(root, "switch", "--quiet", "parent");
    write(root, "docs/user-guide/draft.md");
    expect(quiet(() => main(root))).toBe(1);
    expect(quiet(() => main(root, { head: "HEAD" }))).toBe(0);
    expect(quiet(() => main(root, { base: "origin/main", head: parent }))).toBe(0);
  });

  it("skips with a note when the base does not exist", () => {
    const { root } = repository();
    expect(quiet(() => main(root, { base: "0123456789012345678901234567890123456789", head: "HEAD" }))).toBe(0);
  });
});
