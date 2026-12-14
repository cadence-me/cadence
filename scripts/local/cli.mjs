#!/usr/bin/env node
// `npm run local -- <command>`: a safe, seeded, drift-checked local Supabase stack and a
// provably-local environment for this worktree's code.
//
//   npm run local -- up                     start or repair the stack, apply pending migrations, seed
//   npm run local -- status [--json]        one screen: health, ports, keys, drift, accounts (alias: doctor)
//   npm run local -- env [--port N]         write .local/cadence-local/app.env; print names, never values
//   npm run local -- seed [--account S] [--fresh] [--scenario history|empty|year|year-2x-history|year-2x-behaviors]
//   npm run local -- exec -- <command...>   run a command with the local environment
//   npm run local -- psql [args...]         psql inside the local database container
//   npm run local -- rehearse               the CI database gate, locally (resets the database)
//   npm run local -- reset                  replay this worktree's migrations and re-seed
//   npm run local -- down                   stop the stack; volumes are kept
//
// Exit codes: 0 ok, 1 a check failed, 2 usage or environment problem. `exec` and `psql`
// return their command's own exit code. Every failure prints what is wrong and the
// command that fixes it. Never reads a value from .env.local; never touches a database
// that is not on 127.0.0.1.
import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { NETWORK } from "../supabase-docker-proxy.mjs";
import { checkIntegrationReport, INTEGRATION_TESTS_PATH, parseIntegrationAllowlist } from "../supabase-rehearsal-diagnostics.mjs";
import { appEnvFileIsFresh, createLocalAppEnv, DEFAULT_APP_PORT, NODE_ENVS, readAppEnvFile, writeAppEnvFile } from "./env.mjs";
import { DEFAULT_SEED_ACCOUNTS, missingSeedAccounts, runSeed, SEED_PASSWORD, SEED_SCENARIOS, seedAccountEmail } from "./seed.mjs";
import {
  activeChildren, applyPendingMigrations, DB_CONTAINER, driftError, hostCapabilities, keysMatchRunningStack, LOCAL_DB_PORT,
  localDockerHost, observeContainers, planUp, prepareWorkdir, readDatabaseFacts, readDrift, requireLocalStack, resetDatabase, signalChild, startStack,
  stopStack, stopStrayProxy, unhealthyError, waitHealthy, whichOnPath, withProxy, workdirConfigMatches,
} from "./stack.mjs";
import {
  describeLock, ensurePrivateDir, hostEnv, LOCK_TOKEN_ENV, LOCK_WAIT_ENV, LocalError, lockDecision, readLock, repoRoot, statePaths, withLock,
} from "./state.mjs";

export const COMMANDS = Object.freeze(["up", "status", "doctor", "env", "seed", "exec", "psql", "rehearse", "reset", "down", "help"]);
const SHIM_DIR = join(fileURLToPath(new URL(".", import.meta.url)), "bin");
/** Host variables this file sets for a child (see hostEnv in state.mjs: not app configuration). */
const PATH_ENV = "PATH";
const DOCKER_HOST_ENV = "DOCKER_HOST";
const LOCAL_DB_URL = `postgresql://postgres:postgres@127.0.0.1:${LOCAL_DB_PORT}/postgres`;
/** The local smokes the rehearsal runs. CI runs the first two; the rest pass on a healthy stack and cost about a second each. */
export const REHEARSAL_SMOKES = Object.freeze([
  "smoke:rls:local", "smoke:account-sync:local", "smoke:push-cap:local", "smoke:launch-rate-limit:local", "smoke:schedule-integrity:local",
]);

const USAGE = `Usage: npm run local -- <command> [options]

  up                      Start or repair the local Supabase stack (loopback only, ES256 signing
                          key), apply this worktree's pending migrations, make sure the seeded
                          accounts exist and write the env file. Safe to run at any time.
  status [--json]         Health on one screen. Exit 0 when healthy, 1 when not. Alias: doctor.
  env [--port N] [--json] Build and prove the local app environment, write
                          .local/cadence-local/app.env (mode 0600) and print key names with a
                          class (blank | local | loopback-url). Values are never printed.
  seed [--account <slug>] [--fresh] [--scenario history|empty|year|...]
                          Create or converge cadence-local-<slug>@example.invalid through the
                          product's own services. Prints JSON.
  exec [--port N] [--] <command...>
                          Run a command with the local environment.
  psql [psql args...]     psql inside the local database container.
  rehearse                The CI database gate on this machine: reset, exact migration match,
                          SQL fixtures, smokes, contract test, integration tests. Resets the
                          shared local database, then re-seeds.
  reset                   db reset (replays this worktree's migrations) and re-seed.
  down                    Stop the stack and the Docker proxy. Volumes are kept.

Run "npm run local -- <command> --help" for one command.

Exit codes: 0 ok, 1 a check failed, 2 usage or environment problem. exec and psql exit
with their command's code.
  - Stack not up, or its keys do not match: status 1; env, seed, exec 2 (fix: up).
  - Lock busy longer than ${LOCK_WAIT_ENV} (default 300) because another session
    runs up, reset, seed or rehearse: 2 (wait, then run it again).
  - Migrations differ from this worktree's (drift): status 1; up applies pending ones or
    exits 1 naming the fix (reset); env and exec warn on stderr and go on (keys do not
    depend on migrations, but a test may fail for that reason); seed, local:see and
    local:mcp refuse with 2, because they write product data.`;

