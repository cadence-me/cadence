import { describe, expect, it } from "vitest";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot, type AccountSyncWrite } from "@cadence/core/resolvers/account-sync.resolver";
import type { Json } from "@cadence/core/types/json";

// Ticket 412 (B8): two copies of one scheduled Occurrence (one schedule identity, generated
// under a different id by the Mac and by the account) that both hold data are one
// Occurrence. The account's copy ("web") stays; the Mac's twin ("mac") leaves and every row
// that points to it moves onto "web". Disagreements follow the ordinary rules.

type Value = Record<string, Json>;
const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const behavior: AccountSyncEntity = { kind: "behavior", id: "b", value: { id: "b", title: "Water", status: "active" } };
const graph = (...rows: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, behavior, ...rows] });
/** A generated 09:00 Occurrence for 2026-12-02. */
const occurrence = (id: string, fields: Value = {}): AccountSyncEntity => ({ kind: "occurrence", id, value: {
  id, behavior_id: "b", origin: "scheduled", added_by: null, local_date: "2026-12-02", schedule_kind: "exact",
  schedule_start_time: "09:00:00", schedule_end_time: null, scheduled_for: "2026-12-02T09:00:00Z",
  status: "unresolved", note: null, completed_at: null, status_marked_at: null,
  created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...fields,
} });
const mark = (id: string, occurrenceId: string, status: "completed" | "not_completed", at: string): AccountSyncEntity => ({ kind: "status_event", id, value: {
  id, occurrence_id: occurrenceId, behavior_id: "b", revises_event_id: null, previous_status: "unresolved", status,
  status_semantics: "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high", reason_code: null,
  timezone: "UTC", local_date: "2026-12-02", recorded_at: at, effective_at: at, created_at: at, updated_at: at,
} });
const marked = (status: "completed" | "not_completed", at: string): Value => status === "completed"
  ? { status, completed_at: at, status_marked_at: at, updated_at: at }
  : { status, completed_at: null, status_marked_at: at, updated_at: at };
const session = (id: string, occurrenceId: string, startedAt: string, stoppedAt: string | null): AccountSyncEntity => ({ kind: "time_session", id, value: {
  id, occurrence_id: occurrenceId, behavior_id: "b", started_at: startedAt, stopped_at: stoppedAt, created_at: startedAt, updated_at: stoppedAt ?? startedAt,
} });
const reminder = (id: string, occurrenceId: string, sendAt: string): AccountSyncEntity => ({ kind: "reminder_delivery", id, value: {
  id, occurrence_id: occurrenceId, channel: "browser_push", status: "sent", scheduled_send_at: sendAt, sent_at: sendAt, error: null,
  processing_started_at: sendAt, import_run_id: null, imported_intervention_id: null, created_at: sendAt, updated_at: sendAt,
} });

const plan = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });
const review = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot, choice: "local" | "hosted") => {
  const first = plan(baseline, local, hosted);
  return resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: first.fingerprints,
    decisions: first.conflicts.map(({ kind, id }) => ({ kind, id, choice })) });
};
const ops = (writes: readonly AccountSyncWrite[]) => writes.map(({ kind, id, operation }) => `${operation}:${kind}:${id}`).sort();
const rowsOf = (result: { mergedEntities: readonly AccountSyncEntity[] }, kind: string) => result.mergedEntities.filter((row) => row.kind === kind);
const occurrenceOf = (result: { mergedEntities: readonly AccountSyncEntity[] }) => rowsOf(result, "occurrence").map(({ id, value }) => ({ id, ...(value as Value) }));
const moved = (writes: readonly AccountSyncWrite[], kind: string, id: string) => writes.find((write) => write.kind === kind && write.id === id && write.operation === "upsert");
/** One store after a plan's writes for it (the Mac's cascades are written out in the plan). */
const applied = (store: AccountSyncSnapshot, writes: readonly AccountSyncWrite[]): AccountSyncSnapshot => {
  const rows = new Map(store.entities.map((row) => [`${row.kind}:${row.id}`, row]));
  for (const write of writes) {
    if (write.operation === "delete") rows.delete(`${write.kind}:${write.id}`);
    else rows.set(`${write.kind}:${write.id}`, { kind: write.kind, id: write.id, value: write.value as Json });
  }
  return { entities: [...rows.values()] };
};
/**
 * The real next round: the baseline is the merged graph, each store is its copy with its own
 * plan applied. Both plans are empty and nothing is reviewed again.
 */
