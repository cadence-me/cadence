// @vitest-environment jsdom
import { act, type ComponentProps, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findButton as buttonNamed, installDomStubs, mount, setValue } from "./helpers/dom-test-harness";
import { TravelSettingsPanel } from "@/components/settings/TravelSettingsPanel";
import { dismissTravelLeaveQuestion, resetTravelHabitMemoryForTest, travelLeaveQuestionDismissed } from "@/lib/ui/travel-habits";
import type { TravelSettings } from "@cadence/core/types/travel";
import { ExternalEventDetails } from "@/components/timeline/ExternalEventDetails";
import { validateExternalEventSnapshot } from "@cadence/core/services/external-event-validation";
import snapshotFixture from "./fixtures/external-event-snapshot.valid.json";
import { LEAVE_REMINDER_SWITCH, type LeaveReminderDeviceNotifications } from "@cadence/core/services/departure-phrases";
import type { LeaveReminderClient } from "@/lib/ui/leave-reminders";
import type { HomeLookupClient, HomeLookupResult } from "@/lib/ui/home-lookup";
import { HOME_LOOKUP_LABEL, HOME_LOOKUP_MESSAGES, HOME_LOOKUP_TRAVEL_FIRST } from "@/components/settings/HomeCurrentLocation";
import { SETTINGS_SAVED, SETTINGS_SAVING, SETTINGS_UNDONE } from "@/components/settings/settings-result";

/** Travel settings as loaded; travel off with no consent unless overridden. */
const travel = (overrides: Partial<TravelSettings> = {}): TravelSettings => ({ enabled: false, baseLocationText: null, mode: "walking",
  navigationPreference: "google_maps", routingConsentAt: null, onboardingCompletedAt: null, updatedAt: "2026-09-21T12:00:00Z", ...overrides });
const travelOn = travel({ enabled: true, navigationPreference: null, routingConsentAt: "2026-09-21T12:00:00Z" });
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1";
const desktopSteps = "To use your current position, turn on Cadence in System Settings › Privacy & Security › Location Services, then choose Check again.";
const fallback = "Saved places and Calendar trips keep working without device location.";
const macBlocked = "Device location: blocked. Allow it in System Settings › Privacy & Security › Location Services › Cadence.";
const prompting = () => vi.fn(async () => ({ state: "prompt" as const }));
const toggleOf = (container: HTMLElement) => container.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const modeOf = (container: HTMLElement) => container.querySelector<HTMLSelectElement>("select")!;
const homeOf = (container: HTMLElement) => container.querySelector<HTMLInputElement>("input:not([type])")!;
const choose = (select: HTMLSelectElement, value: string) => act(async () => setValue(select, value));
const clickToggle = (container: HTMLElement) => act(async () => toggleOf(container).click());

/** The visible text of every live region in the panel. Travel's main section has one; empty regions are skipped. */
function resultLines(container: HTMLElement): string[] {
  return [...container.querySelectorAll('[role="status"]')].map((node) => node.textContent ?? "").filter(Boolean);
}
function mockPermissions(state: PermissionState | null, userAgent = "Mozilla/5.0 (Macintosh) Chrome/140") {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
  Object.defineProperty(navigator, "permissions", { configurable: true, value: state ? { query: async () => ({ state }) } : undefined });
}
type PanelOptions = Pick<ComponentProps<typeof TravelSettingsPanel>, "readLocation" | "readPermission" | "desktop" | "openLocationSettings" | "homeLookupClient">
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each test passes a save shaped for its own assertions.
  & { save?: (...args: any[]) => Promise<TravelSettings>; settings?: TravelSettings };
const cleanups: (() => unknown)[] = [];
/** Unmounts everything this test mounted, newest first; runs after each test. */
const unmountAll = async () => { while (cleanups.length) await cleanups.pop()!(); };
afterEach(unmountAll);
async function mountForTest(node: ReactNode) {
  const view = await mount(node);
  cleanups.push(view.unmount);
  return view.container;
}
async function renderPanel(options: PanelOptions) {
  const settings = options.settings ?? travel();
  return mountForTest(<TravelSettingsPanel client={{ load: async () => settings, save: options.save ?? (async () => settings) }} readLocation={options.readLocation} readPermission={options.readPermission} openLocationSettings={options.openLocationSettings} desktop={options.desktop} homeLookupClient={options.homeLookupClient} />);
}
const panelText = async (options: PanelOptions) => (await renderPanel(options)).textContent;

