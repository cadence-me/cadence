# Legal register

This file is the single place for Cadence's legal matters and questions: provider
terms, data licences, privacy obligations and the owner's risk decisions. Product
decisions that depend on an entry link to it from `docs/DECISIONS.md` or the ticket.

Readings here are the project's interpretation of public terms. They are not legal
advice. Earlier legal findings that predate this file stay in their tickets and plans
until someone moves them here.

## How to add or update an entry

Log a suspected terms or licence issue here and continue. Entries never stop
development, merges, deployments or ongoing tasks (`docs/DECISIONS.md`, 2026-11-04).

Privacy-text, disclosure and marketing-language items go to `docs/MESSAGING_CHANGES.md`,
not here. Until the pre-launch privacy pass they never block development. Link the
`P-` entry from the related `L-` entry when both exist.

1. Give a new entry the next ID (`L-028` is next). Never reuse an ID.
2. Fill in every field below. Quote the clause briefly and link the source.
3. When someone rechecks a source, update its check date and the reading.
4. Record an owner decision only from the owner's own words, with its date.
5. Link the entry ID from every ticket, plan or doc that depends on it.

Fields: question; affected tickets and files; provider, clause, source and check date;
current reading; risk level; owner decision or risk acceptance; status; next action.

Status values:

- **open**: unanswered. Development continues. Only the owner decides whether the
  entry changes the work (`docs/DECISIONS.md`, 2026-11-04).
- **accepted risk**: the owner accepted the risk under stated limits. The question may
  still be asked.
- **resolved**: answered, or moot because the matter no longer applies. The entry says
  which.
- **moved**: the entry now lives in `docs/MESSAGING_CHANGES.md`. The stub names the `P-`
  entry.

Risk levels:

- **high**: the planned work likely breaches a term or law.
- **medium**: a plausible reading finds a breach; the term is ambiguous.
- **low**: no current exposure, or a breach is unlikely.
- **none**: moot.

## Index

