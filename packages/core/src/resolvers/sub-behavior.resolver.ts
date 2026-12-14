import { recurrenceAnchorDate } from "./recurrence.resolver";
import type { BehaviorFields, BehaviorScheduleGraphMutation } from "../behavior-store";
import type { OccurrenceStatus } from "../types/database";
import type { Json } from "../types/json";
import type {
  RoutineSchedule,
  ParentSlotRollup,
  ParentSlotStatus,
  SubBehaviorLinkFacts,
  SubBehaviorLinkRejection,
  SubBehaviorLinkValidation,
  SubBehaviorRole,
} from "../types/sub-behavior";
import { compareCodePoints, compareDisplayText } from "../text-order";

export { SUB_BEHAVIOR_MAX_DEPTH } from "../types/sub-behavior";

export function isRoutineParent(value: unknown): value is Extract<RoutineSchedule, { kind: "parent" }> {
  return readRoutineSchedule(value)?.kind === "parent";
}

/** The DB, old backups and Mac projections can all supply an absent value. */
export function readRoutineSchedule(value: unknown): RoutineSchedule | null {
  if (!value || typeof value !== "object" || !("kind" in value)) return null;
  if (value.kind === "parent" && "times" in value && Array.isArray(value.times)) {
    const times = value.times;
    if (times.every(time => time && typeof time.slotId === "string" && typeof time.name === "string")) {
      return { kind: "parent", times: times.map(time => ({ slotId: time.slotId, name: time.name })) };
    }
  }
  if (value.kind === "follow" && "slotIds" in value && Array.isArray(value.slotIds)
    && value.slotIds.every(id => typeof id === "string")) {
    return { kind: "follow", slotIds: [...value.slotIds] };
  }
  return null;
}

const REJECTION_MESSAGES: Record<SubBehaviorLinkRejection, string> = {
  self_parent: "A Behavior can't be its own parent.",
  parent_not_found: "That parent Behavior wasn't found.",
  parent_is_sub_behavior: "A sub-behavior can't have sub-behaviors.",
  has_sub_behaviors: "A Behavior with sub-behaviors can't become a sub-behavior.",
  parent_archived: "An archived Behavior can't take sub-behaviors.",
  opportunity: "An opportunity Behavior can't be part of a routine.",
};

function reject(reason: SubBehaviorLinkRejection): SubBehaviorLinkValidation {
  return { ok: false, reason, message: REJECTION_MESSAGES[reason] };
}

function isLive(behavior: SubBehaviorLinkFacts): boolean {
  return !behavior.archivedAt;
}

/** Live (non-archived) sub-behaviors of one parent, in sibling order. */
export function listSubBehaviors<T extends SubBehaviorLinkFacts>(
  parentBehaviorId: string,
  behaviors: readonly T[],
  options: { includeArchived?: boolean } = {},
): T[] {
  return sortSubBehaviors(
    behaviors.filter((behavior) =>
      behavior.parentBehaviorId === parentBehaviorId &&
      behavior.id !== parentBehaviorId &&
      (options.includeArchived || isLive(behavior))),
  );
}

export function resolveSubBehaviorRole(
  behavior: SubBehaviorLinkFacts,
  behaviors: readonly SubBehaviorLinkFacts[],
): SubBehaviorRole {
  if (behavior.parentBehaviorId) return "sub_behavior";
  return isRoutineParent(behavior.routineSchedule) || listSubBehaviors(behavior.id, behaviors).length > 0 ? "parent" : "standalone";
}

/**
 * Depth-1 rule for setting `behaviorId`'s parent to `nextParentBehaviorId`. Null passes
 * (ungroup) unless an opportunity Behavior keeps sub-behaviors. Archived children still
 * count as children, so restoring one can never make a grandchild.
 *
 * Behaviors of Opportunity: an opportunity Behavior is never a parent or a sub-behavior.
 * `nextIsOpportunity` is the subject's flag after the write; without it the stored flag
 * in `behaviors` applies.
 */
