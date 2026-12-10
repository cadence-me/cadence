// scripts/codegen/mcp-contract.generator.mjs and the contract lock rules in
// scripts/codegen/mcp-contract-lock.mjs. The rules run on in-memory entries built
// from the real registry with one deliberate change each; the generator runs
// against this checkout, with Git replaced where a test needs a merge base.
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as contract from '@cadence/core/integration';
import { runCodegen } from '../scripts/codegen.mjs';
import {
  CONTRACT_VERSION_TOKEN, DEVELOPER_REFERENCE_PATH, FIXTURE_DIRECTORY, MANIFEST_PATH, generator, parseFixture,
} from '../scripts/codegen/mcp-contract.generator.mjs';
import { LOCK_PATH, bumpBetween, checkLock, contractChanges, formatJson, lockEntry, nextLock } from '../scripts/codegen/mcp-contract-lock.mjs';

const repoRoot = resolve(import.meta.dirname, '..');
const committedLock = JSON.parse(readFileSync(resolve(repoRoot, LOCK_PATH), 'utf8'));
const PUBLISHED = contract.INTEGRATION_CONTRACT_VERSION;
const ALONGSIDE = contract.INTEGRATION_ALONGSIDE_CONTRACT_VERSION;

/**
 * The loaded contract with one change: `edit` maps the operation list (published
 * edition; the alongside edition gets the same change), and the versions can move.
 */
function variant({ edit = (operations) => operations, version = PUBLISHED, alongsideVersion = ALONGSIDE } = {}) {
  const operationsFor = (options) => edit(contract.INTEGRATION_OPERATION_NAMES.map((name) => contract.integrationOperationFor(name, options)));
  const descriptors = (options) => operationsFor(options).map((operation) => ({
    name: operation.name, title: operation.title, description: operation.description,
    inputSchema: operation.input.schema, outputSchema: operation.output.schema, annotations: { ...operation.annotations },
  }));
  const find = (name, options) => operationsFor(options).find((operation) => operation.name === name);
  return {
    ...contract,
    INTEGRATION_OPERATION_NAMES: operationsFor({}).map((operation) => operation.name),
    integrationContractVersion: (options = {}) => (options.alongside ? alongsideVersion : version),
    integrationOperationFor: (name, options = {}) => find(name, options),
    getIntegrationOperation: (name) => find(name, {}),
    listIntegrationToolDescriptors: (options = {}) => descriptors(options),
  };
}
const entries = (loaded) => ({ published: lockEntry(loaded), alongside: lockEntry(loaded, { alongside: true }) });
/** checkLock as it runs after the lock is merged: every committed entry is on origin/main. */
const afterMerge = (loaded) => checkLock({ committed: committedLock, base: committedLock, current: entries(loaded) });

const echo = (since) => ({
  ...contract.INTEGRATION_OPERATIONS.list_categories, name: 'get_prototype_echo', title: 'Get prototype echo',
  description: 'Returns the text it was given. It reads no account data and changes nothing.', since,
});
const withDescription = (name, text) => (operations) => operations.map((operation) => (operation.name === name ? { ...operation, description: text } : operation));

