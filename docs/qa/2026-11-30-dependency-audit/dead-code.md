# Dead-code candidates

The scan found **24 exported functions**, **12 exported values** and **23 exported types** with no tracked consumer outside the package-contract group. The calendar hook also has three private helpers with no independent caller. The file review found one historical script and two services reachable only from tests.

## Files

| Source | Evidence |
| --- | --- |
| `scripts/finalize-interaction-audit-results.mjs:5` | This standalone script rewrites the July 22, 2026 interaction audit. No tracked command, workflow, test or document references its filename. A person could still invoke it directly to reproduce that historical report. |
| `lib/services/day-load.service.ts:39` | Only tests import this service. No product caller invokes `recordDayLoad` or `readDayLoads`. The resolver register says the coach saves one day-load row per day. This discrepancy warrants a wiring review. The paired core resolver also sits outside the application import graph. See `docs/AGENT_RESOLVERS.md:93` and `tests/day-load.resolver.test.ts`. |
| `lib/services/longitudinal-calendar-review.service.ts:130` | Only `tests/longitudinal-calendar-review.test.ts` imports this service. No application entry point reaches its longitudinal Calendar review runner. |

One additional test-only service has a documented future consumer. The resolver register reserves `lib/services/imported-intervention-promotion.service.ts:55` for an explicit UI or API. Its test and resolver form an intentional contract. See `docs/AGENT_RESOLVERS.md:121`.

## Unused functions

Cadence still publishes calendar busy times and reads them when the user acts. See `components/timeline/DayProgressTimeline.tsx:351` and `components/briefing/DailyBriefLauncher.tsx:374`. No consumer subscribes through `useBriefCalendarBusy`. Its three private callbacks only serve that hook.

| Source | Private function |
| --- | --- |
| `lib/ui/brief-calendar.ts:30` | `subscribe` |
| `lib/ui/brief-calendar.ts:34` | `snapshot` |
| `lib/ui/brief-calendar.ts:36` | `serverSnapshot` |

These exported functions have no tracked caller in the web app, desktop app, marketing site, MCP day view, scripts or tests. The repository has same-named functions and fields for `updateBehavior`, `moveId`, `shownToday` and `stockBriefMoveReason`. Their references resolve to other declarations.

| Source | Export |
| --- | --- |
| `.agentic/scripts/check-service-operations.mjs:751` | `inspectEvidenceStorage` |
| `.agentic/scripts/check-service-operations.mjs:756` | `inspectProjectedEvidenceStorage` |
| `.agentic/scripts/test-access-preflight.mjs:108` | `containsSecretShape` |
| `components/advisor/AdvisorParts.tsx:455` | `useAdvisorPanelPadding` |
| `components/behaviors/behavior-list-state.ts:136` | `moveId` |
| `components/layout/ScreenFrame.tsx:56` | `PlaceholderPanel` |
| `lib/auth/apple-sign-in.ts:15` | `isAppleRelayAddress` |
| `lib/db/behaviors.repo.ts:221` | `updateBehavior` |
| `lib/db/oauth.repo.ts:439` | `revokeAllOAuthGrants` |
| `lib/db/sourceMatches.repo.ts:103` | `listAllSourceMatches` |
| `lib/db/travelSettings.repo.ts:101` | `readBehaviorWhereKinds` |
| `lib/services/advisor-tips-writer.ts:316` | `shownToday` |
| `lib/services/brief-opening.ts:288` | `stockBriefMoveReason` |
| `lib/services/chat/chat-settings.ts:32` | `chatGoogleCalendarSource` |
| `lib/services/chat/chat-settings.ts:36` | `chatLongitudinalReviewSettings` |
| `lib/services/chat/chat.service.ts:575` | `chatModelPriced` |
| `lib/services/day-load.service.ts:121` | `recordDayLoad` |
| `lib/services/day-load.service.ts:137` | `readDayLoads` |
| `lib/services/day-note.service.ts:38` | `listDayNotesForUser` |
| `lib/services/icloud-calendar-request.ts:475` | `xmlEscape` |
| `lib/ui/brief-calendar.ts:26` | `useBriefCalendarBusy` |
| `lib/ui/connectors.ts:192` | `validateOutlookSnapshotForScope` |
| `scripts/acceptance/web-sites.mjs:296` | `listedChatIds` |
| `scripts/load-test-local-runtime.mjs:157` | `waitForLocalApp` |

## Unused exported values and types

Two desktop constants name implemented feature flags. Code reads the environment variables separately. The sidebar duration appears only in its declaration and a re-export. Some other constants preserve fixture, version or provenance metadata.

