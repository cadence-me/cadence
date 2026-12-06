import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  SettingsScreen,
  type NativeSettingsCoverage,
  type SettingsScreenProps,
} from "../apps/desktop/src/settings-screen";
import { DesktopOnboardingGuide } from "../apps/desktop/src/onboarding-guide";
import { LocalDatabaseSection } from "../apps/desktop/src/local-database-controls";
import { ConnectorLibrary, ConnectorUnavailable, connectorUnavailableReason } from "@/components/settings/ConnectorLibrary";
import { DesktopApp } from "../apps/desktop/src/desktop-app";
import { parseBehaviorReviewHref } from "../apps/desktop/src/behaviors-screen";
import { ReminderEditor } from "../components/behaviors/ReminderEditor";
import { DesktopUpdateSection } from "../apps/desktop/src/desktop-update-panel";
import type { DesktopUpdateState } from "../apps/desktop/src/desktop-updater";
import { shouldRetryAccountSync, syncFailureStatus } from "../apps/desktop/src/sync-engine";
import { desktopAccountSectionState, type DesktopAccountSectionInput } from "../apps/desktop/src/account/account-section-state";
import { AccountConflictReview, AccountDisconnectPanel, AccountSyncPanel } from "../apps/desktop/src/account/account-panel";

const complete: NativeSettingsCoverage = {
  status: "complete",
  scheduledThrough: "2026-09-29T15:00:00Z",
  targetThrough: "2026-09-29T15:00:00Z",
  checkedAt: "2026-08-30T15:00:00Z",
  firstUnscheduledAt: null,
  expectedCount: 120,
  scheduledCount: 120,
  missingIds: [],
};

function settings(overrides: Partial<SettingsScreenProps> = {}) {
  const props: SettingsScreenProps = {
    currentTimezone: "America/New_York",
    accountConnected: false,
    updateTimezoneAction: async (state) => state,
    permission: "authorized",
    coverage: complete,
    busy: false,
    onRequestPermission: vi.fn(),
    onReconcile: vi.fn(),
    onShowOnboarding: vi.fn(),
    ...overrides,
  };
  return { props, html: renderToStaticMarkup(<SettingsScreen {...props} />) };
}

describe("native Settings coverage", () => {
  it("shows actual verified counts and through dates without capping them", () => {
    const { props, html } = settings();
    expect(html).toContain(
      "Every reminder for the next 30 days is scheduled.",
    );
    expect(html).toContain("2026-09-29T15:00:00Z");
    expect(html).toContain("2026-08-30T15:00:00Z");
    expect(html.match(/>120<\/dd>/g)).toHaveLength(2);
    expect(html).toContain("Save timezone");
    expect(html).toContain("Show setup guide");
    expect(props.onRequestPermission).not.toHaveBeenCalled();
    expect(props.onReconcile).not.toHaveBeenCalled();
  });

  it("shows the shorter contiguous horizon separately from later retained requests", () => {
    const { html } = settings({
      coverage: {
        ...complete,
        status: "limited",
        scheduledThrough: "2026-09-01T15:00:00Z",
        firstUnscheduledAt: "2026-09-02T15:00:00Z",
        scheduledCount: 73,
        missingIds: ["gap"],
      },
    });
    expect(html).toContain("macOS kept fewer reminders than Cadence scheduled.");
    expect(html).toContain("2026-09-01T15:00:00Z");
    expect(html).toContain("2026-09-02T15:00:00Z");
    expect(html).toContain("2026-09-29T15:00:00Z");
    expect(html).toContain(">73</dd>");
    expect(html).not.toContain(
      "Every reminder for the next 30 days is scheduled.",
    );
  });

  it.each([
    { coverage: null },
    { coverage: { ...complete, status: "unverified" as const } },
    { coverage: { ...complete, checkedAt: null } },
    { permission: "denied" as const },
    { permission: "unknown" as const },
    { error: "macOS readback failed" },
  ])("does not present stale or unknown data as verified: %j", (overrides) => {
    const { html } = settings(overrides);
    expect(html).toContain("Cadence has not confirmed which reminders are scheduled.");
    expect(html).toMatch(/Scheduled through<\/dt><dd[^>]*>Not confirmed<\/dd>/);
    expect(html).toMatch(/Reminders macOS kept<\/dt><dd[^>]*>Not confirmed<\/dd>/);
  });

  it("requests permission only when macOS has not recorded a decision", () => {
    expect(
      settings({ permission: "notDetermined", coverage: null }).html,
    ).toContain("Allow notifications");
    const denied = settings({ permission: "denied" }).html;
    expect(denied).not.toContain("Allow notifications");
    expect(denied).toContain("System Settings › Notifications");
    expect(denied).toContain("Check reminders");
    expect(settings({ busy: true }).html).toContain('disabled=""');
  });

  it("describes SQLite as an offline working copy only in account mode", () => {
    const account = settings({ accountConnected: true }).html;
    expect(account).toContain("offline working copy");
    expect(account).toContain("Account changes synchronize");
    // Ticket 305: Note shortcuts are on by default, with no control.
    expect(account).not.toContain("Note shortcuts");
    expect(account).not.toContain('id="note-shortcuts"');
    expect(settings({ accountConnected: false }).html).toContain("No cloud account");
  });
});

