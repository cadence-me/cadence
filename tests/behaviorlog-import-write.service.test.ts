import { readFileSync } from "node:fs";

import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  resolveBehaviorLogImportMergePreview,
  resolveBehaviorLogImportPreview,
} from "../lib/resolvers/behaviorlog-import.resolver";
import {
  applyApprovedBehaviorLogMergePlan,
  applyCreateMissingBehaviorLogImportPlan,
  createBehaviorLogImportRecordMappings,
  createBehaviorLogImportRunFromPreview,
  createBehaviorLogMergePreviewRunFromFiles,
  updateBehaviorLogImportRunStatus,
} from "../lib/services/behaviorlog-import-write.service";
import type {
  BehaviorLogImportMergePreview,
  BehaviorLogImportMergeRecordAction,
  BehaviorLogImportMergePreviewResult,
  BehaviorLogImportPreview,
} from "../lib/types/behaviorlog-import";
import {
  archivedBaselineBundleFiles,
  brushTeethBundle,
  brushTeethRecords,
  bundleFingerprint,
  dailyToWeeklyBundleFiles,
  sha256,
} from "./helpers/behaviorlog-bundle-builder";
import {
  createApplyClient,
  createInsertClient,
  createUpdateClient,
  createUpsertClient,
  FAKE_IMPORT_RUN_ID as IMPORT_RUN_ID,
  FAKE_USER_ID as USER_ID,
} from "./helpers/behaviorlog-fake-supabase";

type Plan = BehaviorLogImportPreview["plan"];
type Row = Record<string, unknown>;

const STARTED_AT = "2026-06-12T10:00:00Z";
const COMPLETED_AT = "2026-06-12T10:00:01Z";
const RERUN_AT = "2026-06-12T10:00:02Z";
const TZ = "America/New_York";

const occurrenceSyncMocks = vi.hoisted(() => ({
  markOccurrenceSyncStale: vi.fn(),
  repairUserOccurrenceReminderGraphBestEffort: vi.fn(),
}));

vi.mock("@/lib/services/occurrence-sync-state.service", () => ({
  markOccurrenceSyncStale: occurrenceSyncMocks.markOccurrenceSyncStale,
}));

vi.mock("@/lib/services/occurrence-reminder-repair.service", () => ({
  repairUserOccurrenceReminderGraphBestEffort: occurrenceSyncMocks.repairUserOccurrenceReminderGraphBestEffort,
}));

beforeEach(() => {
  vi.clearAllMocks();
  occurrenceSyncMocks.markOccurrenceSyncStale.mockResolvedValue({} as never);
  occurrenceSyncMocks.repairUserOccurrenceReminderGraphBestEffort.mockResolvedValue(false);
});

const applyCreate = (supabase: never, preview: BehaviorLogImportPreview, completedAt = COMPLETED_AT) =>
  applyCreateMissingBehaviorLogImportPlan(supabase, { userId: USER_ID, importRunId: IMPORT_RUN_ID, preview, completedAt });
const applyMerge = (supabase: never, preview: BehaviorLogImportMergePreviewResult, completedAt = COMPLETED_AT) =>
  applyApprovedBehaviorLogMergePlan(supabase, { userId: USER_ID, importRunId: IMPORT_RUN_ID, preview, completedAt });
const mergeClient = (preview: BehaviorLogImportMergePreviewResult, seed?: NonNullable<Parameters<typeof createApplyClient>[0]>["seed"]) =>
  createApplyClient({ importMode: "merge_by_user_approved_plan", dryRunSummary: acceptedMergeDryRunSummary(preview.mergePreview), seed });
const mappingRows = (tables: Record<string, Row[]>, ...fields: string[]) =>
  tables.behaviorlog_import_record_mappings.map((mapping) => fields.map((field) => mapping[field]));
const expectSyncStale = (supabase: never) =>
  expect(occurrenceSyncMocks.markOccurrenceSyncStale).toHaveBeenCalledWith(supabase, { userId: USER_ID, reason: "behaviorlog_import_applied" });

