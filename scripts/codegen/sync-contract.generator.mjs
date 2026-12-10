// The account sync contract (packages/core/src/sync-contract/account-sync.contract.ts)
// against every copy that stays hand-written: the hosted registry rows in the
// migrations, the frozen column list in the contract smoke, the generated database
// types, and the Rust enum, row structs and upsert key lists. TypeScript imports the
// contract module directly (the resolver, first-account-link.ts and the Mac adapter
// derive their kind lists, kind sets, field arrays and defaults from it), so no
// TypeScript copy is compared here.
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
} from "./sync-contract-lib.mjs";

/** The schema object, loaded from TypeScript. */
export async function loadSchema(ctx) {
  const contract = await ctx.loadTs(CONTRACT_MODULE);
  return contract.ACCOUNT_SYNC_SCHEMA;
}

export const generator = {
  name: "sync-contract",
  description: "Account sync contract: checks the hosted registry, SQL smoke, database types and Rust copies against the schema",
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
    const rows = ctx.read(RUST_ROWS) ?? "";
    const syncApply = ctx.read(RUST_SYNC_APPLY) ?? "";
    failures.push(...compareRust(schema, { variants: parseRustEnum(syncApply), structs: parseRustStructs(rows), stored: parseStoredRows(rows) }, { enum: RUST_SYNC_APPLY, rows: RUST_ROWS }));
    failures.push(...checkRustUpsertLists(schema, parseRustUpsertLists(syncApply), RUST_SYNC_APPLY));
    failures.push(...checkSnapshotKeys(schema, ctx.read(RUST_IMPORT) ?? ""));
    return failures;
  },
};
