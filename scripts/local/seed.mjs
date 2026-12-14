// Deterministic local accounts and their sessions, for `npm run local -- seed` and for the
// tools that need a signed-in account (`local:see`, `local:mcp`).
//
//   import { seedAccount, runSeed, mintSession } from "./seed.mjs";
//   const account = seedAccount("main");                     // { slug, email, password }
//   const seeded = await runSeed({ repoDir, stack, slug: "main" });        // JSON report
//   const session = await mintSession("main", { stack, origin: "http://localhost:3100" });
//   await browserContext.addCookies(session.cookies);
//   const admin = createLocalServiceClient(stack);           // service role, bypasses RLS
//
// Accounts are cadence-local-<slug>@example.invalid with one fixed password. The domain is
// reserved and the stack is loopback only, so the password protects nothing; it is fixed
// so that every tool and every rerun can sign in. The data is written by
// scripts/local/seed-entry.ts through the product's own services.
import { createRequire } from "node:module";
import { join } from "node:path";
import { bundleEntry, runBundle } from "./bundle.mjs";
import { assertLocalStack, createLocalAppEnv, DEFAULT_APP_PORT, isLoopbackUrl } from "./env.mjs";
import { LocalError } from "./state.mjs";

export const SEED_PASSWORD = "CadenceLocal-aA1!";
export const SEED_EMAIL_DOMAIN = "example.invalid";
export const SEED_TIMEZONE = "America/New_York";
/** `up` and `reset` keep these present: "main" for looking at the app, "mcp" for tools that write. */
export const DEFAULT_SEED_ACCOUNTS = Object.freeze(["main", "mcp"]);
/**
 * "year", "year-2x-history" and "year-2x-behaviors" are Ticket 410's delta sync fixture and its
 * two doubled variants (docs/plans/2026-12-10-incremental-delta-sync.md §1, §8.5); they take
 * minutes, not seconds.
 */
export const SEED_SCENARIOS = Object.freeze(["history", "empty", "year", "year-2x-history", "year-2x-behaviors"]);
/** How long one seed may run: the year scenarios mark thousands of Occurrences through the product's writers. */
const SEED_TIMEOUT_MS = Object.freeze({ history: 300_000, empty: 300_000, year: 1_200_000, "year-2x-history": 2_400_000, "year-2x-behaviors": 2_400_000 });
const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export function seedAccountEmail(slug) {
  if (typeof slug !== "string" || !SLUG.test(slug)) {
    throw new LocalError(`An account slug is 1-32 lowercase letters, digits or hyphens, not ${JSON.stringify(slug)}.`, {
      fix: "npm run local -- seed --account main", exitCode: 2,
    });
  }
  return `cadence-local-${slug}@${SEED_EMAIL_DOMAIN}`;
}

/** `{ slug, email, password }` for a slug. Pure. */
export function seedAccount(slug = DEFAULT_SEED_ACCOUNTS[0]) {
  return { slug, email: seedAccountEmail(slug), password: SEED_PASSWORD };
}

/** Which of `slugs` have no account yet, given the seeded emails the database reports. Pure. */
export function missingSeedAccounts(slugs, seededEmails) {
  const present = new Set(seededEmails);
  return slugs.filter((slug) => !present.has(seedAccountEmail(slug)));
}

/**
 * Seed one account and return the entry's JSON report. Idempotent; `fresh` deletes and
 * recreates the account. Runs product code, so it runs with the proven local environment.
 */
export async function runSeed({ repoDir, stack, slug = "main", scenario = "history", fresh = false, port = DEFAULT_APP_PORT }) {
  assertLocalStack(stack);
  if (!SEED_SCENARIOS.includes(scenario)) {
    throw new LocalError(`Unknown scenario ${JSON.stringify(scenario)}; choose one of ${SEED_SCENARIOS.join(", ")}.`, {
      fix: "npm run local -- seed --scenario history", exitCode: 2,
    });
  }
  const account = seedAccount(slug);
  const { env } = createLocalAppEnv({ repoDir, stack, port, baseEnv: process.env });
  const { outfile } = await bundleEntry({ entry: "scripts/local/seed-entry.ts", repoDir, name: "seed" });
  const result = await runBundle(outfile, {
    env, cwd: repoDir, stderr: "pipe", timeoutMs: SEED_TIMEOUT_MS[scenario],
    input: { ...account, scenario, fresh, timezone: SEED_TIMEZONE },
  });
  let report = null;
  try { report = JSON.parse(result.stdout); } catch { report = null; }
  if (result.status !== 0 || !report) {
    throw new LocalError(`Seeding ${account.email} failed.`, {
      details: result.stderr.trim().split("\n").slice(-8),
      fix: `npm run local -- seed --account ${slug}${scenario === "history" ? "" : ` --scenario ${scenario}`} --fresh   # or, if the schema is behind: npm run local -- up`,
    });
  }
  return report;
}

/**
 * Sign a seeded account in without a browser and return its session cookies for the app
 * at `origin` (use http://localhost:<port>, not 127.0.0.1: the app's own redirects and
 * origin checks use localhost).
 *
 *   account  a slug ("main") or { email, password }
 *   returns  { userId, email, expiresAt, cookies: [{ name, value, url }], cookieHeader }
 *
 * `cookies` fits Playwright's context.addCookies; `cookieHeader` fits a fetch `cookie` header.
 */
export async function mintSession(account = "main", { stack, origin, repoDir = null } = {}) {
  assertLocalStack(stack);
  if (!isLoopbackUrl(origin)) {
    throw new LocalError(`mintSession needs a loopback app origin such as http://localhost:${DEFAULT_APP_PORT}, not ${JSON.stringify(origin)}.`, { exitCode: 2 });
  }
  const credentials = typeof account === "string" ? seedAccount(account) : account;
  const require = createRequire(repoDir ? join(repoDir, "package.json") : import.meta.url);
  const { createServerClient } = require("@supabase/ssr");
  const jar = new Map();
  const client = createServerClient(stack.apiUrl, stack.publishableKey, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const cookie of cookies) { if (cookie.value) jar.set(cookie.name, cookie.value); else jar.delete(cookie.name); } },
    },
  });
  const { data, error } = await client.auth.signInWithPassword({ email: credentials.email, password: credentials.password });
  if (error || !data.session) {
    throw new LocalError(`Could not sign in as ${credentials.email} on the local stack (${error?.message ?? "no session"}).`, {
      fix: typeof account === "string" ? `npm run local -- seed --account ${account}` : "npm run local -- seed",
    });
  }
  const cookies = [...jar].map(([name, value]) => ({ name, value, url: origin }));
  return {
    userId: data.user.id,
    email: credentials.email,
    expiresAt: new Date(data.session.expires_at * 1000).toISOString(),
    cookies,
    cookieHeader: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; "),
  };
}

/**
 * A supabase-js client with the local service-role key (bypasses RLS), for tools that read
 * or check what product code wrote. Refuses a stack that is not on loopback.
 */
export function createLocalServiceClient(stack, { repoDir = null } = {}) {
  assertLocalStack(stack);
  const require = createRequire(repoDir ? join(repoDir, "package.json") : import.meta.url);
  const { createClient } = require("@supabase/supabase-js");
  return createClient(stack.apiUrl, stack.serviceRoleKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}
