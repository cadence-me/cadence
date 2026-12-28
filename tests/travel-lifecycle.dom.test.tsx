// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearTravelSession, requestDailyBriefTravel, waitForDailyBriefTravel, travelConclusionsToken, TravelClientError, travelClientErrorFromResponse, resetTravelViewCacheForTest, travelTomorrowStopKey, useTravelContext, type TravelClient, type TravelState, type TravelRoutesInput, type TravelRoutesView } from "@/lib/ui/travel";
import type { NormalizedExternalEvent } from "@cadence/core/types/day-progress";
import { resolveDepartureModel } from "@cadence/core/resolvers/departure.resolver";
import { travelTripMatches } from "@cadence/core/services/travel-refresh-policy";
import type { TravelEvidenceLeg, TravelOccupiedSegment, TravelResolvedLegEvidence } from "@cadence/core/types/travel";

/** 10:00 AM in New York on the Timeline's date, so the refresh plan sees the same day. */
const TEST_NOW = new Date("2026-09-21T14:00:00Z");
const settings = { enabled: true, mode: "walking" as const, baseLocationText: null, navigationPreference: "google_maps" as const,
  routingConsentAt: "2026-09-21T12:00:00Z", onboardingCompletedAt: null, updatedAt: "revision" };
const view = (accountId: string): TravelRoutesView => ({ accountId, mode: "walking", navigationPreference: "google_maps", settingsRevision: "revision",
  expiresAt: new Date(Date.now() + 300_000).toISOString(), evidence: { version: "1.0", journeyRef: accountId,
    legs: [], segments: [], occupiedSpans: [], collisions: [], completeTrip: false, finalAvailabilityAt: null } });
/** A view with one outbound trip, which leaves from the device, so movement has a trip to refresh. */
const movingView = (accountId: string): TravelRoutesView => {
  const now = new Date().toISOString();
  const leg = { id: `out-${Date.now()}`, role: "outbound" as const, journeyRef: accountId, originCommitmentRef: null, destinationCommitmentRef: "dentist",
    mode: "walking" as const, readyAt: now, provenance: { originRef: "device", originSource: "device", originRevision: now, destinationRef: "dentist",
      destinationSource: "calendar", destinationRevision: "r1", grantRevision: "revision" } as TravelEvidenceLeg["provenance"] };
  const estimate = { durationSeconds: 1200, departureAt: "2026-09-21T23:00:00Z", arrivalAt: "2026-09-21T23:20:00Z", warnings: [], fallback: false,
    attribution: "Google", observedAt: now, expiresAt: new Date(Date.now() + 300_000).toISOString() };
  return { ...view(accountId), evidence: { ...view(accountId).evidence!, legs: [{ leg, state: "current", estimate, reason: null }] } };
};
const capture = vi.fn<(state: TravelState) => void>();
const latest = () => capture.mock.lastCall![0];
function Probe({ client, accountId = "account-a", sourceKey = "source", localDate = "2026-09-21", sourceReady }: { client: TravelClient; accountId?: string; sourceKey?: string; localDate?: string; sourceReady?: boolean }) {
  const state = useTravelContext({ enabled: true, accountId, sourceKey, localDate, client, timezone: "America/New_York", sourceReady });
  capture(state);
  return <p>{state.view?.evidence?.journeyRef ?? state.message ?? "empty"}</p>;
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tick = () => advance(350);
const advanceTo = (at: string) => advance(Date.parse(at) - Date.now());
const setHidden = (value: boolean) => Object.defineProperty(document, "hidden", { configurable: true, value });
const focusAndWait = (ms = 350) => act(async () => { window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(ms); });
const travelChanged = () => window.dispatchEvent(new Event("cadence:travel-changed"));
/** Fake timers at `now`, a focused visible window, and React's act environment. Returns the focus spy. */
function stage(now: Date = TEST_NOW) {
  vi.useFakeTimers({ now });
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  setHidden(false);
  return focus;
}
const makeClient = (routes: TravelClient["routes"], extra: Partial<TravelClient> = {}, value: Awaited<ReturnType<TravelClient["settings"]["load"]>> = settings): TravelClient => ({
  settings: { load: async () => value, save: async () => value }, configured: async () => true, readLocation: async () => ({ state: "denied" as const }), routes, ...extra });
/** A routes call that stays pending until the test settles it; `resolvers` holds one resolver per call. */
function deferredRoutes() {
  const resolvers: ((value: TravelRoutesView) => void)[] = [];
  const routes = vi.fn(() => new Promise<TravelRoutesView>((resolve) => { resolvers.push(resolve); }));
  return { routes, resolvers, resolve: (value: TravelRoutesView, index = resolvers.length - 1) => act(async () => { resolvers[index]!(value); await vi.advanceTimersByTimeAsync(0); }) };
}
const cleanups: (() => Promise<void>)[] = [];
/**
 * One host element. `open` mounts a fresh root and waits a tick, `close` unmounts it, `done` also
 * removes the host. `done` runs after each test unless the test already called it.
 */
function surface(node: () => ReactNode) {
  const host = document.createElement("div"); document.body.append(host);
  let root = createRoot(host);
  let finished = false;
  const render = (next: ReactNode = node()) => act(() => root.render(next));
  const close = () => act(() => root.unmount());
  const done = async () => { if (finished) return; finished = true; await close(); host.remove(); };
  cleanups.push(done);
  return { host, render, close, done, open: async (next?: ReactNode) => { root = createRoot(host); await render(next); await tick(); } };
}
beforeEach(() => { resetTravelViewCacheForTest(); });
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.useRealTimers(); vi.restoreAllMocks(); });
it("gates device reads, shows provider review, and rejects late account responses", async () => {
  const focused = stage();
  const configured = vi.fn(async () => false);
  const readLocation = vi.fn(async () => ({ state: "denied" as const }));
  let resolveOld!: (value: TravelRoutesView) => void;
  const routes = vi.fn().mockImplementationOnce(() => new Promise<TravelRoutesView>((resolve) => { resolveOld = resolve; }))
    .mockImplementation(async () => view("account-b"));
  const client = makeClient(routes, { configured, readLocation });
  const ui = surface(() => <Probe client={client} />);
  const { host } = ui;
  await ui.render();
  await act(async () => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(350); });
  expect(configured).toHaveBeenCalledTimes(1);
  expect(readLocation).not.toHaveBeenCalled();
  expect(host.textContent).toContain("provider review");
  configured.mockResolvedValue(true);
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  expect(readLocation).toHaveBeenCalledWith(false);
  await ui.render(<Probe client={client} accountId="account-b" />);
  await act(async () => { resolveOld(view("account-a")); await vi.advanceTimersByTimeAsync(350); });
  expect(host.textContent).toBe("account-b");
  await ui.render(<Probe client={client} accountId="account-b" sourceKey="changed" />);
  // Ticket 268: a changed source keeps today's last view, marked, until its response arrives.
  expect(host.textContent).toBe("account-b");
  expect(latest().stale).toBe(true);
  await tick();
  expect(host.textContent).toBe("account-b");
  await act(() => window.dispatchEvent(new Event("offline")));
  expect(host.textContent).toBe("account-b");
  focused.mockReturnValue(false);
  const readsBeforeBlur = readLocation.mock.calls.length;
  await ui.render(<Probe client={client} accountId="account-b" sourceKey="background-change" />);
  await tick();
  expect(readLocation).toHaveBeenCalledTimes(readsBeforeBlur);
});

