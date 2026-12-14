import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";

import behaviorLogSchema from "../packages/core/src/behaviorlog.schema.json";
import { resolveBehaviorLogImportPreview } from "../lib/resolvers/behaviorlog-import.resolver";
import { resolveExportBundle } from "../lib/resolvers/export.resolver";
import { previewBehaviorLogImportFromZip } from "../lib/services/behaviorlog-import.service";
import { createStoredZip } from "../lib/services/zip";
import type { ExportBehaviorConfigurationEventInput, ExportDayNoteInput, ExportTimeSessionInput } from "../lib/types/export";
import { DEFAULT_TIMEZONE } from "../lib/types/recurrence";
import { parseJsonl, sha256 } from "./helpers/behaviorlog-bundle-builder";
import { behavior, EXPORT_NOW, occurrence, reminderDelivery, statusEvents, timeSession } from "./helpers/export-input-fixture";
import { runReferenceValidator } from "./helpers/behaviorlog-reference-validator";

const REQUIRED_CORE_FILES = ["manifest.json", "schema.json", "README.md", "AGENTS.md", "data/behaviors.jsonl",
  "data/schedules.jsonl", "data/occurrences.jsonl", "data/status_events.jsonl"] as const;
const DEFINITION_HISTORY_PATH = "data/behavior_definition_events.jsonl";
const CONFIGURATION_HISTORY_PATH = "raw/cadence/behavior_configuration_events.jsonl";
const CORE_STATUSES = new Set(["unresolved", "completed", "not_completed"]);
const OCCURRENCE_STATES = new Set(["active", "cancelled"]);
const fields = (list: string) => new Set(["record_type", ...list.split(/\s+/).filter(Boolean)]);
const BEHAVIOR_FIELDS = fields(`behavior_id title description category success_definition expected_duration_minutes
  created_at_utc archived_at_utc source sensitivity extensions`);
const SCHEDULE_FIELDS = fields(`schedule_id behavior_id recurrence_profile recurrence timezone local_time window_start_local
  window_end_local active_from_local_date active_until_local_date anchor_local_date effective_from_utc effective_until_utc
  schedule_role schedule_group_id source extensions`);
const OCCURRENCE_FIELDS = fields(`occurrence_id behavior_id schedule_id scheduled_for_utc configuration_event_id local_date
  local_time timezone utc_offset_at_event due_window_start_utc due_window_end_utc generated_at_utc generation_rule_id
  occurrence_state current_status source extensions`);
const STATUS_EVENT_FIELDS = fields(`event_id occurrence_id behavior_id previous_status status status_semantics recorded_at_utc
  effective_at_utc local_date timezone utc_offset_at_event actor source note_id revises_event_id reason_code extensions`);

type JsonRecord = Record<string, unknown>;

const categories = [{ id: "category-grooming", name: "Grooming", sortOrder: 1,
  createdAt: "2026-05-01T12:00:00Z", updatedAt: "2026-05-01T12:00:00Z" }];
const conformanceBehavior = () => behavior({ emailReminderEnabled: true });
const conformanceOccurrences = () => [
  occurrence({ behaviorConfigurationEventId: "configuration-brush-initial" }),
  occurrence({ id: "occurrence-2", behaviorConfigurationEventId: "configuration-brush-initial", scheduledFor: "2026-06-08T15:00:00Z",
    status: "unresolved", statusMarkedAt: null, note: null, updatedAt: "2026-06-08T12:00:00Z" }),
];
const configurationEvent: ExportBehaviorConfigurationEventInput = {
  id: "configuration-brush-initial", behaviorId: "behavior-brush", eventKind: "baseline", previousConfiguration: null,
  nextConfiguration: {
    categoryId: "category-grooming",
    scheduleGraph: [{ recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 0,
      timeEntries: [{ kind: "exact", preset: null, startTime: "09:00", endTime: null, sortOrder: 0 }] }],
    browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true, timezone: DEFAULT_TIMEZONE,
  },
  changedFields: ["category_id", "schedule_graph", "browser_reminder_enabled", "email_reminder_enabled",
    "reminder_offset_minutes", "active", "timezone"],
  recordedAt: "2026-05-01T12:00:00Z", effectiveAt: "2026-05-01T12:00:00Z", effectiveLocalDate: "2026-05-01",
  timezone: DEFAULT_TIMEZONE, source: "system", reasonCode: "history_capture_started",
};

