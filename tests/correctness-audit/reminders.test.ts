import { planNativeReminderRequests } from "@cadence/core/resolvers/native-reminder.resolver";
import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, expect, it, vi } from "vitest";

import { getBehaviorById, getProfileTimezone, type AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { getOccurrenceById } from "@/lib/db/occurrences.repo";
import { getProfileSettings } from "@/lib/db/profiles.repo";
import { deactivatePushSubscriptionById, listActivePushSubscriptionsForUser } from "@/lib/db/pushSubscriptions.repo";
import {
  claimPendingBrowserPushReminderDelivery, claimPendingEmailReminderDelivery,
  listDuePendingBrowserPushReminderDeliveries, listDuePendingEmailReminderDeliveries, markReminderDeliverySent,
} from "@/lib/db/reminderDeliveries.repo";
import { createLeaveReminderWebPushDelivery } from "@/lib/services/leave-reminder-web-push";
import { processDueBrowserPushReminders, processDueReminders, type ReminderEmailSender } from "@/lib/services/reminder.service";
import { BrowserPushSubscriptionExpiredError, type BrowserPushReminderSender } from "@/lib/services/web-push.service";
import type { PushSubscription, ReminderDelivery } from "@/lib/types/database";

import { storedBehavior, storedExportOccurrence, uuid } from "../helpers/export-row-fixture";

vi.mock("@/lib/db/behaviors.repo");
vi.mock("@/lib/db/occurrences.repo");
vi.mock("@/lib/db/profiles.repo");
vi.mock("@/lib/db/pushSubscriptions.repo");
vi.mock("@/lib/db/reminderDeliveries.repo");

const supabase = {} as AppSupabaseClient;
const now = Temporal.Instant.from("2026-05-01T20:00:00Z");
const behavior = { ...storedBehavior(), archive_notes: [], scheduled_time: "14:00", email_reminder_enabled: true };
const occurrence = {
  ...storedExportOccurrence(), user_id: behavior.user_id, schedule_range_identity: -1,
  scheduled_for: "2026-05-01T18:00:00Z", schedule_start_time: "14:00",
  effective_start_at: now.toString(), effective_end_at: now.add({ minutes: 15 }).toString(),
};
const delivery: ReminderDelivery = {
  id: uuid(1), user_id: behavior.user_id, occurrence_id: occurrence.id, channel: "browser_push",
  scheduled_send_at: now.toString(), processing_started_at: null, sent_at: null, import_run_id: null,
  imported_intervention_id: null, status: "pending", error: null, created_at: behavior.created_at, updated_at: behavior.updated_at,
};

function subscription(id: string): PushSubscription {
  return {
    id, user_id: behavior.user_id, endpoint: `https://push.example/${id}`, active: true, user_agent: null,
    p256dh: "key", auth: "auth", created_at: behavior.created_at, updated_at: behavior.updated_at,
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getBehaviorById).mockResolvedValue(behavior);
  vi.mocked(getOccurrenceById).mockResolvedValue(occurrence);
  vi.mocked(getProfileSettings).mockResolvedValue({ email: "user@example.com", timezone: behavior.timezone });
  vi.mocked(getProfileTimezone).mockResolvedValue(behavior.timezone);
  vi.mocked(listActivePushSubscriptionsForUser).mockResolvedValue([subscription("current")]);
  vi.mocked(listDuePendingBrowserPushReminderDeliveries).mockResolvedValue([delivery]);
  vi.mocked(claimPendingBrowserPushReminderDelivery).mockResolvedValue({ ...delivery, processing_started_at: now.toString() });
  vi.mocked(markReminderDeliverySent).mockResolvedValue(true);
});

