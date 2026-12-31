# UI Spec

## Design direction

Sparse, clean, checklist-like.

The app should feel like a personal cockpit, not a productivity platform.

Cadence is now a public product, but the authenticated app should not become
marketing-heavy. Public explanation, SEO content, standard adoption, and GitHub
links belong on the sibling Astro marketing site. The app remains direct and
work-focused after login.

Avoid:
- Dense dashboards
- Gamified streaks
- Social language
- Motivational copy
- Excessive modals
- Productivity-app sprawl

## Primary navigation

Use a fixed dockable, hover-to-reveal sidebar on desktop (`collapsed`, `overlay`, and `docked` states via `components/layout/DockableSidebar.tsx`) and a drawer on mobile.

On desktop, the sidebar remains fixed while page content scrolls. Expanded width is 16rem (`overlay` and `docked`) and collapsed width is 4rem. Width, elevation shadow, and label opacity animate over 180ms (`motion-reduce:transition-none`). Only the `docked` state reserves `lg:pl-64` left padding on main content; `collapsed` and `overlay` keep main content at `lg:pl-16` so temporary hover expansion never resizes, repositions, or reflows the main content. The `overlay` state is non-modal (no backdrop, no focus trap, no body scroll lock), dismisses after a 160ms delay when the pointer leaves both the trigger and sidebar, and dismisses immediately on Escape. Only the persistent `docked` or `collapsed` preference is saved to `localStorage`.

The desktop sidebar uses a stable 64px icon column in all three states, keeping the scrollable navigation list mounted across transitions so scroll position and navigation state are preserved. Header, navigation, and footer account rows keep icons or avatar centered in that column. Navigation and footer labels remain in the DOM and collapse visually with `opacity-0`, `pointer-events-none`, `w-0`, and `overflow-hidden`; expanded labels use `opacity-100` and `whitespace-nowrap`.
The desktop sidebar header does not draw a bottom divider. In the docked rail, the Cadence mark and name link to `/timeline`, and the collapse control stays separate from the brand link. In the collapsed rail, the top 64px cell is an **Expand navigation** trigger with no navigation side effect: hovering it swaps the Cadence mark to the open-sidebar icon and temporarily reveals the sidebar in `overlay` mode while keeping that trigger in place so clicking it docks the sidebar. Brand links use a 70% opacity state on hover and press.

Expanded navigation applies hover and active treatment to the whole row.
Collapsed navigation applies hover and active treatment only to the 64px icon
cell so the rail feels like square targets. The active route uses the Timeline
row hover fill with foreground text. Inactive hover uses the Surface fill.
Primary navigation rows should be flush with no gap between row containers.
The footer account region keeps the account row as a link to Settings. Directly
below it, render a quiet Sign out POST control with the same text and hover
treatment: icon plus label in the expanded desktop rail and mobile drawer, and
an icon-only cell with the accessible name and tooltip Sign out in the
collapsed desktop rail. Submitting from mobile closes the drawer.

The native desktop account row uses the same 60px height, square 32px initials,
64px icon column, and display-name typography. A signed-in session supplies the
name, falling back to email and then Account. The row opens desktop Settings
in expanded, collapsed, and narrow navigation. Local mode keeps Local profile.
Desktop disconnect remains in Settings with Keep a local copy and Remove account
data choices; the web-only Sign out POST control does not apply to desktop.

