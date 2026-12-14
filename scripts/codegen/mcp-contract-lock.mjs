// The MCP contract lock: one entry per published contract version, append-only.
// Helper of scripts/codegen/mcp-contract.generator.mjs; this file name has no
// ".generator.mjs" suffix, so the orchestrator does not load it as a generator.
//
// An entry records what a client of that version sees: the ordered tool names
// with their `since`, the sha256 of the tools/list payload it serves, a wider
// sha256 over the whole contract apart from version numbers (tools, errors,
// limits, scopes, data policy), and short per-tool and per-section digests so a
// failure can name what changed.
//
// Published means merged to main. A version is published exactly when its entry is
// in the lock at merge-base(HEAD, origin/main). A published version never changes:
// there is no amend path, and a fix to it takes a new version. An entry that is not
// at the merge base is a draft, and "npm run codegen" rewrites or drops it freely.
// Where Git cannot name a merge base (Dagger, the CI sites job), every committed
// entry counts as published.
//
// Rules (pure functions below; tests/mcp-contract-codegen.test.mjs):
//   R1 a published version computes exactly its entry.
//   R2 every published entry stays in the lock unchanged.
//   R3 against the previous entry: a removed tool needs a major bump, an added
//      tool a minor bump and `since` equal to the new version, a changed schema
//      or annotation a minor bump, any other change a patch bump; an existing
//      tool keeps its `since`; a version never moves without a change.
//   R5 existing tools keep their order in tools/list, unless the new version is
//      listed as a deliberate reorder. A new tool may go anywhere.
// The numbers skip R4. The lock covers only the published contract
// (INTEGRATION_CONTRACT_VERSION). The flag-gated alongside edition in editions.ts has
// no entry, and no rule reads INTEGRATION_ALONGSIDE_CONTRACT_VERSION, so a published
// bump never asks for the alongside version to move.
//
// Each entry names the recipe that computed it (`recipe`). A change to what an
// entry records or how it hashes adds a recipe to RECIPES and keeps the old one,
// so published entries are always recomputed the way they were made.
import { createHash } from "node:crypto";

export const LOCK_PATH = "packages/core/src/integration/contract-lock.json";
export const BUMPS = ["none", "patch", "minor", "major"];
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const sha256 = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const digest = (value) => sha256(value).slice(0, 16);
/**
 * JSON text with the contract version made neutral, so a bump alone changes no digest:
 * a string value equal to the version (the `contract_version` const of
 * get_account_context and of the error envelope) becomes "$VERSION". Versions inside
 * longer text stay: descriptions name past versions ("contract 1.8.0") that must not
 * move with the next bump.
 */
function neutral(value, version) {
  return JSON.stringify(value).replaceAll(JSON.stringify(version), '"$VERSION"');
}

/** [major, minor, patch], or null when the text is not a plain x.y.z version. */
export function parseVersion(text) {
  const match = SEMVER.exec(String(text));
  return match ? match.slice(1).map(Number) : null;
}

/** Negative, zero or positive, like a sort comparator. Both must parse. */
export function compareVersions(left, right) {
  const [a, b] = [parseVersion(left), parseVersion(right)];
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

/** The kind of step from one version to the next: none, patch, minor, major, or backward. */
export function bumpBetween(previous, next) {
  const [a, b] = [parseVersion(previous), parseVersion(next)];
  if (compareVersions(next, previous) < 0) return "backward";
  if (b[0] !== a[0]) return "major";
  if (b[1] !== a[1]) return "minor";
  return b[2] !== a[2] ? "patch" : "none";
}

/** The smallest version after `version` that makes a bump of this kind. */
export function nextVersion(version, bump) {
  const [major, minor, patch] = parseVersion(version);
  if (bump === "major") return `${major + 1}.0.0`;
  if (bump === "minor") return `${major}.${minor + 1}.0`;
  return `${major}.${minor}.${patch + 1}`;
}

const atLeast = (left, right) => BUMPS.indexOf(left) >= BUMPS.indexOf(right);
const maxBump = (bumps) => bumps.reduce((best, bump) => (atLeast(bump, best) ? bump : best), "none");

/**
 * Removes every `description` text from a JSON Schema, so wording and shape hash apart.
 * Only string values go: a property named "description" is a schema object and stays.
 */
function withoutDescriptions(value) {
  if (Array.isArray(value)) return value.map(withoutDescriptions);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).filter(([key, child]) => !(key === "description" && typeof child === "string")).map(([key, child]) => [key, withoutDescriptions(child)]));
}

