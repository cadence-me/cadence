import { describe, expect, it, vi } from "vitest";
import type { BehaviorInput } from "@cadence/core/behavior-store";
import { synchronizeReviewedAccount } from "../apps/desktop/src/account/account-sync";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";
import { errorMessage } from "./helpers/sync-chaos/world";
import { loadLocalTimeline } from "../apps/desktop/src/local-timeline.service";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

/** The message a person sees when an action fails, or "ok". */
const outcome = async (run: () => Promise<unknown>) => { try { await run(); return "ok"; } catch (error) { return errorMessage(error); } };
const GUARD = "An occurrence delete target changed or is protected.";

describe.skipIf(!config)("known sync bugs: timezone operations", () => {
  // Chaos seeds 352 and 431 ("op timezone.change: An occurrence delete target changed or is
  // protected."). The pause's back-on day never moves on a timezone change
  // (docs/DESKTOP_DATA_MODEL.md, "Behavior end and pause"), so moving west re-opens the pause
  // over hours that had already passed after the person was back. Generation then removes the
  // elapsed bare rows the pause now covers (docs/RECURRENCE_RULES.md, "Which Occurrences stop":
  // stopped Unresolved rows go, past ones included). The planner
  // (packages/core/src/resolvers/occurrence.resolver.ts `removedByPlan`) and Postgres
  // (`apply_occurrence_generation_plan`, `behavior_stops_occurrence`) both judge a row by its
  // instant in the Behavior's zone. The Mac's guard (apps/desktop/src-tauri/src/local_store/
  // occurrence.rs `run_may_stop_day`, called from `generate`) instead compares the row's stored
  // `local_date`, written in the old zone, with the pause days in the new zone, finds the row
  // after the back-on day, treats it as protected and refuses the whole plan.
  it("known bug: changing the Mac timezone west the day a pause ended reports an error, and every later Mac screen load fails", async () => {
    await withScript(config!, "tz-ops-pause-west", "2026-12-01T00:00:00Z", async ({ world, macA, a, wait }) => {
      await a.setTimezone("Asia/Tokyo");
      // 1 December, 09:00 in Tokyo. Walk pauses now and is back on 2 December.
      const walk = await a.createBehavior(dailyBehavior("Walk", ["06:30", "10:30"]));
      await a.runAction(walk, { kind: "pause", pause: { fromOn: "2026-12-01", fromTime: null, backOn: "2026-12-02" } });
      // 2 December, 11:00 in Tokyo: the person is back, and today's 06:30 and 10:30 have passed
      // unmarked (1 December 21:30Z and 2 December 01:30Z).
      wait({ hours: 26 });
      await a.open();
      const back = await a.occurrences("2026-12-02", "2026-12-02");
      expect(back.map((row) => [row.local_date, row.schedule_start_time, row.status])).toEqual([
        ["2026-12-02", "06:30:00", "unresolved"], ["2026-12-02", "10:30:00", "unresolved"],
      ]);

      // Settings > Timezone on the Mac: Los Angeles, where it is still 1 December, 18:00.
      // Correct: the timezone saves with "Timezone saved." and generation either keeps the two
      // passed rows or removes them, as the web and Postgres would. Today the save commits the
      // timezone, then reports the guard's message.
      expect(await outcome(() => a.setTimezone("America/Los_Angeles"))).toBe(GUARD);
      expect((await a.profile()).timezone).toBe("America/Los_Angeles");

      // The rows stay inside the generation window (it reads from the pause start), so every
      // later refresh plans the same delete: the Timeline fails now, the next day, and after a
      // restart. Correct: the Timeline loads.
      world.use(macA);
      expect(await outcome(() => loadLocalTimeline(7, world.now))).toBe(GUARD);
      wait({ hours: 24 });
      await world.restart(macA);
      world.use(macA);
      expect(await outcome(() => loadLocalTimeline(7, world.now))).toBe(GUARD);
    });
  }, 120_000);

  // Chaos seed 143 ("op slot.retime: Configuration event plan does not match behavior state.
  // [22023]"). Not the old weekday-order artifact: the web form posted a valid graph. The web
  // removed the first of two schedules, so the form renumbered the other to position 0, while
  // the Mac still held both. The review asked about the Mac's future Occurrences of the removed
  // schedule (Account: Deleted). Keeping one Mac copy makes `carryParents`
  // (packages/core/src/resolvers/account-sync.resolver.ts) bring its slot and schedule back
  // with their old position 0 (a deleted parent comes back by design, per the comment there),
  // and nothing renumbers, so the account holds two schedules at position 0. The web builds the
  // previous configuration with `compareSchedules`
  // (packages/core/src/resolvers/behavior-configuration.resolver.ts), which breaks the tie by
  // content; Postgres builds it with `order by schedule.sort_order, schedule.id`
  // (`cadence_private.current_behavior_configuration_snapshot`), so when the ids order the
  // other way, `insert_behavior_configuration_event` refuses every configuration write.
  it("known bug: after keeping a Mac Occurrence of a schedule the web removed, every web edit and the web timezone save fail", async () => {
    await withScript(config!, "tz-ops-duplicate-schedule-position", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      // Random ids order this way half the time; fixed here so the run is deterministic.
      const [low, high] = [crypto.randomUUID(), crypto.randomUUID()].sort() as [string, string];
      const exact = (startTime: string) => [{ kind: "exact" as const, preset: null, startTime, endTime: null, sortOrder: 0 }];
      const call: BehaviorInput = {
        title: "Call", description: null, categoryId: null, recurrenceRule: { frequency: "daily", interval: 1 }, scheduledTime: "21:30",
        schedules: [
          { id: low, recurrenceRule: { frequency: "daily", interval: 1 }, sortOrder: 0, timeEntries: exact("21:30") },
          { id: high, recurrenceRule: { frequency: "weekly", interval: 1, daysOfWeek: ["monday", "tuesday", "wednesday", "thursday"] }, sortOrder: 1, timeEntries: exact("10:30") },
        ],
        browserReminderEnabled: true, emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true,
      };
      await a.createBehavior(call);
      expect((await sync(macA)).state).toBe("current");
      wait({ minutes: 5 });

      // The Mac changes the reminder; the web removes the daily schedule before the Mac syncs.
      const onMac = (await a.behaviors())[0]!;
      await a.updateBehavior(onMac, { ...valuesFromGraph(onMac), reminderOffsetMinutes: 10 });
      const onWeb = (await web.behaviors())[0]!;
      const edited = valuesFromGraph(onWeb);
      edited.schedules = edited.schedules.filter((schedule) => schedule.id !== low).map((schedule, sortOrder) => ({ ...schedule, sortOrder }));
      edited.recurrenceRule = edited.schedules[0]!.recurrenceRule;
      edited.scheduledTime = "10:30";
      await web.updateBehavior(onWeb, edited);
      wait({ minutes: 5 });

      // The review: keep the Mac's copy of one Occurrence the account shows as Deleted, take the
      // account for everything else. The answer applies.
      expect((await sync(macA)).state).toBe("conflict");
      let kept = false;
      const decisions = macA.review!.conflicts.map((conflict) => {
        const keep = !kept && conflict.kind === "occurrence" && conflict.hosted === null && conflict.local !== null;
        kept ||= keep;
        return { kind: conflict.kind, id: conflict.id, choice: keep ? "local" as const : "hosted" as const };
      });
      world.use(macA);
      expect(await synchronizeReviewedAccount(macA.profileId, macA.client, macA.review!.inputs, decisions, () => world.now.toString()))
        .toMatchObject({ state: "current" });

      // The removed schedule is back (intended), at the position the other one now holds.
      const graph = (await web.behaviors())[0]!;
      expect(graph.schedules!.map((schedule) => [schedule.id === low ? "daily" : "weekly", schedule.sort_order]).sort())
        .toEqual([["daily", 0], ["weekly", 0]]);

      // Correct: the restored schedule takes the next free position (or the order ties break the
      // same way on both sides), and the web saves. Today Edit Behavior > Save and Settings >
      // Timezone both fail on the web until the Behavior is saved again on a Mac.
      const refused = "Configuration event plan does not match behavior state. [22023]";
      expect(await outcome(() => web.updateBehavior(graph, { ...valuesFromGraph(graph), reminderOffsetMinutes: 15 }))).toBe(refused);
      expect(await outcome(() => web.setTimezone("Europe/Madrid"))).toBe(refused);
      expect((await web.profile()).timezone).toBe("America/New_York");
    });
  }, 120_000);
});
