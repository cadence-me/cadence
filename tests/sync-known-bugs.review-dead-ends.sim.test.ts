import { describe, expect, it, vi } from "vitest";
import { synchronizeReviewedAccount } from "../apps/desktop/src/account/account-sync";
import { readHostedConfig } from "./helpers/sync-chaos/hosted";
import { valuesFromGraph } from "./helpers/sync-chaos/ops";
import { dailyBehavior, withScript } from "./helpers/sync-chaos/script";

vi.mock("@tauri-apps/api/core", async () => {
  const { tauriBridge: bridge } = await import("./helpers/sync-chaos/tauri-bridge");
  return { isTauri: () => true, invoke: (command: string, args?: Record<string, unknown>) => bridge.invoke(command, args) };
});
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), unstable_cache: (run: unknown) => run }));

const config = process.env.CADENCE_SYNC_CHAOS === "1" ? readHostedConfig() : null;

const STALE = "The synchronization conflict review is stale. Review the current changes again.";
const PROTECTED = "An Occurrence with a Note, status history, tracked time, or resolved status cannot be deleted during synchronization.";
const failed = (message: string) => ({ state: "failed", message });
type Review = { conflicts: readonly { kind: string; reason: string; local: unknown; hosted: unknown }[] } | null;
/** The open review as the person sees it: kind/reason, and which side shows "Deleted". */
const shape = (review: Review) => {
  const counts: Record<string, number> = {};
  for (const c of review?.conflicts ?? []) {
    const key = `${c.kind} ${c.reason}${c.local === null ? " (Mac: Deleted)" : ""}${c.hosted === null ? " (Account: Deleted)" : ""}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
};

describe.skipIf(!config)("known sync bugs: the conflict review itself", () => {
  // B15, fixed by Ticket 406. A review planned against data that has since changed is planned
  // again on the next sync (Sync now, the online event, the retry timer, a resume), and an
  // answer that went stale is planned again too. The Mac's own midnight refresh generates the
  // next day's Occurrences, which used to be enough to block sync until Cadence was reopened.
  it("a review left open past midnight is planned again, and its answer applies", async () => {
    await withScript(config!, "review-dead-ends-stale", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      const onMac = (await a.behaviors())[0]!;
      await a.updateBehavior(onMac, { ...valuesFromGraph(onMac), title: "Walk outside" });
      const onWeb = (await web.behaviors())[0]!;
      await web.updateBehavior(onWeb, { ...valuesFromGraph(onWeb), title: "Walk the dog" });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(shape(macA.review)).toEqual({ "behavior concurrent_update": 1 });
      const opened = macA.review!;

      // Nobody edits anything; the Mac's day refresh brings the next day's Occurrences in.
      wait({ hours: 24 });
      await a.open();
      // Sync now plans the review again against the current data: the same question.
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(macA.review!.inputs).not.toBe(opened.inputs);
      expect(shape(macA.review)).toEqual({ "behavior concurrent_update": 1 });
      expect(await world.resolveReview(macA, world.rng, "hosted")).toMatchObject({ state: "current" });
      expect(macA.review).toBeNull();
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect((await a.behaviors())[0]).toMatchObject({ title: "Walk the dog" });

      // An answer given to the review opened before midnight applies too, with no restart.
      wait({ minutes: 5 });
      await a.updateBehavior((await a.behaviors())[0]!, { ...valuesFromGraph((await a.behaviors())[0]!), title: "Walk at dawn" });
      await web.updateBehavior((await web.behaviors())[0]!, { ...valuesFromGraph((await web.behaviors())[0]!), title: "Walk at dusk" });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      wait({ hours: 24 });
      await a.open();
      expect(await world.resolveReview(macA, world.rng, "local")).toMatchObject({ state: "current" });
      expect(macA.review).toBeNull();
      expect((await web.behaviors())[0]).toMatchObject({ title: "Walk at dawn" });
    });
  }, 120_000);

  // B15, fixed by Ticket 406. An unrelated change on either side while the review is open
  // makes the answer stale; the answer is planned again against the current data, asks the
  // same question, and applies.
  it("an unrelated web edit while the review is open does not block the answer", async () => {
    await withScript(config!, "review-dead-ends-stale-web", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      await a.createBehavior(dailyBehavior("Read", ["20:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      const onMac = (await a.behaviors()).find((row) => row.title === "Walk")!;
      await a.updateBehavior(onMac, { ...valuesFromGraph(onMac), title: "Walk outside" });
      const onWeb = (await web.behaviors()).find((row) => row.title === "Walk")!;
      await web.updateBehavior(onWeb, { ...valuesFromGraph(onWeb), title: "Walk the dog" });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });

      const read = (await web.behaviors()).find((row) => row.title === "Read")!;
      await web.updateBehavior(read, { ...valuesFromGraph(read), description: "Before bed" });
      expect(await world.resolveReview(macA, world.rng, "local")).toMatchObject({ state: "current" });
      expect(macA.review).toBeNull();
      expect(await sync(macA)).toMatchObject({ state: "current" });
      const titles = (rows: { title: string; description: string | null }[]) => rows.map(({ title, description }) => `${title}: ${description ?? ""}`).sort();
      expect(titles(await web.behaviors())).toEqual(["Read: Before bed", "Walk outside: "]);
      expect(titles(await a.behaviors())).toEqual(["Read: Before bed", "Walk outside: "]);
    });
  }, 120_000);

  // Correct: "Use this Mac version" either applies (the plan appends the definition or
  // configuration event that the reverted fields need) or is not offered. Today the review
  // offers it, the resolver plans the Behavior row without the event, and apply_account_sync_plan
  // rejects it (supabase/migrations/20261027221625_account_sync_active_behavior_timezones.sql:458-479).
  // Only "Use account version" applies, which discards what the person did on the Mac.
  it("known bug: 'Use this Mac version' is rejected when the Mac archived a Behavior the web edited", async () => {
    await withScript(config!, "review-dead-ends-archive", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      await a.setActive((await a.behaviors())[0]!, false);
      const onWeb = (await web.behaviors())[0]!;
      await web.updateBehavior(onWeb, { ...valuesFromGraph(onWeb), description: "With the dog" });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(shape(macA.review)).toEqual({ "behavior concurrent_update": 1 });
      const review = macA.review;

      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed("A Behavior definition change requires append-only definition history."));
      expect(macA.review).not.toBeNull();
      macA.review = review;
      expect(await world.resolveReview(macA, world.rng, "hosted")).toMatchObject({ state: "current" });
      expect((await a.behaviors())[0]).toMatchObject({ active: true, description: "With the dog" });
    });
  }, 120_000);

  // Same root cause, the other history kind: the web archived, the Mac edited the description.
  it("known bug: 'Use this Mac version' is rejected when the web archived a Behavior the Mac edited", async () => {
    await withScript(config!, "review-dead-ends-archive-web", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      await web.setActive((await web.behaviors())[0]!, false);
      const onMac = (await a.behaviors())[0]!;
      await a.updateBehavior(onMac, { ...valuesFromGraph(onMac), description: "With the dog" });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed("A Behavior configuration change requires append-only configuration history."));
    });
  }, 120_000);

  // Correct: an Occurrence that holds a Note is not offered for deletion (the "Deleted" side
  // is not a choice, or the row is kept automatically as docs/USER_FLOWS.md:905-906 describes
  // for one-sided protected deletion). Today the review offers "Use this Mac version"
  // (Deleted), and choosing it always fails.
  it("known bug: the review offers deleting an Occurrence with a Note, and that choice always fails", async () => {
    await withScript(config!, "review-dead-ends-protected", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["20:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await web.open();
      wait({ minutes: 5 });
      const walk = (await a.behaviors())[0]!;
      const values = valuesFromGraph(walk);
      values.schedules[0]!.timeEntries[0]!.startTime = "21:00";
      await a.updateBehavior(walk, values);
      const tonight = (await web.occurrences("2026-12-01", "2026-12-01")).find((row) => row.schedule_start_time?.startsWith("20:00"))!;
      await web.note(tonight, "Take the long route");
      expect(await sync(macA)).toEqual({ state: "conflict", count: 1 });
      expect(shape(macA.review)).toEqual({ "occurrence delete_vs_update (Mac: Deleted)": 1 });
      const review = macA.review;

      expect(await world.resolveReview(macA, world.rng, "local")).toEqual(failed(PROTECTED));
      macA.review = review;
      expect(await world.resolveReview(macA, world.rng, "hosted")).toMatchObject({ state: "current" });
    });
  }, 120_000);

  // Correct: one timezone wins and both copies move to it, whichever answer is given. The
  // review lists the profile, the Behavior and every future Occurrence (32 rows). Before
  // Ticket 402 (B2) neither "all account" nor "all Mac" applied and the Mac never synced
  // again. "All Mac" now applies and both copies move to Tokyo; "all account" still differs
  // from the accepted merge.
  it("known bug: a timezone changed on the Mac and on the web gives a review whose account answer cannot apply", async () => {
    await withScript(config!, "review-dead-ends-timezone", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      await a.setTimezone("Asia/Tokyo");
      await web.setTimezone("Europe/Berlin");
      expect(await sync(macA)).toEqual({ state: "conflict", count: 32 });
      expect(shape(macA.review)).toEqual({ "profile concurrent_update": 1, "behavior concurrent_update": 1, "occurrence concurrent_update": 30 });
      const review = macA.review;

      const differs = failed("The hosted synchronization result differs from the accepted merge.");
      expect(await world.resolveReview(macA, world.rng, "hosted")).toEqual(differs);
      macA.review = review;
      expect(await world.resolveReview(macA, world.rng, "local")).toMatchObject({ state: "current" });
      expect([(await a.profile()).timezone, (await web.profile()).timezone]).toEqual(["Asia/Tokyo", "Asia/Tokyo"]);

      await world.restart(macA);
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);

  // Correct: the Occurrences' configuration pointer follows whichever Behavior version wins, so
  // one field edited on both sides is one question. Today each side re-points every future
  // Occurrence at its own new configuration event, the review asks about all 30 of them
  // separately, and a mixed answer is accepted that leaves the Behavior on the Mac's event and
  // its Occurrences on the account's.
  it("known bug: one reminder setting edited on both sides asks about every future Occurrence", async () => {
    await withScript(config!, "review-dead-ends-derived", "2026-12-01T15:00:00Z", async ({ world, macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      await web.open();
      wait({ minutes: 5 });
      const onMac = (await a.behaviors())[0]!;
      await a.updateBehavior(onMac, { ...valuesFromGraph(onMac), reminderOffsetMinutes: 5 });
      const onWeb = (await web.behaviors())[0]!;
      await web.updateBehavior(onWeb, { ...valuesFromGraph(onWeb), reminderOffsetMinutes: 15 });
      expect(await sync(macA)).toEqual({ state: "conflict", count: 31 });
      expect(shape(macA.review)).toEqual({ "behavior concurrent_update": 1, "occurrence concurrent_update": 30 });
      for (const c of macA.review!.conflicts.filter((row) => row.kind === "occurrence")) {
        const local = c.local as Record<string, unknown>, hosted = c.hosted as Record<string, unknown>;
        expect(Object.keys(local).filter((key) => JSON.stringify(local[key]) !== JSON.stringify(hosted[key])).sort()).toEqual(["behavior_configuration_event_id", "updated_at"]);
      }

      // "Use this Mac version" for the Behavior, "Use account version" for every Occurrence.
      world.use(macA);
      const decisions = macA.review!.conflicts.map((c) => ({ kind: c.kind, id: c.id, choice: c.kind === "behavior" ? "local" as const : "hosted" as const }));
      expect(await synchronizeReviewedAccount(macA.profileId, macA.client, macA.review!.inputs, decisions, () => world.now.toString())).toMatchObject({ state: "current" });
      const { entities } = await world.hostedEnvelope();
      const walk = entities.find((row) => row.kind === "behavior")!.value as { current_configuration_event_id: string; reminder_offset_minutes: number };
      const reviewed = new Set(decisions.filter((d) => d.kind === "occurrence").map((d) => d.id));
      const pointers = new Set(entities.filter((row) => row.kind === "occurrence" && reviewed.has(row.id)).map((row) => (row.value as { behavior_configuration_event_id: string }).behavior_configuration_event_id));
      expect(walk.reminder_offset_minutes).toBe(5);
      // All 30 reviewed Occurrences point at the account's configuration event, not the Behavior's current one.
      expect(pointers.size).toBe(1);
      expect(pointers.has(walk.current_configuration_event_id)).toBe(false);
    });
  }, 120_000);

  // B24, fixed by Ticket 406. After a lost reply the next sync asks the account's receipt
  // whether the Mac's plan committed, records the baseline the reply would have given, and
  // simply sends the newer Note. The Mac's own earlier write is no longer a conflict.
  it("after a lost apply reply, the Mac's next edit of the same row syncs without a review", async () => {
    await withScript(config!, "review-dead-ends-lost-reply", "2026-12-01T15:00:00Z", async ({ macA, a, web, wait, sync }) => {
      await a.createBehavior(dailyBehavior("Walk", ["09:00"]));
      expect(await sync(macA)).toMatchObject({ state: "current" });
      wait({ minutes: 5 });
      await a.note((await a.occurrences("2026-12-01", "2026-12-01"))[0]!, "first");
      macA.actor.failNext({ target: "/rpc/apply_account_sync_plan", phase: "after" });
      expect(await sync(macA)).toEqual(failed("TypeError: fetch failed: injected network fault"));
      expect((await web.occurrences("2026-12-01", "2026-12-01")).map((row) => row.note)).toEqual(["first"]);

      wait({ minutes: 1 });
      await a.note((await a.occurrences("2026-12-01", "2026-12-01"))[0]!, "second");
      expect(await sync(macA)).toMatchObject({ state: "current" });
      expect(macA.review).toBeNull();
      expect((await web.occurrences("2026-12-01", "2026-12-01")).map((row) => row.note)).toEqual(["second"]);
      expect((await a.occurrences("2026-12-01", "2026-12-01")).map((row) => row.note)).toEqual(["second"]);
      expect(await sync(macA)).toMatchObject({ state: "current" });
    });
  }, 120_000);
});
