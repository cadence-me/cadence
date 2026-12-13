import { Temporal } from "@js-temporal/polyfill";
import type { BehaviorGraphRecord, BehaviorInput } from "@cadence/core/behavior-store";
import { updateBehavior } from "@cadence/core/services/behavior.service";
import type { OccurrenceStatus } from "@cadence/core/types/database";
import type { RecurrenceRule } from "@cadence/core/types/recurrence";
import { invalidateBehaviorData, invalidateProfileData } from "@/lib/cache/stable-user-data.cache";
import { listUserBehaviors, type AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { updateBehaviorForUser } from "@/lib/services/behavior.service";
import { applyOccurrenceStatusTransition, ensureUserOccurrencesFresh } from "@/lib/services/occurrence.service";
import { createLocalBehaviorStore } from "../../../apps/desktop/src/local-behavior.service";
import { ensureLocalOccurrencesFresh } from "../../../apps/desktop/src/local-generation.service";
import { markLocalOccurrence } from "../../../apps/desktop/src/local-occurrence.service";
import { localCommand } from "../../../apps/desktop/src/local-store";

/**
 * Ticket 410 benchmark: one simulated day of use (design §8.5, "a one-day delta"): the hosted
 * 00:05 UTC horizon run (`processOccurrenceSyncHorizons` calls `ensureUserOccurrencesFresh` with
 * reminder planning) and the Mac's own generation, the reminder cron's "sent" updates due that
 * day, ten marks on the web and ten on the Mac, and, when asked, one schedule edit on one side.
 * The two sides mark Occurrences of different Behaviors, so the day holds no conflict.
 */
export type DayContext = {
  web: AppSupabaseClient; admin: AppSupabaseClient; userId: string; profileId: string; zone: string;
};
export type DayReport = { date: string; webMarks: number; macMarks: number; remindersSent: number; scheduleEdit: string | null };

const MARKS_PER_SIDE = 10;
const hhmm = (time: string) => time.slice(0, 5);

function stable(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return hash >>> 0;
}
const nextStatus = (id: string): OccurrenceStatus => stable(id) % 5 === 0 ? "not_completed" : "completed";

/** The stored graph as the Behavior form posts it back, ids included. */
export function valuesFromGraph(behavior: BehaviorGraphRecord): BehaviorInput {
  const schedules = (behavior.schedules ?? []).slice().sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)).map((schedule, sortOrder) => ({
    id: schedule.id, recurrenceRule: schedule.recurrence_rule as unknown as RecurrenceRule, sortOrder,
    timeEntries: schedule.schedule_slots.slice().sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)).map((slot, position) => ({
      id: slot.id, kind: slot.kind as "exact" | "range", preset: slot.preset as null, startTime: hhmm(slot.start_time), endTime: slot.end_time ? hhmm(slot.end_time) : null, sortOrder: position,
    })),
  }));
  return {
    title: behavior.title, description: behavior.description, categoryId: behavior.category_id,
    recurrenceRule: behavior.recurrence_rule as unknown as RecurrenceRule, scheduledTime: behavior.scheduled_time ? hhmm(behavior.scheduled_time) : "09:00",
    schedules, browserReminderEnabled: behavior.browser_reminder_enabled, emailReminderEnabled: behavior.email_reminder_enabled,
    reminderOffsetMinutes: behavior.reminder_offset_minutes, active: behavior.active,
  };
}

/** The instant the bench treats as the end of `date` (23:30 local): every Occurrence of the day is in the past. */
export const endOf = (date: Temporal.PlainDate, zone: string) => date.toZonedDateTime({ timeZone: zone, plainTime: "23:30" }).toInstant();

async function hostedBehaviors(ctx: DayContext) {
  invalidateBehaviorData(ctx.userId); invalidateProfileData(ctx.userId);
  return await listUserBehaviors(ctx.web, ctx.userId) as BehaviorGraphRecord[];
}

/** The hosted horizon run of `at` (the cron's call, with the service role). */
export async function hostedGeneration(ctx: DayContext, at: Temporal.Instant) {
  invalidateBehaviorData(ctx.userId);
  const behaviors = await listUserBehaviors(ctx.admin, ctx.userId);
  await ensureUserOccurrencesFresh(ctx.admin, ctx.userId, { now: at, planReminderDeliveries: true, timezone: ctx.zone, behaviors });
}

export async function localGeneration(at: Temporal.Instant) {
  await ensureLocalOccurrencesFresh(await localCommand("readProfile", {}), at);
}

/** The reminder cron: every pending delivery due by `at` is sent at its send time. */
export async function sendDueReminders(ctx: DayContext, at: Temporal.Instant): Promise<number> {
  const { data, error } = await ctx.admin.from("reminder_deliveries").select("id,scheduled_send_at").eq("user_id", ctx.userId).eq("status", "pending")
    .lte("scheduled_send_at", at.toString()).order("id").limit(1000);
  if (error) throw new Error(`reading due reminders failed: ${error.message}`);
  for (const row of data) {
    const sent = await ctx.admin.from("reminder_deliveries").update({ status: "sent", sent_at: Temporal.Instant.from(row.scheduled_send_at).add({ seconds: 4 }).toString() }).eq("id", row.id);
    if (sent.error) throw new Error(`sending a reminder failed: ${sent.error.message}`);
  }
  return data.length;
}

type DayOccurrence = { id: string; behavior_id: string; local_date: string; scheduled_for: string; status: OccurrenceStatus };

