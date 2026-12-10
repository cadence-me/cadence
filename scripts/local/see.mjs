#!/usr/bin/env node
// `npm run local:see -- <route>`: render a route of this worktree's app, signed in as a
// seeded local account, in headless Chrome, and write what it shows.
//
//   npm run local:see -- /timeline
//   npm run local:see -- /timeline --mobile
//   npm run local:see -- /timeline --account see --script scripts/local/examples/timeline-complete.mjs
//   npm run local:see -- "/design-system?preview=timeline-sub-behaviors" --account none
//   npm run local:see -- /timeline --keep        # leave next dev up for fast repeat runs
//   npm run local:see -- --stop                  # stop the server --keep left
//
// Writes page.png, page.txt, page.aria.yml and report.json to
// .local/cadence-local/see/<route-slug>/ (or --out). Exit 0: the route rendered signed in
// with no unexpected console or network errors. Exit 1: it redirected to login, answered
// >= 400, a --wait selector never appeared, a --script threw, or something unexpected was
// logged (all outputs are still written). Exit 2: usage or environment.
//
// Not failures, but recorded in report.json and printed: known product issues behind
// allowlisted noise (knownProductIssues) and fixed or sticky elements that cover
// [data-occurrence-id] rows in the viewport (overlays).
//
// Needs the local stack (`npm run local -- up`). The app runs through ./app.mjs with the
// proven local environment only; no hosted or provider value reaches it.
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { abortStartingApp, ensureApp, readLogSince, stopApp } from "./app.mjs";
import { mintSession, runSeed, SEED_TIMEZONE, seedAccountEmail } from "./seed.mjs";
import { activeChildren, requireLocalStack, signalChild } from "./stack.mjs";
import { describeLock, hostEnv, LocalError, repoRoot, statePaths, withLock } from "./state.mjs";

export const DESKTOP_VIEWPORT = Object.freeze({ width: 1440, height: 900 });
export const MOBILE_VIEWPORT = Object.freeze({ width: 390, height: 844 });
export const OUTPUT_FILES = Object.freeze(["page.png", "page.txt", "page.aria.yml", "report.json"]);
export const DEFAULT_NAV_TIMEOUT_S = 180; // the first request of a route compiles it
export const DEFAULT_WAIT_TIMEOUT_S = 30;
const IDLE_TIMEOUT_MS = 10_000;
const SETTLE_MS = 500;

/**
 * Known-benign noise on a clean load of a signed-in page in `next dev` against the local
 * stack. Each entry names where it comes from. Anything not matched is a finding.
 * Keep this list short: add a pattern only after reading the code that emits it.
 * `productIssue` marks noise behind something a person can see: it is not a failure, but
 * report.json lists it under knownProductIssues and the summary prints it, so it is not
 * silent. `visibleText` is the text that shows it on the page, when there is one.
 */
export const KNOWN_NOISE = Object.freeze([
  {
    id: "chat-off",
    kind: "network",
    // The seed answers the AI features question "off". The sidebar's recent chats
    // (components/layout/ChatNavRecents.tsx, every signed-in page) and /chat's starters
    // still ask, and lib/services/chat/chat.service.ts answers 403 { alert: { code: "chat_off" } }.
    productIssue: "chat-off-recents",
    test: (entry) => entry.type === "httpError" && entry.status === 403 && /^\/api\/advisor\/chat\//.test(pathOf(entry.url) ?? "") && /"chat_off"/.test(entry.body ?? ""),
  },
  {
    id: "chat-off-console",
    kind: "console",
    // Chrome's own console line for the response above.
    productIssue: "chat-off-recents",
    test: (entry) => entry.type === "error" && /status of 403/.test(entry.text) && /^\/api\/advisor\/chat\//.test(pathOf(entry.location ?? "") ?? ""),
  },
  {
    id: "aborted-fetch",
    kind: "network",
    // A fetch the page abandoned itself: React development mode mounts effects twice and
    // their AbortController cancels the first request (/api/advisor/tips/next,
    // /coach/schedule-proposal, /preferences on Timeline), and RSC prefetches are cancelled
    // on navigation. A failed document or script load is not covered.
    test: (entry) => entry.type === "failed" && entry.error === "net::ERR_ABORTED" && ["fetch", "xhr"].includes(entry.resourceType),
  },
  {
    id: "next-devtools-font",
    kind: "network",
    // Next's own dev overlay (next-devtools, inside <nextjs-portal>) loads its Geist font
    // from /__nextjs_font/ (next/dist/next-devtools/server/font/get-dev-overlay-font-middleware.js)
    // and sometimes cancels it right after a reload. Not app code; the app does not use Geist.
    test: (entry) => entry.type === "failed" && entry.error === "net::ERR_ABORTED" && entry.resourceType === "font" && /^\/__nextjs_font\//.test(pathOf(entry.url) ?? ""),
  },
]);

/** Product issues behind allowlisted noise. Owner decisions, not the tool's to fix. */
export const KNOWN_PRODUCT_ISSUES = Object.freeze({
  "chat-off-recents": {
    summary: "the sidebar shows \"Could not load recent chats.\" on every signed-in page while AI features are off (components/layout/ChatNavRecents.tsx gets 403 chat_off)",
    visibleText: "Could not load recent chats.",
  },
});

function pathOf(url) {
  try { return new URL(String(url).replace(/:\d+:\d+$|:\d+$/, "")).pathname; } catch { return null; }
}