describe("BehaviorLog import write service", () => {
  it("creates an import run with manifest metadata and a dry-run summary snapshot", async () => {
    const files = brushTeethBundle();
    const preview = createApplyPreview();
    const { supabase, from, insert } = createInsertClient({ id: "00000000-0000-0000-0000-000000000018" });

    await createBehaviorLogImportRunFromPreview(supabase, { userId: USER_ID, files, preview, startedAt: STARTED_AT, completedAt: COMPLETED_AT });

    expect(from).toHaveBeenCalledWith("behaviorlog_import_runs");
    expect(insert).toHaveBeenCalledWith({
      user_id: USER_ID, bundle_format: "behaviorlog.bundle", schema_version: "0.1.0-draft",
      manifest_sha256: sha256(files[0].content), bundle_fingerprint: bundleFingerprint(files),
      accepted_preview_run_id: null, accepted_preview_fingerprint: null,
      producer_name: "Cadence Tracker", producer_version: "0.1.0",
      subject_id_strategy: "pseudonymous", privacy_redaction_level: "standard_redaction",
      import_mode: "preview_only", dry_run_summary: { ...preview.summary, valid: true },
      status: "previewed", failure_message: null, started_at: STARTED_AT, completed_at: COMPLETED_AT,
    });
  });

  it("persists an accepted preview audit link on an apply run", async () => {
    const preview = createMergeApplyPreview();
    const { supabase, insert } = createInsertClient({ id: "00000000-0000-0000-0000-000000000019" });

    await createBehaviorLogImportRunFromPreview(supabase, {
      userId: USER_ID, files: brushTeethBundle(), preview, importMode: "create_missing_only",
      acceptedPreviewRunId: "00000000-0000-4000-8000-000000000020", acceptedPreviewFingerprint: preview.previewFingerprint,
      startedAt: STARTED_AT, completedAt: COMPLETED_AT,
    });

    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      import_mode: "create_missing_only",
      accepted_preview_run_id: "00000000-0000-4000-8000-000000000020",
      accepted_preview_fingerprint: preview.previewFingerprint,
      dry_run_summary: expect.objectContaining({
        bundleFingerprint: preview.bundleFingerprint,
        localDataFingerprint: preview.localDataFingerprint,
        previewFingerprint: preview.previewFingerprint,
      }),
    }));
  });

  it("persists a merge preview snapshot without touching product records", async () => {
    const { supabase, from, insert } = createInsertClient({ id: "00000000-0000-0000-0000-000000000020" });

    await createBehaviorLogMergePreviewRunFromFiles(supabase, {
      userId: USER_ID, files: brushTeethBundle(), startedAt: STARTED_AT, completedAt: COMPLETED_AT,
    });

    expect(from).toHaveBeenCalledTimes(1);
    expect(from).toHaveBeenCalledWith("behaviorlog_import_runs");
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({
      user_id: USER_ID, import_mode: "merge_preview", status: "previewed",
      dry_run_summary: expect.objectContaining({
        valid: true,
        mergePreview: expect.objectContaining({
          mode: "merge_preview",
          actionCounts: { create_new: 4, map_to_existing: 0, skip_existing: 0, conflict_requires_decision: 0 },
          semantics: { jsonlAuthoritative: true, csvIgnoredForMerge: true, statusEventsAuthoritative: true,
            unresolvedIsFailure: false, appendOnlyStatusEvents: true },
        }),
      }),
    }));
  });

  it("inserts record mappings idempotently by import run, record type, and external id", async () => {
    const { supabase, from, upsert } = createUpsertClient();
    const ids = { userId: USER_ID, importRunId: IMPORT_RUN_ID };
    const row = { user_id: USER_ID, import_run_id: IMPORT_RUN_ID };

    await createBehaviorLogImportRecordMappings(supabase, [
      { ...ids, recordType: "behavior", externalId: " behavior-export-id ", localId: "33333333-3333-4333-8333-333333333333" },
      { ...ids, recordType: "intervention", externalId: "intervention-export-id", localId: "44444444-4444-4444-8444-444444444444" },
    ]);

    expect(from).toHaveBeenCalledWith("behaviorlog_import_record_mappings");
    expect(upsert).toHaveBeenCalledWith([
      { ...row, record_type: "behavior", external_id: "behavior-export-id", local_id: "33333333-3333-4333-8333-333333333333" },
      { ...row, record_type: "intervention", external_id: "intervention-export-id", local_id: "44444444-4444-4444-8444-444444444444" },
    ], { onConflict: "import_run_id,record_type,external_id", ignoreDuplicates: true });
  });

  it("updates import run status without touching product records", async () => {
    const { supabase, from, update, eq } = createUpdateClient({ id: IMPORT_RUN_ID });

    await updateBehaviorLogImportRunStatus(supabase, {
      userId: USER_ID, importRunId: IMPORT_RUN_ID, status: "failed",
      failureMessage: "  Could not apply accepted plan.  ", completedAt: COMPLETED_AT,
    });

    expect(from).toHaveBeenCalledWith("behaviorlog_import_runs");
    expect(update).toHaveBeenCalledWith({ status: "failed", failure_message: "Could not apply accepted plan.", completed_at: COMPLETED_AT });
    expect(eq).toHaveBeenNthCalledWith(1, "user_id", USER_ID);
    expect(eq).toHaveBeenNthCalledWith(2, "id", IMPORT_RUN_ID);
  });

  it("applies a create-only core plan and is idempotent for the same import run", async () => {
    const preview = createApplyPreview();
    const { supabase, tables } = createApplyClient();

    const result = await applyCreate(supabase, preview);

    expect(result.created).toMatchObject({ behaviors: 1, schedules: 1, occurrences: 1, statusEvents: 1, mappings: 4 });
    expectSyncStale(supabase);
    const behaviorId = tables.behaviors[0].id;
    expect(tables.behaviors).toEqual([expect.objectContaining({
      user_id: USER_ID, category_id: "category-grooming", title: "Brush teeth",
      recurrence_rule: { frequency: "daily", interval: 1 }, scheduled_time: "09:00", timezone: TZ,
      browser_reminder_enabled: true, email_reminder_enabled: true, reminder_offset_minutes: 60,
      active: true, created_at: "2026-05-01T12:00:00Z",
    })]);
    expect(tables.behavior_definition_events).toEqual([expect.objectContaining({
      user_id: USER_ID, behavior_id: behaviorId, previous_title: null, next_title: "Brush teeth",
      previous_description: null, next_description: "Night brushing", changed_fields: ["title", "description"],
      recorded_at: "2026-05-01T12:00:00Z", source: "import", reason: "behaviorlog_import",
    })]);
    expect(tables.behavior_configuration_events).toEqual([expect.objectContaining({
      behavior_id: behaviorId, event_kind: "baseline", previous_configuration: null,
      changed_fields: ["category_id", "location_text", "where_kind", "schedule_graph", "browser_reminder_enabled",
        "email_reminder_enabled", "reminder_offset_minutes", "active", "timezone", "end", "pause", "is_opportunity",
        "parent_behavior_id", "inherit_parent_schedule"],
      recorded_at: COMPLETED_AT, effective_at: COMPLETED_AT, source: "import", reason_code: "behaviorlog_import",
      next_configuration: expect.objectContaining({ schedule_graph: [expect.objectContaining({
        recurrence_rule: { frequency: "daily", interval: 1 },
        time_entries: [expect.objectContaining({ start_time: "09:00:00" })],
      })] }),
    })]);
    expect(tables.behavior_schedule_slots).toEqual([expect.objectContaining({
      user_id: USER_ID, behavior_id: behaviorId, kind: "exact", preset: null, start_time: "09:00", end_time: null,
    })]);
    expect(tables.occurrence_status_events).toEqual([expect.objectContaining({
      user_id: USER_ID, occurrence_id: tables.occurrences[0].id, behavior_id: behaviorId, status: "completed",
      status_semantics: "explicit_user_mark", source_capture_method: "manual_tap", source_confidence: "high",
    })]);
    expect(tables.occurrences[0]).toMatchObject({
      status: "completed", completed_at: "2026-06-08T13:05:00Z", status_marked_at: "2026-06-08T13:10:00Z",
    });
    expect(mappingRows(tables, "record_type", "external_id")).toEqual([
      ["behavior", "behavior-brush"], ["schedule", "schedule-brush"], ["occurrence", "occurrence-1"], ["status_event", "event-1"],
    ]);
    expect(tables.behaviorlog_import_runs[0]).toMatchObject({ status: "applied", failure_message: null, completed_at: COMPLETED_AT });
    expect(occurrenceSyncMocks.repairUserOccurrenceReminderGraphBestEffort).toHaveBeenCalledWith(supabase, USER_ID, {
      operation: "behaviorlog_import_create_missing", now: Temporal.Instant.from(COMPLETED_AT),
    });

    const rerun = await applyCreate(supabase, preview, RERUN_AT);

    expect(rerun.created).toMatchObject({ behaviors: 0, schedules: 0, occurrences: 0, statusEvents: 0, mappings: 0 });
    expectTableLengths(tables, { behaviors: 1, behavior_definition_events: 1, behavior_configuration_events: 1,
      behavior_schedule_slots: 1, occurrences: 1, occurrence_status_events: 1, behaviorlog_import_record_mappings: 4 });
  });

  it("preserves unresolved when a resolved snapshot has no status event history", async () => {
    const warning = {
      severity: "warning" as const, code: "resolved_snapshot_without_history", file: "data/occurrences.jsonl",
      message: "Occurrence occurrence-1 has current_status not_completed but no status_events row.",
    };
    const { supabase, tables } = createApplyClient();

    const result = await applyCreate(supabase, createApplyPreview({ warnings: [warning], statusEvents: [], occurrenceStatus: "not_completed" }));

    expect(result.warnings).toContainEqual(warning);
    expect(tables.occurrence_status_events).toHaveLength(0);
    expect(tables.occurrences[0]).toMatchObject({ status: "unresolved", completed_at: null, status_marked_at: null });
    expect(mappingRows(tables, "record_type").flat()).toEqual(["behavior", "schedule", "occurrence"]);
  });

  it("requires an accepted merge preview on a merge apply import run", async () => {
    const preview = createMergeApplyPreview();
    const { supabase, tables } = createApplyClient({ importMode: "merge_by_user_approved_plan", dryRunSummary: { valid: true, errorCount: 0 } });

    await expect(applyMerge(supabase, preview)).rejects.toThrow("accepted merge preview");
    expect(tables.behaviorlog_import_runs[0]).toMatchObject({
      status: "failed", failure_message: "BehaviorLog merge import run does not contain an accepted merge preview.",
    });
    expect(tables.behaviors).toHaveLength(0);
  });

  it("refuses merge plans with unresolved conflict actions", async () => {
    const preview = createMergeApplyPreview({ actionOverrides: { behaviors: [
      mergeAction("behavior", "behavior-brush", "conflict_requires_decision", "local-behavior", {
        conflictCodes: ["behavior_identity_mismatch"], reasons: ["User has not accepted a behavior merge decision."] }),
    ] } });
    const { supabase, tables } = mergeClient(preview);

    await expect(applyMerge(supabase, preview)).rejects.toThrow("conflict action");
    expect(tables.behaviorlog_import_runs[0]).toMatchObject({ status: "failed" });
    expect(tables.behaviorlog_import_record_mappings).toHaveLength(0);
    expect(tables.behaviors).toHaveLength(0);
  });

  it("applies an accepted merge create plan append-only, preserves revisions, and is idempotent", async () => {
    const preview = createMergeApplyPreview({ statusEvents: [
      createStatusEventPlan({ externalId: "event-1" }),
      createStatusEventPlan({ externalId: "event-2", previousStatus: "completed", status: "not_completed",
        recordedAtUtc: "2026-06-08T13:20:00Z", effectiveAtUtc: "2026-06-08T13:20:00Z", revisesEventId: "event-1" }),
    ] });
    const { supabase, tables } = mergeClient(preview);

    const result = await applyMerge(supabase, preview);

    expectSyncStale(supabase);
    expect(result.created).toMatchObject({ behaviors: 1, schedules: 1, occurrences: 1, statusEvents: 2, mappings: 5 });
    expect(occurrenceSyncMocks.repairUserOccurrenceReminderGraphBestEffort).toHaveBeenCalledWith(supabase, USER_ID, {
      operation: "behaviorlog_import_merge", now: Temporal.Instant.from(COMPLETED_AT),
    });
    expect(tables.occurrence_status_events).toHaveLength(2);
    expect(tables.occurrence_status_events[1]).toMatchObject({ status: "not_completed", revises_event_id: tables.occurrence_status_events[0].id });
    expect(tables.occurrences[0]).toMatchObject({ status: "not_completed", completed_at: null, status_marked_at: "2026-06-08T13:20:00Z" });
    expect(tables.behavior_definition_events).toEqual([expect.objectContaining({
      behavior_id: tables.behaviors[0].id, recorded_at: "2026-05-01T12:00:00Z", source: "import", reason: "behaviorlog_import",
    })]);
    expect(tables.behavior_configuration_events).toHaveLength(1);

    const rerun = await applyMerge(supabase, preview, RERUN_AT);

    expect(rerun.created).toMatchObject({ behaviors: 0, schedules: 0, occurrences: 0, statusEvents: 0, mappings: 0 });
    expectTableLengths(tables, { behaviors: 1, behavior_definition_events: 1, behavior_configuration_events: 1,
      behavior_schedule_slots: 1, occurrences: 1, occurrence_status_events: 2, behaviorlog_import_record_mappings: 5 });
  });

  it("maps existing behavior, schedule, and occurrence records without overwriting local fields", async () => {
    const preview = createMergeApplyPreview({ actionOverrides: mappedCoreActions() });
    const { supabase, tables } = mergeClient(preview, {
      behaviors: [localBehavior({ title: "Local Brush Title", description: "Keep local description" })],
      behavior_schedule_slots: [localSlot()],
      occurrences: [localOccurrence({ status: "unresolved", completed_at: null, status_marked_at: null, note: "Keep local note" })],
    });

    const result = await applyMerge(supabase, preview);

    expect(result.mapped).toMatchObject({ behaviors: 1, schedules: 1, occurrences: 1 });
    expect(tables.behaviors).toHaveLength(1);
    expect(tables.behaviors[0]).toMatchObject({ title: "Local Brush Title", description: "Keep local description" });
    expect(tables.occurrences[0]).toMatchObject({ note: "Keep local note", status: "completed", completed_at: "2026-06-08T13:05:00Z" });
    expect(mappingRows(tables, "record_type", "external_id", "local_id")).toEqual([
      ["behavior", "behavior-brush", "local-behavior"],
      ["schedule", "schedule-brush", "local-schedule"],
      ["occurrence", "occurrence-1", "local-occurrence"],
      ["status_event", "event-1", "occurrence_status_events-1"],
    ]);
  });

  it("appends a mapped behavior schedule by full graph identity and only once", async () => {
    const preview = createMergeApplyPreview({ actionOverrides: { behaviors: mappedCoreActions().behaviors } });
    preview.plan.schedules[0].recurrence = { type: "weekly_on_weekdays", weekdays: ["monday"] };
    const stamps = { created_at: "2026-06-01T00:00:00Z", updated_at: "2026-06-01T00:00:00Z" };
    const existingSlot = { ...localSlot(), behavior_schedule_id: "local-parent", ...stamps };
    const existingParent = { id: "local-parent", user_id: USER_ID, behavior_id: "local-behavior",
      recurrence_rule: { frequency: "daily", interval: 1 }, sort_order: 2, ...stamps, schedule_slots: [existingSlot] };
    const { supabase, tables } = mergeClient(preview, {
      behaviors: [localBehavior({ category_id: null, title: "Local Brush", description: null, browser_reminder_enabled: true,
        email_reminder_enabled: false, reminder_offset_minutes: 0, archived_at: null, ...stamps, category: null,
        schedules: [existingParent], schedule_slots: [existingSlot] })],
      behavior_schedule_slots: [existingSlot],
    });

    await applyMerge(supabase, preview);

    const scheduleMapping = tables.behaviorlog_import_record_mappings.find((mapping) => mapping.record_type === "schedule");
    expect(scheduleMapping?.local_id).not.toBe("local-schedule");
    expect(tables.behavior_schedule_slots).toHaveLength(2);
    expect(tables.behavior_configuration_events).toEqual([
      expect.objectContaining({ event_kind: "revision", changed_fields: ["schedule_graph"], recorded_at: COMPLETED_AT }),
    ]);

    await applyMerge(supabase, preview, RERUN_AT);

    expect(tables.behavior_schedule_slots).toHaveLength(2);
    expect(tables.behavior_configuration_events).toHaveLength(1);
  });

  it("does not downgrade a high-confidence local explicit status snapshot with a lower-confidence import", async () => {
    const preview = createMergeApplyPreview({
      actionOverrides: mappedCoreActions(),
      statusEvents: [createStatusEventPlan({ externalId: "event-low", status: "not_completed", statusSemantics: "ambiguous_import",
        sourceConfidence: "low", recordedAtUtc: "2026-06-08T13:30:00Z", effectiveAtUtc: "2026-06-08T13:30:00Z" })],
    });
    const { supabase, tables } = mergeClient(preview, {
      behaviors: [localBehavior()],
      behavior_schedule_slots: [localSlot()],
      occurrences: [localOccurrence()],
      occurrence_status_events: [{
        id: "local-high-event", user_id: USER_ID, occurrence_id: "local-occurrence", behavior_id: "local-behavior",
        previous_status: "unresolved", status: "completed", status_semantics: "explicit_user_mark",
        recorded_at: "2026-06-08T13:10:00Z", effective_at: "2026-06-08T13:10:00Z", local_date: "2026-06-08", timezone: TZ,
        source_capture_method: "manual_tap", source_confidence: "high", revises_event_id: null, reason_code: null,
      }],
    });

    const result = await applyMerge(supabase, preview);

    expect(result.created.statusEvents).toBe(1);
    expect(result.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "status_snapshot_protected_by_high_confidence_local_event" }),
    ]));
    expect(tables.occurrence_status_events).toHaveLength(2);
    expect(tables.occurrences[0]).toMatchObject({
      status: "completed", completed_at: "2026-06-08T13:10:00Z", status_marked_at: "2026-06-08T13:10:00Z",
    });
  });

  it("fills an empty occurrence note from an accepted note action without status side effects", async () => {
    const preview = createMergeApplyPreview({
      statusEvents: [],
      notes: [createNotePlan({ externalId: "note-1", bodyMarkdown: " Imported occurrence note. " })],
      actionOverrides: {
        ...mappedCoreActions(),
        statusEvents: [],
        notes: [mergeAction("note", "note-1", "map_to_existing", "local-occurrence", {
          relatedExternalIds: { occurrence: "occurrence-1" },
          metadata: { noteDecision: "fill_empty_occurrence_note", attachedToType: "occurrence", attachedToId: "occurrence-1" },
        })],
      },
    });
    const { supabase, tables } = mergeClient(preview, {
      behaviors: [localBehavior()], behavior_schedule_slots: [localSlot()], occurrences: [localOccurrence({ note: null })],
    });

    const result = await applyMerge(supabase, preview);

    expect(result.created.notes).toBe(1);
    expect(result.mapped.notes).toBe(0);
    expect(result.created.statusEvents).toBe(0);
    expect(tables.occurrence_status_events).toHaveLength(0);
    expect(tables.imported_notes).toEqual(expect.arrayContaining([expect.objectContaining({
      external_id: "note-1", target_type: "occurrence", target_external_id: "occurrence-1", target_local_id: "local-occurrence",
      body_markdown: "Imported occurrence note.", note_role: "user", sensitivity: "high",
    })]));
    expect(tables.occurrences[0]).toMatchObject({
      note: "Imported occurrence note.", status: "completed",
      completed_at: "2026-06-08T13:10:00Z", status_marked_at: "2026-06-08T13:10:00Z",
    });
    expect(tables.behaviorlog_import_record_mappings).toEqual(expect.arrayContaining([
      expect.objectContaining({ record_type: "note", external_id: "note-1", local_id: "imported_notes-1" }),
    ]));
  });

  it("stores behavior, status-event, and review notes as passive imported note rows", async () => {
    const notes = [
      { externalId: "note-behavior", attachedToType: "behavior", attachedToId: "behavior-brush", bodyMarkdown: "Behavior-level imported context.", sensitivity: "medium", localId: "behaviors-1" },
      { externalId: "note-status-event", attachedToType: "status_event", attachedToId: "event-1", bodyMarkdown: "Status-event imported context.", sensitivity: "low", localId: "occurrence_status_events-1" },
      { externalId: "note-review", attachedToType: "review", attachedToId: "review-1", bodyMarkdown: "Review imported context.", sensitivity: "high", localId: null },
    ] as const;
    const { supabase, tables } = createApplyClient();

    const result = await applyCreate(supabase, createApplyPreview({
      notes: notes.map(({ localId: _localId, ...note }) => createNotePlan({ ...note, sourceOriginalId: note.attachedToId })),
    }));

    expect(result.created.notes).toBe(3);
    expect(tables.imported_notes).toEqual(expect.arrayContaining(notes.map((note) => expect.objectContaining({
      external_id: note.externalId, target_type: note.attachedToType, target_external_id: note.attachedToId,
      target_local_id: note.localId, body_markdown: note.bodyMarkdown, sensitivity: note.sensitivity,
    }))));
    expect(tables.behaviorlog_import_record_mappings).toEqual(expect.arrayContaining(notes.map((note, index) =>
      expect.objectContaining({ record_type: "note", external_id: note.externalId, local_id: `imported_notes-${index + 1}` }))));
    expect(tables.occurrences[0]).toMatchObject({ status: "completed" });
    expect(tables.occurrences[0].note).toBeUndefined();
  });

  it("skips unsupported recurrence profiles before product writes", async () => {
    const preview = resolveBehaviorLogImportPreview({ files: brushTeethBundle({ schedule: { recurrence_profile: "other.calendar.v1" } }) });
    const { supabase, tables } = createApplyClient();

    expect(preview.valid).toBe(true);
    expect(preview.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "unsupported_recurrence_profile" })]));
    expect(preview.plan.schedules[0]).toMatchObject({ action: "skip", skipReasons: ["unsupported_recurrence_profile"] });

    const result = await applyCreate(supabase, preview);

    expect(result.created).toMatchObject({ behaviors: 0, schedules: 0, occurrences: 0, statusEvents: 0, mappings: 0 });
    expect(tables.behaviors).toHaveLength(0);
    expect(tables.occurrences).toHaveLength(0);
    expect(result.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
      "unsupported_recurrence_profile", "behavior_without_supported_schedule",
    ]));
  });

  const weekly = { frequency: "weekly", interval: 1, daysOfWeek: ["monday"] };
  const dailyOccurrence = (tables: Record<string, Row[]>) => tables.occurrences.find((row) => row.scheduled_for === "2026-06-01T13:00:00Z");

  it("create-only imports historical Occurrences without activating historical schedules", async () => {
    const preview = resolveBehaviorLogImportPreview({ files: dailyToWeeklyBundleFiles() });
    const { supabase, tables } = createApplyClient();

    expect(preview.valid).toBe(true);
    expect(preview.plan.schedules.map((schedule) => schedule.action)).toEqual(["skip", "create"]);
    expect(preview.plan.occurrences).toEqual(expect.arrayContaining([
      expect.objectContaining({ externalId: "occurrence-daily", action: "create", importWithDetachedScheduleSnapshot: true }),
    ]));

    await applyCreate(supabase, preview);

    expect(tables.behavior_schedules).toHaveLength(1);
    expect(tables.behavior_schedules[0]?.recurrence_rule).toEqual(weekly);
    expect(tables.occurrences).toHaveLength(2);
    expect(dailyOccurrence(tables)).toMatchObject({
      behavior_schedule_slot_id: null, schedule_kind: "exact", schedule_start_time: "09:00", status: "completed", note: "Daily-period note.",
    });
    expect(tables.occurrences.find((row) => row.scheduled_for === "2026-06-08T13:00:00Z")?.behavior_schedule_slot_id).toEqual(expect.any(String));
    expect(tables.occurrence_status_events).toHaveLength(2);
  });

  it("merge imports historical Occurrences without activating historical schedules", async () => {
    const preview = resolveBehaviorLogImportMergePreview({ files: dailyToWeeklyBundleFiles() });
    const { supabase, tables } = mergeClient(preview);

    expect(preview.mergePreview.actions.occurrences.find((action) => action.externalId === "occurrence-daily")?.action).toBe("create_new");

    await applyMerge(supabase, preview);

    expect(tables.behavior_schedules).toHaveLength(1);
    expect(tables.behavior_schedules[0]?.recurrence_rule).toEqual(weekly);
    expect(tables.occurrences).toHaveLength(2);
    expect(dailyOccurrence(tables)).toMatchObject({
      behavior_schedule_slot_id: null, schedule_start_time: "09:00", status: "completed", note: "Daily-period note.",
    });
    expect(tables.occurrence_status_events).toHaveLength(2);
  });

  it.each(["create-only", "merge"])("%s round-trips an archived false-baseline current graph", async (mode) => {
    const files = archivedBaselineBundleFiles();
    let tables: Record<string, Row[]>;
    if (mode === "merge") {
      const preview = resolveBehaviorLogImportMergePreview({ files });
      const client = mergeClient(preview);
      tables = client.tables;
      await applyMerge(client.supabase, preview);
      expect(preview.mergePreview.actions.schedules).toEqual([expect.objectContaining({ action: "create_new" })]);
    } else {
      const preview = resolveBehaviorLogImportPreview({ files });
      const client = createApplyClient();
      tables = client.tables;
      expect(preview.valid).toBe(true);
      expect(preview.plan.schedules).toEqual([expect.objectContaining({ action: "create", cadenceImportRole: "current_configuration" })]);
      await applyCreate(client.supabase, preview);
    }

    expect(tables.behaviors).toEqual([expect.objectContaining({ active: false })]);
    expect(tables.behavior_schedules).toHaveLength(1);
    expect(tables.occurrences).toEqual([expect.objectContaining({ status: "completed", note: "Archived baseline note." })]);
    expect(tables.occurrence_status_events).toHaveLength(1);
  });
});

