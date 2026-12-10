// Seeds one deterministic local account through Cadence's own services and RPCs.
// Bundled and run by scripts/local/seed.mjs (`npm run local -- seed`); never run directly.
//
// Input: JSON in the bundle input variable (INPUT_ENV below) { slug, email, password, scenario, fresh, timezone }.
// Output: one JSON document on stdout. Refuses any Supabase URL that is not loopback.
//
// Scenario "history": one Behavior per schedule kind, a routine with three steps, ten days
// of backdated Occurrences with a fixed mix of Completed, Not Completed and unresolved,
// notes, a move, a Period around today, two day notes, and the AI features question
// answered (off) so its dialog does not cover Timeline. Dates are relative to today in the
// account's time zone. Rerunning converges: nothing is duplicated, and a status a person
// or a test changed afterwards is left alone. `fresh` deletes the account first.
import { randomUUID } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { createClient } from "@supabase/supabase-js";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import { createBehavior, createBehaviorGroup } from "@cadence/core/services/behavior.service";
import type { OccurrenceStatus } from "@cadence/core/types/database";
import type { RecurrenceRule } from "@cadence/core/types/recurrence";
import { parseBehaviorGroupFormData } from "@/components/behaviors/sub-behavior-form-data";
import { readStoredAiSettings, saveStoredAiSettings } from "@/lib/db/ai-settings.repo";
import { createBehaviorStore } from "@/lib/db/behavior-store";
import type { AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { readDailyBriefPreferences } from "@/lib/db/daily-brief.repo";
import type { Database } from "@/lib/db/database.types";
import { listDayNotesForUser, saveDayNoteForUser } from "@/lib/services/day-note.service";
import { moveOccurrenceForDay } from "@/lib/services/occurrence-move.service";
import {
  applyOccurrenceStatusTransition, applyParentSlotStatusTransition, syncUserOccurrences, updateOccurrenceNote,
} from "@/lib/services/occurrence.service";
import { createPeriodForUser, listPeriodsForUser, updatePeriodForUser } from "@/lib/services/period.service";

type SeedInput = {
  slug: string;
  email: string;
  password: string;
  scenario: "history" | "empty";
  fresh: boolean;
  timezone: string;
};

type OccurrenceRow = Pick<
  Database["public"]["Tables"]["occurrences"]["Row"],
  "id" | "behavior_id" | "local_date" | "scheduled_for" | "status" | "note" | "effective_start_at" | "updated_at"
>;

const HISTORY_DAYS = 10;
const ROUTINE_TITLE = "Evening wind-down";
const ROUTINE_STEPS = ["Tidy the desk", "Plan tomorrow", "Lights out"];
const MOVED_TITLE = "Evening journal";
const PERIOD_LABEL = "Conference week";

const daily: RecurrenceRule = { frequency: "daily", interval: 1 };
/** One Behavior per schedule kind the product supports. `kind` is only a label for the report. */
const BEHAVIORS: ReadonlyArray<{ title: string; kind: string; category: string; rule: RecurrenceRule; time: string; description: string | null }> = [
  { title: "Morning walk", kind: "daily", category: "Fitness", rule: daily, time: "07:30", description: "Twenty minutes outside before work." },
  { title: "Deep work block", kind: "weekdays", category: "Admin", rule: { frequency: "weekly", interval: 1, daysOfWeek: ["monday", "tuesday", "wednesday", "thursday", "friday"] }, time: "09:30", description: null },
  { title: "Stretch", kind: "daily", category: "Fitness", rule: daily, time: "12:15", description: null },
  { title: "Read 20 pages", kind: "weekly (Mon, Wed, Fri)", category: "Other", rule: { frequency: "weekly", interval: 1, daysOfWeek: ["monday", "wednesday", "friday"] }, time: "20:00", description: null },
  { title: "Water the plants", kind: "every 3 days", category: "Home", rule: { frequency: "interval_days", intervalDays: 3 }, time: "18:15", description: null },
  { title: "Weekly review", kind: "weekly (Sun)", category: "Admin", rule: { frequency: "weekly", interval: 1, daysOfWeek: ["sunday"] }, time: "17:00", description: "Look back at the week and set three priorities." },
  { title: "Pay the bills", kind: "monthly (day 1)", category: "Admin", rule: { frequency: "monthly", interval: 1, dayOfMonth: 1 }, time: "10:00", description: null },
  { title: MOVED_TITLE, kind: "daily", category: "Other", rule: daily, time: "22:15", description: null },
];
const OCCURRENCE_NOTES: ReadonlyArray<{ title: string; daysAgo: number; note: string }> = [
  { title: "Morning walk", daysAgo: 1, note: "Cold but clear. Took the river loop." },
  { title: "Stretch", daysAgo: 2, note: "Hips were tight; added five minutes." },
  { title: "Morning walk", daysAgo: 4, note: "Rain. Did the short loop." },
];
const DAY_NOTES: ReadonlyArray<{ daysAgo: number; note: string }> = [
  { daysAgo: 0, note: "Seeded day note: slept badly, keep the afternoon light." },
  { daysAgo: 2, note: "Seeded day note: travel day, most things slipped." },
];

const log = (message: string) => process.stderr.write(`seed: ${message}\n`);

/** Set by runBundle in scripts/local/bundle.mjs (its INPUT_ENV); an empty value means no input. */
const INPUT_ENV = "CADENCE_LOCAL_BUNDLE_INPUT";

function readInput(): SeedInput {
  const input = JSON.parse(process.env[INPUT_ENV] || "{}") as Partial<SeedInput>;
  if (!input.email?.endsWith("@example.invalid") || !input.password || !input.slug) throw new Error("seed input needs slug, an example.invalid email and a password");
  if (input.scenario !== "history" && input.scenario !== "empty") throw new Error('scenario must be "history" or "empty"');
  return { slug: input.slug, email: input.email, password: input.password, scenario: input.scenario, fresh: input.fresh === true, timezone: input.timezone ?? "America/New_York" };
}

function localConfig() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  const publishableKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
  let host = "";
  try { host = new URL(url).hostname; } catch { host = ""; }
  if (!["127.0.0.1", "localhost"].includes(host)) throw new Error("refusing to seed: NEXT_PUBLIC_SUPABASE_URL is not loopback");
  if (!publishableKey || !serviceRoleKey) throw new Error("refusing to seed: the local Supabase keys are missing");
  return { url, publishableKey, serviceRoleKey };
}