const USAGE = `Usage: npm run local:see -- <route> [options]
       npm run local:see -- --stop

Render <route> (a path such as /timeline or "/design-system?preview=timeline-sub-behaviors")
of this worktree's app in headless Chrome, signed in as a seeded local account, and write
page.png, page.txt (visible text), page.aria.yml (accessibility snapshot) and report.json.

Options:
  --account <slug|none>   Seeded account cadence-local-<slug>@example.invalid (default main;
                          created when missing). "none" browses signed out.
  --width <px> --height <px>
                          Viewport (default ${DESKTOP_VIEWPORT.width}x${DESKTOP_VIEWPORT.height}).
  --mobile                ${MOBILE_VIEWPORT.width}x${MOBILE_VIEWPORT.height}, touch, device scale 2.
  --out <dir>             Output folder (default .local/cadence-local/see/<route-slug>/; the slug
                          gets --mobile or --<W>x<H> for other viewports and --<account>
                          for an account other than main).
  --wait <selector>       Wait for this CSS selector to be visible after load; missing = exit 1.
  --wait-timeout <s>      How long --wait waits (default ${DEFAULT_WAIT_TIMEOUT_S}; 1-600).
  --nav-timeout <s>       How long the first load may take (default ${DEFAULT_NAV_TIMEOUT_S}; 5-900): the first
                          request of a route compiles it. After load the tool also waits up to
                          10 s for the network to go idle and 0.5 s more (fixed).
  --script <file.mjs>     After load, run its default export
                          async ({ page, context, origin, account, expect, log }) => {}.
                          A throw is exit 1 and is recorded; outputs are captured after it.
                          Example: scripts/local/examples/timeline-complete.mjs (use --account see).
  --full-page             Screenshot the whole page, not just the viewport.
  --keep                  Leave next dev running for the next call (a run then takes about
                          2-4 s instead of 5-7 s). Each later run checks it is still the same
                          process, re-proves its environment and restarts it when the key
                          names in .env* files changed. A running next dev re-reads .env*
                          files itself, so between such an edit and the next run a kept server
                          can see a newly added key: stop it before editing .env* files.
  --stop                  Stop this worktree's next dev that --keep left, and restore the files
                          next dev rewrote (only while they are exactly what it wrote).
  -h, --help              This text.

Exit codes: 0 rendered signed in with no unexpected errors; 1 redirected to login, status
>= 400, --wait or --script failed, or unexpected console/network/server errors; 2 usage or
environment (stack not up: npm run local -- up).
Recorded but never a failure: known product issues behind allowlisted noise
(report.knownProductIssues) and fixed or sticky elements covering rows in the viewport
(report.overlays; --full-page shows what they hide).
The app is always browsed as http://localhost:<port> and runs only with the proven local
environment. Known-benign noise is listed in KNOWN_NOISE in scripts/local/see.mjs.`;

// ---------------------------------------------------------------- pure helpers

function usageError(message) {
  return new LocalError(message, { exitCode: 2, fix: "npm run local:see -- --help" });
}

function parseSeconds(value, name, { min, max, fallback }) {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < min || number > max) throw usageError(`--${name} must be a number of seconds from ${min} to ${max}, not ${JSON.stringify(value)}.`);
  return number;
}

function parseDimension(value, name) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 200 || number > 4000) throw usageError(`--${name} must be a whole number of pixels from 200 to 4000, not ${JSON.stringify(value)}.`);
  return number;
}

/** argv to options. Pure; throws a usage LocalError (exit 2). */
export function parseSeeArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        account: { type: "string" }, width: { type: "string" }, height: { type: "string" }, mobile: { type: "boolean" },
        out: { type: "string" }, wait: { type: "string" }, script: { type: "string" }, keep: { type: "boolean" },
        "full-page": { type: "boolean" }, stop: { type: "boolean" }, help: { type: "boolean", short: "h" },
        "wait-timeout": { type: "string" }, "nav-timeout": { type: "string" },
      },
    });
  } catch (error) {
    throw usageError(error instanceof Error ? error.message : String(error));
  }
  const { values, positionals } = parsed;
  if (values.help) return { help: true };
  if (values.stop) {
    const extra = [...positionals, ...Object.keys(values).filter((name) => name !== "stop")];
    if (extra.length > 0) throw usageError(`--stop takes no other arguments (got ${extra.join(", ")}).`);
    return { stop: true };
  }
  if (positionals.length !== 1) throw usageError(positionals.length === 0 ? "Name a route, for example: npm run local:see -- /timeline" : `One route at a time (got ${positionals.join(" ")}).`);
  const route = normalizeRoute(positionals[0]);
  const account = values.account ?? "main";
  if (account !== "none") seedAccountEmail(account);
  if (values.mobile && (values.width !== undefined || values.height !== undefined)) throw usageError("--mobile sets the viewport; drop --width/--height or drop --mobile.");
  const width = parseDimension(values.width, "width");
  const height = parseDimension(values.height, "height");
  const viewport = values.mobile
    ? { ...MOBILE_VIEWPORT, mobile: true }
    : { width: width ?? DESKTOP_VIEWPORT.width, height: height ?? DESKTOP_VIEWPORT.height, mobile: false };
  if (values.wait !== undefined && values.wait.trim() === "") throw usageError("--wait needs a CSS selector.");
  if (values.script !== undefined && !/\.m?js$/.test(values.script)) throw usageError(`--script must be a .mjs or .js module, not ${JSON.stringify(values.script)}.`);
  if (values["wait-timeout"] !== undefined && values.wait === undefined) throw usageError("--wait-timeout needs --wait <selector>.");
  return {
    route, account, viewport, out: values.out ?? null, wait: values.wait ?? null, script: values.script ?? null,
    keep: values.keep === true, fullPage: values["full-page"] === true,
    waitTimeoutMs: parseSeconds(values["wait-timeout"], "wait-timeout", { min: 1, max: 600, fallback: DEFAULT_WAIT_TIMEOUT_S }) * 1000,
    navTimeoutMs: parseSeconds(values["nav-timeout"], "nav-timeout", { min: 5, max: 900, fallback: DEFAULT_NAV_TIMEOUT_S }) * 1000,
  };
}

