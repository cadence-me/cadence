# 01 · Web-to-iPhone Port Map and Standing Rules

> **Status:** Part of the running iOS blueprint (`docs/IOS_PLAN.md`). Not authorized for
> implementation. No iOS code, real ticket or ticket number exists. `docs/PRODUCT_SPEC.md`
> lists the native mobile app under "Out of scope" until the owner activates the track.
>
> **Synced through:** `5229e4e0` (`origin/main`, December 31, 2026).
>
> **Not a source of truth.** Product behavior is owned by `docs/UI_SPEC.md`,
> `docs/USER_FLOWS.md`, `docs/ROUTE_MAP.md`, `interaction-registry.json` and
> `docs/DECISIONS.md`. This file says how each shipped web behavior lands on iPhone. When
> the two disagree, the web docs win and the next `ios-plan-sync` run fixes this file.
> `IOS-` IDs are plan-local step labels, not ticket numbers.

---

## 1. Owner decisions this file implements (2026-11-25)

1. **Mirror mobile web 1:1.** Every screen, navigation path and flow on mobile web
   (390 px) reaches iPhone with the same order, words and outcomes. Nothing is invented
   from scratch. Only the controls change: each web pattern maps to its native SwiftUI
   equivalent (Section 3).
2. **Four primary screens**, matching `docs/ROUTE_MAP.md` and `docs/UI_SPEC.md`, "Primary
   navigation": Timeline (default), Chat, Behaviors, Settings. Login and Onboarding sit in
   front of them. D43 (December 19, 2026) removed the Export & Import screen and its
   planned iOS tab; Export data, Import data and Restore data live in Settings → Account
   and data (Section 9).
3. **Explicit sizing** across three iPhone width tiers and Dynamic Type through AX5
   (Section 4).
4. **Every web feature shipped or decided through `bcc1a5ce`** is mapped (Sections 5–10).
   Features behind a production-off flag on web port behind the same server flag; iPhone
   never turns on a feature that web has off. `CADENCE_ALONGSIDE` is on in Production
   since November 28, 2026.
5. **Standing port rules** let the every-other-day refresh fold routine web changes in
   without asking (Section 12). **Co-development** replaces the refresh once iOS
   activates (Section 13).

Impact summary: web, desktop and marketing are not changed by this file. Future mobile is
this file. Messaging impact: none.

---

## 2. Shared foundations the port relies on

| Concern | iPhone approach | Web or Mac reference |
|---|---|---|
| Domain rules | Same `@cadence/core` resolvers, run in the app's embedded JS runtime (engine choice in `04-accounts-sync-offline.md`). No Swift re-implementation of recurrence, status, timeline grouping, reminders, analytics, export, free-slot, effective-Where or alongside rules. | `packages/core/src/resolvers` |
| Writes | Same operation set the Mac uses through `apps/desktop/src/local-actions.ts`: local SQLite write plus outbox, then sync. Every Occurrence write carries a `commandId` and the state the person saw (Ticket 408). The operations run from the shared `packages/local-runtime/src/occurrence-store.ts`. | `packages/core/src/services/occurrence.service.ts`; `04-accounts-sync-offline.md`, Section 8 |
| Notices | Every notice's words come from `packages/core/src/notices/catalog/*.json` through `noticeText(id)`. Swift never hard-codes notice text. | `components/feedback/Notice.tsx` |
| Avatar | States and gestures come from `packages/core/src/advisor-avatar/catalog.json`; one resolver picks the state. Assets are generated from `assets/advisor-avatar/master.svg`. | `components/advisor/AdvisorAvatar.tsx` |
| Hosted features | AI (Daily Brief, Coach, Chat, AI Notes), connectors, travel routing and place search call the same hosted routes as the Mac, with a Bearer session. | `docs/ROUTE_MAP.md` |
| Ordering and validation | Core sorts titles, category names and places in English collation whatever the phone's language, and BehaviorLog fingerprints match every host (Ticket 401). The Behavior editor validates through `validateBehaviorForm` and shows its messages and limits (title 160, description 1,000, place 500, 6 schedules, 8 times each; Ticket 398). Clock labels and notification text pass a formatter that honors the phone's 12/24-hour setting to `formatClockTimeLabel`. | `packages/core/src/text-order.ts`; `packages/core/src/services/behavior-form-validation.ts`; `packages/core/src/services/schedule.ts` |
| Interaction inventory | Each `interaction-registry.json` intent with mobile status `deferred` becomes `implemented` with an iOS reference at build time. `not_applicable` intents stay so. | `interaction-registry.json`; `npm run interactions:check` |

### 2.1 Design tokens

- `CadenceTokens.swift` is **generated** from `packages/ui/tokens.css` by
  `scripts/generate-ios-tokens.mjs` (Ticket 409; `--out` writes, `--check` fails when the
  file is stale). It is never hand-edited, and no Swift file is committed yet. Its output
  has not been compiled with Swift. The generator keeps the surface scoping in
  `tokens.css` (theme surface, ink, Ash Line, Rust Signal danger, brand blue, the Poline
  magenta `#DA3278` and the status fills) and emits light and dark sRGB values per token.
  `tokens.css` has no dark block today, so dark repeats light.
- Every `font-weight-*` token is 400 in `tokens.css`. The generator keeps that: Cadence
  uses IBM Plex Sans Regular throughout, and emphasis comes from size and position.
- Typography: IBM Plex Sans ships in the app bundle (licence in
  `packages/ui/LICENSE.fonts.txt`) and is applied with
  `Font.custom("IBMPlexSans-Regular", size:relativeTo:)`, so every style scales with
  Dynamic Type. Tabular figures (timer, counts) use `.monospacedDigit()`.
- Square corners on Cadence content stay square. System chrome (tab bar, navigation bar,
  sheets, menus) keeps the system's Liquid Glass shapes; Cadence does not restyle it.
- A token added to `tokens.css` reaches iPhone on the next generator run. The sync rule in
  Section 12 treats it as routine.

### 2.2 Completion chime

