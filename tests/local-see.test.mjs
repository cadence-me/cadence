// `npm run local:see` (scripts/local/see.mjs) and its dev-server manager
// (scripts/local/app.mjs): argument parsing, route slugs, the noise allowlist, the exit
// verdict, the --script expect, the dev server's minimal environment, port picking, the
// restore of files `next dev` rewrites, the recorded server's identity and the dotenv
// key-name signature. Pure logic only; no stack, Next or Chrome.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import {
  appPaths, BASE_ENV_NAMES, busyPortsFix, dotenvSignature, envFingerprint, isNextDevCommand, looksLikeNextDevRewrite, minimalBaseEnv,
  parseAnotherServer, parseNextDevLock, pickPort, preferredPort, restorePlan, restoreRewritten, sameServer, stripNextManagedBlocks,
} from '../scripts/local/app.mjs';
import { buildLocalAppEnv, safeBaseEnv } from '../scripts/local/env.mjs';
import {
  classifyEntries, consoleEntry, createExpect, DESKTOP_VIEWPORT, isDocumentEcho, KNOWN_NOISE, KNOWN_PRODUCT_ISSUES, knownProductIssues,
  MOBILE_VIEWPORT, normalizeRoute, outputDir, parseSeeArgs, redirectedToLogin, routeSlug, serverProblems, verdict,
} from '../scripts/local/see.mjs';
import { statePaths } from '../scripts/local/state.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const SEE = join(REPO, 'scripts', 'local', 'see.mjs');
const temporary = [];
afterEach(() => { while (temporary.length > 0) rmSync(temporary.pop(), { recursive: true, force: true }); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), 'cadence-local-see-')); temporary.push(dir); return dir; };

const sha256 = (text) => createHash('sha256').update(text).digest('hex');

const STACK = {
  projectId: 'habit-tracking-app', apiUrl: 'http://127.0.0.1:55321', dbUrl: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres',
  dbPort: '55322', mailpitUrl: 'http://127.0.0.1:55324', publishableKey: 'sb_publishable_local', serviceRoleKey: 'local-service-key',
  signingKeysJson: '[{"kty":"EC"}]', signingKeyId: 'kid', workdir: '/tmp/work', dbContainer: 'supabase_db_habit-tracking-app',
};

describe('local:see arguments', () => {
  it('defaults to the main account, a desktop viewport and no output folder', () => {
    expect(parseSeeArgs(['/timeline'])).toEqual({
      route: '/timeline', account: 'main', viewport: { ...DESKTOP_VIEWPORT, mobile: false }, out: null, wait: null, script: null, keep: false, fullPage: false,
      waitTimeoutMs: 30_000, navTimeoutMs: 180_000,
    });
  });

  it('reads every option', () => {
    const options = parseSeeArgs(['/settings', '--account', 'see', '--width', '1280', '--height', '720', '--out', 'shots', '--wait', 'main', '--script', 'x.mjs', '--keep', '--full-page']);
    expect(options).toMatchObject({ route: '/settings', account: 'see', viewport: { width: 1280, height: 720, mobile: false }, out: 'shots', wait: 'main', script: 'x.mjs', keep: true, fullPage: true });
    expect(parseSeeArgs(['/timeline', '--mobile']).viewport).toEqual({ ...MOBILE_VIEWPORT, mobile: true });
    expect(parseSeeArgs(['/design-system?preview=timeline-sub-behaviors', '--account', 'none']).account).toBe('none');
    expect(parseSeeArgs(['/timeline', '--wait', 'main', '--wait-timeout', '5', '--nav-timeout', '60'])).toMatchObject({ waitTimeoutMs: 5_000, navTimeoutMs: 60_000 });
  });

  it('accepts --help and a bare --stop', () => {
    expect(parseSeeArgs(['--help'])).toEqual({ help: true });
    expect(parseSeeArgs(['-h'])).toEqual({ help: true });
    expect(parseSeeArgs(['--stop'])).toEqual({ stop: true });
  });

  it.each([
    [[], /Name a route/],
    [['/a', '/b'], /One route at a time/],
    [['timeline'], /starts with "\/"/],
    [['https://cadence.example/timeline'], /Pass a path/],
    [['//evil.example/x'], /Pass a path/],
    [['/timeline', '--bogus'], /Unknown option/],
    [['/timeline', '--mobile', '--width', '500'], /--mobile sets the viewport/],
    [['/timeline', '--width', '50'], /--width must be/],
    [['/timeline', '--height', '12.5'], /--height must be/],
    [['/timeline', '--account', 'Main!'], /account slug/],
    [['/timeline', '--script', 'notes.txt'], /--script must be/],
    [['/timeline', '--wait', ' '], /--wait needs/],
    [['--stop', '/timeline'], /--stop takes no other/],
    [['--stop', '--keep'], /--stop takes no other/],
    [['/timeline', '--wait-timeout', '5'], /--wait-timeout needs --wait/],
    [['/timeline', '--wait', 'main', '--wait-timeout', '0'], /--wait-timeout must be a number of seconds from 1 to 600/],
    [['/timeline', '--nav-timeout', 'soon'], /--nav-timeout must be a number of seconds from 5 to 900/],
  ])('refuses %j with exit 2', (argv, message) => {
    let error = null;
    try { parseSeeArgs(argv); } catch (caught) { error = caught; }
    expect(error?.message).toMatch(message);
    expect(error?.exitCode).toBe(2);
    expect(error?.fix).toBeTruthy();
  });

  it('normalizes a route and keeps its query', () => {
    expect(normalizeRoute('/timeline')).toBe('/timeline');
    expect(normalizeRoute(' /design-system?preview=advisor&state=none ')).toBe('/design-system?preview=advisor&state=none');
    expect(normalizeRoute('/a/../timeline')).toBe('/timeline');
  });
});

