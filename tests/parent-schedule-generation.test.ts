import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Temporal } from "@js-temporal/polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BehaviorGraphRecord, BehaviorInput } from "@cadence/core/behavior-store";
import type { OccurrenceRecord } from "@cadence/core/data-store";
import { planNativeReminderRequests } from "@cadence/core/resolvers/native-reminder.resolver";
import { toBehaviorView } from "@cadence/core/services/behavior-views";
import { createBehavior, createBehaviorGroup, updateBehavior } from "@cadence/core/services/behavior.service";
import { planPersistedOccurrences } from "@cadence/core/services/occurrence-generation";
import { createLocalBehaviorStore } from "../apps/desktop/src/local-behavior.service";
import { markLocalOccurrence } from "../apps/desktop/src/local-occurrence.service";
import { localCommand } from "../apps/desktop/src/local-store";
import { loadLocalTimeline } from "../apps/desktop/src/local-timeline.service";
import { behaviorViewFormData } from "../components/behaviors/sub-behavior-form-data";
import { parseBehaviorFormData } from "../lib/services/behavior-form";
import { stored, values } from "./helpers/behavior-graph-fixture";
import { storedExportOccurrence, uuid } from "./helpers/export-row-fixture";

const TODAY = "2026-11-30";
const NOW = Temporal.Instant.from("2026-11-30T12:00:00Z"); // 7 AM in New York
const endOfDay = Temporal.Instant.from("2026-12-01T04:59:59Z");
const morning = uuid(10);
const evening = uuid(20);

describe("generation for an empty parent with existing Occurrences", () => {
  it.each([true, false])("keeps history and suppresses reminders, with shared times = %s", (hasTimes) => {
    const parent: BehaviorGraphRecord = hasTimes
      ? { ...stored, routine_schedule: { kind: "parent", times: [{ slotId: stored.schedule_slots[0]!.id, name: "Morning" }] } }
      : { ...stored, routine_schedule: { kind: "parent", times: [] }, scheduled_time: null, recurrence_rule: null, schedules: [], schedule_slots: [] };
    const existing: OccurrenceRecord = {
      ...storedExportOccurrence(), user_id: parent.user_id, behavior_id: parent.id,
      schedule_range_identity: -1, local_date: TODAY, scheduled_for: "2026-11-30T14:00:00Z", schedule_start_time: "09:00:00",
    };
    const occurrences = [
      { ...existing, id: "past", local_date: "2026-11-29", scheduled_for: "2026-11-29T14:00:00Z" },
      { ...existing, id: "marked", status: "completed" },
      { ...existing, id: "noted", scheduled_for: "2026-11-30T15:00:00Z", schedule_start_time: "10:00:00", note: "Keep this note" },
      { ...existing, id: "timed", scheduled_for: "2026-11-30T16:00:00Z", schedule_start_time: "11:00:00" },
      { ...existing, id: "moved", scheduled_for: "2026-11-30T17:00:00Z", schedule_start_time: "12:00:00", effective_start_at: "2026-11-30T19:00:00Z" },
      { ...existing, id: "untouched", scheduled_for: "2026-11-30T18:00:00Z", schedule_start_time: "13:00:00" },
    ];
    const plan = planPersistedOccurrences({ behavior: parent, occurrences,
      timeSessionOccurrenceIds: new Set(["timed"]), now: NOW, horizonDays: 1 });
    expect(plan.create).toEqual([]);
    expect(plan.updateUnresolved).toEqual([]);
    expect(plan.deleteUnresolved.map(row => row.id)).toEqual(["untouched"]);
    expect(planNativeReminderRequests({ behaviors: [parent], occurrences, now: NOW, targetThrough: endOfDay })).toEqual([]);
  });
});

const transport = vi.hoisted(() => ({ database: "" }));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { request: unknown }) => {
    if (command !== "local_store") throw new Error(`Unexpected native command: ${command}`);
    // Each command opens the same disposable database, so reads also exercise persistence across restarts.
    const run = spawnSync(path.resolve("apps/desktop/src-tauri/target/debug/local-store-contract"), [transport.database],
      { input: `${JSON.stringify(args.request)}\n`, encoding: "utf8" });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error(run.stderr);
    const response = JSON.parse(run.stdout);
    if (response.error) throw new Error(response.error);
    return response.result;
  },
}));

function daily(title: string, times: string[], extra: Partial<BehaviorInput> = {}): BehaviorInput {
  return { ...values, title, description: null, scheduledTime: times[0] ?? "", schedules: times.length ? [{
    recurrenceRule: values.recurrenceRule, sortOrder: 0,
    timeEntries: times.map((startTime, sortOrder) => ({
      kind: "exact", preset: null, startTime, endTime: null, sortOrder,
    })),
  }] : [], ...extra };
}

