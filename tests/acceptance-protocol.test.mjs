// Ticket 249: protocol acceptance suite. Runs the whole suite against an
// in-memory fake of Cadence's MCP and OAuth surface (no network, no Chrome),
// checks registry drift, CLI guards, resume, the report, and that no token,
// session JWT or note text reaches stdout or the run folder.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { assertSafe, createRun, resumeRun } from '../scripts/acceptance/ledger.mjs';
import { GRANTS } from '../scripts/acceptance/consent-page.mjs';
import { AcceptanceError, Secret } from '../scripts/acceptance/test-account-sessions.mjs';
import {
  ALONGSIDE_CONTRACT_VERSION, READ_LIMIT, READ_TOOLS, REGISTRY_TOOLS, SAMPLE_NOTE, TRANSPORT_TOOLS, WRITE_LIMIT, WRITE_SCOPE, expectedTools, main, parseArgs, renderReport, runProtocolSuite, writeReport,
} from '../scripts/acceptance/protocol.mjs';
import registry from '../scripts/acceptance/registry.generated.json' with { type: 'json' };
import { FIXTURE_DIRECTORY, parseFixture } from '../scripts/codegen/mcp-contract.generator.mjs';

// The ledger fsyncs every record; its durability is tested in acceptance-ledger.test.mjs. Here
// each suite run writes hundreds of records, so fsync is a no-op and the records stay in order.
vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal()), fsyncSync: () => {} }));

const ISSUER = 'https://127.0.0.1:4440';
const RESOURCE = `${ISSUER}/mcp`;
const TODAY = '2026-10-30';
const opaque = () => randomBytes(32).toString('base64url');
const sha = (v) => createHash('sha256').update(v).digest('hex');
const roots = [];
afterEach(() => { while (roots.length) rmSync(roots.pop(), { recursive: true, force: true }); });

const fixtureOutput = (name) => parseFixture(readFileSync(resolve(import.meta.dirname, '..', FIXTURE_DIRECTORY, `${name}.json`), 'utf8'), registry.contractVersion).valid_outputs[0].value;

