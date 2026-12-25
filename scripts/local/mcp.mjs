#!/usr/bin/env node
// `npm run local:mcp -- <command>`: call Cadence's MCP tools on this worktree's code against
// the seeded local stack, in-process (no Next server, no browser), validated and diffable.
//
//   npm run local:mcp -- list [--json]
//   npm run local:mcp -- call <tool> ['<json input>'|@file] [--account mcp] [--via executor|route] [--now <iso>] [--raw] [--scopes full|read]
//   npm run local:mcp -- smoke [--account mcp] [--via executor|route] [--only a,b] [--out <dir>] [--keep-data]
//   npm run local:mcp -- diff <dirA> <dirB>
//
// Every run bundles scripts/local/mcp-entry.ts from the working tree (about 0.2 s), so a
// call always reflects uncommitted edits. Auth is real: an OAuth client, consent and code
// exchange through lib/db/oauth.repo.ts, then the opaque bearer is verified and the
// per-request ES256 token is signed exactly as on the hosted app. The clients this tool
// registers are deleted when it exits (their grants, rate-limit counters and activity go
// with them). Exit codes: 0 ok, 1 a check failed, 2 usage or environment problem.
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync,
} from "node:fs";
import { createInterface } from "node:readline";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Temporal } from "@js-temporal/polyfill";
import { build } from "esbuild";
import { bundleOptions } from "./bundle.mjs";
import acceptanceRegistry from "../acceptance/registry.generated.json" with { type: "json" };
import { createLocalAppEnv, DEFAULT_APP_PORT, proveLocalAppEnv, readDotenvKeyNames, safeBaseEnv } from "./env.mjs";
import { runSeed, SEED_TIMEZONE, seedAccount, seedAccountEmail } from "./seed.mjs";
import { activeChildren, localSql, requireLocalStack, signalChild, sqlLiteral } from "./stack.mjs";
import { describeLock, ensurePrivateDir, isPidAlive, LocalError, repoRoot, statePaths, withLock, worktreeStateDir } from "./state.mjs";

export const COMMANDS = Object.freeze(["list", "call", "smoke", "diff", "help"]);
export const VIAS = Object.freeze(["executor", "route"]);
export const DEFAULT_ACCOUNT = "mcp";
/** Every client this tool registers starts with this, then the owning pid, so a crashed run's clients can be swept. */
export const CLIENT_PREFIX = "cadence-local-mcp-";
export const CLIENT_NAME = "Cadence local:mcp tool";
export const GRANT_SCOPES = Object.freeze({
  full: Object.freeze(["cadence.read", "cadence.occurrences.write", "cadence.behaviors.write"]),
  read: Object.freeze(["cadence.read"]),
});
/**
 * Fixed times of the smoke. The Behavior's own time and the time it moves to are chosen
 * from the clock at run time (chooseSmokeTimes), because a move must land later today.
 * The added opportunity has no such rule, so its time is fixed: a multiple of five
 * minutes, which a chosen time never is, so the normaliser cannot mistake one for the other.
 */
export const SMOKE_TIMES = Object.freeze({ opportunity: "23:20", lengthMinutes: 5 });
/** The length the slot check gives an item without its own figure (DEFAULT_MOVE_SECONDS). */
export const ASSUMED_ITEM_MINUTES = 30;
/** The move rule's gap around other items (BRIEF_MOVE_BUFFER_SECONDS). */
export const MOVE_GAP_MINUTES = 10;
/** A run needs this many minutes before local midnight, or it waits for the new day first. */
export const MIN_MINUTES_BEFORE_MIDNIGHT = 5;
const ENTRY = "scripts/local/mcp-entry.ts";
/** Longest one request may take; the slowest real call is a few hundred milliseconds. */
const REQUEST_TIMEOUT_MS = 120_000;
/** mcp.log is appended to (parallel runs share it) and rotated past this size. */
const LOG_ROTATE_BYTES = 5 * 1024 * 1024;

const USAGE = `Usage: npm run local:mcp -- <command> [options]

  list [--json]           Tool names, scope and read/write from this worktree's registry,
                          plus the view tools while MCP Apps is on. Needs no stack.
  call <tool> ['<json>'|@file] [--account <slug>] [--via executor|route] [--now <iso>] [--raw] [--scopes full|read]
                          One real call as the seeded account. Prints sorted, normalised JSON.
  smoke [--account <slug>] [--via executor|route] [--only a,b] [--out <dir>] [--keep-data]
                          Every registry tool in dependency order, MCP Apps, and must-fail
                          probes. Every call must succeed. One line per call; files for "diff".
  diff <dirA> <dirB>      Compare two smoke output folders after normalisation.

call and smoke need the local stack: npm run local -- up. Default account: ${DEFAULT_ACCOUNT}
(cadence-local-${DEFAULT_ACCOUNT}@example.invalid). Run "npm run local:mcp -- <command> --help" for one command.
Exit codes: 0 ok, 1 a check failed, 2 usage or environment problem.`;

const NORMALISING = `Normalised output: ids become <id:N>, volatile fields (now, as_of, local_time, revision,
updated_at, created_at, completed_at, idempotency_key, ...) become <name>, JSON inside a
string is normalised too, and lists of records are put in content order, because the seed
gives rows equal timestamps and the database breaks those ties by random id. That last
step hides the order the server served: a regression that only changes order does not show
in normalised output or in "diff". Use call --raw to see the served order.`;

const HELP = {
  list: `Usage: npm run local:mcp -- list [--json]

Prints every tool of this worktree's integration registry (packages/core/src/integration)
with its access (read | write), OAuth scope and hints, and the MCP Apps view tools
(transport tools) while CADENCE_MCP_APPS is on, which the local environment sets. Needs no stack and no
shared state folder: it only bundles the registry.`,
  call: `Usage: npm run local:mcp -- call <tool> ['<json input>'|@file] [options]

Calls one tool as a seeded account with a real OAuth grant and prints
{ tool, input, ok, outputValid, output | error } as JSON with sorted keys.
Exit 0 when the tool returned a result that matches its output schema; 1 when it returned
an error, an invalid result, or a refusal (outcome "refused": the write did not happen);
2 for usage or environment problems, including a tool name the registry does not have.

  --account <slug>     cadence-local-<slug>@example.invalid (default: ${DEFAULT_ACCOUNT}); seed it first
  --via executor       (default) lib/integrations/operations/execute.ts executeMcpOperation with
                       createIntegrationContext: scope check, rate limit, activity, handler
  --via route          app/mcp/route.ts POST in-process with the opaque bearer, as MCP JSON-RPC
                       (initialize, tools/list, tools/call): auth, transport and serialisation too
  --now <iso>          Pin the operation clock (executor only; the route reads the real clock).
                       The integration token is still signed for the real time, and the
                       database's own now() stays real.
  --raw                Print the result exactly as served (ids, times and order).
  --scopes full|read   full (default): all three scopes. read: cadence.read only, to see a
                       write refused with insufficient_scope.

${NORMALISING}

  npm run local:mcp -- call get_timeline
  npm run local:mcp -- call list_occurrences '{"start_local_date":"2026-12-09","end_local_date":"2026-12-09"}'
  npm run local:mcp -- call set_occurrence_status '{"occurrence_id":"<uuid>","status":"completed"}' --via route`,
  smoke: `Usage: npm run local:mcp -- smoke [options]

Re-creates the account from the seed (deterministic data), then runs one recipe per
registry tool in dependency order (create a Behavior, read, update, pause and resume it,
its Occurrences, move and revert, status, notes, a routine slot, day notes, Periods,
an opportunity logged now and one added at ${SMOKE_TIMES.opportunity}, timeline, adherence, search, fetch,
archive, restore, end), each view tool and its view resource while MCP Apps is on, and
must-fail probes (unknown tool, invalid input, a write on a read-only grant, another
account's ids). One line per call. Writes <tool>.json (normalised) and summary.json to
the output folder.

  --account <slug>   default ${DEFAULT_ACCOUNT}. Its data is replaced: use a slug no one else is looking at.
  --via executor|route
  --only a,b         Only these tools (their prerequisite steps still run). Names: tool names,
                     "apps", "probes".
  --out <dir>        default .local/cadence-local/mcp/<time>-<via>/
  --keep-data        Do not re-seed first (results then depend on earlier runs).

Times: a move must land later today, so the smoke reads the account's clock and today's
items first and picks the Behavior's time and the move target from them: the first free
minute at least 2 minutes ahead, clear of other items by the move rule's ${MOVE_GAP_MINUTES}-minute gap.
Less than ${MIN_MINUTES_BEFORE_MIDNIGHT} minutes before local midnight it waits for the new day before it starts.

It holds the local stack lock while it runs (about 4 seconds), so a reset cannot wipe the
account mid-run. The OAuth clients it registers are deleted at the end, with their grants,
rate-limit counters and activity rows.

Exit 0 when every call of every recipe succeeded with a valid result and changed what it
was meant to change (a write answered with outcome "refused" fails), every probe was
refused the way it expects, and MCP Apps works; 1 otherwise, or when the registry has a
tool the smoke has no recipe for.

${NORMALISING}
The smoke's files also replace dates with <today>, <today-1>, ... relative to the run's
local day, the chosen times with <smoke_start>, <smoke_move_to> (and their ends), and the
times the product takes from "now" (the opportunity logged now, end_behavior's end_time)
with <now>, so runs at different minutes or on different days compare. summary.json keeps
the clock under run.clock and a hash of each file in served order under run.servedOrder.`,
  diff: `Usage: npm run local:mcp -- diff <dirA> <dirB>

Compares the .json files of two smoke output folders after normalising both (timings and
run facts ignored). Prints identical files as a count and each difference as a JSON path
with both values. Exit 0 when identical, 1 when they differ, 2 when a folder is missing.

Runs on different local days compare dates relative to each run's day, but the seeded
history itself follows weekday rules and a per-date status mix, so tools that read history
(list_occurrences, get_timeline, get_adherence_summary, ...) can differ for that reason
alone; diff says so when the two runs' days differ. It also notes files whose served order
differed (not counted: see "call --raw").`,
};

const out = (line = "") => process.stdout.write(`${line}\n`);
const note = (line) => process.stderr.write(`${line}\n`);

function usageError(message, command = null) {
  return new LocalError(message, { exitCode: 2, fix: `npm run local:mcp -- ${command ? `${command} ` : ""}--help` });
}