it("turns travel on in one click: consent and a foreground location request, no separate checkbox (Ticket 215)", async () => {
  const settings = travel({ navigationPreference: "apple_maps" });
  const save = vi.fn(async () => ({ ...settings, enabled: true, routingConsentAt: "2026-09-22T00:00:00Z" }));
  const readLocation = vi.fn(async () => ({ state: "denied" as const }));
  const container = await renderPanel({ readLocation, save, settings });
  expect(container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')).toHaveLength(1);
  expect(container.querySelectorAll("select")).toHaveLength(1);
  expect(container.querySelectorAll("input:not([type])")).toHaveLength(1);
  for (const absent of ["Check device location permission", "saved base", "Open locations in"]) expect(container.textContent).not.toContain(absent);
  expect(container.textContent).toContain("Google Maps");
  expect(readLocation).not.toHaveBeenCalledWith(true);
  await clickToggle(container);
  expect(readLocation).toHaveBeenCalledWith(true);
  expect(save).toHaveBeenCalledWith({ enabled: true, baseLocationText: null, mode: "walking", navigationPreference: "apple_maps",
    expectedUpdatedAt: settings.updatedAt, acceptRoutingDisclosure: true });
  expect(container.textContent).toContain("Estimates start from Home or your previous stop instead.");
  expect(container.textContent).toContain("not sent to the Daily Brief model");
});

it("puts usual travel first and keeps the toggle off until it is chosen, which saves at once (Ticket 303)", async () => {
  mockPermissions(null);
  const settings = travel({ mode: null, navigationPreference: null });
  const save = vi.fn(async (request: { mode: TravelSettings["mode"] }) => ({ ...settings, mode: request.mode, updatedAt: "2026-09-22T12:00:00Z" }));
  const container = await renderPanel({ readLocation: prompting(), settings, save });
  const toggle = toggleOf(container), mode = modeOf(container);
  // The choice Travel estimates depends on sits above it.
  expect(mode.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(toggle.disabled).toBe(true);
  expect(container.textContent).toContain("Choose your usual travel to turn on estimates.");
  expect([...mode.options].map((option) => option.textContent)).toEqual(["Choose", "Walking", "Cycling", "Transit", "Driving"]);
  await choose(mode, "transit");
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, mode: "transit", acceptRoutingDisclosure: false, expectedUpdatedAt: settings.updatedAt }));
  expect(toggle.disabled).toBe(false);
  expect(resultLines(container)).toEqual([SETTINGS_SAVED]);
});

it("saves Home on blur and on Enter, once per change, and usual travel as it changes, without changing the toggle (Ticket 303)", async () => {
  mockPermissions(null);
  const settings = travel({ enabled: true, routingConsentAt: "2026-09-21T12:00:00Z" });
  let revision = 0;
  const save = vi.fn(async (request: { enabled: boolean; baseLocationText: string | null; mode: TravelSettings["mode"] }) => ({ ...settings, ...request, updatedAt: `2026-09-22T12:00:0${++revision}Z` }));
  const readLocation = prompting();
  const container = await renderPanel({ readLocation, save, settings });
  expect(buttonNamed(container, "Save travel settings")).toBeUndefined();
  const home = homeOf(container);
  await act(() => { home.focus(); setValue(home, " 1 Example Street "); });
  expect(save).not.toHaveBeenCalled();
  await act(async () => { home.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); });
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, baseLocationText: "1 Example Street", mode: "walking", acceptRoutingDisclosure: true }));
  expect(home.value).toBe("1 Example Street");
  // Blur after Enter does not save the same text again.
  await act(async () => { home.blur(); });
  expect(save).toHaveBeenCalledTimes(1);
  await act(() => { home.focus(); setValue(home, "2 Example Street"); });
  await act(async () => { home.blur(); });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ baseLocationText: "2 Example Street", expectedUpdatedAt: "2026-09-22T12:00:01Z" }));
  await choose(modeOf(container), "cycling");
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true, baseLocationText: "2 Example Street", mode: "cycling", expectedUpdatedAt: "2026-09-22T12:00:02Z" }));
  expect(resultLines(container)).toEqual([SETTINGS_SAVED]);
  expect(readLocation).not.toHaveBeenCalledWith(true);
});

