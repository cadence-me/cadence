import { BEHAVIORLOG_IMPORT_INITIAL_STATE } from "../lib/types/behaviorlog-import-ui";
import { renderToStaticMarkup } from "react-dom/server";

import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearUserReadCache } from "../lib/cache/user-read-cache";

import {
  BehaviorLogImportApplyForm,
  BehaviorLogImportPanel,
  BehaviorLogImportPreviewDetails,
  isBehaviorLogImportApplyReady,
} from "../components/export/BehaviorLogImportPanel";
import {
  applyBehaviorLogImportUploadFromFormData,
  BehaviorLogImportAuthError,
  listBehaviorLogExistingRecords,
  previewBehaviorLogImportUploadFromFormData,
  resolveBehaviorLogImportCapabilities,
} from "../lib/services/behaviorlog-import.service";
import { createStoredZip } from "../lib/services/zip";
import { resolveBehaviorLogImportMergePreview } from "../lib/resolvers/behaviorlog-import.resolver";
import {
  BEHAVIORLOG_BUNDLE_SIZE_ERROR,
  getBehaviorLogBundleSizeError,
  isBehaviorLogPreviewCurrent,
} from "../lib/types/behaviorlog-bundle-ui";
import type { BehaviorLogExistingRecords, BehaviorLogImportFile } from "../lib/types/behaviorlog-import";
import { brushTeethBundle, sha256 } from "./helpers/behaviorlog-bundle-builder";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const TIMEZONE = "America/New_York";
type Preview = ReturnType<typeof resolveBehaviorLogImportMergePreview>;

