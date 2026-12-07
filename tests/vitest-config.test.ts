import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findPureNodeTestFiles, hasPositionalTestFilter, isPureNodeTestFile } from "../scripts/vitest-config-helpers.mjs";

const REPO_ROOT = path.resolve(__dirname, "..");

describe("vitest-config-helpers: CLI positional filter detection", () => {
  it.each([
    [["run"], false],
    [["list", "--filesOnly", "--json"], false],
    [["list", "--filesOnly", "--json", "--maxWorkers=2"], false],
    [["list", "--filesOnly", "--json", "--maxWorkers", "2"], false],
    [["run", "--shard", "1/3", "--pool", "threads"], false],
    [["run", "-t", "handles timezone"], false],
    [["run", "--reporter", "default", "--outputFile", "/tmp/out.json"], false],
    [["run", "tests/desktop-store-contract.test.ts"], true],
    [["run", "--maxWorkers", "2", "tests/desktop-store-contract.test.ts"], true],
    [["related", "--run", "lib/services/occurrence.service.ts"], true],
    [["run", "--", "tests/foo.test.ts"], true],
  ])("hasPositionalTestFilter(%j) === %s", (argv, expected) => {
    expect(hasPositionalTestFilter(argv)).toBe(expected);
  });
});

describe("vitest-config-helpers: pure-node isolation classifier", () => {
  const virtualCase = (relPath: string, files: Record<string, string>) => {
    const absMap = new Map(Object.entries(files).map(([k, v]) => [path.resolve(REPO_ROOT, k), v]));
    return isPureNodeTestFile(path.resolve(REPO_ROOT, relPath), {
      rootDir: REPO_ROOT,
      readFile: (file) => {
        const text = absMap.get(file);
        if (text === undefined) throw new Error(`missing ${file}`);
        return text;
      },
      existsSync: (file) => absMap.has(file),
    });
  };

  it("keeps pure Node .ts/.mjs tests in node-shared even when domain prose mentions window or document", () => {
    expect(virtualCase("tests/pure.test.ts", {
      "tests/pure.test.ts": [
        'import { expect, it } from "vitest";',
        'it("computes the quiet window from a markdown document", () => {',
        '  const window = { start: "08:00", end: "12:00" };',
        '  expect(window).toEqual({ start: "08:00", end: "12:00" });',
        "});",
      ].join("\n"),
    })).toBe(true);
  });

  it.each([
    ["@vitest-environment jsdom directive", "tests/a.test.ts", '// @vitest-environment jsdom\nimport { it } from "vitest";'],
    ["@vitest-environment block comment", "tests/a.test.ts", '/** @vitest-environment jsdom */\nimport { it } from "vitest";'],
    [".dom. filename", "tests/widget.dom.test.ts", 'import { it } from "vitest";'],
    ["-dom filename", "tests/timeline-time-tracking-dom.test.ts", 'import { it } from "vitest";'],
    [".tsx extension", "tests/widget.test.tsx", 'import { it } from "vitest";'],
    ["vi.mock call", "tests/a.test.ts", 'import { vi } from "vitest"; vi.mock("@/lib/x");'],
    ["globalThis access", "tests/a.test.ts", 'export const x = globalThis;'],
    ["process.env write", "tests/a.test.ts", 'process.env.FOO = "1";'],
    ["document reference", "tests/a.test.ts", 'const el = document.createElement("div");'],
  ])("routes %s to isolated", (_label, file, content) => {
    expect(virtualCase(file, { [file]: content })).toBe(false);
  });

  it("routes tests importing a helper that mutates globals or DOM to isolated", () => {
    expect(virtualCase("tests/uses-helper.test.ts", {
      "tests/uses-helper.test.ts": 'import { setup } from "./helpers/mutator"; setup();',
      "tests/helpers/mutator.ts": 'export function setup() { Object.defineProperty(globalThis, "x", { value: 1 }); }',
    })).toBe(false);
  });

  it("defaults unreadable files to isolated", () => {
    expect(virtualCase("tests/missing.test.ts", {})).toBe(false);
  });

  it("never classifies any repo jsdom or @vitest-environment file into node-shared", () => {
    const pure = new Set(findPureNodeTestFiles(REPO_ROOT));
    for (const mustBeIsolated of [
      "tests/day-note-ui.test.tsx",
      "tests/day-note-shortcuts-ui.test.tsx",
      "tests/occurrence-note-shortcuts-ui.test.tsx",
      "tests/timeline-time-tracking-dom.test.tsx",
    ]) {
      expect(pure.has(mustBeIsolated), `${mustBeIsolated} must stay isolated`).toBe(false);
    }
    for (const file of pure) {
      const content = fs.readFileSync(path.join(REPO_ROOT, file), "utf8");
      expect(content, `${file} contains @vitest-environment`).not.toMatch(/@vitest-environment\b/i);
      expect(file, `${file} should not be .tsx`).not.toMatch(/\.tsx$/);
    }
  });
});

describe("vitest-config: two-file jsdom isolation regression", { timeout: 20_000 }, () => {
  it("prevents document.hidden state leaks across two jsdom files routed by the classifier", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-vitest-iso-"));
    try {
      const testsDir = path.join(dir, "tests");
      fs.mkdirSync(testsDir, { recursive: true });
      const fileA = path.join(testsDir, "01-leaker-dom.test.ts");
      const fileB = path.join(testsDir, "02-sentinel-dom.test.ts");
      fs.writeFileSync(fileA, [
        "// @vitest-environment jsdom",
        'import { expect, it } from "vitest";',
        'it("installs an own document.hidden getter without cleanup", () => {',
        '  Object.defineProperty(document, "hidden", { configurable: true, get: () => true });',
        "  expect(document.hidden).toBe(true);",
        "});",
      ].join("\n"));
      fs.writeFileSync(fileB, [
        "// @vitest-environment jsdom",
        'import { expect, it } from "vitest";',
        'it("starts with a fresh document visibility descriptor", () => {',
        '  expect(Object.hasOwn(document, "hidden")).toBe(false);',
        "});",
      ].join("\n"));

      // Confirm our production classifier excludes both from node-shared.
      expect(findPureNodeTestFiles(dir)).toEqual([]);

      const helperUrl = JSON.stringify(path.join(REPO_ROOT, "scripts/vitest-config-helpers.mjs"));
      const vitestConfig = path.join(dir, "vitest.config.mjs");
      fs.writeFileSync(vitestConfig, `
        import { findPureNodeTestFiles } from ${helperUrl};
        const pure = findPureNodeTestFiles(${JSON.stringify(dir)});
        export default {
          test: {
            pool: "threads",
            maxWorkers: 1,
            projects: [
              { test: { name: "node-shared", include: pure, environment: "node", isolate: false } },
              { test: { name: "isolated", include: ["tests/**/*.test.ts"], exclude: pure, environment: "node", isolate: true } },
            ],
          },
        };
      `);

      const vitestBin = path.join(REPO_ROOT, "node_modules/vitest/vitest.mjs");
      const run = spawnSync(process.execPath, [vitestBin, "run", "--config", vitestConfig], {
        cwd: dir,
        encoding: "utf8",
        timeout: 15_000,
      });
      expect(run.status, `${run.stdout}\n${run.stderr}`).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