describe("BehaviorLog imported intervention history", () => {
  it("previews passive storage and redacts or drops sensitive delivery fields", () => {
    const preview = resolveBehaviorLogImportPreview({ files: brushTeethBundle({ interventions: [{
      ...brushTeethRecords().intervention, intervention_id: "intervention-1", delivery_status: "failed", sent_at_utc: null,
      source: { original_id: "delivery-source-1", capture_method: "system_generated", confidence: "high" },
      message_body: "Brush teeth reminder", endpoint: "https://push.example.test/subscription",
      provider_secret: "server-only-secret", recipient_email: "emma@example.com",
      failure_reason: "Provider rejected emma@example.com",
    }] }) });

    expect(preview.valid).toBe(true);
    expect(preview.summary).toMatchObject({ interventionStoredCount: 1, interventionRedactedFieldCount: 1 });
    expect(preview.plan.interventions[0]).toMatchObject({
      externalId: "intervention-1",
      failureReason: "Redacted sensitive delivery detail.",
      storageDecision: {
        decision: "store_passive_history",
        droppedSensitiveFields: expect.arrayContaining(["endpoint", "message_body", "provider_secret", "recipient_email"]),
        redactedFields: ["failure_reason"],
        rawMessageBodyStored: false, rawEndpointStored: false, recipientIdentifiersStored: false,
        reminderDeliverySideEffects: false, providerSideEffects: false,
      },
    });
  });

  it("stores passive intervention history during create-only apply without reminder writes", async () => {
    const { supabase, tables, from } = createApplyClient();

    const result = await applyCreate(supabase, createApplyPreview({
      statusEvents: [], occurrenceStatus: "unresolved", interventions: [createInterventionPlan()],
    }));

    expectSyncStale(supabase);
    expect(result.created.interventions).toBe(1);
    expect(tables.imported_interventions).toEqual([expect.objectContaining({
      user_id: USER_ID, import_run_id: IMPORT_RUN_ID, external_id: "intervention-1",
      behavior_external_id: "behavior-brush", occurrence_external_id: "occurrence-1",
      behavior_id: "behaviors-1", occurrence_id: "occurrences-1", intervention_type: "reminder", channel: "email",
      delivery_status: "failed", scheduled_send_at: "2026-06-08T12:45:00Z", sent_at: null,
      failure_reason: "Redacted sensitive delivery detail.", source_original_id: "delivery-source-1",
      source_capture_method: "system_generated", source_confidence: "high",
      redacted_sensitivity_indicators: expect.objectContaining({
        droppedSensitiveFields: ["message_body"], redactedFields: ["failure_reason"],
        rawMessageBodyStored: false, rawEndpointStored: false, recipientIdentifiersStored: false,
      }),
      metadata: expect.objectContaining({ passiveImportedIntervention: true, reminderDeliverySideEffects: false, providerSideEffects: false }),
    })]);
    expect(tables.behaviorlog_import_record_mappings).toEqual(expect.arrayContaining([
      expect.objectContaining({ record_type: "intervention", external_id: "intervention-1", local_id: "imported_interventions-1" }),
    ]));
    expect(tables.reminder_deliveries).toHaveLength(0);
    expect(from).not.toHaveBeenCalledWith("reminder_deliveries");
  });

  it("applies the same approved merge run idempotently", async () => {
    const preview = createMergeApplyPreview({ statusEvents: [], interventions: [createInterventionPlan()] });
    const { supabase, tables } = mergeClient(preview);

    const first = await applyMerge(supabase, preview);
    const second = await applyMerge(supabase, preview);

    expectSyncStale(supabase);
    expect(first.created.interventions).toBe(1);
    expect(second.created.interventions).toBe(0);
    expect(second.skipped.interventions).toBe(1);
    expect(tables.imported_interventions).toHaveLength(1);
    expect(tables.behaviorlog_import_record_mappings.filter((mapping) => mapping.record_type === "intervention")).toHaveLength(1);
    expect(tables.reminder_deliveries).toHaveLength(0);
  });

  it("defines owner-scoped RLS for imported interventions", () => {
    const migration = readFileSync("supabase/migrations/20260618220226_add_imported_intervention_history.sql", "utf8");

    for (const text of [
      "alter table public.imported_interventions enable row level security",
      "imported_interventions_select_own", "imported_interventions_insert_own",
      "imported_interventions_update_own", "imported_interventions_delete_own",
      "with check ((select auth.uid()) = user_id)",
      "grant select, insert, update, delete\n  on table public.imported_interventions\n  to authenticated, service_role",
    ]) expect(migration).toContain(text);
  });
});