// ---------------------------------------------------------------- arguments (pure)

const OPTION_SPEC = {
  list: { json: "flag" },
  call: { account: "value", now: "value", raw: "flag", via: "value", scopes: "value" },
  smoke: { account: "value", only: "value", out: "value", via: "value", "keep-data": "flag" },
  diff: {},
};
const POSITIONALS = { list: [0, 0], call: [1, 2], smoke: [0, 0], diff: [2, 2] };

/** argv to `{ command, options, positionals }`. Throws a usage LocalError (exit 2). Pure. */
export function parseMcpArgs(argv) {
  const [command, ...rest] = argv;
  if (command === undefined) return { command: "help", options: { missing: true }, positionals: [] };
  if (["help", "--help", "-h"].includes(command)) return { command: "help", options: {}, positionals: [] };
  if (!COMMANDS.includes(command)) throw usageError(`Unknown command ${JSON.stringify(command)}.`);
  const spec = OPTION_SPEC[command];
  const options = {};
  const positionals = [];
  for (let index = 0; index < rest.length; index += 1) {
    const word = rest[index];
    if (word === "--help" || word === "-h") return { command, options: { help: true }, positionals: [] };
    if (word === "--") { positionals.push(...rest.slice(index + 1)); break; }
    if (word.startsWith("--")) {
      const [flag, inline] = word.slice(2).split(/=(.*)/s, 2);
      if (!(flag in spec)) throw usageError(`Unknown option --${flag} for ${command}.`, command);
      if (spec[flag] === "flag") {
        if (inline !== undefined) throw usageError(`--${flag} takes no value.`, command);
        options[flag] = true;
        continue;
      }
      const value = inline ?? rest[index + 1];
      if (value === undefined || (inline === undefined && value.startsWith("--"))) throw usageError(`--${flag} needs a value.`, command);
      if (inline === undefined) index += 1;
      options[flag] = value;
      continue;
    }
    positionals.push(word);
  }
  const [min, max] = POSITIONALS[command];
  if (positionals.length < min || positionals.length > max) {
    const expected = { call: "a tool name and at most one JSON input", diff: "two folders" }[command] ?? "no arguments";
    throw usageError(`${command} takes ${expected}; got ${positionals.length}.`, command);
  }
  if (options.via !== undefined && !VIAS.includes(options.via)) throw usageError(`--via must be executor or route, not ${JSON.stringify(options.via)}.`, command);
  if (options.now !== undefined) {
    if (Number.isNaN(Date.parse(options.now)) || !/^\d{4}-\d{2}-\d{2}T/.test(options.now)) {
      throw usageError(`--now must be an ISO date-time such as 2026-12-09T15:00:00Z, not ${JSON.stringify(options.now)}.`, command);
    }
    if (options.via === "route") throw usageError("--now pins the executor's clock; the route always reads the real clock. Drop --now or use --via executor.", command);
  }
  if (options.scopes !== undefined && !(options.scopes in GRANT_SCOPES)) throw usageError(`--scopes must be ${Object.keys(GRANT_SCOPES).join(" or ")}.`, command);
  if (options.account !== undefined && !/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(options.account)) {
    throw usageError(`--account takes a seeded account slug (1-32 lowercase letters, digits or hyphens), not ${JSON.stringify(options.account)}.`, command);
  }
  if (options.only !== undefined) {
    options.only = options.only.split(",").map((name) => name.trim()).filter(Boolean);
    if (options.only.length === 0) throw usageError("--only needs at least one tool name.", command);
  }
  return { command, options, positionals };
}

/** The JSON input of `call`: a JSON object, `@file`, or nothing ({}). */
export function parseCallInput(text, { readFile = (file) => readFileSync(file, "utf8") } = {}) {
  if (text === undefined) return {};
  let source = text;
  if (text.startsWith("@")) {
    try { source = readFile(text.slice(1)); } catch { throw usageError(`Cannot read the input file ${text.slice(1)}.`, "call"); }
  }
  let value;
  try { value = JSON.parse(source); } catch (error) {
    throw usageError(`The tool input is not JSON (${error instanceof Error ? error.message : String(error)}). Quote it: '{"key":"value"}'.`, "call");
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw usageError("The tool input must be a JSON object.", "call");
  return value;
}

// ---------------------------------------------------------------- normalising and diffing (pure)

/** A UUID, or a placeholder an earlier normalisation wrote, so normalised files renumber consistently. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|<id:\d+>/gi;
/** Keys whose values change on every run or every write. Null stays null: whether a time is set matters. */
export const VOLATILE_KEYS = Object.freeze([
  "now", "as_of", "local_time", "revision", "expected_revision", "updated_at", "created_at", "completed_at",
  "status_marked_at", "archived_at", "auto_archived_at", "last_used_at", "account_ref", "idempotency_key",
  "cursor", "next_cursor", "retry_after_seconds", "ms",
]);
const VOLATILE = new Set(VOLATILE_KEYS);

/** Recursively sorted keys, so JSON.stringify is stable. Pure. */
export function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortKeys(value[key])]));
  }
  return value;
}

/** Text that holds a JSON object or array (fetch returns a record as JSON text), parsed; else null. Pure. */
function parseJsonText(text) {
  if (!/^\s*[[{]/.test(text)) return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch { return null; }
}

/** A record's content with every id and volatile value masked: the key that orders lists of records. Pure. */
function contentSignature(record) {
  const mask = (item, key) => {
    if (typeof item === "string") return key !== null && VOLATILE.has(key) ? "<v>" : item.replace(UUID, "<id>");
    if (Array.isArray(item)) return item.map((entry) => mask(entry, null));
    if (item && typeof item === "object") return Object.fromEntries(Object.keys(item).sort().map((name) => [name, mask(item[name], name)]));
    return key !== null && VOLATILE.has(key) ? "<v>" : item;
  };
  return JSON.stringify(mask(record, null));
}

const isRecordList = (list) => list.length > 1 && list.every((entry) => entry && typeof entry === "object" && !Array.isArray(entry) && typeof entry.id === "string");
const ID_PLACEHOLDER = /^<id:(\d+)>$/;

/** JSON text found inside a string, parsed; written back as text after normalising. */
class JsonText {
  constructor(value) { this.value = value; }
}

/** Record lists in content order (unless `keepOrder`) and JSON text parsed, recursively. Ids untouched. Pure. */
function canonicalize(item, keepOrder = false) {
  if (typeof item === "string") {
    const nested = parseJsonText(item);
    return nested ? new JsonText(canonicalize(nested, keepOrder)) : item;
  }
  if (Array.isArray(item)) {
    const children = item.map((entry) => canonicalize(entry, keepOrder));
    if (keepOrder || !isRecordList(children)) return children;
    return children.map((entry) => [contentSignature(entry), entry]).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, entry]) => entry);
  }
  if (item && typeof item === "object") return Object.fromEntries(Object.keys(item).sort().map((name) => [name, canonicalize(item[name], keepOrder)]));
  return item;
}

// ---------------------------------------------------------------- the run's clock (pure)

const MINUTE_MS = 60_000;
const pad2 = (value) => String(value).padStart(2, "0");
/** Minutes after midnight of "HH:MM". Pure. */
export function minuteOfTime(time) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(time ?? ""));
  if (!match) throw new LocalError(`Not a local time: ${JSON.stringify(time)}.`, { exitCode: 2 });
  return Number(match[1]) * 60 + Number(match[2]);
}
/** "HH:MM" of minutes after midnight. Pure. */
export const timeOfMinute = (minute) => `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`;
/** The 12-hour label the product prints for "HH:MM", such as "11:41 PM". Pure. */
export function labelOfTime(time) {
  const minute = minuteOfTime(time);
  const hour = Math.floor(minute / 60);
  return `${hour % 12 === 0 ? 12 : hour % 12}:${pad2(minute % 60)} ${hour < 12 ? "AM" : "PM"}`;
}
/** The instant (epoch ms) of a local date and time in `timezone`. Pure. */
export function zonedMs(date, time, timezone) {
  return Temporal.PlainDateTime.from(`${date}T${time}`).toZonedDateTime(timezone, { disambiguation: "compatible" }).epochMilliseconds;
}
/** `{ date, time, minute }` of an instant in `timezone`. Pure. */
export function localParts(ms, timezone) {
  const zoned = Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timezone);
  return { date: zoned.toPlainDate().toString(), time: `${pad2(zoned.hour)}:${pad2(zoned.minute)}`, minute: zoned.hour * 60 + zoned.minute, second: zoned.second };
}

/**
 * How long to wait before a smoke starts, so the whole run (seed included) stays inside
 * one local day: 0, or the time until 5 seconds after the next local midnight when fewer
 * than MIN_MINUTES_BEFORE_MIDNIGHT minutes are left. Pure.
 */
export function midnightWaitMs(nowMs, timezone, minMinutes = MIN_MINUTES_BEFORE_MIDNIGHT) {
  const { minute, second } = localParts(nowMs, timezone);
  const leftSeconds = (24 * 60 - minute) * 60 - second;
  return leftSeconds >= minMinutes * 60 ? 0 : leftSeconds * 1000 + 5_000;
}

/**
 * Today's busy intervals, in local minutes, from list_occurrences output: Unresolved items
 * only (the move rule ignores marked ones). An exact item blocks ASSUMED_ITEM_MINUTES per
 * item starting at that minute (a routine's steps share a start and add up); a range item
 * blocks its whole range. Pure.
 */
export function busyFromOccurrences(occurrences, { today, timezone }) {
  const counts = new Map();
  const busy = [];
  for (const item of occurrences ?? []) {
    if (item?.status !== "unresolved" || item.local_date !== today) continue;
    const startAt = item.effective_start_at ?? item.scheduled_for;
    if (item.schedule?.kind === "range" && item.schedule.start_time && item.schedule.end_time) {
      const from = minuteOfTime(item.schedule.start_time);
      const to = minuteOfTime(item.schedule.end_time);
      busy.push({ start: from, end: to > from ? to : 24 * 60 });
      continue;
    }
    if (!startAt) continue;
    const start = localParts(Date.parse(startAt), timezone).minute;
    counts.set(start, (counts.get(start) ?? 0) + 1);
  }
  for (const [start, count] of counts) busy.push({ start, end: start + count * ASSUMED_ITEM_MINUTES });
  return busy.sort((a, b) => a.start - b.start || a.end - b.end);
}

