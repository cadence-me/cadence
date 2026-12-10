import { describe, expect, it } from "vitest";
import { resolveAccountSync, type AccountSyncEntity } from "@cadence/core/resolvers/account-sync.resolver";
import { resolveBehaviorLogImportMergePreview, resolveBehaviorLogImportPreview } from "@cadence/core/resolvers/behaviorlog-import.resolver";
import { resolveBehaviorLogRestorePreview } from "@cadence/core/resolvers/behaviorlog-restore.resolver";
import { planBehaviorLogImportWrite } from "@cadence/core/services/behaviorlog-import-plan";
import { existingRecords, planBehaviorLogRestoreWrite } from "@cadence/core/services/behaviorlog-write-plan";
import { emptyPortabilitySnapshot, fixtureIds, portabilityApplyRun, portabilityFiles, PORTABILITY_NOW } from "./helpers/portability-fixture";

/*
 * Pure halves of the BehaviorLog restore bugs pinned end to end in
 * tests/sync-known-bugs.restore.sim.test.ts. Each test pins today's faulty decision.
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

describe("known sync bugs: BehaviorLog restore (pure)", () => {
  // Correct behavior: both stores null an imported intervention's occurrence_id when that
  // Occurrence is deleted (ON DELETE SET NULL in PostgreSQL and SQLite), so the merge should
  // do the same: keep the restored intervention with occurrence_id null and accept the delete.
  it("known bug: a restored intervention whose Occurrence the other side deleted makes the merge throw", () => {
    const baseline = { entities: [profile, behavior, occurrence] };
    // The Mac restored a backup: a passive intervention copy now points at the Occurrence.
    const local = { entities: [profile, behavior, occurrence, importRun, intervention] };
    // Meanwhile the web changed the schedule and its generator deleted the unresolved Occurrence.
    const hosted = { entities: [profile, behavior] };
    expect(() => resolveAccountSync({ baseline, local, hosted })).toThrow(
      `The account imported_intervention ${INTERVENTION} references missing occurrence ${OCCURRENCE}; read a complete graph before synchronizing.`,
    );
  });

  // Correct behavior: restore keeps status history append-only (the accepted policy is
  // preserve_append_only_history), so returning a marked Occurrence to its backed-up status
  // must append a status event for that change, or keep the current status. Today it rewrites
  // the status alone, and the hosted sync contract then refuses the write forever with
  // "An Occurrence status change requires append-only status history."
  it("known bug: restoring an older backup rewrites a marked Occurrence's status without a status event", () => {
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
    expect(plan.statusEvents.filter((row) => row.occurrence_id === marked.id)).toEqual([]);
  });

  // Correct behavior: an Occurrence the restore deletes is deleted once; clearing its inline
  // Note is redundant and must not become a second write of the same row, which the native
  // store rejects with "An import plan writes or deletes the same record more than once."
  it("known bug: restoring a backup that lacks a noted Occurrence plans both a delete and a note-clearing write of it", () => {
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
    expect(plan.occurrenceWrites.filter(({ next }) => next.id === later.id).map(({ next }) => next.note)).toEqual([null]);
  });
});
