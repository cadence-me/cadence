// Where `npm run local` keeps its files, and the lock that keeps two sessions
// from starting or resetting the shared local stack at once.
//
//   import { statePaths, withLock } from "./state.mjs";
//   const paths = statePaths({ repoDir });
//   await withLock(paths, { command: "reset", repoDir }, async () => { ... });
//
// Two places:
//  - <worktree>/.local/cadence-local/   per worktree: app.env, logs, pids, bundles, output.
//  - ${XDG_STATE_HOME:-~/.local/state}/cadence-local/   per machine: the Supabase workdir
//    copy, the signing key, the Docker proxy socket and the lock. Every worktree of this
//    machine shares one local stack, so they share this folder.
// Files that hold keys are written 0600 inside 0700 folders.
import { spawnSync } from "node:child_process";
import * as nodeFs from "node:fs";
import {
  chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, statSync, writeSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The Supabase project id in supabase/config.toml. The Docker proxy accepts only this one. */
export const PROJECT_ID = "habit-tracking-app";
export const STATE_NAME = "cadence-local";
/** A Unix socket path holds 108 bytes on Linux and 104 on macOS; stay well below both. */
export const MAX_SOCKET_PATH = 100;
export const LOCK_TOKEN_ENV = "CADENCE_LOCAL_LOCK_TOKEN";
export const LOCK_WAIT_ENV = "CADENCE_LOCAL_LOCK_WAIT_SECONDS";
export const DEFAULT_LOCK_WAIT_MS = 300_000;
/** A takeover file older than this whose writer is gone was left by a crash mid-recovery. */
export const TAKEOVER_STALE_MS = 10_000;
/** A lock file that cannot be parsed (a crash between create and write) is treated as stale after this long. */
export const CORRUPT_LOCK_STALE_MS = 10_000;

/** A failure the person can fix. `fix` is the exact command; `exitCode` 1 = check failed, 2 = usage or environment. */
export class LocalError extends Error {
  constructor(message, { fix = null, exitCode = 1, details = [] } = {}) {
    super(message);
    this.name = "LocalError";
    this.fix = fix;
    this.exitCode = exitCode;
    this.details = details;
  }
}

/** The worktree this copy of the tool belongs to (scripts/local/ is two levels below it). */
export function repoRoot() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
}

/**
 * A variable of the host process (PATH, HOME, TERM, XDG_STATE_HOME, DOCKER_HOST, ...).
 * These are operating-system and tool settings, not app configuration, so they are not in
 * .env.example: every name listed there is blanked for app children, and blanking PATH or
 * HOME would break every child. Read them through this function.
 */
export function hostEnv(name, env = process.env) {
  return env[name];
}

export function sharedStateDir(env = process.env, home = homedir()) {
  const configured = hostEnv("XDG_STATE_HOME", env);
  const base = configured && isAbsolute(configured) ? configured : join(home, ".local", "state");
  return join(base, STATE_NAME);
}

export function worktreeStateDir(repoDir) {
  return join(repoDir, ".local", STATE_NAME);
}

/** Every path the tools use. Pure: nothing is created. */
export function statePaths({ repoDir = repoRoot(), env = process.env, home = homedir() } = {}) {
  const shared = sharedStateDir(env, home);
  const worktree = worktreeStateDir(repoDir);
  const workdir = join(shared, "work");
  const paths = {
    repoDir,
    worktree: {
      dir: worktree,
      appEnvFile: join(worktree, "app.env"),
      logsDir: join(worktree, "logs"),
      pidsDir: join(worktree, "pids"),
      bundlesDir: join(worktree, "bundles"),
      outDir: join(worktree, "out"),
      rehearseDir: join(worktree, "rehearse"),
    },
    shared: {
      dir: shared,
      workdir,
      supabaseDir: join(workdir, "supabase"),
      configFile: join(workdir, "supabase", "config.toml"),
      seedFile: join(workdir, "supabase", "seed.sql"),
      migrationsDir: join(workdir, "supabase", "migrations"),
      signingKeysFile: join(workdir, "supabase", "signing_keys.json"),
      proxySocket: join(shared, "docker.sock"),
      proxyPidFile: join(shared, "proxy.pid"),
      proxyLog: join(shared, "proxy.log"),
      lockFile: join(shared, "lock.json"),
      stackFile: join(shared, "stack.json"),
      statusCacheFile: join(shared, "status-cache.json"),
    },
  };
  assertSocketPath(paths.shared.proxySocket);
  return paths;
}

