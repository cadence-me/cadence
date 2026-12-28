# User Flows

## Daily briefing in the horse bubble (Tickets 146–148)

After any required one-time feature/data-use setup, the first app opening of the
local day starts the briefing through existing sign-in. Cadence reads relevant
Behaviors, bounded completion history and authorized connected Calendar facts.
The server model writes the briefing; the existing Timeline horse presents it in
a text bubble. No prewritten summary or generated output requires user approval.

The user may ignore the bubble and keep tracking, or dismiss it. Neither action
marks a status or edits a Calendar event. Recommendations can describe changes,
but cannot execute them. Loading and failures do not interrupt the Timeline.
A dismissed pending result cannot reopen the bubble. An explicit retry follows a
failure without automatic retry loops. The once-per-local-day/install dismissal
policy is defined in `plans/first-external-consumer.md`.

Tips and travel (Tickets 170–173): a brief may carry at most one pattern tip when a
calculated finding bears on today; Cadence shows the evidence line beside it. Tips
repeat at most once per cooldown. Travel lines beside the brief come from existing
travel evidence and never regenerate the brief. Since Ticket 272 (owner decisions D1 and
D2, `docs/DECISIONS.md`, 2026-11-04) they come from the departure model, in the line
forms that name the event, so they match the Timeline's next-departure line. The block
no longer disappears when an estimate expires: a time older than 5 minutes stays,
marked "Last estimate … checked {time}". A late trip stays and says when you would
arrive. During the last event the trip home says when to head home; before that, a
known whole trip says when you are back. A trip after a late arrival says it has no time.
A trip leaves the block once it has arrived, and with no trips today there is no block.
There is no collapsed strip, and the once-a-day and dismissal rules are unchanged. Reminder
history and Notes need their own Settings disclosure; turning Daily Brief off revokes both.

Navigation during loading keeps the attempt; returning to Timeline shows its result.
An interrupted, failed or undelivered attempt shows a recovery notice with an
explicit retry, bounded per installation and day. Marking an occurrence after
delivery withdraws the brief and offers a refresh; expiry offers a fresh brief.

Account, date, disclosure and source changes fence pending content. Stale/partial
facts remain explicit. Linked desktop uses hosted account context and discloses
absent unsynced/local-only records; offline/account-free tracking remains usable.
The flow is implemented in source. `qa/in-app-daily-brief.md` records verification
and the remaining hosted, real-data and installed-desktop release gates.

## Travel setup and use (Tickets 162–165)

Settings and deterministic Timeline integration are implemented behind the provider
release gate. Live and installed acceptance remain open in `qa/travel-release.md`.

1. Travel setup explains automatic route queries, location recipients and expanded
   Timeline occupancy. The user chooses a transport mode and may save a base.
2. The user may enable foreground device location for the current origin. If they
   decline, Cadence requests a base for the immediate origin. With usable device
   and event locations, outbound advice needs no base. Without a usable base,
   only the final return recommendation is withheld and return time stays unknown.
   Known event-to-event legs remain available even when the immediate origin is
   unknown.
3. The user may add a designated location in the existing Behavior form. Calendar
   locations stay attached to their events. Missing/ambiguous points need correction;
   Cadence does not infer a home address. A Calendar event with a location is in person;
   one without a location is not travel and asks nothing (decision D12).
4. Opening relevant context or changing meaningful inputs computes usable route
   pairs proactively. No per-trip approval is required. The itinerary includes
   direct A → B → C legs using event locations, times and mode. Changes recompute
   the bounded itinerary. Current device position overrides a predicted origin for the next
   immediate departure. Never insert a base detour automatically. Add the final
   return leg only when a usable saved base exists.
5. Existing Timeline inspection shows departure, scheduled event time, return and
   availability when known. Magenta spans and overlap borders include all known
   outbound and event-to-event travel even when final return timing is unknown.
   Calendar location text offers Google Maps or a supported preferred-navigation
   link. Opening navigation remains the user's action.
6. Current travel evidence supports advisor departure/return recommendations after
   provider-use and model-disclosure requirements pass. Missing return evidence
   cannot produce complete-trip availability, but preserves known-leg advice and
   collisions. Expiry clears temporary evidence; foreground changes refresh within budget; it never erases saved locations or
   silently regenerates the daily briefing.

No route changes Calendar events, Occurrence statuses or scheduled times. Disabling
travel stops queries and clears estimates. Removing device permission clears its
sample and uses an available base for the immediate origin. Without one, that
origin remains unknown; known event-to-event legs remain available. Saved locations
remain until edited/removed. Web and linked online desktop share this flow;
offline/account-free desktop tracking stays
available. Native mobile is deferred. See `plans/travel-departure-discovery.md`.

## Day progress and optional Google Calendar context (Tickets 132–137)

The production Timeline places forward Occurrences beside a continuous local-day
axis. The current-time dot advances only within today's section. **Show more
days**, Notes, manual statuses, timing, and **Needs decision** keep their existing
flows. Midnight changes the visible forward range. It never deletes a record or
changes an Occurrence status.

When the deployment configures Calendar, the user opens Settings and chooses
**Connect Google Calendar**. Google consent is separate from ordinary Cadence
sign-in. Cadence requires the same Google identity as the signed-in account and
requests only Calendar-list and event read-only scopes. Planned under Ticket 335
(D31.5): for an account with no Google sign-in, connecting adds that Google account as
a sign-in method. A different identity,
denied consent, expired attempt, or revoked credential returns a factual state
without changing local Cadence data.

After connection, the user selects readable calendars and controls Timeline and
all-day visibility; each change saves as it happens (Ticket 303). The user can choose
**Refresh Calendar**, **Reconnect Google Calendar**, or **Disconnect Google
Calendar**, which asks once more before it acts. Disconnect removes the live server credential before attempting
Google grant revocation. A revocation failure tells the user to remove Cadence
from Google Account permissions. Other devices stop refreshing after they next
read the changed connection.

The Timeline reads selected events only for the displayed inclusive date range.
Each timed event has one marker at its start, or at the first visible boundary
when it began earlier. An overnight event continues into the next day without a
second marker. Hover, focus, click, or tap opens a persistent preview. **View
details** opens that event's modal drawer. Close or Escape restores focus.
Validated source links open outside Cadence.

An all-day control appears only when that day has visible all-day events. It
shows the first title and an additional count. **Dismiss** hides an item from
the current presentation. **Restore** brings it back. Neither action changes a
Google event or creates a Cadence status.

The UI distinguishes no selected calendars, no events, not loaded, stale,
incomplete, unavailable, and refresh failure. The web keeps only a short-lived
in-memory result. Desktop can show the last complete matching local snapshot
with a stale label while offline. A partial or failed refresh never replaces a
complete desktop snapshot as complete.

Both clients refresh on initial visible use, visibility return, and a 15-minute
visible interval. Desktop also refreshes on focused resume. Manual refresh skips
the freshness interval. Hidden or minimized desktop windows stop the recurring
timer. Range, selection, account, or connection-generation changes fence older
responses. Desktop stores one complete matching snapshot, so a replacement
evicts details outside the current request.

