// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DailyBriefLauncher } from "@/components/briefing/DailyBriefLauncher";
import { fixtureBriefOpportunityClient } from "@/app/design-system/brief-opportunity-fixtures";
import { resetTravelViewCacheForTest, useTravelContext, type TravelClient, type TravelRoutesView } from "@/lib/ui/travel";
import { DailyBriefRequestError, createWebDailyBriefClient, dailyBriefInstallationId, type DailyBriefClient } from "@/lib/ui/daily-brief";
import type { DailyBriefResponse } from "@cadence/core/types/daily-brief";
let container: HTMLDivElement;
let root: Root;
const instant = Date.parse("2026-09-20T12:00:00Z");
const ready = (text: string, lifetime = 1000): DailyBriefResponse => ({ state: "ready", briefing: {
  text, generatedAt: new Date(instant).toISOString(), expiresAt: new Date(instant + lifetime).toISOString(),
  timezone: "America/New_York", localDate: "2026-09-20", coverage: "complete", warnings: [],
} });
function client(accountRef: string, requestBrief: DailyBriefClient["requestBrief"] = async () => ready(accountRef)): DailyBriefClient {
  return { preferences: async () => ({ accountRef, available: true, enabled: true, includeCalendar: false, revision: 1, localDate: "2026-09-20", timezone: "America/New_York" }), requestBrief,
    updatePreferences: vi.fn() };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(instant);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  localStorage.clear(); container = document.createElement("div"); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.useRealTimers(); });
const render = (node: ReactNode) => act(() => root.render(node));
const launch = (adapter: DailyBriefClient | null, props: { sessionKey?: string; travelAccountId?: string } = {}) => render(<DailyBriefLauncher client={adapter} {...props} />);
/** Unmounts the launcher, as navigation does, and mounts it again with `adapter`. */
const remount = async (adapter: DailyBriefClient) => { await render(null); await launch(adapter); };
const text = () => container.textContent;
const focus = () => act(() => window.dispatchEvent(new Event("focus")));
const focusSettled = () => act(async () => { window.dispatchEvent(new Event("focus")); });
const dismiss = () => act(() => container.querySelector<HTMLButtonElement>('[aria-label="Dismiss Daily Brief"]')!.click());
const briefRequest = (brief: string, lifetime?: number) => vi.fn<DailyBriefClient["requestBrief"]>(async () => ready(brief, lifetime));
const buttonNamed = (label: string) => [...container.querySelectorAll("button")].find((button) => button.textContent === label);
const press = (label: string) => act(() => buttonNamed(label)!.click());
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const storageEvent = (init: StorageEventInit) => act(() => window.dispatchEvent(new StorageEvent("storage", init)));
const markerKey = "cadence.daily-brief.presentation.v1:owner:2026-09-20";
const marker = () => JSON.parse(localStorage.getItem(markerKey)!);
const setMarker = (value: object) => localStorage.setItem(markerKey, JSON.stringify(value));
/** An owner client whose preferences are a mock answering the default settings. */
async function mockedPreferences(request: DailyBriefClient["requestBrief"]) {
  const base = client("owner", request);
  const settings = await base.preferences();
  const preferences = vi.fn<DailyBriefClient["preferences"]>().mockResolvedValue(settings);
  return { settings, preferences, adapter: { ...base, preferences } };
}
/** A request that answers each call with the next reply in turn; an Error reply rejects. */
const replies = (...answers: (DailyBriefResponse | Error)[]) => answers.reduce((mock, answer) => answer instanceof Error
  ? mock.mockRejectedValueOnce(answer) : mock.mockResolvedValueOnce(answer), vi.fn<DailyBriefClient["requestBrief"]>());
