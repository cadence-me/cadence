#!/usr/bin/env node
// Fails when one change mixes work that this repository keeps apart.
//
//   node scripts/check-change-shape.mjs
//
// Both rules come from an ablation (docs/qa/2026-12-03-instruction-ablation): agents
// without the long instruction file broke each of them in most runs, so they are
// checks now instead of prose.
//
// Compares the working tree with the merge base of HEAD and origin/main. Exits 0 with
// a note when Git or origin/main is missing, for example in the Dagger containers.

import { spawnSync } from "node:child_process";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parseNameStatus } from "./check-migrations-immutable.mjs";

/** Product code: a change here is development work. */
const CODE = ["app/", "components/", "lib/", "packages/", "apps/", "supabase/", "integrations/", "proxy.ts"];
const USER_GUIDE = "docs/user-guide/";
const IOS_PLAN = ["docs/IOS_PLAN.md", "docs/ios-plan/"];
/** An owner decision about the iOS plan may also touch these. */
const IOS_PLAN_COMPANIONS = ["docs/DECISIONS.md", "AGENTS.md", ".claude/skills/ios-plan-sync/"];

const under = (file, prefixes) => prefixes.some((prefix) => file === prefix || file.startsWith(prefix));

/** Returns one message per broken rule for the changed paths. Pure. */
export function findChangeShapeViolations(paths) {
  const violations = [];
  const code = paths.filter((file) => under(file, CODE));
  const guide = paths.filter((file) => file.startsWith(USER_GUIDE));
  if (guide.length > 0 && code.length > 0) {
    violations.push(
      [
        "This change edits the user guide together with product code:",
        ...guide.map((file) => `  - ${file}`),
        "",
        "Why: what the guide, Privacy, Terms, Trust and marketing say is a separate track from",
        "development, so a feature never waits on wording and wording is reviewed in one place.",
        "",
        "Fix: restore the guide files (`git checkout $(git merge-base HEAD origin/main) -- docs/user-guide`)",
        "and add an entry to docs/MESSAGING_CHANGES.md that says what the guide should say now.",
        "The entry does not block the change. The text itself changes in a messaging ticket.",
      ].join("\n"),
    );
  }
  const plan = paths.filter((file) => under(file, IOS_PLAN));
  const others = paths.filter((file) => !under(file, IOS_PLAN) && !under(file, IOS_PLAN_COMPANIONS));
  if (plan.length > 0 && others.length > 0) {
    violations.push(
      [
        "This change edits the iOS plan together with other work:",
        ...plan.map((file) => `  - ${file}`),
        "",
        "Why: the iOS plan follows web development and never rides along with it. It changes in",
        "its own docs-only pull request, through the ios-plan-sync skill or an owner decision.",
        "",
        "Fix: restore the plan files (`git checkout $(git merge-base HEAD origin/main) -- docs/IOS_PLAN.md docs/ios-plan`).",
        "A web ticket owes the plan nothing beyond its \"Future mobile\" line in docs/TICKETS.md.",
      ].join("\n"),
    );
  }
  return violations;
}

function git(args, cwd) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (result.error || result.status !== 0) return null;
  return result.stdout;
}

export function main(root = process.cwd()) {
  const base =
    git(["rev-parse", "--verify", "--quiet", "origin/main^{commit}"], root) === null
      ? null
      : git(["merge-base", "HEAD", "origin/main"], root)?.trim();
  if (!base) {
    console.log("Change shape: skipped, Git or origin/main is not available here.");
    return 0;
  }
  const diff = git(["diff", "--name-status", "--no-renames", "-z", base], root);
  const untracked = git(["ls-files", "--others", "--exclude-standard", "-z"], root);
  if (diff === null || untracked === null) {
    console.log("Change shape: skipped, `git diff` failed.");
    return 0;
  }
  const paths = [...parseNameStatus(diff).map((entry) => entry.path), ...untracked.split("\0").filter(Boolean)];
  const violations = findChangeShapeViolations(paths);
  if (violations.length > 0) {
    console.error(violations.join("\n\n"));
    return 1;
  }
  console.log(`Change shape: ${paths.length} changed path(s) since ${base.slice(0, 8)}, nothing mixed.`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = main();
}
