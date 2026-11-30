// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";

import { GoogleCalendarPanel } from "@/components/settings/GoogleCalendarPanel";
import { DEFAULT_CALENDAR_PREFERENCES, type CalendarConnectionView, type CalendarPreferences } from "@/lib/types/google-calendar";
import type { GoogleCalendarCoordinator } from "@/lib/ui/google-calendar";

it("persists a calendar setting changed during the previous save's calendar reload", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  let stored = DEFAULT_CALENDAR_PREFERENCES;
  const connection = (): CalendarConnectionView => ({
    accountId: "account", status: "connected", generation: 1, selectionRevision: 1, preferences: stored,
  });
  const listCalendars = vi.fn<GoogleCalendarCoordinator["listCalendars"]>().mockResolvedValue([]);
  const coordinator: GoogleCalendarCoordinator = {
    getConnection: async () => connection(), listCalendars,
    savePreferences: async (preferences: CalendarPreferences) => { stored = preferences; return connection(); },
    beginConnect: vi.fn(), refreshEvents: vi.fn(), disconnect: vi.fn(),
  };
  function toggle(label: string) {
    const input = Array.from(container.querySelectorAll("label"))
      .find((element) => element.textContent?.includes(label))?.querySelector("input");
    if (!input) throw new Error(`Missing checkbox: ${label}`);
    input.click();
  }

  try {
    await act(async () => root.render(createElement(GoogleCalendarPanel, {
      coordinator, refreshRange: { startLocalDate: "2026-05-01", endLocalDate: "2026-05-08" },
    })));
    const reload = Promise.withResolvers<readonly []>();
    listCalendars.mockImplementationOnce(() => reload.promise);

    await act(async () => toggle("Show Google Calendar events"));
    expect(stored.visible).toBe(false);
    expect(listCalendars).toHaveBeenCalledTimes(2);
    await act(async () => toggle("Show all-day Google Calendar events"));
    await act(async () => reload.resolve([]));

    expect(stored).toMatchObject({ visible: false, showAllDay: false });
  } finally {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
});