it("shows Saving… while a change saves, then Saved, in the section's one result line (Ticket 303)", async () => {
  mockPermissions(null);
  const settings = travelOn;
  let finish!: () => void;
  const save = vi.fn(() => new Promise<TravelSettings>((resolve) => { finish = () => resolve({ ...settings, mode: "driving" }); }));
  const container = await renderPanel({ readLocation: prompting(), save, settings });
  const mode = modeOf(container);
  await choose(mode, "driving");
  expect(mode.value).toBe("driving");
  expect(mode.disabled).toBe(false);
  expect(resultLines(container)).toEqual([SETTINGS_SAVING]);
  await act(async () => { finish(); });
  expect(resultLines(container)).toEqual([SETTINGS_SAVED]);
});

it.each([
  ["usual travel", "Usual travel could not save."],
  ["Home", "Home could not save."],
  ["Travel estimates", "Travel estimates could not turn off."],
] as const)("puts %s back to its saved value when the save fails, and says so (Ticket 303)", async (control, copy) => {
  mockPermissions(null);
  const save = vi.fn(async (): Promise<TravelSettings> => { throw new Error("conflict"); });
  const container = await renderPanel({ readLocation: prompting(), save, settings: { ...travelOn, baseLocationText: "1 Saved Street" } });
  const mode = modeOf(container), home = homeOf(container), toggle = toggleOf(container);
  if (control === "usual travel") await choose(mode, "driving");
  if (control === "Home") { await act(() => { home.focus(); setValue(home, "2 Typed Street"); }); await act(async () => { home.blur(); }); }
  if (control === "Travel estimates") await act(async () => toggle.click());
  expect(save).toHaveBeenCalledTimes(1);
  expect(mode.value).toBe("walking");
  expect(home.value).toBe("1 Saved Street");
  expect(toggle.checked).toBe(true);
  const [line] = resultLines(container);
  for (const part of [copy, "reload Settings if another device changed it", SETTINGS_UNDONE]) expect(line).toContain(part);
});

it("turning travel off in Settings removes the leave-question record with no Timeline mounted (Ticket 274)", async () => {
  mockPermissions(null);
  resetTravelHabitMemoryForTest();
  dismissTravelLeaveQuestion("owner", "2026-09-21");
  expect(window.sessionStorage.getItem("cadence:travel-leave-question")).not.toBeNull();
  const settings = { ...travelOn, baseLocationText: "1 Example Street" };
  const container = await renderPanel({ readLocation: prompting(), save: vi.fn(async () => ({ ...settings, enabled: false, routingConsentAt: null })), settings });
  await clickToggle(container);
  expect(window.sessionStorage.getItem("cadence:travel-leave-question")).toBeNull();
  expect(travelLeaveQuestionDismissed("owner", "2026-09-21")).toBe(false);
});

it("turns travel off without asking for location", async () => {
  mockPermissions(null);
  const settings = { ...travelOn, baseLocationText: "1 Example Street" };
  const save = vi.fn(async () => ({ ...settings, enabled: false, routingConsentAt: null }));
  const readLocation = prompting();
  const container = await renderPanel({ readLocation, save, settings });
  await clickToggle(container);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, acceptRoutingDisclosure: false, baseLocationText: "1 Example Street" }));
  expect(readLocation).not.toHaveBeenCalledWith(true);
});

describe("event location links", () => {
  const sourceEvent = () => ({ ...validateExternalEventSnapshot(snapshotFixture).events[0]!, location: "User source address" });
  function renderDetails(event: ReturnType<typeof sourceEvent>, onTravelCorrection?: (correction: unknown) => void) {
    cleanups.push(installDomStubs({ dialog: true }));
    return mountForTest(<ExternalEventDetails event={event} timezone="UTC" onClose={() => {}} onDismissAllDay={() => {}} onTravelCorrection={onTravelCorrection} />);
  }
  const setPlatform = (userAgent: string, platform: string) => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: userAgent });
    Object.defineProperty(navigator, "platform", { configurable: true, value: platform });
  };

  it.each([
    ["Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15", "Search in Apple Maps"],
    [IPHONE, "Search in Apple Maps"],
    ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140", "Search in Google Maps"],
    ["Mozilla/5.0 (Linux; Android 16) Chrome/140 Mobile", "Search in Google Maps"],
  ])("opens locations in the platform map app (%s)", async (userAgent, label) => {
    setPlatform(userAgent, "");
    const container = await renderDetails(sourceEvent());
    expect([...container.querySelectorAll("a")].some((element) => element.textContent === label)).toBe(true);
  });

  it("keeps journey corrections transient and builds a source-location search link", async () => {
    const event = { ...sourceEvent(), revision: { availability: "available" as const, providerEtag: "revision-1", providerUpdatedAt: null } };
    setPlatform("Mozilla/5.0 (X11; Linux x86_64) Chrome/140", "Linux x86_64");
    const corrected = vi.fn();
    const container = await renderDetails(event, corrected);
    const link = [...container.querySelectorAll("a")].find((element) => element.textContent === "Search in Google Maps")!;
    expect(new URL(link.href).searchParams.get("query")).toBe("User source address");
    expect(container.querySelector('select[name="travel_attendance"]')).toBeNull();
    await act(() => container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })));
    expect(corrected).toHaveBeenCalledWith({ eventId: event.id, revision: "revision-1", locationText: "User source address" });
  });
});

