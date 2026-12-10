import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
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

/**
 * Export & Import > Restore: choose the file, Preview, then tick the backup box, type
 * RESTORE and Apply, with the same form fields the restore panel posts.
 * The two import-run IDs are random in the app. `previewRunId` pins the preview run's ID
 * so a test does not depend on the draw (see the first test for why the draw matters).
 */
async function restore(world: World, mac: Mac, bytes: Uint8Array, previewRunId = "00000000-0000-4000-8000-000000000000") {
  world.use(mac);
  const profile = await world.profile(mac);
  const upload = new FormData();
  upload.set("restore_behaviorlog_file", new File([new Uint8Array(bytes)], "cadence.behaviorlog.zip"));
  vi.mocked(crypto.randomUUID).mockImplementationOnce(() => previewRunId as `${string}-${string}-${string}-${string}-${string}`);
  const preview = await previewLocalBehaviorLogRestore(profile, upload, world.now);
  expect(preview.status).toBe("previewed");
  expect(preview.preview!.errors).toEqual([]);
  expect(preview.previewRun!.id).toBe(previewRunId);
  const form = new FormData();
  form.set("bundle_payload", Buffer.from(bytes).toString("base64"));
  form.set("upload_file_name", "cadence.behaviorlog.zip");
  form.set("restore_preview_run_id", preview.previewRun!.id);
  form.set("preview_fingerprint", preview.preview!.previewFingerprint);
  form.set("local_data_fingerprint", preview.preview!.localDataFingerprint);
  form.set("archive_fingerprint", preview.archiveFingerprint!);
  form.set("confirm_backup", "yes");
  form.set("confirm_restore_text", "RESTORE");
  form.set("confirm_sensitive_notes", "yes");
  return applyLocalBehaviorLogRestore(profile, form, world.now);
}

