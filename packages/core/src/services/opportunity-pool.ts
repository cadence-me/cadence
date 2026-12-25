import { Temporal } from "@js-temporal/polyfill";

import type { BehaviorGraphRecord } from "../behavior-store";
import { runFieldsFromStored } from "../resolvers/behavior-run.resolver";
import {
  briefMoveItemBlocks,
  briefMoveLengthFromEstimate,
  type BriefMoveBlock,
  type BriefMoveDayItem,
} from "../resolvers/brief-move.resolver";
import { isBehaviorInOpportunityPool, suggestDefaultOpportunitySlot } from "../resolvers/opportunity.resolver";
import type { TimelineOccurrenceView, TimelineOpportunityPoolItem, TimelineView } from "../types/timeline";
import { storedBehaviorWhere } from "./behavior-where";
import { compareCodePoints, compareDisplayText } from "../text-order";

/** The Behaviors that can be added to today now, by title. The Timeline and the MCP Day view share it. */
export function listOpportunityPoolBehaviors<Behavior extends BehaviorGraphRecord>(behaviors: readonly Behavior[], now: Temporal.Instant): Behavior[] {
  return behaviors.filter((behavior) => isBehaviorInOpportunityPool({
    ...runFieldsFromStored(behavior), isOpportunity: behavior.is_opportunity === true,
  }, now)).sort((left, right) => compareDisplayText(left.title, right.title) || compareCodePoints(left.id, right.id));
}

/**
 * Behaviors of Opportunity: today's pool for the Timeline's Opportunity Basket. Each
 * Behavior gets a default start from today's open items under the shared free-slot rule.
 * Calendar events stay on the device, so a client that holds them can call
 * `suggestDefaultOpportunitySlot` again with those blocks added.
 */
export function resolveOpportunityPool(input: Readonly<{
  behaviors: readonly BehaviorGraphRecord[];
  timeline: TimelineView;
  now: Temporal.Instant;
  timezone: string;
}>): TimelineOpportunityPoolItem[] {
  const pool = listOpportunityPoolBehaviors(input.behaviors, input.now);
  if (pool.length === 0) return [];

  const today = input.timeline.todayLocalDate;
  const todayRows = todayOccurrences(input.timeline);
  const blocks = todayItemBlocks(input.timeline, input.timezone);
  const onToday = new Set(todayRows.map((row) => row.behaviorId));

  return pool.map((behavior) => {
    const lengthMinutes = lengthFor(behavior.id, input.timeline).minutes;
    const slot = suggestDefaultOpportunitySlot({ localDate: today, timezone: input.timezone, now: input.now, lengthMinutes, blocks });
    const where = readWhere(behavior);
    return {
      behaviorId: behavior.id,
      title: behavior.title,
      categoryName: behavior.category?.name ?? "No category",
      defaultDurationMinutes: behavior.default_duration_minutes ?? null,
      whereKind: where.where_kind,
      locationText: where.location_text,
      onToday: onToday.has(behavior.id),
      suggestedStart: { startsAt: slot.startsAt.toString(), localTime: slot.localTime, source: slot.source },
      lengthMinutes,
    };
  });
}

/**
 * The pool's default starts again, with the device's calendar events added as blocks.
 * Without events the server's suggestions stand.
 */
export function resuggestOpportunityPool(input: Readonly<{
  pool: readonly TimelineOpportunityPoolItem[];
  timeline: TimelineView;
  now: Temporal.Instant;
  calendarBusy: ReadonlyArray<Readonly<{ start: string; end: string; ref?: string }>>;
}>): TimelineOpportunityPoolItem[] {
  if (input.pool.length === 0 || input.calendarBusy.length === 0) return [...input.pool];
  const timezone = input.timeline.timezone;
  const blocks: BriefMoveBlock[] = [
    ...todayItemBlocks(input.timeline, timezone),
    ...input.calendarBusy.map((busy, index) => ({
      kind: "calendar" as const, ref: busy.ref ?? `calendar:${index}`,
      start: Temporal.Instant.from(busy.start), end: Temporal.Instant.from(busy.end),
    })),
  ];
  return input.pool.map((item) => {
    const slot = suggestDefaultOpportunitySlot({
      localDate: input.timeline.todayLocalDate, timezone, now: input.now, lengthMinutes: item.lengthMinutes, blocks,
    });
    return { ...item, suggestedStart: { startsAt: slot.startsAt.toString(), localTime: slot.localTime, source: slot.source } };
  });
}

function todayOccurrences(timeline: TimelineView): TimelineOccurrenceView[] {
  return timeline.daySections
    .filter((section) => section.localDate === timeline.todayLocalDate)
    .flatMap((section) => section.occurrences);
}

function todayItemBlocks(timeline: TimelineView, timezone: string): BriefMoveBlock[] {
  return briefMoveItemBlocks(todayOccurrences(timeline).flatMap((row) => dayItem(row, timeline, timezone)), null);
}

/** The Timeline's own estimate already holds the length order (Ticket 366). */
function lengthFor(behaviorId: string, timeline: TimelineView) {
  return briefMoveLengthFromEstimate(timeline.durationEstimates?.[behaviorId]);
}

function dayItem(row: TimelineOccurrenceView, timeline: TimelineView, timezone: string): BriefMoveDayItem[] {
  if (row.status !== "unresolved") return [];
  const start = Temporal.Instant.from(row.scheduledFor);
  const length = lengthFor(row.behaviorId, timeline);
  const scheduleKind = row.scheduleKind === "range" && row.scheduleEndTime ? "range" : "exact";
  const end = scheduleKind === "range"
    ? rangeEnd(start, row.localDate, row.scheduleEndTime as string, timezone)
    : start.add({ minutes: length.minutes });
  return [{
    occurrenceId: row.id, behaviorId: row.behaviorId, title: row.title, status: row.status,
    localDate: row.localDate, scheduleKind, start, end, length, alongside: false,
    revision: row.revision ?? "", behaviorRevision: "",
  }];
}

function rangeEnd(start: Temporal.Instant, localDate: string, endTime: string, timezone: string): Temporal.Instant {
  const end = Temporal.PlainDate.from(localDate)
    .toZonedDateTime({ timeZone: timezone, plainTime: Temporal.PlainTime.from(endTime) }).toInstant();
  return Temporal.Instant.compare(end, start) > 0 ? end : end.add({ hours: 24 });
}

function readWhere(behavior: BehaviorGraphRecord): ReturnType<typeof storedBehaviorWhere> {
  try {
    return storedBehaviorWhere(behavior);
  } catch {
    return { where_kind: null, location_text: null };
  }
}