/**
 * The smoke Behavior's time and the time it moves to, for a run whose local clock reads
 * `nowMinute` (minutes after midnight). The move target is the first minute that
 *  - is at least 2 minutes ahead (the move rule refuses a time more than 1 minute past),
 *  - leaves the Behavior's own time (one minute later) on the same day,
 *  - with the Behavior's length, stays MOVE_GAP_MINUTES clear of every busy interval,
 *  - and is 1, 2 or 3 past a multiple of five, so neither time nor either end is ever a
 *    multiple of five: seeded times, the fixed opportunity and the product's suggested
 *    times all are, so the normaliser can replace the chosen times by value safely.
 * Returns `{ start, moveTo }` ("HH:MM"), or `{ wait: true, reason }` when nothing fits today. Pure.
 */
export function chooseSmokeTimes({ nowMinute, busy = [], lengthMinutes = SMOKE_TIMES.lengthMinutes }) {
  for (let move = nowMinute + 2; move + 1 < 24 * 60; move += 1) {
    if (![1, 2, 3].includes(move % 5)) continue;
    const clear = busy.every((block) => move + lengthMinutes <= block.start - MOVE_GAP_MINUTES || move >= block.end + MOVE_GAP_MINUTES);
    if (clear) return { start: timeOfMinute(move + 1), moveTo: timeOfMinute(move) };
  }
  return { wait: true, reason: `no free minute is left today after ${timeOfMinute(nowMinute)} for the move` };
}

const ISO_INSTANT = /(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})/g;
const CLOCK_LABEL = /(?<![\d:])(1[0-2]|[1-9]):([0-5]\d)\s?(AM|PM)\b/g;
const CLOCK_TIME = /(?<![\dT:])([01]\d|2[0-3]):([0-5]\d)(?![\d:])(?!\s?[AP]M\b)/g;
const CALENDAR_DATE = /(?<![\d<])(\d{4})-(\d{2})-(\d{2})(?!\d)/g;

/**
 * What a run's clock replaces, from `clock` = { today, timezone, start, moveTo,
 * lengthMinutes, from, to, nowScopes }: the chosen times (and their ends, as local times,
 * labels and instants on today), the minutes from `from` to one minute after `to` (ISO instants around
 * the run) inside the records `nowScopes` names ({ id: null | [keys] }), and dates. Pure.
 */
function clockTables(clock) {
  const length = clock.lengthMinutes ?? SMOKE_TIMES.lengthMinutes;
  const tokens = [];
  for (const [name, time] of [["smoke_start", clock.start], ["smoke_move_to", clock.moveTo]]) {
    if (!time) continue;
    tokens.push([`<${name}>`, minuteOfTime(time)], [`<${name}_end>`, minuteOfTime(time) + length]);
  }
  const byTime = new Map();
  const byLabel = new Map();
  const byInstant = new Map();
  for (const [token, minute] of tokens) {
    const time = timeOfMinute(minute % (24 * 60));
    byTime.set(time, token);
    byLabel.set(labelOfTime(time), token);
    const dayOffset = Math.floor(minute / (24 * 60));
    byInstant.set(zonedMs(addDays(clock.today, dayOffset), time, clock.timezone), token);
  }
  const nowTimes = new Set();
  const nowLabels = new Set();
  let fromMinuteMs = null;
  let toMinuteMs = null;
  if (clock.from && clock.to) {
    fromMinuteMs = Math.floor(Date.parse(clock.from) / MINUTE_MS) * MINUTE_MS;
    // One minute past the end: the product rounds some "now" times up (end_behavior ends at the next minute).
    toMinuteMs = Math.floor(Date.parse(clock.to) / MINUTE_MS) * MINUTE_MS + MINUTE_MS;
    for (let at = fromMinuteMs; at <= toMinuteMs && at - fromMinuteMs <= 24 * 60 * MINUTE_MS; at += MINUTE_MS) {
      const { time } = localParts(at, clock.timezone);
      nowTimes.add(time);
      nowLabels.add(labelOfTime(time));
    }
  }
  const scopes = new Map(Object.entries(clock.nowScopes ?? {}).filter(([id]) => id).map(([id, keys]) => [id.toLowerCase(), keys]));
  const todayEpoch = Temporal.PlainDate.from(clock.today);
  const relative = (date) => {
    let days;
    try { days = Temporal.PlainDate.from(date).since(todayEpoch, { largestUnit: "days" }).days; } catch { return date; }
    return days === 0 ? "<today>" : `<today${days > 0 ? "+" : ""}${days}>`;
  };
  return { byTime, byLabel, byInstant, nowTimes, nowLabels, fromMinuteMs, toMinuteMs, scopes, relative };
}

/** One string with the clock's replacements; `inNow` when it belongs to a now-derived record. Pure. */
function replaceClock(text, tables, inNow) {
  const inWindow = (ms) => inNow && tables.fromMinuteMs !== null && ms >= tables.fromMinuteMs && ms < tables.toMinuteMs + MINUTE_MS;
  return text
    .replace(ISO_INSTANT, (match, date) => {
      const ms = Date.parse(match);
      if (Number.isNaN(ms)) return match;
      if (inWindow(ms)) return "<now>";
      if (ms % MINUTE_MS === 0 && tables.byInstant.has(ms)) return tables.byInstant.get(ms);
      return `${tables.relative(date)}${match.slice(date.length)}`;
    })
    .replace(CLOCK_LABEL, (match, hour, minute, half) => {
      const label = `${hour}:${minute} ${half}`;
      if (inNow && tables.nowLabels.has(label)) return "<now>";
      return tables.byLabel.get(label) ?? match;
    })
    .replace(CLOCK_TIME, (match) => (inNow && tables.nowTimes.has(match) ? "<now>" : tables.byTime.get(match) ?? match))
    .replace(CALENDAR_DATE, (match) => tables.relative(match));
}

/**
 * The run's clock applied to a value, before ids are numbered: see clockTables. A record
 * whose `id` is in `nowScopes` has its now-minute values replaced, in every field (null)
 * or only in the named keys. Pure.
 */
export function applyClock(value, clock) {
  const tables = clockTables(clock);
  const walk = (item, inNow) => {
    if (typeof item === "string") {
      const nested = parseJsonText(item);
      return nested ? JSON.stringify(walk(nested, inNow)) : replaceClock(item, tables, inNow);
    }
    if (Array.isArray(item)) return item.map((entry) => walk(entry, inNow));
    if (item && typeof item === "object") {
      const scope = typeof item.id === "string" && tables.scopes.has(item.id.toLowerCase()) ? tables.scopes.get(item.id.toLowerCase()) : undefined;
      return Object.fromEntries(Object.keys(item).map((name) => {
        const childNow = inNow || scope === null || (Array.isArray(scope) && scope.includes(name));
        return [name, walk(item[name], childNow)];
      }));
    }
    return item;
  };
  return walk(value, false);
}

/**
 * Replace ids with <id:N> and volatile fields with <key>, so two runs over the same seeded
 * data compare equal:
 *  - with `clock` (a smoke run's), dates become relative to its day and times taken from
 *    the clock become tokens first (applyClock);
 *  - a list of records (objects with an `id`) is put in content order, because the seed
 *    gives rows equal timestamps and the database then breaks ties by random id
 *    (`keepOrder` skips this, for the served-order hash);
 *  - ids are numbered by the records that carry them (their own `id` field, in content
 *    order) and then by first appearance elsewhere, so an id in the input and the same id
 *    in the output share a number, and a list of ids is put in number order;
 *  - JSON held in a string (fetch's `text`) is normalised the same way.
 * `--raw` output keeps the served order. Pure: pass `ids` (a Map) to share numbering.
 */
export function normalizeResult(value, { ids = new Map(), clock = null, keepOrder = false } = {}) {
  const number = (raw) => {
    const key = raw.toLowerCase();
    if (!ids.has(key)) ids.set(key, `<id:${ids.size + 1}>`);
    return ids.get(key);
  };
  const canonical = canonicalize(clock ? applyClock(value, clock) : value, keepOrder);
  const numberRecords = (item) => {
    if (item instanceof JsonText) return numberRecords(item.value);
    if (Array.isArray(item)) { item.forEach(numberRecords); return; }
    if (item && typeof item === "object") {
      if (typeof item.id === "string") for (const match of item.id.match(UUID) ?? []) number(match);
      for (const name of Object.keys(item)) numberRecords(item[name]);
    }
  };
  numberRecords(canonical);
  const walk = (item, key) => {
    if (item instanceof JsonText) return JSON.stringify(walk(item.value, null), null, 2);
    if (typeof item === "string") return key !== null && VOLATILE.has(key) ? `<${key}>` : item.replace(UUID, number);
    if (typeof item === "number" && key !== null && VOLATILE.has(key)) return `<${key}>`;
    if (Array.isArray(item)) {
      const walked = item.map((entry) => walk(entry, null));
      return !keepOrder && walked.length > 1 && walked.every((entry) => typeof entry === "string" && ID_PLACEHOLDER.test(entry))
        ? [...walked].sort((a, b) => Number(ID_PLACEHOLDER.exec(a)[1]) - Number(ID_PLACEHOLDER.exec(b)[1]))
        : walked;
    }
    if (item && typeof item === "object") return Object.fromEntries(Object.keys(item).map((name) => [name, walk(item[name], name)]));
    return item;
  };
  return walk(canonical, null);
}

/** Pretty JSON with sorted keys and a trailing newline. Pure. */
export function stableJson(value) {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** Keys diff ignores at any depth: timings and run facts. */
export const DIFF_IGNORED_KEYS = Object.freeze(["ms", "timings", "run"]);

/** Every difference between two JSON values as `{ path, a, b }`. Missing is `undefined`. Pure. */
export function diffValues(a, b, path = "$", ignored = new Set(DIFF_IGNORED_KEYS)) {
  if (Object.is(a, b)) return [];
  const bothArrays = Array.isArray(a) && Array.isArray(b);
  const bothObjects = !bothArrays && a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b);
  if (bothArrays) {
    const differences = [];
    for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
      differences.push(...diffValues(a[index], b[index], `${path}[${index}]`, ignored));
    }
    return differences;
  }
  if (bothObjects) {
    const differences = [];
    for (const key of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
      if (ignored.has(key)) continue;
      differences.push(...diffValues(a[key], b[key], `${path}.${key}`, ignored));
    }
    return differences;
  }
  return [{ path, a, b }];
}

