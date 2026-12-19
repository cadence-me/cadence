import { Temporal } from "@js-temporal/polyfill";
import type { BehaviorGraphRecord, BehaviorInput } from "@cadence/core/behavior-store";
import type { OccurrenceStatus } from "@cadence/core/types/database";
import type { RecurrenceRule, Weekday } from "@cadence/core/types/recurrence";
import type { RoutineSchedule } from "@cadence/core/types/sub-behavior";
import type { BehaviorScheduleInput, ScheduleSlotInput } from "@cadence/core/types/schedule";
import { applyConnectorCompletion } from "@/lib/db/sourceMatches.repo";
import { getLocalExportDownload } from "../../../apps/desktop/src/local-export.service";
import { applyLocalBehaviorLogRestore, previewLocalBehaviorLogRestore } from "../../../apps/desktop/src/local-restore.service";
import type { Prng } from "./prng";
import { MacSurface, WebSurface, type SimOccurrence, type Surface } from "./surfaces";
import { errorMessage, type World } from "./world";

/**
 * The edits a scenario draws from. Each operation reads the device's current state,
 * picks its target by stable keys (titles, dates, times) so a seed replays the same
 * choice whatever ids the stores handed out, and performs one edit through the surface.
 * An operation with nothing to act on returns `null` and is traced as skipped.
 */
export type OpFamily = "behavior" | "slots" | "routine" | "occurrence" | "time" | "timezone" | "generation" | "hevy" | "restore";

export type OpContext = { world: World; surface: Surface; rng: Prng };
export type Op = {
  name: string; family: OpFamily; weight: number;
  /** Devices that offer this operation. */
  on: readonly ("mac" | "web")[];
  run(context: OpContext): Promise<string | null>;
};

export const TIMEZONES = ["America/New_York", "America/Los_Angeles", "Europe/Madrid", "Asia/Tokyo", "Asia/Kolkata", "Pacific/Auckland", "UTC"] as const;
const TIMES = ["06:30", "07:00", "08:15", "09:00", "10:30", "12:00", "13:45", "15:00", "17:30", "19:00", "20:15", "21:30", "23:00"];
const WORDS = ["walk", "stretch", "read", "water", "journal", "meds", "piano", "tidy", "plan", "call", "run", "breathe"];
const DAYS: Weekday[] = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

const hhmm = (time: string) => time.slice(0, 5);
const byTitle = (rows: BehaviorGraphRecord[]) => [...rows].sort((a, b) => a.title.localeCompare(b.title) || a.created_at.localeCompare(b.created_at));
const bySlotKey = (entries: ScheduleSlotInput[]) => [...entries].sort((a, b) =>
  a.startTime.localeCompare(b.startTime) || (a.endTime ?? "").localeCompare(b.endTime ?? "") || a.kind.localeCompare(b.kind) || (a.preset ?? "").localeCompare(b.preset ?? ""));
const occurrenceKey = (titles: Map<string, string>) => (row: SimOccurrence) =>
  `${titles.get(row.behavior_id) ?? ""}|${row.local_date}|${row.schedule_start_time ?? ""}|${row.scheduled_for}`;

function randomRule(rng: Prng): RecurrenceRule {
  return rng.weighted<RecurrenceRule>([
    [{ frequency: "daily", interval: 1 }, 6],
    [{ frequency: "weekly", interval: 1, daysOfWeek: DAYS.filter(() => rng.chance(0.6)).concat(rng.pick(DAYS)).filter((day, index, all) => all.indexOf(day) === index).sort((a, b) => DAYS.indexOf(a) - DAYS.indexOf(b)) }, 2],
    [{ frequency: "interval_days", intervalDays: rng.between(2, 3) }, 1],
  ]);
}

function randomEntries(rng: Prng, count: number): ScheduleSlotInput[] {
  return rng.shuffle(TIMES).slice(0, count).sort().map((startTime, sortOrder) => ({ kind: "exact", preset: null, startTime, endTime: null, sortOrder }));
}

function newBehaviorValues(rng: Prng, title: string, schedules = 1): BehaviorInput {
  const list: BehaviorScheduleInput[] = Array.from({ length: schedules }, (_, sortOrder) => ({
    recurrenceRule: randomRule(rng), sortOrder, timeEntries: randomEntries(rng, rng.between(1, 3)),
  }));
  return {
    title, description: rng.chance(0.3) ? `About ${title}` : null, categoryId: null,
    recurrenceRule: list[0]!.recurrenceRule, scheduledTime: list[0]!.timeEntries[0]!.startTime, schedules: list,
    browserReminderEnabled: rng.chance(0.7), emailReminderEnabled: false, reminderOffsetMinutes: rng.pick([0, 0, 10, 30]), active: true,
  };
}