Duration estimates use positive stopped totals from at least three Completed
Occurrences in the preceding 90 complete local days. Insufficient history stays
unknown. Running timers remain separate activity signals. Possible overlap is
advisory. Unknown, incomplete, or stale Calendar data cannot prove availability.
All-day events do not produce timed-overlap warnings.

The web flow is implemented through `app/(app)/settings/page.tsx`,
`app/(app)/timeline/page.tsx`, and `lib/ui/google-calendar.ts`. Desktop uses
`apps/desktop/src/calendar/use-google-calendar.ts` and
`apps/desktop/src/product.tsx`. The implementation remains unavailable for real
provider use until deployment configuration and live acceptance pass. Desktop
also requires an HTTPS broker origin. Native and live-provider acceptance remain
open under Ticket 137.

This document describes the main v1 screens, modules, and user flows.

Cadence is a public product with multiple planned surfaces, but the current
implemented product flows include the authenticated web app and the sibling
Astro marketing site. Marketing flows stay out of the logged-in app and should
not add promotional copy inside the authenticated tracker.

## Public site flow

Implemented public account-information routes:

- `/terms`: sparse product terms
- `/privacy`: privacy notes for account, behavior, reminder, export, import,
  and deletion data
- `/trust`: manual-status, account-isolation, portability, and reminder
  boundary notes

Implemented public marketing routes in the Astro site under `apps/marketing`:

- `/`: Cadence-led landing page that introduces BehaviorLog as the open
  portability standard
- `/faq`: frequently asked questions about product philosophy, privacy, time
  tracking, and BehaviorLog portability
- `/docs`: technical docs entry point for Cadence, BehaviorLog,
  machine-readable mirrors, and future docs structure
- `/examples`: sanitized sample bundle page
- `/about`: philosophy, governance, scope boundaries, and open-source posture

`/cadence` and `/standard` redirect to `/`; neither is a dedicated page.

Primary actions:

- Try Cadence
- Read BehaviorLog
- Download Example Bundle
- View on GitHub
- Log in

The site should be simple, static-first, and SEO-conscious. It should not tease
desktop/mobile apps before those surfaces are real or intentionally announced.
It also publishes `llms.txt`, `llms-full.txt`, Markdown mirrors, a public route
manifest, sitemap, and robots output for agents and crawlers.

## First-run onboarding flow

Public web launch includes a minimal onboarding path after Google login. Sign-in by
email and Apple (Tickets 331–337, D31) will lead to the same path. Not shipped.

Steps:

1. Create first behavior.
2. Request browser notification permission.
3. Import data when import exists.
4. Point to Settings timezone confirmation when useful.
5. Optionally save Home and usual travel where travel routing is configured.

Onboarding should stay thin. It should reuse existing app controls and should
not become a broad setup wizard. The Timeline may show a dismissible first-run
setup pop-up while required setup items remain incomplete. The pop-up is fixed
over the page instead of appearing before the feed. Its actions route to:

- `/behaviors#create-behavior`
- `/settings#notifications`
- `/settings#timezone`
- `/settings#behaviorlog-import`
- `/settings#travel`

Import is optional and does not block setup completion.
Home and travel (Ticket 212) is also optional and never blocks completion. It
appears only after the deployment's `GET /api/travel/routes` report says routing
is configured; that report calls no provider. The row opens the Travel settings
section, where the user enters Home and chooses usual travel, then chooses Save
travel settings. Saving sends nothing to Google, requests no device location and
leaves the Travel estimates toggle unchanged. The row reads Saved once both
values exist and Travel estimates is on. With both saved and Travel estimates off, it reads
Estimates off, because nothing appears until the toggle is on (Ticket 273). The row only
opens Travel settings; consent still comes only from the Travel estimates toggle. The
setup read carries only whether each value exists and whether estimates are on, never the
Home text. On
desktop the row needs a linked account to ask the deployment; local mode omits
it, and Travel settings still saves both values offline.

Planned onboarding items (not built; each needs a ticket before it is added):

- **Choose whether to turn on the Daily Brief.** Owner direction, November 12, 2026. The
  brief is off by default, and turning it on is the user's consent to send the day's data
  to the model. The row would open the Daily Brief setting and count a choice either way as
  done.

If browser notifications are denied or already blocked, that permission state
counts as a completed onboarding decision because the app cannot unblock it from
inside Cadence. The user can still use the tracker and may re-enable browser
reminders later from browser site settings plus Settings.

## App shell

The app uses a fixed retractable sidebar on desktop and a drawer on mobile.

Desktop behavior:
- Expanded rail is 16rem wide.
- Collapsed rail is 4rem wide.
- Main content shifts with matching left padding at large breakpoints.
- In the expanded rail, the Cadence mark and name link to Timeline, and a
  separate button collapses the rail.
- In the collapsed rail, the 64px brand cell becomes an expand-only button.
  Hovering it shows the expand icon, and activating it does not navigate.
- The desktop sidebar header does not draw a bottom divider.
- Navigation and account rows keep a fixed 64px icon/avatar column so expanded
  and collapsed icon positions match.
- Labels fade and collapse visually but remain in the DOM.
- The account row continues to open Settings. A quiet Sign out POST control
  sits directly below it; expanded desktop shows its icon and label, while the
  collapsed rail shows an icon-only cell with the accessible name and tooltip
  Sign out.

Mobile behavior:
- The collapsed rail is not used under 1024px.
- A sticky 64px top header opens a 60vw left drawer.
- The mobile drawer header does not draw a bottom divider.
- The drawer closes from backdrop click, Escape, the close button, a navigation
  click, or a left swipe.
- Edge swipe from the first 20px of the viewport opens the drawer.
- Focus stays inside the open drawer and body scrolling is locked.
- Sign out appears below the account row and closes the drawer when submitted.

Primary navigation:
1. Timeline
2. Chat (linked accounts on Mac)
3. Behaviors
4. Settings

The default authenticated route is:
`/timeline`

The root route should eventually redirect authenticated users to `/timeline`.

Do not use `/dashboard` for the primary app screen.

Signing out reads the current browser PushManager endpoint when one exists,
submits it with POST `/auth/sign-out`, deactivates only that active endpoint for
the departing account, then ends the current Supabase session and redirects to
`/login?signedout=1`. This works for browser subscriptions created before the
sign-out endpoint field existed. A browser with no subscription still signs
out. A deactivation or sign-out failure leaves the session intact. Login
announces the focused polite status **Signed out.** Only the exact `signedout=1`
query value enables that notice; GET does not sign out.

Authenticated internal QA can open `/login?preview=1` in any environment to
inspect the login screen without ending the current session. The app shell
exposes **Preview login** only outside production. A normal `/login` request
continues to redirect an authenticated user to the safe `next` route or
`/timeline`.

Categories should not appear in navigation or timeline filtering.

## Timeline flow

The Timeline is the primary screen.

