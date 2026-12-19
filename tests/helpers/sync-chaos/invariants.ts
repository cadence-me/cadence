import { execFileSync } from "node:child_process";
import { Temporal } from "@js-temporal/polyfill";
import type { AccountSyncEntity } from "@cadence/core/resolvers/account-sync.resolver";

/**
 * What must hold when a scenario has gone quiet. These checks do not call the merge
 * resolver: the canonical form below is written here, so a resolver that normalised a
 * real difference away would still be caught.
 */
export type Violation = {
  invariant:
    | "deadlock"
    | "stall"
    | "error-class"
    | "shape-drift"
    | "divergence"
    | "postgres-drift"
    | "sqlite-integrity"
    | "delta-i1"
    | "delta-i2"
    | "mode-divergence"
    | "harness";
  /** The failure with ids, dates and counts masked, so equal bugs bucket together. */
  signature: string;
  detail: string;
};

export type StoreView = { name: string; entities: readonly AccountSyncEntity[] };

/** Masks what varies between runs of the same failure. */
export function signatureOf(message: string): string {
  return message
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu, "<id>")
    .replace(/\b[0-9a-f]{64}\b/giu, "<hash>")
    .replace(/\d{4}-\d{2}-\d{2}T[0-9:.]+(?:Z|[+-]\d{2}:?\d{2})?/gu, "<instant>")
    .replace(/\d{4}-\d{2}-\d{2}/gu, "<date>")
    .replace(/\b\d{2}:\d{2}(?::\d{2})?\b/gu, "<time>")
    .replace(/\b\d+\b/gu, "<n>")
    .slice(0, 240);
}

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
const isObject = (value: unknown): value is Record<string, Json> => value !== null && typeof value === "object" && !Array.isArray(value);

/** Fields no two stores are meant to agree on: the write time, the owner, and a derived index key. */
const UNCOMPARED = new Set(["updated_at", "user_id", "schedule_range_identity"]);

function sorted(value: Json): Json {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key]!)]));
}

function instant(value: Json): Json {
  if (typeof value !== "string") return value;
  try { return Temporal.Instant.from(value).round({ smallestUnit: "microsecond", roundingMode: "halfEven" }).epochNanoseconds.toString(); } catch { return value; }
}

/** One row as every store should hold it: compared fields only, instants as numbers, keys in order. */
export function canonicalRow(value: Json): Record<string, Json> {
  if (!isObject(value)) return { value };
  return Object.fromEntries(Object.keys(value).filter((key) => !UNCOMPARED.has(key)).sort().map((key) =>
    [key, key.endsWith("_at") || key === "scheduled_for" ? instant(value[key]!) : sorted(value[key]!)]));
}

const index = (store: StoreView) => new Map(store.entities.map((entity) => [`${entity.kind}:${entity.id}`, entity]));

export function compareSnapshots(stores: readonly StoreView[]): Violation[] {
  const maps = stores.map(index);
  const keys = new Set(maps.flatMap((map) => [...map.keys()]));
  const buckets = new Map<string, string[]>();
  const add = (signature: string, detail: string) => { buckets.set(signature, [...(buckets.get(signature) ?? []), detail]); };
  for (const key of keys) {
    const kind = key.slice(0, key.indexOf(":"));
    const held = maps.map((map) => map.get(key));
    const missing = stores.filter((_, position) => !held[position]).map((store) => store.name);
    if (missing.length) { add(`${kind} missing on ${missing.join("+")}`, key); continue; }
    const rows = held.map((entity) => canonicalRow(entity!.value as Json));
    const fields = new Set<string>();
    for (const row of rows.slice(1)) {
      for (const field of new Set([...Object.keys(rows[0]!), ...Object.keys(row)])) {
        if (JSON.stringify(rows[0]![field]) !== JSON.stringify(row[field])) fields.add(field);
      }
    }
    if (fields.size) {
      const sample = [...fields].slice(0, 3).map((field) => `${field}: ${rows.map((row) => JSON.stringify(row[field])).join(" | ")}`).join("; ");
      add(`${kind} differs in ${[...fields].sort().join(",")}`, `${key} (${stores.map((store) => store.name).join(" | ")}) ${sample}`);
    }
  }
  return [...buckets].sort().map(([signature, details]) => ({
    invariant: "divergence", signature, detail: `${details.length} row(s); first: ${details.slice(0, 2).join(" ;; ").slice(0, 900)}`,
  }));
}

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/giu;
const SHA256_PATTERN = /^[0-9a-f]{64}$/iu;
const ISO_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

