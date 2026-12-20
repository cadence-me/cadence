import type { Metadata } from "next";
import { Suspense } from "react";

import {
  ScreenContentLoading,
  ScreenFrame,
} from "@/components/layout/ScreenFrame";
import { DataSettings } from "@/components/settings/DataSettings";
import { loadImportHistory, loadRestoreHistory, submitBehaviorLogImportAction, submitBehaviorLogRestoreAction } from "./portability-actions";
import { AccountDeletionPanel } from "@/components/settings/AccountDeletionPanel";
import { NotificationPermissionPanel } from "@/components/settings/NotificationPermissionPanel";
import { TimezonePanel } from "@/components/settings/TimezonePanel";
import { SettingsProfile } from "@/components/settings/SettingsPanels";
import {
  SettingsDrawer,
  SettingsGroup,
  SettingsPageEnd,
  SettingsSections,
} from "@/components/settings/SettingsSections";
import { CategoryPanel } from "@/components/settings/CategoryPanel";
import { ConnectedAppsPanel } from "@/components/settings/ConnectedAppsPanel";
import { getConnectedApps } from "@/lib/services/oauth-ui.service";
import { SignInMethodsRow } from "@/components/settings/SignInMethodsPanel";
import {
  SIGN_IN_METHODS_METHOD_PARAM,
  SIGN_IN_METHODS_RESULT_PARAM,
  signInMethodResultMessage,
} from "@/lib/auth/account-sign-in-methods";
import { getSignInMethodsView } from "@/lib/services/sign-in-methods.service";
import { WebConnectorLibrary } from "@/components/settings/WebConnectorLibrary";
import { DailyBriefSettingsPanel } from "@/components/briefing/DailyBriefSettingsPanel";
import { TravelSettingsPanel } from "@/components/settings/TravelSettingsPanel";
import { getCategorySettings } from "@/lib/services/category.service";
import { getSettingsPageData } from "@/lib/services/settings.service";
import { withPerformanceRoute } from "@/lib/services/performance-timing";
import {
  CATEGORY_PANEL_PURPOSE,
  SETTINGS_DAILY_BRIEF_PURPOSE,
  SETTINGS_TRAVEL_PURPOSE,
  categoriesSectionState,
  drawerLabel,
} from "@/lib/ui/settings-sections";
import { changeCategoryAction, deleteAccountAction, disconnectAppAction, updateTimezoneAction } from "./actions";
import { CALENDAR_AFTER_GOOGLE_SIGN_IN } from "@/lib/types/google-calendar";

export const metadata: Metadata = {
  title: "Settings",
};

type SettingsSearchParams = Promise<Record<string, string | string[] | undefined>>;

export default function SettingsPage({ searchParams }: Readonly<{ searchParams: SettingsSearchParams }>) {
  return (
    <ScreenFrame title="Settings">
      <Suspense fallback={<ScreenContentLoading label="Loading settings" />}>
        <SettingsContent searchParams={searchParams} />
      </Suspense>
    </ScreenFrame>
  );
}

async function SettingsContent({ searchParams }: Readonly<{ searchParams: SettingsSearchParams }>) {
  const settings = await withPerformanceRoute(
    "/settings",
    "page.data_load",
    () => getSettingsPageData(),
  );

  const [categorySettings, connectedApps, signInMethods, params] = await Promise.all([
    getCategorySettings(),
    getConnectedApps(),
    getSignInMethodsView(),
    searchParams,
  ]);

  // Ticket 301: four groups, a sticky index, closed source rows and drawers.
  // Note shortcuts appear inline in Note editors with inline dismiss (no Settings drawer).
  return (
    <SettingsSections>
      <SettingsGroup id="settings-general">
        <SettingsProfile email={settings.email} />
        <TimezonePanel
          currentTimezone={settings.timezone}
          updateTimezoneAction={updateTimezoneAction}
        />
        <NotificationPermissionPanel vapidPublicKey={settings.vapidPublicKey} />
        <SettingsDrawer
          title="Categories"
          description={CATEGORY_PANEL_PURPOSE}
          label={drawerLabel(categorySettings.categories.length)}
          state={categoriesSectionState(categorySettings.categories.length)}
        >
          <CategoryPanel {...categorySettings} action={changeCategoryAction} />
        </SettingsDrawer>
      </SettingsGroup>

      <SettingsGroup id="settings-connections">
        <WebConnectorLibrary timezone={settings.timezone} />
        <ConnectedAppsPanel view={connectedApps} timezone={settings.timezone} action={disconnectAppAction} />
      </SettingsGroup>

      <SettingsGroup id="settings-planning">
        <SettingsDrawer
          title="Travel"
          description={SETTINGS_TRAVEL_PURPOSE}
          label="Travel settings"
          setupLabel="Set up Travel"
        >
          <TravelSettingsPanel vapidPublicKey={settings.vapidPublicKey} />
        </SettingsDrawer>
        <SettingsDrawer
          title="AI features"
          description={SETTINGS_DAILY_BRIEF_PURPOSE}
          label="AI settings"
          setupLabel="Choose AI features"
        >
          <DailyBriefSettingsPanel />
        </SettingsDrawer>
      </SettingsGroup>

      <SettingsGroup id="settings-account">
        {/* Ticket 334: only while CADENCE_SIGN_IN_LINKING is on. */}
        {signInMethods ? (
          <SignInMethodsRow
            view={signInMethods}
            result={params.calendar === CALENDAR_AFTER_GOOGLE_SIGN_IN ? null : signInMethodResultMessage(
              params[SIGN_IN_METHODS_RESULT_PARAM],
              params[SIGN_IN_METHODS_METHOD_PARAM],
            )}
          />
        ) : null}
        <DataSettings timezone={settings.timezone} loadImport={loadImportHistory} loadRestore={loadRestoreHistory}
          importAction={submitBehaviorLogImportAction} restoreAction={submitBehaviorLogRestoreAction} />
      </SettingsGroup>

      <SettingsPageEnd
        deleteAccount={
          <AccountDeletionPanel
            headingLevel={null}
            confirmationLabel={settings.deleteConfirmationLabel}
            deleteAccountAction={deleteAccountAction}
          />
        }
      />
    </SettingsSections>
  );
}