function expectTableLengths(tables: Record<string, Row[]>, lengths: Record<string, number>) {
  expect(Object.fromEntries(Object.keys(lengths).map((table) => [table, tables[table].length]))).toEqual(lengths);
}

function localBehavior(overrides: Row = {}): Row {
  return { id: "local-behavior", user_id: USER_ID, title: "Brush teeth", recurrence_rule: { frequency: "daily", interval: 1 },
    scheduled_time: "09:00", timezone: TZ, active: true, ...overrides };
}

function localSlot(): Row {
  return { id: "local-schedule", user_id: USER_ID, behavior_id: "local-behavior", kind: "exact", preset: null,
    start_time: "09:00", end_time: null, sort_order: 0 };
}

function localOccurrence(overrides: Row = {}): Row {
  return {
    id: "local-occurrence", user_id: USER_ID, behavior_id: "local-behavior", behavior_schedule_slot_id: "local-schedule",
    scheduled_for: "2026-06-08T13:00:00Z", local_date: "2026-06-08", schedule_kind: "exact", schedule_preset: null,
    schedule_start_time: "09:00", schedule_end_time: null, status: "completed",
    completed_at: "2026-06-08T13:10:00Z", status_marked_at: "2026-06-08T13:10:00Z", ...overrides,
  };
}

