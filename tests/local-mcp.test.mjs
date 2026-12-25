// `npm run local:mcp` (scripts/local/mcp.mjs): argument parsing, the normaliser, diffing,
// the smoke plan's coverage of the registry, step selection for --only, and probe judgement.
// Pure logic only; no stack, bundle or app is started. The smoke recipes are run offline
// against the contract fixtures and every input they build is checked by the registry.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INTEGRATION_OPERATION_NAMES, validateOperationInput } from '@cadence/core/integration';
import {
  addDays, applyClock, ASSUMED_ITEM_MINUTES, busyFromOccurrences, callRecord, chooseSmokeTimes, CLIENT_PREFIX, closestName, diffDocuments,
  diffNotes, diffValues, judgeProbe, judgeStep, labelOfTime, midnightWaitMs, minuteOfTime, MOVE_GAP_MINUTES, normalizeResult, outcomeNote,
  parseCallInput, parseMcpArgs, selectSteps, SMOKE_PLAN, SMOKE_PROVIDES, SMOKE_TIMES, smokeClock, smokeCoverage, smokeProbes, sortKeys,
  stableJson, staleBundleFiles, staleClientIds, stepLine, timeOfMinute, toolVerdict, unknownOnlyNames, zonedMs,
} from '../scripts/local/mcp.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const FIXTURES = join(REPO, 'tests', 'fixtures', 'integration', 'operations');
const fixtureOutput = (tool) => JSON.parse(readFileSync(join(FIXTURES, `${tool}.json`), 'utf8')).valid_outputs[0].value;
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

function usage(argv) {
  try { parseMcpArgs(argv); } catch (error) { return { message: error.message, exitCode: error.exitCode, fix: error.fix }; }
  return null;
}

describe('arguments', () => {
  it('parses each command with its options and positionals', () => {
    expect(parseMcpArgs(['list', '--json'])).toEqual({ command: 'list', options: { json: true }, positionals: [] });
    expect(parseMcpArgs(['call', 'get_timeline', '{"days":3}', '--account', 'mcp', '--via=route', '--raw'])).toEqual({
      command: 'call', options: { account: 'mcp', via: 'route', raw: true }, positionals: ['get_timeline', '{"days":3}'],
    });
    expect(parseMcpArgs(['call', 'get_account_context', '--now', '2026-12-09T15:00:00Z']).options.now).toBe('2026-12-09T15:00:00Z');
    expect(parseMcpArgs(['smoke', '--only', 'get_timeline, probes', '--keep-data']).options).toEqual({ only: ['get_timeline', 'probes'], 'keep-data': true });
    expect(parseMcpArgs(['diff', 'a', 'b']).positionals).toEqual(['a', 'b']);
  });

  it('treats no command as usage (exit 2) and help as help', () => {
    expect(parseMcpArgs([])).toEqual({ command: 'help', options: { missing: true }, positionals: [] });
    expect(parseMcpArgs(['--help']).command).toBe('help');
    expect(parseMcpArgs(['smoke', '--help']).options).toEqual({ help: true });
  });

  it('refuses bad usage with exit 2 and a help command as the fix', () => {
    for (const argv of [
      ['bogus'], ['call'], ['call', 'a', '{}', 'extra'], ['diff', 'one'], ['list', 'extra'], ['smoke', '--bogus'],
      ['call', 'x', '--via', 'http'], ['call', 'x', '--now', 'yesterday'], ['call', 'x', '--account', 'Not Valid'],
      ['call', 'x', '--scopes', 'admin'], ['call', 'x', '--account'], ['list', '--json=yes'], ['smoke', '--only', ','],
    ]) {
      const problem = usage(argv);
      expect(problem, argv.join(' ')).not.toBeNull();
      expect(problem.exitCode).toBe(2);
      expect(problem.fix).toMatch(/^npm run local:mcp -- /);
    }
  });

  it('refuses --now with the route, whose clock cannot be pinned', () => {
    expect(usage(['call', 'get_timeline', '--via', 'route', '--now', '2026-12-09T15:00:00Z']).message).toMatch(/real clock/);
  });

  it('reads the tool input as a JSON object, from text or @file', () => {
    expect(parseCallInput(undefined)).toEqual({});
    expect(parseCallInput('{"days":7}')).toEqual({ days: 7 });
    expect(parseCallInput('@input.json', { readFile: () => '{"query":"walk"}' })).toEqual({ query: 'walk' });
    for (const text of ['{bad', '[1]', 'null', '"text"']) expect(() => parseCallInput(text)).toThrow(expect.objectContaining({ exitCode: 2 }));
    expect(() => parseCallInput('@missing.json', { readFile: () => { throw new Error('ENOENT'); } })).toThrow(/Cannot read/);
  });
});

