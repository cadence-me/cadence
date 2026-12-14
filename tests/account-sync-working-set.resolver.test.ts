import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ACCOUNT_SYNC_CONTRACT, ACCOUNT_SYNC_SPINE_KINDS, accountSyncDeltaIdempotencyKey, accountSyncFingerprint, accountSyncMergeSpineCheck,
  accountSyncPartialFingerprint, accountSyncRowHash, accountSyncRowHashes, accountSyncSame, resolveAccountSync,
  type AccountSyncEntity, type AccountSyncKey,
} from "@cadence/core/resolvers/account-sync.resolver";
import {
  ACCOUNT_SYNC_LOOKUP_FIELDS, ACCOUNT_SYNC_UNIQUE_KEYS, accountSyncWorkingSet,
} from "@cadence/core/resolvers/account-sync-working-set.resolver";
import type { Json } from "@cadence/core/types/json";
import { ACCOUNT_SYNC_KIND_NAMES, accountSyncParents } from "../packages/core/src/sync-contract/account-sync.contract";
import { createPrng } from "./helpers/sync-chaos/prng";
import { baseAccount, closeWorkingSet, keyOf, occurrenceRow, roundInputs, stamp, type Graph } from "./helpers/account-sync-delta";

const vectors = JSON.parse(readFileSync("tests/fixtures/account-sync-row-hash-vectors.json", "utf8")) as { vectors: { entity: AccountSyncEntity; hash: string }[] };
const deltaSmoke = readFileSync("tests/sql/account-sync-delta-smoke.sql", "utf8");
const between = (source: string, name: string) => {
  const match = source.match(new RegExp(`-- ${name}:begin\\n([\\s\\S]*?)-- ${name}:end`));
  if (!match) throw new Error(`The SQL smoke has no ${name} block.`);
  return match[1]!;
};

/** Close W for a round where `edit` changes the local copy and `hostedEdit` changes hosted. */
function round(edit: (graph: Graph) => void = () => {}, hostedEdit: (graph: Graph) => void = () => {}) {
  const baseline = baseAccount(createPrng("working-set-unit"));
  const local = new Map(baseline), hosted = new Map(baseline);
  edit(local); hostedEdit(hosted);
  const inputs = roundInputs(baseline, local, hosted);
  const closed = closeWorkingSet({ baseline, local, ...inputs });
  if (closed.status !== "closed") throw new Error(`The working set fell back to a full round: ${closed.reason}`);
  return { keys: new Set(closed.keys.map(([kind, id]) => keyOf(kind, id))), closed, baseline, local, hosted };
}
const value = (graph: Graph, key: string) => graph.get(key)!.value as Record<string, Json>;
const set = (graph: Graph, key: string, change: Record<string, Json>) => graph.set(key, { ...graph.get(key)!, value: { ...value(graph, key), ...change } });

describe("row hash, same and fingerprints (§5.6, §8.1)", () => {
  it("reproduces the shared vectors, which the database reproduces too", () => {
    expect(vectors.vectors.length).toBeGreaterThanOrEqual(6);
    for (const { entity, hash } of vectors.vectors) {
      expect(accountSyncRowHash(entity)).toBe(hash);
      // The vectors are in normalized form, so the database's term (no normalization) is the same.
      const { updated_at: _ignored, ...rest } = entity.value as Record<string, Json>;
      const canonical = (item: Json): string => Array.isArray(item) ? `[${item.map(canonical).join(",")}]`
        : item && typeof item === "object" ? `{${Object.keys(item).sort().map((key) => `${JSON.stringify(key)}:${canonical((item as Record<string, Json>)[key]!)}`).join(",")}}` : JSON.stringify(item);
      expect(createHash("sha256").update(canonical({ id: entity.id, kind: entity.kind, value: rest })).digest("hex")).toBe(hash);
    }
    expect(accountSyncRowHashes({ entities: vectors.vectors.map(({ entity }) => entity) })).toEqual(vectors.vectors.map(({ hash }) => hash));
  });

  it("is checked by the SQL smoke against the same vectors", () => {
    expect(JSON.parse(between(deltaSmoke, "row-hash-vectors").replace(/^\s*'|'::jsonb[\s\S]*$/g, "").replaceAll("''", "'"))).toEqual(vectors.vectors);
  });

  it("ignores updated_at and instant spelling, as the resolver's same does", () => {
    const entity = vectors.vectors[0]!.entity;
    const later = { ...entity, value: { ...(entity.value as Record<string, Json>), updated_at: "2027-01-01T00:00:00Z", created_at: "2026-12-01T08:00:00Z" } };
    expect(accountSyncRowHash(later)).toBe(accountSyncRowHash(entity));
    expect(accountSyncSame(later, entity)).toBe(true);
    expect(accountSyncSame(entity, null)).toBe(false);
    expect(accountSyncSame(null, null)).toBe(true);
    expect(accountSyncSame({ ...entity, value: { ...(entity.value as Record<string, Json>), name: "Other" } }, entity)).toBe(false);
  });

  it("fingerprints a partial snapshot exactly as a full one", () => {
    const entities = vectors.vectors.map(({ entity }) => entity);
    expect(accountSyncPartialFingerprint(entities)).toBe(accountSyncFingerprint({ entities }));
    expect(accountSyncPartialFingerprint([...entities].reverse())).toBe(accountSyncPartialFingerprint(entities));
  });
});

