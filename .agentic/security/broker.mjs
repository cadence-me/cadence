#!/usr/bin/env node
// The trusted launcher supplies both arguments. Only the JSON request comes from its client.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { appendAudit, contextForPaths, validateHistory } from './history.mjs';
import { readBoundedJson } from './input.mjs';

const MAX_HISTORY_BYTES = 32 * 1024 * 1024;
const MAX_ATTEMPTS = 12;
const commitIdentity = 'Cadence security broker';
const commitEmail = 'security-broker@localhost';

class BrokerError extends Error {}

function requireKeys(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))) {
    throw new BrokerError('Invalid broker request.');
  }
}

function repository(path) {
  if (!isAbsolute(path)) throw new BrokerError('A private repository root is required.');
  const root = realpathSync(path);
  // Ignore inherited Git repository selectors, system/user config, signing settings and hooks.
  const env = {
    PATH: process.env.PATH, LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: commitIdentity, GIT_COMMITTER_NAME: commitIdentity,
    GIT_AUTHOR_EMAIL: commitEmail, GIT_COMMITTER_EMAIL: commitEmail,
  };
  const invoke = (args, input) => spawnSync('git', [
    '-C', root, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args,
  ], { env, input, maxBuffer: MAX_HISTORY_BYTES, timeout: 15_000 });
  const git = (args, input) => {
    const result = invoke(args, input);
    if (result.error || result.status !== 0) throw new BrokerError('Private Git repository operation failed.');
    return result.stdout;
  };
  const text = (args, input) => git(args, input).toString('utf8').replace(/\n$/, '');
  const bare = text(['rev-parse', '--is-bare-repository']) === 'true';
  const resolved = text(['rev-parse', bare ? '--absolute-git-dir' : '--show-toplevel']);
  if (realpathSync(resolved) !== root) throw new BrokerError('A private repository root is required.');
  return { git, text, invoke };
}

function snapshot(repo, ref) {
  const parent = repo.text(['rev-parse', '--verify', ref + '^{commit}']);
  // Latin-1 round-trips Git's raw path bytes, including sibling names that are not UTF-8.
  const entries = repo.git(['ls-tree', '-z', parent]).toString('latin1').split('\0');
  const index = entries.findIndex(entry => entry.slice(entry.indexOf('\t') + 1) === 'history.json');
  const match = /^(100644|100755) blob ([0-9a-f]{40}|[0-9a-f]{64})\thistory\.json$/.exec(entries[index] ?? '');
  if (!match) throw new BrokerError('Private HEAD must contain a regular history.json file.');
  const raw = repo.git(['cat-file', 'blob', match[2]]);
  let history;
  try {
    history = validateHistory(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)));
  } catch {
    throw new BrokerError('Private history failed validation.');
  }
  return { parent, entries, index, mode: match[1], history };
}

async function record(repo, batch) {
  requireKeys(batch, ['runs', 'observations']);
  if (!Array.isArray(batch.runs) || !Array.isArray(batch.observations)) throw new BrokerError('Invalid audit batch.');
  const ref = repo.text(['symbolic-ref', '--quiet', 'HEAD']);
  if (!ref.startsWith('refs/heads/')) throw new BrokerError('The private repository must select a branch for recording.');
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const { parent, entries, index, mode, history } = snapshot(repo, ref);
    let updated;
    try {
      updated = appendAudit(history, batch);
    } catch {
      throw new BrokerError('Audit batch conflicts with history or failed validation.');
    }
    if (history === updated) return { recorded: false, revision: parent };
    const data = Buffer.from(JSON.stringify(updated, null, 2) + '\n');
    if (data.length > MAX_HISTORY_BYTES) throw new BrokerError('Private history exceeds the size limit.');
    const blob = repo.text(['hash-object', '-w', '--stdin'], data);
    entries[index] = mode + ' blob ' + blob + '\thistory.json';
    const tree = repo.text(['mktree', '-z'], Buffer.from(entries.join('\0'), 'latin1'));
    const commit = repo.text(['commit-tree', tree, '-p', parent, '-m', 'Record security audit']);
    const result = repo.invoke(['update-ref', ref, commit, parent]);
    if (!result.error && result.status === 0) return { recorded: true, revision: commit };
    // A racing writer may still hold the ref lock. Re-read and merge the original batch.
    if (attempt + 1 < MAX_ATTEMPTS) await delay(15 * (attempt + 1));
  }
  throw new BrokerError('Private history update failed after bounded retries.');
}

async function main() {
  const [role, path, ...extra] = process.argv.slice(2);
  if (!['read', 'record'].includes(role) || !path || extra.length) throw new BrokerError('Invalid broker launcher arguments.');
  let request;
  try { request = await readBoundedJson(process.stdin); }
  catch { throw new BrokerError('Invalid or oversized broker input.'); }
  if (request?.op === 'context') {
    requireKeys(request, ['op', 'paths']);
    if (!Array.isArray(request.paths)) throw new BrokerError('A paths array is required.');
    const { history } = snapshot(repository(path), 'HEAD');
    try { return contextForPaths(history, request.paths); }
    catch { throw new BrokerError('Invalid context paths.'); }
  }
  if (request?.op === 'record' && role === 'read') throw new BrokerError('The read role cannot record.');
  if (request?.op !== 'record') throw new BrokerError('Invalid broker operation.');
  requireKeys(request, ['op', 'batch']);
  return record(repository(path), request.batch);
}

try {
  process.stdout.write(JSON.stringify(await main()) + '\n');
} catch (error) {
  process.stderr.write((error instanceof BrokerError ? error.message : 'Private broker operation failed.') + '\n');
  process.exitCode = 1;
}
