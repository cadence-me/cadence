import {
  accountSyncMergeSpineCheck, accountSyncSortedKeys, resolveAccountSync,
  type AccountSyncEntity, type AccountSyncEntityKind, type AccountSyncKey, type AccountSyncPlan, type AccountSyncSnapshot,
} from "@cadence/core/resolvers/account-sync.resolver";
import {
  ACCOUNT_SYNC_LOOKUP_FIELDS, accountSyncWorkingSet,
  type AccountSyncCopies, type AccountSyncHostedChange, type AccountSyncLookup, type AccountSyncLookupAnswer, type AccountSyncStoredCopies, type AccountSyncWorkingSetResult,
} from "@cadence/core/resolvers/account-sync-working-set.resolver";
import { accountSyncParents } from "../../packages/core/src/sync-contract/account-sync.contract";
import type { Json } from "@cadence/core/types/json";
import type { Prng } from "./sync-chaos/prng";

/**
 * Ticket 410: a store that answers the working set's lookups over a baseline and a local
 * copy, as the Mac store does (§4.5 store semantics), and the round driver the runtime
 * runs: close W through lookups, plan on the copies of W, run the merge-induced spine check
 * once. Pure: no database.
 */

export type Graph = Map<string, AccountSyncEntity>;
export const keyOf = (kind: string, id: string) => `${kind}:${id}`;
export const graphOf = (entities: readonly AccountSyncEntity[]): Graph => new Map(entities.map((entity) => [keyOf(entity.kind, entity.id), entity]));
const canonical = (value: unknown): string => JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
  ? Object.fromEntries(Object.entries(item as Record<string, unknown>).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item);
export const differs = (left: AccountSyncEntity | undefined, right: AccountSyncEntity | undefined) => canonical(left?.value ?? null) !== canonical(right?.value ?? null);

export function answerLookup(lookup: AccountSyncLookup, baseline: Graph, local: Graph): AccountSyncLookupAnswer {
  const rows = new Map<string, AccountSyncStoredCopies>();
  const take = (key: string) => {
    const base = baseline.get(key), mine = local.get(key), sample = base ?? mine;
    if (sample) rows.set(key, { kind: sample.kind, id: sample.id, baseline: base?.value ?? null, local: mine?.value ?? null });
  };
  if (lookup.op === "keys") for (const [kind, id] of lookup.keys) take(keyOf(kind, id));
  if (lookup.op === "kinds") for (const graph of [baseline, local]) for (const [key, entity] of graph) if (lookup.kinds.includes(entity.kind)) take(key);
  if (lookup.op === "match") {
    if (!ACCOUNT_SYNC_LOOKUP_FIELDS.some((row) => row.kind === lookup.kind && row.fields.join(",") === lookup.fields.join(","))) throw new Error(`Undeclared lookup ${lookup.kind} ${lookup.fields.join(",")}`);
    const wanted = new Set(lookup.values.map((tuple) => JSON.stringify(tuple)));
    for (const graph of [baseline, local]) for (const [key, entity] of graph) {
      if (entity.kind !== lookup.kind || !entity.value || typeof entity.value !== "object" || Array.isArray(entity.value)) continue;
      const value = entity.value as Record<string, Json>;
      const tuple = lookup.fields.map((field) => value[field]);
      if (tuple.every((item) => typeof item === "string") && wanted.has(JSON.stringify(tuple))) take(key);
    }
  }
  return { lookup, rows: [...rows.values()] };
}

export type ClosedWorkingSet = Extract<AccountSyncWorkingSetResult, { status: "closed" }> & { calls: number };

export function closeWorkingSet(input: Readonly<{ baseline: Graph; local: Graph; hostedChanges: readonly AccountSyncHostedChange[]; seeds: readonly AccountSyncKey[]; baselineRowCount?: number }>): ClosedWorkingSet | Extract<AccountSyncWorkingSetResult, { status: "full" }> {
  const answers: AccountSyncLookupAnswer[] = [];
  for (let calls = 1; calls <= 50; calls++) {
    const result = accountSyncWorkingSet({ seeds: input.seeds, hostedChanges: input.hostedChanges, answers, baselineRowCount: input.baselineRowCount ?? Number.MAX_SAFE_INTEGER });
    if (result.status !== "lookup") return result.status === "closed" ? { ...result, calls } : result;
    for (const lookup of result.lookups) answers.push(answerLookup(lookup, input.baseline, input.local));
  }
  throw new Error("The working set did not close in 50 calls.");
}

export function restrict(copies: readonly AccountSyncCopies[], copy: "baseline" | "local" | "hosted"): AccountSyncSnapshot {
  return { entities: copies.filter((row) => row[copy] !== null).map((row) => ({ kind: row.kind, id: row.id, value: row[copy] as Json })) };
}

