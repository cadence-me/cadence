# Cadence correctness audit

All 17 findings now have fixes. The original regression tests are still in the suite.

At audited commit `14fa515d`, those 17 tests failed, 8,437 tests passed, and 319 skipped. All ten other Dagger checks passed. The tests use local fixtures, controlled clocks, and simulated storage or network failures.

Run all reproductions from the repository root.

```sh
npm test -- tests/correctness-audit tests/integration-read.test.ts \
  tests/sub-behavior.service.test.ts tests/desktop-opportunity.dom.test.tsx
```

Source links show the audited code. Reproduction links open the regression tests in this checkout. To isolate one test, run `npm test -- <test-file> -t "<test name>"`.

## Data integrity and settings

### 1. Retrying Mac sync duplicates a day-note paragraph

Web and Mac save different notes for the same day. The hosted write merges both, then the local write fails. On retry, sync reports `current` and stores “Web entry / Mac entry / Mac entry.” The expected note contains each paragraph once.

**Proposed fix** — Persist the pending plan and its input fingerprints before the hosted write. On retry, verify the hosted receipt and local state, then finish the pending local write. [apps/desktop/src/sync-engine.ts:27](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/apps/desktop/src/sync-engine.ts#L27) · [packages/core/src/resolvers/account-sync.resolver.ts:791](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/packages/core/src/resolvers/account-sync.resolver.ts#L791) · [Repro test](tests/correctness-audit/desktop-account.test.ts#L27)

### 2. First account link overlooks an edited Category description

Changing only the description of a default Category leaves `hasRecognizedLocalData` false. The Mac uses that result to start hydration automatically, bypassing the choice offered for local edits.

**Proposed fix** — Compare default Categories against their seeded descriptions as well as their names and order. [packages/core/src/services/first-account-link.ts:76](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/packages/core/src/services/first-account-link.ts#L76) · [apps/desktop/src/product.tsx:370](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/apps/desktop/src/product.tsx#L370) · [Repro test](tests/correctness-audit/desktop-account.test.ts#L90)

### 3. BehaviorLog restore overwrites the wrong Period’s note

Two Periods share a label and date range. One was created at `12:00:00Z`, the other at `12:00:00.5Z`. Restore updates the newer Period. The documented match is the oldest. [Period restore rule](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/docs/EXPORT_FORMATS.md#L167)

**Proposed fix** — Compare creation timestamps as instants. Use the ID to order equal instants and retain an explicit ordering for missing timestamps. [packages/core/src/resolvers/behaviorlog-period.resolver.ts:268](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/packages/core/src/resolvers/behaviorlog-period.resolver.ts#L268) · [Repro test](tests/correctness-audit/desktop-period-restore.test.ts#L5)

### 4. Mac sync loses a day note’s shortcut exclusion

A Mac day note created with a shortcut merges into a cleared hosted note for the same date. Sync keeps the hosted ID and the shortcut text. Its exclusion list contains only the discarded Mac ID, making the surviving note eligible for shortcut suggestions.

**Proposed fix** — When sync merges day-note IDs, carry the exclusion to the surviving ID if either input was excluded. [packages/core/src/resolvers/account-sync.resolver.ts:280](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/packages/core/src/resolvers/account-sync.resolver.ts#L280) · [Repro test](tests/correctness-audit/desktop-account.test.ts#L74)

### 5. Calendar autosave drops an edit made during a reload

Turn off “Show Google Calendar events.” While its save reloads the calendar list, turn off “Show all-day Google Calendar events.” After both actions settle, the first choice persists and the second remains enabled.

**Proposed fix** — Check for queued changes after the awaited reload. Keep the worker running until it has committed the latest value. [components/settings/settings-result.tsx:126](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/components/settings/settings-result.tsx#L126) · [Repro test](tests/correctness-audit/writes-calendar-autosave.test.ts#L10)

## External data

### 6. Initial Hevy history import fails on one finished workout

The backfill requests history from 2000 through today. Its first valid workout reaches the 31-day snapshot validator, which rejects the range. The connect flow treats backfill as best effort, so a connection can succeed without importing that history.

**Proposed fix** — Keep the 31-day limit at the snapshot boundary. Let the ledger backfill normalize workouts against its documented historical range. [lib/services/hevy-provider.ts:398](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/hevy-provider.ts#L398) · [Snapshot validator](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/packages/core/src/services/recorded-activity-validation.ts#L288) · [Repro test](tests/correctness-audit/connectors-hevy.test.ts#L18)

### 7. Hevy reconciliation returns a superseded workout revision

The newest change moves a workout outside the reconciliation window. An older change for the same workout falls inside it. The reader returns the older workout as a completion candidate. The expected candidate list is empty.

**Proposed fix** — Process the newest valid change for each workout ID before applying the date filter. Ignore subsequent revisions of that ID. [lib/services/hevy-provider.ts:338](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/hevy-provider.ts#L338) · [Repro test](tests/correctness-audit/connectors-hevy.test.ts#L29)

### 8. Google Calendar rejects a valid event with a named timezone

Google permits a local `dateTime` without an offset when the field supplies `timeZone`. A New York event from 09:00 to 09:30 on November 29 should read as 14:00–14:30 UTC. The adapter returns `malformed_provider_response`. [Google Calendar Events reference](https://developers.google.com/workspace/calendar/api/v3/reference/events)

**Proposed fix** — Parse offset-bearing values as instants. Resolve offset-free values in the field’s IANA timezone. Apply the same rule to the start, end, and original recurring start. [lib/services/google-calendar-provider.ts:397](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/google-calendar-provider.ts#L397) · [Repro test](tests/correctness-audit/connectors-google.test.ts#L19)

### 9. Google Calendar skips a retry when the response body disconnects

The first request receives HTTP 200, then the connection fails while reading the body. A second response is available within the retry budget. The adapter reports invalid JSON and never makes the second request.

**Proposed fix** — Read the body within the timed request attempt. Retry stream and transport failures, respect caller cancellation, and report invalid JSON only after reading the complete body. [lib/services/google-calendar-provider.ts:515](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/google-calendar-provider.ts#L515) · [Repro test](tests/correctness-audit/connectors-google.test.ts#L34)

## Reminders

### 10. Failed subscription cleanup hides an accepted browser reminder

One device accepts a push. Another subscription has expired, and its cleanup write fails. The processor rejects the batch before recording the accepted delivery as sent. Reclaiming that delivery can send it again.

**Proposed fix** — Handle cleanup failures per subscription. Finish the sends and record the delivery as sent when any device accepts it. [lib/services/reminder.service.ts:846](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/reminder.service.ts#L846) · [Repro test](tests/correctness-audit/reminders.test.ts#L59)

### 11. A leave reminder can go out after departure

The delivery starts one second before departure. Reading subscriptions advances the clock to departure. The sender makes one provider call and reports success. At that boundary it should make zero calls and return `delivery_failed`.

**Proposed fix** — Recompute the remaining lifetime immediately before each provider call. Skip the call when no whole second remains. [lib/services/leave-reminder-web-push.ts:84](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/leave-reminder-web-push.ts#L84) · [Repro test](tests/correctness-audit/reminders.test.ts#L91)

### 12. Mac schedules one routine reminder per step

Two steps inherit an 18:00 routine. The parent requests a reminder ten minutes early. Mac plans two notifications at 18:00 instead of one at 17:50 on the first Unresolved step. [Routine reminder rule](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/docs/NOTIFICATION_SPEC.md#L466)

**Proposed fix** — Group inherited steps by routine slot and reuse the routine reminder resolver with the parent’s settings. Keep independent schedules on the per-Occurrence path. [packages/core/src/resolvers/native-reminder.resolver.ts:59](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/packages/core/src/resolvers/native-reminder.resolver.ts#L59) · [Repro test](tests/correctness-audit/reminders.test.ts#L115)

### 13. Browser and email reminders quote the pre-move time

An Occurrence moves from 2:00 PM to 4:00 PM. At 4:00 PM, the email variable and the browser notification both say 2:00 PM.

**Proposed fix** — Format moved reminder times from the effective start in the Behavior timezone. Share that formatting between email and browser push. [lib/services/reminder.service.ts:892](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/reminder.service.ts#L892) · [Browser payload at line 908](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/reminder.service.ts#L908) · [Repro test](tests/correctness-audit/reminders.test.ts#L76)

## Tracking and reporting

### 14. MCP double-counts a routine slot in adherence

A retained parent Occurrence is Completed. Its only step in the same slot is Not Completed. MCP reports 50% adherence overall and inside the covering Period. Counting the step once gives 0%, as in Behaviors.

**Proposed fix** — Associate rows with their parent Behavior and reuse the analytics leaf-selection rule before computing overall and Period counts. Keep standalone historical parent rows. [lib/services/integration-read.service.ts:344](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/integration-read.service.ts#L344) · [Repro test](tests/integration-read.test.ts#L113)

### 15. The MCP day view counts a resolved Occurrence as needing a decision

Complete yesterday’s only Unresolved Occurrence today. The Timeline retains the row to show today’s decision. The day view uses that visible row count and reports one outstanding decision. The correct count is zero.

**Proposed fix** — Count prior Unresolved Occurrences for the day view. Apply its 100-item cap and truncation flag to that count. [lib/services/integration-day.service.ts:57](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/lib/services/integration-day.service.ts#L57) · [Repro test](tests/integration-read.test.ts#L100)

### 16. Behavior date review displays the old time of a moved Occurrence

Move a 9:00 PM Occurrence to 9:30 PM. Date review returns the correct 9:30 PM instant, but its visible “Time of behavior” label still says 9:00 PM.

**Proposed fix** — Format the label from the effective start for moved Occurrences. Preserve the schedule label for unmoved time ranges. [packages/core/src/services/analytics.ts:84](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/packages/core/src/services/analytics.ts#L84) · [Repro test](tests/sub-behavior.service.test.ts#L298)

### 17. Mac “Done now” records the wrong hour when clocks fall back

At 06:30:45 UTC on November 1, New York is in its second 1:30 AM hour. Mac records completion at the correct instant but schedules the Occurrence for 05:30 UTC. “Done now” should use the current minute, 06:30 UTC.

**Proposed fix** — For “Done now,” truncate the injected instant to a minute before deriving its local display time. This preserves which 1:30 AM the person used. [apps/desktop/src/local-opportunity.service.ts:51](https://github.com/cadence-me/cadence/blob/14fa515d8bf47a5b0f6e91a4535cc798d715cb42/apps/desktop/src/local-opportunity.service.ts#L51) · [Repro test](tests/desktop-opportunity.dom.test.tsx#L114)