/** A route path with its query, starting with "/". Refuses full URLs: the tool picks the origin. Pure. */
export function normalizeRoute(input) {
  const text = String(input ?? "").trim();
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith("//")) {
    throw usageError(`Pass a path such as /timeline, not ${JSON.stringify(text)}: the tool always browses this worktree's app at http://localhost:<port>.`);
  }
  if (!text.startsWith("/")) throw usageError(`A route starts with "/", for example /timeline (got ${JSON.stringify(text)}).`);
  const url = new URL(text, "http://localhost");
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Folder name for a route, viewport and account. Pure. "/" -> "root"; a mobile viewport
 * adds "--mobile", another size "--<W>x<H>", an account other than main "--<slug>".
 */
export function routeSlug(route, viewport = { ...DESKTOP_VIEWPORT, mobile: false }, account = "main") {
  let slug = String(route).toLowerCase().replace(/^\/+/, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80).replace(/-+$/, "") || "root";
  if (viewport.mobile) slug += "--mobile";
  else if (viewport.width !== DESKTOP_VIEWPORT.width || viewport.height !== DESKTOP_VIEWPORT.height) slug += `--${viewport.width}x${viewport.height}`;
  if (account !== "main") slug += `--${account}`;
  return slug;
}

/** Where to write: --out (relative to where npm was run) or the default folder. Pure. */
export function outputDir({ out, route, viewport, account = "main", worktreeDir, cwd }) {
  if (out) return isAbsolute(out) ? out : resolve(cwd, out);
  return join(worktreeDir, "see", routeSlug(route, viewport, account));
}

/**
 * Split console, network and server-log entries into allowlisted noise and findings. Pure.
 *   entries: [{ kind: "console"|"network"|"server", ...}]
 *   returns { unexpected: [...], allowlisted: [{ ...entry, noise: id }] }
 */
export function classifyEntries(entries, noise = KNOWN_NOISE) {
  const unexpected = [];
  const allowlisted = [];
  for (const entry of entries) {
    const match = noise.find((rule) => rule.kind === entry.kind && rule.test(entry));
    if (match) allowlisted.push({ ...entry, noise: match.id });
    else unexpected.push(entry);
  }
  return { unexpected, allowlisted };
}

/**
 * Product issues behind allowlisted entries, one per issue: { id, summary, entries, visible }.
 * `visible` is true or false when the issue has a visibleText and `shownTexts` (texts the
 * page showed on screen, from collectPageFacts) is known, else null. Pure.
 */
export function knownProductIssues(allowlisted, { noise = KNOWN_NOISE, issues = KNOWN_PRODUCT_ISSUES, shownTexts = null } = {}) {
  const found = new Map();
  for (const entry of allowlisted) {
    const id = noise.find((rule) => rule.id === entry.noise)?.productIssue;
    if (!id || !issues[id]) continue;
    const issue = found.get(id) ?? { id, summary: issues[id].summary, entries: 0, visible: null };
    issue.entries += 1;
    if (issues[id].visibleText && shownTexts !== null) issue.visible = shownTexts.includes(issues[id].visibleText);
    found.set(id, issue);
  }
  return [...found.values()];
}

/** Console messages worth reporting: errors, warnings and uncaught page errors. Pure. */
export function consoleEntry({ type, text, location = null }) {
  return { kind: "console", type, text: String(text).slice(0, 2000), ...(location ? { location } : {}) };
}

/** Chrome's "Failed to load resource" line for a main-frame document already reported by status. Pure. */
export function isDocumentEcho(entry, documentUrls) {
  if (entry.kind !== "console" || !/^Failed to load resource/.test(entry.text) || !entry.location) return false;
  return documentUrls.has(entry.location.replace(/:\d+$/, ""));
}

/** Server log lines that signal a problem: Next's ⨯ marker, "Error:" and unhandled rejections. Pure. */
export function serverProblems(logText) {
  const lines = String(logText).replace(/\x1b\[[0-9;]*m/g, "").split("\n");
  const problems = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (/^⨯|^\s*⨯|\bError:|Unhandled Rejection|uncaughtException|\[browser\].*(error|Error)/.test(trimmed) && !/^at\s/.test(trimmed)) {
      problems.push({ kind: "server", text: trimmed.slice(0, 2000) });
    }
  }
  return problems;
}

/** True when the page ended on the login screen although another route was asked for. Pure. */
export function redirectedToLogin(route, finalUrl) {
  let asked;
  let ended;
  try { asked = new URL(route, "http://localhost").pathname; ended = new URL(finalUrl).pathname; } catch { return false; }
  return ended === "/login" && asked !== "/login";
}

/** The exit code and the reasons for it. Pure. */
export function verdict({ status, loginRedirect, waitFailed, scriptError, unexpected }) {
  const reasons = [];
  if (status === null) reasons.push("the page did not load");
  else if (status >= 400) reasons.push(`the route answered ${status}`);
  if (loginRedirect) reasons.push("it redirected to /login (not signed in)");
  if (waitFailed) reasons.push(`--wait selector did not appear: ${waitFailed}`);
  if (scriptError) reasons.push(`--script failed: ${scriptError.split("\n")[0]}`);
  if (unexpected.length > 0) reasons.push(`${unexpected.length} unexpected console/network/server error(s)`);
  return { exitCode: reasons.length === 0 ? 0 : 1, reasons };
}

// ---------------------------------------------------------------- expect for --script

function show(value) {
  if (typeof value === "string") return JSON.stringify(value.length > 200 ? `${value.slice(0, 200)}...` : value);
  try { return JSON.stringify(value); } catch { return String(value); }
}

const VALUE_MATCHERS = {
  toBe: (actual, expected) => [Object.is(actual, expected), `expected ${show(actual)} to be ${show(expected)}`],
  toEqual: (actual, expected) => [JSON.stringify(actual) === JSON.stringify(expected), `expected ${show(actual)} to equal ${show(expected)}`],
  toBeTruthy: (actual) => [Boolean(actual), `expected ${show(actual)} to be truthy`],
  toBeFalsy: (actual) => [!actual, `expected ${show(actual)} to be falsy`],
  toContain: (actual, expected) => [actual != null && actual.includes?.(expected) === true, `expected ${show(actual)} to contain ${show(expected)}`],
  toMatch: (actual, expected) => [typeof actual === "string" && new RegExp(expected).test(actual), `expected ${show(actual)} to match ${expected}`],
  toBeGreaterThan: (actual, expected) => [actual > expected, `expected ${show(actual)} to be greater than ${show(expected)}`],
  toBeLessThan: (actual, expected) => [actual < expected, `expected ${show(actual)} to be less than ${show(expected)}`],
};