it.each([
  ["granted", "Device location: allowed."],
  ["prompt", "Device location: not yet allowed."],
  ["denied", "Device location: blocked. Allow location for this site in your browser’s site settings."],
] as const)("shows the web state line for %s", async (state, copy) => {
  mockPermissions(state);
  expect(await panelText({ readLocation: prompting() })).toContain(copy);
});

it("omits the web state line without the Permissions API", async () => {
  mockPermissions(null);
  expect(await panelText({ readLocation: prompting() })).not.toContain("Device location:");
});

it("shows iOS Safari hints", async () => {
  mockPermissions("prompt", IPHONE);
  expect(await panelText({ readLocation: prompting() })).toContain("Device location: not yet allowed. To stop Safari asking, tap AA, then Website Settings, then Location, then Allow.");
  await unmountAll();
  mockPermissions("denied", IPHONE);
  expect(await panelText({ readLocation: prompting() })).toContain("Allow it in Settings › Privacy & Security › Location Services › Safari Websites.");
});

it("reads desktop permission without requesting a position", async () => {
  mockPermissions(null);
  const readLocation = vi.fn(async () => ({ state: "denied" as const }));
  const readPermission = vi.fn(async () => "denied" as const);
  const container = await renderPanel({ readLocation, readPermission, desktop: true });
  expect(readPermission).toHaveBeenCalledOnce();
  expect(readLocation).not.toHaveBeenCalled();
  expect(container.textContent).toContain(macBlocked);
});

it.each(["available", "unavailable"] as const)("keeps the grant visible after a %s position read without starting another read", async (state) => {
  mockPermissions(null);
  const readPermission = vi.fn(async () => "granted" as const);
  let finish!: () => void;
  const position = state === "available" ? { state, latitude: 1, longitude: 1, accuracyMeters: 10, sampledAt: Date.now() } : { state, reason: "timeout" };
  const readLocation = vi.fn(() => new Promise<typeof position>((resolve) => { finish = () => resolve(position); }));
  const container = await renderPanel({ readLocation, readPermission, save: vi.fn(async () => travelOn), desktop: true });
  expect(readLocation).not.toHaveBeenCalled();
  await clickToggle(container);
  expect(readLocation).toHaveBeenCalledExactlyOnceWith(true);
  expect(container.textContent).toContain("Checking device location…");
  expect(container.textContent).toContain("Device location: allowed.");
  await act(async () => { finish(); });
  expect(container.textContent).toContain(state === "available" ? "A current position is available." : "Details: timeout.");
  expect(container.textContent).toContain("Device location: allowed.");
  if (state === "unavailable") {
    expect(container.textContent).toContain("Keep Cadence in front and choose Check again");
    expect(container.textContent).not.toContain("turn on Cadence in System Settings");
  }
  expect(readLocation).toHaveBeenCalledTimes(1);
  expect(readPermission).toHaveBeenCalledTimes(3); // Mount, save completion and position completion.
});

it("requests permission inside the toggle click without showing Saving…", async () => {
  mockPermissions("prompt");
  let finishLocate!: () => void;
  const readLocation = vi.fn((requestPermission: boolean) => requestPermission
    ? new Promise<{ state: "denied" }>((resolve) => { finishLocate = () => resolve({ state: "denied" }); })
    : Promise.resolve({ state: "prompt" as const }));
  let finishSave!: () => void;
  const settings = travel();
  const save = vi.fn(() => new Promise<TravelSettings>((resolve) => { finishSave = () => resolve({ ...settings, routingConsentAt: "2026-09-22T00:00:00Z" }); }));
  const container = await renderPanel({ readLocation, save, settings });
  act(() => toggleOf(container).click());
  expect(readLocation).toHaveBeenCalledWith(true);
  await act(async () => { await Promise.resolve(); });
  expect(readLocation.mock.invocationCallOrder.at(-1)!).toBeLessThan(save.mock.invocationCallOrder[0]!);
  await act(async () => { finishSave(); });
  expect(resultLines(container)).toEqual([`${SETTINGS_SAVED}. Checking device location…`]);
  expect(container.textContent).not.toContain("Saving…");
  await act(async () => { finishLocate(); });
  expect(resultLines(container)).toEqual(["Location access is off. Estimates start from Home or your previous stop instead."]);
});

