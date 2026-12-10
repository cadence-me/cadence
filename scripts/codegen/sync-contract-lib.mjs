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

/**
 * Keys a Mac must find in an upsert of the kind: every field with a default (a field added after
 * the kind) or upsertRequired, minus upsertMayOmit. Generated only for upsertKeyCheck kinds, whose
 * validate_write arm reads it. A default on such a kind therefore also makes the Mac stricter.
 */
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
      if (field.upsertMayOmit !== undefined && !String(field.upsertMayOmit).startsWith("Owner decision")) failures.push(`Field "${kind.kind}.${field.name}" has upsertMayOmit without an owner decision. Rule: only the owner lets a Mac upsert omit a later field; an agent never adds an exception to make a check pass. Fix: remove upsertMayOmit so the generated UPSERT_REQUIRED names the field, or ask the owner and record the answer as "Owner decision (Ticket <n>, <date>): <why>".`);
      if (field.upsertMayOmit !== undefined && field.default === undefined) fail(`Field "${kind.kind}.${field.name}" has upsertMayOmit but no default, so nothing requires it anyway. Remove upsertMayOmit.`);
      if ((field.upsertMayOmit !== undefined || field.upsertRequired) && kind.upsertKeyCheck !== true) fail(`Field "${kind.kind}.${field.name}" has upsertRequired or upsertMayOmit, but kind "${kind.kind}" has no upsertKeyCheck, so the Mac checks no upsert keys for it. Remove the field flag, or add upsertKeyCheck and read ${kind.rust}::UPSERT_REQUIRED in sync_apply.rs.`);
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
      failures.push(`${CONTRACT_SMOKE}: table ${kind.table} (kind "${kind.kind}") is missing from the frozen list and the kinds map. Rule: the rehearsal compares every synced table with the live catalog. Fix: add its columns and "${kind.table}": "${kind.kind}".`);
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
// Hand-written Rust in sync_apply.rs that must agree with the schema's kind flags. The four
// per-kind matches stay hand-written so the compiler forces a decision for a new kind; these
// checks read their arguments so that a flag changed on one side only is reported.

export const RUST_SYNC_APPLY = "apps/desktop/src-tauri/src/local_store/sync_apply.rs";
/** protectedDelete kinds that sync_apply.rs guards outside the shared delete refusal, and where. */
export const RUST_PROTECTED_ELSEWHERE = new Map([
  ["reminder_delivery", "validate_reminder_write accepts a reminder delete only together with its Occurrence's delete"],
]);