The current day should be visually prominent and should begin the forward timeline.

The Timeline feed starts directly with the current-day section. Do not show a
visible Timeline page title or explanatory helper copy above the feed. The
dismissible first-run setup prompt is a fixed pop-up for accounts that have not
completed required launch setup items, so it does not become feed content.

Timeline order:
1. Floating Needs decision button
2. Current day
3. Next 7 days
4. Additional future days when the user chooses to show more

Needs decision contains prior-day unresolved occurrences. It is not a general
past timeline. As a correction affordance, occurrences decided from Needs
decision, or otherwise resolved today while still belonging to a prior local
day, may remain visible in their original prior-day group through the current
local day. This retention is derived from status timing and does not store a
separate modal-origin flag.

The Needs decision button is fixed to the lower right of the Timeline screen, shows the current number of prior unresolved occurrences, and opens a modal with the grouped prior-day occurrences. On mobile, it spans the lower safe-area width as one bottom action.
The count and label sit on one continuous button surface without an internal divider.
The count includes unresolved prior-day occurrences only. It does not include
same-day retained rows that were already marked Completed or Not Completed from
the modal or another correction surface.
The open modal should not show a visible global Needs decision title or total
count. Its date groups are the visible structure and should start at the top of
the scroll area, with the close control pinned over the top-right corner. Each
group stretches to the same modal gutter on the left and right, shows the date,
then shows a count of unresolved items left to decide for that date. The date
header text may leave room for the overlaid close control.
When the unresolved count is zero but retained rows remain, the launcher should
clarify that the modal reviews decisions from today, and the date group should
state `None left to decide` without describing the past date as today.

Users should not browse previous days as ordinary timeline sections in v1.

Each day section should list active behavior occurrences by scheduled time.

When one behavior has multiple occurrences on the same local day, group those
occurrences together as a stack. The group is ordered by its earliest
occurrence, and each scheduled time or time range remains its own occurrence row
inside the group.

Do not show a "1 of 2 completed" label, progress fill, or stored partial status
for grouped behavior rows. Partial completion is only derived from the mixed
states of the individual occurrence rows. Completed, unresolved, and Not
Completed rows keep the existing single-occurrence visual treatments. Not
Completed rows continue to show both status actions without separate
current-choice styling, and each status action applies only to the occurrence
row where it appears.

If a day has no occurrences, show:

```text
No behaviors on this day
```

### Save a day note (Ticket 292)

1. Under a day's date on the Timeline, the user opens "Add day note" (or "Day note").
2. The user types (which auto-saves after a short pause or on blur) or picks a
   day-note shortcut chip (which saves immediately).
3. Selecting Done (or pressing Cmd/Ctrl+Enter or Escape) flushes any unsaved draft,
   updates the header preview immediately, refreshes the Timeline, and collapses back
   to the one-line summary with a quiet fading "Saved" indicator.
4. To edit, the user opens the same disclosure, changes the text, and chooses Done.
   To clear, the user empties the text and lets it auto-save or chooses Done.
5. If the note changed elsewhere or a save fails, Cadence keeps the editor open with
   the draft preserved, shows the factual conflict or error message, and offers
   Try again.

### Add, edit, end or remove a Period (Ticket 369)

1. Under today's date on the Timeline, the user opens "Add period", beside "Add day
   note". Other days have no add control.
2. The user enters a Label (past labels are offered), checks First day (today by
   default), optionally sets Last day (empty means ongoing) and a Note, and chooses
   Save. Cadence shows "Period saved." and each covered day shows the label as a chip
   under its date.
3. To edit, the user chooses a chip (or Edit in the Periods list on Behaviors),
   changes the fields and chooses Save. Cancel or Escape closes the form unsaved.
4. To end, the user opens the Period and chooses End today. Cadence sets the last
   day to today in the account timezone and shows "Period ended today.". End today
   is absent for a Period that has not started or has already ended.
5. To remove, the user opens the Period, chooses Remove and then "Remove this
   period". Keep backs out. There is no modal and no undo.
6. A broken rule shows the resolver's sentence under the form and keeps the draft. A
   stale write shows the conflict notice, reloads, and fills the form with the
   latest version.
7. No step changes an Occurrence, a status, adherence, a reminder or a schedule.

## Occurrence card flow

Collapsed unresolved cards show:
- Scheduled time
- Behavior title
- Completed text-link action
- Not Completed text-link action

Preset time ranges show their short label in collapsed rows, such as Morning or
Evening, rather than the full clock range.

Status text-link actions are underlined by default. All status action underlines use the same thin weight.

Collapsed occurrence rows are compact and unboxed. They should not draw a perimeter border around each behavior row. Rows keep a compact horizontal inset on both desktop and mobile.
On mobile, scheduled time, behavior title, and unresolved status actions share one horizontal row when the status actions are visible. Completed and Not Completed keep at least a 44px tap target and same-line labels; the scheduled time and behavior title may compact and truncate before those action targets shrink. Do not add a chevron or separate disclosure icon.

On mobile, pulling downward from the top of Timeline and releasing after a
clear threshold refreshes Timeline data once. A short pull, horizontal drag,
or drag that begins below the top continues normal scrolling and causes no
refresh or occurrence mutation.

Collapsed Completed cards show:
- Scheduled time
- Behavior title
- Resolved status

Collapsed Not Completed cards show:
- Scheduled time
- Behavior title
- Resolved status

Completed cards should have a distinct visual state and should hide the primary status actions.

Not Completed cards use the red accent treatment, show Not Completed as the
collapsed status, and hide primary status actions like Completed cards. The
stored status remains `not_completed` on that occurrence instance, and the UI
must not call it missed or failed.

Clicking a card outside the status actions expands it.

Opening a resolved card keeps its Completed or Not Completed label in the
summary row, horizontally parallel to the behavior title. Expanded details
flow below that row and do not move the resolved status label downward.

Expanded cards keep their detail content inside the native disclosure element
and show:
- Description
- Category
- Schedule details
- Track time
- Note field
- Option to change a Completed or Not Completed status

Expanded details sit on the normal page background without a top divider. The
detail block has a small left inset. Spacing should be measured optically
between rendered text and field edges: the largest gap is between the collapsed
row content and the first detail label and should measure 20px optically. The
next-largest gap is between detail pairs, and the smallest gap is shared by
detail label/value, Note
disclosure/textarea, and textarea/Done relationships. The Note section uses a
collapsible one-line summary ("Add note" or "Note" + preview), auto-saves on pause,
blur, or shortcut-chip tap, and closes only the Note disclosure when the user selects
Done (or presses Cmd/Ctrl+Enter or Escape), keeping the parent occurrence row open.
The Done (and Try again on error) action is an underlined text action, matching the
Completed and Not Completed controls.
An expanded occurrence holds the same blue background used on row hover, rather
than adding a separate details box.

Every explicit status mark, correction, Unmark, or Clear decision updates the current
occurrence snapshot and appends one status-history event atomically. Repeating
the already-current resolved choice does not create a duplicate event. Saving a
Note without a status change preserves both status timestamps and status
history.