/**
 * Compare two folders' documents: `{ name: parsedJson }` each. Both are normalised first, so a
 * --raw folder compares with a normalised one. Pure.
 */
export function diffDocuments(left, right) {
  const names = [...new Set([...Object.keys(left), ...Object.keys(right)])].sort();
  const files = names.map((name) => {
    if (!(name in left)) return { name, state: "only-b", differences: [] };
    if (!(name in right)) return { name, state: "only-a", differences: [] };
    const differences = diffValues(normalizeResult(left[name]), normalizeResult(right[name]));
    return { name, state: differences.length === 0 ? "same" : "differs", differences };
  });
  return { files, identical: files.every((file) => file.state === "same") };
}

// ---------------------------------------------------------------- the smoke plan (pure)

/** A local date `days` after `date` (YYYY-MM-DD). Pure. */
export function addDays(date, days) {
  const [year, month, day] = date.split("-").map(Number);
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return moved.toISOString().slice(0, 10);
}

const SMOKE_TITLE = "Smoke check-in";
const OPPORTUNITY_TITLE = "Smoke stretch";
const key = (state, step) => `local-mcp-${state.run}-${step}`;
const firstOf = (list) => (Array.isArray(list) && list.length > 0 ? list[0] : null);

/** `expect: "refused"` marks a step whose write must be refused; every other write must be applied. */
function step(id, tool, input, { needs = [], save = null, cleanup = false, expect = null } = {}) {
  return Object.freeze({ id, tool, input, needs: Object.freeze(needs), save, cleanup, expect });
}

/** Keep the newest revision of whatever a write returned, so the next guarded write passes. */
function saveBehavior(name) {
  return (output, state) => {
    if (output?.behavior?.id) { state[`${name}Id`] = output.behavior.id; state[`${name}Revision`] = output.behavior.revision; }
  };
}
function saveOccurrence(output, state) {
  const occurrence = output?.occurrence ?? null;
  if (occurrence?.id) { state.occurrenceId = occurrence.id; state.occurrenceRevision = occurrence.revision; }
}
function savePeriod(output, state) {
  if (output?.period?.id) { state.periodId = output.period.id; state.periodRevision = output.period.revision; }
}

/**
 * The smoke recipes, in dependency order. `input(state)` builds the input from what earlier
 * steps saved; `needs` names those state keys. Every registry tool must appear as the
 * `tool` of at least one non-cleanup step (smokeCoverage checks it, and smoke refuses to
 * run otherwise), so a new tool cannot ship without a recipe.
 */
export const SMOKE_PLAN = Object.freeze([
  step("context", "get_account_context", () => ({}), {
    save: (output, state) => {
      state.today = output.today_local_date;
      state.timezone = output.timezone;
      state.nowMinute = typeof output.local_time === "string" ? minuteOfTime(output.local_time) : null;
      state.startedAt = output.now;
    },
  }),
  // Today's items, so the Behavior's time and its move target avoid them (chooseSmokeTimes).
  step("day", "list_occurrences", (state) => ({ start_local_date: state.today, end_local_date: state.today }), {
    needs: ["today", "timezone", "nowMinute"],
    save: (output, state) => {
      const choice = chooseSmokeTimes({ nowMinute: state.nowMinute, busy: busyFromOccurrences(output.occurrences, state) });
      state.times = choice.wait ? null : choice;
      state.timesProblem = choice.wait ? choice.reason : null;
    },
  }),
  step("categories", "list_categories", () => ({}), { save: (output, state) => { state.categoryId = firstOf(output.categories)?.id ?? null; } }),
  step("behaviors", "list_behaviors", () => ({ hierarchy: "top_level" }), {
    save: (output, state) => { state.routineId = (output.behaviors ?? []).find((item) => (item.sub_behaviors ?? []).length > 0)?.id ?? null; },
  }),
  step("create", "create_behavior", (state) => ({
    title: SMOKE_TITLE, description: "Created by npm run local:mcp -- smoke.", default_duration_minutes: 5,
    // Optional, so a broken list_categories fails alone instead of every step after it.
    ...(state.categoryId ? { category_id: state.categoryId } : {}),
    schedules: [{ recurrence: { frequency: "daily", interval: 1 }, time_entries: [{ kind: "exact", start_time: state.times.start }] }],
    idempotency_key: key(state, "create"),
  }), { needs: ["times"], save: saveBehavior("behavior") }),
  step("get-behavior", "get_behavior", (state) => ({ behavior_id: state.behaviorId }), { needs: ["behaviorId"] }),
  step("update-behavior", "update_behavior", (state) => ({
    behavior_id: state.behaviorId, expected_revision: state.behaviorRevision, title: `${SMOKE_TITLE} (renamed)`, idempotency_key: key(state, "update"),
  }), { needs: ["behaviorId", "behaviorRevision"], save: saveBehavior("behavior") }),
  step("pause", "pause_behavior", (state) => ({
    behavior_id: state.behaviorId, from_on: addDays(state.today, 3), back_on: addDays(state.today, 6), expected_revision: state.behaviorRevision,
    idempotency_key: key(state, "pause"),
  }), { needs: ["behaviorId", "behaviorRevision", "today"], save: saveBehavior("behavior") }),
  step("resume", "resume_behavior", (state) => ({
    behavior_id: state.behaviorId, expected_revision: state.behaviorRevision, idempotency_key: key(state, "resume"),
  }), { needs: ["behaviorId", "behaviorRevision"], save: saveBehavior("behavior") }),
  step("occurrences", "list_occurrences", (state) => ({
    start_local_date: state.today, end_local_date: state.today, behavior_ids: [state.behaviorId],
  }), { needs: ["behaviorId", "today"], save: (output, state) => saveOccurrence({ occurrence: firstOf(output.occurrences) }, state) }),
  step("get-occurrence", "get_occurrence", (state) => ({ occurrence_id: state.occurrenceId }), { needs: ["occurrenceId"], save: saveOccurrence }),
  step("move", "move_occurrence_for_day", (state) => ({
    occurrence_id: state.occurrenceId, start_time: state.times.moveTo, expected_revision: state.occurrenceRevision, idempotency_key: key(state, "move"),
  }), { needs: ["occurrenceId", "occurrenceRevision", "times"], save: saveOccurrence }),
  step("revert", "revert_occurrence_move", (state) => ({
    occurrence_id: state.occurrenceId, expected_revision: state.occurrenceRevision, idempotency_key: key(state, "revert"),
  }), { needs: ["occurrenceId", "occurrenceRevision"], save: saveOccurrence }),
  step("status", "set_occurrence_status", (state) => ({
    occurrence_id: state.occurrenceId, status: "completed", expected_status: "unresolved", idempotency_key: key(state, "status"),
  }), { needs: ["occurrenceId"], save: saveOccurrence }),
  step("note", "update_occurrence_note", (state) => ({
    occurrence_id: state.occurrenceId, note: "Smoke note.\nSecond line.", expected_revision: state.occurrenceRevision,
  }), { needs: ["occurrenceId", "occurrenceRevision"], save: saveOccurrence }),
  step("routine-status", "set_parent_occurrence_status", (state) => ({
    parent_behavior_id: state.routineId, local_date: state.today, status: "completed", idempotency_key: key(state, "routine"),
  }), { needs: ["routineId", "today"] }),
  step("day-notes", "list_day_notes", (state) => ({ start_local_date: addDays(state.today, -3), end_local_date: state.today }), {
    needs: ["today"],
    save: (output, state) => { state.dayNoteRevision = (output.day_notes ?? []).find((item) => item.local_date === state.today)?.revision ?? null; },
  }),
  step("day-note", "update_day_note", (state) => ({
    local_date: state.today, note: "Smoke day note.", ...(state.dayNoteRevision ? { expected_revision: state.dayNoteRevision } : {}),
    idempotency_key: key(state, "day-note"),
  }), { needs: ["today"] }),
  step("periods", "list_periods", (state) => ({ start_local_date: addDays(state.today, -7), end_local_date: addDays(state.today, 30) }), { needs: ["today"] }),
  // Ongoing and started in the past, because end_period ends a Period today and refuses one that has not started.
  step("create-period", "create_period", (state) => ({
    label: "Smoke trip", start_local_date: addDays(state.today, -20), end_local_date: null, note: "Created by the smoke.",
    idempotency_key: key(state, "create-period"),
  }), { needs: ["today"], save: savePeriod }),
  step("update-period", "update_period", (state) => ({
    period_id: state.periodId, expected_revision: state.periodRevision, label: "Smoke trip (renamed)", note: "Updated by the smoke.",
    idempotency_key: key(state, "update-period"),
  }), { needs: ["periodId", "periodRevision"], save: savePeriod }),
  step("end-period", "end_period", (state) => ({
    period_id: state.periodId, expected_revision: state.periodRevision, idempotency_key: key(state, "end-period"),
  }), { needs: ["periodId", "periodRevision"], save: savePeriod }),
  step("create-opportunity", "create_behavior", (state) => ({
    title: OPPORTUNITY_TITLE, schedules: [], is_opportunity: true, default_duration_minutes: 10, idempotency_key: key(state, "create-opportunity"),
  }), { save: saveBehavior("opportunity") }),
  // Done now: the product takes its time from the clock, so the normaliser shows it as <now>.
  step("log-opportunity", "add_opportunity_occurrence", (state) => ({
    behavior_id: state.opportunityId, mark_completed: true, idempotency_key: key(state, "log-opportunity"),
  }), { needs: ["opportunityId"], save: (output, state) => { state.loggedOccurrenceId = output?.occurrence?.id ?? null; } }),
  // Unmarked, so it can be removed again (a marked one is refused with reason "marked").
  step("add-opportunity", "add_opportunity_occurrence", (state) => ({
    behavior_id: state.opportunityId, start_time: SMOKE_TIMES.opportunity, idempotency_key: key(state, "add-opportunity"),
  }), {
    needs: ["opportunityId"],
    save: (output, state) => { state.opportunityOccurrenceId = output?.occurrence?.id ?? null; state.opportunityOccurrenceRevision = output?.occurrence?.revision ?? null; },
  }),
  step("remove-opportunity", "remove_opportunity_occurrence", (state) => ({
    occurrence_id: state.opportunityOccurrenceId, expected_revision: state.opportunityOccurrenceRevision, idempotency_key: key(state, "remove-opportunity"),
  }), { needs: ["opportunityOccurrenceId", "opportunityOccurrenceRevision"] }),
  step("timeline", "get_timeline", () => ({}), {}),
  step("adherence", "get_adherence_summary", (state) => ({ start_local_date: addDays(state.today, -9), end_local_date: state.today }), { needs: ["today"] }),
  step("search", "search", () => ({ query: "walk" }), {}),
  step("fetch", "fetch", (state) => ({ id: `behavior:${state.behaviorId}` }), { needs: ["behaviorId"] }),
  step("archive", "archive_behavior", (state) => ({
    behavior_id: state.behaviorId, archive_note: "Archived by the smoke.", expected_revision: state.behaviorRevision, idempotency_key: key(state, "archive"),
  }), { needs: ["behaviorId", "behaviorRevision"], save: saveBehavior("behavior") }),
  step("restore", "restore_behavior", (state) => ({ behavior_id: state.behaviorId, idempotency_key: key(state, "restore") }), {
    needs: ["behaviorId"], save: saveBehavior("behavior"),
  }),
  step("end", "end_behavior", (state) => ({
    behavior_id: state.behaviorId, expected_revision: state.behaviorRevision, idempotency_key: key(state, "end"),
  }), { needs: ["behaviorId", "behaviorRevision"], save: saveBehavior("behavior") }),
  // Leaves the account as it found it apart from history: the opportunity is archived too.
  step("archive-opportunity", "archive_behavior", (state) => ({
    behavior_id: state.opportunityId, idempotency_key: key(state, "archive-opportunity"),
  }), { needs: ["opportunityId"], cleanup: true }),
]);