function resolveConformanceBundle(input: {
  includeTimeTracking?: boolean; timeSessions?: ExportTimeSessionInput[]; includeNotes?: boolean; dayNotes?: ExportDayNoteInput[];
} = {}) {
  return resolveExportBundle({
    profile: { timezone: DEFAULT_TIMEZONE, subjectId: "subject_test", producerName: "Cadence Tracker", producerVersion: "0.1.0" },
    categories,
    behaviors: [conformanceBehavior()],
    behaviorDefinitionEvents: [{
      id: "definition-brush-initial", behaviorId: "behavior-brush", previousTitle: null, nextTitle: "Brush teeth",
      previousDescription: null, nextDescription: "Night brushing", changedFields: ["title", "description"],
      recordedAt: "2026-05-01T12:00:00Z", source: "system", reason: "baseline_backfill",
      createdAt: "2026-05-01T12:00:00Z", updatedAt: "2026-05-01T12:00:00Z",
    }],
    behaviorConfigurationEvents: [configurationEvent],
    occurrences: conformanceOccurrences(),
    statusEvents: statusEvents(),
    reminderDeliveries: [
      reminderDelivery({ id: "delivery-planned", occurrenceId: "occurrence-2", channel: "browser_push",
        scheduledSendAt: "2026-06-08T14:30:00Z", sentAt: null, status: "pending", processingStartedAt: null,
        updatedAt: "2026-06-08T12:00:00Z" }),
      reminderDelivery({ scheduledSendAt: "2026-06-08T12:30:00Z", sentAt: "2026-06-08T12:31:00Z",
        processingStartedAt: "2026-06-08T12:30:01Z", updatedAt: "2026-06-08T12:31:00Z" }),
    ],
    now: EXPORT_NOW,
    timezone: DEFAULT_TIMEZONE,
    range: "all",
    includeNotes: input.includeNotes ?? false,
    includeTimeTracking: input.includeTimeTracking,
    timeSessions: input.timeSessions,
    dayNotes: input.dayNotes,
  }).behaviorLog;
}

const byPath = (bundle: ReturnType<typeof resolveConformanceBundle>) => {
  const map = new Map(bundle.files.map((file) => [file.path, file.content]));
  return { has: (path: string) => map.has(path), content: (path: string) => map.get(path),
    json: (path: string) => JSON.parse(map.get(path) ?? "") as JsonRecord, jsonl: (path: string) => parseJsonl(map.get(path) ?? "") };
};

async function expectReferenceValid(files: Parameters<typeof runReferenceValidator>[0], viaWrapper = false) {
  const result = await runReferenceValidator(files, { viaWrapper });
  expect(result.status, result.stderr || result.stdout).toBe(0);
  expect(result.stdout).toContain("BehaviorLog bundle valid:");
  return result;
}

