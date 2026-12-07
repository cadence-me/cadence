import type { RestoreProductPayload } from "@cadence/core/services/behaviorlog-restore-plan";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  applyBehaviorLogRestoreUploadFromFormData,
  BehaviorLogRestoreAuthError,
  createBehaviorLogRestorePreviewRun,
  deriveBehaviorLogRestoreLocalId,
  previewBehaviorLogRestoreFromZip,
  previewBehaviorLogRestoreUploadFromFormData,
} from "../lib/services/behaviorlog-restore.service";
import { createStoredZip } from "../lib/services/zip";
import { BEHAVIORLOG_BUNDLE_SIZE_ERROR } from "../lib/types/behaviorlog-bundle-ui";
import type { BehaviorLogExistingRecords } from "../lib/types/behaviorlog-import";
import type { ExportDayNoteInput, ExportPeriodInput, ExportTimeSessionInput } from "../lib/types/export";
import { DEFAULT_TIMEZONE } from "../lib/types/recurrence";
import {
  archivedBaselineBundleFiles,
  dailyToWeeklyBundleFiles,
  sha256,
} from "./helpers/behaviorlog-bundle-builder";
import {
  behavior,
  bundleFiles as exportBundleFiles,
  EXPORT_NOW as NOW,
  occurrence,
  slot,
  statusEvent,
} from "./helpers/export-input-fixture";

type Row = Record<string, unknown>;
type RestorePayload = RestoreProductPayload & {
  mappings: Array<{ record_type: string; external_id: string; local_id: string }>;
  preconditions: Array<Row>;
  apply_payload_digest: string;
};
type Preview = ReturnType<typeof previewBehaviorLogRestoreFromZip>;

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ID = "11111111-1111-4111-8111-11111111111";
const PREVIEW_RUN_ID = "22222222-2222-4222-8222-222222222222";
const ROW_UPDATED_AT = "2026-06-08T21:12:00Z";
const DAY_NOTE: ExportDayNoteInput = {
  id: "60000000-0000-4000-8000-000000000001", localDate: "2026-06-07", note: "Sick",
  createdAt: "2026-06-07T12:00:00Z", updatedAt: "2026-06-07T12:00:00Z",
};
const PERIODS: ExportPeriodInput[] = [
  { id: "70000000-0000-4000-8000-000000000001", label: "Sick", startOn: "2026-06-01", endOn: "2026-06-03", note: "Flu",
    createdAt: "2026-06-01T12:00:00Z", updatedAt: "2026-06-01T12:00:00Z" },
  { id: "70000000-0000-4000-8000-000000000002", label: "Travel", startOn: "2026-06-05", endOn: null, note: null,
    createdAt: "2026-06-05T12:00:00Z", updatedAt: "2026-06-05T12:00:00Z" },
];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const BASELINE_CHANGED_FIELDS = ["category_id", "location_text", "where_kind", "schedule_graph", "browser_reminder_enabled",
  "email_reminder_enabled", "reminder_offset_minutes", "active", "timezone", "end", "pause", "is_opportunity",
  "parent_behavior_id", "inherit_parent_schedule"];

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  getBehaviorLogImportRunById: vi.fn(),
  getAppliedBehaviorLogRestoreRunByAcceptedPreview: vi.fn(),
  createBehaviorLogImportRun: vi.fn(),
  markBehaviorLogRestoreRunFailedIfPending: vi.fn(),
  bindBehaviorLogRestoreApplyPayload: vi.fn(),
  listBehaviorLogExistingRecords: vi.fn(),
  markOccurrenceSyncStale: vi.fn(),
  repairUserOccurrenceReminderGraphBestEffort: vi.fn(),
  listDayNotes: vi.fn(),
  saveDayNote: vi.fn(),
  listPeriods: vi.fn(),
  createPeriod: vi.fn(),
  updatePeriod: vi.fn(),
}));

vi.mock("@/lib/db/periods.repo", () => ({
  createPeriodStore: () => ({ listPeriods: mocks.listPeriods, createPeriod: mocks.createPeriod, updatePeriod: mocks.updatePeriod }),
}));

vi.mock("@/lib/db/dayNotes.repo", () => ({
  createDayNoteStore: () => ({ listDayNotes: mocks.listDayNotes, saveDayNote: mocks.saveDayNote }),
  listAllDayNotes: () => mocks.listDayNotes(),
}));

vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.createClient }));

vi.mock("@/lib/db/behaviorLogImports.repo", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getBehaviorLogImportRunById: mocks.getBehaviorLogImportRunById,
  getAppliedBehaviorLogRestoreRunByAcceptedPreview: mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview,
  createBehaviorLogImportRun: mocks.createBehaviorLogImportRun,
  markBehaviorLogRestoreRunFailedIfPending: mocks.markBehaviorLogRestoreRunFailedIfPending,
  bindBehaviorLogRestoreApplyPayload: mocks.bindBehaviorLogRestoreApplyPayload,
}));

vi.mock("@/lib/services/behaviorlog-import.service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/services/behaviorlog-import.service")>()),
  listBehaviorLogExistingRecords: mocks.listBehaviorLogExistingRecords,
}));

vi.mock("@/lib/services/occurrence-sync-state.service", () => ({ markOccurrenceSyncStale: mocks.markOccurrenceSyncStale }));

vi.mock("@/lib/services/occurrence-reminder-repair.service", () => ({
  repairUserOccurrenceReminderGraphBestEffort: mocks.repairUserOccurrenceReminderGraphBestEffort,
}));

