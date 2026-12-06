import { afterAll, beforeAll, expect, it, vi, describe } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { partialGraph, addGeneratedOccurrences } from "./helpers/mcp-fixture-partial.mjs";
import { buildFixtureBundle, FIXTURE_SOURCE, FIXTURE_RUNTIME_IMPORTS, verifyFixtureDependencies } from "../scripts/build-mcp-hosted-fixtures.mjs";
import { generateKeyPairSync, randomUUID, verify, createHash } from "node:crypto";
import { PROJECT, main, readConfig, runHostedIsolation } from "../scripts/mcp-hosted-isolation.mjs";
import { EventEmitter } from "node:events";
import { runKeyCustody, publicFingerprint, createRunner, createVercelWriter, CUSTODY } from "../scripts/mcp-signing-key-custody.mjs";
import { buildCleanupSql, main as cleanupMain, QA_USERS, TABLES } from "../scripts/mcp-fixture-cleanup.mjs";

describe("mcp-hosted-fixtures", () => {
  const USERS = ["caefd1b8-ea46-485f-8869-119a715fb092", "c05b0d9d-dbdc-4f49-80d2-c55e211ebe7b"];
  const CATEGORY = { id: "a29dd2d0-5425-4180-a29a-01a026ebb8c0", user_id: USERS[0], created_at: "2026-10-28T02:17:19.262435+00:00" };
  const RUN = { runId: "4db9fe6e-a966-4cca-938b-aee5a1b955b7", startedAt: "2026-10-28T02:17:18.882Z", D: "2026-10-27", users: USERS, source: FIXTURE_SOURCE };
  let runFixtures, buildRoot, receipt, bundle;
  beforeAll(async () => {
    expect(process.versions.node.split(".")[0]).toBe("24");
    mkdirSync(".intent/artifacts", { recursive: true });
    buildRoot = mkdtempSync(".intent/artifacts/fixture-bundle-test-");
    const output = join(buildRoot, "fixtures.mjs");
    receipt = buildFixtureBundle(output);
    bundle = await import(pathToFileURL(join(process.cwd(), output)).href);
    ({ runFixtures } = bundle);
  });
  afterAll(() => rmSync(buildRoot, { recursive: true, force: true }));

  async function attempt({ mode = "resume", changeCategory, changeFiles, changeInput, bCategory = false, behavior = false, changeGraph, now = "2026-10-28T21:25:00Z" } = {}) {
    const directory = mkdtempSync(join(tmpdir(), "fixture-resume-test-"));
    const files = { "execution": RUN, "fixture-ids": { a: { category: CATEGORY.id } }, "creation-receipts": [{ path: "/rest/v1/categories", ...CATEGORY }], "resume-started": bundle.PRIOR_RESUME, "resume-fixture-ids": bundle.PARTIAL_IDS };
    const graph = partialGraph(bundle); addGeneratedOccurrences(graph, bundle); changeGraph?.(graph);
    const category = { ...CATEGORY, name: "Review examples", updated_at: CATEGORY.created_at };
    changeCategory?.(category);
    const input = { mode, executionDate: "2026-10-28", allowHostedProject: "qjodzutjxtmtzczbloxa", publishableKey: "sb_publishable_OFFLINE",
      sessions: USERS.map(userId => ({ userId, accessToken: `e30.${Buffer.from(JSON.stringify({ sub: userId, role: "authenticated", exp: 4102444800 })).toString("base64url")}.offline` })) };
    changeInput?.(input);
    const copied = structuredClone(files);
    changeFiles?.(copied);
    for (const [name, value] of Object.entries(copied)) writeFileSync(join(directory, `${name}.json`), JSON.stringify(value));
    const originalBytes = Object.fromEntries(Object.keys(files).map(name => [name, readFileSync(join(directory, `${name}.json`), "utf8")]));
    const calls = [];
    const fetcher = async (url, options) => {
      const parsed = new URL(url), method = options.method ?? "GET";
      const auth = new Headers(options.headers).get("authorization");
      const user = JSON.parse(Buffer.from(auth.split(".")[1], "base64url").toString()).sub;
      calls.push({ path: parsed.pathname, method, ...(options.body ? { payload: JSON.parse(options.body) } : {}) });
      const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { "Content-Type": "application/json" } });
      if (method === "POST") return json({ message: "SECRET_PROVIDER_ERROR_WITH_NOTE_TEXT" }, 400);
      expect(method).toBe("GET");
      if (parsed.pathname === "/auth/v1/user") return json({ id: user });
      if (parsed.pathname === "/rest/v1/profiles") return json({ id: user, timezone: "America/New_York" });
      if (parsed.pathname === "/rest/v1/categories" && !parsed.searchParams.has("id")) return json(user === USERS[0] || bCategory ? [category] : []);
      if (parsed.pathname === "/rest/v1/behaviors" && !parsed.searchParams.has("id")) return json(behavior ? [{ id: "existing" }] : user === USERS[0] ? [{ id: bundle.PARTIAL_IDS.a.walk }] : []);
      const table = parsed.pathname.split("/").at(-1);
      if (graph[table]) return json(graph[table]);
      throw new Error("Unexpected offline request");
    };
    try {
      const result = await runFixtures(input, { directory, fetcher, now: new Date(now) });
      const writes = calls.filter(c => c.method !== "GET");
      const persisted = Object.fromEntries(Object.keys(files).map(name => [name, JSON.parse(readFileSync(join(directory, `${name}.json`)))]));
      const bytesUnchanged = Object.keys(files).every(name => readFileSync(join(directory, `${name}.json`), "utf8") === originalBytes[name]);
      const resumeReceipt = existsSync(join(directory, "completion-started.json")) ? JSON.parse(readFileSync(join(directory, "completion-started.json"))) : null;
      const second = mode === "resume" && writes.length ? await runFixtures(input, { directory, fetcher, now: new Date("2026-10-28T21:25:01Z") }) : null;
      return { result, calls, writes, persisted, second, bytesUnchanged, resumeReceipt };
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  it("builds only frozen product inputs and checks installed runtime dependency versions", () => {
    expect(receipt.source).toBe(FIXTURE_SOURCE);
    expect(receipt.inputs.some(i => i.path === "packages/core/src/services/configuration-payload.ts")).toBe(true);
    expect(receipt.inputs.every(i => /^(lib|packages\/core)\//.test(i.path))).toBe(true);
    expect(receipt.dependencies["@supabase/supabase-js"]).toBe("2.107.0");
    expect(receipt.dependencies["@supabase/phoenix"]).toBe("0.4.2");
    expect(receipt.runtimeImports).toEqual(FIXTURE_RUNTIME_IMPORTS);
    const built = readFileSync(join(buildRoot, "fixtures.mjs"), "utf8");
    expect(built).toContain('from "@cadence-fixture/supabase-js"');
    expect(built).not.toContain('from "@supabase/supabase-js"');
  });

  function runtimeGraph(change = () => {}) {
    const directory = mkdtempSync(join(tmpdir(), "fixture-dependencies-test-"));
    const lock = { packages: {} };
    const install = (location, name, version, dependencies = {}) => {
      const target = join(directory, "node_modules", location);
      mkdirSync(target, { recursive: true });
      writeFileSync(join(target, "package.json"), JSON.stringify({ name, version, dependencies, exports: "./index.js" }));
      writeFileSync(join(target, "index.js"), "throw new Error('dependency verification must not execute packages');\n");
      return target;
    };
    try {
      install("@cadence-fixture/supabase-js", "@supabase/supabase-js", "2.107.0", { "@supabase/auth-js": "2.107.0" });
      const nested = "@cadence-fixture/supabase-js/node_modules/@supabase/auth-js";
      install(nested, "@supabase/auth-js", "2.107.0");
      install("@supabase/supabase-js", "@supabase/supabase-js", "2.118.0");
      install("@supabase/auth-js", "@supabase/auth-js", "2.118.0");
      install("@js-temporal/polyfill", "@js-temporal/polyfill", "0.5.1");
      lock.packages = {
        "node_modules/@supabase/supabase-js": { version: "2.107.0", dependencies: { "@supabase/auth-js": "2.107.0" } },
        "node_modules/@supabase/auth-js": { version: "2.107.0" },
        "node_modules/@js-temporal/polyfill": { version: "0.5.1" },
      };
      change({ install, lock, directory, nested });
      return verifyFixtureDependencies(lock, join(directory, "fixtures.mjs"));
    } finally { rmSync(directory, { recursive: true, force: true }); }
  }

  it("checks the nested frozen graph while newer application packages are hoisted", () => {
    expect(runtimeGraph()).toEqual({
      "@supabase/supabase-js": "2.107.0", "@supabase/auth-js": "2.107.0", "@js-temporal/polyfill": "0.5.1",
    });
  });
  it("refuses a nested dependency with a different version", () => {
    expect(() => runtimeGraph(({ install, nested }) => install(nested, "@supabase/auth-js", "2.118.0")))
      .toThrow("fixture-dependency-drift");
  });
  it("refuses a missing nested dependency that would resolve to the newer application package", () => {
    expect(() => runtimeGraph(({ directory, nested }) => rmSync(join(directory, "node_modules", nested), { recursive: true })))
      .toThrow("fixture-dependency-drift");
  });
  it("refuses an installed dependency declaration that differs from the frozen lock", () => {
    expect(() => runtimeGraph(({ install, nested }) => install(nested, "@supabase/auth-js", "2.107.0", { unexpected: "1.0.0" })))
      .toThrow("fixture-dependency-drift");
  });
  it("reuses the exact partial graph and submits only the remaining status through the frozen planner", async () => {
    const { result, writes, persisted, second, bytesUnchanged, resumeReceipt } = await attempt();
    expect(writes).toHaveLength(1);
    expect(writes[0].path).toBe("/rest/v1/rpc/apply_occurrence_status_transition");
    const p = writes[0].payload;
    expect(p.target_occurrence_id).toBe("8b4d5d5e-d13b-4ab3-bbe4-66b86f337e7d");
    expect(p.planned_status).toBe("not_completed");
    expect(p.planned_completed_at).toBeNull();
    expect(p.planned_event_effective_at).toBeTruthy();
    expect(p.planned_event_effective_at).toBe(p.planned_status_marked_at);
    expect(p.planned_event_recorded_at).toBe(p.planned_status_marked_at);
    expect(result).toMatchObject({ result: "stopped", stage: "a-walk", lastRequest: { status: 400 } });
    expect(JSON.stringify(result)).not.toContain("SECRET_PROVIDER_ERROR");
    expect(persisted.execution).toEqual(RUN);
    expect(bytesUnchanged).toBe(true);
    expect(resumeReceipt).toEqual({ initialD: "2026-10-27", D: "2026-10-28", actualNewYorkDate: "2026-10-28", captureDeadline: bundle.CAPTURE_DEADLINE, resumedAt: "2026-10-28T21:25:00.000Z", runId: RUN.runId, source: FIXTURE_SOURCE, priorResume: bundle.PRIOR_RESUME.resumedAt });
    expect(second).toMatchObject({ result: "stopped", stage: "input", requests: 0 });
  });
  it("preflight has no writes", async () => {
    const { result, writes } = await attempt({ mode: "preflight" });
    expect(result.result).toBe("preflight-passed"); expect(writes).toHaveLength(0);
  });
  it.each(["2026-10-28T03:59:59Z", "2026-10-29T04:00:00Z"])("refuses October27 and October29 in New York before any request: %s", async now => {
    const { result, calls } = await attempt({ now });
    expect(result).toMatchObject({ result: "stopped", stage: "input", requests: 0 });
    expect(calls).toHaveLength(0);
  });
  it.each([
    g => { g.occurrences.pop(); },
    g => { g.occurrences[0].created_at = "2026-10-28T18:11:35+00:00"; },
    g => { g.occurrences[0].status = "completed"; },
    g => { g.occurrences[0].note = "Changed"; },
    g => { g.occurrence_status_events[0].effective_at = "2026-10-25T14:00:00Z"; },
    g => { g.behaviors[0].user_id = USERS[1]; },
    g => { g.behavior_schedule_slots[0].start_time = "10:00:00"; },
    g => { g.behavior_definition_events[0].next_title = "Changed"; },
    g => { g.behavior_configuration_events[0].next_configuration.email_reminder_enabled = true; },
    g => { g.occurrence_time_sessions.push({ id: USERS[0] }); },
  ])("refuses a partial graph mismatch before any write", async changeGraph => {
    const { result, writes } = await attempt({ changeGraph });
    expect(result).toMatchObject({ result: "stopped", stage: "session-and-fixture-preflight" });
    expect(writes).toHaveLength(0);
  });
  it.each([
    c => { c.id = USERS[1]; }, c => { c.user_id = USERS[1]; }, c => { c.name = "Changed"; },
    c => { c.created_at = "2026-10-28T02:17:19.262436+00:00"; },
    c => { c.updated_at = "2026-10-28T02:17:19.262436+00:00"; },
  ])("refuses any captured category identity, owner, name or timestamp mismatch", async changeCategory => {
    const { result, writes } = await attempt({ changeCategory });
    expect(result).toMatchObject({ result: "stopped", stage: "session-and-fixture-preflight" });
    expect(writes).toHaveLength(0);
  });
  it.each([
    f => { f.execution.runId = USERS[0]; }, f => { f.execution.source = "another-source"; },
    f => { f["fixture-ids"].a.walk = USERS[0]; }, f => { f["creation-receipts"] = []; },
    f => { f["resume-fixture-ids"].a.walk = USERS[1]; },
    f => { f["resume-started"].D = "2026-10-27"; },
    f => { f["creation-receipts"][0].created_at = "2026-10-28T01:00:00Z"; },
  ])("refuses changed or incomplete retained receipts before any request", async changeFiles => {
    const { result, calls } = await attempt({ changeFiles });
    expect(result).toMatchObject({ result: "stopped", stage: "input", requests: 0 }); expect(calls).toHaveLength(0);
  });
  it.each([{ bCategory: true }, { behavior: true }])("refuses any other fixture collision", async options => {
    const { result, writes } = await attempt(options);
    expect(result.result).toBe("stopped"); expect(writes).toHaveLength(0);
  });
  it.each([
    i => { delete i.allowHostedProject; }, i => { i.sessions[0].userId = USERS[1]; },
    i => { i.mode = "seed"; }, i => { i.publishableKey = "service-role"; },
  ])("refuses wrong scope or credentials before any request", async changeInput => {
    const { result, calls } = await attempt({ changeInput });
    expect(result).toMatchObject({ result: "stopped", stage: "input", requests: 0 }); expect(calls).toHaveLength(0);
  });

  it("accepts the explicit current date and 30 generated rows without changing the original status targets", async () => {
    const r = await attempt({ now: "2026-10-29T14:00:00Z", changeInput: i => { i.executionDate = "2026-10-29"; } });
    expect(r.writes).toHaveLength(1);
    expect(r.writes[0].payload.target_occurrence_id).toBe("8b4d5d5e-d13b-4ab3-bbe4-66b86f337e7d");
    expect(r.resumeReceipt).toMatchObject({ initialD: "2026-10-27", D: "2026-10-29", actualNewYorkDate: "2026-10-29" });
    expect(r.bytesUnchanged).toBe(true);
  });
  it.each([
    i => { delete i.executionDate; }, i => { i.executionDate = "2026-10-29"; }, i => { i.executionDate = "2026-10-30"; },
  ])("requires an explicit matching date before any request", async changeInput => {
    expect((await attempt({ changeInput })).result).toMatchObject({ result: "stopped", stage: "input", requests: 0 });
  });
  it("refuses after the extended deadline before any request", async () => {
    expect((await attempt({ now: "2026-11-04T02:17:18.883Z", changeInput: i => { i.executionDate = "2026-11-03"; } })).result)
      .toMatchObject({ result: "stopped", stage: "input", requests: 0 });
  });
  it.each([
    g => { g.occurrences.at(-1).user_id = USERS[1]; },
    g => { g.occurrences.at(-1).behavior_id = USERS[0]; },
    g => { g.occurrences.at(-1).status = "completed"; },
    g => { g.occurrences.at(-1).note = "changed"; },
    g => { g.occurrences.at(-1).updated_at = "2026-10-29T13:00:00Z"; },
    g => { g.occurrences.at(-1).scheduled_for = "2026-11-27T15:00:00Z"; },
    g => { g.occurrences.at(-1).schedule_start_time = "10:00:00"; },
    g => { g.occurrences.at(-1).created_at = "2026-10-28T01:00:00Z"; },
    g => { g.occurrences.push({ ...g.occurrences.at(-1), id: USERS[0] }); },
  ])("refuses unsafe generated descendants before writes", async mutate => {
    const r = await attempt({ now: "2026-10-29T14:00:00Z", changeInput: i => { i.executionDate = "2026-10-29"; }, changeGraph: g => { mutate(g); } });
    expect(r.result).toMatchObject({ result: "stopped", stage: "session-and-fixture-preflight" }); expect(r.writes).toHaveLength(0);
  });
  it("refreshes only unchanged captured rows plus attributed generated Occurrences; retains no text", () => {
    const graph = partialGraph(bundle);
    const previous = bundle.graphReceipt(graph, "2026-10-28T18:12:00Z");
    addGeneratedOccurrences(graph, bundle);
    const next = bundle.refreshGraphReceipt(previous, graph, new Date("2026-10-29T14:00:00Z"));
    expect(next.appGenerated).toHaveLength(30);
    expect(next.appGenerated.every(r => r.provenance === "app-generated")).toBe(true);
    expect(JSON.stringify(next)).not.toContain("Review sample note");
    for (const mutate of [g => { g.occurrences.shift(); }, g => { g.occurrences[0].note = "changed"; },
      g => { g.occurrences[0].status = "completed"; }, g => { g.behaviors[0].title = "changed"; },
      g => { g.behaviors.push({ ...g.behaviors[0], id: USERS[1] }); }]) {
      const copy = structuredClone(graph); mutate(copy);
      expect(() => bundle.refreshGraphReceipt(previous, copy, new Date("2026-10-29T14:00:00Z"))).toThrow();
    }
  });

  it.each([
    g => { g.occurrences = g.occurrences.filter(o => o.id !== bundle.KNOWN_GENERATED_ROWS.at(-1).id); },
    g => { g.occurrences.find(o => o.id === bundle.KNOWN_GENERATED_ROWS.at(-1).id).id = USERS[1]; },
    g => { g.occurrences.find(o => o.id === bundle.KNOWN_GENERATED_ROWS.at(-1).id).created_at = '2026-10-28T21:00:00Z'; },
    g => { g.occurrences.find(o => o.id === bundle.KNOWN_GENERATED_ROWS.at(-1).id).local_date = '2026-11-28'; },
  ])('refuses deletion, replacement or metadata edits of already captured generated rows before writes', async changeGraph => {
    const r = await attempt({ now: '2026-10-29T14:00:00Z', changeInput: i => { i.executionDate = '2026-10-29'; }, changeGraph });
    expect(r.result).toMatchObject({ result: 'stopped', stage: 'session-and-fixture-preflight' });
    expect(r.writes).toHaveLength(0);
  });
  it('accepts the unchanged38 and a genuinely new valid descendant', async () => {
    const r = await attempt({ mode: 'preflight', now: '2026-10-29T14:00:00Z', changeInput: i => { i.executionDate = '2026-10-29'; }, changeGraph: g => {
      g.occurrences.push({ ...g.occurrences.at(-1), id: USERS[1], local_date: '2026-11-28', scheduled_for: '2026-11-28T14:00:00Z',
        created_at: '2026-10-29T13:00:00Z', updated_at: '2026-10-29T13:00:00Z' });
    } });
    expect(r.result.result).toBe('preflight-passed'); expect(r.writes).toHaveLength(0);
  });
});

const now = new Date("2026-10-28T01:00:00Z");
const note = "Review sample note";

function setup({ leakRead = false, leakWrite = false, acceptBadToken = false, timeoutAfterWrite = false, cleanupConflict = false, leakBehaviorWrite = false } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const users = [randomUUID(), randomUUID()];
  const fixtures = Object.fromEntries(["a", "b"].map((slot) => [slot,
    Object.fromEntries(["category", "walk", "reading", "stretch", "occurrence"].map((key) => [key, randomUUID()]))]));
  const args = ["--allow-hosted-project", PROJECT, "--qa-a", users[0], "--qa-b", users[1], "--fixtures", "fixture.json"];
  const env = { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "sb_publishable_test", CADENCE_INTEGRATION_JWT_SIGNING_KEY:
    JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: randomUUID() }) };
  const rows = new Map();
  for (const [index, slot] of ["a", "b"].entries()) {
    const f = fixtures[slot], user = users[index];
    rows.set(user, { id: user, timezone: "America/New_York" });
    rows.set(f.category, { id: f.category, user_id: user, name: "Review examples" });
    for (const [field, title] of [["walk", "Review walk"], ["reading", "Review reading"], ["stretch", "Review stretch"]]) {
      rows.set(f[field], { id: f[field], user_id: user, title, category_id: f.category,
        browser_reminder_enabled: false, email_reminder_enabled: false,
        active: field !== "stretch", archived_at: field === "stretch" ? now.toISOString() : null,
        description: null, updated_at: now.toISOString(), schedules: [{ id: randomUUID(),
          recurrence_rule: { frequency: "daily", interval: 1 }, sort_order: 0,
          time_entries: [{ id: randomUUID(), kind: "exact", preset: null, start_time: "09:00:00", end_time: null, sort_order: 0 }] }] });
    }
    rows.set(f.occurrence, { id: f.occurrence, user_id: user, behavior_id: f.walk, local_date: "2026-10-27", note });
  }
  const calls = [];
  const fetcher = vi.fn(async (url, init) => {
    const parsed = new URL(url);
    expect(parsed.origin).toBe(`https://${PROJECT}.supabase.co`);
    const rpc = parsed.pathname === "/rest/v1/rpc/update_behavior_with_schedule_graph";
    expect(parsed.pathname).toMatch(/^\/rest\/v1\/(profiles|categories|behaviors|occurrences|rpc\/update_behavior_with_schedule_graph)$/);
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    if (!rpc) expect(parsed.searchParams.get("limit")).toBe("2");
    const body = init.body && JSON.parse(init.body);
    const id = rpc ? body.target_behavior_id : parsed.searchParams.get("id").slice(3);
    const jwt = init.headers.Authorization.slice(7);
    const [header, payload, signature] = jwt.split(".");
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(claims.role).toBe("authenticated");
    expect(claims.exp - claims.iat).toBe(300);
    const valid = claims.exp > now.getTime() / 1000 && verify("sha256", Buffer.from(`${header}.${payload}`),
      { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
    calls.push({ id, method: init.method, patch: init.body && JSON.parse(init.body) });
    if (!valid && !acceptBadToken) {
      const response = new Response("private-token-or-note", { status: 401 });
      response.json = () => { throw new Error("error body consumed"); };
      return response;
    }
    if (parsed.pathname.endsWith("/behaviors") && init.method === "PATCH") return new Response(null, { status: 403 });
    const row = rows.get(id);
    const allowed = (row.user_id ?? row.id) === claims.sub;
    if (rpc) {
      expect(init.method).toBe("POST");
      expect(body.behavior_payload.id).toBe(id);
      expect(body.expected_updated_at).toBe(row.updated_at);
      expect(body.expected_schedule_graph).toEqual(body.schedule_graph);
      if (!allowed && !leakBehaviorWrite) return Response.json(null);
      return Response.json(row);
    }
    if (!allowed && !(init.method === "PATCH" ? leakWrite : leakRead)) return Response.json([]);
    if (init.method === "PATCH") {
      const filter = parsed.searchParams.get("note");
      if (filter && filter !== (row.note === null ? "is.null" : `eq.${row.note}`)) return Response.json([]);
      Object.assign(row, JSON.parse(init.body));
      if (row.note === "Review confirmed" && timeoutAfterWrite) throw new Error("private-transport-token");
    } else if (row.note === "Review confirmed" && cleanupConflict) {
      row.note = "concurrent synthetic edit";
    }
    return Response.json([parsed.pathname.endsWith("/behaviors") && parsed.searchParams.get("select").includes("schedules:")
      ? structuredClone(row) : Object.fromEntries(parsed.searchParams.get("select").split(",").map((key) => [key, row[key]]))]);
  });
  return { args, env, fixtures, users, rows, calls, fetcher };
}

it("requires actual Node24 in the test worker", () => expect(process.versions.node.split(".")[0]).toBe("24"));

it.each(["missing-opt-in", "wrong-project", "missing-a", "missing-b", "same-users", "invalid-uuid", "extra-option", "service-key", "duplicate-id", "extra-fixture"])("refuses %s before networking", async (fault) => {
  const t = setup();
  if (fault === "missing-opt-in") t.args.splice(0, 2);
  if (fault === "wrong-project") t.args[1] = "another-project";
  if (fault === "missing-a") t.args.splice(2, 2);
  if (fault === "missing-b") t.args.splice(4, 2);
  if (fault === "same-users") t.args[5] = t.args[3];
  if (fault === "invalid-uuid") t.args[3] = "not-a-user";
  if (fault === "extra-option") t.args.push("--url", "https://attacker.example");
  if (fault === "service-key") t.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_secret_forbidden";
  if (fault === "duplicate-id") t.fixtures.b.walk = t.fixtures.a.walk;
  if (fault === "extra-fixture") t.fixtures.a.customer = randomUUID();
  if (["missing-a", "missing-b", "invalid-uuid"].includes(fault)) {
    expect(() => readConfig(t.args, t.env, t.fixtures)).toThrow(/^qa-identities-required$/);
  }
  await expect(runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now)).rejects.toThrow();
  expect(t.fetcher).not.toHaveBeenCalled();
});

it("proves positive writes, cross-account denial and signature/expiry rejection, then restores only A's note", async () => {
  const t = setup();
  const before = structuredClone([...t.rows]);
  const result = await runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now);
  expect(result.result).toBe("passed");
  expect(result.requests).toBeLessThan(60);
  expect([...t.rows]).toEqual(before);
  expect(t.calls.filter((c) => c.patch?.note === "Review confirmed")).toEqual([
    { id: t.fixtures.a.occurrence, method: "PATCH", patch: { note: "Review confirmed" } },
  ]);
  expect(new Set(t.calls.map((c) => c.id))).toEqual(new Set([...t.users, ...Object.values(t.fixtures.a), ...Object.values(t.fixtures.b)]));
});