/** A request that stays open until the test calls `complete`. */
function heldRequest() {
  const held: { complete: (value: DailyBriefResponse) => void } = { complete: () => {} };
  const request = vi.fn<DailyBriefClient["requestBrief"]>(() => new Promise<DailyBriefResponse>((resolve) => { held.complete = resolve; }));
  return { request, complete: (value: DailyBriefResponse) => act(() => held.complete(value)) };
}
it("leaves Timeline unobstructed when preferences fail before an attempt exists", async () => {
  const unavailable = client("owner");
  const request = vi.fn();
  await launch({ ...unavailable, preferences: async () => { throw new Error("offline"); }, requestBrief: request });
  expect(text()).toBe("");
  expect(request).not.toHaveBeenCalled();
});
it("keeps a delivered brief past its preparation time (advisor Phase 3: no whole-brief expiry)", async () => {
  const request = briefRequest("Fresh advice");
  await launch(client("owner", request));
  expect(text()).toContain("Fresh advice");
  await advance(60 * 60_000);
  expect(text()).toContain("Fresh advice");
  expect(request).toHaveBeenCalledTimes(1);
});
it("hides an old owner's output immediately on account switch and logout", async () => {
  await launch(client("first"), { sessionKey: "first" });
  expect(text()).toContain("first");
  const pending = client("second", () => new Promise(() => {}));
  await launch(pending, { sessionKey: "second" });
  expect(text()).not.toContain("first");
  await launch(null, { sessionKey: "local" });
  expect(text()).toBe("");
});
it("discards late model output after a cross-tab disclosure change", async () => {
  const { request, complete } = heldRequest();
  await launch(client("owner", request));
  await storageEvent({ key: "cadence.daily-brief.settings-revision.v1", newValue: "2" });
  await complete(ready("Withdrawn advice"));
  expect(text()).toBe("");
});
it("preserves pending and ready briefings when focus returns to an unchanged account", async () => {
  const { request, complete } = heldRequest();
  await launch(client("owner", request));
  await focus();
  expect(text()).toContain("Preparing today’s");
  await complete(ready("Keep this briefing"));
  await focus();
  expect(text()).toContain("Keep this briefing");
  expect(request).toHaveBeenCalledTimes(1);
});
it.each(["accountRef", "localDate", "timezone", "revision", "configurationRevision", "enabled", "unavailable"])("withdraws the briefing when focus detects a changed %s", async (field) => {
  const request = briefRequest("Original advice", 120_000);
  const { settings: initial, preferences, adapter } = await mockedPreferences(request);
  await launch(adapter);
  expect(text()).toContain("Original advice");
  if (field === "unavailable") preferences.mockRejectedValue(new Error("revoked"));
  else preferences.mockResolvedValue({ ...initial, [field]: field === "enabled" ? false : field === "revision" ? 2 : "changed" });
  request.mockImplementation(() => new Promise(() => {}));
  await focusSettled();
  expect(text()).not.toContain("Original advice");
  // A new local day or account has its own automatic start; other changes stay hidden.
  expect(request).toHaveBeenCalledTimes(field === "localDate" || field === "accountRef" ? 2 : 1);
});
it("keeps explicit retry available after a pending lease without automatic polling", async () => {
  const request = replies(new Error("offline"), { state: "pending" }, ready("Recovered briefing", 120_000));
  await launch(client("owner", request));
  await press("Try again");
  expect(text()).toContain("Try again shortly");
  await advance(80_000);
  expect(request).toHaveBeenCalledTimes(2);
  await press("Try again");
  expect(request).toHaveBeenCalledTimes(3);
  expect(text()).toContain("Recovered briefing");
});

it.each([false, true])("preserves daily admission and dismissal across rollout and rollback (dismissed=%s)", async (dismissed) => {
  const request = briefRequest("Reviewed briefing", 120_000);
  const { settings, preferences, adapter } = await mockedPreferences(request);
  preferences.mockResolvedValue({ ...settings, configurationRevision: "before" });
  await launch(adapter);
  if (dismissed) await dismiss();
  const admission = localStorage.getItem(markerKey);
  expect(JSON.parse(admission!)).toMatchObject({ attempted: true, dismissed });
  for (const configurationRevision of ["after", "before"]) {
    preferences.mockResolvedValue({ ...settings, configurationRevision });
    await focus();
    await remount(adapter);
    expect(text()).toBe("Today’s brief");
    expect(localStorage.getItem(markerKey)).toBe(admission);
    expect(request).toHaveBeenCalledTimes(1);
  }
});

it("keeps offline desktop tracking free from generation attempts", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const preferences = vi.fn(), requestBrief = vi.fn();
  try {
    await render(<DailyBriefLauncher desktop client={{ ...client("owner"), preferences, requestBrief }} />);
    expect(text()).toBe("");
    expect(preferences).not.toHaveBeenCalled();
    expect(requestBrief).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
  } finally { vi.restoreAllMocks(); }
});

// Ticket 168 regressions: navigation, dropped delivery, parallel tabs and bounded loading.

