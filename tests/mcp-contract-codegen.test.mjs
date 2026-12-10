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
import {
  LOCK_PATH, bumpBetween, checkLock, compareVersions, contractChanges, formatJson, lockEntry, nextLock, nextVersion,
} from '../scripts/codegen/mcp-contract-lock.mjs';

const repoRoot = resolve(import.meta.dirname, '..');
const committedLock = JSON.parse(readFileSync(resolve(repoRoot, LOCK_PATH), 'utf8'));
// No version or tool count is written here: every expectation follows the registry, so a
// contract bump or a new tool edits nothing in this file.
const PUBLISHED = contract.INTEGRATION_CONTRACT_VERSION;
const ALONGSIDE = contract.INTEGRATION_ALONGSIDE_CONTRACT_VERSION;
const [PATCH, MINOR, MAJOR] = ['patch', 'minor', 'major'].map((bump) => nextVersion(PUBLISHED, bump));
/** An alongside version above both the merged one and `published`, by at least `bump` from the merged one. */
const alongsideAbove = (published, bump = 'minor') => nextVersion(compareVersions(published, ALONGSIDE) > 0 ? published : ALONGSIDE, bump);
/** A version below every merged one that the lock does not hold (a merged older version would trip R1 instead). */
const BELOW = '0.0.1';
const [FIRST, SECOND, THIRD] = contract.INTEGRATION_OPERATION_NAMES;
const lockFor = (lock, sequence, version) => lock[sequence].find((item) => item.version === version);

/**
 * The loaded contract with one change: `edit` maps the operation list (published
 * edition; the alongside edition gets the same change), and the versions can move.
 */
function variant({ edit = (operations) => operations, version = PUBLISHED, alongsideVersion = ALONGSIDE } = {}) {
  // A bump rewrites the version consts and the alongside notes, as version.ts and editions.ts do;
  // `since` and past versions named in descriptions stay.
  const marks = [[`"${PUBLISHED}"`, '\u0000P', `"${version}"`], [`"${ALONGSIDE}"`, '\u0000A', `"${alongsideVersion}"`],
    [`(contract ${ALONGSIDE})`, '\u0000N', `(contract ${alongsideVersion})`]];
  const swap = (value) => {
    let text = JSON.stringify(value);
    for (const [from, mark] of marks) text = text.replaceAll(from, mark);
    for (const [, mark, to] of marks) text = text.replaceAll(mark, to);
    return JSON.parse(text);
  };
  const operationsFor = (options) => edit(contract.INTEGRATION_OPERATION_NAMES.map((name) => {
    const operation = contract.integrationOperationFor(name, options);
    return { ...swap(operation), since: operation.since };
  }));
  const descriptors = (options) => operationsFor(options).map((operation) => ({
    name: operation.name, title: operation.title, description: operation.description,
    inputSchema: operation.input.schema, outputSchema: operation.output.schema, annotations: { ...operation.annotations },
  }));
  const find = (name, options) => operationsFor(options).find((operation) => operation.name === name);
  return {
    ...contract,
    integrationErrorSchema: swap(contract.integrationErrorSchema),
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

/** A read tool the registry never holds, added at the end. */
const PROBE = 'zz_lock_rule_probe';
const probe = (since) => (operations) => [...operations, {
  ...contract.INTEGRATION_OPERATIONS[FIRST], name: PROBE, title: 'Lock rule probe',
  description: 'Returns nothing useful. It exists only inside tests/mcp-contract-codegen.test.mjs.', since,
}];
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
    const failures = afterMerge(variant({ edit: withDescription(THIRD, 'Reworded description of this tool for tests/mcp-contract-codegen.test.mjs only.') }));
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain(`contract ${PUBLISHED} is frozen`);
    expect(failures[0]).toContain(`title or description wording of ${THIRD} changed`);
    expect(failures[0]).toContain('at least a patch bump');
    expect(failures[0]).toContain(`set INTEGRATION_CONTRACT_VERSION in packages/core/src/integration/version.ts to ${PATCH} or higher`);
    // The alongside edition is built from the same registry, so it changed too.
    expect(failures[1]).toContain(`alongside edition ${ALONGSIDE} is frozen`);
  });

  it('fails a schema change without a version bump and asks for a minor', () => {
    const edit = (operations) => operations.map((operation) => (operation.name === SECOND
      ? { ...operation, input: { ...operation.input, schema: { ...operation.input.schema, maxProperties: 9 } } } : operation));
    const [failure] = afterMerge(variant({ edit }));
    expect(failure).toContain(`schema, annotations, scope or errors of ${SECOND} changed`);
    expect(failure).toContain('at least a minor bump');
  });

  it('fails a reordered tools/list without a bump (replaces the pinned name order)', () => {
    const edit = (operations) => [operations[1], operations[0], ...operations.slice(2)];
    expect(afterMerge(variant({ edit }))[0]).toContain('tools/list order changed');
  });

  it('fails an added tool without a bump and names the since to set', () => {
    const [failure] = afterMerge(variant({ edit: probe('1.0.0') }));
    expect(failure).toContain(`added tool ${PROBE}`);
    expect(failure).toContain(`to ${MINOR} or higher, give each added tool since: "${MINOR}"`);
  });

  it('treats every committed entry as frozen when Git cannot name a merge base', () => {
    const failures = checkLock({ committed: committedLock, base: undefined, current: entries(variant({ edit: withDescription(FIRST, 'Reworded description for tests/mcp-contract-codegen.test.mjs only.') })) });
    expect(failures[0]).toContain(`contract ${PUBLISHED} is frozen`);
  });
});