/**
 * Behaviors split between the sides by their position in id order: the web marks the even
 * ones, the Mac the odd ones. Routine steps and parents are left out (a routine is marked as a slot).
 */
function partition(behaviors: readonly BehaviorGraphRecord[]) {
  const parents = new Set(behaviors.filter((row) => row.parent_behavior_id).map((row) => row.parent_behavior_id));
  const simple = behaviors.filter((row) => !row.parent_behavior_id && !parents.has(row.id) && row.active).map((row) => row.id).sort();
  return { web: new Set(simple.filter((_, index) => index % 2 === 0)), mac: new Set(simple.filter((_, index) => index % 2 === 1)) };
}

const byTime = (a: DayOccurrence, b: DayOccurrence) => a.local_date.localeCompare(b.local_date) || a.scheduled_for.localeCompare(b.scheduled_for) || a.behavior_id.localeCompare(b.behavior_id);

/** Ten marks a side: the day's open Occurrences of its Behaviors, then the days before it. */
async function marks(ctx: DayContext, date: Temporal.PlainDate, at: Temporal.Instant, own: { web: Set<string>; mac: Set<string> }) {
  const from = date.subtract({ days: 6 }).toString(), to = date.toString();
  const hosted = await ctx.web.from("occurrences").select("id,behavior_id,local_date,scheduled_for,status").eq("user_id", ctx.userId)
    .eq("status", "unresolved").gte("local_date", from).lte("local_date", to).order("local_date", { ascending: false }).limit(1000);
  if (hosted.error) throw new Error(`reading hosted Occurrences failed: ${hosted.error.message}`);
  const webRows = (hosted.data as DayOccurrence[]).filter((row) => own.web.has(row.behavior_id)).sort(byTime).reverse().slice(0, MARKS_PER_SIDE);
  for (const row of webRows) {
    await applyOccurrenceStatusTransition(ctx.web, ctx.userId, { occurrenceId: row.id, expectedStatus: "unresolved", nextStatus: nextStatus(row.id), now: at });
  }
  const local = await localCommand("readOccurrences", { profileId: ctx.profileId, startLocalDate: from, endLocalDate: to, status: "unresolved" }) as DayOccurrence[];
  const macRows = local.filter((row) => own.mac.has(row.behavior_id)).sort(byTime).reverse().slice(0, MARKS_PER_SIDE);
  for (const row of macRows) {
    await markLocalOccurrence(ctx.profileId, { occurrenceId: row.id, expectedStatus: "unresolved", nextStatus: nextStatus(row.id) }, at);
  }
  return { webMarks: webRows.length, macMarks: macRows.length };
}

/** One schedule edit: a simple Behavior's first time moves five minutes later, on the web or on the Mac, and that side regenerates. */
async function scheduleEdit(ctx: DayContext, side: "web" | "mac", index: number, at: Temporal.Instant): Promise<string> {
  const behaviors = await hostedBehaviors(ctx);
  const parents = new Set(behaviors.filter((row) => row.parent_behavior_id).map((row) => row.parent_behavior_id));
  const candidates = behaviors.filter((row) => !row.parent_behavior_id && !parents.has(row.id) && row.active && (row.schedules?.length ?? 0) > 0)
    .sort((a, b) => a.title.localeCompare(b.title));
  const target = candidates[index % candidates.length]!;
  const move = (values: BehaviorInput) => {
    const entry = values.schedules[0]!.timeEntries[0]!;
    const [hours, minutes] = entry.startTime.split(":").map(Number) as [number, number];
    const next = (hours * 60 + minutes + 5) % (23 * 60);
    entry.startTime = `${String(Math.floor(next / 60)).padStart(2, "0")}:${String(next % 60).padStart(2, "0")}`;
    if (values.schedules[0]!.timeEntries.length === 1) values.scheduledTime = entry.startTime;
    return entry.startTime;
  };
  if (side === "web") {
    const values = valuesFromGraph(target);
    const time = move(values);
    invalidateBehaviorData(ctx.userId);
    await updateBehaviorForUser(ctx.web, ctx.userId, { behaviorId: target.id, values, expectedUpdatedAt: target.updated_at }, at.toString());
    return `web: ${target.title} at ${time}`;
  }
  const store = createLocalBehaviorStore(ctx.profileId, at);
  const local = (await store.getBehaviorById(target.id))!;
  const values = valuesFromGraph(local);
  const time = move(values);
  await updateBehavior(store, { behaviorId: local.id, expectedUpdatedAt: local.updated_at, values, recordedAt: at.toString(), newArchiveNoteId: crypto.randomUUID(), newId: () => crypto.randomUUID() });
  await localGeneration(at);
  return `mac: ${target.title} at ${time}`;
}

/** Plays one day on both sides without synchronizing. */
export async function playDay(ctx: DayContext, date: Temporal.PlainDate, edit: { side: "web" | "mac"; index: number } | null): Promise<DayReport> {
  const at = endOf(date, ctx.zone);
  await hostedGeneration(ctx, at);
  await localGeneration(at);
  const remindersSent = await sendDueReminders(ctx, at);
  const marked = await marks(ctx, date, at, partition(await hostedBehaviors(ctx)));
  const scheduleChange = edit ? await scheduleEdit(ctx, edit.side, edit.index, at) : null;
  return { date: date.toString(), ...marked, remindersSent, scheduleEdit: scheduleChange };
}