/** Every `description` text inside a JSON Schema, in document order. */
function descriptions(value, found = []) {
  if (Array.isArray(value)) value.forEach((child) => descriptions(child, found));
  else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      if (key === "description" && typeof child === "string") found.push(child);
      else descriptions(child, found);
    }
  }
  return found;
}

/**
 * The tools/list payload as lib/mcp/server.ts mcpTools() builds it, for a list of
 * descriptors. tests/integration-alongside-contract.test.ts and
 * tests/mcp-apps-server.test.ts compare the server's own bytes (flag off) with the
 * hash of this, so the two stay equal.
 */
export function mcpToolsPayload(descriptors, scopeOf) {
  return descriptors.map((tool) => {
    const scope = scopeOf(tool.name);
    const securitySchemes = [{ type: "oauth2", scopes: ["cadence.read", ...(scope === "cadence.read" ? [] : [scope])] }];
    return { ...tool, inputSchema: { ...tool.inputSchema, type: "object" }, outputSchema: { ...tool.outputSchema, type: "object" }, securitySchemes, _meta: { securitySchemes } };
  });
}

/**
 * Recipe 1. An entry holds:
 * - version and recipe;
 * - contractSha256: sha256 of the whole contract apart from version numbers and
 *   `since` (tools in order with title, description, access, scope, schemas,
 *   annotations, rationale and errors; the errors, limits, scopes and data sections);
 * - toolsListSha256: sha256 of the tools/list payload the published contract serves;
 * - sections and tools[].shape / tools[].text: 16-hex part digests that name what changed;
 * - tools[].name and tools[].since in tools/list order.
 */
function entryRecipe1(contract) {
  const version = contract.integrationContractVersion({});
  const neutralDigest = (value) => digest(neutral(value, version));
  const operations = contract.INTEGRATION_OPERATION_NAMES.map((name) => contract.integrationOperationFor(name, {}));
  const canonicalTools = operations.map((operation) => ({
    name: operation.name,
    title: operation.title,
    description: operation.description,
    access: operation.access,
    scope: operation.scope,
    inputSchema: operation.input.schema,
    outputSchema: operation.output.schema,
    annotations: operation.annotations,
    annotationRationale: operation.annotationRationale,
    errors: operation.errors,
  }));
  const sections = {
    errors: { catalog: contract.INTEGRATION_ERRORS, envelope: contract.integrationErrorSchema.schema },
    limits: { limits: contract.INTEGRATION_LIMITS, reminderOffsets: contract.INTEGRATION_REMINDER_OFFSETS },
    scopes: { list: contract.INTEGRATION_SCOPE_LIST, definitions: contract.INTEGRATION_SCOPE_DEFINITIONS },
    data: { included: contract.INTEGRATION_INCLUDED_DATA, excluded: contract.INTEGRATION_EXCLUDED_DATA },
  };
  const payload = mcpToolsPayload(contract.listIntegrationToolDescriptors({}), (name) => contract.getIntegrationOperation(name).scope);
  return {
    version,
    recipe: 1,
    contractSha256: sha256(neutral({ tools: canonicalTools, sections }, version)),
    toolsListSha256: sha256(payload),
    sections: Object.fromEntries(Object.entries(sections).map(([name, value]) => [name, neutralDigest(value)])),
    tools: canonicalTools.map((tool, index) => ({
      name: tool.name,
      since: operations[index].since,
      shape: neutralDigest({
        access: tool.access, scope: tool.scope, inputSchema: withoutDescriptions(tool.inputSchema), outputSchema: withoutDescriptions(tool.outputSchema),
        annotations: { ...tool.annotations, title: undefined }, errors: tool.errors,
      }),
      text: neutralDigest({
        title: tool.title, annotationTitle: tool.annotations?.title, description: tool.description,
        annotationRationale: tool.annotationRationale, schemaText: descriptions([tool.inputSchema, tool.outputSchema]),
      }),
    })),
  };
}

