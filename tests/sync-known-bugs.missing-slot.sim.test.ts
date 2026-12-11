import { describe, expect, it, vi } from "vitest";
import type { BehaviorGraphRecord } from "@cadence/core/behavior-store";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

const slotOf = (entities: readonly { kind: string; id: string; value: unknown }[], id: string) =>
  (entities.find((entity) => entity.kind === "occurrence" && entity.id === id)?.value as { behavior_schedule_slot_id: string | null } | undefined)?.behavior_schedule_slot_id;
const titled = (rows: BehaviorGraphRecord[], title: string) => rows.find((row) => row.title === title)!;
const slotAt = (behavior: BehaviorGraphRecord, time: string) => behavior.schedules!.flatMap((schedule) => schedule.schedule_slots).find((slot) => slot.start_time.startsWith(time))!;

// Fixed by Ticket 405 (B6): the merge and reviewed answers follow the databases' delete
// semantics, so a removed time or schedule never stops a sync.
describe.skipIf(!config)("sync bugs: a synced graph that references a removed schedule slot or schedule", () => {
  it("a slot removed on the Mac while the web planned reminders for it reaches the account", async () => {
    await withScript(config!, "missing-slot-mirror", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00", "18:00"]));
      await web.planReminders();
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const baseline = new Set((await world.hostedEnvelope()).entities.filter(({ kind }) => kind === "occurrence").map(({ id }) => id));

      // The Mac is offline; the person removes the 09:00 time there.
      macA.actor.offline = true;
      const walk = titled(await a.behaviors(), "Walk");
      const removed = slotAt(walk, "09:00").id;
      const values = valuesFromGraph(walk);
      values.schedules[0]!.timeEntries = values.schedules[0]!.timeEntries.filter((entry) => entry.startTime !== "09:00").map((entry, sortOrder) => ({ ...entry, sortOrder }));
      await a.updateBehavior(walk, values);

      // Two days later the web's scheduled job extends the horizon and plans reminders.
      wait({ hours: 48 });
      await web.planReminders();
      const hosted = await world.hostedEnvelope();
      const fresh = hosted.entities.filter(({ kind, id, value }) => kind === "occurrence" && !baseline.has(id)
        && (value as { behavior_schedule_slot_id: string | null }).behavior_schedule_slot_id === removed).map(({ id }) => id);
      expect(fresh.length).toBeGreaterThan(0);
      expect(hosted.entities.some(({ kind, value }) => kind === "reminder_delivery" && fresh.includes((value as { occurrence_id: string }).occurrence_id))).toBe(true);

      // The merge removes the 09:00 time everywhere and drops the web's new 09:00
      // Occurrences with their unsent reminders, and the sync completes.
      macA.actor.offline = false;
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const after = (await world.hostedEnvelope()).entities;
      expect(after.some(({ kind, id }) => kind === "schedule_slot" && id === removed)).toBe(false);
      expect(after.filter(({ kind, id }) => kind === "occurrence" && fresh.includes(id))).toEqual([]);
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  it("a slot retired by attaching a Behavior to a routine on the Mac reaches the account after the web plans reminders", async () => {
    await withScript(config!, "missing-slot-mirror-routine", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("Morning", ["07:00"]));
      await web.createBehavior(dailyBehavior("Walk", ["09:00", "18:00"]));
      await web.planReminders();
      expect(await sync(macA)).toMatchObject({ state: "current" });

      // Offline, the person makes Walk part of the Morning routine, following its schedule:
      // Walk's two times become the routine's one, so its 18:00 slot is removed.
      macA.actor.offline = true;
      const rows = await a.behaviors();
      const walk = titled(rows, "Walk");
      const retired = slotAt(walk, "18:00").id;
      await a.updateBehavior(walk, { ...valuesFromGraph(walk), parentBehaviorId: titled(rows, "Morning").id, inheritParentSchedule: true });
      expect(titled(await a.behaviors(), "Walk").schedules!.flatMap((schedule) => schedule.schedule_slots).map(({ id }) => id)).not.toContain(retired);

      wait({ hours: 48 });
      await web.planReminders();
      const hosted = await world.hostedEnvelope();
      const children = hosted.entities.filter(({ kind, value }) => kind === "occurrence" && (value as { behavior_schedule_slot_id: string | null }).behavior_schedule_slot_id === retired).map(({ id }) => id);

      // The attach reaches the account and the web's new 18:00 Occurrences leave with the slot.
      macA.actor.offline = false;
      expect(children.length).toBeGreaterThan(0);
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const after = (await world.hostedEnvelope()).entities;
      expect(after.some(({ kind, id }) => kind === "schedule_slot" && id === retired)).toBe(false);
      expect(after.filter(({ kind, id }) => kind === "occurrence" && children.includes(id)).map(({ id }) => slotOf(after, id))).not.toContain(retired);
      expect(hosted.fingerprint).not.toBe((await world.hostedEnvelope()).fingerprint);
    });
  }, 120_000);

  it("the same mirror case beside a Behavior edit on the web syncs with both changes", async () => {
    await withScript(config!, "missing-slot-mirror-review", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00", "18:00"]));
      await web.planReminders();
      expect(await sync(macA)).toMatchObject({ state: "current" });

      macA.actor.offline = true;
      const walk = titled(await a.behaviors(), "Walk");
      const removed = slotAt(walk, "09:00").id;
      const values = valuesFromGraph(walk);
      values.schedules[0]!.timeEntries = values.schedules[0]!.timeEntries.filter((entry) => entry.startTime !== "09:00").map((entry, sortOrder) => ({ ...entry, sortOrder }));
      await a.updateBehavior(walk, values);

      // Two days later the person also edits Walk's description on the web, which saves
      // the Behavior and plans reminders for the new days.
      wait({ hours: 48 });
      const onWeb = titled(await web.behaviors(), "Walk");
      await web.updateBehavior(onWeb, { ...valuesFromGraph(onWeb), description: "Around the block" });
      await web.planReminders();
      const hosted = await world.hostedEnvelope();
      const children = hosted.entities.filter(({ kind, value }) => kind === "occurrence" && (value as { behavior_schedule_slot_id: string | null }).behavior_schedule_slot_id === removed).map(({ id }) => id);

      // The Mac's time change and the web's description are different groups of Walk (B16),
      // so the merge keeps both, and the web's new 09:00 rows leave with the time (B6).
      macA.actor.offline = false;
      expect(children.length).toBeGreaterThan(0);
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const merged = titled(await web.behaviors(), "Walk");
      expect(merged.description).toBe("Around the block");
      expect(merged.schedules!.flatMap((schedule) => schedule.schedule_slots).map(({ id }) => id)).not.toContain(removed);
      expect(hosted.fingerprint).not.toBe((await world.hostedEnvelope()).fingerprint);
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  it("an Occurrence the Mac generated and marked for a slot the web removed syncs without the removed time", async () => {
    await withScript(config!, "missing-slot-mark", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      // Reminders off, so only the mark protects the Occurrence.
      await web.createBehavior(dailyBehavior("Walk", ["09:00", "18:00"], { browserReminderEnabled: false }));
      await web.open();
      expect(await sync(macA)).toMatchObject({ state: "current" });

      // The Mac stays offline for a month and keeps being used; it generates days its
      // last synchronized copy never held, and the person marks today's 09:00 Walk.
      macA.actor.offline = true;
      wait({ hours: 31 * 24 });
      await a.open();
      const today = world.now.toZonedDateTimeISO((await a.profile()).timezone).toPlainDate().toString();
      const marked = (await a.occurrences(today, today)).find((row) => row.schedule_start_time?.startsWith("09:00"))!;
      await a.mark(marked, "completed");

      // Meanwhile the person removes the 09:00 time on the web.
      const onWeb = titled(await web.behaviors(), "Walk");
      const removed = slotAt(onWeb, "09:00").id;
      expect(marked.behavior_schedule_slot_id).toBe(removed);
      const values = valuesFromGraph(onWeb);
      values.schedules[0]!.timeEntries = values.schedules[0]!.timeEntries.filter((entry) => entry.startTime !== "09:00").map((entry, sortOrder) => ({ ...entry, sortOrder }));
      await web.updateBehavior(onWeb, values);
      const hosted = await world.hostedEnvelope();

      // The marked Occurrence survives without its removed time (slot set to null, as both
      // databases do on delete) and the sync completes.
      macA.actor.offline = false;
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const after = (await world.hostedEnvelope()).entities;
      expect(slotOf(after, marked.id)).toBeNull();
      expect((after.find(({ kind, id }) => kind === "occurrence" && id === marked.id)!.value as { status: string }).status).toBe("completed");
      expect(hosted.fingerprint).not.toBe((await world.hostedEnvelope()).fingerprint);
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  it("keeping the Mac's removal of a slot the web retimed removes it from the account", async () => {
    await withScript(config!, "missing-slot-review-local", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00", "18:00"]));
      await web.planReminders();
      expect(await sync(macA)).toMatchObject({ state: "current" });

      // Offline, the Mac removes the 09:00 time.
      macA.actor.offline = true;
      const walk = titled(await a.behaviors(), "Walk");
      const removed = slotAt(walk, "09:00").id;
      const local = valuesFromGraph(walk);
      local.schedules[0]!.timeEntries = local.schedules[0]!.timeEntries.filter((entry) => entry.startTime !== "09:00").map((entry, sortOrder) => ({ ...entry, sortOrder }));
      await a.updateBehavior(walk, local);

      // On the web the same time moves to 10:30.
      wait({ hours: 1 });
      const onWeb = titled(await web.behaviors(), "Walk");
      const moved = valuesFromGraph(onWeb);
      moved.schedules[0]!.timeEntries.find((entry) => entry.startTime === "09:00")!.startTime = "10:30";
      await web.updateBehavior(onWeb, moved);
      const hosted = await world.hostedEnvelope();
      const children = hosted.entities.filter(({ kind, value }) => kind === "occurrence" && (value as { behavior_schedule_slot_id: string | null }).behavior_schedule_slot_id === removed).map(({ id }) => id);

      macA.actor.offline = false;
      wait({ hours: 1 });
      expect(await sync(macA)).toMatchObject({ state: "conflict" });
      expect(macA.review!.conflicts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "schedule_slot", id: removed, reason: "delete_vs_update", local: null })]));

      // "Use this Mac version" removes the slot on the account too, with its Occurrences
      // detached or dropped as the database's ON DELETE SET NULL would.
      expect(children.length).toBeGreaterThan(0);
      expect(await world.resolveReview(macA, world.rng, "local")).toMatchObject({ state: "current" });
      const after = (await world.hostedEnvelope()).entities;
      expect(after.some(({ kind, id }) => kind === "schedule_slot" && id === removed)).toBe(false);
      expect(after.filter(({ kind, id }) => kind === "occurrence" && children.includes(id)).map(({ id }) => slotOf(after, id))).not.toContain(removed);
      expect(hosted.fingerprint).not.toBe((await world.hostedEnvelope()).fingerprint);
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  it("taking the account's removal of a slot the Mac retimed removes it from the Mac", async () => {
    await withScript(config!, "missing-slot-review-hosted", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00", "18:00"]));
      await web.planReminders();
      expect(await sync(macA)).toMatchObject({ state: "current" });

      // Offline, the Mac moves the 09:00 time to 10:30.
      macA.actor.offline = true;
      const walk = titled(await a.behaviors(), "Walk");
      const removed = slotAt(walk, "09:00").id;
      const moved = valuesFromGraph(walk);
      moved.schedules[0]!.timeEntries.find((entry) => entry.startTime === "09:00")!.startTime = "10:30";
      await a.updateBehavior(walk, moved);
      const children = (await world.macEntities(macA)).filter(({ kind, value }) => kind === "occurrence" && (value as { behavior_schedule_slot_id: string | null }).behavior_schedule_slot_id === removed).map(({ id }) => id);

      // On the web the same time is removed.
      wait({ hours: 1 });
      const onWeb = titled(await web.behaviors(), "Walk");
      const values = valuesFromGraph(onWeb);
      values.schedules[0]!.timeEntries = values.schedules[0]!.timeEntries.filter((entry) => entry.startTime !== "09:00").map((entry, sortOrder) => ({ ...entry, sortOrder }));
      await web.updateBehavior(onWeb, values);
      const hosted = await world.hostedEnvelope();

      macA.actor.offline = false;
      wait({ hours: 1 });
      expect(await sync(macA)).toMatchObject({ state: "conflict" });
      expect(macA.review!.conflicts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "schedule_slot", id: removed, reason: "delete_vs_update", hosted: null })]));

      // "Use account version" removes the slot on this Mac, detaching or dropping its local
      // Occurrences.
      expect(children.length).toBeGreaterThan(0);
      expect(await world.resolveReview(macA, world.rng, "hosted")).toMatchObject({ state: "current" });
      const mine = await world.macEntities(macA);
      expect(mine.some(({ kind, id }) => kind === "schedule_slot" && id === removed)).toBe(false);
      expect(mine.filter(({ kind, id }) => kind === "occurrence" && children.includes(id)).map(({ id }) => slotOf(mine, id))).not.toContain(removed);
      expect(hosted.fingerprint).toBeTruthy();
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  it("keeping the Mac's removal of a schedule the web edited removes the schedule and its times from the account", async () => {
    await withScript(config!, "missing-slot-review-schedule", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      const twice = dailyBehavior("Walk", ["09:00"]);
      twice.schedules = [...twice.schedules, { recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 1,
        timeEntries: [{ kind: "exact", preset: null, startTime: "18:00", endTime: null, sortOrder: 0 }] }];
      await web.createBehavior(twice);
      await web.planReminders();
      expect(await sync(macA)).toMatchObject({ state: "current" });

      // Offline, the Mac removes the second schedule.
      macA.actor.offline = true;
      const walk = titled(await a.behaviors(), "Walk");
      const evening = walk.schedules!.find((schedule) => schedule.schedule_slots.some((slot) => slot.start_time.startsWith("18:00")))!;
      const local = valuesFromGraph(walk);
      local.schedules = local.schedules.filter((schedule) => schedule.id !== evening.id);
      await a.updateBehavior(walk, local);

      // On the web the same schedule changes to every other day.
      wait({ hours: 1 });
      const onWeb = titled(await web.behaviors(), "Walk");
      const edited = valuesFromGraph(onWeb);
      edited.schedules.find((schedule) => schedule.id === evening.id)!.recurrenceRule = { frequency: "interval_days", intervalDays: 2 };
      await web.updateBehavior(onWeb, edited);
      const hosted = await world.hostedEnvelope();
      const slots = hosted.entities.filter(({ kind, value }) => kind === "schedule_slot" && (value as { behavior_schedule_id: string }).behavior_schedule_id === evening.id).map(({ id }) => id);

      macA.actor.offline = false;
      wait({ hours: 1 });
      expect(await sync(macA)).toMatchObject({ state: "conflict" });
      expect(macA.review!.conflicts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: "schedule", id: evening.id, reason: "delete_vs_update", local: null })]));

      // "Use this Mac version" removes the schedule, its times and their links on the account too.
      expect(slots.length).toBeGreaterThan(0);
      expect(await world.resolveReview(macA, world.rng, "local")).toMatchObject({ state: "current" });
      const after = (await world.hostedEnvelope()).entities;
      expect(after.some(({ kind, id }) => (kind === "schedule" && id === evening.id) || (kind === "schedule_slot" && slots.includes(id)))).toBe(false);
      expect(hosted.fingerprint).not.toBe((await world.hostedEnvelope()).fingerprint);
      wait({ minutes: 5 });
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);
});