const HELP = {
  up: `Usage: npm run local -- up [--port N] [--no-seed]

From any state (never started, stale exited containers, running with another configuration,
healthy) to: seven containers healthy on 127.0.0.1 only, started with a generated ES256
signing key, migrations equal to this worktree's, accounts "${DEFAULT_SEED_ACCOUNTS.join('" and "')}" seeded.

  --port N    App port recorded in the env file (default: the file's port, else ${DEFAULT_APP_PORT}).
  --no-seed   Do not create missing seeded accounts.

Pending migrations of this worktree are applied. If one cannot be applied on top of the
current data (it creates something that already exists), or the database holds migrations
this worktree does not have, or one that changed after it was applied, nothing is changed
and the command exits 1 with the list; the fix is "npm run local -- reset".
The stack is shared by every worktree on this machine; a lock keeps two sessions from
starting or resetting at once (wait limit: CADENCE_LOCAL_LOCK_WAIT_SECONDS, default 300).`,
  status: `Usage: npm run local -- status [--json]     (alias: doctor)

Read-only. Shows containers and health, port bindings, whether the signing-key configuration
is on and its keys match the running stack, migration drift against this worktree, seeded
accounts, the lock holder, whether the env file is fresh, and what this machine lacks
(host psql, cargo, Chrome). Exit 0 healthy, 1 not, 2 when Docker cannot be reached.`,
  doctor: "Alias of status. Run: npm run local -- status --help",
  env: `Usage: npm run local -- env [--port N] [--json]

Builds the environment for app and product code against the local stack, proves it by
loading it through @next/env the way Next does, writes .local/cadence-local/app.env
(mode 0600) and prints each key NAME with its class:
  blank          set to "" so a value in .env.local can never load
  local          a value of the local stack or a local flag
  loopback-url   a URL on 127.0.0.1 or localhost
Values are never printed. --port sets NEXT_PUBLIC_SITE_URL (http://localhost:N, default ${DEFAULT_APP_PORT}).
The proof loads the dotenv files in development, production and test mode. Migration drift
does not change keys, so env only warns about it (exit 0).
Load the file with: set -a; . .local/cadence-local/app.env; set +a
or skip the file: npm run local -- exec -- <command>`,
  seed: `Usage: npm run local -- seed [--account <slug>] [--fresh] [--scenario <name>]

Creates or converges one local account and prints JSON (email, password, userId, counts,
sample Occurrence ids).

  --account <slug>   cadence-local-<slug>@example.invalid (default: main)
  --scenario         history (default): one Behavior per schedule kind, a routine with three
                     sub-behaviors, ten days of backdated Occurrences (Completed, Not Completed,
                     unresolved), notes, a move when today still allows one, a Period around
                     today, day notes, profile time zone America/New_York, AI features question
                     answered. empty: the account only.
                     year: history grown to a year of use (20 Behaviors, about 17,700 synced
                     rows; the delta sync benchmark's fixture, several minutes).
                     year-2x-history: the same over two years. year-2x-behaviors: one year,
                     40 Behaviors, each edited every week. The JSON adds the synced rows per kind.
  --fresh            Delete the account and create it again.

Password of every seeded account (local stack only): ${SEED_PASSWORD}
Rerunning converges and never duplicates; statuses changed since the first run are kept.`,
  exec: `Usage: npm run local -- exec [--port N] [--] <command> [args...]

Runs the command with the local environment: the app environment (see "env"), SUPABASE_WORKDIR
so "supabase status" yields the running stack's keys, the CADENCE_LOCAL_* variables the
integration tests read, and scripts/local/bin on PATH when this machine has no psql.
Variables you export pass through, except: names a dotenv file or .env.example lists,
names that look like credentials, NODE_OPTIONS and other preload or loader settings, PG*
connection settings, DOCKER_HOST and DOCKER_CONTEXT (children get this machine's daemon),
and any value that names another host. To force one: exec -- env NAME=value <command>.
NODE_ENV is left for the command to choose unless you set it. Migration drift is reported
on stderr and the command still runs.

  npm run local -- exec -- npm run smoke:rls:local
  CADENCE_SUPABASE_CONTRACT=1 npm run local -- exec -- npx vitest run tests/behavior-store-supabase.contract.test.ts

Exits with the command's exit code.`,
  psql: `Usage: npm run local -- psql [psql args...]

Runs psql inside ${DB_CONTAINER} as postgres, and reaches nothing but the local
stack: 127.0.0.1:${LOCAL_DB_PORT}. Accepts a loopback connection URL or key=value string,
-f FILE (streamed over stdin), piped stdin and PG* variables.

  npm run local -- psql -At -c 'select count(*) from auth.users'
  npm run local -- psql -v ON_ERROR_STOP=1 -f tests/sql/ticket-060-schedule-integrity-smoke.sql
  echo 'select now()' | npm run --silent local -- psql -X -At

Refused with exit 2, before Docker is called: any other host or port in -h/-p/-d (in every
form psql accepts), a URL or connection string (including ?host= and service=), PGHOST,
PGHOSTADDR, PGPORT, PGSERVICE, and a \\c or \\connect with an argument in -c, -f files or
piped stdin. psql runs inside the container, which can reach the network, which is why
these are checked; an interactive session is not filtered. Docker must be this machine's.
psql's own help: npm run local -- psql -- --help
Exits with psql's exit code.`,
  rehearse: `Usage: npm run local -- rehearse [--keep-going]

The local equivalent of scripts/supabase-rehearsal.sh (CI only): db reset, exact match of
applied and tracked migration versions, every tests/sql/*.sql fixture, the local smokes,
the authenticated BehaviorStore contract and the database-backed integration test files in
scripts/supabase-rehearsal-integration-tests.json. One line per phase with seconds.
It RESETS the shared local database (every session's local data), holds the lock while it
runs (about 75-80 seconds on a warm stack) and re-seeds at the end. Exit 0 when every
phase passed, 1 when one failed.

  --keep-going   Run the remaining test phases after one fails (default: stop at the first).`,
  reset: `Usage: npm run local -- reset [--no-seed]

Replays every migration of this worktree into an empty local database, then seeds the
accounts again. Wipes every session's local data; holds the lock while it runs.`,
  down: `Usage: npm run local -- down

Stops and removes the project's containers through the Docker proxy and stops the proxy.
The database and storage volumes are kept; "npm run local -- up" brings the data back.`,
};

