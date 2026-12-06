import { describe, expect, it, afterEach, vi } from "vitest";
import { LEAVE_REMINDER_MAX_ROUTES, leaveReminderLocalDate, leaveReminderTripDigest, nextLeaveReminderAccountCheck, planLeaveReminderVisit, resolveLeaveReminderOutcome, type LeaveReminderRecord } from "@cadence/core/services/leave-reminder-plan";
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import { createLeaveReminderCaller, leaveReminderCalendarCaller, LeaveReminderCallerError } from "../lib/integrations/leave-reminder-caller";
import { LEAVE_REMINDER_ACCOUNT_BATCH_MAX, selectDueLeaveReminderAccounts } from "../lib/db/leave-reminders.repo";
import { calendarGoogleSubject } from "../lib/services/google-calendar-oauth";
import { INTEGRATION_TOKEN_MAX_TTL_SECONDS, mintIntegrationAccessToken, mintLeaveReminderAccessToken, parseIntegrationSigningKey } from "../lib/supabase/integration-token";

describe("leave-reminder-plan", () => {
  const TZ = "America/New_York";
  const NOW = "2026-11-06T15:00:00Z"; // 10:00 local
  const PREP = 10 * 60;

  function record(overrides: Partial<LeaveReminderRecord> = {}): LeaveReminderRecord {
    return {
      id: "r1", tripDigest: "a".repeat(64), localDate: "2026-11-06", status: "pending", nextCheckAt: NOW,
      routeCount: 0, processingStartedAt: null, sentAt: null, updateSentAt: null, ...overrides,
    };
  }

  const trip = { digest: "a".repeat(64), destinationRef: "event-1" };

  describe("leave reminder trip digest", () => {
    it("is a 64-character hex digest that changes when the event moves", () => {
      const digest = leaveReminderTripDigest("calendar", "event-1", "2026-11-06T18:00:00Z");
      expect(digest).toMatch(/^[a-f0-9]{64}$/);
      expect(leaveReminderTripDigest("calendar", "event-1", "2026-11-06T13:00:00-05:00")).toBe(digest);
      expect(leaveReminderTripDigest("calendar", "event-1", "2026-11-06T18:30:00Z")).not.toBe(digest);
      expect(leaveReminderTripDigest("behavior", "event-1", "2026-11-06T18:00:00Z")).not.toBe(digest);
    });
  });

  describe("planLeaveReminderVisit", () => {
    const plan = (records: LeaveReminderRecord[], trips = [trip]) =>
      planLeaveReminderVisit({ now: NOW, timezone: TZ, preparationSeconds: PREP, records, trips });

    it("creates a record for a new trip and plans nothing twice", () => {
      expect(plan([]).create).toEqual([trip]);
      expect(plan([record({ status: "sent", sentAt: NOW, nextCheckAt: null, routeCount: 2 })]).create).toEqual([]);
    });

    it("works a pending record when its check falls within the next 5 minutes", () => {
      const planned = record({ routeCount: 1, nextCheckAt: "2026-11-06T15:04:59Z" });
      expect(plan([planned]).work).toEqual([{ record: planned, trip, step: "send" }]);
      expect(plan([record({ routeCount: 1, nextCheckAt: "2026-11-06T15:05:01Z" })]).work).toEqual([]);
      expect(plan([record({ routeCount: 0 })]).work[0]?.step).toBe("plan");
    });

    it("moves a planned pending check by a get-ready change, without a route", () => {
      // Planned at 10 minutes of get-ready time for a 14:00Z leave time: check 13:50Z.
      const planned = record({ routeCount: 1, nextCheckAt: "2026-11-06T13:50:00Z", plannedPreparationMinutes: 10 });
      const later = { ...planned, nextCheckAt: "2026-11-06T17:50:00Z" };
      const result = planLeaveReminderVisit({ now: NOW, timezone: TZ, preparationSeconds: 60 * 60, records: [later], trips: [trip] });
      expect(result.reschedule).toEqual([{ record: later, nextCheckAt: "2026-11-06T17:00:00Z", preparationMinutes: 60 }]);
      expect(result.work).toEqual([]);
      // Unchanged get-ready time: the check stays.
      expect(plan([{ ...later, plannedPreparationMinutes: 10 }]).reschedule).toEqual([]);
      // A record that does not say what it used stays where it is.
      expect(planLeaveReminderVisit({ now: NOW, timezone: TZ, preparationSeconds: 60 * 60,
        records: [{ ...later, plannedPreparationMinutes: null }], trips: [trip] }).reschedule).toEqual([]);
    });

    it("works a pending record at once when its moved check is already due, and holds one moved later", () => {
      const planned = record({ routeCount: 1, nextCheckAt: "2026-11-06T15:30:00Z", plannedPreparationMinutes: 10 });
      const grown = planLeaveReminderVisit({ now: NOW, timezone: TZ, preparationSeconds: 60 * 60, records: [planned], trips: [trip] });
      expect(grown.work).toEqual([{ record: planned, trip, step: "send" }]);
      expect(grown.reschedule).toEqual([]);
      const dueOld = record({ routeCount: 1, nextCheckAt: "2026-11-06T15:02:00Z", plannedPreparationMinutes: 30 });
      const shrunk = planLeaveReminderVisit({ now: NOW, timezone: TZ, preparationSeconds: 0, records: [dueOld], trips: [trip] });
      expect(shrunk.work).toEqual([]);
      expect(shrunk.reschedule).toEqual([{ record: dueOld, nextCheckAt: "2026-11-06T15:32:00Z", preparationMinutes: 0 }]);
    });

    it("leaves a record another run holds, and takes over a stale claim", () => {
      expect(plan([record({ processingStartedAt: "2026-11-06T14:50:00Z" })]).work).toEqual([]);
      expect(plan([record({ processingStartedAt: "2026-11-06T14:45:00Z" })]).work).toHaveLength(1);
    });

    it("drops a pending trip that left the plan and closes an open check after sending", () => {
      const pending = record({ routeCount: 1 });
      const sent = record({ id: "r2", tripDigest: "b".repeat(64), status: "sent", sentAt: "2026-11-06T14:50:00Z", nextCheckAt: "2026-11-06T14:50:00Z", routeCount: 2 });
      const result = plan([pending, sent], []);
      expect(result.cancel).toEqual([pending]);
      expect(result.closeCheck).toEqual([sent]);
      expect(result.create).toEqual([]);
    });

    it("keeps today's records whose trip is missing while a Calendar read failed (Ticket 283)", () => {
      const pending = record({ routeCount: 1 });
      const sent = record({ id: "r2", tripDigest: "b".repeat(64), status: "sent", sentAt: "2026-11-06T14:50:00Z", nextCheckAt: "2026-11-06T14:50:00Z", routeCount: 2 });
      const yesterday = record({ id: "y", localDate: "2026-11-05", routeCount: 1 });
      const result = planLeaveReminderVisit({ now: NOW, timezone: TZ, preparationSeconds: PREP, records: [pending, sent, yesterday], trips: [], calendarsLeftOut: true });
      expect(result).toMatchObject({ cancel: [yesterday], closeCheck: [], work: [], create: [] });
    });

    it("restores a dropped trip only if it was never routed", () => {
      const fresh = record({ status: "cancelled", nextCheckAt: null });
      const routed = record({ id: "r2", status: "cancelled", nextCheckAt: null, routeCount: 1 });
      expect(plan([fresh]).restore).toEqual([{ record: fresh, trip }]);
      expect(plan([routed]).restore).toEqual([]);
      expect(plan([routed]).create).toEqual([]);
    });

    it("runs the update route after the next run, while the named leave time is ahead", () => {
      const sent = record({ status: "sent", sentAt: "2026-11-06T14:58:00Z", nextCheckAt: "2026-11-06T14:58:00Z", routeCount: 2 });
      expect(plan([sent]).work).toEqual([]);
      const later = { ...sent, sentAt: "2026-11-06T14:55:00Z" };
      expect(plan([later]).work).toEqual([{ record: later, trip, step: "update" }]);
      // Named leave time = check + get-ready time = 14:45 + 10 min, already passed.
      const passed = { ...later, nextCheckAt: "2026-11-06T14:45:00Z" };
      expect(plan([passed]).closeCheck).toEqual([passed]);
      expect(plan([{ ...later, routeCount: LEAVE_REMINDER_MAX_ROUTES }]).work).toEqual([]);
      expect(plan([{ ...later, updateSentAt: NOW, nextCheckAt: null }]).work).toEqual([]);
    });

    it("closes an open check unrouted when Travel habits changed after sending", () => {
      const sent = record({ status: "sent", sentAt: "2026-11-06T14:55:00Z", nextCheckAt: "2026-11-06T14:58:00Z", routeCount: 2 });
      const withHabits = (habitsUpdatedAt: string | null) =>
        planLeaveReminderVisit({ now: NOW, timezone: TZ, preparationSeconds: PREP, habitsUpdatedAt, records: [sent], trips: [trip] });
      expect(withHabits("2026-11-06T14:57:00.000000Z")).toMatchObject({ work: [], closeCheck: [sent] });
      expect(withHabits("2026-11-06T14:55:00.000000Z").work).toEqual([{ record: sent, trip, step: "update" }]);
      expect(withHabits(null).work).toEqual([{ record: sent, trip, step: "update" }]);
    });

    it("cancels pending records from an earlier date and purges older ones", () => {
      const yesterday = record({ id: "y", localDate: "2026-11-05", routeCount: 1 });
      const older = record({ id: "o", localDate: "2026-11-04", routeCount: 1 });
      const result = plan([yesterday, older], []);
      expect(result.cancel).toEqual([yesterday]);
      expect(result.purgeBefore).toBe("2026-11-05");
    });
  });

  describe("resolveLeaveReminderOutcome", () => {
    const estimate = (leaveAt: string) => ({ kind: "estimate" as const, leaveAt });

    it("plans the check at the leave time minus the get-ready time", () => {
      expect(resolveLeaveReminderOutcome({ step: "plan", now: NOW, preparationSeconds: PREP, result: estimate("2026-11-06T18:00:00Z") }))
        .toEqual({ kind: "schedule", nextCheckAt: "2026-11-06T17:50:00Z" });
    });

    it("sends at once when the reminder time is due or has passed but the leave time is ahead", () => {
      expect(resolveLeaveReminderOutcome({ step: "plan", now: NOW, preparationSeconds: PREP, result: estimate("2026-11-06T15:12:00Z") }))
        .toEqual({ kind: "send", leaveAt: "2026-11-06T15:12:00Z", nextCheckAt: "2026-11-06T15:02:00Z" });
      // The send route sends even when its new reminder time is later.
      expect(resolveLeaveReminderOutcome({ step: "send", now: NOW, preparationSeconds: PREP, result: estimate("2026-11-06T15:40:00Z") }))
        .toEqual({ kind: "send", leaveAt: "2026-11-06T15:40:00Z", nextCheckAt: "2026-11-06T15:30:00Z" });
      // Too close to the leave time for an update route.
      expect(resolveLeaveReminderOutcome({ step: "send", now: NOW, preparationSeconds: PREP, result: estimate("2026-11-06T15:03:00Z") }))
        .toMatchObject({ kind: "send", nextCheckAt: null });
    });

    it("sends nothing after the leave time, and fails a refused or missing route", () => {
      expect(resolveLeaveReminderOutcome({ step: "send", now: NOW, preparationSeconds: PREP, result: estimate(NOW) }))
        .toEqual({ kind: "fail", error: "leave_time_passed" });
      expect(resolveLeaveReminderOutcome({ step: "plan", now: NOW, preparationSeconds: PREP, result: { kind: "unavailable", budgetRefused: true } }))
        .toEqual({ kind: "fail", error: "budget_refused" });
      expect(resolveLeaveReminderOutcome({ step: "send", now: NOW, preparationSeconds: PREP, result: { kind: "unavailable", budgetRefused: false } }))
        .toEqual({ kind: "fail", error: "route_unavailable" });
    });

    it("sends the one update only for a leave time 10 minutes or more earlier and still ahead", () => {
      // Named reminder 15:20, so named leave time 15:30.
      const update = (leaveAt: string) => resolveLeaveReminderOutcome({
        step: "update", now: NOW, preparationSeconds: PREP, result: estimate(leaveAt), namedReminderAt: "2026-11-06T15:20:00Z",
      });
      expect(update("2026-11-06T15:20:00Z")).toEqual({ kind: "send_update", leaveAt: "2026-11-06T15:20:00Z" });
      expect(update("2026-11-06T15:21:00Z")).toEqual({ kind: "close", error: null });
      expect(update("2026-11-06T15:45:00Z")).toEqual({ kind: "close", error: null });
      expect(update("2026-11-06T14:59:00Z")).toEqual({ kind: "close", error: null });
    });
  });

  describe("nextLeaveReminderAccountCheck", () => {
    it("re-reads Calendar within 30 minutes and visits at the earliest due record", () => {
      expect(nextLeaveReminderAccountCheck({ now: NOW, timezone: TZ, records: [] })).toBe("2026-11-06T15:30:00Z");
      expect(nextLeaveReminderAccountCheck({ now: NOW, timezone: TZ, records: [record({ routeCount: 1, nextCheckAt: "2026-11-06T15:12:00Z" })] }))
        .toBe("2026-11-06T15:12:00Z");
    });

    it("waits for the update route until the run after sending", () => {
      const sent = record({ status: "sent", sentAt: NOW, nextCheckAt: "2026-11-06T14:58:00Z", routeCount: 2 });
      expect(nextLeaveReminderAccountCheck({ now: NOW, timezone: TZ, records: [sent] })).toBe("2026-11-06T15:09:00Z");
    });

    it("plans the new local date from local midnight across daylight-saving changes", () => {
      // November 1, 2026: clocks fall back at 2:00 in New York; midnight after is 05:00Z.
      expect(nextLeaveReminderAccountCheck({ now: "2026-11-02T04:45:00Z", timezone: TZ, records: [] })).toBe("2026-11-02T05:00:00Z");
      expect(leaveReminderLocalDate("2026-11-02T04:59:00Z", TZ)).toBe("2026-11-01");
      expect(leaveReminderLocalDate("2026-11-02T05:00:00Z", TZ)).toBe("2026-11-02");
      // March 8, 2026: clocks spring forward; midnight after is 04:00Z.
      expect(nextLeaveReminderAccountCheck({ now: "2026-03-09T03:50:00Z", timezone: TZ, records: [] })).toBe("2026-03-09T04:00:00Z");
    });

    it("keeps reminder times in instants across the fall-back hour", () => {
      // Leave at 1:30 EST (06:30Z), after the repeated hour; 10 minutes earlier is 06:20Z (1:20 EST).
      expect(resolveLeaveReminderOutcome({ step: "plan", now: "2026-11-01T04:00:00Z", preparationSeconds: PREP, result: { kind: "estimate", leaveAt: "2026-11-01T06:30:00Z" } }))
        .toEqual({ kind: "schedule", nextCheckAt: "2026-11-01T06:20:00Z" });
      // Leave at 1:05 EST (06:05Z): the reminder 10 minutes earlier shows 1:55 EDT (05:55Z) on the clock.
      expect(resolveLeaveReminderOutcome({ step: "plan", now: "2026-11-01T04:00:00Z", preparationSeconds: PREP, result: { kind: "estimate", leaveAt: "2026-11-01T06:05:00Z" } }))
        .toEqual({ kind: "schedule", nextCheckAt: "2026-11-01T05:55:00Z" });
    });
  });
});

