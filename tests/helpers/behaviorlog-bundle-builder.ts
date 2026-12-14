import { createHash } from "node:crypto";

import { Temporal } from "@js-temporal/polyfill";

import { resolveExportBundle } from "../../lib/resolvers/export.resolver";
import type { BehaviorLogExistingRecords, BehaviorLogImportFile } from "../../lib/types/behaviorlog-import";
import type {
  ExportBehaviorConfigurationEventInput,
  ExportOccurrenceInput,
} from "../../lib/types/export";
import { DEFAULT_TIMEZONE } from "../../lib/types/recurrence";
import { behavior, slot, statusEvent } from "./export-input-fixture";

type Row = Record<string, unknown>;
type File = { path: string; content: string; mediaType?: string | null };

export const BRUSH_TIMEZONE = "America/New_York";

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function mediaTypeFor(path: string): string {
  return path.endsWith(".jsonl") ? "application/jsonl" : path.endsWith(".md") ? "text/markdown" : "application/json";
}

export function parseJsonl(content: string): Row[] {
  return content.split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line));
}

export type BrushRecordOverrides = Partial<Record<"behavior" | "schedule" | "occurrence" | "statusEvent" | "note" | "intervention", Row>>;

/** Hand-written BehaviorLog JSONL records for the canonical "Brush teeth" Behavior and one completed Occurrence. */
export function brushTeethRecords(overrides: BrushRecordOverrides = {}) {
  const source = (original_id: string | undefined, capture_method: string) =>
    original_id ? { original_id, capture_method, confidence: "high" } : { capture_method, confidence: "high" };
  return {
    behavior: {
      record_type: "behavior", behavior_id: "behavior-brush", title: "Brush teeth", description: "Night brushing",
      category: "Grooming", success_definition: "Complete Brush teeth for each scheduled occurrence.",
      created_at_utc: "2026-05-01T12:00:00Z", archived_at_utc: null, source: source("source-behavior", "manual_text"),
      extensions: { "app.cadence": { category_name: "Grooming", active: true, browser_reminder_enabled: true,
        email_reminder_enabled: false, reminder_offset_minutes: 0 } },
      ...overrides.behavior,
    },
    schedule: {
      record_type: "schedule", schedule_id: "schedule-brush", behavior_id: "behavior-brush",
      recurrence_profile: "behaviorlog.calendar_simple.v1", recurrence: { type: "daily", interval: 1 },
      timezone: BRUSH_TIMEZONE, local_time: "09:00", window_start_local: null, window_end_local: null,
      active_from_local_date: "2026-05-01", active_until_local_date: null, source: source("local-schedule", "system_generated"),
      extensions: { "app.cadence": { schedule_kind: "exact", schedule_preset: null } },
      ...overrides.schedule,
    },
    occurrence: {
      record_type: "occurrence", occurrence_id: "occurrence-1", behavior_id: "behavior-brush", schedule_id: "schedule-brush",
      scheduled_for_utc: "2026-06-08T13:00:00Z", local_date: "2026-06-08", local_time: "09:00", timezone: BRUSH_TIMEZONE,
      generated_at_utc: "2026-06-08T12:00:00Z", occurrence_state: "active", current_status: "completed",
      source: source("local-occurrence", "system_generated"),
      ...overrides.occurrence,
    },
    statusEvent: {
      record_type: "status_event", event_id: "event-1", occurrence_id: "occurrence-1", behavior_id: "behavior-brush",
      previous_status: "unresolved", status: "completed", status_semantics: "explicit_user_mark",
      recorded_at_utc: "2026-06-08T13:10:00Z", effective_at_utc: "2026-06-08T13:05:00Z", local_date: "2026-06-08",
      timezone: BRUSH_TIMEZONE, source: source("local-event", "manual_tap"), revises_event_id: null, reason_code: null,
      ...overrides.statusEvent,
    },
    note: {
      record_type: "note", note_id: "note-1", attached_to_type: "occurrence", attached_to_id: "occurrence-1",
      body_markdown: "Skipped before work.", note_role: "user", created_at_utc: "2026-06-08T13:12:00Z", updated_at_utc: null,
      sensitivity: "high", source: source("occurrence-1", "manual_text"),
      ...overrides.note,
    },
    intervention: {
      record_type: "intervention", intervention_id: "delivery-1", behavior_id: "behavior-brush", occurrence_id: "occurrence-1",
      intervention_type: "reminder", channel: "email", scheduled_send_at_utc: "2026-06-08T12:45:00Z",
      sent_at_utc: "2026-06-08T12:46:00Z", delivery_status: "sent", failure_reason: null,
      source: source("delivery-1", "system_generated"),
      ...overrides.intervention,
    },
  };
}

