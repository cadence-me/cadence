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
  // Correct behavior: one Behavior may hold several schedules that share a start time
  // (docs/PRODUCT_SPEC.md: start times are unique only within a schedule; generation merges
  // the overlapping Occurrences), and restoring its own fresh backup changes nothing. Today
  // the restore matches each backed-up time to a stored entry by Behavior and time alone
  // (actionForSchedule in packages/core/src/resolvers/behaviorlog-restore.resolver.ts), so
  // both 10:30 rows claim the entry with the smaller id, the other 10:30 is planned for
  // deletion, and the rebuilt graph (planBehaviorLogRestoreWrite) holds one entry or one
  // schedule twice. The store refuses every restore of any backup holding such a Behavior,
  // with one of two messages depending on which 10:30 entry's random id sorts first.
  it("known bug: a Behavior with two schedules at the same time makes every restore fail (time entry message)", async () => {
    await withScript(config!, "known-restore-two-schedules-entry", "2026-12-01T15:00:00Z", async ({ world, macA, a, wait }) => {
      await a.createBehavior(twoSchedules(true));
      const bytes = await backUp(world, macA);
      wait({ hours: 1 });
      const result = await restore(world, macA, bytes);
      expect(result.status).toBe("error");
      expect(result.message).toBe("A time entry has a duplicate ID or a different schedule owner.");
      const [water] = await a.behaviors();
      expect(water!.schedules!.map((schedule) => schedule.schedule_slots.map((slot) => slot.start_time.slice(0, 5)))).toEqual([["07:00", "10:30"], ["10:30"]]);
    });
  }, 120_000);

  it("known bug: a Behavior with two schedules at the same time makes every restore fail (schedule message)", async () => {
    await withScript(config!, "known-restore-two-schedules-schedule", "2026-12-01T15:00:00Z", async ({ world, macA, a, wait }) => {
      await a.createBehavior(twoSchedules(false));
      const bytes = await backUp(world, macA);
      wait({ hours: 1 });
      const result = await restore(world, macA, bytes);
      expect(result.status).toBe("error");
      expect(result.message).toBe("A schedule has a duplicate ID or different Behavior.");
    });
  }, 120_000);

  // Correct behavior: restore writes a definition transition for a replaced definition
  // (docs/DATA_MODEL.md, Behavior definition events: "Restore writes ... a transition for a
  // replaced normalized definition"), or keeps the current description, as it does when the
  // description was changed to other text. Today buildRestorePayload
  // (packages/core/src/services/behaviorlog-restore-plan.ts) takes
  // `existingBehavior?.description ?? definition.description`: a cleared description falls
  // through to the backup's text, no event is planned because the bundle carries the
  // Behavior's baseline, and the store refuses the restore.
  it("known bug: clearing a description after a backup makes that backup impossible to restore", async () => {
    await withScript(config!, "known-restore-cleared-description", "2026-12-01T15:00:00Z", async ({ world, macA, a, wait }) => {
      await a.createBehavior({ ...dailyBehavior("piano", ["19:00"]), description: "Scales first" });
      const bytes = await backUp(world, macA);
      wait({ hours: 1 });
      const [piano] = await a.behaviors();
      await a.updateBehavior(piano!, { ...valuesFromGraph(piano!), description: null });
      const result = await restore(world, macA, bytes);
      expect(result.status).toBe("error");
      expect(result.message).toBe("An imported definition change requires its append-only history event.");
      // Changing the description to other text instead restores fine (and keeps the new text).
      const [cleared] = await a.behaviors();
      await a.updateBehavior(cleared!, { ...valuesFromGraph(cleared!), description: "Chords" });
      expect((await restore(world, macA, bytes)).status).toBe("applied");
      expect((await a.behaviors()).map((row) => row.description)).toEqual(["Chords"]);
    });
  }, 120_000);

  // Correct behavior: a restore that puts back a Behavior's backed-up times leaves no named
  // shared time pointing at a time entry it deletes (docs/PRODUCT_SPEC.md, "Sub-behaviors and
  // routines", Portability): it restores the routine fields with the times, or moves the shared
  // time to its replacement. Today planBehaviorLogRestoreWrite
  // (packages/core/src/services/behaviorlog-write-plan.ts) rebuilds the schedule from the
  // backup but, because the Behavior's own fields still match ("keep"), leaves its stored
  // routine_schedule naming the deleted 09:00 entry, and the store refuses the restore.
  it("known bug: making a Behavior a routine after a backup and changing its time makes that backup impossible to restore", async () => {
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
      expect(promoted.routine_schedule).toEqual({ kind: "parent", times: [{ slotId: promoted.schedules![0]!.schedule_slots[0]!.id, name: "09:00" }] });
      const result = await restore(world, macA, bytes);
      expect(result.status).toBe("error");
      expect(result.message).toBe("A following sub-behavior needs a shared time on its parent schedule.");
      // Detaching stretch does not help: tidy keeps its shared time.
      const attached = (await a.behaviors()).find((row) => row.title === "stretch")!;
      await a.updateBehavior(attached, { ...valuesFromGraph(attached), parentBehaviorId: null });
      expect((await restore(world, macA, bytes)).message).toBe("A following sub-behavior needs a shared time on its parent schedule.");
    });
  }, 120_000);

  // Correct behavior: a BehaviorLog backup records each Occurrence in the timezone its
  // local_date was computed in, so any backup the app writes passes its own restore preview
  // (a timezone change does not move past Occurrences). Today removing a time on the web keeps
  // a marked past Occurrence detached, with no schedule entry and no configuration event. The
  // export (toJsonOccurrence in packages/core/src/resolvers/export.resolver.ts) then stamps a
  // detached Occurrence with the Behavior's current timezone, so after a timezone change the
  // bundle contradicts itself and the restore preview (toOccurrencePlan in
  // packages/core/src/resolvers/behaviorlog-import.resolver.ts) refuses every later backup.
  it("known bug: after a time removed on the web and a timezone change, every new backup fails the restore preview", async () => {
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
      expect(result.message).toBe("BehaviorLog restore preview found validation errors.");
      expect(result.preview!.errors.map((error) => error.message)).toEqual([
        `Occurrence ${noon.id} declares local_date 2026-12-01, but scheduled_for_utc resolves to 2026-12-02 in Pacific/Auckland.`,
      ]);
    });
  }, 120_000);
});