/** In-memory Cadence: grants, token families, two accounts' data, per-grant rate limits. */
function createFakeCadence({ readOnlyCanWrite = false, leakIntoNotFound = false, contractVersion = registry.contractVersion, pagedBehaviors = false, needsDecisionOverLimit = false, reportsApps, listedTools = REGISTRY_TOOLS } = {}) {
  const grants = [];
  const access = new Map();
  const refresh = new Map();
  const data = { behaviors: [], occurrences: [], idempotent: new Map() };
  const secrets = [];
  const counts = { authorize: 0 };
  const issue = (grant) => {
    const a = opaque(); const r = opaque();
    secrets.push(a, r);
    const family = { revoked: false };
    access.set(a, { grant, family }); refresh.set(r, { grant, family, rotated: false });
    return { a, r };
  };
  const live = (token) => {
    const entry = access.get(token);
    return entry && !entry.family.revoked && !entry.grant.revoked ? entry.grant : null;
  };

  const driver = {
    discover: async () => ({ server: { token_endpoint: `${ISSUER}/oauth/token` }, resource: RESOURCE }),
    registerDynamic: async ({ name }) => ({ type: 'dcr', clientId: randomUUID(), clientName: name }),
    authorize: async ({ slot, client, grant }) => {
      counts.authorize += 1;
      const row = { grantId: randomUUID(), slot, clientId: client.clientId, clientName: client.clientName, scopes: [...GRANTS[grant]], revoked: false, counters: { read: 0, write: 0 } };
      grants.push(row);
      let { a, r } = issue(row);
      return {
        slot, clientId: client.clientId,
        get scopes() { return [...row.scopes, 'offline_access']; },
        get accessToken() { return new Secret(a); },
        get refreshToken() { return new Secret(r); },
        authorization: () => `Bearer ${a}`,
        refresh: async () => {
          const previous = new Secret(r);
          const entry = refresh.get(r); entry.rotated = true;
          const next = opaque(); const nextAccess = opaque(); secrets.push(next, nextAccess);
          access.set(nextAccess, { grant: row, family: entry.family }); refresh.set(next, { grant: row, family: entry.family, rotated: false });
          a = nextAccess; r = next;
          return { rotated: true, previous };
        },
        revoke: async () => { refresh.get(r).family.revoked = true; return { revoked: true }; },
      };
    },
    grantsFor: async (slot, clientId) => grants.filter((g) => g.slot === slot && g.clientId === clientId && !g.revoked).map((g) => ({ grantId: g.grantId, scopes: g.scopes })),
    revokeGrants: async (slot, clientId) => {
      let n = 0;
      for (const g of grants) if (g.slot === slot && g.clientId === clientId && !g.revoked) { g.revoked = true; n += 1; }
      return n;
    },
  };

  const own = (list, slot, id) => list.find((x) => x.id === id && x.slot === slot) ?? null;
  const notFound = () => ({ isError: true, errorCode: 'not_found', structured: { error: { code: 'not_found' } } });
  const okResult = (structured) => ({ isError: false, errorCode: null, structured });
  const alongside = contractVersion === ALONGSIDE_CONTRACT_VERSION;
  const view = (b) => ({ id: b.id, title: b.title, state: b.state, revision: b.revision, created_at: b.created_at,
    ...(alongside ? { alongside: b.alongside ?? null } : {}) });
  const PLANNED = '2026-10-18T13:00:00Z';
  const occView = (o) => ({ id: o.id, behavior_id: o.behavior_id, status: o.status, note: o.note, local_date: o.local_date, status_history: [...o.history],
    scheduled_for: PLANNED, effective_start_at: o.moved ?? PLANNED, move: o.moved ? { planned_start_at: PLANNED, start_at: o.moved, end_at: o.moved } : null,
    revision: `r${o.rev ?? 0}` });
  const execute = (grant, name, args) => {
    const slot = grant.slot;
    switch (name) {
      case 'get_account_context': return okResult({ account_ref: sha(`${slot}${grant.clientId}`).slice(0, 24), today_local_date: TODAY, granted_scopes: grant.scopes, contract_version: contractVersion });
      case 'list_behaviors': {
        const rows = data.behaviors.filter((b) => b.slot === slot).map(view);
        if (!pagedBehaviors) return okResult({ behaviors: rows, next_cursor: null });
        // The created Behavior is only on the last page, as on a test account with more than one page.
        return args.cursor ? okResult({ behaviors: rows, next_cursor: null }) : okResult({ behaviors: [], next_cursor: 'page-2' });
      }
      case 'get_behavior': { const b = own(data.behaviors, slot, args.behavior_id); return b ? okResult({ behavior: view(b) }) : notFound(); }
      case 'list_categories': return okResult({ categories: [], next_cursor: null });
      case 'get_timeline':
        if (needsDecisionOverLimit && args.include_needs_decision !== false) return { isError: true, errorCode: 'limit_exceeded', structured: { error: { code: 'limit_exceeded' } } };
        return okResult({ days: [{ local_date: TODAY, occurrences: data.occurrences.filter((o) => o.slot === slot).map(occView) }] });
      case 'list_occurrences': return okResult({ occurrences: data.occurrences.filter((o) => o.slot === slot && (!args.behavior_ids || args.behavior_ids.includes(o.behavior_id))).map(occView) });
      case 'get_occurrence': { const o = own(data.occurrences, slot, args.occurrence_id); return o ? okResult({ occurrence: occView(o) }) : notFound(); }
      case 'list_day_notes': return okResult({ timezone: 'America/New_York', day_notes: [] });
      case 'list_periods': return okResult({ timezone: 'America/New_York', today_local_date: TODAY, periods: [], next_cursor: null });
      case 'get_adherence_summary': return okResult({ overall: {}, behaviors: [] });
      case 'search': return okResult({ results: data.behaviors.filter((b) => b.slot === slot && b.title.startsWith(args.query)).map((b) => ({ id: `behavior:${b.id}`, title: b.title, url: 'https://x' })) });
      case 'fetch': { const b = own(data.behaviors, slot, args.id.split(':')[1]); return b ? okResult({ id: args.id }) : notFound(); }
      case 'create_behavior': {
        const k = `${slot}:${args.idempotency_key}`;
        if (args.idempotency_key && data.idempotent.has(k)) return okResult(structuredClone(data.idempotent.get(k)));
        const b = { id: randomUUID(), slot, title: args.title, state: 'active', revision: 1, created_at: new Date().toISOString() };
        data.behaviors.push(b);
        data.occurrences.push({ id: randomUUID(), slot, behavior_id: b.id, status: 'unresolved', note: null, local_date: TODAY, history: [] });
        const out = { behavior: view(b) };
        if (args.idempotency_key) data.idempotent.set(k, structuredClone(out));
        return okResult(out);
      }
      case 'update_behavior': {
        const b = own(data.behaviors, slot, args.behavior_id); if (!b) return notFound();
        if (args.title !== undefined) b.title = args.title;
        if (alongside && args.alongside !== undefined) b.alongside = args.alongside;
        b.revision += 1; return okResult({ behavior: view(b), changed: true });
      }
      case 'archive_behavior': { const b = own(data.behaviors, slot, args.behavior_id); if (!b) return notFound(); b.state = 'archived'; return okResult({ behavior: view(b), changed: true }); }
      case 'restore_behavior': { const b = own(data.behaviors, slot, args.behavior_id); if (!b) return notFound(); b.state = 'active'; return okResult({ behavior: view(b), changed: true }); }
      case 'end_behavior': case 'pause_behavior': case 'resume_behavior': { const b = own(data.behaviors, slot, args.behavior_id); if (!b) return notFound(); return okResult({ behavior: view(b), changed: true }); }
      case 'set_occurrence_status': {
        const o = own(data.occurrences, slot, args.occurrence_id); if (!o) return notFound();
        const previous = o.status; o.status = args.status; o.history.push({ status: args.status });
        return okResult({ occurrence: occView(o), previous_status: previous, changed: previous !== args.status });
      }
      case 'move_occurrence_for_day': case 'revert_occurrence_move': {
        const o = own(data.occurrences, slot, args.occurrence_id); if (!o) return notFound();
        const refuse = (reason, alternatives = []) => okResult({ outcome: 'refused', occurrence: occView(o), move: null, refusal: { reason, message: reason, alternatives } });
        if (args.expected_revision !== `r${o.rev ?? 0}`) return refuse('revision_changed');
        if (name === 'move_occurrence_for_day' && args.start_time === '23:55') return refuse('slot_taken', [{ start_at: '2026-10-19T03:00:00Z', start_time: '23:00' }]);
        if (name === 'revert_occurrence_move' && !o.moved) return refuse('nothing_to_undo');
        o.moved = name === 'move_occurrence_for_day' ? '2026-10-19T03:00:00Z' : null; o.rev = (o.rev ?? 0) + 1;
        return okResult({ outcome: o.moved ? 'moved' : 'undone', occurrence: occView(o), move: { id: randomUUID() }, refusal: null });
      }
      case 'update_occurrence_note': { const o = own(data.occurrences, slot, args.occurrence_id); if (!o) return notFound(); o.note = args.note; return okResult({ occurrence: occView(o), changed: true }); }
      // A read tool without its own case answers with its fixture's first valid output.
      default: return READ_TOOLS.includes(name) ? okResult(fixtureOutput(name)) : { isError: true, errorCode: 'unknown_tool', structured: null };
    }
  };
  const handle = (authorization, name, args) => {
    if (!authorization) return { status: 401, wwwAuthenticate: `Bearer resource_metadata="${ISSUER}/.well-known/oauth-protected-resource/mcp"` };
    const grant = live(authorization.replace(/^Bearer /, ''));
    if (!grant) return { status: 401, wwwAuthenticate: 'Bearer error="invalid_token"' };
    const kind = WRITE_SCOPE[name] ? 'write' : 'read';
    grant.counters[kind] += 1;
    if (grant.counters[kind] > (kind === 'read' ? READ_LIMIT : WRITE_LIMIT)) return { status: 429, isError: true, errorCode: 'rate_limited', retryAfter: 42 };
    if (WRITE_SCOPE[name] && !grant.scopes.includes(WRITE_SCOPE[name]) && !readOnlyCanWrite) {
      return { status: 403, isError: true, errorCode: 'insufficient_scope', stepUpMeta: true, wwwAuthenticate: `Bearer error="insufficient_scope", scope="${WRITE_SCOPE[name]}"` };
    }
    const result = execute(grant, name, args);
    if (leakIntoNotFound && result.errorCode === 'not_found') return { status: 200, isError: false, errorCode: null, structured: result.structured };
    return { status: 200, ...result };
  };
  const protocol = {
    metadata: async () => ({
      resourceStatus: 200, resource: { resource: RESOURCE, authorization_servers: [ISSUER], scopes_supported: [...GRANTS.full] },
      serverStatus: 200, server: { issuer: ISSUER, code_challenge_methods_supported: ['S256'], authorization_response_iss_parameter_supported: true,
        authorization_endpoint: `${ISSUER}/oauth/authorize`, token_endpoint: `${ISSUER}/oauth/token`, registration_endpoint: `${ISSUER}/oauth/register`, revocation_endpoint: `${ISSUER}/oauth/revoke` },
    }),
    raw: async (authorization, name, args = {}) => {
      const r = handle(authorization, name, args);
      return { status: r.status, isError: Boolean(r.isError), errorCode: r.errorCode ?? null, wwwAuthenticate: r.wwwAuthenticate ?? '', retryAfter: r.retryAfter ?? NaN, stepUpMeta: Boolean(r.stepUpMeta) };
    },
    connect: async (tokens) => ({
      listTools: async () => [...listedTools],
      ...(reportsApps === undefined ? {} : { reportsApps: () => reportsApps }),
      call: async (name, args = {}) => {
        const r = handle(tokens.authorization(), name, args);
        return { ok: r.status === 200 && !r.isError, structured: r.structured ?? null, errorCode: r.errorCode ?? (r.status === 200 ? null : `sdk-${r.status}`) };
      },
      close: async () => {},
    }),
    postToken: async (_endpoint, params) => {
      if (params.resource !== RESOURCE) return { status: 400, error: 'invalid_grant' };
      const entry = refresh.get(params.refresh_token);
      if (!entry || entry.rotated || entry.family.revoked) { if (entry?.rotated) entry.family.revoked = true; return { status: 400, error: 'invalid_grant' }; }
      return { status: 200, error: null };
    },
  };
  const sessionJwt = `eyJhbGciOiJFUzI1NiJ9.${Buffer.from('{"sub":"fake"}').toString('base64url')}.${opaque()}`;
  const sessions = { current: async () => ({ accessToken: sessionJwt }) };
  const rest = async (slot, method, path, body) => {
    if (path === '/rest/v1/rpc/oauth_list_grants') {
      return { status: 200, json: grants.filter((g) => g.slot === slot && !g.revoked).map((g) => ({ grant_id: g.grantId, client_id: g.clientId, client_name: g.clientName, scopes: g.scopes, created_at: new Date().toISOString() })) };
    }
    if (path === '/rest/v1/rpc/oauth_revoke_grant') { const g = grants.find((x) => x.grantId === body.p_grant_id); if (g) g.revoked = true; return { status: 200, json: true }; }
    return { status: 404, json: null };
  };
  return { driver, protocol, sessions, rest, grants, data, secrets: () => [...secrets, sessionJwt, SAMPLE_NOTE], counts };
}