export function validateSubBehaviorLink(input: {
  behaviorId: string;
  nextParentBehaviorId: string | null;
  behaviors: readonly SubBehaviorLinkFacts[];
  nextIsOpportunity?: boolean;
}): SubBehaviorLinkValidation {
  const parentId = input.nextParentBehaviorId;
  const subjectIsOpportunity = input.nextIsOpportunity
    ?? input.behaviors.find((behavior) => behavior.id === input.behaviorId)?.isOpportunity === true;
  const hasChildren = isRoutineParent(input.behaviors.find(behavior => behavior.id === input.behaviorId)?.routineSchedule) || input.behaviors.some((behavior) =>
    behavior.parentBehaviorId === input.behaviorId && behavior.id !== input.behaviorId);
  if (parentId === null) return subjectIsOpportunity && hasChildren ? reject("opportunity") : { ok: true };
  if (parentId === input.behaviorId) return reject("self_parent");
  const parent = input.behaviors.find((behavior) => behavior.id === parentId);
  if (!parent) return reject("parent_not_found");
  if (subjectIsOpportunity || parent.isOpportunity) return reject("opportunity");
  if (parent.parentBehaviorId) return reject("parent_is_sub_behavior");
  if (!isLive(parent)) return reject("parent_archived");
  if (hasChildren) return reject("has_sub_behaviors");
  return { ok: true };
}

export type SubBehaviorGraphViolation = Readonly<{
  behaviorId: string;
  reason: SubBehaviorLinkRejection;
}>;

/** Checks a whole account's links at once (imports, restores, sync). Archived parents pass. */
export function findSubBehaviorGraphViolations(
  behaviors: readonly SubBehaviorLinkFacts[],
): SubBehaviorGraphViolation[] {
  const byId = new Map(behaviors.map((behavior) => [behavior.id, behavior]));
  const violations: SubBehaviorGraphViolation[] = [];
  for (const behavior of behaviors) {
    const parentId = behavior.parentBehaviorId;
    if (!parentId) continue;
    const parent = byId.get(parentId);
    const reason: SubBehaviorLinkRejection | null =
      parentId === behavior.id ? "self_parent"
        : !parent ? "parent_not_found"
          : parent.parentBehaviorId ? "parent_is_sub_behavior"
            : behavior.isOpportunity || parent.isOpportunity ? "opportunity"
              : null;
    if (reason) violations.push({ behaviorId: behavior.id, reason });
  }
  return violations;
}

/**
 * A parent with live, active sub-behaviors generates no new Occurrences: its sub-behaviors
 * own the slot. Its past Occurrences stay as they are.
 */
export function parentOwnsOccurrenceGeneration(
  behavior: SubBehaviorLinkFacts,
  behaviors: readonly SubBehaviorLinkFacts[],
): boolean {
  if (behavior.parentBehaviorId) return true;
  if (isRoutineParent(behavior.routineSchedule)) return false;
  return !behaviors.some((candidate) =>
    candidate.parentBehaviorId === behavior.id &&
    candidate.id !== behavior.id &&
    isLive(candidate) &&
    candidate.active !== false);
}

export function hasActiveSubBehaviors(
  parentBehaviorId: string,
  behaviors: readonly SubBehaviorLinkFacts[],
): boolean {
  return !parentOwnsOccurrenceGeneration(
    { id: parentBehaviorId, parentBehaviorId: null },
    behaviors,
  );
}

export function compareSubBehaviors(
  left: Pick<SubBehaviorLinkFacts, "id" | "title" | "subBehaviorSortOrder">,
  right: Pick<SubBehaviorLinkFacts, "id" | "title" | "subBehaviorSortOrder">,
): number {
  return (left.subBehaviorSortOrder ?? 0) - (right.subBehaviorSortOrder ?? 0)
    || compareDisplayText(left.title ?? "", right.title ?? "")
    || compareCodePoints(left.id, right.id);
}