describe("the delta idempotency key (§3.2)", () => {
  const base = { accountLinkId: "link", epoch: "11111111-1111-4111-8111-111111111111", baseCursor: 118, baselineToken: "token",
    workingKeys: [["behavior", "b"], ["occurrence", "o"]] as AccountSyncKey[], baselineFingerprint: "b", localFingerprint: "l", hostedFingerprint: "h", mergedFingerprint: "m" };

  it("is the documented sha256, namespaced by contract and mode", () => {
    const keys = createHash("sha256").update(JSON.stringify(base.workingKeys)).digest("hex");
    expect(accountSyncDeltaIdempotencyKey(base)).toBe(createHash("sha256").update(`contract:${ACCOUNT_SYNC_CONTRACT}:delta:link:${base.epoch}:118:token:${keys}:b:l:h:m`).digest("hex"));
  });

  it("differs for two rounds that differ only in a rowless working key", () => {
    expect(accountSyncDeltaIdempotencyKey({ ...base, workingKeys: [...base.workingKeys, ["time_session", "none"]] })).not.toBe(accountSyncDeltaIdempotencyKey(base));
    expect(accountSyncDeltaIdempotencyKey({ ...base, baselineToken: "next" })).not.toBe(accountSyncDeltaIdempotencyKey(base));
  });

  it("refuses unsorted or duplicate working keys", () => {
    expect(() => accountSyncDeltaIdempotencyKey({ ...base, workingKeys: [["occurrence", "o"], ["behavior", "b"]] })).toThrow("sorted and unique");
    expect(() => accountSyncDeltaIdempotencyKey({ ...base, workingKeys: [["behavior", "b"], ["behavior", "b"]] })).toThrow("sorted and unique");
    // Code-point order: an uppercase id sorts before a lowercase one.
    expect(() => accountSyncDeltaIdempotencyKey({ ...base, workingKeys: [["behavior", "B"], ["behavior", "a"]] })).not.toThrow();
  });
});

