// Pure functions behind scripts/codegen/sync-contract.generator.mjs: parsers for the
// hand-written copies of the account sync contract (hosted migrations, SQL smokes, the
// generated database types, Rust) and the comparisons that verify() reports.
// Every function takes text or parsed data and returns data; nothing here reads files.
import ts from "typescript";

export const CONTRACT_MODULE = "packages/core/src/sync-contract/account-sync.contract.ts";
export const RUST_IMPORT = "apps/desktop/src-tauri/src/local_store/import.rs";
export const SUPABASE_MIGRATIONS = "supabase/migrations";
export const CONTRACT_SMOKE = "tests/sql/account-sync-contract-smoke.sql";
export const DATABASE_TYPES = "lib/db/database.types.ts";

const FIX_SCHEMA = `Fix: correct ${CONTRACT_MODULE}, or the copy named here if the schema is right.`;

/** snake_case kind to the Rust enum variant. */
export const variantOf = (kind) => kind.split("_").map((word) => word[0].toUpperCase() + word.slice(1)).join("");

const SCALAR_RUST = { string: "String", integer: "i64", boolean: "bool", json: "Value", string_array: "Vec<String>" };

/** The Rust type of a field: its override, or the wire type wrapped in Option when nullable. */
export function rustTypeOf(field) {
  if (field.rust) return field.rust;
  const inner = SCALAR_RUST[field.type];
  return field.nullable ? `Option<${inner}>` : inner;
}

/** The SQLite storage class the generic row reader needs: JSON text, 0/1 boolean, or neither. */
export function storageOf(field) {
  const type = rustTypeOf(field).replace(/^Option<(.+)>$/, "$1");
  if (type === "bool") return "bool";
  if (type === "Value" || type.startsWith("Vec<")) return "json";
  return "plain";
}

const rowKinds = (schema) => schema.kinds.filter((kind) => kind.rust !== null);

/** Keys a Mac must find in an upsert of the kind (fields added after it, minus the recorded exceptions). */
export function upsertRequired(kind) {
  return kind.fields.filter((field) => (field.default !== undefined || field.upsertRequired) && !field.upsertMayOmit).map((field) => field.name);
}

/** Keys of a synced value (the owner and local-only columns are stripped). */
export const syncKeys = (kind) => kind.fields.filter((field) => !field.owner && !field.localOnly).map((field) => field.name);

// ---------------------------------------------------------------------------
// The schema on its own.

/** Rules the schema must satisfy before anything is compared with it. */
export function checkSchema(schema) {
  const failures = [];
  const fail = (message) => failures.push(`${message} ${FIX_SCHEMA}`);
  const kinds = new Map();
  let highest = 1;
  for (const kind of schema.kinds) {
    if (kinds.has(kind.kind)) fail(`Kind "${kind.kind}" is listed twice.`);
    kinds.set(kind.kind, kind);
    if (kind.since > schema.contract) fail(`Kind "${kind.kind}" has since ${kind.since}, after ACCOUNT_SYNC_CONTRACT ${schema.contract}.`);
    highest = Math.max(highest, kind.since);
    const names = new Set();
    for (const field of kind.fields) {
      if (names.has(field.name)) fail(`Field "${kind.kind}.${field.name}" is listed twice.`);
      names.add(field.name);
      if (!SCALAR_RUST[field.type]) fail(`Field "${kind.kind}.${field.name}" has type "${field.type}"; use string, integer, boolean, json or string_array.`);
      if (field.since !== undefined) {
        highest = Math.max(highest, field.since);
        if (field.since <= kind.since) fail(`Field "${kind.kind}.${field.name}" has since ${field.since}, not after its kind (since ${kind.since}). Remove "since".`);
        if (field.since > schema.contract) fail(`Field "${kind.kind}.${field.name}" has since ${field.since}, after ACCOUNT_SYNC_CONTRACT ${schema.contract}.`);
        if (field.default === undefined) fail(`Field "${kind.kind}.${field.name}" was added at contract ${field.since} but has no default. Rule: an older row must read as something.`);
      }
      if (typeof field.serdeDefault === "string" && typeof field.default !== "string") fail(`Field "${kind.kind}.${field.name}" names a serde default function but has no string default for it to return.`);
      if (field.upsertMayOmit !== undefined && field.default === undefined) fail(`Field "${kind.kind}.${field.name}" has upsertMayOmit but no default, so nothing requires it anyway. Remove upsertMayOmit.`);
    }
    if (kind.rust !== null && !kind.fields.some((field) => field.owner)) fail(`Kind "${kind.kind}" has no owner field (user_id).`);
  }
  for (const kind of schema.kinds) {
    for (const parent of kind.parents) {
      if (!kinds.has(parent.kind)) fail(`Kind "${kind.kind}" names parent kind "${parent.kind}", which is not a kind.`);
      if (!kind.fields.some((field) => field.name === parent.field)) fail(`Kind "${kind.kind}" names parent field "${parent.field}", which is not one of its fields.`);
    }
  }
  for (const rule of schema.rowRules) {
    if (!kinds.has(rule.kind)) fail(`Row rule "${rule.rule}" names kind "${rule.kind}", which is not a kind.`);
    highest = Math.max(highest, rule.contract);
  }
  if (highest !== schema.contract) {
    failures.push(highest > schema.contract
      ? `The schema records a change at contract ${highest}, but ACCOUNT_SYNC_CONTRACT is ${schema.contract}. Fix: raise ACCOUNT_SYNC_CONTRACT in ${CONTRACT_MODULE}.`
      : `ACCOUNT_SYNC_CONTRACT is ${schema.contract}, but no kind, field or row rule in the schema has since ${schema.contract}. Rule: a contract number records a change. Fix: record the change (a field's "since", a kind's "since" or a rowRules entry) or lower the number.`);
  }
  return failures;
}

