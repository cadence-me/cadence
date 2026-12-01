import { expect, it } from 'vitest';
import { appendAudit, contextForPaths, validateHistory } from '../.agentic/security/history.mjs';

const issue = (id, paths) => ({
  id, paths, title: 'Synthetic control', control: 'Review the input.',
  status: 'deferred', authority: 'owner', decision: 'Revisit after the pilot.', references: [],
});
const run = id => ({
  id, source: 'synthetic', revision: 'a'.repeat(40), scope: 'Fixture source',
  observedAt: '2024-02-29T12:30:45Z',
});
const observations = [{
  id: 'first-note', issueId: 'first', runId: 'review', revalidationRunId: 'recheck',
  title: 'Synthetic observation', originalSeverity: 'high', severity: 'medium', verdict: 'true-positive',
  evidence: 'The reviewer inspected the fixture.', recommendation: 'Enforce the control.',
}];
const issues = [issue('first', ['app/synthetic/[id]/route.ts', 'lib/check/']), issue('second', ['lib/checker'])];
const runs = [run('review'), run('recheck'), run('independent')];
const history = { version: 1, issues, runs, observations };

it('projects a literal file or overlapping directory and includes both provenance runs', () => {
  const firstOnly = { version: 1, issues: [issues[0]], runs: runs.slice(0, 2), observations };
  for (const path of ['app/synthetic/[id]/route.ts', 'app/synthetic/', 'app/synthetic', 'lib/check', 'lib/check/', 'lib/check/child.ts']) {
    expect(contextForPaths(history, [path])).toEqual(firstOnly);
  }
  expect(contextForPaths(history, ['lib/checker/child.ts'])).toEqual({
    version: 1, issues: [issues[1]], runs: [], observations: [],
  });
  expect(contextForPaths(history, [])).toEqual(history);
});

it('appends evidence without changing an owner decision or replacing an existing record', () => {
  const empty = { version: 1, issues, runs: [], observations: [] };
  const batch = { runs, observations };
  const before = structuredClone(empty);
  const result = appendAudit(empty, batch);
  expect(empty).toEqual(before);
  expect(result.issues).toEqual(before.issues);
  expect(result).toEqual(history);
  expect(appendAudit(result, structuredClone(batch))).toBe(result);
  expect(() => appendAudit(result, { runs: [{ ...runs[0], scope: 'Rewritten' }], observations: [] })).toThrow(/conflict/);
  expect(() => appendAudit(result, { ...batch, issues: [] })).toThrow(/unknown field/);
  expect(() => appendAudit(result, { runs: [], observations: [{ ...observations[0], decision: 'Approved' }] }))
    .toThrow(/unknown field/);
});

it('rejects dangling issue, producing-run and revalidation-run references', () => {
  for (const key of ['issueId', 'runId', 'revalidationRunId']) {
    const broken = { ...history, observations: [{ ...observations[0], [key]: 'absent' }] };
    expect(() => validateHistory(broken)).toThrow(new RegExp(key));
  }
});

it('rejects unsafe stored paths and queries', () => {
  for (const path of ['../outside', '/outside', 'lib/**', 'lib/[a-z].ts', 'lib/check/\nchild', 'lib//child']) {
    expect(() => contextForPaths(history, [path])).toThrow();
    expect(() => validateHistory({ ...history, issues: [issue('first', [path])] })).toThrow();
  }
});

it('requires an actual UTC timestamp at seconds or milliseconds precision', () => {
  const withTime = observedAt => ({ ...history, runs: [{ ...runs[0], observedAt }, ...runs.slice(1)] });
  expect(validateHistory(withTime('2024-02-29T12:30:45.678Z')).runs[0].observedAt).toBe('2024-02-29T12:30:45.678Z');
  for (const date of ['2025-02-29T12:30:45Z', '2024-02-29T24:00:00Z', '2024-02-29T12:30:45-05:00', '2024-02-29']) {
    expect(() => validateHistory(withTime(date))).toThrow(/observedAt/);
  }
});

it('bounds individual batches and permits an identical replay at the history limit', () => {
  const empty = { ...history, observations: [], runs: [] };
  const full = { ...empty, runs: Array.from({ length: 4096 }, (_, i) => run(`r${i}`)) };
  expect(() => appendAudit(empty, { runs: full.runs.slice(0, 65), observations: [] })).toThrow(/audit.runs.*64/);
  expect(() => appendAudit(empty, { runs: [], observations: Array(1025).fill(observations[0]) }))
    .toThrow(/audit.observations.*1024/);
  expect(appendAudit(full, { runs: [full.runs[0]], observations: [] })).toBe(full);
  expect(() => appendAudit(full, { runs: [run('new')], observations: [] })).toThrow(/history full/);
  expect(() => appendAudit(empty, { runs: [], observations })).toThrow(/audit.observations\[0\].runId: unknown run/);
});