function mappedCoreActions(): Partial<BehaviorLogImportMergePreview["actions"]> {
  return {
    behaviors: [mergeAction("behavior", "behavior-brush", "map_to_existing", "local-behavior")],
    schedules: [mergeAction("schedule", "schedule-brush", "map_to_existing", "local-schedule", {
      relatedExternalIds: { behavior: "behavior-brush" } })],
    occurrences: [mergeAction("occurrence", "occurrence-1", "map_to_existing", "local-occurrence", {
      relatedExternalIds: { behavior: "behavior-brush", schedule: "schedule-brush" } })],
  };
}

function createApplyPreview(options: {
  warnings?: BehaviorLogImportPreview["warnings"];
  statusEvents?: Plan["statusEvents"];
  notes?: Plan["notes"];
  interventions?: Plan["interventions"];
  occurrenceStatus?: "unresolved" | "completed" | "not_completed";
} = {}): BehaviorLogImportPreview {
  const statusEvents = options.statusEvents ?? [createStatusEventPlan({ externalId: "event-1" })];
  const notes = options.notes ?? [];
  const interventions = options.interventions ?? [];
  const decisions = interventions.map((intervention) => intervention.storageDecision);
  const base = { action: "create" as const, skipReasons: [], sourceConfidence: "high" as const };
  return {
    valid: true,
    summary: {
      schemaVersion: "0.1.0-draft", fileCount: 8, behaviorCount: 1, scheduleCount: 1, occurrenceCount: 1,
      statusEventCount: statusEvents.length, noteCount: notes.length,
      interventionCount: interventions.length, interventionPreviewOnlyCount: interventions.length,
      interventionStoredCount: interventions.length,
      interventionSensitiveFieldDropCount: decisions.reduce((count, decision) => count + decision.droppedSensitiveFields.length, 0),
      interventionRedactedFieldCount: decisions.reduce((count, decision) => count + decision.redactedFields.length, 0),
      interventionCounts: { byChannel: [], byDeliveryStatus: [], byBehavior: [] },
      createCount: 3 + statusEvents.length + notes.length, skipCount: 0, errorCount: 0,
      warningCount: options.warnings?.length ?? 0, conflictCount: 0, unsupportedFieldCount: 0, dayGroups: [],
    },
    errors: [], warnings: options.warnings ?? [], conflicts: [], unsupportedFields: [],
    plan: {
      behaviors: [{ ...base, externalId: "behavior-brush", title: "Brush teeth", category: "hygiene",
        cadenceCategoryName: "Grooming", description: "Night brushing", createdAtUtc: "2026-05-01T12:00:00Z",
        archivedAtUtc: null, cadenceActive: true, cadenceBrowserReminderEnabled: true,
        cadenceEmailReminderEnabled: true, cadenceReminderOffsetMinutes: 60 }],
      schedules: [{ ...base, externalId: "schedule-brush", behaviorExternalId: "behavior-brush",
        recurrenceProfile: "behaviorlog.calendar_simple.v1", recurrence: { type: "daily", interval: 1 }, timezone: TZ,
        localTime: "09:00", windowStartLocal: null, windowEndLocal: null, cadenceScheduleKind: "exact",
        cadenceSchedulePreset: null, activeFromLocalDate: "2026-05-01", activeUntilLocalDate: null }],
      occurrences: [{ ...base, externalId: "occurrence-1", behaviorExternalId: "behavior-brush",
        scheduleExternalId: "schedule-brush", scheduledForUtc: "2026-06-08T13:00:00Z", localDate: "2026-06-08",
        timezone: TZ, localTime: "09:00", generatedAtUtc: "2026-06-08T12:00:00Z",
        currentStatus: options.occurrenceStatus ?? "completed" }],
      statusEvents,
      notes,
      interventions,
    },
  };
}