async function mount(routes: TravelClient["routes"]) {
  stage();
  const client = makeClient(routes);
  let sourceKey = "source";
  const ui = surface(() => <Probe client={client} sourceKey={sourceKey} />);
  const render = (key = "source") => { sourceKey = key; return ui.render(); };
  await render();
  await tick();
  const remount = async () => { sourceKey = "source"; await ui.close(); await ui.open(); };
  return { host: ui.host, client, render, remount, unmount: ui.done };
}

it("requests once on page load and not on focus", async () => {
  const routes = vi.fn(async () => view("account-a"));
  const { host } = await mount(routes);
  expect(routes).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("account-a");
  await act(() => window.dispatchEvent(new Event("blur")));
  await focusAndWait();
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("online")); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(1);
});

it("reuses a fresh cached view on remount without a request", async () => {
  const routes = vi.fn(async () => view("account-a"));
  const { host, remount } = await mount(routes);
  await remount();
  expect(routes).toHaveBeenCalledTimes(1);
  expect(host.textContent).toBe("account-a");
});

it("shows a recent cached failure on remount without a request, and requests after 5 minutes", async () => {
  const routes = vi.fn(async () => { throw new TravelClientError("provider_unavailable"); });
  const { host, remount } = await mount(routes);
  await remount();
  expect(routes).toHaveBeenCalledTimes(1);
  expect(host.textContent).toContain("unavailable");
  await advance(300_000);
  await remount();
  expect(routes).toHaveBeenCalledTimes(2);
});

