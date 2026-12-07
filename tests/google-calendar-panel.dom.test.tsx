// @vitest-environment jsdom
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DailyBriefSettings } from "@cadence/core/types/daily-brief";
import type { ExternalEventSnapshotV1 } from "@cadence/core/types/external-event";

import { DailyBriefSettingsPanel } from "@/components/briefing/DailyBriefSettingsPanel";
import { GoogleCalendarPanel } from "@/components/settings/GoogleCalendarPanel";
import { calendarCallbackMessage } from "@/components/settings/WebGoogleCalendarPanel";
import { SETTINGS_SAVED, SETTINGS_SAVING, SETTINGS_UNDONE } from "@/components/settings/settings-result";
import { DEFAULT_CALENDAR_PREFERENCES, type CalendarConnectionView, type CalendarListEntry, type CalendarPreferences } from "@/lib/types/google-calendar";
import type { DailyBriefClient } from "@/lib/ui/daily-brief";
import type { GoogleCalendarAiConnectionView, GoogleCalendarCoordinator } from "@/lib/ui/google-calendar";
import { googleCalendarDualSectionState, settingsSectionLoad } from "@/lib/ui/settings-sections";
import { createDomMount, findButton, flush, type DomMount } from "./helpers/dom-test-harness";

let view: DomMount;
let container: HTMLDivElement;
const root = { render: (node: React.ReactNode) => view.root.render(node) };

beforeEach(() => {
  view = createDomMount();
  container = view.container;
});

afterEach(async () => {
  await view.unmount();
  vi.restoreAllMocks();
});

async function render(coordinator: GoogleCalendarCoordinator) {
  await act(() => root.render(
    <GoogleCalendarPanel
      coordinator={coordinator}
      refreshRange={{ startLocalDate: "2026-09-16", endLocalDate: "2026-09-23" }}
    />,
  ));
  await vi.waitFor(() => expect(container.textContent).toContain("Work"));
}

async function renderAsync(element: React.ReactElement) {
  await view.render(element);
  await flush();
}

function checkbox(label: string) {
  const element = [...container.querySelectorAll("label")].find((node) => node.textContent?.includes(label))?.querySelector<HTMLInputElement>("input");
  if (!element) throw new Error(`Missing checkbox: ${label}`);
  return element;
}

function button(label: string) {
  const element = findButton(container, label);
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}

function statusLines(): string[] {
  return [...container.querySelectorAll('[role="status"]')].map((node) => node.textContent ?? "").filter(Boolean);
}

function connection(preferences: CalendarPreferences = defaults()): CalendarConnectionView {
  return { accountId: "account-a", status: "connected", generation: 2, selectionRevision: 3, preferences };
}

function defaults(): CalendarPreferences {
  return { selectedCalendarIds: ["work"], hiddenCalendarIds: [], visible: true, showAllDay: true };
}

function disconnectedConnection(): CalendarConnectionView {
  return { ...connection(), status: "disconnected" };
}

function reconnectConnection(): CalendarConnectionView {
  return { ...connection(), status: "reconnect_required" };
}

function snapshot(): ExternalEventSnapshotV1 {
  const capability = { support: "supported", permission: "granted", availability: "available" } as const;
  return {
    schemaVersion: "1.0.0", adapterVersion: "google-calendar-v1", accountId: "account-a", connectionGeneration: 2, source: "google_calendar",
    requestedRange: { startLocalDate: "2026-09-16", endLocalDate: "2026-09-23", timezone: "America/New_York", selectedCalendarIds: ["work"] },
    fetchedAt: "2026-09-16T14:00:00Z", completeness: "complete",
    freshness: { state: "current", refreshedAt: "2026-09-16T14:00:00Z", label: "Calendar current", canAssertNoOverlap: true },
    capabilities: { calendar_listing: capability, timed_events: capability, all_day_events: capability, recurrence: capability, details: capability, source_links: capability },
    coverage: [], failures: [], events: [], tombstones: [],
  };
}

