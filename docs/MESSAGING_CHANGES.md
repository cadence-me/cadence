# Messaging change log

**Rule (owner decision, October 27, 2026; replaces the October 22 privacy-only
rule):** development work records here every change it makes to what Cadence says
about itself, then proceeds. Messaging conflicts never block development, merges or
deployments. The messaging track (Tickets 245 and 246) resolves them in its own
tickets. `docs/DECISIONS.md` (2026-10-27) records the rule.

This file lists every decided or implemented change that makes any of these surfaces
inaccurate or incomplete:

- **Privacy and Terms**: the Privacy and Terms pages.
- **Trust**: the public Trust page and its claims.
- **In-app copy**: disclosures, consent text, Settings and setup wording.
- **User guide**: `docs/user-guide/*`.
- **Marketing**: cadence-me.com, the FAQ, the README and listing copy.
- **Provider submissions**: Google OAuth verification, OpenAI and Claude directory
  listings, Apple and other reviewer-facing text and videos.

The file name was `docs/PRIVACY_CHANGES.md` until October 27, 2026. Existing `P-`
IDs keep their numbers; new entries continue the same `P-` sequence.

Provider terms, data licences and the owner's legal risk decisions stay in
`docs/LEGAL.md`. An entry here links the related `L-` entry when one exists.

## When the track gates

Only outward actions wait on this log. Before a provider submission, public launch
or public listing, the owner resolves (or explicitly accepts) every open entry whose
surfaces that action shows to a reviewer or the public. A source merge, hosted
migration or deployment never waits on an entry.

Development tickets do not edit Privacy, Terms, Trust, marketing or submission text,
or tests that assert that text (`tests/legal-content.test.tsx`), unless the ticket
says so. They log an entry instead.

## Current text the entries cite

- `components/settings/LegalContent.tsx`: the Privacy page (dated October 24, 2026),
  the Terms page (dated October 18, 2026) and the Trust page (dated August 27, 2026).
  `tests/legal-content.test.tsx` asserts parts of that text.
- `docs/user-guide/*`: factual user guidance.
- Marketing: `apps/marketing` (cadence-me.com), including `src/data/faq.ts`,
  `src/data/routes.ts`, `src/data/developers.ts` and `src/pages/about.astro`.

Entries quote section titles and text rather than line numbers, because line
numbers move.

## How to add or update an entry

1. Give a new entry the next ID (`P-102` is next; `npm run ids:next` confirms). Never reuse an ID.
2. Fill in every field below. Quote the conflicting current text briefly and name
   its file and section.
3. Log the change when it is decided or implemented. Do not wait for release.
4. Link the entry ID from every ticket, plan or doc that causes the change.
5. When updated text ships, record the file, the deployment and the date, then set
   the status.

Fields: change; affected tickets and files; surfaces (from the list above);
conflicting current text; update needed; status.

Status values:

- **logged**: recorded here. The current text has not been updated.
- **drafted**: replacement text exists for owner review and is not published.
- **resolved**: the updated text is live, or the change no longer happens. The entry
  says which.

## Index

