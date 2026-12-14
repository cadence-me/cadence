// `npm run local` (scripts/local/env.mjs): the environment every local tool gives app and
// product code. It must blank every key a dotenv file or .env.example names unless it sets a
// loopback/local value, and prove that through the real @next/env loader. No Docker, no stack.
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appEnvFileIsFresh, assertLocalStack, buildLocalAppEnv, classifyLocalAppEnv, createLocalAppEnv, decidedNames,
  findRemoteUrls, formatEnvFile, isLoopbackUrl, localValues, oauthIssuerFor, parseDotenvKeyNames, parseEnvFile,
  parseStatusEnv, proveLocalAppEnv, readAppEnvFile, readDotenvKeyNames, safeBaseEnv, stackFromStatus, writeAppEnvFile,
  baseEnvVerdict, namesRemoteHost,
} from '../scripts/local/env.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const EXAMPLE_NAMES = parseDotenvKeyNames(readFileSync(join(REPO, '.env.example'), 'utf8'));
const SIGNING_KEY = { kty: 'EC', crv: 'P-256', alg: 'ES256', kid: 'test-kid', d: 'x', x: 'y', y: 'z' };

/** A stack description as stackFromStatus returns it, with fake local keys. */
function fakeStack(overrides = {}) {
  return {
    projectId: 'habit-tracking-app',
    apiUrl: 'http://127.0.0.1:55321',
    dbUrl: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres',
    dbPort: '55322',
    mailpitUrl: 'http://127.0.0.1:55324',
    publishableKey: 'sb_publishable_local',
    serviceRoleKey: 'service-role-local',
    signingKeysJson: JSON.stringify([SIGNING_KEY]),
    signingKeyId: SIGNING_KEY.kid,
    workdir: '/tmp/cadence-local-test/work',
    dbContainer: 'supabase_db_habit-tracking-app',
    ...overrides,
  };
}

/** A fake .env.local as the owner's would look: hosted URLs, provider keys and a key no file documents. */
const FAKE_DOTENV_LOCAL = [
  'NEXT_PUBLIC_SUPABASE_URL=https://hosted-project.supabase.co',
  'SUPABASE_SERVICE_ROLE_KEY=fake-hosted-service-role-value',
  'SEQUENZY_API_KEY=fake-sequenzy-secret-value',
  'OPENAI_API_KEY=fake-openai-secret-value',
  'export UNKNOWN_PAID_PROVIDER_TOKEN=fake-unknown-secret-value',
  'SOME_UNDOCUMENTED_ENDPOINT="https://paid.example.com/v1"',
  '# DOCUMENTED_BUT_OFF=https://commented.example.com',
  '',
].join('\n');
const FAKE_VALUES = ['fake-hosted-service-role-value', 'fake-sequenzy-secret-value', 'fake-openai-secret-value', 'fake-unknown-secret-value', 'paid.example.com', 'hosted-project'];
const FAKE_LOCAL_NAMES = parseDotenvKeyNames(FAKE_DOTENV_LOCAL);

const temporary = [];
afterEach(() => { while (temporary.length > 0) rmSync(temporary.pop(), { recursive: true, force: true }); });

/** A throwaway "worktree" with the real .env.example, a fake .env.local and the repo's node_modules. */
function fakeWorktree({ dotenvLocal = FAKE_DOTENV_LOCAL, extraFiles = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'cadence-local-env-'));
  temporary.push(dir);
  writeFileSync(join(dir, '.env.example'), readFileSync(join(REPO, '.env.example')));
  writeFileSync(join(dir, 'package.json'), '{"name":"cadence-local-env-test","private":true}\n');
  symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'), 'dir');
  if (dotenvLocal !== null) writeFileSync(join(dir, '.env.local'), dotenvLocal);
  for (const [name, text] of Object.entries(extraFiles)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('dotenv key names', () => {
  it('reads names from active, exported and commented lines, never values', () => {
    const names = parseDotenvKeyNames(FAKE_DOTENV_LOCAL);
    expect(names).toEqual([
      'DOCUMENTED_BUT_OFF', 'NEXT_PUBLIC_SUPABASE_URL', 'OPENAI_API_KEY', 'SEQUENZY_API_KEY', 'SOME_UNDOCUMENTED_ENDPOINT',
      'SUPABASE_SERVICE_ROLE_KEY', 'UNKNOWN_PAID_PROVIDER_TOKEN',
    ]);
    for (const value of FAKE_VALUES) expect(names.join('\n')).not.toContain(value);
  });

  it('finds the hosted and paid-provider names in the real .env.example', () => {
    expect(EXAMPLE_NAMES.length).toBeGreaterThan(50);
    for (const name of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SEQUENZY_API_KEY', 'OPENAI_API_KEY', 'VAPID_PRIVATE_KEY']) {
      expect(EXAMPLE_NAMES).toContain(name);
    }
  });

  it('refuses a worktree without .env.example, with the fix', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadence-local-env-'));
    temporary.push(dir);
    expect(() => readDotenvKeyNames(dir)).toThrow(expect.objectContaining({ exitCode: 2, fix: expect.stringContaining('.env.example') }));
  });
});