describe('normaliser', () => {
  it('numbers ids by first appearance and keeps references consistent', () => {
    const input = { behavior_id: A };
    const output = { behavior: { id: A, category: { id: B }, parent_behavior_id: null }, related: [`behavior:${A}`, C] };
    const normalized = normalizeResult({ input, output });
    expect(normalized.input.behavior_id).toBe('<id:1>');
    expect(normalized.output.behavior.id).toBe('<id:1>');
    expect(normalized.output.behavior.category.id).toBe('<id:2>');
    expect(normalized.output.related).toEqual(['behavior:<id:1>', '<id:3>']);
    expect(normalized.output.behavior.parent_behavior_id).toBeNull();
  });

  it('masks volatile fields and keeps null, so "is it set" still shows', () => {
    const normalized = normalizeResult({
      now: '2026-12-09T15:00:00Z', freshness: { as_of: '2026-12-09T15:00:01Z' }, revision: 'b1.2026-12-09T15:00:00Z',
      archived_at: null, completed_at: '2026-12-09T15:05:00Z', scheduled_for: '2026-12-09T14:00:00Z', retry_after_seconds: 30,
    });
    expect(normalized).toEqual({
      now: '<now>', freshness: { as_of: '<as_of>' }, revision: '<revision>', archived_at: null, completed_at: '<completed_at>',
      scheduled_for: '2026-12-09T14:00:00Z', retry_after_seconds: '<retry_after_seconds>',
    });
  });

  it('puts records in content order, so ties the database breaks by random id do not differ', () => {
    const served1 = { behaviors: [{ id: A, title: 'Walk' }, { id: B, title: 'Read' }], ids: [A, B] };
    const served2 = { behaviors: [{ id: C, title: 'Read' }, { id: A, title: 'Walk' }], ids: [A, C] };
    expect(normalizeResult(served1)).toEqual(normalizeResult(served2));
    expect(normalizeResult(served1).behaviors.map((item) => item.title)).toEqual(['Read', 'Walk']);
    // Lists of ids follow the numbering of the records they name.
    expect(normalizeResult(served2).ids).toEqual(['<id:1>', '<id:2>']);
  });

  it('normalises JSON held in a string, and is idempotent', () => {
    const value = { text: JSON.stringify({ id: A, updated_at: '2026-12-09T15:00:00Z' }), id: A };
    const once = normalizeResult(value);
    expect(JSON.parse(once.text)).toEqual({ id: '<id:1>', updated_at: '<updated_at>' });
    expect(normalizeResult(once)).toEqual(once);
  });

  it('writes stable JSON with sorted keys', () => {
    expect(stableJson({ b: 1, a: { d: 2, c: 3 } })).toBe('{\n  "a": {\n    "c": 3,\n    "d": 2\n  },\n  "b": 1\n}\n');
    expect(Object.keys(sortKeys({ z: 1, a: 2 }))).toEqual(['a', 'z']);
  });

  it('prints a call record normalised by default and as served with raw', () => {
    const reply = { tool: 'get_behavior', ok: true, outputValid: true, output: { behavior: { id: A, revision: 'b1.x' } } };
    expect(callRecord(reply, { behavior_id: A })).toEqual({
      input: { behavior_id: '<id:1>' }, ok: true, output: { behavior: { id: '<id:1>', revision: '<revision>' } }, outputValid: true, tool: 'get_behavior',
    });
    expect(callRecord(reply, { behavior_id: A }, { raw: true }).output.behavior.id).toBe(A);
    expect(callRecord({ tool: 'x', ok: false, outputValid: true, error: { code: 'not_found' } }, {})).toHaveProperty('error.code', 'not_found');
  });
});

