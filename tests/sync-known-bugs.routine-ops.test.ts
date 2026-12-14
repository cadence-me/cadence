// @vitest-environment jsdom
import { LinkProvider, RefreshProvider, type RuntimeLinkProps } from "@cadence/ui/runtime";
import { Temporal } from "@js-temporal/polyfill";
import { createElement, type ComponentProps, type ComponentType } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BehaviorDataStore, BehaviorGraphRecord } from "@cadence/core/behavior-store";
import { resolveAccountSync, type AccountSyncEntity, type AccountSyncSnapshot } from "@cadence/core/resolvers/account-sync.resolver";
import { resolveAnalytics } from "@cadence/core/resolvers/analytics.resolver";
import { mirrorParentSchedule } from "@cadence/core/resolvers/sub-behavior.resolver";
import { setBehaviorActive } from "@cadence/core/services/behavior.service";
import { toBehaviorView } from "@cadence/core/services/behavior-views";
import type { Json } from "@cadence/core/types/json";
import { BehaviorList } from "../components/behaviors/BehaviorList";
import { createDomMount, type DomMount } from "./helpers/dom-test-harness";
import { storedBehavior } from "./helpers/export-row-fixture";

// Pure halves of the routine operation errors the chaos simulator found (seeds 44, 116 and
// 180). Ticket 405 fixed the first two (B35); the Restore test still pins what the code
// decides today, with what it should decide above it. The gated twins are in
// `sync-known-bugs.routine-ops.sim.test.ts`.

type Value = Record<string, Json>;
const profile: AccountSyncEntity = { kind: "profile", id: "profile", value: { timezone: "UTC" } };
const snap = (...entities: AccountSyncEntity[]): AccountSyncSnapshot => ({ entities: [profile, ...entities] });
const behavior = (id: string): AccountSyncEntity => ({ kind: "behavior", id, value: {
  id, title: id, description: null, reminder_offset_minutes: 0, parent_behavior_id: null, sub_behavior_sort_order: 0,
  inherit_parent_schedule: false, routine_schedule: null, current_configuration_event_id: null,
} });
const schedule = (id: string, behaviorId: string): AccountSyncEntity => ({ kind: "schedule", id, value: { id, behavior_id: behaviorId, sort_order: 0 } });
const slot = (id: string, behaviorId: string, scheduleId: string, startTime: string, order: number): AccountSyncEntity => ({
  kind: "schedule_slot", id, value: { id, behavior_id: behaviorId, behavior_schedule_id: scheduleId, start_time: startTime, sort_order: order },
});
const slotOrders = (entities: readonly AccountSyncEntity[]) => entities
  .filter(({ kind }) => kind === "schedule_slot").map(({ value }) => `${String((value as Value).start_time).slice(0, 5)}#${String((value as Value).sort_order)}`).sort();

describe("sync bugs fixed: time entry order after two devices add a time (pure)", () => {
  // Seed 44. The Mac and the web each add a different time to Walk (19:00, 12:00) before they
  // sync; each form numbers its new time 2. The merged schedule keeps unique positions
  // ("Time entry sort orders must be unique non-negative integers."): the times both copies
  // held keep theirs, and the new ones take 2 and 3 in a stable order.
  it("a time added on the Mac and another added on the web take distinct positions", () => {
    const base = [behavior("walk"), schedule("s", "walk"), slot("nine", "walk", "s", "09:00:00", 0), slot("three", "walk", "s", "15:00:00", 1)];
    const result = resolveAccountSync({ accountLinkId: "link", baseline: snap(...base),
      local: snap(...base, slot("mac-seven", "walk", "s", "19:00:00", 2)), hosted: snap(...base, slot("web-noon", "walk", "s", "12:00:00", 2)) });
    expect(result.conflicts).toEqual([]);
    expect(slotOrders(result.mergedEntities)).toEqual(["09:00#0", "12:00#3", "15:00#1", "19:00#2"]);
    // Every copy plans the same positions whichever side lists its rows first.
    const swapped = resolveAccountSync({ accountLinkId: "link", baseline: snap(...base),
      local: snap(slot("mac-seven", "walk", "s", "19:00:00", 2), ...base), hosted: snap(slot("web-noon", "walk", "s", "12:00:00", 2), ...base) });
    expect(slotOrders(swapped.mergedEntities)).toEqual(slotOrders(result.mergedEntities));
  });

  // "Follow parent schedule" copies a parent's stored positions into the child's graph; a
  // parent stored before this fix may still hold two times at one position.
  it("following a parent whose stored times share a position numbers the copied times by their order", () => {
    const mirror = mirrorParentSchedule({ parent: {
      fields: { recurrence_rule: { frequency: "daily", interval: 1 }, scheduled_time: "09:00", timezone: "America/New_York",
        end_on: null, end_time: null, pause_from_on: null, pause_from_time: null, pause_back_on: null },
      schedules: [{ id: "s", recurrence_rule: { frequency: "daily", interval: 1 }, sort_order: 0, slots: [
        { id: "nine", kind: "exact", preset: null, start_time: "09:00", end_time: null, sort_order: 0 },
        { id: "three", kind: "exact", preset: null, start_time: "15:00", end_time: null, sort_order: 1 },
        { id: "web-noon", kind: "exact", preset: null, start_time: "12:00", end_time: null, sort_order: 2 },
        { id: "mac-seven", kind: "exact", preset: null, start_time: "19:00", end_time: null, sort_order: 2 },
      ] }],
    } });
    expect(mirror.schedules[0]!.slots.map((row) => row.sort_order)).toEqual([0, 1, 2, 3]);
  });
});

