// psql for a machine without one: runs psql inside Cadence's local database container.
// scripts/local/bin/psql is the executable; this module holds its logic.
//
//   scripts/local/bin/psql postgresql://postgres:postgres@127.0.0.1:55322/postgres -X -f tests/sql/x.sql
//   echo 'select 1' | scripts/local/bin/psql -X -At
//   PGHOST=127.0.0.1 PGPORT=55322 PGUSER=postgres scripts/local/bin/psql -c 'select 1'
//
// `npm run local -- exec` puts scripts/local/bin on PATH when the host has no psql, and
// `npm run local -- psql` always runs it. It covers the ways this repository calls psql:
// a connection URL, -f FILE (files are streamed over stdin, because the container cannot
// see host files), piped stdin and PG* environment variables.
//
// It reaches one database only: the local stack on 127.0.0.1:55322. psql inside the
// container could reach the network, so everything that can name a server is checked
// before Docker is called, and anything that names another host, port or service is
// refused with exit 2:
//  - -h/-p/-d in every form psql accepts (-hX, -h X, --host=X, --ho X, bundled -Xh X),
//    positional database names, URLs (including ?host= and multi-host forms) and
//    key=value connection strings;
//  - PGHOST, PGHOSTADDR, PGPORT, PGSERVICE, PGSERVICEFILE and a PGDATABASE that is a
//    connection string;
//  - \c or \connect with an argument in -c commands, -f files and piped stdin.
// An interactive session (a terminal on both ends) is not filtered: a person typing
// \connect there sees where they go. Docker itself must be this machine's daemon.
import { spawn, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { DB_CONTAINER, LOCAL_DB_PORT, localDockerEnv } from "./stack.mjs";
import { hostEnv, LocalError } from "./state.mjs";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
/** psql 17's short options that take a value (getopt string "c:d:f:F:h:L:o:p:P:R:T:U:v:"). */
const SHORT_WITH_VALUE = new Set(["c", "d", "f", "F", "h", "L", "o", "p", "P", "R", "T", "U", "v"]);
/** psql 17's long options and whether each takes a value. psql accepts any unique prefix. */
export const LONG_OPTIONS = Object.freeze({
  "echo-all": false, "no-align": false, command: true, dbname: true, "echo-errors": false, "echo-queries": false,
  "echo-hidden": false, file: true, "field-separator": true, "field-separator-zero": false, host: true, html: false,
  list: false, "log-file": true, "no-readline": false, "single-transaction": false, output: true, port: true, pset: true,
  quiet: false, "record-separator": true, "record-separator-zero": false, "single-step": false, "single-line": false,
  "tuples-only": false, "table-attr": true, username: true, set: true, variable: true, version: false,
  "no-password": false, password: false, expanded: false, "no-psqlrc": false, csv: false, help: "optional",
});
const CONNECTION_OPTIONS = new Set(["host", "port", "dbname"]);
/** Connection-string keys that choose a server. host, hostaddr and port are checked; the rest are refused. */
const SERVER_KEYS = new Set(["host", "hostaddr", "port", "service", "servicefile", "passfile"]);
/** PG* variables passed into the container unchanged: none of them chooses a server. */
export const PASSED_PG_ENV = Object.freeze(["PGOPTIONS", "PGCONNECT_TIMEOUT", "PGAPPNAME", "PGCLIENTENCODING", "PGTZ", "PGDATESTYLE"]);

export class ShimRefusal extends Error {
  constructor(message, fix = `use the local stack: postgresql://postgres:postgres@127.0.0.1:${LOCAL_DB_PORT}/postgres (npm run local -- status)`) {
    super(message);
    this.fix = fix;
  }
}

const refuse = (message, fix) => { throw new ShimRefusal(message, fix); };

export function checkHost(host, what = "host") {
  for (const part of String(host).split(",")) {
    if (!LOOPBACK.has(part.trim().toLowerCase())) refuse(`${what} '${part.trim()}' is not this machine; this shim only reaches the local stack`);
  }
}

export function checkPort(port, what = "port") {
  for (const part of String(port).split(",")) {
    if (part.trim() !== LOCAL_DB_PORT) refuse(`${what} '${part.trim()}' is not the local stack's database port ${LOCAL_DB_PORT}`);
  }
}

/** A postgres URL as seen from inside the container (127.0.0.1:5432), after checking it names the local stack. */
export function rewriteUrl(text) {
  let url;
  try { url = new URL(text); } catch { refuse(`cannot read the connection URL (a multi-host or malformed URL is refused)`); }
  if (url.hostname === "") refuse("the connection URL names no host");
  checkHost(url.hostname, "host");
  checkPort(url.port || "5432", "port");
  for (const key of url.searchParams.keys()) {
    if (SERVER_KEYS.has(key.toLowerCase())) refuse(`the connection URL sets ?${key}=, which can choose another server`);
  }
  const userinfo = url.username || url.password ? `${url.username}${url.password ? `:${url.password}` : ""}@` : "";
  return `${url.protocol}//${userinfo}127.0.0.1:5432${url.pathname}${url.search}`;
}

/** `key=value ...` pairs of a libpq connection string. Values may be single-quoted. Pure. */
export function parseConninfo(text) {
  const pairs = [];
  const pattern = /\s*([A-Za-z_]+)\s*=\s*(?:'((?:[^'\\]|\\.)*)'|([^\s']*))/gy;
  let match;
  let index = 0;
  while (index < text.length && (match = pattern.exec(text))) {
    pairs.push({ key: match[1].toLowerCase(), value: match[2] !== undefined ? match[2].replace(/\\(.)/g, "$1") : match[3] });
    index = pattern.lastIndex;
  }
  if (text.slice(index).trim() !== "") refuse("cannot read the connection string");
  return pairs;
}

