// `npm run local` (scripts/local/): migration drift, container judgement, the plan `up`
// follows, the lock, the state paths, argument parsing and the psql shim's refusals.
// Pure logic only; no Docker, Supabase or app is started.
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  COMMANDS, driftWarning, execEnvironment, parseCommand, PSQL_SHIM_ENV, psqlShimEnv, statusFix, statusRows,
} from '../scripts/local/cli.mjs';
import { bundleFileName, bundleFilePid, bundleOptions, NEXT_STUBS, orphanBundleFiles } from '../scripts/local/bundle.mjs';
import {
  checkHost, hasReconnect, parseConninfo, planArguments, planEnvironment, planPsql, rewriteConninfo, rewriteUrl, ShimRefusal,
} from '../scripts/local/psql-shim.mjs';
import { missingSeedAccounts, seedAccount, seedAccountEmail } from '../scripts/local/seed.mjs';
import {
  classifyKeyProbe, decodeJwtHeader, diffMigrations, dockerDaemonSocket, evaluateContainers, isProjectContainer, keysMatchRunningStack,
  migrationVersion, parseDockerHost, pendingMigrationFailure, planUp, prepareWorkdirConfig, serviceKeyUsesSigningKey, STACK_CONTAINERS,
  summarizeContainer, whichOnPath,
} from '../scripts/local/stack.mjs';
import {
  acquireLock, ensurePrivateDir, lockDecision, lockWaitMs, MAX_SOCKET_PATH, parseProcStatStartTime, privateDirProblem, processStartTime,
  recoverStaleLock, sharedStateDir, statePaths, writePrivateFile,
} from '../scripts/local/state.mjs';

const REPO = new URL('..', import.meta.url).pathname;
const CONFIG = readFileSync(join(REPO, 'supabase', 'config.toml'), 'utf8');
const SHIM = join(REPO, 'scripts', 'local', 'bin', 'psql');
const IMAGES = ['img/db', 'img/kong', 'img/auth', 'img/inbucket', 'img/realtime', 'img/rest', 'img/storage'];

const temporary = [];
afterEach(() => { while (temporary.length > 0) rmSync(temporary.pop(), { recursive: true, force: true }); });
const tempDir = () => { const dir = mkdtempSync(join(tmpdir(), 'cadence-local-stack-')); temporary.push(dir); return dir; };

function container(name, overrides = {}) {
  return {
    name, running: true, status: 'running', health: 'healthy', network: 'cadence-local', publishAll: false,
    image: IMAGES[STACK_CONTAINERS.indexOf(name)] ?? 'img/other',
    bindings: name.includes('_db_') ? [{ containerPort: '5432/tcp', hostIp: '127.0.0.1', hostPort: '55322' }] : [],
    ...overrides,
  };
}
const healthy = () => STACK_CONTAINERS.map((name) => container(name));
const judge = (containers) => evaluateContainers(containers, { images: IMAGES });

describe('migration drift', () => {
  const local = [{ version: '20260101000000', hash: 'a' }, { version: '20260102000000', hash: 'b' }, { version: '20260103000000', hash: 'c' }];

  it('is in sync when the database applied exactly this worktree', () => {
    expect(diffMigrations({ local, applied: ['20260101000000', '20260102000000', '20260103000000'] })).toMatchObject({
      state: 'in-sync', inSync: true, pending: [], foreign: [], changed: [], local: 3, applied: 3,
    });
  });

  it('lists only-pending migrations, which `up` may apply', () => {
    expect(diffMigrations({ local, applied: ['20260101000000'] })).toMatchObject({ state: 'pending', pending: ['20260102000000', '20260103000000'] });
  });

  it('lists versions another branch applied, and they win over pending', () => {
    const drift = diffMigrations({ local, applied: ['20260101000000', '20260105000000', '20260104000000'] });
    expect(drift).toMatchObject({ state: 'foreign', inSync: false, foreign: ['20260104000000', '20260105000000'], pending: ['20260102000000', '20260103000000'] });
  });

  it('lists a migration whose file changed after this tool applied it', () => {
    const drift = diffMigrations({ local, applied: local.map((entry) => entry.version), recorded: { '20260102000000': 'old', '20260101000000': 'a' } });
    expect(drift).toMatchObject({ state: 'changed', changed: ['20260102000000'] });
  });

  it('accepts plain version strings and reads versions from file names', () => {
    expect(diffMigrations({ local: ['1', '2'], applied: ['1', '2'] }).inSync).toBe(true);
    expect(migrationVersion('20261202051349_completion_time_shift_proposals.sql')).toBe('20261202051349');
    expect(migrationVersion('README.md')).toBeNull();
  });
});

