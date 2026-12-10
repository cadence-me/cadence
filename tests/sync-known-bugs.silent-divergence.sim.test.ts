import { describe, expect, it, vi } from "vitest";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { planAccountSync, synchronizeAccount } from "../apps/desktop/src/account/account-sync";
import { tauriBridge } from "./helpers/sync-chaos/tauri-bridge";
import { errorMessage, type Mac, type World } from "./helpers/sync-chaos/world";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

// Chaos seeds 201 and 247 (campaign full1): every quiet round both Macs report "current",
// yet Postgres holds an Unresolved Occurrence and its status history that the Mac lacks.
// Two rules disagree. Local generation (planOccurrenceGeneration's removedByPlan and the
// Rust `protected` check) deletes an Unresolved Occurrence that is no longer scheduled
// even when it has status history, and deletes its status events with it. The account
// merge treats status history as protection (protectedOccurrenceIds), so it never sends
// that deletion and silently writes the rows back to the Mac. Normally the refresh after
// a sync skips generation (coverage is current) and the restored rows stay. With the
// known coverage bug (an archived Behavior keeps an older timezone, so commitSyncState
// fails), generation runs at every refresh, so each "current" sync restores the rows and
// the refresh right after deletes them again.
const MAC_COVERAGE = "The sync plan has a different creation instant or profile timezone.";

const kindsHeld = (entities: readonly { kind: string; id: string; value: unknown }[], occurrenceId: string) =>
  entities.filter((entity) => entity.id === occurrenceId || ((entity.kind === "status_event" || entity.kind === "reminder_delivery")
    && (entity.value as { occurrence_id?: string }).occurrence_id === occurrenceId)).map((entity) => entity.kind).sort();

/** The writes of a plan that touch one Occurrence or its children, as "operation:kind". */
const touching = (writes: readonly { kind: string; id: string; operation: string; value?: unknown; expected?: unknown }[], occurrenceId: string) =>
  writes.filter((write) => kindsHeld([{ kind: write.kind, id: write.id, value: write.value ?? write.expected }], occurrenceId).length)
    .map((write) => `${write.operation}:${write.kind}`).sort();

async function refreshOutcome(world: World, mac: Mac) {
  try { await world.refresh(mac); return "ok"; } catch (error) { return errorMessage(error); }
}

describe.skipIf(!config)("known sync bugs: silent divergence", () => {
  it("known bug: an Occurrence marked and un-marked on the web, then retimed away, is missing on every Mac while each sync reports current", async () => {
    await withScript(config!, "silent-divergence-history", "2026-12-01T15:00:00Z", async ({ world, macA, macB, a, web, wait, sync }) => {
      const read = await a.createBehavior(dailyBehavior("Read", ["20:00"]));
      await a.createBehavior(dailyBehavior("Walk", ["18:00"]));
      expect((await sync(macA)).state).toBe("current");
      wait({ minutes: 5 });
      // The known coverage bug: archive Walk and change the timezone on the web.
      await web.setActive((await web.behaviors()).find((row) => row.title === "Walk")!, false);
      await web.setTimezone("Europe/Madrid");
      // On the web Timeline: mark today's Read Completed, move Read to 21:00 (the marked
      // row keeps 20:00), then undo the mark. The row is Unresolved with two status events.
      const x = (await web.occurrences("2026-12-01", "2026-12-01")).find((row) => row.behavior_id === read.id)!;
      await web.mark(x, "completed");
      const graph = (await web.behaviors()).find((row) => row.id === read.id)!;
      const values = valuesFromGraph(graph);
      values.schedules[0]!.timeEntries[0]!.startTime = "21:00";
      await web.updateBehavior(graph, values);
      await web.mark((await web.occurrences("2026-12-01", "2026-12-01")).find((row) => row.id === x.id)!, "unresolved");
      const held = ["occurrence", "reminder_delivery", "reminder_delivery", "status_event", "status_event"];
      expect(kindsHeld((await world.hostedEnvelope()).entities, x.id)).toEqual(held);

      for (const mac of [macA, macB]) {
        for (let round = 0; round < 3; round += 1) {
          wait({ minutes: 3 });
          // The sync itself brings the rows in, and the Mac's stored baseline is the hosted snapshot.
          world.use(mac);
          expect((await synchronizeAccount(mac.profileId, mac.client, () => world.now.toString())).state).toBe("current");
          expect(kindsHeld(await world.macEntities(mac), x.id)).toEqual(held);
          const hosted = await world.hostedEnvelope();
          world.use(mac);
          const context = await tauriBridge.invoke("auth_account_sync_context", {}) as { baselineFingerprint: string };
          expect(context.baselineFingerprint).toBe(hosted.fingerprint);
          // The screen load after the sync runs generation, which deletes the row and its
          // history locally, then fails on the coverage bug.
          expect(await refreshOutcome(world, mac)).toBe(MAC_COVERAGE);
          expect(kindsHeld(await world.macEntities(mac), x.id)).toEqual([]);
          expect(kindsHeld((await world.hostedEnvelope()).entities, x.id)).toEqual(held);
          // The next merge sees the rows in the baseline and the account, not on the Mac, and
          // plans to write them back without a conflict or a hosted deletion.
          const { inputs, plan } = await planAccountSync(mac.profileId, mac.client);
          expect(kindsHeld(inputs.baseline.entities, x.id)).toEqual(held);
          expect(kindsHeld(inputs.local.entities, x.id)).toEqual([]);
          expect(plan.conflicts).toEqual([]);
          expect(touching(plan.hostedWrites, x.id)).toEqual([]);
          expect(touching(plan.localWrites, x.id)).toEqual(["upsert:occurrence", "upsert:reminder_delivery", "upsert:reminder_delivery", "upsert:status_event", "upsert:status_event"]);
        }
      }

      // Correct: the Macs and the account agree on this row after a sync that reports
      // "current" (generation keeps an Occurrence with status history, as the account merge
      // and the sync delete guard do, or the merge sends the deletion). Today, after the
      // app's own sync-then-refresh, both Macs lack the row and its history on every round.
      for (const mac of [macA, macB]) {
        expect((await sync(mac)).state).toBe("current");
        expect(kindsHeld(await world.macEntities(mac), x.id)).toEqual([]);
      }
      expect(kindsHeld((await world.hostedEnvelope()).entities, x.id)).toEqual(held);
      expect(world.trace.filter((entry) => entry.op === "refresh-after-sync").map((entry) => entry.detail)).toEqual([MAC_COVERAGE, MAC_COVERAGE]);
    });
  }, 120_000);
});