const out = (line = "") => process.stdout.write(`${line}\n`);
const note = (line) => process.stderr.write(`${line}\n`);
const seconds = (since) => ((Date.now() - since) / 1000).toFixed(1);
const which = (name, options = {}) => whichOnPath(name, options);

function usageError(message, command = null) {
  return new LocalError(message, { exitCode: 2, fix: `npm run local -- ${command ?? ""}${command ? " " : ""}--help` });
}

function parsePort(value, command) {
  if (value === undefined) return null;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw usageError(`--port must be 1-65535, not ${JSON.stringify(value)}.`, command);
  return port;
}

/** Split argv into a command and its parsed options. Pure. */
export function parseCommand(argv) {
  const [command, ...rest] = argv;
  if (command === undefined) return { command: "help", options: { missing: true }, rest: [] };
  if (command === "help" || command === "--help" || command === "-h") return { command: "help", options: {}, rest: [] };
  if (!COMMANDS.includes(command)) throw usageError(`Unknown command ${JSON.stringify(command)}.`);
  const name = command === "doctor" ? "status" : command;
  if (name === "psql") {
    // `--help` alone is ours; everything else, and anything after a leading `--`, is psql's.
    if (rest.length === 1 && rest[0] === "--help") return { command: name, options: { help: true }, rest: [] };
    return { command: name, options: {}, rest: rest[0] === "--" ? rest.slice(1) : rest };
  }
  if (name === "exec") {
    // Options end at the first word that is not one of ours, so the command's own flags are untouched.
    const options = {};
    let index = 0;
    while (index < rest.length) {
      if (rest[index] === "--") { index += 1; break; }
      if (rest[index] === "--help" || rest[index] === "-h") { options.help = true; index += 1; continue; }
      if (rest[index] === "--port") { options.port = parsePort(rest[index + 1], name); index += 2; continue; }
      if (rest[index].startsWith("--port=")) { options.port = parsePort(rest[index].slice(7), name); index += 1; continue; }
      break;
    }
    return { command: name, options, rest: rest.slice(index) };
  }
  const specs = {
    up: { port: { type: "string" }, "no-seed": { type: "boolean" } },
    status: { json: { type: "boolean" } },
    env: { port: { type: "string" }, json: { type: "boolean" } },
    seed: { account: { type: "string" }, fresh: { type: "boolean" }, scenario: { type: "string" } },
    rehearse: { "keep-going": { type: "boolean" } },
    reset: { "no-seed": { type: "boolean" } },
    down: {},
  };
  let parsed;
  try {
    parsed = parseArgs({ args: rest, options: { ...specs[name], help: { type: "boolean", short: "h" } }, allowPositionals: false, strict: true });
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error), name);
  }
  const options = { ...parsed.values };
  if ("port" in options) options.port = parsePort(options.port, name);
  if (name === "seed") {
    if (options.account !== undefined) seedAccountEmail(options.account);
    if (options.scenario !== undefined && !SEED_SCENARIOS.includes(options.scenario)) {
      throw usageError(`--scenario must be one of ${SEED_SCENARIOS.join(", ")}, not ${JSON.stringify(options.scenario)}.`, name);
    }
  }
  return { command: name, options, rest: [] };
}

// ---------------------------------------------------------------- observation

/** Everything `status` shows and `up` decides from. Read-only; no proxy, no lock. */
export async function observe({ repoDir, paths = statePaths({ repoDir }), accounts = DEFAULT_SEED_ACCOUNTS } = {}) {
  const containers = observeContainers();
  const lock = readLock(paths.shared.lockFile);
  const result = {
    repoDir, containers, keys: { ok: false }, stack: null, facts: null, drift: null, missingAccounts: [...accounts],
    lock: lockDecision(lock) === "held" ? lock : null,
    configMatchesWorktree: existsSync(paths.shared.configFile) ? workdirConfigMatches({ repoDir, paths }) : null,
    envFile: { path: paths.worktree.appEnvFile, exists: existsSync(paths.worktree.appEnvFile), fresh: false, port: null },
  };
  if (containers.state === "running") {
    const keys = await keysMatchRunningStack({ repoDir, paths });
    result.keys = { ok: keys.ok, reason: keys.reason };
    result.stack = keys.ok ? keys.stack : null;
    try {
      result.facts = readDatabaseFacts();
      result.drift = readDrift({ repoDir, paths, facts: result.facts });
      result.missingAccounts = missingSeedAccounts(accounts, result.facts.seeded);
    } catch { /* the database is not answering; containers.state and the fix say so */ }
  }
  const envFile = readAppEnvFile(paths.worktree.appEnvFile);
  if (envFile) {
    result.envFile.port = envFile.port;
    result.envFile.fresh = result.stack !== null && appEnvFileIsFresh(envFile, result.stack);
  }
  result.healthy = containers.state === "running" && containers.loopbackOnly && result.keys.ok
    && result.drift?.inSync === true && result.missingAccounts.length === 0;
  return result;
}

function writeEnvFile({ repoDir, paths, stack, port }) {
  const built = createLocalAppEnv({ repoDir, stack, port, baseEnv: {} });
  writeAppEnvFile(paths.worktree.appEnvFile, { env: built.env, names: built.names, port });
  return built;
}

function ensureEnvFile({ repoDir, paths, stack, port = null, observed = null }) {
  const current = observed?.envFile ?? { fresh: false, port: readAppEnvFile(paths.worktree.appEnvFile)?.port ?? null };
  const wanted = port ?? current.port ?? DEFAULT_APP_PORT;
  if (current.fresh && current.port === wanted) return { port: wanted, written: false };
  writeEnvFile({ repoDir, paths, stack, port: wanted });
  return { port: wanted, written: true };
}

// ---------------------------------------------------------------- up, reset, down

/**
 * Containers up, loopback only, with this tool's signing key. Caller holds the lock.
 * Returns the stack description. Does not look at migrations or accounts.
 */
