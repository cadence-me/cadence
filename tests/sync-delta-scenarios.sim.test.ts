import { describe, expect, it, vi } from "vitest";
import type { BehaviorGraphRecord } from "@cadence/core/behavior-store";
import { accountSyncRoundTally } from "../apps/desktop/src/account/account-sync";
import { saveLocalDayNote } from "../apps/desktop/src/local-day-note.service";
import { getLocalExportDownload } from "../apps/desktop/src/local-export.service";
import { applyLocalBehaviorLogRestore, previewLocalBehaviorLogRestore } from "../apps/desktop/src/local-restore.service";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { compareModeEndStates, compareSnapshots } from "./helpers/sync-chaos/invariants";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { createPrng } from "./helpers/sync-chaos/prng";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";
import { tauriBridge } from "./helpers/sync-chaos/tauri-bridge";
import type { Mac, SyncMode, World } from "./helpers/sync-chaos/world";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;
const titled = (rows: BehaviorGraphRecord[], title: string) => rows.find((row) => row.title === title)!;
const roundCount = (key: string) => accountSyncRoundTally().get(key) ?? 0;

async function quiesceAndAssert(world: World, macA: Mac, macB: Mac) {
  for (let round = 0; round < 4; round += 1) {
    expect(await world.sync(macA)).toMatchObject({ state: "current" });
    expect(await world.sync(macB)).toMatchObject({ state: "current" });
    const views = [
      { name: "mac-a", entities: await world.macEntities(macA) },
      { name: "mac-b", entities: await world.macEntities(macB) },
      { name: "postgres", entities: (await world.hostedEnvelope()).entities },
    ];
    if (compareSnapshots(views).length === 0) {
      expect(await world.checkDeltaInvariants(macA)).toEqual([]);
      expect(await world.checkDeltaInvariants(macB)).toEqual([]);
      return;
    }
  }
  const views = [
    { name: "mac-a", entities: await world.macEntities(macA) },
    { name: "mac-b", entities: await world.macEntities(macB) },
    { name: "postgres", entities: (await world.hostedEnvelope()).entities },
  ];
  expect(compareSnapshots(views)).toEqual([]);
  expect(await world.checkDeltaInvariants(macA)).toEqual([]);
  expect(await world.checkDeltaInvariants(macB)).toEqual([]);
}

async function backUp(world: World, mac: Mac): Promise<Uint8Array> {
  world.use(mac);
  const download = await getLocalExportDownload(await world.profile(mac), "behaviorlog", {
    range: "all", now: world.now, includeNotes: true, includeTimeTracking: true,
  });
  return download.bytes!;
}

async function restoreBackup(world: World, mac: Mac, bytes: Uint8Array) {
  world.use(mac);
  const profile = await world.profile(mac);
  const upload = new FormData();
  upload.set("restore_behaviorlog_file", new File([new Uint8Array(bytes)], "cadence.behaviorlog.zip"));
  const preview = await previewLocalBehaviorLogRestore(profile, upload, world.now);
  expect(preview.status).toBe("previewed");
  expect(preview.preview!.errors).toEqual([]);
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
  const applied = await applyLocalBehaviorLogRestore(profile, form, world.now);
  expect(applied.status).toBe("applied");
}