describe('diff', () => {
  it('lists every difference by JSON path and ignores timings and run facts', () => {
    expect(diffValues({ a: 1, ms: 5, run: { via: 'route' } }, { a: 1, ms: 9, run: { via: 'executor' } })).toEqual([]);
    expect(diffValues({ a: [1, 2], b: { c: 'x' } }, { a: [1], b: { c: 'y' }, d: true })).toEqual([
      { path: '$.a[1]', a: 2, b: undefined }, { path: '$.b.c', a: 'x', b: 'y' }, { path: '$.d', a: undefined, b: true },
    ]);
  });

  it('compares folders after normalising both sides', () => {
    const raw = { 'get_behavior.json': { output: { behavior: { id: A, updated_at: '2026-12-09T15:00:00Z' } } } };
    const normalized = { 'get_behavior.json': { output: { behavior: { id: '<id:1>', updated_at: '<updated_at>' } } } };
    expect(diffDocuments(raw, normalized)).toEqual({ files: [{ name: 'get_behavior.json', state: 'same', differences: [] }], identical: true });
    const result = diffDocuments({ ...normalized, 'only.json': {} }, { 'get_behavior.json': { output: { behavior: { id: '<id:1>', updated_at: '<updated_at>', title: 'x' } } }, 'new.json': {} });
    expect(result.identical).toBe(false);
    expect(result.files.map((file) => [file.name, file.state])).toEqual([['get_behavior.json', 'differs'], ['new.json', 'only-b'], ['only.json', 'only-a']]);
  });
});