const { mocks, withOriginal } = vi.hoisted(() => ({
  mocks: {
    createClient: vi.fn(),
    listUserBehaviors: vi.fn(),
    listUserOccurrences: vi.fn(),
    listOccurrenceStatusEventsByOccurrenceIds: vi.fn(),
    listBehaviorDefinitionEvents: vi.fn(),
    listBehaviorConfigurationEvents: vi.fn(),
    listAppliedBehaviorLogImportRuns: vi.fn(),
    listTimeSessionsByOccurrenceIds: vi.fn(),
    listBehaviorLogImportRecordMappings: vi.fn(),
    listBehaviorLogImportRuns: vi.fn(),
    getBehaviorLogImportRunById: vi.fn(),
    listImportedNotes: vi.fn(),
    listImportedInterventions: vi.fn(),
    createBehaviorLogImportRunFromPreview: vi.fn(),
    applyAcceptedBehaviorLogImportPlanAtomically: vi.fn(),
    applyCreateMissingBehaviorLogImportPlan: vi.fn(),
    applyApprovedBehaviorLogMergePlan: vi.fn(),
  },
  /** A vi.mock factory that keeps a module's real exports and replaces `overrides`. */
  withOriginal: (overrides: Record<string, unknown>) => async (importOriginal: () => Promise<object>) =>
    ({ ...(await importOriginal()), ...overrides }),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));
vi.mock("@/lib/db/behaviors.repo", withOriginal({ listUserBehaviors: mocks.listUserBehaviors }));
vi.mock("@/lib/db/occurrences.repo", withOriginal({ listUserOccurrences: mocks.listUserOccurrences }));
vi.mock("@/lib/db/occurrenceStatusEvents.repo", withOriginal({
  listOccurrenceStatusEventsByOccurrenceIds: mocks.listOccurrenceStatusEventsByOccurrenceIds }));
vi.mock("@/lib/db/behaviorDefinitionEvents.repo", withOriginal({ listBehaviorDefinitionEvents: mocks.listBehaviorDefinitionEvents }));
vi.mock("@/lib/db/timeSessions.repo", withOriginal({ listTimeSessionsByOccurrenceIds: mocks.listTimeSessionsByOccurrenceIds }));
vi.mock("@/lib/db/behaviorConfigurationEvents.repo", () => ({ listBehaviorConfigurationEvents: mocks.listBehaviorConfigurationEvents }));
vi.mock("@/lib/db/behaviorLogImports.repo", withOriginal({
  listBehaviorLogImportRecordMappings: mocks.listBehaviorLogImportRecordMappings,
  listBehaviorLogImportRuns: mocks.listBehaviorLogImportRuns,
  listAppliedBehaviorLogImportRuns: mocks.listAppliedBehaviorLogImportRuns,
  getBehaviorLogImportRunById: mocks.getBehaviorLogImportRunById,
}));
vi.mock("@/lib/db/notes.repo", withOriginal({ listImportedNotes: mocks.listImportedNotes }));
vi.mock("@/lib/db/importedInterventions.repo", withOriginal({ listImportedInterventions: mocks.listImportedInterventions }));
vi.mock("@/lib/services/behaviorlog-import-write.service", () => ({
  createBehaviorLogImportRunFromPreview: mocks.createBehaviorLogImportRunFromPreview,
  applyAcceptedBehaviorLogImportPlanAtomically: mocks.applyAcceptedBehaviorLogImportPlanAtomically,
  applyCreateMissingBehaviorLogImportPlan: mocks.applyCreateMissingBehaviorLogImportPlan,
  applyApprovedBehaviorLogMergePlan: mocks.applyApprovedBehaviorLogMergePlan,
}));

const EMPTY_EXISTING_RECORDS: BehaviorLogExistingRecords = {
  behaviors: [], schedules: [], occurrences: [], statusEvents: [], definitionEvents: [], timeSessions: [],
  importedNotes: [], importedInterventions: [], mappings: [],
};
const PREVIEW_RUN = {
  id: "import-run-preview", import_mode: "merge_preview", status: "previewed",
  started_at: "2026-06-08T21:10:00Z", completed_at: "2026-06-08T21:10:02Z", failure_message: null,
};

const mockSignedOut = () => mocks.createClient.mockResolvedValue({
  auth: { getClaims: vi.fn(async () => ({ data: { claims: {} }, error: null })) },
});
const uploadForm = (field: string, bytes: Uint8Array | string, name = "cadence-export.behaviorlog.zip") => {
  const formData = new FormData();
  formData.set(field, new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], name, { type: "application/zip" }));
  return formData;
};
const mergePreview = (files: BehaviorLogImportFile[]) => resolveBehaviorLogImportMergePreview({ files, existing: EMPTY_EXISTING_RECORDS });

/** Queues one create-only apply run `id` that creates the Brush teeth core records and `notes` imported notes. */
function mockCreateOnlyApply(id: string, notes = 0) {
  const run = { id, import_mode: "create_missing_only", started_at: "2026-06-08T21:11:00Z",
    completed_at: "2026-06-08T21:11:02Z", failure_message: null };
  mocks.createBehaviorLogImportRunFromPreview.mockResolvedValueOnce({ ...run, status: "previewed" });
  mocks.applyAcceptedBehaviorLogImportPlanAtomically.mockResolvedValueOnce({
    importRun: { ...run, status: "applied" },
    created: { behaviors: 1, schedules: 1, occurrences: 1, statusEvents: 1, notes, mappings: 4 + notes },
    skipped: { behaviors: 0, schedules: 0, occurrences: 0, statusEvents: 0, notes: 0 },
    warnings: [],
  });
}