Each status submission carries the rendered status. A stale submission is
rejected and refreshes the owning view so the row shows the server's current
status. Status controls for one occurrence remain disabled while its request is
in flight. Each Note save carries the previously loaded Note value; if another
tab changed it first, Cadence reports a conflict instead of overwriting it.

When browser audio is available, one successful user-initiated transition to
Completed plays one completion chime. The mobile touch sequence and the later
Timeline refresh must not repeat it. Not Completed, note saves, refreshes, and
re-saving an already Completed occurrence remain silent.

### Track occurrence time

For a current-local-day occurrence or a visible Needs decision occurrence of an
active behavior, expand the row and choose **Track Time**. Cadence persists a
session before the counter begins, so a refresh restores a running session.
Choose **Stop** to persist its end. The shown total includes all stopped sessions
for that occurrence. A later **Track Time** creates another session. **Reset
tracked time** removes every session, including a running one, with no
confirmation.

The idle and stopped states show one underlined **Track Time** action without a
duplicate heading. While a session runs, **Track time** becomes a static,
non-underlined label above the counter, Stop, and Reset tracked time controls.

Start is unavailable for future local dates, archived behaviors, and prior
resolved occurrences no longer retained in Needs decision. Stop and reset remain
available after midnight for an earlier valid start. None of these controls
marks a status, changes a note, affects adherence, or changes reminder
eligibility. Conversely, transitioning an occurrence to Completed automatically
stops any running session on that occurrence at `status_marked_at` (Ticket 351),
while Not Completed, Unresolved, and unchanged Completed transitions leave
running sessions untouched. The counter is display-only; saved duration always
uses server-side persisted instants.

BehaviorLog imports may fill this occurrence Note field only when an accepted
import plan identifies the target occurrence safely, the imported note is not
AI-generated, and the local note is empty. Imported behavior notes,
status-event notes, review notes, and conflicting occurrence notes are stored as
passive imported-note records instead of product notes on Timeline or
Behaviors. Imported notes are user-review context only; they do not change
status, adherence, analytics, or reminder behavior.

Categories are visible only in expanded card details.

If an occurrence is unresolved after the end of its local day, it appears in the Needs decision modal and is visually highlighted. This is a derived UI state based on date and `unresolved`; it must not write a different stored status.

When a prior-day occurrence is marked Completed or Not Completed today, the row
should remain available in the modal until the next local midnight in the user's
timezone. It should stay in its original local-day group rather than moving into
a separate recent-decisions section. Completed rows keep the same blue resolved
treatment as Timeline rows. Not Completed rows use the same resolved-row
structure with the red accent treatment and Not Completed label. Expanding
either resolved row exposes status correction and Note editing. After the next
local midnight, these retained resolved rows no longer appear in Needs decision.

## Behavior flow

The Behaviors screen is the primary behavior object surface. It shows active
behaviors first as compact unboxed records separated by quiet divider lines,
with behavior setup metadata and range-based behavior review in the same row.
Behavior description text appears in the record as a labeled Description block
without local divider lines. Occurrence-specific text remains a Note.

Behavior create/edit is accessible from the Behaviors page. When behaviors
already exist, creation is opened from a simple in-page disclosure so the
existing behavior ledger stays primary. When no behaviors exist, the creation
disclosure may open by default.

Behavior form fields:
- Title
- Description
- Category
- Schedules
  - Recurrence pattern per schedule
  - One or more exact times or time ranges per schedule
- Browser notifications enabled
- Email reminder enabled
- Reminder offset
- Active/archive

At least one schedule and one time entry are required. Add time keeps the user
inside the same recurrence pattern. Add schedule creates a new recurrence
pattern. Behavior-level reminder settings apply to all generated occurrences in
v1.

Cancel discards the complete unsaved behavior draft and restores the values
present when the create or edit form opened. This includes recurrence details,
schedule and time rows, exact times or ranges, reminder choices, and active
state.

An edit save includes the Behavior revision loaded with the form. If another
tab changed the Behavior first, Cadence rejects the stale save, keeps the draft
visible, and offers to reload the current Behavior. The draft remains visible
until the user deliberately chooses Reload behavior.

The recurrence editor should use segmented presets first, with advanced options below.

Archived behaviors appear in a separate low-priority bottom disclosure and do
not appear on the timeline. Archived behaviors can be restored from that
section.

Archive and Restore save the behavior active-state change and a durable
occurrence/reminder stale marker in one transaction. If either write fails,
both roll back. Once the transaction commits, immediate reconciliation is
best-effort and a failure remains available for background retry through the
saved marker.

The per-process Behavior read cache uses a 60-second TTL. Invalidation prevents
an older in-flight read from writing stale data back into that process. Cache
invalidation does not cross Vercel instances, so the TTL remains the
cross-instance staleness bound.

Active behavior rows keep Archive behavior at the end of Details and Settings
so the collapsed row remains focused on review metrics and the behavior
calendar.

Categories are edited in Settings.

The Behaviors screen distinguishes two edit modes:

- Behavior settings edits change the recurring behavior definition, schedule,
  category, description, and reminder settings.
- Behavior date review revisits or corrects a specific dated occurrence record.
  It shows Date of behavior, Time of behavior, Status, and Note as plain rows.
  Date and time are display-only in this review path.

## Routines and sub-behaviors (Ticket 349)

1. **Create a routine.** Choose a parent with named shared times or with no schedule.
   Add steps if needed. For each child, choose shared times or enter its own schedule.
   Save the parent and its drafted steps together.
2. **Group or detach.** A parent's Behaviors page lists child schedules. Removing the
   parent schedule preserves each follower's times. Detach keeps the child's schedule,
   and the empty parent stays on Behaviors.
3. **Reorder.** Up and Down on a step save the order at once.
4. **Use the Timeline.** Open a group to see its steps. A single step shows its name
   and parent directly.
   Mark the routine Completed or Not Completed to mark every step, or mark steps one by
   one and see progress such as 2/3.
5. **Zoom.** Pinch or Ctrl/Cmd + wheel over the Timeline, or choose Routines or All
   steps, to collapse or open every routine.
6. **Needs decision.** Prior-day routine slots appear as routine rows with the same bulk
   actions.
7. **Review.** On Behaviors, the routine shows rolled-up adherence and full routines
   done; each step shows its own.

Web and Cadence for Mac use the same shared components. Mac data and sync:
`docs/DESKTOP_DATA_MODEL.md`.

## Alongside Behaviors (Ticket 358, D33)

Hosted web, behind `CADENCE_ALONGSIDE`; the Mac follows in Ticket 363.

1. **Answer.** In Create behavior or a Behavior's Details and Settings, choose Yes, No or
   Not answered under "Can be done alongside other things" and select Save behavior.
2. **Use the guess.** While it is Not answered and Cadence has a guess, the form says
   so. Use the guess fills the field; Save behavior stores it. Until then planning uses
   the guess.