/** Resolves `createClient()` to a session whose claims carry `claims` and whose `rpc` is `rpc`. */
function mockAuthedClient(rpc: unknown = vi.fn(), claims: Row = { sub: USER_ID }) {
  mocks.createClient.mockResolvedValue({ auth: { getClaims: vi.fn(async () => ({ data: { claims }, error: null })) }, rpc });
}

/** An authenticated restore RPC that reports `data` and records each restore payload. */
function mockRestoreRpc(data: Row | null = { behaviors: 1, schedules: 1, occurrences: 1, status_events: 1 }, error: Error | null = null) {
  const rpc = vi.fn(async (_functionName: string, _args: { restore_payload: RestorePayload }) => ({ data, error }));
  mockAuthedClient(rpc);
  return { rpc, payload: (call: number) => rpc.mock.calls[call]![1].restore_payload };
}

const preview = (zip: Uint8Array, existing: BehaviorLogExistingRecords = emptyExisting(), extra = {}) =>
  previewBehaviorLogRestoreFromZip({ zip, existing, ...extra });

/** Previews `zip`, accepts it as the stored preview run and applies it with all acknowledgements. */
async function previewAndApply(zip: Uint8Array) {
  const accepted = preview(zip);
  mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(accepted, zip));
  mocks.createBehaviorLogImportRun.mockResolvedValue({ ...restoreAppliedRun(accepted), status: "previewed", completed_at: null });
  const formData = restoreApplyFormData(zip, accepted);
  formData.set("confirm_sensitive_notes", "yes");
  return { accepted, result: await applyBehaviorLogRestoreUploadFromFormData(formData) };
}

function mockRetriedRestore(zip: Uint8Array) {
  const accepted = preview(zip);
  mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(accepted, zip));
  mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview.mockResolvedValue(restoreAppliedRun(accepted));
  return applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, accepted));
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAuthedClient();
  mocks.listBehaviorLogExistingRecords.mockResolvedValue(emptyExisting());
  mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview.mockResolvedValue(null);
  mocks.markBehaviorLogRestoreRunFailedIfPending.mockResolvedValue({});
  mocks.markOccurrenceSyncStale.mockResolvedValue({});
  mocks.repairUserOccurrenceReminderGraphBestEffort.mockResolvedValue(false);
  mocks.bindBehaviorLogRestoreApplyPayload.mockResolvedValue("a".repeat(64));
  mocks.listDayNotes.mockResolvedValue([]);
  mocks.saveDayNote.mockImplementation(async (input: { localDate: string; note: string | null }) => ({
    id: "day-note-1", user_id: USER_ID, local_date: input.localDate, note: input.note, revision: 1,
    created_at: NOW.toString(), updated_at: NOW.toString(),
  }));
  mocks.listPeriods.mockResolvedValue([]);
  mocks.createPeriod.mockImplementation(async (input: { label: string }) => ({ id: "new-period", label: input.label }));
});

