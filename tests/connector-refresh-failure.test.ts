import { it, expect, vi, afterEach, beforeEach, describe } from "vitest";
import { webIcloudCalendarCoordinator as c, clearWebConnectorSource } from "@/lib/ui/connectors";
import fixture from "@/tests/fixtures/external-event-snapshot.icloud.valid.json";
import type { ConnectorCaller } from "@/lib/services/connector-credentials";
import { getHevyActivities } from "@/lib/services/hevy.service";
import { getIcloudCalendarEventsForCaller } from "@/lib/services/icloud-calendar.service";
import { getOutlookCalendarEventsForCaller } from "@/lib/services/outlook-calendar.service";
import { generateKeyPairSync } from "node:crypto";
import { Temporal } from "@js-temporal/polyfill";
import { createConnectorCompletionCaller } from "@/lib/integrations/connector-completion-caller";
import { processConnectorCompletions, type CompletionJobAccountPort, type DueCompletionAccount } from "@/lib/services/connector-completion-job.service";
import type { ReconcileResult } from "@/lib/services/connector-completion.service";
import { mintConnectorCompletionAccessToken, parseIntegrationSigningKey } from "@/lib/supabase/integration-token";

describe("connector-refresh-failure", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearWebConnectorSource("icloud_calendar", "review-owner");
  });
  it("C1 a forced partial refresh stays stale on the next unforced read", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-01T15:05:00Z"));
    const view = {
      accountId: "review-owner",
      provider: "icloud_calendar",
      status: "connected",
      generation: 2,
      selectionRevision: 1,
      preferences: { selectedSourceIds: ["calendar-1"], hiddenSourceIds: [], visible: true, showAllDay: true },
    };
    const complete = {
      ...fixture,
      accountId: view.accountId,
      fetchedAt: "2026-11-01T15:00:00Z",
      freshness: { ...fixture.freshness, refreshedAt: "2026-11-01T15:00:00Z" },
    };
    let snapshot: unknown = complete;
    let status = 200;
    let connectionStatus = 200;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(JSON.stringify(url.includes("/connection") ? (connectionStatus === 200 ? view : { error: "provider_unavailable" }) : snapshot), {
            status: url.includes("/connection") ? connectionStatus : status,
          }),
      ),
    );
    const range = { startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" };
    await c.refreshEvents(range);
    snapshot = {
      ...complete,
      events: [],
      completeness: "incomplete",
      freshness: { state: "incomplete", refreshedAt: null, label: "incomplete", canAssertNoOverlap: false },
      coverage: [{ ...fixture.coverage[0], paginationComplete: false }],
      failures: [{ code: "incomplete_pagination", calendarId: "calendar-1", retryable: false, retryAfterSeconds: null, message: "Incomplete" }],
    };
    expect((await c.refreshEvents(range, { force: true })).freshness.canAssertNoOverlap).toBe(false);
    expect((await c.refreshEvents(range)).freshness.canAssertNoOverlap).toBe(false);
    snapshot = complete;
    expect((await c.refreshEvents(range, { force: true })).freshness.canAssertNoOverlap).toBe(true);
    status = 503;
    snapshot = { error: "provider_unavailable" };
    await expect(c.refreshEvents(range, { force: true })).rejects.toMatchObject({ code: "provider_unavailable" });
    for (let read = 0; read < 2; read++) {
      const retained = await c.refreshEvents(range);
      expect(retained.events).toEqual(complete.events);
      expect(retained.freshness).toMatchObject({ state: "stale", canAssertNoOverlap: false });
    }
    status = 200;
    snapshot = complete;
    expect((await c.refreshEvents(range, { force: true })).freshness.canAssertNoOverlap).toBe(true);
    connectionStatus = 503;
    await expect(c.getConnection()).rejects.toMatchObject({ code: "provider_unavailable" });
    connectionStatus = 200;
    expect((await c.refreshEvents(range)).freshness.canAssertNoOverlap).toBe(false);
  });
  it("C2 desktop does not erase a known partial-read failure on the next foreground cache hit", async () => {
    const { DesktopConnectorSnapshots } = await import("@/apps/desktop/src/calendar/connector-coordinator");
    const { icloudSourceRules, icloudScopeKey } = await import("@/apps/desktop/src/calendar/icloud-calendar");
    const view = {
      accountId: "account-1",
      provider: "icloud_calendar" as const,
      status: "connected" as const,
      generation: 2,
      selectionRevision: 1,
      preferences: { selectedSourceIds: ["calendar-1"], hiddenSourceIds: [], visible: true, showAllDay: true },
    };
    const range = fixture.requestedRange;
    const key = icloudScopeKey(view, range);
    let stored: string | null = null;
    const cache = {
      read: async () => stored,
      readCurrent: async () => (stored ? { scopeKey: key, snapshotJson: stored } : null),
      begin: async () => {},
      replace: async (_p: string, _a: string, _s: string, _r: string, json: string) => {
        stored = json;
      },
      clear: async () => {
        stored = null;
      },
    };
    const snapshots = new DesktopConnectorSnapshots(icloudSourceRules(), cache);
    const now = Date.parse(fixture.fetchedAt) + 60_000;
    await snapshots.refresh("account-1", key, async () => fixture, "manual", now);
    const partial = {
      ...fixture,
      events: [],
      completeness: "incomplete",
      freshness: { state: "incomplete", refreshedAt: null, label: "incomplete", canAssertNoOverlap: false },
      coverage: [{ ...fixture.coverage[0], paginationComplete: false }],
      failures: [{ code: "incomplete_pagination", calendarId: "calendar-1", retryable: false, retryAfterSeconds: null, message: "Incomplete" }],
    };
    expect((await snapshots.refresh("account-1", key, async () => partial, "manual", now)).stale).toBe(true);
    expect((await snapshots.refresh("account-1", key, async () => partial, "visible", now)).stale).toBe(true);
    const failed = async () => {
      throw new Error("synthetic network failure");
    };
    expect(await snapshots.refresh("account-1", key, failed, "manual", now)).toMatchObject({ stale: true });
    expect(await snapshots.refresh("account-1", key, failed, "visible", now)).toMatchObject({ stale: true });
    expect(await snapshots.refresh("account-1", key, async () => fixture, "manual", now)).toMatchObject({ stale: false, refreshError: null });
    expect(await snapshots.refresh("account-1", key, failed, "visible", now)).toMatchObject({ stale: false, refreshError: null });
    // Cold opens must verify the provider before certifying a saved snapshot as current.
    const reopened = new DesktopConnectorSnapshots(icloudSourceRules(), cache);
    expect(await reopened.refresh("account-1", key, failed, "open", now)).toMatchObject({ stale: true });
  });
});

