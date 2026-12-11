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

describe("sync bugs fixed: timezone (pure)", () => {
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
  const behavior = (timezone: string): AccountSyncEntity => ({ kind: "behavior", id: "walk", value: {
    id: "walk", title: "Walk", active: true, timezone, user_id: "owner", category_id: null, browser_reminder_enabled: false, email_reminder_enabled: false,
    reminder_offset_minutes: 0, current_configuration_event_id: null, updated_at: "2026-12-01T12:00:00Z",
  } });
  const snapshot = (entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities });
  const timezoneEvent = (writes: readonly { kind: string; value?: unknown }[]) => writes.find(({ kind }) => kind === "configuration_event")?.value as
    { changed_fields: string[]; next_configuration: { timezone: string }; previous_configuration: { timezone: string }; source: string } | undefined;

  // B11, fixed by Ticket 405: a Behavior added on one side while the other moved the profile
  // timezone moves to the new zone in the merge, with a timezone configuration event.
  it("a Mac timezone change moves a Behavior the web added in the old zone", () => {
    // Mac A moved the profile to Madrid offline; the web added an active Walk in New York.
    const plan = resolveAccountSync({
      accountLinkId: "link",
      baseline: snapshot([profile("America/New_York")]),
      local: snapshot([profile("Europe/Madrid")]),
      hosted: snapshot([profile("America/New_York"), behavior("America/New_York")]),
    });
    // The plan carries the Walk's timezone write with its event, so the server rule "A
    // profile timezone change requires a timezone write for every active Behavior." holds.
    expect(plan.conflicts).toEqual([]);
    expect(plan.hostedWrites.map((write) => [write.kind, (write.value as { timezone?: string }).timezone ?? null]).sort())
      .toEqual([["behavior", "Europe/Madrid"], ["configuration_event", "Europe/Madrid"], ["profile", "Europe/Madrid"]]);
    expect(timezoneEvent(plan.hostedWrites)).toMatchObject({ changed_fields: ["timezone"], source: "system",
      previous_configuration: { timezone: "America/New_York" }, next_configuration: { timezone: "Europe/Madrid" } });
    expect(plan.localWrites.map((write) => [write.kind, (write.value as { timezone?: string }).timezone ?? null]).sort())
      .toEqual([["behavior", "Europe/Madrid"], ["configuration_event", "Europe/Madrid"]]);
  });

  it("a Behavior created in the old zone on a Mac moves to the account's new timezone", () => {
    // The other order: the timezone change is already hosted, and Mac B (still in New York)
    // brings a new active Walk.
    const plan = resolveAccountSync({
      accountLinkId: "link",
      baseline: snapshot([profile("America/New_York")]),
      local: snapshot([profile("America/New_York"), behavior("America/New_York")]),
      hosted: snapshot([profile("Europe/Madrid")]),
    });
    expect(plan.conflicts).toEqual([]);
    const merged = Object.fromEntries(plan.mergedEntities.filter(({ kind }) => kind !== "configuration_event").map((entity) => [entity.kind, (entity.value as { timezone?: string }).timezone]));
    expect(merged).toEqual({ profile: "Europe/Madrid", behavior: "Europe/Madrid" });
    expect(timezoneEvent(plan.hostedWrites)).toMatchObject({ changed_fields: ["timezone"], next_configuration: { timezone: "Europe/Madrid" } });
  });

  it("an archived Behavior keeps its zone, and one already in the new zone is left alone", () => {
    const archived = { ...behavior("America/New_York"), value: { ...(behavior("America/New_York").value as object), active: false } } as AccountSyncEntity;
    const plan = resolveAccountSync({ accountLinkId: "link", baseline: snapshot([profile("America/New_York")]),
      local: snapshot([profile("America/New_York"), archived]), hosted: snapshot([profile("Europe/Madrid")]) });
    expect(plan.mergedEntities.find(({ kind }) => kind === "behavior")?.value).toMatchObject({ timezone: "America/New_York" });
    expect(plan.hostedWrites.map(({ kind }) => kind).sort()).toEqual(["behavior"]);
  });
});
