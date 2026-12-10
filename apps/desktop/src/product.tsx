import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DevelopmentBuildProvider } from "@cadence/ui/runtime";
import { Temporal } from "@js-temporal/polyfill";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { DesktopApp, type DesktopChatNav, type DesktopScreen } from "./desktop-app";
import { ChatScreen, type DesktopChatTarget } from "./chat-screen";
import { createDesktopChatClient } from "./chat";
import { isChatPageAvailable } from "@/lib/navigation";
import { openCalendarSourceUrl, readDesktopCalendarBrokerOrigin } from "./calendar/google-calendar";
import { GoogleCalendarPanel } from "@/components/settings/GoogleCalendarPanel";
import { DailyBriefSettingsPanel } from "@/components/briefing/DailyBriefSettingsPanel";
import { TravelSettingsPanel } from "@/components/settings/TravelSettingsPanel";
import { travelSourceKey, travelStopRevisions, travelStopRoutes, travelTomorrowStopKey, useTravelContext, type TravelCorrection } from "@/lib/ui/travel";
import { createDesktopTravelClient } from "./travel";
import { createDesktopLeaveReminderClient, nativeLeaveReminderNotifications } from "./leave-reminders";
import { createDesktopHomeLookupClient } from "./home-lookup";
import { createDesktopPlaceSearchClient } from "./place-search";
import { PlaceSearchProvider } from "@/components/travel/PlaceAutocomplete";
import { createLocalTravelSettingsClient, readLocalTravelSetupPresence } from "./local-travel-settings.service";
import { createLocalPlaceLabelClient } from "./local-place-labels.service";
import { PlaceLabelProvider } from "@/components/travel/PlaceLabels";
import { notifyPlaceLabelsChanged } from "@/lib/ui/place-labels";
import { openMacLocationSettings, readMacForegroundLocation, readMacLocationPermission } from "./foreground-location";
import { DESKTOP_CALENDAR_NOT_LOADED_LABEL, useDesktopGoogleCalendar } from "./calendar/use-google-calendar";
import { useDesktopConnectors } from "./calendar/use-connectors";
import { ConnectorLibrary, ConnectorUnavailable, connectorUnavailableReason } from "@/components/settings/ConnectorLibrary";
import { connectorUnavailableSectionState } from "@/lib/ui/settings-sections";
import { desktopAccountSectionState } from "./account/account-section-state";
import { IcloudCalendarPanel } from "@/components/settings/IcloudCalendarPanel";
import { OutlookCalendarPanel } from "@/components/settings/OutlookCalendarPanel";
import { HevyPanel } from "@/components/settings/HevyPanel";
import { desktopTimelineFreshness } from "./calendar/timeline-freshness";
import { outlookTimelineRange } from "@/lib/ui/connectors";
import { CHAT_CONVERSATIONS_CHANGED_EVENT, type ChatConversationsChangedDetail } from "@/lib/ui/chat";
import { createDesktopDailyBriefClient, type DesktopDailyBriefPlan } from "./daily-brief";
import { alongsideReadDue, alongsideSwitchOn, alongsideWhereGuessMap, createDesktopAlongsideGuessClient, desktopAlongsideContext, reportAlongsideContext, type AlongsideHostedRead, type DesktopAlongsideContext } from "./alongside";
import { chatGptPlanSwitchOn } from "./chatgpt/plan-switch";
import { createChatGptAccountScope, createChatGptConnection } from "./chatgpt/connection";
import { ChatGptPlanSettings } from "./chatgpt/chatgpt-plan-settings";
import { CHATGPT_USAGE_URL } from "@/lib/ui/daily-brief";
import { activateDailyBriefClient, discardDailyBriefAttempt } from "@/lib/ui/daily-brief-session";
import { TimelineScreen } from "./timeline-screen";
import type { AdvisorTipLink } from "@cadence/core/types/advisor-tips";
import { advisorLinkAction, OPEN_NEEDS_DECISION_EVENT, type BehaviorEditTarget } from "@/lib/ui/advisor";
import { DesktopErrorBoundary } from "./desktop-error-boundary";
import { BehaviorsScreen } from "./behaviors-screen";
import { desktopSourceLinkCoordinator } from "./calendar/source-links";
import { CategoryPanel } from "@/components/settings/CategoryPanel";
import { createLocalCategoryAction } from "./local-category.service";
import { createLocalNoteShortcutStore } from "./local-note-shortcut.service";
import { readLocalPeriodList, withPeriodNoteShortcuts, type LocalPeriodList } from "./local-period.service";
import { dismissNoteShortcut, getNoteShortcutView, listInlineNoteShortcuts, manageNoteShortcuts } from "@cadence/core/services/note-shortcut.service";
import type { NoteShortcutView } from "@cadence/core/types/note-shortcut";
import type { NoteShortcutAction } from "@/components/note-shortcuts/NoteShortcutControls";
import { NoteShortcutDismissProvider } from "@/components/notes/NoteEditor";
import { DAY_NOTE_SHORTCUT_POOL_ID } from "@cadence/core/resolvers/day-note.resolver";
import { SettingsScreen } from "./settings-screen";
import { LocalExportScreen } from "./export-screen";
import { hasPendingLocalCommands, localCommand } from "./local-store";
import { DesktopOnboardingGuide } from "./onboarding-guide";
import { DesktopUpdateNotice, DesktopUpdatePanel } from "./desktop-update-panel";
import { desktopUpdater } from "./native-updater";
import { discardUnsavedDesktopDrafts, hasPendingDesktopWrites, hasUnsavedDesktopDrafts } from "./desktop-restart";
import { LocalDatabaseControls } from "./local-database-controls";
import { createLocalTimezoneAction } from "./local-settings.service";
import { reconcileLocalReminders, reminderCoverageView, requestLocalNotificationPermission, retainNativeDeliveryEvents, type LocalReminderResult } from "./local-reminder.service";
import { readNativeEvents } from "./native-spike";
import { createLocalBehaviorActions, createLocalOccurrenceActions, localErrorMessage } from "./local-actions";
import { getLocalBehaviorsPageData } from "./local-behaviors-read.service";
import { loadLocalTimeline } from "./local-timeline.service";
import { latestNotificationActivation, leaveReminderTarget, loadNotificationOccurrence, type NotificationTarget } from "./notification-activation";
import { useDesktopLeaveReminders } from "./use-leave-reminders";
import { scrollAfterDesktopNavigation } from "./desktop-navigation";
import { scheduleLocalDayRefresh } from "./desktop-lifecycle";
import type { AnalyticsSelection } from "@cadence/core/services/analytics";
import "./timeline.css";

// Ticket 363 (D33): the alongside setting exists only when the build turns its switch on; a linked Mac also follows the server.
const alongsideSwitch = alongsideSwitchOn();
// Ticket 299: the ChatGPT plan feature exists only when the build turns its switch on (owner decision, November 12, 2026).
const chatGptPlan = chatGptPlanSwitchOn() && isTauri() ? createChatGptConnection() : null;
const openChatGptUsage = () => { void openCalendarSourceUrl(CHATGPT_USAGE_URL).catch(() => undefined); };
import { AccountConflictReview, AccountDisconnectPanel, AccountPanel, AccountSyncPanel, FirstAccountLinkChoice } from "./account/account-panel";
import { DesktopAuth, readDesktopAuthConfig, type DesktopAccountState } from "./account/auth";
import { fetchDesktopSignInMethods, GOOGLE_ONLY_SIGN_IN, type DesktopSignInMethods } from "./account/sign-in-methods";
import { forgetPendingAccountSyncApply, planAccountSync, synchronizeAccount, synchronizeReviewedAccount, type AccountSyncInputs } from "./account/account-sync";
import { ACCOUNT_DELETED_MESSAGE, accountSyncReviewKey, answerAccountSyncReview, runAccountSyncRound, shouldRetryAccountSync, type AccountSyncLoopOperations, type SyncStatus } from "./sync-engine";
import type { AccountSyncConflict, AccountSyncConflictDecision } from "@cadence/core/resolvers/account-sync.resolver";
import { hasRecognizedLocalData } from "@cadence/core/services/first-account-link";
import { completedFirstLinkState, finishFirstAccountLink, finishReviewedFirstAccountLink, firstLinkFailureBackupPath, recoverRejectedFirstLinkReview, type FirstLinkConflict } from "./account/first-link";

