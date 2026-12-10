// This worktree's `next dev`, started only with the proven local environment, for tools
// that look at the running app (`npm run local:see`).
//
//   import { ensureApp, stopApp } from "./app.mjs";
//   const app = await ensureApp({ repoDir, stack, keep: false });   // { origin, port, pid, reused, ... }
//   ...browse app.origin (always http://localhost:<port>)...
//   await app.release();                                              // stops it unless kept
//   await stopApp({ repoDir });                                       // what `local:see -- --stop` runs
//
// The server binds 127.0.0.1 on a free port in 3100-3199 and is browsed as
// http://localhost:<port>: the app's test login and its Origin checks for non-GET API
// calls only accept localhost. Its environment is a short allowlist of the caller's
// (PATH, HOME, TERM, TMPDIR, LANG, LC_ALL, NODE_* but NODE_ENV and NODE_OPTIONS) plus
// createLocalAppEnv, which blanks every key a dotenv file or .env.example names and proves
// it through @next/env. Nothing here reads a value from a dotenv file.
//
// Dotenv files. A running `next dev` re-reads .env* files when they change, and a key
// that did not exist at start (so it was not blanked) reaches the server. A key that
// existed keeps its blank. So the set of key names is recorded at start and compared at
// ready, on every reuse and when a run leaves a kept server: when it changed, the server
// is stopped (and restarted for the run that needs it). Between such an edit and the next
// local:see run, a kept server can hold the new key; stop it first (local:see -- --stop).
//
// Rewritten files. `next dev` rewrites tracked files at startup (next-env.d.ts; AGENTS.md
// when its managed block is out of date). Their content is saved before the server
// starts, and what next dev wrote is recorded when it is ready. A file is put back only
// while its content is exactly what next dev wrote; any other change (an edit, a branch
// switch, a commit) is left alone. A file that was clean at start goes back to the
// current HEAD version. This runs once the server is ready and when it stops, and when a
// run ends (only exact matches), so `git status` stays clean.
//
// Process identity. A server this module started is recorded in
// .local/cadence-local/pids/app.json with its pid, process start time (`ps -o lstart=`)
// and command line. It is reused or signalled only while all three still match and its
// working directory is this worktree; otherwise the record is dropped and nothing is
// signalled. Its log is .local/cadence-local/logs/next-dev.log.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync, copyFileSync, existsSync, openSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { createLocalAppEnv, readDotenvKeyNames } from "./env.mjs";
import {
  acquireLock, ensurePrivateDir, isPidAlive, LocalError, readJsonIfExists, statePaths, writePrivateFile,
} from "./state.mjs";

export const APP_PORT_RANGE = Object.freeze({ first: 3100, last: 3199 });
export const APP_HOST = "127.0.0.1";
/** Tracked files `next dev` may rewrite. next-env.d.ts is generated; AGENTS.md has a Next-managed block. */
export const REWRITTEN_FILES = Object.freeze(["next-env.d.ts", "AGENTS.md"]);
/** The only names a dev server inherits from the caller, besides NODE_* (see minimalBaseEnv). */
export const BASE_ENV_NAMES = Object.freeze(["PATH", "HOME", "TERM", "TMPDIR", "LANG", "LC_ALL"]);
/** NODE_* names never passed: NODE_ENV is the builder's; NODE_OPTIONS can preload code (-r dotenv/config). */
export const BLOCKED_NODE_NAMES = Object.freeze(["NODE_ENV", "NODE_OPTIONS"]);
const NEXT_BLOCKS = [
  ["<!-- BEGIN:nextjs-agent-rules -->", "<!-- END:nextjs-agent-rules -->"],
  ["<!-- BEGIN:nextjs-agent-feedback -->", "<!-- END:nextjs-agent-feedback -->"],
  ["<!-- NEXT-AGENTS-MD-START -->", "<!-- NEXT-AGENTS-MD-END -->"],
];
const NEXT_BIN = join("node_modules", "next", "dist", "bin", "next");
const READY_TIMEOUT_MS = 120_000;
const STOP_GRACE_MS = 10_000;
const START_ATTEMPTS = 2;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
/** The server being started right now, so a signal handler can stop it (see abortStartingApp). */
let starting = null;

