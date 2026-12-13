import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, test, vi } from "vitest";
import { accountSyncSame, type AccountSyncEntity } from "@cadence/core/resolvers/account-sync.resolver";
import * as runtime from "@cadence/local-runtime/account-sync";
import type { AccountSyncPorts } from "@cadence/local-runtime/ports";
import { applyOccurrenceStatusTransition } from "@/lib/services/occurrence.service";
import { macAccountSyncPorts, portabilityEntities } from "../apps/desktop/src/account/account-sync";
import { finishFirstAccountLink } from "../apps/desktop/src/account/first-link";
import { saveLocalDayNote } from "../apps/desktop/src/local-day-note.service";
import { localCommand } from "../apps/desktop/src/local-store";
import { playDay, type DayContext, type DayReport } from "./helpers/account-sync-delta-bench/day";
import { adminClient, benchEmail, explainAs, httpFetch, readBenchHostedConfig, signIn, sqlText, type ExplainCapture } from "./helpers/account-sync-delta-bench/hosted";
import { MARKS_PER_SIDE, markShortfalls } from "./helpers/account-sync-delta-bench/marks";
import { Meter, type RoundResult } from "./helpers/account-sync-delta-bench/meter";
import { BenchStore, benchBridge, contractBinaryExists } from "./helpers/account-sync-delta-bench/store";

// The Mac's real ports over the contract binary's SQLite store.
vi.mock("@tauri-apps/api/core", async () => {
  const { benchBridge: bridge } = await import("./helpers/account-sync-delta-bench/store");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});

/**
 * Ticket 410, the delta sync benchmark (docs/plans/2026-12-10-incremental-delta-sync.md §8.5).
 * One Mac (the contract binary's store, driven through the Mac's ports by the local runtime)
 * and the web share a seeded account on this worktree's local stack. For each fixture
 * (`npm run local -- seed --scenario year`, `year-2x-history`, `year-2x-behaviors`) it times:
 *
 *   - the first automatic round after a first link, with a web mark and a Mac day note made
 *     during the link (expected: a delta round);
 *   - a full round with nothing changed (`deltaRounds: false`);
 *   - one-day delta rounds: each day is the hosted horizon run and the Mac's generation, the
 *     day's reminder "sent" updates, 10 web and 10 Mac marks and one schedule edit;
 *   - one more day with the daily audits due (the round after 24 hours runs them);
 *   - a 35-day catch-up: 35 such days on both sides with one schedule edit, then one round;
 *
 * and records |W|, R0's share of W, the read and reply sizes, the port split, and on hosted
 * EXPLAIN (ANALYZE, BUFFERS) of `read_account_sync_changes` and of the delta apply (its step-2
 * and step-5 projections and the advisory-lock window), in a rolled-back transaction outside
 * the timed rounds. Run it from `npm run local -- exec` (docs/OPERATIONS.md, "Local
 * self-verification"); the no-JIT numbers come from the same file under
 * `--config tests/helpers/account-sync-delta-bench/vitest.jitless.config.ts`, whose forked
 * worker runs `--jitless`. It never touches the shared chaos stack. Results go to
 * .local/account-sync-delta-bench/.
 */

const config = readBenchHostedConfig();
const enabled = Boolean(config) && contractBinaryExists();
const jitless = /(^|\s)--jitless(\s|$)/.test(process.env.NODE_OPTIONS ?? "") || process.execArgv.includes("--jitless");
const MODE = jitless ? "jitless" : "jit";
// --jitless removes WebAssembly, which Node's fetch needs; every client then uses node:http.
if (jitless) globalThis.fetch = httpFetch as typeof fetch;

const ALL_FIXTURES = [
  { name: "year", slug: "delta-bench", scenario: "year" },
  { name: "year-2x-history", slug: "delta-bench-2y", scenario: "year-2x-history" },
  { name: "year-2x-behaviors", slug: "delta-bench-wide", scenario: "year-2x-behaviors" },
] as const;
const wanted = (process.env.CADENCE_DELTA_BENCH_FIXTURES ?? ALL_FIXTURES.map((fixture) => fixture.name).join(",")).split(",").map((name) => name.trim());
const FIXTURES = ALL_FIXTURES.filter((fixture) => wanted.includes(fixture.name));
const DAYS = Number(process.env.CADENCE_DELTA_BENCH_DAYS ?? 5);
const RESEED = process.env.CADENCE_DELTA_BENCH_RESEED !== "0";
const CATCH_UP = (process.env.CADENCE_DELTA_BENCH_CATCHUP ?? "year").split(",").map((name) => name.trim());
const CATCH_UP_DAYS = 35;