function valueAssertions(read, { negate = false, poll = false, timeout = 10_000, interval = 100 } = {}) {
  const assertions = {};
  for (const [name, matcher] of Object.entries(VALUE_MATCHERS)) {
    assertions[name] = (...args) => {
      const once = (actual) => {
        const [pass, message] = matcher(actual, ...args);
        return { ok: negate ? !pass : pass, message: negate ? message.replace(" to ", " not to ") : message };
      };
      if (!poll) {
        const result = once(read());
        if (!result.ok) throw new Error(result.message);
        return undefined;
      }
      return (async () => {
        const deadline = Date.now() + timeout;
        let result;
        for (;;) {
          result = once(await read());
          if (result.ok || Date.now() > deadline) break;
          await new Promise((done) => setTimeout(done, interval));
        }
        if (!result.ok) throw new Error(`${result.message} (after ${timeout} ms)`);
      })();
    };
  }
  return assertions;
}

function isLocator(value) {
  return value !== null && typeof value === "object" && typeof value.waitFor === "function" && typeof value.count === "function";
}

function locatorAssertions(locator, { negate = false } = {}) {
  const poll = (read, check, describe, timeout = 10_000) => (async () => {
    const deadline = Date.now() + timeout;
    let actual;
    for (;;) {
      try { actual = await read(); } catch (error) { actual = `<${error instanceof Error ? error.message.split("\n")[0] : error}>`; }
      const pass = check(actual);
      if ((negate ? !pass : pass)) return;
      if (Date.now() > deadline) throw new Error(`expected ${locator} ${negate ? "not " : ""}${describe} (last: ${show(actual)}, after ${timeout} ms)`);
      await new Promise((done) => setTimeout(done, 100));
    }
  })();
  const text = (expected, actual, contains) => (expected instanceof RegExp ? expected.test(actual) : contains ? String(actual).includes(expected) : actual === expected);
  return {
    toBeVisible: ({ timeout } = {}) => poll(() => locator.first().isVisible(), (v) => v === true, "to be visible", timeout),
    toHaveCount: (count, { timeout } = {}) => poll(() => locator.count(), (v) => v === count, `to have count ${count}`, timeout),
    toHaveAttribute: (name, expected, { timeout } = {}) => poll(() => locator.first().getAttribute(name, { timeout: 1_000 }), (v) => (expected instanceof RegExp ? expected.test(v ?? "") : v === expected), `to have ${name}=${show(expected)}`, timeout),
    toHaveText: (expected, { timeout } = {}) => poll(async () => (await locator.first().innerText({ timeout: 1_000 })).trim(), (v) => text(expected, v, false), `to have text ${show(String(expected))}`, timeout),
    toContainText: (expected, { timeout } = {}) => poll(async () => (await locator.first().innerText({ timeout: 1_000 })).trim(), (v) => text(expected, v, true), `to contain text ${show(String(expected))}`, timeout),
  };
}

/**
 * A small `expect` for --script files (playwright-core has none). Values: toBe, toEqual,
 * toBeTruthy, toBeFalsy, toContain, toMatch, toBeGreaterThan, toBeLessThan, and `.not`.
 * Locators (awaited, retried up to 10 s): toBeVisible, toHaveCount, toHaveAttribute,
 * toHaveText, toContainText, and `.not`. `expect.poll(fn, { timeout })` retries value matchers.
 */
export function createExpect() {
  const expect = (value) => {
    if (isLocator(value)) return { ...locatorAssertions(value), not: locatorAssertions(value, { negate: true }) };
    return { ...valueAssertions(() => value), not: valueAssertions(() => value, { negate: true }) };
  };
  expect.poll = (read, options = {}) => ({
    ...valueAssertions(read, { ...options, poll: true }),
    not: valueAssertions(read, { ...options, poll: true, negate: true }),
  });
  return expect;
}

// ---------------------------------------------------------------- page facts (run in the browser)