// ---------------------------------------------------------------------------
// Hosted registry rows in supabase/migrations.

const sqlString = (text) => (text === "null" ? null : text.replace(/^'|'$/g, "").replace(/''/g, "'"));

/** Every registry row inserted by a migration: { registry, contract, kind, field, defaultText, file }. */
export function parseRegistry(migrations) {
  const rows = [];
  for (const { name, text } of [...migrations].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    for (const statement of text.matchAll(/insert into cadence_private\.account_sync_contract_(additions|rows|row_rules)\s*\(([^)]*)\)\s*values([^;]*);/g)) {
      for (const tuple of statement[3].matchAll(/\(\s*(\d+)\s*,\s*'([a-z_]+)'\s*,\s*(null|'(?:[^']|'')*')\s*(?:,\s*(null|'(?:[^']|'')*')(?:::jsonb)?\s*)?\)/g)) {
        rows.push({ registry: statement[1], contract: Number(tuple[1]), kind: tuple[2], field: sqlString(tuple[3]), defaultText: tuple[4] === undefined ? null : sqlString(tuple[4]), file: name });
      }
    }
  }
  return rows;
}

const canonicalJson = (value) => JSON.stringify(value);

/** The INSERT a developer pastes into a new hosted migration for a schema entry. */
export function registryInsert(contract, kind, field, value) {
  const defaultSql = field === null ? "null" : `'${JSON.stringify(value).replace(/'/g, "''")}'::jsonb`;
  return `insert into cadence_private.account_sync_contract_additions (contract, kind, field, default_value) values (${contract}, '${kind}', ${field === null ? "null" : `'${field}'`}, ${defaultSql});`;
}

