import { renderToStaticMarkup } from "./helpers/render-with-refresh";

import { describe, expect, it, vi } from "vitest";

import { focusAccountDeletedNotice } from "../app/(auth)/login/AccountDeletedNotice";
import { focusSignedOutNotice } from "../app/(auth)/login/SignedOutNotice";
import LoginPage from "../app/(auth)/login/page";
import { ReminderEditor } from "../components/behaviors/ReminderEditor";
import { BehaviorActionResultAnnouncement } from "../components/behaviors/BehaviorList";
import { BehaviorLogImportPanel } from "../components/export/BehaviorLogImportPanel";
import { BehaviorLogRestorePanel } from "../components/export/BehaviorLogRestorePanel";
import { inspectFirstRunNotificationSubscriptionStatus } from "../components/onboarding/FirstRunOnboardingPanel";
import { AccountDeletionPanel, isAccountDeletionReady, type DeleteAccountAction } from "../components/settings/AccountDeletionPanel";
import {
  enableBrowserNotificationsOnDevice,
  inspectBrowserNotificationState,
  notificationMessageSemantics,
  resolveNotificationPanelAction,
} from "../components/settings/NotificationPermissionPanel";
import { TrustAndLegalPanel } from "../components/settings/SettingsPanels";
import { TimezoneControl, TimezonePanel, type TimezoneUpdateAction } from "../components/settings/TimezonePanel";
import { formatUserDateTime } from "../lib/ui/date-time";

const timezoneAction: TimezoneUpdateAction = async (state) => state;
const deleteAccountAction: DeleteAccountAction = async (state) => state;
const UNABLE_TO_DELETE = "Unable to delete this account. Your account and session are unchanged. Try again.";

