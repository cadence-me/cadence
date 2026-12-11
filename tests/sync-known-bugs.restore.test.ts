import { describe, expect, it } from "vitest";
import { resolveAccountSync, type AccountSyncEntity } from "@cadence/core/resolvers/account-sync.resolver";
import { resolveBehaviorLogImportMergePreview, resolveBehaviorLogImportPreview } from "@cadence/core/resolvers/behaviorlog-import.resolver";
import { resolveBehaviorLogRestorePreview } from "@cadence/core/resolvers/behaviorlog-restore.resolver";
import { planBehaviorLogImportWrite } from "@cadence/core/services/behaviorlog-import-plan";
import { existingRecords, planBehaviorLogRestoreWrite } from "@cadence/core/services/behaviorlog-write-plan";
import { emptyPortabilitySnapshot, fixtureIds, portabilityApplyRun, portabilityFiles, PORTABILITY_NOW } from "./helpers/portability-fixture";

/*
 * Pure halves of the BehaviorLog restore bugs pinned end to end in
 * tests/sync-known-bugs.restore.sim.test.ts. Ticket 405 fixed the first and Ticket 399 the
 * other two; each asserts the correct decision.
 */

const USER = "00000000-0000-4000-8000-0000000000aa";
const BEHAVIOR = "00000000-0000-4000-8000-0000000000b1";
const OCCURRENCE = "00000000-0000-4000-8000-0000000000c1";
const RUN = "00000000-0000-4000-8000-0000000000d1";
const INTERVENTION = "00000000-0000-4000-8000-0000000000e1";
const T = "2026-12-01T15:00:00Z";

function entity(kind: AccountSyncEntity["kind"], id: string, value: Record<string, unknown>): AccountSyncEntity {
  return { kind, id, value: { id, ...value } } as AccountSyncEntity;
}
const profile = entity("profile", "profile", { timezone: "America/New_York" });
const behavior = entity("behavior", BEHAVIOR, { user_id: USER, title: "water", category_id: null, current_configuration_event_id: null, parent_behavior_id: null, updated_at: T });
const occurrence = entity("occurrence", OCCURRENCE, {
  user_id: USER, behavior_id: BEHAVIOR, behavior_configuration_event_id: null, behavior_schedule_slot_id: null,
  local_date: "2026-12-02", scheduled_for: "2026-12-02T14:00:00Z", status: "unresolved", note: null, origin: "scheduled", updated_at: T,
});
const importRun = entity("import_run", RUN, { user_id: USER, import_mode: "restore_apply", accepted_preview_run_id: null, status: "applied", created_at: T });
const intervention = entity("imported_intervention", INTERVENTION, {
  user_id: USER, import_run_id: RUN, behavior_id: BEHAVIOR, occurrence_id: OCCURRENCE, channel: "browser_push", created_at: T,
});