/** The schema against the registry rows: both directions, contract, kind, field and default. */
export function checkRegistry(schema, rows) {
  const failures = [];
  const kinds = new Map(schema.kinds.map((kind) => [kind.kind, kind]));
  const seen = new Set();
  for (const row of rows) {
    const where = `${row.file} registers (${row.contract}, '${row.kind}', ${row.field === null ? "null" : `'${row.field}'`}) in account_sync_contract_${row.registry}`;
    const kind = kinds.get(row.kind);
    if (!kind) {
      failures.push(`${where}, but the schema has no kind "${row.kind}". ${FIX_SCHEMA}`);
      continue;
    }
    if (row.registry !== "additions") {
      const rule = schema.rowRules.find((entry) => entry.registry === row.registry && entry.kind === row.kind && entry.rule === row.field);
      if (!rule) failures.push(`${where}, but the schema's rowRules has no such entry. ${FIX_SCHEMA}`);
      else if (rule.contract !== row.contract) failures.push(`${where}, but the schema's rowRules says contract ${rule.contract}. ${FIX_SCHEMA}`);
      seen.add(`rule:${row.registry}:${row.kind}:${row.field}`);
      continue;
    }
    if (row.field === null) {
      if (kind.since !== row.contract) failures.push(`${where}, but the schema says kind "${row.kind}" has since ${kind.since}. ${FIX_SCHEMA}`);
      seen.add(`kind:${row.kind}`);
      continue;
    }
    const field = kind.fields.find((entry) => entry.name === row.field);
    if (!field) {
      failures.push(`${where}, but the schema has no field "${row.kind}.${row.field}". ${FIX_SCHEMA}`);
      continue;
    }
    seen.add(`field:${row.kind}.${row.field}`);
    if (field.since !== row.contract) failures.push(`${where}, but the schema says field "${row.kind}.${row.field}" has since ${field.since ?? "(none)"}. ${FIX_SCHEMA}`);
    let registered;
    try {
      registered = row.defaultText === null ? undefined : JSON.parse(row.defaultText);
    } catch {
      registered = row.defaultText;
    }
    if (canonicalJson(registered) !== canonicalJson(field.default)) {
      failures.push(`${where} with default ${row.defaultText ?? "null"}, but the schema's default for "${row.kind}.${row.field}" is ${canonicalJson(field.default)}. ${FIX_SCHEMA}`);
    }
  }
  const missing = (what, insert) => failures.push(`${what} has no hosted registry row in ${SUPABASE_MIGRATIONS}. Rule: the hosted contract is the highest registered contract, and a field without a row reaches older readers without a default. Fix: add this line to the new hosted migration (never to an existing one):\n    ${insert}`);
  for (const kind of schema.kinds) {
    if (kind.since > 1 && !seen.has(`kind:${kind.kind}`)) missing(`Kind "${kind.kind}" (since ${kind.since})`, registryInsert(kind.since, kind.kind, null));
    for (const field of kind.fields) {
      if (field.since !== undefined && !seen.has(`field:${kind.kind}.${field.name}`)) missing(`Field "${kind.kind}.${field.name}" (since ${field.since})`, registryInsert(field.since, kind.kind, field.name, field.default));
    }
  }
  for (const rule of schema.rowRules) {
    if (!seen.has(`rule:${rule.registry}:${rule.kind}:${rule.rule}`)) failures.push(`Row rule "${rule.kind}.${rule.rule}" (contract ${rule.contract}) has no row in cadence_private.account_sync_contract_${rule.registry}. Fix: register it in a new hosted migration, or remove it from ${CONTRACT_MODULE}.`);
  }
  const top = Math.max(0, ...rows.map((row) => row.contract));
  if (top !== schema.contract) failures.push(`The highest hosted registry contract in ${SUPABASE_MIGRATIONS} is ${top}, but ACCOUNT_SYNC_CONTRACT is ${schema.contract}. Rule: the server and this build must agree on the current contract. Fix: register the change in a new hosted migration, or correct ACCOUNT_SYNC_CONTRACT.`);
  return failures;
}

// ---------------------------------------------------------------------------
// The frozen column list in tests/sql/account-sync-contract-smoke.sql (run by the Local
// Supabase rehearsal against the live catalog). It stays hand-written: an independent witness.

/** Tables the frozen list leaves out today. Listed so a new table cannot be left out silently. */
export const FROZEN_LIST_GAPS = new Map([
  ["occurrence_moves", "Pre-existing gap (map G3): the frozen list never covered occurrence_moves; the TypeScript and Rust exact-shape checks still refuse a new column at run time."],
]);
/** Columns the smoke itself exempts by name, outside the frozen list. */
const SMOKE_EXEMPT = new Map([["occurrences", ["effective_start_at", "effective_end_at"]]]);

export function parseFrozenSmoke(text) {
  const frozen = /\$frozen\$([\s\S]*?)\$frozen\$/.exec(text);
  const kinds = /kinds jsonb := '(\{[\s\S]*?\})'::jsonb;/.exec(text);
  if (!frozen || !kinds) return null;
  return { frozen: JSON.parse(frozen[1]), kinds: JSON.parse(kinds[1]) };
}

