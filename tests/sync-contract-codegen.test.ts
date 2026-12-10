import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import { runCodegen } from "../scripts/codegen.mjs";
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
  checkSchema,
  checkSnapshotKeys,
  compareRust,
  parseDatabaseTables,
  parseFrozenSmoke,
  parseRegistry,
  parseRustEnum,
  parseRustStructs,
  parseStoredRows,
  registryInsert,
  checkPublishedShapes,
  renderRust,
  renderShape,
  shapePath,
  upsertRequired,
} from "../scripts/codegen/sync-contract-lib.mjs";
import { generator } from "../scripts/codegen/sync-contract.generator.mjs";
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
/** The canonical change: one Behavior column at the next contract (a name no real field will take). */
function withTestFlag(copy: Schema) {
  copy.contract += 1;
  kindOf(copy, "behavior").fields.push({ name: "codegen_test_flag", type: "boolean", since: copy.contract, default: false, serdeDefault: true });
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
    const lagging = withTestFlag(schema());
    lagging.contract -= 1;
    expect(checkSchema(lagging).join("\n")).toContain(`The schema records a change at contract ${lagging.contract + 1}, but ACCOUNT_SYNC_CONTRACT is ${lagging.contract}`);
  });

  it("refuses a later field without a default", () => {
    const copy = withTestFlag(schema());
    delete kindOf(copy, "behavior").fields.at(-1).default;
    expect(checkSchema(copy)).toEqual([expect.stringContaining('Field "behavior.codegen_test_flag" was added at contract')]);
  });
});