const settled = (local: AccountSyncSnapshot, hosted: AccountSyncSnapshot, result: { mergedEntities: readonly AccountSyncEntity[]; localWrites: readonly AccountSyncWrite[]; hostedWrites: readonly AccountSyncWrite[] }) => {
  const next = plan({ entities: [...result.mergedEntities] }, applied(local, result.localWrites), applied(hosted, result.hostedWrites));
  expect(next.conflicts).toEqual([]);
  expect(next.localWrites).toEqual([]);
  expect(next.hostedWrites).toEqual([]);
};
const pendingReminder = (id: string, occurrenceId: string, sendAt: string): AccountSyncEntity => {
  const sent = reminder(id, occurrenceId, sendAt);
  return { ...sent, value: { ...(sent.value as Value), status: "pending", sent_at: null, processing_started_at: null } };
};

const MAC_AT = "2026-12-02T08:00:00Z", WEB_AT = "2026-12-02T08:30:00Z";

describe("duplicate scheduled Occurrences that both hold data (Ticket 412)", () => {
  it("equal first marks merge silently: the Mac's twin leaves and its mark moves onto the account's Occurrence", () => {
    const local = graph(occurrence("mac", marked("completed", MAC_AT)), mark("mac-mark", "mac", "completed", MAC_AT));
    const hosted = graph(occurrence("web", marked("completed", WEB_AT)), mark("web-mark", "web", "completed", WEB_AT));
    const result = plan(graph(), local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(occurrenceOf(result)).toEqual([expect.objectContaining({ id: "web", status: "completed" })]);
    expect(rowsOf(result, "status_event").map(({ id, value }) => `${id}:${(value as Value).occurrence_id}`).sort()).toEqual(["mac-mark:web", "web-mark:web"]);
    expect(ops(result.localWrites)).toEqual(["delete:occurrence:mac", "upsert:occurrence:web", "upsert:status_event:mac-mark", "upsert:status_event:web-mark"]);
    // The moved mark keeps its id; only its Occurrence changes.
    expect(moved(result.localWrites, "status_event", "mac-mark")).toMatchObject({ expected: { occurrence_id: "mac" }, value: { occurrence_id: "web" } });
    expect(ops(result.hostedWrites).filter((op) => !op.startsWith("upsert:occurrence:"))).toEqual(["upsert:status_event:mac-mark"]);
    expect(moved(result.hostedWrites, "status_event", "mac-mark")).toMatchObject({ expected: null, value: { occurrence_id: "web" } });
    settled(local, hosted, result);
  });

  it("a Note only the Mac's twin holds joins the account's marked Occurrence", () => {
    const local = graph(occurrence("mac", { note: "from the Mac", updated_at: MAC_AT }));
    const hosted = graph(occurrence("web", marked("completed", WEB_AT)), mark("web-mark", "web", "completed", WEB_AT));
    const result = plan(graph(), local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(occurrenceOf(result)).toEqual([expect.objectContaining({ id: "web", status: "completed", note: "from the Mac" })]);
    expect(ops(result.localWrites)).toEqual(["delete:occurrence:mac", "upsert:occurrence:web", "upsert:status_event:web-mark"]);
    expect(ops(result.hostedWrites)).toEqual(["upsert:occurrence:web"]);
    settled(local, hosted, result);
  });

  it("divergent marks are the B10 review on the kept Occurrence; each answer keeps every event and appends a correction", () => {
    const local = graph(occurrence("mac", marked("completed", MAC_AT)), mark("mac-mark", "mac", "completed", MAC_AT));
    const hosted = graph(occurrence("web", marked("not_completed", WEB_AT)), mark("web-mark", "web", "not_completed", WEB_AT));
    // One review on the kept Occurrence (its status group and its history both diverge).
    expect(plan(graph(), local, hosted).conflicts.map(({ kind, id }) => `${kind}:${id}`)).toEqual(["occurrence:web"]);
    for (const [choice, status] of [["hosted", "not_completed"], ["local", "completed"]] as const) {
      const result = review(graph(), local, hosted, choice);
      expect(occurrenceOf(result)).toEqual([expect.objectContaining({ id: "web", status })]);
      const events = rowsOf(result, "status_event").map(({ value }) => value as Value);
      expect(events.map(({ id }) => id)).toEqual(expect.arrayContaining(["mac-mark", "web-mark"]));
      expect(events.every(({ occurrence_id }) => occurrence_id === "web")).toBe(true);
      const corrections = events.filter(({ source_capture_method }) => source_capture_method === "system_generated");
      expect(corrections).toHaveLength(1);
      expect(corrections[0]).toMatchObject({ status, reason_code: "account_sync_merge", revises_event_id: choice === "hosted" ? "mac-mark" : "web-mark" });
      expect(ops(result.localWrites)).toEqual(expect.arrayContaining(["delete:occurrence:mac", "upsert:occurrence:web", "upsert:status_event:mac-mark"]));
      expect(moved(result.localWrites, "status_event", "mac-mark")).toMatchObject({ expected: { occurrence_id: "mac" }, value: { occurrence_id: "web" } });
      expect(moved(result.hostedWrites, "status_event", "mac-mark")).toMatchObject({ expected: null, value: { occurrence_id: "web" } });
      settled(local, hosted, result);
    }
  });

  it("two different Notes are the ordinary review on the kept Occurrence, and each answer applies", () => {
    const local = graph(occurrence("mac", { note: "from the Mac", updated_at: MAC_AT }));
    const hosted = graph(occurrence("web", { note: "from the web", updated_at: WEB_AT }));
    expect(plan(graph(), local, hosted).conflicts.map(({ kind, id, reason }) => `${kind}:${id}:${reason}`)).toEqual(["occurrence:web:concurrent_update"]);
    for (const [choice, note] of [["hosted", "from the web"], ["local", "from the Mac"]] as const) {
      const result = review(graph(), local, hosted, choice);
      expect(occurrenceOf(result)).toEqual([expect.objectContaining({ id: "web", note })]);
      expect(ops(result.localWrites)).toEqual(["delete:occurrence:mac", "upsert:occurrence:web"]);
      settled(local, hosted, result);
    }
  });

  it("all tracked time stays on the kept Occurrence and one running session survives (B20)", () => {
    const local = graph(occurrence("mac"), session("mac-done", "mac", "2026-12-02T07:00:00Z", "2026-12-02T07:20:00Z"), session("mac-running", "mac", "2026-12-02T08:00:00Z", null));
    const hosted = graph(occurrence("web"), session("web-running", "web", "2026-12-02T08:10:00Z", null));
    const result = plan(graph(), local, hosted);
    expect(result.conflicts).toEqual([]);
    const sessions = rowsOf(result, "time_session").map(({ id, value }): Value & { id: string } => ({ ...(value as Value), id }));
    expect(sessions.map(({ id }) => id).sort()).toEqual(["mac-done", "mac-running", "web-running"]);
    expect(sessions.every(({ occurrence_id }) => occurrence_id === "web")).toBe(true);
    expect(sessions.filter(({ stopped_at }) => stopped_at === null)).toHaveLength(1);
    expect(moved(result.localWrites, "time_session", "mac-done")).toMatchObject({ expected: { occurrence_id: "mac" }, value: { occurrence_id: "web" } });
    expect(ops(result.localWrites)).toContain("delete:occurrence:mac");
    settled(local, hosted, result);
  });

  it("a sent reminder moves to the kept Occurrence unless the account's copy already holds one at that channel and time", () => {
    const local = graph(occurrence("mac", { note: "noted" }), reminder("mac-early", "mac", "2026-12-02T08:45:00Z"), reminder("mac-same", "mac", "2026-12-02T09:00:00Z"));
    const hosted = graph(occurrence("web", { note: "noted" }), reminder("web-same", "web", "2026-12-02T09:00:00Z"));
    const result = plan(graph(), local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(rowsOf(result, "reminder_delivery").map(({ id, value }) => `${id}:${(value as Value).occurrence_id}`).sort()).toEqual(["mac-early:web", "web-same:web"]);
    expect(ops(result.localWrites)).toEqual(expect.arrayContaining(["delete:reminder_delivery:mac-same", "upsert:reminder_delivery:mac-early", "delete:occurrence:mac"]));
    settled(local, hosted, result);
  });

  it("a reminder the twin already sent replaces the account's plain pending one at that channel and time", () => {
    const local = graph(occurrence("mac", { note: "noted" }), reminder("mac-sent", "mac", "2026-12-02T09:00:00Z"));
    const hosted = graph(occurrence("web", { note: "noted" }), pendingReminder("web-pending", "web", "2026-12-02T09:00:00Z"));
    const result = plan(graph(), local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(rowsOf(result, "reminder_delivery").map(({ id, value }) => `${id}:${(value as Value).occurrence_id}:${(value as Value).status}`)).toEqual(["mac-sent:web:sent"]);
    expect(moved(result.localWrites, "reminder_delivery", "mac-sent")).toMatchObject({ expected: { occurrence_id: "mac" }, value: { occurrence_id: "web", status: "sent" } });
    // The account deletes its regenerable pending row (Ticket 405) before the sent one arrives.
    expect(ops(result.hostedWrites)).toEqual(["delete:reminder_delivery:web-pending", "upsert:reminder_delivery:mac-sent"]);
    expect(result.hostedWrites.find((write) => write.id === "web-pending")).toMatchObject({ expected: { status: "pending", processing_started_at: null } });
    settled(local, hosted, result);
  });

  it("in every other reminder collision the account's stays: pending against pending, and sent against claimed", () => {
    for (const [mine, theirs] of [
      [pendingReminder("mac-r", "mac", "2026-12-02T09:00:00Z"), pendingReminder("web-r", "web", "2026-12-02T09:00:00Z")],
      [reminder("mac-r", "mac", "2026-12-02T09:00:00Z"), { ...pendingReminder("web-r", "web", "2026-12-02T09:00:00Z"), value: { ...(pendingReminder("web-r", "web", "2026-12-02T09:00:00Z").value as Value), processing_started_at: "2026-12-02T09:00:00Z" } }],
      [pendingReminder("mac-r", "mac", "2026-12-02T09:00:00Z"), reminder("web-r", "web", "2026-12-02T09:00:00Z")],
    ] as const) {
      const local = graph(occurrence("mac", { note: "noted" }), mine);
      const hosted = graph(occurrence("web", { note: "noted" }), theirs);
      const result = plan(graph(), local, hosted);
      expect(result.conflicts).toEqual([]);
      expect(rowsOf(result, "reminder_delivery").map(({ id }) => id)).toEqual(["web-r"]);
      expect(ops(result.localWrites)).toEqual(expect.arrayContaining(["delete:reminder_delivery:mac-r", "upsert:reminder_delivery:web-r"]));
      expect(ops(result.hostedWrites)).toEqual([]);
      settled(local, hosted, result);
    }
  });

  it("divergent marks with every kind of row on the twin: the write list tests/sql/ticket-412-duplicate-occurrences.sql mirrors", () => {
    const settings: AccountSyncEntity = { kind: "place_label_settings", id: "place_labels", value: { id: "place_labels", enabled: true, retention: "90_days", enabled_at: "2026-12-01T00:00:00Z", marker_prompt_dismissed_at: null, updated_at: "2026-12-01T00:00:00Z" } };
    const label: AccountSyncEntity = { kind: "completion_place_label", id: "mac", value: { id: "mac", behavior_id: "b", local_date: "2026-12-02", label: "home", rule_version: "place-label-rules@1", recorded_at: MAC_AT } };
    const local = { entities: [...graph(occurrence("mac", { ...marked("completed", MAC_AT), note: "from the Mac" }), mark("mac-mark", "mac", "completed", MAC_AT),
      session("mac-session", "mac", "2026-12-02T07:00:00Z", "2026-12-02T07:20:00Z"), reminder("mac-sent", "mac", "2026-12-02T09:00:00Z"), label).entities, settings] };
    const hosted = { entities: [...graph(occurrence("web", marked("not_completed", WEB_AT)), mark("web-mark", "web", "not_completed", WEB_AT),
      pendingReminder("web-pending", "web", "2026-12-02T09:00:00Z")).entities, settings] };
    for (const choice of ["hosted", "local"] as const) {
      const result = review(graph(), local, hosted, choice);
      const correction = rowsOf(result, "status_event").find(({ value }) => (value as Value).source_capture_method === "system_generated")!;
      expect(ops(result.hostedWrites)).toEqual([
        ...(choice === "local" ? ["upsert:completion_place_label:web"] : []), "upsert:occurrence:web",
        "upsert:reminder_delivery:mac-sent", `upsert:status_event:${correction.id}`, "upsert:status_event:mac-mark", "upsert:time_session:mac-session",
        "delete:reminder_delivery:web-pending",
      ].sort());
      expect(result.hostedWrites.filter(({ operation, kind }) => operation === "upsert" && kind !== "occurrence").every(({ expected }) => expected === null)).toBe(true);
      expect(result.hostedWrites.find(({ kind }) => kind === "occurrence")?.value).toMatchObject(
        choice === "hosted" ? { status: "not_completed", note: "from the Mac" } : { status: "completed", completed_at: "2026-12-02T08:00:00.000000Z", note: "from the Mac" });
      expect(correction.value).toMatchObject({ occurrence_id: "web", revises_event_id: choice === "hosted" ? "mac-mark" : "web-mark",
        status: choice === "hosted" ? "not_completed" : "completed", status_semantics: "explicit_user_correction", reason_code: "account_sync_merge" });
      // The label leaves with the twin when the kept Occurrence is not Completed.
      expect(ops(result.localWrites)).toEqual(expect.arrayContaining(["delete:completion_place_label:mac", "delete:occurrence:mac"]));
      settled(local, hosted, result);
    }
  });

  it("a store that already holds the kept Occurrence converges without writes of its own", () => {
    const local = graph(occurrence("mac", marked("completed", MAC_AT)), mark("mac-mark", "mac", "completed", MAC_AT));
    const hosted = graph(occurrence("web", marked("completed", WEB_AT)), mark("web-mark", "web", "completed", WEB_AT));
    const merged = { entities: [...plan(graph(), local, hosted).mergedEntities] };
    // A second Mac synced before the merge: it holds the account's copy only.
    const third = plan(hosted, hosted, merged);
    expect(third.conflicts).toEqual([]);
    expect(third.hostedWrites).toEqual([]);
    expect(ops(third.localWrites)).toEqual(["upsert:status_event:mac-mark"]);
  });

  it("a twin the baseline already held merges three-way against that row", () => {
    // The Mac synced its twin once (so the account held it), then the account regenerated
    // the day under a new id; both copies were marked since.
    const base = graph(occurrence("mac"));
    const local = graph(occurrence("mac", marked("completed", MAC_AT)), mark("mac-mark", "mac", "completed", MAC_AT));
    const hosted = graph(occurrence("web", { note: "from the web", updated_at: WEB_AT }));
    const result = plan(base, local, hosted);
    expect(result.conflicts).toEqual([]);
    expect(occurrenceOf(result)).toEqual([expect.objectContaining({ id: "web", status: "completed", note: "from the web" })]);
    expect(ops(result.localWrites)).toEqual(expect.arrayContaining(["delete:occurrence:mac", "upsert:status_event:mac-mark"]));
  });
});