/** Would the rehearsal accept every schema column? (Frozen, exempt, or registered above contract 3.) */
export function checkFrozenSmoke(schema, parsed) {
  if (!parsed) return [`${CONTRACT_SMOKE}: cannot find the $frozen$ list or the kinds map. Fix: restore them, or update scripts/codegen/sync-contract-lib.mjs if the smoke changed shape on purpose.`];
  const failures = [];
  for (const kind of rowKinds(schema)) {
    if (!(kind.table in parsed.frozen)) {
      if (!FROZEN_LIST_GAPS.has(kind.table)) failures.push(`${CONTRACT_SMOKE}: table ${kind.table} (kind "${kind.kind}") is missing from the frozen list and the kinds map. Rule: the rehearsal compares every synced table with the live catalog. Fix: add its columns and "${kind.table}": "${kind.kind}".`);
      continue;
    }
    if (parsed.kinds[kind.table] !== kind.kind) failures.push(`${CONTRACT_SMOKE}: the kinds map says ${kind.table} is "${parsed.kinds[kind.table]}", but the schema says "${kind.kind}". ${FIX_SCHEMA}`);
    const frozen = new Set(parsed.frozen[kind.table]);
    const exempt = new Set(SMOKE_EXEMPT.get(kind.table) ?? []);
    const columns = [...kind.fields.filter((field) => !field.owner).map((field) => ({ name: field.name, since: field.since })), ...kind.hostedOnly.map((name) => ({ name, since: undefined }))];
    for (const column of columns) {
      // The smoke exempts a column only through a field row above contract 3; a kind row does not count.
      if (frozen.has(column.name) || exempt.has(column.name) || (column.since ?? 0) > 3) continue;
      failures.push(`${CONTRACT_SMOKE}: column ${kind.table}.${column.name} is neither in the frozen list nor registered after contract 3, so the Local Supabase rehearsal would reject it. Fix: give the field "since" with a registry row, or correct ${CONTRACT_MODULE}.`);
    }
  }
  const tables = new Set(rowKinds(schema).map((kind) => kind.table));
  for (const table of Object.keys(parsed.kinds)) if (!tables.has(table)) failures.push(`${CONTRACT_SMOKE}: the kinds map names table ${table}, which no schema kind uses. ${FIX_SCHEMA}`);
  return failures;
}

// ---------------------------------------------------------------------------
// lib/db/database.types.ts (generated from a migrated local database by `supabase gen types`).

/** { table: { column: "string" | "string | null" | ... } } for public.Tables.*.Row. */
export function parseDatabaseTables(text) {
  const source = ts.createSourceFile("database.types.ts", text, ts.ScriptTarget.Latest, true);
  const member = (node, name) => node?.members?.find((entry) => entry.name && (entry.name.text ?? entry.name.escapedText) === name);
  const tables = {};
  ts.forEachChild(source, (node) => {
    if (!ts.isTypeAliasDeclaration(node) || node.name.text !== "Database") return;
    const list = member(member(node.type, "public")?.type, "Tables")?.type;
    for (const table of list?.members ?? []) {
      const row = member(table.type, "Row")?.type;
      tables[table.name.text] = Object.fromEntries((row?.members ?? []).map((entry) => [entry.name.text, entry.type.getText(source).replace(/\s+/g, " ")]));
    }
  });
  return tables;
}

const HOSTED_TYPE = { string: "string", integer: "number", boolean: "boolean", json: "Json", string_array: "string[]" };