/** The stored graph as the form would post it back, ids included. */
export function valuesFromGraph(behavior: BehaviorGraphRecord): BehaviorInput {
  // The form numbers schedules and times by their position on screen, whatever order values the store holds.
  const schedules: BehaviorScheduleInput[] = (behavior.schedules ?? []).slice()
    .sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)).map((schedule, sortOrder) => ({
      id: schedule.id, recurrenceRule: schedule.recurrence_rule as unknown as RecurrenceRule, sortOrder,
      timeEntries: schedule.schedule_slots.slice()
        .sort((a, b) => a.sort_order - b.sort_order || a.start_time.localeCompare(b.start_time) || a.id.localeCompare(b.id)).map((slot, position) => ({
          id: slot.id, kind: slot.kind as ScheduleSlotInput["kind"], preset: slot.preset as ScheduleSlotInput["preset"],
          startTime: hhmm(slot.start_time), endTime: slot.end_time ? hhmm(slot.end_time) : null, sortOrder: position,
        })),
    }));
  return {
    title: behavior.title, description: behavior.description, categoryId: behavior.category_id,
    recurrenceRule: behavior.recurrence_rule as unknown as RecurrenceRule, scheduledTime: behavior.scheduled_time ? hhmm(behavior.scheduled_time) : "09:00",
    schedules, browserReminderEnabled: behavior.browser_reminder_enabled, emailReminderEnabled: behavior.email_reminder_enabled,
    reminderOffsetMinutes: behavior.reminder_offset_minutes, active: behavior.active,
  };
}

/**
 * Attaching in the Behaviors list (`BehaviorList` onAttach): follow the parent's schedule or keep
 * its own. A parent with named shared times asks which to follow (`routine_slot_id` in the form);
 * the attach dialog can also leave the choice at every time, which stores a legacy follower.
 */
function attachValues(child: BehaviorGraphRecord, parent: BehaviorGraphRecord, rng: Prng): BehaviorInput {
  const inherit = rng.chance(0.8);
  const shared = parent.routine_schedule as RoutineSchedule | null | undefined;
  const values: BehaviorInput = { ...valuesFromGraph(child), parentBehaviorId: parent.id, inheritParentSchedule: inherit };
  if (inherit && shared?.kind === "parent" && shared.times.length && rng.chance(0.75)) {
    const chosen = shared.times.filter(() => rng.chance(0.6));
    values.routineSchedule = { kind: "follow", slotIds: (chosen.length ? chosen : [rng.pick(shared.times)]).map((time) => time.slotId) };
  }
  return values;
}

const isChild = (behavior: BehaviorGraphRecord) => Boolean(behavior.parent_behavior_id);
const follows = (behavior: BehaviorGraphRecord) => isChild(behavior) && behavior.inherit_parent_schedule === true;
const childrenOf = (parent: BehaviorGraphRecord, all: BehaviorGraphRecord[]) => all.filter((row) => row.parent_behavior_id === parent.id);
/** A Behavior whose own schedule the person can edit. */
const editable = (all: BehaviorGraphRecord[]) => byTitle(all.filter((row) => row.active && !follows(row) && (row.schedules?.length ?? 0) > 0));

async function today(surface: Surface, world: World) {
  const { timezone } = await surface.profile();
  return world.now.toZonedDateTimeISO(timezone).toPlainDate();
}

async function pickOccurrence(context: OpContext, daysBack: number, accept: (row: SimOccurrence) => boolean) {
  const { surface, world, rng } = context;
  const day = await today(surface, world);
  const titles = new Map((await surface.behaviors()).map((row) => [row.id, row.title]));
  const key = occurrenceKey(titles);
  const rows = (await surface.occurrences(day.subtract({ days: daysBack }).toString(), day.toString()))
    .filter(accept).sort((a, b) => key(a).localeCompare(key(b)));
  return rows.length ? { row: rng.pick(rows) } : null;
}

const describe = (row: SimOccurrence) => `${row.local_date} ${row.schedule_start_time ?? "-"} ${row.status}`;

const nextTitle = (world: World, rng: Prng) => `B${String(world.titles += 1).padStart(2, "0")} ${rng.pick(WORDS)}`;

