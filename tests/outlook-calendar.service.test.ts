import { createHash } from "node:crypto";
import type { User } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic credentials, identities, and Graph data only. The fake database
// (tests/helpers/connector-test-helpers.ts) mirrors the Ticket 235 RPC rules.
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), cookieUser: null as null | { id: string }, auth: vi.fn() }));
vi.mock("@/lib/supabase/admin", () => ({ createServiceRoleClient: () => ({ rpc: mocks.rpc }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ auth: { getUser: async () => ({ data: { user: mocks.cookieUser }, error: null }) } }) }));
vi.mock("@/lib/services/google-calendar-request", async (importOriginal) => ({ ...await importOriginal<object>(), authenticateCalendarRequest: mocks.auth }));

import { connectorAccountDigest, readConnectorCredentialConfig, openConnectorCredential } from "@/lib/services/connector-credentials";
import { OUTLOOK_PERSONAL_TENANT_ID, outlookNonce } from "@/lib/services/outlook-calendar-oauth";
import {
  completeOutlookCalendarDesktopConnection, disconnectOutlookCalendar, finishOutlookCalendarCallback, getOutlookCalendarConnection,
  getOutlookCalendarEvents, listOutlookCalendarsForCaller, startOutlookCalendarConnection, updateOutlookCalendarPreferences,
  type OutlookServiceOptions,
} from "@/lib/services/outlook-calendar.service";
import * as connectorRepo from "@/lib/db/connectors.repo";
import {
  connectorCaller, connectorKey as key, createConnectorDb, expectStalledReadDiscarded, installConnectorMocks, stallConnectorRepoRead,
  stubConnectorCredentialKeys,
} from "./helpers/connector-test-helpers";
import * as connectionRoute from "@/app/api/outlook-calendar/connection/route";
import * as eventsRoute from "@/app/api/outlook-calendar/events/route";
import * as callbackRoute from "@/app/auth/outlook-calendar/callback/route";

const OWNER = "22400000-0000-4000-8000-000000000001";
const ATTACKER = "22400000-0000-4000-8000-000000000002";
const CLIENT_ID = "11111111-2222-4333-8444-555555555555";
const WORK_TENANT = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const ORIGIN = "https://cadence.example";
const NOW_MS = Date.parse("2026-11-01T13:00:00Z");
const CLIENT_STATE = "desktop-keychain-state-0123456789abcdef";
const db = createConnectorDb();
const caller = (id: string) => connectorCaller(db, id);

// Fake Microsoft identity platform and Graph.
const msDefaults = () => ({ identity: { tid: OUTLOOK_PERSONAL_TENANT_ID, sub: "subject-a" }, rotateTo: null as string | null,
  calls: [] as Array<{ url: URL; body: URLSearchParams | null; auth: string | null }>, graph: null as null | ((url: URL) => Response), stepMs: 0,
  time: NOW_MS, onView: null as null | (() => void), refreshScope: null as string | null });