describe("connector-service-deadline", () => {
  const reads = [
    ["Hevy", getHevyActivities],
    ["Outlook Calendar", getOutlookCalendarEventsForCaller],
    ["iCloud Calendar", getIcloudCalendarEventsForCaller],
  ] as const;

  /** The read's outcome after 100 ms of fake time, or "still_pending". */
  async function after100ms(result: Promise<string>) {
    let outcome = "still_pending";
    void result.then((value) => { outcome = value; });
    await vi.advanceTimersByTimeAsync(100);
    return outcome;
  }

  const timeoutSignal = (ms: number) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("The operation timed out.", "TimeoutError")), ms);
    return controller.signal;
  };

  // AbortSignal.timeout runs on Node's own timers, so the deadline uses a fake-timer signal here.
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation(timeoutSignal);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe.each(reads)("%s service deadline", (_provider, read) => {
    it.each(["deadline", "caller abort"])("%s settles a stalled profile query", async (cause) => {
      const client = { from: () => ({ select: () => ({ eq: () => ({ single: () => new Promise(() => {}) }) }) }) };
      const fetch = vi.fn();
      const result = read(
        { client, user: { id: "synthetic-owner" } } as unknown as ConnectorCaller,
        "2026-11-01", "2026-11-01",
        { deadlineMs: cause === "deadline" ? 20 : 1_000, signal: cause === "caller abort" ? timeoutSignal(20) : undefined, fetch },
      ).then(() => "success", (error) => error.code);
      expect(await after100ms(result)).toBe("timeout");
      expect(fetch).not.toHaveBeenCalled();
    });

    it("late profile completion cannot start credential or provider work", async () => {
      let release!: (value: unknown) => void;
      const profile = new Promise((resolve) => { release = resolve; });
      const from = vi.fn(() => ({ select: () => ({ eq: () => ({ single: () => profile }) }) }));
      const fetch = vi.fn();
      const result = read(
        { client: { from }, user: { id: "synthetic-owner" } } as unknown as ConnectorCaller,
        "2026-11-01", "2026-11-01", { deadlineMs: 20, fetch },
      ).then(() => "success", (error) => error.code);
      expect(await after100ms(result)).toBe("timeout");
      release({ data: { timezone: "America/New_York" }, error: null });
      await vi.advanceTimersByTimeAsync(0);
      expect(from).toHaveBeenCalledTimes(1);
      expect(fetch).not.toHaveBeenCalled();
    });
  });
});