describe('workdir config', () => {
  it('removes the Auth email templates and enables the signing key file, idempotently', () => {
    const out = prepareWorkdirConfig(CONFIG);
    expect(out).not.toMatch(/^\[auth\.email\.template\./m);
    expect(out).toMatch(/^signing_keys_path = "\.\/signing_keys\.json"$/m);
    expect(out).toMatch(/^project_id = "habit-tracking-app"$/m);
    expect(prepareWorkdirConfig(out)).toBe(out);
  });

  it('refuses another project id, which the Docker proxy would reject', () => {
    expect(() => prepareWorkdirConfig(CONFIG.replace('project_id = "habit-tracking-app"', 'project_id = "other"'))).toThrow(expect.objectContaining({ exitCode: 2 }));
  });
});

describe('containers', () => {
  it('touches only this project and never the other stacks on the machine', () => {
    expect(isProjectContainer('supabase_db_habit-tracking-app')).toBe(true);
    expect(isProjectContainer('supabase_db_cadence-chaos-sim')).toBe(false);
    expect(isProjectContainer('supabase_db_Polyak-habit-tracking-app')).toBe(false);
    expect(isProjectContainer('supabase_db_habit-tracking-app-copy')).toBe(false);
    expect(isProjectContainer(undefined)).toBe(false);
  });

  it('reduces docker inspect output', () => {
    expect(summarizeContainer({
      Name: '/supabase_db_habit-tracking-app', State: { Running: true, Status: 'running', Health: { Status: 'healthy' } },
      HostConfig: { NetworkMode: 'cadence-local', PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '55322' }] } }, Config: { Image: 'img/db' },
    })).toEqual(container('supabase_db_habit-tracking-app'));
  });

  it('judges absent, running, unhealthy, stale and unsafe stacks', () => {
    expect(judge([]).state).toBe('absent');
    expect(judge(healthy())).toMatchObject({ state: 'running', loopbackOnly: true, total: 7 });
    const starting = healthy(); starting[2] = { ...starting[2], health: 'starting' };
    expect(judge(starting)).toMatchObject({ state: 'unhealthy', unhealthy: [STACK_CONTAINERS[2]] });
    const exited = healthy(); exited[5] = { ...exited[5], running: false, status: 'exited' };
    expect(judge(exited)).toMatchObject({ state: 'stale', stopped: [STACK_CONTAINERS[5]] });
    expect(judge(healthy().slice(1))).toMatchObject({ state: 'stale', missing: [STACK_CONTAINERS[0]] });
    const wrongNetwork = healthy(); wrongNetwork[0] = { ...wrongNetwork[0], network: 'bridge' };
    expect(judge(wrongNetwork).state).toBe('stale');
    const extra = [...healthy(), container('supabase_studio_habit-tracking-app')];
    expect(judge(extra)).toMatchObject({ state: 'stale', extra: ['supabase_studio_habit-tracking-app'] });
    const exposed = healthy(); exposed[0] = { ...exposed[0], bindings: [{ containerPort: '5432/tcp', hostIp: '0.0.0.0', hostPort: '55322' }] };
    expect(judge(exposed)).toMatchObject({ state: 'unsafe', loopbackOnly: false });
    const publishAll = healthy(); publishAll[1] = { ...publishAll[1], publishAll: true };
    expect(judge(publishAll).state).toBe('unsafe');
  });
});

describe('the plan `up` follows', () => {
  it('starts, restarts, waits or does nothing', () => {
    expect(planUp({ containerState: 'absent', keysMatch: false }).actions).toEqual(['start']);
    expect(planUp({ containerState: 'unsafe', keysMatch: true }).actions).toEqual(['stop', 'start']);
    expect(planUp({ containerState: 'stale', keysMatch: true }).actions).toEqual(['stop', 'start']);
    expect(planUp({ containerState: 'unhealthy', keysMatch: false }).actions).toEqual(['wait']);
    expect(planUp({ containerState: 'running', keysMatch: false, keysReason: 'rejected' })).toEqual({ actions: ['stop', 'start'], reason: "running without this tool's signing key" });
    expect(planUp({ containerState: 'running', keysMatch: false, keysReason: 'unavailable' }).reason).toMatch(/does not answer/);
    expect(planUp({ containerState: 'running', keysMatch: true }).actions).toEqual([]);
  });

  it('treats only 401 and 403 as a rejected key; anything else is "not ready yet"', () => {
    expect(classifyKeyProbe(200)).toBe('ok');
    expect(classifyKeyProbe(401)).toBe('rejected');
    expect(classifyKeyProbe(403)).toBe('rejected');
    for (const status of [0, 502, 503, 404]) expect(classifyKeyProbe(status)).toBe('unavailable');
  });

  it('recognises a service key signed by the generated ES256 key', () => {
    const token = (header) => `${Buffer.from(JSON.stringify(header)).toString('base64url')}.e30.sig`;
    expect(decodeJwtHeader(token({ alg: 'ES256', kid: 'k' }))).toEqual({ alg: 'ES256', kid: 'k' });
    expect(decodeJwtHeader('not a token')).toBeNull();
    expect(serviceKeyUsesSigningKey({ serviceRoleKey: token({ alg: 'ES256', kid: 'k' }), signingKeyId: 'k' })).toBe(true);
    expect(serviceKeyUsesSigningKey({ serviceRoleKey: token({ alg: 'HS256' }), signingKeyId: 'k' })).toBe(false);
    expect(serviceKeyUsesSigningKey({ serviceRoleKey: token({ alg: 'ES256', kid: 'other' }), signingKeyId: 'k' })).toBe(false);
  });
});