const ms = { ...msDefaults(), validRefresh: new Set<string>() };
function idToken(nonce: string) {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const seconds = Math.floor(ms.time / 1000);
  return `${encode({ alg: "RS256" })}.${encode({ aud: CLIENT_ID, iss: `https://login.microsoftonline.com/${ms.identity.tid}/v2.0`, tid: ms.identity.tid,
    sub: ms.identity.sub, ver: "2.0", nonce, iat: seconds, exp: seconds + 3600 })}.sig`;
}
const SCOPE = "openid offline_access Calendars.Read";
const fetcher = vi.fn(async (input: string | URL, init?: RequestInit) => {
  const url = new URL(input.toString());
  const body = init?.body ? new URLSearchParams(init.body as URLSearchParams) : null;
  const headers = (init?.headers ?? {}) as Record<string, string>;
  ms.calls.push({ url, body, auth: headers.Authorization ?? null });
  ms.time += ms.stepMs;
  if (url.hostname === "login.microsoftonline.com") {
    if (body!.get("grant_type") === "authorization_code") {
      const refresh = `refresh-${ms.identity.sub}`;
      ms.validRefresh.add(refresh);
      return Response.json({ access_token: "access-1", token_type: "Bearer", scope: SCOPE, refresh_token: refresh, id_token: idToken(outlookNonce(body!.get("code_verifier")!)) });
    }
    const presented = body!.get("refresh_token")!;
    if (!ms.validRefresh.has(presented)) return Response.json({ error: "invalid_grant" }, { status: 400 });
    const next = ms.rotateTo;
    if (next) { ms.validRefresh.add(next); ms.rotateTo = null; }
    return Response.json({ access_token: `access-for-${presented}`, token_type: "Bearer", scope: ms.refreshScope ?? SCOPE, ...(next ? { refresh_token: next } : {}) });
  }
  if (url.hostname === "graph.microsoft.com") {
    if (ms.graph) return ms.graph(url);
    if (url.pathname === "/v1.0/me/calendars") return Response.json({ value: [{ id: "calendar-1", name: "Personal", isDefaultCalendar: true }, { id: "calendar-2", name: "Work" }] });
    ms.onView?.();
    return Response.json({ value: [{ id: "evt-1", subject: "Standup", isAllDay: false, isCancelled: false, showAs: "busy", type: "singleInstance",
      originalStartTimeZone: "Eastern Standard Time", start: { dateTime: "2026-11-01T14:00:00.0000000", timeZone: "UTC" },
      end: { dateTime: "2026-11-01T14:15:00.0000000", timeZone: "UTC" }, changeKey: "ck", lastModifiedDateTime: "2026-10-30T12:00:00Z" }] });
  }
  throw new Error(`unexpected ${url}`);
});
const options: OutlookServiceOptions = { fetch: fetcher, clock: () => ms.time, sleep: async () => undefined };
const tokenCalls = () => ms.calls.filter((call) => call.url.hostname === "login.microsoftonline.com").length;

beforeEach(() => {
  db.reset();
  installConnectorMocks(db, mocks);
  mocks.cookieUser = null;
  Object.assign(ms, msDefaults());
  ms.validRefresh.clear(); fetcher.mockClear();
  stubConnectorCredentialKeys(9);
  vi.stubEnv("OUTLOOK_CALENDAR_CLIENT_ID", CLIENT_ID); vi.stubEnv("OUTLOOK_CALENDAR_CLIENT_SECRET", "synthetic-client-secret");
  vi.stubEnv("OUTLOOK_CALENDAR_CALLBACK_URL", `${ORIGIN}/auth/outlook-calendar/callback`);
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

type CallbackInput = Parameters<typeof finishOutlookCalendarCallback>[0];
/** Finishes the browser callback; defaults to a code for the signed-in owner. */
const finish = (input: Partial<CallbackInput> & { state: string }) => finishOutlookCalendarCallback({ code: "code", error: null, errorDescription: null,
  cookieUser: { id: OWNER } as User, requestOrigin: ORIGIN, ...input }, options);
const complete = (body: Record<string, unknown>) => completeOutlookCalendarDesktopConnection(caller(OWNER), { clientState: CLIENT_STATE, ...body }, options);
const readDay = (overrides: Parameters<typeof getOutlookCalendarEvents>[3] = {}) => getOutlookCalendarEvents(caller(OWNER), "2026-11-01", "2026-11-01", { ...options, ...overrides });
async function startWeb(owner = OWNER) {
  const { url } = await startOutlookCalendarConnection(caller(owner), { target: "web" }, ORIGIN);
  return new URL(url).searchParams.get("state")!;
}
async function connectWeb(owner = OWNER) {
  const state = await startWeb(owner);
  mocks.cookieUser = { id: owner };
  return finish({ state, code: "code-1", cookieUser: { id: owner } as User });
}

describe("consent start", () => {
  it("stores a hashed one-use web attempt and returns the Microsoft URL", async () => {
    const state = await startWeb();
    expect(state).toMatch(/^w[A-Za-z0-9_-]{43}$/);
    const attempt = [...db.attempts.values()][0]!;
    expect(attempt).toMatchObject({ user_id: OWNER, target: "web", client_state: "", state_hash: createHash("sha256").update(state).digest("hex") });
    expect(attempt.sealed_verifier).not.toContain(state);
  });

  it("validates targets, desktop client state, and configuration", async () => {
    await expect(startOutlookCalendarConnection(caller(OWNER), { target: "desktop" }, ORIGIN)).rejects.toThrow("invalid_request");
    await expect(startOutlookCalendarConnection(caller(OWNER), { target: "web", clientState: CLIENT_STATE }, ORIGIN)).rejects.toThrow("invalid_request");
    await expect(startOutlookCalendarConnection(caller(OWNER), { target: "web", extra: 1 }, ORIGIN)).rejects.toThrow("invalid_request");
    await expect(startOutlookCalendarConnection(caller(OWNER), { target: "web" }, "https://other.example")).rejects.toThrow("not_configured");
    vi.stubEnv("OUTLOOK_CALENDAR_CLIENT_SECRET", "");
    await expect(startOutlookCalendarConnection(caller(OWNER), { target: "web" }, ORIGIN)).rejects.toThrow("not_configured");
    expect(await getOutlookCalendarConnection(caller(OWNER))).toMatchObject({ status: "not_configured", provider: "outlook_calendar" });
    expect(db.attempts.size).toBe(0);
  });
});

describe("web callback", () => {
  it("installs a sealed credential bound to the cookie user and tid/sub", async () => {
    expect(await connectWeb()).toBe(`${ORIGIN}/settings?outlook_calendar=connected`);
    const row = db.connections.get(key(OWNER, "outlook_calendar"))!;
    expect(row).toMatchObject({ status: "connected", generation: 1, account_digest: connectorAccountDigest("outlook_calendar", [OUTLOOK_PERSONAL_TENANT_ID, "subject-a"]) });
    const sealed = db.credentials.get(key(OWNER, "outlook_calendar"))!.sealed_credential;
    expect(sealed).not.toContain("refresh-subject-a");
    expect(openConnectorCredential(readConnectorCredentialConfig()!, sealed, { purpose: "credential", userId: OWNER, provider: "outlook_calendar",
      accountDigest: row.account_digest, generation: 1 })).toEqual({ provider: "outlook_calendar", refreshToken: "refresh-subject-a" });
    expect(tokenCalls()).toBe(1);
  });

  it("rejects a different signed-in Cadence user without exchanging the code", async () => {
    const state = await startWeb(ATTACKER);
    expect(await finish({ state })).toBe(`${ORIGIN}/settings?outlook_calendar=unauthenticated`);
    const anonymous = await startWeb(ATTACKER);
    expect(await finish({ state: anonymous, cookieUser: null })).toBe(`${ORIGIN}/settings?outlook_calendar=unauthenticated`);
    expect(tokenCalls()).toBe(0);
    expect(db.connections.get(key(OWNER, "outlook_calendar"))).toBeUndefined();
  });

  it("refuses replayed, expired, and malformed state", async () => {
    const state = await startWeb();
    expect(await finish({ state })).toContain("=connected");
    expect(await finish({ state })).toBe(`${ORIGIN}/settings?outlook_calendar=expired_attempt`);
    const expired = await startWeb();
    db.attempts.clear();
    expect(await finish({ state: expired })).toContain("=expired_attempt");
    const calls = db.rpcCalls.length;
    expect(await finish({ state: "short" })).toBe(`${ORIGIN}/settings?outlook_calendar=error`);
    expect(db.rpcCalls.length).toBe(calls);
    expect(tokenCalls()).toBe(1);
  });

  it("maps consent denial and tenant admin approval without exchanging tokens", async () => {
    expect(await finish({ code: null, state: await startWeb(), error: "access_denied", errorDescription: "AADSTS65004" })).toContain("=cancelled");
    expect(await finish({ code: null, state: await startWeb(), error: "access_denied", errorDescription: "AADSTS90094 admin" })).toContain("=admin_approval_required");
    expect(tokenCalls()).toBe(0);
    expect(db.attempts.size).toBe(0);
  });

  it("returns wrong_account when a different Microsoft account reconnects a bound connection", async () => {
    await connectWeb();
    ms.validRefresh.clear();
    await expect(listOutlookCalendarsForCaller(caller(OWNER), options)).rejects.toThrow("reconnect_required");
    expect(db.connections.get(key(OWNER, "outlook_calendar"))!.status).toBe("reconnect_required");
    ms.identity = { tid: WORK_TENANT, sub: "subject-b" };
    expect(await connectWeb()).toContain("=wrong_account");
    expect(db.connections.get(key(OWNER, "outlook_calendar"))).toMatchObject({ status: "reconnect_required",
      account_digest: connectorAccountDigest("outlook_calendar", [OUTLOOK_PERSONAL_TENANT_ID, "subject-a"]) });
    // The same tenant but a different subject is also a different account.
    ms.identity = { tid: OUTLOOK_PERSONAL_TENANT_ID, sub: "subject-c" };
    expect(await connectWeb()).toContain("=wrong_account");
    ms.identity = { tid: OUTLOOK_PERSONAL_TENANT_ID, sub: "subject-a" };
    expect(await connectWeb()).toContain("=connected");
  });
});

describe("desktop completion", () => {
  async function startDesktop(owner = OWNER) {
    const { url } = await startOutlookCalendarConnection(caller(owner), { target: "desktop", clientState: CLIENT_STATE });
    return new URL(url).searchParams.get("state")!;
  }

  it("forwards the code to the app without consuming the attempt and completes only for the initiating session", async () => {
    const state = await startDesktop();
    const deepLink = new URL(await finish({ state, code: "desktop-code", cookieUser: null }));
    expect(deepLink.protocol + deepLink.host + deepLink.pathname).toBe("cadence:outlook-calendar/callback");
    expect(Object.fromEntries(deepLink.searchParams)).toEqual({ state, code: "desktop-code" });
    expect(db.attempts.size).toBe(1);
    expect(tokenCalls()).toBe(0);
    expect(await complete({ state, code: "desktop-code" })).toMatchObject({ status: "connected", result: "connected", generation: 1 });
    await expect(complete({ state, code: "desktop-code" })).rejects.toThrow("expired_attempt");
  });

  it("does not let an attacker-started attempt link a victim's Microsoft account, or accept the wrong Keychain state", async () => {
    const attackerState = await startDesktop(ATTACKER);
    await expect(complete({ state: attackerState, code: "victim-code" })).rejects.toThrow("expired_attempt");
    const state = await startDesktop();
    await expect(complete({ state, clientState: `${CLIENT_STATE}x`, code: "c" })).rejects.toThrow("expired_attempt");
    const sameLength = await startDesktop();
    await expect(complete({ state: sameLength, clientState: `${CLIENT_STATE.slice(0, -1)}0`, code: "c" })).rejects.toThrow("expired_attempt");
    expect(tokenCalls()).toBe(0);
    expect(db.credentials.size).toBe(0);
  });

  it("refuses web state on the desktop path and desktop state on the web path", async () => {
    const webState = await startWeb();
    await expect(complete({ state: webState, code: "c" })).rejects.toThrow("invalid_request");
    const desktopState = await startDesktop();
    // Changing the target marker changes the hash, so no attempt is found.
    const swapped = `w${desktopState.slice(1)}`;
    expect(await finish({ state: swapped, code: "c" })).toContain("=expired_attempt");
  });

  it("forwards consent denial as a fixed result and clears the attempt on completion", async () => {
    const state = await startDesktop();
    const location = await finish({ state, code: null, error: "access_denied", errorDescription: "AADSTS90095", cookieUser: null });
    expect(new URL(location).searchParams.get("result")).toBe("admin_approval_required");
    expect(await complete({ state, result: "admin_approval_required" })).toMatchObject({ result: "admin_approval_required", status: "disconnected" });
    expect(db.attempts.size).toBe(0);
  });
});

describe("reads, rotation, and fences", () => {
  async function connectAndSelect() {
    await connectWeb();
    await updateOutlookCalendarPreferences(caller(OWNER), { selectedSourceIds: ["calendar-1"], hiddenSourceIds: [], visible: true, showAllDay: true }, options);
  }

  it("rotates a replacement refresh token inside the live generation", async () => {
    await connectWeb();
    ms.rotateTo = "refresh-rotated";
    await listOutlookCalendarsForCaller(caller(OWNER), options);
    await listOutlookCalendarsForCaller(caller(OWNER), options);
    const refreshes = ms.calls.filter((call) => call.body?.get("grant_type") === "refresh_token").map((call) => call.body!.get("refresh_token"));
    expect(refreshes).toEqual(["refresh-subject-a", "refresh-rotated"]);
    expect(db.connections.get(key(OWNER, "outlook_calendar"))!.generation).toBe(1);
  });

  it("returns a validated 1.1.0 snapshot for the saved selection and sends the token only to Graph", async () => {
    await connectAndSelect();
    const snapshot = await getOutlookCalendarEvents(caller(OWNER), "2026-11-01", "2026-11-03", options);
    expect(snapshot).toMatchObject({ schemaVersion: "1.1.0", source: "outlook_calendar", accountId: OWNER, connectionGeneration: 1, completeness: "complete",
      requestedRange: { selectedCalendarIds: ["calendar-1"], timezone: "America/New_York" } });
    expect(snapshot.events.map((event) => event.id)).toEqual(["outlook_calendar/calendar-1/evt-1"]);
    for (const call of ms.calls.filter((entry) => entry.auth)) expect(call.url.origin).toBe("https://graph.microsoft.com");
  });

  it("selects event locations only for a travel read (Ticket 283)", async () => {
    await connectAndSelect();
    const selects = () => ms.calls.filter((call) => call.url.pathname.endsWith("/calendarView")).map((call) => call.url.searchParams.get("$select")!.split(","));
    await getOutlookCalendarEvents(caller(OWNER), "2026-11-01", "2026-11-03", options);
    expect(selects().at(-1)).not.toContain("location");
    const snapshot = await getOutlookCalendarEvents(caller(OWNER), "2026-11-01", "2026-11-03", { ...options, includeLocation: true });
    expect(selects().at(-1)).toEqual(expect.arrayContaining(["location", "isOnlineMeeting"]));
    expect(snapshot.events[0]).toMatchObject({ location: "", fieldAvailability: { location: "not_provided" } });
  });

  it("validates the range and selection before provider reads", async () => {
    await connectWeb();
    const before = ms.calls.length;
    await expect(getOutlookCalendarEvents(caller(OWNER), "2026-11-02", "2026-11-03", options)).rejects.toThrow("invalid_request");
    await expect(getOutlookCalendarEvents(caller(OWNER), "2026-11-01", "2026-12-02", options)).rejects.toThrow("invalid_request");
    await expect(getOutlookCalendarEvents(caller(OWNER), "2026-11-1", "2026-11-03", options)).rejects.toThrow("invalid_request");
    expect(ms.calls.length).toBe(before);
    await expect(getOutlookCalendarEvents(caller(OWNER), "2026-11-01", "2026-11-03", options)).rejects.toThrow("invalid_request");
  });

  it("fences a read whose connection changed in flight or whose expected generation is stale", async () => {
    await connectAndSelect();
    await expect(readDay({ expectedConnectionGeneration: 9 })).rejects.toThrow("connection_changed");
    ms.onView = () => { const pref = db.preferences.get(key(OWNER, "outlook_calendar"))!; pref.selection_revision += 1; };
    await expect(readDay()).rejects.toThrow("connection_changed");
  });

  it("marks only Outlook reconnect_required on a revoked grant or Graph 401", async () => {
    await connectAndSelect();
    db.connections.set(key(OWNER, "hevy"), { user_id: OWNER, provider: "hevy", account_digest: "a".repeat(64), attempt_hash: null, generation: 3, status: "connected" });
    ms.graph = (url) => url.pathname === "/v1.0/me/calendars" ? Response.json({ value: [{ id: "calendar-1", name: "Personal" }] }) : new Response("{}", { status: 401 });
    await expect(readDay()).rejects.toThrow("reconnect_required");
    expect(db.connections.get(key(OWNER, "outlook_calendar"))!.status).toBe("reconnect_required");
    expect(db.credentials.has(key(OWNER, "outlook_calendar"))).toBe(false);
    expect(db.connections.get(key(OWNER, "hevy"))).toMatchObject({ status: "connected", generation: 3 });
  });

  it("moves an existing Calendars.ReadBasic-only connection to reconnect_required on its next read without a Graph call", async () => {
    await connectAndSelect();
    ms.refreshScope = "https://graph.microsoft.com/Calendars.ReadBasic offline_access";
    const graphCalls = () => ms.calls.filter((call) => call.url.hostname === "graph.microsoft.com").length;
    const before = graphCalls();
    await expect(readDay()).rejects.toThrow("reconnect_required");
    expect(graphCalls()).toBe(before);
    expect(db.connections.get(key(OWNER, "outlook_calendar"))!.status).toBe("reconnect_required");
    expect(db.credentials.has(key(OWNER, "outlook_calendar"))).toBe(false);
    await expect(listOutlookCalendarsForCaller(caller(OWNER), options)).rejects.toThrow("reconnect_required");
  });

  it("spends one 25-second deadline across token refresh, listing, and calendar reads", async () => {
    await connectAndSelect();
    ms.stepMs = 13_000;
    const before = ms.calls.length;
    await expect(readDay()).rejects.toThrow("timeout");
    // Refresh (0-13 s) and listing (13-26 s) run; calendarView never starts.
    expect(ms.calls.slice(before).map((call) => call.url.pathname)).toEqual(["/common/oauth2/v2.0/token", "/v1.0/me/calendars"]);
  });

  it("ends an unresponsive refresh at the deadline and discards a refresh that completes late", async () => {
    await connectAndSelect();
    const original = fetcher.getMockImplementation()!;
    fetcher.mockImplementation(async (input, init) => new URL(input.toString()).hostname === "login.microsoftonline.com" ? new Promise<Response>(() => undefined) : original(input, init));
    const started = Date.now();
    await expect(readDay({ deadlineMs: 50 })).rejects.toThrow("timeout");
    expect(Date.now() - started).toBeLessThan(2_000);
    fetcher.mockImplementation(original);
    // The refresh returns a rotated token, but only after the 25 s deadline: no Graph call and no rotation.
    ms.rotateTo = "refresh-late"; ms.stepMs = 26_000;
    const before = ms.calls.length;
    const sealed = db.credentials.get(key(OWNER, "outlook_calendar"))!.sealed_credential;
    await expect(readDay()).rejects.toThrow("timeout");
    expect(ms.calls.slice(before).map((call) => call.url.hostname)).toEqual(["login.microsoftonline.com"]);
    expect(db.credentials.get(key(OWNER, "outlook_calendar"))!.sealed_credential).toBe(sealed);
  });

  it("saves only readable selections with an exact body", async () => {
    await connectWeb();
    const bad = [
      { selectedSourceIds: ["missing"], hiddenSourceIds: [], visible: true, showAllDay: true },
      { selectedSourceIds: ["calendar-1"], hiddenSourceIds: ["calendar-2"], visible: true, showAllDay: true },
      { selectedSourceIds: ["calendar-1", "calendar-1"], hiddenSourceIds: [], visible: true, showAllDay: true },
      { selectedSourceIds: ["calendar-1"], hiddenSourceIds: [], visible: true, showAllDay: true, extra: true },
      { selectedCalendarIds: ["calendar-1"], hiddenCalendarIds: [], visible: true, showAllDay: true },
    ];
    for (const body of bad) await expect(updateOutlookCalendarPreferences(caller(OWNER), body, options)).rejects.toThrow("invalid_request");
    const view = await updateOutlookCalendarPreferences(caller(OWNER), { selectedSourceIds: ["calendar-2", "calendar-1"], hiddenSourceIds: ["calendar-2"], visible: false, showAllDay: true }, options);
    expect(view.preferences).toEqual({ selectedSourceIds: ["calendar-2", "calendar-1"], hiddenSourceIds: ["calendar-2"], visible: false, showAllDay: true });
  });

  it("cannot restore a selection after disconnect wins the write race", async () => {
    await connectAndSelect();
    const original = connectorRepo.saveConnectorPreferences;
    vi.spyOn(connectorRepo, "saveConnectorPreferences").mockImplementationOnce(async (...args) => {
      await disconnectOutlookCalendar(caller(OWNER));
      return original(...args);
    });
    await expect(updateOutlookCalendarPreferences(caller(OWNER), { selectedSourceIds: ["calendar-2"], hiddenSourceIds: [], visible: true, showAllDay: true }, options))
      .rejects.toMatchObject({ code: "connection_changed" });
    expect(db.preferences.get(key(OWNER, "outlook_calendar"))!.selected_source_ids).toEqual([]);
  });

  it.each(["credential", "final fence"] as const)("bounds a stalled %s read and discards late completion", async (stage) => {
    await connectAndSelect();
    ms.calls = [];
    await expectStalledReadDiscarded({ stage, stall: () => stallConnectorRepoRead(stage), callCount: () => ms.calls.length, fenceCalls: 3,
      read: () => readDay({ deadlineMs: 20 }) });
  });
});

describe("disconnect and routes", () => {
  it("deletes the credential, fences reads, and returns the Microsoft removal instruction without claiming revocation", async () => {
    await connectWeb();
    const before = ms.calls.length;
    const view = await disconnectOutlookCalendar(caller(OWNER));
    expect(view).toMatchObject({ status: "disconnected", revocation: "microsoft_account_permissions", generation: 2 });
    expect(view).not.toHaveProperty("revoked");
    expect(ms.calls.length).toBe(before);
    expect(db.credentials.size).toBe(0);
    await expect(listOutlookCalendarsForCaller(caller(OWNER), options)).rejects.toThrow("not_connected");
  });

  it("serves stable error codes only and binds desktop completion to the bearer session", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => fetcher(input instanceof Request ? input.url : input, init));
    await connectWeb();
    ms.validRefresh.clear();
    const events = await eventsRoute.GET(new Request(`${ORIGIN}/api/outlook-calendar/events?start=2020-01-01&end=2020-01-01`, { headers: { authorization: `Bearer ${OWNER}` } }));
    // The route uses the system clock, so a fixed date that is never today is rejected before the token endpoint.
    expect(events.status).toBe(400);
    expect(await events.json()).toEqual({ error: "invalid_request" });

    const started = await connectionRoute.POST(new Request(`${ORIGIN}/api/outlook-calendar/connection`, { method: "POST", headers: { authorization: `Bearer ${ATTACKER}` },
      body: JSON.stringify({ target: "desktop", clientState: CLIENT_STATE }) }));
    const state = new URL((await started.json()).url).searchParams.get("state");
    const hijack = await connectionRoute.PUT(new Request(`${ORIGIN}/api/outlook-calendar/connection`, { method: "PUT", headers: { authorization: `Bearer ${OWNER}` },
      body: JSON.stringify({ state, clientState: CLIENT_STATE, code: "victim-code" }) }));
    expect(hijack.status).toBe(409);
    expect(await hijack.text()).toBe(JSON.stringify({ error: "expired_attempt" }));
    expect(hijack.headers.get("cache-control")).toBe("no-store");
    const unauthenticated = await connectionRoute.GET(new Request(`${ORIGIN}/api/outlook-calendar/connection`));
    expect(unauthenticated.status).toBe(401);
  });

  it("redirects the browser callback with fixed results and never echoes provider text", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => fetcher(input instanceof Request ? input.url : input, init));
    // The route uses the system clock, so the synthetic ID token must be current.
    ms.time = Date.now();
    const state = await startWeb();
    mocks.cookieUser = { id: OWNER };
    const ok = await callbackRoute.GET(new Request(`${ORIGIN}/auth/outlook-calendar/callback?state=${state}&code=code-1`));
    expect(ok.status).toBe(302);
    expect(ok.headers.get("location")).toBe(`${ORIGIN}/settings?outlook_calendar=connected`);
    expect(ok.headers.get("referrer-policy")).toBe("no-referrer");
    const denied = await callbackRoute.GET(new Request(`${ORIGIN}/auth/outlook-calendar/callback?state=${await startWeb()}&error=access_denied&error_description=${encodeURIComponent("<script>x</script>")}`));
    expect(denied.headers.get("location")).toBe(`${ORIGIN}/settings?outlook_calendar=cancelled`);
    vi.stubEnv("OUTLOOK_CALENDAR_CLIENT_ID", "");
    const unconfigured = await callbackRoute.GET(new Request(`${ORIGIN}/auth/outlook-calendar/callback?state=${state}&code=x`));
    expect(unconfigured.status).toBe(400);
    expect(await unconfigured.text()).not.toContain("script");
  });
});