export function sortSubBehaviors<T extends Pick<SubBehaviorLinkFacts, "id" | "title" | "subBehaviorSortOrder">>(
  behaviors: readonly T[],
): T[] {
  return [...behaviors].sort(compareSubBehaviors);
}

/** Sort order for a sub-behavior added at the end of its siblings. */
export function nextSubBehaviorSortOrder(
  siblings: readonly Pick<SubBehaviorLinkFacts, "subBehaviorSortOrder">[],
): number {
  return siblings.reduce((max, sibling) => Math.max(max, (sibling.subBehaviorSortOrder ?? 0) + 1), 0);
}

/**
 * Dense sort orders for a requested sibling order. Ids must be exactly the current
 * siblings; returns only rows whose order changes.
 */
export function planSubBehaviorReorder(input: {
  siblings: readonly Pick<SubBehaviorLinkFacts, "id" | "subBehaviorSortOrder">[];
  orderedIds: readonly string[];
}): Array<{ id: string; subBehaviorSortOrder: number }> {
  const current = new Set(input.siblings.map((sibling) => sibling.id));
  const requested = new Set(input.orderedIds);
  if (requested.size !== input.orderedIds.length || requested.size !== current.size ||
    input.orderedIds.some((id) => !current.has(id))) {
    throw new Error("Sub-behavior order must list each sub-behavior once.");
  }
  const previous = new Map(input.siblings.map((sibling) => [sibling.id, sibling.subBehaviorSortOrder ?? 0]));
  return input.orderedIds.flatMap((id, index) =>
    previous.get(id) === index ? [] : [{ id, subBehaviorSortOrder: index }]);
}

/**
 * Derived rollup of one parent slot, derived from the sub-behaviors scheduled in it. Never a
 * fourth stored status: mixed slots read as `partial` with "2/3" progress.
 */
export function resolveParentSlotRollup(
  statuses: readonly OccurrenceStatus[],
): ParentSlotRollup {
  const completedCount = statuses.filter((status) => status === "completed").length;
  const notCompletedCount = statuses.filter((status) => status === "not_completed").length;
  const unresolvedCount = statuses.filter((status) => status === "unresolved").length;
  const totalCount = statuses.length;
  const status: ParentSlotStatus =
    totalCount === 0 || unresolvedCount === totalCount ? "unresolved"
      : completedCount === totalCount ? "completed"
        : notCompletedCount === totalCount ? "not_completed"
          : "partial";
  const progressLabel = `${completedCount}/${totalCount}`;
  return {
    status,
    completedCount,
    notCompletedCount,
    unresolvedCount,
    resolvedCount: completedCount + notCompletedCount,
    totalCount,
    progressLabel,
    statusLabel: status === "completed" ? "Completed"
      : status === "not_completed" ? "Not Completed"
        : status === "unresolved" ? "Unresolved"
          : progressLabel,
  };
}

/**
 * Marking a parent slot sets every sub-behavior Occurrence in it to one status. Returns the
 * rows that change, so the service writes them in one transaction.
 */
export function planParentSlotStatusChange<T extends { id: string; status: OccurrenceStatus }>(input: {
  occurrences: readonly T[];
  nextStatus: OccurrenceStatus;
}): T[] {
  return input.occurrences.filter((occurrence) => occurrence.status !== input.nextStatus);
}

export type MirroredScheduleFields = Pick<
  BehaviorFields,
  | "recurrence_rule"
  | "scheduled_time"
  | "timezone"
  | "end_on"
  | "end_time"
  | "pause_from_on"
  | "pause_from_time"
  | "pause_back_on"
>;

export type MirrorableBehavior = Readonly<{
  fields: MirroredScheduleFields;
  schedules: readonly BehaviorScheduleGraphMutation[];
}>;

