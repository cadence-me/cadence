import { describe, expect, it } from "vitest";

import { formatCompactOccurrenceScheduleLabel, formatOccurrenceScheduleLabel } from "../lib/services/schedule";
import { formatClockTimeLabel, formatEffectiveOccurrenceScheduleLabel, formatScheduleSlotLabel } from "@cadence/core/services/schedule";

/** formatClockTimeLabel before Ticket 401, kept to prove the default output did not change. */
function legacyClockTimeLabel(value: string): string {
  const [hourValue, minuteValue] = value.slice(0, 5).split(":");
  const hour = Number(hourValue);
  return `${hour % 12 || 12}:${minuteValue} ${hour >= 12 ? "PM" : "AM"}`;
}

describe("schedule formatting", () => {
  it("keeps full range labels available for exports and reminders", () => {
    expect(
      formatOccurrenceScheduleLabel({ scheduleKind: "range", schedulePreset: "evening", scheduleStartTime: "18:00", scheduleEndTime: "00:00" }),
    ).toBe("Evening (6:00 PM-Midnight)");
  });

  it("uses compact range labels for Timeline rows", () => {
    expect(
      formatCompactOccurrenceScheduleLabel({
        scheduleKind: "range",
        schedulePreset: "evening",
        scheduleStartTime: "18:00",
        scheduleEndTime: "00:00",
      }),
    ).toBe("Evening");
  });

  it("keeps exact times unchanged in compact Timeline labels", () => {
    expect(
      formatCompactOccurrenceScheduleLabel({ scheduleKind: "exact", schedulePreset: null, scheduleStartTime: "09:00", scheduleEndTime: null }),
    ).toBe("9:00 AM");
  });

  it("keeps the default clock-time label byte-identical for every minute of the day (Ticket 401)", () => {
    for (let minuteOfDay = 0; minuteOfDay < 1440; minuteOfDay += 1) {
      const time = `${String(Math.floor(minuteOfDay / 60)).padStart(2, "0")}:${String(minuteOfDay % 60).padStart(2, "0")}`;
      expect(formatClockTimeLabel(time)).toBe(legacyClockTimeLabel(time));
      expect(formatClockTimeLabel(`${time}:59`)).toBe(legacyClockTimeLabel(`${time}:59`));
    }
  });

  it("threads an injected clock-time formatter through slot, occurrence and moved labels (Ticket 401)", () => {
    const hostFormat = ({ hour, minute }: { hour: number; minute: number }) => `${hour}h${String(minute).padStart(2, "0")}`;
    expect(formatScheduleSlotLabel({ kind: "range", preset: null, startTime: "07:05", endTime: "19:30" }, hostFormat)).toBe("7h05 - 19h30");
    expect(formatOccurrenceScheduleLabel({ scheduleKind: "exact", schedulePreset: null, scheduleStartTime: "13:00:00", scheduleEndTime: null }, hostFormat)).toBe("13h00");
    expect(formatCompactOccurrenceScheduleLabel({ scheduleKind: "range", schedulePreset: null, scheduleStartTime: "00:00", scheduleEndTime: "01:15" }, hostFormat)).toBe("0h00 - 1h15");
    const moved = {
      schedule_kind: "exact", schedule_preset: null, schedule_start_time: "09:00", schedule_end_time: null,
      scheduled_for: "2026-05-01T16:00:00Z", effective_start_at: "2026-05-01T21:45:00Z", effective_end_at: null,
    };
    expect(formatEffectiveOccurrenceScheduleLabel(moved, "America/Los_Angeles", hostFormat)).toBe("14h45");
    expect(formatEffectiveOccurrenceScheduleLabel(moved, "America/Los_Angeles")).toBe("2:45 PM");
  });
});
