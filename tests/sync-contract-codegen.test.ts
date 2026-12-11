import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { runCodegen } from "../scripts/codegen.mjs";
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
  checkRegistry,
  checkSchema,
  checkRustKindFlags,
  checkSnapshotKeys,
  parseDatabaseTables,
  parseFrozenSmoke,
  parseRegistry,
  registryInsert,
  checkPublishedShapes,
  renderRust,
  renderShape,
  shapeOf,
  renderShapeSmoke,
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
/** Every file the generator reads or writes, copied into a temporary root. */
const GENERATOR_INPUTS = [CONTRACT_MODULE, SUPABASE_MIGRATIONS, CONTRACT_SMOKE, DATABASE_TYPES, RUST_IMPORT, RUST_SYNC_APPLY, RUST_GENERATED, SHAPE_SMOKE, SHAPES_DIRECTORY];
/** The canonical change: one Behavior column at the next contract (a name no real field will take). */
function withTestFlag(copy: Schema) {
  copy.contract += 1;
  kindOf(copy, "behavior").fields.push({ name: "codegen_test_flag", type: "boolean", since: copy.contract, default: false, serdeDefault: true });
  return copy;
}

beforeAll(async () => {
  original = (await loadTs(path.join(repoRoot, CONTRACT_MODULE))).ACCOUNT_SYNC_SCHEMA;
});
// verify() prints its skip note and write-mode warnings with console.warn; the tests read them here.
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  warn.mockRestore();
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

  it("covers occurrence_moves, which the frozen list once left out", () => {
    const copy = schema();
    kindOf(copy, "occurrence_move").fields.push({ name: "note", type: "string", nullable: true });
    expect(checkFrozenSmoke(copy, parseFrozenSmoke(read(CONTRACT_SMOKE)))).toEqual([expect.stringContaining("column occurrence_moves.note is neither in the frozen list nor registered after contract 3")]);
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
  it("marks every synced struct deny_unknown_fields", () => {
    const rowKinds = schema().kinds.filter((kind: { rust: string | null }) => kind.rust !== null);
    expect(read(RUST_GENERATED).match(/#\[serde\(deny_unknown_fields\)\]\npub struct /g)).toHaveLength(rowKinds.length);
  });

  it("reports a hand edit of the generated file as stale, naming the schema as the source", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-sync-contract-"));
    try {
      for (const file of GENERATOR_INPUTS) fs.cpSync(path.join(repoRoot, file), path.join(root, file), { recursive: true });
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

  it("keeps the two owner-decided upsert exceptions and requires every other later Behavior field", () => {
    const behavior = kindOf(schema(), "behavior");
    const exceptions = behavior.fields.filter((field: { upsertMayOmit?: string }) => field.upsertMayOmit).map((field: { name: string }) => field.name);
    // Owner decision (Ticket 397): a Behavior upsert may omit these two. Not drift.
    expect(exceptions).toEqual(["archive_notes", "routine_schedule"]);
    const required = upsertRequired(behavior);
    expect(required).not.toContain("archive_notes");
    expect(required).not.toContain("routine_schedule");
    expect(required).toContain("where_kind");
    const later = behavior.fields.filter((field: { default?: unknown; upsertMayOmit?: string }) => field.default !== undefined && !field.upsertMayOmit).map((field: { name: string }) => field.name);
    expect(required).toEqual(expect.arrayContaining(later));
  });

  it("refuses an upsert exception that does not record an owner decision", () => {
    const copy = schema();
    kindOf(copy, "behavior").fields.find((field: { name: string }) => field.name === "end_on").upsertMayOmit = "The Mac would refuse older writes.";
    expect(checkSchema(copy)).toEqual([expect.stringContaining('Field "behavior.end_on" has upsertMayOmit without an owner decision')]);
  });

  it("names a missing snapshot key", () => {
    const importRs = read(RUST_IMPORT).replace('"periods":super::period::owned_if_present(db,profile_id)?,', "");
    expect(checkSnapshotKeys(schema(), importRs)).toEqual([expect.stringContaining('snapshot() has no "periods" key for kind "period"')]);
  });
});

describe("generated SQL shape smoke (run by the Local Supabase rehearsal)", () => {
  /** The shape literal inside the smoke, parsed. */
  const literal = (sql: string) => JSON.parse(/\$shape\$\n([\s\S]*?)\n\$shape\$::jsonb;/.exec(sql)?.[1] ?? "null");

  it("is a rollback fixture in tests/sql that the rehearsal glob picks up", () => {
    expect(SHAPE_SMOKE).toMatch(/^tests\/sql\/[^/]+\.sql$/);
    const sql = read(SHAPE_SMOKE);
    expect(sql.startsWith(`-- Generated by \`npm run codegen\` from ${CONTRACT_MODULE}. Do not edit.`)).toBe(true);
    expect(sql).toMatch(/\nbegin;\n[\s\S]*\nrollback;\n$/);
  });

  it("carries every kind, field and row rule of the schema", () => {
    const shape = literal(renderShapeSmoke(schema()));
    expect(shape.contract).toBe(original.contract);
    expect(shape.kinds.map((kind: { kind: string }) => kind.kind)).toEqual(original.kinds.map((kind: { kind: string }) => kind.kind));
    expect(shape.kinds.find((kind: { kind: string }) => kind.kind === "occurrence_move").table).toBe("occurrence_moves");
    for (const kind of original.kinds) {
      expect(shape.kinds.find((entry: { kind: string }) => entry.kind === kind.kind).fields.map((field: { name: string }) => field.name)).toEqual(kind.fields.map((field: { name: string }) => field.name));
    }
    expect(shape.rowRules).toHaveLength(original.rowRules.length);
  });

  it("adds one line for the canonical new column, with its contract and default", () => {
    const before = renderShapeSmoke(schema()).split("\n");
    const after = renderShapeSmoke(withTestFlag(schema())).split("\n");
    const next = original.contract + 1;
    expect(after.length).toBe(before.length + 1);
    expect(after.map((line) => line.replace(/,$/, ""))).toContain(`      {"name":"codegen_test_flag","type":"boolean","since":${next},"default":false}`);
    expect(after).toContain(`  "contract": ${next},`);
  });
});

describe("kind flags against their hand-written Rust copies in sync_apply.rs", () => {
  const syncApply = () => read(RUST_SYNC_APPLY);

  it("agrees today, with the one recorded difference", () => {
    expect(checkRustKindFlags(schema(), syncApply())).toEqual([]);
  });

  it("names a kind whose appendOnly flag the Rust history argument does not follow", () => {
    const copy = schema();
    delete kindOf(copy, "mapping").appendOnly;
    const failures = checkRustKindFlags(copy, syncApply());
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain("the row_write calls that pass history = !replacement (appendOnly) differs from the schema; the Rust treats mapping so and the schema does not");
  });

  it("names a protectedDelete kind missing from the Rust delete refusal", () => {
    const rust = syncApply().replace("                | AccountSyncEntityKind::ImportedNote\n", "");
    expect(checkRustKindFlags(schema(), rust)).toEqual([expect.stringContaining("the delete refusal in validate_write (protectedDelete) differs from the schema; the schema flags imported_note and the Rust does not")]);
  });

  it("names an upsertKeyCheck kind whose UPSERT_REQUIRED the apply does not read", () => {
    const copy = schema();
    kindOf(copy, "period").upsertKeyCheck = true;
    expect(checkRustKindFlags(copy, syncApply())).toEqual([expect.stringContaining("the schema flags period and the Rust does not")]);
  });

  it("generates UPSERT_REQUIRED only for upsertKeyCheck kinds, and refuses an upsert flag elsewhere", () => {
    const copy = schema();
    copy.contract += 1;
    kindOf(copy, "period").fields.push({ name: "codegen_test_color", type: "string", nullable: true, since: copy.contract, default: null, serdeDefault: true });
    expect(renderRust(copy)).not.toContain("impl Period {");
    kindOf(copy, "period").fields.at(-1).upsertMayOmit = "Owner decision (test)";
    expect(checkSchema(copy)).toEqual([expect.stringContaining('kind "period" has no upsertKeyCheck')]);
  });
});

describe("add-only shape files (the versioning guard)", () => {
  /** A root with every file the generator reads, the contract module edited as text. */
  function copyRoot(edit: (text: string) => string) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cadence-sync-shapes-"));
    for (const file of GENERATOR_INPUTS) fs.cpSync(path.join(repoRoot, file), path.join(root, file), { recursive: true });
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
  const raise = (next: number) => (text: string) => text.replace(`export const ACCOUNT_SYNC_CONTRACT = ${original.contract};`, `export const ACCOUNT_SYNC_CONTRACT = ${next};`);
  /** The hosted copies of the canonical change: the printed INSERT in a new migration, and the regenerated database types. */
  function addHostedCopies(root: string, next: number) {
    fs.writeFileSync(path.join(root, SUPABASE_MIGRATIONS, "29991231000000_codegen_test_flag.sql"), `${registryInsert(next, "behavior", "codegen_test_flag", false)}\n`);
    const types = fs.readFileSync(path.join(root, DATABASE_TYPES), "utf8");
    fs.writeFileSync(path.join(root, DATABASE_TYPES), types.replace("      behaviors: {\n        Row: {\n", "      behaviors: {\n        Row: {\n          codegen_test_flag: boolean\n"));
  }
  /** origin/main holds the committed shape files. */
  const publishedGit = { mergeBase: () => "base", show: (_ref: string, file: string) => (fs.existsSync(path.join(repoRoot, file)) && file.startsWith(SHAPES_DIRECTORY) ? read(file) : null) };
  const withRoot = async (root: string, run: () => Promise<void>) => {
    try {
      await run();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };

  it("fails when the shape changes under a contract number that is on origin/main, names the field, and writes nothing", async () => {
    const root = copyRoot(addFlag(original.contract));
    await withRoot(root, async () => {
      const result = await runCodegen({ root, check: false, generators: [generator], git: publishedGit });
      expect(result.exitCode).toBe(1);
      expect(result.failures.join("\n")).toContain(`the shape of contract ${original.contract} changed (field behavior.codegen_test_flag added)`);
      expect(result.failures.join("\n")).toContain(`raise ACCOUNT_SYNC_CONTRACT to ${original.contract + 1}`);
      expect(result.written).toEqual([]);
      expect(fs.readFileSync(path.join(root, shapePath(original.contract)), "utf8")).toBe(read(shapePath(original.contract)));
    });
  });

  it("raising the contract writes a small new shape file and leaves the published one untouched", async () => {
    const next = original.contract + 1;
    const root = copyRoot((text) => raise(next)(addFlag(next)(text)));
    await withRoot(root, async () => {
      addHostedCopies(root, next);
      const result = await runCodegen({ root, check: false, generators: [generator], git: publishedGit });
      expect(result.failures).toEqual([]);
      expect(result.written.sort()).toEqual([RUST_GENERATED, SHAPE_SMOKE, shapePath(next)].sort());
      expect(fs.readFileSync(path.join(root, shapePath(original.contract)), "utf8")).toBe(read(shapePath(original.contract)));
      const added = fs.readFileSync(path.join(root, shapePath(next)), "utf8");
      expect(added).toContain(`{"kind":"behavior","name":"codegen_test_flag","type":"boolean","since":${next},"default":false}`);
      expect(added.split("\n").length).toBeLessThan(15);
    });
  });

  it("refuses a change to a field that an older published contract holds, even with a new contract", async () => {
    const next = original.contract + 1;
    const root = copyRoot((text) => raise(next)(addFlag(next)(text)).replace('{ name: "default_duration_minutes", type: "integer", nullable: true', '{ name: "default_duration_minutes", type: "integer"'));
    await withRoot(root, async () => {
      addHostedCopies(root, next);
      const result = await runCodegen({ root, check: false, generators: [generator], git: publishedGit });
      // default_duration_minutes came with its kind, so the first shape file published it.
      expect(result.failures.join("\n")).toContain(`the schema changes what contract ${SHAPES_BASELINE} published (field behavior.default_duration_minutes changed)`);
      expect(result.written).toEqual([]);
    });
  });

  it("writes the outputs under npm run codegen while a hosted copy still disagrees, and fails the check", async () => {
    const next = original.contract + 1;
    const root = copyRoot((text) => raise(next)(addFlag(next)(text)));
    await withRoot(root, async () => {
      const written = await runCodegen({ root, check: false, generators: [generator], git: publishedGit });
      expect(written.failures).toEqual([]);
      expect(String(warn.mock.calls.at(-1)?.[0])).toContain("hand-written cop(ies) still disagree with the schema");
      expect(written.written.sort()).toEqual([RUST_GENERATED, SHAPE_SMOKE, shapePath(next)].sort());
      const checked = await runCodegen({ root, check: true, generators: [generator], git: publishedGit });
      expect(checked.exitCode).toBe(1);
      expect(checked.failures.join("\n")).toContain(registryInsert(next, "behavior", "codegen_test_flag", false));
      expect(checked.failures.join("\n")).toContain('behaviors has no column for synced field "codegen_test_flag"');
    });
  });

  it("refuses an edited, deleted or stray file in the shapes directory", () => {
    const published = renderShape(schema(), original.contract);
    const files = [shapePath(original.contract)];
    const sources = (working: string | null, extra: string[] = []) => ({ files: [...files, ...extra], baseText: (contract: number) => (contract === original.contract ? published : null), workingText: () => working });
    expect(checkPublishedShapes(schema(), sources(published))).toEqual({ failures: [], skipped: null });
    expect(checkPublishedShapes(schema(), sources(null)).failures).toEqual([expect.stringContaining(`${shapePath(original.contract)} differs from origin/main or is missing`)]);
    expect(checkPublishedShapes(schema(), sources(published.replace(`"contract": ${original.contract},`, '"contract": 0,'))).failures).toEqual([expect.stringContaining("Rule: shape files are add-only")]);
    const stray = checkPublishedShapes(schema(), sources(published, [shapePath(original.contract + 2), `${SHAPES_DIRECTORY}/notes.json`])).failures;
    expect(stray).toEqual([expect.stringContaining(`${shapePath(original.contract + 2)}: not a shape file`), expect.stringContaining(`${SHAPES_DIRECTORY}/notes.json: not a shape file`)]);
  });

  it("compares meaning, not layout, so the renderer's format can change after publication", () => {
    const published = renderShape(schema(), original.contract);
    const relaid = JSON.stringify({ ...JSON.parse(published), generatedFrom: "another header" }, null, 4);
    const sources = { files: [], baseText: (contract: number) => (contract === original.contract ? published : null), workingText: () => relaid };
    expect(checkPublishedShapes(schema(), sources).failures).toEqual([]);
  });

  it("says why it skipped without Git data or without a published shape file", () => {
    expect(checkPublishedShapes(schema(), { files: [], baseText: null, workingText: () => null }).skipped).toContain("no Git data");
    expect(checkPublishedShapes(schema(), { files: [], baseText: () => null, workingText: () => null }).skipped).toContain("origin/main holds no shape file");
  });

  it("keeps a later field of a new kind out of that kind's first shape file", () => {
    const first = original.contract + 1;
    const copy = schema();
    const base = kindOf(copy, "category");
    const goal = { ...structuredClone(base), kind: "codegen_goal", table: "codegen_goals", since: first };
    type ShapeField = { name: string; owner?: boolean; since?: number };
    type Shape = { kinds: { kind: string; fields: ShapeField[] }[]; fields: ShapeField[] };
    goal.fields = goal.fields.map((field: ShapeField) => ({ ...field, since: undefined }));
    goal.fields.push({ ...structuredClone(base.fields.find((field: ShapeField) => !field.owner)!), name: "codegen_color", since: first + 1, default: null });
    copy.kinds.push(goal);
    const published = shapeOf(copy, first) as Shape;
    const goalShape = published.kinds.find((kind) => kind.kind === "codegen_goal")!;
    expect(goalShape.fields.map((field) => field.name)).not.toContain("codegen_color");
    expect((shapeOf(copy, first + 1) as Shape).fields).toEqual([expect.objectContaining({ kind: "codegen_goal", name: "codegen_color" })]);
  });

  it("does not count a field reorder as a shape change", () => {
    const copy = schema();
    kindOf(copy, "category").fields.reverse();
    expect(renderShape(copy)).toBe(renderShape(schema()));
  });
});