it("reattaches a remounted launcher to the in-flight attempt instead of losing it", async () => {
  const { request, complete } = heldRequest();
  const adapter = client("owner", request);
  await launch(adapter);
  expect(text()).toContain("Preparing today’s");
  await remount(adapter);
  expect(text()).toContain("Preparing today’s");
  await complete(ready("Survived navigation", 120_000));
  expect(text()).toContain("Survived navigation");
  expect(request).toHaveBeenCalledTimes(1);
  await remount(adapter);
  expect(text()).toContain("Survived navigation");
  expect(request).toHaveBeenCalledTimes(1);
});

describe("advisor Phase 3: reopen, Refresh and move lines", () => {
  const refresh = () => act(async () => { buttonNamed("Refresh")!.click(); });
  const moveClient = () => ({ answer: vi.fn(), replan: vi.fn(), length: vi.fn(), preference: vi.fn(), readPreference: vi.fn() });

  it("reopens today's brief after Close from memory, with no new request", async () => {
    const request = briefRequest("Morning brief");
    await launch(client("owner", request));
    await dismiss();
    expect(text()).toBe("Today’s brief");
    await press("Today’s brief");
    expect(text()).toContain("Morning brief");
    expect(request).toHaveBeenCalledTimes(1);
    expect(marker()).toMatchObject({ dismissed: false });
  });

  it("asks the server for the saved brief when reopening after a reload", async () => {
    setMarker({ attempted: true, delivered: true, dismissed: true });
    const request = briefRequest("Saved brief");
    await launch(client("owner", request));
    expect(text()).toBe("Today’s brief");
    await press("Today’s brief");
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ retry: false }), expect.any(AbortSignal));
    expect(text()).toContain("Saved brief");
  });

  it("asks for move lines only when the client can answer them", async () => {
    const request = briefRequest("With moves");
    await launch({ ...client("owner", request), moves: moveClient() });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ features: ["move_lines_v1"] }), expect.any(AbortSignal));
    await render(null);
    localStorage.clear();
    const plain = briefRequest("Without moves");
    await launch(client("other", plain));
    expect(plain.mock.calls[0]![0]).not.toHaveProperty("features");
  });

  it("asks for opportunity lines only when the client can answer them (Task 7)", async () => {
    const request = briefRequest("With opportunities");
    await launch({ ...client("owner", request), moves: moveClient(), opportunities: fixtureBriefOpportunityClient() });
    expect(request).toHaveBeenCalledWith(expect.objectContaining({ features: ["move_lines_v1", "opportunity_lines_v1"] }), expect.any(AbortSignal));
  });

  it("refreshes in place and keeps the brief when a refresh is refused", async () => {
    const request = replies(ready("First brief"), ready("Second brief"), new DailyBriefRequestError("refresh_limit_reached"));
    await launch({ ...client("owner", request), moves: moveClient() });
    await refresh();
    expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ refresh: true, retry: false }));
    expect(text()).toContain("Second brief");
    await refresh();
    expect(text()).toContain("Second brief");
    expect(text()).toContain("used today’s refreshes");
  });

  it("keeps the refreshed brief when Timeline remounts", async () => {
    const request = replies(ready("First brief"), ready("Second brief"));
    const adapter = { ...client("owner", request), moves: moveClient() };
    await launch(adapter);
    await refresh();
    expect(text()).toContain("Second brief");
    await remount(adapter);
    expect(text()).toContain("Second brief");
    expect(text()).not.toContain("First brief");
    expect(request).toHaveBeenCalledTimes(2);
  });
});

it("offers recovery after a reload abandoned the automatic attempt", async () => {
  setMarker({ attempted: true, delivered: false, dismissed: false });
  const request = briefRequest("Recovered", 120_000);
  await launch(client("owner", request));
  expect(text()).toContain("did not finish loading");
  expect(request).not.toHaveBeenCalled();
  await press("Try again");
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ retry: true }), expect.any(AbortSignal));
  expect(text()).toContain("Recovered");
  expect(marker()).toEqual({ attempted: true, delivered: true, dismissed: false });
});

it("treats a server-completed but undelivered attempt as recoverable", async () => {
  const request = replies({ state: "already_attempted" }, ready("Delivered on retry", 120_000));
  await launch(client("owner", request));
  expect(text()).toContain("already started but not shown here");
  await press("Try again");
  expect(text()).toContain("Delivered on retry");
});

