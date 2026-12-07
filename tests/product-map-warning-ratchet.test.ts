import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterAll, describe, expect, it } from "vitest";
import { runProductMapCommand } from "../scripts/build-product-map.mjs";

type Baseline = {
  about: string;
  unratcheted: Record<string, string>;
  ratcheted: Record<string, string[]>;
};

const baselinePath = "scripts/product-map-warning-baseline.json";
const committed = JSON.parse(readFileSync(baselinePath, "utf8")) as Baseline;
const directory = mkdtempSync(join(tmpdir(), "cadence-map-ratchet-"));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function check(baseline: Baseline, ...extra: string[]) {
  const file = join(directory, `baseline-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, `${JSON.stringify(baseline, null, 2)}\n`);
  const output: string[] = [];
  const write = (line: string) => output.push(`${line}\n`);
  const status = runProductMapCommand(["check", "--baseline", file, ...extra], { log: write, error: write });
  return { status, output: output.join(""), file };
}

function copy(): Baseline {
  return JSON.parse(JSON.stringify(committed)) as Baseline;
}

// The tests share one in-process build of the map, about 1 s, so the first check needs more than the default timeout.
describe("product map warning ratchet", { timeout: 30_000 }, () => {
  it("keeps design-system.usage.json differences out of the ratchet", () => {
    expect(committed.unratcheted).toHaveProperty(["design-system.usage.json differences"]);
    expect(committed.ratcheted).not.toHaveProperty(["design-system.usage.json differences"]);
    expect(committed.ratcheted).toHaveProperty(["token descriptions"]);
  });

  it("passes at the committed baseline", () => {
    const result = check(copy());
    expect(result.output).toContain("map:check passed");
    expect(result.output).not.toContain("warning ratchet failed");
    expect(result.status).toBe(0);
  });

  it("fails when a ratcheted category grows and lists the new warning", () => {
    const baseline = copy();
    const [removed, ...rest] = baseline.ratcheted["token descriptions"];
    expect(removed).toBeTruthy();
    baseline.ratcheted["token descriptions"] = rest;
    const result = check(baseline);
    expect(result.status).toBe(1);
    expect(result.output).toContain('Warning category "token descriptions" grew');
    expect(result.output).toContain(`+ ${removed}`);
    expect(result.output).toContain("Raising a baseline is a deliberate edit");
  });

  it("fails on a warning category that is in neither list", () => {
    const baseline = copy();
    delete baseline.ratcheted["token descriptions"];
    const result = check(baseline);
    expect(result.status).toBe(1);
    expect(result.output).toContain('Warning category "token descriptions" is not in');
  });

  it("passes below the baseline, says it can be lowered, and lowers it on request", () => {
    const baseline = copy();
    const fixed = "app/globals.css: --fixed-token has no description comment";
    baseline.ratcheted["token descriptions"] = [...baseline.ratcheted["token descriptions"], fixed].sort();
    const result = check(baseline);
    expect(result.status).toBe(0);
    expect(result.output).toContain("Warning baseline can be lowered");
    expect(result.output).toContain('"token descriptions"');

    const lowered = check(baseline, "--lower-baseline");
    expect(lowered.status).toBe(0);
    expect(lowered.output).toContain("Updated the warning baseline");
    const written = JSON.parse(readFileSync(lowered.file, "utf8")) as Baseline;
    expect(written.ratcheted["token descriptions"]).not.toContain(fixed);
    expect(written.ratcheted["token descriptions"]).toEqual(committed.ratcheted["token descriptions"]);
    expect(written.unratcheted).toEqual(committed.unratcheted);
  });

  it("never raises a baseline when lowering", () => {
    const baseline = copy();
    baseline.ratcheted["token descriptions"] = baseline.ratcheted["token descriptions"].slice(1);
    const result = check(baseline, "--lower-baseline");
    expect(result.status).toBe(1);
    const written = JSON.parse(readFileSync(result.file, "utf8")) as Baseline;
    expect(written.ratcheted["token descriptions"]).toEqual(baseline.ratcheted["token descriptions"]);
  });

  it("reports graph errors through the injected callback and CLI without throwing", () => {
    const logged: string[] = [];
    const errored: string[] = [];
    const baselineFile = join(directory, "baseline-graph-err.json");
    writeFileSync(baselineFile, `${JSON.stringify(copy(), null, 2)}\n`);
    const status = runProductMapCommand(["check", "--baseline", baselineFile], {
      log: (line) => logged.push(line),
      error: (line) => errored.push(line),
      buildResult: {
        map: {
          counts: { nodes: { feature: 1 } },
          nodes: [{ id: "feature:marketing-site", kind: "feature", name: "Marketing" }],
          links: [],
          warnings: committed.ratcheted,
        },
        scanned: 1,
        errors: ["Duplicate id feature:marketing-site (interaction-registry.json)"],
      },
    });
    expect(status).toBe(1);
    expect(errored).toContain("map:check failed with 1 error(s):");
    expect(errored).toContain("- Duplicate id feature:marketing-site (interaction-registry.json)");

    // Also verify `show` honors the injected `log` callback instead of writing to console directly.
    const shown: string[] = [];
    const showStatus = runProductMapCommand(["show", "feature:marketing-site"], {
      log: (line) => shown.push(line),
      error: () => {},
      buildResult: {
        map: {
          counts: { nodes: { feature: 1 } },
          nodes: [{ id: "feature:marketing-site", kind: "feature", name: "Marketing" }],
          links: [],
          warnings: {},
        },
        scanned: 1,
        errors: [],
      },
    });
    expect(showStatus).toBe(0);
    expect(shown.join("\n")).toContain("feature:marketing-site");

    // Real CLI reproduction: duplicate features[0] in a disposable repo copy.
    const repoRoot = resolve(__dirname, "..");
    const sandbox = mkdtempSync(join(tmpdir(), "cadence-map-invalid-"));
    try {
      for (const entry of readdirSync(repoRoot)) {
        if (entry === ".git" || entry === "interaction-registry.json" || entry === "scripts") continue;
        symlinkSync(join(repoRoot, entry), join(sandbox, entry));
      }
      mkdirSync(join(sandbox, "scripts"));
      for (const scriptEntry of readdirSync(join(repoRoot, "scripts"))) {
        const src = join(repoRoot, "scripts", scriptEntry);
        const dest = join(sandbox, "scripts", scriptEntry);
        if (scriptEntry === "build-product-map.mjs") copyFileSync(src, dest);
        else symlinkSync(src, dest);
      }
      const reg = JSON.parse(readFileSync(join(repoRoot, "interaction-registry.json"), "utf8")) as {
        features: unknown[];
      };
      reg.features = [reg.features[0], reg.features[0], ...reg.features.slice(1)];
      writeFileSync(join(sandbox, "interaction-registry.json"), `${JSON.stringify(reg, null, 2)}\n`);

      const cli = spawnSync(process.execPath, [join(sandbox, "scripts/build-product-map.mjs"), "check"], {
        cwd: sandbox,
        encoding: "utf8",
        timeout: 20_000,
      });
      expect(cli.status).toBe(1);
      expect(cli.stderr).toContain("map:check failed with 1 error(s):");
      expect(cli.stderr).toContain("- Duplicate id feature:marketing-site");
      expect(cli.stderr).not.toContain("TypeError");
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