function collectPageFacts(textsToFind = []) {
  const clean = (value, max = 200) => (value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none";
  };
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return { x: Math.round(rect.x), y: Math.round(rect.y + scrollY), width: Math.round(rect.width), height: Math.round(rect.height) };
  };
  const dataAttributes = (element) => Object.fromEntries([...element.attributes].filter((attribute) => attribute.name.startsWith("data-") && attribute.name !== "data-occurrence-id").map((attribute) => [attribute.name.slice(5), attribute.value]));
  const rows = [...document.querySelectorAll("[data-occurrence-id]")].map((element) => {
    const region = element.closest("[aria-labelledby], [aria-label], section");
    const regionName = region?.getAttribute("aria-label") ?? (region?.getAttribute("aria-labelledby") ? clean(document.getElementById(region.getAttribute("aria-labelledby"))?.textContent, 80) : null);
    const time = element.querySelector("time");
    const actions = element.querySelector('[data-status-region="actions"]');
    return {
      id: element.getAttribute("data-occurrence-id"),
      time: time ? clean(time.textContent, 40) : null,
      title: clean(element.querySelector("h3")?.textContent, 120) || null,
      label: clean(element.querySelector('[data-status-region="label"]')?.textContent, 60) || null,
      tone: element.getAttribute("data-visual-tone"),
      optimisticStatus: element.getAttribute("data-optimistic-status"),
      busy: element.getAttribute("aria-busy") === "true",
      actions: actions ? [...actions.querySelectorAll("button")].map((button) => clean(button.getAttribute("aria-label") ?? button.textContent, 40)).filter(Boolean) : [],
      notices: [...element.querySelectorAll("[data-notice]")].map((notice) => clean(notice.textContent, 80)).filter(Boolean),
      dateTime: time?.getAttribute("datetime") ?? null,
      region: regionName ? clean(regionName, 80) : null,
      visible: visible(element),
      data: dataAttributes(element),
      text: clean(element.innerText, 160),
    };
  });
  // Routines: one header row per parent slot; its steps are [data-occurrence-id] rows when expanded.
  const parentRows = [...document.querySelectorAll("[data-parent-slot-key]")].map((element) => {
    const header = element.querySelector("[data-visual-tone]");
    const region = element.closest("[aria-labelledby], [aria-label], section");
    const regionName = region?.getAttribute("aria-label") ?? null;
    return {
      key: element.getAttribute("data-parent-slot-key"),
      behaviorId: element.getAttribute("data-parent-behavior-id"),
      status: element.getAttribute("data-parent-status"),
      expanded: element.getAttribute("data-expanded") === "true",
      time: clean(element.querySelector("time")?.textContent, 40) || null,
      tone: header?.getAttribute("data-visual-tone") ?? null,
      text: clean(header?.innerText ?? element.innerText, 160),
      region: regionName ? clean(regionName, 80) : null,
      visible: visible(element),
    };
  });
  const headings = [...document.querySelectorAll("h1, h2, h3")].filter(visible).slice(0, 80).map((element) => ({ level: Number(element.tagName[1]), text: clean(element.textContent, 120) }));
  const rowBoxes = [...document.querySelectorAll("[data-occurrence-id]")].filter(visible).map((element) => element.getBoundingClientRect());
  const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [aria-modal="true"]')].filter(visible).map((element) => {
    const rect = element.getBoundingClientRect();
    const covers = rowBoxes.filter((row) => row.left < rect.right && row.right > rect.left && row.top < rect.bottom && row.bottom > rect.top).length;
    const labelledBy = element.getAttribute("aria-labelledby");
    return {
      name: clean(element.getAttribute("aria-label") ?? (labelledBy ? document.getElementById(labelledBy)?.textContent : null) ?? element.querySelector("h1, h2, h3")?.textContent, 80) || null,
      box: box(element),
      coversRows: covers,
    };
  });
  // Fixed or sticky elements drawn over rows in the viewport (a bottom bar on mobile, a
  // toast). Only the outermost one is named; a row counts when the element is on top at
  // the middle of the overlap.
  const viewportRows = [...document.querySelectorAll("[data-occurrence-id]")].filter(visible)
    .map((element) => ({ element, rect: element.getBoundingClientRect() }))
    .filter(({ rect }) => rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth);
  const overlays = [];
  const covering = [];
  if (viewportRows.length > 0) {
    for (const element of document.body.querySelectorAll("*")) {
      const position = getComputedStyle(element).position;
      if (position !== "fixed" && position !== "sticky") continue;
      if (!visible(element) || element.closest("nextjs-portal") || covering.some((outer) => outer.contains(element))) continue;
      const rect = element.getBoundingClientRect();
      const covered = [];
      for (const row of viewportRows) {
        if (element.contains(row.element) || row.element.contains(element)) continue;
        const left = Math.max(rect.left, row.rect.left, 0);
        const right = Math.min(rect.right, row.rect.right, innerWidth);
        const top = Math.max(rect.top, row.rect.top, 0);
        const bottom = Math.min(rect.bottom, row.rect.bottom, innerHeight);
        if (right - left < 1 || bottom - top < 1) continue;
        const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
        if (!hit || !element.contains(hit)) continue;
        covered.push({
          id: row.element.getAttribute("data-occurrence-id"),
          title: clean(row.element.querySelector("h3")?.textContent, 80) || null,
          coveredFraction: Math.round((((right - left) * (bottom - top)) / (row.rect.width * row.rect.height)) * 100) / 100,
        });
      }
      if (covered.length === 0) continue;
      covering.push(element);
      const labelledBy = element.getAttribute("aria-labelledby");
      overlays.push({
        name: clean(element.getAttribute("aria-label") ?? (labelledBy ? document.getElementById(labelledBy)?.textContent : null) ?? element.innerText, 80) || null,
        tag: element.tagName.toLowerCase(),
        position,
        box: box(element),
        coversRows: covered.length,
        rows: covered.slice(0, 10),
      });
    }
  }
  // Which of `textsToFind` a person can see: in a visible element that is horizontally on
  // screen (a closed drawer is translated off it).
  const shownTexts = textsToFind.filter((wanted) => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.includes(wanted) || !node.parentElement) continue;
      const rect = node.parentElement.getBoundingClientRect();
      if (visible(node.parentElement) && rect.right > 0 && rect.left < innerWidth && node.parentElement.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) !== false) return true;
    }
    return false;
  });
  return { title: document.title, rows, parentRows, headings, dialogs, overlays, shownTexts };
}

// ---------------------------------------------------------------- the run

const out = (line = "") => process.stdout.write(`${line}\n`);
const note = (line) => process.stderr.write(`local:see: ${line}\n`);
const elapsed = (since) => Number(((Date.now() - since) / 1000).toFixed(2));

async function launchChrome() {
  const { chromium } = await import("playwright-core");
  try {
    return await chromium.launch({ channel: "chrome", headless: true });
  } catch (error) {
    throw new LocalError(`Could not start Chrome through playwright-core: ${String(error instanceof Error ? error.message : error).split("\n")[0]}`, {
      fix: "install Google Chrome (the tool uses channel \"chrome\", e.g. /usr/bin/google-chrome) and rerun", exitCode: 2,
    });
  }
}

async function ensureAccount({ repoDir, paths, stack, slug, timings }) {
  const email = seedAccountEmail(slug);
  if (stack.seededEmails?.includes(email)) return { email, seeded: false };
  const started = Date.now();
  note(`seeding ${email} (it does not exist yet)`);
  await withLock(paths, { command: "seed", repoDir, onWait: (holder) => note(`waiting for the local stack lock: ${describeLock(holder)}`) }, async () => {
    const fresh = await requireLocalStack({ repoDir, paths, drift: "error" });
    if (!fresh.seededEmails.includes(email)) await runSeed({ repoDir, stack: fresh, slug });
  });
  timings.seed = elapsed(started);
  return { email, seeded: true };
}

