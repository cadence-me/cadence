// @vitest-environment jsdom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import type { SupabaseClient } from "@supabase/supabase-js";
import { Temporal } from "@js-temporal/polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateRecordedActivitySnapshot } from "@cadence/core/services/recorded-activity-validation";
import { validateExternalEventSnapshot } from "@cadence/core/services/external-event-validation";
import { useDesktopConnectors, type DesktopConnectorsResult } from "../apps/desktop/src/calendar/use-connectors";
import { DesktopCalendarCache } from "../apps/desktop/src/calendar/cache";
import { DesktopAiCalendarConnection, DesktopCalendarConnection } from "../apps/desktop/src/calendar/google-calendar";
import { DesktopCalendarCoordinator } from "../apps/desktop/src/calendar/coordinator";
import { useDesktopGoogleCalendar, type DesktopGoogleCalendarHookResult } from "../apps/desktop/src/calendar/use-google-calendar";
import { hevyScopeKey } from "../apps/desktop/src/calendar/hevy";
import { OUTLOOK_ATTEMPT_KEY } from "../apps/desktop/src/calendar/outlook-calendar";
import { icloudScopeKey } from "../apps/desktop/src/calendar/icloud-calendar";
import icloudFixture from "./fixtures/external-event-snapshot.icloud.valid.json";
import hevyFixture from "./fixtures/recorded-activity-snapshot.valid.json";
import googleFixture from "./fixtures/external-event-snapshot.valid.json";

// Ticket 238 desktop connector hook: offline freshness from the per-source cache,
// account-switch cleanup, and the Outlook deep link with Keychain correlation.
// The Google Calendar hook shares the same broker mock (request for connectors,
// connection and updatePreferences for Google).

const transport = vi.hoisted(() => ({ request: vi.fn(), connection: vi.fn(), updatePreferences: vi.fn() }));
vi.mock("../apps/desktop/src/calendar/google-calendar", async (importOriginal) => ({
  ...await importOriginal<object>(), createDesktopCalendarBroker: () => transport,
}));
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => native);
const deepLink = vi.hoisted(() => ({ onOpenUrl: vi.fn<(handler: (urls: string[]) => void) => Promise<() => void>>(async () => () => undefined), getCurrent: vi.fn(async () => [] as string[]) }));
vi.mock("@tauri-apps/plugin-deep-link", () => deepLink);

const hevyBase = validateRecordedActivitySnapshot(hevyFixture, { now: Temporal.Instant.from("2026-11-01T15:00:00Z") });
const hevyToday = { ...hevyBase, requestedRange: { startLocalDate: "2026-11-01", endLocalDate: "2026-11-01", timezone: "America/New_York" },
  activities: hevyBase.activities.filter((activity) => activity.localStartDate === "2026-11-01") };
const view = (provider: string, accountId = "account-1", status = "connected") => ({ accountId, provider, status, generation: provider === "hevy" ? 1 : 2, selectionRevision: 0,
  preferences: { selectedSourceIds: provider === "hevy" ? [] : ["calendar-1"], hiddenSourceIds: [], visible: true, showAllDay: true } });

let rows: Map<string, { accountId: string; scopeKey: string; snapshotJson: string }>;
let secrets: Map<string, string>;
let root: Root;
let container: HTMLDivElement;
let current!: DesktopConnectorsResult;

