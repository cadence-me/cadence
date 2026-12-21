import { describe, expect, it, vi } from "vitest";
import { createEphemeralCalendarSessionCache } from "@/lib/services/chat/chat-calendar-cache";
import type { ChatCalendarEvent } from "@/lib/services/chat/chat-executor";

describe("chat calendar cache exclusive all-day end date", () => {
  it("drops an all-day event from a cached read on its exclusive end date", async () => {
    const offsite: ChatCalendarEvent = {
      source: "outlookCalendar",
      calendar: "Primary",
      title: "Team offsite",
      start: "2026-11-02",
      end: "2026-11-04",
      all_day: true,
      location: null,
      busy: true,
    };
    const fetchSpan = vi.fn(async () => ({
      events: [offsite],
      sources: [{ source: "outlookCalendar" as const, state: "read" as const }],
    }));
    const cache = createEphemeralCalendarSessionCache(fetchSpan, "America/New_York");
    await cache.readSpan("2026-11-02", "2026-11-05");

    expect((await cache.readDates(["2026-11-03"])).events).toEqual([offsite]);
    expect((await cache.readDates(["2026-11-04"])).events).toEqual([]);
    expect(fetchSpan).toHaveBeenCalledOnce();
  });
});
