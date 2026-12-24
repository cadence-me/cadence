import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import React from "react";
import { firstLinkIncludesTravel, hasRecognizedLocalData, preparePrivateFirstLinkImport } from "@cadence/core/services/first-account-link";
import { DEFAULT_CATEGORY_NAMES } from "@cadence/core/types/database";
import { accountSyncFingerprint, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import type { PortabilitySnapshot } from "@cadence/core/types/portability-rows";
import { FirstAccountLinkChoice } from "../apps/desktop/src/account/account-panel";
import { portabilityEntities, type HostedEnvelope } from "../apps/desktop/src/account/account-sync";
import { canonicalJson } from "../apps/desktop/src/account/canonical-json";
import { applyVerifiedFirstLinkPlan, assertFirstLinkLocalUnchanged, commitFirstLink, completedFirstLinkState, existingRecordsFromHostedEnvelope, finishFirstAccountLink, finishReviewedFirstAccountLink, firstLinkAccountSyncBaseline, firstLinkFailureBackupPath, firstLinkLocalFingerprint, localChangedSinceFirstLinkAttempt, planFirstLinkReconciliation, reconcileLocalFromHosted, recoverRejectedFirstLinkReview, stabilizeFirstLinkAttempt } from "../apps/desktop/src/account/first-link";


// Only the travel-only first-link tests drive the native store; the rest inject their providers.
const mocks = vi.hoisted(() => ({ command: vi.fn(), begin: vi.fn(), exported: vi.fn() }));
vi.mock("../apps/desktop/src/local-store", () => ({
  localCommand: mocks.command,
  finishAccountSync: () => { throw new Error("First link must use its own guarded commit."); },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.begin }));
vi.mock("../apps/desktop/src/local-export.service", () => ({ getLocalExportPageData: mocks.exported }));

function snapshot(): PortabilitySnapshot {
  const profile = { id: "local", timezone: "America/New_York", email: "", display_name: null, created_at: "now", updated_at: "now" };
  return { revision: 0, profile, categories: DEFAULT_CATEGORY_NAMES.map((name, sort_order) => ({ id: `c${sort_order}`, user_id: profile.id, name, sort_order, created_at: "now", updated_at: "now" })), graphs: [], definitionEvents: [], configurationEvents: [], occurrences: [], statusEvents: [], timeSessions: [], importRuns: [], mappings: [], importedNotes: [], importedInterventions: [] };
}

const graph = (entities: readonly AccountSyncEntity[] = []): AccountSyncSnapshot => ({
  entities: [{ kind: "profile" as const, id: "profile", value: { timezone: "America/New_York" } }, ...entities],
});
const behavior = (title: string, id = "shared") => ({ kind: "behavior" as const, id, value: { id, title } });
type PlanArgs = Omit<Parameters<typeof planFirstLinkReconciliation>[0], "accountLinkId">;
const plan = (args: PlanArgs) => planFirstLinkReconciliation({ accountLinkId: "hosted", ...args }).plan;
// Private import of `local` into `hosted` with no post-choice edits.
const importPlan = (local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) =>
  plan({ ...preparePrivateFirstLinkImport(local, hosted), hosted, choice: "import", localUnchanged: true, outboxHighWater: 0 });
const emptyInputs = { accountLinkId: "hosted", baseline: { entities: [] }, local: { entities: [] }, hosted: { entities: [] }, baselineFingerprint: "b", hostedFingerprint: "h", outboxHighWater: 1 };
const attempt = <C extends "import" | "ignore">(choice: C) => ({ attemptId: "attempt", localFingerprint: "l", hostedFingerprint: "h", preAttemptBaselineJson: '{"entities":[]}', choice });
const conflict = <R extends "concurrent_update" | "append_id_collision">(reason: R) =>
  ({ kind: "behavior", id: "shared", reason, baseline: null, local: { title: "Mac" }, hosted: { title: "Account" } } as const);
type CommitDeps = Parameters<typeof commitFirstLink>[1];
// commitFirstLink steps that succeed quietly unless a test overrides them.
const steps = (overrides: Partial<CommitDeps> = {}): CommitDeps => ({
  importHosted: async () => ({ conflictCount: 0 }), backupLocal: async () => "unused", readHosted: async () => ({}),
  applyLocal: async () => undefined, saveBaseline: async () => undefined, ...overrides,
});

describe("first desktop account link", () => {
  it("does not mistake untouched seed rows for recognized local data", () => {
    expect(hasRecognizedLocalData(snapshot())).toBe(false);
  });

  it("reviews an edited default Category description during first-link import", () => {
    const category = (id: string, description: string | null): AccountSyncEntity => ({
      kind: "category", id, value: { id, name: DEFAULT_CATEGORY_NAMES[0], description, sort_order: 0, created_at: "2026-06-08T12:00:00Z" },
    });
    const local = graph([category("mac", "Appointments")]);
    const hosted = graph([category("web", null)]);
    expect(firstLinkIncludesTravel(hosted)).toBe(false);
    expect(firstLinkIncludesTravel(local)).toBe(true);
    const planned = importPlan(local, hosted);
    expect(planned.conflicts).toMatchObject([{ kind: "category", id: "web", local: { description: "Appointments" }, hosted: { description: null } }]);
    expect(planned.hostedWrites).toEqual([]);
  });

  it("offers the first-link choice for each saved travel preference", () => {
    const defaults = { enabled: false, baseLocationText: null, mode: null, navigationPreference: null,
      routingConsentAt: null, onboardingCompletedAt: null, updatedAt: "2026-09-22T00:00:00Z" } as const;
    expect(hasRecognizedLocalData({ ...snapshot(), travelSettings: defaults })).toBe(false);
    for (const preference of [{ enabled: true }, { baseLocationText: "Private base" }, { mode: "walking" as const },
      { navigationPreference: "apple_maps" as const }, { routingConsentAt: defaults.updatedAt }, { onboardingCompletedAt: defaults.updatedAt }]) {
      const local = { ...snapshot(), travelSettings: { ...defaults, ...preference } };
      expect(hasRecognizedLocalData(local)).toBe(true);
      expect(firstLinkIncludesTravel({ entities: portabilityEntities(local) })).toBe(true);
    }
  });

  it("preserves private travel fields and history while matching existing category identities", () => {
    const category = (id: string, created_at: string) => ({ kind: "category" as const, id,
      value: { id, name: "Health", description: null, sort_order: 0, created_at, updated_at: created_at } });
    const local: AccountSyncSnapshot = { entities: [
      { kind: "profile", id: "profile", value: { timezone: "America/New_York", base_location_text: "Private base", travel_mode: "walking" } },
      category("local-category", "2026-09-20T00:00:00Z"),
      { kind: "behavior", id: "behavior", value: { id: "behavior", title: "Walk", category_id: "local-category", location_text: "Private destination", current_configuration_event_id: "history" } },
      { kind: "configuration_event", id: "history", value: { id: "history", behavior_id: "behavior", event_kind: "baseline", previous_configuration: null,
        next_configuration: { categoryId: "local-category", locationText: "Private destination", scheduleGraph: [], browserReminderEnabled: true,
          emailReminderEnabled: false, reminderOffsetMinutes: 0, active: true, timezone: "America/New_York" } } },
    ] };
    const hosted = graph([category("hosted-category", "2026-09-21T00:00:00Z")]);
    const planned = importPlan(local, hosted);
    expect(planned.conflicts).toEqual([]);
    expect(planned.mergedEntities.filter(({ kind }) => kind === "category")).toHaveLength(1);
    const merged = (kind: string) => planned.mergedEntities.find((row) => row.kind === kind)?.value;
    expect(merged("profile")).toMatchObject({ base_location_text: "Private base", travel_mode: "walking" });
    expect(merged("behavior")).toMatchObject({ location_text: "Private destination", category_id: "hosted-category" });
    expect(merged("configuration_event")).toMatchObject({ next_configuration: { location_text: "Private destination", category_id: "hosted-category" } });
    const retried = importPlan(local, { entities: planned.mergedEntities });
    expect(retried.conflicts).toEqual([]);
    expect(retried.hostedWrites).toEqual([]);
  });

  it("reviews conflicting account travel preferences without picking a winner", () => {
    const profile = (base: string): AccountSyncSnapshot => ({ entities: [{ kind: "profile", id: "profile", value: { timezone: "America/New_York", base_location_text: base } }] });
    const hosted = profile("Account base");
    const planned = importPlan(profile("Local base"), hosted);
    expect(planned.conflicts).toMatchObject([{ kind: "profile", reason: "concurrent_update" }]);
    expect(planned.hostedWrites).toEqual([]);
    const historyOnly = graph([{ kind: "configuration_event", id: "old-location", value: { previous_configuration: { location_text: "Removed address" }, next_configuration: { location_text: null } } }]);
    expect(firstLinkIncludesTravel(historyOnly)).toBe(true);
  });

  it("offers the first-link choice when only a global shortcut preference exists", () => {
    expect(hasRecognizedLocalData({ ...snapshot(), noteShortcutStates: [] })).toBe(false);
    expect(hasRecognizedLocalData({ ...snapshot(), noteShortcutStates: [{ id: "global", enabled: true }] })).toBe(true);
  });

  it("offers the first-link choice when only day notes exist", () => {
    const dayNote = { id: "day-note-1", user_id: "local", local_date: "2026-11-10", note: "Slept badly", revision: 1,
      created_at: "2026-11-10T12:00:00Z", updated_at: "2026-11-10T12:00:00Z" };
    expect(hasRecognizedLocalData({ ...snapshot(), dayNotes: [] })).toBe(false);
    expect(hasRecognizedLocalData({ ...snapshot(), dayNotes: [dayNote] })).toBe(true);
    expect(hasRecognizedLocalData({ ...snapshot(), dayNotes: [{ ...dayNote, note: null, revision: 2 }] })).toBe(true);
  });

  it("reuses the pending attempt and pre-commit fingerprints after a hosted-success retry", async () => {
    let saved: { attemptId: string; localFingerprint: string; hostedFingerprint: string; preAttemptBaselineJson: string } | null = null;
    const begin = async (proposed: typeof saved & {}) => saved ??= proposed;
    const first = await stabilizeFirstLinkAttempt({ attemptId: "first", localFingerprint: "local-before", hostedFingerprint: "hosted-before", preAttemptBaselineJson: '{"entities":[]}' }, begin);
    const retry = await stabilizeFirstLinkAttempt({ attemptId: "second", localFingerprint: "local-before", hostedFingerprint: "hosted-after-import", preAttemptBaselineJson: '{"entities":["changed"]}' }, begin);
    expect(retry).toEqual(first);
  });

  it("uploads local shortcut state after BehaviorLog first-link import", () => {
    const shortcut = { kind: "note_shortcut_state" as const, id: "global", value: { id: "global", enabled: true } };
    const baseline = { entities: [shortcut] };
    expect(firstLinkAccountSyncBaseline(baseline, "import").entities).toEqual([]);
    expect(firstLinkAccountSyncBaseline(baseline, "ignore").entities).toEqual([shortcut]);
  });

  it("rejects a restarted pending Import before uploading post-choice local edits", async () => {
    const pending = await stabilizeFirstLinkAttempt({ attemptId: "restart", localFingerprint: "before", hostedFingerprint: "hosted", preAttemptBaselineJson: '{"entities":[]}' }, async (value) => value);
    expect(() => assertFirstLinkLocalUnchanged("after-edit", pending.localFingerprint)).toThrow("before uploading data");
  });

  it("detects product, profile, category, history, and provenance changes", () => {
    const cases: PortabilitySnapshot[] = [];
    const timezone = snapshot(); timezone.profile.timezone = "Europe/Rome"; cases.push(timezone);
    const category = snapshot(); category.categories[0]!.name = "Health"; cases.push(category);
    const graph = snapshot(); graph.graphs.push({} as never); cases.push(graph);
    const history = snapshot(); history.statusEvents.push({} as never); cases.push(history);
    const provenance = snapshot(); provenance.importedNotes.push({} as never); cases.push(provenance);
    expect(cases.every(hasRecognizedLocalData)).toBe(true);
    expect(hasRecognizedLocalData({ ...snapshot(), reminderDeliveries: [{}] })).toBe(true);
  });

  it("renders one explicit import, ignore, or cancel choice", () => {
    const html = renderToStaticMarkup(<FirstAccountLinkChoice busy={false} backupPath="/Backups/cadence.sqlite3" onImport={() => {}} onIgnore={() => {}} onCancel={() => {}} />);
    expect(html).toContain("Import local data into the account");
    expect(html).toContain("Ignore local data and use account data");
    expect(html).toContain("Cancel account link");
    expect(html).toContain("/Backups/cadence.sqlite3");
  });

  it.each([
    ["import", ["hosted", "read", "local", "baseline"]],
    ["ignore", ["backup", "read", "local", "baseline"]],
    ["hydrate", ["read", "local", "baseline"]],
  ] as const)("orders the %s two-commit path before its baseline", async (choice, expected) => {
    const calls: string[] = [];
    const result = await commitFirstLink(choice, {
      importHosted: async () => { calls.push("hosted"); return { conflictCount: 0 }; },
      backupLocal: async () => { calls.push("backup"); return "/protected.sqlite3"; },
      readHosted: async () => { calls.push("read"); return { rows: 1 }; },
      applyLocal: async () => { calls.push("local"); },
      saveBaseline: async () => { calls.push("baseline"); },
    });
    expect(calls).toEqual(expected);
    expect(result.status).toBe("complete");
  });

  it("routes conflicts without writing either the local copy or baseline", async () => {
    const calls: string[] = [];
    const result = await commitFirstLink("import", steps({
      importHosted: async () => ({ conflictCount: 2 }),
      readHosted: async () => { calls.push("read"); return {}; }, applyLocal: async () => { calls.push("local"); },
      saveBaseline: async () => { calls.push("baseline"); },
    }));
    expect(result).toEqual({ status: "conflict", count: 2 });
    expect(calls).toEqual([]);
  });

  it.each(["hosted", "backup", "local"] as const)("does not advance the baseline after an injected %s failure", async (failure) => {
    const calls: string[] = [];
    const reject = (name: string) => { calls.push(name); throw new Error(`${name} failed`); };
    await expect(commitFirstLink(failure === "backup" ? "ignore" : "import", {
      importHosted: async () => failure === "hosted" ? reject("hosted") : { conflictCount: 0 },
      backupLocal: async () => failure === "backup" ? reject("backup") : "/protected.sqlite3",
      readHosted: async () => ({}), applyLocal: async () => { if (failure === "local") reject("local"); },
      saveBaseline: async () => { calls.push("baseline"); },
    })).rejects.toThrow(`${failure} failed`);
    expect(calls).not.toContain("baseline");
  });

  it("finishes a hosted-success retry from the reconciled snapshot and saves the baseline last", async () => {
    const calls: string[] = [];
    const result = await commitFirstLink("import", steps({
      importHosted: async () => { calls.push("hosted-idempotent"); return { conflictCount: 0 }; },
      readHosted: async () => { calls.push("read-hosted"); return { version: "after-import" }; },
      applyLocal: async () => { calls.push("reconcile-local"); return { baseline: { version: "after-reconcile" } }; },
      saveBaseline: async (baseline) => { calls.push(`baseline:${(baseline as { version: string }).version}`); },
    }));
    expect(result.status).toBe("complete");
    expect(calls).toEqual(["hosted-idempotent", "read-hosted", "reconcile-local", "baseline:after-reconcile"]);
  });

  it("routes divergent recovery into whole-plan conflict review without advancing the baseline", async () => {
    const calls: string[] = [];
    const review = conflict("concurrent_update");
    const result = await commitFirstLink("import", steps({
      applyLocal: async () => ({ inputs: emptyInputs, conflicts: [review], attempt: attempt("import") }),
      saveBaseline: async () => { calls.push("baseline"); },
    }));
    expect(result).toMatchObject({ status: "conflict", count: 1, inputs: emptyInputs, conflicts: [review] });
    expect(calls).toEqual([]);
  });

  it("plans divergent first-link rows as reviewable whole-plan conflicts", () => {
    const { inputs, plan: planned } = planFirstLinkReconciliation({ accountLinkId: "hosted", local: graph([behavior("Mac")]), hosted: graph([behavior("Account")]), choice: "import", localUnchanged: false, outboxHighWater: 4 });
    expect(inputs.baseline.entities).toEqual([]);
    expect(planned.conflicts).toMatchObject([{ kind: "behavior", id: "shared", reason: "append_id_collision" }]);
    expect(planned.localWrites).toEqual([]);
    expect(planned.hostedWrites).toEqual([]);
  });

  it("replaces untouched local seed IDs with hosted seed IDs through account sync", () => {
    const category = (id: string) => ({ kind: "category" as const, id, value: { id, user_id: "owner", name: "Medical", sort_order: 0 } });
    const local = graph([category("local-seed")]);
    const hosted = graph([category("hosted-seed")]);
    const planned = plan({ baseline: local, local, hosted, choice: "hydrate", localUnchanged: true, outboxHighWater: 1 });
    expect(planned.conflicts).toEqual([]);
    expect(planned.hostedWrites).toEqual([]);
    expect(planned.localWrites).toMatchObject([
      { kind: "category", id: "hosted-seed", operation: "upsert" },
      { kind: "category", id: "local-seed", operation: "delete" },
    ]);
  });

  it("hydrates untouched local data from same-status hosted history branches", () => {
    const event = (id: string) => ({ kind: "status_event" as const, id, value: { id, behavior_id: "behavior", occurrence_id: "occurrence", revises_event_id: null, status: "completed" } });
    const local = graph();
    const hosted = graph([
      { kind: "behavior", id: "behavior", value: { id: "behavior", title: "Behavior" } },
      { kind: "occurrence", id: "occurrence", value: { id: "occurrence", behavior_id: "behavior", status: "completed" } },
      event("first"), event("second"),
    ]);
    const planned = plan({ baseline: local, local, hosted, choice: "hydrate", localUnchanged: false, outboxHighWater: 1 });
    expect(planned.conflicts).toEqual([]);
    expect(planned.hostedWrites).toEqual([]);
    expect(planned.localWrites.filter(({ kind }) => kind === "status_event")).toMatchObject([{ id: "first", operation: "upsert" }, { id: "second", operation: "upsert" }]);
  });

  // Ticket 405: the title change needs its definition event, so the merge writes one
  // system event to both copies.
  const mintedTitle = { kind: "definition_event", operation: "upsert", value: { behavior_id: "shared", previous_title: "Before", next_title: "Edited on this Mac",
    changed_fields: ["title"], source: "system", reason: "account_sync_merge" } };
  it.each([
    ["uploads a post-attempt local edit when the hosted row still matches the baseline", "Before",
      [], [{ kind: "behavior", id: "shared", operation: "upsert", value: { title: "Edited on this Mac" } }, mintedTitle], [mintedTitle]],
    ["pauses for review when both copies changed after the first-link attempt", "Edited in the account",
      [{ kind: "behavior", id: "shared", reason: "concurrent_update" }], [], []],
  ] as const)("%s", (_name, hostedTitle, conflicts, hostedWrites, localWrites) => {
    const planned = plan({ baseline: graph([behavior("Before")]), local: graph([behavior("Edited on this Mac")]), hosted: graph([behavior(hostedTitle)]),
      choice: "import", localUnchanged: false, outboxHighWater: 2 });
    expect(planned.conflicts).toMatchObject(conflicts);
    expect(planned.conflicts).toHaveLength(conflicts.length);
    expect(planned.hostedWrites).toMatchObject(hostedWrites);
    expect(planned.hostedWrites).toHaveLength(hostedWrites.length);
    expect(planned.localWrites).toMatchObject(localWrites);
    expect(planned.localWrites).toHaveLength(localWrites.length);
  });

  it("applies a post-attempt local deletion through the returned plan", () => {
    const entity = { kind: "category" as const, id: "shared", value: { id: "shared", name: "Before" } };
    const baseline = graph([entity]);
    const planned = plan({ baseline, local: graph(), hosted: baseline, choice: "import", localUnchanged: false, outboxHighWater: 2 });
    expect(planned.conflicts).toEqual([]);
    expect(planned.hostedWrites).toMatchObject([{ kind: "category", id: "shared", operation: "delete" }]);
  });

  it("preserves an Ignore backup through conflict review and exits first-link state after review", async () => {
    const result = await commitFirstLink("ignore", steps({
      backupLocal: async () => "/protected.sqlite3",
      applyLocal: async () => ({ inputs: emptyInputs, conflicts: [conflict("concurrent_update")], attempt: attempt("ignore") }),
      saveBaseline: async () => { throw new Error("baseline must wait"); },
    }));
    expect(result).toMatchObject({ status: "conflict", backupPath: "/protected.sqlite3" });
    expect(completedFirstLinkState({ status: "complete", backupPath: result.backupPath ?? null })).toEqual({
      firstLink: { recognized: false, complete: true, backupPath: "/protected.sqlite3" }, syncReady: true,
    });
  });

  it("rejects changed local Ignore data instead of planning hosted writes", () => {
    expect(() => plan({ local: graph([behavior("Edited after choice")]), hosted: graph([behavior("Account")]), choice: "ignore", localUnchanged: false, outboxHighWater: 5 }))
      .toThrow("before replacing local data");
  });

  it("aborts Ignore after a post-choice local mutation before invoking the hosted provider", async () => {
    const original = snapshot();
    const changed = { ...snapshot(), revision: 1, profile: { ...snapshot().profile, timezone: "Europe/Rome" } };
    const hostedEntities = portabilityEntities(original);
    const hostedFingerprint = accountSyncFingerprint({ entities: hostedEntities });
    let hostedProviderInvoked = false;
    const client = new Proxy({}, { get: () => { hostedProviderInvoked = true; throw new Error("Hosted provider must not be invoked."); } });
    await expect(reconcileLocalFromHosted(client as never, original.profile.id, "hosted", {
      schemaVersion: 1, userId: "hosted", fingerprint: hostedFingerprint, entities: hostedEntities,
    }, changed, "ignore", "attempt", firstLinkLocalFingerprint(original), hostedFingerprint, "/protected.sqlite3",
    canonicalJson({ entities: hostedEntities }))).rejects.toThrow("before replacing local data");
    expect(hostedProviderInvoked).toBe(false);
  });

  it("plans unchanged Ignore as a local-only hosted replacement", () => {
    const planned = plan({ local: graph([behavior("Mac", "local")]), hosted: graph([behavior("Account", "hosted")]), choice: "ignore", localUnchanged: true, outboxHighWater: 5 });
    expect(planned.conflicts).toEqual([]);
    expect(planned.hostedWrites).toEqual([]);
    expect(planned.localWrites).toMatchObject([
      { kind: "behavior", id: "hosted", operation: "upsert" },
      { kind: "behavior", id: "local", operation: "delete" },
    ]);
  });

  it("rejects legacy reviewed Ignore before invoking the hosted provider", async () => {
    let hostedProviderInvoked = false;
    const client = new Proxy({}, { get: () => { hostedProviderInvoked = true; throw new Error("Hosted provider must not be invoked."); } });
    await expect(finishReviewedFirstAccountLink({ client: client as never, profileId: "local", reviewed: {
      inputs: { accountLinkId: "hosted", baseline: graph(), local: graph(), hosted: graph(), baselineFingerprint: "b", hostedFingerprint: "h", outboxHighWater: 1 },
      conflicts: [], attempt: attempt("ignore"),
      backupPath: "/protected.sqlite3",
    }, decisions: [] })).rejects.toThrow("Cancel the account link and start it again");
    expect(hostedProviderInvoked).toBe(false);
  });

  it("returns actionable typed review inputs for import-preview conflicts", async () => {
    const review = conflict("append_id_collision");
    const result = await commitFirstLink("import", steps({
      importHosted: async () => ({ conflictCount: 1, conflict: { inputs: emptyInputs, conflicts: [review], attempt: attempt("import") } }),
      readHosted: async () => { throw new Error("must not read"); }, applyLocal: async () => { throw new Error("must not apply"); }, saveBaseline: async () => { throw new Error("must not save"); },
    }));
    expect(result).toMatchObject({ status: "conflict", count: 1, inputs: emptyInputs, conflicts: [review], attempt: { attemptId: "attempt" } });
  });

  it("recovers a rejected reviewed plan by returning to the first-link choice", () => {
    const reviewed = { inputs: emptyInputs, conflicts: [], attempt: attempt("ignore"), backupPath: "/protected.sqlite3" };
    expect(recoverRejectedFirstLinkReview(reviewed, "The plan is stale.")).toEqual({ recognized: true, backupPath: "/protected.sqlite3",
      error: "The account data changed before those decisions were applied. Choose the data path again. The plan is stale." });
  });

  it("adapts the hosted envelope only for import-preview existing records", () => {
    const envelope = { schemaVersion: 1, userId: "hosted", fingerprint: "0".repeat(64), entities: [
      { kind: "mapping" as const, id: "mapping", value: { import_run_id: "run", record_type: "behavior", external_id: "external", local_id: "local", created_at: "2026-09-01T12:00:00Z" } },
    ] };
    expect(existingRecordsFromHostedEnvelope(envelope).mappings).toEqual([{ recordType: "behavior", externalId: "external", localId: "local" }]);
  });

  it("detects replacement-domain changes but ignores native reminder bookkeeping", () => {
    const original = snapshot();
    const originalFingerprint = firstLinkLocalFingerprint(original);
    expect(localChangedSinceFirstLinkAttempt({ ...original, revision: original.revision + 1,
      nativeReminders: [{ id: "native-only" }] } as typeof original, originalFingerprint)).toBe(false);
    expect(localChangedSinceFirstLinkAttempt({ ...original,
      profile: { ...original.profile, timezone: "Europe/Rome" } }, originalFingerprint)).toBe(true);
  });

  it.each(["read", "apply"] as const)("preserves the Ignore backup path after a %s failure", async (failure) => {
    let caught: unknown;
    try {
      await commitFirstLink("ignore", steps({ backupLocal: async () => "/protected.sqlite3",
        readHosted: async () => { if (failure === "read") throw new Error("read failed"); return {}; },
        applyLocal: async () => { if (failure === "apply") throw new Error("apply failed"); } }));
    } catch (error) { caught = error; }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe(`${failure} failed`);
    expect(firstLinkFailureBackupPath(caught)).toBe("/protected.sqlite3");
  });

  it("rejects an invalid hosted fingerprint before mutating local data", async () => {
    const calls: string[] = [];
    await expect(applyVerifiedFirstLinkPlan("expected", async () => { calls.push("hosted"); return { fingerprint: "invalid" }; }, async () => { calls.push("local"); }))
      .rejects.toThrow("fingerprint is invalid");
    expect(calls).toEqual(["hosted"]);
  });

});

describe("first link travel", () => {
  const at = "2026-09-22T00:00:00Z";
  const profile = { id: "local", timezone: "America/New_York", email: "", display_name: null, created_at: at, updated_at: at };
  const local: PortabilitySnapshot = {
    profile, revision: 0, categories: DEFAULT_CATEGORY_NAMES.map((name, sort_order) => ({ id: `local-${sort_order}`, user_id: "local", name, description: null, sort_order, created_at: at, updated_at: at })),
    travelSettings: { enabled: false, baseLocationText: "Private base", mode: "walking", navigationPreference: "apple_maps", routingConsentAt: at, onboardingCompletedAt: at, updatedAt: at },
    graphs: [], definitionEvents: [], configurationEvents: [], occurrences: [], statusEvents: [], timeSessions: [], importRuns: [], mappings: [], importedNotes: [], importedInterventions: [],
  };

  function fixture(base: string | null = null) {
    const hostedAt = "2026-09-21T00:00:00Z";
    let entities = portabilityEntities({ ...local, travelSettings: { ...local.travelSettings!, baseLocationText: base, mode: null, navigationPreference: null, routingConsentAt: null, onboardingCompletedAt: null, updatedAt: hostedAt },
      categories: local.categories.map((row, index) => ({ ...row, id: `hosted-${index}`, created_at: hostedAt, updated_at: hostedAt })) });
    const envelope = (): HostedEnvelope => ({ schemaVersion: 1, userId: "owner", entities, fingerprint: accountSyncFingerprint({ entities }) });
    const rpc = vi.fn((name: string, args?: { sync_payload: { plan: { writes: { kind: AccountSyncEntity["kind"]; id: string; operation: string; value: AccountSyncEntity["value"] }[] } } }) => {
      if (name === "read_account_sync_snapshot") return { abortSignal: () => Promise.resolve({ data: envelope(), error: null }) };
      if (name !== "apply_account_sync_plan" || !args) throw new Error("Unexpected hosted RPC.");
      for (const write of args.sync_payload.plan.writes) {
        entities = entities.filter((row) => row.kind !== write.kind || row.id !== write.id);
        if (write.operation === "upsert") entities.push({ kind: write.kind, id: write.id, value: write.value });
      }
      return Promise.resolve({ data: { status: "applied", fingerprint: envelope().fingerprint, snapshot: envelope() }, error: null });
    });
    return { client: { rpc } as never, envelope, rpc };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    let pending: unknown;
    mocks.begin.mockImplementation(async (_name, value) => pending ??= value);
    mocks.command.mockImplementation(async (name) => name === "readImportSnapshot" ? local : undefined);
    mocks.exported.mockRejectedValue(new Error("Private account import must not use the location-free export."));
  });

  it("imports travel-only settings atomically and retries a hosted-success/local-failure without export", async () => {
    const hosted = fixture();
    let failed = false;
    mocks.command.mockImplementation(async (name) => {
      if (name === "readImportSnapshot") return local;
      if (name === "applyFirstLinkAccountSync" && !failed) { failed = true; throw new Error("Local commit interrupted"); }
    });
    const input = { client: hosted.client, profile, hostedUserId: "owner", choice: "import" as const, attemptId: "attempt" };
    await expect(finishFirstAccountLink(input)).rejects.toThrow("Local commit interrupted");
    expect(hosted.envelope().entities.find(({ kind }) => kind === "profile")?.value).toMatchObject({ base_location_text: "Private base", travel_mode: "walking" });
    await expect(finishFirstAccountLink(input)).resolves.toMatchObject({ status: "complete" });
    expect(mocks.exported).not.toHaveBeenCalled();
    expect(hosted.envelope().entities.filter(({ kind }) => kind === "category")).toHaveLength(DEFAULT_CATEGORY_NAMES.length);
    expect(mocks.command.mock.calls.filter(([name]) => name === "applyFirstLinkAccountSync").at(-1)?.[1]).toMatchObject({ writes: expect.arrayContaining([
      expect.objectContaining({ kind: "category", operation: "delete", id: "local-0" }),
      expect.objectContaining({ kind: "category", operation: "upsert", id: "hosted-0" }),
    ]) });
  });

  it("uses the existing conflict review for different saved bases", async () => {
    const hosted = fixture("Account base");
    const review = await finishFirstAccountLink({ client: hosted.client, profile, hostedUserId: "owner", choice: "import" });
    expect(review.status).toBe("conflict");
    if (review.status !== "conflict" || !review.inputs || !review.attempt || !review.conflicts) throw new Error("Expected complete review inputs");
    expect(hosted.rpc.mock.calls.some(([name]) => name === "apply_account_sync_plan")).toBe(false);
    await expect(finishReviewedFirstAccountLink({ client: hosted.client, profileId: profile.id,
      reviewed: { inputs: review.inputs, attempt: review.attempt, conflicts: review.conflicts }, decisions: [{ kind: "profile", id: "profile", choice: "local" }] })).resolves.toMatchObject({ status: "complete" });
    expect(hosted.envelope().entities.find(({ kind }) => kind === "profile")?.value).toMatchObject({ base_location_text: "Private base" });
  });
});