async function ensureStarted({ repoDir, paths, log }) {
  // A running stack gets time to answer: after a `db reset` its API restarts for a few seconds.
  const keysNow = async () => keysMatchRunningStack({ repoDir, paths, waitMs: 30_000 });
  let containers = observeContainers();
  let keys = containers.state === "running" ? await keysNow() : { ok: false, reason: null };
  let plan = planUp({ containerState: containers.state, keysMatch: keys.ok, keysReason: keys.reason });
  if (plan.actions.includes("wait")) {
    log("containers are still starting; waiting for their health checks");
    containers = await waitHealthy({ timeoutMs: 90_000 });
    if (containers.state === "running") {
      keys = await keysNow();
      plan = planUp({ containerState: "running", keysMatch: keys.ok, keysReason: keys.reason });
    } else plan = { actions: ["stop", "start"], reason: "containers did not become healthy" };
  }
  if (plan.actions.length > 0) {
    const started = Date.now();
    log(`${plan.actions.join(" + ")}: ${plan.reason}`);
    await prepareWorkdir({ repoDir, paths, writeConfig: true });
    await withProxy({ repoDir, paths }, async (dockerHost) => {
      if (plan.actions.includes("stop")) await stopStack({ repoDir, paths, dockerHost });
      await startStack({ repoDir, paths, dockerHost });
    });
    log(`stack started in ${seconds(started)}s`);
    keys = await keysNow();
  }
  if (keys.ok) return keys.stack;
  throw new LocalError(keys.reason === "unavailable"
    ? "The stack is running but its API did not answer within 30 seconds."
    : "The stack is running but does not accept its own service key signed with the local ES256 key.", {
    fix: "npm run local -- down && npm run local -- up",
  });
}

async function seedAccounts({ repoDir, stack, slugs, fresh = false, log }) {
  const reports = [];
  for (const slug of slugs) {
    const started = Date.now();
    const report = await runSeed({ repoDir, stack, slug, fresh });
    log(`seeded ${report.email} in ${seconds(started)}s (${report.counts.behaviors} Behaviors, ${report.counts.occurrences} Occurrences)`);
    reports.push(report);
  }
  return reports;
}

function summary(observed, { envPort, tookSeconds }) {
  return {
    healthy: observed.healthy,
    api: observed.stack?.apiUrl ?? null,
    database: observed.stack?.dbUrl ?? null,
    containers: observed.containers.total,
    migrations: observed.drift ? { applied: observed.drift.applied, state: observed.drift.state } : null,
    accounts: DEFAULT_SEED_ACCOUNTS.map(seedAccountEmail).filter((email) => observed.facts?.seeded.includes(email)),
    envFile: observed.envFile.path,
    envPort,
    seconds: tookSeconds,
  };
}

/**
 * One idempotent call from any state to a healthy, in-sync, seeded stack. Other tools may
 * import and call this; it returns `{ stack, summary }` and throws LocalError otherwise.
 */
export async function up({ repoDir = repoRoot(), port = null, seed = true, accounts = DEFAULT_SEED_ACCOUNTS, log = note } = {}) {
  const started = Date.now();
  const paths = statePaths({ repoDir });
  ensurePrivateDir(paths.worktree.dir);
  // Fast path: healthy, in sync and seeded. Read-only, no lock, no proxy.
  let observed = await observe({ repoDir, paths, accounts });
  const ready = (state) => state.containers.state === "running" && state.keys.ok && state.drift?.inSync === true && (!seed || state.missingAccounts.length === 0);
  if (!ready(observed)) {
    await withLock(paths, { command: "up", repoDir, onWait: (holder) => log(`waiting for the lock: ${describeLock(holder)}`) }, async () => {
      const stack = await ensureStarted({ repoDir, paths, log });
      const drift = readDrift({ repoDir, paths, facts: readDatabaseFacts() });
      if (drift.foreign.length > 0 || drift.changed.length > 0) throw driftError(drift);
      if (drift.pending.length > 0) {
        const applyStarted = Date.now();
        await applyPendingMigrations({ repoDir, paths, pending: drift.pending });
        log(`applied ${drift.pending.length} pending migration(s) in ${seconds(applyStarted)}s: ${drift.pending.join(", ")}`);
      }
      if (seed) {
        const missing = missingSeedAccounts(accounts, readDatabaseFacts().seeded);
        if (missing.length > 0) await seedAccounts({ repoDir, stack, slugs: missing, log });
      }
    });
    observed = await observe({ repoDir, paths, accounts });
    if (!ready(observed)) throw observed.containers.state === "running" ? new LocalError("The stack did not reach a healthy state.", { fix: "npm run local -- status" }) : unhealthyError(observed.containers);
  }
  const env = ensureEnvFile({ repoDir, paths, stack: observed.stack, port, observed });
  observed.envFile = { ...observed.envFile, exists: true, fresh: true, port: env.port };
  return { stack: observed.stack, observed, summary: summary(observed, { envPort: env.port, tookSeconds: Number(seconds(started)) }) };
}

function printUp({ observed, summary: info }, repoDir) {
  out(`local stack: healthy (${info.containers} containers, 127.0.0.1 only, ES256 signing key on) in ${info.seconds}s`);
  out(`api: ${info.api}   database: ${info.database}`);
  out(`migrations: ${info.migrations.applied} applied, in sync with this worktree`);
  out(`accounts: ${info.accounts.join(", ") || "none"}   (for the password, see: npm run local -- seed --help)`);
  out(`env file: ${relative(repoDir, info.envFile)} (port ${info.envPort}; names: npm run local -- env)`);
  if (observed.configMatchesWorktree === false) {
    out("note: the stack was started with another worktree's supabase/config.toml; to apply this one: npm run local -- down && npm run local -- up");
  }
  out("run anything against it: npm run local -- exec -- <command>");
}