/** When copying a schedule, carry the date its interval was counted from. */
export function withScheduleAnchor(graph: MirrorableBehavior, anchorDate?: string): MirrorableBehavior {
  if (!anchorDate) return graph;
  return {
    fields: { ...graph.fields, recurrence_rule: withRecurrenceAnchor(graph.fields.recurrence_rule, anchorDate) },
    schedules: graph.schedules.map(schedule => ({
      ...schedule, recurrence_rule: withRecurrenceAnchor(schedule.recurrence_rule, anchorDate),
    })),
  };
}

export function withRecurrenceAnchor(rule: Json, fallback?: string): Json {
  const anchorDate = recurrenceAnchorDate(rule, fallback);
  return anchorDate && rule && typeof rule === "object" && !Array.isArray(rule) ? { ...rule, anchorDate } : rule;
}

/** Restrict the effective graph to named slots, preserving recurrence and local order. */
export function selectedParentSchedule(parent: MirrorableBehavior, selected?: readonly string[]): MirrorableBehavior {
  if (!selected) return parent;
  const ids = new Set(selected);
  const schedules = ordered(parent.schedules).flatMap(schedule => {
    const slots = ordered(schedule.slots).filter(slot => slot.id && ids.has(slot.id));
    return slots.length ? [{ ...schedule, slots: slots.map((slot, sort_order) => ({ ...slot, sort_order })) }] : [];
  }).map((schedule, sort_order) => ({ ...schedule, sort_order }));
  const first = schedules[0];
  return {
    fields: { ...parent.fields, recurrence_rule: first?.recurrence_rule ?? null,
      scheduled_time: first?.slots[0]?.start_time ?? null },
    schedules,
  };
}

/**
 * B35 (Ticket 405): rows that share a position (stored before the merge kept positions
 * unique) are numbered by their order, so a mirror never copies a duplicate position.
 */
function positioned<T extends { sort_order: number }>(rows: readonly T[]): T[] {
  if (new Set(rows.map(({ sort_order }) => sort_order)).size === rows.length) return [...rows];
  return rows.map((row, sort_order) => ({ ...row, sort_order }));
}

function ordered<T extends { sort_order: number }>(rows: readonly T[]): T[] {
  return [...rows].sort((left, right) => left.sort_order - right.sort_order);
}

/** Map the old parent's stable IDs to the child's own rows before applying an edit.
 * Legacy graphs without an ID keep the existing positional mapping. */
export function mirrorParentSchedule(input: {
  parent: MirrorableBehavior;
  childSchedules?: readonly BehaviorScheduleGraphMutation[];
  previousParent?: MirrorableBehavior;
}): { fields: MirroredScheduleFields; schedules: BehaviorScheduleGraphMutation[] } {
  const children = ordered(input.childSchedules ?? []);
  const oldParent = ordered(input.previousParent?.schedules ?? []);
  const schedules = positioned(ordered(input.parent.schedules)).map((schedule, index) => {
    const previousIndex = schedule.id && input.previousParent
      ? oldParent.findIndex(item => item.id === schedule.id) : index;
    const existing = children[previousIndex];
    const childSlots = ordered(existing?.slots ?? []);
    const previousSlots = ordered(oldParent[previousIndex]?.slots ?? []);
    return {
      id: existing?.id ?? null,
      recurrence_rule: schedule.recurrence_rule,
      sort_order: schedule.sort_order,
      slots: positioned(ordered(schedule.slots)).map((slot, slotIndex) => {
        const oldIndex = slot.id && input.previousParent ? previousSlots.findIndex(item => item.id === slot.id) : slotIndex;
        return { ...slot, id: childSlots[oldIndex]?.id ?? null };
      }),
    };
  });
  const { recurrence_rule, scheduled_time, timezone, end_on, end_time, pause_from_on, pause_from_time, pause_back_on } = input.parent.fields;
  return { schedules, fields: { recurrence_rule, scheduled_time, timezone, end_on: end_on ?? null, end_time: end_time ?? null,
    pause_from_on: pause_from_on ?? null, pause_from_time: pause_from_time ?? null, pause_back_on: pause_back_on ?? null } };
}

