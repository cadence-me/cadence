// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { resolveTimeline } from "@cadence/core/resolvers/timeline.resolver";
import { resolveAnalytics } from "@cadence/core/resolvers/analytics.resolver";
import { Product } from "../apps/desktop/src/product";

// Ticket 406: an answer to the account review and a background sync round never overlap.
// Before this rule a round started by a save, the online event or the retry timer could
// record the answer's result first (the answer then failed on a stale baseline although it
// was applied), or put back a review that had just been answered.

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
const conflict = { kind: "behavior", id: "b", reason: "concurrent_update", baseline: { title: "Walk" }, local: { title: "Walk outside" }, hosted: { title: "Walk the dog" } };
const current = { state: "current", completedAt: now.toString() };
let root: Root;
let container: HTMLDivElement;
async function settle() { await act(async () => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); }); }
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label);
const radio = (label: string) => Array.from(container.querySelectorAll("label")).find((item) => item.textContent?.trim() === label)?.querySelector("input");
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }

describe("Cadence for Mac: answering the account review while a sync is asked for", () => {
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
    mocks.sync.mockResolvedValue({ state: "conflict", count: 1 });
    mocks.plan.mockResolvedValue({ inputs: { marker: "planned" }, plan: { conflicts: [conflict] } });
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

  async function openReviewAndChoose() {
    await act(() => root.render(createElement(Product)));
    await settle();
    await vi.waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(1));
    await act(() => button("Open account settings")!.click());
    await settle();
    expect(container.textContent).toContain("Review conflicts (1)");
    await act(() => radio("Use account version")!.click());
  }

  it("holds a sync asked for during the answer, then runs it once the answer is applied", async () => {
    const answer = deferred<typeof current>();
    mocks.reviewed.mockReturnValue(answer.promise);
    await openReviewAndChoose();
    expect(mocks.sync).toHaveBeenCalledTimes(1);

    await act(() => button("Apply choices")!.click());
    await settle();
    expect(mocks.reviewed).toHaveBeenCalledTimes(1);
    // The connection comes back while the answer is on its way: no round starts beside it.
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(mocks.sync).toHaveBeenCalledTimes(1);
    expect(mocks.plan).toHaveBeenCalledTimes(1);

    mocks.sync.mockResolvedValue(current);
    await act(async () => { answer.resolve(current); });
    await settle();
    // The held sync runs now, and nothing puts the answered review back.
    await vi.waitFor(() => expect(mocks.sync).toHaveBeenCalledTimes(2));
    await settle();
    expect(mocks.reviewed).toHaveBeenCalledTimes(1);
    expect(container.textContent).not.toContain("Review conflicts");
  });

  it("waits for a running sync round before it sends the answer", async () => {
    mocks.reviewed.mockResolvedValue(current);
    await openReviewAndChoose();
    const round = deferred<{ state: "conflict"; count: number }>();
    mocks.sync.mockReturnValue(round.promise);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect(mocks.sync).toHaveBeenCalledTimes(2);

    await act(() => button("Apply choices")!.click());
    await settle();
    expect(mocks.reviewed).not.toHaveBeenCalled();

    await act(async () => { round.resolve({ state: "conflict", count: 1 }); });
    await settle();
    await vi.waitFor(() => expect(mocks.reviewed).toHaveBeenCalledTimes(1));
    await settle();
    expect(container.textContent).not.toContain("Review conflicts");
  });
});