describe("BehaviorLog import UI workflow", () => {
  it("invalidates a preview as soon as another bundle is selected", () => {
    expect(isBehaviorLogPreviewCurrent(1, 1)).toBe(true);
    expect(isBehaviorLogPreviewCurrent(null, 2)).toBe(false);
    expect(isBehaviorLogPreviewCurrent(1, 2)).toBe(false);
  });

  beforeEach(() => {
    clearUserReadCache();
    vi.clearAllMocks();
    mocks.createClient.mockResolvedValue({ auth: { getClaims: vi.fn(async () => ({ data: { claims: { sub: USER_ID } }, error: null })) } });
    for (const list of [mocks.listUserBehaviors, mocks.listUserOccurrences, mocks.listOccurrenceStatusEventsByOccurrenceIds,
      mocks.listBehaviorDefinitionEvents, mocks.listBehaviorConfigurationEvents, mocks.listAppliedBehaviorLogImportRuns,
      mocks.listTimeSessionsByOccurrenceIds, mocks.listBehaviorLogImportRecordMappings, mocks.listBehaviorLogImportRuns,
      mocks.listImportedNotes, mocks.listImportedInterventions]) list.mockResolvedValue([]);
    mocks.createBehaviorLogImportRunFromPreview.mockResolvedValue(PREVIEW_RUN);
  });

  it("offers reminder conversion only on the web surface", () => {
    const props = { action: async (state: typeof BEHAVIORLOG_IMPORT_INITIAL_STATE) => state, recentRuns: [], timezone: TIMEZONE };
    expect(renderToStaticMarkup(<BehaviorLogImportPanel {...props} />)).not.toContain('name="convert_native_reminders"');
    expect(renderToStaticMarkup(<BehaviorLogImportPanel {...props} allowNativeReminderConversion />)).toContain('name="convert_native_reminders"');
  });

  it("rejects changing the conversion choice after accepting an import preview", async () => {
    const files = brushTeethBundle();
    const preview = resolveBehaviorLogImportMergePreview({ files, existing: await listBehaviorLogExistingRecords(await mocks.createClient(), USER_ID), convertNativeRemindersToBrowser: true });
    mocks.getBehaviorLogImportRunById.mockResolvedValue(createAcceptedPreviewRun(preview, files));
    const form = createApplyFormData({ files, preview });
    await expect(applyBehaviorLogImportUploadFromFormData(form)).rejects.toThrow(/preview/i);
    expect(mocks.applyAcceptedBehaviorLogImportPlanAtomically).not.toHaveBeenCalled();
  });

  it("renders the bundle upload and Preview import interactions", () => {
    const html = renderToStaticMarkup(<BehaviorLogImportPanel action={async (state) => state} recentRuns={[]} timezone={TIMEZONE} />);

    expect(html).toContain('name="behaviorlog_file"');
    expect(html).toContain('accept=".behaviorlog.zip,application/zip"');
    expect(html).toContain(">Preview import</button>");
  });

  it("authenticates before parsing a supported-name upload", async () => {
    mockSignedOut();

    await expect(previewBehaviorLogImportUploadFromFormData(uploadForm("behaviorlog_file", "not a zip")))
      .rejects.toBeInstanceOf(BehaviorLogImportAuthError);
    expect(mocks.createClient).toHaveBeenCalled();
    expect(mocks.createBehaviorLogImportRunFromPreview).not.toHaveBeenCalled();
  });

  it("authenticates before decoding an apply bundle payload", async () => {
    mockSignedOut();
    const formData = new FormData();
    formData.set("import_mode", "merge_by_user_approved_plan");
    formData.set("confirm_apply", "yes");
    formData.set("bundle_payload", Buffer.from("not a zip").toString("base64"));

    await expect(applyBehaviorLogImportUploadFromFormData(formData)).rejects.toBeInstanceOf(BehaviorLogImportAuthError);
    expect(mocks.getBehaviorLogImportRunById).not.toHaveBeenCalled();
    expect(mocks.applyApprovedBehaviorLogMergePlan).not.toHaveBeenCalled();
  });

  it("persists preview runs without calling import writers", async () => {
    const state = await previewBehaviorLogImportUploadFromFormData(uploadForm("behaviorlog_file", createStoredZip(brushTeethBundle())));

    expect(state.status).toBe("previewed");
    expect(state.preview?.valid).toBe(true);
    expect(mocks.createBehaviorLogImportRunFromPreview).toHaveBeenCalledWith(expect.anything(),
      expect.objectContaining({ userId: USER_ID, importMode: "merge_preview" }));
    expect(mocks.applyCreateMissingBehaviorLogImportPlan).not.toHaveBeenCalled();
    expect(mocks.applyApprovedBehaviorLogMergePlan).not.toHaveBeenCalled();
  });

  it("projects both canonical and Cadence display categories for merge identity", async () => {
    mocks.listUserBehaviors.mockResolvedValueOnce([{
      id: "local-behavior", updated_at: "2026-06-08T12:00:00Z", title: "Track measurement", description: null, active: true,
      archived_at: null, created_at: "2026-05-01T12:00:00Z", timezone: TIMEZONE,
      recurrence_rule: { frequency: "daily", interval: 1 }, schedule_slots: [], category: { name: "Measurements" },
    }]);

    const existing = await listBehaviorLogExistingRecords({} as never, USER_ID);

    expect(existing.behaviors?.[0]).toMatchObject({ category: "health_wellness", cadenceCategoryName: "Measurements" });
  });

  it("materializes the complete local occurrence graph above the Data API cap", async () => {
    const occurrences = Array.from({ length: 1_001 }, (_, index) => ({
      id: `occurrence-${String(index).padStart(4, "0")}`, behavior_id: "local-behavior", behavior_schedule_slot_id: null,
      scheduled_for: "2026-06-08T12:00:00Z", local_date: "2026-06-08", schedule_kind: "exact", schedule_preset: null,
      schedule_start_time: "08:00:00", schedule_end_time: null, status: "unresolved", note: null, updated_at: "2026-06-08T12:00:00Z",
    }));
    mocks.listUserOccurrences.mockResolvedValueOnce(occurrences);

    const existing = await listBehaviorLogExistingRecords({} as never, USER_ID);

    expect(existing.occurrences).toHaveLength(1_001);
    expect(existing.occurrences?.at(-1)?.id).toBe("occurrence-1000");
    expect(mocks.listOccurrenceStatusEventsByOccurrenceIds).toHaveBeenCalledWith(expect.anything(), USER_ID,
      occurrences.map((occurrence) => occurrence.id));
  });

  const details = (preview: Preview, capabilities = resolveBehaviorLogImportCapabilities(preview)) =>
    renderToStaticMarkup(<BehaviorLogImportPreviewDetails preview={preview} capabilities={capabilities} />);

  it("renders invalid bundle errors", () => {
    const html = details(resolveBehaviorLogImportMergePreview({ files: [] }));

    for (const text of ["Dry-run summary", "Errors", "required_file_missing", "Fix validation errors before applying"]) {
      expect(html).toContain(text);
    }
  });

  it("renders summary counts, note warnings, privacy, and intervention counts", () => {
    const html = details(resolveBehaviorLogImportMergePreview({ files: brushTeethBundle({ includeNote: true, includeIntervention: true }) }));

    for (const text of ["Behaviors", "Interventions", "Note sensitivity warnings", "high_sensitivity_note_present",
      "Imported note records", "Imported interventions", "Inline note fills", "Unsupported fields", "Sensitive note warnings",
      "Stores an imported note record and may fill the occurrence Note field.", "Privacy", "standard_redaction", "Channels",
      "Passive history rows", "Dropped sensitive fields", "No reminder deliveries, provider calls, or message bodies.", "email"]) {
      expect(html).toContain(text);
    }
  });

  it("labels recent import runs without completion timestamps as still open", () => {
    const html = renderToStaticMarkup(<BehaviorLogImportPanel action={async (state) => state} timezone={TIMEZONE}
      recentRuns={[{ ...PREVIEW_RUN, id: "import-run-open", completed_at: null }]} />);

    expect(html).toContain("Recent imports");
    expect(html).toContain("Still open");
  });

  it("gates create-only and merge apply when conflicts require decisions", () => {
    const preview = resolveBehaviorLogImportMergePreview({ files: brushTeethBundle(), existing: { behaviors: [{
      id: "local-behavior", title: "Brush teeth", category: "Grooming", active: false,
      archivedAt: "2026-06-01T00:00:00Z", sourceOriginalId: "source-behavior" }] } });
    const capabilities = resolveBehaviorLogImportCapabilities(preview);

    expect(preview.mergePreview.conflictCount).toBeGreaterThan(0);
    expect(capabilities.canApplyCreateOnly).toBe(false);
    expect(capabilities.canApplyMerge).toBe(false);
    expect(details(preview, capabilities)).toContain("Resolve merge conflicts");
  });

  it("renders apply controls with the exact accepted preview binding", () => {
    const preview = mergePreview(brushTeethBundle());
    const state = {
      status: "previewed" as const, message: "BehaviorLog preview ready.",
      upload: { fileName: "cadence-export.behaviorlog.zip", fileSize: 123 }, archiveFingerprint: "a".repeat(64),
      preview, previewRun: PREVIEW_RUN, capabilities: resolveBehaviorLogImportCapabilities(preview), applyResult: null,
    };
    const html = renderToStaticMarkup(<BehaviorLogImportApplyForm title="Create missing records" mode="create_missing_only"
      buttonLabel="Apply create-only import" disabled={false} disabledReason={null} requiresSensitiveNoteConfirmation
      bundlePayload="encoded-bundle" formAction={() => undefined} state={state} />);
    const mergeHtml = renderToStaticMarkup(<BehaviorLogImportApplyForm title="Approved merge" mode="merge_by_user_approved_plan"
      buttonLabel="Apply approved merge" disabled={false} disabledReason={null} requiresSensitiveNoteConfirmation={false}
      bundlePayload="encoded-bundle" formAction={() => undefined} state={state} />);

    for (const text of [
      'name="import_preview_run_id"', 'value="import-run-preview"',
      'name="preview_fingerprint"', `value="${preview.previewFingerprint}"`,
      'name="local_data_fingerprint"', `value="${preview.localDataFingerprint}"`,
      'name="bundle_fingerprint"', `value="${preview.bundleFingerprint}"`,
      'name="archive_fingerprint"', `value="${"a".repeat(64)}"`,
      'name="confirm_apply"', "I reviewed this exact preview.",
      'name="confirm_sensitive_notes"', "I reviewed high or restricted note sensitivity warnings.",
    ]) expect(html).toContain(text);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Apply create-only import<\/button>/);
    expect(mergeHtml).toContain(">Apply approved merge</button>");
  });

  it.each([
    [false, false, false, false, false],
    [false, true, false, false, true],
    [false, true, true, false, false],
    [false, true, true, true, true],
    [true, true, false, true, false],
  ])("keeps import apply unavailable until every applicable acknowledgement is complete (unavailable=%s, preview=%s, needsNotes=%s, notes=%s)",
    (unavailable, previewAcknowledged, requiresSensitiveNoteConfirmation, sensitiveNotesAcknowledged, ready) => {
      expect(isBehaviorLogImportApplyReady({ unavailable, previewAcknowledged, requiresSensitiveNoteConfirmation, sensitiveNotesAcknowledged })).toBe(ready);
    });

  it("requires separate acknowledgement before applying high-sensitivity notes", async () => {
    const files = brushTeethBundle({ includeNote: true });
    const preview = mergePreview(files);
    const formData = createApplyFormData({ files, preview });
    mocks.getBehaviorLogImportRunById.mockResolvedValue(createAcceptedPreviewRun(preview, files));

    await expect(applyBehaviorLogImportUploadFromFormData(formData)).rejects.toThrow("acknowledge high or restricted note sensitivity");
    expect(mocks.applyCreateMissingBehaviorLogImportPlan).not.toHaveBeenCalled();

    formData.set("confirm_sensitive_notes", "yes");
    mockCreateOnlyApply("import-run-apply", 1);
    const state = await applyBehaviorLogImportUploadFromFormData(formData);

    expect(state.status).toBe("applied");
    expect(state.applyResult?.created.notes).toBe(1);
    expect(mocks.applyAcceptedBehaviorLogImportPlanAtomically).toHaveBeenCalledTimes(1);
  });

  it("rejects applies without a persisted accepted preview binding", async () => {
    const formData = createApplyFormData({ files: brushTeethBundle(), preview: mergePreview(brushTeethBundle()), includePreviewBinding: false });

    await expect(applyBehaviorLogImportUploadFromFormData(formData)).rejects.toThrow("Preview the .behaviorlog.zip bundle again before applying.");
    expect(mocks.getBehaviorLogImportRunById).not.toHaveBeenCalled();
    expect(mocks.createBehaviorLogImportRunFromPreview).not.toHaveBeenCalled();
    expect(mocks.applyCreateMissingBehaviorLogImportPlan).not.toHaveBeenCalled();
  });

  it("rejects a mismatched accepted preview run before importing", async () => {
    const files = brushTeethBundle();
    const preview = mergePreview(files);
    const run = createAcceptedPreviewRun(preview);
    mocks.getBehaviorLogImportRunById.mockResolvedValue({ ...run, dry_run_summary: { ...run.dry_run_summary, previewFingerprint: "d".repeat(64) } });

    await expect(applyBehaviorLogImportUploadFromFormData(createApplyFormData({ files, preview })))
      .rejects.toThrow("Import preview no longer matches the accepted preview run.");
    expect(mocks.createBehaviorLogImportRunFromPreview).not.toHaveBeenCalled();
    expect(mocks.applyCreateMissingBehaviorLogImportPlan).not.toHaveBeenCalled();
  });

  it("rejects archive bytes that no longer match the accepted preview", async () => {
    const acceptedFiles = brushTeethBundle();
    const preview = mergePreview(acceptedFiles);
    const formData = createApplyFormData({ files: brushTeethBundle({ behavior: { description: "Changed after review." } }), preview, acceptedFiles });
    mocks.getBehaviorLogImportRunById.mockResolvedValue(createAcceptedPreviewRun(preview, acceptedFiles));

    await expect(applyBehaviorLogImportUploadFromFormData(formData))
      .rejects.toThrow("The uploaded bundle no longer matches the accepted import preview. Preview the import again.");
    expect(mocks.createBehaviorLogImportRunFromPreview).not.toHaveBeenCalled();
    expect(mocks.applyCreateMissingBehaviorLogImportPlan).not.toHaveBeenCalled();
  });

  it("rejects an accepted preview when local data changes before apply", async () => {
    const files = brushTeethBundle();
    const preview = mergePreview(files);
    mocks.getBehaviorLogImportRunById.mockResolvedValue(createAcceptedPreviewRun(preview));
    mocks.listBehaviorLogImportRecordMappings.mockResolvedValueOnce([
      { record_type: "behavior", external_id: "new-local-mapping", local_id: "00000000-0000-4000-8000-000000000055" },
    ]);

    await expect(applyBehaviorLogImportUploadFromFormData(createApplyFormData({ files, preview })))
      .rejects.toThrow("Local data changed since this import preview.");
    expect(mocks.createBehaviorLogImportRunFromPreview).not.toHaveBeenCalled();
    expect(mocks.applyCreateMissingBehaviorLogImportPlan).not.toHaveBeenCalled();
  });

  it("applies only the exact accepted preview and preserves its audit link", async () => {
    const files = brushTeethBundle();
    const preview = mergePreview(files);
    mocks.getBehaviorLogImportRunById.mockResolvedValue(createAcceptedPreviewRun(preview));
    mockCreateOnlyApply("import-run-apply");

    const state = await applyBehaviorLogImportUploadFromFormData(createApplyFormData({ files, preview }));

    expect(state.status).toBe("applied");
    expect(mocks.applyAcceptedBehaviorLogImportPlanAtomically).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      importMode: "create_missing_only", acceptedPreviewRunId: "import-run-preview", acceptedPreviewFingerprint: preview.previewFingerprint,
    }));
    expect(mocks.applyAcceptedBehaviorLogImportPlanAtomically).toHaveBeenCalledTimes(1);
  });

  it("previews, accepts, and applies one valid bundle larger than 750 KiB", async () => {
    const files = brushTeethBundle({ files: { "README.md": createDeterministicArchivePadding(1_700_000) } });
    const zip = createStoredZip(files);

    expect(zip.byteLength).toBeGreaterThan(750 * 1024);
    expect(zip.byteLength).toBeLessThan(3 * 1024 * 1024);

    const previewState = await previewBehaviorLogImportUploadFromFormData(uploadForm("behaviorlog_file", zip, "large-valid.behaviorlog.zip"));
    const preview = previewState.preview;

    expect(preview?.valid).toBe(true);
    expect(previewState).not.toHaveProperty("bundlePayload");
    expect(previewState.archiveFingerprint).toBe(sha256(zip));
    if (!preview) throw new Error("Expected a valid large-bundle preview.");

    mocks.getBehaviorLogImportRunById.mockResolvedValue(createAcceptedPreviewRun(preview, files));
    mockCreateOnlyApply("large-import-run-apply");
    const appliedState = await applyBehaviorLogImportUploadFromFormData(createApplyFormData({ files, preview }));

    expect(appliedState.status).toBe("applied");
  });

  it("rejects files above 3 MiB with Cadence's exact size error", async () => {
    expect(getBehaviorLogBundleSizeError(3 * 1024 * 1024 + 1)).toBe(BEHAVIORLOG_BUNDLE_SIZE_ERROR);

    await expect(previewBehaviorLogImportUploadFromFormData(
      uploadForm("behaviorlog_file", new Uint8Array(3 * 1024 * 1024 + 1), "too-large.behaviorlog.zip"),
    )).rejects.toThrow(BEHAVIORLOG_BUNDLE_SIZE_ERROR);
    expect(mocks.createBehaviorLogImportRunFromPreview).not.toHaveBeenCalled();
  });
});

