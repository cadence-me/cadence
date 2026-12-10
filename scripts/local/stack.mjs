// The local Supabase stack for `npm run local`: start, stop, reset, health, keys and
// migration drift. One stack per machine (project id habit-tracking-app, ports 55320-55329),
// shared by every worktree, always started through the loopback-only Docker proxy
// (scripts/supabase-docker-proxy.mjs) and always with a generated ES256 signing key, so
// the keys `supabase status` prints, the app's MCP token and the integration tests agree.
//
//   import { requireLocalStack } from "./stack.mjs";
//   const stack = await requireLocalStack({ repoDir });   // throws with the fix if it is not up
//
// Pure helpers are exported for tests. Nothing here runs at import time.
import { spawn, spawnSync as nodeSpawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
} from "node:fs";
import { delimiter, join } from "node:path";
import { NETWORK, PINNED_IMAGES, PROJECT } from "../supabase-docker-proxy.mjs";
import { classifyRehearsalOutput, REHEARSAL_REGISTRY } from "../supabase-rehearsal-diagnostics.mjs";
import { assertLocalStack, parseStatusEnv, safeBaseEnv, stackFromStatus } from "./env.mjs";
import {
  ensurePrivateDir, hostEnv, isPidAlive, LocalError, PROJECT_ID, readJsonIfExists, statePaths, writePrivateFile,
} from "./state.mjs";

export const STACK_SERVICES = Object.freeze(["db", "kong", "auth", "inbucket", "realtime", "rest", "storage"]);
export const STACK_CONTAINERS = Object.freeze(STACK_SERVICES.map((service) => `supabase_${service}_${PROJECT_ID}`));
export const DB_CONTAINER = `supabase_db_${PROJECT_ID}`;
/** Services the proxy has no pinned image for; the CLI must not start them. */
export const EXCLUDED_SERVICES = "imgproxy,studio,postgres-meta,edge-runtime,logflare,vector,supavisor";
export const PROJECT_LABEL = `com.supabase.cli.project=${PROJECT_ID}`;
export const MIGRATION_FILE = /^(\d{14})_[^/]+\.sql$/;
export const LOCAL_API_PORT = "55321";
export const LOCAL_DB_PORT = "55322";
/** Other people's stacks on this machine. Never inspected, never touched. */
const FOREIGN_CONTAINER = /polyak|cadence-chaos-sim/i;
const PROJECT_CONTAINER = new RegExp(`^supabase_[a-z0-9_-]+_${PROJECT_ID}$`);

if (PROJECT !== PROJECT_ID) throw new Error("scripts/supabase-docker-proxy.mjs and scripts/local/state.mjs disagree on the project id.");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
const rawRun = (command, args, options = {}) => nodeSpawnSync(command, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, ...options });
/**
 * Every Docker call this tool makes goes to the local daemon's own Unix socket, whatever
 * DOCKER_HOST or DOCKER_CONTEXT the caller exported: a remote engine is refused before
 * anything is sent to it (see dockerDaemonSocket).
 */
const defaultRun = (command, args, options = {}) => (command === "docker"
  ? rawRun(command, args, { env: localDockerEnv(), ...options })
  : rawRun(command, args, options));

/** Child processes this module started and has not seen exit; the CLI kills them on a signal. */
export const activeChildren = new Set();

/**
 * Signal a child and, when it leads its own process group (spawned with `detached: true`),
 * everything it started: the Supabase CLI is four processes deep (node wrapper, npm
 * launcher, supabase, supabase-go), and signalling only the first leaves the rest running.
 */
export function signalChild(child, signal = "SIGTERM") {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (child.cadenceGroup && child.pid) {
    try { process.kill(-child.pid, signal); return; } catch { /* group gone; fall through */ }
  }
  try { child.kill(signal); } catch { /* already gone */ }
}

// ---------------------------------------------------------------- pure helpers

/** True only for a container of this project. A name from another project is refused before any Docker call. */
export function isProjectContainer(name) {
  return typeof name === "string" && PROJECT_CONTAINER.test(name) && !FOREIGN_CONTAINER.test(name);
}

/**
 * The stack's own copy of config.toml: Auth email templates removed (the CLI bind-mounts
 * them and the proxy refuses every host mount) and the signing key file enabled.
 * Same edits as scripts/supabase-rehearsal.sh.
 */
