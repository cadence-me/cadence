import { spawnSync } from "node:child_process";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/db/database.types";

/**
 * Ticket 410 benchmark: the hosted side on this worktree's own local stack (`npm run local`),
 * never the shared chaos stack. `npm run local -- exec` sets the CADENCE_LOCAL_* variables; the
 * fixture accounts are `npm run local -- seed` accounts, so a password sign-in gives a real
 * session on the stack's ES256 keys. EXPLAIN runs through psql inside the database container,
 * in a transaction that is rolled back.
 */
export type BenchHostedConfig = { url: string; publishableKey: string; serviceKey: string; dbContainer: string };

export function readBenchHostedConfig(env: NodeJS.ProcessEnv = process.env): BenchHostedConfig | null {
  const url = env.CADENCE_LOCAL_SUPABASE_URL, publishableKey = env.CADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY;
  const serviceKey = env.CADENCE_LOCAL_SUPABASE_SERVICE_KEY, dbContainer = env.CADENCE_LOCAL_SUPABASE_DB_CONTAINER;
  if (!url || !publishableKey || !serviceKey || !dbContainer) return null;
  if (!["localhost", "127.0.0.1"].includes(new URL(url).hostname)) throw new Error("The delta benchmark runs against a loopback Supabase stack only.");
  if (dbContainer.includes("chaos")) throw new Error("The delta benchmark never uses the shared chaos stack.");
  return { url, publishableKey, serviceKey, dbContainer };
}

/** The seed's fixed local password (scripts/local/seed.mjs, SEED_PASSWORD): local stack only. */
const SEED_PASSWORD = "CadenceLocal-aA1!";
export const benchEmail = (slug: string) => `cadence-local-${slug}@example.invalid`;

/** A signed-in client of a seeded account; `onFetch` sees every request and its reply. */
export async function signIn(config: BenchHostedConfig, slug: string, onFetch?: (url: string, init: RequestInit | undefined, response: Response, ms: number) => void) {
  const client = createClient<Database>(config.url, config.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: onFetch ? { fetch: async (input, init) => {
      const started = performance.now();
      const response = await fetch(input, init);
      onFetch(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init, response, performance.now() - started);
      return response;
    } } : {},
  });
  const { data, error } = await client.auth.signInWithPassword({ email: benchEmail(slug), password: SEED_PASSWORD });
  if (error || !data.user) throw new Error(`Signing in to ${benchEmail(slug)} failed: ${error?.message ?? "no user"}. Seed it: npm run local -- seed --account ${slug} --scenario year`);
  return { client: client as SupabaseClient<Database>, userId: data.user.id };
}

export function adminClient(config: BenchHostedConfig) {
  return createClient<Database>(config.url, config.serviceKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
}

/** psql as `postgres` inside the stack's database container; returns stdout and stderr (NOTICEs). */
export function psql(config: BenchHostedConfig, sql: string): { stdout: string; stderr: string } {
  const result = spawnSync("docker", ["exec", "-i", config.dbContainer, "psql", "-U", "postgres", "-d", "postgres", "-X", "-At", "-v", "ON_ERROR_STOP=1"],
    { input: sql, encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  if (result.error) throw new Error(`psql failed: ${result.error.message}`);
  if (result.status !== 0 || /^ERROR:/m.test(result.stderr)) throw new Error(`psql failed: ${result.stderr.split("\n").filter((line) => /ERROR|DETAIL|HINT/.test(line)).slice(-3).join(" ")}`);
  return { stdout: result.stdout, stderr: result.stderr };
}

const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

type PlanNode = { "Actual Total Time"?: number; "Shared Hit Blocks"?: number; "Shared Read Blocks"?: number; "Temp Read Blocks"?: number; "Temp Written Blocks"?: number; "Node Type"?: string };
export type ExplainedStatement = { query: string; ms: number; sharedHit: number; sharedRead: number; temp: number; node: string };
export type ExplainCapture = {
  /** The call itself: the top-level statement as auto_explain logged it (ANALYZE, BUFFERS). */
  top: ExplainedStatement;
  /** Every statement auto_explain logged inside the call (nested), slowest first. */
  nested: ExplainedStatement[];
  statements: number;
};

/**
 * Runs `call` (one SQL expression) as the account in a rolled-back transaction, with
 * auto_explain logging the statement and every statement nested in it with ANALYZE and
 * BUFFERS as JSON NOTICEs. No EXPLAIN wrapper: under one, auto_explain logs no nested
 * statement.
 */
export function explainAs(config: BenchHostedConfig, userId: string, call: string): ExplainCapture {
  const claims = JSON.stringify({ sub: userId, role: "authenticated", aud: "authenticated" });
  const sql = [
    "begin;",
    "set local auto_explain.log_min_duration = 0;", "set local auto_explain.log_analyze = on;", "set local auto_explain.log_buffers = on;",
    "set local auto_explain.log_timing = on;", "set local auto_explain.log_nested_statements = on;", "set local auto_explain.log_level = notice;",
    "set local auto_explain.log_format = json;", "set local client_min_messages = notice;",
    `select set_config('request.jwt.claims', ${literal(claims)}, true);`,
    "set local role authenticated;",
    `select (${call}) is not null as explained_call;`,
    "rollback;",
  ].join("\n");
  const { stdout, stderr } = psql(config, sql);
  const parse = (query: string, plan: PlanNode, ms: number): ExplainedStatement => ({
    query: query.replace(/\s+/g, " ").trim().slice(0, 240), ms,
    sharedHit: plan["Shared Hit Blocks"] ?? 0, sharedRead: plan["Shared Read Blocks"] ?? 0,
    temp: (plan["Temp Read Blocks"] ?? 0) + (plan["Temp Written Blocks"] ?? 0), node: plan["Node Type"] ?? "",
  });
  let top: ExplainedStatement | null = null;
  const nested: ExplainedStatement[] = [];
  const notices = stderr.split(/^NOTICE: {2}duration: /m).slice(1);
  for (const notice of notices) {
    const ms = Number.parseFloat(notice);
    const json = balancedObject(notice);
    try {
      const parsed = JSON.parse(json) as { "Query Text": string; Plan: PlanNode };
      if (parsed["Query Text"].includes("as explained_call")) top = parse(call, parsed.Plan, ms);
      else nested.push(parse(parsed["Query Text"], parsed.Plan, ms));
    } catch { /* a NOTICE that is not a plan */ }
  }
  if (!top) throw new Error(`auto_explain logged no plan for the call (stdout ${stdout.trim().slice(0, 80)}).`);
  nested.sort((a, b) => b.ms - a.ms);
  return { top, nested, statements: nested.length };
}

/** The first JSON object in `text`, by balanced braces outside strings (a NOTICE ends with CONTEXT lines). */
function balancedObject(text: string): string {
  const start = text.indexOf("{");
  let depth = 0, inString = false;
  for (let index = start; start >= 0 && index < text.length; index++) {
    const char = text[index];
    if (inString) { if (char === "\\") index++; else if (char === '"') inString = false; continue; }
    if (char === '"') inString = true;
    else if (char === "{") depth++;
    else if (char === "}" && --depth === 0) return text.slice(start, index + 1);
  }
  return "";
}

export const sqlText = literal;