/** The seeds of a round: keys whose local row differs from the baseline (the log), and Δ_H (any hosted write). */
export function roundInputs(baseline: Graph, local: Graph, hosted: Graph) {
  const keys = new Set([...baseline.keys(), ...local.keys(), ...hosted.keys()]);
  const seeds: AccountSyncKey[] = [], hostedChanges: AccountSyncHostedChange[] = [];
  for (const key of keys) {
    const sample = (baseline.get(key) ?? local.get(key) ?? hosted.get(key))!;
    if (differs(baseline.get(key), local.get(key))) seeds.push([sample.kind, sample.id]);
    if (differs(baseline.get(key), hosted.get(key))) {
      seeds.push([sample.kind, sample.id]);
      hostedChanges.push({ kind: sample.kind, id: sample.id, value: hosted.get(key)?.value ?? null });
    }
  }
  return { seeds: accountSyncSortedKeys(seeds), hostedChanges };
}

export type DeltaRound =
  | { status: "full"; reason: string }
  | { status: "idle" }
  /** `first`: the plan on the first closed W, before any spine expansion (§4.3: it already agrees with the full plan inside W). */
  | { status: "planned"; plan: AccountSyncPlan; workingKeys: readonly AccountSyncKey[]; expansions: number; first: Readonly<{ plan: AccountSyncPlan; workingKeys: readonly AccountSyncKey[] }> }
  | { status: "error"; error: Error; workingKeys: readonly AccountSyncKey[] };

/** Every row in any copy that names one of `targets` through a parent edge (the runtime's reference lookups). */
function referencesTo(targets: readonly AccountSyncKey[], graphs: readonly Graph[]): AccountSyncKey[] {
  const wanted = new Set(targets.map(([kind, id]) => keyOf(kind, id)));
  const found: AccountSyncKey[] = [];
  for (const graph of graphs) for (const entity of graph.values()) {
    for (const [field, parent] of accountSyncParents(entity.kind)) {
      const value = entity.value as Record<string, Json> | null;
      const id = field === "id" ? entity.id : typeof value?.[field] === "string" ? value[field] as string : null;
      if (id && wanted.has(keyOf(parent, id))) found.push([entity.kind, entity.id]);
    }
  }
  return accountSyncSortedKeys(found);
}

/** A delta round as the runtime plays it (§4.2, §4.5): close W, plan on W, one spine expansion at most. */
export function deltaRound(baseline: Graph, local: Graph, hosted: Graph, options: { baselineRowCount?: number } = {}): DeltaRound {
  const { seeds, hostedChanges } = roundInputs(baseline, local, hosted);
  let extra: AccountSyncKey[] = [];
  let first: Readonly<{ plan: AccountSyncPlan; workingKeys: readonly AccountSyncKey[] }> | undefined;
  for (let expansion = 0; ; expansion++) {
    const closed = closeWorkingSet({ baseline, local, hostedChanges, seeds: accountSyncSortedKeys([...seeds, ...extra]), baselineRowCount: options.baselineRowCount });
    if (closed.status === "full") return { status: "full", reason: closed.reason };
    // No seeds: the round plans nothing and stores the read's head (§4.2).
    if (!closed.keys.length) return { status: "idle" };
    let plan: AccountSyncPlan;
    const restricted = { baseline: restrict(closed.copies, "baseline"), local: restrict(closed.copies, "local"), hosted: restrict(closed.copies, "hosted") };
    try { plan = resolveAccountSync({ accountLinkId: "link", ...restricted }); }
    catch (error) { return { status: "error", error: error as Error, workingKeys: closed.keys }; }
    first ??= { plan, workingKeys: closed.keys };
    const check = accountSyncMergeSpineCheck({ plan, local: restricted.local, hosted: restricted.hosted, workingKeys: closed.keys, references: [] });
    if (!check.changedSpine.length) return { status: "planned", plan, workingKeys: closed.keys, expansions: expansion, first };
    const hostedGraph = new Map([...baseline]);
    for (const change of hostedChanges) { if (change.value === null) hostedGraph.delete(keyOf(change.kind, change.id)); else hostedGraph.set(keyOf(change.kind, change.id), { kind: change.kind, id: change.id, value: change.value }); }
    const second = accountSyncMergeSpineCheck({ plan, local: restricted.local, hosted: restricted.hosted, workingKeys: closed.keys, references: referencesTo(check.changedSpine, [baseline, local, hostedGraph]) });
    if (!second.extraSeeds.length) return { status: "planned", plan, workingKeys: closed.keys, expansions: expansion, first };
    if (expansion >= 1) return { status: "full", reason: "merge_induced_spine_change" };
    extra = [...extra, ...second.extraSeeds];
  }
}

