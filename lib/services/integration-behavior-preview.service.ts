import { Temporal } from "@js-temporal/polyfill";
import {
  validateOperationInput, type BehaviorOutput, type IntegrationOperationInput, type ScheduleInput, type TimeEntryInput,
} from "@cadence/core/integration";
import type { BehaviorDataStore, BehaviorGraphRecord } from "@cadence/core/behavior-store";
import {
  behaviorScheduleText, resolveBehaviorPreviewDetails, resolveBehaviorPreviewEdit, type BehaviorPreviewDetail, type BehaviorPreviewEdit,
} from "@cadence/core/resolvers/behavior-preview.resolver";
import { isRoutineParent, sortSubBehaviors } from "@cadence/core/resolvers/sub-behavior.resolver";
import { createBehaviorPreviewStore } from "@cadence/core/services/behavior-preview";
import { toBehaviorView } from "@cadence/core/services/behavior-views";
import { createBehavior, createBehaviorGroup, updateBehavior } from "@cadence/core/services/behavior.service";
import { DEFAULT_TIMEZONE } from "@cadence/core/types/recurrence";
import { listBehaviorCategories, type BehaviorWithCategory } from "@/lib/db/behaviors.repo";
import type { IntegrationContext } from "@/lib/integrations/request-context";
import { getBehaviorReadDataForUser } from "./behavior.service";
import { integrationContractOptions } from "./integration-contract-options";
import { integrationInstant, serializeIntegrationBehavior } from "./integration-read-serialization";
import { IntegrationReadError } from "./integration-read.service";
import { createBehaviorGroupValues, createBehaviorValues, mapError, updateBehaviorValues } from "./integration-write.service";

type CreateInput = IntegrationOperationInput<"create_behavior">;
type UpdateInput = IntegrationOperationInput<"update_behavior">;

/** A Behavior as `preview_behavior` shows it before the person confirms (Ticket 435, D44). */
export type IntegrationBehaviorPreview = {
  mode: "create" | "update";
  /** Names this proposal. The view's create call uses it as its idempotency key. */
  proposal_id: string;
  title: string;
  details: BehaviorPreviewDetail[];
  steps: { title: string; follows_parent: boolean; schedule: string | null }[];
  edit: BehaviorPreviewEdit & {
    /** The one schedule the edit controls change, as the write takes it. */
    schedules: ScheduleInput[] | null;
  };
  /** The exact call that saves what is shown. */
  write: { tool: "create_behavior"; arguments: CreateInput } | { tool: "update_behavior"; arguments: UpdateInput };
};

function scheduleInput(schedule: BehaviorOutput["schedules"][number]): ScheduleInput {
  const id = <T extends { id: string }>(row: T) => (row.id ? { id: row.id } : {});
  return {
    ...id(schedule), recurrence: schedule.recurrence,
    time_entries: schedule.time_entries.map((entry): TimeEntryInput => entry.kind === "exact"
      ? { ...id(entry), kind: "exact", start_time: entry.start_time }
      : entry.preset ? { ...id(entry), kind: "range", preset: entry.preset }
        : { ...id(entry), kind: "range", start_time: entry.start_time, end_time: entry.end_time! }),
  };
}

function checkedInput<N extends "create_behavior" | "update_behavior">(name: N, value: unknown): IntegrationOperationInput<N> {
  const checked = validateOperationInput(name, value, integrationContractOptions());
  if (checked.ok) return checked.value;
  throw new IntegrationReadError(checked.error.code, checked.error.message, { fieldErrors: checked.error.field_errors });
}

/**
 * Runs a proposed create or update through the rules the write runs, against a store in
 * memory. A proposal the write would refuse is refused here with the same code.
 */
