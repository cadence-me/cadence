// Ticket 254: the agent-secret wrapper, driven end to end with a fake `op` and a
// fake macOS Keychain (`security`). The tests prove that item values and the
// service-account token never reach stdout, stderr, files or the ledger.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { createRun } from '../scripts/acceptance/ledger.mjs';
import { AGENT_VAULT, KEYCHAIN_ACCOUNT, KEYCHAIN_SERVICE, classifyOpError, parseCli, parseSecretRef, runAgentSecret, tokenFilePath } from '../scripts/acceptance/agent-secret.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/acceptance/agent-secret.mjs', import.meta.url));
const sha = (text) => createHash('sha256').update(text).digest('hex');

let root, fakebin, xdg, work, home, config, secrets;

function writeExecutable(path, body) {
  writeFileSync(path, `#!/bin/sh\n${body}`);
  chmodSync(path, 0o755);
}

// The stubs read plain files that setup() writes into fakebin: token, vaults.json,
// items.json, items/<item>/<field>, and the keychain-missing, truncate and leak switches.
function setup(overrides = {}) {
  secrets = {
    token: `ops_FAKE_TOKEN_${randomBytes(12).toString('hex')}`,
    anthropic: `sk-ant-FAKE-${randomBytes(12).toString('hex')}`,
    openai: `sk-proj-FAKE-${randomBytes(12).toString('hex')}`,
  };
  config = {
    token: secrets.token,
    keychainMissing: false,
    vaults: [{ id: 'v1', name: AGENT_VAULT }],
    items: { 'anthropic-api-key/credential': secrets.anthropic, 'openai-api-key/credential': secrets.openai },
    ...overrides,
  };
  rmSync(join(fakebin, 'items'), { recursive: true, force: true });
  for (const [key, value] of Object.entries(config.items)) {
    mkdirSync(join(fakebin, 'items', key, '..'), { recursive: true });
    writeFileSync(join(fakebin, 'items', key), value);
  }
  const itemList = Object.keys(config.items).map((k) => ({ id: k, title: k.split('/')[0], vault: { name: AGENT_VAULT } }));
  const switches = {
    token: config.token,
    'vaults.json': JSON.stringify(config.vaults),
    'items.json': JSON.stringify(itemList),
    'keychain-missing': config.keychainMissing ? '1' : undefined,
    truncate: config.truncateStore ? String(config.truncateStore) : undefined,
    leak: config.leakOnError ? `${config.leakOnError}\n${Object.values(config.items)[0]}` : undefined,
  };
  for (const [name, value] of Object.entries(switches)) {
    if (value === undefined) rmSync(join(fakebin, name), { force: true });
    else writeFileSync(join(fakebin, name), value);
  }
  // On non-darwin hosts (such as Ubuntu CI), the CLI reads from the XDG token file.
  const linuxDir = join(xdg, 'cadence-agent');
  const linuxToken = join(linuxDir, `${KEYCHAIN_SERVICE}.token`);
  if (config.keychainMissing) {
    rmSync(linuxToken, { force: true });
  } else {
    mkdirSync(linuxDir, { recursive: true, mode: 0o700 });
    writeFileSync(linuxToken, `${config.token}\n`, { mode: 0o600 });
    chmodSync(linuxToken, 0o600);
  }
}