// ---------------------------------------------------------------- pure helpers

/** The caller's environment reduced to the allowlist. Pure. */
export function minimalBaseEnv(processEnv) {
  const base = {};
  for (const [name, value] of Object.entries(processEnv)) {
    if (value === undefined) continue;
    if (BASE_ENV_NAMES.includes(name) || (name.startsWith("NODE_") && !BLOCKED_NODE_NAMES.includes(name))) base[name] = value;
  }
  return base;
}

/** Where the app's files live, from statePaths(). Pure. */
export function appPaths(paths) {
  return {
    stateFile: join(paths.worktree.pidsDir, "app.json"),
    lockFile: join(paths.worktree.pidsDir, "app.lock"),
    logFile: join(paths.worktree.logsDir, "next-dev.log"),
    snapshotDir: join(paths.worktree.dir, "app-snapshot"),
    nextLockFile: join(paths.repoDir, ".next", "dev", "lock"),
  };
}

/** The fix line for a full port range. Works on macOS and Linux (no `ss`). Pure. */
export function busyPortsFix({ first = APP_PORT_RANGE.first, last = APP_PORT_RANGE.last } = {}) {
  return `lsof -nP -iTCP:${first}-${last} -sTCP:LISTEN   # shows what holds them; stop this worktree's own server with: npm run local:see -- --stop`;
}

/**
 * The first port in the range for which `probe(port)` resolves true. `start` rotates the
 * search so parallel worktrees spread out. Throws exit 2 when the whole range is busy.
 */
export async function pickPort({ probe, first = APP_PORT_RANGE.first, last = APP_PORT_RANGE.last, start = first, exclude = [] }) {
  const size = last - first + 1;
  const offset = Math.min(Math.max(start, first), last) - first;
  for (let step = 0; step < size; step += 1) {
    const port = first + ((offset + step) % size);
    if (exclude.includes(port)) continue;
    if (await probe(port)) return port;
  }
  throw new LocalError(`No free port in ${first}-${last} on 127.0.0.1 and ::1.`, { fix: busyPortsFix({ first, last }), exitCode: 2 });
}

/** A stable start port per worktree, so two worktrees rarely probe the same ports first. Pure. */
export function preferredPort(repoDir, { first = APP_PORT_RANGE.first, last = APP_PORT_RANGE.last } = {}) {
  const hash = createHash("sha256").update(String(repoDir)).digest();
  return first + (hash.readUInt16BE(0) % (last - first + 1));
}

/** True when nothing listens on `port` at 127.0.0.1 or ::1 (the browser may use either for localhost). */
export async function probePortFree(port) {
  const tryListen = (host) => new Promise((done) => {
    const server = createServer();
    server.once("error", (error) => done(error.code === "EADDRNOTAVAIL" || error.code === "EAFNOSUPPORT"));
    server.listen({ port, host, exclusive: true }, () => server.close(() => done(true)));
  });
  return (await tryListen("127.0.0.1")) && (await tryListen("::1"));
}

/** The JSON Next 16 writes into .next/dev/lock: { pid, port, appUrl }. Pure. */
export function parseNextDevLock(text) {
  try {
    const info = JSON.parse(text);
    return Number.isInteger(info?.pid) ? { pid: info.pid, port: info.port ?? null, appUrl: info.appUrl ?? null } : null;
  } catch { return null; }
}

/** The pid and URL from Next's "Another next dev server is already running" message. Pure. */
export function parseAnotherServer(logText) {
  const text = String(logText);
  if (!/Another .*next dev.* (?:server|process) is already running/.test(text)) return null;
  const pid = /PID:\s+(\d+)/.exec(text);
  const url = /Local:\s+(\S+)/.exec(text);
  return { pid: pid ? Number(pid[1]) : null, url: url ? url[1] : null };
}

/** A hash of the environment, so a kept server is reused only while it would get the same one. Pure. */
export function envFingerprint(env) {
  const entries = Object.keys(env).sort().map((name) => [name, env[name]]);
  return createHash("sha256").update(JSON.stringify(entries)).digest("hex");
}

/**
 * A hash of which dotenv files exist and which key names they and .env.example declare.
 * Names only: a key that existed at start is blanked and Next never overrides it, so a
 * changed value does not matter; a new name does. Pure.
 */