// ------------------------------------------------------------------------------- history generator

const T0 = Date.parse("2026-12-01T00:00:00.000Z");
export const stamp = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
const day = (offset: number) => new Date(T0 + offset * 86_400_000).toISOString().slice(0, 10);

export function behaviorRow(id: string, title: string, extra: Record<string, Json> = {}): AccountSyncEntity {
  return { kind: "behavior", id, value: {
    id, title, description: null, category_id: "cat-1", active: true, archived_at: null, auto_archived_at: null, archive_notes: [],
    timezone: "UTC", recurrence_rule: "FREQ=DAILY", scheduled_time: "08:00:00", reminder_offset_minutes: 0, browser_reminder_enabled: false,
    email_reminder_enabled: false, default_duration_minutes: null, end_on: null, end_time: null, pause_from_on: null, pause_from_time: null,
    pause_back_on: null, is_opportunity: false, parent_behavior_id: null, sub_behavior_sort_order: 0, inherit_parent_schedule: false,
    routine_schedule: null, alongside: null, location_text: null, where_kind: null, current_configuration_event_id: `cfg-${id}`,
    created_at: stamp(0), updated_at: stamp(0), ...extra,
  } };
}

export function occurrenceRow(id: string, behaviorId: string, slotId: string | null, date: string, start: string, extra: Record<string, Json> = {}): AccountSyncEntity {
  return { kind: "occurrence", id, value: {
    id, behavior_id: behaviorId, behavior_schedule_slot_id: slotId, behavior_configuration_event_id: `cfg-${behaviorId}`,
    local_date: date, scheduled_for: `${date}T${start}.000000Z`, schedule_kind: "exact", schedule_preset: null,
    schedule_start_time: start, schedule_end_time: null, status: "unresolved", completed_at: null, status_marked_at: null,
    note: null, origin: "scheduled", added_by: null, created_at: stamp(0), updated_at: stamp(0), ...extra,
  } };
}

/** A small but complete account: three Behaviors (or `behaviors`), their schedules, times, a week of Occurrences and their rows. */
export function baseAccount(rng: Prng, behaviors: readonly string[] = ["b1", "b2", "b3"]): Graph {
  const rows: AccountSyncEntity[] = [
    { kind: "profile", id: "profile", value: { timezone: "UTC", travel_enabled: false, base_location_text: null, travel_mode: null, navigation_preference: null, routing_consent_at: null, onboarding_completed_at: null, updated_at: stamp(0) } },
    { kind: "category", id: "cat-1", value: { id: "cat-1", name: "Health", description: null, sort_order: 0, created_at: stamp(0), updated_at: stamp(0) } },
    { kind: "category", id: "cat-2", value: { id: "cat-2", name: "Work", description: null, sort_order: 1, created_at: stamp(0), updated_at: stamp(0) } },
    { kind: "place_label_settings", id: "place_labels", value: { id: "place_labels", enabled: true, retention: "1_year", enabled_at: stamp(0), marker_prompt_dismissed_at: null, updated_at: stamp(0) } },
  ];
  for (const b of behaviors) {
    rows.push(behaviorRow(b, `Behavior ${b}`));
    rows.push({ kind: "configuration_event", id: `cfg-${b}`, value: { id: `cfg-${b}`, behavior_id: b, event_kind: "baseline", changed_fields: [], previous_configuration: null, next_configuration: {}, recorded_at: stamp(0), effective_at: stamp(0), effective_local_date: day(0), timezone: "UTC", source: "user", reason_code: null, created_at: stamp(0) } });
    rows.push({ kind: "schedule", id: `s-${b}`, value: { id: `s-${b}`, behavior_id: b, recurrence_rule: "FREQ=DAILY", sort_order: 0, created_at: stamp(0), updated_at: stamp(0) } });
    const times = b === "b1" ? ["08:00:00", "18:00:00"] : ["09:00:00"];
    times.forEach((start, index) => rows.push({ kind: "schedule_slot", id: `slot-${b}-${index}`, value: { id: `slot-${b}-${index}`, behavior_id: b, behavior_schedule_id: `s-${b}`, kind: "exact", start_time: start, end_time: null, preset: null, sort_order: index, created_at: stamp(0), updated_at: stamp(0) } }));
    for (let offset = 0; offset < 6; offset++) times.forEach((start, index) => {
      const id = `o-${b}-${offset}-${index}`;
      const completed = offset < 2 && rng.chance(0.5);
      rows.push(occurrenceRow(id, b, `slot-${b}-${index}`, day(offset), start, completed ? { status: "completed", completed_at: stamp(offset * 1440 + 10), status_marked_at: stamp(offset * 1440 + 10) } : {}));
      if (completed) rows.push({ kind: "status_event", id: `se-${id}`, value: { id: `se-${id}`, occurrence_id: id, behavior_id: b, revises_event_id: null, previous_status: "unresolved", status: "completed", status_semantics: "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high", reason_code: null, local_date: day(offset), timezone: "UTC", recorded_at: stamp(offset * 1440 + 10), effective_at: stamp(offset * 1440 + 10), created_at: stamp(offset * 1440 + 10) } });
      if (offset >= 3) rows.push({ kind: "reminder_delivery", id: `r-${id}`, value: { id: `r-${id}`, occurrence_id: id, channel: "browser_push", status: "pending", scheduled_send_at: `${day(offset)}T${start}.000000Z`, sent_at: null, error: null, processing_started_at: null, import_run_id: null, imported_intervention_id: null, created_at: stamp(0), updated_at: stamp(0) } });
    });
  }
  rows.push({ kind: "day_note", id: "dn-1", value: { id: "dn-1", local_date: day(1), note: "First note", revision: 1, created_at: stamp(1440), updated_at: stamp(1440) } });
  return graphOf(rows);
}

