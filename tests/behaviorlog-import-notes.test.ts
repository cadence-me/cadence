import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { resolveBehaviorLogImportMergePreview, resolveBehaviorLogImportPreview } from "../lib/resolvers/behaviorlog-import.resolver";
import type { BehaviorLogExistingRecords } from "../lib/types/behaviorlog-import";
import { brushTeethBundle, brushTeethExisting, brushTeethRecords, replaceFileContent, brushTeethBundle as behaviorLogFiles, brushTeethExisting as existingRecords, replaceJsonlRecords } from "./helpers/behaviorlog-bundle-builder";
import { behaviorLog03Files } from "./helpers/behaviorlog-03-fixture";
import type { AppSupabaseClient } from "../lib/db/behaviors.repo";
import { createBehaviorLogDayNoteStore } from "../lib/services/behaviorlog-import.service";
import { createStoredZip, readZipEntries } from "../lib/services/zip";
import { createDesktopZip, readDesktopZipEntries } from "../apps/desktop/src/archive";
import { DEFAULT_ZIP_READ_LIMITS } from "../lib/services/zip-format";
import { MAX_BEHAVIORLOG_BUNDLE_BYTES } from "../lib/types/behaviorlog-bundle-ui";
import { capacityExport } from "./helpers/behaviorlog-capacity-fixture";
import { planBehaviorLogImportWrite } from "@cadence/core/services/behaviorlog-import-plan";
import { existingRecords as writePlanExistingRecords } from "@cadence/core/services/behaviorlog-write-plan";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { emptyPortabilitySnapshot, fixtureIds, portabilityApplyRun, richPortabilityFiles, PORTABILITY_NOW } from "./helpers/portability-fixture";

