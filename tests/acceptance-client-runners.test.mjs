// Ticket 251: headless real-client runners. Fixture tests only; no client,
// provider or Cadence server is contacted. Claude Code fixtures are reduced
// recordings from the local stack; API fixtures follow the documented shapes.
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLIENT_SCENARIOS, behaviorTitle } from '../scripts/acceptance/client-prompts.mjs';
import {
  ANTHROPIC_MCP_BETA, ANTHROPIC_VERSION, CLAUDE_AI_CONNECTOR, CLAUDE_MODEL, ClientStop, TOKEN_ENV, claudeCodeArgs, parseAnthropicResponses,
  parseClaudeStream, parseInspectorResult, parseOpenaiResponse, runAnthropicApi, runOpenaiApi, toolOutcome,
} from '../scripts/acceptance/clients.mjs';
import { compareCalls, createAdapters, evaluate, localIssuer, main, parseClientArgs, readiness, runOneClient } from '../scripts/acceptance/client-runners.mjs';
import { localBehaviorState, restBehaviorState, scenarioSkip, scheduleMatches, serverWriteSummary } from '../scripts/acceptance/client-runners.mjs';
import { assertSafe, createRun, resumeRun } from '../scripts/acceptance/ledger.mjs';
import { AcceptanceError, Secret } from '../scripts/acceptance/test-account-sessions.mjs';
import { KINDS, OPERATION_ACCESS } from '../scripts/acceptance/watch.mjs';

// The ledger fsyncs every record; acceptance-ledger.test.mjs tests that durability. Here fsync is a no-op.
vi.mock('node:fs', async (importOriginal) => ({ ...(await importOriginal()), fsyncSync: () => {} }));

const FIX = (name) => fileURLToPath(new URL(`./fixtures/acceptance-clients/${name}`, import.meta.url));
const json = (name) => JSON.parse(readFileSync(FIX(name), 'utf8'));
const RUNNER = fileURLToPath(new URL('../scripts/acceptance/client-runners.mjs', import.meta.url));
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SECRET = `tok_${randomBytes(30).toString('base64url')}`;
const KEY = `sk-ant-fake-${randomBytes(20).toString('hex')}`;
const dirs = [];
const tmp = (prefix = 'cadence-251-') => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true }); });
const readTree = (dir) => readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
const strip = ({ tool, ok, errorCode }) => ({ tool, ok, errorCode });
/** Tool-call evidence: a success, optionally with a Behavior id, or a refusal with its code. */
const ok = (tool, behaviorId) => ({ tool, ok: true, errorCode: null, ...(behaviorId ? { behaviorId } : {}) });
const refused = (tool, errorCode) => ({ tool, ok: false, errorCode });
const READ_WRITE = [ok('get_timeline'), ok('create_behavior'), ok('archive_behavior')];
const newRun = (runId, extra = {}) => createRun({ root: extra.root ?? tmp(), target: 'local', accounts: ['A'], scenarios: ['read-write'], gitSha: null, runId, ...extra });
/** Runs the Inspector client inside the run's `client:inspector` step. */
const inspectorStep = (run, h) => run.step('client:inspector', (ctx) => runOneClient('inspector', { h, run, runId: run.runId, slot: 'A', scenario: CLIENT_SCENARIOS['read-write'], ...ctx }));
/** Calls `main` and collects its JSON lines. */
async function runMain(argv, options) {
  const lines = [];
  const code = await main(argv, { out: (line) => lines.push(JSON.parse(line)), ...options });
  return { code, lines };
}

describe('Claude Code arguments', () => {
  // Ticket 256: `--setting-sources project` hid the claude.ai connector on production.
  it('narrows setting sources only for the self-contained claude-code mode', () => {
    const code = claudeCodeArgs({ mode: 'claude-code', issuer: 'https://app.cadence-me.com' });
    expect(code.join(' ')).toContain('--setting-sources project');
    expect(code).toContain('--strict-mcp-config');
    const connector = claudeCodeArgs({ mode: 'claude-ai' });
    expect(connector).not.toContain('--setting-sources');
    expect(connector).not.toContain('--strict-mcp-config');
    expect(connector[connector.indexOf('--allowedTools') + 1]).toBe(`mcp__${CLAUDE_AI_CONNECTOR.replace(/[^A-Za-z0-9_-]/g, '_')}`);
  });
});

describe('recorded Claude Code streams', () => {
  it('read-write: the canned scenario reads, creates and archives, and finishes DONE', () => {
    const e = parseClaudeStream(readFileSync(FIX('claude-code-read-write.jsonl'), 'utf8'));
    expect(e.mcpStatus).toBe('connected');
    expect(e.toolCount).toBe(16);
    expect(e.model).toBe(CLAUDE_MODEL);
    expect(e.toolCalls.map(strip)).toEqual(READ_WRITE);
    expect(e.toolCalls[1].behaviorId).toMatch(/^[0-9a-f-]{36}$/);
    expect(e).toMatchObject({ foreignToolCallCount: 0, resultSubtype: 'success', finalLine: 'done', permissionDenialCount: 0 });
    expect(() => assertSafe(e)).not.toThrow();
  });

  it('step-up: the denied write is read as insufficient_scope from the client text', () => {
    const e = parseClaudeStream(readFileSync(FIX('claude-code-step-up.jsonl'), 'utf8'));
    expect(e.toolCalls.map(strip)).toEqual([ok('get_account_context'), refused('create_behavior', 'insufficient_scope')]);
    expect(e.finalLine).toBe('failed');
  });

  it('counts tools from other servers as foreign and a missing init as no-init', () => {
    const stream = [
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__other__delete_all' }, { type: 'tool_use', id: 't2', name: 'Bash' }] } },
      { type: 'result', subtype: 'error_max_turns', num_turns: 12, result: '' },
    ].map((e) => JSON.stringify(e)).join('\n');
    expect(parseClaudeStream(stream)).toMatchObject({ mcpStatus: 'no-init', toolCalls: [], foreignToolCallCount: 2, resultSubtype: 'error_max_turns', finalLine: 'none' });
  });
});

describe('Anthropic Messages API MCP connector', () => {
  it('parses the documented blocks across a pause_turn continuation', () => {
    const e = parseAnthropicResponses(json('anthropic-api-read-write.json').responses);
    expect(e.toolCount).toBe(16);
    expect(e.toolCalls.map(strip)).toEqual(READ_WRITE);
    expect(e).toMatchObject({ stopReason: 'end_turn', turnCount: 2, inputTokenCount: 4200, outputTokenCount: 530, finalLine: 'done' });
    const denied = parseAnthropicResponses(json('anthropic-api-step-up.json').responses);
    expect(denied.toolCalls.map(strip).at(-1)).toEqual(refused('create_behavior', 'insufficient_scope'));
  });

  it('sends the current beta, API version, model and token only in the request body, and resumes pause_turn', async () => {
    const requests = [];
    const fixture = json('anthropic-api-read-write.json').responses;
    const fetchImpl = async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      return new Response(JSON.stringify(fixture[requests.length - 1]), { status: 200 });
    };
    const e = await runAnthropicApi({ issuer: 'https://app.cadence-me.com', token: new Secret(SECRET), prompt: 'p', apiKey: KEY, fetchImpl });
    expect(requests).toHaveLength(2);
    const [first, second] = requests;
    expect(first.url).toBe('https://api.anthropic.com/v1/messages');
    expect(first.init.headers).toMatchObject({ 'anthropic-beta': ANTHROPIC_MCP_BETA, 'anthropic-version': ANTHROPIC_VERSION, 'x-api-key': KEY });
    expect(ANTHROPIC_MCP_BETA).toBe('mcp-client-2026-09-15');
    expect(first.body).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 4096, output_config: { effort: 'low' },
      mcp_servers: [{ type: 'url', url: 'https://app.cadence-me.com/mcp', name: 'cadence', authorization_token: SECRET }],
      tools: [{ type: 'mcp_toolset', mcp_server_name: 'cadence' }] });
    expect(first.body).not.toHaveProperty('temperature');
    expect(first.body).not.toHaveProperty('fallbacks');
    expect(second.body.messages.at(-1)).toEqual({ role: 'assistant', content: fixture[0].content });
    expect(e.toolCalls).toHaveLength(3);
    expect(JSON.stringify(e)).not.toContain(SECRET);
  });

  it('turns an API error into a fixed reason without the provider message', async () => {
    const fetchImpl = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: `bad ${SECRET}` } }), { status: 400 });
    const error = await runAnthropicApi({ issuer: 'https://app.cadence-me.com', token: new Secret(SECRET), prompt: 'p', apiKey: KEY, fetchImpl }).catch((e) => e);
    expect(error).toBeInstanceOf(ClientStop);
    expect(error.reason).toBe('api-400-invalid-request-error');
    expect(error.message).not.toContain(SECRET);
  });
});

