import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { runCodegen } from "../scripts/codegen.mjs";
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
  registryInsert,
} from "../scripts/codegen/sync-contract-lib.mjs";
import { loadTs } from "../scripts/lib/load-ts.mjs";

/**
 * scripts/codegen/sync-contract.generator.mjs: the account sync contract module against the
 * copies that stay hand-written. Each negative case breaks one copy (or the schema) in memory
 * and expects the failure to name the kind or field that differs.
 */
const repoRoot = path.resolve(import.meta.dirname, "..");
const read = (file: string) => fs.readFileSync(path.join(repoRoot, file), "utf8");
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a mutable copy of the `as const` schema
type Schema = any;
let original: Schema;
const schema = (): Schema => structuredClone(original);
const kindOf = (copy: Schema, kind: string) => copy.kinds.find((entry: { kind: string }) => entry.kind === kind);
const migrations = () => fs.readdirSync(path.join(repoRoot, SUPABASE_MIGRATIONS)).filter((name) => name.endsWith(".sql")).sort()
  .map((name) => ({ name: `${SUPABASE_MIGRATIONS}/${name}`, text: read(`${SUPABASE_MIGRATIONS}/${name}`) }));
const rustFacts = (rows = read(RUST_ROWS), syncApply = read(RUST_SYNC_APPLY)) => ({ variants: parseRustEnum(syncApply), structs: parseRustStructs(rows), stored: parseStoredRows(rows) });
const WHERE = { enum: RUST_SYNC_APPLY, rows: RUST_ROWS };
/** The canonical change: one Behavior column at the next contract. */
function withPrototypeFlag(copy: Schema) {
  copy.contract += 1;
  kindOf(copy, "behavior").fields.push({ name: "prototype_flag", type: "boolean", since: copy.contract, default: false, serdeDefault: true });
  return copy;
}

beforeAll(async () => {
  original = (await loadTs(path.join(repoRoot, CONTRACT_MODULE))).ACCOUNT_SYNC_SCHEMA;
});

describe("sync-contract generator", () => {
  it("passes on the repository", async () => {
    const result = await runCodegen({ root: repoRoot, check: true, only: "sync-contract" });
    expect(result.failures).toEqual([]);
    expect(result.exitCode).toBe(0);
  });

  it("refuses a contract number that records no change, and a change above the number", () => {
    const raised = schema();
    raised.contract += 1;
    expect(checkSchema(raised).join("\n")).toContain(`ACCOUNT_SYNC_CONTRACT is ${raised.contract}, but no kind, field or row rule in the schema has since ${raised.contract}`);
    const lagging = withPrototypeFlag(schema());
    lagging.contract -= 1;
    expect(checkSchema(lagging).join("\n")).toContain(`The schema records a change at contract ${lagging.contract + 1}, but ACCOUNT_SYNC_CONTRACT is ${lagging.contract}`);
  });

  it("refuses a later field without a default", () => {
    const copy = withPrototypeFlag(schema());
    delete kindOf(copy, "behavior").fields.at(-1).default;
    expect(checkSchema(copy)).toEqual([expect.stringContaining('Field "behavior.prototype_flag" was added at contract')]);
  });
});

