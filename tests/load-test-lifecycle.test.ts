import { Temporal } from "@js-temporal/polyfill";
import { beforeAll, describe, expect, it } from "vitest";
import type { FixtureIntegrityEvaluation, FixturePlan, LoadAccount } from "../scripts/load-test-fixtures.mjs";

type Row = Record<string, unknown>;
const RUN_ID = "20260729t120000z-abcdef123456";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const CATEGORY_ID = "22222222-2222-4222-8222-222222222222";
const ANCHOR_DATE = "2026-07-29";
const BASE_URL = "http://127.0.0.1:3100";
const TZ = "America/New_York";
const OWNER_MARKER = /^cadence-owner-[a-f0-9]{20}$/;
const MUTATION_COHORTS = ["typical_daily", "review_heavy", "export_heavy", "heavy_schedule"] as const;
let lifecycle: typeof import("../scripts/load-test-fixtures.mjs");

beforeAll(async () => {
  lifecycle = await import("../scripts/load-test-fixtures.mjs");
});

function buildAccount(cohort: string): LoadAccount {
  const account = lifecycle.buildAccountPlan({ runId: RUN_ID, accountCount: 1, cohort })[0];
  account.user_id = USER_ID;
  return account;
}

function freshPlan(cohort: string, fixtureMode?: "mutation") {
  const account = buildAccount(cohort);
  const plan = lifecycle.buildFixturePlan({
    runId: RUN_ID, account, categoryId: CATEGORY_ID, anchorLocalDate: ANCHOR_DATE, fixtureMode,
  });
  return { account, plan };
}

type CachedPlan = { account: LoadAccount; plan: FixturePlan };
const planCache = new Map<string, CachedPlan>();
function cachedPlan(cohort: string, fixtureMode?: "mutation"): CachedPlan {
  const key = `${cohort}:${fixtureMode ?? "read"}`;
  if (!planCache.has(key)) planCache.set(key, freshPlan(cohort, fixtureMode));
  return structuredClone(planCache.get(key)!);
}
const buildPlan = (cohort: string) => cachedPlan(cohort).plan;
const buildMutationPlan = (cohort: string) => cachedPlan(cohort, "mutation").plan;

function defaultCategories(userId: string) {
  const names = ["Medical", "Grooming", "Fitness", "Food / Drink", "Home", "Measurements", "Admin", "Other"];
  return names.map((name, index) => ({
    id: name === "Other"
      ? CATEGORY_ID
      : `33333333-3333-4${String(index).padStart(3, "0")}-8333-${String(index).padStart(12, "0")}`,
    user_id: userId,
    name,
    sort_order: index,
  }));
}

function completeSnapshot(account: LoadAccount, plan: FixturePlan): Record<string, Row[]> {
  return structuredClone({
    profiles: [{ id: account.user_id, timezone: TZ }],
    categories: defaultCategories(String(account.user_id)),
    behaviors: plan.behaviors,
    behavior_definition_events: plan.definitionEvents,
    behavior_schedules: plan.schedules,
    behavior_schedule_slots: plan.slots,
    occurrences: plan.occurrences,
    reminder_deliveries: plan.reminders,
    push_subscriptions: [],
    occurrence_status_events: plan.statusEvents,
    occurrence_sync_state: [plan.syncState],
    behaviorlog_import_runs: [],
    behaviorlog_import_record_mappings: [],
    imported_notes: [],
    imported_interventions: [],
  });
}

function mutationFixture(cohort: string, extra: Row = {}) {
  const { account, plan } = cachedPlan(cohort, "mutation");
  account.expected = plan.expected;
  account.selectors = plan.selectors;
  const snapshot = completeSnapshot(account, plan);
  const metadata = {
    run_id: RUN_ID, anchor_local_date: ANCHOR_DATE, timezone: TZ,
    workload_classification: "mutation", ...extra, accounts: [account],
  };
  return { account, plan, snapshot, metadata };
}

const baselineEvaluations = new Map<string, FixtureIntegrityEvaluation>();
function baselineEvaluation(cohort: string) {
  if (!baselineEvaluations.has(cohort)) {
    const { snapshot, metadata } = mutationFixture(cohort);
    baselineEvaluations.set(cohort, lifecycle.evaluateFixtureIntegrity(snapshot, metadata));
  }
  return baselineEvaluations.get(cohort)!;
}

