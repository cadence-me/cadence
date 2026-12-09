#!/usr/bin/env node
// One command for "is this change done": runs every repository check and
// prints one line per step. A failing step prints its own output, which names
// the rule and the fix. Later steps still run, so one pass reports everything.
//
//   npm run verify            every step
//   npm run verify -- --fast  skip the production builds
//   npm run verify -- --list  print the steps and exit
//
// A change that touches only documents CI treats as docs-only
// (scripts/ci-classify-changes.mjs) skips lint, tests and builds, as CI does.
import { spawnSync } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

import { isDocsOnlyPath } from "./ci-classify-changes.mjs";

/** Paths the Mac app compiles besides its own folder. */
const DESKTOP_SHARED = ["components/", "lib/", "packages/", "apps/desktop/"];
const MARKETING = ["apps/marketing/", "packages/ui/"];
/** What the web-client acceptance runner is built from; `npm run test` excludes its tests. */
const WEB_CLIENT_RUNNER = [
  "scripts/acceptance/",
  "scripts/mcp-acceptance-cleanup.mjs",
  "scripts/mcp-fixture-cleanup.mjs",
  "scripts/mcp-session-broker.mjs",
  "tests/acceptance-web-client/",
  "vitest.config.ts",
];

/**
 * The steps, in order. `when` receives the changed paths (null when Git cannot
 * say) and returns false to skip a step that the change cannot affect. `code`
 * marks a step that a docs-only change skips. agents:check runs the interaction
 * check itself, so that has no step of its own.
 */
export const VERIFY_STEPS = [
  { name: "codegen:check", command: ["npm", "run", "--silent", "codegen:check"] },
  { name: "agents:check", command: ["npm", "run", "--silent", "agents:check"] },
  { name: "map:check", command: ["npm", "run", "--silent", "map:check"] },
  { name: "resolvers:check", command: ["npm", "run", "--silent", "resolvers:check"] },
  { name: "migrations:check", command: ["npm", "run", "--silent", "migrations:check"] },
  { name: "changes:check", command: ["npm", "run", "--silent", "changes:check"] },
  { name: "lint", command: ["npm", "run", "--silent", "lint"], code: true },
  { name: "typecheck", command: ["npm", "run", "--silent", "typecheck"] },
  { name: "test", command: ["npm", "run", "--silent", "test"], code: true },
  {
    // Needs installed Google Chrome and takes about two minutes, so it runs
    // only when the change names a runner file.
    name: "test:web-client",
    command: ["npm", "run", "--silent", "test:web-client"],
    when: (changed) => changed !== null && touches(changed, WEB_CLIENT_RUNNER),
    skipNote: "no change to the web-client acceptance runner",
  },
  {
    // desktop:build runs the same tsc first, so this step runs only under --fast.
    name: "desktop:typecheck",
    command: ["npm", "run", "--silent", "desktop:typecheck"],
    fastOnly: true,
    when: (changed) => touches(changed, DESKTOP_SHARED),
    skipNote: "no change under components/, lib/, packages/ or apps/desktop/",
  },
  { name: "build", command: ["npm", "run", "--silent", "build"], slow: true, code: true },
  {
    name: "desktop:build",
    command: ["npm", "run", "--silent", "desktop:build"],
    slow: true,
    when: (changed) => touches(changed, DESKTOP_SHARED),
    skipNote: "no change under components/, lib/, packages/ or apps/desktop/",
  },
  {
    name: "marketing:build",
    command: ["npm", "run", "--silent", "marketing:build"],
    slow: true,
    when: (changed) => touches(changed, MARKETING),
    skipNote: "no change under apps/marketing/ or packages/ui/",
  },
];

/** True when Git could not list the change, or a changed path has one of the prefixes. */
export function touches(changed, prefixes) {
  if (changed === null) return true;
  return changed.some((file) => prefixes.some((prefix) => file.startsWith(prefix)));
}

/** Picks the steps to run. Pure, so tests can call it. */
export function planVerify({ changed, fast }) {
  const docsOnly = changed !== null && changed.length > 0 && changed.every(isDocsOnlyPath);
  return VERIFY_STEPS.map((step) => {
    if (docsOnly && step.code) return { ...step, skip: "docs-only change" };
    if (fast && step.slow) return { ...step, skip: "--fast" };
    if (!fast && step.fastOnly) return { ...step, skip: "desktop:build typechecks" };
    if (step.when && !step.when(changed)) return { ...step, skip: step.skipNote };
    return { ...step, skip: null };
  });
}

function git(args) {
  const result = spawnSync("git", args, { encoding: "utf8" });
  return result.status === 0 ? result.stdout : null;
}

/** Paths changed against origin/main, committed or not. Null when Git cannot say. */
function changedPaths() {
  const base = git(["merge-base", "HEAD", "refs/remotes/origin/main"]);
  if (base === null) return null;
  const committed = git(["diff", "--name-only", base.trim()]);
  const untracked = git(["ls-files", "--others", "--exclude-standard"]);
  if (committed === null || untracked === null) return null;
  return [...new Set(`${committed}\n${untracked}`.split("\n").filter(Boolean))];
}

function main() {
  const args = new Set(process.argv.slice(2));
  const plan = planVerify({ changed: changedPaths(), fast: args.has("--fast") });
  if (args.has("--list")) {
    for (const step of plan) console.log(`${step.skip ? "skip" : "run "} ${step.name}${step.skip ? ` (${step.skip})` : ""}`);
    return;
  }

  const failed = [];
  for (const step of plan) {
    if (step.skip) {
      console.log(`verify: skip ${step.name} (${step.skip})`);
      continue;
    }
    const started = Date.now();
    const result = spawnSync(step.command[0], step.command.slice(1), {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    const seconds = Math.round((Date.now() - started) / 1000);
    if (result.status === 0) {
      console.log(`verify: ok   ${step.name} (${seconds} s)`);
      continue;
    }
    failed.push(step.name);
    console.log(`verify: FAIL ${step.name} (${seconds} s)`);
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trimEnd();
    const lines = output.split("\n");
    // Keep the end of a long log: test runners and compilers summarise there.
    console.log(lines.length > 200 ? ["[... earlier output cut; run the step alone for all of it ...]", ...lines.slice(-200)].join("\n") : output);
  }

  if (failed.length > 0) {
    console.log(`verify: ${failed.length} step(s) failed: ${failed.join(", ")}. Rerun one with \`npm run ${failed[0]}\`.`);
    process.exit(1);
  }
  console.log("verify: every step passed.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
