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
  CONTRACT_VERSION_TOKEN, DELIBERATE_REORDERS, DEVELOPER_REFERENCE_PATH, FIXTURE_DIRECTORY, MANIFEST_PATH, generator, parseFixture,
} from '../scripts/codegen/mcp-contract.generator.mjs';
import {
  LOCK_PATH, LOCK_RECIPE, bumpBetween, checkLock, compareVersions, contractChanges, formatJson, lockEntry, nextLock, nextVersion, unmergedExtras,
} from '../scripts/codegen/mcp-contract-lock.mjs';

const repoRoot = resolve(import.meta.dirname, '..');
const committedLock = JSON.parse(readFileSync(resolve(repoRoot, LOCK_PATH), 'utf8'));
// No version or tool count is written here: every expectation follows the registry, so a
// contract bump or a new tool edits nothing in this file.
const PUBLISHED = contract.INTEGRATION_CONTRACT_VERSION;
const ALONGSIDE = contract.INTEGRATION_ALONGSIDE_CONTRACT_VERSION;
const [PATCH, MINOR, MAJOR] = ['patch', 'minor', 'major'].map((bump) => nextVersion(PUBLISHED, bump));
/** A version below every published one that the lock does not hold (a published older version would trip R1 instead). */
const BELOW = '0.0.1';
const [FIRST, SECOND, THIRD] = contract.INTEGRATION_OPERATION_NAMES;
const lockFor = (lock, version) => lock.published.find((item) => item.version === version);

/**
 * The loaded contract with one change: `edit` maps the operation list of the published
 * contract, and the version can move.
 */
function variant({ edit = (operations) => operations, version = PUBLISHED } = {}) {
  // A bump rewrites the version consts, as version.ts does; `since` and past versions
  // named in descriptions stay.
  const swap = (value) => JSON.parse(JSON.stringify(value).replaceAll(`"${PUBLISHED}"`, `"${version}"`));
  // Built once: lockEntry asks for every operation by name.
  let built;
  const operations = () => (built ??= edit(contract.INTEGRATION_OPERATION_NAMES.map((name) => {
    const operation = contract.integrationOperationFor(name);
    return { ...swap(operation), since: operation.since };
  })));
  const descriptors = () => operations().map((operation) => ({
    name: operation.name, title: operation.title, description: operation.description,
    inputSchema: operation.input.schema, outputSchema: operation.output.schema, annotations: { ...operation.annotations },
  }));
  const find = (name) => operations().find((operation) => operation.name === name);
  const published = (options = {}) => {
    if (options.alongside) throw new Error('the lock reads only the published contract');
  };
  return {
    ...contract,
    integrationErrorSchema: swap(contract.integrationErrorSchema),
    INTEGRATION_OPERATION_NAMES: operations().map((operation) => operation.name),
    integrationContractVersion: (options) => (published(options), version),
    integrationOperationFor: (name, options) => (published(options), find(name)),
    getIntegrationOperation: (name) => find(name),
    listIntegrationToolDescriptors: (options) => (published(options), descriptors()),
  };
}
// Hashing the real registry takes about 50 ms, so the unchanged contract is hashed once.
const REAL_ENTRY = lockEntry(contract);
const entryOf = (loaded) => (loaded === contract ? REAL_ENTRY : lockEntry(loaded));
/** checkLock as it runs after the lock is merged: every committed entry is on origin/main, so published. */
const afterMerge = (loaded) => checkLock({ committed: committedLock, base: committedLock, current: entryOf(loaded) });

/** A read tool the registry never holds, added at the end. */
const PROBE = 'zz_lock_rule_probe';
const probe = (since) => (operations) => [...operations, {
  ...contract.INTEGRATION_OPERATIONS[FIRST], name: PROBE, title: 'Lock rule probe',
  description: 'Returns nothing useful. It exists only inside tests/mcp-contract-codegen.test.mjs.', since,
}];
const withDescription = (name, text) => (operations) => operations.map((operation) => (operation.name === name ? { ...operation, description: text } : operation));