const tempRoot = () => { const dir = mkdtempSync(join(tmpdir(), 'accept-249-')); roots.push(dir); return dir; };
async function runFake({ target = 'local', fake = createFakeCadence(), root = tempRoot(), runId = 'fake-run', resume = false } = {}) {
  const run = resume ? resumeRun({ runId, root }) : createRun({ target, accounts: ['A', 'B'], scenarios: ['protocol'], steps: ['preflight'], runId, root, gitSha: null });
  const lines = [];
  try {
    const result = await runProtocolSuite({ run, target, issuer: ISSUER, ...fake, runTag: 'abcd1234', emit: (row) => lines.push(JSON.stringify(row)) });
    const report = writeReport(run, { target, ...result });
    return { ...result, report, lines, dir: run.dir, fake, root };
  } finally { run.close(); }
}
// Several tests only read a run against the default, correct fake. They share one run,
// kept until the file ends.
let sharedRun;
const defaultRun = () => (sharedRun ??= runFake({ root: mkdtempSync(join(tmpdir(), 'accept-249-shared-')) }));
afterAll(async () => { if (sharedRun) rmSync((await sharedRun).root, { recursive: true, force: true }); });
const failed = (checks) => checks.filter((c) => !c.ok && !c.skipped).map((c) => `${c.scenario}/${c.check}`);