describe("behaviorlog restore service", () => {
  it("parses a BehaviorLog zip and returns a preview without product writes", () => {
    const zip = createStoredZip(exportBundleFiles({
      occurrences: [occurrence({ status: "unresolved", statusMarkedAt: null, note: null, updatedAt: "2026-06-08T12:00:00Z" })],
      statusEvents: [], reminderDeliveries: [], includeNotes: false,
    }));
    const result = preview(zip, { behaviors: [], schedules: [], occurrences: [], statusEvents: [] });

    expect(result.valid).toBe(true);
    expect(result.mode).toBe("restore_preview");
    expect(result.previewFingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(result.actions.behaviors).toEqual([expect.objectContaining({ action: "create", externalId: "behavior-brush", destructive: false })]);
    expect(result.summary.createdCount).toBeGreaterThan(0);
    expect(result.semantics.providerSideEffects).toBe(false);
    expect(result.semantics.reminderDeliverySideEffects).toBe(false);
  });
});

describe("BehaviorLog restore apply service", () => {
  it("adds missing Periods and keeps stored notes when a retried restore was already applied (Ticket 373)", async () => {
    // The first run saved "Sick"; the person has edited its note since.
    mocks.listPeriods.mockResolvedValue([{
      id: "stored-sick", user_id: USER_ID, label: "Sick", start_on: "2026-06-01", end_on: "2026-06-03", note: "Edited after restore",
      revision: 2, created_at: NOW.toString(), updated_at: NOW.toString(),
    }]);

    const result = await mockRetriedRestore(createStoredZip(bundleFiles({ periods: PERIODS })));

    expect(result.status).toBe("applied");
    expect(result.message).toBe("This accepted BehaviorLog restore was already applied. Periods: 1 added, 1 already saved.");
    expect(mocks.createPeriod).toHaveBeenCalledExactlyOnceWith({ label: "Travel", startOn: "2026-06-05", endOn: null, note: null });
    expect(mocks.updatePeriod).not.toHaveBeenCalled();
  });

  it("reports the committed restore as applied when saved Periods cannot be read (Ticket 373)", async () => {
    mocks.listPeriods.mockRejectedValue(new Error("network down"));

    const result = await mockRetriedRestore(createStoredZip(bundleFiles({ periods: PERIODS })));

    expect(result.status).toBe("applied");
    expect(result.message).toBe(
      "This accepted BehaviorLog restore was already applied. Periods could not be restored. Your other data was restored. Apply this restore again to add the periods.",
    );
    expect(mocks.createPeriod).not.toHaveBeenCalled();
  });

  it("fills missing day notes when a retried restore was already applied", async () => {
    const result = await mockRetriedRestore(createStoredZip(bundleFiles({ dayNotes: [DAY_NOTE] })));

    expect(result.status).toBe("applied");
    expect(result.message).toBe("This accepted BehaviorLog restore was already applied. Day notes: 1 added.");
    expect(mocks.saveDayNote).toHaveBeenCalledWith({ localDate: "2026-06-07", expectedNote: null, note: "Sick" });
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  it("keeps a day note the user edited after the first restore when the restore is retried", async () => {
    mocks.listDayNotes.mockResolvedValue([{
      id: "day-note-1", user_id: USER_ID, local_date: "2026-06-07", note: "Edited after restore", revision: 2,
      created_at: NOW.toString(), updated_at: NOW.toString(),
    }]);

    const result = await mockRetriedRestore(createStoredZip(bundleFiles({ dayNotes: [DAY_NOTE] })));

    expect(result.status).toBe("applied");
    expect(result.message).toBe(
      "This accepted BehaviorLog restore was already applied. 1 day already has a different day note, which this restore did not change: 2026-06-07.",
    );
    expect(mocks.saveDayNote).not.toHaveBeenCalled();
  });

  it("reports the committed restore as applied when saved day notes cannot be read", async () => {
    mocks.listDayNotes.mockRejectedValue(new Error("network down"));

    const result = await mockRetriedRestore(createStoredZip(bundleFiles({ dayNotes: [DAY_NOTE] })));

    expect(result.status).toBe("applied");
    expect(result.message).toBe(
      "This accepted BehaviorLog restore was already applied. Day notes could not be restored. Your other data was restored. Apply this restore again to add the day notes.",
    );
    expect(mocks.saveDayNote).not.toHaveBeenCalled();
  });

  it("derives account-scoped ids for create actions even when external ids are UUID-shaped", () => {
    const externalId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const createAction = { recordType: "behavior" as const, action: "create" as const, destructive: false, externalId, localId: null, reasons: [] };
    const derive = (userId: string) => deriveBehaviorLogRestoreLocalId(createAction, {
      externalId, label: "behavior", recordType: "behavior", userId, bundleFingerprint: "bundle-fingerprint",
    });
    const first = derive(USER_ID);

    expect(first).toMatch(UUID_PATTERN);
    expect(first).not.toBe(externalId);
    expect(derive(USER_ID)).toBe(first);
    expect(derive("99999999-9999-4999-8999-999999999999")).not.toBe(first);
  });

  it("requires a fresh-backup acknowledgement before auth or writes", async () => {
    await expect(applyBehaviorLogRestoreUploadFromFormData(new FormData())).rejects.toThrow("fresh backup");
    expect(mocks.createClient).not.toHaveBeenCalled();
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  it("authenticates before parsing a supported-name restore upload", async () => {
    mockAuthedClient(vi.fn(), {});
    const formData = new FormData();
    formData.set("restore_behaviorlog_file", new File(["not a zip"], "cadence-export.behaviorlog.zip", { type: "application/zip" }));

    await expect(previewBehaviorLogRestoreUploadFromFormData(formData)).rejects.toBeInstanceOf(BehaviorLogRestoreAuthError);
    expect(mocks.createClient).toHaveBeenCalled();
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  it("authenticates before decoding a restore apply bundle payload", async () => {
    mockAuthedClient(vi.fn(), {});
    const formData = new FormData();
    formData.set("confirm_backup", "yes");
    formData.set("confirm_restore_text", "RESTORE");
    formData.set("bundle_payload", Buffer.from("not a zip").toString("base64"));

    await expect(applyBehaviorLogRestoreUploadFromFormData(formData)).rejects.toBeInstanceOf(BehaviorLogRestoreAuthError);
    expect(mocks.getBehaviorLogImportRunById).not.toHaveBeenCalled();
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  it("rejects restore files above 3 MiB with Cadence's exact size error", async () => {
    const formData = new FormData();
    formData.set("restore_behaviorlog_file",
      new File([new Uint8Array(3 * 1024 * 1024 + 1)], "too-large.behaviorlog.zip", { type: "application/zip" }));

    await expect(previewBehaviorLogRestoreUploadFromFormData(formData)).rejects.toThrow(BEHAVIORLOG_BUNDLE_SIZE_ERROR);
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  const storedPreviewRun = {
    id: "preview-run", user_id: USER_ID, import_mode: "restore_preview", status: "previewed", dry_run_summary: {},
    started_at: "2026-06-08T21:10:00Z", completed_at: "2026-06-08T21:10:01Z", failure_message: null,
  };

  it("keeps only the exact raw-archive fingerprint in restore preview action state", async () => {
    const zip = createStoredZip(bundleFiles());
    const formData = new FormData();
    mocks.createBehaviorLogImportRun.mockResolvedValueOnce(storedPreviewRun);
    formData.set("restore_behaviorlog_file", new File([new Uint8Array(zip)], "cadence-export.behaviorlog.zip", { type: "application/zip" }));

    const state = await previewBehaviorLogRestoreUploadFromFormData(formData);

    expect(state.status).toBe("previewed");
    expect(state).not.toHaveProperty("bundlePayload");
    expect(state.archiveFingerprint).toBe(sha256(zip));
  });

  it("records synchronously completed restore previews with a completion time", async () => {
    mocks.createBehaviorLogImportRun.mockResolvedValueOnce(storedPreviewRun);
    const archiveFingerprint = sha256(createStoredZip(bundleFiles()));

    const result = await createBehaviorLogRestorePreviewRun({} as never, { userId: USER_ID, files: bundleFiles(), archiveFingerprint });

    expect(result.importRun.completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u);
    expect(mocks.createBehaviorLogImportRun).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      importMode: "restore_preview", status: "previewed", startedAt: expect.any(String), completedAt: expect.any(String),
      dryRunSummary: expect.objectContaining({ archiveFingerprint, bundlePayloadFingerprint: archiveFingerprint }),
    }));
  });

  it("binds native reminder conversion to the accepted restore preview", async () => {
    const zip = createStoredZip(bundleFiles({ nativeReminders: true }));
    expect(preview(zip).valid).toBe(false);
    const converted = preview(zip, emptyExisting(), { convertNativeRemindersToBrowser: true });
    expect(converted.valid).toBe(true);
    expect(converted.warnings.some(issue => issue.code === "native_reminder_converted_to_browser")).toBe(true);
    mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(converted, zip));
    await expect(applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, converted))).rejects.toThrow(/preview/i);
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
    expect(mocks.bindBehaviorLogRestoreApplyPayload).not.toHaveBeenCalled();
  });

  it("requires typed restore confirmation before auth or writes", async () => {
    const formData = new FormData();
    formData.set("confirm_backup", "yes");

    await expect(applyBehaviorLogRestoreUploadFromFormData(formData)).rejects.toThrow("Type RESTORE");
    expect(mocks.createClient).not.toHaveBeenCalled();
  });

  it("refuses stale previews when local data no longer matches the accepted run", async () => {
    const zip = createStoredZip(bundleFiles());
    const bundlePreview = preview(zip);
    const formData = restoreApplyFormData(zip, { previewFingerprint: "accepted-preview", localDataFingerprint: "accepted-local" });
    formData.set("restore_preview_run_id", "preview-run");
    mocks.getBehaviorLogImportRunById.mockResolvedValue({
      ...storedPreviewRun, completed_at: null, bundle_fingerprint: bundlePreview.bundleFingerprint,
      dry_run_summary: { ...acceptedPreviewSnapshot(bundlePreview), previewFingerprint: "accepted-preview", localDataFingerprint: "accepted-local" },
    });

    await expect(applyBehaviorLogRestoreUploadFromFormData(formData)).rejects.toThrow("Local data changed");
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  it("rejects a replacement status-history preview as preview-only", async () => {
    const zip = createStoredZip(bundleFiles());
    const replacement = preview(zip, emptyExisting(), { statusHistoryPolicy: "replace_status_history" });

    expect(replacement.valid).toBe(true);
    expect(replacement.statusHistoryPolicy.applySupportedInThisTicket).toBe(false);
    mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(replacement, zip));

    await expect(applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, replacement)))
      .rejects.toThrow("status-history policy is preview-only");
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
    expect(mocks.bindBehaviorLogRestoreApplyPayload).not.toHaveBeenCalled();
  });

  it("restores a valid standard running time session", async () => {
    const { payload } = mockRestoreRpc();
    const zip = createStoredZip(bundleFiles({ timeSessions: [
      { id: "session-1", occurrenceId: `${ID}4`, behaviorId: `${ID}2`, startedAt: "2026-06-08T13:00:00Z", stoppedAt: null },
    ] }));

    const { accepted } = await previewAndApply(zip);

    expect(accepted.valid).toBe(true);
    expect(accepted.actions.timeSessions).toEqual([expect.objectContaining({ action: "create", externalId: "session-1" })]);
    expect(accepted.warnings).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: "time_session_running_conflict" })]));
    const restorePayload = payload(0);
    expect(restorePayload.time_sessions).toEqual([
      expect.objectContaining({ external_id: "session-1", started_at: "2026-06-08T13:00:00Z", stopped_at: null }),
    ]);
    expect(restorePayload.mappings).toEqual(expect.arrayContaining([
      expect.objectContaining({ record_type: "time_session", external_id: "session-1", local_id: restorePayload.time_sessions[0]?.id }),
    ]));
  });

  it("returns the applied result for an exact accepted preview before recomputing changed local data", async () => {
    const zip = createStoredZip(bundleFiles());
    const appliedRun = restoreAppliedRun(preview(zip));

    const result = await mockRetriedRestore(zip);

    expect(result.status).toBe("applied");
    expect(result.message).toContain("already applied");
    expect(result.preview).toBeNull();
    expect(result.previewRun?.id).toBe(PREVIEW_RUN_ID);
    expect(mocks.repairUserOccurrenceReminderGraphBestEffort).toHaveBeenCalledWith(expect.anything(), USER_ID, { operation: "behaviorlog_restore" });
    expect(result.applyResult?.importRun.id).toBe(appliedRun.id);
    expect(result.applyResult?.appliedCounts).toEqual({ upserted_schedules: 1, provenance_mappings: 4 });
    expect(mocks.listBehaviorLogExistingRecords).not.toHaveBeenCalled();
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  it("does not reuse an applied result for a changed bundle payload", async () => {
    const files = bundleFiles();
    const zip = createStoredZip(files);
    const accepted = preview(zip);
    const changedFiles = files.map((file, index) => (index === 0 ? { ...file, content: `${file.content}\n` } : file));
    mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(accepted));
    mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview.mockResolvedValue(restoreAppliedRun(accepted));

    await expect(applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(createStoredZip(changedFiles), accepted, zip)))
      .rejects.toThrow("The uploaded bundle no longer matches the accepted restore preview. Preview the restore again.");
    expect(mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview).not.toHaveBeenCalled();
  });

  it("recognizes a concurrent apply that commits during stale-preview recomputation", async () => {
    const zip = createStoredZip(bundleFiles());
    const accepted = preview(zip);
    const appliedRun = restoreAppliedRun(accepted);
    mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(accepted));
    mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview.mockResolvedValueOnce(null).mockResolvedValueOnce(appliedRun);
    mocks.listBehaviorLogExistingRecords.mockResolvedValue({ ...emptyExisting(), behaviors: [{
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "Local data committed by the concurrent request",
      category: null, active: true, archivedAt: null, schedules: [],
    }] });

    const result = await applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, accepted));

    expect(result.status).toBe("applied");
    expect(mocks.repairUserOccurrenceReminderGraphBestEffort).toHaveBeenCalledWith(expect.anything(), USER_ID, { operation: "behaviorlog_restore" });
    expect(result.applyResult?.importRun.id).toBe(appliedRun.id);
    expect(mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview).toHaveBeenCalledTimes(2);
    expect(mocks.createBehaviorLogImportRun).not.toHaveBeenCalled();
  });

  it("does not overwrite an atomically applied run when the RPC acknowledgement is uncertain", async () => {
    const zip = createStoredZip(bundleFiles());
    const accepted = preview(zip);
    const applyRun = { ...restoreAppliedRun(accepted), status: "previewed", completed_at: null };
    const committedRun = restoreAppliedRun(accepted);
    mockRestoreRpc(null, new Error("RPC response was interrupted"));
    mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(accepted));
    mocks.getAppliedBehaviorLogRestoreRunByAcceptedPreview.mockResolvedValueOnce(null).mockResolvedValueOnce(committedRun);
    mocks.createBehaviorLogImportRun.mockResolvedValue(applyRun);
    mocks.markBehaviorLogRestoreRunFailedIfPending.mockResolvedValue(null);

    const result = await applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, accepted));

    expect(result.status).toBe("applied");
    expect(result.applyResult?.importRun.id).toBe(committedRun.id);
    expect(mocks.markBehaviorLogRestoreRunFailedIfPending).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ importRunId: applyRun.id }));
  });

  describe("restore ids and definition history", () => {
    const applyRun = {
      id: "33333333-3333-4333-8333-333333333333", user_id: USER_ID, import_mode: "restore_apply", status: "previewed",
      dry_run_summary: {}, started_at: "2026-06-08T21:11:00Z", completed_at: null, failure_message: null,
    };

    /** Applies the fixture bundle to an empty account and returns the first restore payload. */
    async function firstRestore() {
      const rpc = vi.fn(async (functionName: string, args: { restore_payload: RestorePayload }) => {
        expect(functionName).toBe("apply_behaviorlog_restore_with_configuration_events");
        expect(args.restore_payload.schedules.length).toBe(1);
        return { data: { behaviors: 1, schedules: 1, occurrences: 1, status_events: 1 }, error: null };
      });
      mockAuthedClient(rpc);
      const zip = createStoredZip(bundleFiles());
      const accepted = preview(zip);
      mocks.getBehaviorLogImportRunById.mockResolvedValue(restorePreviewRun(accepted));
      mocks.createBehaviorLogImportRun.mockResolvedValue(applyRun);
      const result = await applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, accepted));
      const restorePayload = rpc.mock.calls[0]![1].restore_payload;
      return { zip, accepted, result, rpc, restorePayload, scheduleId: restorePayload.schedules[0]?.id as string };
    }

    /** Previews and applies `zip` against `existing`, returning the new restore payload. */
    async function applyAgainst(zip: Uint8Array, existing: BehaviorLogExistingRecords,
      rpc: { mock: { calls: Array<[string, { restore_payload: RestorePayload }]> } }) {
      const next = preview(zip, existing);
      mocks.listBehaviorLogExistingRecords.mockResolvedValueOnce(existing);
      mocks.getBehaviorLogImportRunById.mockResolvedValueOnce(restorePreviewRun(next));
      await applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, next));
      return { next, payload: rpc.mock.calls.at(-1)![1].restore_payload };
    }

    it("builds stable restore ids and resolver-planned definition history", async () => {
      const { zip, accepted, result, rpc, restorePayload, scheduleId } = await firstRestore();
      const scheduleAction = accepted.actions.schedules[0];

      expect(scheduleAction?.action).toBe("create");
      expect(scheduleAction?.localId).toBeNull();
      expect(scheduleAction?.externalId).toMatch(/^sch_/u);
      expect(accepted.actions.occurrences[0]?.action).toBe("create");
      expect(accepted.actions.statusEvents[0]?.action).toBe("create");
      expect(result.status).toBe("applied");
      expect(scheduleId).toMatch(UUID_PATTERN);
      expect(scheduleId).not.toBe(scheduleAction?.externalId);
      expect(restorePayload.occurrences[0]?.behavior_schedule_slot_id).toBe(scheduleId);
      expect(restorePayload.behavior_definition_events).toEqual([{
        id: expect.stringMatching(UUID_PATTERN), external_id: null, event_kind: "baseline",
        behavior_id: restorePayload.behaviors[0]?.id, previous_title: null, next_title: "Brush teeth",
        previous_description: null, next_description: "Night brushing", changed_fields: ["title", "description"],
        recorded_at: "2026-05-01T12:00:00Z", source: "import", reason: "behaviorlog_restore",
        expected_previous_title: null, expected_previous_description: null,
      }]);
      expect(restorePayload.behavior_configuration_events).toEqual([expect.objectContaining({
        behavior_id: restorePayload.behaviors[0]?.id, event_kind: "baseline", previous_configuration: null,
        changed_fields: BASELINE_CHANGED_FIELDS, recorded_at: expect.any(String), effective_at: expect.any(String),
        source: "import", reason_code: "behaviorlog_restore",
        next_configuration: expect.objectContaining({ active: true, schedule_graph: [expect.objectContaining({
          recurrence_rule: { frequency: "daily", interval: 1 },
          time_entries: [expect.objectContaining({ start_time: "22:00:00" })],
        })] }),
      })]);
      expect(restorePayload.schedules[0]).toMatchObject({ configuration_sort_order: 0, recurrence_rule: { frequency: "daily", interval: 1 } });
      expect(restorePayload.behaviors[0]?.created_at).toBe("2026-05-01T12:00:00Z");
      expect(restorePayload.mappings).toEqual(expect.arrayContaining([
        expect.objectContaining({ record_type: "schedule", external_id: scheduleAction?.externalId, local_id: scheduleId }),
      ]));
      expect(restorePayload.apply_payload_digest).toBe("a".repeat(64));
      expect(mocks.bindBehaviorLogRestoreApplyPayload).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        importRunId: applyRun.id,
        restorePayload: expect.objectContaining({
          apply_run_id: applyRun.id,
          preconditions: expect.arrayContaining([
            expect.objectContaining({ record_type: "schedule", local_id: scheduleId, expectation: "absent" }),
          ]),
        }),
      }));
      expect(mocks.markBehaviorLogRestoreRunFailedIfPending).not.toHaveBeenCalled();

      await applyBehaviorLogRestoreUploadFromFormData(restoreApplyFormData(zip, accepted));
      const repeatedPayload = rpc.mock.calls[1]![1].restore_payload;

      expect(repeatedPayload.schedules[0]?.id).toBe(scheduleId);
      expect(repeatedPayload.mappings.find((mapping) => mapping.record_type === "schedule")?.local_id).toBe(scheduleId);
    });

    it("plans no definition history when restored text differs only by whitespace", async () => {
      const { zip, rpc, restorePayload } = await firstRestore();
      const existing = existingRecordsFromRestorePayload(restorePayload);
      Object.assign(existing.behaviors![0]!, { title: "\t Brush teeth　", description: " Night brushing " });

      const { next, payload } = await applyAgainst(zip, existing, rpc);

      expect(next.actions.behaviors[0]?.action).toBe("keep");
      expect(payload.behavior_definition_events).toEqual([]);
      expect(payload.status_events).toEqual([]);
      expect(payload.behaviors[0]).toMatchObject({ title: "\t Brush teeth　", description: " Night brushing " });
    });

    it("records a definition transition and row preconditions when a restored Behavior was renamed", async () => {
      const { zip, accepted, rpc, restorePayload, scheduleId } = await firstRestore();
      const existing = existingRecordsFromRestorePayload(restorePayload);
      Object.assign(existing.behaviors![0]!, { title: "Old brush title", description: "Old description" });

      const { next, payload } = await applyAgainst(zip, existing, rpc);
      const laterScheduleAction = next.actions.schedules.find((action) => action.externalId === accepted.actions.schedules[0]?.externalId);

      expect(laterScheduleAction?.localId).toBe(scheduleId);
      expect(laterScheduleAction?.action).not.toBe("create");
      expect(next.actions.occurrences[0]?.action).not.toBe("skip");
      expect(next.actions.statusEvents[0]?.action).not.toBe("skip");
      expect(next.actions.behaviors[0]?.action).toBe("replace");
      expect(payload.behavior_definition_events).toEqual([expect.objectContaining({
        event_kind: "transition", behavior_id: restorePayload.behaviors[0]?.id,
        previous_title: "Old brush title", next_title: "Brush teeth",
        previous_description: "Old description", next_description: "Night brushing",
        changed_fields: ["title", "description"], recorded_at: expect.any(String), source: "import",
        reason: "behaviorlog_restore", expected_previous_title: "Old brush title", expected_previous_description: "Old description",
      })]);
      expect(payload.behavior_configuration_events).toEqual([]);
      expect(payload.preconditions).toEqual(expect.arrayContaining([expect.objectContaining({
        record_type: "behavior", local_id: restorePayload.behaviors[0]?.id, expectation: "unchanged", expected_updated_at: ROW_UPDATED_AT,
      })]));
    });

    it("archives a local Behavior absent from the bundle with an active-to-inactive revision", async () => {
      const { zip, rpc, restorePayload } = await firstRestore();
      const existing = existingRecordsFromRestorePayload(restorePayload);
      const archivedBehaviorId = "88888888-8888-4888-8888-888888888888";
      const archivedScheduleId = "99999999-9999-4999-8999-999999999999";
      const archivedSchedule = existingSchedule(archivedScheduleId, archivedBehaviorId, "08:00");
      existing.behaviors!.push({
        id: archivedBehaviorId, rowUpdatedAtUtc: ROW_UPDATED_AT, title: "Archived context", description: "Retained archived context",
        category: "Other", active: true, archivedAt: null, sourceOriginalId: archivedBehaviorId, schedules: [archivedSchedule],
        configurationSnapshot: configurationSnapshot(archivedScheduleId, "08:00"),
      });
      existing.schedules!.push(archivedSchedule);

      const { next, payload } = await applyAgainst(zip, existing, rpc);

      expect(next.actions.behaviors.find((action) => action.localId === archivedBehaviorId)?.action).toBe("archive");
      expect(payload.behavior_configuration_events.find((event) => event.behavior_id === archivedBehaviorId)).toMatchObject({
        event_kind: "revision",
        changed_fields: ["active"],
        previous_configuration: expect.objectContaining({ active: true }),
        next_configuration: expect.objectContaining({ active: false, schedule_graph: [
          expect.objectContaining({ time_entries: [expect.objectContaining({ start_time: "08:00:00" })] }),
        ] }),
      });
    });
  });

  it("restores historical Occurrences detached while keeping only the current schedule", async () => {
    const { payload } = mockRestoreRpc({ behaviors: 1, schedules: 1, occurrences: 2, status_events: 2 });

    const { accepted } = await previewAndApply(createStoredZip(dailyToWeeklyBundleFiles()));

    expect(accepted.errors).toEqual([]);
    expect(Object.values(accepted.actions).flat()
      .filter((action) => action.action === "skip" && action.metadata?.historicalReferenceOnly !== true)).toEqual([]);
    expect(accepted.valid).toBe(true);
    expect(accepted.actions.schedules.map((action) => action.action)).toEqual(["skip", "create"]);
    expect(accepted.actions.occurrences.map((action) => action.action)).toEqual(["create", "create"]);
    expect(accepted.actions.inlineOccurrenceNotes).toEqual(expect.arrayContaining([expect.objectContaining({
      externalId: "note_occurrence-daily", action: "create", relatedExternalIds: { occurrence: "occurrence-daily" },
    })]));
    const restorePayload = payload(0);
    const restoredOccurrence = (externalId: string) => restorePayload.occurrences.find((row) => row.external_id === externalId);
    expect(restorePayload.schedules).toHaveLength(1);
    expect(restorePayload.schedules[0]?.recurrence_rule).toEqual({ frequency: "weekly", interval: 1, daysOfWeek: ["monday"] });
    expect(restorePayload.occurrences).toHaveLength(2);
    expect(restoredOccurrence("occurrence-daily")).toMatchObject({
      behavior_schedule_slot_id: null, schedule_kind: "exact", schedule_start_time: "09:00", status: "completed", note: "Daily-period note.",
    });
    expect(restoredOccurrence("occurrence-weekly")?.behavior_schedule_slot_id).toEqual(expect.any(String));
    expect(restorePayload.status_events).toHaveLength(2);
    expect(restorePayload.mappings).toEqual(expect.arrayContaining([
      expect.objectContaining({ record_type: "occurrence", external_id: "occurrence-daily" }),
      expect.objectContaining({ record_type: "status_event", external_id: "event-daily" }),
    ]));
    expect(restorePayload.mappings.some((mapping) => mapping.record_type === "schedule" && mapping.external_id.includes("config-daily"))).toBe(false);
  });

  it("restores an archived false-baseline Behavior with one inactive current graph", async () => {
    const { payload } = mockRestoreRpc();

    const { accepted } = await previewAndApply(createStoredZip(archivedBaselineBundleFiles()));

    expect(accepted.valid).toBe(true);
    expect(accepted.actions.behaviors).toEqual([expect.objectContaining({ action: "create" })]);
    expect(accepted.actions.schedules).toEqual([expect.objectContaining({ action: "create" })]);
    expect(payload(0).behaviors).toEqual([expect.objectContaining({ active: false })]);
    expect(payload(0).schedules).toEqual([expect.objectContaining({ recurrence_rule: { frequency: "daily", interval: 1 } })]);
    expect(payload(0).occurrences).toEqual([expect.objectContaining({ status: "completed", note: "Archived baseline note." })]);
    expect(payload(0).status_events).toHaveLength(1);
  });
});

