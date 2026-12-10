// The MCP contract lock: one entry per contract version, append-only once merged.
// Helper of scripts/codegen/mcp-contract.generator.mjs; this file name has no
// ".generator.mjs" suffix, so the orchestrator does not load it as a generator.
//
// An entry records what a client of that version sees: the ordered tool names
// with their `since`, the sha256 of the tools/list payload it serves, a wider
// sha256 over the whole contract apart from version numbers (tools, errors,
// limits, scopes, data policy), and short per-tool and per-section digests so a
// failure can name what changed.
//
// Rules (pure functions below; tests/mcp-contract-codegen.test.mjs):
//   R1 the current contract computes exactly the entry for its version.
//   R2 every entry present at merge-base(HEAD, origin/main) is unchanged.
//   R3 against the previous entry: a removed tool needs a major bump, an added
//      tool a minor bump and `since` equal to the new version, a changed schema
//      or annotation a minor bump, any other change a patch bump; an existing
//      tool keeps its `since`; a version never moves without a change.
//   R4 the flag-gated alongside edition is numbered above the published one.
//   R5 existing tools keep their order in tools/list, unless the new version is
//      listed as a deliberate reorder. A new tool may go anywhere.
//
// Each entry names the recipe that computed it (`recipe`). A change to what an
// entry records or how it hashes adds a recipe to RECIPES and keeps the old one,
// so merged entries are always recomputed the way they were made.
import { createHash } from "node:crypto";

export const LOCK_PATH = "packages/core/src/integration/contract-lock.json";
export const SEQUENCES = ["published", "alongside"];
export const BUMPS = ["none", "patch", "minor", "major"];
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

const sha256 = (value) => createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex");
const digest = (value) => sha256(value).slice(0, 16);
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/**
 * JSON text with this entry's version numbers made neutral, so a bump alone changes
 * no digest:
 * - A string value equal to one of the two current versions (the `contract_version`
 *   const of get_account_context and of the error envelope) becomes "$VERSION". One
 *   token serves both editions, so the digests still compare when the two versions
 *   meet (an R4 failure). Versions inside longer text stay: published descriptions
 *   name past versions ("contract 1.8.0") that must not move with the next bump.
 * - In the alongside edition only, the notes "contract <alongside version>" that
 *   editions.ts writes become "contract $ALONGSIDE". Published text names only
 *   versions up to the published one, which R4 keeps below the alongside one.
 */