it("waits for another tab's attempt, then hides when that tab delivers", async () => {
  setMarker({ attempted: true, delivered: false, dismissed: false, pendingUntil: instant + 10_000 });
  const request = vi.fn();
  await launch(client("owner", request));
  expect(text()).toBe("");
  await advance(10_001);
  expect(text()).toContain("did not finish loading");
  setMarker({ attempted: true, delivered: true, dismissed: false });
  await storageEvent({ key: markerKey });
  expect(text()).toBe("Today’s brief");
  expect(request).not.toHaveBeenCalled();
});

it("hides a parallel tab's pending notice when the other tab delivers", async () => {
  const request = vi.fn(async (): Promise<DailyBriefResponse> => ({ state: "pending" }));
  await launch(client("owner", request));
  expect(text()).toContain("still being prepared");
  setMarker({ attempted: true, delivered: true, dismissed: false });
  await storageEvent({ key: markerKey });
  expect(text()).toBe("Today’s brief");
});

it("honors server retry timing before enabling the retry control", async () => {
  const request = replies(new DailyBriefRequestError("rate_limited", 30), ready("After waiting", 120_000));
  await launch(client("owner", request));
  expect(text()).toContain("Try again in about 30 seconds");
  expect(buttonNamed("Try again")!.disabled).toBe(true);
  await advance(30_000);
  expect(buttonNamed("Try again")!.disabled).toBe(false);
  expect(request).toHaveBeenCalledTimes(1);
});

it.each([
  ["timeout", "took too long", true],
  ["offline", "appear to be offline", true],
  ["unauthenticated", "Sign in again", false],
  ["context_changed", "changed while the brief was prepared", true],
  ["retry_exhausted", "retry limit has been reached", false],
])("distinguishes the %s outcome", async (code, message, retryable) => {
  await launch(client("owner", async () => { throw new DailyBriefRequestError(code); }));
  expect(text()).toContain(message);
  expect(container.querySelectorAll("button")).toHaveLength(retryable ? 2 : 1);
});

it("shows returned recovery guidance for unrecognized failures", async () => {
  await launch(client("owner", async () => { throw new DailyBriefRequestError("calendar_reconnect_required", undefined, "Reconnect Google Calendar in Settings."); }));
  expect(text()).toContain("Reconnect Google Calendar in Settings.");
});

it("never reopens a dismissed attempt after remount or delivery", async () => {
  const { request, complete } = heldRequest();
  const adapter = client("owner", request);
  await launch(adapter);
  await dismiss();
  await complete(ready("Dismissed advice", 120_000));
  await remount(adapter);
  expect(text()).toBe("");
  expect(marker()).toMatchObject({ dismissed: true });
  expect(request).toHaveBeenCalledTimes(1);
});

it("makes the automatic start after a failed preference read recovers on focus", async () => {
  const request = briefRequest("After recovery", 120_000);
  const { preferences, adapter } = await mockedPreferences(request);
  preferences.mockRejectedValueOnce(new DailyBriefRequestError("timeout"));
  await launch(adapter);
  expect(text()).toBe("");
  await focus();
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ retry: false }), expect.any(AbortSignal));
  expect(text()).toContain("After recovery");
});

it("isolates remembered attempts by account", async () => {
  const request = briefRequest("First account advice", 120_000);
  const adapter = client("first", request);
  await launch(adapter);
  expect(text()).toContain("First account advice");
  const switched = { ...adapter, preferences: async () => ({ ...(await adapter.preferences()), accountRef: "second" }), requestBrief: vi.fn(() => new Promise<DailyBriefResponse>(() => {})) };
  await launch(switched, { sessionKey: "second" });
  expect(text()).not.toContain("First account advice");
});

it("bounds a stalled web request and body decode even when a caller signal is supplied", async () => {
  const stalled = createWebDailyBriefClient(vi.fn<typeof fetch>(() => new Promise(() => {})));
  const request = stalled.requestBrief({ installationId: "synthetic", retry: false }, new AbortController().signal);
  const outcome = expect(request).rejects.toMatchObject({ code: "timeout" });
  await advance(75_000);
  await outcome;
  const stalledBody = createWebDailyBriefClient(vi.fn<typeof fetch>(async () => ({ ok: true, json: () => new Promise(() => {}) }) as Response));
  const preferences = stalledBody.preferences(new AbortController().signal);
  const preferencesOutcome = expect(preferences).rejects.toMatchObject({ code: "timeout" });
  await advance(15_000);
  await preferencesOutcome;
  const caller = new AbortController();
  const cancelled = stalled.preferences(caller.signal);
  caller.abort();
  await expect(cancelled).rejects.toMatchObject({ code: "cancelled" });
});