describe('mcp-contract generator', () => {
  it('keeps every committed output equal to the registry, and the lock rules pass', async () => {
    // git: null, so the result does not depend on the Git data around the checkout (Dagger mounts
    // another commit's .git). npm run codegen:check runs the same check with the real merge base.
    const result = await runCodegen({ root: repoRoot, check: true, only: 'mcp-contract', git: null });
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
    expect(manifest.transport.tools).toEqual(['show_day', 'show_needs_decision', 'preview_behavior', 'show_adherence']);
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
    const entry = lockFor(committedLock, PUBLISHED);
    expect(entry.tools.map((tool) => [tool.name, tool.since])).toEqual(contract.INTEGRATION_OPERATION_NAMES.map((name) => [name, contract.INTEGRATION_OPERATIONS[name].since]));
    expect(entry).toEqual(REAL_ENTRY);
    expect(entry.recipe).toBe(LOCK_RECIPE);
  });

  it('rates a change inside a property named "description" as a schema change, not wording', () => {
    const edit = (operations) => operations.map((operation) => {
      const properties = operation.input.schema.properties ?? {};
      if (!properties.description || typeof properties.description !== 'object') return operation;
      return { ...operation, input: { ...operation.input, schema: { ...operation.input.schema, properties: { ...properties, description: { ...properties.description, maxLength: 7 } } } } };
    });
    const changed = contractChanges(REAL_ENTRY, lockEntry(variant({ edit })));
    expect(changed.bump).toBe('minor');
    expect(changed.changes.length).toBeGreaterThan(0);
    expect(changed.changes.every((text) => text.startsWith('schema, annotations, scope or errors of'))).toBe(true);
  });

  it('passes the current registry against a merged lock', () => {
    expect(afterMerge(contract)).toEqual([]);
  });
});

describe('the alongside edition is outside the lock', () => {
  it('holds entries for the published contract only', () => {
    expect(Object.keys(committedLock)).toEqual(['generatedFrom', 'published']);
  });

  it('passes a published bump that reaches the alongside version while INTEGRATION_ALONGSIDE_CONTRACT_VERSION stays', () => {
    // variant() keeps INTEGRATION_ALONGSIDE_CONTRACT_VERSION as it is and throws if the lock asks for that edition.
    const reach = compareVersions(ALONGSIDE, MINOR) >= 0 ? ALONGSIDE : MINOR;
    expect(afterMerge(variant({ edit: probe(reach), version: reach }))).toEqual([]);
  });
});

describe('rule R1: a published version never changes (replaces the version literal and the tools/list hash pin)', () => {
  it('fails a description change without a version bump and asks for a patch', () => {
    const failures = afterMerge(variant({ edit: withDescription(THIRD, 'Reworded description of this tool for tests/mcp-contract-codegen.test.mjs only.') }));
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(`contract ${PUBLISHED} is published (its lock entry is on origin/main, so it is merged to main)`);
    expect(failures[0]).toContain('there is no amend path');
    expect(failures[0]).toContain(`title or description wording of ${THIRD} changed`);
    expect(failures[0]).toContain('at least a patch bump');
    expect(failures[0]).toContain(`set INTEGRATION_CONTRACT_VERSION in packages/core/src/integration/version.ts to ${PATCH} or higher`);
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
    expect(afterMerge(variant({ edit }))[0]).toContain(`tools/list order changed (${SECOND} now comes before ${FIRST})`);
  });

  it('fails an added tool without a bump and names the since to set', () => {
    const [failure] = afterMerge(variant({ edit: probe('1.0.0') }));
    expect(failure).toContain(`added tool ${PROBE}`);
    expect(failure).toContain(`to ${MINOR} or higher, give each added tool since: "${MINOR}"`);
  });

  it('treats every committed entry as published when Git cannot name a merge base', () => {
    const failures = checkLock({ committed: committedLock, base: undefined, current: entryOf(variant({ edit: withDescription(FIRST, 'Reworded description for tests/mcp-contract-codegen.test.mjs only.') })) });
    expect(failures[0]).toContain(`contract ${PUBLISHED} is published`);
  });

  it('treats a committed entry the merge base lacks as a draft that codegen may rewrite', () => {
    const current = entryOf(variant({ edit: withDescription(FIRST, 'Reworded description for tests/mcp-contract-codegen.test.mjs only.') }));
    expect(checkLock({ committed: committedLock, base: null, current })).toEqual([]);
    expect(nextLock({ published: [], current, generatedFrom: 'x' }).published).toEqual([current]);
  });

  it('still applies R3 without Git, to a committed entry for the current version', () => {
    // A crafted lock that already holds an added tool under a patch bump.
    const current = entryOf(variant({ edit: probe(PATCH), version: PATCH }));
    const committed = nextLock({ published: committedLock.published, current, generatedFrom: 'x' });
    expect(checkLock({ committed, base: undefined, current }).join('\n')).toContain(`added tool ${PROBE} needs at least a minor bump`);
  });

  it('recomputes a published entry with the recipe that made it, and names a missing recipe', () => {
    // A later recipe that records one more field. Published recipe-1 entries still pass through entryFor.
    const current = { ...REAL_ENTRY, recipe: 2, extra: 'x' };
    const entryFor = (recipe) => (recipe === 2 ? current : recipe === 1 ? REAL_ENTRY : null);
    expect(checkLock({ committed: committedLock, base: committedLock, current, entryFor })).toEqual([]);
    expect(checkLock({ committed: committedLock, base: committedLock, current }).join('\n')).toContain(`uses lock recipe ${LOCK_RECIPE}, which scripts/codegen/mcp-contract-lock.mjs does not have`);
  });
});

