// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { Temporal } from "@js-temporal/polyfill";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { validateRecordedActivitySnapshot } from "@cadence/core/services/recorded-activity-validation";
import type { ExternalEventSnapshotV1_1 } from "@cadence/core/types/external-event";
import { AccountDeletionPanel } from "@/components/settings/AccountDeletionPanel";
import { ConnectorLibrary, ConnectorUnavailable, connectorUnavailableReason } from "@/components/settings/ConnectorLibrary";
import { HevyPanel } from "@/components/settings/HevyPanel";
import { IcloudCalendarPanel } from "@/components/settings/IcloudCalendarPanel";
import { OutlookCalendarPanel } from "@/components/settings/OutlookCalendarPanel";
import type { ConnectorConnectionView } from "@/lib/types/connectors";
import { ConnectorClientError, outlookCallbackMessage, type HevyCoordinator, type IcloudCalendarCoordinator, type OutlookCalendarCoordinator } from "@/lib/ui/connectors";
import outlookFixture from "./fixtures/external-event-snapshot.outlook.valid.json";
import hevyFixture from "./fixtures/recorded-activity-snapshot.valid.json";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

const hevySnapshot = validateRecordedActivitySnapshot(hevyFixture, { now: Temporal.Instant.from("2026-11-01T15:00:00Z") });
const view = (provider: "hevy" | "outlook_calendar" | "icloud_calendar", overrides: Partial<ConnectorConnectionView> = {}): ConnectorConnectionView => ({
  accountId: "account-1", provider, status: "connected", generation: 2, selectionRevision: 1,
  preferences: { selectedSourceIds: ["calendar-1"], hiddenSourceIds: [], visible: true, showAllDay: true }, ...overrides });

function button(label: string) {
  const element = [...container.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);
  if (!element) throw new Error(`Missing button: ${label}`);
  return element;
}
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}
function hevyCoordinator(overrides: Partial<HevyCoordinator> = {}): HevyCoordinator {
  return {
    getConnection: vi.fn(async () => view("hevy", { status: "disconnected", generation: 0 })),
    connect: vi.fn(async () => view("hevy")),
    refreshActivities: vi.fn(async () => ({ snapshot: hevySnapshot, replaced: true, refreshFailures: [] })),
    disconnect: vi.fn(async () => ({ view: view("hevy", { status: "disconnected" }), revocation: "hevy_api_key" as const })),
    ...overrides,
  };
}
function outlookCoordinator(overrides: Partial<OutlookCalendarCoordinator> = {}): OutlookCalendarCoordinator {
  return {
    getConnection: vi.fn(async () => view("outlook_calendar")),
    beginConnect: vi.fn(async () => undefined),
    listCalendars: vi.fn(async () => [{ id: "calendar-1", name: "Work calendar", isDefault: true }, { id: "calendar-2", name: "Family", isDefault: false }]),
    savePreferences: vi.fn(async (preferences) => view("outlook_calendar", { preferences })),
    refreshEvents: vi.fn(async () => outlookFixture as unknown as ExternalEventSnapshotV1_1),
    disconnect: vi.fn(async () => ({ view: view("outlook_calendar", { status: "disconnected" }), revocation: "microsoft_account_permissions" as const })),
    ...overrides,
  };
}

describe("ConnectorLibrary", () => {
  it("lists every source in a fixed order with truthful iCloud availability", () => {
    const html = renderToStaticMarkup(<ConnectorLibrary sources={[
      { id: "hevy", content: <p>Hevy controls</p> },
      { id: "icloud_calendar" },
      { id: "google_calendar", content: <p>Google controls</p> },
      { id: "outlook_calendar", content: <ConnectorUnavailable id="outlook_calendar" reason={connectorUnavailableReason("Outlook Calendar", "local")} /> },
    ]} />);
    expect(html).toContain("Connected sources");
    expect(html.indexOf("Google controls")).toBeLessThan(html.indexOf("Outlook Calendar"));
    expect(html.indexOf("Outlook Calendar")).toBeLessThan(html.indexOf("iCloud Calendar"));
    expect(html.indexOf("iCloud Calendar")).toBeLessThan(html.indexOf("Hevy controls"));
    expect(html).toContain("This version of Cadence cannot connect iCloud Calendar.");
    expect(html).toContain("Link a Cadence account on this Mac to connect Outlook Calendar.");
    expect(html).toMatch(/<h3[^>]*>iCloud Calendar<\/h3>/);
    expect(html).not.toMatch(/Connect iCloud/);
    expect(connectorUnavailableReason("Hevy", "build")).toBe("This version of Cadence cannot connect Hevy.");
  });
});