export async function reset({ repoDir = repoRoot(), seed = true, log = note } = {}) {
  const paths = statePaths({ repoDir });
  ensurePrivateDir(paths.worktree.dir);
  const started = Date.now();
  return withLock(paths, { command: "reset", repoDir, onWait: (holder) => log(`waiting for the lock: ${describeLock(holder)}`) }, async () => {
    log("resetting the shared local database: every session's local data is wiped");
    await ensureStarted({ repoDir, paths, log });
    const resetStarted = Date.now();
    const { migrations } = await withProxy({ repoDir, paths }, (dockerHost) => resetDatabase({ repoDir, paths, dockerHost }));
    log(`replayed ${migrations} migrations in ${seconds(resetStarted)}s`);
    const stack = await ensureStarted({ repoDir, paths, log });
    if (seed) await seedAccounts({ repoDir, stack, slugs: DEFAULT_SEED_ACCOUNTS, log });
    const env = ensureEnvFile({ repoDir, paths, stack });
    return { migrations, seeded: seed ? DEFAULT_SEED_ACCOUNTS.map(seedAccountEmail) : [], envPort: env.port, seconds: Number(seconds(started)) };
  });
}

export async function down({ repoDir = repoRoot(), log = note } = {}) {
  const paths = statePaths({ repoDir });
  return withLock(paths, { command: "down", repoDir, onWait: (holder) => log(`waiting for the lock: ${describeLock(holder)}`) }, async () => {
    const containers = observeContainers();
    if (containers.total === 0) { stopStrayProxy(paths); return { stopped: 0 }; }
    await withProxy({ repoDir, paths }, (dockerHost) => stopStack({ repoDir, paths, dockerHost }));
    stopStrayProxy(paths);
    return { stopped: containers.total };
  });
}

// ---------------------------------------------------------------- status

export function statusRows(observed, capabilities) {
  const rows = [];
  const add = (level, label, text) => rows.push({ level, label, text });
  const c = observed.containers;
  const problems = ["missing", "stopped", "unhealthy", "extra", "wrongNetwork", "wrongImage"].filter((key) => c[key].length > 0).map((key) => `${key}: ${c[key].join(", ")}`);
  add(c.state === "running" ? "ok" : "FAIL", "containers", c.state === "running" ? `${c.total} running and healthy on network ${NETWORK}` : `${c.state}${problems.length ? ` (${problems.join("; ")})` : ""}`);
  const ports = c.containers.flatMap((container) => container.ports);
  if (c.total > 0 && c.stopped.length === c.total) add("note", "ports", "n/a while the containers are stopped");
  else if (c.total > 0) add(c.loopbackOnly ? "ok" : "FAIL", "ports", c.loopbackOnly ? `loopback only: ${ports.join(", ")}` : `NOT loopback only: ${c.exposed.join("; ")}`);
  if (c.state === "running") {
    add(observed.keys.ok ? "ok" : "FAIL", "signing key", observed.keys.ok ? "on (ES256); the workdir's keys are accepted by the running stack"
      : observed.keys.reason === "unavailable" ? "unknown: the API does not answer yet (a reset or start may be in progress)"
        : "off or different: the stack was not started by this tool, so MCP calls and signing-key tests fail");
    const d = observed.drift;
    if (!d) add("FAIL", "migrations", "the database did not answer");
    else if (d.inSync) add("ok", "migrations", `${d.applied} applied, in sync with this worktree`);
    else {
      const parts = [];
      if (d.pending.length) parts.push(`${d.pending.length} pending here (${d.pending.join(", ")})`);
      if (d.foreign.length) parts.push(`${d.foreign.length} applied but not in this worktree (${d.foreign.join(", ")})`);
      if (d.changed.length) parts.push(`${d.changed.length} changed since applied (${d.changed.join(", ")})`);
      add("FAIL", "migrations", parts.join("; "));
    }
    const present = DEFAULT_SEED_ACCOUNTS.filter((slug) => !observed.missingAccounts.includes(slug)).map(seedAccountEmail);
    add(observed.missingAccounts.length === 0 ? "ok" : "FAIL", "accounts", observed.missingAccounts.length === 0 ? present.join(", ") : `missing: ${observed.missingAccounts.map(seedAccountEmail).join(", ")}`);
    if (observed.configMatchesWorktree === false) add("note", "config", "started with another worktree's supabase/config.toml (apply this one: npm run local -- down && npm run local -- up)");
  }
  add(observed.lock ? "note" : "ok", "lock", observed.lock ? `held by ${describeLock(observed.lock)}` : "free");
  const e = observed.envFile;
  const envFile = relative(observed.repoDir, e.path);
  add(e.fresh ? "ok" : "note", "env file", e.fresh ? `${envFile} is fresh (port ${e.port})`
    : !observed.stack ? `${e.exists ? `${envFile} cannot be checked` : "not written"} while the stack is not up (npm run local -- up writes it)`
      : e.exists ? `${envFile} is stale (npm run local -- env)` : "not written yet (npm run local -- env)");
  for (const key of ["node", "docker", "psql", "cargo", "chrome"]) add(key === "node" && !capabilities.node.ok ? "FAIL" : "note", key, capabilities[key].note);
  return rows;
}

/** The single command that repairs what `status` found. */
export function statusFix(observed) {
  if (observed.healthy) return null;
  if (observed.drift && (observed.drift.foreign.length > 0 || observed.drift.changed.length > 0)) return "npm run local -- reset   # wipes every session's local data";
  return "npm run local -- up";
}

async function commandStatus({ repoDir, options }) {
  const paths = statePaths({ repoDir });
  const observed = await observe({ repoDir, paths });
  const capabilities = hostCapabilities({ which, shimDir: SHIM_DIR });
  const fix = statusFix(observed);
  if (options.json) {
    out(JSON.stringify({
      healthy: observed.healthy, worktree: repoDir, containers: observed.containers, signingKey: observed.keys.ok, keys: observed.keys.reason ?? null,
      api: observed.stack?.apiUrl ?? null, database: observed.stack?.dbUrl ?? null, migrations: observed.drift,
      accounts: { present: observed.facts?.seeded ?? [], missing: observed.missingAccounts.map(seedAccountEmail) },
      lock: observed.lock ? { pid: observed.lock.pid, command: observed.lock.command, repoDir: observed.lock.repoDir, since: observed.lock.since } : null,
      configMatchesWorktree: observed.configMatchesWorktree, envFile: observed.envFile, capabilities, fix,
    }, null, 1));
  } else {
    out(`Cadence local stack for ${repoDir}`);
    for (const row of statusRows(observed, capabilities)) out(`  ${row.level.padEnd(5)} ${row.label.padEnd(12)} ${row.text}`);
    out(observed.healthy ? "healthy" : `NOT healthy. Fix: ${fix}`);
  }
  return observed.healthy ? 0 : 1;
}