type Op = (graph: Graph, rng: Prng, side: string, step: number) => void;
const pickKind = (graph: Graph, kind: AccountSyncEntityKind, filter: (entity: AccountSyncEntity) => boolean = () => true) =>
  [...graph.values()].filter((entity) => entity.kind === kind && filter(entity));
const valueOf = (entity: AccountSyncEntity) => entity.value as Record<string, Json>;
const put = (graph: Graph, entity: AccountSyncEntity) => graph.set(keyOf(entity.kind, entity.id), entity);
const patch = (graph: Graph, entity: AccountSyncEntity, change: Record<string, Json>) => put(graph, { ...entity, value: { ...valueOf(entity), ...change } });
function deleteOccurrence(graph: Graph, id: string) {
  graph.delete(keyOf("occurrence", id));
  graph.delete(keyOf("completion_place_label", id));
  for (const [key, entity] of [...graph]) if (["status_event", "time_session", "reminder_delivery"].includes(entity.kind) && valueOf(entity).occurrence_id === id) graph.delete(key);
}
const behaviorOf = (graph: Graph, rng: Prng) => graph.get(keyOf("behavior", rng.pick(["b1", "b2", "b3"])));
function deleteSlot(graph: Graph, id: string) {
  graph.delete(keyOf("schedule_slot", id));
  for (const entity of pickKind(graph, "occurrence", (row) => valueOf(row).behavior_schedule_slot_id === id)) patch(graph, entity, { behavior_schedule_slot_id: null, behavior_configuration_event_id: null });
}