describe("Ticket 064 load fixture safety", () => {
  it("reconciles large append-only fixture sets without a long ID query", async () => {
    const calls: Array<{ table: string; rows: Row[]; options: Row }> = [];
    const client = {
      from: (table: string) => ({
        upsert: async (rows: Row[], options: Row) => {
          calls.push({ table, rows, options });
          return { error: null };
        },
      }),
    };
    const rows = Array.from({ length: 501 }, (_, index) => ({ id: `event-${index}` }));
    await lifecycle.insertAppendOnlyRowsIdempotently(client, "occurrence_status_events", rows);
    expect(calls.map((call) => call.rows.length)).toEqual([250, 250, 1]);
    expect(calls.every((call) =>
      call.table === "occurrence_status_events" &&
      call.options.onConflict === "id" &&
      call.options.ignoreDuplicates === true)).toBe(true);
  });

  it("accepts one exact lowercase run-id shape", () => {
    expect(lifecycle.validateLoadRunId(RUN_ID)).toBe(RUN_ID);
    expect(lifecycle.RUN_ID_PATTERN.test(RUN_ID)).toBe(true);
  });

  it("exposes supervised ordinary-session renewal outside Locust", () => {
    expect(typeof lifecycle.refreshLoadRunSessions).toBe("function");
    expect(typeof lifecycle.markLoadRunOccurrenceSyncStale).toBe("function");
  });

  it("uses password sign-in only for a non-retryable stale session refresh", () => {
    const stale = new lifecycle.LoadFixtureError("Unable to refresh an ordinary fixture session.");
    const rateLimited = new lifecycle.LoadFixtureError("Local Auth rate limit delayed fixture session refresh.");
    rateLimited.retryable = true;
    expect(lifecycle.shouldFallbackToPasswordSignIn(stale)).toBe(true);
    expect(lifecycle.shouldFallbackToPasswordSignIn(rateLimited)).toBe(false);
    expect(lifecycle.shouldFallbackToPasswordSignIn(new Error("network"))).toBe(false);
  });

  it("keeps generated Auth passwords within the local provider limit", () => {
    const { password } = lifecycle.buildAccountPlan({ runId: RUN_ID, accountCount: 1 })[0];
    expect(password.length).toBeGreaterThanOrEqual(12);
    expect(password.length).toBeLessThanOrEqual(72);
    for (const pattern of [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/]) expect(password).toMatch(pattern);
  });

  it.each([
    undefined, "", "*", "20260729", "cadence-load",
    "20260729T120000Z-abcdef123456", "20260729t120000z-ABCDEF123456", "20261340t256199z-abcdef123456",
    "20260729t120000z-abcdef12345", "20260729t120000z-abcdef123456*",
  ])("rejects empty, broad, wildcard, or malformed run id %s", (value) => {
    expect(() => lifecycle.validateLoadRunId(value)).toThrow("CADENCE_LOAD_RUN_ID");
  });

  it("accepts explicit loopback config and rejects a hosted Supabase URL", () => {
    const keys = { NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "publishable", SUPABASE_SERVICE_ROLE_KEY: "service" };
    expect(lifecycle.readLocalSupabaseConfig({
      CADENCE_LOAD_TARGET: "local", CADENCE_LOAD_BASE_URL: BASE_URL,
      NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:55321", ...keys,
    }, "missing-env-file")).toEqual({
      target: "local", url: "http://127.0.0.1:55321", baseUrl: BASE_URL,
      publishableKey: "publishable", serviceRoleKey: "service",
    });
    expect(() => lifecycle.readLocalSupabaseConfig({
      CADENCE_LOAD_TARGET: "local", CADENCE_LOAD_BASE_URL: "http://localhost:3000",
      NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co", ...keys,
    }, "missing-env-file")).toThrow("loopback HTTP");
  });

  it("requires exact email and server-only metadata markers together", () => {
    const email = lifecycle.buildLoadEmail(RUN_ID, "typical_daily", 7);
    const app_metadata = {
      cadence_load_fixture_version: "1", cadence_load_run_id: RUN_ID,
      cadence_load_cohort: "typical_daily", cadence_load_ordinal: 7,
    };
    const classify = (user: Row) => lifecycle.classifyRunUser(user, RUN_ID);
    expect(classify({ email, app_metadata })).toBe("exact");
    expect(classify({ email, app_metadata: {} })).toBe("suspicious");
    expect(classify({ email, app_metadata: { ...app_metadata, cadence_load_cohort: "review_heavy" } }))
      .toBe("suspicious");
    expect(classify({ email: "ordinary@example.invalid", app_metadata })).toBe("suspicious");
    expect(classify({ email: "ordinary@example.com", app_metadata: {} })).toBe("unrelated");
  });

  it("requires protected operators to own the entire isolated local account set", () => {
    const expectedUserIds = ["run-user-1", "run-user-2"];
    const isolated = {
      expectedUserIds, authUserIds: [...expectedUserIds], profileUserIds: [...expectedUserIds],
      occurrenceSyncUserIds: [...expectedUserIds], reminderDeliveryUserIds: ["run-user-1", "run-user-1", "run-user-2"],
    };
    const evaluate = (patch: Row) => lifecycle.evaluateLoadRunOperatorIsolation({ ...isolated, ...patch });
    expect(evaluate({})).toMatchObject({
      passed: true,
      summary: {
        expected_accounts: 2, auth_accounts: 2, profile_accounts: 2,
        occurrence_sync_owners: 2, reminder_delivery_owners: 2,
      },
    });
    expect(evaluate({ authUserIds: [...expectedUserIds, "ordinary-user"] })).toMatchObject({
      passed: false, failures: expect.arrayContaining([expect.stringContaining("Auth")]),
    });
    expect(evaluate({ reminderDeliveryUserIds: ["ordinary-user"] })).toMatchObject({
      passed: false, failures: expect.arrayContaining([expect.stringContaining("reminder-delivery")]),
    });
  });

  it("keeps private artifacts outside the repository and exact-run scoped", () => {
    const paths = lifecycle.resolvePrivateRunPaths(RUN_ID, "/private/tmp/cadence-load-lifecycle-test");
    expect(paths.directory).toBe(`/private/tmp/cadence-load-lifecycle-test/${RUN_ID}`);
    expect(paths.metadataPath).toMatch(/metadata\.json$/);
    expect(paths.sessionPath).toMatch(/sessions\.json$/);
    expect(() => lifecycle.resolvePrivateRunPaths(RUN_ID, process.cwd())).toThrow("outside tracked source");
  });

  it("requires exact destructive confirmation but permits a no-write dry run", () => {
    expect(() => lifecycle.validateCleanupConfirmation({ runId: RUN_ID, confirmRunId: "*" }))
      .toThrow("exact run id");
    expect(lifecycle.validateCleanupConfirmation({ runId: RUN_ID, dryRun: true }))
      .toEqual({ runId: RUN_ID, dryRun: true });
  });
});

const countBy = (values: string[], keys: readonly string[]) =>
  Object.fromEntries(keys.map((key) => [key, values.filter((value) => value === key).length]));

