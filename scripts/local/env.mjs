// The provably-local environment for anything that runs Cadence code against the local
// Supabase stack: `next dev`, bundled services, smokes and tests.
//
//   import { createLocalAppEnv, safeBaseEnv } from "./env.mjs";
//   const { env } = createLocalAppEnv({ repoDir, stack, port: 3100, baseEnv: safeBaseEnv(process.env) });
//   spawn("node", ["node_modules/next/dist/bin/next", "dev"], { env });   // never { ...process.env }
//
// `.env.local` in a worktree is the owner's real environment (hosted Supabase and paid
// provider keys), and Next loads it by itself. Next's loader (@next/env) assigns a key only
// while it is undefined, so a key set to "" here stays "". The builder therefore sets
// every key named in a dotenv file or in .env.example to "" unless it has a local value,
// and `proveLocalAppEnv` runs the real loader over the result, in a child that has only
// that environment, in development, production and test mode, and fails on any key that
// ends with another value (a dotenv file or a preload), or any URL that is not loopback.
// What the caller's shell exports passes only through `safeBaseEnv`, which drops
// credentials, NODE_OPTIONS and other preloads, PG*, DOCKER_HOST/DOCKER_CONTEXT and any
// value that names another host.
//
// Nothing in this file prints, logs or returns a value read from a dotenv file. Only key
// names are read from those files.
import { spawnSync as nodeSpawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { LocalError, PROJECT_ID, writePrivateFile } from "./state.mjs";

export const DEFAULT_APP_PORT = 3100;
/** Files Next may load from the project root, in any mode. `.env.example` is never loaded. */
export const DOTENV_FILES = Object.freeze([
  ".env", ".env.local", ".env.development", ".env.development.local",
  ".env.production", ".env.production.local", ".env.test", ".env.test.local",
]);
export const DOTENV_EXAMPLE_FILE = ".env.example";
export const NODE_ENVS = Object.freeze(["development", "production", "test"]);
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/**
 * Names in the caller's own environment that never pass to a child. The dotenv names are
 * handled separately (blank or local); this covers what a shell may export besides them.
 */
export const PRIVATE_NAME_PATTERN =
  /(SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIAL|COOKIE|PRIVATE|APIKEY|_KEY$|_KEY_|^SUPABASE_|SEQUENZY|VAPID|AGENTMAIL|OPENAI|ANTHROPIC|OPENROUTER|GEOAPIFY|CLOUDFLARE|VERCEL|DATABASE_URL|DB_URL|_DSN$)/i;

/**
 * Names that change what code runs or where it connects, whatever their value: a Node
 * preload (NODE_OPTIONS --require/--import can load .env.local itself, after the proof),
 * module and library injection, a remote Docker engine and libpq's connection defaults.
 * They never pass from the caller to a child; the tools set the ones a child needs.
 */
export const DROPPED_NAME_PATTERN =
  /^(?:NODE_OPTIONS|NODE_PATH|npm_config_node_options|NPM_CONFIG_NODE_OPTIONS|BUN_OPTIONS|NODE_REPL_EXTERNAL_MODULE|DOTENV_[A-Z0-9_]*|LD_PRELOAD|LD_AUDIT|LD_LIBRARY_PATH|DYLD_[A-Z0-9_]*|DOCKER_HOST|DOCKER_CONTEXT|DOCKER_CONFIG|DOCKER_TLS_VERIFY|DOCKER_CERT_PATH|PG(?!(?:TZ|DATESTYLE|CLIENTENCODING|APPNAME|CONNECT_TIMEOUT)$)[A-Z_]*)$/;

/** Names whose value is a host, an address or a URL even when it has no scheme. */
export const HOST_NAME_PATTERN = /(?:^|_)(?:HOST|HOSTNAME|HOSTADDR|ADDR|ADDRESS|SERVER|ENDPOINT|URL|URI|ORIGIN|DOMAIN|PROXY)$/i;

function parseUrl(value) {
  if (typeof value !== "string" || !/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  try { return new URL(value); } catch { return null; }
}

/** True for any `scheme://host...` value that names a host (file:///path names none). */
export function isNetworkUrl(value) {
  const url = parseUrl(value);
  return url !== null && url.hostname !== "";
}

export function isLoopbackUrl(value) {
  const url = parseUrl(value);
  return url !== null && LOOPBACK_HOSTS.has(url.hostname);
}

/**
 * True when a value names a host that is not this machine: a URL with any scheme, or a bare
 * `host`, `host:port`, `[v6]:port` or a comma list of them. Paths and sockets name none. Pure.
 */
export function namesRemoteHost(value) {
  if (typeof value !== "string" || value.trim() === "") return false;
  if (parseUrl(value)) return isNetworkUrl(value) && !isLoopbackUrl(value);
  return value.split(",").map((part) => part.trim()).filter(Boolean).some((part) => {
    if (/^(?:[/.~]|unix:|npipe:)/.test(part)) return false;
    let host = part;
    if (part.startsWith("[")) host = part.slice(0, part.indexOf("]") + 1);
    else if (part.split(":").length === 2) host = part.split(":")[0];
    if (!/^[A-Za-z0-9.:[\]-]+$/.test(host) || !/[A-Za-z0-9]/.test(host)) return false;
    return !LOOPBACK_HOSTS.has(host.toLowerCase());
  });
}

/**
 * Key names in dotenv text. Values are never read out. A commented `# NAME=` line counts:
 * it documents a key someone may set.
 */
export function parseDotenvKeyNames(text) {
  const names = new Set();
  for (const line of String(text).split(/\r?\n/)) {
    const active = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (active) { names.add(active[1]); continue; }
    const commented = /^\s*#\s*(?:export\s+)?([A-Z][A-Z0-9_]*)=/.exec(line);
    if (commented) names.add(commented[1]);
  }
  return [...names].sort();
}

/** Key names from every dotenv file Next could load, and from .env.example. Names only. */
export function readDotenvKeyNames(repoDir, { exists = existsSync, read = (file) => readFileSync(file, "utf8") } = {}) {
  const local = new Set();
  const files = [];
  for (const name of DOTENV_FILES) {
    const file = join(repoDir, name);
    if (!exists(file)) continue;
    files.push(name);
    for (const key of parseDotenvKeyNames(read(file))) local.add(key);
  }
  const example = join(repoDir, DOTENV_EXAMPLE_FILE);
  if (!exists(example)) {
    throw new LocalError(`${DOTENV_EXAMPLE_FILE} is missing from ${repoDir}; it lists the key names the local environment must blank.`, {
      fix: `git -C ${repoDir} checkout -- ${DOTENV_EXAMPLE_FILE}`, exitCode: 2,
    });
  }
  return { dotenvLocalKeyNames: [...local].sort(), dotenvExampleKeyNames: parseDotenvKeyNames(read(example)), files };
}

/** `supabase status -o env` output to a plain object. */
export function parseStatusEnv(text) {
  const values = {};
  for (const line of String(text).split(/\r?\n/)) {
    const match = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (!match) continue;
    let raw = match[2].trim();
    if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
      try { raw = JSON.parse(raw); } catch { raw = raw.slice(1, -1); }
    } else if (raw.length >= 2 && raw.startsWith("'") && raw.endsWith("'")) raw = raw.slice(1, -1);
    values[match[1]] = raw;
  }
  return values;
}

/**
 * The stack description every tool passes around. Built from `supabase status -o env`
 * (run in the stack's workdir) and the signing key file. Refuses anything not on loopback.
 */
export function stackFromStatus(status, { signingKeysText, workdir, dbContainer = `supabase_db_${PROJECT_ID}` }) {
  for (const name of ["API_URL", "DB_URL", "SERVICE_ROLE_KEY"]) {
    if (!status[name]) throw new LocalError(`Local Supabase status omitted ${name}.`, { fix: "npm run local -- up" });
  }
  const publishableKey = status.PUBLISHABLE_KEY || status.ANON_KEY;
  if (!publishableKey) throw new LocalError("Local Supabase status omitted PUBLISHABLE_KEY and ANON_KEY.", { fix: "npm run local -- up" });
  let keys;
  try { keys = JSON.parse(signingKeysText); } catch { keys = null; }
  const key = Array.isArray(keys) && keys.length === 1 ? keys[0] : null;
  if (!key || key.kty !== "EC" || key.crv !== "P-256" || key.alg !== "ES256" || typeof key.d !== "string" || typeof key.kid !== "string") {
    throw new LocalError("The local signing key file must hold exactly one private ES256 JWK.", { fix: "npm run local -- down && npm run local -- up" });
  }
  const stack = {
    projectId: PROJECT_ID,
    apiUrl: status.API_URL,
    dbUrl: status.DB_URL,
    dbPort: new URL(status.DB_URL).port,
    mailpitUrl: status.MAILPIT_URL || status.INBUCKET_URL || "http://127.0.0.1:55324",
    publishableKey,
    serviceRoleKey: status.SERVICE_ROLE_KEY,
    signingKeysJson: JSON.stringify(keys),
    signingKeyId: key.kid,
    workdir,
    dbContainer,
  };
  return assertLocalStack(stack);
}

/** Every tool calls this before it touches the database: the Supabase URL must be loopback. */
export function assertLocalStack(stack) {
  const problems = [];
  if (!stack || typeof stack !== "object") problems.push("stack");
  else {
    for (const name of ["apiUrl", "dbUrl", "mailpitUrl"]) if (!isLoopbackUrl(stack[name])) problems.push(name);
    for (const name of ["publishableKey", "serviceRoleKey", "signingKeysJson", "workdir", "dbContainer"]) {
      if (typeof stack[name] !== "string" || stack[name] === "") problems.push(name);
    }
  }
  if (problems.length > 0) {
    throw new LocalError(`Refusing to continue: the local stack description is missing or not loopback (${problems.join(", ")}).`, {
      fix: "npm run local -- up", exitCode: 2,
    });
  }
  return stack;
}

/** Plain-HTTP OAuth issuers are accepted by the app only on ports 4321-4330; any other port needs https. */
export function oauthIssuerFor(port) {
  const number = Number(port);
  return `${number >= 4321 && number <= 4330 ? "http" : "https"}://localhost:${number}`;
}

/**
 * Why a caller variable may not pass to a child, or null when it may. Pure.
 *   dotenv    a dotenv or .env.example name: the builder decides it (blank or local)
 *   private   looks like a credential
 *   dropped   changes what code runs or where it connects (DROPPED_NAME_PATTERN)
 *   remote    its value names a host that is not this machine
 */
export function baseEnvVerdict(name, value, decided = new Set()) {
  if (value === undefined) return "unset";
  if (decided.has(name)) return "dotenv";
  if (PRIVATE_NAME_PATTERN.test(name)) return "private";
  if (DROPPED_NAME_PATTERN.test(name)) return "dropped";
  if (isNetworkUrl(value) && !isLoopbackUrl(value)) return "remote";
  if (HOST_NAME_PATTERN.test(name) && namesRemoteHost(value)) return "remote";
  return null;
}

/**
 * The part of the caller's environment a child may inherit: PATH, HOME, locale, terminal
 * and tool settings. Dropped: every dotenv name (the builder decides those), names that
 * look like credentials, preload and connection settings (NODE_OPTIONS, PG*, DOCKER_HOST,
 * ...), and any value that names a host other than this machine.
 */
export function safeBaseEnv(processEnv, { dotenvNames = [] } = {}) {
  const decided = new Set(dotenvNames);
  const safe = {};
  for (const [name, value] of Object.entries(processEnv)) {
    if (baseEnvVerdict(name, value, decided) === null) safe[name] = value;
  }
  return safe;
}

/** Local values, by name. Everything else named in a dotenv file or .env.example is blank. */
export function localValues({ stack, port, repoDir = null, nodeEnv = "development" }) {
  const site = `http://localhost:${port}`;
  return {
    ...(nodeEnv === null ? {} : { NODE_ENV: nodeEnv }),
    NEXT_PUBLIC_SUPABASE_URL: stack.apiUrl,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.publishableKey,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: stack.publishableKey,
    SUPABASE_SERVICE_ROLE_KEY: stack.serviceRoleKey,
    VITE_SUPABASE_URL: stack.apiUrl,
    VITE_SUPABASE_PUBLISHABLE_KEY: stack.publishableKey,
    VITE_SUPABASE_ANON_KEY: stack.publishableKey,
    NEXT_PUBLIC_SITE_URL: site,
    CADENCE_PERF_BASE_URL: site,
    CADENCE_ENABLE_TEST_LOGIN: "1",
    // MCP: the app signs per-user ES256 tokens with this key; the stack was started with it.
    CADENCE_INTEGRATION_JWT_SIGNING_KEY: stack.signingKeysJson,
    CADENCE_MCP_ENABLED: "true",
    CADENCE_MCP_APPS: "true",
    CADENCE_OAUTH_ISSUER: oauthIssuerFor(port),
    // Delivery stays off even though every provider key is blank.
    CADENCE_DISABLE_EMAIL_SENDS: "1",
    CADENCE_DISABLE_BROWSER_PUSH_SENDS: "1",
    CADENCE_DISABLE_REMINDER_BATCHES: "1",
    CADENCE_DISABLE_LEAVE_REMINDER_BATCHES: "1",
    NEXT_TELEMETRY_DISABLED: "1",
    SUPABASE_TELEMETRY_DISABLED: "1",
    // `supabase status -o env` computes keys from the config it is pointed at, so every
    // script that asks the CLI for keys must ask in the stack's workdir.
    SUPABASE_WORKDIR: stack.workdir,
    // What the *.local-integration tests and the rehearsal read.
    CADENCE_LOCAL_SUPABASE_URL: stack.apiUrl,
    CADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY: stack.publishableKey,
    CADENCE_LOCAL_SUPABASE_SERVICE_KEY: stack.serviceRoleKey,
    CADENCE_LOCAL_SUPABASE_DB_URL: stack.dbUrl,
    CADENCE_LOCAL_SUPABASE_DB_PORT: String(stack.dbPort),
    CADENCE_LOCAL_SUPABASE_DB_CONTAINER: stack.dbContainer,
    CADENCE_LOCAL_SUPABASE_PROJECT: stack.projectId,
    CADENCE_LOCAL_SUPABASE_WORKDIR: stack.workdir,
    CADENCE_LOCAL_DB_CONTAINER: stack.dbContainer,
    CADENCE_LOCAL_MAILPIT_URL: stack.mailpitUrl,
    CADENCE_LOCAL_INTEGRATION_SIGNING_KEY: stack.signingKeysJson,
    ...(repoDir ? { CADENCE_SUPABASE_CLI: join(repoDir, "node_modules", ".bin", "supabase") } : {}),
  };
}

/**
 * The full child environment. Pure.
 *
 *   dotenvLocalKeyNames    names found in the dotenv files Next may load (.env.local and friends)
 *   dotenvExampleKeyNames  names found in .env.example
 *   stack                  from stackFromStatus / requireLocalStack
 *   port                   the app's port; NEXT_PUBLIC_SITE_URL is http://localhost:<port>
 *   baseEnv                safeBaseEnv(process.env); default {} (no PATH: pass one to run anything)
 *   nodeEnv                "development" (default), "production", "test", or null to leave
 *                          NODE_ENV for the child tool to choose (vitest, next)
 *   extra                  more local values, e.g. { CADENCE_OAUTH_ISSUER: "https://localhost:4443" };
 *                          a URL in here must be loopback
 */
export function buildLocalAppEnv({
  dotenvLocalKeyNames, dotenvExampleKeyNames, stack, port, baseEnv = {}, nodeEnv = "development", repoDir = null, extra = {},
}) {
  assertLocalStack(stack);
  const number = Number(port);
  if (!Number.isInteger(number) || number < 1 || number > 65535) {
    throw new LocalError(`The app port must be 1-65535, not ${JSON.stringify(port)}.`, { fix: "npm run local -- env --port 3100", exitCode: 2 });
  }
  if (nodeEnv !== null && !NODE_ENVS.includes(nodeEnv)) {
    throw new LocalError(`nodeEnv must be one of ${NODE_ENVS.join(", ")} or null.`, { exitCode: 2 });
  }
  const names = [...new Set([...dotenvLocalKeyNames, ...dotenvExampleKeyNames])];
  const blanks = Object.fromEntries(names.map((name) => [name, ""]));
  const locals = { ...localValues({ stack, port: number, repoDir, nodeEnv }), ...extra };
  const env = { ...baseEnv, ...blanks, ...locals };
  // NODE_ENV is owned by the tool that runs (vitest sets "test" only while it is undefined).
  if (nodeEnv === null) delete env.NODE_ENV;
  const remote = findRemoteUrls(env);
  if (remote.length > 0) {
    throw new LocalError(`Refusing to build the local environment: ${remote.join(", ")} would hold a URL that is not on this machine.`, { exitCode: 2 });
  }
  return env;
}

/** Names whose value is a network URL to another host. */
export function findRemoteUrls(env) {
  return Object.entries(env).filter(([, value]) => isNetworkUrl(value) && !isLoopbackUrl(value)).map(([name]) => name).sort();
}

/** The names the builder decided (blank or local), for printing and for the env file. */
export function decidedNames({ dotenvLocalKeyNames, dotenvExampleKeyNames, stack, port, repoDir = null, nodeEnv = "development", extra = {} }) {
  return [...new Set([
    ...dotenvLocalKeyNames, ...dotenvExampleKeyNames,
    ...Object.keys(localValues({ stack, port, repoDir, nodeEnv })), ...Object.keys(extra),
  ])].sort();
}

/** `blank`, `local` or `loopback-url` per name. Never a value. */
export function classifyLocalAppEnv(env, names) {
  return names.filter((name) => env[name] !== undefined).map((name) => ({
    name, class: env[name] === "" ? "blank" : isLoopbackUrl(env[name]) ? "loopback-url" : "local",
  }));
}

const PROOF_SCRIPT = `
const [nextEnvPath, dir] = process.argv.slice(1);
const intended = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
const out = { files: [], changed: [], added: [], remote: [], fileKeys: 0 };
// The runtime may add these by itself; no dotenv file or preload controls them.
const runtime = new Set(["__CF_USER_TEXT_ENCODING", "__NEXT_PROCESSED_ENV"]);
// 1. The child must start with exactly the environment the builder made, so a preload
//    (NODE_OPTIONS, a loader) that changed or added a value is caught here.
for (const key of Object.keys(intended)) if (process.env[key] !== intended[key]) out.changed.push(key);
for (const key of Object.keys(process.env)) if (!(key in intended) && !runtime.has(key)) out.added.push(key);
const loop = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);
const remote = (value) => {
  if (!/^[a-z][a-z0-9+.-]*:\\/\\//i.test(value ?? "")) return false;
  try { const url = new URL(value); return url.hostname !== "" && !loop.has(url.hostname); } catch { return false; }
};
const quiet = { info() {}, error() {}, warn() {} };
// 2. Load the dotenv files as Next does, in every mode a child could run under, whatever
//    NODE_ENV it was given. @next/env picks the files from NODE_ENV and the dev flag, and
//    keeps the environment of its first call for good, so each mode gets a fresh copy.
for (const mode of ["development", "production", "test"]) {
  for (const key of Object.keys(process.env)) if (!(key in intended)) delete process.env[key];
  Object.assign(process.env, intended);
  process.env.NODE_ENV = mode;
  delete require.cache[nextEnvPath];
  const { loadEnvConfig } = require(nextEnvPath);
  const { loadedEnvFiles } = loadEnvConfig(dir, mode === "development", quiet, true);
  for (const file of loadedEnvFiles) {
    if (!out.files.includes(file.path)) out.files.push(file.path);
    out.fileKeys += Object.keys(file.env ?? {}).length;
  }
  for (const key of Object.keys(process.env)) {
    if (key === "NODE_ENV" || runtime.has(key)) continue;
    if (process.env[key] !== intended[key] && !out.changed.includes(key)) out.changed.push(key);
    if (remote(process.env[key]) && !out.remote.includes(key)) out.remote.push(key);
  }
}
process.stdout.write(JSON.stringify(out));
`;

/**
 * Proves `env` in a child process that has only `env`. First, the child must start with
 * exactly `env`: nothing a preload or the runtime changed or added. Then the dotenv files
 * are loaded through @next/env as Next does, in development, production and test mode
 * whatever NODE_ENV the child gets, and no key may change and no URL may leave this
 * machine. Throws naming keys, never values. Returns the dotenv files Next loaded.
 */
export function proveLocalAppEnv(env, repoDir, { spawnSync = nodeSpawnSync } = {}) {
  const remoteBefore = findRemoteUrls(env);
  if (remoteBefore.length > 0) {
    throw new LocalError(`The local environment is not local: ${remoteBefore.join(", ")} hold a URL that is not on this machine.`, { exitCode: 2 });
  }
  const require = createRequire(join(repoDir, "package.json"));
  let nextEnvPath;
  try { nextEnvPath = require.resolve("@next/env"); } catch {
    throw new LocalError("@next/env is not installed, so the local environment cannot be proven.", { fix: `npm --prefix ${repoDir} ci`, exitCode: 2 });
  }
  const result = spawnSync(process.execPath, ["-e", PROOF_SCRIPT, nextEnvPath, repoDir], {
    cwd: repoDir, env, input: JSON.stringify(env), encoding: "utf8", timeout: 30_000,
  });
  let proof = null;
  try { proof = JSON.parse(result.stdout); } catch { /* reported below */ }
  if (result.status !== 0 || !proof) {
    throw new LocalError("The local environment proof could not run (the @next/env loader failed).", { fix: `npm --prefix ${repoDir} ci`, exitCode: 2 });
  }
  const added = proof.added ?? [];
  if (proof.changed.length > 0 || proof.remote.length > 0 || added.length > 0) {
    const parts = [];
    if (proof.changed.length > 0) parts.push(`a dotenv file or a preload would supply ${proof.changed.sort().join(", ")}`);
    if (added.length > 0) parts.push(`the child started with names the builder did not set: ${added.sort().join(", ")}`);
    if (proof.remote.length > 0) parts.push(`${proof.remote.sort().join(", ")} would hold a URL that is not on this machine`);
    throw new LocalError(`The local environment leaks: ${parts.join("; ")}.`, {
      fix: "report this: scripts/local/env.mjs must blank every key a dotenv file names, and no preload may run", exitCode: 2,
    });
  }
  return { files: proof.files.map((file) => String(file)), fileKeys: proof.fileKeys };
}

const quote = (value) => `'${String(value).replaceAll("'", "'\\''")}'`;

/** `NAME='value'` lines for `set -a; . app.env; set +a`. */
export function formatEnvFile(env, names, { port, header = [] } = {}) {
  const lines = [
    "# Written by `npm run local -- env`. Local stack values only; every other key is blank on purpose.",
    "# Load with: set -a; . .local/cadence-local/app.env; set +a   (or use `npm run local -- exec -- <command>`)",
    ...(port === undefined ? [] : [`# port=${port}`]),
    ...header.map((line) => `# ${line}`),
  ];
  for (const name of names) {
    if (env[name] === undefined) continue;
    if (/[\r\n\0]/.test(env[name])) throw new LocalError(`${name} contains a character an env file cannot hold.`, { exitCode: 2 });
    lines.push(`${name}=${quote(env[name])}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Reads what formatEnvFile wrote. Returns `{ port, values }`. */
export function parseEnvFile(text) {
  const values = {};
  let port = null;
  for (const line of String(text).split("\n")) {
    const comment = /^# port=(\d+)$/.exec(line);
    if (comment) { port = Number(comment[1]); continue; }
    const match = /^([A-Za-z_][A-Za-z0-9_]*)='(.*)'$/.exec(line);
    if (match) values[match[1]] = match[2].replaceAll("'\\''", "'");
  }
  return { port, values };
}

/**
 * Build and prove in one call. This is the only way a tool should make an environment
 * for app or product code.
 */
export function createLocalAppEnv({ repoDir, stack, port = DEFAULT_APP_PORT, baseEnv = {}, nodeEnv = "development", extra = {} }) {
  const { dotenvLocalKeyNames, dotenvExampleKeyNames, files } = readDotenvKeyNames(repoDir);
  const input = { dotenvLocalKeyNames, dotenvExampleKeyNames, stack, port, repoDir, nodeEnv, extra };
  const env = buildLocalAppEnv({ ...input, baseEnv: safeBaseEnv(baseEnv, { dotenvNames: [...dotenvLocalKeyNames, ...dotenvExampleKeyNames] }) });
  const proof = proveLocalAppEnv(env, repoDir);
  const names = decidedNames(input);
  return { env, names, classes: classifyLocalAppEnv(env, names), dotenvFiles: files, proof };
}

export function writeAppEnvFile(file, { env, names, port }) {
  return writePrivateFile(file, formatEnvFile(env, names, { port }));
}

/** `{ port, values }` from a written app.env, or null when there is none. */
export function readAppEnvFile(file) {
  if (!existsSync(file)) return null;
  return parseEnvFile(readFileSync(file, "utf8"));
}

/** True when the file's Supabase values are the running stack's. Compares in memory; prints nothing. */
export function appEnvFileIsFresh(parsed, stack) {
  if (!parsed) return false;
  const v = parsed.values;
  return v.NEXT_PUBLIC_SUPABASE_URL === stack.apiUrl && v.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY === stack.publishableKey
    && v.SUPABASE_SERVICE_ROLE_KEY === stack.serviceRoleKey && v.CADENCE_INTEGRATION_JWT_SIGNING_KEY === stack.signingKeysJson
    && v.SUPABASE_WORKDIR === stack.workdir;
}
