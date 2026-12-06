import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';

const broker = fileURLToPath(new URL('../.agentic/security/broker.mjs', import.meta.url));
const cli = fileURLToPath(new URL('../scripts/security.mjs', import.meta.url));
const hook = fileURLToPath(new URL('../.agentic/security/pre-receive', import.meta.url));
const tempDirs = [];
const git = (cwd, ...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', cwd, ...args], {
  encoding: 'utf8', env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
}).trimEnd();
const issue = (id, path) => ({ id, title: 'Synthetic check', paths: [path], control: 'Check ownership', status: 'open', authority: 'owner', references: [] });
const run = id => ({ id, source: 'fixture', revision: 'a'.repeat(40), scope: 'Synthetic audit', observedAt: '2026-01-01T00:00:00.000Z' });
const batch = id => ({ op: 'record', batch: {
  runs: [run(id)], observations: [{ id: id + '-obs', runId: id, issueId: 'front', title: 'Fixture',
    originalSeverity: 'medium', severity: 'medium', verdict: 'uncertain', evidence: 'Synthetic only.', recommendation: 'Review ownership.' }],
} });
const all = { op: 'context', paths: [] };

function commit(work) {
  git(work, 'add', '-A');
  git(work, '-c', 'user.name=Synthetic', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Record fixture');
}

const history = { version: 1, issues: [issue('front', 'ui/'), issue('back', 'db/')], runs: [], observations: [] };
let template;

// One audit worktree and its bare clone; each test copies them.
beforeAll(() => {
  template = mkdtempSync(join(tmpdir(), 'security-broker-template-'));
  tempDirs.push(template);
  const work = join(template, 'work');
  mkdirSync(work);
  git(work, 'init', '-q', '-b', 'audit');
  writeFileSync(join(work, 'history.json'), JSON.stringify(history));
  writeFileSync(join(work, 'unrelated file'), 'Retain this sibling.\n');
  commit(work);
  git(template, 'clone', '--bare', '-q', work, join(template, 'private.git'));
});

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'security-broker-test-'));
  tempDirs.push(root);
  cpSync(template, root, { recursive: true });
  return { root, work: join(root, 'work'), bare: join(root, 'private.git'), history: structuredClone(history) };
}

function call(role, repo, request) {
  return new Promise(resolve => {
    const child = execFile(process.execPath, [broker, role, repo, ...(role === 'record' ? ['fixture-worker'] : [])], (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout, stderr, result: stdout ? JSON.parse(stdout) : undefined });
    });
    child.stdin.on('error', () => {}); // An oversized stream can be rejected before the final chunk.
    child.stdin.end(typeof request === 'string' ? request : JSON.stringify(request));
  });
}

