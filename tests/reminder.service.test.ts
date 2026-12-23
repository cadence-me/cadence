import { planNativeReminderRequests } from "@cadence/core/resolvers/native-reminder.resolver";
import { formatClockTimeLabel } from "@cadence/core/services/schedule";
import { Temporal } from "@js-temporal/polyfill";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getBehaviorById, getProfileTimezone, type AppSupabaseClient } from "@/lib/db/behaviors.repo";
import { getOccurrenceById, listBehaviorOccurrencesFrom } from "@/lib/db/occurrences.repo";
import { getProfileSettings } from "@/lib/db/profiles.repo";
import {
  cancelPendingReminderDeliveriesForOccurrence,
  cancelUnclaimedPendingReminderDeliveriesById,
  cancelPendingReminderDeliveryById,
  claimPendingBrowserPushReminderDelivery,
  claimPendingEmailReminderDelivery,
  createMissingReminderDeliveries,
  listReminderDeliveriesByOccurrenceIds,
  listDuePendingBrowserPushReminderDeliveries,
  listDuePendingEmailReminderDeliveries,
  markReminderDeliveryFailed,
  markReminderDeliverySent,
  reactivateCancelledReminderDeliveriesById,
} from "@/lib/db/reminderDeliveries.repo";
import { deactivatePushSubscriptionById, listActivePushSubscriptionsForUser } from "@/lib/db/pushSubscriptions.repo";
import { reportMonitoringEvent } from "@/lib/monitoring/privacy-safe-events";
import {
  cancelReminderDeliveriesForResolvedOccurrence,
  processDueBrowserPushReminders,
  processDueEmailReminders,
  processDueReminders,
  syncReminderDeliveriesForBehaviors,
  syncReminderDeliveriesForBehavior,
} from "@/lib/services/reminder.service";
import { createLeaveReminderWebPushDelivery } from "@/lib/services/leave-reminder-web-push";
import { BrowserPushSubscriptionExpiredError, type BrowserPushReminderSender } from "@/lib/services/web-push.service";
import type { ReminderEmailSender } from "@/lib/services/reminder.service";
import type { Behavior, Occurrence, PushSubscription, ReminderDelivery } from "@/lib/types/database";

import { storedBehavior, storedExportOccurrence, uuid } from "./helpers/export-row-fixture";

vi.mock("@/lib/db/behaviors.repo", () => ({ getBehaviorById: vi.fn(), getProfileTimezone: vi.fn() }));

vi.mock("@/lib/db/occurrences.repo", () => ({ getOccurrenceById: vi.fn(), listBehaviorOccurrencesFrom: vi.fn() }));

vi.mock("@/lib/db/profiles.repo", () => ({ getProfileSettings: vi.fn() }));

vi.mock("@/lib/db/reminderDeliveries.repo", () => ({
  cancelPendingReminderDeliveryById: vi.fn(),
  cancelPendingReminderDeliveriesForOccurrence: vi.fn(),
  cancelUnclaimedPendingReminderDeliveriesById: vi.fn(),
  claimPendingBrowserPushReminderDelivery: vi.fn(),
  claimPendingEmailReminderDelivery: vi.fn(),
  createMissingReminderDeliveries: vi.fn(),
  listReminderDeliveriesByOccurrenceIds: vi.fn(),
  listDuePendingBrowserPushReminderDeliveries: vi.fn(),
  listDuePendingEmailReminderDeliveries: vi.fn(),
  markReminderDeliveryFailed: vi.fn(),
  markReminderDeliverySent: vi.fn(),
  reactivateCancelledReminderDeliveriesById: vi.fn(),
}));

vi.mock("@/lib/db/pushSubscriptions.repo", () => ({ deactivatePushSubscriptionById: vi.fn(), listActivePushSubscriptionsForUser: vi.fn() }));

vi.mock("@/lib/monitoring/privacy-safe-events", () => ({ reportMonitoringEvent: vi.fn() }));

const NOW = Temporal.Instant.from("2026-06-08T14:00:00Z");
const NOW_STRING = NOW.toString();
const RECLAIM_BEFORE_STRING = NOW.subtract({ minutes: 15 }).toString();
const PLANNING_NOW = Temporal.Instant.from("2026-06-08T11:00:00Z");
const SUPABASE = { kind: "supabase" } as never;

const BASE_DELIVERY: ReminderDelivery = {
  id: "delivery-1",
  user_id: "user-1",
  occurrence_id: "occurrence-1",
  channel: "email",
  scheduled_send_at: "2026-06-08T14:00:00Z",
  sent_at: null,
  processing_started_at: null,
  import_run_id: null,
  imported_intervention_id: null,
  status: "pending",
  error: null,
  created_at: "2026-06-08T00:00:00Z",
  updated_at: "2026-06-08T00:00:00Z",
};

const BASE_BROWSER_DELIVERY: ReminderDelivery = { ...BASE_DELIVERY, id: "browser-delivery-1", channel: "browser_push" };

const BASE_PUSH_SUBSCRIPTION: PushSubscription = {
  id: "push-subscription-1",
  user_id: "user-1",
  endpoint: "https://push.example.com/subscription/1",
  p256dh: "p256dh-key",
  auth: "auth-key",
  user_agent: "Test Browser",
  active: true,
  created_at: "2026-06-08T00:00:00Z",
  updated_at: "2026-06-08T00:00:00Z",
};

