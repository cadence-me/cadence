// The account sync contract (packages/core/src/sync-contract/account-sync.contract.ts)
// against every copy that stays hand-written: the hosted registry rows in the
// migrations, the frozen column list in the contract smoke, the generated database
// types, and the Rust enum, row structs and upsert key lists.
import {
  CONTRACT_MODULE,
  CONTRACT_SMOKE,
  DATABASE_TYPES,
  RUST_IMPORT,
  RUST_ROWS,
  RUST_SYNC_APPLY,
  SUPABASE_MIGRATIONS,
  checkDatabaseTypes,
  checkFrozenSmoke,
  checkRegistry,
  checkRustUpsertLists,
  checkSchema,
  checkSnapshotKeys,
  compareRust,
  parseDatabaseTables,
  parseFrozenSmoke,
  parseRegistry,
  parseRustEnum,
  parseRustStructs,
  parseRustUpsertLists,
  parseStoredRows,
  syncKeys,
} from "./sync-contract-lib.mjs";

const RESOLVER = "packages/core/src/resolvers/account-sync.resolver.ts";

/** The schema object, loaded from TypeScript. */
export async function loadSchema(ctx) {
  const contract = await ctx.loadTs(CONTRACT_MODULE);
  return contract.ACCOUNT_SYNC_SCHEMA;
}

const literalList = (text) => [...text.matchAll(/"(\w+)"/g)].map((match) => match[1]);
const sameSet = (left, right) => left.length === right.length && [...left].sort().join(",") === [...right].sort().join(",");

/** The resolver's hand-written kind list, kind sets and exact-shape field arrays. */
function checkResolver(schema, text) {
  const failures = [];
  const fix = `Fix: make ${RESOLVER} agree with ${CONTRACT_MODULE}.`;
  const kinds = /export const ACCOUNT_SYNC_ENTITY_KINDS = \[([^\]]*)\]/.exec(text);
  if (!kinds || literalList(kinds[1]).join(",") !== schema.kinds.map((kind) => kind.kind).join(",")) failures.push(`${RESOLVER}: ACCOUNT_SYNC_ENTITY_KINDS differs from the schema's kinds (order included). ${fix}`);
  for (const [name, flag] of [["HISTORY", "appendOnly"], ["READ_ONLY_KINDS", "readOnly"], ["PROTECTED_DELETE", "protectedDelete"]]) {
    const set = new RegExp(`const ${name} = new Set<AccountSyncEntityKind>\\(\\[([^\\]]*)\\]\\)`).exec(text);
    const want = schema.kinds.filter((kind) => kind[flag]).map((kind) => kind.kind);
    if (!set || !sameSet(literalList(set[1]), want)) failures.push(`${RESOLVER}: ${name} is not the set of kinds with ${flag} [${want.join(", ")}]. ${fix}`);
  }
  const arrays = {};
  for (const match of text.matchAll(/^\s+(\w+): \[([^\]]*)\],?$/gm)) arrays[match[1]] = literalList(match[2]);
  for (const [kind, pattern] of [["day_note", /const DAY_NOTE_FIELDS = \[([^\]]*)\]/], ["occurrence_move", /export const OCCURRENCE_MOVE_SYNC_FIELDS = \[([^\]]*)\]/], ["period", /const PERIOD_FIELDS = \[([^\]]*)\]/]]) {
    const match = pattern.exec(text);
    if (match) arrays[kind] = literalList(match[1]);
  }
  for (const kind of schema.kinds.filter((entry) => entry.exactShape)) {
    if (!arrays[kind.kind] || !sameSet(arrays[kind.kind], syncKeys(kind))) failures.push(`${RESOLVER}: the exact-shape field list for "${kind.kind}" is [${(arrays[kind.kind] ?? []).join(", ")}], the schema's synced keys are [${syncKeys(kind).join(", ")}]. ${fix}`);
  }
  return failures;
}

export const generator = {
  name: "sync-contract",
  description: "Account sync contract: checks the hosted registry, SQL smoke, database types, resolver and Rust copies against the schema",
  sources: [CONTRACT_MODULE],
  async generate() {
    return { outputs: [] };
  },
  async verify(ctx) {
    const schema = await loadSchema(ctx);
    const failures = checkSchema(schema);
    const migrations = ctx.list(SUPABASE_MIGRATIONS).filter((file) => file.endsWith(".sql")).map((file) => ({ name: file, text: ctx.read(file) }));
    failures.push(...checkRegistry(schema, parseRegistry(migrations)));
    failures.push(...checkFrozenSmoke(schema, parseFrozenSmoke(ctx.read(CONTRACT_SMOKE) ?? "")));
    failures.push(...checkDatabaseTypes(schema, parseDatabaseTables(ctx.read(DATABASE_TYPES) ?? "")));
    failures.push(...checkResolver(schema, ctx.read(RESOLVER) ?? ""));
    const rows = ctx.read(RUST_ROWS) ?? "";
    const syncApply = ctx.read(RUST_SYNC_APPLY) ?? "";
    failures.push(...compareRust(schema, { variants: parseRustEnum(syncApply), structs: parseRustStructs(rows), stored: parseStoredRows(rows) }, { enum: RUST_SYNC_APPLY, rows: RUST_ROWS }));
    failures.push(...checkRustUpsertLists(schema, parseRustUpsertLists(syncApply), RUST_SYNC_APPLY));
    failures.push(...checkSnapshotKeys(schema, ctx.read(RUST_IMPORT) ?? ""));
    return failures;
  },
};
