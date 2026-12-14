import { Temporal } from "@js-temporal/polyfill";

import { resolveExportBundle } from "../../lib/resolvers/export.resolver";
import type {
  BehaviorLogFile,
  ExportBehaviorConfigurationEventInput,
  ExportBehaviorInput,
  ExportCategoryInput,
  ExportDayNoteInput,
  ExportOccurrenceInput,
  ExportPeriodInput,
  ExportReminderDeliveryInput,
  ExportStatusEventInput,
  ExportTimeSessionInput,
} from "../../lib/types/export";
import { DEFAULT_TIMEZONE } from "../../lib/types/recurrence";

/** Export-resolver inputs for the canonical "Brush teeth" Behavior used by the BehaviorLog tests. */
export const EXPORT_NOW = Temporal.Instant.from("2026-06-08T16:00:00Z");
export const GROOMING: ExportCategoryInput[] = [{ id: "category-grooming", name: "Grooming", sortOrder: 1 }];

type Slot = ExportBehaviorInput["scheduleSlots"][number];

export function slot(overrides: Partial<Slot> = {}): Slot {
  return { id: "slot-brush", kind: "exact", preset: null, startTime: "22:00", endTime: null, sortOrder: 0, label: "10:00 PM", ...overrides };
}

export function behavior(overrides: Partial<ExportBehaviorInput> = {}): ExportBehaviorInput {
  return {
    id: "behavior-brush", categoryId: "category-grooming", categoryName: "Grooming",
    title: "Brush teeth", description: "Night brushing",
    recurrenceRule: { frequency: "daily", interval: 1 }, scheduledTime: "22:00", scheduleSlots: [slot()],
    timezone: DEFAULT_TIMEZONE, browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0,
    active: true, archivedAt: null, createdAt: "2026-05-01T12:00:00Z", updatedAt: "2026-05-01T12:00:00Z",
    ...overrides,
  };
}

/** A not-completed 9:00 AM Occurrence on 2026-06-08 with a user note. */
export function occurrence(overrides: Partial<ExportOccurrenceInput> = {}): ExportOccurrenceInput {
  return {
    id: "occurrence-1", behaviorId: "behavior-brush", behaviorScheduleSlotId: "slot-brush",
    scheduledFor: "2026-06-08T13:00:00Z", scheduledTimeLabel: "9:00 AM", scheduleKind: "exact", schedulePreset: null,
    scheduleStartTime: "09:00", scheduleEndTime: null, localDate: "2026-06-08",
    status: "not_completed", completedAt: null, statusMarkedAt: "2026-06-08T14:10:00Z", note: "Skipped before work.",
    createdAt: "2026-06-08T12:00:00Z", updatedAt: "2026-06-08T14:10:00Z",
    ...overrides,
  };
}

export function statusEvent(overrides: Partial<ExportStatusEventInput> = {}): ExportStatusEventInput {
  return {
    id: "event-1", occurrenceId: "occurrence-1", behaviorId: "behavior-brush",
    previousStatus: "unresolved", status: "completed", statusSemantics: "explicit_user_mark",
    recordedAt: "2026-06-08T13:05:00Z", effectiveAt: "2026-06-08T13:05:00Z", localDate: "2026-06-08",
    timezone: DEFAULT_TIMEZONE, sourceCaptureMethod: "manual_tap", sourceConfidence: "high",
    revisesEventId: null, reasonCode: null,
    ...overrides,
  };
}

/** A completed mark (event-1) followed by a medium-confidence correction to not completed (event-2). */
export function statusEvents(overrides: Partial<ExportStatusEventInput>[] = []): ExportStatusEventInput[] {
  return [
    statusEvent(),
    statusEvent({
      id: "event-2", previousStatus: "completed", status: "not_completed", statusSemantics: "explicit_user_correction",
      recordedAt: "2026-06-08T14:10:00Z", effectiveAt: "2026-06-08T14:10:00Z", sourceConfidence: "medium",
      revisesEventId: "event-1", reasonCode: "user_correction",
    }),
  ].map((event, index) => ({ ...event, ...overrides[index] }));
}

export function reminderDelivery(overrides: Partial<ExportReminderDeliveryInput> = {}): ExportReminderDeliveryInput {
  return {
    id: "delivery-1", occurrenceId: "occurrence-1", channel: "email",
    scheduledSendAt: "2026-06-08T12:45:00Z", sentAt: "2026-06-08T12:46:00Z", status: "sent", error: null,
    processingStartedAt: "2026-06-08T12:45:01Z", createdAt: "2026-06-08T12:00:00Z", updatedAt: "2026-06-08T12:46:00Z",
    ...overrides,
  };
}

export function timeSession(overrides: Partial<ExportTimeSessionInput> = {}): ExportTimeSessionInput {
  return { id: "session-1", occurrenceId: "occurrence-1", behaviorId: "behavior-brush",
    startedAt: "2026-06-08T13:00:00Z", stoppedAt: null, ...overrides };
}

export type BundleFilesInput = {
  behaviors?: ExportBehaviorInput[];
  behaviorConfigurationEvents?: ExportBehaviorConfigurationEventInput[];
  occurrences?: ExportOccurrenceInput[];
  statusEvents?: ExportStatusEventInput[];
  reminderDeliveries?: ExportReminderDeliveryInput[];
  timeSessions?: ExportTimeSessionInput[];
  dayNotes?: ExportDayNoteInput[];
  periods?: ExportPeriodInput[];
  includeArchived?: boolean;
  includeNotes?: boolean;
  nativeReminders?: boolean;
  categories?: ExportCategoryInput[];
};

/** Exported BehaviorLog files for the Brush teeth fixture over the last 30 days, notes included. */
export function bundleFiles(input: BundleFilesInput = {}): BehaviorLogFile[] {
  return resolveExportBundle({
    profile: {
      ...(input.nativeReminders === undefined ? {} : { reminderChannel: input.nativeReminders ? "other" : "browser_push" }),
      timezone: DEFAULT_TIMEZONE, subjectId: "subject_test",
    },
    categories: input.categories ?? GROOMING,
    behaviors: input.behaviors ?? [behavior()],
    behaviorConfigurationEvents: input.behaviorConfigurationEvents,
    occurrences: input.occurrences ?? [occurrence()],
    statusEvents: input.statusEvents ?? statusEvents(),
    reminderDeliveries: input.reminderDeliveries,
    timeSessions: input.timeSessions,
    ...(input.dayNotes ? { dayNotes: input.dayNotes } : {}),
    ...(input.periods ? { periods: input.periods } : {}),
    now: EXPORT_NOW,
    timezone: DEFAULT_TIMEZONE,
    range: "30",
    includeArchived: input.includeArchived,
    includeNotes: input.includeNotes ?? true,
    includeTimeTracking: Boolean(input.timeSessions),
  }).behaviorLog.files;
}
