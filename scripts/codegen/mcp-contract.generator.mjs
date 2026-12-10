// The MCP contract registry (packages/core/src/integration/) and the transport
// names (lib/mcp/apps/config.ts) are the source; four committed outputs follow
// from them:
//
//   scripts/acceptance/registry.generated.json       names, access, scopes and versions for the plain-node acceptance scripts
//   docs/MCP_CONTRACT.md, block "integration contract reference"
//   apps/marketing/src/data/developer-reference.json one page per tool, examples from the fixtures
//   packages/core/src/integration/contract-lock.json one entry per contract version (scripts/codegen/mcp-contract-lock.mjs)
//
// verify() applies the lock rules R1 to R4: a merged contract version never
// changes, and a new version is bumped as far as its change requires.
// tests/mcp-contract-codegen.test.mjs covers this file.
import process from "node:process";

import { buildDeveloperReference } from "../../apps/marketing/scripts/developer-reference.mjs";
import { LOCK_PATH, LOCK_RECIPE, checkLock, formatJson, frozenEntries, lockEntry, nextLock, unmergedExtras } from "./mcp-contract-lock.mjs";

export const MANIFEST_PATH = "scripts/acceptance/registry.generated.json";
export const CONTRACT_DOC_PATH = "docs/MCP_CONTRACT.md";
export const CONTRACT_DOC_BLOCK = "integration contract reference";
export const DEVELOPER_REFERENCE_PATH = "apps/marketing/src/data/developer-reference.json";
export const FIXTURE_DIRECTORY = "tests/fixtures/integration/operations";
/** Fixtures write the contract version as this string, so a bump does not edit them. */
export const CONTRACT_VERSION_TOKEN = "$INTEGRATION_CONTRACT_VERSION";
/**
 * Published contract versions that change the tools/list order of existing tools on
 * purpose (rule R5). Adding a version here is the reviewed acknowledgement that the
 * old pinned name list in tests/integration-contract.test.ts used to force.
 */
export const DELIBERATE_REORDERS = Object.freeze([]);

const CONTRACT_ENTRY = "packages/core/src/integration/index.ts";
const APPS_CONFIG = "lib/mcp/apps/config.ts";

/** A fixture's JSON with the version token replaced by `version`. */
export function parseFixture(text, version) {
  return JSON.parse(text.replaceAll(JSON.stringify(CONTRACT_VERSION_TOKEN), JSON.stringify(version)));
}

async function load(ctx) {
  const contract = await ctx.loadTs(CONTRACT_ENTRY);
  const apps = await ctx.loadTs(APPS_CONFIG);
  return { contract, apps };
}

