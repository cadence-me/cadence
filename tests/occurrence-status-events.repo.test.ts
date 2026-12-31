import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyOccurrenceStatusTransitionRpc } from "@/lib/db/occurrenceStatusEvents.repo";
import type { Occurrence, OccurrenceStatusEvent } from "@/lib/types/database";
import { updateOccurrenceNoteIfExpected } from "@/lib/db/occurrences.repo";
import { readFileSync } from "node:fs";

describe("occurrence-status-events.repo", () => {
  const rpc = vi.fn();
  const SUPABASE = { rpc } as never;
  const NOW = "2026-06-08T14:30:00Z";

  describe("applyOccurrenceStatusTransitionRpc", () => {
    beforeEach(() => {
      vi.clearAllMocks();
    });

    it("passes the resolver plan to the transactional RPC and normalizes its result", async () => {
      const occurrence = buildOccurrence({ status: "completed", completedAt: NOW, statusMarkedAt: NOW });
      const statusEvent = buildStatusEvent();

      rpc.mockResolvedValue({ data: { status_changed: true, concurrent_duplicate: false, occurrence, status_event: statusEvent }, error: null });

      await expect(
        applyOccurrenceStatusTransitionRpc(SUPABASE, {
          occurrenceId: "occurrence-1",
          expectedStatus: "unresolved",
          expectedLatestEventId: null,
          status: "completed",
          completedAt: NOW,
          statusMarkedAt: NOW,
          cancelPendingReminders: true,
          event: {
            statusSemantics: "explicit_user_mark",
            recordedAt: NOW,
            effectiveAt: NOW,
            sourceCaptureMethod: "manual_tap",
            sourceConfidence: "high",
          },
        }),
      ).resolves.toEqual({ statusChanged: true, concurrentDuplicate: false, occurrence, statusEvent });

      expect(rpc).toHaveBeenCalledWith("apply_occurrence_status_transition", {
        target_occurrence_id: "occurrence-1",
        expected_status: "unresolved",
        expected_latest_event_id: null,
        planned_status: "completed",
        planned_completed_at: NOW,
        planned_status_marked_at: NOW,
        planned_event_semantics: "explicit_user_mark",
        planned_event_recorded_at: NOW,
        planned_event_effective_at: NOW,
        planned_event_source_capture_method: "manual_tap",
        planned_event_source_confidence: "high",
        planned_cancel_pending_reminders: true,
      });
    });

    it("names the unmark reason only when the plan has one, which selects the thirteen-argument overload (Ticket 447)", async () => {
      const occurrence = buildOccurrence({ status: "unresolved", completedAt: null, statusMarkedAt: null });
      rpc.mockResolvedValue({ data: { status_changed: true, concurrent_duplicate: false, occurrence, status_event: buildStatusEvent() }, error: null });
      const unmark = (reasonCode?: "unmark:timeline_row") => applyOccurrenceStatusTransitionRpc(SUPABASE, {
        occurrenceId: "occurrence-1",
        expectedStatus: "completed",
        expectedLatestEventId: "status-event-1",
        status: "unresolved",
        completedAt: null,
        statusMarkedAt: null,
        cancelPendingReminders: false,
        event: {
          statusSemantics: "explicit_user_correction",
          recordedAt: NOW,
          effectiveAt: null,
          sourceCaptureMethod: "manual_tap",
          sourceConfidence: "high",
          ...(reasonCode ? { reasonCode } : {}),
        },
      });

      await unmark("unmark:timeline_row");
      expect(rpc).toHaveBeenLastCalledWith("apply_occurrence_status_transition", expect.objectContaining({
        planned_status: "unresolved", planned_event_reason_code: "unmark:timeline_row",
      }));

      await unmark();
      expect(rpc.mock.lastCall![1]).not.toHaveProperty("planned_event_reason_code");
      expect(Object.keys(rpc.mock.lastCall![1])).toHaveLength(12);
    });

    it("passes a concurrent transition plan and returns its serialized duplicate", async () => {
      const occurrence = buildOccurrence({ status: "completed", completedAt: "2026-06-07T12:00:00Z", statusMarkedAt: "2026-06-07T12:00:00Z" });

      rpc.mockResolvedValue({ data: { status_changed: false, concurrent_duplicate: true, occurrence, status_event: null }, error: null });

      await expect(
        applyOccurrenceStatusTransitionRpc(SUPABASE, {
          occurrenceId: occurrence.id,
          expectedStatus: "unresolved",
          expectedLatestEventId: null,
          status: "completed",
          completedAt: NOW,
          statusMarkedAt: NOW,
          cancelPendingReminders: true,
          event: {
            statusSemantics: "explicit_user_mark",
            recordedAt: NOW,
            effectiveAt: NOW,
            sourceCaptureMethod: "manual_tap",
            sourceConfidence: "high",
          },
        }),
      ).resolves.toEqual({ statusChanged: false, concurrentDuplicate: true, occurrence, statusEvent: null });

      expect(rpc).toHaveBeenCalledWith(
        "apply_occurrence_status_transition",
        expect.objectContaining({
          expected_latest_event_id: null,
          planned_event_semantics: "explicit_user_mark",
          planned_event_recorded_at: NOW,
          planned_event_effective_at: NOW,
          planned_event_source_capture_method: "manual_tap",
          planned_event_source_confidence: "high",
          planned_cancel_pending_reminders: true,
        }),
      );
    });

    it("surfaces RPC failures without accepting a partial payload", async () => {
      const failure = new Error("status event insert failed");

      rpc.mockResolvedValue({ data: null, error: failure });

      await expect(
        applyOccurrenceStatusTransitionRpc(SUPABASE, {
          occurrenceId: "occurrence-1",
          expectedStatus: "unresolved",
          expectedLatestEventId: null,
          status: "completed",
          completedAt: NOW,
          statusMarkedAt: NOW,
          cancelPendingReminders: true,
          event: {
            statusSemantics: "explicit_user_mark",
            recordedAt: NOW,
            effectiveAt: NOW,
            sourceCaptureMethod: "manual_tap",
            sourceConfidence: "high",
          },
        }),
      ).rejects.toThrow(failure);
    });

    it.each([
      "Occurrence status changed concurrently. Review the latest status and try again.",
      "Occurrence status history changed concurrently. Review the latest status and try again.",
    ])("normalizes the nonretryable stale RPC error: %s", async (message) => {
      rpc.mockResolvedValue({ data: null, error: { code: "P0001", details: null, hint: null, message } });

      await expect(
        applyOccurrenceStatusTransitionRpc(SUPABASE, {
          occurrenceId: "occurrence-1",
          expectedStatus: "unresolved",
          expectedLatestEventId: null,
          status: "completed",
          completedAt: NOW,
          statusMarkedAt: NOW,
          cancelPendingReminders: true,
          event: {
            statusSemantics: "explicit_user_mark",
            recordedAt: NOW,
            effectiveAt: NOW,
            sourceCaptureMethod: "manual_tap",
            sourceConfidence: "high",
          },
        }),
      ).rejects.toThrow("Occurrence status changed. Review the latest status and try again.");
    });

    it("does not expose an unknown structured RPC error", async () => {
      rpc.mockResolvedValue({ data: null, error: { code: "P0001", details: null, hint: null, message: "private database failure" } });

      await expect(
        applyOccurrenceStatusTransitionRpc(SUPABASE, {
          occurrenceId: "occurrence-1",
          expectedStatus: "unresolved",
          expectedLatestEventId: null,
          status: "completed",
          completedAt: NOW,
          statusMarkedAt: NOW,
          cancelPendingReminders: true,
          event: null,
        }),
      ).rejects.toThrow("Unable to update this occurrence.");
    });

    it("rejects malformed RPC success payloads", async () => {
      rpc.mockResolvedValue({ data: { status_changed: true, concurrent_duplicate: false, occurrence: null, status_event: null }, error: null });

      await expect(
        applyOccurrenceStatusTransitionRpc(SUPABASE, {
          occurrenceId: "occurrence-1",
          expectedStatus: "unresolved",
          expectedLatestEventId: null,
          status: "completed",
          completedAt: NOW,
          statusMarkedAt: NOW,
          cancelPendingReminders: true,
          event: null,
        }),
      ).rejects.toThrow("Occurrence status transition returned an invalid payload.");
    });
  });

  function buildOccurrence(input: {
    status: "unresolved" | "completed" | "not_completed";
    completedAt: string | null;
    statusMarkedAt: string | null;
  }): Occurrence {
    return {
      id: "occurrence-1",
      user_id: "user-1",
      behavior_id: "behavior-1",
      behavior_schedule_slot_id: "slot-1",
      behavior_configuration_event_id: null,
      scheduled_for: "2026-06-08T14:00:00Z",
      local_date: "2026-06-08",
      schedule_kind: "exact",
      schedule_preset: null,
      schedule_range_identity: -1,
      schedule_start_time: "10:00:00",
      schedule_end_time: null,
      status: input.status,
      completed_at: input.completedAt,
      status_marked_at: input.statusMarkedAt,
      note: null,
      created_at: "2026-06-01T00:00:00Z",
      updated_at: NOW,
    };
  }

  function buildStatusEvent(): OccurrenceStatusEvent {
    return {
      id: "status-event-1",
      user_id: "user-1",
      occurrence_id: "occurrence-1",
      behavior_id: "behavior-1",
      previous_status: "unresolved",
      status: "completed",
      status_semantics: "explicit_user_mark",
      recorded_at: NOW,
      effective_at: NOW,
      local_date: "2026-06-08",
      timezone: "America/New_York",
      source_capture_method: "manual_tap",
      source_confidence: "high",
      revises_event_id: null,
      reason_code: null,
      created_at: NOW,
      updated_at: NOW,
    };
  }
});

