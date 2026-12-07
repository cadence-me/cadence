// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { DailyBriefing } from "@cadence/core/types/daily-brief";
import { DailyBriefBubble } from "@/components/briefing/DailyBriefBubble";
import { ChatGptPlanCard } from "@/components/briefing/ChatGptPlanCard";
import { ChatGptPlanSettings } from "../apps/desktop/src/chatgpt/chatgpt-plan-settings";
import { createChatGptConnection, type ChatGptConnectionStatus } from "../apps/desktop/src/chatgpt/connection";
import { ConnectorLibrary, ConnectorUnavailable, connectorUnavailableReason } from "@/components/settings/ConnectorLibrary";
import { connectorUnavailableSectionState } from "@/lib/ui/settings-sections";
import { scrollAfterDesktopNavigation } from "../apps/desktop/src/desktop-navigation";
import { LocalDatabaseSection } from "../apps/desktop/src/local-database-controls";
import { SettingsScreen, type SettingsScreenProps } from "../apps/desktop/src/settings-screen";

// Ticket 302: Mac Settings uses the web groups, index, rows and drawers, plus a Mac group.

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  container.remove();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  vi.restoreAllMocks();
});

const flush = () => act(async () => { for (let i = 0; i < 4; i += 1) await Promise.resolve(); });
const button = (name: string) => [...container.querySelectorAll("button")].find((element) => element.textContent === name);
const noop = () => undefined;
const local = connectorUnavailableSectionState("local");
const SOURCES = [["google_calendar", "Google Calendar"], ["outlook_calendar", "Outlook Calendar"], ["icloud_calendar", "iCloud Calendar"], ["hevy", "Hevy"]] as const;
const localSources = <ConnectorLibrary rows sources={SOURCES.map(([id, name]) => ({
  id, content: <ConnectorUnavailable id={id} state={local} reason={connectorUnavailableReason(name, "local")} />,
}))} />;

async function render(overrides: Partial<SettingsScreenProps> = {}) {
  const props: SettingsScreenProps = {
    currentTimezone: "America/New_York",
    accountConnected: false,
    updateTimezoneAction: async (state) => state,
    permission: "authorized",
    coverage: null,
    busy: false,
    onRequestPermission: vi.fn(),
    onReconcile: vi.fn(),
    onShowOnboarding: vi.fn(),
    accountControls: <section id="account"><p>Sign in with Google</p></section>,
    accountState: { text: "Not linked", attention: false, on: false },
    calendarControls: localSources,
    travelControls: <section id="travel"><p>Travel controls</p></section>,
    dailyBriefControls: <p>Daily Brief is unavailable.</p>,
    dailyBriefState: local,
    categoryControls: <section id="categories"><p>Category list</p></section>,
    categoryCount: 2,
    databaseControls: <LocalDatabaseSection info={{ path: "/Application Support/cadence.sqlite3", localMode: true }} confirmation="" busy={false} message=""
      onConfirmationChange={vi.fn()} onReveal={vi.fn()} onBackup={vi.fn()} onRestore={vi.fn()} />,
    updates: <div id="app-updates"><section><h3>App updates</h3></section></div>,
    onOpenExport: vi.fn(),
    ...overrides,
  };
  await act(() => root.render(<SettingsScreen {...props} />));
  await flush();
  return props;
}

const group = (id: string) => container.querySelector<HTMLElement>(`#${id}`)!;
const drawer = (title: string) => [...container.querySelectorAll<HTMLElement>("[data-settings-drawer]")]
  .find((section) => section.querySelector("h3")?.textContent === title)!;
const row = (name: string) => [...container.querySelectorAll<HTMLDetailsElement>("details[data-settings-row]")]
  .find((details) => details.querySelector("summary")?.textContent?.includes(name))!;