- One successful user-initiated change into Completed plays the completion chime once,
  with a light success haptic (`.sensoryFeedback(.success, trigger:)`). Not Completed,
  note saves, refreshes and re-saving an already Completed Occurrence play nothing, as on
  web (`docs/UI_SPEC.md`, "Occurrence card").
- Audio uses an `AVAudioSession` category of `.ambient`, so it mixes with other audio
  and respects the Ring/Silent switch. The haptic still fires when silent.
- **Gate:** the chime file needs a provenance record before it ships. The two untracked
  sound files in the owner's checkout do not qualify (`docs/IOS_PLAN.md`, "Prerequisite
  tracker"; `06-app-store-readiness.md`).

---

## 3. Web pattern to SwiftUI idiom

| Web pattern | iPhone idiom | Notes |
|---|---|---|
| Mobile sticky 96px top bar (menu left, 72px agent avatar centred on the wave line, no logo; Ticket 419) + left drawer with four links | Native `TabView` with four tabs (Timeline, Chat, Behaviors, Settings), Liquid Glass tab bar; each tab root pins a 96 pt top bar (`.safeAreaInset(edge: .top)`) with the 72 pt avatar centred on the wave line | The tab bar replaces the menu button and drawer, so the bar's left side stays empty; no logo in the bar. Tab order matches the drawer order. The tab bar minimizes on scroll (`.tabBarMinimizeBehavior(.onScrollDown)`). The drawer's Sign out moves to Settings → Account and data. |
| Unboxed list rows with native `details` disclosure | `List` with `.listStyle(.plain)`, rows that expand inline (`DisclosureGroup`-style custom row) | No row borders; one quiet divider between rows, as on web. |
| Underlined text actions (Completed, Not Completed, Note) | Same visible underlined text buttons in the row, 44 pt targets; also **swipe actions** (leading: Completed, trailing: Not Completed) and a **context menu** (Completed, Not Completed, Note, Track Time) | Swipe and menu add speed; they never replace the visible actions. |
| Full-page Behavior form | Editor in a **sheet** (`.sheet` with `.presentationDetents([.large])`), Save and Cancel in the toolbar | An unsaved draft asks before dismissal (`.interactiveDismissDisabled` while dirty, with a confirmation). |
| Non-modal bottom preview and centered details dialog (Calendar, travel) | Bottom sheet with `.presentationDetents([.height(…), .medium])` and `.presentationBackgroundInteraction(.enabled)` for the preview; a `.large` sheet for View details | Preview stays non-modal: the Timeline stays scrollable behind it. |
| Needs decision modal | Full-height sheet | Feed-led, close button top right, no global title, as on web. |
| Pull to refresh at the top of Timeline | `.refreshable` with a custom indicator | One pull, one refresh; Cadence and Calendar data reload. The page moves down with the finger and the galloping horse shows in the gap while the reload runs (Ticket 420), in place of the system spinner. |
| Search fields (Calendar list, place search, Behaviors filters) | `.searchable` where a list is filtered; `TextField` with suggestions for place search | |
| `<input type="date">`, `<input type="time">`, presets | `DatePicker` (`.compact` in rows, `.graphical` in date review), time presets as a `Picker` | Time ranges keep the preset labels (Morning, Afternoon, Evening, Night). |
| `<select>` | `Picker` with `.menu` style | Default option keeps "(default)" in its label. |
| Checkbox / toggle that auto-saves | `Toggle` that writes on change | No Save buttons where web has none (Ticket 303). |
| Drag-to-reorder Categories | `List` with `.onMove` and an always-visible drag handle; **Move up / Move down** as VoiceOver custom actions | Announces "Fitness moved to position 2 of 8." through `AccessibilityNotification.Announcement`. |
| Inline confirm line (danger + Cancel) | Same inline line; destructive deletes use `.confirmationDialog` only where web uses a typed confirmation | No new modals. |
| Toasts / status lines | Inline status lines from the notices catalog; polite announcements via `AccessibilityNotification.Announcement` | |
| Share / download links | `ShareLink` and `.fileExporter`; `.fileImporter` for import | iPad compatibility: share popovers anchor to their button. |

---

## 4. Sizing and layout

### 4.1 Width tiers

| Tier | Devices (portrait points) | Layout rule |
|---|---|---|
| **Compact** | iPhone SE (2nd/3rd gen) and mini, ~375 pt | Mobile web at 375 px is the reference. Row: time, title and both status actions on one line; the title truncates before targets shrink. Routine bulk marks move to a second line, right-aligned (web below 576 px). Travel label stacks on two lines. Opportunity sheet uses `.medium` detent. Avatar 72 pt in the top bar; speech pill below the bar with a top tail. |
| **Standard** | iPhone 16/17 and Pro, ~390–402 pt | Mobile web at 390 px is the acceptance width (`docs/UI_SPEC.md` names 390 px). Same structure as Compact with less truncation. |
| **Pro Max / Plus** | ~430–440 pt | Same single-column structure. Extra width goes to title length and to keeping row details on one line; no second column, no side panel. Calendar context keeps its left rail. |

Rules for every tier:

- Respect safe areas; the Needs decision bottom action spans the safe-area width above the
  tab bar.
- Landscape keeps the single column at readable width (`.containerRelativeFrame` capped
  near 600 pt). iPad runs the iPhone layout in v1.0.
- Every interactive target is at least 44 × 44 pt, matching web's 44 px rule.
- No horizontal scroll at any tier, matching web's "no horizontal scroll at 390 px".

### 4.2 Dynamic Type through AX5

- All text uses `relativeTo:` styles; nothing is fixed-size except the decorative horse
  and the day-progress axis.
- Rows that hold several elements on one line wrap them in `ViewThatFits`: first the
  one-line layout, then a stacked layout (title on top, status actions below). At
  accessibility sizes the stacked layout is always used.
- The day-progress axis narrows and drops clock labels into the row at accessibility
  sizes; the current-time dot stays.
- Timer digits, counts and progress ("2/3") use `.monospacedDigit()` so they do not
  reflow each second.