const BASE_OCCURRENCE: Occurrence = {
  id: "occurrence-1",
  user_id: "user-1",
  behavior_id: "behavior-1",
  behavior_schedule_slot_id: null,
  behavior_configuration_event_id: null,
  scheduled_for: "2026-06-08T14:00:00Z",
  schedule_kind: "exact",
  schedule_preset: null,
  schedule_range_identity: -1,
  schedule_start_time: "10:00:00",
  schedule_end_time: null,
  local_date: "2026-06-08",
  status: "unresolved",
  completed_at: null,
  status_marked_at: null,
  note: null,
  created_at: "2026-06-08T00:00:00Z",
  updated_at: "2026-06-08T00:00:00Z",
};

const BASE_BEHAVIOR: Behavior = {
  id: "behavior-1",
  user_id: "user-1",
  category_id: null,
  title: "Drink water",
  description: "Morning glass",
  recurrence_rule: { type: "daily", interval: 1 },
  scheduled_time: "10:00:00",
  timezone: "America/New_York",
  browser_reminder_enabled: true,
  email_reminder_enabled: true,
  reminder_offset_minutes: 0,
  active: true,
  archive_notes: [],
  archived_at: null,
  current_configuration_event_id: "configuration-event-1",
  created_at: "2026-06-01T00:00:00Z",
  updated_at: "2026-06-01T00:00:00Z",
};

const STORED_BEHAVIOR = { ...BASE_BEHAVIOR, category: null, schedule_slots: [] };
const claimed = (delivery: ReminderDelivery) => ({ ...delivery, processing_started_at: NOW_STRING });
const counts = (checked: number, sent: number) => ({ checked, claimed: checked, skipped: 0, sent, failed: 0, cancelled: 0 });
const ANY_SIGNAL = { signal: expect.anything() };
const runEmail = (sendEmail: unknown, extra: object = {}) =>
  processDueEmailReminders({ supabase: SUPABASE, now: NOW, sendEmail: sendEmail as ReminderEmailSender, ...extra });
const runPush = (sendBrowserPush: unknown, extra: object = {}) =>
  processDueBrowserPushReminders({ supabase: SUPABASE, now: NOW, sendBrowserPush: sendBrowserPush as BrowserPushReminderSender, ...extra });

/** Arranges one due, claimable delivery per channel for the stored Behavior and Occurrence. */
function arrangeDue() {
  vi.clearAllMocks();
  vi.mocked(markReminderDeliverySent).mockResolvedValue(true);
  vi.mocked(markReminderDeliveryFailed).mockResolvedValue(true);
  vi.mocked(cancelPendingReminderDeliveryById).mockResolvedValue(true);
  vi.mocked(listDuePendingEmailReminderDeliveries).mockResolvedValue([BASE_DELIVERY]);
  vi.mocked(listDuePendingBrowserPushReminderDeliveries).mockResolvedValue([BASE_BROWSER_DELIVERY]);
  vi.mocked(claimPendingEmailReminderDelivery).mockResolvedValue(claimed(BASE_DELIVERY));
  vi.mocked(claimPendingBrowserPushReminderDelivery).mockResolvedValue(claimed(BASE_BROWSER_DELIVERY));
  vi.mocked(getOccurrenceById).mockResolvedValue(BASE_OCCURRENCE);
  vi.mocked(getBehaviorById).mockResolvedValue(STORED_BEHAVIOR);
  vi.mocked(getProfileSettings).mockResolvedValue({ email: "user@example.com", timezone: "America/New_York" });
  vi.mocked(listActivePushSubscriptionsForUser).mockResolvedValue([BASE_PUSH_SUBSCRIPTION]);
}