/** The state keys each step's `save` writes (tests check this against the plan), for --only. */
const PROVIDES = Object.freeze({
  context: ["today", "timezone", "nowMinute", "startedAt"], day: ["times", "timesProblem"], categories: ["categoryId"], behaviors: ["routineId"], create: ["behaviorId", "behaviorRevision"],
  "update-behavior": ["behaviorRevision"], pause: ["behaviorRevision"], resume: ["behaviorRevision"],
  occurrences: ["occurrenceId", "occurrenceRevision"], "get-occurrence": ["occurrenceRevision"], move: ["occurrenceRevision"],
  revert: ["occurrenceRevision"], status: ["occurrenceRevision"], note: ["occurrenceRevision"], "day-notes": ["dayNoteRevision"],
  "create-period": ["periodId", "periodRevision"], "update-period": ["periodRevision"], "end-period": ["periodRevision"],
  "create-opportunity": ["opportunityId", "opportunityRevision"], "log-opportunity": ["loggedOccurrenceId"],
  "add-opportunity": ["opportunityOccurrenceId", "opportunityOccurrenceRevision"],
  archive: ["behaviorRevision"], restore: ["behaviorRevision"], end: ["behaviorRevision"],
});
export const SMOKE_PROVIDES = PROVIDES;
/** Pseudo-names --only accepts besides tool names. */
export const SMOKE_EXTRAS = Object.freeze(["apps", "probes"]);
/** The MCP Apps view tools, which the route lists after the registry while CADENCE_MCP_APPS is on. */
const VIEW_TOOLS = Object.freeze([...acceptanceRegistry.transport.tools]);
/** What the smoke run sends each view tool. */
const viewToolInput = (tool, state) => {
  if (tool === "show_day" && state.today) return { date: state.today };
  // A preview saves nothing, so this Behavior never exists.
  if (tool === "preview_behavior") return { create: { title: "Local smoke preview", schedules: [{ recurrence: { frequency: "daily", interval: 1 }, time_entries: [{ kind: "exact", start_time: "08:00" }] }] } };
  return {};
};

/** `{ missing, unknown }`: registry tools without a recipe, and recipes for tools the registry lacks. Pure. */
export function smokeCoverage(registryNames, plan = SMOKE_PLAN) {
  const covered = new Set(plan.filter((item) => !item.cleanup).map((item) => item.tool));
  const known = new Set(registryNames);
  return {
    missing: registryNames.filter((name) => !covered.has(name)),
    unknown: [...new Set(plan.map((item) => item.tool))].filter((name) => !known.has(name)),
  };
}

/**
 * The steps to run for `only` (tool names), in plan order: the steps of those tools plus,
 * for each thing a chosen step needs, the latest earlier step that provides it, transitively.
 * Every write that changes a revision provides it, so the chosen chain always carries the
 * current revision. All steps when `only` is empty. Pure.
 */
export function selectSteps(only = [], plan = SMOKE_PLAN, provides = PROVIDES) {
  if (only.length === 0) return [...plan];
  const chosen = new Set();
  const choose = (index) => {
    if (chosen.has(index)) return;
    chosen.add(index);
    for (const need of plan[index].needs) {
      for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
        if ((provides[plan[earlier].id] ?? []).includes(need)) { choose(earlier); break; }
      }
    }
  };
  plan.forEach((item, index) => { if (only.includes(item.tool) && !item.cleanup) choose(index); });
  return plan.filter((_, index) => chosen.has(index));
}

/** Which names in `only` are neither registry tools, view tools nor extras. Pure. */
export function unknownOnlyNames(only, registryNames) {
  return only.filter((name) => !registryNames.includes(name) && !SMOKE_EXTRAS.includes(name) && !VIEW_TOOLS.includes(name));
}

/**
 * The must-fail probes: what to call and what counts as the right refusal. `state` holds the
 * smoke's ids and `foreign` another account's ids (null when the stack has no other account).
 */
export function smokeProbes(state, foreign) {
  const anyId = state.occurrenceId ?? "00000000-0000-4000-8000-000000000000";
  return [
    { id: "unknown-tool", grant: "full", tool: "not_a_cadence_tool", input: {}, expect: { code: "invalid_input" } },
    { id: "invalid-input", grant: "full", tool: "set_occurrence_status", input: { occurrence_id: anyId, status: "missed" }, expect: { code: "invalid_input" } },
    { id: "write-on-read-grant", grant: "read", tool: "create_behavior",
      input: { title: "Must not exist", schedules: [{ recurrence: { frequency: "daily", interval: 1 }, time_entries: [{ kind: "exact", start_time: "09:00" }] }] },
      expect: { code: "insufficient_scope", routeStatus: 403, challengeScope: "cadence.behaviors.write" } },
    { id: "foreign-behavior", grant: "full", tool: "get_behavior", input: { behavior_id: foreign?.behaviorId ?? null }, expect: { code: "not_found" }, skip: !foreign?.behaviorId },
    { id: "foreign-occurrence", grant: "full", tool: "get_occurrence", input: { occurrence_id: foreign?.occurrenceId ?? null }, expect: { code: "not_found" }, skip: !foreign?.occurrenceId },
  ];
}

/** Whether a probe's reply is the refusal it expects. Returns a reason string when it is not. Pure. */
export function judgeProbe(probe, reply) {
  if (reply.ok) return `expected ${probe.expect.code}, but the call succeeded`;
  const code = reply.error?.code ?? null;
  if (code !== probe.expect.code) return `expected ${probe.expect.code}, got ${code ?? "no error code"}`;
  if (!reply.outputValid) return "the error does not match the integration error schema";
  if (reply.via === "route" && probe.expect.routeStatus && reply.http?.status !== probe.expect.routeStatus) {
    return `expected HTTP ${probe.expect.routeStatus}, got ${reply.http?.status}`;
  }
  if (reply.via === "route" && probe.expect.challengeScope && !String(reply.http?.wwwAuthenticate ?? "").includes(probe.expect.challengeScope)) {
    return `expected a WWW-Authenticate step-up naming ${probe.expect.challengeScope}`;
  }
  return null;
}

/**
 * What is wrong with one recipe call, or null when it did what the recipe meant: it ran,
 * succeeded, its output matches the schema, and a write was applied. A refused write
 * (outcome "refused") fails, unless the step declares `expect: "refused"`, which then
 * fails when the write was applied instead. Pure.
 */
export function judgeStep(item, reply) {
  if (reply.skipped) return `skipped: ${reply.error?.message ?? "a prerequisite step did not run"}`;
  if (!reply.ok) return `error ${reply.error?.code ?? "?"}: ${reply.error?.message ?? ""}`.trim();
  if (!reply.outputValid) return `output does not match the ${reply.tool} schema`;
  const refused = reply.output?.outcome === "refused";
  if (item.expect === "refused") return refused ? null : `expected a refusal, but the outcome was ${reply.output?.outcome ?? "not a refusal"}`;
  if (refused) {
    const refusal = reply.output.refusal ?? {};
    return `refused (${refusal.reason ?? "no reason"}): ${refusal.message ?? "the write did not happen"}`;
  }
  return null;
}

/**
 * A tool's verdict from its calls (`{ ok, outputValid }` each, where ok is judgeStep's
 * answer): ok only when it ran at least once and every call passed. Pure.
 */
export function toolVerdict(calls) {
  return {
    ok: calls.length > 0 && calls.every((call) => call.ok && call.outputValid),
    calls: calls.length,
    outputValid: calls.every((call) => call.outputValid),
  };
}

/** What a result says beyond ok, for the one-line report: a refusal, a no-op. Pure. */
export function outcomeNote(output) {
  if (!output || typeof output !== "object") return "";
  if (typeof output.outcome === "string") return `outcome=${output.outcome}${output.refusal?.reason ? `(${output.refusal.reason})` : ""}`;
  if (output.changed === false) return "changed=false";
  return "";
}

// ---------------------------------------------------------------- the bundled caller

/** Clients of this tool whose process is gone. Pure. */
export function staleClientIds(clientIds, { alive = isPidAlive } = {}) {
  return clientIds.filter((clientId) => {
    const match = new RegExp(`^${CLIENT_PREFIX}(\\d+)-`).exec(clientId);
    return match ? !alive(Number(match[1])) : false;
  });
}

function deleteClients(clientIds) {
  if (clientIds.length === 0) return 0;
  // Grants, tokens, rate-limit counters, activity and idempotency records cascade from the client.
  const list = clientIds.map(sqlLiteral).join(", ");
  return Number(localSql(`with gone as (delete from cadence_oauth_private.clients where client_id in (${list}) returning 1) select count(*) from gone`) || 0);
}

function sweepStaleClients() {
  const rows = localSql(`select client_id from cadence_oauth_private.clients where client_id like '${CLIENT_PREFIX}%'`);
  return deleteClients(staleClientIds(rows.split("\n").filter(Boolean)));
}

