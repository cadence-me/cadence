# Ticket 394 — Test Suite Runtime, Isolation, and Migration Audit

Date: 2026-12-07  
Branch: `t3/cut-test-runtime-and-noise` (PR #494, base `origin/main` @ `90d09d87`)

## Reproducible Benchmark Conditions & Results

- **Hardware:** Apple M5 Max (`arm64`, 18 logical CPUs), macOS Darwin 27.2.0 (`RELEASE_ARM64_T6050`)
- **Runtime:** Node `v24.22.2` (`PATH="/opt/homebrew/opt/node@24/bin:$PATH"`), Vitest `5.1.2`
- **Method:** Full suite timed with `/usr/bin/time -p npm run test`; baseline measured on `origin/main` (`90d09d87`), final measured after 1 warm-up run followed by 3 consecutive runs, plus exact 3-shard CI reproduction (`npx vitest run --shard=1/3..3/3`).

| Metric | Baseline (`origin/main`) | Final (`t3/cut-test-runtime-and-noise`) | Delta |
|---|---:|---:|---:|
| `npm run test` wall-clock (cool run, `/usr/bin/time -p`) | 48.69s real / 48.09s Vitest | 14.61s real / 14.04s Vitest | -70.0% real / -70.8% Vitest |
| `npm run test` wall-clock (back-to-back 3-run median after 3 shards + warm-up) | 48.69s real / 48.09s Vitest | 16.47s real / 15.99s Vitest (runs: 15.89s, 16.71s, 16.47s) | -66.2% real / -66.8% Vitest |
| CI Shard 1/3 (`npx vitest run --shard=1/3`) | — | 164 files, 2,698 passed / 9 skipped, 6.66s Vitest (7.16s real) | Pass |
| CI Shard 2/3 (`npx vitest run --shard=2/3`) | — | 164 files, 2,556 passed, 6.24s Vitest (6.78s real) | Pass |
| CI Shard 3/3 (`npx vitest run --shard=3/3`) | — | 164 files, 3,476 passed / 6 skipped, 5.64s Vitest (6.16s real) | Pass |
| Default `npm run test` collected files (`vitest list`) | 533 | 492 (`228` `node-shared`, `264` `isolated`) | -41 gated/always-skip files |
| `vitest list --filesOnly --json` consistency (`default` / `--maxWorkers 2` / `--maxWorkers=2`) | — | `492` / `492` / `492` | Identical |
| Total `tests/**/*.test.*` files | 694 | 545 (`-150` removed, `+1` `tests/vitest-config.test.ts`) | -149 (-21.5%) |
| Total `tests/**/*.test.*` LOC | 164,444 | 132,956 | -31,488 (-19.1%) |
| Total `tests/helpers/*` files / LOC | 23 / 1,806 | 35 / 3,302 | +12 / +1,496 |
| Net `tests/` LOC (tests + helpers) | 166,250 | 136,258 | -29,992 (-18.0%) |

### macOS Native Acceptance Evidence (`desktop-release-acceptance.test.ts`)

- Command: `PATH="/opt/homebrew/opt/node@24/bin:$PATH" npx vitest run tests/desktop-release-acceptance.test.ts`
- Host: macOS `arm64` (Apple M5 Max, Darwin 27.2.0, Node `v24.22.2`)
- Result: **1 passed (1), 72 passed (72), 542ms**
- CI automation: `.github/workflows/desktop-native.yml` now triggers on changes to `scripts/desktop-release-acceptance.{mjs,d.mts}` and `tests/desktop-release-acceptance.test.ts` and runs `npx vitest run tests/desktop-release-acceptance.test.ts` in the `macos-15` `native` job.

### Coverage Trade-off Note

We intentionally stopped at **-19.1% test LOC** rather than forcing a 40% line cut. Deleting another ~34k lines would have required removing real domain resolver invariants, RPC/SQL/portability contracts, or UI regression assertions.

## Old-to-New Test Suite Migration Inventory

Total removed files: **150** (**113** merged into surviving suites, **37** retired static-text / immutable-migration / redundant markup guards).

### Merged Suites (113 files)

Run any relocated test with `npx vitest run <destination>`.

| Removed file | Merged destination |
|---|---|
| `tests/acceptance-archive-by-ledger-main.test.mjs` | `tests/acceptance-archive-by-ledger.test.mjs` |
| `tests/account-sync-contract.test.ts` | `tests/desktop-account-sync-adapter.test.ts` |
| `tests/advice-card-alongside.test.ts` | `tests/advice-library.test.ts` |
| `tests/advisor-day-context-moves.test.ts` | `tests/advisor-day-context.service.test.ts` |
| `tests/advisor-day-context-route.test.ts` | `tests/advisor-day-context.service.test.ts` |
| `tests/advisor-grader.test.ts` | `tests/advisor-eval.test.ts` |
| `tests/alert-notice.test.tsx` | `tests/notices.test.tsx` |
| `tests/alongside-flag.migrations.test.ts` | `tests/alongside-overlap.resolver.test.ts` |
| `tests/alongside-pairing.chat.test.ts` | `tests/chat-turn.test.ts` |
| `tests/behavior-configuration-events.repo.test.ts` | `tests/behavior-definition-events.repo.test.ts` |
| `tests/behavior-create.service.test.ts` | `tests/behavior-definition.service.test.ts` |
| `tests/behavior-length.service.test.ts` | `tests/behavior-change-proposal.test.ts` |
| `tests/behaviorlog-capacity.test.ts` | `tests/behaviorlog-import-notes.test.ts` |
| `tests/behaviorlog-day-note-store.test.ts` | `tests/behaviorlog-import-notes.test.ts` |
| `tests/behaviorlog-existing-instants.test.ts` | `tests/behaviorlog-import-notes.test.ts` |
| `tests/behaviorlog-import-intervention-history.test.ts` | `tests/behaviorlog-import-write.service.test.ts` |
| `tests/behaviorlog-import-interventions.test.ts` | `tests/behaviorlog-import-notes.test.ts` |
| `tests/behaviorlog-import-merge-preview.test.ts` | `tests/behaviorlog-import-notes.test.ts` |
| `tests/behaviorlog-period.service.test.ts` | `tests/period.service.test.ts` |
| `tests/behaviorlog-restore.service.test.ts` | `tests/behaviorlog-restore-apply.service.test.ts` |
| `tests/brief-day-notes.test.ts` | `tests/brief-periods.test.ts` |
| `tests/brief-travel-guidance.test.ts` | `tests/brief-routine-moves.test.ts` |
| `tests/briefing-analysis-pipeline.test.ts` | `tests/briefing-pipeline.test.ts` |
| `tests/briefing-bench-budget.test.ts` | `tests/briefing-sequence.test.ts` |
| `tests/briefing-bench-review.test.ts` | `tests/briefing-workbench-generation.test.ts` |
| `tests/briefing-completion-timing.test.ts` | `tests/briefing-pipeline.test.ts` |
| `tests/briefing-estimate-review.test.ts` | `tests/briefing-workbench-generation.test.ts` |
| `tests/briefing-fixtures.test.ts` | `tests/briefing-config.test.ts` |
| `tests/briefing-ontology.test.ts` | `tests/briefing-pipeline.test.ts` |
| `tests/briefing-recipe-v1-1.test.ts` | `tests/briefing-config.test.ts` |
| `tests/briefing-recipe-v1-2.test.ts` | `tests/briefing-config.test.ts` |
| `tests/briefing-references.test.ts` | `tests/advice-library.test.ts` |
| `tests/briefing-review.test.ts` | `tests/briefing-pipeline.test.ts` |
| `tests/briefing-travel-candidates.test.ts` | `tests/briefing-travel.test.ts` |
| `tests/briefing-workbench-guide.dom.test.tsx` | `tests/briefing-days.dom.test.tsx` |
| `tests/calendar-event-place.boundary.test.ts` | `tests/calendar-event-place.test.ts` |
| `tests/chat-advice.test.ts` | `tests/advice-library.test.ts` |
| `tests/chat-eval.test.ts` | `tests/chat-client-state.test.ts` |
| `tests/chat-google-calendar-retention.test.ts` | `tests/chat-retention.test.ts` |
| `tests/chat-past-calendar-drilldown.test.ts` | `tests/chat-retention.test.ts` |
| `tests/chat-source-log.test.ts` | `tests/chat-turn.test.ts` |
| `tests/chat-sub-behaviors.test.ts` | `tests/chat-client-state.test.ts` |
| `tests/chat-travel-organizing.test.ts` | `tests/chat-travel-horizon.test.ts` |
| `tests/connector-completion-job.service.test.ts` | `tests/connector-refresh-failure.test.ts` |
| `tests/connector-service-deadline.test.ts` | `tests/connector-refresh-failure.test.ts` |
| `tests/correctness-audit/connectors-google.test.ts` | `tests/google-calendar-provider.test.ts` |
| `tests/correctness-audit/connectors-hevy.test.ts` | `tests/hevy-provider.test.ts` |
| `tests/correctness-audit/desktop-account.test.ts` | `tests/desktop-account-sync-adapter.test.ts` |
| `tests/correctness-audit/desktop-period-restore.test.ts` | `tests/desktop-alongside-portability.test.ts` |
| `tests/correctness-audit/reminders.test.ts` | `tests/reminder.service.test.ts` |
| `tests/correctness-audit/writes-calendar-autosave.test.ts` | `tests/google-calendar-panel.dom.test.tsx` |
| `tests/daily-brief-alongside.test.ts` | `tests/daily-brief.service.test.ts` |
| `tests/daily-brief-chatgpt-plan.test.ts` | `tests/daily-brief-consumer.test.ts` |
| `tests/daily-brief-instructions.test.ts` | `tests/daily-brief-production-pin.test.ts` |
| `tests/daily-brief-prepare-validate.test.ts` | `tests/daily-brief-consumer.test.ts` |
| `tests/daily-brief-sources.test.ts` | `tests/daily-brief.repo.test.ts` |
| `tests/daily-brief-telemetry.test.ts` | `tests/daily-brief-consumer.test.ts` |
| `tests/day-notes-repo-paging.test.ts` | `tests/note-shortcuts.repo.test.ts` |
| `tests/day-progress-bench.dom.test.tsx` | `tests/day-progress-timeline.dom.test.tsx` |
| `tests/desktop-account-section-state.test.ts` | `tests/desktop-settings-ui.test.tsx` |
| `tests/desktop-account-sync-ui.test.tsx` | `tests/desktop-settings-ui.test.tsx` |
| `tests/desktop-auth-idle.test.ts` | `tests/desktop-auth.test.tsx` |
| `tests/desktop-auth-pkce-storage.test.ts` | `tests/desktop-auth.test.tsx` |
| `tests/desktop-auth-stray-callback.test.ts` | `tests/desktop-auth-upgrade.test.ts` |
| `tests/desktop-behaviorlog-day-notes.test.ts` | `tests/desktop-alongside-portability.test.ts` |
| `tests/desktop-brief-routine-moves.dom.test.tsx` | `tests/desktop-chat.dom.test.tsx` |
| `tests/desktop-calendar-hook.dom.test.tsx` | `tests/desktop-connectors-hook.dom.test.tsx` |
| `tests/desktop-chatgpt-plan.dom.test.tsx` | `tests/desktop-settings-groups.dom.test.tsx` |
| `tests/desktop-daily-brief.test.ts` | `tests/desktop-alongside.test.ts` |
| `tests/desktop-first-link-travel.test.ts` | `tests/desktop-first-account-link.test.tsx` |
| `tests/desktop-local-day.test.ts` | `tests/desktop-navigation.test.ts` |
| `tests/desktop-location-permission.dom.test.ts` | `tests/desktop-native-spike.test.ts` |
| `tests/desktop-native-coverage-probe.test.ts` | `tests/desktop-native-spike.test.ts` |
| `tests/desktop-opportunity-contract.test.ts` | `tests/desktop-store-contract.test.ts` |
| `tests/desktop-run-actions.test.ts` | `tests/desktop-sub-behaviors.test.ts` |
| `tests/desktop-run-ui.dom.test.tsx` | `tests/desktop-opportunity.dom.test.tsx` |
| `tests/desktop-source-links.test.tsx` | `tests/desktop-controls.dom.test.tsx` |
| `tests/desktop-sync-engine.test.ts` | `tests/desktop-account-sync-adapter.test.ts` |
| `tests/desktop-ui.test.tsx` | `tests/desktop-settings-ui.test.tsx` |
| `tests/desktop-update-panel.test.tsx` | `tests/desktop-settings-ui.test.tsx` |
| `tests/desktop-zip.test.ts` | `tests/desktop-alongside-portability.test.ts` |
| `tests/git-freshness-hooks-archive.test.ts` | `tests/git-freshness.test.ts` |
| `tests/google-calendar-ai-transport.test.ts` | `tests/google-calendar-provider.test.ts` |
| `tests/google-calendar-mcp-cache.test.ts` | `tests/google-calendar-provider.test.ts` |
| `tests/google-calendar-oauth.test.ts` | `tests/google-calendar-provider.test.ts` |
| `tests/google-calendar-panel-dual-grant.dom.test.tsx` | `tests/google-calendar-panel.dom.test.tsx` |
| `tests/governance-public-env-names.test.ts` | `tests/governance-service-role-boundary.test.ts` |
| `tests/icloud-calendar-deadline.test.ts` | `tests/icloud-calendar-provider.test.ts` |
| `tests/integration-alongside-write.test.ts` | `tests/integration-write.test.ts` |
| `tests/integration-read.repo.test.ts` | `tests/integration-read.test.ts` |
| `tests/leave-reminder-caller.test.ts` | `tests/leave-reminder-plan.test.ts` |
| `tests/mcp-day-view-build.test.ts` | `tests/mcp-apps-show-day.test.ts` |
| `tests/mcp-fixture-cleanup.test.mjs` | `tests/mcp-hosted-fixtures.test.mjs` |
| `tests/mcp-hosted-isolation.test.mjs` | `tests/mcp-hosted-fixtures.test.mjs` |
| `tests/mcp-operation.test.ts` | `tests/mcp-apps-show-day.test.ts` |
| `tests/mcp-signing-key-custody.test.mjs` | `tests/mcp-hosted-fixtures.test.mjs` |
| `tests/oauth-integration.repo.test.ts` | `tests/oauth-clients.test.ts` |
| `tests/oauth-maintenance.transport.test.ts` | `tests/oauth-maintenance.service.test.ts` |
| `tests/occurrence-notes.repo.test.ts` | `tests/occurrence-status-events.repo.test.ts` |
| `tests/occurrence-sync-batch-index-migration.test.ts` | `tests/occurrence-status-events.repo.test.ts` |
| `tests/periods-repo-if-absent.test.ts` | `tests/period.service.test.ts` |
| `tests/place-labels.repo.test.ts` | `tests/place-search.service.test.ts` |
| `tests/proxy-route.test.ts` | `tests/supabase-proxy.test.ts` |
| `tests/reminder-editor-ui.test.tsx` | `tests/settings-interactions-ui.test.tsx` |
| `tests/source-count-sub-behaviors.test.ts` | `tests/source-count.service.test.ts` |
| `tests/ticket-090-ui.test.tsx` | `tests/settings-interactions-ui.test.tsx` |
| `tests/travel-conclusions-token.test.ts` | `tests/travel-refresh-policy.test.ts` |
| `tests/travel-display.service.test.ts` | `tests/travel-route-request.test.ts` |
| `tests/travel-model-projection.test.ts` | `tests/travel-refresh-policy.test.ts` |
| `tests/travel-routes-route.test.ts` | `tests/travel-route-request.test.ts` |
| `tests/travel-spend.repo.test.ts` | `tests/travel-refresh-policy.test.ts` |
| `tests/ux-ticket-049-052-ui.test.tsx` | `tests/settings-interactions-ui.test.tsx` |
| `tests/web-google-calendar-panel.test.ts` | `tests/google-calendar-panel.dom.test.tsx` |

### Retired Static / Immutable-Migration Suites (37 files)

| Removed file | Reason | Replacement check |
|---|---|---|
| `tests/account-sync-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/advisor-completion-history-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/advisor-read-admission-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/alongside-portability-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/behavior-configuration-events-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/behavior-definition-events-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/behavior-edit-conflict-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/behavior-end-date-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/behaviorlog-import-apply.service.test.ts` | Static readFileSync regex test over immutable BehaviorLog SQL migrations; behavioral apply/validation coverage lives in BehaviorLog import service & resolver suites. | `npx vitest run tests/behaviorlog-import-write.service.test.ts tests/behaviorlog-import.resolver.test.ts` |
| `tests/behaviorlog-import-lineage-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/behaviorlog-import-validation-gaps.test.ts` | Static readFileSync regex test over immutable BehaviorLog SQL migrations; behavioral apply/validation coverage lives in BehaviorLog import service & resolver suites. | `npx vitest run tests/behaviorlog-import-write.service.test.ts tests/behaviorlog-import.resolver.test.ts` |
| `tests/behaviorlog-restore-portability-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/behaviorlog-restore-rpc-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/daily-brief-migration-recovery.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/daily-brief-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/export-configuration-lineage-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/interaction-registry-labels.test.ts` | Static regex scan for label strings in TSX files; interaction-registry graph and surface coverage live in product-map checks and DOM suites. | `npm run map:check` |
| `tests/launch-export-rate-limit-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/note-shortcut-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/occurrence-configuration-lineage-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/occurrence-contention-error-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/occurrence-identity-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/occurrence-status-rpc-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/profile-email-reminder-integrity-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/push-subscription-cap-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/push-subscription-ownership-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/rls-policy-registry.test.ts` | Static regex registry over immutable historical migrations; replaced by dynamic RLS ownership governance plus live SQL/Supabase RLS suites. | `npx vitest run tests/governance-rls-ownership.test.ts` |
| `tests/schedule-integrity-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/settings-page-ui.test.tsx` | Redundant static-markup UI test; runtime settings/component behavior is covered by remaining DOM and UI suites. | `npx vitest run tests/settings-sections.dom.test.tsx tests/settings-interactions-ui.test.tsx` |
| `tests/settings-timezone-atomicity-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/supabase-function-permissions-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/ticket-351-auto-stop-time-session-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/time-sessions-rpc-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/time-tracking-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/travel-leave-reminders-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/travel-route-quota-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
| `tests/travel-settings-migration.test.ts` | Immutable historical SQL migration regex test; covered by tests/governance-migrations-immutable.test.ts, tests/governance-rls-ownership.test.ts, and behavioral/SQL tests. | `npx vitest run tests/governance-migrations-immutable.test.ts tests/governance-rls-ownership.test.ts` |