describe('rule R3: the bump matches the change (replaces the name list and the since map)', () => {
  it('accepts an added tool with a minor bump, since equal to it, and the alongside edition above it', () => {
    expect(afterMerge(variant({ edit: probe(MINOR), version: MINOR, alongsideVersion: alongsideAbove(MINOR) }))).toEqual([]);
  });

  it('refuses an added tool with only a patch bump', () => {
    const failures = afterMerge(variant({ edit: probe(PATCH), version: PATCH, alongsideVersion: alongsideAbove(PATCH) }));
    expect(failures).toEqual([expect.stringContaining(`contract ${PUBLISHED} -> ${PATCH} is a patch bump, but added tool ${PROBE} needs at least a minor bump`)]);
  });

  it('refuses an added tool whose since is not the new version', () => {
    const failures = afterMerge(variant({ edit: probe('1.0.0'), version: MINOR, alongsideVersion: alongsideAbove(MINOR) }));
    expect(failures).toEqual([expect.stringContaining(`${PROBE} is new in ${MINOR} but its since is "1.0.0"`)]);
  });

  it('refuses a changed since on an existing tool', () => {
    const since = contract.INTEGRATION_OPERATIONS[SECOND].since;
    const edit = (operations) => operations.map((operation) => (operation.name === SECOND ? { ...operation, since: '0.1.0' } : operation));
    const failures = afterMerge(variant({ edit, version: PATCH, alongsideVersion: alongsideAbove(PATCH) }));
    expect(failures).toEqual([expect.stringContaining(`${SECOND} changed its since from "${since}" to "0.1.0"`)]);
  });

  it('needs a major bump to remove or rename a tool', () => {
    const removed = (operations) => operations.filter((operation) => operation.name !== THIRD);
    expect(afterMerge(variant({ edit: removed, version: MINOR, alongsideVersion: alongsideAbove(MINOR) })).join('\n')).toContain(`removed tool ${THIRD} needs at least a major bump`);
    expect(afterMerge(variant({ edit: removed, version: MAJOR, alongsideVersion: alongsideAbove(MAJOR, 'major') }))).toEqual([]);
    const renamed = (operations) => operations.map((operation) => (operation.name === THIRD ? { ...operation, name: PROBE, since: MINOR } : operation));
    expect(afterMerge(variant({ edit: renamed, version: MINOR, alongsideVersion: alongsideAbove(MINOR) })).join('\n')).toContain(`removed tool ${THIRD}; added tool ${PROBE} needs at least a major bump`);
  });

  it('refuses a version below the newest merged one', () => {
    expect(committedLock.published.some((entry) => entry.version === BELOW)).toBe(false);
    expect(afterMerge(variant({ version: BELOW }))[0]).toContain(`version ${BELOW} is not above ${PUBLISHED}`);
  });

  it('sees a version bump alone as no change to any tool or section, so a patch bump passes', () => {
    const bumped = variant({ version: PATCH, alongsideVersion: alongsideAbove(PATCH, 'patch') });
    expect(afterMerge(bumped)).toEqual([]);
    expect(contractChanges(lockEntry(contract), lockEntry(bumped))).toEqual({ bump: 'patch', changes: ['contract text changed'], problems: [] });
  });

  it('classifies bumps', () => {
    expect([bumpBetween('1.8.0', '1.8.0'), bumpBetween('1.8.0', '1.8.1'), bumpBetween('1.8.0', '1.9.0'), bumpBetween('1.8.0', '2.0.0'), bumpBetween('1.8.0', '1.7.9')])
      .toEqual(['none', 'patch', 'minor', 'major', 'backward']);
    expect(contractChanges(lockEntry(contract), lockEntry(contract)).bump).toBe('none');
  });
});