export function assertSocketPath(socketPath) {
  if (Buffer.byteLength(socketPath) >= MAX_SOCKET_PATH) {
    throw new LocalError(
      `The Docker proxy socket path is ${Buffer.byteLength(socketPath)} bytes; a Unix socket path must stay under ${MAX_SOCKET_PATH}.`,
      { fix: "export XDG_STATE_HOME=\"$HOME/.cs\"   # a short folder of your own; never a shared one such as /tmp", exitCode: 2 },
    );
  }
  return socketPath;
}

/**
 * What is wrong with a folder that must be private, or null. Pure.
 *   info    lstat of the folder: { isSymbolicLink, isDirectory, uid, mode }
 *   parent  stat of its parent: { uid, mode }
 *   uid     this process's user id (null where the platform has none)
 */
export function privateDirProblem(info, parent, uid) {
  if (info.isSymbolicLink) return "is a symbolic link";
  if (!info.isDirectory) return "is not a folder";
  if (uid !== null && info.uid !== uid) return `belongs to another user (uid ${info.uid})`;
  // Whoever owns the parent, or can write to it without the sticky bit (as /tmp has), can
  // rename this folder away and put their own in its place.
  if (uid !== null && parent.uid !== uid && parent.uid !== 0) return `is inside a folder another user owns (uid ${parent.uid})`;
  if ((parent.mode & 0o002) !== 0 && (parent.mode & 0o1000) === 0) return "is inside a folder every user can write to";
  return null;
}

/**
 * Create `dir` mode 0700, or check an existing one: it must be a real folder owned by this
 * user in a parent other users cannot rewrite, and it is narrowed to 0700. Exit 2 otherwise.
 */