/** A stable number from text, so the status mix depends on the Behavior and the date, not on when the seed ran. */
function stableNumber(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return hash >>> 0;
}

/** About 70% Completed, 20% Not Completed, 10% left unresolved (they feed "Needs decision"). */
function plannedStatus(title: string, localDate: string): OccurrenceStatus {
  const bucket = stableNumber(`${title}|${localDate}`) % 10;
  return bucket < 2 ? "not_completed" : bucket === 2 ? "unresolved" : "completed";
}

function simpleBehavior(plan: (typeof BEHAVIORS)[number], categoryId: string | null): BehaviorInput {
  return {
    title: plan.title, description: plan.description, categoryId, recurrenceRule: plan.rule, scheduledTime: plan.time,
    browserReminderEnabled: false, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true,
    schedules: [{ id: null, recurrenceRule: plan.rule, sortOrder: 0, timeEntries: [{ id: null, kind: "exact", preset: null, startTime: plan.time, endTime: null, sortOrder: 0 }] }],
  };
}

/** The routine goes through the same form parser the Behavior form uses. */
function routineForm(categoryId: string | null): FormData {
  const slot = randomUUID();
  const form = new FormData();
  const fields: Record<string, string> = {
    title: ROUTINE_TITLE, routine_schedule_mode: "parent", behavior_schedule_count: "1",
    schedule_0_recurrence_kind: "daily", schedule_0_daily_interval: "1", schedule_0_time_entry_count: "1",
    schedule_0_time_entry_id_0: slot, schedule_0_time_entry_kind_0: "exact", schedule_0_time_entry_exact_time_0: "21:00",
    [`routine_name_${slot}`]: "Evening", sub_behavior_count: String(ROUTINE_STEPS.length),
    ...(categoryId ? { category_id: categoryId } : {}),
  };
  ROUTINE_STEPS.forEach((title, index) => {
    fields[`sub_behavior_${index}_title`] = title;
    fields[`sub_behavior_${index}_inherit`] = "true";
    fields[`sub_behavior_${index}_routine_schedule_mode`] = "follow";
    fields[`sub_behavior_${index}_routine_slot_id`] = slot;
  });
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

async function findUserId(admin: AppSupabaseClient, email: string): Promise<string | null> {
  for (let page = 1; page <= 50; page += 1) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(`listing local users failed: ${error.message}`);
    const match = data.users.find((user) => user.email === email);
    if (match) return match.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function count(client: AppSupabaseClient, table: "behaviors" | "occurrences" | "periods" | "day_notes" | "occurrence_moves" | "categories", filter?: (query: any) => any): Promise<number> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const base = client.from(table).select("*", { count: "exact", head: true });
  const { count: total, error } = await (filter ? filter(base) : base);
  if (error) throw new Error(`counting ${table} failed: ${error.message}`);
  return total ?? 0;
}

async function main() {
  const started = Date.now();
  const input = readInput();
  const config = localConfig();
  const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
  const admin: AppSupabaseClient = createClient<Database>(config.url, config.serviceRoleKey, options);
  const client: AppSupabaseClient = createClient<Database>(config.url, config.publishableKey, options);

  let existingId = await findUserId(admin, input.email);
  if (existingId && input.fresh) {
    const { error } = await admin.auth.admin.deleteUser(existingId);
    if (error) throw new Error(`deleting ${input.email} failed: ${error.message}`);
    log(`deleted ${input.email}`);
    existingId = null;
  }
  if (existingId) {
    // The password is fixed and local only; resetting it keeps a rerun working after any change.
    const { error } = await admin.auth.admin.updateUserById(existingId, { password: input.password, email_confirm: true });
    if (error) throw new Error(`resetting the local password failed: ${error.message}`);
  } else {
    const { error } = await admin.auth.admin.createUser({ email: input.email, password: input.password, email_confirm: true, user_metadata: { name: `Local ${input.slug}` } });
    if (error) throw new Error(`creating ${input.email} failed: ${error.message}`);
  }
  const signIn = await client.auth.signInWithPassword({ email: input.email, password: input.password });
  if (signIn.error || !signIn.data.user) throw new Error(`signing in as ${input.email} failed: ${signIn.error?.message ?? "no user"}`);
  const userId = signIn.data.user.id;

  // Default categories arrive with the account (public.handle_new_user).
  let categories: { id: string; name: string }[] = [];
  for (let attempt = 0; attempt < 40 && categories.length === 0; attempt += 1) {
    const { data, error } = await client.from("categories").select("id,name").order("name");
    if (error) throw new Error(`reading categories failed: ${error.message}`);
    categories = data;
    if (categories.length === 0) await new Promise((done) => setTimeout(done, 250));
  }
  const categoryId = (name: string) => categories.find((category) => category.name === name)?.id ?? categories[0]?.id ?? null;

  const profile = await client.from("profiles").select("timezone").eq("id", userId).maybeSingle();
  if (profile.error) throw new Error(`reading the profile failed: ${profile.error.message}`);
  if (profile.data?.timezone !== input.timezone) {
    if ((await count(client, "behaviors")) > 0) throw new Error(`the account's time zone is ${profile.data?.timezone}, not ${input.timezone}; rerun with --fresh`);
    const { error } = await client.from("profiles").update({ timezone: input.timezone }).eq("id", userId);
    if (error) throw new Error(`setting the profile time zone failed: ${error.message}`);
  }

  // The first-run AI features question: answer "off", exactly as the dialog's second button does.
  const ai = await readStoredAiSettings(client);
  if (ai.approvedAt === null) {
    const preferences = await readDailyBriefPreferences(client);
    await saveStoredAiSettings(client, {
      dailyBriefEnabled: false, tipsEnabled: false, chatEnabled: false, includeNotes: ai.includeNotes,
      includeReminderHistory: ai.includeReminderHistory, useConnectedSources: ai.useConnectedSources, excludedSources: ai.excludedSources,
    }, preferences.revision);
  }

  const zone = input.timezone;
  const now = Temporal.Now.instant();
  const today = now.toZonedDateTimeISO(zone).toPlainDate();
  const firstDay = today.subtract({ days: HISTORY_DAYS });
  const backdated = firstDay.toZonedDateTime({ timeZone: zone, plainTime: "00:00" }).toInstant();
  const report: Record<string, unknown> = {};

  if (input.scenario === "empty") {
    const behaviors = await count(client, "behaviors");
    if (behaviors > 0) throw new Error(`${input.email} already has ${behaviors} Behaviors; an empty account needs --fresh`);
  } else {
    const store = createBehaviorStore(client, userId);
    const existing = await client.from("behaviors").select("id,title,parent_behavior_id");
    if (existing.error) throw new Error(`reading Behaviors failed: ${existing.error.message}`);
    const titles = new Set(existing.data.map((behavior) => behavior.title));
    let created = 0;
    for (const plan of BEHAVIORS) {
      if (titles.has(plan.title)) continue;
      await createBehavior(store, { userId, timezone: zone, recordedAt: backdated.toString(), values: simpleBehavior(plan, categoryId(plan.category)) });
      created += 1;
    }
    if (!titles.has(ROUTINE_TITLE)) {
      await createBehaviorGroup(store, { userId, timezone: zone, recordedAt: backdated.toString(), newId: randomUUID, ...parseBehaviorGroupFormData(routineForm(categoryId("Home"))) });
      created += 1 + ROUTINE_STEPS.length;
    }

    // Occurrences from ten days ago, then the normal horizon from today.
    await syncUserOccurrences(client, userId, { timezone: zone, now: backdated });
    await syncUserOccurrences(client, userId, { timezone: zone, now });

    const behaviors = await client.from("behaviors").select("id,title,parent_behavior_id");
    if (behaviors.error) throw new Error(`reading Behaviors failed: ${behaviors.error.message}`);
    const titleOf = new Map(behaviors.data.map((behavior) => [behavior.id, behavior.title]));
    const routine = behaviors.data.find((behavior) => behavior.title === ROUTINE_TITLE);
    const stepIds = new Set(behaviors.data.filter((behavior) => routine && behavior.parent_behavior_id === routine.id).map((behavior) => behavior.id));
    const readOccurrences = async (): Promise<OccurrenceRow[]> => {
      const { data, error } = await client.from("occurrences")
        .select("id,behavior_id,local_date,scheduled_for,status,note,effective_start_at,updated_at")
        .gte("local_date", firstDay.toString()).lte("local_date", today.toString()).order("scheduled_for").order("id");
      if (error) throw new Error(`reading Occurrences failed: ${error.message}`);
      return data;
    };

    // A move: today's last Occurrence, forty-five minutes later. The database only moves
    // today's future Occurrences, so late in the evening this is refused and reported.
    let moved: Record<string, unknown> = { outcome: "skipped", reason: "no Occurrence of the moved Behavior today" };
    const movedBehavior = behaviors.data.find((behavior) => behavior.title === MOVED_TITLE);
    const toMove = (await readOccurrences()).find((row) => row.behavior_id === movedBehavior?.id && row.local_date === today.toString());
    if (toMove?.effective_start_at) moved = { outcome: "moved", occurrenceId: toMove.id, already: true };
    else if (toMove && toMove.status === "unresolved") {
      const result = await moveOccurrenceForDay({ supabase: client, userId, now }, { occurrenceId: toMove.id, expectedRevision: toMove.updated_at, startTime: "23:00", reason: "seeded_move" });
      moved = result.outcome === "refused" ? { outcome: "refused", reason: result.reason, occurrenceId: toMove.id } : { outcome: result.outcome, occurrenceId: toMove.id };
    }

    // Statuses for past days only; today stays open so there is something to act on.
    const past = (await readOccurrences()).filter((row) => row.local_date < today.toString() && row.status === "unresolved");
    const markedAt = (row: OccurrenceRow) => Temporal.Instant.from(row.effective_start_at ?? row.scheduled_for).add({ minutes: 25 });
    let marked = 0;
    for (const row of past.filter((candidate) => !stepIds.has(candidate.behavior_id))) {
      const next = plannedStatus(titleOf.get(row.behavior_id) ?? "", row.local_date);
      if (next === "unresolved") continue;
      await applyOccurrenceStatusTransition(client, userId, { occurrenceId: row.id, expectedStatus: "unresolved", nextStatus: next, now: markedAt(row) });
      marked += 1;
    }
    // Routine days: the whole slot at once, or only the first step (a partial day).
    const slots = new Map<string, OccurrenceRow[]>();
    for (const row of past.filter((candidate) => stepIds.has(candidate.behavior_id))) {
      slots.set(`${row.local_date}|${row.scheduled_for}`, [...(slots.get(`${row.local_date}|${row.scheduled_for}`) ?? []), row]);
    }
    for (const rows of slots.values()) {
      const next = plannedStatus(ROUTINE_TITLE, rows[0]!.local_date);
      if (next === "unresolved") {
        const first = rows.find((row) => titleOf.get(row.behavior_id) === ROUTINE_STEPS[0]);
        if (first) { await applyOccurrenceStatusTransition(client, userId, { occurrenceId: first.id, expectedStatus: "unresolved", nextStatus: "completed", now: markedAt(first) }); marked += 1; }
      } else if (routine && rows.length === ROUTINE_STEPS.length) {
        await applyParentSlotStatusTransition(client, userId, { parentBehaviorId: routine.id, occurrenceIds: rows.map((row) => row.id), nextStatus: next, now: markedAt(rows[0]!) });
        marked += rows.length;
      }
    }

    let notes = 0;
    const afterStatuses = await readOccurrences();
    for (const plan of OCCURRENCE_NOTES) {
      const date = today.subtract({ days: plan.daysAgo }).toString();
      const row = afterStatuses.find((candidate) => candidate.local_date === date && titleOf.get(candidate.behavior_id) === plan.title);
      if (!row || row.note) continue;
      await updateOccurrenceNote(client, userId, { occurrenceId: row.id, expectedNote: "", note: plan.note });
      notes += 1;
    }

    // A Period around today. On a rerun days later it moves with today.
    const range = { startOn: today.subtract({ days: 2 }).toString(), endOn: today.add({ days: 4 }).toString() };
    const period = (await listPeriodsForUser(client, userId)).find((candidate) => candidate.label === PERIOD_LABEL);
    const savedPeriod = period
      ? (period.start_on === range.startOn && period.end_on === range.endOn ? period
        : (await updatePeriodForUser(client, userId, { id: period.id, expectedRevision: period.revision, ...range })).period)
      : (await createPeriodForUser(client, userId, { label: PERIOD_LABEL, ...range, note: "Seeded Period around today." })).period;

    const noteRange = { from: firstDay.toString(), to: today.toString() };
    const dayNotes = await listDayNotesForUser(client, userId, noteRange);
    for (const plan of DAY_NOTES) {
      const date = today.subtract({ days: plan.daysAgo }).toString();
      if (dayNotes.some((note) => note.local_date === date && note.note)) continue;
      await saveDayNoteForUser(client, userId, { localDate: date, expectedNote: "", note: plan.note });
    }

    const final = await readOccurrences();
    const row = (item: OccurrenceRow | undefined) => item ? { id: item.id, behavior: titleOf.get(item.behavior_id), localDate: item.local_date, scheduledFor: item.scheduled_for, status: item.status } : null;
    const pastRows = final.filter((item) => item.local_date < today.toString());
    Object.assign(report, {
      created: { behaviors: created, statuses: marked, occurrenceNotes: notes },
      moved,
      behaviors: BEHAVIORS.map((plan) => ({ title: plan.title, kind: plan.kind, id: behaviors.data.find((behavior) => behavior.title === plan.title)?.id ?? null }))
        .concat(routine ? [{ title: ROUTINE_TITLE, kind: `routine parent, ${ROUTINE_STEPS.length} sub-behaviors, daily`, id: routine.id }] : []),
      period: { id: savedPeriod.id, label: savedPeriod.label, startOn: savedPeriod.start_on, endOn: savedPeriod.end_on },
      sample: {
        today: final.filter((item) => item.local_date === today.toString()).slice(0, 4).map(row),
        pastCompleted: row(pastRows.findLast((item) => item.status === "completed")),
        pastNotCompleted: row(pastRows.findLast((item) => item.status === "not_completed")),
        pastUnresolved: row(pastRows.findLast((item) => item.status === "unresolved")),
        withNote: row(final.find((item) => item.note)),
      },
    });
  }

  const todayText = today.toString();
  const counts = {
    categories: await count(client, "categories"),
    behaviors: await count(client, "behaviors"),
    occurrences: await count(client, "occurrences"),
    occurrencesPast: await count(client, "occurrences", (query) => query.lt("local_date", todayText)),
    occurrencesToday: await count(client, "occurrences", (query) => query.eq("local_date", todayText)),
    occurrencesFuture: await count(client, "occurrences", (query) => query.gt("local_date", todayText)),
    completed: await count(client, "occurrences", (query) => query.eq("status", "completed")),
    notCompleted: await count(client, "occurrences", (query) => query.eq("status", "not_completed")),
    unresolvedPast: await count(client, "occurrences", (query) => query.eq("status", "unresolved").lt("local_date", todayText)),
    occurrenceNotes: await count(client, "occurrences", (query) => query.not("note", "is", null)),
    moves: await count(client, "occurrence_moves"),
    periods: await count(client, "periods"),
    dayNotes: await count(client, "day_notes"),
  };
  // No sign-out: it would revoke every session of the account, including one another tool just minted.
  process.stdout.write(`${JSON.stringify({
    email: input.email, password: input.password, userId, slug: input.slug, scenario: input.scenario, timezone: zone,
    today: todayText, historyFrom: firstDay.toString(), aiFeaturesAnswered: true, counts, ...report, ms: Date.now() - started,
  }, null, 1)}\n`);
}

main().catch((error: unknown) => {
  process.stderr.write(`seed: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