| ID | Question | Status | Risk | Tickets |
| --- | --- | --- | --- | --- |
| [L-001](#l-001-google-maps-content-in-daily-brief-model-input) | Google Maps content in Daily Brief model input | accepted risk | medium | 219, 218, 216 |
| [L-002](#l-002-google-coordinates-sent-to-a-non-google-provider) | Google coordinates sent to a non-Google provider | open | low today | 218, 216 |
| [L-003](#l-003-ticket-216-radius-comparison-against-google-coordinates) | Ticket 216 radius comparison against Google coordinates | resolved (design change) | none | 216 |
| [L-004](#l-004-google-weather-api-facts-in-model-input) | Google Weather API facts in model input | resolved (moot) | none | 218, 219 |
| [L-005](#l-005-google-weather-api-shared-one-hour-cache) | Google Weather API shared one-hour cache | resolved (moot) | none | 218 |
| [L-006](#l-006-weatherkit-shared-cache) | WeatherKit shared cache | resolved (moot) | none | 218 |
| [L-007](#l-007-weatherkit-facts-in-model-input) | WeatherKit facts in model input | resolved (moot) | none | 218, 219 |
| [L-008](#l-008-open-meteo-commercial-status-and-upstream-licences) | Open-Meteo commercial status and upstream licences | open | medium | 218, 219 |
| [L-009](#l-009-openweather-share-alike) | OpenWeather share-alike | resolved (moot) | none | 218, 219 |
| [L-010](#l-010-tomorrowio-contract-terms) | Tomorrow.io contract terms | resolved (moot) | none | 218 |
| [L-011](#l-011-weather-privacy-disclosure-and-attribution) | Weather privacy disclosure and attribution | moved to P-003 | — | 218, 219 |
| [L-012](#l-012-google-maps-notices-in-cadences-terms-and-privacy-content) | Google Maps notices in Cadence's terms and privacy content | closed | low | 213, 214, 165 |
| [L-013](#l-013-google-route-warnings-in-the-travel-display) | Google route warnings in the travel display | open | low | 163, 164 |
| [L-014](#l-014-last-known-leave-time-after-the-five-minute-window) | Last-known leave time after the five-minute window | open | medium | 163, 164, 170, 214, 267, 268 |
| [L-015](#l-015-leave-reminder-schedule-derived-from-a-route-estimate) | Leave reminder schedule derived from a route estimate | open | medium | 275, 277, 280 |
| [L-016](#l-016-calendar-reads-with-no-user-session) | Calendar reads with no user session | open | medium | 276, 277 |
| [L-017](#l-017-chatgpt-plan-usage-in-a-paid-or-hosted-app) | ChatGPT plan usage in a paid or hosted app | open | medium | 294–300 |
| [L-018](#l-018-sign-in-with-chatgpt-devkit-licence) | Sign in with ChatGPT DevKit licence | open | low | 295, 297, 299 |
| [L-019](#l-019-openai-brand-guidelines-for-the-chatgpt-button) | OpenAI brand guidelines for the ChatGPT button | open | low | 299 |
| [L-020](#l-020-provider-marks-as-connected-source-icons) | Provider marks as connected-source icons | open | low | 301, 302 |
| [L-021](#l-021-one-daily-brief-choice-for-every-connected-source) | One Daily Brief choice for every connected source | open | medium | 306, 307 |
| [L-023](#l-023-hevy-terms-for-background-reads-and-stored-workout-data) | Hevy terms for background reads and stored workout data | open | low | 310, 311, 321, 323 |
| [L-024](#l-024-apples-rules-for-sign-in-with-apple) | Apple's rules for Sign in with Apple | owner decided: keep the glyph | low | 333, 336, 337 |
| [L-025](#l-025-apple-token-revocation-when-an-account-is-deleted) | Apple token revocation when an account is deleted | open | low | 333, 334, 337 |
| [L-026](#l-026-google-calendar-limited-use-for-derived-daily-busy-load-rollups-and-past-live-drill-down) | Google Calendar Limited Use for derived daily busy-load rollups and past live drill-down | open (reconciled with L-027, Nov 25) | low | 354, 355 |
| [L-027](#l-027-google-workspace-ai-tools-addendum-mandatory-calendar-mcp-and-derived-data-retention) | Google Workspace AI Tools Addendum, mandatory Calendar MCP, and derived-data retention | open (owner plan locked Nov 25) | high until migrated; low once migrated | 187, 245, 246, 307, 354, 355, Advisor Phases 3 & 5 |

L-004 to L-011 came from the open questions in
`docs/plans/2026-10-17-weather-provider-comparison.md`. That plan's first question is
part of L-002.

## L-001: Google Maps content in Daily Brief model input

- **Question:** May Cadence send facts derived from Google Routes and Geocoding results
  to OpenAI as Daily Brief model input?
- **Affected:** Ticket 219 (model input), Ticket 218 (weather margin and mode rules),
  Ticket 216 (label counts; since L-003's October 22 resolution they no longer depend
  on Google coordinates). Files: `TravelTimingModelProjection` in
  `packages/core/src/types/travel.ts`, `projectBriefingContext` in
  `packages/core/src/services/briefing-config.ts`, `lib/services/daily-brief-model.ts`.
- **Sources** (checked 2026-10-17):
  - Google Maps Platform Terms 3.2.3(c): "Customer will not create content based on
    Google Maps Content." Example (vi): "convert text-based driving times into
    synthesized speech results." Example (vii): use Maps Content "to train, test,
    validate or fine-tune" models.
    [Maps Platform Terms](https://cloud.google.com/maps-platform/terms), last modified
    August 26, 2026.
  - Service Specific Terms 10.2 (Maps Grounding Lite API): grounded output stays
    subject to the Maps restrictions, "including the prohibition on model training".
    Section 10.2.1 allows LLM grounding through that API "as a limited exception … to
    the prohibition on using Google Maps Content to create content".
    [Service Specific Terms](https://cloud.google.com/maps-platform/terms/maps-service-terms),
    last modified October 15, 2026.
  - OpenAI: API data is not used for training. Abuse-monitoring logs, which may hold
    prompts, are kept up to 30 days. Cadence sends `store: false`.
    [OpenAI data controls](https://platform.openai.com/docs/guides/your-data).
- **Current reading:** Google treats LLM output built from Maps Content as a case of
  the "create content" prohibition; it grants an exception only through Grounding
  Lite. Example (vi) shows Google treats re-expressing driving times in another form as
  prohibited. Sending route durations or trip lengths for the model to rewrite is
  therefore likely prohibited. Cadence's own yes/no conclusions are further from Maps
  Content, but still derived from it; no term addresses them. OpenAI keeps the input
  up to 30 days in abuse logs and does not train on it.
- **Risk level:** medium under the regime below; high without it.
- **Owner decision, 2026-10-18 (risk acceptance):**
  - Cadence may send the model only its own deterministic conclusions derived from
    Google route data. Examples: "run fits before the afternoon trip: yes", "travel
    day", "the Home Behavior does not fit today because of travel".
  - It never sends route durations, rounded trip lengths, leave-by times, or anything
    from which a route duration can be recovered. For example, a departure time shown
    next to an event time reveals the duration.
  - Exact timing stays in the calculated line beside the brief.
  - The owner accepts this as a business risk without asking Google first.
- **Status:** accepted risk.
- **Question to Google (sent 2026-10-23):** Google Maps Platform support case
  76805292, opened from the Cadence Cloud project (`habit-tracker-498717`) by
  info@identityscaffolding.com, as the owner decided on October 22. Issue type
  Technical, priority P4, contact by email. The case asks:
  - whether sending Cadence's own yes/no travel conclusions to the Daily Brief model,
    with no durations, distances, leave-by times or place data, complies with Maps
    Platform Terms 3.2.3(c);
  - whether Maps Grounding Lite (Service Specific Terms 10.2.1) is the only permitted
    path;
  - under what conditions the use would be permitted.
- **Support outcome (recorded 2026-10-29):** case 76805292 received an internal
  consultation, followed by a reply that Technical Support cannot authoritatively
  approve the architecture or determine compliance. Support referred Cadence to its
  own legal review and Google Sales for custom licensing, terms or exceptions.
  This is neither approval nor a finding of noncompliance. The binary-conclusion
  and Grounding Lite questions remain unresolved. See the
  [dated correspondence record](legal/2026-10-29-google-maps-case-76805292.md).
- **Owner direction, 2026-10-29:** save the correspondence in the legal documents
  and continue developing the feature set. This direction does not establish that
  compliance risk is absent or expand the October 18 accepted-risk limits. See
  [the decision record](DECISIONS.md#2026-10-29-google-maps-support-evidence-and-continued-development).
- **Next action (updated 2026-10-29):** continue under the existing accepted-risk
  regime; do not await an unspecified further support review or treat the response
  as clearance. Ticket 219 must test that no duration-bearing value reaches model
  input. The private briefing workbench keeps synthetic travel facts, because the
  existing reading of example (vii) bars testing or validating models with Maps
  Content. Further legal review or a Sales request needs the owner's instruction;
  record any substantive answer or permission here.
- **Open point (still unresolved after the October 29 reply):** a yes/no fit
  conclusion can bound route duration from one side. Example: a run ending 1:30 PM
  plus an event at 3:00 PM plus "fits: yes" implies the trip takes under 90 minutes.
- **Update 2026-11-25 (hybrid Chat travel UI & routing provider follow-up):** Under the
  November 25, 2026 decisions (`docs/DECISIONS.md`, Q1), Advisor Chat's new 7-day
  travel-organizing tools follow the exact same `L-001` conclusions-only regime: the LLM
  receives only Cadence's deterministic fit/conflict conclusions and free windows (never raw
  Google Routes durations, distances, leave-by times, or addresses), while Cadence renders
  structured exact leave-by and duration travel cards inline beside the reply. A follow-up to
  evaluate an AI-friendly routing provider (such as OpenStreetMap/Valhalla or Google Maps
  Grounding Lite) for future prose-level duration/mode reasoning is logged in
  `docs/FUTURE_UPDATES.md` ("AI-friendly routing provider for prose-level travel reasoning").
  The October 23 owner decision held this point for Google's reply. That reply does
  not settle it. The options remain asking for an authoritative answer or sending
  only day-level conclusions (for example "travel day"); Ticket 219 should weigh
  the same option. No option is newly selected by this evidence update.

## L-002: Google coordinates sent to a non-Google provider

- **Question:** May Cadence send a coordinate obtained from Google Maps Platform,
  rounded to a coarse area or not, to a non-Google provider such as a weather API?
- **Affected:** Ticket 218 (weather area). Ticket 216 no longer needs Google
  coordinates after L-003's October 22 resolution. Files:
  `lib/services/travel-provider.ts`, `lib/services/travel-route-refresh.service.ts`.
- **Sources** (checked 2026-10-17):
  - Maps Platform Terms 3.2.3(a): "Customer will not export, extract, or otherwise
    scrape Google Maps Content for use outside the Services", including to "store,
    reshare, or rehost" it outside the services. 3.2.3(c) and example (iv), see L-003.
    [Maps Platform Terms](https://cloud.google.com/maps-platform/terms).
  - Service Specific Terms 6.3 (Geocoding), 14.3 (Places) and 19.3 (Routes) allow
    caching coordinates for 30 days. They grant no right to use them with another
    service. [Service Specific Terms](https://cloud.google.com/maps-platform/terms/maps-service-terms).
- **Current reading:** no term permits it. The conservative reading is that it is not
  allowed, and rounding does not clearly remove the coordinate's Google origin.
- **Exposure today: none** (working tree checked 2026-10-18). Cadence stores place IDs
  only:
  - The hosted geocode request asks only for `results.placeId,results.granularity,results.types`
    (`lib/services/travel-provider.ts:19`). The API-key fallback receives coordinates
    in the response body and keeps only the place ID.
  - Routes are requested by place ID, and the routes field mask requests no
    coordinates.
  - The only coordinates in the system come from the device
    (`lib/services/travel-route-refresh.service.ts:312`).
- **Risk level:** low today. High if Cadence starts fetching Google coordinates and
  sends them out.
- **Owner decision:** none.
- **Status:** open.
- **Next action:** Ticket 218 derives the weather area from the device position. Any
  change that fetches Google coordinates cites this entry. Ask Google in writing if
  weather at each stop becomes a requirement.

## L-003: Ticket 216 radius comparison against Google coordinates

- **Question:** May Cadence compare the device position with Google coordinates of
  Home and saved places, using Ticket 216's 150 m and 400 m radii, to label
  completions?
- **Affected:** Ticket 216. It would add a coordinate fetch and a device-side coordinate
  cache that do not exist today (L-002).
- **Sources** (checked 2026-10-17):
  - Maps Platform Terms 3.2.3(c) example (iv): Customer will not "use latitude/longitude
    values from the Places API as an input for point-in-polygon analysis". 3.2.3(b): no
    caching except as the Service Specific Terms permit.
    [Maps Platform Terms](https://cloud.google.com/maps-platform/terms).
  - Service Specific Terms 6.3.1 (Geocoding coordinates, 30 days), 6.3.2 (indefinite
    per-user cache "solely to support the direct, End User facing functionality") and
    14.3 (Places coordinates, 30 days).
    [Service Specific Terms](https://cloud.google.com/maps-platform/terms/maps-service-terms).
- **Current reading:** a radius test is a point-in-circle check, a close analogue of
  the point-in-polygon example. The example names the Places API, but the list is
  illustrative, so Geocoding coordinates are likely covered too. Labels from this
  comparison would also reach model input as label counts (L-001).
- **Risk level:** none under the October 22 design. It was high for the design as
  first written.
- **Owner decision, 2026-10-22 (option B, relayed by the orchestrating agent session):**
  place positions come from the user's own device. The user records an "I'm here"
  marker at Home or a saved place, and Cadence compares the completion position with
  those markers. Cadence fetches no Google coordinates and compares nothing with them.
  `docs/DECISIONS.md` (2026-10-22, Ticket 216) records the decision.
- **Status:** resolved (design change). Reopen if Ticket 216 or a later ticket fetches
  Google coordinates or compares a position with them.
- **Next action:** none. Storing marker positions and labels is a privacy-text change,
  logged as `docs/MESSAGING_CHANGES.md` P-001.

## L-004: Google Weather API facts in model input

- **Question:** May derived Google Weather API facts reach OpenAI input?
- **Affected:** Tickets 218 and 219.
- **Sources** (checked 2026-10-17): Maps Platform Terms 3.2.3(c); Service Specific
  Terms 10.2.1 and section 21; the
  [Weather API policies](https://developers.google.com/maps/documentation/weather/policies),
  which allow "entirely new content" from Environment APIs with "Includes data from
  Google Maps" attribution.
- **Current reading:** unclear; the terms point both ways. Under the L-001 regime,
  forecast facts from Google would be Google content in model input, not Cadence
  conclusions from route data. The Google Weather API therefore conflicts with the
  regime.
- **Risk level:** none while Google Weather is not used.
- **Owner decision:** the owner selected Open-Meteo on 2026-10-18.
- **Status:** resolved (moot). Reopen if Google Weather is reconsidered.
- **Next action:** none.

## L-005: Google Weather API shared one-hour cache

- **Question:** Would a one-hour server cache read by many users count as resharing
  "outside the services" under Maps Platform Terms 3.2.3(a)(i)?
- **Affected:** Ticket 218.
- **Sources** (checked 2026-10-17): Service Specific Terms 21.2 permits caching hourly
  forecast values for one hour with no per-user isolation rule; Geocoding 6.3.2, by
  contrast, requires isolation.
- **Current reading:** probably allowed, but not stated.
- **Risk level:** none while Google Weather is not used.
- **Owner decision:** the owner selected Open-Meteo on 2026-10-18.
- **Status:** resolved (moot). Reopen if Google Weather is reconsidered.
- **Next action:** none.

## L-006: WeatherKit shared cache

- **Question:** Does a one-hour cache keyed by area and read by many users meet Apple
  Developer Program License Agreement Attachment 8 section 1.6 ("temporary and limited
  basis solely to improve the performance") and avoid section 1.5's "secondary or
  derived database"?
- **Affected:** Ticket 218.
- **Sources** (checked 2026-10-17):
  [Apple Developer Program License Agreement](https://developer.apple.com/support/terms/apple-developer-program-license-agreement/),
  Attachment 8.
- **Current reading:** unclear.
- **Risk level:** none while WeatherKit is not used.
- **Owner decision:** the owner selected Open-Meteo on 2026-10-18.
- **Status:** resolved (moot). Reopen if WeatherKit is reconsidered.
- **Next action:** none.

## L-007: WeatherKit facts in model input

- **Question:** May Cadence send transformed WeatherKit facts to OpenAI as a processor
  under Attachment 8 section 1.2? Does OpenAI's 30-day abuse-log retention count as
  storage by Cadence?
- **Affected:** Tickets 218 and 219.
- **Sources** (checked 2026-10-17): Apple Developer Program License Agreement,
  Attachment 8; [OpenAI data controls](https://platform.openai.com/docs/guides/your-data).
- **Current reading:** probably allowed for transformed data shown to users; sending it
  to a third-party model is not addressed.
- **Risk level:** none while WeatherKit is not used.
- **Owner decision:** the owner selected Open-Meteo on 2026-10-18.
- **Status:** resolved (moot). Reopen if WeatherKit is reconsidered.
- **Next action:** none.

## L-008: Open-Meteo commercial status and upstream licences

- **Question:** Does Cadence count as commercial use under Open-Meteo's terms? Does any
  share-alike duty from upstream data pass to Cadence?
- **Affected:** Tickets 218 and 219; `docs/COSTS.md` weather row.
- **Sources** (checked 2026-10-17):
  - [Open-Meteo terms](https://open-meteo.com/en/terms): the free API is for
    non-commercial use only. Commercial use includes apps "that have subscriptions or
    display advertisements" and "Integrating our service into commercial products".
  - [Open-Meteo licence](https://open-meteo.com/en/licence): API data under CC BY 4.0;
    the UK Met Office source is listed as CC BY-SA.
- **Current reading:** Cadence has no subscription or advertising today, but the
  owner's US$5 per user price goal points to a subscription. The paid API Standard
  plan avoids the question. Open-Meteo offers its API output under CC BY 4.0, which
  suggests no share-alike duty reaches Cadence; the licence page does not say so
  directly.
- **Risk level:** medium on the free tier; low on a paid plan.
- **Owner decision:** the owner selected Open-Meteo on 2026-10-18. On 2026-10-22
  (relayed by the orchestrating agent session) the owner chose the plans: use the free
  Open-Meteo plan for development and testing. The paid API Standard plan is required
  before commercial use.
- **Status:** open until Cadence subscribes to API Standard.
- **Next action:** subscribe to API Standard before commercial use, then record the
  subscription date here and in `docs/COSTS.md`. Ask Open-Meteo about the UK Met Office
  share-alike only if Cadence will rely on that model.

## L-009: OpenWeather share-alike

- **Question:** Would CC BY-SA 4.0 make Daily Brief text an adaptation that must carry
  the same licence?
- **Affected:** Tickets 218 and 219.
- **Sources** (checked 2026-10-17):
  [OpenWeather terms of sale](https://openweather.co.uk/api/files/file/OpenWeather_T%26C_of_sale.pdf):
  products under CC BY-SA 4.0, data and database under ODbL.
- **Current reading:** unclear.
- **Risk level:** none while OpenWeather is not used.
- **Owner decision:** the owner selected Open-Meteo on 2026-10-18.
- **Status:** resolved (moot). Reopen if OpenWeather is reconsidered.
- **Next action:** none.

## L-010: Tomorrow.io contract terms

- **Question:** Would a negotiated order permit a shared cache, commercial use and
  model input, and require naming Tomorrow.io as a third-party beneficiary?
- **Affected:** Ticket 218.
- **Sources** (checked 2026-10-17):
  [Tomorrow.io Subscription Terms](https://www.tomorrow.io/legal/terms-of-service/),
  last updated October 19, 2023.
- **Current reading:** self-serve accounts bar commercial use and storing unaltered
  data.
- **Risk level:** none while Tomorrow.io is not used.
- **Owner decision:** the owner selected Open-Meteo on 2026-10-18.
- **Status:** resolved (moot). Reopen if Tomorrow.io is reconsidered.
- **Next action:** none.

## L-011: Weather privacy disclosure and attribution

- **Status:** moved to `docs/MESSAGING_CHANGES.md` P-003 on October 22, 2026. P-003 keeps
  the question, sources, reading and next action. Under the owner's October 22 rule it
  does not block development before the pre-launch privacy pass.

## L-012: Google Maps notices in Cadence's terms and privacy content

- **Question:** What must Cadence's terms of service and privacy content say now that
  travel routing uses Google Maps Platform and Cadence stores Google place IDs?
- **Affected:** Tickets 213 and 214 (monthly limit, place-ID storage), Ticket 165
  (travel release acceptance). Files: `components/settings/LegalContent.tsx` (Privacy
  "Travel routing", processors and retention tables; Terms "Travel routing limits"),
  `tests/legal-content.test.tsx`, `docs/qa/travel-release.md`.
- **Sources** (checked 2026-10-18;
  [Maps Platform Terms](https://cloud.google.com/maps-platform/terms), last modified
  August 26, 2026):
  - 3.2.2(a)(i): the application's terms of service will "notify users that the
    Customer Application includes Google Maps features and content" and state that use
    is subject to the Google Maps End User Additional Terms of Service
    (https://maps.google.com/help/terms_maps/) and the Google Privacy Policy
    (https://policies.google.com/privacy).
  - 4.4(a): Google collects request data, including "latitude/longitude coordinates",
    and may use and retain it under the Google Privacy Policy.
  - 4.4(c)(iii): notify users in advance of the types of data collected, and do not
    obtain or cache a user's location without "express, prior, revocable consent".
  - 3.2.2(b): display the attribution Google provides. The Timeline's travel details
    already show "Google Maps" with each estimate.
- **Current reading:** the live terms lacked the 3.2.2(a)(i) notice while hosted routing
  was enabled from September 22, 2026. The live privacy text still says routing is
  disabled and geocodes are not stored. After Ticket 214, Cadence stores place IDs,
  which the Routes and Geocoding policies permit indefinitely (`docs/COSTS.md`). The
  approved draft adds the 3.2.2(a)(i) notice and links, names Google Maps Platform as a
  processor, lists the data sent (including selected Calendar event location text),
  the foreground location reads, place-ID storage, the monthly usage total and
  deletion on turning travel off. Location reads rely on routing consent plus the
  operating system's location permission; either can be revoked.
- **Risk level:** medium until the draft is deployed; low afterwards.
- **Owner decision, 2026-10-18:** "Approved. Keep the LegalContent.tsx draft as is."
  Both pages and the retention table carry the date October 18, 2026, which should
  match the deployment date.
- **Status:** closed October 18, 2026. Production deployment
  `dpl_7ePteYsUBqwQHUfufXVrUJduEDL2` serves the approved notices; live readback passed.
- **Next action:** retain the verified notices with future releases; this entry is resolved. The Privacy statement that Cadence does not send behavior data
  to an AI provider is a separate conflict under Ticket 187, logged as
  `docs/MESSAGING_CHANGES.md` P-005.

## L-013: Google route warnings in the travel display

- **Question:** Do the Maps Platform terms require Cadence to show the route warnings
  Google returns, or may Cadence hide or reword them?
- **Affected:** Tickets 163 and 164. Files:
  `components/timeline/ExternalEventDetails.tsx` (`renderTravelTiming` prints every
  `estimate.warnings` string), `lib/services/travel-provider.ts` (reads up to 10
  `routes[0].warnings`). Plan: `docs/plans/2026-11-04-travel-departure-ux-review.md`.
- **Provider, clause, source and check date:** Google Maps Platform, Routes API. Not
  checked. Ticket 163 lists warnings among the provider obligations without citing a
  clause.
- **Current reading:** none. Logged from the November 4 review, which proposes showing
  only warnings a user can act on.
- **Risk level:** low.
- **Owner decision or risk acceptance:** none yet. Under the 2026-11-04 rule, this entry
  does not hold the copy work.
- **Status:** open.
- **Next action:** read the Routes API policies when convenient and record the clause.

## L-014: Last-known leave time after the five-minute window

- **Question:** May Cadence keep showing a leave time derived from a Google route
  estimate after five minutes, marked as a last estimate, instead of withdrawing it?
- **Affected:** Tickets 163, 164, 170, 214, 267 and 268. Files:
  `lib/services/travel-provider.ts` (`boundedExpiry`, 300 seconds),
  `packages/core/src/services/brief-travel-guidance.ts`,
  `components/timeline/ExternalEventDetails.tsx`, `lib/ui/travel.ts`. Plan:
  `docs/plans/2026-11-04-travel-departure-ux-review.md` (proposals P2 and P4; correction
  C1). Related messaging entry: P-018.
- **Provider, clause, source and check date:** Google Maps Platform general terms and
  Routes Service Specific Terms on caching, as summarized in `docs/COSTS.md` ("caching
  terms"). Not rechecked for this entry.
- **Current reading:** `docs/COSTS.md` calls the five-minute window "a conservative
  reading" and leaves open whether brief in-memory reuse during one viewing counts as
  caching. This also describes shipped behavior, not only a proposal: the drawer and
  dialog already keep the last times in memory after five minutes, with no mark
  (`renderTravelTiming` has no clock or stale input; checked November 4, 2026). Only the
  status line warns. Ticket 268 adds the label and keeps display data in `sessionStorage`
  across a reload, in the browser session only.
- **Kept across a reload (Ticket 268, `cadence:travel-session`):** one account and one local
  date. The route view: leg IDs (hashes), roles, commitment refs (event and Occurrence IDs),
  mode, ready times, provenance revisions (Calendar etags and the settings revision; a device
  origin keeps only its sample time), the Google-derived duration, departure and arrival times,
  provider warning text and attribution, observed and expiry times, segments and collisions,
  the weather summary when weather is on, `behaviorSources` (Occurrence IDs and learned
  durations) and `budget`. Also the refresh record: a source-key digest, trip keys, attempt
  times and the last device-routed time, and one digest per stop of its times, place and
  attendance. No coordinates, place text, event titles or Daily Brief token. Sign-out, account change, travel off, settings change and a new day clear it.
- **Risk level:** medium.
- **Owner decision or risk acceptance:** owner decision D1, November 4, 2026: "Last
  estimate and per-trip refresh" (`docs/DECISIONS.md`). That decides the product
  behavior. It does not answer the terms question. Under the 2026-11-04 rule, this entry
  holds nothing.
- **Status:** open.
- **Next action:** read the caching clauses again when convenient and record the reading.

## L-015: Leave reminder schedule derived from a route estimate

- **Question:** May Cadence store a next check time, derived in part from a Google route
  estimate, with a leave reminder? May a Mac notification keep a time derived from an
  estimate until it fires?
- **Affected:** Tickets 275, 277 and 280. Files: planned hosted reminder record;
  `apps/desktop/src/local-reminder.service.ts`. Plan:
  `docs/plans/2026-11-04-travel-departure-ux-review.md` (proposal P3). Related messaging
  entry: P-016.
- **Provider, clause, source and check date:** Google Maps Platform general terms and
  Routes Service Specific Terms on caching, as summarized in `docs/COSTS.md` ("caching
  terms"). Not rechecked for this entry.
- **Current reading:** none. The hosted record stores no durations, titles, places or
  positions. Its next check time and the Mac's scheduled time still depend on an estimate.
- **Risk level:** medium.
- **Owner decision or risk acceptance:** none on the terms question. Owner decision D3,
  November 4, 2026: "Yes, even with Cadence closed" (`docs/DECISIONS.md`). Under the
  2026-11-04 rule, this entry holds nothing.
- **Status:** open.
- **Next action:** read the caching clauses when convenient and record the reading.

## L-016: Calendar reads with no user session

- **Question:** Do Google's Calendar API terms and user data policy allow a hosted job to
  read a user's Calendar with no user session, for a reminder the user opted into?
- **Affected:** Tickets 276 and 277. Files: `lib/supabase/integration-token.ts`,
  `lib/services/google-calendar.service.ts`, the planned reminder job. Related messaging
  entry: P-017.
- **Provider, clause, source and check date:** Google API Services User Data Policy and
  the OAuth verification record. Not checked.
- **Current reading:** none. Logged from the November 4 plan.
- **Risk level:** medium.
- **Owner decision or risk acceptance:** none on the terms question. Owner decision D3,
  November 4, 2026: "Yes, even with Cadence closed" (`docs/DECISIONS.md`). Under the
  2026-11-04 rule, this entry holds nothing.
- **Status:** open.
- **Next action:** read the policy when convenient and record the clause.

## L-017: ChatGPT plan usage in a paid or hosted app

- **Question:** Does Cadence for Mac stay within OpenAI's ChatGPT plan program once Cadence
  charges for accounts, or because the signed-in Mac brief relies on Cadence's hosted server
  for its context? Would plan usage in the hosted web app need OpenAI's approval?
- **Affected:** Tickets 294–300. Files: the planned Mac connection
  (`apps/desktop/src-tauri`, `apps/desktop/src`) and hosted prepare and complete routes under
  `app/api/advisor/brief`. Decision: `docs/DECISIONS.md`, 2026-11-07, D27.
- **Provider, clause, source and check date:** OpenAI, Sign in with ChatGPT, token sharing
  for open-source apps: "open-source and locally hosted apps" may use a user's ChatGPT plan,
  and "ChatGPT plan usage is available to all open-source partners and selected private
  clients"; a paid or remotely hosted app needs OpenAI's approval first.
  `https://developers.openai.com/siwc/llms-full.txt` and
  `https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt`. Read for the plan on
  November 7, 2026; not rechecked for this entry.
- **Current reading:** Cadence for Mac is MIT-licensed and runs locally, and the model call
  runs on the Mac with tokens kept there, so the first slice fits the program today. The
  hosted web app does not. Once Cadence charges for accounts, the Mac feature may need
  OpenAI's approval too. Whether hosted context preparation makes the Mac app "remotely
  hosted" is unclear.
- **Risk level:** medium.
- **Owner decision or risk acceptance:** none on the terms question. Owner decision D27,
  November 7, 2026: signed-in Mac users first; hosted web plan usage and billing deferred.
  Under the 2026-11-04 rule, this entry holds nothing.
- **Status:** open.
- **Next action:** recheck before any billing ticket. The owner decides when to submit
  OpenAI's interest form (`https://openai.com/form/sign-in-with-chatgpt-interest/`) for plan
  usage in a paid, hosted app; no ticket asks for it now.

## L-018: Sign in with ChatGPT DevKit licence

- **Question:** May Cadence, a product of Identity Scaffolding LLC, use OpenAI's Sign in with
  ChatGPT DevKit code or React components?
- **Affected:** Tickets 295, 297 and 299. Files: the spike script under `scripts/`, the Mac
  connection and the Settings card.
- **Provider, clause, source and check date:** OpenAI, "Sign-in with ChatGPT DevKit
  Noncommercial License",
  `https://github.com/openai/sign-in-with-chatgpt-devkit/blob/main/LICENSE`. Section 2 grants
  rights "solely for Noncommercial Purposes". Section 1 excludes from those purposes a product
  or service run "by or for a business ... whether or not a fee is currently charged". Checked
  November 8, 2026.
- **Current reading:** a noncommercial licence does not fit Cadence. Cadence writes its own
  client from the public docs (`https://developers.openai.com/siwc/llms-full.txt`) and does
  not copy, vendor or depend on DevKit code or components. The public docs themselves are
  read, not copied as code.
- **Risk level:** low, while no DevKit code is used.
- **Owner decision or risk acceptance:** owner decision D27, November 7, 2026, adopts the
  plan that excludes DevKit code. Under the 2026-11-04 rule, this entry holds nothing.
- **Status:** open.
- **Next action:** reviewers of Tickets 295, 297 and 299 confirm no DevKit package, file or
  component is present.

## L-019: OpenAI brand guidelines for the ChatGPT button

- **Question:** Do the "Continue with ChatGPT" button, the ChatGPT name and any OpenAI logo in
  the Mac app's Settings follow OpenAI's brand and UI guidelines?
- **Affected:** Ticket 299. Files: `components/briefing/ChatGptPlanCard.tsx` (the card and
  `ContinueWithChatGptButton`), shown by `apps/desktop/src/settings-screen.tsx`. Related
  messaging entries: P-032, P-045 and P-046.
- **Provider, clause, source and check date:** OpenAI, Sign in with ChatGPT UI and UX
  guidelines and brand guidelines.
  `https://developers.openai.com/siwc/ui-ux-guidelines.md`. Not checked for this entry.
- **Current reading:** none. The guidelines govern the button's wording, shape and logo use.
  Cadence's own marks stay reserved; OpenAI's marks are used only as the guidelines allow.
- **Risk level:** low.
- **Owner decision or risk acceptance:** none.
- **Status:** open.
- **Ticket 299 reading, November 12, 2026:** Ticket 299 read
  `https://developers.openai.com/siwc/ui-ux-guidelines.md` and
  `https://developers.openai.com/siwc/website.md`. The card
  (`components/briefing/ChatGptPlanCard.tsx`) follows these clauses: "Continue with ChatGPT"
  starts sign-in, on the black format, with the `data-oai-siwc-button` attribute; a settings
  card titled "Use your ChatGPT plan" that separates plan usage from the app's own charges;
  "Using ChatGPT plan" with a "Manage usage" link to `https://chatgpt.com/settings/usage`;
  "Manage usage" as the primary action of the usage-limit state; and a one-time "You're
  using your ChatGPT plan" confirmation with "Got it". Gap: every approved button format
  includes the ChatGPT logo, and Cadence has no approved OpenAI asset yet, so the button is
  text-only. The feature is hidden until the owner turns it on.
- **Next action:** add OpenAI's approved ChatGPT logo asset to the button, or confirm a
  text-only button is acceptable, before the owner turns the feature on.

## L-020: Provider marks as connected-source icons

- **Question:** May Cadence show the Microsoft Outlook, Apple iCloud and Hevy marks, and
  the Google Calendar mark, beside each connected source in Settings?
- **Affected:** Tickets 301 and 302. Files: `public/brand/outlook-calendar.svg`, `public/brand/icloud-calendar.png`,
  `public/brand/hevy.png`, `public/brand/connector-icons-source.md`,
  `app/design-system/SettingsRegroupBench.tsx`. Only the development bench uses the
  three new files today. `public/brand/google-calendar.svg` is already in product use.
- **Provider, clause, source and check date:** Microsoft trademark and brand guidelines;
  Apple, "Guidelines for Using Apple Trademarks and Copyrights"
  (https://www.apple.com/legal/intellectual-property/guidelinesfor3rdparties.html); Hevy
  press page (https://www.hevyapp.com/press/); Google brand terms. None read. A search on
  November 10, 2026 returned Apple's line that use of Apple trademarks "may be
  prohibited, unless expressly authorized".
- **Current reading:** none. The files are unchanged provider assets, used only to name
  the source the user connects. Apple's general rule is the most restrictive of the four.
- **Risk level:** low.
- **Owner decision or risk acceptance:** none on the terms question. Owner instruction,
  November 10, 2026: "Yes source official icons", and "we are not concerned with legal
  issues during development, we simply log finding in the legal surface for later
  review".
- **Status:** open.
- **Next action:** read each provider's brand terms before public launch and record the
  clause. Replace a mark with plain text if its terms do not allow this use.
- **Update 2026-11-26:** a draft listing screenshot of the "Cadence day" view shows the
  words "From Hevy" (Ticket 380; `docs/qa/mcp-directory-submission.md`, shot
  `connected-service`). It is text, not a mark, and nothing is published. A public
  directory image is a new place for this question. Hevy's terms were not read.
- **Update 2026-12-24:** the draft set no longer has that shot. No draft listing image names
  a connected service.

## L-021: One Daily Brief choice for every connected source

- **Question:** Do the providers' terms allow one Daily Brief choice to cover every
  connected source, and allow Daily Brief to read Google Calendar through the Timeline
  Calendar connection instead of its own?
- **Affected:** Tickets 306 and 307. Related messaging entry: P-035.
  Today: a separate default-off disclosure per source (Ticket 239,
  `docs/INTEGRATION_PLAYBOOK.md`) and a separate Google Calendar grant for Daily Brief
  (Ticket 187, `docs/DATA_MODEL.md`, "Agent Calendar grant"). Files:
  `components/briefing/DailyBriefSettingsPanel.tsx`,
  `components/settings/GoogleCalendarPanel.tsx`. Related: L-001 and L-016.
- **Provider, clause, source and check date:** Google API Services User Data Policy,
  Limited Use (https://developers.google.com/terms/api-services-user-data-policy);
  Microsoft Graph and Hevy API terms. None read in full. A search on November 10, 2026
  returned Google's rule that an app must "notify users and prompt them to consent" before
  using Google user data "in a new way or for a different purpose than originally
  disclosed".
- **Current reading:** none. Two points need a reading: whether a source connected after
  the choice was made may be sent to the model without a new prompt, and whether the
  Timeline Calendar grant's disclosed purpose covers model input.
- **Risk level:** medium.
- **Owner decision or risk acceptance:** none on the terms question. Owner decision,
  November 10, 2026: "One choice should cover every connected source".
- **Status:** open.
- **Next action:** read the three policies when convenient and record the clauses.
- **Update 2026-11-25:** Google's November 24, 2026 Workspace AI Tools Addendum (effective February 1, 2027) supersedes the single-client Google Calendar assumption for AI features: Daily Brief and Advisor Chat must access Google Calendar through Google's Calendar MCP server (`calendarmcp.googleapis.com`) using the separate agent-classified OAuth client (`cadence-calendar-agent-prod`), and anti-circumvention terms prohibit disguising AI traffic behind `cadence-calendar-498717`. See **L-027** and `docs/DECISIONS.md` (2026-11-25). Outlook, iCloud, and Hevy remain covered by the single-choice model.

## L-022: Storing a reverse-geocoded address as Home

- **Question:** Do Google Maps Platform terms allow Cadence to store, as the user's Home
  text, an address that Google's reverse geocoding returned, once the user saves it?
- **Affected:** Ticket 308. Related messaging entry: P-036. Files:
  `lib/services/travel-home-lookup.service.ts`, `lib/services/travel-provider.ts`
  (`reverseGeocodeGooglePosition`), `components/settings/HomeCurrentLocation.tsx`.
  The device position is used for the one request and never stored; the returned
  address fills the Home field, and the user may edit it before it saves.
- **Provider, clause, source and check date:** Google Maps Platform Terms of Service and
  Service Specific Terms (Geocoding API caching and storage rules). Not read; logged on
  November 10, 2026 during Ticket 308.
- **Current reading:** none. The point to read is whether user-saved text that began as
  a geocoding result counts as stored Google Maps Content.
- **Risk level:** low to medium.
- **Owner decision or risk acceptance:** none.
- **Status:** open.
- **Next action:** read the caching and storage clauses when convenient and record them.

## L-023: Hevy terms for background reads and stored workout data

- **Question:** Do Hevy's terms allow Cadence to read a user's Hevy account on a schedule
  with that user's API key, to store workout times and digests of routine identifiers, and
  to name Hevy in the product and in marketing?
- **Affected:** Tickets 310, 311, 315, 321, 323 (decision D28) and Tickets 352–353 (2026-11-24).
  Files: `lib/services/hevy-provider.ts`, `lib/services/connector-completion.service.ts`,
  `lib/services/connector-completion-job.service.ts`, `lib/services/recorded-activity-sync.service.ts`.
  Related messaging entries: P-039, P-041, P-042, and P-087.
- **Provider, clause, source and check date:** Hevy.
  - Public API document, `https://api.hevyapp.com/docs/swagger-ui-init.js`, read
    2026-11-10: "we make no guarantees that we won't completely change the structure or
    abandon the project entirely so use it at your own risk". It lists 14 paths, none a
    webhook, and states no rate limit and no rule about stored data.
  - `docs/INTEGRATION_PLAYBOOK.md` (research dated 2026-10-18) records that Hevy asks
    hourly or daily pollers to avoid the top of the hour.
  - Terms and Conditions of Hevy, `https://www.hevyapp.com/legal/terms-and-conditions/`,
    effective 23 June 2019 (page modified 2026-07-27), read 2026-11-11. No clause on the API,
    automated access, bots or third-party apps. Intellectual Property: "Except for a single
    copy made for personal use only, you may not copy, reproduce" content "from this
    Application" without written permission. Hevy publishes no separate developer terms.
- **Current reading:** neither document forbids scheduled reads with the user's own key.
  The copying clause addresses Hevy's content; Cadence stores only the user's own workout
  times and routine digests, at the user's direction. The API promises no stability. The planned job
  makes about 5 reads per linked account per day (estimated) and runs off the top of the
  hour.
- **Risk level:** low.
- **Owner decision or risk acceptance:** none.
- **Status:** open.
- **Next action:** recheck the terms and API document before a public listing that names
  Hevy. Ticket 311 recorded the reading on 2026-11-11.

## L-024: Apple's rules for Sign in with Apple

- **Question:** What do Apple's rules require of Cadence when it offers Sign in with Apple
  on the web, and later in an iPhone app or a Mac App Store build that offers Google
  sign-in?
- **Affected:** Tickets 333, 336 and 337 (decision D31). Files:
  `app/(auth)/login/SignInMethods.tsx`, `app/globals.css` (`.apple-sign-in-action`), and
  later `apps/desktop/src/account/account-panel.tsx`. Related messaging entries: P-051
  and P-053.
- **Provider, clause, source and check date:** Apple.
  - Human Interface Guidelines, "Sign in with Apple",
    `https://developer.apple.com/design/human-interface-guidelines/sign-in-with-apple`,
    read 2026-11-13 by Ticket 333. Clauses relied on:
    - "Make a Sign in with Apple button no smaller than other sign-in buttons, and avoid
      making people scroll to see the button."
    - Custom buttons: "Use only Sign in with Apple, Sign up with Apple, or Continue with
      Apple"; buttons with logo and text "are always rectangular"; "Within a button, both
      items must be either black or white"; the background "needs to remain black or
      white"; the title font, weight and size, the corner radius and the bezel may change.
    - Black style: "Use this style on white or light-color backgrounds"; minimum
      140 pt wide, 30 pt tall, margin 1/10 of the height.
    - The title is 43% of the button's height ("the button's height would be 233% of the
      title's font size").
    - Logo: "Use only the logo artwork downloaded from Apple Design Resources; never
      create a custom Apple logo"; "Match the height of the logo file to the height of
      the button. Don't crop the logo file. Don't add vertical padding."
    - "Avoid asking for a personal email address when people supply a private relay
      address" and "Make sure that people can view their private relay address".
    - "Don't ask people to supply a password."
  - "Configuring your environment for Sign in with Apple",
    `https://developer.apple.com/documentation/signinwithapple/configuring-your-environment-for-sign-in-with-apple`,
    read 2026-11-13: register outbound email domains or addresses as email sources for
    the Private Email Relay Service; "You must authenticate all registered domains with
    the Sender Policy Framework (SPF), the DomainKeys Identified Mail (DKIM) protocol, or
    both"; organizations may register up to 100 sources.
  - Apple Design Resources licence (`Logo-Sign-in-with-Apple.dmg`, "LICENSE AGREEMENT
    FOR APPLE DESIGN RESOURCES", LM1006), read 2026-11-13: the resources are licensed
    "solely for creating mock-ups of user interfaces" and "You may not embed the Apple
    Design Resources in any software programs or other products."
  - App Store Review Guidelines, 4.8 (Login Services): not reread for this entry.
- **Current reading:** the web button follows the custom-button rules: Apple's black
  style on Cadence's light page, white logo and title, rectangular, 44 px tall (the
  height of the other sign-in actions), at least 140 px wide, a 19 px title, the "Left
  aligned, Medium" logo file at the button's full height. Users can see the relay address
  in Settings → Profile, and Cadence asks for no other address. The web app and the
  directly distributed Mac app are not App Store apps, so 4.8 does not bind them today; it
  will bind the iPhone app and the Mac App Store listing (D30.5), which need native Sign
  in with Apple under their own ticket.
  **Suspected licence conflict:** the HIG tells developers to use the downloadable logo
  in custom buttons, while the licence that ships with that download limits it to
  mock-ups and forbids embedding it in products. Cadence embeds the glyph from that file
  (`AppleLogo` in `SignInMethods.tsx`). Apple's own web button (Sign in with Apple JS, or
  the button image service) would avoid the question but loads Apple's script or images
  on Login. Not a legal opinion.
- **Risk level:** low.
- **Owner decision or risk acceptance:** owner decision D31, November 13, 2026, adds Apple
  sign-in on the web and the Mac. On November 13, 2026 the owner chose to keep the
  embedded glyph (Owner blockers row 9, recorded by the Apple enablement agent before
  `CADENCE_SIGN_IN_APPLE` went on at 21:36Z).
- **Status:** owner decided: keep the glyph.
- **Next action:** none for the web. A mobile or Mac App Store ticket rereads guideline
  4.8 and this entry.

- **Update 2026-11-14:** the owner chose to style Continue with Apple like the other sign-in actions (text action, Apple glyph, no black fill; `.apple-sign-in-action` removed). This departs from Apple's custom-button rules quoted above. Recheck before Apple review or an App Store listing; the work continues meanwhile.

## L-025: Apple token revocation when an account is deleted

- **Question:** Must Cadence revoke a person's Sign in with Apple tokens when that person
  deletes their Cadence account?
- **Affected:** Ticket 333 (decision D31). Files: `lib/services/account.service.ts`,
  `lib/services/apple-sign-in.service.ts`, `app/auth/callback/route.ts`, migration
  `20261113180000_apple_sign_in_tokens.sql`. Related messaging entry: P-053.
- **Provider, clause, source and check date:** Apple.
  - Sign in with Apple REST API, "Token revocation",
    `https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens`,
    read 2026-11-13 by Ticket 333: "Invalidate the tokens and associated user
    authorizations for a user when they are no longer associated with your app." "In
    order to revoke authorization for a user, you must obtain a valid refresh token or
    access token." `POST https://appleid.apple.com/auth/revoke` with `client_id`,
    `client_secret`, `token` and `token_type_hint`; 200 when revoked "or if the token
    value was previously invalidated".
  - App Store Review Guidelines, 5.1.1(v), and Apple's account-deletion guidance for apps
    that use Sign in with Apple: not reread for this entry.
- **Current reading:** Supabase Auth hands Apple's refresh token to the sign-in callback
  once (`provider_refresh_token`) and does not keep it, so revocation is not possible
  without storing it. Ticket 333 chose sealed storage over logging the gap: the callback
  seals the refresh token with the connector key into
  `cadence_calendar_private.apple_sign_in_tokens` (service role only, no raw Apple ID), and
  account deletion reads it before deleting the Auth user and revokes after. The rule is
  written for App Store apps; Cadence's web app is not one, but the intended iPhone app
  and Mac App Store listing (D30.5) will be. Remaining gaps:
  - Not verified against Apple that Supabase passes `provider_refresh_token` for Apple
    (the local check used a stub). If it does not, revocation cannot happen and this
    entry must say so (step 11 of `docs/qa/2026-11-13-ticket-333-apple-hosted-changes.md`).
  - A revocation that fails (an expired client secret, an Apple outage) is reported but
    not retried, because the token is deleted with the account. The person can remove
    Cadence at account.apple.com.
  - Removing the Apple method from an account without deleting it (Ticket 334) should
    also revoke and delete the kept token.
- **Risk level:** low.
- **Owner decision or risk acceptance:** none.
- **Status:** open. Ticket 404 (December 10, 2026) added the hosted deletion API a native
  app needs (`POST /api/account/delete`, typed `DELETE`, sign-in within 15 minutes): it
  revokes the kept token, or exchanges a fresh authorization code from a native client when
  none is kept, and reports the Apple outcome to the client. It also added the
  server-to-server notification endpoint (off until configured). Its follow-up migration
  forgets the kept token on `consent-revoked` or `account-delete`, once per notification;
  it awaits the owner's approval to push to the hosted database. Ticket 334
  already revokes when the Apple method is removed.
- **Next action:** Ticket 337's production run confirms the refresh token and a 200 from
  Apple on deletion, then this entry can close. Before an iPhone release: set the native
  client secret, register the notification URL with Apple, and push the notification
  migration to the hosted database.

## L-026: Google Calendar Limited Use for derived daily busy-load rollups and past live drill-down

- **Question:** Does persisting a derived per-day numeric busy-load rollup (`daily_calendar_load`)
  until disconnect/delete and allowing Chat to live-read bounded past date spans (≤31 days) stay
  within Google API Services User Data Policy (Limited Use) and Microsoft/Apple calendar terms?
- **Affected:** Tickets 354–355 (decision 2026-11-24). Files:
  `packages/core/src/resolvers/calendar-load.resolver.ts`,
  `lib/services/daily-calendar-load.service.ts`, `lib/services/chat/chat-executor.ts`. Related
  messaging entries: `P-088`, `P-089`.
- **Provider, clause, source and check date:** Google API Services User Data Policy (Limited
  Use), Microsoft Graph API terms, Apple iCloud terms; reviewed 2026-11-24.
- **Current reading:** `daily_calendar_load` persists only numeric per-day aggregates
  (`busy_minutes`, `event_count`, `earliest_start_minute`, `latest_end_minute`,
  `has_all_day_busy`) used exclusively for user-facing behavioral context in Daily Brief and
  Chat; zero titles, descriptions, locations, attendees, or raw events are persisted, and rows
  are hard-deleted on disconnect, calendar-selection change, or account deletion. Past live
  drill-downs in Chat read only when the user asks, are bounded to ≤31 days per call, keep
  fields to title/times/calendar/location/busy, and discard raw events after the turn. No
  calendar data is used to train generalized AI/ML models or shared with third parties beyond
  the user-requested AI turn.
- **Risk level:** low.
- **Owner decision or risk acceptance:** approved 2026-11-24 (`docs/DECISIONS.md`).
  **Reconciled 2026-11-25 (with L-027):** for **Google Calendar only**, persisted
  `daily_calendar_load` rows are now populated strictly from AI MCP reads (no Timeline REST
  write-through or Timeline-save backfill), capped at **≤30 days** (to satisfy Addendum
  §2(b) on derived findings), and hard-deleted atomically on AI disconnect/revocation.
  Chat's `list_calendar_load` computes missing >30-day Google spans ephemerally in memory via
  Calendar MCP and discards them immediately after the turn (never persisted). Outlook and
  iCloud keep full 366-day rollups unchanged.
- **Status:** open.
- **Next action:** include `daily_calendar_load`, the Google ≤30-day cap, ephemeral >30-day
  MCP lookbacks, and opted-in longitudinal reviews in the Google OAuth verification narrative
  (Ticket 245) and pre-launch Privacy pass (Ticket 246).

## L-027: Google Workspace AI Tools Addendum, mandatory Calendar MCP, and derived-data retention

- **Question:** What do Google's November 24, 2026 Workspace AI Tools Addendum (effective
  February 1, 2027) and updated User Data Policy require for Cadence's AI features and
  intermediate data paths that read or store Google Calendar data (Daily Brief, Advisor Chat,
  `daily_calendar_load`, Travel signed tokens into Daily Brief, client-relayed `calendarBusy`,
  and `.local/briefing-bench/`)?
- **Affected:** Tickets 187, 245, 246, 307, 354, 355; Advisor Plan Phases 3 & 5. Files:
  `lib/services/google-calendar.service.ts`, `lib/services/google-calendar-oauth.ts`,
  `lib/services/google-calendar-provider.ts`, `lib/services/google-calendar-mcp-provider.ts`,
  `lib/services/model-armor.service.ts`, `lib/services/advisor-day-context.service.ts`,
  `lib/services/daily-brief.service.ts`, `lib/services/daily-brief-agent-run.ts`,
  `lib/services/brief-moves.service.ts`, `lib/services/brief-opportunities.service.ts`,
  `lib/services/briefing-account-context.service.ts`, `lib/services/chat/chat-executor.ts`,
  `lib/services/chat/chat-turn.ts`, `lib/db/chat.repo.ts`,
  `lib/services/travel-calendar-sources.ts`, `lib/services/travel-conclusions-token.ts`,
  `lib/services/travel-times-token.ts`, `lib/services/daily-calendar-load.service.ts`,
  `lib/services/day-load.service.ts`, `lib/services/briefing-workbench.service.ts`,
  `lib/services/briefing-history.service.ts`, `lib/services/briefing-sequence.service.ts`.
  Related: L-001, L-016, L-021, L-026, P-010, P-035, P-060, P-065, P-066, P-088, P-089, P-090.
  Plan: `docs/plans/2026-11-25-google-workspace-mcp-migration.md`.
- **Provider, clause, source and check date:** Google Workspace / Google Cloud, checked
  2026-11-24 to 2026-11-25 from primary pages and Google's November 24, 2026 notice naming
  `cadence-calendar-498717`, `cadence-calendar-agent-prod`, and `cadence-qa-498717`:
  - **Workspace AI Tools Addendum** (`https://workspace.google.com/terms/ai-tools/`, last
    modified 2026-11-24, effective 2027-02-01):
    - `"GWS Access Tool"`: *"any AI Agent, AI Harness, software, application, AI model, service
      employing an AI model, or other tool that can be used to obtain or access user data via a
      GWS Access Point."*
    - `"Google Technical Information"`: *"information related to the GWS Service(s) obtained or
      derived from access to or interaction with the GWS Access Point(s) (including vector
      embeddings, memory indexes, user profiles, organizational graphs, and findings) or from
      failure patterns established from calls to GWS Access Points. **Google Technical
      Information does not include any user data.**"*
    - **Section 1 (MCP mandate & anti-circumvention):** *"The GWS Access Tool must use a
      Google MCP where the GWS Access Tool is or is driven by an AI Agent, an AI Harness or an
      AI model or service employing an AI model. You may not obfuscate or otherwise allow any
      GWS Access Tool to avoid classification as a GWS Access Tool or to circumvent this
      requirement to use a Google MCP."*
    - **Section 2(a) & 2(c):** Do not store user data in a manner prohibited by GWS API Policies
      or process user data or Google Technical Information *"for any purpose other than to
      fulfill active, user-authorized tasks."*
    - **Section 2(b):** Do not *"Store any Google Technical Information for more than 30 days."*
      *(Applies to Google Technical Information, not user data.)*
    - **Section 2(d):** Do not *"Retain any user data obtained via GWS Access Tools or any
      Google Technical Information after you have disconnected the GWS Access Tool or revoked
      its access to the GWS Access Point(s)."*
    - **Section 2(f):** Do not *"Use any user data or Google Technical Information for model
      training, fine-tuning, evaluation dataset building, or model distillation."*
    - **Section 3:** Google may *"immediately"* restrict/remove access or suspend/terminate
      access if it reasonably believes §2(a)–(g) were violated.
  - **Usage tiers and quotas** (`https://developers.google.com/workspace/guides/quota-usage-tiers`,
    updated 2026-11-24): technical enforcement begins February 1, 2027; Google may audit
    adherence to user data policies.
  - **Configure Google Workspace MCP servers & security**
    (`https://developers.google.com/workspace/guides/configure-mcp-servers`,
    `https://developers.google.com/workspace/guides/configure-mcp-security`, updated
    2026-11-24): user-delegated OAuth clients calling MCP must have *"Use this client for an
    AI-powered agent"* checked; developers *"must screen prompts and responses for malicious
    content or prompt injection attacks"* via Google Model Armor or a documented in-app
    solution that users accept.
  - **Google Workspace User Data and Developer Policy**
    (`https://developers.google.com/workspace/workspace-api-user-data-developer-policy`,
    updated 2026-09-03, checked 2026-11-24): requires prompt-injection protection; Calendar
    scopes remain Sensitive (standard OAuth verification, no CASA audit).
- **Current reading:**
  1. **Four REST-to-AI paths hit Section 1:** All four paths feeding REST-read Google
     Calendar data (`cadence-calendar-498717`) into AI must be migrated or severed before
     February 1, 2027: (a) direct Daily Brief and Chat reads (`getCalendarEventsForAdvisor`),
     (b) `daily_calendar_load` rollups written from Timeline REST reads and read by Chat,
     (c) Travel signed conclusions and travel-times tokens passed into Daily Brief, and
     (d) client-relayed Timeline `calendarBusy` intervals accepted by Brief move/opportunity
     endpoints. Latent `day_loads` (`lib/services/day-load.service.ts`) is fenced as well.
     Non-AI Timeline display, Travel display, and Leave Reminders stay on REST.
  2. **Important legal distinction (§2(b) vs. §2(a)/§2(d)):** §2(b)'s 30-day cap applies to
     **Google Technical Information** (derived findings/profiles/summaries: Google
     `daily_calendar_load`, `chat_conversations.summary`, `agent_run_contents`, and opted-in
     longitudinal review outputs). **User data** is governed by §2(a) (active, user-authorized
     tasks) and §2(d) (atomic hard-delete on disconnect/revocation across `chat_*`,
     `daily_brief_days`, `move_proposals`, `opportunity_proposals`, `agent_run_contents`,
     Google `daily_calendar_load`, and longitudinal review rows).
  3. **Workbench eval gap (§2(f)):** The two stale Oct 16 and Oct 23 live Google Calendar
     captures under `.local/briefing-bench/` were deleted on November 25, 2026; all live
     Google Calendar capture/replay paths are blocked in code while synthetic fixtures remain.
  4. **Prompt-injection screening & immediate Chat writes:** Google Cloud Model Armor
     (`INSPECT_AND_BLOCK`, Cloud Logging OFF) on `cadence-calendar-agent-prod` plus Cadence's
     in-app sanitization/framing satisfy Google's MCP security rule. Immediate single-record
     Chat writes with Undo (`lib/services/chat/chat-turn.ts`, T12) stay enabled; a
     confirmation gate on Calendar-informed Chat writes is tracked as a deferred hardening
     item in `docs/FUTURE_UPDATES.md`.
  5. **Hybrid Chat travel UI (`L-001` alignment):** Chat travel tools send only Cadence's
     deterministic fit/conflict conclusions and free windows to the model; structured exact
     travel cards (leave-by time & duration) render directly in the UI from Cadence's server
     data (zero raw Google Maps durations/distances/leave-by times in model input). An
     AI-friendly routing provider investigation is logged in `docs/FUTURE_UPDATES.md`.
- **Risk level:** high after February 1, 2027 without migration; low once migrated onto
  `cadence-calendar-agent-prod` + `calendarmcp.googleapis.com` with atomic disconnect cleanup,
  ≤30-day derived-finding caps, workbench guards, Model Armor screening, and verified scopes.
- **Owner decision or risk acceptance (2026-11-25, Q1–Q8 locked in `docs/DECISIONS.md`):**
  - Migrate all AI Google Calendar reads to `calendarmcp.googleapis.com` (Option B: rebuild AI
    Google-event travel fit from MCP events with provenance-safe short-TTL MCP/Routes caching;
    Feb 1 fallback disables Google Calendar in AI if verification slips).
  - Cap persisted Google `daily_calendar_load` at ≤30 days (MCP-only writes) with ephemeral
    >30-day live MCP lookbacks in Chat and an explicit opted-in, activity-gated weekly/monthly
    longitudinal review (discarding >30-day Google inputs immediately).
  - Delete Calendar-touched Chat conversations atomically on disconnect/revocation only
    (§2(d)), keeping threads until disconnect while capping `chat_conversations.summary` at
    ≤30 days (§2(b)), backfilling Nov 19+ Calendar-touched chats, and deleting local captures.
  - Enable Model Armor (`INSPECT_AND_BLOCK`, Cloud Logging OFF) and keep T12 immediate
    single-record Chat writes with Undo (confirmation gate deferred in `docs/FUTURE_UPDATES.md`).
  - Stay on Standard Tier ($0) with 3,500 req/day alert, 40 req/user/day cap, and graceful
    degradation (never falling back to REST).
- **Status:** open (implementation underway).
- **Next action:** complete Phases 0–4 implementation, bundle Mac `0.1.16`, submit Ticket 245
  data-access verification for `cadence-calendar-agent-prod` by mid-December 2026, and cut
  production over before February 1, 2027.