export type BrushTeethExisting = Required<Pick<BehaviorLogExistingRecords, "behaviors" | "schedules" | "occurrences" | "statusEvents">>;

/** Local Cadence rows that match the Brush teeth bundle by source original IDs. */
export function brushTeethExisting(occurrenceNote: string | null = null): BrushTeethExisting {
  return {
    behaviors: [{ id: "local-behavior", title: "Brush teeth", category: "Grooming", active: true, archivedAt: null,
      sourceOriginalId: "source-behavior" }],
    schedules: [{ id: "local-schedule", behaviorId: "local-behavior", recurrenceProfile: "behaviorlog.calendar_simple.v1",
      recurrence: { type: "daily", interval: 1 }, timezone: BRUSH_TIMEZONE, localTime: "09:00", windowStartLocal: null,
      windowEndLocal: null, cadenceScheduleKind: "exact", cadenceSchedulePreset: null, activeFromLocalDate: "2026-05-01",
      activeUntilLocalDate: null }],
    occurrences: [{ id: "local-occurrence", behaviorId: "local-behavior", scheduleId: "local-schedule",
      scheduledForUtc: "2026-06-08T13:00:00Z", localDate: "2026-06-08", timezone: BRUSH_TIMEZONE, status: "unresolved",
      note: occurrenceNote }],
    statusEvents: [{ id: "local-event", occurrenceId: "local-occurrence", behaviorId: "local-behavior",
      recordedAtUtc: "2026-06-08T13:10:00Z", status: "completed", statusSemantics: "explicit_user_mark", revisesEventId: null }],
  };
}

export type BundleInput = {
  /** JSONL rows (or raw content) per data file, e.g. `{ "data/behaviors.jsonl": [row] }`. */
  data: Record<string, Row[] | string>;
  schemaVersion?: string;
  profiles?: string[];
  /** Extra manifest fields, merged over the defaults. */
  manifest?: Row;
  /** Append a newline to each JSONL file. */
  trailingNewline?: boolean;
};

const OPTIONAL_DATA = ["notes", "interventions"];

/** A hash-consistent BehaviorLog bundle: manifest, schema/README/AGENTS stubs and the given data files. */
export function buildBundle(input: BundleInput): BehaviorLogImportFile[] {
  const contentByPath = new Map<string, string>([["schema.json", "{}"], ["README.md", "# BehaviorLog"], ["AGENTS.md", "# AGENTS"]]);
  for (const [path, rows] of Object.entries(input.data)) {
    const content = typeof rows === "string" ? rows : rows.map((row) => JSON.stringify(row)).join("\n");
    contentByPath.set(path, input.trailingNewline && typeof rows !== "string" ? `${content}\n` : content);
  }
  const present = (name: string) => contentByPath.has(`data/${name}.jsonl`);
  const manifest = {
    format: "behaviorlog.bundle",
    schema_version: input.schemaVersion ?? "0.1.0-draft",
    producer: { name: "Cadence Tracker", version: "0.1.0" },
    privacy: {
      redaction_level: "standard_redaction", subject_id_strategy: "pseudonymous", contains_notes: present("notes"),
      contains_context: false, contains_raw_location: false, contains_health_data: false, contains_ai_generated_content: false,
    },
    profiles: input.profiles ?? ["core", ...OPTIONAL_DATA.filter(present)],
    files: [...contentByPath].map(([path, content]) => ({
      path, media_type: mediaTypeFor(path), sha256: sha256(content),
      required: !OPTIONAL_DATA.some((name) => path.includes(name)),
    })),
    ...input.manifest,
  };
  return [
    { path: "manifest.json", mediaType: "application/json", content: JSON.stringify(manifest) },
    ...[...contentByPath].map(([path, content]) => ({ path, mediaType: mediaTypeFor(path), content })),
  ];
}