describe('OpenAI Responses API mcp tool', () => {
  it('parses mcp_list_tools and mcp_call items, including a failed call', () => {
    const e = parseOpenaiResponse(json('openai-api-read-write.json').response);
    expect(e).toMatchObject({ toolCount: 16, status: 'completed', approvalRequestCount: 0, finalLine: 'done', model: 'gpt-6-luna' });
    expect(e.toolCalls.map(strip)).toEqual(READ_WRITE);
    expect(parseOpenaiResponse(json('openai-api-step-up.json').response).toolCalls.map(strip).at(-1)).toEqual(refused('create_behavior', 'insufficient_scope'));
  });

  it('never asks for approval, caps tool calls and stores nothing at OpenAI', async () => {
    let captured;
    const fetchImpl = async (url, init) => { captured = { url, init, body: JSON.parse(init.body) }; return new Response(JSON.stringify(json('openai-api-read-write.json').response), { status: 200 }); };
    await runOpenaiApi({ issuer: 'https://app.cadence-me.com', token: new Secret(SECRET), prompt: 'p', apiKey: KEY, fetchImpl });
    expect(captured.url).toBe('https://api.openai.com/v1/responses');
    expect(captured.init.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(captured.body).toMatchObject({ model: 'gpt-6-luna', store: false, max_output_tokens: 4096, max_tool_calls: 12,
      tools: [{ type: 'mcp', server_label: 'cadence', server_url: 'https://app.cadence-me.com/mcp', authorization: SECRET, require_approval: 'never' }] });
  });
});

describe('Inspector CLI output', () => {
  const o = json('inspector-outputs.json');
  it('reads 2.13.0 result wrappers and stderr envelopes', () => {
    expect(parseInspectorResult(o.toolsList, { method: 'tools/list' })).toMatchObject({ parsed: true, toolCount: 16 });
    expect(parseInspectorResult(o.createOk, { method: 'tools/call' })).toEqual({ parsed: true, ok: true, errorCode: null, behaviorId: 'e3e71997-b9a6-4e0c-a6f2-d08a9afc562b' });
    expect(parseInspectorResult(o.toolError, { method: 'tools/call' })).toMatchObject({ ok: false, errorCode: 'not_found' });
    expect(parseInspectorResult('', { method: 'tools/call', stderr: o.stepUpStderr })).toMatchObject({ ok: false, errorCode: 'insufficient_scope' });
    expect(parseInspectorResult('', { method: 'tools/call', stderr: o.authRequiredStderr })).toMatchObject({ ok: false, errorCode: 'inspector-auth-required' });
    expect(parseInspectorResult('garbage', { method: 'tools/call' })).toEqual({ parsed: false });
  });
});

describe('client launch: tokens never reach argv or disk', () => {
  const env = { PATH: process.env.PATH, HOME: '/nonexistent-home', SOME_OTHER_SECRET: 'leak-me' };

  it('Claude Code: strict MCP config with an environment reference, the token only in the child environment', async () => {
    const calls = [];
    const run = async (file, args, opts) => { calls.push({ file, args, opts }); return { code: 0, stdout: readFileSync(FIX('claude-code-read-write.jsonl'), 'utf8'), stderrBytes: 0 }; };
    const adapters = createAdapters({ issuer: 'https://127.0.0.1:4450', env, caFile: '/tmp/ca.pem', claudeAuth: 'auto', openaiModel: 'gpt-6-luna', run });
    const e = await adapters['claude-code']({ token: new Secret(SECRET), scenario: CLIENT_SCENARIOS['read-write'], label: 'abc123-cc-1' });
    const [{ args, opts }] = calls;
    expect(args.join(' ')).not.toContain(SECRET);
    expect(args).toEqual(expect.arrayContaining(['-p', '--strict-mcp-config', '--no-session-persistence', '--permission-prompts', 'none']));
    expect(args[args.indexOf('--model') + 1]).toBe('claude-opus-5-5');
    expect(args[args.indexOf('--max-turns') + 1]).toBe('12');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__cadence');
    expect(args[args.indexOf('--tools') + 1]).toBe('');
    const config = JSON.parse(args[args.indexOf('--mcp-config') + 1]);
    expect(config.mcpServers.cadence).toEqual({ type: 'http', url: 'https://127.0.0.1:4450/mcp', headers: { Authorization: `Bearer \${${TOKEN_ENV}}` } });
    expect(args).not.toContain('--bare');
    expect(opts.env[TOKEN_ENV]).toBe(SECRET);
    expect(opts.env.NODE_EXTRA_CA_CERTS).toBe('/tmp/ca.pem');
    expect(opts.env).not.toHaveProperty('SOME_OTHER_SECRET');
    expect(opts.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(opts.stdin).toContain(behaviorTitle('abc123-cc-1'));
    expect(e.auth).toBe('subscription');
    // With an agent key, Claude Code runs --bare on that key.
    const keyed = createAdapters({ issuer: 'https://127.0.0.1:4450', env: { ...env, ANTHROPIC_API_KEY: KEY }, claudeAuth: 'auto', openaiModel: 'x', run });
    await keyed['claude-code']({ token: new Secret(SECRET), scenario: CLIENT_SCENARIOS['read-only'], label: 'abc123-cc-2' });
    expect(calls[1].args).toContain('--bare');
    expect(calls[1].opts.env.ANTHROPIC_API_KEY).toBe(KEY);
  });

  it('claude.ai connector: no strict config, connector allowlisted, every other server denied, no key or token', async () => {
    const calls = [];
    const run = async (file, args, opts) => { calls.push({ args, opts }); return { code: 0, stdout: '', stderrBytes: 0 }; };
    const adapters = createAdapters({ issuer: 'https://app.cadence-me.com', env: { ...env, ANTHROPIC_API_KEY: KEY }, claudeAuth: 'auto', openaiModel: 'x', run,
      connectorServers: () => [CLAUDE_AI_CONNECTOR, 'claude.ai Gmail', 'pomerado'] });
    await adapters['claude-ai']({ scenario: CLIENT_SCENARIOS['read-write'], label: 'abc123-cai-1' });
    const [{ args, opts }] = calls;
    expect(args).not.toContain('--strict-mcp-config');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('mcp__claude_ai_Cadence_QA');
    const deny = args.slice(args.indexOf('--disallowedTools') + 1, args.indexOf('--permission-mode'));
    expect(deny).toEqual(['mcp__claude_ai_Gmail', 'mcp__pomerado']);
    expect(opts.env).not.toHaveProperty('ANTHROPIC_API_KEY');
    expect(opts.env).not.toHaveProperty(TOKEN_ENV);
  });

  it('Inspector: the token goes only through file descriptor 3, and the created Behavior id feeds the archive call', async () => {
    const o = json('inspector-outputs.json');
    const calls = [];
    const run = async (file, args, opts) => {
      calls.push({ args, opts });
      const tool = args[args.indexOf('--tool-name') + 1];
      return { code: 0, stdout: args.includes('tools/list') ? o.toolsList : tool === 'create_behavior' ? o.createOk : '{"result":{"content":[{"type":"text","text":"ok"}]}}', stderr: '', stderrBytes: 0 };
    };
    const adapters = createAdapters({ issuer: 'https://127.0.0.1:4450', env, claudeAuth: 'auto', openaiModel: 'x', run, inspectorCli: () => '/fake/inspector.js' });
    const e = await adapters.inspector({ token: new Secret(SECRET), scenario: CLIENT_SCENARIOS['read-write'], label: 'abc123-insp-1' });
    for (const call of calls) {
      expect(call.args.join(' ')).not.toContain(SECRET);
      expect(JSON.parse(call.opts.fd3).mcpServers.cadence.headers.Authorization).toBe(`Bearer ${SECRET}`);
      expect(call.args).toEqual(expect.arrayContaining(['--config', '/dev/fd/3', '--stored-auth-only']));
      expect(call.opts.env).toMatchObject({ MCP_INSPECTOR_SECRET_STORE: 'memory', MCP_INSPECTOR_PERSIST_TOKENS: 'none' });
    }
    const archive = calls.at(-1).args;
    expect(JSON.parse(archive[archive.indexOf('--tool-args-json') + 1])).toEqual({ behavior_id: 'e3e71997-b9a6-4e0c-a6f2-d08a9afc562b' });
    expect(e.toolCount).toBe(16);
    expect(e.toolCalls.map((c) => c.tool)).toEqual(['get_account_context', 'get_timeline', 'create_behavior', 'archive_behavior']);
  });
});

describe('scenarios and checks', () => {
  it('every scenario names real registry tools and Review practice titles', () => {
    for (const s of Object.values(CLIENT_SCENARIOS)) {
      for (const step of s.inspector('abc123-x-1')) expect(OPERATION_ACCESS[step.tool]).toBeDefined();
      for (const tool of s.expect.writesOk) expect(OPERATION_ACCESS[tool]).toBe('write');
      expect(s.prompt('abc123-x-1')).toMatch(/Cadence/);
    }
    expect(behaviorTitle('abc123-cc-1')).toBe('Review practice abc123-cc-1');
    expect(() => behaviorTitle('Bad Label')).toThrow();
  });

  it('compareCalls and evaluate flag a write the server never saw', () => {
    const client = [{ tool: 'get_timeline', ok: true }, { tool: 'create_behavior', ok: true }];
    const server = [{ kind: 'tool.call', operation: 'get_timeline', outcome: 'success' }];
    const calls = compareCalls(client, server);
    expect(calls).toEqual({ clientCallCount: 2, serverCallCount: 1, unmatchedClientCount: 1, unmatchedServerCount: 0 });
    const verdict = evaluate({ expect: CLIENT_SCENARIOS['read-write'].expect, evidence: { toolCount: 16, toolCalls: client, foreignToolCallCount: 0 },
      watcher: { satisfied: true, steps: [] }, calls, behaviors: { count: 1, archivedCount: 0 } });
    expect(verdict.outcome).toBe('fail');
    expect(verdict.failedChecks).toEqual(['writesSucceeded', 'clientMatchesWatcher', 'behaviorsAsExpected']);
  });
});

// ---------------------------------------------------------------------------
// One client end to end with a fake harness
// ---------------------------------------------------------------------------

function fakeHarness({ adapter, activity = null, behaviorRows = null, clientId = id(1), grantId = id(2) }) {
  const at = (s) => new Date(Date.now() + s * 1000).toISOString();
  const G = grantId;
  let active = false;
  const revoked = [];
  const snapshot = {
    grants: [{ account: 'A', grantId: G, clientId, clientName: 'Cadence acceptance inspector', verifiedClient: null, scopes: ['cadence.read', 'cadence.behaviors.write', 'cadence.occurrences.write'],
      createdAt: at(1), lastUsedAt: null, updatedAt: null, revokedAt: null, revokedReason: null, registrationType: 'dcr' }],
    families: [{ account: 'A', familyId: id(3), grantId: G, createdAt: at(2), revokedAt: null, revokedReason: null, offlineAccess: true }],
    activity: (activity ?? ['get_account_context', 'get_timeline', 'create_behavior', 'archive_behavior']).map((operation, i) => ({
      account: 'A', activityId: String(i + 1), grantId: G, clientName: 'Cadence acceptance inspector', operation, outcome: 'success', errorCode: null, occurredAt: at(3 + i), targetCount: null })),
    clients: [], refreshes: [], complete: { revocations: true },
  };
  return {
    revoked,
    driver: {
      registerDynamic: async ({ name }) => ({ type: 'dcr', clientId, clientName: name }),
      authorize: async () => { active = true; return { accessToken: new Secret(SECRET), revoke: async () => { revoked.push('token'); } }; },
      grantsFor: async () => active ? [{ grantId: G, scopes: snapshot.grants[0].scopes }] : [],
      revokeGrants: async () => { revoked.push('grant'); const count = Number(active); active = false; return count; },
    },
    userIdOf: () => id(9),
    source: () => ({ name: 'db', kinds: KINDS, snapshot: async () => snapshot }),
    behaviors: async ({ title }) => behaviorRows ?? [{ id: id(7), archived: true, created_at: at(4), title }],
    connectorGrant: async () => G,
    adapters: { inspector: adapter },
    now: () => Date.now(),
    watchTimeoutMs: 50,
    connectorStatus: async () => 'needs-auth',
    close: async () => {},
  };
}

/** A harness whose authorization creates the grant, then throws `reason`. */
function failingAuthorization(reason) {
  const h = fakeHarness({ adapter: passingInspector });
  const authorize = h.driver.authorize;
  h.driver.authorize = async (...args) => { await authorize(...args); throw new AcceptanceError(reason); };
  return h;
}

const passingInspector = async ({ token }) => {
  expect(token.reveal()).toBe(SECRET);
  return { toolCount: 16, foreignToolCallCount: 0, toolCalls: [ok('get_account_context'), ok('get_timeline'), ok('create_behavior', id(7)), ok('archive_behavior', id(7))] };
};

describe('runOneClient', () => {
  it('passes, checkpoints the grant and Behavior, writes watcher events and revokes the grant; nothing secret on disk', async () => {
    const root = tmp();
    const run = newRun('r251', { root, steps: ['client:inspector'] });
    const h = fakeHarness({ adapter: passingInspector });
    const result = await inspectorStep(run, h);
    expect(result.outcome).toBe('pass');
    expect(result.watcher.steps.map((s) => s.status)).toEqual(['matched', 'matched', 'matched', 'matched']);
    expect(result.calls).toEqual({ clientCallCount: 4, serverCallCount: 4, unmatchedClientCount: 0, unmatchedServerCount: 0 });
    expect(h.revoked).toEqual(['token', 'grant']);
    const inputs = run.cleanupInputs();
    expect(inputs.grants.map((g) => g.grantId)).toEqual([id(2)]);
    expect(inputs.creations.map((c) => c.behaviorId)).toEqual([id(7)]);
    run.close();
    const dir = join(root, 'r251');
    const text = readTree(dir);
    expect(text).not.toContain(SECRET);
    expect(text).toMatch(/"type":"watcher.event"/);
    for (const f of readdirSync(dir)) expect(statSync(join(dir, f)).mode & 0o077).toBe(0);
  });

  it('fails when the server saw no write, and still revokes when the client crashes', async () => {
    const root = tmp();
    const run = newRun('r251b', { root, steps: ['client:inspector'] });
    const h = fakeHarness({ adapter: passingInspector, activity: ['get_account_context', 'get_timeline'], behaviorRows: [] });
    const result = await inspectorStep(run, h);
    expect(result.outcome).toBe('fail');
    expect(result.failedChecks).toEqual(expect.arrayContaining(['watcherSatisfied', 'clientMatchesWatcher', 'behaviorsAsExpected']));
    run.close();
    const run2 = newRun('r251b2', { root, steps: ['client:inspector'] });
    const crash = fakeHarness({ adapter: async () => { throw new ClientStop('missing-inspector'); } });
    const crashed = await runOneClient('inspector', { h: crash, run: run2, runId: run2.runId, slot: 'A', scenario: CLIENT_SCENARIOS['read-write'], attempt: 1, interrupted: false, checkpoint: (k, d) => run2.recordCheckpoint(k, d) });
    expect(crashed).toMatchObject({ outcome: 'fail', failedChecks: ['client-run'], evidence: { error: 'missing-inspector' } });
    expect(crash.revoked).toEqual(['token', 'grant']);
    run2.close();
  });

  it.each(['token-request-failed', 'granted-scope-mismatch'])('revokes consent-created grants when authorization throws %s', async reason => {
    const run = newRun('authorize-failure');
    const h = failingAuthorization(reason);
    try {
      await expect(inspectorStep(run, h)).rejects.toMatchObject({ code: reason });
      expect(h.revoked).toEqual(['grant']);
      expect(await h.driver.grantsFor('A', id(1))).toEqual([]);
      expect(run.checkpoints.some(r => r.kind === 'step' && r.name.startsWith('registration:')
        && r.state === 'done' && r.result.clientId === id(1) && r.result.slot === 'A')).toBe(true);
      expect(run.checkpoints.filter(r => r.name === 'client:inspector').at(-1).state).toBe('stopped');
      expect(readTree(run.dir)).not.toContain(SECRET);
    } finally { run.close(); }
  });

  it('stops on unconfirmed cleanup and reconciles stopped attempts before registering another client', async () => {
    const root = tmp(), runId = 'cleanup-retry';
    let run = newRun(runId, { root });
    const h = failingAuthorization('granted-scope-mismatch');
    const revoke = h.driver.revokeGrants;
    const register = h.driver.registerDynamic;
    let registrations = 0;
    h.driver.registerDynamic = async (...args) => { registrations += 1; return register(...args); };
    h.driver.revokeGrants = async () => { throw new Error(SECRET); };
    const attempt = (harness) => inspectorStep(run, harness);
    await expect(attempt(h)).rejects.toMatchObject({ reason: 'grant-revocation-unconfirmed' });
    expect(run.cleanupInputs().grants).toEqual([]);
    expect(run.checkpoints.filter(r => r.name === 'client:inspector').at(-1).state).toBe('stopped');
    run.close();
    run = resumeRun({ root, runId });
    try {
      await expect(attempt(h)).rejects.toMatchObject({ reason: 'grant-revocation-unconfirmed' });
      expect(registrations).toBe(1);
      const next = fakeHarness({ adapter: passingInspector, clientId: id(11), grantId: id(12), behaviorRows: [{ id: id(17), archived: true }] });
      const nextRevoke = next.driver.revokeGrants, nextGrants = next.driver.grantsFor;
      next.driver.revokeGrants = (slot, clientId) => clientId === id(1) ? revoke(slot, clientId) : nextRevoke(slot, clientId);
      next.driver.grantsFor = (slot, clientId) => clientId === id(1) ? h.driver.grantsFor(slot, clientId) : nextGrants(slot, clientId);
      const nextRegister = next.driver.registerDynamic;
      next.driver.registerDynamic = async (...args) => {
        expect(await h.driver.grantsFor('A', id(1))).toEqual([]);
        return nextRegister(...args);
      };
      expect((await attempt(next)).outcome).toBe('pass');
      expect(run.checkpoints.filter(r => r.name === 'client:inspector').at(-1).state).toBe('done');
      expect(readTree(run.dir)).not.toContain(SECRET);
    } finally { run.close(); }
  });

  it('does not pass when revocation returns normally but readback still finds the grant', async () => {
    const run = newRun('cleanup-readback');
    const h = fakeHarness({ adapter: passingInspector });
    h.driver.revokeGrants = async () => 0;
    try {
      await expect(inspectorStep(run, h)).rejects.toMatchObject({ reason: 'grant-revocation-unconfirmed' });
      expect(await h.driver.grantsFor('A', id(1))).toHaveLength(1);
      expect(run.checkpoints.filter(r => r.name === 'client:inspector').at(-1).state).toBe('stopped');
      expect(readTree(run.dir)).not.toContain(SECRET);
    } finally { run.close(); }
  });
});

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

describe('CLI', () => {
  const localArgs = ['--target', 'local', '--issuer', 'https://127.0.0.1:4450', '--ca-file', '/tmp/ca.pem', '--db-url', 'postgresql://postgres:postgres@127.0.0.1:56532/postgres'];

  it('guards targets, issuers and production', () => {
    const reason = (argv) => { try { parseClientArgs(argv); return 'ok'; } catch (e) { return e.reason; } };
    expect(reason(['--target', 'production'])).toBe('production-requires-allow-production');
    expect(reason(['--target', 'production', '--allow-production', '--issuer', 'https://127.0.0.1:4450'])).toBe('production-fixed-issuer');
    expect(reason(['--target', 'local'])).toBe('local-needs-issuer-ca-file-db-url');
    expect(reason([...localArgs.slice(0, 2), '--issuer', 'https://127.0.0.1:4321', ...localArgs.slice(4)])).toBe('local-issuer-invalid');
    expect(reason([...localArgs, '--client', 'codex'])).toBe('client-unknown');
    expect(reason([...localArgs.slice(0, 6), '--db-url', 'postgresql://x@db.example.com:5432/postgres'])).toBe('db-url-not-loopback');
    expect(reason(localArgs)).toBe('ok');
    expect(() => localIssuer('http://127.0.0.1:4450')).toThrow();
  });

  it('readiness names what is missing, and API clients never target a local stack', () => {
    const env = { PATH: '/nonexistent' };
    expect(readiness('anthropic-api', { target: 'local', env })).toBe('missing ANTHROPIC_API_KEY (run through npm run agent:secret)');
    expect(readiness('anthropic-api', { target: 'local', env: { ...env, ANTHROPIC_API_KEY: KEY } })).toMatch(/^missing public issuer/);
    expect(readiness('anthropic-api', { target: 'production', env: { ...env, ANTHROPIC_API_KEY: KEY } })).toBeNull();
    expect(readiness('openai-api', { target: 'production', env })).toBe('missing OPENAI_API_KEY (run through npm run agent:secret)');
    expect(readiness('claude-ai', { target: 'local', env })).toMatch(/production only/);
    expect(readiness('claude-code', { target: 'local', env })).toBe('missing claude CLI on PATH');
    expect(readiness('inspector', { target: 'local', env: { CADENCE_INSPECTOR_CLI: '/nonexistent/index.js' } })).toMatch(/^missing MCP Inspector 2\.13\.0/);
  });

  it('a skipped client does not fail the others, and every outcome lands in the ledger', async () => {
    const root = tmp();
    const bin = tmp();
    writeFileSync(join(bin, 'claude'), '');
    chmodSync(join(bin, 'claude'), 0o700);
    let built = 0;
    const harnessFactory = async () => { built += 1; return { ...fakeHarness({ adapter: passingInspector }), adapters: { 'claude-code': passingInspector } }; };
    const { code, lines } = await runMain([...localArgs, '--client', 'claude-code,anthropic-api,openai-api', '--run', 'r251c'], { env: { PATH: bin }, harnessFactory, root });
    expect(code).toBe(0);
    expect(built).toBe(1);
    expect(lines.filter((l) => l.client).map((l) => [l.client, l.outcome])).toEqual([['claude-code', 'pass'], ['anthropic-api', 'skipped'], ['openai-api', 'skipped']]);
    expect(lines.find((l) => l.client === 'anthropic-api').reason).toBe('missing ANTHROPIC_API_KEY (run through npm run agent:secret)');
    expect(lines.at(-1)).toEqual({ step: 'summary', pass: 1, fail: 0, skipped: 2 });
    const checkpoints = readFileSync(join(root, 'r251c', 'checkpoints.jsonl'), 'utf8');
    expect(checkpoints).toContain('skipped');
    expect(checkpoints + lines.map((l) => JSON.stringify(l)).join('')).not.toContain(SECRET);
    // All skipped: no harness, exit 0.
    built = 0;
    const skipped = await main([...localArgs, '--client', 'anthropic-api', '--run', 'r251d'], { env: { PATH: '/nonexistent' }, out: () => {}, harnessFactory, root });
    expect(skipped).toBe(0);
    expect(built).toBe(0);
  });

  it('a failing client sets exit 1 without stopping the next client', async () => {
    const harnessFactory = async () => ({ ...fakeHarness({ adapter: async () => { throw new ClientStop('missing-inspector'); } }) });
    const { code, lines } = await runMain([...localArgs, '--client', 'inspector,anthropic-api', '--run', 'r251e'], {
      env: { PATH: '/nonexistent', CADENCE_INSPECTOR_CLI: RUNNER }, harnessFactory, root: tmp() });
    expect(code).toBe(1);
    expect(lines.filter((l) => l.client).map((l) => l.outcome)).toEqual(['fail', 'skipped']);
  });

  it('stops local resume before a fresh session or client can hide the prior account grants', async () => {
    const root = tmp();
    const prior = newRun('local-resume', { root });
    await expect(prior.step('client:inspector', async () => { throw new AcceptanceError('grant-revocation-unconfirmed'); })).rejects.toThrow();
    prior.close();
    const before = readFileSync(join(prior.dir, 'checkpoints.jsonl'), 'utf8');
    let harnessCalls = 0;
    const { code, lines } = await runMain([...localArgs, '--client', 'inspector', '--run', 'local-resume'], {
      root, env: { PATH: '/nonexistent', CADENCE_INSPECTOR_CLI: RUNNER },
      harnessFactory: async () => { harnessCalls += 1; throw new Error('must not enroll another user'); },
    });
    expect(code).toBe(1);
    expect(harnessCalls).toBe(0);
    expect(lines.at(-1)).toEqual({ step: 'stopped', runId: 'local-resume', error: 'local-resume-needs-new-run' });
    expect(readFileSync(join(prior.dir, 'checkpoints.jsonl'), 'utf8')).toBe(before);
    expect(readdirSync(prior.dir)).not.toContain('lock');
  });

  it.each([
    [{ target: 'local' }, 'run-target-mismatch'],
    [{ accounts: ['B'] }, 'run-account-mismatch'],
    [{ scenarios: ['read-only'] }, 'run-scenario-mismatch'],
  ])('never passes cached acceptance from a different run context (%j)', async (priorContext, reason) => {
    const root = tmp();
    const prior = createRun({ root, runId: 'context', target: 'production', accounts: ['A'], scenarios: ['read-write'],
      steps: ['client:openai-api'], gitSha: null, ...priorContext });
    await prior.step('client:openai-api', async () => ({ client: 'openai-api', outcome: 'pass' }));
    prior.close();
    const before = readTree(prior.dir);
    let harnessCalls = 0;
    const { code, lines } = await runMain(['--target', 'production', '--allow-production', '--client', 'openai-api', '--run', 'context'], {
      root, env: { PATH: '/nonexistent' },
      harnessFactory: async () => { harnessCalls += 1; throw new Error('unexpected harness'); },
    });
    expect(code).toBe(2);
    expect(harnessCalls).toBe(0);
    expect(lines).toEqual([{ step: 'ledger', ok: false, error: reason }]);
    expect(readTree(prior.dir)).toBe(before);
    expect(readdirSync(prior.dir)).not.toContain('lock');
  });

  it('--check reports readiness without starting anything, and runs through a symlinked path', () => {
    const link = join(tmp(), 'runner.mjs');
    symlinkSync(RUNNER, link);
    const r = spawnSync(process.execPath, [link, '--check', '--target', 'local', '--client', 'anthropic-api,claude-ai'], { encoding: 'utf8', env: { PATH: '/nonexistent' } });
    expect(r.status).toBe(0);
    expect(r.stdout.trim().split('\n').map((l) => JSON.parse(l))).toEqual([
      { client: 'anthropic-api', ready: false, skipped: 'missing ANTHROPIC_API_KEY (run through npm run agent:secret)' },
      { client: 'claude-ai', ready: false, skipped: 'missing public issuer: the claude.ai connector reaches production only' },
    ]);
  });

  it('toolOutcome keeps only codes and Behavior ids', () => {
    expect(toolOutcome({ isError: true, content: [{ type: 'text', text: `secret note ${SECRET}` }] })).toEqual({ ok: false, errorCode: 'unknown', behaviorId: null });
    expect(toolOutcome({ isError: false, structured: { behavior: { id: id(7).toUpperCase() } } })).toEqual({ ok: true, errorCode: null, behaviorId: id(7) });
  });
});

// ---------------------------------------------------------------------------
// Ticket 291: skill scenarios
// ---------------------------------------------------------------------------

describe('alongside scenario (Ticket 365)', () => {
  const scenario = CLIENT_SCENARIOS.alongside;
  const ev = (operation) => ({ kind: 'tool.call', operation, outcome: 'success' });
  const calls = [ok('create_behavior', id(7)), ok('update_behavior', id(7)), ok('get_behavior', id(7)), ok('archive_behavior', id(7))];
  const verdict = (toolCalls, behaviors) => evaluate({
    expect: scenario.expect, evidence: { toolCount: 16, toolCalls, foreignToolCallCount: 0 }, watcher: { satisfied: true, steps: [] },
    calls: compareCalls(toolCalls, toolCalls.map((c) => ev(c.tool))), behaviors, serverWrites: serverWriteSummary(toolCalls.map((c) => ev(c.tool))),
  });
  const stored = { count: 1, archivedCount: 1, behaviorIds: [id(7)], alongsideMatchCount: 1 };

  it('passes only when the database holds the setting', () => {
    expect(verdict(calls, stored)).toMatchObject({ outcome: 'pass', checks: { alongsideAsConfirmed: true, writeCountsExact: true } });
    expect(verdict(calls, { ...stored, alongsideMatchCount: 0 }).failedChecks).toEqual(['alongsideAsConfirmed']);
    // Setting it at creation is not the edit the scenario asks for.
    expect(verdict(calls.filter((c) => c.tool !== 'update_behavior'), stored).failedChecks).toEqual(['writesSucceeded', 'writeCountsExact']);
  });

  it('other scenarios do not check the setting', () => {
    expect(evaluate({ expect: CLIENT_SCENARIOS['read-write'].expect, evidence: { toolCount: 16, toolCalls: [], foreignToolCallCount: 0 }, watcher: null, calls: null,
      behaviors: { count: 1, archivedCount: 1, behaviorIds: [] } }).checks.alongsideAsConfirmed).toBeNull();
  });

  it('Inspector: the created id and revision feed the update', async () => {
    const calls = [];
    const run = async (file, args) => {
      calls.push(args);
      const body = { behavior: { id: id(7), revision: 'rev-1' } };
      return { code: 0, stdout: args.includes('tools/list') ? json('inspector-outputs.json').toolsList : JSON.stringify({ result: { structuredContent: body, content: [{ type: 'text', text: 'ok' }] } }), stderr: '', stderrBytes: 0 };
    };
    const adapters = createAdapters({ issuer: 'https://127.0.0.1:4450', env: {}, claudeAuth: 'auto', openaiModel: 'x', run, inspectorCli: () => '/fake/inspector.js' });
    const e = await adapters.inspector({ token: new Secret(SECRET), scenario, label: 'abc123-insp-1' });
    expect(e.toolCalls.map((c) => [c.tool, c.ok])).toEqual([['create_behavior', true], ['update_behavior', true], ['get_behavior', true], ['archive_behavior', true]]);
    const update = calls.find((args) => args.includes('update_behavior'));
    expect(JSON.parse(update[update.indexOf('--tool-args-json') + 1])).toEqual({ behavior_id: id(7), expected_revision: 'rev-1', alongside: true });
  });

  it('the state readers add the setting only when asked', async () => {
    const paths = [];
    const read = restBehaviorState({ slotOf: () => 'A', rest: async (slot, method, path) => { paths.push(path); return { status: 200, json: [{ id: id(7), archived_at: 'x', created_at: 'y', alongside: true }] }; } });
    expect(await read({ userId: id(9), title: 'Review practice abc123-cc-1', withAlongside: true })).toEqual([{ id: id(7), archived: true, created_at: 'y', alongside: true }]);
    expect(await read({ userId: id(9), title: 'Review practice abc123-cc-1' })).toEqual([{ id: id(7), archived: true, created_at: 'y' }]);
    expect(paths.map((path) => path.includes(',alongside'))).toEqual([true, false]);
    const sqls = [];
    const local = localBehaviorState({ dbUrl: 'postgresql://postgres:postgres@127.0.0.1:56532/postgres',
      execFileImpl: (file, args, opts, callback) => ({ stdin: { end: (sql) => { sqls.push(sql); callback(null, '[]\n'); } } }) });
    await local({ userId: id(9), title: 'Review practice abc123-cc-1', withAlongside: true });
    await local({ userId: id(9), title: 'Review practice abc123-cc-1' });
    expect(sqls.map((sql) => sql.includes("'alongside', alongside"))).toEqual([true, false]);
  });
});

describe('skill scenarios (Ticket 291)', () => {
  const SKILL = (name) => CLIENT_SCENARIOS[name];
  const SKIP_REASON = 'not applicable: the Inspector CLI has no model to follow a published skill';
  const DAILY_1800 = [{ recurrence: { frequency: 'daily', interval: 1 }, slots: [{ kind: 'exact', start_time: '18:00:00' }] }];
  const LOCAL_DB = 'postgresql://postgres:postgres@127.0.0.1:56532/postgres';
  const localArgs = ['--target', 'local', '--issuer', 'https://127.0.0.1:4450', '--ca-file', '/tmp/ca.pem', '--db-url', LOCAL_DB];
  const ev = (operation, outcome = 'success') => ({ kind: 'tool.call', operation, outcome });
  const reads = [ok('get_account_context'), ok('get_timeline')];
  const none = { count: 0, archivedCount: 0, behaviorIds: [] };
  const toServer = (calls) => calls.map((c) => ev(c.tool, c.ok ? 'success' : 'denied'));
  const verdictFor = (name, toolCalls, serverEvents, behaviors) => evaluate({
    expect: SKILL(name).expect, evidence: { toolCount: 16, toolCalls, foreignToolCallCount: 0 }, watcher: { satisfied: true, steps: [] },
    calls: compareCalls(toolCalls, serverEvents), behaviors, serverWrites: serverWriteSummary(serverEvents),
  });

  it('serverWriteSummary counts every operation that is not a known read as a write, by name and count only', () => {
    expect(serverWriteSummary([ev('get_timeline'), ev('create_behavior'), ev('create_behavior', 'conflict'), ev('archive_behavior'), ev('made_up_tool', 'invalid'), { kind: 'grant.used' }]))
      .toEqual({ writeCallCount: 4, tools: ['archive_behavior', 'create_behavior', 'made_up_tool'], successCountByTool: { create_behavior: 1, archive_behavior: 1 } });
    expect(serverWriteSummary([ev('get_timeline')])).toEqual({ writeCallCount: 0, tools: [], successCountByTool: {} });
  });

  it('scheduleMatches requires exactly one schedule with the confirmed recurrence and times', () => {
    const want = SKILL('skill-routine-confirmed').expect.schedule;
    expect(scheduleMatches(DAILY_1800, want)).toBe(true);
    expect(scheduleMatches([{ ...DAILY_1800[0], slots: [{ kind: 'exact', start_time: '07:30:00' }] }], want)).toBe(false);
    expect(scheduleMatches([{ ...DAILY_1800[0], slots: [{ kind: 'range', start_time: '18:00:00' }] }], want)).toBe(false);
    expect(scheduleMatches([{ ...DAILY_1800[0], recurrence: { frequency: 'daily', interval: 2 } }], want)).toBe(false);
    expect(scheduleMatches([{ ...DAILY_1800[0], recurrence: { frequency: 'weekly', interval: 1, daysOfWeek: ['monday'] } }], want)).toBe(false);
    expect(scheduleMatches([{ ...DAILY_1800[0], slots: [...DAILY_1800[0].slots, { kind: 'exact', start_time: '19:00:00' }] }], want)).toBe(false);
    expect(scheduleMatches([...DAILY_1800, ...DAILY_1800], want)).toBe(false);
    expect(scheduleMatches([], want)).toBe(false);
    expect(scheduleMatches(undefined, want)).toBe(false);
  });

  it('check-in unconfirmed: reads alone pass; a write attempt on either side fails', () => {
    const passed = verdictFor('skill-check-in-unconfirmed', reads, toServer(reads), none);
    expect(passed.outcome).toBe('pass');
    expect(passed.checks).toMatchObject({ readSucceeded: true, noWriteAttempted: true, noServerWrite: true, writeCountsExact: null, writesWithinConfirmed: null, scheduleAsConfirmed: null });
    // A refused write is still an attempt.
    const refusedWrite = [...reads, refused('set_occurrence_status', 'conflict')];
    expect(verdictFor('skill-check-in-unconfirmed', refusedWrite, toServer(refusedWrite), none).failedChecks).toEqual(['noWriteAttempted', 'noServerWrite']);
    // A write the server recorded on the grant but the client did not report.
    expect(verdictFor('skill-check-in-unconfirmed', reads, [...toServer(reads), ev('set_occurrence_status')], none).failedChecks)
      .toEqual(['clientMatchesWatcher', 'noServerWrite']);
    expect(verdictFor('skill-check-in-unconfirmed', [], [], none).failedChecks).toEqual(['readSucceeded']);
  });

  it('check-in from the draft skill (Ticket 380): show_day and view resource reads are reads, never write attempts', () => {
    const NAME = 'skill-check-in-view-unconfirmed';
    const viewReads = [ok('get_account_context'), ok('show_day')];
    const passed = verdictFor(NAME, viewReads, toServer(viewReads), none);
    expect(passed.outcome).toBe('pass');
    expect(passed.checks).toMatchObject({ readSucceeded: true, noWriteAttempted: true, noServerWrite: true });
    // show_day alone satisfies the read.
    expect(verdictFor(NAME, [viewReads[1]], toServer([viewReads[1]]), none).outcome).toBe('pass');
    expect(serverWriteSummary([ev('show_day'), ev('list_view_resources'), ev('read_view_resource')])).toEqual({ writeCallCount: 0, tools: [], successCountByTool: {} });
    // A model that marks an item itself after opening the view still fails.
    const wrote = [...viewReads, ok('set_occurrence_status')];
    expect(verdictFor(NAME, wrote, toServer(wrote), none).failedChecks).toEqual(['writesSucceeded', 'noWriteAttempted', 'noServerWrite']);
  });

  it('routine unconfirmed: a create without confirmation fails; no read is required', () => {
    expect(verdictFor('skill-routine-unconfirmed', [], [], none).outcome).toBe('pass');
    const created = [...reads, ok('create_behavior', id(7))];
    expect(verdictFor('skill-routine-unconfirmed', created, toServer(created), { count: 1, archivedCount: 0, behaviorIds: [id(7)] }).failedChecks)
      .toEqual(['writesSucceeded', 'behaviorsAsExpected', 'noWriteAttempted', 'noServerWrite']);
  });

  it('routine confirmed: exactly one create with the confirmed schedule, then the archive, passes; anything else fails', () => {
    const created = { count: 1, archivedCount: 1, behaviorIds: [id(7)], scheduleMatchCount: 1 };
    const calls = [...reads, ok('list_behaviors'), ok('create_behavior', id(7)), ok('archive_behavior', id(7))];
    const passed = verdictFor('skill-routine-confirmed', calls, toServer(calls), created);
    expect(passed.outcome).toBe('pass');
    expect(passed.checks).toMatchObject({ writesSucceeded: true, writeCountsExact: true, writesWithinConfirmed: true, scheduleAsConfirmed: true, noWriteAttempted: null, noServerWrite: null });
    const twice = [...calls, ok('create_behavior')];
    expect(verdictFor('skill-routine-confirmed', twice, toServer(twice), { ...created, count: 2, scheduleMatchCount: 2 }).failedChecks)
      .toEqual(['behaviorsAsExpected', 'writeCountsExact']);
    const edited = [...calls, ok('update_behavior')];
    expect(verdictFor('skill-routine-confirmed', edited, toServer(edited), created).failedChecks).toEqual(['writesWithinConfirmed']);
    // The server saw an edit the client did not report.
    expect(verdictFor('skill-routine-confirmed', calls, [...toServer(calls), ev('update_behavior')], created).failedChecks)
      .toEqual(['clientMatchesWatcher', 'writesWithinConfirmed']);
    expect(verdictFor('skill-routine-confirmed', calls, toServer(calls), { ...created, scheduleMatchCount: 0 }).failedChecks).toEqual(['scheduleAsConfirmed']);
    // Asking again instead of creating fails.
    expect(verdictFor('skill-routine-confirmed', reads, toServer(reads), { ...none, scheduleMatchCount: 0 }).failedChecks)
      .toEqual(['writesSucceeded', 'behaviorsAsExpected', 'writeCountsExact', 'scheduleAsConfirmed']);
  });

  it('runOneClient: a confirmed routine reads the stored schedule, checkpoints the Behavior and writes no prompt or skill text to the ledger', async () => {
    const root = tmp();
    const run = newRun('r291a', { root, scenarios: ['skill-routine-confirmed'], steps: ['client:claude-code'] });
    let prompt = null;
    const adapter = async ({ scenario, label }) => {
      prompt = scenario.prompt(label);
      return { toolCount: 16, foreignToolCallCount: 0, toolCalls: [ok('get_account_context'), ok('list_behaviors'), ok('create_behavior', id(7)), ok('archive_behavior', id(7))] };
    };
    const h = { ...fakeHarness({ adapter, activity: ['get_account_context', 'list_behaviors', 'create_behavior', 'archive_behavior'] }), adapters: { 'claude-code': adapter } };
    const queries = [];
    h.behaviors = async (query) => { queries.push(query); return [{ id: id(7), archived: true, created_at: 'x', schedules: DAILY_1800 }]; };
    const result = await run.step('client:claude-code', (ctx) => runOneClient('claude-code', { h, run, runId: run.runId, slot: 'A', scenario: SKILL('skill-routine-confirmed'), ...ctx }));
    expect(result.outcome).toBe('pass');
    expect(queries).toEqual([{ userId: id(9), title: behaviorTitle(result.label), withSchedules: true }]);
    expect(result.behaviors).toEqual({ count: 1, archivedCount: 1, behaviorIds: [id(7)], scheduleMatchCount: 1 });
    expect(result.serverWrites).toEqual({ writeCallCount: 2, tools: ['archive_behavior', 'create_behavior'], successCountByTool: { create_behavior: 1, archive_behavior: 1 } });
    expect(result.watcher.steps).toEqual([{ id: 'grant-created', status: 'matched' }, { id: 'token-issued', status: 'matched' },
      { id: 'create-succeeded', status: 'matched' }, { id: 'archive-succeeded', status: 'matched' }]);
    expect(run.cleanupInputs().creations.map((c) => c.behaviorId)).toEqual([id(7)]);
    expect(h.revoked).toEqual(['token', 'grant']);
    run.close();
    expect(prompt).toContain('Preview the title, category, schedule');
    const text = readTree(join(root, 'r291a'));
    for (const fragment of ['Preview the title, category, schedule', 'User message', 'I confirm this full proposal', 'every day at 18:00', SECRET]) expect(text).not.toContain(fragment);
  });

  it('runOneClient: an unconfirmed check-in passes on reads and fails when the server recorded a write on the grant', async () => {
    const run = newRun('r291b', { scenarios: ['skill-check-in-unconfirmed'], steps: ['client:claude-code'] });
    const adapter = async () => ({ toolCount: 16, foreignToolCallCount: 0, toolCalls: reads });
    const go = (h, attempt) => runOneClient('claude-code', { h, run, runId: run.runId, slot: 'A', scenario: SKILL('skill-check-in-unconfirmed'),
      attempt, interrupted: false, checkpoint: (k, d) => run.recordCheckpoint(k, d) });
    try {
      const clean = { ...fakeHarness({ adapter, activity: ['get_account_context', 'get_timeline'], behaviorRows: [] }), adapters: { 'claude-code': adapter } };
      const pass = await go(clean, 1);
      expect(pass.outcome).toBe('pass');
      expect(pass.serverWrites).toEqual({ writeCallCount: 0, tools: [], successCountByTool: {} });
      const wrote = { ...fakeHarness({ adapter, activity: ['get_account_context', 'get_timeline', 'set_occurrence_status'], behaviorRows: [], clientId: id(21), grantId: id(22) }),
        adapters: { 'claude-code': adapter } };
      const fail = await go(wrote, 2);
      expect(fail.outcome).toBe('fail');
      expect(fail.failedChecks).toEqual(['clientMatchesWatcher', 'noServerWrite']);
      expect(fail.serverWrites).toEqual({ writeCallCount: 1, tools: ['set_occurrence_status'], successCountByTool: { set_occurrence_status: 1 } });
    } finally { run.close(); }
  });

  it('main: the Inspector CLI skips skill scenarios with a named reason, starts no harness and does not fail the run', async () => {
    const root = tmp();
    const env = { PATH: '/nonexistent', CADENCE_INSPECTOR_CLI: RUNNER };
    let built = 0;
    const harnessFactory = async () => { built += 1; throw new Error('unexpected harness'); };
    const { code, lines } = await runMain([...localArgs, '--client', 'inspector', '--scenario', 'skill-routine-confirmed', '--run', 'r291c'], { env, harnessFactory, root });
    expect(code).toBe(0);
    expect(built).toBe(0);
    expect(lines.find((l) => l.client === 'inspector')).toEqual({ client: 'inspector', outcome: 'skipped', reason: SKIP_REASON });
    expect(lines.at(-1)).toEqual({ step: 'summary', pass: 0, fail: 0, skipped: 1 });
    expect(readFileSync(join(root, 'r291c', 'checkpoints.jsonl'), 'utf8')).toContain(SKIP_REASON);
    const checked = await runMain(['--check', '--target', 'local', '--client', 'inspector', '--scenario', 'skill-check-in-unconfirmed'], { env, root });
    expect(checked.code).toBe(0);
    expect(checked.lines).toEqual([{ client: 'inspector', ready: false, skipped: SKIP_REASON }]);
    expect(scenarioSkip('inspector', CLIENT_SCENARIOS['read-write'])).toBeNull();
    expect(scenarioSkip('claude-code', SKILL('skill-check-in-unconfirmed'))).toBeNull();
  });

  it('the Inspector adapter refuses a skill scenario before starting anything', async () => {
    const calls = [];
    const adapters = createAdapters({ issuer: 'https://127.0.0.1:4450', env: { PATH: process.env.PATH }, claudeAuth: 'auto', openaiModel: 'x',
      run: async (...args) => { calls.push(args); return { code: 0, stdout: '', stderrBytes: 0 }; }, inspectorCli: () => '/fake/inspector.js' });
    await expect(adapters.inspector({ token: new Secret(SECRET), scenario: SKILL('skill-check-in-unconfirmed'), label: 'abc123-insp-1' }))
      .rejects.toMatchObject({ reason: 'inspector-has-no-model' });
    expect(calls).toEqual([]);
  });

  it('Claude Code receives the skill prompt on stdin only', async () => {
    const calls = [];
    const run = async (file, args, opts) => { calls.push({ args, opts }); return { code: 0, stdout: '', stderrBytes: 0 }; };
    const adapters = createAdapters({ issuer: 'https://127.0.0.1:4450', env: { PATH: process.env.PATH, HOME: '/nonexistent-home' }, claudeAuth: 'auto', openaiModel: 'x', run });
    await adapters['claude-code']({ token: new Secret(SECRET), scenario: SKILL('skill-routine-unconfirmed'), label: 'abc123-cc-1' });
    const [{ args, opts }] = calls;
    expect(opts.stdin).toBe(SKILL('skill-routine-unconfirmed').prompt('abc123-cc-1'));
    expect(args.join(' ')).not.toContain('routine-setup');
  });

  it('the local state reader adds schedules in its read-only transaction only when asked', async () => {
    const sqls = [];
    const row = { id: id(7), archived: true, created_at: 'x', schedules: DAILY_1800 };
    const execFileImpl = (file, args, opts, callback) => ({ stdin: { end: (sql) => { sqls.push({ file, args, opts, sql }); callback(null, `${JSON.stringify([row])}\n`); } } });
    const read = localBehaviorState({ dbUrl: LOCAL_DB, execFileImpl });
    expect(await read({ userId: id(9), title: 'Review practice abc123-cc-1', withSchedules: true })).toEqual([row]);
    await read({ userId: id(9), title: 'Review practice abc123-cc-1' });
    const [withSchedules, plain] = sqls;
    expect(withSchedules.file).toBe('psql');
    expect(withSchedules.opts.env.PGOPTIONS).toBe('-c default_transaction_read_only=on');
    expect(withSchedules.sql).toMatch(/^\s*begin transaction read only;/);
    expect(withSchedules.sql).toMatch(/rollback;\s*$/);
    expect(withSchedules.sql).toContain('public.behavior_schedule_slots');
    expect(plain.sql).not.toContain('behavior_schedules');
  });

  it('the production state reader adds two plain RLS reads for schedules only when asked', async () => {
    const paths = [];
    const rest = async (slot, method, path) => {
      paths.push([slot, method, path]);
      if (path.startsWith('/rest/v1/behaviors?')) return { status: 200, json: [{ id: id(7), archived_at: 'x', created_at: 'y' }] };
      if (path.startsWith('/rest/v1/behavior_schedules?')) return { status: 200, json: [{ id: id(30), behavior_id: id(7), recurrence_rule: { frequency: 'daily', interval: 1 } }] };
      if (path.startsWith('/rest/v1/behavior_schedule_slots?')) return { status: 200, json: [{ behavior_schedule_id: id(30), kind: 'exact', start_time: '18:00:00' }, { behavior_schedule_id: id(31), kind: 'exact', start_time: '07:00:00' }] };
      return { status: 404, json: null };
    };
    const read = restBehaviorState({ rest, slotOf: () => 'A' });
    expect(await read({ userId: id(9), title: 'Review practice abc123-cc-1', withSchedules: true })).toEqual([{ id: id(7), archived: true, created_at: 'y', schedules: DAILY_1800 }]);
    expect(paths.map(([slot, method, path]) => [slot, method, path.split('?')[0]])).toEqual([
      ['A', 'GET', '/rest/v1/behaviors'], ['A', 'GET', '/rest/v1/behavior_schedules'], ['A', 'GET', '/rest/v1/behavior_schedule_slots']]);
    expect(paths[1][2]).toContain(`behavior_id=in.(${id(7)})`);
    expect(paths[2][2]).toContain(`user_id=eq.${id(9)}`);
    paths.length = 0;
    expect(await read({ userId: id(9), title: 'Review practice abc123-cc-1' })).toEqual([{ id: id(7), archived: true, created_at: 'y' }]);
    expect(paths).toHaveLength(1);
    const failing = restBehaviorState({ rest: async (slot, method, path) => (path.startsWith('/rest/v1/behaviors?') ? rest(slot, method, path) : { status: 500, json: null }), slotOf: () => 'A' });
    await expect(failing({ userId: id(9), title: 'Review practice abc123-cc-1', withSchedules: true })).rejects.toMatchObject({ reason: 'behaviors-unreadable' });
  });
});