function emptyExisting() {
  return { behaviors: [], schedules: [], occurrences: [], statusEvents: [], definitionEvents: [], timeSessions: [],
    importedNotes: [], importedInterventions: [], mappings: [] };
}

function restorePreviewRun(accepted: Preview, zip: Uint8Array = createStoredZip(bundleFiles())) {
  return {
    id: PREVIEW_RUN_ID, user_id: USER_ID, import_mode: "restore_preview", status: "previewed",
    bundle_fingerprint: accepted.bundleFingerprint, dry_run_summary: acceptedPreviewSnapshot(accepted, zip),
    started_at: "2026-06-08T21:10:00Z", completed_at: "2026-06-08T21:10:01Z", failure_message: null,
  };
}

function acceptedPreviewSnapshot(accepted: Preview, zip: Uint8Array = createStoredZip(bundleFiles())) {
  return { ...accepted, errorCount: accepted.errors.length, warningCount: accepted.warnings.length, archiveFingerprint: sha256(zip) };
}

function restoreAppliedRun(accepted: Preview) {
  return {
    id: "33333333-3333-4333-8333-333333333333", user_id: USER_ID, import_mode: "restore_apply", status: "applied",
    accepted_preview_run_id: PREVIEW_RUN_ID, accepted_preview_fingerprint: accepted.previewFingerprint,
    bundle_fingerprint: accepted.bundleFingerprint,
    dry_run_summary: { ...accepted, applyResult: { upserted_schedules: 1, provenance_mappings: 4 } },
    started_at: "2026-06-08T21:11:00Z", completed_at: "2026-06-08T21:11:30Z", failure_message: null,
  };
}