describe('smoke plan', () => {
  it('has a recipe for every tool in the registry and none for a tool it lacks', () => {
    expect(smokeCoverage([...INTEGRATION_OPERATION_NAMES])).toEqual({ missing: [], unknown: [] });
  });

  it('reports a tool the registry gains, so it cannot ship without a recipe', () => {
    expect(smokeCoverage([...INTEGRATION_OPERATION_NAMES, 'delete_everything']).missing).toEqual(['delete_everything']);
    expect(smokeCoverage(INTEGRATION_OPERATION_NAMES.filter((name) => name !== 'search')).unknown).toEqual(['search']);
  });

  it('does not count a cleanup step as coverage', () => {
    const plan = [{ id: 'x', tool: 'get_behavior', needs: [], cleanup: true }];
    expect(smokeCoverage(['get_behavior'], plan).missing).toEqual(['get_behavior']);
  });

  it('gives every step id a unique name and every need an earlier provider', () => {
    expect(new Set(SMOKE_PLAN.map((item) => item.id)).size).toBe(SMOKE_PLAN.length);
    SMOKE_PLAN.forEach((item, index) => {
      for (const need of item.needs) {
        const provider = SMOKE_PLAN.slice(0, index).some((earlier) => (SMOKE_PROVIDES[earlier.id] ?? []).includes(need));
        expect(provider, `${item.id} needs ${need}`).toBe(true);
      }
    });
  });

  it('builds schema-valid input for every recipe, and each save provides what it declares', () => {
    const state = { run: 'test1234' };
    const filler = (need) => (need === 'times' ? { start: '10:02', moveTo: '10:01' } : need === 'nowMinute' ? 600 : need === 'timezone' ? 'America/New_York' : need.endsWith('Revision') ? 'r1' : A);
    for (const item of SMOKE_PLAN) {
      for (const need of item.needs) if (state[need] === undefined || state[need] === null) state[need] = filler(need);
      const input = item.input(state);
      const checked = validateOperationInput(item.tool, input);
      expect(checked.ok, `${item.id}: ${JSON.stringify(checked.issues ?? [])}`).toBe(true);
      if (!item.save) continue;
      const before = { ...state };
      for (const name of SMOKE_PROVIDES[item.id] ?? []) delete before[name];
      const after = { ...before };
      item.save(fixtureOutput(item.tool), after);
      // Written, though possibly null (no day note today, no routine in the fixture's list): a later need then skips.
      for (const name of SMOKE_PROVIDES[item.id] ?? []) expect(after[name], `${item.id} provides ${name}`).not.toBeUndefined();
      Object.assign(state, after);
    }
  });

  it('selects prerequisite steps for --only, in plan order', () => {
    expect(selectSteps(['end_behavior']).map((item) => item.id)).toEqual(['context', 'day', 'create', 'restore', 'end']);
    expect(selectSteps(['update_occurrence_note']).map((item) => item.id)).toEqual(['context', 'day', 'create', 'occurrences', 'status', 'note']);
    expect(selectSteps(['revert_occurrence_move']).map((item) => item.id)).toEqual(['context', 'day', 'create', 'occurrences', 'get-occurrence', 'move', 'revert']);
    expect(selectSteps(['get_account_context', 'probes']).map((item) => item.id)).toEqual(['context']);
    expect(selectSteps([])).toHaveLength(SMOKE_PLAN.length);
  });

  it('names --only words that are neither tools nor extras', () => {
    expect(unknownOnlyNames(['search', 'apps', 'probes', 'show_day', 'show_needs_decision', 'preview_behavior', 'show_adherence', 'nope'], [...INTEGRATION_OPERATION_NAMES])).toEqual(['nope']);
  });

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-30', 3)).toBe('2027-01-02');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('verdicts', () => {
  it('passes a tool only when every one of its calls passed', () => {
    expect(toolVerdict([{ ok: true, outputValid: true }, { ok: true, outputValid: true }])).toEqual({ ok: true, calls: 2, outputValid: true });
    // One failing call of two fails the tool: create_behavior's opportunity variant, add_opportunity's mark_completed path.
    expect(toolVerdict([{ ok: false, outputValid: true }, { ok: true, outputValid: true }]).ok).toBe(false);
    expect(toolVerdict([{ ok: true, outputValid: false }, { ok: true, outputValid: true }])).toEqual({ ok: false, calls: 2, outputValid: false });
    expect(toolVerdict([{ ok: true, outputValid: false }]).ok).toBe(false);
    expect(toolVerdict([]).ok).toBe(false);
  });

  it('judges each recipe call: errors, invalid output, skips and refused writes fail', () => {
    const move = { id: 'move', tool: 'move_occurrence_for_day' };
    expect(judgeStep(move, { tool: move.tool, ok: true, outputValid: true, output: { outcome: 'moved', refusal: null } })).toBeNull();
    expect(judgeStep(move, { tool: move.tool, ok: true, outputValid: true, output: { outcome: 'refused', refusal: { reason: 'time_passed', message: 'That time has passed.' } } }))
      .toBe('refused (time_passed): That time has passed.');
    expect(judgeStep(move, { tool: move.tool, ok: false, outputValid: true, error: { code: 'not_found', message: 'No such Occurrence.' } })).toBe('error not_found: No such Occurrence.');
    expect(judgeStep(move, { tool: move.tool, ok: true, outputValid: false, output: {} })).toMatch(/does not match the move_occurrence_for_day schema/);
    expect(judgeStep(move, { tool: move.tool, ok: false, outputValid: false, skipped: true, error: { message: 'needs times from an earlier step' } })).toBe('skipped: needs times from an earlier step');
    // A step that declares the refusal it wants fails when the write is applied instead.
    const mustRefuse = { ...move, expect: 'refused' };
    expect(judgeStep(mustRefuse, { tool: move.tool, ok: true, outputValid: true, output: { outcome: 'refused', refusal: { reason: 'slot_taken' } } })).toBeNull();
    expect(judgeStep(mustRefuse, { tool: move.tool, ok: true, outputValid: true, output: { outcome: 'moved' } })).toMatch(/expected a refusal/);
    expect(stepLine(move, { ok: true, outputValid: true, ms: 7, output: { outcome: 'refused' } }, 'refused (time_passed): x')).toMatch(/^FAIL .*\[move\] refused \(time_passed\): x$/);
    expect(stepLine(move, { ok: true, outputValid: true, ms: 7, output: { outcome: 'moved' } }, null)).toMatch(/^ok {3}.*outcome=moved$/);
  });

  it('marks no plan step as a must-fail: every recipe write must be applied', () => {
    expect(SMOKE_PLAN.filter((item) => item.expect !== null).map((item) => item.id)).toEqual([]);
  });

  it('judges probes by error code, error schema, HTTP status and step-up challenge', () => {
    const [unknown, , readGrant, foreign] = smokeProbes({}, { behaviorId: A, occurrenceId: B });
    expect(judgeProbe(unknown, { ok: false, outputValid: true, error: { code: 'invalid_input' }, via: 'executor' })).toBeNull();
    expect(judgeProbe(unknown, { ok: true, outputValid: true, via: 'executor' })).toMatch(/succeeded/);
    expect(judgeProbe(foreign, { ok: false, outputValid: true, error: { code: 'internal_error' }, via: 'executor' })).toMatch(/expected not_found/);
    expect(judgeProbe(foreign, { ok: false, outputValid: false, error: { code: 'not_found' }, via: 'executor' })).toMatch(/error schema/);
    const refused = { ok: false, outputValid: true, error: { code: 'insufficient_scope' }, via: 'route' };
    expect(judgeProbe(readGrant, { ...refused, http: { status: 403, wwwAuthenticate: 'Bearer error="insufficient_scope", scope="cadence.read cadence.behaviors.write"' } })).toBeNull();
    expect(judgeProbe(readGrant, { ...refused, http: { status: 200, wwwAuthenticate: '' } })).toMatch(/HTTP 403/);
    expect(judgeProbe(readGrant, { ...refused, http: { status: 403, wwwAuthenticate: 'Bearer' } })).toMatch(/step-up/);
  });

  it('skips the foreign-id probes when no other account has data', () => {
    expect(smokeProbes({}, null).filter((probe) => probe.skip).map((probe) => probe.id)).toEqual(['foreign-behavior', 'foreign-occurrence']);
  });

  it('describes refusals and no-ops in the one-line report', () => {
    expect(outcomeNote({ outcome: 'refused', refusal: { reason: 'time_passed' } })).toBe('outcome=refused(time_passed)');
    expect(outcomeNote({ outcome: 'moved' })).toBe('outcome=moved');
    expect(outcomeNote({ changed: false })).toBe('changed=false');
    expect(outcomeNote({ behavior: {} })).toBe('');
  });
});