describe('state paths', () => {
  it('keeps machine state under XDG_STATE_HOME and worktree state under .local/', () => {
    const paths = statePaths({ repoDir: '/repo', env: { XDG_STATE_HOME: '/state' }, home: '/home/x' });
    expect(paths.shared.dir).toBe('/state/cadence-local');
    expect(paths.shared.proxySocket).toBe('/state/cadence-local/docker.sock');
    expect(paths.shared.signingKeysFile).toBe('/state/cadence-local/work/supabase/signing_keys.json');
    expect(paths.worktree.appEnvFile).toBe('/repo/.local/cadence-local/app.env');
    expect(sharedStateDir({}, '/home/x')).toBe('/home/x/.local/state/cadence-local');
    expect(sharedStateDir({ XDG_STATE_HOME: 'relative' }, '/home/x')).toBe('/home/x/.local/state/cadence-local');
  });

  it('refuses a socket path a Unix socket cannot hold, with the fix', () => {
    const long = `/${'x'.repeat(MAX_SOCKET_PATH)}`;
    expect(() => statePaths({ repoDir: '/repo', env: { XDG_STATE_HOME: long } })).toThrow(expect.objectContaining({ exitCode: 2, fix: expect.stringContaining('XDG_STATE_HOME') }));
  });

  it('writes key files mode 0600', () => {
    const file = writePrivateFile(join(tempDir(), 'a', 'keys.json'), '[]\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe('lock', () => {
  const alive = (pids) => (pid) => pids.includes(pid);

  it('decides free, ours, stale and held', () => {
    expect(lockDecision(null)).toBe('free');
    expect(lockDecision({ pid: 'x' })).toBe('free');
    expect(lockDecision({ pid: 10, token: 't' }, { token: 't', alive: alive([]) })).toBe('ours');
    expect(lockDecision({ pid: 10, token: 't' }, { alive: alive([]) })).toBe('stale');
    expect(lockDecision({ pid: 10, token: 't' }, { alive: alive([10]) })).toBe('held');
  });

  it('recovers a dead holder, waits for a live one and names it, and lets a child reuse its parent token', async () => {
    const lockFile = join(tempDir(), 'lock.json');
    writeFileSync(lockFile, JSON.stringify({ pid: 999_999, token: 'dead', command: 'up', repoDir: '/a', since: new Date().toISOString() }));
    const recovered = [];
    const lock = await acquireLock(lockFile, { command: 'reset', repoDir: '/b', pid: 4242, alive: alive([4242]), onTakeover: (stale) => recovered.push(stale.pid) });
    expect(recovered).toEqual([999_999]);
    expect(existsSync(`${lockFile}.takeover`)).toBe(false);
    const held = JSON.parse(readFileSync(lockFile, 'utf8'));
    expect(held).toMatchObject({ pid: 4242, command: 'reset', repoDir: '/b' });
    expect(statSync(lockFile).mode & 0o777).toBe(0o600);

    // A busy lock is an environment problem (exit 2), not a failed check.
    await expect(acquireLock(lockFile, { command: 'up', repoDir: '/c', waitMs: 0, pollMs: 1, alive: alive([4242]) }))
      .rejects.toMatchObject({ exitCode: 2, message: expect.stringContaining('pid 4242 (reset, from /b'), fix: expect.stringContaining('CADENCE_LOCAL_LOCK_WAIT_SECONDS') });

    const child = await acquireLock(lockFile, { command: 'seed', repoDir: '/b', env: { CADENCE_LOCAL_LOCK_TOKEN: held.token }, alive: alive([4242]) });
    expect(child.reentrant).toBe(true);
    child.release();
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe(held.token);
    lock.release();
    expect(() => readFileSync(lockFile)).toThrow();
  });

  it('reads the wait limit from CADENCE_LOCAL_LOCK_WAIT_SECONDS', () => {
    expect(lockWaitMs({})).toBe(300_000);
    expect(lockWaitMs({ CADENCE_LOCAL_LOCK_WAIT_SECONDS: '2' })).toBe(2000);
    expect(lockWaitMs({ CADENCE_LOCAL_LOCK_WAIT_SECONDS: 'soon' })).toBe(300_000);
  });
});

describe('command line', () => {
  it('parses every command and its help', () => {
    for (const command of COMMANDS.filter((name) => name !== 'help')) {
      expect(parseCommand([command, '--help']).options.help, command).toBe(true);
    }
    expect(parseCommand([])).toEqual({ command: 'help', options: { missing: true }, rest: [] });
    expect(parseCommand(['--help']).command).toBe('help');
    expect(parseCommand(['doctor', '--json'])).toEqual({ command: 'status', options: { json: true }, rest: [] });
    expect(parseCommand(['up', '--port', '3200', '--no-seed']).options).toEqual({ port: 3200, 'no-seed': true });
  });

  it('stops parsing exec options at the command, with or without --', () => {
    expect(parseCommand(['exec', 'npm', 'run', 'smoke:rls:local', '--port', '1'])).toEqual({ command: 'exec', options: {}, rest: ['npm', 'run', 'smoke:rls:local', '--port', '1'] });
    expect(parseCommand(['exec', '--port=3200', '--', 'npx', 'vitest', '--help'])).toEqual({ command: 'exec', options: { port: 3200 }, rest: ['npx', 'vitest', '--help'] });
  });

  it('passes psql arguments through untouched', () => {
    expect(parseCommand(['psql', '-h', '127.0.0.1', '-c', 'select 1']).rest).toEqual(['-h', '127.0.0.1', '-c', 'select 1']);
    expect(parseCommand(['psql', '--', '--help'])).toEqual({ command: 'psql', options: {}, rest: ['--help'] });
  });

  it('rejects unknown commands, options and values with exit 2 and the help command', () => {
    expect(() => parseCommand(['launch'])).toThrow(expect.objectContaining({ exitCode: 2 }));
    expect(() => parseCommand(['up', '--force'])).toThrow(expect.objectContaining({ exitCode: 2, fix: 'npm run local -- up --help' }));
    expect(() => parseCommand(['env', '--port', '70000'])).toThrow(expect.objectContaining({ exitCode: 2 }));
    expect(() => parseCommand(['seed', '--account', 'Main'])).toThrow(expect.objectContaining({ exitCode: 2 }));
    expect(() => parseCommand(['seed', '--scenario', 'heavy'])).toThrow(expect.objectContaining({ exitCode: 2 }));
  });

  it('names the repair for each unhealthy state', () => {
    expect(statusFix({ healthy: true })).toBeNull();
    expect(statusFix({ healthy: false, drift: { foreign: ['1'], changed: [] } })).toMatch(/^npm run local -- reset/);
    expect(statusFix({ healthy: false, drift: { foreign: [], changed: [], pending: ['1'] } })).toBe('npm run local -- up');
    expect(statusFix({ healthy: false, drift: null })).toBe('npm run local -- up');
  });

  it('shows one row per check and never a key', () => {
    const containers = judge(healthy());
    const rows = statusRows({
      repoDir: '/repo', containers, keys: { ok: true, reason: 'ok' }, stack: { serviceRoleKey: 'SECRET-SERVICE-KEY' },
      drift: diffMigrations({ local: ['1'], applied: ['1'] }), missingAccounts: [], lock: null, configMatchesWorktree: true,
      envFile: { path: '/repo/.local/cadence-local/app.env', exists: true, fresh: true, port: 3100 },
    }, {
      node: { ok: true, note: 'Node 24' }, docker: { note: 'docker' }, psql: { note: 'no psql' }, cargo: { note: 'no cargo' }, chrome: { note: 'chrome' },
    });
    expect(rows.filter((row) => row.level === 'FAIL')).toEqual([]);
    expect(rows.map((row) => row.label)).toEqual(['containers', 'ports', 'signing key', 'migrations', 'accounts', 'lock', 'env file', 'node', 'docker', 'psql', 'cargo', 'chrome']);
    expect(JSON.stringify(rows)).not.toContain('SECRET-SERVICE-KEY');
  });

  it('puts the psql shim on PATH for exec when the host has none', () => {
    const emptyBin = tempDir();
    const env = execEnvironment({
      repoDir: REPO, port: 3100, dockerHost: 'unix:///run/test-docker.sock',
      processEnv: { PATH: emptyBin, HOME: '/home/x', OPENAI_API_KEY: 'from-shell', NODE_OPTIONS: '--require /tmp/preload.cjs', DOCKER_CONTEXT: 'remote', PGHOST: 'db.example.com' },
      stack: {
        projectId: 'habit-tracking-app', apiUrl: 'http://127.0.0.1:55321', dbUrl: 'postgresql://p@127.0.0.1:55322/postgres', dbPort: '55322',
        mailpitUrl: 'http://127.0.0.1:55324', publishableKey: 'p', serviceRoleKey: 's', signingKeysJson: '[]', signingKeyId: 'k', workdir: '/w',
        dbContainer: 'supabase_db_habit-tracking-app',
      },
    });
    expect(env.PATH.split(':')[0]).toBe(join(REPO, 'scripts', 'local', 'bin'));
    expect(env.PATH).toContain(emptyBin);
    expect(env.OPENAI_API_KEY).toBe('');
    expect(env).not.toHaveProperty('NODE_ENV');
    expect(env.CADENCE_LOCAL_SUPABASE_DB_CONTAINER).toBe('supabase_db_habit-tracking-app');
    // Children reach this machine's daemon, never the caller's context, and run no preload.
    expect(env.DOCKER_HOST).toBe('unix:///run/test-docker.sock');
    expect(env).not.toHaveProperty('DOCKER_CONTEXT');
    expect(env).not.toHaveProperty('NODE_OPTIONS');
    expect(env).not.toHaveProperty('PGHOST');
  });

  it('finds executables on PATH without running them', () => {
    const dir = tempDir();
    writeFileSync(join(dir, 'psql'), '');
    expect(whichOnPath('psql', { env: { PATH: dir } })).toBe(join(dir, 'psql'));
    expect(whichOnPath('psql', { env: { PATH: dir }, excludeDir: dir })).toBeNull();
  });
});

describe('seeded accounts', () => {
  it('derives a reserved-domain email from a slug', () => {
    expect(seedAccount('main')).toEqual({ slug: 'main', email: 'cadence-local-main@example.invalid', password: expect.any(String) });
    expect(seedAccountEmail('mcp-2')).toBe('cadence-local-mcp-2@example.invalid');
    for (const bad of ['', 'Main', '-x', 'a b', 'x'.repeat(40), null]) expect(() => seedAccountEmail(bad)).toThrow(expect.objectContaining({ exitCode: 2 }));
  });

  it('lists the accounts that still need seeding', () => {
    expect(missingSeedAccounts(['main', 'mcp'], ['cadence-local-main@example.invalid'])).toEqual(['mcp']);
    expect(missingSeedAccounts(['main'], ['cadence-local-main@example.invalid'])).toEqual([]);
  });
});

describe('bundles of product code', () => {
  it('uses the server export condition and stubs the Next-only modules', () => {
    const options = bundleOptions({ entry: 'scripts/local/seed-entry.ts', outfile: '/tmp/x.mjs', repoDir: REPO });
    expect(options.conditions).toEqual(['react-server']);
    expect(options.entryPoints).toEqual([join(REPO, 'scripts', 'local', 'seed-entry.ts')]);
    expect(Object.keys(NEXT_STUBS).sort()).toEqual(['next/cache', 'next/headers', 'server-only']);
    expect(NEXT_STUBS['next/headers']).toContain('outside a request');
  });
});

describe.skipIf(process.platform === 'win32')('psql shim refusals (before any Docker call)', () => {
  // PATH has no docker, so anything that got past the checks would stop at "docker is not on PATH".
  const run = (args, env = {}) => spawnSync(process.execPath, [SHIM, ...args], { encoding: 'utf8', env: { PATH: '/nonexistent', ...env }, input: '', timeout: 10_000 });

  it('refuses another host, another port and another container with exit 2', () => {
    const remote = run(['postgresql://postgres:postgres@db.example.com:5432/postgres', '-c', 'select 1']);
    expect(remote.status).toBe(2);
    expect(remote.stderr).toContain("host 'db.example.com' is not this machine");
    expect(run(['postgresql://postgres@127.0.0.1:6543/postgres']).stderr).toContain("port '6543'");
    expect(run(['-h', '10.0.0.5']).status).toBe(2);
    expect(run(['--port=5432']).status).toBe(2);
    expect(run(['-c', 'select 1'], { PGHOST: 'db.example.com' }).status).toBe(2);
    expect(run(['-c', 'select 1'], { CADENCE_LOCAL_SUPABASE_DB_CONTAINER: 'supabase_db_cadence-chaos-sim' }).stderr).toContain('another container');
  });

  it('refuses every bypass the reviews found, before Docker, and names the fix', () => {
    const bypasses = [
      ['-hdb.example.com', '-c', 'select 1'], ['-p6543'], ['host=db.example.com port=5432 dbname=postgres'], ['--dbname=host=db.example.com'],
      ['-d', 'host=db.example.com'], ['postgresql://postgres@127.0.0.1:55322/postgres?host=db.example.com'], ['-Xh', 'db.example.com'],
      ['--ho', 'db.example.com'], ['--po=6543'], ['-c', '\\connect host=db.example.com'], ['postgresql://127.0.0.1:55322,db.example.com:5432/postgres'],
    ];
    for (const args of bypasses) {
      const result = run(args);
      expect(result.status, args.join(' ')).toBe(2);
      expect(result.stderr, args.join(' ')).not.toContain('docker is not on PATH');
      expect(result.stderr, args.join(' ')).toContain('Fix:');
    }
    for (const env of [{ PGHOST: 'db.example.com' }, { PGPORT: '6543' }, { PGHOSTADDR: '10.0.0.1' }, { PGSERVICE: 'prod' }, { PGDATABASE: 'host=db.example.com' }]) {
      expect(run(['-c', 'select 1'], env).status, JSON.stringify(env)).toBe(2);
    }
    const piped = spawnSync(process.execPath, [SHIM, '-X'], { encoding: 'utf8', env: { PATH: '/nonexistent' }, input: 'select 1;\n\\c postgres postgres db.example.com 5432\n' });
    expect(piped.status).toBe(2);
    expect(piped.stderr).toContain('\\connect');
  });

  it('reports a missing Docker with the fix once the arguments are local', () => {
    const result = run(['postgresql://postgres:postgres@127.0.0.1:55322/postgres', '-c', 'select 1']);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain('docker is not on PATH');
    expect(result.stderr).toContain('Fix:');
  });
});

describe('lock takeover (atomic recovery of a dead holder)', () => {
  const alive = (pids) => (pid) => pids.includes(pid);
  const deadRecord = (token = 'dead') => JSON.stringify({ pid: 999_999, token, command: 'up', repoDir: '/a', since: new Date().toISOString() });

  it('never lets two waiters both hold the lock when they race to recover the same dead holder', async () => {
    const lockFile = join(tempDir(), 'lock.json');
    writeFileSync(lockFile, deadRecord());
    let lockA = null;
    // B reads the dead record; between B's read and B's recovery, A recovers it and takes the lock.
    const aliveForB = (pid) => {
      if (pid === 999_999 && lockA === null) {
        void acquireLock(lockFile, { command: 'seed', repoDir: '/A', pid: 1111, alive: alive([1111, 2222]), onTakeover: () => {}, startTimeOf: () => null })
          .then((lock) => { lockA = lock; });
        return false;
      }
      return [1111, 2222].includes(pid);
    };
    const outcomeB = await acquireLock(lockFile, {
      command: 'reset', repoDir: '/B', pid: 2222, alive: aliveForB, waitMs: 0, pollMs: 1, onTakeover: () => {}, startTimeOf: () => null,
    }).then(() => 'B holds', (error) => error);
    await new Promise((done) => setTimeout(done, 5));
    expect(lockA).not.toBeNull();
    expect(outcomeB).toMatchObject({ exitCode: 2, message: expect.stringContaining('pid 1111 (seed, from /A') });
    expect(JSON.parse(readFileSync(lockFile, 'utf8'))).toMatchObject({ pid: 1111, repoDir: '/A' });
  });

  it('removes the stale record only if it is still the one judged stale', () => {
    const lockFile = join(tempDir(), 'lock.json');
    writeFileSync(lockFile, deadRecord('new-live-token'));
    const reports = [];
    expect(recoverStaleLock(lockFile, { pid: 999_999, token: 'old-dead-token' }, { fs, onTakeover: (lock) => reports.push(lock) })).toBe(false);
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).token).toBe('new-live-token');
    expect(recoverStaleLock(lockFile, { pid: 999_999, token: 'new-live-token' }, { fs, onTakeover: (lock) => reports.push(lock) })).toBe(true);
    expect(existsSync(lockFile)).toBe(false);
    expect(reports).toHaveLength(1);
  });

  it('waits while another waiter holds the takeover file, and clears one a crash left behind', () => {
    const lockFile = join(tempDir(), 'lock.json');
    writeFileSync(lockFile, deadRecord());
    writeFileSync(`${lockFile}.takeover`, JSON.stringify({ pid: 3333 }));
    const seen = { pid: 999_999, token: 'dead' };
    // Fresh, or old but its writer alive: someone is recovering right now; touch nothing.
    expect(recoverStaleLock(lockFile, seen, { fs, alive: alive([]) })).toBe(false);
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(`${lockFile}.takeover`, old, old);
    expect(recoverStaleLock(lockFile, seen, { fs, alive: alive([3333]) })).toBe(false);
    expect(existsSync(`${lockFile}.takeover`)).toBe(true);
    // Old and its writer gone: cleared, and the next attempt recovers the lock.
    expect(recoverStaleLock(lockFile, seen, { fs, alive: alive([]) })).toBe(false);
    expect(existsSync(`${lockFile}.takeover`)).toBe(false);
    expect(recoverStaleLock(lockFile, seen, { fs, alive: alive([]) })).toBe(true);
  });

  it('treats a live pid that started after the record as a reused pid, so the lock is stale', () => {
    const lock = { pid: 10, token: 't', started: 'linux:100' };
    expect(lockDecision(lock, { alive: () => true, startTimeOf: () => 'linux:100' })).toBe('held');
    expect(lockDecision(lock, { alive: () => true, startTimeOf: () => 'linux:999' })).toBe('stale');
    expect(lockDecision(lock, { alive: () => true, startTimeOf: () => null })).toBe('held');
    expect(lockDecision({ corrupt: true, ageMs: 50 })).toBe('held');
    expect(lockDecision({ corrupt: true, ageMs: 60_000 })).toBe('stale');
  });

  it('records the holder start time and recovers an unreadable lock file once it is old', async () => {
    const lockFile = join(tempDir(), 'lock.json');
    writeFileSync(lockFile, '');
    const old = (Date.now() - 60_000) / 1000;
    utimesSync(lockFile, old, old);
    const reports = [];
    const lock = await acquireLock(lockFile, { command: 'up', repoDir: '/r', pid: 77, startTimeOf: () => 'linux:5', alive: () => true, onTakeover: (stale) => reports.push(stale) });
    expect(reports[0]).toMatchObject({ corrupt: true });
    expect(JSON.parse(readFileSync(lockFile, 'utf8'))).toMatchObject({ pid: 77, started: 'linux:5' });
    lock.release();
  });

  it('reads a process start time from /proc/<pid>/stat, and this process has one', () => {
    expect(parseProcStatStartTime('123 (node (x) y) S 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 424242 20')).toBe('linux:424242');
    expect(parseProcStatStartTime('garbage')).toBeNull();
    if (process.platform === 'linux' || process.platform === 'darwin') expect(processStartTime(process.pid)).toEqual(expect.any(String));
    expect(processStartTime(-1)).toBeNull();
  });
});

describe('private state folders', () => {
  const me = typeof process.getuid === 'function' ? process.getuid() : null;
  const dir = { isSymbolicLink: false, isDirectory: true, uid: me ?? 0, mode: 0o40700 };
  const parent = { uid: me ?? 0, mode: 0o40755 };

  it('refuses a symlink, a file, another user\'s folder and a parent others can rewrite', () => {
    expect(privateDirProblem(dir, parent, me)).toBeNull();
    expect(privateDirProblem({ ...dir, isSymbolicLink: true }, parent, me)).toMatch(/symbolic link/);
    expect(privateDirProblem({ ...dir, isDirectory: false }, parent, me)).toMatch(/not a folder/);
    if (me !== null) {
      expect(privateDirProblem({ ...dir, uid: me + 1 }, parent, me)).toMatch(/another user/);
      expect(privateDirProblem(dir, { uid: me + 1, mode: 0o40755 }, me)).toMatch(/another user owns/);
      expect(privateDirProblem(dir, { uid: 0, mode: 0o41777 }, me)).toBeNull(); // /tmp: sticky
    }
    expect(privateDirProblem(dir, { uid: me ?? 0, mode: 0o40777 }, me)).toMatch(/every user can write/);
  });

  it.skipIf(process.platform === 'win32')('narrows a pre-existing loose folder to 0700 and refuses a symlinked one', () => {
    const base = tempDir();
    const loose = join(base, 'cadence-local');
    mkdirSync(loose);
    chmodSync(loose, 0o777);
    ensurePrivateDir(loose);
    expect(statSync(loose).mode & 0o777).toBe(0o700);
    const link = join(base, 'linked');
    symlinkSync(loose, link);
    expect(() => ensurePrivateDir(link)).toThrow(expect.objectContaining({ exitCode: 2, fix: expect.stringContaining('XDG_STATE_HOME') }));
  });

  it('suggests a private short state folder, not a shared one, for a long socket path', () => {
    const long = `/${'x'.repeat(MAX_SOCKET_PATH)}`;
    let error = null;
    try { statePaths({ repoDir: '/repo', env: { XDG_STATE_HOME: long } }); } catch (caught) { error = caught; }
    expect(error.fix).toContain('$HOME');
    expect(error.fix).not.toMatch(/=\/tmp/);
  });
});

describe('psql shim planning (pure)', () => {
  const refusal = (fn) => { try { fn(); } catch (error) { return error instanceof ShimRefusal ? error.message : `other: ${error}`; } return null; };

  it('checks -h/-p/-d in every form psql accepts and drops the checked host and port', () => {
    expect(planArguments(['-h', 'localhost', '-p', '55322', '-qAt'])).toMatchObject({ args: ['-q', '-A', '-t'] });
    expect(planArguments(['-XAt', '-c', 'select 1'])).toMatchObject({ args: ['-X', '-A', '-t', '-c', 'select 1'], readsStdin: false });
    for (const args of [['-hdb.example.com'], ['-Xh', 'db.example.com'], ['--host', 'db.example.com'], ['--ho=db.example.com'], ['--hos', '10.0.0.1'],
      ['-p6543'], ['--po', '6543'], ['-d', 'host=db.example.com'], ['--dbn=host=db.example.com'], ['--', 'host=db.example.com']]) {
      expect(refusal(() => planArguments(args)), args.join(' ')).toMatch(/not this machine|not the local stack's database port/);
    }
    expect(refusal(() => planArguments(['--h', 'x']))).toMatch(/ambiguous/);
  });

  it('rewrites a local URL or connection string for inside the container and refuses one that can choose another server', () => {
    expect(rewriteUrl('postgresql://postgres:postgres@127.0.0.1:55322/postgres?sslmode=disable')).toBe('postgresql://postgres:postgres@127.0.0.1:5432/postgres?sslmode=disable');
    expect(rewriteConninfo("host=127.0.0.1 port=55322 dbname=postgres application_name='a b'")).toBe("dbname=postgres application_name='a b'");
    expect(parseConninfo("user=postgres password='it''s'".replace("''", "\\'"))).toEqual([{ key: 'user', value: 'postgres' }, { key: 'password', value: "it's" }]);
    for (const value of ['postgresql://postgres@127.0.0.1:55322/postgres?host=db.example.com', 'postgresql://127.0.0.1:55322,db.example.com:5432/postgres',
      'postgresql://postgres@127.0.0.1/postgres', 'service=prod', 'hostaddr=10.0.0.1', 'mysql://127.0.0.1:55322/x']) {
      expect(refusal(() => planArguments([value])), value).not.toBeNull();
    }
    expect(() => checkHost('127.0.0.1,localhost')).not.toThrow();
  });

  it('refuses a reconnect in commands, files and piped stdin, but not \\copy or \\conninfo', () => {
    expect(hasReconnect('select 1;\n\\c postgres postgres db.example.com 5432\n')).toBe(true);
    expect(hasReconnect('\\connect host=db.example.com')).toBe(true);
    expect(hasReconnect('\\copy t to stdout\n\\conninfo\n\\c\n')).toBe(false);
    // The \\ separator must not hide a reconnect (\echo x\\\c db).
    expect(hasReconnect('\\echo hi\\\\\\c template1\n')).toBe(true);
    expect(hasReconnect('select 1 \\\\ \\connect other')).toBe(true);
    expect(refusal(() => planPsql(['-f', 'a.sql'], {}, { readFile: () => '\\connect host=x\n' }))).toMatch(/connect/);
    expect(refusal(() => planPsql(['-X'], {}, { readStdin: () => '\\c db user other.example.com\n' }))).toMatch(/connect/);
    expect(planPsql(['-f', 'a.sql', '-f', 'b.sql'], {}, { readFile: (file) => `-- ${file}` })).toMatchObject({ script: '-- a.sql\n-- b.sql' });
    // With -c, psql never reads stdin, so the shim does not wait for it.
    expect(planPsql(['-c', 'select 1'], {}, { readStdin: () => { throw new Error('read stdin'); } }).script).toBeNull();
  });

  it('checks the caller PG* variables and passes only harmless ones into the container', () => {
    for (const env of [{ PGHOST: 'db.example.com' }, { PGHOSTADDR: '10.0.0.1' }, { PGPORT: '6543' }, { PGSERVICE: 'x' }, { PGSERVICEFILE: '/x' }, { PGDATABASE: 'host=x' }]) {
      expect(refusal(() => planEnvironment(env)), JSON.stringify(env)).not.toBeNull();
    }
    const pairs = Object.fromEntries(planEnvironment({ PGHOST: '127.0.0.1', PGPORT: '55322', PGTZ: 'UTC', PGUSER: 'postgres' }));
    expect(pairs).toMatchObject({ PGHOST: '127.0.0.1', PGPORT: '5432', PGTZ: 'UTC', PGUSER: 'postgres', PGDATABASE: 'postgres' });
  });

  it('npm run local -- psql hands the shim the connection variables so it can refuse them', () => {
    const env = psqlShimEnv({ PATH: '/bin', PGHOST: 'db.example.com', PGPORT: '6543', OPENAI_API_KEY: 'x', DOCKER_HOST: 'unix:///s' });
    expect(env).toEqual({ PATH: '/bin', PGHOST: 'db.example.com', PGPORT: '6543', DOCKER_HOST: 'unix:///s' });
    expect(PSQL_SHIM_ENV).toEqual(expect.arrayContaining(['PGHOSTADDR', 'PGSERVICE', 'DOCKER_CONTEXT']));
  });
});

describe('Docker endpoint', () => {
  it('tells a local socket from a remote engine', () => {
    expect(parseDockerHost('unix:///var/run/docker.sock')).toEqual({ kind: 'unix', path: '/var/run/docker.sock' });
    expect(parseDockerHost('tcp://10.0.0.5:2375')).toMatchObject({ kind: 'remote' });
    expect(parseDockerHost('ssh://me@build')).toMatchObject({ kind: 'remote' });
  });

  it.skipIf(process.platform === 'win32')('accepts a symlinked socket (Docker Desktop, Colima, OrbStack) and resolves it', async () => {
    const dir = tempDir();
    const socket = join(dir, 'd.sock');
    const server = createServer();
    await new Promise((done) => server.listen(socket, done));
    try {
      const link = join(dir, 'docker.sock');
      symlinkSync(socket, link);
      expect(dockerDaemonSocket({ env: { DOCKER_HOST: `unix://${link}` } })).toBe(fs.realpathSync(socket));
      const viaContext = dockerDaemonSocket({ env: {}, run: () => ({ status: 0, stdout: `unix://${link}\n` }) });
      expect(viaContext).toBe(fs.realpathSync(socket));
    } finally { server.close(); }
  });

  it('refuses a remote engine from DOCKER_HOST or the context, and a missing socket, with exit 2 and a fix', () => {
    const remote = () => dockerDaemonSocket({ env: { DOCKER_HOST: 'tcp://10.255.255.1:2375' }, run: () => { throw new Error('must not call docker'); } });
    expect(remote).toThrow(expect.objectContaining({ exitCode: 2, fix: expect.stringContaining('unset DOCKER_HOST DOCKER_CONTEXT') }));
    const context = () => dockerDaemonSocket({ env: { DOCKER_CONTEXT: 'build-farm' }, run: () => ({ status: 0, stdout: 'ssh://me@farm\n' }) });
    expect(context).toThrow(expect.objectContaining({ exitCode: 2, message: expect.stringContaining('build-farm') }));
    const missing = () => dockerDaemonSocket({ env: { DOCKER_HOST: `unix://${join(tempDir(), 'none.sock')}` } });
    expect(missing).toThrow(expect.objectContaining({ exitCode: 2, fix: expect.stringContaining('start Docker') }));
    const noDocker = () => dockerDaemonSocket({ env: {}, run: () => ({ error: Object.assign(new Error('spawn'), { code: 'ENOENT' }) }) });
    expect(noDocker).toThrow(/docker is not on PATH/);
  });
});

describe('key probe retries', () => {
  const es256 = (kid) => `${Buffer.from(JSON.stringify({ alg: 'ES256', kid })).toString('base64url')}.e30.sig`;
  const stack = (serviceRoleKey = es256('kid-1')) => ({ serviceRoleKey, signingKeyId: 'kid-1' });
  const sequence = (statuses) => { const queue = [...statuses]; return async () => queue.shift() ?? 0; };
  const reads = () => { const calls = []; return { calls, read: async (options) => { calls.push(options.useCache ?? true); return stack(); } }; };

  it('keeps probing while the API is unavailable and succeeds within waitMs', async () => {
    const { read } = reads();
    const result = await keysMatchRunningStack({ repoDir: '/r', paths: {}, read, probe: sequence([0, 503, 200]), waitMs: 1_000, pollMs: 1 });
    expect(result).toMatchObject({ ok: true, reason: 'ok' });
  });

  it('gives up as unavailable after waitMs', async () => {
    const { read } = reads();
    let clock = 0;
    const result = await keysMatchRunningStack({ repoDir: '/r', paths: {}, read, probe: async () => { clock += 600; return 0; }, waitMs: 1_000, pollMs: 1, now: () => clock });
    expect(result.reason).toBe('unavailable');
  });

  it('refreshes the cached keys once on a rejection, then accepts or reports rejected', async () => {
    const once = reads();
    expect(await keysMatchRunningStack({ repoDir: '/r', paths: {}, read: once.read, probe: sequence([401, 200]), pollMs: 1 })).toMatchObject({ ok: true });
    expect(once.calls).toEqual([true, false]);
    const twice = reads();
    expect(await keysMatchRunningStack({ repoDir: '/r', paths: {}, read: twice.read, probe: sequence([401, 403]), pollMs: 1 })).toMatchObject({ ok: false, reason: 'rejected' });
    expect(twice.calls).toEqual([true, false]);
  });

  it('reports a service key not signed with the local ES256 key, and a stack that is not set up', async () => {
    const hs256 = `${Buffer.from(JSON.stringify({ alg: 'HS256' })).toString('base64url')}.e30.sig`;
    expect(await keysMatchRunningStack({ repoDir: '/r', paths: {}, read: async () => stack(hs256), probe: sequence([200]) })).toMatchObject({ ok: false, reason: 'wrong-key' });
    expect(await keysMatchRunningStack({ repoDir: '/r', paths: {}, read: async () => { throw new Error('no'); }, probe: sequence([200]) })).toMatchObject({ reason: 'not-set-up' });
  });
});

describe('a pending migration that cannot run on top', () => {
  it('names reset as the fix and says why when the migration creates something that exists', () => {
    const error = pendingMigrationFailure({ status: 1, stdout: '', stderr: 'ERROR: constraint "x" for relation "y" already exists (SQLSTATE 42710)' }, ['20261202051349']);
    expect(error.message).toContain('already has');
    expect(error.fix).toMatch(/^npm run local -- reset/);
    expect(error.details).toContain('pending: 20261202051349');
    expect(pendingMigrationFailure({ status: 1, stdout: 'syntax error', stderr: '' }, ['1', '2']).fix).toMatch(/^npm run local -- reset.*fix that migration/);
  });
});

describe('bundle files per run', () => {
  it('names each run\'s bundle by pid and cleans up only the bundles of runs that are gone', () => {
    expect(bundleFileName('mcp', 42, 'abcdef01')).toBe('mcp.42.abcdef01.mjs');
    expect(bundleFilePid('mcp.42.abcdef01.mjs')).toBe(42);
    expect(bundleFilePid('notes.txt')).toBeNull();
    const files = ['seed.mjs', 'mcp.42.abcdef01.mjs', 'mcp.43.abcdef01.mjs', `seed.${process.pid}.abcdef01.mjs`, 'notes.txt'];
    expect(orphanBundleFiles(files, { alive: (pid) => pid === 43 })).toEqual(['seed.mjs', 'mcp.42.abcdef01.mjs']);
  });
});

describe('drift and status wording', () => {
  it('warns about drift with the right fix, and says nothing when in sync', () => {
    expect(driftWarning(diffMigrations({ local: ['1'], applied: ['1'] }))).toBeNull();
    expect(driftWarning(diffMigrations({ local: ['1', '2'], applied: ['1'] }))).toMatch(/1 pending.*Fix: npm run local -- up$/);
    expect(driftWarning(diffMigrations({ local: ['1'], applied: ['1', '9'] }))).toMatch(/1 foreign.*Fix: npm run local -- reset$/);
  });

  it('shows ports as n/a while every container is stopped', () => {
    const containers = judge(healthy().map((entry) => container(entry.name, { running: false, status: 'exited' })));
    const rows = statusRows({
      repoDir: '/repo', containers, keys: { ok: false }, stack: null, drift: null, missingAccounts: [], lock: null, configMatchesWorktree: null,
      envFile: { path: '/repo/.local/cadence-local/app.env', exists: false, fresh: false, port: null },
    }, { node: { ok: true, note: '' }, docker: { note: '' }, psql: { note: '' }, cargo: { note: '' }, chrome: { note: '' } });
    expect(rows.find((row) => row.label === 'ports')).toMatchObject({ level: 'note', text: expect.stringContaining('n/a') });
  });
});
