import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it, vi } from "vitest";
import type { DayNoteRecord } from "@cadence/core/resolvers/day-note.resolver";
import { applyBehaviorLogDayNotes } from "@cadence/core/services/behaviorlog-day-note.service";
import { applyBehaviorLogPeriods } from "@cadence/core/services/behaviorlog-period.service";
import { resolveExportBundle } from "../lib/resolvers/export.resolver";
import { createStoredZip, readZipEntries } from "../lib/services/zip";
import { createDesktopZip, readDesktopZipEntries } from "../apps/desktop/src/archive";
import { createLocalDayNoteStore } from "../apps/desktop/src/local-day-note.service";
import { memoryPeriodStore, period, periodReview, reviewFiles } from "./helpers/period-portability-fixture";
import { resolveBehaviorLogImportMergePreview, resolveBehaviorLogImportPreview } from "@cadence/core/resolvers/behaviorlog-import.resolver";
import { resolveBehaviorLogRestorePreview } from "@cadence/core/resolvers/behaviorlog-restore.resolver";
import { assembleExportBundle, type ExportAssemblyInput } from "@cadence/core/services/export-assembly";
import { planBehaviorLogImportWrite } from "@cadence/core/services/behaviorlog-import-plan";
import { existingRecords, planBehaviorLogRestoreWrite } from "@cadence/core/services/behaviorlog-write-plan";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { USER_ID, storedBehavior, storedConfigurationEvent } from "./helpers/export-row-fixture";
import { emptyPortabilitySnapshot, fixtureIds, portabilityApplyRun, PORTABILITY_NOW } from "./helpers/portability-fixture";

type Request = { operation: string; profileId: string; [key: string]: unknown };
const native = vi.hoisted(() => ({ requests: [] as Request[], rows: new Map<string, DayNoteRecord>() }));
// Only the day-note restore below reaches the native local store; the other tests are pure.
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string, args: { request: Request }) => {
    if (command !== "local_store") throw new Error(`Unexpected native command: ${command}`);
    const request = args.request;
    native.requests.push(request);
    if (request.operation === "readDayNotes") {
      return [...native.rows.values()].filter((row) => row.local_date >= String(request.startLocalDate) && row.local_date <= String(request.endLocalDate));
    }
    if (request.operation === "saveDayNote") {
      const stored = native.rows.get(String(request.localDate));
      if ((stored?.note ?? null) !== request.expectedNote) return null;
      const row: DayNoteRecord = {
        id: stored?.id ?? String(request.newId), user_id: request.profileId, local_date: String(request.localDate),
        note: request.note as string | null, revision: (stored?.revision ?? 0) + 1,
        created_at: stored?.created_at ?? String(request.now), updated_at: String(request.now),
      };
      native.rows.set(row.local_date, row);
      return row;
    }
    throw new Error(`Unexpected operation: ${request.operation}`);
  },
}));

// Ticket 363 (D33): the Mac's BehaviorLog import and restore write the stored alongside
// answer only with its alongside switch on (includeAlongside), as the web does with the flag.
const HELMET = "a3630000-0000-4000-8000-000000000001";
const PILL = "a3630000-0000-4000-8000-000000000002";

function exportInput(): ExportAssemblyInput {
  const behavior = (id: string, title: string, alongside: boolean | null) => ({
    ...storedBehavior(), id, title, description: null, current_configuration_event_id: `configuration-${id}`, alongside,
  });
  const configuration = (id: string) => ({ ...storedConfigurationEvent(), id: `configuration-${id}`, behavior_id: id });
  return {
    userId: USER_ID, timezone: "America/New_York", now: Temporal.Instant.from(PORTABILITY_NOW), range: "all",
    categories: [], behaviors: [behavior(HELMET, "Red light helmet", true), behavior(PILL, "Pill", null)],
    behaviorDefinitionEvents: [], behaviorConfigurationEvents: [configuration(HELMET), configuration(PILL)],
    occurrences: [], statusEvents: [], reminderDeliveries: [], timeSessions: [], includeAlongside: true,
  } as unknown as ExportAssemblyInput;
}

const context = (snapshot: PortabilitySnapshot = emptyPortabilitySnapshot()) =>
  ({ snapshot, applyRun: portabilityApplyRun(), newId: fixtureIds(), now: PORTABILITY_NOW });