/** The Brush teeth bundle: one Behavior, schedule, Occurrence and status event, optionally a note and an intervention. */
export function brushTeethBundle(input: BrushRecordOverrides & Omit<BundleInput, "data"> & {
  includeNote?: boolean;
  includeIntervention?: boolean;
  notes?: Row[];
  interventions?: Row[];
  /** Extra or replacement files, e.g. `{ "README.md": "..." }`. */
  files?: Record<string, Row[] | string>;
} = {}): BehaviorLogImportFile[] {
  const records = brushTeethRecords(input);
  const notes = input.notes ?? (input.includeNote ? [records.note] : undefined);
  const interventions = input.interventions ?? (input.includeIntervention ? [records.intervention] : undefined);
  return buildBundle({
    ...input,
    data: {
      "data/behaviors.jsonl": [records.behavior],
      "data/schedules.jsonl": [records.schedule],
      "data/occurrences.jsonl": [records.occurrence],
      "data/status_events.jsonl": [records.statusEvent],
      ...(notes ? { "data/notes.jsonl": notes } : {}),
      ...(interventions ? { "data/interventions.jsonl": interventions } : {}),
      ...input.files,
    },
  });
}

/** Replaces one file's content and, unless `updateManifestHash` is false, its manifest hash. */
export function replaceFileContent<T extends File>(
  files: T[], path: string, content: string, options: { updateManifestHash?: boolean } = {},
): T[] {
  if (!files.some((file) => file.path === path)) throw new Error(`Missing fixture file ${path}.`);
  const next = files.map((file) => (file.path === path ? { ...file, content } : { ...file }));
  return options.updateManifestHash === false ? next : updateManifest(next, (manifest) => {
    manifest.files = manifest.files.map((entry) => (entry.path === path ? { ...entry, sha256: sha256(content) } : entry));
  });
}

/** Rewrites a JSONL file's records and its manifest hash. */
export function replaceJsonlRecords<T extends File>(files: T[], path: string, update: (records: Row[]) => Row[]): T[] {
  const records = parseJsonl(files.find((file) => file.path === path)?.content ?? "");
  return replaceFileContent(files, path, update(records).map((record) => JSON.stringify(record)).join("\n"));
}

/** Maps every record of a JSONL file and updates its manifest hash. */
export function updateJsonlRecords<T extends File>(files: T[], path: string, update: (record: Row) => Row): T[] {
  return replaceJsonlRecords(files, path, (records) => records.map(update));
}

export function removeManifestEntry<T extends File>(files: T[], path: string): T[] {
  return updateManifest(files.map((file) => ({ ...file })), (manifest) => {
    manifest.files = manifest.files.filter((entry) => entry.path !== path);
  });
}

function updateManifest<T extends File>(files: T[], update: (manifest: { files: Row[] }) => void): T[] {
  const manifestFile = files.find((file) => file.path === "manifest.json");
  if (!manifestFile) throw new Error("Missing fixture manifest.");
  const manifest = JSON.parse(manifestFile.content);
  update(manifest);
  manifestFile.content = JSON.stringify(manifest);
  return files;
}

/** The bundle fingerprint the import service derives from sorted paths and content hashes. */
export function bundleFingerprint(files: File[]): string {
  const hash = createHash("sha256");
  for (const file of [...files].sort((left, right) => left.path.localeCompare(right.path))) {
    hash.update(file.path, "utf8").update("\0").update(sha256(file.content), "utf8").update("\0");
  }
  return hash.digest("hex");
}

const HISTORY_NOW = Temporal.Instant.from("2026-06-09T12:00:00Z");
const BASELINE_FIELDS: ExportBehaviorConfigurationEventInput["changedFields"] = [
  "category_id", "schedule_graph", "browser_reminder_enabled", "email_reminder_enabled",
  "reminder_offset_minutes", "active", "timezone",
];

function dailyConfiguration(active: boolean) {
  return {
    categoryId: null,
    scheduleGraph: [{
      recurrenceRule: { frequency: "daily" as const, interval: 1 }, sortOrder: 0,
      timeEntries: [{ kind: "exact" as const, preset: null, startTime: "09:00", endTime: null, sortOrder: 0 }],
    }],
    browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0, active, timezone: DEFAULT_TIMEZONE,
  };
}

function baselineEvent(id: string, behaviorId: string, active: boolean): ExportBehaviorConfigurationEventInput {
  return {
    id, behaviorId, eventKind: "baseline", previousConfiguration: null, nextConfiguration: dailyConfiguration(active),
    changedFields: BASELINE_FIELDS, recordedAt: "2026-05-01T12:00:00Z", effectiveAt: "2026-05-01T12:00:00Z",
    effectiveLocalDate: "2026-05-01", timezone: DEFAULT_TIMEZONE, source: "system", reasonCode: "history_capture_started",
  };
}