describe('cleanup', () => {
  it('sweeps only this tool\'s clients whose process is gone', () => {
    const alive = (pid) => pid === 100;
    expect(staleClientIds([`${CLIENT_PREFIX}100-abcd1234-full`, `${CLIENT_PREFIX}200-abcd1234-read`, 'dcr-write-225-x', 'cadence:agent:chat'], { alive }))
      .toEqual([`${CLIENT_PREFIX}200-abcd1234-read`]);
  });
});

describe('cleanup files', () => {
  it('sweeps only this tool\'s bundles whose process is gone', () => {
    const alive = (pid) => pid === 100;
    expect(staleBundleFiles(['mcp.100.abcd1234.mjs', 'mcp.200.abcd1234.mjs', 'seed.200.abcd1234.mjs', 'mcp.mjs', 'mcp.log'], { alive })).toEqual(['mcp.200.abcd1234.mjs']);
  });
});

describe('call', () => {
  it('suggests the registry tool a typo was meant to be', () => {
    expect(closestName('get_timline', [...INTEGRATION_OPERATION_NAMES])).toBe('get_timeline');
    expect(closestName('list_behavior', [...INTEGRATION_OPERATION_NAMES])).toBe('list_behaviors');
    expect(closestName('delete_everything_now', [...INTEGRATION_OPERATION_NAMES])).toBeNull();
  });
});

// The seeded day (scripts/local/seed-entry.ts): every Behavior's time today, worst case (all
// weekly and monthly ones fall on the day), the routine's three steps at 21:00, and the
// journal moved from 22:15 to 23:00. All Unresolved, so all block a move.
const SEED_DAY_STARTS = ['07:30', '09:30', '10:00', '12:15', '17:00', '18:15', '20:00', '21:00', '21:00', '21:00', '23:00'];
const seedBusy = () => {
  const counts = new Map();
  for (const time of SEED_DAY_STARTS) counts.set(minuteOfTime(time), (counts.get(minuteOfTime(time)) ?? 0) + 1);
  return [...counts].map(([start, count]) => ({ start, end: start + count * ASSUMED_ITEM_MINUTES }));
};