function neutral(value, { versions, alongsideVersion }) {
  let text = JSON.stringify(value);
  for (const version of versions) text = text.replaceAll(JSON.stringify(version), '"$VERSION"');
  if (alongsideVersion) text = text.replace(new RegExp(`contract ${escapeRegExp(alongsideVersion)}(?!\\.?\\d)`, "g"), "contract $ALONGSIDE");
  return text;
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
 * descriptors. tests/integration-alongside-contract.test.ts compares the server's
 * own bytes with the hash of this, so the two stay equal.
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
 * - toolsListSha256: sha256 of the tools/list payload this edition serves;
 * - sections and tools[].shape / tools[].text: 16-hex part digests that name what changed;
 * - tools[].name and tools[].since in tools/list order.
 */
function entryRecipe1(contract, alongside) {
  const options = alongside ? { alongside: true } : {};
  const version = contract.integrationContractVersion(options);
  const neutralOptions = {
    versions: [contract.integrationContractVersion({}), contract.integrationContractVersion({ alongside: true })],
    alongsideVersion: alongside ? version : null,
  };
  const neutralDigest = (value) => digest(neutral(value, neutralOptions));
  const operations = contract.INTEGRATION_OPERATION_NAMES.map((name) => contract.integrationOperationFor(name, options));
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
  const payload = mcpToolsPayload(contract.listIntegrationToolDescriptors(options), (name) => contract.getIntegrationOperation(name).scope);
  return {
    version,
    recipe: 1,
    contractSha256: sha256(neutral({ tools: canonicalTools, sections }, neutralOptions)),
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

/** Every recipe a lock entry may name. Keep old recipes: merged entries are recomputed with their own. */
export const RECIPES = Object.freeze({ 1: entryRecipe1 });
/** The recipe new entries use. */
export const LOCK_RECIPE = 1;

/**
 * The lock entry for one edition of the loaded contract (the namespace of
 * packages/core/src/integration/index.ts). `alongside` selects the flag-gated
 * edition; `recipe` an older recipe, to recompute a merged entry.
 */
export function lockEntry(contract, { alongside = false, recipe = LOCK_RECIPE } = {}) {
  const build = RECIPES[recipe];
  if (!build) throw new Error(`lock recipe ${JSON.stringify(recipe)} is not in RECIPES (scripts/codegen/mcp-contract-lock.mjs)`);
  return build(contract, alongside);
}

/**
 * What changed from `previous` to `current` (two entries of one recipe), and the
 * smallest bump the change needs. `problems` are `since` values that break the rule;
 * `checkSince` is false for the alongside edition, whose tools carry the published
 * `since`. `reordered` names the first existing tool that moved, or null.
 * `unchanged` is true when only the version differs.
 */
export function contractChanges(previous, current, { checkSince = true } = {}) {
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
      if (checkSince && tool.since !== current.version) {
        problems.push(`${tool.name} is new in ${current.version} but its since is "${tool.since}". Rule: a new tool's since is the version that adds it. Fix: set since: "${current.version}" in its readOperation or writeOperation in packages/core/src/integration/operations.ts.`);
      }
      continue;
    }
    if (old.since !== tool.since) {
      sinceMoved = true;
      if (checkSince) problems.push(`${tool.name} changed its since from "${old.since}" to "${tool.since}". Rule: since records the version that added the tool and never changes. Fix: set since: "${old.since}" again.`);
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

const SOURCE = {
  published: "INTEGRATION_CONTRACT_VERSION in packages/core/src/integration/version.ts",
  alongside: "INTEGRATION_ALONGSIDE_CONTRACT_VERSION in packages/core/src/integration/editions.ts",
};
const POLICY = "patch for wording, minor for a new tool or field, major for a removal (INTEGRATION_COMPATIBILITY_POLICY in version.ts)";

/**
 * The lock a run should hold: the frozen entries unchanged, plus the current entry
 * when its version is not frozen. Unfrozen entries of other versions are dropped:
 * they were never merged. Entries sort by version.
 */
export function nextLock({ frozen, current, generatedFrom }) {
  const result = { generatedFrom };
  for (const sequence of SEQUENCES) {
    const kept = frozen[sequence] ?? [];
    const entry = current[sequence];
    const entries = kept.some((item) => item.version === entry.version) ? [...kept] : [...kept, entry];
    result[sequence] = entries.sort((left, right) => compareVersions(left.version, right.version));
  }
  return result;
}

/** The frozen entries per sequence: those at the merge base, or every committed entry when Git cannot say. */
export function frozenEntries({ base, committed }) {
  const source = base === undefined ? committed : base;
  return Object.fromEntries(SEQUENCES.map((sequence) => [sequence, source?.[sequence] ?? []]));
}

/**
 * R1 to R5. `committed` is the lock file in the working tree (or null); `base` the
 * lock at the merge base (null when absent there, undefined when Git cannot say;
 * without Git every committed entry counts as merged). `current` holds this
 * checkout's entries at LOCK_RECIPE, and `entryFor(sequence, recipe)` recomputes one
 * with an older recipe. `deliberateReorders` lists published versions that reorder
 * existing tools on purpose; `baseRef` names the merge base in fix text. Returns
 * failure strings that state the rule and the fix.
 */
export function checkLock({ committed, base, current, entryFor, deliberateReorders = [], baseRef = "origin/main" }) {
  const recompute = entryFor ?? ((sequence, recipe) => (recipe === current[sequence].recipe ? current[sequence] : null));
  const failures = [];
  const frozen = frozenEntries({ base, committed });
  const newestOf = (items) => items.reduce((best, item) => (best && compareVersions(best.version, item.version) >= 0 ? best : item), null);
  for (const sequence of SEQUENCES) {
    const entry = current[sequence];
    const label = sequence === "published" ? "contract" : "alongside edition";
    if (!parseVersion(entry.version)) {
      failures.push(`${label} version "${entry.version}" is not x.y.z. Fix: set ${SOURCE[sequence]} to a version such as 1.9.0.`);
      continue;
    }
    const entries = frozen[sequence];
    const frozenEntry = entries.find((item) => item.version === entry.version);
    const newest = newestOf(entries);
    const previous = newestOf(entries.filter((item) => compareVersions(item.version, entry.version) < 0));
    const recomputed = (item) => {
      const value = recompute(sequence, item.recipe);
      if (!value) failures.push(`the ${sequence} entry for ${item.version} in ${LOCK_PATH} uses lock recipe ${JSON.stringify(item.recipe)}, which scripts/codegen/mcp-contract-lock.mjs does not have. Rule: RECIPES keeps every recipe a merged entry uses. Fix: restore that recipe.`);
      return value;
    };

    if (frozenEntry) {
      // R1: a frozen version describes exactly one contract.
      const now = recomputed(frozenEntry);
      if (!now) continue;
      if (JSON.stringify(now) !== JSON.stringify(frozenEntry)) {
        const { bump, changes } = contractChanges(frozenEntry, now, { checkSince: false });
        const needed = bump === "none" ? "patch" : bump;
        const suggestion = nextVersion(newest.version, needed);
        const fallback = now.toolsListSha256 !== frozenEntry.toolsListSha256 ? "the served tools/list bytes changed" : "the entry computes differently";
        failures.push(`${label} ${entry.version} is frozen (its lock entry is on origin/main) but the ${label} changed: ${listed(changes) || fallback}. ` +
          `Rule R1: a merged contract version never changes; a change takes a new version, here at least a ${needed} bump (${POLICY}). ` +
          `Fix: set ${SOURCE[sequence]} to ${suggestion} or higher${sequence === "published" && changes.some((text) => text.startsWith("added tool")) ? `, give each added tool since: "${suggestion}"` : ""}, then run "npm run codegen". ` +
          `If you changed how scripts/codegen/mcp-contract-lock.mjs computes entries, not the contract, add a recipe to RECIPES and leave recipe ${frozenEntry.recipe} as it is.`);
        continue;
      }
    } else if (newest && compareVersions(entry.version, newest.version) <= 0) {
      // A new version moves forward from every frozen entry (R3 needs an order).
      failures.push(`${label} version ${entry.version} is not above ${newest.version}, the newest version in ${LOCK_PATH}. Rule: versions only move forward. Fix: set ${SOURCE[sequence]} above ${newest.version}.`);
      continue;
    }

    // R3 and R5 against the previous version. They also run when the current version is
    // frozen: without Git every committed entry counts as frozen, and the rules still hold.
    if (!previous) continue;
    const now = recomputed(previous);
    if (!now) continue;
    const { bump, changes, problems, reordered, unchanged } = contractChanges(previous, now, { checkSince: sequence === "published" });
    failures.push(...problems.map((problem) => `${label} ${entry.version}: ${problem}`));
    const made = bumpBetween(previous.version, entry.version);
    // R4 may force the alongside edition up although nothing in it changed.
    const forcedByR4 = sequence === "alongside" && compareVersions(previous.version, current.published.version) <= 0;
    if (unchanged && !forcedByR4) {
      failures.push(`${label} ${entry.version} has no change from ${previous.version}. Rule R3: a version moves only with a contract change, so each version names one contract. ` +
        `Fix: set ${SOURCE[sequence]} back to ${previous.version}, then run "npm run codegen".`);
    } else if (!atLeast(made, bump)) {
      failures.push(`${label} ${previous.version} -> ${entry.version} is a ${made} bump, but ${listed(changes)} needs at least a ${bump} bump. ` +
        `Rule R3: ${POLICY}. Fix: set ${SOURCE[sequence]} to ${nextVersion(previous.version, bump)} or higher, then run "npm run codegen".`);
    }
    // R5: existing tools keep their place. The alongside edition lists tools in the same order.
    if (sequence === "published" && reordered && !deliberateReorders.includes(entry.version)) {
      failures.push(`contract ${entry.version} changes the tools/list order of existing tools: ${reordered}. Rule R5: existing tools keep their order; a new tool may go anywhere. ` +
        `Fix: restore the order in INTEGRATION_OPERATIONS (packages/core/src/integration/operations.ts). If the reorder is deliberate, add "${entry.version}" to DELIBERATE_REORDERS in scripts/codegen/mcp-contract.generator.mjs.`);
    }
  }
  // R2: entries at the merge base are immutable.
  if (base) {
    const restore = `run "git checkout ${baseRef} -- ${LOCK_PATH}" to restore the merged entries, then "npm run codegen", which appends the current version again`;
    for (const sequence of SEQUENCES) {
      for (const entry of base[sequence] ?? []) {
        const now = committed?.[sequence]?.find((item) => item.version === entry.version);
        if (!now) failures.push(`${LOCK_PATH} lost the ${sequence} entry for ${entry.version}, which is on origin/main. Rule R2: merged lock entries are append-only. Fix: ${restore}.`);
        else if (JSON.stringify(now) !== JSON.stringify(entry)) failures.push(`${LOCK_PATH} changed the ${sequence} entry for ${entry.version}, which is on origin/main. Rule R2: merged lock entries never change. Fix: ${restore}. A changed contract takes a new version.`);
      }
    }
  }
  // R4: the alongside edition is built on the published one, so it is numbered above it.
  const [published, alongside] = [current.published.version, current.alongside.version];
  if (parseVersion(published) && parseVersion(alongside) && compareVersions(alongside, published) <= 0) {
    failures.push(`the alongside edition is ${alongside} but the published contract is ${published}. Rule R4: the flag-gated edition adds to the published contract, so its version is higher. Fix: set ${SOURCE.alongside} to ${nextVersion(published, "minor")} or higher, then run "npm run codegen".`);
  }
  return failures;
}

/** Entries in `committed` that the merge base lacks, other than the current versions: a stale origin/main, or a version this branch dropped. */
export function unmergedExtras({ committed, base, current }) {
  if (base === undefined || !committed) return [];
  return SEQUENCES.flatMap((sequence) => (committed[sequence] ?? [])
    .filter((entry) => entry.version !== current[sequence].version && !(base?.[sequence] ?? []).some((item) => item.version === entry.version))
    .map((entry) => `${sequence} ${entry.version}`));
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