function historyOccurrence(id: string, behaviorId: string, slotId: string, configId: string, localDate: string,
  status: "completed" | "not_completed", note: string | null): ExportOccurrenceInput {
  const markedAt = `${localDate}T13:05:00Z`;
  return {
    id, behaviorId, behaviorScheduleSlotId: slotId, behaviorConfigurationEventId: configId,
    scheduledFor: `${localDate}T13:00:00Z`, scheduledTimeLabel: "9:00 AM", scheduleKind: "exact", schedulePreset: null,
    scheduleStartTime: "09:00", scheduleEndTime: null, localDate, status,
    completedAt: status === "completed" ? markedAt : null, statusMarkedAt: markedAt, note,
    createdAt: `${localDate}T12:00:00Z`, updatedAt: markedAt,
  };
}

function historyEvent(id: string, occurrence: ExportOccurrenceInput) {
  return statusEvent({ id, occurrenceId: occurrence.id, behaviorId: occurrence.behaviorId, status: occurrence.status,
    recordedAt: occurrence.statusMarkedAt!, effectiveAt: occurrence.statusMarkedAt!, localDate: occurrence.localDate });
}

/** One Behavior whose daily baseline (2026-05-01) was revised to weekly Mondays (2026-06-08), one Occurrence per period. */
export function dailyToWeeklyBundleFiles(): BehaviorLogImportFile[] {
  const behaviorId = "behavior-history";
  const daily = dailyConfiguration(true);
  const weekly = { ...daily, scheduleGraph: [{ ...daily.scheduleGraph[0],
    recurrenceRule: { frequency: "weekly" as const, interval: 1, daysOfWeek: ["monday" as const] } }] };
  const occurrences = [
    historyOccurrence("occurrence-daily", behaviorId, "slot-current", "config-daily", "2026-06-01", "completed", "Daily-period note."),
    historyOccurrence("occurrence-weekly", behaviorId, "slot-current", "config-weekly", "2026-06-08", "not_completed", null),
  ];
  return resolveExportBundle({
    profile: { timezone: DEFAULT_TIMEZONE, subjectId: "subject-history" },
    categories: [],
    behaviors: [behavior({ id: behaviorId, categoryId: null, categoryName: null, title: "History behavior",
      description: "Daily then weekly", recurrenceRule: weekly.scheduleGraph[0].recurrenceRule, scheduledTime: "09:00",
      scheduleSlots: [slot({ id: "slot-current", startTime: "09:00", label: "9:00 AM" })], updatedAt: "2026-06-08T12:00:00Z" })],
    behaviorConfigurationEvents: [
      baselineEvent("config-daily", behaviorId, true),
      { id: "config-weekly", behaviorId, eventKind: "revision", previousConfiguration: daily, nextConfiguration: weekly,
        changedFields: ["schedule_graph"], recordedAt: "2026-06-08T12:00:00Z", effectiveAt: "2026-06-08T12:00:00Z",
        effectiveLocalDate: "2026-06-08", timezone: DEFAULT_TIMEZONE, source: "manual", reasonCode: "behavior_form_update" },
    ],
    occurrences,
    statusEvents: [historyEvent("event-daily", occurrences[0]), historyEvent("event-weekly", occurrences[1])],
    reminderDeliveries: [],
    now: HISTORY_NOW, timezone: DEFAULT_TIMEZONE, range: "all", includeNotes: true,
  }).behaviorLog.files;
}

/** An archived Behavior whose only configuration is an inactive baseline, with one completed Occurrence. */
export function archivedBaselineBundleFiles(): BehaviorLogImportFile[] {
  const behaviorId = "behavior-archived-baseline";
  const occurrence = historyOccurrence("occurrence-archived-baseline", behaviorId, "slot-archived",
    "config-archived-baseline", "2026-04-30", "completed", "Archived baseline note.");
  return resolveExportBundle({
    profile: { timezone: DEFAULT_TIMEZONE, subjectId: "subject-archived" },
    categories: [],
    behaviors: [behavior({ id: behaviorId, categoryId: null, categoryName: null, title: "Archived baseline",
      description: null, scheduledTime: "09:00", scheduleSlots: [slot({ id: "slot-archived", startTime: "09:00", label: "9:00 AM" })],
      active: false, archivedAt: "2026-05-01T12:00:00Z", createdAt: "2026-04-01T12:00:00Z", updatedAt: "2026-05-01T12:00:00Z" })],
    behaviorConfigurationEvents: [baselineEvent("config-archived-baseline", behaviorId, false)],
    occurrences: [occurrence],
    statusEvents: [historyEvent("event-archived-baseline", occurrence)],
    reminderDeliveries: [],
    now: HISTORY_NOW, timezone: DEFAULT_TIMEZONE, range: "all", includeArchived: true, includeNotes: true,
  }).behaviorLog.files;
}