describe("BehaviorLog core conformance", () => {
  it("includes day notes in Full JSON only when notes are included and inside the range", () => {
    const base = {
      profile: { timezone: DEFAULT_TIMEZONE, subjectId: "subject_test", producerName: "Cadence Tracker", producerVersion: "0.1.0" },
      categories, behaviors: [conformanceBehavior()], occurrences: conformanceOccurrences(), now: EXPORT_NOW, timezone: DEFAULT_TIMEZONE,
      dayNotes: [
        { id: "60000000-0000-4000-8000-000000000001", localDate: "2026-06-07", note: "Sick", createdAt: "2026-06-07T12:00:00Z", updatedAt: "2026-06-07T12:00:00Z" },
        { id: "60000000-0000-4000-8000-000000000004", localDate: "2026-01-02", note: "Old", createdAt: "2026-01-02T12:00:00Z", updatedAt: "2026-01-02T12:00:00Z" },
      ],
    };
    expect(resolveExportBundle({ ...base, range: "all", includeNotes: false }).jsonBackup.day_notes).toBeUndefined();
    expect(resolveExportBundle({ ...base, range: "all", includeNotes: true }).jsonBackup.day_notes?.map((note) => note.note)).toEqual(["Old", "Sick"]);
    expect(resolveExportBundle({ ...base, range: 30, includeNotes: true }).jsonBackup.day_notes).toEqual([{
      id: "60000000-0000-4000-8000-000000000001", local_date: "2026-06-07", note: "Sick",
      created_at: "2026-06-07T12:00:00Z", updated_at: "2026-06-07T12:00:00Z",
    }]);
  });

  it("exports day notes as one-day user reviews that pass the reference validator", async () => {
    const dayNotes: ExportDayNoteInput[] = [
      { id: "60000000-0000-4000-8000-000000000002", localDate: "2026-06-08", note: "Travel day", createdAt: "2026-06-08T12:00:00Z", updatedAt: "2026-06-08T13:00:00Z" },
      { id: "60000000-0000-4000-8000-000000000001", localDate: "2026-06-07", note: "Sick", createdAt: "2026-06-07T12:00:00Z", updatedAt: "2026-06-07T12:00:00Z" },
      { id: "60000000-0000-4000-8000-000000000003", localDate: "2026-06-06", note: null, createdAt: "2026-06-06T12:00:00Z", updatedAt: "2026-06-06T12:30:00Z" },
    ];
    expect(resolveConformanceBundle({ includeNotes: false, dayNotes }).files.some((file) => file.path === "data/reviews.jsonl")).toBe(false);
    const bundle = resolveConformanceBundle({ includeNotes: true, dayNotes });
    const files = byPath(bundle);
    const reviews = files.jsonl("data/reviews.jsonl");
    expect(reviews.map((review) => review.summary_markdown)).toEqual(["Sick", "Travel day"]);
    expect(reviews[0]).toMatchObject({
      record_type: "review", review_id: "60000000-0000-4000-8000-000000000001",
      period_start_local_date: "2026-06-07", period_end_local_date: "2026-06-07", review_role: "user",
      extensions: { "app.cadence": { day_note: true } },
    });
    expect(files.json("manifest.json").files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "data/reviews.jsonl", schema_ref: "#/$defs/Review" }),
    ]));
    expect(resolveBehaviorLogImportPreview({ files: bundle.files }).valid).toBe(true);
    await expectReferenceValid(bundle.files);
  });

  it("exports standard time tracking with matching privacy and profile declarations", async () => {
    const bundle = resolveConformanceBundle({ includeTimeTracking: true, timeSessions: [timeSession()] });
    const files = byPath(bundle);
    const manifest = files.json("manifest.json");
    const timingPath = "data/time_sessions.jsonl";

    expect(files.content(timingPath)).toContain('"record_type":"time_session"');
    expect(files.content(timingPath)).toContain('"started_at_utc"');
    expect(files.content(timingPath)).not.toContain("duration_seconds");
    expect(manifest.files).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: timingPath, required: false, schema_ref: "#/$defs/TimeSession" }),
    ]));
    expect(manifest.privacy).toMatchObject({ contains_time_tracking: true });
    expect(manifest.profiles).toContain("time_tracking");
    expect(bundle.files.some((file) => file.path.includes("occurrence_time_sessions"))).toBe(false);
    expect(resolveBehaviorLogImportPreview({ files: bundle.files }).valid).toBe(true);
    expect(previewBehaviorLogImportFromZip({ zip: createStoredZip(bundle.files) }).valid).toBe(true);
    expect((await expectReferenceValid(bundle.files)).stderr).not.toContain("Warnings:");
  });

  it("materializes Cadence output and passes the upstream reference validator snapshot", async () => {
    const bundle = resolveConformanceBundle();
    // The conformance wrapper script stays covered here; other tests call the validator directly.
    await expectReferenceValid(bundle.files, true);

    const preview = resolveBehaviorLogImportPreview({ files: bundle.files });
    const paths = bundle.files.map((file) => file.path);

    expect(preview.valid, JSON.stringify(preview.errors, null, 2)).toBe(true);
    expect(preview.summary).toMatchObject({ schemaVersion: "0.3.0-draft", behaviorCount: 1, scheduleCount: 1, occurrenceCount: 2,
      statusEventCount: 2, noteCount: 0, errorCount: 0, unsupportedFieldCount: 0 });
    expect(paths).toEqual(expect.arrayContaining(["data/interventions.jsonl", "data/intervention_rules.jsonl",
      DEFINITION_HISTORY_PATH, CONFIGURATION_HISTORY_PATH]));
    expect(paths.filter((path) => path.startsWith("raw/cadence/"))).toEqual([CONFIGURATION_HISTORY_PATH]);
    expect(preview.unsupportedFields).toEqual([]);
    expect(byPath(bundle).content("schema.json")).toBe(`${JSON.stringify(behaviorLogSchema, null, 2)}\n`);
  });

  it("satisfies Level 1 core record, reference, status, and extension checks", () => {
    const files = byPath(resolveConformanceBundle());
    const manifest = files.json("manifest.json");
    const behaviors = files.jsonl("data/behaviors.jsonl");
    const schedules = files.jsonl("data/schedules.jsonl");
    const occurrences = files.jsonl("data/occurrences.jsonl");
    const events = files.jsonl("data/status_events.jsonl");
    const interventions = files.jsonl("data/interventions.jsonl");
    const interventionRules = files.jsonl("data/intervention_rules.jsonl");

    for (const path of REQUIRED_CORE_FILES) expect(files.has(path), `${path} should be emitted`).toBe(true);
    expect(manifest).toMatchObject({
      format: "behaviorlog.bundle", schema_version: "0.3.0-draft",
      profiles: ["core", "intervention", "definition_history", "configuration_history"],
      rules: expect.objectContaining({ definition_history_policy: "event_sourced" }),
    });
    const manifestFiles = manifest.files as Array<{ path: string; sha256: string; required: boolean }>;
    for (const entry of manifestFiles) {
      expect(files.has(entry.path), `${entry.path} should exist`).toBe(true);
      expect(entry.sha256).toBe(sha256(files.content(entry.path) ?? ""));
    }
    expect(manifestFiles.find((entry) => entry.path === DEFINITION_HISTORY_PATH)).toMatchObject({ required: false });
    expect(files.jsonl(DEFINITION_HISTORY_PATH)).toEqual([expect.objectContaining({
      record_type: "behavior_definition_event", event_id: "definition-brush-initial", behavior_id: "behavior-brush",
      event_kind: "baseline", previous: null, next: { title: "Brush teeth", description: "Night brushing" },
      changed_fields: ["title", "description"],
    })]);

    const ids = (records: JsonRecord[], key: string) => {
      const values = records.map((record) => String(record[key]));
      expect(new Set(values).size).toBe(values.length);
      return new Set(values);
    };
    const behaviorIds = ids(behaviors, "behavior_id");
    const scheduleIds = ids(schedules, "schedule_id");
    const occurrenceIds = ids(occurrences, "occurrence_id");
    const eventIds = ids(events, "event_id");
    const ruleIds = ids(interventionRules, "rule_id");
    expect(interventions.every((record) => record.rule_id == null || ruleIds.has(String(record.rule_id)))).toBe(true);

    for (const [records, allowed] of [[behaviors, BEHAVIOR_FIELDS], [schedules, SCHEDULE_FIELDS],
      [occurrences, OCCURRENCE_FIELDS], [events, STATUS_EVENT_FIELDS]] as const) {
      for (const record of records) expect(Object.keys(record).filter((field) => !allowed.has(field))).toEqual([]);
    }
    for (const record of [...behaviors, ...schedules, ...occurrences]) {
      for (const field of Object.keys(record)) expect(field).not.toMatch(/^app\.|cadence/i);
      if (record.extensions !== undefined) expect(Object.keys(record.extensions as JsonRecord)).toEqual(["app.cadence"]);
    }

    const expectValidTimezone = (value: unknown) =>
      expect(() => Temporal.Instant.from("2026-01-01T00:00:00Z").toZonedDateTimeISO(String(value))).not.toThrow();
    const expectValidLocalDate = (value: unknown) => expect(() => Temporal.PlainDate.from(String(value))).not.toThrow();
    for (const schedule of schedules) {
      expect(behaviorIds.has(String(schedule.behavior_id))).toBe(true);
      expectValidTimezone(schedule.timezone);
    }
    for (const record of occurrences) {
      expect(behaviorIds.has(String(record.behavior_id))).toBe(true);
      expect(scheduleIds.has(String(record.schedule_id))).toBe(true);
      expect(CORE_STATUSES.has(String(record.current_status))).toBe(true);
      expect(OCCURRENCE_STATES.has(String(record.occurrence_state))).toBe(true);
      expectValidLocalDate(record.local_date);
      expectValidTimezone(record.timezone);
    }
    for (const event of events) {
      expect(occurrenceIds.has(String(event.occurrence_id))).toBe(true);
      expect(behaviorIds.has(String(event.behavior_id))).toBe(true);
      expect(CORE_STATUSES.has(String(event.status))).toBe(true);
      expect(String(event.status)).not.toBe("missed");
      expectValidLocalDate(event.local_date);
      expectValidTimezone(event.timezone);
      if (event.revises_event_id) expect(eventIds.has(String(event.revises_event_id))).toBe(true);
    }

    const occurrenceOneEvents = events.filter((event) => event.occurrence_id === "occurrence-1");
    expect(occurrences.find((record) => record.occurrence_id === "occurrence-1")?.current_status).toBe("not_completed");
    expect(occurrenceOneEvents.map((event) => event.status)).toEqual(["completed", "not_completed"]);
    expect(occurrenceOneEvents[1]).toMatchObject({ status_semantics: "explicit_user_correction", revises_event_id: "event-1" });
  });
});