/** Runs `run` with the named environment variables unset, then restores them. */
async function withoutEnv<T>(keys: string[], run: () => Promise<T>): Promise<T> {
  const original = keys.map((key) => [key, process.env[key]] as const);
  for (const key of keys) delete process.env[key];
  try {
    return await run();
  } finally {
    for (const [key, value] of original) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const SEQUENZY_ENV = ["SEQUENZY_API_KEY", "SEQUENZY_REMINDER_TEMPLATE_SLUG"];

describe("syncReminderDeliveriesForBehavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(listReminderDeliveriesByOccurrenceIds).mockResolvedValue([]);
  });

  const syncOne = (existing: ReminderDelivery[], behavior: Behavior = BASE_BEHAVIOR, now = PLANNING_NOW) => {
    if (existing.length) vi.mocked(listReminderDeliveriesByOccurrenceIds).mockResolvedValue(existing);
    return syncReminderDeliveriesForBehavior(SUPABASE, "user-1", behavior, {
      scheduledFrom: "2026-06-08T00:00:00Z", occurrences: [BASE_OCCURRENCE], now,
    });
  };
  const createdChannels = () => vi.mocked(createMissingReminderDeliveries).mock.calls[0]?.[1].map((delivery) => delivery.channel);

  it("uses provided occurrences instead of re-reading them", async () => {
    await syncOne([]);
    expect(listBehaviorOccurrencesFrom).not.toHaveBeenCalled();
    expect(listReminderDeliveriesByOccurrenceIds).toHaveBeenCalledWith(SUPABASE, "user-1", ["occurrence-1"]);
    expect(createMissingReminderDeliveries).toHaveBeenCalledOnce();
    expect(createdChannels()).toEqual(["browser_push", "email"]);
  });

  it("plans one reminder per enabled child at the same shared time and omits the parent", async () => {
    const parent: Behavior = { ...BASE_BEHAVIOR, id: "parent", routine_schedule: { kind: "parent", times: [] } };
    const child = { ...BASE_BEHAVIOR, parent_behavior_id: parent.id, inherit_parent_schedule: true };
    const second = { ...child, id: "second", browser_reminder_enabled: false };
    await syncReminderDeliveriesForBehaviors(SUPABASE, "user-1", [
      { behavior: parent, occurrences: [{ ...BASE_OCCURRENCE, id: "old-parent-row", behavior_id: parent.id }] },
      { behavior: child, occurrences: [BASE_OCCURRENCE] },
      { behavior: second, occurrences: [{ ...BASE_OCCURRENCE, id: "second-row", behavior_id: second.id }] },
    ], { now: PLANNING_NOW });
    expect(vi.mocked(createMissingReminderDeliveries).mock.calls[0]![1].map((row) => [row.occurrence_id, row.channel])).toEqual([
      [BASE_OCCURRENCE.id, "browser_push"],
      [BASE_OCCURRENCE.id, "email"],
      ["second-row", "email"],
    ]);
  });

  it("batches active reminder creation and inactive cancellation", async () => {
    const inactiveBehavior: Behavior = { ...BASE_BEHAVIOR, id: "behavior-2", active: false };
    const inactiveOccurrence: Occurrence = { ...BASE_OCCURRENCE, id: "occurrence-2", behavior_id: inactiveBehavior.id };
    vi.mocked(listReminderDeliveriesByOccurrenceIds).mockResolvedValue([
      { ...BASE_BROWSER_DELIVERY, id: "inactive-delivery", occurrence_id: inactiveOccurrence.id },
    ]);
    await syncReminderDeliveriesForBehaviors(SUPABASE, "user-1", [
      { behavior: BASE_BEHAVIOR, occurrences: [BASE_OCCURRENCE] },
      { behavior: inactiveBehavior, occurrences: [inactiveOccurrence] },
    ], { now: PLANNING_NOW });

    expect(createMissingReminderDeliveries).toHaveBeenCalledOnce();
    expect(createdChannels()).toEqual(["browser_push", "email"]);
    expect(cancelUnclaimedPendingReminderDeliveriesById).toHaveBeenCalledWith(SUPABASE, "user-1", ["inactive-delivery"]);
  });

  it("revives a cancelled delivery when restore makes it expected again", async () => {
    await syncOne([
      { ...BASE_BROWSER_DELIVERY, id: "cancelled-browser", status: "cancelled" },
      { ...BASE_DELIVERY, id: "cancelled-email", status: "cancelled" },
    ]);
    expect(reactivateCancelledReminderDeliveriesById).toHaveBeenCalledWith(SUPABASE, "user-1", ["cancelled-browser", "cancelled-email"]);
    expect(createMissingReminderDeliveries).toHaveBeenCalledWith(SUPABASE, []);
  });

  it("cancels an obsolete offset and creates the current expected delivery", async () => {
    await syncOne(
      [{ ...BASE_DELIVERY, id: "old-email-offset", scheduled_send_at: "2026-06-08T12:00:00Z" }],
      { ...BASE_BEHAVIOR, browser_reminder_enabled: false, reminder_offset_minutes: 60 },
    );
    expect(cancelUnclaimedPendingReminderDeliveriesById).toHaveBeenCalledWith(SUPABASE, "user-1", ["old-email-offset"]);
    expect(createMissingReminderDeliveries).toHaveBeenCalledWith(SUPABASE, [
      expect.objectContaining({ occurrence_id: "occurrence-1", channel: "email", scheduled_send_at: "2026-06-08T13:00:00Z" }),
    ]);
  });

  it("does not recreate past coverage or cancel a due pending row", async () => {
    await syncOne([
      { ...BASE_BROWSER_DELIVERY, id: "past-cancelled-browser", status: "cancelled" },
      { ...BASE_DELIVERY, id: "due-obsolete-email", scheduled_send_at: "2026-06-08T13:30:00Z" },
    ], { ...BASE_BEHAVIOR, email_reminder_enabled: true }, NOW);
    expect(reactivateCancelledReminderDeliveriesById).toHaveBeenCalledWith(SUPABASE, "user-1", []);
    expect(cancelUnclaimedPendingReminderDeliveriesById).toHaveBeenCalledWith(SUPABASE, "user-1", []);
    expect(createMissingReminderDeliveries).toHaveBeenCalledWith(SUPABASE, []);
  });
});

describe("cancelReminderDeliveriesForResolvedOccurrence", () => {
  beforeEach(() => vi.clearAllMocks());

  it("cancels pending reminder deliveries when an occurrence is resolved", async () => {
    await cancelReminderDeliveriesForResolvedOccurrence(SUPABASE, "user-1", {
      ...BASE_OCCURRENCE, status: "completed", completed_at: NOW_STRING, status_marked_at: NOW_STRING,
    });
    expect(cancelPendingReminderDeliveriesForOccurrence).toHaveBeenCalledWith(SUPABASE, "user-1", "occurrence-1");
  });

  it("leaves pending reminder deliveries alone for unresolved occurrences", async () => {
    await cancelReminderDeliveriesForResolvedOccurrence(SUPABASE, "user-1", BASE_OCCURRENCE);
    expect(cancelPendingReminderDeliveriesForOccurrence).not.toHaveBeenCalled();
  });
});