describe('rule R2: merged lock entries are append-only', () => {
  const rewritten = structuredClone(committedLock);
  lockFor(rewritten, 'published', PUBLISHED).tools[0].since = '0.1.0';

  it('fails when a merged entry is edited or removed', () => {
    const current = entries(contract);
    expect(checkLock({ committed: rewritten, base: committedLock, current }).join('\n')).toContain(`changed the published entry for ${PUBLISHED}, which is on origin/main`);
    const emptied = { ...committedLock, published: committedLock.published.filter((entry) => entry.version !== PUBLISHED) };
    expect(checkLock({ committed: emptied, base: committedLock, current }).join('\n')).toContain(`lost the published entry for ${PUBLISHED}`);
  });

  it('never rewrites a merged entry: codegen keeps it and the check names the fix', async () => {
    const next = nextLock({ frozen: committedLock, current: entries(variant({ edit: withDescription(FIRST, 'Changed description for tests/mcp-contract-codegen.test.mjs only.') })), generatedFrom: committedLock.generatedFrom });
    expect(next).toEqual(committedLock);
    // End to end: the merge base holds a lock whose entry no longer matches the registry.
    const base = structuredClone(committedLock);
    lockFor(base, 'published', PUBLISHED).contractSha256 = '0'.repeat(64);
    lockFor(base, 'published', PUBLISHED).tools[0].text = '0'.repeat(16);
    const git = { mergeBase: () => 'f'.repeat(40), show: (ref, path) => (path === LOCK_PATH ? formatJson(base) : null) };
    const result = await runCodegen({ root: repoRoot, check: true, generators: [generator], git });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`contract ${PUBLISHED} is frozen (its lock entry is on origin/main) but the contract changed: title or description wording of ${FIRST} changed`);
    expect(result.stderr).toContain(`changed the published entry for ${PUBLISHED}, which is on origin/main`);
  });

  it('appends a new version and drops versions that were never merged', () => {
    const current = entries(variant({ edit: probe(MINOR), version: MINOR, alongsideVersion: alongsideAbove(MINOR) }));
    const next = nextLock({ frozen: committedLock, current, generatedFrom: 'x' });
    expect(next.published.map((entry) => entry.version)).toEqual([...committedLock.published.map((entry) => entry.version), MINOR]);
    expect(next.alongside.map((entry) => entry.version)).toEqual([...committedLock.alongside.map((entry) => entry.version), alongsideAbove(MINOR)]);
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
    const failures = afterMerge(variant({ edit: probe(ALONGSIDE), version: ALONGSIDE, alongsideVersion: ALONGSIDE }));
    expect(failures.join('\n')).toContain('Rule R4');
    expect(failures.join('\n')).toContain(`set INTEGRATION_ALONGSIDE_CONTRACT_VERSION in packages/core/src/integration/editions.ts to ${nextVersion(ALONGSIDE, 'minor')} or higher`);
  });
});