it("bounds a stalled installation lock", async () => {
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: () => new Promise(() => {}) } });
  try {
    const id = dailyBriefInstallationId(localStorage);
    const outcome = expect(id).rejects.toMatchObject({ code: "timeout" });
    await advance(5_000);
    await outcome;
  } finally {
    Reflect.deleteProperty(navigator, "locks");
  }
});

it("makes the next day's automatic start on a launcher left mounted overnight", async () => {
  const request = briefRequest("Today's advice", 120_000);
  const { settings, preferences, adapter } = await mockedPreferences(request);
  await launch(adapter);
  expect(request).toHaveBeenCalledTimes(1);
  preferences.mockResolvedValue({ ...settings, localDate: "2026-09-21" });
  await focusSettled();
  expect(request).toHaveBeenCalledTimes(2);
  await focusSettled();
  expect(request).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenLastCalledWith(expect.objectContaining({ retry: false }), expect.any(AbortSignal));
});

it("keeps another tab's newer claim when this tab's attempt settles", async () => {
  const { request, complete } = heldRequest();
  await launch(client("owner", request));
  const otherClaim = instant + 500_000;
  setMarker({ attempted: true, delivered: false, dismissed: false, pendingUntil: otherClaim });
  await complete({ state: "pending", retryAfterSeconds: 40 });
  expect(marker().pendingUntil).toBe(otherClaim);
  expect(text()).toContain("Try again in about 40 seconds");
  expect(buttonNamed("Try again")!.disabled).toBe(true);
});

it("cancels the previous account's in-flight attempt when the client changes", async () => {
  let firstSignal: AbortSignal | undefined;
  const first = client("first", (_input, signal) => { firstSignal = signal; return new Promise(() => {}); });
  await launch(first, { sessionKey: "first" });
  expect(firstSignal?.aborted).toBe(false);
  await launch(client("second", () => new Promise(() => {})), { sessionKey: "second" });
  expect(firstSignal?.aborted).toBe(true);
});

it("cancels an in-flight attempt on sign-out", async () => {
  let signal: AbortSignal | undefined;
  await launch(client("owner", (_input, value) => { signal = value; return new Promise(() => {}); }));
  await launch(null, { sessionKey: "local" });
  expect(signal?.aborted).toBe(true);
});

it("does not signal Timeline REST travel when a brief is ready (Path 3 closure)", async () => {
  const listener = vi.fn();
  window.addEventListener("cadence:brief-travel", listener);
  try {
    await launch(client("travel-owner"), { travelAccountId: "travel-owner" });
    expect(listener).not.toHaveBeenCalled();
    await focus();
    expect(listener).not.toHaveBeenCalled();
  } finally { window.removeEventListener("cadence:brief-travel", listener); }
});
it("drops pending output when a connected source is excluded in Settings (Tickets 239 and 306)", async () => {
  const { DailyBriefSettingsPanel } = await import("@/components/briefing/DailyBriefSettingsPanel");
  const { request, complete } = heldRequest();
  const none = { googleCalendar: false, outlookCalendar: false, icloudCalendar: false, hevy: false };
  const settings = { accountRef: "owner", available: true, enabled: true, includeCalendar: false, revision: 1, localDate: "2026-09-20", timezone: "America/New_York",
    useConnectedSources: true, excludedSources: none,
    sourceStatus: { googleCalendar: "not_connected", outlookCalendar: "not_connected", icloudCalendar: "not_connected", hevy: "ready" } as const };
  const updatePreferences = vi.fn(async (input: object) => ({ ...settings, ...input, revision: 2 }));
  const adapter: DailyBriefClient = { preferences: async () => settings, updatePreferences, requestBrief: request };
  await render(<><DailyBriefLauncher client={adapter} /><DailyBriefSettingsPanel client={adapter} /></>);
  const hevy = container.querySelector<HTMLInputElement>('input[aria-describedby="daily-brief-hevy-disclosure"]')!;
  expect(hevy.checked).toBe(true);
  await act(() => hevy.click());
  expect(updatePreferences).toHaveBeenCalledWith({ enabled: true, useConnectedSources: true, excludedSources: { ...none, hevy: true },
    includeReminderHistory: false, includeNotes: false });
  await act(async () => { await Promise.resolve(); });
  await complete(ready("Advice prepared with workout timing"));
  expect(text()).not.toContain("Advice prepared with workout timing");
});