it("records an accepted browser reminder even if another subscription's cleanup fails", async () => {
  vi.mocked(listActivePushSubscriptionsForUser).mockResolvedValue([subscription("current"), subscription("expired")]);
  vi.mocked(deactivatePushSubscriptionById).mockRejectedValue(new Error("temporary database failure"));
  const accepted: string[] = [];
  const sendBrowserPush: BrowserPushReminderSender = async ({ endpoint }) => {
    if (endpoint.endsWith("/expired")) throw new BrowserPushSubscriptionExpiredError("gone");
    accepted.push(endpoint);
  };

  const result = processDueBrowserPushReminders({ supabase, now, sendBrowserPush, circuitBreakerEnvironment: {} });
  // Check the provider side even if the processor rejected after the first device accepted.
  await result.catch(() => undefined);
  expect(accepted).toEqual([subscription("current").endpoint]);
  await expect(result).resolves.toMatchObject({ sent: 1, failed: 0 });
  expect(markReminderDeliverySent).toHaveBeenCalledOnce();
});

it("uses the moved Occurrence time in both hosted reminder messages", async () => {
  const email = { ...delivery, id: uuid(2), channel: "email" };
  vi.mocked(listDuePendingEmailReminderDeliveries).mockResolvedValue([email]);
  vi.mocked(claimPendingEmailReminderDelivery).mockResolvedValue({ ...email, processing_started_at: now.toString() });
  const sendEmail = vi.fn<ReminderEmailSender>().mockResolvedValue(undefined);
  const sendBrowserPush = vi.fn<BrowserPushReminderSender>().mockResolvedValue(undefined);

  const result = await processDueReminders({ supabase, now, sendEmail, sendBrowserPush, circuitBreakerEnvironment: {} });
  expect(result.sent).toBe(2);
  expect({
    emailTime: sendEmail.mock.calls[0]?.[0].variables.SCHEDULED_TIME,
    pushBody: sendBrowserPush.mock.calls[0]?.[0].payload.body,
  }).toEqual({ emailTime: "4:00 PM", pushBody: "Scheduled for 4:00 PM." });
});

it("skips an expired leave reminder when reading the subscriptions crosses departure", async () => {
  const expiresAt = now.add({ seconds: 1 });
  let clock = now;
  vi.mocked(listActivePushSubscriptionsForUser).mockImplementation(async () => {
    clock = expiresAt;
    return [subscription("current")];
  });
  const send = vi.fn<BrowserPushReminderSender>().mockResolvedValue(undefined);
  const deliver = createLeaveReminderWebPushDelivery({
    now: () => new Date(clock.epochMilliseconds), sendBrowserPush: send,
  });

  const result = await deliver({
    userId: behavior.user_id, client: supabase, tokenExpiresAt: new Date(now.add({ minutes: 5 }).epochMilliseconds),
  }, {
    kind: "reminder", tripDigest: "a".repeat(64), localDate: "2026-05-01",
    leaveAt: expiresAt.toString(), expiresAt: expiresAt.toString(), startAt: "2026-05-01T20:30:00Z",
    arriveAt: "2026-05-01T20:25:00Z", mode: "walking", travelMinutes: 25, origin: { kind: "home" }, title: "Walk",
  });
  expect({ attempts: send.mock.calls.length, result }).toEqual({
    attempts: 0, result: { status: "failed", error: "delivery_failed" },
  });
});

it("schedules Mac reminders with each inheriting step's own offset and preference", () => {
  const parent = { ...behavior, reminder_offset_minutes: 10 };
  const steps = [0, 1, 2].map((order) => ({
    ...behavior, id: uuid(10 + order), parent_behavior_id: parent.id, sub_behavior_sort_order: order,
    inherit_parent_schedule: true, reminder_offset_minutes: order * 5, browser_reminder_enabled: order !== 2,
  }));
  const occurrences = steps.map((step, i) => ({
    ...occurrence, id: uuid(20 + i), behavior_id: step.id, effective_start_at: null, effective_end_at: null,
  }));

  const requests = planNativeReminderRequests({
    behaviors: [parent, ...steps], occurrences,
    now: Temporal.Instant.from("2026-05-01T17:00:00Z"), targetThrough: now,
  });
  expect(requests.map(({ id, fireAt }) => ({ id, fireAt }))).toEqual([
    { id: `cadence.local.${occurrences[1]!.id}`, fireAt: "2026-05-01T17:55:00Z" },
    { id: `cadence.local.${occurrences[0]!.id}`, fireAt: "2026-05-01T18:00:00Z" },
  ]);
});
