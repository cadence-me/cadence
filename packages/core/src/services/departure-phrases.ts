import { Temporal } from "@js-temporal/polyfill";

import type { ExternalEventState } from "../types/day-progress";
import type { DepartureTrip } from "../types/departure";
import type { TravelMode } from "../types/travel";
import type { WeatherConditionId } from "../types/weather";

/**
 * Every departure phrase, so wording changes in one place (Ticket 265).
 *
 * `DEPARTURE_PHRASE_REVIEW` below lists every reviewed phrase. The owner approved them on
 * November 5, 2026. The design-system bench renders each one with sample values (Ticket 266), and
 * a test fails when a builder produces a sentence missing from the list. New wording is added
 * with `approvedOn: null` until the owner approves it. Three phrases live outside this module:
 * the two correction notes in `ExternalEventDetails` (Tickets 261 and 281) and the production
 * unavailable message in `lib/ui/travel.ts`. The bench lists them too.
 *
 * Weather advice is not here. Development builds add it on their own path (Ticket 260).
 */

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const MONTHS_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"] as const;
const NEXT_STOP_FALLBACK = "your next stop";
const PRIOR_STOP_FALLBACK = "your last stop";
const TRIP_HOME = "the trip home";

export const DEPARTURE_REFRESH_LABEL = "Refresh travel";
/** Ticket 271: the one short control that opens the destination correction. Approved under D13. */
export const TRAVEL_CORRECTION_TOGGLE = "Change for this trip";
/** The overlap label when the trip home has no known time. */
export const RETURN_TIME_UNKNOWN = "Return time unknown.";
/** Ticket 273: dismisses the line offering Travel estimates. The leave-time question uses the same words. Approved under D13. */
export const TRAVEL_OFF_DISMISS = "Not now";
/** Ticket 273: the first-run Home and travel row once both are saved but Travel estimates is off. Approved under D13. */
export const SETUP_TRAVEL_ESTIMATES_OFF = "Estimates off";
/** Ticket 273: in a step phrase, the words before these are the step's own action (as owner change R1 does for Refresh travel). */
const DEPARTURE_STEP_SUFFIXES = [" to get a leave time", " to estimate"] as const;

/**
 * Ticket 279 (decision D3): the leave reminder switch and its readiness list in Settings, How you
 * travel. Approved under decision D17 (2026-11-06). The device states reuse the Notifications panel's words.
 */
export const LEAVE_REMINDER_SWITCH = "Remind me when it is time to get ready to leave.";
export const LEAVE_REMINDER_NOTIFICATIONS_STEP = "Turn on notifications";
export const LEAVE_REMINDER_HOME_SAVED = "Home: saved.";
export const LEAVE_REMINDER_HOME_MISSING = "Home: not saved. The day's first trip needs Home to get a reminder.";
export const LEAVE_REMINDER_START_WEB = "Reminders estimate from Home or your previous stop, never from this device's position.";
export const LEAVE_REMINDER_START_MAC = "This Mac reminds from its last estimate, which starts from your position, Home or your previous stop, and names when that estimate was checked.";
export const LEAVE_REMINDER_TRAVEL_OFF = "Turn on Travel estimates to use reminders.";
export const LEAVE_REMINDER_SAVED = "Reminder setting saved.";
export const LEAVE_REMINDER_SAVE_FAILED = "The reminder setting could not save.";
export const LEAVE_REMINDER_LOAD_FAILED = "The reminder setting could not load.";
/** Ticket 279: one device's notification state, as the readiness list names it. */
export type LeaveReminderDeviceNotifications = "enabled" | "not_enabled" | "blocked" | "unsupported";
const LEAVE_REMINDER_DEVICE_STATES: Readonly<Record<LeaveReminderDeviceNotifications, string>> = {
  enabled: "Enabled on this device",
  not_enabled: "Not enabled on this device",
  blocked: "Blocked in this browser",
  unsupported: "Not supported on this device",
};
/** "Notifications: {device state}." The Mac names System Settings where a browser names itself. */
export function leaveReminderNotificationsPhrase(state: LeaveReminderDeviceNotifications, desktop: boolean): string {
  return `Notifications: ${desktop && state === "blocked" ? "Blocked in System Settings" : LEAVE_REMINDER_DEVICE_STATES[state]}.`;
}

/**
 * Ticket 280 (decision D3): the Mac's native leave reminder. Approved under decision D17 (2026-11-06).
 * A quit app cannot re-route, so the body names when its estimate was checked. The update
 * (decision D15) names the new, earlier leave time.
 */
export type MacLeaveReminderStart = "home" | "previous_stop" | "position";
const MAC_LEAVE_REMINDER_STARTS: Readonly<Record<MacLeaveReminderStart, string>> = {
  home: "Home",
  previous_stop: "your previous stop",
  position: "your position",
};
const MAC_LEAVE_REMINDER_MODES: Readonly<Record<TravelMode, string>> = {
  walking: "Walking", cycling: "Cycling", transit: "Transit", driving: "Driving",
};
/** Keeps the title inside the native 200-unit limit with any event title. */
const MAC_LEAVE_REMINDER_LABEL_LIMIT = 120;
export function macLeaveReminderPhrases(input: Readonly<{
  update: boolean;
  destinationLabel: string;
  leaveAt: string;
  arriveAt: string;
  checkedAt: string;
  mode: TravelMode;
  start: MacLeaveReminderStart;
}>, context: DeparturePhraseContext): Readonly<{ title: string; body: string }> {
  const time = (at: string) => departureTimeLabel(at, context);
  const trimmed = input.destinationLabel.trim() || "Untitled event";
  const label = trimmed.length > MAC_LEAVE_REMINDER_LABEL_LIMIT ? `${trimmed.slice(0, MAC_LEAVE_REMINDER_LABEL_LIMIT - 1)}…` : trimmed;
  const title = `${input.update ? "Leave earlier: by" : "Leave by"} ${time(input.leaveAt)} for ${label}`;
  const body = `${MAC_LEAVE_REMINDER_MODES[input.mode]} from ${MAC_LEAVE_REMINDER_STARTS[input.start]}, arrive ${time(input.arriveAt)}. Estimate checked ${time(input.checkedAt)}.`;
  return { title, body };
}