describe("Settings interaction controls", () => {
  it("renders the timezone selector, its save interaction and a separate page anchor", () => {
    const html = renderToStaticMarkup(<TimezonePanel currentTimezone="America/New_York" updateTimezoneAction={timezoneAction} />);
    for (const text of ['name="timezone"', "grid-cols-1", "min-w-0 w-full", ">Save timezone</button>"]) expect(html).toContain(text);
    expect(html.match(/id="timezone"/g)).toHaveLength(1);
    expect(html).toContain('for="timezone-select"');
    expect(html).toContain('id="timezone-select"');
    expect(html).not.toContain("Browser timezone");
    expect(html).not.toContain("datalist");
    expect(html).toContain("Saving moves active Behavior schedules and future Unresolved Occurrences to this timezone.");
    expect(html).toContain("Past Occurrences and ones you have marked stay as they are.");
    // Ticket 309: the option reads as a place; its value stays the IANA name.
    expect(html).toMatch(/<option value="America\/New_York"[^>]*>New York<\/option>/);
  });

  it.each([[false, "select"], [true, "input"]] as const)("keeps the timezone control (text input %s) within its grid track", (useTextInput, tag) => {
    const html = renderToStaticMarkup(
      <TimezoneControl onValueChange={() => undefined} options={["America/New_York"]} useTextInput={useTextInput} value="America/New_York" />,
    );
    expect(html).toMatch(new RegExp(`<${tag}[^>]*class="[^"]*min-w-0 w-full[^"]*"`));
  });

  it("renders separate Trust, Privacy, and Terms destinations", () => {
    const html = renderToStaticMarkup(<TrustAndLegalPanel />);
    for (const href of ["/trust", "/privacy", "/terms"]) expect(html).toContain(`href="${href}"`);
  });

  it("renders every account-deletion gate and the Export prerequisite", () => {
    const html = renderToStaticMarkup(<AccountDeletionPanel confirmationLabel="person@example.test" deleteAccountAction={deleteAccountAction} />);
    for (const text of ['href="#export-data"', ">Export data</a>", 'name="confirm_export"', "I downloaded an export or do not need one.",
      'name="confirmation"', "Type person@example.test to confirm", ">Delete account</button>", "disabled",
      "Delete account turns on after you check the box and type the confirmation."]) expect(html).toContain(text);
  });

  it.each([
    [false, "DELETE", false],
    [true, "delete", false],
    [true, " DELETE ", true],
  ])("mirrors account deletion gates before submit (export %s, typed %j)", (exportAcknowledged, confirmation, ready) => {
    expect(isAccountDeletionReady({ exportAcknowledged, confirmation, confirmationLabel: "DELETE" })).toBe(ready);
  });

  it("announces behavior lifecycle and account-deletion results once with the matching urgency", () => {
    const successHtml = renderToStaticMarkup(<BehaviorActionResultAnnouncement result={{ status: "success", message: "Behavior restored." }} />);
    const failureHtml = renderToStaticMarkup(<BehaviorActionResultAnnouncement result={{ status: "error", message: "Behavior could not be archived." }} />);
    const deletionHtml = renderToStaticMarkup(
      <AccountDeletionPanel confirmationLabel="DELETE" deleteAccountAction={deleteAccountAction} initialState={{ status: "error", message: UNABLE_TO_DELETE }} />,
    );
    expect(successHtml.match(/role="status"/g)).toHaveLength(1);
    expect(successHtml).toContain('aria-live="polite"');
    expect(failureHtml.match(/role="alert"/g)).toHaveLength(1);
    expect(failureHtml).toContain('aria-live="assertive"');
    expect(deletionHtml.match(/role="alert"/g)).toHaveLength(1);
    expect(deletionHtml).toContain(UNABLE_TO_DELETE);
  });

  it.each([
    ["account-deleted", focusAccountDeletedNotice, { account_deleted: "1" }, "Account deleted\\."],
    ["signed-out", focusSignedOutNotice, { signedout: "1" }, "Signed out\\."],
  ] as const)("focuses and announces the %s login status", async (_name, focusNotice, searchParams, text) => {
    const focus = vi.fn();
    focusNotice({ focus });
    expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve(searchParams) }));
    const message = html.match(new RegExp(`<p[^>]*role="status"[^>]*>${text}</p>`))?.[0];
    for (const text of ['aria-live="polite"', 'aria-atomic="true"', 'tabindex="-1"']) expect(message).toContain(text);
    expect(message).not.toContain("autofocus");
  });

  it("announces only a sanitized signed-out parameter", async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ signedout: ["1"] }) }));
    expect(html).not.toContain("Signed out.");
  });

  it("settles a failed notification inspection into a retryable device state", async () => {
    const offline = async () => { throw new Error("network unavailable"); };
    await expect(inspectBrowserNotificationState("public-key", {
      getSupport: () => ({ supported: true }), readPermission: () => "granted", readSubscriptionStatus: offline,
    })).resolves.toEqual({
      support: { supported: true },
      permission: "granted",
      subscriptionStatus: "missing",
      errorMessage: "Cadence could not check notifications on this device. Choose Refresh this device to try again.",
    });
    await expect(inspectFirstRunNotificationSubscriptionStatus({ supported: true }, "public-key", offline)).resolves.toBe("missing");
    const panel = (permission: "denied" | "default") =>
      resolveNotificationPanelAction({ support: { supported: true }, permission, notificationsEnabled: false, inspectionFailed: false });
    expect(panel("denied")).toEqual({ showAction: true, permissionBlocked: true, label: "Refresh this device" });
    expect(panel("default").label).toBe("Enable notifications on this device");
  });

  it("uses alert semantics for every failed notification-enable outcome", async () => {
    const requestPermission = vi.fn(async () => "default" as const);
    const registerSubscription = vi.fn(async () => undefined);
    const enable = (permission: "unavailable" | "denied" | "default" | "granted") => enableBrowserNotificationsOnDevice("public-key", {
      getSupport: () => (permission === "unavailable" ? { supported: false, reason: "push_unavailable" } : { supported: true }),
      readPermission: () => permission,
      requestPermission,
      registerSubscription,
    });
    const [unsupported, denied, notGranted, enabled] = [await enable("unavailable"), await enable("denied"), await enable("default"), await enable("granted")];
    for (const result of [unsupported, denied, notGranted]) {
      expect(result.saveState).toBe("error");
      expect(notificationMessageSemantics(result.saveState)).toEqual({ role: "alert", ariaLive: "assertive" });
    }
    expect(unsupported.message).toBe("Notifications are not supported on this device.");
    expect(denied.message).toBe("Notifications are still blocked in this browser.");
    expect(notGranted.message).toBe("Notifications are still off. Choose Enable notifications on this device to try again.");
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(registerSubscription).toHaveBeenCalledTimes(1);
    expect(enabled).toMatchObject({ permission: "granted", subscriptionStatus: "saved", saveState: "saved", message: "Notifications are enabled on this device." });
    expect(notificationMessageSemantics(enabled.saveState).role).toBe("status");
    expect(notificationMessageSemantics("idle").role).toBe("status");
  });

  it("separates behavior reminder intent from device notification readiness", () => {
    const html = renderToStaticMarkup(<ReminderEditor browserReminderEnabled emailReminderEnabled={false} reminderOffsetMinutes={0} />);
    for (const text of ["Browser reminders use devices", "enabled in Settings", "behavior is still tracked",
      'name="browser_reminder"', 'name="email_reminder"', 'name="reminder_offset"', "<select"]) expect(html).toContain(text);
  });
});

describe("Profile timezone in dates (Ticket 090)", () => {
  it("formats fixed instants identically across ambient zones", () => {
    const originalTimezone = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const serverText = formatUserDateTime("2026-08-06T00:30:00Z", "America/New_York");
      process.env.TZ = "America/Los_Angeles";
      const browserText = formatUserDateTime("2026-08-06T00:30:00Z", "America/New_York");
      expect(browserText).toBe(serverText);
      expect(browserText).toContain("Aug 5, 2026");
    } finally {
      if (originalTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = originalTimezone;
    }
  });

  it("passes the profile timezone through both Export history panels", () => {
    const at = "2026-08-06T00:30:00Z";
    const importHtml = renderToStaticMarkup(
      <BehaviorLogImportPanel action={async (state) => state} timezone="America/New_York"
        recentRuns={[{ id: "import-run", import_mode: "merge_preview", status: "previewed", started_at: at, completed_at: null, failure_message: null }]} />,
    );
    const restoreHtml = renderToStaticMarkup(
      <BehaviorLogRestorePanel action={async (state) => state} timezone="America/New_York"
        recentRuns={[{ id: "restore-run", mode: "restore_preview", status: "previewed", startedAt: at, completedAt: null, failureMessage: null }]} />,
    );
    for (const html of [importHtml, restoreHtml]) {
      expect(html).toContain("Aug 5, 2026");
      expect(html).not.toContain("Aug 6, 2026");
    }
  });
});