describe('route slugs and output folders', () => {
  it('turns a route into a folder name', () => {
    expect(routeSlug('/timeline')).toBe('timeline');
    expect(routeSlug('/')).toBe('root');
    expect(routeSlug('/design-system?preview=timeline-sub-behaviors')).toBe('design-system-preview-timeline-sub-behaviors');
    expect(routeSlug('/Settings/Profile/')).toBe('settings-profile');
    expect(routeSlug(`/${'a'.repeat(200)}`)).toHaveLength(80);
  });

  it('adds the viewport and a non-main account so runs do not overwrite each other', () => {
    expect(routeSlug('/timeline', { ...MOBILE_VIEWPORT, mobile: true })).toBe('timeline--mobile');
    expect(routeSlug('/timeline', { width: 1280, height: 720, mobile: false })).toBe('timeline--1280x720');
    expect(routeSlug('/timeline', { ...DESKTOP_VIEWPORT, mobile: false }, 'see')).toBe('timeline--see');
    expect(routeSlug('/timeline', { ...MOBILE_VIEWPORT, mobile: true }, 'none')).toBe('timeline--mobile--none');
  });

  it('writes under the worktree by default and resolves --out against the caller', () => {
    const viewport = { ...DESKTOP_VIEWPORT, mobile: false };
    expect(outputDir({ out: null, route: '/timeline', viewport, worktreeDir: '/w/.local/cadence-local', cwd: '/elsewhere' })).toBe('/w/.local/cadence-local/see/timeline');
    expect(outputDir({ out: 'shots', route: '/timeline', viewport, worktreeDir: '/w', cwd: '/home/me' })).toBe('/home/me/shots');
    expect(outputDir({ out: '/abs', route: '/timeline', viewport, worktreeDir: '/w', cwd: '/home/me' })).toBe('/abs');
  });
});