// The stubs are written once: macOS checks every new executable on its first run, which
// costs more than the stub itself. Each test links them into its own fakebin.
let stubs;
beforeAll(() => {
  stubs = mkdtempSync(join(tmpdir(), 'agent-secret-stubs-'));
  // Fake Keychain: answers the exact service/account lookup with -w, and
  // `security -i` writes with the real 4,088-byte line limit. Stored items live
  // in fakebin/store/<service>|<account>, outside the directories the leak scan reads.
  writeExecutable(join(stubs, 'security'), `set -f
bin=$(dirname "$0")
printf '[' >>"$HOME/security-calls.log"; sep=
for arg; do printf '%s"%s"' "$sep" "$arg" >>"$HOME/security-calls.log"; sep=,; done
printf ']\\n' >>"$HOME/security-calls.log"
if [ "$1" = -i ]; then
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    [ "\${#line}" -le 4088 ] || { echo 'security: line too long' >&2; exit 1; }
    set -- $line
    if [ $# -ne 10 ] || [ "$1 $2 $3 $5 $7 $8 $9" != 'add-generic-password -U -s -a -T /usr/bin/security -w' ]; then
      echo 'security: unknown command' >&2; exit 1
    fi
    value=\${10}
    [ -f "$bin/truncate" ] && value=$(printf %s "$value" | cut -c "1-$(cat "$bin/truncate")")
    printf %s "$value" >"$bin/store/$4|$6"
  done
  exit 0
fi
if [ "$1 $2 $4 $6" = 'find-generic-password -s -a -w' ]; then
  [ -f "$bin/store/$3|$5" ] && { cat "$bin/store/$3|$5"; echo; exit 0; }
  if [ "$3|$5" = '${KEYCHAIN_SERVICE}|${KEYCHAIN_ACCOUNT}' ] && [ ! -f "$bin/keychain-missing" ]; then cat "$bin/token"; echo; exit 0; fi
fi
echo 'security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.' >&2
exit 44
`);
  // Fake 1Password CLI: requires the service-account token, never the desktop app.
  // Each call logs one JSON line: args, OP_* names, whether the token matched, HOME and OP_CONFIG_DIR.
  writeExecutable(join(stubs, 'op'), `bin=$(dirname "$0")
token=$(cat "$bin/token")
matches=false; [ "\${OP_SERVICE_ACCOUNT_TOKEN-}" = "$token" ] && matches=true
{
  printf '{"args":['; sep=
  for arg; do printf '%s"%s"' "$sep" "$arg"; sep=,; done
  printf '],"opVars":['; sep=
  for name in $(env | sed -n 's/^\\(OP_[A-Za-z0-9_]*\\)=.*/\\1/p' | sort); do printf '%s"%s"' "$sep" "$name"; sep=,; done
  printf '],"tokenMatches":%s,"home":"%s","configDir":"%s"}\\n' "$matches" "$HOME" "\${OP_CONFIG_DIR-}"
} >>"$bin/op-calls.log"
[ "$matches" = true ] || { echo '[ERROR] authentication required' >&2; exit 1; }
case "$1 $2" in
  'vault list') cat "$bin/vaults.json"; exit 0 ;;
  'item list') cat "$bin/items.json"; exit 0 ;;
esac
if [ "$1" = read ]; then
  for ref; do :; done
  key=\${ref#'op://${AGENT_VAULT}/'}
  [ "$key" != "$ref" ] || { echo '[ERROR] vault not found' >&2; exit 1; }
  if [ -f "$bin/leak" ] && [ "$(head -n 1 "$bin/leak")" = "$key" ]; then
    echo "[ERROR] boom token=$token value=$(tail -n 1 "$bin/leak")" >&2; exit 1
  fi
  [ -f "$bin/items/$key" ] || { echo "[ERROR] \\"\${key%%/*}\\" isn't an item in the vault" >&2; exit 1; }
  cat "$bin/items/$key"; exit 0
fi
echo '[ERROR] unsupported' >&2
exit 2
`);
});

afterAll(() => {
  rmSync(stubs, { recursive: true, force: true });
});

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'agent-secret-'));
  fakebin = join(root, 'fakebin');
  xdg = join(fakebin, 'xdg');
  work = join(root, 'work');
  home = join(root, 'home');
  for (const dir of [fakebin, xdg, work, home, join(fakebin, 'store')]) mkdirSync(dir);
  for (const stub of ['security', 'op']) symlinkSync(join(stubs, stub), join(fakebin, stub));
  // Child: proves the values arrived, reports only hashes and OP_* names.
  writeFileSync(join(fakebin, 'child.mjs'), `
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const h = (v) => (v === undefined ? null : createHash('sha256').update(v).digest('hex'));
writeFileSync(process.argv[2], JSON.stringify({
  anthropic: h(process.env.ANTHROPIC_API_KEY),
  openai: h(process.env.OPENAI_API_KEY),
  opVars: Object.keys(process.env).filter((k) => k.startsWith('OP_')),
  args: process.argv.slice(3),
}));
process.stdout.write('child ran\\n');
process.stderr.write('child stderr line\\n');
process.exit(Number(process.env.CHILD_EXIT ?? 0));
`);
  setup();
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const callerEnv = (extraEnv) => ({ PATH: `${fakebin}:${process.env.PATH}`, HOME: home, XDG_CONFIG_HOME: xdg, OP_ACCOUNT: 'should-not-pass', OP_SERVICE_ACCOUNT_TOKEN: 'parent-token-should-not-pass', ...extraEnv });

/** The real command line, for the cases that depend on process exit or the child's inherited output. */
function runCli(args, extraEnv = {}) {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: work, env: callerEnv(extraEnv), encoding: 'utf8' });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** runAgentSecret in this process. A child it starts inherits this process's stdio. */
async function run(args, { platform, extraEnv = {}, input = '' } = {}) {
  let stdout = '';
  let stderr = '';
  const io = {
    stdout: { write: (chunk) => { stdout += String(chunk); return true; } },
    stderr: { write: (chunk) => { stderr += String(chunk); return true; } },
  };
  const stdin = Readable.from(input === undefined ? [] : [input]);
  stdin.isTTY = false;
  const code = await runAgentSecret(args, { env: callerEnv(extraEnv), cwd: work, io, stdin, platform });
  return { code, stdout, stderr };
}

function filesUnder(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...filesUnder(path));
    else out.push(path);
  }
  return out;
}