afterAll(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

it.concurrent('reads only committed history and projects matching records', async () => {
  const { work, history } = fixture();
  writeFileSync(join(work, 'history.json'), 'uncommitted material');
  expect((await call('read', work, all)).result).toEqual(history);
  expect((await call('read', work, { op: 'context', paths: ['ui/component.ts'] })).result)
    .toEqual({ ...history, issues: [history.issues[0]] });
  expect((await call('read', work, { op: 'context', paths: ['other/'] })).result)
    .toEqual({ version: 1, runs: [], observations: [], issues: [] });
});

it.concurrent('accepts a new audit once, keeps other files and refuses conflicting records', async () => {
  const { bare } = fixture();
  const before = git(bare, 'rev-parse', 'HEAD:unrelated file');
  const request = batch('audit-1');
  const saved = await call('record', bare, request);
  expect(saved.result).toEqual({ recorded: true, revision: git(bare, 'rev-parse', 'HEAD') });
  expect((await call('record', bare, request)).result).toEqual({ recorded: false, revision: saved.result.revision });
  request.batch.observations[0].evidence = 'Different fact.';
  expect((await call('record', bare, request)).stderr).toMatch(/audit.observations\[0\].*conflicting record/);
  expect(git(bare, 'log', '-1', '--format=%s')).toContain('fixture-worker');
  expect(git(bare, 'rev-parse', 'HEAD')).toBe(saved.result.revision);
  expect(git(bare, 'rev-parse', 'HEAD:unrelated file')).toBe(before);
  const response = await call('read', bare, { op: 'context', paths: ['db/table.sql'] });
  expect(response.result.runs).toEqual([]);
  expect(response.result.observations).toEqual([]);
});

it.concurrent('preserves distinct concurrent appends and coalesces concurrent replay', async () => {
  const { bare } = fixture();
  const ids = ['audit-first', 'audit-second', 'audit-third', 'audit-first', 'audit-third'];
  const calls = await Promise.all(ids.map(id => call('record', bare, batch(id))));
  expect(calls.map(response => response.code)).toEqual(ids.map(() => 0));
  expect(calls.filter(response => response.result.recorded)).toHaveLength(3);
  const { result } = await call('read', bare, all);
  expect(result.runs.map(row => row.id).sort()).toEqual([...new Set(ids)].sort());
  expect(result.observations).toHaveLength(3);
  expect(git(bare, 'rev-list', '--count', 'HEAD')).toBe('4');
}, 20_000);

it.concurrent('denies role escalation, malformed and oversized input, and paths outside the query protocol', async () => {
  const { bare } = fixture();
  const before = git(bare, 'rev-parse', 'HEAD');
  const cases = [
    ['read', batch('forbidden')], ['read', { ...batch('forbidden'), role: 'record' }],
    ['read', { op: 'context' }], ['read', { ...all, repo: '/other' }], ['read', { op: 'context', paths: ['../outside'] }],
    ['record', { op: 'record', batch: { issues: [] } }], ['read', '{"op":'], ['read', '{}{}'],
    ['read', ' '.repeat(1024 * 1024) + JSON.stringify(all)],
  ];
  const results = await Promise.all(cases.map(([role, request]) => call(role, bare, request)));
  for (const result of results) {
    expect(result.code).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain(bare);
    expect(result.stderr.trim().split('\n')).toHaveLength(1);
  }
  expect(git(bare, 'rev-parse', 'HEAD')).toBe(before);
});

it.concurrent('refuses worktree writes, detached bare writes and indirect repository roots', async () => {
  const { work, bare } = fixture();
  expect((await call('record', work, batch('one'))).stderr).toContain('bare');
  expect((await call('read', '.', all)).code).toBe(1);
  const subdir = join(work, 'child');
  mkdirSync(subdir);
  expect((await call('read', subdir, all)).code).toBe(1);
  git(bare, 'update-ref', '--no-deref', 'HEAD', git(bare, 'rev-parse', 'HEAD'));
  expect((await call('record', bare, batch('one'))).code).toBe(1);
});

it.concurrent('preserves executable file mode and sibling names byte for byte', async () => {
  const { work, bare } = fixture();
  chmodSync(join(work, 'history.json'), 0o755);
  git(work, 'add', 'history.json');
  // Git trees can contain a raw name that the local filesystem cannot represent.
  const sibling = git(work, 'rev-parse', 'HEAD:unrelated file');
  execFileSync('git', ['-C', work, 'update-index', '-z', '--index-info'], {
    input: Buffer.concat([Buffer.from(`100644 ${sibling}\t`), Buffer.from([0xff, 0])]),
  });
  git(work, '-c', 'user.name=Synthetic', '-c', 'user.email=fixture@localhost', 'commit', '-qm', 'Add raw name');
  git(work, 'push', '-q', bare, 'HEAD:refs/heads/audit');
  expect((await call('record', bare, batch('one'))).code).toBe(0);
  expect(git(bare, 'ls-tree', 'HEAD', 'history.json')).toMatch(/^100755 /);
  expect(git(bare, 'diff', '--name-only', 'HEAD^', 'HEAD')).toBe('history.json');
});

it.concurrent('refuses malformed owner pushes, including a symlink, missing history or branch deletion', async () => {
  const { work, bare, history } = fixture();
  const name = join(work, 'history.json');
  const target = join(bare, 'hooks/pre-receive');
  writeFileSync(target, '#!/bin/sh\nexec "$FIXTURE_HOOK" "$FIXTURE_NODE" "$FIXTURE_CLI"\n', { mode: 0o755 });
  // Keep test paths as arguments or environment values even if the checkout contains spaces.
  const push = ref => spawnSync('git', ['-C', work, '-c', 'core.hooksPath=' + join(bare, 'hooks'), 'push', bare, ref], {
    encoding: 'utf8', env: { PATH: process.env.PATH, FIXTURE_HOOK: hook, FIXTURE_NODE: process.execPath, FIXTURE_CLI: cli,
      GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  const branch = 'refs/heads/audit';
  const before = git(bare, 'rev-parse', 'HEAD');
  writeFileSync(name, JSON.stringify({ ...history, runs: 'private fixture text' }));
  commit(work);
  expect((await call('read', work, all)).stderr.trim()).toBe('Private history failed validation.');
  expect(push('HEAD:' + branch).status).not.toBe(0);
  rmSync(name);
  symlinkSync('unrelated file', name);
  commit(work);
  expect((await call('read', work, all)).stderr).toContain('regular history.json');
  expect(push('HEAD:' + branch).status).not.toBe(0);
  rmSync(name);
  commit(work);
  expect((await call('read', work, all)).stderr).toContain('regular history.json');
  expect(push('HEAD:' + branch).status).not.toBe(0);
  git(bare, 'config', 'receive.denyDeleteCurrent', 'ignore');
  expect(push(':' + branch).status).not.toBe(0);
  expect(git(bare, 'rev-parse', 'HEAD')).toBe(before);
  writeFileSync(name, JSON.stringify(history));
  commit(work);
  expect(push('HEAD:' + branch).status).toBe(0);
  expect(git(bare, 'rev-parse', 'HEAD')).toBe(git(work, 'rev-parse', 'HEAD'));
});