/** Every recipe a lock entry may name. Keep old recipes: published entries are recomputed with their own. */
export const RECIPES = Object.freeze({ 1: entryRecipe1 });
/** The recipe new entries use. */
export const LOCK_RECIPE = 1;

/**
 * The lock entry for the published contract of the loaded registry (the namespace of
 * packages/core/src/integration/index.ts). `recipe` names an older recipe, to
 * recompute a published entry.
 */
export function lockEntry(contract, { recipe = LOCK_RECIPE } = {}) {
  const build = RECIPES[recipe];
  if (!build) throw new Error(`lock recipe ${JSON.stringify(recipe)} is not in RECIPES (scripts/codegen/mcp-contract-lock.mjs)`);
  return build(contract);
}

/**
 * What changed from `previous` to `current` (two entries of one recipe), and the
 * smallest bump the change needs. `problems` are `since` values that break the rule.
 * `reordered` names the first existing tool that moved, or null. `unchanged` is true
 * when only the version differs.
 */
export function contractChanges(previous, current) {
  const before = new Map(previous.tools.map((tool) => [tool.name, tool]));
  const after = new Map(current.tools.map((tool) => [tool.name, tool]));
  const changes = [];
  const problems = [];
  const add = (bump, text) => changes.push({ bump, text });
  for (const tool of previous.tools) if (!after.has(tool.name)) add("major", `removed tool ${tool.name}`);
  let sinceMoved = false;
  for (const tool of current.tools) {
    const old = before.get(tool.name);
    if (!old) {
      add("minor", `added tool ${tool.name}`);
      if (tool.since !== current.version) {
        problems.push(`${tool.name} is new in ${current.version} but its since is "${tool.since}". Rule: a new tool's since is the version that adds it. Fix: set since: "${current.version}" in its readOperation or writeOperation in packages/core/src/integration/operations.ts.`);
      }
      continue;
    }
    if (old.since !== tool.since) {
      sinceMoved = true;
      problems.push(`${tool.name} changed its since from "${old.since}" to "${tool.since}". Rule: since records the version that added the tool and never changes. Fix: set since: "${old.since}" again.`);
    }
    if (old.shape !== tool.shape) add("minor", `schema, annotations, scope or errors of ${tool.name} changed`);
    if (old.text !== tool.text) add("patch", `title or description wording of ${tool.name} changed`);
  }
  const kept = (tools) => tools.filter((tool) => before.has(tool.name) && after.has(tool.name)).map((tool) => tool.name);
  const [keptBefore, keptAfter] = [kept(previous.tools), kept(current.tools)];
  const moved = keptBefore.findIndex((name, index) => name !== keptAfter[index]);
  const reordered = moved === -1 ? null : `${keptAfter[moved]} now comes before ${keptBefore[moved]}`;
  if (reordered) add("patch", `tools/list order changed (${reordered})`);
  const sectionBump = { errors: "patch", limits: "minor", scopes: "patch", data: "patch" };
  for (const [section, value] of Object.entries(current.sections)) {
    if (previous.sections[section] !== value) add(sectionBump[section] ?? "patch", `${section} section changed`);
  }
  if (changes.length === 0 && previous.contractSha256 !== current.contractSha256) add("patch", "contract text changed");
  return {
    bump: maxBump(changes.map((change) => change.bump)),
    changes: changes.map((change) => change.text),
    problems,
    reordered,
    unchanged: changes.length === 0 && !sinceMoved,
  };
}

/** The changes as one clause: the first five, then a count of the rest. */
const listed = (changes) => (changes.length > 5 ? `${changes.slice(0, 5).join("; ")}; and ${changes.length - 5} more` : changes.join("; "));

const SOURCE = "INTEGRATION_CONTRACT_VERSION in packages/core/src/integration/version.ts";
const POLICY = "patch for wording, minor for a new tool or field, major for a removal (INTEGRATION_COMPATIBILITY_POLICY in version.ts)";

/**
 * The lock a run should hold: the published entries unchanged, plus the current entry
 * when its version is not published. Draft entries of other versions are dropped:
 * they were never merged. Entries sort by version.
 */
export function nextLock({ published, current, generatedFrom }) {
  const entries = published.some((item) => item.version === current.version) ? [...published] : [...published, current];
  return { generatedFrom, published: entries.sort((left, right) => compareVersions(left.version, right.version)) };
}

