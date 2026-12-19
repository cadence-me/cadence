#!/usr/bin/env node
// Runs the multi-device sync chaos simulator (tests/sync-chaos.sim.test.ts, Ticket 395)
// over many seeds in parallel shards, then groups the failures by signature.
//
//   npm run sync:chaos                               seeds 0-499, 6 shards
//   npm run sync:chaos -- --seeds 0-47 --shards 4    a smaller campaign
//   npm run sync:chaos -- --mode both                play delta and full, compare end states
//   npm run sync:chaos -- --disable restore,timezone leave operation families out
//   npm run sync:chaos -- --report <dir>             group an earlier campaign again
//
// The out directory also gets commit.txt: replay a seed's trace at that commit.
//
// The environment must already name the isolated loopback Supabase stack and the
// contract binary (CADENCE_SYNC_CHAOS=1, CADENCE_LOCAL_SUPABASE_*,
// CADENCE_SQLITE_CONTRACT_BINARY); see docs/OPERATIONS.md, "Multi-device sync chaos
// simulator". On Linux without tzdata-legacy, TZDIR is pointed at a zoneinfo copy with the
// legacy zone names (scripts/legacy-zoneinfo.mjs). Results go to --out (default .local/sync-chaos/<seeds>): summary.jsonl,
// one trace per failing seed, and one log per shard.

import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { withLegacyZoneinfo } from "./legacy-zoneinfo.mjs";

/** What the simulator reads to reach the stack (tests/helpers/sync-chaos/hosted.ts). */
export const STACK_NAMES = Object.freeze(["CADENCE_LOCAL_SUPABASE_URL", "CADENCE_LOCAL_SUPABASE_SERVICE_KEY", "CADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY", "CADENCE_LOCAL_SUPABASE_JWT_SECRET"]);
const SEED_SPEC = /^\d+(-\d+)?(,\d+(-\d+)?)*$/;

const MODES = new Set(["delta", "full", "both"]);