On mobile, do not use the collapsed rail. Use a sticky 96px top bar
(`components/layout/MobileTopBar.tsx`, shared with the Mac's narrow window): the menu
button in a 44px circle on the left, and the 72px agent avatar in the centre (16px above it, 8px below), centred on
the wave line that runs across the bar. The logo is not in the bar. The avatar opens the
advisor on Timeline, shows the reply state on Chat, and links to `/timeline` elsewhere. A
Mac with no account shows no avatar. The menu button opens a left drawer. At the top of a page, the header does not draw a bottom
divider; as the page scrolls, a 1px Ash Line divider fades in over the first
short scroll distance so sticky-header separation appears only when content is
moving underneath it. The Cadence mark and name in the drawer
header link to `/timeline`. The
brand link uses a 70% opacity state on hover and press. The drawer is 60vw wide,
max 60vw, and closes from its backdrop, Escape, the close button, navigation, or
a left swipe. Opening from the first 20px viewport edge is supported. While
open, the drawer traps focus and locks body scrolling. A narrow drawer shadow
is allowed for separation from the backdrop. The mobile drawer header does not
draw a bottom divider.

Use four primary screens:

1. Timeline
2. Chat (advisor plan Phase 5; on Cadence for Mac only when the Mac is linked to an account, Phase 5C)
3. Behaviors
4. Settings

The Timeline screen is the default screen after login.

Route:
`/timeline`

Categories should not appear in navigation or timeline filtering.

Behaviors and Settings may start with the shared decorative page
banner image as a full app-content-width banner. It may have a tiny top inset,
but should not add bottom margin. Timeline keeps its own decorative image
treatment and hides its visible page title so the current day remains first in
the feed.

## Public marketing site

The marketing site uses Cadence's existing product voice and design tokens, but
it is a separate Astro shell under `apps/marketing` rather than part of the
authenticated app shell.

Launch marketing routes:

- `/`
- `/faq`
- `/docs`
- `/examples`
- `/about`

`/cadence` and `/standard` remain compatibility redirects to `/`, not
dedicated marketing pages.

Primary calls to action:

- Try Cadence
- Read BehaviorLog
- Download Example Bundle
- View on GitHub
- Log in

The marketing site should be SEO-conscious with semantic content structure,
metadata, canonical URLs, social preview metadata, sitemap/robots support, and
fast static pages. It also exposes `llms.txt`, `llms-full.txt`, Markdown
mirrors, and a public route manifest for agents. Do not add heavy client-side
marketing interactions unless a specific page needs them.

Cadence should lead the homepage as the product and site brand. BehaviorLog is
the open bundle standard and portability layer behind Cadence exports and
imports. Keep the existing Cadence mark, use the square ledger visual system,
and show the Cadence logo and name, six plain links (How it works, AI clients,
Developers, About, FAQ, Cadent), Log in and one Start your record button in the
marketing header. Docs, Examples and Contact are footer links. Marketing header links use the same
underlined text-action convention as content buttons, without a divider under
the header. The persistent Log in action uses the same primitive with stronger
weight to distinguish it from the route links.

No public design-system page is launch scope. `/design-system` remains
dev-only.

## Timeline screen

This is the main screen.

Tickets 133–136 implement a continuous day-progress line on web and desktop.
`components/timeline/DayProgressTimeline.tsx` renders the shared production
surface. The line sits left of the ledger and spans complete visible local days.
Item-only clock labels and one blue dot show temporal position. Behavior rows
retain their typography, status colors, Notes, and manual controls. Desktop
keeps action text while it fits. Narrow layouts use accessible icon actions and
44px targets.

The layout uses one axis. Calendar markers use centered perpendicular stems
without axis nodes. Behavior rows have no axis-facing ticks or nodes. Exact
original start instants can group in one Calendar lane. Nearby starts stay
separate. Collision spacing can move a control for readability, but its label,
details, and duration retain the actual time. The current future-day range,
**Show more days**, and **Needs decision** rules remain unchanged. Day rollover
removes past sections from the forward view, not stored records.

Each timed event gets one marker at its start, or on the first visible day if it
started earlier. Later days retain duration segments without repeated markers.
Drawers fit their content with 16px padding and reserve only their rendered height.

All-day controls are absent when the day has no all-day events. Otherwise they
show “All day: {first event title}”, with “+N more” for additional visible events.
Dismissed events retain a Restore control. Hover, focus, click, and tap open the
same persistent preview. The preview has no repeated heading or divider. Each
event owns a View details button that opens only that event in the centered details
modal. Closing details returns focus to the original timeline control.
Keep timed Calendar context left of the axis and the ledger exclusively right.
Use 12px restore-action padding on narrow layouts and 16px on desktop. Align day
headers with the ledger while the axis continues through every header and day.
Place **All Day Events** beside the day title. Do not add a right-side all-day
column. The control can wrap on a narrow screen.

The layout uses piecewise interpolation between measured item anchors and
local day boundaries. Readable spacing takes precedence over proportional
scale; the presentation must disclose compressed spacing. A timed-event hover/
focus preview shows duration as a temporary solid 1px magenta axis segment and can
highlight overlapping Behavior rows. An overnight continuation starts at the
next day section and ends at the event's mapped end. It adds no second marker or
stem. No permanent duration bar appears, except the next trip's span under decision D2
(Ticket 270). All-day events retain date-only meaning.

Optional Calendar context uses the same Google identity as the Cadence account.
`components/settings/GoogleCalendarPanel.tsx` provides explicit connection,
calendar selection, visibility, refresh, reconnect, and disconnect controls.
Calendar selection uses one collapsed multi-select field with wrapping selected
name tags. Expanding reveals a searchable, scroll-bounded native checkbox list;
selected entries retain per-calendar Timeline visibility. Escape closes the list
and returns focus to its summary. Each display and selection change saves as it
changes, then the calendar list reloads (Ticket 303); there is no Save button.
Refresh Google Calendar reloads discovery even without saved selections.
Display names prefer Google's per-user override and retain stable calendar IDs.
The panel shows a factual unavailable state when the deployment lacks Calendar
OAuth configuration. Desktop shows an unavailable build state when it lacks a
valid HTTPS broker origin. Account-free desktop mode has no Calendar controls.

Hover, focus, click, and tap open the same fixed bottom non-modal preview. The
preview persists until dismissal or replacement. It reserves only its rendered
height, has 16px inner padding, and caps at `min(18rem, 40dvh)`. It scrolls
internally when needed. Hover does not move focus. **View details** opens one
event in a centered details modal. Close or Escape returns focus without reopening
the preview. A validated source link can open the event in its source app.

The preview close icon aligns with the first event title and keeps a 44px target.
Expanded details use a centered native dialog, at most 40rem wide with 16px
viewport clearance and internal scrolling. Only the preview reserves bottom space.
Google Calendar markers show the bundled provider icon. The healthy Calendar
current label is hidden; stale, incomplete, and failure information stays visible.

All-day controls appear only when the day has visible all-day events. They show
**All day: {first event title}** and **+N more** when needed. Dismissed items
retain **Restore**. Dismissal and restore change local presentation only. They
never delete a Google event or write a Cadence status. The UI distinguishes no
selection, no events, not loaded, incomplete, stale, and refresh failure.

The current-time dot updates once per visible minute without SVG interpolation.
It stops recurring work on blur/hide and refreshes on return.
The current-time dot uses brand blue and does not tint a row. No persistent overlap fill or edge appears. Hover/focus changes only overlapping
Behavior borders to the owner-selected Poline facet `#DA3278`. Point
Behaviors overlap only when `start <= activation < end`; estimated-duration
Behaviors use half-open interval overlap. Completed and Not Completed fills stay
unchanged. Preserve all other layout, colors, and typography.

Ticket 136 implements conditional duration estimates and possible-overlap cues.
Scheduled/estimated activity must remain distinct from an actually running
timer and from manual Completed/Not Completed status. No automatic schedule
changes occur. Missing history remains unknown. Stale, incomplete, or unavailable
Calendar data cannot establish availability. All-day events never create timed
overlap warnings.

The implementation references appear in `interaction-registry.json` as
`INT-CALENDAR-001` through `INT-CALENDAR-007`. The connector stays unavailable
for real provider use until deployment configuration and live OAuth acceptance
pass. Local component and fixture tests do not establish native or live release
acceptance. See `docs/qa/day-progress-release.md` for the remaining gates.

Travel extension (Tickets 162–165; deployment-gated): reuse the existing
magenta span and overlap borders for derived outbound, event, onward and return
occupancy. Keep the Calendar marker at its scheduled start. A 2:30–4:30 event may
highlight 1:30–6:30 and identify travel-created Behavior conflicts. The shared
occupancy evidence drives Timeline overlap. Advisor projection stays disabled pending
provider-use and model-disclosure clearance.
Retain all known outbound and event-to-event spans and collisions without a base;
only the final return remains unknown. Do not show complete-trip availability from
a partial itinerary.

Use the existing bottom preview and details dialog for departure, mode, event time,
return/availability, assumptions and freshness. Label travel-created conflicts in
text. Preserve hover/focus/tap/click behavior, keyboard access, 44px targets,
left-side Calendar context and the right-side ledger. Add no separate travel lane
or permanent duration fill. Unknown timing never creates a precise occupied span.

Exception, owner decision D2, "Next trip only" (`docs/DECISIONS.md`, 2026-11-04; Tickets
269 and 270): the next trip alone gets one line at the top of the Timeline, one marker and
one magenta span without hovering. Owner decision D13 (2026-11-06) set the marker: the span
starts exactly at the recommended leave time and ends at arrival. From its top end a short
magenta leader runs perpendicular to the axis into the left rail, with a small magenta label
at its end, such as "Leave 9:35". Owner decision D14 (2026-11-06): the label is one line on
wide layouts, with the leader pointing straight at it, and two stacked lines on phones; the
trip home reads "Home {time}"; and the leader keeps its full length when the current-time dot
sits at the leave point. A time that has passed is never shown as a leave time: the
label reads "Leave now", "May arrive late", "Arrive about {time}", "Home about {time}" or
"Head home now", from the same states as the line. The label stays clear of the current-time
dot, Behavior rows and Calendar markers at 1440 and 390 px. The leader and label are
decorative, never a tab stop or touch target. The next-departure line keeps the small status
size. A Behavior crowded by that trip shows one muted line while collapsed. Other trips stay
inspection-only. There is no collapsed Daily Brief strip.

The next-departure line (Ticket 269) sits at the top of the Timeline, under the Calendar
status lines, and replaces "Travel as of". It shows the departure model's line phrase for
the next trip in every state; a day with no trips shows no travel text. While the travel
budget is used up, the paused phrase follows a known time on the same line. Where the
phrase starts with "Refresh travel", those words are the button (R1); otherwise Refresh
travel ends the line only when the trip needs a new estimate. Times show to the minute, so a
route is late only when its arrival shows a later minute than its target. A route checked at or
after its leave time leaves at once; while it arrives less than 5 minutes after its target it
reads "Leave now", as it did before the check, and it reads late from the evidence only after
that. The check does not extend leave now: it still ends 5 minutes after the ideal leave time
(Ticket 284 findings). Decision D12: a Calendar event
with a location is in person, and one without a location is not travel. It asks nothing, gets
no route and never holds up a later trip; it stays a normal event on the Timeline. Nothing asks
about attendance. Steps that need a place or a start (Ticket 273) show one sentence and one
action. A place step makes its first words the action, as R1 does: "Add a place for Dentist"
opens that event's details with **Change for this trip** open and the destination focused, or,
for a Behavior, opens Behaviors. A trip held up by another stop names that stop ("Fix Gym's
place"), taken from the departure model, and its action goes to that stop. With no Home or
device position, "Add Home in Settings" opens Travel settings. A trip home with no saved Home
reads "Add Home in Settings to estimate the return time.", and its first words open Travel
settings too. The drawer, the details dialog and expanded Behavior rows show the same sentence
and action. When an action removes its control, focus moves to the travel status, or to the
dialog title. With Travel estimates off and a located
event or Behavior still ahead today, one muted line under it reads "Turn on Travel estimates
in Settings to get a leave time for {event}." with **Not now**; the first words open Travel
settings and nothing turns on from the line. Below it, at
most one muted note: the unavailable message, the development-only provider review, a
changed-stop message or the weather state, in that order of preference. A polite live
region announces the line only when the next trip, its state, its leave time, whether that
time has arrived, or its late basis changes, never a countdown minute. Web and Mac share `TravelStatusLine` in `DayProgressTimeline`.

The drawer and the details dialog lead with the leave time (Ticket 271). The drawer puts the
departure model's phrase for this event directly under the title, then the calendar and time
line, the location, and a row with the Maps link and **View details**. The dialog's body starts
with the same phrase, then the Maps link, the journey mode choice and **Change for this trip**,
then Time and Location. The first line is one step larger than the lines under it, at regular
weight: emphasis comes from position and wording, never bold. It covers the countdown within
30 minutes, leave now, both late forms and the last-estimate form after expiry. The details
dialog has no Duration row. An expanded located Behavior row adds the same Maps link after its
travel lines, built from the Behavior's own place text. Once today has no trip left, tomorrow's
first stop shows the line's trip in its own drawer, dialog and expanded row too, from the same
response and with Directions; nothing else from tomorrow joins today's views (Ticket 284 finding).

Show available Calendar location text with a navigation link that follows the
platform: Apple Maps on Apple devices, Google Maps elsewhere. There is no map-app
setting. Unresolved addresses can offer Search in maps without claiming a
verified route. Directions needs a resolved place: a route that reached this stop, even
after its 5-minute estimate expired (Ticket 271, correction C2). Once the stop is under way
only the trip leaving it is routed; that trip starts from the same source place, so it keeps
Directions (Ticket 284 finding). Directions opens in the mode
that route used, which can be a mode remembered for that place, and falls back to usual travel.
The link carries only the source-authored text. The destination correction sits behind one native
**Change for this trip** disclosure; it asks only for the destination (decision D12); saving closes it and returns focus to that control. For an event with a location, a correction
that resolves is remembered for that location text (Ticket 281): other events, Behaviors and Home
with the same text resolve to the corrected place, because they name the same place. Their text
stays unchanged. Correcting back to the event's own text forgets it; turning travel off forgets
every remembered place. A correction for an event without a location lasts until the Timeline
closes. Current position is the default immediate origin, ahead of a
predicted scheduled position. When location is unavailable, Home or the previous
stop is the origin. Missing Home withholds only the trip back; current-location-
to-event and event-to-event advice remain available for usable points. Never
insert a detour through Home automatically.

Travel Settings (Ticket 215) has three inputs in one column: the Travel estimates
checkbox with the Google Maps disclosure directly below its label, Home (optional)
and Usual travel (Walking, Cycling, Transit, Driving). Turning the checkbox on
records consent and asks for foreground location in the same click; it stays
disabled, with one line of guidance, until usual travel is chosen. Save travel
settings stores Home and usual travel. A device-location state line and the
storage note follow. No separate consent checkbox, "saved base" wording, map-app
selector or permission-check button. The section carries the `travel` anchor
that first-run setup opens (Ticket 212).

Ticket 308 puts **Use my current location** beside the Home field; it wraps below the field
on narrow screens. It is offered once Travel estimates is on with its disclosure accepted;
until then one muted line reads "To use your current location, turn on Travel estimates
first." One click reads the device position once, asking for permission if needed, and the
server turns it into a street address that fills the field. The button reads "Finding your
address…" while it works. The person checks or edits the address, then saves it as before.
Each outcome shows one plain status line: filled, location access off, no position shared,
position not precise enough, no street address found, too many lookups, lookup unavailable,
or offline. Typing an address always works. The Mac shows the button only when linked to an
account; local mode keeps typing only.

Ticket 165 adds device-location guidance below the state line. It appears only while
travel is on and device location is not allowed, not yet allowed or timed out, and
not during the toggle's own first request. Desktop names System Settings › Privacy &
Security › Location Services and offers Open Location Services; browsers name the
site setting (Safari Websites on iPhone and iPad). Both offer Check again, disabled
while a request runs, and state that saved places and Calendar trips keep working.
The permission line reads the OS grant without requesting coordinates. Position
availability and permission stay separate: a position timeout does not revoke an
allowed grant or erase its status line. When permission is allowed, timeout
guidance offers another position request rather than asking to enable permission.

Learned travel habits (Ticket 217) follow as a How you travel subsection under a
rule. Each value is a sentence with an inline select: "You usually need [10 minutes]
to get ready." and "You like to arrive [5 minutes] early." The default option says
(default). Remembered places read "You usually [take transit] to Home."; a Calendar
place shows the date its mode was chosen instead of a name. Each change saves at once
and announces "Travel habits saved." There are no buffer fields.

On the Timeline, Calendar event details and expanded located Behaviors show a
"Travel by" select below travel timing when a trip reaches that place: Usual travel
(the mode) first, then Walking, Cycling, Transit and Driving. After a journey with a
current outbound estimate ends, the Timeline status area asks once that day: "Your
leave time for {title} was:" with Too early, About right and Too late as text buttons
and a muted Not now. An answer is replaced by a one-line confirmation naming the new
arrival buffer. Controls keep 44px targets and wrap on narrow screens.

The Behavior form shows Where after Description: a select with Not set (default),
Anywhere, Home and A place. A place adds a required Place text field beside it.
One hint follows: "Travel estimates and scheduling advice work better when Where
is set." The pair stacks on narrow screens.

Implementation references: `components/timeline/DayProgressTimeline.tsx`,
`components/timeline/ExternalEventDetails.tsx`, `components/behaviors/BehaviorForm.tsx`
and `components/settings/TravelSettingsPanel.tsx`. The interaction registry contains
`INT-TRAVEL-001` through `INT-TRAVEL-007` and, for Ticket 217, `INT-TRAVEL-008`
through `INT-TRAVEL-010`; the existing bench includes complete-trip and no-base
fixtures, the panel before usual travel is chosen, the panel with learned habits, the
desktop location guidance, the journey mode choice, the leave-time question and a
Home Behavior.
Installed acceptance remains in `qa/travel-release.md`.

Travel Settings is one panel (combined October 23, 2026 for the travel release
train). The setup block comes first: usual travel, then the toggle and its
disclosure (the toggle needs usual travel, so the choice sits above it), Home with
its marker line, the section's result line, the storage notes, then the device
location line and Ticket 165's guidance. Usual travel and the toggle save when they
change; Home saves on blur or Enter (Ticket 303). There is no Save travel settings. How you travel (Ticket 217) and Completion
places (Ticket 216) follow as subsections, each under a rule with a bold heading and
one muted description. At 390 px every control stacks in one column.

Completion places (Ticket 216) is the last subsection of Travel. While off it
shows one description and Set up completion places. Setup shows three retention
radios with one plain line each (90 days preselected) and Save where I complete
Behaviors. While on it shows one count line, the same radios, Delete labels, Delete
place markers and Turn off. A shorter retention, both deletes and Turn off each ask
on one inline line with a danger button and Cancel; there is no modal. While labels
are on, a saved Home shows one marker line below its hint, and the Behavior form
shows the same line below Where for Home or A place: the marker state and I'm here
(or Update marker and Remove). A Behavior record shows at most one line below its
outcome stats: a Where suggestion with Review Where and Dismiss, or, for the first
Behavior per unmarked place, a marker prompt with I'm here and Not now. Review Where
opens Details and Settings with Where filled in and the note "Where is filled in from
a suggestion. Save to keep it." A completion label is silent. Implementation:
`components/travel/PlaceLabels.tsx`; registry `INT-PLACE-001` through `INT-PLACE-010`;
bench previews `module.completion-places-section`, `composite.place-marker-control` and
`composite.behavior-place-assist`.

The current day should be prominent and should begin the forward timeline.

Do not show a visible Timeline page title or explanatory helper text above the
feed. A decorative transparent Cadence horse-line-and-dot image may sit
directly above the feed with no extra top or bottom margin and span the full app
content width; the first Timeline day section should still be the current-day
section.
Implemented exception under revised Tickets 146–148: the horse also anchors a daily
briefing text bubble when the app first opens. The user can dismiss or ignore it.
The bubble must not block tracking, steal focus, or require acceptance of its text.
Preserve IBM Plex Sans, square corners, current spacing and Timeline hierarchy.
Use accessible dismissal, polite completion announcements, responsive wrapping,
nonblocking loading/error states and reduced motion.
`docs/plans/first-external-consumer.md` owns daily invocation and freshness rules.
`docs/qa/in-app-daily-brief.md` separates source/browser checks from live release gates.
The image remains decorative; the briefing text and dismiss control are semantic.
Returning focus revalidates the account, local date, timezone, and disclosure settings.
An unchanged context preserves loading and ready text. Pending generation keeps
Try again available without polling.

Optional first-run setup appears as a dismissible pop-up so it does not push the
feed down while required launch setup items remain incomplete.

On mobile, a downward pull that starts while the Timeline is already at its
top should refresh the current Timeline data after the user crosses and
releases a clear pull threshold. The page moves down with the finger and shows the
galloping horse in the gap while the reload runs. One completed pull should cause one refresh.
Short, horizontal, or below-the-top drags should preserve normal scrolling and
must not refresh or mutate an occurrence. This is an online refresh interaction,
not offline/PWA caching or an offline mutation queue. Desktop upward overscroll
at the top follows the same deliberate threshold and one-request guard. Both
clients reload Cadence and connected Calendar data. Show temporary completion
feedback only after successful reads; report partial failure and preserve data.

### First-run setup

The first-run prompt is a fixed, non-modal pop-up shown on Timeline only while
required setup items remain incomplete and the user has not dismissed it in the
current browser. It should:

- Sit below the sticky mobile header on narrow screens and remain scrollable
  when the setup rows exceed the available height.
- Link to the existing create-behavior, notification, timezone, and import
  controls, plus Travel settings where travel routing is configured.
- Treat import and Home and travel as optional. Each optional row shows one
  muted description line under its label.
- Show Home and travel (Ticket 212) last, with a house icon, the action Open
  travel and the line "Cadence uses these to estimate travel time to and from
  located Behaviors and Calendar events." It reads Saved when Home and usual
  travel both exist and Optional otherwise. Show it only after the deployment
  reports travel routing as configured; while that answer is pending the web
  pop-up waits rather than inserting the row later. The desktop guide opens at
  once, asks only with a linked account and appends the row when the answer
  arrives, so only Skip setup moves.
- Never request notification permission on page load.
- Use compact list rows, quiet dividers, and factual state labels such as Done,
  Not enabled, Blocked, Confirmed, Review, Optional, and Saved.
- Provide a Skip setup control.
- Avoid motivational copy, progress gamification, an inline takeover, or a
  wizard.
- Treat a denied or blocked browser notification permission as a completed
  onboarding decision while still showing the factual Blocked label when the
  prompt is otherwise visible.

Users should not browse previous days as normal timeline sections. Prior
unresolved occurrences appear only in the Needs decision modal, with one narrow
exception: prior-day occurrences resolved today may remain visible in that
modal through the current local day so the user can correct an accidental tap.

Timeline access:

### Needs decision

Unresolved occurrences before today.

Needs decision is a derived UI state, not a stored occurrence status.

Needs decision should not interrupt the forward Timeline flow. It is opened from a floating button fixed to the lower right of the Timeline screen.

The floating button should:
- Show the number of prior unresolved occurrences.
- Use the reserved fixed-action treatment when there is at least one occurrence to decide.
- Remain factual and non-punitive. Do not use error styling or missed/failure language.
- Use one continuous surface without an internal divider between the number and text.
- On mobile, span the lower safe-area width as one bottom action so it stays easy to reach without covering the feed.
- Open a modal that reveals all prior unresolved occurrences grouped by local day.

The open modal should be led by the day feed, not by a global title or global
count. Keep the close control pinned over the modal's top-right corner without
reserving a header row; the first date group should start at the top of the
scroll area. The scroll area should keep equal left and right gutters to the
outer modal container; only the date header text row may reserve space for the
overlaid close control. Each date group should show the local date first, then a
line with how many unresolved occurrences are left to decide for that date. Date
groups use the normal white background rather than a grey container.

After the user resolves a prior-day occurrence, that row should remain in its
original local-day group until the next local midnight in the user's timezone
when its `status_marked_at` falls on the current local date. This retention is
derived from existing status timing and applies to any prior-day occurrence
resolved today; do not add a stored modal-origin flag. Do not move retained
rows into a separate "Decided just now" or similar section. Completed rows keep
the same full blue Completed state used on Timeline rows; expanding the row
exposes Change status and Note editing. Not Completed rows keep the same
resolved-row behavior as Completed rows: full red accent treatment, a collapsed
Not Completed label, and status correction from the expanded row. The Needs decision count
continues to count unresolved prior-day occurrences only, not retained decided
rows. When there are no unresolved rows but retained decided rows still exist,
the button may still open the modal with a zero count and should clarify that
the modal is reviewing decisions from today. Date groups with retained rows and
zero unresolved items should say `None left to decide`, without calling the
past group today. Retention
must be derived from existing occurrence status timing and the local day
boundary; do not add a stored status or flag for it.

Example:

```text
Needs decision
Yesterday
- Brush teeth
- Take medication

Monday
- Laundry
```

### Current day

Current-day occurrences, ordered by scheduled time.

When the same behavior has multiple occurrences on the same local day, group
those same-day occurrences together as a stack. Groups are ordered by their
earliest occurrence. Each scheduled time or time range renders as its own
occurrence row inside the group.

For multi-time behavior groups:
- Do not use percentage or progress fill on the grouped row.
- Keep the existing single-occurrence visual language for each row.
- Completed rows use the existing full blue completed treatment.
- Unresolved rows use the existing unresolved treatment and show Completed and
  Not Completed text-link status actions.
- Not Completed rows use the red accent treatment, show the collapsed Not
  Completed label, and hide primary status actions just like Completed rows.
- Do not show a "1 of 2 completed" label.
- Do not add a partial-completion stored status.
- Partial completion is only a derived visual result of mixed row states within
  the grouped behavior.
- Status actions always apply to the specific occurrence row where they appear.

Example:

```text
Saturday, June 6
9:00 AM  Take medication
11:00 AM Drink matcha
10:00 PM Brush teeth
```

If a day has no scheduled behaviors, show:

```text
No behaviors on this day
```

### Future days

Show the next 7 days by default.

Each future day is its own section.

Provide a control to show more future days.
When the user reveals more future days, preserve useful scroll context instead
of sending the user back to the top of the Timeline.

Do not show previous days except for unresolved prior-day items inside the Needs decision modal.

### Day notes (Ticket 292)

Under each Timeline day's date, including future days and Needs decision day
sections, a quiet disclosure reads "Add day note", or "Day note" followed by a
one-line preview when a note exists. Opening it shows the shared note editor
(without repeating the visible "Day note" label), the placeholder "Add a note about
this day", inline day-note shortcut chips, and Done. Typing auto-saves after a short
pause (~750ms), tapping a shortcut chip saves immediately, and blurring outside the
editor flushes any unsaved draft without closing it. Selecting Done (or pressing
Cmd/Ctrl+Enter or Escape) flushes any pending save, refreshes the Timeline, updates
the header preview immediately, and collapses back to the one-line summary with a
quiet "Saved" indicator that fades after ~2.5s. A conflict or error keeps the editor
open with the draft preserved, shows the factual message, and offers Try again. No
modal and no status controls.

### Periods (Ticket 369)

A Period is a labeled range of local dates for the whole account. It is annotation
only. `components/periods/PeriodControl.tsx` draws it on web and, since Ticket 374, on
Cadence for Mac, where the Timeline and Behaviors screens pass local Period actions to
the same components.

- **Chips.** Under the date of every Timeline day a Period covers, including Needs
  decision day sections, each covering Period shows as a small square chip with its
  label. A chip is a button named "Edit period {label}, {dates}". Choosing it opens
  that Period's editor in place, under the chips; choosing it again closes the editor.
- **Add period.** Only today's header has a quiet "Add period" disclosure, beside "Add
  day note" and styled like it. An open disclosure takes the full width, so the other
  wraps to its own line.
- **Editor.** Label is the standard underlined text field, with a `datalist` of past
  labels. First day and Last day are compact native date inputs side by side; they
  stack on a narrow phone. An empty Last day reads "Still going. Set a last day when it
  ends." beside it; a set one gets a "Clear" action, and its picker starts at the First
  day. Note is the shared note field (`components/notes/NoteEditor.tsx`): the same
  text area, and chips for lines that repeat across Period notes. For an existing
  Period the note saves on its own, like an Occurrence note or a day note, and shows
  the same saving and saved notices; Save stores the label and days, and Close closes
  the editor. A new Period has nothing to save into yet, so Save sends all four fields
  and the second action is Cancel. An existing Period also gets "End today", only when
  the Period resolver allows it, and "Remove". Remove swaps to "Remove this period" and
  "Keep" in place; the second choice removes. No modal, no date picker of our own, and
  no wording that suggests an undo. Period note chips are worked out on each read and
  not stored, so they cannot be kept, edited or dismissed, and Settings does not list
  them; the account's Note shortcuts switch turns them off with the rest.
- **Outcomes.** "Period saved.", "Period ended today." and "Period removed." show as
  outcome notices beside the control after the form closes. A broken rule shows the
  resolver's sentence under the form and keeps the draft. A stale write shows the
  `period.conflict` notice and reloads the form with the latest version.
- **Copy.** Nothing here names a status, a streak or a reason. A Period never reads as
  a pause.

On Behaviors, a "Periods" section sits below Category counts and above the archived
disclosure. It lists every Period, newest first: label, dates, the first line of the
note and an "Edit" text action that opens the same editor in the row. The section is
hidden when there is no Period.

### Opportunity Basket (Behaviors of Opportunity)

Under today's date, after the day note control, a quiet underlined text action reads
"Opportunity (n)", where n is the number of running opportunity Behaviors. It is absent
when the pool is empty and on surfaces that do not inject the add action (Cadence for
Mac until its parity task). It opens a non-modal ledger titled "Opportunities": an
inline square panel with a 1px Ash Line border on wide screens, and a bottom sheet on
phones (`max-height: min(24rem, 55dvh)`, internal scroll, 16px padding). Escape and the
Close icon close it and return focus to the trigger. No focus trap, no overlay.

Each item shows its title, a muted `text-xs` line "{length} min · {Where}" and, when the
Behavior already has an Occurrence today, a muted "On today". Two underlined actions sit
on the right (44px touch targets on phones):

- **Add to today** opens an inline selector under the item. "Exact time" is the default
  and starts at the suggested time: now rounded up to 5 minutes, or the nearest free
  start among today's open items and, when the device holds them, today's busy Calendar
  events. "Time window" offers Morning, Afternoon, Evening, Night (the preset that holds
  the suggested time is selected) or Custom with From and To. Add posts once; Cancel
  closes the selector.
- **Done now** adds the Occurrence at the current minute and marks it Completed in one
  tap. Each tap posts a new client id, so two taps make two items.

The outcome or refusal shows under the item as its `opportunity.*` notice.

An added row shows one muted line under its title from `opportunity.added-from`:
"Added", "Added from Daily Brief", "Added in Chat" or "Added by a connected app". A
clean added row (Unresolved, no Note, no tracked time, no earlier mark, no connected
activity) offers an underlined **Remove** at the end of its expanded details, on today
and in Needs decision. The result shows below it as `opportunity.removed` or an
`opportunity.remove-refused.*` notice. Scheduled rows never show either.

Alongside rows (Ticket 358, D33; behind `CADENCE_ALONGSIDE`): a row whose Behavior is
alongside keeps its place in the list and shows one muted line under its title from
`alongside.row-label`: "Alongside" for the person's answer, "Alongside · a guess" when
the value is Cadence's guess. Its Possible overlap line and Calendar highlight stop for
overlaps `alongsideMayOverlap` allows: a Calendar event at the same place, or whose place
is unknown (Ticket 384). They show for an event at another known place: an item at Home
during an event whose location is a saved place, or the reverse. Travel still shows.
The same rule decides an overlap with another Cadence item that travel evidence lists,
on both rows, when either item is alongside (Ticket 365, defect D2). Two items that are
not alongside still cue each other there.
There is no parallel-lane layout. Bench: `composite.occurrence-row`.

Alongside question on a row (Ticket 360, D33; behind `CADENCE_ALONGSIDE`): right after a
Completed mark that shows no Done at line, a row whose Behavior's alongside question is
open (not answered and Cadence guesses yes, `alongsideQuestionOpen`) may show the mark
detail line "Done alongside other things? Yes · No", on the share of marks set in
`MARK_DETAIL_PROMPTS.alongside` (0.5, fixed per item and day). Yes or No writes the
Behavior's alongside setting and reads back as `alongside.answer-saved`; a refusal reads
"Not changed." with an `alongside.answer-*` notice. The line answers only an unanswered
Behavior: when another surface or device answered since the row asked, nothing is written
and the line reads `alongside.answer-already` ("Already answered: it needs its own time.
Change it in the Behavior.") with the stored answer. One line per row at a time; Done at
keeps priority. The row asks only when the page passes an `alongside` mark-detail action
(web: `recordAlongsideAnswerAction`); the Mac passes none until Ticket 363. Bench:
`module.occurrence-mark-details` (the Red light helmet row).

Daily Brief alongside question (Ticket 360, D33; behind `CADENCE_ALONGSIDE`): under the
brief's move and Add for today lines, one hairline-topped line asks
`alongside.brief-question` ("Can Red light helmet be done alongside other things?") with
Yes · No as text links and no typing. At most one question per brief: the earliest of
today's items whose question is open (`pickBriefAlongsideQuestion`), saved with the
brief so a reopen asks the same question while it is still open, or nothing. Yes or No
writes the Behavior's alongside setting (`POST /api/advisor/brief/alongside`), reads back
as `alongside.answer-saved` and redraws the Timeline; a refusal shows the inline Alert
notice and keeps Yes · No. An answer given elsewhere since the brief asked stands: the
line writes nothing and reads `alongside.answer-already` with the stored answer. Only a client that sends `alongside_question_v1` (the web)
gets the line; the Mac follows in Ticket 363. Advisor tips carry no alongside card (no
reviewed source fits; `STATUS.md`).

Advisor time proposals label the old time as "currently scheduled at" and show
the proposed time, recurrence and start date. A pairing explains which other
activity shares that time and how often the person chose it in the past 28 days.

Guess note on pairings (audit fix 11, D33: "Where a guess drives a result, the UI labels
it as a guess"; behind `CADENCE_ALONGSIDE`): a Daily Brief pairing line and an advisor
schedule pairing proposal show one quiet `text-xs` Readable Ash note, like the length
note, when the guest's alongside value or either side's Where comes from Cadence's model
guess: `alongside.pairing-guess` ("Cadence assumes you can do both activities at once.", "Cadence assumes you can do both activities in the same place." or
"Cadence assumes you can do both activities together in the same place."). It has no action; the Behavior form changes either
setting. Counted completion places are the person's record, not a guess. A pairing with
no guess, and a line stored before the note existed, show no note. The brief line hides
it once answered, as the length note does. Benches: `module.daily-brief-moves` (pairing
state) and `/design-system?preview=advisor&state=pairing`.

### Routine rows and Semantic Zoom (Ticket 349)

- A slot with one child shows its title and “Part of [parent]” in both zoom layers.
  Its own controls mark only that Occurrence. On phones, the controls sit below the title.
- A slot with two or more scheduled children counts all of today's children, including
  marked ones. It renders as one `ParentOccurrenceRow`: disclosure triangle, routine
  title, slot time, derived state (progress "2/3", or Completed / Not Completed with
  the status fill) and, on today and in Needs decision, bulk **Completed** and **Not
  Completed**. Future days show no bulk actions.
- On phones (below 576px) the routine title keeps the row's width. A resolved routine
  keeps its status label on the same line; the bulk marks move to a second line,
  right-aligned.
- Open, the routine lists its steps in sibling order as normal Occurrence rows, each
  with its own Completed, Not Completed, Note, time tracking and connector label.
- Standalone Behaviors and routines share one time order (`section.rows`). On the day
  axis a collapsed routine takes its first step's place.
- **Semantic Zoom:** layer 1 **Routines** (collapsed) and layer 2 **All steps**
  (expanded inline). The `SemanticZoomToggle` (Routines / All steps, `aria-pressed`)
  sits above the first day only when a routine is visible. Pinch, Ctrl/Cmd + wheel
  and Ctrl/Cmd + = / - switch once per gesture past a threshold; plain scrolling
  never switches. Opening or closing one routine overrides the layer until the layer
  changes. Reduced motion turns the reveal off.
- Needs decision groups prior-day routine slots the same way.
- Bench: `/design-system?preview=timeline-sub-behaviors&state=routines|all-steps|needs-decision`.

## Disclosure controls

Use native `details` and `summary` for hide/show sections and drawer-like
detail areas when the browser primitive fits the interaction. The `summary`
element is the product disclosure trigger button and should use the shared
disclosure-trigger styling rather than a one-off cursor, marker, or underline
treatment. Sections that need an explicit opener use the shared disclosure
indicator; Timeline occurrence rows omit a separate indicator because the whole
row summary is the trigger.

Disclosure content spacing should be owned by the disclosure pattern or the
surface-specific row pattern, not by ad hoc per-instance padding. Timeline row
details keep the standardized 16px optical gap from the collapsed row text to
the first detail label.

## Occurrence card

Collapsed card should show:
- Scheduled time
- Behavior title
- Current status when Completed or Not Completed
- Completed and Not Completed text-link status actions when unresolved

Preset time-range occurrences should use the short preset label in collapsed
Timeline rows, such as Morning or Evening, without the full clock range.

Status text-link actions should be underlined by default with the same thin underline. On hover-capable devices or keyboard focus, the action text may gain non-reflowing emphasis without changing color or moving adjacent actions. Do not use underline thickness to indicate a saved status.

Occurrence rows should read as compact unboxed list rows. Do not draw a perimeter border around each Timeline behavior row. Row content should keep a compact horizontal inset on both desktop and mobile so filled row states do not press text or status labels against the row edges.

In collapsed rows, the scheduled time, behavior title, and collapsed status/action text should be vertically centered within the row. Opening a resolved row must keep its Completed or Not Completed label in that same summary row, horizontally parallel to the behavior title. The expanded details panel should span the row below and must not push the resolved status label into the details area.
On mobile, scheduled time, behavior title, Completed, and Not Completed should share one horizontal row when unresolved status actions are visible. Completed and Not Completed keep at least a 44px tap target and same-line labels while still looking like underlined text actions; the scheduled time and behavior title may compact and truncate before the status targets shrink. Do not add a chevron or separate disclosure icon.

After a mark made with a row's own Completed or Not Completed button is saved, the status label replaces the buttons. For 3 seconds a pointer tap on the area the buttons held leaves the row closed, so a second tap on the same spot does not open the row and put Change status under the finger (Ticket 446). The rest of the row and the keyboard open it at once.

Expanded card details should stay inside the native disclosure element and show:
- Description if present
- Category
- Behavior schedule
- Track time after the schedule. An active behavior's current-day occurrence or
  visible Needs decision occurrence shows **Track Time**. The idle and stopped
  states use that one underlined action without a duplicate Track time heading.
  A running session changes the first line to a static, non-underlined **Track
  time** label, then shows a tabular `HH:MM:SS` counter, **Stop**, and **Reset
  tracked time** below it. A stopped total remains visible with **Track Time**
  and **Reset tracked time**. Reset removes all sessions for that occurrence
  without a confirmation modal.
- Note field
- Option to change a Completed or Not Completed status.

The timer counter does not use a live region for every second. Start, Stop,
Reset, and errors announce one result. Each timing action keeps a 44px mobile
target. Timing controls do not add a card, route, modal, column, or status cue.

Categories should only be visible in the expanded card details.

Unresolved prior-day cards in the Needs decision modal should be visually highlighted so the user is clearly prompted to decide whether each occurrence was Completed or Not Completed. This highlight is derived from date and status; it must not write a different status.

Completed cards should remain visible with a distinct resolved state, hide the primary status actions, and clearly indicate Completed.

Not Completed cards should remain visible with the red accent treatment and a
collapsed Not Completed label. They should match Completed row structure except
for color and label; status correction remains available after expanding the
row. This is a factual recorded-state cue only; the stored status remains on
that occurrence instance as `not_completed`, and the UI must not call it missed
or failed.

Clicking a Completed or Not Completed card should reveal the option to change
the logged action. Do not require a confirmation step before changing a status.

Notes, category, description, and schedule details are hidden by default and revealed when the user clicks the card outside the status actions.
Expanded details should sit directly on the background surface without a grey
panel, enclosing border, top divider, or boxed card treatment. Use a small left
inset for the detail block. Measure spacing optically between rendered text and
field edges: the largest gap is between the collapsed row content and the first
detail label and should measure 16px optically. This gap is part of the
standard disclosure pattern for row details. The next-largest gap is between
detail pairs, and the smallest gap is shared by detail label/value, Note
disclosure/textarea, and textarea/Done
relationships. The Note section uses the same one-line collapsible disclosure
("Add note" when empty, or "Note" followed by a one-line preview when saved) and
auto-saves on pause, blur, or shortcut-chip tap. The Note textarea keeps its field
border, and Done (or Try again on error) uses the same underlined text-action
vocabulary as Completed and Not Completed. Choosing Done (or Cmd/Ctrl+Enter or
Escape) collapses only the Note disclosure back to its one-line preview with a
quiet fading "Saved" indicator, leaving the expanded occurrence row open.
When an occurrence is open, the whole occurrence row should hold the same blue
background used by that row's hover state so the expanded content remains
visually attached to the behavior.

Status action behavior:
- Completed changes status to `completed`
- Not Completed changes status to `not_completed`
- When browser audio is available, one successful user-initiated change into
  Completed should play the short completion chime exactly once. Touch,
  pointer, click, submit, refresh, and React lifecycle handling must not create
  a second playback for the same confirmed status transition.
- Do not play a sound for Not Completed, note saves, page refreshes, or re-saving an already Completed occurrence.
- Note opens an inline edit field or compact modal in the expanded card state

Resolved occurrences can be changed later.

## Behavior form

The create/edit behavior view should be a full page accessible from the sidebar navigation.

Every server validation key must have a visible error surface in the form.
Recurrence errors appear with the Schedule recurrence controls.

On the Behaviors page, the create form should sit in the page flow without an
extra outer card border or outer padding. Inner field groups may still use
quiet dividers where they clarify structure.

Fields:
- Title
- Description
- Category
- Schedule with one or more rows; each row has recurrence, every/details,
  times, and time mode
- Browser notifications enabled, default on
- Email reminder toggle, default off
- Reminder offset
- Active/archive

At least one schedule and one time entry are required. Add time is plain black
text under the schedule row and adds another exact time or range to the same
recurrence. Add schedule is underlined black text and creates another
recurrence row. Keep the section unboxed with thin dividers and inline fields.
Do not show decorative clock, bell, or info icons in the form body. Separate
Reminders from Schedule with a thin divider. The primary submit action is Save
behavior; Cancel is a secondary text action. Cancel restores the complete draft
to the values present when the create or edit form opened, including identity,
recurrence, schedule rows, exact times or ranges, reminder choices, and active
state. It does not persist any of the discarded edits.

Preset time ranges:
- Morning: 6:00 AM-Noon
- Afternoon: Noon-6:00 PM
- Evening: 6:00 PM-Midnight
- Night: Midnight-6:00 AM

Behaviors of Opportunity (`docs/RECURRENCE_RULES.md#behaviors-of-opportunity`): the
Schedule section has an "Available as an opportunity" checkbox. While it is on, the
user can choose "No fixed schedule", which removes every schedule row and posts
`behavior_schedule_count=0`, or keep one or more schedules (scheduled and available
any time). Add schedule brings a row back. Turning the flag off while no schedule is
left restores one default row, so the form stays valid. With no schedule the form
shows the `opportunity.no-schedule` note and hides Reminder offset, which applies
only to scheduled Occurrences; the stored offset is kept.

Alongside (Ticket 358, D33; hosted web behind `CADENCE_ALONGSIDE`): below the Where
hint the form shows one select, "Can be done alongside other things", with Not
answered, Yes and No. While Not answered is chosen and a current model guess exists,
one note line follows from `alongside.form-guess` ("Cadence guesses Yes. Planning uses
the guess until you choose.") with a Use the guess button that fills the select; Save
stores it like every other field. Ticket 360: the note also shows whenever the question is
open (`alongsideQuestionOpen`: not answered, guessed yes), the same rule every other
surface asks under. With the flag off, and on Cadence for Mac until
Ticket 363, the form has no alongside field and saving keeps the stored answer. While
the flag is on and Details and Settings is open, the Behavior record's one Where
suggestion line moves below Where in the form; it returns to the record when Details
and Settings closes. The same line also states a guessed Where for a Behavior with
Where Not set (`alongside.where-guess`, for example "Cadence guesses this happens at
Home. Planning uses the guess until Where is set.") with Review Where and Dismiss.
Ticket 383 (D37): on the web the guessed line shows whether or not Completion places is
on, and Dismiss works in both states. With labels off the line is the only part of the
Completion places state that shows: no marker line, I'm here, marker prompt or label
count. Cadence for Mac still shows the guessed line only while labels are on. Bench:
`composite.behavior-form` and `composite.behavior-place-assist`.

Timezone is managed in Settings and should not be shown as a separate panel in
the behavior creation form.

Public launch includes a short first-run onboarding flow. It reuses the same
behavior form, notification permission control, import entry, timezone
settings, and Travel settings rather than creating a separate onboarding product.

## Recurrence editor

Support:
- Daily
- Every N days
- Weekly on selected weekdays
- Every N weeks on selected weekdays
- Monthly on day N

Use segmented presets first, with advanced options below.

The Recurrence editor should be an unframed form section, not a boxed panel.
Use smaller subsection heading text for options such as Every, On, and Day.

Do not expose raw cron syntax.

Do not use natural language parsing in v1.

## Reminder editor

Behavior-specific fields:
- Browser notifications enabled, default on
- Email reminder toggle, default off
- Reminder offset:
  - At scheduled start
  - 15 minutes before
  - 1 hour before
  - 1 day before
  - 3 days before
  - Custom minutes/hours/days if easy

Browser notification permission is managed globally from Settings. The Settings
save control should call the browser permission request from the user's click
when permission is still undecided, save a subscription after permission is
allowed, and show factual unblock copy when the browser reports permission is
blocked.

Behavior-level browser reminders represent intent for that behavior. They rely
on devices enabled in Settings; if the current device is not enabled or browser
notifications are blocked, the behavior remains trackable.

The Reminder editor should use the same unframed form-section treatment as the
Recurrence editor. Use a plain section heading and smaller subsection heading
text for options such as Reminder offset.

## Connector completion (Tickets 317–319 and 324, D28)

Shown only while `CADENCE_CONNECTOR_COMPLETION` is on.

- **Behavior settings (web):** The Connectors section lists each connected completion
  source (starting with Hevy) as a compact collapsible row showing its provider icon,
  name and current status (Off, the linked routine title or count, Any workout, Needs
  save, or Unavailable), matching Connected sources in Settings. Rows start closed unless
  they need attention (fenced or unavailable) and expand to configure and save the link.
  It appears under an active Behavior's settings, beside Note shortcuts, only when at
  least one completion connector is connected. Off by default. Options in order: Off,
  Chosen routines (routine checkboxes read live from Hevy, titles never stored), Any
  workout. A routine linked to another Behavior is disabled and names it. Any workout is
  disabled while another Behavior holds it, with "One Behavior can use any workout." With
  routines chosen and another Behavior on any workout, the section says a workout from
  these routines also counts for that Behavior. When Hevy's list was read completely and a
  linked routine is missing, it says "1 linked routine is no longer in Hevy." Past 200
  routines it says "Showing the first 200 routines from Hevy." A link saved for another
  Hevy account auto-opens and says to save it again. Save Hevy link saves only that
  connector's link. A linked Mac shows the same control (Ticket 330); a Mac in local mode
  does not.
- **Behavior creation (web, Tickets 329 and 445):** Create behavior shows the same
  Connectors section with compact collapsible rows after reminders, under the same
  conditions, with "Saved when you create the Behavior." and no separate save button.
  Save behavior creates the Behavior, then saves each enabled connector link. The
  confirmation says "Behavior created and linked to Hevy."; a refused or failed link keeps
  the Behavior and says to set the link in its settings. A linked Mac shows it too
  (Ticket 330): it syncs first, so a Behavior created on the Mac exists on the account.
- **Timeline rows (web and Mac):** a Completed row whose latest status event is the
  connector's shows a muted line under the title: "From Hevy", or "From Hevy · 2
  workouts". Expanded, any row with attached workouts lists each workout's start and end
  time, with or without the label. Changing the status with the existing buttons removes
  the label at once. No new control, route, modal or settings page. The Mac shows the
  label without workout times until Ticket 320.
- **Hevy panel:** beside the connection state, "Last checked for completed Behaviors
  <date, time>." or "Not checked for completed Behaviors yet." No notification announces
  a connector completion (D28.6).
- **Count a workout by hand (web, Ticket 324):** an expanded Unresolved row of today
  whose Behavior has no enabled Hevy link offers "Count the 6:05 PM Hevy workout" for
  each of today's ended workouts of 5 minutes or more that no row in view shows, while no
  any-workout link exists. One text button per workout, above the time tracker. It marks
  the row Completed as the user's own mark and lists the workout. A refusal shows one short
  line under the buttons. If the mark lands but the workout time does not, the row says
  "Marked Completed. The workout time was not saved. Try again." and keeps the button; a
  retry attaches the workout alone. No label "From Hevy": the mark is the user's. The Mac has no
  count control yet.
- **Behaviors review (web):** a linked Behavior with matched workouts shows "Timing: On
  schedule 6 of 9. Usually 40 min later." beside the existing counts. No streaks, scores
  or charts.

## Behaviors screen

Behaviors is the primary behavior object surface. It combines recurring
behavior setup, compact active behavior metadata, range-based adherence, and
behavior date review. This is a UI composition change only: it must not add
schema, stored statuses, duplicate resolver logic, or date/time mutation for
occurrences.

Overall adherence appears near the top of the Behaviors screen with compact
7 / 30 / 90 day underlined text-action range controls directly above the
overall calendar inside that same area. The overall calendar remains passive;
selecting days for correction starts from an individual behavior row.

When a Period covers a day in the selected range, one muted line under the status
counts reads, for example, "Outside periods: 85% (17 of 20). In periods: 20% (1 of
5)." (Ticket 369). Each rate is Completed over Completed plus Not Completed; a side
with nothing resolved reads "nothing marked". The analytics resolver writes the line.
No other number changes, and the line is absent when no Period overlaps the range.

Show active behaviors first as compact unboxed rows.

The behavior creation form should be available from the Behaviors page without
pushing existing behavior cards far below the first viewport. When behaviors
already exist, keep creation behind a simple in-page disclosure. When no
behaviors exist, the creation disclosure may open by default.

Each behavior card/list item should keep the repeatedly used review information visible:
- Title
- Range-based adherence label plus Completed and Not Completed counts when occurrences exist in the selected range
- A per-behavior calendar/heatmap sized to the row
- Archive behavior at the end of Details and Settings
- Restore for archived behaviors
- Details and Settings

The Details and Settings disclosure should reveal lower-use behavior
configuration fields such as category, scheduled times or ranges, recurrence
summary, reminder indicators, and description when present, then expose the
existing edit form. These characteristics should not take over the collapsed
behavior row.

Behavior records should not draw a perimeter border. Separate adjacent
behaviors with a single quiet divider line, and keep borders only on real
fields, controls, and status labels. Archive behavior belongs at the end of
Details and Settings for active records; on desktop, align it with the
Save/Cancel footer row on the opposite side of the settings area. Restore
remains available from archived records. Archive uses the Rust Signal danger
text-action, while Restore uses the primary underlined text-action rather than
bordered button chrome.
Separate behavior settings edits from behavior date review:

- Details and Settings opens the existing behavior metadata and edit form
  for recurring behavior configuration: title, description, category,
  recurrence, schedule, reminders, and active/archive state.
- Behavior date review opens from a selected non-empty per-behavior calendar
  cell and is for reviewing or correcting dated records only.
- Non-empty per-behavior calendar cells should expose action scent through
  accessible labels or titles such as "open day review"; empty cells remain
  passive.
- Behavior date review displays Date of behavior, Time of behavior, Status, and
  Note as plain rows.
- Date of behavior and Time of behavior are display-only in date review.
- Status and note correction controls stay hidden behind a per-occurrence
  Review disclosure until the user chooses to review that occurrence.

Behaviors of Opportunity: running Behaviors that are available as an opportunity
and have no fixed schedule sit in an Opportunity group directly below the running
list, open by default and hidden when empty, like Not running. Paused or ended ones
go to Not running. Their records show "Done N times" for the selected range, the
per-behavior calendar and average tracked time, and never an adherence percentage.
A scheduled Behavior that is also an opportunity stays in the running list with a
muted "Opportunity" word beside its title. Overall adherence counts scheduled
Occurrences only; when added Occurrences were Completed in the range, a muted
"+N opportunity Completed" line follows the counts.

Archived behaviors should not appear in the main active behavior feed or on the
timeline. They should sit at the bottom of the Behaviors screen behind a
low-priority Archived behaviors disclosure with a count, where Restore remains
available.

Archive and Restore change the behavior's durable active state and mark the
occurrence/reminder graph stale in one transaction. If either write fails, both
roll back. After that transaction commits, the behavior-state change remains
successful when immediate repair fails because background processing can retry
from the durable stale marker.

Category editing belongs in Settings.

Ticket 123 implements category create, rename, optional
plain-text description, reorder, and confirmed delete controls to Settings on
web and desktop. Deletion shows the affected Behavior count and moves those
Behaviors to No category while preserving their history. Reuse native fields
and existing text actions.

Ticket 304 puts the list in a closed drawer. The Categories title and its one-line
purpose stay in view; an **Edit N categories** button below them opens the list
(**Edit 1 category** for one, **Add a category** when there are none). Each category is
one line: a drag handle labelled "Reorder <name>", the name, and **Edit**. **Edit** opens
the unchanged name, description and delete form under its line. Dragging the handle
with a mouse or touch moves the category, and the new order saves on drop. Arrow Up and
Arrow Down on a focused handle move it one place and save each move. The status line
announces each move ("Fitness moved to position 2 of 8."). Handles are absent with one
category and inactive while a draft is open or a save runs. The service checks each
move against the same expected category snapshot as other category edits; a stale
snapshot is refused, the list reloads in its stored order, and the refusal is shown.
Move up / Move down are removed.

Ticket 124 implements compact Category and Sort selects to
Behaviors. Category offers All categories, No category, and owned categories.
Sort offers Scheduled time, Name A–Z, and Category. Controls affect active and
archived lists; archived results stay in their disclosure. Show matching/total
counts and Clear filters. Keep overall analytics scope explicit and unchanged.
Preserve drafts and selections through in-screen updates. Stack controls on
narrow screens. Detailed lifecycle and empty-state criteria live in Ticket 124.

### Sub-behaviors on Behaviors (Ticket 349)

- A parent can use named shared times or no schedule. Its Behaviors page shows
  each child's recurrence and times. Removing the parent schedule asks for confirmation
  and preserves the effective times of each follower.
- A child can follow selected shared times or use the ordinary schedule editor.
  Choosing an independent schedule allows multiple recurrence rules and times.
  A parent never appears as a child, even when empty.
- Behaviors list: a routine shows **Sub-behaviors (n)** (open `<details>`) with its
  steps nested in sibling order. The routine row shows rolled-up Adherence, Completed,
  Not Completed and "Full routines x of y"; each step keeps its own adherence,
  calendar and settings. The category filter keeps a routine visible when a step
  matches.
- A saved routine's Details and Settings (`SubBehaviorManager`): Up / Down (saved at
  once, reverted on error), Detach, New sub-behavior and Add an existing behavior.
  Run controls are hidden on following steps.

## Behavior review details

Default range:
- Last 30 days

Show:
- Overall adherence at the top of Behaviors
- Completion-intensity calendar heatmap for overall adherence
- Date range selector: 7 / 30 / 90 days as underlined text actions. The current
  range uses primary black text, and inactive ranges use readable muted text.
- Completed and Not Completed counts by behavior
- Per-behavior chart or calendar heatmap
- Tracking-since date for each behavior count row in MM-DD-YY format, plus a
  start marker in that behavior's calendar when the start day is inside the
  selected range
- Full completion, partial completion, and not completed day states for behaviors that can occur multiple times in one day
- Behavior date review for correcting individual statuses and notes
- Top summary Unresolved count when the count is greater than zero
- Optional compact resolved counts by category
- Default adherence rate
- Conditional `Average tracked time` inside existing per-behavior outcome
  metadata when the selected range contains one or more stopped-session
  occurrence totals

The Behaviors screen's review area should read as one sparse report surface. Avoid boxed
section panels around Overall adherence, the calendar, Behavior counts, and
Category counts. Use single horizontal dividers where separation is needed.
The overall calendar belongs inside the Overall adherence area. The date range
selector sits directly above that calendar. The overall adherence label uses a
colon, and the percentage sits immediately after it on the same unbroken header
line at desktop widths. The selected date range appears directly underneath in
compact muted month-day wording. The range selector, calendar, and vertically
listed legend form one cluster aligned to the right edge on desktop.

The overall calendar is a passive adherence summary, not the correction entry
point. Later corrections start from a behavior row: selecting a non-empty
behavior calendar cell opens a compact Behavior date area inside that behavior
row. Its heading should be explicit, such as Review selected day, rather than a
generic Review label. The behavior date review should list only that behavior's
occurrences for the selected local date when rows exist, including Completed,
Not Completed, and Unresolved rows. It should use plain text labels for Time of
behavior, conditional Tracked time, Status, and Note rather than chips, and empty notes should read as
italic No note. Correction controls stay hidden behind a per-occurrence Review
disclosure until the user chooses to review that occurrence. Inside the
disclosure, Change status and the Completed / Not Completed actions should sit
on one row when space allows. A resolved occurrence also exposes Clear decision
in this behavior-date context, returning it to Unresolved. An expanded,
just-decided Timeline occurrence exposes the same correction as Unmark; Needs
decision does not expose it as a global action. Both labels use the same status
service and restore only still-future reminders. The inline Note form follows
the status controls. `Reset tracked time` appears in this same disclosure only
when the occurrence has stopped or running timing data. It deletes timing
sessions and refreshes the review without changing Status or Note. Do not use
internal divider lines that visually compete with the behavior-row separators.
Do not add bulk edit, all-time search, automatic suggestions, AI coaching, or
gamified language. Do not render an empty review panel when the selected
behavior day has no occurrences.

Default adherence excludes unresolved occurrences. When shown, the top summary
Unresolved count matches the Timeline Needs decision count: active unresolved
occurrences before the current local day, regardless of the selected Behaviors range.
Hide the top summary Unresolved row when the count is zero.
Current-day unresolved occurrences can still show as unresolved in heatmap
cells and behavior date review rows. Do not render an Unresolved row in
per-behavior or category count grids.

Overall calendar cells use completion intensity for completed share: 100%
Completed uses the full primary blue, and lower completion shares mix that blue
with the background in the same proportion. A 50% completed day should appear
as a half-strength blue cell. A day with resolved occurrences but no completed
occurrences uses the red accent treatment. Fully unresolved days use the
neutral unresolved treatment.

Behavior count rows should be divider-separated rather than boxed. Their
Completed and Not Completed labels align vertically with numeric values in the
same left-start value column used by other behavior-row metadata, and visible
count rows use the same compact vertical spacing as the metadata inside Details
and Settings. Behavior calendar cells with occurrences are selectable; empty
cells remain passive.
Behavior categories appear as plain metadata text inside Details and edit
settings.

Overall and behavior calendar cells show a compact date label on hover or
keyboard focus while preserving the longer accessible label for screen readers
and native titles.

## Data controls in Settings

Account and data uses three closed disclosure rows, in order: Export data,
Import data and Restore data. Use the Settings indicator and level-three
headings. Keep all three independent. Load history on first open, preserve
previews when collapsed, and offer a retry when history fails.

Export data has one format selector, format guidance, Export options and one
Download action. BehaviorLog is first and supports import and restore.
CSV and JSONL offer snapshots. App JSON includes saved locations. Before
BehaviorLog or App JSON downloads, disclose title, description, schedule and
reminder history. Export options holds the range (All time by default, 7,
30 or 90 days) and unchecked archived behaviors, notes and exact timestamps.
Download uses the current controls directly. Opening Settings reads no export.

BehaviorLog import lives in Import data as a sparse ledger panel.
The section accepts `.behaviorlog.zip` uploads, shows validation errors and
warnings before any product write, shows dry-run counts, privacy notes, note
sensitivity warnings, intervention preview counts, passive imported
intervention storage counts, dropped/redacted intervention field summaries,
unsupported field counts, imported-note record counts, inline occurrence-note
fill counts, and merge actions, and requires explicit confirmation before
applying create-only or supported user-approved merge plans.
If high or restricted sensitivity notes would be imported, apply controls must
also require a dedicated privacy acknowledgement. Do not add generalized notes
browsing or intervention-to-reminder writes in this screen.

Import and restore enforce the 3 MiB bundle limit before submission and on
the server. See `docs/EXPORT_FORMATS.md` for entry and compression limits.
Apply submits the base64 archive once. Action state carries only
the SHA-256 fingerprint of the exact previewed archive bytes.

Import apply controls must remain bound to the persisted accepted merge-preview
run currently being reviewed. The server first verifies the submitted archive's
SHA-256 against the accepted raw-archive fingerprint, then authoritatively
re-parses and verifies matching bundle, local-data, and combined preview
fingerprints before any write. When that verification
refuses an unaccepted, stale, altered, or mismatched preview, show the refusal
as an alert, retain the reviewed preview, and require the user to generate and
accept a fresh preview. Do not silently replace the reviewed plan or provide a
global bypass. Keep each Apply control disabled until the user has reviewed the
exact preview and completed every sensitivity acknowledgement required for that
preview; native required validation remains a secondary safeguard.

Restore data shows its own preview. Keep it separate from create-only and merge import,
show create/replace/archive/delete/keep/skip counts, highlight destructive
replace/archive/delete actions, show non-restorable account/provider/browser
fields, show note sensitivity and intervention redaction warnings, and display
the preview fingerprint needed for stale-preview refusal. Preview itself must
not present as a completed restore and must not write product records.

Restore apply controls should appear only after a valid restore preview. They
must require a fresh-backup checkbox, typed `RESTORE` confirmation, and a
separate high/restricted note sensitivity acknowledgement when relevant. The UI
should show stale-preview or unsupported-action refusal as an alert and keep the
preview visible for review. Keep Apply restore disabled until all applicable
gates are satisfied. Apply result or failure details should appear in the
Restore section history.

## Settings screen

Show:
- Profile/email from Google sign-in when available
- Planned under Ticket 334 (D31): Sign-in methods, to list, add and remove methods
- Timezone
- Notification permission status
- Control to request browser notification permission
- Global browser notification setting
- Global email notification setting if needed
- Lightweight category editing
- Data controls under Account and data
- Trust, Privacy, and Terms links for public-product account context
- Account deletion with export acknowledgement and typed confirmation

Web layout (Ticket 301, `docs/DECISIONS.md`, 2026-11-10). Settings has four
groups, in this order, each with a `text-2xl` title: General (Profile, Timezone,
Notifications, Categories), Connections (Connected sources, Connected apps),
Planning (Travel, Daily Brief) and Account and data (sign-in methods and data controls). A four-link section
index (General, Connections, Planning, Account) stays in view while the page
scrolls; on small screens it sits below the app header.

- Each connected source is one closed row: the provider's icon, its name, its
  kind and its state ("Not connected", "Connected · 3 calendars", "Connected · No
  calendars chosen", "Needs reconnection", "Not available here"). Opening the
  row shows the existing source panel.
- Travel, Daily Brief and Categories keep their title, one-line purpose and
  state in view. One button below them opens the controls: "Set up Travel" while
  off and "Travel settings" while on; "Set up Daily Brief" and "Daily Brief
  settings"; "Edit N categories" with the category count as state. Daily Brief
  has no separate Google Calendar panel: it reads the Timeline connection
  (Ticket 307).
- While a panel loads, its row or drawer says "Checking…". On a failed read it
  says "Status unavailable" and opens. A row or drawer whose state needs action
  opens by itself; the person can close it again. Each state comes from one pure
  function in `lib/ui/settings-sections.ts`.
- Each section has one heading: a row or drawer that shows the title hides the
  panel's own heading.
- Account and data includes the three data controls described above.
- Ticket 334, behind `CADENCE_SIGN_IN_LINKING`: Account and data starts with a
  Sign-in methods row ("Ways to sign in to this account"; state names the methods,
  such as "Google and email"). It lists each Google or Apple account and the email
  address. **Remove** asks in place ("Remove Google? It will no longer sign in to
  this account.") and shows only while another enabled way in remains. Email has
  **Change address** (or **Add email** when the account has no confirmed address):
  a field, **Send confirmation link** and **Cancel**. **Add Google** and **Add
  Apple** show for enabled methods the account lacks. One result line below the
  list; a taken account is refused without naming the other account, and a taken
  address gets the same answer as a usable one. Add, Remove and Change address need a
  sign-in within 15 minutes; otherwise Login asks the person to sign in again and
  returns them to the row.
- Delete account asks for the account address, or `DELETE` when the account has no
  address or an Apple Hide My Email relay address (Ticket 334).
- The page ends with one line of Privacy, Terms and Trust links, then Delete
  account as a plain link. It opens the existing deletion form unchanged.
- Links to `#timezone`, `#notifications`, `#travel`, `#categories`,
  `#connected-apps`, `#connector-*` and `#delete-account` open their row or
  drawer and land below the header and index, and stay there while panels above
  finish loading, until the reader scrolls, types or taps.
- Body text keeps its size. There is no horizontal scroll at 390 px.
- Web Settings shows no Note shortcuts control (Ticket 305 turns the feature on by
  default).

Desktop layout (Ticket 302). Mac Settings uses the same groups, index, rows and
drawers, with shared sections in the same group and order as web, and adds a
fifth group, This Mac (index link "Mac"), after Account and data.

- General: Local profile, then a Cadence account drawer (linked account,
  synchronization, conflict review, disconnect), Timezone, Notifications
  (macOS notifications with Reminder coverage) where web shows Notifications, and
  Categories.
- Connections: Connected sources as closed rows. Connected apps stays web-only.
- Planning: Travel and Daily Brief drawers.
- Account and data uses the same three disclosures with native file saving.
- This Mac: Local database, App updates and Setup guide.
- On a local Mac each source that needs an account is a closed row whose state is
  "Link a Cadence account" ("Not in this version" when the build has no
  hosted broker). Daily Brief shows the same state. The Cadence account drawer
  shows "Not linked" and opens with **Link a Cadence account**.
- The account drawer's state comes from `desktopAccountSectionState`
  (`apps/desktop/src/account/account-section-state.ts`). A sync conflict, a
  first-link choice, a revoked session, a required update or a sign-in error
  opens it by itself. While the shell's conflict cue shows, the section index and
  anchors sit 4rem lower so the cue stays visible.
- In-app navigation to an anchor inside a row or drawer (the conflict cue's
  `account-conflicts`, Timeline's `travel`) opens it and holds it in place.
- Legal links and Delete account stay web-only.

Saving (Ticket 303, `docs/DECISIONS.md`, 2026-11-10). Settings save as they change,
on web and on the Mac, which shares these panels:

- Every checkbox and select saves when it changes. A text field saves on blur or
  Enter, and only when its text changed: Home, including after **Use my current
  location** fills it. The fill moves focus to Home so the person can check the
  address first.
- Each section has one result line, its only live region (`role="status"`, visually
  hidden while empty): "Saving…", then "Saved", or one specific error that says what
  to do. A failed save puts the control back to its saved value and ends with "Your
  change was undone." Travel's main block, How you travel and Completion places are
  separate sections; the leave reminder switch and the Home marker report to the line
  of the section they sit in. Turning Travel estimates on carries the device location
  outcome in the same line ("Saved. Location access is off. …"), so nothing is announced
  twice.
- A control stays enabled while it saves, so focus stays on it. Saves run one at a
  time from the latest saved revision; calendar choices made during a save collapse
  into one save of the newest choice, then the calendar list reloads.
- Three kinds of control keep an explicit action: Timezone, because it reschedules
  future Occurrences; forms the person opens (the category editor, iCloud credentials,
  the Hevy key); and Connect, Disconnect and Delete account.
- Disconnect in every source panel asks first, in place: "Disconnect Google
  Calendar?" with a destructive **Disconnect** and **Cancel**. Focus moves to Cancel
  and returns to the button after Cancel. The trigger uses the destructive style, as
  Connected apps does.
- On the Mac, a save in progress and an unsaved Home or credentials draft hold an
  app restart through the existing desktop draft guards.

Desktop Settings additionally shows linked-account synchronization state,
conflict count and review, and disconnect choices. A conflict also exposes one
persistent shell cue that opens Settings with the Cadence account drawer open. Conflict rows show the Mac and account
values with radio controls for Use account version and Use this Mac version.
Keep both appears only when the resolver proves a complete identity-preserving
duplicate; no current conflict class qualifies. Disconnect offers Keep a local
copy and typed-`REMOVE` Remove account data. Results disclose exact local and
protected-backup paths. Revoked sessions direct the user to reconnect or
disconnect without blocking local tracking.

The public `/trust` page keeps durable product commitments separate from current verification evidence. It always shows all nine checks with text and symbols, exact UTC timestamps, scope, limits, and immutable evidence links. Passed requires a valid, fresh snapshot for the current source commit and both deployments. Feed failures show a validated cached copy as Stale, or Unavailable when no validated copy exists.

Timezone detection should use the browser/OS timezone exposed by `Intl.DateTimeFormat().resolvedOptions().timeZone`; do not request geolocation or location permission. Settings should present one native select of IANA timezones whose selected value is the stored timezone; the select is the only "current timezone" display, with no separate stored or browser-detected value rows. Each option reads as a place ("New York") grouped by region, and its value stays the IANA name (Ticket 309). When the detected browser timezone differs from the current selection, show a single quiet "Your device is set to {place}." line with an inline Use device timezone action; when they match or detection is unavailable, show nothing. If the browser cannot enumerate timezones, fall back to manual IANA timezone entry. Before submit, Settings should state that saving a timezone updates the profile and active behavior schedules, then resyncs future unresolved occurrences while preserving past and resolved history.

Do not include a test notification button in v1.

Do not include destructive data actions in v1 except the explicit public-launch
account deletion path and dedicated BehaviorLog restore work. Restore preview is
read-only; restore apply must require explicit review, backup acknowledgement,
typed confirmation, and stale-preview refusal before destructive writes.
The account deletion action should stay disabled in the client until both the
export acknowledgement and typed confirmation match, while server-side
validation remains authoritative.
Service-role verification and Auth deletion occur before sign-out. A failure
before deletion keeps Settings reachable and shows one specific recoverable
error. A successful hard deletion still redirects to Login if the later
current-browser sign-out cleanup reports that the deleted session is gone.

Notification, behavior archive/restore, and account-deletion action results
must use one concise live result per action. Successful results use status
semantics; failures use alert semantics. Do not announce the same message from
multiple live regions. After successful account deletion redirects to Login,
the `Account deleted.` status receives focus so the result is announced on the
destination page. Unsupported, blocked, dismissed, or otherwise unsuccessful
notification-enable attempts use alert semantics; passive availability details
and successful saves use status semantics.

## Offline UI

Offline support is not part of v1.

Future offline behavior is tracked in `/docs/FUTURE_UPDATES.md`.

## Retained archive notes (Ticket 125)

Each active-to-archived transition records a dated archive entry, even when its
optional note is blank. Restore and subsequent archives retain earlier entries.
Archive note text is separate from the Behavior description and Occurrence Notes.
While archived, users can edit or remove any entry's note. Removal clears its
text without deleting the archive entry. Existing archives receive no invented
history. Text is trimmed, limited to 2,000 UTF-16 code units, and stored with the
archive mutation in the existing atomic Behavior write. Failed writes preserve
the draft; stale revisions cannot overwrite newer notes.

The shared web/desktop interface places Archive note (optional) beside Archive
behavior in Details and Settings. Archived details show dated Archive history
with Save note and Remove note actions. No predefined reasons or automatic
archiving rules are added.

## Note shortcut controls (Tickets 126–128)

Existing Behavior settings contain a Note shortcuts section with proposed text
(Accept/Edit/Dismiss) and accepted text (Edit/Remove). Since Ticket 305 it has no
enable switch and no Find repeated Notes action, and Settings has no Note shortcuts
control on web or Mac. The section explains that saving the same Note on three
Occurrences of the Behavior produces a suggestion, and that accepting it puts it above
the Note field. If the retained account switch is stored off, the section says Note
shortcuts are turned off and keeps Remove available. Show request errors without
blocking ordinary Note entry; a failed match after a save never fails the save.
If shortcut reads fail, show an unavailable notice and disable those controls.
Keep the tracking screen and ordinary Note entry usable; mutation failures remain errors.

Day notes have no Behavior settings, so their pool (Ticket 292) is reviewed in a Day note
shortcuts drawer in Settings, General, after Categories, on web and Mac. It uses the same
review controls with no switch: the drawer shows its title, one-line purpose and a state
line ("On", "On · 1 suggested · 2 accepted", or "Off for this account"); an empty pool
says no suggestions exist yet. Its accepted shortcuts appear only above the day-note field.

Only accepted shortcuts appear above the existing Note textarea on Timeline,
Needs decision, and Behaviors selected-day review. Buttons fill an empty draft
or append a newline and text to a nonempty draft. They never replace text,
submit, change status, or send reminders. Insertion increments the existing draft
revision, including while Save note is pending. Keep keyboard focus usable,
44px mobile targets, plain text rendering, labelled inputs, and result announcements.
Preserve unsaved shortcut edits on failure. Hide quick-fill/proposals when off;
keep management available so users can remove retained text. No new navigation
or modal is needed. Cloud consent must not appear enabled before provider acceptance.

### Desktop storage and update controls (Tickets 129 and 131)

Local database Settings shows verified before/after bytes including recovery files.
Deleting the exact repair backup requires a checkbox acknowledgement. App updates
shows the automatic-download preference, download progress, plain-text release
notes, and separate download/install/restart actions. A nonmodal notice opens
review inline, preserving the mounted editor. Later snoozes one release for 24
hours. Restart offers Keep editing or explicit draft discard when necessary.
These controls use existing square layouts and text actions. Web and marketing
are not applicable; future mobile implementation remains deferred.


## Behavior planning inputs (Tickets 142–143)

The shared create/edit form places optional Intended duration (minutes) and End date inputs under Schedule. Use native number/date controls and the existing line-led styling. Explain that Cadence plans with the intended duration until the Behavior has 3 tracked completions and with tracked time after that, and that archiving starts at midnight on the chosen date. Timeline details show one duration line (Ticket 366): "Intended: 30m" with Change; "Usually 5m · Based on 2 tracked completions" with Set intended duration; "About 20m · Estimated from description" with Set intended duration; and, from 3 tracked completions, "Usually 22m · Based on 10 tracked completions · Intended 30m" with no action. The intended part appears only when one is set. Timeline and Behaviors show an accessible persistent notification for automatically archived Behaviors, with history preserved. Restore clears an expired end date and the current notification.


### Daily Brief recipe workbench (Tickets 156–158)

The development workbench identifies Daily Brief and its recipe/policy versions.
Separate native controls select context inputs and duration sources. Unsupported
historical completion marking times are independently selectable; actual finish capture remains unsupported. Input selection never overrides
model-data consent or recipe prose policy. Controls link to existing glossary terms.
The inspector explains exclusions, duration selection and sample coverage; the
horse bubble omits routine connector/history diagnostics. The shared bubble keeps
read-only suggestions, source links, expiry, dismissal and accessible status text.

### Daily Brief recovery, tips and travel (Tickets 168–174)

The shared horse bubble keeps its states: loading, ready and a notice with one
labeled retry. Notices name the outcome plainly: still being prepared, request
limit (retry disabled until the server's wait passes), took too long, offline, sign
in again, changed while prepared, retry limit reached, did not finish loading,
already started but not shown here, timing expired ("Get a fresh brief") and Timeline
changed ("Refresh brief"). Close stays a 44px control in every state.

A ready brief may add two quiet sections below the text, separated by a hairline:
"Pattern tip" (the model's tip plus a muted deterministic evidence line and one
limitation) and "Travel" (up to four calculated lines: travel-created Behavior
overlaps, up to two departures, then the return or an unknown-return note, then a muted
"Calculated by Cadence · Google Maps · {time}." line). Since Ticket 272 the departure and
trip-home lines are the departure model's line forms, which name the event, including
"Last estimate" after expiry and the late forms; the block does not disappear when an
estimate expires. A hypothetical option that overlaps
travel adds "This time overlaps planned travel." No new buttons; no apply action.
When the model's facts held weather trips (Ticket 219 stage 2), a muted Open-Meteo
credit line ("Weather data by Open-Meteo.com (CC BY 4.0)" with site and licence
links) follows the text, unless the Travel section already shows it.

Recipe 1.1 briefs (Ticket 184 candidate) show options as "Suggested time: 7:00 AM–7:20 AM."
Tips from logging lanes (late logging, marking times, decisions with no record,
corrections) use the label "Logging tip"; others keep "Pattern tip". The evidence line
sits indented under its tip behind a hairline left border. Recipe 1.1 omits the
"A pattern, not proof of a cause." limitation; the model still never claims a cause.
Recipe 1.2 briefs (Ticket 184 candidate 3) show each kind of advice under one label.
All moves share one "New suggested time" heading; each is a bullet such as
"Walk: 12:30 PM–12:50 PM → 1:10 PM–1:30 PM", with no reason line; the overview never repeats the move. Behavior names render as compact chips. On a
quiet day the bubble shows only the tip; with no tip either, no bubble appears unless
calculated travel content is present.
Recipe 1.2 fills omitted move suggestions only when the projected travel facts permit
that fallback. A `does_not_fit` occurrence receives no move; unknown or withheld travel
conclusions cannot restore a move the model omitted. The planner still receives no
travel facts, and a suggested time never proves that travel fits there.
A "Setup tip" (recipe 1.2, written by Cadence) asks for a typical length for a Behavior
with none, with its reason as the indented evidence line.

Settings adds two checkboxes below Calendar timing, each with an exact disclosure
paragraph, shown only when the server's recipe uses the source (or in development):
"Include reminder delivery history" and "Include Notes on Not Completed Occurrences".

The workbench adds an Analysis scenario select, an Analysis lanes fieldset per
configuration (lane checkboxes with their questions, "Allow one pattern tip", and
"Tip cooldown days"), and an Analysis summary beside each result listing lane states,
reasons and tip-selection decisions. Maximum words accepts up to 180 for 1.3 configs.

## Historical completion times workbench control

The Recipe inputs fieldset includes an independent native checkbox named
Historical completion times. It replaces the disabled finish-time placeholder.
History days scopes its samples. Existing spacing, typography, surfaces and
responsive columns remain. The inspector shows selected summary counts, ranges,
mark-time semantics and exclusions; deselection removes timing facts. Actual
finish capture remains unsupported and no generation occurs when toggling.

## OAuth consent and Connected apps (Ticket 227)

`/oauth/authorize` validates the client request and redirects to the protected
`/oauth/consent` page. The page uses a single narrow column, native checkboxes,
and existing underlined Allow and Deny actions. It displays the client name,
browser-loaded logo when supplied, verified/unverified label, redirect host,
and signed-in account. Read is required. The page offers every advertised write
permission, including writes the client did not request; each starts on and can
be switched off independently (Ticket 259). Permissions the client already holds
are marked "(already granted)". Read disclosure includes sensitive notes and
names excluded Calendar, travel, Daily Brief, and email data. Persistent access
is disclosed when requested. Errors ask the user to restart from the client.

Settings includes `ConnectedAppsPanel` at `#connected-apps`, reusing the
single-column `SettingsPanel` stack. Grant rows show the client, verification,
plain-language permissions, connected date, and last use in the user's timezone.
Disconnect has an app-specific accessible name and announces success or failure.
A closed native Recent activity disclosure shows the latest twenty operations,
times, and outcomes without payloads. Empty and failed loads have distinct text.
Controls have 44px minimum targets; long client names and hosts wrap at 390px.

## Cadence Needs decision view in an AI client (Ticket 434)

The "Cadence Needs decision" view is served at `ui://cadence/needs-decision/v1.html` for
the tool `show_needs_decision` (MCP Apps, D44). It is behind `CADENCE_MCP_APPS`, off in
production. Contract: `docs/MCP_CONTRACT.md`, "`show_needs_decision`". Its rows, note
editor, write rules, refusals, read-only state and offline rules are the Day view's, in
the next section.

What it shows, top to bottom:

- "Needs decision", and the count that is left: "4 earlier items need a decision", "More
  than 100 earlier items need a decision", or "Nothing earlier needs a decision." The
  count covers the whole 90-day lookback, including days not loaded.
- "Reconnect to allow changes" when the grant has no write scope, and one alert line when
  something was refused.
- One section per day, newest first, headed by its date, with the day's rows.
- "Load earlier days" while earlier days remain. It adds five days under the ones shown.
  If they do not load, the days shown stay and the view says "Not loaded. Earlier days did
  not load. Try again."

A decided item stays in place with its status for the rest of the day, as in the app's
Needs decision, so one more click changes it. The count drops at once. A routine slot
marks only the steps listed under it: a step decided on an earlier day does not change.
After a write the view reads every loaded day again.

Bench: `/design-system?preview=mcp-needs-decision-view`.

## Cadence Behavior preview in an AI client (Ticket 435)

The "Cadence Behavior preview" is served at `ui://cadence/behavior-preview/v1.html` for the
tool `preview_behavior` (MCP Apps, D44). It is behind `CADENCE_MCP_APPS`, off in
production. Contract: `docs/MCP_CONTRACT.md`, "`preview_behavior`". Its offline rules are
the Day view's, in the next section.

What it shows, top to bottom:

- "Proposed Behavior" or "Proposed changes", and the Behavior's title.
- "Reconnect to allow changes" when the grant has no `cadence.behaviors.write`. The details
  stay readable and every control leaves.
- One row per detail that would be saved: schedule, opportunity, length, reminders, end,
  category, parent and description. A changed row also shows "Was:" and the earlier value.
- The steps of a routine, numbered, each with "Follows parent" or its own schedule.
- Inline edits: title always; time for one schedule with one exact time; weekdays for one
  weekly schedule; the opportunity setting for a scheduled Behavior outside a routine.
  Anything else needs the full form in Cadence or another request to the AI client.
- One primary button. "Create Behavior" or "Save changes" saves exactly the details shown.
  After an edit it is "Update preview" instead, until Cadence has checked the edit. "Undo
  edits" returns to the first proposal.

After a save the view says "Behavior created." or "Changes saved." and has no control left.
An update that matches what Cadence holds says so and offers no save. A conflict checks the
proposal against the current Behavior, says "Not changed." and waits for a new click. If a
create's reply is lost, the same button sends the same request and creates no second
Behavior. A proposal already used with other details offers no save.

Bench: `/design-system?preview=mcp-behavior-preview-view`.

## Cadence adherence view in an AI client (Ticket 436)

The "Cadence adherence" view is served at `ui://cadence/adherence/v1.html` for the tool
`show_adherence` (MCP Apps, D44). It is behind `CADENCE_MCP_APPS`, off in production.
Contract: `docs/MCP_CONTRACT.md`, "`show_adherence`". It writes nothing, so it works on a
read-only grant and never asks to reconnect. Its offline rules are the Day view's, in the
next section.

What it shows, top to bottom:

- "Adherence" and the dates, "November 19 to 25 · Read-only". Years show when a date is
  outside the current year.
- "7 days" and "30 days", both with today included. Neither is selected for dates the person
  named. If a range does not load, the one on screen stays and the view says so.
- Three figures: adherence as a whole percent, completed of resolved ("19 / 24"), and
  "Unresolved (excl.)". Adherence is "—" when nothing is resolved, never 0%.
- "Period split" when a Period overlaps the range: "Outside Periods" and "During" the one
  Period's label, or "During Periods" for several.
- One row per Behavior with its rate, its counts and a Monolith Blue proportion bar, most
  resolved first. Eight show until "Show all".
- "Added opportunities completed: 3 (counted apart)." when there are any.

No streak appears anywhere. Bench: `/design-system?preview=mcp-adherence-view`.

## Cadence day view in an AI client (Tickets 377 and 437)

Updated in Ticket 389 with note-saved confirmation, the "Edit note" cue on rows with a
saved note, and a 15-second tool-call timeout / read-only fallback for stalled or uncoded
scope errors.

This section describes what v1 and v2 share; "Day view v2" below lists what v2 adds.
`show_day` opens v2. v1 stays served for a host that still holds the older descriptor.

The "Cadence day" view is one HTML file that Cadence's MCP server serves at
`ui://cadence/day/v2.html` (v1: `ui://cadence/day/v1.html`) and an AI client draws in a sandboxed frame (MCP Apps, D36).
Source: `packages/mcp-views`. The server reads the built file from the generated module
`lib/mcp/apps/day-v2-view-html.ts` (v1: `day-view-html.ts`). It is behind `CADENCE_MCP_APPS`, off in production.
Contract: `docs/qa/2026-11-26-mcp-apps-spike.md`, "Frozen `show_day` contract".

What it shows, top to bottom:

- "Today" with the date under it, or the date alone for another day. The date comes from
  the server's `local_date`.
- The day note under the label "Day note". Absent when there is none. v1 only shows it.
- Needs decision as one line of text: "4 earlier items need a decision", "1 earlier item
  needs a decision", or "More than 100 earlier items need a decision" when the server says
  more exist. No line at zero. It never expands and has no control.
- "Reconnect to allow changes" when the grant has no write scope.
- One alert line when a change was refused.
- The day's rows in the server's order, or "Nothing is scheduled for this day."

A row shows the time, the Behavior title and, below them in small grey text, what applies
of: the status when the row is Completed or Not Completed; "From Hevy" for a connector
completion; "Added", "Added from Daily Brief", "Added in Chat" or "Added by a connected app"
for a row whose origin is opportunity; and "Alongside" only when `alongside` is `true`.
A moved item shows the time it sits at today. A saved note shows as text under the row.

Each row has Completed, Not Completed and Note (labeled "Edit note" when the row already
has a saved note). The current status is a filled button with `aria-pressed`. Clicking it
again returns the row to Unresolved. A connector completion uses the same buttons; the
view never presents it as the person's mark.

A parent Behavior slot is one row: a disclosure triangle, the time, the title and the
server's progress ("1/3"), or the status once every step shares it. It starts closed.
Completed and Not Completed mark the whole slot. Open, it lists each step once as an
ordinary row, indented. A step never appears outside its slot.

Note (or Edit note) opens one inline editor under the row. Opening another closes the
first. The field grows with its text. Save note and Cancel sit below it. After Save note
succeeds, the editor closes and the row shows "Note saved." (or "Note removed." when
cleared) in muted italic until the next action. There is no modal and nothing scrolls
inside the view.

Rules the view keeps:

- It computes nothing. Order, grouping, progress, statuses and the count come from
  `show_day`. Times are formatted from the server's values in the server's timezone.
- A click is the person's confirmation. Each write carries the displayed precondition and
  an idempotency key. After a write the view reads the day again.
- Conflict: the view reads the day again and shows "Not changed. This changed somewhere
  else. Check it and try again." It sends nothing again without a new click. After a
  refused note save the draft stays open and the note saved now shows above it.
- A note save sends the revision read when the editor opened. If the day was re-read since
  and the saved note still reads the same, it sends the newer revision. If the saved note
  changed, the save is refused as a conflict. The field is read-only while a save is sent.
- Rate limit: "Not changed. Too many changes for now. Try again in 8 seconds." The controls
  stay off for that time.
- No write scope, or a write refused, rejected or timed out after scope loss: the view
  bounds proxied tool calls to 15 seconds, re-reads the day on failure, and replaces every
  write control with "Reconnect to allow changes" when the grant lacks write scope (or when
  the host strips `_meta` and reports `insufficient_scope`). Reading and opening slots still
  work.
- After a successful write the AI client's model receives one line, such as "Morning walk:
  Completed (set by the person in the Cadence day view)". A note save sends "note saved"
  and never the note's text.
- Titles, notes and the day note are drawn as text. The view makes no network request,
  loads no file and stores nothing in the browser.
- No Periods, tracked time (Ticket 382), Calendar or travel data.

Layout: phone width first. Controls sit under the row's text. From 36rem of container
width they sit beside it. Every control is at least 44px high and wide. Colors, type and
radius follow the AI client's style variables and its light or dark theme, with Cadence's
tokens as fallbacks (`DESIGN.md`, "Cadence day view").

### Day view v2 (Ticket 437, D44)

- **Day note.** "Edit day note", or "Add day note" when there is none, opens the note
  editor in place, with Save day note and Cancel. It keeps every note rule above. A date
  that never had a note has no revision to send, so the view reads the day again first and
  treats a note that now exists as a conflict.
- **Move.** An underlined "Move" follows Note on today's Unresolved items that have one
  time. It is absent on a routine and its steps, a time range and a resolved item. It opens
  a block under the row: "Move for today only (schedule stays 6:00 PM). Free in Cadence;
  calendar events are not checked.", up to three free times as buttons, and "Undo move"
  when the item was moved. The free times come from the server when the block opens and
  again after each change. "No free time left today." when there are none. A moved row says
  "Moved from 6:00 PM". One block is open at a time.
- **Opportunities.** "+ Add opportunity to today" under the rows opens a list of the
  running opportunities, each with a time field, Add and Done now. It is absent without
  one, on another day and on a read-only grant. After an add the list closes and focus
  returns to its button. An added item that is Unresolved and has no note has Remove.
- **Refusals.** When a rule stops a move, an add or a removal, the view reads the day again
  and shows "Not changed." with Cadence's reason. Nothing is sent again without a new click.

Bench: `/design-system?preview=mcp-day-view` has every state below plus
`controls|no-free-time|controls-read-only|controls-conflict`. v1 alone:
`/design-system?preview=mcp-day-v1-view&state=normal|empty|read-only|conflict|rate-limit|rejected|stalled-read-only|connector|parent|opportunity|alongside|hostile|many-earlier|loading|unavailable&theme=light|dark&host=cadence|claude&layout=phone|desktop`.

## Daily Brief source choice (Ticket 306)

`DailyBriefSettingsPanel` shows, in order:

1. **Daily Brief**, a native checkbox.
2. **Plan around my connected sources**, a native checkbox, off by default and
   disabled while Daily Brief is off. With nothing connected it cannot be turned on;
   a choice already on stays enabled so it can be turned off. A line under it
   (`daily-brief-sources-coverage`) names the connected sources it covers and says a
   later source is covered, or says that nothing is connected yet or that every
   connected source is excluded.
3. **Advanced: choose sources**, a closed native `details` disclosure. It lists each
   connected source (Google Calendar, Outlook Calendar, iCloud Calendar, Hevy) as a
   checkbox, checked unless excluded and disabled while the one choice is off. Each
   row keeps its `aria-describedby` statement of what is sent and adds "Daily Brief
   uses it." while it is used, or a no-selected-calendars note. The reminder-history
   and Notes checkboxes follow when the server offers them.

The OpenAI paragraph and the desktop hosted-context line stay below. All controls
keep 44px targets and wrap at 390px.

## Daily Brief Calendar connection (Ticket 187, retired by Ticket 307)

Settings no longer shows **Google Calendar for Daily Brief** on web or desktop, and
`GoogleCalendarPanel` has no agent mode. Google Calendar for Daily Brief is the
Timeline connection's Google Calendar row under **Advanced: choose sources**. Its
statement (`daily-brief-google-disclosure`) names what is sent: today's event times,
timezone, availability and response for the calendars selected for Timeline, never
titles, descriptions, locations or attendees.

## Advisor schedule questions (Ticket 442, D47)

Show the proposed time, supported weekdays, effective date and “currently scheduled
at” time in both tip and standalone questions. Explain what the person moved, when
they started a timer or which pairing they accepted. Give the count and window.
Keep any location or overlap assumption specific. Withhold unsupported questions
without counting a decline. Trial, permanent change, decline and undo keep their
existing meanings.