/**
 * The environment for the bundled entry. With a stack: the proven local app environment.
 * Without one (`list`): only the safe base, every dotenv name blank, and the MCP Apps flag,
 * proven through @next/env the same way.
 */
function entryEnvironment({ repoDir, stack }) {
  if (stack) return createLocalAppEnv({ repoDir, stack, port: DEFAULT_APP_PORT, baseEnv: process.env }).env;
  const { dotenvLocalKeyNames, dotenvExampleKeyNames } = readDotenvKeyNames(repoDir);
  const names = [...dotenvLocalKeyNames, ...dotenvExampleKeyNames];
  const env = {
    ...safeBaseEnv(process.env, { dotenvNames: names }), ...Object.fromEntries(names.map((name) => [name, ""])),
    NODE_ENV: "development", CADENCE_MCP_APPS: "true", NEXT_TELEMETRY_DISABLED: "1",
  };
  proveLocalAppEnv(env, repoDir);
  return env;
}

/** This tool's per-process bundle files (`mcp.<pid>.<hex>.mjs`) whose process is gone. Pure. */
export function staleBundleFiles(names, { alive = isPidAlive } = {}) {
  return names.filter((name) => {
    const match = /^mcp\.(\d+)\.[0-9a-f]{8}\.mjs$/.exec(name);
    return match ? !alive(Number(match[1])) : false;
  });
}

/**
 * The per-process bundle and the shared, appended log, both in the worktree's own folder
 * only: `list` must work without the shared state folder (whose socket path can be too
 * long for a stack, which list does not need). Each process bundles to its own file, so
 * parallel calls in one worktree never start a half-written bundle; the file is removed
 * when the process exits, and files of dead processes are swept.
 */
function callerFiles(repoDir) {
  const dir = worktreeStateDir(repoDir);
  const bundlesDir = join(dir, "bundles");
  const logsDir = join(dir, "logs");
  ensurePrivateDir(bundlesDir);
  ensurePrivateDir(logsDir);
  for (const name of staleBundleFiles(readdirSync(bundlesDir))) rmSync(join(bundlesDir, name), { force: true });
  return { outfile: join(bundlesDir, `mcp.${process.pid}.${randomUUID().slice(0, 8)}.mjs`), logFile: join(logsDir, "mcp.log") };
}

/** esbuild with the shared bundle options (bundle.mjs), to a file this process owns. */
async function bundleCaller(repoDir, outfile) {
  try {
    await build(bundleOptions({ entry: ENTRY, outfile, repoDir }));
  } catch (error) {
    const messages = Array.isArray(error?.errors)
      ? error.errors.slice(0, 12).map((problem) => `${problem.location ? `${problem.location.file}:${problem.location.line}: ` : ""}${problem.text}`)
      : [error instanceof Error ? error.message : String(error)];
    throw new LocalError(`Could not bundle ${ENTRY}; the working tree does not compile for it.`, {
      details: messages, fix: "npm run --silent typecheck   # shows the same errors with types", exitCode: 2,
    });
  }
}

/** Opens mcp.log for appending (rotating it past LOG_ROTATE_BYTES), writes a header, returns `{ fd, offset }`. */
function openLog(logFile, header) {
  try { if (statSync(logFile).size > LOG_ROTATE_BYTES) renameSync(logFile, `${logFile}.1`); } catch { /* no log yet */ }
  const fd = openSync(logFile, "a", 0o600);
  writeSync(fd, `\n--- ${header}\n`);
  let offset = 0;
  try { offset = statSync(logFile).size; } catch { offset = 0; }
  return { fd, offset };
}

/** Starts the bundled entry and returns `{ request(op, fields), close(), logFile }`. */
export async function openCaller({ repoDir, stack = null, log = note }) {
  const env = entryEnvironment({ repoDir, stack });
  const { outfile, logFile } = callerFiles(repoDir);
  const removeBundle = () => { rmSync(outfile, { force: true }); };
  process.once("exit", removeBundle);
  const started = Date.now();
  try {
    await bundleCaller(repoDir, outfile);
  } catch (error) {
    removeBundle();
    process.removeListener("exit", removeBundle);
    throw error;
  }
  log(`local:mcp: bundled ${ENTRY} from the working tree in ${((Date.now() - started) / 1000).toFixed(2)}s`);
  const { fd: logFd, offset: logOffset } = openLog(logFile, `local:mcp pid ${process.pid} at ${new Date().toISOString()}`);
  const logTail = (lines = 8) => readLogTail(logFile, logOffset, lines);
  const child = spawn(process.execPath, ["--enable-source-maps", outfile], { cwd: repoDir, env, stdio: ["pipe", logFd, logFd, "pipe"] });
  closeSync(logFd);
  activeChildren.add(child);
  const pending = new Map();
  let nextId = 0;
  let exited = null;
  const replies = createInterface({ input: child.stdio[3] });
  replies.on("line", (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.ok) waiter.done(message.result);
    else waiter.fail(new LocalError(`The bundled caller failed: ${message.error}`, { details: logTail(), fix: `less ${relative(repoDir, logFile)}`, exitCode: 2 }));
  });
  child.once("exit", (code, signal) => {
    exited = { code, signal };
    activeChildren.delete(child);
    removeBundle();
    process.removeListener("exit", removeBundle);
    for (const waiter of pending.values()) {
      waiter.fail(new LocalError(`The bundled caller exited (${signal ?? code}) before answering.`, { details: logTail(), fix: `less ${relative(repoDir, logFile)}`, exitCode: 2 }));
    }
    pending.clear();
  });
  return {
    logFile,
    request(op, fields = {}, { timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
      if (exited) return Promise.reject(new LocalError("The bundled caller is not running.", { details: logTail(), exitCode: 2 }));
      nextId += 1;
      const id = nextId;
      return new Promise((done, fail) => {
        // A hung product call must not hang the tool: give up, and stop the caller.
        const timer = setTimeout(() => {
          pending.delete(id);
          signalChild(child, "SIGTERM");
          fail(new LocalError(`${op}${fields.name ? ` ${fields.name}` : ""} did not answer within ${timeoutMs / 1000}s.`, {
            details: logTail(), fix: "npm run local -- status   # then read the log named above", exitCode: 2,
          }));
        }, timeoutMs);
        pending.set(id, { done: (value) => { clearTimeout(timer); done(value); }, fail: (error) => { clearTimeout(timer); fail(error); } });
        child.stdin.write(`${JSON.stringify({ id, op, ...fields })}\n`);
      });
    },
    async close() {
      if (exited) return;
      child.stdin.end(`${JSON.stringify({ op: "exit" })}\n`);
      const timer = setTimeout(() => signalChild(child, "SIGTERM"), 3_000);
      await new Promise((done) => { if (exited) done(); else child.once("exit", done); });
      clearTimeout(timer);
    },
  };
}

/** The last lines this run wrote to the shared log (from `offset`). */
function readLogTail(file, offset, lines = 8) {
  try { return readFileSync(file).subarray(offset).toString("utf8").trim().split("\n").filter(Boolean).slice(-lines); } catch { return []; }
}

/**
 * A caller with one OAuth client per grant for `account`, removed again by `close()` (and on
 * exit, should the process be interrupted). `grants` maps a label to its scopes.
 */
export async function openSession({ repoDir, stack, account, grants = { full: GRANT_SCOPES.full }, log = note }) {
  const email = seedAccountEmail(account);
  if (!stack.seededEmails?.includes(email)) {
    throw new LocalError(`The local account ${email} does not exist.`, { fix: `npm run local -- seed --account ${account}`, exitCode: 2 });
  }
  const swept = sweepStaleClients();
  if (swept > 0) log(`local:mcp: removed ${swept} client(s) left by an interrupted run`);
  const caller = await openCaller({ repoDir, stack, log });
  const base = `${CLIENT_PREFIX}${process.pid}-${randomUUID().slice(0, 8)}`;
  const clientIds = [];
  const onExit = () => { try { deleteClients(clientIds); } catch { /* reported by the next run's sweep */ } };
  process.once("exit", onExit);
  const made = {};
  let userId = null;
  try {
    // One client per grant: a second consent for the same client would change the first grant's scopes.
    for (const [label, scopes] of Object.entries(grants)) {
      const clientId = `${base}-${label}`;
      clientIds.push(clientId);
      const { password } = seedAccount(account);
      const reply = await caller.request("setup", { email, password, clientId, clientName: CLIENT_NAME, grants: { [label]: scopes } });
      userId = reply.userId;
      made[label] = reply.grants[label];
    }
  } catch (error) {
    await caller.close();
    onExit();
    process.removeListener("exit", onExit);
    throw error;
  }
  return {
    ...caller, userId, grants: made, clientIds,
    async close() {
      await caller.close();
      const removed = deleteClients(clientIds);
      process.removeListener("exit", onExit);
      return removed;
    },
  };
}

// ---------------------------------------------------------------- commands

async function commandList({ repoDir, options }) {
  const caller = await openCaller({ repoDir, stack: null });
  try {
    const registry = await caller.request("registry");
    if (options.json) { out(stableJson(registry).trimEnd()); return 0; }
    const width = Math.max(...registry.tools.map((tool) => tool.name.length));
    for (const tool of registry.tools) {
      const flags = [tool.destructiveHint ? "destructive" : "", tool.idempotentHint ? "idempotent" : "", tool.transport ? "transport tool (MCP Apps)" : ""].filter(Boolean).join(", ");
      out(`${tool.name.padEnd(width)}  ${tool.access.padEnd(5)}  ${tool.scope.padEnd(25)}  ${flags}`);
    }
    out(`${registry.names.length} registry tools${registry.apps ? ` + ${VIEW_TOOLS.join(" + ")} (CADENCE_MCP_APPS on)` : ""}; the route's tools/list would serve ${registry.listedNames.length} (smoke --via route checks it).`);
    return 0;
  } finally {
    await caller.close();
  }
}

/** One call's printable record. Pure. */
export function callRecord(reply, input, { raw = false } = {}) {
  const record = {
    tool: reply.tool, input, ok: reply.ok, outputValid: reply.outputValid,
    ...(reply.issues?.length ? { issues: reply.issues } : {}),
    ...(reply.ok ? { output: reply.output } : { error: reply.error }),
  };
  return raw ? sortKeys(record) : normalizeResult(record);
}