it.each(["reminders", "title", "ownership", "old-date", "private-note"])("refuses unsafe fixture %s before writes", async (fault) => {
  const t = setup({ leakRead: fault === "ownership" });
  const walk = t.rows.get(t.fixtures.b.walk), occurrence = t.rows.get(t.fixtures.a.occurrence);
  if (fault === "reminders") walk.browser_reminder_enabled = true;
  if (fault === "title") walk.title = "unapproved fixture";
  if (fault === "ownership") walk.user_id = t.users[0];
  if (fault === "old-date") occurrence.local_date = "2020-01-01";
  if (fault === "private-note") occurrence.note = "private customer note";
  await expect(runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now)).rejects.toThrow(
    fault === "old-date" || fault === "private-note" ? /^fixture-occurrence$/ : /^fixture-behavior$/);
  expect(t.calls.every((c) => c.method === "GET")).toBe(true);
});

it.each(["leakRead", "leakWrite", "leakBehaviorWrite", "acceptBadToken"])("detects broken isolation %s without returning Passed", async (fault) => {
  const t = setup({ [fault]: true });
  await expect(runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now)).rejects.toThrow();
  expect(t.rows.get(t.fixtures.a.occurrence).note).toBe(note);
});

it("does not retry an ambiguous note write and restores only after reading its outcome", async () => {
  const t = setup({ timeoutAfterWrite: true });
  await expect(runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now)).rejects.toThrow("private-transport-token");
  expect(t.calls.filter((c) => c.patch?.note === "Review confirmed")).toHaveLength(1);
  expect(t.rows.get(t.fixtures.a.occurrence).note).toBe(note);
});