describe("desktop Settings groups (Ticket 302)", () => {
  it("shows the web groups in order, then the Mac group, with a five-link index", async () => {
    await render();
    const index = container.querySelector('nav[aria-label="Settings sections"]')!;
    expect([...index.querySelectorAll("a")].map((link) => [link.textContent, link.getAttribute("href")])).toEqual([
      ["General", "#settings-general"], ["Connections", "#settings-connections"], ["Planning", "#settings-planning"],
      ["Account", "#settings-account"], ["Mac", "#settings-mac"],
    ]);
    expect(index.className).toContain("sticky top-16");
    expect([...container.querySelectorAll("h2")].map((heading) => heading.textContent))
      .toEqual(["General", "Connections", "Planning", "Account and data", "This Mac"]);
  });

  it("places shared and Mac-only sections in their groups, one heading level below the group", async () => {
    await render();
    const titles = (id: string) => [...group(id).querySelectorAll("h3")].map((heading) => heading.textContent);
    expect(titles("settings-general")).toEqual(["Local profile", "Cadence account", "Timezone", "Notifications", "Categories"]);
    expect(group("settings-general").querySelector("h4")?.textContent).toBe("Reminder coverage");
    expect(titles("settings-connections")[0]).toBe("Connected sources");
    expect(titles("settings-planning")).toEqual(["Travel", "AI features"]);
    expect(titles("settings-account")).toEqual(["Export"]);
    expect(titles("settings-mac")).toEqual(["Local database", "App updates", "Setup guide"]);
    expect(container.textContent).not.toContain("Note shortcuts");
  });

  it("opens the Export screen from Account and data", async () => {
    const props = await render();
    const open = [...group("settings-account").querySelectorAll("button")].find((button) => button.textContent === "Open Export")!;
    await act(async () => open.click());
    expect(props.onOpenExport).toHaveBeenCalledOnce();
  });

  it("shows each source that needs a linked account as a closed row with that state", async () => {
    await render();
    for (const name of ["Google Calendar", "Outlook Calendar", "iCloud Calendar", "Hevy"]) {
      expect(row(name).open).toBe(false);
      expect(row(name).querySelector("summary [data-settings-state]")?.textContent).toBe("Link a Cadence account");
    }
    expect(container.textContent).toContain("Link a Cadence account on this Mac to connect Hevy.");
    expect(group("settings-connections").textContent).not.toContain("Checking…");
  });

  it("keeps drawers closed with their state and setup labels on a local Mac", async () => {
    await render();
    const account = drawer("Cadence account");
    expect(account.querySelector("[data-settings-state]")?.textContent).toBe("Not linked");
    expect(account.querySelector("summary")?.textContent).toBe("Link a Cadence account");
    expect(account.querySelector("details")?.open).toBe(false);
    expect(drawer("AI features").querySelector("[data-settings-state]")?.textContent).toBe("Link a Cadence account");
    expect(drawer("Categories").querySelector("summary")?.textContent).toBe("Edit 2 categories");
  });

  it("opens the account drawer by itself on a sync conflict and moves the index below the shell cue", async () => {
    await render({ shellCue: true, accountState: { text: "2 sync conflicts to review", attention: true, on: true },
      accountControls: <section id="account-conflicts"><p>Review conflicts</p></section> });
    expect(drawer("Cadence account").querySelector("details")?.open).toBe(true);
    expect(container.querySelector('nav[aria-label="Settings sections"]')?.className).toContain("sticky top-32");
    expect(group("settings-general").className).toContain("scroll-mt-48");
  });

  it.each([
    ["account-conflicts", "Cadence account"],
    ["travel", "Travel"],
  ])("in-app navigation to #%s opens its drawer and scrolls to it", async (anchor, title) => {
    const scrolled: Element[] = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, writable: true,
      value(this: Element) { scrolled.push(this); } });
    await render({ accountControls: <section id="account-conflicts"><p>Review conflicts</p></section> });
    expect(drawer(title).querySelector("details")?.open).toBe(false);
    let stop: () => void = () => undefined;
    await act(async () => {
      stop = scrollAfterDesktopNavigation(anchor);
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)));
    });
    expect(drawer(title).querySelector("details")?.open).toBe(true);
    expect(scrolled[0]).toBe(drawer(title));
    stop();
  });
});

// Ticket 299: the "Use your ChatGPT plan" card, its gating and the Daily Brief plan states.
describe("ChatGPT plan gating", () => {
  it("renders no card and no ChatGPT copy when the switch is off", async () => {
    await render({ accountConnected: true });
    expect(container.textContent).not.toContain("ChatGPT");
    expect(container.querySelector("#chatgpt-plan")).toBeNull();
  });

  it("renders the card in Planning when the switch passes it", async () => {
    await render({ accountConnected: true, chatGptPlanControls: <ChatGptPlanCard state="disconnected"
      onConnect={noop} onCancel={noop} onDisconnect={noop} onManageUsage={noop} onConfirm={noop} /> });
    const card = container.querySelector("#settings-planning #chatgpt-plan")!;
    expect(card.querySelector("h3, h2, h4")?.textContent).toBe("Use your ChatGPT plan");
    const connect = button("Continue with ChatGPT")!;
    expect(connect.hasAttribute("data-oai-siwc-button")).toBe(true);
  });
});