describe("behaviorlog-import-notes", () => {
  type PassiveNote = NonNullable<BehaviorLogExistingRecords["importedNotes"]>[number];
  const passiveNote: PassiveNote = {
    id: "local-passive-note", importRunId: "prior-run", externalId: "original-note-id", targetType: "occurrence",
    targetExternalId: "old-source-occurrence", targetLocalId: "local-occurrence", bodyMarkdown: "Skipped before work.",
    noteRole: "user", sensitivity: "high", sourceOriginalId: "occurrence-1", sourceCaptureMethod: "manual_text",
    sourceConfidence: "high", createdAtUtc: "2026-06-08T13:12:00Z", updatedAtUtc: null,
  };

  /** A Brush teeth bundle with one occurrence note, newline-terminated JSONL. */
  const noteFiles = (note: Record<string, unknown> = {}) => brushTeethBundle({ includeNote: true, note, trailingNewline: true });
  const existingRecords = (occurrenceNote: string | null = null) => brushTeethExisting(occurrenceNote);
  const previewNote = (note: Record<string, unknown> = {}, existing: BehaviorLogExistingRecords = existingRecords()) =>
    resolveBehaviorLogImportMergePreview({ files: noteFiles(note), existing });

  describe("BehaviorLog optional notes import preview", () => {
    it("recognizes a self-exported passive local ID through its mapped attachment", () => {
      const preview = previewNote({ note_id: passiveNote.id }, { ...existingRecords(), importedNotes: [passiveNote] });
      expect(preview.mergePreview.actions.notes[0]).toMatchObject({ action: "map_to_existing", localId: passiveNote.id, conflictCodes: [] });
    });

    it.each<{ name: string; change: Partial<PassiveNote>; code: string }>([
      { name: "target", change: { targetLocalId: "another-occurrence" }, code: "note_attachment_mismatch" },
      { name: "body", change: { bodyMarkdown: "Different note" }, code: "note_body_mismatch" },
      { name: "role", change: { noteRole: "system" }, code: "note_provenance_mismatch" },
      { name: "sensitivity", change: { sensitivity: "restricted" }, code: "note_provenance_mismatch" },
      { name: "source ID", change: { sourceOriginalId: "other-source" }, code: "note_provenance_mismatch" },
      { name: "capture method", change: { sourceCaptureMethod: "inferred" }, code: "note_provenance_mismatch" },
      { name: "confidence", change: { sourceConfidence: "low" }, code: "note_provenance_mismatch" },
      { name: "created timestamp", change: { createdAtUtc: "2026-06-08T13:13:00Z" }, code: "note_provenance_mismatch" },
      { name: "updated timestamp", change: { updatedAtUtc: "2026-06-08T13:14:00Z" }, code: "note_provenance_mismatch" },
    ])("conflicts when a self-exported note ID has different $name", ({ change, code }) => {
      const preview = previewNote({ note_id: passiveNote.id }, { ...existingRecords(), importedNotes: [{ ...passiveNote, ...change }] });
      expect(preview.mergePreview.actions.notes[0]).toMatchObject({ action: "conflict_requires_decision", localId: passiveNote.id });
      expect(preview.mergePreview.actions.notes[0].conflictCodes).toContain(code);
    });

    it("keeps distinct passive note IDs and rejects ambiguous ID claims", () => {
      const existing = { ...existingRecords(), importedNotes: [passiveNote] };
      expect(previewNote({}, existing).mergePreview.actions.notes[0].action).toBe("create_new");
      existing.importedNotes.push({ ...passiveNote, id: "another-note", externalId: passiveNote.id });
      expect(previewNote({ note_id: passiveNote.id }, existing).mergePreview.actions.notes[0].conflictCodes).toContain("note_identity_ambiguous");
    });

    it("plans occurrence-attached notes as fillable only when the local occurrence note is empty", () => {
      const preview = previewNote();

      expect(preview.valid).toBe(true);
      expect(preview.mergePreview.actions.notes[0]).toMatchObject({
        recordType: "note", externalId: "note-1", action: "create_new", localId: null, conflictCodes: [],
        relatedExternalIds: { occurrence: "occurrence-1" },
        metadata: {
          noteDecision: "fill_empty_occurrence_note", noteStorageDecision: "create_imported_note_record",
          targetLocalId: "local-occurrence", attachedToType: "occurrence", attachedToId: "occurrence-1",
          noteRole: "user", sensitivity: "high", sourceCaptureMethod: "manual_text", sourceConfidence: "high",
        },
      });
    });

    it("requires a user decision when an imported note differs from an existing occurrence note", () => {
      const preview = previewNote({}, existingRecords("Keep this local note."));

      expect(preview.mergePreview.actions.notes[0]).toMatchObject({
        recordType: "note", externalId: "note-1", action: "create_new", localId: null, conflictCodes: [],
        metadata: { noteDecision: "requires_explicit_note_replace_decision", noteStorageDecision: "create_imported_note_record",
          targetLocalId: "local-occurrence" },
      });
      expect(preview.mergePreview.conflictCodes).not.toContain("occurrence_note_conflict");
    });

    it("stores behavior-attached notes passively and skips AI-generated notes without product side effects", () => {
      const behaviorNotePreview = previewNote({ attached_to_type: "behavior", attached_to_id: "behavior-brush", sensitivity: "restricted" });
      const aiNotePreview = previewNote({ note_role: "ai_generated", sensitivity: "medium" });

      expect(behaviorNotePreview.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "restricted_note_present" })]));
      expect(behaviorNotePreview.plan.notes[0]).toMatchObject({ action: "create", skipReasons: [], sensitivity: "restricted" });
      expect(behaviorNotePreview.mergePreview.actions.notes[0]).toMatchObject({
        action: "create_new", localId: null,
        metadata: { noteDecision: "create_imported_note_record", noteStorageDecision: "create_imported_note_record",
          targetLocalId: "local-behavior", attachedToType: "behavior" },
      });
      expect(aiNotePreview.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "ai_generated_note_skipped" })]));
      expect(aiNotePreview.plan.notes[0]).toMatchObject({ action: "skip", skipReasons: ["ai_generated_note"] });
      expect(aiNotePreview.mergePreview.actions.notes[0]).toMatchObject({
        action: "skip_existing", localId: null, metadata: { noteDecision: "skip_unsupported_note", noteRole: "ai_generated" },
      });
    });

    it.each([
      { attached_to_type: "status_event", attached_to_id: "event-1", sensitivity: "medium", targetLocalId: "local-event" },
      { attached_to_type: "review", attached_to_id: "review-1", sensitivity: "low", targetLocalId: null },
    ])("stores status-event and review notes as passive imported note records ($attached_to_type)", ({ targetLocalId, ...note }) => {
      expect(previewNote(note).mergePreview.actions.notes[0]).toMatchObject({
        action: "create_new", localId: null,
        metadata: { noteDecision: "create_imported_note_record", noteStorageDecision: "create_imported_note_record",
          targetLocalId, attachedToType: note.attached_to_type },
      });
    });

    const storedNote: PassiveNote = { ...passiveNote, id: "local-imported-note", importRunId: "prior-import-run",
      externalId: "note-1", targetExternalId: "occurrence-1" };

    it("maps notes to existing imported note rows when they were already stored", () => {
      const preview = previewNote({}, { ...existingRecords(), importedNotes: [storedNote] });

      expect(preview.mergePreview.actions.notes[0]).toMatchObject({
        recordType: "note", externalId: "note-1", action: "map_to_existing", localId: "local-imported-note",
        metadata: { noteDecision: "already_imported_note_record", noteStorageDecision: "existing_imported_note_record" },
      });
    });

    it("refuses to map a reused note id to different content or attachment", () => {
      const existingNote: PassiveNote = { ...storedNote, targetType: "behavior", targetExternalId: "behavior-brush",
        targetLocalId: "local-behavior", bodyMarkdown: "Different content." };
      const preview = previewNote({}, { ...existingRecords(), importedNotes: [existingNote],
        mappings: [{ recordType: "note", externalId: "note-1", localId: existingNote.id }] });

      expect(preview.mergePreview.actions.notes[0]).toMatchObject({
        action: "conflict_requires_decision", localId: "local-imported-note", conflictCodes: ["note_attachment_mismatch", "note_body_mismatch"],
      });
    });

    it("rejects unsupported note target types before planning note imports", () => {
      const preview = previewNote({ attached_to_type: "measurement" });

      expect(preview.valid).toBe(false);
      expect(preview.errors).toEqual(expect.arrayContaining([expect.objectContaining({ code: "note_target_type_invalid" })]));
      expect(preview.plan.notes).toHaveLength(0);
    });

    it("surfaces note privacy warnings and keeps notes out of status merge actions", () => {
      const preview = previewNote();

      expect(preview.warnings).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: "high_sensitivity_note_present", file: "data/notes.jsonl" }),
      ]));
      expect(preview.mergePreview.privacy).toMatchObject({ containsNotes: true, containsAiGeneratedContent: false });
      expect(preview.mergePreview.actions.statusEvents[0]).toMatchObject({
        recordType: "status_event", externalId: "event-1", action: "skip_existing", localId: "local-event",
      });
    });

    it("keeps imported notes user-owned with RLS policies", () => {
      const migration = readFileSync("supabase/migrations/20260618120000_add_imported_notes.sql", "utf8");

      for (const text of [
        "alter table public.imported_notes enable row level security",
        "create policy imported_notes_select_own", "create policy imported_notes_insert_own",
        "create policy imported_notes_update_own", "create policy imported_notes_delete_own",
        "using ((select auth.uid()) = user_id)", "with check ((select auth.uid()) = user_id)",
      ]) expect(migration).toContain(text);
    });
  });
});