it("refuses to overwrite a concurrent note change during cleanup", async () => {
  const t = setup({ cleanupConflict: true });
  await expect(runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now)).rejects.toThrow("cleanup-conflict");
  expect(t.rows.get(t.fixtures.a.occurrence).note).toBe("concurrent synthetic edit");
});

it("restores an initially null note with an exact null compare-and-swap", async () => {
  const t = setup();
  t.rows.get(t.fixtures.a.occurrence).note = null;
  await runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now);
  expect(t.rows.get(t.fixtures.a.occurrence).note).toBeNull();
});

it.each(["too-large", "multiple-rows", "invalid-json"])("rejects %s responses before writing", async (fault) => {
  const t = setup();
  const fetcher = vi.fn(async () => new Response(fault === "too-large" ? "x".repeat(16_385)
    : fault === "multiple-rows" ? '[{},{}]' : 'private-malformed-response'));
  await expect(runHostedIsolation(t.args, t.env, t.fixtures, fetcher, now)).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0][1].method).toBe("GET");
});

it("uses only the fixed diagnostic in CLI failure output", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await main(["--fixtures", "/missing/private-key-or-note"], {})).toBe(1);
    expect(JSON.stringify(error.mock.calls)).not.toContain("private-key-or-note");
    expect(error.mock.calls[0][0]).toMatch(/^Hosted isolation did not pass;/);
    expect(log).not.toHaveBeenCalled();
  } finally { vi.restoreAllMocks(); }
});