/**
 * Ticket 278 (decision D3): the web push leave reminder. Approved under decision D17 (2026-11-06).
 * The hosted job routes at send time, so the body names the start and the route time instead
 * of an estimate time. The update (decision D15) names the new, earlier leave time. The
 * notification link carries the trip digest only; these words travel only in the payload.
 */
export type WebLeaveReminderStart = Readonly<{ kind: "home" }> | Readonly<{ kind: "previous_stop"; title: string }>;
export function webLeaveReminderPhrases(input: Readonly<{
  update: boolean;
  destinationLabel: string;
  leaveAt: string;
  arriveAt: string;
  travelMinutes: number;
  mode: TravelMode;
  start: WebLeaveReminderStart;
}>, context: DeparturePhraseContext): Readonly<{ title: string; body: string }> {
  const time = (at: string) => departureTimeLabel(at, context);
  const label = (text: string, fallback: string) => {
    const trimmed = text.trim() || fallback;
    return trimmed.length > MAC_LEAVE_REMINDER_LABEL_LIMIT ? `${trimmed.slice(0, MAC_LEAVE_REMINDER_LABEL_LIMIT - 1)}…` : trimmed;
  };
  const start = input.start.kind === "home" ? MAC_LEAVE_REMINDER_STARTS.home : label(input.start.title, MAC_LEAVE_REMINDER_STARTS.previous_stop);
  const minutes = Math.max(1, Math.round(input.travelMinutes));
  const title = `${input.update ? "Leave earlier: by" : "Leave by"} ${time(input.leaveAt)} for ${label(input.destinationLabel, "Untitled event")}`;
  const body = `${MAC_LEAVE_REMINDER_MODES[input.mode]}, ${minutes} min from ${start}. Arrive ${time(input.arriveAt)}.`;
  return { title, body };
}

/** The owner approved the Wave 1 travel wording on this date: "Apply R1–R3, approve the rest" (docs/DECISIONS.md). */
export const OWNER_APPROVED_2026_11_05 = "2026-11-05";
/** Decisions D13, D14 and D17: the owner approved the wording each lists on this date. D17 covers all Wave 4 wording (Tickets 278–280). */
export const OWNER_APPROVED_2026_11_06 = "2026-11-06";

/** One reviewed phrase. The bench lists them all with sample values (Ticket 266). */
export type DeparturePhraseApproval = Readonly<{
  id: string;
  ticket: "261" | "265" | "268" | "270" | "271" | "272" | "273" | "278" | "279" | "280" | "282";
  /** The words, with sample values named in braces. */
  template: string;
  /** When the user sees it. */
  situation: string;
  /** The text it replaces, or null for a new line. */
  replaces: string | null;
  /** When the owner approved the words. New or changed wording goes in with null: not yet approved. */
  approvedOn: string | null;
  /** The owner's change to the proposed words, with the proposal it replaced. */
  ownerChange: Readonly<{ id: string; before: string }> | null;
}>;

/**
 * The reviewed travel wording, built by the functions below. The owner approved all of it on
 * November 5, 2026, with changes R1–R3. Add new or changed wording here with `approvedOn: null`.
 */