describe("processDueEmailReminders", () => {
  beforeEach(arrangeDue);

  it("cancels both channels when an active Behavior has ended", async () => {
    vi.mocked(getBehaviorById).mockResolvedValue({ ...STORED_BEHAVIOR, end_on: "2026-06-07" });
    const sendEmail = vi.fn();
    const sendBrowserPush = vi.fn();
    await expect(runEmail(sendEmail, { limit: 1 })).resolves.toMatchObject({ cancelled: 1, sent: 0 });
    await expect(runPush(sendBrowserPush, { limit: 1 })).resolves.toMatchObject({ cancelled: 1, sent: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(sendBrowserPush).not.toHaveBeenCalled();
  });

  it("claims a due email reminder before sending and marks it sent", async () => {
    const sendEmail = vi.fn().mockResolvedValue({ jobId: "job-1" });
    await expect(runEmail(sendEmail, { limit: 2 })).resolves.toEqual(counts(1, 1));

    expect(listDuePendingEmailReminderDeliveries).toHaveBeenCalledWith(SUPABASE, { dueAt: NOW_STRING, reclaimBefore: RECLAIM_BEFORE_STRING, limit: 2 });
    expect(claimPendingEmailReminderDelivery).toHaveBeenCalledWith(SUPABASE, {
      id: "delivery-1", userId: "user-1", dueAt: NOW_STRING, reclaimBefore: RECLAIM_BEFORE_STRING, processingStartedAt: NOW_STRING,
    });
    expect(sendEmail).toHaveBeenCalledWith({
      to: "user@example.com",
      subscriberExternalId: "user-1",
      variables: expect.objectContaining({
        BEHAVIOR_TITLE: "Drink water", OCCURRENCE_ID: "occurrence-1", REMINDER_SCHEDULED_SEND_AT: "2026-06-08T14:00:00Z", SCHEDULED_TIME: "10:00 AM",
      }),
    }, ANY_SIGNAL);
    expect(markReminderDeliverySent).toHaveBeenCalledWith(SUPABASE, { id: "delivery-1", userId: "user-1", processingStartedAt: NOW_STRING, sentAt: NOW_STRING });
    expect(markReminderDeliveryFailed).not.toHaveBeenCalled();
  });

  it("uses the occurrence range label in email variables", async () => {
    vi.mocked(getOccurrenceById).mockResolvedValue({
      ...BASE_OCCURRENCE, scheduled_for: "2026-06-08T10:00:00Z", schedule_kind: "range", schedule_preset: "morning",
      schedule_start_time: "06:00:00", schedule_end_time: "12:00:00",
    });
    const due = { ...BASE_DELIVERY, scheduled_send_at: "2026-06-08T10:00:00Z" };
    vi.mocked(listDuePendingEmailReminderDeliveries).mockResolvedValue([due]);
    vi.mocked(claimPendingEmailReminderDelivery).mockResolvedValue(claimed(due));
    const sendEmail = vi.fn().mockResolvedValue({ jobId: "job-1" });

    await runEmail(sendEmail);
    expect(sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ variables: expect.objectContaining({ SCHEDULED_TIME: "Morning (6:00 AM-Noon)" }) }),
      ANY_SIGNAL,
    );
  });

  it("skips a delivery already claimed by another process", async () => {
    vi.mocked(claimPendingEmailReminderDelivery).mockResolvedValue(null);
    const sendEmail = vi.fn();
    await expect(runEmail(sendEmail)).resolves.toMatchObject({ checked: 1, claimed: 0, skipped: 1, sent: 0 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(markReminderDeliverySent).not.toHaveBeenCalled();
  });

  it("cancels stale pending email deliveries when the offset no longer matches", async () => {
    vi.mocked(getBehaviorById).mockResolvedValue({ ...STORED_BEHAVIOR, reminder_offset_minutes: 60 });
    const sendEmail = vi.fn();
    await expect(runEmail(sendEmail)).resolves.toMatchObject({ sent: 0, failed: 0, cancelled: 1 });
    expect(sendEmail).not.toHaveBeenCalled();
    expect(cancelPendingReminderDeliveryById).toHaveBeenCalledWith(SUPABASE, { id: "delivery-1", userId: "user-1", processingStartedAt: NOW_STRING });
  });

  it("logs provider failures on the delivery", async () => {
    await expect(runEmail(vi.fn().mockRejectedValue(new Error("Template disabled")))).resolves.toMatchObject({ sent: 0, failed: 1, cancelled: 0 });
    expect(markReminderDeliveryFailed).toHaveBeenCalledWith(SUPABASE, { id: "delivery-1", userId: "user-1", processingStartedAt: NOW_STRING, error: "Template disabled" });
    expect(markReminderDeliverySent).not.toHaveBeenCalled();
  });

  it("reclaims one stale claim exactly once across concurrent workers", async () => {
    const staleDelivery = { ...BASE_DELIVERY, processing_started_at: "2026-06-08T13:44:59Z" };
    vi.mocked(listDuePendingEmailReminderDeliveries).mockResolvedValue([staleDelivery]);
    let claimWon = false;
    vi.mocked(claimPendingEmailReminderDelivery).mockImplementation(async () => {
      if (claimWon) return null;
      claimWon = true;
      return claimed(staleDelivery);
    });
    const sendEmail = vi.fn().mockResolvedValue({ jobId: "job-1" });

    const results = await Promise.all([runEmail(sendEmail), runEmail(sendEmail)]);
    expect(results.reduce((sum, result) => sum + result.sent, 0)).toBe(1);
    expect(results.reduce((sum, result) => sum + result.skipped, 0)).toBe(1);
    expect(sendEmail).toHaveBeenCalledOnce();
    expect(reportMonitoringEvent).toHaveBeenCalledWith({
      name: "reminder_delivery_claim_reclaimed", severity: "warning", context: { channel: "email", retry: true },
    });
  });

  it("leaves a mid-send cancellation cancelled instead of marking it sent", async () => {
    vi.mocked(markReminderDeliverySent).mockResolvedValue(false);
    await expect(runEmail(vi.fn().mockResolvedValue({ jobId: "job-1" }))).resolves.toMatchObject({ sent: 0, failed: 0, cancelled: 1 });
    expect(markReminderDeliveryFailed).not.toHaveBeenCalled();
    expect(reportMonitoringEvent).toHaveBeenCalledWith({
      name: "reminder_delivery_cancelled_mid_send", severity: "warning", context: { channel: "email" },
    });
  });
});

describe("processDueBrowserPushReminders", () => {
  beforeEach(arrangeDue);

  it("claims a due browser push reminder before sending and marks it sent", async () => {
    const sendBrowserPush = vi.fn().mockResolvedValue(undefined);
    await expect(runPush(sendBrowserPush, { limit: 2 })).resolves.toEqual(counts(1, 1));

    expect(listDuePendingBrowserPushReminderDeliveries).toHaveBeenCalledWith(SUPABASE, { dueAt: NOW_STRING, reclaimBefore: RECLAIM_BEFORE_STRING, limit: 2 });
    expect(claimPendingBrowserPushReminderDelivery).toHaveBeenCalledWith(SUPABASE, {
      id: "browser-delivery-1", userId: "user-1", dueAt: NOW_STRING, reclaimBefore: RECLAIM_BEFORE_STRING, processingStartedAt: NOW_STRING,
    });
    expect(sendBrowserPush).toHaveBeenCalledWith({
      endpoint: "https://push.example.com/subscription/1",
      p256dh: "p256dh-key",
      auth: "auth-key",
      payload: {
        title: "Drink water",
        body: "Scheduled for 10:00 AM.",
        tag: "cadence-reminder-occurrence-1",
        url: "/timeline",
        icon: "/icons/cadence-notification-icon.png",
        badge: "/icons/cadence-notification-badge.png",
      },
    }, ANY_SIGNAL);
    expect(markReminderDeliverySent).toHaveBeenCalledWith(SUPABASE, { id: "browser-delivery-1", userId: "user-1", processingStartedAt: NOW_STRING, sentAt: NOW_STRING });
    expect(markReminderDeliveryFailed).not.toHaveBeenCalled();
  });

  it("sends to at most 20 subscriptions with four concurrent provider calls", async () => {
    vi.mocked(listActivePushSubscriptionsForUser).mockResolvedValue(Array.from({ length: 25 }, (_, index) => ({
      ...BASE_PUSH_SUBSCRIPTION, id: `push-subscription-${index + 1}`, endpoint: `https://push.example.com/subscription/${index + 1}`,
    })));
    let activeCalls = 0;
    let maximumActiveCalls = 0;
    let releaseCalls!: () => void;
    const callGate = new Promise<void>((resolve) => { releaseCalls = resolve; });
    const sendBrowserPush = vi.fn(async () => {
      activeCalls += 1;
      maximumActiveCalls = Math.max(maximumActiveCalls, activeCalls);
      await callGate;
      activeCalls -= 1;
    });

    const processing = runPush(sendBrowserPush);
    await vi.waitFor(() => expect(sendBrowserPush).toHaveBeenCalledTimes(4));
    expect(maximumActiveCalls).toBe(4);
    releaseCalls();
    await expect(processing).resolves.toMatchObject({ sent: 1, failed: 0 });
    expect(sendBrowserPush).toHaveBeenCalledTimes(20);
    expect(maximumActiveCalls).toBe(4);
  });

  it("fails a browser push reminder when there is no active subscription", async () => {
    vi.mocked(listActivePushSubscriptionsForUser).mockResolvedValue([]);
    const sendBrowserPush = vi.fn();
    await expect(runPush(sendBrowserPush)).resolves.toMatchObject({ sent: 0, failed: 1, cancelled: 0 });
    expect(sendBrowserPush).not.toHaveBeenCalled();
    expect(markReminderDeliveryFailed).toHaveBeenCalledWith(SUPABASE, {
      id: "browser-delivery-1", userId: "user-1", processingStartedAt: NOW_STRING, error: "No active browser push subscription is available.",
    });
  });

  it("deactivates expired browser push subscriptions", async () => {
    const sendBrowserPush = vi.fn().mockRejectedValue(new BrowserPushSubscriptionExpiredError("Gone"));
    await expect(runPush(sendBrowserPush)).resolves.toMatchObject({ sent: 0, failed: 1, cancelled: 0 });
    expect(deactivatePushSubscriptionById).toHaveBeenCalledWith(SUPABASE, { userId: "user-1", subscriptionId: "push-subscription-1" });
    expect(markReminderDeliveryFailed).toHaveBeenCalledWith(SUPABASE, { id: "browser-delivery-1", userId: "user-1", processingStartedAt: NOW_STRING, error: "Gone" });
  });

  it("logs missing VAPID configuration on claimed browser push deliveries", async () => {
    await withoutEnv(["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY"], () =>
      expect(processDueBrowserPushReminders({ supabase: SUPABASE, now: NOW })).resolves.toMatchObject({ checked: 1, claimed: 1, skipped: 0, failed: 1 }));
    expect(markReminderDeliveryFailed).toHaveBeenCalledWith(SUPABASE, {
      id: "browser-delivery-1", userId: "user-1", processingStartedAt: NOW_STRING, error: "Browser push sending is not configured.",
    });
  });
});

describe.each([
  {
    channel: "email",
    delivery: BASE_DELIVERY,
    list: listDuePendingEmailReminderDeliveries,
    claim: claimPendingEmailReminderDelivery,
    run: runEmail,
    breaker: { CADENCE_DISABLE_EMAIL_SENDS: "1", CADENCE_LAUNCH_BREAKER_REASON_CODE: "provider_incident" },
    disabled: { email_reminder_enabled: false },
    accepted: { jobId: "job-1" },
  },
  {
    channel: "browser push",
    delivery: BASE_BROWSER_DELIVERY,
    list: listDuePendingBrowserPushReminderDeliveries,
    claim: claimPendingBrowserPushReminderDelivery,
    run: runPush,
    breaker: { CADENCE_DISABLE_BROWSER_PUSH_SENDS: "1", CADENCE_LAUNCH_BREAKER_REASON_CODE: "cost_surge" },
    disabled: { browser_reminder_enabled: false },
    accepted: undefined,
  },
])("$channel reminder processing", ({ delivery, list, claim, run, breaker, disabled, accepted }) => {
  beforeEach(arrangeDue);

  it("leaves due rows unclaimed when sends are disabled", async () => {
    const send = vi.fn();
    await expect(run(send, { circuitBreakerEnvironment: breaker })).resolves.toEqual(counts(0, 0));
    expect(list).not.toHaveBeenCalled();
    expect(claim).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("treats Supabase +00:00 timestamps as the current expected delivery", async () => {
    const offset = { ...delivery, scheduled_send_at: "2026-06-08T14:00:00+00:00" };
    vi.mocked(list).mockResolvedValue([offset]);
    vi.mocked(claim).mockResolvedValue(claimed(offset));
    const send = vi.fn().mockResolvedValue(accepted);
    await expect(run(send)).resolves.toMatchObject({ sent: 1, cancelled: 0 });
    expect(send).toHaveBeenCalledTimes(1);
    expect(cancelPendingReminderDeliveryById).not.toHaveBeenCalled();
  });

  it("cancels stale pending deliveries when the channel is disabled", async () => {
    vi.mocked(getBehaviorById).mockResolvedValue({ ...STORED_BEHAVIOR, ...disabled });
    const send = vi.fn();
    await expect(run(send)).resolves.toMatchObject({ sent: 0, failed: 0, cancelled: 1 });
    expect(send).not.toHaveBeenCalled();
    expect(cancelPendingReminderDeliveryById).toHaveBeenCalledWith(SUPABASE, { id: delivery.id, userId: "user-1", processingStartedAt: NOW_STRING });
  });

  it("fails a hung provider call through the delivery failure path", async () => {
    const send = vi.fn(() => new Promise<never>(() => undefined));
    await expect(run(send, { providerTimeoutMs: 5 })).resolves.toMatchObject({ sent: 0, failed: 1, cancelled: 0 });
    expect(markReminderDeliveryFailed).toHaveBeenCalledWith(SUPABASE, expect.objectContaining({ id: delivery.id, processingStartedAt: NOW_STRING, error: expect.stringMatching(/timed out/i) }));
  });

  it("counts a stale-claim failure or cancellation as skipped instead of overwriting a sent or cancelled delivery (Ticket 429)", async () => {
    vi.mocked(markReminderDeliveryFailed).mockResolvedValueOnce(false);
    const send = vi.fn().mockRejectedValue(new Error("late provider failure"));
    await expect(run(send)).resolves.toMatchObject({ claimed: 1, skipped: 1, sent: 0, failed: 0, cancelled: 0 });
    expect(markReminderDeliveryFailed).toHaveBeenCalledWith(SUPABASE, expect.objectContaining({ id: delivery.id, processingStartedAt: NOW_STRING }));

    vi.mocked(getBehaviorById).mockResolvedValueOnce({ ...STORED_BEHAVIOR, ...disabled });
    vi.mocked(cancelPendingReminderDeliveryById).mockResolvedValueOnce(false);
    await expect(run(vi.fn())).resolves.toMatchObject({ claimed: 1, skipped: 1, sent: 0, failed: 0, cancelled: 0 });
    expect(cancelPendingReminderDeliveryById).toHaveBeenCalledWith(SUPABASE, { id: delivery.id, userId: "user-1", processingStartedAt: NOW_STRING });
  });
});

describe("processDueReminders", () => {
  beforeEach(arrangeDue);

  it("processes due email and browser push deliveries in one run", async () => {
    const sendEmail = vi.fn().mockResolvedValue({ jobId: "job-1" });
    const sendBrowserPush = vi.fn().mockResolvedValue(undefined);
    await expect(processDueReminders({ supabase: SUPABASE, now: NOW, sendEmail, sendBrowserPush })).resolves.toEqual(counts(2, 2));
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(sendBrowserPush).toHaveBeenCalledTimes(1);
    expect(markReminderDeliverySent).toHaveBeenCalledTimes(2);
  });

  it("processes browser push without Sequenzy configuration when no email is due", async () => {
    vi.mocked(listDuePendingEmailReminderDeliveries).mockResolvedValue([]);
    const sendBrowserPush = vi.fn().mockResolvedValue(undefined);
    await withoutEnv(SEQUENZY_ENV, () =>
      expect(processDueReminders({ supabase: SUPABASE, now: NOW, sendBrowserPush })).resolves.toMatchObject({ checked: 1, claimed: 1, sent: 1, failed: 0 }));
    expect(sendBrowserPush).toHaveBeenCalledOnce();
    expect(markReminderDeliveryFailed).not.toHaveBeenCalled();
  });

  it("fails due email configuration while browser push continues", async () => {
    const sendBrowserPush = vi.fn().mockResolvedValue(undefined);
    await withoutEnv(SEQUENZY_ENV, () =>
      expect(processDueReminders({ supabase: SUPABASE, now: NOW, sendBrowserPush })).resolves.toMatchObject({ checked: 2, claimed: 2, sent: 1, failed: 1 }));
    expect(sendBrowserPush).toHaveBeenCalledOnce();
    expect(markReminderDeliveryFailed).toHaveBeenCalledWith(
      SUPABASE,
      expect.objectContaining({ id: "delivery-1", error: "Missing SEQUENZY_API_KEY for email reminder sending." }),
    );
  });
});

describe("routine reminders at send time", () => {
  const ROUTINE_SEND_AT = "2026-06-08T13:30:00Z";
  const STEP = { ...STORED_BEHAVIOR, parent_behavior_id: "parent-1", inherit_parent_schedule: true, reminder_offset_minutes: 30 };

  function arrange(step: Behavior | null) {
    const email = claimed({ ...BASE_DELIVERY, scheduled_send_at: ROUTINE_SEND_AT });
    const push = claimed({ ...BASE_BROWSER_DELIVERY, scheduled_send_at: ROUTINE_SEND_AT });
    vi.mocked(listDuePendingEmailReminderDeliveries).mockResolvedValue([email]);
    vi.mocked(claimPendingEmailReminderDelivery).mockResolvedValue(email);
    vi.mocked(listDuePendingBrowserPushReminderDeliveries).mockResolvedValue([push]);
    vi.mocked(claimPendingBrowserPushReminderDelivery).mockResolvedValue(push);
    vi.mocked(getBehaviorById).mockImplementation(async (_supabase, _userId, behaviorId) =>
      step && behaviorId === step.id ? { ...step, category: null, schedule_slots: [] } : null,
    );
  }

  async function processBoth() {
    const sendEmail = vi.fn().mockResolvedValue({ jobId: "job-1" });
    const sendBrowserPush = vi.fn().mockResolvedValue(undefined);
    return { email: await runEmail(sendEmail, { limit: 1 }), push: await runPush(sendBrowserPush, { limit: 1 }), sendEmail, sendBrowserPush };
  }

  beforeEach(arrangeDue);

  it("sends both channels from the inheriting step’s own reminder settings", async () => {
    arrange(STEP);
    const result = await processBoth();
    expect(result.email).toMatchObject({ sent: 1, cancelled: 0 });
    expect(result.push).toMatchObject({ sent: 1, cancelled: 0 });
    expect(result.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ variables: expect.objectContaining({ BEHAVIOR_TITLE: "Drink water", REMINDER_SCHEDULED_SEND_AT: ROUTINE_SEND_AT }) }),
      ANY_SIGNAL,
    );
    expect(result.sendBrowserPush).toHaveBeenCalledWith(expect.objectContaining({ payload: expect.objectContaining({ title: "Drink water" }) }), ANY_SIGNAL);
    expect(getBehaviorById).not.toHaveBeenCalledWith(SUPABASE, "user-1", "parent-1");
    expect(cancelPendingReminderDeliveryById).not.toHaveBeenCalled();
  });

  it.each([
    ["the step disables reminders", { ...STEP, browser_reminder_enabled: false, email_reminder_enabled: false }],
    ["the step changes its offset", { ...STEP, reminder_offset_minutes: 60 }],
    ["the step is archived", { ...STEP, active: false, archived_at: "2026-06-07T00:00:00Z" }],
    ["the step has ended", { ...STEP, end_on: "2026-06-07" }],
    ["the Behavior became an empty parent", { ...BASE_BEHAVIOR, routine_schedule: { kind: "parent", times: [] as string[] } }],
    ["the step is missing", null],
  ] as const)("cancels both channels when %s", async (_case, step) => {
    arrange(step);
    const result = await processBoth();
    expect(result.email).toMatchObject({ sent: 0, cancelled: 1 });
    expect(result.push).toMatchObject({ sent: 0, cancelled: 1 });
    expect(result.sendEmail).not.toHaveBeenCalled();
    expect(result.sendBrowserPush).not.toHaveBeenCalled();
  });
});

// Correctness-audit regressions: hosted reminder delivery and Mac reminder planning.
describe("reminder correctness audit", () => {
  const supabase = {} as AppSupabaseClient;
  const now = Temporal.Instant.from("2026-05-01T20:00:00Z");
  const behavior = { ...storedBehavior(), archive_notes: [], scheduled_time: "14:00", email_reminder_enabled: true };
  const occurrence = {
    ...storedExportOccurrence(),
    user_id: behavior.user_id,
    schedule_range_identity: -1,
    scheduled_for: "2026-05-01T18:00:00Z",
    schedule_start_time: "14:00",
    effective_start_at: now.toString(),
    effective_end_at: now.add({ minutes: 15 }).toString(),
  };
  const stamps = { created_at: behavior.created_at, updated_at: behavior.updated_at };
  const delivery: ReminderDelivery = {
    ...BASE_BROWSER_DELIVERY, ...stamps, id: uuid(1), user_id: behavior.user_id, occurrence_id: occurrence.id, scheduled_send_at: now.toString(),
  };
  const subscription = (id: string): PushSubscription => ({
    ...BASE_PUSH_SUBSCRIPTION, ...stamps, id, user_id: behavior.user_id, endpoint: `https://push.example/${id}`, user_agent: null, p256dh: "key", auth: "auth",
  });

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
    vi.mocked(markReminderDeliveryFailed).mockResolvedValue(true);
    vi.mocked(cancelPendingReminderDeliveryById).mockResolvedValue(true);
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
    expect({ emailTime: sendEmail.mock.calls[0]?.[0].variables.SCHEDULED_TIME, pushBody: sendBrowserPush.mock.calls[0]?.[0].payload.body }).toEqual({
      emailTime: "4:00 PM",
      pushBody: "Scheduled for 4:00 PM.",
    });
  });

  it("skips an expired leave reminder when reading the subscriptions crosses departure", async () => {
    const expiresAt = now.add({ seconds: 1 });
    let clock = now;
    vi.mocked(listActivePushSubscriptionsForUser).mockImplementation(async () => {
      clock = expiresAt;
      return [subscription("current")];
    });
    const send = vi.fn<BrowserPushReminderSender>().mockResolvedValue(undefined);
    const deliver = createLeaveReminderWebPushDelivery({ now: () => new Date(clock.epochMilliseconds), sendBrowserPush: send });

    const result = await deliver(
      { userId: behavior.user_id, client: supabase, tokenExpiresAt: new Date(now.add({ minutes: 5 }).epochMilliseconds) },
      {
        kind: "reminder", tripDigest: "a".repeat(64), localDate: "2026-05-01", leaveAt: expiresAt.toString(), expiresAt: expiresAt.toString(),
        startAt: "2026-05-01T20:30:00Z", arriveAt: "2026-05-01T20:25:00Z", mode: "walking", travelMinutes: 25, origin: { kind: "home" }, title: "Walk",
      },
    );
    expect({ attempts: send.mock.calls.length, result }).toEqual({ attempts: 0, result: { status: "failed", error: "delivery_failed" } });
  });

  it("schedules Mac reminders with each inheriting step's own offset and preference", () => {
    const parent = { ...behavior, reminder_offset_minutes: 10 };
    const steps = [0, 1, 2].map((order) => ({
      ...behavior, id: uuid(10 + order), parent_behavior_id: parent.id, sub_behavior_sort_order: order,
      inherit_parent_schedule: true, reminder_offset_minutes: order * 5, browser_reminder_enabled: order !== 2,
    }));
    const occurrences = steps.map((step, i) => ({ ...occurrence, id: uuid(20 + i), behavior_id: step.id, effective_start_at: null, effective_end_at: null }));

    const requests = planNativeReminderRequests({
      behaviors: [parent, ...steps],
      occurrences,
      now: Temporal.Instant.from("2026-05-01T17:00:00Z"),
      targetThrough: now,
    });
    expect(requests.map(({ id, fireAt }) => ({ id, fireAt }))).toEqual([
      { id: `cadence.local.${occurrences[1]!.id}`, fireAt: "2026-05-01T17:55:00Z" },
      { id: `cadence.local.${occurrences[0]!.id}`, fireAt: "2026-05-01T18:00:00Z" },
    ]);
  });

  it("words Mac reminder bodies with a host clock-time formatter when one is passed (Ticket 401)", () => {
    const input = { behaviors: [behavior], occurrences: [occurrence], now: Temporal.Instant.from("2026-05-01T17:00:00Z"), targetThrough: now };
    const twentyFourHour = ({ hour, minute }: { hour: number; minute: number }) =>
      `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
    const [english] = planNativeReminderRequests(input);
    const [hosted] = planNativeReminderRequests({ ...input, formatClockTime: twentyFourHour });
    const start = occurrence.schedule_start_time;
    expect(english!.body).toContain(formatClockTimeLabel(start));
    expect(hosted).toEqual({ ...english, body: english!.body.replace(formatClockTimeLabel(start), formatClockTimeLabel(start, twentyFourHour)) });
    expect(hosted!.body).toMatch(/\b\d{2}:\d{2}\b/);
  });
});