it("validates the explicit manifest without requiring network access", () => {
  const t = setup();
  expect(readConfig(t.args, t.env, t.fixtures).users).toEqual(t.users);
  expect(() => readConfig(t.args, {}, t.fixtures)).toThrow("publishable-key-required");
});

it("uses the same supported Behavior RPC for own success and cross-account denial", async () => {
  const t = setup();
  await runHostedIsolation(t.args, t.env, t.fixtures, t.fetcher, now);
  const writes = t.calls.filter((call) => call.patch?.target_behavior_id);
  expect(writes).toHaveLength(6);
  expect(writes.every((call) => call.method === "POST")).toBe(true);
  expect(new Set(writes.map((call) => call.id))).toEqual(new Set([
    t.fixtures.a.walk, t.fixtures.a.reading, t.fixtures.a.stretch,
    t.fixtures.b.walk, t.fixtures.b.reading, t.fixtures.b.stretch,
  ]));
});

const OLD = [
  { id: '78be1780-9785-44e5-947a-c839fc20a991', algorithm: 'HS256', status: 'previously_used' },
  { id: CUSTODY.currentKey, algorithm: 'ES256', status: 'in_use' },
];

function world(overrides = {}) {
  const calls = { op: [], supabase: [], vercel: [], writes: [], saves: [], logs: [] };
  const docs = new Map();
  let keys = OLD.map((k) => ({ ...k }));
  let envs = [{ key: 'CADENCE_MCP_ENABLED', target: ['production'], type: 'sensitive' }];
  let mcp = 503;
  const o = { ...overrides };
  const op = async (args, input) => {
    calls.op.push({ args, input });
    if (args[0] === 'vault') return { status: 0, stdout: JSON.stringify(o.vaults ?? [{ id: CUSTODY.vault, name: 'Cadence' }, { id: 'other', name: 'Private' }]) };
    if (args[0] === 'item' && args[1] === 'list') return { status: 0, stdout: o.itemsRaw ?? JSON.stringify(o.items ?? []) };
    if (args[0] === 'document' && args[1] === 'create') {
      if (o.createFails) return { status: 1, stdout: '' };
      docs.set('doc-1', o.tamperStored ? JSON.stringify({ ...JSON.parse(input), d: 'tampered' }) : input);
      return { status: 0, stdout: JSON.stringify({ uuid: 'doc-1', vaultUuid: CUSTODY.vault }) };
    }
    if (args[0] === 'item' && args[1] === 'get') return { status: 0, stdout: JSON.stringify({ id: args[2], title: CUSTODY.title, category: 'DOCUMENT', vault: { id: o.wrongItemVault ? 'other' : CUSTODY.vault } }) };
    if (args[0] === 'document' && args[1] === 'get') return { status: 0, stdout: docs.get(args[2]) ?? '' };
    return { status: 1, stdout: '' };
  };
  const supabase = async (path, init = {}) => {
    calls.supabase.push({ path, method: init.method ?? 'GET', body: init.body });
    if (init.method === 'POST') {
      if (o.postThrows) throw new Error(`request failed: ${init.body}`, { cause: init.body });
      const { private_jwk: p, status, algorithm } = JSON.parse(init.body);
      const pub = { ...p };
      delete pub.d;
      keys.push({ id: o.importKid ?? p.kid, algorithm, status, public_jwk: o.importKid ? { ...pub, kid: o.importKid } : pub });
      if (o.flipOld) keys[0].status = 'revoked';
      if (o.flipAlg) keys[1].algorithm = 'RS256';
      return { status: 201, body: {} };
    }
    return { status: 200, body: { keys: o.keysBefore && keys.length === 2 ? o.keysBefore : keys } };
  };
  const vercel = async (args, input) => {
    calls.vercel.push({ args, input });
    if (args[0] === 'api') {
      const reads = calls.vercel.filter((c) => c.args[0] === 'api').length;
      if (o.envPreflightRaw !== undefined && reads === 1) return { status: 0, stdout: o.envPreflightRaw };
      if (o.envReadbackStatus !== undefined && reads === 2) return { status: o.envReadbackStatus, stdout: JSON.stringify({ envs }) };
      return { status: 0, stdout: JSON.stringify({ envs: o.signerPresent ? [...envs, { key: CUSTODY.signerVariable, target: ['production'] }] : envs }) };
    }
    return { status: 1, stdout: '' };
  };
  const vercelWrite = async (path, body, expected) => {
    calls.writes.push({ path, body, expected });
    const posted = JSON.parse(body);
    if (o.envPostOutcome !== 'rejected') envs = [...envs, { id: 'env-new', key: posted.key, target: o.wrongTarget ? ['production', 'preview'] : posted.target, type: posted.type }];
    if (o.enableMcpAfterAdd) mcp = 200;
    return o.envPostOutcome && o.envPostOutcome !== 'created' ? { outcome: o.envPostOutcome } : { outcome: 'created', id: o.createdId ?? 'env-new' };
  };
  const deps = {
    op, supabase, vercel, vercelWrite,
    vercelWriteReady: async () => !o.credentialNotReady,
    mcpStatus: async () => (o.mcpEnabled ? 200 : mcp),
    save: (r) => calls.saves.push(JSON.stringify(r)),
    receiptExists: () => Boolean(o.receiptExists),
    log: (l) => calls.logs.push(l),
  };
  return { calls, deps, keys: () => keys, envs: () => envs };
}

