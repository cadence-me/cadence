import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';

const broker = fileURLToPath(new URL('../.agentic/security/broker.mjs', import.meta.url));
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

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'security-broker-test-'));
  tempDirs.push(root);
  const work = join(root, 'work');
  const bare = join(root, 'private.git');
  mkdirSync(work);
  git(work, 'init', '-q', '-b', 'audit');
  const history = { version: 1, issues: [issue('front', 'ui/'), issue('back', 'db/')], runs: [], observations: [] };
  writeFileSync(join(work, 'history.json'), JSON.stringify(history));
  writeFileSync(join(work, 'unrelated file'), 'Retain this sibling.\n');
  git(work, 'add', '--', 'history.json', 'unrelated file');
  git(work, '-c', 'user.name=Synthetic', '-c', 'user.email=fixture@localhost', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'Initialize fixture');
  git(root, 'clone', '--bare', '-q', work, bare);
  return { root, work, bare, history };
}

function call(role, repo, request) {
  return new Promise(resolve => {
    const child = execFile(process.execPath, [broker, role, repo], (error, stdout, stderr) => {
      resolve({ code: error?.code ?? 0, stdout, stderr, result: stdout ? JSON.parse(stdout) : undefined });
    });
    child.stdin.on('error', () => {}); // An oversized stream can be rejected before the final chunk.
    child.stdin.end(typeof request === 'string' ? request : JSON.stringify(request));
  });
}

afterEach(() => {
  while (tempDirs.length) rmSync(tempDirs.pop(), { recursive: true, force: true });
});

it('reads only committed history and projects matching records', async () => {
  const { work, history } = fixture();
  writeFileSync(join(work, 'history.json'), 'uncommitted material');
  expect((await call('read', work, all)).result).toEqual(history);
  expect((await call('read', work, { op: 'context', paths: ['ui/component.ts'] })).result)
    .toEqual({ ...history, issues: [history.issues[0]] });
  expect((await call('read', work, { op: 'context', paths: ['other/'] })).result)
    .toEqual({ version: 1, runs: [], observations: [], issues: [] });
});

it('accepts a new audit once, keeps other files and refuses conflicting records', async () => {
  const { bare } = fixture();
  const before = git(bare, 'rev-parse', 'HEAD:unrelated file');
  const request = batch('audit-1');
  const saved = await call('record', bare, request);
  expect(saved.result).toEqual({ recorded: true, revision: git(bare, 'rev-parse', 'HEAD') });
  expect((await call('record', bare, request)).result).toEqual({ recorded: false, revision: saved.result.revision });
  request.batch.observations[0].evidence = 'Different fact.';
  expect((await call('record', bare, request)).code).toBe(1);
  expect(git(bare, 'rev-parse', 'HEAD')).toBe(saved.result.revision);
  expect(git(bare, 'rev-parse', 'HEAD:unrelated file')).toBe(before);
  const response = await call('read', bare, { op: 'context', paths: ['db/table.sql'] });
  expect(response.result.runs).toEqual([]);
  expect(response.result.observations).toEqual([]);
});

it('preserves distinct concurrent appends and coalesces concurrent replay', async () => {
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

it('denies role escalation, malformed and oversized input, and paths outside the query protocol', async () => {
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