- Test at Default, XL, AX3 and AX5 on Compact and Pro Max in Xcode Previews and snapshot
  tests (`07-build-phases.md`).

### 4.3 VoiceOver and Voice Control

- Each Occurrence row is **one VoiceOver element** (`.accessibilityElement(children:
  .combine)`) that reads time, title and state ("9:00 AM, Take medication, Unresolved").
  Its **custom actions** are Completed, Not Completed, Note, Track Time and, when
  present, Remove and Expand.
- A routine row reads "Morning routine, 9:00 AM, 2 of 3 done" with custom actions
  Completed (all steps), Not Completed (all steps) and Show steps.
- Voice Control names match visible labels exactly ("Tap Completed"). Icon-only controls
  carry `.accessibilityInputLabels` that match their accessible name.
- The timer counter never announces each second. Start, Stop, Reset and errors announce
  once, as on web.
- Reduced Motion: the horse shows its still drawing; Semantic Zoom reveal and banner
  animations turn off.
- Decorative images (wave banner, horse-line image) are hidden from accessibility; the
  speech pill and its dismiss control are semantic.

---

## 5. Login and Onboarding

| Web behavior | iPhone port |
|---|---|
| Google sign-in (Supabase Auth) | `ASWebAuthenticationSession` OAuth flow against Supabase, PKCE, session tokens in Keychain. |
| Apple sign-in (D31, web OAuth) | **Native Sign in with Apple** (`SignInWithAppleButton`) exchanging the identity token with Supabase. Hide My Email relay addresses follow the D31 rules. |
| Email: a link or a 6-digit code, no password | 6-digit code is the primary iPhone path (`.textContentType(.oneTimeCode)` for autofill). The emailed link (`/login/confirm` with a `token_hash`) opens the app through a Universal Link when tapped on the phone (confirmed by D42). The association file exists and is off until activation (Ticket 409). |
| Sign-in required before use | Same: no anonymous mode. After first sign-in, tracking works offline (`04-accounts-sync-offline.md`). |
| A sign-in never reaches an account through an unconfirmed email | Same server rule; no client change. |
| Onboarding: AI features approval (Notes and advisor), timezone, first Behavior, optional first-run setup pop-up | Same steps as a paged flow in a sheet. The dismissible first-run setup pop-up becomes a dismissible card above the Timeline feed that does not push the feed down. Notification permission is **not** asked during onboarding; it is asked once in context after the first Behavior exists (`02-iphone-native.md`). |
| Timezone default America/New_York | Default to the device's `TimeZone.current` suggestion, with America/New_York as the fallback the docs name; the person confirms. |

---

## 6. Timeline (tab 1, default)

### 6.1 Layout and day structure

- **Day-progress layout** (Tickets 133–136): one vertical axis left of the ledger,
  item-only clock labels, one brand-blue current-time dot updated once per visible minute
  and paused when the app is inactive. Calendar context stays left of the axis, the
  ledger stays right. No visible page title; the decorative horse-line image and wave
  banner sit above the feed.
- **Current day first**, then the next 7 days, then **Show more days** that preserves
  scroll position (`ScrollViewReader` anchored to the first newly shown day).
- Same-Behavior multi-time days group as a stack; each time is its own row; no partial
  progress fill or "1 of 2" label.
- Empty day: "No behaviors on this day".
- **Pull to refresh** with `.refreshable`; the page moves with the finger and shows the
  galloping horse while the reload runs (Ticket 420); success feedback only after
  successful reads; partial failure is reported and data kept.

### 6.2 Occurrence rows and statuses

- Collapsed row: scheduled time (or preset label such as Morning), title, and either the
  Completed / Not Completed actions (Unresolved) or the status label (Completed in full
  blue, Not Completed in the red accent). Never "missed" or failure language.