describe('buildLocalAppEnv', () => {
  const build = (overrides = {}) => buildLocalAppEnv({
    dotenvLocalKeyNames: FAKE_LOCAL_NAMES, dotenvExampleKeyNames: EXAMPLE_NAMES, stack: fakeStack(), port: 3100, ...overrides,
  });

  it('covers every key name in .env.example: blank, or a local value that stays on this machine', () => {
    const env = build();
    const locals = localValues({ stack: fakeStack(), port: 3100 });
    const uncovered = EXAMPLE_NAMES.filter((name) => !(name in env));
    expect(uncovered, 'a .env.example key the local environment does not decide').toEqual([]);
    for (const name of EXAMPLE_NAMES) {
      if (name in locals) expect(env[name], name).toBe(locals[name]);
      else expect(env[name], `${name} must be blank`).toBe('');
      expect(isLoopbackUrl(env[name]) || !/^[a-z]+:\/\//i.test(env[name]), `${name} is a URL off this machine`).toBe(true);
    }
    expect(findRemoteUrls(env)).toEqual([]);
  });

  it('blanks every .env.local name, including one no file documents', () => {
    const env = build();
    for (const name of ['SEQUENZY_API_KEY', 'OPENAI_API_KEY', 'UNKNOWN_PAID_PROVIDER_TOKEN', 'SOME_UNDOCUMENTED_ENDPOINT', 'DOCUMENTED_BUT_OFF']) {
      expect(env[name], name).toBe('');
    }
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:55321');
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBe('service-role-local');
    expect(env.NEXT_PUBLIC_SITE_URL).toBe('http://localhost:3100');
    expect(env.CADENCE_ENABLE_TEST_LOGIN).toBe('1');
    expect(env.CADENCE_DISABLE_EMAIL_SENDS).toBe('1');
    expect(env.CADENCE_INTEGRATION_JWT_SIGNING_KEY).toBe(JSON.stringify([SIGNING_KEY]));
    expect(env.SUPABASE_WORKDIR).toBe('/tmp/cadence-local-test/work');
  });

  it('lets the builder win over the base environment, and the base only adds what nobody decided', () => {
    const env = build({ baseEnv: { PATH: '/usr/bin', OPENAI_API_KEY: 'from-shell', NEXT_PUBLIC_SUPABASE_URL: 'https://hosted.example.com' } });
    expect(env.PATH).toBe('/usr/bin');
    expect(env.OPENAI_API_KEY).toBe('');
    expect(env.NEXT_PUBLIC_SUPABASE_URL).toBe('http://127.0.0.1:55321');
  });

  it('refuses a remote URL in extra values, a bad port and a non-loopback stack', () => {
    expect(() => build({ extra: { CADENCE_OAUTH_ISSUER: 'https://cadence.example.com' } })).toThrow(/CADENCE_OAUTH_ISSUER/);
    expect(() => build({ port: 0 })).toThrow(expect.objectContaining({ exitCode: 2 }));
    expect(() => build({ port: '31x' })).toThrow(/port/);
    expect(() => build({ stack: fakeStack({ apiUrl: 'https://hosted-project.supabase.co' }) })).toThrow(expect.objectContaining({ exitCode: 2 }));
  });

  it('leaves NODE_ENV to the child tool when nodeEnv is null', () => {
    expect(build({ nodeEnv: null, baseEnv: { NODE_ENV: 'production' } })).not.toHaveProperty('NODE_ENV');
    expect(build().NODE_ENV).toBe('development');
  });

  it('classifies names without values', () => {
    const env = build();
    const names = decidedNames({ dotenvLocalKeyNames: FAKE_LOCAL_NAMES, dotenvExampleKeyNames: EXAMPLE_NAMES, stack: fakeStack(), port: 3100 });
    const classes = classifyLocalAppEnv(env, names);
    const byName = Object.fromEntries(classes.map((entry) => [entry.name, entry.class]));
    expect(byName.OPENAI_API_KEY).toBe('blank');
    expect(byName.NEXT_PUBLIC_SUPABASE_URL).toBe('loopback-url');
    expect(byName.SUPABASE_SERVICE_ROLE_KEY).toBe('local');
    for (const entry of classes) expect(Object.keys(entry).sort()).toEqual(['class', 'name']);
  });
});

describe('proof through @next/env', () => {
  it('passes for the built environment over a fake .env.local and reports names only', () => {
    const dir = fakeWorktree({ extraFiles: { '.env.production.local': 'ANOTHER_PROVIDER_SECRET=fake-production-secret\n' } });
    const built = createLocalAppEnv({ repoDir: dir, stack: fakeStack(), port: 3100, baseEnv: { PATH: process.env.PATH, HOME: process.env.HOME } });
    expect(built.dotenvFiles).toEqual(['.env.local', '.env.production.local']);
    expect(built.proof.files).toEqual(expect.arrayContaining(['.env.local', '.env.production.local']));
    expect(built.env.ANOTHER_PROVIDER_SECRET).toBe('');
    expect(built.env.UNKNOWN_PAID_PROVIDER_TOKEN).toBe('');
    const printed = JSON.stringify({ names: built.names, classes: built.classes, proof: built.proof });
    for (const value of [...FAKE_VALUES, 'fake-production-secret']) expect(printed).not.toContain(value);
  });

  it('fails, naming the key and not its value, when one .env.local key is not blanked', () => {
    const dir = fakeWorktree();
    const env = buildLocalAppEnv({
      dotenvLocalKeyNames: FAKE_LOCAL_NAMES.filter((name) => name !== 'UNKNOWN_PAID_PROVIDER_TOKEN'),
      dotenvExampleKeyNames: EXAMPLE_NAMES, stack: fakeStack(), port: 3100, baseEnv: { PATH: process.env.PATH },
    });
    let error = null;
    try { proveLocalAppEnv(env, dir); } catch (caught) { error = caught; }
    expect(error).not.toBeNull();
    expect(error.message).toContain('UNKNOWN_PAID_PROVIDER_TOKEN');
    expect(error.exitCode).toBe(2);
    for (const value of FAKE_VALUES) expect(`${error.message} ${error.fix}`).not.toContain(value);
  });

  it('fails when a dotenv file would supply a remote URL', () => {
    const dir = fakeWorktree();
    const env = buildLocalAppEnv({
      dotenvLocalKeyNames: FAKE_LOCAL_NAMES.filter((name) => name !== 'SOME_UNDOCUMENTED_ENDPOINT'),
      dotenvExampleKeyNames: EXAMPLE_NAMES, stack: fakeStack(), port: 3100, baseEnv: { PATH: process.env.PATH },
    });
    expect(() => proveLocalAppEnv(env, dir)).toThrow(/SOME_UNDOCUMENTED_ENDPOINT/);
  });

  it('works for a worktree that has no .env.local at all', () => {
    const dir = fakeWorktree({ dotenvLocal: null });
    const built = createLocalAppEnv({ repoDir: dir, stack: fakeStack(), port: 3200, baseEnv: { PATH: process.env.PATH } });
    expect(built.dotenvFiles).toEqual([]);
    expect(built.env.NEXT_PUBLIC_SITE_URL).toBe('http://localhost:3200');
  });
});

describe('safeBaseEnv', () => {
  it('keeps tool settings and drops credentials, dotenv names and remote URLs', () => {
    const safe = safeBaseEnv({
      PATH: '/usr/bin', HOME: '/home/x', LANG: 'C.UTF-8', CADENCE_SUPABASE_CONTRACT: '1', LOCAL_URL: 'http://127.0.0.1:3000',
      GITHUB_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'x', SUPABASE_ACCESS_TOKEN: 'x', MY_API_KEY: 'x', DATABASE_URL: 'x',
      npm_config_registry: 'https://registry.npmjs.org/', OPENAI_API_KEY: 'x', LISTED: 'x', UNDEFINED: undefined,
    }, { dotenvNames: ['LISTED'] });
    expect(Object.keys(safe).sort()).toEqual(['CADENCE_SUPABASE_CONTRACT', 'HOME', 'LANG', 'LOCAL_URL', 'PATH']);
  });
});

describe('stack description', () => {
  const status = {
    API_URL: 'http://127.0.0.1:55321', DB_URL: 'postgresql://postgres:postgres@127.0.0.1:55322/postgres',
    PUBLISHABLE_KEY: 'sb_publishable_x', SERVICE_ROLE_KEY: 'service', MAILPIT_URL: 'http://127.0.0.1:55324',
  };

  it('parses `supabase status -o env` output', () => {
    expect(parseStatusEnv('API_URL="http://127.0.0.1:55321"\nDB_URL=\'postgresql://a@127.0.0.1:1/p\'\nNOISE line\nANON_KEY=abc\n')).toEqual({
      API_URL: 'http://127.0.0.1:55321', DB_URL: 'postgresql://a@127.0.0.1:1/p', ANON_KEY: 'abc',
    });
  });

  it('builds a loopback stack with the signing key', () => {
    const stack = stackFromStatus(status, { signingKeysText: JSON.stringify([SIGNING_KEY]), workdir: '/w' });
    expect(stack).toMatchObject({ apiUrl: status.API_URL, dbPort: '55322', signingKeyId: 'test-kid', dbContainer: 'supabase_db_habit-tracking-app' });
  });

  it('refuses a hosted URL, a missing key and a key file without one private ES256 key', () => {
    const keys = JSON.stringify([SIGNING_KEY]);
    expect(() => stackFromStatus({ ...status, API_URL: 'https://x.supabase.co' }, { signingKeysText: keys, workdir: '/w' })).toThrow(/not loopback/);
    expect(() => stackFromStatus({ ...status, SERVICE_ROLE_KEY: '' }, { signingKeysText: keys, workdir: '/w' })).toThrow(/SERVICE_ROLE_KEY/);
    expect(() => stackFromStatus(status, { signingKeysText: '[]', workdir: '/w' })).toThrow(/ES256/);
    expect(() => stackFromStatus(status, { signingKeysText: JSON.stringify([{ ...SIGNING_KEY, alg: 'HS256' }]), workdir: '/w' })).toThrow(/ES256/);
  });

  it('assertLocalStack accepts only loopback hosts', () => {
    expect(assertLocalStack(fakeStack({ apiUrl: 'http://localhost:55321' })).apiUrl).toBe('http://localhost:55321');
    expect(() => assertLocalStack(fakeStack({ dbUrl: 'postgresql://p@db.example.com:5432/postgres' }))).toThrow(/dbUrl/);
    expect(() => assertLocalStack(null)).toThrow(expect.objectContaining({ exitCode: 2 }));
  });

  it('uses plain-HTTP OAuth issuers only on the ports the app allows', () => {
    expect(oauthIssuerFor(4321)).toBe('http://localhost:4321');
    expect(oauthIssuerFor(3100)).toBe('https://localhost:3100');
  });
});

describe('env file', () => {
  it('round-trips values with quotes, records the port and is written mode 0600', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cadence-local-env-'));
    temporary.push(dir);
    const env = { A: "it's", B: '', C: 'http://127.0.0.1:1' };
    const file = join(dir, 'nested', 'app.env');
    writeAppEnvFile(file, { env, names: ['A', 'B', 'C', 'MISSING'], port: 3333 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readAppEnvFile(file)).toEqual({ port: 3333, values: env });
    expect(readAppEnvFile(join(dir, 'absent.env'))).toBeNull();
    expect(existsSync(file)).toBe(true);
  });

  it('refuses a value an env file cannot hold', () => {
    expect(() => formatEnvFile({ A: 'two\nlines' }, ['A'])).toThrow(/A contains/);
  });

  it('is fresh only while its Supabase values are the running stack', () => {
    const stack = fakeStack();
    const values = localValues({ stack, port: 3100 });
    expect(appEnvFileIsFresh(parseEnvFile(formatEnvFile(values, Object.keys(values), { port: 3100 })), stack)).toBe(true);
    expect(appEnvFileIsFresh({ port: 3100, values: { ...values, SUPABASE_SERVICE_ROLE_KEY: 'old' } }, stack)).toBe(false);
    expect(appEnvFileIsFresh(null, stack)).toBe(false);
  });
});

describe('caller variables that never reach a child', () => {
  it('drops preloads, loader injection, remote Docker, libpq connection settings and any value naming another host', () => {
    const safe = safeBaseEnv({
      PATH: '/usr/bin', HOME: '/home/x', TERM: 'xterm', NODE_NO_WARNINGS: '1', NO_PROXY: 'localhost,127.0.0.1',
      NODE_OPTIONS: '--require ./preload.cjs', NODE_PATH: '/evil', DOTENV_CONFIG_PATH: '.env.local', LD_PRELOAD: '/x.so', DYLD_INSERT_LIBRARIES: '/x.dylib',
      DOCKER_HOST: 'tcp://10.0.0.5:2375', DOCKER_CONTEXT: 'farm', PGHOST: 'db.example.supabase.co', PGPORT: '6543', PGSERVICE: 'prod', PGTZ: 'UTC',
      ALL_PROXY: 'socks5://proxy.example:1080', http_proxy: 'proxy.corp:3128', MY_HOSTED_API: 'https://api.example.com', REDIS_HOST: 'cache.example.com',
      LOCAL_HOST: '127.0.0.1', SOCKET_ADDR: '/run/x.sock', npm_config_registry: 'https://registry.npmjs.org/', FILE_URL: 'file:///tmp/x',
    });
    expect(Object.keys(safe).sort()).toEqual(['FILE_URL', 'HOME', 'LOCAL_HOST', 'NODE_NO_WARNINGS', 'NO_PROXY', 'PATH', 'PGTZ', 'SOCKET_ADDR', 'TERM']);
    expect(baseEnvVerdict('NODE_OPTIONS', '--max-old-space-size=4096')).toBe('dropped');
    expect(baseEnvVerdict('PGHOST', '127.0.0.1')).toBe('dropped');
    expect(baseEnvVerdict('ALL_PROXY', 'socks5://proxy.example:1080')).toBe('remote');
  });

  it('recognizes a remote host with or without a scheme', () => {
    for (const value of ['db.example.com', 'db.example.com:5432', '10.0.0.5', '[2001:db8::1]:5432', 'localhost,db.example.com', 'tcp://10.0.0.5:2375', 'socks5://p.example:1080']) {
      expect(namesRemoteHost(value), value).toBe(true);
    }
    for (const value of ['127.0.0.1', 'localhost:3000', '[::1]:5432', '/var/run/docker.sock', 'unix:///var/run/docker.sock', 'file:///x', '', 'a b c']) {
      expect(namesRemoteHost(value), value).toBe(false);
    }
  });

  it('keeps NODE_OPTIONS out of an app environment even when the caller hands it in', () => {
    const dir = fakeWorktree();
    const built = createLocalAppEnv({ repoDir: dir, stack: fakeStack(), port: 3100, baseEnv: { PATH: process.env.PATH, NODE_OPTIONS: '--require ./preload.cjs', DOCKER_HOST: 'tcp://10.0.0.5:2375' } });
    expect(built.env).not.toHaveProperty('NODE_OPTIONS');
    expect(built.env).not.toHaveProperty('DOCKER_HOST');
  });
});

describe('proof under the environment the child really gets', () => {
  it('fails when a preload changes or adds a value after the builder (NODE_OPTIONS --require)', () => {
    const dir = fakeWorktree({ extraFiles: { 'preload.cjs': 'process.env.OPENAI_API_KEY = "fake-from-preload"; process.env.NEW_PAID_KEY = "fake-added";\n' } });
    const env = buildLocalAppEnv({ dotenvLocalKeyNames: FAKE_LOCAL_NAMES, dotenvExampleKeyNames: EXAMPLE_NAMES, stack: fakeStack(), port: 3100, baseEnv: { PATH: process.env.PATH } });
    let error = null;
    try { proveLocalAppEnv({ ...env, NODE_OPTIONS: `--require ${join(dir, 'preload.cjs')}` }, dir); } catch (caught) { error = caught; }
    expect(error).toMatchObject({ exitCode: 2 });
    expect(error.message).toContain('OPENAI_API_KEY');
    expect(error.message).toContain('NEW_PAID_KEY');
    expect(error.message).not.toContain('fake-');
  });

  it('proves the test-mode files too when NODE_ENV is left to the child (exec, vitest)', () => {
    // `.env.test` is loaded only when NODE_ENV=test, and its dotted key escapes the name parser.
    const dir = fakeWorktree({ extraFiles: { '.env.test': 'TEST.ONLY.ENDPOINT=https://fake-hosted.example.com\n' } });
    expect(() => createLocalAppEnv({ repoDir: dir, stack: fakeStack(), port: 3100, baseEnv: { PATH: process.env.PATH }, nodeEnv: null }))
      .toThrow(expect.objectContaining({ exitCode: 2, message: expect.stringContaining('TEST.ONLY.ENDPOINT') }));
    for (const nodeEnv of ['development', 'production']) {
      expect(() => createLocalAppEnv({ repoDir: dir, stack: fakeStack(), port: 3100, baseEnv: { PATH: process.env.PATH }, nodeEnv }), nodeEnv).toThrow(/TEST\.ONLY\.ENDPOINT/);
    }
  });
});