/** Product edits a device or the web makes. Each keeps the graph valid on its own side. */
export const OPS: readonly (readonly [string, Op])[] = [
  ["mark", (graph, rng, side, step) => {
    const candidates = pickKind(graph, "occurrence", (row) => valueOf(row).status === "unresolved");
    if (!candidates.length) return;
    const target = rng.pick(candidates), at = stamp(10_000 + step);
    const status = rng.pick(["completed", "not_completed"]);
    patch(graph, target, { status, completed_at: status === "completed" ? at : null, status_marked_at: at, updated_at: at });
    const v = valueOf(target);
    put(graph, { kind: "status_event", id: `se-${side}-${step}`, value: { id: `se-${side}-${step}`, occurrence_id: target.id, behavior_id: v.behavior_id, revises_event_id: null, previous_status: "unresolved", status, status_semantics: "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high", reason_code: null, local_date: v.local_date, timezone: "UTC", recorded_at: at, effective_at: at, created_at: at } });
  }],
  ["note", (graph, rng, side, step) => {
    const candidates = pickKind(graph, "occurrence");
    if (candidates.length) patch(graph, rng.pick(candidates), { note: `Note ${side} ${step}`, updated_at: stamp(10_000 + step) });
  }],
  ["delete occurrence", (graph, rng) => {
    const candidates = pickKind(graph, "occurrence", (row) => valueOf(row).status === "unresolved" && valueOf(row).note === null
      && !pickKind(graph, "time_session", (session) => valueOf(session).occurrence_id === row.id).length);
    if (candidates.length) deleteOccurrence(graph, rng.pick(candidates).id);
  }],
  ["regenerate twin", (graph, rng, side, step) => {
    const candidates = pickKind(graph, "occurrence", (row) => valueOf(row).status === "unresolved" && valueOf(row).note === null);
    if (!candidates.length) return;
    const target = rng.pick(candidates), v = valueOf(target);
    deleteOccurrence(graph, target.id);
    put(graph, occurrenceRow(`o-${side}-${step}`, String(v.behavior_id), v.behavior_schedule_slot_id as string | null, String(v.local_date), String(v.schedule_start_time)));
  }],
  ["generate day", (graph, rng, side, step) => {
    const b = rng.pick(["b1", "b2", "b3"]);
    const slot = pickKind(graph, "schedule_slot", (row) => valueOf(row).behavior_id === b)[0];
    if (!slot) return;
    const date = day(6 + rng.int(3)), start = String(valueOf(slot).start_time);
    if (pickKind(graph, "occurrence", (row) => valueOf(row).behavior_id === b && valueOf(row).local_date === date && valueOf(row).schedule_start_time === start).length) return;
    put(graph, occurrenceRow(`o-${side}-${step}`, b, slot.id, date, start));
  }],
  ["start session", (graph, rng, side, step) => {
    const candidates = pickKind(graph, "occurrence");
    if (!candidates.length) return;
    const target = rng.pick(candidates), at = stamp(10_000 + step);
    put(graph, { kind: "time_session", id: `ts-${side}-${step}`, value: { id: `ts-${side}-${step}`, occurrence_id: target.id, behavior_id: valueOf(target).behavior_id, started_at: at, stopped_at: null, created_at: at, updated_at: at } });
  }],
  ["rename behavior", (graph, rng, side, step) => {
    const behavior = behaviorOf(graph, rng);
    if (behavior) patch(graph, behavior, { title: `Renamed ${side} ${step}`, updated_at: stamp(10_000 + step) });
  }],
  ["recategorize", (graph, rng, _side, step) => {
    const behavior = behaviorOf(graph, rng);
    if (behavior) patch(graph, behavior, { category_id: rng.pick(["cat-1", "cat-2"]), updated_at: stamp(10_000 + step) });
  }],
  ["delete slot", (graph, rng) => {
    const candidates = pickKind(graph, "schedule_slot");
    if (candidates.length > 1) deleteSlot(graph, rng.pick(candidates).id);
  }],
  ["move slot", (graph, rng, _side, step) => {
    const candidates = pickKind(graph, "schedule_slot");
    if (!candidates.length) return;
    const target = rng.pick(candidates), start = rng.pick(["07:00:00", "08:00:00", "12:00:00", "18:00:00"]);
    if (pickKind(graph, "schedule_slot", (row) => row.id !== target.id && valueOf(row).behavior_schedule_id === valueOf(target).behavior_schedule_id && valueOf(row).start_time === start).length) return;
    patch(graph, target, { start_time: start, updated_at: stamp(10_000 + step) });
  }],
  ["add slot", (graph, rng, side, step) => {
    const b = rng.pick(["b1", "b2", "b3"]), start = rng.pick(["07:00:00", "12:00:00", "20:00:00"]);
    if (!graph.has(keyOf("behavior", b))) return;
    if (pickKind(graph, "schedule_slot", (row) => valueOf(row).behavior_schedule_id === `s-${b}` && valueOf(row).start_time === start).length) return;
    const order = pickKind(graph, "schedule_slot", (row) => valueOf(row).behavior_schedule_id === `s-${b}`).length;
    put(graph, { kind: "schedule_slot", id: `slot-${side}-${step}`, value: { id: `slot-${side}-${step}`, behavior_id: b, behavior_schedule_id: `s-${b}`, kind: "exact", start_time: start, end_time: null, preset: null, sort_order: order, created_at: stamp(10_000 + step), updated_at: stamp(10_000 + step) } });
  }],
  ["day note", (graph, rng, side, step) => {
    const date = day(rng.int(3));
    const existing = pickKind(graph, "day_note", (row) => valueOf(row).local_date === date)[0];
    const at = stamp(10_000 + step);
    if (existing) patch(graph, existing, { note: `Day ${side} ${step}`, revision: Number(valueOf(existing).revision) + 1, updated_at: at });
    else put(graph, { kind: "day_note", id: `dn-${side}-${step}`, value: { id: `dn-${side}-${step}`, local_date: date, note: `Day ${side} ${step}`, revision: 1, created_at: at, updated_at: at } });
  }],
  ["place labels", (graph, _rng, _side, step) => {
    const settings = graph.get(keyOf("place_label_settings", "place_labels"))!;
    const enabled = !valueOf(settings).enabled, at = stamp(10_000 + step);
    patch(graph, settings, { enabled, enabled_at: enabled ? at : null, updated_at: at });
    if (!enabled) for (const [key, entity] of [...graph]) if (["place_marker", "completion_place_label", "where_suggestion_dismissal"].includes(entity.kind)) graph.delete(key);
  }],
  ["label completion", (graph, rng, _side, step) => {
    if (!valueOf(graph.get(keyOf("place_label_settings", "place_labels"))!).enabled) return;
    const candidates = pickKind(graph, "occurrence", (row) => valueOf(row).status === "completed" && !graph.has(keyOf("completion_place_label", row.id)));
    if (!candidates.length) return;
    const target = rng.pick(candidates);
    put(graph, { kind: "completion_place_label", id: target.id, value: { id: target.id, behavior_id: valueOf(target).behavior_id, local_date: valueOf(target).local_date, label: rng.pick(["home", "elsewhere"]), rule_version: "place-label-rules@1", recorded_at: stamp(10_000 + step) } });
  }],
  ["pending reminder", (graph, rng, side, step) => {
    const candidates = pickKind(graph, "occurrence");
    if (!candidates.length) return;
    const target = rng.pick(candidates), send = `${valueOf(target).local_date}T06:00:00.000000Z`;
    if (pickKind(graph, "reminder_delivery", (row) => valueOf(row).occurrence_id === target.id && valueOf(row).scheduled_send_at === send).length) return;
    put(graph, { kind: "reminder_delivery", id: `r-${side}-${step}`, value: { id: `r-${side}-${step}`, occurrence_id: target.id, channel: "browser_push", status: "pending", scheduled_send_at: send, sent_at: null, error: null, processing_started_at: null, import_run_id: null, imported_intervention_id: null, created_at: stamp(10_000 + step), updated_at: stamp(10_000 + step) } });
  }],
  ["send reminder", (graph, rng, _side, step) => {
    const candidates = pickKind(graph, "reminder_delivery", (row) => valueOf(row).status === "pending");
    if (candidates.length) patch(graph, rng.pick(candidates), { status: "sent", sent_at: stamp(10_000 + step), processing_started_at: stamp(10_000 + step), updated_at: stamp(10_000 + step) });
  }],
  ["delete schedule", (graph, rng) => {
    const b = rng.pick(["b2", "b3"]);
    if (!graph.has(keyOf("schedule", `s-${b}`))) return;
    graph.delete(keyOf("schedule", `s-${b}`));
    for (const slot of pickKind(graph, "schedule_slot", (row) => valueOf(row).behavior_schedule_id === `s-${b}`)) deleteSlot(graph, slot.id);
  }],
  ["reconfigure", (graph, rng, side, step) => {
    const b = rng.pick(["b1", "b2", "b3"]), id = `cfg-${side}-${step}`, at = stamp(10_000 + step);
    if (!graph.has(keyOf("behavior", b))) return;
    put(graph, { kind: "configuration_event", id, value: { id, behavior_id: b, event_kind: "schedule_changed", changed_fields: ["scheduled_time"], previous_configuration: {}, next_configuration: {}, recorded_at: at, effective_at: at, effective_local_date: day(0), timezone: "UTC", source: "user", reason_code: null, created_at: at } });
    patch(graph, graph.get(keyOf("behavior", b))!, { current_configuration_event_id: id, reminder_offset_minutes: 5 + step, updated_at: at });
    for (const entity of pickKind(graph, "occurrence", (row) => valueOf(row).behavior_id === b && valueOf(row).status === "unresolved")) patch(graph, entity, { behavior_configuration_event_id: id });
  }],
  ["timezone", (graph, rng, _side, step) => {
    patch(graph, graph.get("profile:profile")!, { timezone: rng.pick(["UTC", "Europe/Madrid", "Asia/Tokyo"]), updated_at: stamp(10_000 + step) });
  }],
  // Behavior-level families of the simulator's operations (sync-chaos ops.ts: behavior.archive,
  // behavior.restore, routine.attach and routine.detach, an added completed Occurrence), plus
  // ending and deleting a Behavior, so R3's Behavior roots and the routine checks are exercised.
  ["archive behavior", (graph, rng, _side, step) => {
    const behavior = behaviorOf(graph, rng);
    if (!behavior) return;
    const archived = valueOf(behavior).archived_at === null, at = stamp(10_000 + step);
    patch(graph, behavior, { archived_at: archived ? at : null, active: !archived, updated_at: at });
  }],
  ["end behavior", (graph, rng, _side, step) => {
    const behavior = behaviorOf(graph, rng);
    if (!behavior || valueOf(behavior).end_on !== null) return;
    const endOn = day(3 + rng.int(3));
    patch(graph, behavior, { end_on: endOn, updated_at: stamp(10_000 + step) });
    // Ending removes the Behavior's later Occurrences that hold nothing.
    for (const entity of pickKind(graph, "occurrence", (row) => valueOf(row).behavior_id === behavior.id && String(valueOf(row).local_date) > endOn
      && valueOf(row).status === "unresolved" && valueOf(row).note === null
      && !pickKind(graph, "time_session", (session) => valueOf(session).occurrence_id === row.id).length)) deleteOccurrence(graph, entity.id);
  }],
  ["delete behavior", (graph, rng) => {
    const b = rng.pick(["b2", "b3"]);
    if (!graph.has(keyOf("behavior", b))) return;
    graph.delete(keyOf("behavior", b));
    for (const entity of pickKind(graph, "occurrence", (row) => valueOf(row).behavior_id === b)) deleteOccurrence(graph, entity.id);
    for (const [key, entity] of [...graph]) if (entity.value && typeof entity.value === "object" && !Array.isArray(entity.value) && valueOf(entity).behavior_id === b) graph.delete(key);
    for (const entity of pickKind(graph, "behavior", (row) => valueOf(row).parent_behavior_id === b)) patch(graph, entity, { parent_behavior_id: null, sub_behavior_sort_order: 0 });
  }],
  ["add completed occurrence", (graph, rng, side, step) => {
    const behavior = behaviorOf(graph, rng);
    if (!behavior) return;
    const id = `o-${side}-${step}`, at = stamp(10_000 + step), date = day(rng.int(3));
    put(graph, occurrenceRow(id, behavior.id, null, date, "15:00:00", { status: "completed", completed_at: at, status_marked_at: at, origin: "opportunity", added_by: "user", created_at: at, updated_at: at }));
    put(graph, { kind: "status_event", id: `se-${id}`, value: { id: `se-${id}`, occurrence_id: id, behavior_id: behavior.id, revises_event_id: null, previous_status: "unresolved", status: "completed", status_semantics: "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high", reason_code: null, local_date: date, timezone: "UTC", recorded_at: at, effective_at: at, created_at: at } });
  }],
  ["group behavior", (graph, rng, _side, step) => {
    const child = graph.get(keyOf("behavior", rng.pick(["b2", "b3"])));
    if (!child || !graph.has(keyOf("behavior", "b1"))) return;
    const attach = valueOf(child).parent_behavior_id === null;
    patch(graph, child, { parent_behavior_id: attach ? "b1" : null, sub_behavior_sort_order: attach ? (child.id === "b2" ? 0 : 1) : 0, updated_at: stamp(10_000 + step) });
  }],
];