it("shows a diagnostic reason only when the location request returns one", async () => {
  mockPermissions(null);
  const container = await renderPanel({ readLocation: vi.fn(async () => ({ state: "unavailable" as const, reason: "timeout" })) });
  await clickToggle(container);
  expect(container.textContent).toContain("Your device did not share a position. Estimates start from Home or your previous stop instead. Details: timeout.");
  await unmountAll();
  const denied = await renderPanel({ readLocation: vi.fn(async () => ({ state: "denied" as const })) });
  await clickToggle(denied);
  expect(denied.textContent).toContain("Location access is off.");
  expect(denied.textContent).not.toContain("Details:");
});

it("explains the manual macOS path when travel is on and location is not yet allowed (Ticket 165)", async () => {
  mockPermissions(null);
  const readLocation = vi.fn(async (requestPermission: boolean) => requestPermission ? { state: "unavailable" as const, reason: "timeout" } : { state: "prompt" as const });
  const openLocationSettings = vi.fn(async () => {});
  const container = await renderPanel({ readLocation, readPermission: async () => "prompt", desktop: true, settings: travelOn, openLocationSettings });
  expect(container.textContent).toContain("Device location: not yet allowed.");
  expect(container.textContent).toContain(desktopSteps);
  expect(container.textContent).toContain(fallback);
  expect(container.textContent).not.toContain("Allow it in System Settings");
  await act(async () => buttonNamed(container, "Open Location Services")!.click());
  expect(openLocationSettings).toHaveBeenCalledTimes(1);
  expect(readLocation).not.toHaveBeenCalledWith(true);
  await act(async () => buttonNamed(container, "Check again")!.click());
  expect(readLocation).toHaveBeenCalledWith(true);
  expect(container.textContent).toContain("Details: timeout.");
  expect(container.textContent).toContain(desktopSteps);
});

it("keeps the guidance in place and disables Check again while a retry runs", async () => {
  mockPermissions(null);
  let finish!: () => void;
  const readLocation = vi.fn((requestPermission: boolean) => requestPermission
    ? new Promise<{ state: "available"; latitude: number; longitude: number; accuracyMeters: number; sampledAt: number }>((resolve) => {
      finish = () => resolve({ state: "available", latitude: 1, longitude: 1, accuracyMeters: 10, sampledAt: Date.now() });
    })
    : Promise.resolve({ state: "denied" as const }));
  const container = await renderPanel({ readLocation, readPermission: async () => "denied", desktop: true, settings: travelOn, openLocationSettings: async () => {} });
  act(() => buttonNamed(container, "Check again")!.click());
  expect(container.textContent).toContain("Checking device location…");
  expect(buttonNamed(container, "Check again")!.disabled).toBe(true);
  await act(async () => { finish(); });
  expect(container.textContent).toContain("A current position is available. Cadence did not save it.");
  expect(container.textContent).not.toContain(desktopSteps);
});

it("waits for the toggle's own request before showing the guidance, then shows it after a timeout", async () => {
  mockPermissions(null);
  let finish!: () => void;
  const readLocation = vi.fn((requestPermission: boolean) => requestPermission
    ? new Promise<{ state: "unavailable"; reason: string }>((resolve) => { finish = () => resolve({ state: "unavailable", reason: "timeout" }); })
    : Promise.resolve({ state: "unavailable" as const }));
  const container = await renderPanel({ readLocation, readPermission: async () => "unavailable", desktop: true, save: vi.fn(async () => travelOn), openLocationSettings: async () => {} });
  expect(container.textContent).not.toContain(desktopSteps);
  await clickToggle(container);
  expect(container.textContent).toContain("Checking device location…");
  expect(container.textContent).not.toContain(desktopSteps);
  await act(async () => { finish(); });
  expect(container.textContent).toContain(desktopSteps);
  expect(container.textContent).toContain(fallback);
});