/** True when a child's stored schedule already matches its parent's, ignoring row ids. */
export function scheduleMatchesParent(input: {
  parent: MirrorableBehavior;
  child: MirrorableBehavior;
}): boolean {
  return mirrorKey(input.parent) === mirrorKey(input.child);
}

type ScheduleMirror = {
  behaviorId: string;
  fields: MirroredScheduleFields & Partial<Pick<BehaviorFields, "inherit_parent_schedule" | "routine_schedule">>;
  schedules: BehaviorScheduleGraphMutation[];
};

/**
 * Children that inherit the parent's schedule and drift from it, with the mirror each one
 * should store. Custom-schedule children are left alone.
 */
export function planInheritedScheduleMirrors<T extends MirrorableBehavior & {
  id: string;
  inheritParentSchedule: boolean;
  routineSchedule?: RoutineSchedule | null;
}>(input: {
  parent: MirrorableBehavior;
  previousParent?: MirrorableBehavior;
  children: readonly T[];
  parentAnchor?: string;
}): ScheduleMirror[] {
  const results: ScheduleMirror[] = [];
  for (const child of input.children) {
    if (!child.inheritParentSchedule) continue;
    const selected = child.routineSchedule?.kind === "follow" ? child.routineSchedule.slotIds : undefined;
    const parent = selectedParentSchedule(input.parent, selected);
    const remaining = parent.schedules.flatMap(rule => rule.slots.flatMap(slot => slot.id ? [slot.id] : []));
    if (!parent.schedules.length && parent.fields.scheduled_time === null) {
      // The final shared time disappeared. Keep this child's graph and its history in place.
      const independent = withScheduleAnchor(child, input.parentAnchor);
      results.push({ behaviorId: child.id, fields: { ...mirrorParentSchedule({ parent: independent }).fields, inherit_parent_schedule: false, routine_schedule: null },
        schedules: [...independent.schedules] });
      continue;
    }
    const selectionShrank = selected !== undefined && remaining.length !== selected.length;
    if (!selectionShrank && scheduleMatchesParent({ parent, child })) continue;
    const previousParent = input.previousParent && selectedParentSchedule(input.previousParent, selected);
    const mirror: ScheduleMirror = { behaviorId: child.id,
      ...mirrorParentSchedule({ parent, previousParent, childSchedules: child.schedules }) };
    if (selectionShrank) mirror.fields.routine_schedule = { kind: "follow", slotIds: remaining };
    results.push(mirror);
  }
  return results;
}

function mirrorKey(behavior: MirrorableBehavior): string {
  const fields = behavior.fields;
  return JSON.stringify({
    recurrence: stableJson(fields.recurrence_rule),
    time: fields.scheduled_time,
    timezone: fields.timezone,
    end: [fields.end_on ?? null, fields.end_time ?? null],
    pause: [fields.pause_from_on ?? null, fields.pause_from_time ?? null, fields.pause_back_on ?? null],
    schedules: [...behavior.schedules]
      .sort((left, right) => left.sort_order - right.sort_order)
      .map((schedule) => ({
        recurrence: stableJson(schedule.recurrence_rule),
        sort: schedule.sort_order,
        slots: [...schedule.slots]
          .sort((left, right) => left.sort_order - right.sort_order)
          .map((slot) => [slot.kind, slot.preset, slot.start_time, slot.end_time, slot.sort_order]),
      })),
  });
}

function stableJson(value: Json): Json {
  if (Array.isArray(value)) return value.map(stableJson);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([, nested]) => nested !== undefined)
      .sort(([left], [right]) => compareCodePoints(left, right))
      .map(([key, nested]) => [key, stableJson(nested as Json)]));
  }
  return value;
}
