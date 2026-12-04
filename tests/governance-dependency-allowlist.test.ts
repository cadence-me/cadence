import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every dependency of every package manifest is named in
 * config/dependency-allowlist.json. A name in a manifest that is not on the
 * list fails, and so does a list entry no manifest uses.
 */

const REPO_ROOT = path.resolve(__dirname, "..");
const ALLOWLIST_PATH = "config/dependency-allowlist.json";
const SECTIONS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"] as const;

type Section = (typeof SECTIONS)[number];
type Names = Partial<Record<Section, string[]>>;
type Allowlist = Record<string, Names>;

function manifestPaths(): string[] {
  const nested = ["apps", "packages"].flatMap((directory) =>
    fs
      .readdirSync(path.join(REPO_ROOT, directory), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => `${directory}/${entry.name}/package.json`)
      .filter((file) => fs.existsSync(path.join(REPO_ROOT, file))),
  );
  return ["package.json", ...nested.sort()];
}

function readManifests(): Allowlist {
  const manifests: Allowlist = {};
  for (const file of manifestPaths()) {
    const manifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, file), "utf8")) as Partial<
      Record<Section, Record<string, string>>
    >;
    manifests[file] = {};
    for (const section of SECTIONS) {
      if (manifest[section]) manifests[file][section] = Object.keys(manifest[section]);
    }
  }
  return manifests;
}

function compareDependencies(manifests: Allowlist, allowlist: Allowlist): string[] {
  const problems: string[] = [];
  for (const [file, sections] of Object.entries(manifests)) {
    if (!allowlist[file]) {
      problems.push(`${file} is a new package manifest with no entry in ${ALLOWLIST_PATH}.`);
      continue;
    }
    for (const section of SECTIONS) {
      const allowed = new Set(allowlist[file][section] ?? []);
      for (const name of sections[section] ?? []) {
        if (!allowed.has(name)) problems.push(`${file} adds "${name}" to ${section}; it is not on the allowlist.`);
      }
    }
  }
  for (const [file, sections] of Object.entries(allowlist)) {
    if (!manifests[file]) {
      problems.push(`${ALLOWLIST_PATH} lists ${file}, which no longer exists. Remove the entry.`);
      continue;
    }
    for (const section of SECTIONS) {
      const used = new Set(manifests[file][section] ?? []);
      for (const name of sections[section] ?? []) {
        if (!used.has(name)) {
          problems.push(`${ALLOWLIST_PATH} lists "${name}" under ${file} ${section}, but the manifest does not use it. Remove the entry.`);
        }
      }
    }
  }
  return problems;
}

function formatProblems(problems: string[]): string {
  if (problems.length === 0) return "";
  return [
    "Package manifests and the dependency allowlist disagree:",
    ...problems.map((problem) => `  - ${problem}`),
    "",
    "Adding a dependency is an owner decision. This product adds no component library, no",
    "state-management library, no analytics or tracking script, no auth vendor and no payment SDK.",
    "First look for a way to do the work with what is already installed.",
    `If the owner approved the dependency, add its name to ${ALLOWLIST_PATH} under the same manifest`,
    "and section, in the same change, and say in the pull request where the owner approved it.",
    "When you remove a dependency, remove its allowlist entry too.",
  ].join("\n");
}

describe("dependency allowlist", () => {
  const allowlist = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ALLOWLIST_PATH), "utf8")) as Allowlist;

  it("matches every package manifest in the repository", () => {
    expect(formatProblems(compareDependencies(readManifests(), allowlist))).toBe("");
  });

  it("covers the root manifest and every app and package manifest", () => {
    expect(Object.keys(allowlist).sort()).toEqual(manifestPaths().sort());
    expect(manifestPaths()).toContain("apps/desktop/package.json");
    expect(manifestPaths()).toContain("packages/core/package.json");
  });

  it("fails on a new dependency, a new manifest and an unused entry", () => {
    const listed: Allowlist = { "package.json": { dependencies: ["next", "react"], devDependencies: ["vitest"] } };

    const added = compareDependencies(
      { "package.json": { dependencies: ["next", "react", "zustand"], devDependencies: ["vitest"] } },
      listed,
    );
    expect(added).toEqual(['package.json adds "zustand" to dependencies; it is not on the allowlist.']);
    expect(formatProblems(added)).toContain("owner decision");
    expect(formatProblems(added)).toContain("state-management library");
    expect(formatProblems(added)).toContain(ALLOWLIST_PATH);

    // A name allowed as a devDependency is not allowed as a runtime dependency.
    expect(
      compareDependencies({ "package.json": { dependencies: ["next", "react", "vitest"], devDependencies: ["vitest"] } }, listed),
    ).toHaveLength(1);

    expect(
      compareDependencies({ ...listed, "apps/mobile/package.json": { dependencies: ["expo"] } }, listed)[0],
    ).toContain("apps/mobile/package.json is a new package manifest");

    expect(compareDependencies({ "package.json": { dependencies: ["next"], devDependencies: ["vitest"] } }, listed)).toEqual([
      `${ALLOWLIST_PATH} lists "react" under package.json dependencies, but the manifest does not use it. Remove the entry.`,
    ]);

    expect(compareDependencies(listed, listed)).toEqual([]);
  });
});
