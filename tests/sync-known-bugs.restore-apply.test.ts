import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { resolveBehaviorLogImportMergePreview, resolveBehaviorLogImportPreview } from "@cadence/core/resolvers/behaviorlog-import.resolver";
import { resolveBehaviorLogRestorePreview } from "@cadence/core/resolvers/behaviorlog-restore.resolver";
import { planBehaviorLogImportWrite } from "@cadence/core/services/behaviorlog-import-plan";
import { existingRecords, planBehaviorLogRestoreWrite } from "@cadence/core/services/behaviorlog-write-plan";
import { assembleExportBundle } from "@cadence/core/services/export-assembly";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { BEHAVIOR_ID, storedBehavior, storedConfigurationEvent, USER_ID } from "./helpers/export-row-fixture";
import { emptyPortabilitySnapshot, fixtureIds, portabilityApplyRun, portabilityFiles, PORTABILITY_NOW } from "./helpers/portability-fixture";

/*
 * Pure halves of the BehaviorLog restore bugs pinned end to end in
 * tests/sync-known-bugs.restore-apply.sim.test.ts. Each test pins today's faulty decision.
 */

type Files = ReturnType<typeof portabilityFiles>;

/**
 * The restore input the Mac builds for rows the bundle was taken from. Every record keeps its
 * identity (its provenance mapping) except the time entries: like those the person adds in the
 * edit form, they have no schedule mapping, so the restore matches them by their stored values.
 */
function storedFrom(files: Files, edit: (snapshot: PortabilitySnapshot) => PortabilitySnapshot = (snapshot) => snapshot) {
  const input = { snapshot: emptyPortabilitySnapshot(), applyRun: portabilityApplyRun(), newId: fixtureIds(), now: PORTABILITY_NOW };
  const first = planBehaviorLogImportWrite({ ...input, preview: resolveBehaviorLogImportMergePreview({ files }), mode: "create_missing_only", interventionRulesPresent: true });
  const snapshot = edit({ ...input.snapshot, graphs: first.graphWrites.map(({ graph }) => ({ ...graph, revision: 1 })),
    configurationEvents: first.graphWrites.flatMap((write) => write.configurationEvents), definitionEvents: first.definitionEvents,
    occurrences: first.occurrenceWrites.map(({ next }) => next),
    mappings: first.mappings.filter((mapping) => mapping.record_type !== "schedule"), importRuns: [{ ...first.applyRun, status: "applied" as const }] });
  const importPreview = resolveBehaviorLogImportPreview({ files });
  const preview = resolveBehaviorLogRestorePreview({ importPreview, existing: existingRecords(snapshot) });
  return { input: { ...input, snapshot }, importPreview, preview };
}

/** "Brush teeth" with two schedules that share a start time: daily at 07:00 and 10:30, and weekends at 10:30. */
function twoScheduleFiles(): Files {
  const event = storedConfigurationEvent();
  const entry = (start_time: string, sort_order: number) => ({ kind: "exact", preset: null, start_time, end_time: null, sort_order });
  const configuration = { ...event, next_configuration: { ...event.next_configuration, schedule_graph: [
    { recurrence_rule: { frequency: "daily", interval: 1 }, sort_order: 0, time_entries: [entry("07:00:00", 0), entry("10:30:00", 1)] },
    { recurrence_rule: { frequency: "weekly", interval: 1, daysOfWeek: ["saturday", "sunday"] }, sort_order: 1, time_entries: [entry("10:30:00", 0)] },
  ] } };
  return assembleExportBundle({ userId: USER_ID, timezone: "America/New_York", now: Temporal.Instant.from(PORTABILITY_NOW), range: "all", categories: [],
    behaviors: [{ ...storedBehavior(), scheduled_time: "07:00" }], behaviorDefinitionEvents: [], behaviorConfigurationEvents: [configuration],
    occurrences: [], statusEvents: [], reminderDeliveries: [], timeSessions: [] }).behaviorLog.files;
}

/** "Brush teeth" ("Night brushing") with the baseline definition event every Cadence Behavior carries. */
function describedFiles(): Files {
  return assembleExportBundle({ userId: USER_ID, timezone: "America/New_York", now: Temporal.Instant.from(PORTABILITY_NOW), range: "all", categories: [],
    behaviors: [storedBehavior()], behaviorConfigurationEvents: [storedConfigurationEvent()], occurrences: [], statusEvents: [], reminderDeliveries: [], timeSessions: [],
    behaviorDefinitionEvents: [{ id: "44444444-4444-4444-8444-444444444444", behavior_id: BEHAVIOR_ID, previous_title: null, next_title: "Brush teeth",
      previous_description: null, next_description: "Night brushing", changed_fields: ["title", "description"], recorded_at: "2026-05-01T12:00:00Z",
      source: "manual", reason: null, created_at: "2026-05-01T12:00:00Z", updated_at: "2026-05-01T12:00:00Z" }] }).behaviorLog.files;
}