function createMergeApplyPreview(options: Parameters<typeof createApplyPreview>[0] & {
  actionOverrides?: Partial<BehaviorLogImportMergePreview["actions"]>;
} = {}): BehaviorLogImportMergePreviewResult {
  const basePreview = createApplyPreview(options);
  const actions: BehaviorLogImportMergePreview["actions"] = {
    behaviors: [mergeAction("behavior", "behavior-brush", "create_new", null)],
    schedules: [mergeAction("schedule", "schedule-brush", "create_new", null, { relatedExternalIds: { behavior: "behavior-brush" } })],
    occurrences: [mergeAction("occurrence", "occurrence-1", "create_new", null, {
      relatedExternalIds: { behavior: "behavior-brush", schedule: "schedule-brush" } })],
    statusEvents: basePreview.plan.statusEvents.map((event) => mergeAction("status_event", event.externalId, "create_new", null, {
      relatedExternalIds: { behavior: event.behaviorExternalId, occurrence: event.occurrenceExternalId, revisesEvent: event.revisesEventId } })),
    notes: basePreview.plan.notes.map((note) => mergeAction("note", note.externalId, "create_new", null, {
      relatedExternalIds: { occurrence: note.attachedToType === "occurrence" ? note.attachedToId : null },
      metadata: { noteDecision: "fill_created_occurrence_note", attachedToType: note.attachedToType, attachedToId: note.attachedToId } })),
    interventions: basePreview.plan.interventions.map((intervention) => mergeAction("intervention", intervention.externalId, "create_new", null, {
      relatedExternalIds: { behavior: intervention.behaviorExternalId, occurrence: intervention.occurrenceExternalId },
      metadata: { interventionDecision: "store_passive_history", storageDecision: intervention.storageDecision } })),
    ...options.actionOverrides,
  };
  const all = Object.values(actions).flat();
  const actionCounts: BehaviorLogImportMergePreview["actionCounts"] = { create_new: 0, map_to_existing: 0, skip_existing: 0, conflict_requires_decision: 0 };
  for (const action of all) actionCounts[action.action] += 1;
  return {
    ...basePreview,
    bundleFingerprint: "a".repeat(64),
    localDataFingerprint: "b".repeat(64),
    previewFingerprint: "c".repeat(64),
    mergePreview: {
      mode: "merge_preview",
      privacy: { profiles: ["core"], redactionLevel: "standard_redaction", subjectIdStrategy: "pseudonymous",
        containsNotes: false, containsInterventions: false, containsRawLocation: false, containsHealthData: false,
        containsAiGeneratedContent: false },
      semantics: { jsonlAuthoritative: true, csvIgnoredForMerge: true, statusEventsAuthoritative: true,
        unresolvedIsFailure: false, appendOnlyStatusEvents: true },
      actionCounts,
      conflictCodes: [...new Set(all.flatMap((action) => action.conflictCodes))].sort(),
      conflictCount: all.reduce((count, action) => count + action.conflictCodes.length, 0),
      conflicts: all.flatMap((action) => action.conflictCodes.map((code, index) => ({
        code, reason: action.reasons[index] ?? action.reasons[0] ?? code,
        importedRecordType: action.recordType, importedId: action.externalId, existingId: action.localId,
      }))),
      actions,
    },
  };
}

