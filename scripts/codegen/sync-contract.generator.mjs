// The account sync contract (packages/core/src/sync-contract/account-sync.contract.ts).
//
// generate() writes the Rust side: AccountSyncEntityKind, the synced row structs with their
// StoredRow impls, the upsert key lists and the SQLite shape table
// (apps/desktop/src-tauri/src/local_store/sync_contract.generated.rs), and one add-only shape
// file per contract from 13 to the current one (packages/core/src/sync-contract/shapes/), and
// the SQL shape smoke (tests/sql/account-sync-contract-shape.generated.sql) that the Local
// Supabase rehearsal runs against the migrated database. TypeScript imports the contract module
// directly, so no TypeScript is generated.
//
// verify() compares the schema with every copy that stays hand-written because it is
// immutable or produced elsewhere: the hosted registry rows in supabase/migrations, the
// frozen column list in the contract smoke, lib/db/database.types.ts, the import.rs snapshot
// keys and the kind flags in sync_apply.rs. Under `npm run codegen` those disagreements are
// printed as warnings and the outputs are still written, because the outputs depend on the
// schema alone; under `npm run codegen:check` they fail. A schema that breaks its own rules,
// and a change to a shape file that is already on origin/main, fail in both modes and block
// writing. It never writes a migration; it prints the registry INSERT to paste.
import {
  CONTRACT_MODULE,
  CONTRACT_SMOKE,
  DATABASE_TYPES,
  RUST_GENERATED,
  RUST_IMPORT,
  RUST_SYNC_APPLY,
  SHAPES_BASELINE,
  SHAPES_DIRECTORY,
  SHAPE_SMOKE,
  SUPABASE_MIGRATIONS,
  checkDatabaseTypes,
  checkFrozenSmoke,
  checkPublishedShapes,
  checkRegistry,
  checkRustKindFlags,
  checkSchema,
  checkSnapshotKeys,
  parseDatabaseTables,
  parseFrozenSmoke,
  parseRegistry,
  renderRust,
  renderShape,
  renderShapeSmoke,
  shapePath,
} from "./sync-contract-lib.mjs";

/** The schema object, loaded from TypeScript. */
export async function loadSchema(ctx) {
  const contract = await ctx.loadTs(CONTRACT_MODULE);
  return contract.ACCOUNT_SYNC_SCHEMA;
}

/** Disagreements with the hand-written copies (hosted registry, smoke, database types, Rust). */
export function copyFailures(schema, ctx) {
  const migrations = ctx.list(SUPABASE_MIGRATIONS).filter((file) => file.endsWith(".sql")).map((file) => ({ name: file, text: ctx.read(file) }));
  return [
    ...checkRegistry(schema, parseRegistry(migrations)),
    ...checkFrozenSmoke(schema, parseFrozenSmoke(ctx.read(CONTRACT_SMOKE) ?? "")),
    ...checkDatabaseTypes(schema, parseDatabaseTables(ctx.read(DATABASE_TYPES) ?? "")),
    ...checkSnapshotKeys(schema, ctx.read(RUST_IMPORT) ?? ""),
    ...checkRustKindFlags(schema, ctx.read(RUST_SYNC_APPLY) ?? ""),
  ];
}

/** The add-only rule against origin/main. Without Git data (the Dagger containers) or origin/main it reports why it skipped. */
export function shapeResult(schema, ctx) {
  const base = ctx.git?.mergeBase() ?? null;
  return checkPublishedShapes(schema, {
    files: ctx.list(SHAPES_DIRECTORY),
    baseText: base === null ? null : (contract) => ctx.git.show(base, shapePath(contract)),
    workingText: (contract) => ctx.read(shapePath(contract)),
  });
}

export const generator = {
  name: "sync-contract",
  description: "Account sync contract: Rust row types, the add-only shape files and the SQL shape smoke from the schema; checks the hosted registry, SQL smoke, database types and sync_apply.rs against it",
  sources: [CONTRACT_MODULE],
  async generate(ctx) {
    const schema = await loadSchema(ctx);
    const shapes = [];
    for (let contract = SHAPES_BASELINE; contract <= schema.contract; contract += 1) shapes.push({ path: shapePath(contract), content: renderShape(schema, contract) });
    return { outputs: [{ path: RUST_GENERATED, content: renderRust(schema) }, { path: SHAPE_SMOKE, content: renderShapeSmoke(schema) }, ...shapes] };
  },
  async verify(ctx) {
    const schema = await loadSchema(ctx);
    const shapes = shapeResult(schema, ctx);
    if (shapes.skipped) console.warn(`sync-contract: note: the published-shape rule was skipped: ${shapes.skipped}.`);
    const copies = copyFailures(schema, ctx);
    if (!ctx.check && copies.length > 0) {
      console.warn([`sync-contract: warning: ${copies.length} hand-written cop(ies) still disagree with the schema; npm run codegen:check fails until they agree.`, ...copies.map((failure) => `- ${failure}`)].join("\n"));
      return [...checkSchema(schema), ...shapes.failures];
    }
    return [...checkSchema(schema), ...shapes.failures, ...copies];
  },
};