const quoteConninfo = (value) => (/^[^\s'\\]+$/.test(value) ? value : `'${value.replace(/['\\]/g, "\\$&")}'`);

/** A key=value connection string without its (checked) host and port, or a refusal. */
export function rewriteConninfo(text) {
  const kept = [];
  for (const { key, value } of parseConninfo(text)) {
    if (key === "host" || key === "hostaddr") checkHost(value, key);
    else if (key === "port") checkPort(value, key);
    else if (SERVER_KEYS.has(key)) refuse(`the connection string sets ${key}=, which can choose another server`);
    else kept.push(`${key}=${quoteConninfo(value)}`);
  }
  return kept.join(" ");
}

/** What a database-name argument becomes: a rewritten URL, a rewritten connection string, or itself. */
export function rewriteDbname(value) {
  if (/^postgres(?:ql)?:\/\//i.test(value)) return { value: rewriteUrl(value), connection: true };
  if (value.includes("=")) return { value: rewriteConninfo(value), connection: true };
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) refuse(`'${value.split("//")[0]}//' is not a postgres URL`);
  return { value, connection: false };
}

/**
 * True when psql script text has \c or \connect with an argument (a reconnect that can name
 * another server). Deliberately context-free: it also matches after the \\ separator
 * (`\echo x\\\c db`) and inside string literals, so it may refuse harmless text but never
 * misses a reconnect.
 */
export function hasReconnect(text) {
  return /\\(?:c|connect)[ \t]+[^\s\\]/.test(String(text));
}

function resolveLong(name) {
  if (Object.hasOwn(LONG_OPTIONS, name)) return [name];
  return Object.keys(LONG_OPTIONS).filter((option) => option.startsWith(name));
}

/**
 * Turn psql's own arguments into the arguments for psql inside the container. Pure.
 * Returns `{ args, files, connection }`; throws ShimRefusal for anything that names a
 * server other than the local stack. -h and -p are checked and dropped (inside the
 * container the server is 127.0.0.1:5432), -f files are returned to be streamed.
 */
export function planArguments(argv) {
  const args = [];
  const files = [];
  let connection = false;
  let commands = 0;
  let noScript = false; // -l, -V, --help: psql reads no script
  const dbname = (value, prefix) => {
    const rewritten = rewriteDbname(value);
    if (rewritten.value === "") return; // a connection string that only named the (checked) local host and port
    connection ||= rewritten.connection;
    args.push(...prefix, rewritten.value);
  };
  const handle = (option, value, display) => {
    if (option === "host") checkHost(value);
    else if (option === "port") checkPort(value);
    else if (option === "dbname") dbname(value, ["--dbname"]);
    else if (option === "file") files.push(value);
    else if (option === "command") {
      if (hasReconnect(value)) refuse("a -c command uses \\c or \\connect, which can connect to another server");
      commands += 1;
      args.push(display, value);
    } else args.push(display, value);
  };
  const flag = (name) => { if (["list", "version", "help"].includes(name)) noScript = true; };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--") {
      for (const rest of argv.slice(index + 1)) dbname(rest, []);
      break;
    }
    if (arg.startsWith("--")) {
      const [name, ...valueParts] = arg.slice(2).split("=");
      const inline = valueParts.length > 0 ? valueParts.join("=") : undefined;
      const matches = resolveLong(name);
      if (matches.length !== 1) {
        if (matches.some((option) => CONNECTION_OPTIONS.has(option))) refuse(`--${name} is ambiguous (${matches.join(", ")})`, "spell the option out");
        args.push(arg); // unknown or ambiguous: psql reports it
        continue;
      }
      const option = matches[0];
      if (LONG_OPTIONS[option] === true) {
        const value = inline ?? argv[index + 1];
        if (value === undefined) refuse(`--${option} needs a value`, "psql --help");
        if (inline === undefined) index += 1;
        handle(option, value, `--${option}`);
      } else {
        flag(option);
        args.push(inline === undefined ? `--${option}` : `--${option}=${inline}`);
      }
      continue;
    }
    if (arg.startsWith("-") && arg.length > 1) {
      // A cluster such as -XAt or -Xh host: getopt reads flags until one takes a value.
      for (let at = 1; at < arg.length; at += 1) {
        const letter = arg[at];
        if (!SHORT_WITH_VALUE.has(letter)) {
          flag({ l: "list", V: "version", "?": "help" }[letter]);
          args.push(`-${letter}`);
          continue;
        }
        let value = arg.slice(at + 1);
        if (value === "") {
          value = argv[index + 1];
          if (value === undefined) refuse(`-${letter} needs a value`, "psql --help");
          index += 1;
        }
        const long = { h: "host", p: "port", d: "dbname", f: "file", c: "command" }[letter];
        if (long) handle(long, value, `-${letter}`); else args.push(`-${letter}`, value);
        break;
      }
      continue;
    }
    dbname(arg, []);
  }
  // psql reads its script from stdin only without -c, -f, -l, -V and --help, or with -f -.
  const readsStdin = files.includes("-") || (files.length === 0 && commands === 0 && !noScript);
  return { args, files, connection, readsStdin };
}

/** Check the caller's PG* variables. Returns the -e NAME=VALUE pairs for the container. Pure. */
export function planEnvironment(env) {
  if (hostEnv("CADENCE_LOCAL_SUPABASE_DB_CONTAINER", env) && hostEnv("CADENCE_LOCAL_SUPABASE_DB_CONTAINER", env) !== DB_CONTAINER) {
    refuse(`CADENCE_LOCAL_SUPABASE_DB_CONTAINER names another container; this shim only reaches ${DB_CONTAINER}`, "unset CADENCE_LOCAL_SUPABASE_DB_CONTAINER");
  }
  if (hostEnv("PGHOST", env)) checkHost(hostEnv("PGHOST", env), "PGHOST");
  if (hostEnv("PGHOSTADDR", env)) checkHost(hostEnv("PGHOSTADDR", env), "PGHOSTADDR");
  if (hostEnv("PGPORT", env)) checkPort(hostEnv("PGPORT", env), "PGPORT");
  for (const name of ["PGSERVICE", "PGSERVICEFILE"]) {
    if (hostEnv(name, env)) refuse(`${name} is set; a service can name another server`, `unset ${name}`);
  }
  let database = hostEnv("PGDATABASE", env) || "postgres";
  if (hostEnv("PGDATABASE", env)) {
    const rewritten = rewriteDbname(hostEnv("PGDATABASE", env));
    if (rewritten.connection) refuse("PGDATABASE holds a connection string; pass it as an argument instead", "unset PGDATABASE");
    database = rewritten.value;
  }
  // Inside the container the server is 127.0.0.1:5432. Without these, psql would try the
  // Unix socket as the container's root user and fail peer authentication.
  // A URL or connection string argument overrides the user, password and database below.
  const pairs = [
    ["PGHOST", "127.0.0.1"], ["PGPORT", "5432"],
    ["PGUSER", hostEnv("PGUSER", env) || "postgres"], ["PGPASSWORD", hostEnv("PGPASSWORD", env) || "postgres"], ["PGDATABASE", database],
  ];
  for (const name of PASSED_PG_ENV) if (hostEnv(name, env)) pairs.push([name, hostEnv(name, env)]);
  return pairs;
}

/** The whole plan, before any Docker call. Throws ShimRefusal. */
export function planPsql(argv, env, { readFile = (file) => readFileSync(file, "utf8"), readStdin = () => null } = {}) {
  const { args, files, readsStdin } = planArguments(argv);
  const stdinText = readsStdin ? readStdin() : null;
  const envPairs = planEnvironment(env);
  let script = null;
  if (files.length > 0) {
    script = files.map((file) => {
      if (file === "-") return stdinText ?? "";
      let text;
      try { text = readFile(file); } catch { refuse(`cannot read file '${file}'`, `ls -l ${file}`); }
      return text;
    }).join("\n");
  } else if (stdinText !== null) script = stdinText;
  if (script !== null && hasReconnect(script)) refuse("the script uses \\c or \\connect, which can connect to another server", "remove the \\connect line; the shim always connects to the local stack");
  return { args, envPairs, script, files };
}

/**
 * All of piped stdin, read to its end. readFileSync(0) is not safe here: on a pipe whose
 * writer is slow it throws EAGAIN, which used to become an empty script (nothing ran, exit 0).
 */
async function readStdin(stream = process.stdin) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/** Run psql inside the container and exit with its code. */
export async function main(argv = process.argv.slice(2), env = process.env) {
  const fail = (message, fix) => {
    process.stderr.write(`psql shim: ${message}.${fix ? ` Fix: ${fix}` : ""}\n`);
    process.exit(2);
  };
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true;
  let plan;
  try {
    // A terminal on stdin is a person: their input is not read ahead. Piped input is read
    // whole and checked, but only when psql would read it (not with -c or -f FILE).
    let stdinText = null;
    if (!process.stdin.isTTY && planArguments(argv).readsStdin) stdinText = await readStdin();
    plan = planPsql(argv, env, { readStdin: () => stdinText });
  } catch (error) {
    if (error instanceof ShimRefusal) return fail(error.message, error.fix);
    throw error;
  }
  // Arguments were checked first, so a refusal never depends on Docker.
  let dockerEnv;
  try { dockerEnv = localDockerEnv(env); } catch (error) {
    if (error instanceof LocalError) return fail(error.message.replace(/\.$/, ""), error.fix);
    throw error;
  }
  const running = spawnSync("docker", ["inspect", "--format", "{{.State.Running}}", DB_CONTAINER], { env: dockerEnv, encoding: "utf8" });
  if (running.error?.code === "ENOENT") return fail("docker is not on PATH", "install or start Docker, then: npm run local -- up");
  if (running.status !== 0 || running.stdout.trim() !== "true") return fail(`the local database container ${DB_CONTAINER} is not running`, "npm run local -- up");
  const envArgs = plan.envPairs.flatMap(([name, value]) => ["-e", `${name}=${value}`]);
  const psqlArgs = plan.script !== null && plan.files.length > 0 ? [...plan.args, "-f", "-"] : plan.args;
  const attach = plan.script !== null ? ["-i"] : interactive ? ["-it"] : [];
  const child = spawn("docker", ["exec", ...attach, ...envArgs, DB_CONTAINER, "psql", ...psqlArgs], {
    env: dockerEnv, stdio: [plan.script !== null ? "pipe" : interactive ? "inherit" : "ignore", "inherit", "inherit"],
  });
  if (plan.script !== null) {
    child.stdin.on("error", () => {}); // psql may exit before reading everything (ON_ERROR_STOP)
    child.stdin.end(plan.script);
  }
  // The terminal sends Ctrl-C to docker too; only forward what it does not.
  process.on("SIGINT", () => {});
  for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
  child.on("error", (error) => fail(`could not run docker: ${error.message}`, "npm run local -- status"));
  child.on("close", (status, signal) => process.exit(status ?? (signal === "SIGINT" ? 130 : 143)));
  return undefined;
}