describe("occurrence-notes.repo", () => {
  const maybeSingle = vi.fn();
  const select = vi.fn(() => ({ maybeSingle }));
  const is = vi.fn(() => ({ select }));
  const eq = vi.fn();
  const update = vi.fn();
  const from = vi.fn(() => ({ update }));
  const rpc = vi.fn(() => ({ maybeSingle }));
  const supabase = { from, rpc } as never;

  describe("updateOccurrenceNoteIfExpected", () => {
    beforeEach(() => {
      vi.clearAllMocks();
      maybeSingle.mockResolvedValue({ data: null, error: null });
      eq.mockReturnValue({ eq, is, select });
      update.mockReturnValue({ eq });
    });

    it.each([
      { expectedNote: null, method: is, value: null },
      { expectedNote: "Prior note", method: eq, value: "Prior note" },
    ])("guards the write with the exact prior note", async ({ expectedNote, method, value }) => {
      await updateOccurrenceNoteIfExpected(supabase, { userId: "user-1", occurrenceId: "occurrence-1", expectedNote, note: "New note" });

      expect(update).toHaveBeenCalledWith({ note: "New note" });
      expect(method).toHaveBeenCalledWith("note", value);
    });

    it("uses the atomic shortcut Note RPC when a shortcut filled the draft", async () => {
      maybeSingle.mockResolvedValue({ data: { id: "occurrence-1" }, error: null });

      await updateOccurrenceNoteIfExpected(supabase, {
        userId: "user-1",
        occurrenceId: "occurrence-1",
        expectedNote: null,
        note: "Wore aligners overnight",
        usedShortcut: true,
      });

      expect(from).not.toHaveBeenCalled();
      expect(rpc).toHaveBeenCalledWith("update_occurrence_note_with_shortcut", {
        target_occurrence_id: "occurrence-1",
        expected_note: null,
        next_note: "Wore aligners overnight",
        used_shortcut: true,
      });
    });
  });
});

const migrationSql = readFileSync(
  "supabase/migrations/20260825080815_add_occurrence_sync_batch_order_index.sql",
  "utf8",
).toLowerCase();
const repositorySource = readFileSync("lib/db/profiles.repo.ts", "utf8");

describe("occurrence sync batch index migration", () => {
  it("matches the repository's complete deterministic batch order", () => {
    expect(migrationSql).toMatch(
      /create index occurrence_sync_state_batch_order_idx\s+on public\.occurrence_sync_state\s*\(\s*stale desc,\s*synced_through_local_date asc nulls first,\s*updated_at asc,\s*user_id asc\s*\);/,
    );

    const orderedCalls = [
      '.order("stale", { ascending: false })',
      '.order("synced_through_local_date", {',
      "ascending: true,",
      "nullsFirst: true,",
      '.order("updated_at", { ascending: true })',
      '.order("user_id", { ascending: true })',
      ".limit(options.limit)",
    ];

    let cursor = -1;
    for (const call of orderedCalls) {
      const nextCursor = repositorySource.indexOf(call, cursor + 1);
      expect(nextCursor, `${call} must follow the previous batch-order clause`).toBeGreaterThan(
        cursor,
      );
      cursor = nextCursor;
    }
  });
});