it("clears the cache and requests on a settings change", async () => {
  const routes = vi.fn(async () => view("account-a"));
  const { remount } = await mount(routes);
  await act(async () => { travelChanged(); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(2);
  await remount();
  expect(routes).toHaveBeenCalledTimes(2);
});

it("requests when the sourceKey changes after a successful view", async () => {
  const routes = vi.fn(async () => view("account-a"));
  const { render } = await mount(routes);
  await render("changed");
  await tick();
  expect(routes).toHaveBeenCalledTimes(2);
});

it("forgets device routes on revocation and remounts with the saved-place fallback", async () => {
  stage();
  const permission = Object.assign(new EventTarget(), { state: "granted" });
  const original = Object.getOwnPropertyDescriptor(navigator, "permissions");
  Object.defineProperty(navigator, "permissions", { configurable: true, value: { query: async () => permission } });
  try {
    const routes = vi.fn(async (input: TravelRoutesInput) => input.device ? movingView("account-a") : view("account-a"));
    const client = makeClient(routes, { readLocation: async () => permission.state === "granted"
      ? { state: "available", latitude: 40, longitude: -74, accuracyMeters: 10, sampledAt: Date.now() } : { state: "denied" } });
    const ui = surface(() => <Probe client={client} />);
    await ui.render(); await tick();
    expect(latest().view?.evidence?.legs).toHaveLength(1);
    permission.state = "denied";
    await act(async () => { permission.dispatchEvent(new Event("change")); });
    expect(storedTravel()).toBeNull();
    await tick();
    await ui.close(); await ui.open();
    expect(routes).toHaveBeenCalledTimes(2);
    expect(routes.mock.calls[1]![0].device).toBeNull();
    expect(latest().view?.evidence?.legs).toHaveLength(0);
  } finally {
    if (original) Object.defineProperty(navigator, "permissions", original);
    else Reflect.deleteProperty(navigator, "permissions");
  }
});

it("refreshes manually once and ignores calls while pending", async () => {
  const routes = vi.fn(async () => view("account-a"));
  await mount(routes);
  await act(async () => { latest().refresh(); });
  expect(latest().pending).toBe(true);
  await act(async () => { latest().refresh(); latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(2);
  expect(latest().pending).toBe(false);
});

it("keeps an expired view as stale evidence without requesting", async () => {
  const routes = vi.fn(async () => view("account-a"));
  const { host } = await mount(routes);
  expect(latest().stale).toBe(false);
  expect(latest().observedAt).not.toBeNull();
  await advance(300_000);
  expect(host.textContent).toBe("account-a");
  expect(latest().stale).toBe(true);
  await focusAndWait();
  expect(routes).toHaveBeenCalledTimes(1);
});

it("shows a paused message for a 429 without a renewal time", async () => {
  const error = await travelClientErrorFromResponse(new Response(JSON.stringify({ error: "quota_exceeded", retryAfterSeconds: 60 }), { status: 429 }));
  expect(error).toMatchObject({ code: "quota_exceeded", retryAfterSeconds: 60, resetsAt: null });
  const { host } = await mount(vi.fn(async () => { throw error; }));
  expect(host.textContent).toBe("Travel estimates are paused until the travel limit renews.");
  expect(host.textContent).not.toContain("tomorrow");
});

it("keeps the last plan, stops requests and carries the renewal time when the budget is used up", async () => {
  const resetsAt = new Date(Date.now() + 7 * 86_400_000).toISOString();
  const error = await travelClientErrorFromResponse(new Response(JSON.stringify({ error: "quota_exceeded", retryAfterSeconds: 604_800, resetsAt }), { status: 429 }));
  expect(error).toMatchObject({ code: "quota_exceeded", resetsAt });
  const routes = vi.fn<TravelClient["routes"]>().mockResolvedValueOnce(view("account-a")).mockRejectedValue(error);
  const { host, remount } = await mount(routes);
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe("account-a");
  expect(latest()).toMatchObject({ resumesAt: resetsAt, stale: true, message: null });
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  await remount();
  expect(routes).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe("account-a");
  expect(latest().resumesAt).toBe(resetsAt);
});

it("requests again on open only when the device moved beyond the threshold", async () => {
  stage();
  const at = (latitude: number) => ({ state: "available" as const, latitude, longitude: -87.68, accuracyMeters: 10, sampledAt: Date.now() });
  const readLocation = vi.fn(async () => at(42.0500));
  const routes = vi.fn<TravelClient["routes"]>(async () => movingView("account-a"));
  const client = makeClient(routes, { readLocation });
  const ui = surface(() => <Probe client={client} />);
  await ui.open();
  expect(routes).toHaveBeenCalledTimes(1);
  expect(routes.mock.calls[0]![0].device).toMatchObject({ latitude: 42.05 });
  await ui.close();
  readLocation.mockResolvedValue(at(42.0510)); // About 110 m: reuse the cached view.
  await ui.open();
  expect(routes).toHaveBeenCalledTimes(1);
  await ui.close();
  readLocation.mockResolvedValue(at(42.0700)); // About 2.2 km: the estimate is out of date.
  await ui.open();
  // Ticket 268: movement waits 10 minutes from the last request that routed from the device.
  expect(routes).toHaveBeenCalledTimes(1);
  await ui.close();
  await advance(600_000);
  await ui.open();
  expect(routes).toHaveBeenCalledTimes(2);
  // Ticket 268: movement refreshes only the trip that leaves from the device.
  expect(routes.mock.calls[1]![0].trips).toEqual([{ role: "outbound", originRef: null, destinationRef: "dentist" }]);
});

it("retries one context change and shows the view", async () => {
  const routes = vi.fn().mockRejectedValueOnce(new TravelClientError("context_changed")).mockImplementation(async () => view("account-a"));
  const { host } = await mount(routes);
  await tick();
  expect(routes).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe("account-a");
});

it("shows the unavailable message after two context changes", async () => {
  const routes = vi.fn(async () => { throw await travelClientErrorFromResponse(new Response(JSON.stringify({ error: "context_changed" }), { status: 409 })); });
  const { host } = await mount(routes);
  await tick();
  expect(routes).toHaveBeenCalledTimes(2);
  expect(host.textContent).toBe("Travel estimates are unavailable right now. Tracking and Calendar still work.");
});

it("finishes an admitted request while hidden and does not request again on return", async () => {
  const pending = deferredRoutes();
  const { routes } = pending;
  const { host } = await mount(routes);
  expect(routes).toHaveBeenCalledTimes(1);
  expect(latest().pending).toBe(true);
  setHidden(true);
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await act(async () => { window.dispatchEvent(new Event("blur")); document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(0); });
  expect(latest().pending).toBe(true);
  await pending.resolve(view("account-a"));
  expect(host.textContent).toBe("account-a");
  expect(latest().pending).toBe(false);
  setHidden(false);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); window.dispatchEvent(new Event("focus")); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(1);
});

it("cancels a request that has not reached the routes call when hidden, and restarts it on return", async () => {
  stage();
  let resolveConfigured!: (value: boolean) => void;
  const configured = vi.fn(() => new Promise<boolean>((resolve) => { resolveConfigured = resolve; }));
  const routes = vi.fn(async () => view("account-a"));
  const client = makeClient(routes, { configured });
  const ui = surface(() => <Probe client={client} />);
  const visibility = (hidden: boolean, ms: number) => { setHidden(hidden); return act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(ms); }); };
  await ui.render();
  await tick();
  expect(configured).toHaveBeenCalledTimes(1);
  await visibility(true, 0);
  expect(latest().pending).toBe(false);
  await act(async () => { resolveConfigured(true); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).not.toHaveBeenCalled();
  await visibility(false, 350);
  expect(configured).toHaveBeenCalledTimes(2);
  await act(async () => { resolveConfigured(true); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(1);
});

describe("in-flight routes calls across remounts", () => {
  /** Opens a deferred-routes Timeline once; each test drives remounts itself. */
  async function openDeferred() {
    stage();
    const pending = deferredRoutes();
    const client = makeClient(pending.routes);
    const ui = surface(() => <Probe client={client} />);
    await ui.open();
    expect(pending.routes).toHaveBeenCalledTimes(1);
    const reopen = async () => { await ui.close(); await ui.open(); };
    return { ...pending, ui, reopen };
  }

  it("caches an admitted request's view across unmount and reuses it on remount", async () => {
    const { routes, ui, resolve } = await openDeferred();
    await ui.close();
    await resolve(view("account-a"));
    await ui.open();
    expect(routes).toHaveBeenCalledTimes(1);
    expect(ui.host.textContent).toBe("account-a");
  });

  it("joins an in-flight routes call on immediate remount instead of requesting again", async () => {
    const { routes, ui, resolve, reopen } = await openDeferred();
    await reopen();
    expect(routes).toHaveBeenCalledTimes(1);
    expect(latest().pending).toBe(true);
    await resolve(view("account-a"));
    expect(ui.host.textContent).toBe("account-a");
    expect(latest().pending).toBe(false);
    await tick();
    expect(routes).toHaveBeenCalledTimes(1);
  });

  it("does not join or cache a routes call started before a settings change", async () => {
    const { routes, ui, resolve, reopen } = await openDeferred();
    await reopen();
    expect(routes).toHaveBeenCalledTimes(1);
    await act(async () => { travelChanged(); await vi.advanceTimersByTimeAsync(350); });
    expect(routes).toHaveBeenCalledTimes(2);
    await resolve(view("account-a"), 0);
    expect(latest().view).toBeNull();
    expect(latest().pending).toBe(true);
    await resolve(view("account-a"), 1);
    expect(ui.host.textContent).toBe("account-a");
    expect(latest().pending).toBe(false);
    await reopen();
    expect(routes).toHaveBeenCalledTimes(2);
    expect(ui.host.textContent).toBe("account-a");
  });

  it("invalidates cached and in-flight travel when settings change while no Timeline is mounted", async () => {
    const { routes, ui, resolve } = await openDeferred();
    const changeWhileClosed = async () => { await ui.close(); travelChanged(); await ui.open(); };
    await changeWhileClosed();
    expect(routes).toHaveBeenCalledTimes(2);
    await resolve(view("account-a"), 0);
    expect(latest().view).toBeNull();
    expect(latest().pending).toBe(true);
    await resolve(view("account-a"), 1);
    expect(ui.host.textContent).toBe("account-a");
    await changeWhileClosed();
    expect(routes).toHaveBeenCalledTimes(3);
    expect(latest().pending).toBe(true);
  });
});

it("does not trigger Timeline REST travel refreshes from Daily Brief (Path 3 closure)", async () => {
  const routes = vi.fn(async () => view("account-a"));
  const { remount } = await mount(routes);
  await act(async () => {
    requestDailyBriefTravel("account-b", "2026-09-21", "generation-1");
    requestDailyBriefTravel("account-a", "2026-09-22", "generation-1");
    requestDailyBriefTravel("account-a", "2026-09-21", "generation-1");
    await vi.advanceTimersByTimeAsync(350);
  });
  expect(routes).toHaveBeenCalledTimes(1);
  await remount();
  expect(routes).toHaveBeenCalledTimes(1);
});

it("does not queue a Timeline REST day refresh when a brief finishes during a Timeline request (Path 3 closure)", async () => {
  let resolve!: (value: TravelRoutesView) => void;
  const routes = vi.fn().mockImplementationOnce(() => new Promise<TravelRoutesView>(done => { resolve = done; }))
    .mockImplementation(async () => view("account-a"));
  await mount(routes);
  await act(() => requestDailyBriefTravel("account-a", "2026-09-21", "generation-1"));
  await act(async () => { resolve(view("account-a")); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(1);
});

it("honors a budget refusal across source changes and unlocks manual refresh at renewal", async () => {
  const routes = vi.fn().mockImplementationOnce(async () => view("account-a"))
    .mockImplementationOnce(async () => { throw new TravelClientError("quota_exceeded", 60, new Date(Date.now() + 60_000).toISOString()); })
    .mockImplementation(async () => view("account-a"));
  const { render } = await mount(routes);
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  expect(latest().resumesAt).not.toBeNull();
  await render("changed");
  await tick();
  expect(routes).toHaveBeenCalledTimes(2);
  expect(latest().view?.accountId).toBe("account-a");
  expect(latest().stale).toBe(true);
  await advance(60_000);
  expect(latest().resumesAt).toBeNull();
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(3);
});


it("checks foreground movement without refreshing stationary or background positions", async () => {
  const routes = vi.fn<TravelClient["routes"]>(async () => movingView("account-a"));
  const { client } = await mount(routes);
  const position = { state: "available" as const, latitude: 40, longitude: -74, accuracyMeters: 10, sampledAt: Date.now() };
  const read = vi.fn(async () => position);
  Object.assign(client, { readLocation: read });
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(2);
  await advance(60_000);
  expect(routes).toHaveBeenCalledTimes(2);
  read.mockResolvedValue({ ...position, latitude: 40.01 });
  vi.spyOn(document, "hasFocus").mockReturnValue(false);
  await advance(60_000);
  expect(routes).toHaveBeenCalledTimes(2);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  await advance(60_350);
  // Ticket 268: within 10 minutes of the last request that routed from the device, movement waits.
  expect(routes).toHaveBeenCalledTimes(2);
  await advance(8 * 60_000);
  expect(routes).toHaveBeenCalledTimes(3);
  expect(routes.mock.lastCall![0].trips).toEqual([{ role: "outbound", originRef: null, destinationRef: "dentist" }]);
});


it("keeps the last same-day plan when changed inputs hit the budget limit", async () => {
  const routes = vi.fn().mockImplementationOnce(async () => view("account-a"))
    .mockImplementation(async () => { throw new TravelClientError("quota_exceeded", 60, new Date(Date.now() + 60_000).toISOString()); });
  const { render } = await mount(routes);
  await render("changed");
  await tick();
  expect(latest().view?.accountId).toBe("account-a");
  expect(latest().stale).toBe(true);
  expect(latest().resumesAt).not.toBeNull();
});

it("keeps the latest signed conclusions per account and day in page memory only (Ticket 219 Option A)", async () => {
  const signed = { ...view("account-a"), conclusionsToken: "signed.token" };
  const routes = vi.fn(async () => signed);
  await mount(routes);
  expect(travelConclusionsToken("account-a", "2026-09-21")).toBe("signed.token");
  expect(travelConclusionsToken("account-b", "2026-09-21")).toBeNull();
  expect(travelConclusionsToken("account-a", "2026-09-22")).toBeNull();
  expect(travelConclusionsToken(null, "2026-09-21")).toBeNull();
  // An expired view's token is never offered.
  expect(travelConclusionsToken("account-a", "2026-09-21", Date.parse(signed.expiresAt!) + 1)).toBeNull();
  // Ticket 268 keeps today's view in the browser session, never the token, and nothing in localStorage.
  expect(window.localStorage.length).toBe(0);
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain("signed.token");
  // A travel settings or location change forgets it.
  await act(() => travelChanged());
  expect(travelConclusionsToken("account-a", "2026-09-21")).toBeNull();
});


/**
 * Ticket 268: a typical day in New York. Dentist 9:00–10:00 AM, Gym 1:00–2:00 PM, then home.
 * Leave 8:30 AM, 12:30 PM and 2:05 PM. Each response gives the legs new IDs, as a new device
 * sample would, and routes only the trips a trip request names.
 */
const DAY_STOPS = [
  { ref: "dentist", label: "Dentist", startAt: "2026-09-21T13:00:00Z", endAt: "2026-09-21T14:00:00Z" },
  { ref: "gym", label: "Gym", startAt: "2026-09-21T17:00:00Z", endAt: "2026-09-21T18:00:00Z" },
];
const DAY_TRIPS = [
  { role: "outbound" as const, originRef: null, destinationRef: "dentist", readyAt: "2026-09-21T10:00:00Z", leaveAt: "2026-09-21T12:30:00Z", arriveAt: "2026-09-21T12:50:00Z" },
  { role: "onward" as const, originRef: "dentist", destinationRef: "gym", readyAt: "2026-09-21T14:05:00Z", leaveAt: "2026-09-21T16:30:00Z", arriveAt: "2026-09-21T16:50:00Z" },
  { role: "return" as const, originRef: "gym", destinationRef: null, readyAt: "2026-09-21T18:05:00Z", leaveAt: "2026-09-21T18:05:00Z", arriveAt: "2026-09-21T18:25:00Z" },
];
function dayServer() {
  let response = 0;
  const routedLegs: number[] = [];
  const routes = vi.fn(async (input: TravelRoutesInput): Promise<TravelRoutesView> => {
    response++;
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 300_000).toISOString();
    const legs = DAY_TRIPS.map((trip): TravelResolvedLegEvidence => {
      const leg: TravelEvidenceLeg = { id: `${trip.role}-${response}`, role: trip.role, journeyRef: "journey",
        originCommitmentRef: trip.originRef, destinationCommitmentRef: trip.destinationRef, mode: "walking", readyAt: trip.readyAt,
        provenance: { originRef: trip.originRef ?? "base", originSource: trip.originRef ? "calendar" : "saved_base", originRevision: "r1",
          destinationRef: trip.destinationRef ?? "base", destinationSource: trip.destinationRef ? "calendar" : "saved_base", destinationRevision: "r1", grantRevision: "revision" } as TravelEvidenceLeg["provenance"] };
      const routed = !input.trips || input.trips.some((ref) => travelTripMatches(ref, leg));
      return routed
        ? { leg, state: "current", reason: null, estimate: { durationSeconds: 1200, departureAt: trip.leaveAt, arrivalAt: trip.arriveAt,
            warnings: [], fallback: false, attribution: "Google", observedAt: now, expiresAt } }
        : { leg, state: "unavailable", estimate: null, reason: "outside_route_window" };
    });
    routedLegs.push(legs.filter((entry) => entry.estimate).length);
    const segments: TravelOccupiedSegment[] = [
      ...DAY_STOPS.map((stop) => ({ id: `commitment:${stop.ref}`, kind: "commitment" as const, startAt: stop.startAt, endAt: stop.endAt!, sourceRefs: [stop.ref], legId: null })),
      ...legs.flatMap((entry) => entry.estimate ? [{ id: `route:${entry.leg.id}`, kind: "route" as const, startAt: entry.estimate.departureAt,
        endAt: entry.estimate.arrivalAt, sourceRefs: [entry.leg.originCommitmentRef, entry.leg.destinationCommitmentRef].filter((ref): ref is string => !!ref), legId: entry.leg.id }] : []),
    ];
    return { accountId: "account-a", mode: "walking", navigationPreference: "google_maps", settingsRevision: "revision", expiresAt,
      evidence: { version: "1.0", journeyRef: "journey", legs, unknownLegs: [], segments, occupiedSpans: [], collisions: [],
        completeTrip: !input.trips, finalAvailabilityAt: null },
      budget: { reservedMicrodollars: 100_000, ceilingMicrodollars: 5_000_000, resetsAt: "2026-10-01T04:00:00Z" } };
  });
  return { routes, routedLegs };
}
const departureAt = (view: TravelRoutesView | null) => resolveDepartureModel({ evidence: view?.evidence ?? null, stops: DAY_STOPS,
  now: new Date().toISOString(), timezone: "America/New_York", arrivalBufferSeconds: 600, preparationSeconds: 0, pausedUntil: null });
async function openDay(routes: TravelClient["routes"], at = "2026-09-21T11:00:00Z", settingsValue: typeof settings = settings, first: { sourceKey?: string; sourceReady?: boolean } = {}) {
  const focus = stage(new Date(at));
  const client = makeClient(routes, {}, settingsValue);
  type OpenProps = { accountId?: string; localDate?: string; sourceKey?: string; sourceReady?: boolean };
  let props: OpenProps = first;
  const ui = surface(() => <Probe client={client} accountId={props.accountId} localDate={props.localDate}
    sourceKey={props.sourceKey ?? "Dentist at 12 Main St"} sourceReady={props.sourceReady} />);
  const render = (next: OpenProps = {}) => { props = next; return ui.render(); };
  const open = (next: OpenProps = {}) => { props = next; return ui.open(); };
  await open(first);
  return { focus, open, close: ui.close, render, reload: async (next: OpenProps = {}) => {
    await ui.close(); resetTravelViewCacheForTest({ keepSession: true }); await open(next);
  }, done: ui.done };
}
const storedTravel = () => window.sessionStorage.getItem("cadence:travel-session");

it("keeps last estimates through a reload, marked Last estimate, without another request (Ticket 268)", async () => {
  const { routes } = dayServer();
  const day = await openDay(routes);
  expect(routes).toHaveBeenCalledTimes(1);
  expect(routes.mock.calls[0]![0]).toMatchObject({ scope: "day" });
  expect(routes.mock.calls[0]![0]).not.toHaveProperty("trips");
  expect(departureAt(latest().view).next).toMatchObject({ freshness: "current", leaveAt: "2026-09-21T12:30:00Z" });
  await advance(10 * 60_000);
  await day.reload();
  expect(routes).toHaveBeenCalledTimes(1);
  const model = departureAt(latest().view);
  expect(model.next).toMatchObject({ freshness: "last_estimate", leaveAt: "2026-09-21T12:30:00Z", checkedAt: "2026-09-21T11:00:00.350Z" });
  expect(model.phrase).toMatch(/^Last estimate:/);
  expect(latest().stale).toBe(true);
  // The source key holds event and place text; only its digest is stored.
  expect(storedTravel()).not.toContain("Main St");
  expect(storedTravel()).not.toContain("Dentist");
});

it("discards a session record saved before decision D12 instead of restoring its attendance trips", async () => {
  const { routes } = dayServer();
  const day = await openDay(routes);
  // The previous version wrote version 1 and could hold an `attendance_unknown` trip.
  const saved = JSON.parse(storedTravel()!) as { version: number; view: TravelRoutesView };
  const evidence = saved.view.evidence!;
  const legacy = { ...saved, version: 1, view: { ...saved.view, evidence: { ...evidence, unknownLegs: [
    { role: "onward", originCommitmentRef: "dentist", destinationCommitmentRef: "gym", reason: "attendance_unknown" }] } } };
  window.sessionStorage.setItem("cadence:travel-session", JSON.stringify(legacy));
  await day.reload();
  expect(routes).toHaveBeenCalledTimes(2);
  expect(() => departureAt(latest().view)).not.toThrow();
  expect(departureAt(latest().view).next).toMatchObject({ freshness: "current" });
  expect(storedTravel()).not.toContain("attendance_unknown");
  expect(JSON.parse(storedTravel()!)).toMatchObject({ version: 3 });
});

it("merges a trip response per trip, so other trips keep their times (Ticket 268)", async () => {
  const { routes } = dayServer();
  await openDay(routes);
  await advanceTo("2026-09-21T12:00:00Z");
  await advance(350);
  expect(routes).toHaveBeenCalledTimes(2);
  expect(routes.mock.calls[1]![0]).toMatchObject({ scope: "day", trips: [{ role: "outbound", originRef: null, destinationRef: "dentist" }] });
  const legs = latest().view!.evidence!.legs;
  expect(legs.map((entry) => [entry.leg.id, entry.estimate?.observedAt])).toEqual([
    ["outbound-2", "2026-09-21T12:00:00.350Z"], ["onward-2", "2026-09-21T11:00:00.350Z"], ["return-2", "2026-09-21T11:00:00.350Z"]]);
  const trips = departureAt(latest().view).trips;
  expect(trips.map((trip) => [trip.role, trip.freshness, trip.leaveAt])).toEqual([
    ["outbound", "current", "2026-09-21T12:30:00Z"], ["onward", "last_estimate", "2026-09-21T16:30:00Z"], ["return", "last_estimate", "2026-09-21T18:05:00Z"]]);
  expect(latest().view!.evidence!.segments.filter((segment) => segment.kind === "route").map((segment) => segment.legId)).toEqual(["outbound-2", "onward-2", "return-2"]);
});

it("follows the plan's timers, waits while the window is unfocused, and requests on return only when due", async () => {
  const { routes } = dayServer();
  const day = await openDay(routes);
  day.focus.mockReturnValue(false);
  await act(() => window.dispatchEvent(new Event("blur")));
  await advanceTo("2026-09-21T12:10:00Z");
  expect(routes).toHaveBeenCalledTimes(1);
  day.focus.mockReturnValue(true);
  await focusAndWait();
  expect(routes).toHaveBeenCalledTimes(2);
  expect(routes.mock.calls[1]![0].trips).toEqual([{ role: "outbound", originRef: null, destinationRef: "dentist" }]);
  await focusAndWait();
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await vi.advanceTimersByTimeAsync(350); });
  expect(routes).toHaveBeenCalledTimes(2);
  // The onward trip falls due 3 hours before its 12:30 PM leave time, with no event.
  await advanceTo("2026-09-21T13:30:00Z");
  await advance(350);
  expect(routes).toHaveBeenCalledTimes(3);
  expect(routes.mock.calls[2]![0].trips).toEqual([{ role: "onward", originRef: "dentist", destinationRef: "gym" }]);
});

it("runs a scheduled check that fell due during a failed manual refresh", async () => {
  const { routes } = dayServer();
  await openDay(routes);
  await advanceTo("2026-09-21T11:59:59Z");
  routes.mockImplementationOnce(async () => {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    throw new TravelClientError("provider_unavailable");
  });
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(2000); });
  expect(routes.mock.calls.map(([input]) => input.trips?.[0]?.role ?? "day")).toEqual(["day", "day", "outbound"]);
});

it("cleans signed times from a legacy session without discarding the estimate", async () => {
  const { routes } = dayServer();
  const day = await openDay(routes);
  const record = JSON.parse(storedTravel()!);
  record.view.travelTimesToken = "old.times";
  sessionStorage.setItem("cadence:travel-session", JSON.stringify(record));
  await day.reload();
  expect(storedTravel()).not.toContain("old.times");
  expect(latest().view?.travelTimesToken).toBeUndefined();
  expect(routes).toHaveBeenCalledTimes(1);
});

it("keeps nothing after sign-out, account change, day change, travel off or a settings change", async () => {
  const { routes } = dayServer();
  const day = await openDay(routes);
  expect(storedTravel()).toContain("account-a");
  await act(() => clearTravelSession());
  expect(storedTravel()).toBeNull();
  await day.reload();
  expect(storedTravel()).toContain("account-a");
  await act(() => travelChanged());
  expect(storedTravel()).toBeNull();
  await advance(350);
  expect(storedTravel()).toContain("account-a");
  await day.close(); resetTravelViewCacheForTest({ keepSession: true });
  await act(() => day.open({ accountId: "account-b" }));
  expect(storedTravel() ?? "").not.toContain("account-a");
  await day.close(); resetTravelViewCacheForTest();
  await day.open();
  expect(storedTravel()).toContain("2026-09-21");
  vi.setSystemTime(new Date("2026-09-22T11:00:00Z"));
  await day.close(); resetTravelViewCacheForTest({ keepSession: true });
  const reopened = createRoot(document.createElement("div"));
  await act(() => reopened.render(<Probe client={makeClient(async () => { throw new TravelClientError("provider_unavailable"); })} localDate="2026-09-22" />));
  await advance(350);
  expect(storedTravel()).toBeNull();
  await act(() => reopened.unmount());
  await day.done();
  await openDay(dayServer().routes, "2026-09-21T11:00:00Z", { ...settings, enabled: false });
  expect(storedTravel()).toBeNull();
});

it("keeps the known estimates when a trip refresh fails", async () => {
  const { routes } = dayServer();
  await openDay(routes);
  routes.mockRejectedValueOnce(new TravelClientError("provider_unavailable"));
  await advanceTo("2026-09-21T12:00:00Z");
  await advance(350);
  expect(routes).toHaveBeenCalledTimes(2);
  expect(latest().view!.evidence!.legs.every((entry) => !!entry.estimate)).toBe(true);
  expect(latest().message).toBe("Travel estimates are unavailable right now. Tracking and Calendar still work.");
  await focusAndWait();
  expect(routes).toHaveBeenCalledTimes(2);
});

it("spends the call counts docs/COSTS.md records for a typical day of normal use (Ticket 268)", async () => {
  const { routes, routedLegs } = dayServer();
  const day = await openDay(routes, "2026-09-21T11:00:00Z");
  // A day of normal use: hourly returns to the window, a break away, a remount and a reload.
  for (let hour = 12; hour <= 22; hour++) {
    await advanceTo(`2026-09-21T${String(hour).padStart(2, "0")}:00:00Z`);
    await focusAndWait();
    if (hour === 13) {
      day.focus.mockReturnValue(false);
      await act(() => window.dispatchEvent(new Event("blur")));
      await advance(20 * 60_000);
      day.focus.mockReturnValue(true);
      await focusAndWait();
    }
    if (hour === 15) { await day.close(); await day.open(); }
    if (hour === 19) await day.reload();
  }
  await advanceTo("2026-09-21T23:59:00Z");
  // One whole-day pass (3 legs), the 30-minute refresh for the first trip (already inside
  // 3 hours at first open), and the 3-hour and 30-minute refreshes for the other two.
  expect(routes.mock.calls.map(([input]) => input.trips?.map((trip) => trip.role).join() ?? "day")).toEqual(
    ["day", "outbound", "onward", "return", "onward", "return"]);
  expect(routedLegs).toEqual([3, 1, 1, 1, 1, 1]);
  expect(routedLegs.reduce((sum, legs) => sum + legs, 0)).toBe(8);
});


it("waits for the Calendar to settle, so a late Calendar costs one whole-day request, not two (Ticket 268)", async () => {
  const { routes } = dayServer();
  // First open: Calendar events are still loading, so the source key has no events yet.
  const day = await openDay(routes, "2026-09-21T11:00:00Z", settings, { sourceKey: "no events yet", sourceReady: false });
  await advance(3_000);
  await focusAndWait();
  expect(routes).not.toHaveBeenCalled();
  // The settled load is the first source, not a source change.
  await day.render({ sourceReady: true });
  await advance(350);
  expect(routes).toHaveBeenCalledTimes(1);
  await advance(20_000);
  expect(routes).toHaveBeenCalledTimes(1);
  // A reload: the Calendar again arrives late, and the kept view needs no request at all.
  await day.reload({ sourceKey: "no events yet", sourceReady: false });
  await advance(3_000);
  await day.render({ sourceReady: true });
  await advance(350);
  expect(routes).toHaveBeenCalledTimes(1);
  expect(departureAt(latest().view).next).toMatchObject({ leaveAt: "2026-09-21T12:30:00Z" });
});

it("proceeds after 10 seconds when the Calendar never settles, and never delays Refresh travel (Ticket 268)", async () => {
  const { routes } = dayServer();
  const day = await openDay(routes, "2026-09-21T11:00:00Z", settings, { sourceReady: false });
  await advance(9_000);
  expect(routes).not.toHaveBeenCalled();
  await advance(1_350);
  expect(routes).toHaveBeenCalledTimes(1);
  await day.done();
  resetTravelViewCacheForTest();
  await openDay(dayServer().routes, "2026-09-21T11:00:00Z", settings, { sourceReady: false });
  const before = Date.now();
  await act(async () => { latest().refresh(); await vi.advanceTimersByTimeAsync(350); });
  expect(Date.now() - before).toBe(350);
  expect(latest().view?.evidence?.legs).toHaveLength(3);
});


it("waits 5 minutes after a revision mismatch instead of requesting on every focus (O4)", async () => {
  const routes = vi.fn(async () => ({ ...view("account-a"), settingsRevision: "older" }));
  await mount(routes);
  expect(routes).toHaveBeenCalledTimes(1);
  await focusAndWait(); await focusAndWait();
  await advance(60_000);
  await focusAndWait();
  expect(routes).toHaveBeenCalledTimes(1);
  await advance(300_000);
  await focusAndWait();
  expect(routes).toHaveBeenCalledTimes(2);
});

describe("Path 3 closure: Daily Brief never waits for or triggers Timeline REST travel", () => {
  const signed = (accountId: string): TravelRoutesView => ({ ...view(accountId), conclusionsToken: "signed.token" });

  it("returns null immediately even while a Timeline page-load request is in flight", async () => {
    let answer!: (value: TravelRoutesView) => void;
    const routes = vi.fn<TravelClient["routes"]>().mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
      .mockImplementation(async () => signed("account-a"));
    await mount(routes);
    expect(routes).toHaveBeenCalledOnce();
    await expect(waitForDailyBriefTravel("account-a", "2026-09-21")).resolves.toBeNull();
    await act(async () => { answer(signed("account-a")); await vi.advanceTimersByTimeAsync(0); });
    await act(async () => { requestDailyBriefTravel("account-a", "2026-09-21", "generation-1"); await vi.advanceTimersByTimeAsync(1_000); });
    expect(routes).toHaveBeenCalledOnce();
  });

  it("does not trigger a Timeline REST day refresh when no token is held", async () => {
    const routes = vi.fn<TravelClient["routes"]>(async () => view("account-a"));
    await mount(routes);
    await expect(waitForDailyBriefTravel("account-a", "2026-09-21")).resolves.toBeNull();
    await advance(350);
    expect(routes).toHaveBeenCalledTimes(1);
  });

  it("returns null even when a Timeline view holds a signed token", async () => {
    const routes = vi.fn<TravelClient["routes"]>(async () => signed("account-a"));
    await mount(routes);
    await expect(waitForDailyBriefTravel("account-a", "2026-09-21")).resolves.toBeNull();
    await expect(waitForDailyBriefTravel("account-b", "2026-09-21")).resolves.toBeNull();
    await expect(waitForDailyBriefTravel(null, "2026-09-21")).resolves.toBeNull();
  });
});

describe("tomorrow's first trip (Ticket 282)", () => {
  /** 4 PM in New York. Today's last trip leaves at 7 PM. */
  const AFTERNOON = new Date("2026-09-21T20:00:00Z");
  const tomorrowView = (): TravelRoutesView => ({ ...view("account-a"), evidence: { ...view("account-a").evidence!, journeyRef: "tomorrow" } });
  /** A tomorrow key with one located stop, the dentist, at the given travel-input revision. */
  const dentistKey = (revision: string) => JSON.stringify(["2026-09-22", [["dentist", "Dentist St", revision]]]);
  function TomorrowProbe({ client, stopKey }: { client: TravelClient; stopKey: string | null }) {
    const state = useTravelContext({ enabled: true, accountId: "account-a", sourceKey: "source", localDate: "2026-09-21", client,
      timezone: "America/New_York", tomorrowStopKey: stopKey });
    capture(state);
    return <p>{state.view?.evidence?.journeyRef ?? "empty"}</p>;
  }
  async function mountTomorrow(stopKey: string | null = dentistKey("r1"), homeText: string | null = null) {
    stage(AFTERNOON);
    const routes = vi.fn(async (input: TravelRoutesInput) => input.scope === "first_trip" ? tomorrowView()
      // The token outlives the hour this test waits, so a change to it would show.
      : { ...movingView("account-a"), conclusionsToken: "signed.token", expiresAt: new Date(Date.now() + 3 * 60 * 60_000).toISOString() });
    // movingView starts at the device. Keep its grant across the simulated reload.
    const client = makeClient(routes, { readLocation: async () => ({
      state: "available", latitude: 40, longitude: -74, accuracyMeters: 10, sampledAt: Date.now(),
    }) }, { ...settings, baseLocationText: homeText });
    let key = stopKey;
    const ui = surface(() => <TomorrowProbe client={client} stopKey={key} />);
    const render = (next: string | null = stopKey) => { key = next; return ui.render(); };
    await render();
    await tick();
    const firstTripCalls = () => routes.mock.calls.filter(([input]) => input.scope === "first_trip");
    const remount = async () => { key = stopKey; await ui.close(); await ui.open(); };
    return { routes, firstTripCalls, render, remount, unmount: ui.done };
  }

  it("queues one manual refresh behind tomorrow's request", async () => {
    const { routes } = await mountTomorrow();
    const delayed = deferredRoutes();
    routes.mockImplementationOnce(delayed.routes);
    await advance(60 * 60_000);
    await act(async () => { latest().refresh(); latest().refresh(); });
    expect(latest().pending).toBe(true);
    await delayed.resolve(tomorrowView());
    await tick();
    expect(routes.mock.calls.map(([input]) => input.scope)).toEqual(["day", "first_trip", "day"]);
    expect(routes.mock.calls[2]![0].manualRefresh).toBe(true);
    expect(latest().pending).toBe(false);
  });

  it("keeps tomorrow's quota refusal across reload and releases today's refresh at renewal", async () => {
    const { routes, remount } = await mountTomorrow();
    const reset = "2026-09-21T21:01:00Z";
    routes.mockRejectedValueOnce(new TravelClientError("quota_exceeded", 60, reset));
    await advance(60 * 60_000);
    resetTravelViewCacheForTest({ keepSession: true });
    await remount();
    expect(latest().resumesAt).toBe(reset);
    await advance(60_000);
    expect(latest().resumesAt).toBeNull();
    await act(async () => { latest().refresh(); });
    await tick();
    expect(routes.mock.lastCall?.[0].manualRefresh).toBe(true);
  });

  it("withdraws tomorrow's previous stop when its replacement fails", async () => {
    const { routes, render } = await mountTomorrow();
    await advance(60 * 60_000);
    expect(latest().tomorrow).toBeTruthy();
    routes.mockRejectedValueOnce(new TravelClientError("provider_unavailable"));
    await render(dentistKey("r2"));
    await tick();
    expect(latest().tomorrow).toBeNull();
  });

  it("asks once at 5 PM in a request of its own, and keeps today's view and signed conclusions", async () => {
    const { routes, firstTripCalls, remount } = await mountTomorrow();
    expect(routes).toHaveBeenCalledTimes(1);
    expect(latest().tomorrow).toBeNull();
    await advance(60 * 60_000);
    expect(firstTripCalls()).toHaveLength(1);
    expect(firstTripCalls()[0]![0]).toEqual({ scope: "first_trip", startLocalDate: "2026-09-22", endLocalDate: "2026-09-22", device: null, corrections: [] });
    expect(latest().tomorrow).toMatchObject({ localDate: "2026-09-22", view: { evidence: { journeyRef: "tomorrow" } } });
    // Today's view, its signed conclusions and the Daily Brief token are untouched.
    expect(latest().view?.evidence?.journeyRef).toBe("account-a");
    expect(travelConclusionsToken("account-a", "2026-09-21")).toBe("signed.token");
    expect(travelConclusionsToken("account-a", "2026-09-22")).toBeNull();
    // Once: focus, a remount and a reload in the same tab ask nothing more.
    await focusAndWait();
    await remount();
    resetTravelViewCacheForTest({ keepSession: true });
    await remount();
    await advance(30 * 60_000);
    expect(firstTripCalls()).toHaveLength(1);
    expect(latest().tomorrow).toMatchObject({ localDate: "2026-09-22" });
  });

  it("asks again only when tomorrow's first stop changes, and never without one", async () => {
    const { firstTripCalls, render } = await mountTomorrow(null);
    await advance(2 * 60 * 60_000);
    expect(firstTripCalls()).toHaveLength(0);
    await render(dentistKey("r1"));
    await tick();
    expect(firstTripCalls()).toHaveLength(1);
    await render(dentistKey("r2"));
    await tick();
    expect(firstTripCalls()).toHaveLength(2);
  });

  it("keys tomorrow's estimate on the first stop away from Home, the one the server routes", async () => {
    const event = (id: string, location: string, startAt: string, endAt: string) => ({ kind: "timed", id, providerEventId: id, calendarId: "test",
      source: "google_calendar", title: id, location, startAt, endAt, endUnspecified: false, state: "confirmed", currentUserResponse: "accepted",
      conference: null }) as unknown as NormalizedExternalEvent;
    const timeline = { daySections: [], todayLocalDate: "2026-09-21", timezone: "America/New_York" };
    // 8 AM at Home, then 10 AM at the dentist: the first trip is to the dentist.
    const atHome = event("breakfast", " 1 home st ", "2026-09-22T12:00:00Z", "2026-09-22T13:00:00Z");
    const dentist = event("dentist", "Dentist St", "2026-09-22T14:00:00Z", "2026-09-22T15:00:00Z");
    const key = (events: NormalizedExternalEvent[]) => travelTomorrowStopKey(events, timeline);
    const { firstTripCalls, render } = await mountTomorrow(key([atHome, dentist]), "1 Home St");
    await advance(60 * 60_000);
    expect(firstTripCalls()).toHaveLength(1);
    // The routed destination moves: tomorrow's estimate is asked for again.
    await render(key([atHome, { ...dentist, location: "New Dentist St" } as NormalizedExternalEvent]));
    await tick();
    expect(firstTripCalls()).toHaveLength(2);
    // The stop at Home changes, but the routed stop does not: nothing more is asked.
    await render(key([{ ...atHome, endAt: "2026-09-22T13:30:00Z" } as NormalizedExternalEvent, { ...dentist, location: "New Dentist St" } as NormalizedExternalEvent]));
    await tick();
    expect(firstTripCalls()).toHaveLength(2);
  });

  it("tries a failed request once more after 5 minutes, and not after a quota refusal", async () => {
    const { routes, firstTripCalls, unmount } = await mountTomorrow();
    const today = routes.getMockImplementation()!;
    routes.mockImplementation(async (input: TravelRoutesInput) => input.scope === "first_trip" ? Promise.reject(new TravelClientError("provider_unavailable")) : today(input));
    // 5 PM: the first request fails. 5:05 PM: the one retry fails too.
    await advance(64 * 60_000);
    expect(firstTripCalls()).toHaveLength(1);
    await advance(2 * 60_000);
    expect(firstTripCalls()).toHaveLength(2);
    expect(latest().tomorrow ?? null).toBeNull();
    // Both failed: nothing more this evening.
    await focusAndWait();
    await advance(60 * 60_000);
    expect(firstTripCalls()).toHaveLength(2);
    await unmount();

    resetTravelViewCacheForTest();
    const second = await mountTomorrow(dentistKey("r1"));
    const secondToday = second.routes.getMockImplementation()!;
    second.routes.mockImplementation(async (input: TravelRoutesInput) => input.scope === "first_trip"
      ? Promise.reject(new TravelClientError("quota_exceeded", null, "2026-10-01T04:00:00Z")) : secondToday(input));
    await advance(2 * 60 * 60_000);
    expect(second.firstTripCalls()).toHaveLength(1);
    expect(latest().resumesAt).toBe("2026-10-01T04:00:00Z");
    const count = second.routes.mock.calls.length;
    await act(async () => { latest().refresh(); });
    await tick();
    expect(second.routes).toHaveBeenCalledTimes(count);
  });

  it("shows tomorrow's first trip from the retry when the first request failed", async () => {
    const { routes, firstTripCalls } = await mountTomorrow();
    const today = routes.getMockImplementation()!;
    routes.mockImplementationOnce(async (input: TravelRoutesInput) => input.scope === "first_trip" ? Promise.reject(new TravelClientError("unknown")) : today(input));
    await advance(60 * 60_000 - 1);
    expect(firstTripCalls()).toHaveLength(1);
    expect(latest().tomorrow ?? null).toBeNull();
    await advance(5 * 60_000 + 1);
    expect(firstTripCalls()).toHaveLength(2);
    expect(latest().tomorrow).toMatchObject({ localDate: "2026-09-22" });
  });

  it("forgets tomorrow's first trip when travel settings change", async () => {
    await mountTomorrow();
    await advance(60 * 60_000);
    expect(latest().tomorrow).not.toBeNull();
    await act(async () => { clearTravelSession(); travelChanged(); });
    expect(latest().tomorrow ?? null).toBeNull();
  });
});