it("shows no guidance while travel is off or location is allowed", async () => {
  mockPermissions(null);
  const container = await renderPanel({ readLocation: vi.fn(async () => ({ state: "denied" as const })), readPermission: async () => "denied", desktop: true, openLocationSettings: async () => {} });
  expect(container.textContent).toContain(macBlocked);
  expect(buttonNamed(container, "Check again")).toBeUndefined();
  const position = { state: "available" as const, latitude: 1, longitude: 1, accuracyMeters: 10, sampledAt: Date.now() };
  await unmountAll();
  const allowed = await renderPanel({ readLocation: vi.fn(async () => position), readPermission: async () => "granted", desktop: true, settings: travelOn });
  expect(allowed.textContent).toContain("Device location: allowed.");
  expect(buttonNamed(allowed, "Check again")).toBeUndefined();
});

it("reports when System Settings cannot open", async () => {
  mockPermissions(null);
  const container = await renderPanel({ readLocation: vi.fn(async () => ({ state: "denied" as const })), readPermission: async () => "denied", desktop: true, settings: travelOn,
    openLocationSettings: vi.fn(async () => { throw new Error("closed"); }) });
  await act(async () => buttonNamed(container, "Open Location Services")!.click());
  expect(container.textContent).toContain("System Settings could not open. Open it from the Apple menu.");
});

it.each([
  ["denied", "Mozilla/5.0 (Macintosh) Chrome/140", "Allow location for this site in your browser’s site settings, then choose Check again."],
  ["prompt", "Mozilla/5.0 (Macintosh) Chrome/140", "Choose Check again and allow location when your browser asks."],
  ["denied", IPHONE, "Allow location in Settings › Privacy & Security › Location Services › Safari Websites, then choose Check again."],
  ["prompt", IPHONE, "Choose Check again and allow location. To stop Safari asking, tap AA, then Website Settings, then Location, then Allow."],
] as const)("gives browser guidance for %s (%s)", async (state, userAgent, copy) => {
  mockPermissions(state, userAgent);
  const container = await renderPanel({ readLocation: prompting(), settings: travelOn });
  expect(container.textContent).toContain(`Device location: ${state === "denied" ? "blocked" : "not yet allowed"}.`);
  expect(container.textContent).toContain(copy);
  expect(container.textContent).toContain(fallback);
  expect(buttonNamed(container, "Open Location Services")).toBeUndefined();
  expect(buttonNamed(container, "Check again")).toBeDefined();
});

// Ticket 279 (decision D3): the leave reminder switch and its readiness list in How you travel.
async function renderReminders(options: Readonly<{ settings?: TravelSettings; reminders?: Partial<LeaveReminderClient> | null; notifications?: LeaveReminderDeviceNotifications | null; desktop?: boolean }>) {
  mockPermissions(null);
  const settings = options.settings ?? { ...travelOn, baseLocationText: "1 Example Street" };
  const reminders = options.reminders === null ? null : { load: vi.fn(async () => ({ enabled: false })), save: vi.fn(async (enabled: boolean) => ({ enabled })), ...options.reminders };
  const readDeviceNotifications = vi.fn(async () => options.notifications === undefined ? "enabled" as const : options.notifications);
  const container = await mountForTest(<TravelSettingsPanel client={{ load: async () => settings, save: async () => settings, saveHabits: async () => settings }}
    readLocation={prompting()} desktop={options.desktop} leaveReminderClient={reminders} readDeviceNotifications={readDeviceNotifications} />);
  const box = () => [...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) => input.closest("label")?.textContent === LEAVE_REMINDER_SWITCH);
  const readiness = () => container.querySelector('[aria-label="What reminders need"]');
  return { container, reminders, readDeviceNotifications, box, readiness };
}

it("puts one off-by-default reminder switch in How you travel and saves it at once", async () => {
  const view = await renderReminders({});
  const section = [...view.container.querySelectorAll("section")].find((element) => element.querySelector("h3")?.textContent === "How you travel")!;
  expect(section.contains(view.box()!)).toBe(true);
  expect(view.box()!.checked).toBe(false);
  expect(view.box()!.disabled).toBe(false);
  for (const line of ["Notifications: Enabled on this device.", "Home: saved.", "Reminders estimate from Home or your previous stop, never from this device's position."]) {
    expect(view.readiness()?.textContent).toContain(line);
  }
  // Ticket 283 removed the Google-only sentence: Outlook and iCloud events get reminders too.
  expect(view.container.textContent).not.toContain("only Google Calendar events");
  expect(view.box()!.getAttribute("aria-describedby")).toBe(view.readiness()!.parentElement!.id);
  await act(async () => view.box()!.click());
  expect(view.reminders!.save).toHaveBeenLastCalledWith(true);
  expect(view.box()!.checked).toBe(true);
  expect(view.container.textContent).toContain("Reminder setting saved.");
  expect(view.readDeviceNotifications).toHaveBeenCalledTimes(2);
  await act(async () => view.box()!.click());
  expect(view.reminders!.save).toHaveBeenLastCalledWith(false);
  expect(view.box()!.checked).toBe(false);
});