// Ticket 410 Part D (design §8.5 & §7): deterministic delta-sync integration scenarios.
describe.skipIf(!config)("sync delta scenarios (Ticket 410 Part D)", () => {
  it.each([
    ["step 1: delta read interrupted", { layer: "network" as const, target: "/rpc/read_account_sync_changes", phase: "before" as const }],
    ["step 2: crash after journal write, before hosted apply", { layer: "native" as const, target: "auth_write_sync_journal", phase: "after" as const, crash: true }],
    ["step 3: hosted committed, reply lost", { layer: "network" as const, target: "/rpc/apply_account_sync_plan", phase: "after" as const }],
    ["step 4: crash during local delta transaction", { layer: "native" as const, target: "auth_apply_account_sync_delta", phase: "before" as const, crash: true }],
    ["step 5: crash after local delta commit", { layer: "native" as const, target: "auth_apply_account_sync_delta", phase: "after" as const, crash: true }],
    ["step 6: fault during hosted digest audit", { layer: "network" as const, target: "/rpc/read_account_sync_digest", phase: "after" as const }],
  ])("crash recovery at %s", async (_label, fault) => {
    await withScript(config!, `delta-crash-${fault.target}-${fault.phase}`, "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync, checkDeltaInvariants }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00"]));
      await web.createBehavior(dailyBehavior("Read", ["20:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });
      expect(await checkDeltaInvariants(macA)).toEqual([]);

      // Move clock past 24h for step 6 so the daily digest audit is due.
      if (fault.target.includes("digest")) {
        wait({ hours: 25 });
      } else {
        // Make a local edit on Mac A and a hosted edit on a different Behavior so a delta round has hosted writes.
        const walk = titled(await a.behaviors(), "Walk");
        await a.updateBehavior(walk, { ...valuesFromGraph(walk), description: "Updated on Mac A" });
        const read = titled(await web.behaviors(), "Read");
        await web.updateBehavior(read, { ...valuesFromGraph(read), description: "Updated on Web" });
      }

      if (fault.layer === "network") macA.actor.failNext(fault);
      else macA.store.failNext(fault);

      const first = await sync(macA);
      const unused = fault.layer === "network" ? macA.actor.clearFault() : macA.store.clearFault();
      expect(unused).toBe(false);
      // Step 6 audit failure is non-fatal or fails cleanly; all other steps fail or recover.
      if (fault.layer === "network" && fault.target.includes("apply")) {
        expect(first.state).toBe("failed");
        await world.restart(macA);
      }

      // Next sync recovers from the durable journal (if written) and converges.
      wait({ minutes: 1 });
      await quiesceAndAssert(world, macA, macB);
      if (!fault.target.includes("digest")) {
        expect(titled(await web.behaviors(), "Walk").description).toBe("Updated on Mac A");
        expect(titled(await web.behaviors(), "Read").description).toBe("Updated on Web");
        expect(titled(await a.behaviors(), "Read").description).toBe("Updated on Web");
      }
    }, "delta");
  }, 120_000);

  it("concurrent local edits during a delta round preserve outside-W changes", async () => {
    await withScript(config!, "delta-local-concurrent-edit", "2026-12-01T15:00:00Z", async ({ world, macA, macB, web, wait, sync, checkDeltaInvariants }) => {
      await web.createBehavior(dailyBehavior("Alpha", ["08:00"]));
      await web.createBehavior(dailyBehavior("Beta", ["19:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });

      // Web updates Alpha; inject a local day note (outside W) right before `auth_apply_account_sync_delta`.
      const alphaWeb = titled(await web.behaviors(), "Alpha");
      await web.updateBehavior(alphaWeb, { ...valuesFromGraph(alphaWeb), description: "Web Alpha" });

      let injected = false;
      const baseInvoke = macA.store.invoke.bind(macA.store);
      const originalUse = world.use.bind(world);
      const deltaBefore = roundCount("delta:current");
      world.use = (mac: Mac) => {
        if (mac !== macA) { originalUse(mac); return; }
        tauriBridge.invoke = async (command, args) => {
          if (command === "auth_apply_account_sync_delta" && !injected) {
            injected = true;
            // Write a day note outside W while the delta round for Alpha is about to commit locally.
            tauriBridge.invoke = (cmd, invokeArgs) => baseInvoke(cmd, invokeArgs);
            const saved = await saveLocalDayNote(macA.profileId, { localDate: "2026-12-01", expectedNote: "", note: "Outside-W day note" }, world.now);
            expect(saved.changed).toBe(true);
            expect(saved.note).toBe("Outside-W day note");
          }
          return baseInvoke(command, args);
        };
      };

      try {
        expect(await sync(macA)).toMatchObject({ state: "current" });
      } finally {
        world.use = originalUse;
      }
      expect(injected).toBe(true);
      expect(roundCount("delta:current")).toBeGreaterThan(deltaBefore);
      // I2 must hold: the outside-W day note kept its log entry.
      expect(await checkDeltaInvariants(macA)).toEqual([]);

      // Next delta round sends the outside-W day note to hosted and Mac B receives it.
      wait({ minutes: 1 });
      await quiesceAndAssert(world, macA, macB);
      const hosted = (await world.hostedEnvelope()).entities;
      expect(hosted.some((entity) => entity.kind === "day_note" && (entity.value as { note: string | null }).note === "Outside-W day note")).toBe(true);
    }, "delta");
  }, 120_000);

  it("concurrent in-W edit during local delta commit refuses cleanly and recovers via full round", async () => {
    await withScript(config!, "delta-local-in-w-edit", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync, checkDeltaInvariants }) => {
      await web.createBehavior(dailyBehavior("Alpha", ["08:00"]));
      await web.createBehavior(dailyBehavior("Beta", ["19:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });

      // Web updates Alpha so the delta plan writes Alpha locally on Mac A.
      const alphaWeb = titled(await web.behaviors(), "Alpha");
      await web.updateBehavior(alphaWeb, { ...valuesFromGraph(alphaWeb), description: "Web Alpha" });
      const alphaMac = titled(await a.behaviors(), "Alpha");

      let injected = false;
      const baseInvoke = macA.store.invoke.bind(macA.store);
      const originalUse = world.use.bind(world);
      const refusedBefore = roundCount("full:local_finish_refused");
      world.use = (mac: Mac) => {
        if (mac !== macA) { originalUse(mac); return; }
        tauriBridge.invoke = async (command, args) => {
          if (command === "auth_apply_account_sync_delta" && !injected) {
            injected = true;
            // Edit Alpha locally right before the delta transaction commits -> CAS refusal (§5.4 item 4).
            tauriBridge.invoke = (cmd, invokeArgs) => baseInvoke(cmd, invokeArgs);
            await a.updateBehavior(alphaMac, { ...valuesFromGraph(alphaMac), description: "Concurrent Mac Alpha" });
          }
          return baseInvoke(command, args);
        };
      };

      let status: Awaited<ReturnType<typeof sync>>;
      try {
        status = await sync(macA);
      } finally {
        world.use = originalUse;
      }
      expect(injected).toBe(true);
      expect(roundCount("full:local_finish_refused")).toBeGreaterThan(refusedBefore);
      if (status.state === "conflict" && macA.review) {
        expect(await world.resolveReview(macA, createPrng("in-w-review"), "local")).toMatchObject({ state: "current" });
      } else {
        expect(status).toMatchObject({ state: "current" });
      }
      wait({ minutes: 1 });
      await quiesceAndAssert(world, macA, macB);
      expect(await checkDeltaInvariants(macA)).toEqual([]);
    }, "delta");
  }, 120_000);

  it("reviews and answers a conflict while delta rounds run, then resumes delta rounds", async () => {
    await withScript(config!, "delta-conflict-review", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync, checkDeltaInvariants }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00"]));
      await web.createBehavior(dailyBehavior("Filler", ["20:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });

      // Both sides edit Walk's title concurrently -> conflict.
      const walkMac = titled(await a.behaviors(), "Walk");
      await a.updateBehavior(walkMac, { ...valuesFromGraph(walkMac), title: "Walk (Mac)" });
      const walkWeb = titled(await web.behaviors(), "Walk");
      await web.updateBehavior(walkWeb, { ...valuesFromGraph(walkWeb), title: "Walk (Web)" });

      const conflictBefore = roundCount("delta:conflict");
      const status = await sync(macA);
      expect(status.state).toBe("conflict");
      expect(macA.review?.conflicts.length).toBeGreaterThan(0);
      expect(roundCount("delta:conflict")).toBeGreaterThan(conflictBefore);

      const reviewed = await world.resolveReview(macA, createPrng("delta-review"), "local");
      expect(reviewed).toMatchObject({ state: "current" });
      expect(await checkDeltaInvariants(macA)).toEqual([]);

      // Follow-up edit runs as a clean delta round and propagates everywhere.
      wait({ minutes: 5 });
      const deltaBefore = roundCount("delta:current");
      const updated = titled(await a.behaviors(), "Walk (Mac)");
      await a.updateBehavior(updated, { ...valuesFromGraph(updated), description: "After review" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(roundCount("delta:current")).toBeGreaterThan(deltaBefore);
      expect(await sync(macB)).toMatchObject({ state: "current" });
      await quiesceAndAssert(world, macA, macB);
      expect(titled(await web.behaviors(), "Walk (Mac)").description).toBe("After review");
    }, "delta");
  }, 120_000);

  it("catches up after 35 days offline with horizon generation on both sides and a schedule change", async () => {
    await withScript(config!, "delta-35-day-offline", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync, checkDeltaInvariants }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00", "18:00"]));
      await web.createBehavior(dailyBehavior("Stretch", ["07:30"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });

      macA.actor.offline = true;
      for (let day = 1; day <= 35; day += 1) {
        wait({ hours: 24 });
        // Generate on both sides across the 35-day absence.
        if (day % 5 === 0) {
          await web.open();
          await world.refresh(macA);
        }
        // Mid-absence schedule change on the web.
        if (day === 18) {
          const walk = titled(await web.behaviors(), "Walk");
          const values = valuesFromGraph(walk);
          values.schedules[0]!.timeEntries[0]!.startTime = "09:30";
          await web.updateBehavior(walk, values);
        }
      }
      // Mark an offline-generated Occurrence on Mac A (exercises R2 twin unification) before reconnecting.
      const stretch = titled(await a.behaviors(), "Stretch");
      const offlineOccs = (await a.occurrences("2027-01-01", "2027-01-05")).filter((row) => row.behavior_id === stretch.id && row.status === "unresolved");
      expect(offlineOccs.length).toBeGreaterThan(0);
      await a.mark(offlineOccs[0]!, "completed");
      const macWalk = titled(await a.behaviors(), "Walk");
      await a.updateBehavior(macWalk, { ...valuesFromGraph(macWalk), description: "Back after 35 days" });

      macA.actor.offline = false;
      const first = await sync(macA);
      if (first.state === "conflict" && macA.review) {
        expect(await world.resolveReview(macA, createPrng("35d-review"), "hosted")).toMatchObject({ state: "current" });
      } else {
        expect(first).toMatchObject({ state: "current" });
      }
      expect(await checkDeltaInvariants(macA)).toEqual([]);
      expect(await sync(macB)).toMatchObject({ state: "current" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await quiesceAndAssert(world, macA, macB);
      const webWalk = titled(await web.behaviors(), "Walk");
      expect(webWalk.schedules?.[0]?.schedule_slots.some((slot) => slot.start_time.startsWith("09:30"))).toBe(true);
      const webStretchOccs = (await web.occurrences("2027-01-01", "2027-01-05")).filter((row) => row.behavior_id === stretch.id && row.local_date === offlineOccs[0]!.local_date);
      expect(webStretchOccs).toHaveLength(1);
      expect(webStretchOccs[0]!.status).toBe("completed");
    }, "delta");
  }, 180_000);

  it("converges after a local BehaviorLog backup restore and resumes delta mode", async () => {
    await withScript(config!, "delta-backup-restore", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync, checkDeltaInvariants }) => {
      await web.createBehavior(dailyBehavior("Walk", ["09:00"]));
      await web.createBehavior(dailyBehavior("Filler", ["20:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });

      const backup = await backUp(world, macA);
      wait({ hours: 2 });
      const walk = titled(await a.behaviors(), "Walk");
      await a.updateBehavior(walk, { ...valuesFromGraph(walk), description: "Post-backup edit" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macB)).toMatchObject({ state: "current" });

      // Restore Mac A from the pre-edit backup (sets force_full), then sync both Macs.
      wait({ hours: 1 });
      await restoreBackup(world, macA, backup);
      const forceFullBefore = roundCount("full:force_full");
      const status = await sync(macA);
      expect(roundCount("full:force_full")).toBeGreaterThan(forceFullBefore);
      if (status.state === "conflict" && macA.review) {
        expect(await world.resolveReview(macA, createPrng("restore-review"), "local")).toMatchObject({ state: "current" });
      } else {
        expect(status).toMatchObject({ state: "current" });
      }
      expect(await checkDeltaInvariants(macA)).toEqual([]);
      expect(await sync(macB)).toMatchObject({ state: "current" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await quiesceAndAssert(world, macA, macB);

      // Follow-up edit runs as a clean delta round again.
      wait({ minutes: 5 });
      const deltaBefore = roundCount("delta:current");
      const walkAfter = titled(await a.behaviors(), "Walk");
      await a.updateBehavior(walkAfter, { ...valuesFromGraph(walkAfter), description: "Resumed delta" });
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(roundCount("delta:current")).toBeGreaterThan(deltaBefore);
      await quiesceAndAssert(world, macA, macB);
    }, "delta");
  }, 120_000);

  it("matches full mode on the two-slots-moved case (R3b / oneSlotPerStartTime)", async () => {
    const runTwoSlotsMoved = async (mode: SyncMode) => {
      let hostedEntities: Awaited<ReturnType<World["hostedEnvelope"]>>["entities"] = [];
      await withScript(config!, `delta-two-slots-moved`, "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync }) => {
        await web.createBehavior(dailyBehavior("Walk", ["08:00", "12:00", "18:00"]));
        expect(await sync(macA)).toMatchObject({ state: "current" });
        expect(await sync(macB)).toMatchObject({ state: "current" });

        // Both sides move different slots onto the same target time (10:00) while offline.
        macA.actor.offline = true;
        const walkMac = titled(await a.behaviors(), "Walk");
        const macValues = valuesFromGraph(walkMac);
        macValues.schedules[0]!.timeEntries[0]!.startTime = "10:00";
        await a.updateBehavior(walkMac, macValues);

        const walkWeb = titled(await web.behaviors(), "Walk");
        const webValues = valuesFromGraph(walkWeb);
        webValues.schedules[0]!.timeEntries[1]!.startTime = "10:00";
        await web.updateBehavior(walkWeb, webValues);

        wait({ hours: 24 });
        await web.open();
        await world.refresh(macA);

        macA.actor.offline = false;
        const status = await sync(macA);
        if (status.state === "conflict" && macA.review) {
          expect(await world.resolveReview(macA, createPrng("two-slots"), "hosted")).toMatchObject({ state: "current" });
        } else {
          expect(status).toMatchObject({ state: "current" });
        }
        expect(await sync(macB)).toMatchObject({ state: "current" });
        expect(await sync(macA)).toMatchObject({ state: "current" });
        await quiesceAndAssert(world, macA, macB);
        hostedEntities = (await world.hostedEnvelope()).entities;
      }, mode);
      return hostedEntities;
    };

    const deltaResult = await runTwoSlotsMoved("delta");
    const fullResult = await runTwoSlotsMoved("full");
    expect(compareModeEndStates(deltaResult, fullResult)).toEqual([]);
  }, 180_000);
});