describe('Ticket 249 protocol acceptance suite', () => {
  it('protocol.mjs splits the manifest by access into read tools and write scopes', () => {
    // This checks only protocol.mjs's split of scripts/acceptance/registry.generated.json, not parity with
    // the registry: npm run codegen:check keeps the manifest equal to it.
    expect([...READ_TOOLS, ...Object.keys(WRITE_SCOPE)].sort()).toEqual([...REGISTRY_TOOLS].sort());
    for (const name of READ_TOOLS) expect(WRITE_SCOPE[name]).toBeUndefined();
  });

  it('passes every check against a correct server and leaves no grant active', async () => {
    const { ok, checks, report, fake } = await defaultRun();
    expect(failed(checks)).toEqual([]);
    expect(ok).toBe(true);
    expect(fake.grants).toHaveLength(6);
    expect(fake.grants.every((g) => g.revoked)).toBe(true);
    expect(fake.data.behaviors.filter((b) => b.slot === 'A')).toHaveLength(1);
    expect(fake.data.behaviors.every((b) => b.state === 'archived')).toBe(true);
    expect(fake.data.behaviors.filter((b) => b.slot === 'B')).toHaveLength(0);
    for (const tool of REGISTRY_TOOLS) expect(checks.some((c) => c.check.startsWith(tool))).toBe(true);
    expect(report).toMatch(/\| ratelimit-a \| read-limit \| pass \| first-429=121 \|/);
    expect(report).toMatch(/PASS/);
  });

  it('checks the alongside setting when the server reports the alongside contract (Ticket 364)', async () => {
    const { ok, checks } = await runFake({ fake: createFakeCadence({ contractVersion: ALONGSIDE_CONTRACT_VERSION }) });
    expect(failed(checks)).toEqual([]);
    expect(ok).toBe(true);
    for (const name of ['alongside-unanswered-on-create', 'alongside-saved', 'alongside-read-back']) {
      expect(checks.some((c) => c.check === name && c.ok)).toBe(true);
    }
    // A server that reports any other version never names the field. The contract lock numbers only the
    // published contract, so the published version may equal the alongside one; a stand-in version then plays it.
    const published = registry.contractVersion === ALONGSIDE_CONTRACT_VERSION
      ? await runFake({ fake: createFakeCadence({ contractVersion: '0.0.0' }) }) : await defaultRun();
    expect(published.checks.some((c) => c.check === `alongside-absent-before-${ALONGSIDE_CONTRACT_VERSION}` && c.ok)).toBe(true);
  });

  it('reads every list_behaviors page and follows the Needs decision limit (Ticket 365)', async () => {
    const { ok, checks } = await runFake({ fake: createFakeCadence({ pagedBehaviors: true, needsDecisionOverLimit: true }) });
    expect(failed(checks)).toEqual([]);
    expect(ok).toBe(true);
    for (const name of ['create-retry-single-behavior', 'list-has-behavior', 'list_behaviors-page-2', 'timeline-has-occurrence']) {
      expect(checks.some((c) => c.check === name && c.ok)).toBe(true);
    }
    expect(checks.find((c) => c.check === 'get_timeline')?.detail).toBe('needs-decision-over-limit');
  });

  it('expects the transport tools only when the server reports MCP Apps (Ticket 376)', async () => {
    // tests/mcp-apps-server.test.ts keeps TRANSPORT_TOOLS and the extension name equal to lib/mcp.
    expect(expectedTools(false)).toEqual([...REGISTRY_TOOLS]);
    expect(expectedTools(true)).toEqual([...REGISTRY_TOOLS, 'show_day', 'show_needs_decision', 'preview_behavior', 'show_adherence']);
    const inventory = (result) => result.checks.find((c) => c.check === 'tools-list-equals-registry');
    const withApps = [...REGISTRY_TOOLS, ...TRANSPORT_TOOLS];
    // Flag on: the registry plus the view tools passes, and the registry alone fails.
    const on = await runFake({ fake: createFakeCadence({ reportsApps: true, listedTools: withApps }) });
    expect(inventory(on)).toMatchObject({ ok: true, detail: `count=${withApps.length} apps=on` });
    expect(failed(on.checks)).toEqual([]);
    expect(inventory(await runFake({ fake: createFakeCadence({ reportsApps: true }) })).ok).toBe(false);
    // Flag off stays strict: a server that lists show_day without reporting MCP Apps fails.
    expect(inventory(await runFake({ fake: createFakeCadence({ reportsApps: false, listedTools: withApps }) }))).toMatchObject({ ok: false, detail: `count=${withApps.length} apps=off` });
    expect(inventory(await runFake({ fake: createFakeCadence({ listedTools: withApps }) })).ok).toBe(false);
    expect(inventory(await defaultRun())).toMatchObject({ ok: true, detail: `count=${REGISTRY_TOOLS.length} apps=off` });
  });

  it.each(['token-request-failed', 'granted-scope-mismatch'])('cleans the final consent-created grant after %s', async reason => {
    const fake = createFakeCadence(), authorize = fake.driver.authorize;
    fake.driver.authorize = async (...args) => {
      const tokens = await authorize(...args);
      if (fake.counts.authorize === 6) throw new AcceptanceError(reason);
      return tokens;
    };
    const result = await runFake({ fake });
    expect(result.ok).toBe(false);
    expect(failed(result.checks)).toContain('cleanup-a/completed');
    expect(fake.grants).toHaveLength(6);
    expect(fake.grants.every(g => g.revoked)).toBe(true);
    const saved = readFileSync(join(result.dir, 'checkpoints.jsonl'), 'utf8');
    expect(saved).toContain(fake.grants.at(-1).grantId);
    for (const secret of fake.secrets()) expect(saved).not.toContain(secret);
  });

  it.each(['connect', 'close'])('still revokes the token and grant when the final session %s throws', async failure => {
    const fake = createFakeCadence(), authorize = fake.driver.authorize, connect = fake.protocol.connect;
    let finalTokenRevocations = 0;
    fake.driver.authorize = async (...args) => {
      const tokens = await authorize(...args), revoke = tokens.revoke;
      if (fake.counts.authorize === 6) tokens.revoke = async () => { finalTokenRevocations += 1; return revoke(); };
      return tokens;
    };
    fake.protocol.connect = async (...args) => {
      if (failure === 'connect' && fake.counts.authorize === 6) throw new Error('private-session-error');
      const session = await connect(...args);
      if (failure === 'close' && fake.counts.authorize === 6) session.close = async () => { throw new Error('private-session-error'); };
      return session;
    };
    const result = await runFake({ fake });
    expect(result.ok).toBe(false);
    expect(finalTokenRevocations).toBe(1);
    expect(fake.grants.every(g => g.revoked)).toBe(true);
    expect(result.lines.join('\n')).not.toContain('private-session-error');
  });

  it('retains a stopped final cleanup for resume when client and captured-grant revocation are unconfirmed', async () => {
    const root = tempRoot(), fake = createFakeCadence();
    const revoke = fake.driver.revokeGrants, rest = fake.rest;
    fake.driver.revokeGrants = async (...args) => {
      if (fake.counts.authorize === 6) throw new Error('private-revocation-error');
      return revoke(...args);
    };
    fake.rest = async (slot, method, path, body) => path === '/rest/v1/rpc/oauth_revoke_grant'
      ? { status: 503, json: false } : rest(slot, method, path, body);
    const first = await runFake({ root, fake, runId: 'cleanup-retry' });
    expect(first.ok).toBe(false);
    expect(fake.grants.at(-1).revoked).toBe(false);
    const records = readFileSync(join(first.dir, 'checkpoints.jsonl'), 'utf8').trim().split('\n').map(JSON.parse);
    expect(records.filter(r => r.name === 'cleanup-grants').at(-1).state).toBe('stopped');
    const authorized = fake.counts.authorize;
    fake.driver.revokeGrants = revoke; fake.rest = rest;
    const resumed = await runFake({ root, fake, runId: 'cleanup-retry', resume: true });
    expect(fake.counts.authorize).toBe(authorized);
    expect(fake.grants.every(g => g.revoked)).toBe(true);
    expect(resumed.checks.filter(c => c.scenario === 'cleanup-grants').every(c => c.ok)).toBe(true);
    expect(resumed.lines.join('\n')).not.toContain('private-revocation-error');
  });

  it('fails, with named checks, when a read-only grant can write or B can read A', async () => {
    const writes = await runFake({ fake: createFakeCadence({ readOnlyCanWrite: true }) });
    expect(writes.ok).toBe(false);
    expect(failed(writes.checks)).toEqual(expect.arrayContaining(['read-a/create_behavior-step-up', 'behaviors-a/set_occurrence_status-denied']));
    expect(writes.report).toMatch(/FAIL/);
    const leaks = await runFake({ fake: createFakeCadence({ leakIntoNotFound: true }) });
    expect(leaks.ok).toBe(false);
    expect(failed(leaks.checks)).toEqual(expect.arrayContaining(['isolation-b/get_behavior-not-found', 'isolation-b/archive_behavior-not-found']));
  });

  it('skips rate-limit exhaustion in production and reports it as SKIPPED, not as a pass', async () => {
    const { ok, checks, fake, report, dir } = await runFake({ target: 'production' });
    expect(ok).toBe(true);
    expect(checks.filter((c) => c.scenario === 'ratelimit-a')).toEqual([
      { scenario: 'ratelimit-a', check: 'rate-limits', ok: null, skipped: true, detail: 'production-skips-rate-limit-exhaustion' },
    ]);
    expect(fake.grants).toHaveLength(5);
    const counted = checks.length - 1;
    expect(report).toContain('| ratelimit-a | rate-limits | SKIPPED | production-skips-rate-limit-exhaustion |');
    expect(report).toContain(`Target: production · ${counted}/${counted} checks passed · 1 skipped · PASS`);
    const evidence = JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8'));
    expect(evidence).toMatchObject({ ok: true, total: counted, passed: counted, skipped: 1 });
  });

  it('writes no token, session JWT or note text to stdout or the run folder', async () => {
    const { lines, dir, fake } = await defaultRun();
    const files = readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8'));
    const haystack = [...lines, ...files].join('\n');
    for (const secret of fake.secrets()) expect(haystack.includes(secret)).toBe(false);
    expect(haystack).not.toMatch(/eyJ[A-Za-z0-9_-]{4,}\./);
    for (const name of ['checkpoints.jsonl']) for (const line of readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean)) assertSafe(JSON.parse(line));
    assertSafe(JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8')));
  });

  it('resumes from the ledger without repeating finished scenarios', async () => {
    const root = tempRoot();
    const fake = createFakeCadence();
    const first = await runFake({ root, fake, runId: 'resume-run' });
    const authorized = fake.counts.authorize;
    const again = await runFake({ root, fake, runId: 'resume-run', resume: true });
    expect(fake.counts.authorize).toBe(authorized);
    expect(again.checks).toEqual(first.checks);
  });

  it('renders a pass/fail table', () => {
    const text = renderReport({ runId: 'r', target: 'local', checks: [{ scenario: 's', check: 'c', ok: false, detail: 'status=500' }] });
    expect(text).toContain('| s | c | FAIL | status=500 |');
    expect(text).toContain('0/1 checks passed · FAIL');
  });

  it('counts a skipped row as neither passed nor failed', () => {
    const checks = [{ scenario: 's', check: 'a', ok: true }, { scenario: 's', check: 'b', ok: null, skipped: true, detail: 'why' }];
    const text = renderReport({ runId: 'r', target: 'production', checks });
    expect(text).toContain('| s | a | pass |  |');
    expect(text).toContain('| s | b | SKIPPED | why |');
    expect(text).toContain('1/1 checks passed · 1 skipped · PASS');
    const onlySkipped = renderReport({ runId: 'r', target: 'production', checks: checks.slice(1) });
    expect(onlySkipped).toContain('0/0 checks passed · 1 skipped · FAIL');
  });

  it('guards production and local targets', () => {
    expect(() => parseArgs([])).toThrow('target-required');
    expect(() => parseArgs(['--target', 'production'])).toThrow('production-requires-confirm-production');
    expect(() => parseArgs(['--target', 'production', '--confirm-production', '--issuer', ISSUER])).toThrow('production-issuer-fixed');
    expect(() => parseArgs(['--target', 'local', '--issuer', 'https://app.cadence-me.com'])).toThrow('local-issuer-not-loopback');
    expect(() => parseArgs(['--target', 'local', '--resume'])).toThrow('resume-needs-run');
    expect(parseArgs(['--target', 'local'])).toMatchObject({ issuer: ISSUER, callbackPort: 4449, grantHoldMs: 0 });
    expect(parseArgs(['--target', 'production', '--confirm-production'])).toMatchObject({ grantHoldMs: 8000 });
  });

  it('runs its CLI through a symlinked path instead of exiting 0 silently', () => {
    const dir = tempRoot();
    const link = join(dir, 'protocol.mjs');
    symlinkSync(resolve('scripts/acceptance/protocol.mjs'), link);
    const result = spawnSync(process.execPath, [link, '--target', 'bogus'], { encoding: 'utf8' });
    expect(result.status).toBe(2);
    expect(JSON.parse(result.stdout.trim())).toEqual({ result: 'usage', error: 'target-required' });
  });
});