describe("Ticket 064 cohort and identity planning", () => {
  it("interleaves the default 100 identities and reserves five heavy identities last", () => {
    const allocation = lifecycle.buildAccountAllocation({ accountCount: 105, heavyCount: 5 });
    expect(allocation).toHaveLength(105);
    expect(allocation.slice(0, 100)).not.toContain("heavy_schedule");
    expect(new Set(allocation.slice(0, 10)).size).toBeGreaterThan(2);
    expect(allocation.slice(100)).toEqual(Array(5).fill("heavy_schedule"));
    expect(countBy(allocation, lifecycle.LOAD_COHORTS)).toEqual({
      empty: 10, typical_daily: 60, review_heavy: 20, export_heavy: 10, heavy_schedule: 5,
    });
  });

  it("never adds heavy schedule accounts without an explicit request", () => {
    expect(lifecycle.buildAccountAllocation({ accountCount: 100 })).not.toContain("heavy_schedule");
    expect(lifecycle.buildAccountAllocation({ accountCount: 5, cohort: "heavy_schedule" }))
      .toEqual(Array(5).fill("heavy_schedule"));
  });

  it("builds exact distinct identities and private ownership markers", () => {
    const accounts: Row[] = lifecycle.buildAccountPlan({ runId: RUN_ID, accountCount: 10 });
    expect(new Set(accounts.map((account) => account.email)).size).toBe(10);
    expect(new Set(accounts.map((account) => account.password)).size).toBe(10);
    for (const account of accounts) {
      expect(account.email).toMatch(
        /^cadence-load-20260729t120000z-abcdef123456-[a-z_]+-[0-9]{4}@example[.]invalid$/,
      );
      expect(account.owner_marker).toMatch(OWNER_MARKER);
      expect(account.forbidden_marker).toMatch(OWNER_MARKER);
      expect(account.owner_marker).not.toBe(account.forbidden_marker);
    }
  });

  it("keeps passwords and user ids out of the owner-only Locust session schema", () => {
    const account = buildAccount("typical_daily");
    account.cookies = { "sb-local-auth-token": "private-cookie-a" };
    account.selectors = {
      behavior_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", local_date: ANCHOR_DATE,
      owner_marker: account.owner_marker, forbidden_marker: account.forbidden_marker,
    };
    account.seeded = true;
    const artifact = lifecycle.buildSessionArtifact(
      { run_id: RUN_ID, anchor_local_date: ANCHOR_DATE, accounts: [account] }, BASE_URL,
    );
    const serialized = JSON.stringify(artifact);
    expect(artifact).toMatchObject({
      schema_version: "1.0.0", target_classification: "local", run_id: RUN_ID, base_url: BASE_URL,
    });
    for (const secret of [account.password, USER_ID, account.email]) expect(serialized).not.toContain(secret);
  });

  it("uses conservative local Auth pacing above the local 30-sign-in window", () => {
    expect(lifecycle.resolveAuthPacing({ accountCount: 10 })).toMatchObject({ concurrency: 4, minimumIntervalMs: 0 });
    expect(lifecycle.resolveAuthPacing({ accountCount: 105 }))
      .toMatchObject({ concurrency: 1, minimumIntervalMs: 10_500, maxAttempts: 8 });
  });
});

describe("Ticket 064 deterministic cohort fixtures", () => {
  it("builds an empty account with only a fresh sync horizon", () => {
    const plan = buildPlan("empty");
    expect(plan.expected.counts).toMatchObject({ behaviors: 0, occurrences: 0, statusEvents: 0, reminders: 0 });
    expect(plan.syncState).toMatchObject({
      stale: false, stale_reason: null, last_synced_local_date: ANCHOR_DATE, synced_through_local_date: "2026-08-28",
    });
    expect(plan.selectors.behavior_id).toBeUndefined();
    expect(plan.selectors.owner_marker).toMatch(OWNER_MARKER);
  });

  it("covers the complete typical recurrence, schedule, status, and note shape", () => {
    const plan = buildPlan("typical_daily");
    const rules = plan.behaviors.map((row) => row.recurrence_rule as Row);
    const statuses = new Set(["unresolved", "completed", "not_completed"]);
    expect(plan.expected.counts).toMatchObject({ activeBehaviors: 10, archivedBehaviors: 2, reminders: 0 });
    expect(new Set(rules.map((rule) => rule.frequency))).toEqual(
      new Set(["daily", "interval_days", "weekly", "monthly"]),
    );
    expect(rules.some((rule) => rule.frequency === "weekly" && rule.interval === 2)).toBe(true);
    expect(new Set(plan.slots.map((row: Row) => row.kind))).toEqual(new Set(["exact", "range"]));
    expect(plan.slots.filter((row: Row) => row.kind === "range")
      .map((row: Row) => [row.preset, row.start_time, row.end_time]))
      .toEqual([["morning", "06:00", "12:00"], ["evening", "18:00", "00:00"]]);
    expect(new Set(plan.occurrences.map((row: Row) => row.status))).toEqual(statuses);
    expect(new Set(plan.occurrences.filter((row: Row) => row.local_date === ANCHOR_DATE)
      .map((row: Row) => row.status))).toEqual(statuses);
    expect(plan.occurrences.some((row: Row) => row.status === "unresolved" && String(row.local_date) < ANCHOR_DATE))
      .toBe(true);
    expect(plan.occurrences.some((row: Row) => row.note !== null)).toBe(true);
    expect(plan.behaviors.every((row: Row) => row.email_reminder_enabled === false)).toBe(true);
  });

  it("builds 90-day review history with valid correction and definition chains", () => {
    const plan = buildPlan("review_heavy");
    const dates = plan.occurrences.map((row: Row) => String(row.local_date)).sort();
    const corrections = plan.statusEvents.filter((row: Row) => row.status_semantics === "explicit_user_correction");
    expect(dates[0] <= "2026-05-01").toBe(true);
    expect(corrections.length).toBeGreaterThan(0);
    for (const correction of corrections) {
      const revised = plan.statusEvents.find((event: Row) => event.id === correction.revises_event_id);
      expect(revised).toBeDefined();
      expect(correction.previous_status).toBe(revised?.status);
      expect(correction.occurrence_id).toBe(revised?.occurrence_id);
    }
    expect(plan.definitionEvents.filter((event: Row) => event.previous_title !== null).length)
      .toBeGreaterThanOrEqual(3);
  });

  it("builds bounded one-year export history with terminal reminder history", () => {
    const plan = buildPlan("export_heavy");
    const dates = plan.occurrences.map((row: Row) => String(row.local_date)).sort();
    expect(dates[0] <= "2025-07-31").toBe(true);
    expect(plan.occurrences.length).toBeLessThan(1000);
    expect(plan.statusEvents.length).toBeLessThan(1000);
    expect(plan.reminders.length).toBeGreaterThan(0);
    expect(plan.reminders.every((row: Row) => row.status !== "pending" && row.processing_started_at === null))
      .toBe(true);
    expect(plan.occurrences.some((row: Row) => row.note !== null)).toBe(true);
  });

  it("builds an opt-in 40-behavior multi-slot heavy schedule under query caps", () => {
    const plan = buildPlan("heavy_schedule");
    expect(plan.expected.counts).toMatchObject({ activeBehaviors: 36, archivedBehaviors: 4 });
    expect(plan.slots.length).toBeGreaterThan(plan.behaviors.length);
    expect(plan.occurrences.length).toBeLessThan(1000);
    expect(plan.reminders).toHaveLength(0);
  });

  it("is deterministic and idempotent for one run plan", () => {
    const first = buildPlan("typical_daily");
    expect(freshPlan("typical_daily").plan).toEqual(first);
    expect(new Set(first.behaviors.map((row: Row) => row.id)).size).toBe(first.behaviors.length);
    expect(new Set(first.occurrences.map((row: Row) => row.id)).size).toBe(first.occurrences.length);
  });
});