// ------------------------------------------------------------------------ Behavior history (part E)

export const HISTORY_BEHAVIORS = ["b1", "b2", "b3", "b4", "b5", "b6"] as const;
const historyBehaviorOf = (graph: Graph, rng: Prng) => graph.get(keyOf("behavior", rng.pick([...HISTORY_BEHAVIORS])));

export function definitionEventRow(id: string, behaviorId: string, at: string, previousTitle: string | null, nextTitle: string | null, source = "user"): AccountSyncEntity {
  return { kind: "definition_event", id, value: { id, behavior_id: behaviorId, previous_title: previousTitle, next_title: nextTitle, previous_description: null, next_description: null,
    changed_fields: ["title"], recorded_at: at, source, reason: source === "system" ? "account_sync_merge" : null, created_at: at, updated_at: at } };
}

export function configurationEventRow(id: string, behaviorId: string, at: string, source = "user"): AccountSyncEntity {
  return { kind: "configuration_event", id, value: { id, behavior_id: behaviorId, event_kind: "schedule_changed", changed_fields: ["reminder_offset_minutes"], previous_configuration: {}, next_configuration: {},
    recorded_at: at, effective_at: at, effective_local_date: day(0), timezone: "UTC", source, reason_code: source === "system" ? "account_sync_merge" : null, created_at: at } };
}

