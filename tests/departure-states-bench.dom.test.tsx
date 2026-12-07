// @vitest-environment jsdom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { DEPARTURE_PHRASE_REVIEW } from "@cadence/core/services/departure-phrases";
import { DEPARTURE_BENCH_STATES } from "@/app/design-system/DepartureStatesBench";
import { DEPARTURE_WORDING_SAMPLES, departureWordingRows } from "@/app/design-system/DepartureWordingReview";
import { moveBenchClock, renderDepartureBench, setupDepartureBenchDom } from "./helpers/departure-bench-dom";

const dom = setupDepartureBenchDom();

const render = (stateId?: string) => renderDepartureBench(dom.root, stateId);

async function choose(stateId: string) {
  const select = [...dom.container.querySelectorAll("select")].find((element) => element.closest("label")?.textContent?.startsWith("State"))!;
  await act(async () => {
    select.value = stateId;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

async function moveClock(localTime: string) {
  const [hour, minute] = localTime.split(":").map(Number);
  await moveBenchClock(dom.container, hour! * 60 + minute!);
}

const surface = (label: string) => dom.container.querySelector(`section[aria-label="${label}"]`)!;
const text = (label: string) => surface(label).textContent ?? "";
// Ticket 269: the visible next-departure line and its note, not the screen-reader region.
const statusLine = () => [...surface("Timeline").querySelectorAll("[data-departure-line], [data-travel-note]")].map((line) => line.textContent).join(" ");
const gymRow = () => surface("Timeline").querySelector('[data-occurrence-id="bench-gym"]')?.textContent ?? "";

// Ticket 270 (D2, "Next trip only"; D13): the next trip's span, leader and label.
const timelineSurface = () => surface("Timeline");
const marks = () => ({
  spans: [...timelineSurface().querySelectorAll("[data-next-trip-span]")].map((line) => line.getAttribute("data-next-trip-span")),
  leaders: timelineSurface().querySelectorAll("[data-next-trip-leader]").length,
  labels: [...timelineSurface().querySelectorAll("[data-next-trip-label]")].map((label) => label.textContent),
  hoverSpans: timelineSurface().querySelectorAll("[data-travel-duration], [data-event-duration]").length,
});
const modelLine = () => dom.container.querySelector("[data-bench-model-line]")?.textContent;

/** Each preset's sentences in the shared surfaces, checked when the walk reaches it. */
const PRESET_SENTENCES: Readonly<Record<string, () => void>> = {
  fresh: () => {
    expect(gymRow()).toContain("Leave by 9:35 AM from Home · walking, arrive 9:55 AM.");
    // Ticket 267: the trip from Gym to Dentist falls due 3 hours before Gym ends.
    expect(text("Dentist drawer")).toContain("Leave time appears by 8:00 AM.");
    expect(statusLine()).toBe("Leave by 9:35 AM for Gym from Home · walking, arrive 9:55 AM.");
    // Ticket 272: the bubble uses the model's line form, which names the event.
    expect(text("Daily Brief")).toContain("Leave by 9:35 AM for Gym from Home · walking, arrive 9:55 AM.");
    // Fixture notes stay out of route warnings, and the bench shows production timing.
    expect(dom.container.querySelector("[data-frozen-time-note]")?.textContent).toContain("Estimates expire 5 minutes after they are checked");
    expect(dom.container.textContent).not.toContain("2999");
    // Ticket 270, D13: the next-departure line keeps the small status size and regular weight.
    const line = timelineSurface().querySelector<HTMLElement>("[data-departure-line]")!;
    expect(line.hasAttribute("data-line-size")).toBe(false);
    expect(line.className).not.toMatch(/font-(bold|semibold|medium)/);
    // Ticket 270, D13: one magenta span, for the trip to Gym; the other trips stay inspection-only.
    expect(marks().spans).toEqual(["outbound::bench-gym"]);
    expect(marks().hoverSpans).toBe(0);
    // The variants and their switch are gone; no marker row or axis tick remains.
    expect(dom.container.querySelector("select[data-bench-marker], select[data-bench-line-size]")).toBeNull();
    expect(timelineSurface().querySelector("[data-next-trip-row], [data-next-trip-tick]")).toBeNull();
    // The span starts at the leave time: the leader leaves from its top end.
    const span = timelineSurface().querySelector("[data-next-trip-span]")!;
    const leader = timelineSurface().querySelector("[data-next-trip-leader]")!;
    expect(leader.getAttribute("d")).toMatch(new RegExp(`^M \\S+ ${span.getAttribute("y1")} H \\S+$`));
    // Decorative, never a tab stop or a touch target: keyboard, focus and touch stay as they were.
    const label = timelineSurface().querySelector("[data-next-trip-label]")!;
    expect(label.getAttribute("aria-hidden")).toBe("true");
    expect(label.closest("button, a, [tabindex]")).toBeFalsy();
    expect(leader.closest("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(leader.closest("button, a, [tabindex]")).toBeFalsy();
  },
  soon: () => expect(gymRow()).toContain("Leave in 25 minutes, by 9:35 AM from Home · walking, arrive 9:55 AM."),
  "leave-now": () => expect(gymRow()).toContain("Leave now from Home · walking, arrive 9:56 AM."),
  "late-evidence": () => expect(gymRow()).toContain("You may arrive late: arrive 10:05 AM."),
  "late-clock": () => expect(gymRow()).toContain("Last estimate: if you haven't left yet, you'd arrive about 10:05 AM · checked 9:00 AM."),
  "head-home": () => {
    expect(text("Dentist drawer")).toContain("Head home 3:00 PM · walking, home by 3:30 PM.");
    // Ticket 272: during the event the trip home is the next trip, so the bubble says when to head home.
    expect(text("Daily Brief")).toContain("Head home 3:00 PM · walking, home by 3:30 PM.");
    expect(text("Daily Brief")).not.toContain("Back around");
    // A known time for the trip home.
    expect(gymRow()).not.toContain("Return time unknown");
  },
  "trip-changed": () => expect(text("Dentist drawer")).toContain("Trip changed."),
  "needs-place": () => {
    expect(modelLine()).toContain("Add a place for Dentist to get a leave time.");
    // No trip home and none coming: Dentist has no place, so the row says so.
    expect(gymRow()).toContain("Return time unknown.");
  },
  "needs-origin": () => {
    expect(dom.container.querySelector("[data-departure-model-state]")?.textContent).toBe("Needs a start");
    expect(modelLine()).toContain("Fix Gym's place to get a leave time for Dentist.");
  },
  paused: () => {
    // The trip to Dentist waits for an estimate, so the pause is the whole line, said once.
    expect(statusLine()).toBe("Travel estimates resume on December 1.");
    for (const label of ["Dentist drawer", "Dentist Calendar details"]) {
      expect(text(label).split("Travel estimates resume on December 1.").length - 1, label).toBe(1);
    }
  },
};

/** Ticket 270, D13: the leader label names leave now, late and passed leave times; states without a time drop the marks. */
const MARK_LABELS: Readonly<Record<string, string | null>> = {
  fresh: "Leave 9:35", expired: "Leave 9:35", soon: "Leave 9:35", "leave-now": "Leave now", "late-evidence": "May arrive late",
  "late-clock": "Arrive about 10:05", "head-home": "Home 3:00", "needs-place": null, "appears-later": null, "no-trips": null, paused: null,
};

/** Decision D14: the states whose leader runs its full 14px and ends the label at it, even beside the current-time dot. */
const LEADER_STATES = new Set(["fresh", "soon", "leave-now", "late-evidence", "late-clock", "head-home"]);

it("walks every state: the model, bench clock, bubble, next-trip marks and each preset's sentences", async () => {
  // The wide rail (D14) gives the leader real geometry; the other checks do not read it.
  stubRail("wide");
  await render();
  const starts: number[] = [];
  const briefLines = () => [...surface("Daily Brief").querySelectorAll("li")].map((line) => line.textContent ?? "");
  const TIMED = new Set(["upcoming", "soon", "leave_now", "late", "head_home"]);
  for (const state of DEPARTURE_BENCH_STATES) {
    await choose(state.id);
    expect(dom.container.querySelector("[data-departure-model-state]")?.getAttribute("data-departure-model-state"), state.id).toBe(state.expected);
    const [hour, minute] = state.clock.split(":").map(Number);
    const label = `${hour! % 12 || 12}:${String(minute).padStart(2, "0")} ${hour! < 12 ? "AM" : "PM"}`;
    expect(dom.container.querySelector("[data-bench-clock]")?.textContent).toBe(label);
    const travelLines = [...dom.container.querySelectorAll("[data-departure-state]")];
    const lines = briefLines();
    if (state.expected === "none") {
      expect(travelLines).toHaveLength(0);
      expect(statusLine()).toBe("");
      expect(gymRow()).not.toContain("Return time unknown");
      // Ticket 272: no trip, no travel block in the bubble.
      expect(lines, state.id).toEqual([]);
      expect(text("Daily Brief"), state.id).not.toContain("Travel");
    } else {
      expect(modelLine(), state.id).not.toContain("None");
      // Ticket 273 adds the place and start steps to the drawer and dialog.
      if (!state.expected.startsWith("needs_")) expect(travelLines.length, state.id).toBeGreaterThan(0);
      // Ticket 272: the next trip's line in the bubble is the Timeline's line, without its Refresh travel button.
      if (TIMED.has(state.expected)) expect(lines, state.id).toContain(statusLine().replace(/ Refresh travel$/, ""));
      for (const line of lines) expect(line, state.id).not.toMatch(/\((walking|cycling|transit|driving)\)/);
    }
    if (state.id in MARK_LABELS) {
      const expected = MARK_LABELS[state.id];
      const shown = marks();
      expect(shown.labels, state.id).toEqual(expected ? [expected] : []);
      expect(shown.spans.length, state.id).toBe(expected ? 1 : 0);
      expect(shown.leaders, state.id).toBe(expected ? 1 : 0);
    }
    if (LEADER_STATES.has(state.id)) {
      const { start, end } = leaderEnds();
      expect(start - end, state.id).toBe(14);
      expect(tripLabel().style.right, state.id).toBe(`calc(100% - ${end - 2}px)`);
      starts.push(start);
    }
    PRESET_SENTENCES[state.id]?.();
  }
  // The axis sits at 104px. The dot covers the leave point in at least one state, so the leader starts 8px out and still runs 14px.
  expect(starts).toContain(96);
  expect(starts).toContain(104);
  expect(Object.keys(MARK_LABELS).filter((id) => !DEPARTURE_BENCH_STATES.some((state) => state.id === id))).toEqual([]);
  expect(Object.keys(PRESET_SENTENCES).filter((id) => !DEPARTURE_BENCH_STATES.some((state) => state.id === id))).toEqual([]);
}, 20_000);

it("shows expiry in every surface, keeps Directions where a route reached the place, re-checks from Refresh travel and keeps development text to development", async () => {
  await render("head-home");
  expect(text("Dentist Calendar details")).toContain("Head home 3:00 PM · walking, home by 3:30 PM.");
  // The 5-minute expiry: the drawer, dialog, Behavior row and bubble.
  await moveClock("14:20");
  expect(statusLine()).toBe("Last estimate: head home 3:00 PM · checked 2:15 PM. Refresh travel");
  for (const label of ["Dentist drawer", "Dentist Calendar details"]) {
    expect(text(label), label).toContain("Last estimate: head home 3:00 PM · checked 2:15 PM.");
    expect(text(label), label).not.toContain("Head home 3:00 PM · walking");
  }
  // Ticket 272: the bubble keeps the trip home, marked, instead of losing the block.
  expect(text("Daily Brief")).toContain("Last estimate: head home 3:00 PM · checked 2:15 PM.");
  expect(dom.container.querySelector("[data-bench-brief-note]")).toBeNull();
  await choose("fresh");
  await moveClock("07:05");
  expect(gymRow()).toContain("Last estimate: leave by 9:35 AM · checked 7:00 AM.");
  expect(text("Daily Brief")).toContain("Last estimate: leave by 9:35 AM for Gym · checked 7:00 AM.");
  expect(text("Daily Brief")).toContain("Calculated by Cadence · Google Maps · 7:00 AM.");
  expect(dom.container.querySelector("[data-bench-checked]")?.textContent).toBe("7:00 AM, expired at 7:05 AM");

  // Ticket 271, C2: Directions after expiry where a route reached the place, Search where none has.
  await choose("expired");
  const kind = (scope: Element | null) => scope?.querySelector("[data-travel-navigation]")?.getAttribute("data-travel-navigation") ?? null;
  // Gym's route was checked at 7:00 and expired at 7:05. Its place is still resolved.
  expect(gymRow()).toContain("Last estimate: leave by 9:35 AM");
  expect(kind(surface("Timeline").querySelector('[data-occurrence-id="bench-gym"]'))).toBe("directions");
  // Dentist's trip waits outside the 3-hour window, so no route has reached it yet.
  expect(kind(surface("Dentist drawer"))).toBe("search");
  expect(kind(surface("Dentist Calendar details"))).toBe("search");
  // Route Dentist at noon, then let that estimate expire.
  await moveClock("12:00");
  await act(async () => refreshIn("Timeline")!.click());
  await moveClock("12:10");
  const drawer = surface("Dentist drawer");
  expect(drawer.querySelector("[data-departure-lead]")?.textContent).toMatch(/^Last estimate: leave by 1:20 PM · checked 12:00 PM\./);
  expect(kind(drawer)).toBe("directions");
  expect(kind(surface("Dentist Calendar details"))).toBe("directions");

  // Refresh travel re-checks routes at the bench clock.
  await choose("trip-changed");
  await act(async () => refreshIn("Dentist drawer")!.click());
  expect(dom.container.querySelector("[data-bench-checked]")?.textContent).toContain("10:58 AM");
  // Gym is Completed, so the new check routes Dentist from Home and the change is gone.
  expect(text("Dentist drawer")).not.toContain("Trip changed.");
  expect(text("Dentist drawer")).toContain("Leave by 1:20 PM from Home · walking, arrive 1:55 PM.");

  // Development-only text stays in the development build.
  await choose("late-evidence");
  expect(dom.container.querySelector("[data-travel-development-warnings]")).toBeNull();
  const build = [...dom.container.querySelectorAll("select")].find((element) => element.closest("label")?.textContent?.startsWith("Build"))!;
  await act(async () => {
    build.value = "development";
    build.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(dom.container.querySelector("[data-travel-development-warnings]")?.textContent).toContain("Estimated arrival is after the planned arrival time.");
});

const refreshIn = (label: string) => [...surface(label).querySelectorAll("button")].find((button) => button.textContent === "Refresh travel");

it("lists every reviewed phrase, rendered by the module to match its pattern, with the owner's approval", async () => {
  const rows = departureWordingRows();
  expect(rows).toHaveLength(DEPARTURE_PHRASE_REVIEW.length + 3);
  expect(Object.keys(DEPARTURE_WORDING_SAMPLES).sort()).toEqual(DEPARTURE_PHRASE_REVIEW.map((entry) => entry.id).sort());
  for (const row of rows) {
    const pattern = new RegExp(`^${row.template.split(/\{[^}]+\}/).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".+?")}$`);
    expect(row.sample, row.id).toMatch(pattern);
  }
  await render();
  const review = dom.container.querySelector("[data-departure-wording-review]")!;
  expect(review.querySelectorAll("[data-wording-id]")).toHaveLength(rows.length);
  expect(review.textContent).toContain("Applies to this event until you close the Timeline.");
  expect(review.textContent).toContain("Applies to every event, Behavior and Home with the same location. Turning off Travel estimates forgets it.");
  expect(review.textContent).toContain("Travel estimates are unavailable right now. Tracking and Calendar still work.");
  expect(review.textContent).toContain("Travel estimates await this deployment’s provider review.");
  await render();
  // Ticket 268 added one phrase; the owner approved it as written on November 5, 2026.
  // Ticket 271 adds the correction control's label, not yet approved (decision D7).
  // Ticket 272 lists the Daily Brief's overlap and return lines, not yet approved.
  // Ticket 273 adds the Travel estimates offer, its Not now and the setup row's Estimates off.
  // Decision D12 removes the attendance question, rewords the blocked-stop step and adds the no-Home return step.
  // Decision D13 approves the Ticket 271, 272 and 273 wording on November 6, 2026, drops the slim row's two forms and adds
  // the leader label's leave-now, late, passed and head-home forms. Decision D14 approves those forms and the two D12 steps on
  // the same day, adds "Home {time}", approved, and chooses the one-line "Leave 1:20", so "Leave {time}" is approved too.
  // Ticket 279 adds the leave reminder switch and its readiness list, Ticket 280 the Mac's three leave reminder phrases and
  // Ticket 278 the three web push leave reminder phrases. Decision D17 approves all 18 on November 6, 2026.
  // Ticket 281 adds the remembered-place correction note and Ticket 282 the line for tomorrow's first trip. Decision D20
  // approves both on November 6, 2026, and rewords the correction note.
  expect(dom.container.querySelector("[data-wording-approval]")?.textContent).toContain("All 96 phrases approved by the owner");
  expect(dom.container.querySelector("[data-wording-approval]")?.textContent).not.toContain("await the owner's approval");
  expect(dom.container.querySelector('[data-wording-id="line-tomorrow"] [data-wording-status]')?.textContent).toBe("Approved November 6, 2026");
  expect(dom.container.querySelector('[data-wording-id="correction-note-remembered"] [data-wording-status]')?.textContent)
    .toBe("Approved November 6, 2026 with owner change D20. Proposed: “Applies to this event and other events at the same location. Turning off Travel estimates forgets it.”");
  for (const id of ["line-tomorrow", "correction-toggle", "brief-overlap", "brief-overlap-trip-home", "brief-back", "travel-off-offer", "travel-off-dismiss", "setup-estimates-off",
    "needs-origin-blocked", "return-home-missing", "marker-rail-home", "marker-rail-leave-now", "marker-rail-late", "marker-rail-past-leave",
    "marker-rail-past-leave-home", "marker-rail-head-home-now", "marker-rail"]) {
    expect(dom.container.querySelector(`[data-wording-id="${id}"] [data-wording-status]`)?.textContent, id).toBe("Approved November 6, 2026");
  }
  for (const row of dom.container.querySelectorAll("[data-wording-id]")) {
    expect(row.querySelector("[data-wording-status]")?.textContent, row.getAttribute("data-wording-id")!).not.toBe("Not yet approved");
    if (/^((mac|web)-)?leave-reminder-/.test(row.getAttribute("data-wording-id")!)) {
      expect(row.querySelector("[data-wording-status]")?.textContent, row.getAttribute("data-wording-id")!).toBe("Approved November 6, 2026");
    }
  }
  expect(dom.container.querySelector('[data-wording-id="marker-row"]')).toBeNull();
  expect(dom.container.querySelector('[data-wording-id="marker-row-home"]')).toBeNull();
  expect(dom.container.querySelector('[data-wording-id="travel-off-offer"] [data-wording-sample]')?.textContent)
    .toBe("Turn on Travel estimates in Settings to get a leave time for Dentist.");
  const samples: ReadonlyArray<readonly [string, string]> = [["marker-rail", "Leave 1:20"], ["marker-rail-home", "Home 3:00"], ["marker-rail-leave-now", "Leave now"],
    ["marker-rail-late", "May arrive late"], ["marker-rail-past-leave", "Arrive about 2:05"], ["marker-rail-past-leave-home", "Home about 3:40"],
    ["marker-rail-head-home-now", "Head home now"]];
  for (const [id, sample] of samples) expect(dom.container.querySelector(`[data-wording-id="${id}"] [data-wording-sample]`)?.textContent, id).toBe(sample);
  expect(dom.container.querySelector('[data-wording-id="brief-back"] [data-wording-sample]')?.textContent).toBe("Back around 3:30 PM.");
  expect(dom.container.querySelector('[data-wording-id="correction-toggle"] [data-wording-sample]')?.textContent).toBe("Change for this trip");
  expect(dom.container.querySelector('[data-wording-id="line-changed-unnamed"] [data-wording-sample]')?.textContent).toBe("A planned trip changed.");
  expect(dom.container.querySelector('[data-wording-id="line-changed-unnamed"] [data-wording-status]')?.textContent).toBe("Approved November 5, 2026");
  expect(dom.container.querySelector('[data-wording-id="line-changed"] [data-wording-status]')?.textContent).toContain("Approved");
  expect(dom.container.querySelector('[data-wording-id="appears-overdue"] [data-wording-sample]')?.textContent).toBe("Refresh travel to get the leave time.");
  expect(dom.container.querySelector('[data-wording-id="appears-overdue"] [data-wording-status]')?.textContent).toContain("owner change R1");
});

const leading = (root: Element) => [...root.querySelectorAll("p")].filter((line) => line.textContent?.startsWith("Refresh travel "));

/** Owner change R1: Refresh travel opens the line that asks for it, with its own button, never repeated. */
async function expectRefreshLeads(time: string, expected: readonly string[]) {
  for (const label of ["Dentist drawer", "Dentist Calendar details"]) {
    const lines = leading(surface(label));
    expect(lines.map((line) => line.textContent), `${time} ${label}`).toEqual(expected);
    for (const line of lines) {
      const buttons = line.querySelectorAll("button");
      expect(buttons, `${time} ${label}`).toHaveLength(1);
      expect(buttons[0]!.textContent).toBe("Refresh travel");
    }
    expect([...surface(label).querySelectorAll("button")].filter((button) => button.textContent === "Refresh travel"), `${time} ${label}`).toHaveLength(expected.length);
    expect(text(label), `${time} ${label}`).not.toMatch(/Refresh travel\s*Refresh travel/);
  }
  for (const line of dom.container.querySelectorAll("p")) expect(line.textContent ?? "", time).not.toMatch(/Refresh travel\s*Refresh travel/);
  if (expected.length < 2) return;
  const summary = surface("Timeline").querySelector<HTMLElement>('[data-occurrence-id="bench-gym"] summary');
  if (summary && !summary.closest("details")?.open) await act(() => summary.click());
  const row = surface("Timeline").querySelector('[data-occurrence-id="bench-gym"]')!;
  for (const line of leading(row)) expect(line.querySelectorAll("button"), `${time} Gym row`).toHaveLength(1);
}

it("keeps the Gym row and the Dentist drawer in agreement about the trip home through the day, and leads with Refresh travel when trips are due (R1)", async () => {
  await render("fresh");
  // From the 7:00 AM check to the evening, each boundary: leave times (9:35 AM, 1:20 PM, 3:00 PM)
  // and 5 minutes after, event starts and ends, and 3 hours and 30 minutes before each leave time.
  // The checks hold at every minute and change only at a boundary, so the step at each boundary
  // covers the stretch after it. 6:35 AM comes before the check, so moving there would re-check
  // routes; it is left out. 11:30 AM and 1:30 PM are the owner change R1 checks.
  const boundaries = ["07:00", "09:05", "09:35", "09:40", "10:00", "10:20", "11:00", "11:30", "12:00", "12:50", "13:20", "13:25", "13:30", "14:00", "14:30", "15:00", "15:05", "18:00"];
  const r1: Readonly<Record<string, readonly string[]>> = {
    // At 11:30 AM the trip to Dentist was due at 8:00 AM, and nobody refreshed.
    "11:30": ["Refresh travel to get the leave time."],
    "12:00": ["Refresh travel to get the leave time.", "Refresh travel to get the leave time for the trip home."],
    "13:30": ["Refresh travel to get the leave time.", "Refresh travel to get the leave time for the trip home."],
  };
  for (const time of boundaries) {
    // The slider re-renders the mounted bench; nothing remounts between steps.
    await moveClock(time);
    const homeLine = /trip home|Head home|home by/.test(text("Dentist drawer"));
    // The trip home is waiting for its estimate, has a time or is over: never "unknown".
    expect(gymRow(), time).not.toContain("Return time unknown");
    if (time < "15:00") expect(homeLine, time).toBe(true);
    if (r1[time]) await expectRefreshLeads(time, r1[time]);
    if (time === "11:30") expect(refreshIn("Dentist drawer")!.closest("p")?.textContent).toBe("Refresh travel to get the leave time.");
  }
}, 20_000);

// Decision D14: the rail geometry the Timeline reads from its CSS, wide (1440) or phone (390).
function stubRail(layout: "wide" | "phone") {
  const values: Record<string, string> = layout === "wide"
    ? { "--timeline-axis-x": "104", "--calendar-node-x": "32", "--next-trip-label-stack": "0" }
    : { "--timeline-axis-x": "56", "--calendar-node-x": "22", "--next-trip-label-stack": "1" };
  const original = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element, pseudo) => {
    const style = original(element, pseudo);
    return new Proxy(style, { get: (target, key) => key === "getPropertyValue"
      ? (name: string) => values[name] ?? target.getPropertyValue(name)
      : Reflect.get(target, key, target) });
  });
}

const tripLabel = () => timelineSurface().querySelector<HTMLElement>("[data-next-trip-label]")!;
const leaderEnds = () => {
  const [, start, end] = timelineSurface().querySelector("[data-next-trip-leader]")!.getAttribute("d")!.match(/^M (\S+) \S+ H (\S+)/)!;
  return { start: Number(start), end: Number(end) };
};


it("puts the label on one line on wide layouts and stacks it on phones (D14)", async () => {
  stubRail("wide");
  await render("fresh");
  expect(tripLabel().getAttribute("data-label-lines")).toBe("1");
  expect([...tripLabel().children].map((line) => line.textContent)).toEqual(["Leave 9:35"]);
  expect(tripLabel().style.width).toBe("");
  await dom.remount();
  vi.mocked(window.getComputedStyle).mockRestore();
  stubRail("phone");
  await render("fresh");
  expect(tripLabel().getAttribute("data-label-lines")).toBe("2");
  expect([...tripLabel().children].map((line) => line.textContent?.trim())).toEqual(["Leave", "9:35"]);
  expect(tripLabel().style.width).toBe("32px");
});
it("stacks a one-line label that would cross the Timeline's left edge (D14)", async () => {
  stubRail("wide");
  const rect = vi.mocked(HTMLElement.prototype.getBoundingClientRect);
  const base = rect.getMockImplementation()!;
  rect.mockImplementation(function (this: HTMLElement) {
    const box = base.call(this);
    return this.matches("[data-next-trip-label][data-label-lines='1']") ? { ...box, left: 100, x: 100 } : box;
  });
  await render("late-clock");
  expect(tripLabel().getAttribute("data-label-lines")).toBe("3");
  expect(tripLabel().textContent).toBe("Arrive about 10:05");
});

it("shows one muted line on a Behavior the next trip crowds, only while collapsed, and moves only the marks on a moving clock (Ticket 270)", async () => {
  await render("upcoming-dentist");
  const call = () => timelineSurface().querySelector('[data-occurrence-id="bench-call"]')!;
  const line = call().querySelector("summary [data-next-trip-crowded]");
  expect(line?.textContent?.trim()).toMatch(/^Overlaps your trip to Dentist \(\d{1,2}:\d{2} PM–\d{1,2}:\d{2} PM\)$/);
  expect(line?.className).toContain("group-open:hidden");
  expect(call().querySelectorAll("[data-next-trip-crowded]")).toHaveLength(1);
  // Gym is not crowded: it is a stop, not a Behavior the trip passes over.
  expect(timelineSurface().querySelector('[data-occurrence-id="bench-gym"] [data-next-trip-crowded]')).toBeNull();
  // Before Gym ends, the next trip is the trip to Gym, so Call Mom carries no line.
  await moveClock("08:00");
  expect(call().querySelector("[data-next-trip-crowded]")).toBeNull();

  await choose("soon");
  const order = () => [...timelineSurface().querySelectorAll("[data-occurrence-id]")].map((node) => node.getAttribute("data-occurrence-id"));
  const before = order();
  for (const time of ["09:11", "09:20", "09:34"]) {
    await moveClock(time);
    expect(order(), time).toEqual(before);
  }
});