const privateOf = (w) => JSON.parse(w.calls.op.find((c) => c.args[1] === 'create').input);
const posts = (w) => w.calls.writes;
const generated = (w) => w.calls.saves.some((s) => s.includes('"generated"'));

describe('Ticket 232 signing-key custody', () => {
  it('stores, imports as standby and sets the Production secret with the private key only in stdin and the request body', async () => {
    const w = world();
    const result = await runKeyCustody(w.deps);
    expect(result.result).toBe('complete');
    const jwk = privateOf(w);
    expect(jwk).toMatchObject({ kty: 'EC', crv: 'P-256', alg: 'ES256', use: 'sig', kid: result.kid });
    expect(typeof jwk.d).toBe('string');
    expect(w.calls.op.find((c) => c.args[1] === 'create').args).toEqual(['document', 'create', '/dev/stdin', '--vault', CUSTODY.vault, '--title', CUSTODY.title, '--file-name', 'integration-jwk.json', '--format=json']);
    const post = w.calls.supabase.find((c) => c.method === 'POST');
    expect(JSON.parse(post.body)).toMatchObject({ algorithm: 'ES256', status: 'standby', private_jwk: { kid: result.kid, d: jwk.d } });
    expect(w.calls.op.flatMap((c) => c.args)).not.toContain('-');
    expect(posts(w)).toHaveLength(1);
    const add = posts(w)[0];
    expect(add.path).toBe(`/v10/projects/${CUSTODY.web}/env`);
    expect(add.expected).toEqual({ key: CUSTODY.signerVariable });
    expect(w.calls.vercel.map((c) => c.args)).toEqual([['api', `/v10/projects/${CUSTODY.web}/env?teamId=${CUSTODY.team}`], ['api', `/v10/projects/${CUSTODY.web}/env?teamId=${CUSTODY.team}`]]);
    expect(CUSTODY.team).toBe('team_BxWfRYU1gqrl6Ba6t7Vm3wp1');
    const envBody = JSON.parse(add.body);
    expect(envBody).toMatchObject({ key: CUSTODY.signerVariable, type: 'sensitive', target: ['production'] });
    expect(JSON.parse(envBody.value)).toEqual(jwk);
    expect(w.calls.vercel.some((c) => c.args[0] === 'env')).toBe(false);
    const everywhereButStdin = JSON.stringify([w.calls.op.map((c) => c.args), w.calls.vercel, w.calls.saves, w.calls.logs, w.calls.supabase.filter((c) => c.method !== 'POST'), result]);
    expect(everywhereButStdin).not.toContain(jwk.d);
    expect(w.calls.op.filter((c) => c.input !== undefined && c.input.includes(jwk.d)).map((c) => c.args[1])).toEqual(['create']);
    const keys = w.keys();
    expect(keys.find((k) => k.id === result.kid)).toMatchObject({ status: 'standby' });
    for (const old of OLD) expect(keys.find((k) => k.id === old.id).status).toBe(old.status);
    expect(result.publicFingerprint).toBe(publicFingerprint(jwk));
    const last = JSON.parse(w.calls.saves.at(-1));
    expect(last.steps.at(-1)).toMatchObject({ name: 'signer-variable-set', envId: 'env-new' });
    expect(JSON.stringify(last)).not.toContain('returned-value');
    expect(last.steps.map((s) => s.name)).toEqual(['vault-bound', 'preflight', 'generated', 'custody-created', 'custody-verified', 'standby-imported', 'signer-variable-set']);
    expect(w.calls.supabase.some((c) => c.method === 'PATCH')).toBe(false);
  });

  const refusals = [
    ['an existing receipt', { receiptExists: true }, 'receipt-exists-reconcile-first'],
    ['MCP not disabled', { mcpEnabled: true }, 'mcp-not-disabled'],
    ['a different Cadence vault ID', { vaults: [{ id: 'wrong', name: 'Cadence' }] }, 'vault-mismatch'],
    ['two Cadence vaults', { vaults: [{ id: CUSTODY.vault, name: 'Cadence' }, { id: 'x', name: 'Cadence' }] }, 'vault-mismatch'],
    ['an existing custody title', { items: [{ title: CUSTODY.title }] }, 'custody-title-exists-reconcile'],
    ['signing-key drift', { keysBefore: [...OLD, { id: 'z', algorithm: 'ES256', status: 'standby' }] }, 'signing-keys-drift'],
    ['an existing standby key', { keysBefore: [{ ...OLD[0], status: 'standby' }, OLD[1]] }, 'signing-keys-drift'],
    ['an existing signer variable', { signerPresent: true }, 'signer-variable-exists'],
    ['an expiring Vercel credential', { credentialNotReady: true }, 'vercel-credential-not-ready'],
    ['unparseable custody item list', { itemsRaw: 'not json' }, 'op-item-list-unreadable'],
    ['a custody item without a title', { itemsRaw: '[{}]' }, 'op-item-list-unreadable'],
    ['a custody item with a null title', { itemsRaw: '[{"title":null}]' }, 'op-item-list-unreadable'],
    ['a custody item with a numeric title', { itemsRaw: '[{"title":5}]' }, 'op-item-list-unreadable'],
    ['a vault row without a name', { vaults: [{ id: CUSTODY.vault }] }, 'op-vault-list-unreadable'],
    ['an env row without a key', { envPreflightRaw: '{"envs":[{}]}' }, 'vercel-env-preflight-unreadable'],
    ['an env row with an empty key', { envPreflightRaw: '{"envs":[{"key":""}]}' }, 'vercel-env-preflight-unreadable'],
    ['an env row with a null key', { envPreflightRaw: '{"envs":[{"key":null}]}' }, 'vercel-env-preflight-unreadable'],
    ['a signing-key row without an algorithm', { keysBefore: [{ id: OLD[0].id, status: OLD[0].status }, OLD[1]] }, 'keys-preflight-unreadable'],
    ['an empty Vercel env response', { envPreflightRaw: '{}' }, 'vercel-env-preflight-unreadable'],
    ['a replaced historical key ID', { keysBefore: [{ ...OLD[0], id: '00000000-0000-4000-8000-000000000000' }, OLD[1]] }, 'signing-keys-drift'],
    ['a changed current-key algorithm', { keysBefore: [OLD[0], { ...OLD[1], algorithm: 'RS256' }] }, 'signing-keys-drift'],
  ];
  for (const [label, overrides, reason] of refusals) {
    it(`refuses before generating a key on ${label}`, async () => {
      const w = world(overrides);
      expect(await runKeyCustody(w.deps)).toEqual({ result: 'stopped', reason });
      expect(generated(w)).toBe(false);
      expect(w.calls.op.some((c) => c.args[1] === 'create')).toBe(false);
      expect(w.calls.supabase.some((c) => c.method === 'POST')).toBe(false);
    });
  }

  it('stops without importing when custody creation is ambiguous, metadata is wrong, or the stored key differs', async () => {
    for (const [overrides, reason] of [[{ createFails: true }, 'custody-create-ambiguous-reconcile-metadata'], [{ wrongItemVault: true }, 'custody-metadata-mismatch'], [{ tamperStored: true }, 'custody-mismatch']]) {
      const w = world(overrides);
      expect(await runKeyCustody(w.deps)).toEqual({ result: 'stopped', reason });
      expect(w.calls.op.filter((c) => c.args[1] === 'create')).toHaveLength(1);
      expect(w.calls.supabase.some((c) => c.method === 'POST')).toBe(false);
      expect(posts(w)).toHaveLength(0);
    }
  });

  it('stops before setting the secret when the imported kid differs or an old key changed', async () => {
    for (const [overrides, reason] of [[{ importKid: 'supabase-assigned' }, 'standby-readback-mismatch'], [{ flipOld: true }, 'old-key-changed'], [{ flipAlg: true }, 'old-key-changed']]) {
      const w = world(overrides);
      expect(await runKeyCustody(w.deps)).toEqual({ result: 'stopped', reason });
      expect(posts(w)).toHaveLength(0);
    }
  });

  it('stops when the secret is not Production-only, cannot be read back, or MCP became enabled', async () => {
    for (const [overrides, reason] of [[{ wrongTarget: true }, 'signer-variable-readback-mismatch'], [{ envReadbackStatus: 1 }, 'vercel-env-readback-unreadable'], [{ enableMcpAfterAdd: true }, 'mcp-not-disabled-after'], [{ createdId: 'env-other' }, 'signer-variable-readback-mismatch']]) {
      const w = world(overrides);
      expect(await runKeyCustody(w.deps)).toEqual({ result: 'stopped', reason });
    }
  });

  it('turns an adapter error carrying the private key into a fixed reason and records the partial write stage', async () => {
    const w = world({ postThrows: true });
    const result = await runKeyCustody(w.deps);
    expect(result).toEqual({ result: 'stopped', reason: 'standby-import-error' });
    const d = privateOf(w).d;
    expect(JSON.stringify([result, w.calls.saves, w.calls.logs])).not.toContain(d);
    const last = JSON.parse(w.calls.saves.at(-1)).steps.at(-1);
    expect(last).toMatchObject({ name: 'stopped', reason: 'standby-import-error', phase: 'standby-import', writeAttempted: true });
    expect(JSON.parse(w.calls.saves.at(-1)).steps.map((x) => x.name)).toContain('custody-verified');
    expect(w.calls.supabase.filter((c) => c.method === 'POST')).toHaveLength(1);
    expect(posts(w)).toHaveLength(0);
  });

  it('turns any thrown adapter error into a fixed phase reason without a retry', async () => {
    const w = world();
    w.deps.mcpStatus = async () => { throw new Error('boom secret'); };
    expect(await runKeyCustody(w.deps)).toEqual({ result: 'stopped', reason: 'mcp-check-error' });
    expect(JSON.stringify(w.calls.saves)).not.toContain('boom');
  });

  it('reports an unexpected internal error by phase only', async () => {
    const w = world();
    w.deps.generate = () => { throw new Error('secret-material-in-message'); };
    const result = await runKeyCustody(w.deps);
    expect(result.result).toBe('stopped');
    expect(result.reason).toMatch(/-internal-error$/);
    expect(JSON.stringify([result, w.calls.saves, w.calls.logs])).not.toContain('secret-material');
    expect(w.calls.op.some((c) => c.args[1] === 'create')).toBe(false);
  });
});