describe("known bugs: Restore on a step of an archived routine", () => {
  const NOW = Temporal.Instant.from("2026-12-05T14:00:00Z");
  const PARENT = "11111111-1111-4111-8111-111111111111";
  const STEP = "22222222-2222-4222-8222-222222222222";
  const ARCHIVED_AT = "2026-12-05T13:00:00.000Z";
  const row = (id: string, title: string, fields: Partial<BehaviorGraphRecord>) =>
    ({ ...storedBehavior(), id, title, active: false, archived_at: ARCHIVED_AT, ...fields }) as unknown as BehaviorGraphRecord;
  const parent = row(PARENT, "Piano routine", { routine_schedule: { kind: "parent", times: [] } });
  const step = row(STEP, "Scales", { parent_behavior_id: PARENT, inherit_parent_schedule: true, sub_behavior_sort_order: 0 });
  let mounted: DomMount | null = null;

  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
    vi.useRealTimers();
  });

  // Seeds 116 and 180. Archiving a routine archives its steps (docs/PRODUCT_SPEC.md,
  // "Sub-behaviors and routines" 6: "A sub-behavior cannot be restored under an archived
  // parent."). Correct: the archived routine's nested steps offer no Restore (the parent's
  // Restore brings back the steps archived with it), as the list already hides run actions a
  // following step cannot take. Today Behaviors (web and Mac share `BehaviorList`) shows a
  // Restore button on each nested step, and every press is refused with "Restore the parent
  // Behavior first." (`setBehaviorActive` in packages/core/src/services/behavior.service.ts).
  it("known bug: an archived routine's steps each offer Restore, which is always refused", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(NOW.epochMilliseconds));
    const unchanged = async <T>(state: T) => state;
    const list = createElement(BehaviorList, {
      activeBehaviors: [], archivedBehaviors: [toBehaviorView(parent, NOW), toBehaviorView(step, NOW)], categories: [], reminderRuntime: "web",
      analytics: resolveAnalytics({ occurrences: [], now: NOW, timezone: "America/New_York" }),
      updateAction: unchanged, archiveAction: unchanged, restoreAction: unchanged, archiveNoteAction: unchanged,
      statusAction: unchanged, noteAction: unchanged, stopTimeTrackingAction: unchanged, resetTimeTrackingAction: unchanged,
    });
    mounted = createDomMount();
    // The providers' props name `children`, which createElement takes as its third argument.
    const link: ComponentType<RuntimeLinkProps> = (props) => createElement("a", { href: props.href }, props.children);
    const linkProps = { component: link } as ComponentProps<typeof LinkProvider>;
    const refreshProps = { onRefresh: () => undefined } as ComponentProps<typeof RefreshProvider>;
    await mounted.render(createElement(LinkProvider, linkProps, createElement(RefreshProvider, refreshProps, list)));
    const nested = mounted.container.querySelector<HTMLElement>(`[data-sub-behavior="true"][data-behavior-id="${STEP}"]`);
    expect(nested).not.toBeNull();
    expect([...nested!.querySelectorAll("button")].map((button) => button.textContent?.trim())).toContain("Restore");

    const store: BehaviorDataStore = {
      getBehaviorById: async (id) => [parent, step].find((candidate) => candidate.id === id) ?? null,
      listBehaviors: async () => [parent, step],
      createBehaviorWithAtomicScheduleGraph: async () => { throw new Error("unexpected"); },
      updateBehaviorWithAtomicScheduleGraph: async () => { throw new Error("unexpected"); },
    };
    await expect(setBehaviorActive(store, { behaviorId: STEP, active: true, recordedAt: NOW.toString() }))
      .rejects.toThrow("Restore the parent Behavior first.");
  });
});