export function dotenvSignature({ dotenvLocalKeyNames = [], dotenvExampleKeyNames = [], files = [] }) {
  const names = [...new Set([...dotenvLocalKeyNames, ...dotenvExampleKeyNames])].sort();
  return sha256(JSON.stringify({ files: [...files].sort(), names }));
}

/** `text` without the blocks Next manages in AGENTS.md. Pure. */
export function stripNextManagedBlocks(text) {
  let result = String(text).replace(/\r\n/g, "\n");
  for (const [start, end] of NEXT_BLOCKS) {
    for (;;) {
      const from = result.indexOf(start);
      const to = from === -1 ? -1 : result.indexOf(end, from);
      if (from === -1 || to === -1) break;
      result = result.slice(0, from) + result.slice(to + end.length);
    }
  }
  return result.replace(/\n{3,}/g, "\n\n").trim();
}

/** Whether a change from `saved` to `current` has the shape of what `next dev` writes. Pure. */
export function looksLikeNextDevRewrite(file, { saved, current }) {
  if (saved === null || current === null || saved === current) return false;
  if (file === "next-env.d.ts") return /^\/\/\/ <reference types="next" \/>/.test(current); // generated ("should not be edited")
  if (file === "AGENTS.md") return stripNextManagedBlocks(current) === stripNextManagedBlocks(saved);
  return false;
}

/**
 * What to do with one rewritten file. Pure.
 *   saved        content before the server started (null: there was no file)
 *   current      content now (null: no file)
 *   head         content in git HEAD now (null: not in HEAD; undefined: unknown)
 *   cleanAtStart saved equalled HEAD when the server started
 *   written      hashes of what next dev wrote (recorded when it became ready)
 *   startup      the server is still starting, so nothing is recorded yet: accept a change
 *                that has the shape of next dev's (see looksLikeNextDevRewrite)
 * Returns { action, content?, reason }:
 *  - "unchanged": the file already is what it should be.
 *  - "restore":   its content is what next dev wrote; write `content` (null: remove it).
 *  - "keep":      anything else (an edit, a branch switch, a commit): leave it.
 */
export function restorePlan(file, { saved, current, head = undefined, cleanAtStart = false, written = [], startup = false }) {
  if (current === saved) return { action: "unchanged", reason: "as it was before the server started" };
  const target = cleanAtStart && head !== undefined ? head : saved;
  if (current === target) return { action: "unchanged", reason: "as it should be" };
  if (current === null) return { action: "keep", reason: "removed by someone else; next dev does not remove it" };
  if (head !== undefined && head !== null && current === head) return { action: "keep", reason: "it is the committed version" };
  if (written.includes(sha256(current))) return { action: "restore", content: target, reason: "it is exactly what next dev wrote" };
  if (startup && looksLikeNextDevRewrite(file, { saved, current })) return { action: "restore", content: target, reason: "next dev rewrote it while starting" };
  return { action: "keep", reason: "it was changed by someone else (an edit, a branch switch or a commit)" };
}

/** True when a process command line is a `next dev` server (any). Pure. */
export function isNextDevCommand(commandLine) {
  return /\bnext(?:\.js)?\b|next\/dist\/bin\/next/.test(commandLine ?? "") && /\bdev\b|next-server|next-router-worker/.test(commandLine ?? "");
}

/**
 * Whether `observed` ({ startTime, command, cwd } from processInfo) is still the server
 * recorded in `recorded` ({ pid, startTime, repoDir }), started by this module in this
 * worktree. A reused pid has another start time; another worktree's next dev has another
 * command path and working directory. Pure. Returns { ok, reason }.
 */
export function sameServer(recorded, observed) {
  if (!observed) return { ok: false, reason: `pid ${recorded?.pid} is gone` };
  if (!recorded?.startTime) return { ok: false, reason: "the record has no process start time (written by an older version)" };
  if (observed.startTime !== recorded.startTime) {
    return { ok: false, reason: `pid ${recorded.pid} is now another process (started ${observed.startTime}, recorded ${recorded.startTime})` };
  }
  const bin = join(recorded.repoDir, NEXT_BIN);
  if (!observed.command || !observed.command.includes(bin) || !/\sdev(\s|$)/.test(observed.command)) {
    return { ok: false, reason: `pid ${recorded.pid} is not this worktree's next dev (${String(observed.command ?? "no command").slice(0, 120)})` };
  }
  if (observed.cwd && recorded.repoDir && observed.cwd !== recorded.repoDir && observed.cwd !== recorded.realRepoDir) {
    return { ok: false, reason: `pid ${recorded.pid} runs in ${observed.cwd}, not this worktree` };
  }
  return { ok: true, reason: "same pid, start time, command and working directory" };
}