describe("Ticket 064 integrity evaluation and aggregate output", () => {
  it("accepts a complete deterministic snapshot and catches duplicate corruption", () => {
    const { account, plan } = cachedPlan("typical_daily");
    account.expected = plan.expected;
    const snapshot = completeSnapshot(account, plan);
    snapshot.occurrences = snapshot.occurrences.map((row) => ({
      ...row,
      scheduled_for: String(row.scheduled_for).replace("Z", "+00:00"),
      schedule_start_time: `${row.schedule_start_time}:00`,
      schedule_end_time: row.schedule_end_time ? `${row.schedule_end_time}:00` : null,
    }));
    const metadata = { run_id: RUN_ID, anchor_local_date: ANCHOR_DATE, timezone: TZ, accounts: [account] };
    expect(lifecycle.evaluateFixtureIntegrity(snapshot, metadata)).toMatchObject({ totalViolations: 0, violations: {} });
    snapshot.occurrences.push({ ...snapshot.occurrences[0] });
    const corrupted = lifecycle.evaluateFixtureIntegrity(snapshot, metadata);
    expect(corrupted.totalViolations).toBeGreaterThan(0);
    expect(corrupted.violations.duplicate_occurrence).toBeGreaterThan(0);
  });

  it("parses exact cleanup confirmation arguments and summarizes without identities", () => {
    const parsed = lifecycle.parseLoadFixtureArgs([
      "--run-id", RUN_ID, "--accounts", "105", "--heavy-count", "5", "--confirm-run-id", RUN_ID, "--dry-run",
    ], {});
    expect(parsed).toMatchObject({ runId: RUN_ID, accountCount: 105, heavyCount: 5, confirmRunId: RUN_ID, dryRun: true });
    const summary = lifecycle.summarizeLifecycleResult("Cleanup", {
      runId: RUN_ID, matchedUsers: 105, deletedUsers: 0, dryRun: true,
    });
    expect(summary).toContain("Matched 105 exact users");
    expect(summary).not.toContain("@");
    expect(summary).not.toContain(USER_ID);
  });
});