function coordinator(overrides: Partial<GoogleCalendarCoordinator> = {}): GoogleCalendarCoordinator {
  return {
    getConnection: vi.fn(async () => connection()),
    beginConnect: vi.fn(async () => undefined),
    listCalendars: vi.fn(async (): Promise<readonly CalendarListEntry[]> => [
      { id: "work", name: "Work", timezone: "America/New_York", primary: true, selected: true, accessRole: "owner" },
      { id: "personal", name: "Personal", timezone: "America/New_York", primary: false, selected: false, accessRole: "reader" },
    ]),
    savePreferences: vi.fn(async (preferences) => connection(preferences)),
    refreshEvents: vi.fn(async () => snapshot()),
    disconnect: vi.fn(async () => ({ view: disconnectedConnection(), revocationFailed: false })),
    ...overrides,
  };
}

describe("GoogleCalendarPanel", () => {
  it("offers explicit wrong-account cleanup without revoking the grant", async () => {
    const adapter = coordinator({ getConnection: vi.fn(async () => disconnectedConnection()) });
    const range = { startLocalDate: "2026-09-16", endLocalDate: "2026-09-23" };
    const openExternalUrl = vi.fn(async () => undefined);
    await act(() => root.render(<GoogleCalendarPanel coordinator={adapter} refreshRange={range} wrongAccount openExternalUrl={openExternalUrl} />));
    const link = container.querySelector<HTMLAnchorElement>('a[href="https://myaccount.google.com/connections"]');
    expect(link?.textContent).toBe("Google Account connections");
    expect(container.textContent).toContain("same Google account");
    expect(container.textContent).toContain("entire Calendar project");
    expect(container.textContent).toContain("other Cadence accounts or devices");
    await act(() => link!.click());
    expect(openExternalUrl).toHaveBeenCalledWith("https://myaccount.google.com/connections");
    expect(adapter.disconnect).not.toHaveBeenCalled();
    await act(() => root.render(<GoogleCalendarPanel coordinator={adapter} refreshRange={range} wrongAccount={false} />));
    expect(container.querySelector("a")).toBeNull();
  });

  it("ignores an old account calendar list and reloads after a native callback", async () => {
    let finish!: (value: readonly CalendarListEntry[]) => void;
    const old = coordinator({ listCalendars: vi.fn(() => new Promise<readonly CalendarListEntry[]>((resolve) => { finish = resolve; })) });
    const getConnection = vi.fn(async () => disconnectedConnection());
    const next = coordinator({ getConnection });
    const range = { startLocalDate: "2026-09-16", endLocalDate: "2026-09-23" };
    await act(() => root.render(<GoogleCalendarPanel coordinator={old} refreshRange={range} />));
    await act(() => root.render(<GoogleCalendarPanel coordinator={next} refreshRange={range} />));
    await act(() => finish([{ id: "secret", name: "Old account calendar", timezone: "UTC", primary: false, selected: true, accessRole: "owner" }]));
    expect(container.textContent).not.toContain("Old account calendar");
    getConnection.mockResolvedValue(connection());
    await act(() => root.render(<GoogleCalendarPanel coordinator={next} refreshRange={range} refreshVersion={1} />));
    expect(container.textContent).toContain("Work");
    expect(container.textContent).not.toContain("Old account calendar");
  });

  it("clears the browser handoff message after cancelled and successful native callbacks", async () => {
    const getConnection = vi.fn(async () => disconnectedConnection());
    const adapter = coordinator({ getConnection });
    const range = { startLocalDate: "2026-09-16", endLocalDate: "2026-09-23" };
    await act(() => root.render(<GoogleCalendarPanel coordinator={adapter} refreshRange={range} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Google Calendar is not connected."));

    await act(() => button("Connect Google Calendar").click());
    expect(container.textContent).toContain("Continue in your browser to connect Google Calendar.");

    await act(() => root.render(<GoogleCalendarPanel coordinator={adapter} refreshRange={range} refreshVersion={1} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Google Calendar is not connected."));
    expect(container.textContent).not.toContain("Continue in your browser to connect Google Calendar.");

    await act(() => button("Connect Google Calendar").click());
    getConnection.mockResolvedValue(connection());
    await act(() => root.render(<GoogleCalendarPanel coordinator={adapter} refreshRange={range} refreshVersion={2} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Google Calendar connected."));
    expect(container.textContent).toContain("Work");
    expect(container.textContent).not.toContain("Continue in your browser to connect Google Calendar.");
  });

  it("saves each display and selection change as it happens, then reloads the list (Ticket 303)", async () => {
    const adapter = coordinator();
    await render(adapter);
    expect([...container.querySelectorAll("button")].some((node) => node.textContent?.trim() === "Save Calendar settings")).toBe(false);

    await act(async () => checkbox("Show Google Calendar events").click());
    expect(adapter.savePreferences).toHaveBeenLastCalledWith({ ...defaults(), visible: false });
    await act(async () => checkbox("Visible on Timeline").click());
    expect(adapter.savePreferences).toHaveBeenLastCalledWith({ ...defaults(), visible: false, hiddenCalendarIds: ["work"] });
    await act(async () => checkbox("Visible on Timeline").click());
    await act(async () => checkbox("Personal").click());
    expect(adapter.savePreferences).toHaveBeenLastCalledWith({
      selectedCalendarIds: ["work", "personal"], hiddenCalendarIds: [], visible: false, showAllDay: true,
    });
    expect(adapter.savePreferences).toHaveBeenCalledTimes(4);
    expect(adapter.listCalendars).toHaveBeenCalledTimes(5);
    expect(statusLines()).toEqual([SETTINGS_SAVED]);
  });

  it("shows Saving… and saves only the newest choice made while a save runs", async () => {
    let finish!: () => void;
    const adapter = coordinator();
    vi.mocked(adapter.savePreferences).mockImplementationOnce((preferences) => new Promise((resolve) => { finish = () => resolve(connection(preferences)); }));
    await render(adapter);
    await act(async () => checkbox("Show Google Calendar events").click());
    expect(statusLines()).toEqual([SETTINGS_SAVING]);
    expect(checkbox("Show Google Calendar events").disabled).toBe(false);
    await act(async () => checkbox("Show all-day Google Calendar events").click());
    await act(async () => checkbox("Show Google Calendar events").click());
    expect(adapter.savePreferences).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); });
    expect(adapter.savePreferences).toHaveBeenCalledTimes(2);
    expect(adapter.savePreferences).toHaveBeenLastCalledWith({ ...defaults(), visible: true, showAllDay: false });
    expect(checkbox("Show all-day Google Calendar events").checked).toBe(false);
    expect(statusLines()).toEqual([SETTINGS_SAVED]);
  });

  it("puts a choice back to its saved value when the save fails, and says so", async () => {
    const adapter = coordinator({ savePreferences: vi.fn(async () => { throw new Error("private provider detail"); }) });
    await render(adapter);
    await act(async () => checkbox("Personal").click());
    expect(checkbox("Personal").checked).toBe(false);
    expect(statusLines()).toEqual([`Google Calendar settings could not save. Try again. ${SETTINGS_UNDONE}`]);
    expect(container.textContent).not.toContain("private provider detail");
  });

  it("refreshes the supplied inclusive range and disconnects with the cross-device explanation", async () => {
    const adapter = coordinator();
    await render(adapter);

    await act(() => button("Refresh Google Calendar").click());
    await vi.waitFor(() => expect(adapter.refreshEvents).toHaveBeenCalledWith(
      { startLocalDate: "2026-09-16", endLocalDate: "2026-09-23" },
      { force: true },
    ));
    expect(container.textContent).toContain("No Google Calendar events to show. Calendar current.");

    await act(() => button("Disconnect Google Calendar").click());
    expect(adapter.disconnect).not.toHaveBeenCalled();
    await act(() => button("Disconnect").click());
    await vi.waitFor(() => expect(adapter.disconnect).toHaveBeenCalledOnce());
    expect(container.textContent).toContain("Other devices stop refreshing after they receive this account change.");
  });

  it("asks before disconnecting, in the destructive style, and Cancel keeps the connection", async () => {
    const adapter = coordinator();
    await render(adapter);
    const trigger = button("Disconnect Google Calendar");
    expect(trigger.className).toContain("product-action-danger");
    await act(() => trigger.click());
    const question = container.querySelector('[role="group"][aria-label="Disconnect Google Calendar"]')!;
    expect(question.textContent).toContain("Disconnect Google Calendar?");
    expect(button("Disconnect").className).toContain("product-action-danger");
    expect(document.activeElement).toBe(button("Cancel"));
    await act(() => button("Cancel").click());
    expect(adapter.disconnect).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(button("Disconnect Google Calendar"));
  });

  it("keeps selection compact and drafts intact across searching, hiding, and Escape", async () => {
    const adapter = coordinator();
    await render(adapter);
    const details = container.querySelector("details")!;
    const summary = container.querySelector("summary")!;
    expect(details.open).toBe(false);
    expect(summary.textContent).toContain("Work");
    await act(() => summary.click());
    const search = container.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "PERSONAL");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelector('input[aria-label="Visible on Timeline: Work"]')).toBeNull();
    await act(async () => checkbox("Personal").click());
    expect(summary.textContent).toContain("WorkPersonal");
    expect(adapter.savePreferences).toHaveBeenCalledWith({ ...defaults(), selectedCalendarIds: ["work", "personal"] });
    // The list reload after a save keeps the search and the open field.
    expect(search.value).toBe("PERSONAL");
    expect(details.open).toBe(true);
    await act(() => search.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it("reloads discovery without saved calendars", async () => {
    const adapter = coordinator({ getConnection: vi.fn(async () => connection({ ...defaults(), selectedCalendarIds: [] })) });
    await render(adapter);
    await act(() => button("Refresh Google Calendar").click());
    expect(adapter.listCalendars).toHaveBeenCalledTimes(2);
    expect(adapter.refreshEvents).not.toHaveBeenCalled();
    expect(checkbox("Personal").checked).toBe(false);
    expect(container.textContent).toContain("Calendar list updated. Choose calendars to show their events.");
  });

  it("retains selections and reports discovery failures, including after a successful save", async () => {
    const adapter = coordinator();
    await render(adapter);
    vi.mocked(adapter.listCalendars).mockRejectedValue(new Error("private provider detail"));
    await act(() => button("Refresh Google Calendar").click());
    expect(checkbox("Work").checked).toBe(true);
    expect(adapter.refreshEvents).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Google Calendar did not refresh.");
    await act(async () => checkbox("Show all-day Google Calendar events").click());
    expect(container.textContent).toContain("Saved. The calendar list did not reload. Try Refresh Google Calendar.");
    expect(container.textContent).not.toContain("private provider detail");
  });

  it("keeps provider errors private and offers reconnect when required", async () => {
    const adapter = coordinator({
      getConnection: vi.fn(async () => reconnectConnection()),
      beginConnect: vi.fn(async () => { throw new Error("raw OAuth provider detail"); }),
    });
    await act(() => root.render(<GoogleCalendarPanel coordinator={adapter} refreshRange={{ startLocalDate: "2026-09-16", endLocalDate: "2026-09-23" }} />));
    await vi.waitFor(() => expect(container.textContent).toContain("needs reconnection"));

    await act(() => button("Reconnect Google Calendar").click());
    await vi.waitFor(() => expect(container.textContent).toContain("Google Calendar could not start connecting. Try again."));
    expect(container.textContent).not.toContain("raw OAuth provider detail");
  });
});

describe("GoogleCalendarPanel autosave", () => {
  it("persists a calendar setting changed during the previous save's calendar reload", async () => {
    let stored = DEFAULT_CALENDAR_PREFERENCES;
    const current = (): CalendarConnectionView => ({ accountId: "account", status: "connected", generation: 1, selectionRevision: 1, preferences: stored });
    const listCalendars = vi.fn<GoogleCalendarCoordinator["listCalendars"]>().mockResolvedValue([]);
    const adapter: GoogleCalendarCoordinator = {
      getConnection: async () => current(), listCalendars,
      savePreferences: async (preferences: CalendarPreferences) => { stored = preferences; return current(); },
      beginConnect: vi.fn(), refreshEvents: vi.fn(), disconnect: vi.fn(),
    };
    await view.render(<GoogleCalendarPanel coordinator={adapter} refreshRange={{ startLocalDate: "2026-05-01", endLocalDate: "2026-05-08" }} />);
    const reload = Promise.withResolvers<readonly []>();
    listCalendars.mockImplementationOnce(() => reload.promise);
    await act(async () => checkbox("Show Google Calendar events").click());
    expect(stored.visible).toBe(false);
    expect(listCalendars).toHaveBeenCalledTimes(2);
    await act(async () => checkbox("Show all-day Google Calendar events").click());
    await act(async () => reload.resolve([]));
    expect(stored).toMatchObject({ visible: false, showAllDay: false });
  });
});

describe("web Calendar callback messages", () => {
  it("maps callback codes to fixed guidance and drops unrecognized callback text", () => {
    expect(calendarCallbackMessage("same_account_required")).toContain("same Google account");
    expect(calendarCallbackMessage("consent_denied")).toContain("permission was not granted");
    expect(calendarCallbackMessage("reconnect_required")).toContain("Reconnect");
    expect(calendarCallbackMessage("provider raw error")).toBeUndefined();
  });
});

const RANGE = { startLocalDate: "2026-11-25", endLocalDate: "2026-12-02", timezone: "America/New_York" } as const;

const CALENDARS: readonly CalendarListEntry[] = [
  { id: "primary", name: "Primary", timezone: "America/New_York", primary: true, selected: true, accessRole: "owner" },
  { id: "work", name: "Work", timezone: "America/New_York", primary: false, selected: false, accessRole: "writer" },
];

function makeView(
  status: CalendarConnectionView["status"],
  selectedCalendarIds: string[] = [],
  extra: Partial<GoogleCalendarAiConnectionView> = {},
): GoogleCalendarAiConnectionView {
  return {
    accountId: "user-1",
    status,
    generation: 1,
    selectionRevision: 1,
    preferences: { selectedCalendarIds, hiddenCalendarIds: [], visible: true, showAllDay: true },
    ...extra,
  };
}

function makeDualCoordinator(options: Readonly<{
  timeline: CalendarConnectionView;
  ai: GoogleCalendarAiConnectionView;
  syncResult?: Readonly<{ view: CalendarConnectionView; hiddenCalendarsSkipped: number }>;
}>): GoogleCalendarCoordinator {
  return {
    getConnection: vi.fn(async () => options.timeline),
    beginConnect: vi.fn(async () => {}),
    listCalendars: vi.fn(async () => CALENDARS),
    savePreferences: vi.fn(async (preferences) => ({ ...options.timeline, preferences })),
    refreshEvents: vi.fn(async () => { throw new Error("unused"); }),
    disconnect: vi.fn(async () => ({ view: makeView("disconnected"), revocationFailed: false })),
    ai: {
      getConnection: vi.fn(async () => options.ai),
      beginConnect: vi.fn(async () => {}),
      listCalendars: vi.fn(async () => CALENDARS),
      savePreferences: vi.fn(async (preferences) => ({ ...options.ai, preferences })),
      syncFromTimeline: vi.fn(async () => options.syncResult ?? {
        view: makeView("connected", options.timeline.preferences.selectedCalendarIds),
        hiddenCalendarsSkipped: 0,
      }),
      disconnect: vi.fn(async () => ({ view: makeView("disconnected"), revocationFailed: false })),
    },
  };
}

describe("googleCalendarDualSectionState (Q6 status pills)", () => {
  it("reports Not connected, Timeline only, AI only, Timeline & AI, and Needs reconnection", () => {
    const disc = settingsSectionLoad(makeView("disconnected"), false);
    const conn = settingsSectionLoad(makeView("connected", ["primary"]), false);
    const reconn = settingsSectionLoad(makeView("reconnect_required"), false);

    expect(googleCalendarDualSectionState(disc, disc)).toEqual({ text: "Not connected", on: false, attention: false });
    expect(googleCalendarDualSectionState(conn, disc)).toEqual({ text: "Timeline only", on: true, attention: false });
    expect(googleCalendarDualSectionState(disc, conn)).toEqual({ text: "AI only", on: true, attention: false });
    expect(googleCalendarDualSectionState(conn, conn)).toEqual({ text: "Timeline & AI", on: true, attention: false });
    expect(googleCalendarDualSectionState(conn, reconn)).toEqual({ text: "Needs reconnection", on: true, attention: true });
    expect(googleCalendarDualSectionState(reconn, disc)).toEqual({ text: "Needs reconnection", on: true, attention: true });
  });
});

describe("GoogleCalendarPanel dual-grant UX (Q3, Q4, Q6)", () => {
  it("renders collapsed AI pills picker with simple checkboxes only (no Visible on Timeline)", async () => {
    const coordinator = makeDualCoordinator({
      timeline: makeView("connected", ["primary"]),
      ai: makeView("connected", ["primary"]),
    });

    await renderAsync(<GoogleCalendarPanel coordinator={coordinator} refreshRange={RANGE} />);

    const aiPicker = container.querySelector<HTMLElement>("[data-testid='ai-calendar-picker']")!;
    expect(aiPicker).toBeTruthy();
    expect(aiPicker.textContent).toContain("Primary");
    expect(aiPicker.querySelectorAll("input[type='checkbox']")).toHaveLength(0);

    const toggleBtn = Array.from(aiPicker.querySelectorAll("button")).find((b) => b.textContent === "Change calendars")!;
    await act(async () => { toggleBtn.click(); });

    expect(aiPicker.querySelectorAll("input[type='checkbox']")).toHaveLength(2);
    expect(aiPicker.textContent).not.toMatch(/Visible on Timeline/i);
  });

  it("shows one-time hidden-calendar seeding note when aiHiddenSkipped > 0", async () => {
    const coordinator = makeDualCoordinator({
      timeline: makeView("connected", ["primary"]),
      ai: makeView("connected", ["primary"]),
    });

    await renderAsync(<GoogleCalendarPanel coordinator={coordinator} refreshRange={RANGE} aiHiddenSkipped={2} />);

    const note = container.querySelector<HTMLElement>("[data-testid='google-calendar-hidden-skipped-note']")!;
    expect(note).toBeTruthy();
    expect(note.textContent).toContain("2 hidden Google calendars could not be copied automatically.");
  });

  it("shows quiet drift hint and one-click Sync to AI when Timeline and AI selections differ", async () => {
    const coordinator = makeDualCoordinator({
      timeline: makeView("connected", ["primary", "work"]),
      ai: makeView("connected", ["primary"]),
    });

    await renderAsync(<GoogleCalendarPanel coordinator={coordinator} refreshRange={RANGE} />);

    const hint = container.querySelector<HTMLElement>("[data-testid='google-calendar-drift-hint']")!;
    expect(hint).toBeTruthy();
    expect(hint.textContent).toContain("AI features use a separate selection (1 calendar).");

    const syncBtn = Array.from(hint.querySelectorAll("button")).find((b) => b.textContent === "Sync to AI")!;
    await act(async () => { syncBtn.click(); });
    expect(coordinator.ai?.syncFromTimeline).toHaveBeenCalledTimes(1);
  });

  it("shows chained Step 2 prompt when Timeline just connected and AI is enabled", async () => {
    const coordinator = makeDualCoordinator({
      timeline: makeView("connected", ["primary"]),
      ai: makeView("disconnected"),
    });

    await renderAsync(
      <GoogleCalendarPanel
        coordinator={coordinator}
        refreshRange={RANGE}
        callbackMessage="Google Calendar connected. Choose the calendars Cadence can show."
        aiEnabled
      />,
    );

    const step2 = container.querySelector<HTMLElement>("[data-testid='google-calendar-step2-prompt']")!;
    expect(step2).toBeTruthy();
    expect(step2.textContent).toMatch(/Step 2/i);
    expect(Array.from(step2.querySelectorAll("button")).some((b) => b.textContent === "Connect Google Calendar for AI")).toBe(true);
  });

  it("shows exact affectedChatCount warning on AI disconnect confirmation (Q4)", async () => {
    const coordinator = makeDualCoordinator({
      timeline: makeView("connected", ["primary"]),
      ai: makeView("connected", ["primary"], { affectedChatCount: 3 }),
    });

    await renderAsync(<GoogleCalendarPanel coordinator={coordinator} refreshRange={RANGE} />);

    const disconnectBtn = Array.from(container.querySelectorAll("button")).find((b) => b.textContent === "Disconnect Google Calendar for AI")!;
    await act(async () => { disconnectBtn.click(); });

    expect(container.textContent).toContain(
      "Disconnecting removes 3 conversations that used Google Calendar and clears Undo for changes made in them; your completed schedule changes stay.",
    );
  });
});

describe("DailyBriefSettingsPanel dual-grant & longitudinal review UX (Q2, Q6)", () => {
  function makeSettings(overrides: Partial<DailyBriefSettings> = {}): DailyBriefSettings {
    return {
      accountRef: "acct-1",
      available: true,
      enabled: true,
      useConnectedSources: true,
      excludedSources: { googleCalendar: false, outlookCalendar: false, icloudCalendar: false, hevy: false },
      sourceStatus: { googleCalendar: "not_connected", outlookCalendar: "not_connected", icloudCalendar: "not_connected", hevy: "not_connected" },
      includeCalendar: false,
      includeNotes: true,
      includeReminderHistory: true,
      revision: 1,
      localDate: "2026-11-25",
      timezone: "America/New_York",
      ai: { approved: true, tipsEnabled: true, chatEnabled: true },
      timelineGoogleCalendarConnected: true,
      longitudinalCalendarReviewEnabled: false,
      longitudinalCalendarReviewCadence: "weekly",
      ...overrides,
    };
  }

  it("shows compact inline Connect Google Calendar for AI shortcut only when Timeline connected and AI not", async () => {
    const onConnect = vi.fn();
    const client: DailyBriefClient = {
      preferences: vi.fn(async () => makeSettings()),
      updatePreferences: vi.fn(async () => makeSettings()),
      requestBrief: vi.fn(async () => ({ state: "already_attempted" as const })),
    };

    await renderAsync(<DailyBriefSettingsPanel client={client} onConnectGoogleCalendarAi={onConnect} />);

    const shortcut = container.querySelector<HTMLElement>("[data-testid='ai-connect-google-calendar-shortcut']")!;
    expect(shortcut).toBeTruthy();
    const btn = Array.from(shortcut.querySelectorAll("button")).find((b) => b.textContent === "Connect Google Calendar for AI")!;
    await act(async () => { btn.click(); });
    expect(onConnect).toHaveBeenCalledTimes(1);
  });

  it("shows Manage in Connected sources link under Choose sources and hides shortcut when AI is connected", async () => {
    const client: DailyBriefClient = {
      preferences: vi.fn(async () => makeSettings({
        sourceStatus: { googleCalendar: "ready", outlookCalendar: "not_connected", icloudCalendar: "not_connected", hevy: "not_connected" },
      })),
      updatePreferences: vi.fn(async () => makeSettings()),
      requestBrief: vi.fn(async () => ({ state: "already_attempted" as const })),
    };

    await renderAsync(<DailyBriefSettingsPanel client={client} />);

    expect(container.querySelector("[data-testid='ai-connect-google-calendar-shortcut']")).toBeNull();
    const manageLink = Array.from(container.querySelectorAll("a")).find((a) => a.textContent === "Manage in Connected sources")!;
    expect(manageLink).toBeTruthy();
    expect(manageLink.getAttribute("href")).toBe("#connector-google_calendar");
  });

  it("renders longitudinal calendar-load review opt-in toggle and saves cadence", async () => {
    const updatePreferences = vi.fn(async () => makeSettings({ longitudinalCalendarReviewEnabled: true, longitudinalCalendarReviewCadence: "weekly" }));
    const client: DailyBriefClient = {
      preferences: vi.fn(async () => makeSettings()),
      updatePreferences,
      requestBrief: vi.fn(async () => ({ state: "already_attempted" as const })),
    };

    await renderAsync(<DailyBriefSettingsPanel client={client} />);

    const section = container.querySelector<HTMLElement>("[data-testid='longitudinal-calendar-review-section']")!;
    const toggle = section.querySelector<HTMLInputElement>("input[type='checkbox']")!;
    expect(toggle.checked).toBe(false);

    await act(async () => { toggle.click(); });
    expect(updatePreferences).toHaveBeenCalledWith(expect.objectContaining({
      longitudinalCalendarReviewEnabled: true,
      longitudinalCalendarReviewCadence: "weekly",
    }));
  });

  it("refreshes immediately when cadence:google-calendar-ai-changed fires", async () => {
    const preferences = vi.fn()
      .mockResolvedValueOnce(makeSettings())
      .mockResolvedValueOnce(makeSettings({
        sourceStatus: { googleCalendar: "ready", outlookCalendar: "not_connected", icloudCalendar: "not_connected", hevy: "not_connected" },
      }));
    const client: DailyBriefClient = {
      preferences,
      updatePreferences: vi.fn(async () => makeSettings()),
      requestBrief: vi.fn(async () => ({ state: "already_attempted" as const })),
    };

    await renderAsync(<DailyBriefSettingsPanel client={client} />);
    expect(container.querySelector("[data-testid='ai-connect-google-calendar-shortcut']")).toBeTruthy();

    await act(async () => {
      window.dispatchEvent(new Event("cadence:google-calendar-ai-changed"));
      await Promise.resolve();
    });

    expect(preferences).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-testid='ai-connect-google-calendar-shortcut']")).toBeNull();
  });
});