3. **Guessed Where.** With Where Not set, the Where suggestion line may state Cadence's
   guess of where the Behavior happens, whether or not Completion places is on
   (Ticket 383; Cadence for Mac only while it is on). Review Where fills Where; Dismiss
   hides that guess and stores the existing dismissal. Planning keeps using the guess.
   Turning Completion places off deletes every dismissal, so a dismissed guess can
   return then.
4. **Timeline.** An alongside row shows "Alongside", or "Alongside · a guess". It stops
   warning about Calendar overlaps; travel overlaps still show.
5. **Cadence asks (Ticket 360).** While a Behavior is Not answered and Cadence guesses
   yes, Cadence may ask once on a surface the person is already using. One answer
   anywhere stores the setting and closes the question everywhere. A question still on
   screen after an answer elsewhere does not change it; it says "Already answered" and
   points to the Behavior form:
   - Timeline: right after marking the item Completed (when no "Done at" line shows),
     "Done alongside other things? Yes · No".
   - Daily Brief: one line, "Can Red light helmet be done alongside other things?
     Yes · No", at most one per brief.
   - Chat: only when the answer changes a plan the person is working out there; the
     change waits for their Yes like every Behavior edit.
   - Behavior form: the guess note above (step 2).

## Reminder flow

Browser notifications are enabled by default for every behavior.

Browser notification permission is requested from Settings through a control that triggers the browser permission prompt.

Email reminders are disabled by default and can be enabled per behavior.

Behavior-specific reminder settings live on the behavior create/edit page.

V1 does not need a test notification button.

## Link a Behavior to Hevy (Tickets 317–319, D28)

1. With Hevy connected in Settings, open a Behavior's settings on /behaviors.
2. Under "Complete from Hevy", choose Chosen routines and tick routines, or choose Any
   workout. Select Save Hevy link.
3. Cadence checks Hevy when the Timeline or the Mac refreshes Hevy, and in the
   background (Ticket 321). A matching workout of at least 5 minutes marks that day's
   Unresolved Occurrence Completed, labeled "From Hevy", within today and the 30 prior
   days. It never changes a status the user set.
4. To undo a connector completion, use the existing status buttons. Cadence never
   completes that Occurrence from a workout again.
5. Choose Off and save to stop new matches. Past completions stay.

## Behavior review flow

Behavior review on the Behaviors screen defaults to the last 30 days.

Show overall adherence at the top.

The overall calendar is part of the Overall adherence area rather than a
separate boxed section. The date range selector sits directly above the
overall calendar, the selected date range appears under the adherence
percentage in compact month-day wording, and the legend is vertically listed
to the right of the calendar on desktop.

When a Period covers a day in the selected range, the summary adds one line with
adherence outside Periods and inside them (Ticket 369). Below Category counts, a
Periods section lists every Period, newest first, with the same editor as the
Timeline. It is hidden when there is no Period.

The top summary Unresolved count should match the Timeline Needs decision
count, so it includes only active unresolved occurrences before the current
local day, regardless of the selected Behaviors range.

Show a completion-intensity calendar heatmap for overall adherence. A fully
completed day uses the full completed color; partial completion uses a lighter
blue proportional to the completed share; days with resolved occurrences but
no completed occurrences use the red accent treatment.

Show behavior-level Completed and Not Completed counts plus calendars inside
each active behavior row. Unresolved remains visible through neutral heatmap
and behavior date review states, but not as a behavior or category count row.

When the selected 7, 30, or 90-day range contains recorded timing for a
behavior, show one compact Average tracked time row. Sum stopped sessions per
occurrence before averaging timed occurrence totals. Do not count untimed or
running-only occurrences, and do not show a placeholder when no recorded total
exists.

Each behavior count row shows when that behavior started being tracked. When
the tracking start day is within the selected range, the behavior calendar marks
that day.

For behaviors that occur more than once in a day, represent full completion, partial completion, and not completed day states.

The user should be able to select a non-empty cell in a behavior calendar and
review that behavior's occurrences on that day inside the selected behavior
row. The overall calendar remains a passive adherence summary. Behavior date
review is the deliberate later correction path for submitted occurrence
decisions after the Needs decision same-day retention window has passed.
Actionable behavior calendar cells should make that path clear through labels
or titles such as "open day review" while empty cells remain passive.

Behavior date review should:
- Use an explicit heading such as Review selected day.
- Show that behavior's occurrences for the selected local date when rows exist,
  not only Not Completed occurrences.
- Show occurrence details as plain Date of behavior, Time of behavior,
  conditional Tracked time, Status, and Note text. Stopped time shows its total;
  running-only time shows In progress; both states show both labels.
- Keep status corrections behind the per-occurrence Review disclosure. A
  resolved occurrence can use Clear decision there to return to Unresolved;
  an expanded, just-decided Timeline occurrence uses Unmark for the same
  correction. Needs decision does not expose either as a global action.
- Display empty notes as italic No note.
- Hide correction controls behind a per-occurrence Review disclosure until the
  user chooses to review that occurrence.
- Allow individual Completed and Not Completed corrections through the same
  status service used by Timeline.
- Allow occurrence Note edits.
- Allow Reset tracked time inside the existing Review disclosure when timing
  data exists. Reset deletes that occurrence's timing sessions and refreshes
  timing context without changing Status or Note.
- Refresh Behaviors counts, adherence, heatmaps, and behavior date rows after a
  correction.
- Avoid internal divider lines that visually compete with the behavior-row
  separators.
- Avoid an empty review panel when the selected behavior day has no occurrences.
- Avoid bulk edit, all-time search, automatic suggestions, AI coaching, or
  gamified language.

Category-level counts can appear as a compact secondary section.

## Data controls in Settings

In Account and data, open Export data, select BehaviorLog (default), CSV,
App JSON or JSONL and choose Download. The Mac opens a native save dialog.

Export options:
- Last 7 days
- Last 30 days
- Last 90 days
- All time
- Include archived behaviors
- Include occurrence notes, off by default
- Include time tracking, off by default

Full JSON and BehaviorLog include behavior definition and configuration history
by default for the Behaviors in the export. Configuration history covers
schedule graphs, reminder settings, category, timezone, and active state. This
is not a separate option. Before download, the screen explains that historical
definition and configuration can contain sensitive context. JSONL and CSV remain unchanged current snapshots.

Behavior definition and configuration events follow Behavior inclusion rather
than the selected Occurrence date range. A 7, 30, or 90 day export therefore
includes both complete trails for each included Behavior, ordered by
`recorded_at`, then `id`. Excluding archived Behaviors also excludes their
history events.

BehaviorLog uses captured configuration lineage to segment schedule periods.
Import and restore retain configuration history without activating prior schedules. They create only the retained
current graph and preserve historical Occurrences with non-generating detached
schedule snapshots, including status and note relationships.

Time tracking is omitted unless **Include time tracking** is selected. Its exact
timestamps can reveal activity patterns. With the option selected, each format
includes only sessions for occurrences already in the applied range and
archived-behavior scope. Import and restore replay safely mapped standard sessions.