it("shows the reminder switch's new value while it saves and puts it back on failure, in How you travel's one line (Ticket 303)", async () => {
  let fail!: () => void;
  const view = await renderReminders({ reminders: { save: vi.fn(() => new Promise<{ enabled: boolean }>((_resolve, reject) => { fail = () => reject(new Error("offline")); })) } });
  // Travel's main section and How you travel each have one live region; the switch shares How you travel's.
  expect(view.container.querySelectorAll('[role="status"]')).toHaveLength(2);
  await act(async () => view.box()!.click());
  expect(view.box()!.checked).toBe(true);
  expect(view.box()!.disabled).toBe(false);
  const section = view.box()!.closest("section")!;
  expect(section.querySelector("h3")!.textContent).toBe("How you travel");
  expect(section.querySelector('[role="status"]')!.textContent).toBe(SETTINGS_SAVING);
  await act(async () => { fail(); });
  expect(view.box()!.checked).toBe(false);
  expect(resultLines(view.container)).toEqual([`The reminder setting could not save. Try again. ${SETTINGS_UNDONE}`]);
});

it("shows what reminders still need: notifications, Home and Travel estimates", async () => {
  const off = { ...travelOn, enabled: false, routingConsentAt: null };
  const view = await renderReminders({ settings: off, notifications: "not_enabled" });
  expect(view.box()!.disabled).toBe(true);
  const text = view.readiness()!.textContent;
  expect(text).toContain("Turn on Travel estimates to use reminders.");
  expect(text).toContain("Notifications: Not enabled on this device. Turn on notifications");
  expect(text).toContain("Home: not saved. The day's first trip needs Home to get a reminder.");
  expect(view.readiness()!.querySelector("a")?.getAttribute("href")).toBe("#notifications");
  // A switch that is already on can still turn off while Travel estimates is off.
  await unmountAll();
  const on = await renderReminders({ settings: off, reminders: { load: async () => ({ enabled: true }) } });
  expect(on.box()!.checked).toBe(true);
  expect(on.box()!.disabled).toBe(false);
});

it("keeps the stored value when loading or saving fails", async () => {
  const failing = await renderReminders({ reminders: { save: vi.fn(async () => { throw new Error("offline"); }) } });
  await act(async () => failing.box()!.click());
  expect(failing.box()!.checked).toBe(false);
  expect(failing.container.textContent).toContain("The reminder setting could not save.");
  await unmountAll();
  const unloaded = await renderReminders({ reminders: { load: async () => { throw new Error("offline"); } } });
  expect(unloaded.box()!.disabled).toBe(true);
  expect(unloaded.container.textContent).toContain("The reminder setting could not load.");
});

it("names the Mac's start and System Settings on a linked Mac, and hides the switch on an unlinked one", async () => {
  const linked = await renderReminders({ desktop: true, notifications: "blocked" });
  expect(linked.readiness()!.textContent).toContain("Notifications: Blocked in System Settings.");
  expect(linked.readiness()!.textContent).toContain("This Mac reminds from its last estimate");
  expect(linked.readiness()!.textContent).not.toContain("never from this device's position");
  await unmountAll();
  expect((await renderReminders({ desktop: true, notifications: null })).readiness()!.textContent).not.toContain("Notifications:");
  await unmountAll();
  const unlinked = await renderReminders({ desktop: true, reminders: null });
  expect(unlinked.box()).toBeUndefined();
  expect(unlinked.container.textContent).not.toContain("Remind me when it is time to get ready to leave.");
});