describe('Ticket 232 custody subprocess runner', () => {
  const harness = (mode) => {
    const kills = [];
    const spawn = () => {
      if (mode === 'spawn-throw') throw new Error('synthetic-detail');
      const c = new EventEmitter();
      c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdin = new EventEmitter();
      c.kill = (signal) => kills.push(signal);
      c.stdin.end = () => {
        if (mode === 'stdin-throw') throw new Error('synthetic-detail');
        queueMicrotask(() => {
          if (mode === 'timeout') return;
          if (mode === 'child-error') { c.emit('error', new Error('synthetic-detail')); return; }
          if (mode === 'stdin-error') c.stdin.emit('error', Object.assign(new Error('synthetic-EPIPE'), { code: 'EPIPE' }));
          c.stderr.emit('data', 'synthetic-stderr');
          c.stdout.emit('data', '{"ok":true}');
          c.emit('close', mode === 'exit-nonzero' ? 2 : 0);
        });
      };
      return c;
    };
    return { run: createRunner(spawn, 20), kills };
  };
  for (const mode of ['spawn-throw', 'child-error', 'stdin-error', 'stdin-throw', 'exit-nonzero', 'timeout']) {
    it(`settles ${mode} as status 1 with empty stdout`, async () => {
      const h = harness(mode);
      const result = await h.run('fake', [], 'synthetic-input');
      expect(result).toEqual({ status: 1, stdout: '' });
      if (mode !== 'spawn-throw') expect(h.kills).toEqual(['SIGTERM']);
    });
  }
  it('returns stdout only on a clean exit', async () => {
    const h = harness('success');
    expect(await h.run('fake', [], 'x')).toEqual({ status: 0, stdout: '{"ok":true}' });
    expect(h.kills).toEqual([]);
  });
});