function imported(includeAlongside: boolean) {
  const files = assembleExportBundle(exportInput()).behaviorLog.files;
  const preview = resolveBehaviorLogImportMergePreview({ files, ...(includeAlongside ? { readAlongside: true } : {}) });
  expect(preview.errors).toEqual([]);
  const input = context();
  const plan = planBehaviorLogImportWrite({ ...input, preview, mode: "create_missing_only", interventionRulesPresent: true,
    ...(includeAlongside ? { includeAlongside: true } : {}) });
  const snapshot: PortabilitySnapshot = { ...input.snapshot, graphs: plan.graphWrites.map(({ graph }) => ({ ...graph, revision: 1 })),
    configurationEvents: plan.graphWrites.flatMap((write) => write.configurationEvents), mappings: plan.mappings,
    importRuns: [{ ...plan.applyRun, status: "applied" }] };
  return { plan, snapshot };
}

describe("Mac BehaviorLog import of the alongside answer", () => {
  it("creates Behaviors with the bundle's answer and records it in the configuration baseline", () => {
    const { plan } = imported(true);
    const graphs = new Map(plan.graphWrites.map((write) => [write.graph.behavior.title, write]));
    expect(graphs.get("Red light helmet")!.graph.behavior.alongside).toBe(true);
    expect(graphs.get("Pill")!.graph.behavior.alongside).toBeNull();
    expect(graphs.get("Red light helmet")!.configurationEvents[0]!.next_configuration).toMatchObject({ alongside: true });
  });

  it("writes no answer with the switch off", () => {
    const { plan } = imported(false);
    expect(plan.graphWrites.every(({ graph }) => !("alongside" in graph.behavior))).toBe(true);
  });
});

describe("Mac BehaviorLog restore of the alongside answer", () => {
  it("restores the bundle's answer over a changed local one with the switch on, and keeps it with the switch off", () => {
    const { snapshot } = imported(true);
    const changed: PortabilitySnapshot = { ...snapshot, graphs: snapshot.graphs.map((graph) =>
      graph.behavior.title === "Red light helmet" ? { ...graph, behavior: { ...graph.behavior, alongside: false } } : graph) };
    const helmetId = changed.graphs.find(({ behavior }) => behavior.title === "Red light helmet")!.behavior.id;
    const exported = assembleExportBundle({ ...exportInput(),
      behaviors: snapshot.graphs.map(({ behavior }) => ({ ...behavior, category: null, schedules: [], schedule_slots: [] })),
      behaviorConfigurationEvents: snapshot.configurationEvents } as unknown as ExportAssemblyInput).behaviorLog.files;

    const importPreview = resolveBehaviorLogImportPreview({ files: exported, readAlongside: true });
    const preview = resolveBehaviorLogRestorePreview({ importPreview, existing: existingRecords(changed, { includeAlongside: true }) });
    expect(preview.errors).toEqual([]);
    const plan = planBehaviorLogRestoreWrite({ ...context(changed), importPreview, preview, includeAlongside: true });
    expect(plan.graphWrites.find(({ graph }) => graph.behavior.id === helmetId)?.graph.behavior.alongside).toBe(true);

    const offImport = resolveBehaviorLogImportPreview({ files: exported });
    const offPreview = resolveBehaviorLogRestorePreview({ importPreview: offImport, existing: existingRecords(changed) });
    const offPlan = planBehaviorLogRestoreWrite({ ...context(changed), importPreview: offImport, preview: offPreview });
    const helmet = offPlan.graphWrites.find(({ graph }) => graph.behavior.id === helmetId)?.graph.behavior;
    expect(helmet === undefined || helmet.alongside === false).toBe(true);
  });
});