describe("connector-completion-job.service", () => {
  const ON = { CADENCE_CONNECTOR_COMPLETION: "on" };
  const NOW = Temporal.Instant.from("2026-11-10T20:00:00Z");
  const USER_A = "11111111-1111-4111-8111-111111111111";
  const USER_B = "22222222-2222-4222-8222-222222222222";

  function signingKey() {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return parseIntegrationSigningKey(JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: "completion-kid", alg: "ES256" }));
  }
  const claimsOf = (token: string) => JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as Record<string, unknown>;

  function reconciled(completed = 1): ReconcileResult {
    return { status: "reconciled", source: "hevy", counts: { completed, attached: 0, removed: 0, reverted: 0, skipped: 0, refused: 0, deferred: 0 }, codes: [], lastReconciledAt: NOW.toString() };
  }

  function account(userId: string): DueCompletionAccount {
    return { userId, source: "hevy", nextCheckAt: NOW.subtract({ minutes: 1 }).toString() };
  }

  function port(overrides: Partial<CompletionJobAccountPort> = {}) {
    const schedules: Array<{ nextCheckAt: string | null; checkCount: number; checkCountDate: string }> = [];
    const value: CompletionJobAccountPort = {
      reconcile: async () => reconciled(),
      readScheduleContext: async () => ({
        timezone: "America/New_York", occurrences: [{ scheduledStartAt: "2026-11-10T23:00:00Z", reminderAt: ["2026-11-10T22:45:00Z"] }],
        checkCountDate: "2026-11-10", checkCount: 3, consecutiveFailures: 0, lastAttemptedAt: null, reconnectRequired: false,
      }),
      writeSchedule: async (input) => { schedules.push(input); },
      ...overrides,
    };
    return { value, schedules };
  }

  afterEach(() => vi.restoreAllMocks());

  describe("connector completion job (Ticket 321)", () => {
    it("does nothing while the flag is off", async () => {
      const select = vi.fn(async () => [account(USER_A)]);
      const result = await processConnectorCompletions({ env: {}, now: () => NOW, selectDueAccounts: select, openAccount: () => port().value });
      expect(result).toMatchObject({ enabled: false, selected: 0 });
      expect(select).not.toHaveBeenCalled();
    });

    it("reconciles each due account, schedules its next check and counts its checks", async () => {
      const { value, schedules } = port();
      const result = await processConnectorCompletions({ env: ON, now: () => NOW, selectDueAccounts: async () => [account(USER_A)], openAccount: () => value });
      expect(result).toMatchObject({ enabled: true, selected: 1, visited: 1, failed: 0, completed: 1 });
      expect(schedules).toEqual([{ nextCheckAt: "2026-11-10T22:37:00Z", checkCountDate: "2026-11-10", checkCount: 4 }]);
    });

    it("keeps going when one account fails", async () => {
      const good = port();
      const result = await processConnectorCompletions({
        env: ON, now: () => NOW,
        selectDueAccounts: async () => [account(USER_A), account(USER_B)],
        openAccount: (due) => {
          if (due.userId === USER_A) throw new Error("token_unavailable");
          return good.value;
        },
      });
      expect(result).toMatchObject({ selected: 2, visited: 1, failed: 1 });
      expect(good.schedules).toHaveLength(1);
    });

    it("still schedules after a reconcile that throws, and stops checks when reconnect is required", async () => {
      const failing = port({ reconcile: async () => { throw new Error("database_unavailable"); } });
      expect(await processConnectorCompletions({ env: ON, now: () => NOW, selectDueAccounts: async () => [account(USER_A)], openAccount: () => failing.value }))
        .toMatchObject({ visited: 1, failed: 1 });
      expect(failing.schedules).toHaveLength(1);
      const fenced = port({ reconcile: async () => ({ ...reconciled(0), status: "not_connected" }) });
      await processConnectorCompletions({ env: ON, now: () => NOW, selectDueAccounts: async () => [account(USER_A)], openAccount: () => fenced.value });
      expect(fenced.schedules[0].nextCheckAt).toBeNull();
    });

    it("starts the count again on a new local date", async () => {
      const { value, schedules } = port({
        readScheduleContext: async () => ({ timezone: "America/New_York", occurrences: [], checkCountDate: "2026-11-09", checkCount: 24,
          consecutiveFailures: 0, lastAttemptedAt: null, reconnectRequired: false }),
      });
      await processConnectorCompletions({ env: ON, now: () => NOW, selectDueAccounts: async () => [account(USER_A)], openAccount: () => value });
      expect(schedules[0]).toMatchObject({ checkCount: 1, checkCountDate: "2026-11-10" });
    });

    it("mints a five-minute token on its own channel and never logs it", async () => {
      const minted = mintConnectorCompletionAccessToken(signingKey(), { userId: USER_A, now: new Date(NOW.epochMilliseconds) });
      const claims = claimsOf(minted.token);
      expect(claims).toMatchObject({ sub: USER_A, role: "authenticated", cadence_channel: "connector_completion" });
      expect(Number(claims.exp) - Number(claims.iat)).toBe(300);
      expect(Object.keys(claims)).not.toContain("cadence_grant_id");

      const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];
      const tokens: string[] = [];
      const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        tokens.push((new Headers(init?.headers).get("Authorization") ?? "").replace(/^Bearer /, ""));
        return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
      });
      const caller = createConnectorCompletionCaller(USER_A, {
        now: new Date(NOW.epochMilliseconds), signingKey: signingKey(),
        runtimeConfig: { url: "https://cadence.test", publishableKey: "sb_publishable_test" }, fetch: fetch as unknown as typeof globalThis.fetch,
      });
      await caller.client.from("connector_completion_state").select("next_check_at");
      expect(claimsOf(tokens[0])).toMatchObject({ sub: USER_A, cadence_channel: "connector_completion" });
      expect(Object.values(caller)).not.toContain(tokens[0]);
      for (const spy of logs) {
        expect(JSON.stringify(spy.mock.calls)).not.toContain(tokens[0]);
      }
    });
  });
});
