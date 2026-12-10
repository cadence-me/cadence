import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";
import type { Mac, World } from "./helpers/sync-chaos/world";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import { getLocalExportDownload } from "../apps/desktop/src/local-export.service";
import { applyLocalBehaviorLogRestore, previewLocalBehaviorLogRestore } from "../apps/desktop/src/local-restore.service";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

/** Export & Import > BehaviorLog bundle, All time, with notes and time tracking checked. */
async function backUp(world: World, mac: Mac): Promise<Uint8Array> {
  world.use(mac);
  const download = await getLocalExportDownload(await world.profile(mac), "behaviorlog", { range: "all", now: world.now, includeNotes: true, includeTimeTracking: true });
  return download.bytes!;
}

/** Export & Import > Restore: choose the file and press Preview. */
async function preview(world: World, mac: Mac, bytes: Uint8Array) {
  world.use(mac);
  const upload = new FormData();
  upload.set("restore_behaviorlog_file", new File([new Uint8Array(bytes)], "cadence.behaviorlog.zip"));
  return previewLocalBehaviorLogRestore(await world.profile(mac), upload, world.now);
}

/** Preview, then tick the backup box, type RESTORE and Apply, with the fields the restore panel posts. */
async function restore(world: World, mac: Mac, bytes: Uint8Array) {
  const previewed = await preview(world, mac, bytes);
  expect(previewed.status).toBe("previewed");
  expect(previewed.preview!.errors).toEqual([]);
  const form = new FormData();
  form.set("bundle_payload", Buffer.from(bytes).toString("base64"));
  form.set("upload_file_name", "cadence.behaviorlog.zip");
  form.set("restore_preview_run_id", previewed.previewRun!.id);
  form.set("preview_fingerprint", previewed.preview!.previewFingerprint);
  form.set("local_data_fingerprint", previewed.preview!.localDataFingerprint);
  form.set("archive_fingerprint", previewed.archiveFingerprint!);
  form.set("confirm_backup", "yes");
  form.set("confirm_restore_text", "RESTORE");
  form.set("confirm_sensitive_notes", "yes");
  return applyLocalBehaviorLogRestore(await world.profile(mac), form, world.now);
}

/**
 * "water": daily at 07:00 and 10:30, plus a second schedule (Add schedule) on weekends at
 * 10:30. The app picks time-entry ids at random; fixing their order here only fixes which of
 * the two 10:30 entries sorts first, which decides the store's message (see below).
 */
function twoSchedules(weekendSortsFirst: boolean): BehaviorInput {
  const [early, middle, late] = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()].sort();
  const daily = weekendSortsFirst ? late : middle, weekend = weekendSortsFirst ? middle : late;
  const base = dailyBehavior("water", ["07:00", "10:30"]);
  return { ...base, schedules: [
    { ...base.schedules[0]!, timeEntries: base.schedules[0]!.timeEntries.map((entry, index) => ({ ...entry, id: index ? daily : early })) },
    { recurrenceRule: { frequency: "weekly", interval: 1, daysOfWeek: ["saturday", "sunday"] }, sortOrder: 1,
      timeEntries: [{ id: weekend, kind: "exact", preset: null, startTime: "10:30", endTime: null, sortOrder: 0 }] },
  ] };
}