describe("Mac app day-note restore through the local store", () => {
  it("restores exported day notes with compare-and-set native saves", async () => {
    const NOW = Temporal.Instant.from("2026-06-10T16:00:00Z");
    const bundle = resolveExportBundle({
      profile: { timezone: "America/New_York", subjectId: "subject_test", producerName: "Cadence for Mac", producerVersion: "0.1.0" },
      categories: [], behaviors: [], occurrences: [], now: NOW, timezone: "America/New_York", range: "all", includeNotes: true,
      dayNotes: [
        { id: "60000000-0000-4000-8000-000000000001", localDate: "2026-06-07", note: "Sick", createdAt: "2026-06-07T12:00:00Z", updatedAt: "2026-06-07T12:00:00Z" },
        { id: "60000000-0000-4000-8000-000000000002", localDate: "2026-06-08", note: "Travel day", createdAt: "2026-06-08T12:00:00Z", updatedAt: "2026-06-08T12:00:00Z" },
      ],
    });
    native.rows.set("2026-06-07", { id: "local-1", user_id: "profile-1", local_date: "2026-06-07", note: "Changed", revision: 1, created_at: NOW.toString(), updated_at: NOW.toString() });

    const outcome = await applyBehaviorLogDayNotes(createLocalDayNoteStore("profile-1", NOW), bundle.behaviorLog.files, "restore");

    expect(outcome).toMatchObject({ saved: { create: 1, replace: 1 }, conflictDates: [], failedDates: [] });
    expect(Object.fromEntries([...native.rows.values()].map((row) => [row.local_date, row.note]))).toEqual({ "2026-06-07": "Sick", "2026-06-08": "Travel day" });
    expect(native.requests[0]).toMatchObject({ operation: "readDayNotes", profileId: "profile-1", startLocalDate: "2026-06-07", endLocalDate: "2026-06-08" });
    expect(native.requests.slice(1)).toEqual([
      expect.objectContaining({ operation: "saveDayNote", localDate: "2026-06-07", expectedNote: "Changed", note: "Sick", now: NOW.toString() }),
      expect.objectContaining({ operation: "saveDayNote", localDate: "2026-06-08", expectedNote: null, note: "Travel day" }),
    ]);
  });
});

describe("Mac Period restore", () => {
  it("restores the oldest matching Period when its timestamp has no fractional seconds", async () => {
    const oldest = period({ created_at: "2026-06-01T12:00:00Z", updated_at: "2026-06-01T12:00:00Z", note: "First" });
    const newest = period({ id: "70000000-0000-4000-8000-000000000002",
      created_at: "2026-06-01T12:00:00.5Z", updated_at: "2026-06-01T12:00:00.5Z", note: "Second" });
    const { store, rows } = memoryPeriodStore([oldest, newest]);
    const files = reviewFiles([periodReview({}, { note: "Restored" })]);
    expect(await applyBehaviorLogPeriods(store, files, "restore")).toMatchObject({ notesSet: 1, failed: 0 });
    expect(rows.map(({ id, note }) => [id, note])).toEqual([[oldest.id, "Restored"], [newest.id, "Second"]]);
  });
});

describe("portable desktop ZIP adapter", () => {
  it("round-trips desktop and existing web archives with Unicode file bytes preserved", () => {
    const files = [{ path: "data/notes.jsonl", content: '{"note":"é 😀"}' }, { path: "empty.txt", content: "" }];
    expect(readZipEntries(createDesktopZip(files))).toEqual(files);
    expect(readDesktopZipEntries(createStoredZip(files))).toEqual(files);
    expect(createDesktopZip(files)).toEqual(createDesktopZip(files));
  });

  it("rejects entry, total, archive and ratio limits before decompression", () => {
    const bytes = createStoredZip([{ path: "large.txt", content: "hello ".repeat(50) }]);
    expect(() => readDesktopZipEntries(bytes, { maxArchiveBytes: 1 })).toThrow("archive-size limit");
    expect(() => readDesktopZipEntries(bytes, { maxEntryUncompressedBytes: 20 })).toThrow("extracted-entry limit");
    expect(() => readDesktopZipEntries(bytes, { maxTotalUncompressedBytes: 20 })).toThrow("cumulative extracted-size limit");
    expect(() => readDesktopZipEntries(bytes, { maxCompressionRatio: 1 })).toThrow("compression-ratio limit");
    const entries = createStoredZip([{ path: "a", content: "" }, { path: "b", content: "" }]);
    expect(() => readDesktopZipEntries(entries, { maxEntries: 1 })).toThrow("more than 1 entries");
  });

  it("rejects a forged small output declaration instead of accepting truncated data", () => {
    const bytes = createStoredZip([{ path: "large.txt", content: "BehaviorLog data ".repeat(100) }]);
    const central = bytes.readUInt32LE(bytes.length - 6);
    bytes.writeUInt32LE(1, central + 24);
    expect(() => readDesktopZipEntries(bytes)).toThrow(/size|decompress/);
  });

  it("rejects CRC corruption and invalid central-directory offsets", () => {
    const bytes = createStoredZip([{ path: "entry", content: "value" }]);
    const central = bytes.readUInt32LE(bytes.length - 6);
    bytes.writeUInt32LE(0, central + 16);
    expect(() => readDesktopZipEntries(bytes)).toThrow("CRC");
    bytes.writeUInt32LE(bytes.length + 1, bytes.length - 6);
    expect(() => readDesktopZipEntries(bytes)).toThrow("outside the archive");
  });
});