type Bundle = { timeline: Awaited<ReturnType<typeof loadLocalTimeline>>;
  behaviors: Awaited<ReturnType<typeof getLocalBehaviorsPageData>>; hasImportRuns: boolean;
  /** Ticket 374: every Period, newest first, for the Behaviors list. */
  periodList: LocalPeriodList;
  shortcuts: { day: NoteShortcutView; accepted: Record<string, import("@cadence/core/types/note-shortcut").NoteShortcut[]>; views: Record<string, NoteShortcutView> } };
type SyncCompletion = Readonly<{ status: SyncStatus; localCurrent: boolean }>;
type AccountClient = ReturnType<DesktopAuth["accountClient"]>;
// Ticket 406: the loop rules live in sync-engine; these are the adapter calls they drive.
const accountSyncLoop = (profileId: string, client: AccountClient): AccountSyncLoopOperations<AccountSyncInputs> => ({
  synchronize: () => synchronizeAccount(profileId, client),
  plan: () => planAccountSync(profileId, client),
  answer: (inputs, decisions) => synchronizeReviewedAccount(profileId, client, inputs, decisions),
});
const AVAILABLE_SCREENS: DesktopScreen[] = ["timeline", "chat", "behaviors", "export", "settings"];

export function Product() {
  const [activeScreen, setActiveScreen] = useState<DesktopScreen>("timeline");
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reminders, setReminders] = useState<LocalReminderResult | null>(null);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [reminderError, setReminderError] = useState("");
  const [guideRequest, setGuideRequest] = useState(0);
  const [restartBlocked, setRestartBlocked] = useState(false);
  const [restartError, setRestartError] = useState("");
  useEffect(() => {
    if (!isTauri()) return;
    void desktopUpdater.start();
    return () => desktopUpdater.stop();
  }, []);
  const [account, setAccount] = useState<DesktopAccountState>({ status: "local" });
  const chatGptAccountScope = useMemo(() => createChatGptAccountScope(), []);
  // Ticket 280: true once the saved session has been read. Before that, "local" is only the default.
  const [accountKnown, setAccountKnown] = useState(false);
  const [accountBusy, setAccountBusy] = useState(false);
  const [signInMethods, setSignInMethods] = useState<DesktopSignInMethods>(GOOGLE_ONLY_SIGN_IN);
  const [firstLink, setFirstLink] = useState<{ recognized: boolean; complete?: boolean; backupPath?: string; error?: string } | null>(null);
  const [syncReady, setSyncReady] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({ state: "offline" });
  const [conflictReview, setConflictReview] = useState<{ inputs: AccountSyncInputs; conflicts: readonly AccountSyncConflict[]; firstLink?: FirstLinkConflict; error?: string } | null>(null);
  const [disconnectResult, setDisconnectResult] = useState("");
  const [disconnectError, setDisconnectError] = useState("");
  const [syncRequest, setSyncRequest] = useState(0);
  const syncRunning = useRef(false);
  const syncPending = useRef(false);
  // Ticket 406: a sync round and an answer to the account review never overlap. A sync asked
  // for while an answer is being applied waits for it; an answer waits for the running round.
  const reviewAnswering = useRef(false);
  const syncRound = useRef<Promise<void> | null>(null);
  const syncWaiters = useRef<Array<(completion: SyncCompletion) => void>>([]);
  const syncRetry = useRef(0);
  const syncRetryTimer = useRef<number | null>(null);
  const accountDeletedHandled = useRef(false);
  const auth = useRef<DesktopAuth | null>(null);
  const [travelCorrections, setTravelCorrections] = useState<{ accountId: string | null; items: readonly TravelCorrection[] }>({ accountId: null, items: [] });
  const [calendarClient, setCalendarClient] = useState<ReturnType<DesktopAuth["accountClient"]> | null>(null);
  const [notificationTarget, setNotificationTarget] = useState<NotificationTarget | null>(null);
  const [leaveActivation, setLeaveActivation] = useState<{ digest: string; requestKey: number } | null>(null);
  const handledLeaveActivation = useRef<number | null>(null);
  const resumeReconcile = useRef<() => void>(() => undefined);
  // Set once the Calendar hooks exist, below; leave reminders call it through a stable callback.
  const refreshTravelStops = useRef<() => void>(() => undefined);
  const refreshLeaveStops = useCallback(() => refreshTravelStops.current(), []);
  const [navigationRequest, setNavigationRequest] = useState<{ anchor?: string } | null>(null);
  // Advisor Phase 5C: what the Chat screen opens with, and a count so a repeated menu pick starts fresh.
  const [chatTarget, setChatTarget] = useState<{ target: DesktopChatTarget; request: number }>({ target: { kind: "new" }, request: 0 });
  const [chatActiveId, setChatActiveId] = useState<string | null>(null);
  // A tip's link: the Behavior and field the Behaviors screen opens (one-tap changes).
  const [behaviorEditTarget, setBehaviorEditTarget] = useState<BehaviorEditTarget | null>(null);
  const activation = useRef<{ occurrenceId: string; requestKey: number } | null>(null);
  const activationSequence = useRef(0);
  const reminderRevision = useRef(0);
  const parameters = useRef<{ days: number; analytics: AnalyticsSelection }>({ days: 7, analytics: {} });
  const revision = useRef(0);
  const refreshRunning = useRef(false);
  const refreshWaiters = useRef<Array<(success: boolean) => void>>([]);
  const syncAfterRefresh = useRef(false);
  const mounted = useRef(true);
  // Ticket 363: what this refresh's alongside surfaces use; guesses stay in memory only.
  const alongsideContext = useRef<DesktopAlongsideContext | null>(desktopAlongsideContext({ switchOn: alongsideSwitch, accountId: null, read: null }));
  useEffect(() => {
    if (navigationRequest) return scrollAfterDesktopNavigation(navigationRequest.anchor);
  }, [navigationRequest]);
  const refreshReminders = useCallback((requestPermission = false) => {
    if (!isTauri()) return;
    const current = ++reminderRevision.current;
    setReminderBusy(true);
    setReminderError("");
    setReminders((previous) => previous ? { ...previous, state: { ...previous.state, coverage: null } } : null);
    void (requestPermission ? requestLocalNotificationPermission() : reconcileLocalReminders()).then((result) => {
      if (mounted.current && current === reminderRevision.current) setReminders(result);
    }).catch((failure) => {
      if (mounted.current && current === reminderRevision.current) setReminderError(localErrorMessage(failure));
    }).finally(() => {
      if (mounted.current && current === reminderRevision.current) setReminderBusy(false);
    });
  }, []);
  const refreshScreen = useCallback((): Promise<boolean> => {
    const completion = new Promise<boolean>((resolve) => refreshWaiters.current.push(resolve));
    revision.current += 1;
    if (!isTauri()) {
      setLoading(false);
      refreshWaiters.current.splice(0).forEach((resolve) => resolve(true));
      return completion;
    }
    refreshReminders();
    if (refreshRunning.current) return completion;
    refreshRunning.current = true;
    void (async () => {
      // Keep one running read and one latest request, including edits arriving during a read.
      let current: number;
      let successful = false;
      do {
        current = revision.current;
        const requestedActivation = activation.current;
        const now = Temporal.Now.instant();
        try {
          const timeline = await loadLocalTimeline(parameters.current.days, now, alongsideContext.current);
          if (!mounted.current || current !== revision.current) continue;
          const [behaviors, imports, day, accepted, behaviorViews, periodList] = await Promise.all([
            getLocalBehaviorsPageData(timeline.profile, { ...parameters.current.analytics, now }),
            localCommand("readImportRuns", { profileId: timeline.profile.id, limit: 1 }),
            getNoteShortcutView(createLocalNoteShortcutStore(timeline.profile.id), DAY_NOTE_SHORTCUT_POOL_ID, now),
            listInlineNoteShortcuts(createLocalNoteShortcutStore(timeline.profile.id), now),
            Promise.all(timeline.behaviors.map(async (behavior) => [behavior.id, await getNoteShortcutView(createLocalNoteShortcutStore(timeline.profile.id), behavior.id, now)] as const)),
            readLocalPeriodList(timeline.profile.id, now),
          ]);
          if (requestedActivation) {
            let target: NotificationTarget;
            try {
              const occurrence = await loadNotificationOccurrence({ occurrenceId: requestedActivation.occurrenceId,
                profile: timeline.profile, behaviors: timeline.behaviors, now });
              target = occurrence ? { requestKey: requestedActivation.requestKey, status: "available", occurrence }
                : { requestKey: requestedActivation.requestKey, status: "unavailable" };
            } catch (failure) {
              target = { requestKey: requestedActivation.requestKey, status: "error", message: localErrorMessage(failure) };
            }
            if (mounted.current && current === revision.current && activation.current?.requestKey === requestedActivation.requestKey) setNotificationTarget(target);
          }
          if (mounted.current && current === revision.current) {
            setBundle({ timeline, behaviors, periodList, hasImportRuns: imports.length > 0, shortcuts: { day, accepted: withPeriodNoteShortcuts(accepted, periodList.noteShortcuts), views: Object.fromEntries(behaviorViews) } });
            setError("");
            successful = true;
            if (syncAfterRefresh.current) {
              syncAfterRefresh.current = false;
              setSyncRequest((value) => value + 1);
            }
          }
        } catch (failure) {
          if (mounted.current && current === revision.current) {
            setError(localErrorMessage(failure));
            successful = false;
            if (requestedActivation && activation.current?.requestKey === requestedActivation.requestKey) setNotificationTarget({ requestKey: requestedActivation.requestKey,
              status: "error", message: localErrorMessage(failure) });
          }
        } finally {
          if (mounted.current && current === revision.current) setLoading(false);
        }
      } while (mounted.current && current !== revision.current);
      refreshRunning.current = false;
      refreshWaiters.current.splice(0).forEach((resolve) => resolve(successful));
    })();
    return completion;
  }, [refreshReminders]);
  const refresh = useCallback(() => {
    syncAfterRefresh.current = true;
    void refreshScreen();
  }, [refreshScreen]);
  useEffect(() => {
    mounted.current = true;
    const browserRefresh = !isTauri() ? window.setTimeout(refresh, 0) : undefined;
    let unlisten: (() => void) | undefined;
    const nativeChanged = async () => {
      try {
        const events = await readNativeEvents();
        if (!mounted.current) return;
        retainNativeDeliveryEvents(events);
        if (events.length) void desktopUpdater.checkOverdue();
        // Ticket 280: resuming or waking reconciles leave reminders from the last estimate.
        if (events.some((event) => event.kind === "resume" || event.kind === "wake")) resumeReconcile.current();
        const activated = latestNotificationActivation(events);
        if (activated?.kind === "occurrence") {
          const requestKey = ++activationSequence.current;
          activation.current = { occurrenceId: activated.occurrenceId, requestKey };
          setLeaveActivation(null);
          setNotificationTarget({ requestKey, status: "loading" });
          setNavigationRequest(null);
          setActiveScreen("timeline");
        } else if (activated?.kind === "leave") {
          // Ticket 280: a leave reminder opens the Timeline and its event's drawer once the event is known.
          setLeaveActivation({ digest: activated.digest, requestKey: ++activationSequence.current });
          setNavigationRequest(null);
          setActiveScreen("timeline");
        }
        return events.length > 0;
      } catch (failure) { if (mounted.current) setReminderError(localErrorMessage(failure)); }
      return false;
    };
    if (isTauri()) void listen("desktop-native-event", () => {
      void nativeChanged().then((changed) => { if (mounted.current && changed) refresh(); });
    }).then(async (stop) => {
      if (!mounted.current) { stop(); return; }
      unlisten = stop;
      await nativeChanged();
      if (mounted.current) refresh();
    }).catch((failure) => { if (mounted.current) { refresh(); setReminderError(localErrorMessage(failure)); } });
    return () => { mounted.current = false; unlisten?.(); window.clearTimeout(browserRefresh); };
  }, [refresh]);
  useEffect(() => {
    const config = readDesktopAuthConfig();
    if (!isTauri() || !config) return;
    let active = true;
    const service = new DesktopAuth(config, (state) => {
      if (!active) return;
      chatGptAccountScope.setAccount(state.status === "linked" ? state.userId : null);
      setAccount(state); setAccountKnown(true);
      // Advisor Phase 5C: Chat needs the account, so a Mac that signs out while Chat is open goes back to the Timeline.
      if (state.status !== "linked") setActiveScreen((screen) => screen === "chat" ? "timeline" : screen); setCalendarClient(state.status === "linked" ? service.accountClient() : null);
    }, chatGptPlan?.disconnect, readDesktopCalendarBrokerOrigin());
    auth.current = service;
    let stop: (() => void) | undefined;
    void service.initialize().then((value) => { if (active) stop = value; else value(); }).catch(() => {
      if (active) { chatGptAccountScope.setAccount(null); setAccount({ status: "error", message: "The saved account session could not be read." }); }
    });
    return () => { active = false; chatGptAccountScope.setAccount(null); auth.current = null; stop?.(); void service.dispose(); };
  }, [chatGptAccountScope]);
  // Ticket 336: offer only the sign-in methods the hosted app has on, read again whenever
  // the panel can offer them, so a method turned off in production disappears.
  const offersSignIn = account.status !== "linked" && account.status !== "waiting" && account.status !== "code";
  useEffect(() => {
    if (!isTauri() || !offersSignIn) return;
    let active = true;
    void fetchDesktopSignInMethods(readDesktopCalendarBrokerOrigin()).then((value) => { if (active) setSignInMethods(value); });
    return () => { active = false; };
  }, [offersSignIn]);
  const runAccount = (action: () => Promise<void>) => {
    if (!chatGptAccountScope.beginTransition()) return;
    setAccountBusy(true);
    void action().catch((failure) => { chatGptAccountScope.setAccount(null); setAccount({ status: "error", message: localErrorMessage(failure) }); })
      .finally(() => { chatGptAccountScope.endTransition(); setAccountBusy(false); });
  };
  const runFirstLink = (choice: "import" | "ignore" | "hydrate") => {
    if (account.status !== "linked" || !profile || !auth.current) return;
    setAccountBusy(true); setFirstLink((value) => value ? { ...value, error: undefined } : value);
    void finishFirstAccountLink({ client: auth.current.accountClient(), profile, hostedUserId: account.userId, choice }).then((result) => {
      if (result.status === "conflict") {
        if (result.inputs && result.conflicts && result.attempt) setConflictReview({ inputs: result.inputs, conflicts: result.conflicts, firstLink: { inputs: result.inputs, conflicts: result.conflicts, attempt: result.attempt, backupPath: result.backupPath } });
        setFirstLink({ recognized: true, error: `Conflict review is required for ${result.count} item${result.count === 1 ? "" : "s"}.` });
      }
      else { setFirstLink({ recognized: false, complete: true, backupPath: result.backupPath ?? undefined }); setSyncReady(true); refresh(); }
    }).catch((failure) => setFirstLink((value) => ({ recognized: value?.recognized ?? true, backupPath: firstLinkFailureBackupPath(failure) ?? value?.backupPath, error: localErrorMessage(failure) }))).finally(() => setAccountBusy(false));
  };
  useEffect(() => {
    desktopUpdater.setRestartGuard(() => !syncRunning.current && !accountBusy && !hasPendingLocalCommands() && !hasPendingDesktopWrites() && !hasUnsavedDesktopDrafts());
    return () => desktopUpdater.setRestartGuard(undefined);
  }, [accountBusy]);
  const restartUpdate = (discard = false) => {
    setRestartError("");
    if (syncRunning.current || accountBusy || hasPendingLocalCommands() || hasPendingDesktopWrites()) {
      setRestartError("Cadence is still saving or synchronizing. Try Restart again in a moment, or quit and reopen Cadence to finish the update.");
      return;
    }
    if (discard && !discardUnsavedDesktopDrafts()) return;
    if (hasUnsavedDesktopDrafts()) { setRestartBlocked(true); return; }
    setRestartBlocked(false);
    void desktopUpdater.restart();
  };
  const restartActions = { onRestart: () => restartUpdate(), onDiscardAndRestart: () => restartUpdate(true),
    onCancelRestart: () => setRestartBlocked(false), restartBlocked, restartError };
  const profile = bundle?.timeline.profile;
  useEffect(() => {
    if (!profile || !auth.current) { setFirstLink(null); setSyncReady(false); return; }
    let active = true;
    const service = auth.current;
    if (account.status !== "linked") {
      void service.firstLinkBaseline().then((baseline) => {
        if (!active) return;
        setFirstLink(null);
        setSyncReady(Boolean(baseline));
        if (baseline && account.status !== "waiting") setSyncStatus({ state: "revoked" });
      }).catch(() => { if (active) setSyncReady(false); });
      return () => { active = false; };
    }
    void Promise.all([service.firstLinkBaseline(), localCommand("readImportSnapshot", { profileId: profile.id })]).then(([baseline, snapshot]) => {
      if (!active) return;
      if (baseline) { setSyncReady(true); return; }
      const recognized = hasRecognizedLocalData(snapshot);
      setFirstLink({ recognized });
      if (!recognized) runFirstLink("hydrate");
    }).catch((failure) => { if (active) setFirstLink({ recognized: true, error: localErrorMessage(failure) }); });
    return () => { active = false; };
  // The authenticated user ID is the stable first-link identity.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.status === "linked" ? account.userId : null, profile?.id]);
  const profileId = profile?.id;
  const accountUserId = account.status === "linked" ? account.userId : null;
  const accountChatGpt = useMemo(() => chatGptPlan && accountUserId ? chatGptAccountScope.forAccount(chatGptPlan, accountUserId) : null,
    [accountUserId, chatGptAccountScope]);
  const dailyBriefPlan = useMemo<DesktopDailyBriefPlan | null>(() => accountChatGpt
    ? { connection: accountChatGpt, connect: async () => { await accountChatGpt.connect(); }, openUsage: openChatGptUsage } : null, [accountChatGpt]);
  // Advisor Phase 3 (3C): a brief answer writes on the hosted server; account sync brings the move to this Mac.
  const dailyBriefClient = useMemo(() => calendarClient && accountUserId
    ? createDesktopDailyBriefClient(calendarClient, undefined, dailyBriefPlan, () => setSyncRequest((previous) => previous + 1), { alongside: alongsideSwitch }) : null,
  [calendarClient, accountUserId, dailyBriefPlan]);
  // Ticket 363 (D33): a linked Mac reads the account's model guesses from the hosted server
  // and keeps the last answer in memory, so it still applies offline.
  const alongsideGuessClient = useMemo(() => alongsideSwitch && calendarClient && accountUserId
    ? createDesktopAlongsideGuessClient(calendarClient) : null, [calendarClient, accountUserId]);
  const [alongsideRead, setAlongsideRead] = useState<AlongsideHostedRead | null>(null);
  const alongsideReadAt = useRef(0);
  const alongsideReadSync = useRef<string | null>(null);
  const syncCompletedAt = syncStatus.state === "current" ? syncStatus.completedAt : null;
  useEffect(() => {
    if (!alongsideGuessClient || !accountUserId) return;
    // After the account changes and after each new synchronization; otherwise at most one read a minute.
    if (!alongsideReadDue({ nowMs: Date.now(), lastReadMs: alongsideReadAt.current, readAccountId: alongsideRead?.accountId ?? null,
      accountId: accountUserId, syncCompletedAt, lastReadSyncCompletedAt: alongsideReadSync.current })) return;
    let active = true;
    alongsideReadAt.current = Date.now();
    alongsideReadSync.current = syncCompletedAt;
    void alongsideGuessClient.read(accountUserId).then((read) => { if (active && read) setAlongsideRead(read); });
    return () => { active = false; };
  }, [accountUserId, alongsideGuessClient, alongsideRead?.accountId, syncCompletedAt]);
  useEffect(() => {
    const next = desktopAlongsideContext({ switchOn: alongsideSwitch, accountId: accountUserId, read: alongsideRead });
    // Export, import and restore follow the same answer as the screens.
    reportAlongsideContext(next);
    if (alongsideContextKey(next) === alongsideContextKey(alongsideContext.current)) return;
    alongsideContext.current = next;
    void refreshScreen();
    // The Where suggestion line reads the guesses when Place labels load again.
    notifyPlaceLabelsChanged();
  }, [accountUserId, alongsideRead, refreshScreen]);
  const [loadedDesktopAiEnabled, setLoadedDesktopAiEnabled] = useState(false);
  const desktopAiEnabled = Boolean(dailyBriefClient && loadedDesktopAiEnabled);
  useEffect(() => {
    if (!dailyBriefClient) {
      return;
    }
    let active = true;
    const load = () => {
      void dailyBriefClient.preferences().then((prefs) => {
        if (active) setLoadedDesktopAiEnabled(Boolean(prefs.enabled || prefs.ai?.chatEnabled));
      }).catch(() => undefined);
    };
    load();
    const onSettingsChanged = (event: Event) => {
      const detail = event instanceof CustomEvent ? event.detail as { enabled?: boolean; ai?: { chatEnabled?: boolean } } | null : null;
      if (detail && (typeof detail.enabled === "boolean" || typeof detail.ai?.chatEnabled === "boolean")) {
        setLoadedDesktopAiEnabled(Boolean(detail.enabled || detail.ai?.chatEnabled));
      } else {
        load();
      }
    };
    window.addEventListener("cadence:daily-brief-settings", onSettingsChanged);
    return () => {
      active = false;
      window.removeEventListener("cadence:daily-brief-settings", onSettingsChanged);
    };
  }, [dailyBriefClient]);
  useEffect(() => {
    activateDailyBriefClient(dailyBriefClient);
    if (!dailyBriefClient || !accountChatGpt) return;
    // Settings can change the grant while the Timeline is unmounted and its attempt is remembered.
    return accountChatGpt.subscribe((change) => { if (change.kind === "start") discardDailyBriefAttempt(dailyBriefClient); });
  }, [accountChatGpt, dailyBriefClient]);
  // Advisor Phase 5C: Chat runs on the hosted server with this Mac's sign-in, so only a linked Mac
  // has it. Its writes reach this Mac through account sync, like brief answers.
  const chatClient = useMemo(() => calendarClient && accountUserId && isChatPageAvailable("desktop", !import.meta.env.DEV)
    ? createDesktopChatClient(calendarClient, () => setSyncRequest((previous) => previous + 1)) : null,
  [calendarClient, accountUserId]);
  // The menu marks the conversation on screen; the Chat page says when it changes.
  useEffect(() => {
    const onChanged = (event: Event) => setChatActiveId((event as CustomEvent<ChatConversationsChangedDetail>).detail?.activeId ?? null);
    window.addEventListener(CHAT_CONVERSATIONS_CHANGED_EVENT, onChanged);
    return () => window.removeEventListener(CHAT_CONVERSATIONS_CHANGED_EVENT, onChanged);
  }, []);
  const chatNav = useMemo<DesktopChatNav | null>(() => chatClient ? {
    load: () => chatClient.listConversations(null).then((page) => page.conversations),
    activeId: chatActiveId,
    onOpen: (target) => {
      setChatTarget((current) => ({ target: target.kind === "past" ? { kind: "past" } : { kind: "conversation", id: target.id }, request: current.request + 1 }));
      setChatActiveId(target.kind === "conversation" ? target.id : null);
      setActiveScreen("chat");
      setNavigationRequest({});
    },
  } : null, [chatActiveId, chatClient]);
  const travelSettingsClient = useMemo(() => {
    const local = createLocalTravelSettingsClient();
    return { load: local.load, placeLabels: local.placeLabels, save: async (value: Parameters<typeof local.save>[0]) => {
      const saved = await local.save(value);
      setSyncRequest((previous) => previous + 1);
      return saved;
    }, saveHabits: async (value: Parameters<typeof local.saveHabits>[0]) => {
      // Learned habits reach the hosted route through account synchronization (Ticket 217).
      const saved = await local.saveHabits(value);
      setSyncRequest((previous) => previous + 1);
      return saved;
    } };
  }, []);
  const travelClient = useMemo(() => calendarClient && accountUserId ? createDesktopTravelClient(calendarClient) : null, [calendarClient, accountUserId]);
  // Ticket 279: the account's leave reminder switch lives on the hosted server, so only a linked Mac shows it.
  const leaveReminderClient = useMemo(() => calendarClient && accountUserId ? createDesktopLeaveReminderClient(calendarClient) : null, [calendarClient, accountUserId]);
  // Ticket 308: Home from the Mac's position needs the hosted lookup, so only a linked Mac offers it.
  const homeLookupClient = useMemo(() => calendarClient && accountUserId ? createDesktopHomeLookupClient(calendarClient) : null, [calendarClient, accountUserId]);
  const placeSearchClient = useMemo(() => calendarClient && accountUserId ? createDesktopPlaceSearchClient(calendarClient) : null, [calendarClient, accountUserId]);
  const leaveReminders = useDesktopLeaveReminders({ native: isTauri(), accountId: accountUserId, timezone: profile?.timezone ?? "America/New_York",
    // "error" and "waiting" keep what is scheduled; only a read session or a signed-out Mac reconciles.
    accountKnown: accountKnown && (account.status === "linked" || account.status === "local"), client: leaveReminderClient,
    refreshSources: refreshLeaveStops });
  useEffect(() => { resumeReconcile.current = leaveReminders.reconcile; }, [leaveReminders.reconcile]);
  const nativePermission = reminders?.permission ?? "checking";
  const readLeaveReminderNotifications = useCallback(async () => nativeLeaveReminderNotifications(nativePermission), [nativePermission]);
  // Ticket 216: place labels live in SQLite; each change asks account sync to run.
  /* eslint-disable react-hooks/refs -- the Where guesses are read from the ref when the client loads, never during render. */
  const placeLabelClient = useMemo(() => createLocalPlaceLabelClient(() => setSyncRequest((previous) => previous + 1),
    () => alongsideWhereGuessMap(alongsideContext.current)), []);
  /* eslint-enable react-hooks/refs */
  // Ticket 319: a hosted connector completion reaches this Mac through account sync.
  const requestConnectorSync = useCallback(() => setSyncRequest((previous) => previous + 1), []);
  const calendarRange = {
    startLocalDate: bundle?.timeline.timeline.todayLocalDate ?? "1970-01-01",
    endLocalDate: bundle?.timeline.timeline.daySections.at(-1)?.localDate ?? "1970-01-01",
  };
  const calendar = useDesktopGoogleCalendar({
    client: calendarClient,
    screen: activeScreen === "timeline" || activeScreen === "settings" ? activeScreen : null,
    accountId: accountUserId, timezone: profile?.timezone ?? "America/New_York", range: calendarRange,
    enabled: isTauri() && Boolean(bundle && accountUserId) && (activeScreen === "timeline" || activeScreen === "settings"),
  });
  const connectors = useDesktopConnectors({
    client: calendarClient,
    screen: activeScreen === "timeline" || activeScreen === "settings" ? activeScreen : null,
    accountId: accountUserId, timezone: profile?.timezone ?? "America/New_York",
    todayLocalDate: calendarRange.startLocalDate, lastLocalDate: calendarRange.endLocalDate,
    enabled: isTauri() && Boolean(bundle && accountUserId) && (activeScreen === "timeline" || activeScreen === "settings"),
    onConnectorWrites: requestConnectorSync,
  });
  const refreshGoogleStops = calendar.refresh;
  const refreshConnectorStops = connectors.refresh;
  useEffect(() => {
    // A routed trip names an event this Mac's Calendar lists do not have yet: read them again now,
    // not at the next 15-minute read, so its leave reminder is planned. Calendar reads only.
    refreshTravelStops.current = () => { void refreshGoogleStops("manual"); void refreshConnectorStops("manual"); };
  }, [refreshGoogleStops, refreshConnectorStops]);
  const outlookTimeline = connectors.outlook;
  const icloudTimeline = connectors.icloud;
  const icloudEvents = icloudTimeline.snapshot?.events.filter((event) => !icloudTimeline.hiddenCalendarIds.includes(event.calendarId)
    && (icloudTimeline.showAllDay || event.kind !== "all_day")) ?? [];
  const outlookEvents = outlookTimeline.snapshot?.events.filter((event) => !outlookTimeline.hiddenCalendarIds.includes(event.calendarId)
    && (outlookTimeline.showAllDay || event.kind !== "all_day")) ?? [];
  const visibleCalendarEvents = calendar.preferences?.visible ? calendar.snapshot?.events.filter((event) =>
    !calendar.preferences!.hiddenCalendarIds.includes(event.calendarId)
    && (calendar.preferences!.showAllDay || event.kind !== "all_day")) ?? [] : [];
  // Ticket 283: Google, Outlook and iCloud events route under the same rules, as on the web.
  const travelEvents = [...visibleCalendarEvents, ...outlookEvents, ...icloudEvents];
  const correctionEvents = [...(calendar.snapshot?.events ?? []), ...outlookEvents, ...icloudEvents];
  const currentTravelCorrections = (travelCorrections.accountId === accountUserId ? travelCorrections.items : []).filter((correction) => correctionEvents.some((event) => event.id === correction.eventId && (event.revision.providerEtag ?? event.revision.providerUpdatedAt) === correction.revision));
  const travelBehaviorRevisions = bundle?.timeline.behaviors.map((behavior) => ({ id: behavior.id, whereKind: behavior.where_kind ?? null,
    locationText: behavior.location_text ?? null, updatedAt: behavior.updated_at })) ?? [];
  const travel = useTravelContext({ enabled: activeScreen === "timeline" && syncReady && syncStatus.state === "current",
    accountId: accountUserId, localDate: calendarRange.startLocalDate, client: travelClient, corrections: currentTravelCorrections,
    timezone: profile?.timezone ?? "America/New_York",
    // Ticket 268: automatic travel requests wait for the first Calendar reads to settle (Ticket 283: all three).
    sourceReady: calendar.label !== DESKTOP_CALENDAR_NOT_LOADED_LABEL && outlookTimeline.state !== "not_loaded" && icloudTimeline.state !== "not_loaded",
    sourceKey: travelSourceKey(travelEvents, bundle?.timeline.timeline ?? { daySections: [], durationEstimates: {} }, travelBehaviorRevisions),
    stopRevisions: travelStopRevisions(travelEvents, bundle?.timeline.timeline ?? { daySections: [] }, travelBehaviorRevisions),
    stopRoutes: travelStopRoutes(travelEvents, currentTravelCorrections),
    // Ticket 282: tomorrow's first trip, through the same hook and hosted route as the web.
    tomorrowStopKey: bundle ? travelTomorrowStopKey(travelEvents, bundle.timeline.timeline, travelBehaviorRevisions) : null });
  // Ticket 280: the leave reminder's destination, once today's Calendar read or Timeline has it. A moved or removed trip matches nothing.
  const leaveTarget = leaveActivation && bundle ? leaveReminderTarget(leaveActivation.digest, { events: travelEvents,
    occurrences: bundle.timeline.timeline.daySections.flatMap((section) => section.occurrences) }) : null;
  const openEvent = leaveActivation && leaveTarget?.kind === "event" ? { eventId: leaveTarget.eventId, requestKey: leaveActivation.requestKey } : null;
  const leaveOccurrenceId = leaveTarget?.kind === "occurrence" ? leaveTarget.occurrenceId : null;
  const leaveRequestKey = leaveActivation?.requestKey ?? null;
  useEffect(() => {
    // A Behavior destination opens its Occurrence the way a Behavior reminder does.
    if (!leaveOccurrenceId || leaveRequestKey === null || handledLeaveActivation.current === leaveRequestKey) return;
    handledLeaveActivation.current = leaveRequestKey;
    activation.current = { occurrenceId: leaveOccurrenceId, requestKey: leaveRequestKey };
    refresh();
  }, [leaveOccurrenceId, leaveRequestKey, refresh]);
  const calendarContext = {
    travelMessage: travel.message,
    travelStatus: travel,
    onTravelCorrection: travel.view ? (correction: TravelCorrection) => setTravelCorrections((previous) => ({ accountId: accountUserId, items: [...(previous.accountId === accountUserId ? previous.items : []).filter((item) => item.eventId !== correction.eventId).slice(-7), correction] })) : undefined,
    travel: travel.view?.evidence, travelMode: travel.view?.mode, navigationPreference: "apple_maps" as const,
    travelSettingsClient,
    // Ticket 273: steps open Settings or Behaviors. Estimates need a linked account, so local mode offers no Travel estimates.
    openTravelSettings: accountUserId ? () => navigate("settings", "travel") : undefined,
    openBehavior: () => navigate("behaviors"),
    events: travelEvents,
    // Ticket 280: native leave reminders follow the departure model; activation opens the event's drawer.
    onDeparture: accountUserId ? leaveReminders.onDeparture : undefined,
    openEvent,
    ...desktopTimelineFreshness({ snapshot: calendar.snapshot, stale: calendar.stale, label: calendar.label, error: calendar.error }, outlookTimeline, icloudTimeline),
    recordedActivity: connectors.hevy,
  };
  // Only this, not the account review, is read by syncAccount: a re-planned review must not
  // recreate syncAccount, which would start another sync.
  const firstLinkReviewCount = conflictReview?.firstLink ? conflictReview.conflicts.length : 0;
  // Ticket 406: the account was deleted elsewhere. Stop syncing for good, drop the link the way
  // "Disconnect, keep local copy" does, keep every local row, and say so once in the account panel.
  const accountDeleted = useCallback(() => {
    if (accountDeletedHandled.current) return;
    accountDeletedHandled.current = true;
    if (syncRetryTimer.current !== null) { window.clearTimeout(syncRetryTimer.current); syncRetryTimer.current = null; }
    syncRetry.current = 0;
    setSyncReady(false); setConflictReview(null); setSyncStatus({ state: "offline" });
    const service = auth.current;
    if (service) forgetPendingAccountSyncApply(service.accountClient());
    const finish = () => {
      chatGptAccountScope.setAccount(null);
      setAccount({ status: "error", message: ACCOUNT_DELETED_MESSAGE });
      accountDeletedHandled.current = false;
      refresh();
    };
    // The link could not be dropped (the Keychain or the ChatGPT session refused, or another
    // account change is under way): the saved session is still there, so signing in again
    // would bring the deleted account back. Sync stays stopped, the panel says why, and the
    // account stays shown as linked so that Disconnect can be tried again. The next launch
    // sees the deletion again and retries by itself.
    const kept = (failure?: unknown) => {
      setAccount((value) => value.status === "linked" ? { ...value, notice: ACCOUNT_DELETED_MESSAGE } : value);
      if (failure !== undefined) setDisconnectError(localErrorMessage(failure));
      accountDeletedHandled.current = false;
    };
    if (!service || !chatGptAccountScope.beginTransition()) { kept(); return; }
    setAccountBusy(true); setDisconnectError(""); setDisconnectResult("");
    void service.disconnect("keep").then(finish, kept)
      .finally(() => { chatGptAccountScope.endTransition(); setAccountBusy(false); });
  }, [chatGptAccountScope, refresh]);
  const syncAccount = useCallback((): Promise<SyncCompletion> => {
    if (!syncReady || !accountUserId || !profileId || !auth.current) {
      return Promise.resolve({ status: { state: "offline" }, localCurrent: false });
    }
    // Ticket 406: an open account review is planned again on every sync. The first-link
    // review is its own flow and still waits for its answer.
    if (firstLinkReviewCount) return Promise.resolve({ status: { state: "conflict", count: firstLinkReviewCount }, localCurrent: false });
    const completion = new Promise<SyncCompletion>((resolve) => syncWaiters.current.push(resolve));
    if (syncRunning.current || reviewAnswering.current) { syncPending.current = true; return completion; }
    syncRunning.current = true;
    syncPending.current = false;
    if (syncRetryTimer.current !== null) { window.clearTimeout(syncRetryTimer.current); syncRetryTimer.current = null; }
    setSyncStatus({ state: "syncing" });
    let completedStatus: SyncStatus = { state: "failed", message: "Synchronization did not complete." };
    let localCurrent = false;
    syncRound.current = runAccountSyncRound(accountSyncLoop(profileId, auth.current.accountClient())).then(async ({ status, review }) => {
      completedStatus = status;
      if (!mounted.current) return;
      setSyncStatus(status);
      // Keep an error shown on the same conflicts; a new plan of other conflicts starts clean.
      if (review !== undefined) setConflictReview((previous) => review && previous && !previous.firstLink && previous.error
        && accountSyncReviewKey(previous.conflicts) === accountSyncReviewKey(review.conflicts) ? { ...review, error: previous.error } : review);
      if (status.state === "current") {
        syncRetry.current = 0;
        localCurrent = await refreshScreen();
      }
      else if (status.state === "conflict") syncRetry.current = 0;
      else if (status.state === "deleted") accountDeleted();
      else if (shouldRetryAccountSync(status, syncRetry.current)) {
        const attempt = syncRetry.current++;
        const delay = Math.min(30_000, 1_000 * 2 ** attempt) * (0.75 + Math.random() * 0.5);
        syncRetryTimer.current = window.setTimeout(() => { syncRetryTimer.current = null; setSyncRequest((value) => value + 1); }, delay);
      }
    }).catch((failure) => {
      completedStatus = { state: "failed", message: localErrorMessage(failure) };
      if (mounted.current) setSyncStatus(completedStatus);
    }).finally(() => {
      syncRunning.current = false;
      if (completedStatus.state === "current" && syncPending.current && mounted.current) {
        syncPending.current = false;
        setSyncRequest((value) => value + 1);
        return;
      }
      syncPending.current = false;
      const completed = { status: completedStatus, localCurrent };
      syncWaiters.current.splice(0).forEach((resolve) => resolve(completed));
    });
    return completion;
  }, [accountDeleted, accountUserId, firstLinkReviewCount, profileId, refreshScreen, syncReady]);
  // Ticket 330: Complete from Hevy edits hosted links; only a linked Mac shows it.
  const connectorBroker = connectors.broker;
  /* eslint-disable react-hooks/refs -- syncAccount reads refs only when a save runs from an event handler, never during render. */
  const sourceLinkCoordinator = useMemo(() => connectorBroker && syncReady ? desktopSourceLinkCoordinator(connectorBroker, syncAccount) : null,
    [connectorBroker, syncAccount, syncReady]);
  /* eslint-enable react-hooks/refs */
  const refreshCalendar = calendar.refresh;
  const refreshConnectors = connectors.refresh;
  const reloadTimeline = useCallback(async () => {
    const synced = accountUserId ? await syncAccount() : null;
    const accountCurrent = synced ? synced.status.state === "current" : true;
    const cadenceCurrent = synced?.localCurrent || await refreshScreen();
    const [calendarCurrent, connectorsCurrent] = await Promise.all([refreshCalendar("manual"), refreshConnectors("manual")]);
    return accountCurrent && cadenceCurrent && calendarCurrent && connectorsCurrent;
  }, [accountUserId, refreshCalendar, refreshConnectors, refreshScreen, syncAccount]);
  useEffect(() => {
    if (!syncReady) return;
    const trigger = () => syncAccount();
    window.addEventListener("online", trigger);
    return () => { window.removeEventListener("online", trigger); if (syncRetryTimer.current !== null) window.clearTimeout(syncRetryTimer.current); };
  }, [syncAccount, syncReady]);
  useEffect(() => { if (syncReady) syncAccount(); }, [syncAccount, syncReady, syncRequest]);
  useEffect(() => {
    if (profile?.timezone) return scheduleLocalDayRefresh(profile.timezone, refresh);
  }, [profile?.timezone, refresh]);
  /* eslint-disable react-hooks/refs -- These factories only capture refresh; event callbacks read its refs after render. */
  const occurrenceActions = useMemo(() => profile ? createLocalOccurrenceActions(profile.id, () => refresh(), { alongside: alongsideSwitch }) : null, [profile, refresh]);
  const behaviorActions = useMemo(() => profile ? createLocalBehaviorActions(profile, () => refresh(), { alongside: alongsideSwitch }) : null, [profile, refresh]);
  const categoryAction = useMemo(() => createLocalCategoryAction(() => refresh()), [refresh]);
  const timezoneAction = useMemo(() => createLocalTimezoneAction(() => refresh()), [refresh]);
  const noteShortcutAction: NoteShortcutAction = async (behaviorId, command, expectedRevision) => {
    if (!profile) return { status: "error", message: "The local profile is not ready." };
    try {
      const store = createLocalNoteShortcutStore(profile.id);
      const now = Temporal.Now.instant();
      await manageNoteShortcuts(store, { behaviorId, command, expectedRevision, now });
      const view = await getNoteShortcutView(store, behaviorId, now);
      refresh();
      return { status: "success", message: noteShortcutMessage(command.operation, view), view };
    } catch (failure) {
      return { status: "error", message: localErrorMessage(failure) };
    }
  };
  const dismissShortcut = async (poolId: string, key: string) => {
    if (!profile) return;
    try {
      await dismissNoteShortcut(createLocalNoteShortcutStore(profile.id), {
        poolId,
        key,
        now: Temporal.Now.instant(),
      });
      refresh();
    } catch {
      // Dismissing a shortcut is optional; ordinary Note entry stays usable.
    }
  };
  /* eslint-enable react-hooks/refs */
  const coverage = reminders ? reminderCoverageView(reminders.state) : null;
  const permission = reminders?.permission ?? "checking";
  const navigate = (screen: DesktopScreen, anchor?: string) => {
    if (screen !== "timeline") setTravelCorrections({ accountId: null, items: [] });
    // The Chat menu item opens the conversation that was on screen, or a new one.
    if (screen === "chat" && activeScreen !== "chat") {
      setChatTarget((current) => ({ target: chatActiveId ? { kind: "conversation", id: chatActiveId } : { kind: "new" }, request: current.request + 1 }));
    }
    activation.current = null;
    setNotificationTarget(null);
    setActiveScreen(screen);
    setNavigationRequest({ anchor });
    setBehaviorEditTarget(null);
  };
  const openAdvisorLink = (link: AdvisorTipLink) => {
    const action = advisorLinkAction(link);
    if (action.kind === "needs_decision") {
      window.dispatchEvent(new CustomEvent(OPEN_NEEDS_DECISION_EVENT));
      return;
    }
    navigate("behaviors");
    // Set after navigate, which clears it; React applies both in one render.
    setBehaviorEditTarget(action.kind === "behavior" ? action.target : null);
  };
  const accountControls = <><AccountPanel state={account} configured={readDesktopAuthConfig() !== null} connected={syncReady} busy={accountBusy}
    methods={signInMethods}
    onSignIn={(method) => auth.current && runAccount(() => auth.current!.begin(method))}
    onEmail={(email) => auth.current && runAccount(() => auth.current!.beginEmail(email))}
    onCode={(code) => auth.current && runAccount(() => auth.current!.verifyEmailCode(code))}
    onResend={() => auth.current && runAccount(() => auth.current!.resendEmail())}
    onCancel={() => auth.current && runAccount(() => auth.current!.cancel())} />
    {firstLink ? <FirstAccountLinkChoice recognized={firstLink.recognized} complete={firstLink.complete} busy={accountBusy} backupPath={firstLink.backupPath} error={firstLink.error}
      onImport={() => runFirstLink("import")} onIgnore={() => runFirstLink("ignore")}
      onCancel={() => auth.current && runAccount(() => auth.current!.cancelLink())} /> : null}
    {syncReady ? <AccountSyncPanel status={syncStatus} busy={accountBusy || syncStatus.state === "syncing"} onSync={syncAccount}
      onUpdate={() => { document.getElementById("app-updates")?.focus(); document.getElementById("app-updates")?.scrollIntoView({ block: "start" }); }}
      onReconnect={() => { if (!auth.current) return; setSyncStatus({ state: "revoked" }); runAccount(() => auth.current!.reconnect()); }} /> : null}</>;

  const resolveConflicts = (decisions: readonly AccountSyncConflictDecision[]) => {
    if (!conflictReview || !profile || !auth.current) return;
    setAccountBusy(true); setConflictReview((value) => value ? { ...value, error: undefined } : value);
    const firstLinkReview = conflictReview.firstLink;
    if (!firstLinkReview) {
      // Ticket 406: a stale answer is planned again (answerAccountSyncReview); the review shows what is current.
      // The answer waits for a running sync round and holds back new ones, so a background
      // round never records the answer's result first or puts an answered review back.
      const loop = accountSyncLoop(profile.id, auth.current.accountClient());
      const answering = conflictReview;
      let answered: SyncStatus = { state: "failed", message: "Synchronization did not complete." };
      reviewAnswering.current = true;
      void (syncRound.current ?? Promise.resolve()).then(() => answerAccountSyncReview(loop, answering, decisions)).then(({ status, review }) => {
        answered = status;
        if (!mounted.current) return;
        setSyncStatus(status);
        if (review !== undefined) setConflictReview(review);
        if (status.state === "current") refreshScreen();
        else if (status.state === "deleted") accountDeleted();
      }).catch((failure) => { if (mounted.current) setConflictReview((value) => value ? { ...value, error: localErrorMessage(failure) } : value); })
        .finally(() => {
          reviewAnswering.current = false;
          const waiting = syncPending.current || syncWaiters.current.length > 0;
          syncPending.current = false;
          if (mounted.current) setAccountBusy(false);
          // A sync asked for meanwhile runs now; when the answer did not finish, its callers get the answer's result.
          if (answered.state === "current" && waiting && mounted.current) setSyncRequest((value) => value + 1);
          else syncWaiters.current.splice(0).forEach((resolve) => resolve({ status: answered, localCurrent: false }));
        });
      return;
    }
    const reviewed = finishReviewedFirstAccountLink({ client: auth.current.accountClient(), profileId: profile.id, reviewed: firstLinkReview, decisions })
      .then((result): SyncStatus => {
        const completion = completedFirstLinkState(result);
        setFirstLink(completion.firstLink);
        setSyncReady(completion.syncReady);
        return { state: "current", completedAt: Temporal.Now.instant().toString() };
      });
    void reviewed.then((status) => {
      setSyncStatus(status);
      if (status.state === "current") { setConflictReview(null); refreshScreen(); }
      else if (status.state === "failed") setConflictReview((value) => value ? { ...value, error: status.message } : value);
    }).catch((failure) => {
      setConflictReview(null);
      setFirstLink(recoverRejectedFirstLinkReview(firstLinkReview, localErrorMessage(failure)));
    }).finally(() => setAccountBusy(false));
  };
  const disconnect = (mode: "keep" | "remove") => {
    if (!auth.current || !chatGptAccountScope.beginTransition()) return;
    setAccountBusy(true); setDisconnectError(""); setDisconnectResult("");
    // Ticket 406: a plan remembered for this account is never looked up after the link is dropped.
    forgetPendingAccountSyncApply(auth.current.accountClient());
    void auth.current.disconnect(mode).then((result) => {
      setSyncReady(false); setConflictReview(null); setSyncStatus({ state: "offline" });
      setDisconnectResult(mode === "keep" ? `Local copy kept at ${result.databasePath}` : `Account data removed. Safety backup: ${result.backupPath}. Fresh local database: ${result.databasePath}`);
      refresh();
    }).catch((failure) => setDisconnectError(localErrorMessage(failure)))
      .finally(() => { chatGptAccountScope.endTransition(); setAccountBusy(false); });
  };
  // A re-planned review with the same conflicts keeps the answers being chosen; other conflicts start fresh.
  const conflictReviewKey = useMemo(() => conflictReview ? accountSyncReviewKey(conflictReview.conflicts) : "", [conflictReview]);
  const completeAccountControls = <>{accountControls}
    {conflictReview ? <AccountConflictReview key={conflictReviewKey} conflicts={conflictReview.conflicts} busy={accountBusy} error={conflictReview.error} onResolve={resolveConflicts} /> : null}
    {account.status === "linked" || syncReady || disconnectResult ? <AccountDisconnectPanel busy={accountBusy} result={disconnectResult} error={disconnectError} onDisconnect={disconnect} /> : null}</>;

  return <DevelopmentBuildProvider value={import.meta.env.DEV}><DesktopApp account={account} activeScreen={activeScreen} onNavigate={navigate} availableScreens={AVAILABLE_SCREENS} conflictCount={conflictReview?.conflicts.length ?? 0} chat={chatNav}>
    <PlaceSearchProvider client={placeSearchClient}><PlaceLabelProvider key={`places-${accountUserId ?? "local"}`} client={placeLabelClient} desktop>
    {!isTauri() ? <div className="p-8"><h1 className="text-3xl font-bold">Open Cadence on your Mac</h1>
      <p className="mt-4">Local tracking uses the desktop app’s SQLite database. This browser preview cannot read or change it.</p></div> : null}
    <DesktopUpdateNotice required={syncStatus.state === "update_required"} {...restartActions} />
    {loading ? <p role="status" className="p-8">Opening local tracking data…</p> : null}
    {error ? <div role="alert" className="m-6 border border-line p-4"><p>{error}</p>
      <button className="product-action product-action-primary mt-3" onClick={refresh}>Try again</button></div> : null}
    {/* Ticket 285: a screen's render error leaves navigation, sync and Settings working. */}
    <DesktopErrorBoundary scope="screen" resetKey={activeScreen}>
    {bundle && occurrenceActions && behaviorActions ? <>
      {activeScreen === "timeline" ? <DesktopOnboardingGuide key={guideRequest} forceOpen={guideRequest > 0} onDismiss={() => setGuideRequest(0)}
        hasAnyBehavior={bundle.timeline.behaviors.length > 0} hasImportRuns={bundle.hasImportRuns} currentTimezone={bundle.timeline.profile.timezone}
        permission={permission} coverage={coverage} onNavigate={navigate} availableScreens={AVAILABLE_SCREENS}
        loadTravelSetup={readLocalTravelSetupPresence} readTravelRoutingConfigured={travelClient?.configured ?? null} /> : null}
      {activeScreen === "timeline" ? <NoteShortcutDismissProvider onDismiss={dismissShortcut}><TimelineScreen timeline={bundle.timeline.timeline} {...occurrenceActions}
        shortcutsByBehavior={bundle.shortcuts.accepted} dayProgress={calendarContext}
        notificationTarget={notificationTarget}
        dailyBriefClient={dailyBriefClient}
        dailyBriefSessionKey={accountUserId ?? "local"}
        onNavigate={navigate} runAction={behaviorActions.runAction}
        onOpenAdvisorLink={openAdvisorLink}
        onRefresh={refresh} onReload={reloadTimeline} onShowMore={(days) => { parameters.current.days = days; void refreshScreen(); }} /></NoteShortcutDismissProvider> : null}
      {activeScreen === "behaviors" ? <NoteShortcutDismissProvider onDismiss={dismissShortcut}><BehaviorsScreen {...bundle.behaviors.behaviors} analytics={bundle.behaviors.analytics}
        {...occurrenceActions} {...behaviorActions} onRefresh={refresh}
        noteShortcutViews={bundle.shortcuts.views} noteShortcutAction={noteShortcutAction}
        periods={bundle.periodList.periods} periodLabelSuggestions={bundle.periodList.labelSuggestions}
        periodNoteShortcuts={bundle.periodList.noteShortcuts}
        alongsideViews={bundle.timeline.alongsideViews}
        sourceLinkCoordinator={sourceLinkCoordinator}
        editTarget={behaviorEditTarget}
        onNavigateReview={(selection) => { parameters.current.analytics = selection; refreshScreen(); }} /></NoteShortcutDismissProvider> : null}
      {activeScreen === "settings" ? <SettingsScreen currentTimezone={bundle.timeline.profile.timezone} accountConnected={syncReady}
        shellCue={(conflictReview?.conflicts.length ?? 0) > 0}
        accountState={desktopAccountSectionState({ known: accountKnown, account, configured: readDesktopAuthConfig() !== null, connected: syncReady,
          syncStatus, conflictCount: conflictReview?.conflicts.length ?? 0, firstLinkPending: Boolean(firstLink && !firstLink.complete) })}
        categoryCount={bundle.timeline.categories.length}
        onOpenExport={() => navigate("export")}
        categoryControls={<CategoryPanel categories={bundle.timeline.categories}
          assignments={bundle.timeline.behaviors.map((behavior) => ({ id: behavior.id, categoryId: behavior.category_id, active: behavior.active, updatedAt: behavior.updated_at }))} action={categoryAction} />}
        accountControls={completeAccountControls}
        calendarControls={<ConnectorLibrary rows sources={[
          { id: "google_calendar", content: calendar.coordinator ? <GoogleCalendarPanel key={accountUserId ?? "local"} coordinator={calendar.coordinator} refreshRange={calendarRange} refreshVersion={calendar.panelVersion} wrongAccount={calendar.wrongAccount} callbackMessage={calendar.callbackMessage} aiCallbackMessage={calendar.aiCallbackMessage} aiEnabled={desktopAiEnabled} onAiConnectionChange={() => { window.dispatchEvent(new Event("cadence:google-calendar-ai-changed")); window.dispatchEvent(new CustomEvent("cadence:daily-brief-settings", { detail: {} })); }} openExternalUrl={openCalendarSourceUrl} nested />
            : <ConnectorUnavailable id="google_calendar" state={connectorUnavailableSectionState(connectors.unavailableReason)}
              reason={connectors.unavailableReason ? connectorUnavailableReason("Google Calendar", connectors.unavailableReason) : calendar.label} /> },
          { id: "outlook_calendar", content: connectors.outlookCoordinator ? <OutlookCalendarPanel key={`outlook-${accountUserId}`} coordinator={connectors.outlookCoordinator}
            refreshRange={outlookTimelineRange(calendarRange.startLocalDate, calendarRange.endLocalDate, profile?.timezone ?? "America/New_York")}
            callbackMessage={connectors.outlookMessage} refreshVersion={connectors.panelVersion} />
            : <ConnectorUnavailable id="outlook_calendar" state={connectorUnavailableSectionState(connectors.unavailableReason)} reason={connectorUnavailableReason("Outlook Calendar", connectors.unavailableReason)} /> },
          { id: "icloud_calendar", content: connectors.icloudCoordinator ? <IcloudCalendarPanel key={`icloud-${accountUserId}`} coordinator={connectors.icloudCoordinator}
            refreshRange={outlookTimelineRange(calendarRange.startLocalDate, calendarRange.endLocalDate, profile?.timezone ?? "America/New_York")} />
            : <ConnectorUnavailable id="icloud_calendar" state={connectorUnavailableSectionState(connectors.unavailableReason)} reason={connectorUnavailableReason("iCloud Calendar", connectors.unavailableReason)} /> },
          { id: "hevy", content: connectors.hevyCoordinator ? <HevyPanel key={`hevy-${accountUserId}`} coordinator={connectors.hevyCoordinator}
            localDate={calendarRange.startLocalDate} timezone={profile?.timezone ?? "America/New_York"} refreshVersion={connectors.panelVersion} />
            : <ConnectorUnavailable id="hevy" state={connectorUnavailableSectionState(connectors.unavailableReason)} reason={connectorUnavailableReason("Hevy", connectors.unavailableReason)} /> },
        ]} />}
        dailyBriefState={dailyBriefClient ? undefined : connectorUnavailableSectionState(connectors.unavailableReason)}
        dailyBriefControls={<DailyBriefSettingsPanel key={accountUserId ?? "local"} client={dailyBriefClient} desktop onConnectGoogleCalendarAi={calendar.coordinator ? () => calendar.coordinator!.ai.beginConnect() : undefined} />}
        chatGptPlanControls={accountChatGpt && dailyBriefClient && !accountBusy ? <ChatGptPlanSettings key={`chatgpt-${accountUserId}`} connection={accountChatGpt} connect={accountChatGpt.connect} openUsage={openChatGptUsage} /> : undefined}
        travelControls={<TravelSettingsPanel key={`travel-${accountUserId ?? "local"}`} client={travelSettingsClient} readLocation={readMacForegroundLocation} readPermission={readMacLocationPermission} openLocationSettings={openMacLocationSettings} desktop
          leaveReminderClient={leaveReminders.settingsClient} readDeviceNotifications={readLeaveReminderNotifications} homeLookupClient={homeLookupClient} />}
        updates={<div id="app-updates" tabIndex={-1} className="scroll-mt-20"><DesktopUpdatePanel {...restartActions} /></div>}
        databaseControls={<LocalDatabaseControls onRestored={refresh} />}
        updateTimezoneAction={timezoneAction} permission={permission} coverage={coverage}
        busy={reminderBusy} error={reminderError} onRequestPermission={() => refreshReminders(true)}
        onReconcile={() => refreshReminders()} onShowOnboarding={() => { setGuideRequest((value) => value + 1); navigate("timeline"); }} /> : null}
      {activeScreen === "export" ? <LocalExportScreen onChanged={refresh} /> : null}
      {activeScreen === "chat" && chatClient ? <ChatScreen client={chatClient} target={chatTarget.target} openRequest={chatTarget.request}
        onOpenSettings={() => navigate("settings", "settings-planning")} /> : null}
    </> : null}
    </DesktopErrorBoundary>
    </PlaceLabelProvider></PlaceSearchProvider>
  </DesktopApp></DevelopmentBuildProvider>;
}

/** Equal keys: the same alongside surfaces and guesses, so no refresh is needed. */
function alongsideContextKey(context: DesktopAlongsideContext | null): string {
  if (!context) return "off";
  return JSON.stringify([...context.guesses].sort(([left], [right]) => left.localeCompare(right)));
}

function noteShortcutMessage(operation: string, view: NoteShortcutView): string {
  if (operation === "analyze") return view.entries.some((entry) => entry.status === "proposed")
    ? "Repeated Notes checked."
    : "No new shortcuts found. Matching needs the same Note on three eligible Occurrences.";
  if (operation === "remove") return "Note shortcut removed.";
  if (operation === "dismiss") return "Note shortcut dismissed.";
  if (operation === "accept") return "Note shortcut accepted.";
  if (operation === "edit") return "Note shortcut saved.";
  return "Note shortcut setting saved.";
}
