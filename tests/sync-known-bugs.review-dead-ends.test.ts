// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { resolveAccountSync, resolveReviewedAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { resolveTimeline } from "@cadence/core/resolvers/timeline.resolver";
import { resolveAnalytics } from "@cadence/core/resolvers/analytics.resolver";
import { Product } from "../apps/desktop/src/product";

// The conflict review: the pure decisions in resolveReviewedAccountSync, and the Mac's React
// shell around it (apps/desktop/src/product.tsx), driven through the real component tree.

const mocks = vi.hoisted(() => ({ timeline: vi.fn(), behaviors: vi.fn(), command: vi.fn(), listen: vi.fn(), events: vi.fn(), reminders: vi.fn(),
  shortcutContext: vi.fn(), shortcutStates: vi.fn(), sync: vi.fn(), plan: vi.fn(), reviewed: vi.fn() }));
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
    async firstLinkBaseline() { return "synthetic-baseline"; }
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

const STALE = "The synchronization conflict review is stale. Review the current changes again.";

// ---- pure: small local snapshot helpers ----------------------------------------------------
const snap = (entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [{ kind: "profile", id: "profile", value: { timezone: "UTC" } }, ...entities] });
const behavior = (value: Record<string, string | boolean | null>): AccountSyncEntity => ({ kind: "behavior", id: "b", value: { id: "b", user_id: "owner", title: "Walk", description: null, active: true, current_configuration_event_id: "config-0", ...value } });
const configEvent = (id: string): AccountSyncEntity => ({ kind: "configuration_event", id, value: { id, behavior_id: "b", user_id: "owner" } });
const definitionEvent = (id: string): AccountSyncEntity => ({ kind: "definition_event", id, value: { id, behavior_id: "b", user_id: "owner" } });
const occurrence = (note: string | null): AccountSyncEntity => ({ kind: "occurrence", id: "o", value: { id: "o", behavior_id: "b", user_id: "owner", status: "unresolved", note, scheduled_for: "2026-12-02T01:00:00Z" } });
const review = (baseline: AccountSyncSnapshot, local: AccountSyncSnapshot, hosted: AccountSyncSnapshot) => resolveAccountSync({ accountLinkId: "link", baseline, local, hosted });

describe("known sync bugs: the conflict review itself (pure resolver)", () => {
  // Correct: a "Use this Mac version" decision either yields a plan the account can apply (it
  // carries a definition event for the description it reverts) or is not offered. Today the
  // resolver accepts it and plans a Behavior write that reverts the web's description with no
  // definition_event, which apply_account_sync_plan rejects with "A Behavior definition change
  // requires append-only definition history." (supabase/migrations/20261027221625_…sql:458-468).
  it("known bug: a reviewed 'Use this Mac version' plans a description revert without definition history", () => {
    const baseline = snap([configEvent("config-0"), behavior({})]);
    const local = snap([configEvent("config-0"), configEvent("config-mac"), behavior({ active: false, current_configuration_event_id: "config-mac" })]);
    const hosted = snap([configEvent("config-0"), definitionEvent("definition-web"), behavior({ description: "With the dog" })]);
    const offered = review(baseline, local, hosted);
    expect(offered.conflicts.map(({ kind, id, reason }) => `${kind}:${id}:${reason}`)).toEqual(["behavior:b:concurrent_update"]);

    const plan = resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: offered.fingerprints,
      decisions: [{ kind: "behavior", id: "b", choice: "local" }] });
    expect(plan.hostedWrites.map(({ kind, id, operation }) => `${kind}:${id}:${operation}`).sort()).toEqual(["behavior:b:upsert", "configuration_event:config-mac:upsert"]);
    expect(plan.hostedWrites.find(({ kind }) => kind === "behavior")?.value).toMatchObject({ description: null, active: false });
    // The account's definition event stays in the merged history while the row it describes is reverted.
    expect(plan.mergedEntities.some(({ kind, id }) => kind === "definition_event" && id === "definition-web")).toBe(true);
  });

  // Correct: an Occurrence that holds a Note is kept automatically, or its "Deleted" side is not
  // offered. Today the review offers both sides and the deleting one always throws.
  it("known bug: the review offers deleting an Occurrence with a Note and then refuses that choice", () => {
    const baseline = snap([configEvent("config-0"), behavior({}), occurrence(null)]);
    const local = snap([configEvent("config-0"), behavior({})]);
    const hosted = snap([configEvent("config-0"), behavior({}), occurrence("Take the long route")]);
    const offered = review(baseline, local, hosted);
    expect(offered.conflicts).toMatchObject([{ kind: "occurrence", id: "o", reason: "delete_vs_update", local: null }]);

    expect(() => resolveReviewedAccountSync({ accountLinkId: "link", baseline, local, hosted, reviewedFingerprints: offered.fingerprints,
      decisions: [{ kind: "occurrence", id: "o", choice: "local" }] }))
      .toThrow("An Occurrence with a Note, status history, tracked time, or resolved status cannot be deleted during synchronization.");
  });
});