/**
 * Ticket 410 part E: the history a year of edits leaves on each Behavior. Past definition and
 * configuration events before the Behavior's own `updated_at`, and sometimes later ones: a
 * system event an earlier merge wrote (the merge stamps it after the Behavior's history and
 * leaves the Behavior's `updated_at` alone), or the configuration of a concurrent edit the
 * merge did not keep. Late stamps fall among the round's own edit stamps (10,000 to 10,012
 * minutes), as a device clock behind the web's leaves them, so the latest stamp of a Behavior
 * the round edits is sometimes a history row. Sometimes b1 leads a routine naming its times.
 */
export function addBehaviorHistory(graph: Graph, rng: Prng): Graph {
  for (const behavior of pickKind(graph, "behavior")) {
    const b = behavior.id;
    const title = String(valueOf(behavior).title);
    const past = rng.between(1, 4);
    for (let index = 0; index < past; index++) {
      put(graph, definitionEventRow(`def-${b}-${index}`, b, stamp(-1000 + index * 100), `Old ${b} ${index}`, index === past - 1 ? title : `Old ${b} ${index + 1}`));
      put(graph, configurationEventRow(`cfg-${b}-past-${index}`, b, stamp(-1000 + index * 100 + 5)));
    }
    if (rng.chance(0.5)) put(graph, definitionEventRow(`def-${b}-system`, b, stamp(rng.chance(0.5) ? 500 + rng.int(100) : 10_000 + rng.int(12)), title, title, "system"));
    if (rng.chance(0.4)) put(graph, configurationEventRow(`cfg-${b}-lost`, b, stamp(rng.chance(0.5) ? 600 + rng.int(100) : 10_000 + rng.int(12))));
  }
  const b1 = graph.get(keyOf("behavior", "b1"));
  if (b1 && rng.chance(0.5)) {
    const times = pickKind(graph, "schedule_slot", (row) => valueOf(row).behavior_id === "b1").map((slot) => ({ slotId: slot.id, name: String(valueOf(slot).start_time).slice(0, 5) }));
    patch(graph, b1, { routine_schedule: { kind: "parent", times } });
  }
  return graph;
}