- Expanded row (tap outside the actions): description, category, schedule, **Where**
  with **Change** (opens that Behavior's Where field in the Behavior editor, a
  sub-behavior's own field included; Ticket 441, `INT-TRAVEL-011`), Track Time, Note,
  change-status option. The open row holds the hover-blue background. No
  confirmation before a status change.
- **Re-tap guard (Ticket 446, P-116):** after a mark made with the row's own Completed or
  Not Completed button is saved, the status label replaces the buttons. For 3 seconds a
  tap on the area those buttons held leaves the row closed, so a second tap does not put
  Change status (with Unmark) under the finger; the title and the rest of the row open it
  at once, and so do VoiceOver activation and a hardware keyboard. Shared rule
  `isRetapOnReplacedStatusActions` with `STATUS_RETAP_GUARD_MS` in
  `timeline-optimistic-status.resolver.ts`; SwiftUI keeps the buttons' frame from the
  mark (`onGeometryChange`) and applies the same window. Swipe actions and the context
  menu are unaffected. Routine rows are unchanged.
- **Needs decision:** a fixed bottom action spanning the safe-area width, showing the
  count of prior unresolved Occurrences in the reserved fixed-action treatment. It opens
  a full-height sheet grouped by local day ("2 left to decide" / "None left to decide").
  Rows resolved today stay in their original day group until local midnight, derived from
  `status_marked_at`.
- **Mark details** (`INT-TIMELINE-018`, `components/timeline/OccurrenceMarkDetails.tsx`;
  thresholds `MARK_DETAIL_PROMPTS` in `status.resolver.ts`, rows MRK-01 and MRK-02).
  Right after a Completed mark, one quiet line next to the title:
  - **Late** (120+ minutes after the set time, or after a range ends): **Done at** {set
    time} · **Just now** · **Other time**; a range reads "Done earlier? Just now · Other
    time".
  - **Early** (60+ minutes before the set time, or before a range starts, since
    `2ed46141`): "Done early? **Just now** · **Other time**".
  - **Just now** now writes a confirmed `done_at` event at the tap time (it no longer
    only closes the line). **Other time** is an inline time picker with **Save**. Saves
    show `timeline.done-at-saved` ("Saved as done at {time}."). A time after the tap or
    before the item's day, or a change from another device, shows Not changed.
  - After Not Completed: "Why?" with No time · Forgot · Low energy · Away · Chose not
    to; one tap saves.
  - Works offline: the Mac writes it locally (`recordLocalDoneAt`, `"just_now"` accepted)
    and the iPhone uses the same command.

### 6.3 Notes

- **Collapsed one-line closure** (2026-11-25): "Add note" or "Note" + one-line preview;
  "Add day note" or "Day note" + preview under each day's date.
- Opening shows the shared editor with no duplicate label. **Auto-save** after ~750 ms of
  no typing, immediately on a shortcut chip tap, and on focus loss without collapsing.
  **Done** (toolbar button above the keyboard, plus Return-with-modifier on hardware
  keyboards) flushes and collapses with a quiet "Saved" that fades after ~2.5 s, leaving
  the parent row open. "Saving..." and "Saved" sit inline beside **Done** in italic
  Readable Ash, on Occurrence, day, Period and archive notes; errors stay upright Rust
  Signal on their own line below the actions (Ticket 421).
- A conflict (`expected_note` compare-and-set) or error keeps the draft and offers **Try
  again**.
- **Note shortcut chips** inline above the field: accepted and proposed shortcuts ranked
  by frequency and recency, at most 5, each with an inline × dismiss. Deterministic
  matching uses full history with a floor of 2 distinct Occurrences or day notes. AI
  pattern chips appear only when Settings → AI features → Notes is on. No shortcut
  management screen in Settings or Behavior settings.
- Day notes now reach the Daily Brief model (D35, Ticket 367). This is a hosted change;
  the app sends nothing new.

### 6.3a Periods (D35, Tickets 368–373)

A Period labels a range of local dates for the whole account ("Sick", November 3–9). It
is annotation only: it never changes a status, adherence, a reminder or a schedule, and
no copy makes it read as a pause. Reference: `components/periods/PeriodControl.tsx`.

- **Chips.** Under the date of every Timeline day a Period covers, Needs decision day
  sections included, each Period shows as a small square chip with its label. A chip is
  a `Button` with the accessible name "Edit period {label}, {dates}". Tapping it opens
  that Period's editor inline under the chips; tapping again closes it.
- **Add period.** Only today's header has the quiet "Add period" disclosure, beside "Add
  day note". An open disclosure takes the full width.
- **Editor (inline, no sheet).** Label is a `TextField` with the person's past labels as
  suggestions (web `datalist`). First day and Last day are two `.compact` `DatePicker`s
  side by side on Standard and Pro Max widths and stacked on Compact and at accessibility
  sizes. An empty Last day reads "Still going. Set a last day when it ends."; a set one
  has **Clear**, and its picker starts at the First day. Note is the shared note editor
  with its own chips for lines that repeat across Period notes (derived on read, not
  stored or dismissable; off with the account's Note shortcuts switch).
- **Saving.** An existing Period's note auto-saves like an Occurrence note; **Save**
  stores label and days, **Close** closes. A new Period sends all four fields on
  **Save**; its second action is **Cancel**. **End today** shows only when the Period
  resolver allows it. **Remove** swaps in place to "Remove this period" and **Keep**; no
  `.confirmationDialog`, no undo wording.
- **Outcomes.** "Period saved.", "Period ended today." and "Period removed." as notices
  beside the control; a rule break shows the resolver's sentence and keeps the draft; a
  stale write shows `period.conflict` and reloads the latest version.
- Offline: Periods follow the sync shape Ticket 374 defined for the Mac (account sync
  kind `period` at contract 12, SQLite `0031_periods.sql`; Mac 0.1.19, November 28,
  2026). See `04-accounts-sync-offline.md`, Section 2.1.

### 6.4 Time tracking and durations

- **Track Time** in expanded rows for today's Occurrences and visible Needs decision
  rows: idle → running (static "Track time" label, `HH:MM:SS` counter via
  `Text(timerInterval:)`, **Stop**, **Reset tracked time**) → stopped total with **Track
  Time** and **Reset tracked time**. Reset has no confirmation.
- **Completed auto-stops a running timer** (Ticket 351), including routine bulk marks and
  marks from Siri, widgets, notifications and Live Activities. Not Completed and
  Unresolved leave it running. Stopping a timer never changes status.
- Starting a timer also starts the **Active Timer Live Activity** (`02-iphone-native.md`).
- **One duration line** in expanded rows (D34, Ticket 366): "Intended: 30m" with
  **Change**; "Usually 5m · Based on 2 tracked completions" or "About 20m · Estimated
  from description" with **Set intended duration**; from 3 tracked completions "Usually
  22m · Based on 10 tracked completions · Intended 30m" with no action. The tracked figure
  is the median of the 10 most recent tracked completions, from the shared resolver.
  Since D45 (Ticket 387, December 25, 2026) the coach `session_length` tip reads the same
  window (10 most recent tracked completions before today, floor of 3, TIP-03's 0.8 and
  1.2 ratios), so the coach tip and this line never disagree; a Behavior shorter than
  intended gets no tip. Shared core, no iPhone rule.
  Possible-overlap cues stay separate from running timers and from status.

### 6.5 Places and travel

- **Completion place labels** (Ticket 216): silent labels on completion, Where
  suggestions with Review Where / Dismiss, marker prompt with I'm here / Not now, all from
  the same resolvers. Device position is read only while the app is in use.
- **Learned travel habits** (Ticket 217): get-ready and arrive-early sentences with inline
  `Picker`s; "Travel by" per trip; the once-a-day "Your leave time for {title} was:" Too
  early / About right / Too late / Not now question.
- **Travel advisory** (Tickets 263–285): the next-departure line at the top of the
  Timeline with its **Refresh travel** action; one magenta span from leave time to arrival
  and one leader with its label ("Leave 9:35", two stacked lines on phones; "Home {time}"
  for the return); "Leave now", "May arrive late", "Arrive about", "Home about", "Head
  home now" states; place-step sentences whose first words act ("Add a place for
  Dentist"); "Turn on Travel estimates in Settings…" with Not now; tomorrow's first trip
  once today has none; per-trip **Change for this trip** and remembered places. A trip to
  a Behavior whose Where is Home says **Head home** and the rail shows Home, keeping the
  scheduled stop, routing and leave time (Ticket 441). Only the
  next trip gets the span without inspection. The leader and label are decorative and not
  accessibility elements; the line is the accessible text, announced only on the changes
  web announces.
- **Refresh rules** (Ticket 440, shared hook and `travel-refresh-policy.ts`): **Refresh
  travel** sends `manualRefresh: true` for one whole day and gets fresh routes, even when
  an automatic check could reuse an estimate (reuse needs the same exact arrival or
  departure target). A failed manual check keeps the next scheduled check. A tap during
  tomorrow's lookup waits for its budget result, and a monthly limit on either day pauses
  both until renewal. Changing tomorrow's first destination withdraws its estimate at
  once. Losing location permission discards device-origin routes and falls back to saved
  places. Signed travel times stay in memory; only the display is kept. A Behavior range
  ending at or before its start (an evening range ending at midnight) ends on the next
  local date (Ticket 438, shared `departure-stops`).
- **Calendar context** (Google, Outlook, iCloud; read-only): markers with stems, all-day
  "All day: {title} +N more" with Restore, bottom preview with View details, magenta
  hover span becomes a **tap** span on iPhone. Directions open **Apple Maps**
  (`MKMapItem.openMaps` or `maps://`), as web does on Apple devices.

### 6.6 Connector completion (D28)

- A Completed row written from Hevy shows its connector label ("Completed from Hevy" in
  catalog words) and can be changed like any status; after a manual change nothing from
  the connector completes that Occurrence again.
- No "Recorded activity · Hevy" header or empty state above the Timeline (2026-11-24).
  Manual workout counting on rows stays.

### 6.7 Routines and Semantic Zoom (Tickets 349 and 391)

- **One child in a slot** (Ticket 391): the row shows the child's title and "Part of
  [parent]" in both zoom layers. Its own Completed / Not Completed mark only that
  Occurrence. On Compact and Standard widths the controls sit below the title.
- **Two or more children in a slot:** the progress counts all of today's children in the
  slot, marked ones included. An empty parent generates no Occurrences and no reminders,
  so it has no row.
- A slot with two or more children is one parent row: disclosure, title, slot time, derived state ("2/3",
  or Completed / Not Completed fill) and bulk **Completed** / **Not Completed** on today
  and Needs decision; none on future days. On Compact and Standard widths the bulk marks
  sit on a second, right-aligned line.
- Opening lists steps as normal Occurrence rows with their own actions, notes, timers and
  connector labels.
- **Semantic Zoom:** layer 1 **Routines**, layer 2 **All steps**. A segmented
  **Routines / All steps** control above the first day appears only when a routine is
  visible. A **pinch** (`MagnifyGesture`) past a threshold switches once per gesture;
  scrolling never switches. Opening one routine overrides the layer until the layer
  changes. Reduced Motion turns off the reveal. The control is the accessible path; pinch
  is never the only way.

### 6.8 Opportunity Basket

- "Opportunity (n)" text action under today's date opens a bottom sheet (Compact:
  `.medium`; others: fitted height up to ~55 % of the screen), non-modal.
- Each item: title, "{length} min · {Where}", "On today" when present; **Add to today**
  (Exact time default at the suggested time, or Time window: Morning / Afternoon /
  Evening / Night / Custom From–To; Add posts once) and **Done now** (adds at the current
  minute and marks Completed; each tap is a new client id).
- Added rows show "Added", "Added from Daily Brief", "Added in Chat" or "Added by a
  connected app", and a clean added row offers **Remove**.

### 6.9 Alongside Behaviors (D33; live on web and Mac 0.1.19 since November 28, 2026)

- An alongside item keeps its row (no parallel lane) and shows one muted line under its
  title: "Alongside", or "Alongside · a guess" for Cadence's guess (`alongside.row-label`).
- Allowed same-place overlaps show no Possible overlap line or Calendar highlight: a
  Calendar event at the same place or with an unknown place (Ticket 384). An event at
  another known place still shows them, and travel still shows. Since Ticket 365's
  defect D2 fix (PR #589, #591; live on web, Mac with its next release) the same rule
  decides an overlap with another Cadence item that travel evidence lists, on both rows,
  when either item is alongside; the row reads each item's own effective Where through
  `alongsideOverlapWheres`. Two items that are not alongside still cue each other.
- Right after a Completed mark with no Done at line, when the question is open (not
  answered, guessed yes), the row may show "Done alongside other things? Yes · No" on the
  fixed share in `MARK_DETAIL_PROMPTS.alongside` (0.5 per item and day). Done at keeps
  priority. One answer anywhere closes the question everywhere (`INT-TIMELINE-028`).
  When another surface or device answered first, the row writes nothing and reads
  `alongside.answer-already` with the stored answer. The brief question does the same.
- The Daily Brief may carry one alongside question under its move lines ("Can Red light
  helmet be done alongside other things?" with Yes · No), at most one per brief, through
  `POST /api/advisor/brief/alongside` (`INT-BRIEF-011`). The app sends
  `alongside_question_v1`, as web does.
- Pairing moves ("Do Red light helmet during Reading at 8:00 PM") arrive as ordinary
  Daily Brief or Chat moves. Since D47 (Ticket 442) the brief proposes one only for a
  live conflict or crowded hour, with the nearest compatible host; shared dates never
  establish a need or an order. A direct Chat request can still ask for one.
- A coach schedule proposal can pair a guest with its host (Ticket 362, `pairing` on
  `/api/advisor/coach/schedule-proposal`). Since D46 and D47 (Tickets 439, 442) it needs
  accepted Daily Brief pairings of the same items at the same local time on four
  distinct dates in the 28 ending today, and moves only weekdays with at least three of
  them (PAIR-01). Same-day completions no longer count. The server rechecks it on
  display and before applying; the app adds no rule.
- When the guest's alongside value or either side's Where is Cadence's guess, a pairing
  line or proposal shows one quiet `alongside.pairing-guess` note ("Cadence assumes you
  can do both activities at once.", "… in the same place." or "… together in the same
  place."), with no action.

### 6.10 Advisor banner and panel

- **Horse avatar at 72 pt in the centre of the pinned top bar** (Ticket 419, decision of
  December 19, 2026), centred on the wave line that runs across the bar, 16 pt above and
  8 pt below. It stays in view while the page scrolls. Animated from the catalog's states
  and gestures; Reduced Motion shows the still drawing. Assets: `advisor-72-{1,2,3}x` from
  the master. On Timeline it opens the advisor; on Chat it shows the reply state; on
  Behaviors and Settings it switches to the Timeline tab.
- **Speech pill** below the bar with a top tail when something is waiting and the panel
  is closed, showing the `advisorBubbleTeaser` text; otherwise a quiet "Advisor" label.
  The pill scrolls with the page. No `AdvisorDayLine`.
- Tapping the horse or pill opens the **Advisor panel** as a sheet (`.medium` and
  `.large` detents):
  - **Daily Brief:** lines with **Yes · No · Other time**, **Accept all**, **Already did
    it**, **Undo**. Re-check runs on every open (`/api/advisor/brief/recheck`); a taken
    slot arrives re-planned with its reason. Refusals name the cause. **Don't suggest
    moving this** after No or Undo on four different days. Moves change today only.
    A routine moves as one hosted transaction: a refusal leaves every step at its time,
    and a lost reply returns the original moves. Undo restores only the steps still
    Unresolved; a step marked in between keeps its time (`docs/DATETIME_STRATEGY.md`,
    "Routine moves", PR #564). The app shows the server's result and adds no rule.
  - **Coach:** daily tips, past tips drilldown, and schedule proposals ("Try for two
    weeks") that the person confirms. Since D47 (Tickets 442–443, December 28, 2026) a
    time proposal comes only from surviving manual moves or the first valid timer start
    of a completed, unmoved Occurrence; finishes and taps carry no weight (PROP-09). Each
    changed weekday needs at least three dates and two thirds of its scheduled dates over
    28 completed days, from one source (PROP-01). Same-day "together" tips are retired
    (SIG-15). The card shows the proposed time, the supported weekdays, the start date
    and "currently scheduled at" the old time, and the reason names the source, count
    and window ("You started the timer around 11:15 AM on 8 of the last 8 scheduled
    weekend days."). The server rechecks on display and on answer and withholds an
    unsupported question without counting a decline (`docs/UI_SPEC.md`, "Advisor
    schedule questions"). Trial, permanent change, decline and undo keep their meaning. D45 aligns the length tip with the
    Timeline duration line (Section 6.4); the Daily Brief model input still carries no
    intended duration.
  - The brief and tips also read day notes and Period labels and dates (D35). Hosted;
    no client change.
- The banner never blocks tracking or steals focus.

---

## 7. Chat (tab 2)

- Mirrors `/chat`: one streamed reply per question from `/api/advisor/chat` (NDJSON
  `ChatEvent`s), the same operations MCP clients run (`executeMcpOperation`), writes with
  **Undo** or one Yes/No confirm, **Stop**.
- **Thinking horse animation** at 48 pt beside the reply while it streams; the **action
  summary** shows as one line and opens a box that lists every action (PR #397).
- **Starter prompts** (up to three, `/api/advisor/chat/starters`) on an empty
  conversation; conversation list and view.
- Bounded **past calendar drill-down** (≤31 days per call) and workout reads come from
  hosted rollups, as on web. Google spans past 30 days are computed per turn and not kept
  (Calendar MCP migration, 2026-11-25).
- **Travel cards** (2026-11-25, `L-001`): Chat's travel tool looks at today plus up to 7
  days; the reply text holds only fit and conflict conclusions, and Cadence draws exact
  leave-by and duration cards inline beside it (`components/chat/ChatMessages.tsx`,
  `travel_card`). Cross-day moves and recurring schedule changes need the person's
  confirmation.
- Chat reads and writes **Periods** (create, edit, end; no removal), as MCP clients do
  (Ticket 370, PR #423).
- Follows **Settings → AI features**: when chat is off the server returns `chat_off` and
  the tab shows the catalog notice with a link to Settings.
- **Requires network.** Offline, the composer is disabled with one notice line; past
  conversations already loaded stay readable.
- Composer: multi-line `TextField(axis: .vertical)`, Send in the keyboard toolbar, iOS
  dictation allowed (system keyboard). No speech features of Cadence's own.

---

## 8. Behaviors (tab 3)

- **Analytics at the top:** overall adherence with 7 / 30 / 90 day controls (segmented
  `Picker`), passive overall heatmap; "+N opportunity Completed" when relevant.
- **Rows:** title, range adherence with Completed / Not Completed counts, per-Behavior
  heatmap sized to the row. A non-empty heatmap cell opens **Behavior date review**
  (display-only date and time, status and note behind a per-Occurrence Review
  disclosure).
  Its **Clear decision** returns a resolved Occurrence to Unresolved, as Unmark under
  Change status does on a Timeline row.
- **Details and Settings** disclosure reveals configuration, then **Edit** opens the
  Behavior editor sheet; **Archive behavior** at the end in Rust Signal; **Restore** on
  archived records in an Archived behaviors disclosure at the bottom.
- **Filters:** Category (All, No category, each category) and Sort (Scheduled time, Name
  A–Z, Category) as menu pickers, matching/total counts, **Clear filters**.
- **Not running** group for **Ended and Paused Behaviors** (Ticket 342 on Mac; web
  first): End now, Pause, and the back-on day rule as on web.
- **Opportunity group** below the running list: "Done N times", heatmap, average tracked
  time, never an adherence percentage; a scheduled Behavior that is also an opportunity
  shows a muted "Opportunity" word.
- **Routines:** "Sub-behaviors (n)" nested under the parent with rolled-up Adherence,
  Completed, Not Completed and "Full routines x of y". The parent's record shows each
  child's recurrence and times (Ticket 391).
- **Periods** section (Ticket 369) below Category counts and above the archived
  disclosure, hidden when there is none: every Period newest first with label, dates,
  the note's first line and an **Edit** text action that opens the same inline editor.
- When a Period covers a day in the range, one muted line under the status counts:
  "Outside periods: 85% (17 of 20). In periods: 20% (1 of 5)." from the analytics
  resolver. No other number changes.

### 8.1 Behavior editor (sheet)

Field order follows `components/behaviors/BehaviorForm.tsx`:

- Title, Description, **Where** (Not set, Anywhere, Home, A place + Place text) with its
  hint, Category, schedule (Daily, Every N days, Weekly on weekdays, Every N weeks on
  weekdays, Monthly on day N with last-day fallback; times or preset ranges; no raw cron,
  no natural language), **Intended duration** (D34; the stored column stays
  `default_duration_minutes`), Ends after, reminders (browser reminders on by
  default become **device reminders**; email reminders off by default with offsets).
- **Parent schedules** (Ticket 391): a parent has named shared times or no schedule.
  A child follows selected shared times or uses the ordinary schedule editor, with
  several recurrence rules and times. Removing a parent schedule asks for confirmation;
  it and Detach keep each child's effective times. A parent never appears as a child,
  even when empty. A saved routine's manager keeps Up / Down, Detach, New sub-behavior
  and Add an existing behavior.
- **Available as an opportunity** and **No fixed schedule**.
- **Alongside** select "Can be done alongside other things" (Not answered, Yes, No). While
  Not answered and a guess exists: "Cadence guesses Yes. Planning uses the guess until you
  choose." with **Use the guess** (`INT-BEHAVIOR-046`, `INT-BEHAVIOR-047`). A guessed Where
  for Where Not set shows with Review Where and Dismiss. Ticket 383 (D37, complete): on
  web it shows, and Dismiss works, with Completion places on or off; with labels off it
  is the only Completion places line. iPhone follows web, not the Mac, which still shows
  it only while labels are on.
- **Place autocomplete:** instant local saved-place matches first, then Geoapify results
  through the hosted route (never a direct provider call from the app); the safe
  auto-marker with **Undo**.
- **Connectors** (D28, Tickets 444–445) for connector completion, in the editor and in
  Create behavior, while at least one completion connector is connected: one compact
  collapsible row per source (Hevy first) with icon, name and status (Off, routine title
  or count, Any workout, Needs save, Unavailable), matching Settings → Connected sources.
  Rows start closed and auto-open when they need attention (link saved for another
  account, or unavailable); expanded, Hevy shows Off · Chosen routines · Any workout and
  **Save Hevy link** (in Create behavior, saved by Save behavior). Native: `DisclosureGroup`
  rows with the status as trailing secondary text.
- iPhone-only per-Behavior toggle: **Show Live Activity before it starts** (default on;
  `02-iphone-native.md`).
- Every server validation key has a visible error next to its field.

---

## 9. Export, Import and Restore (Settings → Account and data)

D43 and Ticket 418 (December 19–20, 2026) moved data portability into Settings on web and
Mac and retired the Markdown summary and the prepared analysis prompts. The iPhone
follows: no separate tab.

- Three closed disclosure rows in Account and data, in order: **Export data**, **Import
  data**, **Restore data**. Each opens on its own; history loads on first open, previews
  survive a collapse, and a failed history load offers a retry. Opening Settings reads no
  export.
- **Export data:** one format picker with guidance (**BehaviorLog** first, for import and
  restore; **CSV** and **JSONL** snapshots; **App JSON**, which includes saved places),
  then Export options (range All time by default, or 7, 30 or 90 days; archived
  Behaviors, notes and exact timestamps unchecked, with the factual pattern-exposure
  copy), then one **Download**. Before a BehaviorLog or App JSON download, disclose the
  title, description, schedule and reminder history. Exports carry Periods; BehaviorLog
  import and restore match a Period by label, first day and last day, not by id (Ticket
  373). Files are built locally from SQLite with the shared export resolver and offered
  through `ShareLink` / `.fileExporter`. Share popovers anchor to their button for iPad
  compatibility.
- **Import data** and **Restore data** accept BehaviorLog only: `.fileImporter`, then the
  same read-only **preview** web shows before anything is written. Restore stays separate
  from import and keeps its fresh-backup check and typed `RESTORE`.
- Long exports and imports show progress with **Cancel**, and run under
  `BGContinuedProcessingTask` so they continue with system progress UI when the person
  leaves the app.
- Works offline for local data. Neither flow needs Chat, AI features or an MCP
  connection.

---

## 10. Settings (tab 4)

Same four groups, order and state rows as web (Ticket 301), auto-save everywhere
(Ticket 303). A section index becomes a jump menu in the navigation bar.

| Group | Contents on iPhone |
|---|---|
| **General** | Profile, Timezone, Notifications (device permission state, **Reminders on this device**, **Lock Screen privacy**, **Reminders scheduled through {date}**), Categories drawer ("Edit N categories", drag to reorder, edit/delete with affected count). |
| **Connections** | Connected sources rows (Google Calendar, Outlook, iCloud, Hevy) with icon, kind and state; opening shows the source panel. Google Calendar has one row with a state pill (Not connected, Timeline only, AI only, Timeline & AI) and two parts with separate disconnects: **Timeline & Travel** and **AI features (Daily Brief & Chat)**, the second on Google's Calendar MCP grant. AI connect chains right after Timeline connect when AI features are on, both in `ASWebAuthenticationSession`. The AI calendar picker starts collapsed as pills with checkboxes, seeded once from Timeline's selection; Timeline's picker shows the drift hint with **Sync to AI**. **Connected apps** (MCP grants): view and revoke only. OAuth **consent** screens stay web-only (`not_applicable`). |
| **Planning** | **Travel** (usual travel, Travel estimates toggle with Google Maps disclosure, Home with Geoapify autocomplete and **Use my current location**, remembered places, How you travel, Completion places, **leave reminders** opt-in), **Daily Brief** (one choice for every connected source, per-source exclusions under Advanced; **Connect Google Calendar for AI** shortcut when only Timeline is connected; the separate opt-in, off by default, for the weekly or monthly longitudinal calendar-load review). |
| **Account and data** | **Sign-in methods** (list, add Google / Apple, change email, remove while another way in remains, 15-minute recent sign-in rule), **AI features** (one approval covering Notes, Daily Brief, Coach and Chat, with the "not medical advice" line), **Export data**, **Import data** and **Restore data** (Section 9), Privacy / Terms / Trust links, Sign out, **Delete account** (a sign-in within 15 minutes, typed `DELETE` as on web since D42, then `POST /api/account/delete`, which revokes Apple, then removes the Sequenzy subscriber best-effort, Ticket 404; in-app deletion is required by App Store rules). Calendar connect for an Apple-only or email-only account adds Google as a sign-in method in the app first, as the Mac does since Ticket 417. |
| **This iPhone** (new, like Mac's "This Mac") | **Live Activities** (global switch, default on; timer Live Activity on/off), **Spotlight** (index Behaviors; off clears the index at once), **Siri & Shortcuts** link to system settings, storage and sync status. |

Not on iPhone: the Mac-only Daily Brief on the person's ChatGPT plan (D27) stays outside
iPhone parity; desktop storage and updater controls; the Mac's local-mode controls.

---

## 11. Not applicable on iPhone

| Web or Mac feature | Reason |
|---|---|
| OAuth consent pages (`/oauth/*`) | A browser flow for third-party clients; the phone opens it in Safari if a client sends the person there. |
| Marketing site, public legal pages | Linked out to Safari. |
| Dockable sidebar, hover previews | Replaced by the tab bar and tap previews. |
| Daily Brief on ChatGPT plan (D27) | Mac-only by decision. |
| `/design-system` bench, development login | Not shipped. |
| Desktop updater, local-only mode | App Store updates; sign-in required. |
| Cadence MCP Apps views (D36, D44; `INT-DAYVIEW-001`–`012`) | AI client mobile apps render them from Cadence's MCP server (Claude on iPhone did on November 28, 2026, Ticket 378; D44 adds ChatGPT Mobile and Gemini Mobile to Ticket 378's matrix); the Cadence iPhone app has no counterpart. D44 (December 21, 2026) approved four views before directory submission, all built behind `CADENCE_MCP_APPS`: Needs decision (Ticket 434), Behavior preview with create and edit (Ticket 435), adherence (Ticket 436) and Day view v2 with day-note editing, Move and Undo, and opportunity add and remove (Ticket 437). Each is host-rendered the same way, at 375 px. On December 25, 2026 all four views rendered and accepted writes in Claude web and ChatGPT web (Ticket 378, `docs/qa/2026-12-25-mcp-apps-host-run.md`); the phone hosts are not yet run. The registry lists these 12 intents as mobile `deferred` on four `mcp_*` surfaces; settle that wording at activation (`IOS-188`). |

---

## 12. Standing Web-to-iPhone Port Rules

The `ios-plan-sync` skill runs every other day. It reads web work merged since the cursor
in `docs/IOS_PLAN.md` and applies these rules without asking the owner.

### 12.1 Auto-port (no question)

Fold the change into the matching module, using mobile web at 390 px as the reference,
when it is any of:

- A new or changed Behavior field, form section, validation rule or Behaviors list
  detail.
- A new or changed Timeline row detail, action, grouping, label or status line.
- A new Settings option or row inside the existing four groups.
- A new or changed shared resolver, notice, avatar catalog state or design token.
- A new Advisor, Daily Brief, Coach or Chat capability served by hosted routes.
- A new hosted connector read, or a connector state shown in Settings.
- A Mac sync contract or SQLite schema bump (recorded in `04-accounts-sync-offline.md`).
- A new export field or format variant.
- A web flag (on or off in production): port behind the same server flag.
- A removal on web: remove the same thing from this file.

Each auto-port records one Sync Log line in `docs/IOS_PLAN.md` and updates the parity
snapshot from `interaction-registry.json`.

### 12.2 Log an Open Question in `docs/IOS_PLAN.md` instead

Only when a merged web change does one of these:

1. Creates a product choice on an **iOS-only surface**: Live Activities, Widgets,
   Controls, Siri / Shortcuts / Spotlight, Apple Watch, notifications (actions,
   permission timing, Lock Screen content), or location permission level.
2. Has no clean mobile-web reference (a desktop-only interaction with no 390 px layout).
3. Affects **App Store or Mac App Store compliance**: privacy label or manifest, data
   collection, age rating, AI consent, sign-in methods, account deletion, payments,
   sandbox.
4. Conflicts with a locked owner decision in `docs/IOS_PLAN.md`, Section 2.

The question names the web change, the iOS surface and two or three options with a
recommendation. The refresh still ports every other part of the change.

### 12.3 Never

- Never edit files outside `docs/IOS_PLAN.md` and `docs/ios-plan/`.
- Never block, delay or comment on a web ticket, merge or deploy.
- Never mint a real ticket number; use `IOS-` step IDs.

---

## 13. Co-Development Transition

When the owner activates the iOS track:

1. **Web stays primary.** Product behavior is still decided and specified on web first.
2. **The every-other-day refresh stops.** Each new web or Mac ticket gains a real **iPhone
   implementation** line beside its web and desktop lines, replacing "Future mobile:
   deferred".
3. **Changes cascade in real time.** A feature ticket lands web, Mac and iPhone in the
   same release train where possible, or names its iPhone follow-up ticket. The interaction
   registry's mobile status moves from `deferred` to `implemented` in the same change.
4. **Shared code first.** New rules land in `@cadence/core` so all three clients pick them
   up; Swift code stays presentation and platform glue.
5. **iOS-only surfaces** (Live Activities, widgets, Siri, Watch) get their own tickets and
   are checked for each new feature: "does this need a Live Activity, widget or intent
   change?" becomes a line in the ticket template.
6. This file then becomes the starting map for the implementation tickets and is archived
   once they exist.