BehaviorLog import flow:
1. Upload a `.behaviorlog.zip` bundle in Import data. Cadence
   authenticates the account before archive extraction and rejects bundles
   that exceed its parser-side entry-count, extracted-size, compression-ratio,
   or 3 MiB compressed-size limit. The UI checks `file.size` before submission,
   and the server repeats the same check with the factual error **This file is
   larger than the 3 MiB limit for BehaviorLog bundles.**
2. Review validation errors, warnings, conflicts, privacy notes, note
   sensitivity warnings, intervention preview counts, passive imported
   intervention storage counts, dropped/redacted intervention field summaries,
   unsupported field counts, imported-note record counts, inline
   occurrence-note fill counts, and merge actions.
3. Apply create-only import only when the dry-run is valid and has no unsafe
   merge decisions.
4. Apply a merge plan only when all actions are supported safe actions and the
   user explicitly confirms the write from the exact accepted persisted
   `merge_preview` run.
5. Confirm high or restricted note sensitivity separately when those notes would
   be imported.
6. On apply, the base64 archive travels once in the form. The server recomputes
   its SHA-256 and compares it with the raw-archive fingerprint retained from
   the accepted preview, then re-parses and verifies the preview-run identity
   plus matching bundle, local-data, and combined preview fingerprints. It
   rejects stale, altered, mismatched, or unaccepted preview data and requires a
   fresh preview instead of recomputing a replacement plan silently.
7. Review recent import runs for status, mode, timestamps, failure message, and
   the accepted preview relationship when present.

The import flow must not add full restore, destructive overwrite, generalized
notes browsing, or intervention-to-reminder writes during preview/apply.

BehaviorLog restore preview flow:
1. Parse a trusted `.behaviorlog.zip` backup through the restore preview
   service.
2. Review which records would be created, replaced, archived, deleted, kept, or
   skipped across behaviors, schedule slots, occurrences, status events, inline
   occurrence notes, passive imported notes, and passive imported interventions.
3. Review non-restorable fields: auth identity, profile email, browser
   permissions, push subscriptions, provider accounts, provider secrets, and
   external provider state.
4. Review sensitivity and redaction warnings before any future destructive
   apply flow.

Restore preview is read-only. A later restore apply flow must require the
accepted preview fingerprint, fresh-backup acknowledgement, typed confirmation,
sensitivity acknowledgement when relevant, and stale-preview refusal before any
destructive write.

BehaviorLog restore apply flow:
1. Start from a valid restore preview in Restore data.
2. Confirm that a fresh backup was created or downloaded.
3. Type `RESTORE`.
4. Acknowledge high or restricted note sensitivity when the preview contains
   those notes.
5. Submit apply. The server re-parses the bundle, re-gathers the current local
   graph, verifies that its raw SHA-256 matches the accepted preview, and
   refuses the apply if the archive, preview, or local-data fingerprint is
   stale.
6. Review the applied or failed restore run in Restore history.

Restore apply can archive, replace, or delete behavior data according to the
accepted preview. It does not restore account identity, profile email, browser
permissions, push subscriptions, provider accounts, provider secrets, or
external provider state, and it does not call reminder providers.

Imported intervention promotion is separate from import apply.
When exposed, it must require explicit selection of stored
`imported_interventions` rows and a separate confirmation before any operational
`reminder_deliveries` rows are created or linked. It should not be added to the
Settings page unless a scoped UI ticket calls for it.

## Desktop first account link

After Google authentication, Cadence reads one typed local portability snapshot.
An untouched seeded profile with the exact default categories hydrates from the
account without a choice. Recognized product data, history, profile/category
changes, or import provenance requires Import local data into the account or
Ignore local data and use account data. Cancel removes the incomplete link and
changes neither copy. Ignore first creates and verifies an owner-only protected
backup and shows its exact path. An irreconcilable preview moves to conflict
review; Cadence never silently chooses a copy. The common baseline advances only
after hosted commit and local atomic apply succeed. Retry reuses the same
first-link identities. First automatic hydration preserves pre-existing hosted
same-status status-event branches without rewriting them. Divergent-status,
local-only, cross-copy, and post-baseline branches remain invalid.

## Desktop conflict review and disconnect

When the planner emits a mutable-row conflict, Cadence pauses the entire plan
and keeps a shell cue visible. Settings shows both values. The user selects the
account or Mac version for every item and applies the decisions. Cadence rereads
the baseline, local, and hosted fingerprints. A changed fingerprint rejects the
review without writing either copy. Invalid append-only collisions and new
branches stop before review; the first-hydration compatibility case above is the
only branch exception. One-sided protected-row deletion repairs from the
retained copy.

The user can disconnect after a normal, expired, or revoked session. Keep a
local copy removes Keychain secrets and account-link state, retains product
rows, and shows the live database path. Remove account data requires typed
`REMOVE`, creates a protected backup, clears the linked working copy, seeds a
fresh local profile, and shows both paths. Hosted data remains unchanged. Native
raw restore checks SQLite link state and remains blocked until disconnect.

## Settings flow

Settings includes:
- Profile/email from Google sign-in when available
- Planned under Ticket 334 (D31): Sign-in methods, to list, add and remove methods
- Timezone
- Current-device browser notification status
- Current-device browser notification enable control
- Global email notification setting if needed
- Lightweight category editing
- Trust, Privacy, and Terms links
- Account deletion

Timezone detection uses the browser/OS timezone reported by `Intl.DateTimeFormat().resolvedOptions().timeZone`; it does not request location permission.

The user can apply the detected timezone or manually enter an IANA timezone.
Saving commits the profile timezone, every active Behavior timezone,
configuration history, and one stale sync marker in one owner-scoped database
transaction. A failed write leaves those values unchanged. Future unresolved
Occurrence sync runs afterward and remains rerunnable; past and resolved
Occurrence history stays unchanged.
The Settings UI should state this impact before submit so the user understands
that future unresolved rows change while past and resolved history does not.

When the user clicks Enable notifications on this device, Settings requests
browser notification permission if the browser still allows prompting, then
saves the current browser's push subscription after permission is allowed. If
the browser reports notifications are blocked, Settings shows the blocked state
and persistently asks the user to allow the origin in browser or site settings
before returning. A Refresh this device action remains available after reload
so the user can re-check delivery readiness. If the initial subscription check
fails, Settings settles into a factual not-enabled state with a retry action;
first-run setup likewise remains available instead of hanging or disappearing.

