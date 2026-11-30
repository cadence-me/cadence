# Dead-code candidates

The clearest product finding is a Settings preference for weekly or monthly calendar review whose execution service has only a test caller. The scan also found 19 exported functions, 18 exported values and 38 exported types with no named in-repository reader. These are candidates for review. No source, flag or data was deleted.

## Files and feature wiring

| File | Evidence |
| --- | --- |
| [longitudinal-calendar-review.service.ts](../lib/services/longitudinal-calendar-review.service.ts#L130) | Only `tests/longitudinal-calendar-review.test.ts` calls `runLongitudinalCalendarReviewForUser`. The Settings checkbox and cadence selector render, save and reload the preference. The checked-in cron configuration and route code supply no caller for the review. The migration defines preference persistence. The plan explicitly describes a cron integration. [Settings](../components/briefing/DailyBriefSettingsPanel.tsx#L285) · [Plan](../docs/plans/2026-11-25-google-workspace-mcp-migration.md#L88) |
| [day-load.service.ts](../lib/services/day-load.service.ts#L18) | Three test files import the module. Its comment describes the coach recording a daily load, but no production import or call to this TypeScript writer appeared. `recordDayLoad` and `readDayLoads` had zero named callers including tests. This finding concerns the adapter only. |
| [imported-intervention-promotion.service.ts](../lib/services/imported-intervention-promotion.service.ts#L55) | Only `tests/imported-intervention-promotion.test.ts` imports the service. Ticket 028 describes an opt-in flow and names the service. The source could represent unfinished integration. [Ticket 028](../docs/TICKETS.md#L1270) |
| [lib/types/sub-behavior.ts](../lib/types/sub-behavior.ts) | This one-line compatibility export has one direct importer, `tests/sub-behavior.resolver.test.ts`. Its core types have other consumers. |
| [finalize-interaction-audit-results.mjs](../scripts/finalize-interaction-audit-results.mjs#L6) | A one-off finalizer hardcodes the July 22 audit and requires its pre-remediation state. The committed evidence already records its post-remediation state. No tracked command, workflow or runbook refers to this script by filename. It may still serve historical replay. [Recorded state](../docs/qa/interaction-audit-2026-07-22/results.json#L4) |

## Feature flags

* **Dormant setting path.** The weekly/monthly review preference above has live UI and storage. The execution path in this checkout ends at the tested service. Static evidence cannot establish any external scheduler.
* **Abandoned flag name.** `CADENCE_ADVISOR_AVATAR_MOTION` appears in the earlier plan and ticket. The recorded shipping decision explicitly enables motion without that gate. It has no runtime flag definition or read to remove. [Decision in the plan](../docs/plans/2026-11-21-advisor-avatar.md#L161)
* **Unused constants for active flags.** `ALONGSIDE_SWITCH_ENV` and `CHATGPT_PLAN_SWITCH_ENV` have zero readers. The associated switches read `import.meta.env.VITE_CADENCE_ALONGSIDE` and `import.meta.env.VITE_CADENCE_CHATGPT_PLAN` directly. Both gates control runtime paths in the built Mac app. [Alongside](../apps/desktop/src/alongside.ts#L35) · [ChatGPT plan](../apps/desktop/src/chatgpt/plan-switch.ts#L14)
* The checked-in sign-in, test-login, connector-completion, server Alongside, MCP, MCP Apps, leave-reminder, device-model, travel, weather and Google Calendar AI transport gates have code readers. The six `CADENCE_DISABLE_*` switches use a dynamic key lookup. This audit checked source use only. [Circuit-breaker key map and lookup](../lib/security/launch-circuit-breakers.ts#L33)

## Exported functions

Each function name appears as an identifier only at its declaration across the files scanned, including tests. The frozen ChatGPT spike adapter preserves a historical implementation. The calendar store's private `subscribe`, `snapshot` and `serverSnapshot` helpers are referenced only by the unused `useBriefCalendarBusy` hook. Its imperative getter and publisher do have callers. [Calendar store](../lib/ui/brief-calendar.ts#L26)

| Declaration | Export |
| --- | --- |
| [components/advisor/AdvisorParts.tsx L455](../components/advisor/AdvisorParts.tsx#L455) | `useAdvisorPanelPadding` |
| [components/layout/ScreenFrame.tsx L56](../components/layout/ScreenFrame.tsx#L56) | `PlaceholderPanel` |
| [lib/auth/apple-sign-in.ts L15](../lib/auth/apple-sign-in.ts#L15) | `isAppleRelayAddress` |
| [lib/db/oauth.repo.ts L439](../lib/db/oauth.repo.ts#L439) | `revokeAllOAuthGrants` |
| [lib/db/sourceMatches.repo.ts L103](../lib/db/sourceMatches.repo.ts#L103) | `listAllSourceMatches` |
| [lib/db/travelSettings.repo.ts L101](../lib/db/travelSettings.repo.ts#L101) | `readBehaviorWhereKinds` |
| [lib/services/chat/chat-settings.ts L32](../lib/services/chat/chat-settings.ts#L32) | `chatGoogleCalendarSource` |
| [lib/services/chat/chat-settings.ts L36](../lib/services/chat/chat-settings.ts#L36) | `chatLongitudinalReviewSettings` |
| [lib/services/chat/chat.service.ts L575](../lib/services/chat/chat.service.ts#L575) | `chatModelPriced` |
| [lib/services/day-load.service.ts L121](../lib/services/day-load.service.ts#L121) | `recordDayLoad` |
| [lib/services/day-load.service.ts L137](../lib/services/day-load.service.ts#L137) | `readDayLoads` |
| [lib/services/day-note.service.ts L38](../lib/services/day-note.service.ts#L38) | `listDayNotesForUser` |
| [lib/services/icloud-calendar-request.ts L475](../lib/services/icloud-calendar-request.ts#L475) | `xmlEscape` |
| [lib/ui/brief-calendar.ts L26](../lib/ui/brief-calendar.ts#L26) | `useBriefCalendarBusy` |
| [lib/ui/connectors.ts L192](../lib/ui/connectors.ts#L192) | `validateOutlookSnapshotForScope` |
| [packages/core/src/notices/index.ts L78](../packages/core/src/notices/index.ts#L78) | `isNoticeId` |
| [scripts/acceptance/web-sites.mjs L296](../scripts/acceptance/web-sites.mjs#L296) | `listedChatIds` |
| [scripts/chatgpt-plan-spike-hosted-adapter.ts L39](../scripts/chatgpt-plan-spike-hosted-adapter.ts#L39) | `generateOpenAIDurationEstimates` |
| [scripts/load-test-local-runtime.mjs L157](../scripts/load-test-local-runtime.mjs#L157) | `waitForLocalApp` |

## Exported values

Some entries encode intended contracts or version labels. For example, `CHAT_CONFIRM_TTL_MINUTES` is only mentioned in a comment outside its declaration. Chat currently enforces expiration using a separate constant. [Enforced timeout](../lib/services/chat/chat-turn.ts#L113)

| Declaration | Export |
| --- | --- |
| [apps/desktop/src/alongside.ts L35](../apps/desktop/src/alongside.ts#L35) | `ALONGSIDE_SWITCH_ENV` |
| [apps/desktop/src/chatgpt/plan-switch.ts L14](../apps/desktop/src/chatgpt/plan-switch.ts#L14) | `CHATGPT_PLAN_SWITCH_ENV` |
| [lib/services/advisor-eval/brief-fixtures.ts L20](../lib/services/advisor-eval/brief-fixtures.ts#L20) | `BRIEF_EVAL_FIXTURE_VERSION` |
| [lib/services/advisor-eval/coach-pairing-fixtures.ts L24](../lib/services/advisor-eval/coach-pairing-fixtures.ts#L24) | `COACH_PAIRING_EVAL_FIXTURE_VERSION` |
| [lib/services/ai-settings.service.ts L63](../lib/services/ai-settings.service.ts#L63) | `AI_SETTINGS_ALL_ON` |
| [lib/services/behavior-change-proposals.service.ts L726](../lib/services/behavior-change-proposals.service.ts#L726) | `SCHEDULE_PROPOSAL_RULES` |
| [lib/services/chat-eval/fake-tools.ts L45](../lib/services/chat-eval/fake-tools.ts#L45) | `CHAT_ONLY_TOOLS` |
| [lib/services/chat-eval/world.ts L12](../lib/services/chat-eval/world.ts#L12) | `CHAT_EVAL_WORLD_VERSION` |
| [lib/services/daily-brief-instructions.ts L85](../lib/services/daily-brief-instructions.ts#L85) | `DURATION_ESTIMATE_RECIPE_VERSION` |
| [lib/services/daily-brief-instructions.ts L86](../lib/services/daily-brief-instructions.ts#L86) | `DURATION_ESTIMATE_RECIPE_VERSION_WHERE` |
| [lib/services/outlook-calendar-windows-zones.ts L8](../lib/services/outlook-calendar-windows-zones.ts#L8) | `OUTLOOK_WINDOWS_ZONES_SHA256` |
| [packages/core/src/integration/domain.ts L309](../packages/core/src/integration/domain.ts#L309) | `SUB_BEHAVIOR_MEANING` |
| [packages/core/src/resolvers/advice-matcher.resolver.ts L25](../packages/core/src/resolvers/advice-matcher.resolver.ts#L25) | `ADVICE_MATCHER_VERSION` |
| [packages/core/src/resolvers/chat-starters.resolver.ts L14](../packages/core/src/resolvers/chat-starters.resolver.ts#L14) | `CHAT_STARTERS_VERSION` |
| [packages/core/src/services/advice-library.ts L297](../packages/core/src/services/advice-library.ts#L297) | `ADVICE_LIBRARY_VERSION` |
| [packages/core/src/services/behavior-change-proposal.ts L64](../packages/core/src/services/behavior-change-proposal.ts#L64) | `OPEN_BEHAVIOR_CHANGE_STATUSES` |
| [packages/core/src/services/travel-habits.ts L395](../packages/core/src/services/travel-habits.ts#L395) | `TRAVEL_HABIT_SYNC_KEYS` |
| [packages/core/src/types/chat.ts L56](../packages/core/src/types/chat.ts#L56) | `CHAT_CONFIRM_TTL_MINUTES` |

## Exported types

These declarations have no named source consumer. Shared request types and database aliases can still document a contract. Type-only exports add no runtime code.

| Declaration | Export |
| --- | --- |
| [lib/db/oauth.repo.ts L19](../lib/db/oauth.repo.ts#L19) | `OAuthRateLimitAction` |
| [lib/services/advisor-eval/coach-grader.ts L14](../lib/services/advisor-eval/coach-grader.ts#L14) | `CoachGradeCriterion` |
| [lib/services/hevy.service.ts L239](../lib/services/hevy.service.ts#L239) | `HevyActivityRefresh` |
| [lib/types/database.ts L56](../lib/types/database.ts#L56) | `LaunchRateLimit` |
| [lib/types/database.ts L59](../lib/types/database.ts#L59) | `NewCategory` |
| [lib/types/database.ts L63](../lib/types/database.ts#L63) | `NewBehaviorSchedule` |
| [lib/types/database.ts L64](../lib/types/database.ts#L64) | `NewBehaviorScheduleSlot` |
| [lib/types/database.ts L77](../lib/types/database.ts#L77) | `NewPushSubscription` |
| [lib/types/database.ts L79](../lib/types/database.ts#L79) | `CategoryUpdate` |
| [lib/types/database.ts L81](../lib/types/database.ts#L81) | `BehaviorDefinitionEventUpdate` |
| [lib/types/database.ts L83](../lib/types/database.ts#L83) | `BehaviorScheduleUpdate` |
| [lib/types/database.ts L84](../lib/types/database.ts#L84) | `BehaviorScheduleSlotUpdate` |
| [lib/types/database.ts L86](../lib/types/database.ts#L86) | `OccurrenceSyncStateUpdate` |
| [lib/types/database.ts L87](../lib/types/database.ts#L87) | `OccurrenceTimeSessionUpdate` |
| [lib/types/database.ts L89](../lib/types/database.ts#L89) | `OccurrenceStatusEventUpdate` |
| [lib/types/database.ts L90](../lib/types/database.ts#L90) | `BehaviorLogImportRunUpdate` |
| [lib/types/database.ts L92](../lib/types/database.ts#L92) | `BehaviorLogImportRecordMappingUpdate` |
| [lib/types/database.ts L94](../lib/types/database.ts#L94) | `ImportedInterventionUpdate` |
| [lib/types/database.ts L95](../lib/types/database.ts#L95) | `ImportedNoteUpdate` |
| [lib/types/database.ts L97](../lib/types/database.ts#L97) | `PushSubscriptionUpdate` |
| [lib/types/google-calendar.ts L4](../lib/types/google-calendar.ts#L4) | `CalendarPurposeWireParam` |
| [packages/core/src/integration/domain.ts L482](../packages/core/src/integration/domain.ts#L482) | `CategoryOutput` |
| [packages/core/src/integration/domain.ts L483](../packages/core/src/integration/domain.ts#L483) | `RecurrenceInput` |
| [packages/core/src/integration/domain.ts L484](../packages/core/src/integration/domain.ts#L484) | `TimeEntryInput` |
| [packages/core/src/integration/domain.ts L515](../packages/core/src/integration/domain.ts#L515) | `PeriodSummaryOutput` |
| [packages/core/src/integration/domain.ts L516](../packages/core/src/integration/domain.ts#L516) | `PeriodOutput` |
| [packages/core/src/integration/limits.ts L64](../packages/core/src/integration/limits.ts#L64) | `IntegrationLimits` |
| [packages/core/src/integration/scopes.ts L20](../packages/core/src/integration/scopes.ts#L20) | `IntegrationAgentScope` |
| [packages/core/src/integration/version.ts L4](../packages/core/src/integration/version.ts#L4) | `IntegrationContractVersion` |
| [packages/core/src/types/advice-cards.ts L131](../packages/core/src/types/advice-cards.ts#L131) | `AdviceFactValue` |
| [packages/core/src/types/advisor-day-context.ts L69](../packages/core/src/types/advisor-day-context.ts#L69) | `AdvisorDayContextErrorV1` |
| [packages/core/src/types/advisor-day-context.ts L298](../packages/core/src/types/advisor-day-context.ts#L298) | `AdvisorDayContextVersion` |
| [packages/core/src/types/advisor-tips.ts L146](../packages/core/src/types/advisor-tips.ts#L146) | `AdvisorTipReactionRequest` |
| [packages/core/src/types/behavior-change-proposals.ts L77](../packages/core/src/types/behavior-change-proposals.ts#L77) | `ScheduleProposalAnswerRequest` |
| [packages/core/src/types/chat.ts L74](../packages/core/src/types/chat.ts#L74) | `ChatConfirmRequest` |
| [packages/core/src/types/chat.ts L85](../packages/core/src/types/chat.ts#L85) | `ChatUndoRequest` |
| [packages/core/src/types/travel.ts L10](../packages/core/src/types/travel.ts#L10) | `TravelLocation` |
| [packages/mcp-views/src/contract.ts L70](../packages/mcp-views/src/contract.ts#L70) | `HostTheme` |

## Coverage and exclusions

The reference scan covered 1,822 tracked JavaScript, TypeScript and Astro files at commit `97a101b0e2fe`. It resolved relative imports, named package subpaths, root aliases, re-exports and literal dynamic imports. The declaration scan used TypeScript syntax nodes, counted references in tests and tooling, and included identifier text in Astro. It checked the candidate names against tracked docs, configuration, integration assets and other source languages for string-based consumption. To check an entry, run `git grep -nw '<symbol>' -- . ':(exclude)dependency-audit'` and inspect any comment, docs or generated matches.

Next.js and Astro route conventions, Vite HTML script entries, ambient declarations, the generated Supabase `Constants`, public package subpaths and test-only evaluation harnesses have independent reasons to exist. The three resolver compatibility files without static imports are registered in `scripts/check-resolvers.mjs`. The three apparently uncalled JavaScript `run` functions in `scripts/test-device-ax` are AppleScript automation entry points. MCP fixtures bundle an explicit entry script, and plugin skills are consumed as file assets. No such entry point was classified as an orphan. [Resolver registry](../scripts/check-resolvers.mjs#L82) · [Automation invocation](../scripts/test-device.mjs#L226) · [Fixture build](../scripts/build-mcp-hosted-fixtures.mjs#L67)

A secondary name scan of native and Python functions found no additional high-confidence candidate. Python's `_DocumentParser.handle_data` is a standard library callback. External imports, computed property names, manual invocations, SQL callers, and runtime usage in deployed clients are limits of static analysis. Shared names, exports used only within their own module, and mutually dependent unused code can evade the declaration-only test.

## Exports used within their declaring file

Knip 6.49.0 reported exports without a statically resolved importer. A name search retained 479 declarations with matches only in the declaring file. The CSV marks 475 for visibility review. Same-file matches can include comments. Dynamic and external consumers still require individual review. [Visibility classifications](module-local-exports.csv)

The other four are **Next.js Server Actions**. The export page passes two dispatcher actions to its forms. Those dispatchers call the four preview/apply functions for import and restore. All four exports are named in the production build’s `.next/server/server-reference-manifest.json`. The framework consumes these exports, even though an importer search sees only same-file calls. [Export page](../app/(app)/export/page.tsx#L106) · [Server Actions](../app/(app)/export/actions.ts#L18)

## Stale configuration candidates

* The root manifest allows install scripts for `agentmail-cli@0.7.12` and `unrs-resolver@1.12.2`. Neither exact version occurs in the starting or resulting lock. AgentMail moved from 1.10.0 to 1.10.2 and unrs-resolver is 1.13.0 in both snapshots. The entries are version-specific install permissions. Repointing either one would grant that version permission to run scripts. Both entries were preserved. [Install-script permissions](../package.json#L167) · [npm inventory](npm.csv)
* `GOOGLE_CALENDAR_AGENT_RETIRE_SECRET` is a credential name left in the environment template. Its one-off endpoint was retired and there is no tracked executable reader. The old runbook describes removing the credential. [Environment template](../.env.example#L411) · [Retirement record](../docs/OPERATIONS.md#L3050)