export async function getIntegrationBehaviorPreview(
  context: IntegrationContext, input: { create?: unknown; update?: unknown },
): Promise<IntegrationBehaviorPreview> {
  if ((input.create === undefined) === (input.update === undefined)) {
    throw new IntegrationReadError("invalid_input", "Send either `create` or `update`, not both.");
  }
  const [{ behaviors, profileTimezone }, categories] = await Promise.all([
    getBehaviorReadDataForUser(context.supabase, context.userId), listBehaviorCategories(context.supabase, context.userId),
  ]);
  const recordedAt = context.now.toISOString();
  const now = Temporal.Instant.from(recordedAt);
  const newId = () => crypto.randomUUID();
  const store = createBehaviorPreviewStore({ behaviors: behaviors as BehaviorGraphRecord[], categories, recordedAt, newId });
  const checkCategory = (id: string | null) => {
    if (id && !categories.some((category) => category.id === id)) throw new IntegrationReadError("not_found", "Choose a category from this account.");
  };

  try {
    let before: BehaviorWithCategory | null = null;
    let afterId: string;
    let write: IntegrationBehaviorPreview["write"];
    if (input.create !== undefined) {
      const args = checkedInput("create_behavior", input.create);
      const account = { userId: context.userId, timezone: profileTimezone ?? DEFAULT_TIMEZONE, recordedAt, newId };
      if (args.sub_behaviors) {
        const values = createBehaviorGroupValues(args);
        checkCategory(values.parent.categoryId);
        afterId = (await createBehaviorGroup(store, { ...values, ...account })).parent.id;
      } else {
        const values = createBehaviorValues(args, behaviors);
        checkCategory(values.categoryId);
        afterId = (await createBehavior(store, { values, ...account })).id;
      }
      write = { tool: "create_behavior", arguments: args };
    } else {
      const { behavior_id: id } = input.update as { behavior_id: string };
      before = behaviors.find((row) => row.id === id) ?? null;
      if (!before) throw new IntegrationReadError("not_found", "This Behavior does not exist in your account.");
      // The person confirms against what Cadence holds now, so the save carries this revision.
      const args = checkedInput("update_behavior", { ...(input.update as object), expected_revision: integrationInstant(before.updated_at) });
      const values = updateBehaviorValues(args, before);
      checkCategory(values.categoryId);
      await updateBehavior(store, { behaviorId: id, values, expectedUpdatedAt: before.updated_at, recordedAt, newArchiveNoteId: newId(), newId });
      afterId = id;
      write = { tool: "update_behavior", arguments: args };
    }
    return await present({ store, before, afterId, write, now });
  } catch (error) {
    if (error instanceof IntegrationReadError) throw error;
    const mapped = mapError(error);
    throw new IntegrationReadError(mapped.code, mapped.message, { fieldErrors: mapped.field_errors });
  }
}

async function present({ store, before, afterId, write, now }: {
  store: BehaviorDataStore; before: BehaviorWithCategory | null; afterId: string; write: IntegrationBehaviorPreview["write"]; now: Temporal.Instant;
}): Promise<IntegrationBehaviorPreview> {
  const rows = await store.listBehaviors!();
  const after = rows.find((row) => row.id === afterId)!;
  const view = toBehaviorView(after, now);
  const children = sortSubBehaviors(rows.filter((row) => row.parent_behavior_id === afterId && row.active)
    .map((row) => ({ id: row.id, title: row.title, subBehaviorSortOrder: row.sub_behavior_sort_order ?? 0, row })));
  const edit = resolveBehaviorPreviewEdit(view, children.length > 0 || isRoutineParent(after.routine_schedule));
  const editsSchedule = edit.start_time !== null || edit.days_of_week !== null;
  return {
    mode: before ? "update" : "create",
    proposal_id: crypto.randomUUID(),
    title: view.title,
    details: resolveBehaviorPreviewDetails({
      before: before && toBehaviorView(before as BehaviorGraphRecord, now), after: view,
      parentTitle: rows.find((row) => row.id === after.parent_behavior_id)?.title ?? null,
    }),
    steps: children.map(({ row }) => ({
      title: row.title, follows_parent: row.inherit_parent_schedule === true, schedule: behaviorScheduleText(toBehaviorView(row, now)),
    })),
    edit: {
      ...edit,
      schedules: !editsSchedule ? null : write.arguments.schedules
        ?? serializeIntegrationBehavior(before!, null, now).schedules.map(scheduleInput),
    },
    write,
  };
}