describe.skipIf(!config)("known sync bugs: BehaviorLog restore on a Mac", () => {
  // Correct behavior: a restore's preview and apply runs reach the account in one sync and
  // the hosted apply inserts the preview run before the apply run that references it (or the
  // foreign key is deferred, as the Mac's SQLite apply already does). Today
  // cadence_private.apply_account_sync_plan inserts import runs ordered by id, so whenever
  // the random apply-run id sorts below the random preview-run id (about half of all
  // restores, and the same for BehaviorLog imports) every later sync of this Mac fails.
  it("known bug: after a restore whose apply run id sorts first, every sync fails on the import-run foreign key", async () => {
    await withScript(config!, "known-restore-fk-order", "2026-12-01T15:00:00Z", async ({ world, macA, a, sync }) => {
      await a.createBehavior(dailyBehavior("water", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      const bytes = await backUp(world, macA);
      const applied = await restore(world, macA, bytes, "ffffffff-ffff-4fff-bfff-ffffffffffff");
      expect(applied.status).toBe("applied");
      const runs = (await world.macEntities(macA)).filter((row) => row.kind === "import_run")
        .map((row) => ({ id: row.id, mode: (row.value as Record<string, unknown>).import_mode, accepted: (row.value as Record<string, unknown>).accepted_preview_run_id }));
      const applyRun = runs.find((run) => run.mode === "restore_apply")!;
      expect(applyRun.accepted).toBe("ffffffff-ffff-4fff-bfff-ffffffffffff");
      expect(applyRun.id < "ffffffff-ffff-4fff-bfff-ffffffffffff").toBe(true);
      const failure = { state: "failed", message: "insert or update on table \"behaviorlog_import_runs\" violates foreign key constraint \"behaviorlog_import_runs_accepted_preview_owner_fkey\"" };
      expect(await sync(macA)).toEqual(failure);
      expect(await sync(macA)).toEqual(failure);
      await world.restart(macA);
      expect(await sync(macA)).toEqual(failure);
      expect((await world.hostedEnvelope()).entities.filter((row) => row.kind === "import_run")).toEqual([]);
    });
  }, 120_000);

  // Correct behavior: both stores set imported_interventions.occurrence_id to null when the
  // Occurrence is deleted, so the merge should accept the web's delete and keep the restored
  // passive intervention with no Occurrence. Today the merged graph keeps the dangling id and
  // resolveAccountSync throws on every attempt.
  it("known bug: a restored reminder history row pointing at an Occurrence the web deleted stops sync for good", async () => {
    await withScript(config!, "known-restore-intervention", "2026-12-01T15:00:00Z", async ({ world, macA, macB, web, sync }) => {
      await web.createBehavior(dailyBehavior("water", ["09:00"]));
      // The hosted reminder job plans deliveries; the Mac receives them with the account.
      await web.planReminders();
      expect((await sync(macA)).state).toBe("current");
      const bytes = await backUp(world, macA);
      // Restoring the Mac's own fresh backup turns every reminder delivery into a passive
      // imported intervention that points at its Occurrence.
      expect((await restore(world, macA, bytes)).status).toBe("applied");
      expect((await world.macEntities(macA)).filter((row) => row.kind === "imported_intervention").length).toBeGreaterThan(0);
      // Before the Mac syncs (offline), the person moves the time on the web with the edit
      // form, which posts the same schedule and slot ids; the 09:00 Occurrences go.
      const [water] = await web.behaviors();
      const retimed = valuesFromGraph(water!);
      retimed.scheduledTime = "10:00";
      retimed.schedules[0]!.timeEntries[0]!.startTime = "10:00";
      await web.updateBehavior(water!, retimed);
      const first = await sync(macA);
      expect(first.state).toBe("failed");
      expect(first.state === "failed" && first.message).toMatch(/^The account imported_intervention [0-9a-f-]{36} references missing occurrence [0-9a-f-]{36}; read a complete graph before synchronizing\.$/);
      await world.restart(macA);
      expect(await sync(macA)).toEqual(first);
      // The other Mac is unaffected, and never receives the restore.
      expect((await sync(macB)).state).toBe("current");
    });
  }, 120_000);

  // Correct behavior: with the accepted preserve_append_only_history policy a restore that
  // returns a marked Occurrence to its backed-up status appends a status event (or keeps the
  // current status). Today it rewrites the status alone; the hosted contract refuses that
  // write on every sync until the person happens to mark that Occurrence again.
  it("known bug: restoring a backup from before a mark leaves the Mac unable to sync", async () => {
    await withScript(config!, "known-restore-status", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, sync, wait }) => {
      await a.createBehavior(dailyBehavior("water", ["09:00"]));
      expect((await sync(macA)).state).toBe("current");
      const bytes = await backUp(world, macA);
      wait({ hours: 1 });
      const [today] = await a.occurrences("2026-12-01", "2026-12-01");
      await a.mark(today!, "completed");
      expect((await sync(macA)).state).toBe("current");
      expect((await restore(world, macA, bytes)).status).toBe("applied");
      const [restored] = await a.occurrences("2026-12-01", "2026-12-01");
      expect(restored!.status).toBe("unresolved");
      const statuses = (await world.macEntities(macA)).filter((row) => row.kind === "status_event").map((row) => (row.value as Record<string, unknown>).status);
      expect(statuses).toEqual(["completed"]);
      const failure = { state: "failed", message: "An Occurrence status change requires append-only status history." };
      expect(await sync(macA)).toEqual(failure);
      await world.restart(macA);
      expect(await sync(macA)).toEqual(failure);
      // The only way out today: mark that same Occurrence again, which undoes the restore.
      await a.mark(restored!, "completed");
      expect((await sync(macA)).state).toBe("current");
      expect((await sync(macB)).state).toBe("current");
    });
  }, 120_000);

  // Correct behavior: an Occurrence missing from the backup is deleted once, Note and all.
  // Today the plan also clears its Note as a separate write of the same row, so the native
  // store refuses the whole restore. No second device or sync is involved.
  it("known bug: restoring a backup that lacks a later Occurrence with a Note always fails", async () => {
    await withScript(config!, "known-restore-note-delete", "2026-12-01T15:00:00Z", async ({ world, macA, a }) => {
      await a.createBehavior(dailyBehavior("water", ["09:00"]));
      const bytes = await backUp(world, macA);
      await a.createBehavior(dailyBehavior("walk", ["18:00"]));
      const walk = (await a.occurrences("2026-12-01", "2026-12-01")).find((row) => row.schedule_start_time?.startsWith("18:00"))!;
      await a.note(walk, "felt good");
      const result = await restore(world, macA, bytes);
      expect(result.status).toBe("error");
      expect(result.message).toBe("An import plan writes or deletes the same record more than once.");
      // A fresh preview builds the same plan, so the backup can never be restored.
      const again = await restore(world, macA, bytes, "00000000-0000-4000-8000-000000000001");
      expect(again.message).toBe("An import plan writes or deletes the same record more than once.");
    });
  }, 120_000);

  // Correct behavior: a restore after a timezone change writes one timezone for a parent and
  // its followers (the current one, as a profile timezone change does), or replaces both. Today
  // the edited follower comes back in the backup's timezone while its unchanged parent keeps
  // the current one, and the native routine check refuses the whole restore.
  it("known bug: after a timezone change, restoring a backup with an edited follower always fails", async () => {
    await withScript(config!, "known-restore-follower-zone", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, sync }) => {
      const slotId = crypto.randomUUID();
      const base = dailyBehavior("morning routine", ["07:00"]);
      const parent: BehaviorInput = { ...base, schedules: [{ ...base.schedules[0]!, timeEntries: [{ ...base.schedules[0]!.timeEntries[0]!, id: slotId }] }],
        routineSchedule: { kind: "parent", times: [{ slotId, name: "Morning" }] } } as BehaviorInput;
      await a.createGroup(parent, [{ ...dailyBehavior("stretch", ["07:00"]), inheritParentSchedule: true, routineSchedule: { kind: "follow", slotIds: [slotId] } } as BehaviorInput]);
      expect((await sync(macA)).state).toBe("current");
      expect((await a.profile()).timezone).toBe("America/New_York");
      const bytes = await backUp(world, macA);
      // The person travels and changes the timezone in Settings on the web.
      await web.setTimezone("Asia/Tokyo");
      expect((await sync(macA)).state).toBe("current");
      const stretch = (await a.behaviors()).find((row) => row.title === "stretch")!;
      await a.updateBehavior(stretch, { ...valuesFromGraph(stretch), title: "stretch well" });
      expect((await sync(macA)).state).toBe("current");
      const result = await restore(world, macA, bytes);
      expect(result.status).toBe("error");
      expect(result.message).toBe("The shared time and its followers must be updated together.");
      expect((await a.behaviors()).map((row) => [row.title, row.timezone]).sort()).toEqual([["morning routine", "Asia/Tokyo"], ["stretch well", "Asia/Tokyo"]]);
    });
  }, 120_000);
});