describe('Ticket 232 Vercel write outcomes', () => {
  for (const [outcome, reason, present] of [['ambiguous', 'vercel-env-add-ambiguous-reconcile', true], ['rejected', 'vercel-env-add-rejected', false]]) {
    it(`stops on a ${outcome} write, reconciles read-only and never re-posts`, async () => {
      const w = world({ envPostOutcome: outcome });
      expect(await runKeyCustody(w.deps)).toEqual({ result: 'stopped', reason });
      expect(w.calls.writes).toHaveLength(1);
      const steps = JSON.parse(w.calls.saves.at(-1)).steps;
      expect(steps.find((x) => x.name === 'vercel-env-reconcile')).toMatchObject({ outcome, signerPresent: present });
      expect(steps.at(-1)).toMatchObject({ name: 'stopped', reason, writeAttempted: true });
      expect(w.calls.vercel.at(-1).args).toEqual(['api', `/v10/projects/${CUSTODY.web}/env?teamId=${CUSTODY.team}`]);
    });
  }
});

describe('Ticket 232 one-attempt Vercel writer', () => {
  const good = { created: { id: 'env-1', key: 'K', type: 'sensitive', target: ['production'], value: 'returned-value-not-kept' } };
  const make = (behaviour, options = {}) => {
    const seen = [];
    const fetchImpl = (url, init) => {
      seen.push({ url, init });
      if (behaviour === 'reset') return Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }));
      if (behaviour === 'hang') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted'))));
      if (behaviour === '5xx') return Promise.resolve(new Response('{}', { status: 502 }));
      if (behaviour === '4xx') return Promise.resolve(new Response('{"error":{}}', { status: 409 }));
      if (behaviour === '3xx') return Promise.resolve(new Response('', { status: 304 }));
      return Promise.resolve(new Response(options.body ?? JSON.stringify(good), { status: 201 }));
    };
    return { write: createVercelWriter({ fetchImpl, readToken: options.readToken ?? (() => 'cli-token'), teamId: 'team_x', timeoutMs: 30 }), seen };
  };
  const cases = [
    ['reset', 'ambiguous'], ['hang', 'ambiguous'], ['5xx', 'ambiguous'], ['3xx', 'ambiguous'], ['4xx', 'rejected'], ['ok', 'created'],
  ];
  for (const [behaviour, outcome] of cases) {
    it(`makes exactly one attempt on ${behaviour} and reports ${outcome}`, async () => {
      const w = make(behaviour);
      expect(await w.write('/v10/projects/p/env', '{"k":1}', { key: 'K' })).toEqual(outcome === 'created' ? { outcome, id: 'env-1' } : { outcome });
      expect(w.seen).toHaveLength(1);
      const [{ url, init }] = w.seen;
      expect(url).toBe('https://api.vercel.com/v10/projects/p/env?teamId=team_x');
      expect(init).toMatchObject({ method: 'POST', body: '{"k":1}', redirect: 'error' });
      expect(init.headers.Authorization).toBe('Bearer cli-token');
    });
  }
  const bodies = [
    ['an empty body', ''], ['an empty object', '{}'], ['non-JSON', 'not json'],
    ['no created record with failures', JSON.stringify({ created: [], failed: [{ error: { code: 'x' } }] })],
    ['a created record plus failures', JSON.stringify({ ...good, failed: [{ error: {} }] })],
    ['a different key', JSON.stringify({ created: { ...good.created, key: 'OTHER' } })],
    ['a non-sensitive type', JSON.stringify({ created: { ...good.created, type: 'encrypted' } })],
    ['a wider target', JSON.stringify({ created: { ...good.created, target: ['production', 'preview'] } })],
    ['two created records', JSON.stringify({ created: [good.created, good.created] })],
    ['a created record without an id', JSON.stringify({ created: { key: 'K', type: 'sensitive', target: ['production'] } })],
  ];
  for (const [label, body] of bodies) {
    it(`treats a 2xx with ${label} as ambiguous`, async () => {
      const w = make('ok', { body });
      expect(await w.write('/v10/projects/p/env', '{}', { key: 'K' })).toEqual({ outcome: 'ambiguous' });
      expect(w.seen).toHaveLength(1);
    });
  }
  it('accepts a single created record in array form', async () => {
    const w = make('ok', { body: JSON.stringify({ created: [good.created], failed: [] }) });
    expect(await w.write('/v10/projects/p/env', '{}', { key: 'K' })).toEqual({ outcome: 'created', id: 'env-1' });
  });
  it('does not call the API without a usable credential', async () => {
    for (const readToken of [() => null, () => '', () => { throw new Error('no file'); }]) {
      const w = make('ok', { readToken });
      expect(await w.write('/v10/projects/p/env', '{}', { key: 'K' })).toEqual({ outcome: 'rejected' });
      expect(w.seen).toHaveLength(0);
    }
  });
});

