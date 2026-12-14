// @vitest-environment jsdom
import { act } from "react";
import { describe, expect, it } from "vitest";
import type { DepartureModel, DepartureTrip } from "@cadence/core/types/departure";
import { TravelStatusLine } from "@/components/timeline/DayProgressTimeline";
import type { TravelState } from "@/lib/ui/travel";
import { boundaryMinutes, moveBenchClock, renderDepartureBench, setupDepartureBenchDom } from "./helpers/departure-bench-dom";


const dom = setupDepartureBenchDom();

/**
 * Ticket 269: the next-departure line through one whole day on the bench (Home, Gym 10–11 AM,
 * Dentist 2–3 PM), on a moving clock. The bench routes with the real plan, window and 5-minute
 * expiry; its Refresh travel re-checks routes at the bench clock. No provider call runs.
 */

const render = (stateId: string) => renderDepartureBench(dom.root, stateId);
const moveClock = (minutes: number) => moveBenchClock(dom.container, minutes);
const timeline = () => dom.container.querySelector('section[aria-label="Timeline"]')!;
const line = () => timeline().querySelector<HTMLElement>("[data-departure-line]");
const note = () => timeline().querySelector("[data-travel-note]");
const announced = () => dom.container.querySelector('[data-departure-announcement][role="status"][aria-live="polite"]')?.textContent ?? null;
const refreshButtons = () => [...timeline().querySelectorAll<HTMLButtonElement>("[data-travel-status] button")].filter((button) => button.textContent === "Refresh travel");
const clock = (minutes: number) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, "0")} ${minutes < 720 ? "AM" : "PM"}`;

type Button = "none" | "lead" | "end";
type Expected = Readonly<{ text: string | null; button: Button }>;

/** Asserts the whole visible travel text: one line, the button where R1 puts it, and no note. */
function expectLine(expected: Expected, at: string) {
  if (expected.text === null) {
    expect(line(), at).toBeNull();
    expect(note(), at).toBeNull();
    expect(refreshButtons(), at).toHaveLength(0);
    return;
  }
  const shown = line();
  expect(shown, at).not.toBeNull();
  const words = expected.button === "end" ? `${expected.text} Refresh travel` : expected.text;
  expect(shown!.textContent, at).toBe(words);
  expect(shown!.textContent, at).not.toContain("Travel as of");
  expect(note(), at).toBeNull();
  const buttons = refreshButtons();
  expect(buttons, at).toHaveLength(expected.button === "none" ? 0 : 1);
  if (expected.button === "lead") expect(shown!.firstChild, at).toBe(buttons[0]);
  if (expected.button === "end") expect(shown!.lastChild, at).toBe(buttons[0]);
}

const lastEstimate = (text: string, checked: string): Expected => ({ text: `Last estimate: ${text} · checked ${checked}.`, button: "end" });

/** What the line says at a bench minute, before any refresh at that minute. */
function mainWalk(m: number): Expected {
  if (m < 415) return { text: "The leave time for Gym appears by 6:55 AM.", button: "none" };
  if (m === 415) return { text: "Refresh travel to get the leave time for Gym.", button: "lead" };
  if (m <= 550) return lastEstimate("leave by 9:35 AM for Gym", "6:55 AM");
  if (m < 555) return { text: `Leave in ${575 - m} minutes, by 9:35 AM for Gym from Home · walking, arrive 9:55 AM.`, button: "none" };
  if (m < 575) return lastEstimate("leave by 9:35 AM for Gym", "9:10 AM");
  if (m === 575) return lastEstimate("leave now for Gym", "9:10 AM");
  // Late from the clock: the route was on time, but 5 minutes have passed since the leave time.
  if (m <= 585) return lastEstimate(`if you haven't left for Gym yet, you'd arrive about ${clock(m + 20)}`, "9:35 AM");
  if (m <= 600) return lastEstimate(`if you haven't left for Gym yet, you'd arrive about ${clock(m + 20)}`, "9:45 AM");
  if (m < 660) return lastEstimate("leave by 1:20 PM for Dentist", "9:45 AM");
  // Gym was marked Completed at 10:57, after the check, so the trip from Gym no longer holds.
  if (m === 660) return { text: "The trip to Dentist changed.", button: "end" };
  if (m < 800) return lastEstimate("leave by 1:20 PM for Dentist", "11:00 AM");
  if (m === 800) return lastEstimate("leave now for Dentist", "11:00 AM");
  if (m < 840) return lastEstimate(`if you haven't left for Dentist yet, you'd arrive about ${clock(m + 35)}`, "11:00 AM");
  if (m <= 855) return { text: "Refresh travel to get the leave time for the trip home.", button: "lead" };
  if (m < 900) return lastEstimate("head home 3:00 PM", "2:15 PM");
  if (m === 900) return lastEstimate("head home now", "2:15 PM");
  if (m < 930) return lastEstimate(`if you haven't left yet, you'd be home about ${clock(m + 30)}`, "2:15 PM");
  // Home by 3:30 PM: no trips are left, so no travel text.
  return { text: null, button: "none" };
}

/** The user presses Refresh travel at these minutes; the line then shows a current estimate. */
const REFRESHES: ReadonlyMap<number, Expected> = new Map([
  [415, { text: "Leave by 9:35 AM for Gym from Home · walking, arrive 9:55 AM.", button: "none" }],
  [550, { text: "Leave in 25 minutes, by 9:35 AM for Gym from Home · walking, arrive 9:55 AM.", button: "none" }],
  [575, { text: "Leave now for Gym from Home · walking, arrive 9:55 AM.", button: "none" }],
  // Late from the route itself, checked after the leave time.
  [585, { text: "You may arrive late at Gym: arrive 10:05 AM.", button: "none" }],
  [660, { text: "Leave by 1:20 PM for Dentist from Home · walking, arrive 1:55 PM.", button: "none" }],
  // Dentist is under way: the next trip is the trip home.
  [855, { text: "Head home 3:00 PM · walking, home by 3:30 PM.", button: "none" }],
]);

/**
 * The line is a pure function of the bench clock and the last check. The expectations are written
 * for the 5-minute grid (an estimate stays current for 5 minutes after a refresh), so the walks
 * visit the grid step before, at and after every boundary where an expectation changes and every
 * refresh minute, instead of all 145 grid steps.
 */
const MAIN_BOUNDARIES = [415, 545, 550, 555, 575, 585, 600, 660, 800, 840, 855, 900, 930];
function walkMinutes(from: number, boundaries: readonly number[] = MAIN_BOUNDARIES, extra: readonly number[] = []): number[] {
  return boundaryMinutes(from, 18 * 60, boundaries, [...REFRESHES.keys(), ...extra].filter((m) => m >= from), 5);
}

/** What the screen-reader region has said by these minutes, before any refresh at that minute. */
const ANNOUNCED: ReadonlyMap<number, string> = new Map([
  // 9:05 AM: the trip to Gym became soon, so the region spoke once.
  [545, "Last estimate: leave by 9:35 AM for Gym · checked 6:55 AM."],
  // A countdown minute stays silent: the region still holds the 9:10 AM refresh.
  ...[551, 552, 553, 554].map((m) => [m, REFRESHES.get(550)!.text!] as const),
  [575, "Last estimate: leave now for Gym · checked 9:10 AM."],
  [18 * 60, ""],
]);

it("walks one day from first open to after the last event with a correct line and screen-reader region at every step", async () => {
  // Gym is marked Completed at 10:57 in this preset. Moving the clock back re-checks routes at first open.
  await render("trip-changed");
  await moveClock(6 * 60);
  const seen = new Set<string>();
  for (const m of walkMinutes(6 * 60, MAIN_BOUNDARIES, [551, 552, 553, 554])) {
    await moveClock(m);
    const at = clock(m);
    expectLine(mainWalk(m), at);
    if (ANNOUNCED.has(m)) expect(announced(), at).toBe(ANNOUNCED.get(m));
    seen.add(line()?.getAttribute("data-departure-line") ?? "none");
    const after = REFRESHES.get(m);
    if (after) {
      const button = refreshButtons()[0]!;
      button.focus();
      await act(async () => button.click());
      expectLine(after, `${at}, after Refresh travel`);
      seen.add(line()!.getAttribute("data-departure-line")!);
      // The refresh replaced the last estimate, so the region speaks the fresh line (verifier R1).
      expect(announced(), at).toBe(after.text);
      // The button is gone; focus moves to the line instead of the page.
      expect(document.activeElement, at).toBe(line());
    }
    // A trip with a time carries the magenta rule; a step without a time does not.
    const state = line()?.getAttribute("data-departure-line");
    if (state) expect(line()!.hasAttribute("data-departure-timed"), at).toBe(["upcoming", "soon", "leave_now", "late", "head_home"].includes(state));
  }
  expect([...seen].sort()).toEqual(["appears_later", "head_home", "late", "leave_now", "none", "soon", "trip_changed", "upcoming"]);
}, 15_000);

it("puts the paused phrase beside every known time, and alone once only waiting trips remain (D11)", async () => {
  await render("paused");
  // Routes were checked at 7:00 AM, before the budget ran out.
  await moveClock(7 * 60);
  const paused = "Travel estimates resume on December 1.";
  for (const m of walkMinutes(7 * 60, [420, 575, 580, 600, 900])) {
    await moveClock(m);
    const at = clock(m);
    const expected: Expected = m === 420 ? { text: `Leave by 9:35 AM for Gym from Home · walking, arrive 9:55 AM. ${paused}`, button: "none" }
      : m < 575 ? { text: `Last estimate: leave by 9:35 AM for Gym · checked 7:00 AM. ${paused}`, button: "none" }
        : m < 580 ? { text: `Last estimate: leave now for Gym · checked 7:00 AM. ${paused}`, button: "none" }
          : m < 600 ? { text: `Last estimate: if you haven't left for Gym yet, you'd arrive about ${clock(m + 20)} · checked 7:00 AM. ${paused}`, button: "none" }
            : m < 900 ? { text: paused, button: "none" }
              : { text: null, button: "none" };
    expectLine(expected, at);
  }
});

it("shows no travel text at any step of a day with no trips", async () => {
  await render("no-trips");
  await moveClock(6 * 60);
  for (let m = 6 * 60; m <= 18 * 60; m += 60) {
    await moveClock(m);
    expectLine({ text: null, button: "none" }, clock(m));
    expect(announced(), clock(m)).toBe("");
  }
});

describe("live region", () => {
  const trip = (state: DepartureTrip["state"], linePhrase: string, key = "outbound:base:gym") => ({ key, state, action: null, linePhrase, phrase: linePhrase }) as unknown as DepartureTrip;
  const model = (next: DepartureTrip): DepartureModel => ({ state: next.state, next, phrase: next.linePhrase, trips: [next], resumesAt: null, pausedPhrase: null });
  const status: TravelState = { view: null, message: null, stale: false, pending: false, observedAt: null, resumesAt: null, refresh: () => undefined };
  const show = (departure: DepartureModel) => act(() => dom.root.render(<TravelStatusLine departure={departure} status={status} hasEvidence />));
  it("announces a new trip or state, never a countdown minute", async () => {
    await show(model(trip("upcoming", "Leave by 9:35 AM for Gym.")));
    expect(announced()).toBe("");
    await show(model(trip("soon", "Leave in 25 minutes, by 9:35 AM for Gym.")));
    expect(announced()).toBe("Leave in 25 minutes, by 9:35 AM for Gym.");
    await show(model(trip("soon", "Leave in 24 minutes, by 9:35 AM for Gym.")));
    expect(dom.container.querySelector("[data-departure-line]")!.textContent).toBe("Leave in 24 minutes, by 9:35 AM for Gym.");
    expect(announced()).toBe("Leave in 25 minutes, by 9:35 AM for Gym.");
    await show(model(trip("soon", "Leave in 20 minutes, by 1:20 PM for Dentist.", "onward:gym:dentist")));
    expect(announced()).toBe("Leave in 20 minutes, by 1:20 PM for Dentist.");
  });
  it("announces late before leaving becoming late after leaving, and a new leave time (Ticket 284 finding)", async () => {
    const late = (linePhrase: string, leaveAt: string, minutesUntilLeave: number | null) =>
      ({ ...trip("late", linePhrase), lateBasis: "evidence", freshness: "current", leaveAt, minutesUntilLeave }) as DepartureTrip;
    await show(model(late("You may arrive late at Gym: leave by 4:36 PM, arrive 5:21 PM.", "2026-11-06T21:36:00Z", 2)));
    await show(model(late("You may arrive late at Gym: arrive 5:21 PM.", "2026-11-06T21:36:00Z", null)));
    expect(announced()).toBe("You may arrive late at Gym: arrive 5:21 PM.");
    await show(model(late("You may arrive late at Gym: leave by 4:40 PM, arrive 5:25 PM.", "2026-11-06T21:40:00Z", 3)));
    expect(announced()).toBe("You may arrive late at Gym: leave by 4:40 PM, arrive 5:25 PM.");
    await show(model(late("You may arrive late at Gym: leave by 4:40 PM, arrive 5:25 PM.", "2026-11-06T21:40:00Z", 2)));
    expect(announced()).toBe("You may arrive late at Gym: leave by 4:40 PM, arrive 5:25 PM.");
  });
  it("announces when the next trip's action changes within one state (Ticket 270)", async () => {
    const appears = (linePhrase: string, action: DepartureTrip["action"]) => ({ ...trip("appears_later", linePhrase), action }) as DepartureTrip;
    await show(model(appears("Leave time for Dentist appears by 10:55 AM.", null)));
    expect(announced()).toBe("");
    await show(model(appears("Refresh travel to get a leave time for Dentist.", "refresh")));
    expect(announced()).toBe("Refresh travel to get a leave time for Dentist.");
  });
  it("shows tomorrow's first trip only once today has no trip left (Ticket 282)", async () => {
    const tomorrow = "Tomorrow: leave by 8:10 AM for Dentist.";
    const none: DepartureModel = { state: "none", next: null, phrase: null, trips: [], resumesAt: null, pausedPhrase: null };
    await act(() => dom.root.render(<TravelStatusLine departure={model(trip("head_home", "Head home now, home by 6:30 PM."))} status={status} hasEvidence tomorrow={tomorrow} />));
    expect(dom.container.querySelector("[data-departure-line]")!.textContent).toBe("Head home now, home by 6:30 PM.");
    await act(() => dom.root.render(<TravelStatusLine departure={none} status={status} hasEvidence tomorrow={tomorrow} />));
    const line = dom.container.querySelector("[data-departure-line]")!;
    expect(line.textContent).toBe(tomorrow);
    expect(line.getAttribute("data-departure-line")).toBe("tomorrow");
    expect(line.querySelector("button")).toBeNull();
    expect(announced()).toBe(tomorrow);
    await act(() => dom.root.render(<TravelStatusLine departure={none} status={status} hasEvidence tomorrow={null} />));
    expect(dom.container.querySelector("[data-departure-line]")).toBeNull();
  });
});