function readLock(text, where) {
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${where} is not valid JSON (${error.message}). Fix: restore it with "git checkout origin/main -- ${LOCK_PATH}" and run "npm run codegen".`);
  }
}

/**
 * The lock at merge-base(HEAD, origin/main) and that commit: lock is an object, null
 * when the file is absent there, undefined when Git cannot say.
 */
function lockAtBase(ctx) {
  const git = ctx.git;
  const commit = git?.mergeBase();
  if (!commit) return { lock: undefined, commit: null };
  return { lock: readLock(git.show(commit, LOCK_PATH), `${LOCK_PATH} at ${commit.slice(0, 8)}`), commit };
}

const entryFor = (contract) => (sequence, recipe) => lockEntry(contract, { alongside: sequence === "alongside", recipe });

function currentEntries(contract) {
  const entry = entryFor(contract);
  return { published: entry("published", LOCK_RECIPE), alongside: entry("alongside", LOCK_RECIPE) };
}

/** The manifest the plain-node acceptance scripts import (protocol.mjs, watch.mjs). */
export function buildManifest(contract, apps) {
  return {
    generatedFrom: "packages/core/src/integration/ and lib/mcp/apps/config.ts by `npm run codegen`. Do not edit.",
    contractVersion: contract.INTEGRATION_CONTRACT_VERSION,
    alongsideContractVersion: contract.INTEGRATION_ALONGSIDE_CONTRACT_VERSION,
    scopes: [...contract.INTEGRATION_SCOPE_LIST],
    operations: contract.INTEGRATION_OPERATION_NAMES.map((name) => {
      const operation = contract.INTEGRATION_OPERATIONS[name];
      return { name, access: operation.access, scope: operation.scope };
    }),
    transport: {
      extension: apps.MCP_APPS_EXTENSION,
      tools: [apps.SHOW_DAY_TOOL_NAME],
      activityLabels: Object.values(apps.MCP_APPS_READ_LABELS),
    },
  };
}

/** The lines strictly between the two markers that renderIntegrationContractReference() includes. */
function contractDocBlock(contract) {
  const lines = contract.renderIntegrationContractReference().split("\n");
  if (lines[0] !== contract.CONTRACT_DOC_BEGIN_MARKER || lines.at(-1) !== contract.CONTRACT_DOC_END_MARKER) {
    throw new Error("renderIntegrationContractReference() must start and end with CONTRACT_DOC_BEGIN_MARKER and CONTRACT_DOC_END_MARKER");
  }
  return lines.slice(1, -1).map((line) => `${line}\n`).join("");
}

export const generator = {
  name: "mcp-contract",
  description: "MCP contract manifest, docs/MCP_CONTRACT.md reference, developer reference and the append-only contract lock",
  sources: ["packages/core/src/integration/", APPS_CONFIG, `${FIXTURE_DIRECTORY}/`],
  async generate(ctx) {
    const { contract, apps } = await load(ctx);
    const committed = readLock(ctx.read(LOCK_PATH), LOCK_PATH);
    const frozen = frozenEntries({ base: lockAtBase(ctx).lock, committed });
    const lock = nextLock({
      frozen,
      current: currentEntries(contract),
      generatedFrom: "packages/core/src/integration/ by `npm run codegen`. Append-only: an entry on origin/main never changes (scripts/codegen/mcp-contract-lock.mjs).",
    });
    const readFixture = (name) => {
      const text = ctx.read(`${FIXTURE_DIRECTORY}/${name}.json`);
      if (text === null) throw new Error(`${FIXTURE_DIRECTORY}/${name}.json is missing. Rule: every tool has a fixture. Fix: add it with valid and invalid inputs and outputs`);
      return parseFixture(text, contract.INTEGRATION_CONTRACT_VERSION);
    };
    return {
      outputs: [
        { path: MANIFEST_PATH, content: formatJson(buildManifest(contract, apps)) },
        { path: CONTRACT_DOC_PATH, block: CONTRACT_DOC_BLOCK, content: contractDocBlock(contract) },
        { path: DEVELOPER_REFERENCE_PATH, content: buildDeveloperReference(contract, readFixture) },
        { path: LOCK_PATH, content: formatJson(lock) },
      ],
    };
  },
  async verify(ctx) {
    const { contract } = await load(ctx);
    const { lock: base, commit } = lockAtBase(ctx);
    const committed = readLock(ctx.read(LOCK_PATH), LOCK_PATH);
    const current = currentEntries(contract);
    if (base === undefined && ctx.check) {
      process.stderr.write(`mcp-contract: no merge base with origin/main here, so rule R2 is skipped and rules R1, R3 and R5 treat every entry in ${LOCK_PATH} as merged.\n`);
    }
    const extras = unmergedExtras({ committed, base, current });
    if (extras.length > 0) {
      process.stderr.write(`mcp-contract: ${LOCK_PATH} holds ${extras.join(", ")}, which merge base ${commit.slice(0, 8)} lacks; "npm run codegen" drops entries that were never merged. If they are on origin/main, your origin/main is stale: run "git fetch origin" first.\n`);
    }
    return checkLock({
      committed, base, current, entryFor: entryFor(contract), deliberateReorders: DELIBERATE_REORDERS, baseRef: commit ? commit.slice(0, 12) : "origin/main",
    });
  },
};
