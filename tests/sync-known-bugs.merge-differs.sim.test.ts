import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

const DIFFERS = "The hosted synchronization result differs from the accepted merge.";
type Row = Record<string, unknown>;
const occurrences = (entities: readonly { kind: string; value: unknown }[]) =>
  entities.filter((entity) => entity.kind === "occurrence").map((entity) => entity.value as Row);

/*
 * Both bugs share one mechanism. `apply_account_sync_plan` writes an Occurrence upsert with
 * `insert ... on conflict (id) do update`, naming the scheduling columns whenever the plan
 * changes one of them. The Postgres trigger `clear_occurrence_configuration_lineage`
 * (supabase/migrations/20260901200000_preserve_occurrence_lineage_on_sync_upsert.sql) then sets
 * `behavior_configuration_event_id` to null. The Mac's merge keeps the lineage the Mac holds, so
 * the hosted fingerprint never equals `plan.mergedFingerprint`; the apply is rolled back and the
 * same plan is rebuilt on every retry. Ticket 402 (B2) restores the event the plan wrote when it
 * is the Behavior's current configuration event, so the timezone case below syncs; the slot
 * removal (B3) keeps an older event, which the account still clears.
 */
describe.skipIf(!config)("known sync bugs: hosted result differs from the accepted merge", () => {
  // Correct: the Mac syncs; the past 11:00 Occurrence loses its time on both sides and ends with
  // the same lineage on both (null, as the hosted rule in docs/DATA_MODEL.md says: "Any update
  // that names an Occurrence identity or schedule-snapshot column clears captured lineage").
  it("known bug: removing a time on the Mac from a Behavior with a past Occurrence stops sync for good", async () => {
    await withScript(config!, "merge-differs-slot-delete", "2026-12-01T15:00:00Z", async ({ world, macA, a, wait, sync }) => {
      const created = await a.createBehavior(dailyBehavior("Walk", ["11:00", "20:00"]));
      expect(await sync(macA)).toEqual({ state: "current", completedAt: "2026-12-01T15:00:00Z" });

      // 11:00 New York has passed; the person removes that time on the Mac.
      wait({ hours: 2 });
      const current = (await a.behaviors()).find((row) => row.id === created.id)!;
      const values = valuesFromGraph(current);
      values.schedules[0]!.timeEntries = values.schedules[0]!.timeEntries
        .filter((entry) => entry.startTime !== "11:00").map((entry, sortOrder) => ({ ...entry, sortOrder }));
      await a.updateBehavior(current, values);

      expect(await sync(macA)).toEqual({ state: "failed", message: DIFFERS });
      wait({ minutes: 5 });
      expect(await sync(macA)).toEqual({ state: "failed", message: DIFFERS });

      // The Mac nulled the slot (SQLite ON DELETE SET NULL) and kept the lineage.
      const local = occurrences(await world.macEntities(macA)).find((row) => row.local_date === "2026-12-01" && row.schedule_start_time === "11:00:00")!;
      expect(local.behavior_schedule_slot_id).toBeNull();
      expect(local.behavior_configuration_event_id).toEqual(expect.any(String));
      // Nothing reached the account: the hosted row still points at the removed time.
      const hosted = occurrences((await world.hostedEnvelope()).entities).find((row) => row.id === local.id)!;
      expect(hosted.behavior_schedule_slot_id).toEqual(expect.any(String));
      expect(hosted.behavior_configuration_event_id).toBe(local.behavior_configuration_event_id);
    });
  }, 120_000);

  // Fixed by Ticket 402 (B2): the Mac syncs the new timezone; the rescheduled future
  // Occurrences keep the new configuration event on both sides, as the web's generation
  // boundary does (it restores the verified event in a lineage-only update after the snapshot
  // update, docs/DATA_MODEL.md). The account apply now does the same.
  it("changing the timezone on a linked Mac reaches the account with the new lineage", async () => {
    await withScript(config!, "merge-differs-timezone", "2026-12-01T15:00:00Z", async ({ world, macA, a, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["08:00", "20:00"]));
      expect(await sync(macA)).toEqual({ state: "current", completedAt: "2026-12-01T15:00:00Z" });

      const hostedBefore = new Map(occurrences((await world.hostedEnvelope()).entities).map((row) => [row.id as string, row]));
      await a.setTimezone("Asia/Tokyo");

      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(await sync(macA)).toMatchObject({ state: "current" });

      // The Mac moved its future Occurrences in place and advanced their lineage; the account
      // holds the same rows.
      const hostedRows = new Map(occurrences((await world.hostedEnvelope()).entities).map((row) => [row.id as string, row]));
      const moved = occurrences(await world.macEntities(macA)).filter((row) => {
        const before = hostedBefore.get(row.id as string);
        return before && Date.parse(String(before.scheduled_for)) !== Date.parse(String(row.scheduled_for));
      });
      // Every future 08:00 and 20:00 New York Occurrence through 2027-01-01 moved to Tokyo time.
      expect(moved.length).toBeGreaterThan(50);
      for (const row of moved) {
        const hosted = hostedRows.get(row.id as string)!;
        expect(row.behavior_configuration_event_id).toEqual(expect.any(String));
        expect(row.behavior_configuration_event_id).not.toBe(hostedBefore.get(row.id as string)!.behavior_configuration_event_id);
        expect(hosted.behavior_configuration_event_id).toBe(row.behavior_configuration_event_id);
        expect(Date.parse(String(hosted.scheduled_for))).toBe(Date.parse(String(row.scheduled_for)));
      }
      expect((await world.hostedEnvelope()).entities.find((entity) => entity.kind === "profile")!.value).toMatchObject({ timezone: "Asia/Tokyo" });
    });
  }, 120_000);
});