describe("known sync bugs: BehaviorLog restore apply (pure)", () => {
  // Correct behavior: each time in the backup matches one stored time entry of its own
  // schedule (docs/PRODUCT_SPEC.md lets one Behavior hold several schedules, and only
  // requires start times to be unique within a schedule), so restoring the Behavior's own
  // fresh backup keeps every time and changes nothing. Today actionForSchedule
  // (packages/core/src/resolvers/behaviorlog-restore.resolver.ts) matches a backed-up time by
  // Behavior and time alone, ignoring its schedule and entries already matched: both 10:30
  // rows claim the same stored entry, the other 10:30 is planned for deletion, and the
  // rebuilt graph holds one entry or one schedule twice, which the Mac's store refuses.
  it("known bug: restoring a backup of a Behavior whose two schedules share a time matches both times to one entry", () => {
    const files = twoScheduleFiles();
    const { input, importPreview, preview } = storedFrom(files);
    const stored = input.snapshot.graphs[0]!;
    expect(stored.schedules).toHaveLength(2);
    expect(stored.slots.map((slot) => slot.start_time).sort()).toEqual(["07:00:00", "10:30:00", "10:30:00"]);
    expect(preview.errors).toEqual([]);
    const matched = preview.actions.schedules.filter((action) => action.action !== "delete").map((action) => action.localId);
    const storedTenThirty = stored.slots.filter((slot) => slot.start_time === "10:30:00").map((slot) => slot.id).sort();
    // Both backed-up 10:30 rows point at the stored 10:30 entry with the smaller id ...
    expect(matched.filter((id) => id === storedTenThirty[0])).toHaveLength(2);
    // ... and the other stored 10:30 entry is planned for deletion.
    expect(preview.actions.schedules.filter((action) => action.action === "delete").map((action) => action.localId)).toEqual([storedTenThirty[1]]);
    const plan = planBehaviorLogRestoreWrite({ ...input, preview, importPreview });
    const graph = plan.graphWrites[0]!.graph;
    const duplicated = (ids: string[]) => ids.length !== new Set(ids).size;
    expect(duplicated(graph.slots.map((slot) => slot.id)) || duplicated(graph.schedules.map((schedule) => schedule.id))).toBe(true);
  });

  // Correct behavior: a restore that brings back the backed-up description appends the
  // definition event for that change (docs/DATA_MODEL.md: Behavior definition history is
  // append-only), or keeps the current description, as it already does when the person
  // changed the description to other text. Today buildRestorePayload
  // (packages/core/src/services/behaviorlog-restore-plan.ts) takes
  // `existingBehavior?.description ?? definition.description`, so a cleared (null)
  // description falls through to the backup's text with no event, and the Mac's store
  // refuses the restore: "An imported definition change requires its append-only history event."
  it("known bug: restoring a backup after the description was cleared plans the old description with no definition event", () => {
    const files = describedFiles();
    const { input, importPreview, preview } = storedFrom(files, (snapshot) => ({ ...snapshot,
      graphs: snapshot.graphs.map((graph) => ({ ...graph, behavior: { ...graph.behavior, description: null } })) }));
    expect(input.snapshot.graphs[0]!.behavior.description).toBeNull();
    expect(preview.errors).toEqual([]);
    expect(preview.actions.behaviors.map((action) => action.action)).toEqual(["replace"]);
    const plan = planBehaviorLogRestoreWrite({ ...input, preview, importPreview });
    expect(plan.graphWrites.map(({ graph }) => graph.behavior.description)).toEqual(["Night brushing"]);
    expect(plan.definitionEvents).toEqual([]);
  });

  // Correct behavior: a restore that replaces a routine parent's times also brings its
  // named shared times along (docs/PRODUCT_SPEC.md, "Sub-behaviors and routines",
  // Portability: BehaviorLog carries the link fields and restores them), so every shared
  // time names a time entry the parent still has: here the backup's 22:00 replaces 09:00
  // and the parent's shared time follows it, or the routine is cleared as in the backup.
  // Today planBehaviorLogRestoreWrite (packages/core/src/services/behaviorlog-write-plan.ts)
  // rebuilds the schedule from the backup but leaves the Behavior row, routine_schedule
  // included, as stored when the Behavior's own action is "keep". The shared time then names
  // a deleted entry and the Mac's store refuses the restore with
  // "A following sub-behavior needs a shared time on its parent schedule."
  it("known bug: restoring a backup from before a Behavior became a routine keeps a shared time for a deleted time entry", () => {
    const files = describedFiles();
    const { input, importPreview, preview } = storedFrom(files, (snapshot) => ({ ...snapshot, graphs: snapshot.graphs.map((graph) => {
      // After the backup the person moved 22:00 to 09:00 and attached a sub-behavior, which
      // made the Behavior a routine with that time as its shared time.
      const slots = graph.slots.map((slot) => ({ ...slot, start_time: "09:00:00" }));
      return { ...graph, slots, behavior: { ...graph.behavior, scheduled_time: "09:00:00", routine_schedule: { kind: "parent", times: [{ slotId: slots[0]!.id, name: "09:00" }] } } };
    }) }));
    const sharedSlot = input.snapshot.graphs[0]!.slots[0]!.id;
    expect(preview.errors).toEqual([]);
    expect(preview.actions.behaviors.map((action) => action.action)).toEqual(["keep"]);
    expect(preview.actions.schedules.map((action) => [action.action, action.localId])).toEqual(expect.arrayContaining([["delete", sharedSlot]]));
    const plan = planBehaviorLogRestoreWrite({ ...input, preview, importPreview });
    const graph = plan.graphWrites[0]!.graph;
    expect(graph.slots.map((slot) => slot.start_time)).toEqual(["22:00:00"]);
    expect(graph.slots.map((slot) => slot.id)).not.toContain(sharedSlot);
    expect(graph.behavior.routine_schedule).toEqual({ kind: "parent", times: [{ slotId: sharedSlot, name: "09:00" }] });
  });
});