/** Scans stdout, stderr and every file outside the fake binaries' config. */
function expectNoLeak(result) {
  const forbidden = [secrets.token, secrets.anthropic, secrets.openai];
  const haystacks = [['stdout', result.stdout], ['stderr', result.stderr]];
  for (const file of [...filesUnder(work), ...filesUnder(home)]) haystacks.push([file, readFileSync(file, 'utf8')]);
  for (const [where, text] of haystacks) {
    for (const value of forbidden) expect(text.includes(value), `secret found in ${where}`).toBe(false);
  }
}

function ledgerLines(path) {
  return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}

function opCalls() {
  const path = join(fakebin, 'op-calls.log');
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
}

describe('agent-secret op isolation', () => {
  it('runs op with a private HOME and config folder, never the caller\'s HOME, and removes it afterwards', () => {
    const result = runCli(['--check', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key']);
    expect(result.code).toBe(0);
    const calls = opCalls();
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.home).not.toBe(home);
      expect(call.configDir).toBe(call.home);
      expect(call.home.includes('cadence-agent-op-')).toBe(true);
      expect(existsSync(call.home)).toBe(false);
    }
  });
});

describe('agent-secret wrapper', () => {
  it('passes values to the child through the environment and never prints or writes them', () => {
    const out = join(work, 'child.json');
    const result = runCli(['--run', 'runs/r1', '--caller', 'ticket-251-runner', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key', '--env', 'OPENAI_API_KEY=op://Cadence Agents/openai-api-key/credential', '--', process.execPath, join(fakebin, 'child.mjs'), out, 'extra']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain('child ran');
    expect(result.stderr).toContain('child stderr line');
    const child = JSON.parse(readFileSync(out, 'utf8'));
    expect(child.anthropic).toBe(sha(secrets.anthropic));
    expect(child.openai).toBe(sha(secrets.openai));
    expect(child.opVars).toEqual([]);
    expect(child.args).toEqual(['extra']);

    const ledgerPath = join(work, 'runs/r1/events.jsonl');
    expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
    const lines = ledgerLines(ledgerPath);
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line).toMatchObject({ type: 'secret_access', caller: 'ticket-251-runner', vault: AGENT_VAULT, field: 'credential', outcome: 'ok' });
      expect(Number.isNaN(Date.parse(line.at))).toBe(false);
      expect(Object.keys(line).sort()).toEqual(['at', 'caller', 'env', 'field', 'item', 'outcome', 'type', 'vault']);
    }
    expect(lines.map((l) => [l.env, l.item])).toEqual([['ANTHROPIC_API_KEY', 'anthropic-api-key'], ['OPENAI_API_KEY', 'openai-api-key']]);

    const calls = opCalls();
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.tokenMatches).toBe(true);
      expect(call.opVars).toEqual(['OP_BIOMETRIC_UNLOCK_ENABLED', 'OP_CONFIG_DIR', 'OP_SERVICE_ACCOUNT_TOKEN']);
      expect(call.args.slice(0, 2)).toEqual(['read', '--no-newline']);
    }
    expectNoLeak(result);
  });

  it('refuses items outside the agent vault before calling op or the Keychain', async () => {
    for (const ref of ['op://Cadence/mcp-signing-key/private key', 'op://Personal/anthropic/credential', 'op://Private/x/y', 'a/b/c', 'item?attribute=otp']) {
      const result = await run(['--env', `ANTHROPIC_API_KEY=${ref}`, '--', process.execPath, '-e', 'process.exit(0)']);
      expect(result.code, ref).toBe(3);
      expect(result.stderr).toContain('refused ANTHROPIC_API_KEY');
      expectNoLeak(result);
    }
    expect(opCalls()).toEqual([]);
    expect(existsSync(join(home, 'security-calls.log'))).toBe(false);
    const lines = ledgerLines(join(work, '.intent/acceptance/secret-access.jsonl'));
    expect(lines).toHaveLength(5);
    expect(lines.every((l) => l.outcome === 'refused' && l.caller === 'node')).toBe(true);
    // A rejected reference is never logged or echoed.
    expect(lines.every((l) => l.item === null && l.field === null)).toBe(true);
    for (const line of lines) expect(JSON.stringify(line)).not.toMatch(/mcp-signing-key|Personal|Private|otp/);
  });

  it('refuses a raw key passed as the item reference and never logs or echoes it', async () => {
    const longKey = `sk-ant-api03-${randomBytes(48).toString('base64url')}`;
    const secretPart = (ref) => ref.replace(/^op:\/\//, '').split('/').find((p) => p.length > 20);
    const refs = [secrets.anthropic, `${secrets.openai}/credential`, longKey, `op://${secrets.anthropic}/x/y`, `op://${AGENT_VAULT}/${secrets.openai}`, `ghp_${randomBytes(18).toString('hex')}`];
    for (const ref of refs) {
      const result = await run(['--run', 'runs/raw', '--env', `ANTHROPIC_API_KEY=${ref}`, '--', process.execPath, '-e', 'process.exit(0)']);
      expect(result.code, ref).toBe(3);
      expect(result.stderr).toContain('refused ANTHROPIC_API_KEY');
      expect(result.stderr).not.toContain(secretPart(ref));
      expectNoLeak(result);
    }
    const ledger = readFileSync(join(work, 'runs/raw/events.jsonl'), 'utf8');
    for (const ref of refs) expect(ledger).not.toContain(secretPart(ref));
    expect(ledgerLines(join(work, 'runs/raw/events.jsonl')).every((l) => l.outcome === 'refused' && l.item === null)).toBe(true);
    expect(opCalls()).toEqual([]);
    expect(existsSync(join(home, 'security-calls.log'))).toBe(false);
  });

  it('refuses reserved environment names', async () => {
    for (const name of ['PATH', 'NODE_OPTIONS', 'OP_SERVICE_ACCOUNT_TOKEN', 'DYLD_INSERT_LIBRARIES']) {
      const result = await run(['--env', `${name}=anthropic-api-key`, '--', process.execPath, '-e', '0']);
      expect(result.code, name).toBe(3);
    }
    expect(opCalls()).toEqual([]);
  });

  it('stops without calling op when the Keychain has no token', async () => {
    setup({ keychainMissing: true });
    const result = await run(['--env', 'ANTHROPIC_API_KEY=anthropic-api-key', '--', process.execPath, join(fakebin, 'child.mjs'), join(work, 'child.json')]);
    expect(result.code).toBe(4);
    expect(result.stderr).toContain('docs/qa/agent-secrets.md');
    expect(result.stderr).not.toContain('SecKeychain');
    expect(opCalls()).toEqual([]);
    expect(existsSync(join(work, 'child.json'))).toBe(false);
    const [line] = ledgerLines(join(work, '.intent/acceptance/secret-access.jsonl'));
    expect(line).toMatchObject({ outcome: 'failed', reason: 'token_missing', item: 'anthropic-api-key' });
    expectNoLeak(result);
  });

  it('does not relay op errors, even if op prints the token or a value', async () => {
    setup({ leakOnError: 'openai-api-key/credential' });
    const result = await run(['--env', 'ANTHROPIC_API_KEY=anthropic-api-key', '--env', 'OPENAI_API_KEY=openai-api-key', '--', process.execPath, join(fakebin, 'child.mjs'), join(work, 'child.json')]);
    expect(result.code).toBe(5);
    expect(result.stderr).toContain('could not read "openai-api-key/credential"');
    expect(existsSync(join(work, 'child.json'))).toBe(false);
    expectNoLeak(result);
  });

  it('reports a missing item by name and does not start the child', async () => {
    const result = await run(['--env', 'ANTHROPIC_API_KEY=missing-item', '--', process.execPath, join(fakebin, 'child.mjs'), join(work, 'child.json')]);
    expect(result.code).toBe(5);
    expect(result.stderr).toContain('(item_not_found)');
    const [line] = ledgerLines(join(work, '.intent/acceptance/secret-access.jsonl'));
    expect(line).toMatchObject({ outcome: 'failed', reason: 'item_not_found', item: 'missing-item' });
    expectNoLeak(result);
  });

  it('defaults the caller to the command name and propagates the child exit code', async () => {
    const result = await run(['--run', 'runs/r2', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key', '--', process.execPath, '-e', 'process.exit(Number(process.env.CHILD_EXIT))'], { extraEnv: { CHILD_EXIT: '7' } });
    expect(result.code).toBe(7);
    expect(ledgerLines(join(work, 'runs/r2/events.jsonl'))[0]).toMatchObject({ outcome: 'ok', caller: 'node' });
    expectNoLeak(result);
  });

  // Ticket 257: the skill's Tier 1 command gives agent:secret and the runner the same
  // --run folder. The runner creates that folder itself (Ticket 247's createRun) and
  // stops with run-exists if it is already there.
  const LEDGER = fileURLToPath(new URL('../scripts/acceptance/ledger.mjs', import.meta.url));
  const runnerChild = () => {
    const path = join(fakebin, 'runner.mjs');
    writeFileSync(path, `
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const { createRun, resumeRun } = await import(${JSON.stringify(LEDGER)});
const [report, root, runId, mode] = process.argv.slice(2);
const dir = join(root, runId);
const seen = { folderBefore: existsSync(dir), pendingBefore: existsSync(dir + '.secret-access.jsonl') };
let run;
try { run = mode === 'resume' ? resumeRun({ runId, root }) : createRun({ target: 'local', runId, root, gitSha: null }); } catch (error) {
  writeFileSync(report, JSON.stringify({ ...seen, stop: error.reason ?? error.code ?? error.message })); process.exit(9);
}
const before = existsSync(join(dir, 'events.jsonl')) ? readFileSync(join(dir, 'events.jsonl'), 'utf8') : '';
seen.secretLinesWhileRunning = before.split('\\n').filter((l) => l.includes('secret_access')).length;
run.appendEvent({ type: 'runner_event', step: 'one' });
run.close();
writeFileSync(report, JSON.stringify(seen));
`);
    return path;
  };

  it('leaves a new --run folder for the runner to create, then files its access lines there', async () => {
    const report = join(work, 'runner.json');
    const result = await run(['--run', 'runs/t1-new', '--caller', 'client-runners', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key', '--env', 'OPENAI_API_KEY=openai-api-key', '--',
      process.execPath, runnerChild(), report, join(work, 'runs'), 't1-new']);
    expect(result.code).toBe(0);
    expect(JSON.parse(readFileSync(report, 'utf8'))).toEqual({ folderBefore: false, pendingBefore: true, secretLinesWhileRunning: 0 });
    const lines = ledgerLines(join(work, 'runs/t1-new/events.jsonl'));
    expect(lines.map((l) => l.type)).toEqual(['runner_event', 'secret_access', 'secret_access']);
    expect(lines.filter((l) => l.type === 'secret_access').map((l) => [l.env, l.outcome, l.caller])).toEqual([['ANTHROPIC_API_KEY', 'ok', 'client-runners'], ['OPENAI_API_KEY', 'ok', 'client-runners']]);
    expect(existsSync(join(work, 'runs/t1-new.secret-access.jsonl'))).toBe(false);
    expect(statSync(join(work, 'runs/t1-new/events.jsonl')).mode & 0o777).toBe(0o600);
    expectNoLeak(result);
  });

  it('appends straight to an existing run folder, as on a resume', async () => {
    const report = join(work, 'runner.json');
    createRun({ target: 'local', runId: 't1-old', root: join(work, 'runs'), gitSha: null }).close();
    const result = await run(['--run', 'runs/t1-old', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key', '--', process.execPath, runnerChild(), report, join(work, 'runs'), 't1-old', 'resume']);
    expect(result.code).toBe(0);
    expect(JSON.parse(readFileSync(report, 'utf8'))).toEqual({ folderBefore: true, pendingBefore: false, secretLinesWhileRunning: 1 });
    expect(ledgerLines(join(work, 'runs/t1-old/events.jsonl')).map((l) => l.type)).toEqual(['secret_access', 'runner_event']);
    expect(existsSync(join(work, 'runs/t1-old.secret-access.jsonl'))).toBe(false);
    expectNoLeak(result);
  });

  it('keeps the access lines in the run folder when the child fails before creating it', async () => {
    const result = await run(['--run', 'runs/t1-crash', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key', '--', process.execPath, '-e', 'process.exit(3)']);
    expect(result.code).toBe(3);
    expect(ledgerLines(join(work, 'runs/t1-crash/events.jsonl'))).toMatchObject([{ type: 'secret_access', outcome: 'ok', env: 'ANTHROPIC_API_KEY' }]);
    expect(existsSync(join(work, 'runs/t1-crash.secret-access.jsonl'))).toBe(false);
    expectNoLeak(result);
  });

  it('--check prints vault and item names only and needs no item value', async () => {
    const result = await run(['--check', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key']);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`service account vaults: ${AGENT_VAULT}`);
    expect(result.stdout).toContain('ANTHROPIC_API_KEY=anthropic-api-key/credential: item present');
    expect(opCalls().some((call) => call.args[0] === 'read')).toBe(false);
    expectNoLeak(result);
  });

  it('--check fails when the service account can reach an owner vault', async () => {
    setup({ vaults: [{ id: 'v1', name: AGENT_VAULT }, { id: 'v2', name: 'Cadence' }] });
    const result = await run(['--check']);
    expect(result.code).toBe(6);
    expect(result.stderr).toContain('can reach other vaults (Cadence)');
    expectNoLeak(result);
  });

  it('rejects malformed command lines with usage errors', async () => {
    expect(runCli(['--env', 'ANTHROPIC_API_KEY=anthropic-api-key']).code).toBe(2);
    expect((await run(['--', 'node'])).code).toBe(2);
    expect((await run(['--env', 'A=x', '--env', 'A=y', '--', 'node'])).code).toBe(2);
    expect((await run(['--bogus', '--', 'node'])).code).toBe(2);
    expect(opCalls()).toEqual([]);
  });

  it('never prints argument values in usage errors, even a raw key in the wrong place', async () => {
    // Alphanumeric and hyphenated keys pass a printable-label check, so the
    // message must not echo the argument at all.
    const child = ['--', process.execPath, '-e', '0'];
    const lowerKeys = [secrets.openai, `sk${randomBytes(20).toString('hex')}`];
    // Uppercase-only keys are valid environment names, so they reach the
    // duplicate-mapping check instead of the name check.
    const upperKey = `AKIA${randomBytes(10).toString('hex').toUpperCase()}`;
    const cases = [
      ...lowerKeys.flatMap((key) => [
        [key, ['--env', `${key}=OPENAI_API_KEY`, ...child]],
        [key, [key, ...child]],
      ]),
      [upperKey, [upperKey, ...child]],
      [upperKey, ['--env', `${upperKey}=openai-api-key`, '--env', `${upperKey}=openai-api-key`, ...child]],
    ];
    for (const [key, args] of cases) {
      const result = await run(args);
      expect(result.code).toBe(2);
      expect(result.stderr.includes(key), 'key echoed to stderr').toBe(false);
      expect(result.stdout.includes(key), 'key echoed to stdout').toBe(false);
    }
    expect(opCalls()).toEqual([]);
    expect(existsSync(join(home, 'security-calls.log'))).toBe(false);
  });
});

describe('agent-secret --store-token (setup step 5)', () => {
  // A realistic service-account token: ops_ plus base64url, well over the prompt's 128 bytes.
  const fakeToken = () => `ops_${randomBytes(1200).toString('base64url')}`;
  const stored = () => Object.fromEntries(readdirSync(join(fakebin, 'store')).map((key) => [key, readFileSync(join(fakebin, 'store', key), 'utf8')]));
  const securityCalls = () => {
    const path = join(home, 'security-calls.log');
    return existsSync(path) ? readFileSync(path, 'utf8') : '';
  };
  const expectTokenNowhere = (result, token) => {
    const haystacks = [result.stdout, result.stderr, securityCalls(), ...[...filesUnder(work), ...filesUnder(home)].map((f) => readFileSync(f, 'utf8'))];
    for (const text of haystacks) {
      expect(text.includes(token)).toBe(false);
      expect(text.includes(token.slice(4, 40))).toBe(false);
    }
  };

  it('stores a token over 1,500 characters from stdin, untruncated, under the service and account the wrapper reads', async () => {
    const token = fakeToken();
    expect(token.length).toBeGreaterThan(1500);
    const result = await run(['--store-token'], { platform: 'darwin', input: `${token}\n` });
    expect(result.code).toBe(0);
    expect(stored()[`${KEYCHAIN_SERVICE}|${KEYCHAIN_ACCOUNT}`]).toBe(token);
    expect(result.stdout).toContain(`stored ${token.length} characters; read back ${token.length}`);
    expect(result.stdout).toContain('--check');
    // Written through security -i on stdin: never in argv.
    expect(securityCalls()).toContain('["-i"]');
    expectTokenNowhere(result, token);
    // The wrapper then reads the same item.
    setup({ token: 'unused' });
    writeFileSync(join(fakebin, 'store', `${KEYCHAIN_SERVICE}|${KEYCHAIN_ACCOUNT}`), token);
    const check = await run(['--check'], { platform: 'darwin', input: '' });
    expect(check.stdout).toContain('token: present in the Keychain');
  });

  it('refuses tokens with the wrong shape without storing or echoing them', async () => {
    const bad = [
      '', 'ops_short', `ops_${'A'.repeat(124)}`, `sk-ant-${randomBytes(800).toString('base64url')}`, `ops_${randomBytes(600).toString('base64url')} trailing`,
      `ops_${'A'.repeat(4000)}`, `${fakeToken()}\n${fakeToken()}`,
    ];
    for (const input of bad) {
      const result = await run(['--store-token'], { platform: 'darwin', input });
      expect(result.code, input.slice(0, 12)).toBe(7);
      expect(result.stderr).toContain('agent-secret:');
      for (const part of input.split(/\s+/)) if (part.length > 12) expect(result.stderr + result.stdout).not.toContain(part.slice(4, 30));
    }
    expect(stored()).toEqual({});
    expect(securityCalls()).toBe('');
  });

  it('fails when the read-back length differs, as a prompt-truncated write would', async () => {
    setup({ truncateStore: 128 });
    const token = fakeToken();
    const result = await run(['--store-token'], { platform: 'darwin', input: token });
    expect(result.code).toBe(8);
    expect(result.stderr).toContain(`read back 128 characters, expected ${token.length}`);
    expectTokenNowhere(result, token);
  });

  it('accepts a throwaway Keychain service for tests and refuses it elsewhere', async () => {
    const token = fakeToken();
    expect((await run(['--store-token', '--keychain-service', 'cadence-agent-1password-throwaway'], { platform: 'darwin', input: token })).code).toBe(0);
    expect(stored()['cadence-agent-1password-throwaway|service-account-token']).toBe(token);
    expect((await run(['--store-token', '--keychain-service', 'Bad Name'], { platform: 'darwin', input: token })).code).toBe(2);
    expect((await run(['--keychain-service', 'x', '--', 'node'], { platform: 'darwin' })).code).toBe(2);
    expect((await run(['--store-token', '--env', 'A=anthropic-api-key'], { platform: 'darwin', input: token })).code).toBe(2);
  });

  it('documents step 5 without the truncating prompt, with the npm path, a Terminal one-liner and a redo line', () => {
    const doc = readFileSync(fileURLToPath(new URL('../docs/qa/agent-secrets.md', import.meta.url)), 'utf8');
    const step5 = doc.slice(doc.indexOf('5. Store the token'), doc.indexOf('That is all.'));
    expect(step5).toContain('pbpaste | npm run agent:secret -- --store-token');
    expect(step5).toMatch(/printf .*\| security -i/);
    expect(step5).not.toMatch(/-T \/usr\/bin\/security -w\s*\n/);
    expect(step5).toMatch(/128/);
    expect(step5).toMatch(/--check/);
  });

  it('runs the documented Terminal one-liner: stores the whole token, refuses bad shapes and prints no token', () => {
    const doc = readFileSync(fileURLToPath(new URL('../docs/qa/agent-secrets.md', import.meta.url)), 'utf8');
    const oneLiner = doc.split('\n').find((line) => line.trim().startsWith('t="$(pbpaste)"')).trim();
    expect(oneLiner).toContain(`-s ${KEYCHAIN_SERVICE} -a ${KEYCHAIN_ACCOUNT}`);
    expect(oneLiner).toContain('${#t} -ge 250 && ${#t} -le 3800');
    const clip = join(root, 'clipboard');
    const shell = (text) => {
      writeFileSync(clip, text);
      const result = spawnSync('bash', ['-c', `pbpaste() { cat ${JSON.stringify(clip)}; }; ${oneLiner}`], { env: { PATH: `${fakebin}:${process.env.PATH}`, HOME: home }, encoding: 'utf8' });
      return { code: result.status, stdout: result.stdout, stderr: result.stderr };
    };
    const token = fakeToken();
    const good = shell(token);
    expect(good.stdout.trim()).toBe(`OK: stored ${token.length} characters, read back ${token.length}`);
    expect(stored()[`${KEYCHAIN_SERVICE}|${KEYCHAIN_ACCOUNT}`]).toBe(token);
    expect(securityCalls()).toContain('["-i"]');
    expectTokenNowhere(good, token);
    for (const bad of ['ops_short', `ops_${'A'.repeat(124)}`, `sk-ant-${randomBytes(800).toString('base64url')}`, `ops_${randomBytes(600).toString('base64url')} x`]) {
      const result = shell(bad);
      expect(result.stdout).toContain('NOT OK: the clipboard does not hold an ops_ token');
      expect(result.stdout + result.stderr).not.toContain(bad.slice(4, 30));
    }
    expect(stored()[`${KEYCHAIN_SERVICE}|${KEYCHAIN_ACCOUNT}`]).toBe(token);
    setup({ truncateStore: 128 });
    const truncated = shell(token);
    expect(truncated.stdout.trim()).toBe(`NOT OK: read back 128 characters, expected ${token.length}`);
    expectTokenNowhere(truncated, token);
  });
});

describe('agent-secret Linux token file store', () => {
  const fakeToken = () => `ops_${randomBytes(1200).toString('base64url')}`;

  it('resolves the token file path from XDG_CONFIG_HOME or HOME/.config', () => {
    expect(tokenFilePath(KEYCHAIN_SERVICE, { XDG_CONFIG_HOME: '/srv/xdg', HOME: '/home/dev' })).toBe(`/srv/xdg/cadence-agent/${KEYCHAIN_SERVICE}.token`);
    expect(tokenFilePath(KEYCHAIN_SERVICE, { HOME: '/home/dev' })).toBe(`/home/dev/.config/cadence-agent/${KEYCHAIN_SERVICE}.token`);
    expect(tokenFilePath('custom-service', { XDG_CONFIG_HOME: 'relative/path', HOME: '/home/dev' })).toBe('/home/dev/.config/cadence-agent/custom-service.token');
    expect(tokenFilePath(KEYCHAIN_SERVICE, {})).toBeNull();
  });

  it('stores a token to a mode-0600 file in a mode-0700 directory and reads it back in --check', async () => {
    const linuxXdg = join(root, 'linux-xdg');
    const token = fakeToken();
    const stored = await run(['--store-token'], { platform: 'linux', extraEnv: { XDG_CONFIG_HOME: linuxXdg }, input: `${token}\n` });
    expect(stored.code).toBe(0);
    const expectedPath = join(linuxXdg, 'cadence-agent', `${KEYCHAIN_SERVICE}.token`);
    expect(stored.stdout).toContain(`stored ${token.length} characters; read back ${token.length}`);
    expect(stored.stdout).toContain(expectedPath);
    expect(stored.stdout).not.toContain(token);
    expect(stored.stderr).not.toContain(token);
    expect(statSync(join(linuxXdg, 'cadence-agent')).mode & 0o777).toBe(0o700);
    expect(statSync(expectedPath).mode & 0o777).toBe(0o600);
    expect(readFileSync(expectedPath, 'utf8').trim()).toBe(token);
    expect(existsSync(join(home, 'security-calls.log'))).toBe(false);

    setup({ token });
    const check = await run(['--check', '--env', 'ANTHROPIC_API_KEY=anthropic-api-key'], { platform: 'linux', extraEnv: { XDG_CONFIG_HOME: linuxXdg } });
    expect(check.code).toBe(0);
    expect(check.stdout).toContain(`token: present in ${expectedPath}`);
    expect(check.stdout).toContain(`service account vaults: ${AGENT_VAULT}`);
    expect(check.stdout).not.toContain(token);
    expectNoLeak(check);
  });

  it('refuses to read a Linux token file whose permissions are group- or world-accessible', async () => {
    const linuxXdg = join(root, 'linux-loose');
    const token = fakeToken();
    expect((await run(['--store-token'], { platform: 'linux', extraEnv: { XDG_CONFIG_HOME: linuxXdg }, input: token })).code).toBe(0);
    const filePath = join(linuxXdg, 'cadence-agent', `${KEYCHAIN_SERVICE}.token`);
    chmodSync(filePath, 0o644);
    const result = await run(['--check'], { platform: 'linux', extraEnv: { XDG_CONFIG_HOME: linuxXdg } });
    expect(result.code).toBe(4);
    expect(result.stderr).toContain('chmod 600');
    expect(result.stderr).not.toContain(token);
    expect(opCalls()).toEqual([]);
  });

  it('stops with exit 4 when the Linux token file is missing', async () => {
    const linuxXdg = join(root, 'linux-empty');
    const result = await run(['--check'], { platform: 'linux', extraEnv: { XDG_CONFIG_HOME: linuxXdg } });
    expect(result.code).toBe(4);
    expect(result.stderr).toContain('docs/qa/agent-secrets.md');
    expect(opCalls()).toEqual([]);
  });

  it('supports --keychain-service for named token files on Linux', async () => {
    const linuxXdg = join(root, 'linux-named');
    const token = fakeToken();
    const res = await run(['--store-token', '--keychain-service', 'cadence-agent-1password-throwaway'], { platform: 'linux', extraEnv: { XDG_CONFIG_HOME: linuxXdg }, input: token });
    expect(res.code).toBe(0);
    expect(existsSync(join(linuxXdg, 'cadence-agent', 'cadence-agent-1password-throwaway.token'))).toBe(true);
  });
});

describe('agent-secret parsing', () => {
  it('parses references inside the agent vault', () => {
    expect(parseSecretRef('anthropic-api-key')).toEqual({ vault: AGENT_VAULT, item: 'anthropic-api-key', field: 'credential' });
    expect(parseSecretRef('openai-api-key/password')).toEqual({ vault: AGENT_VAULT, item: 'openai-api-key', field: 'password' });
    expect(parseSecretRef(`op://${AGENT_VAULT}/x/y`)).toEqual({ vault: AGENT_VAULT, item: 'x', field: 'y' });
  });

  it('refuses other vaults and malformed references', () => {
    for (const ref of ['op://Cadence/x/y', 'op://cadence agents/x/y', '', 'a/b/c', '../x', 'x?attribute=otp', 'op://Cadence Agents/x/y/z']) {
      expect(() => parseSecretRef(ref), ref).toThrow();
    }
  });

  it('refuses references shaped like a secret, and its message never contains the reference', () => {
    for (const ref of ['sk-ant-FAKE-0123456789abcdef01234567', 'sk-proj-FAKE-abcdef/credential', 'anthropic-api-key/sk-FAKE-0123456789', 'ops_FAKEFAKEFAKE1234', 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdef0123', `op://sb_secret_FAKE123456/x/y`]) {
      let error;
      try { parseSecretRef(ref); } catch (caught) { error = caught; }
      expect(error, ref).toMatchObject({ code: 'refused' });
      for (const part of ref.replace(/^op:\/\//, '').split('/')) if (part.length > 6) expect(error.message).not.toContain(part);
    }
    expect(parseSecretRef('anthropic-api-key')).toMatchObject({ item: 'anthropic-api-key' });
  });

  it('collects refusals instead of throwing so they reach the ledger', () => {
    const parsed = parseCli(['--env', 'A=op://Cadence/k/v', '--', 'node']);
    expect(parsed.refusals).toHaveLength(1);
    expect(parsed.specs).toHaveLength(0);
  });

  it('classifies op errors into fixed reasons', () => {
    expect(classifyOpError('"x" isn\'t an item in the "Cadence Agents" vault', 1)).toBe('item_not_found');
    expect(classifyOpError('"Cadence Agents" isn\'t a vault in this account', 1)).toBe('vault_not_accessible');
    expect(classifyOpError('invalid token', 1)).toBe('token_rejected');
    expect(classifyOpError('', 127)).toBe('op_not_found');
    expect(classifyOpError('something else', 1)).toBe('op_failed');
  });
});