async function runScript(file, input) {
  let loaded;
  try {
    loaded = await import(`${pathToFileURL(file).href}?run=${Date.now()}`);
  } catch (error) {
    throw new LocalError(`Could not load --script ${file}: ${error instanceof Error ? error.message.split("\n")[0] : error}`, { exitCode: 2, fix: "node --check " + file });
  }
  if (typeof loaded.default !== "function") {
    throw new LocalError(`--script ${file} has no default export function.`, { exitCode: 2, fix: "export default async ({ page, origin, account, expect }) => { ... }" });
  }
  return loaded.default(input);
}

function writeOutputs(dir, { screenshot, text, aria, report }) {
  mkdirSync(dir, { recursive: true });
  for (const name of OUTPUT_FILES) rmSync(join(dir, name), { force: true });
  if (screenshot) writeFileSync(join(dir, "page.png"), screenshot);
  writeFileSync(join(dir, "page.txt"), text ?? "");
  writeFileSync(join(dir, "page.aria.yml"), aria ?? "");
  writeFileSync(join(dir, "report.json"), `${JSON.stringify(report, null, 1)}\n`);
}

function rowLine(row) {
  const status = row.label ?? (row.actions.length ? `open: ${row.actions.join("/")}` : "no status");
  return `${row.region ? `${row.region.slice(0, 22)} ` : ""}${row.time ?? "--"} ${row.title ?? row.text.slice(0, 40)} [${status}] tone=${row.tone ?? "?"}${row.notices.length ? ` (${row.notices.join("; ").slice(0, 40)})` : ""}`;
}

function printSummary(report, { dir, cwd, verdictResult }) {
  const shown = (file) => {
    const path = relative(cwd, join(dir, file));
    return path.startsWith("..") || isAbsolute(path) ? join(dir, file) : path;
  };
  out(`local:see ${report.route} as ${report.account?.email ?? "nobody (signed out)"} at ${report.viewport.width}x${report.viewport.height}${report.viewport.mobile ? " mobile" : ""}`);
  out(`  url      ${report.finalUrl ?? "(none)"}  status ${report.status ?? "none"}  title ${JSON.stringify(report.title ?? "")}`);
  const server = report.server;
  out(`  server   next dev pid ${server.pid} on ${server.origin} (${server.reused ? "reused" : `started in ${server.startedSeconds}s`}; ${server.after})`);
  out(`  rows     ${report.rows.length} [data-occurrence-id]${report.rows.length ? `; first ${Math.min(5, report.rows.length)}:` : ""}`);
  for (const row of report.rows.slice(0, 5)) out(`           ${rowLine(row)}`);
  if (report.parentRows.length) out(`  routines ${report.parentRows.length} [data-parent-slot-key] (${report.parentRows.filter((row) => row.expanded).length} expanded)`);
  const headings = report.headings.slice(0, 6).map((heading) => heading.text).join(" | ");
  if (headings) out(`  headings ${headings}`);
  for (const dialog of report.dialogs) out(`  dialog   ${JSON.stringify(dialog.name)} open${dialog.coversRows ? `, covers ${dialog.coversRows} row(s)` : ""}`);
  for (const overlay of report.overlays) {
    const titles = overlay.rows.map((row) => row.title ?? row.id).slice(0, 3).join(", ");
    out(`  overlay  ${JSON.stringify(overlay.name)} (${overlay.position} ${overlay.tag}) covers ${overlay.coversRows} row(s) in the viewport: ${titles}${report.fullPage ? "" : "; --full-page shows them"}`);
  }
  if (report.script) out(`  script   ${report.script.file}: ${report.script.ok ? `passed in ${report.script.seconds}s` : `FAILED: ${report.script.error.split("\n")[0]}`}`);
  const c = report.console;
  const n = report.network;
  out(`  console  ${c.errors.length} error(s), ${c.warnings.length} warning(s) unexpected; ${c.allowlisted.length} allowlisted`);
  out(`  network  ${n.failed.length} failed, ${n.httpErrors.length} HTTP error(s) unexpected; ${n.allowlisted.length} allowlisted`);
  out(`  server   ${report.serverLog.errors.length} unexpected log error(s)`);
  for (const issue of report.knownProductIssues) {
    out(`  known    product issue, not counted: ${issue.summary}${issue.visible === true ? " (shown on this page)" : issue.visible === false ? " (not on screen here)" : ""} [${issue.id}]`);
  }
  for (const entry of [...c.errors, ...c.warnings, ...n.failed, ...n.httpErrors, ...report.serverLog.errors].slice(0, 8)) {
    out(`    ! ${entry.kind}${entry.type ? `:${entry.type}` : ""} ${entry.status ?? ""}${entry.error ?? ""} ${entry.url ?? ""} ${entry.text ?? ""} ${entry.body ? `body: ${entry.body.slice(0, 80)}` : ""}`.replace(/\s+/g, " ").slice(0, 220));
  }
  out(`  files    ${shown("page.png")} ${shown("page.txt")} ${shown("page.aria.yml")} ${shown("report.json")}`);
  out(`  timings  ${Object.entries(report.timings).map(([name, value]) => `${name} ${value}s`).join(", ")}`);
  out(verdictResult.exitCode === 0 ? "OK: the route rendered with no unexpected errors" : `CHECK FAILED: ${verdictResult.reasons.join("; ")}`);
}

/** What a signal handler must clean up: the Chrome and next dev of the run in progress. */
const running = { browser: null, app: null };

/**
 * Install SIGINT/SIGTERM cleanup before any work, so a Ctrl-C during the stack check or
 * seeding also ends the children and runs the "exit" handlers that release locks. The
 * terminal already sent SIGINT to the children in its foreground group, so they get
 * SIGTERM, not a second SIGINT (which npm and vitest take as a forced quit). Returns the
 * uninstaller.
 */