describe('smoke times', () => {
  it('converts between local times, labels and instants', () => {
    expect(minuteOfTime('23:41')).toBe(1421);
    expect(timeOfMinute(1421)).toBe('23:41');
    expect(labelOfTime('23:41')).toBe('11:41 PM');
    expect(labelOfTime('00:05')).toBe('12:05 AM');
    expect(labelOfTime('12:00')).toBe('12:00 PM');
    expect(new Date(zonedMs('2026-12-09', '23:41', 'America/New_York')).toISOString()).toBe('2026-12-10T04:41:00.000Z');
    // Summer time: four hours behind UTC, not five.
    expect(new Date(zonedMs('2026-07-01', '08:00', 'America/New_York')).toISOString()).toBe('2026-07-01T12:00:00.000Z');
  });

  it('reads busy intervals from today\'s Unresolved items, adding up a routine\'s steps', () => {
    const item = (time, status = 'unresolved', localDate = '2026-12-09', extra = {}) => ({
      local_date: localDate, status, scheduled_for: new Date(zonedMs(localDate, time, 'America/New_York')).toISOString(), effective_start_at: null,
      schedule: { kind: 'exact', start_time: time, end_time: null }, ...extra,
    });
    const busy = busyFromOccurrences([
      item('07:30'), item('21:00'), item('21:00'), item('21:00'), item('12:15', 'completed'), item('09:30', 'unresolved', '2026-12-08'),
      // Moved: its effective time counts, not its plan.
      item('22:15', 'unresolved', '2026-12-09', { effective_start_at: '2026-12-10T04:00:00Z' }),
      { local_date: '2026-12-09', status: 'unresolved', schedule: { kind: 'range', start_time: '13:00', end_time: '15:00' } },
    ], { today: '2026-12-09', timezone: 'America/New_York' });
    expect(busy).toEqual([
      { start: 450, end: 480 }, { start: 780, end: 900 }, { start: 1260, end: 1350 }, { start: 1380, end: 1410 },
    ]);
  });

  it('picks a free move target ahead of now at every minute of the day, and waits only in the last 3 minutes', () => {
    for (const busy of [seedBusy(), []]) {
      for (let now = 0; now < 24 * 60; now += 1) {
        const choice = chooseSmokeTimes({ nowMinute: now, busy });
        if (now >= 23 * 60 + 57) { expect(choice.wait, timeOfMinute(now)).toBe(true); continue; }
        expect(choice.wait, `${timeOfMinute(now)}: ${choice.reason}`).toBeUndefined();
        const move = minuteOfTime(choice.moveTo);
        const start = minuteOfTime(choice.start);
        expect(move, timeOfMinute(now)).toBeGreaterThanOrEqual(now + 2);
        expect(start).toBe(move + 1);
        expect(start).toBeLessThan(24 * 60);
        // Never a multiple of five, ends included: seeded, fixed and suggested times all are.
        for (const minute of [move, start, move + SMOKE_TIMES.lengthMinutes, start + SMOKE_TIMES.lengthMinutes]) expect(minute % 5).not.toBe(0);
        for (const block of busy) {
          const clear = move + SMOKE_TIMES.lengthMinutes <= block.start - MOVE_GAP_MINUTES || move >= block.end + MOVE_GAP_MINUTES;
          expect(clear, `${timeOfMinute(now)} -> ${choice.moveTo} vs ${timeOfMinute(block.start)}`).toBe(true);
        }
      }
    }
  });

  it('the old fixed 23:40 / 23:50 plan would fail late in the evening; the chosen times do not', () => {
    const late = chooseSmokeTimes({ nowMinute: minuteOfTime('23:45'), busy: seedBusy() });
    expect(minuteOfTime(late.moveTo)).toBeGreaterThan(minuteOfTime('23:46'));
    expect(chooseSmokeTimes({ nowMinute: minuteOfTime('22:22'), busy: seedBusy() })).toEqual({ start: '22:42', moveTo: '22:41' });
  });

  it('waits for the new day only when fewer than 5 minutes are left', () => {
    const at = (time) => zonedMs('2026-12-09', time, 'America/New_York');
    expect(midnightWaitMs(at('23:54'), 'America/New_York')).toBe(0);
    expect(midnightWaitMs(at('23:56'), 'America/New_York')).toBe(4 * 60_000 + 5_000);
    expect(midnightWaitMs(at('23:59') + 30_000, 'America/New_York')).toBe(30_000 + 5_000);
    expect(midnightWaitMs(at('00:00'), 'America/New_York')).toBe(0);
  });
});

