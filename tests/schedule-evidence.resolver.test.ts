import { describe, expect, it } from "vitest";
import { Temporal } from "@js-temporal/polyfill";
import { resolveScheduleEvidence, schedulePatterns } from "@cadence/core/resolvers/schedule-evidence.resolver";

const today = "2026-12-29";
const items = Array.from({ length: 28 }, (_, index) => {
  const date = Temporal.PlainDate.from(today).subtract({ days: index + 1 });
  return {
    id: String(index),
    behaviorId: "read",
    localDate: date.toString(),
    weekend: date.dayOfWeek >= 6,
    scheduleKind: "exact",
    startTime: "10:15",
    status: "completed",
    timezone: "UTC",
  };
});
type Item = (typeof items)[number];
const move = (item: Item, time = "11:15", source = "person") => ({
  occurrenceId: item.id,
  timezone: item.timezone,
  source,
  kind: "move" as const,
  toStartAt: item.localDate + "T" + time + ":00Z",
  chainPosition: 1,
  toPlanned: false,
});
const session = (item: Item, time: string) => ({
  occurrenceId: item.id,
  behaviorId: item.behaviorId,
  startedAt: item.localDate + "T" + time + ":00Z",
  stoppedAt: item.localDate + "T12:00:00Z",
});
const history = { today, items, moves: [] };
const mondays = items.filter((_, i) => i % 7 === 0);
const moved = (times: string[]) =>
  schedulePatterns({ ...history, moves: times.map((time, i) => move(mondays[i]!, time)) });

describe("D47 schedule recommendations", () => {
  it("withholds timer starts when the zone no longer matches the planned instant", () => {
    const input = {
      today, moves: [], sessions: items.map(item => session(item, "11:15")),
      items: items.map(item => ({ ...item, plannedStartAt: item.localDate + "T15:15:00Z" })),
    };
    expect(resolveScheduleEvidence(input)[0]).toMatchObject({ excluded: "invalid_time", source: "unknown" });
    expect(schedulePatterns(input)).toEqual([]);
  });

  it("counts unchanged dates and keeps three scattered exceptions quiet", () => {
    expect(
      schedulePatterns({ ...history, sessions: items.map((item, i) => session(item, i < 3 ? "11:15" : "10:15")) }),
    ).toEqual([]);
    expect(schedulePatterns({ ...history, moves: items.slice(0, 3).map((item) => move(item)) })).toEqual([]);
  });
  it("limits a consistent weekend pattern to Saturday and Sunday", () => {
    const result = schedulePatterns({
      ...history,
      sessions: items.map((item) => session(item, item.weekend ? "11:15" : "10:15")),
    });
    expect(result).toEqual([
      {
        behaviorId: "read",
        source: "timer",
        supporting: 8,
        scheduled: 8,
        change: { weekdays: ["saturday", "sunday"], fromTime: "10:15", toTime: "11:15" },
        reason: expect.stringContaining("started the timer around 11:15 AM on 8 of 8"),
      },
    ]);
  });
  it("never converts a finish, a resume or a tap to a start", () => {
    const logged = items.map((item, i) => ({
      ...item,
      completedAt: item.localDate + "T11:15:00Z",
      statusMarkedAt: item.localDate + (i < 4 ? "T08:00:00Z" : "T11:15:00Z"),
    }));
    expect(schedulePatterns({ ...history, items: logged })).toEqual([]);
    expect(
      schedulePatterns({
        ...history,
        items: logged,
        sessions: items.flatMap((item) => [
          session(item, "11:15"),
          { ...session(item, "10:15"), stoppedAt: item.localDate + "T11:15:00Z" },
        ]),
      }),
    ).toEqual([]);
  });
  it("treats three moves each way as inconclusive without weekday support", () => {
    expect(
      schedulePatterns({
        ...history,
        moves: items.slice(0, 6).map((item, i) => move(item, i < 3 ? "08:00" : "14:00")),
      }),
    ).toEqual([]);
    expect(moved(["08:00", "08:00", "14:00", "14:00"])).toEqual([]);
  });
  it("checks support, spread, minimum change and rounding per weekday", () => {
    expect(moved(["11:15", "11:15"])).toEqual([]);
    expect(moved(["11:07", "11:08", "11:09"])[0]).toMatchObject({
      supporting: 3,
      scheduled: 4,
      change: { weekdays: ["monday"], toTime: "11:15" },
    });
    expect(moved(["10:44", "10:44", "10:44"])).toEqual([]);
    expect(moved(["10:45", "10:45", "10:45"])).toHaveLength(1);
    expect(moved(["11:00", "11:00", "12:01"])).toEqual([]);
    expect(moved(["11:00", "11:00", "12:00"])).toHaveLength(1);
  });
  it("keeps opposite weekday patterns separate", () => {
    const moves = items.map((item) => move(item, item.weekend ? "08:00" : "14:00"));
    const result = schedulePatterns({ ...history, moves });
    expect(result.map((p) => [p.change.weekdays.length, p.change.toTime])).toEqual([
      [5, "14:00"],
      [2, "08:00"],
    ]);
  });
  it.each(["daily_brief", "chat", "coach", "mcp", "system", "unknown"])(
    "excludes %s and timers on moved items",
    (source) => {
      expect(
        schedulePatterns({
          ...history,
          moves: items.map((item) => move(item, "08:00", source)),
          sessions: items.map((item) => session(item, "08:00")),
        }),
      ).toEqual([]);
    },
  );
  it("restores the earlier placement on Undo and never counts duplicate rows", () => {
    const moves = mondays.flatMap((item) => [
      move(item),
      { ...move(item, "13:00", "daily_brief"), chainPosition: 2 },
      { ...move(item), kind: "revert" as const, chainPosition: 3 },
    ]);
    expect(schedulePatterns({ ...history, moves })[0]?.change.toTime).toBe("11:15");
    expect(schedulePatterns({ ...history, moves, items: [...items, ...items] })).toEqual([]);
    expect(schedulePatterns({ ...history, moves: moves.map((m) => ({ ...m, toPlanned: true })) })).toEqual([]);
    expect(schedulePatterns({ ...history, moves: moves.map((m) => ({ ...m, kind: "supersede" })) })).toEqual([]);
  });
  it("skips stale, future and cross-date data and handles local DST offsets", () => {
    const rows = ["2026-10-19", "2026-10-26", "2026-11-02", "2026-11-09", "2026-11-16"].map((localDate) => ({
      ...items[0]!,
      id: localDate,
      localDate,
      timezone: "America/New_York",
    }));
    const moves = rows.map((row) => move(row, row.localDate < "2026-11-01" ? "15:15" : "16:15"));
    const input = { today: "2026-11-16", items: rows, moves };
    expect(schedulePatterns(input)[0]).toMatchObject({ supporting: 4, change: { toTime: "11:15" } });
    expect(
      resolveScheduleEvidence({ ...input, moves: rows.map((r) => move(r, "00:05")) }).every((r) => r.minute === null),
    ).toBe(true);
  });
});