| Source | Value |
| --- | --- |
| `apps/desktop/src/alongside.ts:35` | `ALONGSIDE_SWITCH_ENV` |
| `apps/desktop/src/chatgpt/plan-switch.ts:14` | `CHATGPT_PLAN_SWITCH_ENV` |
| `components/layout/sidebar-state.ts:5` | `SIDEBAR_TRANSITION_DURATION_MS` |
| `lib/services/advisor-eval/brief-fixtures.ts:20` | `BRIEF_EVAL_FIXTURE_VERSION` |
| `lib/services/advisor-eval/coach-pairing-fixtures.ts:24` | `COACH_PAIRING_EVAL_FIXTURE_VERSION` |
| `lib/services/ai-settings.service.ts:63` | `AI_SETTINGS_ALL_ON` |
| `lib/services/behavior-change-proposals.service.ts:726` | `SCHEDULE_PROPOSAL_RULES` |
| `lib/services/chat-eval/fake-tools.ts:45` | `CHAT_ONLY_TOOLS` |
| `lib/services/chat-eval/world.ts:12` | `CHAT_EVAL_WORLD_VERSION` |
| `lib/services/daily-brief-instructions.ts:85` | `DURATION_ESTIMATE_RECIPE_VERSION` |
| `lib/services/daily-brief-instructions.ts:86` | `DURATION_ESTIMATE_RECIPE_VERSION_WHERE` |
| `lib/services/outlook-calendar-windows-zones.ts:8` | `OUTLOOK_WINDOWS_ZONES_SHA256` |

| Source | Type |
| --- | --- |
| `lib/db/oauth.repo.ts:19` | `OAuthRateLimitAction` |
| `lib/services/advisor-eval/coach-grader.ts:14` | `CoachGradeCriterion` |
| `lib/services/hevy.service.ts:239` | `HevyActivityRefresh` |
| `lib/types/database.ts:56` | `LaunchRateLimit` |
| `lib/types/database.ts:57` | `TravelSettingsRow` |
| `lib/types/database.ts:59` | `NewCategory` |
| `lib/types/database.ts:63` | `NewBehaviorSchedule` |
| `lib/types/database.ts:64` | `NewBehaviorScheduleSlot` |
| `lib/types/database.ts:77` | `NewPushSubscription` |
| `lib/types/database.ts:79` | `CategoryUpdate` |
| `lib/types/database.ts:81` | `BehaviorDefinitionEventUpdate` |
| `lib/types/database.ts:83` | `BehaviorScheduleUpdate` |
| `lib/types/database.ts:84` | `BehaviorScheduleSlotUpdate` |
| `lib/types/database.ts:86` | `OccurrenceSyncStateUpdate` |
| `lib/types/database.ts:87` | `OccurrenceTimeSessionUpdate` |
| `lib/types/database.ts:89` | `OccurrenceStatusEventUpdate` |
| `lib/types/database.ts:90` | `BehaviorLogImportRunUpdate` |
| `lib/types/database.ts:92` | `BehaviorLogImportRecordMappingUpdate` |
| `lib/types/database.ts:94` | `ImportedInterventionUpdate` |
| `lib/types/database.ts:95` | `ImportedNoteUpdate` |
| `lib/types/database.ts:97` | `PushSubscriptionUpdate` |
| `lib/types/google-calendar.ts:4` | `CalendarPurposeWireParam` |
| `packages/mcp-views/src/contract.ts:70` | `HostTheme` |

## Package contracts and historical fixtures

The `@cadence/core` package exposes the following 28 symbols through its subpaths. The scan found no in-repository reader. Consumers outside this checkout are unverified. The frozen ChatGPT adapter also retains `generateOpenAIDurationEstimates` at `scripts/chatgpt-plan-spike-hosted-adapter.ts:39` for historical reproduction.

| Source | Export |
| --- | --- |
| `packages/core/src/integration/domain.ts:309` | `SUB_BEHAVIOR_MEANING` |
| `packages/core/src/integration/domain.ts:482` | `CategoryOutput` |
| `packages/core/src/integration/domain.ts:483` | `RecurrenceInput` |
| `packages/core/src/integration/domain.ts:484` | `TimeEntryInput` |
| `packages/core/src/integration/domain.ts:515` | `PeriodSummaryOutput` |
| `packages/core/src/integration/domain.ts:516` | `PeriodOutput` |
| `packages/core/src/integration/limits.ts:64` | `IntegrationLimits` |
| `packages/core/src/integration/scopes.ts:20` | `IntegrationAgentScope` |
| `packages/core/src/integration/version.ts:4` | `IntegrationContractVersion` |
| `packages/core/src/notices/index.ts:78` | `isNoticeId` |
| `packages/core/src/resolvers/advice-matcher.resolver.ts:25` | `ADVICE_MATCHER_VERSION` |
| `packages/core/src/resolvers/chat-starters.resolver.ts:14` | `CHAT_STARTERS_VERSION` |
| `packages/core/src/services/advice-library.ts:297` | `ADVICE_LIBRARY_VERSION` |
| `packages/core/src/services/behavior-change-proposal.ts:64` | `OPEN_BEHAVIOR_CHANGE_STATUSES` |
| `packages/core/src/services/behavior-values.ts:82` | `recurrenceRuleToJson` |
| `packages/core/src/services/occurrence-sync.ts:117` | `isOccurrenceSyncHorizonCovered` |
| `packages/core/src/services/travel-habits.ts:395` | `TRAVEL_HABIT_SYNC_KEYS` |
| `packages/core/src/types/advice-cards.ts:131` | `AdviceFactValue` |
| `packages/core/src/types/advisor-day-context.ts:69` | `AdvisorDayContextErrorV1` |
| `packages/core/src/types/advisor-day-context.ts:298` | `AdvisorDayContextVersion` |
| `packages/core/src/types/advisor-tips.ts:146` | `AdvisorTipReactionRequest` |
| `packages/core/src/types/behavior-change-proposals.ts:77` | `ScheduleProposalAnswerRequest` |
| `packages/core/src/types/chat.ts:56` | `CHAT_CONFIRM_TTL_MINUTES` |
| `packages/core/src/types/chat.ts:74` | `ChatConfirmRequest` |
| `packages/core/src/types/chat.ts:85` | `ChatUndoRequest` |
| `packages/core/src/types/database.ts:19` | `DefaultCategoryName` |
| `packages/core/src/types/sub-behavior.ts:4` | `SUB_BEHAVIOR_MAX_DEPTH` |
| `packages/core/src/types/travel.ts:10` | `TravelLocation` |