async function commandCall({ repoDir, options, positionals }) {
  const [tool, text] = positionals;
  const input = parseCallInput(text);
  const account = options.account ?? DEFAULT_ACCOUNT;
  const via = options.via ?? "executor";
  const stack = await requireLocalStack({ repoDir, drift: "error" });
  const label = options.scopes ?? "full";
  const session = await openSession({ repoDir, stack, account, grants: { [label]: GRANT_SCOPES[label] } });
  try {
    const registry = await session.request("registry");
    if (!registry.listedNames.includes(tool)) {
      const near = closestName(tool, registry.listedNames);
      throw usageError(`${JSON.stringify(tool)} is not a tool of this worktree's registry.${near ? ` Did you mean ${near}?` : ""} npm run local:mcp -- list shows them all.`, "call");
    }
    if (via === "route") await session.request("route-handshake", { grant: label });
    const reply = await session.request("call", { via, grant: label, name: tool, input, now: options.now ?? null });
    out(stableJson(callRecord(reply, input, { raw: options.raw === true })).trimEnd());
    const extra = reply.via === "route" ? ` http=${reply.http?.status}` : "";
    const problem = judgeStep({ tool }, { ...reply, tool });
    note(`local:mcp: ${problem ? "FAIL" : "ok"} ${tool} via ${via} ${reply.ms}ms outputValid=${reply.outputValid}${problem ? ` ${problem}` : ""}${extra}`);
    return problem ? 1 : 0;
  } finally {
    await session.close();
  }
}

/** The name in `names` nearest to `name` by edit distance, when it is close enough to be a typo. Pure. */
export function closestName(name, names) {
  const distance = (a, b) => {
    const row = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i += 1) {
      let previous = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const current = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
        previous = current;
      }
    }
    return row[b.length];
  };
  let best = null;
  for (const candidate of names) {
    const score = distance(name, candidate);
    if (best === null || score < best.score) best = { candidate, score };
  }
  return best && best.score <= Math.max(2, Math.floor(name.length / 3)) ? best.candidate : null;
}

/** A path relative to the current folder when it is inside it, else absolute. */
function displayPath(path) {
  const relativePath = relative(process.cwd(), path);
  return relativePath && !relativePath.startsWith("..") ? relativePath : path;
}

function runStamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
}

/** Another account's ids, for the not_found probes. Read-only. Null when there is no other account with data. */
function foreignIds(userId) {
  const uid = sqlLiteral(userId);
  const behaviorId = localSql(`select id from public.behaviors where user_id <> ${uid} order by created_at, id limit 1`) || null;
  const occurrenceId = localSql(`select id from public.occurrences where user_id <> ${uid} order by local_date, id limit 1`) || null;
  return behaviorId || occurrenceId ? { behaviorId, occurrenceId } : null;
}

async function commandSmoke({ repoDir, options }) {
  const account = options.account ?? DEFAULT_ACCOUNT;
  const via = options.via ?? "executor";
  const only = options.only ?? [];
  // Checked against the plan before anything waits or is re-seeded; the registry is checked once it is loaded.
  const unplanned = unknownOnlyNames(only, SMOKE_PLAN.map((item) => item.tool));
  if (unplanned.length > 0) throw usageError(`--only names no tool: ${unplanned.join(", ")}.`, "smoke");
  const paths = statePaths({ repoDir });
  // A move must land later today and the seed is relative to today, so the run stays inside
  // one local day. Waits outside the lock, so other worktrees are not held up meanwhile.
  const waitMs = midnightWaitMs(Date.now(), SEED_TIMEZONE);
  if (waitMs > 0) {
    note(`local:mcp: less than ${MIN_MINUTES_BEFORE_MIDNIGHT} minutes to midnight in ${SEED_TIMEZONE}; waiting ${Math.ceil(waitMs / 1000)}s for the new day so the run stays inside one day`);
    await new Promise((done) => { setTimeout(done, waitMs); });
  }
  const started = Date.now();
  // The whole run holds the machine lock (a few seconds), so a reset or rehearsal cannot wipe the account mid-run.
  return withLock(paths, { command: "local:mcp smoke", repoDir, onWait: (holder) => note(`local:mcp: waiting for the local stack lock: ${describeLock(holder)}`) }, () =>
    runSmoke({ repoDir, paths, options, account, via, only, started }));
}

/** One printed line for a recipe call. Pure. */
export function stepLine(item, reply, problem) {
  const detail = problem ?? (reply.ok ? outcomeNote(reply.output) : "");
  const issues = reply.issues?.length ? ` issues=${JSON.stringify(reply.issues.slice(0, 3))}` : "";
  return `${problem ? "FAIL" : "ok  "} ${item.tool.padEnd(30)} ${String(reply.ms).padStart(5)}ms outputValid=${reply.outputValid} [${item.id}]${detail ? ` ${detail}` : ""}${issues}`;
}

/** The clock the smoke's files are normalised with (applyClock), from what the steps saved. Pure. */
export function smokeClock(state, endedAt) {
  if (!state.today || !state.timezone) return null;
  return {
    today: state.today, timezone: state.timezone, start: state.times?.start ?? null, moveTo: state.times?.moveTo ?? null,
    lengthMinutes: SMOKE_TIMES.lengthMinutes, from: state.startedAt ?? null, to: endedAt,
    // Records whose times the product takes from now: the opportunity logged now, and end_behavior's end.
    nowScopes: {
      ...(state.loggedOccurrenceId ? { [state.loggedOccurrenceId]: null } : {}),
      ...(state.behaviorId ? { [state.behaviorId]: ["end_time"] } : {}),
    },
  };
}

const servedOrderHash = (document, clock) => createHash("sha256").update(stableJson(normalizeResult(document, { clock, keepOrder: true }))).digest("hex").slice(0, 16);