/**
 * The published entries: those in the lock at the merge base, or every committed entry
 * when Git cannot say (`base` undefined). `base` null means the merge base has no lock.
 */
export function publishedEntries({ base, committed }) {
  const source = base === undefined ? committed : base;
  return source?.published ?? [];
}

/**
 * R1, R2, R3 and R5. `committed` is the lock file in the working tree (or null); `base`
 * the lock at the merge base (null when absent there, undefined when Git cannot say).
 * `current` is this checkout's entry at LOCK_RECIPE, and `entryFor(recipe)` recomputes
 * it with an older recipe. `deliberateReorders` lists versions that reorder existing
 * tools on purpose; `baseRef` names the merge base in fix text. Returns failure
 * strings that state the rule and the fix.
 */
export function checkLock({ committed, base, current, entryFor, deliberateReorders = [], baseRef = "origin/main" }) {
  const recompute = entryFor ?? ((recipe) => (recipe === current.recipe ? current : null));
  const failures = [];
  const published = publishedEntries({ base, committed });
  const newestOf = (items) => items.reduce((best, item) => (best && compareVersions(best.version, item.version) >= 0 ? best : item), null);
  const recomputed = (item) => {
    const value = recompute(item.recipe);
    if (!value) failures.push(`the entry for ${item.version} in ${LOCK_PATH} uses lock recipe ${JSON.stringify(item.recipe)}, which scripts/codegen/mcp-contract-lock.mjs does not have. Rule: RECIPES keeps every recipe a published entry uses. Fix: restore that recipe.`);
    return value;
  };
  const check = () => {
    if (!parseVersion(current.version)) {
      failures.push(`contract version "${current.version}" is not x.y.z. Fix: set ${SOURCE} to a version such as 1.9.0.`);
      return;
    }
    const publishedEntry = published.find((item) => item.version === current.version);
    const newest = newestOf(published);
    const previous = newestOf(published.filter((item) => compareVersions(item.version, current.version) < 0));

    if (publishedEntry) {
      // R1: a published version describes exactly one contract.
      const now = recomputed(publishedEntry);
      if (!now) return;
      if (JSON.stringify(now) !== JSON.stringify(publishedEntry)) {
        const { bump, changes } = contractChanges(publishedEntry, now);
        const needed = bump === "none" ? "patch" : bump;
        const suggestion = nextVersion(newest.version, needed);
        const fallback = now.toolsListSha256 !== publishedEntry.toolsListSha256 ? "the served tools/list bytes changed" : "the entry computes differently";
        failures.push(`contract ${current.version} is published (${base === undefined ? "committed; without Git every committed entry counts as published" : "its lock entry is on origin/main, so it is merged to main"}) but the contract changed: ${listed(changes) || fallback}. ` +
          `Rule R1: a published contract version never changes, and there is no amend path; a change takes a new version, here at least a ${needed} bump (${POLICY}). ` +
          `Fix: set ${SOURCE} to ${suggestion} or higher${changes.some((text) => text.startsWith("added tool")) ? `, give each added tool since: "${suggestion}"` : ""}, then run "npm run codegen". ` +
          `If you changed how scripts/codegen/mcp-contract-lock.mjs computes entries, not the contract, add a recipe to RECIPES and leave recipe ${publishedEntry.recipe} as it is.`);
        return;
      }
      if (compareVersions(current.version, newest.version) < 0) {
        // A rollback: the entry matches, but a later published contract would disappear.
        failures.push(`contract ${current.version} is older than ${newest.version}, the newest published version in ${LOCK_PATH}. ` +
          `Rule: the served contract never moves back; going back to ${current.version} would take away what ${newest.version} published. ` +
          `Fix: set ${SOURCE} to ${newest.version} or higher and restore the registry in packages/core/src/integration/operations.ts to that contract or a later one; to withdraw something, publish a new version that removes it.`);
        return;
      }
    } else if (newest && compareVersions(current.version, newest.version) <= 0) {
      // A new version moves forward from every published entry (R3 needs an order).
      failures.push(`contract version ${current.version} is not above ${newest.version}, the newest published version in ${LOCK_PATH}. Rule: versions only move forward. Fix: set ${SOURCE} above ${newest.version}.`);
      return;
    }

    // R3 and R5 against the previous version. They also run when the current version is
    // published: without Git every committed entry counts as published, and the rules still hold.
    if (!previous) return;
    const now = recomputed(previous);
    if (!now) return;
    const { bump, changes, problems, reordered, unchanged } = contractChanges(previous, now);
    failures.push(...problems.map((problem) => `contract ${current.version}: ${problem}`));
    const made = bumpBetween(previous.version, current.version);
    if (unchanged) {
      failures.push(`contract ${current.version} has no change from ${previous.version}. Rule R3: a version moves only with a contract change, so each version names one contract. ` +
        `Fix: set ${SOURCE} back to ${previous.version}, then run "npm run codegen".`);
    } else if (!atLeast(made, bump)) {
      failures.push(`contract ${previous.version} -> ${current.version} is a ${made} bump, but ${listed(changes)} needs at least a ${bump} bump. ` +
        `Rule R3: ${POLICY}. Fix: set ${SOURCE} to ${nextVersion(previous.version, bump)} or higher, then run "npm run codegen".`);
    }
    // R5: existing tools keep their place.
    if (reordered && !deliberateReorders.includes(current.version)) {
      failures.push(`contract ${current.version} changes the tools/list order of existing tools: ${reordered}. Rule R5: existing tools keep their order; a new tool may go anywhere. ` +
        `Fix: restore the order in INTEGRATION_OPERATIONS (packages/core/src/integration/operations.ts). If the reorder is deliberate, add "${current.version}" to DELIBERATE_REORDERS in scripts/codegen/mcp-contract.generator.mjs.`);
    }
  };
  check();
  // R2: published entries stay in the lock unchanged.
  if (base) {
    const restore = `run "git checkout ${baseRef} -- ${LOCK_PATH}" to restore the published entries, then "npm run codegen", which appends the current version again`;
    for (const entry of base.published ?? []) {
      const now = committed?.published?.find((item) => item.version === entry.version);
      if (!now) failures.push(`${LOCK_PATH} lost the entry for ${entry.version}, which is on origin/main (published). Rule R2: published lock entries are append-only. Fix: ${restore}.`);
      else if (JSON.stringify(now) !== JSON.stringify(entry)) failures.push(`${LOCK_PATH} changed the entry for ${entry.version}, which is on origin/main (published). Rule R2: published lock entries never change. Fix: ${restore}. A changed contract takes a new version.`);
    }
  }
  return failures;
}