describe('noise allowlist', () => {
  const chatOff = '{"alert":{"code":"chat_off","text":"Chat is off. Turn it on in Settings."}}';

  it('allowlists only the known noise of a clean signed-in load', () => {
    const entries = [
      { kind: 'network', type: 'httpError', status: 403, url: 'http://localhost:3141/api/advisor/chat/conversations', body: chatOff },
      { kind: 'network', type: 'httpError', status: 403, url: 'http://localhost:3141/api/advisor/chat/starters', body: chatOff },
      consoleEntry({ type: 'error', text: 'Failed to load resource: the server responded with a status of 403 (Forbidden)', location: 'http://localhost:3141/api/advisor/chat/conversations:0' }),
      { kind: 'network', type: 'failed', resourceType: 'fetch', url: 'http://localhost:3141/api/advisor/tips/next', error: 'net::ERR_ABORTED' },
    ];
    const { unexpected, allowlisted } = classifyEntries(entries);
    expect(unexpected).toEqual([]);
    expect(allowlisted.map((entry) => entry.noise)).toEqual(['chat-off', 'chat-off', 'chat-off-console', 'aborted-fetch']);
  });

  it("allowlists only Next's dev overlay font when it is cancelled, not the app's fonts", () => {
    const font = { kind: 'network', type: 'failed', resourceType: 'font', url: 'http://localhost:3141/__nextjs_font/geist-latin.woff2', error: 'net::ERR_ABORTED' };
    expect(classifyEntries([font]).allowlisted.map((entry) => entry.noise)).toEqual(['next-devtools-font']);
    expect(classifyEntries([{ ...font, url: 'http://localhost:3141/_next/static/media/48eea41d8317494f-s.woff2' }]).unexpected).toHaveLength(1);
    expect(classifyEntries([{ ...font, error: 'net::ERR_CONNECTION_REFUSED' }]).unexpected).toHaveLength(1);
    expect(classifyEntries([{ ...font, resourceType: 'script' }]).unexpected).toHaveLength(1);
  });

  it('reports anything else as a finding', () => {
    const entries = [
      { kind: 'network', type: 'httpError', status: 403, url: 'http://localhost:3141/api/advisor/chat/conversations', body: '{"alert":{"code":"unauthorized"}}' },
      { kind: 'network', type: 'httpError', status: 500, url: 'http://localhost:3141/api/advisor/chat/conversations', body: chatOff },
      { kind: 'network', type: 'httpError', status: 403, url: 'http://localhost:3141/api/export/json', body: chatOff },
      { kind: 'network', type: 'failed', resourceType: 'script', url: 'http://localhost:3141/_next/static/chunks/app.js', error: 'net::ERR_ABORTED' },
      { kind: 'network', type: 'failed', resourceType: 'fetch', url: 'http://localhost:3141/api/x', error: 'net::ERR_CONNECTION_REFUSED' },
      consoleEntry({ type: 'error', text: 'Failed to load resource: the server responded with a status of 403 (Forbidden)', location: 'http://localhost:3141/api/behaviors:0' }),
      consoleEntry({ type: 'error', text: 'Hydration failed because the server rendered HTML did not match' }),
      consoleEntry({ type: 'pageerror', text: 'TypeError: x is undefined' }),
      { kind: 'server', text: '⨯ Error: boom' },
    ];
    const { unexpected, allowlisted } = classifyEntries(entries);
    expect(allowlisted).toEqual([]);
    expect(unexpected).toHaveLength(entries.length);
  });

  it('names a source for every rule, and every product issue it points to exists', () => {
    for (const rule of KNOWN_NOISE) {
      expect(rule.id).toMatch(/^[a-z-]+$/);
      expect(['console', 'network', 'server']).toContain(rule.kind);
      if (rule.productIssue) expect(KNOWN_PRODUCT_ISSUES[rule.productIssue]?.summary).toBeTruthy();
    }
  });

  it('records the visible product issue behind chat_off noise instead of hiding it', () => {
    const { allowlisted } = classifyEntries([
      { kind: 'network', type: 'httpError', status: 403, url: 'http://localhost:3141/api/advisor/chat/conversations', body: chatOff },
      consoleEntry({ type: 'error', text: 'Failed to load resource: the server responded with a status of 403 (Forbidden)', location: 'http://localhost:3141/api/advisor/chat/conversations:0' }),
      { kind: 'network', type: 'failed', resourceType: 'fetch', url: 'http://localhost:3141/api/advisor/tips/next', error: 'net::ERR_ABORTED' },
    ]);
    const issues = knownProductIssues(allowlisted, { shownTexts: ['Could not load recent chats.'] });
    expect(issues).toEqual([{ id: 'chat-off-recents', summary: expect.stringContaining('Could not load recent chats.'), entries: 2, visible: true }]);
    expect(knownProductIssues(allowlisted, { shownTexts: [] })[0].visible).toBe(false);
    expect(knownProductIssues(allowlisted)[0].visible).toBeNull();
    expect(knownProductIssues(allowlisted.filter((entry) => entry.noise === 'aborted-fetch'))).toEqual([]);
  });

  it("drops Chrome's echo of a main-frame document already counted as status", () => {
    const documents = new Set(['http://localhost:3141/nope']);
    expect(isDocumentEcho(consoleEntry({ type: 'error', text: 'Failed to load resource: the server responded with a status of 404 (Not Found)', location: 'http://localhost:3141/nope:0' }), documents)).toBe(true);
    expect(isDocumentEcho(consoleEntry({ type: 'error', text: 'Failed to load resource: 404', location: 'http://localhost:3141/api/x:0' }), documents)).toBe(false);
    expect(isDocumentEcho(consoleEntry({ type: 'error', text: 'Something else', location: 'http://localhost:3141/nope:0' }), documents)).toBe(false);
  });

  it('finds problems in the next dev log and ignores ordinary request lines', () => {
    const log = [
      ' GET /timeline 200 in 1512ms',
      '\u001b[31m⨯\u001b[39m Error: The destination stream errored while writing data.',
      '    at Object.write (file.js:1:1)',
      ' ✓ Compiled /timeline in 900ms',
      'Unhandled Rejection: oops',
    ].join('\n');
    expect(serverProblems(log).map((entry) => entry.text)).toEqual(['⨯ Error: The destination stream errored while writing data.', 'Unhandled Rejection: oops']);
    expect(serverProblems('')).toEqual([]);
  });
});