async function runSmoke({ repoDir, paths, options, account, via, only, started }) {
  const stack = await requireLocalStack({ repoDir, paths, drift: "error" });
  if (!options["keep-data"]) {
    const seedStarted = Date.now();
    await runSeed({ repoDir, stack, slug: account, scenario: "history", fresh: true });
    stack.seededEmails = [...new Set([...(stack.seededEmails ?? []), seedAccountEmail(account)])];
    note(`local:mcp: re-seeded ${seedAccountEmail(account)} (history) in ${((Date.now() - seedStarted) / 1000).toFixed(1)}s`);
  }
  const session = await openSession({ repoDir, stack, account, grants: { full: GRANT_SCOPES.full, read: GRANT_SCOPES.read } });
  const outDir = resolve(options.out ?? join(paths.worktree.dir, "mcp", `${runStamp()}-${via}`));
  const results = { tools: {}, probes: {}, apps: null, handshake: null };
  const byTool = new Map();
  const problems = [];
  const httpStatuses = {};
  const servedOrder = {};
  const state = { run: randomUUID().slice(0, 8) };
  let clock = null;
  let failed = false;
  try {
    const registry = await session.request("registry");
    const coverage = smokeCoverage(registry.names);
    if (coverage.missing.length > 0) {
      throw new LocalError(`The smoke has no recipe for ${coverage.missing.join(", ")}: the registry gained a tool.`, {
        fix: "add a step for it to SMOKE_PLAN in scripts/local/mcp.mjs (inputs: tests/fixtures/integration/operations/<tool>.json)",
      });
    }
    if (coverage.unknown.length > 0) note(`local:mcp: the smoke has recipes for tools the registry no longer has: ${coverage.unknown.join(", ")}`);
    const unknown = unknownOnlyNames(only, registry.names);
    if (unknown.length > 0) throw usageError(`--only names no tool: ${unknown.join(", ")}.`, "smoke");
    mkdirSync(outDir, { recursive: true, mode: 0o700 });
    const wanted = (name) => only.length === 0 || only.includes(name);

    if (via === "route") {
      const handshake = await session.request("route-handshake", { grant: "full" });
      const expected = registry.listedNames;
      const sameTools = JSON.stringify(handshake.toolsList.names) === JSON.stringify(expected);
      const handshakeOk = handshake.initialize.status === 200 && Boolean(handshake.initialize.protocolVersion) && sameTools
        && handshake.anonymous.status === 401 && handshake.anonymous.challenged;
      results.handshake = { ok: handshakeOk, ...handshake };
      out(`${handshakeOk ? "ok  " : "FAIL"} route handshake: initialize ${handshake.initialize.status} (${handshake.initialize.protocolVersion ?? "no version"}), tools/list ${handshake.toolsList.names.length} tools${sameTools ? " = registry" : " != registry"}, anonymous ${handshake.anonymous.status}${handshake.anonymous.challenged ? " with challenge" : ""} ${handshake.ms}ms`);
      if (!handshakeOk) failed = true;
    }

    for (const item of selectSteps(only)) {
      const missing = item.needs.filter((need) => state[need] === undefined || state[need] === null);
      let reply;
      let input = null;
      if (missing.length > 0) {
        const why = missing.includes("times") && state.timesProblem ? ` (${state.timesProblem}; run again after local midnight)` : "";
        reply = { tool: item.tool, ok: false, outputValid: false, skipped: true, error: { code: "skipped", message: `needs ${missing.join(", ")} from an earlier step${why}` }, ms: 0 };
      } else {
        input = item.input(state);
        reply = await session.request("call", { via, grant: "full", name: item.tool, input });
        if (reply.ok && item.save) item.save(reply.output, state);
      }
      const problem = judgeStep(item, reply);
      const calls = byTool.get(item.tool) ?? [];
      calls.push({ step: item.id, input, reply, problem });
      byTool.set(item.tool, calls);
      if (!wanted(item.tool)) continue;
      if (problem) problems.push(`${item.id}: ${problem}`);
      out(stepLine(item, reply, problem));
    }
    clock = smokeClock(state, new Date().toISOString());

    for (const [tool, calls] of byTool) {
      if (!wanted(tool)) continue;
      // Every call counts, cleanup included: a recipe passes only when all of its calls did.
      const verdict = toolVerdict(calls.map((call) => ({ ok: call.problem === null, outputValid: call.reply.outputValid })));
      results.tools[tool] = {
        ...verdict,
        steps: calls.map((call) => ({ step: call.step, ok: call.problem === null, outputValid: call.reply.outputValid, ms: call.reply.ms, ...(call.problem ? { problem: call.problem } : {}) })),
      };
      if (!verdict.ok) failed = true;
      const document = { tool, calls: calls.map((call) => ({
        step: call.step, input: call.input, ok: call.reply.ok, outputValid: call.reply.outputValid,
        ...(call.reply.issues?.length ? { issues: call.reply.issues } : {}),
        ...(call.reply.ok ? { output: call.reply.output } : { error: call.reply.error }),
      })) };
      servedOrder[tool] = servedOrderHash(document, clock);
      writeFileSync(join(outDir, `${tool}.json`), stableJson(normalizeResult(document, { ids: new Map(), clock })), { mode: 0o600 });
    }
    for (const name of registry.names) {
      if (wanted(name) && !results.tools[name]) { results.tools[name] = { ok: false, calls: 0, outputValid: false }; failed = true; out(`FAIL ${name.padEnd(30)} no call ran`); }
    }

    const viewTools = VIEW_TOOLS.filter((tool) => wanted("apps") || wanted(tool));
    if (viewTools.length > 0 && !registry.apps) out(`skip MCP Apps (${viewTools.join(", ")}): CADENCE_MCP_APPS is off in this environment`);
    for (const tool of registry.apps ? viewTools : []) {
      const input = viewToolInput(tool, state);
      const { call, resource, expectedUri, expectedMimeType } = await session.request("apps", { via, grant: "full", tool, input });
      const ok = call.ok && call.outputValid && resource.ok && resource.uri === expectedUri && resource.mimeType === expectedMimeType && resource.looksLikeHtml;
      results.apps = { ...results.apps, [tool]: { ok, call: { ok: call.ok, outputValid: call.outputValid, ms: call.ms }, resource } };
      if (!ok) failed = true;
      const document = {
        tool, calls: [{ step: tool.replaceAll("_", "-"), input, ok: call.ok, outputValid: call.outputValid, ...(call.ok ? { output: call.output } : { error: call.error }) }],
        resource: { uri: resource.uri, mimeType: resource.mimeType, looksLikeHtml: resource.looksLikeHtml },
      };
      servedOrder[tool] = servedOrderHash(document, clock);
      writeFileSync(join(outDir, `${tool}.json`), stableJson(normalizeResult(document, { clock })), { mode: 0o600 });
      out(`${ok ? "ok  " : "FAIL"} ${`${tool} (MCP Apps)`.padEnd(30)} ${String(call.ms).padStart(5)}ms outputValid=${call.outputValid} view ${resource.uri ?? "missing"} ${resource.mimeType ?? ""} ${resource.bytes} bytes`);
    }

    if (wanted("probes")) {
      const foreign = foreignIds(session.userId);
      for (const probe of smokeProbes(state, foreign)) {
        if (probe.skip) {
          results.probes[probe.id] = { ok: true, skipped: "no other account with data on the stack" };
          out(`skip probe ${probe.id}: no other account with data on the local stack`);
          continue;
        }
        const reply = await session.request("call", { via, grant: probe.grant, name: probe.tool, input: probe.input });
        const problem = judgeProbe(probe, reply);
        results.probes[probe.id] = { ok: problem === null, code: reply.error?.code ?? null, ...(problem ? { problem } : {}) };
        if (reply.http) httpStatuses[probe.id] = reply.http.status;
        if (problem) failed = true;
        out(`${problem ? "FAIL" : "ok  "} probe ${probe.id.padEnd(24)} ${String(reply.ms).padStart(5)}ms ${probe.tool} -> ${reply.ok ? "success" : reply.error?.code}${reply.http ? ` http=${reply.http.status}` : ""}${problem ? `: ${problem}` : ""}`);
      }
    }
  } finally {
    const removed = await session.close();
    results.cleanup = { clientsRemoved: removed };
  }
  const tools = Object.values(results.tools);
  const summary = {
    ok: !failed, account, only, tools: results.tools, probes: results.probes, apps: results.apps, problems,
    timings: { seconds: Number(((Date.now() - started) / 1000).toFixed(1)) },
    // Facts of this run that are not results: "diff" ignores them, so an executor run and a route run compare.
    run: {
      at: new Date().toISOString(), via, outDir, log: session.logFile, cleanup: results.cleanup, clock,
      weekday: clock?.today ? Temporal.PlainDate.from(clock.today).dayOfWeek : null, servedOrder,
      ...(results.handshake ? { handshake: results.handshake, probeHttpStatus: httpStatuses } : {}),
    },
  };
  writeFileSync(join(outDir, "summary.json"), stableJson(summary), { mode: 0o600 });
  const passed = tools.filter((tool) => tool.ok).length;
  const probeFails = Object.values(results.probes).filter((probe) => !probe.ok).length;
  const times = clock?.start ? ` Times: Behavior ${clock.start}, moved to ${clock.moveTo} (${clock.timezone}).` : "";
  out(`smoke ${failed ? "FAILED" : "PASSED"} via ${via}: ${passed}/${tools.length} tools ok, ${Object.keys(results.probes).length - probeFails}/${Object.keys(results.probes).length} probes ok${results.apps ? `, MCP Apps ${Object.values(results.apps).every((app) => app.ok) ? "ok" : "FAIL"}` : ""}, ${summary.timings.seconds}s.${times} Results: ${displayPath(outDir)}/`);
  if (problems.length > 0) {
    out(`Failed calls (${problems.length}):`);
    for (const line of problems) out(`  ${line}`);
    out(`Fix: read the FAIL lines above and ${displayPath(join(outDir, "<tool>.json"))}; rerun one tool with npm run local:mcp -- smoke --only <tool>`);
  }
  return failed ? 1 : 0;
}

function readFolder(dir) {
  if (!existsSync(dir)) throw new LocalError(`No such folder: ${dir}.`, { fix: "npm run local:mcp -- smoke --out <dir>", exitCode: 2 });
  const documents = {};
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
    try { documents[name] = JSON.parse(readFileSync(join(dir, name), "utf8")); } catch {
      throw new LocalError(`${join(dir, name)} is not JSON.`, { exitCode: 2 });
    }
  }
  if (Object.keys(documents).length === 0) throw new LocalError(`${dir} holds no .json files.`, { fix: "npm run local:mcp -- smoke --out <dir>", exitCode: 2 });
  return documents;
}

const preview = (value) => (value === undefined ? "(missing)" : JSON.stringify(value)?.slice(0, 160));

const WEEKDAYS = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/**
 * Informational notes on two smoke summaries (their `run`, which diff does not compare):
 * runs on different local days, and files whose served order differed. Pure.
 */
export function diffNotes(summaryA, summaryB, sameFiles = null) {
  const notes = [];
  const runA = summaryA?.run ?? {};
  const runB = summaryB?.run ?? {};
  const dayA = runA.clock?.today;
  const dayB = runB.clock?.today;
  if (dayA && dayB && dayA !== dayB) {
    notes.push(`note: A ran on ${WEEKDAYS[runA.weekday] ?? ""} ${dayA} and B on ${WEEKDAYS[runB.weekday] ?? ""} ${dayB}. Dates compare relative to each run's day, but the seeded history follows weekday rules and a per-date status mix, so tools that read history can differ for that reason alone. Compare runs from the same day to rule that out.`.replace(/ {2,}/g, " "));
  }
  if (runA.servedOrder && runB.servedOrder) {
    // Only files that are otherwise the same: there the served order is the one difference.
    const changed = Object.keys(runA.servedOrder).filter((tool) => tool in runB.servedOrder && runA.servedOrder[tool] !== runB.servedOrder[tool]
      && (sameFiles === null || sameFiles.has(`${tool}.json`))).sort();
    if (changed.length > 0) {
      notes.push(`note: ${changed.length} file(s) are the same once normalised but were served in a different order: ${changed.join(", ")}. Not counted: the seed ties timestamps, so the database orders those rows by random id. Inspect with npm run local:mcp -- call <tool> --raw.`);
    }
  }
  return notes;
}

function commandDiff({ positionals }) {
  const [a, b] = positionals.map((dir) => resolve(dir));
  const left = readFolder(a);
  const right = readFolder(b);
  const result = diffDocuments(left, right);
  const notes = diffNotes(left["summary.json"], right["summary.json"], new Set(result.files.filter((file) => file.state === "same").map((file) => file.name)));
  const same = result.files.filter((file) => file.state === "same").length;
  for (const file of result.files.filter((entry) => entry.state !== "same")) {
    if (file.state === "only-a") { out(`only in A: ${file.name}`); continue; }
    if (file.state === "only-b") { out(`only in B: ${file.name}`); continue; }
    out(`${file.name}: ${file.differences.length} difference(s)`);
    for (const difference of file.differences.slice(0, 20)) out(`  ${difference.path}\n    A: ${preview(difference.a)}\n    B: ${preview(difference.b)}`);
    if (file.differences.length > 20) out(`  ... ${file.differences.length - 20} more`);
  }
  for (const line of notes) out(line);
  out(`${result.identical ? "identical" : "different"}: ${same}/${result.files.length} files the same (${basename(a)} vs ${basename(b)})`);
  return result.identical ? 0 : 1;
}

// ---------------------------------------------------------------- entry point

function printError(error) {
  if (error instanceof LocalError) {
    note(`local:mcp: ${error.message}`);
    for (const line of error.details ?? []) note(`  ${line}`);
    if (error.fix) note(`Fix: ${error.fix}`);
    return error.exitCode;
  }
  note(`local:mcp: unexpected error: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  return 2;
}

export async function main(argv = process.argv.slice(2)) {
  const repoDir = repoRoot();
  let parsed;
  try { parsed = parseMcpArgs(argv); } catch (error) { return printError(error); }
  const { command, options, positionals } = parsed;
  if (command === "help") {
    if (options.missing) { note(USAGE); return 2; }
    out(USAGE);
    return 0;
  }
  if (options.help) { out(HELP[command]); return 0; }
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      for (const child of activeChildren) signalChild(child, signal);
      // The exit handlers delete this run's OAuth clients.
      process.exit(signal === "SIGINT" ? 130 : 143);
    });
  }
  try {
    if (!existsSync(join(repoDir, "node_modules", "esbuild"))) {
      throw new LocalError("Dependencies are not installed in this worktree.", { fix: `npm --prefix ${repoDir} ci`, exitCode: 2 });
    }
    switch (command) {
      case "list": return await commandList({ repoDir, options });
      case "call": return await commandCall({ repoDir, options, positionals });
      case "smoke": return await commandSmoke({ repoDir, options });
      case "diff": return commandDiff({ positionals });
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
  main().then((code) => { process.exitCode = code; }, (error) => { process.exitCode = printError(error); });
}