function existingSchedule(id: string, behaviorId: string, localTime: string) {
  return {
    id, rowUpdatedAtUtc: ROW_UPDATED_AT, behaviorId, recurrenceProfile: "behaviorlog.calendar_simple.v1",
    recurrence: { type: "daily", interval: 1 }, timezone: DEFAULT_TIMEZONE, localTime, windowStartLocal: null,
    windowEndLocal: null, cadenceScheduleKind: "exact" as const, cadenceSchedulePreset: null,
    activeFromLocalDate: "2026-05-01", activeUntilLocalDate: null, sourceOriginalId: id,
  };
}

function configurationSnapshot(slotId: string, startTime: string) {
  return {
    categoryId: null,
    scheduleGraph: [{ recurrenceRule: { frequency: "daily" as const, interval: 1 }, sortOrder: 0,
      timeEntries: [{ id: slotId, kind: "exact" as const, preset: null, startTime, endTime: null, sortOrder: 0 }] }],
    browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true, timezone: DEFAULT_TIMEZONE,
  };
}

/** The account as it reads back after `payload` was restored, with every row stamped at ROW_UPDATED_AT. */
function existingRecordsFromRestorePayload(payload: RestorePayload): BehaviorLogExistingRecords {
  const str = (value: unknown) => value as string;
  const [behaviorRow, scheduleRow, occurrenceRow, statusRow] =
    [payload.behaviors[0], payload.schedules[0], payload.occurrences[0], payload.status_events[0]];
  if (!behaviorRow || !scheduleRow || !occurrenceRow || !statusRow) throw new Error("Expected a complete core restore payload.");
  const behaviorId = str(behaviorRow.id);
  const scheduleId = str(scheduleRow.id);
  const occurrenceId = str(occurrenceRow.id);
  const schedule = existingSchedule(scheduleId, behaviorId, "22:00");
  return {
    behaviors: [{
      id: behaviorId, rowUpdatedAtUtc: ROW_UPDATED_AT, title: "Brush teeth", description: "Night brushing", category: "Grooming",
      active: true, archivedAt: null, sourceOriginalId: behaviorId, schedules: [schedule],
      configurationSnapshot: configurationSnapshot(scheduleId, "22:00"),
    }],
    schedules: [schedule],
    occurrences: [{
      id: occurrenceId, rowUpdatedAtUtc: ROW_UPDATED_AT, behaviorId, scheduleId, behaviorTitle: "Brush teeth",
      scheduledForUtc: str(occurrenceRow.scheduled_for), localDate: str(occurrenceRow.local_date), timezone: DEFAULT_TIMEZONE,
      status: occurrenceRow.status as "completed", note: null, sourceOriginalId: occurrenceId,
    }],
    statusEvents: [{
      id: str(statusRow.id), rowUpdatedAtUtc: ROW_UPDATED_AT, occurrenceId, behaviorId, recordedAtUtc: str(statusRow.recorded_at),
      status: statusRow.status as "completed", statusSemantics: "explicit_user_mark", sourceCaptureMethod: "manual_tap",
      sourceConfidence: "high", revisesEventId: statusRow.revises_event_id as string | null, sourceOriginalId: str(statusRow.id),
    }],
    definitionEvents: payload.behavior_definition_events.map((event) => ({
      id: str(event.id), behaviorId: str(event.behavior_id), recordedAtUtc: str(event.recorded_at),
      sourceOriginalId: str(event.external_id ?? event.id),
    })),
    timeSessions: payload.time_sessions.map((session) => ({
      id: str(session.id), occurrenceId: str(session.occurrence_id), behaviorId: str(session.behavior_id),
      startedAtUtc: str(session.started_at), stoppedAtUtc: session.stopped_at as string | null, sourceOriginalId: str(session.external_id),
    })),
    importedNotes: [],
    importedInterventions: [],
    mappings: payload.mappings.map((mapping) => ({
      recordType: mapping.record_type as "behavior", externalId: mapping.external_id, localId: mapping.local_id,
    })),
  };
}