describe("accountSyncWorkingSet (§4.2, §4.5)", () => {
  it("closes on nothing when nothing changed", () => {
    expect(accountSyncWorkingSet({ seeds: [], hostedChanges: [], answers: [], baselineRowCount: 10 })).toEqual({ status: "closed", keys: [], copies: [] });
  });

  it("runs full for an unknown kind or a working set above half the baseline", () => {
    expect(accountSyncWorkingSet({ seeds: [["habit" as never, "x"]], hostedChanges: [], answers: [], baselineRowCount: 10 })).toEqual({ status: "full", reason: "unknown_kind" });
    expect(accountSyncWorkingSet({ seeds: [], hostedChanges: [{ kind: "streak" as never, id: "x", value: null }], answers: [], baselineRowCount: 10 })).toEqual({ status: "full", reason: "unknown_kind" });
    const baseline = baseAccount(createPrng("large")), local = new Map(baseline);
    local.set("day_note:new", { kind: "day_note", id: "new", value: { id: "new", local_date: "2026-12-20", note: "x", revision: 1, created_at: stamp(1), updated_at: stamp(1) } });
    expect(closeWorkingSet({ baseline, local, hostedChanges: [], seeds: [["day_note", "new"]], baselineRowCount: 20 })).toEqual({ status: "full", reason: "working_set_large" });
  });

  it("asks only declared lookups, and returns sorted keys with one copy each", () => {
    const { closed } = round((graph) => set(graph, "occurrence:o-b1-3-0", { note: "x" }));
    const keys = closed.keys.map(([kind, id]) => keyOf(kind, id));
    expect(keys).toEqual([...keys].sort());
    expect(closed.copies.map(({ kind, id }) => keyOf(kind, id))).toEqual(keys);
    expect(closed.calls).toBeGreaterThan(1);
  });

  it("R0: holds every spine row", () => {
    const { keys, baseline } = round((graph) => set(graph, "occurrence:o-b1-3-0", { note: "x" }));
    for (const [key, entity] of baseline) if (ACCOUNT_SYNC_SPINE_KINDS.includes(entity.kind)) expect(keys.has(key), key).toBe(true);
  });

  it("R1 and R2: a new status event brings its Occurrence and the Occurrence's rows and twins", () => {
    const { keys } = round((graph) => {
      graph.set("status_event:se-new", { kind: "status_event", id: "se-new", value: { id: "se-new", occurrence_id: "o-b2-4-0", behavior_id: "b2", revises_event_id: null, status: "completed" } });
    }, (graph) => {
      // Hosted regenerated the same time under a new id.
      graph.set("occurrence:twin", occurrenceRow("twin", "b2", "slot-b2-0", "2026-12-05", "09:00:00"));
    });
    expect(keys.has("occurrence:o-b2-4-0")).toBe(true);
    expect(keys.has("reminder_delivery:r-o-b2-4-0")).toBe(true);
    expect(keys.has("completion_place_label:o-b2-4-0")).toBe(true);
    expect(keys.has("occurrence:twin")).toBe(true);
    // An Occurrence nothing touched stays out.
    expect(keys.has("occurrence:o-b2-5-0")).toBe(false);
  });

  it("R2: an Occurrence's schedule-identity twin found through the store brings its own cluster", () => {
    const { keys } = round((graph) => {
      // The Mac holds a twin of o-b3-3-0 (same Behavior, day and time) the baseline never had.
      graph.set("occurrence:mac-twin", occurrenceRow("mac-twin", "b3", "slot-b3-0", "2026-12-04", "09:00"));
    });
    expect(keys.has("occurrence:o-b3-3-0")).toBe(true);
    expect(keys.has("reminder_delivery:r-o-b3-3-0")).toBe(true);
  });

  it("R3: a removed schedule brings its times, their Occurrences and their rows", () => {
    const { keys } = round(() => {}, (graph) => {
      graph.delete("schedule:s-b3");
      graph.delete("schedule_slot:slot-b3-0");
    });
    for (let day = 0; day < 6; day++) expect(keys.has(`occurrence:o-b3-${day}-0`)).toBe(true);
    expect(keys.has("reminder_delivery:r-o-b3-5-0")).toBe(true);
    expect(keys.has("occurrence:o-b2-0-0")).toBe(false);
  });

  it("R3: a new configuration event brings the Occurrences that point at it", () => {
    const { keys } = round((graph) => {
      graph.set("configuration_event:cfg-new", { kind: "configuration_event", id: "cfg-new", value: { id: "cfg-new", behavior_id: "b2" } });
      set(graph, "occurrence:o-b2-5-0", { behavior_configuration_event_id: "cfg-new" });
    });
    expect(keys.has("occurrence:o-b2-5-0")).toBe(true);
  });

  it("R3b: a time moved onto another time's start brings that time's Occurrences", () => {
    const { keys } = round((graph) => set(graph, "schedule_slot:slot-b1-1", { start_time: "08:00:00" }));
    for (let day = 0; day < 6; day++) expect(keys.has(`occurrence:o-b1-${day}-0`)).toBe(true);
  });

  it("R3b: a time moved to a start no other time has keeps its own history out (D2-1)", () => {
    // oneSlotPerStartTime can drop a slot only where two share a start; a lone moved slot
    // drops nothing, so its unchanged Occurrences stay out of W.
    const { keys } = round((graph) => set(graph, "schedule_slot:slot-b1-1", { start_time: "21:37:00" }));
    expect(keys.has("schedule_slot:slot-b1-1")).toBe(true);
    for (let day = 0; day < 6; day++) expect(keys.has(`occurrence:o-b1-${day}-1`)).toBe(false);
  });

  it("R4: a day note brings the other copies' notes of its date", () => {
    const { keys } = round(() => {}, (graph) => {
      graph.set("day_note:hosted", { kind: "day_note", id: "hosted", value: { id: "hosted", local_date: "2026-12-02", note: "Hosted", revision: 1, created_at: stamp(5), updated_at: stamp(5) } });
    });
    expect(keys.has("day_note:dn-1")).toBe(true);
  });

  it("R5: rows sharing a unique key with a row of W come in", () => {
    const run: AccountSyncEntity = { kind: "import_run", id: "run", value: { id: "run" } };
    const baseline = baseAccount(createPrng("working-set-unit"));
    baseline.set("import_run:run", run);
    baseline.set("imported_note:old", { kind: "imported_note", id: "old", value: { id: "old", import_run_id: "run", external_id: "e1" } });
    baseline.set("imported_note:other", { kind: "imported_note", id: "other", value: { id: "other", import_run_id: "run", external_id: "e2" } });
    baseline.set("occurrence_move:m0", { kind: "occurrence_move", id: "m0", value: { id: "m0", behavior_id: "b1", occurrence_id: "o-b1-0-0", revises_move_id: null, chain_position: 0 } });
    baseline.set("occurrence_move:m1", { kind: "occurrence_move", id: "m1", value: { id: "m1", behavior_id: "b1", occurrence_id: "o-b1-0-0", revises_move_id: "m0", chain_position: 1 } });
    baseline.set("mapping:old", { kind: "mapping", id: "old", value: { id: "old", import_run_id: "run", record_type: "occurrence", external_id: "x1", local_id: null } });
    baseline.set("mapping:type", { kind: "mapping", id: "type", value: { id: "type", import_run_id: "run", record_type: "behavior", external_id: "x1", local_id: null } });
    const local = new Map(baseline);
    local.set("imported_note:mac", { kind: "imported_note", id: "mac", value: { id: "mac", import_run_id: "run", external_id: "e1" } });
    local.set("mapping:mac", { kind: "mapping", id: "mac", value: { id: "mac", import_run_id: "run", record_type: "occurrence", external_id: "x1", local_id: null } });
    const hosted = new Map(baseline);
    hosted.set("occurrence_move:m2", { kind: "occurrence_move", id: "m2", value: { id: "m2", behavior_id: "b1", occurrence_id: "o-b1-5-1", revises_move_id: "m0", chain_position: 0 } });
    const closed = closeWorkingSet({ baseline, local, ...roundInputs(baseline, local, hosted) });
    if (closed.status !== "closed") throw new Error(closed.reason);
    const found = new Set(closed.keys.map(([kind, id]) => keyOf(kind, id)));
    expect(found.has("imported_note:old")).toBe(true);
    expect(found.has("imported_note:other")).toBe(false);
    expect(found.has("occurrence_move:m1")).toBe(true);
    expect(found.has("mapping:old")).toBe(true);
    expect(found.has("mapping:type")).toBe(false);
  });

  it("R6: a change to the place label settings brings every place-label row", () => {
    const label = (id: string): AccountSyncEntity => ({ kind: "completion_place_label", id, value: { id, behavior_id: "b1", local_date: "2026-12-01", label: "home", rule_version: "place-label-rules@1", recorded_at: stamp(3) } });
    const baseline = baseAccount(createPrng("r6"));
    for (const entity of baseline.values()) if (entity.kind === "occurrence" && (entity.value as Record<string, Json>).status === "completed") baseline.set(`completion_place_label:${entity.id}`, label(entity.id));
    const local = new Map(baseline), hosted = new Map(baseline);
    set(local, "place_label_settings:place_labels", { enabled: false, enabled_at: null, updated_at: stamp(9) });
    const closed = closeWorkingSet({ baseline, local, ...roundInputs(baseline, local, hosted) });
    if (closed.status !== "closed") throw new Error(closed.reason);
    const found = new Set(closed.keys.map(([kind, id]) => keyOf(kind, id)));
    for (const key of baseline.keys()) if (key.startsWith("completion_place_label:")) expect(found.has(key)).toBe(true);
  });

  it("recomputes from scratch: a later answer for a key wins", () => {
    const seeds: AccountSyncKey[] = [["day_note", "d"]];
    const kinds = { op: "kinds" as const, kinds: ACCOUNT_SYNC_SPINE_KINDS };
    const profile = { kind: "profile" as const, id: "profile", baseline: { timezone: "UTC" }, local: { timezone: "UTC" } };
    const first = accountSyncWorkingSet({ seeds, hostedChanges: [], answers: [{ lookup: kinds, rows: [profile] }, { lookup: { op: "keys", keys: seeds }, rows: [{ kind: "day_note", id: "d", baseline: null, local: { local_date: "2026-12-01" } }] }], baselineRowCount: 100 });
    expect(first.status).toBe("lookup");
    const answers = [{ lookup: kinds, rows: [profile] }, { lookup: { op: "keys" as const, keys: seeds }, rows: [{ kind: "day_note" as const, id: "d", baseline: null, local: { local_date: "2026-12-01" } }] },
      { lookup: { op: "match" as const, kind: "day_note" as const, fields: ["local_date"], values: [["2026-12-01"]] }, rows: [] },
      // The row read at r: the note moved to another date since the lookups ran.
      { lookup: { op: "keys" as const, keys: seeds }, rows: [{ kind: "day_note" as const, id: "d", baseline: null, local: { local_date: "2026-12-02" } }] }];
    expect(accountSyncWorkingSet({ seeds, hostedChanges: [], answers, baselineRowCount: 100 })).toEqual({ status: "lookup", lookups: [{ op: "match", kind: "day_note", fields: ["local_date"], values: [["2026-12-02"]] }] });
  });
});