describe('verdict', () => {
  it('passes a signed-in render without findings', () => {
    expect(verdict({ status: 200, loginRedirect: false, waitFailed: null, scriptError: null, unexpected: [] })).toEqual({ exitCode: 0, reasons: [] });
  });

  it('fails on each kind of problem and says which', () => {
    const base = { status: 200, loginRedirect: false, waitFailed: null, scriptError: null, unexpected: [] };
    expect(verdict({ ...base, status: 404 }).reasons).toEqual(['the route answered 404']);
    expect(verdict({ ...base, status: null }).reasons).toEqual(['the page did not load']);
    expect(verdict({ ...base, loginRedirect: true }).reasons[0]).toMatch(/redirected to \/login/);
    expect(verdict({ ...base, waitFailed: 'main' }).reasons[0]).toMatch(/--wait selector/);
    expect(verdict({ ...base, scriptError: 'Error: nope\n  at x' }).reasons).toEqual(['--script failed: Error: nope']);
    expect(verdict({ ...base, unexpected: [{ kind: 'console' }] }).exitCode).toBe(1);
  });

  it('knows a login redirect from a visit to /login', () => {
    expect(redirectedToLogin('/timeline', 'http://localhost:3141/login?next=%2Ftimeline')).toBe(true);
    expect(redirectedToLogin('/login', 'http://localhost:3141/login')).toBe(false);
    expect(redirectedToLogin('/timeline', 'http://localhost:3141/timeline')).toBe(false);
    expect(redirectedToLogin('/timeline', 'about:blank')).toBe(false);
  });
});

describe('expect for --script', () => {
  const expectFn = createExpect();

  it('checks values and negations', () => {
    expect(() => expectFn('completed').toBe('completed')).not.toThrow();
    expect(() => expectFn('default').toBe('completed')).toThrow('expected "default" to be "completed"');
    expect(() => expectFn('default').not.toBe('completed')).not.toThrow();
    expect(() => expectFn('completed').not.toBe('completed')).toThrow('not to be');
    expect(() => expectFn({ a: [1] }).toEqual({ a: [1] })).not.toThrow();
    expect(() => expectFn([1, 2]).toContain(3)).toThrow();
    expect(() => expectFn('7:30 AM').toMatch(/AM$/)).not.toThrow();
    expect(() => expectFn(3).toBeGreaterThan(5)).toThrow();
  });

  it('polls until a value matches or times out', async () => {
    let calls = 0;
    await expectFn.poll(() => { calls += 1; return calls >= 3 ? 'done' : 'pending'; }, { timeout: 2_000, interval: 5 }).toBe('done');
    expect(calls).toBe(3);
    await expect(expectFn.poll(() => 'pending', { timeout: 50, interval: 5 }).toBe('done')).rejects.toThrow('after 50 ms');
  });

  it('retries locator assertions against a page-like object', async () => {
    let tone = 'default';
    const locator = {
      waitFor: async () => {}, count: async () => 1, first: () => locator, isVisible: async () => true,
      getAttribute: async () => tone, innerText: async () => ' Completed ', toString: () => 'locator(row)',
    };
    setTimeout(() => { tone = 'completed'; }, 30);
    await expectFn(locator).toHaveAttribute('data-visual-tone', 'completed', { timeout: 2_000 });
    await expectFn(locator).toHaveText('Completed');
    await expectFn(locator).toContainText(/Compl/);
    await expectFn(locator).toHaveCount(1);
    await expect(expectFn(locator).not.toBeVisible({ timeout: 50 })).rejects.toThrow('locator(row) not to be visible');
  });
});