## Exports used inside their defining module

The scan also found 1,014 named exports with local reads and no mention in another JavaScript, TypeScript or Astro source file. Their implementations have callers or type users. Only their export visibility is a candidate. The accompanying TSV lists each file, line, name and declaration kind. The list omits framework routes, generated declarations, default exports and package contracts.

## Coverage and limits

- The TypeScript 6 compiler API analyzed 1,738 tracked JavaScript and TypeScript implementation files. It checked 7,339 exported declarations and 12,219 named function declarations or function-valued variables. The audit also checked imports and identifier occurrences in 14 Astro files. Source came from commit `6aa6f579`.
- The file graph followed relative paths, Cadence workspace exports, the `@/` alias, static imports, re-exports, and dynamic imports with literal paths. It seeded 129 framework, page, configuration, worker and HTML entry points and reached 884 modules. Tests supplied evidence separately.
- Cross-checks covered text-only references, Astro templates, Tauri and Vite entry points, Next route conventions, operator commands and code invoked through the macOS JavaScript automation bridge. The audit excluded vendored skill code, generated interfaces and the generated day-view bundle from candidate rows.
- A lexical pass covered 38 Rust files, four Objective-C files, two Swift files and 47 Python files. It found no additional unreferenced named function after accounting for Rust FFI, framework callbacks and Locust tasks. Python's `HTMLParser` calls `handle_data`. The scan did not measure native or production execution.
- Reflection, computed paths, external imports, untracked scripts and manual invocations can create consumers. The symbol census excluded CSS, assets, SQL objects and dynamically constructed references. Separate checks below cover SQL functions and class methods. The [public asset scan](vendored-and-assets.md) covers tracked media.

## Database compatibility function

We checked named SQL functions across 175 migrations against tracked application and SQL references. One superseded public function has no current application caller. Cadence retains `public.consume_travel_route_quota()` and its counters as pilot history. SQL smoke tests still call it. The replacement is `public.reserve_travel_provider_spend`. See `supabase/migrations/20261017150000_travel_monthly_budget.sql:125`. Dynamic external database callers remain unverified.

## Class methods

Three methods and one getter had no tracked caller. Two belong to the desktop app. Two belong to Cadence’s acceptance and integration tests.

| Source | Candidate | Evidence |
| --- | --- | --- |
| `apps/desktop/src/calendar/coordinator.ts:23` | `DesktopCalendarCoordinator.read()` | The Google Calendar hook reads offline data through `cache.readCurrent()` at `use-google-calendar.ts:78`. The hook, settings panel, and calendar tests call the coordinator’s `refresh()` and `clear()`. The other `read()` calls at lines 24 and 42 belong to the cache. |
| `apps/desktop/src/calendar/connector-coordinator.ts:36` | `DesktopConnectorSnapshots.provider` getter | The coordinator reads the provider from `this.rules.provider` internally. The Outlook, iCloud and Hevy callers use snapshot methods. None reads this getter. Construction sites are in `apps/desktop/src/calendar/use-connectors.ts:68`. |
| `scripts/acceptance/test-account-sessions.mjs:49` | `Secret.equals()` | No acceptance runner or test calls this comparator. The other acceptance code using `.equals()` compares Buffers. The grant flows call `reveal()` directly. JSON, string and inspection hooks have runtime consumers. |
| `tests/calendar-google-sign-in.local-integration.test.ts:84` | `Browser.cookies()` | This test defines a local Browser class. Its request method reads and maintains its cookie jar. No test or helper calls the separate accessor. |

The TypeScript compiler API scanned 1,738 source files and found 286 class members across 191 classes. The pass included methods, accessors and function-valued fields. Reference checks covered property access, literal bracket access and destructuring. Manual review excluded interface implementations, React lifecycle methods, built-in callbacks and test doubles. A lexical check of 39 inherent Rust methods across 38 Rust files found no additional high-confidence candidates. Dynamic access and external consumers remain unverified.