function maskUuids(value: Json, options: { sortArrays?: boolean; maskHashes?: boolean } = {}): Json {
  const { sortArrays = false, maskHashes = false } = options;
  if (typeof value === "string") {
    if (maskHashes && SHA256_PATTERN.test(value)) return "<hash>";
    return value.replace(UUID_PATTERN, "<id>");
  }
  if (Array.isArray(value)) {
    const mapped = value.map((item) => maskUuids(item, options));
    return sortArrays ? mapped.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))) : mapped;
  }
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => {
    const child = value[key]!;
    if (sortArrays && typeof child === "string" && ISO_INSTANT_PATTERN.test(child)) return [key, "<instant>"];
    return [key, maskUuids(child, options)];
  }));
}

/** Fields Postgres or connector completions fill from real wall-clock `now()`, which naturally differ between two sequential runs. */
const SERVER_CLOCK_FIELDS = new Set([
  "created_at",
  "effective_at",
  "recorded_at",
  "completed_at",
  "started_at",
  "previewed_at",
  "applied_at",
  "status_updated_at",
  "status_marked_at",
  "activity_start_at",
  "activity_end_at",
]);

/**
 * Compares the converged end states of two separate runs (delta vs full) whose Postgres
 * `gen_random_uuid()` ids and wall-clock `now()` timestamps differ: every kind must hold
 * the same multiset of canonical rows once UUIDs, hashes, server wall-clock fields, and
 * UUID tie-broken slot/schedule `sort_order` values (B35/B36) are normalized.
 */
export function compareModeEndStates(delta: readonly AccountSyncEntity[], full: readonly AccountSyncEntity[]): Violation[] {
  const normalizeScheduleGraph = (value: Json): Json => {
    if (Array.isArray(value)) return value.map(normalizeScheduleGraph);
    if (!isObject(value)) return value;
    const entries = Object.entries(value).map(([key, child]): [string, Json] => {
      if ((key === "time_entries" || key === "timeEntries" || key === "schedule_graph" || key === "scheduleGraph") && Array.isArray(child)) {
        const stripped = child.map((item) => {
          if (!isObject(item)) return normalizeScheduleGraph(item);
          const copy = { ...item };
          delete copy.sort_order;
          delete copy.sortOrder;
          return normalizeScheduleGraph(copy);
        });
        return [key, stripped.sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))];
      }
      return [key, normalizeScheduleGraph(child)];
    });
    return Object.fromEntries(entries);
  };
  const byKind = (entities: readonly AccountSyncEntity[]) => {
    const map = new Map<string, string[]>();
    for (const entity of entities) {
      const list = map.get(entity.kind) ?? [];
      const row = canonicalRow(entity.value as Json);
      for (const field of SERVER_CLOCK_FIELDS) {
        if (field in row && row[field] !== null) row[field] = "<clock>";
      }
      if (entity.kind === "schedule_slot" || entity.kind === "schedule") delete row.sort_order;
      const masked = maskUuids(row, { maskHashes: entity.kind === "import_run" }) as Record<string, Json>;
      if (entity.kind === "configuration_event") {
        if (masked.next_configuration !== undefined) masked.next_configuration = normalizeScheduleGraph(masked.next_configuration);
        if (masked.previous_configuration !== undefined) masked.previous_configuration = normalizeScheduleGraph(masked.previous_configuration);
      }
      if (entity.kind === "import_run" && masked.dry_run_summary !== undefined) {
        masked.dry_run_summary = maskUuids(masked.dry_run_summary, { sortArrays: true, maskHashes: true });
      }
      list.push(JSON.stringify(masked));
      map.set(entity.kind, list);
    }
    for (const list of map.values()) list.sort();
    return map;
  };
  const left = byKind(delta);
  const right = byKind(full);
  const violations: Violation[] = [];
  for (const kind of new Set([...left.keys(), ...right.keys()])) {
    const a = left.get(kind) ?? [];
    const b = right.get(kind) ?? [];
    if (a.length !== b.length) {
      violations.push({
        invariant: "mode-divergence",
        signature: `${kind} count differs between delta and full`,
        detail: `${kind}: delta=${a.length}, full=${b.length}`,
      });
      continue;
    }
    for (let i = 0; i < a.length; i += 1) {
      if (a[i] !== b[i]) {
        const lObj = JSON.parse(a[i]!) as Record<string, unknown>;
        const rObj = JSON.parse(b[i]!) as Record<string, unknown>;
        const diffFields = [...new Set([...Object.keys(lObj), ...Object.keys(rObj)])]
          .filter((k) => JSON.stringify(lObj[k]) !== JSON.stringify(rObj[k]))
          .slice(0, 4)
          .map((k) => `${k}: ${JSON.stringify(lObj[k])} | ${JSON.stringify(rObj[k])}`)
          .join("; ");
        violations.push({
          invariant: "mode-divergence",
          signature: `${kind} canonical row differs between delta and full`,
          detail: `${kind}[${i}] ${diffFields.slice(0, 500)}`,
        });
        break;
      }
    }
  }
  return violations;
}

