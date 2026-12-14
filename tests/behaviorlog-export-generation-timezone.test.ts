import { Temporal } from "@js-temporal/polyfill";
import { describe, expect, it } from "vitest";
import { resolveBehaviorLogImportPreview } from "@cadence/core/resolvers/behaviorlog-import.resolver";
import { assembleExportBundle, type ExportAssemblyInput } from "@cadence/core/services/export-assembly";
import { BEHAVIOR_ID, storedBehavior, storedConfigurationEvent, storedExportOccurrence, USER_ID } from "./helpers/export-row-fixture";

/*
 * Ticket 399 (B34): an Occurrence with no configuration event keeps the local date of the zone
 * in force when it was generated. After a timezone change the export must not stamp it with the
 * Behavior's current zone, or the bundle contradicts itself and fails its own restore preview.
 */
const NOW = "2026-12-02T00:00:00Z";

type StoredOccurrence = Record<string, unknown>;

function bundle(occurrence: StoredOccurrence) {
  const baseline = storedConfigurationEvent();
  // The person moved to Auckland at 20:00Z on 1 December (already 2 December there).
  const moved = { ...baseline, id: "configuration-2", event_kind: "revision", previous_configuration: baseline.next_configuration,
    next_configuration: { ...baseline.next_configuration, timezone: "Pacific/Auckland" }, changed_fields: ["timezone"],
    recorded_at: "2026-12-01T20:00:00Z", effective_at: "2026-12-01T20:00:00Z", effective_local_date: "2026-12-02",
    timezone: "Pacific/Auckland", source: "manual", reason_code: "profile_timezone_change", created_at: "2026-12-01T20:00:00Z" };
  return assembleExportBundle({ userId: USER_ID, timezone: "Pacific/Auckland", now: Temporal.Instant.from(NOW), range: "all", categories: [],
    behaviors: [{ ...storedBehavior(), timezone: "Pacific/Auckland", current_configuration_event_id: "configuration-2" }],
    behaviorDefinitionEvents: [], behaviorConfigurationEvents: [baseline, moved], occurrences: [occurrence], statusEvents: [],
    reminderDeliveries: [], timeSessions: [] } as unknown as ExportAssemblyInput).behaviorLog.files;
}

function exportedOccurrence(files: ReturnType<typeof bundle>) {
  const file = files.find(({ path }) => path.endsWith("occurrences.jsonl"))!;
  return JSON.parse(file.content.trim().split("\n")[0]!) as Record<string, unknown>;
}

describe("BehaviorLog export: the zone of an Occurrence with no configuration event", () => {
  // Generated at noon New York on 1 December, detached from its removed time entry.
  const detached = { ...storedExportOccurrence(), behavior_id: BEHAVIOR_ID, behavior_configuration_event_id: null, scheduled_for: "2026-12-01T17:00:00Z",
    local_date: "2026-12-01", schedule_start_time: "12:00:00", status: "completed", completed_at: "2026-12-01T17:05:00Z",
    status_marked_at: "2026-12-01T17:05:00Z", created_at: "2026-12-01T05:00:00Z", updated_at: "2026-12-01T17:05:00Z" };

  it("uses the zone in force when the Occurrence was generated, not the current one", () => {
    const files = bundle(detached);
    expect(exportedOccurrence(files).timezone).toBe("America/New_York");
    const preview = resolveBehaviorLogImportPreview({ files });
    expect(preview.errors.filter(({ code }) => code === "occurrence_local_date_mismatch")).toEqual([]);
  });

  it("keeps the current zone when the Occurrence was generated after the change", () => {
    // 2 December 12:00 in Auckland, generated after the move.
    const later = { ...detached, id: "44444444-4444-4444-8444-444444444445", scheduled_for: "2026-12-01T23:00:00Z", local_date: "2026-12-02",
      completed_at: null, status_marked_at: null, status: "unresolved", created_at: "2026-12-01T21:00:00Z" };
    expect(exportedOccurrence(bundle(later)).timezone).toBe("Pacific/Auckland");
  });

  it("finds the zone whose day matches when the creation time is unknown", () => {
    expect(exportedOccurrence(bundle({ ...detached, created_at: null })).timezone).toBe("America/New_York");
  });
});
