import { randomUUID } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { expect } from "vitest";
import { createBehaviorGroup, updateBehavior } from "@cadence/core/services/behavior.service";
import { toBehaviorView } from "@cadence/core/services/behavior-views";
import { createBehaviorStore } from "@/lib/db/behavior-store";
import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { parseBehaviorFormData } from "@/lib/services/behavior-form";
import { syncUserOccurrences } from "@/lib/services/occurrence.service";
import { behaviorViewFormData, parseBehaviorGroupFormData } from "@/components/behaviors/sub-behavior-form-data";

export async function exerciseHostedParentSchedules(client: AppSupabaseClient, userId: string) {
  const store = createBehaviorStore(client, userId);
  const morning = randomUUID();
  const evening = randomUUID();
  const now = () => new Date().toISOString();
  const form = new FormData();
  for (const [key, value] of Object.entries({
    title: "Supplements and medications", routine_schedule_mode: "parent", behavior_schedule_count: "1", browser_reminder: "on",
    schedule_0_recurrence_kind: "daily", schedule_0_daily_interval: "1", schedule_0_time_entry_count: "2",
    schedule_0_time_entry_id_0: morning, schedule_0_time_entry_kind_0: "exact", schedule_0_time_entry_exact_time_0: "08:00",
    schedule_0_time_entry_id_1: evening, schedule_0_time_entry_kind_1: "exact", schedule_0_time_entry_exact_time_1: "20:00",
    [`routine_name_${morning}`]: "Morning", [`routine_name_${evening}`]: "Evening",
    sub_behavior_count: "3", sub_behavior_0_title: "Supplement A", sub_behavior_1_title: "Medication B",
    sub_behavior_0_inherit: "true", sub_behavior_0_routine_schedule_mode: "follow", sub_behavior_0_routine_slot_id: morning,
    sub_behavior_1_inherit: "true", sub_behavior_1_routine_schedule_mode: "follow", sub_behavior_1_routine_slot_id: morning,
    sub_behavior_2_title: "Supplement C", sub_behavior_2_inherit: "false", sub_behavior_2_time: "12:00",
  })) form.set(key, value);
  form.append("sub_behavior_1_routine_slot_id", evening);
  const group = await createBehaviorGroup(store, {
    userId, timezone: "America/New_York", recordedAt: now(), newId: randomUUID, ...parseBehaviorGroupFormData(form),
  });
  const times = async (id: string) => (await store.getBehaviorById(id))!.schedule_slots
    .map(slot => slot.start_time.slice(0, 5)).sort();
  const [a, b, c] = group.subBehaviors;
  expect(await times(a!.id)).toEqual(["08:00"]);
  expect(await times(b!.id)).toEqual(["08:00", "20:00"]);
  expect(await times(c!.id)).toEqual(["12:00"]);

  const nextDay = Temporal.Now.zonedDateTimeISO("America/New_York").add({ days: 1 }).startOfDay();
  const memberIds = [group.parent.id, ...group.subBehaviors.map(child => child.id)];
  const sync = () => syncUserOccurrences(client, userId, { now: nextDay.toInstant(), horizonDays: 0 });
  const readOccurrences = async () => {
    const result = await client.from("occurrences").select("id,behavior_id,schedule_start_time").in("behavior_id", memberIds)
      .eq("local_date", nextDay.toPlainDate().toString()).order("schedule_start_time").order("behavior_id");
    if (result.error) throw result.error;
    return result.data;
  };
  await sync();
  const original = await readOccurrences();
  expect(original).toHaveLength(4);
  expect(original.map(row => row.behavior_id).sort()).toEqual([a!.id, b!.id, c!.id, b!.id].sort());
  const reminders = await client.from("reminder_deliveries").select("occurrence_id,status")
    .in("occurrence_id", original.map(row => row.id)).eq("status", "pending").eq("channel", "browser_push");
  expect(reminders.error).toBeNull();
  expect(reminders.data?.map(row => row.occurrence_id).sort()).toEqual(original.map(row => row.id).sort());

  form.set("behavior_id", group.parent.id);
  form.set("active", "on");
  form.set("behavior_schedule_id_0", group.parent.schedules![0]!.id);
  form.set("schedule_0_time_entry_exact_time_0", "09:15");
  const update = async (id: string, data: FormData) => {
    const current = (await store.getBehaviorById(id))!;
    return updateBehavior(store, { behaviorId: id, expectedUpdatedAt: current.updated_at, recordedAt: now(),
      values: parseBehaviorFormData(data, { mode: "update" }), newId: randomUUID });
  };
  await update(group.parent.id, form);
  expect(await times(a!.id)).toEqual(["09:15"]);
  expect(await times(b!.id)).toEqual(["09:15", "20:00"]);
  expect(await times(c!.id)).toEqual(["12:00"]);
  await sync();
  const afterTimeEdit = await readOccurrences();

  form.set("behavior_schedule_count", "0");
  await update(group.parent.id, form);
  for (const child of group.subBehaviors) {
    const current = (await store.getBehaviorById(child.id))!;
    expect(current).toMatchObject({ parent_behavior_id: group.parent.id, inherit_parent_schedule: false });
    expect(current.schedule_slots.map(slot => slot.id)).toEqual(child.schedule_slots.map(slot => slot.id));
    await update(child.id, behaviorViewFormData(toBehaviorView(current), { parentBehaviorId: null }));
    expect((await store.getBehaviorById(child.id))!.parent_behavior_id).toBeNull();
  }
  expect(await times(b!.id)).toEqual(["09:15", "20:00"]);
  expect(await store.getBehaviorById(group.parent.id)).toMatchObject({
    routine_schedule: { kind: "parent", times: [] }, recurrence_rule: null, scheduled_time: null, schedule_slots: [],
  });
  await sync();
  expect(await readOccurrences()).toEqual(afterTimeEdit);
}