describe("declared lookups and unique keys (§4.5, R5)", () => {
  it("declares each (kind, fields) once and covers every parent edge", () => {
    const names = ACCOUNT_SYNC_LOOKUP_FIELDS.map(({ kind, fields }) => `${kind}|${fields.join(",")}`);
    expect(new Set(names).size).toBe(names.length);
    for (const kind of ACCOUNT_SYNC_KIND_NAMES) for (const [field] of accountSyncParents(kind)) {
      if (field !== "id") expect(names, `${kind}.${field}`).toContain(`${kind}|${field}`);
    }
  });

  it("declares every unique index the SQL smoke lists from pg_indexes", () => {
    const listed = between(deltaSmoke, "unique-indexes").match(/'([a-z0-9_]+)'/g)!.map((item) => item.slice(1, -1));
    expect([...listed].sort()).toEqual(ACCOUNT_SYNC_UNIQUE_KEYS.map(({ index }) => index).sort());
  });
});

describe("the merge-induced spine check (§4.2)", () => {
  it("reports a time the merge dropped and seeds the rows outside W that reference it", () => {
    const baseline = baseAccount(createPrng("spine"));
    // Each side moves a different time of b2's schedule to 12:00: one time per start time, so
    // the merge drops one slot that neither side deleted (the two-slots-moved-to-one-time case).
    const slot = (id: string, start: string): AccountSyncEntity => ({ kind: "schedule_slot", id, value: { id, behavior_id: "b2", behavior_schedule_id: "s-b2", kind: "exact", start_time: start, end_time: null, preset: null, sort_order: 1, created_at: stamp(1), updated_at: stamp(1) } });
    baseline.set("schedule_slot:z-local", slot("z-local", "10:00:00"));
    baseline.set("schedule_slot:a-hosted", slot("a-hosted", "14:00:00"));
    const local = new Map(baseline), hosted = new Map(baseline);
    local.set("schedule_slot:z-local", slot("z-local", "12:00:00"));
    hosted.set("schedule_slot:a-hosted", slot("a-hosted", "12:00:00"));
    const restricted = (graph: Graph) => ({ entities: [...graph.values()] });
    const plan = resolveAccountSync({ accountLinkId: "link", baseline: restricted(baseline), local: restricted(local), hosted: restricted(hosted) });
    const workingKeys: AccountSyncKey[] = [...new Set([...baseline.keys(), ...local.keys(), ...hosted.keys()])].sort().map((key) => key.split(":") as unknown as AccountSyncKey);
    const first = accountSyncMergeSpineCheck({ plan, local: restricted(local), hosted: restricted(hosted), workingKeys, references: [] });
    expect(first.changedSpine.length).toBe(1);
    const [dropped] = first.changedSpine;
    const second = accountSyncMergeSpineCheck({ plan, local: restricted(local), hosted: restricted(hosted), workingKeys, references: [["occurrence", "outside"], dropped!] });
    expect(second.extraSeeds).toEqual([["occurrence", "outside"]]);
  });

  it("reports nothing for a plan with conflicts", () => {
    const conflicted = { localWrites: [], hostedWrites: [], conflicts: [{ kind: "behavior" as const, id: "b", reason: "concurrent_update" as const, baseline: null, local: null, hosted: null }], mergedEntities: [], fingerprints: { baseline: "", local: "", hosted: "", merged: null }, idempotencyKey: null };
    expect(accountSyncMergeSpineCheck({ plan: conflicted, local: { entities: [] }, hosted: { entities: [] }, workingKeys: [["behavior", "b"]], references: [["occurrence", "o"]] })).toEqual({ changedSpine: [], extraSeeds: [] });
  });
});