function sharedParent() {
  const parent = daily("Health routine", ["08:00", "20:00"], { routineSchedule: { kind: "parent", times: [
    { name: "Morning", slotId: morning }, { name: "Evening", slotId: evening },
  ] } });
  const slots = parent.schedules[0]!.timeEntries;
  slots[0]!.id = morning;
  slots[1]!.id = evening;
  return parent;
}

describe.skipIf(!process.env.CADENCE_SQLITE_CONTRACT)("parent schedules through the Mac SQLite adapters", () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "cadence-parent-schedules-"));
    transport.database = path.join(directory, "contract.sqlite3");
  });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  it("generates four Timeline rows, reminds each child and marks only the morning Medication B", async () => {
    const profile = await localCommand("readProfile", {});
    const store = createLocalBehaviorStore(profile.id, NOW);
    const context = { userId: profile.id, timezone: profile.timezone, recordedAt: NOW.toString(), newId: () => crypto.randomUUID() };
    const routine = await createBehaviorGroup(store, { ...context, parent: sharedParent(), subBehaviors: [
      daily("Supplement A", [], { routineSchedule: { kind: "follow", slotIds: [morning] } }),
      daily("Medication B", [], { routineSchedule: { kind: "follow", slotIds: [morning, evening] } }),
      daily("Supplement C", ["12:00"], { inheritParentSchedule: false }),
    ] });
    const walk = await createBehavior(store, { ...context, values: daily("Lunch walk", ["13:00"]) });
    const { timeline } = await loadLocalTimeline(1, NOW);
    const day = timeline.daySections.find(row => row.localDate === TODAY)!;
    expect(day.rows.map(row => row.kind === "parent" ? row.group.children.map(child => child.title) : row.group.title))
      .toEqual([["Supplement A", "Medication B"], ["Supplement C"], "Lunch walk", ["Medication B"]]);
    const readToday = () => localCommand("readOccurrences", { profileId: profile.id, startLocalDate: TODAY, endLocalDate: TODAY });
    const occurrences = await readToday();
    expect(occurrences).toHaveLength(5);
    expect(occurrences.map(row => row.behavior_id)).not.toContain(routine.parent.id);
    const medications = occurrences.filter(row => row.behavior_id === routine.subBehaviors[1]!.id)
      .sort((a, b) => a.scheduled_for.localeCompare(b.scheduled_for));
    expect(medications.map(row => row.schedule_start_time)).toEqual(["08:00:00", "20:00:00"]);
    expect(medications[0]!.id).not.toBe(medications[1]!.id);
    const reminders = (rows: OccurrenceRecord[]) => planNativeReminderRequests({
      behaviors: [routine.parent, ...routine.subBehaviors, walk], occurrences: rows, now: NOW, targetThrough: endOfDay,
    });
    const planned = reminders(occurrences);
    expect(planned.map(row => [row.title, row.fireAt])).toEqual(expect.arrayContaining([
      ["Supplement A", "2026-11-30T13:00:00Z"], ["Medication B", "2026-11-30T13:00:00Z"],
      ["Supplement C", "2026-11-30T17:00:00Z"], ["Lunch walk", "2026-11-30T18:00:00Z"], ["Medication B", "2026-12-01T01:00:00Z"],
    ]));
    expect(planned).toHaveLength(5);
    await markLocalOccurrence(profile.id, { occurrenceId: medications[0]!.id, expectedStatus: "unresolved", nextStatus: "completed" }, NOW);
    const after = (await loadLocalTimeline(1, NOW)).timeline.daySections.find(row => row.localDate === TODAY)!;
    expect(after.parentGroups.map(group => group.rollup.progressLabel)).toEqual(["1/2", "0/1", "0/1"]);
    expect(after.parentGroups[2]!.children[0]).toMatchObject({ id: medications[1]!.id, status: "unresolved" });
    const remaining = reminders(await readToday());
    expect(remaining.filter(row => row.title === "Medication B").map(row => row.id)).toEqual([`cadence.local.${medications[1]!.id}`]);
  }, 30_000);

  it("keeps later followers on the same alternating days after detach, parent schedule removal and a form edit", async () => {
    const profile = await localCommand("readProfile", {});
    const options = (at: Temporal.Instant) => ({ userId: profile.id, timezone: profile.timezone,
      recordedAt: at.toString(), newId: () => crypto.randomUUID() });
    const at = (time: Temporal.Instant) => createLocalBehaviorStore(profile.id, time);
    const parentValues = sharedParent();
    parentValues.recurrenceRule = { frequency: "interval_days", intervalDays: 2 };
    parentValues.schedules[0]!.recurrenceRule = parentValues.recurrenceRule;
    const follow = (title: string) => daily(title, [], { routineSchedule: { kind: "follow", slotIds: [morning] } });
    const { parent, subBehaviors: [first] } = await createBehaviorGroup(at(NOW), {
      ...options(NOW), parent: parentValues, subBehaviors: [follow("First")],
    });
    const tomorrow = NOW.add({ hours: 24 });
    const late = await createBehavior(at(tomorrow), { ...options(tomorrow), values: { ...follow("Later"), parentBehaviorId: parent.id } });
    const last = await createBehavior(at(tomorrow), { ...options(tomorrow), values: { ...follow("Last"), parentBehaviorId: parent.id } });
    async function occurrences() {
      await loadLocalTimeline(7, tomorrow);
      return localCommand("readOccurrences", { profileId: profile.id, startLocalDate: "2026-12-01", endLocalDate: "2026-12-05" });
    }
    const original = await occurrences();
    for (const child of [first!, late, last]) {
      expect(original.filter(row => row.behavior_id === child.id).map(row => row.local_date).sort())
        .toEqual(["2026-12-02", "2026-12-04"]);
    }

    const after = tomorrow.add({ seconds: 1 });
    const store = at(after);
    const edit = (row: BehaviorGraphRecord, data: BehaviorInput) => updateBehavior(store, { behaviorId: row.id,
      expectedUpdatedAt: row.updated_at, recordedAt: after.toString(), values: data });
    const ordinaryEdit = (row: BehaviorGraphRecord, parentBehaviorId: string | null) =>
      parseBehaviorFormData(behaviorViewFormData(toBehaviorView(row), { parentBehaviorId, inheritParentSchedule: false }), { mode: "update" });

    await edit(late, ordinaryEdit(late, null));
    await edit(parent, daily(parent.title, [], { routineSchedule: { kind: "parent", times: [] } }));
    for (const [id, parentBehaviorId] of [[late.id, null], [last.id, parent.id]] as const) {
      const independent = (await store.getBehaviorById(id))!;
      expect(independent).toMatchObject({ parent_behavior_id: parentBehaviorId, inherit_parent_schedule: false,
        recurrence_rule: { anchorDate: TODAY }, schedules: [{ recurrence_rule: { anchorDate: TODAY } }] });
      await edit(independent, { ...ordinaryEdit(independent, parentBehaviorId), description: "Updated" });
    }
    expect((await occurrences()).map(row => row.id).sort()).toEqual(original.map(row => row.id).sort());
  }, 30_000);

  it("preserves the last child's schedule and Occurrence IDs through shared-time removal and detach", async () => {
    const profile = await localCommand("readProfile", {});
    const context = { userId: profile.id, timezone: profile.timezone, recordedAt: NOW.toString(), newId: () => crypto.randomUUID() };
    const { parent, subBehaviors: [child] } = await createBehaviorGroup(createLocalBehaviorStore(profile.id, NOW), {
      ...context, parent: sharedParent(), subBehaviors: [
        daily("Medication B", [], { routineSchedule: { kind: "follow", slotIds: [morning, evening] } }),
      ],
    });
    const readToday = async () => (await loadLocalTimeline(1, NOW)).timeline.daySections.find(row => row.localDate === TODAY)!;
    const originalIds = (await readToday()).occurrences.map(row => row.id);
    const noTimes = NOW.add({ seconds: 1 });
    await updateBehavior(createLocalBehaviorStore(profile.id, noTimes), {
      behaviorId: parent.id, expectedUpdatedAt: parent.updated_at, recordedAt: noTimes.toString(),
      values: daily(parent.title, [], { routineSchedule: { kind: "parent", times: [] } }),
    });
    const detachAt = NOW.add({ seconds: 2 });
    const store = createLocalBehaviorStore(profile.id, detachAt);
    const independent = (await store.getBehaviorById(child!.id))!;
    expect(independent).toMatchObject({ parent_behavior_id: parent.id, inherit_parent_schedule: false, routine_schedule: null });
    expect(independent.schedule_slots.map(slot => slot.id)).toEqual(child!.schedule_slots.map(slot => slot.id));
    await updateBehavior(store, { behaviorId: independent.id, expectedUpdatedAt: independent.updated_at,
      recordedAt: detachAt.toString(), values: daily(independent.title, [], { parentBehaviorId: null }) });
    const day = await readToday();
    expect(day.parentGroups).toEqual([]);
    expect(day.occurrences.map(row => row.id)).toEqual(originalIds);
    expect(day.occurrences.map(row => [row.title, row.scheduledTimeLabel])).toEqual([
      ["Medication B", "8:00 AM"], ["Medication B", "8:00 PM"],
    ]);
    const graphs = await localCommand("readBehaviorGraphs", { profileId: profile.id });
    expect(graphs.find(graph => graph.behavior.id === parent.id)).toMatchObject({
      behavior: { active: true, scheduled_time: null, routine_schedule: { kind: "parent", times: [] } }, slots: [],
    });
    expect(graphs.find(graph => graph.behavior.id === independent.id)?.behavior.parent_behavior_id).toBeNull();
  }, 30_000);
});