// ---- the real Product tree -----------------------------------------------------------------
const now = Temporal.Instant.from("2026-12-01T15:00:00Z");
const profile = { id: "11111111-1111-4111-8111-111111111111", email: "", display_name: null, timezone: "UTC", created_at: now.toString(), updated_at: now.toString() };
const conflict = { kind: "behavior", id: "b", reason: "concurrent_update", baseline: { title: "Walk" }, local: { title: "Walk outside" }, hosted: { title: "Walk the dog" } };
const reviewedInputs = { marker: "inputs planned when the review opened" };
let root: Root;
let container: HTMLDivElement;
async function settle() { await act(async () => { for (let turn = 0; turn < 30; turn++) await Promise.resolve(); }); }
const button = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>("button")).find((item) => item.getAttribute("aria-label") === label || item.textContent?.trim() === label);
const radio = (label: string) => Array.from(container.querySelectorAll("label")).find((item) => item.textContent?.trim() === label)?.querySelector("input");

describe("known sync bugs: the conflict review itself (Cadence for Mac shell)", () => {
  beforeEach(() => {
    vi.clearAllMocks(); Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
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
    mocks.plan.mockResolvedValue({ inputs: reviewedInputs, plan: { conflicts: [conflict] } });
    mocks.reviewed.mockResolvedValue({ state: "failed", message: STALE });
    container = document.createElement("div"); document.body.append(container); root = createRoot(container);
  });
  afterEach(async () => { await act(() => root.unmount()); container.remove(); vi.restoreAllMocks(); });

  // B15, fixed by Ticket 406. A review is planned again on every sync (Sync now, the online
  // event, a resume), against the current data, and keeps the answers being chosen while the
  // conflicts are the same. An answer that went stale is planned again too: the same conflicts
  // take the same answers against the current data, so sync never stays paused.
  it("a stale review is planned again: Sync now, the online event and a resume re-plan it, and Apply answers the current data", async () => {
    let current = 0;
    const planned: unknown[] = [];
    mocks.plan.mockImplementation(async () => {
      const inputs = { marker: ++current };
      planned.push(inputs);
      return { inputs, plan: { conflicts: [conflict] } };
    });
    // The account accepts an answer only against the data as it is now.
    mocks.reviewed.mockImplementation(async (_profile: string, _client: unknown, inputs: { marker: number }) =>
      inputs.marker === current ? { state: "current", completedAt: now.toString() } : { state: "failed", message: STALE });
    await act(() => root.render(createElement(Product)));
    await settle();
    await vi.waitFor(() => expect(mocks.plan).toHaveBeenCalledTimes(1));
    expect(mocks.sync).toHaveBeenCalledTimes(1);

    await act(() => button("Open account settings")!.click());
    await settle();
    expect(container.textContent).toContain("Review conflicts (1)");
    await act(() => radio("Use account version")!.click());

    await act(() => button("Sync now")!.click());
    await settle();
    expect([mocks.sync.mock.calls.length, mocks.plan.mock.calls.length]).toEqual([2, 2]);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await settle();
    expect([mocks.sync.mock.calls.length, mocks.plan.mock.calls.length]).toEqual([3, 3]);
    mocks.events.mockResolvedValueOnce([{ kind: "resume" }]);
    await act(async () => { mocks.listen.mock.calls[0]![1]({ payload: null }); });
    await settle();
    await vi.waitFor(() => expect([mocks.sync.mock.calls.length, mocks.plan.mock.calls.length]).toEqual([4, 4]));
    // The same conflict after each re-plan: the answer being chosen is still selected.
    expect(radio("Use account version")!.checked).toBe(true);

    // The data changes once more after the last plan (midnight, an edit on the web).
    current++;
    await act(() => button("Apply choices")!.click());
    await settle();
    await vi.waitFor(() => expect(mocks.reviewed).toHaveBeenCalledTimes(2));
    expect(mocks.reviewed.mock.calls[0]![2]).toBe(planned[3]);
    expect(mocks.reviewed.mock.calls[0]![3]).toEqual([{ kind: "behavior", id: "b", choice: "hosted" }]);
    expect(mocks.reviewed.mock.calls[1]![2]).toBe(planned[4]);
    expect(mocks.reviewed.mock.calls[1]![3]).toEqual([{ kind: "behavior", id: "b", choice: "hosted" }]);
    expect(container.textContent).not.toContain("Review conflicts");
    expect(Array.from(container.querySelectorAll('[role="alert"]')).map((node) => node.textContent)).not.toContain(STALE);
  });
});