function createApplyFormData(input: {
  files: BehaviorLogImportFile[];
  preview: Preview;
  includePreviewBinding?: boolean;
  acceptedFiles?: BehaviorLogImportFile[];
}): FormData {
  const zip = createStoredZip(input.files);
  const fields: Record<string, string> = {
    intent: "apply", import_mode: "create_missing_only", confirm_apply: "yes",
    bundle_payload: Buffer.from(zip).toString("base64"),
    upload_file_name: "cadence-export.behaviorlog.zip", upload_file_size: String(zip.byteLength),
  };
  if (input.includePreviewBinding !== false) Object.assign(fields, {
    import_preview_run_id: "import-run-preview", preview_fingerprint: input.preview.previewFingerprint,
    local_data_fingerprint: input.preview.localDataFingerprint, bundle_fingerprint: input.preview.bundleFingerprint,
    archive_fingerprint: sha256(createStoredZip(input.acceptedFiles ?? input.files)),
  });
  const formData = new FormData();
  for (const [key, value] of Object.entries(fields)) formData.set(key, value);
  return formData;
}

function createAcceptedPreviewRun(preview: Preview, files: BehaviorLogImportFile[] = brushTeethBundle()) {
  return {
    id: "import-run-preview", import_mode: "merge_preview", status: "previewed", bundle_fingerprint: preview.bundleFingerprint,
    dry_run_summary: {
      valid: preview.valid, bundleFingerprint: preview.bundleFingerprint, archiveFingerprint: sha256(createStoredZip(files)),
      localDataFingerprint: preview.localDataFingerprint, previewFingerprint: preview.previewFingerprint,
    },
  };
}

function createDeterministicArchivePadding(length: number): string {
  let output = "";
  let seed = "cadence-large-bundle";
  while (output.length < length) {
    seed = sha256(seed);
    output += seed;
  }
  return output.slice(0, length);
}