describe('dev server environment', () => {
  it('keeps only PATH, HOME, TERM, TMPDIR, LANG, LC_ALL and NODE_* (not NODE_ENV, not NODE_OPTIONS)', () => {
    const base = minimalBaseEnv({
      PATH: '/bin', HOME: '/home/me', TERM: 'xterm', LANG: 'C.UTF-8', NODE_OPTIONS: '--require dotenv/config', NODE_ENV: 'production',
      NODE_EXTRA_CA_CERTS: '/etc/ca.pem', DOTENV_CONFIG_PATH: '.env.local',
      OPENAI_API_KEY: 'sk-real', NEXT_PUBLIC_SUPABASE_URL: 'https://hosted.supabase.co', CLAUDECODE: '1', SSH_AUTH_SOCK: '/tmp/agent', UNDEFINED: undefined,
    });
    expect(base).toEqual({ PATH: '/bin', HOME: '/home/me', TERM: 'xterm', LANG: 'C.UTF-8', NODE_EXTRA_CA_CERTS: '/etc/ca.pem' });
    expect(BASE_ENV_NAMES).toEqual(['PATH', 'HOME', 'TERM', 'TMPDIR', 'LANG', 'LC_ALL']);
  });

  it('gives next dev nothing from the caller but the allowlist, and blanks every dotenv name', () => {
    const caller = { PATH: '/bin', HOME: '/h', NODE_AUTH_TOKEN: 'npm-secret', AWS_SECRET_ACCESS_KEY: 'x', GITHUB_TOKEN: 'y', FOO_URL: 'https://remote.example' };
    const env = buildLocalAppEnv({
      dotenvLocalKeyNames: ['OPENAI_API_KEY', 'SEQUENZY_API_KEY', 'NEXT_PUBLIC_SUPABASE_URL'], dotenvExampleKeyNames: ['GEOAPIFY_API_KEY'],
      stack: STACK, port: 3141, baseEnv: safeBaseEnv(minimalBaseEnv(caller)),
    });
    expect(env.PATH).toBe('/bin');
    for (const name of ['NODE_AUTH_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'GITHUB_TOKEN', 'FOO_URL']) expect(env).not.toHaveProperty(name);
    expect(env.OPENAI_API_KEY).toBe('');
    expect(env.SEQUENZY_API_KEY).toBe('');
    expect(env.GEOAPIFY_API_KEY).toBe('');
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:55321');
    expect(env.NEXT_PUBLIC_SITE_URL).toBe('http://localhost:3141');
    expect(env.NODE_ENV).toBe('development');
  });

  it('signs the dotenv key names, not their values, so only a new name forces a restart', () => {
    const start = { dotenvLocalKeyNames: ['B_KEY', 'A_KEY'], dotenvExampleKeyNames: ['A_KEY', 'C_KEY'], files: ['.env.local'] };
    const signature = dotenvSignature(start);
    expect(signature).toMatch(/^[0-9a-f]{64}$/);
    expect(dotenvSignature({ dotenvLocalKeyNames: ['A_KEY', 'B_KEY'], dotenvExampleKeyNames: ['C_KEY'], files: ['.env.local'] })).toBe(signature);
    expect(dotenvSignature({ ...start, dotenvLocalKeyNames: [...start.dotenvLocalKeyNames, 'NEW_PAID_PROVIDER_KEY'] })).not.toBe(signature);
    expect(dotenvSignature({ ...start, files: ['.env.local', '.env.development'] })).not.toBe(signature);
  });

  it('fingerprints an environment by value, independent of key order', () => {
    expect(envFingerprint({ A: '1', B: '2' })).toBe(envFingerprint({ B: '2', A: '1' }));
    expect(envFingerprint({ A: '1' })).not.toBe(envFingerprint({ A: '2' }));
    expect(envFingerprint({ A: '1' })).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('port picking', () => {
  it('returns the first free port from the start, wrapping around the range', async () => {
    const busy = new Set([3100, 3101, 3150]);
    const probed = [];
    const probe = async (port) => { probed.push(port); return !busy.has(port); };
    expect(await pickPort({ probe, first: 3100, last: 3199 })).toBe(3102);
    expect(await pickPort({ probe, first: 3100, last: 3199, start: 3150 })).toBe(3151);
    probed.length = 0;
    expect(await pickPort({ probe: async (port) => { probed.push(port); return port === 3100; }, first: 3100, last: 3103, start: 3102 })).toBe(3100);
    expect(probed).toEqual([3102, 3103, 3100]);
  });

  it('skips excluded ports and fails with exit 2 when the range is full', async () => {
    expect(await pickPort({ probe: async () => true, first: 3100, last: 3102, exclude: [3100] })).toBe(3101);
    await expect(pickPort({ probe: async () => false, first: 3100, last: 3101 })).rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining('No free port in 3100-3101') });
  });

  it('suggests a command that exists on macOS and Linux when the range is full', async () => {
    const error = await pickPort({ probe: async () => false, first: 3100, last: 3101 }).catch((caught) => caught);
    expect(error.fix).toBe(busyPortsFix({ first: 3100, last: 3101 }));
    expect(error.fix).toMatch(/^lsof -nP -iTCP:3100-3101 -sTCP:LISTEN/);
    expect(error.fix).not.toMatch(/\bss\b/);
  });

  it('spreads worktrees over the range deterministically', () => {
    const a = preferredPort('/worktrees/a');
    expect(a).toBe(preferredPort('/worktrees/a'));
    expect(a).toBeGreaterThanOrEqual(3100);
    expect(a).toBeLessThanOrEqual(3199);
    const ports = new Set(['/w/1', '/w/2', '/w/3', '/w/4', '/w/5', '/w/6'].map((dir) => preferredPort(dir)));
    expect(ports.size).toBeGreaterThan(1);
  });
});

describe('next dev bookkeeping', () => {
  it("reads Next's dev lock and its 'already running' message", () => {
    expect(parseNextDevLock('{"pid":42,"port":3141,"hostname":"127.0.0.1","appUrl":"http://127.0.0.1:3141","startedAt":1}')).toEqual({ pid: 42, port: 3141, appUrl: 'http://127.0.0.1:3141' });
    expect(parseNextDevLock('')).toBeNull();
    expect(parseNextDevLock('{"port":1}')).toBeNull();
    const message = ' ⨯ Another next dev server is already running.\n\n- Local:        http://127.0.0.1:3147\n- PID:          587186\n';
    expect(parseAnotherServer(message)).toEqual({ pid: 587186, url: 'http://127.0.0.1:3147' });
    expect(parseAnotherServer('\u001b[31m⨯\u001b[39m Another \u001b[36mnext dev\u001b[39m server is already running in this directory.')).toEqual({ pid: null, url: null });
    expect(parseAnotherServer(' ✓ Ready in 300ms')).toBeNull();
  });

  it('recognises a next dev process by its command line', () => {
    expect(isNextDevCommand('/usr/bin/node /w/node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 3141')).toBe(true);
    expect(isNextDevCommand('next-server (v16.4.6)')).toBe(true);
    expect(isNextDevCommand('/usr/bin/node /w/node_modules/next/dist/bin/next build')).toBe(false);
    expect(isNextDevCommand('/usr/bin/vim notes')).toBe(false);
    expect(isNextDevCommand(null)).toBe(false);
  });

  it('accepts the recorded server only while pid, start time, command and working directory all match', () => {
    const repoDir = '/w/tree';
    const recorded = { pid: 4242, startTime: 'Wed Dec  9 22:12:38 2026', repoDir, realRepoDir: '/real/w/tree' };
    const ours = { startTime: recorded.startTime, command: '/usr/bin/node /w/tree/node_modules/next/dist/bin/next dev --hostname 127.0.0.1 --port 3141', cwd: '/real/w/tree' };
    expect(sameServer(recorded, ours).ok).toBe(true);
    expect(sameServer(recorded, { ...ours, cwd: null }).ok).toBe(true); // cwd unknown (no lsof on macOS): start time + command decide
    expect(sameServer(recorded, null)).toMatchObject({ ok: false, reason: expect.stringContaining('gone') });
    expect(sameServer(recorded, { ...ours, startTime: 'Wed Dec  9 23:00:00 2026' })).toMatchObject({ ok: false, reason: expect.stringContaining('another process') });
    expect(sameServer(recorded, { ...ours, command: 'next-server (v16.4.6)' })).toMatchObject({ ok: false, reason: expect.stringContaining("not this worktree's next dev") });
    expect(sameServer(recorded, { ...ours, command: '/usr/bin/node /other/project/node_modules/next/dist/bin/next dev --port 3000' }).ok).toBe(false);
    expect(sameServer(recorded, { ...ours, command: '/usr/bin/node /w/tree/node_modules/next/dist/bin/next build' }).ok).toBe(false);
    expect(sameServer(recorded, { ...ours, cwd: '/home/someone-else/project' })).toMatchObject({ ok: false, reason: expect.stringContaining('not this worktree') });
    expect(sameServer({ pid: 4242, repoDir }, ours)).toMatchObject({ ok: false, reason: expect.stringContaining('no process start time') });
  });

  it('keeps its files under the worktree state folder', () => {
    const files = appPaths(statePaths({ repoDir: '/w', env: { XDG_STATE_HOME: '/s' }, home: '/h' }));
    expect(files).toEqual({
      stateFile: '/w/.local/cadence-local/pids/app.json', lockFile: '/w/.local/cadence-local/pids/app.lock',
      logFile: '/w/.local/cadence-local/logs/next-dev.log', snapshotDir: '/w/.local/cadence-local/app-snapshot', nextLockFile: '/w/.next/dev/lock',
    });
  });
});

describe('files next dev rewrites', () => {
  const AGENTS = '# AGENTS.md\n\nOwner text.\n\n<!-- BEGIN:nextjs-agent-rules -->\nold block\n<!-- END:nextjs-agent-rules -->\n';

  it('strips only the blocks Next manages', () => {
    expect(stripNextManagedBlocks(AGENTS)).toBe('# AGENTS.md\n\nOwner text.');
    expect(stripNextManagedBlocks(AGENTS.replace('old block', 'new block'))).toBe(stripNextManagedBlocks(AGENTS));
    expect(stripNextManagedBlocks('a\n<!-- BEGIN:nextjs-agent-feedback -->\nx\n<!-- END:nextjs-agent-feedback -->\nb')).toBe('a\n\nb');
  });

  const NEXT_ENV = (path) => `/// <reference types="next" />\nimport "./.next/${path}/routes.d.ts";\n\n// NOTE: This file should not be edited\n`;

  it('only restores a file whose content is exactly what next dev wrote', () => {
    const saved = NEXT_ENV('types');
    const dev = NEXT_ENV('dev/types');
    const written = [sha256(dev)];
    expect(restorePlan('next-env.d.ts', { saved, current: saved, written })).toMatchObject({ action: 'unchanged' });
    expect(restorePlan('next-env.d.ts', { saved, current: dev, written })).toEqual({ action: 'restore', content: saved, reason: expect.any(String) });
    // An agent or person edited it after next dev wrote it: never clobbered.
    expect(restorePlan('next-env.d.ts', { saved, current: `${dev}// mine\n`, written })).toMatchObject({ action: 'keep' });
    // Removed by someone: left removed.
    expect(restorePlan('next-env.d.ts', { saved, current: null, written })).toMatchObject({ action: 'keep' });
    // Nothing recorded yet and not starting: nothing is assumed to be next dev's.
    expect(restorePlan('next-env.d.ts', { saved, current: dev })).toMatchObject({ action: 'keep' });
  });

  it('never reverts a branch switch or a commit made while a kept server runs', () => {
    const a = NEXT_ENV('types');
    const b = `${NEXT_ENV('types')}import "./extra.d.ts";\n`;
    const dev = NEXT_ENV('dev/types');
    // Started clean on branch A, next dev wrote `dev`, we restored A. Then `git switch B`:
    expect(restorePlan('next-env.d.ts', { saved: a, current: b, head: b, cleanAtStart: true, written: [sha256(dev)] })).toMatchObject({ action: 'unchanged' });
    // Same, with the start-time snapshot unknown to be clean: B is the committed version, kept.
    expect(restorePlan('next-env.d.ts', { saved: a, current: b, head: b, written: [sha256(dev)] })).toMatchObject({ action: 'keep', reason: expect.stringContaining('committed') });
    // B committed next dev's exact output: still the committed version, kept.
    expect(restorePlan('next-env.d.ts', { saved: a, current: dev, head: dev, written: [sha256(dev)] })).toMatchObject({ action: 'keep' });
    // On B, next dev rewrote it again: back to B's HEAD, not to A's snapshot.
    expect(restorePlan('next-env.d.ts', { saved: a, current: dev, head: b, cleanAtStart: true, written: [sha256(dev)] })).toEqual({ action: 'restore', content: b, reason: expect.any(String) });
    // A file next dev created where none existed and HEAD has none: removed again.
    expect(restorePlan('next-env.d.ts', { saved: null, current: dev, head: null, cleanAtStart: true, written: [sha256(dev)] })).toEqual({ action: 'restore', content: null, reason: expect.any(String) });
  });

  it('while starting, accepts only a change shaped like next dev\'s', () => {
    const saved = NEXT_ENV('types');
    expect(restorePlan('next-env.d.ts', { saved, current: NEXT_ENV('dev/types'), startup: true })).toMatchObject({ action: 'restore', content: saved });
    expect(restorePlan('next-env.d.ts', { saved, current: 'export {};\n', startup: true })).toMatchObject({ action: 'keep' });
    expect(restorePlan('AGENTS.md', { saved: AGENTS, current: AGENTS.replace('old block', 'new block'), startup: true })).toMatchObject({ action: 'restore', content: AGENTS });
    expect(restorePlan('AGENTS.md', { saved: AGENTS, current: AGENTS.replace('Owner text.', 'Edited by someone.'), startup: true })).toMatchObject({ action: 'keep' });
    expect(restorePlan('AGENTS.md', { saved: null, current: 'created', startup: true })).toMatchObject({ action: 'keep' });
    expect(restorePlan('AGENTS.md', { saved: null, current: null })).toMatchObject({ action: 'unchanged' });
    expect(looksLikeNextDevRewrite('next-env.d.ts', { saved, current: saved })).toBe(false);
    expect(looksLikeNextDevRewrite('README.md', { saved: 'a', current: 'b' })).toBe(false);
  });

  it('records what next dev wrote at startup and later restores only that', () => {
    const repo = tempDir();
    const snapshot = join(repo, 'snap');
    mkdirSync(snapshot);
    const saved = NEXT_ENV('types');
    const dev = NEXT_ENV('dev/types');
    const noHead = () => undefined;
    writeFileSync(join(snapshot, 'next-env.d.ts'), saved);
    writeFileSync(join(snapshot, 'AGENTS.md'), AGENTS);
    writeFileSync(join(snapshot, 'manifest.json'), JSON.stringify({ saved: { 'next-env.d.ts': true, 'AGENTS.md': true }, clean: {}, written: {} }));
    // Startup: next dev rewrote next-env.d.ts; someone edited AGENTS.md outside Next's block.
    writeFileSync(join(repo, 'next-env.d.ts'), dev);
    writeFileSync(join(repo, 'AGENTS.md'), AGENTS.replace('Owner text.', 'Changed while running.'));
    expect(restoreRewritten(repo, snapshot, { startup: true, head: noHead }).map(({ file, action }) => ({ file, action })))
      .toEqual([{ file: 'next-env.d.ts', action: 'restore' }, { file: 'AGENTS.md', action: 'keep' }]);
    expect(readFileSync(join(repo, 'next-env.d.ts'), 'utf8')).toBe(saved);
    expect(readFileSync(join(repo, 'AGENTS.md'), 'utf8')).toContain('Changed while running.');
    expect(JSON.parse(readFileSync(join(snapshot, 'manifest.json'), 'utf8')).written['next-env.d.ts']).toEqual([sha256(dev)]);
    // Later run: next dev wrote the same again -> restored; an edit -> kept.
    writeFileSync(join(repo, 'next-env.d.ts'), dev);
    expect(restoreRewritten(repo, snapshot, { head: noHead })[0]).toMatchObject({ file: 'next-env.d.ts', action: 'restore' });
    writeFileSync(join(repo, 'next-env.d.ts'), `${saved}// agent edit\n`);
    expect(restoreRewritten(repo, snapshot, { head: noHead })[0]).toMatchObject({ file: 'next-env.d.ts', action: 'keep' });
    expect(readFileSync(join(repo, 'next-env.d.ts'), 'utf8')).toContain('// agent edit');
    // Stop: snapshot removed; nothing more to do afterwards.
    restoreRewritten(repo, snapshot, { removeSnapshot: true, head: noHead });
    expect(restoreRewritten(repo, snapshot)).toEqual([]);
  });
});

describe('command line', () => {
  it('prints help with exit 0 and refuses bad usage with exit 2 and a fix', () => {
    const help = spawnSync(process.execPath, [SEE, '--help'], { encoding: 'utf8', timeout: 20_000 });
    expect(help.status).toBe(0);
    expect(help.stdout).toContain('Usage: npm run local:see -- <route> [options]');
    expect(help.stdout).toContain('--stop');
    const bad = spawnSync(process.execPath, [SEE, 'timeline'], { encoding: 'utf8', timeout: 20_000 });
    expect(bad.status).toBe(2);
    expect(bad.stderr).toContain('A route starts with "/"');
    expect(bad.stderr).toContain('Fix: npm run local:see -- --help');
  });
});