describe("Use your ChatGPT plan card", () => {
  function connection(states: ChatGptConnectionStatus[], connect?: () => Promise<ChatGptConnectionStatus>) {
    let status = states[0] ?? { state: "disconnected" as const, email: null };
    const native = createChatGptConnection(async (command) => {
      if (command === "chatgpt_status") return status;
      if (command === "chatgpt_connect") { status = await connect!(); return status; }
      if (command === "chatgpt_disconnect") { status = { state: "disconnected", email: null }; return { outcome: "revoked" }; }
      return undefined;
    });
    return { ...native, cancelConnect: vi.fn(native.cancelConnect), disconnect: vi.fn(native.disconnect) };
  }
  const memoryFlag = () => { let value = false; return { read: () => value, write: () => { value = true; } }; };

  it("connects, shows the one-time confirmation, then the connected state with Manage usage and Disconnect", async () => {
    const openUsage = vi.fn();
    let finish: (value: ChatGptConnectionStatus) => void = noop;
    const connect = vi.fn(() => new Promise<ChatGptConnectionStatus>((resolve) => { finish = resolve; }));
    const native = connection([{ state: "disconnected", email: null }], connect);
    const flag = memoryFlag();
    await act(() => root.render(<ChatGptPlanSettings connection={native} connect={native.connect} openUsage={openUsage} confirmed={flag} />));
    await flush();
    await act(async () => button("Continue with ChatGPT")!.click());
    expect(container.textContent).toContain("Finish signing in to ChatGPT in your browser.");
    await act(async () => button("Cancel ChatGPT sign-in")!.click());
    expect(native.cancelConnect).toHaveBeenCalledOnce();
    await act(async () => finish({ state: "connectedWithPlanUsage", email: "person@example.test" }));
    await flush();
    expect(container.textContent).toContain("You’re using your ChatGPT plan");
    expect(container.textContent).toContain("person@example.test");
    expect(container.textContent).toContain("Using ChatGPT plan");
    await act(async () => button("Got it")!.click());
    expect(container.textContent).not.toContain("You’re using your ChatGPT plan");
    expect(flag.read()).toBe(true);
    await act(async () => button("Manage usage")!.click());
    expect(openUsage).toHaveBeenCalledOnce();
    await act(async () => button("Disconnect ChatGPT")!.click());
    await flush();
    expect(native.disconnect).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("ChatGPT is disconnected.");
    expect(button("Continue with ChatGPT")).toBeDefined();
  });

  it("reattaches to a sign-in that outlives the Settings mount and refreshes when it finishes", async () => {
    let finish!: (value: ChatGptConnectionStatus) => void;
    const native = connection([{ state: "disconnected", email: null }], () => new Promise((resolve) => { finish = resolve; }));
    const flag = memoryFlag();
    const card = () => <ChatGptPlanSettings connection={native} connect={native.connect} openUsage={noop} confirmed={flag} />;
    await act(() => root.render(card()));
    await flush();
    await act(async () => button("Continue with ChatGPT")!.click());
    await act(() => root.render(<p>Timeline</p>));
    await act(() => root.render(card()));
    await flush();
    expect(container.textContent).toContain("Finish signing in to ChatGPT in your browser.");
    await act(async () => finish({ state: "connectedWithPlanUsage", email: "new@example.test" }));
    await flush();
    expect(container.textContent).toContain("new@example.test");
    expect(container.textContent).toContain("Using ChatGPT plan");
    expect(container.textContent).not.toContain("Finish signing in");
  });

  it("ignores an earlier status response after an external sign-in changes the connection", async () => {
    let oldStatus!: (value: ChatGptConnectionStatus) => void;
    let first = true;
    const connected = { state: "connectedWithPlanUsage" as const, email: "current@example.test" };
    const native = createChatGptConnection(async (command) => {
      if (command === "chatgpt_status" && first) { first = false; return new Promise((resolve) => { oldStatus = resolve; }); }
      return connected;
    });
    await act(() => root.render(<ChatGptPlanSettings connection={native} connect={native.connect} openUsage={noop} confirmed={memoryFlag()} />));
    await act(async () => { await native.connect(); });
    await flush();
    expect(container.textContent).toContain("current@example.test");
    await act(async () => oldStatus({ state: "disconnected", email: null }));
    await flush();
    expect(container.textContent).toContain("current@example.test");
    expect(button("Continue with ChatGPT")).toBeUndefined();
  });

  it("handles a failed cancellation without an unhandled rejection", async () => {
    const native = createChatGptConnection(async (command) => {
      if (command === "chatgpt_status") return { state: "disconnected", email: null };
      if (command === "chatgpt_connect") return new Promise(() => undefined);
      if (command === "chatgpt_cancel_connect") throw "ChatGPT could not cancel sign-in.";
      return undefined;
    });
    await act(() => root.render(<ChatGptPlanSettings connection={native} connect={native.connect} openUsage={noop} confirmed={memoryFlag()} />));
    await flush();
    await act(async () => button("Continue with ChatGPT")!.click());
    await act(async () => button("Cancel ChatGPT sign-in")!.click());
    await flush();
    expect(container.querySelector('[role="alert"]')?.textContent).toBe("ChatGPT could not cancel sign-in.");
  });

  it("does not repeat the confirmation once confirmed, and shows plan usage off and reconnect", async () => {
    const flag = memoryFlag();
    flag.write();
    await act(() => root.render(<ChatGptPlanSettings connection={connection([{ state: "connectedWithPlanUsage", email: "a@example.test" }])} connect={vi.fn()} openUsage={noop} confirmed={flag} />));
    await flush();
    expect(container.textContent).not.toContain("You’re using your ChatGPT plan");
    for (const [state, text] of [["connectedWithoutPlanUsage", "Plan usage is off."], ["needsReconnect", "Reconnect ChatGPT to use your plan."]] as const) {
      await act(() => root.render(<ChatGptPlanCard state={state} email="a@example.test" onConnect={noop} onCancel={noop} onDisconnect={noop} onManageUsage={noop} onConfirm={noop} />));
      expect(container.textContent).toContain(text);
      expect(button("Continue with ChatGPT")).toBeDefined();
      expect(button("Disconnect ChatGPT")).toBeDefined();
    }
  });
});