describe("native setup guide", () => {
  it("keeps current task intents and leaves unavailable import disabled", () => {
    const onNavigate = vi.fn();
    const html = renderToStaticMarkup(
      <DesktopOnboardingGuide
        hasAnyBehavior={false}
        hasImportRuns={false}
        currentTimezone="America/New_York"
        permission="denied"
        coverage={null}
        availableScreens={["timeline", "behaviors", "settings"]}
        onNavigate={onNavigate}
        forceOpen
      />,
    );
    expect(html).toContain(">Notifications<");
    expect(html).not.toContain("Browser notifications");
    expect(html).toContain("Blocked");
    expect(html).toContain("Create behavior");
    expect(html).toContain("Review timezone");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Open import<\/button>/);
    expect(html).toContain("Dismiss setup");
    expect(html).toContain("Skip setup");
    expect(onNavigate).not.toHaveBeenCalled();
  });
});

describe("local database controls", () => {
  it("discloses the exact path and protects local restore", () => {
    const html = renderToStaticMarkup(<LocalDatabaseSection
      info={{ path: "/Users/test/Library/Application Support/app.cadence.desktop/cadence.sqlite3", localMode: true }}
      confirmation="" busy={false} message="" onConfirmationChange={vi.fn()} onReveal={vi.fn()} onBackup={vi.fn()} onRestore={vi.fn()} />);
    expect(html).toContain("/Users/test/Library/Application Support/app.cadence.desktop/cadence.sqlite3");
    expect(html).toContain("Reveal in Finder");
    expect(html).toContain("Back Up");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Restore local database/);
    expect(html).toContain("keeps a copy of the current database");
  });

  it("reports recovery totals and requires acknowledgement before deleting its backup", () => {
    const usage = { databaseBytes: 100, walBytes: 20, shmBytes: 10, recoveryBytes: 1000, totalBytes: 1130 };
    const html = renderToStaticMarkup(<LocalDatabaseSection
      info={{ path: "/Application Support/cadence.sqlite3", localMode: false,
        recovery: { state: "reopen_verified", backupPath: "/Application Support/Backups/recovery.sqlite3", before: usage, after: usage } }}
      confirmation="" busy={false} message="" onConfirmationChange={vi.fn()} onReveal={vi.fn()} onBackup={vi.fn()} onRestore={vi.fn()} onDeleteRecoveryBackup={vi.fn()} />);
    expect(html).toContain("Size now, with recovery files");
    expect(html).toContain("Permanently delete this recovery backup");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Delete recovery backup/);
  });

  it("does not claim an unfinished recovery deleted its backup", () => {
    const usage = { databaseBytes: 100, walBytes: 0, shmBytes: 0, recoveryBytes: 100, totalBytes: 200 };
    const html = renderToStaticMarkup(<LocalDatabaseSection
      info={{ path: "/Application Support/cadence.sqlite3", localMode: false,
        recovery: { state: "backup_pending", backupPath: null, before: usage, after: usage } }}
      confirmation="" busy={false} message="" onConfirmationChange={vi.fn()} onReveal={vi.fn()} onBackup={vi.fn()} onRestore={vi.fn()} />);
    expect(html).toContain("Storage recovery has not finished.");
    expect(html).not.toContain("backup was deleted");
    expect(html).not.toContain("Delete recovery backup");
  });

  it("hides raw restore outside local mode", () => {
    const html = renderToStaticMarkup(<LocalDatabaseSection
      info={{ path: "/Application Support/cadence.sqlite3", localMode: false }} confirmation="RESTORE"
      busy={false} message="" onConfirmationChange={vi.fn()} onReveal={vi.fn()} onBackup={vi.fn()} onRestore={vi.fn()} />);
    expect(html).toContain("Disconnect your Cadence account before restoring");
    expect(html).not.toContain("Restore local database");
  });
});

