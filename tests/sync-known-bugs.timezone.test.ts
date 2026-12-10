import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { resolveAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { resolveGenerationWindow, type OccurrenceGenerationPlan } from "@cadence/core/resolvers/occurrence.resolver";
import { summarizeOccurrenceSyncPlans } from "@cadence/core/services/occurrence-sync";
import { localGenerationCoverageWindows } from "../apps/desktop/src/local-generation.service";

// Pure halves of the timezone bugs the sync chaos simulator found. The end-to-end
// repros, on real SQLite stores and a loopback Supabase stack, are in
// tests/sync-known-bugs.timezone.sim.test.ts.

const now = Temporal.Instant.from("2026-12-01T15:05:00Z");
const planIn = (timezone: string): OccurrenceGenerationPlan => ({
  create: [], updateUnresolved: [], deleteUnresolved: [],
  generationWindow: resolveGenerationWindow({ now, timezone, horizonDays: 30 }),
} as unknown as OccurrenceGenerationPlan);

describe("known sync bugs: timezone (pure)", () => {
  it("the Mac takes Occurrence coverage from active Behaviors only, so an archived Behavior's old timezone stays out", () => {
    // B1, fixed by Ticket 403. After a timezone change the active Behavior is in Madrid and the
    // archived one keeps New York (docs/DESKTOP_DATA_MODEL.md: "Archived Behaviors and historical
    // Occurrences remain unchanged"). apps/desktop/src/local-generation.service.ts passes
    // coverage windows from active Behaviors only, as the web does
    // (lib/services/occurrence.service.ts), so the summary keeps the profile zone and the Rust
    // commitSyncState accepts it. Archived plans still count.
    const plans = [planIn("Europe/Madrid"), planIn("America/New_York")];
    const graphs = [{ behavior: { active: true } }, { behavior: { active: false } }] as unknown as Parameters<typeof localGenerationCoverageWindows>[0];
    const fallbackWindow = resolveGenerationWindow({ now, timezone: "Europe/Madrid", horizonDays: 30 });
    const coverageWindows = localGenerationCoverageWindows(graphs, plans);
    expect(coverageWindows).toEqual([plans[0]!.generationWindow]);
    const asTheMacCallsIt = summarizeOccurrenceSyncPlans({ plans, coverageWindows, fallbackWindow, timezone: "Europe/Madrid" });
    expect(asTheMacCallsIt.timezone).toBe("Europe/Madrid");
    expect(asTheMacCallsIt.behaviorCount).toBe(2);
  });

  const profile = (timezone: string): AccountSyncEntity => ({ kind: "profile", id: "profile", value: { timezone } });
  const behavior = (timezone: string): AccountSyncEntity => ({ kind: "behavior", id: "walk", value: { id: "walk", title: "Walk", active: true, timezone, user_id: "owner" } });
  const snapshot = (entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities });

  it("known bug: a Mac timezone change and a Behavior added elsewhere in the old zone merge with no timezone write for that Behavior", () => {
    // Mac A moved the profile to Madrid offline; the web added an active Walk in New York.
    const plan = resolveAccountSync({
      accountLinkId: "link",
      baseline: snapshot([profile("America/New_York")]),
      local: snapshot([profile("Europe/Madrid")]),
      hosted: snapshot([profile("America/New_York"), behavior("America/New_York")]),
    });
    // Today the plan sends the profile change alone, so the server rule "A profile timezone
    // change requires a timezone write for every active Behavior." rejects it on every retry.
    // Correct: the merge re-expresses the hosted-only active Behavior in the merged profile
    // zone (an upsert with the new timezone and a timezone_changed configuration event), or
    // sends it to review.
    expect(plan.conflicts).toEqual([]);
    expect(plan.hostedWrites.map((write) => [write.kind, write.operation])).toEqual([["profile", "upsert"]]);
    expect(plan.localWrites.map((write) => [write.kind, (write.value as { timezone?: string }).timezone])).toEqual([["behavior", "America/New_York"]]);
  });

  it("known bug: a Behavior created in the old zone merges into an account whose timezone changed elsewhere and stays in the old zone", () => {
    // The other order: the timezone change is already hosted, and Mac B (still in New York)
    // brings a new active Walk. The hosted rule only checks plans that write the profile, so
    // this plan is accepted and leaves an active Behavior outside the profile timezone.
    const plan = resolveAccountSync({
      accountLinkId: "link",
      baseline: snapshot([profile("America/New_York")]),
      local: snapshot([profile("America/New_York"), behavior("America/New_York")]),
      hosted: snapshot([profile("Europe/Madrid")]),
    });
    // Correct: the merged Walk is in Europe/Madrid, as a timezone change on this device
    // would have put it.
    expect(plan.conflicts).toEqual([]);
    const merged = Object.fromEntries(plan.mergedEntities.map((entity) => [entity.kind, (entity.value as { timezone?: string }).timezone]));
    expect(merged).toEqual({ profile: "Europe/Madrid", behavior: "America/New_York" });
  });
});