// ---------------------------------------------------------------- env, seed, exec, psql

async function commandEnv({ repoDir, options }) {
  const paths = statePaths({ repoDir });
  const stack = await requireLocalStack({ repoDir, paths });
  warnDrift(stack.drift);
  const port = options.port ?? readAppEnvFile(paths.worktree.appEnvFile)?.port ?? DEFAULT_APP_PORT;
  const built = writeEnvFile({ repoDir, paths, stack, port });
  const counts = { blank: 0, local: 0, "loopback-url": 0 };
  for (const entry of built.classes) counts[entry.class] += 1;
  if (options.json) {
    out(JSON.stringify({ file: paths.worktree.appEnvFile, port, dotenvFilesNextLoads: built.proof.files, counts, keys: built.classes }, null, 1));
    return 0;
  }
  for (const entry of built.classes) out(`${entry.name}=${entry.class}`);
  out(`# ${built.classes.length} keys: ${counts.blank} blank, ${counts.local} local, ${counts["loopback-url"]} loopback-url`);
  out(`# proved through @next/env: ${built.proof.files.length ? built.proof.files.join(", ") : "no dotenv file"} loaded, no value from it survives, no URL leaves this machine`);
  out(`# wrote ${relative(repoDir, paths.worktree.appEnvFile)} (mode 0600, port ${port})`);
  return 0;
}

async function commandSeed({ repoDir, options }) {
  const paths = statePaths({ repoDir });
  const report = await withLock(paths, { command: "seed", repoDir, onWait: (holder) => note(`waiting for the lock: ${describeLock(holder)}`) }, async () => {
    const stack = await requireLocalStack({ repoDir, paths, drift: "error" });
    return runSeed({ repoDir, stack, slug: options.account ?? "main", scenario: options.scenario ?? "history", fresh: options.fresh === true });
  });
  out(JSON.stringify(report, null, 1));
  return 0;
}

/** The one drift message env and exec print (stderr); they go on, unlike seed. */
export function driftWarning(drift) {
  if (!drift || drift.inSync) return null;
  return `local: warning: the database does not match this worktree's migrations (${drift.pending.length} pending, ${drift.foreign.length} foreign, ${drift.changed.length} changed); keys are unaffected, but tests may fail for that reason. Fix: ${drift.state === "pending" ? "npm run local -- up" : "npm run local -- reset"}`;
}

function warnDrift(drift) {
  const warning = driftWarning(drift);
  if (warning) note(warning);
}

/**
 * The environment `exec` gives a command. `stack` comes from requireLocalStack.
 * `dockerHost` is this machine's daemon (the caller's DOCKER_HOST/DOCKER_CONTEXT never pass).
 */
export function execEnvironment({ repoDir, stack, port, processEnv = process.env, dockerHost = localDockerHost() }) {
  const nodeEnv = NODE_ENVS.includes(processEnv.NODE_ENV) ? processEnv.NODE_ENV : null;
  const { env } = createLocalAppEnv({ repoDir, stack, port, baseEnv: processEnv, nodeEnv });
  const hostPsql = whichOnPath("psql", { env: processEnv, excludeDir: SHIM_DIR });
  if (!hostPsql) env[PATH_ENV] = [SHIM_DIR, ...String(hostEnv(PATH_ENV, env) ?? "").split(delimiter).filter((dir) => dir && dir !== SHIM_DIR)].join(delimiter);
  if (dockerHost) env[DOCKER_HOST_ENV] = dockerHost;
  if (processEnv[LOCK_TOKEN_ENV]) env[LOCK_TOKEN_ENV] = processEnv[LOCK_TOKEN_ENV];
  return env;
}

function runInherited(command, args, { env, cwd }) {
  return new Promise((done) => {
    const child = spawn(command, args, { env, cwd, stdio: "inherit" });
    activeChildren.add(child);
    child.once("error", (error) => {
      activeChildren.delete(child);
      note(`local: could not run ${command}: ${error.code === "ENOENT" ? "command not found" : error.message}`);
      done(error.code === "ENOENT" ? 127 : 126);
    });
    child.once("close", (status, signal) => { activeChildren.delete(child); done(status ?? (signal === "SIGINT" ? 130 : 143)); });
  });
}

async function commandExec({ repoDir, options, rest }) {
  if (rest.length === 0) throw usageError("exec needs a command.", "exec");
  const paths = statePaths({ repoDir });
  const stack = await requireLocalStack({ repoDir, paths });
  warnDrift(stack.drift);
  const port = options.port ?? readAppEnvFile(paths.worktree.appEnvFile)?.port ?? DEFAULT_APP_PORT;
  return runInherited(rest[0], rest.slice(1), { env: execEnvironment({ repoDir, stack, port }), cwd: process.cwd() });
}

/**
 * Names `psql` hands to the shim. The connection names (PGHOST, PGPORT, ...) are passed so
 * the shim can refuse them; it never forwards them into the container. Pure.
 */
export const PSQL_SHIM_ENV = Object.freeze([
  "PATH", "HOME", "TERM", "LANG", "LC_ALL", "XDG_STATE_HOME", "DOCKER_HOST", "DOCKER_CONTEXT", "CADENCE_LOCAL_SUPABASE_DB_CONTAINER",
  "PGHOST", "PGHOSTADDR", "PGPORT", "PGSERVICE", "PGSERVICEFILE", "PGDATABASE", "PGUSER", "PGPASSWORD",
  "PGOPTIONS", "PGCONNECT_TIMEOUT", "PGAPPNAME", "PGCLIENTENCODING", "PGTZ", "PGDATESTYLE",
]);