describe("sync bugs fixed: BehaviorLog restore (pure)", () => {
  // Ticket 405 (B6): both stores null an imported intervention's occurrence_id when that
  // Occurrence is deleted (ON DELETE SET NULL in PostgreSQL and SQLite), and so does the merge.
  it("a restored intervention whose Occurrence the other side deleted stays, detached", () => {
    const baseline = { entities: [profile, behavior, occurrence] };
    // The Mac restored a backup: a passive intervention copy now points at the Occurrence.
    const local = { entities: [profile, behavior, occurrence, importRun, intervention] };
    // Meanwhile the web changed the schedule and its generator deleted the unresolved Occurrence.
    const hosted = { entities: [profile, behavior] };
    const result = resolveAccountSync({ baseline, local, hosted });
    expect(result.conflicts).toEqual([]);
    expect(result.mergedEntities).toContainEqual(expect.objectContaining({ kind: "imported_intervention", id: INTERVENTION, value: expect.objectContaining({ occurrence_id: null }) }));
    expect(result.mergedEntities.some(({ kind }) => kind === "occurrence")).toBe(false);
    expect(result.hostedWrites.map(({ kind, operation }) => `${operation}:${kind}`).sort()).toEqual(["upsert:import_run", "upsert:imported_intervention"]);
  });

  // Ticket 399 (B13): restore keeps status history append-only (the accepted policy is
  // preserve_append_only_history), so returning a marked Occurrence to its backed-up status
  // appends a status event for that change. The rewrite alone used to make the hosted sync
  // contract refuse the write forever with
  // "An Occurrence status change requires append-only status history."
  it("restoring an older backup appends a status event when it returns a marked Occurrence to its backed-up status", () => {
    const input = { snapshot: emptyPortabilitySnapshot(), applyRun: portabilityApplyRun(), newId: fixtureIds(), now: PORTABILITY_NOW };
    const files = portabilityFiles();
    const first = planBehaviorLogImportWrite({ ...input, preview: resolveBehaviorLogImportMergePreview({ files }), mode: "create_missing_only", interventionRulesPresent: true });
    const [backedUp, ...rest] = first.occurrenceWrites.map(({ next }) => next);
    expect(backedUp!.status).toBe("unresolved");
    // After the backup the person marked the Occurrence completed.
    const marked = { ...backedUp!, status: "completed", completed_at: PORTABILITY_NOW, status_marked_at: PORTABILITY_NOW, updated_at: PORTABILITY_NOW };
    const event = { id: "00000000-0000-4000-8000-0000000000a7", user_id: backedUp!.user_id, occurrence_id: backedUp!.id, behavior_id: backedUp!.behavior_id,
      previous_status: "unresolved", status: "completed", status_semantics: "explicit_user_mark", recorded_at: PORTABILITY_NOW, effective_at: PORTABILITY_NOW,
      local_date: backedUp!.local_date, timezone: "America/New_York", source_capture_method: "manual_tap", source_confidence: "high", revises_event_id: null,
      reason_code: null, created_at: PORTABILITY_NOW, updated_at: PORTABILITY_NOW };
    const snapshot = { ...input.snapshot, graphs: first.graphWrites.map(({ graph }) => ({ ...graph, revision: 1 })),
      configurationEvents: first.graphWrites.flatMap((write) => write.configurationEvents), definitionEvents: first.definitionEvents,
      occurrences: [marked, ...rest], statusEvents: [event], mappings: first.mappings, importRuns: [{ ...first.applyRun, status: "applied" as const }] };
    const importPreview = resolveBehaviorLogImportPreview({ files });
    const preview = resolveBehaviorLogRestorePreview({ importPreview, existing: existingRecords(snapshot as never) });
    expect(preview.errors).toEqual([]);
    expect(preview.statusHistoryPolicy.selected).toBe("preserve_append_only_history");
    const plan = planBehaviorLogRestoreWrite({ ...input, snapshot: snapshot as never, preview, importPreview });
    expect(plan.occurrenceWrites.filter(({ next }) => next.id === marked.id).map(({ expected, next }) => [expected?.status, next.status])).toEqual([["completed", "unresolved"]]);
    expect(plan.statusEvents.filter((row) => row.occurrence_id === marked.id).map((row) => ({ previous: row.previous_status, status: row.status,
      semantics: row.status_semantics, recordedAt: row.recorded_at, effectiveAt: row.effective_at, localDate: row.local_date, reason: row.reason_code,
      capture: row.source_capture_method, revises: row.revises_event_id }))).toEqual([{ previous: "completed", status: "unresolved",
      semantics: "explicit_user_correction", recordedAt: PORTABILITY_NOW, effectiveAt: null, localDate: marked.local_date, reason: "behaviorlog_restore",
      capture: "imported", revises: event.id }]);
  });

  // Stored timestamps differ in precision ("…:00Z" and "…:00.100Z"), and as text the shorter
  // one sorts last. The appended event must revise the latest event by instant, or it
  // branches the status history.
  it("restoring an older backup revises the latest status event when stored timestamps differ in precision", () => {
    const input = { snapshot: emptyPortabilitySnapshot(), applyRun: portabilityApplyRun(), newId: fixtureIds(), now: PORTABILITY_NOW };
    const files = portabilityFiles();
    const first = planBehaviorLogImportWrite({ ...input, preview: resolveBehaviorLogImportMergePreview({ files }), mode: "create_missing_only", interventionRulesPresent: true });
    const [backedUp, ...rest] = first.occurrenceWrites.map(({ next }) => next);
    const marked = { ...backedUp!, status: "not_completed", completed_at: null, status_marked_at: "2026-06-08T16:00:00.100Z", updated_at: "2026-06-08T16:00:00.100Z" };
    const base = { user_id: backedUp!.user_id, occurrence_id: backedUp!.id, behavior_id: backedUp!.behavior_id, local_date: backedUp!.local_date,
      timezone: "America/New_York", source_capture_method: "manual_tap", source_confidence: "high", reason_code: null };
    const root = { ...base, id: "00000000-0000-4000-8000-0000000000b1", previous_status: "unresolved", status: "completed", status_semantics: "explicit_user_mark",
      recorded_at: "2026-06-08T16:00:00Z", effective_at: "2026-06-08T16:00:00Z", revises_event_id: null, created_at: "2026-06-08T16:00:00Z", updated_at: "2026-06-08T16:00:00Z" };
    const correction = { ...base, id: "00000000-0000-4000-8000-0000000000a1", previous_status: "completed", status: "not_completed", status_semantics: "explicit_user_correction",
      recorded_at: "2026-06-08T16:00:00.100Z", effective_at: "2026-06-08T16:00:00.100Z", revises_event_id: root.id, created_at: "2026-06-08T16:00:00.100Z", updated_at: "2026-06-08T16:00:00.100Z" };
    const snapshot = { ...input.snapshot, graphs: first.graphWrites.map(({ graph }) => ({ ...graph, revision: 1 })),
      configurationEvents: first.graphWrites.flatMap((write) => write.configurationEvents), definitionEvents: first.definitionEvents,
      occurrences: [marked, ...rest], statusEvents: [root, correction], mappings: first.mappings, importRuns: [{ ...first.applyRun, status: "applied" as const }] };
    const importPreview = resolveBehaviorLogImportPreview({ files });
    const preview = resolveBehaviorLogRestorePreview({ importPreview, existing: existingRecords(snapshot as never) });
    expect(preview.errors).toEqual([]);
    const plan = planBehaviorLogRestoreWrite({ ...input, snapshot: snapshot as never, preview, importPreview });
    expect(plan.statusEvents.filter((row) => row.occurrence_id === marked.id && row.reason_code === "behaviorlog_restore").map((row) => row.revises_event_id)).toEqual([correction.id]);
  });

  // Ticket 399 (B22): an Occurrence the restore deletes is deleted once, Note and all;
  // clearing its inline Note is not also planned as a write of the same row, which the native
  // store rejects with "An import plan writes or deletes the same record more than once."
  it("restoring a backup that lacks a noted Occurrence deletes it without a note-clearing write", () => {
    const ids = fixtureIds();
    const input = { snapshot: emptyPortabilitySnapshot(), applyRun: portabilityApplyRun(), newId: ids, now: PORTABILITY_NOW };
    const files = portabilityFiles();
    const first = planBehaviorLogImportWrite({ ...input, preview: resolveBehaviorLogImportMergePreview({ files }), mode: "create_missing_only", interventionRulesPresent: true });
    const occurrences = first.occurrenceWrites.map(({ next }) => next);
    // An Occurrence recorded after the backup was taken, with a Note the person wrote on it.
    const later = { ...occurrences[0]!, id: "00000000-0000-4000-8000-0000000000f1", local_date: "2026-06-20", scheduled_for: "2026-06-20T22:00:00Z", note: "felt good", updated_at: PORTABILITY_NOW, created_at: PORTABILITY_NOW };
    const snapshot = { ...input.snapshot, graphs: first.graphWrites.map(({ graph }) => ({ ...graph, revision: 1 })),
      configurationEvents: first.graphWrites.flatMap((write) => write.configurationEvents), definitionEvents: first.definitionEvents,
      occurrences: [...occurrences, later], mappings: first.mappings, importRuns: [{ ...first.applyRun, status: "applied" as const }] };
    const importPreview = resolveBehaviorLogImportPreview({ files });
    const preview = resolveBehaviorLogRestorePreview({ importPreview, existing: existingRecords(snapshot) });
    expect(preview.errors).toEqual([]);
    expect(preview.actions.occurrences.find((action) => action.localId === later.id)?.action).toBe("delete");
    expect(preview.actions.inlineOccurrenceNotes.find((action) => action.localId === later.id)?.action).toBe("delete");
    const plan = planBehaviorLogRestoreWrite({ ...input, snapshot, preview, importPreview });
    expect(plan.occurrenceDeletes.map((row) => row.id)).toContain(later.id);
    expect(plan.occurrenceWrites.filter(({ next }) => next.id === later.id)).toEqual([]);
  });
});