export function parseArgs(argv) {
  const options = { seeds: "0-499", seedsGiven: false, shards: 6, out: null, disable: "", mode: "delta", report: null };
  for (let index = 0; index < argv.length; index += 1) {
    const [name, value] = [argv[index], argv[index + 1]];
    if (!["--seeds", "--shards", "--out", "--disable", "--mode", "--report"].includes(name)) throw new Error(`Unknown option ${name}.`);
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} needs a value.`);
    if (name === "--seeds") Object.assign(options, { seeds: value, seedsGiven: true });
    else if (name === "--shards") options.shards = Number(value);
    else if (name === "--out") options.out = value;
    else if (name === "--disable") options.disable = value;
    else if (name === "--mode") options.mode = value;
    else options.report = value;
    index += 1;
  }
  if (!Number.isInteger(options.shards) || options.shards < 1) throw new Error("--shards must be a positive integer.");
  if (!MODES.has(options.mode)) throw new Error("--mode must be delta, full or both.");
  seedList(options.seeds);
  options.out ??= options.report ?? path.join(".local", "sync-chaos", options.seeds.replaceAll(",", "_"));
  return options;
}

/** The seed numbers a --seeds value names: ranges and single seeds, comma separated. */
export function seedList(spec) {
  if (!SEED_SPEC.test(spec)) throw new Error("--seeds takes ranges and seeds such as 0-499 or 3,9,40-47.");
  return spec.split(",").flatMap((part) => {
    const [low, high = low] = part.split("-").map(Number);
    if (high < low) throw new Error(`--seeds range ${part} runs backwards.`);
    return Array.from({ length: high - low + 1 }, (_, index) => low + index);
  });
}

/** Seeds a campaign was asked for but wrote no summary row for: a shard crashed or was killed. */
export function missingSeeds(spec, rows) {
  const written = new Set(rows.map((row) => row.seed));
  return [...new Set(seedList(spec))].filter((seed) => !written.has(`chaos-${seed}`));
}

/** Groups the violations and anomalies of summary.jsonl rows into printable lines. */
export function summarize(rows) {
  const lines = [];
  const failing = rows.filter((row) => row.violations.length);
  lines.push(`scenarios ${rows.length}, converged ${rows.length - failing.length}, failing ${failing.length}`);
  const group = (entries) => {
    const map = new Map();
    for (const [key, seed, count] of entries) {
      const entry = map.get(key) ?? { seeds: new Set(), count: 0 };
      entry.seeds.add(seed);
      entry.count += count;
      map.set(key, entry);
    }
    return [...map].sort((left, right) => right[1].seeds.size - left[1].seeds.size);
  };
  const seedOf = (row) => row.seed.replace(/^chaos-/, "");
  const violations = group(rows.flatMap((row) => row.violations.map((violation) => [`${violation.invariant}: ${violation.signature}`, seedOf(row), 1])));
  const show = (title, groups) => {
    lines.push("", `== ${title}`);
    for (const [key, entry] of groups) {
      lines.push(`${String(entry.seeds.size).padStart(4)} seeds  ${key.slice(0, 240)}  [${[...entry.seeds].slice(0, 8).join(",")}]`);
    }
  };
  show("violations", violations.filter(([key]) => !key.startsWith("divergence")));
  const divergence = violations.filter(([key]) => key.startsWith("divergence"));
  lines.push("", `== divergence: ${new Set(divergence.flatMap(([, entry]) => [...entry.seeds])).size} seeds, ${divergence.length} signatures`);
  const roundTotals = new Map();
  for (const row of rows) {
    for (const [key, count] of Object.entries(row.rounds ?? {})) roundTotals.set(key, (roundTotals.get(key) ?? 0) + count);
  }
  if (roundTotals.size) {
    lines.push("", "== rounds");
    for (const [key, count] of [...roundTotals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))) {
      lines.push(`${String(count).padStart(6)}  ${key}`);
    }
  }
  show("anomalies (expected or injected failures, not violations)", group(rows.flatMap((row) => Object.entries(row.anomalies).map(([key, count]) => [key, seedOf(row), count]))));
  return lines;
}

function readRows(out) {
  const file = path.join(out, "summary.jsonl");
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

async function main(argv) {
  const options = parseArgs(argv);
  if (!options.report) {
    if (process.env.CADENCE_SYNC_CHAOS !== "1") {
      throw new Error("Set CADENCE_SYNC_CHAOS=1 and the CADENCE_LOCAL_SUPABASE_* names for the isolated stack first.");
    }
    const missingNames = STACK_NAMES.filter((name) => !process.env[name]);
    if (missingNames.length) throw new Error(`Export ${missingNames.join(", ")} for the isolated stack first, and build the contract binary (npm run desktop:cargo -- build --features contract-harness --bin local-store-contract); see docs/OPERATIONS.md, "Multi-device sync chaos simulator".`);
    const shardEnv = withLegacyZoneinfo(process.env);
    fs.mkdirSync(options.out, { recursive: true });
    for (const name of fs.readdirSync(options.out)) {
      if (name === "summary.jsonl" || /^chaos-\d+\.json$/.test(name) || /^shard-\d+\.log$/.test(name)) fs.rmSync(path.join(options.out, name));
    }
    // A trace replays only against the simulator that wrote it: keep the commit beside the traces.
    const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
    const dirty = execFileSync("git", ["status", "--porcelain", "--", "tests", "packages", "apps", "lib", "supabase"], { encoding: "utf8" }).trim();
    fs.writeFileSync(path.join(options.out, "commit.txt"), `${head}${dirty ? " (with uncommitted changes)" : ""}\n`);
    const vitest = path.join("node_modules", "vitest", "vitest.mjs");
    const started = Date.now();
    await Promise.all(Array.from({ length: options.shards }, (_, shard) => new Promise((resolve) => {
      const log = fs.openSync(path.join(options.out, `shard-${shard}.log`), "w");
      const child = spawn(process.execPath, [vitest, "run", "tests/sync-chaos.sim.test.ts"], {
        env: {
          ...shardEnv,
          VITE_CONFIG_NATIVE_IGNORE_WARNING: "true",
          CADENCE_SYNC_CHAOS_SEEDS: options.seeds,
          CADENCE_SYNC_CHAOS_SHARD: `${shard}/${options.shards}`,
          CADENCE_SYNC_CHAOS_OUT: options.out,
          CADENCE_SYNC_CHAOS_DISABLE: options.disable,
          CADENCE_SYNC_CHAOS_MODE: options.mode,
        },
        stdio: ["ignore", log, log],
      });
      // A failing seed makes vitest exit 1; only a signal or a spawn error means the shard died.
      child.on("error", (error) => { console.error(`shard ${shard} did not start: ${error.message}`); resolve(); });
      child.on("exit", (code, signal) => {
        if (signal) console.error(`shard ${shard} was stopped by ${signal}; see shard-${shard}.log`);
        resolve();
      });
    })));
    console.log(`ran in ${Math.round((Date.now() - started) / 1000)} s; results in ${options.out}`);
  }
  const rows = readRows(options.out);
  for (const line of summarize(rows)) console.log(line);
  // A report of an earlier campaign checks for missing seeds only when told which it ran.
  const missing = options.report && !options.seedsGiven ? [] : missingSeeds(options.seeds, rows);
  if (missing.length) console.log("", `== ${missing.length} seeds wrote no result (a shard crashed or was stopped): ${missing.slice(0, 20).join(",")}`);
  return rows.length > 0 && !missing.length && rows.every((row) => row.violations.length === 0) ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  });
}