export const OPS: Op[] = [
  {
    name: "behavior.create", family: "behavior", weight: 5, on: ["mac", "web"],
    async run({ surface, rng, world }) {
      if ((await surface.behaviors()).length >= 9) return null;
      const created = await surface.createBehavior(newBehaviorValues(rng, nextTitle(world, rng), rng.chance(0.2) ? 2 : 1));
      return created.title;
    },
  },
  {
    name: "behavior.edit", family: "behavior", weight: 4, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = byTitle((await surface.behaviors()).filter((row) => row.active));
      if (!rows.length) return null;
      const target = rng.pick(rows);
      const values = valuesFromGraph(target);
      const categories = (await surface.categories()).sort((a, b) => a.name.localeCompare(b.name));
      const change = rng.pick(["description", "category", "reminder"] as const);
      if (change === "description") values.description = rng.chance(0.2) ? null : `Edited at step ${rng.int(1000)}`;
      if (change === "category") values.categoryId = categories.length && rng.chance(0.8) ? rng.pick(categories).id : null;
      if (change === "reminder") values.reminderOffsetMinutes = rng.pick([0, 5, 15, 60]);
      await surface.updateBehavior(target, values);
      return `${target.title}: ${change}`;
    },
  },
  {
    name: "behavior.archive", family: "behavior", weight: 1, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = byTitle((await surface.behaviors()).filter((row) => row.active));
      if (rows.length < 2) return null;
      const target = rng.pick(rows);
      await surface.setActive(target, false);
      return target.title;
    },
  },
  {
    name: "behavior.restore", family: "behavior", weight: 1, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = byTitle((await surface.behaviors()).filter((row) => !row.active));
      if (!rows.length) return null;
      const target = rng.pick(rows);
      await surface.setActive(target, true);
      return target.title;
    },
  },
  {
    name: "behavior.run", family: "behavior", weight: 2, on: ["mac", "web"],
    async run({ surface, rng, world }) {
      const rows = byTitle((await surface.behaviors()).filter((row) => row.active && !follows(row)));
      if (!rows.length) return null;
      const target = rng.pick(rows);
      const day = await today(surface, world);
      const kind = rng.pick(["end_now", "start_again", "pause", "resume"] as const);
      const action = kind === "pause"
        ? { kind, pause: { fromOn: day.add({ days: rng.between(0, 2) }).toString(), fromTime: null, backOn: day.add({ days: rng.between(3, 6) }).toString() } }
        : { kind };
      await surface.runAction(target, action);
      return `${target.title}: ${kind}`;
    },
  },
  {
    name: "slot.add", family: "slots", weight: 3, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = editable(await surface.behaviors());
      if (!rows.length) return null;
      const target = rng.pick(rows);
      const values = valuesFromGraph(target);
      const schedule = rng.pick(values.schedules);
      const free = TIMES.filter((time) => !schedule.timeEntries.some((entry) => entry.startTime === time));
      if (!free.length || schedule.timeEntries.length >= 5) return null;
      const startTime = rng.pick(free);
      schedule.timeEntries = [...schedule.timeEntries, { kind: "exact", preset: null, startTime, endTime: null, sortOrder: schedule.timeEntries.length }];
      await surface.updateBehavior(target, values);
      return `${target.title}: +${startTime}`;
    },
  },
  {
    name: "slot.delete", family: "slots", weight: 5, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = editable(await surface.behaviors()).filter((row) => (row.schedules ?? []).some((schedule) => schedule.schedule_slots.length > 1) || (row.schedules?.length ?? 0) > 1);
      if (!rows.length) return null;
      const target = rng.pick(rows);
      const values = valuesFromGraph(target);
      const wide = values.schedules.filter((schedule) => schedule.timeEntries.length > 1);
      if (wide.length && (values.schedules.length === 1 || rng.chance(0.75))) {
        const schedule = rng.pick(wide);
        const removed = rng.pick(bySlotKey(schedule.timeEntries));
        schedule.timeEntries = schedule.timeEntries.filter((entry) => entry !== removed).map((entry, sortOrder) => ({ ...entry, sortOrder }));
        await surface.updateBehavior(target, values);
        return `${target.title}: -${removed.startTime}`;
      }
      const removed = rng.pick(values.schedules);
      values.schedules = values.schedules.filter((schedule) => schedule !== removed).map((schedule, sortOrder) => ({ ...schedule, sortOrder }));
      values.recurrenceRule = values.schedules[0]!.recurrenceRule;
      values.scheduledTime = values.schedules[0]!.timeEntries[0]!.startTime;
      await surface.updateBehavior(target, values);
      return `${target.title}: -schedule ${removed.sortOrder}`;
    },
  },
  {
    name: "slot.retime", family: "slots", weight: 3, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = editable(await surface.behaviors());
      if (!rows.length) return null;
      const target = rng.pick(rows);
      const values = valuesFromGraph(target);
      const schedule = rng.pick(values.schedules);
      const entry = rng.pick(bySlotKey(schedule.timeEntries));
      const free = TIMES.filter((time) => !schedule.timeEntries.some((other) => other.startTime === time));
      if (!free.length) return null;
      const before = entry.startTime;
      entry.startTime = rng.pick(free);
      await surface.updateBehavior(target, values);
      return `${target.title}: ${before}->${entry.startTime}`;
    },
  },
  {
    name: "slot.swap", family: "slots", weight: 1, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = editable(await surface.behaviors()).filter((row) => (row.schedules ?? []).some((schedule) => schedule.schedule_slots.length > 1));
      if (!rows.length) return null;
      const target = rng.pick(rows);
      const values = valuesFromGraph(target);
      const schedule = rng.pick(values.schedules.filter((row) => row.timeEntries.length > 1));
      const [first, second] = rng.shuffle(bySlotKey(schedule.timeEntries));
      [first!.startTime, second!.startTime] = [second!.startTime, first!.startTime];
      await surface.updateBehavior(target, values);
      return `${target.title}: ${first!.startTime}<->${second!.startTime}`;
    },
  },
  {
    name: "schedule.rule", family: "slots", weight: 2, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = editable(await surface.behaviors());
      if (!rows.length) return null;
      const target = rng.pick(rows);
      const values = valuesFromGraph(target);
      const schedule = rng.pick(values.schedules);
      schedule.recurrenceRule = randomRule(rng);
      if (schedule === values.schedules[0]) values.recurrenceRule = schedule.recurrenceRule;
      await surface.updateBehavior(target, values);
      return `${target.title}: ${schedule.recurrenceRule.frequency}`;
    },
  },
  {
    name: "routine.create", family: "routine", weight: 2, on: ["mac", "web"],
    async run({ surface, rng, world }) {
      if ((await surface.behaviors()).length >= 8) return null;
      const parent = newBehaviorValues(rng, `${nextTitle(world, rng)} routine`);
      const named = rng.chance(0.5);
      if (named) {
        // Named times: the parent's slots carry stable ids, and each child follows some of them.
        parent.schedules[0]!.timeEntries = randomEntries(rng, 2).map((entry) => ({ ...entry, id: crypto.randomUUID() }));
        parent.routineSchedule = { kind: "parent", times: parent.schedules[0]!.timeEntries.map((entry, index) => ({ slotId: entry.id!, name: index ? "Evening" : "Morning" })) };
      }
      const slotIds = parent.schedules[0]!.timeEntries.map((entry) => entry.id).filter((id): id is string => Boolean(id));
      const subBehaviors = Array.from({ length: rng.between(1, 2) }, () => {
        const child = newBehaviorValues(rng, nextTitle(world, rng));
        const follow: RoutineSchedule | undefined = named ? { kind: "follow", slotIds: rng.chance(0.5) ? slotIds : [rng.pick(slotIds)] } : undefined;
        return { ...child, inheritParentSchedule: true, ...(follow ? { routineSchedule: follow } : {}) };
      });
      await surface.createGroup(parent, subBehaviors);
      return `${parent.title} +${subBehaviors.length}${named ? " named" : ""}`;
    },
  },
  {
    name: "routine.attach", family: "routine", weight: 4, on: ["mac", "web"],
    async run({ surface, rng }) {
      const all = await surface.behaviors();
      const standalone = byTitle(all.filter((row) => row.active && !isChild(row) && childrenOf(row, all).length === 0 && row.is_opportunity !== true));
      if (standalone.length < 2) {
        const parents = byTitle(all.filter((row) => row.active && !isChild(row) && childrenOf(row, all).length > 0));
        if (!standalone.length || !parents.length) return null;
        const child = rng.pick(standalone), parent = rng.pick(parents);
        await surface.updateBehavior(child, attachValues(child, parent, rng));
        return `${child.title} -> ${parent.title}`;
      }
      const parents = byTitle(all.filter((row) => row.active && !isChild(row) && row.is_opportunity !== true && (row.schedules?.length ?? 0) > 0));
      const child = rng.pick(standalone);
      const candidates = parents.filter((row) => row.id !== child.id);
      if (!candidates.length) return null;
      const parent = rng.pick(candidates);
      await surface.updateBehavior(child, attachValues(child, parent, rng));
      return `${child.title} -> ${parent.title}`;
    },
  },
  {
    name: "routine.detach", family: "routine", weight: 4, on: ["mac", "web"],
    async run({ surface, rng }) {
      const rows = byTitle((await surface.behaviors()).filter((row) => row.active && isChild(row)));
      if (!rows.length) return null;
      const child = rng.pick(rows);
      await surface.updateBehavior(child, { ...valuesFromGraph(child), parentBehaviorId: null });
      return child.title;
    },
  },
  {
    name: "occurrence.mark", family: "occurrence", weight: 8, on: ["mac", "web"],
    async run(context) {
      const picked = await pickOccurrence(context, 2, () => true);
      if (!picked) return null;
      const next = context.rng.pick((["unresolved", "completed", "not_completed"] as OccurrenceStatus[]).filter((status) => status !== picked.row.status));
      await context.surface.mark(picked.row, next);
      return `${describe(picked.row)} -> ${next}`;
    },
  },
  {
    name: "occurrence.note", family: "occurrence", weight: 4, on: ["mac", "web"],
    async run(context) {
      const picked = await pickOccurrence(context, 2, () => true);
      if (!picked) return null;
      const note = context.rng.chance(0.15) ? "" : `note ${context.rng.int(10_000)} from ${context.surface.name}`;
      await context.surface.note(picked.row, note);
      return `${describe(picked.row)}: "${note}"`;
    },
  },
  {
    name: "time.start", family: "time", weight: 4, on: ["mac", "web"],
    async run(context) {
      const picked = await pickOccurrence(context, 0, (row) => row.status === "unresolved");
      if (!picked) return null;
      const result = await context.surface.track(picked.row, "start") as { changed?: boolean };
      return `${describe(picked.row)} changed=${String(result.changed)}`;
    },
  },
  {
    name: "time.stop", family: "time", weight: 4, on: ["mac", "web"],
    async run(context) {
      const picked = await pickOccurrence(context, 1, () => true);
      if (!picked) return null;
      const result = await context.surface.track(picked.row, "stop") as { changed?: boolean };
      return `${describe(picked.row)} changed=${String(result.changed)}`;
    },
  },
  {
    name: "time.reset", family: "time", weight: 1, on: ["mac", "web"],
    async run(context) {
      const picked = await pickOccurrence(context, 1, () => true);
      if (!picked) return null;
      const result = await context.surface.track(picked.row, "reset") as { changed?: boolean };
      return `${describe(picked.row)} changed=${String(result.changed)}`;
    },
  },
  {
    name: "timezone.change", family: "timezone", weight: 3, on: ["mac", "web"],
    async run({ surface, rng }) {
      const { timezone } = await surface.profile();
      const next = rng.pick(TIMEZONES.filter((zone) => zone !== timezone));
      await surface.setTimezone(next);
      return `${timezone} -> ${next}`;
    },
  },
  {
    name: "open", family: "generation", weight: 6, on: ["mac", "web"],
    async run({ surface }) { await surface.open(); return "timeline"; },
  },
  {
    name: "web.reminders", family: "generation", weight: 4, on: ["web"],
    async run({ surface }) { await (surface as WebSurface).planReminders(); return "planned"; },
  },
  {
    name: "hevy.complete", family: "hevy", weight: 6, on: ["web"],
    async run(context) {
      const { world, rng } = context;
      const surface = context.surface as WebSurface;
      if (!world.account.config.dbContainer) return null;
      const behaviors = byTitle((await surface.behaviors()).filter((row) => row.active));
      if (!behaviors.length) return null;
      // The server binds a link to the connected account, so the connection comes first.
      world.account.sql(`insert into public.connector_connections (user_id, provider, account_digest, generation, status)
        select '${world.userId}', 'hevy', repeat('d', 64), 1, 'connected'
        where not exists (select 1 from public.connector_connections where user_id = '${world.userId}' and provider = 'hevy')`);
      const links = await surface.client.from("behavior_source_links").select("id, behavior_id").eq("user_id", world.userId);
      if (links.error) throw links.error;
      const titlesById = new Map(behaviors.map((row) => [row.id, row.title]));
      const sortedLinks = [...links.data].sort((a, b) => (titlesById.get(a.behavior_id) ?? "").localeCompare(titlesById.get(b.behavior_id) ?? ""));
      let link = sortedLinks.length && rng.chance(0.7) ? rng.pick(sortedLinks) : null;
      if (!link) {
        const unlinked = behaviors.filter((row) => !links.data.some((existing) => existing.behavior_id === row.id));
        if (!unlinked.length) link = rng.pick(sortedLinks);
        else {
          const key = Array.from({ length: 64 }, () => rng.int(16).toString(16)).join("");
          const created = await surface.client.from("behavior_source_links")
            .insert({ behavior_id: rng.pick(unlinked).id, source: "hevy", selector_kind: "provider_keys", selector_keys: [key] } as never)
            .select("id, behavior_id").single();
          if (created.error) throw created.error;
          link = created.data;
        }
      }
      const linked = link!;
      const picked = await pickOccurrence({ ...context, surface }, 2, (row) => row.behavior_id === linked.behavior_id && row.status === "unresolved");
      if (!picked) return `linked ${behaviors.find((row) => row.id === linked.behavior_id)?.title ?? "?"}, nothing to complete`;
      const latest = await surface.client.from("occurrence_status_events").select("id").eq("user_id", world.userId)
        .eq("occurrence_id", picked.row.id).order("recorded_at", { ascending: false }).order("created_at", { ascending: false }).limit(1);
      if (latest.error) throw latest.error;
      // The connector rule checks the database clock, so the activity sits in real time near the slot.
      const recorded = world.realNow();
      const scheduled = Temporal.Instant.from(picked.row.scheduled_for);
      const end = Temporal.Instant.compare(scheduled.add({ minutes: 45 }), recorded) < 0 ? scheduled.add({ minutes: 45 }) : recorded.subtract({ minutes: 1 });
      const result = await applyConnectorCompletion(surface.client, {
        linkId: linked.id, occurrenceId: picked.row.id,
        activityRef: `hevy/${Array.from({ length: 64 }, () => rng.int(16).toString(16)).join("")}`,
        activityStartAt: end.subtract({ minutes: 40 }).toString(), activityEndAt: end.toString(), activityRevision: null,
        expectedLatestEventId: latest.data[0]?.id ?? null, recordedAt: recorded.toString(),
      });
      return `${describe(picked.row)}: ${result.reason}`;
    },
  },
  {
    name: "backup.export", family: "restore", weight: 3, on: ["mac"],
    async run({ world, surface }) {
      const mac = (surface as MacSurface).mac;
      world.use(mac);
      const download = await getLocalExportDownload(await world.profile(mac), "behaviorlog", { range: "all", now: world.now, includeNotes: true, includeTimeTracking: true });
      mac.backup = download.bytes!;
      return `${download.bytes!.length} bytes`;
    },
  },
  {
    name: "restore.apply", family: "restore", weight: 3, on: ["mac"],
    async run({ world, surface }) {
      const mac = (surface as MacSurface).mac;
      if (!mac.backup) return null;
      world.use(mac);
      const profile = await world.profile(mac);
      const upload = new FormData();
      upload.set("restore_behaviorlog_file", new File([new Uint8Array(mac.backup)], "chaos.behaviorlog.zip"));
      const preview = await previewLocalBehaviorLogRestore(profile, upload, world.now);
      if (preview.status !== "previewed" || !preview.preview || !preview.previewRun || preview.preview.errors.length) {
        throw new Error(`Restore preview: ${preview.message ?? preview.status} ${JSON.stringify(preview.preview?.errors ?? []).slice(0, 300)}`);
      }
      const form = new FormData();
      form.set("bundle_payload", Buffer.from(mac.backup).toString("base64"));
      form.set("upload_file_name", "chaos.behaviorlog.zip");
      form.set("restore_preview_run_id", preview.previewRun.id);
      form.set("preview_fingerprint", preview.preview.previewFingerprint);
      form.set("local_data_fingerprint", preview.preview.localDataFingerprint);
      form.set("archive_fingerprint", preview.archiveFingerprint!);
      form.set("confirm_backup", "yes");
      form.set("confirm_restore_text", "RESTORE");
      form.set("confirm_sensitive_notes", "yes");
      const applied = await applyLocalBehaviorLogRestore(profile, form, world.now);
      if (applied.status !== "applied") throw new Error(`Restore apply: ${applied.message ?? applied.status}`);
      // The app reloads after a restore; a failed reload is the generation's error, not the restore's.
      try { await world.refresh(mac); } catch (error) { world.record(mac.name, "refresh-after-restore", "error", errorMessage(error)); }
      return applied.message ?? "applied";
    },
  },
];