export const DEPARTURE_PHRASE_REVIEW: readonly DeparturePhraseApproval[] = [
  { id: "last-estimate-leave-by", ticket: "261", template: "Last estimate: leave by {time} · checked {time}.",
    situation: "Event drawer, dialog or Behavior row, once the estimate is more than 5 minutes old and a leave time is known.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "return-time-unknown", ticket: "261", template: "Return time unknown.",
    situation: "Event drawer, dialog or Behavior row, when the trip home has no time, for example because the last stop has no end.",
    replaces: "Full-trip availability is unknown. Known travel spans still apply.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "overlap-return-unknown", ticket: "261", template: "Return time unknown.",
    situation: "Expanded Behavior row overlap label, when the trip home has no known time.",
    replaces: "Travel timing incomplete",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "weather-margin", ticket: "261", template: "{minutes} min added for {condition}.",
    situation: "Once per event, when the forecast adds time to a trip.",
    replaces: "Includes {minutes} min for {condition}.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "checked", ticket: "261", template: "Google Maps · checked {time}.",
    situation: "Under the travel lines in the drawer, dialog and Behavior row.",
    replaces: "Google Maps · Checked Nov 1, 8:00 AM. Estimates depend on attendance and current conditions.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "brief-footer", ticket: "261", template: "Calculated by Cadence · Google Maps · {time}.",
    situation: "Daily Brief travel block footer.",
    replaces: "Calculated by Cadence from travel estimates as of 9:00 AM, Google Maps. Not written by the model.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "overlap-trip-to", ticket: "261", template: "Overlaps your trip to {event} ({start}–{end})",
    situation: "Expanded Behavior row, when a trip to an event crowds this Behavior.",
    replaces: "Possible travel overlap",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "overlap-trip-home", ticket: "261", template: "Overlaps your trip home ({start}–{end})",
    situation: "Expanded Behavior row, when the trip home crowds this Behavior.",
    replaces: "Possible travel overlap",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "free-again", ticket: "261", template: "Free again {time}.",
    situation: "Event drawer and dialog, when the whole day's trip is known.",
    replaces: "Available again Nov 1, 6:45 PM.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "all-day-range", ticket: "261", template: "{date} – {date}",
    situation: "Calendar details time row for an all-day event over several days. One day shows only its date.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "event-tentative", ticket: "261", template: "Tentative",
    situation: "Calendar details time row, for an event not yet confirmed.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "event-cancelled", ticket: "261", template: "Cancelled",
    situation: "Calendar details time row, for a cancelled event.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "soon", ticket: "265", template: "Leave in {minutes} minutes, by {time} from Home · {mode}, arrive {time}.",
    situation: "30 minutes or less before the leave time.",
    replaces: "Outbound · walking: leave Nov 1, 1:15 PM, arrive Nov 1, 2:20 PM.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "leave-now", ticket: "265", template: "Leave now from Home · {mode}, arrive {time}.",
    situation: "From the leave time until 5 minutes after it.",
    replaces: "Outbound · walking: leave Nov 1, 1:15 PM, arrive Nov 1, 2:20 PM.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "late-before-leave", ticket: "265", template: "You may arrive late: leave by {time} from Home · {mode}, arrive {time}.",
    situation: "The route arrives after the planned arrival time, before the leave time.",
    replaces: "Estimated arrival is after the planned arrival time.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "late-after-leave", ticket: "265", template: "You may arrive late: arrive {time}.",
    situation: "The route arrives after the planned arrival time, once the leave time has passed.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "past-leave-time", ticket: "265", template: "If you haven't left yet, you'd arrive about {time}.",
    situation: "5 minutes or more after the leave time. Only the clock has passed it; the route was on time.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "past-leave-time-home", ticket: "265", template: "If you haven't left yet, you'd be home about {time}.",
    situation: "The trip home, 5 minutes or more after its leave time.",
    replaces: "Return home · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "head-home-soon", ticket: "265", template: "Head home in {minutes} minutes, by {time} · {mode}, home by {time}.",
    situation: "The trip home, 30 minutes or less before its leave time.",
    replaces: "Return home · walking: leave Nov 1, 4:40 PM, arrive Nov 1, 6:35 PM.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "head-home-now", ticket: "265", template: "Head home now · {mode}, home by {time}.",
    situation: "The trip home, from its leave time until 5 minutes after it.",
    replaces: "Return home · walking: leave Nov 1, 4:40 PM, arrive Nov 1, 6:35 PM.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "last-estimate-leave-now", ticket: "265", template: "Last estimate: leave now · checked {time}.",
    situation: "Leave now, with an estimate more than 5 minutes old.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "last-estimate-late-before", ticket: "265", template: "Last estimate: you may arrive late, leave by {time}, arrive {time} · checked {time}.",
    situation: "Late from the route, before the leave time, with an old estimate.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "last-estimate-late-after", ticket: "265", template: "Last estimate: you may arrive late, arrive {time} · checked {time}.",
    situation: "Late from the route, after the leave time, with an old estimate.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "last-estimate-past-leave", ticket: "265", template: "Last estimate: if you haven't left yet, you'd arrive about {time} · checked {time}.",
    situation: "5 minutes or more after the leave time, with an old estimate.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "last-estimate-head-home", ticket: "265", template: "Last estimate: head home {time} · checked {time}.",
    situation: "The trip home, with an old estimate.",
    replaces: "Return home · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "last-estimate-past-leave-home", ticket: "265", template: "Last estimate: if you haven't left yet, you'd be home about {time} · checked {time}.",
    situation: "The trip home, 5 minutes or more after its leave time, with an old estimate.",
    replaces: "Return home · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "appears-overdue", ticket: "265", template: "Refresh travel to get the leave time.",
    situation: "The time the estimate was due has passed, and nobody has refreshed.",
    replaces: "estimated within 3 hours of departure",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: { id: "R1", before: "The leave time is ready to check." } },
  { id: "appears-later", ticket: "265", template: "Leave time appears later.",
    situation: "Event drawer, dialog or Behavior row, when the stop's start is unknown so the estimate time cannot be given.",
    replaces: "estimated within 3 hours of departure",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "needs-place", ticket: "265", template: "Add a place for {event} to get a leave time.",
    situation: "The event or Behavior has no place.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "needs-origin-blocked", ticket: "273", template: "Fix {other event}'s place to get a leave time for {event}.",
    situation: "The stop before this one has no place, so the trip has no start. Decision D12: a located event is in person, so attendance is never the cause.",
    replaces: "Fix {other event}'s place or attendance to get a leave time for {event}.",
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "needs-origin-home", ticket: "265", template: "Add Home in Settings to get a leave time for {event}.",
    situation: "No Home is saved and the device location is unknown.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "time-unknown", ticket: "265", template: "No leave time for this trip.",
    situation: "No leave time can be given, for example past the trip limit.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: { id: "R3", before: "Leave time unknown." } },
  { id: "time-unknown-late", ticket: "265", template: "No leave time for this trip, because you may arrive late at {event}.",
    situation: "The trip before this one arrives late, so this trip's times cannot be relied on.",
    replaces: "Outbound · walking: timing unavailable.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: { id: "R3", before: "The leave time is unknown, because you may arrive late at {event}." } },
  { id: "line-leave-by", ticket: "265", template: "Leave by {time} for {event} from Home · {mode}, arrive {time}.",
    situation: "Line form that names the event, for the next-departure line and reminders.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-soon", ticket: "265", template: "Leave in {minutes} minutes, by {time} for {event} from Home · {mode}, arrive {time}.",
    situation: "Line form, 30 minutes or less before the leave time.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-leave-now", ticket: "265", template: "Leave now for {event} from Home · {mode}, arrive {time}.",
    situation: "Line form, from the leave time until 5 minutes after it.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-late", ticket: "265", template: "You may arrive late at {event}: arrive {time}.",
    situation: "Line form, late from the route after the leave time.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-late-before-leave", ticket: "265", template: "You may arrive late at {event}: leave by {time} from Home · {mode}, arrive {time}.",
    situation: "Line form, late from the route, before the leave time.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-past-leave-time", ticket: "265", template: "If you haven't left for {event} yet, you'd arrive about {time}.",
    situation: "Line form, 5 minutes or more after the leave time.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-last-estimate", ticket: "265", template: "Last estimate: leave by {time} for {event} · checked {time}.",
    situation: "Line form, with an old estimate.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-last-estimate-leave-now", ticket: "265", template: "Last estimate: leave now for {event} · checked {time}.",
    situation: "Line form, leave now with an old estimate.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-last-estimate-late-before", ticket: "265", template: "Last estimate: you may arrive late at {event}, leave by {time}, arrive {time} · checked {time}.",
    situation: "Line form, late from the route before the leave time, with an old estimate.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-last-estimate-late-after", ticket: "265", template: "Last estimate: you may arrive late at {event}, arrive {time} · checked {time}.",
    situation: "Line form, late from the route after the leave time, with an old estimate.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-last-estimate-past-leave", ticket: "265", template: "Last estimate: if you haven't left for {event} yet, you'd arrive about {time} · checked {time}.",
    situation: "Line form, 5 minutes or more after the leave time, with an old estimate.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-appears-by", ticket: "265", template: "The leave time for {event} appears by {time}.",
    situation: "Line form, before the trip's estimate is due.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-appears-later", ticket: "265", template: "The leave time for {event} appears later.",
    situation: "Line form, when the stop's start is unknown.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-ready", ticket: "265", template: "Refresh travel to get the leave time for {event}.",
    situation: "Line form, after the estimate was due.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: { id: "R1", before: "The leave time for {event} is ready to check." } },
  { id: "line-expired", ticket: "265", template: "The estimate for {event} expired.",
    situation: "Line form, when the server says the estimate expired.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-no-route", ticket: "265", template: "No route found for {event}.",
    situation: "Line form, when no route was found.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-changed", ticket: "265", template: "The trip to {event} changed.",
    situation: "Line form, after a stop on the way was resolved or the plan changed.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-changed-unnamed", ticket: "268", template: "A planned trip changed.",
    situation: "Line form, when a kept estimate's stop was cancelled or has no title. Refresh travel follows.",
    replaces: "The trip to your next stop changed.",
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "line-time-unknown", ticket: "265", template: "No leave time for the trip to {event}.",
    situation: "Line form, when no leave time can be given.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: { id: "R3", before: "The leave time for {event} is unknown." } },
  { id: "line-time-unknown-late", ticket: "265", template: "No leave time for the trip to {event}, because you may arrive late at {other event}.",
    situation: "Line form, when the trip before arrives late.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: { id: "R3", before: "The leave time for {event} is unknown, because you may arrive late at {other event}." } },
  { id: "home-appears-by", ticket: "265", template: "The leave time for the trip home appears by {time}.",
    situation: "Line form for the trip home, before its estimate is due.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "home-appears-later", ticket: "265", template: "The leave time for the trip home appears later.",
    situation: "Line form for the trip home, when its start is unknown.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "home-ready", ticket: "265", template: "Refresh travel to get the leave time for the trip home.",
    situation: "Line form for the trip home, after its estimate was due.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: { id: "R1", before: "The leave time for the trip home is ready to check." } },
  { id: "home-no-route", ticket: "265", template: "No route found for the trip home.",
    situation: "Line form for the trip home, when no route was found.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "home-expired", ticket: "265", template: "The estimate for the trip home expired.",
    situation: "Line form for the trip home, when its estimate expired.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "home-changed", ticket: "265", template: "The trip home changed.",
    situation: "Line form for the trip home, after the plan changed.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "paused", ticket: "265", template: "Travel estimates are paused.",
    situation: "The travel budget is used up and its renewal date is unknown.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_05, ownerChange: null },
  { id: "correction-toggle", ticket: "271", template: "Change for this trip",
    situation: "Calendar details, the control that opens the destination correction for one journey.",
    replaces: "Travel for this event",
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "brief-overlap", ticket: "272", template: "Travel to {event} overlaps {behavior}.",
    situation: "Daily Brief travel block, when a trip crowds an Unresolved Behavior. Shipped with Ticket 170 and never reviewed; the words are unchanged.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "brief-overlap-trip-home", ticket: "272", template: "Planned travel overlaps {behavior}.",
    situation: "Daily Brief travel block, when the trip home crowds an Unresolved Behavior. Shipped with Ticket 170 as \"Travel to planned travel overlaps {behavior}.\"",
    replaces: "Travel to planned travel overlaps {behavior}.",
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "marker-rail", ticket: "270", template: "Leave {time}",
    situation: "Timeline left rail: the label at the end of the magenta leader from the next trip's span, at its leave time. The time has no AM or PM. Decision D14 chose the one-line \"Leave 1:20\".",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "marker-rail-home", ticket: "270", template: "Home {time}",
    situation: "Timeline left rail: the trip home's label at its leave time, while that time is still ahead. Decision D14. The time has no AM or PM.",
    replaces: "Leave {time}",
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "marker-rail-leave-now", ticket: "270", template: "Leave now",
    situation: "Timeline left rail: the next trip's label in the leave-now state, instead of a leave time that has just passed.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "marker-rail-late", ticket: "270", template: "May arrive late",
    situation: "Timeline left rail: the next trip's label when the route says it may arrive late. Short for the line's \"You may arrive late\".",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "marker-rail-past-leave", ticket: "270", template: "Arrive about {time}",
    situation: "Timeline left rail: the next trip's label once its leave time has passed (clock only). Short for the line's \"you'd arrive about {time}\". The time has no AM or PM.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "marker-rail-past-leave-home", ticket: "270", template: "Home about {time}",
    situation: "Timeline left rail: the trip home's label once its leave time has passed (clock only). Short for the line's \"you'd be home about {time}\".",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "marker-rail-head-home-now", ticket: "270", template: "Head home now",
    situation: "Timeline left rail: the trip home's label once its leave time has come, instead of a leave time that has passed.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "brief-back", ticket: "272", template: "Back around {time}.",
    situation: "Daily Brief travel block, when the whole day's trip is known and the trip home is not yet the next trip. Shipped with Ticket 170 and never reviewed; the words are unchanged.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "return-home-missing", ticket: "273", template: "Add Home in Settings to estimate the return time.",
    situation: "Event drawer, dialog, Behavior row or next-departure line, when the trip home has no time because no Home is saved. \"Add Home in Settings\" opens Travel settings.",
    replaces: "Return time unknown. Add Home in Settings to estimate it.",
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "travel-off-offer", ticket: "273", template: "Turn on Travel estimates in Settings to get a leave time for {event}.",
    situation: "Top of the Timeline, once, while Travel estimates is off and a located event is still ahead today. The words before \"to get\" open Travel settings; nothing turns on from here.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "travel-off-dismiss", ticket: "273", template: "Not now",
    situation: "After the Travel estimates offer. Hides it on this device. The leave-time question already uses the same words.",
    replaces: null,
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "setup-estimates-off", ticket: "273", template: "Estimates off",
    situation: "First-run setup, Home and travel row, when both are saved but Travel estimates is off. Replaces Saved there.",
    replaces: "Saved",
    approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-switch", ticket: "279", template: LEAVE_REMINDER_SWITCH,
    situation: "Settings, How you travel: the leave reminder checkbox. Off by default; one switch per account.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-notifications", ticket: "279", template: "Notifications: {device state}.",
    situation: "Leave reminder readiness: this device's notification state, in the Notifications panel's words. The Mac says \"Blocked in System Settings\" when blocked.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-notifications-step", ticket: "279", template: LEAVE_REMINDER_NOTIFICATIONS_STEP,
    situation: "Leave reminder readiness: a link to the Notifications section while this device's notifications are not enabled.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-home-saved", ticket: "279", template: LEAVE_REMINDER_HOME_SAVED,
    situation: "Leave reminder readiness: Home is saved.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-home-missing", ticket: "279", template: LEAVE_REMINDER_HOME_MISSING,
    situation: "Leave reminder readiness: no Home is saved, so a trip with no stop before it has no start.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-start-web", ticket: "279", template: LEAVE_REMINDER_START_WEB,
    situation: "Leave reminder readiness on web: where the hosted job's estimate starts (decision D3).",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-start-mac", ticket: "279", template: LEAVE_REMINDER_START_MAC,
    situation: "Leave reminder readiness on a linked Mac: native reminders use the last estimate and name its time (decision D3, Ticket 280).",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-travel-off", ticket: "279", template: LEAVE_REMINDER_TRAVEL_OFF,
    situation: "Leave reminder readiness while Travel estimates is off. The checkbox cannot turn on until it is on.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-saved", ticket: "279", template: LEAVE_REMINDER_SAVED,
    situation: "Status after the leave reminder checkbox saves.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-save-failed", ticket: "279", template: LEAVE_REMINDER_SAVE_FAILED,
    situation: "Status when the leave reminder checkbox could not save. The checkbox keeps its stored value.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "leave-reminder-load-failed", ticket: "279", template: LEAVE_REMINDER_LOAD_FAILED,
    situation: "Status when the stored leave reminder setting could not load. The checkbox stays unavailable.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "mac-leave-reminder-title", ticket: "280", template: "Leave by {time} for {event}",
    situation: "Mac notification title, at the leave time minus the get-ready time, from the Mac's last estimate. Fires with Cadence quit.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "mac-leave-reminder-update-title", ticket: "280", template: "Leave earlier: by {time} for {event}",
    situation: "Mac notification title for the one update, when a later estimate moves the leave time 10 minutes or more earlier (D15).",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "mac-leave-reminder-body", ticket: "280", template: "{Mode} from {start}, arrive {time}. Estimate checked {time}.",
    situation: "Mac notification body for both. {start} is Home, your previous stop or your position. A quit app cannot re-route, so it names when the estimate was checked.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "web-leave-reminder-title", ticket: "278", template: "Leave by {time} for {event}",
    situation: "Browser notification title, at the leave time minus the get-ready time, from the hosted job's estimate at send time. Expires when the trip starts.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "web-leave-reminder-update-title", ticket: "278", template: "Leave earlier: by {time} for {event}",
    situation: "Browser notification title for the one update, when the job's estimate after sending moves the leave time 10 minutes or more earlier (D15). It replaces the first notification.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "web-leave-reminder-body", ticket: "278", template: "{Mode}, {minutes} min from {start}. Arrive {time}.",
    situation: "Browser notification body for both. {start} is Home or the previous stop's title; the web job never starts from a device position.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
  { id: "line-tomorrow", ticket: "282", template: "Tomorrow: leave by {time} for {event}.",
    situation: "Next-departure line once today has no trip left, after tomorrow's first trip was estimated: after 5 PM, or earlier once today's trips are over.",
    replaces: null, approvedOn: OWNER_APPROVED_2026_11_06, ownerChange: null },
];

const WEATHER_CONDITIONS: Readonly<Record<WeatherConditionId, string>> = {
  thunderstorm: "thunderstorms",
  snow: "snow",
  freezing_precipitation: "freezing rain",
  heavy_rain: "heavy rain",
  rain: "rain",
  extreme_heat: "extreme heat",
  strong_wind: "strong wind",
};

export type DeparturePhraseContext = Readonly<{
  timezone: string;
  /** Today's local date. A date is shown only for a time on another local date. */
  currentDate: Temporal.PlainDate;
}>;

export type DeparturePhraseInput = Pick<DepartureTrip, "state" | "lateBasis" | "role" | "headingHome" | "mode" | "fromHome" | "freshness" |
  "checkedAt" | "leaveAt" | "arriveAt" | "minutesUntilLeave" | "appearsAt" | "timeUnknownCause" | "blockingLabel"> & Readonly<{
  /** The trip's destination title, when known. */
  destinationLabel: string | null;
  /** The appearance time has passed. */
  appearsOverdue: boolean;
  resumesAt: string | null;
}>;

export function departurePhraseContext(now: string, timezone: string): DeparturePhraseContext {
  return { timezone, currentDate: Temporal.Instant.from(now).toZonedDateTimeISO(timezone).toPlainDate() };
}

/** "1:15 PM", or "Nov 2, 1:15 PM" on another local date. Built by hand so no ICU version changes it. */
export function departureTimeLabel(at: string, context: DeparturePhraseContext): string {
  const zoned = Temporal.Instant.from(at).toZonedDateTimeISO(context.timezone);
  const hour = zoned.hour % 12 === 0 ? 12 : zoned.hour % 12;
  const time = `${hour}:${String(zoned.minute).padStart(2, "0")} ${zoned.hour < 12 ? "AM" : "PM"}`;
  return zoned.toPlainDate().equals(context.currentDate) ? time : `${MONTHS_SHORT[zoned.month - 1]} ${zoned.day}, ${time}`;
}

export function departurePausedPhrase(resumesAt: string, timezone: string): string {
  const zoned = Temporal.Instant.from(resumesAt).toZonedDateTimeISO(timezone);
  return `Travel estimates resume on ${MONTHS_LONG[zoned.month - 1]} ${zoned.day}.`;
}

export function departureFreeAgainPhrase(at: string, context: DeparturePhraseContext): string {
  return `Free again ${departureTimeLabel(at, context)}.`;
}

export function departureCheckedPhrase(attribution: string, at: string, context: DeparturePhraseContext): string {
  return `${attribution} · checked ${departureTimeLabel(at, context)}.`;
}

/** "15 min added for thunderstorms." The leave time already includes it. Empty with no margin. */
export function departureWeatherMarginPhrase(marginMinutes: number, conditions: readonly WeatherConditionId[]): string {
  const condition = conditions[0];
  if (!condition || marginMinutes <= 0) return "";
  return `${marginMinutes} min added for ${WEATHER_CONDITIONS[condition]}.`;
}

/** The Daily Brief travel block's footer: who calculated it, from what, and when. */
export function departureBriefFooterPhrase(attribution: string | null, at: string, context: DeparturePhraseContext): string {
  return ["Calculated by Cadence", attribution, departureTimeLabel(at, context)].filter(Boolean).join(" · ") + ".";
}

/** Ticket 272: the Daily Brief's overlap line. A trip with no named destination is the trip home. Approved under D13. */
export function departureBriefOverlapPhrase(behaviorLabel: string, destinationLabel: string | null): string {
  return destinationLabel ? `Travel to ${destinationLabel} overlaps ${behaviorLabel}.` : `Planned travel overlaps ${behaviorLabel}.`;
}

/** Ticket 272: the Daily Brief's line for when the whole day's trip ends. Approved under D13. */
export function departureBriefBackPhrase(at: string, context: DeparturePhraseContext): string {
  return `Back around ${departureTimeLabel(at, context)}.`;
}

/**
 * Ticket 282: tomorrow's first trip on the next-departure line, once today has no trip left.
 * The time shows without a date, because the line names the day. Not yet approved (decision D7).
 */
export function departureTomorrowPhrase(leaveAt: string, destinationLabel: string | null, timezone: string, headingHome = false): string {
  const day = Temporal.Instant.from(leaveAt).toZonedDateTimeISO(timezone).toPlainDate();
  if (headingHome) return `Tomorrow: head home by ${departureTimeLabel(leaveAt, { timezone, currentDate: day })}.`;
  return `Tomorrow: leave by ${departureTimeLabel(leaveAt, { timezone, currentDate: day })} for ${destinationLabel ?? NEXT_STOP_FALLBACK}.`;
}

/** Ticket 273: offered while Travel estimates is off and a located event is ahead today. Approved under D13. */
export function departureTravelOffPhrase(eventLabel: string): string {
  return `Turn on Travel estimates in Settings to get a leave time for ${eventLabel}.`;
}

/**
 * Ticket 273: splits a step phrase into its action words and the rest, so the action is the
 * sentence's own first words: "Add a place for Dentist" + " to get a leave time." Null when the
 * phrase has no such step.
 */
export function departureStepLead(phrase: string): Readonly<{ lead: string; rest: string }> | null {
  const index = Math.min(...DEPARTURE_STEP_SUFFIXES.map((suffix) => phrase.indexOf(suffix)).filter((found) => found > 0));
  return Number.isFinite(index) ? { lead: phrase.slice(0, index), rest: phrase.slice(index) } : null;
}

/**
 * Ticket 270 (D13, D14): the label at the end of the next trip's leader, as short word groups.
 * Wide layouts join them on one line; phones stack one group per line. The rail is narrow, so a
 * time has no AM or PM. A time that has passed is never shown: leave now, late and passed leave
 * times use the line's own words. The trip home reads "Home {time}" (D14).
 */
export function departureMarkerRailLines(
  trip: Pick<DepartureTrip, "state" | "lateBasis" | "role" | "headingHome" | "leaveAt" | "arriveAt" | "minutesUntilLeave">,
  timezone: string,
): readonly string[] {
  const short = (at: string) => {
    const zoned = Temporal.Instant.from(at).toZonedDateTimeISO(timezone);
    return `${zoned.hour % 12 === 0 ? 12 : zoned.hour % 12}:${String(zoned.minute).padStart(2, "0")}`;
  };
  // Clock only: the user may well have left, so say when they would arrive, not that they are late.
  if (trip.lateBasis === "clock" && trip.arriveAt) return [isHomebound(trip) ? "Home" : "Arrive", "about", short(trip.arriveAt)];
  if (isHomebound(trip)) return trip.minutesUntilLeave === null || !trip.leaveAt ? ["Head", "home", "now"] : ["Home", short(trip.leaveAt)];
  if (trip.state === "late") return ["May", "arrive", "late"];
  if (trip.state === "leave_now" || !trip.leaveAt) return ["Leave", "now"];
  return ["Leave", short(trip.leaveAt)];
}

/** A Behavior crowded by a trip: names the trip and its span. */
export function departureOverlapPhrase(input: Readonly<{ home: boolean; destinationLabel: string | null; startAt: string; endAt: string }>,
  context: DeparturePhraseContext): string {
  const trip = input.home ? "your trip home" : `your trip to ${input.destinationLabel ?? NEXT_STOP_FALLBACK}`;
  return `Overlaps ${trip} (${departureTimeLabel(input.startAt, context)}–${departureTimeLabel(input.endAt, context)})`;
}

/** An all-day event's days, the last one inclusive: "Nov 1 – Nov 2", or "Nov 1" for one day. */
export function allDayRangeLabel(startLocalDate: string, endLocalDateExclusive: string): string {
  const start = Temporal.PlainDate.from(startLocalDate);
  const lastDay = Temporal.PlainDate.from(endLocalDateExclusive).subtract({ days: 1 });
  const day = (date: Temporal.PlainDate) => `${MONTHS_SHORT[date.month - 1]} ${date.day}`;
  return Temporal.PlainDate.compare(lastDay, start) <= 0 ? day(start) : `${day(start)} – ${day(lastDay)}`;
}

/** The plain word for an event that is not confirmed. Confirmed says nothing. */
export function eventStateWord(state: ExternalEventState): string | null {
  if (state === "tentative") return "Tentative";
  if (state === "cancelled") return "Cancelled";
  return null;
}

/** The form for a place that already names the event. */
export function departureDetailPhrase(input: DeparturePhraseInput, context: DeparturePhraseContext): string {
  return build(input, context, false);
}

/** The form that names the event, for the next-departure line and reminders. */
export function departureLinePhrase(input: DeparturePhraseInput, context: DeparturePhraseContext): string {
  return build(input, context, true);
}

function isHomebound(trip: Pick<DepartureTrip, "role" | "headingHome">): boolean {
  return trip.role === "return" || !!trip.headingHome;
}

function build(input: DeparturePhraseInput, context: DeparturePhraseContext, named: boolean): string {
  const destination = isHomebound(input) ? TRIP_HOME : input.destinationLabel ?? NEXT_STOP_FALLBACK;
  const time = (at: string) => departureTimeLabel(at, context);
  const forStop = named ? ` for ${destination}` : "";
  switch (input.state) {
    case "upcoming":
    case "soon":
    case "leave_now":
    case "late":
    case "head_home":
      return input.freshness === "last_estimate"
        ? lastEstimate(input, time, forStop, named ? ` at ${destination}` : "", named ? destination : null)
        : current(input, time, forStop, named ? ` at ${destination}` : "", named ? destination : null);
    case "appears_later":
      if (input.appearsOverdue) return named ? `${DEPARTURE_REFRESH_LABEL} to get the leave time for ${destination}.` : `${DEPARTURE_REFRESH_LABEL} to get the leave time.`;
      if (!input.appearsAt) return named ? `The leave time for ${destination} appears later.` : "Leave time appears later.";
      return named ? `The leave time for ${destination} appears by ${time(input.appearsAt)}.` : `Leave time appears by ${time(input.appearsAt)}.`;
    case "needs_place":
      return `Add a place for ${destination} to get a leave time.`;
    case "needs_origin":
      return input.blockingLabel
        ? `Fix ${input.blockingLabel}'s place to get a leave time for ${destination}.`
        : `Add Home in Settings to get a leave time for ${destination}.`;
    case "time_unknown":
      return timeUnknown(input, destination, named);
    case "no_route":
      return named ? `No route found for ${destination}.` : "No route found.";
    case "trip_changed":
      if (!named) return "Trip changed.";
      // Ticket 268: a cancelled stop has no title to name.
      return isHomebound(input) ? "The trip home changed." : input.destinationLabel ? `The trip to ${destination} changed.` : "A planned trip changed.";
    case "estimate_expired":
      return named ? `The estimate for ${destination} expired.` : "Estimate expired.";
    case "paused":
      return input.resumesAt ? departurePausedPhrase(input.resumesAt, context.timezone) : "Travel estimates are paused.";
  }
}

/** True whether or not the user has left: Cadence cannot tell, and the time is a rough figure. */
function pastLeaveTime(input: DeparturePhraseInput, time: (at: string) => string, stop: string | null): string {
  if (isHomebound(input)) return `If you haven't left yet, you'd be home about ${time(input.arriveAt!)}`;
  return `If you haven't left${stop ? ` for ${stop}` : ""} yet, you'd arrive about ${time(input.arriveAt!)}`;
}

function current(input: DeparturePhraseInput, time: (at: string) => string, forStop: string, atStop: string, stop: string | null): string {
  if (input.lateBasis === "clock") return `${pastLeaveTime(input, time, stop)}.`;
  const leaveAt = input.leaveAt!;
  const arriveAt = input.arriveAt!;
  const start = input.fromHome ? " from Home" : "";
  const mode = input.mode ? ` · ${input.mode}` : "";
  const countdown = input.minutesUntilLeave !== null && input.minutesUntilLeave <= 30
    ? `in ${input.minutesUntilLeave} ${input.minutesUntilLeave === 1 ? "minute" : "minutes"}, by ${time(leaveAt)}`
    : null;
  if (isHomebound(input)) {
    const when = input.minutesUntilLeave === null ? "now" : countdown ?? time(leaveAt);
    return `Head home ${when}${mode}, home by ${time(arriveAt)}.`;
  }
  switch (input.state) {
    case "soon": return `Leave ${countdown}${forStop}${start}${mode}, arrive ${time(arriveAt)}.`;
    case "leave_now": return `Leave now${forStop}${start}${mode}, arrive ${time(arriveAt)}.`;
    case "late": return input.minutesUntilLeave === null
      ? `You may arrive late${atStop}: arrive ${time(arriveAt)}.`
      : `You may arrive late${atStop}: leave by ${time(leaveAt)}${start}${mode}, arrive ${time(arriveAt)}.`;
    default: return `Leave by ${time(leaveAt)}${forStop}${start}${mode}, arrive ${time(arriveAt)}.`;
  }
}

function lastEstimate(input: DeparturePhraseInput, time: (at: string) => string, forStop: string, atStop: string, stop: string | null): string {
  const checked = ` · checked ${time(input.checkedAt!)}.`;
  if (input.lateBasis === "clock") return `Last estimate: ${lowerFirst(pastLeaveTime(input, time, stop))}${checked}`;
  const leaveAt = input.leaveAt!;
  const arrived = input.minutesUntilLeave === null;
  if (isHomebound(input)) return `Last estimate: head home ${arrived ? "now" : time(leaveAt)}${checked}`;
  if (input.state === "late") {
    return arrived
      ? `Last estimate: you may arrive late${atStop}, arrive ${time(input.arriveAt!)}${checked}`
      : `Last estimate: you may arrive late${atStop}, leave by ${time(leaveAt)}, arrive ${time(input.arriveAt!)}${checked}`;
  }
  return input.state === "leave_now"
    ? `Last estimate: leave now${forStop}${checked}`
    : `Last estimate: leave by ${time(leaveAt)}${forStop}${checked}`;
}

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function timeUnknown(input: DeparturePhraseInput, destination: string, named: boolean): string {
  if (input.role === "return") {
    // One sentence; its first words open Travel settings, as the other steps do.
    return input.timeUnknownCause === "home_missing" ? "Add Home in Settings to estimate the return time." : RETURN_TIME_UNKNOWN;
  }
  if (input.timeUnknownCause === "late_arrival") {
    return `No leave time for ${named ? `the trip to ${destination}` : "this trip"}, because you may arrive late at ${input.blockingLabel ?? PRIOR_STOP_FALLBACK}.`;
  }
  return named ? `No leave time for the trip to ${destination}.` : "No leave time for this trip.";
}