/** Every synced field is a hosted column of the same type and nullability; no unknown column is exported. */
export function checkDatabaseTypes(schema, tables) {
  const failures = [];
  const fix = `Fix: run the gen types command in docs/ARCHITECTURE_MAP.md section 4 after the hosted migration, or correct ${CONTRACT_MODULE}.`;
  const compare = (where, field, hosted) => {
    if (hosted === undefined) return failures.push(`${DATABASE_TYPES}: ${where} has no column for synced field "${field.name}". ${fix}`);
    const expected = `${HOSTED_TYPE[field.type]}${field.nullable ? " | null" : ""}`;
    if (hosted !== expected) failures.push(`${DATABASE_TYPES}: ${where}.${field.column?.split(".")[1] ?? field.name} is "${hosted}", but the schema says ${field.type}${field.nullable ? ", nullable" : ""} ("${expected}"). ${fix}`);
  };
  for (const kind of schema.kinds) {
    if (kind.table === null) {
      const travelColumns = new Set(["user_id", ...kind.hostedOnly.map((entry) => entry.split(".")[1])]);
      for (const field of kind.fields) {
        const [table, column] = field.column.split(".");
        if (table === "travel_settings") travelColumns.add(column);
        compare(table, field, tables[table]?.[column]);
      }
      const extra = Object.keys(tables.travel_settings ?? {}).filter((column) => !travelColumns.has(column));
      if (extra.length) failures.push(`${DATABASE_TYPES}: travel_settings has column(s) ${extra.join(", ")} that the profile kind neither syncs nor lists in hostedOnly. Rule: a hosted column is either synced or recorded as server-only. ${FIX_SCHEMA}`);
      continue;
    }
    const row = tables[kind.table];
    if (!row) {
      failures.push(`${DATABASE_TYPES}: no table ${kind.table} for kind "${kind.kind}". ${fix}`);
      continue;
    }
    for (const field of kind.fields) compare(kind.table, field, row[field.name]);
    const known = new Set([...kind.fields.map((field) => field.name), ...kind.hostedOnly]);
    const extra = Object.keys(row).filter((column) => !known.has(column));
    if (extra.length) failures.push(`${DATABASE_TYPES}: ${kind.table} has column(s) ${extra.join(", ")} that kind "${kind.kind}" neither syncs nor lists in hostedOnly. Rule: the hosted snapshot exports every column (to_jsonb), so each one is a synced field or a recorded server-only column. ${FIX_SCHEMA}`);
    for (const column of kind.hostedOnly) if (!(column in row)) failures.push(`${DATABASE_TYPES}: hostedOnly column ${kind.table}.${column} does not exist. ${FIX_SCHEMA}`);
  }
  return failures;
}

// ---------------------------------------------------------------------------
// Parsers for Rust row types. The generated module is checked by byte comparison; these
// parsers prove that the renderer's output means what the schema says (tests), and that
// it equals the hand-written structs it replaced (the one-off equivalence script).

/** The AccountSyncEntityKind variants in order, or null when the enum is not in the text. */
export function parseRustEnum(text) {
  const body = /pub enum AccountSyncEntityKind \{([\s\S]*?)\n\}/.exec(text);
  return body ? [...body[1].matchAll(/^\s*(\w+),$/gm)].map((match) => match[1]) : null;
}