export function ensurePrivateDir(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  const parent = statSync(dirname(dir));
  const uid = typeof process.getuid === "function" ? process.getuid() : null;
  const problem = privateDirProblem(
    { isSymbolicLink: info.isSymbolicLink(), isDirectory: info.isDirectory(), uid: info.uid, mode: info.mode },
    { uid: parent.uid, mode: parent.mode }, uid,
  );
  if (problem) {
    throw new LocalError(`The private state folder ${dir} ${problem}; keys and the lock cannot be kept there.`, {
      fix: `move it away (mv ${dir} ${dir}.untrusted) and run the command again, or use a folder of your own: export XDG_STATE_HOME="$HOME/.local/state"`,
      exitCode: 2,
    });
  }
  if ((info.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  return dir;
}

/** Atomic 0600 write: a reader never sees half a file, and no key file is ever world-readable. */
export function writePrivateFile(file, text) {
  ensurePrivateDir(dirname(file));
  const temporary = `${file}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  const fd = openSync(temporary, "wx", 0o600);
  try { writeSync(fd, text); } finally { closeSync(fd); }
  chmodSync(temporary, 0o600);
  renameSync(temporary, file);
  return file;
}

export function readJsonIfExists(file) {
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
}

export function isPidAlive(pid, kill = process.kill.bind(process)) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { kill(pid, 0); return true; } catch (error) { return error?.code === "EPERM"; }
}

/** The kernel's start time of `pid` from /proc/<pid>/stat (field 22, clock ticks since boot). Pure. */
export function parseProcStatStartTime(text) {
  const close = String(text).lastIndexOf(")");
  if (close === -1) return null;
  // Fields after "pid (comm)" start at field 3, so field 22 is index 19 of the rest.
  const value = String(text).slice(close + 2).split(" ")[19];
  return /^\d+$/.test(value ?? "") ? `linux:${value}` : null;
}

/**
 * When `pid` started, as an opaque string, or null when it cannot be read. With the pid it
 * tells a live holder from an unrelated process that was given a dead holder's pid.
 * Linux reads /proc; macOS and other systems ask `ps -o lstart=`.
 */
export function processStartTime(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try { return parseProcStatStartTime(readFileSync(`/proc/${pid}/stat`, "utf8")); } catch { /* not Linux, or gone */ }
  if (process.platform === "linux") return null;
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { PATH: hostEnv("PATH") ?? "/bin:/usr/bin", LC_ALL: "C", TZ: "UTC" } });
  const text = result.status === 0 ? result.stdout.trim() : "";
  return text ? `ps:${text}` : null;
}

/** One line for a person: who holds the lock and since when. */
export function describeLock(lock, now = Date.now()) {
  if (!lock) return "nobody";
  if (lock.corrupt) return "an unreadable lock file";
  const seconds = Math.max(0, Math.round((now - Date.parse(lock.since)) / 1000));
  return `pid ${lock.pid} (${lock.command}, from ${lock.repoDir}, ${seconds}s ago)`;
}

/**
 * What to do about the lock file as it stands. Pure.
 *  - "free": no file. Take it.
 *  - "ours": an ancestor process of this one holds it and passed its token down. Proceed without taking it.
 *  - "stale": the holder's process is gone, or its pid now belongs to a process that started
 *    later (the record's start time differs). Recover it, then take it.
 *  - "held": a live process holds it. Wait.
 * A record that cannot be parsed is `{ corrupt: true, ageMs }`: held while young, stale after
 * CORRUPT_LOCK_STALE_MS (a crash between creating the file and writing it).
 */
export function lockDecision(lock, { token = null, alive = isPidAlive, startTimeOf = processStartTime } = {}) {
  if (!lock) return "free";
  if (lock.corrupt) return lock.ageMs > CORRUPT_LOCK_STALE_MS ? "stale" : "held";
  if (!Number.isInteger(lock.pid)) return "free";
  if (token && lock.token === token) return "ours";
  if (!alive(lock.pid)) return "stale";
  if (typeof lock.started === "string") {
    const started = startTimeOf(lock.pid);
    if (started !== null && started !== lock.started) return "stale";
  }
  return "held";
}

export function readLock(lockFile) {
  return existsSync(lockFile) ? readJsonIfExists(lockFile) : null;
}

/** The lock file as it stands: null (absent), the record, or `{ corrupt, raw, ageMs }`. */
function inspectLock(fs, lockFile, now) {
  let raw;
  try { raw = fs.readFileSync(lockFile, "utf8"); } catch (error) {
    if (error?.code === "ENOENT") return null;
    throw error;
  }
  try {
    const record = JSON.parse(raw);
    if (record && typeof record === "object" && Number.isInteger(record.pid)) return record;
  } catch { /* below */ }
  let ageMs = 0;
  try { ageMs = now() - fs.statSync(lockFile).mtimeMs; } catch { return null; }
  return { corrupt: true, raw, ageMs };
}

const sameLock = (a, b) => (a?.corrupt || b?.corrupt ? a?.raw === b?.raw && a?.raw !== undefined : Boolean(a?.token) && a?.token === b?.token);

/**
 * Remove the stale lock `seen`, atomically with respect to every other waiter: recovery is
 * serialized by an O_EXCL takeover file, and inside it the lock file is removed only if it
 * is still exactly the record that was judged stale. A waiter that loses the race, or finds
 * a new lock, removes nothing. Returns true when this call removed it.
 */
export function recoverStaleLock(lockFile, seen, {
  fs = nodeFs, pid = process.pid, now = () => Date.now(), alive = isPidAlive, onTakeover = () => {},
} = {}) {
  const takeoverFile = `${lockFile}.takeover`;
  let fd;
  try { fd = fs.openSync(takeoverFile, "wx", 0o600); } catch (error) {
    if (error?.code !== "EEXIST") throw error;
    // Another waiter is recovering (it takes milliseconds). Clear its file only if it is old
    // and its writer is gone: a crash inside the takeover.
    try {
      const age = now() - fs.statSync(takeoverFile).mtimeMs;
      let writer = null;
      try { writer = JSON.parse(fs.readFileSync(takeoverFile, "utf8")).pid; } catch { writer = null; }
      if (age > TAKEOVER_STALE_MS && !(Number.isInteger(writer) && alive(writer))) fs.rmSync(takeoverFile, { force: true });
    } catch { /* it was released meanwhile */ }
    return false;
  }
  try {
    try { fs.writeSync(fd, `${JSON.stringify({ pid })}\n`); } finally { fs.closeSync(fd); }
    const current = inspectLock(fs, lockFile, now);
    if (!sameLock(current, seen)) return false;
    fs.rmSync(lockFile, { force: true });
    onTakeover(seen);
    return true;
  } finally {
    fs.rmSync(takeoverFile, { force: true });
  }
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** The default report of a recovered lock, on stderr. */
export function reportTakeover(lock) {
  const who = lock?.corrupt ? "an unreadable lock file" : `the lock of dead pid ${lock.pid} (${lock.command}, from ${lock.repoDir}, since ${lock.since})`;
  process.stderr.write(`local: recovered ${who}\n`);
}

/**
 * Take the machine-wide lock. Returns `{ release, token, reentrant }`.
 * A dead holder's lock is recovered (see recoverStaleLock) and reported through
 * `onTakeover`. A live holder is waited for up to `waitMs`, then this fails with the holder
 * named, exit 2 (the environment is busy, nothing was checked).
 * `fs`, `alive`, `startTimeOf` and `now` are injectable for tests.
 */
export async function acquireLock(lockFile, {
  command, repoDir, waitMs = lockWaitMs(), pollMs = 500, env = process.env, pid = process.pid,
  alive = isPidAlive, startTimeOf = processStartTime, onWait = () => {}, onTakeover = reportTakeover,
  now = () => Date.now(), fs = nodeFs,
} = {}) {
  if (fs === nodeFs) ensurePrivateDir(dirname(lockFile));
  const deadline = now() + waitMs;
  let announced = false;
  for (;;) {
    const current = inspectLock(fs, lockFile, now);
    const decision = lockDecision(current, { token: env[LOCK_TOKEN_ENV] ?? null, alive, startTimeOf });
    if (decision === "ours") return { token: current.token, reentrant: true, release() {} };
    if (decision === "stale") {
      if (!recoverStaleLock(lockFile, current, { fs, pid, now, alive, onTakeover })) await sleep(Math.min(pollMs, 50));
      continue;
    }
    if (decision === "free") {
      const token = randomUUID();
      const record = { pid, started: startTimeOf(pid), token, command, repoDir, since: new Date(now()).toISOString() };
      // Written whole to a file of our own, then linked into place: link() fails if the lock
      // exists, and a reader never sees a half-written record.
      const draft = `${lockFile}.${token}.draft`;
      try {
        const fd = fs.openSync(draft, "wx", 0o600);
        try { fs.writeSync(fd, `${JSON.stringify(record)}\n`); } finally { fs.closeSync(fd); }
        fs.linkSync(draft, lockFile);
      } catch (error) {
        if (error?.code === "EEXIST") continue; // another session won the race; look again
        throw error;
      } finally {
        fs.rmSync(draft, { force: true });
      }
      let released = false;
      return {
        token,
        reentrant: false,
        release() {
          if (released) return;
          released = true;
          let mine = false;
          try { mine = JSON.parse(fs.readFileSync(lockFile, "utf8")).token === token; } catch { mine = false; }
          if (mine) fs.rmSync(lockFile, { force: true });
        },
      };
    }
    if (now() >= deadline) {
      throw new LocalError(`Another session holds the local stack lock: ${describeLock(current, now())}.`, {
        fix: `wait for it to finish, then run the command again (or raise the wait: ${LOCK_WAIT_ENV}=900)   # a dead holder is recovered automatically; lock file: ${lockFile}`,
        exitCode: 2,
      });
    }
    if (!announced) { announced = true; onWait(current); }
    await sleep(pollMs);
  }
}

export function lockWaitMs(env = process.env) {
  const seconds = Number(env[LOCK_WAIT_ENV]);
  return Number.isFinite(seconds) && seconds >= 0 && env[LOCK_WAIT_ENV] !== "" && env[LOCK_WAIT_ENV] !== undefined
    ? seconds * 1000 : DEFAULT_LOCK_WAIT_MS;
}

/**
 * Run `work` while holding the lock, and release it on every exit path. `work` receives
 * the token: put it in a child's environment as CADENCE_LOCAL_LOCK_TOKEN and that child's
 * own `npm run local` calls proceed instead of waiting on their parent.
 */
export async function withLock(paths, { command, repoDir = paths.repoDir, onWait, onTakeover, waitMs } = {}, work) {
  const lock = await acquireLock(paths.shared.lockFile, {
    command, repoDir, onWait, ...(onTakeover ? { onTakeover } : {}), ...(waitMs === undefined ? {} : { waitMs }),
  });
  const onExit = () => lock.release();
  process.once("exit", onExit);
  try {
    return await work(lock.token);
  } finally {
    process.removeListener("exit", onExit);
    lock.release();
  }
}