describe("Use my current location for Home (Ticket 308)", () => {
  const here = { state: "available" as const, latitude: 41.8781136, longitude: -87.6297982, accuracyMeters: 18, sampledAt: Date.now() };
  const lookupButton = (container: HTMLElement) => buttonNamed(container, HOME_LOOKUP_LABEL);
  const lookupClient = (result: HomeLookupResult): HomeLookupClient & { lookup: ReturnType<typeof vi.fn> } => ({ lookup: vi.fn(async () => result) });

  it("explains that Travel estimates comes first until the disclosure is accepted", async () => {
    mockPermissions(null);
    const container = await renderPanel({ readLocation: vi.fn(async () => here), homeLookupClient: lookupClient({ kind: "address", address: "1 Example Street" }) });
    expect(lookupButton(container)).toBeUndefined();
    expect(container.textContent).toContain(HOME_LOOKUP_TRAVEL_FIRST);
    expect(homeOf(container).disabled).toBe(false);
  });

  it("reads the position once, fills Home from the lookup, focuses it and saves only on blur (Ticket 303)", async () => {
    mockPermissions("granted");
    const readLocation = vi.fn(async () => here);
    const save = vi.fn(async () => travelOn);
    const client = lookupClient({ kind: "address", address: "1 Example Street, Chicago, IL 60601, USA" });
    const container = await renderPanel({ readLocation, save, settings: travelOn, homeLookupClient: client });
    expect(container.textContent).not.toContain(HOME_LOOKUP_TRAVEL_FIRST);
    await act(async () => lookupButton(container)!.click());
    expect(readLocation).toHaveBeenCalledTimes(1);
    expect(readLocation).toHaveBeenCalledWith(true);
    expect(client.lookup).toHaveBeenCalledWith({ latitude: here.latitude, longitude: here.longitude, accuracyMeters: here.accuracyMeters });
    expect(homeOf(container).value).toBe("1 Example Street, Chicago, IL 60601, USA");
    expect(container.textContent).toContain(HOME_LOOKUP_MESSAGES.filled);
    expect(container.textContent).not.toContain("41.8781136");
    expect(save).not.toHaveBeenCalled();
    // The field takes focus so the person can check and edit the address before it saves.
    const home = homeOf(container);
    expect(document.activeElement).toBe(home);
    await act(() => { setValue(home, "1 Example Street, Apt 2, Chicago"); });
    expect(save).not.toHaveBeenCalled();
    await act(async () => { home.blur(); });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ baseLocationText: "1 Example Street, Apt 2, Chicago" }));
    expect(JSON.stringify(save.mock.calls)).not.toContain("41.8781136");
  });

  it.each([
    ["denied", { state: "denied" as const, reason: "permission_denied" }, HOME_LOOKUP_MESSAGES.denied],
    ["unavailable", { state: "unavailable" as const, reason: "timeout" }, HOME_LOOKUP_MESSAGES.unavailable],
    ["inaccurate", { state: "inaccurate" as const }, HOME_LOOKUP_MESSAGES.inaccurate],
  ])("shows one plain message for a %s position and keeps typing available", async (_name, position, copy) => {
    mockPermissions(null);
    const client = lookupClient({ kind: "address", address: "unused" });
    const container = await renderPanel({ readLocation: vi.fn(async () => position), settings: travelOn, homeLookupClient: client });
    await act(async () => lookupButton(container)!.click());
    expect(client.lookup).not.toHaveBeenCalled();
    expect(resultLines(container).filter((text) => text === copy)).toHaveLength(1);
    expect(homeOf(container).value).toBe("");
    expect(homeOf(container).disabled).toBe(false);
  });

  it.each([
    ["no address", { kind: "no_result" as const }, HOME_LOOKUP_MESSAGES.no_result],
    ["the rate limit", { kind: "rate_limited" as const }, HOME_LOOKUP_MESSAGES.rate_limited],
    ["an unavailable lookup", { kind: "unavailable" as const }, HOME_LOOKUP_MESSAGES.lookup_unavailable],
  ])("leaves Home unchanged after %s", async (_name, result, copy) => {
    mockPermissions(null);
    const container = await renderPanel({ readLocation: vi.fn(async () => here), settings: { ...travelOn, baseLocationText: "10 Typed Road" }, homeLookupClient: lookupClient(result) });
    await act(async () => lookupButton(container)!.click());
    expect(container.textContent).toContain(copy);
    expect(homeOf(container).value).toBe("10 Typed Road");
  });

  it("keeps typing only without a lookup client, as on a Mac in local mode", async () => {
    mockPermissions(null);
    const container = await renderPanel({ readLocation: vi.fn(async () => here), settings: travelOn, homeLookupClient: null, desktop: true });
    expect(lookupButton(container)).toBeUndefined();
    expect(container.textContent).not.toContain(HOME_LOOKUP_TRAVEL_FIRST);
    expect(homeOf(container).disabled).toBe(false);
  });
});