/** §8.5 targets. */
const TARGETS = { oneDayJitMs: 1_000, oneDayJitlessMs: 3_000, maxBytes: 1024 * 1024, doubledGrowth: 1.2 };
const MB = 1024 * 1024;

type FixtureResult = {
  fixture: string; slug: string; entities: number; snapshotBytes: number; linkMs: number;
  rounds: RoundResult[]; explain: { readChanges: ExplainCapture | null; apply: ExplainCapture | null; applyKeys: number | null; errors: string[] };
  converged: { keys: number; differing: number; examples: string[] };
  /** Every played day in order; the first DAYS are the days of "one-day delta 1" to DAYS. */
  days: DayReport[];
};

const median = (values: readonly number[]) => {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const errorText = (error: unknown) => error instanceof Error ? error.message : typeof error === "string" ? error : JSON.stringify(error);

function reseed(slug: string, scenario: string) {
  execFileSync("npm", ["run", "-s", "local", "--", "seed", "--account", slug, "--fresh", "--scenario", scenario], { stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * MB });
}

async function runFixture(fixture: (typeof ALL_FIXTURES)[number]): Promise<FixtureResult> {
  const cfg = config!;
  if (RESEED) reseed(fixture.slug, fixture.scenario);
  const meter = new Meter();
  const mac = await signIn(cfg, fixture.slug, meter.onFetch);
  const web = await signIn(cfg, fixture.slug);
  const admin = adminClient(cfg);
  const store = new BenchStore();
  await store.create();
  benchBridge.store = store;
  try {
    const profile = await localCommand("readProfile", {});
    await benchBridge.invoke("auth_record_account_metadata", { hostedUserId: mac.userId, email: benchEmail(fixture.slug), authenticatedAt: new Date().toISOString() });
    const zone = (await web.client.from("profiles").select("timezone").eq("id", web.userId).single()).data!.timezone;
    const today = Temporal.Now.zonedDateTimeISO(zone).toPlainDate();
    const snapshot = await web.client.rpc("read_account_sync_snapshot", { contract: 15 } as never);
    const snapshotEntities = (snapshot.data as unknown as { entities: AccountSyncEntity[] }).entities;

    // The first link (hydrate), with a web mark and a Mac day note made while it runs.
    const openToday = await web.client.from("occurrences").select("id").eq("user_id", web.userId).eq("local_date", today.toString()).eq("status", "unresolved").order("scheduled_for").limit(1);
    const noteDates = new Set(snapshotEntities.filter((row) => row.kind === "day_note").map((row) => (row.value as { local_date: string }).local_date));
    let noteDate = today.subtract({ days: 1 });
    while (noteDates.has(noteDate.toString())) noteDate = noteDate.subtract({ days: 1 });
    store.before = { operation: "applyFirstLinkAccountSync", run: async () => {
      if (openToday.data?.[0]) await applyOccurrenceStatusTransition(web.client, web.userId, { occurrenceId: openToday.data[0].id, expectedStatus: "unresolved", nextStatus: "completed", now: Temporal.Now.instant() });
      await saveLocalDayNote(profile.id, { localDate: noteDate.toString(), expectedNote: "", note: "Saved during the first link." }, Temporal.Now.instant());
    } };
    const linkStarted = performance.now();
    const linked = await finishFirstAccountLink({ client: mac.client as never, profile, hostedUserId: mac.userId, choice: "hydrate" });
    const linkMs = performance.now() - linkStarted;
    if (linked.status !== "complete") throw new Error(`The first link ended as ${linked.status}.`);

    const ctx: DayContext = { web: web.client as never, admin: admin as never, userId: web.userId, profileId: profile.id, zone };
    let clockOffsetMs = 0;
    const ports = (): AccountSyncPorts => meter.ports(macAccountSyncPorts(mac.client as never, () => new Date(Date.now() + clockOffsetMs).toISOString()));
    const rounds: RoundResult[] = [];
    const round = async (label: string, options: { deltaRounds?: boolean } = {}) => {
      meter.reset();
      const started = performance.now();
      let error: string | undefined;
      try {
        const status = await runtime.synchronizeAccount(ports(), profile.id, options);
        if (status.state !== "current") error = `state ${status.state}${"message" in status ? `: ${String(status.message)}` : ""}`;
      } catch (failure) { error = errorText(failure); }
      const result = meter.result(label, performance.now() - started, error);
      rounds.push(result);
      return result;
    };

    await round("first round after the first link");
    await round("full round, nothing changed", { deltaRounds: false });
    const days: DayReport[] = [];
    let day = today;
    for (let index = 1; index <= DAYS; index += 1) {
      day = day.add({ days: 1 });
      days.push(await playDay(ctx, day, { side: index % 2 ? "web" : "mac", index }));
      await round(`one-day delta ${index}`);
    }
    // The same day without its schedule edit, to show what the edit adds to W.
    for (let index = 1; index <= 2; index += 1) {
      day = day.add({ days: 1 });
      days.push(await playDay(ctx, day, null));
      await round(`one-day delta without the schedule edit ${index}`);
    }

    // EXPLAIN day: the same day shape; the read and the apply are explained first, in a rolled-back transaction, outside the time.
    day = day.add({ days: 1 });
    days.push(await playDay(ctx, day, { side: "web", index: DAYS + 1 }));
    const explain: FixtureResult["explain"] = { readChanges: null, apply: null, applyKeys: null, errors: [] };
    meter.beforeHosted = (name, input) => {
      if (name === "readChanges" && !explain.readChanges) {
        const { epoch, after } = input as { epoch: string; after: number };
        explain.readChanges = explainAs(cfg, mac.userId, `public.read_account_sync_changes(15, ${sqlText(epoch)}::uuid, ${after}::bigint)`);
      }
      if (name === "applyAccountSyncPlan" && !explain.apply && (input as { mode?: unknown }).mode === "delta") {
        explain.applyKeys = ((input as { workingKeys: unknown[] }).workingKeys).length;
        // Step 5 is a PL/pgSQL assignment, which auto_explain does not log; the same expression
        // after the apply, in its transaction, is its cost on the post-apply rows.
        const working = sqlText(JSON.stringify((input as { workingKeys: unknown[] }).workingKeys));
        explain.apply = explainAs(cfg, mac.userId, `public.apply_account_sync_plan(${sqlText(JSON.stringify(input))}::jsonb)`,
          [`cadence_private.project_account_sync_snapshot(cadence_private.account_sync_working_snapshot(${working}::jsonb), 15)`]);
      }
    };
    await round("one-day delta (EXPLAIN captured; time includes nothing of it)");
    meter.beforeHosted = null;
    const captureErrors = [...meter.captureErrors];

    // The round 24 hours after the last audits runs both (§5.6).
    day = day.add({ days: 1 });
    days.push(await playDay(ctx, day, { side: "mac", index: DAYS + 2 }));
    clockOffsetMs = 25 * 60 * 60 * 1000;
    await round("one-day delta with the daily audits due");

    if (CATCH_UP.includes(fixture.name) || CATCH_UP.includes("all")) {
      for (let index = 1; index <= CATCH_UP_DAYS; index += 1) {
        day = day.add({ days: 1 });
        days.push(await playDay(ctx, day, index === 17 ? { side: "web", index: DAYS + 3 } : null));
      }
      clockOffsetMs = (25 + CATCH_UP_DAYS * 24) * 60 * 60 * 1000;
      await round(`${CATCH_UP_DAYS}-day catch-up`);
      clockOffsetMs = (26 + CATCH_UP_DAYS * 24) * 60 * 60 * 1000;
      await round(`round after the ${CATCH_UP_DAYS}-day catch-up`);
    }

    // Both sides hold the same rows.
    const local = portabilityEntities(await localCommand("readImportSnapshot", { profileId: profile.id }));
    const hosted = (await web.client.rpc("read_account_sync_snapshot", { contract: 15 } as never)).data as unknown as { entities: AccountSyncEntity[] };
    const key = (row: AccountSyncEntity) => `${row.kind}:${row.id}`;
    const hostedRows = new Map(hosted.entities.map((row) => [key(row), row]));
    const localRows = new Map(local.map((row) => [key(row), row]));
    const differing = [...new Set([...hostedRows.keys(), ...localRows.keys()])].filter((id) => {
      try { return !accountSyncSame(localRows.get(id) ?? null, hostedRows.get(id) ?? null); } catch { return true; }
    });
    return {
      fixture: fixture.name, slug: fixture.slug, entities: snapshotEntities.length, snapshotBytes: JSON.stringify(snapshot.data).length, linkMs,
      rounds, explain: { ...explain, errors: captureErrors }, converged: { keys: hostedRows.size, differing: differing.length, examples: differing.slice(0, 5) }, days,
    };
  } finally {
    benchBridge.store = null;
    await store.destroy();
  }
}

const ms = (value: number) => Number.isFinite(value) ? `${Math.round(value)} ms` : "-";
const kb = (value: number) => value < 0 ? "?" : value >= MB ? `${(value / MB).toFixed(2)} MB` : `${(value / 1024).toFixed(1)} KB`;

function table(results: readonly FixtureResult[]) {
  const lines = [`Delta sync benchmark (${MODE}, Node ${process.versions.node}, ${new Date().toISOString()})`, "",
    "| Fixture | Round | Mode | Wall | Hosted | Store | JS | W | R0 (share) | Feed rows | Largest read | Apply request | Apply reply |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|"];
  for (const result of results) {
    lines.push(`| ${result.fixture} | first link (hydrate), ${result.entities} entities, ${kb(result.snapshotBytes)} | - | ${ms(result.linkMs)} | | | | | | | | | |`);
    for (const row of result.rounds) {
      const share = row.workingKeys ? ` (${Math.round((100 * (row.r0Keys ?? 0)) / row.workingKeys)}%)` : "";
      lines.push(`| ${result.fixture} | ${row.label}${row.error ? ` **error: ${row.error.slice(0, 80)}**` : ""} | ${row.mode} ${row.outcome} | ${ms(row.wallMs)} | ${ms(row.hostedMs)} | ${ms(row.storeMs)} | ${ms(row.jsMs)} | ${row.workingKeys ?? "-"} | ${row.r0Keys ?? "-"}${share} | ${row.changeRows ?? "-"} | ${kb(row.maxReadBytes)} | ${kb(row.applyRequestBytes)} | ${kb(row.applyReplyBytes)} |`);
    }
    lines.push(`| ${result.fixture} | converged: ${result.converged.differing} of ${result.converged.keys} keys differ | | | | | | | | | | | |`);
  }
  for (const result of results) {
    lines.push("", `W by kind and runtime events, ${result.fixture}:`);
    for (const row of result.rounds.filter((entry) => entry.workingKeys !== null)) {
      const events = row.events.map((entry) => `${entry.event} ${JSON.stringify(entry.detail)}`).join("; ");
      lines.push(`- ${row.label}: ${Object.entries(row.workingKinds).map(([kind, count]) => `${kind} ${count}`).join(", ")}${events ? `; events: ${events.slice(0, 300)}` : ""}`);
    }
  }
  for (const result of results) {
    const { readChanges, apply, applyKeys, errors } = result.explain;
    lines.push("", `EXPLAIN (ANALYZE, BUFFERS), ${result.fixture}:`);
    for (const error of errors) lines.push(`- capture failed: ${error}`);
    if (readChanges) lines.push(`- read_account_sync_changes: ${readChanges.top.ms.toFixed(1)} ms, shared hit ${readChanges.top.sharedHit}, read ${readChanges.top.sharedRead}, ${readChanges.statements} nested statements; slowest: ${readChanges.nested.slice(0, 3).map((row) => `${row.ms.toFixed(1)} ms "${row.query.slice(0, 90)}"`).join("; ")}`);
    if (apply) {
      const step2 = apply.nested.find((row) => /account_sync_working_snapshot\(v_working\)/.test(row.query) && /head\.epoch/.test(row.query));
      const step5 = apply.after[0];
      lines.push(`- apply_account_sync_plan (delta, ${applyKeys} working keys): ${apply.top.ms.toFixed(1)} ms in the call, about the advisory-lock window (taken right after the request fingerprint, held to commit), shared hit ${apply.top.sharedHit}, read ${apply.top.sharedRead}, temp ${apply.top.temp}`);
      lines.push(`  - step 2 (head and W projected): ${step2 ? `${step2.ms.toFixed(1)} ms, shared hit ${step2.sharedHit}, read ${step2.sharedRead}` : "not found"}`);
      lines.push(`  - step 5 (post-apply W projected; the same expression run after the call): ${step5 ? `${step5.ms.toFixed(1)} ms, shared hit ${step5.sharedHit}, read ${step5.sharedRead}` : "not captured"}`);
    }
  }
  return lines;
}

/** The §8.5 targets this run can judge. */
function judge(results: readonly FixtureResult[]) {
  const oneDay = (result: FixtureResult) => result.rounds.filter((row) => /^one-day delta \d+$/.test(row.label));
  const verdicts: { target: string; value: string; pass: boolean }[] = [];
  for (const result of results) {
    const rows = oneDay(result);
    const allDelta = rows.every((row) => row.mode === "delta" && !row.error);
    verdicts.push({ target: `${result.fixture}: every one-day round ran delta`, value: rows.map((row) => `${row.mode} ${row.outcome}`).join(", "), pass: allDelta });
    const short = markShortfalls(result.days.slice(0, rows.length));
    verdicts.push({ target: `${result.fixture}: every one-day round held ${MARKS_PER_SIDE} web and ${MARKS_PER_SIDE} Mac marks`, value: short.length ? short.join("; ") : "all held", pass: short.length === 0 });
    const wall = median(rows.map((row) => row.wallMs));
    if (result.fixture === "year") {
      verdicts.push(jitless
        ? { target: `year: one-day delta under ${TARGETS.oneDayJitlessMs} ms jitless (median)`, value: ms(wall), pass: wall < TARGETS.oneDayJitlessMs }
        : { target: `year: one-day delta under ${TARGETS.oneDayJitMs} ms with JIT (median)`, value: ms(wall), pass: wall < TARGETS.oneDayJitMs });
    }
    const bytes = Math.max(0, ...rows.map((row) => Math.max(row.maxReadBytes, row.applyReplyBytes)));
    verdicts.push({ target: `${result.fixture}: no read or reply above 1 MB in a one-day round`, value: kb(bytes), pass: bytes <= TARGETS.maxBytes });
  }
  const base = results.find((result) => result.fixture === "year");
  for (const doubled of results.filter((result) => result.fixture !== "year")) {
    if (!base) break;
    const [baseRows, rows] = [oneDay(base), oneDay(doubled)];
    const timeGrowth = median(rows.map((row) => row.wallMs)) / median(baseRows.map((row) => row.wallMs));
    const wGrowth = median(rows.map((row) => row.workingKeys ?? Number.NaN)) / median(baseRows.map((row) => row.workingKeys ?? Number.NaN));
    verdicts.push({ target: `${doubled.fixture}: one-day time grows at most 20% over year`, value: `x${timeGrowth.toFixed(2)}`, pass: timeGrowth <= TARGETS.doubledGrowth });
    verdicts.push({ target: `${doubled.fixture}: one-day |W| grows at most 20% over year`, value: `x${wGrowth.toFixed(2)}`, pass: wGrowth <= TARGETS.doubledGrowth });
  }
  return verdicts;
}

describe.skipIf(!enabled)(`account sync delta benchmark (${MODE})`, () => {
  test("times full, one-day, catch-up and first-link rounds on the year fixtures", async () => {
    const results: FixtureResult[] = [];
    for (const fixture of FIXTURES) results.push(await runFixture(fixture));
    const verdicts = judge(results);
    const lines = [...table(results), "", "Targets (§8.5):", ...verdicts.map((row) => `- ${row.pass ? "PASS" : "FAIL"} ${row.target}: ${row.value}`)];
    const directory = path.resolve(".local/account-sync-delta-bench");
    mkdirSync(directory, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    writeFileSync(path.join(directory, `${MODE}-${stamp}.json`), `${JSON.stringify({ mode: MODE, node: process.versions.node, results, verdicts }, null, 1)}\n`);
    writeFileSync(path.join(directory, `${MODE}-${stamp}.md`), `${lines.join("\n")}\n`);
    console.log(lines.join("\n"));
    for (const result of results) expect(result.converged.differing, `${result.fixture}: the Mac and hosted hold the same rows`).toBe(0);
    if (process.env.CADENCE_DELTA_BENCH_STRICT === "1") expect(verdicts.filter((row) => !row.pass)).toEqual([]);
  }, 4 * 60 * 60 * 1000);
});

if (!enabled) {
  describe("account sync delta benchmark", () => {
    test.skip("needs `npm run local -- exec` (CADENCE_LOCAL_SUPABASE_*) and the contract binary (npm run desktop:contract:test builds it)", () => undefined);
  });
}