// ---------------------------------------------------------------- process helpers

function psField(pid, field) {
  const result = spawnSync("ps", ["-o", `${field}=`, "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC", COLUMNS: "4096" } });
  const text = result.status === 0 ? result.stdout.trim() : "";
  return text === "" ? null : text;
}

function processCwd(pid) {
  if (process.platform === "linux") {
    try { return readlinkSync(`/proc/${pid}/cwd`); } catch { return null; }
  }
  // macOS: lsof prints "p<pid>\nfcwd\nn<path>". -w silences warnings about other mounts.
  const result = spawnSync("lsof", ["-a", "-w", "-p", String(pid), "-d", "cwd", "-Fn"], { encoding: "utf8" });
  const line = (result.stdout ?? "").split("\n").find((entry) => entry.startsWith("n"));
  return line ? line.slice(1) : null;
}

/** { startTime, command, cwd } of a live process via portable `ps` (cwd: /proc or lsof; null when unknown), or null. */
export function processInfo(pid) {
  if (!isPidAlive(pid)) return null;
  const startTime = psField(pid, "lstart");
  if (!startTime) return null;
  return { startTime, command: psField(pid, "command"), cwd: processCwd(pid) };
}

function processGroup(pid) {
  const group = Number(psField(pid, "pgid"));
  return Number.isInteger(group) && group > 0 ? group : null;
}

/** Stop every process left in a group whose leader is gone (Next's workers after a crash). */
async function killGroup(group, member) {
  try { process.kill(-group, "SIGTERM"); } catch { return; }
  if (await waitGone(member, STOP_GRACE_MS)) return;
  try { process.kill(-group, "SIGKILL"); } catch { /* gone */ }
  await waitGone(member, 3_000);
}

/** Signal a process this module started (a group leader: spawned detached) and its group. */
function signalGroup(pid, signal) {
  try { process.kill(-pid, signal); return true; } catch { /* not a group leader or gone */ }
  try { process.kill(pid, signal); return true; } catch { return false; }
}

async function waitGone(pid, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true;
    await sleep(100);
  }
  return !isPidAlive(pid);
}

/** SIGTERM a verified server's process group, then SIGKILL after a grace period. */
async function killServer(pid) {
  if (!isPidAlive(pid)) return "gone";
  signalGroup(pid, "SIGTERM");
  if (await waitGone(pid, STOP_GRACE_MS)) return "stopped";
  signalGroup(pid, "SIGKILL");
  await waitGone(pid, 3_000);
  return "killed";
}

async function answers(origin, ms = 2_000) {
  try {
    const response = await fetch(`${origin}/login`, { redirect: "manual", signal: AbortSignal.timeout(ms) });
    await response.arrayBuffer();
    return response.status > 0 && response.status < 500;
  } catch { return false; }
}

async function canConnect(port) {
  try {
    const response = await fetch(`http://${APP_HOST}:${port}/__cadence_local_probe`, { method: "HEAD", signal: AbortSignal.timeout(1_500) });
    await response.arrayBuffer();
    return true;
  } catch { return false; }
}

function realOrSelf(dir) {
  try { return realpathSync(dir); } catch { return dir; }
}

// ---------------------------------------------------------------- rewritten files

function readOrNull(file) {
  try { return readFileSync(file, "utf8"); } catch { return null; }
}