describe('mcp-contract generator', () => {
  it('keeps every committed output equal to the registry, and the lock rules pass', async () => {
    const result = await runCodegen({ root: repoRoot, check: true, only: 'mcp-contract' });
    expect(result.stderr).toBe('');
    expect(result).toMatchObject({ exitCode: 0, outputs: 4, failures: [] });
  });

  it('reports a stale manifest by path and generator (replaces the mirror equality tests)', async () => {
    const drifted = {
      ...generator,
      async generate(ctx) {
        const { outputs } = await generator.generate(ctx);
        return { outputs: outputs.map((output) => (output.path === MANIFEST_PATH ? { ...output, content: output.content.replace('"fetch", "access": "read"', '"fetch", "access": "write"') } : output)) };
      },
    };
    const result = await runCodegen({ root: repoRoot, check: true, generators: [drifted] });
    expect(result.exitCode).toBe(1);
    expect(result.stale).toEqual([expect.objectContaining({ path: MANIFEST_PATH, generator: 'mcp-contract' })]);
    expect(result.stderr).toContain(`${MANIFEST_PATH} [file] by mcp-contract from packages/core/src/integration/`);
  });

  it('writes the manifest in registry order with access, scope and the transport names', () => {
    const manifest = JSON.parse(readFileSync(resolve(repoRoot, MANIFEST_PATH), 'utf8'));
    expect(manifest.operations.map((operation) => operation.name)).toEqual([...contract.INTEGRATION_OPERATION_NAMES]);
    for (const operation of manifest.operations) {
      expect(operation).toEqual({ name: operation.name, access: contract.INTEGRATION_OPERATIONS[operation.name].access, scope: contract.INTEGRATION_OPERATIONS[operation.name].scope });
    }
    expect(manifest).toMatchObject({ contractVersion: PUBLISHED, alongsideContractVersion: ALONGSIDE, scopes: [...contract.INTEGRATION_SCOPE_LIST] });
    expect(manifest.transport.tools).toEqual(['show_day']);
  });

  it('substitutes the contract version into fixtures, so a bump edits none of them', () => {
    expect(parseFixture(`{"contract_version": "${CONTRACT_VERSION_TOKEN}"}`, '9.9.9')).toEqual({ contract_version: '9.9.9' });
    const files = ['errors.json', ...readdirSync(resolve(repoRoot, FIXTURE_DIRECTORY)).map((file) => `operations/${file}`)];
    for (const file of files) {
      const text = readFileSync(resolve(repoRoot, 'tests/fixtures/integration', file), 'utf8');
      for (const [, value] of text.matchAll(/"contract_version": ("[^"]*")/g)) expect(JSON.parse(value), file).toBe(CONTRACT_VERSION_TOKEN);
    }
    const reference = JSON.parse(readFileSync(resolve(repoRoot, DEVELOPER_REFERENCE_PATH), 'utf8'));
    const page = reference.tools.find((tool) => tool.title === 'get_account_context').markdown;
    expect(page).toContain(`"contract_version": "${PUBLISHED}"`);
    expect(page).not.toContain(CONTRACT_VERSION_TOKEN);
  });
});

describe('contract lock entries', () => {
  it('records each tool in order with its since, and the published tools/list hash', () => {
    const entry = committedLock.published.find((item) => item.version === PUBLISHED);
    expect(entry.tools.map((tool) => [tool.name, tool.since])).toEqual(contract.INTEGRATION_OPERATION_NAMES.map((name) => [name, contract.INTEGRATION_OPERATIONS[name].since]));
    expect(entry).toEqual(lockEntry(contract));
    expect(committedLock.alongside.find((item) => item.version === ALONGSIDE)).toEqual(lockEntry(contract, { alongside: true }));
  });

  it('passes the current registry against a merged lock', () => {
    expect(afterMerge(contract)).toEqual([]);
  });
});

describe('rule R1: a merged version never changes (replaces the version literal and the tools/list hash pin)', () => {
  it('fails a description change without a version bump and asks for a patch', () => {
    const failures = afterMerge(variant({ edit: withDescription('get_timeline', 'Reworded description of the Timeline tool for this test only.') }));
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain(`contract ${PUBLISHED} is frozen`);
    expect(failures[0]).toContain('title or description wording of get_timeline changed');
    expect(failures[0]).toContain('at least a patch bump');
    expect(failures[0]).toContain('set INTEGRATION_CONTRACT_VERSION in packages/core/src/integration/version.ts to 1.8.1 or higher');
    // The alongside edition is built from the same registry, so it changed too.
    expect(failures[1]).toContain(`alongside edition ${ALONGSIDE} is frozen`);
  });

  it('fails a schema change without a version bump and asks for a minor', () => {
    const edit = (operations) => operations.map((operation) => (operation.name === 'list_periods'
      ? { ...operation, input: { ...operation.input, schema: { ...operation.input.schema, maxProperties: 9 } } } : operation));
    const [failure] = afterMerge(variant({ edit }));
    expect(failure).toContain('schema, annotations, scope or errors of list_periods changed');
    expect(failure).toContain('at least a minor bump');
  });

  it('fails a reordered tools/list without a bump (replaces the pinned name order)', () => {
    const edit = (operations) => [operations[1], operations[0], ...operations.slice(2)];
    expect(afterMerge(variant({ edit }))[0]).toContain('tools/list order changed');
  });

  it('fails an added tool without a bump and names the since to set', () => {
    const [failure] = afterMerge(variant({ edit: (operations) => [...operations, echo('1.0.0')] }));
    expect(failure).toContain('added tool get_prototype_echo');
    expect(failure).toContain('to 1.9.0 or higher, give each added tool since: "1.9.0"');
  });

  it('treats every committed entry as frozen when Git cannot name a merge base', () => {
    const failures = checkLock({ committed: committedLock, base: undefined, current: entries(variant({ edit: withDescription('fetch', 'Reworded fetch description for this test only, long enough.') })) });
    expect(failures[0]).toContain(`contract ${PUBLISHED} is frozen`);
  });
});

describe('rule R3: the bump matches the change (replaces the name list and the since map)', () => {
  it('accepts an added tool with a minor bump, since equal to it, and the alongside edition above it', () => {
    expect(afterMerge(variant({ edit: (operations) => [...operations, echo('1.9.0')], version: '1.9.0', alongsideVersion: '1.10.0' }))).toEqual([]);
  });

  it('refuses an added tool with only a patch bump', () => {
    const failures = afterMerge(variant({ edit: (operations) => [...operations, echo('1.8.1')], version: '1.8.1' }));
    expect(failures.join('\n')).toContain(`contract ${PUBLISHED} -> 1.8.1 is a patch bump, but added tool get_prototype_echo needs at least a minor bump`);
  });

  it('refuses an added tool whose since is not the new version', () => {
    const failures = afterMerge(variant({ edit: (operations) => [...operations, echo('1.0.0')], version: '1.9.0', alongsideVersion: '1.10.0' }));
    expect(failures).toEqual([expect.stringContaining('get_prototype_echo is new in 1.9.0 but its since is "1.0.0"')]);
  });

  it('refuses a changed since on an existing tool', () => {
    const edit = (operations) => operations.map((operation) => (operation.name === 'list_periods' ? { ...operation, since: '1.0.0' } : operation));
    const failures = afterMerge(variant({ edit, version: '1.8.1', alongsideVersion: '1.10.0' }));
    expect(failures).toEqual([expect.stringContaining('list_periods changed its since from "1.8.0" to "1.0.0"')]);
  });

  it('needs a major bump to remove or rename a tool', () => {
    const removed = (operations) => operations.filter((operation) => operation.name !== 'list_categories');
    expect(afterMerge(variant({ edit: removed, version: '1.9.0', alongsideVersion: '1.10.0' })).join('\n')).toContain('removed tool list_categories needs at least a major bump');
    expect(afterMerge(variant({ edit: removed, version: '2.0.0', alongsideVersion: '2.1.0' }))).toEqual([]);
    const renamed = (operations) => operations.map((operation) => (operation.name === 'search' ? { ...operation, name: 'find', since: '1.9.0' } : operation));
    expect(afterMerge(variant({ edit: renamed, version: '1.9.0', alongsideVersion: '1.10.0' })).join('\n')).toContain('removed tool search; added tool find needs at least a major bump');
  });

  it('refuses a version below the newest merged one', () => {
    expect(afterMerge(variant({ version: '1.7.0' }))[0]).toContain('version 1.7.0 is not above 1.8.0');
  });

  it('classifies bumps', () => {
    expect([bumpBetween('1.8.0', '1.8.0'), bumpBetween('1.8.0', '1.8.1'), bumpBetween('1.8.0', '1.9.0'), bumpBetween('1.8.0', '2.0.0'), bumpBetween('1.8.0', '1.7.9')])
      .toEqual(['none', 'patch', 'minor', 'major', 'backward']);
    expect(contractChanges(lockEntry(contract), lockEntry(contract)).bump).toBe('none');
  });
});

describe('rule R2: merged lock entries are append-only', () => {
  const rewritten = structuredClone(committedLock);
  rewritten.published[0].tools[0].since = '0.9.0';

  it('fails when a merged entry is edited or removed', () => {
    const current = entries(contract);
    expect(checkLock({ committed: rewritten, base: committedLock, current }).join('\n')).toContain(`changed the published entry for ${PUBLISHED}, which is on origin/main`);
    const emptied = { ...committedLock, published: [] };
    expect(checkLock({ committed: emptied, base: committedLock, current }).join('\n')).toContain(`lost the published entry for ${PUBLISHED}`);
  });

  it('never rewrites a merged entry: codegen keeps it and the check names the fix', async () => {
    const next = nextLock({ frozen: committedLock, current: entries(variant({ edit: withDescription('search', 'Changed search description for this test, long enough.') })), generatedFrom: committedLock.generatedFrom });
    expect(next).toEqual(committedLock);
    // End to end: the merge base holds a lock whose entry no longer matches the registry.
    const base = structuredClone(committedLock);
    base.published[0].contractSha256 = '0'.repeat(64);
    base.published[0].tools[0].text = '0'.repeat(16);
    const git = { mergeBase: () => 'f'.repeat(40), show: (ref, path) => (path === LOCK_PATH ? formatJson(base) : null) };
    const result = await runCodegen({ root: repoRoot, check: true, generators: [generator], git });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`contract ${PUBLISHED} is frozen (its lock entry is on origin/main) but the contract changed: title or description wording of get_account_context changed`);
    expect(result.stderr).toContain(`changed the published entry for ${PUBLISHED}, which is on origin/main`);
  });

  it('appends a new version and drops versions that were never merged', () => {
    const current = entries(variant({ edit: (operations) => [...operations, echo('1.9.0')], version: '1.9.0', alongsideVersion: '1.10.0' }));
    const next = nextLock({ frozen: committedLock, current, generatedFrom: 'x' });
    expect(next.published.map((entry) => entry.version)).toEqual([PUBLISHED, '1.9.0']);
    expect(next.alongside.map((entry) => entry.version)).toEqual([ALONGSIDE, '1.10.0']);
    const unmerged = nextLock({ frozen: { published: [], alongside: [] }, current: entries(contract), generatedFrom: 'x' });
    expect(unmerged.published.map((entry) => entry.version)).toEqual([PUBLISHED]);
  });

  it('runs without Git data and skips only R2', async () => {
    const result = await runCodegen({ root: repoRoot, check: true, generators: [generator], git: null });
    expect(result.exitCode).toBe(0);
  });
});

describe('rule R4: the alongside edition is numbered above the published contract', () => {
  it('fails when a published bump reaches the alongside version', () => {
    const failures = afterMerge(variant({ edit: (operations) => [...operations, echo('1.9.0')], version: '1.9.0', alongsideVersion: '1.9.0' }));
    expect(failures.join('\n')).toContain('Rule R4');
    expect(failures.join('\n')).toContain('set INTEGRATION_ALONGSIDE_CONTRACT_VERSION in packages/core/src/integration/editions.ts to 1.10.0 or higher');
  });
});