describe("Ticket 065 mutation fixture and integrity contracts", () => {
  it.each(["typical_daily", "review_heavy", "export_heavy"])(
    "reserves a stable active contention occurrence for the %s cohort",
    (cohort) => {
      const { selectors, behaviors, occurrences } = buildMutationPlan(cohort);
      const behavior = behaviors.find((row: Row) => row.id === selectors.fresh_horizon_behavior_id);
      const occurrence = occurrences.find((row: Row) => row.id === selectors.contention_occurrence_id);
      expect(behavior).toMatchObject({ active: true });
      expect(behavior?.id).not.toBe(selectors.maintainer_behavior_id);
      expect(behavior?.id).not.toBe(selectors.schedule_only_behavior_id);
      expect(occurrence).toMatchObject({ behavior_id: behavior?.id, status: "unresolved" });
      expect(String(occurrence?.local_date) < ANCHOR_DATE).toBe(true);
    },
  );

  it("adds bounded run-owned mutation selectors and reminder state machines without changing read fixtures", () => {
    const readPlan = buildPlan("typical_daily");
    const mutationPlan = buildMutationPlan("typical_daily");
    const selectors = mutationPlan.selectors;
    const byId = (rows: Row[], id: string) => rows.find((row) => row.id === id);
    const behavior = (key: string) => byId(mutationPlan.behaviors, selectors[key]);
    const occurrence = (key: string) => byId(mutationPlan.occurrences, selectors[key]);
    const reminder = (key: string) => byId(mutationPlan.reminders, selectors[key]);
    const freshHorizon = behavior("fresh_horizon_behavior_id");
    const cancellationReminder = reminder("cancellation_reminder_delivery_id");
    const duePastClearOccurrence = occurrence("due_past_clear_occurrence_id");
    const contentionOccurrence = occurrence("contention_occurrence_id");

    expect(readPlan.expected.counts.reminders).toBe(0);
    expect(readPlan.selectors.mutation_occurrence_id).toBeUndefined();
    expect(selectors).toMatchObject({
      mutation_occurrence_status: "unresolved", review_occurrence_status: "unresolved",
      contention_occurrence_status: "unresolved", profile_timezone: TZ,
      horizon_start_local_date: ANCHOR_DATE, horizon_end_local_date: "2026-08-28",
    });
    for (const key of [
      "mutation_occurrence_id", "review_behavior_id", "review_local_date", "review_occurrence_id",
      "review_occurrence_status", "maintainer_behavior_id", "maintainer_schedule_id", "maintainer_slot_id",
      "archived_behavior_id", "schedule_only_behavior_id", "stale_horizon_behavior_id", "fresh_horizon_behavior_id",
      "past_preservation_occurrence_id", "resolved_preservation_occurrence_id", "due_reminder_occurrence_id",
      "due_reminder_delivery_id", "due_past_clear_occurrence_id", "due_past_clear_delivery_id",
      "due_past_clear_behavior_id", "due_past_clear_local_date", "cancellation_reminder_occurrence_id",
      "cancellation_reminder_delivery_id", "future_reminder_occurrence_id", "future_reminder_delivery_id",
      "contention_behavior_id", "contention_local_date", "contention_occurrence_id",
      "contention_occurrence_status", "category_id",
    ]) {
      expect(selectors[key]).toBeTruthy();
    }
    expect(behavior("maintainer_behavior_id")).toMatchObject({ active: true });
    expect(behavior("archived_behavior_id")).toMatchObject({ active: false });
    expect(behavior("schedule_only_behavior_id")).toMatchObject({ active: true });
    expect(freshHorizon).toMatchObject({ active: true });
    expect(freshHorizon?.id).not.toBe(selectors.maintainer_behavior_id);
    expect(freshHorizon?.id).not.toBe(selectors.schedule_only_behavior_id);
    expect(occurrence("future_reminder_occurrence_id")).toMatchObject({ status: "completed" });
    expect(reminder("future_reminder_delivery_id")).toMatchObject({ status: "cancelled", processing_started_at: null });
    expect(occurrence("mutation_occurrence_id")).toMatchObject({ status: "unresolved", local_date: "2026-07-31" });
    expect(cancellationReminder).toMatchObject({
      occurrence_id: selectors.mutation_occurrence_id, status: "pending", processing_started_at: null,
    });
    expect(String(cancellationReminder?.scheduled_send_at) > "2026-07-29T23:59:59Z").toBe(true);
    expect(String(occurrence("due_reminder_occurrence_id")?.local_date) <= ANCHOR_DATE).toBe(true);
    expect(duePastClearOccurrence).toMatchObject({ status: "unresolved" });
    expect(String(duePastClearOccurrence?.local_date) < ANCHOR_DATE).toBe(true);
    expect(Temporal.PlainDate.compare(
      Temporal.PlainDate.from(String(duePastClearOccurrence?.local_date)),
      Temporal.PlainDate.from(ANCHOR_DATE).subtract({ days: 89 }),
    )).toBeGreaterThanOrEqual(0);
    expect(reminder("due_past_clear_delivery_id")).toMatchObject({
      occurrence_id: selectors.due_past_clear_occurrence_id, status: "pending", processing_started_at: null,
    });
    expect(selectors.due_past_clear_behavior_id).toBe(duePastClearOccurrence?.behavior_id);
    expect(selectors.due_past_clear_local_date).toBe(duePastClearOccurrence?.local_date);
    expect(contentionOccurrence).toMatchObject({
      behavior_id: selectors.contention_behavior_id, local_date: selectors.contention_local_date, status: "unresolved",
    });
    expect(selectors.contention_behavior_id).toBe(selectors.fresh_horizon_behavior_id);
    expect(String(contentionOccurrence?.local_date) < ANCHOR_DATE).toBe(true);
    expect(selectors.due_past_clear_occurrence_id).not.toBe(selectors.due_reminder_occurrence_id);
    expect(mutationPlan.reminders.some((row: Row) => row.status === "pending")).toBe(true);
    expect(selectors.due_reminder_occurrence_id).not.toBe(selectors.mutation_occurrence_id);
    expect(selectors.cancellation_reminder_occurrence_id).toBe(selectors.mutation_occurrence_id);
    expect(Object.values(mutationPlan.expected.baselineDigests ?? {})
      .every((value) => /^[a-f0-9]{64}$/.test(String(value)))).toBe(true);
    expect(mutationPlan.expected.mutationLimits).toMatchObject({ behaviorGrowth: 1 });
  });

  it("allocates all 100 default mutation identities to action-capable cohorts", () => {
    const allocation = lifecycle.buildAccountAllocation({ accountCount: 100, fixtureMode: "mutation" });
    expect(allocation).toHaveLength(100);
    expect(allocation).not.toContain("empty");
    expect(countBy(allocation, ["typical_daily", "review_heavy", "export_heavy"]))
      .toEqual({ typical_daily: 70, review_heavy: 20, export_heavy: 10 });
  });

  it("requires an explicit exact mutation lifecycle flag", () => {
    expect(lifecycle.parseLoadFixtureArgs(["--mutation"], {})).toMatchObject({ fixtureMode: "mutation" });
    expect(lifecycle.parseLoadFixtureArgs([], { CADENCE_LOAD_MUTATION_FIXTURES: "1" }))
      .toMatchObject({ fixtureMode: "mutation" });
    expect(() => lifecycle.parseLoadFixtureArgs([], { CADENCE_LOAD_MUTATION_FIXTURES: "true" }))
      .toThrow("exactly 0 or 1");
    expect(() => lifecycle.buildAccountAllocation({ accountCount: 1, cohort: "empty", fixtureMode: "mutation" }))
      .toThrow("read-only empty cohort");
  });

  it.each(MUTATION_COHORTS)("makes every non-empty %s cohort mutation-capable", (cohort) => {
    const plan = buildMutationPlan(cohort);
    expect(plan.selectors).toMatchObject({ mutation_occurrence_status: "unresolved", profile_timezone: TZ });
    for (const key of [
      "maintainer_behavior_id", "schedule_only_behavior_id", "archived_behavior_id", "contention_occurrence_id",
    ]) {
      expect(plan.selectors[key]).toBeTruthy();
    }
    expect(plan.reminders.some((row: Row) => row.status === "pending")).toBe(true);
    expect(plan.reminders.some((row: Row) => row.status === "cancelled")).toBe(true);
  });

  it("emits a separate same-account contention pool with two distinct ordinary sessions", () => {
    const { account, plan } = cachedPlan("typical_daily", "mutation");
    account.cookies = { "sb-local-auth-token": "ordinary-primary" };
    account.contention_cookies = { "sb-local-auth-token": "ordinary-secondary" };
    account.contention_pair_id = plan.selectors.contention_pair_id;
    account.selectors = plan.selectors;
    account.seeded = true;
    const build = () => lifecycle.buildSessionArtifact({
      run_id: RUN_ID, anchor_local_date: ANCHOR_DATE, workload_classification: "mutation", accounts: [account],
    }, BASE_URL);
    const artifact = build();
    expect(artifact.workload_classification).toBe("mutation");
    expect(artifact.identities).toHaveLength(1);
    expect(artifact.contention_sessions).toEqual([expect.objectContaining({
      pair_id: plan.selectors.contention_pair_id,
      primary_cookies: account.cookies,
      secondary_cookies: account.contention_cookies,
      selectors: expect.objectContaining({
        occurrence_id: plan.selectors.contention_occurrence_id,
        expected_status: plan.selectors.contention_occurrence_status,
      }),
    })]);
    const serialized = JSON.stringify(artifact);
    for (const secret of [account.email, account.password, USER_ID]) expect(serialized).not.toContain(secret);
    account.contention_cookies = { ...(account.cookies as Row) };
    expect(build).toThrow("distinct ordinary cookie jars");
  });

  it("accepts the mutation baseline and reports stable zero-valued aggregate gates", () => {
    const { plan } = mutationFixture("typical_daily");
    const evaluation = baselineEvaluation("typical_daily");
    const eventBacked = new Set(plan.statusEvents.map((event: Row) => event.occurrence_id)).size;
    const statuses = { processing: 0, sent: 0, failed: 0, cancelled: 0 };
    expect(evaluation.totalViolations).toBe(0);
    expect(evaluation.violations).toEqual({});
    expect(evaluation.checks).toEqual({
      crossOwnerRows: 0, duplicateOccurrences: 0, duplicateDeliveries: 0, invalidStatusChains: 0,
      invalidDefinitionChains: 0, scheduleOnlyDefinitionEvents: 0, invalidReminderStates: 0, orphanRows: 0,
      falseFreshHorizons: 0, preservationFailures: 0, stuckProcessingClaims: 0, forbiddenRows: 0, boundedGrowth: 0,
    });
    expect(evaluation.metrics).toMatchObject({
      reminderStatuses: { processing: 0 },
      operatorReminderStatuses: { pending: 1, ...statuses },
      cancellationReminderStatuses: { pending: 1, ...statuses },
      activePushSubscriptions: 0,
      databaseConnectionCount: null,
      statusTransitionEvidence: {
        baselineEventCount: plan.statusEvents.length, totalEventCount: plan.statusEvents.length,
        appendedEventCount: 0, eventBackedOccurrenceCount: eventBacked, snapshotCorrelatedOccurrenceCount: eventBacked,
      },
      mutationDeltas: {
        behaviors: 0, schedules: 0, slots: 0, occurrences: 0, statusEvents: 0, definitionEvents: 0, reminders: 0,
      },
    });
  });

  it("reports appended status events correlated to their latest occurrence snapshot", () => {
    const { plan, snapshot, metadata } = mutationFixture("typical_daily");
    const occurrence = snapshot.occurrences.find((row) => row.id === plan.selectors.mutation_occurrence_id);
    expect(occurrence).toBeDefined();
    if (!occurrence) return;
    const existingEvents = snapshot.occurrence_status_events.filter((event) => event.occurrence_id === occurrence.id);
    const revisedIds = new Set(existingEvents.map((event) => event.revises_event_id)
      .filter((value) => typeof value === "string"));
    const latest = existingEvents.find((event) => typeof event.id === "string" && !revisedIds.has(event.id));
    const nextStatus = occurrence.status === "completed" ? "not_completed" : "completed";
    const recordedAt = "2026-07-29T23:50:00Z";
    snapshot.occurrence_status_events.push({
      id: "99999999-9999-4999-8999-999999999991",
      user_id: occurrence.user_id,
      occurrence_id: occurrence.id,
      behavior_id: occurrence.behavior_id,
      previous_status: occurrence.status,
      status: nextStatus,
      status_semantics: latest ? "explicit_user_correction" : "explicit_user_mark",
      recorded_at: recordedAt,
      effective_at: recordedAt,
      local_date: occurrence.local_date,
      timezone: TZ,
      source_capture_method: "manual_tap",
      source_confidence: "high",
      revises_event_id: latest?.id ?? null,
      reason_code: null,
      created_at: recordedAt,
      updated_at: recordedAt,
    });
    Object.assign(occurrence, {
      status: nextStatus, status_marked_at: recordedAt,
      completed_at: nextStatus === "completed" ? recordedAt : null, updated_at: recordedAt,
    });
    for (const reminder of snapshot.reminder_deliveries.filter((row) => row.occurrence_id === occurrence.id)) {
      Object.assign(reminder, { status: "cancelled", processing_started_at: null, updated_at: recordedAt });
    }
    const evaluation = lifecycle.evaluateFixtureIntegrity(snapshot, metadata);
    const evidence = evaluation.metrics.statusTransitionEvidence;
    expect(evaluation.totalViolations).toBe(0);
    expect(evidence).toMatchObject({
      baselineEventCount: plan.statusEvents.length, totalEventCount: plan.statusEvents.length + 1, appendedEventCount: 1,
    });
    expect(evidence.snapshotCorrelatedOccurrenceCount).toBe(evidence.eventBackedOccurrenceCount);
  });

  it("proves a dedicated due/past Clear decision never reactivates its cancelled reminder", () => {
    const { plan, snapshot, metadata } = mutationFixture("typical_daily", { integrity_now: "2026-07-29T23:59:00Z" });
    const occurrence = snapshot.occurrences.find((row) => row.id === plan.selectors.due_past_clear_occurrence_id);
    const delivery = snapshot.reminder_deliveries.find((row) => row.id === plan.selectors.due_past_clear_delivery_id);
    const eventTemplate = snapshot.occurrence_status_events[0];
    expect(occurrence).toBeDefined();
    expect(delivery).toBeDefined();
    expect(eventTemplate).toBeDefined();
    if (!occurrence || !delivery || !eventTemplate) return;
    const at = (minute: number) => `2026-07-29T23:${minute}:00Z`;
    const stamp = (time: string) => ({ recorded_at: time, created_at: time, updated_at: time });
    const completedEvent = {
      ...eventTemplate, ...stamp(at(54)),
      id: "99999999-9999-4999-8999-999999999991",
      user_id: occurrence.user_id,
      occurrence_id: occurrence.id,
      behavior_id: occurrence.behavior_id,
      previous_status: "unresolved",
      status: "completed",
      status_semantics: "explicit_user_mark",
      effective_at: at(54),
      local_date: occurrence.local_date,
      revises_event_id: null,
    };
    const clearedEvent = {
      ...completedEvent, ...stamp(at(55)),
      id: "99999999-9999-4999-8999-999999999992",
      previous_status: "completed",
      status: "unresolved",
      status_semantics: "explicit_user_correction",
      effective_at: null,
      revises_event_id: completedEvent.id,
    };
    const repeatedCompletedEvent = {
      ...completedEvent, ...stamp(at(56)),
      id: "99999999-9999-4999-8999-999999999993",
      status_semantics: "explicit_user_correction",
      effective_at: at(56),
      revises_event_id: clearedEvent.id,
    };
    snapshot.occurrence_status_events.push(completedEvent, clearedEvent, repeatedCompletedEvent, {
      ...clearedEvent, ...stamp(at(57)),
      id: "99999999-9999-4999-8999-999999999994",
      revises_event_id: repeatedCompletedEvent.id,
    });
    Object.assign(occurrence, { status: "unresolved", status_marked_at: null, completed_at: null, updated_at: at(57) });
    delivery.status = "cancelled";
    const evaluation = lifecycle.evaluateFixtureIntegrity(snapshot, metadata);
    expect(evaluation.totalViolations).toBe(0);
    expect(evaluation.metrics.duePastReminderNonReactivation).toEqual({
      tracked_occurrences: 1, tracked_deliveries: 1, exercised_occurrences: 1, clear_events: 2,
      unresolved_occurrences: 1, cancelled_deliveries: 1, reactivated_deliveries: 0,
    });
    delivery.status = "pending";
    expect(lifecycle.evaluateFixtureIntegrity(snapshot, metadata).checks.invalidReminderStates).toBeGreaterThan(0);
  });

  it.each([
    [{}, true],
    [{ recorded_at: "2026-07-29T12:00:05.001Z" }, false],
    [{ recorded_at: "2026-07-29T11:59:55.001Z" }, true],
    [{ recorded_at: "2026-07-29T11:59:54.999Z" }, false],
    [{ updated_at: "2026-07-29T12:00:00.001Z" }, false],
  ])("allows bounded app/database clock skew for append-only definition events %o", (patch, valid) => {
    const createdAt = "2026-07-29T12:00:00.000Z";
    const event = { created_at: createdAt, updated_at: createdAt, recorded_at: "2026-07-29T12:00:04.999Z", ...patch };
    expect(lifecycle.definitionEventHasValidAppendOnlyTimestamps(event)).toBe(valid);
  });

  it("rejects a definition revision recorded before its predecessor", () => {
    const { snapshot, metadata } = mutationFixture("review_heavy");
    const groups = new Map<string, Row[]>();
    for (const event of snapshot.behavior_definition_events) {
      const behaviorId = String(event.behavior_id);
      groups.set(behaviorId, [...(groups.get(behaviorId) ?? []), event]);
    }
    const chain = [...groups.values()].find((events) => events.length >= 2);
    expect(chain).toBeDefined();
    if (!chain) return;
    const ordered = [...chain].sort((left, right) => String(left.recorded_at).localeCompare(String(right.recorded_at)));
    const earlier = "2025-01-01T00:00:00Z";
    Object.assign(ordered[1], { recorded_at: earlier, created_at: earlier, updated_at: earlier });
    expect(lifecycle.evaluateFixtureIntegrity(snapshot, metadata).violations.definition_revision_chain)
      .toBeGreaterThan(0);
  });

  it("preserves the dynamic pre-timezone set including rows resolved by earlier stages", () => {
    const plan = buildMutationPlan("typical_daily");
    const futureResolved = plan.occurrences.find(
      (row: Row) => String(row.local_date) > ANCHOR_DATE && row.status === "unresolved",
    );
    expect(futureResolved).toBeDefined();
    if (!futureResolved) return;
    futureResolved.status = "completed";
    const capturedOccurrences = plan.occurrences.filter(
      (row: Row) => String(row.local_date) < ANCHOR_DATE || row.status !== "unresolved",
    );
    expect(capturedOccurrences.some((row: Row) => row.id === futureResolved.id)).toBe(true);
    const currentOccurrences: Row[] = structuredClone(plan.occurrences);
    const evaluate = () =>
      lifecycle.evaluateTimezoneOccurrencePreservationSnapshot({ capturedOccurrences, currentOccurrences });
    expect(evaluate()).toMatchObject({
      passed: true,
      summary: {
        captured_occurrences: capturedOccurrences.length, verified_occurrences: capturedOccurrences.length, violations: 0,
      },
    });
    const changed = currentOccurrences.find((row) => row.id === futureResolved.id);
    expect(changed).toBeDefined();
    if (!changed) return;
    changed.scheduled_for = "2026-08-15T15:00:00Z";
    expect(evaluate()).toMatchObject({ passed: false, summary: { violations: 1 } });
  });

  it("allows due reminder replacement loss while preserving historical reminder rows", () => {
    const integrityNow = Temporal.Instant.from("2026-07-29T23:59:00Z");
    const { plan, snapshot, metadata } = mutationFixture("typical_daily", { integrity_now: integrityNow.toString() });
    const futureUnresolvedOccurrenceIds = new Set(snapshot.occurrences
      .filter((row) => String(row.local_date) >= ANCHOR_DATE && row.status === "unresolved")
      .map((row) => row.id));
    const dueReplaceableReminder = snapshot.reminder_deliveries.find((row) =>
      futureUnresolvedOccurrenceIds.has(row.occurrence_id) &&
      Temporal.Instant.compare(Temporal.Instant.from(String(row.scheduled_send_at)), integrityNow) <= 0);
    expect(dueReplaceableReminder).toBeDefined();
    if (!dueReplaceableReminder) return;
    snapshot.reminder_deliveries = snapshot.reminder_deliveries.filter((row) => row.id !== dueReplaceableReminder.id);
    expect(lifecycle.evaluateFixtureIntegrity(snapshot, metadata)).toMatchObject({
      totalViolations: 0, violations: {}, checks: { preservationFailures: 0, boundedGrowth: 0 },
    });
    snapshot.reminder_deliveries = snapshot.reminder_deliveries.filter(
      (row) => row.id !== plan.selectors.due_past_clear_delivery_id,
    );
    const corrupted = lifecycle.evaluateFixtureIntegrity(snapshot, metadata);
    expect(corrupted.violations.preserved_reminder_missing).toBeGreaterThan(0);
    expect(corrupted.checks.preservationFailures).toBeGreaterThan(0);
  });

  it.each(MUTATION_COHORTS)("accepts a complete %s mutation snapshot", (cohort) => {
    expect(baselineEvaluation(cohort)).toMatchObject({ totalViolations: 0, violations: {} });
  });

  it("detects mutation corruption across ownership, chains, reminder, horizon, preservation, and orphan gates", () => {
    const { plan, snapshot, metadata } = mutationFixture("typical_daily");
    const pastId = plan.selectors.past_preservation_occurrence_id;
    const futureOccurrence = snapshot.occurrences.find(
      (row) => row.local_date === "2026-08-01" && row.status === "unresolved",
    );
    const scheduleOnlyEvents = snapshot.behavior_definition_events.filter(
      (row) => row.behavior_id === plan.selectors.schedule_only_behavior_id,
    );
    const pendingReminder = snapshot.reminder_deliveries.find((row) => row.status === "pending");
    snapshot.categories.push({
      ...snapshot.categories[0],
      id: "99999999-9999-4999-8999-999999999999",
      user_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    });
    snapshot.occurrences.push({ ...snapshot.occurrences[0] });
    snapshot.reminder_deliveries.push({ ...snapshot.reminder_deliveries[0], id: "88888888-8888-4888-8888-888888888888" });
    const statusEvent = snapshot.occurrence_status_events.at(-1);
    if (statusEvent) statusEvent.previous_status = "not_completed";
    if (scheduleOnlyEvents[0]) {
      snapshot.behavior_definition_events.push({
        ...scheduleOnlyEvents[0],
        id: "77777777-7777-4777-8777-777777777777",
        previous_title: scheduleOnlyEvents[0].next_title,
        next_title: `${scheduleOnlyEvents[0].next_title} changed`,
        changed_fields: ["title"],
      });
    }
    if (pendingReminder) pendingReminder.processing_started_at = "2026-07-29T12:00:00Z";
    snapshot.occurrences = snapshot.occurrences.filter((row) => row.id !== pastId && row.id !== futureOccurrence?.id);
    snapshot.behavior_schedule_slots.push({
      ...snapshot.behavior_schedule_slots[0],
      id: "66666666-6666-4666-8666-666666666666",
      behavior_id: "55555555-5555-4555-8555-555555555555",
    });
    const { checks } = lifecycle.evaluateFixtureIntegrity(snapshot, metadata);
    for (const key of [
      "crossOwnerRows", "duplicateOccurrences", "duplicateDeliveries", "invalidStatusChains",
      "invalidDefinitionChains", "scheduleOnlyDefinitionEvents", "invalidReminderStates", "orphanRows",
      "falseFreshHorizons", "preservationFailures", "stuckProcessingClaims",
    ]) {
      expect(checks[key], key).toBeGreaterThan(0);
    }
  });
});