describe("HevyPanel", () => {
  it("states the Pro requirement and 500-workout limit, and clears the key before the request settles", async () => {
    let finish!: () => void;
    const coordinator = hevyCoordinator({ connect: vi.fn(() => new Promise<ConnectorConnectionView>((resolve) => { finish = () => resolve(view("hevy")); })) });
    await act(() => root.render(<HevyPanel coordinator={coordinator} localDate="2026-11-01" timezone="America/New_York" />));
    await vi.waitFor(() => expect(container.textContent).toContain("Hevy is not connected."));
    expect(container.textContent).toContain("requires Hevy Pro");
    expect(container.textContent).toContain("at most 500 workouts"); expect(container.textContent).toContain("across your full history"); expect(container.textContent).toContain("A complete refresh means Hevy reported no changes while Cadence read it."); expect(container.textContent).not.toContain("atomic snapshot"); expect(container.textContent).toContain("Cadence discards these details");
    const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    expect(input.getAttribute("autocomplete")).toBe("off");
    expect(container.querySelector(`label[for="${input.id}"]`)?.textContent).toBe("Hevy API key");
    await act(() => type(input, "  secret-hevy-key  "));
    expect(input.value).toBe("  secret-hevy-key  ");
    await act(() => button("Connect Hevy").click());
    expect(coordinator.connect).toHaveBeenCalledWith("secret-hevy-key");
    expect(input.value).toBe("");
    expect(container.innerHTML).not.toContain("secret-hevy-key");
    await act(async () => { finish(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Hevy connected."));
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });

  it("explains a non-Pro key and keeps the field empty after failure", async () => {
    const coordinator = hevyCoordinator({ connect: vi.fn(async () => { throw new ConnectorClientError("permission_denied"); }) });
    await act(() => root.render(<HevyPanel coordinator={coordinator} localDate="2026-11-01" timezone="America/New_York" />));
    await vi.waitFor(() => expect(container.querySelector('input[type="password"]')).not.toBeNull());
    const input = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(() => type(input, "not-pro"));
    await act(async () => { button("Connect Hevy").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("requires Hevy Pro. This key's account does not have it."));
    expect(input.value).toBe("");
  });

  it("refreshes, isolates a failure, and disconnects without claiming Hevy revoked the key", async () => {
    const coordinator = hevyCoordinator({ getConnection: vi.fn(async () => view("hevy")) });
    await act(() => root.render(<HevyPanel coordinator={coordinator} localDate="2026-11-01" timezone="America/New_York" />));
    await vi.waitFor(() => expect(container.textContent).toContain("Hevy connected."));
    await act(async () => { button("Refresh Hevy").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Hevy refreshed. 3 recorded workouts today."));
    vi.mocked(coordinator.refreshActivities).mockRejectedValueOnce(new ConnectorClientError("timeout"));
    await act(async () => { button("Refresh Hevy").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Hevy did not respond in time. Try again. Other sources and tracking are unchanged."));
    // Ticket 303: Disconnect asks first, in the destructive style.
    expect(button("Disconnect Hevy").className).toContain("product-action-danger");
    await act(async () => { button("Disconnect Hevy").click(); });
    expect(coordinator.disconnect).not.toHaveBeenCalled();
    expect(container.textContent).toContain("Disconnect Hevy?");
    await act(async () => { button("Disconnect").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Cadence deleted its saved API key."));
    expect(container.textContent).toContain("remove or regenerate it in Hevy settings");
    expect(container.textContent).not.toMatch(/Cadence revoked|revoked the key/i);
    for (const control of container.querySelectorAll("button, input")) expect(control.className).toContain("min-h-11");
  });
});

describe("OutlookCalendarPanel", () => {
  it("reuses the calendar selector and saves Outlook selection keys", async () => {
    const coordinator = outlookCoordinator();
    await act(() => root.render(<OutlookCalendarPanel coordinator={coordinator} refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Work calendar"));
    // Ticket 242: the broader Microsoft permission is disclosed alongside what Cadence requests.
    expect(container.querySelector("#outlook-calendar-permission-disclosure")?.textContent).toMatch(/covers event details.*requests only event titles, times/);
    const family = [...container.querySelectorAll("label")].find((label) => label.textContent?.startsWith("Family"))!.querySelector("input")!;
    // Ticket 303: the selection saves as it changes; there is no Save button.
    expect([...container.querySelectorAll("button")].some((node) => node.textContent?.trim() === "Save Outlook settings")).toBe(false);
    await act(async () => family.click());
    expect(coordinator.savePreferences).toHaveBeenCalledWith({ selectedSourceIds: ["calendar-1", "calendar-2"], hiddenSourceIds: [], visible: true, showAllDay: true });
    expect(container.textContent).toContain("Saved");
    await act(async () => { button("Refresh Outlook Calendar").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Outlook Calendar refreshed."));
    await act(async () => { button("Disconnect Outlook Calendar").click(); });
    expect(coordinator.disconnect).not.toHaveBeenCalled();
    await act(async () => { button("Disconnect").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Cadence deleted its saved Microsoft access."));
    expect(container.textContent).toContain("My Apps for a work or school account");
    expect(container.textContent).not.toMatch(/Cadence revoked|Microsoft revoked/i);
  });

  it("keeps not-configured and failing status inside the Outlook row", async () => {
    await act(() => root.render(<OutlookCalendarPanel coordinator={outlookCoordinator({ getConnection: vi.fn(async () => view("outlook_calendar", { status: "not_configured" })) })}
      refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(container.textContent).toContain("This Cadence server cannot connect"));
    expect([...container.querySelectorAll("button")].some((node) => node.textContent?.includes("Connect Outlook"))).toBe(false);
    expect(container.querySelector("#outlook-calendar-permission-disclosure")).toBeNull();
    await act(() => root.render(<OutlookCalendarPanel key="failing" coordinator={outlookCoordinator({ getConnection: vi.fn(async () => { throw new ConnectorClientError("provider_unavailable"); }) })}
      refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Other sources and tracking still work."));
  });

  it("shows callback results and an incomplete refresh honestly", async () => {
    const coordinator = outlookCoordinator({ refreshEvents: vi.fn(async () => ({ ...outlookFixture, completeness: "incomplete" }) as unknown as ExternalEventSnapshotV1_1) });
    await act(() => root.render(<OutlookCalendarPanel coordinator={coordinator} callbackMessage="Your organization must approve Cadence before Outlook Calendar can connect."
      refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Your organization must approve Cadence"));
    await vi.waitFor(() => expect(container.textContent).toContain("Work calendar"));
    await act(async () => { button("Refresh Outlook Calendar").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Outlook Calendar refresh was incomplete."));
  });
});

describe("OutlookCalendarPanel reconnect recovery", () => {
  it("offers Reconnect and Disconnect when the calendar list reports reconnect_required after connecting", async () => {
    const source = outlookCoordinator({ listCalendars: vi.fn(async () => { throw new ConnectorClientError("reconnect_required"); }) });
    await act(() => root.render(<OutlookCalendarPanel coordinator={source}
      refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(button("Reconnect Outlook Calendar")).toBeDefined());
    expect([...container.querySelectorAll("button")].some((node) => node.textContent?.trim() === "Save Outlook settings")).toBe(false);
    await act(() => button("Disconnect Outlook Calendar").click());
    expect(source.disconnect).not.toHaveBeenCalled();
    await act(() => button("Disconnect").click());
    expect(source.disconnect).toHaveBeenCalled();
    expect(container.textContent).toContain("Cadence deleted its saved Microsoft access");
  });

  it("does not keep a connected callback message once the server reports reconnect_required", async () => {
    const source = outlookCoordinator({ getConnection: vi.fn(async () => view("outlook_calendar", { status: "reconnect_required" })) });
    await act(() => root.render(<OutlookCalendarPanel coordinator={source} callbackMessage={outlookCallbackMessage("connected")}
      refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(button("Reconnect Outlook Calendar")).toBeDefined());
    expect(container.textContent).not.toContain("Outlook Calendar connected.");
    expect(container.textContent).toContain("Outlook Calendar needs reconnection.");
  });

  it("offers Reconnect when a manual refresh reports reconnect_required", async () => {
    const source = outlookCoordinator({ refreshEvents: vi.fn(async () => { throw new ConnectorClientError("reconnect_required"); }) });
    await act(() => root.render(<OutlookCalendarPanel coordinator={source}
      refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Work calendar"));
    await act(async () => { button("Refresh Outlook Calendar").click(); });
    await vi.waitFor(() => expect(button("Reconnect Outlook Calendar")).toBeDefined());
  });
});

describe("OutlookCalendarPanel partial refresh", () => {
  it("says Timeline shows the last full refresh when a refresh was incomplete", async () => {
    const kept = { ...outlookFixture, freshness: { ...outlookFixture.freshness, state: "stale", canAssertNoOverlap: false } } as unknown as ExternalEventSnapshotV1_1;
    await act(() => root.render(<OutlookCalendarPanel coordinator={outlookCoordinator({ refreshEvents: vi.fn(async () => kept) })}
      refreshRange={{ startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" }} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Work calendar"));
    await act(async () => { button("Refresh Outlook Calendar").click(); });
    await vi.waitFor(() => expect(container.textContent).toContain("Timeline shows the last full refresh."));
    expect(container.textContent).not.toContain("Outlook Calendar refreshed.");
  });
});

describe("account deletion copy", () => {
  it("names each provider's own removal step without claiming Cadence revoked it", () => {
    const html = renderToStaticMarkup(<AccountDeletionPanel confirmationLabel="person@example.com" deleteAccountAction={async (state) => state} />);
    for (const text of [
      "Cadence asks Google to revoke Calendar access", "Microsoft account privacy app permissions", "remove or regenerate it in Hevy settings",
      "App-Specific Passwords", "account.apple.com",
    ]) expect(html).toContain(text);
    expect(html).not.toMatch(/Cadence revokes (Outlook|Microsoft|Hevy)/);
  });
});


describe("IcloudCalendarPanel", () => {
  const range = { startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" };
  function coordinator(overrides: Partial<IcloudCalendarCoordinator> = {}): IcloudCalendarCoordinator {
    return { ...outlookCoordinator(), getConnection: vi.fn(async () => view("icloud_calendar", { status: "disconnected" })),
      connect: vi.fn(async () => view("icloud_calendar")),
      savePreferences: vi.fn(async preferences => view("icloud_calendar", { preferences })),
      disconnect: vi.fn(async () => ({ view: view("icloud_calendar", { status: "disconnected" }), revocation: "apple_app_specific_password" as const })), ...overrides };
  }
  it("discloses broader custody and clears both fields before intake resolves", async () => {
    let finish!: (view: ConnectorConnectionView) => void;
    const source = coordinator({ connect: vi.fn(() => new Promise<ConnectorConnectionView>(resolve => { finish = resolve; })) });
    await act(() => root.render(<IcloudCalendarPanel coordinator={source} refreshRange={range} />));
    expect(container.textContent).toContain("Never enter your Apple Account password here.");
    expect(container.textContent).toContain("iCloud Mail, Contacts");
    const email = container.querySelector<HTMLInputElement>('input[type="email"]')!;
    const password = container.querySelector<HTMLInputElement>('input[type="password"]')!;
    await act(() => { type(email, "synthetic@example.invalid"); type(password, "abcd-efgh-ijkl-mnop"); });
    await act(() => button("Connect iCloud Calendar").click());
    expect(source.connect).toHaveBeenCalledWith("synthetic@example.invalid", "abcd-efgh-ijkl-mnop");
    expect(email.value).toBe(""); expect(password.value).toBe("");
    await act(() => finish(view("icloud_calendar")));
    expect(container.querySelector('input[type="password"]')).toBeNull();
  });
  it("saves selection, offers recovery after revocation, and allows disconnect while reconnect is required", async () => {
    const source = coordinator({ getConnection: vi.fn(async () => view("icloud_calendar")),
      refreshEvents: vi.fn(async () => { throw new ConnectorClientError("reconnect_required"); }) });
    await act(() => root.render(<IcloudCalendarPanel coordinator={source} refreshRange={range} />));
    const family = [...container.querySelectorAll("label")].find(label => label.textContent?.startsWith("Family"))!.querySelector("input")!;
    await act(async () => family.click());
    expect(source.savePreferences).toHaveBeenCalledWith(expect.objectContaining({ selectedSourceIds: ["calendar-1", "calendar-2"] }));
    await act(() => button("Refresh iCloud Calendar").click());
    expect(button("Reconnect iCloud Calendar")).toBeDefined();
    await act(() => button("Disconnect iCloud Calendar").click());
    expect(source.disconnect).not.toHaveBeenCalled();
    await act(() => button("Disconnect").click());
    expect(container.textContent).toContain("Cadence deleted its saved Apple Account email and app-specific password");
    expect(container.textContent).toContain("Sign-In and Security");
    expect(container.textContent).not.toContain("Cadence revoked");
  });
});

// Ticket 303: display and selection choices save as they change; a failed save undoes the change.
describe("source panels save as they change", () => {
  const range = { startLocalDate: "2026-11-01", endLocalDate: "2026-11-03", timezone: "America/New_York" };
  const liveLines = () => [...container.querySelectorAll('[role="status"]')].map((node) => node.textContent ?? "").filter(Boolean);
  const checkbox = (label: string) => [...container.querySelectorAll("label")].find((node) => node.textContent?.startsWith(label))!.querySelector("input")!;

  it("puts an Outlook choice back and gives the specific reason when the save fails", async () => {
    const source = outlookCoordinator({ savePreferences: vi.fn(async () => { throw new ConnectorClientError("timeout"); }) });
    await act(() => root.render(<OutlookCalendarPanel coordinator={source} refreshRange={range} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Work calendar"));
    await act(async () => checkbox("Show all-day Outlook Calendar events").click());
    expect(checkbox("Show all-day Outlook Calendar events").checked).toBe(true);
    expect(liveLines()).toEqual(["Outlook did not respond in time. Try again. Other sources and tracking are unchanged. Your change was undone."]);
  });

  it("saves an iCloud display choice, reloads the list and shows one result line", async () => {
    const source = { ...outlookCoordinator(), getConnection: vi.fn(async () => view("icloud_calendar")), connect: vi.fn(async () => view("icloud_calendar")),
      savePreferences: vi.fn(async (preferences: ConnectorConnectionView["preferences"]) => view("icloud_calendar", { preferences })),
      disconnect: vi.fn(async () => ({ view: view("icloud_calendar", { status: "disconnected" }), revocation: "apple_app_specific_password" as const })) };
    await act(() => root.render(<IcloudCalendarPanel coordinator={source} refreshRange={range} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Family"));
    expect([...container.querySelectorAll("button")].some((node) => node.textContent?.trim() === "Save iCloud settings")).toBe(false);
    await act(async () => checkbox("Show iCloud Calendar events").click());
    expect(source.savePreferences).toHaveBeenCalledWith({ selectedSourceIds: ["calendar-1"], hiddenSourceIds: [], visible: false, showAllDay: true });
    expect(source.listCalendars).toHaveBeenCalledTimes(2);
    expect(liveLines()).toEqual(["Saved"]);
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1);
  });

  it("puts an iCloud choice back when the save fails", async () => {
    const source = { ...outlookCoordinator(), getConnection: vi.fn(async () => view("icloud_calendar")), connect: vi.fn(async () => view("icloud_calendar")),
      savePreferences: vi.fn(async () => { throw new Error("offline"); }),
      disconnect: vi.fn(async () => ({ view: view("icloud_calendar", { status: "disconnected" }), revocation: "apple_app_specific_password" as const })) };
    await act(() => root.render(<IcloudCalendarPanel coordinator={source} refreshRange={range} />));
    await vi.waitFor(() => expect(container.textContent).toContain("Family"));
    await act(async () => checkbox("Family").click());
    expect(checkbox("Family").checked).toBe(false);
    expect(liveLines()).toEqual(["iCloud Calendar settings could not save. Try again. Your change was undone."]);
  });

  it.each(["Outlook Calendar", "iCloud Calendar"] as const)("asks before disconnecting %s while reconnection is required", async (name) => {
    const disconnect = vi.fn(async () => ({ view: view(name === "Outlook Calendar" ? "outlook_calendar" : "icloud_calendar", { status: "disconnected" }), revocation: "microsoft_account_permissions" as const }));
    const provider = name === "Outlook Calendar" ? "outlook_calendar" : "icloud_calendar";
    const source = { ...outlookCoordinator({ disconnect }), getConnection: vi.fn(async () => view(provider, { status: "reconnect_required" })), connect: vi.fn(async () => view(provider)) };
    await act(() => root.render(name === "Outlook Calendar" ? <OutlookCalendarPanel coordinator={source} refreshRange={range} /> : <IcloudCalendarPanel coordinator={source} refreshRange={range} />));
    await vi.waitFor(() => expect(button(`Disconnect ${name}`)).toBeDefined());
    expect(button(`Disconnect ${name}`).className).toContain("product-action-danger");
    await act(() => button(`Disconnect ${name}`).click());
    expect(container.textContent).toContain(`Disconnect ${name}?`);
    await act(() => button("Cancel").click());
    expect(disconnect).not.toHaveBeenCalled();
    await act(() => button(`Disconnect ${name}`).click());
    await act(async () => button("Disconnect").click());
    expect(disconnect).toHaveBeenCalledOnce();
  });
});
