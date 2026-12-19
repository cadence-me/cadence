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
});