function createStatusEventPlan(input: Partial<Plan["statusEvents"][number]> & { externalId: string }): Plan["statusEvents"][number] {
  return {
    action: "create", skipReasons: [], occurrenceExternalId: "occurrence-1", behaviorExternalId: "behavior-brush",
    previousStatus: "unresolved", status: "completed", statusSemantics: "explicit_user_mark",
    recordedAtUtc: "2026-06-08T13:10:00Z", effectiveAtUtc: "2026-06-08T13:05:00Z", localDate: "2026-06-08", timezone: TZ,
    sourceCaptureMethod: "manual_tap", sourceConfidence: "high", revisesEventId: null, reasonCode: null,
    ...input,
  };
}

function createNotePlan(input: Partial<Plan["notes"][number]> & { externalId: string }): Plan["notes"][number] {
  return {
    action: "create", skipReasons: [], attachedToType: "occurrence", attachedToId: "occurrence-1",
    bodyMarkdown: "Imported occurrence note.", noteRole: "user", createdAtUtc: "2026-06-08T14:10:00Z", updatedAtUtc: null,
    sensitivity: "high", sourceOriginalId: "occurrence-1", sourceCaptureMethod: "manual_text", sourceConfidence: "high",
    ...input,
  };
}

function createInterventionPlan(): Plan["interventions"][number] {
  return {
    action: "preview_only", previewOnly: true, externalId: "intervention-1", behaviorExternalId: "behavior-brush",
    occurrenceExternalId: "occurrence-1", interventionType: "reminder", channel: "email", deliveryStatus: "failed",
    scheduledSendAtUtc: "2026-06-08T12:45:00Z", sentAtUtc: null, failureReason: "Redacted sensitive delivery detail.",
    sourceOriginalId: "delivery-source-1", sourceCaptureMethod: "system_generated", sourceConfidence: "high",
    storageDecision: {
      decision: "store_passive_history",
      storedFields: ["intervention_id", "behavior_id", "occurrence_id", "channel", "delivery_status",
        "scheduled_send_at_utc", "failure_reason (redacted)"],
      droppedSensitiveFields: ["message_body"], redactedFields: ["failure_reason"],
      rawMessageBodyStored: false, rawEndpointStored: false, recipientIdentifiersStored: false,
      reminderDeliverySideEffects: false, providerSideEffects: false,
    },
  };
}

function mergeAction(
  recordType: BehaviorLogImportMergeRecordAction["recordType"],
  externalId: string,
  action: BehaviorLogImportMergeRecordAction["action"],
  localId: string | null,
  extra: Partial<Pick<BehaviorLogImportMergeRecordAction, "conflictCodes" | "reasons" | "relatedExternalIds" | "metadata">> = {},
): BehaviorLogImportMergeRecordAction {
  return {
    recordType, externalId, action, localId,
    conflictCodes: extra.conflictCodes ?? [],
    reasons: extra.reasons ?? [`Accepted ${action} action for ${recordType} ${externalId}.`],
    relatedExternalIds: extra.relatedExternalIds,
    metadata: extra.metadata,
  };
}

function acceptedMergeDryRunSummary(mergePreview: BehaviorLogImportMergePreview): Row {
  return { valid: true, errorCount: 0, mergePreview };
}