function installSignalCleanup() {
  let handled = false;
  const onSignal = (signal) => {
    if (handled) return; // a second Ctrl-C while cleaning up: the cleanup is synchronous and already running
    handled = true;
    const { browser, app } = running;
    note(`${signal}: stopping${browser ? " Chrome," : ""}${activeChildren.size ? " child processes," : ""} ${app?.kept ? "(next dev stays: --keep)" : "next dev if it started"}`);
    for (const child of activeChildren) signalChild(child, "SIGTERM");
    try { browser?.process?.()?.kill("SIGKILL"); } catch { /* gone */ }
    if (app) app.releaseNow();
    else abortStartingApp();
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  return () => {
    process.removeListener("SIGINT", onSignal);
    process.removeListener("SIGTERM", onSignal);
  };
}

/** One full run. Returns the exit code. Call through main(), which installs the signal cleanup. */
export async function see(options, { repoDir = repoRoot(), cwd = hostEnv("INIT_CWD") || process.cwd() } = {}) {
  const started = Date.now();
  const timings = {};
  const paths = statePaths({ repoDir });
  const dir = outputDir({ out: options.out, route: options.route, viewport: options.viewport, account: options.account, worktreeDir: paths.worktree.dir, cwd });
  const scriptFile = options.script ? (isAbsolute(options.script) ? options.script : resolve(cwd, options.script)) : null;
  if (scriptFile && !existsSync(scriptFile)) {
    throw new LocalError(`--script ${scriptFile} does not exist.`, { exitCode: 2, fix: "npm run local:see -- /timeline --account see --script scripts/local/examples/timeline-complete.mjs   # an example to copy" });
  }

  let stepStart = Date.now();
  const stack = await requireLocalStack({ repoDir, paths, drift: "error" });
  timings.stack = elapsed(stepStart);
  const account = options.account === "none" ? null : await ensureAccount({ repoDir, paths, stack, slug: options.account, timings });

  let app = null;
  let browser = null;
  try {
    stepStart = Date.now();
    app = await ensureApp({ repoDir, stack, keep: options.keep, paths, log: note });
    running.app = app;
    timings.server = elapsed(stepStart);
    let session = null;
    if (account) {
      stepStart = Date.now();
      session = await mintSession(options.account, { stack, origin: app.origin, repoDir });
      timings.session = elapsed(stepStart);
    }
    stepStart = Date.now();
    browser = await launchChrome();
    running.browser = browser;
    timings.chrome = elapsed(stepStart);
    const { viewport } = options;
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      deviceScaleFactor: viewport.mobile ? 2 : 1,
      isMobile: viewport.mobile,
      hasTouch: viewport.mobile,
      locale: "en-US",
      timezoneId: SEED_TIMEZONE,
      reducedMotion: "reduce",
    });
    if (session) await context.addCookies(session.cookies);
    const page = await context.newPage();

    const entries = [];
    let capturing = true;
    page.on("console", (message) => {
      if (!capturing || !["error", "warning"].includes(message.type())) return;
      const location = message.location();
      entries.push(consoleEntry({ type: message.type(), text: message.text(), location: location?.url ? `${location.url}:${location.lineNumber}` : null }));
    });
    page.on("pageerror", (error) => { if (capturing) entries.push(consoleEntry({ type: "pageerror", text: error.stack ?? String(error) })); });
    page.on("requestfailed", (request) => {
      if (!capturing) return;
      entries.push({ kind: "network", type: "failed", method: request.method(), resourceType: request.resourceType(), url: request.url().slice(0, 300), error: request.failure()?.errorText ?? "failed" });
    });
    const bodies = [];
    const documents = new Set(); // main-frame navigations >= 400: reported as `status`, not twice
    page.on("response", (response) => {
      if (!capturing || response.status() < 400) return;
      if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) { documents.add(response.url()); return; }
      const entry = { kind: "network", type: "httpError", method: response.request().method(), resourceType: response.request().resourceType(), url: response.url().slice(0, 300), status: response.status() };
      entries.push(entry);
      // The start of an error body says why (for example { alert: { code: "chat_off" } }).
      if (entry.resourceType !== "document") bodies.push(response.text().then((text) => { entry.body = text.slice(0, 300); }, () => {}));
    });

    const logStart = app.logOffset();
    const url = `${app.origin}${options.route}`;
    stepStart = Date.now();
    let status = null;
    let loadError = null;
    try {
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: options.navTimeoutMs ?? DEFAULT_NAV_TIMEOUT_S * 1000 });
      status = response?.status() ?? null;
    } catch (error) {
      loadError = error instanceof Error ? error.message.split("\n")[0] : String(error);
    }
    timings.navigate = elapsed(stepStart);

    stepStart = Date.now();
    let waitFailed = null;
    if (!loadError && options.wait) {
      try { await page.waitForSelector(options.wait, { state: "visible", timeout: options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_S * 1000 }); } catch { waitFailed = options.wait; }
    }
    if (!loadError) {
      try { await page.waitForLoadState("networkidle", { timeout: IDLE_TIMEOUT_MS }); } catch { /* polling or streaming keeps it busy */ }
      await page.waitForTimeout(SETTLE_MS);
    }
    timings.settle = elapsed(stepStart);

    let script = null;
    if (scriptFile && !loadError) {
      stepStart = Date.now();
      const scriptLog = [];
      try {
        await runScript(scriptFile, {
          page, context, origin: app.origin, account: account ? { slug: options.account, email: account.email, userId: session?.userId ?? null } : null,
          expect: createExpect(), log: (line) => { scriptLog.push(String(line)); note(`script: ${line}`); },
        });
        script = { file: relative(repoDir, scriptFile) || scriptFile, ok: true, error: null, log: scriptLog };
      } catch (error) {
        if (error instanceof LocalError) throw error;
        script = { file: relative(repoDir, scriptFile) || scriptFile, ok: false, error: error instanceof Error ? (error.stack ?? error.message) : String(error), log: scriptLog };
      }
      script.seconds = elapsed(stepStart);
      try { await page.waitForLoadState("networkidle", { timeout: IDLE_TIMEOUT_MS }); } catch { /* as above */ }
    }

    stepStart = Date.now();
    const finalUrl = page.url();
    let facts = { title: null, rows: [], parentRows: [], headings: [], dialogs: [], overlays: [], shownTexts: null };
    let text = "";
    let aria = "";
    let screenshot = null;
    const textsToFind = Object.values(KNOWN_PRODUCT_ISSUES).map((issue) => issue.visibleText).filter(Boolean);
    try { facts = await page.evaluate(collectPageFacts, textsToFind); } catch (error) { note(`could not read the page: ${error instanceof Error ? error.message.split("\n")[0] : error}`); }
    try { text = await page.locator("body").innerText({ timeout: 10_000 }); } catch { /* empty page */ }
    try { aria = await page.locator("body").ariaSnapshot({ timeout: 20_000 }); } catch (error) { aria = `# ariaSnapshot failed: ${error instanceof Error ? error.message.split("\n")[0] : error}\n`; }
    try {
      screenshot = await page.screenshot({
        fullPage: options.fullPage, caret: "initial", animations: "disabled", timeout: 30_000,
        // The Next dev badge sits over the sidebar's last item; it is not part of the app.
        style: "nextjs-portal { display: none !important; }",
      });
    } catch (error) { note(`screenshot failed: ${error instanceof Error ? error.message.split("\n")[0] : error}`); }
    capturing = false;
    await Promise.race([Promise.all(bodies), new Promise((done) => setTimeout(done, 3_000))]);
    timings.capture = elapsed(stepStart);
    await browser.close();
    browser = null;
    running.browser = null;

    const serverText = readLogSince(app.logFile, logStart);
    const all = [...entries.filter((entry) => !isDocumentEcho(entry, documents)), ...serverProblems(serverText)];
    if (loadError) all.push({ kind: "network", type: "failed", url, error: loadError });
    const { unexpected, allowlisted } = classifyEntries(all);
    const loginRedirect = redirectedToLogin(options.route, finalUrl);
    const verdictResult = verdict({ status, loginRedirect, waitFailed, scriptError: script && !script.ok ? script.error : null, unexpected });
    const released = await app.release({ log: note });
    running.app = null;
    timings.total = elapsed(started);

    const report = {
      route: options.route,
      url,
      finalUrl,
      status,
      title: facts.title,
      viewport: options.viewport,
      account: account ? { slug: options.account, email: account.email, userId: session?.userId ?? null, seededNow: account.seeded } : null,
      redirectedToLogin: loginRedirect,
      ok: verdictResult.exitCode === 0,
      reasons: verdictResult.reasons,
      timings,
      server: {
        origin: app.origin, port: app.port, pid: app.pid, reused: app.reused, startedSeconds: app.startedSeconds,
        after: app.kept && !released.stopped ? "left running (--keep); stop: npm run local:see -- --stop" : released.stopped ? `stopped${released.reason ? ` (${released.reason})` : ""}` : "not running",
        log: relative(repoDir, app.logFile),
      },
      fullPage: options.fullPage === true,
      rows: facts.rows,
      parentRows: facts.parentRows,
      headings: facts.headings,
      dialogs: facts.dialogs,
      overlays: facts.overlays ?? [],
      knownProductIssues: knownProductIssues(allowlisted, { shownTexts: facts.shownTexts ?? null }),
      wait: options.wait ? { selector: options.wait, found: !waitFailed, timeoutSeconds: (options.waitTimeoutMs ?? DEFAULT_WAIT_TIMEOUT_S * 1000) / 1000 } : null,
      script,
      console: {
        errors: unexpected.filter((entry) => entry.kind === "console" && entry.type !== "warning"),
        warnings: unexpected.filter((entry) => entry.kind === "console" && entry.type === "warning"),
        allowlisted: allowlisted.filter((entry) => entry.kind === "console"),
      },
      network: {
        failed: unexpected.filter((entry) => entry.kind === "network" && entry.type === "failed"),
        httpErrors: unexpected.filter((entry) => entry.kind === "network" && entry.type === "httpError"),
        allowlisted: allowlisted.filter((entry) => entry.kind === "network"),
      },
      serverLog: { errors: unexpected.filter((entry) => entry.kind === "server"), allowlisted: allowlisted.filter((entry) => entry.kind === "server") },
      generatedAt: new Date().toISOString(),
    };
    writeOutputs(dir, { screenshot, text, aria, report });
    printSummary(report, { dir, cwd, verdictResult });
    return verdictResult.exitCode;
  } finally {
    if (browser) { try { await browser.close(); } catch { /* gone */ } }
    await app?.release({ log: note });
    running.browser = null;
    running.app = null;
  }
}

function printError(error) {
  if (error instanceof LocalError) {
    note(error.message);
    for (const line of error.details ?? []) process.stderr.write(`  ${line}\n`);
    if (error.fix) process.stderr.write(`Fix: ${error.fix}\n`);
    return error.exitCode;
  }
  note(`unexpected error: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  return 2;
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try { options = parseSeeArgs(argv); } catch (error) { return printError(error); }
  if (options.help) { out(USAGE); return 0; }
  const uninstall = installSignalCleanup();
  const repoDir = repoRoot();
  try {
    if (options.stop) {
      // stopApp says what it stopped, dropped or restored; print one line only when nothing ran.
      const result = await stopApp({ repoDir, log: (line) => out(`local:see: ${line}`) });
      if (!result.stopped) out("local:see: no next dev from local:see is running in this worktree");
      return 0;
    }
    return await see(options, { repoDir });
  } catch (error) {
    return printError(error);
  } finally {
    uninstall();
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try { return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (isMain()) {
  // Exit explicitly: keep-alive sockets and the Supabase client would hold the process open for seconds.
  main().then((code) => process.exit(code), (error) => process.exit(printError(error)));
}