describe('rule R3: the bump matches the change (replaces the name list and the since map)', () => {
  it('accepts an added tool with a minor bump and since equal to it', () => {
    expect(afterMerge(variant({ edit: probe(MINOR), version: MINOR }))).toEqual([]);
  });

  it('refuses an added tool with only a patch bump', () => {
    const failures = afterMerge(variant({ edit: probe(PATCH), version: PATCH }));
    expect(failures).toEqual([expect.stringContaining(`contract ${PUBLISHED} -> ${PATCH} is a patch bump, but added tool ${PROBE} needs at least a minor bump`)]);
  });

  it('refuses an added tool whose since is not the new version', () => {
    const failures = afterMerge(variant({ edit: probe('1.0.0'), version: MINOR }));
    expect(failures).toEqual([expect.stringContaining(`${PROBE} is new in ${MINOR} but its since is "1.0.0"`)]);
  });

  it('refuses a changed since on an existing tool', () => {
    const since = contract.INTEGRATION_OPERATIONS[SECOND].since;
    const edit = (operations) => operations.map((operation) => (operation.name === SECOND ? { ...operation, since: '0.1.0' } : operation));
    const failures = afterMerge(variant({ edit, version: PATCH }));
    expect(failures).toEqual([expect.stringContaining(`${SECOND} changed its since from "${since}" to "0.1.0"`)]);
  });

  it('needs a major bump to remove or rename a tool', () => {
    const removed = (operations) => operations.filter((operation) => operation.name !== THIRD);
    expect(afterMerge(variant({ edit: removed, version: MINOR })).join('\n')).toContain(`removed tool ${THIRD} needs at least a major bump`);
    expect(afterMerge(variant({ edit: removed, version: MAJOR }))).toEqual([]);
    const renamed = (operations) => operations.map((operation) => (operation.name === THIRD ? { ...operation, name: PROBE, since: MINOR } : operation));
    expect(afterMerge(variant({ edit: renamed, version: MINOR })).join('\n')).toContain(`removed tool ${THIRD}; added tool ${PROBE} needs at least a major bump`);
  });

  it('refuses a version below the newest published one', () => {
    expect(committedLock.published.some((entry) => entry.version === BELOW)).toBe(false);
    expect(afterMerge(variant({ version: BELOW }))[0]).toContain(`version ${BELOW} is not above ${PUBLISHED}`);
  });

  it('refuses a rollback to an older published version', () => {
    const later = entryOf(variant({ edit: probe(MINOR), version: MINOR }));
    const lock = { ...committedLock, published: [...committedLock.published, later] };
    const failures = checkLock({ committed: lock, base: lock, current: REAL_ENTRY });
    expect(failures).toEqual([expect.stringContaining(`contract ${PUBLISHED} is older than ${MINOR}, the newest published version`)]);
    // Without Git every committed entry counts as published, and the rule still holds.
    expect(checkLock({ committed: lock, base: undefined, current: REAL_ENTRY }).join('\n')).toContain(`is older than ${MINOR}`);
  });

  it('refuses a version bump with no contract change (replaces the version literals)', () => {
    const bumped = variant({ version: PATCH });
    expect(contractChanges(REAL_ENTRY, lockEntry(bumped))).toEqual({ bump: 'none', changes: [], problems: [], reordered: null, unchanged: true });
    const failures = afterMerge(bumped);
    expect(failures).toEqual([expect.stringContaining(`contract ${PATCH} has no change from ${PUBLISHED}. Rule R3`)]);
    expect(failures[0]).toContain(`set INTEGRATION_CONTRACT_VERSION in packages/core/src/integration/version.ts back to ${PUBLISHED}`);
  });

  it('classifies bumps', () => {
    expect([bumpBetween('1.8.0', '1.8.0'), bumpBetween('1.8.0', '1.8.1'), bumpBetween('1.8.0', '1.9.0'), bumpBetween('1.8.0', '2.0.0'), bumpBetween('1.8.0', '1.7.9')])
      .toEqual(['none', 'patch', 'minor', 'major', 'backward']);
    expect(contractChanges(REAL_ENTRY, REAL_ENTRY).bump).toBe('none');
  });
});

