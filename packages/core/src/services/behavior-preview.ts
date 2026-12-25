import type {
  BehaviorCreateCommit, BehaviorDataStore, BehaviorFields, BehaviorGraphRecord, BehaviorScheduleGraphMutation, BehaviorUpdateCommit,
} from "../behavior-store";

/**
 * A Behavior store that writes to memory only (Ticket 435). `createBehavior`,
 * `createBehaviorGroup` and `updateBehavior` run against it unchanged, so a preview obeys
 * every rule the save obeys and touches no saved record.
 */
export function createBehaviorPreviewStore(input: Readonly<{
  /** The account's Behaviors as they are now. Never changed. */
  behaviors: readonly BehaviorGraphRecord[];
  categories: readonly { id: string; name: string }[];
  recordedAt: string;
  newId: () => string;
}>): BehaviorDataStore {
  const rows = new Map(input.behaviors.map((row) => [row.id, row]));

  const save = (
    identity: Pick<BehaviorGraphRecord, "id" | "user_id" | "created_at" | "current_configuration_event_id">,
    fields: BehaviorFields, graph: readonly BehaviorScheduleGraphMutation[],
  ): BehaviorGraphRecord => {
    const stamps = { user_id: identity.user_id, behavior_id: identity.id, created_at: input.recordedAt, updated_at: input.recordedAt };
    const schedules = graph.map((schedule) => {
      const id = schedule.id ?? input.newId();
      return {
        ...stamps, id, recurrence_rule: schedule.recurrence_rule, sort_order: schedule.sort_order,
        schedule_slots: schedule.slots.map((slot) => ({ ...stamps, ...slot, id: slot.id ?? input.newId(), behavior_schedule_id: id })),
      };
    });
    const row: BehaviorGraphRecord = {
      ...fields, id: identity.id, user_id: identity.user_id, created_at: identity.created_at,
      current_configuration_event_id: identity.current_configuration_event_id, updated_at: input.recordedAt,
      category: input.categories.find((category) => category.id === fields.category_id) ?? null,
      schedules, schedule_slots: schedules.flatMap((schedule) => schedule.schedule_slots),
    };
    rows.set(row.id, row);
    return row;
  };
  const create = ({ behavior, schedules }: BehaviorCreateCommit) => save({
    id: behavior.id ?? input.newId(), user_id: behavior.user_id, created_at: input.recordedAt, current_configuration_event_id: null,
  }, behavior, schedules);
  const update = ({ behaviorId, behavior, schedules }: BehaviorUpdateCommit) => {
    const current = rows.get(behaviorId);
    return current ? save(current, behavior, schedules) : null;
  };

  return {
    getBehaviorById: async (id) => rows.get(id) ?? null,
    listBehaviors: async () => [...rows.values()],
    createBehaviorWithAtomicScheduleGraph: async (commit) => create(commit),
    createBehaviorGroupWithAtomicScheduleGraphs: async (commits) => commits.map(create),
    updateBehaviorWithAtomicScheduleGraph: async (commit) => update(commit),
    updateBehaviorGroupWithAtomicScheduleGraphs: async (commits) => commits.map(update),
  };
}