describe("hosted registry rows (replaces the max-contract test as the only static registry check)", () => {
  it("prints the INSERT to paste when a schema field has no registry row", () => {
    const copy = withTestFlag(schema());
    const failures = checkRegistry(copy, parseRegistry(migrations()));
    const next = original.contract + 1;
    expect(failures.join("\n")).toContain(`Field "behavior.codegen_test_flag" (since ${next}) has no hosted registry row`);
    expect(failures.join("\n")).toContain(registryInsert(next, "behavior", "codegen_test_flag", false));
    expect(failures.join("\n")).toContain(`The highest hosted registry contract in supabase/migrations is ${original.contract}, but ACCOUNT_SYNC_CONTRACT is ${next}`);
  });

  it("passes once the new migration carries the printed INSERT", () => {
    const copy = withTestFlag(schema());
    const added = { name: `${SUPABASE_MIGRATIONS}/29991231000000_codegen_test_flag.sql`, text: `${registryInsert(original.contract + 1, "behavior", "codegen_test_flag", false)}\n` };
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
    expect(checkFrozenSmoke(withTestFlag(schema()), parseFrozenSmoke(read(CONTRACT_SMOKE)))).toEqual([]);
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
    expect(checkDatabaseTypes(withTestFlag(schema()), tables())).toEqual([expect.stringContaining('behaviors has no column for synced field "codegen_test_flag"')]);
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

describe("generated Rust (replaces the hand-written enum, row structs and upsert key list)", () => {
  it("means what the schema says: variants, derives, deny_unknown_fields, fields, types, serde attributes, tables and column lists", () => {
    const generated = read(RUST_GENERATED);
    expect(compareRust(schema(), { variants: parseRustEnum(generated), structs: parseRustStructs(generated), stored: parseStoredRows(generated) }, { enum: RUST_GENERATED, rows: RUST_GENERATED })).toEqual([]);
    const rowKinds = schema().kinds.filter((kind: { rust: string | null }) => kind.rust !== null);
    expect(generated.match(/#\[serde\(deny_unknown_fields\)\]\npub struct /g)).toHaveLength(rowKinds.length);
  });

  it("reports a hand edit of the generated file as stale, naming the schema as the source", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-sync-contract-"));
    try {
      for (const file of [CONTRACT_MODULE, SUPABASE_MIGRATIONS, CONTRACT_SMOKE, DATABASE_TYPES, RUST_IMPORT, RUST_GENERATED, shapePath(original.contract)]) {
        fs.cpSync(path.join(repoRoot, file), path.join(root, file), { recursive: true });
      }
      const target = path.join(root, RUST_GENERATED);
      fs.writeFileSync(target, read(RUST_GENERATED).replace("    pub sort_order: i64,\n    pub updated_at: String,\n    pub user_id: String,\n}\nimpl StoredRow for Category", "    pub sort_order: i32,\n    pub updated_at: String,\n    pub user_id: String,\n}\nimpl StoredRow for Category"));
      const result = await runCodegen({ root, check: true, generators: [generator], git: null });
      expect(result.exitCode).toBe(1);
      expect(result.stale).toEqual([expect.objectContaining({ path: RUST_GENERATED, generator: "sync-contract" })]);
      expect(result.stderr).toContain(`${RUST_GENERATED} [file] by sync-contract from ${CONTRACT_MODULE}: line`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("carries a new field into the struct, its column list and the upsert key list", () => {
    const rust = renderRust(withTestFlag(schema()));
    expect(rust).toContain("    #[serde(default)]\n    pub codegen_test_flag: bool,\n");
    expect(rust).toMatch(/impl StoredRow for Behavior \{[^}]*BOOL_COLUMNS[^\n]*"codegen_test_flag"/);
    expect(rust).toMatch(/impl Behavior \{[^}]*UPSERT_REQUIRED[^\n]*"codegen_test_flag"/);
  });

  it("keeps the Mac's two recorded upsert exceptions and requires every other later Behavior field", () => {
    const behavior = kindOf(schema(), "behavior");
    const exceptions = behavior.fields.filter((field: { upsertMayOmit?: string }) => field.upsertMayOmit).map((field: { name: string }) => field.name);
    // Drift found in the map: the hand-written list never named these two. Requiring them is an owner decision.
    expect(exceptions).toEqual(["archive_notes", "routine_schedule"]);
    const required = upsertRequired(behavior);
    expect(required).not.toContain("archive_notes");
    expect(required).not.toContain("routine_schedule");
    expect(required).toContain("where_kind");
    const later = behavior.fields.filter((field: { default?: unknown; upsertMayOmit?: string }) => field.default !== undefined && !field.upsertMayOmit).map((field: { name: string }) => field.name);
    expect(required).toEqual(expect.arrayContaining(later));
  });

  it("names a missing snapshot key", () => {
    const importRs = read(RUST_IMPORT).replace('"periods":super::period::owned_if_present(db,profile_id)?,', "");
    expect(checkSnapshotKeys(schema(), importRs)).toEqual([expect.stringContaining('snapshot() has no "periods" key for kind "period"')]);
  });
});

describe("add-only shape files (the versioning guard)", () => {
  /** A root with every file the generator reads, the canonical change applied to the contract module as text. */
  function copyRoot(edit: (text: string) => string) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-sync-shapes-"));
    for (const file of [CONTRACT_MODULE, SUPABASE_MIGRATIONS, CONTRACT_SMOKE, DATABASE_TYPES, RUST_IMPORT, RUST_GENERATED, shapePath(original.contract)]) {
      fs.cpSync(path.join(repoRoot, file), path.join(root, file), { recursive: true });
    }
    const contract = path.join(root, CONTRACT_MODULE);
    const text = fs.readFileSync(contract, "utf8");
    const next = edit(text);
    expect(next).not.toBe(text);
    fs.writeFileSync(contract, next);
    return root;
  }
  const addFlag = (since: number) => (text: string) => text.replace(
    '        { name: "is_opportunity",',
    `        { name: "codegen_test_flag", type: "boolean", since: ${since}, default: false, serdeDefault: true },\n        { name: "is_opportunity",`,
  );
  /** origin/main holds the committed shape file of the current contract. */
  const publishedGit = { mergeBase: () => "base", show: (_ref: string, file: string) => (file === shapePath(original.contract) ? read(shapePath(original.contract)) : null) };

  it("fails when the shape changes under a contract number that is on origin/main, and writes nothing", async () => {
    const root = copyRoot(addFlag(original.contract));
    try {
      const result = await runCodegen({ root, check: false, generators: [generator], git: publishedGit });
      expect(result.exitCode).toBe(1);
      expect(result.failures.join("\n")).toContain(`the shape of contract ${original.contract} changed`);
      expect(result.failures.join("\n")).toContain(`raise ACCOUNT_SYNC_CONTRACT to ${original.contract + 1}`);
      expect(result.written).toEqual([]);
      expect(fs.readFileSync(path.join(root, shapePath(original.contract)), "utf8")).toBe(read(shapePath(original.contract)));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("raising the contract writes a new shape file and leaves the published one untouched", async () => {
    const next = original.contract + 1;
    const root = copyRoot((text) => addFlag(next)(text).replace(`export const ACCOUNT_SYNC_CONTRACT = ${original.contract};`, `export const ACCOUNT_SYNC_CONTRACT = ${next};`));
    try {
      // The developer pastes the printed INSERT into a new hosted migration and regenerates the database types.
      fs.writeFileSync(path.join(root, SUPABASE_MIGRATIONS, "29991231000000_codegen_test_flag.sql"), `${registryInsert(next, "behavior", "codegen_test_flag", false)}\n`);
      const types = fs.readFileSync(path.join(root, DATABASE_TYPES), "utf8");
      fs.writeFileSync(path.join(root, DATABASE_TYPES), types.replace("      behaviors: {\n        Row: {\n", "      behaviors: {\n        Row: {\n          codegen_test_flag: boolean\n"));
      const result = await runCodegen({ root, check: false, generators: [generator], git: publishedGit });
      expect(result.failures).toEqual([]);
      expect(result.written.sort()).toEqual([RUST_GENERATED, shapePath(next)].sort());
      expect(fs.readFileSync(path.join(root, shapePath(original.contract)), "utf8")).toBe(read(shapePath(original.contract)));
      expect(fs.readFileSync(path.join(root, shapePath(next)), "utf8")).toContain(`{"name":"codegen_test_flag","type":"boolean","since":${next},"default":false}`);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses an edited or deleted published shape file", () => {
    const published = renderShape(schema());
    const sources = (working: string | null) => ({ baseText: (contract: number) => (contract === 12 ? published : null), workingText: () => working, current: renderShape(schema()) });
    expect(checkPublishedShapes(schema(), sources(published))).toEqual([]);
    expect(checkPublishedShapes(schema(), sources(null))).toEqual([expect.stringContaining(`${shapePath(12)} differs from origin/main or is missing`)]);
    expect(checkPublishedShapes(schema(), sources(`${published} `))).toEqual([expect.stringContaining("Rule: shape files are add-only")]);
  });

  it("does not count a field reorder as a shape change", () => {
    const copy = schema();
    kindOf(copy, "category").fields.reverse();
    expect(renderShape(copy)).toBe(renderShape(schema()));
  });
});
