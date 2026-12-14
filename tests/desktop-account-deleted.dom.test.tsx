// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { resolveTimeline } from "@cadence/core/resolvers/timeline.resolver";
import { resolveAnalytics } from "@cadence/core/resolvers/analytics.resolver";
import { Product } from "../apps/desktop/src/product";
import { ACCOUNT_DELETED_MESSAGE } from "../apps/desktop/src/sync-engine";

// Ticket 406: a Mac linked to an account deleted elsewhere stops syncing for good, drops the
// link the way "Disconnect, keep local copy" does, keeps its data and says so once.

const mocks = vi.hoisted(() => ({ timeline: vi.fn(), behaviors: vi.fn(), command: vi.fn(), listen: vi.fn(), events: vi.fn(), reminders: vi.fn(),
  shortcutContext: vi.fn(), shortcutStates: vi.fn(), sync: vi.fn(), plan: vi.fn(), reviewed: vi.fn(), disconnect: vi.fn(), linked: true }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: () => true, invoke: vi.fn(async (command: string) => {
  if (command === "read_update_configuration") return { configured: false, version: "0.1.0" };
  throw new Error(`Unexpected native command: ${command}`);
}) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("../apps/desktop/src/account/auth", () => ({
  readDesktopAuthConfig: () => ({ url: "https://example.invalid", key: "synthetic" }),
  DesktopAuth: class {
    constructor(_config: unknown, private changed: (state: unknown) => void) {}
    async initialize() { this.changed({ status: "linked", userId: "synthetic-account", email: "owner@example.test", name: "Cadence User" }); return () => {}; }
    async firstLinkBaseline() { return mocks.linked ? "synthetic-baseline" : null; }
    async disconnect(mode: string) { const result = await mocks.disconnect(mode); mocks.linked = false; this.changed({ status: "local" }); return result; }
    accountClient() { return {}; }
    async dispose() {}
  },
}));
vi.mock("../apps/desktop/src/account/account-sync", () => ({ synchronizeAccount: mocks.sync, planAccountSync: mocks.plan, synchronizeReviewedAccount: mocks.reviewed, forgetPendingAccountSyncApply: vi.fn() }));
vi.mock("../apps/desktop/src/native-spike", () => ({ readNativeEvents: mocks.events }));
vi.mock("../apps/desktop/src/local-timeline.service", () => ({ loadLocalTimeline: mocks.timeline }));
vi.mock("../apps/desktop/src/local-behaviors-read.service", () => ({ getLocalBehaviorsPageData: mocks.behaviors }));
vi.mock("../apps/desktop/src/local-store", () => ({ localCommand: mocks.command }));
vi.mock("../apps/desktop/src/local-period.service", () => ({
  readLocalPeriodList: async () => ({ periods: [], labelSuggestions: [], noteShortcuts: [] }),
  createLocalPeriodActions: () => ({ save: vi.fn(), end: vi.fn(), remove: vi.fn(), saveNote: vi.fn() }),
  withPeriodNoteShortcuts: (inline: Record<string, unknown[]>) => inline,
}));
vi.mock("../apps/desktop/src/local-note-shortcut.service", () => ({
  createLocalNoteShortcutStore: () => ({ userId: "11111111-1111-4111-8111-111111111111", readContext: mocks.shortcutContext, readStates: mocks.shortcutStates, commit: vi.fn() }),
}));
vi.mock("../apps/desktop/src/local-reminder.service", () => ({
  reconcileLocalReminders: mocks.reminders, retainNativeDeliveryEvents: vi.fn(), requestLocalNotificationPermission: vi.fn(), reminderCoverageView: vi.fn(),
}));

const now = Temporal.Instant.from("2026-12-01T15:00:00Z");
const profile = { id: "11111111-1111-4111-8111-111111111111", email: "", display_name: null, timezone: "UTC", created_at: now.toString(), updated_at: now.toString() };
const deleted = { state: "deleted", message: ACCOUNT_DELETED_MESSAGE };
let root: Root;
let container: HTMLDivElement;
async function settle() { await act(async () => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); }); }
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label);