Account deletion requires the signed-in user to acknowledge the export reminder,
type `DELETE` (matching `POST /api/account/delete`, D42), and have signed in
within the last 15 minutes (`AUTH-01`). If the session's newest sign-in is older
than 15 minutes, the server signs the browser out locally and redirects to Login
with `delete_reauth_required` and `next=/settings#delete-account` so signing in
again returns straight to the open Delete account drawer. Otherwise the server
constructs and verifies the server-only service-role client first, hard-deletes
the Supabase auth user (relying on database ownership cascades to remove hosted
Cadence records), then runs best-effort external cleanup (Sequenzy subscriber,
Google Calendar revocation, and Sign in with Apple revocation) and attempts
global sign-out for current-browser cleanup. Validation, service-role
verification, and Auth deletion failures leave the account and session intact so
Settings can show a recoverable error. Post-deletion provider cleanup and
sign-out errors are logged without turning completed deletion into a recoverable
failure. On success, Login focuses and announces the `Account deleted.`
confirmation reached by the deletion redirect. Auth deletion removes server
session rows and refresh capability. An already-issued access-token JWT can
remain valid until its expiry.
The client should mirror the export acknowledgement and `DELETE` confirmation
gates by disabling the destructive submit until both are present; the server
still enforces the same requirements and the 15-minute sign-in check.

Do not include destructive data actions in v1 except explicit account deletion
and dedicated BehaviorLog restore work. Restore preview is read-only; restore
apply requires its own explicit review, confirmation, and stale-preview gates.


## Category controls (Tickets 123–124)

Settings category management uses the shared CategoryPanel on web and desktop.
Deletion requires reviewed active/archived counts and preserves all Behavior history.
Behaviors filtering and sorting preserve mounted drafts and account-wide analytics.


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

## Note shortcuts (Tickets 126–128)

Note shortcuts are on by default (Ticket 305). After the same Note is saved on
three Occurrences of one Behavior, its Behavior settings show the text as a
proposal. Review each proposed text, optionally edit it, then Accept or Dismiss. Only accepted text becomes a quick-fill button. Edit/Remove
remains available in Behavior settings. Remove erases shortcut text and suppresses
that pattern for 90 days; it leaves saved Notes unchanged.

Open any supported Occurrence Note form. Select a shortcut to fill an empty
draft or append a new line. Review the draft and choose Save note. Cancel leaves
historical Notes unchanged. A stale save retains the existing conflict behavior;
a shortcut inserted during a pending save remains in the draft afterward.
Settings has no Note shortcuts control. A stored account off switch, kept so the
control can return, hides quick-fill/proposals and stops analysis; turning it back
on retains accepted text. Offline desktop follows the same flow with local data. Linking an
account synchronizes shortcut state but never grants cloud analysis consent.

### Desktop repair and update review (Tickets 129–131)

Startup repairs oversized reminder receipts before opening local tracking. Settings
shows verified storage totals and an acknowledged deletion action for the recovery
backup. Dependency-safe account synchronization preserves linked-account metadata.
Automatic update downloads present inline review without replacing an open editor.
Installation and restart require separate actions. Unsaved drafts require saving
or explicit discard; pending writes prevent restart. Web and marketing expose no
native update or recovery controls. Future mobile remains deferred.


## Set duration and scheduled archive (Tickets 142–143)

Create or edit a Behavior, optionally enter Intended duration (minutes) and Ends after, then Save behavior. Blank fields disable either option. Cadence plans with the intended duration until the Behavior has 3 tracked completions; after that it plans with the tracked figure, shows the intended duration beside it, and the Timeline row no longer offers Set intended duration (Ticket 366). Ends after is the last local day the Behavior runs; after it the Behavior moves to Not running and generates no Occurrences. Nothing is archived automatically. Save refuses an end that is already in the past. Restoring an archived Behavior keeps its end. End now, Pause and Resume rules: `docs/RECURRENCE_RULES.md`, "Behavior end and pause".

## Compare historical completion timing

Open the briefing workbench, select Historical completion times, and set History
days. Optionally change duration controls independently. Select Run comparison
explicitly. Inspect selected completion-mark summaries and exclusion reasons.
The user alone runs private My account comparisons. Saving a synthetic draft does
not promote it into the daily configuration. Legacy drafts load with timing disabled.


### Travel refresh completion (Tickets 213–214)

A delivered Daily Brief requests the day's travel once through the shared web and
desktop client. Since Ticket 272 the day's first automatic brief waits for the first
whole-day travel result, at most 5 seconds, so it carries Cadence's signed trip
conclusions; the bubble shows its loading state meanwhile. It does not wait when travel is
off or not configured, when no Timeline travel view is open, or on a retry. That request
also serves the delivered brief, so the day is not routed twice. Requests still require
travel consent and provider clearance.
The existing eight-leg limit applies. Travel remains outside model input.
A foreground minute check reads an already-allowed device position; only movement
beyond 500 m plus both accuracy radii requests routing. Manual decisions reproject
existing estimates in core. Budget refusals apply across source changes until the
server's reset instant; the last same-day plan stays marked stale. At renewal,
Refresh travel becomes available without a reload.
The private workbench account-access read shows month-to-date reserved travel spend
without provider calls or generation.

### Trip refresh plan (Ticket 267)

The hosted route and the core plan are in source. Web and Mac follow the plan once
Ticket 268 ships; until then they request as described above.

1. The first open of a local date routes the whole day, with or without the Daily Brief.
2. Later opens with a last estimate request nothing, unless a route source changed or the
   device moved more than 500 m. Either routes the whole day again.
3. While the Timeline is visible and focused, each trip with a known leave time is
   refreshed once within 3 hours of leaving and once within 30 minutes. A check already
   that close counts. Trips due together share one request, which routes only their legs.
4. A trip with no estimate is requested once, when its "Leave time appears by" time comes.
5. Refresh travel always routes the whole day. At 80% of the month's travel budget nothing
   else requests until the budget renews; the 100% ceiling still refuses every request.
6. No trip home is routed after a last stop at Home; the day is still complete. A trip that
   could leave only after its stop ends is not routed and says no route was found.

Ticket 440 applies to web and Mac. Refresh travel requests fresh routes for
the day, even when automatic requests can reuse estimates. Reuse requires
the same exact arrival or departure target. A failed manual check leaves the
next scheduled check in place. A click during tomorrow’s lookup waits for its
budget result. Either day can pause both until renewal. Changing tomorrow’s
first destination withdraws its former estimate immediately. Revoking location
permission clears device routes and returns to saved places. Signed conclusions
and travel times stay in page memory only.

### Travel Settings and Behavior Where (Ticket 215)

Travel Settings supersedes steps 1–2 above with three inputs:

1. The user chooses usual travel (walking, cycling, transit or driving), which saves
   at once, and may enter Home, which saves on Enter or when the field loses focus
   (Ticket 303).
2. The user turns on Travel estimates beside the Google Maps disclosure. That click
   records routing consent and asks for foreground device location. Denied or
   unavailable location leaves Home or the previous stop as the origin. Turning
   the toggle off withdraws consent and clears temporary estimates.
   While travel is on and location is not allowed, not yet allowed or timed out,
   Settings explains how to allow it (Ticket 165). On the Mac, macOS may not ask:
   the user opens Location Services from Settings, turns on Cadence and chooses
   Check again. Saved places and Calendar trips keep working meanwhile.