/** One smoke's outputs at a given clock: a seeded item, the smoke Behavior moved, an opportunity logged now, and the Behavior ended now. */
function smokeRun({ today, nowIso, endIso, start, moveTo }) {
  const zone = 'America/New_York';
  const at = (date, time) => new Date(zonedMs(date, time, zone)).toISOString().replace('.000Z', 'Z');
  const local = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12: false });
  const nowLocal = local(nowIso);
  const endLocal = local(new Date(Date.parse(endIso) + 60_000).toISOString().replace(/:\d\d\.\d+Z$/, ':00Z'));
  const yesterday = addDays(today, -1);
  const ids = { behavior: A, occurrence: B, logged: C, seeded: '44444444-4444-4444-8444-444444444444' };
  const document = {
    tool: 'get_timeline',
    calls: [{
      step: 'timeline', input: { start_local_date: yesterday, end_local_date: today }, ok: true,
      output: {
        today_local_date: today, now: nowIso,
        days: [{ local_date: today, occurrences: [
          { id: ids.seeded, behavior_title: 'Morning walk', local_date: today, scheduled_for: at(today, '07:30'), schedule: { start_time: '07:30', label: '7:30 AM' } },
          { id: ids.occurrence, behavior_id: ids.behavior, behavior_title: 'Smoke check-in', local_date: today, scheduled_for: at(today, start),
            effective_start_at: at(today, moveTo), schedule: { start_time: start, label: labelOfTime(start) },
            move: { planned_start_at: at(today, start), start_at: at(today, moveTo), end_at: at(today, timeOfMinute(minuteOfTime(moveTo) + 5)) } },
          { id: ids.logged, behavior_title: 'Smoke stretch', local_date: today, scheduled_for: nowIso.replace(/:\d\d\.\d+Z$/, ':00Z'),
            schedule: { start_time: nowLocal, label: labelOfTime(nowLocal) } },
        ] }],
      },
    }, {
      step: 'end', input: { behavior_id: ids.behavior }, ok: true,
      output: { behavior: { id: ids.behavior, end_on: today, end_time: endLocal, schedule_summary: labelOfTime(start), schedules: [{ time_entries: [{ start_time: start }] }] } },
    }, {
      step: 'fetch', input: { id: `behavior:${ids.behavior}` }, ok: true,
      output: { text: JSON.stringify({ id: ids.behavior, start_time: start, created_on: yesterday }) },
    }],
  };
  const state = { today, timezone: zone, startedAt: nowIso, times: { start, moveTo }, loggedOccurrenceId: ids.logged, behaviorId: ids.behavior };
  return { document, clock: smokeClock(state, endIso) };
}

