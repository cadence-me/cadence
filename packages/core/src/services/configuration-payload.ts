import type { Json } from "../types/json";
import type { BehaviorConfigurationEventPlan } from "../types/behavior-configuration-event";

export function toBehaviorConfigurationEventPlanPayload(
  plan: BehaviorConfigurationEventPlan,
): Json {
  // D33 (Ticket 363): the planner's history rule (withHistoryAlongside). Both snapshots
  // carry the alongside answer once either side has one; with no answer on either side
  // neither carries the key and no changed field names it, so the database stores an
  // unanswered Behavior's history as it did before the setting existed.
  const alongside = typeof plan.previousConfiguration?.alongside === "boolean"
    || typeof plan.nextConfiguration.alongside === "boolean";
  return {
    event_kind: plan.eventKind,
    previous_configuration: plan.previousConfiguration
      ? toBehaviorConfigurationSnapshotPayload(plan.previousConfiguration, { alongside })
      : null,
    next_configuration: toBehaviorConfigurationSnapshotPayload(
      plan.nextConfiguration, { alongside },
    ),
    changed_fields: alongside ? plan.changedFields : plan.changedFields.filter((field) => field !== "alongside"),
    recorded_at: plan.recordedAt,
    effective_at: plan.effectiveAt,
    effective_local_date: plan.effectiveLocalDate,
    timezone: plan.timezone,
    source: plan.source,
    reason_code: plan.reasonCode,
  };
}

export function toBehaviorConfigurationSnapshotPayload(
  snapshot: BehaviorConfigurationEventPlan["nextConfiguration"],
  /** Carry `alongside` even when unanswered (null). By default only an answer is carried. */
  options: Readonly<{ alongside?: boolean }> = {},
): Json {
  const alongside = typeof snapshot.alongside === "boolean" ? snapshot.alongside : null;
  return {
    category_id: snapshot.categoryId,
    location_text: snapshot.locationText ?? null,
    where_kind: snapshot.whereKind === undefined ? (snapshot.locationText ? "place" : null) : snapshot.whereKind,
    schedule_graph: snapshot.scheduleGraph.map((schedule) => ({
      recurrence_rule: schedule.recurrenceRule,
      sort_order: schedule.sortOrder,
      time_entries: schedule.timeEntries.map((entry) => ({
        kind: entry.kind,
        preset: entry.preset,
        start_time: entry.startTime,
        end_time: entry.endTime,
        sort_order: entry.sortOrder,
      })),
    })),
    browser_reminder_enabled: snapshot.browserReminderEnabled,
    email_reminder_enabled: snapshot.emailReminderEnabled,
    reminder_offset_minutes: snapshot.reminderOffsetMinutes,
    active: snapshot.active,
    timezone: snapshot.timezone,
    end: snapshot.end ? { on: snapshot.end.on, time: snapshot.end.time } : null,
    pause: snapshot.pause
      ? { from_on: snapshot.pause.fromOn, from_time: snapshot.pause.fromTime, back_on: snapshot.pause.backOn }
      : null,
    is_opportunity: snapshot.isOpportunity === true,
    parent_behavior_id: snapshot.parentBehaviorId ?? null,
    inherit_parent_schedule: snapshot.parentBehaviorId ? snapshot.inheritParentSchedule ?? false : false,
    ...(options.alongside || alongside !== null ? { alongside } : {}),
    ...(snapshot.routineSchedule ? { routine_schedule: snapshot.routineSchedule } : {}),
  };
}

// Cadence for Mac stores configuration snapshots in the camelCase shape of
// BehaviorConfigurationSnapshot. Account sync uploaded them unchanged, so hosted
// history holds both shapes (defect D2). Readers call this to get the hosted
// snake_case shape; snake_case input is returned unchanged.
export function toStoredConfigurationSnapshot(value: Json): Json {
  const snapshot = snapshotObject(value);
  if ("schedule_graph" in snapshot) return value;
  const schedules = snapshot.scheduleGraph;
  if (!Array.isArray(schedules)) throw new Error("Invalid configuration schedule graph.");
  return {
    category_id: snapshot.categoryId ?? null,
    ...(snapshot.routineSchedule ? { routine_schedule: snapshot.routineSchedule } : {}),
    location_text: snapshot.locationText ?? null,
    // Export assembly derives a missing Where from location text (Ticket 215).
    ...(snapshot.whereKind === undefined ? {} : { where_kind: snapshot.whereKind }),
    schedule_graph: schedules.map((item) => {
      const schedule = snapshotObject(item);
      if (!Array.isArray(schedule.timeEntries)) throw new Error("Invalid configuration time entries.");
      return {
        recurrence_rule: schedule.recurrenceRule ?? null,
        sort_order: schedule.sortOrder ?? null,
        time_entries: schedule.timeEntries.map((item) => {
          const entry = snapshotObject(item);
          return { kind: entry.kind ?? null, preset: entry.preset ?? null, start_time: entry.startTime ?? null,
            end_time: entry.endTime ?? null, sort_order: entry.sortOrder ?? null };
        }),
      };
    }),
    browser_reminder_enabled: snapshot.browserReminderEnabled ?? null,
    email_reminder_enabled: snapshot.emailReminderEnabled ?? null,
    reminder_offset_minutes: snapshot.reminderOffsetMinutes ?? null,
    active: snapshot.active ?? null,
    timezone: snapshot.timezone ?? null,
    // Ended and Paused: the Mac's camelCase pause becomes the hosted snake_case one.
    ...(snapshot.end === undefined ? {} : { end: snapshot.end ?? null }),
    ...(snapshot.pause === undefined ? {} : { pause: storedPause(snapshot.pause) }),
    ...(snapshot.isOpportunity === undefined ? {} : { is_opportunity: snapshot.isOpportunity ?? false }),
    ...(snapshot.parentBehaviorId === undefined ? {} : {
      parent_behavior_id: snapshot.parentBehaviorId ?? null,
      inherit_parent_schedule: snapshot.inheritParentSchedule ?? false,
    }),
    // D33 (Ticket 363): a Mac snapshot written since configuration history carries the answer.
    ...(snapshot.alongside === undefined ? {} : { alongside: snapshot.alongside ?? null }),
  };
}

function storedPause(value: Json | undefined): Json {
  if (value === null || value === undefined) return null;
  const pause = snapshotObject(value);
  if ("from_on" in pause) return value;
  return { from_on: pause.fromOn ?? null, from_time: pause.fromTime ?? null, back_on: pause.backOn ?? null };
}

function snapshotObject(value: Json | undefined): { [key: string]: Json | undefined } {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid configuration snapshot.");
  return value;
}