describe("Cadence for Mac: an account deleted elsewhere", () => {
  beforeEach(() => {
    vi.clearAllMocks(); mocks.linked = true; Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: vi.fn() });
    localStorage.setItem("cadence-first-run-dismissed", "true");
    mocks.listen.mockResolvedValue(() => {}); mocks.events.mockResolvedValue([]);
    mocks.reminders.mockRejectedValue(new Error("OS readback unavailable in this test"));
    mocks.command.mockImplementation(async (operation: string) => {
      if (operation === "readProfile") return profile;
      if (operation === "readImportRuns") return [];
      if (operation === "readImportSnapshot") return {};
      throw new Error(`Unexpected local command: ${operation}`);
    });
    mocks.shortcutContext.mockImplementation(async () => ({ state: null, globalState: null, behavior: null, notes: [], importedOccurrenceIds: [] }));
    mocks.shortcutStates.mockResolvedValue([]);
    mocks.timeline.mockResolvedValue({ profile, behaviors: [], categories: [], timeline: resolveTimeline({ now, timezone: profile.timezone, occurrences: [] }) });
    mocks.behaviors.mockResolvedValue({ behaviors: { activeBehaviors: [], archivedBehaviors: [], categories: [] }, analytics: resolveAnalytics({ now, timezone: profile.timezone, occurrences: [] }) });
    mocks.sync.mockResolvedValue(deleted);
    mocks.disconnect.mockResolvedValue({ backupPath: null, databasePath: "/synthetic/cadence.sqlite" });
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

  it("stops syncing, keeps the local copy, and says why once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await act(() => root.render(createElement(Product)));
      await settle();
      await vi.waitFor(() => expect(mocks.disconnect).toHaveBeenCalledTimes(1));
      await settle();
      expect(mocks.disconnect).toHaveBeenCalledWith("keep");
      expect(mocks.sync).toHaveBeenCalledTimes(1);
      expect(mocks.plan).not.toHaveBeenCalled();

      // No retry timer, no online retry, no review.
      await act(async () => { vi.advanceTimersByTime(120_000); });
      await act(async () => { window.dispatchEvent(new Event("online")); });
      await settle();
      expect(mocks.sync).toHaveBeenCalledTimes(1);

      await act(() => button("Settings")!.click());
      await settle();
      expect(Array.from(container.querySelectorAll('[role="alert"]')).filter((node) => node.textContent === ACCOUNT_DELETED_MESSAGE)).toHaveLength(1);
      expect(button("Sync now")).toBeUndefined();
      expect(container.textContent).not.toContain("Review conflicts");
      // The local data was never touched: only reads reached the local store.
      expect(mocks.command.mock.calls.map(([operation]) => operation).filter((operation) => !/^read/.test(operation))).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  // The saved session is still on the Mac when the link cannot be dropped, so the app must not
  // say the link is gone: signing in again would bring the deleted account back.
  it("keeps Disconnect within reach when the link cannot be dropped, and does not sync again", async () => {
    mocks.disconnect.mockRejectedValueOnce(new Error("The Keychain item could not be removed."));
    await act(() => root.render(createElement(Product)));
    await settle();
    await vi.waitFor(() => expect(mocks.disconnect).toHaveBeenCalledTimes(1));
    await settle();
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(mocks.sync).toHaveBeenCalledTimes(1);

    await act(() => button("Settings")!.click());
    await settle();
    expect(Array.from(container.querySelectorAll('[role="status"]')).map((node) => node.textContent)).toContain(ACCOUNT_DELETED_MESSAGE);
    expect(Array.from(container.querySelectorAll('[role="alert"]')).map((node) => node.textContent)).not.toContain(ACCOUNT_DELETED_MESSAGE);
    expect(container.textContent).toContain("The Keychain item could not be removed.");
    expect(button("Sync now")).toBeUndefined();

    // The person tries again; this time the link is dropped.
    await act(() => button("Keep a local copy")!.click());
    await settle();
    expect(mocks.disconnect).toHaveBeenCalledTimes(2);
    expect(mocks.disconnect).toHaveBeenLastCalledWith("keep");
    expect(container.textContent).toContain("Local copy kept at /synthetic/cadence.sqlite");
    expect(mocks.sync).toHaveBeenCalledTimes(1);
  });
});