describe("Daily Brief plan states", () => {
  const briefing = { text: "Take time for your walk.", localDate: "2026-11-12", timezone: "America/New_York", generatedAt: "2026-11-12T13:00:00Z",
    expiresAt: "2026-11-12T23:00:00Z", warnings: [], suggestions: [], occurrenceRefs: [] } as unknown as DailyBriefing;

  it("shows Using ChatGPT plan with Manage usage, and plan usage off with Continue with ChatGPT", async () => {
    const manage = vi.fn();
    await act(() => root.render(<DailyBriefBubble state="ready" briefing={briefing} onDismiss={noop} plan={{ usage: "plan", onManageUsage: manage, onConnect: noop }} />));
    expect(container.textContent).toContain("Using ChatGPT plan");
    await act(async () => button("Manage usage")!.click());
    expect(manage).toHaveBeenCalledOnce();
    await act(() => root.render(<DailyBriefBubble state="ready" briefing={briefing} onDismiss={noop} plan={{ usage: "plan_off", onManageUsage: noop, onConnect: noop }} />));
    expect(container.textContent).toContain("ChatGPT plan usage is off");
    expect(button("Continue with ChatGPT")).toBeDefined();
    await act(() => root.render(<DailyBriefBubble state="ready" briefing={briefing} onDismiss={noop} />));
    expect(container.textContent).not.toContain("ChatGPT");
  });

  it("makes Manage usage the primary action of the usage-limit notice", async () => {
    await act(() => root.render(<DailyBriefBubble state="error" message="ChatGPT usage limit reached." onDismiss={noop}
      action={{ label: "Manage usage", onClick: noop }} onRetry={noop} retryLabel="Try again" />));
    // Close sits on the title row, before the notice's own actions.
    const actions = [...container.querySelectorAll("[data-daily-brief-state=error] button")].map((element) => element.textContent).filter((label) => label !== "Close");
    expect(actions.slice(0, 2)).toEqual(["Manage usage", "Try again"]);
    expect(button("Manage usage")!.className).toContain("product-action-primary");
  });
});