/** appendOnly, protectedDelete and upsertKeyCheck against their Rust copies in sync_apply.rs. */
export function checkRustKindFlags(schema, syncApply) {
  const failures = [];
  const fix = `Fix: make the flag in ${CONTRACT_MODULE} and the Rust in ${RUST_SYNC_APPLY} agree, or update checkRustKindFlags in scripts/codegen/sync-contract-lib.mjs if the Rust changed shape on purpose.`;
  const byRust = new Map(rowKinds(schema).map((kind) => [kind.rust, kind.kind]));
  const byVariant = new Map(schema.kinds.map((kind) => [variantOf(kind.kind), kind.kind]));
  const compare = (what, found, want) => {
    const missing = want.filter((kind) => !found.includes(kind));
    const extra = found.filter((kind) => !want.includes(kind));
    if (missing.length || extra.length) failures.push(`${RUST_SYNC_APPLY}: ${what} differs from the schema${missing.length ? `; the schema flags ${missing.join(", ")} and the Rust does not` : ""}${extra.length ? `; the Rust treats ${extra.join(", ")} so and the schema does not` : ""}. ${fix}`);
  };
  const sorted = (list) => [...new Set(list)].sort();
  const flagged = (flag) => sorted(schema.kinds.filter((kind) => kind[flag] === true).map((kind) => kind.kind));
  for (const call of ["row_write", "validate_row_write"]) {
    const pattern = new RegExp(`(?<![\\w])${call}::<(\\w+)>\\(\\s*db,\\s*profile,\\s*write,\\s*!replacement,`, "g");
    const history = sorted([...syncApply.matchAll(pattern)].map((match) => byRust.get(match[1]) ?? match[1]));
    if (history.length === 0) failures.push(`${RUST_SYNC_APPLY}: cannot find a ${call} call with history = !replacement. ${fix}`);
    else compare(`the ${call} calls that pass history = !replacement (appendOnly)`, history, flagged("appendOnly"));
  }
  const guard = /&& write\.operation == AccountSyncOperation::Delete\s*&& matches!\(\s*write\.kind,([\s\S]*?)\)\s*\{/.exec(syncApply);
  if (!guard) failures.push(`${RUST_SYNC_APPLY}: cannot find the delete refusal in validate_write. ${fix}`);
  else {
    const kinds = sorted([...guard[1].matchAll(/AccountSyncEntityKind::(\w+)/g)].map((match) => byVariant.get(match[1]) ?? match[1]));
    compare("the delete refusal in validate_write (protectedDelete)", kinds, flagged("protectedDelete").filter((kind) => !RUST_PROTECTED_ELSEWHERE.has(kind)));
  }
  const upsert = sorted([...syncApply.matchAll(/(\w+)::UPSERT_REQUIRED/g)].map((match) => byRust.get(match[1]) ?? match[1]));
  compare("the kinds whose UPSERT_REQUIRED the apply reads (upsertKeyCheck)", upsert, flagged("upsertKeyCheck"));
  return failures;
}

const serdeAttr = (field) => (field.serdeDefault === true ? "#[serde(default)]" : typeof field.serdeDefault === "string" ? `#[serde(default = "${field.serdeDefault}")]` : null);
const DERIVE = "#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]";
const DENY = "#[serde(deny_unknown_fields)]";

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
// This renderer is the template for a future Swift renderer (iOS): it reads the schema's
// neutral entries (kind, table, fields, type, nullable, default, doc, comment) and maps them to
// one language. Keep that mapping here, and keep language-specific data out of the schema
// unless it has no neutral form (the `rust` type overrides and `serdeDefault`).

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
    lines.push("", ...(kind.comment ?? []).map((line) => `/// ${line}`), DERIVE, DENY, `pub struct ${kind.rust} {`);
    for (const field of kind.fields) {
      lines.push(...(field.doc ?? []).map((line) => `    /// ${line}`));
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
    if (kind.upsertKeyCheck === true) {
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
// contract-13.json (the first) holds the whole shape a reader at contract 13 sees. Each later
// file holds only what its contract added: new kinds, new fields and new row rules. The
// generator writes every file from 13 to the current contract from the schema, so each one
// is the schema seen at that contract. Once a file is on origin/main its content never
// changes: a shape edit without a new contract fails here instead of being regenerated into
// every copy, and so does an edit to a field that an older contract already published.

export const SHAPES_DIRECTORY = "packages/core/src/sync-contract/shapes";
/** The first contract with a shape file. */
export const SHAPES_BASELINE = 13;
export const shapePath = (contract) => `${SHAPES_DIRECTORY}/contract-${contract}.json`;
const SHAPE_FILE = /^contract-(\d+)\.json$/;

const byName = (left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
const fieldShape = (entry) => ({
  name: entry.name,
  type: entry.type,
  ...(entry.nullable ? { nullable: true } : {}),
  ...(entry.since !== undefined ? { since: entry.since } : {}),
  ...(entry.default !== undefined ? { default: entry.default } : {}),
  ...(entry.owner ? { owner: true } : {}),
  ...(entry.localOnly ? { localOnly: true } : {}),
});
const ruleShape = (rule) => ({ contract: rule.contract, kind: rule.kind, rule: rule.rule });
// Fields sorted by name: reordering a Rust struct is not a shape change.
const kindShape = (kind, fields) => ({ kind: kind.kind, since: kind.since, table: kind.table, fields: [...fields].sort(byName).map(fieldShape) });
const fieldSince = (kind, field) => field.since ?? kind.since;

/**
 * Contract n's shape file as data. At SHAPES_BASELINE: every kind, field and row rule a reader
 * at that contract sees. Later: only what contract n added (kinds, fields of older kinds, row rules).
 */
export function shapeOf(schema, contract = schema.contract) {
  if (contract === SHAPES_BASELINE) {
    return {
      contract,
      rowRules: schema.rowRules.filter((rule) => rule.contract <= contract).map(ruleShape),
      kinds: schema.kinds.filter((kind) => kind.since <= contract).map((kind) => kindShape(kind, kind.fields.filter((field) => fieldSince(kind, field) <= contract))),
    };
  }
  return {
    contract,
    rowRules: schema.rowRules.filter((rule) => rule.contract === contract).map(ruleShape),
    kinds: schema.kinds.filter((kind) => kind.since === contract).map((kind) => kindShape(kind, kind.fields.filter((field) => fieldSince(kind, field) <= contract))),
    fields: schema.kinds.filter((kind) => kind.since < contract).flatMap((kind) => [...kind.fields].filter((field) => field.since === contract).sort(byName).map((field) => ({ kind: kind.kind, ...fieldShape(field) }))),
  };
}

const HEADER = {
  baseline: `Generated by \`npm run codegen\` from ${CONTRACT_MODULE}. Do not edit. Add-only: once on origin/main this file never changes; a shape change needs a new contract.`,
  delta: `Generated by \`npm run codegen\` from ${CONTRACT_MODULE}. Do not edit. Holds only what this contract added to the one before it. Add-only: once on origin/main this file never changes; a shape change needs a new contract.`,
};

/** Contract n's shape file text: one entry per line, so a diff names the kind or field. */
export function renderShape(schema, contract = schema.contract) {
  const shape = shapeOf(schema, contract);
  const list = (key, entries, indent, render) => {
    if (entries.length === 0) return [`${indent}${JSON.stringify(key)}: [],`];
    return [`${indent}${JSON.stringify(key)}: [`, ...entries.flatMap((entry, index) => render(entry, index < entries.length - 1 ? "," : "")), `${indent}],`];
  };
  const kind = (entry, comma) => [
    "    {", `      "kind": ${JSON.stringify(entry.kind)},`, `      "since": ${entry.since},`, `      "table": ${JSON.stringify(entry.table)},`,
    ...list("fields", entry.fields, "      ", (field, after) => [`        ${JSON.stringify(field)}${after}`]).map((line, index, all) => (index === all.length - 1 ? line.replace(/,$/, "") : line)),
    `    }${comma}`,
  ];
  const lines = [
    "{",
    `  "generatedFrom": ${JSON.stringify(contract === SHAPES_BASELINE ? HEADER.baseline : HEADER.delta)},`,
    `  "contract": ${shape.contract},`,
    ...list("rowRules", shape.rowRules, "  ", (rule, after) => [`    ${JSON.stringify(rule)}${after}`]),
    ...list("kinds", shape.kinds, "  ", kind),
    ...(shape.fields ? list("fields", shape.fields, "  ", (field, after) => [`    ${JSON.stringify(field)}${after}`]) : []),
  ];
  lines[lines.length - 1] = lines[lines.length - 1].replace(/,$/, "");
  lines.push("}", "");
  return lines.join("\n");
}

/** JSON with sorted object keys and without generatedFrom: what a shape file means, not how it is laid out. */
function shapeMeaning(value) {
  if (Array.isArray(value)) return `[${value.map(shapeMeaning).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).filter((key) => key !== "generatedFrom").sort().map((key) => `${JSON.stringify(key)}:${shapeMeaning(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}

/** Entry name to meaning, so a difference can name the kind, field or row rule. */
function shapeEntries(shape) {
  const entries = new Map();
  for (const rule of shape?.rowRules ?? []) entries.set(`row rule ${rule.kind}.${rule.rule}`, shapeMeaning(rule));
  for (const kind of shape?.kinds ?? []) {
    entries.set(`kind ${kind.kind}`, shapeMeaning({ ...kind, fields: undefined }));
    for (const field of kind.fields ?? []) entries.set(`field ${kind.kind}.${field.name}`, shapeMeaning(field));
  }
  for (const field of shape?.fields ?? []) entries.set(`field ${field.kind}.${field.name}`, shapeMeaning(field));
  return entries;
}

/** The entries that differ between two shapes, at most five, as one phrase. */
function describeShapeDifference(published, expected) {
  const left = shapeEntries(published);
  const right = shapeEntries(expected);
  const names = [...new Set([...left.keys(), ...right.keys()])].sort().filter((name) => left.get(name) !== right.get(name));
  const phrase = (name) => (!left.has(name) ? `${name} added` : !right.has(name) ? `${name} removed` : `${name} changed`);
  return names.length === 0 ? "the layout of the entries" : `${names.slice(0, 5).map(phrase).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
}

function parseShape(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * The add-only rule. `files` lists the shapes directory (posix paths), `baseText(n)` is contract
 * n's file at the merge base with origin/main (null when absent there) and `workingText(n)` the
 * file in the working tree. Pass `baseText: null` when there is no Git data or no origin/main;
 * the result then has a `skipped` reason. Returns { failures, skipped }.
 */
export function checkPublishedShapes(schema, { files, baseText, workingText }) {
  const failures = [];
  for (const file of files) {
    const match = SHAPE_FILE.exec(file.slice(SHAPES_DIRECTORY.length + 1));
    const contract = match ? Number(match[1]) : null;
    if (!file.startsWith(`${SHAPES_DIRECTORY}/`) || contract === null || contract < SHAPES_BASELINE || contract > schema.contract || file !== shapePath(contract)) {
      failures.push(`${file}: not a shape file of a contract from ${SHAPES_BASELINE} to ${schema.contract} (ACCOUNT_SYNC_CONTRACT). Rule: ${SHAPES_DIRECTORY} holds only contract-<n>.json files that the generator writes. Fix: delete the file; if it came from a renumbered branch, the generator writes the right one.`);
    }
  }
  if (baseText === null) return { failures, skipped: "no Git data or no refs/remotes/origin/main, so published shape files were not compared" };
  let published = 0;
  for (let contract = SHAPES_BASELINE; contract <= schema.contract; contract += 1) {
    const text = baseText(contract);
    if (text === null) continue;
    published += 1;
    const file = shapePath(contract);
    const base = parseShape(text);
    const expected = shapeOf(schema, contract);
    if (shapeMeaning(base) !== shapeMeaning(expected)) {
      const what = describeShapeDifference(base, expected);
      failures.push(contract === schema.contract
        ? `${file}: the shape of contract ${contract} changed (${what}), but contract ${contract} is already on origin/main. Rule: a published contract never changes shape; a Mac built for it reads every row by that shape. Fix: raise ACCOUNT_SYNC_CONTRACT to ${contract + 1} in ${CONTRACT_MODULE} (take the number from npm run ids:next), give the change since: ${contract + 1}, and run npm run codegen.`
        : `${file}: the schema changes what contract ${contract} published (${what}), and contract ${contract} is already on origin/main. Rule: a published contract never changes shape; raising the contract cannot fix this, because a Mac built for ${contract} still reads by it. Fix: undo that change in ${CONTRACT_MODULE}; record new data as a new field or kind with since: ${schema.contract + 1}.`);
    }
    const working = workingText(contract);
    if (working === null || shapeMeaning(parseShape(working)) !== shapeMeaning(base)) {
      failures.push(`${file} differs from origin/main or is missing. Rule: shape files are add-only; a published one never changes meaning. Fix: restore it with "git checkout origin/main -- ${file}".`);
    }
  }
  return { failures, skipped: published === 0 ? `origin/main holds no shape file for ${SHAPES_BASELINE === schema.contract ? `contract ${schema.contract}` : `contracts ${SHAPES_BASELINE} to ${schema.contract}`} yet, so the rule starts once ${shapePath(SHAPES_BASELINE)} is merged` : null };
}

// ---------------------------------------------------------------------------
// Generated SQL shape smoke: tests/sql/account-sync-contract-shape.generated.sql.
// The Local Supabase rehearsal runs every tests/sql/*.sql file, this one included, against a
// database with every migration applied. It compares the live database with the schema:
// the current contract, the exact columns of every synced table, the three hosted registries,
// and the projection each published contract reads. The hand-written contract smoke stays as an
// independent witness; this file adds coverage and replaces nothing.

export const SHAPE_SMOKE = "tests/sql/account-sync-contract-shape.generated.sql";
/** Tables the profile kind reads only some columns of: only the named columns are checked. */
export const PARTIAL_TABLES = ["profiles"];
/** The owner column of a table the profile kind reads in full (the profile has no owner field). */
export const PROFILE_OWNER_COLUMNS = ["travel_settings.user_id"];
/** The entity id every non-profile kind gets in the projection test; no hosted row rule names it. */
export const SHAPE_SMOKE_ID = "account-sync-shape-smoke";

const smokeField = (field) => ({
  name: field.name,
  type: field.type,
  ...(field.nullable ? { nullable: true } : {}),
  ...(field.since !== undefined ? { since: field.since } : {}),
  ...(field.default !== undefined ? { default: field.default } : {}),
  ...(field.owner ? { owner: true } : {}),
  ...(field.localOnly ? { localOnly: true } : {}),
  ...(field.column ? { column: field.column } : {}),
});

/** The schema as the smoke reads it: one kind, field or row rule per line, so a diff names it. */
function renderSmokeShape(schema) {
  const kinds = schema.kinds.map((kind, index) => {
    const head = { kind: kind.kind, since: kind.since, table: kind.table, hostedOnly: kind.hostedOnly };
    const fields = kind.fields.map((field, at) => `      ${JSON.stringify(smokeField(field))}${at < kind.fields.length - 1 ? "," : ""}`);
    return [`    ${JSON.stringify(head).replace(/\}$/, ', "fields": [')}`, ...fields, `    ]}${index < schema.kinds.length - 1 ? "," : ""}`];
  });
  const rules = schema.rowRules.map((rule, index) => `    ${JSON.stringify(ruleShape(rule)).replace(/\}$/, `,"registry":${JSON.stringify(rule.registry)}}`)}${index < schema.rowRules.length - 1 ? "," : ""}`);
  return [
    "{",
    `  "contract": ${schema.contract},`,
    `  "partialTables": ${JSON.stringify(PARTIAL_TABLES)},`,
    `  "profileOwnerColumns": ${JSON.stringify(PROFILE_OWNER_COLUMNS)},`,
    '  "rowRules": [',
    ...rules,
    "  ],",
    '  "kinds": [',
    ...kinds.flat(),
    "  ]",
    "}",
  ];
}

/** The whole generated SQL smoke. Everything except the shape literal is fixed text. */
export function renderShapeSmoke(schema) {
  return `-- Generated by \`npm run codegen\` from ${CONTRACT_MODULE}. Do not edit.
-- Account sync shape smoke (Ticket 397). The Local Supabase rehearsal runs it with every other
-- tests/sql/*.sql file, after all migrations are applied, and it changes nothing (rollback).
-- It compares the live database with the schema below:
--   1. cadence_private.account_sync_current_contract() equals ACCOUNT_SYNC_CONTRACT.
--   2. Every synced table has exactly the schema's columns (fields plus hostedOnly), with the
--      schema's nullability. For ${PARTIAL_TABLES.join(", ")}, only the columns the profile kind names;
--      ${PROFILE_OWNER_COLUMNS.join(", ")} is the profile's owner column.
--   3. The three hosted registries (account_sync_contract_additions, _rows, _row_rules) hold
--      exactly the schema's kinds, fields with "since", defaults and row rules.
--   4. For every contract from 1 to the current one, project_account_sync_snapshot shows
--      exactly the kinds and synced fields whose "since" is at most that contract.
-- tests/sql/account-sync-contract-smoke.sql stays hand-written: an independent witness.
-- A failure lists every difference, then the rule and the fix for each check that failed.
begin;

do $smoke$
declare
  shape jsonb := $shape$
${renderSmokeShape(schema).join("\n")}
$shape$::jsonb;
  module constant text := '${CONTRACT_MODULE}';
  problems text[] := array[]::text[];
  listed text[];
  hosted_contract integer := cadence_private.account_sync_current_contract();
  reader integer;
  snapshot jsonb;
  projected jsonb;
  projection_differences jsonb := '[]'::jsonb;
begin
  -- 1. The current contract.
  if hosted_contract <> (shape ->> 'contract')::integer then
    problems := problems || format('Check 1: the hosted current contract is %s, but ACCOUNT_SYNC_CONTRACT is %s.', hosted_contract, shape ->> 'contract')
      || format('Rule: the server and this build agree on the current contract. Fix: register the change in a new hosted migration (npm run codegen prints the INSERT), or correct ACCOUNT_SYNC_CONTRACT in %s and run npm run codegen.', module);
  end if;

  -- 2. Exact columns of every synced table.
  with kinds as (
    select kind from jsonb_array_elements(shape -> 'kinds') kind
  ), expected as (
    select coalesce(split_part(field ->> 'column', '.', 1), kind ->> 'table') as table_name,
      coalesce(split_part(field ->> 'column', '.', 2), field ->> 'name') as column_name,
      coalesce((field ->> 'nullable')::boolean, false) as nullable
    from kinds, jsonb_array_elements(kind -> 'fields') field
    union all
    select case when kind ->> 'table' is null then split_part(hosted, '.', 1) else kind ->> 'table' end,
      case when kind ->> 'table' is null then split_part(hosted, '.', 2) else hosted end,
      null
    from kinds, jsonb_array_elements_text(kind -> 'hostedOnly') hosted
    union all
    select split_part(owner, '.', 1), split_part(owner, '.', 2), null
    from jsonb_array_elements_text(shape -> 'profileOwnerColumns') owner
  ), actual as (
    select c.table_name::text as table_name, c.column_name::text as column_name, c.is_nullable = 'YES' as nullable
    from information_schema.columns c
    where c.table_schema = 'public' and c.table_name::text in (select table_name from expected)
  )
  select array_agg(problem order by problem) into listed from (
    select format('Check 2: public.%s.%s does not exist, but the schema has it.', e.table_name, e.column_name) as problem
    from expected e
    where not exists (select 1 from actual a where a.table_name = e.table_name and a.column_name = e.column_name)
    union all
    select format('Check 2: public.%s.%s exists, but the schema neither syncs it nor lists it in hostedOnly.', a.table_name, a.column_name)
    from actual a
    where not exists (select 1 from expected e where e.table_name = a.table_name and e.column_name = a.column_name)
      and not (shape -> 'partialTables') ? a.table_name
    union all
    select format('Check 2: public.%s.%s is %s, but the schema says %s.', e.table_name, e.column_name,
      case when a.nullable then 'nullable' else 'not null' end, case when e.nullable then 'nullable' else 'not null' end)
    from expected e join actual a on a.table_name = e.table_name and a.column_name = e.column_name
    where e.nullable is not null and e.nullable <> a.nullable
  ) differences;
  if listed is not null then
    problems := problems || listed
      || format('Rule: the hosted snapshot exports every column of a synced table (to_jsonb), so each column is a synced field or a hostedOnly column the snapshot leaves out. Fix: for a new column, add the field with "since" and "default" to %s and run npm run codegen (it prints the registry INSERT for the new hosted migration); for a server-only column, add it to the kind''s hostedOnly and to the snapshot''s exclusion list in a new hosted migration. For a missing column or a nullability difference, correct the schema or add a new hosted migration. Never edit an existing migration.', module);
  end if;

  -- 3. The hosted registries.
  with kinds as (
    select kind from jsonb_array_elements(shape -> 'kinds') kind
  ), expected as (
    select 'additions' as registry, (kind ->> 'since')::integer as contract, kind ->> 'kind' as kind, null::text as name, null::jsonb as default_value
    from kinds where (kind ->> 'since')::integer > 1
    union all
    select 'additions', (field ->> 'since')::integer, kind ->> 'kind', field ->> 'name', field -> 'default'
    from kinds, jsonb_array_elements(kind -> 'fields') field where field ? 'since'
    union all
    select rule ->> 'registry', (rule ->> 'contract')::integer, rule ->> 'kind', rule ->> 'rule', null
    from jsonb_array_elements(shape -> 'rowRules') rule
  ), actual as (
    select 'additions' as registry, addition.contract, addition.kind, addition.field as name, addition.default_value
    from cadence_private.account_sync_contract_additions addition
    union all
    select 'rows', hidden_row.contract, hidden_row.kind, hidden_row.id, null from cadence_private.account_sync_contract_rows hidden_row
    union all
    select 'row_rules', row_rule.contract, row_rule.kind, row_rule.rule, null from cadence_private.account_sync_contract_row_rules row_rule
  )
  select array_agg(problem order by problem) into listed from (
    select format('Check 3: cadence_private.account_sync_contract_%s has no row (%s, %L, %s%s), which the schema records.', e.registry, e.contract, e.kind,
      coalesce(quote_literal(e.name), 'null'), case when e.registry = 'additions' and e.name is not null then ', ' || quote_literal(e.default_value::text) else '' end) as problem
    from expected e
    where not exists (select 1 from actual a where a.registry = e.registry and a.contract = e.contract and a.kind = e.kind
      and a.name is not distinct from e.name and a.default_value is not distinct from e.default_value)
    union all
    select format('Check 3: cadence_private.account_sync_contract_%s holds (%s, %L, %s%s), which the schema does not record.', a.registry, a.contract, a.kind,
      coalesce(quote_literal(a.name), 'null'), case when a.registry = 'additions' and a.name is not null then ', ' || coalesce(quote_literal(a.default_value::text), 'null') else '' end)
    from actual a
    where not exists (select 1 from expected e where e.registry = a.registry and e.contract = a.contract and e.kind = a.kind
      and e.name is not distinct from a.name and e.default_value is not distinct from a.default_value)
  ) differences;
  if listed is not null then
    problems := problems || listed
      || format('Rule: the hosted registries decide what each contract reads, so they hold exactly what %s records. Fix: for a row the database lacks, add the INSERT that npm run codegen prints to a new hosted migration; for a row the schema lacks, record the kind, field, default or rowRules entry in the schema (a registry row is never deleted).', module);
  end if;

  -- 4. What each published contract reads.
  snapshot := jsonb_build_object('schemaVersion', 1, 'userId', gen_random_uuid(), 'fingerprint', '', 'entities', (
    select jsonb_agg(jsonb_build_object(
      'kind', kind ->> 'kind',
      'id', case when kind ->> 'table' is null then 'profile' else '${SHAPE_SMOKE_ID}' end,
      'value', (
        select coalesce(jsonb_object_agg(field ->> 'name', case field ->> 'type'
          when 'string' then '""'::jsonb when 'integer' then '0'::jsonb when 'boolean' then 'false'::jsonb else '[]'::jsonb end), '{}'::jsonb)
        from jsonb_array_elements(kind -> 'fields') field
        where not field ? 'owner' and not field ? 'localOnly')))
    from jsonb_array_elements(shape -> 'kinds') kind));
  for reader in 1 .. least(hosted_contract, (shape ->> 'contract')::integer) loop
    projected := cadence_private.project_account_sync_snapshot(snapshot, reader) -> 'entities';
    with expected_kinds as (
      select kind ->> 'kind' as kind from jsonb_array_elements(shape -> 'kinds') kind
      where (kind ->> 'since')::integer <= reader
    ), expected as (
      select kind ->> 'kind' as kind, field ->> 'name' as field
      from jsonb_array_elements(shape -> 'kinds') kind, jsonb_array_elements(kind -> 'fields') field
      where (kind ->> 'since')::integer <= reader and coalesce((field ->> 'since')::integer, (kind ->> 'since')::integer) <= reader
        and not field ? 'owner' and not field ? 'localOnly'
    ), actual_kinds as (
      select entity ->> 'kind' as kind from jsonb_array_elements(projected) entity
    ), actual as (
      select entity ->> 'kind' as kind, key as field from jsonb_array_elements(projected) entity, jsonb_object_keys(entity -> 'value') key
    )
    select projection_differences || coalesce(jsonb_agg(jsonb_build_object('subject', subject, 'visible', visible, 'reader', reader)), '[]'::jsonb)
    into projection_differences from (
      select format('kind %s', a.kind) as subject, true as visible
      from actual_kinds a where a.kind not in (select kind from expected_kinds)
      union all
      select format('kind %s', e.kind), false
      from expected_kinds e where e.kind not in (select kind from actual_kinds)
      union all
      select format('field %s.%s', a.kind, a.field), true
      from actual a where a.kind in (select kind from expected_kinds)
        and not exists (select 1 from expected e where e.kind = a.kind and e.field = a.field)
      union all
      select format('field %s.%s', e.kind, e.field), false
      from expected e where e.kind in (select kind from actual_kinds)
        and not exists (select 1 from actual a where a.kind = e.kind and a.field = e.field)
    ) differences;
  end loop;
  select array_agg(problem order by problem) into listed from (
    select format(case when (difference ->> 'visible')::boolean
        then 'Check 4: %s is visible to contract(s) %s, but the schema adds it later.'
        else 'Check 4: %s is hidden from contract(s) %s, but the schema gives it to them.' end,
      difference ->> 'subject', string_agg(difference ->> 'reader', ', ' order by (difference ->> 'reader')::integer)) as problem
    from jsonb_array_elements(projection_differences) difference
    group by difference ->> 'subject', difference ->> 'visible'
  ) grouped;
  if listed is not null then
    problems := problems || listed
      || 'Rule: a Mac built for contract n reads exactly the kinds and fields whose "since" is at most n; it refuses anything else. Fix: when check 3 also failed, fix the registry first. Otherwise the live cadence_private.project_account_sync_snapshot is wrong: correct it with create or replace in a new hosted migration.'::text;
  end if;

  if cardinality(problems) > 0 then
    raise exception '%', E'Account sync shape smoke (generated from the schema) failed:\\n' || array_to_string(problems, E'\\n');
  end if;
end;
$smoke$;

rollback;
`;
}