/** Edits across every Behavior of the history family, each with the history event the product writes, or (as an older client or a merge answer leaves it) without. */
export const HISTORY_OPS: readonly (readonly [string, Op])[] = [
  ["describe any behavior", (graph, rng, side, step) => {
    const behavior = historyBehaviorOf(graph, rng);
    if (!behavior) return;
    const at = stamp(10_000 + step), title = `Titled ${side} ${step}`;
    if (rng.chance(0.6)) put(graph, definitionEventRow(`def-${side}-${step}`, behavior.id, at, String(valueOf(behavior).title), title));
    patch(graph, behavior, { title, updated_at: at });
  }],
  ["reconfigure any behavior", (graph, rng, side, step) => {
    const behavior = historyBehaviorOf(graph, rng);
    if (!behavior) return;
    const at = stamp(10_000 + step), id = `cfg-${side}-${step}`;
    put(graph, configurationEventRow(id, behavior.id, at));
    patch(graph, behavior, { current_configuration_event_id: id, reminder_offset_minutes: 30 + step, updated_at: at });
    for (const entity of pickKind(graph, "occurrence", (row) => valueOf(row).behavior_id === behavior.id && valueOf(row).status === "unresolved")) patch(graph, entity, { behavior_configuration_event_id: id });
  }],
  ["move a time of b1", (graph, rng, _side, step) => {
    // Both sides moving b1's two times to one start makes oneSlotPerStartTime drop one and
    // repoint b1's routine (when b1 leads one), a Behavior neither side changed.
    const times = pickKind(graph, "schedule_slot", (row) => valueOf(row).behavior_id === "b1");
    if (!times.length) return;
    const target = rng.pick(times);
    const start = rng.pick(["12:00:00", "20:00:00"]);
    if (pickKind(graph, "schedule_slot", (row) => row.id !== target.id && valueOf(row).behavior_schedule_id === valueOf(target).behavior_schedule_id && valueOf(row).start_time === start).length) return;
    patch(graph, target, { start_time: start, updated_at: stamp(10_000 + step) });
  }],
  ["offset any behavior", (graph, rng, _side, step) => {
    // A configuration edit with no event: the merge writes the system event, stamped after the Behavior's history.
    const behavior = historyBehaviorOf(graph, rng);
    if (behavior) patch(graph, behavior, { reminder_offset_minutes: 60 + step, updated_at: stamp(10_000 + step) });
  }],
];

/** Baseline, then independent random edits on the Mac copy and on hosted. `history`: the part E family (six Behaviors with their history, HISTORY_OPS too). */
export function randomHistory(rng: Prng, options: { localEdits?: number; hostedEdits?: number; weights?: Readonly<Record<string, number>>; history?: boolean } = {}) {
  const baseline = options.history ? addBehaviorHistory(baseAccount(rng.fork("base"), HISTORY_BEHAVIORS), rng.fork("history")) : baseAccount(rng.fork("base"));
  const local = new Map(baseline), hosted = new Map(baseline);
  const weighted = [...OPS, ...(options.history ? HISTORY_OPS : [])].map(([name, op]) => [[name, op] as const, options.weights?.[name] ?? 1] as const).filter(([, weight]) => weight > 0);
  const applied: string[] = [];
  const play = (graph: Graph, side: string, count: number) => {
    for (let step = 0; step < count; step++) {
      const [name, op] = rng.weighted(weighted);
      op(graph, rng, side, step);
      applied.push(`${side}:${name}`);
    }
  };
  play(local, "L", options.localEdits ?? rng.between(0, 4));
  play(hosted, "H", options.hostedEdits ?? rng.between(0, 4));
  return { baseline, local, hosted, applied };
}