export function psqlShimEnv(processEnv = process.env) {
  return Object.fromEntries(PSQL_SHIM_ENV.filter((name) => hostEnv(name, processEnv)).map((name) => [name, hostEnv(name, processEnv)]));
}

async function commandPsql({ rest }) {
  // The shim refuses anything but the local database and says how to start it.
  return runInherited(join(SHIM_DIR, "psql"), rest, { env: psqlShimEnv(), cwd: process.cwd() });
}

// ---------------------------------------------------------------- rehearse

function runLogged(command, args, { env, cwd, logFile, timeoutMs }) {
  return new Promise((done) => {
    const fd = openSync(logFile, "w", 0o600);
    // Its own process group, so a signal or timeout also stops what it started (npm -> vitest -> workers).
    const child = spawn(command, args, { env, cwd, stdio: ["ignore", fd, fd], detached: true });
    closeSync(fd);
    child.cadenceGroup = true;
    activeChildren.add(child);
    const onExit = () => signalChild(child, "SIGKILL");
    process.once("exit", onExit);
    const timer = setTimeout(() => signalChild(child, "SIGKILL"), timeoutMs);
    const finish = (status) => { clearTimeout(timer); process.removeListener("exit", onExit); activeChildren.delete(child); done(status); };
    child.once("error", () => finish(127));
    child.once("close", (status, signal) => finish(status ?? (signal ? 124 : 1)));
  });
}

function logTail(logFile, lines = 25) {
  try { return readFileSync(logFile, "utf8").trimEnd().split("\n").slice(-lines); } catch { return []; }
}

/**
 * The CI database gate, on this machine. Resets the shared local database. Returns
 * `{ ok, phases: [{ name, ok, seconds, detail }] }`.
 */
export async function rehearse({ repoDir = repoRoot(), keepGoing = false, log = note, print = out } = {}) {
  const paths = statePaths({ repoDir });
  ensurePrivateDir(paths.worktree.dir);
  const logs = paths.worktree.rehearseDir;
  rmSync(logs, { recursive: true, force: true });
  mkdirSync(logs, { recursive: true, mode: 0o700 });
  const phases = [];
  const started = Date.now();
  let stop = false;
  const phase = async (name, work, { fatal = false } = {}) => {
    if (stop) { phases.push({ name, ok: false, skipped: true, seconds: 0, detail: "skipped after an earlier failure" }); print(`skip  ${name}`); return false; }
    const phaseStarted = Date.now();
    let ok = true;
    let detail = "";
    let lines = [];
    try { detail = (await work()) ?? ""; } catch (error) {
      ok = false;
      detail = error instanceof Error ? error.message : String(error);
      lines = error instanceof LocalError ? error.details : [];
    }
    const took = Number(seconds(phaseStarted));
    phases.push({ name, ok, seconds: took, detail });
    print(`${ok ? "ok  " : "FAIL"}  ${name.padEnd(44)} ${String(took).padStart(6)}s  ${detail}`);
    for (const line of lines) print(`        ${line}`);
    if (!ok && (fatal || !keepGoing)) stop = true;
    return ok;
  };
  const child = async (command, args, { env, name, timeoutMs = 600_000 }) => {
    const logFile = join(logs, `${name}.log`);
    const status = await runLogged(command, args, { env, cwd: repoDir, logFile, timeoutMs });
    if (status !== 0) throw new LocalError(`exit ${status}; log: ${relative(repoDir, logFile)}`, { details: logTail(logFile) });
  };

  await withLock(paths, { command: "rehearse", repoDir, onWait: (holder) => log(`waiting for the lock: ${describeLock(holder)}`) }, async (token) => {
    log("rehearse resets the shared local database: every session's local data is wiped, then the seeded accounts are recreated");
    let stack = null;
    let env = null;
    await phase("stack up (loopback, signing key)", async () => { stack = await ensureStarted({ repoDir, paths, log }); return `${observeContainers().total} containers`; }, { fatal: true });
    await phase("db reset: replay tracked migrations", async () => {
      const { migrations } = await withProxy({ repoDir, paths }, (dockerHost) => resetDatabase({ repoDir, paths, dockerHost }));
      stack = await ensureStarted({ repoDir, paths, log });
      env = { ...execEnvironment({ repoDir, stack, port: DEFAULT_APP_PORT }), [LOCK_TOKEN_ENV]: token };
      return `${migrations} migrations`;
    }, { fatal: true });
    await phase("exact migration version match", async () => {
      const facts = readDatabaseFacts();
      const drift = readDrift({ repoDir, paths, facts });
      if (!drift.inSync) throw driftError(drift);
      if (facts.users !== 0) throw new LocalError(`the reset database holds ${facts.users} auth user(s); it must be empty`);
      return `${drift.applied} applied = ${drift.local} tracked`;
    }, { fatal: true });
    await phase("rollback SQL fixtures (tests/sql/*.sql)", async () => {
      const psql = whichOnPath("psql", { excludeDir: SHIM_DIR }) ?? join(SHIM_DIR, "psql");
      const files = readdirSync(join(repoDir, "tests", "sql")).filter((file) => file.endsWith(".sql")).sort();
      const failed = [];
      for (const file of files) {
        const logFile = join(logs, `sql-${file}.log`);
        const status = await runLogged(psql, [LOCAL_DB_URL, "-X", "-v", "ON_ERROR_STOP=1", "-q", "-f", join("tests", "sql", file)], { env, cwd: repoDir, logFile, timeoutMs: 120_000 });
        if (status === 0) rmSync(logFile, { force: true }); else failed.push({ file, logFile });
      }
      if (failed.length > 0) {
        throw new LocalError(`${failed.length} of ${files.length} failed: ${failed.map((entry) => entry.file).join(", ")}`, {
          details: [...logTail(failed[0].logFile, 12), `logs: ${relative(repoDir, logs)}/sql-*.log`],
        });
      }
      return `${files.length} passed`;
    });
    for (const smoke of REHEARSAL_SMOKES) {
      await phase(`npm run ${smoke}`, () => child("npm", ["run", "--silent", smoke], { env, name: smoke.replaceAll(":", "-") }));
    }
    await phase("authenticated BehaviorStore contract", () => child("npx", ["vitest", "run", "tests/behavior-store-supabase.contract.test.ts"], {
      env: { ...env, CADENCE_SUPABASE_CONTRACT: "1" }, name: "contract",
    }));
    await phase("database-backed integration tests", async () => {
      const files = parseIntegrationAllowlist(JSON.parse(readFileSync(INTEGRATION_TESTS_PATH, "utf8"))).run;
      const reportFile = join(logs, "integration-report.json");
      const logFile = join(logs, "integration.log");
      const status = await runLogged("npx", [
        "vitest", "run", "--no-file-parallelism", "--reporter=default", "--reporter=json", `--outputFile.json=${reportFile}`, ...files,
      ], { env, cwd: repoDir, logFile, timeoutMs: 900_000 });
      let report = null;
      try { report = JSON.parse(readFileSync(reportFile, "utf8")); } catch { report = null; }
      const { problems } = checkIntegrationReport(report, files, repoDir);
      if (status !== 0 || problems.length > 0) {
        // The shared CI helper says "read the vitest output above"; here that output is in the log file.
        const details = problems.map((problem) => problem.replace("read the vitest output above", `read ${relative(repoDir, logFile)}`));
        throw new LocalError(`exit ${status}, ${problems.length} problem(s); log: ${relative(repoDir, logFile)}`, { details: details.length > 0 ? details : logTail(logFile) });
      }
      return `${files.length} files, none skipped`;
    });
    await phase("synthetic accounts cleaned up, stack healthy", async () => {
      const facts = readDatabaseFacts();
      if (facts.users !== 0) throw new LocalError(`${facts.users} auth user(s) were left behind by the phases above`);
      const containers = observeContainers();
      if (containers.state !== "running") throw unhealthyError(containers);
      return "0 users, 7 containers healthy";
    });
    if (stack) {
      try { await seedAccounts({ repoDir, stack, slugs: DEFAULT_SEED_ACCOUNTS, log }); ensureEnvFile({ repoDir, paths, stack }); }
      catch (error) { log(`re-seeding failed: ${error instanceof Error ? error.message : String(error)}. Fix: npm run local -- up`); }
    }
  });
  const failed = phases.filter((entry) => !entry.ok);
  print(failed.length === 0
    ? `rehearsal PASSED: ${phases.length} phases in ${seconds(started)}s; seeded accounts recreated`
    : `rehearsal FAILED: ${failed.filter((entry) => !entry.skipped).map((entry) => entry.name).join("; ")} (${seconds(started)}s). Logs: ${relative(repoDir, logs)}/`);
  return { ok: failed.length === 0, phases };
}

