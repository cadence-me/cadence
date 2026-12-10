// The account sync contract (packages/core/src/sync-contract/account-sync.contract.ts).
//
// generate() writes the Rust side: AccountSyncEntityKind, the synced row structs with their
// StoredRow impls, the upsert key lists and the SQLite shape table
// (apps/desktop/src-tauri/src/local_store/sync_contract.generated.rs), and the current
// contract's add-only shape file (packages/core/src/sync-contract/shapes/contract-<n>.json).
// TypeScript imports the contract module directly, so no TypeScript is generated.
//
// verify() compares the schema with every copy that stays hand-written because it is
// immutable or produced elsewhere: the hosted registry rows in supabase/migrations, the
// frozen column list in the contract smoke, lib/db/database.types.ts, and the import.rs
// snapshot keys, and it refuses a change to a shape file that is already on origin/main.
// It never writes a migration; it prints the registry INSERT to paste.
import {
  CONTRACT_MODULE,
  CONTRACT_SMOKE,
  DATABASE_TYPES,
  RUST_GENERATED,
  RUST_IMPORT,
  SUPABASE_MIGRATIONS,
  checkDatabaseTypes,
  checkFrozenSmoke,
  checkRegistry,
  checkPublishedShapes,
  checkSchema,
  checkSnapshotKeys,
  parseDatabaseTables,
  parseFrozenSmoke,
  parseRegistry,
  renderRust,
  renderShape,
  shapePath,
} from "./sync-contract-lib.mjs";

/** The schema object, loaded from TypeScript. */
export async function loadSchema(ctx) {
  const contract = await ctx.loadTs(CONTRACT_MODULE);
  return contract.ACCOUNT_SYNC_SCHEMA;
}

export const generator = {
  name: "sync-contract",
  description: "Account sync contract: Rust row types and the add-only shape file from the schema; checks the hosted registry, SQL smoke and database types against it",
  sources: [CONTRACT_MODULE],
  async generate(ctx) {
    const schema = await loadSchema(ctx);
    return {
      outputs: [
        { path: RUST_GENERATED, content: renderRust(schema) },
        { path: shapePath(schema.contract), content: renderShape(schema) },
      ],
    };
  },
  async verify(ctx) {
    const schema = await loadSchema(ctx);
    const failures = checkSchema(schema);
    const migrations = ctx.list(SUPABASE_MIGRATIONS).filter((file) => file.endsWith(".sql")).map((file) => ({ name: file, text: ctx.read(file) }));
    failures.push(...checkRegistry(schema, parseRegistry(migrations)));
    failures.push(...checkFrozenSmoke(schema, parseFrozenSmoke(ctx.read(CONTRACT_SMOKE) ?? "")));
    failures.push(...checkDatabaseTypes(schema, parseDatabaseTables(ctx.read(DATABASE_TYPES) ?? "")));
    failures.push(...checkSnapshotKeys(schema, ctx.read(RUST_IMPORT) ?? ""));
    // Without Git data (the Dagger containers) or origin/main, the add-only rule cannot be checked here;
    // the CI verify job has both.
    const base = ctx.git?.mergeBase() ?? null;
    if (base !== null) {
      failures.push(...checkPublishedShapes(schema, {
        baseText: (contract) => ctx.git.show(base, shapePath(contract)),
        workingText: (contract) => ctx.read(shapePath(contract)),
        current: renderShape(schema),
      }));
    }
    return failures;
  },
};