describe("behaviorlog-import-interventions", () => {
  type PassiveIntervention = NonNullable<BehaviorLogExistingRecords["importedInterventions"]>[number];
  const passiveIntervention: PassiveIntervention = {
    id: "local-passive-intervention", importRunId: "prior-run", externalId: "old-source-intervention",
    behaviorExternalId: "old-source-behavior", occurrenceExternalId: "old-source-occurrence",
    behaviorId: "local-behavior", occurrenceId: "local-occurrence", interventionType: "reminder", channel: "email",
    deliveryStatus: "sent", scheduledSendAtUtc: "2026-06-08T12:45:00Z", sentAtUtc: "2026-06-08T12:46:00Z",
    failureReason: null, sourceOriginalId: "delivery-1", sourceCaptureMethod: "system_generated", sourceConfidence: "high",
  };

  describe("BehaviorLog Intervention Profile import preview", () => {
    it("recognizes a self-exported passive intervention local ID through mapped parents", () => {
      const preview = resolveBehaviorLogImportMergePreview({
        files: behaviorLogFiles({ interventions: [interventionRecord({ intervention_id: passiveIntervention.id })] }),
        existing: interventionExisting([passiveIntervention]),
      });
      expect(preview.mergePreview.actions.interventions[0]).toMatchObject({ action: "map_to_existing", localId: passiveIntervention.id, conflictCodes: [] });
    });

    it.each<{ name: string; change: Partial<PassiveIntervention> }>([
      { name: "behavior", change: { behaviorId: "other-behavior" } },
      { name: "occurrence", change: { occurrenceId: "other-occurrence" } },
      { name: "type", change: { interventionType: "prompt" } },
      { name: "channel", change: { channel: "other" } },
      { name: "status", change: { deliveryStatus: "delivered" } },
      { name: "planned timestamp", change: { scheduledSendAtUtc: "2026-06-08T12:44:00Z" } },
      { name: "sent timestamp", change: { sentAtUtc: null } },
      { name: "failure reason", change: { failureReason: "delivery_failed" } },
      { name: "source ID", change: { sourceOriginalId: "different-source" } },
      { name: "capture method", change: { sourceCaptureMethod: "inferred" } },
      { name: "confidence", change: { sourceConfidence: "low" } },
    ])("conflicts on changed passive $name even with an explicit existing mapping", ({ change }) => {
      const existing = interventionExisting([{ ...passiveIntervention, ...change }]);
      existing.mappings = [{ recordType: "intervention", externalId: "delivery-1", localId: passiveIntervention.id }];
      const preview = resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles(), existing });
      expect(preview.mergePreview.actions.interventions[0]).toMatchObject({ action: "conflict_requires_decision",
        localId: passiveIntervention.id, conflictCodes: ["intervention_identity_mismatch"] });
    });

    it("keeps distinct passive intervention IDs and rejects missing or ambiguous mapping targets", () => {
      const existing = interventionExisting([passiveIntervention]);
      expect(resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles(), existing }).mergePreview.actions.interventions[0].action).toBe("create_new");
      existing.mappings = [{ recordType: "intervention", externalId: "delivery-1", localId: "missing-record" }];
      expect(resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles(), existing }).mergePreview.actions.interventions[0].conflictCodes).toContain("intervention_mapped_record_missing");
      existing.mappings = [];
      existing.importedInterventions!.push({ ...passiveIntervention, id: "another-record", externalId: passiveIntervention.id });
      const ambiguous = resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles({ interventions: [interventionRecord({ intervention_id: passiveIntervention.id })] }), existing });
      expect(ambiguous.mergePreview.actions.interventions[0].conflictCodes).toContain("intervention_identity_ambiguous");
    });

    it("accepts its own native observation as passive 0.3 history without changing current cue policy", () => {
      const files = behaviorLog03Files();
      const preview = resolveBehaviorLogImportPreview({ files, reminderChannel: "other" });
      expect(preview.errors).toEqual([]);
      expect(preview.plan.interventions).toEqual([expect.objectContaining({ channel: "other", deliveryStatus: "delivered",
        storageDecision: expect.objectContaining({ reminderDeliverySideEffects: false, providerSideEffects: false }) })]);
      expect(preview.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "portability_loss", file: "data/interventions.jsonl" })]));
      expect(preview.plan.interventionRules).toEqual(expect.arrayContaining([expect.objectContaining({ channel: "browser_push", action: "create" })]));
      const web = resolveBehaviorLogImportPreview({ files });
      expect(web.errors).toEqual([]);
      expect(web.plan.interventionRules?.filter((rule) => rule.channel === "other").every((rule) => rule.action === "skip")).toBe(true);
    });

    it.each(["sms", "mobile_push", "in_app", "calendar_notification", "voice_assistant", "webhook", "other", "none"])(
      "preserves passive %s observations and all canonical delivery states", (channel) => {
        const statuses = ["planned", "sent", "delivered", "failed", "cancelled", "suppressed", "unknown"];
        const preview = resolveBehaviorLogImportPreview({ files: behaviorLogFiles({ schemaVersion: "0.3.0-draft",
          interventions: statuses.map((delivery_status, index) => canonicalInterventionRecord({ intervention_id: `passive-${index}`, channel, delivery_status })) }) });
        expect(preview.errors).toEqual([]);
        expect(preview.plan.interventions.map((row) => [row.channel, row.deliveryStatus]))
          .toEqual(statuses.map((status) => [channel, status === "planned" ? "pending" : status]));
      });

    it("previews valid interventions by channel, delivery status, and linked behavior", () => {
      const preview = resolveBehaviorLogImportPreview({ files: behaviorLogFiles({ interventions: [
        interventionRecord({ intervention_id: "delivery-email-sent", channel: "email", delivery_status: "sent" }),
        interventionRecord({ intervention_id: "delivery-browser-pending", channel: "browser_push", delivery_status: "pending", sent_at_utc: null }),
      ] }) });

      expect(preview.valid).toBe(true);
      expect(preview.summary).toMatchObject({
        interventionCount: 2, interventionPreviewOnlyCount: 2, interventionStoredCount: 2, interventionSensitiveFieldDropCount: 0,
        interventionRedactedFieldCount: 0, createCount: 4, skipCount: 0, errorCount: 0,
      });
      expect(preview.summary.interventionCounts).toEqual({
        byChannel: [{ value: "browser_push", count: 1 }, { value: "email", count: 1 }],
        byDeliveryStatus: [{ value: "pending", count: 1 }, { value: "sent", count: 1 }],
        byBehavior: [{ behaviorExternalId: "behavior-brush", behaviorTitle: "Brush teeth", count: 2 }],
      });
      expect(preview.plan.interventions).toEqual([
        expect.objectContaining({
          action: "preview_only", previewOnly: true, externalId: "delivery-email-sent", behaviorExternalId: "behavior-brush",
          occurrenceExternalId: "occurrence-1", channel: "email", deliveryStatus: "sent",
          storageDecision: expect.objectContaining({ decision: "store_passive_history", rawMessageBodyStored: false,
            rawEndpointStored: false, reminderDeliverySideEffects: false, providerSideEffects: false }),
        }),
        expect.objectContaining({ action: "preview_only", previewOnly: true, externalId: "delivery-browser-pending",
          channel: "browser_push", deliveryStatus: "pending" }),
      ]);
    });

    it("normalizes canonical 0.2 planned interventions for passive storage", () => {
      const preview = resolveBehaviorLogImportPreview({ files: behaviorLogFiles({ schemaVersion: "0.2.0-draft", interventions: [canonicalInterventionRecord()] }) });

      expect(preview.valid, JSON.stringify(preview.errors, null, 2)).toBe(true);
      expect(preview.unsupportedFields).toEqual([]);
      expect(preview.plan.interventions).toEqual([expect.objectContaining({
        externalId: "delivery-1", deliveryStatus: "pending", scheduledSendAtUtc: "2026-06-08T12:45:00Z",
        storageDecision: expect.objectContaining({ storedFields: expect.arrayContaining(["planned_for_utc"]) }),
      })]);
    });

    it("rejects legacy pending status in a 0.2 intervention", () => {
      const preview = resolveBehaviorLogImportPreview({ files: behaviorLogFiles({ schemaVersion: "0.2.0-draft",
        interventions: [canonicalInterventionRecord({ delivery_status: "pending" })] }) });

      expect(preview.valid).toBe(false);
      expect(preview.plan.interventions).toHaveLength(0);
      expect(preview.errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: "intervention_delivery_status_invalid", message: expect.stringContaining("pending") }),
      ]));
    });

    it("reports intervention manifest hash mismatches and JSONL parse errors", () => {
      const files = replaceFileContent(behaviorLogFiles(), "data/interventions.jsonl", '{"record_type":"intervention"\n', { updateManifestHash: false });
      const preview = resolveBehaviorLogImportPreview({ files });

      expect(preview.valid).toBe(false);
      expect(preview.errors).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: "manifest_hash_mismatch", path: "data/interventions.jsonl" }),
        expect.objectContaining({ code: "jsonl_parse_error", file: "data/interventions.jsonl", row: 1 }),
      ]));
    });

    it.each([
      { name: "rejects interventions with missing behavior or occurrence references", noPlan: false,
        record: { intervention_id: "delivery-missing-parents", behavior_id: "missing-behavior", occurrence_id: "missing-occurrence" },
        codes: ["intervention_behavior_missing", "intervention_occurrence_missing"] },
      { name: "rejects unsupported intervention channels and delivery statuses", noPlan: true,
        record: { channel: "sms", delivery_status: "queued" },
        codes: ["intervention_channel_invalid", "intervention_delivery_status_invalid"] },
    ])("$name", ({ record, codes, noPlan }) => {
      const preview = resolveBehaviorLogImportPreview({ files: behaviorLogFiles({ interventions: [interventionRecord(record)] }) });

      expect(preview.valid).toBe(false);
      if (noPlan) expect(preview.plan.interventions).toHaveLength(0);
      expect(preview.errors).toEqual(expect.arrayContaining(codes.map((code) => expect.objectContaining({ code, file: "data/interventions.jsonl" }))));
    });

    it("warns when intervention records contain sensitive delivery payload fields", () => {
      const preview = resolveBehaviorLogImportPreview({ files: behaviorLogFiles({ interventions: [interventionRecord({
        message_body: "Brush teeth reminder", endpoint: "https://push.example.test/subscription",
        provider_message_id: "provider-secret-message-id", subscription_keys: { p256dh: "secret-key", auth: "auth-key" },
        extensions: { vendor: { recipient_email: "emma@example.com" } },
      })] }) });

      expect(preview.valid).toBe(true);
      expect(preview.warnings).toEqual(expect.arrayContaining([expect.objectContaining({
        code: "intervention_sensitive_payload_present", file: "data/interventions.jsonl", row: 1, message: expect.stringContaining("message_body"),
      })]));
      for (const field of ["endpoint", "provider_message_id", "subscription_keys", "extensions.vendor.recipient_email"]) {
        expect(preview.warnings[0]?.message).toEqual(expect.stringContaining(field));
      }
      expect(preview.plan.interventions[0]?.storageDecision).toMatchObject({
        decision: "store_passive_history",
        droppedSensitiveFields: expect.arrayContaining(["endpoint", "message_body", "provider_message_id", "subscription_keys",
          "subscription_keys.auth", "subscription_keys.p256dh", "extensions.vendor.recipient_email"]),
        rawMessageBodyStored: false, rawEndpointStored: false, recipientIdentifiersStored: false,
      });
      expect(preview.summary).toMatchObject({ interventionStoredCount: 1, interventionSensitiveFieldDropCount: 7 });
    });

    it("plans passive intervention history without CSV or reminder write actions", () => {
      const files = behaviorLogFiles();
      const preview = resolveBehaviorLogImportMergePreview({ files });

      expect(files.some((file) => file.path === "csv/interventions.csv")).toBe(false);
      expect(preview.plan.interventions).toEqual([expect.objectContaining({ action: "preview_only", previewOnly: true })]);
      expect(preview.mergePreview.actions.interventions).toEqual([expect.objectContaining({
        recordType: "intervention", externalId: "delivery-1", action: "create_new", localId: null,
        metadata: expect.objectContaining({
          interventionDecision: "store_passive_history",
          storageDecision: expect.objectContaining({ reminderDeliverySideEffects: false, providerSideEffects: false }),
        }),
      })]);
      expect(preview.mergePreview.actions.interventions[0]?.reasons[0]).toContain("passive imported intervention history");
      expect(preview.mergePreview.actionCounts).toMatchObject({ create_new: 5, skip_existing: 0 });
    });
  });

  function interventionExisting(importedInterventions: PassiveIntervention[]): BehaviorLogExistingRecords {
    return {
      behaviors: [{ id: "local-behavior", title: "Brush teeth", category: "Grooming", active: true, archivedAt: null, sourceOriginalId: "behavior-brush" }],
      schedules: [{ id: "local-schedule", behaviorId: "local-behavior", recurrenceProfile: "behaviorlog.calendar_simple.v1", recurrence: { type: "daily", interval: 1 },
        timezone: "America/New_York", localTime: "09:00", windowStartLocal: null, windowEndLocal: null, cadenceScheduleKind: "exact", cadenceSchedulePreset: null,
        activeFromLocalDate: "2026-05-01", activeUntilLocalDate: null }],
      occurrences: [{ id: "local-occurrence", behaviorId: "local-behavior", scheduleId: "local-schedule", scheduledForUtc: "2026-06-08T13:00:00Z",
        localDate: "2026-06-08", timezone: "America/New_York", status: "unresolved" }],
      importedInterventions,
    };
  }

  const source = (original_id: string, capture_method = "system_generated") => ({ original_id, capture_method, confidence: "high" });

  /** The Brush teeth bundle with an Intervention Profile file (one sent email reminder by default). */
  function behaviorLogFiles(input: {
    interventions?: Array<Record<string, unknown>>;
    schemaVersion?: "0.1.0-draft" | "0.2.0-draft" | "0.3.0-draft";
  } = {}) {
    return brushTeethBundle({
      behavior: { source: source("behavior-brush") },
      schedule: { source: source("slot-brush") },
      occurrence: { source: source("occurrence-1") },
      statusEvent: { effective_at_utc: "2026-06-08T13:10:00Z", source: source("event-1", "manual_tap") },
      interventions: input.interventions ?? [interventionRecord()],
      schemaVersion: input.schemaVersion,
      profiles: ["core", input.schemaVersion === "0.2.0-draft" ? "intervention" : "interventions"],
    });
  }

  function interventionRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return { ...brushTeethRecords().intervention, ...overrides };
  }

  /** A 0.2+ intervention: `planned_for_utc` instead of `scheduled_send_at_utc`, still planned. */
  function canonicalInterventionRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const { scheduled_send_at_utc: plannedFor, ...record } = brushTeethRecords().intervention;
    return { ...record, planned_for_utc: plannedFor, sent_at_utc: null, delivery_status: "planned", ...overrides };
  }
});