describe.skipIf(!config)("known sync bugs: BehaviorLog restore apply on a Mac", () => {
  // Ticket 399 (B31): one Behavior may hold several schedules that share a start time
  // (docs/PRODUCT_SPEC.md: start times are unique only within a schedule; generation merges
  // the overlapping Occurrences), and restoring its own fresh backup changes nothing. The
  // restore used to match each backed-up time to a stored entry by Behavior and time alone
  // (actionForSchedule in packages/core/src/resolvers/behaviorlog-restore.resolver.ts), so
  // both 10:30 rows claimed one entry and the store refused the rebuilt graph with one of two
  // messages, depending on which 10:30 entry's random id sorted first. Both orders run here.
  for (const weekendSortsFirst of [true, false]) {
    it(`a Behavior with two schedules at the same time restores its own backup unchanged (weekend entry sorts ${weekendSortsFirst ? "first" : "last"})`, async () => {
      await withScript(config!, `known-restore-two-schedules-${weekendSortsFirst ? "entry" : "schedule"}`, "2026-12-01T15:00:00Z", async ({ world, macA, a, wait }) => {
        await a.createBehavior(twoSchedules(weekendSortsFirst));
        const [before] = await a.behaviors();
        const bytes = await backUp(world, macA);
        wait({ hours: 1 });
        expect((await restore(world, macA, bytes)).status).toBe("applied");
        const [water] = await a.behaviors();
        const shape = (graph: typeof water) => graph!.schedules!.map((schedule) => schedule.schedule_slots.map((slot) => [slot.id, slot.start_time.slice(0, 5)]));
        expect(shape(water)).toEqual(shape(before));
        expect(water!.schedules!.map((schedule) => schedule.schedule_slots.map((slot) => slot.start_time.slice(0, 5)))).toEqual([["07:00", "10:30"], ["10:30"]]);
      });
    }, 120_000);
  }

  // Ticket 399 (B32): when the bundle carries the definition baseline, restore keeps the
  // current description, a cleared one included, as it does when the description was changed
  // to other text. buildRestorePayload (packages/core/src/services/behaviorlog-restore-plan.ts)
  // used to fall back with `??` to the backup's text with no definition event, and the store
  // refused the restore.
  it("clearing a description after a backup keeps it cleared when that backup is restored", async () => {
    await withScript(config!, "known-restore-cleared-description", "2026-12-01T15:00:00Z", async ({ world, macA, a, wait }) => {
      await a.createBehavior({ ...dailyBehavior("piano", ["19:00"]), description: "Scales first" });
      const bytes = await backUp(world, macA);
      wait({ hours: 1 });
      const [piano] = await a.behaviors();
      await a.updateBehavior(piano!, { ...valuesFromGraph(piano!), description: null });
      expect((await restore(world, macA, bytes)).status).toBe("applied");
      expect((await a.behaviors()).map((row) => row.description)).toEqual([null]);
      // Changing the description to other text restores the same way (and keeps the new text).
      const [cleared] = await a.behaviors();
      await a.updateBehavior(cleared!, { ...valuesFromGraph(cleared!), description: "Chords" });
      expect((await restore(world, macA, bytes)).status).toBe("applied");
      expect((await a.behaviors()).map((row) => row.description)).toEqual(["Chords"]);
    });
  }, 120_000);

  // Ticket 399 (B33): a restore that puts back a Behavior's backed-up time leaves no named
  // shared time pointing at a deleted time entry (docs/PRODUCT_SPEC.md, "Sub-behaviors and
  // routines", Portability): the backed-up 08:15 replaces the stored 09:00 entry in place, so
  // the shared time keeps naming an entry the parent has. The restore used to delete that entry
  // and create a new one, and the store refused it.
  it("making a Behavior a routine after a backup and changing its time still lets that backup restore", async () => {
    await withScript(config!, "known-restore-promoted-parent", "2026-12-01T15:00:00Z", async ({ world, macA, a, wait }) => {
      await a.createBehavior(dailyBehavior("tidy", ["08:15"]));
      const bytes = await backUp(world, macA);
      wait({ hours: 1 });
      // Edit tidy: move 08:15 to 09:00 (the form posts the same time-entry id).
      const [tidy] = await a.behaviors();
      const moved = valuesFromGraph(tidy!);
      moved.scheduledTime = "09:00";
      moved.schedules[0]!.timeEntries[0]!.startTime = "09:00";
      await a.updateBehavior(tidy!, moved);
      // Add stretch and attach it to tidy, following its schedule (Behaviors list > Attach).
      await a.createBehavior(dailyBehavior("stretch", ["07:00"]));
      const all = await a.behaviors();
      const parent = all.find((row) => row.title === "tidy")!, stretch = all.find((row) => row.title === "stretch")!;
      await a.updateBehavior(stretch, { ...valuesFromGraph(stretch), parentBehaviorId: parent.id, inheritParentSchedule: true });
      const promoted = (await a.behaviors()).find((row) => row.title === "tidy")!;
      const shared = promoted.schedules![0]!.schedule_slots[0]!.id;
      expect(promoted.routine_schedule).toEqual({ kind: "parent", times: [{ slotId: shared, name: "09:00" }] });
      expect((await restore(world, macA, bytes)).status).toBe("applied");
      const restored = (await a.behaviors()).find((row) => row.title === "tidy")!;
      expect(restored.schedules!.flatMap((schedule) => schedule.schedule_slots.map((slot) => [slot.id, slot.start_time.slice(0, 5)]))).toEqual([[shared, "08:15"]]);
      expect(restored.routine_schedule).toEqual({ kind: "parent", times: [{ slotId: shared, name: "09:00" }] });
    });
  }, 120_000);

  // Ticket 399 (B34): a BehaviorLog backup records each Occurrence in the timezone its
  // local_date was computed in, so any backup the app writes passes its own restore preview
  // (a timezone change does not move past Occurrences). Removing a time on the web keeps a
  // marked past Occurrence detached, with no schedule entry and no configuration event; the
  // export (toJsonOccurrence in packages/core/src/resolvers/export.resolver.ts) used to stamp
  // it with the Behavior's current timezone, so after a timezone change the bundle contradicted
  // itself and the restore preview refused every later backup. It now uses the zone the
  // Occurrence was generated in.
  it("after a time removed on the web and a timezone change, a new backup passes its own restore preview and restores", async () => {
    await withScript(config!, "known-restore-detached-zone", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync, wait }) => {
      await a.createBehavior(dailyBehavior("call", ["09:00", "12:00"]));
      expect((await sync(macA)).state).toBe("current");
      wait({ hours: 3 });
      const noon = (await a.occurrences("2026-12-01", "2026-12-01")).find((row) => row.schedule_start_time?.startsWith("12:00"))!;
      await a.mark(noon, "completed");
      expect((await sync(macA)).state).toBe("current");
      // On the web, the person removes 12:00 from call.
      const [call] = await web.behaviors();
      const values = valuesFromGraph(call!);
      values.schedules[0]!.timeEntries = values.schedules[0]!.timeEntries.filter((entry) => entry.startTime !== "12:00");
      await web.updateBehavior(call!, values);
      expect((await sync(macA)).state).toBe("current");
      const kept = (await world.macEntities(macA)).find((row) => row.kind === "occurrence" && row.id === noon.id)!.value as Record<string, unknown>;
      expect([kept.status, kept.local_date, kept.behavior_schedule_slot_id, kept.behavior_configuration_event_id]).toEqual(["completed", "2026-12-01", null, null]);
      // The person travels and changes the timezone in Settings on the Mac, then backs up.
      await a.setTimezone("Pacific/Auckland");
      const bytes = await backUp(world, macA);
      const result = await preview(world, macA, bytes);
      expect(result.status).toBe("previewed");
      expect(result.message).toBe("BehaviorLog restore preview ready.");
      expect(result.preview!.errors).toEqual([]);
      expect((await restore(world, macA, bytes)).status).toBe("applied");
      const restored = (await world.macEntities(macA)).find((row) => row.kind === "occurrence" && row.id === noon.id)!.value as Record<string, unknown>;
      expect([restored.status, restored.local_date]).toEqual(["completed", "2026-12-01"]);
    });
  }, 120_000);
});