describe('rule R5: existing tools keep their tools/list order', () => {
  const swapped = (operations) => [operations[1], operations[0], ...operations.slice(2)];

  it('fails a reorder that rides along a bump, and names the moved tool', () => {
    const failures = afterMerge(variant({ edit: (operations) => probe(MINOR)(swapped(operations)), version: MINOR }));
    expect(failures).toEqual([expect.stringContaining(`contract ${MINOR} changes the tools/list order of existing tools: ${SECOND} now comes before ${FIRST}. Rule R5`)]);
  });

  it('accepts a new tool inserted between existing tools', () => {
    const inserted = (operations) => {
      const [probed] = probe(MINOR)([]).slice(-1);
      return [operations[0], probed, ...operations.slice(1)];
    };
    expect(afterMerge(variant({ edit: inserted, version: MINOR }))).toEqual([]);
  });

  it('accepts a reorder listed as deliberate', () => {
    expect(DELIBERATE_REORDERS).not.toContain(PATCH);
    const current = entryOf(variant({ edit: swapped, version: PATCH }));
    expect(checkLock({ committed: committedLock, base: committedLock, current, deliberateReorders: [PATCH] })).toEqual([]);
  });
});

describe('rule R2: published lock entries are append-only', () => {
  const rewritten = structuredClone(committedLock);
  lockFor(rewritten, PUBLISHED).tools[0].since = '0.1.0';

  it('fails when a published entry is edited or removed', () => {
    const rewrittenFailures = checkLock({ committed: rewritten, base: committedLock, current: REAL_ENTRY, baseRef: 'abc123' }).join('\n');
    expect(rewrittenFailures).toContain(`changed the entry for ${PUBLISHED}, which is on origin/main (published)`);
    expect(rewrittenFailures).toContain(`Fix: run "git checkout abc123 -- ${LOCK_PATH}" to restore the published entries, then "npm run codegen"`);
    const emptied = { ...committedLock, published: committedLock.published.filter((entry) => entry.version !== PUBLISHED) };
    expect(checkLock({ committed: emptied, base: committedLock, current: REAL_ENTRY }).join('\n')).toContain(`lost the entry for ${PUBLISHED}`);
  });

  it('never rewrites a published entry: codegen keeps it and the check names the fix', async () => {
    const next = nextLock({ published: committedLock.published, current: entryOf(variant({ edit: withDescription(FIRST, 'Changed description for tests/mcp-contract-codegen.test.mjs only.') })), generatedFrom: committedLock.generatedFrom });
    expect(next).toEqual(committedLock);
    // End to end: the merge base holds a lock whose entry no longer matches the registry.
    const base = structuredClone(committedLock);
    lockFor(base, PUBLISHED).contractSha256 = '0'.repeat(64);
    lockFor(base, PUBLISHED).tools[0].text = '0'.repeat(16);
    const git = { mergeBase: () => 'f'.repeat(40), show: (ref, path) => (path === LOCK_PATH ? formatJson(base) : null) };
    const result = await runCodegen({ root: repoRoot, check: true, generators: [generator], git });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`contract ${PUBLISHED} is published (its lock entry is on origin/main, so it is merged to main) but the contract changed: title or description wording of ${FIRST} changed`);
    expect(result.stderr).toContain(`changed the entry for ${PUBLISHED}, which is on origin/main (published)`);
  });

  it('appends a new version and drops versions that were never merged', () => {
    const current = entryOf(variant({ edit: probe(MINOR), version: MINOR }));
    const next = nextLock({ published: committedLock.published, current, generatedFrom: 'x' });
    expect(next.published.map((entry) => entry.version)).toEqual([...committedLock.published.map((entry) => entry.version), MINOR]);
    const unmerged = nextLock({ published: [], current: REAL_ENTRY, generatedFrom: 'x' });
    expect(unmerged.published.map((entry) => entry.version)).toEqual([PUBLISHED]);
  });

  it('names committed entries the merge base lacks, other than the current version', () => {
    const current = entryOf(variant({ edit: probe(MINOR), version: MINOR }));
    const committed = nextLock({ published: committedLock.published, current, generatedFrom: 'x' });
    const base = { ...committedLock, published: [] };
    expect(unmergedExtras({ committed, base, current })).toEqual(committedLock.published.map((entry) => entry.version));
    expect(unmergedExtras({ committed, base: null, current })).toEqual(unmergedExtras({ committed, base, current }));
    expect(unmergedExtras({ committed, base: committed, current })).toEqual([]);
    expect(unmergedExtras({ committed, base: undefined, current })).toEqual([]);
  });

  it('runs without Git data and skips only R2', async () => {
    const result = await runCodegen({ root: repoRoot, check: true, generators: [generator], git: null });
    expect(result.exitCode).toBe(0);
  });
});