| ID | Change | Status | Tickets | Surfaces |
| --- | --- | --- | --- | --- |
| [P-001](#p-001-im-here-place-positions-and-completion-place-labels) | "I'm here" place positions and completion place labels | logged | 216, 219, 244 | Privacy, Travel Settings, user guide, MCP docs, marketing |
| [P-002](#p-002-leave-time-feedback-taps-and-learned-travel-habits) | Leave-time feedback taps and learned travel habits | logged | 217, 219 | Privacy, Travel Settings, user guide |
| [P-003](#p-003-open-meteo-recipient-log-retention-and-attribution) | Open-Meteo recipient, log retention and attribution | logged | 218, 219 | Privacy, Settings, marketing, user guide, interface |
| [P-004](#p-004-daily-brief-model-data-disclosure-and-re-consent) | Daily Brief model-data disclosure and re-consent | logged | 219, 216, 217, 218 | Privacy, Daily Brief and Travel Settings, user guide |
| [P-005](#p-005-public-statement-that-cadence-sends-no-behavior-data-to-an-ai-provider) | Public statement that Cadence sends no behavior data to an AI provider | resolved | 187 | Trust page, test |
| [P-006](#p-006-marketing-review-of-ai-and-travel-claims) | Marketing review of AI and travel claims | logged | 219, 165, 187 | Marketing |
| [P-007](#p-007-first-run-setup-invites-a-home-address) | First-run setup invites a Home address | logged | 212 | Privacy, user guide |
| [P-008](#p-008-setup-purpose-line-does-not-name-google-maps) | Setup purpose line does not name Google Maps | logged | 212 | Setup copy, Privacy |
| [P-009](#p-009-privacy-text-says-saved-base-where-the-interface-says-home) | Privacy text says "saved base" where the interface says "Home" | logged | 215, 212 | Privacy, user guide |
| [P-010](#p-010-separate-google-calendar-grant-for-daily-brief) | Separate Google Calendar grant for Daily Brief | drafted | 187 | Privacy, Settings |
| [P-011](#p-011-behavior-descriptions-sent-for-duration-estimates) | Behavior descriptions sent for duration estimates | logged | 188, 184 | Privacy, Daily Brief Settings |
| [P-012](#p-012-daily-brief-trip-conclusions-come-from-the-timeline-calendar-connection) | Daily Brief trip conclusions come from the Timeline Calendar connection | logged | 219, 187 | Privacy |
| [P-013](#p-013-ai-client-re-consent-keeps-already-granted-permissions) | AI client re-consent keeps already granted permissions | logged | 232 | In-app consent copy, user guide |
| [P-014](#p-014-ai-client-consent-offers-every-write-permission-switched-on) | AI client consent offers every write permission, switched on | logged | 259 | Marketing (developer docs), user guide, provider submissions |
| [P-015](#p-015-plain-travel-timing-copy-and-development-only-weather-advice) | Plain travel timing copy and development-only weather advice | logged | 260, 261 | User guide |
| [P-016](#p-016-opt-in-leave-reminders) | Opt-in leave reminders | logged | 275, 277–280 | Privacy, Travel Settings, user guide, marketing |
| [P-017](#p-017-calendar-reads-with-no-user-session) | Calendar reads with no user session | logged | 276, 277 | Privacy, provider submissions |
| [P-018](#p-018-last-estimates-and-per-trip-refresh) | Last estimates and per-trip refresh | logged | 267, 268, 271, 272 | Privacy, user guide |
| [P-019](#p-019-outlook-and-icloud-event-locations-read-for-routing) | Outlook and iCloud event locations read for routing | logged | 283 | Privacy, user guide, provider submissions |
| [P-020](#p-020-remembered-places-and-attendance) | Remembered places and attendance | logged | 281 | Privacy, user guide |
| [P-021](#p-021-next-trip-marks-wider-directions-and-other-travel-guide-wording) | Next-trip marks, wider Directions and other travel guide wording | logged | 269–271, 273, 274, 282 | User guide |
| [P-022](#p-022-weather-margin-can-mean-arriving-later) | Weather margin can mean arriving later | logged | 265 | User guide |
| [P-023](#p-023-no-attendance-question-and-no-travel-for-events-without-a-location) | No attendance question, and no travel for events without a location | logged | D12 (follows 273) | User guide |
| [P-024](#p-024-leave-reminder-switch-and-readiness-list-in-travel-settings) | Leave reminder switch and readiness list in Travel Settings | logged | 279 | Travel Settings, user guide |
| [P-025](#p-025-corrected-places-are-remembered-for-their-location-text) | Corrected places are remembered for their location text | logged | 281 | Privacy, in-app copy, user guide |
| [P-026](#p-026-outlook-and-icloud-events-get-leave-reminders-and-mac-cached-locations) | Outlook and iCloud events get leave reminders, and Mac-cached locations | logged | 283 | Privacy, Travel Settings, user guide, provider submissions |
| [P-027](#p-027-mac-screen-recovery-message) | Mac screen recovery message | logged | 285 | In-app copy (Mac), user guide |
| [P-028](#p-028-day-notes-in-the-timeline-mcp-and-exports) | Day notes in the Timeline, MCP and exports | logged | 292 | User guide, MCP docs, consent copy, Privacy, marketing |
| [P-029](#p-029-daily-brief-facts-sent-to-openai-under-the-users-chatgpt-account) | Daily Brief facts sent to OpenAI under the user's ChatGPT account | logged | 294, 297, 298, 299 | Privacy, Trust, provider submissions |
| [P-030](#p-030-daily-brief-disclosure-on-a-mac-using-a-chatgpt-plan) | Daily Brief disclosure on a Mac using a ChatGPT plan | logged | 294, 299 | In-app copy (Mac) |
| [P-031](#p-031-user-guide-for-using-a-chatgpt-plan) | User guide for using a ChatGPT plan | logged | 294, 299 | User guide |
| [P-032](#p-032-marketing-claim-use-your-chatgpt-plan) | Marketing claim "Use your ChatGPT plan" | logged | 294, 299, 300 | Marketing |
| [P-033](#p-033-settings-groups-trust-links-delete-account-link-and-auto-save) | Settings groups, Trust links, Delete account link and auto-save | logged | 301, 302, 303, 309 | In-app copy, user guide |
| [P-034](#p-034-note-shortcuts-on-for-everyone) | Note shortcuts on for everyone | logged | 305 | In-app copy, user guide, Privacy |
| [P-035](#p-035-one-daily-brief-choice-for-connected-sources-and-one-google-calendar-connection) | One Daily Brief choice for connected sources, and one Google Calendar connection | logged | 306, 307 | Privacy and Terms, in-app copy, user guide, marketing, provider submissions |
| [P-036](#p-036-home-from-the-current-location) | Home from the current location | logged | 308 | Privacy, in-app copy, user guide |
| [P-038](#p-038-hevy-workouts-can-complete-linked-behaviors) | Hevy workouts can complete linked Behaviors | logged | 310, 317, 323 | Privacy, in-app copy, user guide, marketing |
| [P-039](#p-039-stored-hevy-workout-times-and-routine-digests) | Stored Hevy workout times and routine digests | logged | 310, 314, 320, 322 | Privacy, Trust, user guide, marketing |
| [P-040](#p-040-hevy-routine-titles-shown-in-the-link-form) | Hevy routine titles shown in the link form | logged | 310, 315, 317 | Privacy, in-app copy, user guide |
| [P-041](#p-041-hevy-is-read-in-the-background-over-30-days) | Hevy is read in the background, over 30 days | logged | 310, 316, 321 | Privacy, in-app copy, user guide |
| [P-042](#p-042-marketing-claim-log-a-workout-once) | Marketing claim: log a workout once | logged | 310, 323 | Marketing |
| [P-043](#p-043-connector-completion-in-app-copy) | Connector completion in-app copy | logged | 317, 318 | In-app copy, user guide |
| [P-045](#p-045-use-your-chatgpt-plan-card-copy-on-the-mac) | "Use your ChatGPT plan" card copy on the Mac | logged | 299 | In-app copy (Mac), user guide |
| [P-046](#p-046-daily-brief-chatgpt-plan-states-on-the-mac) | Daily Brief ChatGPT plan states on the Mac | logged | 299 | In-app copy (Mac), user guide |
| [P-047](#p-047-count-an-unlinked-hevy-workout) | Count an unlinked Hevy workout | logged | 324 | In-app copy, user guide, Privacy |
| [P-048](#p-048-launch-narrative-replaces-the-record-first-positioning) | Launch narrative replaces the record-first positioning | drafted | 327, 246 | Marketing, README, developer docs, plugin listings |
| [P-049](#p-049-complete-from-hevy-at-behavior-creation) | Complete from Hevy at Behavior creation | logged | 329 | In-app copy, user guide |
| [P-050](#p-050-complete-from-hevy-on-the-mac) | Complete from Hevy on the Mac | logged | 330 | In-app copy (Mac), user guide |
| [P-059](#p-059-the-advisor-may-use-model-providers-other-than-openai) | The advisor may use model providers other than OpenAI | logged | Advisor plan (D32) | Privacy, Trust, in-app copy, marketing FAQ, user guide |
| [P-060](#p-060-advisor-content-is-stored-for-30-days-with-no-opt-in) | Advisor content is stored for 30 days, with no opt-in | logged | Advisor plan (D32) | Privacy, Trust, in-app copy, marketing FAQ |
| [P-061](#p-061-the-advisor-can-change-records-when-the-person-says-yes) | The advisor can change records when the person says yes | logged | Advisor plan (D32) | Privacy, Terms, in-app copy, marketing, user guide, provider submissions |
| [P-064](#p-064-the-advisor-computes-coach-signals-from-records-overnight) | The advisor computes coach signals from records overnight | logged | Advisor plan Phase 3 (3D) | Privacy, Trust |
| [P-065](#p-065-the-daily-brief-is-saved-for-the-day-can-be-refreshed-and-sends-less-to-the-model) | The Daily Brief is saved for the day, can be refreshed, and sends less to the model | logged | Advisor plan Phase 3 (3A2) | Privacy, Terms, in-app copy, FAQ, user guide |
| [P-066](#p-066-the-daily-brief-keeps-calendar-titles-and-answers-for-the-day) | The Daily Brief keeps calendar titles and answers for the day | logged | Advisor Phase 3A1 | Privacy, Trust, in-app copy |
| [P-067](#p-067-the-advisor-estimates-how-long-an-item-takes) | The advisor estimates how long an item takes | logged | Advisor Phase 3A1 | Privacy, in-app copy, user guide |
| [P-068](#p-068-dont-suggest-moving-this-per-behavior) | "Don't suggest moving this" per Behavior | logged | Advisor Phase 3A1 | in-app copy, user guide |
| [P-073](#p-073-end-date-must-come-after-today) | End date must come after today | logged | — | in-app copy, user guide |
| [P-074](#p-074-an-end-or-pause-start-must-be-later-than-now) | An end or pause start must be later than now | logged | Ended and Paused plan | in-app copy, MCP |
| [P-075](#p-075-pause-back-on-day-rule) | Pause back-on day rule | logged | Ended and Paused plan | in-app copy, MCP |
| [P-076](#p-076-behaviors-no-longer-archive-by-themselves) | Behaviors no longer archive by themselves | logged | Ended and Paused plan | in-app copy, user guide, MCP |
| [P-077](#p-077-ended-and-paused-on-the-web) | Ended and Paused on the web | logged | Ended and Paused plan | in-app copy, user guide |
| [P-085](#p-085-recorded-activity--hevy-section-removed-from-timeline-header) | Recorded activity · Hevy section removed from Timeline header | logged | — | user guide |
| [P-086](#p-086-advisor-speech-pill-replaces-advisordayline-and-advisor--1-new) | Advisor speech pill replaces AdvisorDayLine and "Advisor · 1 new" | logged | — | user guide |
| [P-087](#p-087-persisted-hevy-workout-timing-recorded_activities-and-daily-background-sync-for-unlinked-accounts) | Persisted Hevy workout timing (`recorded_activities`) and daily background sync for unlinked accounts | logged | 352, 353 | Privacy, Trust, in-app copy, user guide, marketing |
| [P-088](#p-088-persisted-derived-daily-calendar-busy-load-rollups-daily_calendar_load) | Persisted derived daily calendar busy-load rollups (`daily_calendar_load`) | logged | 354 | Privacy, Trust, user guide, provider submissions |
| [P-089](#p-089-ai-chat-and-daily-brief-reading-past-calendar-history-on-demand) | AI (Chat and Daily Brief) reading past calendar history on demand | logged | 355 | Privacy, user guide, provider submissions |
| [P-090](#p-090-google-workspace-mcp-migration-ai-calendar-consent-retention-longitudinal-review-and-travel-chat) | Google Workspace MCP migration, AI Calendar consent, retention, longitudinal review, and travel Chat | drafted | 187, 245, 246, 307, 354, 355 | Privacy, Terms, in-app copy, user guide, provider submissions |
| [P-091](#p-091-geoapify-place-and-home-autocomplete-and-auto-saved-completion-markers) | Geoapify place and Home autocomplete and auto-saved completion markers | logged | — | Privacy and Terms, in-app copy, user guide |

P-003 holds the content of `docs/LEGAL.md` L-011, moved here on October 22, 2026.

Since October 24, 2026, 22:13 UTC (PRs #135 and #138 merged and deployed, owner
decision), P-001 to P-004 and P-012 describe live production behavior. The text they
cite has not changed.

## P-001: "I'm here" place positions and completion place labels

- **Change:** Ticket 216 (draft PR #137) stores location-derived data with the
  account, only after the user turns labels on.
  - "I'm here" markers: the device position recorded for Home or a saved place when
    the user selects "I'm here". Positions are stored as integer microdegrees and
    accuracy as whole meters. Recording again replaces the marker.
  - Completion place labels: one label per qualifying Completed occurrence, `home`,
    `saved_place:<id>` or `elsewhere`. Labels are derived location history.
  - The label setting with its retention choice, and dismissed Where suggestions.

  Hosted tables `place_label_settings`, `place_markers`, `completion_place_labels` and
  `where_suggestion_dismissals` use owner-only RLS. Desktop keeps the same data in
  SQLite. Account sync adds four entity kinds, and desktop SQLite backups include the
  data. Full JSON, CSV, JSONL and BehaviorLog exclude it until Ticket 244. MCP does
  not expose markers or labels.
- **New read moments:** at completion, Cadence reads the device position once in the
  foreground, only if location permission is already granted, and never prompts. When
  the user selects "I'm here", the system location prompt may appear, because the user
  asked for it. Cadence compares positions with the device-recorded markers, never with
  Google coordinates (`docs/LEGAL.md` L-003, resolved).
- **Retention and deletion:** the user chooses when turning labels on: 90 days (the
  default), 1 year, or until the user deletes them. A shorter choice deletes older
  labels in the same save. A daily job deletes hosted labels past the window; desktop
  deletes them when it loads labels. Changing a status away from Completed deletes that
  occurrence's label. Settings deletes all markers on request and has a Delete labels
  control. Turning labels off deletes labels, markers and dismissals.
- **Model input:** Ticket 219 sends per-Behavior label counts, for example "logged at
  home 9 of 10 times", without place keys, positions or text (P-004). Owner decision,
  October 23, 2026: the counts cover two periods, labeled separately, the 60-day
  suggestion window and the user's full retained label history. With the "1 year" or
  "until I delete them" choice, the model therefore receives counts from up to that
  whole history.
- **Affected:** Tickets 216, 219 and 244. Files: `components/settings/LegalContent.tsx`,
  `components/settings/TravelSettingsPanel.tsx`, `docs/user-guide/travel.md`,
  `docs/user-guide/data-portability.md`, `docs/PRODUCT_SPEC.md`, the travel redesign
  storage-boundary table in `docs/TICKETS.md`, `apps/marketing/src/data/developers.ts`
  and marketing privacy claims (P-006).
- **Conflicting current text:**
  - Privacy, "Travel routing": Cadence reads the device location "only while Cadence
    is open in the foreground: during an explicit permission check, during a travel
    refresh, and once when the Timeline opens". It "does not save device locations."
    The completion read and the "I'm here" read are new read moments. A saved marker
    is a saved device location.
  - Privacy, "Travel routing": "Device locations and route estimates stay in temporary
    memory and are excluded from Cadence sync, exports, backups, analytics, and logs."
    Markers and labels sync with the account and enter desktop backups.
  - Privacy, "Retention" table, row "Device locations and route estimates": "Memory for
    the current app session" and "Not saved to Cadence's database, synchronization,
    exports, or backups". No row covers markers or labels.
  - Travel Settings: "Device positions and route results stay temporary and never
    enter exports or synced backups."
  - `docs/user-guide/travel.md`, "Recipients and retention": "Cadence keeps device
    samples and route results in temporary memory and excludes them from sync,
    exports, backups and telemetry." "Refresh travel estimates": "Device position is
    read only on that open and during a refresh." PR #137 updates the user guide; the
    approved privacy content stays unchanged.
  - `docs/TICKETS.md`, travel redesign storage-boundary table: it lists device position
    as temporary. PR #129 adds a marker row, but the table does not mark markers as a
    stored exception or labels as derived location history.
  - Privacy, "Exports and connected AI clients", and `developers.ts`: MCP "excludes
    travel settings, route estimates, device location". The text does not say that
    markers and labels are excluded too.
  - Marketing privacy claims about location handling need review (P-006).
- **Update needed:** name markers and labels as stored account data and say what each
  holds. Describe both new read moments. List the retention choices and the delete
  controls. State sync and desktop backup handling, and Full JSON once Ticket 244
  ships. State that MCP does not expose markers or labels. Correct the Travel Settings
  line and the storage-boundary table. Add label counts to the model-data disclosure
  (P-004).
- **Status:** logged.

## P-002: Leave-time feedback taps and learned travel habits

- **Change:** Ticket 217 (draft PR #136) stores new account data: the get-ready time,
  the arrival buffer, a travel mode per place and leave-time answers.
  - Places: for a Calendar event place, Cadence stores a one-way digest of the location
    text, the same digest as the place cache. The digest is pseudonymous, not
    anonymous: a known address can be matched against it.
  - Leave-time answers: each holds a SHA-256 of the event or occurrence reference, the
    local date, the answer, the time and the rules version. No title, event time or
    location.
  - Storage: columns on `travel_settings` with owner RLS, SQLite migration 0019 on
    desktop and the profile sync entity. Native desktop backups include the habits.

  Ticket 219 later sends the usual mode per place and the get-ready time to the Daily
  Brief model (P-004).
- **Retention and deletion:** Cadence keeps the newest 30 answers and remembers a mode
  for at most 100 places, dropping the oldest choice. Settings has a forget control
  for each place. Account deletion removes everything. There is no single "clear
  learned habits" control. Ticket 217 marks the 30 and 100 limits as Cadence
  assumptions, not owner-confirmed.
- **Export:** learned habits, Home and usual travel are not in any export yet. The
  travel redesign storage-boundary table in `docs/TICKETS.md` nevertheless calls them
  exportable. Ticket 244 covers only labels and markers; no ticket yet covers habits,
  Home and usual travel.
- **Affected:** Tickets 217 and 219. Files: `components/settings/LegalContent.tsx`,
  `components/settings/TravelSettingsPanel.tsx`, `docs/user-guide/travel.md`,
  `docs/user-guide/data-portability.md`, the storage-boundary table in
  `docs/TICKETS.md`.
- **Conflicting current text:**
  - Privacy, "Travel routing": stored travel data is described as user-authored
    locations, Google place identifiers and the monthly usage total. Learned habits and
    leave-time answers are not mentioned.
  - Travel Settings on PR #136 now says "Cadence saves only the places you enter and
    the travel habits you tell it." Policy text that says Cadence stores only typed
    places needs the same update.
  - Privacy, "Retention" table: no row covers learned habits or answers.
  - Privacy, "Optional Google Calendar": "Cadence does not store Google event details in
    its hosted database." Cadence now stores a digest of an event's location text and a
    SHA-256 of the event reference. Check whether the sentence still holds.
  - `docs/user-guide/travel.md`, "Recipients and retention": lists the same stored
    travel data and omits habits and answers.
- **Update needed:** describe the habits and answers, what an answer contains, the
  pseudonymous place digest, the per-place forget control, the retention limits,
  account deletion, sync and desktop backup handling, and the missing export. Describe
  the model facts derived from them (P-004).
- **Status:** logged.

## P-003: Open-Meteo recipient, log retention and attribution

- **Change:** Ticket 218 (draft PR #133) rounds the device position to a 0.1° grid,
  about 11 km, and sends only that area to Open-Meteo. Open-Meteo's logs may keep the
  area for 90 days. The forecast sets a fixed travel margin from a versioned table and
  may suggest another mode. Ticket 219's second stage sends the weather outlook to the
  Daily Brief model (P-004). Development and testing use the free Open-Meteo plan
  (`docs/LEGAL.md` L-008).
- **Fact for the policy text:** the shared forecast cache holds only the area key and
  the forecast, in server memory. It keeps one forecast per area per clock hour and
  drops it when the hour ends. It is never tied to a user or account, and it is never
  synced, exported or backed up (`lib/services/weather-forecast.service.ts` on PR
  #133).
- **Question (from L-011):** what must the privacy content and the interface say once
  Cadence sends coarse areas to Open-Meteo and uses its forecasts?
- **Affected:** Tickets 218 and 219. Files: `components/settings/LegalContent.tsx`
  (Privacy, "Travel routing" and "Processors"), the Settings travel disclosure in
  `components/settings/TravelSettingsPanel.tsx`, marketing privacy claims (P-006),
  `docs/user-guide/travel.md`, `docs/PRODUCT_SPEC.md`, the travel margin line in
  `components/timeline/TravelWeather.tsx` and the Daily Brief.
- **Sources** (moved from L-011, checked 2026-10-17):
  - [Open-Meteo terms](https://open-meteo.com/en/terms): logs may contain coordinates
    and are deleted after 90 days.
  - [Open-Meteo licence](https://open-meteo.com/en/licence): CC BY 4.0 credit, a
    licence link, a note of changes, and a link next to any displayed data.
  - Maps Platform Terms 4.4(c)(iii): notify users in advance about "the combination
    and use of End User's location with any other data provider's data".
- **Conflicting current text:**
  - Privacy, "Processors" table: Open-Meteo is not listed.
  - Privacy, "Travel routing": Google Maps Platform is the only named recipient of
    location data.
  - The Settings travel disclosure does not name Open-Meteo.
  - Marketing privacy claims do not name Open-Meteo.
  - `docs/user-guide/travel.md`, "Recipients and retention", names Google Maps only.
    PR #133 adds a "Weather margin" section that names Open-Meteo, the 0.1° area and
    the 90-day logs. The guide will match once that PR merges; the other surfaces
    will not.
- **Update needed:** name Open-Meteo as the recipient of the 0.1° area and state its
  90-day log retention in the Privacy page, the processors table, the Settings travel
  disclosure and marketing claims. Describe the shared cache using the fact above.
  Give the advance notice under Maps Platform Terms 4.4(c)(iii) in the travel
  disclosure; it applies because travel combines device position with Google routing.
  PR #133 places "Weather data by Open-Meteo.com (CC BY 4.0)" beside the weather lines.
  The Daily Brief needs the same credit when weather facts reach it. The L-011 reading
  rated the risk medium until the disclosure ships.
- **Status:** logged.

## P-004: Daily Brief model-data disclosure and re-consent

- **Change:** Ticket 219 adds travel facts to the Daily Brief model input sent to
  OpenAI, in two stages.
  - Stage 1 (draft PR #132): Behavior Where, usual travel and Cadence's yes/no travel
    fit conclusions.
  - Stage 2: learned habits (usual mode per place and get-ready time), the weather
    outlook and label counts. Extend this entry when stage 2 is implemented.
  - Owner decisions, October 23, 2026 (`docs/DECISIONS.md`): label counts cover both
    the 60-day suggestion window and the full retained label history, labeled
    separately. Live route and weather conclusions reach the model through a
    server-signed conclusions token returned with the brief request, once the
    server-only secret is provisioned. The token holds only Cadence's conclusions.

  Under `docs/LEGAL.md` L-001, Google route data reaches the model only as Cadence's
  own conclusions. Route durations, leave-by times, addresses, coordinates and place
  IDs are never sent. Existing users consent again.
- **Affected:** Ticket 219, with facts from Tickets 216, 217 and 218. Files:
  `components/settings/LegalContent.tsx` (Privacy, "Optional Daily Brief", "Travel
  routing" and the OpenAI row of "Processors"),
  `components/briefing/DailyBriefSettingsPanel.tsx`,
  `components/settings/TravelSettingsPanel.tsx`, `docs/user-guide/timeline.md`,
  `docs/user-guide/travel.md`. Marketing AI claims (P-006) and the Trust statement
  (P-005) depend on this entry.
- **Conflicting current text:**
  - Privacy, "Optional Daily Brief": "Cadence sends today's Behavior schedule and
    completion history, including findings calculated from it, to OpenAI." Travel,
    habit and weather facts are not listed.
  - Privacy, "Processors", OpenAI row: lists Behavior, Calendar, reminder and note data
    only.
  - Daily Brief Settings disclosure (`DailyBriefSettingsPanel.tsx`, about line 141 on
    PR #132): it opens with the same sentence and names the optional sources. It does
    not name Behavior Where or usual travel.
  - Travel Settings (`TravelSettingsPanel.tsx`, about line 107 on PR #132): "Travel
    places and route results are not sent to the Daily Brief model." This stays true
    for places and route results, but usual travel is now sent.
  - `docs/user-guide/travel.md`: "Raw locations and route results are not sent to the
    Daily Brief model. Deterministic travel facts stay separate from the briefing."
    The second sentence is no longer true. The guide also says the day's estimates
    "are not sent to the model."
  - `docs/user-guide/timeline.md`, "Daily Brief": lists what Cadence sends to OpenAI
    without travel facts.
- **Update needed:**
  - Name Behavior Where, usual travel and the travel fit conclusions in the Daily
    Brief Settings disclosure, the Privacy page and the OpenAI processor row.
  - Say in the Travel Settings line that usual travel is sent, while places and route
    results are not.
  - Say that label counts cover the full retained history as well as the last 60
    days.
  - Say that live route and weather conclusions are sent once the signed token is
    active.
  - Before live route conclusions ship, cover them in every disclosure, the Privacy
    page and marketing's AI claims (P-005, P-006).
  - Add the stage 2 facts when they ship.
  - State what is never sent: addresses, coordinates, place IDs, route durations,
    leave-by times and raw provider responses.
  - Add the re-consent step for existing users. Keep the statement that exact
    leave-by times stay in the calculated line.
- **Status:** logged.

## P-005: Public statement that Cadence sends no behavior data to an AI provider

- **Change:** none new. Daily Brief already sends Behavior schedule and completion
  history to OpenAI, and connected AI clients read tracking records through MCP. A
  public statement suggests the opposite.
- **Affected:** Ticket 187. `docs/LEGAL.md` L-012 and Ticket 219 cite Ticket 187; its
  section in `docs/TICKETS.md` names the public no-AI disclosure as a release gate. Files:
  `components/settings/LegalContent.tsx` (Trust, "Data boundaries"),
  `tests/legal-content.test.tsx`.
- **Conflicting current text:** Trust, "Data boundaries": "Cadence does not send
  exported behavior data to an AI provider." The test asserts this sentence. The
  sentence is limited to exported data, but a reader can take it as a general promise.
- **Update needed:** rewrite the sentence so that it agrees with the Daily Brief and MCP
  disclosures, and update the test. The rewrite must also cover Ticket 219's travel
  facts in model input (P-004).
- **Status:** resolved. The text below went live on October 24, 2026 at 18:16 UTC
  (PR #147, main `6f2e770b`, app deployment `dpl_GGNbBrLyA7knWGzghH6gWKp7vq5X`, then
  `dpl_9SvrL4ekjjQg5utxsH7hpvnnvrR6` for the Trust refresh). Earlier record: on
  October 24, 2026, for Google's verification of the Daily
  Brief Calendar client (Ticket 187), the Trust sentence was rewritten: exports go only
  where the user sends them; Daily Brief sends the context the Privacy Policy describes,
  Calendar timing only after a separate choice; MCP clients receive records only after
  authorization; Cadence does not use Google user data to train AI models. The same
  change describes both Google Calendar connections in Privacy, "Optional Google
  Calendar", and adds the AI training limit there and in
  `docs/user-guide/privacy-and-account.md`. The owner approved the text on October 24,
  2026. Travel facts stay with P-004.

## P-006: Marketing review of AI and travel claims

- **Change:** before launch, review every public AI and travel claim against shipped
  behavior. Travel adds weather and model input (Tickets 218 and 219). Marketing has
  no travel copy today.
- **Affected:** Tickets 219, 165 and 187. Files: `apps/marketing/src/pages/about.astro`,
  `apps/marketing/src/data/faq.ts`, `apps/marketing/src/data/routes.ts`,
  `apps/marketing/src/data/developers.ts`.
- **Conflicting current text:**
  - About page, FAQ "Can I analyze my Record with an AI service?" and `routes.ts`:
    "When enabled, Daily Brief separately sends selected tracking information to
    OpenAI; Calendar timing and other optional sources require separate choices."
    Travel and weather facts will be a new source.
  - About page: Cadence is not an "AI coach". Check that the travel advice in Ticket
    219 keeps that claim true.
  - `developers.ts`: device coordinates and route computations are excluded from MCP.
    Check against P-001.
- **Update needed:** align the claims with the updated Privacy page. Cover Ticket
  219's travel conclusions before live route conclusions ship (P-004). Name Open-Meteo
  in privacy claims (P-003). Review location-handling claims against stored markers
  and labels (P-001). Add travel copy only with deployed evidence, as Ticket 165
  requires.
- **Status:** logged.

## P-007: First-run setup invites a Home address

- **Change:** Ticket 212 adds an optional "Home and travel" item to first-run setup. It
  links to Settings, Travel and invites the user to save a Home address and usual
  travel. Stored data, its use and its recipients are unchanged: saving Home sends
  nothing to Google, requests no device location and enables no routing.
- **Affected:** Ticket 212 (draft PR #130). Files: `lib/services/onboarding-model.ts`,
  `components/settings/LegalContent.tsx` (Privacy, "Travel routing"),
  `docs/user-guide/navigation-and-setup.md`.
- **Conflicting current text:** Privacy, "Travel routing": "It uses the selected
  transport mode, an optional saved base for the final return, and the device's
  current location". The text treats the base only as a routing input and does not
  say that setup asks for it.
- **Update needed:** say that first-run setup offers to save Home and usual travel,
  that saving them sends nothing to Google, and that routing still needs the Travel
  estimates toggle and its disclosure.
- **Status:** logged.

## P-008: Setup purpose line does not name Google Maps

- **Change:** the Ticket 212 setup item says: "Cadence uses these to estimate travel
  time to and from located Behaviors and Calendar events." It does not name Google
  Maps. The Google disclosure stays beside the Travel estimates toggle, and saving Home
  sends nothing to Google.
- **Affected:** Ticket 212 (draft PR #130). Files: `lib/services/onboarding-model.ts`
  (`FIRST_RUN_TRAVEL_DESCRIPTION`), `components/settings/LegalContent.tsx` (Privacy,
  "Travel routing"). Related: `docs/LEGAL.md` L-012 (Google Maps notices).
- **Conflicting current text:** none contradicts it. The gap is the omission: the
  purpose line describes travel estimates without naming the provider that computes
  them.
- **Update needed:** in the privacy pass, decide whether the setup line names Google
  Maps or relies on the disclosure beside the toggle, and record the reason.
- **Status:** logged.

## P-009: Privacy text says "saved base" where the interface says "Home"

- **Change:** Ticket 215 (PR #112) renames the saved base to Home in Travel Settings
  ("Home (optional)") and replaces Behavior Location with Where. Ticket 212's setup
  item also says Home. The privacy text and some user-guide pages keep the old words.
- **Affected:** Tickets 215 and 212. Files: `components/settings/LegalContent.tsx`
  (Privacy, "Travel routing"), `docs/user-guide/data-portability.md`,
  `docs/user-guide/desktop-local.md`.
- **Conflicting current text:**
  - Privacy, "Travel routing": "an optional saved base for the final return" and
    "user-authored locations, such as Behavior locations and the saved base".
  - `docs/user-guide/data-portability.md`: "Travel settings and the saved base remain
    in native database backups".
  - `docs/user-guide/desktop-local.md`: "Import preserves the saved base".
- **Update needed:** use Home, Where and usual travel, the words the interface shows.
- **Status:** logged.

## P-010: Separate Google Calendar grant for Daily Brief

- **Change:** Ticket 187 (PR #135) gives Daily Brief its own Google Calendar connection.
  It uses a separate Google Cloud project and client, separate consent, calendar selection,
  encrypted credential and Disconnect. The Timeline Calendar connection never reaches the
  model. The migration withdraws existing Daily Brief Calendar choices, so users must
  connect again and allow Calendar again.
- **Affected:** Ticket 187. Files: `components/settings/LegalContent.tsx` (Privacy,
  "Optional Google Calendar" and "Optional Daily Brief").
- **Conflicting current text:**
  - Privacy, "Optional Google Calendar": "The Google Calendar connector is optional",
    "encrypted Google refresh credential" and "Disconnect Google Calendar marks the
    account connection disconnected" describe one connection.
  - Privacy, "Optional Daily Brief": "Connecting a source or displaying it on Timeline
    does not grant model access." Daily Brief now also needs its own Google connection.
- **Update needed:** describe both Google Calendar connections, their separate consent,
  selection, credential and Disconnect, and the one-time renewed choice.
- **Status:** drafted. PR #147 (October 24, 2026, to `main`) describes both connections
  in Privacy, "Optional Google Calendar", and in `docs/user-guide/privacy-and-account.md`,
  for Google's verification of the Daily Brief Calendar client. That text is live
  since October 24, 2026 (see P-005). It does not yet mention the one-time renewed
  choice. Daily Brief Settings now has its own Calendar disclosure line.

## P-011: Behavior descriptions sent for duration estimates

- **Change:** Ticket 188 (PR #135) sends Behavior titles and descriptions to OpenAI in
  one bounded call that estimates session lengths. It applies only to recipes 1.1 and
  1.2 (Ticket 184 candidates), when a Behavior has no default duration and too few
  tracked sessions. Today only the private workbench uses it, after a page-session owner
  confirmation. Production use needs a promoted recipe, a Daily Brief Settings choice
  and a migration for that disclosure.
- **Affected:** Tickets 188 and 184. Files: `components/settings/LegalContent.tsx`
  (Privacy, "Optional Daily Brief" and the processor table's OpenAI row).
- **Conflicting current text:**
  - Privacy, "Optional Daily Brief": "Cadence sends today's Behavior schedule and
    completion history, including findings calculated from it, to OpenAI."
  - Processor table, OpenAI: "Behavior schedule, completion history and calculated
    findings; separately enabled Calendar timing, reminder counts, and selected note
    excerpts". Neither names Behavior titles or descriptions.
- **Update needed:** when a recipe with estimates is promoted, name Behavior titles and
  descriptions as a separate Daily Brief choice and add them to the OpenAI row.
- **Status:** logged.

## P-012: Daily Brief trip conclusions come from the Timeline Calendar connection

- **Change:** Ticket 219's signed travel conclusions token is built from the Timeline
  travel view, which reads Calendar event locations through the Timeline (standard)
  connection. When the Daily Brief connection's snapshot holds exactly the same events
  and revisions, the brief maps the token's event commitments to its own opaque refs
  and sends the conclusions to OpenAI: trips, yes/no fits, unknowns and weather rule
  conclusions, never durations, times or places. If the event sets differ, or Daily
  Brief Calendar is not allowed, the brief drops the whole token. Code:
  `withSuppliedConclusions` and `readCurrentTravelSource` in
  `lib/services/briefing-account-context.service.ts`. `TRAVEL_CONCLUSIONS_SIGNING_SECRET`
  is set in production. The owner chose on October 24, 2026 to ship this as it is.
- **Affected:** Tickets 219 and 187. Files: `components/settings/LegalContent.tsx`
  (Privacy, "Optional Google Calendar" and "Optional Daily Brief"),
  `docs/user-guide/privacy-and-account.md` ("AI use").
- **Conflicting current text:**
  - Privacy, "Optional Google Calendar": "Where Google Calendar for Daily Brief is
    available, Daily Brief reads Calendar only through that connection, never through
    the Timeline connection". The trip conclusions are derived from Timeline
    connection reads.
  - `docs/user-guide/privacy-and-account.md`, "AI use": lists only event timing,
    timezone, availability and response state as Calendar input to the model.
- **Update needed:** either fence event-based trip conclusions out of Daily Brief, or
  say that trip conclusions about events present in both connections come from the
  Timeline connection's event locations and Google Maps (with P-004). Google's
  sensitive-scope review of `cadence-calendar-agent-prod` reads this Privacy text.
- **Status:** logged.

## P-013: AI client re-consent keeps already granted permissions

- **Change:** when an AI client asks again for more access (step-up), the consent
  screen lists the permissions the app already holds, marks them "(already
  granted)" and keeps them selected. Switching one off still removes it. Separately,
  the first sign-in challenge no longer names only read, so AI clients should ask
  for all three published permissions (writes on by default as before). Not yet
  verified live for ChatGPT (Ticket 256).
  Code: `components/oauth/ConsentForm.tsx`, `lib/services/oauth-ui.service.ts`,
  `lib/mcp/server.ts`, migration `20261030230000_oauth_reconsent_keeps_granted_scopes.sql`.
  The "(already granted)" label is the in-app copy the Ticket 232 follow-up requires.
- **Affected:** Ticket 232 follow-up (PR #170). Files:
  `docs/user-guide/privacy-and-account.md` ("Connect and disconnect an AI client").
- **Conflicting current text:** "Switch off either write permission to narrow access.
  Choose **Allow** to connect or **Deny** to refuse." It does not say that a repeat
  request shows earlier permissions as already granted and keeps them on.
- **Update needed:** add that when an app asks again for more access, permissions it
  already has are marked already granted and stay on unless the user switches them
  off. Directory submission text that describes consent should match.
- **Status:** logged.

## P-014: AI client consent offers every write permission, switched on

- **Change:** the consent screen now offers read and both write permissions for
  every connection request, even when the AI client asked only to read, and both
  write switches start on (owner decision, October 31, 2026). One click on Allow
  grants all three; the grant holds exactly what the user leaves on, and the client
  may receive more scopes than it requested. Code: `lib/services/oauth-ui.service.ts`,
  migration `20261031210000_oauth_consent_offers_advertised_scopes.sql`.
- **Affected:** Ticket 259 (PR #175). Files: `apps/marketing/src/data/developers.ts`
  ("Claude connector" and "Scopes and consent"), `docs/user-guide/privacy-and-account.md`
  ("Connect and disconnect an AI client"), and directory submission text that
  describes consent.
- **Conflicting current text:** developers.ts, "Claude connector": "Leave both write
  permissions off for a read-only trial." The writes now start on, so a reader must
  switch them off rather than leave them. "Scopes and consent": "Consent can remove
  either write scope." It does not say that consent may also grant writes the client
  did not request. The user guide's "Switch off either write permission to narrow
  access" stays accurate but does not say both start on.
- **Update needed:** say that both write permissions start on and must be switched
  off for a read-only trial; tell integrators the granted scopes (token response
  `scope`, `get_account_context` `granted_scopes`) may exceed the request; add to
  the user guide that writes start on even for read-only requests.
- **Status:** logged.

## P-015: Plain travel timing copy and development-only weather advice

- **Change:** Tickets 260 and 261 reword the travel lines and limit the weather mode
  advice ("Consider transit or driving instead of walking.") to development builds.
  Owner direction, November 4, 2026
  (`docs/plans/2026-11-04-travel-departure-ux-review.md`). Corrected the same day: an
  earlier draft of this entry and Ticket 261 said "3 hours before the trip", but the
  window counts back from the arrival target (correction C3). Ticket 261 shipped on
  branch `us-work`, November 5, 2026, with these words. The owner approved the wording on
  November 5, 2026 ("Apply R1–R3, approve the rest"; `docs/DECISIONS.md`). The full list is
  `DEPARTURE_PHRASE_REVIEW` in `packages/core/src/services/departure-phrases.ts`.
  - Owner changes R1–R3: "Refresh travel to get the leave time." (was "The leave time is
    ready to check."), "Fix Gym's place or attendance to get a leave time for Dentist."
    (was "… depends on Gym."), and "No leave time for this trip." (was "Leave time
    unknown."), with "No leave time for this trip, because you may arrive late at Gym."
  - Trips: "Leave by 1:15 PM · walking, arrive 2:20 PM.", "Leave by 1:15 PM from Home
    · walking, arrive 2:20 PM.", "Head home 4:40 PM · walking, home by 6:35 PM." The
    date shows only for a trip on another local date. "Origin: …" is gone.
  - Countdown, leave now and late forms from the departure model (Ticket 265), for
    example "You may arrive late: leave by 6:50 PM · cycling, arrive 7:40 PM." Ticket
    260's separate late line is now this one line.
  - Missing estimates: "Last estimate: leave by {time} · checked {time}. Refresh
    travel", "Estimate expired. Refresh travel", "Trip changed. Refresh travel", "No
    route found.", "Leave time appears by {time}.", "Return time unknown." and "Return
    time unknown. Add Home in Settings to estimate it."
  - Weather: "15 min added for thunderstorms.", once per event, in every build; the
    Daily Brief line reads "Leave by 2:05 PM for Dentist (cycling). 10 min added for
    rain." The credit reads "Weather data by Open-Meteo.com (CC BY 4.0)." without
    "Cadence derived travel margins from the forecast."
  - "Free again 6:45 PM." and "Google Maps · checked 8:00 AM."
  - Expanded Behavior row: "Overlaps your trip to {event} ({start}–{end})", "Overlaps
    your trip home ({start}–{end})", and "Return time unknown." in place of "Travel
    timing incomplete".
  - Daily Brief footer: "Calculated by Cadence · Google Maps · 9:00 AM."
  - Status line: no line on a day with no trips unless it has a message. Production
    shows "Travel estimates are unavailable right now. Tracking and Calendar still
    work." in place of "Travel estimates await this deployment's provider review."
  - Calendar details: "Applies to this event until you close the Timeline.", all-day
    days as "Nov 1 – Nov 2" (or "Nov 1"), and "Tentative" or "Cancelled" beside the time.
- **Affected:** Tickets 260 and 261. Files: `docs/user-guide/travel.md`.
- **Surfaces:** user guide.
- **Conflicting current text:** `docs/user-guide/travel.md`:
  - "Refresh travel estimates": "Later trips say "estimated within 3 hours of
    departure" until then."
  - "Refresh travel estimates": "The status line shows Travel as of and the time the
    estimates were observed." It does not say that a day with no trips shows no line.
  - "Weather margin": the table's Suggestion column, "A suggestion appears only for
    the modes its row names." and "Travel timing shows the adjusted leave time with, for
    example, "Includes 10 min for rain.""
  - "Inspect travel and correct a journey": "Text identifies travel-created overlap."
    It does not show the new overlap wording. "for that journey and event revision"
    differs from "Applies to this event until you close the Timeline."
- **Update needed:** quote the new phrases. Say that production shows the weather
  margin without a mode suggestion. Describe the overlap line as naming the trip and
  its times, and the status line as silent on a day with no trips.
- **Status:** logged.

## P-016: Opt-in leave reminders

- **Change:** owner decision D3, November 4, 2026 ("Yes, even with Cadence closed").
  Tickets 275 and 277–280 add an opt-in reminder to get ready to leave, off by default. Web
  sends it by web push from a hosted job. Mac schedules a native notification from the last
  estimate. Cadence stores a hosted preference and a reminder record: owner, trip digest,
  local date, next check time, status, sent time and error. It holds no titles, places,
  positions or durations. The notification text shows the event title, leave time, mode,
  duration, start and arrival.
- **Affected:** Tickets 275 and 277–280. Files: `components/settings/LegalContent.tsx`,
  `components/settings/TravelSettingsPanel.tsx`, `docs/user-guide/travel.md`, marketing
  travel claims (P-006). Related legal entry: L-015.
- **Surfaces:** Privacy, Travel Settings, user guide, marketing.
- **Conflicting current text:**
  - Privacy, retention table, has no row for a leave reminder preference or record.
  - Privacy: "Device locations and route estimates stay in temporary memory". A Mac
    notification keeps a time derived from an estimate until it fires.
  - `docs/user-guide/travel.md` has no reminder section.
- **Update needed:** describe the setting, what it stores, when it sends, where the
  estimate starts, and that a Mac notification names its estimate time. Add a retention
  row. Say which calendars get reminders.
- **Ticket 275 note (November 6, 2026):** the stored fields are now fixed. The preference
  row holds the switch, when it was turned on and the job's next check time. Each reminder
  row also holds a route count and a claim time. Turning reminders off deletes the reminder
  rows; otherwise rows older than the previous local date are deleted. Only trips to a
  located destination get a reminder (D12), and the trip home gets none. Under D15, web
  and Mac each send at most one update when a later estimate moves the leave time 10
  minutes or more earlier; the web job estimates the trip once more after sending to check,
  and the reminder row records when the update sent. Turning reminders off and on the same
  day can repeat a reminder.
- **Ticket 280 note (November 6, 2026):** the Mac keeps, on the device only, each trip's digest,
  fire time and the leave time its reminder named, so a dismissed reminder is not sent again.
  Its text names the start (Home, your previous stop or your position) and when the estimate was
  checked, with no route duration. Travel estimates off on the Mac also stops its reminders.
  The three Mac phrases are listed in `departure-phrases.ts`, not yet approved (D7).
- **Ticket 277 note (November 6, 2026):** after sending, the record keeps the reminder time
  it named as its one check, until the update route runs. The update estimate stops at 80%
  of the monthly travel budget (D16), so near month end an update may not arrive. A trip
  that was dropped after its first estimate and then comes back gets no reminder. Failed
  reminders record a short code such as `no_subscription`.
- **Ticket 278 note (November 6, 2026):** the web notification names the leave time, the event
  title, the mode, the route time in minutes, the start (Home or the previous stop's title) and
  the arrival time. The titles travel only in the encrypted push payload; the link carries the
  trip digest only. The push service holds the notification at most until the leave time. The
  three web phrases are listed in `departure-phrases.ts`, not yet approved (D7).
- **D17 note (November 6, 2026):** the owner approved all Wave 4 wording: the three web and three
  Mac reminder phrases above and the twelve P-024 setting phrases. No travel phrase awaits
  approval.
- **Status:** logged.

## P-017: Calendar reads with no user session

- **Change:** owner decision D3, November 4, 2026. Tickets 276 and 277 let a hosted job read
  Calendar and route trips for an opted-in account with no user session. It reads the
  title only at send time, in memory.
- **Affected:** Tickets 276 and 277. Files: `components/settings/LegalContent.tsx`, Google
  OAuth verification materials. Related legal entry: L-016.
- **Surfaces:** Privacy, provider submissions.
- **Conflicting current text:**
  - Privacy, Google Calendar: "Vercel runtime processes Calendar API requests and returned
    event details while serving a refresh or preparing a briefing." A leave reminder check
    is a new processing moment.
  - Google OAuth verification text, if it describes reads only while the user is active.
    Not checked.
- **Update needed:** add the reminder check as a processing moment. State that it happens
  only for accounts that turned the reminder on, and that Cadence still stores no Google
  event details. Update the verification materials before the next submission.
- **Ticket 277 note (November 6, 2026):** the job reads Calendar, Behaviors and Occurrences
  for an opted-in account at least every 30 minutes, and again at send time, all day
  while reminders stay on. It reads titles only at send time.
- **Ticket 283 note (November 6, 2026):** the job now reads Outlook and iCloud Calendar the same
  way, with no user session. See P-026.
- **Status:** logged.

## P-018: Last estimates and per-trip refresh

- **Change:** owner decision D1, November 4, 2026 ("Last estimate and per-trip refresh").
  Ticket 268 keeps route results in `sessionStorage` across a reload, in the browser session
  only, and labels older times "Last estimate". Ticket 267 replaces the 3-hour rule with a
  whole-day pass and refreshes near a trip's leave time. Ticket 272 keeps the Daily Brief
  travel block visible after expiry. Related legal entry: L-014.
- **Affected:** Tickets 267, 268, 271 and 272. Files: `components/settings/LegalContent.tsx`,
  `docs/user-guide/travel.md`.
- **Surfaces:** Privacy, user guide.
- **Conflicting current text:**
  - Privacy, "Travel routing": "Device locations and route estimates stay in temporary
    memory". Privacy, retention table: "Memory for the current app session".
    `sessionStorage` is browser storage, though it still ends with the session.
  - `docs/user-guide/travel.md`, "Refresh travel estimates": "Marking a Behavior, editing a
    Note or returning to the window does not request again." and "Each refresh estimates
    trips that leave, or must arrive, within the next three hours."
  - `docs/user-guide/travel.md`, same section: "marks it as possibly stale after five
    minutes" and "the line says they may be stale".
- **Update needed:** say that estimates stay in browser session storage until the session
  ends or the listed events clear them. Describe the whole-day pass, the near-departure
  refresh, and the "Last estimate" label.
- **Ticket 272 note, November 5, 2026:** the brief block now keeps last estimates and late
  trips. The day's first brief waits up to 5 seconds for the first whole-day travel result,
  so it usually carries the signed conclusions. The guide's "When the Timeline has current
  travel estimates, the brief request also carries Cadence's signed trip and weather
  conclusions" stays true; it could add that the first brief waits briefly for them. The
  model still receives no times. Not yet edited.
- **Ticket 267 note, November 5, 2026:** the plan is in source. The quoted words did not
  change. The guide should also say that at 80% of the month's travel budget Cadence stops
  refreshing on its own, and Refresh travel still works.
- **Ticket 268 note, November 5, 2026:** clients follow the plan. Today's estimates stay in
  browser session storage across a reload and are cleared by sign-out, an account change,
  travel turned off, a travel settings change or a new day. A trip refresh keeps the other
  trips' times. Returning to the window requests only when a trip is due. The quoted words
  did not change. The 80% pause shows nothing new (owner, November 5, 2026: "Nothing new",
  `docs/DECISIONS.md`); a response reporting the whole budget used shows the approved line
  "Travel estimates resume on {date}." A changed trip whose stop has no title reads "A
  planned trip changed." (approved as written).
- **Status:** logged.

## P-019: Outlook and iCloud event locations read for routing

- **Change:** owner decision D4, November 4, 2026 ("All of these should be covered"). Ticket
  283 reads event locations from Outlook and iCloud and sends them to Google Maps to route.
  Cadence stores no event details.
- **Affected:** Ticket 283. Files: `components/settings/LegalContent.tsx`,
  `docs/user-guide/travel.md`, Microsoft and Apple connector materials.
- **Surfaces:** Privacy, user guide, provider submissions.
- **Conflicting current text:**
  - Privacy, "Outlook Calendar, iCloud Calendar, and Hevy": "Cadence requests only event
    titles, times, timezone, availability, response, and calendar names." and "Cadence reads
    selected calendars and normalizes event titles, times, timezone and availability. It
    discards unsupported details."
- **Update needed:** add locations to both connector descriptions and name Google Maps as
  their recipient. Say that Outlook and iCloud events now get leave times.
- **Ticket 283 note (November 6, 2026):** implemented, not merged. The travel route, the leave
  reminder job and the Timeline's own Outlook and iCloud reads now ask for locations. Outlook
  adds `location` and `isOnlineMeeting` to its Graph `$select`; Cadence joins the location's
  display name and address into one text and treats an online meeting's placeholder (such as
  "Microsoft Teams Meeting", with no address) as no location. iCloud keeps the VEVENT's
  `LOCATION` text it already received. Located events then route under the Google rules: the
  text goes to Google Maps for a place lookup, and an event without a location is not travel
  (D12). The hosted server stores no event detail; the place lookup keeps only the one-way key
  and place ID Ticket 214 already stores. The Daily Brief read never asks for locations, so
  its Outlook and iCloud model input is unchanged. The Privacy sentences quoted above become
  untrue once this ships. P-026 covers the reminder, Mac cache and Settings changes.

## P-020: Remembered places and attendance

- **Change:** owner decision D4, November 4, 2026. Ticket 281 stores a corrected place ID
  under the original text's key, so later events with that text resolve too. It adds a
  hosted-only per-event attendance record keyed by a digest. Turning travel off deletes both.
- **D12 note (November 5, 2026):** a located event is now in person and nothing asks about
  attendance (P-023), so no attendance answer exists to remember. Only the remembered place
  part of this entry still applies.
- **Affected:** Ticket 281. Files: `components/settings/LegalContent.tsx`,
  `docs/user-guide/travel.md`.
- **Surfaces:** Privacy, user guide.
- **Conflicting current text:**
  - `docs/user-guide/travel.md`, "Inspect travel and correct a journey": "Use for this
    journey changes temporary routing only." and "Leave and reopen the Timeline to discard
    journey corrections."
  - In-app text: "Applies only to this event revision while the Timeline is open."
  - Privacy, retention table, has no row for attendance answers.
- **Update needed:** say that corrections and attendance answers are remembered, what is
  stored, and how to delete them. Add a retention row.
- **Status:** logged.

## P-021: Next-trip marks, wider Directions and other travel guide wording

- **Change:** owner decisions D2 and D4, November 4, 2026. Ticket 269 replaces "Travel as of"
  with a next-departure line. Ticket 270 adds a marker and span for the next trip. Ticket 271
  adds Directions to the drawer and located Behavior rows. Ticket 273 adds next-step prompts.
  Ticket 274 keeps the leave-time question through a reload, with digests and end times in
  browser storage. Ticket 282 adds tomorrow's first trip.
- **Affected:** Tickets 269–271, 273, 274 and 282. Files: `docs/user-guide/travel.md`.
- **Surfaces:** user guide.
- **Conflicting current text:** `docs/user-guide/travel.md`:
  - "Refresh travel estimates": "The status line shows Travel as of and the time the
    estimates were observed." Also, from Ticket 269: "After the estimates expire, the line
    says they may be stale", and "the Timeline keeps the last estimates, marked as possibly
    stale". The line now shows the next trip, marked "Last estimate" with its check time, and
    Refresh travel shows only when that trip needs it.
  - "Learned travel habits": "Cadence remembers such trips only while the app stays open,
    so a reload before the event ends means no question that day."
  - From Ticket 271, "Open navigation": "Event details show available Calendar location
    text and a Search in maps link" and "A verified route can offer Directions". The drawer
    and located Behavior rows now have the link too, and Directions stays after an estimate
    expires. "Inspect travel and correct a journey": "event details allow an in-person or
    remote choice and a destination correction"; that form now opens from Change for this
    trip.
- **Update needed:** describe the line, the marker, Directions on rows and the drawer,
  tomorrow's first trip, and the remembered question.
- **Ticket 274 detail (November 5, 2026):** the question now survives a reload. Today's
  candidates stay in the tab's browser session as event digests and end times only, so a
  reload or new Timeline view in that tab still asks once after the event ends. A new tab
  does not inherit them. Not now now also lasts through a reload in that tab. The title comes
  from the current Calendar or Behavior read; a deleted event asks nothing. Sign-out, another
  account, travel turned off and a new day clear them. The guide sentence "Cadence remembers
  such trips only while the app stays open, so a reload before the event ends means no
  question that day" is now wrong. The Privacy Google Calendar section ("The web app holds
  returned event details in memory") still holds as written: only digests of event IDs and
  end times are stored, so no Privacy edit is proposed.
- **Ticket 270 detail (November 5, 2026):** the Timeline shows the next trip's magenta span
  and one marker without hovering. The owner has not yet picked the marker (rail label "Leave
  1:15", a slim row "Leave 1:15 PM for Dentist", or an axis tick only), so the guide text waits
  for that choice. A Behavior the next trip crowds shows its overlap line while collapsed. The
  three marker phrases are on the bench wording review, not yet approved (D7).
- **Ticket 270 detail, decision D13 (November 6, 2026):** the owner chose the marker. The span
  starts at the leave time; a short magenta leader runs from its top into the left rail with a
  small label, "Leave 9:35". Leave now, late and passed times read "Leave now", "May arrive
  late", "Arrive about {time}", "Home about {time}" or "Head home now". The slim-row phrases
  are gone. The guide's Timeline text can now describe this form. The label phrases await
  approval (D7).
- **Ticket 273 detail (November 5, 2026):** a trip with no leave time now says why with one
  action. "Add a place for {event}" and "Fix {event}'s place or attendance" open that event's
  Change for this trip with the destination focused, or Behaviors for a Behavior. "Is {event}
  in person or remote?" ends with In person and Remote, which answer for this trip in one tap.
  "Add Home in Settings" opens Travel settings. With Travel estimates off and a located event
  ahead today, the Timeline offers once "Turn on Travel estimates in Settings to get a leave
  time for {event}." with Not now; it only opens Settings, so consent stays with the toggle.
  The first-run Home and travel row reads Estimates off, not Saved, while the toggle is off.
  The guide's "Inspect travel and correct a journey" and "Set up travel" sections do not
  describe these steps. Five phrases are on the bench wording review, not yet approved (D7):
  In person, Remote, the offer, its Not now, and Estimates off. P-007 keeps the first-run
  row's label and purpose text unchanged.
- **D12 note (November 5, 2026):** "Is {event} in person or remote?", In person and Remote are
  gone, and "Fix {event}'s place or attendance" now reads "Fix {event}'s place". See P-023.
- **Ticket 282 detail (November 6, 2026):** after 5 PM, or once today has no trip left, Cadence
  estimates tomorrow's first trip once, from Home, in a request of its own. When today's line
  has nothing to say, it reads "Tomorrow: leave by 8:10 AM for Dentist." (bench row
  `line-tomorrow`, approved as written, D20). Tomorrow's trip gets no leave reminder, never enters
  the Daily Brief and adds no weather margin. Like today's view, its route view stays in the
  tab's browser session, with the first stop kept only as a digest; sign-out, travel turned off,
  a settings change and a new day clear it. The guide's "Refresh travel estimates" section
  describes today only. The Privacy text about browser storage of travel estimates names no
  day, so no Privacy edit is proposed.
- **Ticket 270 detail, decision D14 (November 6, 2026):** the label is one line ("Leave 1:20")
  on wide layouts and stacked on phones. The trip home's label reads "Home {time}". The owner
  approved "Leave {time}", the late and passed forms, "Home {time}" and the two D12 steps. No
  travel phrase awaits approval.
- **Status:** logged.

## P-022: Weather margin can mean arriving later

- **Change:** Ticket 265 stops a weather margin moving a departure before the trip's ready time.
  When the margin does not fit before the departure, the leave time stays and the margin follows
  the arrival. On a trip with an arrival target, that can mean arriving later or arriving late.
- **Affected:** Ticket 265. Files: `docs/user-guide/travel.md`.
- **Surfaces:** user guide.
- **Conflicting current text:** `docs/user-guide/travel.md`, "Weather margin": "Bad weather
  before a trip adds a fixed margin: leave earlier for an arrival, or expect to arrive later on
  a trip home."
- **Update needed:** say that a margin that cannot fit before the leave time means arriving
  later, for any trip. Weather stays off until the owner turns it on.
- **Approved wording** (owner, November 5, 2026): the margin line reads "15 min added for
  thunderstorms.", and a trip the margin makes late reads "You may arrive late: leave by
  1:20 PM from Home · walking, arrive 2:05 PM." before the leave time, or "You may arrive
  late: arrive 2:05 PM." after it.
- **Status:** logged.

## P-023: No attendance question, and no travel for events without a location

- **Change:** owner decision D12, November 5, 2026. A Calendar event with a location is in
  person; one without a location is not travel. It asks nothing, gets no route and never holds
  up a later trip; the Timeline and Daily Brief still show it as an event. The attendance
  question ("Is {event} in person or remote?" with In person and Remote) and the attendance
  choice in Change for this trip are removed; the correction asks only for the destination.
  "Fix {event}'s place or attendance to get a leave time for {event}." becomes "Fix {event}'s
  place to get a leave time for {event}.". The trip home with no saved Home reads "Add Home in
  Settings to estimate the return time.", whose first words open Travel settings, in place of
  "Return time unknown. Add Home in Settings to estimate it.". The two new sentences are on the
  bench wording review, not yet approved (D7).
- **Affected:** decision D12. Files: `docs/user-guide/travel.md`.
- **Surfaces:** user guide.
- **Conflicting current text:** `docs/user-guide/travel.md`, "Inspect travel and correct a
  journey": "When routing is available, event details allow an in-person or remote choice and a
  destination correction for that journey and event revision."; "Refresh travel estimates":
  "an event's time, location or attendance changes".
- **Update needed:** drop the in-person or remote choice; say an event without a location is not
  travel; describe the no-Home return sentence and its Settings link.
- **Status:** logged.

## P-024: Leave reminder switch and readiness list in Travel Settings

- **Change:** Ticket 279, November 6, 2026. How you travel gains one checkbox, off by
  default: "Remind me when it is time to get ready to leave." Below it, a readiness list
  names this device's notifications ("Notifications: {device state}.", with a "Turn on
  notifications" link), whether Home is saved, and where the estimate starts. Web says
  "Reminders estimate from Home or your previous stop, never from this device's position."
  A linked Mac says it reminds from its last estimate and names when that estimate was
  checked. A line says only Google Calendar events and Behaviors get reminders, not Outlook
  or iCloud events. The switch cannot turn on while Travel estimates is off. It is one
  switch per account, saved on the hosted server, and hidden on an unlinked Mac. All twelve
  new phrases are on the bench wording review, not yet approved (D7).
- **Affected:** Ticket 279, with P-016. Files: `docs/user-guide/travel.md`, "Learned travel
  habits", which the interaction registry links for INT-TRAVEL-013.
- **Surfaces:** Travel Settings, user guide.
- **Conflicting current text:** `docs/user-guide/travel.md` describes How you travel as
  get-ready time, arrival buffer and travel per place, with no reminder switch.
- **Update needed:** describe the switch, the readiness list, the Travel estimates
  requirement, that it applies to every device on the account, and which sources get
  reminders. P-016 carries the Privacy and retention wording.
- **D17 note (November 6, 2026):** the owner approved all twelve phrases as written.
- **Ticket 283 note (November 6, 2026):** the line "For now, only Google Calendar events and
  Behaviors get reminders, not Outlook or iCloud events." is removed, because Outlook and
  iCloud events now get reminders. Eleven phrases remain. See P-026.
- **Status:** logged.

## P-025: Corrected places are remembered for their location text

- **Change:** Ticket 281, as narrowed by decision D12, implemented November 6, 2026. When a
  Calendar event has a location and its corrected destination resolves, the hosted route
  stores the corrected place's Google place ID in `travel_place_cache` under the one-way key
  of the event's original location text. That text then resolves to the corrected place after
  a reload and for every other event, Behavior Where or saved Home with the same normalized
  text, for up to 365 days. No place or event text is stored. Turning travel off deletes the
  rows. A correction for an event without a location still lasts only while the Timeline is
  open. Correcting a place again replaces the remembered one, and correcting it back to the
  event's own location text forgets it (verifier fix). Refines P-020; nothing about
  attendance is stored (P-023).
- **Affected:** Ticket 281. Files: `lib/services/travel-route-refresh.service.ts`,
  `components/timeline/ExternalEventDetails.tsx`, `components/settings/LegalContent.tsx`,
  `docs/user-guide/travel.md`.
- **Surfaces:** Privacy, in-app copy, user guide.
- **Conflicting current text:**
  - Privacy, travel section: "To avoid repeat lookups, Cadence stores Google's place
    identifier for each looked-up location with the account, keyed by a one-way fingerprint
    of the typed text." The identifier under a fingerprint can now be a corrected place's.
  - `docs/user-guide/travel.md`, "Inspect travel and correct a journey": "Use for this
    journey changes temporary routing only." and "Leave and reopen the Timeline to discard
    journey corrections."
  - In-app text, Calendar details: "Applies to every event, Behavior and Home with the same
    location. Turning off Travel estimates forgets it." is new, approved with an owner change
    on November 6, 2026 (decision D20; it replaces the proposed "Applies to this event and other
    events at the same location."). The approved "Applies to this event until you close the
    Timeline." now shows only for an event without a location.
- **Update needed:** say that a corrected place is remembered for that location text,
  including for Behaviors and Home with the same text, that only a place identifier and a
  one-way key are stored, for how long, and that turning travel off or correcting back to the
  original text forgets it. The in-app note is approved (D20); the Privacy text and user guide
  still need the update.
- **Status:** logged.

## P-026: Outlook and iCloud events get leave reminders, and Mac-cached locations

- **Change:** Ticket 283 (decision D4), implemented November 6, 2026, not merged. Outlook and
  iCloud events with a location get leave times, trips and leave reminders under the same
  rules as Google Calendar events (P-019 covers the location read itself).
  - The hosted leave reminder job (Tickets 276 and 277) reads Outlook and iCloud Calendar for an
    opted-in account with no user session, through its own token channel. It decrypts the
    sealed Outlook refresh token or iCloud app-specific password the same way a signed-in read
    does. It reads locations for routing and titles only at send time, in memory.
  - The Travel Settings line "For now, only Google Calendar events and Behaviors get reminders,
    not Outlook or iCloud events." is removed.
  - The Mac's disposable Outlook and iCloud caches now hold event locations, as the Google
    Calendar cache already does.
  - Decision D18 (November 6, 2026) replaces the earlier note that such days lose the Daily
    Brief's signed travel conclusions. The brief now gets them for Outlook and iCloud stops when
    that Calendar's Daily Brief disclosure is on: yes/no fits, trip states and weather margins
    about those events, never times or places. With the disclosure off, a day with a stop from
    that Calendar gets none; a day where that Calendar has only unlocated events keeps them. No disclosure text changes; text describing the brief's travel
    facts should not say they cover Google Calendar events only.
- **Affected:** Ticket 283, with P-016, P-017, P-019 and P-024. Files:
  `components/settings/LegalContent.tsx`, `docs/user-guide/travel.md`, Microsoft connector
  submission materials.
- **Surfaces:** Privacy, Travel Settings, user guide, provider submissions.
- **Conflicting current text:**
  - Privacy, "Outlook Calendar, iCloud Calendar, and Hevy": "Cadence requests only event
    titles, times, timezone, availability, response, and calendar names." and "It discards
    unsupported details." Locations are now requested and kept for travel.
  - Privacy, retention table, "Desktop Outlook, iCloud, and Hevy caches": does not say the
    caches can hold event locations.
  - Privacy, Google Calendar processing moments (P-017) name only Google Calendar for the
    sessionless reminder check.
  - `docs/user-guide/travel.md`: names Google Calendar as the travel source. Not checked line
    by line.
- **Update needed:** say Outlook and iCloud events get leave times and reminders; name the
  sessionless reminder check for both connectors; add locations to the desktop cache row;
  describe the Teams-placeholder rule. Update the Microsoft connector materials before the next
  submission.
- **Status:** logged.

## P-027: Mac screen recovery message

- **Change:** Ticket 285 defect fix, implemented November 7, 2026. It reached `main` through
  PR #195 and ships in Mac 0.1.9 with the travel revamp (D23). When a Mac app
  screen fails to render, Cadence now shows "This screen could not be shown. Try again, or open
  another screen." with **Try again**, and keeps the navigation, account sync and Settings
  working. Before, the whole window went blank. If the app shell itself fails, the existing
  message "Cadence could not open. Quit and reopen the app to try again." now also covers render
  failures, not only a failed start. The owner approved both messages on November 7, 2026
  (D21).
- **Affected:** Ticket 285. Files: `apps/desktop/src/desktop-error-boundary.tsx`,
  `docs/user-guide/desktop-local.md`.
- **Surfaces:** in-app copy (Mac), user guide.
- **Conflicting current text:** `docs/user-guide/desktop-local.md`, "Retry loading local data",
  describes **Try again** only for local data that cannot be opened. It does not mention a
  screen that cannot be shown.
- **Update needed:** add one line to the user guide section describing the screen recovery
  message. The wording itself is approved (D21).
- **Status:** logged.

## P-028: Day notes in the Timeline, MCP and exports

- **Change:** a user can save one note for a whole day under each Timeline date. MCP
  read access (`cadence.read`) now includes day notes, and the occurrence write
  permission (`cadence.occurrences.write`) also edits day notes. Full JSON and
  BehaviorLog exports include day notes. Day notes have their own Note shortcuts pool.
  Code: `components/timeline/DayNoteControl.tsx`,
  `supabase/migrations/20261110120000_day_notes.sql`, Ticket 292.
- **Affected:** Ticket 292. Files: `docs/user-guide/timeline.md` (no day-note
  section; `INT-TIMELINE-012` points at "Save or edit an Occurrence Note" until it
  exists), `docs/user-guide/privacy-and-account.md` (what an AI client can read and
  write), the OAuth consent permission descriptions, the MCP developer docs, the
  Privacy page's description of stored notes and exports.
- **Conflicting current text:** consent and docs describe the occurrence write
  permission as "Mark Occurrences Completed, Not Completed, or Unresolved, and edit
  Occurrence notes", and read access as Behaviors, Occurrences, statuses and notes,
  without day notes.
- **Update needed:** add a "Save or edit a day note" user-guide section and point
  `INT-TIMELINE-012` at it; name day notes in Privacy's stored-data and export lists.
  The consent scope summaries in `packages/core/src/integration/scopes.ts` already name
  day notes (Ticket 292 says so). The generated developer reference adds the two tool
  pages; the hand-written changelog in `apps/marketing/src/data/developers.ts` still
  lists only 1.0.0 and needs a 1.1.0 entry.
- **Status:** logged.

## P-029: Daily Brief facts sent to OpenAI under the user's ChatGPT account

- **Change:** decided November 7, 2026 (`docs/DECISIONS.md`, D27); Tickets 297–299
  implement it. On a signed-in Mac with a connected ChatGPT plan, the Mac sends the Daily
  Brief facts to OpenAI under the user's own ChatGPT account, not Cadence's API account.
  Cadence's server prepares the facts and validates the output but makes no OpenAI request for
  that brief. ChatGPT access and refresh tokens stay in the Mac's Keychain; Cadence's server
  never receives them. The Mac shows the ChatGPT account's email. Disconnect
  revokes the refresh token at OpenAI. Web briefs and Mac briefs without plan usage are
  unchanged.
  - Ticket 298 (November 12, 2026) sets the server side of this flow. Cadence's server sends
    the prepared brief facts and model instructions to the signed-in Mac, with a signed
    envelope that holds the data needed to check the reply. The Mac returns the envelope with
    the model's reply. The envelope is signed, not encrypted, expires within 75 seconds, and
    holds only that user's own data; Cadence's server keeps no copy of the prepared request.
    Disclosures that say Cadence's server sends the facts to OpenAI should say that, on a
    plan, the server sends them to the user's Mac, and the Mac sends them to OpenAI.
- **Affected:** Tickets 294, 297, 298 and 299. Files: `components/settings/LegalContent.tsx`
  (Privacy, "Optional Daily Brief", the processor table's OpenAI rows; Trust, "Data
  boundaries"). Related legal entry: L-017.
- **Surfaces:** Privacy, Trust, provider submissions.
- **Conflicting current text:**
  - Privacy, "Optional Daily Brief": "Cadence sends today's Behavior schedule and completion
    history, including findings calculated from it, to OpenAI." and "Cadence requests
    store:false from OpenAI". On a plan, the Mac sends it under the user's account.
  - Processor table, OpenAI: "Optional Daily Brief generation where enabled" describes only
    Cadence's own use of OpenAI.
  - Trust, "Data boundaries": "Optional Daily Brief sends the context described in the Privacy
    Policy to OpenAI".
- **Update needed:** say that a Mac using a ChatGPT plan sends the same brief facts to OpenAI
  under the user's ChatGPT account, which OpenAI's terms and that account's data controls
  govern; that Cadence holds no ChatGPT token; and what Disconnect does. Confirm which OpenAI
  retention terms apply to plan requests.
- **Status:** logged.

## P-030: Daily Brief disclosure on a Mac using a ChatGPT plan

- **Change:** decided November 7, 2026 (D27); Ticket 299 implements it. On a Mac with plan
  usage, the brief runs on the user's ChatGPT plan, and a usage limit stops the brief with
  "Manage usage" instead of falling back to Cadence's key.
- **Affected:** Tickets 294 and 299. Files: `components/briefing/DailyBriefSettingsPanel.tsx`.
- **Surfaces:** in-app copy (Mac).
- **Conflicting current text:** Daily Brief settings: "Cadence sends today's Behavior schedule
  and completion history, including findings calculated from it, to OpenAI." and "OpenAI data
  retention may apply.", which links OpenAI's API data controls.
- **Update needed:** on a Mac with plan usage, say the brief runs on the user's ChatGPT plan
  and link the data controls that apply. Ticket 299 leaves this text unchanged and logs its own
  new card copy separately.
- **Status:** logged.

## P-031: User guide for using a ChatGPT plan

- **Change:** decided November 7, 2026 (D27); Ticket 299 implements it. Mac users can connect
  ChatGPT from Settings, see "Using ChatGPT plan", open "Manage usage" and disconnect.
- **Affected:** Tickets 294 and 299. Files: `docs/user-guide/timeline.md` ("Daily Brief"),
  `docs/user-guide/privacy-and-account.md` ("Outlook, iCloud, Hevy, and Daily Brief data").
- **Surfaces:** user guide.
- **Conflicting current text:** `docs/user-guide/timeline.md`, "Daily Brief": "Cadence sends
  today's Behavior schedule and bounded completion history, including findings calculated
  from it, to OpenAI." It names no ChatGPT plan option.
- **Update needed:** describe connecting ChatGPT on the Mac, plan usage on and off, the
  usage-limit state with "Manage usage" (no fallback to Cadence's key), reconnect and
  Disconnect, and that the web app has no ChatGPT option.
- **Status:** logged.

## P-032: Marketing claim "Use your ChatGPT plan"

- **Change:** decided November 7, 2026 (D27). After Ticket 300 passes and a Mac release ships
  the feature, marketing may say Mac users can run the Daily Brief on their ChatGPT plan.
- **Affected:** Tickets 294, 299 and 300. Files: `apps/marketing/src/data/faq.ts`
  ("use-external-ai"), `apps/marketing/src/data/routes.ts`,
  `apps/marketing/src/pages/about.astro`. Related legal entry: L-019.
- **Surfaces:** marketing.
- **Conflicting current text:** FAQ, "Can I analyze my Record with an AI service?": "When
  enabled, Daily Brief separately sends selected tracking information to OpenAI". It names no
  ChatGPT plan option.
- **Update needed:** after release, add "Use your ChatGPT plan" for Cadence for Mac, naming it
  Mac only and following OpenAI's brand guidelines. No claim before release.

## P-033: Settings groups, Trust links, Delete account link and auto-save

- **Change:** decided November 10, 2026 (`docs/DECISIONS.md`); not implemented. Settings
  becomes four groups (General, Connections, Planning, Account and data). The Trust and
  legal section becomes one line of Privacy, Terms and Trust links at the end of the page.
  Delete account becomes a plain link at the end of the page that opens the same form.
  Most settings save as they change, so **Save travel settings** goes away; **Save
  timezone** stays. Settings wording is rewritten to be clear and warm.
- **Affected:** Tickets 301, 302, 303 and 309. Files: `app/(app)/settings/page.tsx`,
  `components/settings/*`, `apps/desktop/src/settings-screen.tsx`.
- **Surfaces:** in-app copy, user guide.
- **Conflicting current text:** `docs/user-guide/privacy-and-account.md`: "Under **Trust
  and legal**, choose **Privacy**, **Terms**, or **Trust**." and "In **Delete account**,
  choose **Open Export**." `docs/user-guide/travel.md`: "Select Save travel settings after
  changing Home or usual travel." `docs/user-guide/timeline.md`: "Settings lists every
  read-only source under **Connected sources**".
- **Update needed:** rewrite those user guide steps for the groups, the links line, the
  Delete account link and auto-save. Review each rewritten in-app sentence from Ticket 309
  that states what Cadence does with data.
- **Ticket 309 additions (November 10, 2026).** Ticket 309 rewrote Settings wording but left
  every sentence that states what Cadence sends, stores or shares. These kept sentences need
  plainer wording in Ticket 246. The before-and-after list is
  `docs/qa/2026-11-10-settings-wording.md`.
  - `components/settings/ConnectorLibrary.tsx`, Connected sources: "Optional read-only
    context from other services. Sources never change Behaviors, Occurrences, statuses,
    Notes, or tracked time." "Context" is vague; name what shows (events, workout times).
  - `components/settings/GoogleCalendarPanel.tsx`: the description "Read-only context from
    the Google account used for Cadence. …"; the connected line "Cadence reads selected
    calendars only. Disconnecting removes this Calendar connection …"; both disconnect
    results, including "Google could not confirm grant revocation; remove Cadence in Google
    account permissions if needed"; and the wrong-account paragraph ("Removing Cadence
    Calendar access there affects the entire Calendar project …"). "Grant", "revocation"
    and "Calendar project" are jargon.
  - `components/settings/OutlookCalendarPanel.tsx`: the description "Read-only calendar
    context from a personal, work, or school Microsoft account. …"; the permission
    disclosure "Microsoft asks you to allow reading your calendars, which covers event
    details. …"; the connected line "… Disconnecting deletes Cadence's saved Microsoft
    access; Microsoft keeps the permission until you remove it there."; the disconnect
    result "Cadence deleted its saved Microsoft access."
  - `components/settings/IcloudCalendarPanel.tsx`: the description "Read-only calendar
    context from your Apple Account. …"; `ICLOUD_CUSTODY_COPY`, which says twice that Apple
    does not limit the password to Calendar; the connected line "… Disconnecting deletes
    Cadence's saved copy; Apple keeps the app-specific password active …"; the disconnect
    result "Cadence deleted its saved Apple Account email and app-specific password."
  - `components/settings/HevyPanel.tsx`: the description "Provider responses can contain
    exercises, titles, notes, sets and weights; Cadence discards these details." Ticket 309
    names "provider responses" as jargon; a plainer form is "Hevy also sends exercises,
    titles, notes, sets and weights. Cadence does not keep them." The intake sentence
    "Cadence stores it encrypted on its server, never on this device, and scans at most 500
    workouts across your full history, even for today." is one long sentence. The connected
    line "Disconnecting deletes Cadence's saved key. …" and the disconnect result "Cadence
    deleted its saved API key."
  - `lib/ui/connectors.ts`, `CONNECTOR_REVOCATION_COPY`: the Microsoft, Hevy and Apple
    removal steps, also shown in Delete account.
  - `components/settings/ConnectedAppsPanel.tsx`: "AI clients with access to this Cadence
    account. Disconnect stops their access immediately." The section is "Connected apps"
    and each item says "Verified client" or "Unverified client", as the consent screen
    (`components/oauth/ConsentForm.tsx`) does. Choose one name, app or client, in Settings
    and consent text together.
  - `components/settings/TravelSettingsPanel.tsx`: the Travel estimates disclosure ("While
    this is on, Cadence sends trip start and end points …"); "Cadence saves only the places
    you enter and the travel habits you tell it. Device positions and route results stay
    temporary …"; "A current position is available. Cadence did not save it." The Home help
    text and the Home lookup message stay with P-036.
  - `components/briefing/DailyBriefSettingsPanel.tsx`: each source's "Sends …" line; the
    coverage line "Only timing is sent, never event titles, …"; the reminder history and
    Notes disclosures; the closing paragraph "Cadence sends today's Behavior schedule and
    completion history, including findings calculated from it, to OpenAI. …"; the panel
    description "Cadence can prepare one read-only briefing …", which repeats the drawer's
    purpose line; and the Mac line "Hosted context does not include unsynchronized or
    local-only desktop data." ("hosted context" is jargon).
  - `components/settings/AccountDeletionPanel.tsx`: "Account deletion removes the
    signed-in Cadence account and its hosted behavior records. This cannot be undone."
    ("hosted behavior records" is jargon) and "Deletion also removes Cadence's saved access
    for connected sources. …"
  - `apps/desktop/src/settings-screen.tsx`, Local profile: "Tracking data uses this Mac's
    SQLite database as an offline working copy. Account changes synchronize while Cadence
    runs with connectivity. Native reminders stay on this Mac, and desktop email delivery
    remains inactive." and "Tracking data stays on this Mac. No cloud account or email
    delivery is connected." `SETTINGS_ACCOUNT_PURPOSE`: "Optional. Link this Mac to your
    Cadence account to synchronize tracking data and connect sources." "SQLite", "working
    copy" and "connectivity" are jargon.
  - `apps/desktop/src/account/account-panel.tsx`: "SQLite is this Mac's offline working
    copy. Account changes synchronize while Cadence runs with connectivity."; "Your local
    data has not been uploaded or replaced. …"; "Disconnecting does not delete hosted
    account data."
  - `apps/desktop/src/local-database-controls.tsx`: "Cadence stores the live database in its
    macOS Application Support folder."
  - User guide text that Ticket 309's renamed labels make stale:
    `docs/user-guide/reminders-and-timezone.md` ("**Detected _timezone_**", "**Use detected
    timezone**"; timezone options now read as places, such as "New York"),
    `docs/user-guide/timeline.md` ("**Show Calendar context on Timeline**", "**Show
    all-day events**", "**Refresh Calendar**", and "choose calendars in Connectors"),
    `docs/user-guide/desktop-local.md` ("**Request notification permission**", "**Refresh
    reminder coverage**", "**Apply conflict decisions**", "**Discard drafts and restart**").
    The new labels are "Your device is set to …", **Use device timezone**, **Show Google
    Calendar events on Timeline**, **Show all-day Google Calendar events**, **Refresh Google
    Calendar**, Connected sources, **Allow notifications**, **Check reminders**, **Apply
    choices** and **Discard changes and restart**. The Mac's section is now
    **Notifications**, not Native notifications.
- **Status:** logged.

## P-034: Note shortcuts on for everyone

- **Change:** decided November 10, 2026 (`docs/DECISIONS.md`); not implemented. Note
  shortcuts are on by default. A Behavior no longer needs its own switch, repeated Notes
  are matched without a request, and Settings shows no Note shortcuts control. The stored
  switch stays so the control can return.
- **Affected:** Ticket 305. Files: `components/note-shortcuts/NoteShortcutControls.tsx`,
  `packages/core/src/types/note-shortcut.ts`, `docs/PRODUCT_SPEC.md` ("Recurring Note
  shortcuts contract"), `docs/UI_SPEC.md` ("Note shortcut controls").
- **Surfaces:** in-app copy, user guide, Privacy.
- **Conflicting current text:** `docs/user-guide/timeline.md`, "Use a Note shortcut": "Open
  **Settings** and enable **Note shortcuts**. Open an active Behavior's **Details and
  Settings**, enable its Note shortcuts, then choose **Find repeated". `docs/user-guide/desktop-local.md`,
  "Note shortcuts": "Settings controls the global **Note shortcuts** setting." Privacy text
  on Note shortcuts was not checked.
- **Update needed:** rewrite both user guide sections. Check whether the Privacy page
  describes Note shortcuts as opt-in and correct it if so.
- **Status:** logged.

## P-035: One Daily Brief choice for connected sources, and one Google Calendar connection

- **Change:** decided November 10, 2026 (`docs/DECISIONS.md`); not implemented. One Daily
  Brief choice covers every connected source, with a per-source list under Advanced. Daily
  Brief reads Google Calendar through the Timeline connection, and the separate **Google
  Calendar for Daily Brief** connection is retired.
- **Affected:** Tickets 306 and 307. Files: `components/briefing/DailyBriefSettingsPanel.tsx`,
  `components/settings/GoogleCalendarPanel.tsx`, `components/settings/LegalContent.tsx`.
  Related legal entry: L-021. Related: P-010 and P-012 (Google verification).
- **Surfaces:** Privacy and Terms, in-app copy, user guide, marketing, provider submissions.
- **Conflicting current text:** Privacy: "Google Calendar, Outlook Calendar, iCloud Calendar
  and Hevy each need a separate Daily Brief choice. Connecting a source or displaying it on
  Timeline does not grant model access." and "Daily Brief reads Calendar only through that
  connection, never through the Timeline connection". Terms: "Separate choices control
  optional Calendar timing, reminder delivery counts, and selected Notes." In-app: "Calendar
  timing, recorded workouts and the sources above are optional, and each needs its own
  choice here." `docs/user-guide/timeline.md`: "Outlook Calendar, iCloud Calendar and Hevy
  each need their own choice" and the section "Calendar for Daily Brief".
  `apps/marketing/src/data/faq.ts`, `new-connector-model-choice`: "No. Google Calendar,
  Outlook Calendar, iCloud Calendar and Hevy each need a separate default-off Daily Bri…".
  `tests/legal-content.test.tsx` asserts parts of the Privacy text.
- **Update needed:** rewrite each passage for one choice and one Google connection. Say
  that a source connected later is covered by the choice already made. Update the Google
  verification narrative before any submission.
- **Status:** logged.

## P-036: Home from the current location

- **Change:** decided November 10, 2026 (`docs/DECISIONS.md`); not implemented. A button
  beside Home reads the device position once, sends it to Google to get an address, and
  fills the Home field for the user to confirm. The position is not stored.
- **Affected:** Ticket 308. Files: `components/settings/TravelSettingsPanel.tsx`,
  `lib/services/travel-provider.ts`, `docs/COSTS.md`.
- **Surfaces:** Privacy, in-app copy, user guide.
- **Conflicting current text:** Privacy: "Cadence reads the device location only while
  Cadence is open in the foreground: during an explicit permission check, during a travel
  refresh, and once when the Timeline opens with a current estimate". In-app: "Use a full
  address. Trips home and Behaviors set to Home use it." `docs/user-guide/travel.md`:
  "**Home (optional)**: a full address."
- **Update needed:** add the Home button to the list of location reads and to what is sent
  to Google Maps Platform. Rewrite the Home help text and the user guide line.
- **Status:** logged.

## P-037: Daily Brief text in Mac builds released before Ticket 307

- **Change:** implemented November 10, 2026 on web and in the Mac source (Ticket 307).
  Daily Brief reads Google Calendar through the Timeline connection once hosted migration
  `20261110160000` runs. Installed Cadence for Mac builds released before this change
  (0.1.9 and earlier) still render the old Daily Brief Settings copy from their own bundle.
- **Affected:** Tickets 306 and 307. Files: the Daily Brief Settings copy shipped in
  published Mac builds. Related: P-035 and L-021.
- **Surfaces:** in-app copy on installed Mac builds; desktop release notes.
- **Conflicting current text:** published Mac builds say "Your Timeline Google Calendar
  connection is never used", which becomes false after the migration, and still offer the
  separate Google Calendar for Daily Brief connection, which the server now refuses.
- **Update needed:** ship a Mac release with the new panel, and decide whether the release
  notes or an in-app notice should tell users of older builds. Until then the older text
  stays on those Macs.
- **Status:** logged.

## P-038: Hevy workouts can complete linked Behaviors

- **Change:** decided November 10, 2026 (D28). After Tickets 310–324 ship, a Behavior the
  user links to Hevy is marked Completed when a matching workout is recorded. There is no
  approval for each completion (D28.1). Each one is labeled "From Hevy", and the user can
  change it. Cadence never changes a status the user set. No code has shipped; today's
  text stays accurate until Ticket 323 passes.
- **Affected:** Tickets 310, 317 and 323. Files: `components/settings/LegalContent.tsx`,
  `components/settings/HevyPanel.tsx`, `docs/user-guide/privacy-and-account.md`,
  `docs/user-guide/timeline.md`, `apps/marketing/src/data/faq.ts` ("hevy-timing-limits").
- **Surfaces:** Privacy, in-app copy, user guide, marketing.
- **Conflicting current text:**
  - Privacy, "Outlook Calendar, iCloud Calendar, and Hevy": "Workouts never automatically
    complete or change a Behavior or Occurrence."
  - Hevy panel in Settings: "A workout never completes a Behavior."
  - User guide, privacy and account: "A workout never completes a Behavior or proves free
    time." Timeline: "A recorded workout never completes a Behavior and never shows when
    you are free."
  - FAQ, "What does the Hevy connector use?": "Workouts never automatically complete a
    Behavior or prove free time."
- **Update needed:** at release, say a workout completes a Behavior only when the user
  links that Behavior to Hevy; describe the label, how to change a completion, the 30-day
  window and that no notification is sent. Add copy entries for the link form (Ticket 317).
- **Status:** logged.

## P-039: Stored Hevy workout times and routine digests

- **Change:** decided November 10, 2026 (D28.3, D28.6). Cadence will store, with the
  account: source links (the Behavior, the source and digests of the chosen routine
  identifiers), source matches (an opaque activity reference, the workout's start and end,
  and the Occurrence's scheduled time) and a check state for each source. Today Cadence
  stores no Hevy record on its server except the sealed key.
  - Routine identifiers are kept only as account-scoped SHA-256 digests. Titles,
    exercises, sets, weights and notes are still never stored.
  - Matches are tracking history. Disconnecting Hevy keeps them; deleting the account
    removes them.
  - Ticket 320 syncs links and matches to linked Macs, into SQLite and user-created
    backups.
  - Status events export with their provenance. Match timing exports only if Ticket 322
    adds it.
- **Affected:** Tickets 310, 314, 320 and 322. Files: `components/settings/LegalContent.tsx`,
  `docs/user-guide/privacy-and-account.md`, `apps/marketing/src/data/faq.ts`. Related legal
  entry: L-023.
- **Surfaces:** Privacy, Trust, user guide, marketing.
- **Conflicting current text:**
  - Privacy, "Outlook Calendar, iCloud Calendar, and Hevy": "Cadence does not persist
    these source events or workouts in its hosted database." and "Cadence discards these
    details and exposes only recorded workout timing and duration."
  - Privacy, provider table, "Microsoft Graph, Apple iCloud, and Hevy": "Hevy details are
    discarded after receipt".
  - User guide, privacy and account: "Cadence discards them and keeps only
    identity/revision and timing fields needed for normalized snapshots."
  - FAQ, "What does the Hevy connector use?": "API responses can include exercises, sets,
    weights, titles, routines and notes; Cadence discards these details."
- **Update needed:** name the stored fields and where they live; say routine identifiers
  are kept as digests; state retention on disconnect and on account deletion; add Mac
  storage and backups after Ticket 320.
- **Status:** logged.

## P-040: Hevy routine titles shown in the link form

- **Change:** decided November 10, 2026 (D28.3). The Behavior form's routine picker reads
  routine titles from Hevy and shows them so the user can choose. The titles are not
  stored or logged. The allowlist of Hevy reads gains `GET /v1/routines`, and
  `GET /v1/workouts/events` if Ticket 311 selects it.
- **Affected:** Tickets 310, 315 and 317. Files: `components/settings/LegalContent.tsx`,
  `components/settings/HevyPanel.tsx`, `docs/user-guide/privacy-and-account.md`.
- **Surfaces:** Privacy, in-app copy, user guide.
- **Conflicting current text:**
  - Privacy, "Outlook Calendar, iCloud Calendar, and Hevy": "Provider responses can
    contain workout titles, exercises, sets, weights, routines and notes. Cadence discards
    these details and exposes only recorded workout timing and duration."
  - Hevy panel in Settings: "Provider responses can contain exercises, titles, notes, sets
    and weights; Cadence discards these details."
- **Update needed:** say routine titles are shown in the link form and not kept, and name
  the added reads.
- **Status:** logged.

## P-041: Hevy is read in the background, over 30 days

- **Change:** decided November 10, 2026 (D28.5, D28.6). For an account with a source link,
  a hosted job reads Hevy without Cadence being open: once before a reminder, at intervals
  after a scheduled start, and once a night. Opening the Timeline also runs a check.
  Matching covers today and the 30 prior local dates, and a past day can change with no
  notification. The Hevy panel shows the last successful check time.
- **Affected:** Tickets 310, 316 and 321. Files: `components/settings/LegalContent.tsx`,
  `components/settings/HevyPanel.tsx`, `docs/user-guide/timeline.md`. Related legal entry:
  L-023.
- **Surfaces:** Privacy, in-app copy, user guide.
- **Conflicting current text:**
  - User guide, Timeline: "Choose **Refresh Hevy** to read today's workouts now."
  - Hevy panel in Settings: "Hevy connected. Recorded workouts from today appear on the
    Timeline."
  - No current text says Cadence reads Hevy while the app is closed or reads more than
    today for display.
- **Update needed:** say when Cadence reads Hevy for a linked Behavior, that it does so
  with the app closed, how far back it looks and that past days can change.
- **Status:** logged.

## P-042: Marketing claim: log a workout once

- **Change:** decided November 10, 2026 (D28). After Ticket 323 passes and the feature is
  on, marketing may say a workout logged in Hevy completes the linked Behavior in Cadence.
- **Affected:** Tickets 310 and 323. Files: `apps/marketing/src/data/faq.ts`
  ("hevy-timing-limits", "new-connector-availability"). Related legal entry: L-023.
- **Surfaces:** marketing.
- **Conflicting current text:** FAQ, "What does the Hevy connector use?": "Workouts never
  automatically complete a Behavior or prove free time."
- **Update needed:** after release, describe linking a Behavior to Hevy. State that Hevy
  Pro is required and that the link is opt-in for each Behavior. No claim before release.
- **Status:** logged.

## P-043: Connector completion in-app copy

- **Change:** Tickets 317 and 318 add in-app text, shown only while
  `CADENCE_CONNECTOR_COMPLETION` is on: the "Complete from Hevy" section ("A matching
  workout marks this Behavior Completed on the workout's day. It never changes a status
  you set, and each completion is labeled “From Hevy”."), its refusal and save messages,
  the Timeline line "From Hevy" or "From Hevy · 2 workouts", "Workout in Hevy", the Hevy
  panel's "Last checked for completed Behaviors …", and the Behaviors review line "On
  schedule 6 of 9. Usually 40 min later."
- **Affected:** Tickets 317 and 318. Files: `components/behaviors/SourceLinkSettings.tsx`,
  `components/timeline/OccurrenceRow.tsx`, `components/settings/HevyPanel.tsx`,
  `packages/core/src/resolvers/analytics.resolver.ts`,
  `packages/core/src/services/timeline-source-evidence.ts`.
- **Surfaces:** in-app copy, user guide.
- **Conflicting current text:** the Hevy panel description still ends "A workout never
  completes a Behavior." (P-038). It is accurate while the flag is off.
- **Update needed:** review the new strings in the messaging track before Ticket 323
  turns the flag on, together with P-038, and add the user-guide steps.
- **Status:** logged.

## P-045: "Use your ChatGPT plan" card copy on the Mac

- **Change:** Ticket 299 adds the Mac-only Settings card, hidden unless a build sets
  `VITE_CADENCE_CHATGPT_PLAN=1` (owner decision, November 12, 2026). Strings: the title
  "Use your ChatGPT plan"; the description "Run the Daily Brief on this Mac with the usage
  included in your ChatGPT plan. Cadence still prepares each brief and checks the reply.
  Cadence itself charges nothing."; "ChatGPT sign-in opens in your browser."; "Continue with
  ChatGPT"; "Finish signing in to ChatGPT in your browser."; "Cancel ChatGPT sign-in";
  "ChatGPT account"; "Email not shared"; "Using ChatGPT plan"; "Plan usage is off. The Daily
  Brief uses Cadence until you turn it on."; "Reconnect ChatGPT to use your plan. The Daily
  Brief waits until you reconnect or disconnect."; "Manage usage"; "Disconnect ChatGPT";
  "ChatGPT is disconnected."; "ChatGPT is disconnected on this Mac. OpenAI did not confirm
  it, so Cadence may still be listed in your ChatGPT settings."; and the one-time
  confirmation "You’re using your ChatGPT plan", "The Daily Brief on this Mac now uses your
  ChatGPT plan. You can manage usage in ChatGPT settings." and "Got it". Stale account
  controls show "The Cadence account changed. Open Settings and try again." Concurrent
  connection changes show "The ChatGPT connection is changing. Try again when it finishes."
- **Affected:** Ticket 299. Files: `components/briefing/ChatGptPlanCard.tsx`,
  `apps/desktop/src/chatgpt/chatgpt-plan-settings.tsx`, `apps/desktop/src/chatgpt/connection.ts`.
- **Surfaces:** in-app copy (Mac), user guide.
- **Conflicting current text:** none shown today; the feature is hidden. The description's
  claim that Cadence prepares and checks each brief relates to P-029 and P-030, which still
  describe sending facts to OpenAI under Cadence's account only.
- **Update needed:** review the strings with P-029 to P-031 before the owner turns the
  feature on; OpenAI's wording ("Continue with ChatGPT", "Using ChatGPT plan", "Manage
  usage", "You’re using your ChatGPT plan", "Got it") comes from its UI guidelines (L-019).
- **Status:** logged.

## P-046: Daily Brief ChatGPT plan states on the Mac

- **Change:** Ticket 299 adds hidden Daily Brief bubble states on the Mac: "Using ChatGPT
  plan" with "Manage usage"; "ChatGPT plan usage is off, so this brief did not use your
  plan." with "Continue with ChatGPT"; "ChatGPT usage limit reached. Review your plan or
  Cadence’s limit in ChatGPT settings." with "Manage usage" and "Try again"; "Your ChatGPT
  plan can’t run the Daily Brief. To use Cadence instead, disconnect ChatGPT in Settings.";
  "Reconnect ChatGPT to load today’s Daily Brief on your plan." with "Continue with
  ChatGPT"; and "ChatGPT could not run today’s Daily Brief. Try again later."
- **Affected:** Ticket 299. Files: `components/briefing/DailyBriefBubble.tsx`,
  `components/briefing/DailyBriefLauncher.tsx`.
- **Surfaces:** in-app copy (Mac), user guide.
- **Conflicting current text:** none shown today; the feature is hidden.
- **Update needed:** review with P-031's user-guide work before the owner turns the
  feature on.
- **Status:** logged.

## P-047: Count an unlinked Hevy workout

- **Change:** Ticket 324 adds "Count the 6:05 PM Hevy workout" to today's expanded
  Unresolved rows on the web, for a workout no link accepted. It marks the row Completed as
  the user's own mark and keeps the workout's start and end time on the Occurrence. Refusal
  messages: "A link already uses this workout.", "This was already marked.", "Hevy no longer
  lists this workout.", "This workout is shorter than 5 minutes.", "Hevy is not connected."
  "The workout could not be counted. Try again." and "Marked Completed. The workout time was
  not saved. Try again."
- **Affected:** Ticket 324. Files: `components/timeline/CountWorkoutButtons.tsx`.
- **Surfaces:** in-app copy, user guide (connected sources section), Privacy (workout times
  are stored for a counted workout, as for linked ones).
- **Conflicting current text:** the user guide describes only linked completions.
- **Update needed:** describe counting by hand beside "Complete from Hevy"; confirm the
  Privacy text on stored workout times covers it.
- **Status:** logged.

## P-048: Launch narrative replaces the record-first positioning

- **Change:** decided November 13, 2026 (D30). Cadence's public positioning is "behavioral
  remodeling assistant". `docs/NARRATIVE.md` holds the core sentence, three claims, the
  marketing register, the price statement and a claims table. Public copy derives from it.
- **Affected:** Ticket 327 (the source), Ticket 246 (the pre-launch pass). Files:
  `apps/marketing/src/pages/index.astro`, `apps/marketing/src/pages/about.astro`,
  `apps/marketing/src/data/faq.ts`, `apps/marketing/src/data/routes.ts`,
  `apps/marketing/src/data/site.ts`, `apps/marketing/src/data/developers.ts`, `README.md`,
  `integrations/chatgpt-plugin/plugin.json`, `integrations/claude-plugin/.claude-plugin/plugin.json`.
- **Surfaces:** marketing, README, developer docs, plugin listings.
- **Conflicting current text:**
  - Homepage hero: "A record for changing what you repeat." Homepage: "It does not infer
    causes, diagnose patterns, or prescribe a response."
  - About: "It is not a social tracker, collaboration product, medical dosing app, payment
    system, or AI coach." About and FAQ: "Hosted MCP launch remains pending." MCP has been
    live since October 29, 2026.
  - FAQ, "What does Cadence cost?": "Cadence is currently available without charge."
  - FAQ, "What does the Hevy connector use?": "Workouts never automatically complete a
    Behavior". See P-042.
  - README: "Cadence does not send behavior data to an AI provider." Daily Brief sends
    disclosed context to OpenAI.
  - `developers.ts`: "Hosted launch, live Claude and ChatGPT acceptance, and directory
    approval are pending."
  - Plugin listings: "Track and review routines"; the product term is Behavior.
  - Site description: "Cadence records recurring behavior through explicit decisions,
    preserved context, longitudinal review, and portable BehaviorLog data."
- **Update needed:** rewrite these surfaces from `docs/NARRATIVE.md` under a marketing
  ticket. Publish only claims whose row in its "Claims" table is live. Use "Cadence is free
  during the beta. It will not stay free." Update `tests/public-content-contract.test.ts`
  with the copy. **Reminder / follow-on trigger (owner hold, November 25, 2026):** as soon
  as the pre-beta marketing site rewrite ships to `https://cadence-me.com`, immediately
  return to **Ticket 245** (`P-090`; `docs/qa/2026-10-12-agentic-calendar.md` and
  `docs/qa/2026-11-25-google-calendar-mcp-spike.md`) to re-record the single-take Google
  OAuth verification demo video against the updated homepage and submit
  `cadence-calendar-agent-prod` in Google Auth Platform Verification Center (must complete
  before Google's February 1, 2027 Workspace AI Tools Addendum deadline).
- **Status:** drafted. Ticket 246 site rewrite (December 19, 2026) rewrites the homepage, About, FAQ, Markdown mirrors, site description, developer release notice, README opening and plugin listings; resolved once deployed to `https://cadence-me.com`.

## P-049: Complete from Hevy at Behavior creation

- **Change:** Ticket 329 shows "Complete from Hevy" in Create behavior on the web, with the
  line "Saved when you create the Behavior." After creation the confirmation reads "Behavior
  created and linked to Hevy.", or "Behavior created." followed by the refusal and "Set the
  Hevy link in this Behavior's settings.", or "Behavior created. The Hevy link was not
  saved. Set it in this Behavior's settings."
- **Affected:** Ticket 329. Files: `components/behaviors/SourceLinkSettings.tsx`,
  `components/behaviors/BehaviorCreateSection.tsx`.
- **Surfaces:** in-app copy, user guide (connected sources section).
- **Conflicting current text:** the user guide describes linking from an existing
  Behavior's settings only.
- **Update needed:** say the link can be chosen while creating a Behavior.
- **Status:** logged.

## P-050: Complete from Hevy on the Mac

- **Change:** Ticket 330 shows the web's Complete from Hevy control and its messages on a
  linked Mac, in Behavior settings and Create behavior.
- **Affected:** Ticket 330. Files: `apps/desktop/src/behaviors-screen.tsx`,
  `apps/desktop/src/calendar/source-links.ts`.
- **Surfaces:** in-app copy (Mac), user guide.
- **Conflicting current text:** text that says Hevy links are set on the web only.
- **Update needed:** say a linked Mac can set them too.
- **Status:** logged.

## P-051: Sign-in is no longer Google only

- **Change:** decided November 13, 2026 (D31). A person will create an account and sign in
  with Google, with email (a link or a 6-digit code, no password) or with Apple, on web
  and the Mac. Connecting Google Calendar will add that Google account as a sign-in
  method. Auth email will go through Sequenzy. Each method is behind a flag that is off
  in production until Ticket 337 passes for it. **Email sign-in is live in production
  since November 13, 2026, 21:35Z** (`CADENCE_SIGN_IN_EMAIL` on), so the Google-only text
  below is now wrong for email.
- **Affected:** Tickets 331–337. Files: `components/settings/LegalContent.tsx`,
  `README.md`, `docs/user-guide/public-and-sign-in.md`,
  `docs/user-guide/privacy-and-account.md`, `docs/user-guide/desktop-local.md`,
  `docs/user-guide/README.md`, `app/(auth)/login/page.tsx`,
  `apps/desktop/src/account/account-panel.tsx`,
  `components/settings/GoogleCalendarPanel.tsx`,
  `components/settings/WebGoogleCalendarPanel.tsx`.
- **Surfaces:** Privacy, Terms, in-app copy, user guide, README, provider
  submissions (Google OAuth verification text that describes sign-in; Apple's Sign in
  with Apple setup). Marketing pages were searched for "Google sign-in" text on November
  13, 2026 and none was found.
- **Conflicting current text** (accurate until a method's flag turns on):
  - Privacy: "Google sign-in can provide an account identifier, email address, and profile
    information." "Each requires its own Google consent for the same Google account used
    to sign in."
  - Privacy, providers table: "User-selected Google sign-in and optional Google Calendar
    connections, each with its own consent and API access".
  - Privacy, "Security": "Cadence uses Google sign-in through Supabase Auth". "Users
    should protect their Google account".
  - Terms: "Sign-in uses Google through Supabase Auth. The user is responsible for
    securing the Google account and device".
  - README: "Google login for independent single-player accounts".
  - User guide: "Sign in with Google" section and **Continue with Google** steps; "Sign in
    with Google again to start a new session."; "Sign in with Google if needed." (AI
    client connection); "Connect a Google account" and **Sign in with Google** on the Mac;
    "requires the same Google identity" for Calendar.
  - Mac account panel: "Sign in with the Google account you use for Cadence."
  - Calendar panel: "Use the same Google account as your Cadence account."
- **Update needed:** name each live method. Say what Cadence receives from Apple (an
  account identifier, an email address that may be a Hide My Email relay address, and a
  name on first sign-in; not rechecked) and from an email sign-in (the address). Say that
  sign-in emails are sent through Sequenzy and name Apple as a provider. Say that
  connecting Google Calendar adds that Google account as a sign-in method. Describe adding
  and removing a sign-in method. In-app text changes inside Tickets 331–336; Privacy,
  Terms, README and the user guide change in the messaging track. Update
  `tests/legal-content.test.tsx` with the copy.
- **Now out of date (November 13, 2026, 21:36Z):** `CADENCE_SIGN_IN_APPLE` and
  `CADENCE_SIGN_IN_LINKING` are on in production web, so the "conflicting current text"
  above is wrong for Apple and for Settings sign-in methods. Privacy, Terms and the user
  guide still name Google sign-in only. The Trust page was not checked for sign-in text.
  Logged here; not edited in the development track.
- **Related:** L-024 and L-025.
- **Status:** logged.

## P-052: Email sign-in details: the sign-in email, a bot check and a short-lived cookie

- **Change:** implemented November 13, 2026 behind `CADENCE_SIGN_IN_EMAIL` (Ticket 332,
  D31.2), off in production. Cadence sends one email, "Sign in to Cadence", with a link
  and a 6-digit code (`supabase/templates/sign-in.html`). A new address creates an
  account. While a person waits for the code, an HTTP-only cookie holds the address and
  the return page for up to one hour. An email account has no password: Cadence drops
  any password sent to Supabase Auth. When the owner turns on Cloudflare Turnstile, the
  email forms load Cloudflare's bot check, which reads browser signals and the IP address
  (Cloudflare's documents; not rechecked).
- **Live, November 13, 2026, 21:35Z.** Turnstile is on for every email request. The
  sign-in email comes from `Cadence <login@cadence-me.com>` through Sequenzy, with
  Reply-To `Cadence <login@cadence-me.com>` (an address with no mailbox: Sequenzy requires
  a Reply-To, so replies reach no one), Sequenzy's open-tracking pixel (open tracking is
  on for the company; click tracking is off, so links go direct) and the free plan's
  "Sent with Sequenzy" footer. Reminder email shares these settings. Record:
  `docs/qa/2026-11-13-ticket-332-hosted-auth-changes.md`, "Applied, go-live".
- **Affected:** Ticket 332. Files: `supabase/templates/sign-in.html`,
  `app/(auth)/login/email/EmailSignInSteps.tsx`, `app/(auth)/login/TurnstileField.tsx`,
  `lib/auth/email-sign-in.ts`.
- **Surfaces:** Privacy (providers table, cookies, what an email sign-in collects), the
  user guide's sign-in section, Trust if it lists providers.
- **Conflicting current text:** Privacy names Supabase and Google for sign-in and lists
  no bot-check provider and no sign-in cookie other than the session.
- **Update needed:** name Cloudflare Turnstile as a provider (now on); say that
  sign-in emails come from Sequenzy for Cadence and that Sequenzy records whether they
  are opened; say that replies to sign-in and reminder email are not read; describe the
  one-hour sign-in cookie; state that email accounts have no password. The sign-in email's own text is in-app
  voice and changes with the template.
- **Related:** P-051.
- **Status:** logged.

## P-053: Apple sign-in details: Apple's token kept for revocation, relay addresses

- **Change:** implemented November 13, 2026 behind `CADENCE_SIGN_IN_APPLE` (Ticket 333,
  D31.2), off in production. Continue with Apple signs in through Apple and Supabase.
  Apple may share the person's name (first sign-in only) and an email address, which can
  be a Hide My Email relay address; Cadence shows that address in Settings and sends
  reminders and sign-in email to it. Cadence keeps Apple's refresh token, encrypted on the
  server, only to revoke Cadence's access at Apple when the account is deleted. It stores
  no raw Apple account ID (a one-way digest only). A relay address that differs from the
  person's Google address creates a separate account.
- **Affected:** Ticket 333. Files: `app/(auth)/login/SignInMethods.tsx`,
  `app/auth/callback/route.ts`, `lib/services/apple-sign-in.service.ts`,
  `lib/services/account.service.ts`.
- **Surfaces:** Privacy (providers table: Apple; what an Apple sign-in collects; the kept
  token and why; deletion revokes Cadence at Apple), the user guide's sign-in and account
  deletion sections, Trust if it lists providers.
- **Conflicting current text:** Privacy names Supabase and Google for sign-in, lists no
  Apple data and says nothing about revoking a sign-in provider on deletion.
- **Update needed:** name Apple as a sign-in provider; list name, email or relay address
  and the encrypted refresh token; say deletion revokes Cadence's Apple access; tell
  people who use Hide My Email that a relay address is a separate account until they add
  Apple to their existing account (Ticket 334).
- **Related:** P-051, P-052, L-024, L-025.

## P-054: Sign-in methods in Settings, address change and the one-account rule

- **Change:** implemented November 13, 2026 behind `CADENCE_SIGN_IN_LINKING` (Ticket 334,
  D31.3), off in production. Settings lists an account's sign-in methods and lets the
  person add Google or Apple, change the email address, and remove Google or Apple while
  another way in remains. Changing the address sends confirmation links to the new and
  the current address; after confirmation, sign-in codes and email reminders go to the
  new address. Cadence refuses an account or address that already signs in to another
  Cadence account and never merges accounts. An account with no address or an Apple
  relay address types `DELETE` to delete the account. Login says that another way can
  start a second account. Changing sign-in methods asks for a sign-in within the last 15
  minutes. An address that already has an account gets the same answer as a usable one.
  Removing Apple asks Apple to revoke Cadence's Sign in with Apple authorization and
  deletes the token Cadence kept for it (P-053); adding Apple from Settings keeps one.
- **Affected:** Ticket 334. Files: `components/settings/SignInMethodsPanel.tsx`,
  `lib/auth/account-sign-in-methods.ts`, `app/(auth)/login/page.tsx`.
- **Surfaces:** user guide (privacy and account: a sign-in methods section; deletion
  confirmation text), Privacy (linked sign-in identities are kept with the account and
  removed on deletion; the address change), in-app copy as written.
- **Conflicting current text:** the user guide's "Complete or clear the deletion gates"
  says the confirmation is the account email or `DELETE`, without the relay case; no
  guide section describes sign-in methods.
- **Update needed:** describe adding, changing and removing methods, the confirmation
  links, that reminders follow the address, and the relay `DELETE` case.
- **Related:** P-051, P-052.
- **Status:** logged.

## P-055: Email sign-in sends the person's IP address to Supabase and Cloudflare from Cadence's server

- **Change:** implemented November 13, 2026 (Ticket 338); live in production since November 14, 2026, 01:44Z
  (`docs/qa/2026-11-13-ticket-338-email-rate-limit.md`, section G). When a person asks for a
  sign-in email or enters a code, Cadence's server sends that person's IP address to
  Supabase Auth (header `Sb-Forwarded-For`) so Supabase's abuse limits count per person,
  and to Cloudflare Turnstile's server check. Before, Supabase saw only Cadence's server
  address for these steps and Cloudflare saw the address only from the browser widget.
- **Affected:** Ticket 338. Files: `lib/auth/auth-forwarding.ts`,
  `lib/auth/email-sign-in-server.ts`.
- **Surfaces:** Privacy (what Supabase and Cloudflare receive during sign-in), Trust if it
  lists what each provider receives.
- **Conflicting current text:** none known; Privacy does not yet name Turnstile (P-052).
- **Update needed:** say that Supabase and Cloudflare receive the IP address during email
  sign-in, to limit abuse.
- **Related:** P-052.
- **Status:** logged.

## P-056: Session refresh sends the person's IP address to Supabase from Cadence's server

- **Change:** implemented November 13, 2026 (Ticket 339); live in production since November 14,
  2026, 01:44Z (`docs/qa/2026-11-13-ticket-338-email-rate-limit.md`, section G). When Cadence's server renews
  a signed-in person's web session, it sends that person's IP address to Supabase Auth
  (header `Sb-Forwarded-For`) so Supabase's abuse limits count per person. Before, Supabase
  saw only Cadence's server address for this step on the web.
- **Affected:** Ticket 339. Files: `lib/supabase/proxy.ts`, `lib/auth/auth-forwarding.ts`.
- **Surfaces:** Privacy (what Supabase receives while a person is signed in), Trust if it
  lists what each provider receives.
- **Conflicting current text:** none known.
- **Update needed:** with P-055, say that Supabase receives the IP address during sign-in
  and session renewal, to limit abuse.
- **Related:** P-055.
- **Status:** logged.

## P-057: Google and Apple sign-in send the person's IP address to Supabase from Cadence's server

- **Change:** implemented November 14, 2026 (Ticket 340); live in production since November 14,
  2026, 01:44Z (`docs/qa/2026-11-13-ticket-338-email-rate-limit.md`, section G). When a person returns from
  Google or Apple (or from adding a sign-in method), Cadence's server sends that person's
  IP address to Supabase Auth (header `Sb-Forwarded-For`) with the sign-in code, so
  Supabase's abuse limits count per person. Session renewals outside the page proxy (API
  routes, Settings sign-in methods, Calendar returns) send it too, as P-056 describes for
  the proxy. Before, Supabase saw only Cadence's server address for these steps.
- **Affected:** Ticket 340. Files: `lib/supabase/server.ts`, `lib/auth/auth-forwarding.ts`.
- **Surfaces:** Privacy (what Supabase receives during sign-in), Trust if it lists what
  each provider receives.
- **Conflicting current text:** none known.
- **Update needed:** with P-055 and P-056, say that Supabase receives the IP address during
  every sign-in and session renewal, to limit abuse.
- **Related:** P-055, P-056.
- **Status:** logged.

## P-058: Replies to Cadence email now reach a Microsoft 365 shared mailbox

- **Change:** implemented November 14, 2026 (owner-approved mailbox setup;
  `docs/OPERATIONS.md`, "Cadence mailbox (Microsoft 365)"). `hello@`, `login@` and
  `support@cadence-me.com` now receive mail in a shared mailbox in Identity Scaffolding's
  Microsoft 365 tenant. Replies to sign-in and reminder email used to bounce.
- **Affected:** DNS and tenant configuration only; no code.
- **Surfaces:** Privacy (Processors row "Microsoft 365" and the "Support messages"
  retention row), marketing and the user guide if they ever name a Cadence contact
  address.
- **Conflicting current text:** `components/settings/LegalContent.tsx` says support
  messages are kept 12 months after resolution and that "Microsoft 365 mailbox retention
  is configured for this period". No retention policy is configured on the new shared
  mailbox. The public contact address is still `privacy@identityscaffolding.com`.
- **Update needed:** either apply a 12-month retention policy to the Cadence mailbox (an
  owner decision; it is a tenant change) or say which mailbox the retention claim covers.
  Decide whether public text should name `support@cadence-me.com`.
- **Related:** none.
- **Status:** logged.

## P-059: The advisor may use model providers other than OpenAI

- **Change:** decided November 16, 2026 (`docs/DECISIONS.md`, D32; advisor plan Phase 1B).
  The Daily Brief, the coach and Chat call models through Vercel AI Gateway with the AI
  SDK. The model for each agent is chosen by cost and quality evaluation, so the provider
  can be OpenAI, Anthropic or another provider the Gateway offers, and can change when a
  later evaluation picks another model. Today's brief calls OpenAI directly until Phase 1B
  ships.
- **Affected:** advisor plan Phases 1B, 3, 4 and 5. Files when implemented: the model
  gateway module that replaces `lib/services/daily-brief-openai.ts`.
- **Surfaces:** Privacy ("Optional Daily Brief", the processors and subprocessors rows that
  name OpenAI, the link to OpenAI's API data controls), Trust if it names the model
  provider, in-app copy (`components/briefing/DailyBriefSettingsPanel.tsx`, "to OpenAI"),
  marketing FAQ (`apps/marketing/src/data/faq.ts`: `use-external-ai` and
  `new-connector-model-choice` both name OpenAI), user guide.
- **Conflicting current text:** "When enabled, Daily Brief separately sends selected
  tracking information to OpenAI" (FAQ `use-external-ai`); "Cadence sends today's Behavior
  schedule and completion history ... to OpenAI" (Privacy, "Optional Daily Brief"; Daily
  Brief settings panel); "Cadence requests store:false from OpenAI" (Privacy).
- **Update needed:** name the Gateway and the providers it may route to, or describe the
  provider by role; say how a provider change is announced. Recheck each provider's
  retention terms (`docs/LEGAL.md`).
- **Related:** P-060, P-061.
- **Status:** logged.

## P-060: Advisor content is stored for 30 days, with no opt-in

- **Change:** decided November 16, 2026 (`docs/DECISIONS.md`, D32; advisor plan Phase 1A,
  "Agent run log"; settles Ticket 185). Cadence keeps metadata for every advisor run (agent,
  trigger, model, prompt version, tokens, cost, tool calls, outcome) long-term for
  analytics. It keeps run content (brief text, coach quips, chat turns and the inputs
  needed to replay a run) for 30 days, then a scheduled job deletes it. Calendar-derived
  text is not kept past its day. There is no opt-in for now. Stored runs within the window
  feed evaluations with personal text stripped.
- **Affected:** advisor plan Phase 1A (`agent_runs` and its content table), later phases
  that write to them.
- **Surfaces:** Privacy (Daily Brief section and the retention table row "Daily Brief"),
  Trust if it lists retention, in-app copy (Daily Brief settings), marketing FAQ
  (`new-connector-model-choice`).
- **Conflicting current text:** "Cadence retains no production prompt or briefing history"
  and "It does not save prompts or generated briefing text in its hosted database"
  (Privacy, "Optional Daily Brief"); retention row "No production prompt or briefing
  history in Cadence"; "Cadence keeps no production prompt or briefing history" (FAQ
  `new-connector-model-choice`).
- **Update needed:** state what is kept, for how long, why (showing the brief again,
  analytics, evaluation), and that account deletion removes it. Decide later whether an
  opt-in or opt-out is offered; the owner chose none for now.
- **Related:** P-059, P-061.
- **Status:** logged.

## P-061: The advisor can change records when the person says yes

- **Change:** decided November 16, 2026 (`docs/DECISIONS.md`, D32; advisor plan Phases 2–5).
  The Daily Brief proposes moving an Unresolved Occurrence to another time today and
  applies the move when the person taps Yes or Accept all; "Already did it" marks it
  Completed. The person can move an Occurrence for today from its menu. A coach (the
  horse, called the "advisor" in the UI) shows short advice from reviewed research cards
  and can propose a base schedule change for the person to confirm. A Chat page lets the
  person talk to Cadence and run the same operations MCP clients can, small reversible
  writes at once with Undo, larger ones after a confirm. A move never changes the
  Behavior's schedule.
- **Affected:** advisor plan Phases 2–5; `PRODUCT.md` and `DESIGN.md` updated in Phase 1C.
- **Surfaces:** Privacy and Terms (what the briefing can do), in-app copy, marketing
  (`docs/NARRATIVE.md` claims, FAQ, about page), user guide, provider submissions and
  plugin listings that call the brief read-only.
- **Conflicting current text:** "Cadence can prepare a read-only briefing" and "The
  briefing cannot change tracking or Calendar records" (Privacy, "Optional Daily Brief";
  Daily Brief settings panel); the "In-app read-only Cadence Daily Brief" scope line and
  "Cadence itself runs no server-side AI agent" (`AGENTS.md`, until the advisor tickets
  are written).
- **Update needed:** describe the moves, the coach and Chat; say that nothing changes
  until the person says yes, that a move changes today only, and that Undo exists. Calendar
  records stay read-only.
- **Related:** P-059, P-060.
- **Status:** logged.

## P-062: Outside AI clients can move today's items (MCP contract 1.3.0)

- **Change:** implemented November 16, 2026 (advisor Phase 2A, second pull request).
  MCP contract 1.3.0 adds `move_occurrence_for_day` and `revert_occurrence_move`. A
  client with `cadence.occurrences.write` can move one of today's Unresolved
  Occurrences to another time today and undo the latest move. Every Occurrence in MCP
  output now carries `effective_start_at` and a `move` object. Reminders follow a moved
  time. The Behavior's schedule and `scheduled_for` never change. Cadence's own agents
  use a separate `cadence.occurrences.move` scope that is not on the consent screen.
- **Affected:** `packages/core/src/integration/operations.ts`, `docs/MCP_CONTRACT.md`,
  `apps/marketing/src/data/developer-reference.json` (regenerated), BehaviorLog export
  (`raw/cadence/occurrence_moves.jsonl`, `docs/EXPORT_FORMATS.md`).
- **Surfaces:** in-app copy (the consent screen's scope summary), provider submissions
  and directory listings that list Cadence's tools, marketing developer pages, user guide
  pages about connecting an AI app.
- **Conflicting current text:** the consent summary for `cadence.occurrences.write`
  ("Mark Occurrences Completed, Not Completed, or Unresolved, and edit Occurrence notes
  and day notes.") does not mention moves; directory listings and reviewer text that
  count or list tools stop at 18 tools.
- **Update needed:** add "move today's items to another time today, and undo a move" to
  the scope summary and listings; say the planned schedule never changes.
- **Related:** P-061.
- **Status:** logged.

## P-063: People can move today's items themselves on the web Timeline

- **Change:** implemented November 16, 2026 (advisor Phase 2C). An expanded Timeline row
  of today's Unresolved, set-time item offers **Move for today**: free times first, then
  **Other time**. The move happens at once. The row reads "Moved from 9:00 AM · Undo",
  and a note at the bottom of the screen confirms it with Undo and optional
  one-tap reasons (Running late, Conflict, Low energy, Other). The first move ever adds "This changes today only. Your
  schedule stays." A schedule edit that makes a moved time overlap another item asks
  "Keep it there? Yes · No · Other time". The Mac shows moves but cannot make them yet.
- **Affected:** `components/timeline/OccurrenceMoveMenu.tsx`,
  `components/timeline/OccurrenceMoves.tsx`, `components/timeline/MoveConflictNotices.tsx`,
  `docs/user-guide/timeline.md` ("Move an item for today", added in the same change).
- **Surfaces:** user guide (updated), in-app copy (new). No marketing or store text
  found that says Timeline items cannot be moved.
- **Conflicting current text:** none found.
- **Update needed:** when Mac moves ship, say so in the user guide's Mac notes.
- **Related:** P-061, P-062.
- **Status:** logged.

## P-064: The advisor computes coach signals from records overnight

- **Change:** implemented November 18, 2026 (advisor plan Phase 3, workstream 3D). Once a
  day, in the early morning, Cadence computes coach signals for accounts active in the
  last seven days: a Behavior's completion rate dropped, the same Behavior was moved the
  same way on several days, decisions are usually recorded on a later day, a new Behavior
  passed its first two weeks, and how the person answered the brief's move lines. No model
  sees the records for this; the signals are counts with no titles or notes, kept 180 days,
  and not shown yet. Phase 4 uses them to choose the advisor's quips.
- **Affected:** `cadence_advisor_private.coach_signals`, `/api/advisor/coach/signals/process`.
- **Surfaces:** Privacy (Daily Brief / advisor section and the retention table), Trust if it
  lists background processing.
- **Conflicting current text:** Privacy ("Optional Daily Brief", `components/settings/LegalContent.tsx`)
  describes advisor processing only as the opt-in Daily Brief, prepared "when you first open
  Timeline each day". Coach signals run for every account active in the last seven days,
  whether or not Daily Brief is on, and nothing describes this background count or a
  retention row for it. No data leaves Cadence for it.
- **Update needed:** say that the advisor computes pattern counts from the person's own
  records overnight, with no model call, keeps them 180 days, and that account deletion
  removes them. Ship with Phase 4's quips, when the signals start to affect what people see.
- **Related:** P-060, P-061.
- **Status:** logged.

## P-065: The Daily Brief is saved for the day, can be refreshed, and sends less to the model

- **Change:** implemented November 18, 2026 (advisor Phase 3, 3A2). Cadence saves the shown
  Daily Brief on its servers for the rest of that local day so it reopens on any device with
  no new model call, then clears the text when the day ends (the run log keeps its usual 30
  days). A person can refresh the brief up to two times a day while the month's budget still
  covers the remaining morning briefs. The hosted brief now sends the model only today's
  items (title, time, open or done), the proposed moves, and busy calendar times. Calendar
  event titles are never sent: the model writes a placeholder and Cadence fills in the event's
  name after the reply comes back. It no longer sends 90 days of completion history or analysis findings. The
  "Suggestions never change the record" rule and the "Suggestions only. No changes were
  applied." line are gone, because a Yes now applies a move (P-061).
- **Affected:** `lib/services/daily-brief.service.ts`, `lib/services/brief-opening.ts`,
  `supabase/migrations/20261118130000_daily_brief_saved_days.sql`,
  `packages/core/src/data/briefing-references.json`.
- **Surfaces:** Privacy ("Optional Daily Brief": what is sent to OpenAI, that the brief is
  stored for the day, "read-only"), in-app copy (Daily Brief settings panel description,
  `SettingsRegroupBench`, the bubble's loading line "Preparing today's read-only briefing…"),
  FAQ and user guide pages about the Daily Brief.
- **Conflicting current text:** "Cadence sends today's Behavior schedule and completion
  history, including findings calculated from it, to OpenAI. The briefing cannot change
  tracking or Calendar records." (`components/settings/LegalContent.tsx`, Privacy);
  "Daily Brief is an optional, read-only feature" (Terms); "Cadence can prepare one
  read-only briefing when you first open Timeline each day." (settings panel).
- **Update needed:** say the brief is stored until the day ends, can be refreshed twice a
  day, sends today's items and busy times (not history), and changes an item's time only
  when the person says yes.
- **Related:** P-061, P-063.
- **Status:** logged.

## P-066: The Daily Brief keeps calendar titles and answers for the day

- **Change:** implemented November 18, 2026 (advisor Phase 3A1). When the Daily Brief
  proposes a move because of a calendar event, the line's reason may name that event
  ("It overlaps Team sync"). Cadence stores that title with the brief line until the
  day ends, then replaces it with "It overlapped a calendar event." Calendar events
  still come from the device on each request; the server keeps no calendar copy. Each
  answer (Yes, No, Other time, Already did it, Undo, Accept all) is recorded with the
  line so the brief, the advisor and evaluation can see what the person chose. Travel
  times reach the brief as a signed copy from the device's last travel check, used for
  that one request and not stored.
- **Affected:** `lib/services/brief-moves.service.ts`,
  `supabase/migrations/20261118120000_brief_move_answers.sql`.
- **Surfaces:** Privacy (what Daily Brief stores, and for how long), Trust, Settings'
  Daily Brief disclosure ("states that the model cannot change Cadence or Calendar
  records").
- **Conflicting current text:** the Settings disclosure line above, and any Privacy text
  that says calendar content is never stored on the server.
- **Update needed:** say calendar titles named in a brief line are kept until the end
  of that day; say answers are kept as advisor content (P-060 retention).
- **Related:** P-060, P-061, P-065 (3A2: the saved brief).
- **Status:** logged.

## P-067: The advisor estimates how long an item takes

- **Change:** implemented November 18, 2026 (advisor Phase 3A1). To find a free slot,
  every item needs a length. Cadence uses the Behavior's own duration, then the
  person's logged average. Only when neither exists does the model estimate a length
  from the Behavior's title and description. Cadence stores the estimate on the
  Behavior, and the brief shows it as an estimate. When the person corrects it, the
  correction becomes the Behavior's default length.
- **Affected:** `lib/services/brief-moves.service.ts` (`ensureBehaviorEstimates`,
  `setBriefMoveLength`), `app/api/advisor/brief/length/route.ts`.
- **Surfaces:** Privacy (Behavior titles and descriptions go to the model for this),
  in-app copy, user guide.
- **Conflicting current text:** none found.
- **Update needed:** mention estimated lengths in the user guide's Daily Brief page.
- **Related:** P-061, P-066.
- **Status:** logged.

## P-068: "Don't suggest moving this" per Behavior

- **Change:** implemented November 18, 2026 (advisor Phase 3A1). A Behavior can be set
  so the Daily Brief never proposes moving it. Once the person has said No or Undo to
  moves of the same Behavior on four different days, its brief line also offers
  "Don't suggest moving this". The person can turn suggestions back on.
- **Affected:** `app/api/advisor/brief/move-preference/route.ts`,
  `lib/services/brief-moves.service.ts`.
- **Surfaces:** in-app copy (Behavior settings, brief line), user guide.
- **Conflicting current text:** none found.
- **Update needed:** describe the setting where the user guide explains Daily Brief
  moves.
- **Related:** P-061.

## P-069: The Daily Brief shows move lines people can answer (web)

- **Change:** implemented November 18, 2026 (advisor Phase 3B). Inside the Daily Brief
  bubble, each proposed move is a line of text with **Yes · No · Other time**, plus
  **Already did it** on late items, **Accept all** and **Undo all**, "30 min is a guess ·
  set length" and **Don't suggest moving this**. Yes moves the item for
  today and opens the bottom move note with Undo. The brief no longer expires after five
  minutes and is no longer withdrawn when the Timeline changes; **Close** leaves a
  **Today's brief** link, and **Refresh** replaces the brief. The bubble no longer says
  "read-only". Each time the brief opens, its lines are re-checked against the current
  Timeline; a line whose time was taken arrives re-planned with the cause in its reason,
  and a refused answer names what is in the slot now (Emi, November 19). Each line is one
  sentence, "Walk 9:00 AM → 11:30 AM: <reason>", and keeps its reason after an answer. After
  No or Undo the line leaves the brief, unless it offers the lasting opt-out; then the
  suggestion stays as written with the outcome "Staying at 8:00 AM." in italics. Every
  outcome ("Moved to 11:30 AM for today. Undo", "Marked Completed.") uses that italic style.
  "travel not checked" is no longer shown, a refusal is one red sentence ("Not changed. 5:30 PM is taken now: …") with no icon, and answers no
  longer add a first-use explainer that repeats the line (Emi, November 19). The P-068
  link now reads "Stop suggesting moves for [item]" (for example "Stop suggesting moves for
  Vitamins") so it names the item and reads as lasting (Emi, November 19). A re-planned
  line that avoids another line's time says "5:30 PM is suggested for Piano, so 6:00 PM
  instead.", and a line refused because the same Accept all just moved another item there
  says "5:30 PM is taken: Accept all just moved Piano there." instead of blaming the person
  (Mac live check, November 19).
- **Affected:** `components/briefing/BriefMoveLines.tsx`, `DailyBriefBubble.tsx`,
  `DailyBriefLauncher.tsx`; `docs/user-guide/timeline.md` ("Daily Brief" and "Answer a
  suggested move", updated in the same change).
- **Surfaces:** user guide (updated), in-app copy (new). Privacy, Terms, marketing and
  listings still call the brief read-only: covered by P-061.
- **Conflicting current text:** "Cadence stores no briefing history" (user guide, until
  advisor Phase 3A2 saves the shown brief) remains; P-061 owns it. The Daily Brief settings
  panel no longer says "read-only".
- **Update needed:** none beyond P-061.
- **Related:** P-061, P-063.
- **Status:** logged.

## P-070: One AI features question replaces the Daily Brief opt-in

- **Change:** advisor Phase 4, workstream 4F (Emi, November 19, D2). On first open of
  Timeline every account answers one question, "AI features": Daily Brief, Advisor tips,
  Chat, and what they use (Behaviors and history, Notes, Reminder history, Connected
  calendars and Hevy), all on, each with "If you turn it off: …". **Continue** turns
  everything on; **Keep AI features off** turns every feature off. Settings > Daily Brief
  becomes Settings > AI features, with a switch per feature and source choices shared by
  all three. The Daily Brief panel's old disclosure ("The briefing cannot change tracking
  or Calendar records", "Connected sources, reminder history and Notes are optional") and
  the per-source "Event titles … are not sent" lines are replaced: Chat reads event
  titles (D4).
- **Affected:** `components/onboarding/AiFeaturesApproval.tsx`,
  `components/briefing/DailyBriefSettingsPanel.tsx`, `lib/ui/ai-features-copy.ts`.
- **Surfaces:** in-app copy (new). User guide `docs/user-guide/timeline.md#daily-brief`,
  Privacy, Terms and marketing still describe an opt-in Daily Brief that sends no event
  titles.
- **Update needed:** user guide and public pages, at beta launch.

## P-071: Overnight coach signals widen, and the advisor writes daily tips

- **Change:** implemented November 19, 2026 (advisor plan Phase 4, workstream 4B). The
  overnight coach signals (P-064) widen from five patterns to twenty-one, still counts only,
  no model call, no titles or notes: weekly numbers, weekday gap, time-of-day gap, set time
  or range, steady item, never done, dip and recovery, day shape, unmarked items, marking
  time, done together, crowded hour, setup gaps, reminder response, time spent against the
  set length, and moved against unmoved items. They now also read sent reminders and timed
  sessions. Each morning the advisor turns up to three of them into short tips. A tip pairs
  one counted fact with one action from a reviewed research card. The model sees the counts,
  the Behavior titles the tips name, and, only when the person's AI choices allow notes, up
  to seven recent day notes. A new account's first tips are filled from the cards' own
  wording with no model call. Tips are stored with the card and the facts they state, and
  kept until the person deletes their data. "Don't suggest this again" turns a card off for
  that account.
- **Affected:** `packages/core/src/resolvers/coach-signals-v2.resolver.ts`,
  `lib/services/advisor-tips-*.ts`, `app/api/advisor/tips/*`,
  `supabase/migrations/20261119221000_advisor_tips.sql`.
- **Surfaces:** none in-app until workstream 4E shows tips. Privacy and Terms describe
  five overnight patterns and no tips (P-064, P-065).
- **Update needed:** when P-064 is written up, list the pattern families in general terms
  and describe tips (what reaches the model, how long tips are kept).
- **Related:** P-064, P-065.

## P-072: Outside AI clients see why an item was not done (MCP contract 1.5.0)

- **Change:** implemented November 19, 2026 (advisor Phase 4G). MCP contract 1.5.0 adds
  `not_done_reason` to each `status_history` entry of `get_occurrence`. `effective_at`
  can now be earlier than `recorded_at` on a Completed mark when the person said when
  they did it. Additive only; no tool or field was renamed or removed.
- **Affected:** `packages/core/src/integration/domain.ts`, `docs/MCP_CONTRACT.md`,
  `apps/marketing/src/data/developer-reference.json` (regenerated), `docs/EXPORT_FORMATS.md`.
- **Surfaces:** marketing developer pages (regenerated in the same change).
- **Conflicting current text:** none found.
- **Update needed:** none.
- **Status:** logged.

## P-073: End date must come after today

- **Change:** implemented November 20, 2026. Creating a Behavior, or changing an active
  Behavior's End date, now refuses a date of today or earlier with "Choose a date after today.
  The Behavior’s last day is the day before its end date." The End date stays the first day the
  Behavior no longer runs (`docs/RECURRENCE_RULES.md`, "Behavior end date"). Before, such a
  Behavior was archived at once and never ran (Mac 0.1.12 release check, November 19).
- **Affected:** `packages/core/src/services/behavior-values.ts`, `behavior.service.ts`; web and
  Mac Behavior forms and MCP Behavior writes (`invalid_input` with the same field message).
- **Surfaces:** in-app copy (new error message); user guide (one sentence added in
  `docs/user-guide/behaviors-and-review.md`, "Default duration and end date").
- **Conflicting current text:** none found.
- **Update needed:** none.
- **Status:** logged.

## P-074: An end or pause start must be later than now

- **Change:** implemented November 20, 2026 (Ended and Paused, server and core). Setting an
  end, or a pause start, that is already in the past is refused with "Pick a time later than
  now. To stop it right away, use End now." (`RUN_STOP_IN_PAST_MESSAGE`). It replaces P-073's
  "Choose a date after today. The Behavior’s last day is the day before its end date.",
  because the field is now the last day it runs ("Ends after"), and today is allowed when the
  end time is later.
- **Affected:** `packages/core/src/services/behavior-values.ts`; web and Mac Behavior forms;
  MCP `create_behavior`, `update_behavior` and `pause_behavior` (`invalid_input`).
- **Surfaces:** in-app copy (changed error message), MCP error text.
- **Conflicting current text:** none after this change.
- **Update needed:** none.
- **Related:** P-073 (superseded), P-076.
- **Status:** logged.

## P-075: Pause back-on day rule

- **Change:** implemented November 20, 2026. A pause whose back-on day is not after the first
  paused day, or not after today, is refused with "Pick a back-on day after the first paused
  day and after today." (`PAUSE_BACK_ON_MESSAGE`).
- **Affected:** `packages/core/src/services/behavior-values.ts`; MCP `pause_behavior`; the web
  Pause control (`components/behaviors/BehaviorRunControls.tsx`, P-077) and the Mac, which
  reuses it.
- **Surfaces:** in-app copy (new), MCP error text (new).
- **Conflicting current text:** none.
- **Update needed:** none.
- **Status:** logged.

## P-076: Behaviors no longer archive by themselves

- **Change:** implemented November 20, 2026. The End date field becomes "Ends after", the last
  day a Behavior runs. When the end passes, the Behavior stays active and moves to Not running;
  nothing is archived. Removed: the Timeline notice "“…” was automatically archived for its …
  end date. History is preserved." with its "Review archived behaviors" link (web and Mac), and
  the form help "Optional. Archives at the start of this date in the Behavior’s timezone.
  Cadence shows an in-app notification." New form help: "Optional. The last day it runs. After
  it, the behavior moves to Not running. Nothing is archived." Existing end dates moved to the
  day before, so every Behavior keeps the same last day.
- **Affected:** `components/behaviors/BehaviorForm.tsx`, `components/timeline/Timeline.tsx`,
  `apps/desktop/src/screens/timeline-screen.tsx`, `components/behaviors/BehaviorList.tsx`; MCP
  1.4.0 (`end_on`, `end_time`, `pause`, `run_state`; `end_date` kept as a deprecated alias;
  new `end_behavior`, `pause_behavior`, `resume_behavior`).
- **Surfaces:** in-app copy (changed), user guide (`docs/user-guide/behaviors-and-review.md`,
  "Default duration and end date", updated in this change), MCP developer reference
  (regenerated).
- **Conflicting current text:** none found after this change.
- **Update needed:** the web and Mac workstreams add the Not running list, End now, Pause and
  Resume controls, and their Timeline notices; log their copy then.
- **Related:** P-073, P-074.
- **Status:** logged.

## P-077: Ended and Paused on the web

- **Change:** implemented November 20, 2026 (Ended and Paused, web workstream). New in-app
  copy:
  - Behaviors list: group heading "Not running (n)"; row lines "Ended Nov 30" (with a time,
    "Ended Nov 30, 2:00 PM") and "Paused, back Dec 8"; grey notes on running rows "Ends after
    Dec 31" and "Paused from Dec 20, back Jan 3"; the "When it runs" heading; actions "End now",
    "Pause", "Cancel pause", "Start again", "Resume now", "Archive", "Save pause", "Cancel";
    count line "… n of n not running;".
  - Pause picker: "Paused from today. Pick the day it comes back." and "Paused from today, back
    Dec 8 (18 days off)."; "This replaces the pause already set."
  - Form: "end of day · Set a time", "at", "End of day instead", and the note "Paused from Dec
    20, back Jan 3.".
  - Outcome lines (italic) after a run action: "Run ended. Start again brings it back.", "Run is
    running again.", "Run is paused, back Dec 8.", "Run pauses from Dec 20, back Jan 3.", "Run
    has no pause and runs as scheduled."
  - Timeline notices (plan answer 5A): "Run ended. Start again", "Guitar practice is paused,
    back Dec 8. Resume now", "Stretch is back today.", each with "Close".
- **Affected:** `components/behaviors/BehaviorList.tsx`, `BehaviorRunControls.tsx`,
  `PauseRangePicker.tsx`, `BehaviorForm.tsx`, `components/timeline/BehaviorRunNotices.tsx`,
  `lib/ui/behavior-run.ts`, `lib/services/behavior.service.ts` (`behaviorRunOutcomeMessage`).
  The Mac renders the same shared components when its workstream wires its local actions.
- **Surfaces:** in-app copy (new), user guide (`docs/user-guide/behaviors-and-review.md`,
  "End, pause, or start a Behavior again").
- **Conflicting current text:** none.
- **Update needed:** none. The trial warnings (plan R3) come with the AI helpers workstream.
- **Related:** P-074, P-075, P-076.
- **Status:** logged.

## P-078: Behaviors of Opportunity

- **Change:** logged November 21, 2026 (Behaviors of Opportunity, Wave 2A). A Behavior can be
  marked available as an opportunity, with or without a fixed schedule, and added to today
  from the Timeline's Opportunity Basket, logged with Done now, or removed again while
  Unresolved and clean. Overall adherence stays scheduled-only; opportunity completions show
  separately and an unscheduled Behavior shows "Done N times". New in-app copy, all in the
  notices library (`packages/core/src/notices/catalog/opportunity.json`, `docs/NOTICES.md`):
  - Outcomes: "{title} added to today: {time}.", "{title} marked Completed at {time}.",
    "{title} removed. It stays in your opportunities."
  - Row and form notes: "Added", "Added from Daily Brief", "Added in Chat", "Added by a
    connected app"; "No fixed schedule. Add it to today when there is a chance."
  - Refusals ("Not added" / "Not removed"): "{title} is no longer available as an
    opportunity.", "{title} is not running at that time.", "Opportunities can be added to today
    only.", "Choose a time, or a range that ends at a different time.", "{title} is already
    marked, so it stays.", "{title} has a Note, tracked time, an earlier mark or a connected
    activity, so it stays.", "This item is no longer on today's Timeline.", and "Cadence could
    not change today's items. Try again."
  - Labels still to come with the UI (Tasks 4 and 5): "Available as an opportunity", the
    basket trigger, "Done now", "Remove".
- **Affected:** `lib/services/opportunity.service.ts`, `app/(app)/timeline/opportunity-actions.ts`,
  `lib/services/behavior-form.ts`, `components/behaviors/BehaviorForm.tsx` and
  `components/timeline/Timeline.tsx` (Tasks 4 and 5); interactions `INT-BEHAVIOR-037`,
  `INT-BEHAVIOR-038`, `INT-TIMELINE-021` to `INT-TIMELINE-024`. MCP 1.6.0, Chat and Daily Brief
  opportunity lines (later tasks) add their own wording to this entry. The Mac renders the same
  shared components when its workstream lands.
- **Surfaces:** in-app copy (new); user guide (`docs/user-guide/behaviors-and-review.md`, "Build
  schedules and times", and `docs/user-guide/timeline.md`, "Record an Occurrence status" and
  "Review Needs decision", need a short section on opportunities, the basket, Done now and
  Remove; the interactions point at those sections until then); marketing FAQ and feature copy
  may describe it once it ships (`docs/NARRATIVE.md` claims first); developer docs for MCP 1.6.0.
- **Conflicting current text:** `docs/user-guide/behaviors-and-review.md`, "Build schedules and
  times", says "at least one of each is required" for schedules and times; that stays true only
  for Behaviors that are not opportunities.
- **Update needed:** user guide sections above; marketing claims only after a `docs/NARRATIVE.md`
  Claims row.
- **Related:** P-077.
- **Status:** logged.

## P-079: Outside AI clients and Cadence chat add opportunities (MCP contract 1.6.0)

- **Change:** implemented November 21, 2026 (Behaviors of Opportunity, Task 6). MCP contract
  1.6.0 shows `is_opportunity` on Behaviors, `origin` and `added_by` on Occurrences and
  `opportunity_completed_count` in the adherence summary, and adds two tools under
  `cadence.occurrences.write`: `add_opportunity_occurrence` (add to today at a time, in a range,
  or done now) and `remove_opportunity_occurrence` (take a clean added item back off).
  `create_behavior` and `update_behavior` accept `is_opportunity` and empty schedules for it.
  Cadence chat (prompt `chat-1.5`) suggests and adds opportunities, refuses a taken time with
  other free times, and offers a new starter question: "Is there room today for {behavior}?" /
  "When could I fit {behavior} in today?". New notices: "{title} is on its schedule. Only an
  added item can be removed." and "{title} changed since it was read. Look at it again before
  removing it." Chat outcome lines: "Added {title} to today at 3 pm.", "Marked {title} done at
  3 pm.", "Took {title} off today."
- **Affected:** `packages/core/src/integration/`, `lib/services/opportunity-integration.service.ts`,
  `lib/services/chat/`, `packages/core/src/data/chat-starters.json`; `docs/MCP_CONTRACT.md` and
  `apps/marketing/src/data/developer-reference.json` (generated).
- **Surfaces:** developer docs (generated tool pages are current; the developer overview and
  the plugin listings name the tool count and what writes exist); Claude and ChatGPT plugin
  submissions (the write list grows, and one new tool is destructive); Privacy and Trust,
  where they list what connected apps can change.
- **Conflicting current text:** any developer or listing copy that says connected apps cannot
  add items to a day, or lists the writes without these two.
- **Update needed:** plugin listing and submission copy before the next submission; developer
  overview tool count.
- **Related:** P-078, P-072.
- **Status:** logged.

## P-080: The Daily Brief offers to add opportunities to today

- **Change:** implemented November 21, 2026 (Behaviors of Opportunity, Task 7). On the web, the
  Daily Brief can offer up to two "Add for today" lines for opportunity Behaviors when a real
  free window exists: "{title} 2:10 PM: 20 min free, last done 4 days ago." with Yes · No ·
  Other time, Undo after Yes, and "Don’t suggest adding this" after declines on 4 different
  days. Yes adds an Unresolved item marked "Added from Daily Brief"; the brief never marks it
  Completed. New notices: "Added for today at {time}.", "Not adding it today.", "Removed from
  today.", "The brief won’t suggest adding {title} again.", "Travel not checked.", "{time} is not
  free now.", "{time} has passed.", "{time} is too late for today.", "No other time fits today."
- **Affected:** `components/briefing/BriefOpportunityLines.tsx`,
  `lib/services/brief-opportunities.service.ts`, `packages/core/src/notices/catalog/opportunity.json`.
- **Surfaces:** the user guide's Daily Brief section; Privacy and Trust where they say what the
  Daily Brief can change (it now adds items to today, not only moves them); in-app Daily Brief
  disclosure.
- **Conflicting current text:** any copy that says the Daily Brief only moves today's items.
- **Update needed:** user guide Daily Brief section; Privacy/Trust Daily Brief write list.
- **Related:** P-078, P-079.

## P-081: Cadence may record how the advisor's avatar is used

- **Change:** planned, not built (Ticket 347, blocked on the owner's confirmation). Cadence
  would show different avatar animations to different accounts and record, per account and
  day: the surface, the animation variant, the avatar's state, and whether the panel was
  opened or a question answered afterwards. No tip text, Behavior names or positions. Rows
  kept 90 days. No third-party provider.
- **Affected:** `packages/core/src/advisor-avatar/catalog.json`,
  `docs/plans/2026-11-21-advisor-avatar.md`.
- **Surfaces:** Privacy (what Cadence records); Trust; the full JSON export if the owner
  includes these rows.
- **Conflicting current text:** any copy that says Cadence records no usage of its interface.
- **Update needed:** Privacy wording before the first experiment runs on real accounts.
- **Related:** P-070.
- **Status:** logged.

## P-082: Routines and sub-behaviors in the app

- **Change:** implemented November 21, 2026 (Ticket 349). New in-app copy:
  - Behaviors: "Part of", "Follow parent schedule", "Uses the schedule of {parent}.",
    "Add sub-behavior", "Sub-behaviors (n)", "Detach", "New sub-behavior", "Add an
    existing behavior", "Full routines x of y", "Order saved.", "{title} created with n
    sub-behaviors.", "{title} is now part of {parent}.", "{title} is now its own
    behavior.", "Check sub-behavior {n}: …".
  - Timeline: routine rows with progress "2/3", the Routines / All steps control and
    "Routine updated.".
  - Markdown export: "(routine, n sub-behaviors)" lines.
- **Affected:** `packages/core/src/notices/catalog/sub-behaviors.json`,
  `components/behaviors/SubBehaviorEditor.tsx`, `BehaviorForm.tsx`, `BehaviorList.tsx`,
  `components/timeline/ParentOccurrenceRow.tsx`, `SemanticZoomToggle.tsx`. The Mac shows
  the same shared components.
- **Surfaces:** in-app copy (new); user guide (`docs/user-guide/behaviors-and-review.md`,
  "Group Behaviors into a routine"; `docs/user-guide/timeline.md`, "Mark a routine or its
  steps" and "Zoom between routines and all steps").
- **Conflicting current text:** none.
- **Update needed:** the messaging pass (Ticket 246) reviews the user guide wording.
- **Status:** logged.

## P-083: Outside AI clients read and write routines (MCP contract 1.7.0)

- **Change:** implemented November 21, 2026 (Ticket 349). MCP contract 1.7.0 adds the
  Behavior hierarchy fields, `parent_groups` on `get_timeline`, hierarchy filters on
  `list_behaviors`, `sub_behaviors` on `create_behavior`, grouping on `update_behavior`
  and the tool `set_parent_occurrence_status`.
- **Affected:** the developer reference (regenerated), `docs/MCP_CONTRACT.md`, and the
  `routine-setup` and `daily-check-in` plugin skills (shared copy and both plugins).
- **Surfaces:** developer docs, Claude and ChatGPT plugin and directory listings
  (provider submissions).
- **Conflicting current text:** listing copy that lists the tools does not name
  `set_parent_occurrence_status` or routines.
- **Update needed:** before the next plugin or directory submission, update the listing
  tool list and descriptions.
- **Status:** logged.

## P-084: Hevy completion and disclosures on routines

- **Change:** implemented November 21, 2026 (Ticket 349). A Hevy source link on a routine
  marks each Unresolved step of the matched slot Completed (D28 rules per step).
- **Affected:** `components/behaviors/SourceLinkSettings.tsx` (unchanged text).
- **Surfaces:** in-app disclosure, user guide (`docs/user-guide/timeline.md`, connected
  sources), Privacy (connector completion section), marketing if it later names routines.
- **Conflicting current text:** the link disclosure says "A matching workout marks this
  Behavior Completed on the workout's day." On a routine it marks the steps, not the
  routine row.
- **Update needed:** the messaging track words the disclosure for routines. No public
  claim changes now.
- **Status:** logged.

## P-085: Recorded activity · Hevy section removed from Timeline header

- **Change:** implemented November 24, 2026 (`docs/DECISIONS.md`, 2026-11-24). Removed
  the dedicated `"Recorded activity · Hevy"` section (and `"No recorded workouts today."`
  empty state) from the Timeline day header. Hevy still runs in the background for
  connector completion (`occurrence_source_matches`), Daily Brief, Chat, and manual
  workout counting on occurrences.
- **Affected:** `components/timeline/DayProgressTimeline.tsx` (`RecordedActivityList`
  removed).
- **Surfaces:** user guide (`docs/user-guide/timeline.md`, Hevy section).
- **Conflicting current text:** `docs/user-guide/timeline.md` says: `4. On Timeline,
  today's workouts appear under **Recorded activity · Hevy** below the date, apart from
  Calendar markers.`
- **Update needed:** update the Hevy Timeline bullet in `docs/user-guide/timeline.md` to
  describe connector completion on linked Behaviors (and Settings for connection status)
  rather than a dedicated `"Recorded activity · Hevy"` header section.
- **Status:** logged.

## P-086: Advisor speech pill replaces AdvisorDayLine and "Advisor · 1 new"

- **Change:** implemented November 24, 2026 (`docs/DECISIONS.md`, 2026-11-24). Removed the
  inline line under today's date (`AdvisorDayLine`) and replaced `"Advisor · 1 new"` with a
  rounded speech pill beside (desktop/Mac, 72px horse) or below (phones, 60px horse) the
  advisor avatar on the top wave banner, scrolling naturally with the page. When nothing
  waits (or while the panel is open), the speech pill hides and the quiet `"Advisor"` label
  appears.
- **Affected:** `components/advisor/AdvisorParts.tsx`, `components/advisor/AdvisorTimelineFrame.tsx`,
  `components/timeline/DayProgressTimeline.tsx`.
- **Surfaces:** user guide (`docs/user-guide/timeline.md`, Advisor section).
- **Conflicting current text:** `docs/user-guide/timeline.md` says the advisor stays in view
  when you scroll, reads **Advisor · 1 new**, and shows one line under today's date for the
  brief, schedule questions, check-ins, and tips.
- **Update needed:** update the Advisor section in `docs/user-guide/timeline.md` to describe
  the speech pill on the banner, natural scrolling, and answering tips/check-ins in the
  Advisor panel.
- **Status:** logged.

## P-087: Persisted Hevy workout timing (`recorded_activities`) and daily background sync for unlinked accounts

- **Change:** decided November 24, 2026 (`docs/DECISIONS.md`, 2026-11-24; Tickets 352–353).
  Cadence now persists minimized Hevy workout timing (start/end, local date, duration, opaque
  activity/routine digests—never titles, exercises, sets, weights, or notes) in a hosted-only
  `recorded_activities` table for all connected Hevy accounts, even when no Behavior is linked
  for connector completion. Rows are kept until Hevy is disconnected or the Cadence account is
  deleted (hard-deleted on disconnect/delete). Connected unlinked Hevy accounts also run a
  lightweight daily background incremental sync (paused after 21 days of Cadence inactivity and
  re-armed on next open), plus on-demand incremental refreshes when stale (>15 minutes).
- **Affected:** Tickets 352–353. Files: `components/settings/LegalContent.tsx`,
  `components/settings/HevyPanel.tsx`, `docs/user-guide/privacy-and-account.md`,
  `apps/marketing/src/data/faq.ts`. Related legal entry: `L-023`.
- **Surfaces:** Privacy, Trust, in-app Hevy disclosure, user guide, marketing FAQ.
- **Conflicting current text:** Privacy and P-039 describe stored Hevy timing only for linked
  Behavior completions (`occurrence_source_matches`) and say background polling runs only for
  linked Behaviors; `HevyPanel.tsx` mentions scanning at most 500 workouts on demand.
- **Update needed:** disclose that connected Hevy accounts store minimized workout timing until
  disconnect/delete and run a daily background sync even without linked Behaviors (paused after
  inactivity), with no titles/exercises stored.
- **Status:** logged.

## P-088: Persisted derived daily calendar busy-load rollups (`daily_calendar_load`)

- **Change:** decided November 24, 2026 (`docs/DECISIONS.md`, 2026-11-24; Ticket 354). Cadence
  persists a compact derived daily busy-load rollup per connected calendar source (Google,
  Outlook, iCloud): `busy_minutes`, `event_count`, `earliest_start_minute`, `latest_end_minute`,
  and `has_all_day_busy`. No event titles, descriptions, locations, or attendees are stored.
  Populated via write-through on normal calendar reads plus a bounded 30-day backfill on
  selection/connect, and hard-deleted when the calendar source is disconnected, its selected
  calendars change, or the account is deleted.
- **Affected:** Ticket 354. Files: `components/settings/LegalContent.tsx`,
  `docs/user-guide/privacy-and-account.md`, Google OAuth verification materials. Related legal
  entry: `L-026`.
- **Surfaces:** Privacy, Trust, user guide, provider submissions (Google Limited Use).
- **Conflicting current text:** Privacy says Cadence does not persist calendar data on its
  hosted server beyond temporary travel place keys and advisor day-load snapshots.
- **Update needed:** add a retention row and description for derived daily calendar busy-load
  rollups (numeric busy-load counts/minutes only, no event details, hard-deleted on disconnect
  or account deletion).
- **Status:** logged.

## P-089: AI (Chat and Daily Brief) reading past calendar history on demand

- **Change:** decided November 24, 2026 (`docs/DECISIONS.md`, 2026-11-24; Ticket 355). Cadence
  Chat can now live-read past calendar dates (bounded to ≤31 days per tool call) in addition to
  today and upcoming days when the person's AI calendar sources are enabled, to inspect outlier
  days flagged by `daily_calendar_load`. Live-read fields remain limited to `title`, `start`,
  `end`, `calendar`, `location`, `all_day`, and `busy` (no descriptions or attendees) and are
  discarded after the turn.
- **Affected:** Ticket 355. Files: `components/settings/LegalContent.tsx`,
  `docs/user-guide/privacy-and-account.md`, `docs/user-guide/timeline.md`, Google OAuth
  verification materials. Related legal entry: `L-026`.
- **Surfaces:** Privacy, user guide, provider submissions.
- **Conflicting current text:** Privacy and Chat disclosures describe calendar reads as today
  and upcoming days only.
- **Update needed:** note that when AI calendar access is enabled, Chat may live-read bounded
  past date windows (up to 31 days per call) on demand without storing raw events.
- **Status:** logged.

## P-090: Google Workspace MCP migration, AI Calendar consent, retention, longitudinal review, and travel Chat

- **Change:** locked November 25, 2026 (`docs/DECISIONS.md`, 2026-11-25; `docs/LEGAL.md` L-027;
  `docs/plans/2026-11-25-google-workspace-mcp-migration.md`) in response to Google's November
  24, 2026 Workspace AI Tools Addendum (effective February 1, 2027):
  1. **Two Google Calendar grants in one canonical Settings home:** `Connected sources → Google Calendar`
     splits into **Timeline & Travel** (`cadence-calendar-498717`, REST) and **AI features
     (Daily Brief & Chat)** (`cadence-calendar-agent-prod`, `calendarmcp.googleapis.com`), with
     independent disconnects, chained Step-2 onboarding when AI is on, independent AI calendar
     picker (seeded once from Timeline with one-click Sync to AI), and a compact shortcut in
     `AI features`.
  2. **Derived-data retention & disconnect deletion:** Google rows in `daily_calendar_load` are
     populated strictly from AI MCP reads and capped at ≤30 days; `chat_conversations.summary`,
     `agent_run_contents`, and longitudinal review outputs are capped at ≤30 days; Chat
     conversations touching Google Calendar stay until disconnect/delete, and disconnecting or
     revoking the AI Google Calendar grant atomically deletes all Google-Calendar-touched Chat
     conversations (clearing Undo while keeping completed schedule changes), `daily_brief_days`,
     `move_proposals`, `opportunity_proposals`, `agent_run_contents`, Google
     `daily_calendar_load`, and longitudinal review rows.
  3. **Ephemeral >30-day lookbacks & opted-in longitudinal review:** Chat's `list_calendar_load`
     may read >30-day Google spans ephemerally via MCP (discarded immediately after the turn).
     An explicit, separate user opt-in (with an off switch in Settings) authorizes an
     activity-gated weekly/monthly longitudinal calendar-load review whose >30-day Google inputs
     are discarded immediately and whose derived summary follows the ≤30-day cap and disconnect
     purge.
  4. **Prompt-injection screening:** Google Cloud Model Armor (`INSPECT_AND_BLOCK`, Cloud
     Logging OFF) screens AI Calendar inputs alongside Cadence's in-app sanitization while
     keeping T12 immediate single-record Chat writes with Undo.
  5. **Hybrid Chat travel organizing (7-day lookahead):** Chat gains travel-fit tools (sending
     only deterministic fit/conflict conclusions and free windows to the model, rendering exact
     leave-by times and durations inline in Cadence UI cards under `L-001`) plus cross-day
     moves and recurring schedule remodeling with user confirmation.
- **Affected:** Tickets 245 (Google sensitive-scope verification for `cadence-calendar-agent-prod`,
  branding already verified) and 246 (pre-launch messaging pass);
  `components/settings/LegalContent.tsx`, `components/settings/GoogleCalendarPanel.tsx`,
  `components/briefing/DailyBriefSettingsPanel.tsx`, `docs/user-guide/privacy-and-account.md`,
  `docs/user-guide/timeline.md`, `docs/user-guide/travel.md`,
  `docs/qa/2026-10-12-agentic-calendar.md`.
- **Surfaces:** Privacy and Terms, in-app copy (Settings two-grant panel, disconnect warning,
  longitudinal review opt-in, degraded-MCP notice), user guide, provider submissions (Ticket
  245 OAuth verification narrative and demo video).
- **Conflicting current text:**
  - P-035 and Ticket 307 assume one Google Calendar OAuth connection covers Timeline, Travel,
    Daily Brief, and Chat.
  - P-088 describes `daily_calendar_load` populated from Timeline reads and persisted until
    disconnect rather than MCP-only and ≤30 days for Google.
  - `components/settings/LegalContent.tsx` does not describe Google Workspace MCP transport,
    atomic disconnect deletion across AI stores, Model Armor screening (with payload logging
    off), opted-in longitudinal reviews, or hybrid Chat travel organizing.
  - Ticket 245's October 24 submission draft describes Daily Brief only over REST rather than
    Daily Brief + Advisor Chat + opted-in longitudinal reviews over `calendarmcp.googleapis.com`.
- **Update needed:**
  1. For Ticket 245 (December 2026 submission): update scope justification, Privacy section,
     in-app disclosures, and demo video to cover both grants, `calendarmcp.googleapis.com`,
     atomic disconnect deletion, ≤30-day derived caps, opted-in longitudinal review, and Model
     Armor screening.
  2. For Ticket 246 (pre-launch pass): reconcile P-010, P-012, P-035, P-060, P-065, P-066,
     P-088, P-089, and this entry across Privacy, Terms, Settings, and the user guide.
- **Related:** L-001, L-021, L-026, L-027, P-010, P-012, P-035, P-060, P-065, P-066, P-088,
  P-089.
- **Status:** live on web (`components/settings/LegalContent.tsx` and `docs/qa/2026-10-12-agentic-calendar.md` shipped in PR #398, production deployment `cadence-lo22vs16w`, November 25, 2026; live `calendarmcp.googleapis.com` Phase 0 wire check passed in `docs/qa/2026-11-25-google-calendar-mcp-spike.md`). **Ticket 245 verification video & Google Verification Center submission held by owner until the pre-beta marketing site overhaul (`P-048` / Ticket 246) ships** — re-record on the updated `https://cadence-me.com` homepage and submit before February 1, 2027.

## P-091: Geoapify place and Home autocomplete and auto-saved completion markers

- **Change:** implemented November 25, 2026. Typing in Behavior `Place` or `Settings → Travel → Home`
  sends debounced search queries (3+ characters) to Geoapify (`api.geoapify.com`, OpenStreetMap
  data) through `/api/travel/place-search` after instant local saved-place matching. Queries are
  not stored or logged; no device GPS position is sent to Geoapify. When Completion places is
  enabled, selecting a specific Geoapify place (never a coarse city/state/postcode centroid) also
  records its completion marker once the Behavior or Home address is saved, with an inline Undo
  control before and after saving.
- **Affected:** `app/api/travel/place-search/route.ts`, `lib/services/geoapify-provider.ts`,
  `lib/services/place-search.service.ts`, `components/travel/PlaceAutocomplete.tsx`,
  `components/behaviors/BehaviorForm.tsx`, `components/settings/TravelSettingsPanel.tsx`.
- **Surfaces:** Privacy and Terms (`components/settings/LegalContent.tsx`), user guide
  (`docs/user-guide/travel.md`), in-app attribution (`Powered by Geoapify · © OpenStreetMap contributors`).
- **Conflicting current text:** `components/settings/LegalContent.tsx` and
  `docs/user-guide/travel.md` do not yet list Geoapify as a subprocessor for typed place/Home
  autocomplete queries, and describe completion place markers as recorded only via "I'm here".
- **Update needed:** add Geoapify (OpenStreetMap) to the Privacy subprocessor list for place/Home
  search queries, note that selecting a searched place can record its completion marker when
  Completion places is enabled, and document the Undo flow in `docs/user-guide/travel.md`.
- **Related:** P-001, P-036, L-003.
- **Status:** logged.

## P-093: Alongside Behaviors, the guessed Where and pairing (D33)

- **Change:** planned November 25, 2026 (Tickets 356–365), behind `CADENCE_ALONGSIDE`. A
  Behavior gains an "alongside" setting. Until the person answers, Cadence plans with a
  model guess made from the Behavior's title, description and Where, and labels it as a
  guess. The same model call also guesses a coarse Where (`home`, `anywhere`, `elsewhere`
  or `unknown`); counted completion place labels outrank it. The Daily Brief and Chat may
  propose doing an alongside item during another item, the coach may propose a lasting
  schedule change, and Cadence may ask the person to confirm the guess.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D33); Tickets 356–365.
- **Surfaces:** Privacy, in-app Daily Brief and Chat disclosures, user guide, MCP
  developer docs, marketing feature copy.
- **Conflicting current text:** the Daily Brief disclosure and user guide describe the
  model estimating a length only; they do not mention a guess about doing things at the
  same time or a guessed kind of place. No model input changes.
- **Update needed:** say that Cadence guesses whether a Behavior can be done alongside
  other things and what kind of place it happens in, that the person's own setting always
  wins, and that a guessed place never requests a route or a reminder. Document the
  setting and pairing in the user guide and the new field in the MCP docs. Ticket 364:
  with the flag on, MCP contract 1.8.0 and every export format (Full JSON, JSONL, CSV,
  BehaviorLog as a Cadence extension) carry the person's answer, never the guess; the
  public developer reference stays on 1.7.0 until the flag is on for good. Ticket 359:
  the estimate call sends only each Behavior's title and description (not its Where), and
  Chat's answers may say a value is Cadence's guess.
- **Related:** P-066, P-067, P-082.
- **Status:** logged.

## P-094: Intended duration and tracked time (D34)

- **Change:** November 25, 2026 (Ticket 366). The Behavior field "Default duration" is
  now "Intended duration". From 3 tracked completions Cadence plans with the tracked
  figure (the median of the 10 most recent) and the intended duration no longer changes
  the length.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D34); Ticket 366.
- **Surfaces:** user guide, MCP developer docs.
- **Conflicting current text:** `docs/user-guide/behaviors-and-review.md`, "Default
  duration and end date", says Timeline uses the value for planning and that tracked
  time stays separate. The MCP developer reference describes `default_duration_minutes`
  without the 3-completion rule.
- **Update needed:** rename the section and field, state the 3-completion rule and the
  median, and note the rule beside `default_duration_minutes` in the MCP docs.
- **Related:** none.
- **Status:** logged.

## P-095: Day notes in the Daily Brief model input (D35)

- **Change:** planned under Ticket 367. With the Notes source on, the Daily Brief sends
  the day notes for today and the two days before it, the first 280 characters of each,
  to the model provider.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D35); Ticket 367.
- **Surfaces:** Privacy, the AI features source text in Settings, user guide.
- **Conflicting current text:** `components/settings/LegalContent.tsx` describes the Notes
  the brief sends as Notes from Not Completed occurrences only. `docs/PRODUCT_SPEC.md`
  said the Daily Brief does not read day notes.
- **Update needed:** state that the brief reads recent day notes when Notes is on, with
  the 3-day window and the 280-character limit.
- **Related:** P-096.
- **Status:** logged.

## P-096: Periods (D35)

- **Change:** planned under Tickets 368–374. A person can label a range of dates. The
  Daily Brief and advisor tips send Period labels and dates to the model provider; they
  do not send Period notes. MCP clients can read Periods and, with the existing
  "Change Occurrence statuses and notes" permission, create, edit and end them. Exports
  carry Periods.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D35); Tickets 368–374.
- **Surfaces:** Privacy, OAuth consent and Connected apps permission text, the AI
  features source text, user guide, MCP developer docs, Trust.
- **Conflicting current text:** `lib/types/oauth-ui.ts` names the permission "Change
  Occurrence statuses and notes", which does not mention day notes or Periods. Privacy
  does not list Period labels among model input or stored data. A label can describe
  health.
- **Update needed:** name Periods in the permission text, in the model-input list and in
  the stored-data list; add a user guide section; say that Period notes are not sent to
  the model.
- **Related:** P-028, P-095.
- **Status:** logged.

## P-097: Claude and ChatGPT listing copy and screenshots for the day view (D36)

- **Change:** decided November 25, 2026 (D36). Planned under Tickets 377, 378 and 380.
  Cadence's MCP server will serve an interactive "Cadence day" view that Claude and
  ChatGPT render inside the conversation. The Claude directory listing needs 3 to 5 PNG
  screenshots, 1000 pixels or wider, with paired prompts. The ChatGPT resubmission needs a
  statement of the view's content security policy.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D36); Tickets 377, 378, 380. Files:
  `docs/qa/mcp-directory-submission.md`, `integrations/chatgpt-plugin/plugin.json`,
  `integrations/claude-plugin/.claude-plugin/plugin.json`.
- **Surfaces:** provider submissions (Claude directory and Verified listing, ChatGPT
  plugin), plugin listings, marketing.
- **Conflicting current text:** the submission drafts and both plugin listings describe
  tools with text results only. `docs/qa/mcp-directory-submission.md` says "Cadence
  requires a hosted account with Google sign-in"; email and Apple sign-in are live.
- **Update needed:** listing copy that names the view, screenshots with prompts, the CSP
  statement and reviewer test cases. Ticket 380 drafts them unpublished.
- **Related:** P-048, P-098, P-100.
- **Status:** logged. Waits on the marketing site overhaul (P-048, Ticket 246) and the owner's
  instruction. Nothing is submitted or published before it. Unpublished drafts prepared
  November 26, 2026 (Ticket 380): `docs/qa/mcp-directory-submission.md`, "Unpublished MCP
  Apps listing drafts"; the sign-in sentence there is corrected. Host screenshots wait
  for Ticket 378. Listing copy that names the view is still to write.

## P-098: Privacy, Terms and Trust text about views rendered inside AI clients (D36)

- **Change:** decided November 25, 2026 (D36). Planned under Tickets 376 and 377. An AI
  client can render a Cadence view in a sandboxed frame. The view shows today's
  Occurrences, notes and the day note, and a count of earlier items that need a decision.
  A click in the view marks an Occurrence or saves a note through the client, under the
  permissions the user already granted. The click is the user's confirmation. The view
  makes no network request and receives no credential.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D36); Tickets 376, 377.
- **Surfaces:** Privacy and Terms, Trust, OAuth consent and Connected apps text, user
  guide.
- **Conflicting current text:** `components/settings/LegalContent.tsx`, "Exports and
  connected AI clients": "You direct and confirm changes in the AI client." It describes
  requested records sent to the client and does not mention a view the client displays
  or a change made by clicking in one.
- **Update needed:** say that a connected client may display a Cadence view, that a click
  in it changes the record under the granted permissions, what the view shows, and that
  it sends nothing to any other party. Add a user guide section.
- **Related:** P-013, P-014, P-061.
- **Status:** logged. Waits on the marketing site overhaul (P-048, Ticket 246).
  The owner decided the production flag waits for the same overhaul.

## P-099: Developer docs say Cadence implements no MCP Apps views or resources (D36)

- **Change:** decided November 25, 2026 (D36). Planned under Ticket 376. With the flag on,
  the MCP server lists one more read tool, declares the `io.modelcontextprotocol/ui`
  extension and serves view HTML through `resources/list` and `resources/read`.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D36); Ticket 376. Files:
  `apps/marketing/src/data/developers.ts`, the generated developer reference.
- **Surfaces:** marketing (developer docs).
- **Conflicting current text:** `developers.ts`: "Cadence does not implement MCP Apps
  widgets, prompts or resources." and "Cadence has no sessions, resumption, unsolicited
  messages, resources".
- **Update needed:** describe the view tool, the view resource, the empty CSP and the text
  result for hosts that show no view. Prompts stay unimplemented.
- Ticket 390 also found that the adjacent transport paragraph gives the server and client
  SDK versions as 2.3.1 in the present tense. Both were 2.3.1 on October 18 and are
  pinned to 2.4.0 at the November 30 audit. Ticket 246 should date the old versions or
  update the paragraph against the manifest when editing this page.
- **Related:** P-048.
- **Status:** logged. Waits on the marketing site overhaul (P-048, Ticket 246) and general release. The
  existing views and resources wording stays accurate while the production flag is off.

## P-100: Plugin skill update that names the day view (D36)

- **Change:** decided November 25, 2026 (D36). Planned under Ticket 380. The published
  `daily-check-in` skill tells the model to call `get_timeline` and to confirm before it
  writes. With a view, the model should call `show_day`, and the person's click in the
  view is the confirmation.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D36); Ticket 380. Files:
  `integrations/skills/daily-check-in/SKILL.md` and its copies in both plugins.
- **Surfaces:** plugin listings (published skills), provider submissions.
- **Conflicting current text:** `integrations/skills/daily-check-in/SKILL.md` names
  `get_timeline` for the day and does not mention a view.
- **Update needed:** an unpublished skill draft with skill-rule tests (Ticket 380).
  Publishing it is listing work.
- **Related:** P-097.
- **Status:** logged. Waits on the marketing site overhaul (P-048, Ticket 246) and the owner's
  instruction. Unpublished draft prepared November 26, 2026 (Ticket 380):
  `integrations/drafts/skills/daily-check-in/SKILL.md`. The published copies are
  unchanged.

## P-101: Gemini listing and Google's Connected Apps submission (D36)

- **Change:** decided November 25, 2026 (D36). Gemini Apps Developer Mode is a required
  acceptance host (Ticket 378). A public Gemini listing needs Google's Connected Apps
  interest form and console. If consumer Gemini cannot sign in as-is, Ticket 381 may adapt
  Cadence's OAuth server for it.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D36); Tickets 378, 380, 381.
- **Surfaces:** provider submissions (Google), Privacy, marketing, developer docs.
- **Conflicting current text:** Privacy, "Exports and connected AI clients", names
  "Claude or ChatGPT" as examples. Marketing and the developer docs name Claude and
  ChatGPT only. No Google listing text exists.
- **Update needed:** Gemini listing copy and screenshots; name Google as a client
  provider where the text lists them; record any OAuth change from Ticket 381 in the
  developer docs.
- **Related:** P-090, P-097.
- **Status:** logged. Waits on the marketing site overhaul (P-048, Ticket 246) and the owner's
  instruction. Developer Mode testing publishes nothing and does not wait.

## P-103: Guessed Where shown without Completion places; calendar event places for planning (D37)

- **Change:** planned November 25, 2026 (Tickets 383 and 384), behind `CADENCE_ALONGSIDE`.
  The Behavior form shows Cadence's guess of a Behavior's kind of place whether or not
  Completion places is on. Each busy calendar event gets a coarse place (Home, a saved
  place or unknown) computed from its location text for one request, to decide whether an
  alongside Behavior may overlap it.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D37); Tickets 383 and 384.
- **Surfaces:** Privacy, in-app Calendar and Daily Brief disclosures, user guide.
- **Conflicting current text:** disclosures describe calendar event locations as read for
  routing only.
- **Update needed:** say that an event's location is also compared with Home and saved
  places to plan around it, that the result is not stored and not sent to a model, and
  that a guessed place never requests a route or a reminder.
- **Related:** P-093.
- **Status:** logged.

## P-104: Periods on Cadence for Mac (D35)

- **Change:** implemented in source November 28, 2026 (Ticket 374); it reaches people in
  the next Mac release. Cadence for Mac shows, adds, edits, ends and removes Periods,
  offline and linked, and synchronizes them with the account. A Mac in local mode keeps
  Period labels and notes on the device only.
- **Affected:** `docs/DECISIONS.md` (2026-11-25, D35); Ticket 374.
- **Surfaces:** user guide, Privacy (data stored on the Mac and data synchronized).
- **Conflicting current text:** `docs/user-guide/timeline.md`, "Periods", says "Cadence
  for Mac does not show Periods yet" and lists signing in on the web as a prerequisite.
- **Update needed:** after the Mac release that carries Ticket 374, remove that sentence
  and describe Periods for both web and Mac; list Periods among the data a linked Mac
  synchronizes.
- **Related:** P-096.
- **Status:** logged.

## P-105: The public source moves to github.com/cadence-me/cadence

- **Change:** decided November 21, 2026 and transferred November 29, 2026 (Ticket 350;
  `docs/DECISIONS.md`, 2026-11-21). The repository moved from `emixd12/cadence` to the
  `cadence-me` organization. The old address keeps redirecting, so no link breaks.
- **Affected:** `components/settings/LegalContent.tsx` and
  `integrations/*/plugin.json` (both unchanged).
- **Surfaces:** Privacy and Terms; the Claude and ChatGPT directory listings (the
  plugins' `repository` and `supportURL` fields); the approved legal text in
  `.intent/artifacts/legal232/approved.json`.
- **Conflicting current text:** "available under the MIT license in the public
  repository at github.com/emixd12/cadence" and "Cadence source code is public at
  github.com/emixd12/cadence under the repository's MIT license."
- **Update needed:** the messaging track names `github.com/cadence-me/cadence` in that
  text and in the plugin manifests, with whatever version or resubmission step a
  listing needs. Marketing links, the README and the Trust panel's source link already
  changed under Ticket 350.
- **Status:** logged.

## P-106 — Parent schedules and Timeline rows

- Source: Ticket 391, November 30, 2026.
- Update needed: the user guide should describe named shared times, independent
  child schedules and reminders, empty parents, and direct controls for single steps.
- Status: logged.

## P-107 — A Mac linked to a deleted account, and reviews that stay current

- Source: Ticket 406, December 10, 2026; texts confirmed December 19, 2026 (D42).
- Surfaces: In-app copy (Cadence for Mac), User guide.
- Change: two new texts on the Mac when the linked account was deleted elsewhere. The
  account panel says "Your Cadence account was deleted. This Mac stopped syncing and keeps
  all its data." and the closed account drawer reads "Account deleted". The owner confirmed
  both texts on December 19, 2026 (D42). An open conflict review on the Mac is now planned
  again on every sync, so it shows the current conflicts.
- Update needed: `docs/user-guide/desktop-local.md` should say what a Mac does when its
  account is deleted elsewhere, and that a review follows later changes instead of going
  stale.
- Status: logged (in-app copy confirmed D42; user guide update pending).

## P-109 — Web account deletion uses DELETE confirmation and recent sign-in re-authentication

- Source: Ticket 416, December 19, 2026 (D42).
- Surfaces: In-app copy (Web Settings & Login), User guide.
- Change: Web account deletion in Settings now asks every user to type `DELETE` (matching
  `POST /api/account/delete` on iPhone/native) instead of their email address, and enforces
  the 15-minute recent-sign-in rule (`AUTH-01`). When the sign-in is older than 15 minutes,
  Settings signs the browser out locally and redirects to Login with
  `"Sign in again before deleting this account. Cadence asks when the last sign-in was more
  than 15 minutes ago."`, returning to `/settings#delete-account` after sign-in.
- Update needed: update any user-guide instructions in `docs/user-guide/privacy-and-account.md`
  that still tell web users to type their email address to delete their account.
- Status: logged.

## P-108 — Open source no longer a headline; launch narrative revision (D41)

- Source: Ticket 415, December 17, 2026.
- Surfaces: Marketing, README, developer docs, listing copy.
- Change: `docs/NARRATIVE.md` keeps open source out of headlines and promises (D41.4),
  reframes claim 3 around what the record contains (D41.6), describes Chat and the
  advisor, and widens the audience (D41.1–D41.3).
- Conflicting current text: the README opening ("a public, open-source personal behavior
  tracker"), the FAQ "What is Cadence?" ("an open-source tracker"), and the
  `apps/marketing/src/data/routes.ts` descriptions ("an open-source behavior tracker",
  "an open-source personal behavior tracker").
- Update needed: rewrite these with the P-048 pass under Ticket 246.
- Status: drafted. Rewritten in the Ticket 246 site rewrite (December 19, 2026); resolved once deployed.

## P-110 — File portability in Settings

- Source: Ticket 418, December 19, 2026.
- Surfaces: Web, Mac, user guide, marketing, shared format list in Privacy and Terms.
- Change: Account and data replaces Export & Import. Cadence offers four file
  formats. The manual Markdown summary and prepared prompts have retired.
- Update needed: use Settings and the four formats in future screenshots and listings.

## P-111 — The advisor in the phone top bar

- Source: Ticket 419, December 19, 2026.
- Surfaces: User guide, screenshots of the phone layout.
- Change: on phones the menu button is at the top left, the advisor is at the top centre and
  stays in view, and the logo is only in the menu.
- Update needed: `docs/user-guide/timeline.md` should say where the advisor sits on phones and
  on wide screens; replace phone screenshots that show the old header.
- Status: logged.

## P-112 — Marketing site story order, navigation and footer

- Source: Ticket 424, December 22, 2026.
- Surfaces: marketing homepage, header, footer, `/contact`, `/cadent`, `/llms.txt`, `docs/user-guide/public-and-sign-in.md`.
- Change: the homepage states the problem and names the reader before the product sections. The one primary action is Start your record. Download for Mac is a link with its requirement (macOS 14 or later, Apple silicon). The footer drops llms.txt and Trust evidence JSON and gains Contact, Cadent, Docs and Examples. `/cadent` is a short teaser that names the product and says nothing about function.
- Update needed: none beyond this change. `docs/NARRATIVE.md` lists other company products as outside launch copy; the owner asked for the Cadent teaser and header link on December 22, 2026.

## P-113 — Behavior locations on the Timeline

- Source: Ticket 441, December 28, 2026.
- Surfaces: Timeline and travel guide.
- Change: Where and Change appear on expanded Behavior rows. Trips to Home Behaviors say Head home and the rail identifies Home.
- Update needed: none. The travel guide reflects this change.

## P-114 — Behavior connectors

- Source: Ticket 444, December 29, 2026.
- Surfaces: Behavior settings and creation on web and linked Macs.
- Change: Connectors groups workout choices under Hevy. The description explains the From Hevy label and manual status precedence.
- Update needed: none. The Behavior flow reflects the new headings.

## P-115 — Simplified collapsible Behavior Connectors rows

- Source: Ticket 445, December 29, 2026.
- Surfaces: Behavior settings and creation on web and linked Macs.
- Change: Each connected completion source under Connectors renders as a compact collapsible row showing icon, name and current status (Off, routine title/count, Any workout, Needs save, or Unavailable) with a shorter one-line description when expanded.
- Update needed: none. The Behavior flow reflects the simplified rows.

## P-116 — A second tap after a mark leaves the Timeline row closed

- Source: Ticket 446, December 31, 2026.
- Surfaces: User guide (`docs/user-guide/timeline.md`, "Open or close Occurrence details").
- Change: For 3 seconds after a row is marked with its own Completed or Not Completed button, a tap on the spot those buttons held does not open the row. The title opens it at once.
- Update needed: one sentence in that guide section saying so. No in-app copy changed.

## P-117 — Status history records which control cleared a mark

- Source: Ticket 447, December 31, 2026.
- Surfaces: Privacy and Trust (what a status record holds), export documentation.
- Change: When a person returns a mark to Unresolved on the web, the status event keeps which control they used (Unmark in a Timeline row, or Clear decision in a Behavior's review list). It is part of the person's own history: it syncs to their linked Mac and appears in their exports as `reason_code`. It is not sent anywhere else and no screen shows it.
- Update needed: none found. Check that no page says status history holds only the status and its times.
