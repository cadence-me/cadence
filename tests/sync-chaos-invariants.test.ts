import { describe, expect, it } from "vitest";
import type { AccountSyncEntity } from "@cadence/core/resolvers/account-sync.resolver";
import { compareModeEndStates } from "./helpers/sync-chaos/invariants";

describe("sync chaos mode end-state comparator", () => {
  it("treats semantically identical delta and full snapshots with different UUIDs, server timestamps, and tie-broken sort_order as equal", () => {
    const delta: AccountSyncEntity[] = [
      {
        kind: "behavior",
        id: "11111111-1111-4111-8111-111111111111",
        value: {
          id: "11111111-1111-4111-8111-111111111111",
          title: "Walk",
          created_at: "2026-12-19T05:00:00.100Z",
          updated_at: "2026-12-19T05:00:00.100Z",
        },
      },
      {
        kind: "schedule_slot",
        id: "22222222-2222-4222-8222-222222222222",
        value: {
          id: "22222222-2222-4222-8222-222222222222",
          behavior_id: "11111111-1111-4111-8111-111111111111",
          start_time: "07:00:00",
          sort_order: 1,
        },
      },
      {
        kind: "configuration_event",
        id: "33333333-3333-4333-8333-333333333333",
        value: {
          id: "33333333-3333-4333-8333-333333333333",
          behavior_id: "11111111-1111-4111-8111-111111111111",
          effective_at: "2026-12-19T05:00:01Z",
          next_configuration: {
            scheduleGraph: [{ sortOrder: 0, timeEntries: [{ startTime: "07:00:00", sortOrder: 1 }, { startTime: "09:00:00", sortOrder: 0 }] }],
          },
        },
      },
    ];
    const full: AccountSyncEntity[] = [
      {
        kind: "behavior",
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        value: {
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          title: "Walk",
          created_at: "2026-12-19T05:01:00.900Z",
          updated_at: "2026-12-19T05:01:00.900Z",
        },
      },
      {
        kind: "schedule_slot",
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        value: {
          id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
          behavior_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          start_time: "07:00:00",
          sort_order: 2,
        },
      },
      {
        kind: "configuration_event",
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        value: {
          id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
          behavior_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          effective_at: "2026-12-19T05:01:02Z",
          next_configuration: {
            scheduleGraph: [{ sortOrder: 1, timeEntries: [{ startTime: "09:00:00", sortOrder: 1 }, { startTime: "07:00:00", sortOrder: 0 }] }],
          },
        },
      },
    ];
    expect(compareModeEndStates(delta, full)).toEqual([]);
  });

  it("reports real row count or semantic field differences between delta and full", () => {
    const delta: AccountSyncEntity[] = [
      { kind: "behavior", id: "11111111-1111-4111-8111-111111111111", value: { id: "11111111-1111-4111-8111-111111111111", title: "Walk" } },
    ];
    const full: AccountSyncEntity[] = [
      { kind: "behavior", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", value: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", title: "Run" } },
    ];
    const violations = compareModeEndStates(delta, full);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toMatchObject({
      invariant: "mode-divergence",
      signature: "behavior canonical row differs between delta and full",
    });
    expect(violations[0]!.detail).toContain('title: "Walk" | "Run"');
  });

  it("preserves null vs non-null server-clock fields so unresolved vs completed rows never match", () => {
    const delta: AccountSyncEntity[] = [
      { kind: "occurrence", id: "11111111-1111-4111-8111-111111111111", value: { id: "11111111-1111-4111-8111-111111111111", status: "completed", completed_at: "2026-12-19T05:00:00Z" } },
    ];
    const full: AccountSyncEntity[] = [
      { kind: "occurrence", id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", value: { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", status: "completed", completed_at: null } },
    ];
    const violations = compareModeEndStates(delta, full);
    expect(violations).toHaveLength(1);
    expect(violations[0]!.detail).toContain('completed_at: "<clock>" | null');
  });

  it("detects when otherwise identical child rows attach to different parent Behaviors", () => {
    const walkA = "11111111-1111-4111-8111-111111111111";
    const readA = "22222222-2222-4222-8222-222222222222";
    const schedA = "33333333-3333-4333-8333-333333333333";

    const walkB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const readB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const schedB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    const delta: AccountSyncEntity[] = [
      { kind: "behavior", id: walkA, value: { id: walkA, title: "Walk" } },
      { kind: "behavior", id: readA, value: { id: readA, title: "Read" } },
      { kind: "schedule", id: schedA, value: { id: schedA, behavior_id: walkA, recurrence_type: "daily" } },
    ];
    const full: AccountSyncEntity[] = [
      { kind: "behavior", id: walkB, value: { id: walkB, title: "Walk" } },
      { kind: "behavior", id: readB, value: { id: readB, title: "Read" } },
      { kind: "schedule", id: schedB, value: { id: schedB, behavior_id: readB, recurrence_type: "daily" } },
    ];

    const violations = compareModeEndStates(delta, full);
    expect(violations.length).toBeGreaterThan(0);
    expect(violations.some((v) => v.invariant === "mode-divergence" && v.signature === "schedule canonical row differs between delta and full")).toBe(true);
  });

  it("detects multi-hop relationship swaps even when parent fields match", () => {
    const b1A = "11111111-1111-4111-8111-111111111111";
    const b2A = "22222222-2222-4222-8222-222222222222";
    const s1A = "33333333-3333-4333-8333-333333333333";
    const s2A = "44444444-4444-4444-8444-444444444444";
    const oA = "55555555-5555-4555-8555-555555555555";

    const b1B = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const b2B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const s1B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    const s2B = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const oB = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

    const delta: AccountSyncEntity[] = [
      { kind: "behavior", id: b1A, value: { id: b1A, title: "Habit" } },
      { kind: "behavior", id: b2A, value: { id: b2A, title: "Habit" } },
      { kind: "schedule", id: s1A, value: { id: s1A, behavior_id: b1A, recurrence_type: "daily" } },
      { kind: "schedule", id: s2A, value: { id: s2A, behavior_id: b2A, recurrence_type: "weekly" } },
      { kind: "occurrence", id: oA, value: { id: oA, behavior_id: b1A, local_date: "2026-12-01" } },
    ];
    const full: AccountSyncEntity[] = [
      { kind: "behavior", id: b1B, value: { id: b1B, title: "Habit" } },
      { kind: "behavior", id: b2B, value: { id: b2B, title: "Habit" } },
      { kind: "schedule", id: s1B, value: { id: s1B, behavior_id: b1B, recurrence_type: "daily" } },
      { kind: "schedule", id: s2B, value: { id: s2B, behavior_id: b2B, recurrence_type: "weekly" } },
      { kind: "occurrence", id: oB, value: { id: oB, behavior_id: b2B, local_date: "2026-12-01" } },
    ];

    const violations = compareModeEndStates(delta, full);
    expect(violations.some((v) => v.invariant === "mode-divergence" && v.signature === "occurrence canonical row differs between delta and full")).toBe(true);
  });

  it("treats isomorphic cyclic graphs with different UUIDs and entity order as equal", () => {
    const bA = "11111111-1111-4111-8111-111111111111";
    const cfgA = "22222222-2222-4222-8222-222222222222";
    const sA = "33333333-3333-4333-8333-333333333333";

    const bB = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const cfgB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const sB = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    const delta: AccountSyncEntity[] = [
      { kind: "behavior", id: bA, value: { id: bA, title: "Walk", current_configuration_event_id: cfgA } },
      { kind: "configuration_event", id: cfgA, value: { id: cfgA, behavior_id: bA, next_configuration: { schedule_graph: [{ id: sA, sort_order: 0 }] } } },
      { kind: "schedule", id: sA, value: { id: sA, behavior_id: bA, sort_order: 0 } },
    ];
    const full: AccountSyncEntity[] = [
      { kind: "schedule", id: sB, value: { id: sB, behavior_id: bB, sort_order: 3 } },
      { kind: "configuration_event", id: cfgB, value: { id: cfgB, behavior_id: bB, next_configuration: { schedule_graph: [{ id: sB, sort_order: 3 }] } } },
      { kind: "behavior", id: bB, value: { id: bB, title: "Walk", current_configuration_event_id: cfgB } },
    ];

    expect(compareModeEndStates(delta, full)).toEqual([]);
  });
});