const SNAKE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/u;
const folded = (key: string) => key.replaceAll("_", "").toLowerCase();

/** A key one store spells in another case than its peer, at any depth of the same row. */
function casingDrift(left: Json, right: Json, path: string, found: Set<string>) {
  if (Array.isArray(left) && Array.isArray(right)) { left.forEach((item, position) => casingDrift(item, right[position] ?? null, `${path}[]`, found)); return; }
  if (!isObject(left) || !isObject(right)) return;
  const other = new Map(Object.keys(right).map((key) => [folded(key), key]));
  for (const key of Object.keys(left)) {
    const peer = other.get(folded(key));
    if (peer !== undefined && peer !== key) found.add(`${path}.${key} vs ${peer}`);
    if (peer === key) casingDrift(left[key]!, right[key]!, `${path}.${key}`, found);
  }
}

export function compareShapes(stores: readonly StoreView[]): Violation[] {
  const maps = stores.map(index);
  const found = new Map<string, string>();
  for (const [position, store] of stores.entries()) {
    for (const entity of store.entities) {
      if (!isObject(entity.value)) continue;
      for (const key of Object.keys(entity.value)) {
        if (!SNAKE.test(key)) found.set(`${entity.kind} has the key ${key} on ${store.name}`, `${entity.kind}:${entity.id}`);
      }
      for (const [otherPosition, other] of maps.entries()) {
        if (otherPosition <= position) continue;
        const peer = other.get(`${entity.kind}:${entity.id}`);
        if (!peer || !isObject(peer.value)) continue;
        const mine = Object.keys(entity.value).filter((key) => !UNCOMPARED.has(key));
        const theirs = new Set(Object.keys(peer.value).filter((key) => !UNCOMPARED.has(key)));
        for (const key of mine) if (!theirs.has(key)) found.set(`${entity.kind}.${key} only on ${store.name} (not ${stores[otherPosition]!.name})`, `${entity.kind}:${entity.id}`);
        for (const key of theirs) if (!mine.includes(key)) found.set(`${entity.kind}.${key} only on ${stores[otherPosition]!.name} (not ${store.name})`, `${entity.kind}:${entity.id}`);
        const casing = new Set<string>();
        casingDrift(entity.value as Json, peer.value as Json, entity.kind, casing);
        for (const drift of casing) found.set(`casing ${drift} between ${store.name} and ${stores[otherPosition]!.name}`, `${entity.kind}:${entity.id}`);
      }
    }
  }
  return [...found].sort().map(([signature, detail]) => ({ invariant: "shape-drift", signature, detail }));
}

/** Error text that means a broken reference or a row shape one side did not expect. */
const ERROR_CLASSES: [string, RegExp][] = [
  ["foreign-key", /foreign key|FOREIGN KEY|\b23503\b|references missing|references a missing/u],
  ["unknown-field", /unknown field|missing field|unknown variant|Invalid typed local request|invalid type:|invalid value:/u],
  ["shape", /PGRST204|\b42703\b|column .+ does not exist|Could not find the .+ column|cannot be cast|invalid input syntax/u],
  ["constraint", /UNIQUE constraint failed|CHECK constraint failed|NOT NULL constraint failed|\b23505\b|\b23514\b|\b23502\b|duplicate key value/u],
];

export function classifyError(message: string): string | null {
  for (const [name, pattern] of ERROR_CLASSES) if (pattern.test(message)) return name;
  return null;
}

/** Foreign keys and page integrity of one Mac's database file, read by the sqlite3 tool. */
export function sqliteIntegrity(name: string, databasePath: string): Violation[] {
  let output: string;
  try {
    output = execFileSync("sqlite3", [databasePath, "PRAGMA foreign_key_check; PRAGMA integrity_check;"], { encoding: "utf8" }).trim();
  } catch (error) {
    return [{ invariant: "harness", signature: "sqlite3 could not read a Mac database", detail: `${name}: ${String(error).slice(0, 300)}` }];
  }
  if (output === "ok") return [];
  return [{ invariant: "sqlite-integrity", signature: signatureOf(output.split("\n")[0] ?? output), detail: `${name}: ${output.slice(0, 600)}` }];
}