export function prepareWorkdirConfig(text) {
  if (!new RegExp(`^project_id\\s*=\\s*"${PROJECT_ID}"\\s*$`, "m").test(text)) {
    throw new LocalError(`supabase/config.toml does not declare project_id = "${PROJECT_ID}"; the Docker proxy accepts only that project.`, { exitCode: 2 });
  }
  let out = text.replace(/^\[auth\.email\.template\.[a-z_]+\]\n(?:[^[\n].*\n)*/gm, "");
  if (/^\[auth\.email\.template\./m.test(out)) {
    throw new LocalError("supabase/config.toml has an Auth email template section this tool could not remove.", {
      fix: "update prepareWorkdirConfig in scripts/local/stack.mjs", exitCode: 2,
    });
  }
  const enabled = /^signing_keys_path = "\.\/signing_keys\.json"$/m;
  const commented = /^# signing_keys_path = "\.\/signing_keys\.json"$/m;
  if (!enabled.test(out)) {
    if (!commented.test(out)) {
      throw new LocalError("supabase/config.toml no longer has the commented signing_keys_path line.", {
        fix: "update prepareWorkdirConfig in scripts/local/stack.mjs (and scripts/supabase-rehearsal.sh)", exitCode: 2,
      });
    }
    out = out.replace(commented, 'signing_keys_path = "./signing_keys.json"');
  }
  return out;
}

export function migrationVersion(fileName) {
  return MIGRATION_FILE.exec(fileName)?.[1] ?? null;
}

/**
 * Compare this worktree's migrations with what the database has applied. Pure.
 *
 *   local     [{ version, hash? }] or ["20260101000000", ...] from supabase/migrations
 *   applied   versions in supabase_migrations.schema_migrations
 *   recorded  { version: hash } of what this tool applied (optional)
 *
 * pending  here but not applied: safe, `migration up` applies them
 * foreign  applied but not here: another branch put them there; only a reset is honest
 * changed  applied by this tool from a file whose content has since changed: needs a reset
 */
export function diffMigrations({ local, applied, recorded = {} }) {
  const localEntries = local.map((entry) => (typeof entry === "string" ? { version: entry, hash: null } : entry));
  const localVersions = new Set(localEntries.map((entry) => entry.version));
  const appliedVersions = new Set(applied);
  const pending = localEntries.filter((entry) => !appliedVersions.has(entry.version)).map((entry) => entry.version).sort();
  const foreign = [...appliedVersions].filter((version) => !localVersions.has(version)).sort();
  const changed = localEntries
    .filter((entry) => appliedVersions.has(entry.version) && entry.hash && recorded[entry.version] && recorded[entry.version] !== entry.hash)
    .map((entry) => entry.version).sort();
  const state = foreign.length > 0 ? "foreign" : changed.length > 0 ? "changed" : pending.length > 0 ? "pending" : "in-sync";
  return { state, inSync: state === "in-sync", pending, foreign, changed, local: localVersions.size, applied: appliedVersions.size };
}

/** One container from `docker inspect` JSON, reduced to what health and safety need. */
export function summarizeContainer(raw) {
  const bindings = [];
  for (const [containerPort, list] of Object.entries(raw?.HostConfig?.PortBindings ?? {})) {
    for (const binding of list ?? []) bindings.push({ containerPort, hostIp: binding?.HostIp ?? "", hostPort: binding?.HostPort ?? "" });
  }
  return {
    name: String(raw?.Name ?? "").replace(/^\//, ""),
    running: raw?.State?.Running === true,
    status: raw?.State?.Status ?? "unknown",
    health: raw?.State?.Health?.Status ?? "none",
    network: raw?.HostConfig?.NetworkMode ?? "",
    publishAll: raw?.HostConfig?.PublishAllPorts === true,
    image: raw?.Config?.Image ?? "",
    bindings,
  };
}

/**
 * Judge the project's containers. Pure.
 *   absent     none exist
 *   unsafe     a port is published on something other than 127.0.0.1
 *   stale      some are missing, exited, unexpected, on the wrong network or image
 *   unhealthy  all running, a health check is not passing (yet)
 *   running    all seven up, healthy, loopback only
 */
export function evaluateContainers(containers, { expected = STACK_CONTAINERS, network = NETWORK, images = PINNED_IMAGES } = {}) {
  const byName = new Map(containers.map((container) => [container.name, container]));
  const missing = expected.filter((name) => !byName.has(name));
  const extra = containers.filter((container) => !expected.includes(container.name)).map((container) => container.name);
  const stopped = containers.filter((container) => !container.running).map((container) => container.name);
  const unhealthy = containers.filter((container) => container.running && !["healthy", "none"].includes(container.health)).map((container) => container.name);
  const wrongNetwork = containers.filter((container) => container.network !== network).map((container) => container.name);
  const wrongImage = containers.filter((container) => expected.includes(container.name) && !images.includes(container.image)).map((container) => container.name);
  const exposed = [];
  for (const container of containers) {
    if (container.publishAll) exposed.push(`${container.name} publishes all ports`);
    for (const binding of container.bindings) {
      if (binding.hostIp !== "127.0.0.1") exposed.push(`${container.name} ${binding.containerPort} on ${binding.hostIp || "0.0.0.0"}:${binding.hostPort}`);
    }
  }
  let state = "running";
  if (containers.length === 0) state = "absent";
  else if (exposed.length > 0) state = "unsafe";
  else if (missing.length > 0 || extra.length > 0 || stopped.length > 0 || wrongNetwork.length > 0 || wrongImage.length > 0) state = "stale";
  else if (unhealthy.length > 0) state = "unhealthy";
  return {
    state, loopbackOnly: exposed.length === 0, total: containers.length, missing, extra, stopped, unhealthy, wrongNetwork, wrongImage, exposed,
    containers: containers.map(({ name, status, health, bindings }) => ({
      name, status, health, ports: bindings.map((binding) => `${binding.hostIp || "0.0.0.0"}:${binding.hostPort}->${binding.containerPort}`),
    })),
  };
}

/**
 * What `up` must do, from what it observed. Pure.
 *   containerState  evaluateContainers(...).state
 *   keysMatch       true when the workdir's keys are accepted by the running stack and are ES256
 *   keysReason      keysMatchRunningStack(...).reason, for the message
 */
export function planUp({ containerState, keysMatch, keysReason = null }) {
  if (containerState === "absent") return { actions: ["start"], reason: "no containers exist" };
  if (containerState === "unsafe") return { actions: ["stop", "start"], reason: "a port is published beyond 127.0.0.1" };
  if (containerState === "stale") return { actions: ["stop", "start"], reason: "stale, exited or unexpected containers" };
  if (containerState === "unhealthy") return { actions: ["wait"], reason: "containers are still starting" };
  if (!keysMatch) {
    return { actions: ["stop", "start"], reason: keysReason === "unavailable" ? "the API does not answer" : "running without this tool's signing key" };
  }
  return { actions: [], reason: "healthy" };
}

export function decodeJwtHeader(token) {
  try { return JSON.parse(Buffer.from(String(token).split(".")[0], "base64url").toString("utf8")); } catch { return null; }
}

/** True when the service key is an ES256 token signed by the stack's own signing key. */
export function serviceKeyUsesSigningKey(stack) {
  const header = decodeJwtHeader(stack.serviceRoleKey);
  return header?.alg === "ES256" && header.kid === stack.signingKeyId;
}

/** What this machine can and cannot do. `which` returns a path or null. */
export function hostCapabilities({ which, shimDir, nodeVersion = process.versions.node, platform = process.platform }) {
  const psql = which("psql", { excludeDir: shimDir });
  const cargo = which("cargo");
  const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].map((name) => which(name)).find(Boolean)
    ?? (platform === "darwin" && existsSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome") ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : null);
  return {
    node: { version: nodeVersion, ok: nodeVersion.split(".")[0] === "24", note: nodeVersion.split(".")[0] === "24" ? "Node 24" : `Node ${nodeVersion}; this repository needs Node 24` },
    psql: { path: psql, note: psql ? `host psql at ${psql}` : `host psql missing; \`npm run local -- exec\` puts the docker-exec shim ${join(shimDir, "psql")} on PATH` },
    cargo: { path: cargo, note: cargo ? `cargo at ${cargo}` : "cargo missing; npm run desktop:cargo builds apps/desktop/src-tauri in Docker instead" },
    chrome: { path: chrome, note: chrome ? `Chrome at ${chrome}` : "Chrome missing; `npm run local:see` cannot render pages here" },
    docker: { path: which("docker"), note: which("docker") ? "docker on PATH" : "docker missing; the local stack cannot run here" },
  };
}

/** Find an executable on PATH without running it. */
export function whichOnPath(name, { env = process.env, excludeDir = null, exists = existsSync } = {}) {
  for (const dir of String(hostEnv("PATH", env) ?? "").split(delimiter)) {
    if (!dir || (excludeDir && dir === excludeDir)) continue;
    const candidate = join(dir, name);
    if (exists(candidate)) return candidate;
  }
  return null;
}

// ---------------------------------------------------------------- Docker (read-only)

function requireDocker(run) {
  const result = run("docker", ["version", "--format", "{{.Server.Version}}"]);
  if (result.error || result.status !== 0) {
    throw new LocalError("Docker is not reachable, so the local stack cannot be inspected or started.", {
      fix: "start Docker (on Linux: sudo systemctl start docker), then: npm run local -- up", exitCode: 2,
    });
  }
  return result.stdout.trim();
}

/**
 * Where the Docker endpoint `host` (DOCKER_HOST or a context's endpoint) points. Pure.
 *   { kind: "unix", path }   a local Unix socket
 *   { kind: "remote", host } tcp://, ssh://, npipe:// or anything else: not this machine's daemon
 */
export function parseDockerHost(host) {
  const value = String(host ?? "").trim();
  if (value.startsWith("unix://")) return { kind: "unix", path: value.slice("unix://".length) };
  return { kind: "remote", host: value || "(none)" };
}

/**
 * The local daemon's Unix socket, resolved through symlinks (Docker Desktop's
 * /var/run/docker.sock and ~/.docker/run/docker.sock are links; so are Colima's and
 * OrbStack's), from DOCKER_HOST or else the current Docker context. A remote engine
 * (tcp://, ssh://) is refused with exit 2: the tool only ever talks to this machine.
 * `stat` and `realpath` are injectable for tests.
 */
export function dockerDaemonSocket({ run = rawRun, env = process.env, stat = statSync, realpath = realpathSync } = {}) {
  let host = hostEnv("DOCKER_HOST", env) ?? "";
  let source = "DOCKER_HOST";
  if (!host) {
    source = hostEnv("DOCKER_CONTEXT", env) ? `Docker context ${hostEnv("DOCKER_CONTEXT", env)} (DOCKER_CONTEXT)` : "the current Docker context";
    const result = run("docker", ["context", "inspect", "--format", '{{(index .Endpoints "docker").Host}}']);
    if (result.error || result.status !== 0) {
      throw new LocalError(result.error?.code === "ENOENT" ? "docker is not on PATH, so the local stack cannot run here." : "The current Docker context cannot be read (docker context inspect failed).", {
        details: String(result.stderr ?? "").trim().split("\n").slice(-2).filter(Boolean),
        fix: hostEnv("DOCKER_CONTEXT", env)
          ? "unset DOCKER_CONTEXT   # then pick a local context if you need one: docker context ls; docker context use <name>"
          : "install or start Docker (Docker Desktop, colima start, OrbStack, or on Linux: sudo systemctl start docker); then: docker context use default",
        exitCode: 2,
      });
    }
    host = (result.stdout ?? "").trim();
  }
  const parsed = parseDockerHost(host);
  if (parsed.kind !== "unix") {
    throw new LocalError(`${source} points at a Docker engine that is not on this machine (${parsed.host}); the local stack only runs on the local daemon.`, {
      fix: "unset DOCKER_HOST DOCKER_CONTEXT && docker context use default   # or your local context: desktop-linux, colima, orbstack",
      exitCode: 2,
    });
  }
  let socket = null;
  try { socket = realpath(parsed.path); } catch { socket = null; }
  let isSocket = false;
  try { isSocket = socket !== null && stat(socket).isSocket(); } catch { isSocket = false; }
  if (!isSocket) {
    throw new LocalError(`${source} names ${parsed.path}, which is not a running Docker daemon's socket${socket && socket !== parsed.path ? ` (it resolves to ${socket})` : ""}.`, {
      fix: "start Docker (Docker Desktop, colima start, OrbStack, or on Linux: sudo systemctl start docker); check it with: docker context inspect",
      exitCode: 2,
    });
  }
  return socket;
}

const DOCKER_HOST_ENV = "DOCKER_HOST";
const DOCKER_CONTEXT_ENV = "DOCKER_CONTEXT";
let resolvedDockerHost = null;

/** `unix://<local daemon socket>`, resolved once per process. Children that run docker get it too. */
export function localDockerHost() {
  resolvedDockerHost ??= `unix://${dockerDaemonSocket()}`;
  return resolvedDockerHost;
}

/** process.env with DOCKER_HOST set to the local daemon's socket and no DOCKER_CONTEXT. */
export function localDockerEnv(processEnv = process.env) {
  const env = { ...processEnv, [DOCKER_HOST_ENV]: localDockerHost() };
  delete env[DOCKER_CONTEXT_ENV];
  return env;
}

/** Names of every container labelled with this project, running or not. */
export function listProjectContainers({ run = defaultRun } = {}) {
  const result = run("docker", ["ps", "-a", "--filter", `label=${PROJECT_LABEL}`, "--format", "{{.Names}}"]);
  if (result.error || result.status !== 0) { requireDocker(run); throw new LocalError("docker ps failed.", { exitCode: 2 }); }
  return result.stdout.split("\n").map((line) => line.trim()).filter(isProjectContainer);
}

export function inspectContainers(names, { run = defaultRun } = {}) {
  const safe = names.filter(isProjectContainer);
  if (safe.length === 0) return [];
  const result = run("docker", ["inspect", ...safe]);
  let parsed = [];
  try { parsed = JSON.parse(result.stdout); } catch { parsed = []; }
  return parsed.map(summarizeContainer).filter((container) => isProjectContainer(container.name));
}

export function observeContainers({ run = defaultRun } = {}) {
  return evaluateContainers(inspectContainers(listProjectContainers({ run }), { run }));
}

/** One statement through psql inside the project's database container. Tuples only. */
export function localSql(statement, { run = defaultRun, timeoutMs = 30_000 } = {}) {
  const result = run("docker", ["exec", DB_CONTAINER, "psql", "-U", "postgres", "-d", "postgres", "-X", "-At", "-v", "ON_ERROR_STOP=1", "-c", statement], { timeout: timeoutMs });
  if (result.error || result.status !== 0) {
    throw new LocalError("A query against the local database failed.", {
      details: String(result.stderr ?? "").trim().split("\n").slice(-3), fix: "npm run local -- status",
    });
  }
  return result.stdout.trim();
}

export const sqlLiteral = (value) => `'${String(value).replaceAll("'", "''")}'`;

/** Applied migration versions and the local seed accounts, in one round trip. */
export function readDatabaseFacts({ run = defaultRun } = {}) {
  const out = localSql(
    "select json_build_object("
    + "'versions', (select coalesce(json_agg(version order by version), '[]'::json) from supabase_migrations.schema_migrations),"
    + "'seeded', (select coalesce(json_agg(email order by email), '[]'::json) from auth.users where email like 'cadence-local-%@example.invalid'),"
    + "'users', (select count(*) from auth.users))",
    { run },
  );
  const facts = JSON.parse(out);
  return { versions: facts.versions.map(String), seeded: facts.seeded.map(String), users: Number(facts.users) };
}

// ---------------------------------------------------------------- migrations on disk

/** This worktree's migrations: [{ version, file, hash }], sorted. Untracked files count: that is the work being checked. */
export function listLocalMigrations(repoDir) {
  const dir = join(repoDir, "supabase", "migrations");
  const entries = [];
  for (const file of readdirSync(dir).sort()) {
    const version = migrationVersion(file);
    if (version) entries.push({ version, file, hash: sha256(readFileSync(join(dir, file))) });
  }
  if (entries.length === 0) throw new LocalError(`No migrations found in ${dir}.`, { exitCode: 2 });
  return entries;
}

export function readRecordedMigrations(paths) {
  return readJsonIfExists(paths.shared.stackFile)?.applied ?? {};
}

function recordStack(paths, patch) {
  const current = readJsonIfExists(paths.shared.stackFile) ?? {};
  writePrivateFile(paths.shared.stackFile, `${JSON.stringify({ ...current, ...patch }, null, 1)}\n`);
}

/** Drift between this worktree and the running database. */
export function readDrift({ repoDir, paths, facts }) {
  return diffMigrations({ local: listLocalMigrations(repoDir), applied: facts.versions, recorded: readRecordedMigrations(paths) });
}

/** The message and fix for a drift `up` must not repair by guessing. */
export function driftError(drift) {
  const lines = [];
  if (drift.foreign.length > 0) lines.push(`applied in the database but not in this worktree (another branch): ${drift.foreign.join(", ")}`);
  if (drift.changed.length > 0) lines.push(`applied from a file that has changed since: ${drift.changed.join(", ")}`);
  if (drift.pending.length > 0) lines.push(`pending here: ${drift.pending.join(", ")}`);
  return new LocalError("The local database does not match this worktree's supabase/migrations.", {
    details: lines, fix: "npm run local -- reset   # replays this worktree's migrations and re-seeds; it wipes every session's local data",
  });
}

// ---------------------------------------------------------------- the workdir copy

function copyMigrations(paths, repoDir) {
  const source = join(repoDir, "supabase", "migrations");
  rmSync(paths.shared.migrationsDir, { recursive: true, force: true });
  mkdirSync(paths.shared.migrationsDir, { recursive: true, mode: 0o700 });
  const local = listLocalMigrations(repoDir);
  for (const { file } of local) copyFileSync(join(source, file), join(paths.shared.migrationsDir, file));
  return local;
}

/**
 * Make the unlinked workdir the CLI runs in. `writeConfig` replaces its config.toml with
 * this worktree's (done only when the stack is about to start, so the copy always matches
 * what is running). Migrations are always replaced with this worktree's.
 */
export async function prepareWorkdir({ repoDir, paths, writeConfig, runSupabase: supabase = runSupabase }) {
  ensurePrivateDir(paths.shared.dir);
  ensurePrivateDir(paths.shared.supabaseDir);
  const wanted = prepareWorkdirConfig(readFileSync(join(repoDir, "supabase", "config.toml"), "utf8"));
  if (writeConfig || !existsSync(paths.shared.configFile)) writePrivateFile(paths.shared.configFile, wanted);
  copyFileSync(join(repoDir, "supabase", "seed.sql"), paths.shared.seedFile);
  const local = copyMigrations(paths, repoDir);
  if (!signingKeyIsValid(paths)) {
    // A new key per machine, inside the private state folder; never printed.
    writePrivateFile(paths.shared.signingKeysFile, "[]\n");
    const result = await supabase(["gen", "signing-key", "--algorithm", "ES256", "--append", "--workdir", paths.shared.workdir], { repoDir, paths });
    chmodSync(paths.shared.signingKeysFile, 0o600);
    if (result.status !== 0 || !signingKeyIsValid(paths)) {
      throw new LocalError("The Supabase CLI could not generate the local ES256 signing key.", { fix: `npm --prefix ${repoDir} ci   # then: npm run local -- up`, exitCode: 2 });
    }
    rmSync(paths.shared.statusCacheFile, { force: true });
  }
  return { local, configMatchesWorktree: readFileSync(paths.shared.configFile, "utf8") === wanted };
}

export function signingKeyIsValid(paths) {
  const keys = readJsonIfExists(paths.shared.signingKeysFile);
  const key = Array.isArray(keys) && keys.length === 1 ? keys[0] : null;
  return Boolean(key && key.kty === "EC" && key.crv === "P-256" && key.alg === "ES256" && typeof key.d === "string" && typeof key.kid === "string");
}

/** True when the workdir's config is this worktree's config with the two edits applied. */
export function workdirConfigMatches({ repoDir, paths }) {
  try {
    return readFileSync(paths.shared.configFile, "utf8") === prepareWorkdirConfig(readFileSync(join(repoDir, "supabase", "config.toml"), "utf8"));
  } catch { return false; }
}

// ---------------------------------------------------------------- the Supabase CLI and the proxy

/**
 * Environment for the Supabase CLI: the caller's safe variables only (safeBaseEnv drops
 * SUPABASE_*, DOCKER_HOST and DOCKER_CONTEXT), no hosted token, and Docker reached at
 * `dockerHost`: the loopback proxy, or the local daemon's socket.
 */
export function supabaseCliEnv(processEnv, { dockerHost } = {}) {
  return {
    ...safeBaseEnv(processEnv), SUPABASE_TELEMETRY_DISABLED: "1", SUPABASE_ACCESS_TOKEN: "", SUPABASE_DB_PASSWORD: "",
    SUPABASE_INTERNAL_IMAGE_REGISTRY: REHEARSAL_REGISTRY, ...(dockerHost ? { DOCKER_HOST: dockerHost } : {}),
  };
}

/** Run the pinned Supabase CLI (scripts/supabase-cli.mjs). Output is captured, never printed: it can hold local keys. */
export function runSupabase(args, { repoDir, dockerHost = null, timeoutMs = 600_000, env = process.env } = {}) {
  return new Promise((done) => {
    const child = spawn(process.execPath, [join(repoDir, "scripts", "supabase-cli.mjs"), ...args], {
      cwd: repoDir, env: supabaseCliEnv(env, { dockerHost: dockerHost ?? localDockerHost() }), stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    child.cadenceGroup = true;
    activeChildren.add(child);
    // If this process exits first (a signal, a crash), the CLI must not outlive it.
    const onExit = () => signalChild(child, "SIGKILL");
    process.once("exit", onExit);
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk) => { stderr += chunk; });
    const timer = setTimeout(() => signalChild(child, "SIGKILL"), timeoutMs);
    const finish = (status) => { clearTimeout(timer); process.removeListener("exit", onExit); activeChildren.delete(child); done({ status, stdout, stderr }); };
    child.once("error", () => finish(127));
    child.once("close", (status, signal) => finish(status ?? (signal ? 124 : 1)));
  });
}

function processCommandLine(pid) {
  try { return readFileSync(`/proc/${pid}/cmdline`, "utf8").replaceAll("\0", " "); } catch { /* not Linux */ }
  const result = nodeSpawnSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" });
  return result.status === 0 ? result.stdout : "";
}

/** Stop a proxy a crashed run left behind. Only a process that is this repo's proxy script is signalled. */
export function stopStrayProxy(paths) {
  const pid = Number(readJsonIfExists(paths.shared.proxyPidFile)?.pid);
  if (isPidAlive(pid) && processCommandLine(pid).includes("supabase-docker-proxy.mjs")) {
    try { process.kill(pid, "SIGTERM"); } catch { /* already gone */ }
  }
  rmSync(paths.shared.proxyPidFile, { force: true });
  // The socket is ours: it lives in this tool's private state folder.
  rmSync(paths.shared.proxySocket, { force: true });
}

/**
 * Start the loopback-only Docker proxy on the short socket path and return
 * `{ dockerHost, stop }`. Callers hold the lock, so one proxy exists at a time.
 */
export async function startProxy({ repoDir, paths }) {
  const daemonSocket = dockerDaemonSocket();
  ensurePrivateDir(paths.shared.dir);
  stopStrayProxy(paths);
  await sleep(50);
  const log = openSync(paths.shared.proxyLog, "a", 0o600);
  const child = spawn(process.execPath, [join(repoDir, "scripts", "supabase-docker-proxy.mjs"), paths.shared.proxySocket, daemonSocket], {
    cwd: repoDir, env: safeBaseEnv(process.env), stdio: ["ignore", log, log],
  });
  closeSync(log);
  activeChildren.add(child);
  let exited = false;
  child.once("exit", () => { exited = true; activeChildren.delete(child); });
  writePrivateFile(paths.shared.proxyPidFile, `${JSON.stringify({ pid: child.pid })}\n`);
  // If this process dies first, do not leave a proxy or its socket behind.
  const onExit = () => {
    if (!exited) child.kill("SIGKILL");
    rmSync(paths.shared.proxyPidFile, { force: true });
    rmSync(paths.shared.proxySocket, { force: true });
  };
  process.once("exit", onExit);
  const stop = async () => {
    process.removeListener("exit", onExit);
    if (!exited) {
      child.kill("SIGTERM");
      for (let attempt = 0; attempt < 30 && !exited; attempt += 1) await sleep(100);
      if (!exited) child.kill("SIGKILL");
    }
    rmSync(paths.shared.proxyPidFile, { force: true });
    rmSync(paths.shared.proxySocket, { force: true });
  };
  for (let attempt = 0; attempt < 100 && !exited; attempt += 1) {
    if (existsSync(paths.shared.proxySocket)) return { dockerHost: `unix://${paths.shared.proxySocket}`, stop };
    await sleep(100);
  }
  await stop();
  throw new LocalError("The Docker proxy (scripts/supabase-docker-proxy.mjs) did not start.", {
    details: [`log: ${paths.shared.proxyLog}`], fix: "npm run local -- status", exitCode: 2,
  });
}

/** Run `work(dockerHost)` with the proxy up, and always stop the proxy afterwards. */
export async function withProxy({ repoDir, paths }, work) {
  const proxy = await startProxy({ repoDir, paths });
  try { return await work(proxy.dockerHost); } finally { await proxy.stop(); }
}

/** The loopback bridge network the proxy requires. It is created once and never changed. */
export function ensureNetwork({ run = defaultRun } = {}) {
  const option = "com.docker.network.bridge.host_binding_ipv4";
  const inspect = run("docker", ["network", "inspect", NETWORK, "--format", `{{index .Options "${option}"}}`]);
  if (inspect.status === 0) {
    if (inspect.stdout.trim() === "127.0.0.1") return "exists";
    throw new LocalError(`Docker network ${NETWORK} exists without the loopback binding option; the proxy refuses it.`, {
      fix: `npm run local -- down && docker network rm ${NETWORK} && npm run local -- up`, exitCode: 2,
    });
  }
  const create = run("docker", ["network", "create", "--driver", "bridge", "-o", `${option}=127.0.0.1`, NETWORK]);
  if (create.status !== 0) throw new LocalError(`Could not create Docker network ${NETWORK}.`, { details: String(create.stderr ?? "").trim().split("\n").slice(-2), exitCode: 2 });
  return "created";
}

// ---------------------------------------------------------------- keys

/** `supabase status -o env` for the workdir, cached by the config and key it was computed from. */
export async function readStack({ repoDir, paths, useCache = true, runSupabase: supabase = runSupabase }) {
  if (!existsSync(paths.shared.configFile) || !signingKeyIsValid(paths)) {
    throw new LocalError("The local stack has not been set up by this tool on this machine.", { fix: "npm run local -- up" });
  }
  const signingKeysText = readFileSync(paths.shared.signingKeysFile, "utf8");
  const fingerprint = sha256(`${readFileSync(paths.shared.configFile, "utf8")}\n${signingKeysText}`);
  const cached = useCache ? readJsonIfExists(paths.shared.statusCacheFile) : null;
  let values = cached?.fingerprint === fingerprint ? cached.values : null;
  if (!values) {
    const result = await supabase(["status", "-o", "env", "--workdir", paths.shared.workdir], { repoDir, timeoutMs: 60_000 });
    if (result.status !== 0) throw new LocalError("The local Supabase stack is not running.", { fix: "npm run local -- up" });
    values = parseStatusEnv(result.stdout);
    writePrivateFile(paths.shared.statusCacheFile, `${JSON.stringify({ fingerprint, values })}\n`);
  }
  return stackFromStatus(values, { signingKeysText, workdir: paths.shared.workdir, dbContainer: DB_CONTAINER });
}

/**
 * What PostgREST says to the workdir's service key: 200 accepted, 401/403 rejected (the
 * stack runs another key configuration), 0 no answer, anything else not ready yet.
 */
export async function probeKeyStatus(stack, { fetchImpl = fetch, timeoutMs = 4_000 } = {}) {
  assertLocalStack(stack);
  try {
    const response = await fetchImpl(`${stack.apiUrl}/rest/v1/`, {
      headers: { apikey: stack.serviceRoleKey, authorization: `Bearer ${stack.serviceRoleKey}` }, signal: AbortSignal.timeout(timeoutMs),
    });
    return response.status;
  } catch { return 0; }
}

/** Does the running stack accept the workdir's service key? */
export async function probeKeys(stack, options = {}) {
  return (await probeKeyStatus(stack, options)) === 200;
}

/** `rejected` for a definite no from the stack; `unavailable` while it cannot answer yet. Pure. */
export function classifyKeyProbe(status) {
  if (status === 200) return "ok";
  if (status === 401 || status === 403) return "rejected";
  return "unavailable";
}

/**
 * Whether the stack serves the workdir's keys and they are signed by the generated ES256 key.
 * Returns `{ ok, stack, reason }`; reason is ok | not-set-up | wrong-key | rejected | unavailable.
 * `waitMs` keeps probing while the stack cannot answer (PostgREST and Kong restart after a
 * `db reset` and answer a few seconds after their health checks pass); a rejection is final.
 */
export async function keysMatchRunningStack({
  repoDir, paths, waitMs = 0, probe = probeKeyStatus, read = readStack, pollMs = 500, now = () => Date.now(),
}) {
  let stack;
  try { stack = await read({ repoDir, paths }); } catch { return { ok: false, stack: null, reason: "not-set-up" }; }
  if (!serviceKeyUsesSigningKey(stack)) return { ok: false, stack, reason: "wrong-key" };
  const deadline = now() + waitMs;
  let refreshed = false;
  for (;;) {
    const verdict = classifyKeyProbe(await probe(stack));
    if (verdict === "ok") return { ok: true, stack, reason: "ok" };
    if (verdict === "rejected") {
      if (refreshed) return { ok: false, stack, reason: "rejected" };
      // The cache may describe an earlier start; ask the CLI once before deciding.
      refreshed = true;
      try { stack = await read({ repoDir, paths, useCache: false }); } catch { return { ok: false, stack: null, reason: "not-set-up" }; }
      if (!serviceKeyUsesSigningKey(stack)) return { ok: false, stack, reason: "wrong-key" };
      continue;
    }
    if (now() >= deadline) return { ok: false, stack, reason: "unavailable" };
    await sleep(pollMs);
  }
}

// ---------------------------------------------------------------- start, stop, reset

export async function waitHealthy({ run = defaultRun, timeoutMs = 120_000, onTick = () => {} } = {}) {
  const deadline = Date.now() + timeoutMs;
  let observed = observeContainers({ run });
  while (observed.state === "unhealthy" && Date.now() < deadline) {
    onTick(observed);
    await sleep(1_000);
    observed = observeContainers({ run });
  }
  return observed;
}

function startFailure(result, paths) {
  const logFile = join(paths.shared.dir, "start.log");
  writePrivateFile(logFile, `${result.stdout}\n${result.stderr}`);
  let diagnostics = { category: "unclassified" };
  try { diagnostics = classifyRehearsalOutput(`${result.stdout}\n${result.stderr}`, Math.min(Math.max(result.status, 0), 255), "start"); } catch { /* keep default */ }
  return new LocalError(`supabase start failed (exit ${result.status}, ${diagnostics.category}).`, {
    details: [`signals: ${(diagnostics.signals ?? []).join(", ") || "none"}`, `full output (may hold local keys, mode 0600): ${logFile}`, `proxy log: ${paths.shared.proxyLog}`],
    fix: "npm run local -- down && npm run local -- up",
  });
}

/** Remove the project's containers and keep its volumes. Works on a running or a half-dead stack. */
export async function stopStack({ repoDir, paths, dockerHost }) {
  if (!existsSync(paths.shared.configFile)) await prepareWorkdir({ repoDir, paths, writeConfig: true });
  const result = await runSupabase(["stop", "--workdir", paths.shared.workdir], { repoDir, dockerHost, timeoutMs: 180_000 });
  const left = listProjectContainers();
  if (left.length > 0) {
    throw new LocalError(`supabase stop left ${left.length} project container(s) behind (exit ${result.status}).`, {
      details: left, fix: `docker rm -f ${left.join(" ")}   # these are Cadence's own containers; volumes are kept`,
    });
  }
}

/** Start the stack through the proxy with the fixed exclude list, then wait for health. */
export async function startStack({ repoDir, paths, dockerHost, onTick }) {
  ensureNetwork();
  const result = await runSupabase([
    "start", "--workdir", paths.shared.workdir, "--network-id", NETWORK, "--exclude", EXCLUDED_SERVICES,
  ], { repoDir, dockerHost, timeoutMs: 900_000 });
  if (result.status !== 0) throw startFailure(result, paths);
  rmSync(join(paths.shared.dir, "start.log"), { force: true });
  rmSync(paths.shared.statusCacheFile, { force: true });
  const observed = await waitHealthy({ onTick });
  if (observed.state !== "running") throw unhealthyError(observed);
  recordStack(paths, { startedAt: new Date().toISOString(), startedFrom: repoDir });
  return observed;
}

export function unhealthyError(observed, { exitCode = 1 } = {}) {
  const details = [];
  for (const key of ["missing", "stopped", "unhealthy", "extra", "wrongNetwork", "wrongImage", "exposed"]) {
    if (observed[key].length > 0) details.push(`${key}: ${observed[key].join(", ")}`);
  }
  return new LocalError(`The local stack is ${observed.state}.`, { details, exitCode, fix: "npm run local -- up   # or, if it keeps failing: npm run local -- down && npm run local -- up" });
}

/** `db reset`: replay every migration of this worktree, then seed.sql. Needs the proxy. */
export async function resetDatabase({ repoDir, paths, dockerHost }) {
  const { local } = await prepareWorkdir({ repoDir, paths, writeConfig: false });
  const result = await runSupabase(["db", "reset", "--local", "--workdir", paths.shared.workdir, "--network-id", NETWORK], { repoDir, dockerHost, timeoutMs: 900_000 });
  if (result.status !== 0) {
    const logFile = join(paths.shared.dir, "reset.log");
    writePrivateFile(logFile, `${result.stdout}\n${result.stderr}`);
    throw new LocalError(`supabase db reset failed (exit ${result.status}); a migration or seed.sql probably does not apply.`, {
      details: [...failureLines(result), `full output: ${logFile}`], fix: "fix the migration named above, then: npm run local -- reset",
    });
  }
  const observed = await waitHealthy({});
  if (observed.state !== "running") throw unhealthyError(observed);
  recordStack(paths, { applied: Object.fromEntries(local.map((entry) => [entry.version, entry.hash])), resetAt: new Date().toISOString(), resetFrom: repoDir });
  return { migrations: local.length };
}

/** The lines of CLI output that name the failing statement. Migration SQL is repository content, not a secret. */
function failureLines(result) {
  const lines = `${result.stdout}\n${result.stderr}`.split("\n").map((line) => line.trimEnd()).filter(Boolean);
  const start = lines.findIndex((line) => /ERROR|error:|failed|SQLSTATE/i.test(line));
  return (start === -1 ? lines.slice(-6) : lines.slice(Math.max(0, start - 1), start + 8)).map((line) => line.slice(0, 300));
}

/**
 * Why `migration up` failed, and the fix: almost always `reset`. A migration that already
 * ran here under another branch's history, or that is not written to be re-runnable,
 * fails on objects that already exist (SQLSTATE 42710, 42P07, 42P06, 42723, 42701); a
 * replay from an empty database is the honest way to get this worktree's schema.
 */
export function pendingMigrationFailure(result, pending = []) {
  const text = `${result.stdout ?? ""}\n${result.stderr ?? ""}`;
  const exists = /already exists|SQLSTATE (?:42710|42P07|42P06|42723|42701)/i.test(text);
  return new LocalError(
    `Applying ${pending.length === 1 ? "the pending migration" : `${pending.length} pending migrations`} on top of the local database failed (supabase migration up, exit ${result.status})${exists ? ": it creates something the database already has, so it cannot run on top of the current data" : ""}.`,
    {
      details: [...(pending.length ? [`pending: ${pending.join(", ")}`] : []), ...failureLines(result)],
      fix: `npm run local -- reset   # replays every migration of this worktree into an empty database and re-seeds (wipes every session's local data)${exists ? "" : "; if reset fails on the same migration, fix that migration first"}`,
    },
  );
}

/** Apply only this worktree's pending migrations. Data is kept. */
export async function applyPendingMigrations({ repoDir, paths, pending }) {
  const { local } = await prepareWorkdir({ repoDir, paths, writeConfig: false });
  const result = await runSupabase(["migration", "up", "--local", "--workdir", paths.shared.workdir], { repoDir, timeoutMs: 600_000 });
  if (result.status !== 0) throw pendingMigrationFailure(result, pending);
  const hashes = Object.fromEntries(local.filter((entry) => pending.includes(entry.version)).map((entry) => [entry.version, entry.hash]));
  recordStack(paths, { applied: { ...readRecordedMigrations(paths), ...hashes } });
  return pending.length;
}

// ---------------------------------------------------------------- for the other tools

/**
 * The running local stack, or a LocalError that says what is wrong and the command that
 * fixes it. Read-only and fast (no proxy, no CLI when the key cache is warm). Checks:
 * seven containers healthy, loopback bindings only, keys match and use the signing key.
 * `drift: "error"` also requires the migrations to match this worktree ("warn" returns it).
 */
export async function requireLocalStack({ repoDir, paths = statePaths({ repoDir }), drift = "warn", waitMs = 5_000 } = {}) {
  const containers = observeContainers();
  if (containers.state !== "running") throw unhealthyError(containers, { exitCode: 2 });
  const keys = await keysMatchRunningStack({ repoDir, paths, waitMs });
  if (!keys.ok) {
    throw keys.reason === "unavailable"
      ? new LocalError("The local stack is running but its API does not answer yet.", { fix: "npm run local -- up", exitCode: 2 })
      : new LocalError("The local stack is running without this tool's signing key, so its keys do not match.", { fix: "npm run local -- up", exitCode: 2 });
  }
  const facts = readDatabaseFacts();
  const migrations = readDrift({ repoDir, paths, facts });
  if (drift === "error" && !migrations.inSync) {
    if (migrations.state === "pending") {
      throw new LocalError(`This worktree has ${migrations.pending.length} migration(s) the local database lacks.`, { details: migrations.pending, fix: "npm run local -- up", exitCode: 2 });
    }
    throw Object.assign(driftError(migrations), { exitCode: 2 });
  }
  return Object.assign(keys.stack, { drift: migrations, seededEmails: facts.seeded });
}
