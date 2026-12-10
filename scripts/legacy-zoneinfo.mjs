#!/usr/bin/env node
// Legacy time zone names for the desktop contract binary on Linux (Ticket 400).
//
// Node reports some zones by their backward-compatible names (Asia/Kolkata as
// Asia/Calcutta). macOS ships those names; Debian and Ubuntu moved them to tzdata-legacy,
// and the Rust binary (jiff, reading the system zoneinfo) then rejects them. When the
// system zoneinfo lacks them, this builds a copy under .local/zoneinfo (ignored by git)
// that adds every link listed in the system's tzdata.zi, and points TZDIR at it. No sudo.
//
//   node scripts/legacy-zoneinfo.mjs -- <command> [args...]   run a command with TZDIR set if needed
//   node scripts/legacy-zoneinfo.mjs --print                  print the TZDIR to use (empty: none needed)
//
// When the system already has the names, the command runs with its environment unchanged.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const SYSTEM_ZONEINFO = "/usr/share/zoneinfo";
export const PROBE_ZONE = "Asia/Calcutta";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_OUT = path.join(REPO_ROOT, ".local", "zoneinfo");

/** The `L target link` lines of a tzdata.zi file, as [target, link] pairs. */
export function parseLinks(text) {
  return text.split("\n").flatMap((line) => {
    const match = /^L\s+(\S+)\s+(\S+)\s*$/.exec(line);
    return match ? [[match[1], match[2]]] : [];
  });
}

/** True when a zone name resolves to a file inside the directory, without leaving it. */
function hasZone(dir, name) {
  const file = path.resolve(dir, name);
  return file.startsWith(path.resolve(dir) + path.sep) && fs.existsSync(file) && fs.statSync(file).isFile();
}

/** Copies the zone files of a tree, following file links. Linked directories are skipped (Debian's `posix -> .` would loop). */
function copyZoneFiles(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) copyZoneFiles(source, target);
    else if (entry.isFile() || (entry.isSymbolicLink() && fs.existsSync(source) && fs.statSync(source).isFile())) fs.copyFileSync(source, target);
  }
}

/**
 * The TZDIR the contract binary needs, building the copy when required. Returns null when
 * the zoneinfo the process would use (TZDIR, else the system's) already has the legacy names.
 */
export function prepareLegacyZoneinfo({ env = process.env, systemDir = SYSTEM_ZONEINFO, outDir = DEFAULT_OUT } = {}) {
  const current = env.TZDIR || systemDir;
  if (hasZone(current, PROBE_ZONE)) return null;
  const source = fs.existsSync(path.join(current, "tzdata.zi")) ? current : systemDir;
  const zi = path.join(source, "tzdata.zi");
  if (!fs.existsSync(zi)) {
    throw new Error(`${source} has neither ${PROBE_ZONE} nor tzdata.zi. Install tzdata (or tzdata-legacy), or set TZDIR to a zoneinfo directory that has ${PROBE_ZONE}.`);
  }
  const text = fs.readFileSync(zi, "utf8");
  const stamp = `${path.resolve(source)}\n${text.split("\n", 1)[0]}\n${fs.statSync(zi).mtimeMs}\n`;
  const stampFile = path.join(outDir, ".cadence-source");
  if (fs.existsSync(stampFile) && fs.readFileSync(stampFile, "utf8") === stamp && hasZone(outDir, PROBE_ZONE)) return outDir;

  // Build beside the target, then swap it in, so a reader never sees half a tree.
  const building = `${outDir}.building-${process.pid}`;
  fs.rmSync(building, { recursive: true, force: true });
  copyZoneFiles(source, building);
  // A link may name another link, so repeat until a pass adds nothing.
  for (let added = true; added;) {
    added = false;
    for (const [target, link] of parseLinks(text)) {
      if (hasZone(building, link) || !hasZone(building, target)) continue;
      const file = path.resolve(building, link);
      if (!file.startsWith(path.resolve(building) + path.sep)) continue;
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.copyFileSync(path.resolve(building, target), file);
      added = true;
    }
  }
  if (!hasZone(building, PROBE_ZONE)) {
    fs.rmSync(building, { recursive: true, force: true });
    throw new Error(`${zi} does not link ${PROBE_ZONE}. Install tzdata-legacy, or set TZDIR to a zoneinfo directory that has it.`);
  }
  fs.writeFileSync(path.join(building, ".cadence-source"), stamp);
  const old = `${outDir}.old-${process.pid}`;
  if (fs.existsSync(outDir)) fs.renameSync(outDir, old);
  fs.renameSync(building, outDir);
  fs.rmSync(old, { recursive: true, force: true });
  return outDir;
}

/** The environment with TZDIR pointing at legacy names when the host lacks them. */
export function withLegacyZoneinfo(env = process.env, options = {}) {
  const dir = prepareLegacyZoneinfo({ env, ...options });
  return dir ? { ...env, TZDIR: dir } : { ...env };
}

function main(argv) {
  if (argv[0] === "--print") {
    console.log(prepareLegacyZoneinfo() ?? "");
    return 0;
  }
  if (argv[0] !== "--" || argv.length < 2) {
    console.error("Usage: node scripts/legacy-zoneinfo.mjs -- <command> [args...]  |  --print");
    return 2;
  }
  const result = spawnSync(argv[1], argv.slice(2), { stdio: "inherit", env: withLegacyZoneinfo() });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    process.exit(main(process.argv.slice(2)));
  } catch (error) {
    console.error(`legacy-zoneinfo: ${error instanceof Error ? error.message : error}`);
    process.exit(2);
  }
}