const client = {} as SupabaseClient;
function Probe({ accountId }: { accountId: string | null }) {
  const result = useDesktopConnectors({ client, accountId, timezone: "America/New_York",
    todayLocalDate: "2026-11-01", lastLocalDate: "2026-11-03", enabled: accountId !== null, screen: "timeline" });
  useEffect(() => { publish(result); });
  return null;
}
function publish(result: DesktopConnectorsResult) { current = result; }

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-01T15:05:00Z"));
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  rows = new Map(); secrets = new Map();
  native.invoke.mockClear();
  native.invoke.mockImplementation(async (command: string, args: Record<string, unknown> = {}) => {
    const provider = args.provider as string;
    if (command === "connector_cache_read_current") { const row = rows.get(provider); return row && row.accountId === args.accountId ? row : null; }
    if (command === "connector_cache_read") { const row = rows.get(provider); return row && row.accountId === args.accountId && row.scopeKey === args.scopeKey ? row.snapshotJson : null; }
    if (command === "connector_cache_begin") return undefined;
    if (command === "connector_cache_replace") { rows.set(provider, { accountId: args.accountId as string, scopeKey: args.scopeKey as string, snapshotJson: args.snapshotJson as string }); return undefined; }
    if (command === "connector_cache_clear") { if (provider) rows.delete(provider); else rows.clear(); return undefined; }
    if (command === "auth_secret_get") return secrets.get(args.name as string) ?? null;
    if (command === "auth_secret_set") { secrets.set(args.name as string, args.value as string); return undefined; }
    if (command === "auth_secret_remove") { secrets.delete(args.name as string); return undefined; }
    throw new Error(`unexpected ${command}`);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  transport.request.mockReset(); transport.connection.mockReset(); transport.updatePreferences.mockReset();
});

describe("useDesktopConnectors", () => {
  it("shows saved Hevy workouts offline, labeled, while Outlook fails separately", async () => {
    rows.set("hevy", { accountId: "account-1", scopeKey: hevyScopeKey(view("hevy") as never, "2026-11-01", "America/New_York"), snapshotJson: JSON.stringify(hevyToday) });
    transport.request.mockRejectedValue(Object.assign(new Error("offline"), { code: "provider_unavailable" }));
    await act(() => root.render(<Probe accountId="account-1" />));
    await vi.waitFor(() => expect(current.hevy.state).toBe("error"));
    expect(current.hevy.day?.items).toHaveLength(1);
    expect(current.hevy.day?.state).toBe("stale");
    expect(current.outlook).toMatchObject({ state: "error", error: "provider_unavailable", snapshot: null });
    expect(rows.has("hevy")).toBe(true);
  });

  it("clears both source caches and the pending Outlook attempt on account switch and ignores late results", async () => {
    let release!: (value: unknown) => void;
    transport.request.mockImplementation(async (path: string) => {
      if (path === "/api/hevy/connection") return view("hevy");
      if (path.startsWith("/api/hevy/activities")) return new Promise((resolve) => { release = resolve; });
      if (path === "/api/outlook-calendar/connection") return view("outlook_calendar", "account-1", "disconnected");
      throw Object.assign(new Error("unexpected"), { code: "provider_unavailable" });
    });
    secrets.set(OUTLOOK_ATTEMPT_KEY, "{}");
    rows.set("outlook_calendar", { accountId: "account-1", scopeKey: "[]", snapshotJson: "{}" });
    await act(() => root.render(<Probe accountId="account-1" />));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await act(() => root.render(<Probe accountId="account-2" />));
    await vi.waitFor(() => expect(native.invoke).toHaveBeenCalledWith("auth_secret_remove", { name: OUTLOOK_ATTEMPT_KEY }));
    expect(native.invoke).toHaveBeenCalledWith("connector_cache_clear", { provider: "hevy" });
    expect(native.invoke).toHaveBeenCalledWith("connector_cache_clear", { provider: "outlook_calendar" });
    expect(native.invoke).toHaveBeenCalledWith("connector_cache_clear", { provider: "icloud_calendar" });
    expect(secrets.has(OUTLOOK_ATTEMPT_KEY)).toBe(false);
    await act(async () => { release(hevyToday); });
    expect(rows.has("hevy")).toBe(false);
    expect(current.hevy.day).toBeNull();
  });

  it("completes an app-started Outlook deep link and ignores a foreign one", async () => {
    transport.request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/api/outlook-calendar/connection" && init?.method === "PUT") return { ...view("outlook_calendar"), result: "connected" };
      if (path.endsWith("/connection")) return view(path.includes("hevy") ? "hevy" : "outlook_calendar", "account-1", "disconnected");
      throw Object.assign(new Error("unexpected"), { code: "provider_unavailable" });
    });
    const state = `d${"A".repeat(43)}`;
    const clientState = "c".repeat(43);
    secrets.set(OUTLOOK_ATTEMPT_KEY, JSON.stringify({ accountId: "account-1", state, clientState, createdAt: Date.now() - 1_000 }));
    await act(() => root.render(<Probe accountId="account-1" />));
    await vi.waitFor(() => expect(deepLink.onOpenUrl).toHaveBeenCalled());
    const handler = deepLink.onOpenUrl.mock.lastCall![0];
    await act(async () => { handler([`cadence://outlook-calendar/callback?state=d${"B".repeat(43)}&code=foreign`]); });
    expect(transport.request).not.toHaveBeenCalledWith("/api/outlook-calendar/connection", expect.objectContaining({ method: "PUT" }));
    expect(current.panelVersion).toBe(0);
    await act(async () => { handler([`cadence://outlook-calendar/callback?state=${state}&code=auth-code`]); });
    await vi.waitFor(() => expect(current.outlookMessage).toBe("Outlook Calendar connected. Choose the calendars Cadence can show."), { timeout: 5_000 });
    expect(transport.request).toHaveBeenCalledWith("/api/outlook-calendar/connection", { method: "PUT", body: JSON.stringify({ state, clientState, code: "auth-code" }) });
    expect(secrets.has(OUTLOOK_ATTEMPT_KEY)).toBe(false);
    expect(current.panelVersion).toBe(1);
  });

  it("requires a linked account in local mode", async () => {
    await act(() => root.render(<Probe accountId={null} />));
    expect(current).toMatchObject({ outlookCoordinator: null, icloudCoordinator: null, hevyCoordinator: null, unavailableReason: "local" });
    expect(transport.request).not.toHaveBeenCalled();
  });
});