describe("Ticket 272: the first brief waits up to 5 seconds for its travel conclusions", () => {
  const travelSettings = { enabled: true, mode: "walking" as const, baseLocationText: null, navigationPreference: "google_maps" as const,
    routingConsentAt: "2026-09-20T11:00:00Z", onboardingCompletedAt: null, updatedAt: "revision" };
  const travelView = (): TravelRoutesView => ({ accountId: "owner", mode: "walking", navigationPreference: "google_maps", settingsRevision: "revision",
    expiresAt: new Date(Date.now() + 300_000).toISOString(), conclusionsToken: "signed.token",
    evidence: { version: "1.0", journeyRef: "owner", legs: [], segments: [], occupiedSpans: [], collisions: [], completeTrip: false, finalAvailabilityAt: null } });
  function travelClient(routes: TravelClient["routes"], enabled = true): TravelClient {
    const loaded = { ...travelSettings, enabled };
    return { settings: { load: async () => loaded, save: async () => loaded }, configured: async () => true,
      readLocation: async () => ({ state: "denied" as const }), routes };
  }
  function TravelTimeline({ client: travel }: Readonly<{ client: TravelClient }>) {
    useTravelContext({ enabled: true, accountId: "owner", sourceKey: "source", localDate: "2026-09-20", client: travel, timezone: "America/New_York" });
    return null;
  }
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  /** Mounts a Timeline travel view beside the launcher; returns the launcher's request mock. */
  async function launchBeside(travel: TravelClient, brief: string) {
    const requestBrief = briefRequest(brief, 3_600_000);
    await render(<><TravelTimeline client={travel} /><DailyBriefLauncher client={client("owner", requestBrief)} travelAccountId="owner" /></>);
    return requestBrief;
  }
  beforeEach(() => {
    resetTravelViewCacheForTest();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    Object.defineProperty(document, "hidden", { configurable: true, value: false });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("does not wait for Timeline REST travel or attach REST travelConclusions (Path 3 closure)", async () => {
    let answer!: (value: TravelRoutesView) => void;
    const routes = vi.fn<TravelClient["routes"]>(() => new Promise((resolve) => { answer = resolve; }));
    const requestBrief = await launchBeside(travelClient(routes), "Brief without REST travel");
    await tick(0);
    expect(requestBrief).toHaveBeenCalledOnce();
    expect(requestBrief.mock.calls[0]![0]).not.toHaveProperty("travelConclusions");
    expect(text()).toContain("Brief without REST travel");
    await tick(1_000);
    expect(routes).toHaveBeenCalledOnce();
    await act(async () => { answer(travelView()); await vi.advanceTimersByTimeAsync(0); });
    expect(routes).toHaveBeenCalledOnce();
  });

  it("sends the brief immediately without waiting when Timeline REST travel is pending (Path 3 closure)", async () => {
    const routes = vi.fn<TravelClient["routes"]>(() => new Promise(() => {}));
    const requestBrief = await launchBeside(travelClient(routes), "Brief on time");
    await tick(0);
    expect(requestBrief).toHaveBeenCalledOnce();
    expect(requestBrief.mock.calls[0]![0]).not.toHaveProperty("travelConclusions");
  });

  it("does not wait when travel is known to be off", async () => {
    const routes = vi.fn<TravelClient["routes"]>(async () => travelView());
    const travel = travelClient(routes, false);
    await render(<TravelTimeline client={travel} />);
    await tick(350);
    const requestBrief = await launchBeside(travel, "Brief without travel");
    await tick(0);
    expect(requestBrief).toHaveBeenCalledOnce();
    expect(requestBrief.mock.calls[0]![0]).not.toHaveProperty("travelConclusions");
    expect(routes).not.toHaveBeenCalled();
  });

  it("stops waiting as soon as the request finds travel off", async () => {
    const routes = vi.fn<TravelClient["routes"]>(async () => travelView());
    const requestBrief = await launchBeside(travelClient(routes, false), "Brief without travel");
    await tick(350);
    expect(requestBrief).toHaveBeenCalledOnce();
    expect(routes).not.toHaveBeenCalled();
  });

  it("does not wait without a Timeline travel view or a travel account", async () => {
    const requestBrief = briefRequest("Brief without travel", 3_600_000);
    await launch(client("owner", requestBrief), { travelAccountId: "owner" });
    await tick(0);
    expect(requestBrief).toHaveBeenCalledOnce();
  });
});