describe("desktop connector library (Ticket 238)", () => {
  it("shows every source as requiring a linked account in local mode without connect controls", () => {
    const { html } = settings({ calendarControls: <ConnectorLibrary sources={[
      { id: "google_calendar", content: <ConnectorUnavailable id="google_calendar" reason="Calendar requires a linked account." /> },
      { id: "outlook_calendar", content: <ConnectorUnavailable id="outlook_calendar" reason={connectorUnavailableReason("Outlook Calendar", "local")} /> },
      { id: "icloud_calendar", content: <ConnectorUnavailable id="icloud_calendar" reason={connectorUnavailableReason("iCloud Calendar", "local")} /> },
      { id: "hevy", content: <ConnectorUnavailable id="hevy" reason={connectorUnavailableReason("Hevy", "local")} /> },
    ]} /> });
    expect(html).toContain("Connected sources");
    expect(html).toContain("Link a Cadence account on this Mac to connect Outlook Calendar.");
    expect(html).toContain("Link a Cadence account on this Mac to connect Hevy.");
    expect(html).toContain("Link a Cadence account on this Mac to connect iCloud Calendar.");
    expect(html).toContain("Recorded activity.");
    expect(html).not.toMatch(/<input[^>]*type="password"/);
    expect(html).not.toContain("Connect Outlook Calendar");
  });
});

describe("desktop UI adapters", () => {
  it("keeps unfinished screens visibly unavailable and exposes no cloud account actions", () => {
    const html = renderToStaticMarkup(
      <DesktopApp activeScreen="timeline" onNavigate={vi.fn()}>
        <h1>Local Timeline</h1>
      </DesktopApp>,
    );
    expect(html).toContain("Local Timeline");
    expect(html).toContain("Local profile");
    expect(html).toContain('aria-label="Export &amp; Import unavailable"');
    expect(html).toContain('aria-label="Settings unavailable"');
    expect(html.match(/disabled=""/g)).toHaveLength(4);
    expect(html).not.toContain("Sign out");
    expect(html).not.toContain("Google");
  });

  it("makes screens available only when their parent supplies availability", () => {
    const html = renderToStaticMarkup(
      <DesktopApp
        activeScreen="settings"
        onNavigate={vi.fn()}
        availableScreens={["timeline", "behaviors", "export", "settings"]}
      >
        <h1>Local Settings</h1>
      </DesktopApp>,
    );
    expect(html).not.toContain('disabled=""');
    expect(html).toContain('aria-label="Settings"');
  });

  it("turns current behavior-review URLs into local selection data", () => {
    expect(
      parseBehaviorReviewHref(
        "/behaviors?range=90&behavior=morning%20walk&day=2026-08-30",
      ),
    ).toEqual({
      rangeDays: 90,
      selectedBehaviorId: "morning walk",
      selectedDayLocalDate: "2026-08-30",
    });
    expect(parseBehaviorReviewHref("/behaviors?range=invalid")).toEqual({
      rangeDays: undefined,
      selectedBehaviorId: undefined,
      selectedDayLocalDate: undefined,
    });
    expect(() =>
      parseBehaviorReviewHref("https://example.test/behaviors?range=30"),
    ).toThrow("Unsupported desktop");
  });

  it.each([true, false])(
    "preserves dormant email intent (%s) without an email control",
    (emailReminderEnabled) => {
      const html = renderToStaticMarkup(
        <ReminderEditor
          runtime="desktop"
          browserReminderEnabled
          emailReminderEnabled={emailReminderEnabled}
          reminderOffsetMinutes={0}
        />,
      );
      expect(html).toContain("Native reminders");
      expect(html).toContain(
        `type="hidden" name="email_reminder" value="${emailReminderEnabled ? "on" : ""}"`,
      );
      expect(html).not.toMatch(
        /<input(?=[^>]*type="checkbox")(?=[^>]*name="email_reminder")[^>]*>/,
      );
      expect(html).not.toContain("Browser notifications");
    },
  );

  it("leaves browser and email controls available in the default web runtime", () => {
    const html = renderToStaticMarkup(
      <ReminderEditor
        browserReminderEnabled
        emailReminderEnabled
        reminderOffsetMinutes={0}
      />,
    );
    expect(html).toContain("Browser notifications");
    expect(html).toContain("Email reminder");
    expect(html).toMatch(
      /<input(?=[^>]*type="checkbox")(?=[^>]*name="email_reminder")[^>]*>/,
    );
  });
});