describe("hosted registry rows (replaces the max-contract test as the only static registry check)", () => {
  it("prints the INSERT to paste when a schema field has no registry row", () => {
    const copy = withPrototypeFlag(schema());
    const failures = checkRegistry(copy, parseRegistry(migrations()));
    expect(failures.join("\n")).toContain('Field "behavior.prototype_flag" (since 14) has no hosted registry row');
    expect(failures.join("\n")).toContain(registryInsert(14, "behavior", "prototype_flag", false));
    expect(failures.join("\n")).toContain("The highest hosted registry contract in supabase/migrations is 13, but ACCOUNT_SYNC_CONTRACT is 14");
  });

  it("passes once the new migration carries the printed INSERT", () => {
    const copy = withPrototypeFlag(schema());
    const added = { name: `${SUPABASE_MIGRATIONS}/29991231000000_prototype_flag.sql`, text: `${registryInsert(14, "behavior", "prototype_flag", false)}\n` };
    expect(checkRegistry(copy, parseRegistry([...migrations(), added]))).toEqual([]);
  });

  it("names the field whose registered default differs", () => {
    const copy = schema();
    kindOf(copy, "behavior").fields.find((field: { name: string }) => field.name === "is_opportunity").default = true;
    expect(checkRegistry(copy, parseRegistry(migrations()))).toEqual([expect.stringMatching(/registers \(8, 'behavior', 'is_opportunity'\).*with default false, but the schema's default for "behavior.is_opportunity" is true/)]);
  });

  it("names a registered field the schema lacks", () => {
    const copy = schema();
    const behavior = kindOf(copy, "behavior");
    behavior.fields = behavior.fields.filter((field: { name: string }) => field.name !== "alongside");
    expect(checkRegistry(copy, parseRegistry(migrations()))).toEqual([expect.stringContaining('but the schema has no field "behavior.alongside"')]);
  });
});

describe("frozen column list in the contract smoke (rehearsal witness, read statically)", () => {
  it("names a column that the rehearsal would reject", () => {
    const copy = schema();
    kindOf(copy, "category").fields.push({ name: "color", type: "string" });
    expect(checkFrozenSmoke(copy, parseFrozenSmoke(read(CONTRACT_SMOKE)))).toEqual([expect.stringContaining("column categories.color is neither in the frozen list nor registered after contract 3")]);
  });

  it("accepts a column registered after contract 3", () => {
    expect(checkFrozenSmoke(withPrototypeFlag(schema()), parseFrozenSmoke(read(CONTRACT_SMOKE)))).toEqual([]);
  });

  it("names a new synced table missing from the frozen list", () => {
    const copy = schema();
    copy.kinds.push({ ...structuredClone(kindOf(copy, "period")), kind: "goal", table: "goals", rust: "Goal" });
    expect(checkFrozenSmoke(copy, parseFrozenSmoke(read(CONTRACT_SMOKE)))).toEqual([expect.stringContaining("table goals (kind \"goal\") is missing from the frozen list")]);
  });
});

describe("generated database types", () => {
  const tables = () => parseDatabaseTables(read(DATABASE_TYPES));

  it("names a synced field with no hosted column and a hosted column the schema does not record", () => {
    expect(checkDatabaseTypes(withPrototypeFlag(schema()), tables())).toEqual([expect.stringContaining('behaviors has no column for synced field "prototype_flag"')]);
    const hosted = tables();
    hosted.behaviors.secret_note = "string | null";
    expect(checkDatabaseTypes(schema(), hosted)).toEqual([expect.stringContaining("behaviors has column(s) secret_note that kind \"behavior\" neither syncs nor lists in hostedOnly")]);
  });

  it("names a nullability difference", () => {
    const hosted = tables();
    hosted.periods.note = "string";
    expect(checkDatabaseTypes(schema(), hosted)).toEqual([expect.stringContaining('periods.note is "string", but the schema says string, nullable')]);
  });
});

describe("Rust copies", () => {
  it("names a struct field that differs in type, serde attribute or order", () => {
    const rows = read(RUST_ROWS);
    const retyped = rows.replace("    pub sort_order: i64,\n    pub updated_at: String,\n    pub user_id: String,\n}\nimpl StoredRow for Category", "    pub sort_order: i32,\n    pub updated_at: String,\n    pub user_id: String,\n}\nimpl StoredRow for Category");
    expect(retyped).not.toBe(rows);
    expect(compareRust(schema(), rustFacts(retyped), WHERE)).toEqual([expect.stringContaining("Category.sort_order is i32 in Rust and i64 from the schema")]);
    const withoutDefault = rows.replace("    #[serde(default)]\n    pub alongside: Option<bool>,", "    pub alongside: Option<bool>,");
    expect(compareRust(schema(), rustFacts(withoutDefault), WHERE)).toEqual([expect.stringContaining('Behavior.alongside has serde attributes "" in Rust and "#[serde(default)]" from the schema')]);
    expect(compareRust(withPrototypeFlag(schema()), rustFacts(), WHERE)).toEqual([
      expect.stringContaining("Behavior field 33 is (none) in Rust and prototype_flag in the schema"),
      expect.stringContaining("Behavior::BOOL_COLUMNS is [active, alongside, browser_reminder_enabled, email_reminder_enabled, is_opportunity, inherit_parent_schedule], the schema's bool fields are"),
    ]);
  });

  it("names a row struct without deny_unknown_fields", () => {
    const rows = read(RUST_ROWS).replace("#[serde(deny_unknown_fields)]\npub struct Period {", "pub struct Period {");
    expect(compareRust(schema(), rustFacts(rows), WHERE)).toEqual([expect.stringContaining("struct Period has attributes")]);
  });

  it("names the first enum variant that differs", () => {
    const syncApply = read(RUST_SYNC_APPLY).replace("    DayNote,\n    BehaviorSourceLink,", "    BehaviorSourceLink,\n    DayNote,");
    expect(compareRust(schema(), rustFacts(undefined, syncApply), WHERE)).toEqual([expect.stringContaining("AccountSyncEntityKind differs from the schema's kinds at position 21 (Rust BehaviorSourceLink, schema DayNote)")]);
  });

  it("names a missing upsert key and a missing snapshot key", () => {
    const syncApply = read(RUST_SYNC_APPLY).replace('                    "alongside",\n', "");
    expect(checkRustUpsertLists(schema(), parseRustUpsertLists(syncApply), RUST_SYNC_APPLY)).toEqual([expect.stringContaining("the behavior upsert key list is")]);
    const importRs = read(RUST_IMPORT).replace('"periods":super::period::owned_if_present(db,profile_id)?,', "");
    expect(checkSnapshotKeys(schema(), importRs)).toEqual([expect.stringContaining('snapshot() has no "periods" key for kind "period"')]);
  });
});