describe("desktop iCloud source", () => {
  const range = { startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" };
  it("restores an offline snapshot with saved display choices and never requests login values", async () => {
    const connection = { ...view("icloud_calendar"), preferences: { ...view("icloud_calendar").preferences, hiddenSourceIds: ["calendar-1"], showAllDay: false } };
    rows.set("icloud_calendar", { accountId: "account-1", scopeKey: icloudScopeKey(connection as never, range), snapshotJson: JSON.stringify(icloudFixture) });
    transport.request.mockRejectedValue(Object.assign(new Error("offline"), { code: "provider_unavailable" }));
    await act(() => root.render(<Probe accountId="account-1" />));
    await vi.waitFor(() => expect(current.icloud.state).toBe("error"));
    expect(current.icloud.snapshot?.source).toBe("icloud_calendar");
    expect(current.icloud.hiddenCalendarIds).toEqual(["calendar-1"]);
    expect(current.icloud.showAllDay).toBe(false);
    expect(current.icloud.error).toBe("provider_unavailable");
    expect(secrets.size).toBe(0);
    await act(() => root.render(<Probe accountId="account-2" />));
    expect(current.icloud.snapshot).toBeNull();
    await vi.waitFor(() => expect(rows.has("icloud_calendar")).toBe(false));
  });

  it("keeps a failed connection refresh stale through later cache hits", async () => {
    const snapshot = { ...icloudFixture, fetchedAt: "2026-11-01T15:00:00Z" };
    rows.set("icloud_calendar", { accountId: "account-1", scopeKey: icloudScopeKey(view("icloud_calendar") as never, range), snapshotJson: JSON.stringify(snapshot) });
    let unavailable = true;
    const events = vi.fn(() => snapshot);
    transport.request.mockImplementation(async (path: string) => {
      if (path === "/api/icloud-calendar/connection" && !unavailable) return view("icloud_calendar");
      if (path.startsWith("/api/icloud-calendar/events")) return events();
      throw Object.assign(new Error("offline"), { code: "provider_unavailable" });
    });
    await act(() => root.render(<Probe accountId="account-1" />));
    await vi.waitFor(() => expect(current.icloud.state).toBe("error"));
    unavailable = false;
    await act(async () => { await current.refresh("visible"); });
    expect(current.icloud).toMatchObject({ state: "error", error: "provider_unavailable" });
    expect(current.icloud.snapshot?.events).toEqual(icloudFixture.events);
    expect(events).not.toHaveBeenCalled();
    await act(async () => { await current.refresh("manual"); });
    expect(current.icloud).toMatchObject({ state: "ready", error: null });
    expect(events).toHaveBeenCalledTimes(1);
    // Ticket 283: the Mac asks for locations too, so iCloud events route like Google ones.
    expect(transport.request.mock.calls.map(([path]) => String(path)).find((path) => path.startsWith("/api/icloud-calendar/events"))).toContain("fields=location");
  });

  it("drops cached iCloud context after permission withdrawal without clearing Hevy", async () => {
    rows.set("icloud_calendar", { accountId: "account-1", scopeKey: icloudScopeKey(view("icloud_calendar") as never, range), snapshotJson: JSON.stringify(icloudFixture) });
    transport.request.mockImplementation(async (path: string) => {
      if (path === "/api/icloud-calendar/connection") return view("icloud_calendar");
      throw Object.assign(new Error("denied"), { code: path.includes("icloud") ? "permission_denied" : "provider_unavailable" });
    });
    await act(() => root.render(<Probe accountId="account-1" />));
    await vi.waitFor(() => expect(current.icloud).toMatchObject({ state: "error", error: "permission_denied", snapshot: null }));
    expect(rows.has("icloud_calendar")).toBe(false);
    expect(native.invoke).not.toHaveBeenCalledWith("connector_cache_clear", { provider: "hevy" });
  });

  it("posts credentials once, clears source cache, and keeps them out of native calls", async () => {
    transport.request.mockImplementation(async (path: string) => {
      if (path === "/api/icloud-calendar/connection") return view("icloud_calendar", "account-1", "disconnected");
      throw Object.assign(new Error("offline"), { code: "provider_unavailable" });
    });
    await act(() => root.render(<Probe accountId="account-1" />));
    await act(async () => { await current.icloudCoordinator!.connect("synthetic@example.invalid", "abcd-efgh-ijkl-mnop"); });
    expect(transport.request).toHaveBeenCalledWith("/api/icloud-calendar/connection", { method: "POST", body: JSON.stringify({ appleId: "synthetic@example.invalid", appPassword: "abcd-efgh-ijkl-mnop" }) });
    expect(JSON.stringify(native.invoke.mock.calls)).not.toContain("abcd-efgh-ijkl-mnop");
    expect(JSON.stringify([...rows.values()])).not.toContain("synthetic@example.invalid");
  });
});

describe("desktop Google Calendar hook", () => {
  const snapshot = validateExternalEventSnapshot(googleFixture);
  const preferences = { selectedCalendarIds: [...snapshot.requestedRange.selectedCalendarIds], hiddenCalendarIds: [], visible: true, showAllDay: true };
  const googleView = { accountId: snapshot.accountId, status: "connected" as const, generation: snapshot.connectionGeneration, selectionRevision: 1, preferences };
  const result = (value: typeof snapshot) => ({ snapshot: value, source: "network" as const, stale: false, refreshError: null });
  let google!: DesktopGoogleCalendarHookResult;
  let refresh: ReturnType<typeof spyRefresh>;
  const spyRefresh = () => vi.spyOn(DesktopCalendarCoordinator.prototype, "refresh");
  function GoogleProbe({ value = snapshot, screen = "settings" }: { value?: typeof snapshot; screen?: "timeline" | "settings" }) {
    const hook = useDesktopGoogleCalendar({ client, accountId: value.accountId, timezone: value.requestedRange.timezone,
      range: value.requestedRange, enabled: true, screen });
    useEffect(() => { publishGoogle(hook); });
    return null;
  }
  function publishGoogle(hook: DesktopGoogleCalendarHookResult) { google = hook; }
  beforeEach(() => {
    vi.useRealTimers();
    transport.connection.mockResolvedValue(googleView);
    transport.updatePreferences.mockResolvedValue(googleView);
    vi.spyOn(DesktopCalendarCache.prototype, "readCurrent").mockResolvedValue(null);
    vi.spyOn(DesktopCalendarCache.prototype, "clear").mockResolvedValue(undefined);
    refresh = spyRefresh().mockResolvedValue(result(snapshot));
  });

  it("publishes manual Settings refresh and refreshes again when Timeline opens", async () => {
    await act(() => root.render(<GoogleProbe screen="settings" />));
    expect(google.snapshot).toEqual(snapshot);
    let finishCallback!: (value: Awaited<ReturnType<DesktopCalendarConnection["complete"]>>) => void;
    let failCallback!: (error: Error) => void;
    vi.spyOn(DesktopCalendarConnection.prototype, "complete").mockImplementation(() => new Promise((resolve, reject) => {
      finishCallback = resolve;
      failCallback = reject;
    }));
    await act(async () => { deepLink.onOpenUrl.mock.lastCall![0](["cadence://calendar/callback?state=opaque&result=same_account_required"]); });
    await act(async () => { await google.refresh("resume"); });
    expect(google.wrongAccount).toBe(false);
    await act(async () => { finishCallback({ result: "same_account_required", connection: googleView }); });
    expect(google.panelVersion).toBe(1);
    expect(google.wrongAccount).toBe(true);
    await act(async () => { await google.coordinator!.savePreferences(preferences); });
    expect(google.snapshot).toBeNull();
    expect(google.wrongAccount).toBe(false);
    await act(async () => { await google.coordinator!.refreshEvents(snapshot.requestedRange); });
    expect(google.snapshot).toEqual(snapshot);
    const calls = refresh.mock.calls.length;
    await act(() => root.render(<GoogleProbe screen="timeline" />));
    expect(refresh.mock.calls.length).toBe(calls + 1);
    expect(refresh.mock.lastCall?.[1]).toBe("open");
    const callsAfterOpen = refresh.mock.calls.length;
    await act(async () => { deepLink.onOpenUrl.mock.lastCall![0](["cadence://calendar/callback?state=expired&result=connected"]); });
    await act(async () => { failCallback(new Error("Cadence rejected an invalid Calendar connection callback.")); });
    expect(google.panelVersion).toBe(2);
    expect(refresh.mock.calls.length).toBe(callsAfterOpen + 1);
    expect(google.error).toBeNull();
  });

  it.each(["account", "range"] as const)("ignores a late Settings callback after a %s change", async (change) => {
    const next = { ...snapshot, ...(change === "account" ? { accountId: "another-account" } : {}),
      requestedRange: { ...snapshot.requestedRange, ...(change === "range" ? { endLocalDate: "2026-11-20" } : {}) } };
    await act(() => root.render(<GoogleProbe value={snapshot} />));
    let releaseOld!: (value: ReturnType<typeof result>) => void;
    refresh.mockImplementationOnce(() => new Promise((resolve) => { releaseOld = resolve; }));
    let manual!: ReturnType<NonNullable<DesktopGoogleCalendarHookResult["coordinator"]>["refreshEvents"]>;
    await act(async () => { manual = google.coordinator!.refreshEvents(snapshot.requestedRange); await Promise.resolve(); });
    let releaseNext!: (value: ReturnType<typeof result>) => void;
    refresh.mockImplementationOnce(() => new Promise((resolve) => { releaseNext = resolve; }));
    transport.connection.mockResolvedValue({ ...googleView, accountId: next.accountId });
    await act(() => root.render(<GoogleProbe value={next} />));
    await act(async () => { releaseOld(result(snapshot)); await manual; });
    await act(async () => { releaseNext(result(next)); await Promise.resolve(); });
    expect(google.snapshot).toEqual(next);
  });

  it("routes purpose=ai_mcp deep-link callbacks to aiCallbackMessage without overwriting Timeline callbackMessage", async () => {
    vi.spyOn(DesktopAiCalendarConnection.prototype, "complete").mockResolvedValue({ result: "connected", connection: googleView });
    const onAiChanged = vi.fn();
    window.addEventListener("cadence:google-calendar-ai-changed", onAiChanged);
    try {
      await act(() => root.render(<GoogleProbe />));
      await act(async () => {
        deepLink.onOpenUrl.mock.lastCall![0](["cadence://calendar/callback?state=ai-state&result=connected&purpose=ai_mcp"]);
      });
      expect(google.aiCallbackMessage).toBe("Google Calendar for AI features is connected.");
      expect(google.callbackMessage).toBeUndefined();
      expect(onAiChanged).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("cadence:google-calendar-ai-changed", onAiChanged);
    }
  });
});