function markup(state: Partial<DesktopUpdateState>, restartBlocked = false, restartError?: string) {
  return renderToStaticMarkup(<DesktopUpdateSection state={{ phase: "idle", automaticDownloads: true, ...state }}
    onCheck={vi.fn()} onAutomaticDownloads={vi.fn()} onDownload={vi.fn()} onInstall={vi.fn()} onRetry={vi.fn()}
    onRestart={vi.fn()} onDiscardAndRestart={vi.fn()} onCancelRestart={vi.fn()} restartBlocked={restartBlocked} restartError={restartError} />);
}

describe("desktop update actions", () => {
  it("exposes only the next explicit install action after download", () => {
    expect(markup({ phase: "available" })).toContain("Download update");
    expect(markup({ phase: "available" })).not.toContain(">Install update<");
    expect(markup({ phase: "downloaded", version: "0.2.0" })).toContain(">Install update<");
    expect(markup({ phase: "downloaded" })).not.toContain(">Restart Cadence<");
    expect(markup({ phase: "installed" })).toContain(">Restart Cadence<");
  });
  it("reports bounded progress and plain-text release notes", () => {
    const html = markup({ phase: "downloading", version: "0.2.0", downloadedBytes: 150, totalBytes: 100, notes: "<script>alert(1)</script>" });
    expect(html).toContain('value="100"');
    expect(html).toContain('aria-label="Update download progress"');
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>");
  });
  it("requires explicit discard or continued editing for unsaved drafts", () => {
    const html = markup({ phase: "installed" }, true);
    expect(html).toContain("Discard changes and restart");
    expect(html).toContain("Keep editing");
  });
  it("shows a refused restart beside the Restart button", () => {
    const message = "Cadence is still saving or synchronizing. Try Restart again in a moment, or quit and reopen Cadence to finish the update.";
    const html = markup({ phase: "installed" }, false, message);
    expect(html).toContain(message);
    expect(html.indexOf(message)).toBeGreaterThan(html.indexOf(">Restart Cadence<"));
    expect(html).toContain('role="alert"');
    expect(markup({ phase: "current" }, false, message)).not.toContain(message);
  });
  it.each(["category", "Behavior"])("recognizes the exact %s compatibility response", (kind) => {
    const status = syncFailureStatus({ code: "22023", message: `Update Cadence before synchronizing ${kind} changes.` });
    expect(status).toEqual({ state: "update_required", message: "Update required to synchronize" });
    expect(shouldRetryAccountSync(status, 0)).toBe(false);
  });
  it("does not turn ordinary failures into update prompts", () => {
    for (const error of [
      { code: "22023", message: "Invalid input" },
      { code: "42501", message: "Update Cadence before synchronizing Behavior changes." },
      new TypeError("Network fetch failed"), { code: "401", message: "Unauthorized" },
      { message: "Conflict" },
    ]) expect(syncFailureStatus(error).state).not.toBe("update_required");
  });
});

const linked = { status: "linked" as const, userId: "user-1", email: "a@example.test" };
const input = (overrides: Partial<DesktopAccountSectionInput> = {}): DesktopAccountSectionInput => ({
  known: true, account: { status: "local" }, configured: true, connected: false,
  syncStatus: { state: "offline" }, conflictCount: 0, firstLinkPending: false, ...overrides,
});
const connected = (syncStatus: DesktopAccountSectionInput["syncStatus"]) => input({ account: linked, connected: true, syncStatus });