// ---------------------------------------------------------------- entry point

function printError(error) {
  if (error instanceof LocalError) {
    note(`local: ${error.message}`);
    for (const line of error.details ?? []) note(`  ${line}`);
    if (error.fix) note(`Fix: ${error.fix}`);
    return error.exitCode;
  }
  note(`local: unexpected error: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  return 2;
}

export async function main(argv = process.argv.slice(2)) {
  const repoDir = repoRoot();
  let parsed;
  try { parsed = parseCommand(argv); } catch (error) { return printError(error); }
  const { command, options, rest } = parsed;
  if (command === "help") {
    if (options.missing) { note(USAGE); return 2; }
    out(USAGE);
    return 0;
  }
  if (options.help) { out(HELP[command]); return 0; }
  const passthrough = command === "exec" || command === "psql";
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
    process.on(signal, () => {
      // An exec or psql command shares the terminal: Ctrl-C already reached it, and a second
      // SIGINT makes vitest and npm quit hard. Forward SIGINT only without a terminal.
      if (!passthrough || signal !== "SIGINT" || !process.stdin.isTTY) {
        for (const child of activeChildren) signalChild(child, signal);
      }
      if (!passthrough) process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
  try {
    if (!existsSync(join(repoDir, "node_modules", "supabase"))) {
      throw new LocalError("Dependencies are not installed in this worktree.", { fix: `npm --prefix ${repoDir} ci`, exitCode: 2 });
    }
    switch (command) {
      case "up": { printUp(await up({ repoDir, port: options.port ?? null, seed: options["no-seed"] !== true }), repoDir); return 0; }
      case "status": return await commandStatus({ repoDir, options });
      case "env": return await commandEnv({ repoDir, options });
      case "seed": return await commandSeed({ repoDir, options });
      case "exec": return await commandExec({ repoDir, options, rest });
      case "psql": return await commandPsql({ rest });
      case "rehearse": return (await rehearse({ repoDir, keepGoing: options["keep-going"] === true })).ok ? 0 : 1;
      case "reset": {
        const result = await reset({ repoDir, seed: options["no-seed"] !== true });
        out(`local database reset: ${result.migrations} migrations replayed, ${result.seeded.length ? `seeded ${result.seeded.join(", ")}` : "not seeded"} in ${result.seconds}s`);
        return 0;
      }
      case "down": {
        const result = await down({ repoDir });
        out(result.stopped === 0 ? "local stack: already stopped" : `local stack: stopped ${result.stopped} containers; volumes kept (npm run local -- up brings it back)`);
        return 0;
      }
      default: return 2;
    }
  } catch (error) {
    return printError(error);
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isMain()) {
  // Fail on a stale state folder shape rather than half-working: paths are computed first.
  main().then((code) => { process.exitCode = code; }, (error) => { process.exitCode = printError(error); });
}