describe('normalising a smoke run against its clock', () => {
  const runA = smokeRun({ today: '2026-12-09', nowIso: '2026-12-10T03:04:10.000Z', endIso: '2026-12-10T03:04:13.000Z', start: '22:42', moveTo: '22:41' });
  const normalA = normalizeResult(runA.document, { clock: runA.clock });

  it('replaces the chosen times, "now" times and dates with tokens', () => {
    const [timeline, end, fetched] = normalA.calls;
    const byTitle = (title) => timeline.output.days[0].occurrences.find((item) => item.behavior_title === title);
    const [seeded, smoke, logged] = ['Morning walk', 'Smoke check-in', 'Smoke stretch'].map(byTitle);
    expect(timeline.input).toEqual({ start_local_date: '<today-1>', end_local_date: '<today>' });
    expect(seeded).toMatchObject({ local_date: '<today>', scheduled_for: '<today>T12:30:00Z', schedule: { start_time: '07:30', label: '7:30 AM' } });
    expect(smoke).toMatchObject({ scheduled_for: '<smoke_start>', effective_start_at: '<smoke_move_to>', schedule: { start_time: '<smoke_start>', label: '<smoke_start>' },
      move: { planned_start_at: '<smoke_start>', start_at: '<smoke_move_to>', end_at: '<smoke_move_to_end>' } });
    expect(logged).toMatchObject({ scheduled_for: '<now>', schedule: { start_time: '<now>', label: '<now>' } });
    expect(end.output.behavior).toMatchObject({ end_on: '<today>', end_time: '<now>', schedule_summary: '<smoke_start>' });
    expect(JSON.parse(fetched.output.text)).toMatchObject({ start_time: '<smoke_start>', created_on: '<today-1>' });
  });

  it('makes runs a minute apart, at another hour or on another day compare equal', () => {
    for (const other of [
      smokeRun({ today: '2026-12-09', nowIso: '2026-12-10T03:05:58.000Z', endIso: '2026-12-10T03:06:01.000Z', start: '22:42', moveTo: '22:41' }),
      smokeRun({ today: '2026-12-09', nowIso: '2026-12-09T15:00:00.000Z', endIso: '2026-12-09T15:00:04.000Z', start: '10:03', moveTo: '10:02' }),
      smokeRun({ today: '2026-12-11', nowIso: '2026-12-11T14:10:00.000Z', endIso: '2026-12-11T14:10:03.000Z', start: '09:13', moveTo: '09:12' }),
    ]) {
      expect(diffValues(normalA, normalizeResult(other.document, { clock: other.clock }))).toEqual([]);
    }
  });

  it('keeps real regressions visible', () => {
    const broken = smokeRun({ today: '2026-12-11', nowIso: '2026-12-11T14:10:00.000Z', endIso: '2026-12-11T14:10:03.000Z', start: '09:13', moveTo: '09:12' });
    // A seeded item at the wrong time, a date off by one, an end that is not now, a move that did not land.
    const [seeded, smoke] = broken.document.calls[0].output.days[0].occurrences;
    seeded.schedule.start_time = '07:45';
    broken.document.calls[1].output.behavior.end_on = '2026-12-12';
    broken.document.calls[1].output.behavior.end_time = '23:59';
    smoke.effective_start_at = smoke.scheduled_for;
    const paths = diffValues(normalA, normalizeResult(broken.document, { clock: broken.clock })).map((difference) => difference.path);
    expect(paths).toEqual(expect.arrayContaining([
      expect.stringMatching(/occurrences\[\d\]\.schedule\.start_time$/), '$.calls[1].output.behavior.end_on', '$.calls[1].output.behavior.end_time',
      expect.stringMatching(/occurrences\[\d\]\.effective_start_at$/),
    ]));
  });

  it('only treats times as "now" inside the records the clock names', () => {
    const clock = { ...runA.clock, nowScopes: {} };
    const seededAtNow = { id: A, schedule: { start_time: '22:04' }, scheduled_for: '2026-12-10T03:04:00Z' };
    expect(applyClock(seededAtNow, clock)).toEqual({ id: A, schedule: { start_time: '22:04' }, scheduled_for: '<today+1>T03:04:00Z' });
    expect(applyClock(seededAtNow, { ...clock, nowScopes: { [A]: ['schedule'] } }).schedule.start_time).toBe('<now>');
  });

  it('is idempotent, so diff can normalise a smoke file again', () => {
    expect(normalizeResult(normalA)).toEqual(normalA);
  });

  it('records the served order separately from the normalised content', () => {
    const served = { list: [{ id: A, title: 'Walk' }, { id: B, title: 'Read' }] };
    const swapped = { list: [{ id: B, title: 'Read' }, { id: A, title: 'Walk' }] };
    expect(normalizeResult(served)).toEqual(normalizeResult(swapped));
    expect(normalizeResult(served, { keepOrder: true })).not.toEqual(normalizeResult(swapped, { keepOrder: true }));
  });
});

describe('diff notes', () => {
  const summary = (today, weekday, servedOrder) => ({ run: { clock: { today }, weekday, servedOrder } });
  it('says when the runs were on different days, and which equal files were served in another order', () => {
    expect(diffNotes(summary('2026-12-09', 3, { a: '1' }), summary('2026-12-09', 3, { a: '1' }))).toEqual([]);
    const notes = diffNotes(summary('2026-12-09', 3, { a: '1', b: '2' }), summary('2026-12-10', 4, { a: '9', b: '3' }), new Set(['a.json']));
    expect(notes[0]).toMatch(/A ran on Wed 2026-12-09 and B on Thu 2026-12-10/);
    expect(notes[1]).toMatch(/1 file\(s\) .* different order: a\./);
    expect(diffNotes(undefined, undefined)).toEqual([]);
  });
});
