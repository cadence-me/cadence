import { describe, expect, test } from "vitest";
import { markShortfalls, newestOpen } from "./helpers/account-sync-delta-bench/marks";

const row = (id: string, behavior_id: string, local_date: string, time = "09:00") => ({ id, behavior_id, local_date, scheduled_for: `${local_date}T${time}:00Z` });

describe("delta benchmark: a simulated day's marks (Ticket 410, design §8.5)", () => {
  test("a side whose last week runs short takes the newest older open Occurrences of its own Behaviors", () => {
    const rows = [
      row("today-1", "mine", "2026-12-13", "08:00"), row("today-2", "mine", "2026-12-13", "20:00"),
      row("other", "theirs", "2026-12-13"),
      row("week", "mine", "2026-12-09"),
      ...Array.from({ length: 12 }, (_, index) => row(`old-${index}`, "mine", `2026-10-${String(10 + index).padStart(2, "0")}`)),
    ];
    const picked = newestOpen(rows, new Set(["mine"])).map((entry) => entry.id);
    expect(picked).toHaveLength(10);
    expect(picked.slice(0, 3)).toEqual(["today-2", "today-1", "week"]);
    expect(picked).not.toContain("other");
    expect(picked.slice(3)).toEqual(["old-11", "old-10", "old-9", "old-8", "old-7", "old-6", "old-5"]);
  });

  test("a day with fewer than ten marks on either side is reported", () => {
    expect(markShortfalls([
      { date: "2026-12-14", webMarks: 10, macMarks: 10 },
      { date: "2026-12-15", webMarks: 10, macMarks: 8 },
      { date: "2026-12-16", webMarks: 9, macMarks: 10 },
    ])).toEqual(["2026-12-15: web 10, Mac 8", "2026-12-16: web 9, Mac 10"]);
  });
});