3. In the Behavior form the user chooses Where: Not set (default), Anywhere, Home
   or A place. A place needs typed text. Not set and Anywhere request no route.
   Home routes home when the user is elsewhere and needs a saved Home. A place
   routes to that text, looked up once on the next refresh. Expanded Timeline rows
   show Where and Change opens that field. Trips to Home Behaviors say Head home
   and show Home on the rail while retaining the scheduled stop.
4. Navigation links open Apple Maps on Apple devices and Google Maps elsewhere.
   There is no map-app setting.

Migration keeps every existing Behavior location as Where = A place with no
provider call. Where joins Behavior configuration history and account sync. A
Where suggestion (Ticket 216) never changes a Behavior on its own. First-run
setup (Ticket 212) links to the same Home and usual travel controls at
`/settings#travel`.

### Completion places and Where suggestions (Ticket 216)

1. In Settings, Travel, Completion places, the user selects Set up completion places,
   chooses how long labels are kept (90 days by default) and selects Save where I
   complete Behaviors. Labels stay off until then.
2. At Home or a saved place the user selects I'm here: beside Home in Travel
   Settings, below Where in the Behavior form, or in a Behavior's one-line marker
   prompt. That tap may show the location prompt; Cadence stores the position as the
   place's marker. Not now turns the prompts off on every device.
3. The user marks an Occurrence Completed from Unresolved near its scheduled time on
   its own day. If location is already allowed, Cadence reads one position, compares
   it with the markers on the device, stores Home, a saved place or elsewhere, and
   discards the position. It never prompts here. Changing the status away from
   Completed deletes the label.
4. After six labels in 60 days, a Behavior may show a Where suggestion. Review Where
   fills the form; the user saves to apply it. Dismiss hides it until six more labels.
5. Settings deletes labels or markers on request; Turn off deletes both and every
   dismissal. A shorter retention asks first and deletes older labels. While labels are
   off, only a guessed Where can be dismissed (Ticket 383).

### Leave-time question (Tickets 217 and 274)

1. While the Timeline shows a trip from Home or the current position with a current
   estimate, Cadence keeps that event as a candidate for today: a one-way digest and the
   event's end time, in this tab's browser session. No title or place is kept.
2. After the event ends, the Timeline asks once: the leave time was too early, about
   right or too late. A reload, or reopening the Mac app's Timeline in the same app
   session, still asks. The title comes from the current Calendar or Behavior read; if
   the event is gone, Cadence skips the question.
3. An answer is saved with the account, so no tab or device asks again that day. Not now
   saves nothing and hides the question in this tab until the tab or app session ends.
4. Sign-out, another account, travel turned off and a new day clear the kept candidates.

## Connect and disconnect an AI client

1. Start a Cadence connection from the AI client.
2. Cadence validates the request. If signed out, use the existing Google login;
   Cadence returns to the same browser-bound consent request. Tickets 331–337 plan
   the same return for email and Apple sign-in (D31).
3. Check the client name, verified/unverified label, redirect host, and Cadence
   account. Read is required. Both write permissions are offered and start on,
   even if the client asked only to read (Ticket 259). Switch either off to
   narrow access. Notes may contain sensitive information.
4. Choose Allow to issue a single-use code for the approved permissions, or Deny
   to return `access_denied` with the issuer. Both consume the pending request.
5. Review grants in Settings → Connected apps. Expand Recent activity to review
   operations, times, and outcomes; no note text or operation payloads appear.
6. Choose Disconnect beside an app. Cadence revokes the grant and all its tokens;
   its next token check fails. Reconnect from the client for new access.

Consent requires the original HttpOnly browser cookie and a same-origin action.
A request ID alone cannot approve access. A changed signed-in account rejects an
old consent form. Expired, consumed, or invalid requests require a new client
connection. A failed Disconnect remains visible with a reload/retry instruction.
No hosted actions or live Google-provider acceptance follow from local tests.

## Mark the day from an AI client (Tickets 377 and 437)

Behind `CADENCE_MCP_APPS`, off in production (D36, D44).

1. In a connected AI client that draws MCP Apps views, ask to see today in Cadence.
2. The client calls `show_day` and draws the Cadence day view in the conversation.
3. Click Completed or Not Completed on a row. The row changes after Cadence confirms it.
   Click the same status again to return the row to Unresolved.
4. For a routine, click Completed or Not Completed on its row to mark every step, or open
   it and mark one step.
5. Click Note, write, and click Save note.
6. If the row changed somewhere else, the view reloads the day and says so. Check the row
   and click again.
7. If the view says "Reconnect to allow changes", reconnect Cadence in the AI client with
   the permission to change Occurrences, then ask for the day again.
8. Click Edit day note or Add day note, write, and click Save day note.
9. Click Move on an Unresolved item to see up to three free times today, and click one.
   Only today changes. Click Undo move to put the item back.
10. Click "+ Add opportunity to today", then choose a time and click Add, or click Done now.
    Click Remove on an added item to take it off the day.

Earlier Unresolved items appear only as a count. Ask the AI client to show them, or open
Needs decision in Cadence.

## Decide earlier items from an AI client (Ticket 434)

Behind `CADENCE_MCP_APPS`, off in production (D44).

1. In a connected AI client that draws MCP Apps views, ask what still needs a decision in
   Cadence.
2. The client calls `show_needs_decision` and draws the days, newest first, with the count
   that is left.
3. Click Completed or Not Completed on a row or a routine. The row keeps its place and the
   count drops. Click the same status again to return it to Unresolved.
4. Click Load earlier days to reach older items.

## Create or change a Behavior from an AI client (Ticket 435)

Behind `CADENCE_MCP_APPS`, off in production (D44).

1. In a connected AI client that draws MCP Apps views, ask for a new Behavior or a change to
   one, and ask to see it first.
2. The client calls `preview_behavior`. Cadence checks the proposal and the client draws it.
   Nothing is saved yet.
3. To correct the title, time, weekdays or opportunity setting, edit it and click Update
   preview.
4. Click Create Behavior or Save changes. The view confirms the save.
5. If the Behavior changed somewhere else, the view shows the current details and says so.
   Check them and click again.

## Review adherence from an AI client (Ticket 436)

Behind `CADENCE_MCP_APPS`, off in production (D44). Read access is enough.

1. In a connected AI client that draws MCP Apps views, ask how the week or the month went.
2. The client calls `show_adherence` and draws the figures, the Period split and one bar per
   Behavior.
3. Click 7 days or 30 days for another range, or ask for exact dates.
4. Click Show all to see more than eight Behaviors.

## Calendar for Daily Brief (Tickets 187, 306 and 307)

Daily Brief has no Google Calendar connection of its own since Ticket 307. Connect Google
Calendar once under Settings → Connections → Connected sources and choose its calendars;
the choices save as they change (Ticket 303). Then open Settings → Planning → Daily Brief,
turn on Daily Brief and **Plan around my connected sources** (Ticket 306). Exclude a source
under **Advanced: choose sources**. Disconnecting Google Calendar stops both Timeline and
Daily Brief reads across the account's devices.