/** Versions in `committed` that the merge base lacks, other than the current one: a stale origin/main, or a version this branch dropped. */
export function unmergedExtras({ committed, base, current }) {
  if (base === undefined || !committed) return [];
  return (committed.published ?? [])
    .filter((entry) => entry.version !== current.version && !(base?.published ?? []).some((item) => item.version === entry.version))
    .map((entry) => entry.version);
}

/**
 * Pretty JSON with a fixed layout: two-space indent, and an object made only of
 * strings, numbers, booleans or null printed on one line when it sits in an array.
 */
export function formatJson(value) {
  const flat = (item) => item && typeof item === "object" && !Array.isArray(item) && Object.values(item).every((child) => child === null || typeof child !== "object");
  const render = (item, indent, inArray) => {
    if (item === null || typeof item !== "object") return JSON.stringify(item);
    if (inArray && flat(item)) return `{ ${Object.entries(item).map(([key, child]) => `${JSON.stringify(key)}: ${JSON.stringify(child)}`).join(", ")} }`;
    const pad = "  ".repeat(indent + 1);
    const close = "  ".repeat(indent);
    if (Array.isArray(item)) {
      if (item.length === 0) return "[]";
      if (item.every((child) => child === null || typeof child !== "object")) return `[${item.map((child) => JSON.stringify(child)).join(", ")}]`;
      return `[\n${item.map((child) => pad + render(child, indent + 1, true)).join(",\n")}\n${close}]`;
    }
    const entries = Object.entries(item).filter(([, child]) => child !== undefined);
    if (entries.length === 0) return "{}";
    return `{\n${entries.map(([key, child]) => `${pad}${JSON.stringify(key)}: ${render(child, indent + 1, false)}`).join(",\n")}\n${close}}`;
  };
  return `${render(value, 0, false)}\n`;
}