describe("desktopAccountSectionState (Ticket 302)", () => {
  it("checks until the saved session is read", () => {
    expect(desktopAccountSectionState(input({ known: false }))).toEqual({ text: "Checking…", attention: false, on: false });
  });

  it("shows a local Mac as not linked, or unavailable when sign-in is not configured", () => {
    expect(desktopAccountSectionState(input())).toEqual({ text: "Not linked", attention: false, on: false });
    expect(desktopAccountSectionState(input({ configured: false }))).toEqual({ text: "Not in this version", attention: false, on: false });
    expect(desktopAccountSectionState(input({ account: { status: "waiting" } }))).toEqual({ text: "Waiting for sign-in", attention: false, on: false });
  });

  it("needs action for a sign-in error and a waiting first-link choice", () => {
    expect(desktopAccountSectionState(input({ account: { status: "error", message: "x" } })).attention).toBe(true);
    expect(desktopAccountSectionState(input({ account: linked, firstLinkPending: true })))
      .toEqual({ text: "Choose which data to use", attention: true, on: true });
  });

  it("needs action for sync conflicts, from the review or the sync status", () => {
    expect(desktopAccountSectionState(input({ account: linked, connected: true, conflictCount: 2 })))
      .toEqual({ text: "2 sync conflicts to review", attention: true, on: true });
    expect(desktopAccountSectionState(input({ account: linked, conflictCount: 1 })))
      .toEqual({ text: "1 sync conflict to review", attention: true, on: true });
    expect(desktopAccountSectionState(connected({ state: "conflict", count: 3 })).text).toBe("3 sync conflicts to review");
  });

  it("maps synchronization states while linked", () => {
    expect(desktopAccountSectionState(connected({ state: "current", completedAt: "2026-11-10T12:00:00Z" })))
      .toEqual({ text: "Linked · Up to date", attention: false, on: true });
    expect(desktopAccountSectionState(connected({ state: "offline" })).text).toBe("Linked · Offline");
    expect(desktopAccountSectionState(connected({ state: "syncing" })).text).toBe("Linked · Syncing…");
    expect(desktopAccountSectionState(connected({ state: "failed", message: "x" })))
      .toEqual({ text: "Linked · Sync failed", attention: false, on: true });
    expect(desktopAccountSectionState(connected({ state: "revoked" })))
      .toEqual({ text: "Needs reconnection", attention: true, on: true });
    expect(desktopAccountSectionState(connected({ state: "update_required", message: "x" })).attention).toBe(true);
  });

  it("checks while a linked session is still being connected", () => {
    expect(desktopAccountSectionState(input({ account: linked })).text).toBe("Checking…");
  });
});

describe("AccountSyncPanel", () => {
  it.each([
    [{ state: "offline" } as const, "Offline. Changes on this Mac sync when Cadence is back online."],
    [{ state: "syncing" } as const, "Syncing…"],
    [{ state: "current", completedAt: "2026-09-01T12:00:00Z" } as const, "Account data is current."],
    [{ state: "failed", message: "Try again." } as const, "Try again."],
    [{ state: "conflict", count: 2 } as const, "2 sync conflicts to review."],
    [{ state: "revoked" } as const, "signed out of your Cadence account"],
  ])("shows the %s state", (status, message) => {
    const html = renderToStaticMarkup(<AccountSyncPanel status={status} busy={false} onSync={() => undefined} onReconnect={() => undefined} />);
    expect(html).toMatch(new RegExp(message));
  });

  it("offers one explicit Sync now action", () => {
    const html = renderToStaticMarkup(<AccountSyncPanel status={{ state: "current", completedAt: "2026-09-01T12:00:00Z" }} busy onSync={() => undefined} onReconnect={() => undefined} />);
    expect(html).toContain("Sync now");
    expect(html).toContain('disabled=""');
  });

  it("replaces manual sync with account reconnection after revocation", () => {
    const html = renderToStaticMarkup(<AccountSyncPanel status={{ state: "revoked" }} busy={false} onSync={() => undefined} onReconnect={() => undefined} />);
    expect(html).toContain("Reconnect account");
    expect(html).not.toContain("Sync now");
  });

  it("does not retry a revoked session", () => {
    expect(shouldRetryAccountSync({ state: "revoked" }, 0)).toBe(false);
    expect(shouldRetryAccountSync({ state: "offline" }, 0)).toBe(true);
    expect(shouldRetryAccountSync({ state: "failed", message: "Unavailable" }, 5)).toBe(false);
  });

  it("groups the two valid resolution actions and withholds invalid Keep both", () => {
    const html = renderToStaticMarkup(<AccountConflictReview busy={false} conflicts={[{ kind: "behavior", id: "one", reason: "concurrent_update", baseline: { title: "Base" }, local: { title: "Mac" }, hosted: { title: "Account" } }]} onResolve={() => undefined} />);
    expect(html).toContain("Use account version"); expect(html).toContain("Use this Mac version"); expect(html).not.toContain("Keep both");
    expect(html.match(/name="conflict-behavior:one"/g)).toHaveLength(2);
  });

  it("requires typed confirmation before removing account data", () => {
    const html = renderToStaticMarkup(<AccountDisconnectPanel busy={false} onDisconnect={() => undefined} />);
    expect(html).toContain("Keep a local copy"); expect(html).toContain("Type REMOVE"); expect(html).toContain('disabled=""');
  });
});