/** { Struct: { head: [lines above], fields: [{ name, rust, attrs, docs }] } } for every `pub struct` in the text. */
export function parseRustStructs(text) {
  const structs = {};
  for (const match of text.matchAll(/((?:^(?:\/\/.*|#\[.*\])\n)*)pub struct (\w+) \{\n([\s\S]*?)\n\}/gm)) {
    const fields = [];
    let pending = [];
    for (const line of match[3].split("\n")) {
      const trimmed = line.trim();
      const field = /^pub (\w+): (.+),$/.exec(trimmed);
      if (field) {
        fields.push({ name: field[1], rust: field[2], attrs: pending.filter((entry) => entry.startsWith("#[")), docs: pending.filter((entry) => entry.startsWith("//")) });
        pending = [];
      } else pending.push(trimmed);
    }
    structs[match[2]] = { head: match[1].split("\n").filter(Boolean), fields };
  }
  return structs;
}

/** { Struct: { table, json: [], bool: [] } } for every `impl StoredRow for`. */
export function parseStoredRows(text) {
  const stored = {};
  const pattern = /impl StoredRow for (\w+) \{\s*const TABLE: &'static str = "(\w+)";\s*const JSON_COLUMNS: &'static \[&'static str\] = &\[([\s\S]*?)\];\s*const BOOL_COLUMNS: &'static \[&'static str\] = &\[([\s\S]*?)\];/g;
  for (const match of text.matchAll(pattern)) {
    stored[match[1]] = { table: match[2], json: [...match[3].matchAll(/"(\w+)"/g)].map((entry) => entry[1]), bool: [...match[4].matchAll(/"(\w+)"/g)].map((entry) => entry[1]) };
  }
  return stored;
}

const serdeAttr = (field) => (field.serdeDefault === true ? "#[serde(default)]" : typeof field.serdeDefault === "string" ? `#[serde(default = "${field.serdeDefault}")]` : null);
const DERIVE = "#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]";
const DENY = "#[serde(deny_unknown_fields)]";

/**
 * The schema against parsed Rust: variant order, and per synced struct the derives,
 * deny_unknown_fields, field order, types, serde attributes, TABLE and the column lists.
 * Docs and comments are not compared.
 */
export function compareRust(schema, { variants, structs, stored }, where) {
  const failures = [];
  const expected = schema.kinds.map((kind) => variantOf(kind.kind));
  if (!variants) failures.push(`${where.enum}: cannot find "pub enum AccountSyncEntityKind".`);
  else if (variants.join(",") !== expected.join(",")) {
    const index = expected.findIndex((variant, position) => variants[position] !== variant);
    const at = index === -1 ? expected.length : index;
    failures.push(`${where.enum}: AccountSyncEntityKind differs from the schema's kinds at position ${at + 1} (Rust ${variants[at] ?? "(none)"}, schema ${expected[at] ?? "(none)"}). ${FIX_SCHEMA}`);
  }
  for (const kind of rowKinds(schema)) {
    const struct = structs[kind.rust];
    if (!struct) {
      failures.push(`${where.rows}: no struct ${kind.rust} for kind "${kind.kind}". ${FIX_SCHEMA}`);
      continue;
    }
    const attrs = struct.head.filter((line) => line.startsWith("#["));
    if (attrs.join("\n") !== [DERIVE, DENY].join("\n")) failures.push(`${where.rows}: struct ${kind.rust} has attributes ${attrs.join(" ")}; expected ${DERIVE} ${DENY}. Rule: deny_unknown_fields is how an older Mac refuses a newer row.`);
    const length = Math.max(struct.fields.length, kind.fields.length);
    for (let index = 0; index < length; index += 1) {
      const rust = struct.fields[index];
      const field = kind.fields[index];
      const label = `${kind.rust} field ${index + 1}`;
      if (!rust || !field || rust.name !== field.name) {
        failures.push(`${where.rows}: ${label} is ${rust?.name ?? "(none)"} in Rust and ${field?.name ?? "(none)"} in the schema ("${kind.kind}"). ${FIX_SCHEMA}`);
        break;
      }
      if (rust.rust !== rustTypeOf(field)) failures.push(`${where.rows}: ${kind.rust}.${field.name} is ${rust.rust} in Rust and ${rustTypeOf(field)} from the schema. ${FIX_SCHEMA}`);
      const attr = serdeAttr(field);
      if (rust.attrs.join(" ") !== (attr ?? "")) failures.push(`${where.rows}: ${kind.rust}.${field.name} has serde attributes "${rust.attrs.join(" ")}" in Rust and "${attr ?? ""}" from the schema. ${FIX_SCHEMA}`);
    }
    const impl = stored[kind.rust];
    if (!impl) {
      failures.push(`${where.rows}: no "impl StoredRow for ${kind.rust}".`);
      continue;
    }
    if (impl.table !== kind.table) failures.push(`${where.rows}: ${kind.rust}::TABLE is "${impl.table}", the schema says "${kind.table}". ${FIX_SCHEMA}`);
    for (const [list, storage] of [["json", "json"], ["bool", "bool"]]) {
      // db.rs only asks whether a column is in the list, so order does not matter here.
      const want = kind.fields.filter((field) => storageOf(field) === storage).map((field) => field.name);
      if ([...impl[list]].sort().join(",") !== [...want].sort().join(",")) failures.push(`${where.rows}: ${kind.rust}::${list.toUpperCase()}_COLUMNS is [${impl[list].join(", ")}], the schema's ${list} fields are [${want.join(", ")}]. ${FIX_SCHEMA}`);
    }
  }
  return failures;
}

/** Keys of the JSON object built in import.rs snapshot(): every kind's snapshotKey must be one. */
export function checkSnapshotKeys(schema, importRs) {
  const body = /pub fn snapshot\([\s\S]*?\n\}/.exec(importRs);
  if (!body) return [`${RUST_IMPORT}: cannot find "pub fn snapshot(". Fix: update scripts/codegen/sync-contract-lib.mjs if it moved on purpose.`];
  const keys = new Set([...body[0].matchAll(/"(\w+)":/g)].map((match) => match[1]));
  return schema.kinds.filter((kind) => !keys.has(kind.snapshotKey)).map((kind) => `${RUST_IMPORT}: snapshot() has no "${kind.snapshotKey}" key for kind "${kind.kind}". Rule: the Mac planner sees only rows the snapshot carries. Fix: add the key, or correct snapshotKey in ${CONTRACT_MODULE}.`);
}

// ---------------------------------------------------------------------------
// Generated Rust: apps/desktop/src-tauri/src/local_store/sync_contract.generated.rs.
// Formatted here, line by line, so the output never depends on rustfmt (no CI job runs it).

export const RUST_GENERATED = "apps/desktop/src-tauri/src/local_store/sync_contract.generated.rs";
const RUST_STD = new Set(["Option", "Vec", "String", "i64", "bool", "Value"]);
const rustString = (text) => JSON.stringify(text);
const rustList = (names) => `&[${names.map(rustString).join(", ")}]`;

/** The whole generated Rust module for the schema. */
export function renderRust(schema) {
  const kinds = rowKinds(schema);
  const named = new Set();
  for (const kind of kinds) for (const field of kind.fields) for (const word of rustTypeOf(field).match(/\w+/g)) if (!RUST_STD.has(word)) named.add(word);
  const lines = [
    `// Generated by \`npm run codegen\` from ${CONTRACT_MODULE}. Do not edit.`,
    "// The account sync entity kinds and the synced row types. rows.rs re-exports them and keeps",
    "// the local-only row types; sync_apply.rs keeps every per-kind rule as an exhaustive match.",
    `use super::rows::{${[...[...named].sort(), "StoredRow"].join(", ")}};`,
    "use serde::{Deserialize, Serialize};",
    "use serde_json::Value;",
    "",
    "#[derive(Debug, Clone, Copy, Eq, Hash, PartialEq, Serialize, Deserialize)]",
    '#[serde(rename_all = "snake_case")]',
    "pub enum AccountSyncEntityKind {",
    ...schema.kinds.map((kind) => `    ${variantOf(kind.kind)},`),
    "}",
  ];
  const defaultFunctions = [];
  for (const kind of kinds) {
    lines.push("", ...(kind.rustComment ?? []), DERIVE, DENY, `pub struct ${kind.rust} {`);
    for (const field of kind.fields) {
      lines.push(...(field.doc ?? []).map((line) => `    ${line}`));
      const attr = serdeAttr(field);
      if (attr) lines.push(`    ${attr}`);
      if (typeof field.serdeDefault === "string") defaultFunctions.push([field.serdeDefault, field.default]);
      lines.push(`    pub ${field.name}: ${rustTypeOf(field)},`);
    }
    lines.push("}");
    lines.push(`impl StoredRow for ${kind.rust} {`);
    lines.push(`    const TABLE: &'static str = ${rustString(kind.table)};`);
    lines.push(`    const JSON_COLUMNS: &'static [&'static str] = ${rustList(kind.fields.filter((field) => storageOf(field) === "json").map((field) => field.name))};`);
    lines.push(`    const BOOL_COLUMNS: &'static [&'static str] = ${rustList(kind.fields.filter((field) => storageOf(field) === "bool").map((field) => field.name))};`);
    lines.push("}");
    const required = upsertRequired(kind);
    if (required.length > 0) {
      lines.push(`impl ${kind.rust} {`);
      lines.push("    /// Keys an account sync upsert must name: each field added after the kind, minus recorded exceptions.");
      lines.push(`    pub const UPSERT_REQUIRED: &'static [&'static str] = ${rustList(required)};`);
      lines.push("}");
    }
  }
  for (const [name, value] of defaultFunctions) lines.push("", `fn ${name}() -> String {`, `    ${rustString(value)}.into()`, "}");
  lines.push("", "/// Every synced table with its columns in struct order, for the SQLite shape test.", "#[cfg(test)]", "pub const SYNCED_TABLES: &[(&str, &[&str])] = &[");
  for (const kind of kinds) lines.push(`    (${rustString(kind.table)}, ${rustList(kind.fields.map((field) => field.name))}),`);
  lines.push("];", "");
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Add-only shape files: packages/core/src/sync-contract/shapes/contract-<n>.json.
// The generator writes the current contract's file. Once a file is on origin/main it never
// changes, so a shape edit without a new contract number fails here instead of being
// regenerated consistently into every copy.

export const SHAPES_DIRECTORY = "packages/core/src/sync-contract/shapes";
export const shapePath = (contract) => `${SHAPES_DIRECTORY}/contract-${contract}.json`;

/** What a reader at the schema's contract sees: kinds, fields, defaults and row rules. No Rust or docs. */
export function shapeOf(schema) {
  const field = (entry) => ({
    name: entry.name,
    type: entry.type,
    ...(entry.nullable ? { nullable: true } : {}),
    ...(entry.since !== undefined ? { since: entry.since } : {}),
    ...(entry.default !== undefined ? { default: entry.default } : {}),
    ...(entry.owner ? { owner: true } : {}),
    ...(entry.localOnly ? { localOnly: true } : {}),
  });
  return {
    contract: schema.contract,
    rowRules: schema.rowRules.map((rule) => ({ contract: rule.contract, kind: rule.kind, rule: rule.rule })),
    // Fields sorted by name: reordering a Rust struct is not a shape change.
    kinds: schema.kinds.map((kind) => ({ kind: kind.kind, since: kind.since, table: kind.table, fields: [...kind.fields].sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)).map(field) })),
  };
}

/** The shape file text: one kind header per line group and one field per line, so a diff names the field. */
export function renderShape(schema) {
  const shape = shapeOf(schema);
  const lines = [
    "{",
    `  "generatedFrom": ${JSON.stringify(`Generated by \`npm run codegen\` from ${CONTRACT_MODULE}. Do not edit. Add-only: once on origin/main this file never changes; a shape change needs a new contract.`)},`,
    `  "contract": ${shape.contract},`,
    '  "rowRules": [',
    ...shape.rowRules.map((rule, index) => `    ${JSON.stringify(rule)}${index < shape.rowRules.length - 1 ? "," : ""}`),
    "  ],",
    '  "kinds": [',
  ];
  shape.kinds.forEach((kind, index) => {
    lines.push("    {", `      "kind": ${JSON.stringify(kind.kind)},`, `      "since": ${kind.since},`, `      "table": ${JSON.stringify(kind.table)},`, '      "fields": [');
    kind.fields.forEach((entry, position) => lines.push(`        ${JSON.stringify(entry)}${position < kind.fields.length - 1 ? "," : ""}`));
    lines.push("      ]", `    }${index < shape.kinds.length - 1 ? "," : ""}`);
  });
  lines.push("  ]", "}", "");
  return lines.join("\n");
}

/**
 * Published shapes stay as they were. `baseText(n)` is contract n's file at the merge base with
 * origin/main (null when absent there), `workingText(n)` the file in the working tree, and
 * `current` the text the schema renders for its own contract.
 */
export function checkPublishedShapes(schema, { baseText, workingText, current }) {
  const failures = [];
  for (let contract = 1; contract <= schema.contract; contract += 1) {
    const published = baseText(contract);
    if (published === null) continue;
    const file = shapePath(contract);
    if (contract === schema.contract && current !== published) {
      failures.push(`${file}: the shape of contract ${contract} changed (a kind, field, type, default or row rule), but contract ${contract} is already on origin/main. Rule: a published contract never changes shape; a Mac built for it reads every row by that shape. Fix: raise ACCOUNT_SYNC_CONTRACT to ${contract + 1} in ${CONTRACT_MODULE} (take the number from npm run ids:next), give the change since: ${contract + 1}, and run npm run codegen.`);
    } else if (workingText(contract) !== published) {
      failures.push(`${file} differs from origin/main or is missing. Rule: shape files are add-only; a published one never changes. Fix: restore it with "git checkout origin/main -- ${file}".`);
    }
  }
  return failures;
}
