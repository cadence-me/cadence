import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

type Interaction = {
  id: string;
  implementation?: string[];
  platforms?: Record<string, { implementation?: string[] }>;
};
type Registry = {
  source_exclusions: Array<{ path: string; reason: string }>;
  source_inventory?: unknown;
  interactions: Interaction[];
};
type Lock = { generatedFrom: string; markers: string[] };

/** scripts/check-interactions.mjs against mutated copies of the registry (--registry) and the marker lock (--lock). */
const directory = mkdtempSync(join(tmpdir(), "cadence-marker-lock-"));
const registryText = readFileSync("interaction-registry.json", "utf8");
const lockText = readFileSync("interaction-markers.lock.json", "utf8");
afterAll(() => rmSync(directory, { recursive: true, force: true }));

let checks = 0;
function check({ registry: mutateRegistry, lock: mutateLock }: { registry?: (registry: Registry) => void; lock?: (lock: Lock) => void }) {
  const registry = JSON.parse(registryText) as Registry;
  const lock = JSON.parse(lockText) as Lock;
  mutateRegistry?.(registry);
  mutateLock?.(lock);
  const id = checks++;
  const registryFile = join(directory, `registry-${id}.json`);
  const lockFile = join(directory, `lock-${id}.json`);
  writeFileSync(registryFile, JSON.stringify(registry));
  writeFileSync(lockFile, JSON.stringify(lock));
  return new Promise<{ status: number | null; output: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["scripts/check-interactions.mjs", "--registry", registryFile, "--lock", lockFile]);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { output += chunk; });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, output }));
  });
}

function references(interaction: Interaction): string[] {
  return [...(interaction.implementation ?? []), ...Object.values(interaction.platforms ?? {}).flatMap((platform) => platform.implementation ?? [])].map(
    (reference) => reference.split("#")[0],
  );
}

const registry = JSON.parse(registryText) as Registry;
const lock = JSON.parse(lockText) as Lock;
const tiedIds = (file: string) => registry.interactions.filter((interaction) => references(interaction).includes(file)).map((interaction) => interaction.id).sort();
const lockFiles = [...new Set(lock.markers.map((line) => line.slice(0, line.lastIndexOf(" "))))];
const excluded = new Set(registry.source_exclusions.map((exclusion) => exclusion.path));
/** A cataloged file tied to 1 to 12 interactions, with a lock line. */
const file = lockFiles.find((path) => !excluded.has(path) && tiedIds(path).length > 0 && tiedIds(path).length <= 12)!;
const firstLine = lock.markers.find((line) => line.startsWith(`${file} `))!;
const lineOf = (output: string, path: string) => output.split("\n").find((line) => line.startsWith(`- ${path} interaction marker`)) ?? "";

describe("interaction marker lock failure", () => {
  it.concurrent("lists the interaction ids tied to the file and asks for a text review", async () => {
    const result = await check({ lock: (copy) => void copy.markers.splice(copy.markers.indexOf(firstLine), 1) });
    expect(result.status).toBe(1);
    const line = lineOf(result.output, file);
    const label = firstLine.slice(firstLine.lastIndexOf(" ") + 1);
    expect(line).toContain(`${file} interaction marker count changed: lock=`);
    expect(line).toContain(`Added: ${label}. Removed: none.`);
    for (const id of tiedIds(file)) expect(line).toContain(id);
    expect(line).toContain("review those entries' text");
    expect(line).toContain('run "npm run codegen" and commit interaction-markers.lock.json');
  });

  it.concurrent("caps the id list for a file tied to many interactions", async () => {
    const extra = registry.interactions.map((interaction) => interaction.id).filter((id) => !tiedIds(file).includes(id));
    const result = await check({
      lock: (copy) => void copy.markers.push(`${file} select`),
      registry: (copy) => {
        for (const id of extra.slice(0, 20)) copy.interactions.find((interaction) => interaction.id === id)!.implementation!.push(file);
      },
    });
    expect(result.status).toBe(1);
    const line = lineOf(result.output, file);
    expect(line).toContain("Removed: select.");
    expect(line).toMatch(/Interactions tied to this file: (?:INT-[A-Z0-9-]+, ){11}INT-[A-Z0-9-]+ and \d+ more\./);
  });

  it.concurrent("fails without a lock and for a hand-written count", async () => {
    const [missing, counted] = await Promise.all([
      check({ lock: (copy) => void Object.assign(copy, { markers: undefined, count: lock.markers.length }) }),
      check({ registry: (copy) => void (copy.source_inventory = [{ path: file, classification: "cataloged", interaction_marker_count: 1, interaction_ids: [] }]) }),
    ]);
    expect(missing.status).toBe(1);
    expect(missing.output).toContain("is not an interaction marker lock");
    expect(counted.status).toBe(1);
    expect(counted.output).toContain("must not have source_inventory (removed in schema 1.5.0)");
  });
});

describe("interaction source catalog rules", () => {
  it.concurrent("G1 and G5: a file no interaction cites, and an interaction that cites no control", async () => {
    const result = await check({
      registry: (copy) => {
        for (const interaction of copy.interactions) {
          interaction.implementation = interaction.implementation?.filter((reference) => reference.split("#")[0] !== file);
          for (const platform of Object.values(interaction.platforms ?? {})) {
            if (platform.implementation) platform.implementation = platform.implementation.filter((reference) => reference.split("#")[0] !== file);
          }
        }
        copy.interactions[0].implementation = ["lib/navigation.ts"];
        for (const platform of Object.values(copy.interactions[0].platforms ?? {})) delete platform.implementation;
      },
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain(`Interactive source is not cataloged: ${file}.`);
    expect(result.output).toContain(`${registry.interactions[0].id} cites no interactive source.`);
  });

  it.concurrent("G2 and G4: a stale exclusion, and an interaction that cites an excluded file", async () => {
    const bench = registry.source_exclusions[0].path;
    const result = await check({
      registry: (copy) => {
        copy.source_exclusions.push({ path: "app/design-system/NoSuchBench.tsx", reason: "Gone." });
        copy.interactions[0].implementation!.push(bench);
      },
    });
    expect(result.status).toBe(1);
    expect(result.output).toContain("source_exclusions path no longer contains a recognized interaction marker: app/design-system/NoSuchBench.tsx.");
    expect(result.output).toContain(`${bench} is excluded and must not be cited by an interaction: ${registry.interactions[0].id}.`);
  });
});