/** Content of `file` in git HEAD: a string, null when HEAD lacks it, undefined when git cannot say. */
export function gitHeadContent(repoDir, file) {
  const result = spawnSync("git", ["-C", repoDir, "show", `HEAD:./${file}`], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (result.status === 0) return result.stdout;
  if (/does not exist in|exists on disk, but not in/.test(result.stderr ?? "")) return null;
  return undefined;
}

function readManifest(snapshotDir) {
  return readJsonIfExists(join(snapshotDir, "manifest.json"));
}

function writeManifest(snapshotDir, manifest) {
  writeFileSync(join(snapshotDir, "manifest.json"), `${JSON.stringify(manifest)}\n`, { mode: 0o600 });
}

function snapshotRewritten(repoDir, snapshotDir, { head = gitHeadContent } = {}) {
  rmSync(snapshotDir, { recursive: true, force: true });
  ensurePrivateDir(snapshotDir);
  const saved = {};
  const clean = {};
  for (const file of REWRITTEN_FILES) {
    const source = join(repoDir, file);
    const content = readOrNull(source);
    saved[file] = content !== null;
    if (saved[file]) copyFileSync(source, join(snapshotDir, file));
    const committed = head(repoDir, file);
    clean[file] = committed !== undefined && committed === content;
  }
  writeManifest(snapshotDir, { saved, clean, written: {}, at: new Date().toISOString() });
}

/**
 * Put back what `next dev` wrote (see restorePlan). With `startup`, a change shaped like
 * next dev's is accepted and recorded as written. Returns [{ file, action, reason }] for
 * files that were not unchanged.
 */
export function restoreRewritten(repoDir, snapshotDir, { removeSnapshot = false, startup = false, head = gitHeadContent } = {}) {
  const manifest = readManifest(snapshotDir);
  if (!manifest) return [];
  manifest.written ??= {};
  const results = [];
  for (const file of REWRITTEN_FILES) {
    const saved = manifest.saved?.[file] ? readOrNull(join(snapshotDir, file)) : null;
    const target = join(repoDir, file);
    const current = readOrNull(target);
    const cleanAtStart = manifest.clean?.[file] === true;
    const plan = restorePlan(file, {
      saved, current, cleanAtStart, startup, written: manifest.written[file] ?? [],
      head: current === saved ? undefined : head(repoDir, file), // git only when something changed
    });
    if (plan.action === "restore") {
      if (startup) manifest.written[file] = [...new Set([...(manifest.written[file] ?? []), sha256(current)])];
      if (plan.content === null) rmSync(target, { force: true });
      else writeFileSync(target, plan.content);
    }
    if (plan.action !== "unchanged") results.push({ file, action: plan.action, reason: plan.reason });
  }
  if (removeSnapshot) rmSync(snapshotDir, { recursive: true, force: true });
  else writeManifest(snapshotDir, manifest);
  return results;
}

function logRestored(results, log) {
  for (const entry of results) {
    log(entry.action === "restore" ? `restored ${entry.file} (${entry.reason})` : `left ${entry.file} alone: ${entry.reason}`);
  }
}

// ---------------------------------------------------------------- the server

function readState(stateFile) {
  const state = readJsonIfExists(stateFile);
  return state && Number.isInteger(state.pid) && Number.isInteger(state.port) ? state : null;
}

/** The recorded server and whether it is still that server ({ state, check } or null). */
function recordedServer(files) {
  const state = readState(files.stateFile);
  if (!state) return null;
  return { state, check: sameServer(state, processInfo(state.pid)) };
}

/** The server this module recorded for the worktree, if it is still that server. */
export function liveRecordedServer(files) {
  const recorded = recordedServer(files);
  return recorded?.check.ok ? recorded.state : null;
}

function logTail(logFile, lines = 20) {
  const text = readOrNull(logFile) ?? "";
  return text.split("\n").filter((line) => line.trim() !== "").slice(-lines);
}

function logSize(logFile) {
  try { return statSync(logFile).size; } catch { return 0; }
}

/** Server log text written after byte `offset`. */
export function readLogSince(logFile, offset) {
  const text = readOrNull(logFile);
  return text === null ? "" : Buffer.from(text).subarray(offset).toString("utf8");
}

/**
 * The pid in .next/dev/lock when it is a live next dev worker in this worktree whose
 * process group is the recorded server's (the leader died and left it).
 */
function orphanedWorker(files, state) {
  const holder = parseNextDevLock(readOrNull(files.nextLockFile) ?? "");
  if (!holder) return null;
  const info = processInfo(holder.pid);
  if (!info || !isNextDevCommand(info.command)) return null;
  if (info.cwd && info.cwd !== state.repoDir && info.cwd !== state.realRepoDir) return null;
  return processGroup(holder.pid) === state.pid && !isPidAlive(state.pid) ? holder.pid : null;
}

function anotherServerError(info, files) {
  const who = info.pid ? `pid ${info.pid}${info.url ? ` at ${info.url}` : ""}` : "an unknown process";
  const command = info.pid ? processInfo(info.pid)?.command : null;
  return new LocalError(`Another next dev server is already running in this worktree: ${who}${command ? ` (${command.slice(0, 160)})` : ""}. Next allows one per worktree.`, {
    fix: info.pid ? `kill ${info.pid}   # it was not started by local:see (its own servers are reused or stopped with: npm run local:see -- --stop)` : `rm ${files.nextLockFile}   # only if no next dev is running here`,
    exitCode: 2,
  });
}

/**
 * Stop this worktree's recorded server (only if it is still that process), restore the
 * rewritten files and remove the record. Safe to call when nothing runs. `startup` is for
 * the run that started the server (see restorePlan).
 */
export async function stopApp({ repoDir, paths = statePaths({ repoDir }), log = () => {}, startup = false } = {}) {
  const files = appPaths(paths);
  const recorded = recordedServer(files);
  let stopped = null;
  if (recorded?.check.ok) {
    const { state } = recorded;
    stopped = { pid: state.pid, port: state.port, how: await killServer(state.pid) };
    log(`stopped next dev pid ${state.pid} on port ${state.port} (${stopped.how})`);
  } else if (recorded) {
    const { state, check } = recorded;
    const orphan = orphanedWorker(files, state);
    if (orphan) {
      await killGroup(state.pid, orphan);
      stopped = { pid: orphan, port: state.port, how: "stopped orphaned worker" };
      log(`stopped the orphaned next dev worker pid ${orphan} left by pid ${state.pid}`);
    } else if (isPidAlive(state.pid)) {
      log(`dropped the record of next dev pid ${state.pid} without signalling it: ${check.reason}`);
    }
  }
  rmSync(files.stateFile, { force: true });
  const restored = restoreRewritten(repoDir, files.snapshotDir, { removeSnapshot: true, startup });
  logRestored(restored, log);
  return { stopped, restored };
}

function currentDotenvSignature(repoDir) {
  return dotenvSignature(readDotenvKeyNames(repoDir));
}

/**
 * A running `next dev` for this worktree on the local stack. Reuses the recorded server
 * when it is still that process, its environment matches and the dotenv key names did not
 * change; otherwise starts one. Returns
 *   { origin, port, pid, reused, kept, startedSeconds, logFile, env, logOffset(), restoreFiles(), release(), releaseNow() }
 * `release()` stops a server this call started unless `keep` is set; a server reused from
 * an earlier `--keep` run stays up, unless the dotenv key names changed meanwhile.
 */
export async function ensureApp({
  repoDir, stack, keep = false, processEnv = process.env, paths = statePaths({ repoDir }), log = () => {},
  lockWaitMs = 180_000, probe = probePortFree,
}) {
  const files = appPaths(paths);
  ensurePrivateDir(paths.worktree.pidsDir);
  ensurePrivateDir(paths.worktree.logsDir);
  if (!existsSync(join(repoDir, NEXT_BIN))) {
    throw new LocalError("next is not installed in this worktree.", { fix: `npm --prefix ${repoDir} ci`, exitCode: 2 });
  }
  const lock = await acquireLock(files.lockFile, {
    command: "local:see", repoDir, waitMs: lockWaitMs,
    onWait: (holder) => log(`waiting for this worktree's other local:see run (pid ${holder.pid}) to finish`),
  });
  const releaseLock = () => lock.release();
  process.once("exit", releaseLock);
  try {
    const recorded = recordedServer(files);
    if (recorded && !recorded.check.ok) {
      // A recorded server that died (crash, reboot, SIGKILL) or whose pid now belongs to
      // another process: stop any worker it left, drop the record, put its files back.
      await stopApp({ repoDir, paths, log });
    }
    if (recorded?.check.ok) {
      const live = recorded.state;
      const signature = currentDotenvSignature(repoDir);
      const { env } = createLocalAppEnv({ repoDir, stack, port: live.port, baseEnv: minimalBaseEnv(processEnv) });
      if (live.dotenv !== signature) {
        log(`the dotenv key names changed since next dev pid ${live.pid} started (a new key may have reached it); restarting it`);
      } else if (live.fingerprint !== envFingerprint(env)) {
        log(`the running next dev (pid ${live.pid}) has another environment; restarting it`);
      } else if (!await answers(live.origin, 5_000)) {
        log(`the running next dev (pid ${live.pid}) does not answer; restarting it`);
      } else {
        log(`reusing next dev pid ${live.pid} on ${live.origin}`);
        return handle({ state: live, env, files, repoDir, reused: true, kept: live.keep === true, startedSeconds: 0, releaseLock });
      }
      await stopApp({ repoDir, paths, log });
    }
    const other = parseNextDevLock(readOrNull(files.nextLockFile) ?? "");
    if (other && isNextDevCommand(processInfo(other.pid)?.command)) {
      throw anotherServerError({ pid: other.pid, url: other.appUrl }, files);
    }
    for (let attempt = 1; ; attempt += 1) {
      const port = await pickPort({ probe, start: preferredPort(repoDir) });
      const signature = currentDotenvSignature(repoDir);
      const { env } = createLocalAppEnv({ repoDir, stack, port, baseEnv: minimalBaseEnv(processEnv) });
      const state = await startServer({ repoDir, env, port, files, keep, log, dotenv: signature });
      logRestored(restoreRewritten(repoDir, files.snapshotDir, { startup: true }), log);
      if (currentDotenvSignature(repoDir) === signature) {
        return handle({ state, env, files, repoDir, reused: false, kept: keep, startedSeconds: state.startedSeconds, releaseLock });
      }
      await stopApp({ repoDir, paths, log });
      if (attempt >= START_ATTEMPTS) {
        throw new LocalError("The dotenv key names kept changing while next dev started, so its environment could not be proven.", {
          fix: "finish editing .env* files, then rerun the same npm run local:see command", exitCode: 2,
        });
      }
      log("the dotenv key names changed while next dev started; starting it again");
    }
  } catch (error) {
    process.removeListener("exit", releaseLock);
    lock.release();
    throw error;
  }
}

async function startServer({ repoDir, env, port, files, keep, log, dotenv }) {
  const origin = `http://localhost:${port}`;
  snapshotRewritten(repoDir, files.snapshotDir);
  const started = Date.now();
  const fd = openSync(files.logFile, "w", 0o600);
  // Its own process group: stopping it stops Next's workers too, and --keep can outlive us.
  const child = spawn(process.execPath, [join(repoDir, NEXT_BIN), "dev", "--hostname", APP_HOST, "--port", String(port)], {
    cwd: repoDir, env, detached: true, stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  child.unref();
  let exited = null;
  child.once("exit", (code, signal) => { exited = { code, signal }; });
  starting = { pid: child.pid, repoDir, files };
  const early = processInfo(child.pid); // recorded at once so a crashed run's server can still be found
  const state = {
    pid: child.pid, port, origin, host: APP_HOST, repoDir, realRepoDir: realOrSelf(repoDir), keep,
    startTime: early?.startTime ?? null, command: early?.command ?? null,
    fingerprint: envFingerprint(env), dotenv, startedAt: new Date(started).toISOString(), logFile: files.logFile,
  };
  writePrivateFile(files.stateFile, `${JSON.stringify(state, null, 1)}\n`);
  log(`starting next dev on ${origin} (pid ${child.pid}, log ${files.logFile})`);
  const abort = async (error) => {
    starting = null;
    await killServer(child.pid);
    rmSync(files.stateFile, { force: true });
    restoreRewritten(repoDir, files.snapshotDir, { removeSnapshot: true, startup: true });
    throw error;
  };
  const deadline = started + READY_TIMEOUT_MS;
  for (;;) {
    if (exited) {
      const text = readOrNull(files.logFile) ?? "";
      const another = parseAnotherServer(text);
      if (another) {
        starting = null;
        rmSync(files.stateFile, { force: true });
        restoreRewritten(repoDir, files.snapshotDir, { removeSnapshot: true, startup: true });
        throw anotherServerError(another, files);
      }
      return abort(new LocalError(`next dev exited before it was ready (code ${exited.code ?? exited.signal}).`, {
        details: logTail(files.logFile), fix: `cat ${files.logFile}`, exitCode: 2,
      }));
    }
    const text = readOrNull(files.logFile) ?? "";
    if (/Ready in/.test(text) && await canConnect(port)) break;
    if (Date.now() > deadline) {
      return abort(new LocalError(`next dev did not become ready within ${READY_TIMEOUT_MS / 1000}s.`, {
        details: logTail(files.logFile), fix: `cat ${files.logFile}`, exitCode: 2,
      }));
    }
    await sleep(150);
  }
  // Read the identity again now: a read right after spawn can come before exec.
  const identity = processInfo(child.pid);
  state.startTime = identity?.startTime ?? null;
  state.command = identity?.command ?? null;
  if (!state.startTime || !sameServer(state, identity).ok) {
    return abort(new LocalError(`Could not confirm next dev pid ${child.pid} by its start time, command and working directory (\`ps -o lstart=,command=\`), so it could not be recorded safely.`, {
      fix: `LC_ALL=C ps -o lstart= -p ${child.pid}   # must print a date; then rerun`, exitCode: 2,
    }));
  }
  writePrivateFile(files.stateFile, `${JSON.stringify(state, null, 1)}\n`);
  starting = null;
  state.startedSeconds = Number(((Date.now() - started) / 1000).toFixed(2));
  return state;
}

/**
 * For a SIGINT/SIGTERM handler: stop a server that is still starting (synchronous, best
 * effort), remove its record and restore the files. The worktree lock is released by the
 * process "exit" handler. Returns true when there was one.
 */
export function abortStartingApp() {
  if (!starting) return false;
  const { pid, repoDir, files } = starting;
  starting = null;
  signalGroup(pid, "SIGTERM");
  rmSync(files.stateFile, { force: true });
  try { restoreRewritten(repoDir, files.snapshotDir, { removeSnapshot: true, startup: true }); } catch { /* best effort */ }
  return true;
}

function handle({ state, env, files, repoDir, reused, kept, startedSeconds, releaseLock }) {
  let released = false;
  return {
    origin: state.origin,
    port: state.port,
    pid: state.pid,
    reused,
    kept,
    startedSeconds,
    logFile: files.logFile,
    env,
    /** Byte offset of the server log now; pair with readLogSince. */
    logOffset: () => logSize(files.logFile),
    /** Put back files whose content is exactly what next dev wrote. */
    restoreFiles: () => restoreRewritten(repoDir, files.snapshotDir),
    /**
     * Stop the server unless it is kept, restore files, release the worktree lock.
     * A kept server is stopped too when the dotenv key names changed since it started.
     * Idempotent. Returns { stopped, reason? }.
     */
    async release({ log = () => {} } = {}) {
      if (released) return { stopped: false };
      released = true;
      try {
        if (kept) {
          let signature = null;
          try { signature = currentDotenvSignature(repoDir); } catch { /* .env.example missing: stop to be safe */ }
          if (signature === state.dotenv) {
            logRestored(restoreRewritten(repoDir, files.snapshotDir), log);
            return { stopped: false };
          }
          log(`the dotenv key names changed while next dev pid ${state.pid} ran; stopping it instead of keeping it`);
          const result = await stopApp({ repoDir, paths: statePaths({ repoDir }), log });
          return { stopped: result.stopped !== null, reason: "dotenv key names changed" };
        }
        const result = await stopApp({ repoDir, paths: statePaths({ repoDir }), log });
        return { stopped: result.stopped !== null, restored: result.restored };
      } finally {
        process.removeListener("exit", releaseLock);
        releaseLock();
      }
    },
    /** Synchronous best effort for a signal handler: kill the group (unless kept), restore files. */
    releaseNow() {
      if (released) return;
      released = true;
      if (!kept) {
        signalGroup(state.pid, "SIGTERM");
        rmSync(files.stateFile, { force: true });
      }
      try { restoreRewritten(repoDir, files.snapshotDir, { removeSnapshot: !kept }); } catch { /* best effort */ }
      releaseLock();
    },
  };
}