const cadenceExtension = (overrides: Record<string, unknown>) => ({ "app.cadence": {
  category_name: "Grooming", active: true, browser_reminder_enabled: true, email_reminder_enabled: false,
  reminder_offset_minutes: 0, ...overrides } });

describe("resolveBehaviorLogImportMergePreview", () => {
  it("rejects occurrence dates that disagree with the instant and timezone", () => {
    const preview = resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles({ occurrence: { local_date: "2026-06-07" } }) });

    expect(preview.valid).toBe(false);
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "occurrence_local_date_mismatch", file: "data/occurrences.jsonl", row: 1 }),
    ]));
  });

  it("rejects an occurrence that references another behavior's schedule", () => {
    const files = replaceJsonlRecords(
      behaviorLogFiles({ occurrence: { behavior_id: "behavior-other" }, statusEvent: { behavior_id: "behavior-other" } }),
      "data/behaviors.jsonl",
      ([behavior]) => [behavior, { ...behavior, behavior_id: "behavior-other", title: "Other" }],
    );
    const preview = resolveBehaviorLogImportMergePreview({ files });

    expect(preview.valid).toBe(false);
    expect(preview.errors).toEqual(expect.arrayContaining([expect.objectContaining({ code: "occurrence_schedule_behavior_mismatch" })]));
  });

  it("rejects duplicate intervention ids", () => {
    const { intervention } = brushTeethRecords();
    const preview = resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles({ interventions: [intervention, intervention] }) });

    expect(preview.valid).toBe(false);
    expect(preview.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "duplicate_imported_id", file: "data/interventions.jsonl" }),
    ]));
  });

  it("plans create_new actions for records without local matches and previews optional records", () => {
    const preview = resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles({ includeNote: true, includeIntervention: true }) });

    expect(preview.valid).toBe(true);
    expect(preview.mergePreview.semantics).toEqual({ jsonlAuthoritative: true, csvIgnoredForMerge: true,
      statusEventsAuthoritative: true, unresolvedIsFailure: false, appendOnlyStatusEvents: true });
    expect(preview.mergePreview.privacy).toMatchObject({
      profiles: ["core", "notes", "interventions"], redactionLevel: "standard_redaction", subjectIdStrategy: "pseudonymous",
      containsNotes: true, containsInterventions: true, containsRawLocation: false, containsHealthData: false,
      containsAiGeneratedContent: false,
    });
    expect(preview.mergePreview.actionCounts).toMatchObject({ create_new: 6, map_to_existing: 0, skip_existing: 0, conflict_requires_decision: 0 });
    expect(preview.mergePreview.actions.behaviors[0]).toMatchObject({ recordType: "behavior", externalId: "behavior-brush", action: "create_new" });
    expect(preview.mergePreview.actions.statusEvents[0].reasons[0]).toContain("status_events.jsonl remains authoritative");
    expect(preview.mergePreview.actions.notes[0]).toMatchObject({
      recordType: "note", externalId: "note-1", action: "create_new",
      metadata: { noteDecision: "fill_created_occurrence_note", sensitivity: "high", sourceCaptureMethod: "manual_text", sourceConfidence: "high" },
    });
    expect(preview.mergePreview.actions.interventions[0]).toMatchObject({
      recordType: "intervention", externalId: "delivery-1", action: "create_new",
      metadata: expect.objectContaining({
        interventionDecision: "store_passive_history",
        storageDecision: expect.objectContaining({ reminderDeliverySideEffects: false, providerSideEffects: false }),
      }),
    });
    expect(preview.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "high_sensitivity_note_present", file: "data/notes.jsonl" }),
    ]));
  });

  it("maps existing behavior, schedule, occurrence records and skips duplicate status events", () => {
    const preview = resolveBehaviorLogImportMergePreview({ files: behaviorLogFiles(), existing: existingRecords() });
    const { actions } = preview.mergePreview;

    expect(preview.valid).toBe(true);
    expect(preview.mergePreview.actionCounts).toMatchObject({ create_new: 0, map_to_existing: 3, skip_existing: 1, conflict_requires_decision: 0 });
    expect(actions.behaviors[0]).toMatchObject({ action: "map_to_existing", localId: "local-behavior" });
    expect(actions.behaviors[0].reasons).toEqual(["Behavior behavior-brush shares source original id source-behavior."]);
    expect(actions.schedules[0]).toMatchObject({ action: "map_to_existing", localId: "local-schedule" });
    expect(actions.occurrences[0]).toMatchObject({ action: "map_to_existing", localId: "local-occurrence" });
    expect(actions.statusEvents[0]).toMatchObject({ action: "skip_existing", localId: "local-event" });
  });

  it("maps an immediately re-imported Cadence bundle by its canonical category", () => {
    const records = existingRecords();
    Object.assign(records.behaviors[0], { category: "hygiene", cadenceCategoryName: "Grooming" });
    const mappings = ([["behavior", "behavior-brush", "local-behavior"], ["schedule", "schedule-brush", "local-schedule"],
      ["occurrence", "occurrence-1", "local-occurrence"], ["status_event", "event-1", "local-event"]] as const)
      .map(([recordType, externalId, localId]) => ({ recordType, externalId, localId }));

    const preview = resolveBehaviorLogImportMergePreview({
      files: behaviorLogFiles({ behavior: { category: "hygiene" } }),
      existing: { ...records, mappings },
    });

    expect(preview.valid).toBe(true);
    expect(preview.mergePreview.conflictCount).toBe(0);
    expect(preview.mergePreview.actions.behaviors[0]).toMatchObject({ action: "map_to_existing", localId: "local-behavior", conflictCodes: [] });
    expect(preview.mergePreview.actionCounts).toEqual({ create_new: 0, map_to_existing: 3, skip_existing: 1, conflict_requires_decision: 0 });
  });

  it("keeps distinct Cadence display categories separate when the canonical category matches", () => {
    const records = existingRecords();
    Object.assign(records.behaviors[0], { category: "health_wellness", cadenceCategoryName: "Measurements" });

    const preview = resolveBehaviorLogImportMergePreview({
      files: behaviorLogFiles({ behavior: { category: "health_wellness", extensions: cadenceExtension({ category_name: "Medical" }) } }),
      existing: records,
    });

    expect(preview.mergePreview.actions.behaviors[0]).toMatchObject({
      action: "conflict_requires_decision", localId: "local-behavior", conflictCodes: ["behavior_identity_mismatch"],
    });
  });

  it("emits stable conflict codes and human-readable reasons", () => {
    const reason = "Behavior behavior-brush archive state differs from local behavior local-behavior.";
    const preview = resolveBehaviorLogImportMergePreview({
      files: behaviorLogFiles({ behavior: { extensions: cadenceExtension({ active: false }) } }),
      existing: { behaviors: [{ id: "local-behavior", title: "Brush teeth", category: "Grooming", active: false,
        archivedAt: "2026-06-01T12:00:00Z", sourceOriginalId: "source-behavior" }] },
    });

    expect(preview.mergePreview.actions.behaviors[0]).toEqual({
      recordType: "behavior", externalId: "behavior-brush", action: "conflict_requires_decision", localId: "local-behavior",
      conflictCodes: ["behavior_archive_state_mismatch"], reasons: [reason],
    });
    expect(preview.mergePreview.conflicts[0]).toEqual({
      code: "behavior_archive_state_mismatch", reason, importedRecordType: "behavior", importedId: "behavior-brush",
      existingId: "local-behavior", localDate: undefined, timezone: undefined,
    });
    expect(preview.mergePreview.conflictCodes).toEqual([
      "behavior_archive_state_mismatch", "occurrence_parent_mapping_unresolved",
      "schedule_parent_behavior_conflict", "status_event_parent_mapping_unresolved",
    ]);
    expect(preview.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "behavior_active_extension_ignored" })]));
  });

  it("keeps status_events.jsonl authoritative over occurrence current_status snapshots", () => {
    const preview = resolveBehaviorLogImportMergePreview({
      files: behaviorLogFiles({ occurrence: { current_status: "not_completed" }, statusEvent: { status: "completed" } }),
      existing: { ...existingRecords(), statusEvents: [] },
    });

    expect(preview.warnings).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "snapshot_status_differs_from_history", file: "data/occurrences.jsonl" }),
    ]));
    expect(preview.mergePreview.actions.occurrences[0]).toMatchObject({ action: "map_to_existing", localId: "local-occurrence", conflictCodes: [] });
    expect(preview.mergePreview.actions.statusEvents[0]).toMatchObject({ action: "create_new", conflictCodes: [] });
    expect(preview.mergePreview.conflictCodes).toEqual([]);
  });
});