const LOCAL_ENV = { CADENCE_LOCAL_SUPABASE_URL: 'http://127.0.0.1:9', CADENCE_LOCAL_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local-test' };
describe('Ticket 249 local resume', () => {
  it('rejects a production run before local certificate setup or sign-in', async () => {
    const root = tempRoot();
    const first = createRun({ target: 'production', accounts: ['A', 'B'], scenarios: ['protocol'], runId: 'wrong-target', root, gitSha: null });
    first.close();
    await expect(main(['--target', 'local', '--run', 'wrong-target', '--resume', '--root', root,
      '--ca-file', '/nonexistent/acceptance-ca.pem'], LOCAL_ENV, () => {})).rejects.toMatchObject({ reason: 'run-target-mismatch' });
    expect(readdirSync(first.dir)).not.toContain('lock');
  });

  // Local test-login creates a new Auth user per sign-in, so a resumed local run
  // cannot get its A and B accounts back. Recorded IDs belong to those accounts.
  it('refuses to resume a local run that recorded work, before any sign-in', async () => {
    const root = tempRoot();
    const first = createRun({ target: 'local', accounts: ['A', 'B'], scenarios: ['protocol'], steps: ['preflight', 'behaviors-a'], runId: 'local-resume', root, gitSha: null });
    await first.step('preflight', async () => ({ ok: true }));
    await first.step('behaviors-a', async () => ({ behaviorId: randomUUID() }));
    first.close();
    const lines = [];
    const code = await main(['--target', 'local', '--run', 'local-resume', '--resume', '--root', root], LOCAL_ENV, (line) => lines.push(JSON.parse(line)));
    expect(code).toBe(1);
    expect(lines).toEqual([
      { result: 'run', runId: 'local-resume', target: 'local' },
      { result: 'stopped', runId: 'local-resume', error: 'local-resume-needs-new-run' },
    ]);
    // The lock is released, so a read-only cleanup view still works.
    const again = resumeRun({ runId: 'local-resume', root });
    expect(again.cleanupInputs()).toEqual({ grants: [], creations: [] });
    again.close();
  }, 90_000);
});
