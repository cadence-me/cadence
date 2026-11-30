import { expect, it, vi } from "vitest";
import { readGoogleCalendarEvents, type GoogleCalendarReadInput } from "@/lib/services/google-calendar-provider";

const options: GoogleCalendarReadInput = {
  accountId: "test-account",
  accessToken: "test-token",
  connectionGeneration: 1,
  fetchedAt: "2026-11-29T12:00:00Z",
  calendars: [{
    id: "work", name: "Work", timezone: "America/New_York", primary: true,
    selected: true, accessRole: "owner",
  }],
  range: {
    startLocalDate: "2026-11-29", endLocalDate: "2026-11-29",
    timezone: "America/New_York", selectedCalendarIds: ["work"],
  },
};

it("reads Google Calendar wall times with an explicit event timezone and no UTC offset", async () => {
  const result = await readGoogleCalendarEvents({
    ...options,
    fetch: async () => Response.json({ items: [{
      id: "event1",
      start: { dateTime: "2026-11-29T09:00:00", timeZone: "America/New_York" },
      end: { dateTime: "2026-11-29T09:30:00", timeZone: "America/New_York" },
    }] }),
  });
  expect(result).toMatchObject({
    ok: true,
    snapshot: { events: [{ startAt: "2026-11-29T14:00:00Z", endAt: "2026-11-29T14:30:00Z" }] },
  });
});

it("retries a Google Calendar page when the connection drops after the response headers", async () => {
  const interruptedBody = new ReadableStream<Uint8Array>({
    start(controller) { controller.error(new TypeError("connection reset while reading response")); },
  });
  const fetchPage = vi.fn()
    .mockResolvedValueOnce(new Response(interruptedBody, { status: 200 }))
    .mockResolvedValueOnce(Response.json({ items: [] }));
  const result = await readGoogleCalendarEvents({
    ...options,
    fetch: fetchPage,
    maxRetries: 1,
    sleep: async () => {},
  });
  expect(result).toMatchObject({ ok: true, snapshot: { completeness: "complete" } });
  expect(fetchPage).toHaveBeenCalledTimes(2);
});