type Row = { id: string; user_id: string; local_date: string; note: string | null; revision: number; created_at: string; updated_at: string };

/** Fake PostgREST client that caps every response at 1,000 rows, like hosted max_rows. */
function pagedClient(rows: Row[]) {
  const ranges: [number, number][] = [];
  const query = {
    select: () => query,
    eq: () => query,
    gte: () => query,
    lte: () => query,
    order: () => query,
    range: async (from: number, to: number) => {
      ranges.push([from, to]);
      return { data: rows.slice(from, Math.min(to + 1, from + 1_000)), error: null };
    },
  };
  return { client: { from: () => query } as unknown as AppSupabaseClient, ranges };
}

describe("BehaviorLog day-note store on web", () => {
  it("reads saved day notes past the 1,000-row page limit", async () => {
    const rows: Row[] = Array.from({ length: 1_205 }, (_, index) => {
      const date = new Date(Date.UTC(2020, 0, 1 + index)).toISOString().slice(0, 10);
      return { id: `note-${String(index).padStart(5, "0")}`, user_id: "user-1", local_date: date, note: `Note ${index}`, revision: 1, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" };
    });
    const { client, ranges } = pagedClient(rows);

    const listed = await createBehaviorLogDayNoteStore(client, "user-1").listDayNotes({ from: "2020-01-01", to: "2099-12-31" });

    expect(listed).toHaveLength(1_205);
    expect(listed.at(-1)?.note).toBe("Note 1204");
    expect(ranges.length).toBeGreaterThan(1);
  });

  it("returns only the requested dates", async () => {
    const { client } = pagedClient([
      { id: "a", user_id: "user-1", local_date: "2026-06-06", note: "Before", revision: 1, created_at: "x", updated_at: "x" },
      { id: "b", user_id: "user-1", local_date: "2026-06-07", note: "Inside", revision: 1, created_at: "x", updated_at: "x" },
      { id: "c", user_id: "user-1", local_date: "2026-06-09", note: "After", revision: 1, created_at: "x", updated_at: "x" },
    ]);
    const listed = await createBehaviorLogDayNoteStore(client, "user-1").listDayNotes({ from: "2026-06-07", to: "2026-06-08" });
    expect(listed.map((row) => row.note)).toEqual(["Inside"]);
  });
});

describe("multi-year BehaviorLog capacity", () => {
  it("keeps a maximum-sized base64 apply form within the configured web request ceiling", async () => {
    expect(DEFAULT_ZIP_READ_LIMITS.maxArchiveBytes).toBe(MAX_BEHAVIORLOG_BUNDLE_BYTES);
    const form = new FormData();
    form.set("bundle_payload", Buffer.alloc(MAX_BEHAVIORLOG_BUNDLE_BYTES).toString("base64"));
    for (const field of ["preview_fingerprint", "local_data_fingerprint", "bundle_fingerprint", "archive_fingerprint", "restore_preview_run_id", "import_preview_run_id"]) form.set(field, "a".repeat(64));
    form.set("upload_file_name", "all-time.behaviorlog.zip"); form.set("confirm_restore_text", "RESTORE");
    const body = await new Request("http://localhost", { method: "POST", body: form }).arrayBuffer();
    expect(body.byteLength).toBeLessThan(4.25 * 1024 * 1024);
    expect(body.byteLength).toBeLessThan(4_500_000);
  });

  it("exports five years through both ZIP adapters and preserves complete metadata", () => {
    const files = capacityExport().behaviorLog.files;
    const webEntries = readZipEntries(createStoredZip(files));
    // The desktop adapter must decode the same entries as the web adapter, so one preview covers both.
    expect(readDesktopZipEntries(createDesktopZip(files))).toEqual(webEntries);

    const preview = resolveBehaviorLogImportPreview({ files: webEntries });
    expect(preview.errors).toEqual([]);
    expect(preview.valid).toBe(true);
    expect(preview.plan.occurrences).toHaveLength(7304);
    expect(preview.portability?.occurrences).toHaveLength(7304);
    expect(preview.portability?.configurationEvents).toHaveLength(20);
    expect(Buffer.byteLength(JSON.stringify(preview.portability))).toBeGreaterThan(256 * 1024);
  }, 60_000);
});

function snapshot(files = richPortabilityFiles()): PortabilitySnapshot {
  const empty = emptyPortabilitySnapshot();
  const preview = resolveBehaviorLogImportMergePreview({ files, existing: writePlanExistingRecords(empty) });
  const plan = planBehaviorLogImportWrite({ snapshot: empty, applyRun: portabilityApplyRun(), now: PORTABILITY_NOW,
    newId: fixtureIds(), preview, mode: "merge_by_user_approved_plan", interventionRulesPresent: true });
  return { ...empty, graphs: plan.graphWrites.map(({ graph }) => ({ ...graph, revision: 0 })),
    categories: plan.categoryCreates, definitionEvents: plan.definitionEvents,
    configurationEvents: plan.graphWrites.flatMap((write) => write.configurationEvents),
    occurrences: plan.occurrenceWrites.map(({ next }) => next), statusEvents: plan.statusEvents,
    timeSessions: plan.timeSessionWrites.map(({ next }) => next), importedNotes: plan.importedNoteWrites.map(({ next }) => next),
    importedInterventions: plan.importedInterventionWrites.map(({ next }) => next),
    mappings: plan.mappings };
}

describe("portable existing-record instant identity", () => {
  it("uses the current configuration period instead of the original Behavior creation date", () => {
    const source = snapshot(behaviorLog03Files());
    const baseline = source.configurationEvents[0];
    expect(source.graphs[0].behavior.created_at).not.toBe(baseline.effective_at);
    expect(writePlanExistingRecords(source).schedules?.[0].activeFromLocalDate).toBe(baseline.effective_local_date);
    source.configurationEvents.push({ ...baseline, id: "later-category", event_kind: "revision",
      changed_fields: ["category_id"], recorded_at: "2026-08-30T16:00:00Z",
      effective_at: "2026-08-30T16:00:00Z", effective_local_date: "2026-08-30" });
    expect(writePlanExistingRecords(source).schedules?.[0].activeFromLocalDate).toBe(baseline.effective_local_date);
    source.graphs[0].behavior.active = false;
    source.graphs[0].behavior.archived_at = "2026-08-31T16:00:00Z";
    source.configurationEvents.push({ ...baseline, id: "later-archive", event_kind: "revision",
      changed_fields: ["active"], recorded_at: "2026-08-31T16:00:00Z",
      effective_at: "2026-08-31T16:00:00Z", effective_local_date: "2026-08-31" });
    expect(writePlanExistingRecords(source).schedules?.[0]).toMatchObject({
      activeFromLocalDate: "2026-08-31", activeUntilLocalDate: "2026-08-31",
    });
  });

  it("keeps native observation identity instead of coercing it into a pending browser cue", () => {
    const source = snapshot(behaviorLog03Files());
    expect(writePlanExistingRecords(source).importedInterventions).toEqual([expect.objectContaining({ channel: "other", deliveryStatus: "delivered" })]);
    source.importedInterventions[0].channel = "unsupported";
    expect(() => writePlanExistingRecords(source)).toThrow("unsupported channel");
    source.importedInterventions[0].channel = "other";
    source.importedInterventions[0].delivery_status = "unsupported";
    expect(() => writePlanExistingRecords(source)).toThrow("unsupported delivery status");
  });

  it("compares a historical saved slot snapshot independently of the current slot graph", () => {
    const source = snapshot();
    source.occurrences[0].schedule_kind = "range";
    source.occurrences[0].schedule_preset = "morning";
    source.occurrences[0].schedule_start_time = "06:00:00";
    source.occurrences[0].schedule_end_time = "12:00:00";
    expect(writePlanExistingRecords(source).occurrences?.[0].scheduleSnapshot).toEqual({
      kind: "range", preset: "morning", startTime: "06:00", endTime: "12:00",
    });
  });

  it("gives equivalent PostgREST offsets and SQLite instants the same comparison identity", () => {
    const source = snapshot();
    const postgres: PortabilitySnapshot = JSON.parse(JSON.stringify(source).replace(/Z"/g, '+00:00"'));
    const identity = (value: unknown) => JSON.parse(JSON.stringify(value, (key, field) => key === "rowUpdatedAtUtc" ? undefined : field));
    expect(identity(writePlanExistingRecords(postgres))).toEqual(identity(writePlanExistingRecords(source)));
  });

  it("preserves subsecond precision and raw stale-row guards", () => {
    const source = snapshot();
    source.occurrences[0].scheduled_for = "2026-05-01T18:00:00.123456-04:00";
    source.occurrences[0].updated_at = "2026-06-08T16:00:00.987654+00:00";
    const existing = writePlanExistingRecords(source);
    expect(existing.occurrences?.[0].scheduledForUtc).toBe("2026-05-01T22:00:00.123456Z");
    expect(existing.occurrences?.[0].rowUpdatedAtUtc).toBe(source.occurrences[0].updated_at);
  });
});