describe("leave-reminder-caller", () => {
  const USER_ID = "22222222-2222-4222-8222-222222222222";
  const NOW = new Date("2026-11-06T12:00:00.000Z");
  const RUNTIME = { url: "https://cadence.test", publishableKey: "sb_publishable_test" };

  function signingKey() {
    const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    return parseIntegrationSigningKey(
      JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: "leave-kid", alg: "ES256" }),
    );
  }

  function claimsOf(token: string): Record<string, unknown> {
    return JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8"));
  }

  function capturingFetch(body: unknown) {
    const tokens: string[] = [];
    const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("Authorization") ?? "";
      tokens.push(authorization.replace(/^Bearer /, ""));
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    return { fetch: fetch as unknown as typeof globalThis.fetch, tokens };
  }

  afterEach(() => vi.restoreAllMocks());

  describe("leave reminder token channel", () => {
    it("carries its own channel and no MCP grant or client claims", () => {
      const minted = mintLeaveReminderAccessToken(signingKey(), { userId: USER_ID, now: NOW });
      const claims = claimsOf(minted.token);

      expect(claims).toMatchObject({
        sub: USER_ID,
        role: "authenticated",
        aud: "authenticated",
        cadence_channel: "leave_reminder",
      });
      expect(Object.keys(claims).sort()).toEqual(
        ["aud", "cadence_channel", "exp", "iat", "jti", "role", "sub"].sort(),
      );
    });

    it("lasts 5 minutes or less", () => {
      const key = signingKey();
      const minted = mintLeaveReminderAccessToken(key, { userId: USER_ID, now: NOW });
      const claims = claimsOf(minted.token);

      expect(INTEGRATION_TOKEN_MAX_TTL_SECONDS).toBe(300);
      expect(Number(claims.exp) - Number(claims.iat)).toBe(300);
      expect(minted.expiresAt.toISOString()).toBe("2026-11-06T12:05:00.000Z");
      expect(() => mintLeaveReminderAccessToken(key, { userId: USER_ID, now: NOW, ttlSeconds: 301 })).toThrow(RangeError);
      expect(() => mintLeaveReminderAccessToken(key, { userId: USER_ID, now: NOW, ttlSeconds: 0 })).toThrow(RangeError);
      expect(() => mintLeaveReminderAccessToken(key, { userId: "not-a-uuid", now: NOW })).toThrow(TypeError);
    });

    it("is not an MCP grant: the MCP minter refuses the leave reminder channel", () => {
      expect(() => mintIntegrationAccessToken(signingKey(), {
        userId: USER_ID,
        channel: "leave_reminder" as never,
        grantId: "grant",
        clientId: "client",
        now: NOW,
      })).toThrow(TypeError);
    });
  });

  describe("leave reminder caller", () => {
    it("sends a minted leave reminder token for that user on every request", async () => {
      const { fetch, tokens } = capturingFetch([]);
      const caller = createLeaveReminderCaller(USER_ID, { now: NOW, signingKey: signingKey(), runtimeConfig: RUNTIME, fetch });

      await caller.client.from("travel_leave_reminders").select("id");
      await caller.client.rpc("reserve_travel_provider_spend", { requested_microdollars: 5_000 });

      expect(tokens).toHaveLength(2);
      for (const token of tokens) {
        expect(claimsOf(token)).toMatchObject({ sub: USER_ID, cadence_channel: "leave_reminder" });
      }
      expect(caller.userId).toBe(USER_ID);
      expect(caller.tokenExpiresAt.getTime() - NOW.getTime()).toBeLessThanOrEqual(300_000);
      expect(Object.values(caller)).not.toContain(tokens[0]);
    });

    it("builds a Calendar caller from the one Google identity the database returns", async () => {
      const { fetch } = capturingFetch("google-subject-123");
      const caller = createLeaveReminderCaller(USER_ID, { now: NOW, signingKey: signingKey(), runtimeConfig: RUNTIME, fetch });
      const calendarCaller = await leaveReminderCalendarCaller(caller);

      expect(calendarCaller.client).toBe(caller.client);
      expect(calendarCaller.user.id).toBe(USER_ID);
      expect(calendarGoogleSubject(calendarCaller.user)).toBe("google-subject-123");
      expect(String(vi.mocked(fetch).mock.calls[0]![0])).toBe(
        "https://cadence.test/rest/v1/rpc/leave_reminder_google_subject",
      );
    });

    it("fails closed without a single Google identity", async () => {
      for (const body of [null, ""]) {
        const { fetch } = capturingFetch(body);
        const caller = createLeaveReminderCaller(USER_ID, { now: NOW, signingKey: signingKey(), runtimeConfig: RUNTIME, fetch });
        await expect(leaveReminderCalendarCaller(caller)).rejects.toBeInstanceOf(LeaveReminderCallerError);
      }
    });

    it("never writes the token to the console, including on failure", async () => {
      const output: string[] = [];
      for (const method of ["log", "info", "warn", "error", "debug"] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
          output.push(args.map(String).join(" "));
        });
      }
      const failing = vi.fn(async () => new Response(JSON.stringify({ message: "denied" }), { status: 401 }));
      const key = signingKey();
      const caller = createLeaveReminderCaller(USER_ID, { now: NOW, signingKey: key, runtimeConfig: RUNTIME, fetch: failing as never });
      const error = await leaveReminderCalendarCaller(caller).catch((value: unknown) => value);
      const sentToken = new Headers((failing.mock.calls[0] as unknown as [unknown, RequestInit])[1].headers)
        .get("Authorization")!.replace(/^Bearer /, "");

      expect(error).toBeInstanceOf(LeaveReminderCallerError);
      expect(String((error as Error).message)).toBe("google_identity_unavailable");
      expect(output.join("\n")).not.toContain(sentToken);
      expect(JSON.stringify(error)).not.toContain(sentToken);
    });

    it("never uses the service role", () => {
      const source = readFileSync(new URL("../lib/integrations/leave-reminder-caller.ts", import.meta.url), "utf8");
      expect(source).not.toMatch(/createServiceRoleClient|SERVICE_ROLE|serviceRoleKey|@\/lib\/supabase\/admin/);
    });
  });

  describe("due leave reminder accounts", () => {
    function fakeServiceRole(rows: unknown[]) {
      const calls: Array<[string, ...unknown[]]> = [];
      const query = {
        select: (columns: string) => { calls.push(["select", columns]); return query; },
        eq: (...args: unknown[]) => { calls.push(["eq", ...args]); return query; },
        lte: (...args: unknown[]) => { calls.push(["lte", ...args]); return query; },
        order: (...args: unknown[]) => { calls.push(["order", ...args]); return query; },
        limit: async (count: number) => { calls.push(["limit", count]); return { data: rows, error: null }; },
      };
      const from = vi.fn((table: string) => { calls.push(["from", table]); return query; });
      return { client: { from } as never, calls };
    }

    it("reads only account ids and next check times for enabled accounts that are due", async () => {
      const { client, calls } = fakeServiceRole([
        { user_id: USER_ID, next_check_at: "2026-11-06T11:58:00+00:00" },
      ]);
      const due = await selectDueLeaveReminderAccounts(client, { dueBy: NOW, limit: 25 });

      expect(due).toEqual([{ userId: USER_ID, nextCheckAt: "2026-11-06T11:58:00+00:00" }]);
      expect(calls).toEqual([
        ["from", "travel_leave_reminder_settings"],
        ["select", "user_id, next_check_at"],
        ["eq", "enabled", true],
        ["lte", "next_check_at", "2026-11-06T12:00:00.000Z"],
        ["order", "next_check_at", { ascending: true }],
        ["limit", 25],
      ]);
    });

    it("bounds the batch", async () => {
      const { client } = fakeServiceRole([]);
      await expect(selectDueLeaveReminderAccounts(client, { dueBy: NOW, limit: 0 })).rejects.toThrow(RangeError);
      await expect(selectDueLeaveReminderAccounts(client, { dueBy: NOW, limit: LEAVE_REMINDER_ACCOUNT_BATCH_MAX + 1 })).rejects.toThrow(RangeError);
      await expect(selectDueLeaveReminderAccounts(client, { dueBy: new Date(Number.NaN), limit: 1 })).rejects.toThrow(TypeError);
    });
  });
});