/** The restore fixture: Brush teeth with UUID ids, one completed Occurrence and its status event. */
function bundleFiles(input: { timeSessions?: ExportTimeSessionInput[]; nativeReminders?: boolean;
  dayNotes?: ExportDayNoteInput[]; periods?: ExportPeriodInput[] } = {}) {
  const ids = { behaviorId: `${ID}2`, behaviorScheduleSlotId: `${ID}3` };
  return exportBundleFiles({
    behaviors: [behavior({ id: ids.behaviorId, scheduleSlots: [slot({ id: ids.behaviorScheduleSlotId })] })],
    occurrences: [occurrence({ id: `${ID}4`, ...ids, status: "completed", completedAt: "2026-06-08T13:20:00Z",
      statusMarkedAt: "2026-06-08T13:22:00Z", note: null, updatedAt: "2026-06-08T12:00:00Z" })],
    statusEvents: [statusEvent({ id: "evt_11111111111141118111111111111114_completed", occurrenceId: `${ID}4`,
      behaviorId: ids.behaviorId, recordedAt: "2026-06-08T13:22:00Z", effectiveAt: "2026-06-08T13:20:00Z",
      createdAt: "2026-06-08T13:22:00Z", updatedAt: "2026-06-08T13:22:00Z" })],
    reminderDeliveries: [],
    nativeReminders: Boolean(input.nativeReminders),
    includeNotes: Boolean(input.dayNotes || input.periods),
    timeSessions: input.timeSessions,
    dayNotes: input.dayNotes,
    periods: input.periods,
  });
}

function restoreApplyFormData(zip: Uint8Array, accepted: { previewFingerprint: string; localDataFingerprint: string },
  acceptedZip: Uint8Array = zip): FormData {
  const formData = new FormData();
  for (const [key, value] of Object.entries({
    confirm_backup: "yes", confirm_restore_text: "RESTORE", restore_preview_run_id: PREVIEW_RUN_ID,
    preview_fingerprint: accepted.previewFingerprint, local_data_fingerprint: accepted.localDataFingerprint,
    archive_fingerprint: sha256(acceptedZip), bundle_payload: Buffer.from(zip).toString("base64"),
    upload_file_name: "cadence-export.behaviorlog.zip", upload_file_size: String(zip.byteLength),
  })) formData.set(key, value);
  return formData;
}