function fixture() {
  const runId = randomUUID();
  const rows = QA_USERS.flatMap(user_id => ["categories", "behaviors"].map(table => ({
    table, id: randomUUID(), user_id, created_at: "2026-10-28T01:00:01Z", run_id: runId,
  })));
  return { version: 1, runId, project: "qjodzutjxtmtzczbloxa", users: QA_USERS,
    startedAt: "2026-10-28T01:00:00Z", capturedAt: "2026-10-28T01:00:02Z", rows,
    counts: Object.fromEntries(TABLES.map(table => [table, rows.filter(row => row.table === table).length])) };
}
it("prepares a bounded atomic archive through the supported RPC, without deletes or connection", () => {
  expect(process.versions.node.split(".")[0]).toBe("24");
  const sql = buildCleanupSql(fixture());
  expect(sql).toContain("BEGIN;"); expect(sql).toContain("COMMIT;");
  expect(sql).toContain("public.update_behavior_with_schedule_graph");
  expect(sql).toContain("FOR UPDATE"); expect(sql).toContain("statement_timeout = '8s'");
  expect(sql).not.toMatch(/\bDELETE\b|\bTRUNCATE\b|\bUPDATE public\.behaviors/i);
  expect(sql).not.toContain("MANIFEST_HEX");
});
it("keeps the original run window bounded to 48 hours", () => {
  const manifest = fixture();
  manifest.capturedAt = "2026-10-30T01:00:00Z";
  expect(() => buildCleanupSql(manifest)).not.toThrow();
  manifest.capturedAt = "2026-10-30T01:00:00.001Z";
  expect(() => buildCleanupSql(manifest)).toThrowError("cleanup-manifest-refused");
});
function partialRun() {
  const m = fixture();
  m.runId = "4db9fe6e-a966-4cca-938b-aee5a1b955b7";
  m.startedAt = "2026-10-28T02:17:18.882Z";
  m.capturedAt = "2026-10-29T13:00:00Z";
  m.emptyUsers = [QA_USERS[1]];
  m.rows = m.rows.filter(r => r.user_id === QA_USERS[0]).map(r => ({ ...r,
    id: r.table === "categories" ? "a29dd2d0-5425-4180-a29a-01a026ebb8c0" : "b2c5b6b1-457a-4e58-a14f-e4270c3d341e",
    run_id: m.runId, created_at: "2026-10-28T18:11:34Z" }));
  m.counts = Object.fromEntries(TABLES.map(t => [t, m.rows.filter(r => r.table === t).length]));
  return m;
}
it("accepts explicitly empty B only for the captured partial A run", () => {
  expect(() => buildCleanupSql(partialRun())).not.toThrow();
});
it.each([
  m => { delete m.emptyUsers; },
  m => { m.emptyUsers = [QA_USERS[0]]; },
  m => { m.emptyUsers = QA_USERS; },
  m => { m.runId = randomUUID(); m.rows.forEach(r => { r.run_id = m.runId; }); },
  m => { m.startedAt = "2026-10-28T02:17:18Z"; },
  m => { m.rows.find(r => r.table === "behaviors").id = randomUUID(); },
  m => { m.rows.find(r => r.table === "categories").id = randomUUID(); },
  m => { m.rows.push({ ...m.rows[0], table: "occurrences", id: randomUUID(), user_id: QA_USERS[1] }); m.counts.occurrences++; },
])("refuses an implicit, foreign or widened empty-account declaration", change => {
  const m = partialRun(); change(m);
  expect(() => buildCleanupSql(m)).toThrowError("cleanup-manifest-refused");
});
it.each([
  m => { m.users = [randomUUID(), QA_USERS[1]]; },
  m => { m.rows[0].user_id = randomUUID(); },
  m => { m.rows[0].id = "not-an-id"; },
  m => { m.rows[0].run_id = randomUUID(); },
  m => { m.rows[0].created_at = "2026-09-01T00:00:00Z"; },
  m => { m.rows[0].created_at = "2027-01-01T00:00:00Z"; },
  m => { m.rows[0].table = "auth.users"; },
  m => { m.rows[0].note = "must never enter a cleanup manifest"; },
  m => { m.rows.push(m.rows[0]); },
  m => { m.rows.pop(); },
  m => { m.counts.behaviors++; },
  m => { delete m.counts.occurrences; },
  m => { m.project = "another-project"; },
  m => { m.note = "unexpected content"; },
  m => { m.capturedAt = "invalid"; },
])("refuses invalid or widened manifest before producing SQL", change => {
  const manifest = fixture(); change(manifest);
  expect(() => buildCleanupSql(manifest)).toThrowError("cleanup-manifest-refused");
});

it("requires the separately retained capture digest, writes private SQL once, and redacts errors", () => {
  const root = mkdtempSync(join(tmpdir(), "cleanup-offline-"));
  const output = join(root, "cleanup.sql"), input = join(root, "manifest.json");
  const bytes = JSON.stringify(fixture()); writeFileSync(input, bytes);
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  const args = ["--allow-hosted-project", "qjodzutjxtmtzczbloxa", "--manifest", input, "--output", output];
  try {
    expect(cleanupMain(args)).toBe(1);
    expect(cleanupMain([...args, "--manifest-sha256", "0".repeat(64)])).toBe(1);
    const hash = createHash("sha256").update(bytes).digest("hex");
    expect(cleanupMain([...args, "--manifest-sha256", hash])).toBe(0);
    expect(statSync(output).mode & 0o777).toBe(0o600);
    const original = readFileSync(output, "utf8");
    expect(cleanupMain([...args, "--manifest-sha256", hash])).toBe(1);
    expect(readFileSync(output, "utf8")).toBe(original);
    expect(error.mock.calls.every(call => call[0] === "Cleanup preparation refused. No database operation ran.")).toBe(true);
    expect(log.mock.calls).toHaveLength(1);
  } finally { log.mockRestore(); error.mockRestore(); rmSync(root, { recursive: true, force: true }); }
});

it("extends only the exact original run to the explicit seven-day boundary", () => {
  const m = partialRun(); m.capturedAt = "2026-11-04T02:17:18.882Z";
  expect(() => buildCleanupSql(m)).not.toThrow();
  m.capturedAt = "2026-11-04T02:17:18.883Z";
  expect(() => buildCleanupSql(m)).toThrowError("cleanup-manifest-refused");
  const other = fixture(); other.capturedAt = "2026-11-03T00:00:00Z";
  expect(() => buildCleanupSql(other)).toThrowError("cleanup-manifest-refused");
});
